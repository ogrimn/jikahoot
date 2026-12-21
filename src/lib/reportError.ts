import { captureException } from "@sentry/nextjs";
import { FirebaseError } from "firebase/app";

// 잘못된 코드, 중복 닉네임 등 화면에서 안내하고 끝낼 수 있는 경우.
export class ExpectedInputError extends Error {}

// 자동 진행은 0.5초마다 재시도하고 채점은 학생 수만큼 병렬로 실행된다.
// 같은 작업에서 같은 장애가 반복되면 브라우저별로 첫 건만 1분에 한 번 보낸다.
const lastReported = new Map<string, number>();

export function reportError(operation: string, error: unknown) {
  if (error instanceof ExpectedInputError) return;
  const code = error instanceof FirebaseError ? error.code : "unexpected";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return;

  const key = operation + ":" + code;
  const now = Date.now();
  const previous = lastReported.get(key);
  if (previous !== undefined && now - previous < 60_000) return;
  lastReported.set(key, now);

  // Firebase 원문에는 문서 경로나 사용자 입력이 들어갈 수 있다.
  // 오류 위치는 유지하고 작업명과 SDK 오류 코드만 진단 정보로 사용한다.
  const safeError = new Error(key);
  if (error instanceof Error && error.stack) {
    const frames = error.stack.split("\n").filter((line) => /^\s*at |@https?:\/\//.test(line));
    if (frames.length) safeError.stack = [safeError.toString(), ...frames].join("\n");
  }
  captureException(safeError, {
    tags: { operation, error_code: code },
    fingerprint: [operation, code],
  });
}
