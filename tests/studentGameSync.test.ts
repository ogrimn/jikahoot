import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Timestamp } from "firebase/firestore";
import { syncStudentGame } from "../src/lib/studentGameSync";
import type { Game } from "../src/types/firestore";

const at = (ms: number) => Timestamp.fromMillis(1_700_000_000_000 + ms);
const lobby: Game = {
  teacherUid: "teacher", status: "lobby", currentQuestionIndex: -1,
  questions: ["a", "b", "c"].map(id => ({ id, text: id, choices: [] })),
  currentQuestionStartedAt: null, questionDurationSec: 20, autoAdvance: true,
  createdAt: at(-1000), endedAt: null,
};
const first: Game = { ...lobby, status: "active", currentQuestionIndex: 0, currentQuestionStartedAt: at(0) };
const second: Game = { ...first, currentQuestionIndex: 1, currentQuestionStartedAt: at(25000) };

function setup(t: TestContext, read: () => Promise<Game | null>) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = Object.assign(new EventTarget(), { hidden: false });
  const browser = new EventTarget();
  Object.assign(globalThis, { document: page, window: browser });
  const seen: Game[] = [];
  const errors: unknown[] = [];
  const fetchGame = t.mock.fn(read);
  const unsubscribe = t.mock.fn();
  let send!: (game: Game | null) => void;
  let fail!: (error: Error) => void;
  const stop = syncStudentGame((receive, onError) => {
    send = receive;
    fail = onError;
    return unsubscribe;
  }, fetchGame, game => seen.push(game), error => errors.push(error));
  t.after(() => {
    stop();
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "window");
  });
  return { seen, send, fail, page, browser, stop, unsubscribe, errors, reads: () => fetchGame.mock.callCount() };
}

test("한 학생만 시작 알림을 놓쳐도 대기실에서 자동으로 첫 문제를 받는다", async t => {
  const s = setup(t, async () => first);
  s.send(lobby);
  t.mock.timers.tick(2999);
  assert.equal(s.reads(), 0);
  t.mock.timers.tick(1);
  await Promise.resolve();
  s.send(lobby);
  s.send(first);
  assert.deepEqual(s.seen, [lobby, first]);
});

test("첫 알림도 오지 않거나 탭이 숨겨진 동안 문제가 넘어가면 복귀 시 현재 문제를 받는다", async t => {
  let server = first;
  const s = setup(t, async () => server);
  t.mock.timers.tick(3000);
  await Promise.resolve();
  s.page.hidden = true;
  s.page.dispatchEvent(new Event("visibilitychange"));
  server = second;
  t.mock.timers.tick(60000);
  assert.equal(s.reads(), 1);
  s.page.hidden = false;
  s.page.dispatchEvent(new Event("visibilitychange"));
  s.browser.dispatchEvent(new Event("pageshow"));
  s.browser.dispatchEvent(new Event("online"));
  await Promise.resolve();
  assert.equal(s.reads(), 2);
  s.send(first);
  assert.deepEqual(s.seen, [first, second]);
});

test("직접 조회가 늦게 끝나도 최신 문제, 정답 공개, 종료 상태가 역행하지 않는다", async t => {
  const s = setup(t, async () => first);
  const reveal = { ...second, revealedChoiceId: "a", revealStartedAt: at(45000) };
  const finished: Game = { ...reveal, status: "finished", endedAt: at(50000) };
  s.send(lobby);
  s.browser.dispatchEvent(new Event("online"));
  s.send(second);
  await Promise.resolve();
  s.send(reveal);
  s.send(second);
  s.send(finished);
  s.send(first);
  t.mock.timers.tick(60000);
  s.browser.dispatchEvent(new Event("pageshow"));
  assert.equal(s.reads(), 1);
  assert.deepEqual(s.seen, [lobby, second, reveal, finished]);
});

test("일시정지와 재개를 반영하고 뒤늦게 도착한 정지 알림은 무시한다", async t => {
  const paused = { ...first, paused: true, pausedAt: at(1000) };
  const resumed = { ...first, paused: false, currentQuestionStartedAt: at(1500) };
  const s = setup(t, async () => resumed);
  s.send(first);
  s.send(paused);
  s.browser.dispatchEvent(new Event("online"));
  await Promise.resolve();
  s.send(paused);
  assert.deepEqual(s.seen, [first, paused, resumed]);
});

test("구독과 조회 실패 후 재시도하며 이탈 후에는 진행 중인 응답과 복귀 이벤트를 무시한다", async t => {
  let failed = false;
  const s = setup(t, async () => {
    if (failed) return second;
    failed = true;
    throw new Error("일시적인 조회 오류");
  });
  s.send(lobby);
  s.fail(new Error("구독 오류"));
  await Promise.resolve();
  assert.equal(s.errors.length, 2);
  t.mock.timers.tick(3000);
  await Promise.resolve();
  assert.deepEqual(s.seen, [lobby, second]);
  s.browser.dispatchEvent(new Event("online"));
  s.stop();
  await Promise.resolve();
  s.browser.dispatchEvent(new Event("online"));
  t.mock.timers.tick(60000);
  assert.equal(s.unsubscribe.mock.callCount(), 1);
  assert.equal(s.reads(), 3);
  assert.deepEqual(s.seen, [lobby, second]);
});

test("응답이 멎은 조회는 만료시키고 구독이 따라오면 잦은 조회를 멈춘다", async t => {
  let resolve!: (game: Game) => void;
  const hung = new Promise<Game>(done => { resolve = done; });
  let reads = 0;
  const s = setup(t, () => ++reads === 1 ? hung : Promise.resolve(first));
  s.send(lobby);
  t.mock.timers.tick(3000);
  t.mock.timers.tick(6000);
  t.mock.timers.tick(3000);
  await Promise.resolve();
  assert.deepEqual(s.seen, [lobby, first]);
  resolve(second);
  await Promise.resolve();
  assert.deepEqual(s.seen, [lobby, first]);
  t.mock.timers.tick(3000);
  await Promise.resolve();
  assert.equal(s.reads(), 3);
  s.send(first);
  t.mock.timers.tick(3000);
  assert.equal(s.reads(), 3);
});
