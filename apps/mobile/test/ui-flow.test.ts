import type { HealthType } from "@polso/mcp/health/catalog";
import { createElement, Fragment } from "react";
import { describe, expect, it } from "vitest";
import type { HealthSource } from "../src/health/reader";
import { backFromWelcome, createWelcomeSignal, firstStep } from "../src/health/start";
import { flatten } from "../src/ui/children";
import { setupText, shortToken } from "../src/ui/setup-text";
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

describe("coming back from the welcome", () => {
  it("reads only when the tab waits for an answer that was given", () => {
    const signal = createWelcomeSignal();
    expect(backFromWelcome("needsAccess", signal)).toBe(false);
    signal.answer();
    // A focus while the tab isn't waiting leaves the answer for later.
    expect(backFromWelcome("done", signal)).toBe(false);
    expect(backFromWelcome("needsAccess", signal)).toBe(true);
    expect(backFromWelcome("needsAccess", signal)).toBe(false);
  });
});

describe("setup text", () => {
  const token = "AbCdEf0123456789-_ghijklmnopqrstuvwxyzWXYZ7f2c";
  const url = "http://192.168.1.42:8765/mcp";

  it("copies the whole token but shows only its ends", () => {
    for (const kind of ["claude", "json"] as const) {
      const { copy, shown } = setupText(kind, url, token);
      expect(copy).toContain(token);
      expect(shown).not.toContain(token);
      expect(shown).not.toContain(token.slice(6, -4));
      expect(shown).toContain(shortToken(token));
      expect(shown).toContain(url);
    }
  });
});

describe("group rows", () => {
  it("opens fragments so each row is separate, with unique keys", () => {
    const row = (label: string) => createElement("Row", { label });
    const rows = flatten([
      row("Server"),
      createElement(Fragment, null, row("Couldn't sync"), row("Try again")),
      false,
      null,
      row("Last sync"),
    ]);
    expect(rows.map((r) => (r.props as { label: string }).label)).toEqual([
      "Server",
      "Couldn't sync",
      "Try again",
      "Last sync",
    ]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });
});
