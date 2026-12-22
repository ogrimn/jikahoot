import { ExpectedInputError, reportError } from '@/lib/reportError'
import {
  collection,
  doc,
  getDoc,
  getDocFromCache,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore'
import { db } from '@/lib/firebase/client'
import { signInStudentAnonymously } from '@/lib/firebase/auth'
import type { Answer, Game, NicknameReservation, Player, PublicQuestion, Room } from '@/types/firestore'
import { streakBonusMultiplier, rankBonusMultiplier } from '@/types/firestore'
import { gameNowMs, syncGameClock } from '@/lib/gameClock'
import { BASE_POINTS_PER_CORRECT_ANSWER } from '@/lib/gameConfig'

// no 0/O/1/I/L — easy to read aloud and type on a Chromebook
const GAME_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const GAME_CODE_LENGTH = 6
const MAX_ATTEMPTS = 5

function generateGameCode(): string {
  let code = ''
  for (let i = 0; i < GAME_CODE_LENGTH; i++) {
    code += GAME_CODE_ALPHABET[Math.floor(Math.random() * GAME_CODE_ALPHABET.length)]
  }
  return code
}

function slugifyNickname(nickname: string): string {
  return 'n-' + nickname.trim().toLowerCase().replace(/\s+/g, '-').replace(/\//g, '-')
}

function shuffleChoicesForGame(questions: PublicQuestion[]): PublicQuestion[] {
  return questions.map((question) => {
    const shuffledChoices = [...question.choices]

    for (let index = shuffledChoices.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.random() * (index + 1))
      ;[shuffledChoices[index], shuffledChoices[swapIndex]] = [
        shuffledChoices[swapIndex],
        shuffledChoices[index],
      ]
    }

    return {
      ...question,
      choices: shuffledChoices,
    }
  })
}

// Creates a new game AND links it as the room's current session, atomically.
// If the room already points at a game that hasn't finished, that game is
// returned instead of creating a duplicate — this is what makes a reload, a
// double-click, or a second tab all converge on the same live session.
export async function createGame(
  roomId: string,
  ownerUid: string,
  questions: PublicQuestion[],
  questionDurationSec: number,
  autoAdvance: boolean,
): Promise<string> {
  const roomRef = doc(db, 'rooms', roomId)

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const code = generateGameCode()
    const gameRef = doc(db, 'games', code)

    try {
      return await runTransaction(db, async (tx) => {
        const roomSnap = await tx.get(roomRef)
        const room = roomSnap.data() as Room | undefined

        if (room?.currentGameId) {
          const existingSnap = await tx.get(doc(db, 'games', room.currentGameId))
          if (existingSnap.exists() && (existingSnap.data() as Game).status !== 'finished') {
            return room.currentGameId
          }
        }

        const snap = await tx.get(gameRef)
        if (snap.exists()) {
          throw new Error('GAME_CODE_TAKEN')
        }

        const shuffledQuestions = shuffleChoicesForGame(questions)
        const game: Game = {
          teacherUid: ownerUid,
          roomId,
          status: 'lobby',
          questions: shuffledQuestions,
          currentQuestionIndex: -1,
          questionDurationSec,
          autoAdvance,
          currentQuestionStartedAt: null,
          createdAt: serverTimestamp() as unknown as Game['createdAt'],
          endedAt: null,
        }
        tx.set(gameRef, game)
        tx.update(roomRef, {
          currentGameId: code,
          currentGameStatus: 'lobby',
          currentGameStartedAt: serverTimestamp(),
        })
        return code
      })
    } catch (err) {
      if (err instanceof Error && err.message === 'GAME_CODE_TAKEN') continue
      throw err
    }
  }

  throw new Error('게임 코드를 생성하지 못했습니다. 다시 시도해 주세요.')
}

// used by the home portal to tell a game code apart from a room code before
// routing a student into /play vs /submit
export async function gameExists(gameCode: string): Promise<boolean> {
  const snap = await getDoc(doc(db, 'games', gameCode))
  return snap.exists()
}

export function subscribeToGame(gameCode: string, callback: (game: Game | null) => void) {
  return onSnapshot(doc(db, 'games', gameCode), (snap) => {
    callback(snap.exists() ? (snap.data() as Game) : null)
  })
}

// 학생은 문서 내용이 그대로여도 서버 연결이 끊겼다가 회복되는 시점을 알아야 한다.
export function subscribeToStudentGame(
  gameCode: string,
  callback: (game: Game | null, fromCache: boolean) => void,
  onError: (error: Error) => void,
) {
  return onSnapshot(doc(db, 'games', gameCode), { includeMetadataChanges: true }, (snap) => {
    callback(snap.exists() ? (snap.data() as Game) : null, snap.metadata.fromCache)
  }, onError)
}

