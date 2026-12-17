// The packed calendar text in CALENDAR.clndr_data (docs/XER.md).
//
// Each node is written (number||name(attributes)(children)). Attributes are key|value pairs joined by |. The root is
// CalendarData; DaysOfWeek holds one node per weekday, named 1 (Sunday) to 7 (Saturday), whose children are shifts
// with s (start) and f (finish) times; Exceptions holds one node per day with d, a day count from 1899-12-30, and
// shifts when the day is worked. Padding bytes 0x7F are skipped.

import type { CalendarException, DateString, Weekday } from "../../engine/model";

export interface BlobNode {
  name: string;
  attrs: Record<string, string>;
  children: BlobNode[];
}

/** Parses the packed text. Returns undefined when it is not well formed. */
export function parseCalendarBlob(text: string): BlobNode | undefined {
  const s = text.replace(/\x7f/g, "");
  let i = 0;
  const ws = () => { while (i < s.length && /\s/.test(s[i]!)) i++; };
  const node = (): BlobNode | undefined => {
    ws();
    if (s[i] !== "(") return undefined;
    i++;
    const sep = s.indexOf("||", i);
    const open = s.indexOf("(", i);
    if (sep < 0 || open < 0 || sep > open) return undefined;
    const name = s.slice(sep + 2, open).trim();
    i = open + 1;
    const close = s.indexOf(")", i);
    if (close < 0) return undefined;
    const parts = s.slice(i, close).split("|");
    const attrs: Record<string, string> = {};
    for (let k = 0; k + 1 < parts.length; k += 2) attrs[parts[k]!.trim()] = parts[k + 1]!.trim();
    i = close + 1;
    ws();
    if (s[i] !== "(") return undefined;
    i++;
    const children: BlobNode[] = [];
    for (;;) {
      ws();
      if (s[i] === ")") { i++; break; }
      const c = node();
      if (!c) return undefined;
      children.push(c);
    }
    ws();
    if (s[i] !== ")") return undefined;
    i++;
    return { name, attrs, children };
  };
  const root = node();
  ws();
  return root && i === s.length ? root : undefined;
}

// Day 1 is Sunday in the file; the model's week starts on Monday.
const FILE_DAYS: Record<string, Weekday> = { "1": "sun", "2": "mon", "3": "tue", "4": "wed", "5": "thu", "6": "fri", "7": "sat" };
const MODEL_ORDER: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

const EPOCH_UTC = Date.UTC(1899, 11, 30);
const DAY_MS = 86_400_000;

/** A day count from 1899-12-30 as YYYY-MM-DD. UTC arithmetic only, so no time zone enters. */
export function serialToDate(n: number): DateString {
  return new Date(EPOCH_UTC + n * DAY_MS).toISOString().slice(0, 10);
}

export interface CalendarWeek {
  /** Undefined when the blob has no DaysOfWeek node. */
  workweek?: Weekday[];
  exceptions: CalendarException[];
  /** Hours worked on each working weekday, in model order, from the shift times. */
  shiftHours: number[];
}

const minutes = (t: string | undefined) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
};

function shiftHours(day: BlobNode): number {
  let total = 0;
  for (const sh of day.children) {
    const s = minutes(sh.attrs.s), f0 = minutes(sh.attrs.f);
    if (s === undefined || f0 === undefined) continue;
    // A shift that ends at 00:00 runs to midnight.
    const f = f0 === 0 && s > 0 ? 24 * 60 : f0;
    if (f > s) total += f - s;
  }
  return total / 60;
}

/** Reads the work week and exceptions out of a parsed blob. Exceptions are sorted by date. */
export function calendarWeek(root: BlobNode): CalendarWeek {
  const days = root.children.find((c) => c.name === "DaysOfWeek");
  const exc = root.children.find((c) => c.name === "Exceptions");
  const out: CalendarWeek = { exceptions: [], shiftHours: [] };
  if (days) {
    const working = new Map<Weekday, number>();
    for (const d of days.children) {
      const w = FILE_DAYS[d.name];
      if (w && d.children.length > 0) working.set(w, shiftHours(d));
    }
    out.workweek = MODEL_ORDER.filter((w) => working.has(w));
    out.shiftHours = out.workweek.map((w) => working.get(w)!);
  }
  const seen = new Set<string>();
  for (const e of exc?.children ?? []) {
    const n = Number(e.attrs.d);
    if (!Number.isInteger(n)) continue;
    const date = serialToDate(n);
    if (seen.has(date)) continue;
    seen.add(date);
    out.exceptions.push({ date, working: e.children.length > 0 });
  }
  out.exceptions.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return out;
}

