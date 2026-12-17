// Plain-data summaries over a schedule: what it holds, its health against the DCMA 14-point assessment and the
// general specification checks, its critical path, and what changed between two versions. Each one is a pure
// function of its input and returns JSON-ready data. The MCP server returns these as they are.

import type { Schedule } from "./engine/model";
import { validateSchedule } from "./engine/model";
import { cpm } from "./engine/cpm";
import { floatAnalysis, type FloatOptions } from "./engine/float";
import { compareSchedules, type ChangeKind } from "./engine/compare";
import { checkSchedule, type CheckInput, type CheckStatus } from "./engine/checks";

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface ScheduleSummary {
  project: {
    id: string; name: string; start: string; dataDate: string | null; mustFinishBy: string | null;
    defaultCalendarId: string; finish: string | null;
  };
  counts: {
    activities: number; milestones: number; wbsNodes: number; relationships: number; calendars: number;
    resources: number; assignments: number; baselines: number;
  };
  activityTypes: Record<string, number>;
  relationshipTypes: Record<string, number>;
  progress: { notStarted: number; inProgress: number; complete: number };
  calendars: { id: string; name: string; scope: string; workweek: string[]; hoursPerDay: number; exceptions: number; baseCalendarId: string | null }[];
  wbs: { id: string; code: string; name: string; parentId: string | null; activities: number }[];
  /** Up to `limit` activities, by id. */
  activities: {
    id: string; name: string; wbsId: string; type: string; calendarId: string; originalDuration: number;
    remainingDuration: number | null; percentComplete: number; actualStart: string | null; actualFinish: string | null;
    earlyStart: string | null; earlyFinish: string | null; totalFloat: number | null; critical: boolean;
    constraint: string | null;
  }[];
  /** Up to `limit` relationships, by successor then predecessor. */
  relationships: { predId: string; succId: string; type: string; lag: number }[];
  truncated: { activities: boolean; relationships: boolean };
  /** Problems that stop the schedule from being calculated; when any, dates and float are null. */
  validation: { code: string; path: string; message: string }[];
}

const tally = (xs: string[]) => {
  const out: Record<string, number> = {};
  for (const x of xs.sort(cmp)) out[x] = (out[x] ?? 0) + 1;
  return out;
};

/** What a schedule holds, with calculated early dates and total float when it is valid. */
export function summarizeSchedule(s: Schedule, options: { limit?: number } = {}): ScheduleSummary {
  const limit = options.limit ?? 500;
  const validation = validateSchedule(s);
  const result = validation.length === 0 ? cpm(s) : null;
  const dates = new Map(result?.activities.map((d) => [d.id, d]) ?? []);
  const acts = [...s.activities].sort((a, b) => cmp(a.id, b.id));
  const rels = [...s.relationships].sort((a, b) => cmp(a.succId, b.succId) || cmp(a.predId, b.predId));
  const perWbs = tally(acts.map((a) => a.wbsId));
  const progress = { notStarted: 0, inProgress: 0, complete: 0 };
  for (const a of acts) {
    const st = dates.get(a.id)?.status
      ?? (a.actualFinish ? "complete" : a.actualStart ? "inProgress" : "notStarted");
    progress[st] += 1;
  }
  return {
    project: {
      id: s.project.id, name: s.project.name, start: s.project.start, dataDate: s.project.dataDate ?? null,
      mustFinishBy: s.project.mustFinishBy ?? null, defaultCalendarId: s.project.defaultCalendarId,
      finish: result?.earlyFinish ?? null,
    },
    counts: {
      activities: acts.length, milestones: acts.filter((a) => a.type.endsWith("Milestone")).length,
      wbsNodes: s.wbs.length, relationships: rels.length, calendars: s.calendars.length,
      resources: s.resources.length, assignments: s.assignments.length, baselines: s.baselines?.length ?? 0,
    },
    activityTypes: tally(acts.map((a) => a.type)),
    relationshipTypes: tally(rels.map((r) => r.type)),
    progress,
    calendars: [...s.calendars].sort((a, b) => cmp(a.id, b.id)).map((c) => ({
      id: c.id, name: c.name, scope: c.scope, workweek: [...c.workweek], hoursPerDay: c.hoursPerDay,
      exceptions: c.exceptions.length, baseCalendarId: c.baseCalendarId ?? null,
    })),
    wbs: [...s.wbs].sort((a, b) => cmp(a.parentId ?? "", b.parentId ?? "") || a.seq - b.seq || cmp(a.id, b.id)).map((w) => ({
      id: w.id, code: w.code, name: w.name, parentId: w.parentId ?? null, activities: perWbs[w.id] ?? 0,
    })),
    activities: acts.slice(0, limit).map((a) => {
      const d = dates.get(a.id);
      return {
        id: a.id, name: a.name, wbsId: a.wbsId, type: a.type, calendarId: a.calendarId, originalDuration: a.originalDuration,
        remainingDuration: a.remainingDuration ?? null, percentComplete: a.percentComplete,
        actualStart: a.actualStart ?? null, actualFinish: a.actualFinish ?? null,
        earlyStart: d?.earlyStart ?? null, earlyFinish: d?.earlyFinish ?? null, totalFloat: d?.totalFloat ?? null,
        critical: d?.critical ?? false,
        constraint: a.constraint ? (a.constraint.date ? `${a.constraint.type} ${a.constraint.date}` : a.constraint.type) : null,
      };
    }),
    relationships: rels.slice(0, limit).map((r) => ({ predId: r.predId, succId: r.succId, type: r.type, lag: r.lag })),
    truncated: { activities: acts.length > limit, relationships: rels.length > limit },
    validation,
  };
}

