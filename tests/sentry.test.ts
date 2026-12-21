import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Sentry from "@sentry/nextjs";
import { FirebaseError } from "firebase/app";
import { ExpectedInputError, reportError } from "../src/lib/reportError";
import { sentryOptions } from "../src/lib/sentryOptions";

// 실제 SDK로 이벤트를 만들되 네트워크 대신 메모리에서 확인한다.
const events: Sentry.Event[] = [];
const options: Sentry.NodeOptions = {
  ...sentryOptions,
  dsn: "https://abc@example.invalid/1",
  defaultIntegrations: false,
  transport: () => ({
    async send([, items]) {
      for (const [header, payload] of items) {
        if (header.type === "event") events.push(payload as Sentry.Event);
      }
      return { statusCode: 200 };
    },
    async flush() { return true; },
  }),
};
Sentry.init(options);
after(async () => { await Sentry.close(2000); });

test("전광판과 교사 화면의 게임 코드를 제거하고 다른 경로는 유지한다", () => {
  for (const [input, expected] of [
    ["https://example.com/display/ABC123?nickname=student#top", "https://example.com/display/[gameCode]"],
    ["/dashboard/game/ABC123/", "/dashboard/game/[gameCode]/"],
    ["/play?code=ABC123&nickname=student", "/play"],
    ["/dashboard/submissions?room=ABC123", "/dashboard/submissions"],
    ["/display/[gameCode]", "/display/[gameCode]"],
    ["/display", "/display"],
  ]) {
    const event = sentryOptions.beforeSend({
      type: undefined,
      request: { url: input, method: "GET", headers: { cookie: "secret" } },
    });
    assert.deepEqual(event.request, { method: "GET", url: expected });
  }
});

test("요청 객체가 없는 Next.js 오류도 경로와 트랜잭션에서 코드를 제거한다", () => {
  const event = sentryOptions.beforeSend({
    type: undefined,
    transaction: "GET /dashboard/game/ABC123",
    contexts: { nextjs: { request_path: "/dashboard/game/ABC123?nickname=student", router_kind: "App Router" } },
  });
  assert.equal(event.transaction, "GET /dashboard/game/[gameCode]");
  assert.deepEqual(event.contexts?.nextjs, {
    request_path: "/dashboard/game/[gameCode]", router_kind: "App Router",
  });
});

test("같은 작업의 서로 다른 예외 유형과 발생 지점을 구분하고 동일한 재시도만 거른다", async () => {
  const start = events.length;
  for (const [error, line] of [
    [new TypeError("private-a"), 12],
    [new TypeError("private-b"), 12],
    [new RangeError("private-c"), 12],
    [new TypeError("private-d"), 27],
  ] as const) {
    error.stack = error.toString() + "\n    at join (/app/play.js:" + line + ":5)";
    reportError("game.join", error);
  }
  await Sentry.flush(2000);
  const sent = events.slice(start);
  assert.equal(sent.length, 3);
  assert.doesNotMatch(JSON.stringify(sent), /private-/);
  const failures = sent.map((event) => event.exception?.values?.[0]);
  assert.deepEqual(failures.map((failure) => failure?.type), ["TypeError", "RangeError", "TypeError"]);
  assert.deepEqual(failures.map((failure) => failure?.stacktrace?.frames?.at(-1)?.lineno), [12, 12, 27]);
  assert.notDeepEqual(sent[0].fingerprint, sent[1].fingerprint);
  for (const event of sent) assert.ok(event.fingerprint?.includes("{{ default }}"));
});

test("Firebase는 기존 작업·코드별로 묶고 입력 오류와 로그인 취소는 제외한다", async () => {
  const start = events.length;
  reportError("game.join", new ExpectedInputError("입력 오류"));
  reportError("teacher.login", new FirebaseError("auth/popup-closed-by-user", "로그인 취소"));
  reportError("game.join", new FirebaseError("permission-denied", "private-a"));
  reportError("game.join", new FirebaseError("permission-denied", "private-b"));
  reportError("game.advance", new FirebaseError("permission-denied", "private-c"));
  await Sentry.flush(2000);
  const sent = events.slice(start);
  assert.deepEqual(sent.map((event) => event.fingerprint), [
    ["game.join", "permission-denied"], ["game.advance", "permission-denied"],
  ]);
  assert.doesNotMatch(JSON.stringify(sent), /private-/);
});

test("같은 지점의 오류는 첫 보고에서 1분이 지나면 다시 전송한다", async (t) => {
  const start = events.length;
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  const error = new TypeError("private-retry");
  reportError("game.autoAdvance", error);
  clock.mock.mockImplementation(() => now + 59_999);
  reportError("game.autoAdvance", error);
  clock.mock.mockImplementation(() => now + 60_000);
  reportError("game.autoAdvance", error);
  await Sentry.flush(2000);
  assert.equal(events.length - start, 2);
});
