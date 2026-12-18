// Calendar arithmetic: which days work, and counting whole workdays forward and back (docs/G1.md rules 1 to 5).
//
// Days are counted as integers (day 0 is 1970-01-01) so that stepping is addition; the date text is converted by
// civil-calendar arithmetic with no clock and no time zone. A point is a boundary between two days: point n is the
// start of day n, and the end of day n is point n + 1. Points are written { date, edge } as in the golden files.

import type { Calendar, DateString, Weekday } from "./model";
import { isDateString, WEEKDAYS } from "./model";

export type Edge = "start" | "end";
export interface Point {
  date: DateString;
  edge: Edge;
}

/** A calendar with its base chain folded in, ready for day tests. */
export interface WorkCalendar {
  id: string;
  hoursPerDay: number;
  /** Working flag per weekday, Monday first. */
  week: readonly boolean[];
  /** Exceptions by day number, the calendar's own over its base's. */
  exceptions: ReadonlyMap<number, boolean>;
  /** Sorted day numbers of working exceptions, used when the week has no workday. */
  extraWorkdays: readonly number[];
}

// ---- Day numbers ----

/** Day number of a YYYY-MM-DD date (1970-01-01 is 0). */
export function dayNumber(date: DateString): number {
  if (!isDateString(date)) throw new RangeError(`not a calendar date: ${date}`);
  let y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)), d = Number(date.slice(8, 10));
  if (m <= 2) y -= 1;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** The YYYY-MM-DD date of a day number. */
