// The schedule model: plain data that every reader, writer and engine function shares.
//
// Units, fixed for the whole engine:
// - Dates are calendar days written YYYY-MM-DD, with no time and no time zone. A start date means the start of that
//   day and a finish date the end of that day (docs/G1.md).
// - Durations, lags and floats are whole workdays on the calendar the rules name. Readers convert file hours with
//   the calendar's hours per day.
// - Money is integer cents. Quantities (resource units) are hours of work, any finite number.
//
// validateSchedule returns every problem as data, sorted by path then code, and never throws.

export type DateString = string;
export type Cents = number;

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const ACTIVITY_TYPES = [
  "task",
  "resourceDependent",
  "startMilestone",
  "finishMilestone",
  "levelOfEffort",
  "wbsSummary",
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

// Which of duration, units and units per time is held when one of the others changes.
export const DURATION_TYPES = [
  "fixedDurationAndUnitsPerTime",
  "fixedDurationAndUnits",
  "fixedUnits",
  "fixedUnitsPerTime",
] as const;
export type DurationType = (typeof DURATION_TYPES)[number];

export const PERCENT_COMPLETE_TYPES = ["duration", "units", "physical"] as const;
export type PercentCompleteType = (typeof PERCENT_COMPLETE_TYPES)[number];

export const RELATIONSHIP_TYPES = ["FS", "SS", "FF", "SF"] as const;
export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number];

export const CONSTRAINT_TYPES = [
  "startOnOrAfter",
  "startOnOrBefore",
  "finishOnOrAfter",
  "finishOnOrBefore",
  "startOn",
  "finishOn",
  "mandatoryStart",
  "mandatoryFinish",
  "asLateAsPossible",
] as const;
export type ConstraintType = (typeof CONSTRAINT_TYPES)[number];

export const RESOURCE_TYPES = ["labor", "nonlabor", "material"] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

/** When an expense's cost falls: all on the activity's first workday, all on its last, or evenly over its workdays. */
export const ACCRUAL_TYPES = ["start", "end", "uniform"] as const;
export type AccrualType = (typeof ACCRUAL_TYPES)[number];

/** Which of a rate's five prices an assignment uses, 1 to 5. */
export const RATE_TYPES = [1, 2, 3, 4, 5] as const;
export type RateType = (typeof RATE_TYPES)[number];

export const CALENDAR_SCOPES = ["global", "project", "resource"] as const;
export type CalendarScope = (typeof CALENDAR_SCOPES)[number];

export const LAG_CALENDARS = ["successor", "predecessor", "twentyFourHour", "projectDefault"] as const;
export type LagCalendar = (typeof LAG_CALENDARS)[number];

/** How the passes treat work done out of sequence: hold it to its links, let it run on, or fix it at its actual dates. */
export const PROGRESS_MODES = ["retainedLogic", "progressOverride", "actualDates"] as const;
export type ProgressMode = (typeof PROGRESS_MODES)[number];

/** Code scope: every project, one EPS branch (the projects under one EPS node), or this project. */
export const CODE_SCOPES = ["global", "eps", "project"] as const;
export type CodeScope = (typeof CODE_SCOPES)[number];

export interface Project {
  id: string;
  name: string;
  /** Planned start: activities with no predecessors start no earlier than this. */
  start: DateString;
  /** The as-of date of progress, the start of its day. */
  dataDate?: DateString;
  /** Late dates of open ends are set from this when present. */
  mustFinishBy?: DateString;
  defaultCalendarId: string;
  lagCalendar: LagCalendar;
  progressMode: ProgressMode;
}

/** A day that differs from the work week: a holiday (working false) or an extra workday (working true). */
export interface CalendarException {
  date: DateString;
  working: boolean;
  name?: string;
}

export interface Calendar {
  id: string;
  name: string;
  scope: CalendarScope;
  /** Holidays and exceptions of the base are inherited; this calendar's own exceptions win on the same date. */
  baseCalendarId?: string;
  workweek: Weekday[];
  /** Hours in one workday, for converting file hours to workdays and back. */
  hoursPerDay: number;
  exceptions: CalendarException[];
}

export interface WbsNode {
  id: string;
  code: string;
  name: string;
  parentId?: string;
  /** Sort order among siblings. */
  seq: number;
}

export interface Constraint {
  type: ConstraintType;
  /** Required for every type except asLateAsPossible, which takes none. */
  date?: DateString;
}

