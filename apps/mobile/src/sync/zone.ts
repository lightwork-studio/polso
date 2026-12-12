/**
 * Whether the JS clock's local time at `date` is the wall time of the IANA zone `zone`. Polso
 * reads the zone's name from Intl and local days from Date, and after the phone's zone changes
 * the two might not update together. Comparing the wall time to the minute catches any offset
 * difference, since zones differ by at least 15 minutes. When Intl can't answer, this says yes,
 * as sync assumed before it checked.
 */
export function clockInZone(zone: string, date: Date): boolean {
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
    return true;
  }
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  const wall = [part("year"), part("month"), part("day"), part("hour") % 24, part("minute")];
  if (!wall.every(Number.isFinite)) return true;
  const local = [
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
  ];
  return wall.every((n, i) => n === local[i]);
}
