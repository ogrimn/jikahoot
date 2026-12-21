import type { Game } from "../types/firestore";
import { gameNowMs } from "./gameClock";
import { REVEAL_DURATION_SEC } from "./gameConfig";
import { questionRemainingMs } from "./gameTiming";

const RETRY_MS = 3000;
const CHECK_MS = 10000;

// 학생은 게임 문서를 쓰지 않는다. 먼저 도착한 최신 진행 상태를 유지하고
// 별도 조회와 실시간 구독이 서로를 추월해도 이미 지난 단계로 돌아가지 않는다.
function isNewer(current: Game, next: Game, confirmed: boolean) {
  if (next.status === "finished") return true;
  if (next.currentQuestionIndex !== current.currentQuestionIndex) {
    return next.currentQuestionIndex > current.currentQuestionIndex;
  }
  if (next.status !== "active") return false;
  if (Boolean(next.revealedChoiceId) !== Boolean(current.revealedChoiceId)) {
    return Boolean(next.revealedChoiceId);
  }
  // 재개할 때는 정지한 시간만큼 문제 시작 시각이 뒤로 이동한다.
  const start = current.currentQuestionStartedAt?.toMillis() ?? 0;
  const nextStart = next.currentQuestionStartedAt?.toMillis() ?? 0;
  if (nextStart !== start) return nextStart > start;
  // 짧게 멈췄다가 재개하면 시작 시각이 그대로일 수도 있다.
  // 정지 이후 시작한 직접 조회에서만 이 경우를 확정할 수 있다.
  if (confirmed && current.paused && !next.paused) return true;
  return (next.pausedAt?.toMillis() ?? 0) > (current.pausedAt?.toMillis() ?? 0);
}

// 진행 중에는 간격을 늘리되 마감/공개 종료 후에도 변화가 없으면 일찍 확인한다.
function checkDelay(game: Game | undefined) {
  if (!game || game.status === "lobby") return RETRY_MS;
  const now = gameNowMs();
  if (game.paused || now === null) return CHECK_MS;
  let remaining = questionRemainingMs(game, now);
  if (game.revealedChoiceId) {
    if (game.autoAdvance === false || !game.revealStartedAt) return CHECK_MS;
    remaining = game.revealStartedAt.toMillis() + REVEAL_DURATION_SEC * 1000 - now;
  }
  if (remaining === null) return CHECK_MS;
  return remaining <= 0 ? RETRY_MS : Math.min(CHECK_MS, remaining + 1000);
}

export function syncStudentGame(
  listen: (receive: (game: Game | null) => void, onError: (error: Error) => void) => () => void,
  read: () => Promise<Game | null>,
  onGame: (game: Game) => void,
  onError: (error: unknown) => void,
) {
  let current: Game | undefined;
  let recovering = false;
  let stopped = false;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout>;

  function schedule() {
    clearTimeout(timer);
    if (!stopped && !document.hidden && current?.status !== "finished") {
      timer = setTimeout(refresh, recovering ? RETRY_MS : checkDelay(current));
    }
  }

  function receive(game: Game | null, source: "live" | "read", confirmed = false) {
    if (stopped || !game || current?.status === "finished") return;
    if (current && !isNewer(current, game, confirmed)) {
      if (source === "live" && recovering && !isNewer(game, current, false)) {
        recovering = false;
        schedule();
      }
      return;
    }
    // 직접 조회가 실시간 구독보다 앞서면 구독이 따라올 때까지 짧은 간격을 유지한다.
    recovering = source === "read";
    current = game;
    onGame(game);
    schedule();
  }

  async function refresh() {
    clearTimeout(timer);
    if (stopped || pending || document.hidden || current?.status === "finished") return;
    // Lite는 요청 취소를 지원하지 않는다. 네트워크 전환 중 응답이 멎으면
    // 해당 요청을 만료시켜 다음 조회와 복귀 이벤트를 막지 않도록 한다.
    const request = setTimeout(() => {
      pending = undefined;
      schedule();
    }, 6000);
    pending = request;
    try {
      const before = current;
      const game = await read();
      if (pending === request) receive(game, "read", before === current);
    } catch (error) {
      if (!stopped && pending === request) onError(error);
    } finally {
      if (pending === request) {
        clearTimeout(request);
        pending = undefined;
        schedule();
      }
    }
  }

  const unsubscribe = listen(game => receive(game, "live"), (error) => {
    if (stopped) return;
    recovering = true;
    onError(error);
    void refresh();
  });
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("pageshow", refresh);
  window.addEventListener("online", refresh);
  schedule();

  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(pending);
    pending = undefined;
    unsubscribe();
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("pageshow", refresh);
    window.removeEventListener("online", refresh);
  };
}
