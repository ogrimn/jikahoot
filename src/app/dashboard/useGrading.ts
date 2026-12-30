import { useEffect, useState } from "react";
import { subscribeToSubmission, type PlayerWithId } from "@/lib/firestore/games";
import type { Game } from "@/types/firestore";

// 점수나 일시정지 상태만 바뀌면 이전 배열을 유지해 구독을 다시 만들지 않는다.
function useStableIds(ids: string[]) {
  const [previous, setPrevious] = useState(ids);
  if (ids.length === previous.length && ids.every((id, i) => id === previous[i])) return previous;
  setPrevious(ids);
  return ids;
}

// 화면에는 제출 인원만 표시한다. 실제 채점은 finalizeQuestion에서 새로 읽은 답안을 사용한다.
export function useGrading(
  gameCode: string,
  game: Game | null | undefined,
  players: PlayerWithId[],
) {
  const currentIndex = game && game.status === "active" ? game.currentQuestionIndex : -1;
  const playerIds = useStableIds(players.map(player => player.id));
  const key = `${gameCode}:${currentIndex}`;
  const [submitted, setSubmitted] = useState(() => ({ key, ids: new Set<string>() }));

  if (key !== submitted.key) {
    setSubmitted({ key, ids: new Set() });
  }

  useEffect(() => {
    if (currentIndex < 0) return;
    const unsubscribes = playerIds.map(id =>
      subscribeToSubmission(gameCode, id, currentIndex, () => {
        setSubmitted(prev => {
          if (prev.key !== key || prev.ids.has(id)) return prev;
          return { key, ids: new Set(prev.ids).add(id) };
        });
      }),
    );

    return () => unsubscribes.forEach(unsub => unsub());
  }, [gameCode, currentIndex, playerIds, key]);

  return playerIds.filter(id => submitted.ids.has(id)).length;
}
