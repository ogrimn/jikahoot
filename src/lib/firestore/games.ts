import { ExpectedInputError } from '@/lib/reportError'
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
} from 'firebase/firestore'
import { db } from '@/lib/firebase/client'
import { signInStudentAnonymously } from '@/lib/firebase/auth'
import type { Answer, Game, NicknameReservation, Player, PublicQuestion, Room } from '@/types/firestore'
import { GameChangedError, moveGame, readCurrentGame, type Move } from './gameProgress'
import { commitGrades, type GradeMode } from './grading'
import { watchSubmission } from './submission'
import { questionsStillApproved } from './questionReview'
import { gameNowMs, syncGameClock } from '@/lib/gameClock'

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

        if (!await questionsStillApproved(tx, roomRef, questions)) {
          throw new ExpectedInputError('승인된 문제가 변경됐어요. 최신 문제를 확인하고 다시 시작해 주세요.')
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

export function changeGame(gameCode: string, expected: Game, action: Move) {
  const ref = doc(db, 'games', gameCode)
  return runTransaction(db, tx => moveGame(tx, ref, expected, action))
}

export function pauseGame(gameCode: string, expected: Game) {
  const ref = doc(db, 'games', gameCode)
  return runTransaction(db, async tx => {
    const game = await readCurrentGame(tx, ref, expected)
    if (game.status !== 'active' || game.paused) throw new GameChangedError()
    tx.update(ref, { paused: true, pausedAt: serverTimestamp(), pauseRevision: (game.pauseRevision ?? 0) + 1 })
  })
}

// 재개: 일시정지된 시간(now - pausedAt)만큼 currentQuestionStartedAt을 뒤로 밀어
// 남은 시간을 그대로 이어가게 한다. pausedAt/startedAt이 없으면 플래그만 해제.
export async function resumeGame(gameCode: string, expected: Game) {
  if (gameNowMs() === null) await syncGameClock()
  const gameRef = doc(db, 'games', gameCode)
  await runTransaction(db, async (tx) => {
    const game = await readCurrentGame(tx, gameRef, expected)
    if (!game.paused || game.missingAnswerIndex === game.currentQuestionIndex) throw new GameChangedError()

    const pauseRevision = (game.pauseRevision ?? 0) + 1
    const startedAt = game.currentQuestionStartedAt
    const pausedAt = game.pausedAt
    if (!startedAt || !pausedAt) {
      tx.update(gameRef, { paused: false, pausedAt: null, pauseRevision })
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
      pauseRevision,
      currentQuestionStartedAt: Timestamp.fromMillis(startedAt.toMillis() + shift),
      ...(game.revealStartedAt
        ? { revealStartedAt: Timestamp.fromMillis(game.revealStartedAt.toMillis() + shift) }
        : {}),
    })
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

export function subscribeToSubmission(
  gameCode: string,
  playerUid: string,
  questionIndex: number,
  onSubmitted: () => void,
) {
  const ref = answerRef(gameCode, playerUid, questionIndex)
  return watchSubmission(
    receive => onSnapshot(ref, { includeMetadataChanges: true }, receive),
    onSubmitted,
  )
}

// 같은 탭에서 수동 진행과 자동 진행이 겹치면 명단 확인과 채점을 공유한다.
const pendingGrades = new Map<string, Promise<boolean>>()

// false는 정답 누락을 확인해 교사 선택을 기다리는 경우다. 조회 오류는 예외로 구분한다.
export async function finalizeQuestion(gameCode: string, game: Game, mode: GradeMode = 'normal') {
  const index = game.currentQuestionIndex
  if (game.status !== 'active' || game.gradedQuestionIndex === index) return true
  const key = [gameCode, index, game.pauseRevision ?? 0, !!game.paused, mode].join(':')
  const pending = pendingGrades.get(key)
  if (pending) return pending
  const work = commitGrades(doc(db, 'games', gameCode), game, mode)
    .finally(() => { pendingGrades.delete(key) })
  pendingGrades.set(key, work)
  return work
}
