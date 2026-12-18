// The critical path method: forward and backward pass over the whole network (docs/G1.md rules 2 to 9).
//
// Every activity is placed as two points, its start and its finish (calendar.ts: point n is the start of day n). An
// activity of d workdays starts at the start of a workday of its own calendar and finishes at the end of its d-th
// workday; a milestone has one point, the start of a workday (start milestone) or the end of one (finish milestone,
// and any other activity of zero duration).
//
// A relationship takes the predecessor's finish point (FS, FF) or start point (SS, SF), moves it by the lag on the
// lag calendar, and asks the successor's start (FS, SS) or finish (FF, SF) to be at or after the result. The backward
// pass inverts the same step: the latest predecessor point whose ask still lands at or before the successor's late
// point. Because every ask only grows as the predecessor point grows, the inverse is exact.
//
// Progress (docs/G2.md rules 11 to 15): a complete activity keeps its actual dates and takes no part in the
// passes, though links from it ask from its actual dates. An activity under way schedules only its remaining duration
// from the data date, and links leaving its start ask from its actual start. Links into an activity under way from a
// predecessor that is not complete hold under retained logic and drop out of both passes under progress override.
//
// Actual dates (the third progress mode): links into an activity under way drop out of the forward pass as under
// progress override, so remaining work runs from the data date; in the backward pass a link into a started activity
// limits its unfinished predecessor from the successor's actual dates (its actual start, or its actual finish once
// complete). A predecessor whose successor started before it could finish is left with negative float.
//
// Suspend and resume: on an activity under way the days from its suspend date to the day before its resume date are
// nonwork for that activity alone, so its remaining work and its float skip them; lags keep the plain calendar.
//
// Activity types: a resource dependent activity is placed on the calendar of its driving assignment's resource;
// with several driving resources on different calendars, the one that gives the latest early finish, and with none, its
// own calendar. Level of effort and WBS summary activities take no part in the passes and drive nothing: after them, a
// level of effort spans from the earliest point its start end is linked to through to the latest point its finish end
// is linked to, and a WBS summary from the earliest start to the latest finish of the open activities in its WBS
// element and the elements under it, early dates from early dates and late from late.

import type { Activity, Constraint, ProgressMode, Relationship, RelationshipType, Schedule } from "./model";
import { RELATIONSHIP_TYPES, isDerived, remainingDurationOf } from "./model";
import {
  countWorkdaysN, dateOf, dayNumber, earliestStartForFinishN, finishFromN, movePointN, nextWorkdayN, prevWorkdayN, startFromN,
  workCalendar, workCalendars, type WorkCalendar,
} from "./calendar";

export type ProgressStatus = "notStarted" | "inProgress" | "complete";

export interface ActivityDates {
  id: string;
  status: ProgressStatus;
  actualStart: string | null;
  actualFinish: string | null;
  /** Early and late dates of the work left; null for a complete activity. */
  earlyStart: string | null;
  earlyFinish: string | null;
  lateStart: string | null;
  lateFinish: string | null;
  /** Workdays of the activity's own calendar from early finish to late finish (G1 rule 9); negative when late. */
  totalFloat: number | null;
  critical: boolean;
  /**
   * What sets the early dates: "project start", "data date", a constraint ("start on or after") or a link
   * ("A010 FS 0"). Empty for a complete activity.
   */
  drivenBy: string[];
}

/** A link into a started activity that its actual dates do not meet (the G2 rules, widened to every type). */
export interface OutOfSequence {
  activityId: string;
  predId: string;
  type: RelationshipType;
  lag: number;
}

export interface CpmResult {
  projectStart: string;
  dataDate: string | null;
  progressMode: ProgressMode;
  /** The latest early finish of any activity. */
  earlyFinish: string;
  /** The finish the backward pass starts from: the project's must-finish-by date when set, else earlyFinish. */
  lateFinish: string;
  /** Sorted by activity id. */
  activities: ActivityDates[];
  /** Sorted by activity id, predecessor id, then type. */
  outOfSequence: OutOfSequence[];
}

export type Shape = "span" | "startMilestone" | "finishMilestone";

