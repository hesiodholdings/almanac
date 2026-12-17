// The schedule log: one report per calculation of what the passes were told and what they found, and the
// deadline and soft constraint reviews it carries.
//
// scheduleLog is pure: the same schedule gives the same log, every list sorted by explicit keys. A schedule with a
// logic loop is not calculated; its log lists the loops and the settings and leaves the results empty.
//
// - Settings: the options the passes read from the project.
// - Statistics: activities by status and the links the passes count.
// - Errors: logic loops, each once, in link order from its smallest id (model.ts findLoops).
// - Warnings: open ends (network activities with no predecessor or no successor among the links the passes count),
//   out of sequence links, and actual dates after the data date.
// - Constraints: every constraint, hard or soft, with whether the early dates keep it and whether it sets them.
// - Deadlines: every deadline, with the finish it is compared with and whether that finish falls after it.

import type { Activity, Constraint, ConstraintType, DateString, ProgressMode, Schedule } from "./model";
import { findLoops, isDerived } from "./model";
import { CONSTRAINT_LABELS, cpm, type ActivityDates, type CpmResult, type OutOfSequence } from "./cpm";

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Mandatory constraints hold an activity against its logic; the six date constraints only bound it. */
export const HARD_CONSTRAINTS: readonly ConstraintType[] = ["mandatoryStart", "mandatoryFinish"];
export const SOFT_CONSTRAINTS: readonly ConstraintType[] = [
  "startOn", "startOnOrBefore", "startOnOrAfter", "finishOn", "finishOnOrBefore", "finishOnOrAfter",
];
export type ConstraintKind = "hard" | "soft" | "asLateAsPossible";
export const constraintKind = (t: ConstraintType): ConstraintKind =>
  HARD_CONSTRAINTS.includes(t) ? "hard" : t === "asLateAsPossible" ? "asLateAsPossible" : "soft";

export interface ConstraintEntry {
  activityId: string;
  /** The activity's first or second constraint. */
  slot: "primary" | "secondary";
  type: ConstraintType;
  /** "start on or after" and so on. */
  label: string;
  date: DateString | null;
  kind: ConstraintKind;
  /** The early date the constraint bounds (early start for the start forms, early finish for the finish forms); null when complete. */
  early: DateString | null;
  /** False when the early date falls on the wrong side of the date; null when complete, as late as possible, or not calculated. */
  kept: boolean | null;
  /** True when the constraint sets the activity's early dates. */
  drives: boolean;
}

export interface DeadlineEntry {
  activityId: string;
  deadline: DateString;
  /** The early finish, or the actual finish once complete; null when not calculated. */
  finish: DateString | null;
  complete: boolean;
  /** True when the finish falls after the deadline. */
  missed: boolean;
  /** Calendar days from the deadline to the finish, positive when late; null when not calculated. */
  calendarDays: number | null;
}

export interface ActualAfterDataDate {
  activityId: string;
  field: "actualStart" | "actualFinish";
  date: DateString;
}

export interface ScheduleLog {
  /** False when a logic loop stops the passes. */
  calculated: boolean;
  settings: {
    projectStart: DateString;
    dataDate: DateString | null;
    mustFinishBy: DateString | null;
    progressMode: ProgressMode;
    lagCalendar: Schedule["project"]["lagCalendar"];
    defaultCalendarId: string;
    /** Total float at or under this many workdays is critical. */
    criticalFloat: number;
  };
  statistics: {
    activities: number;
    notStarted: number;
    inProgress: number;
    complete: number;
    /** Level of effort and WBS summary activities, which take their dates after the passes. */
    derived: number;
    relationships: number;
    /** Links the passes count: both ends exist and neither is a level of effort or WBS summary. */
    networkRelationships: number;
    critical: number;
  };
  /** Each loop as activity ids in link order, from its smallest id. */
  loops: string[][];
  /** Network activities with no predecessor, sorted by id. */
  noPredecessors: string[];
  /** Network activities with no successor, sorted by id. */
  noSuccessors: string[];
  outOfSequence: OutOfSequence[];
  actualsAfterDataDate: ActualAfterDataDate[];
  constraints: ConstraintEntry[];
  deadlines: DeadlineEntry[];
  results: { earlyFinish: DateString; lateFinish: DateString } | null;
}

const dayNo = (d: DateString) => Math.round(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000);

/** Whether an early date keeps a constraint's date: on or after, on or before, or on it. */
function keeps(type: ConstraintType, early: DateString, date: DateString): boolean {
  if (type === "startOnOrAfter" || type === "finishOnOrAfter") return early >= date;
  if (type === "startOnOrBefore" || type === "finishOnOrBefore") return early <= date;
  return early === date;
}

