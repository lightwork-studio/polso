// Feedback through a real Sentry client: the SDK's own event pipeline, with an integration that adds
// what React Native's device context does, and Polso's processor on the global scope as
// src/diagnostics/sentry.ts registers it.
import {
  addBreadcrumb,
  Client,
  type ClientOptions,
  captureFeedback,
  createTransport,
  type Envelope,
  type Event,
  getCurrentScope,
  getGlobalScope,
  getIsolationScope,
  type InternalBaseTransportOptions,
  setCurrentClient,
} from "@sentry/core";
import { afterEach, expect, it } from "vitest";
import { scrubFeedbackEvents } from "../src/diagnostics/scrub";

class TestClient extends Client<ClientOptions> {
  constructor(options: ClientOptions) {
    super(options);
  }
  eventFromException(): PromiseLike<Event> {
    return Promise.resolve({});
  }
  eventFromMessage(): PromiseLike<Event> {
    return Promise.resolve({});
  }
}

afterEach(() => {
  getGlobalScope().clear();
  getIsolationScope().clear();
  getCurrentScope().clear();
});

it("sends a problem report with what the person wrote and nothing the SDK added around it", async () => {
  const envelopes: Envelope[] = [];
  const client = new TestClient({
    dsn: "https://key@o1.ingest.de.sentry.io/1",
    integrations: [
      {
        // What deviceContextIntegration adds from the native SDK: the installation's ID as the
        // user, the vendor ID's hash, the device's name, native tags, extra data and breadcrumbs.
        name: "DeviceContext",
        processEvent(event: Event) {
          return {
            ...event,
            user: { id: "installation-id" },
            contexts: {
              ...event.contexts,
              app: { app_version: "0.1.0", device_app_hash: "hash-of-vendor-id" },
              device: { model: "iPhone17,1", name: "Tim's iPhone", boot_time: "2026-12-27" },
            },
            tags: { ...event.tags, "device.name": "Tim's iPhone" },
            extra: { native: "extra" },
            breadcrumbs: [...(event.breadcrumbs ?? []), { message: "native breadcrumb" }],
          };
        },
      },
    ],
    transport: (options: InternalBaseTransportOptions) =>
      createTransport(options, async () => ({ statusCode: 200 })),
    stackParser: () => [],
    sendDefaultPii: false,
  });
  client.on("beforeEnvelope", (envelope) => {
    envelopes.push(envelope);
  });
  setCurrentClient(client);
  client.init();
  getGlobalScope().addEventProcessor(scrubFeedbackEvents);
  getIsolationScope().setUser({ id: "anonymous" });
  getIsolationScope().setTag("screen", "Health");
  getIsolationScope().setExtra("reading", "72 bpm");
  addBreadcrumb({ message: "Opened Heart rate" });

  captureFeedback({ message: "Sync stops after a minute", email: "tim@example.com" });
  await client.flush(1000);

  const items = envelopes.flatMap(
    ([, entries]) => entries as unknown as [{ type?: string }, unknown][],
  );
  const feedback = items.find(([header]) => header.type === "feedback")?.[1] as Event | undefined;
  expect(feedback?.type).toBe("feedback");
  expect(feedback?.contexts?.feedback).toMatchObject({
    message: "Sync stops after a minute",
    contact_email: "tim@example.com",
  });
  expect(feedback?.contexts?.device).toEqual({ model: "iPhone17,1" });
  expect(feedback?.contexts?.app).toEqual({ app_version: "0.1.0" });
  expect(feedback?.user).toBeUndefined();
  expect(feedback?.tags).toBeUndefined();
  expect(feedback?.extra).toBeUndefined();
  expect(feedback?.breadcrumbs).toBeUndefined();
  const sent = JSON.stringify(envelopes);
  for (const value of [
    "installation-id",
    "hash-of-vendor-id",
    "Tim's iPhone",
    "72 bpm",
    "Heart rate",
  ]) {
    expect(sent, value).not.toContain(value);
  }
});