/** One activity as the passes hold it, in point numbers (calendar.ts). Read by float.ts; not part of the result. */
export interface Node {
  a: Activity;
  /** The activity's calendar, with its suspended days taken out while it is under way. */
  cal: WorkCalendar;
  /** The activity's calendar as the schedule holds it, for lags. */
  ownCal: WorkCalendar;
  /** For a resource dependent activity, the calendars of its driving resources by assignment id; empty otherwise. */
  resourceCals: WorkCalendar[];
  /** Level of effort or WBS summary: dates from other activities, after the passes. */
  derived: boolean;
  status: ProgressStatus;
  /** The start point of an activity under way, where links leaving its start ask from. */
  actualStartPoint: number;
  shape: Shape;
  /** Workdays the passes place: the original duration, or the remaining duration once under way. */
  days: number;
  preds: Relationship[];
  succs: Relationship[];
  es: number; ef: number; // early start and finish points
  ls: number; lf: number; // late start and finish points
  drivenBy: string[];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const typeRank = (t: RelationshipType) => RELATIONSHIP_TYPES.indexOf(t);
export const linkLabel = (r: Relationship) => `${r.predId} ${r.type} ${r.lag}`;
const byLink = (x: Relationship, y: Relationship) =>
  cmp(x.predId, y.predId) || cmp(x.succId, y.succId) || typeRank(x.type) - typeRank(y.type);

export const CONSTRAINT_LABELS: Record<Constraint["type"], string> = {
  startOnOrAfter: "start on or after",
  startOnOrBefore: "start on or before",
  finishOnOrAfter: "finish on or after",
  finishOnOrBefore: "finish on or before",
  startOn: "start on",
  finishOn: "finish on",
  mandatoryStart: "mandatory start",
  mandatoryFinish: "mandatory finish",
  asLateAsPossible: "as late as possible",
};

const ALL_DAYS = workCalendar(
  [{ id: "24h", name: "24h", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], hoursPerDay: 24, exceptions: [] }],
  "24h",
);

// ---- Lags and their inverse (point numbers) ----

/** The point a lag moves p to (G1 rule 4). */
export const lagPoint = (c: WorkCalendar, p: number, lag: number) => (lag === 0 ? p : movePointN(c, p, lag));

/** The latest point p with lagPoint(c, p, lag) <= t. */
export function latestBeforeLag(c: WorkCalendar, t: number, lag: number): number {
  if (lag === 0) return t;
  if (lag > 0) return movePointN(c, t, -lag);
  return movePointN(c, t + 1, -lag) - 1;
}

// ---- Placing an activity from a bound ----

/** Earliest start point allowed by a lower bound on the start point. */
function startFromStartBound(n: Node, p: number): number {
  if (n.shape === "finishMilestone") return nextWorkdayN(n.cal, p - 1) + 1;
  return nextWorkdayN(n.cal, p);
}
/** Earliest start point allowed by a lower bound on the finish point. */
function startFromFinishBound(n: Node, p: number): number {
  if (n.shape !== "span") return startFromStartBound(n, p);
  // A calendar of listed workdays can run out going back; then its first listed day is the earliest start (volume test).
  return earliestStartForFinishN(n.cal, nextWorkdayN(n.cal, p - 1), n.days);
}
/** Latest finish point allowed by an upper bound on the start point. */
export function finishFromStartLimit(n: Node, p: number): number {
  if (n.shape === "startMilestone") return prevWorkdayN(n.cal, p);
  if (n.shape === "finishMilestone") return finishFromFinishLimit(n, p);
  return finishFromN(n.cal, prevWorkdayN(n.cal, p), n.days) + 1;
}
/** Latest finish point allowed by an upper bound on the finish point. */
export function finishFromFinishLimit(n: Node, p: number): number {
  if (n.shape === "startMilestone") return prevWorkdayN(n.cal, p);
  return prevWorkdayN(n.cal, p - 1) + 1;
}
const finishOf = (n: Node, start: number) => (n.shape === "span" ? finishFromN(n.cal, start, n.days) + 1 : start);
const startOf = (n: Node, finish: number) => (n.shape === "span" ? startFromN(n.cal, finish - 1, n.days) : finish);

/** Dates as people read them: a start point is its own day, a finish point the day it ends. */
const startDate = (n: Node, p: number) => dateOf(n.shape === "finishMilestone" ? p - 1 : p);
const finishDate = (n: Node, p: number) => dateOf(n.shape === "startMilestone" ? p : p - 1);

// ---- The passes ----

/**
 * Runs the forward and backward pass. The schedule must be valid (validateSchedule): an unknown calendar or activity,
 * a part day, or a logic loop throws.
 */