// 일반 SDK의 getDocFromServer도 실시간 리스너를 사용한다. 동일한 연결이
// 지연될 때에도 조회가 가능하도록 같은 로그인으로 Lite의 독립 요청을 보낸다.
export async function readStudentGame(gameCode: string): Promise<Game | null> {
  const lite = await import('firebase/firestore/lite')
  const ref = lite.doc(lite.getFirestore(db.app), 'games', gameCode)
  const snap = await lite.getDoc(ref)
  return snap.exists() ? (snap.data() as Game) : null
}

export async function readCachedGame(gameCode: string): Promise<Game | null> {
  const snap = await getDocFromCache(doc(db, 'games', gameCode))
  return snap.exists() ? (snap.data() as Game) : null
}

export type PlayerWithId = Player & { id: string }

export function subscribeToPlayers(
  gameCode: string,
  callback: (players: PlayerWithId[]) => void,
  onLobbyClosed?: () => void,
) {
  const q = query(collection(db, 'games', gameCode, 'players'), orderBy('joinedAt', 'asc'))
  return onSnapshot(
    q,
    (snapshot) => {
      callback(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Player) })))
    },
    (error) => {
      if (error.code === 'permission-denied') onLobbyClosed?.()
    },
  )
}

export function subscribeToPlayer(
  gameCode: string,
  playerUid: string,
  callback: (player: Player | null) => void,
) {
  return onSnapshot(doc(db, 'games', gameCode, 'players', playerUid), (snap) => {
    callback(snap.exists() ? (snap.data() as Player) : null)
  })
}

export async function joinGame(
  gameCode: string,
  nickname: string,
): Promise<{ authorUid: string; nickname: string }> {
  const cred = await signInStudentAnonymously()
  const playerUid = cred.user.uid
  const slug = slugifyNickname(nickname)

  const gameRef = doc(db, 'games', gameCode)
  const nicknameRef = doc(db, 'games', gameCode, 'nicknames', slug)
  const playerRef = doc(db, 'games', gameCode, 'players', playerUid)

  await runTransaction(db, async (tx) => {
    const gameSnap = await tx.get(gameRef)
    if (!gameSnap.exists()) {
      throw new ExpectedInputError('게임 코드를 찾을 수 없어요. 선생님께 다시 확인해 주세요.')
    }
    if ((gameSnap.data() as Game).status !== 'lobby') {
      throw new ExpectedInputError('이미 시작했거나 끝난 게임이에요.')
    }

    const nicknameSnap = await tx.get(nicknameRef)
    if (nicknameSnap.exists()) {
      throw new ExpectedInputError('이미 사용 중인 닉네임이에요. 다른 이름을 입력해 주세요.')
    }

    const reservation: NicknameReservation = { playerUid }
    tx.set(nicknameRef, reservation)

    const player: Player = {
      nickname,
      joinedAt: serverTimestamp() as unknown as Player['joinedAt'],
      totalScore: 0,
      currentStreak: 0,
    }
    tx.set(playerRef, player)
  })

  return { authorUid: playerUid, nickname }
}

export async function removePlayerFromGame(
  gameCode: string,
  playerUid: string,
  nickname: string,
) {
  const slug = slugifyNickname(nickname)
  await runTransaction(db, async (tx) => {
    tx.delete(doc(db, 'games', gameCode, 'players', playerUid))
    tx.delete(doc(db, 'games', gameCode, 'nicknames', slug))
  })
}

export async function advanceQuestion(gameCode: string, nextIndex: number) {
  const gameRef = doc(db, 'games', gameCode)
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(gameRef)
    if (!snap.exists()) return
    const game = snap.data() as Game

    // 이미 종료된 게임은 다시 진행시키지 않는다 — 마감 순간 수동 '지금 종료'와
    // 자동 진행이 경합해 finishGame 직후 advanceQuestion이 실행되면 finished 게임이
    // active로 되살아날 수 있어서다.
    if (game.status === 'finished') return
    // 단조 증가: 이미 그 문제(또는 이후)로 가 있으면 무시 — stale 자동/수동 호출이
    // 같은 문제로 다시 넘겨 타이머를 리셋하는 것을 막는다. (lobby는 index -1이라
    // 첫 진행 nextIndex 0이 정상 통과)
    if (game.currentQuestionIndex >= nextIndex) return

    tx.update(gameRef, {
      status: 'active',
      currentQuestionIndex: nextIndex,
      currentQuestionStartedAt: serverTimestamp(),
      // 새 문제로 넘어가면 일시정지·정답 공개 상태는 항상 해제
      paused: false,
      pausedAt: null,
      revealedChoiceId: null,
      revealStartedAt: null,
    })
  })
}

