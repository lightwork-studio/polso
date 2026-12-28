import type { ErrorEvent, Event } from "@sentry/react-native";
import { describe, expect, it } from "vitest";
import { sentryDsn, sentryOptions } from "../src/diagnostics/options";
import { scrubErrorEvent, scrubFeedbackEvent, scrubText } from "../src/diagnostics/scrub";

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

function expectNoValues(text: string) {
  for (const value of VALUES) expect(text, `"${value}" survived in: ${text}`).not.toContain(value);
}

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

  it("removes the current secrets wherever they appear, even without the usual shape", () => {
    const out = scrubText("server health.example.net said no to abc123", [
      "health.example.net",
      "abc123",
    ]);
    expect(out).not.toContain("health.example.net");
    expect(out).not.toContain("abc123");
  });

  it("keeps the words that say what went wrong", () => {
    expect(scrubText("Couldn't read Health data: authorization denied")).toBe(
      "Couldn't read Health data: authorization denied",
    );
    expect(scrubText("TypeError: undefined is not a function")).toBe(
      "TypeError: undefined is not a function",
    );
  });
});

describe("scrubErrorEvent", () => {
  it("leaves no Health value, address, token or person in a crash report", () => {
    const event = errorEvent(
      `Invalid sample HKQuantityTypeIdentifierHeartRate 72 bpm for ${SERVER} with ${TOKEN}`,
      {
        message: "Heart rate 72 bpm",
        logentry: { message: "Blood glucose 98.6 mg/dL", params: ["98.6"] },
        user: { id: "install-1", email: "tim@example.com", ip_address: "203.0.113.7" },
        request: { url: `${SERVER}/v1/records`, headers: { authorization: `Bearer ${TOKEN}` } },
        extra: { sample: { quantity: 72, unit: "bpm" } },
        breadcrumbs: [{ message: "Tapped Heart rate 72 bpm" }],
        server_name: "Tim's iPhone",
        tags: { "event.origin": "javascript" },
        contexts: {
          device: { model: "iPhone17,1", name: "Tim's iPhone", timezone: "Europe/Berlin" },
          os: { name: "iOS", version: "26.2" },
          app: { app_version: "0.1.0", app_build: "42" },
          expo_updates: { update_id: "u1", channel: "preflight" },
          culture: { locale: "de-DE", timezone: "Europe/Berlin" },
          health: { lastReading: "72 bpm" },
          trace: { trace_id: "t", span_id: "s" },
        },
      },
    );
    const out = scrubErrorEvent(event, [TOKEN, SERVER]);
    expectNoValues(JSON.stringify(out));
    expect(JSON.stringify(out)).not.toContain("Tim's iPhone");
    expect(JSON.stringify(out)).not.toContain("Europe/Berlin");
    expect(JSON.stringify(out)).not.toContain("203.0.113.7");
    expect(out.user).toBeUndefined();
    expect(out.request).toBeUndefined();
    expect(out.extra).toBeUndefined();
    expect(out.breadcrumbs).toBeUndefined();
    expect(Object.keys(out.contexts ?? {}).sort()).toEqual(["app", "device", "expo_updates", "os"]);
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
      contexts: {
        feedback: { message: "Sync stops after a minute", contact_email: "tim@example.com" },
        device: { model: "iPhone17,1", name: "Tim's iPhone" },
        culture: { timezone: "Europe/Berlin" },
        health: { lastReading: "72 bpm" },
      },
    };
    const out = scrubFeedbackEvent(event);
    expect(out.contexts?.feedback).toEqual(event.contexts?.feedback);
    expect(out.contexts?.device).toEqual({ model: "iPhone17,1" });
    expect(out.contexts?.health).toBeUndefined();
    expect(out.contexts?.culture).toBeUndefined();
    expect(out.user).toBeUndefined();
    expect(out.breadcrumbs).toBeUndefined();
    expect(out.extra).toBeUndefined();
  });
});

describe("sentryOptions", () => {
  const options = sentryOptions("https://key@o1.ingest.de.sentry.io/1", "preview", () => [TOKEN]);

  it("records nothing about how Polso is used and sends no personal data", () => {
    expect(options).toMatchObject({
      sendDefaultPii: false,
      maxBreadcrumbs: 0,
      tracesSampleRate: 0,
      profilesSampleRate: 0,
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 0,
      attachScreenshot: false,
      attachViewHierarchy: false,
      enableCaptureFailedRequests: false,
      enableAutoSessionTracking: true,
    });
    expect(options.beforeBreadcrumb?.({ message: "Heart rate 72 bpm" })).toBeNull();
  });

  it("runs every crash report through the scrubber with the live secrets", () => {
    const out = options.beforeSend?.(errorEvent(`token ${TOKEN} rejected`), {});
    expect(JSON.stringify(out)).not.toContain(TOKEN);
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
