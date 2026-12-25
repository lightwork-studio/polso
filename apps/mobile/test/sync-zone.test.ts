import { afterEach, describe, expect, it, vi } from "vitest";
import { inZone } from "../src/sync/zone";

const zone = process.env.TZ;
/** Sets the zone the JS clock's local time is in. */
const setClock = (tz: string) => {
  process.env.TZ = tz;
};

const realFormatToParts = Intl.DateTimeFormat.prototype.formatToParts;
/** Makes Intl answer through `change`, applied to what it would have answered. */
const breakIntl = (
  change: (
    parts: Intl.DateTimeFormatPart[],
    format: Intl.DateTimeFormat,
    date?: Date | number,
  ) => Intl.DateTimeFormatPart[],
) =>
  vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts").mockImplementation(function (
    this: Intl.DateTimeFormat,
    date,
  ) {
    return change(realFormatToParts.call(this, date), this, date);
  });

afterEach(() => {
  vi.restoreAllMocks();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe("zone name and clock", () => {
  it("agree when the clock runs in the named zone", () => {
    setClock("Europe/Berlin");
    expect(inZone("Europe/Berlin", new Date("2026-11-27T22:59:00.000Z"))).toBe(true);
    // Another name with the same offset gives the same days.
    expect(inZone("Europe/Paris", new Date("2026-11-27T12:00:00.000Z"))).toBe(true);
  });

  it("disagree when the clock still has the old zone's offset", () => {
    setClock("Europe/Berlin");
    const nearMidnight = new Date("2026-11-27T23:30:00.000Z");
    expect(inZone("Asia/Tokyo", nearMidnight)).toBe(false);
    expect(inZone("America/New_York", nearMidnight)).toBe(false);
    // Off by only 15 minutes: Kathmandu (+5:45) against Kolkata (+5:30).
    setClock("Asia/Kolkata");
    expect(inZone("Asia/Kathmandu", nearMidnight)).toBe(false);
  });

  it("disagree across a daylight-saving change the clock hasn't caught up with", () => {
    setClock("Etc/GMT-1"); // UTC+1 all year, as Berlin in winter.
    expect(inZone("Europe/Berlin", new Date("2026-01-15T12:00:00.000Z"))).toBe(true);
    expect(inZone("Europe/Berlin", new Date("2026-07-15T12:00:00.000Z"))).toBe(false);
  });

  it("agree when Intl can't read the zone", () => {
    setClock("Europe/Berlin");
    expect(inZone("Not/AZone", new Date("2026-11-27T12:00:00.000Z"))).toBe(true);
  });

  it("agree when Intl can't format at all", () => {
    setClock("Europe/Berlin");
    breakIntl(() => {
      throw new RangeError("no Intl");
    });
    expect(inZone("Asia/Tokyo", new Date("2026-11-27T12:00:00.000Z"))).toBe(true);
  });

  it("agree when Intl has a 12-hour clock, even at an hour where UTC and Tokyo look right", () => {
    // At 02:30 UTC a 12-hour clock gives the right hour in UTC (2) and Tokyo (11), but not in
    // New York (21:30 reads 9:30), so a check at the sync's own time would let it through.
    setClock("America/New_York");
    breakIntl((parts) =>
      parts.map((p) => (p.type === "hour" ? { ...p, value: String(Number(p.value) % 12) } : p)),
    );
    expect(inZone("America/New_York", new Date("2026-11-27T02:30:00.000Z"))).toBe(true);
  });

  it("agree when Intl ignores the zone it's given", () => {
    setClock("Europe/Berlin");
    const local = new Intl.DateTimeFormat("en-US", {
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    // An Intl that formats every zone in the clock's zone would agree with any name.
    breakIntl((_parts, _format, date) => realFormatToParts.call(local, date));
    expect(inZone("Asia/Tokyo", new Date("2026-11-27T14:30:00.000Z"))).toBe(true);
    expect(inZone("Europe/Berlin", new Date("2026-11-27T14:30:00.000Z"))).toBe(true);
  });

  it("still tell zones apart when Intl writes midnight as 24", () => {
    setClock("Europe/Berlin");
    breakIntl((parts) =>
      parts.map((p) => (p.type === "hour" && p.value === "00" ? { ...p, value: "24" } : p)),
    );
    // 00:30 in Tokyo is part of the self-check; midnight in Berlin is the date itself.
    expect(inZone("Europe/Berlin", new Date("2026-11-27T23:00:00.000Z"))).toBe(true);
    expect(inZone("Asia/Tokyo", new Date("2026-11-27T23:00:00.000Z"))).toBe(false);
  });
});
