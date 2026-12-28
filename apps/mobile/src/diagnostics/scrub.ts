// What Polso lets into a crash report. A report may carry the app's version, the device model, the
// iOS version, the error's type and where in the code it happened. It must never carry Health data,
// the paired server's address, a token, or anything else a person could be recognized by. These
// functions run on the phone, before a report is queued, on every event the JavaScript layer
// sends. Sentry's server scrubs again (no IP addresses, no location), but that is the second line.
//
// Native crashes are reported by Sentry's iOS SDK on the next launch and don't pass through here.
// They carry the native exception's type and reason, the stack, the device model and iOS. Sentry's
// server replaces the numbers in their messages and drops the device's name and identifiers before
// it stores them (Polso's Sentry project, set up in Lightwork's infrastructure).
import { HEALTH_TYPES } from "@polso/mcp/health/catalog";
import type { ErrorEvent, Event, Exception, StackFrame } from "@sentry/react-native";

/**
 * Contexts a report keeps: the device, iOS, the app's build, and the over-the-air update. The
 * update's ID stays on purpose: it names the update Polso published, the same on every phone that
 * runs it, so a crash can be traced to the update that brought it.
 */
const KEPT_CONTEXTS = new Set(["device", "os", "app", "ota_updates"]);
/** Fields that name, locate or tell apart the phone or its owner. */
const DROPPED_FIELDS: Record<string, readonly string[]> = {
  device: ["name", "id", "timezone", "locale", "boot_time"],
  // A hash of the phone's vendor identifier: the same on every launch of this installation.
  app: ["device_app_hash"],
};
/** Tags a crash report keeps: where the event came from and which update ran. */
const KEPT_TAG =
  /^(?:event\.(?:origin|environment)|expo\.updates\.(?:update_id|channel|runtime_version|emergency_launch))$/;
/** A feedback event also keeps what the person typed into the form. */
const FEEDBACK_CONTEXT = "feedback";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Category values that are everyday words. Alone they don't say what was measured, and matching
// them would blank ordinary messages ("idle", "none", "light", "present").
const EVERYDAY_WORDS = new Set([
  "unspecified",
  "idle",
  "none",
  "light",
  "medium",
  "heavy",
  "mild",
  "moderate",
  "severe",
  "present",
  "positive",
  "negative",
  "increased",
  "decreased",
  "stood",
  "awake",
  "dry",
  "oral",
  "patch",
  "indeterminate",
  "notApplicable",
]);

// Health type names, units and category values, longest first so "Heart rate variability" goes
// before "Heart rate". Short words would blank ordinary messages, so only names of four or more
// letters are matched.
const healthWords = (() => {
  const words = new Set<string>();
  for (const type of HEALTH_TYPES) {
    words.add(type.label);
    for (const value of Object.values(type.values ?? {})) {
      if (!EVERYDAY_WORDS.has(value)) words.add(value);
    }
  }
  return [...words]
    .filter((word) => word.replace(/[^A-Za-z]/g, "").length >= 4)
    .sort((a, b) => b.length - a.length);
})();
const HEALTH_WORDS = new RegExp(`\\b(?:${healthWords.map(escapeRegExp).join("|")})\\b`, "gi");

const units = (() => {
  const all = new Set(["%", "°C", "°F", "bpm", "kcal", "kJ", "ms", "min", "hr", "km", "mi"]);
  for (const type of HEALTH_TYPES) if (type.unit) all.add(type.unit);
  return [...all].sort((a, b) => b.length - a.length);
})();
// A number with an optional unit after it: "72 bpm", "5.2kg", "98.6 °F", "120 mmHg".
const VALUE = new RegExp(
  `[-+]?\\d+(?:[.,]\\d+)*(?:e[-+]?\\d+)?(?:\\s?(?:${units.map(escapeRegExp).join("|")})(?![A-Za-z]))?`,
  "gi",
);
// A unit on its own says what was measured ("Incompatible unit count/min"). Only units that are
// not everyday words: "min", "count" and one-letter units stay.
const UNIT = new RegExp(
  `(?<![A-Za-z0-9/])(?:${units
    .filter((unit) => /[/()*]/.test(unit) || (unit.length >= 4 && unit !== "count"))
    .map(escapeRegExp)
    .join("|")})(?![A-Za-z0-9/])`,
  "g",
);

