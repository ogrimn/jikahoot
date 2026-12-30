import type { Question } from "@/types/firestore";

export const MIN_CHOICES = 2;
export const MAX_CHOICES = 4;
export type QuestionContent = Pick<Question, "text" | "choices" | "correctChoiceId">;
type Draft = { text: string; choices: string[]; correctIndex: number | null };

export function editQuestion(question?: QuestionContent): Draft {
  if (!question) return { text: "", choices: Array(MAX_CHOICES).fill(""), correctIndex: null };
  const index = question.choices.findIndex(choice => choice.id === question.correctChoiceId);
  return {
    text: question.text,
    choices: question.choices.map(choice => choice.text),
    correctIndex: index < 0 ? null : index,
  };
}

export function removeChoice(draft: Draft, index: number): Draft {
  if (draft.choices.length <= MIN_CHOICES || index < 0 || index >= draft.choices.length) return draft;
  let correctIndex = draft.correctIndex;
  if (correctIndex === index) correctIndex = null;
  else if (correctIndex !== null && correctIndex > index) correctIndex--;
  return { ...draft, choices: draft.choices.filter((_, i) => i !== index), correctIndex };
}

export function buildQuestion(draft: Draft): QuestionContent {
  const text = draft.text.trim();
  const choices = draft.choices.map((value, i) => ({ id: `c${i}`, text: value.trim() }));
  if (!text) throw new Error("문제 내용을 입력해 주세요.");
  if (choices.length < MIN_CHOICES || choices.length > MAX_CHOICES) {
    throw new Error("선택지는 2~4개로 구성해 주세요.");
  }
  if (choices.some(choice => !choice.text)) throw new Error("모든 선택지를 채워 주세요.");
  const correct = draft.correctIndex === null ? undefined : choices[draft.correctIndex];
  if (!correct) throw new Error("정답이 될 선택지를 선택해 주세요.");
  return { text, choices, correctChoiceId: correct.id };
}