export interface Activity {
  /** The activity ID people see; unique in the schedule and the key every other record uses. */
  id: string;
  name: string;
  wbsId: string;
  calendarId: string;
  type: ActivityType;
  durationType: DurationType;
  percentCompleteType: PercentCompleteType;
  originalDuration: number;
  /** Absent means equal to the original duration (unstarted) or zero (complete). */
  remainingDuration?: number;
  actualStart?: DateString;
  actualFinish?: DateString;
  /** 0 to 100, read according to percentCompleteType. */
  percentComplete: number;
  constraint?: Constraint;
  secondaryConstraint?: Constraint;
  /** The day work stopped or is planned to stop, from the start of that day; only on a started task or resource dependent activity. */
  suspendDate?: DateString;
  /** The day work starts again, from the start of that day; the days from the suspend date to the day before are nonwork. */
  resumeDate?: DateString;
  /**
   * A target finish, the end of that day. It moves no date and no float; the schedule log flags it when the activity's
   * early finish (actual finish once complete) falls after it (deadlines.ts).
   */
  deadline?: DateString;
}

export interface Relationship {
  predId: string;
  succId: string;
  type: RelationshipType;
  /** Whole workdays; negative is a lead. */
  lag: number;
}

export interface ResourceRate {
  effectiveDate: DateString;
  /** The first price per unit. */
  centsPerUnit: Cents;
  /** The second to fifth prices per unit, each optional; an assignment on a price the rate does not hold costs 0. */
  centsPerUnit2?: Cents;
  centsPerUnit3?: Cents;
  centsPerUnit4?: Cents;
  centsPerUnit5?: Cents;
}

/** The second to fifth price fields of a rate, in order. */
export const EXTRA_PRICES = ["centsPerUnit2", "centsPerUnit3", "centsPerUnit4", "centsPerUnit5"] as const;

export interface Resource {
  id: string;
  name: string;
  type: ResourceType;
  calendarId?: string;
  /** Default units per workday when assigned. */
  unitsPerDay: number;
  rates: ResourceRate[];
}

/** A role: a kind of work people do, such as a trade, that work can be planned against before a resource is named. */
export interface Role {
  /** The role ID people see; unique in the schedule. */
  id: string;
  name: string;
  parentId?: string;
}

/** Points on a resource curve, at every 5% of the duration from 0% to 100%. */
export const CURVE_POINTS = 21;

/**
 * A resource curve: how an assignment's units and costs spread over its activity (loading.ts). values holds the
 * curve's height at 0%, 5%, ... 100% of the span; only the shape counts, so they need not add to 100.
 */
export interface ResourceCurve {
  id: string;
  name: string;
  values: number[];
}

export interface Assignment {
  id: string;
  activityId: string;
  /** The resource doing the work; absent on a role-only assignment, which names a role instead. */
  resourceId?: string;
  /** The role the work is planned for; with no resource the assignment is role-only. */
  roleId?: string;
  /** The curve the units and costs spread by; used only on the two fixed duration types (loading.ts). */
  curveId?: string;
  costAccountId?: string;
  budgetedUnits: number;
  actualUnits: number;
  remainingUnits: number;
  budgetedCost: Cents;
  actualCost: Cents;
  remainingCost: Cents;
  /**
   * Whether the assignment drives the activity's dates; absent means it does, as a new assignment does by default. A
   * resource dependent activity is placed on the calendar of a driving assignment's resource (cpm.ts).
   */
  driving?: boolean;
  /**
   * Whether the costs come from the units times the price in effect on each day (costs.ts, loading.ts); absent means
   * not, and the three costs are as held.
   */
  costLinked?: boolean;
  /** Which of the rate's prices the assignment uses; absent means the first. */
  rateType?: RateType;
}

export interface CostAccount {
  id: string;
  code: string;
  name: string;
  parentId?: string;
}

/** A cost on an activity that comes from no resource. */
export interface Expense {
  id: string;
  activityId: string;
  name: string;
  costAccountId?: string;
  budgetedCost: Cents;
  actualCost: Cents;
  remainingCost: Cents;
  /** When the cost falls over the activity; absent means uniform. */
  accrual?: AccrualType;
}

export interface CodeValue {
  id: string;
  code: string;
  name: string;
  parentId?: string;
}

