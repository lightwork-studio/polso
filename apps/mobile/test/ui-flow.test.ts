import type { HealthType } from "@polso/mcp/health/catalog";
import { describe, expect, it } from "vitest";
import type { HealthSource } from "../src/health/reader";
import { createWelcomeSignal, firstStep } from "../src/health/start";
import { sheetExit } from "../src/ui/sheet";

const steps: HealthType = {
  id: "HKQuantityTypeIdentifierStepCount",
  kind: "quantity",
  label: "Step count",
};

function source(options: { available?: boolean; needsRequest: boolean }) {
  const calls = { needsRequest: 0 };
  const fake: HealthSource = {
    isHealthDataAvailable: () => options.available ?? true,
    availability: (ids) => Object.fromEntries(ids.map((id) => [id, true])),
    needsRequest: async () => {
      calls.needsRequest++;
      return options.needsRequest;
    },
    requestRead: async () => undefined,
    latest: async () => ({ status: "empty" }),
  };
  return { fake, calls };
}

describe("the Health tab's first step", () => {
  it("opens the welcome while Health still has types to ask about", async () => {
    const { fake } = source({ needsRequest: true });
    expect(await firstStep(fake, [steps], false)).toBe("welcome");
  });

  it("reads once access was asked for before", async () => {
    const { fake } = source({ needsRequest: false });
    expect(await firstStep(fake, [steps], false)).toBe("read");
  });

  it("reads after the welcome even if Health still says a request is needed", async () => {
    // HealthKit can keep reporting a request as needed (an unknown status, or a type it never
    // prompts for). Checking again would send the person straight back to the welcome.
    const { fake, calls } = source({ needsRequest: true });
    expect(await firstStep(fake, [steps], true)).toBe("read");
    expect(calls.needsRequest).toBe(0);
  });

  it("reports a device without Health, before anything else", async () => {
    const { fake } = source({ available: false, needsRequest: true });
    expect(await firstStep(fake, [steps], true)).toBe("unsupported");
  });
});

describe("the welcome signal", () => {
  it("counts an answer once", () => {
    const signal = createWelcomeSignal();
    // The tab gains focus just before the welcome opens: nothing was answered yet.
    expect(signal.take()).toBe(false);
    signal.answer();
    expect(signal.take()).toBe(true);
    expect(signal.take()).toBe(false);
  });
});

describe("closing a sheet", () => {
  it("returns to what's under it", () => {
    expect(sheetExit({ canDismiss: true, canGoBack: true })).toEqual({ pop: "dismiss" });
    expect(sheetExit({ canDismiss: false, canGoBack: true })).toEqual({ pop: "back" });
  });

  it("opens the tabs when a cold-start link left nothing under the sheet", () => {
    expect(sheetExit({ canDismiss: false, canGoBack: false })).toEqual({
      pop: "none",
      navigate: "/",
    });
  });

  it("always goes to the Server tab for Show progress", () => {
    expect(sheetExit({ canDismiss: true, canGoBack: true }, "/server")).toEqual({
      pop: "dismiss",
      navigate: "/server",
    });
    expect(sheetExit({ canDismiss: false, canGoBack: false }, "/server")).toEqual({
      pop: "none",
      navigate: "/server",
    });
  });
});
