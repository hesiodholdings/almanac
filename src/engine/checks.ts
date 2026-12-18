// Schedule checks: the owner specification checks (SC-nn) and the DCMA 14 points (DC-nn) of
// docs/SPEC-CHECKS.md, each a rule over plain data that returns findings.
//
// checkSchedule(schedule, input) runs every check and returns one result per check (pass, fail, skipped, not
// applicable or off) and the findings, each with a severity and what it points at: an activity, a relationship (and
// its successor activity), a calendar, a listed item, or the project. Limits come from a check profile; every limit
// has the default the checklist gives, and a project's specification sets its own.
//
// Counting follows the checklist: durations and float in workdays on the activity's own calendar unless a check says
// calendar days, money in integer cents, percents written as a count over a population with the ratio rounded half up
// to one decimal place, and limits compared on whole numbers so the same schedule always gives the same findings.
// The schedule must be valid (validateSchedule); the checks read cpm() and floatAnalysis() and change nothing.

import type {
  Activity, ConstraintType, DateString, DurationType, PercentCompleteType, ProgressMode, RelationshipType, Schedule, Weekday,
} from "./model";
import { isMilestone, RELATIONSHIP_TYPES, remainingDurationOf, WEEKDAYS } from "./model";
import {
  countWorkdaysN, dateOf, dayNumber, finishFromN, nextWorkdayN, workCalendars, worksOn, type WorkCalendar,
} from "./calendar";
import { cpm, type ActivityDates, type CpmResult } from "./cpm";
import { floatAnalysis, type CriticalBy, type FloatResult } from "./float";
import { softConstraints } from "./schedule-log";
import { spreadDays, spreadEvenly } from "./loading";
import { listChanges, type ChangeKind } from "./compare";
import { baselineDates, summaryBaseline } from "./baselines";

export type Severity = "error" | "warning" | "info";
export type ScheduleKind = "baseline" | "update";
export type CheckStatus = "pass" | "fail" | "skipped" | "notApplicable" | "off";
export type FindingTarget = "project" | "activity" | "relationship" | "calendar" | "item";

export interface Metric {
  count: number;
  population: number;
  /** "3 of 40 (7.5%)", or an index such as "0.92". */
  text: string;
}

export interface Finding {
  checkId: string;
  severity: Severity;
  target: FindingTarget;
  /** The activity the finding points at (a relationship's successor); null for the project, a calendar or an item. */
  activityId: string | null;
  relationship: { predId: string; succId: string; type: RelationshipType; lag: number } | null;
  /** The calendar id, the listed item or the code type the finding points at, when it is not an activity. */
  ref: string | null;
  /** Stable within the check; SC-44 approvals name these keys. */
  key: string;
  message: string;
  metric: Metric | null;
}

export interface CheckResult {
  id: string;
  title: string;
  status: CheckStatus;
  /** Why a check was skipped, not applicable or off. */
  reason: string | null;
  /** The schedule-wide count where the check has one (DCMA points, SC-28). */
  metric: Metric | null;
  findings: number;
}

export interface ContractDate {
  name: string;
  date: DateString;
  /** The milestone that carries it, when the profile names one. */
  activityId?: string;
}

export type ContractMilestone = "substantial" | "final" | "interim" | "completion";

/** A contract time from the specification: a milestone due a number of days after the start or after substantial completion. */
export interface ContractTime {
  /** The requirement it came from, which findings point at. */
  ref: string;
  name: string;
  milestone: ContractMilestone;
  days: number;
  dayKind: "calendar" | "working";
  from: "start" | "substantial";
  /** The milestone that carries it; null finds it by name (the finish milestone for final completion). */
  activityId: string | null;
  ldCentsPerDay: number | null;
}

/** A seasonal work window: matching activities run only inside it, or stay outside it. Dates are "MM-DD". */
export interface WorkWindow { ref: string; name: string; from: string; to: string; mode: "inside" | "outside"; keywords: string[] }

export interface CheckProfile {
  /** Check ids turned off. */
  off: string[];
  // Contract (D1 fills these from the specification).
  contractNumber: string | null;
  contractStart: DateString | null;
  contractCompletion: DateString | null;
  interimDates: ContractDate[];
  /** Contract value in cents; SC-30 runs when the schedule is cost-loaded and this is set. */
  contractValue: number | null;
  costLoaded: boolean;
  // Codes: code types are named by id or name, letters and digits only, any case ("bidItem" finds "Bid Item").
  categoryCodeType: string;
  bidItemCodeType: string;
  // SC-01, SC-02
  allowedFileTypes: string[];
  maxFormatVersion: string | null;
  fileNameFields: ("contract" | "dataDate" | "kind")[];
  // SC-03, SC-04, SC-06
  progressMode: ProgressMode;
  criticalBy: CriticalBy;
  durationType: DurationType;
  percentCompleteType: PercentCompleteType;
  // SC-05
  sameHoursPerDay: boolean;
  projectCalendarsOnly: boolean;
  singleCalendar: boolean;
  /** Days the default calendar must not work; null leaves rule (d) off. */
  calendarNonWorkdays: Weekday[] | null;
  holidays: DateString[];
  // SC-10 to SC-18
  maxDuration: number;
  exemptCategories: string[];
  durationExemptIds: string[];
  procurementCategories: string[];
  maxProcurementCalendarDays: number;
  longLeadCalendarDays: number;
  activityCountRange: [number, number] | null;
  nameLength: number;
  idLength: number;
  requiredCodeTypes: string[];
  longLeadItems: { name: string; installActivityId: string }[];
  // SC-20 to SC-29
  openEndExemptIds: string[];
  allowedRelationshipTypes: RelationshipType[];
  lagMode: "none" | "approval" | "reasonable";
  approvedLags: { predId: string; succId: string; type: RelationshipType }[];
  lagLimit: number;
  ownerFloatActivityId: string | null;
  nearCriticalFloat: number;
  nearCriticalSharePercent: number;
  // SC-30 to SC-36
  bidItems: { code: string; valueCents: number }[];
  negativeCostCategories: string[];
  costFreeCategories: string[];
  costFreeExemptIds: string[];
  /** Front-end loading limit as a ratio of tenths: 15 is 1.5 times the work share. */
  frontLoadTenths: number;
  /** Each listed closeout activity carries at least this share of contract value, in basis points (100 is 1%). */
  closeoutShares: { activityId: string; basisPoints: number }[];
  // SC-40 to SC-45
  updateCycle: { unit: "month" | "day"; count: number };
  dataDateDay: number | null;
  outOfSequence: "report" | "forbid";
  approvedChanges: string[];
  slipLimit: number;
  slipPercent: number | null;
  // SC-50
  narrativeSections: { baseline: number[]; update: number[] };
  // DCMA
  dcmaHighFloat: number;
  dcmaHighDuration: number;
  dcmaLimitPercent: number;
  dcmaFsPercent: number;
  /** End of the detail planning window for DC-08; null puts every activity inside it. */
  detailPlanningEnd: DateString | null;
  criticalPathTestDelay: number;
  /** CPLI and BEI flag under this many hundredths. */
  indexHundredths: number;
  // SC-60 to SC-64: the project's own requirements.
  contractTimes: ContractTime[];
  workDays: { days: Weekday[]; ref: string } | null;
  /** "HH:MM" on a 24-hour clock. */
  workHours: { start: string; end: string; ref: string } | null;
  workWindows: WorkWindow[];
  shutdownLimits: { ref: string; name: string; maxHours: number; keywords: string[] }[];
  ownerFurnished: { ref: string; item: string; keywords: string[] }[];
  longLeadSubmittals: { ref: string; item: string; keywords: string[] }[];
}