export interface CodeType {
  id: string;
  name: string;
  scope: CodeScope;
  /** The EPS node an EPS-scoped type belongs to, as the file keys it; only on an EPS-scoped type. */
  epsId?: string;
  values: CodeValue[];
}

/** One code value on one activity; an activity holds at most one value per code type. */
export interface CodeAssignment {
  activityId: string;
  codeTypeId: string;
  valueId: string;
}

/** The four baseline choices: the project baseline for summaries and earned value, three more for comparison. */
export const BASELINE_ROLES = ["project", "primary", "secondary", "tertiary"] as const;
export type BaselineRole = (typeof BASELINE_ROLES)[number];

/** One activity's dates and duration as a baseline held them. */
export interface BaselineActivity {
  /** The activity ID; it may name an activity since deleted from the schedule. */
  id: string;
  start: DateString;
  finish: DateString;
  /** Original duration in whole workdays. */
  duration: number;
}

/** A target plan kept inside the schedule: dates and durations only, by activity ID. */
export interface Baseline {
  id: string;
  name: string;
  dataDate?: DateString;
  activities: BaselineActivity[];
}

export interface Schedule {
  project: Project;
  calendars: Calendar[];
  wbs: WbsNode[];
  activities: Activity[];
  relationships: Relationship[];
  resources: Resource[];
  /** Roles held with the schedule; absent or empty when it holds none. */
  roles?: Role[];
  /** Resource curves held with the schedule; absent or empty when it holds none. */
  curves?: ResourceCurve[];
  assignments: Assignment[];
  costAccounts: CostAccount[];
  expenses: Expense[];
  codeTypes: CodeType[];
  codeAssignments: CodeAssignment[];
  /** Baselines held with the schedule; absent or empty when it holds none. */
  baselines?: Baseline[];
  /** Which held baseline fills each role, by baseline id. */
  baselineChoice?: Partial<Record<BaselineRole, string>>;
}

export interface ValidationError {
  code: string;
  /** Where the problem is, as collection[key].field, for example activities[A010].calendarId. */
  path: string;
  message: string;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True when s is a real calendar day written YYYY-MM-DD. */
export function isDateString(s: unknown): s is DateString {
  if (typeof s !== "string") return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]!;
  return d <= days;
}

export const isCents = (n: unknown): n is Cents => typeof n === "number" && Number.isSafeInteger(n);

export const isMilestone = (t: ActivityType) => t === "startMilestone" || t === "finishMilestone";

/** Level of effort and WBS summary activities take their dates from other activities after the passes. */
export const isDerived = (t: ActivityType) => t === "levelOfEffort" || t === "wbsSummary";

/** Remaining duration with the defaults spelled out in Activity. */
export function remainingDurationOf(a: Activity): number {
  if (a.remainingDuration !== undefined) return a.remainingDuration;
  return a.actualFinish !== undefined ? 0 : a.originalDuration;
}

/**
 * What is wrong with an activity's suspend and resume dates, as a code and a sentence, or undefined when they are
 * sound or absent. Dates are assumed to be calendar dates; validateSchedule checks that first.
 */
