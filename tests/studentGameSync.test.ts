import assert from "node:assert/strict";
import { setMaxListeners } from "node:events";
import { test, type TestContext } from "node:test";
import { Timestamp } from "firebase/firestore";
import { needsMobileStartCheck, syncStudentGame } from "../src/lib/studentGameSync";
import type { Game } from "../src/types/firestore";

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const at = (ms: number) => Timestamp.fromMillis(1_700_000_000_000 + ms);
const lobby: Game = {
  teacherUid: "teacher", status: "lobby", currentQuestionIndex: -1,
  questions: ["a", "b", "c"].map(id => ({ id, text: id, choices: [] })),
  currentQuestionStartedAt: null, questionDurationSec: 20, autoAdvance: true,
  createdAt: at(-1000), endedAt: null,
};
const first: Game = { ...lobby, status: "active", currentQuestionIndex: 0, currentQuestionStartedAt: at(0) };
const second: Game = { ...first, currentQuestionIndex: 1, currentQuestionStartedAt: at(25000) };

function setup(t: TestContext, read: () => Promise<Game | null>, mobile = false, cache = async () => lobby) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = Object.assign(new EventTarget(), { hidden: false });
  const browser = new EventTarget();
  Object.assign(globalThis, { document: page, window: browser });
  const seen: Game[] = [];
  const errors: unknown[] = [];
  const fetchGame = t.mock.fn(read);
  const unsubscribe = t.mock.fn();
  let send!: (game: Game | null, cached?: boolean) => void;
  let fail!: (error: Error) => void;
  const { stop, lobbyClosed, refresh } = syncStudentGame((receive, onError) => {
    send = receive;
    fail = onError;
    return unsubscribe;
  }, fetchGame, game => seen.push(game), error => errors.push(error), cache, mobile);
  t.after(() => {
    stop();
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "window");
  });
  return { seen, send, fail, page, browser, stop, lobbyClosed, refresh, unsubscribe, errors, reads: () => fetchGame.mock.callCount() };
}

test("휴대폰이 아무 신호 없이 시작 알림을 놓쳐도 대기실에서 자동으로 첫 문제를 받는다", async t => {
  const s = setup(t, async () => first, true);
  s.send(lobby);
  t.mock.timers.tick(2999);
  assert.equal(s.reads(), 0);
  t.mock.timers.tick(1);
  await flush();
  s.send(lobby);
  s.send(first);
  assert.deepEqual(s.seen, [lobby, first]);
});

test("첫 알림도 오지 않거나 탭이 숨겨진 동안 문제가 넘어가면 복귀 시 현재 문제를 받는다", async t => {
  let server = first;
  const s = setup(t, async () => server);
  t.mock.timers.tick(3000);
  await flush();
  s.page.hidden = true;
  s.page.dispatchEvent(new Event("visibilitychange"));
  server = second;
  t.mock.timers.tick(60000);
  assert.equal(s.reads(), 1);
  s.page.hidden = false;
  s.page.dispatchEvent(new Event("visibilitychange"));
  s.browser.dispatchEvent(new Event("pageshow"));
  s.browser.dispatchEvent(new Event("online"));
  await flush();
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
  await flush();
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
  await flush();
  s.send(paused);
  assert.deepEqual(s.seen, [first, paused, resumed]);
});

test("짧은 정지 후 문제 시작 시각이 그대로여도 순서대로 들어온 재개 알림을 반영한다", t => {
  const paused = { ...first, paused: true, pausedAt: at(500) };
  const resumed = { ...first, paused: false, pausedAt: null };
  const s = setup(t, async () => resumed);
  s.send(first);
  s.send(paused);
  s.send(resumed);
  assert.deepEqual(s.seen, [first, paused, resumed]);
  assert.equal(s.reads(), 0);
});

test("직접 조회가 먼저 받은 정지 상태를 뒤늦은 정지 전 알림으로 해제하지 않는다", async t => {
  const paused = { ...first, paused: true, pausedAt: at(500) };
  const s = setup(t, async () => paused);
  s.send(first);
  await s.refresh();
  s.send(first);
  assert.deepEqual(s.seen, [first, paused]);
});

test("재개 후 늦게 도착한 정지 응답은 무시하고 다음 정지는 허용한다", async t => {
  const paused = { ...first, paused: true, pausedAt: at(500) };
  const again = { ...paused, pausedAt: at(1500) };
  const s = setup(t, async () => paused);
  s.send(paused);
  const pending = s.refresh();
  s.send(first);
  await pending;
  s.send(again);
  assert.deepEqual(s.seen, [paused, first, again]);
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
  await flush();
  assert.equal(s.errors.length, 2);
  t.mock.timers.tick(3000);
  await flush();
  assert.deepEqual(s.seen, [lobby, second]);
  s.browser.dispatchEvent(new Event("online"));
  s.stop();
  await flush();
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
  const s = setup(t, () => ++reads === 1 ? hung : Promise.resolve(first), true);
  s.send(lobby);
  t.mock.timers.tick(3000);
  t.mock.timers.tick(6000);
  await flush();
  t.mock.timers.tick(3000);
  await flush();
  assert.deepEqual(s.seen, [lobby, first]);
  resolve(second);
  await flush();
  assert.deepEqual(s.seen, [lobby, first]);
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(s.reads(), 3);
  s.send(first);
  t.mock.timers.tick(3000);
  assert.equal(s.reads(), 3);
});

