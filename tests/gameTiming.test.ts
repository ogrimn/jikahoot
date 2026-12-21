import assert from "node:assert/strict";
import { test } from "node:test";
import { Timestamp } from "firebase/firestore";
import { GET } from "../src/app/api/game-time/route";
import { gameNowMs, syncGameClock } from "../src/lib/gameClock";
import { autoAction, questionRemainingMs } from "../src/lib/gameTiming";
import type { Game } from "../src/types/firestore";

const start = 1_700_000_000_000;
const at = (ms: number) => Timestamp.fromMillis(start + ms);
const game: Game = {
  teacherUid: "teacher",
  status: "active",
  questions: ["a", "b", "c"].map((id) => ({ id, text: id, choices: [] })),
  currentQuestionIndex: 0,
  questionDurationSec: 20,
  autoAdvance: true,
  currentQuestionStartedAt: at(0),
  createdAt: at(-1000),
  endedAt: null,
};

test("기준 시각은 캐시되지 않으며 매 요청의 서버 시각을 반환한다", async (t) => {
  const clock = t.mock.method(Date, "now", () => start);
  const response = GET();
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { now: start });
  clock.mock.mockImplementation(() => start + 2000);
  assert.deepEqual(await GET().json(), { now: start + 2000 });
});

test("동기화 실패 시 기기 시각으로 진행하지 않고 재시도 후 3문제를 75초에 끝낸다", async (t) => {
  let elapsed = 0;
  let skew = 15_500;
  t.mock.method(Date, "now", () => start + elapsed + skew);
  t.mock.method(performance, "now", () => elapsed);
  const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  await assert.rejects(syncGameClock());
  assert.equal(gameNowMs(), null);
  assert.equal(autoAction(game, gameNowMs()), null);

  request.mock.mockImplementation(async () => Response.json({ now: start }));
  await Promise.all([syncGameClock(), syncGameClock()]);
  assert.equal(request.mock.callCount(), 2);

  const current = { ...game };
  const transitions = [];
  for (; elapsed <= 75_000; elapsed += 500) {
    // 게임 도중 기기 날짜를 바꿔도 진행 속도는 그대로여야 한다.
    if (elapsed === 26_000) skew = -60_000;
    if (elapsed === 51_000) skew = 3_600_000;
    const action = autoAction(current, gameNowMs());
    if (!action) continue;
    transitions.push([action, elapsed]);
    if (action === "reveal") {
      current.revealedChoiceId = "c0";
      current.revealStartedAt = at(elapsed);
    } else if (action === "advance") {
      current.currentQuestionIndex++;
      current.currentQuestionStartedAt = at(elapsed);
      current.revealedChoiceId = null;
      current.revealStartedAt = null;
    } else {
      break;
    }
  }
  assert.deepEqual(transitions, [
    ["reveal", 20_000], ["advance", 25_000],
    ["reveal", 45_000], ["advance", 50_000],
    ["reveal", 70_000], ["finish", 75_000],
  ]);
});

test("잘못된 답변 시간은 20초로 복구하고 설정 화면의 허용값은 유지한다", () => {
  for (const duration of [undefined, 0, -1, 5, NaN, Infinity, "10", null, 10, 20, 30, 40]) {
    const current = { ...game, questionDurationSec: duration as number };
    const ms = (typeof duration === "number" && [10, 20, 30, 40].includes(duration) ? duration : 20) * 1000;
    assert.equal(questionRemainingMs(current, start), ms);
    assert.equal(autoAction(current, start + ms - 1), null);
    assert.equal(autoAction(current, start + ms), "reveal");
  }
});

test("일시정지·서버 기록 대기·대기실·종료 상태에서는 자동 진행하지 않는다", () => {
  const later = start + 90_000;
  for (const patch of [
    { status: "lobby" }, { status: "finished" }, { currentQuestionIndex: -1 },
    { currentQuestionStartedAt: null }, { currentQuestionStartedAt: at(100_000) },
    { paused: true }, { revealedChoiceId: "c0", revealStartedAt: null },
    { paused: true, revealedChoiceId: "c0", revealStartedAt: at(20_000) },
  ] satisfies Partial<Game>[]) {
    assert.equal(autoAction({ ...game, ...patch }, later), null);
  }
  assert.equal(questionRemainingMs({ ...game, paused: true, pausedAt: at(8000) }, later), 12_000);
});

test("수동 진행은 정답을 공개하고 마지막 문제에서도 교사의 종료를 기다린다", () => {
  const manual = { ...game, autoAdvance: false, currentQuestionIndex: 2 };
  assert.equal(autoAction(manual, start + 20_000), "reveal");
  const revealed = { ...manual, revealedChoiceId: "c0", revealStartedAt: at(20_000) };
  assert.equal(autoAction(revealed, start + 60_000), null);
});