export const DEFAULT_PROFILE: CheckProfile = {
  off: ["SC-04", "SC-06"],
  contractNumber: null,
  contractStart: null,
  contractCompletion: null,
  interimDates: [],
  contractValue: null,
  costLoaded: true,
  categoryCodeType: "category",
  bidItemCodeType: "bidItem",
  allowedFileTypes: ["xer"],
  maxFormatVersion: null,
  fileNameFields: ["contract", "dataDate", "kind"],
  progressMode: "retainedLogic",
  criticalBy: "longestPath",
  durationType: "fixedDurationAndUnits",
  percentCompleteType: "physical",
  sameHoursPerDay: true,
  projectCalendarsOnly: true,
  singleCalendar: false,
  calendarNonWorkdays: null,
  holidays: [],
  maxDuration: 20,
  exemptCategories: ["procurement", "submittal", "curing"],
  durationExemptIds: [],
  procurementCategories: ["procurement"],
  maxProcurementCalendarDays: 60,
  longLeadCalendarDays: 90,
  activityCountRange: null,
  nameLength: 30,
  idLength: 10,
  requiredCodeTypes: ["bidItem", "responsibility", "location", "phase"],
  longLeadItems: [],
  openEndExemptIds: [],
  allowedRelationshipTypes: ["FS", "SS", "FF"],
  lagMode: "approval",
  approvedLags: [],
  lagLimit: 5,
  ownerFloatActivityId: null,
  nearCriticalFloat: 10,
  nearCriticalSharePercent: 50,
  bidItems: [],
  negativeCostCategories: [],
  costFreeCategories: ["submittal"],
  costFreeExemptIds: [],
  frontLoadTenths: 15,
  closeoutShares: [],
  updateCycle: { unit: "month", count: 1 },
  dataDateDay: null,
  outOfSequence: "report",
  approvedChanges: [],
  slipLimit: 10,
  slipPercent: null,
  narrativeSections: { baseline: [3, 4, 9], update: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  dcmaHighFloat: 44,
  dcmaHighDuration: 44,
  dcmaLimitPercent: 5,
  dcmaFsPercent: 90,
  detailPlanningEnd: null,
  criticalPathTestDelay: 600,
  indexHundredths: 95,
  contractTimes: [],
  workDays: null,
  workHours: null,
  workWindows: [],
  shutdownLimits: [],
  ownerFurnished: [],
  longLeadSubmittals: [],
};

export interface Submission {
  fileName: string;
  /** "xer", "xml", "mpp", "pdf" and so on. */
  fileType: string;
  formatVersion?: string;
  /** The narrative's sections by number (1 to 10, as SC-50 lists them); null or absent when none came. */
  narrative?: Record<number, string> | null;
}

export interface CheckInput {
  /** Baseline or update; by default an update when any activity carries an actual date or a previous schedule is given. */
  kind?: ScheduleKind;
  profile?: Partial<CheckProfile>;
  submission?: Submission;
  /** The previous accepted schedule (SC-40, SC-44, SC-50). */
  previous?: Schedule;
  /** The accepted baseline (DC-08, DC-11, DC-14); absent, the checks read the baseline the schedule holds. */
  baseline?: Schedule;
  /** Data dates of earlier updates in the series (SC-40). */
  priorDataDates?: DateString[];
  /** Settings the file holds that the model does not (SC-04). */
  settings?: { criticalBy?: CriticalBy };
}

export interface CheckReport {
  kind: ScheduleKind;
  /** In check id order, SC before DC. */
  results: CheckResult[];
  /** Sorted by check id, activity id, key. */
  findings: Finding[];
}

// ---- Shared state ----

interface Ctx {
  s: Schedule;
  kind: ScheduleKind;
  p: CheckProfile;
  input: CheckInput;
  cpm: CpmResult;
  float: () => FloatResult;
  dates: Map<string, ActivityDates>;
  acts: Activity[];
  cal: (id: string) => WorkCalendar;
  preds: Map<string, Schedule["relationships"]>;
  succs: Map<string, Schedule["relationships"]>;
  cost: Map<string, number>;
  units: Map<string, number>;
  category: (id: string) => string | null;
  codeValue: (key: string, id: string) => string[] | null;
  startMilestone: Activity | null;
  finishMilestone: Activity | null;
  baseline: () => Map<string, { start: string; finish: string; duration: number }> | null;
  changes: () => Change[] | null;
}

interface Outcome {
  findings?: Partial<Finding>[];
  metric?: Metric | null;
  skip?: string;
  /** Overrides "fail when any finding is an error or warning" (the DCMA points fail on their limit). */
  failed?: boolean;
}

interface Check {
  id: string;
  title: string;
  applies: ScheduleKind[];
  run: (c: Ctx) => Outcome;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
const inList = (v: string | null, list: string[]) => v !== null && list.some((x) => norm(x) === v);
const isWork = (a: Activity) => a.type === "task" || a.type === "resourceDependent";
const isNetwork = (a: Activity) => a.type !== "levelOfEffort" && a.type !== "wbsSummary";
const complete = (c: Ctx, a: Activity) => c.dates.get(a.id)!.status === "complete";
const startOf = (c: Ctx, a: Activity) => { const d = c.dates.get(a.id)!; return d.actualStart ?? d.earlyStart!; };
const finishOf = (c: Ctx, a: Activity) => { const d = c.dates.get(a.id)!; return d.actualFinish ?? d.earlyFinish!; };
const rel = (r: Schedule["relationships"][number]) => ({ predId: r.predId, succId: r.succId, type: r.type, lag: r.lag });
const relKey = (r: { predId: string; succId: string; type: string }) => `${r.predId} ${r.type} ${r.succId}`;

/** count of population as "3 of 40 (7.5%)", the percent rounded half up to one decimal place. */
export function percentText(count: number, population: number): string {
  if (population === 0) return `${count} of 0`;
  const tenths = Math.floor((2000 * count + population) / (2 * population));
  return `${count} of ${population} (${Math.floor(tenths / 10)}.${tenths % 10}%)`;
}

/** num / den to two decimal places, rounded half away from zero. */
export function indexText(num: number, den: number): string {
  const sign = num < 0 !== den < 0 && num !== 0 ? "-" : "";
  const n = Math.abs(num), d = Math.abs(den);
  const h = Math.floor((200 * n + d) / (2 * d));
  return `${sign}${Math.floor(h / 100)}.${String(h % 100).padStart(2, "0")}`;
}

/** The date count months after date, the day held to the month's last day. */
export function addMonths(date: DateString, count: number): DateString {
  const y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7)) - 1 + count, d = Number(date.slice(8, 10));
  const yy = y + Math.floor(m / 12), mm = ((m % 12) + 12) % 12;
  const leap = (yy % 4 === 0 && yy % 100 !== 0) || yy % 400 === 0;
  const last = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mm]!;
  return `${String(yy).padStart(4, "0")}-${String(mm + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[^0-9]+/).filter(Boolean).map(Number), pb = b.split(/[^0-9]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

const namesId = (text: string, id: string) =>
  new RegExp(`(^|[^A-Za-z0-9])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^A-Za-z0-9])`).test(text);

const act = (a: Activity, message: string, key = a.id): Partial<Finding> => ({ target: "activity", activityId: a.id, key, message });
const proj = (key: string, message: string): Partial<Finding> => ({ target: "project", key, message });
const link = (r: Schedule["relationships"][number], message: string): Partial<Finding> =>
  ({ target: "relationship", activityId: r.succId, relationship: rel(r), key: relKey(r), message });

const HARD: ConstraintType[] = ["startOn", "finishOn", "mandatoryStart", "mandatoryFinish", "startOnOrBefore", "finishOnOrBefore"];
const constraintsOf = (a: Activity) => [a.constraint, a.secondaryConstraint].filter((x) => x !== undefined);

// ---- Changes since the previous schedule (SC-44, SC-50): the E7 compare, kept to the kinds SC-44 lists ----

interface Change { key: string; activityId: string; message: string; relationship?: Schedule["relationships"][number] }

const SC44_KINDS = new Set<ChangeKind>(["added", "deleted", "name", "calendar", "duration", "constraint", "linkAdded", "linkDeleted", "lag"]);
const changesSince = (prev: Schedule, cur: Schedule): Change[] =>
  listChanges(prev, cur).filter((k) => SC44_KINDS.has(k.kind)).map((k) => ({
    key: k.key, activityId: k.activityId, message: k.message, ...(k.relationship ? { relationship: k.relationship } : {}),
  }));

// ---- DCMA population ----

/** D1 section 4: incomplete activities, leaving out level of effort, summaries and milestones (zero duration). */
const dcmaPopulation = (c: Ctx) =>
  c.acts.filter((a) => !complete(c, a) && isNetwork(a) && !isMilestone(a.type) && a.originalDuration > 0);
const dcmaLinks = (c: Ctx) => {
  const ids = new Set(dcmaPopulation(c).map((a) => a.id));
  return [...c.s.relationships].filter((r) => ids.has(r.succId)).sort((x, y) => cmp(relKey(x), relKey(y)));
};

/** A DCMA ratio point: flagged when count is over (or, with atLeast, under) limitPercent of the population. */
function dcmaRatio(c: Ctx, count: number, population: number, limitPercent: number, items: Partial<Finding>[], extra = "", atLeast = false): Outcome {
  if (population === 0) return { skip: "no activities or relationships in the DCMA population" };
  const flagged = atLeast ? count * 100 < limitPercent * population : count * 100 > limitPercent * population;
  const metric = { count, population, text: percentText(count, population) };
  const severity: Severity = flagged ? "warning" : "info";
  const limit = atLeast ? `at least ${limitPercent}%` : `at most ${limitPercent}%`;
  return {
    metric, failed: flagged,
    findings: [
      { ...proj("summary", `${metric.text}; the limit is ${limit}${extra}`), severity, metric },
      ...items.map((f) => ({ ...f, severity })),
    ],
  };
}

// ---- The checks ----

const CHECKS: Check[] = [
  {
    id: "SC-01", title: "Native file type", applies: ["baseline", "update"],
    run: (c) => {
      const sub = c.input.submission;
      if (!sub) return { skip: "no submission record" };
      const out: Partial<Finding>[] = [];
      const type = sub.fileType.toLowerCase();
      if (!c.p.allowedFileTypes.map((t) => t.toLowerCase()).includes(type))
        out.push(proj("type", `the file type is ${type}; the specification asks for ${c.p.allowedFileTypes.join(" or ")}`));
      if (c.p.maxFormatVersion !== null && sub.formatVersion !== undefined && compareVersions(sub.formatVersion, c.p.maxFormatVersion) > 0)
        out.push(proj("version", `the format version is ${sub.formatVersion}; the owner opens up to ${c.p.maxFormatVersion}`));
      return { findings: out.map((f) => ({ ...f, severity: "error" })) };
    },
  },
  {
    id: "SC-02", title: "File naming", applies: ["baseline", "update"],
    run: (c) => {
      const sub = c.input.submission;
      if (!sub) return { skip: "no submission record" };
      const name = sub.fileName.toLowerCase();
      const out: Partial<Finding>[] = [];
      for (const field of [...c.p.fileNameFields].sort()) {
        if (field === "contract" && c.p.contractNumber !== null && !name.includes(c.p.contractNumber.toLowerCase()))
          out.push(proj("contract", `the file name does not carry the contract number ${c.p.contractNumber}`));
        const dd = c.s.project.dataDate;
        if (field === "dataDate" && dd !== undefined && ![dd, dd.replace(/-/g, "_"), dd.replace(/-/g, "")].some((x) => name.includes(x)))
          out.push(proj("dataDate", `the file name does not carry the data date ${dd}`));
        if (field === "kind" && !name.includes(c.kind))
          out.push(proj("kind", `the file name does not say ${c.kind}`));
      }
      return { findings: out.map((f) => ({ ...f, severity: "warning" })) };
    },
  },
  {
    id: "SC-03", title: "Progress calculation mode", applies: ["baseline", "update"],
    run: (c) => c.s.project.progressMode === c.p.progressMode ? {} : {
      findings: [{ ...proj("mode", `progress is calculated with ${c.s.project.progressMode}; the specification asks for ${c.p.progressMode}`), severity: "error" }],
    },
  },
  {
    id: "SC-04", title: "Critical path definition", applies: ["baseline", "update"],
    run: (c) => {
      const by = c.input.settings?.criticalBy;
      if (by === undefined) return { skip: "the file's critical path setting is not given" };
      return by === c.p.criticalBy ? {} : {
        findings: [{ ...proj("criticalBy", `critical activities are defined by ${by}; the specification asks for ${c.p.criticalBy}`), severity: "warning" }],
      };
    },
  },
  {
    id: "SC-05", title: "Calendar rules", applies: ["baseline", "update"],
    run: (c) => {
      const out: Partial<Finding>[] = [];
      const def = c.s.project.defaultCalendarId;
      const used = [...new Set([def, ...c.acts.map((a) => a.calendarId)])].sort(cmp);
      const byId = new Map(c.s.calendars.map((k) => [k.id, k]));
      const cal = (id: string, key: string, severity: Severity, message: string): Partial<Finding> =>
        ({ target: "calendar", ref: id, key: `${key} ${id}`, severity, message });
      const hours = byId.get(def)!.hoursPerDay;
      for (const id of used) {
        const k = byId.get(id)!;
        if (c.p.sameHoursPerDay && k.hoursPerDay !== hours)
          out.push(cal(id, "a", "warning", `calendar ${id} works ${k.hoursPerDay} hours a day; the default calendar works ${hours}`));
        if (c.p.projectCalendarsOnly && k.scope !== "project")
          out.push(cal(id, "b", "warning", `calendar ${id} is a ${k.scope} calendar shared from outside the project`));
        if (c.p.singleCalendar && id !== def)
          out.push(cal(id, "c", "error", `calendar ${id} is in use; the specification allows one calendar`));
      }
      if (c.p.calendarNonWorkdays !== null) {
        const k = byId.get(def)!, w = c.cal(def);
        for (const d of c.p.calendarNonWorkdays)
          if (k.workweek.includes(d)) out.push(cal(def, `d ${d}`, "error", `the default calendar works ${d}; the specification makes it a non-work day`));
        for (const h of [...c.p.holidays].sort())
          if (worksOn(w, dayNumber(h))) out.push(cal(def, `d ${h}`, "error", `the default calendar works ${h}, a holiday in the specification`));
      }
      return { findings: out };
    },
  },
  {
    id: "SC-06", title: "Duration and percent-complete settings", applies: ["baseline", "update"],
    run: (c) => ({
      findings: c.acts.flatMap((a) => [
        ...(a.durationType !== c.p.durationType ? [{ ...act(a, `${a.id} uses duration type ${a.durationType}; the specification asks for ${c.p.durationType}`, `${a.id} duration`), severity: "warning" as const }] : []),
        ...(a.percentCompleteType !== c.p.percentCompleteType ? [{ ...act(a, `${a.id} uses ${a.percentCompleteType} percent complete; the specification asks for ${c.p.percentCompleteType}`, `${a.id} percent`), severity: "warning" as const }] : []),
      ]),
    }),
  },
  {
    id: "SC-10", title: "Maximum work activity duration", applies: ["baseline", "update"],
    run: (c) => ({
      findings: c.acts
        .filter((a) => isWork(a) && a.originalDuration > c.p.maxDuration && !inList(c.category(a.id), c.p.exemptCategories)
          && !c.p.durationExemptIds.includes(a.id))
        .map((a) => ({ ...act(a, `${a.id} runs ${a.originalDuration} workdays; the limit is ${c.p.maxDuration}`), severity: "error" })),
    }),
  },
  {
    id: "SC-11", title: "Maximum procurement activity duration", applies: ["baseline", "update"],
    run: (c) => {
      const out: Partial<Finding>[] = [];
      for (const a of c.acts) {
        if (!inList(c.category(a.id), c.p.procurementCategories) || a.originalDuration < 1) continue;
        const w = c.cal(a.calendarId), first = dayNumber(startOf(c, a));
        const days = finishFromN(w, nextWorkdayN(w, first), a.originalDuration) - first + 1;
        if (days > c.p.maxProcurementCalendarDays)
          out.push({ ...act(a, `${a.id} runs ${days} calendar days; the limit is ${c.p.maxProcurementCalendarDays}`), severity: "warning" });
        if (days > c.p.longLeadCalendarDays)
          out.push({ ...act(a, `${a.id} is long lead at ${days} calendar days and should be shown as its own sequence`, `${a.id} long lead`), severity: "info" });
      }
      return { findings: out };
    },
  },
  {
    id: "SC-12", title: "Minimum duration", applies: ["baseline", "update"],
    run: (c) => ({
      findings: c.acts.filter((a) => !isMilestone(a.type) && a.originalDuration < 1)
        .map((a) => ({ ...act(a, `${a.id} has zero duration and is not a milestone`), severity: "error" })),
    }),
  },
  {
    id: "SC-13", title: "Activity count", applies: ["baseline"],
    run: (c) => {
      const range = c.p.activityCountRange;
      if (range === null) return { skip: "the profile sets no activity count range" };
      const n = c.acts.filter((a) => isWork(a) || isMilestone(a.type)).length;
      const metric = { count: n, population: n, text: `${n} activities` };
      return n >= range[0] && n <= range[1] ? { metric } : {
        metric, findings: [{ ...proj("count", `the schedule has ${n} activities; the range is ${range[0]} to ${range[1]}`), severity: "warning" }],
      };
    },
  },
  {
    id: "SC-14", title: "Activity names", applies: ["baseline", "update"],
    run: (c) => {
      const out: Partial<Finding>[] = [];
      const seen = new Map<string, Activity[]>();
      for (const a of c.acts) {
        if (!isMilestone(a.type) && /^\s*(start|continue|complete|completion)(\s*[-#]?\s*\d+)?\s*$/i.test(a.name))
          out.push({ ...act(a, `${a.id} is named only "${a.name.trim()}"`, `${a.id} a`), severity: "error" });
        if (a.name.length > c.p.nameLength)
          out.push({ ...act(a, `${a.id} name runs ${a.name.length} characters; check the first ${c.p.nameLength} read alone`, `${a.id} b`), severity: "warning" });
        const k = `${a.wbsId}\u0000${a.name.trim().toLowerCase()}`;
        seen.set(k, [...(seen.get(k) ?? []), a]);
      }
      for (const group of seen.values())
        if (group.length > 1)
          for (const a of group)
            out.push({ ...act(a, `${a.id} shares its name with ${group.filter((x) => x !== a).map((x) => x.id).join(", ")} under WBS ${a.wbsId}`, `${a.id} c`), severity: "warning" });
      return { findings: out };
    },
  },
  {
    id: "SC-15", title: "Activity id length and form", applies: ["baseline", "update"],
    run: (c) => ({
      findings: c.acts.filter((a) => a.id.length > c.p.idLength || !/^[A-Za-z0-9.-]+$/.test(a.id))
        .map((a) => ({ ...act(a, a.id.length > c.p.idLength ? `${a.id} is ${a.id.length} characters; the limit is ${c.p.idLength}` : `${a.id} has characters other than letters, digits, hyphen and period`), severity: "warning" })),
    }),
  },
  {
    id: "SC-16", title: "Required activity codes", applies: ["baseline", "update"],
    run: (c) => {
      const out: Partial<Finding>[] = [];
      for (const key of c.p.requiredCodeTypes) {
        const severity: Severity = norm(key) === norm(c.p.bidItemCodeType) && c.p.costLoaded && !c.p.off.includes("SC-30") ? "error" : "warning";
        const has = c.acts.filter((a) => a.type !== "wbsSummary").map((a) => [a, c.codeValue(key, a.id)] as const);
        if (has[0]?.[1] === null) { out.push({ target: "item", ref: key, key: `type ${key}`, severity, message: `the schedule has no ${key} code` }); continue; }
        for (const [a, values] of has) {
          if (values!.length === 0) out.push({ ...act(a, `${a.id} has no ${key} code`, `${a.id} ${key}`), severity });
          else if (values!.length > 1) out.push({ ...act(a, `${a.id} has ${values!.length} ${key} codes`, `${a.id} ${key}`), severity });
        }
      }
      return { findings: out };
    },
  },
  {
    id: "SC-17", title: "Required milestones", applies: ["baseline", "update"],
    run: (c) => {
      const out: Partial<Finding>[] = [];
      const net = c.acts.filter(isNetwork);
      if (net.length > 0) {
        const first = net.reduce((m, a) => (startOf(c, a) < m ? startOf(c, a) : m), startOf(c, net[0]!));
        const firsts = net.filter((a) => startOf(c, a) === first && a.type === "startMilestone");
        if (firsts.length === 0) out.push(proj("a", `the first activity is not a start milestone`));
        else if (c.p.contractStart !== null && first !== c.p.contractStart)
          out.push({ ...act(firsts[0]!, `${firsts[0]!.id} starts ${first}; the contract starts ${c.p.contractStart}`, "a") });
        const last = net.reduce((m, a) => (finishOf(c, a) > m ? finishOf(c, a) : m), finishOf(c, net[0]!));
        if (!net.some((a) => finishOf(c, a) === last && a.type === "finishMilestone"))
          out.push(proj("b", `the last activity is not a finish milestone`));
      }
      for (const d of [...c.p.interimDates].sort((x, y) => cmp(x.date, y.date) || cmp(x.name, y.name))) {
        const ms = d.activityId !== undefined
          ? c.acts.filter((a) => a.id === d.activityId && isMilestone(a.type))
          : c.acts.filter((a) => isMilestone(a.type) && (constraintsOf(a).some((k) => k.date === d.date) || startOf(c, a) === d.date || finishOf(c, a) === d.date));
        if (ms.length === 0) out.push({ target: "item", ref: d.name, key: `c ${d.name}`, message: `no milestone carries the contract date ${d.name} (${d.date})` });
      }
      if (c.kind === "baseline" && c.p.contractStart !== null && c.s.project.dataDate !== c.p.contractStart)
        out.push(proj("d", `the baseline data date is ${c.s.project.dataDate ?? "not set"}; the contract starts ${c.p.contractStart}`));
      return { findings: out.map((f) => ({ ...f, severity: "error" })) };
    },
  },
  {
    id: "SC-18", title: "Long-lead procurement shown", applies: ["baseline"],
    run: (c) => {
      if (c.p.longLeadItems.length === 0) return { skip: "the profile lists no long-lead items" };
      const out: Partial<Finding>[] = [];
      for (const item of [...c.p.longLeadItems].sort((x, y) => cmp(x.name, y.name))) {
        const f = { target: "item" as const, ref: item.name, key: item.name, severity: "warning" as const };
        if (!c.dates.has(item.installActivityId)) { out.push({ ...f, message: `${item.name}: the installing activity ${item.installActivityId} is not in the schedule` }); continue; }
        const seen = new Set<string>(), stack = [item.installActivityId];
        let found = false;
        while (stack.length && !found) {
          for (const r of c.preds.get(stack.pop()!) ?? []) {
            if (seen.has(r.predId)) continue;
            seen.add(r.predId);
            if (inList(c.category(r.predId), c.p.procurementCategories)) found = true;
            stack.push(r.predId);
          }
        }
        if (!found) out.push({ ...f, activityId: item.installActivityId, message: `${item.name}: no procurement activity leads to ${item.installActivityId}` });
      }
      return { findings: out };
    },
  },
  {
    id: "SC-20", title: "Open ends", applies: ["baseline", "update"],
    run: (c) => {
      const out: Partial<Finding>[] = [];
      for (const a of c.acts) {
        if (!isNetwork(a) || (c.kind === "update" && complete(c, a)) || c.p.openEndExemptIds.includes(a.id)) continue;
        if (a !== c.startMilestone && !(c.preds.get(a.id)?.length))
          out.push({ ...act(a, `${a.id} has no predecessor`, `${a.id} predecessor`), severity: "error" });
        if (a !== c.finishMilestone && !(c.succs.get(a.id)?.length))
          out.push({ ...act(a, `${a.id} has no successor`, `${a.id} successor`), severity: "error" });
      }
      return { findings: out };
    },
  },
  {
    id: "SC-21", title: "Dangling activities", applies: ["baseline", "update"],
    run: (c) => {
      const out: Partial<Finding>[] = [];
      for (const a of c.acts) {
        if (!isNetwork(a) || isMilestone(a.type) || (c.kind === "update" && complete(c, a))) continue;
        const ps = c.preds.get(a.id) ?? [], ss = c.succs.get(a.id) ?? [];
        if (ps.length && !ps.some((r) => r.type === "FS" || r.type === "SS"))
          out.push({ ...act(a, `${a.id} has no finish-to-start or start-to-start predecessor, so its start is open`, `${a.id} start`), severity: "error" });
        if (ss.length && !ss.some((r) => r.type === "FS" || r.type === "FF"))
          out.push({ ...act(a, `${a.id} has no finish-to-start or finish-to-finish successor, so its finish is open`, `${a.id} finish`), severity: "error" });
      }
      return { findings: out };
    },
  },
  {
    id: "SC-22", title: "Relationship types allowed", applies: ["baseline", "update"],
    run: (c) => ({
      findings: c.s.relationships.filter((r) => !c.p.allowedRelationshipTypes.includes(r.type))
        .map((r) => ({ ...link(r, `${relKey(r)} is a ${r.type} link; the specification allows ${c.p.allowedRelationshipTypes.join(", ")}`), severity: "error" })),
    }),
  },
  {
    id: "SC-23", title: "Leads (negative lags)", applies: ["baseline", "update"],
    run: (c) => ({
      findings: c.s.relationships.filter((r) => r.lag < 0)
        .map((r) => ({ ...link(r, `${relKey(r)} has a lead of ${-r.lag} workdays`), severity: "error" })),
    }),
  },
  {
    id: "SC-24", title: "Positive lags", applies: ["baseline", "update"],
    run: (c) => {
      const approved = new Set(c.p.approvedLags.map(relKey));
      const lags = c.s.relationships.filter((r) => r.lag > 0);
      if (c.p.lagMode === "none")
        return { findings: lags.map((r) => ({ ...link(r, `${relKey(r)} has a lag of ${r.lag} workdays; model the wait as an activity`), severity: "error" })) };
      if (c.p.lagMode === "approval")
        return { findings: lags.filter((r) => !approved.has(relKey(r))).map((r) => ({ ...link(r, `${relKey(r)} has a lag of ${r.lag} workdays that is not approved`), severity: "warning" })) };
      return { findings: lags.filter((r) => r.lag > c.p.lagLimit).map((r) => ({ ...link(r, `${relKey(r)} has a lag of ${r.lag} workdays; the limit is ${c.p.lagLimit}`), severity: "warning" })) };
    },
  },
  {
    id: "SC-25", title: "Constraints limited to contract dates", applies: ["baseline", "update"],
    run: (c) => {
      const contract = new Set([c.p.contractStart, c.p.contractCompletion, ...c.p.interimDates.map((d) => d.date)].filter((d) => d !== null));
      const out: Partial<Finding>[] = [];
      for (const a of c.acts)
        for (const k of constraintsOf(a)) {
          if (k.type === "asLateAsPossible") { out.push(act(a, `${a.id} is held as late as possible, a zero-float constraint`, `${a.id} b ${k.type}`)); continue; }
          if (!contract.has(k.date!)) out.push(act(a, `${a.id} has a ${k.type} constraint on ${k.date}, which is not a contract date`, `${a.id} a ${k.type}`));
          if ((k.type === "mandatoryStart" || k.type === "mandatoryFinish") && !(k.type === "mandatoryStart" && a === c.startMilestone))
            out.push(act(a, `${a.id} has a ${k.type} constraint, which overrides logic`, `${a.id} c ${k.type}`));
        }
      return { findings: out.map((f) => ({ ...f, severity: "error" })) };
    },
  },
  {
    id: "SC-26", title: "Contract finish shows float", applies: ["baseline", "update"],
    run: (c) => {
      const out: Partial<Finding>[] = [];
      const fm = c.finishMilestone, want = c.p.contractCompletion;
      const limits = (d: string | undefined) => d !== undefined && (want === null || d === want);
      if (fm === null) out.push(proj("milestone", `the schedule has no finish milestone to carry the contract completion date`));
      else if (!constraintsOf(fm).some((k) => (k.type === "finishOnOrBefore" || k.type === "finishOn" || k.type === "mandatoryFinish") && limits(k.date))
        && !limits(c.s.project.mustFinishBy))
        out.push(act(fm, `${fm.id} does not carry the contract completion date${want ? ` ${want}` : ""} as a late-finish limit`));
      if (c.p.ownerFloatActivityId !== null && !c.dates.has(c.p.ownerFloatActivityId))
        out.push(proj("float", `the owner float activity ${c.p.ownerFloatActivityId} is not in the schedule`));
      return { findings: out.map((f) => ({ ...f, severity: "error" })) };
    },
  },
  {
    id: "SC-27", title: "Baseline within contract time", applies: ["baseline"],
    run: (c) => {
      if (c.p.contractCompletion === null) return { skip: "the profile sets no contract completion date" };
      return c.cpm.earlyFinish <= c.p.contractCompletion ? {} : {
        findings: [{ ...proj("finish", `the baseline finishes ${c.cpm.earlyFinish}, after the contract completion date ${c.p.contractCompletion}`), severity: "error" }],
      };
    },
  },
  {
    id: "SC-28", title: "Critical and near-critical share", applies: ["baseline"],
    run: (c) => {
      const open = c.acts.filter((a) => isNetwork(a) && !complete(c, a));
      if (open.length === 0) return { skip: "no incomplete activities" };
      const near = open.filter((a) => c.dates.get(a.id)!.totalFloat! <= c.p.nearCriticalFloat).length;
      const metric = { count: near, population: open.length, text: percentText(near, open.length) };
      return near * 100 <= c.p.nearCriticalSharePercent * open.length ? { metric } : {
        metric,
        findings: [{ ...proj("share", `${metric.text} of incomplete activities have ${c.p.nearCriticalFloat} workdays of float or less; the limit is ${c.p.nearCriticalSharePercent}%`), severity: "warning", metric }],
      };
    },
  },
  {
    id: "SC-29", title: "Soft constraints listed for review", applies: ["baseline", "update"],
    run: (c) => {
      const byId = new Map(c.acts.map((a) => [a.id, a]));
      const found = softConstraints(c.s, c.cpm).map((k) => {
        const held = k.kept === null ? "it is complete"
          : k.kept ? (k.drives ? "the early dates keep it and it sets them" : "the early dates keep it")
          : `the early ${k.type.startsWith("start") ? "start" : "finish"} ${k.early} does not keep it`;
        return {
          ...act(byId.get(k.activityId)!, `${k.activityId} has a ${k.label} constraint on ${k.date}${k.slot === "secondary" ? " (secondary)" : ""}; ${held}`, `${k.activityId} ${k.slot} ${k.type}`),
          severity: "info" as Severity,
        };
      });
      return { findings: found, failed: false };
    },
  },
  {
    id: "SC-30", title: "Cost total equals contract value", applies: ["baseline", "update"],
    run: (c) => {
      if (!c.p.costLoaded) return { skip: "the schedule is not cost-loaded" };
      if (c.p.contractValue === null) return { skip: "the profile sets no contract value" };
      const total = [...c.cost.values()].reduce((x, y) => x + y, 0);
      const diff = total - c.p.contractValue;
      return diff === 0 ? {} : {
        findings: [{ ...proj("total", `the schedule carries ${total} cents; the contract value is ${c.p.contractValue} cents, a difference of ${diff}`), severity: "error" }],
      };
    },
  },
  {
    id: "SC-31", title: "Cost per bid item equals bid value", applies: ["baseline", "update"],
    run: (c) => {
      if (c.p.bidItems.length === 0) return { skip: "the profile lists no bid items" };
      const out: Partial<Finding>[] = [];
      const sums = new Map<string, number>();
      for (const a of c.acts) {
        const cost = c.cost.get(a.id) ?? 0;
        const items = c.codeValue(c.p.bidItemCodeType, a.id) ?? [];
        if (items.length === 0) { if (cost !== 0) out.push(act(a, `${a.id} carries ${cost} cents and no bid item`)); continue; }
        sums.set(items[0]!, (sums.get(items[0]!) ?? 0) + cost);
      }
      for (const item of [...c.p.bidItems].sort((x, y) => cmp(x.code, y.code))) {
        const sum = sums.get(norm(item.code)) ?? 0;
        if (sum !== item.valueCents)
          out.push({ target: "item", ref: item.code, key: `item ${item.code}`, message: `bid item ${item.code} carries ${sum} cents; its value is ${item.valueCents}, a difference of ${sum - item.valueCents}` });
      }
      return { findings: out.map((f) => ({ ...f, severity: "error" })) };
    },
  },
  {
    id: "SC-32", title: "No negative cost", applies: ["baseline", "update"],
    run: (c) => ({
      findings: c.acts.filter((a) => (c.cost.get(a.id) ?? 0) < 0 && !inList(c.category(a.id), c.p.negativeCostCategories))
        .map((a) => ({ ...act(a, `${a.id} carries a negative cost of ${c.cost.get(a.id)} cents`), severity: "error" })),
    }),
  },
  {
    id: "SC-33", title: "Activities that must not carry cost", applies: ["baseline", "update"],
    run: (c) => ({
      findings: c.acts.filter((a) => (c.cost.get(a.id) ?? 0) !== 0 && inList(c.category(a.id), c.p.costFreeCategories) && !c.p.costFreeExemptIds.includes(a.id))
        .map((a) => ({ ...act(a, `${a.id} carries ${c.cost.get(a.id)} cents in a category that must carry none`), severity: "error" })),
    }),
  },
  {
    id: "SC-34", title: "Work activities carry cost", applies: ["baseline"],
    run: (c) => {
      if (!c.p.costLoaded) return { skip: "the schedule is not cost-loaded" };
      return {
        findings: c.acts.filter((a) => isWork(a) && (c.cost.get(a.id) ?? 0) === 0 && !inList(c.category(a.id), c.p.costFreeCategories))
          .map((a) => ({ ...act(a, `${a.id} is a work activity with no cost`), severity: "warning" })),
      };
    },
  },
  {
    id: "SC-35", title: "Front-end loading", applies: ["baseline"],
    run: (c) => {
      const s0 = dayNumber(c.s.project.dataDate ?? c.s.project.start), f0 = dayNumber(c.cpm.earlyFinish);
      const len = f0 - s0 + 1;
      const inQuarter = (n: number) => (n - s0) * 4 < len;
      let costAll = 0, costQ = 0, workAll = 0, workQ = 0;
      for (const a of c.acts) {
        if (!isWork(a)) continue;
        const days = spreadDays(c.cal(a.calendarId), dayNumber(startOf(c, a)), dayNumber(finishOf(c, a)));
        const parts = spreadEvenly(c.cost.get(a.id) ?? 0, days.length);
        days.forEach((n, i) => {
          workAll++; costAll += parts[i]!;
          if (inQuarter(n)) { workQ++; costQ += parts[i]!; }
        });
      }
      if (costAll <= 0 || workAll === 0) return { skip: "the schedule carries no cost on work activities" };
      const metric = { count: costQ, population: costAll, text: `cost ${percentText(costQ, costAll)}, work ${percentText(workQ, workAll)}` };
      // cost share > limit x work share, on whole numbers: costQ / costAll > (tenths / 10) * workQ / workAll.
      return costQ * workAll * 10 <= c.p.frontLoadTenths * workQ * costAll ? { metric } : {
        metric,
        findings: [{ ...proj("quarter", `the first quarter earns ${percentText(costQ, costAll)} of the cost and holds ${percentText(workQ, workAll)} of the work days; review the cost loading`), severity: "warning", metric }],
      };
    },
  },
  {
    id: "SC-36", title: "Closeout activities carry cost", applies: ["baseline"],
    run: (c) => {
      if (c.p.closeoutShares.length === 0) return { skip: "the profile lists no closeout shares" };
      if (c.p.contractValue === null) return { skip: "the profile sets no contract value" };
      const out: Partial<Finding>[] = [];
      for (const k of [...c.p.closeoutShares].sort((x, y) => cmp(x.activityId, y.activityId))) {
        const cost = c.cost.get(k.activityId) ?? 0;
        if (!c.dates.has(k.activityId))
          out.push({ target: "item", ref: k.activityId, key: k.activityId, message: `the closeout activity ${k.activityId} is not in the schedule` });
        else if (cost * 10000 < k.basisPoints * c.p.contractValue)
          out.push({ target: "activity", activityId: k.activityId, key: k.activityId, message: `${k.activityId} carries ${cost} cents, under ${k.basisPoints / 100}% of the contract value` });
      }
      return { findings: out.map((f) => ({ ...f, severity: "warning" })) };
    },
  },
  {
    id: "SC-40", title: "Update cycle", applies: ["update"],
    run: (c) => {
      const dd = c.s.project.dataDate;
      if (dd === undefined) return { skip: "the schedule has no data date" };
      const out: Partial<Finding>[] = [];
      const series = [...new Set([...(c.input.priorDataDates ?? []), ...(c.input.previous?.project.dataDate ? [c.input.previous.project.dataDate] : []), dd])].sort();
      const { unit, count } = c.p.updateCycle;
      for (let i = 1; i < series.length; i++) {
        const a = series[i - 1]!, b = series[i]!;
        const latest = unit === "month" ? addMonths(a, count) : null;
        const over = latest !== null ? b > latest : dayNumber(b) - dayNumber(a) > count;
        if (over) out.push({ ...proj(`gap ${a}`, `the update after ${a} has data date ${b}, more than ${count} ${unit}${count === 1 ? "" : "s"} later; a period is missing`), severity: "error" });
      }
      if (c.p.dataDateDay !== null && Number(dd.slice(8, 10)) !== c.p.dataDateDay)
        out.push({ ...proj("day", `the data date ${dd} is not on day ${c.p.dataDateDay} of the month`), severity: "warning" });
      return { findings: out };
    },
  },
  {
    id: "SC-41", title: "Invalid dates", applies: ["update"],
    run: (c) => {
      const dd = c.s.project.dataDate;
      if (dd === undefined) return { skip: "the schedule has no data date" };
      return { findings: invalidDates(c, c.acts, dd).map((f) => ({ ...f, severity: "error" })) };
    },
  },
  {
    id: "SC-42", title: "Out-of-sequence progress", applies: ["update"],
    run: (c) => ({
      findings: c.cpm.outOfSequence.map((o) => {
        const r = c.s.relationships.find((x) => x.predId === o.predId && x.succId === o.activityId && x.type === o.type)!;
        return { ...link(r, `${o.activityId} progressed before its link from ${o.predId} (${o.type} ${o.lag}) was met`), severity: c.p.outOfSequence === "forbid" ? "error" : "warning" };
      }),
    }),
  },
  {
    id: "SC-43", title: "Unstarted remaining duration", applies: ["update"],
    run: (c) => ({
      findings: c.acts.filter((a) => a.actualStart === undefined && remainingDurationOf(a) !== a.originalDuration)
        .map((a) => ({ ...act(a, `${a.id} has not started and its remaining duration ${remainingDurationOf(a)} differs from its original ${a.originalDuration}`), severity: "error" })),
    }),
  },
  {
    id: "SC-44", title: "Changes since the previous schedule", applies: ["update"],
    run: (c) => {
      const changes = c.changes();
      if (changes === null) return { skip: "no previous schedule" };
      const approved = new Set(c.p.approvedChanges);
      return {
        findings: changes.filter((k) => !approved.has(k.key)).map((k) => ({
          target: k.relationship ? "relationship" : "activity", activityId: k.activityId,
          relationship: k.relationship ? rel(k.relationship) : null, key: k.key, message: k.message, severity: "warning",
        })),
      };
    },
  },
  {
    id: "SC-45", title: "Revision trigger", applies: ["update"],
    run: (c) => {
      const dd = c.s.project.dataDate;
      if (dd === undefined) return { skip: "the schedule has no data date" };
      const w = c.cal(c.s.project.defaultCalendarId);
      const remaining = countWorkdaysN(w, dayNumber(dd), dayNumber(c.cpm.earlyFinish) + 1);
      const limit = c.p.slipPercent === null ? c.p.slipLimit : Math.min(c.p.slipLimit, Math.floor((c.p.slipPercent * remaining) / 100));
      const out: Partial<Finding>[] = [];
      const test = (name: string, contract: string, forecast: string, activityId: string | null) => {
        const slip = countWorkdaysN(w, dayNumber(contract) + 1, dayNumber(forecast) + 1);
        if (slip > limit)
          out.push({ target: activityId ? "activity" : "project", activityId, key: name, severity: "warning",
            message: `${name} is forecast ${forecast}, ${slip} workdays past the contract date ${contract}; the limit is ${limit}, so a revised schedule or recovery plan is due` });
      };
      if (c.p.contractCompletion !== null) test("completion", c.p.contractCompletion, c.finishMilestone ? finishOf(c, c.finishMilestone) : c.cpm.earlyFinish, c.finishMilestone?.id ?? null);
      for (const d of [...c.p.interimDates].sort((x, y) => cmp(x.name, y.name)))
        if (d.activityId !== undefined && c.dates.has(d.activityId)) {
          const a = c.acts.find((x) => x.id === d.activityId)!;
          test(d.name, d.date, finishOf(c, a), a.id);
        }
      return { findings: out };
    },
  },
  {
    id: "SC-50", title: "Narrative report present and complete", applies: ["baseline", "update"],
    run: (c) => {
      const sub = c.input.submission;
      if (!sub) return { skip: "no submission record" };
      const sections = c.kind === "baseline" ? c.p.narrativeSections.baseline : c.p.narrativeSections.update;
      const n = sub.narrative;
      if (!n) return { findings: [{ ...proj("narrative", `the submission carries no narrative`), severity: "error" }] };
      const out: Partial<Finding>[] = [];
      const want = new Map<number, string[]>();
      const dd = c.s.project.dataDate;
      const prevDd = c.input.previous?.project.dataDate ?? [...(c.input.priorDataDates ?? [])].sort().at(-1);
      if (dd !== undefined && prevDd !== undefined)
        want.set(1, c.acts.filter((a) => [a.actualStart, a.actualFinish].some((x) => x !== undefined && x >= prevDd && x < dd)).map((a) => a.id));
      want.set(3, c.float().longestPath.filter((id) => c.dates.get(id)!.status !== "complete"));
      const ch = c.changes();
      if (ch !== null) want.set(6, [...new Set(ch.map((k) => k.activityId))].sort(cmp));
      want.set(7, [...new Set(c.cpm.outOfSequence.map((o) => o.activityId))].sort(cmp));
      for (const sec of [...sections].sort((x, y) => x - y)) {
        const text = n[sec];
        if (text === undefined || text.trim() === "") { out.push({ ...proj(`section ${sec}`, `narrative section ${sec} is missing or empty`), severity: "warning" }); continue; }
        for (const id of want.get(sec) ?? [])
          if (!namesId(text, id))
            out.push({ target: "activity", activityId: id, key: `section ${sec} ${id}`, severity: "warning", message: `narrative section ${sec} does not name ${id}` });
      }
      return { findings: out };
    },
  },
  // The project's own requirements: contract times, work days and hours, work windows, listed items.
  {
    id: "SC-60", title: "Contract times met", applies: ["baseline", "update"],
    run: (c) => {
      if (c.p.contractTimes.length === 0) return { skip: "the profile sets no contract times" };
      const start = c.p.contractStart ?? (c.startMilestone ? startOf(c, c.startMilestone) : c.s.project.start);
      const substantial = milestoneFor(c, { milestone: "substantial", name: "Substantial Completion", activityId: c.p.contractTimes.find((t) => t.milestone === "substantial")?.activityId ?? null });
      const out: Partial<Finding>[] = [];
      for (const t of [...c.p.contractTimes].sort((x, y) => cmp(x.ref, y.ref))) {
        const f = { target: "item" as const, ref: t.ref, key: t.ref, severity: "error" as const };
        const ms = milestoneFor(c, t);
        if (ms === null) { out.push({ ...f, message: `no milestone carries ${t.name} (${t.ref})` }); continue; }
        if (t.from === "substantial" && substantial === null) { out.push({ ...f, message: `${t.name} counts from Substantial Completion, which no milestone carries` }); continue; }
        const base = dayNumber(t.from === "start" ? start : finishOf(c, substantial!)) + (t.from === "start" ? 0 : 1);
        let end: number;
        if (t.dayKind === "calendar") end = base + t.days - 1;
        else { const k = c.cal(c.s.project.defaultCalendarId); end = finishFromN(k, nextWorkdayN(k, base), t.days); }
        const forecast = finishOf(c, ms), allowed = dateOf(end);
        const g = { ...f, target: "activity" as const, activityId: ms.id };
        if (forecast <= allowed) { out.push({ ...g, severity: "info", message: `${ms.id} ${t.name} is forecast ${forecast}, within the contract time ending ${allowed}` }); continue; }
        const late = dayNumber(forecast) - end;
        const ld = t.ldCentsPerDay !== null ? `; liquidated damages at ${moneyText(t.ldCentsPerDay)} a day come to ${moneyText(late * t.ldCentsPerDay)}` : "";
        out.push({ ...g, message: `${ms.id} ${t.name} is forecast ${forecast}, ${late} calendar days after the contract time ends ${allowed}${ld}` });
      }
      return { findings: out };
    },
  },
  {
    id: "SC-61", title: "Work days and hours", applies: ["baseline", "update"],
    run: (c) => {
      const { workDays, workHours } = c.p;
      if (workDays === null && workHours === null) return { skip: "the profile sets no work days or hours" };
      const out: Partial<Finding>[] = [];
      const used = [...new Set(c.acts.filter(isNetwork).map((a) => a.calendarId ?? c.s.project.defaultCalendarId))].sort(cmp);
      for (const id of used) {
        const k = c.cal(id);
        if (workDays !== null)
          WEEKDAYS.forEach((d, i) => {
            if (k.week[i] && !workDays.days.includes(d))
              out.push({ target: "calendar", ref: id, key: `${id} ${d}`, severity: "error", message: `calendar ${id} works on ${d}; the specification (${workDays.ref}) allows ${workDays.days.join(", ")}` });
          });
        if (workHours !== null) {
          const span = minutes(workHours.end) - minutes(workHours.start);
          if (k.hoursPerDay * 60 > span)
            out.push({ target: "calendar", ref: id, key: `${id} hours`, severity: "warning", message: `calendar ${id} works ${k.hoursPerDay} hours a day; the specification (${workHours.ref}) allows ${workHours.start} to ${workHours.end}` });
        }
      }
      return { findings: out };
    },
  },
  {
    id: "SC-62", title: "Work windows and shutdown limits", applies: ["baseline", "update"],
    run: (c) => {
      if (c.p.workWindows.length === 0 && c.p.shutdownLimits.length === 0) return { skip: "the profile sets no work windows or shutdown limits" };
      const out: Partial<Finding>[] = [];
      for (const w of [...c.p.workWindows].sort((x, y) => cmp(x.ref, y.ref))) {
        const acts = matching(c, w.keywords);
        if (acts.length === 0) { out.push({ target: "item", ref: w.ref, key: w.ref, severity: "warning", message: `no activity name holds "${w.keywords.join(" ")}" for the ${w.name} (${w.ref})` }); continue; }
        const inside = (md: string) => (w.from <= w.to ? md >= w.from && md <= w.to : md >= w.from || md <= w.to);
        for (const a of acts.filter((x) => !complete(c, x))) {
          const s = startOf(c, a), f = finishOf(c, a);
          for (let n = dayNumber(s); n <= dayNumber(f); n++) {
            if (inside(dateOf(n).slice(5)) === (w.mode === "inside")) continue;
            out.push({ ...act(a, `${a.id} runs ${s} to ${f}, ${w.mode === "inside" ? "outside" : "inside"} the ${w.name} (${w.from} to ${w.to}) on ${dateOf(n)}`, `${w.ref} ${a.id}`), severity: "error" });
            break;
          }
        }
      }
      for (const l of [...c.p.shutdownLimits].sort((x, y) => cmp(x.ref, y.ref))) {
        const acts = matching(c, l.keywords);
        if (acts.length === 0) { out.push({ target: "item", ref: l.ref, key: l.ref, severity: "warning", message: `no activity name holds "${l.keywords.join(" ")}" for the ${l.name} (${l.ref})` }); continue; }
        for (const a of acts) {
          const hours = a.originalDuration * c.cal(a.calendarId ?? c.s.project.defaultCalendarId).hoursPerDay;
          if (hours > l.maxHours) out.push({ ...act(a, `${a.id} lasts ${hours} hours; the ${l.name} (${l.ref}) is ${l.maxHours} hours`, `${l.ref} ${a.id}`), severity: "error" });
        }
      }
      return { findings: out };
    },
  },
  {
    id: "SC-63", title: "Owner-furnished items shown", applies: ["baseline", "update"],
    run: (c) => (c.p.ownerFurnished.length === 0 ? { skip: "the profile lists no owner-furnished items" } : { findings: listedItems(c, c.p.ownerFurnished, "owner-furnished") }),
  },
  {
    id: "SC-64", title: "Long-lead submittals shown", applies: ["baseline", "update"],
    run: (c) => (c.p.longLeadSubmittals.length === 0 ? { skip: "the profile lists no long-lead submittals" } : { findings: listedItems(c, c.p.longLeadSubmittals, "long-lead") }),
  },
  // DCMA 14 points (D1 section 4).
  {
    id: "DC-01", title: "Logic", applies: ["baseline", "update"],
    run: (c) => {
      const pop = dcmaPopulation(c);
      const miss = pop.filter((a) => !(c.preds.get(a.id)?.length) || !(c.succs.get(a.id)?.length));
      return dcmaRatio(c, miss.length, pop.length, c.p.dcmaLimitPercent, miss.map((a) => {
        const what = [!(c.preds.get(a.id)?.length) && "a predecessor", !(c.succs.get(a.id)?.length) && "a successor"].filter(Boolean).join(" and ");
        return act(a, `${a.id} is missing ${what}`);
      }));
    },
  },
  {
    id: "DC-02", title: "Leads", applies: ["baseline", "update"],
    run: (c) => {
      const links = dcmaLinks(c), hit = links.filter((r) => r.lag < 0);
      return dcmaRatio(c, hit.length, links.length, 0, hit.map((r) => link(r, `${relKey(r)} has a lead of ${-r.lag} workdays`)));
    },
  },
  {
    id: "DC-03", title: "Lags", applies: ["baseline", "update"],
    run: (c) => {
      const links = dcmaLinks(c), hit = links.filter((r) => r.lag > 0);
      return dcmaRatio(c, hit.length, links.length, c.p.dcmaLimitPercent, hit.map((r) => link(r, `${relKey(r)} has a lag of ${r.lag} workdays`)));
    },
  },
  {
    id: "DC-04", title: "Relationship types", applies: ["baseline", "update"],
    run: (c) => {
      const links = dcmaLinks(c);
      const n = (t: RelationshipType) => links.filter((r) => r.type === t).length;
      const counts = RELATIONSHIP_TYPES.filter((t) => t !== "FS").map((t) => `${t} ${n(t)}`).join(", ");
      return dcmaRatio(c, n("FS"), links.length, c.p.dcmaFsPercent,
        links.filter((r) => r.type !== "FS").map((r) => link(r, `${relKey(r)} is a ${r.type} link`)), ` finish-to-start (${counts})`, true);
    },
  },
  {
    id: "DC-05", title: "Hard constraints", applies: ["baseline", "update"],
    run: (c) => {
      const pop = dcmaPopulation(c);
      const hit = pop.filter((a) => constraintsOf(a).some((k) => HARD.includes(k.type)));
      return dcmaRatio(c, hit.length, pop.length, c.p.dcmaLimitPercent,
        hit.map((a) => act(a, `${a.id} has a hard constraint (${constraintsOf(a).filter((k) => HARD.includes(k.type)).map((k) => k.type).join(", ")})`)));
    },
  },
  {
    id: "DC-06", title: "High float", applies: ["baseline", "update"],
    run: (c) => {
      const pop = dcmaPopulation(c);
      const hit = pop.filter((a) => c.dates.get(a.id)!.totalFloat! > c.p.dcmaHighFloat);
      return dcmaRatio(c, hit.length, pop.length, c.p.dcmaLimitPercent,
        hit.map((a) => act(a, `${a.id} has ${c.dates.get(a.id)!.totalFloat} workdays of total float, over ${c.p.dcmaHighFloat}`)));
    },
  },
  {
    id: "DC-07", title: "Negative float", applies: ["baseline", "update"],
    run: (c) => {
      const pop = dcmaPopulation(c);
      const hit = pop.filter((a) => c.dates.get(a.id)!.totalFloat! < 0);
      return dcmaRatio(c, hit.length, pop.length, 0, hit.map((a) => act(a, `${a.id} has ${c.dates.get(a.id)!.totalFloat} workdays of total float`)));
    },
  },
  {
    id: "DC-08", title: "High duration", applies: ["baseline", "update"],
    run: (c) => {
      const pop = dcmaPopulation(c);
      const base = c.baseline();
      const hit = pop.filter((a) => {
        const b = base ? base.get(a.id) : { start: startOf(c, a), duration: a.originalDuration };
        if (!b) return false;
        return b.duration > c.p.dcmaHighDuration && (c.p.detailPlanningEnd === null || b.start <= c.p.detailPlanningEnd);
      });
      return dcmaRatio(c, hit.length, pop.length, c.p.dcmaLimitPercent,
        hit.map((a) => act(a, `${a.id} has a baseline duration of ${base ? base.get(a.id)!.duration : a.originalDuration} workdays, over ${c.p.dcmaHighDuration}`)));
    },
  },
  {
    id: "DC-09", title: "Invalid dates", applies: ["update"],
    run: (c) => {
      const dd = c.s.project.dataDate;
      if (dd === undefined) return { skip: "the schedule has no data date" };
      const pop = dcmaPopulation(c);
      const items = invalidDates(c, pop, dd);
      const count = new Set(items.map((f) => f.activityId)).size;
      return dcmaRatio(c, count, pop.length, 0, items);
    },
  },
  {
    id: "DC-10", title: "Resources", applies: ["baseline", "update"],
    run: (c) => {
      if (![...c.cost.values(), ...c.units.values()].some((x) => x !== 0)) return { skip: "the schedule carries no cost or hours" };
      const pop = dcmaPopulation(c);
      const hit = pop.filter((a) => (c.cost.get(a.id) ?? 0) === 0 && (c.units.get(a.id) ?? 0) === 0);
      return dcmaRatio(c, hit.length, pop.length, 0, hit.map((a) => act(a, `${a.id} has no cost or hours assigned`)));
    },
  },
  {
    id: "DC-11", title: "Missed tasks", applies: ["update"],
    run: (c) => {
      const dd = c.s.project.dataDate, base = c.baseline();
      if (dd === undefined) return { skip: "the schedule has no data date" };
      if (base === null) return { skip: "no baseline" };
      const due = c.acts.filter((a) => isNetwork(a) && !isMilestone(a.type) && a.originalDuration > 0 && base.has(a.id) && base.get(a.id)!.finish < dd);
      const hit = due.filter((a) => finishOf(c, a) > base.get(a.id)!.finish);
      return dcmaRatio(c, hit.length, due.length, c.p.dcmaLimitPercent,
        hit.map((a) => act(a, `${a.id} was due by ${base.get(a.id)!.finish} and ${complete(c, a) ? "finished" : "is forecast to finish"} ${finishOf(c, a)}`)));
    },
  },
  {
    id: "DC-12", title: "Critical path test", applies: ["baseline", "update"],
    run: (c) => {
      const byId = new Map(c.acts.map((a) => [a.id, a]));
      const id = c.float().longestPath.find((x) => c.dates.get(x)!.status !== "complete" && isWork(byId.get(x)!));
      if (id === undefined) return { skip: "no incomplete work activity on the critical path" };
      const a = byId.get(id)!, delay = c.p.criticalPathTestDelay;
      const started = c.dates.get(id)!.status === "inProgress";
      const delayed: Activity = started
        ? { ...a, remainingDuration: remainingDurationOf(a) + delay }
        : { ...a, originalDuration: a.originalDuration + delay, ...(a.remainingDuration !== undefined ? { remainingDuration: a.remainingDuration + delay } : {}) };
      const delayedFloat = floatAnalysis({ ...c.s, activities: c.s.activities.map((x) => (x.id === id ? delayed : x)) }, { maxPaths: 0 });
      const after = delayedFloat.cpm;
      // The finish milestone's early finish, else the project's: the delayed activity's own finish always moves the
      // latest early finish of all, so only the milestone shows whether the delay reaches the end of the network.
      const fm = c.finishMilestone;
      const end = (r: CpmResult) => (fm ? r.activities.find((x) => x.id === fm.id)!.earlyFinish ?? r.earlyFinish : r.earlyFinish);
      const w = c.cal(a.calendarId);
      const moved = countWorkdaysN(w, dayNumber(end(c.cpm)) + 1, dayNumber(end(after)) + 1);
      // The path holds when, after the delay, the delayed activity drives the finish: it is reached from the finish
      // milestone (else from the activities finishing at the project finish) back along driving links. The workdays
      // moved are reported but do not decide it: where the path crosses calendars or holidays the same delay moves the
      // finish a few workdays more or fewer on any one calendar, with the logic intact (volume test, 2026-12-17).
      let reaches: boolean;
      if (fm && after.activities.find((x) => x.id === fm.id)!.status !== "complete") {
        // Only the delayed activity's finish moved, so its own way out is a link from its finish (FS or FF); every
        // activity after it moves start and finish together, so any driving link carries the delay on.
        const drivers = new Map<string, { predId: string; fromFinish: boolean }[]>();
        for (const l of delayedFloat.links)
          if (l.driving) drivers.set(l.succId, [...(drivers.get(l.succId) ?? []), { predId: l.predId, fromFinish: l.type[0] === "F" }]);
        const seen = new Set<string>([fm.id]);
        const stack = [fm.id];
        reaches = false;
        while (stack.length && !reaches) {
          for (const d of drivers.get(stack.pop()!) ?? []) {
            if (d.predId === id) { if (d.fromFinish) reaches = true; continue; }
            if (!seen.has(d.predId)) { seen.add(d.predId); stack.push(d.predId); }
          }
        }
      } else {
        reaches = delayedFloat.longestPath.includes(id);
      }
      const failed = !reaches;
      const metric = { count: moved, population: delay, text: `${moved} of ${delay} workdays` };
      return {
        metric, failed,
        findings: [{
          target: "activity", activityId: id, key: "test", severity: failed ? "warning" : "info", metric,
          message: `adding ${delay} workdays to ${id} moves the project finish ${moved} workdays${failed ? "; the critical path is broken" : ""}`,
        }],
      };
    },
  },
  {
    id: "DC-13", title: "Critical Path Length Index", applies: ["baseline", "update"],
    run: (c) => {
      const fm = c.finishMilestone;
      const w = c.cal(fm?.calendarId ?? c.s.project.defaultCalendarId);
      const from = dayNumber(c.s.project.dataDate ?? c.s.project.start);
      const finish = fm && !complete(c, fm) ? c.dates.get(fm.id)!.earlyFinish! : c.cpm.earlyFinish;
      const cpl = countWorkdaysN(w, from, dayNumber(finish) + 1);
      if (cpl <= 0) return { skip: "no critical path length left" };
      const tf = fm && !complete(c, fm) ? c.dates.get(fm.id)!.totalFloat!
        : countWorkdaysN(w, dayNumber(c.cpm.earlyFinish) + 1, dayNumber(c.cpm.lateFinish) + 1);
      const failed = (cpl + tf) * 100 < c.p.indexHundredths * cpl;
      const metric = { count: cpl + tf, population: cpl, text: indexText(cpl + tf, cpl) };
      return {
        metric, failed,
        findings: [{
          ...proj("index", `CPLI is ${metric.text} (critical path ${cpl} workdays, finish float ${tf}); the flag is under ${indexText(c.p.indexHundredths, 100)}`),
          ...(fm ? { target: "activity" as const, activityId: fm.id } : {}), severity: failed ? "warning" : "info", metric,
        }],
      };
    },
  },
  {
    id: "DC-14", title: "Baseline Execution Index", applies: ["update"],
    run: (c) => {
      const dd = c.s.project.dataDate, base = c.baseline();
      if (dd === undefined) return { skip: "the schedule has no data date" };
      if (base === null) return { skip: "no baseline" };
      const pop = c.acts.filter((a) => isNetwork(a) && !isMilestone(a.type) && a.originalDuration > 0);
      const den = pop.filter((a) => !base.has(a.id) || base.get(a.id)!.finish < dd).length;
      if (den === 0) return { skip: "no activities were due by the data date" };
      const done = pop.filter((a) => a.actualFinish !== undefined && a.actualFinish < dd).length;
      const failed = done * 100 < c.p.indexHundredths * den;
      const metric = { count: done, population: den, text: indexText(done, den) };
      return {
        metric, failed,
        findings: [{ ...proj("index", `BEI is ${metric.text} (${done} complete of ${den} due); the flag is under ${indexText(c.p.indexHundredths, 100)}`), severity: failed ? "warning" : "info", metric }],
      };
    },
  },
];

// ---- Project requirements (SC-60 to SC-64) ----

/** Cents as "$2,530.00". */
export function moneyText(cents: number): string {
  const a = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}$${String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+$)/g, ",")}.${String(a % 100).padStart(2, "0")}`;
}
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const stemWord = (w: string) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
const wordsOf = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== "").map(stemWord);

