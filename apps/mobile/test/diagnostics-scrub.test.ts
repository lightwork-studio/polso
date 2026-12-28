import type { ErrorEvent, Event } from "@sentry/react-native";
import { describe, expect, it } from "vitest";
import { sentryDsn, sentryOptions } from "../src/diagnostics/options";
import {
  scrubErrorEvent,
  scrubFeedbackEvent,
  scrubText,
  secretForms,
} from "../src/diagnostics/scrub";

// Synthetic values only. Each one must be gone from the report.
const TOKEN = "q3Yh-Lr8_vWz0KpT2mXn5BcD7eFgHiJkLmNoPqRsTuV";
const SERVER = "https://health.example.net:8460";
const VALUES = [
  "72",
  "bpm",
  "5.2",
  "98.6",
  "2026-12-27T07:31:00Z",
  "07:31",
  "Morning Run",
  "Heart rate",
  "Blood glucose",
  "HKQuantityTypeIdentifierHeartRate",
  "HKCategoryTypeIdentifierSleepAnalysis",
  "mg/dL",
  "tim@example.com",
  TOKEN,
  "health.example.net",
];

// Secrets no generic rule catches: plain words and a bare host. Only the secrets path removes them,
// so these prove that it does. Shaped as liveSecrets() in src/diagnostics/sentry.ts makes them.
const AGENT_TOKEN = "plainsecretword";
const SYNC_TOKEN = "quietdevicesecret";
const PAIRED = "https://plainhost.example";
const PAIRING = "https://otherhost.example:8460";
const LIVE = secretForms([AGENT_TOKEN, PAIRED, SYNC_TOKEN, PAIRING, "pairingcodeword"]);
const PLAIN = [
  AGENT_TOKEN,
  SYNC_TOKEN,
  "plainhost.example",
  "otherhost.example",
  "pairingcodeword",
];

function expectNone(text: string, values: readonly string[]) {
  for (const value of values) expect(text, `"${value}" survived in: ${text}`).not.toContain(value);
}
const expectNoValues = (text: string) => expectNone(text, VALUES);

function errorEvent(value: string, extra: Partial<ErrorEvent> = {}): ErrorEvent {
  return {
    type: undefined,
    event_id: "0123456789abcdef0123456789abcdef",
    exception: {
      values: [
        {
          type: "HealthKitError",
          value,
          mechanism: { type: "onerror", handled: false, data: { reading: "72 bpm" } },
          stacktrace: {
            frames: [
              {
                filename: "app:///main.jsbundle",
                function: "readPreviews",
                lineno: 12,
                colno: 7,
                vars: { sample: { quantity: 72, unit: "count/min" } },
                context_line: "const heartRate = 72;",
              },
            ],
          },
        },
      ],
    },
    ...extra,
  };
}

describe("scrubText", () => {
  it("removes values, units, dates, types, names and addresses from HealthKit errors", () => {
    const messages = [
      "Invalid sample HKQuantityTypeIdentifierHeartRate: 72 bpm at 2026-12-27T07:31:00Z",
      'Workout "Morning Run" (5.2 km) has no route',
      "Couldn't save Heart rate value 72 count/min recorded at 07:31",
      "Blood glucose 98.6 mg/dL out of range for HKCategoryTypeIdentifierSleepAnalysis",
      `Sync to ${SERVER}/v1/records failed with token ${TOKEN}`,
      "Reply to tim@example.com about [72, 98.6, 5.2]",
      'JSON {"type":"HKQuantityTypeIdentifierHeartRate","value":72,"unit":"bpm"}',
      "Pairing link polso://pair?server=health.example.net&code=Zx81Qe5mVb0Lk3",
    ];
    for (const message of messages) expectNoValues(scrubText(message));
  });

  it("removes a unit on its own, which says what was measured", () => {
    const out = scrubText("Incompatible unit count/min for HKQuantityTypeIdentifierHeartRate");
    expect(out).toBe("Incompatible unit <unit> for <health-type>");
    expect(scrubText("Expected mg/dL or mmHg")).toBe("Expected <unit> or <unit>");
  });

  it("removes every form of the live secrets, though no other rule would", () => {
    const messages = [
      `Agent token ${AGENT_TOKEN} rejected`,
      "Couldn't reach plainhost.example: timed out",
      `fetch ${PAIRED}/sync/v1/changes failed`,
      "connect otherhost.example:8460 refused",
      "Unknown host otherhost.example while pairing",
      `Bearer ${SYNC_TOKEN} expired`,
      "code pairingcodeword already used",
    ];
    // Without the secrets they'd survive: the test would prove nothing otherwise.
    const unscrubbed = messages.map((message) => scrubText(message)).join("\n");
    for (const value of PLAIN) expect(unscrubbed).toContain(value);
    for (const message of messages) expectNone(scrubText(message, LIVE), PLAIN);
  });

  it("keeps the words that say what went wrong", () => {
    expect(scrubText("Couldn't read Health data: authorization denied")).toBe(
      "Couldn't read Health data: authorization denied",
    );
    expect(scrubText("TypeError: undefined is not a function")).toBe(
      "TypeError: undefined is not a function",
    );
    // Category values that are everyday words stay.
    expect(scrubText("Listener idle; none present, light mode, result positive or negative")).toBe(
      "Listener idle; none present, light mode, result positive or negative",
    );
    expect(scrubText("Retries increased after Math.min of count")).toBe(
      "Retries increased after Math.min of count",
    );
  });
});