export interface HealthReport {
  kind: "baseline" | "update";
  /** DCMA 14-point results, DC-01 to DC-14. */
  dcma: { id: string; title: string; status: CheckStatus; metric: string | null; reason: string | null; findings: number }[];
  /** The general specification checks (SC-nn), with the default limits unless a profile is given. */
  specification: { id: string; title: string; status: CheckStatus; metric: string | null; reason: string | null; findings: number }[];
  totals: Record<CheckStatus, number>;
  /** Up to `limit` findings, by check id, activity id, key. */
  findings: { checkId: string; severity: string; activityId: string | null; message: string }[];
  truncated: boolean;
  validation: { code: string; path: string; message: string }[];
}

/** DCMA 14-point and specification checks over a valid schedule. */
export function scheduleHealth(s: Schedule, input: CheckInput = {}, options: { limit?: number } = {}): HealthReport {
  const limit = options.limit ?? 200;
  const validation = validateSchedule(s);
  const totals: Record<CheckStatus, number> = { pass: 0, fail: 0, skipped: 0, notApplicable: 0, off: 0 };
  if (validation.length > 0) {
    return { kind: input.kind ?? "baseline", dcma: [], specification: [], totals, findings: [], truncated: false, validation };
  }
  const report = checkSchedule(s, input);
  const count = new Map<string, number>();
  for (const f of report.findings) count.set(f.checkId, (count.get(f.checkId) ?? 0) + 1);
  const row = (r: (typeof report.results)[number]) => ({
    id: r.id, title: r.title, status: r.status, metric: r.metric?.text ?? null, reason: r.reason, findings: count.get(r.id) ?? 0,
  });
  for (const r of report.results) totals[r.status] += 1;
  return {
    kind: report.kind,
    dcma: report.results.filter((r) => r.id.startsWith("DC-")).map(row),
    specification: report.results.filter((r) => r.id.startsWith("SC-")).map(row),
    totals,
    findings: report.findings.slice(0, limit).map((f) => ({ checkId: f.checkId, severity: f.severity, activityId: f.activityId, message: f.message })),
    truncated: report.findings.length > limit,
    validation,
  };
}

export interface CriticalPathReport {
  projectFinish: string | null;
  dataDate: string | null;
  criticalBy: "totalFloat" | "longestPath";
  /** Activities on the longest path, in the order the work runs. */
  longestPath: { id: string; name: string; earlyStart: string | null; earlyFinish: string | null; totalFloat: number | null; drivenBy: string[] }[];
  /** Open activities that are critical by the chosen rule, by id. */
  critical: string[];
  bands: { critical: number; nearCritical: number; float: number };
  /** The first float paths (1 = most critical), each in the order the work runs. */
  paths: { path: number; activityIds: string[] }[];
  outOfSequence: { activityId: string; predId: string; type: string; lag: number }[];
  validation: { code: string; path: string; message: string }[];
}

