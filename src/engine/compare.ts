// Schedule compare: an update against the baseline or the previous update.
//
// compareSchedules(before, after, options) lists what changed between two schedules of the same project: activities
// added and deleted, changed names, WBS, types, calendars, durations, constraints and progress, links added, deleted
// and re-lagged; and what moved: each kept activity's start, finish and total float, the project finish, and the
// longest path and critical activities joined and left. Activities and links are matched by id (an activity whose id
// changed is one deleted and one added; a link whose type changed is one deleted and one added).
//
// Counting: variances are workdays on the activity's calendar in the later schedule (the project default calendar
// for the project finish), positive when the later date is later; a start counts from the start of its day and a
// finish from the end of its day. Both schedules must be valid (validateSchedule); compare reads cpm() and
// floatAnalysis() and changes nothing. Every list is sorted by explicit keys, so the same input gives the same output.

import type { Activity, Baseline, Constraint, Relationship, Schedule } from "./model";
import { remainingDurationOf } from "./model";
import { countWorkdaysN, dayNumber, workCalendars, type WorkCalendar } from "./calendar";
import type { ProgressStatus } from "./cpm";
import { floatAnalysis, type FloatOptions, type FloatResult } from "./float";

export type ChangeKind =
  | "added" | "deleted"
  | "name" | "wbs" | "type" | "calendar"
  | "duration" | "remaining"
  | "constraint"
  | "actualStart" | "actualFinish" | "percentComplete"
  | "linkAdded" | "linkDeleted" | "lag";

/** activity: added or deleted; attribute: name, WBS, type, calendar, constraint; logic: links; duration; progress. */
export type ChangeGroup = "activity" | "attribute" | "duration" | "logic" | "progress";

export const CHANGE_KINDS: readonly ChangeKind[] = [
  "added", "deleted", "name", "wbs", "type", "calendar", "duration", "remaining", "constraint",
  "actualStart", "actualFinish", "percentComplete", "linkAdded", "linkDeleted", "lag",
];

const GROUP: Record<ChangeKind, ChangeGroup> = {
  added: "activity", deleted: "activity",
  name: "attribute", wbs: "attribute", type: "attribute", calendar: "attribute", constraint: "attribute",
  duration: "duration", remaining: "duration",
  actualStart: "progress", actualFinish: "progress", percentComplete: "progress",
  linkAdded: "logic", linkDeleted: "logic", lag: "logic",
};

export interface CompareLink { predId: string; succId: string; type: Relationship["type"]; lag: number }

export interface Change {
  kind: ChangeKind;
  group: ChangeGroup;
  /** Stable: "added A010", "duration A010", "link added A010 FS A020", "lag A010 FS A020" and so on. */
  key: string;
  /** The activity changed; for a link, its successor. */
  activityId: string;
  /** The link as it stands in the later schedule (the earlier one for a deleted link); null for an activity change. */
  relationship: CompareLink | null;
  before: string | number | null;
  after: string | number | null;
  message: string;
}

export interface ActivityMove {
  id: string;
  statusBefore: ProgressStatus;
  statusAfter: ProgressStatus;
  /** Actual start, else early start; actual finish, else early finish. */
  startBefore: string;
  startAfter: string;
  finishBefore: string;
  finishAfter: string;
  /** Workdays on the later calendar; positive when the later schedule's date is later. */
  startVariance: number;
  finishVariance: number;
  /** Null for complete work. */
  totalFloatBefore: number | null;
  totalFloatAfter: number | null;
  /** After minus before; null when either is null. */
  floatChange: number | null;
  criticalBefore: boolean;
  criticalAfter: boolean;
  longestPathBefore: boolean;
  longestPathAfter: boolean;
}

export interface PathMove {
  /** In each schedule's own order (the longest path by early start; critical by id). */
  before: string[];
  after: string[];
  /** On it in the later schedule only (new activities included). */
  joined: string[];
  /** On it in the earlier schedule, still open in the later one and off it. */
  left: string[];
  /** On it in the earlier schedule and complete in the later one. */
  completed: string[];
  /** On it in the earlier schedule and deleted. */
  deleted: string[];
  stayed: string[];
}

