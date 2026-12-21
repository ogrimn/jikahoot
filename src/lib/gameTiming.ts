import type { Game } from '../types/firestore'
import { questionDurationSec, REVEAL_DURATION_SEC } from './gameConfig'

// 서버가 시작 시각을 확정하기 전이나 동기화 전에는 마감으로 판정하지 않는다.
export function questionRemainingMs(game: Game, now: number | null) {
  const startedAt = game.currentQuestionStartedAt?.toMillis()
  const current = game.paused ? game.pausedAt?.toMillis() : now
  if (startedAt == null || current == null) return null
  const duration = questionDurationSec(game.questionDurationSec) * 1000
  return Math.max(0, duration - Math.max(0, current - startedAt))
}

// 대시보드와 독립 게임 창이 동일한 규칙으로 정답 공개 및 다음 문제 시점을 결정한다.
export function autoAction(game: Game, now: number | null) {
  if (game.status !== 'active' || game.paused || now == null) return null
  if (!game.questions[game.currentQuestionIndex]) return null
  if (!game.revealedChoiceId) {
    return questionRemainingMs(game, now) === 0 ? 'reveal' : null
  }
  if (game.autoAdvance === false || !game.revealStartedAt) return null
  if (now - game.revealStartedAt.toMillis() >= REVEAL_DURATION_SEC * 1000) {
    return game.currentQuestionIndex + 1 === game.questions.length ? 'finish' : 'advance'
  }
  return null
}
