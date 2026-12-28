import assert from "node:assert/strict";
import { after, test } from "node:test";
import { deleteApp, initializeApp } from "firebase/app";
import { doc, getFirestore, Timestamp, type DocumentReference, type Transaction } from "firebase/firestore";
import type { Game } from "../src/types/firestore";
import { GameChangedError, moveGame } from "../src/lib/firestore/gameProgress";
import { gradeAndReveal } from "../src/lib/firestore/grading";

const app = initializeApp({ projectId: "demo-grading" }, "grading-test");
after(() => deleteApp(app));
const game = doc(getFirestore(app), "games", "test");
const players = ["first", "late", "wrong", "empty"].map(id => doc(game, "players", id));
const answer = (i: number) => doc(players[i], "answers", "0");
const correct = { choiceId: "A", isCorrect: null, answeredAt: Timestamp.fromMillis(100) };

// 실제 문서 참조를 쓰되 읽기와 쓰기는 메모리에 격리한다.
const keyPath = "rooms/teacher/questionBank/q0";
const active: Game = {
  teacherUid: "teacher", status: "active", currentQuestionIndex: 0,
  questions: ["q0", "q1"].map(id => ({ id, text: id, choices: [{ id: "A", text: "A" }] })),
  questionDurationSec: 20, autoAdvance: true, currentQuestionStartedAt: Timestamp.fromMillis(1),
  createdAt: Timestamp.fromMillis(0), endedAt: null,
};
function fixture(extra: Partial<Game> = {}) {
  const docs = new Map<string, object>([
    [game.path, { ...active, ...extra }],
    [keyPath, { correctChoiceId: "A" }],
    ["rooms/teacher", { currentGameId: "test" }],
    [answer(0).path, correct],
    [answer(1).path, { ...correct, answeredAt: Timestamp.fromMillis(200) }],
    [answer(2).path, { ...correct, choiceId: "B" }],
  ]);
  for (const ref of players) docs.set(ref.path, { currentStreak: 2, totalScore: 300 });
  const writes = new Map<string, object>();
  const tx = {
    async get(ref: DocumentReference) {
      assert.equal(writes.size, 0, "모든 읽기는 쓰기 전에 완료해야 한다");
      return { data: () => docs.get(ref.path) };
    },
    update(ref: DocumentReference, patch: object) {
      writes.set(ref.path, patch);
    },
  } as unknown as Transaction;
  return { tx, docs, writes };
}

test("공개와 점수·연속 정답·채점 완료를 한 트랜잭션에 기록한다", async () => {
  const { tx, writes } = fixture();
  await gradeAndReveal(tx, game, players, active);
  assert.deepEqual(writes.get(answer(0).path), { isCorrect: true, pointsEarned: 195 });
  assert.deepEqual(writes.get(players[0].path), { currentStreak: 3, totalScore: 495 });
  assert.deepEqual(writes.get(answer(2).path), { isCorrect: false, pointsEarned: 0 });
  assert.deepEqual(writes.get(players[3].path), { currentStreak: 0 });
  assert.equal(writes.has(answer(3).path), false);
  assert.deepEqual(Object.keys(writes.get(game.path)!).sort(), ["gradedQuestionIndex", "revealStartedAt", "revealedChoiceId"]);
});

test("구버전에서 공개만 된 문제는 기존 점수와 공개 시각을 유지하고 미채점 답안만 복구한다", async () => {
  const { tx, docs, writes } = fixture({ revealedChoiceId: "A" });
  docs.set(answer(0).path, { ...correct, isCorrect: true, pointsEarned: 195 });
  await gradeAndReveal(tx, game, players, active);
  assert.equal(writes.has(answer(0).path), false);
  assert.equal(writes.has(players[0].path), false);
  assert.deepEqual(writes.get(answer(1).path), { isCorrect: true, pointsEarned: 150 });
  assert.deepEqual(writes.get(game.path), { gradedQuestionIndex: 0 });
});

test("완료된 문제는 재채점하지 않고 뒤늦은 이전 문제 요청은 차단한다", async () => {
  const { tx, writes } = fixture({ gradedQuestionIndex: 0 });
  await gradeAndReveal(tx, game, players, active);
  await assert.rejects(gradeAndReveal(tx, game, players, { ...active, currentQuestionIndex: 1 }));
  assert.equal(writes.size, 0);
});

