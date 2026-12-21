import { captureException } from "@sentry/nextjs";
import { FirebaseError } from "firebase/app";

// 잘못된 코드, 중복 닉네임 등 화면에서 안내하고 끝낼 수 있는 경우.
export class ExpectedInputError extends Error {}

// 자동 진행은 0.5초마다 재시도하고 채점은 학생 수만큼 병렬로 실행된다.
const lastReported = new Map<string, number>();
const retryWindowMs = 60_000;

function isRepeated(key: string) {
  const now = Date.now();
  for (const [previous, time] of lastReported) {
    if (now - time >= retryWindowMs) lastReported.delete(previous);
  }
  if (lastReported.has(key)) return true;
  lastReported.set(key, now);
  return false;
}

// 임의의 name이나 메시지에는 사용자 입력이 들어갈 수 있어 표준 오류명만 사용한다.
const standardErrors = [TypeError, RangeError, ReferenceError, SyntaxError, URIError, EvalError];

export function reportError(operation: string, error: unknown) {
  if (error instanceof ExpectedInputError) return;
  const firebase = error instanceof FirebaseError;
  const code = firebase ? error.code : "unexpected";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return;

  const key = operation + ":" + code;
  if (firebase && isRepeated(key)) return;

  // 원문 대신 작업명과 오류 코드만 보내고, 원래 스택은 소스맵 해석에 사용한다.
  const safeError = new Error(key);
  const frames = error instanceof Error
    ? error.stack?.split("\n").filter((line) => /^\s*at |@https?:\/\//.test(line))
    : undefined;

  if (!firebase) {
    safeError.name = standardErrors.find((type) => error instanceof type)?.name ?? "Error";
    // 발생 위치는 로컬 재시도 판정에만 쓴다. 배포마다 달라지는 번들 주소를
    // Sentry 지문에 넣지 않고 소스맵이 적용되는 기본 그룹화를 유지한다.
    if (isRepeated(`${key}:${safeError.name}:${frames?.[0] ?? ""}`)) return;
  }
  if (frames?.length) safeError.stack = [safeError.toString(), ...frames].join("\n");
  captureException(safeError, {
    tags: { operation, error_code: code },
    fingerprint: firebase ? [operation, code] : [operation, safeError.name, "{{ default }}"],
  });
}
