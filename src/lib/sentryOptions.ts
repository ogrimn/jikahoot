import type { ErrorEvent } from "@sentry/nextjs";

// 전광판과 교사 게임 화면은 쿼리가 아닌 경로에 참가 코드를 넣는다.
function maskRoute(value: string) {
  return value.split(/[?#]/, 1)[0].replace(
    /(\/(?:display|dashboard\/game)\/)[^/\s)]+/g,
    "$1[gameCode]",
  );
}

// 참가 URL에는 닉네임과 게임 코드가 있다. 오류 진단에 필요하지 않은
// 쿼리, 이전 탐색 기록, 콘솔 출력, 요청 본문은 전송하지 않는다.
export const sentryOptions = {
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: { request: false, response: false },
    httpBodies: [],
    urlQueryParams: false,
    databaseQueryData: false,
    stackFrameVariables: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
  },
  maxBreadcrumbs: 0,
  beforeSend(event: ErrorEvent) {
    if (event.request) {
      event.request = {
        method: event.request.method,
        url: event.request.url && maskRoute(event.request.url),
      };
    }
    if (event.transaction) event.transaction = maskRoute(event.transaction);
    // Next.js의 captureRequestError는 request와 별도로 실제 요청 경로를 기록한다.
    const nextjs = event.contexts?.nextjs;
    if (nextjs) {
      for (const key of ["request_path", "router_path"]) {
        if (typeof nextjs[key] === "string") nextjs[key] = maskRoute(nextjs[key]);
      }
    }
    return event;
  },
};
