import { useEffect, useState } from "react";
import { subscribeToAnswer, type PlayerWithId } from "@/lib/firestore/games";
import { subscribeToCorrectChoice } from "@/lib/firestore/questions";
import type { Answer, Game } from "@/types/firestore";

// 점수나 일시정지 상태만 바뀌면 이전 배열을 유지해 구독을 다시 만들지 않는다.
function useStableIds(ids: string[]) {
  const [previous, setPrevious] = useState(ids);
  if (ids.length === previous.length && ids.every((id, i) => id === previous[i])) return previous;
  setPrevious(ids);
  return ids;
}

export function useCorrectChoices(game: Game | null | undefined, uid: string | undefined) {
  const roomId = game && game.teacherUid === uid && game.status !== "finished"
    ? game.roomId ?? game.teacherUid
    : null;
  const ids = useStableIds(game?.questions.map(question => question.id) ?? []);
  const [choices, setChoices] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!roomId) return;
    const unsubscribe = ids.map(id => subscribeToCorrectChoice(roomId, id, choice => {
      setChoices(previous => previous[id] === choice ? previous : { ...previous, [id]: choice });
    }));
    return () => unsubscribe.forEach(stop => stop());
  }, [roomId, ids]);
  return choices;
}

// Subscribes to every player's answer doc for the current question so the
// host view can show a live "answered" count. Grading (including the rank
// bonus, which needs every player's answer to compare submission order)
// happens once in finalizeQuestion when the host advances past the question.
export function useGrading(
  gameCode: string,
  game: Game | null | undefined,
  players: PlayerWithId[],
) {
  const currentIndex = game && game.status === "active" ? game.currentQuestionIndex : -1;
  const playerIds = useStableIds(players.map(player => player.id));
  const [trackedIndex, setTrackedIndex] = useState(currentIndex);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});

  if (currentIndex !== trackedIndex) {
    setTrackedIndex(currentIndex);
    setAnswers({});
  }

  useEffect(() => {
    if (currentIndex < 0) return;
    const unsubscribes = playerIds.map(id =>
      subscribeToAnswer(gameCode, id, currentIndex, (answer) => {
        if (!answer) return;
        setAnswers(prev => ({ ...prev, [id]: answer }));
      }),
    );

    return () => unsubscribes.forEach(unsub => unsub());
  }, [gameCode, currentIndex, playerIds]);

  return answers;
}