/** Network activities whose name holds every keyword word, in any case, a plural s ignored. */
function matching(c: Ctx, keywords: string[]): Activity[] {
  const want = keywords.flatMap(wordsOf);
  if (want.length === 0) return [];
  return c.acts.filter((a) => { const have = new Set(wordsOf(a.name)); return isNetwork(a) && want.every((w) => have.has(w)); });
}

/** The milestone a contract time names: its activity id, else the finish milestone for final completion, else by name. */
function milestoneFor(c: Ctx, t: Pick<ContractTime, "milestone" | "name" | "activityId">): Activity | null {
  if (t.activityId !== null) return c.acts.find((a) => a.id === t.activityId && isMilestone(a.type)) ?? null;
  if (t.milestone === "final" || t.milestone === "completion") return c.finishMilestone;
  const want = t.milestone === "substantial" ? ["substantial"] : wordsOf(t.name).filter((w) => w !== "milestone");
  return c.acts.filter((a) => { const have = new Set(wordsOf(a.name)); return isMilestone(a.type) && want.length > 0 && want.every((w) => have.has(w)); })
    .sort((x, y) => cmp(finishOf(c, x), finishOf(c, y)) || cmp(x.id, y.id))[0] ?? null;
}

/** SC-63 and SC-64: each listed item has an activity naming it, and that activity drives another. */
function listedItems(c: Ctx, items: { ref: string; item: string; keywords: string[] }[], what: string): Partial<Finding>[] {
  const out: Partial<Finding>[] = [];
  for (const it of [...items].sort((x, y) => cmp(x.ref, y.ref))) {
    const acts = matching(c, it.keywords);
    if (acts.length === 0) { out.push({ target: "item", ref: it.ref, key: it.ref, severity: "warning", message: `no activity name holds "${it.keywords.join(" ")}" for the ${what} item ${it.item} (${it.ref})` }); continue; }
    if (!acts.some((a) => c.succs.get(a.id)?.length))
      out.push({ ...act(acts[0]!, `${acts.map((a) => a.id).join(", ")} for the ${what} item ${it.item} (${it.ref}) drive no other activity`, it.ref), severity: "warning" });
  }
  return out;
}

