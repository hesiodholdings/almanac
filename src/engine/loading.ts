// Resource and cost loading: cost and hours spread over the schedule's dates, summed by week or month, with the
// cumulative cost as the cash flow.
//
// Every assignment and expense is spread evenly over the workdays of its activity's calendar inside a span:
// - actual amounts over the actual dates: actual start to actual finish when complete, actual start to the day before
//   the data date when under way;
// - remaining amounts over the dates of the remaining work cpm gives, early or late as the options say;
// - budgeted amounts over the whole current span: actual start (else the early or late start) to actual finish (else
//   the early or late finish).
// A span with no workday of the calendar spreads over every day in it; a milestone's span is its one day.
//
// An assignment with a resource curve on an activity of one of the two fixed duration types spreads its budgeted
// units and cost by the curve over the whole current span, and its remaining units and cost by the part of the curve
// the remaining span covers; actual amounts stay even, since the model holds no record of when they fell. The curve is
// the line through its 21 points, at 0%, 5%, ... 100% of the span; day i of n takes the area under the line from i/n
// to (i+1)/n. The first k days take floor(T x area to k/n / whole area), worked in whole numbers, so the days add to T.
// A curve on any other duration type is held but not used. A role-only assignment counts its units as hours, as the
// work of people, and keeps its held costs, since the model holds no role prices; it has no resource row.
//
// An expense falls by its accrual type: uniform (the default) as above, start all on the first day of each span, end
// all on the last.
//
// An assignment with costs linked to units takes its cost from its units: each part's units are spread as above, and
// each day's units are priced at the price in effect that day (priceOn) on the assignment's rate type. Cost for the
// first k days is the sum of units times price rounded half up to a cent, so the days add to the rounded total.
//
// Money stays in integer cents and hours in integer thousandths of an hour until the end. A total of T over n days
// gives day i (from 0) floor(T(i+1)/n) - floor(Ti/n), so the days add up to T exactly and no cent is lost.
// Periods run without a gap from the first to the last that holds an amount; cumulative columns carry the cash flow.

import type { Assignment, Cents, DateString, RateType, Resource, ResourceType, Schedule, Weekday } from "./model";
import { CURVE_POINTS, WEEKDAYS } from "./model";
import { fixesDuration } from "./duration-types";
import { dateOf, dayNumber, weekdayOfDay, workCalendars, worksOn, type WorkCalendar } from "./calendar";
import { cpm, type ActivityDates } from "./cpm";

export type LoadingPeriod = "week" | "month";
export type LoadingBasis = "early" | "late";

export interface LoadingOptions {
  /** Week (the default) or calendar month. */
  period?: LoadingPeriod;
  /** Remaining work on early dates (the default) or late dates. */
  basis?: LoadingBasis;
  /** First day of a week (default mon). */
  weekStart?: Weekday;
}

/** One amount in three parts: budgeted, actual to date and remaining. */
export interface Split {
  budgeted: number;
  actual: number;
  remaining: number;
}

export interface PeriodLoading {
  /** First and last day of the period. */
  start: DateString;
  finish: DateString;
  /** Cents from assignments and expenses. */
  cost: Split;
  /** Running totals of cost through the end of this period: the cash flow. atCompletion is actual plus remaining. */
  cumulativeCost: { budgeted: number; actual: number; atCompletion: number };
  /** Hours of labour resources. */
  hours: Split;
  cumulativeHours: { budgeted: number; actual: number; atCompletion: number };
}

export interface ResourceLoading {
  resourceId: string;
  type: ResourceType;
  /** Cost and units of this resource's assignments, by the same periods as the project rows (empty ones included). */
  periods: { start: DateString; cost: Split; units: Split }[];
  totalCost: Split;
  totalUnits: Split;
}

