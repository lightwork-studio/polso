// startSentry's wiring, with the SDK, the app config and the runtimes stood in for: what it hands
// Sentry.init, what it sets once the native SDK runs, and the secrets its beforeSend removes.
import type { ErrorEvent, ReactNativeOptions } from "@sentry/react-native";
import { beforeEach, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  options: undefined as ReactNativeOptions | undefined,
  processors: [] as unknown[],
  calls: [] as unknown[][],
  client: undefined as object | undefined,
}));

vi.mock("@sentry/react-native", () => ({
  init: (options: ReactNativeOptions) => {
    sdk.options = options;
    sdk.client = {};
  },
  setUser: (...args: unknown[]) => sdk.calls.push(["setUser", ...args]),
  setContext: (...args: unknown[]) => sdk.calls.push(["setContext", ...args]),
  getGlobalScope: () => ({ addEventProcessor: (p: unknown) => sdk.processors.push(p) }),
  getClient: () => sdk.client,
}));
vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: { sentryDsn: "https://key@o1.ingest.de.sentry.io/1", polsoVariant: "preview" },
    },
  },
}));
vi.mock("../src/mcp/runtime", () => ({
  agentAccess: { getState: () => ({ token: "plainsecretword" }) },
}));
vi.mock("../src/sync/runtime", () => ({
  syncController: {
    privateValues: () => ["https://plainhost.example:8460", "quietdevicesecret"],
  },
}));

const { reportsEnabled, startSentry } = await import("../src/diagnostics/sentry");
const { scrubFeedbackEvents } = await import("../src/diagnostics/scrub");

beforeEach(() => {
  sdk.calls.length = 0;
});

it("starts Sentry with the build's DSN and variant, and scrubs feedback on the global scope", () => {
  expect(reportsEnabled()).toBe(false);
  expect(startSentry()).toBe(true);
  expect(sdk.options).toMatchObject({
    dsn: "https://key@o1.ingest.de.sentry.io/1",
    environment: "preview",
    enableAutoSessionTracking: false,
  });
  expect(sdk.processors).toEqual([scrubFeedbackEvents]);
  expect(reportsEnabled()).toBe(true);
});

it("gives the native scope a constant user and no app context once the native SDK runs", () => {
  startSentry();
  expect(sdk.calls).toEqual([]);
  sdk.options?.onReady?.({ didCallNativeInit: true });
  expect(sdk.calls).toEqual([
    ["setUser", { id: "anonymous" }],
    ["setContext", "app", null],
  ]);
});

it("removes the paired server's bare host and the tokens from every crash report", () => {
  startSentry();
  const event: ErrorEvent = {
    type: undefined,
    message: "Couldn't reach plainhost.example or plainhost.example:8460",
    exception: {
      values: [{ type: "Error", value: "token plainsecretword, quietdevicesecret rejected" }],
    },
  };
  const out = JSON.stringify(sdk.options?.beforeSend?.(event, {}));
  for (const value of ["plainhost", "plainsecretword", "quietdevicesecret"]) {
    expect(out, value).not.toContain(value);
  }
});