describe("secretForms", () => {
  it("adds each address's host and host name, longest first", () => {
    expect(secretForms([undefined, "", PAIRING, AGENT_TOKEN])).toEqual([
      "https://otherhost.example:8460",
      "otherhost.example:8460",
      "otherhost.example",
      AGENT_TOKEN,
    ]);
  });
});

describe("scrubErrorEvent", () => {
  it("leaves no Health value, address, token or person in a crash report", () => {
    const event = errorEvent(
      `Invalid sample HKQuantityTypeIdentifierHeartRate 72 bpm for plainhost.example with ${AGENT_TOKEN}`,
      {
        message: `Heart rate 72 bpm via ${PAIRED}`,
        logentry: { message: `Blood glucose 98.6 mg/dL, token ${SYNC_TOKEN}`, params: ["98.6"] },
        user: { id: "install-1", email: "tim@example.com", ip_address: "203.0.113.7" },
        request: { url: `${SERVER}/v1/records`, headers: { authorization: `Bearer ${TOKEN}` } },
        extra: { sample: { quantity: 72, unit: "bpm" } },
        breadcrumbs: [{ message: "Tapped Heart rate 72 bpm" }],
        server_name: "Tim's iPhone",
        tags: {
          "event.origin": "javascript",
          "expo.updates.update_id": "u1",
          "device.name": "Tim's iPhone",
          host: "plainhost.example",
        },
        fingerprint: ["plainhost.example"],
        contexts: {
          device: {
            model: "iPhone17,1",
            name: "Tim's iPhone",
            id: "device-id-1",
            timezone: "Europe/Berlin",
          },
          os: { name: "iOS", version: "26.2" },
          app: { app_version: "0.1.0", app_build: "42", device_app_hash: "hash-of-vendor-id" },
          ota_updates: { update_id: "u1", channel: "preflight" },
          culture: { locale: "de-DE", timezone: "Europe/Berlin" },
          health: { lastReading: "72 bpm" },
          trace: { trace_id: "t", span_id: "s" },
        },
      },
    );
    const out = scrubErrorEvent(event, LIVE);
    const text = JSON.stringify(out);
    expectNoValues(text);
    expectNone(text, PLAIN);
    expectNone(text, ["Tim's iPhone", "Europe/Berlin", "203.0.113.7", "device-id-1", "hash-of"]);
    expect(out.user).toBeUndefined();
    expect(out.request).toBeUndefined();
    expect(out.extra).toBeUndefined();
    expect(out.breadcrumbs).toBeUndefined();
    expect(out.tags).toEqual({ "event.origin": "javascript", "expo.updates.update_id": "u1" });
    expect(Object.keys(out.contexts ?? {}).sort()).toEqual(["app", "device", "os", "ota_updates"]);
    // The update's ID names the published update, the same on every phone, so it stays.
    expect(out.contexts?.ota_updates).toEqual({ update_id: "u1", channel: "preflight" });
  });

  it("keeps what's needed to find the bug: type, frames, device, iOS and build", () => {
    const out = scrubErrorEvent(
      errorEvent("Invalid sample 72 bpm", {
        contexts: {
          device: { model: "iPhone17,1" },
          os: { name: "iOS", version: "26.2" },
          app: { app_version: "0.1.0" },
        },
        release: "app.polso.preview@0.1.0+42",
      }),
    );
    const exception = out.exception?.values?.[0];
    expect(exception?.type).toBe("HealthKitError");
    expect(exception?.stacktrace?.frames?.[0]).toEqual({
      filename: "app:///main.jsbundle",
      function: "readPreviews",
      lineno: 12,
      colno: 7,
    });
    expect(out.contexts?.device).toEqual({ model: "iPhone17,1" });
    expect(out.contexts?.os).toEqual({ name: "iOS", version: "26.2" });
    expect(out.release).toBe("app.polso.preview@0.1.0+42");
  });

  it("scrubs native threads' frames too", () => {
    const out = scrubErrorEvent({
      type: undefined,
      threads: {
        values: [
          {
            id: 1,
            stacktrace: { frames: [{ function: "f", vars: { heartRate: "72" } }] },
          },
        ],
      },
    });
    expect(JSON.stringify(out)).not.toContain("heartRate");
  });
});