const MODEL_TO_FILE: Record<Weekday, string> = { sun: "1", mon: "2", tue: "3", wed: "4", thu: "5", fri: "6", sat: "7" };

/** YYYY-MM-DD as a day count from 1899-12-30, the reverse of serialToDate. */
export function dateToSerial(d: DateString): number {
  return Math.round((Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) - EPOCH_UTC) / DAY_MS);
}

/** A parsed node back to packed text. Each node is numbered by its place among its siblings. */
export function formatCalendarBlob(root: BlobNode): string {
  const fmt = (n: BlobNode, i: number): string => {
    const attrs = Object.entries(n.attrs).flatMap(([k, v]) => [k, v]).join("|");
    return `(${i}||${n.name}(${attrs})(${n.children.map(fmt).join("")}))`;
  };
  return fmt(root, 0);
}

const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const shift = (s: number, f: number): BlobNode => ({ name: "0", attrs: { s: hhmm(s), f: hhmm(f) }, children: [] });

/**
 * Shifts that add up to the hours of a workday: one shift from 08:00 for up to 16 hours, else two that meet at noon
 * and end at midnight (a 24-hour day runs 00:00 to 12:00 and 12:00 to 00:00).
 */
export function dayShifts(hoursPerDay: number): BlobNode[] {
  const m = Math.round(hoursPerDay * 60);
  if (m <= 16 * 60) return [shift(8 * 60, 8 * 60 + m)];
  return [shift(24 * 60 - m, 12 * 60), shift(12 * 60, 0)];
}

export interface CalendarShape {
  workweek: Weekday[];
  hoursPerDay: number;
  exceptions: CalendarException[];
}

/**
 * The packed calendar for a work week and its exceptions. Shifts of a weekday or a worked exception day are taken from
 * the old calendar when it had them for that day, else made from the hours per day; holidays carry no shifts.
 */
export function calendarNode(cal: CalendarShape, old?: BlobNode): BlobNode {
  const oldDays = old?.children.find((c) => c.name === "DaysOfWeek")?.children ?? [];
  const oldExc = old?.children.find((c) => c.name === "Exceptions")?.children ?? [];
  const generated = dayShifts(cal.hoursPerDay);
  const weekShifts = (w: Weekday) => {
    const o = oldDays.find((d) => d.name === MODEL_TO_FILE[w]);
    return o && o.children.length > 0 ? o.children : generated;
  };
  const working = new Set(cal.workweek);
  const days: BlobNode[] = (["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as Weekday[]).map((w) => ({
    name: MODEL_TO_FILE[w], attrs: {}, children: working.has(w) ? weekShifts(w) : [],
  }));
  const exceptions = [...cal.exceptions].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((e) => {
    const d = String(dateToSerial(e.date));
    let children: BlobNode[] = [];
    if (e.working) {
      const o = oldExc.find((x) => x.attrs.d === d && x.children.length > 0);
      const w = MODEL_ORDER[(new Date(`${e.date}T00:00:00Z`).getUTCDay() + 6) % 7]!;
      children = o ? o.children : working.has(w) ? weekShifts(w) : generated;
    }
    return { name: "0", attrs: { d }, children };
  });
  return {
    name: "CalendarData", attrs: {},
    children: [{ name: "DaysOfWeek", attrs: {}, children: days }, { name: "Exceptions", attrs: {}, children: exceptions }],
  };
}

/**
 * The time of day work starts and ends on a calendar: the earliest shift start and latest shift end of its first
 * working weekday, Monday first. An end at midnight is "24:00". Undefined when no weekday has shifts.
 */
export function workTimes(root: BlobNode): { start: string; end: string } | undefined {
  const days = root.children.find((c) => c.name === "DaysOfWeek")?.children ?? [];
  for (const w of MODEL_ORDER) {
    const d = days.find((x) => x.name === MODEL_TO_FILE[w]);
    const spans = (d?.children ?? []).flatMap((sh) => {
      const s = minutes(sh.attrs.s), f0 = minutes(sh.attrs.f);
      if (s === undefined || f0 === undefined) return [];
      return [[s, f0 === 0 && s > 0 ? 24 * 60 : f0] as const];
    });
    if (spans.length === 0) continue;
    const start = Math.min(...spans.map((x) => x[0]));
    const end = Math.max(...spans.map((x) => x[1]));
    return { start: hhmm(start), end: end >= 24 * 60 ? "24:00" : hhmm(end) };
  }
  return undefined;
}
