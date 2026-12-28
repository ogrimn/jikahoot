import { arrayUnion, doc, serverTimestamp, type DocumentReference, type Transaction } from 'firebase/firestore'
import type { Game } from '../../types/firestore'

// 이미 보낸 요청이 정지와 재개를 모두 지나서 도착할 수도 있다.
// 트랜잭션이 충돌로 재실행될 때도 처음 요청한 문제와 정지 이력을 확인한다.
export class GameChangedError extends Error {
  constructor() {
    super('게임 상태가 바뀌었어요. 현재 문제를 확인해 주세요.')
  }
}

export async function readCurrentGame(tx: Transaction, ref: DocumentReference, expected: Game) {
  const game = (await tx.get(ref)).data() as Game | undefined
  if (!game || game.status === 'finished' || game.status !== expected.status ||
      game.currentQuestionIndex !== expected.currentQuestionIndex ||
      Boolean(game.paused) !== Boolean(expected.paused) ||
      (game.pauseRevision ?? 0) !== (expected.pauseRevision ?? 0)) {
    throw new GameChangedError()
  }
  return game
}

// 정답은 현재 문제 한 건만 교사용 문서에서 확인한다. 삭제됐거나 보기와
// 매칭되지 않는 정답은 오답으로 채점하지 않는다. 통신 실패는 그대로 전파한다.
export async function readCorrectChoice(tx: Transaction, ref: DocumentReference, game: Game) {
  if (game.revealedChoiceId) return game.revealedChoiceId
  const question = game.questions[game.currentQuestionIndex]
  const key = doc(ref.firestore, 'rooms', game.roomId ?? game.teacherUid, 'questionBank', question.id)
  const id = (await tx.get(key)).data()?.correctChoiceId
  return typeof id === 'string' && question.choices.some(choice => choice.id === id) ? id : null
}

export type Move = 'next' | 'finish' | 'end-now' | 'void-next' | 'void-finish'

export async function moveGame(tx: Transaction, ref: DocumentReference, expected: Game, action: Move) {
  const game = await readCurrentGame(tx, ref, expected)
  const index = game.currentQuestionIndex
  const voiding = action === 'void-next' || action === 'void-finish'
  if (voiding) {
    if (game.status !== 'active' || !game.paused || game.missingAnswerIndex !== index ||
        game.gradedQuestionIndex === index || game.revealedChoiceId) throw new GameChangedError()
    if (await readCorrectChoice(tx, ref, game)) {
      throw new Error('정답이 복구됐어요. 정답 다시 조회를 눌러 채점해 주세요.')
    }
  } else {
    if (game.paused && action !== 'end-now') throw new GameChangedError()
    if (game.status === 'active' && game.gradedQuestionIndex !== index) {
      throw new Error('현재 문제 채점이 끝나지 않았습니다.')
    }
  }

  // 무효 처리는 다음 문제 시작 또는 종료와 한 번에 기록한다. 점수와 연속 정답은 유지한다.
  const extra = voiding ? { voidedQuestionIndices: arrayUnion(index), missingAnswerIndex: null } : {}
  if (action === 'next' || action === 'void-next') {
    if (!game.questions[index + 1]) throw new GameChangedError()
    tx.update(ref, {
      ...extra, status: 'active', currentQuestionIndex: index + 1,
      currentQuestionStartedAt: serverTimestamp(), paused: false, pausedAt: null,
      revealedChoiceId: null, revealStartedAt: null,
    })
    return
  }

  const roomRef = doc(ref.firestore, 'rooms', game.roomId ?? game.teacherUid)
  const room = await tx.get(roomRef)
  tx.update(ref, { ...extra, status: 'finished', paused: false, pausedAt: null, endedAt: serverTimestamp() })
  if (room.data()?.currentGameId === ref.id) tx.update(roomRef, { currentGameStatus: 'finished' })
}
