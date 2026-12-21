import type { ErrorEvent } from "@sentry/nextjs";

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
        url: event.request.url?.split(/[?#]/)[0],
      };
    }
    return event;
  },
};
