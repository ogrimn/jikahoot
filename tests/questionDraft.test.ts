import assert from "node:assert/strict";
import { test } from "node:test";
import { buildQuestion, editQuestion, removeChoice } from "../src/lib/questionDraft";

const original = {
  text: "우리나라의 수도는?",
  choices: [{ id: "old-a", text: "부산" }, { id: "old-b", text: "서울" }],
  correctChoiceId: "old-b",
};

test("기존 보기 ID로 정답을 찾고 새 보기를 정답으로 선택할 수 있다", () => {
  const draft = editQuestion(original);
  assert.equal(draft.correctIndex, 1);
  draft.choices.push(" 대전 ", " 제주 ");
  const saved = buildQuestion({ ...draft, text: " 제주도에 있는 도시는? ", correctIndex: 3 });
  assert.deepEqual(saved, {
    text: "제주도에 있는 도시는?",
    choices: ["부산", "서울", "대전", "제주"].map((text, i) => ({ id: `c${i}`, text })),
    correctChoiceId: "c3",
  });
  assert.equal(original.choices.length, 2);
});

test("정답 앞의 보기를 삭제하면 정답이 따라가고 정답 자체를 지우면 다시 지정해야 한다", () => {
  const draft = editQuestion(original);
  draft.choices.push("대구", "광주");
  const shifted = removeChoice(draft, 0);
  assert.equal(shifted.correctIndex, 0);
  assert.equal(buildQuestion(shifted).correctChoiceId, "c0");
  const unset = removeChoice(shifted, 0);
  assert.equal(unset.correctIndex, null);
  assert.throws(() => buildQuestion(unset), /정답/);
  assert.equal(removeChoice(unset, 1).choices.length, 2);
});

test("문제와 보기가 비거나 선택지가 2~4개가 아니거나 정답이 잘못되면 저장할 수 없다", () => {
  const draft = editQuestion(original);
  assert.throws(() => buildQuestion({ ...draft, text: " " }), /문제/);
  for (const choices of [["가", " "], ["가"], ["가", "나", "다", "라", "마"]]) {
    assert.throws(() => buildQuestion({ ...draft, choices }), /선택지/);
  }
  assert.throws(() => buildQuestion({ ...draft, correctIndex: 2 }), /정답/);
  assert.equal(editQuestion({ ...original, correctChoiceId: "없음" }).correctIndex, null);
});