export const cpm = (s: Schedule): CpmResult => cpmNetwork(s).result;

/** The passes' working state beside the result, for the float and path analysis (float.ts). */
export interface CpmNetwork {
  result: CpmResult;
  /** By activity id, in id order. */
  nodes: ReadonlyMap<string, Node>;
  /** Relationships sorted by predecessor, successor, then type. */
  relationships: readonly Relationship[];
  lagCal: (r: Relationship) => WorkCalendar;
  inForward: (r: Relationship) => boolean;
  inBackward: (r: Relationship) => boolean;
  /**
   * The successor point a link limits its predecessor from in the backward pass (late) or for free float (early):
   * the successor's late or early start or finish, or under actual dates its actual start or finish; null when the
   * link does not limit the predecessor.
   */
  succLimit: (r: Relationship, late: boolean) => number | null;
  /** True when a mandatory constraint fixes the activity's dates, so its predecessors cannot move it. */
  fixed: (n: Node) => boolean;
  earlyFinishPoint: number;
  lateFinishPoint: number;
}

export function cpmNetwork(s: Schedule): CpmNetwork {
  const cals = workCalendars(s.calendars);
  const calOf = (id: string) => {
    const c = cals.get(id);
    if (!c) throw new RangeError(`no calendar ${id}`);
    return c;
  };
  const nodes = new Map<string, Node>();
  for (const a of [...s.activities].sort((x, y) => cmp(x.id, y.id))) {
    if (nodes.has(a.id)) throw new RangeError(`activity ${a.id} appears twice`);
    // A start milestone with an actual start has happened, so it counts as complete.
    const status: ProgressStatus = a.actualFinish !== undefined || (a.actualStart !== undefined && a.type === "startMilestone")
      ? "complete" : a.actualStart !== undefined ? "inProgress" : "notStarted";
    const days = status === "inProgress" ? remainingDurationOf(a) : a.originalDuration;
    if (!Number.isInteger(days) || days < 0) throw new RangeError(`activity ${a.id} duration must be whole workdays: ${days}`);
    const shape: Shape = a.type === "startMilestone" ? "startMilestone"
      : a.type === "finishMilestone" || days === 0 ? "finishMilestone" : "span";
    const own = calOf(a.calendarId);
    const resourceCals = a.type === "resourceDependent" ? drivingCalendars(s, a.id).map(calOf) : [];
    const first = resourceCals[0] ?? own;
    const n: Node = {
      a, cal: status === "inProgress" ? suspended(first, a) : first, ownCal: own, resourceCals, derived: isDerived(a.type),
      status, actualStartPoint: 0, shape, days, preds: [], succs: [], es: 0, ef: 0, ls: 0, lf: 0, drivenBy: [],
    };
    if (a.actualStart !== undefined) n.actualStartPoint = dayNumber(a.actualStart);
    if (status === "complete") {
      // Points of the actual dates: a milestone has one, at the start of its day (start milestone) or the end.
      const start = dayNumber(a.actualStart!);
      const finish = dayNumber(a.actualFinish ?? a.actualStart!) + 1;
      n.es = shape === "finishMilestone" ? finish : start;
      n.ef = shape === "startMilestone" ? start : finish;
      n.ls = n.es;
      n.lf = n.ef;
    }
    nodes.set(a.id, n);
  }
  const node = (id: string) => {
    const n = nodes.get(id);
    if (!n) throw new RangeError(`no activity ${id}`);
    return n;
  };
  const relationships = [...s.relationships].sort(byLink);
  for (const r of relationships) {
    if (r.predId === r.succId) throw new RangeError(`activity ${r.predId} is linked to itself`);
    node(r.predId).succs.push(r);
    node(r.succId).preds.push(r);
  }

  const lagCal = (r: Relationship): WorkCalendar => {
    switch (s.project.lagCalendar) {
      case "predecessor": return node(r.predId).ownCal;
      case "twentyFourHour": return ALL_DAYS;
      case "projectDefault": return calOf(s.project.defaultCalendarId);
      default: return node(r.succId).ownCal;
    }
  };
  const fromPoint = (r: Relationship, p: Node) =>
    r.type[0] === "F" ? p.ef : p.status === "inProgress" ? p.actualStartPoint : p.es;

  const mode = s.project.progressMode;
  // Rule 14: links into a complete activity, from a complete one into one under way, and (progress override) any
  // link into one under way drop out. Rule 15: links from a complete activity or from the start of one under way do
  // not limit late dates.
  const inForward = (r: Relationship) => {
    const p = node(r.predId), q = node(r.succId);
    if (p.derived || q.derived || q.status === "complete") return false;
    if (q.status === "inProgress") return p.status !== "complete" && mode === "retainedLogic";
    return true;
  };
  const succLimit = (r: Relationship, late: boolean): number | null => {
    const p = node(r.predId), q = node(r.succId);
    if (p.derived || q.derived) return null;
    if (p.status === "complete" || (p.status === "inProgress" && r.type[0] === "S")) return null;
    if (inForward(r)) return r.type[1] === "S" ? (late ? q.ls : q.es) : (late ? q.lf : q.ef);
    if (mode !== "actualDates" || q.status === "notStarted") return null;
    if (r.type[1] === "S") return q.actualStartPoint;
    return q.status === "complete" || !late ? q.ef : q.lf;
  };
  const inBackward = (r: Relationship) => succLimit(r, true) !== null;

  const order = topologicalOrder(nodes);
  const network = order.filter((n) => !n.derived);
  const open = network.filter((n) => n.status !== "complete");
  const projectStart = dayNumber(s.project.start);
  // Rule 11: with a data date, no remaining work starts before it; it takes the place of the project start bound.
  const startBound = s.project.dataDate !== undefined
    ? { label: "data date", point: dayNumber(s.project.dataDate) }
    : { label: "project start", point: projectStart };

  // Forward pass (rule 6).
  const placeEarly = (n: Node) => {
    const constraints = constraintsOf(n);
    const mandatory = constraints.find((c) => c.type === "mandatoryStart" || c.type === "mandatoryFinish");
    const cands: { label: string; start: number }[] = [];
    if (mandatory) {
      const d = dayNumber(mandatory.date!);
      const start = mandatory.type === "mandatoryStart" ? startFromStartBound(n, d) : startFromFinishBound(n, d + 1);
      cands.push({ label: CONSTRAINT_LABELS[mandatory.type], start });
    } else {
      cands.push({ label: startBound.label, start: startFromStartBound(n, startBound.point) });
      for (const c of constraints) {
        if (c.type === "startOnOrAfter" || c.type === "startOn")
          cands.push({ label: CONSTRAINT_LABELS[c.type], start: startFromStartBound(n, dayNumber(c.date!)) });
        if (c.type === "finishOnOrAfter" || c.type === "finishOn")
          cands.push({ label: CONSTRAINT_LABELS[c.type], start: startFromFinishBound(n, dayNumber(c.date!) + 1) });
      }
      for (const r of n.preds) {
        if (!inForward(r)) continue;
        const q = lagPoint(lagCal(r), fromPoint(r, node(r.predId)), r.lag);
        cands.push({ label: linkLabel(r), start: r.type[1] === "S" ? startFromStartBound(n, q) : startFromFinishBound(n, q) });
      }
    }
    n.es = Math.max(...cands.map((c) => c.start));
    n.ef = finishOf(n, n.es);
    n.drivenBy = cands.filter((c) => c.start === n.es).map((c) => c.label);
  };
  for (const n of open) {
    if (n.resourceCals.length < 2) { placeEarly(n); continue; }
    // Several driving calendars: the one giving the latest early finish places the activity; ties to the first.
    let best: { cal: WorkCalendar; es: number; ef: number; drivenBy: string[] } | undefined;
    for (const c of n.resourceCals) {
      n.cal = n.status === "inProgress" ? suspended(c, n.a) : c;
      placeEarly(n);
      if (!best || n.ef > best.ef) best = { cal: n.cal, es: n.es, ef: n.ef, drivenBy: n.drivenBy };
    }
    Object.assign(n, best!);
  }

  // With everything complete the project finish is the last actual finish; with no activities, the project start.
  const earlyFinishPoint = Math.max(...(open.length ? open : network).map((n) => n.ef), open.length ? -Infinity : projectStart);
  const lateFinishPoint = s.project.mustFinishBy !== undefined ? dayNumber(s.project.mustFinishBy) + 1 : earlyFinishPoint;

  // Backward pass (rule 8). Start constraints that only bound the forward pass play no part here.
  for (const n of [...open].reverse()) {
    const constraints = constraintsOf(n);
    const mandatory = constraints.find((c) => c.type === "mandatoryStart" || c.type === "mandatoryFinish");
    if (mandatory) {
      n.lf = n.ef;
    } else {
      const lims: number[] = [finishFromFinishLimit(n, lateFinishPoint)];
      for (const c of constraints) {
        if (c.type === "startOnOrBefore" || c.type === "startOn") lims.push(finishFromStartLimit(n, dayNumber(c.date!)));
        if (c.type === "finishOnOrBefore" || c.type === "finishOn") lims.push(finishFromFinishLimit(n, dayNumber(c.date!) + 1));
      }
      for (const r of n.succs) {
        const t = succLimit(r, true);
        if (t === null) continue;
        const p = latestBeforeLag(lagCal(r), t, r.lag);
        lims.push(r.type[0] === "F" ? finishFromFinishLimit(n, p) : finishFromStartLimit(n, p));
      }
      n.lf = Math.min(...lims);
    }
    n.ls = startOf(n, n.lf);
  }

  // As late as possible: early dates move to the latest that leaves every successor's early date and the project
  // early finish where they are. Done from the end of the network back, so a chain of such activities moves together.
  for (const n of [...open].reverse()) {
    if (!constraintsOf(n).some((c) => c.type === "asLateAsPossible")) continue;
    const lims: number[] = [finishFromFinishLimit(n, earlyFinishPoint)];
    for (const r of n.succs) {
      const t = succLimit(r, false);
      if (t === null) continue;
      const p = latestBeforeLag(lagCal(r), t, r.lag);
      lims.push(r.type[0] === "F" ? finishFromFinishLimit(n, p) : finishFromStartLimit(n, p));
    }
    const ef = Math.min(...lims);
    if (ef > n.ef) {
      n.ef = ef;
      n.es = startOf(n, ef);
      n.drivenBy = [CONSTRAINT_LABELS.asLateAsPossible];
    }
  }

  // Level of effort, then WBS summary (which may hold a level of effort), each in id order.
  const derivedOpen = [...nodes.values()].filter((n) => n.derived && n.status !== "complete");
  const fallback = (n: Node) => {
    n.es = startFromStartBound(n, startBound.point);
    n.ef = finishOf(n, n.es);
    n.lf = Math.max(n.ef, finishFromFinishLimit(n, lateFinishPoint));
    n.ls = startOf(n, n.lf);
    n.drivenBy = [startBound.label];
  };
  for (const n of derivedOpen.filter((x) => x.a.type === "levelOfEffort")) {
    const early = loeEnds(n, node, lagCal, false), late = loeEnds(n, node, lagCal, true);
    if (early.start === undefined && early.finish === undefined) { fallback(n); continue; }
    // A missing start end starts from the start bound; a missing finish end runs the original duration on from the start.
    // Once under way, the work left runs from the data date.
    const bound = startFromStartBound(n, startBound.point);
    const lowest = n.status === "inProgress" ? bound : -Infinity;
    const from = (x: EndPoints) => Math.max(x.start ?? bound, lowest);
    const to = (x: EndPoints, start: number) => x.finish ?? finishOf(n, nextWorkdayN(n.cal, start));
    const es = from(early), ls = from(late);
    span(n, es, to(early, es), ls, to(late, ls));
    n.drivenBy = early.start === undefined ? [startBound.label] : early.start < lowest ? ["data date"] : early.startBy;
  }
  const wbsUnder = wbsDescendants(s);
  for (const n of derivedOpen.filter((x) => x.a.type === "wbsSummary")) {
    const under = wbsUnder.get(n.a.wbsId) ?? new Set([n.a.wbsId]);
    const members = [...nodes.values()].filter((m) => m.a.type !== "wbsSummary" && m.status !== "complete" && under.has(m.a.wbsId));
    if (!members.length) { fallback(n); continue; }
    const es = Math.min(...members.map((m) => m.es));
    span(n, es, Math.max(...members.map((m) => m.ef)), Math.min(...members.map((m) => m.ls)), Math.max(...members.map((m) => m.lf)));
    n.drivenBy = members.filter((m) => m.es === es).map((m) => m.a.id);
  }

  const activities = [...nodes.values()].map((n): ActivityDates => {
    const actualStart = n.a.actualStart ?? null;
    if (n.status === "complete") {
      return {
        id: n.a.id, status: n.status, actualStart, actualFinish: n.a.actualFinish ?? actualStart,
        earlyStart: null, earlyFinish: null, lateStart: null, lateFinish: null, totalFloat: null, critical: false, drivenBy: [],
      };
    }
    const totalFloat = countWorkdaysN(n.cal, n.ef, n.lf);
    return {
      id: n.a.id,
      status: n.status,
      actualStart,
      actualFinish: null,
      earlyStart: startDate(n, n.es),
      earlyFinish: finishDate(n, n.ef),
      lateStart: startDate(n, n.ls),
      lateFinish: finishDate(n, n.lf),
      totalFloat: totalFloat === 0 ? 0 : totalFloat,
      critical: totalFloat <= 0,
      drivenBy: n.drivenBy,
    };
  });

  // Out of sequence: a started activity whose actual dates come before what a link asks of them, or whose
  // predecessor has not reached the end the link waits on.
  const outOfSequence: OutOfSequence[] = [];
  for (const r of [...s.relationships].sort((x, y) => cmp(x.succId, y.succId) || byLink(x, y))) {
    const p = node(r.predId), q = node(r.succId);
    if (q.status === "notStarted" || p.derived || q.derived) continue;
    const succPoint = r.type[1] === "S" ? q.actualStartPoint : q.status === "complete" ? q.ef : undefined;
    if (succPoint === undefined) continue;
    const predPoint = r.type[0] === "F"
      ? (p.status === "complete" ? p.ef : undefined)
      : (p.status === "notStarted" ? undefined : p.status === "complete" ? p.es : p.actualStartPoint);
    if (predPoint === undefined || succPoint < lagPoint(lagCal(r), predPoint, r.lag))
      outOfSequence.push({ activityId: r.succId, predId: r.predId, type: r.type, lag: r.lag });
  }

  const result: CpmResult = {
    projectStart: s.project.start,
    dataDate: s.project.dataDate ?? null,
    progressMode: mode,
    earlyFinish: dateOf(earlyFinishPoint - 1),
    lateFinish: dateOf(lateFinishPoint - 1),
    activities,
    outOfSequence,
  };
  const fixed = (n: Node) =>
    n.status !== "complete" && constraintsOf(n).some((c) => c.type === "mandatoryStart" || c.type === "mandatoryFinish");
  return { result, nodes, relationships, lagCal, inForward, inBackward, succLimit, fixed, earlyFinishPoint, lateFinishPoint };
}

