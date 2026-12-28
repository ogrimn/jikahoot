import type { Game } from "../types/firestore";
import { gameNowMs } from "./gameClock";
import { questionDurationSec, REVEAL_DURATION_SEC } from "./gameConfig";
import { questionRemainingMs } from "./gameTiming";

const RETRY_MS = 3000;
const GRACE_MS = 2000;

// 터치스크린이 달린 크롬북도 일반 교실 기기다. 화면 폭이나 터치 여부로 분류하지 않는다.
export function needsMobileStartCheck(userAgent: string) {
  return !/CrOS/i.test(userAgent) && /iPhone|iPod|Android.*Mobile|Windows Phone/i.test(userAgent);
}

// 학생은 게임 문서를 쓰지 않는다. 먼저 도착한 최신 진행 상태를 유지하고
// 별도 조회와 실시간 구독이 서로를 추월해도 이미 지난 단계로 돌아가지 않는다.
function isNewer(current: Game, next: Game, confirmed: boolean) {
  if (next.status === "finished") return true;
  if (next.currentQuestionIndex !== current.currentQuestionIndex) {
    return next.currentQuestionIndex > current.currentQuestionIndex;
  }
  if (next.status !== "active") return false;
  if ((next.pauseRevision ?? 0) !== (current.pauseRevision ?? 0)) {
    return (next.pauseRevision ?? 0) > (current.pauseRevision ?? 0);
  }
  if (Boolean(next.revealedChoiceId) !== Boolean(current.revealedChoiceId)) {
    return Boolean(next.revealedChoiceId);
  }
  // 재개할 때는 정지한 시간만큼 문제 시작 시각이 뒤로 이동한다.
  const start = current.currentQuestionStartedAt?.toMillis() ?? 0;
  const nextStart = next.currentQuestionStartedAt?.toMillis() ?? 0;
  if (nextStart !== start) return nextStart > start;
  // 짧게 멈췄다가 재개하면 시작 시각이 그대로일 수도 있다.
  // 같은 실시간 구독에서 순서대로 받았거나 정지 후 시작한 조회라면 재개를 확정한다.
  if (confirmed && current.paused && !next.paused) return true;
  return (next.pausedAt?.toMillis() ?? 0) > (current.pausedAt?.toMillis() ?? 0);
}

// 정상 연결에서는 문제 마감 또는 자동 진행이 지나도 화면이 그대로일 때만 조회한다.
function checkDelay(game: Game | undefined) {
  if (!game || game.status === "lobby") return RETRY_MS;
  if (game.paused || (game.revealedChoiceId && game.autoAdvance === false)) return null;
  const now = gameNowMs();
  if (now === null) {
    const duration = game.revealedChoiceId ? REVEAL_DURATION_SEC : questionDurationSec(game.questionDurationSec);
    return duration * 1000 + GRACE_MS;
  }
  const remaining = game.revealedChoiceId && game.revealStartedAt
    ? game.revealStartedAt.toMillis() + REVEAL_DURATION_SEC * 1000 - now
    : questionRemainingMs(game, now);
  return remaining === null || remaining <= 0 ? RETRY_MS : remaining + GRACE_MS;
}

type Receive = (game: Game | null, fromCache?: boolean) => void;

export function syncStudentGame(
  listen: (receive: Receive, onError: (error: Error) => void) => () => void,
  read: () => Promise<Game | null>,
  onGame: (game: Game) => void,
  onError: (error: unknown) => void,
  readCache: () => Promise<Game | null>,
  mobile = needsMobileStartCheck(navigator.userAgent),
) {
  let current: Game | undefined;
  let resumedPauseMs: number | undefined;
  let recovering = false;
  let retry = false;
  let stopped = false;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout>;

  function schedule() {
    clearTimeout(timer);
    if (stopped || pending || document.hidden || current?.status === "finished") return;
    const delay = recovering || retry ? RETRY_MS : checkDelay(current);
    if (delay === null) return;
    const localOnly = !mobile && !recovering && !retry && current?.status === "lobby";
    timer = setTimeout(localOnly ? checkCachedStart : refresh, delay);
  }

  // 크롬북에서는 SDK에 이미 도착한 변경만 확인한다. 서버 읽기는 발생하지 않는다.
  async function checkCachedStart() {
    if (stopped || document.hidden || current?.status !== "lobby") return;
    try {
      const game = await readCache();
      if (game && game.status !== "lobby" && current?.status === "lobby") {
        receive(game, "cache");
        return;
      }
    } catch {
      // 캐시에 대기실 문서조차 남아 있지 않으면 직접 조회로 복구한다.
      if (current?.status === "lobby") return refresh();
    }
    schedule();
  }

  function receive(game: Game | null, source: "live" | "cache" | "read", confirmed = false) {
    if (stopped || current?.status === "finished") return;
    // 조회·캐시 응답이 늦게 와도 이미 끝난 정지는 다시 적용하지 않는다.
    if (game?.status === "active" && game.pausedAt && game.pausedAt.toMillis() === resumedPauseMs) return;
    if (source === "cache") recovering = true;
    if (source !== "cache" && game) retry = false;
    const ordered = source === "live" && !recovering;
    if (game && (!current || isNewer(current, game, confirmed || ordered))) {
      if (current?.paused && !game.paused) resumedPauseMs = current.pausedAt?.toMillis();
      // 직접 조회가 앞서면 실시간 구독이 따라올 때까지 짧은 간격을 유지한다.
      recovering = source !== "live";
      current = game;
      onGame(game);
    } else if (source === "live" && game && current && !isNewer(game, current, false)) {
      recovering = false;
    }
    schedule();
  }

  async function refresh() {
    clearTimeout(timer);
    if (stopped || pending || document.hidden || current?.status === "finished") return;
    // 네트워크 전환 중 응답이 멎어도 다음 조회와 복귀 이벤트를 막지 않는다.
    const before = current;
    const timeout = new Promise<null>(resolve => {
      pending = setTimeout(() => resolve(null), 6000);
    });
    try {
      const game = await Promise.race([read(), timeout]);
      if (!game && before === current) retry = true;
      receive(game, "read", before === current);
    } catch (error) {
      if (!stopped) {
        if (before === current) retry = true;
        onError(error);
      }
    } finally {
      clearTimeout(pending);
      pending = undefined;
      schedule();
    }
  }

  // 시작하면 학생의 명단 읽기 권한이 사라진다. 게임 알림이 먼저 도착할
  // 시간을 주고 여전히 로비인 기기에서만 따로 확인한다.
  function lobbyClosed() {
    if (stopped || current?.status !== "lobby") return;
    recovering = true;
    clearTimeout(timer);
    timer = setTimeout(refresh, 500);
  }

  function restored(event: PageTransitionEvent) {
    if (event.persisted) void refresh();
  }

  const unsubscribe = listen((game, cached) => receive(game, cached ? "cache" : "live"), (error) => {
    if (stopped) return;
    recovering = true;
    onError(error);
    void refresh();
  });
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("pageshow", restored);
  window.addEventListener("online", refresh);
  schedule();

  function stop() {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(pending);
    pending = undefined;
    unsubscribe();
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("pageshow", restored);
    window.removeEventListener("online", refresh);
  }
  return { stop, lobbyClosed, refresh };
}
