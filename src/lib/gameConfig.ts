export const QUESTION_DURATION_SEC = 20
export const BASE_POINTS_PER_CORRECT_ANSWER = 100
// 정답 공개 후 다음 문제로 자동 진행하기까지 대기 시간(자동 진행 ON일 때)
export const REVEAL_DURATION_SEC = 5

export const ANSWER_TIMES = [10, 20, 30, 40]

export function questionDurationSec(value: number | undefined) {
  return value !== undefined && ANSWER_TIMES.includes(value) ? value : QUESTION_DURATION_SEC
}