export interface LoadingResult {
  period: LoadingPeriod;
  basis: LoadingBasis;
  weekStart: Weekday;
  dataDate: DateString | null;
  periods: PeriodLoading[];
  /** By resource id; only resources with an assignment. */
  resources: ResourceLoading[];
  totalCost: Split;
  totalHours: Split;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const PARTS = ["budgeted", "actual", "remaining"] as const;
type Part = (typeof PARTS)[number];

/** Integer thousandths of an hour, rounded half away from zero. */
const milli = (units: number) => Math.sign(units) * Math.round(Math.abs(units) * 1000);
const fromMilli = (m: number) => (m === 0 ? 0 : m / 1000);

const floorDiv = (a: bigint, b: bigint) => {
  const q = a / b;
  return a % b !== 0n && (a < 0n) !== (b < 0n) ? q - 1n : q;
};

/** Splits an integer total over n days so the parts add up to it exactly; later days take the remainder. */
export function spreadEvenly(total: number, n: number): number[] {
  if (!Number.isSafeInteger(total)) throw new RangeError(`spread total must be a whole number: ${total}`);
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`spread needs one day or more: ${n}`);
  const t = BigInt(total), d = BigInt(n);
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(Number(floorDiv(t * BigInt(i + 1), d) - floorDiv(t * BigInt(i), d)));
  return out;
}

/** The values in integer thousandths, the unit a curve is worked in. */
const curveMilli = (values: number[]) => values.map((v) => BigInt(Math.round(v * 1000)));

/**
 * Twice n squared times the area under a curve from 0 to k/n of its span: a whole number for every k from 0 to n.
 * The curve is the line through its points at 0, 1/20, ... 1, each in thousandths.
 */
function curveArea(p: bigint[], n: number, k: number): bigint {
  const N = BigInt(n);
  const x = 20 * k; // the position k/n in twentieths, times n
  const j = Math.min(Math.floor(x / n), 19);
  const t = BigInt(x - j * n); // the part of segment j covered, times n
  let whole = 0n;
  for (let m = 0; m < j; m++) whole += p[m]! + p[m + 1]!;
  return whole * N * N + p[j]! * t * 2n * N + (p[j + 1]! - p[j]!) * t * t;
}

/**
 * Splits an integer total over the last n - from days of an n-day span by a curve of 21 points, so the parts add up
 * to it exactly: the running total through day k is floor(total x area(from..k) / area(from..n)). With no area under
 * that part of the curve the total spreads evenly.
 */
export function spreadByCurve(total: number, values: number[], n: number, from = 0): number[] {
  if (!Number.isSafeInteger(total)) throw new RangeError(`spread total must be a whole number: ${total}`);
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`spread needs one day or more: ${n}`);
  if (!Number.isInteger(from) || from < 0 || from >= n) throw new RangeError(`spread must start inside the span: ${from}`);
  if (values.length !== CURVE_POINTS) throw new RangeError(`a curve holds ${CURVE_POINTS} points`);
  const p = curveMilli(values);
  if (p.some((v) => v < 0n)) throw new RangeError("a curve point is below zero");
  const base = curveArea(p, n, from);
  const whole = curveArea(p, n, n) - base;
  if (whole <= 0n) return spreadEvenly(total, n - from);
  const t = BigInt(total);
  const out: number[] = [];
  let before = 0n;
  for (let k = from + 1; k <= n; k++) {
    const run = floorDiv(t * (curveArea(p, n, k) - base), whole);
    out.push(Number(run - before));
    before = run;
  }
  return out;
}

/**
 * The price per unit of a resource on a day: from the rate with the latest effective date on or before the day, else
 * the earliest rate; 0 when the resource holds no rate or the rate does not hold the price the rate type names.
 */
export function priceOn(r: Pick<Resource, "rates">, day: DateString, rateType: RateType = 1): Cents {
  const rates = [...r.rates].sort((a, b) => cmp(a.effectiveDate, b.effectiveDate));
  const rate = rates.filter((x) => x.effectiveDate <= day).at(-1) ?? rates[0];
  if (!rate) return 0;
  const v = rateType === 1 ? rate.centsPerUnit : rate[`centsPerUnit${rateType}`];
  return v ?? 0;
}

/**
 * Cents for each day from thousandths of an hour and the price on that day: the running total of units times price,
 * rounded half up to a cent, less the rounded total of the days before.
 */
export function priceDays(milliUnits: number[], prices: Cents[]): number[] {
  if (milliUnits.length !== prices.length) throw new RangeError("one price per day is needed");
  let run = 0n, before = 0n;
  const round = (x: bigint) => (x >= 0n ? (x + 500n) / 1000n : -((-x + 500n) / 1000n));
  return milliUnits.map((m, i) => {
    run += BigInt(m) * BigInt(prices[i]!);
    const now = round(run);
    const day = Number(now - before);
    before = now;
    return day;
  });
}