/**
 * The calendar ids of the resources on an activity's driving assignments that have a calendar, by assignment id, each
 * once. An assignment drives unless it says it does not.
 */
export function drivingCalendars(s: Schedule, activityId: string): string[] {
  const resources = new Map(s.resources.map((r) => [r.id, r]));
  const out: string[] = [];
  for (const x of [...s.assignments].filter((x) => x.activityId === activityId).sort((a, b) => cmp(a.id, b.id))) {
    const c = x.driving === false || x.resourceId === undefined ? undefined : resources.get(x.resourceId)?.calendarId;
    if (c !== undefined && !out.includes(c)) out.push(c);
  }
  return out;
}

/** WBS id to itself and every element under it. */
function wbsDescendants(s: Schedule): Map<string, Set<string>> {
  const parent = new Map(s.wbs.map((w) => [w.id, w.parentId]));
  const out = new Map<string, Set<string>>(s.wbs.map((w) => [w.id, new Set<string>()]));
  for (const w of s.wbs) {
    // Walk up from each element, marking it under each ancestor; the step limit guards a malformed tree.
    for (let at: string | undefined = w.id, steps = 0; at !== undefined && steps <= s.wbs.length; at = parent.get(at), steps++)
      out.get(at)?.add(w.id);
  }
  return out;
}

