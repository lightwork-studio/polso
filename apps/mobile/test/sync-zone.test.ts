import { afterEach, describe, expect, it, vi } from "vitest";
import { clockInZone } from "../src/sync/zone";

const zone = process.env.TZ;
const setClock = (tz: string) => {
  process.env.TZ = tz;
};

afterEach(() => {
  vi.restoreAllMocks();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe("clock and zone", () => {
  it("agrees when the clock runs in the named zone", () => {
    setClock("Europe/Berlin");
    expect(clockInZone("Europe/Berlin", new Date("2026-11-27T22:59:00.000Z"))).toBe(true);
    // Another name with the same offset gives the same days.
    expect(clockInZone("Europe/Paris", new Date("2026-11-27T12:00:00.000Z"))).toBe(true);
  });

  it("disagrees when the clock still has the old zone's offset", () => {
    setClock("Europe/Berlin");
    const nearMidnight = new Date("2026-11-27T23:30:00.000Z");
    expect(clockInZone("Asia/Tokyo", nearMidnight)).toBe(false);
    expect(clockInZone("America/New_York", nearMidnight)).toBe(false);
    // Off by only 15 minutes: Kathmandu (+5:45) against Kolkata (+5:30).
    setClock("Asia/Kolkata");
    expect(clockInZone("Asia/Kathmandu", nearMidnight)).toBe(false);
  });

  it("disagrees across a daylight-saving change the clock hasn't caught up with", () => {
    setClock("Etc/GMT-1"); // UTC+1 all year, as Berlin in winter.
    expect(clockInZone("Europe/Berlin", new Date("2026-01-15T12:00:00.000Z"))).toBe(true);
    expect(clockInZone("Europe/Berlin", new Date("2026-07-15T12:00:00.000Z"))).toBe(false);
  });

  it("assumes agreement when Intl can't read the zone", () => {
    expect(clockInZone("Not/AZone", new Date())).toBe(true);
  });

  it("assumes agreement when Intl gets even UTC wrong, as with a 12-hour clock", () => {
    setClock("Europe/Berlin");
    const formatToParts = Intl.DateTimeFormat.prototype.formatToParts;
    // An Intl that ignores hourCycle: 15:30 comes back as 3:30.
    vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts").mockImplementation(function (
      this: Intl.DateTimeFormat,
      date,
    ) {
      return formatToParts
        .call(this, date)
        .map((p) => (p.type === "hour" ? { ...p, value: String(Number(p.value) % 12) } : p));
    });
    expect(clockInZone("Europe/Berlin", new Date("2026-11-27T14:30:00.000Z"))).toBe(true);
    expect(clockInZone("Asia/Tokyo", new Date("2026-11-27T14:30:00.000Z"))).toBe(true);
  });

  it("assumes agreement when Intl ignores the zone it's given", () => {
    setClock("Europe/Berlin");
    const formatToParts = Intl.DateTimeFormat.prototype.formatToParts;
    const utc = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    // An Intl that formats every zone as UTC.
    vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts").mockImplementation((date) =>
      formatToParts.call(utc, date),
    );
    expect(clockInZone("Asia/Tokyo", new Date("2026-11-27T14:30:00.000Z"))).toBe(true);
  });
});