/** Days from first to last (day numbers, inclusive) the calendar works; every day when it works none of them. */
export function spreadDays(c: WorkCalendar, first: number, last: number): number[] {
  if (last < first) return [first];
  const all: number[] = [];
  for (let n = first; n <= last; n++) all.push(n);
  const work = all.filter((n) => worksOn(c, n));
  return work.length ? work : all;
}

/** The first day of the period holding day n. */
export function periodStartOf(n: number, period: LoadingPeriod, weekStart: Weekday = "mon"): number {
  if (period === "month") return dayNumber(`${dateOf(n).slice(0, 8)}01`);
  const back = (WEEKDAYS.indexOf(weekdayOfDay(n)) - WEEKDAYS.indexOf(weekStart) + 7) % 7;
  return n - back;
}

function nextPeriodStart(start: number, period: LoadingPeriod): number {
  if (period === "week") return start + 7;
  const d = dateOf(start);
  const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7));
  const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
  return dayNumber(`${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}-01`);
}

/** Inclusive day spans of an activity's actual, remaining and whole current work. */
interface Spans { actual: [number, number]; remaining: [number, number]; budgeted: [number, number] }

function spansOf(d: ActivityDates, basis: LoadingBasis, dataDay: number | null, projectDay: number): Spans {
  const start = basis === "early" ? d.earlyStart : d.lateStart;
  const finish = basis === "early" ? d.earlyFinish : d.lateFinish;
  const as = d.actualStart !== null ? dayNumber(d.actualStart) : null;
  const af = d.actualFinish !== null ? dayNumber(d.actualFinish) : null;
  let actual: [number, number];
  if (as !== null && af !== null) actual = [as, af];
  else if (as !== null) actual = [as, dataDay !== null && dataDay - 1 >= as ? dataDay - 1 : as];
  else {
    // Actuals on work not yet started land on the day before the data date, else the project start.
    const day = dataDay !== null ? Math.max(dataDay - 1, projectDay) : projectDay;
    actual = [day, day];
  }
  // Remaining amounts on complete work land on its actual finish.
  const remaining: [number, number] = start !== null && finish !== null ? [dayNumber(start), dayNumber(finish)] : [af!, af!];
  const first = as ?? remaining[0];
  const last = start !== null ? remaining[1] : af!;
  return { actual, remaining, budgeted: [first, Math.max(first, last)] };
}

/**
 * Spreads the schedule's assignment and expense amounts over its dates by week or month. The schedule must be valid
 * (validateSchedule); dates come from cpm on the same schedule.
 */
export function loading(s: Schedule, options: LoadingOptions = {}): LoadingResult {
  return load(s, options).result;
}