interface EndPoints {
  /** Undefined when no link reaches that end. */
  start?: number;
  finish?: number;
  startBy: string[];
}

/**
 * The points a level of effort's links ask of its two ends, from the linked activities' early points or from their
 * late points. A link into it asks what it would ask of any successor; a link out of it gives the latest point of its
 * end that the link allows against the successor's point (its actual start once started). The start end takes the
 * earliest point, the finish end the latest. Links to another level of effort or a WBS summary do not count.
 */
function loeEnds(n: Node, node: (id: string) => Node, lagCal: (r: Relationship) => WorkCalendar, late: boolean): EndPoints {
  const starts: { at: number; label: string }[] = [], finishes: number[] = [];
  for (const r of n.preds) {
    const p = node(r.predId);
    if (p.derived) continue;
    const from = r.type[0] === "F" ? (late ? p.lf : p.ef)
      : p.status === "inProgress" ? p.actualStartPoint : late ? p.ls : p.es;
    const at = lagPoint(lagCal(r), from, r.lag);
    if (r.type[1] === "S") starts.push({ at, label: linkLabel(r) }); else finishes.push(at);
  }
  for (const r of n.succs) {
    const q = node(r.succId);
    if (q.derived) continue;
    const to = r.type[1] === "S" ? (q.status !== "notStarted" ? q.actualStartPoint : late ? q.ls : q.es) : (late ? q.lf : q.ef);
    const at = latestBeforeLag(lagCal(r), to, r.lag);
    if (r.type[0] === "S") starts.push({ at, label: `${r.type} ${r.lag} to ${r.succId}` }); else finishes.push(at);
  }
  const start = starts.length ? Math.min(...starts.map((x) => x.at)) : undefined;
  const finish = finishes.length ? Math.max(...finishes) : undefined;
  return { start, finish, startBy: starts.filter((x) => x.at === start).map((x) => x.label) };
}

