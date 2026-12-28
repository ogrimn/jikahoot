import {
  collection, doc, getDocFromServer, getDocsFromServer, orderBy, query, runTransaction,
  serverTimestamp, type DocumentReference, type Transaction,
} from 'firebase/firestore'
import { rankBonusMultiplier, streakBonusMultiplier, type Answer, type Game, type Player } from '../../types/firestore'
import { GameChangedError, readCorrectChoice, readCurrentGame } from './gameProgress'
import { BASE_POINTS_PER_CORRECT_ANSWER } from '../gameConfig'

export type GradeMode = 'normal' | 'retry' | 'end-now'

// 정답 공개와 모든 점수를 한 번에 확정한다. 읽은 뒤 답안이 새로 생기거나
// 바뀌면 Firestore가 트랜잭션을 재시도하므로 순위도 전체 답안으로 다시 계산한다.
export async function gradeAndReveal(
  tx: Transaction,
  gameRef: DocumentReference,
  playerRefs: DocumentReference[],
  expected: Game,
  mode: GradeMode = 'normal',
  confirmMissing = false,
) {
  const game = await readCurrentGame(tx, gameRef, expected)
  const index = game.currentQuestionIndex
  const recovering = game.missingAnswerIndex === index
  if (game.status !== 'active' || (game.paused && mode === 'normal') ||
      recovering !== (mode === 'retry')) throw new GameChangedError()
  if (game.gradedQuestionIndex === index) return true
  if (!playerRefs.length) throw new Error('참가자 명단을 확인하지 못했습니다.')
  const correct = await readCorrectChoice(tx, gameRef, game)
  if (!correct) {
    if (confirmMissing && !recovering) {
      tx.update(gameRef, {
        missingAnswerIndex: index, paused: true, pausedAt: serverTimestamp(),
        pauseRevision: (game.pauseRevision ?? 0) + 1,
      })
    }
    return false
  }
  const entries = await Promise.all(playerRefs.map(async playerRef => {
    const ref = doc(playerRef, 'answers', String(index))
    const answer = (await tx.get(ref)).data() as Answer | undefined
    const player = answer?.isCorrect === null && answer.choiceId === correct
      ? (await tx.get(playerRef)).data() as Player | undefined
      : undefined
    return { playerRef, ref, answer, player }
  }))

  // 구버전에서 이미 공개한 문제도 기존 채점분을 순위에 포함하되 중복 가산하지 않는다.
  const ranked = entries
    .filter(entry => entry.answer?.choiceId === correct)
    .sort((a, b) => a.answer!.answeredAt.toMillis() - b.answer!.answeredAt.toMillis())
  const ranks = new Map(ranked.map((entry, i) => [entry.playerRef.id, i + 1]))
  for (const { playerRef, ref, answer, player } of entries) {
    if (answer && answer.isCorrect !== null) continue
    if (!answer || answer.choiceId !== correct) {
      tx.update(playerRef, { currentStreak: 0 })
      if (answer) tx.update(ref, { isCorrect: false, pointsEarned: 0 })
      continue
    }
    if (!player) throw new Error('참가자 점수를 확인하지 못했습니다.')
    const currentStreak = player.currentStreak + 1
    const rankBonus = rankBonusMultiplier(ranks.get(playerRef.id)!, ranked.length)
    const points = Math.round(BASE_POINTS_PER_CORRECT_ANSWER * streakBonusMultiplier(currentStreak) * rankBonus)
    tx.update(ref, { isCorrect: true, pointsEarned: points })
    tx.update(playerRef, { totalScore: player.totalScore + points, currentStreak })
  }
  tx.update(gameRef, {
    gradedQuestionIndex: index,
    ...(recovering ? { missingAnswerIndex: null, paused: false, pausedAt: null, pauseRevision: (game.pauseRevision ?? 0) + 1 } : {}),
    ...(game.revealedChoiceId ? {} : { revealedChoiceId: correct, revealStartedAt: serverTimestamp() }),
  })
  return true
}

// 여러 교사 창이 동시에 커밋하면 한쪽은 이미 채점된 답안의 수정 권한이 없다.
// 서버에서 같은 문제의 채점 완료를 확인한 경우에만 경합을 성공으로 간주한다.
export async function commitGrades(gameRef: DocumentReference, expected: Game, mode: GradeMode) {
  const roster = await getDocsFromServer(query(collection(gameRef, 'players'), orderBy('joinedAt', 'asc')))
  const players = roster.docs.map(player => player.ref)
  try {
    // 누락일 때만 새 트랜잭션으로 한 번 더 확인한다. 정상 문제는 한 번만 읽는다.
    const attempt = (confirm: boolean) => runTransaction(gameRef.firestore,
      tx => gradeAndReveal(tx, gameRef, players, expected, mode, confirm))
    if (await attempt(false)) return true
    return mode === 'retry' ? false : await attempt(true)
  } catch (error) {
    if ((error as { code?: string })?.code !== 'permission-denied') throw error
    const game = (await getDocFromServer(gameRef)).data() as Game | undefined
    const index = expected.currentQuestionIndex
    if (game?.currentQuestionIndex !== index || game.gradedQuestionIndex !== index) throw error
    return true
  }
}
