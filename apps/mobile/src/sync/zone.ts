/**
 * Whether the JS clock's local time at `date` is the wall time of the IANA zone `zone`.
 *
 * Polso reads the zone's name from Intl and local days from Date. After the phone's zone changes,
 * the two don't update together: Intl asks iOS for the zone, while Hermes' Date answers from its
 * cache of offsets until a time outside it makes Hermes look for a zone change. Once Hermes has
 * noticed one, it empties the whole cache, so from then on all of Date's days are in one zone and
 * checking one time checks them all. (The one conversion that notices the change can be in
 * neither zone; if it's this check's, it reports a disagreement, which errs safe.) Comparing the
 * wall time to the minute catches any offset difference, since zones differ by at least 15
 * minutes.
 *
 * Intl is first checked against zones with known offsets at a fixed moment, not at `date`, so a
 * 12-hour clock or a broken zone option fails at any time of day. When Intl fails that check or
 * can't answer, this says yes, as sync assumed before it checked.
 */
export function inZone(zone: string, date: Date): boolean {
  if (!intlWorks()) return true;
  const wall = wallTime(zone, date);
  if (!wall) return true;
  return same(wall, [
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
  ]);
}

/** 15:30 UTC, when a 12-hour clock reads 3 in UTC and 12 in Tokyo. */
const CHECK = new Date(Date.UTC(2026, 0, 1, 15, 30));
/** The wall times at CHECK in UTC, and in Tokyo (UTC+9, no daylight saving). */
const KNOWN: readonly (readonly [string, readonly number[]])[] = [
  ["UTC", [2026, 1, 1, 15, 30]],
  ["Asia/Tokyo", [2026, 1, 2, 0, 30]],
];

const intlWorks = () =>
  KNOWN.every(([zone, expected]) => {
    const wall = wallTime(zone, CHECK);
    return wall !== undefined && same(wall, expected);
  });

const same = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((n, i) => n === b[i]);

/** Year, month, day, hour and minute of `date` in `zone`, or undefined if Intl can't say. */
function wallTime(zone: string, date: Date): number[] | undefined {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    }).formatToParts(date);
  } catch {
    return undefined;
  }
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  // Some engines write midnight as 24 even with h23.
  const wall = [part("year"), part("month"), part("day"), part("hour") % 24, part("minute")];
  return wall.every(Number.isFinite) ? wall : undefined;
}