test("답안 조회 실패를 무응답으로 처리하거나 다음 단계로 진행하지 않는다", async () => {
  const { tx, docs, writes } = fixture();
  const get = docs.get.bind(docs);
  docs.get = path => {
    if (path === answer(1).path) throw new Error("조회 실패");
    return get(path);
  };
  await assert.rejects(gradeAndReveal(tx, game, players, active), /조회 실패/);
  assert.equal(writes.size, 0);
  await assert.rejects(gradeAndReveal(tx, game, [], active), /참가자/);
});

test("정답 누락은 재확인 후에만 멈추고 복구되면 원래 답안을 채점한다", async () => {
  const { tx, docs, writes } = fixture();
  docs.delete(keyPath);
  assert.equal(await gradeAndReveal(tx, game, players, active), false);
  assert.equal(writes.size, 0);
  docs.set(keyPath, { correctChoiceId: "없는 보기" });
  assert.equal(await gradeAndReveal(tx, game, players, active, "normal", true), false);
  assert.equal(writes.size, 1);
  const paused = { ...active, ...writes.get(game.path) };
  assert.equal(paused.paused, true);
  assert.equal(paused.missingAnswerIndex, 0);
  docs.set(game.path, paused);
  writes.clear();
  assert.equal(await gradeAndReveal(tx, game, players, paused, "retry"), false);
  assert.equal(writes.size, 0);
  docs.set(keyPath, { correctChoiceId: "A" });
  await assert.rejects(moveGame(tx, game, paused, "void-next"), /복구/);
  assert.equal(await gradeAndReveal(tx, game, players, paused, "retry"), true);
  assert.equal((writes.get(game.path) as Game).missingAnswerIndex, null);
  assert.equal((writes.get(game.path) as Game).paused, false);
  assert.deepEqual(writes.get(players[0].path), { currentStreak: 3, totalScore: 495 });
});

test("확인된 누락 문제만 무효 처리하고 이전 점수 변경 없이 다음 문제 또는 종료로 이동한다", async () => {
  for (const action of ["void-next", "void-finish"] as const) {
    const paused = { ...active, paused: true, pauseRevision: 1, missingAnswerIndex: 0 };
    const { tx, docs, writes } = fixture(paused);
    docs.delete(keyPath);
    await assert.rejects(moveGame(tx, game, active, action), GameChangedError);
    await assert.rejects(moveGame(tx, game, paused, "next"), GameChangedError);
    await moveGame(tx, game, paused, action);
    const result = writes.get(game.path) as Game;
    assert.ok(result.voidedQuestionIndices);
    assert.equal(result.missingAnswerIndex, null);
    assert.equal(result.paused, false);
    assert.equal(result.status, action === "void-next" ? "active" : "finished");
    if (action === "void-next") assert.equal(result.currentQuestionIndex, 1);
    else assert.deepEqual(writes.get("rooms/teacher"), { currentGameStatus: "finished" });
    assert.equal([...writes.keys()].some(path => path.includes("players/")), false);
  }
  const { tx } = fixture({ paused: true });
  await assert.rejects(moveGame(tx, game, { ...active, paused: true }, "void-finish"), GameChangedError);
});

test("일시정지 또는 즉시 재개 뒤 과거 자동 공개·이동·종료 요청은 쓰기를 하지 않는다", async () => {
  for (const paused of [true, false]) {
    const { tx, docs, writes } = fixture({ paused, pauseRevision: paused ? 1 : 2 });
    await assert.rejects(gradeAndReveal(tx, game, players, active), GameChangedError);
    docs.set(game.path, { ...docs.get(game.path), gradedQuestionIndex: 0, revealedChoiceId: "A" });
    for (const action of ["next", "finish"] as const) {
      await assert.rejects(moveGame(tx, game, active, action), GameChangedError);
    }
    assert.equal(writes.size, 0);
  }
});

test("정지한 현재 상태를 넘겨도 자동 진행은 차단하고 재개 후 새 요청은 허용한다", async () => {
  const paused = { ...active, paused: true, pauseRevision: 1 };
  const { tx, docs, writes } = fixture(paused);
  await assert.rejects(gradeAndReveal(tx, game, players, paused), GameChangedError);
  docs.set(game.path, { ...paused, gradedQuestionIndex: 0 });
  await assert.rejects(moveGame(tx, game, paused, "next"), GameChangedError);
  await assert.rejects(moveGame(tx, game, paused, "finish"), GameChangedError);
  const resumed = { ...active, pauseRevision: 2, gradedQuestionIndex: 0 };
  docs.set(game.path, resumed);
  await moveGame(tx, game, resumed, "next");
  assert.equal((writes.get(game.path) as Game).currentQuestionIndex, 1);
});