/** SC-41 and DC-09: actual dates on or after the data date, forecast dates before it. */
function invalidDates(c: Ctx, acts: Activity[], dd: string): Partial<Finding>[] {
  const out: Partial<Finding>[] = [];
  for (const a of acts) {
    const d = c.dates.get(a.id)!;
    if (a.actualStart !== undefined && a.actualStart >= dd) out.push(act(a, `${a.id} actual start ${a.actualStart} is not before the data date ${dd}`, `${a.id} actual start`));
    if (a.actualFinish !== undefined && a.actualFinish >= dd) out.push(act(a, `${a.id} actual finish ${a.actualFinish} is not before the data date ${dd}`, `${a.id} actual finish`));
    if (d.status === "complete") continue;
    if (d.status === "notStarted" && d.earlyStart! < dd) out.push(act(a, `${a.id} is forecast to start ${d.earlyStart}, before the data date ${dd}`, `${a.id} forecast start`));
    if (d.earlyFinish! < dd) out.push(act(a, `${a.id} is forecast to finish ${d.earlyFinish}, before the data date ${dd}`, `${a.id} forecast finish`));
  }
  return out;
}

/** The ids of the checks, in the order checkSchedule reports them. */
export const CHECK_IDS: readonly string[] = CHECKS.map((k) => k.id);

