// 한 탭의 여러 방과 교사 화면이 같은 기준 시각과 진행 중인 요청을 공유한다.
// 응답을 받은 시점부터 경과 시간을 더해 네트워크 지연으로 마감이 당겨지지 않게 한다.
let anchor: { serverMs: number; receivedAt: number } | null = null;
let pending: Promise<void> | null = null;

export function gameNowMs(): number | null {
  if (!anchor) return null;
  return anchor.serverMs + (performance.now() - anchor.receivedAt);
}

async function fetchTime() {
  const response = await fetch("/api/game-time", {
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("게임 시각을 확인하지 못했습니다.");
  const { now } = await response.json();
  if (!Number.isSafeInteger(now) || now <= 0) throw new Error("잘못된 서버 시각입니다.");
  anchor = { serverMs: now, receivedAt: performance.now() };
}

export function syncGameClock() {
  pending ??= fetchTime().finally(() => { pending = null; });
  return pending;
}