/**
 * Sets a level of effort's or WBS summary's dates from the points it spans, on its own calendar: a start moves on to
 * the start of a workday, a finish back to the end of one. A span holding no workday reads as a milestone at its
 * start point.
 */
function span(n: Node, es: number, ef: number, ls: number, lf: number) {
  const startAt = (p: number) => nextWorkdayN(n.cal, p);
  const finishAt = (p: number) => prevWorkdayN(n.cal, p - 1) + 1;
  n.es = startAt(es); n.ef = finishAt(ef);
  n.shape = n.ef > n.es ? "span" : "startMilestone";
  if (n.shape === "startMilestone") n.ef = n.es;
  n.days = n.shape === "span" ? countWorkdaysN(n.cal, n.es, n.ef) : 0;
  n.ls = startAt(ls); n.lf = finishAt(lf);
  if (n.shape === "startMilestone") n.lf = n.ls;
  else if (n.lf <= n.ls) n.ls = startOf(n, n.lf);
}

/** The calendar with the days from the suspend date to the day before the resume date made nonwork; unchanged without both. */
function suspended(c: WorkCalendar, a: Activity): WorkCalendar {
  if (a.suspendDate === undefined || a.resumeDate === undefined) return c;
  const from = dayNumber(a.suspendDate), to = dayNumber(a.resumeDate);
  if (to <= from) return c;
  const exceptions = new Map(c.exceptions);
  for (let d = from; d < to; d++) exceptions.set(d, false);
  return {
    ...c, id: `${c.id} suspended ${a.id}`, exceptions,
    extraWorkdays: c.extraWorkdays.filter((d) => d < from || d >= to),
  };
}