// 정답 공개: 문제 마감 시(타이머 종료 또는 전원 응답) 방장이 현재 문제의 정답 보기
// id를 게임 문서에 기록한다. 이후 학생/교사 화면이 정답을 강조하고, 공개 후 자동 진행
// (또는 교사의 다음 문제)로 넘어간다. 이미 공개됐거나 active가 아니면 무시(멱등).
export async function revealAnswer(
  gameCode: string,
  questionIndex: number,
  correctChoiceId: string,
) {
  const gameRef = doc(db, 'games', gameCode)
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(gameRef)
    if (!snap.exists()) return
    const game = snap.data() as Game
    if (game.status !== 'active') return
    // 다른 문제거나 이미 공개된 상태면 무시(자동/수동 경합 방지)
    if (game.currentQuestionIndex !== questionIndex) return
    if (game.revealedChoiceId) return

    tx.update(gameRef, {
      revealedChoiceId: correctChoiceId,
      revealStartedAt: serverTimestamp(),
    })
  })
}

// 진행 중 일시정지: 타이머를 pausedAt 시점에 고정한다(표시/자동진행 게이팅은
// 클라이언트에서 paused 플래그로 처리).
export function pauseGame(gameCode: string) {
  return updateDoc(doc(db, 'games', gameCode), {
    paused: true,
    pausedAt: serverTimestamp(),
  })
}

// 재개: 일시정지된 시간(now - pausedAt)만큼 currentQuestionStartedAt을 뒤로 밀어
// 남은 시간을 그대로 이어가게 한다. pausedAt/startedAt이 없으면 플래그만 해제.
export async function resumeGame(gameCode: string) {
  if (gameNowMs() === null) await syncGameClock()
  const gameRef = doc(db, 'games', gameCode)
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(gameRef)
    if (!snap.exists()) return
    const game = snap.data() as Game

    const startedAt = game.currentQuestionStartedAt
    const pausedAt = game.pausedAt
    if (!startedAt || !pausedAt) {
      tx.update(gameRef, { paused: false, pausedAt: null })
      return
    }

    // 일시정지된 시간만큼 진행 중이던 시각들을 함께 뒤로 밀어 남은 시간을 보존한다:
    // 문제 타이머(currentQuestionStartedAt)와, 공개 단계라면 정답 공개 카운트다운
    // (revealStartedAt)까지. revealStartedAt을 안 밀면 남은 공개 시간보다 오래 정지했을 때
    // 재개 즉시 다음 문제로 넘어가 5초 공개가 잘린다.
    const now = gameNowMs()
    if (now === null) throw new Error('게임 시각을 확인하지 못했습니다.')
    const shift = Math.max(0, now - pausedAt.toMillis())
    tx.update(gameRef, {
      paused: false,
      pausedAt: null,
      currentQuestionStartedAt: Timestamp.fromMillis(startedAt.toMillis() + shift),
      ...(game.revealStartedAt
        ? { revealStartedAt: Timestamp.fromMillis(game.revealStartedAt.toMillis() + shift) }
        : {}),
    })
  })
}

// also flips the room's currentGameStatus to 'finished' (read from the game
// doc itself, so callers never need to pass teacherUid separately) — the
// room keeps pointing at this game so its results stay reachable until the
// teacher explicitly dismisses it via clearCurrentGame ("다시 시작")
export async function finishGame(gameCode: string) {
  const gameRef = doc(db, 'games', gameCode)
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(gameRef)
    if (!snap.exists()) return
    const game = snap.data() as Game

    // the current-game pointer lives on the room (roomId); legacy games predate
    // the roomId field, where roomId == teacherUid for the primary room.
    const roomId = game.roomId ?? game.teacherUid
    const roomRef = doc(db, 'rooms', roomId)
    // the room may have been deleted while this game was still open — read it
    // first (all tx reads precede writes) and only touch it if it still exists,
    // so finishing the game never fails on a tx.update against a missing room.
    const roomSnap = await tx.get(roomRef)

    tx.update(gameRef, {
      status: 'finished',
      endedAt: serverTimestamp(),
    })
    if (roomSnap.exists()) {
      tx.update(roomRef, {
        currentGameStatus: 'finished',
      })
    }
  })
}