export function dateOf(n: number): DateString {
  if (!Number.isSafeInteger(n)) throw new RangeError(`not a day number: ${n}`);
  const z = n + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  if (y < 0 || y > 9999) throw new RangeError(`day number ${n} is outside years 0000 to 9999`);
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Weekday of a day number. 1970-01-01 was a Thursday. */
export const weekdayOfDay = (n: number): Weekday => WEEKDAYS[(((n + 3) % 7) + 7) % 7]!;
export const weekdayOf = (date: DateString): Weekday => weekdayOfDay(dayNumber(date));

/** Point number of a point: the start of day n is n, the end of day n is n + 1. */
export const pointNumber = (p: Point): number => dayNumber(p.date) + (p.edge === "end" ? 1 : 0);

// ---- Building a work calendar ----

/**
 * Folds a calendar and its base chain into a WorkCalendar. The work week and hours per day are the calendar's own;
 * exceptions are inherited from every base, and the nearest calendar's exception wins on a date.
 */
export function workCalendar(calendars: readonly Calendar[], id: string): WorkCalendar {
  const byId = new Map(calendars.map((c) => [c.id, c]));
  const own = byId.get(id);
  if (!own) throw new RangeError(`no calendar ${id}`);
  const exceptions = new Map<number, boolean>();
  const seen = new Set<string>();
  for (let c: Calendar | undefined = own; c; c = c.baseCalendarId === undefined ? undefined : byId.get(c.baseCalendarId)) {
    if (seen.has(c.id)) throw new RangeError(`calendar ${id} has a loop in its base calendars`);
    seen.add(c.id);
    for (const e of c.exceptions) {
      const n = dayNumber(e.date);
      if (!exceptions.has(n)) exceptions.set(n, e.working);
    }
  }
  const sorted = new Map([...exceptions].sort((a, b) => a[0] - b[0]));
  return {
    id,
    hoursPerDay: own.hoursPerDay,
    week: WEEKDAYS.map((w) => own.workweek.includes(w)),
    exceptions: sorted,
    extraWorkdays: [...sorted].filter(([, w]) => w).map(([n]) => n),
  };
}

/** Every calendar of a schedule as a WorkCalendar, by id. */
export function workCalendars(calendars: readonly Calendar[]): Map<string, WorkCalendar> {
  return new Map([...calendars].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((c) => [c.id, workCalendar(calendars, c.id)]));
}

// ---- Day tests and steps (day numbers) ----

const weekWorks = (c: WorkCalendar, n: number) => c.week[WEEKDAYS.indexOf(weekdayOfDay(n))]!;
const hasWeek = (c: WorkCalendar) => c.week.some(Boolean);

export function worksOn(c: WorkCalendar, n: number): boolean {
  const e = c.exceptions.get(n);
  return e ?? weekWorks(c, n);
}

/** First workday on or after day n. */
export function nextWorkdayN(c: WorkCalendar, n: number): number {
  if (!hasWeek(c)) {
    const d = c.extraWorkdays.find((x) => x >= n);
    if (d === undefined) throw new RangeError(`calendar ${c.id} has no workday on or after ${dateOf(n)}`);
    return d;
  }
  while (!worksOn(c, n)) n++;
  return n;
}

/** Last workday on or before day n. */
export function prevWorkdayN(c: WorkCalendar, n: number): number {
  if (!hasWeek(c)) {
    const d = [...c.extraWorkdays].reverse().find((x) => x <= n);
    if (d === undefined) throw new RangeError(`calendar ${c.id} has no workday on or before ${dateOf(n)}`);
    return d;
  }
  while (!worksOn(c, n)) n--;
  return n;
}

/** Moves point p past |lag| workdays: forward to the end of the lag-th, back to the start of it, or not at all. */
export function movePointN(c: WorkCalendar, p: number, lag: number): number {
  if (!Number.isInteger(lag)) throw new RangeError(`lag must be whole workdays: ${lag}`);
  if (lag > 0) {
    let n = p - 1;
    for (let k = 0; k < lag; k++) n = nextWorkdayN(c, n + 1);
    return n + 1;
  }
  let n = p;
  for (let k = 0; k < -lag; k++) n = prevWorkdayN(c, n - 1);
  return n;
}

/** Workdays in the days from up to (not including) to; negative when to is before from. */
export function countWorkdaysN(c: WorkCalendar, from: number, to: number): number {
  if (to < from) return -countWorkdaysN(c, to, from);
  let k = 0;
  for (let n = from; n < to; n++) if (worksOn(c, n)) k++;
  return k;
}

const wholeDays = (days: number) => {
  if (!Number.isInteger(days) || days < 1) throw new RangeError(`days must be a whole number of at least 1: ${days}`);
};

/** Finish day of a span of days workdays starting on day start (which must be a workday). */
export function finishFromN(c: WorkCalendar, start: number, days: number): number {
  wholeDays(days);
  if (!worksOn(c, start)) throw new RangeError(`${dateOf(start)} is not a workday of calendar ${c.id}`);
  return movePointN(c, start, days) - 1;
}

/** Start day of a span of days workdays finishing on day finish (which must be a workday). */
export function startFromN(c: WorkCalendar, finish: number, days: number): number {
  wholeDays(days);
  if (!worksOn(c, finish)) throw new RangeError(`${dateOf(finish)} is not a workday of calendar ${c.id}`);
  return movePointN(c, finish + 1, -days);
}

/**
 * The earliest start day of a span of days workdays that finishes on day finish or later: the start that finishes
 * exactly there, or, on a calendar of listed workdays only that lists fewer than days of them up to finish, its first
 * listed workday (any start finishes late enough, and none is earlier).
 */
export function earliestStartForFinishN(c: WorkCalendar, finish: number, days: number): number {
  if (!hasWeek(c)) {
    const first = c.extraWorkdays[0];
    if (first !== undefined && countWorkdaysN(c, first, finish + 1) < days) return first;
  }
  return startFromN(c, finish, days);
}

// ---- The same steps on dates and points ----

export const isWorkday = (c: WorkCalendar, date: DateString) => worksOn(c, dayNumber(date));
export const nextWorkday = (c: WorkCalendar, date: DateString) => dateOf(nextWorkdayN(c, dayNumber(date)));
export const prevWorkday = (c: WorkCalendar, date: DateString) => dateOf(prevWorkdayN(c, dayNumber(date)));
export const finishFrom = (c: WorkCalendar, start: DateString, days: number) =>
  dateOf(finishFromN(c, dayNumber(start), days));
export const startFrom = (c: WorkCalendar, finish: DateString, days: number) =>
  dateOf(startFromN(c, dayNumber(finish), days));
export const countWorkdays = (c: WorkCalendar, from: DateString, to: DateString) =>
  countWorkdaysN(c, dayNumber(from), dayNumber(to));

/** Moves a point by a lag (rule 4). A zero lag returns the point as given; otherwise the edge says the direction. */
export function movePoint(c: WorkCalendar, p: Point, lag: number): Point {
  if (lag === 0) return { date: p.date, edge: p.edge };
  const q = movePointN(c, pointNumber(p), lag);
  return lag > 0 ? { date: dateOf(q - 1), edge: "end" } : { date: dateOf(q), edge: "start" };
}

/** First workday that starts at or after the point (rule 5, FS and SS). */
export const startAtOrAfter = (c: WorkCalendar, p: Point) => dateOf(nextWorkdayN(c, pointNumber(p)));
/** First workday that ends at or after the point (rule 5, FF and SF). */
export const finishAtOrAfter = (c: WorkCalendar, p: Point) => dateOf(nextWorkdayN(c, pointNumber(p) - 1));
/** Last workday that starts at or before the point. */
export const startAtOrBefore = (c: WorkCalendar, p: Point) => dateOf(prevWorkdayN(c, pointNumber(p)));
/** Last workday that ends at or before the point. */
export const finishAtOrBefore = (c: WorkCalendar, p: Point) => dateOf(prevWorkdayN(c, pointNumber(p) - 1));

// ---- Hours per day ----

/** Whole workdays in a number of hours on this calendar, rounded half away from zero; exact is false when rounded. */
export function hoursToWorkdays(c: WorkCalendar, hours: number): { days: number; exact: boolean } {
  if (!Number.isFinite(hours)) throw new RangeError(`hours must be finite: ${hours}`);
  const raw = hours / c.hoursPerDay;
  const near = Math.round(raw * 1e9) / 1e9;
  const days = Math.sign(near) * Math.round(Math.abs(near));
  return { days: days === 0 ? 0 : days, exact: Number.isInteger(near) };
}

/** Hours in a number of workdays on this calendar. */
export const workdaysToHours = (c: WorkCalendar, days: number) => days * c.hoursPerDay;