const START_CONSTRAINTS: Constraint["type"][] = ["startOnOrAfter", "startOnOrBefore", "startOn", "mandatoryStart", "asLateAsPossible"];

/** Primary then secondary constraint; once an activity is under way its start is history, so start constraints go. */
const constraintsOf = (n: Node): Constraint[] =>
  [n.a.constraint, n.a.secondaryConstraint].filter((c): c is Constraint =>
    c !== undefined && !(n.status === "inProgress" && START_CONSTRAINTS.includes(c.type)));

/** Activities in an order where every predecessor comes first; ties go to the smaller id. Throws on a logic loop. */
function topologicalOrder(nodes: Map<string, Node>): Node[] {
  const waiting = new Map<string, number>();
  for (const [id, n] of nodes) waiting.set(id, n.preds.length);
  const ready = [...nodes.keys()].filter((id) => waiting.get(id) === 0).sort(cmp);
  const out: Node[] = [];
  while (ready.length) {
    const id = ready.shift()!;
    const n = nodes.get(id)!;
    out.push(n);
    let added = false;
    for (const r of n.succs) {
      const left = waiting.get(r.succId)! - 1;
      waiting.set(r.succId, left);
      if (left === 0) { ready.push(r.succId); added = true; }
    }
    if (added) ready.sort(cmp);
  }
  if (out.length !== nodes.size) {
    const stuck = [...nodes.keys()].filter((id) => waiting.get(id)! > 0).sort(cmp);
    throw new RangeError(`logic loop through ${stuck.join(", ")}`);
  }
  return out;
}