/** The longest path, critical activities and float paths of a valid schedule. */
export function criticalPath(s: Schedule, options: FloatOptions = {}): CriticalPathReport {
  const validation = validateSchedule(s);
  const criticalBy = options.criticalBy ?? "totalFloat";
  if (validation.length > 0) {
    return {
      projectFinish: null, dataDate: s.project.dataDate ?? null, criticalBy, longestPath: [], critical: [],
      bands: { critical: 0, nearCritical: 0, float: 0 }, paths: [], outOfSequence: [], validation,
    };
  }
  const f = floatAnalysis(s, { maxPaths: 5, ...options });
  const names = new Map(s.activities.map((a) => [a.id, a.name]));
  const dates = new Map(f.cpm.activities.map((d) => [d.id, d]));
  return {
    projectFinish: f.cpm.earlyFinish,
    dataDate: f.cpm.dataDate,
    criticalBy,
    longestPath: f.longestPath.map((id) => {
      const d = dates.get(id)!;
      return { id, name: names.get(id) ?? "", earlyStart: d.earlyStart, earlyFinish: d.earlyFinish, totalFloat: d.totalFloat, drivenBy: d.drivenBy };
    }),
    critical: f.activities.filter((a) => a.critical && a.status !== "complete").map((a) => a.id),
    bands: f.bands,
    paths: f.paths,
    outOfSequence: f.cpm.outOfSequence,
    validation,
  };
}

export interface ScheduleChanges {
  project: { dataDateBefore: string | null; dataDateAfter: string | null; finishBefore: string; finishAfter: string; finishVariance: number };
  added: string[];
  deleted: string[];
  changedActivities: number;
  counts: Record<ChangeKind, number>;
  /** Up to `limit` changes, by activity id then key. */
  changes: { kind: ChangeKind; activityId: string; before: string | number | null; after: string | number | null; message: string }[];
  /** Activities whose finish moved, the largest slip first. Up to `limit`. */
  finishMoves: { id: string; finishBefore: string; finishAfter: string; finishVariance: number; floatChange: number | null }[];
  longestPath: { joined: string[]; left: string[]; completed: string[]; deleted: string[] };
  truncated: boolean;
  validation: { before: { code: string; path: string; message: string }[]; after: { code: string; path: string; message: string }[] };
}

/** What changed from one version of a schedule to the next: activities, logic, durations, progress and dates. */
export function scheduleChanges(before: Schedule, after: Schedule, options: { limit?: number; float?: FloatOptions } = {}): ScheduleChanges {
  const limit = options.limit ?? 300;
  const vb = validateSchedule(before), va = validateSchedule(after);
  if (vb.length > 0 || va.length > 0) throw Object.assign(new Error("a schedule is not valid; see validation"), { validation: { before: vb, after: va } });
  const r = compareSchedules(before, after, options.float ? { float: options.float } : {});
  const moves = r.activities.filter((a) => a.finishVariance !== 0)
    .sort((a, b) => b.finishVariance - a.finishVariance || cmp(a.id, b.id));
  return {
    project: {
      dataDateBefore: r.project.dataDateBefore, dataDateAfter: r.project.dataDateAfter,
      finishBefore: r.project.finishBefore, finishAfter: r.project.finishAfter, finishVariance: r.project.finishVariance,
    },
    added: r.added,
    deleted: r.deleted,
    changedActivities: r.changed.length,
    counts: r.counts,
    changes: r.changes.slice(0, limit).map((c) => ({ kind: c.kind, activityId: c.activityId, before: c.before, after: c.after, message: c.message })),
    finishMoves: moves.slice(0, limit).map((a) => ({
      id: a.id, finishBefore: a.finishBefore, finishAfter: a.finishAfter, finishVariance: a.finishVariance, floatChange: a.floatChange,
    })),
    longestPath: { joined: r.longestPath.joined, left: r.longestPath.left, completed: r.longestPath.completed, deleted: r.longestPath.deleted },
    truncated: r.changes.length > limit || moves.length > limit,
    validation: { before: vb, after: va },
  };
}