function load(s: Schedule, options: LoadingOptions): { result: LoadingResult; linked: Map<string, Record<Part, number>> } {
  const period = options.period ?? "week";
  const basis = options.basis ?? "early";
  const weekStart = options.weekStart ?? "mon";
  if (period !== "week" && period !== "month") throw new RangeError(`unknown period ${String(period)}`);
  if (basis !== "early" && basis !== "late") throw new RangeError(`unknown basis ${String(basis)}`);
  if (!WEEKDAYS.includes(weekStart)) throw new RangeError(`unknown weekday ${String(weekStart)}`);

  const cpmResult = cpm(s);
  const cals = workCalendars(s.calendars);
  const dates = new Map(cpmResult.activities.map((d) => [d.id, d]));
  const acts = new Map(s.activities.map((a) => [a.id, a]));
  const dataDay = s.project.dataDate !== undefined ? dayNumber(s.project.dataDate) : null;
  const projectDay = dayNumber(s.project.start);
  const resources = new Map(s.resources.map((r) => [r.id, r]));

  const spanCache = new Map<string, Spans>();
  const spans = (activityId: string) => {
    let sp = spanCache.get(activityId);
    if (!sp) {
      const d = dates.get(activityId);
      if (!d) throw new RangeError(`no activity ${activityId}`);
      sp = spansOf(d, basis, dataDay, projectDay);
      spanCache.set(activityId, sp);
    }
    return sp;
  };

  // Per period start: integer cents and thousandths of hours, per part; and per resource the same.
  type Bucket = { cost: Record<Part, number>; units: Record<Part, number> };
  const empty = (): Bucket => ({ cost: { budgeted: 0, actual: 0, remaining: 0 }, units: { budgeted: 0, actual: 0, remaining: 0 } });
  const project = new Map<number, Bucket>();
  const byResource = new Map<string, Map<number, Bucket>>();
  let firstPeriod = Infinity, lastPeriod = -Infinity;
  const bucket = (m: Map<number, Bucket>, p: number) => {
    let b = m.get(p);
    if (!b) { b = empty(); m.set(p, b); }
    return b;
  };

  /** The days a part of an activity's amounts falls on, as day numbers. */
  const daysOf = (activityId: string, part: Part) => {
    const span = spans(activityId)[part];
    const cal = cals.get(acts.get(activityId)!.calendarId);
    if (!cal) throw new RangeError(`no calendar ${acts.get(activityId)!.calendarId}`);
    return spreadDays(cal, span[0], span[1]);
  };
  const put = (days: number[], parts: number[], part: Part, kind: "cost" | "units", targets: Map<number, Bucket>[]) => {
    days.forEach((n, i) => {
      if (parts[i] === 0) return;
      const p = periodStartOf(n, period, weekStart);
      firstPeriod = Math.min(firstPeriod, p);
      lastPeriod = Math.max(lastPeriod, p);
      for (const t of targets) bucket(t, p)[kind][part] += parts[i]!;
    });
  };
  const curves = new Map((s.curves ?? []).map((c) => [c.id, c]));
  /**
   * How a part's amount spreads over its days: by the assignment's curve on a fixed duration type (budgeted over the
   * whole span, remaining over the tail of the budgeted days it covers), else evenly.
   */
  const spreaderFor = (a: Assignment | undefined, part: Part, days: number[]) => {
    const curve = a?.curveId !== undefined ? curves.get(a.curveId) : undefined;
    const act = a ? acts.get(a.activityId) : undefined;
    if (!a || !curve || !act || !fixesDuration(act.durationType) || part === "actual")
      return (amount: number) => spreadEvenly(amount, days.length);
    if (part === "remaining") {
      const whole = daysOf(a.activityId, "budgeted");
      const from = whole.length - days.length;
      if (from >= 0 && days.every((d, i) => whole[from + i] === d)) return (amount: number) => spreadByCurve(amount, curve.values, whole.length, from);
    }
    return (amount: number) => spreadByCurve(amount, curve.values, days.length);
  };
  const place = (a: Assignment | undefined, activityId: string, part: Part, kind: "cost" | "units", amount: number, targets: Map<number, Bucket>[]) => {
    if (amount === 0) return;
    const days = daysOf(activityId, part);
    put(days, spreaderFor(a, part, days)(amount), part, kind, targets);
  };

  const linked = new Map<string, Record<Part, number>>();
  const assignments = [...s.assignments].sort((x, y) => cmp(x.id, y.id));
  for (const a of assignments) {
    if (a.resourceId === undefined) {
      // Role-only: hours in the project rows, costs as held.
      if (a.roleId === undefined) throw new RangeError(`assignment ${a.id} names no resource or role`);
      for (const part of PARTS) {
        place(a, a.activityId, part, "cost", a[`${part}Cost`], [project]);
        place(a, a.activityId, part, "units", milli(a[`${part}Units`]), [project]);
      }
      continue;
    }
    const r = resources.get(a.resourceId);
    if (!r) throw new RangeError(`no resource ${a.resourceId}`);
    let rm = byResource.get(r.id);
    if (!rm) { rm = new Map(); byResource.set(r.id, rm); }
    for (const part of PARTS) {
      const u = milli(a[`${part}Units`]);
      const unitTargets = r.type === "labor" ? [project, rm] : [rm];
      if (a.costLinked === true) {
        let total = linked.get(a.id);
        if (!total) { total = { budgeted: 0, actual: 0, remaining: 0 }; linked.set(a.id, total); }
        if (u === 0) continue;
        const days = daysOf(a.activityId, part);
        const units = spreaderFor(a, part, days)(u);
        const cost = priceDays(units, days.map((n) => priceOn(r, dateOf(n), a.rateType ?? 1)));
        put(days, units, part, "units", unitTargets);
        put(days, cost, part, "cost", [project, rm]);
        total[part] = cost.reduce((t, c) => t + c, 0);
      } else {
        place(a, a.activityId, part, "cost", a[`${part}Cost`], [project, rm]);
        place(a, a.activityId, part, "units", u, unitTargets);
      }
    }
  }
  for (const e of [...s.expenses].sort((x, y) => cmp(x.id, y.id)))
    for (const part of PARTS) {
      const amount = e[`${part}Cost`];
      if (amount === 0) continue;
      const days = daysOf(e.activityId, part);
      const accrual = e.accrual ?? "uniform";
      if (accrual === "uniform") put(days, spreadEvenly(amount, days.length), part, "cost", [project]);
      else put([accrual === "start" ? days[0]! : days.at(-1)!], [amount], part, "cost", [project]);
    }

  const starts: number[] = [];
  if (firstPeriod <= lastPeriod) for (let p = firstPeriod; p <= lastPeriod; p = nextPeriodStart(p, period)) starts.push(p);

  const split = (b: Record<Part, number>, f: (n: number) => number = (n) => n): Split =>
    ({ budgeted: f(b.budgeted), actual: f(b.actual), remaining: f(b.remaining) });
  const runCost = { budgeted: 0, actual: 0, remaining: 0 };
  const runHours = { budgeted: 0, actual: 0, remaining: 0 };
  const periods = starts.map((p): PeriodLoading => {
    const b = project.get(p) ?? empty();
    for (const part of PARTS) { runCost[part] += b.cost[part]; runHours[part] += b.units[part]; }
    return {
      start: dateOf(p),
      finish: dateOf(nextPeriodStart(p, period) - 1),
      cost: split(b.cost),
      cumulativeCost: { budgeted: runCost.budgeted, actual: runCost.actual, atCompletion: runCost.actual + runCost.remaining },
      hours: split(b.units, fromMilli),
      cumulativeHours: {
        budgeted: fromMilli(runHours.budgeted), actual: fromMilli(runHours.actual),
        atCompletion: fromMilli(runHours.actual + runHours.remaining),
      },
    };
  });

  const resourceRows = [...byResource.keys()].sort(cmp).map((id): ResourceLoading => {
    const rm = byResource.get(id)!;
    const totCost = { budgeted: 0, actual: 0, remaining: 0 }, totUnits = { budgeted: 0, actual: 0, remaining: 0 };
    const rows = starts.map((p) => {
      const b = rm.get(p) ?? empty();
      for (const part of PARTS) { totCost[part] += b.cost[part]; totUnits[part] += b.units[part]; }
      return { start: dateOf(p), cost: split(b.cost), units: split(b.units, fromMilli) };
    });
    return { resourceId: id, type: resources.get(id)!.type, periods: rows, totalCost: split(totCost), totalUnits: split(totUnits, fromMilli) };
  });

  const result: LoadingResult = {
    period, basis, weekStart,
    dataDate: s.project.dataDate ?? null,
    periods,
    resources: resourceRows,
    totalCost: { ...runCost },
    totalHours: split(runHours, fromMilli),
  };
  return { result, linked };
}

