/**
 * Whether the JS clock's local time at `date` is the wall time of the IANA zone `zone`. Polso
 * reads the zone's name from Intl and local days from Date, and after the phone's zone changes
 * the two might not update together. Comparing the wall time to the minute catches any offset
 * difference, since zones differ by at least 15 minutes. When Intl can't answer, or answers
 * wrongly for UTC, this says yes, as sync assumed before it checked.
 */
export function clockInZone(zone: string, date: Date): boolean {
  const utc = wallTime("UTC", date);
  const expected = [
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
  ];
  if (!utc || !same(utc, expected)) return true;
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

const same = (a: readonly number[], b: readonly number[]) => a.every((n, i) => n === b[i]);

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
  const wall = [part("year"), part("month"), part("day"), part("hour") % 24, part("minute")];
  return wall.every(Number.isFinite) ? wall : undefined;
}
