import assert from "node:assert/strict";
import { after, test } from "node:test";
import { deleteApp, initializeApp } from "firebase/app";
import { doc, getFirestore, serverTimestamp, Timestamp, type DocumentReference, type Transaction } from "firebase/firestore";
import { applyReview, questionsStillApproved, ReviewConflict } from "../src/lib/firestore/questionReview";
import type { QuestionWithId } from "../src/lib/firestore/questions";
import type { Room } from "../src/types/firestore";

const app = initializeApp({ projectId: "demo-review" }, "question-review");
after(() => deleteApp(app));
const room = doc(getFirestore(app), "rooms", "A");
const question: QuestionWithId = {
  id: "q", text: "1 + 1", choices: [{ id: "c0", text: "1" }, { id: "c1", text: "2" }],
  correctChoiceId: "c1", createdBy: "student", authorUid: "student", authorNickname: "학생",
  createdAt: Timestamp.fromMillis(1), reviewedAt: null, status: "pending",
};
const edited = {
  text: "1 + 2", choices: [...question.choices, { id: "c2", text: "3" }], correctChoiceId: "c2",
};
const approved = { ...question, status: "approved" as const, reviewedAt: Timestamp.fromMillis(5) };
const rejected = { ...approved, status: "rejected" as const };

function fixture(current: QuestionWithId | undefined, state: Partial<Room> = {}) {
  const writes: (object | "delete")[] = [];
  const path = room.path + "/questionBank/q";
  const tx = {
    async get(ref: DocumentReference) {
      assert.equal(writes.length, 0);
      if (ref.path === room.path) return { data: () => state };
      assert.equal(ref.path, path);
      return { data: () => current };
    },
    update(ref: DocumentReference, patch: object) {
      assert.equal(ref.path, path);
      writes.push(patch);
    },
    delete(ref: DocumentReference) {
      assert.equal(ref.path, path);
      writes.push("delete");
    },
  } as unknown as Transaction;
  return { tx, writes };
}

test("대기실 생성 직전에 수정·반려·삭제된 문제의 예전 보기를 출제하지 않는다", async () => {
  const { id, text, choices } = approved;
  const previous = [{ id, text, choices }];
  assert.ok(await questionsStillApproved(fixture(approved).tx, room, previous));
  for (const current of [rejected, question, undefined, { ...approved, text: "변경" },
    { ...approved, choices: choices.map(c => ({ ...c, text: "수정" })) }]) {
    assert.equal(await questionsStillApproved(fixture(current).tx, room, previous), false);
  }
});

test("학생 문제 수정과 승인을 한 번에 저장하고 작성자와 생성 시각은 건드리지 않는다", async () => {
  const { tx, writes } = fixture(question);
  await applyReview(tx, room, question, { kind: "save", content: edited });
  assert.deepEqual(writes, [{ ...edited, status: "approved", reviewedAt: serverTimestamp() }]);
});

test("게임 종료 뒤 교사·학생 문제를 수정해도 승인 상태를 유지한다", async () => {
  for (const original of [approved, { ...approved, createdBy: "teacher" as const, authorUid: null, authorNickname: null }]) {
    const { tx, writes } = fixture(original, { currentGameId: "end", currentGameStatus: "finished" });
    await applyReview(tx, room, original, { kind: "save", content: edited });
    assert.deepEqual(writes, [{ ...edited, status: "approved", reviewedAt: serverTimestamp() }]);
  }
});

test("다른 창에서 대기실을 열거나 게임을 시작했다면 승인 문제 수정과 반려를 차단한다", async () => {
  for (const currentGameStatus of ["lobby", "active", null] as const) {
    const { tx, writes } = fixture(approved, { currentGameId: "game", currentGameStatus });
    await assert.rejects(applyReview(tx, room, approved, { kind: "save", content: edited }), /게임/);
    await assert.rejects(applyReview(tx, room, approved, { kind: "reject" }), /게임/);
    assert.deepEqual(writes, []);
  }
});

test("반려함으로 옮긴 문제만 복구·영구 삭제 가능하고 복구 후 다시 승인해야 한다", async () => {
  for (const original of [question, approved]) {
    const { tx, writes } = fixture(original);
    await assert.rejects(applyReview(tx, room, original, { kind: "delete" }), ReviewConflict);
    await assert.rejects(applyReview(tx, room, original, { kind: "restore" }), ReviewConflict);
    await applyReview(tx, room, original, { kind: "reject" });
    assert.deepEqual(writes, [{ status: "rejected", reviewedAt: serverTimestamp() }]);
  }
  const restore = fixture(rejected);
  await assert.rejects(applyReview(restore.tx, room, rejected, { kind: "approve" }), ReviewConflict);
  await assert.rejects(applyReview(restore.tx, room, rejected, { kind: "save", content: edited }), ReviewConflict);
  await applyReview(restore.tx, room, rejected, { kind: "restore" });
  assert.deepEqual(restore.writes, [{ status: "pending", reviewedAt: null }]);
  const pending = fixture(question);
  await applyReview(pending.tx, room, question, { kind: "approve" });
  assert.deepEqual(pending.writes, [{ status: "approved", reviewedAt: serverTimestamp() }]);
  const remove = fixture(rejected);
  await applyReview(remove.tx, room, rejected, { kind: "delete" });
  assert.deepEqual(remove.writes, ["delete"]);
});

test("다른 창에서 바꾼 내용과 상태를 덮어쓰거나 복구된 문제를 삭제하지 않는다", async () => {
  for (const current of [undefined, rejected, { ...approved, reviewedAt: Timestamp.fromMillis(6) },
    { ...approved, text: "수정" }, { ...approved, choices: edited.choices },
    { ...approved, correctChoiceId: "c0" }, { ...approved, choices: [...approved.choices].reverse() }]) {
    const { tx, writes } = fixture(current);
    await assert.rejects(applyReview(tx, room, approved, { kind: "save", content: edited }), /변경/);
    assert.deepEqual(writes, []);
  }
  const { tx, writes } = fixture(question);
  await assert.rejects(applyReview(tx, room, rejected, { kind: "delete" }), ReviewConflict);
  assert.deepEqual(writes, []);
});
