// The options Polso starts Sentry with, apart from the SDK's native parts so tests can check them.
import type { ReactNativeOptions } from "@sentry/react-native";
import { scrubErrorEvent } from "./scrub";

/** The DSN the build carries, or undefined when crash reports are off. */
export function sentryDsn(extra: Record<string, unknown> | undefined): string | undefined {
  const dsn = extra?.sentryDsn;
  return typeof dsn === "string" && /^https:\/\/[^\s]+$/.test(dsn) ? dsn : undefined;
}

/** The options Polso starts Sentry with, kept apart so a test can check them. */
export function sentryOptions(
  dsn: string,
  environment: string,
  secrets: () => readonly string[],
  onReady: () => void = () => undefined,
): ReactNativeOptions {
  return {
    dsn,
    environment,
    sendDefaultPii: false,
    // No breadcrumbs at all: they would record what was on screen and what was tapped. The
    // native SDK reads enableAutoBreadcrumbTracking and maxBreadcrumbs too.
    maxBreadcrumbs: 0,
    beforeBreadcrumb: () => null,
    enableAutoBreadcrumbTracking: false,
    enableUserInteractionBreadcrumbs: false,
    enableNetworkBreadcrumbs: false,
    enableAppLifecycleBreadcrumbs: false,
    enableSystemEventBreadcrumbs: false,
    // No tracing, profiling or replay: nothing that records how Polso is used. The sample rates
    // are left out, not set to 0: the SDK loads replay, profiling and time-to-display whenever
    // one is set.
    enableAutoPerformanceTracing: false,
    enableAppStartTracking: false,
    enableNativeFramesTracking: false,
    enableStallTracking: false,
    enableUserInteractionTracing: false,
    // No sessions: a session is sent on every launch, under an ID kept for the installation.
    enableAutoSessionTracking: false,
    // No picture of the screen or of its views, which would show Health data.
    attachScreenshot: false,
    attachViewHierarchy: false,
    // Failed requests would carry the paired server's address.
    enableCaptureFailedRequests: false,
    // Messages carry no stack of their own; errors have theirs.
    attachStacktrace: false,
    enableNativeCrashHandling: true,
    enableLogs: false,
    enableAutoConsoleLogs: false,
    beforeSend: (event) => scrubErrorEvent(event, secrets()),
    // Spans and transactions are off; drop any that slip through.
    beforeSendTransaction: () => null,
    // Once the native SDK runs, so what is set on its scope reaches native crash reports too.
    onReady,
  };
}
