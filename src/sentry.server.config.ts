import * as Sentry from "@sentry/nextjs";
import { sentryOptions } from "./lib/sentryOptions";

// Node runtime init, loaded from instrumentation.ts.
// Very little runs here — the only server components are the two [gameCode]
// pages that await params — but it still catches render/build-time failures.
// SENTRY_DSN is the server-side convention; fall back to the public one, which
// is what the Sentry Vercel integration actually injects.
const dsn = process.env.SENTRY_DSN ?? process.env.NEXT_PUBLIC_SENTRY_DSN;

Sentry.init({
  ...sentryOptions,
  dsn,
  enabled: Boolean(dsn),
});