test("터치 크롬북은 휴대폰 확인 주기를 적용하지 않는다", () => {
  assert.equal(needsMobileStartCheck("Mozilla/5.0 (X11; CrOS x86_64 16093.0.0) Chrome/130.0"), false);
  assert.equal(needsMobileStartCheck("Mozilla/5.0 (Linux; Android 13; Pixel) Chrome/132.0 Mobile Safari/537.36"), true);
  assert.equal(needsMobileStartCheck("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"), true);
});

test("정상 크롬북 30대는 5분 대기 후 게임이 시작될 때까지 추가 조회가 없다", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = new EventTarget();
  const browser = new EventTarget();
  setMaxListeners(30, page, browser);
  Object.assign(globalThis, { document: page, window: browser });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "window");
  });
  const students = Array.from({ length: 30 }, () => {
    const read = t.mock.fn(async () => first);
    let send!: (game: Game | null, cached?: boolean) => void;
    const session = syncStudentGame(receive => {
      send = receive;
      return () => {};
    }, read, () => {}, error => { throw error; }, async () => lobby, false);
    send(lobby, true);
    send(lobby, false);
    return { ...session, send, read };
  });
  for (let i = 0; i < 100; i++) {
    t.mock.timers.tick(3000);
    await flush();
  }
  students.forEach(student => student.lobbyClosed());
  t.mock.timers.tick(200);
  students.forEach(student => student.send(first));
  t.mock.timers.tick(500);
  assert.equal(students.reduce((total, student) => total + student.read.mock.callCount(), 0), 0);
  students.forEach(student => student.stop());
});

test("크롬북은 명단 접근이 닫힌 후에도 대기실이면 해당 기기만 재조회한다", async t => {
  const s = setup(t, async () => first);
  s.send(lobby);
  s.lobbyClosed();
  t.mock.timers.tick(499);
  assert.equal(s.reads(), 0);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(s.seen, [lobby, first]);
  s.send(first);
  t.mock.timers.tick(3000);
  assert.equal(s.reads(), 1);
});

test("실시간 구독이 캐시로 전환되면 복구하고 정상 상태가 오면 조회를 멈춘다", async t => {
  const s = setup(t, async () => lobby);
  s.send(lobby);
  s.send(lobby, true);
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(s.reads(), 1);
  s.send(lobby, false);
  t.mock.timers.tick(300000);
  assert.equal(s.reads(), 1);
});

test("크롬북의 시작 콜백이 지연돼도 로컬에 도착한 첫 문제는 서버 재조회 없이 표시한다", async t => {
  const s = setup(t, async () => first, false, async () => first);
  s.send(lobby);
  t.mock.timers.tick(3000);
  await flush();
  assert.deepEqual(s.seen, [lobby, first]);
  assert.equal(s.reads(), 0);
});

test("정상 진행 중 주기적으로 읽지 않고 마감 후 알림이 지연될 때만 확인한다", async t => {
  const reveal = { ...first, revealedChoiceId: "a", revealStartedAt: at(20000) };
  const s = setup(t, async () => second);
  s.send(first);
  t.mock.timers.tick(20000);
  assert.equal(s.reads(), 0);
  s.send(reveal);
  t.mock.timers.tick(6999);
  assert.equal(s.reads(), 0);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(s.seen, [first, reveal, second]);
  assert.equal(s.reads(), 1);
});

test("크롬북의 일회성 조회 실패 후 정상 대기실을 확인하면 서버 재시도를 그친다", async t => {
  let count = 0;
  const s = setup(t, async () => {
    if (++count === 1) throw new Error("일시적 오류");
    return lobby;
  });
  s.send(lobby);
  await s.refresh();
  t.mock.timers.tick(3000);
  await flush();
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(s.reads(), 2);
});

test("수동 진행과 일시정지 중에는 마감 조회를 하지 않는다", async t => {
  const s = setup(t, async () => second);
  s.send({ ...first, paused: true, pausedAt: at(1000) });
  t.mock.timers.tick(60000);
  s.send({ ...first, autoAdvance: false, revealedChoiceId: "a", revealStartedAt: at(20000) });
  t.mock.timers.tick(60000);
  assert.equal(s.reads(), 0);
});

test("같은 시각에 정지·재개해도 뒤늦은 구독 알림이 새 상태를 되돌리지 않는다", async t => {
  const resumed = { ...first, paused: false, pauseRevision: 2 };
  const s = setup(t, async () => resumed);
  s.send(first);
  await s.refresh();
  s.send({ ...first, paused: true, pausedAt: at(100), pauseRevision: 1 });
  assert.deepEqual(s.seen, [first, resumed]);
});
