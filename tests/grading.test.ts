import assert from "node:assert/strict";
import { after, test } from "node:test";
import { deleteApp, initializeApp } from "firebase/app";
import { doc, getFirestore, Timestamp, type DocumentReference, type Transaction } from "firebase/firestore";
import { gradeAndReveal } from "../src/lib/firestore/grading";

const app = initializeApp({ projectId: "demo-grading" }, "grading-test");
after(() => deleteApp(app));
const game = doc(getFirestore(app), "games", "test");
const players = ["first", "late", "wrong", "empty"].map(id => doc(game, "players", id));
const answer = (i: number) => doc(players[i], "answers", "0");
const correct = { choiceId: "A", isCorrect: null, answeredAt: Timestamp.fromMillis(100) };

// 실제 문서 참조를 쓰되 읽기와 쓰기는 메모리에 격리한다.
function fixture(extra = {}) {
  const docs = new Map<string, object>([
    [game.path, { status: "active", currentQuestionIndex: 0, ...extra }],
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
  await gradeAndReveal(tx, game, players, 0, "A");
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
  await gradeAndReveal(tx, game, players, 0, "B");
  assert.equal(writes.has(answer(0).path), false);
  assert.equal(writes.has(players[0].path), false);
  assert.deepEqual(writes.get(answer(1).path), { isCorrect: true, pointsEarned: 150 });
  assert.deepEqual(writes.get(game.path), { gradedQuestionIndex: 0 });
});

test("완료된 문제는 재채점하지 않고 뒤늦은 이전 문제 요청은 차단한다", async () => {
  const { tx, writes } = fixture({ gradedQuestionIndex: 0 });
  await gradeAndReveal(tx, game, players, 0, "A");
  await assert.rejects(gradeAndReveal(tx, game, players, 1, "A"));
  assert.equal(writes.size, 0);
});

test("답안 조회 실패를 무응답으로 처리하거나 다음 단계로 진행하지 않는다", async () => {
  const { tx, docs, writes } = fixture();
  const get = docs.get.bind(docs);
  docs.get = path => {
    if (path === answer(1).path) throw new Error("조회 실패");
    return get(path);
  };
  await assert.rejects(gradeAndReveal(tx, game, players, 0, "A"), /조회 실패/);
  assert.equal(writes.size, 0);
  await assert.rejects(gradeAndReveal(tx, game, [], 0, "A"), /참가자/);
});
