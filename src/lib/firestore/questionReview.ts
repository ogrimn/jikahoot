import { doc, serverTimestamp, type DocumentReference, type Transaction } from "firebase/firestore";
import type { PublicQuestion, Question, Room } from "../../types/firestore";
import type { QuestionContent } from "../questionDraft";

export type ReviewAction =
  | { kind: "approve" }
  | { kind: "save"; content: QuestionContent }
  | { kind: "reject" }
  | { kind: "restore" }
  | { kind: "delete" };

export const GAME_LOCK_MESSAGE = "대기실이 열려 있거나 게임이 진행 중이에요. 게임이 끝나면 승인된 문제를 변경할 수 있어요.";

export function hasOpenGame(room: Pick<Room, "currentGameId" | "currentGameStatus">) {
  return Boolean(room.currentGameId) && room.currentGameStatus !== "finished";
}

export class ReviewConflict extends Error {}

function sameContent(current: Question, original: Pick<Question, "text" | "choices">) {
  return current.text === original.text && current.choices.length === original.choices.length &&
    current.choices.every((c, i) => c.id === original.choices[i].id && c.text === original.choices[i].text);
}

// 대기실을 여는 도중 다른 창의 수정·반려가 먼저 저장된 경우에도 예전 보기로 출제하지 않는다.
// 정답은 게임 문서에 넣지 않고, 출제할 문제의 승인 상태와 공개 내용만 대조한다.
export async function questionsStillApproved(
  tx: Transaction,
  roomRef: DocumentReference,
  questions: PublicQuestion[],
) {
  const snapshots = await Promise.all(questions.map(q => tx.get(doc(roomRef, "questionBank", q.id))));
  return snapshots.every((snapshot, index) => {
    const current = snapshot.data() as Question | undefined;
    return current?.status === "approved" && sameContent(current, questions[index]);
  });
}

export async function applyReview(
  tx: Transaction,
  roomRef: DocumentReference,
  original: Question & { id: string },
  action: ReviewAction,
) {
  const ref = doc(roomRef, "questionBank", original.id);
  const current = (await tx.get(ref)).data() as Question | undefined;
  // 편집을 연 뒤 다른 창에서 승인·수정·삭제한 내용을 덮어쓰지 않는다.
  if (!current || current.status !== original.status ||
      current.reviewedAt?.toMillis() !== original.reviewedAt?.toMillis() ||
      current.correctChoiceId !== original.correctChoiceId || !sameContent(current, original)) {
    throw new ReviewConflict("문제가 변경됐어요. 목록에서 최신 내용을 다시 확인해 주세요.");
  }

  if (current.status === "rejected") {
    if (action.kind === "delete") tx.delete(ref);
    else if (action.kind === "restore") tx.update(ref, { status: "pending", reviewedAt: null });
    else throw new ReviewConflict("먼저 문제를 승인 대기로 복구해 주세요.");
    return;
  }
  if (action.kind === "delete" || action.kind === "restore") {
    throw new ReviewConflict("반려함에 있는 문제만 복구하거나 영구 삭제할 수 있어요.");
  }
  if (current.status === "approved") {
    // 채점 시 문제 은행에서 정답을 읽는다. 다른 창에서 게임이 시작된 경우도 차단한다.
    const room = (await tx.get(roomRef)).data() as Room | undefined;
    if (!room || hasOpenGame(room)) throw new ReviewConflict(GAME_LOCK_MESSAGE);
  }
  tx.update(ref, {
    ...(action.kind === "save" ? action.content : {}),
    status: action.kind === "reject" ? "rejected" : "approved",
    reviewedAt: serverTimestamp(),
  });
}