export function suspendProblem(a: Activity): { code: string; field: "suspendDate" | "resumeDate"; message: string } | undefined {
  const { suspendDate: sd, resumeDate: rd } = a;
  if (sd === undefined && rd === undefined) return undefined;
  if (sd === undefined) return { code: "resumeWithoutSuspend", field: "resumeDate", message: "has a resume date and no suspend date" };
  if (a.type !== "task" && a.type !== "resourceDependent")
    return { code: "suspendNotAllowed", field: "suspendDate", message: `is a ${a.type}; only task and resource dependent activities are suspended` };
  if (a.actualStart === undefined) return { code: "suspendWithoutStart", field: "suspendDate", message: "is suspended and has no actual start" };
  if (sd <= a.actualStart) return { code: "suspendNotAfterStart", field: "suspendDate", message: "is suspended on or before its actual start" };
  if (rd === undefined) {
    if (a.actualFinish !== undefined) return { code: "completeWhileSuspended", field: "resumeDate", message: "is complete and suspended with no resume date" };
    return undefined;
  }
  if (rd <= sd) return { code: "resumeNotAfterSuspend", field: "resumeDate", message: "resumes on or before its suspend date" };
  if (a.actualFinish !== undefined && rd > a.actualFinish)
    return { code: "resumeAfterFinish", field: "resumeDate", message: "resumes after its actual finish" };
  return undefined;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function validateSchedule(s: Schedule): ValidationError[] {
  const errs: ValidationError[] = [];
  const err = (code: string, path: string, message: string) => errs.push({ code, path, message });

  const ids = <T extends { id: string }>(coll: string, list: T[]) => {
    const seen = new Set<string>();
    for (const x of list) {
      if (typeof x.id !== "string" || x.id === "") err("emptyId", `${coll}[]`, `${coll}: a record has no id`);
      else if (seen.has(x.id)) err("duplicateId", `${coll}[${x.id}]`, `${coll}: id ${x.id} is used more than once`);
      seen.add(x.id);
    }
    return seen;
  };
  const date = (path: string, v: unknown, required: boolean) => {
    if (v === undefined && !required) return;
    if (!isDateString(v)) err("badDate", path, `${path} is not a calendar date YYYY-MM-DD`);
  };
  const ref = (path: string, v: string | undefined, set: Set<string>, what: string, required = true) => {
    if (v === undefined && !required) return;
    if (v === undefined || !set.has(v)) err("unknownRef", path, `${path} names ${what} ${v ?? "(none)"} that does not exist`);
  };
  const oneOf = (path: string, v: unknown, allowed: readonly string[]) => {
    if (!allowed.includes(v as string)) err("badValue", path, `${path} is ${String(v)}; allowed: ${allowed.join(", ")}`);
  };
  const workdays = (path: string, v: unknown, allowNegative: boolean) => {
    if (typeof v !== "number" || !Number.isInteger(v)) err("notWholeDays", path, `${path} must be a whole number of workdays`);
    else if (!allowNegative && v < 0) err("negative", path, `${path} must not be negative`);
  };
  const qty = (path: string, v: unknown) => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) err("badQuantity", path, `${path} must be a finite number, zero or more`);
  };
  const cents = (path: string, v: unknown) => {
    if (!isCents(v)) err("notCents", path, `${path} must be a whole number of cents`);
  };
  const tree = <T extends { id: string; parentId?: string }>(coll: string, list: T[], set: Set<string>) => {
    const parent = new Map(list.map((x) => [x.id, x.parentId]));
    for (const x of list) {
      if (x.parentId === undefined) continue;
      if (!set.has(x.parentId)) { ref(`${coll}[${x.id}].parentId`, x.parentId, set, "a parent"); continue; }
      let at: string | undefined = x.parentId;
      for (let steps = 0; at !== undefined && steps <= list.length; steps++) {
        if (at === x.id) { err("cycle", `${coll}[${x.id}].parentId`, `${coll}: ${x.id} is its own ancestor`); break; }
        at = parent.get(at);
      }
    }
  };

  // Calendars
  const calIds = ids("calendars", s.calendars);
  for (const c of s.calendars) {
    const p = `calendars[${c.id}]`;
    oneOf(`${p}.scope`, c.scope, CALENDAR_SCOPES);
    if (c.workweek.length === 0 && !c.exceptions.some((e) => e.working))
      err("noWorkdays", `${p}.workweek`, `${p} has no workdays`);
    for (const d of c.workweek) oneOf(`${p}.workweek`, d, WEEKDAYS);
    if (new Set(c.workweek).size !== c.workweek.length) err("duplicateWeekday", `${p}.workweek`, `${p}.workweek repeats a day`);
    if (!(typeof c.hoursPerDay === "number" && c.hoursPerDay > 0 && c.hoursPerDay <= 24))
      err("badHoursPerDay", `${p}.hoursPerDay`, `${p}.hoursPerDay must be more than 0 and at most 24`);
    const seen = new Set<string>();
    for (const e of c.exceptions) {
      date(`${p}.exceptions[${e.date}]`, e.date, true);
      if (seen.has(e.date)) err("duplicateException", `${p}.exceptions[${e.date}]`, `${p} has two exceptions on ${e.date}`);
      seen.add(e.date);
    }
  }
  const calParents = s.calendars.map((c) => ({ id: c.id, parentId: c.baseCalendarId }));
  tree("calendars", calParents, calIds);
  for (const c of s.calendars) {
    const base = s.calendars.find((b) => b.id === c.baseCalendarId);
    if (base && base.scope === "resource")
      err("badBaseCalendar", `calendars[${c.id}].baseCalendarId`, `calendars[${c.id}] cannot inherit from a resource calendar`);
  }
  const calScope = new Map(s.calendars.map((c) => [c.id, c.scope]));

  // Project
  const pr = s.project;
  if (!pr.id) err("emptyId", "project.id", "project has no id");
  date("project.start", pr.start, true);
  date("project.dataDate", pr.dataDate, false);
  date("project.mustFinishBy", pr.mustFinishBy, false);
  if (isDateString(pr.start) && isDateString(pr.dataDate) && pr.dataDate < pr.start)
    err("dataDateBeforeStart", "project.dataDate", "project.dataDate is before project.start");
  if (isDateString(pr.start) && isDateString(pr.mustFinishBy) && pr.mustFinishBy < pr.start)
    err("finishBeforeStart", "project.mustFinishBy", "project.mustFinishBy is before project.start");
  ref("project.defaultCalendarId", pr.defaultCalendarId, calIds, "a calendar");
  oneOf("project.lagCalendar", pr.lagCalendar, LAG_CALENDARS);
  oneOf("project.progressMode", pr.progressMode, PROGRESS_MODES);

  // WBS
  const wbsIds = ids("wbs", s.wbs);
  tree("wbs", s.wbs, wbsIds);
  for (const w of s.wbs) if (!Number.isInteger(w.seq)) err("badValue", `wbs[${w.id}].seq`, `wbs[${w.id}].seq must be a whole number`);

  // Activities
  const actIds = ids("activities", s.activities);
  const actById = new Map(s.activities.map((a) => [a.id, a]));
  for (const a of s.activities) {
    const p = `activities[${a.id}]`;
    if (!a.name) err("emptyName", `${p}.name`, `${p} has no name`);
    ref(`${p}.wbsId`, a.wbsId, wbsIds, "a WBS element");
    ref(`${p}.calendarId`, a.calendarId, calIds, "a calendar");
    if (calScope.get(a.calendarId) === "resource")
      err("resourceCalendarOnActivity", `${p}.calendarId`, `${p} uses a resource calendar`);
    oneOf(`${p}.type`, a.type, ACTIVITY_TYPES);
    oneOf(`${p}.durationType`, a.durationType, DURATION_TYPES);
    oneOf(`${p}.percentCompleteType`, a.percentCompleteType, PERCENT_COMPLETE_TYPES);
    workdays(`${p}.originalDuration`, a.originalDuration, false);
    if (a.remainingDuration !== undefined) workdays(`${p}.remainingDuration`, a.remainingDuration, false);
    if (isMilestone(a.type) && (a.originalDuration !== 0 || (a.remainingDuration ?? 0) !== 0))
      err("milestoneDuration", `${p}.originalDuration`, `${p} is a milestone and must have zero duration`);
    if (!(typeof a.percentComplete === "number" && a.percentComplete >= 0 && a.percentComplete <= 100))
      err("badPercent", `${p}.percentComplete`, `${p}.percentComplete must be from 0 to 100`);
    date(`${p}.actualStart`, a.actualStart, false);
    date(`${p}.actualFinish`, a.actualFinish, false);
    if (a.actualFinish !== undefined && a.actualStart === undefined)
      err("finishWithoutStart", `${p}.actualFinish`, `${p} has an actual finish and no actual start`);
    if (isDateString(a.actualStart) && isDateString(a.actualFinish) && a.actualFinish < a.actualStart)
      err("finishBeforeStart", `${p}.actualFinish`, `${p} actual finish is before its actual start`);
    if (a.actualFinish !== undefined && (a.remainingDuration ?? 0) !== 0)
      err("completeWithRemaining", `${p}.remainingDuration`, `${p} is complete and still has remaining duration`);
    if (isMilestone(a.type) && a.actualStart !== undefined && a.actualFinish !== undefined && a.actualFinish !== a.actualStart)
      err("milestoneDates", `${p}.actualFinish`, `${p} is a milestone and its actual dates must be the same day`);
    for (const [key, c] of [["constraint", a.constraint], ["secondaryConstraint", a.secondaryConstraint]] as const) {
      if (!c) continue;
      const cp = `${p}.${key}`;
      oneOf(`${cp}.type`, c.type, CONSTRAINT_TYPES);
      if (c.type === "asLateAsPossible") {
        if (c.date !== undefined) err("constraintDate", `${cp}.date`, `${cp} as late as possible takes no date`);
      } else date(`${cp}.date`, c.date, true);
    }
    if (a.secondaryConstraint && !a.constraint)
      err("secondaryWithoutPrimary", `${p}.secondaryConstraint`, `${p} has a secondary constraint and no primary`);
    if (a.constraint && a.secondaryConstraint && a.constraint.type === a.secondaryConstraint.type)
      err("sameConstraintTwice", `${p}.secondaryConstraint`, `${p} has the same constraint type twice`);
    date(`${p}.suspendDate`, a.suspendDate, false);
    date(`${p}.resumeDate`, a.resumeDate, false);
    date(`${p}.deadline`, a.deadline, false);
    if ((a.suspendDate === undefined || isDateString(a.suspendDate)) && (a.resumeDate === undefined || isDateString(a.resumeDate))
      && (a.actualStart === undefined || isDateString(a.actualStart)) && (a.actualFinish === undefined || isDateString(a.actualFinish))) {
      const sp = suspendProblem(a);
      if (sp) err(sp.code, `${p}.${sp.field}`, `${p} ${sp.message}`);
    }
    if ((a.type === "levelOfEffort" || a.type === "wbsSummary") && a.constraint)
      err("constraintNotAllowed", `${p}.constraint`, `${p} is ${a.type} and cannot carry a constraint`);
  }

  // Relationships
  const pairs = new Set<string>();
  const succs = new Map<string, string[]>();
  for (const r of s.relationships) {
    const p = `relationships[${r.predId}>${r.succId}]`;
    ref(`${p}.predId`, r.predId, actIds, "an activity");
    ref(`${p}.succId`, r.succId, actIds, "an activity");
    oneOf(`${p}.type`, r.type, RELATIONSHIP_TYPES);
    workdays(`${p}.lag`, r.lag, true);
    if (r.predId === r.succId) err("selfLink", p, `${p} links an activity to itself`);
    // The same pair may be linked twice with different types (an SS and FF ladder); the same type twice is an error.
    const key = `${r.predId}>${r.succId}>${r.type}`;
    if (pairs.has(key)) err("duplicateLink", p, `${p} links the same two activities with ${r.type} more than once`);
    pairs.add(key);
    for (const id of [r.predId, r.succId]) {
      const t = actById.get(id)?.type;
      if (t === "wbsSummary") err("linkToSummary", p, `${p} links to ${id}, a WBS summary, which takes no logic`);
    }
    if (actIds.has(r.predId) && actIds.has(r.succId) && r.predId !== r.succId)
      succs.set(r.predId, [...(succs.get(r.predId) ?? []), r.succId]);
  }
  for (const loop of findLoops(succs))
    err("logicLoop", `activities[${loop[0]}]`, `logic loop: ${[...loop, loop[0]].join(" > ")}`);

  // Resources
  const rsrcIds = ids("resources", s.resources);
  for (const r of s.resources) {
    const p = `resources[${r.id}]`;
    oneOf(`${p}.type`, r.type, RESOURCE_TYPES);
    if (r.calendarId !== undefined) ref(`${p}.calendarId`, r.calendarId, calIds, "a calendar");
    if (r.calendarId !== undefined && calScope.get(r.calendarId) === "project")
      err("projectCalendarOnResource", `${p}.calendarId`, `${p} uses a project calendar`);
    qty(`${p}.unitsPerDay`, r.unitsPerDay);
    const seen = new Set<string>();
    for (const rate of r.rates) {
      const rp = `${p}.rates[${rate.effectiveDate}]`;
      date(rp, rate.effectiveDate, true);
      cents(`${rp}.centsPerUnit`, rate.centsPerUnit);
      if (isCents(rate.centsPerUnit) && rate.centsPerUnit < 0) err("negative", `${rp}.centsPerUnit`, `${rp} price is negative`);
      for (const f of EXTRA_PRICES) {
        const v = rate[f];
        if (v === undefined) continue;
        cents(`${rp}.${f}`, v);
        if (isCents(v) && v < 0) err("negative", `${rp}.${f}`, `${rp} price is negative`);
      }
      if (seen.has(rate.effectiveDate)) err("duplicateRate", rp, `${p} has two rates from ${rate.effectiveDate}`);
      seen.add(rate.effectiveDate);
    }
  }

  // Roles and resource curves
  const roleIds = ids("roles", s.roles ?? []);
  tree("roles", s.roles ?? [], roleIds);
  const curveIds = ids("curves", s.curves ?? []);
  for (const c of s.curves ?? []) {
    const p = `curves[${c.id}].values`;
    if (!Array.isArray(c.values) || c.values.length !== CURVE_POINTS) { err("badCurve", p, `${p} must hold ${CURVE_POINTS} points`); continue; }
    if (c.values.some((v) => typeof v !== "number" || !Number.isFinite(v) || v < 0)) err("badCurve", p, `${p} must be finite numbers, zero or more`);
    else if (!c.values.some((v) => v > 0)) err("badCurve", p, `${p} must hold a point above zero`);
  }

  // Cost accounts
  const acctIds = ids("costAccounts", s.costAccounts);
  tree("costAccounts", s.costAccounts, acctIds);

  // Assignments and expenses
  ids("assignments", s.assignments);
  for (const a of s.assignments) {
    const p = `assignments[${a.id}]`;
    ref(`${p}.activityId`, a.activityId, actIds, "an activity");
    ref(`${p}.resourceId`, a.resourceId, rsrcIds, "a resource", a.roleId === undefined);
    ref(`${p}.roleId`, a.roleId, roleIds, "a role", false);
    ref(`${p}.curveId`, a.curveId, curveIds, "a resource curve", false);
    ref(`${p}.costAccountId`, a.costAccountId, acctIds, "a cost account", false);
    const t = actById.get(a.activityId)?.type;
    if (t !== undefined && (isMilestone(t) || t === "wbsSummary"))
      err("assignmentNotAllowed", p, `${p} is on ${a.activityId}, a ${t}, which takes no resources`);
    for (const f of ["budgetedUnits", "actualUnits", "remainingUnits"] as const) qty(`${p}.${f}`, a[f]);
    for (const f of ["budgetedCost", "actualCost", "remainingCost"] as const) cents(`${p}.${f}`, a[f]);
    if (a.driving !== undefined && typeof a.driving !== "boolean") err("badValue", `${p}.driving`, `${p}.driving must be true or false`);
    if (a.costLinked !== undefined && typeof a.costLinked !== "boolean") err("badValue", `${p}.costLinked`, `${p}.costLinked must be true or false`);
    if (a.rateType !== undefined && !(RATE_TYPES as readonly unknown[]).includes(a.rateType)) err("badValue", `${p}.rateType`, `${p}.rateType must be 1 to 5`);
  }
  ids("expenses", s.expenses);
  for (const e of s.expenses) {
    const p = `expenses[${e.id}]`;
    ref(`${p}.activityId`, e.activityId, actIds, "an activity");
    ref(`${p}.costAccountId`, e.costAccountId, acctIds, "a cost account", false);
    for (const f of ["budgetedCost", "actualCost", "remainingCost"] as const) cents(`${p}.${f}`, e[f]);
    if (e.accrual !== undefined) oneOf(`${p}.accrual`, e.accrual, ACCRUAL_TYPES);
  }

  // Activity codes
  const typeIds = ids("codeTypes", s.codeTypes);
  const valuesByType = new Map<string, Set<string>>();
  for (const t of s.codeTypes) {
    const p = `codeTypes[${t.id}]`;
    oneOf(`${p}.scope`, t.scope, CODE_SCOPES);
    if (t.epsId !== undefined && (typeof t.epsId !== "string" || t.epsId === ""))
      err("emptyId", `${p}.epsId`, `${p}.epsId is empty`);
    else if (t.epsId !== undefined && t.scope !== "eps")
      err("epsIdNotEps", `${p}.epsId`, `${p} names an EPS node but its scope is ${t.scope}`);
    const vals = ids(`${p}.values`, t.values);
    tree(`${p}.values`, t.values, vals);
    valuesByType.set(t.id, vals);
  }
  const held = new Set<string>();
  for (const c of s.codeAssignments) {
    const p = `codeAssignments[${c.activityId}/${c.codeTypeId}]`;
    ref(`${p}.activityId`, c.activityId, actIds, "an activity");
    ref(`${p}.codeTypeId`, c.codeTypeId, typeIds, "a code type");
    const vals = valuesByType.get(c.codeTypeId);
    if (vals) ref(`${p}.valueId`, c.valueId, vals, `a value of ${c.codeTypeId}`);
    const key = `${c.activityId}/${c.codeTypeId}`;
    if (held.has(key)) err("duplicateCode", p, `${c.activityId} holds more than one value of ${c.codeTypeId}`);
    held.add(key);
  }

  // Baselines
  const baseIds = ids("baselines", s.baselines ?? []);
  for (const b of s.baselines ?? []) {
    const p = `baselines[${b.id}]`;
    date(`${p}.dataDate`, b.dataDate, false);
    const seen = new Set<string>();
    for (const x of b.activities) {
      const ap = `${p}.activities[${x.id}]`;
      if (typeof x.id !== "string" || x.id === "") err("emptyId", `${p}.activities[]`, `${p}: an activity has no id`);
      else if (seen.has(x.id)) err("duplicateId", ap, `${p}: activity ${x.id} is listed more than once`);
      seen.add(x.id);
      date(`${ap}.start`, x.start, true);
      date(`${ap}.finish`, x.finish, true);
      if (isDateString(x.start) && isDateString(x.finish) && x.finish < x.start)
        err("finishBeforeStart", `${ap}.finish`, `${ap} finishes before it starts`);
      workdays(`${ap}.duration`, x.duration, false);
    }
  }
  for (const [role, id] of Object.entries(s.baselineChoice ?? {})) {
    const p = `baselineChoice.${role}`;
    oneOf(p, role, BASELINE_ROLES);
    if (id !== undefined) ref(p, id, baseIds, "a baseline");
  }

  return errs.sort((a, b) => cmp(a.path, b.path) || cmp(a.code, b.code) || cmp(a.message, b.message));
}