export interface CompareResult {
  project: {
    dataDateBefore: string | null;
    dataDateAfter: string | null;
    finishBefore: string;
    finishAfter: string;
    /** Workdays on the later project default calendar; positive is a slip. */
    finishVariance: number;
    mustFinishByBefore: string | null;
    mustFinishByAfter: string | null;
  };
  added: string[];
  deleted: string[];
  /** Kept activities with at least one change of their own or to a link into them. */
  changed: string[];
  /** Sorted by activity id, then key. */
  changes: Change[];
  counts: Record<ChangeKind, number>;
  groups: Record<ChangeGroup, number>;
  /** Activities in both schedules, by id. */
  activities: ActivityMove[];
  longestPath: PathMove;
  critical: PathMove;
  /** The held baseline compared against (compareWithBaseline); absent when the earlier side is a whole schedule. */
  heldBaseline?: { id: string; name: string };
}

export interface CompareOptions {
  /** Passed to floatAnalysis for both schedules (critical by float limit or longest path, and so on). */
  float?: FloatOptions;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const linkKey = (r: { predId: string; succId: string; type: string }) => `${r.predId} ${r.type} ${r.succId}`;
const asLink = (r: Relationship): CompareLink => ({ predId: r.predId, succId: r.succId, type: r.type, lag: r.lag });
const constraintText = (c: Constraint | undefined) => (c ? (c.date ? `${c.type} ${c.date}` : c.type) : null);
const constraintsText = (a: Activity) => {
  const p = constraintText(a.constraint), q = constraintText(a.secondaryConstraint);
  return p === null && q === null ? null : q === null ? p : `${p ?? "none"}; secondary ${q}`;
};
const shown = (v: string | number | null) => (v === null ? "none" : typeof v === "number" ? String(v) : `"${v}"`);

/** Compares two schedules; before is the baseline or previous update, after the later schedule. */
export function compareSchedules(before: Schedule, after: Schedule, options: CompareOptions = {}): CompareResult {
  const fb = floatAnalysis(before, options.float);
  const fa = floatAnalysis(after, options.float);
  const changes = listChanges(before, after);

  const counts = Object.fromEntries(CHANGE_KINDS.map((k) => [k, 0])) as Record<ChangeKind, number>;
  const groups: Record<ChangeGroup, number> = { activity: 0, attribute: 0, duration: 0, logic: 0, progress: 0 };
  for (const c of changes) { counts[c.kind]++; groups[c.group]++; }
  const added = changes.filter((c) => c.kind === "added").map((c) => c.activityId);
  const deleted = changes.filter((c) => c.kind === "deleted").map((c) => c.activityId);
  const gone = new Set([...added, ...deleted]);
  const changed = [...new Set(changes.map((c) => c.activityId))].filter((id) => !gone.has(id)).sort(cmp);

  const cals = workCalendars(after.calendars);
  const cal = (id: string): WorkCalendar => cals.get(id)!;
  const startVar = (c: WorkCalendar, b: string, a: string) => countWorkdaysN(c, dayNumber(b), dayNumber(a));
  const finishVar = (c: WorkCalendar, b: string, a: string) => countWorkdaysN(c, dayNumber(b) + 1, dayNumber(a) + 1);

  const datesB = new Map(fb.cpm.activities.map((d) => [d.id, d]));
  const floatB = new Map(fb.activities.map((d) => [d.id, d]));
  const floatA = new Map(fa.activities.map((d) => [d.id, d]));
  const onPathB = new Set(fb.longestPath), onPathA = new Set(fa.longestPath);
  const actA = new Map(after.activities.map((a) => [a.id, a]));
  const activities: ActivityMove[] = [];
  for (const da of fa.cpm.activities) {
    const db = datesB.get(da.id);
    if (!db) continue;
    const c = cal(actA.get(da.id)!.calendarId);
    const startBefore = db.actualStart ?? db.earlyStart!, startAfter = da.actualStart ?? da.earlyStart!;
    const finishBefore = db.actualFinish ?? db.earlyFinish!, finishAfter = da.actualFinish ?? da.earlyFinish!;
    const tb = db.totalFloat, ta = da.totalFloat;
    activities.push({
      id: da.id, statusBefore: db.status, statusAfter: da.status,
      startBefore, startAfter, finishBefore, finishAfter,
      startVariance: startVar(c, startBefore, startAfter), finishVariance: finishVar(c, finishBefore, finishAfter),
      totalFloatBefore: tb, totalFloatAfter: ta, floatChange: tb === null || ta === null ? null : ta - tb,
      criticalBefore: floatB.get(da.id)!.critical, criticalAfter: floatA.get(da.id)!.critical,
      longestPathBefore: onPathB.has(da.id), longestPathAfter: onPathA.has(da.id),
    });
  }

  const finishBefore = projectFinish(fb), finishAfter = projectFinish(fa);
  return {
    project: {
      dataDateBefore: before.project.dataDate ?? null, dataDateAfter: after.project.dataDate ?? null,
      finishBefore, finishAfter,
      finishVariance: finishVar(cal(after.project.defaultCalendarId), finishBefore, finishAfter),
      mustFinishByBefore: before.project.mustFinishBy ?? null, mustFinishByAfter: after.project.mustFinishBy ?? null,
    },
    added, deleted, changed, changes, counts, groups, activities,
    longestPath: pathMove(fb.longestPath, fa.longestPath, fa),
    critical: pathMove(
      fb.activities.filter((a) => a.critical).map((a) => a.id),
      fa.activities.filter((a) => a.critical).map((a) => a.id), fa),
  };
}

/**
 * Compares a schedule against a baseline it holds. A held baseline keeps dates and durations only, so:
 * - changes list activities added since the baseline and deleted from it, original durations changed, and progress
 *   recorded since (the baseline holds none); names, WBS, types, calendars, constraints and logic are not held and
 *   never show as changed;
 * - each kept activity's start and finish before are the held dates, with variances counted as compareSchedules
 *   counts them; float, critical and longest path before are not held (null, false, empty);
 * - the finish before is the latest held finish, and the data date before the baseline's own.
 */
export function compareWithBaseline(baseline: Baseline, after: Schedule, options: CompareOptions = {}): CompareResult {
  const before = baselineAsSchedule(baseline, after);
  const r = compareSchedules(before, after, options);
  const held = new Map(baseline.activities.map((a) => [a.id, a]));
  const cals = workCalendars(after.calendars);
  const actA = new Map(after.activities.map((a) => [a.id, a]));
  const activities = r.activities.map((m): ActivityMove => {
    const h = held.get(m.id)!;
    const c = cals.get(actA.get(m.id)!.calendarId)!;
    return {
      ...m, startBefore: h.start, finishBefore: h.finish,
      startVariance: countWorkdaysN(c, dayNumber(h.start), dayNumber(m.startAfter)),
      finishVariance: countWorkdaysN(c, dayNumber(h.finish) + 1, dayNumber(m.finishAfter) + 1),
      totalFloatBefore: null, floatChange: null, criticalBefore: false, longestPathBefore: false,
    };
  });
  const finishBefore = baseline.activities.reduce((x, a) => (a.finish > x ? a.finish : x), baseline.activities[0]?.finish ?? r.project.finishAfter);
  const fa = floatAnalysis(after, options.float);
  return {
    ...r,
    project: {
      ...r.project, dataDateBefore: baseline.dataDate ?? null, finishBefore, mustFinishByBefore: null,
      finishVariance: countWorkdaysN(cals.get(after.project.defaultCalendarId)!, dayNumber(finishBefore) + 1, dayNumber(r.project.finishAfter) + 1),
    },
    activities,
    longestPath: pathMove([], fa.longestPath, fa),
    critical: pathMove([], fa.activities.filter((a) => a.critical).map((a) => a.id), fa),
    heldBaseline: { id: baseline.id, name: baseline.name },
  };
}

/**
 * The schedule a held baseline stands for, for listing changes: the later schedule's activities the baseline holds,
 * with the held durations and no progress, the later schedule's links among them, and an activity for each one
 * deleted since (named by its id, under the first WBS node, on the default calendar).
 */
export function baselineAsSchedule(baseline: Baseline, after: Schedule): Schedule {
  const now = new Map(after.activities.map((a) => [a.id, a]));
  const ids = new Set(baseline.activities.map((a) => a.id));
  const activities = baseline.activities.map((h): Activity => {
    const a = now.get(h.id);
    if (!a) {
      return {
        id: h.id, name: h.id, wbsId: after.wbs[0]?.id ?? "", calendarId: after.project.defaultCalendarId,
        type: h.duration === 0 ? "finishMilestone" : "task", durationType: "fixedDurationAndUnits",
        percentCompleteType: "duration", originalDuration: h.duration, percentComplete: 0,
      };
    }
    const { actualStart: _s, actualFinish: _f, remainingDuration: _r, ...rest } = a;
    const milestone = a.type === "startMilestone" || a.type === "finishMilestone";
    return { ...rest, originalDuration: milestone ? 0 : h.duration, percentComplete: 0 };
  });
  const project = { ...after.project };
  delete project.dataDate;
  if (baseline.dataDate !== undefined && baseline.dataDate >= project.start) project.dataDate = baseline.dataDate;
  return {
    ...after, project, activities,
    relationships: after.relationships.filter((r) => ids.has(r.predId) && ids.has(r.succId)),
    assignments: after.assignments.filter((x) => ids.has(x.activityId)),
    expenses: after.expenses.filter((x) => ids.has(x.activityId)),
    codeAssignments: after.codeAssignments.filter((x) => ids.has(x.activityId)),
    baselines: undefined, baselineChoice: undefined,
  };
}

/** cpm's project finish: the latest early finish, or the latest actual finish when everything is complete. */
const projectFinish = (f: FloatResult) => f.cpm.earlyFinish;

function pathMove(before: string[], after: string[], fa: FloatResult): PathMove {
  const b = new Set(before), a = new Set(after);
  const status = new Map(fa.activities.map((x) => [x.id, x.status]));
  const sorted = (xs: string[]) => [...xs].sort(cmp);
  return {
    before, after,
    joined: sorted(after.filter((id) => !b.has(id))),
    left: sorted(before.filter((id) => !a.has(id) && status.has(id) && status.get(id) !== "complete")),
    completed: sorted(before.filter((id) => !a.has(id) && status.get(id) === "complete")),
    deleted: sorted(before.filter((id) => !status.has(id))),
    stayed: sorted(before.filter((id) => a.has(id))),
  };
}

/** Every change from before to after, sorted by activity id, then key. */
export function listChanges(before: Schedule, after: Schedule): Change[] {
  const out: Change[] = [];
  const push = (kind: ChangeKind, key: string, activityId: string, b: string | number | null, a: string | number | null,
    message: string, relationship: CompareLink | null = null) =>
    out.push({ kind, group: GROUP[kind], key, activityId, relationship, before: b, after: a, message });

  const wbsB = new Map(before.wbs.map((w) => [w.id, w.code]));
  const wbsA = new Map(after.wbs.map((w) => [w.id, w.code]));
  const prev = new Map(before.activities.map((a) => [a.id, a]));
  const next = new Map(after.activities.map((a) => [a.id, a]));
  for (const a of after.activities) {
    const b = prev.get(a.id);
    const id = a.id;
    if (!b) { push("added", `added ${id}`, id, null, a.name, `${id} "${a.name}" is new`); continue; }
    const field = (kind: ChangeKind, word: string, x: string | number | null, y: string | number | null, what: string, unit = "") => {
      if (x !== y) push(kind, `${word} ${id}`, id, x, y, `${id} ${what} changed from ${shown(x)}${unit} to ${shown(y)}${unit}`);
    };
    field("name", "name", b.name, a.name, "name");
    // WBS is compared by code, so a WBS node renumbered on export with the same code is no change.
    field("wbs", "wbs", wbsB.get(b.wbsId) ?? b.wbsId, wbsA.get(a.wbsId) ?? a.wbsId, "WBS");
    field("type", "type", b.type, a.type, "type");
    field("calendar", "calendar", b.calendarId, a.calendarId, "calendar");
    field("duration", "duration", b.originalDuration, a.originalDuration, "original duration", " workdays");
    field("remaining", "remaining", remainingDurationOf(b), remainingDurationOf(a), "remaining duration", " workdays");
    field("constraint", "constraint", constraintsText(b), constraintsText(a), "constraints");
    field("actualStart", "actual start", b.actualStart ?? null, a.actualStart ?? null, "actual start");
    field("actualFinish", "actual finish", b.actualFinish ?? null, a.actualFinish ?? null, "actual finish");
    field("percentComplete", "percent", b.percentComplete, a.percentComplete, "percent complete");
  }
  for (const b of before.activities)
    if (!next.has(b.id)) push("deleted", `deleted ${b.id}`, b.id, b.name, null, `${b.id} "${b.name}" was deleted`);

  const lagB = new Map(before.relationships.map((r) => [linkKey(r), r.lag]));
  const keysA = new Set(after.relationships.map(linkKey));
  for (const r of after.relationships) {
    const k = linkKey(r), old = lagB.get(k);
    if (old === undefined) push("linkAdded", `link added ${k}`, r.succId, null, r.lag, `link ${k} lag ${r.lag} is new`, asLink(r));
    else if (old !== r.lag) push("lag", `lag ${k}`, r.succId, old, r.lag, `link ${k} lag changed from ${old} to ${r.lag}`, asLink(r));
  }
  for (const r of before.relationships) {
    const k = linkKey(r);
    if (!keysA.has(k)) push("linkDeleted", `link deleted ${k}`, r.succId, r.lag, null, `link ${k} was deleted`, asLink(r));
  }
  return out.sort((x, y) => cmp(x.activityId, y.activityId) || cmp(x.key, y.key));
}
