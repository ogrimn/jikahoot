import { useEffect, useState } from 'react'
import { gameNowMs, syncGameClock } from './gameClock'
import { reportError } from './reportError'

// 최초 동기화 전에는 기기 시계로 마감을 추측하지 않는다.
export function useNow(intervalMs: number) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    let disposed = false
    let retry: ReturnType<typeof setTimeout>
    const tick = () => setNow(gameNowMs())
    function sync() {
      clearTimeout(retry)
      syncGameClock().then(() => {
        if (!disposed) tick()
      }).catch((error) => {
        if (disposed) return
        reportError('game.syncClock', error)
        clearTimeout(retry)
        retry = setTimeout(sync, 5000)
      })
    }
    // 일부 기기에서 절전 중에는 performance.now()가 멈춘다.
    function onVisible() {
      if (document.visibilityState === 'visible') sync()
    }
    sync()
    const id = setInterval(tick, intervalMs)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      disposed = true
      clearTimeout(retry)
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [intervalMs])
  return now
}
