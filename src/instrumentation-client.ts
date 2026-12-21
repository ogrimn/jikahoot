import * as Sentry from "@sentry/nextjs";
import { sentryOptions } from "./lib/sentryOptions";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

// 세션 녹화에는 화면 마스킹과 별개로 참가 URL이 남을 수 있어 오류만 수집한다.
Sentry.init({
  ...sentryOptions,
  dsn,
  enabled: Boolean(dsn),
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
