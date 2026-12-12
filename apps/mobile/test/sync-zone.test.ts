import { afterEach, describe, expect, it } from "vitest";
import { clockInZone } from "../src/sync/zone";

const zone = process.env.TZ;
const setClock = (tz: string) => {
  process.env.TZ = tz;
};

afterEach(() => {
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
});
