// Duration types: changing an activity's duration, or one assignment's units or units per workday, and working out
// the rest so the one its duration type fixes holds.
//
// Each assignment keeps units = units per workday x duration. Units per workday is not held in the model; it is the
// assignment's units over the activity's duration. Before an activity starts the pair is the original duration and
// the budgeted units; once it is under way it is the remaining duration and the remaining units, as the public help
// gives (Remaining Units = Units/Time x Remaining Duration).
//
// The rule, from the public help: the edited value takes what was typed; a fixed duration is never worked out, and a
// duration that is not fixed is always worked out unless it is the value edited. Of the other two, the one the type
// does not fix is worked out:
//
//                          edit duration        edit units           edit units per workday
//   fixed units per time   units                duration             duration
//   fixed units            units per workday    duration             duration
//   fixed duration, units  units per workday    units per workday    units
//   fixed duration, u/t    units                units per workday    units
//
// A worked out duration is whole workdays, rounded up, so the work fits; units come to a thousandth of an hour. The
// other assignments on the activity follow a worked out duration as they would a typed one. Costs are left as held;
// withLinkedCosts (loading.ts) prices linked assignments from the new units.
import type { Activity, Assignment, DurationType, Schedule } from "./model";
import { isDerived, isMilestone, remainingDurationOf } from "./model";

export type DurationChange =
  | { kind: "duration"; value: number }
  | { kind: "units"; assignmentId: string; value: number }
  | { kind: "unitsPerDay"; assignmentId: string; value: number };

export type DurationChangeResult = { ok: true; schedule: Schedule } | { ok: false; code: string; message: string };

/** Whether the type holds the duration when units or units per workday change. */
export const fixesDuration = (t: DurationType) => t === "fixedDurationAndUnits" || t === "fixedDurationAndUnitsPerTime";

/** Whether the activity has started, so its remaining duration and remaining units are the pair that moves. */
const underWay = (a: Activity) => a.actualStart !== undefined;

/** The activity's duration in the pair: original before it starts, remaining once under way. */
export function pairDuration(a: Activity): number {
  return underWay(a) ? remainingDurationOf(a) : a.originalDuration;
}

/** The assignment's units in the pair: budgeted before the activity starts, remaining once under way. */
export function pairUnits(a: Activity, x: Assignment): number {
  return underWay(a) ? x.remainingUnits : x.budgetedUnits;
}

/** Units per workday: the assignment's units over the activity's duration, 0 on a zero duration. */
export function unitsPerDayOf(a: Activity, x: Assignment): number {
  const d = pairDuration(a);
  return d > 0 ? roundUnits(pairUnits(a, x) / d) : 0;
}

/** Units to a thousandth of an hour, half up, so float noise never reaches the files. */
export function roundUnits(u: number): number {
  return Math.round(u * 1000 + 1e-9) / 1000;
}

/** Workdays for some units at a rate, rounded up to a whole day; the small allowance keeps 40 / 8 at 5. */
const daysFor = (units: number, perDay: number) => Math.max(0, Math.ceil(units / perDay - 1e-9));

function withUnits(a: Activity, x: Assignment, units: number): Assignment {
  if (underWay(a)) return { ...x, remainingUnits: units };
  // Before the start the remaining units are the budget less any actual, which is none on a sound schedule.
  return { ...x, budgetedUnits: units, remainingUnits: roundUnits(Math.max(0, units - x.actualUnits)) };
}

function withDuration(a: Activity, days: number): Activity {
  if (underWay(a)) return { ...a, remainingDuration: days };
  const next = { ...a, originalDuration: days };
  if (a.remainingDuration !== undefined) next.remainingDuration = days;
  return next;
}

/**
 * Applies one change to activity `activityId` and works out the value its duration type leaves free. Pure: the
 * schedule passed in is not changed. Returns a reason when the change cannot be made.
 */
export function changeDuration(s: Schedule, activityId: string, change: DurationChange): DurationChangeResult {
  const a = s.activities.find((x) => x.id === activityId);
  if (!a) return { ok: false, code: "unknownActivity", message: `There is no activity ${activityId}.` };
  if (!(Number.isFinite(change.value) && change.value >= 0))
    return { ok: false, code: "badValue", message: "Enter a number, zero or more." };
  if (change.kind === "duration" && !Number.isInteger(change.value))
    return { ok: false, code: "badValue", message: "Enter whole workdays, zero or more." };
  if (a.actualFinish !== undefined && change.kind !== "duration")
    return { ok: false, code: "complete", message: "A finished activity has no work left to change." };
  if (change.kind !== "duration" && (isMilestone(a.type) || isDerived(a.type)))
    return { ok: false, code: "noWork", message: "Milestones, level of effort and WBS summary activities take their duration from elsewhere." };

  const own = s.assignments.filter((x) => x.activityId === activityId);
  const type = a.durationType;
  const oldDays = pairDuration(a);
  const rate = new Map(own.map((x) => [x.id, oldDays > 0 ? pairUnits(a, x) / oldDays : 0]));

  let target: Assignment | undefined;
  if (change.kind !== "duration") {
    target = own.find((x) => x.id === change.assignmentId);
    if (!target)
      return { ok: false, code: "unknownAssignment", message: `Activity ${activityId} has no assignment ${change.assignmentId}.` };
  }

  // The new duration, and the units the edited assignment ends with.
  let days = oldDays;
  let targetUnits: number | undefined;
  if (change.kind === "duration") {
    days = change.value;
  } else if (change.kind === "units") {
    targetUnits = roundUnits(change.value);
    const r = rate.get(target!.id)!;
    // With no rate to hold (no units yet, or no duration) the duration stays and the rate follows the units.
    if (!fixesDuration(type) && r > 0) days = daysFor(targetUnits, r);
  } else {
    if (fixesDuration(type)) targetUnits = roundUnits(change.value * oldDays);
    else {
      if (change.value === 0) return { ok: false, code: "zeroRate", message: "Units per day must be more than zero to work out the duration." };
      targetUnits = pairUnits(a, target!);
      days = daysFor(targetUnits, change.value);
    }
  }

  // Every other assignment follows the new duration: types that fix units per time scale their units with it, the
  // rest keep their units.
  const scales = type === "fixedUnitsPerTime" || type === "fixedDurationAndUnitsPerTime";
  const assignments = s.assignments.map((x) => {
    if (x.activityId !== activityId) return x;
    if (target && x.id === target.id) return targetUnits === pairUnits(a, x) ? x : withUnits(a, x, targetUnits!);
    if (!scales || days === oldDays) return x;
    return withUnits(a, x, roundUnits(rate.get(x.id)! * days));
  });
  const next = days === oldDays ? a : withDuration(a, days);
  return {
    ok: true,
    schedule: { ...s, activities: s.activities.map((x) => (x.id === activityId ? next : x)), assignments },
  };
}
