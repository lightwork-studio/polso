/**
 * Splits a formatted value into its number and unit, so the number can be set in semibold:
 * "4,094 steps" → ["4,094", "steps"]. Text that isn't one number and a unit ("7 h 12 min",
 * "Asleep", "Running, 28 min") comes back whole.
 */
export function splitValue(text: string): { number: string; unit?: string } {
  const match = /^(-?\d[\d,.]*)(?:\s?(%|[^\d\s][^\d]*))?$/.exec(text.trim());
  if (!match?.[1]) return { number: text };
  return match[2] ? { number: match[1], unit: match[2] } : { number: match[1] };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const time = (date: Date) =>
  `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

/**
 * When a reading is from, in the phone's time zone: "Today, 07:12", "Yesterday, 22:41",
 * "27 Nov", or "14 Mar 2024" for another year.
 */
export function whenLabel(date: Date, now: Date): string {
  if (sameDay(date, now)) return `Today, ${time(date)}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return `Yesterday, ${time(date)}`;
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  return date.getFullYear() === now.getFullYear() ? day : `${day} ${date.getFullYear()}`;
}

/** How long ago, roughly: "just now", "2 min ago", "3 h ago", then the day as `whenLabel`. */
export function agoLabel(date: Date, now: Date): string {
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 12 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return whenLabel(date, now);
}
