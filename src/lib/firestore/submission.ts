type AnswerSnapshot = {
  exists(): boolean
  metadata: { fromCache: boolean; hasPendingWrites: boolean }
}

// 답안은 한 문제에 한 번만 제출할 수 있다. 교사의 제출 인원 표시에는
// 서버가 답안 생성을 확인한 뒤의 채점 결과가 필요하지 않다.
export function watchSubmission(
  listen: (receive: (snapshot: AnswerSnapshot) => void) => () => void,
  onSubmitted: () => void,
) {
  let active = true
  let unsubscribe: (() => void) | undefined
  unsubscribe = listen(snapshot => {
    if (!active || !snapshot.exists() || snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return
    stop()
    onSubmitted()
  })
  if (!active) unsubscribe()

  function stop() {
    if (!active) return
    active = false
    unsubscribe?.()
    unsubscribe = undefined
  }
  return stop
}