const RULES: readonly [RegExp, string][] = [
  // Addresses: the paired server, pairing links (polso://pair?…), anything with a scheme.
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*/gi, "<url>"],
  [/[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}/gi, "<email>"],
  // HealthKit identifiers: HKQuantityTypeIdentifierHeartRate, HKWorkoutActivityTypeRunning…
  [/\bHK[A-Za-z]*(?:Identifier|Type|Unit|Value)[A-Za-z]*\b/g, "<health-type>"],
  // Text in quotes or brackets is usually a value: a workout's name, a source, a JSON object.
  [/"[^"\n]{0,500}"|“[^”\n]{0,500}”|‘[^’\n]{0,500}’|`[^`\n]{0,500}`/g, "<text>"],
  [/(^|[\s(:=[,])'[^'\n]{0,500}'(?=$|[\s).,:;\]])/g, "$1<text>"],
  [/\{[^{}]{0,2000}\}/g, "<object>"],
  [/\[(?!object )[^[\]]{0,2000}\]/g, "<list>"],
  // ISO dates and clock times, before the numbers in them are taken one by one.
  [/\b\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?\b/g, "<date>"],
  [/\b\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\b/g, "<time>"],
  // Tokens and identifiers: base64url or hex runs, such as the agent token or a UUID.
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>"],
  [/[A-Za-z0-9_-]{24,}/g, "<token>"],
  [/\b(?=[A-Za-z_-]*\d)(?=[0-9_-]*[A-Za-z])[A-Za-z0-9_-]{12,}\b/g, "<token>"],
  [HEALTH_WORDS, "<health>"],
  [VALUE, "<n>"],
  [UNIT, "<unit>"],
];

/**
 * Every form the given private values can take in a message, longest first: each value as it is,
 * and for an address also its host and host name ("polso.example.com:8443", "polso.example.com").
 */
export function secretForms(values: readonly (string | undefined)[]): string[] {
  const forms = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    forms.add(value);
    let url: URL | undefined;
    try {
      url = new URL(value);
    } catch {
      url = undefined;
    }
    if (url?.host) {
      forms.add(url.host);
      forms.add(url.hostname);
      forms.add(url.origin);
    }
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

/**
 * Replaces anything in a message that could be a value: numbers with their units, dates, Health
 * type names, quoted text, addresses, emails and tokens. `secrets` are removed first, wherever
 * they appear, such as the current agent token and the paired server's address.
 */
export function scrubText(text: string, secrets: readonly string[] = []): string {
  let out = text;
  // Longest first, so an address goes whole before its host is looked for.
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret.length >= 4) out = out.split(secret).join("<secret>");
  }
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out.length > 1000 ? `${out.slice(0, 1000)}…` : out;
}

function scrubFrame(frame: StackFrame): StackFrame {
  // Where in the code, never what the code held.
  const {
    vars: _vars,
    pre_context: _pre,
    context_line: _line,
    post_context: _post,
    ...kept
  } = frame;
  return kept;
}

function scrubException(exception: Exception, secrets: readonly string[]): Exception {
  const out: Exception = { ...exception };
  if (out.value !== undefined) out.value = scrubText(out.value, secrets);
  if (out.mechanism) {
    const { data: _data, ...mechanism } = out.mechanism;
    out.mechanism = mechanism;
  }
  if (out.stacktrace?.frames) {
    out.stacktrace = { ...out.stacktrace, frames: out.stacktrace.frames.map(scrubFrame) };
  }
  return out;
}

function keptContexts(contexts: Event["contexts"], extra?: string): Event["contexts"] {
  const out: NonNullable<Event["contexts"]> = {};
  for (const [name, context] of Object.entries(contexts ?? {})) {
    if (!context || !(KEPT_CONTEXTS.has(name) || name === extra)) continue;
    const kept = { ...context };
    for (const field of DROPPED_FIELDS[name] ?? []) delete kept[field];
    out[name] = kept;
  }
  return out;
}

function keptTags(tags: Event["tags"]): Event["tags"] {
  const kept = Object.entries(tags ?? {}).filter(([name]) => KEPT_TAG.test(name));
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/** Fields no report keeps, whatever put them there. */
function dropPersonal(event: Event): void {
  delete event.user;
  delete event.request;
  delete event.extra;
  delete event.breadcrumbs;
  delete event.server_name;
  delete event.transaction;
  delete event.spans;
  delete event.fingerprint;
}

/** The crash report Polso sends in place of `event`. Used as Sentry's beforeSend. */
export function scrubErrorEvent(event: ErrorEvent, secrets: readonly string[] = []): ErrorEvent {
  const out: ErrorEvent = { ...event };
  dropPersonal(out);
  out.contexts = keptContexts(event.contexts);
  const tags = keptTags(event.tags);
  if (tags) out.tags = tags;
  else delete out.tags;
  if (out.message !== undefined) out.message = scrubText(out.message, secrets);
  if (out.logentry) {
    out.logentry = {
      ...(out.logentry.message !== undefined && {
        message: scrubText(out.logentry.message, secrets),
      }),
    };
  }
  if (out.exception?.values) {
    out.exception = {
      ...out.exception,
      values: out.exception.values.map((value) => scrubException(value, secrets)),
    };
  }
  if (out.threads?.values) {
    out.threads = {
      values: out.threads.values.map((thread) => ({
        ...thread,
        ...(thread.stacktrace?.frames && {
          stacktrace: { ...thread.stacktrace, frames: thread.stacktrace.frames.map(scrubFrame) },
        }),
      })),
    };
  }
  return out;
}

/**
 * A bug report the person sends keeps what they typed, the device and the app's build, and
 * nothing the SDK collected around it: no user, breadcrumbs, tags or extra data.
 */
export function scrubFeedbackEvent(event: Event): Event {
  const out: Event = { ...event };
  dropPersonal(out);
  delete out.tags;
  out.contexts = keptContexts(event.contexts, FEEDBACK_CONTEXT);
  return out;
}

/**
 * The global-scope event processor for feedback events, which skip beforeSend. Global-scope
 * processors run after every integration's, so what the SDK added goes last.
 */
export const scrubFeedbackEvents = (event: Event): Event =>
  event.type === "feedback" ? scrubFeedbackEvent(event) : event;
