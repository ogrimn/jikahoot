import assert from "node:assert/strict";
import { test } from "node:test";
import { Timestamp } from "firebase/firestore";
import { createRoomQuestionStore, gameQuestionsForRoom } from "../src/app/dashboard/roomQuestionStore";
import type { QuestionWithId, subscribeToQuestionBank } from "../src/lib/firestore/questions";

function question(id: string, status: QuestionWithId["status"] = "approved"): QuestionWithId {
  return {
    id, text: id, status, choices: [{ id: "a", text: "보기" }], correctChoiceId: "a",
    createdBy: "teacher", authorUid: null, authorNickname: null, createdAt: Timestamp.now(), reviewedAt: null,
  };
}

function select(roomId: string) {
  let send!: (questions: QuestionWithId[]) => void;
  let fail!: (error: Error) => void;
  let stopped = false;
  const listen: typeof subscribeToQuestionBank = (id, callback, options) => {
    assert.equal(id, roomId);
    assert.equal(options?.waitForServer, true);
    send = callback;
    fail = options.onError!;
    return () => { stopped = true; };
  };
  const store = createRoomQuestionStore(roomId, listen);
  const stop = store.subscribe(() => {});
  const approved = () => gameQuestionsForRoom(roomId, store.getSnapshot());
  return { send, fail, stop, approved, snapshot: store.getSnapshot, stopped: () => stopped };
}

test("방을 바꾸면 이전 반의 승인 문제로 시작할 수 없고 새 반의 승인 문제만 출제한다", () => {
  const a = select("A");
  a.send([question("A1")]);
  assert.equal(a.approved().length, 1);
  assert.deepEqual(gameQuestionsForRoom("B", a.snapshot()), []);
  a.stop();
  assert.ok(a.stopped());

  const b = select("B");
  assert.equal(b.snapshot().status, "loading");
  assert.deepEqual(b.approved(), []);
  b.send([question("B1"), question("B2", "pending"), question("B3", "rejected")]);
  a.send([question("A2")]);
  assert.deepEqual(b.approved(), [{ id: "B1", text: "B1", choices: [{ id: "a", text: "보기" }] }]);
  b.stop();
});

test("A → B → A 전환 뒤 해제된 구독의 지연 응답과 오류를 무시한다", () => {
  const first = select("A");
  first.send([question("old")]);
  first.stop();
  const b = select("B");
  b.stop();
  const again = select("A");
  first.send([question("late")]);
  b.send([question("B")]);
  first.fail(new Error("late"));
  assert.equal(first.snapshot().status, "ready");
  assert.equal(first.approved()[0].id, "old");
  assert.equal(b.snapshot().status, "loading");
  assert.equal(again.snapshot().status, "loading");
  again.send([question("new")]);
  assert.equal(again.approved()[0].id, "new");
  again.stop();
});

test("빈 방과 구독 실패는 구분하고 둘 다 시작을 차단한다", () => {
  const room = select("B");
  room.send([]);
  assert.equal(room.snapshot().status, "ready");
  assert.deepEqual(room.approved(), []);
  room.send([question("B1")]);
  room.fail(new Error("permission-denied"));
  assert.equal(room.snapshot().status, "error");
  assert.deepEqual(room.approved(), []);
  room.stop();
});