export function resetStreak(gameCode: string, playerUid: string) {
  return updateDoc(doc(db, 'games', gameCode, 'players', playerUid), {
    currentStreak: 0,
  })
}

function answerRef(gameCode: string, playerUid: string, questionIndex: number) {
  return doc(db, 'games', gameCode, 'players', playerUid, 'answers', String(questionIndex))
}

export function submitAnswer(
  gameCode: string,
  playerUid: string,
  questionIndex: number,
  choiceId: string,
) {
  const answer: Answer = {
    choiceId,
    answeredAt: serverTimestamp() as unknown as Answer['answeredAt'],
    isCorrect: null,
    pointsEarned: null,
  }
  return setDoc(answerRef(gameCode, playerUid, questionIndex), answer)
}

export function subscribeToAnswer(
  gameCode: string,
  playerUid: string,
  questionIndex: number,
  callback: (answer: Answer | null) => void,
) {
  return onSnapshot(answerRef(gameCode, playerUid, questionIndex), (snap) => {
    callback(snap.exists() ? (snap.data() as Answer) : null)
  })
}

// called right before the host advances past a question (or ends the game).
// This is the only place grading happens: the rank bonus needs every
// player's answer at once to compare submission order, so nothing is graded
// live while the question is still active — students see a "grading..."
// state (PlayingGame.tsx) until the host advances.
export async function finalizeQuestion(
  gameCode: string,
  playerIds: string[],
  questionIndex: number,
  correctChoiceId: string,
) {
  const entries = await Promise.all(
    playerIds.map(async (playerUid) => {
      try {
        const snap = await getDoc(answerRef(gameCode, playerUid, questionIndex))
        return { playerUid, answer: snap.exists() ? (snap.data() as Answer) : null }
      } catch (err) {
        reportError('grading.read', err)
        console.error('finalizeQuestion: 답안 조회 실패', err)
        return { playerUid, answer: null }
      }
    }),
  )

  const correctByRank = entries
    .filter((entry) => entry.answer && entry.answer.choiceId === correctChoiceId)
    .sort((a, b) => a.answer!.answeredAt.toMillis() - b.answer!.answeredAt.toMillis())
  const correctCount = correctByRank.length
  const rankByPlayerId = new Map(correctByRank.map((entry, index) => [entry.playerUid, index + 1]))

  await Promise.all(
    entries.map(async ({ playerUid, answer }) => {
      try {
        if (!answer) {
          await resetStreak(gameCode, playerUid)
          return
        }
        if (answer.isCorrect !== null) return

        const isCorrect = answer.choiceId === correctChoiceId
        const rankMultiplier = isCorrect
          ? rankBonusMultiplier(rankByPlayerId.get(playerUid)!, correctCount)
          : 1
        await gradeAnswer(gameCode, playerUid, questionIndex, isCorrect, rankMultiplier)
      } catch (err) {
        reportError('grading.finalize', err)
        console.error('finalizeQuestion: 답안 정리 실패', err)
      }
    }),
  )
}

// grades a single answer and folds the result into the player's running
// score/streak; only ever called from finalizeQuestion, which is the only
// place that knows the correct choice and every player's submission rank
export async function gradeAnswer(
  gameCode: string,
  playerUid: string,
  questionIndex: number,
  isCorrect: boolean,
  rankMultiplier: number,
) {
  const playerRef = doc(db, 'games', gameCode, 'players', playerUid)
  const aRef = answerRef(gameCode, playerUid, questionIndex)

  await runTransaction(db, async (tx) => {
    // 트랜잭션 안에서 답안을 다시 읽어 멱등성 확보: 이미 채점된 답안이면
    // (자동 진행과 수동 진행이 마감 순간 동시에 finalize를 부르는 경우 등) 점수를
    // 다시 더하지 않는다. finalizeQuestion의 트랜잭션 밖 검사만으로는 동시 실행 시
    // 이중 채점 여지가 있었다.
    const answerSnap = await tx.get(aRef)
    if (!answerSnap.exists() || (answerSnap.data() as Answer).isCorrect !== null) return

    const playerSnap = await tx.get(playerRef)
    const player = playerSnap.data() as Player

    const newStreak = isCorrect ? player.currentStreak + 1 : 0
    const points = isCorrect
      ? Math.round(BASE_POINTS_PER_CORRECT_ANSWER * streakBonusMultiplier(newStreak) * rankMultiplier)
      : 0

    tx.update(aRef, {
      isCorrect,
      pointsEarned: points,
    })
    tx.update(playerRef, {
      totalScore: player.totalScore + points,
      currentStreak: newStreak,
    })
  })
}

