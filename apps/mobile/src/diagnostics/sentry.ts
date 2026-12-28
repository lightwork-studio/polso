// Anonymous crash reports and the bug reports people send, through Sentry (EU region). Off when
// the build carries no DSN (app.config.js, extra.sentryDsn), as in forks and tests.
//
// What a report may hold is decided in ./scrub: no Health data, no server address, no token, no
// breadcrumbs, no user. Nothing here records how the app is used: no tracing, no replay, no
// profiling, no screenshots of the screen.
import * as Sentry from "@sentry/react-native";
import Constants from "expo-constants";
import { agentAccess } from "../mcp/runtime";
import { syncController } from "../sync/runtime";
import { sentryDsn, sentryOptions } from "./options";
import { scrubFeedbackEvent } from "./scrub";

/** The current secrets a message could contain, removed wherever they appear. */
function liveSecrets(): string[] {
  const secrets: string[] = [];
  const token = agentAccess.getState().token;
  if (token) secrets.push(token);
  const server = syncController.getView().server;
  if (server) secrets.push(server);
  return secrets;
}

let started = false;

/** Starts Sentry once, if the build carries a DSN. Returns whether reports are on. */
export function startSentry(): boolean {
  if (started) return true;
  const dsn = sentryDsn(Constants.expoConfig?.extra);
  if (!dsn) return false;
  const variant = String(Constants.expoConfig?.extra?.polsoVariant ?? "development");
  Sentry.init(sentryOptions(dsn, variant, liveSecrets));
  // Feedback events skip beforeSend; this runs after every other processor, so what the SDK added
  // around the person's report is taken out last.
  Sentry.addEventProcessor((event) =>
    event.type === "feedback" ? scrubFeedbackEvent(event) : event,
  );
  started = true;
  return true;
}

/** Whether a report can go to Sentry from this build. */
export const reportsEnabled = () => started;
