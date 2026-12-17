// Baselines held with the schedule (Schedule.baselines and Schedule.baselineChoice).
//
// A held baseline keeps, for each activity ID, the start, finish and original duration of a target plan. The project
// baseline is the one summaries, earned value and the baseline checks read; the primary, secondary and tertiary
// choices are for comparison. These functions read and change that data and nothing else: same input, same output.

import type { Baseline, BaselineActivity, BaselineRole, Schedule } from "./model";
import { cpm } from "./cpm";

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The baseline a role names, or null when the role is empty or names no held baseline. */
export function heldBaseline(s: Schedule, role: BaselineRole): Baseline | null {
  const id = s.baselineChoice?.[role];
  return id === undefined ? null : s.baselines?.find((b) => b.id === id) ?? null;
}

/** The baseline the checks and summaries read: the project baseline, else the primary. */
export const summaryBaseline = (s: Schedule): Baseline | null => heldBaseline(s, "project") ?? heldBaseline(s, "primary");

/** The baseline Compare reads when no earlier file is loaded: the primary, else the project baseline. */
export const comparisonBaseline = (s: Schedule): Baseline | null => heldBaseline(s, "primary") ?? heldBaseline(s, "project");

/** A held baseline's dates by activity ID. */
export function baselineDates(b: Baseline): Map<string, { start: string; finish: string; duration: number }> {
  return new Map(b.activities.map((a) => [a.id, { start: a.start, finish: a.finish, duration: a.duration }]));
}

/**
 * The schedule as a baseline: each activity's actual start, else early start, and actual finish, else early finish,
 * from cpm(), with its original duration. WBS summaries are left out, since they take their dates from the work under
 * them. The data date is the schedule's own.
 */
export function captureBaseline(s: Schedule, id: string, name: string): Baseline {
  const dates = new Map(cpm(s).activities.map((d) => [d.id, d]));
  const activities: BaselineActivity[] = s.activities
    .filter((a) => a.type !== "wbsSummary")
    .map((a) => {
      const d = dates.get(a.id)!;
      return { id: a.id, start: d.actualStart ?? d.earlyStart!, finish: d.actualFinish ?? d.earlyFinish!, duration: a.originalDuration };
    })
    .sort((x, y) => cmp(x.id, y.id));
  const b: Baseline = { id, name, activities };
  if (s.project.dataDate !== undefined) b.dataDate = s.project.dataDate;
  return b;
}

/** A baseline id the schedule does not use yet: B1, B2 and so on. */
export function nextBaselineId(s: Schedule): string {
  const used = new Set((s.baselines ?? []).map((b) => b.id));
  let n = 1;
  while (used.has(`B${n}`)) n++;
  return `B${n}`;
}

/** The schedule holding the baseline, replacing one with the same id; baselines stay sorted by id. */
export function withBaseline(s: Schedule, b: Baseline): Schedule {
  const list = [...(s.baselines ?? []).filter((x) => x.id !== b.id), b].sort((x, y) => cmp(x.id, y.id));
  return { ...s, baselines: list };
}

/** The schedule without a baseline; roles that named it are cleared. */
export function withoutBaseline(s: Schedule, id: string): Schedule {
  const list = (s.baselines ?? []).filter((x) => x.id !== id);
  const choice = Object.fromEntries(Object.entries(s.baselineChoice ?? {}).filter(([, v]) => v !== id));
  const out: Schedule = { ...s, baselines: list, baselineChoice: choice };
  if (!list.length) delete out.baselines;
  if (!Object.keys(choice).length) delete out.baselineChoice;
  return out;
}

/** The schedule with a role set to a held baseline, or cleared with null. */
export function chooseBaseline(s: Schedule, role: BaselineRole, id: string | null): Schedule {
  if (id !== null && !(s.baselines ?? []).some((b) => b.id === id)) throw new RangeError(`no baseline ${id}`);
  const choice = { ...(s.baselineChoice ?? {}) };
  if (id === null) delete choice[role];
  else choice[role] = id;
  const out: Schedule = { ...s, baselineChoice: choice };
  if (!Object.keys(choice).length) delete out.baselineChoice;
  return out;
}
