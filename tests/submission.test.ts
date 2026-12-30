import assert from "node:assert/strict";
import { test } from "node:test";
import { watchSubmission } from "../src/lib/firestore/submission";

function snapshot(exists: boolean, fromCache = false, hasPendingWrites = false) {
  return { exists: () => exists, metadata: { fromCache, hasPendingWrites } };
}

function setup() {
  let emit!: (value: ReturnType<typeof snapshot>) => void;
  let stopped = 0;
  let submitted = 0;
  const stop = watchSubmission(receive => {
    emit = receive;
    return () => { stopped++; };
  }, () => { submitted++; });
  return { emit, stop, counts: () => ({ stopped, submitted }) };
}

test("교사는 미제출, 캐시, 저장 중인 답안을 기다리고 서버가 확인하면 한 번만 집계한다", () => {
  const teacher = setup();
  teacher.emit(snapshot(false));
  teacher.emit(snapshot(true, true));
  teacher.emit(snapshot(true, false, true));
  assert.deepEqual(teacher.counts(), { stopped: 0, submitted: 0 });
  teacher.emit(snapshot(true));
  assert.deepEqual(teacher.counts(), { stopped: 1, submitted: 1 });
  teacher.emit(snapshot(true));
  teacher.stop();
  assert.deepEqual(teacher.counts(), { stopped: 1, submitted: 1 });
});

test("미제출 학생은 문제 전환 시 구독을 해제하고 늦은 알림을 무시한다", () => {
  const previous = setup();
  previous.emit(snapshot(false));
  previous.stop();
  previous.emit(snapshot(true));
  assert.deepEqual(previous.counts(), { stopped: 1, submitted: 0 });
});

test("이미 제출된 답안이 구독 직후 도착해도 한 번만 집계하고 해제한다", () => {
  let submitted = 0;
  let stopped = 0;
  const stop = watchSubmission(receive => {
    receive(snapshot(true));
    return () => { stopped++; };
  }, () => { submitted++; });
  stop();
  assert.deepEqual({ stopped, submitted }, { stopped: 1, submitted: 1 });
});
