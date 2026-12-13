/** Pure helpers for the Warm stage (no server imports, so they can be unit-tested and used in the browser). */

const NEVER = new Set(["not_interested", "bad_number", "wrong_number"]);

/** Should this call put the person in Warm? Interested/Call back always; otherwise when you wrote notes (unless it was a no). */
export function shouldWarm(disposition: string | null | undefined, notes: string | null | undefined) {
  if (disposition === "interested" || disposition === "callback" || disposition === "booked") return true;
  if (disposition && NEVER.has(disposition)) return false;
  return !!notes?.trim();
}

/** Days until the next follow-up after `done` follow-ups: next day, +2, +4, +7, then weekly. */
export const CADENCE_DAYS = [1, 2, 4, 7];
export const cadenceDays = (done: number) => CADENCE_DAYS[done] ?? 7;

const TZ = "America/Toronto";
/** Offset (ms) of Toronto from UTC at a given instant. */
function tzOffset(at: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - at.getTime();
}
/** Toronto calendar date (y, m, d) of an instant. */
function torontoYmd(at: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day };
}
/** 10:00 Toronto time on the given Toronto calendar date. */
function at10(y: number, m: number, d: number) {
  const guess = new Date(Date.UTC(y, m - 1, d, 10));
  return new Date(guess.getTime() - tzOffset(guess));
}

/** A follow-up `days` days from `from`, at 10:00 Toronto, moved off weekends to Monday. */
export function followUpIn(days: number, from = new Date()) {
  const { y, m, d } = torontoYmd(from);
  const day = new Date(Date.UTC(y, m - 1, d + days));
  const dow = day.getUTCDay();
  if (dow === 6) day.setUTCDate(day.getUTCDate() + 2);
  if (dow === 0) day.setUTCDate(day.getUTCDate() + 1);
  return at10(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate());
}

/** Suggested next follow-up after `done` follow-ups. */
export const nextFollowUpAt = (done: number, from = new Date()) => followUpIn(cadenceDays(done), from);

/** End of today in Toronto, for "due today" counts. */
export function endOfTodayToronto(now = new Date()) {
  const { y, m, d } = torontoYmd(now);
  const guess = new Date(Date.UTC(y, m - 1, d, 23, 59, 59));
  return new Date(guess.getTime() - tzOffset(guess));
}

/** Midnight Toronto, `daysAgo` days before today. */
export function torontoMidnight(daysAgo = 0, now = new Date()) {
  const { y, m, d } = torontoYmd(now);
  const guess = new Date(Date.UTC(y, m - 1, d - daysAgo, 0));
  return new Date(guess.getTime() - tzOffset(guess));
}
/** Monday 00:00 Toronto of the current week. */
export function torontoWeekStart(now = new Date()) {
  const { y, m, d } = torontoYmd(now);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return torontoMidnight((dow + 6) % 7, now);
}
