import type { QuestionWithId, subscribeToQuestionBank } from "@/lib/firestore/questions";

export type RoomQuestions = {
  roomId: string | null;
  status: "loading" | "ready" | "error";
  questions: QuestionWithId[];
};

// 게임 생성 직전에도 방이 같은지 확인하고, 정답을 제외한 승인 문제만 넘긴다.
export function gameQuestionsForRoom(roomId: string, bank: RoomQuestions) {
  if (bank.roomId !== roomId || bank.status !== "ready") return [];
  return bank.questions
    .filter(question => question.status === "approved")
    .map(({ id, text, choices }) => ({ id, text, choices }));
}

// 방을 선택할 때마다 별도 목록으로 시작한다. A → B → A로 돌아와도
// 처음 A를 구독한 콜백이 새 목록을 덮어쓸 수 없다.
export function createRoomQuestionStore(roomId: string | null, listen: typeof subscribeToQuestionBank) {
  let snapshot: RoomQuestions = { roomId, status: "loading", questions: [] };

  return {
    getSnapshot: () => snapshot,
    subscribe(notify: () => void) {
      if (!roomId) return () => {};
      let active = true;
      function publish(next: RoomQuestions) {
        if (!active) return;
        snapshot = next;
        notify();
      }
      const stop = listen(roomId, questions => publish({ roomId, status: "ready", questions }), {
        waitForServer: true,
        onError: () => publish({ roomId, status: "error", questions: [] }),
      });
      return () => {
        active = false;
        stop();
      };
    },
  };
}
