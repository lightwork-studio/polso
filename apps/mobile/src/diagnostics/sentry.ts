// Anonymous crash reports and the bug reports people send, through Sentry (EU region). Off when
// the build carries no DSN (app.config.js, extra.sentryDsn), as in forks and tests.
//
// What a report may hold is decided in ./scrub: no Health data, no server address, no token, no
// breadcrumbs, no user. Nothing here records how the app is used: no tracing, no replay, no
// profiling, no sessions, no screenshots of the screen.
import * as Sentry from "@sentry/react-native";
import Constants from "expo-constants";
import { agentAccess } from "../mcp/runtime";
import { syncController } from "../sync/runtime";
import { sentryDsn, sentryOptions } from "./options";
import { scrubFeedbackEvents, secretForms } from "./scrub";

/** The current secrets a message could contain, removed wherever they appear. */
const liveSecrets = () =>
  secretForms([agentAccess.getState().token, ...syncController.privateValues()]);

/** The user every report names: the same for everyone, so none can be told apart. */
export const ANONYMOUS_USER = { id: "anonymous" };

/**
 * Takes what tells this phone apart off the native SDK's scope, which native crash reports are
 * built from. Without a user, Sentry's iOS SDK names the installation's ID as the user; its app
 * context holds a hash of the phone's vendor ID. The release (app ID, version and build) stays.
 */
function anonymizeNativeScope() {
  Sentry.setUser(ANONYMOUS_USER);
  Sentry.setContext("app", null);
}

let started = false;

/** Starts Sentry once, if the build carries a DSN. Returns whether reports are on. */
export function startSentry(): boolean {
  if (started) return true;
  const dsn = sentryDsn(Constants.expoConfig?.extra);
  if (!dsn) return false;
  const variant = String(Constants.expoConfig?.extra?.polsoVariant ?? "development");
  Sentry.init(sentryOptions(dsn, variant, liveSecrets, anonymizeNativeScope));
  // Feedback events skip beforeSend. A global-scope processor runs after every integration's,
  // the device context's included, so what the SDK added around the person's report goes last.
  Sentry.getGlobalScope().addEventProcessor(scrubFeedbackEvents);
  started = true;
  return true;
}

/** Whether a report can go to Sentry from this build: the SDK runs with a client. */
export const reportsEnabled = () => started && Sentry.getClient() !== undefined;