describe("scrubFeedbackEvent", () => {
  it("keeps what the person wrote and drops what the SDK added around it", () => {
    const event: Event = {
      type: "feedback",
      user: { id: "install-1" },
      breadcrumbs: [{ message: "Heart rate 72 bpm" }],
      extra: { sample: 72 },
      tags: { "event.origin": "javascript" },
      contexts: {
        feedback: { message: "Sync stops after a minute", contact_email: "tim@example.com" },
        device: { model: "iPhone17,1", name: "Tim's iPhone" },
        app: { app_version: "0.1.0", device_app_hash: "hash-of-vendor-id" },
        culture: { timezone: "Europe/Berlin" },
        health: { lastReading: "72 bpm" },
      },
    };
    const out = scrubFeedbackEvent(event);
    expect(out.contexts?.feedback).toEqual(event.contexts?.feedback);
    expect(out.contexts?.device).toEqual({ model: "iPhone17,1" });
    expect(out.contexts?.app).toEqual({ app_version: "0.1.0" });
    expect(out.contexts?.health).toBeUndefined();
    expect(out.contexts?.culture).toBeUndefined();
    expect(out.user).toBeUndefined();
    expect(out.breadcrumbs).toBeUndefined();
    expect(out.extra).toBeUndefined();
    expect(out.tags).toBeUndefined();
  });
});

describe("sentryOptions", () => {
  const ready: string[] = [];
  const options = sentryOptions(
    "https://key@o1.ingest.de.sentry.io/1",
    "preview",
    () => LIVE,
    () => ready.push("ready"),
  );

  it("records nothing about how Polso is used and sends no personal data", () => {
    expect(options).toMatchObject({
      sendDefaultPii: false,
      maxBreadcrumbs: 0,
      enableAutoBreadcrumbTracking: false,
      attachScreenshot: false,
      attachViewHierarchy: false,
      enableCaptureFailedRequests: false,
      // A session goes out on every launch, under an ID kept for the installation.
      enableAutoSessionTracking: false,
      // Crashes and app hangs are what the reports are for.
      enableNativeCrashHandling: true,
    });
    expect(options).not.toHaveProperty("enableAppHangTracking");
    // Any sample rate, even 0, loads replay, profiling or time-to-display.
    for (const rate of [
      "tracesSampleRate",
      "tracesSampler",
      "profilesSampleRate",
      "replaysSessionSampleRate",
      "replaysOnErrorSampleRate",
    ]) {
      expect(options, rate).not.toHaveProperty(rate);
    }
    expect(options.beforeBreadcrumb?.({ message: "Heart rate 72 bpm" })).toBeNull();
  });

  it("runs every crash report through the scrubber with the live secrets", () => {
    const out = options.beforeSend?.(errorEvent(`token ${AGENT_TOKEN} for plainhost.example`), {});
    expectNone(JSON.stringify(out), [AGENT_TOKEN, "plainhost.example"]);
  });

  it("calls back once the native SDK runs", () => {
    options.onReady?.({ didCallNativeInit: true });
    expect(ready).toEqual(["ready"]);
  });
});

describe("sentryDsn", () => {
  it("turns reports on only for an https DSN", () => {
    expect(sentryDsn({ sentryDsn: "https://key@o1.ingest.de.sentry.io/1" })).toBe(
      "https://key@o1.ingest.de.sentry.io/1",
    );
    expect(sentryDsn({ sentryDsn: "" })).toBeUndefined();
    expect(sentryDsn({ sentryDsn: "http://key@example.com/1" })).toBeUndefined();
    expect(sentryDsn(undefined)).toBeUndefined();
  });
});