/** An assignment's three costs from its units and the prices in effect over its dates. */
export interface LinkedCost {
  assignmentId: string;
  budgetedCost: Cents;
  actualCost: Cents;
  remainingCost: Cents;
}

/**
 * The costs of every assignment with costs linked to units, by assignment id: each part's units spread over its dates
 * as the loading spreads them (early or late remaining dates as the basis says), priced day by day. The schedule must
 * be valid.
 */
export function linkedCosts(s: Schedule, options: Pick<LoadingOptions, "basis"> = {}): LinkedCost[] {
  if (!s.assignments.some((a) => a.costLinked === true)) return [];
  const { linked } = load(s, { basis: options.basis ?? "early" });
  return [...linked.keys()].sort(cmp).map((id) => {
    const t = linked.get(id)!;
    return { assignmentId: id, budgetedCost: t.budgeted, actualCost: t.actual, remainingCost: t.remaining };
  });
}

/** The schedule with the costs of its linked assignments set from their units; other records unchanged. */
export function withLinkedCosts(s: Schedule, options: Pick<LoadingOptions, "basis"> = {}): Schedule {
  const costs = new Map(linkedCosts(s, options).map((c) => [c.assignmentId, c]));
  if (!costs.size) return s;
  return {
    ...s,
    assignments: s.assignments.map((a): Assignment => {
      const c = costs.get(a.id);
      return c ? { ...a, budgetedCost: c.budgetedCost, actualCost: c.actualCost, remainingCost: c.remainingCost } : a;
    }),
  };
}