function constraintEntries(acts: Activity[], dates: Map<string, ActivityDates> | null): ConstraintEntry[] {
  const out: ConstraintEntry[] = [];
  for (const a of acts) {
    for (const [slot, c] of [["primary", a.constraint], ["secondary", a.secondaryConstraint]] as [ConstraintEntry["slot"], Constraint | undefined][]) {
      if (!c) continue;
      const d = dates?.get(a.id);
      const open = d !== undefined && d.status !== "complete";
      const early = open ? (c.type.startsWith("start") || c.type === "mandatoryStart" ? d.earlyStart : d.earlyFinish) : null;
      const label = CONSTRAINT_LABELS[c.type];
      out.push({
        activityId: a.id, slot, type: c.type, label, date: c.date ?? null, kind: constraintKind(c.type), early,
        kept: early !== null && c.date !== undefined ? keeps(c.type, early, c.date) : null,
        drives: open && d.drivenBy.includes(label),
      });
    }
  }
  return out;
}

/** Every deadline in the schedule with its finish and whether it is missed; finishes come from the passes. */
export function deadlineEntries(s: Schedule, result: CpmResult | null): DeadlineEntry[] {
  const dates = result ? new Map(result.activities.map((d) => [d.id, d])) : null;
  return [...s.activities].sort((x, y) => cmp(x.id, y.id)).filter((a) => a.deadline !== undefined).map((a) => {
    const d = dates?.get(a.id);
    const complete = d?.status === "complete";
    const finish = d ? (complete ? d.actualFinish : d.earlyFinish) : null;
    return {
      activityId: a.id, deadline: a.deadline!, finish, complete, missed: finish !== null && finish > a.deadline!,
      calendarDays: finish === null ? null : dayNo(finish) - dayNo(a.deadline!),
    };
  });
}

/** Every soft constraint, primary then secondary, by activity id; with a result, each says whether it holds. */
export function softConstraints(s: Schedule, result: CpmResult | null = null): ConstraintEntry[] {
  const acts = [...s.activities].sort((x, y) => cmp(x.id, y.id));
  const dates = result ? new Map(result.activities.map((d) => [d.id, d])) : null;
  return constraintEntries(acts, dates).filter((c) => c.kind === "soft");
}

/** The log of one calculation of a schedule. The schedule must otherwise be valid (validateSchedule). */
export function scheduleLog(s: Schedule): ScheduleLog {
  const acts = [...s.activities].sort((x, y) => cmp(x.id, y.id));
  const byId = new Map(acts.map((a) => [a.id, a]));
  const network = (id: string) => { const a = byId.get(id); return a !== undefined && !isDerived(a.type); };
  const links = s.relationships.filter((r) => network(r.predId) && network(r.succId) && r.predId !== r.succId);
  const succs = new Map<string, string[]>();
  for (const r of s.relationships)
    if (byId.has(r.predId) && byId.has(r.succId)) succs.set(r.predId, [...(succs.get(r.predId) ?? []), r.succId]);
  const loops = findLoops(succs);
  const result = loops.length ? null : cpm(s);
  const dates = result ? new Map(result.activities.map((d) => [d.id, d])) : null;

  const hasPred = new Set(links.map((r) => r.succId)), hasSucc = new Set(links.map((r) => r.predId));
  const net = acts.filter((a) => !isDerived(a.type));
  const status = (a: Activity) => dates?.get(a.id)?.status
    ?? (a.actualFinish !== undefined || (a.actualStart !== undefined && a.type === "startMilestone") ? "complete"
      : a.actualStart !== undefined ? "inProgress" : "notStarted");

  const dd = s.project.dataDate;
  const late: ActualAfterDataDate[] = [];
  if (dd !== undefined)
    for (const a of acts) {
      // The data date is the start of its day: an actual start that day is on it, an actual finish that day after it.
      if (a.actualStart !== undefined && a.actualStart > dd) late.push({ activityId: a.id, field: "actualStart", date: a.actualStart });
      if (a.actualFinish !== undefined && a.actualFinish >= dd) late.push({ activityId: a.id, field: "actualFinish", date: a.actualFinish });
    }

  const pr = s.project;
  return {
    calculated: result !== null,
    settings: {
      projectStart: pr.start, dataDate: pr.dataDate ?? null, mustFinishBy: pr.mustFinishBy ?? null,
      progressMode: pr.progressMode, lagCalendar: pr.lagCalendar, defaultCalendarId: pr.defaultCalendarId, criticalFloat: 0,
    },
    statistics: {
      activities: acts.length,
      notStarted: acts.filter((a) => status(a) === "notStarted").length,
      inProgress: acts.filter((a) => status(a) === "inProgress").length,
      complete: acts.filter((a) => status(a) === "complete").length,
      derived: acts.length - net.length,
      relationships: s.relationships.length,
      networkRelationships: links.length,
      critical: result ? result.activities.filter((d) => d.critical).length : 0,
    },
    loops,
    noPredecessors: net.filter((a) => !hasPred.has(a.id)).map((a) => a.id),
    noSuccessors: net.filter((a) => !hasSucc.has(a.id)).map((a) => a.id),
    outOfSequence: result ? result.outOfSequence : [],
    actualsAfterDataDate: late,
    constraints: constraintEntries(acts, dates),
    deadlines: deadlineEntries(s, result),
    results: result ? { earlyFinish: result.earlyFinish, lateFinish: result.lateFinish } : null,
  };
}
