import { describe, expect, it } from "vitest";
import type { AccessState } from "../src/mcp/access";
import type { SyncView } from "../src/sync/controller";
import { agoLabel, splitValue, whenLabel } from "../src/ui/format";
import { endpointPart, shortHost, syncPart } from "../src/ui/status";

describe("splitValue", () => {
  it("splits a number from its unit", () => {
    expect(splitValue("4,094 steps")).toEqual({ number: "4,094", unit: "steps" });
    expect(splitValue("54 bpm")).toEqual({ number: "54", unit: "bpm" });
    expect(splitValue("78.4 kg")).toEqual({ number: "78.4", unit: "kg" });
    expect(splitValue("14.5/min")).toEqual({ number: "14.5", unit: "/min" });
    expect(splitValue("97%")).toEqual({ number: "97", unit: "%" });
    expect(splitValue("12")).toEqual({ number: "12" });
  });

  it("keeps text that isn't a single number and unit whole", () => {
    expect(splitValue("7 h 12 min")).toEqual({ number: "7 h 12 min" });
    expect(splitValue("Asleep")).toEqual({ number: "Asleep" });
    expect(splitValue("Running, 28 min")).toEqual({ number: "Running, 28 min" });
    expect(splitValue("1990-04-02")).toEqual({ number: "1990-04-02" });
  });
});

describe("whenLabel", () => {
  const now = new Date(2026, 11, 5, 14, 30);

  it("names today and yesterday with the time", () => {
    expect(whenLabel(new Date(2026, 11, 5, 7, 2), now)).toBe("Today, 07:02");
    expect(whenLabel(new Date(2026, 11, 4, 22, 41), now)).toBe("Yesterday, 22:41");
  });

  it("gives older days as a date, with the year only when it differs", () => {
    expect(whenLabel(new Date(2026, 10, 27, 6, 0), now)).toBe("27 Nov");
    expect(whenLabel(new Date(2024, 2, 14), now)).toBe("14 Mar 2024");
  });

  it("knows yesterday across a month boundary", () => {
    expect(whenLabel(new Date(2026, 10, 30, 23, 5), new Date(2026, 11, 1, 8, 0))).toBe(
      "Yesterday, 23:05",
    );
  });
});

describe("agoLabel", () => {
  const now = new Date(2026, 11, 5, 14, 30);
  it("counts minutes, then hours, then falls back to the day", () => {
    expect(agoLabel(new Date(2026, 11, 5, 14, 29, 40), now)).toBe("just now");
    expect(agoLabel(new Date(2026, 11, 5, 14, 28), now)).toBe("2 min ago");
    expect(agoLabel(new Date(2026, 11, 5, 11, 10), now)).toBe("3 h ago");
    expect(agoLabel(new Date(2026, 11, 4, 22, 41), now)).toBe("Yesterday, 22:41");
  });
});

describe("status line", () => {
  const now = new Date("2026-12-05T14:30:00Z");
  const server = "https://homebox.example.ts.net:8460";

  it("shortens a server to its first host label, but keeps addresses whole", () => {
    expect(shortHost(server)).toBe("homebox");
    expect(shortHost("https://192.168.1.20:8460")).toBe("192.168.1.20");
    expect(shortHost("https://[fd7a::1]:8460")).toBe("[fd7a::1]");
  });

  it("describes the server side", () => {
    const view = (v: Partial<SyncView>): SyncView => ({ status: { name: "idle" }, server, ...v });
    expect(syncPart({ status: { name: "unpaired" } }, now)).toEqual({
      tone: "off",
      text: "Not paired",
    });
    expect(syncPart(view({ lastSyncAt: "2026-12-05T14:28:00Z" }), now)).toEqual({
      tone: "ok",
      text: "Synced 2 min ago",
      detail: "homebox",
    });
    expect(syncPart(view({}), now)).toMatchObject({ tone: "ok", text: "Paired" });
    expect(syncPart(view({ status: { name: "syncing", sent: 10 } }), now).text).toBe("Syncing");
    expect(syncPart(view({ status: { name: "failed", message: "x" } }), now).tone).toBe("warn");
    expect(syncPart(view({ status: { name: "paused", message: "x" } }), now).tone).toBe("warn");
  });

  it("describes the endpoint", () => {
    const access = (status: AccessState["status"]): AccessState => ({ enabled: true, status });
    expect(endpointPart(access({ name: "off" }))).toEqual({ tone: "off", text: "Endpoint off" });
    expect(endpointPart(access({ name: "on" }))).toEqual({ tone: "ok", text: "Endpoint on" });
    expect(endpointPart(access({ name: "failed", message: "Port in use" })).tone).toBe("warn");
  });
});