/**
 * Every logic loop, each once, as the activity ids in link order starting from its smallest id. Strongly connected
 * components are found with Tarjan's method over sorted ids, then one loop is traced inside each component.
 */
export function findLoops(succs: Map<string, string[]>): string[][] {
  const nodes = [...new Set([...succs.keys(), ...[...succs.values()].flat()])].sort(cmp);
  const next = (n: string) => [...new Set(succs.get(n) ?? [])].sort(cmp);
  const index = new Map<string, number>(), low = new Map<string, number>();
  const stack: string[] = [], on = new Set<string>();
  const comps: string[][] = [];
  let counter = 0;
  // Iterative so long chains do not exhaust the call stack.
  for (const root of nodes) {
    if (index.has(root)) continue;
    const work: { n: string; i: number; out: string[] }[] = [];
    const open = (n: string) => {
      index.set(n, counter); low.set(n, counter); counter++;
      stack.push(n); on.add(n); work.push({ n, i: 0, out: next(n) });
    };
    open(root);
    while (work.length) {
      const top = work[work.length - 1]!;
      if (top.i < top.out.length) {
        const m = top.out[top.i++]!;
        if (!index.has(m)) open(m);
        else if (on.has(m)) low.set(top.n, Math.min(low.get(top.n)!, index.get(m)!));
        continue;
      }
      work.pop();
      if (work.length) { const up = work[work.length - 1]!; low.set(up.n, Math.min(low.get(up.n)!, low.get(top.n)!)); }
      if (low.get(top.n) === index.get(top.n)) {
        const comp: string[] = [];
        let m: string;
        do { m = stack.pop()!; on.delete(m); comp.push(m); } while (m !== top.n);
        const self = comp.length === 1 && next(comp[0]!).includes(comp[0]!);
        if (comp.length > 1 || self) comps.push(comp.sort(cmp));
      }
    }
  }
  // Trace one loop per component: breadth-first from its smallest id back to itself, inside the component.
  return comps
    .map((comp) => {
      const inComp = new Set(comp);
      const start = comp[0]!;
      const prev = new Map<string, string>();
      const queue = [start];
      let end: string | undefined;
      for (let q = 0; q < queue.length && end === undefined; q++) {
        const n = queue[q]!;
        for (const m of next(n)) {
          if (!inComp.has(m)) continue;
          if (m === start) { end = n; break; }
          if (!prev.has(m)) { prev.set(m, n); queue.push(m); }
        }
      }
      const path: string[] = [];
      for (let n: string | undefined = end; n !== undefined && n !== start; n = prev.get(n)) path.unshift(n);
      return [start, ...path];
    })
    .sort((a, b) => cmp(a[0]!, b[0]!));
}