/** Runs every check on a valid schedule. Same input, same output. */
export function checkSchedule(s: Schedule, input: CheckInput = {}): CheckReport {
  const p: CheckProfile = { ...DEFAULT_PROFILE, ...input.profile };
  const acts = [...s.activities].sort((x, y) => cmp(x.id, y.id));
  const kind: ScheduleKind = input.kind
    ?? (input.previous !== undefined || acts.some((a) => a.actualStart !== undefined) ? "update" : "baseline");
  const result = cpm(s);
  const dates = new Map(result.activities.map((d) => [d.id, d]));
  const cals = workCalendars(s.calendars);
  const rels = [...s.relationships].sort((x, y) => cmp(relKey(x), relKey(y)));
  const preds = new Map<string, Schedule["relationships"]>(), succs = new Map<string, Schedule["relationships"]>();
  for (const r of rels) {
    preds.set(r.succId, [...(preds.get(r.succId) ?? []), r]);
    succs.set(r.predId, [...(succs.get(r.predId) ?? []), r]);
  }
  const cost = new Map<string, number>(), units = new Map<string, number>();
  for (const x of [...s.assignments, ...s.expenses]) cost.set(x.activityId, (cost.get(x.activityId) ?? 0) + x.budgetedCost);
  for (const x of s.assignments) units.set(x.activityId, (units.get(x.activityId) ?? 0) + x.budgetedUnits);

  const typeFor = (key: string) => s.codeTypes.find((t) => norm(t.id) === norm(key) || norm(t.name) === norm(key));
  const codeValue = (key: string, id: string): string[] | null => {
    const t = typeFor(key);
    if (!t) return null;
    const values = new Map(t.values.map((v) => [v.id, v]));
    return s.codeAssignments.filter((x) => x.activityId === id && x.codeTypeId === t.id)
      .map((x) => values.get(x.valueId)).filter((v) => v !== undefined).map((v) => norm(v.code)).sort(cmp);
  };
  const category = (id: string) => {
    const t = typeFor(p.categoryCodeType);
    if (!t) return null;
    const x = s.codeAssignments.find((k) => k.activityId === id && k.codeTypeId === t.id);
    const v = x && t.values.find((k) => k.id === x.valueId);
    return v ? norm(v.code) : null;
  };

  const ctxBase = { s, kind, p, input, cpm: result, dates, acts };
  const st = (a: Activity) => { const d = dates.get(a.id)!; return d.actualStart ?? d.earlyStart!; };
  const fi = (a: Activity) => { const d = dates.get(a.id)!; return d.actualFinish ?? d.earlyFinish!; };
  const startMilestone = acts.filter((a) => a.type === "startMilestone" && !preds.get(a.id)?.length)
    .sort((x, y) => cmp(st(x), st(y)) || cmp(x.id, y.id))[0] ?? null;
  const finishMilestone = acts.filter((a) => a.type === "finishMilestone" && !succs.get(a.id)?.length)
    .sort((x, y) => cmp(fi(y), fi(x)) || cmp(x.id, y.id))[0] ?? null;

  let floatMemo: FloatResult | undefined;
  let baseMemo: Map<string, { start: string; finish: string; duration: number }> | null | undefined;
  let changeMemo: Change[] | null | undefined;
  const c: Ctx = {
    ...ctxBase,
    float: () => (floatMemo ??= floatAnalysis(s)),
    cal: (id) => { const k = cals.get(id); if (!k) throw new RangeError(`no calendar ${id}`); return k; },
    preds, succs, cost, units, category, codeValue, startMilestone, finishMilestone,
    baseline: () => {
      if (baseMemo !== undefined) return baseMemo;
      if (!input.baseline) {
        // No earlier file: the baseline the schedule holds, the project baseline first.
        const held = summaryBaseline(s);
        return (baseMemo = held ? baselineDates(held) : null);
      }
      const b = cpm(input.baseline);
      const byId = new Map(input.baseline.activities.map((a) => [a.id, a]));
      return (baseMemo = new Map(b.activities.map((d) => [d.id, {
        start: d.actualStart ?? d.earlyStart!, finish: d.actualFinish ?? d.earlyFinish!, duration: byId.get(d.id)!.originalDuration,
      }])));
    },
    changes: () => (changeMemo ??= input.previous ? changesSince(input.previous, s) : null),
  };

  const results: CheckResult[] = [];
  const findings: Finding[] = [];
  for (const k of CHECKS) {
    const base = { id: k.id, title: k.title, metric: null, findings: 0 };
    if (p.off.includes(k.id)) { results.push({ ...base, status: "off", reason: "turned off in the profile" }); continue; }
    if (!k.applies.includes(kind)) { results.push({ ...base, status: "notApplicable", reason: `applies to ${k.applies.join(" and ")} schedules` }); continue; }
    const o = k.run(c);
    if (o.skip !== undefined) { results.push({ ...base, status: "skipped", reason: o.skip }); continue; }
    const fs: Finding[] = (o.findings ?? []).map((f) => ({
      checkId: k.id, severity: f.severity ?? "error", target: f.target ?? "project", activityId: f.activityId ?? null,
      relationship: f.relationship ?? null, ref: f.ref ?? null, key: f.key ?? "", message: f.message ?? "", metric: f.metric ?? null,
    }));
    fs.sort((x, y) => cmp(x.activityId ?? "", y.activityId ?? "") || cmp(x.key, y.key) || cmp(x.message, y.message));
    const failed = o.failed ?? fs.some((f) => f.severity !== "info");
    results.push({ ...base, status: failed ? "fail" : "pass", reason: null, metric: o.metric ?? null, findings: fs.length });
    findings.push(...fs);
  }
  return { kind, results, findings };
}
