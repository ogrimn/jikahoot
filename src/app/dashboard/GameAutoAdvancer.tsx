"use client";

import { reportError } from "@/lib/reportError";
import { useEffect, useRef, useState } from "react";
import { subscribeToAuthState } from "@/lib/firebase/auth";
import { changeGame, finalizeQuestion, subscribeToGame } from "@/lib/firestore/games";
import { GameChangedError } from "@/lib/firestore/gameProgress";
import { autoAction } from "@/lib/gameTiming";
import type { Game } from "@/types/firestore";
import { useNow } from "@/lib/useNow";

// 대시보드와 독립 게임 창이 같은 경합 방지 및 재시도 규칙을 사용한다.
export function useAutoAdvance(gameCode: string, game: Game | null | undefined, now: number | null) {
  const busy = useRef(false);
  const completed = useRef("");
  const retryAfter = useRef(0);

  useEffect(() => {
    if (!game || busy.current || now === null || now < retryAfter.current) return;
    const action = autoAction(game, now);
    if (!action) return;
    const key = [gameCode, game.currentQuestionIndex, game.pauseRevision ?? 0, action].join(":");
    if (completed.current === key) return;

    busy.current = true;
    (async () => {
      try {
        // 구버전에서 공개만 된 문제는 이동 전에 미채점 답안을 복구한다.
        const graded = await finalizeQuestion(gameCode, game);
        if (graded && action !== "reveal") {
          await changeGame(gameCode, game, action === "finish" ? "finish" : "next");
        }
        completed.current = key;
      } catch (error) {
        // 정지 또는 다른 창의 진행이 먼저 반영됐다. 새 스냅샷에서 다시 판단한다.
        if (error instanceof GameChangedError) return;
        retryAfter.current = now + 3000;
        reportError(action === "reveal" ? "game.autoReveal" : "game.autoAdvance", error);
      } finally {
        busy.current = false;
      }
    })();
  }, [gameCode, game, now]);
}

// 대시보드에서 다른 탭이나 방을 열어도 진행 중인 게임의 타이머를 유지한다.
export default function GameAutoAdvancer({ gameCode }: { gameCode: string }) {
  const [uid, setUid] = useState<string>();
  const [game, setGame] = useState<Game | null>();
  const now = useNow(500);
  useEffect(() => subscribeToAuthState(user => setUid(user?.uid)), []);
  useEffect(() => {
    if (uid) return subscribeToGame(gameCode, setGame);
  }, [gameCode, uid]);
  useAutoAdvance(gameCode, game?.teacherUid === uid ? game : null, now);
  return null;
}
