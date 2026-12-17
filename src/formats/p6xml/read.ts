// P6 XML (the business object export, docs/P6-XML.md) to the schedule model. Element names, order and coded
// values are listed with their sources there.
//
// readP6Xml takes the file text and returns the model for one project, the whole parsed file (every byte, for the
// writer to put back), the file keys behind each model record, the elements the model does not read, and issues as
// data. It never throws.
//
// Mapping, in short:
// - The file is flat: global records (calendars, resources, rates, cost accounts, code types and values) sit under the
//   root, and each Project holds its own WBS, activities, links, assignments, expenses, project calendars and project
//   code types. One project is read; the rest of the file is kept as written.
// - Keys are ObjectId, except activities (Id, the activity ID people see) and resources (Id), as the XER reader keys
//   them. The project itself is a WBS node in the model, keyed by the project's WBSObjectId, with the project ID as
//   its code; WBS elements with no parent in the project sit under it.
// - Durations, lags and units are hours; hours become workdays with the calendar's hours per day (lags with the
//   calendar the project's lag setting names). Money is decimal currency, read to integer cents. Percents are
//   fractions of one.
// - A work time's finish is its last minute, so a span runs to one minute after it.

import {
  type Activity, type ActivityType, type Assignment, type Baseline, type BaselineActivity, type Calendar, type CalendarException, type CalendarScope, type CodeScope,
  type CodeType, type CodeValue, type Constraint, type ConstraintType, type CostAccount, type DateString,
  type DurationType, type Expense, type LagCalendar, type PercentCompleteType, type ProgressMode, type Relationship,
  type RelationshipType, type Resource, type ResourceRate, type ResourceType, type Schedule, type WbsNode, type Weekday, type AccrualType, type RateType,
  type ResourceCurve, type Role, CURVE_POINTS, EXTRA_PRICES, suspendProblem,
} from "../../engine/model";
import { currencyToCents, flag, hoursToDays, mspdiDay, mspdiFinishDay, num } from "../mspdi/read";
import { type XmlDoc, type XmlElement, type XmlIssue, child, elements, parseXml, rootOf, valueOf } from "../mspdi/xml";

export type P6XmlIssue = XmlIssue;

export const ACTIVITY_TYPES: Record<string, ActivityType> = {
  "Task Dependent": "task", "Resource Dependent": "resourceDependent", "Start Milestone": "startMilestone",
  "Finish Milestone": "finishMilestone", "Level of Effort": "levelOfEffort", "WBS Summary": "wbsSummary",
};
export const DURATION_TYPES: Record<string, DurationType> = {
  "Fixed Duration and Units/Time": "fixedDurationAndUnitsPerTime", "Fixed Duration and Units": "fixedDurationAndUnits",
  "Fixed Units": "fixedUnits", "Fixed Units/Time": "fixedUnitsPerTime",
};
export const PERCENT_TYPES: Record<string, PercentCompleteType> = { Duration: "duration", Units: "units", Physical: "physical" };
export const RELATIONSHIP_TYPES: Record<string, RelationshipType> = {
  "Finish to Start": "FS", "Start to Start": "SS", "Finish to Finish": "FF", "Start to Finish": "SF",
};
export const CONSTRAINT_TYPES: Record<string, ConstraintType> = {
  "Start On or After": "startOnOrAfter", "Start On or Before": "startOnOrBefore", "Finish On or After": "finishOnOrAfter",
  "Finish On or Before": "finishOnOrBefore", "Start On": "startOn", "Finish On": "finishOn",
  "Mandatory Start": "mandatoryStart", "Mandatory Finish": "mandatoryFinish", "As Late As Possible": "asLateAsPossible",
};
export const RESOURCE_TYPES: Record<string, ResourceType> = { Labor: "labor", Nonlabor: "nonlabor", Material: "material" };
export const CALENDAR_TYPES: Record<string, CalendarScope> = { Global: "global", Project: "project", Resource: "resource" };
export const LAG_CALENDARS: Record<string, LagCalendar> = {
  "Successor Activity Calendar": "successor", "Predecessor Activity Calendar": "predecessor",
  "24 Hour Calendar": "twentyFourHour", "Project Default Calendar": "projectDefault",
};
export const PROGRESS_MODES: Record<string, ProgressMode> = {
  "Retained Logic": "retainedLogic", "Progress Override": "progressOverride", "Actual Dates": "actualDates",
};
export const STATUS = { notStarted: "Not Started", inProgress: "In Progress", completed: "Completed" } as const;
/** Day names in the file's work week, Sunday first; the reader also takes 1 (Sunday) to 7 (Saturday). */
export const DAY_NAMES: [string, Weekday][] = [
  ["Sunday", "sun"], ["Monday", "mon"], ["Tuesday", "tue"], ["Wednesday", "wed"], ["Thursday", "thu"], ["Friday", "fri"], ["Saturday", "sat"],
];
/** Records of a project that belong inside its Project element. */
/** ActivityExpense AccrualType values. */
export const ACCRUAL_NAMES: Record<string, AccrualType> = { "Start of Activity": "start", "End of Activity": "end", "Uniform Over Activity": "uniform" };
/** ResourceAssignment RateType values, the first to fifth price. */
export const RATE_TYPE_NAMES: Record<string, RateType> = {
  "Price / Unit": 1, "Price / Unit 2": 2, "Price / Unit 3": 3, "Price / Unit 4": 4, "Price / Unit 5": 5,
};
/** ResourceRate elements of the second to fifth prices, beside the model fields. */
export const EXTRA_PRICE_ELEMENTS = EXTRA_PRICES.map((f, i) => [f, `PricePerUnit${i + 2}`] as const);

/** ResourceCurve/Values elements of a curve's 21 points, at 0%, 5%, ... 100% of the span. */
export const CURVE_VALUE_ELEMENTS = Array.from({ length: CURVE_POINTS }, (_, i) => `Value${i * 5}`);

export const PROJECT_RECORDS = ["WBS", "Activity", "Relationship", "ResourceAssignment", "ActivityExpense"] as const;

/** The child elements each record the reader uses takes from the file. Anything else is kept and listed as unread. */
export const READ_ELEMENTS: Record<string, readonly string[]> = {
  Project: [
    "ActivityDefaultCalendarObjectId", "CurrentBaselineProjectObjectId", "DataDate", "Id", "MustFinishByDate", "Name", "ObjectId", "PlannedStartDate",
    "RelationshipLagCalendar", "WBSObjectId", "Calendar", "WBS", "ActivityCodeType", "ActivityCode", "Activity",
    "ResourceAssignment", "ActivityExpense", "Relationship", "ScheduleOptions",
  ],
  ScheduleOptions: ["OutOfSequenceScheduleType", "ProjectObjectId", "RelationshipLagCalendar"],
  Calendar: ["BaseCalendarObjectId", "HoursPerDay", "IsDefault", "Name", "ObjectId", "ProjectObjectId", "Type", "StandardWorkWeek", "HolidayOrExceptions"],
  WBS: ["Code", "Name", "ObjectId", "ParentObjectId", "ProjectObjectId", "SequenceNumber"],
  Activity: [
    "ActualFinishDate", "ActualLaborUnits", "ActualNonLaborUnits", "ActualStartDate", "CalendarObjectId", "DurationType",
    "Id", "Name", "ObjectId", "PercentCompleteType", "PhysicalPercentComplete", "PlannedDuration",
    "PrimaryConstraintDate", "PrimaryConstraintType", "ProjectObjectId", "RemainingDuration", "RemainingLaborUnits",
    "RemainingNonLaborUnits", "ResumeDate", "SecondaryConstraintDate", "SecondaryConstraintType", "Status", "SuspendDate", "Type",
    "UnitsPercentComplete", "WBSObjectId", "Code",
  ],
  Relationship: ["Lag", "ObjectId", "PredecessorActivityObjectId", "PredecessorProjectObjectId", "SuccessorActivityObjectId", "SuccessorProjectObjectId", "Type"],
  Resource: ["CalendarObjectId", "DefaultUnitsPerTime", "Id", "MaxUnitsPerTime", "Name", "ObjectId", "ResourceType"],
  Role: ["Id", "Name", "ObjectId", "ParentObjectId"],
  ResourceCurve: ["Name", "ObjectId", "Values"],
  ResourceRate: ["EffectiveDate", "ObjectId", "PricePerUnit", "PricePerUnit2", "PricePerUnit3", "PricePerUnit4", "PricePerUnit5", "ResourceObjectId"],
  CostAccount: ["Id", "Name", "ObjectId", "ParentObjectId"],
  ResourceAssignment: [
    "ActivityObjectId", "ActualCost", "ActualOvertimeCost", "ActualOvertimeUnits", "ActualRegularCost", "ActualRegularUnits",
    "ActualUnits", "CostAccountObjectId", "DrivingActivityDatesFlag", "IsCostUnitsLinked", "ObjectId", "PlannedCost", "PlannedUnits",
    "ProjectObjectId", "RateType", "RemainingCost", "RemainingUnits", "ResourceCurveObjectId", "ResourceObjectId", "RoleObjectId",
  ],
  ActivityExpense: ["AccrualType", "ActivityObjectId", "ActualCost", "CostAccountObjectId", "ExpenseItem", "ObjectId", "PlannedCost", "ProjectObjectId", "RemainingCost"],
  ActivityCodeType: ["EPSObjectId", "Name", "ObjectId", "ProjectObjectId", "Scope"],
  ActivityCode: ["CodeTypeObjectId", "CodeValue", "Description", "ObjectId", "ParentObjectId"],
  BaselineProject: ["Activity", "DataDate", "Id", "Name", "ObjectId", "OriginalProjectObjectId"],
  BaselineActivity: [
    "CalendarObjectId", "FinishDate", "Id", "ObjectId", "PlannedDuration", "PlannedFinishDate", "PlannedStartDate",
    "StartDate", "Type",
  ],
};

export interface P6XmlKeys {
  /** ObjectId of the Project element read. */
  project: string;
  /** The model WBS node that stands for the project itself. */
  projectNode: string;
  /** Model id to ObjectId, per collection. */
  calendars: Record<string, string>;
  wbs: Record<string, string>;
  activities: Record<string, string>;
  resources: Record<string, string>;
  roles: Record<string, string>;
  curves: Record<string, string>;
  assignments: Record<string, string>;
  expenses: Record<string, string>;
  costAccounts: Record<string, string>;
  codeTypes: Record<string, string>;
  /** Code type id to value id to ObjectId. */
  codeValues: Record<string, Record<string, string>>;
  /** Model baseline id to the ObjectId of its BaselineProject. */
  baselines: Record<string, string>;
}

export interface P6XmlReadOptions {
  /** Id or ObjectId of the project to read. Default: the first project. */
  project?: string;
}

export interface P6XmlReadResult {
  /** Undefined when the file holds no project. */
  schedule?: Schedule;
  doc: XmlDoc;
  keys: P6XmlKeys;
  /** Child elements not read, per record kind, sorted. */
  unread: Record<string, string[]>;
  issues: P6XmlIssue[];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const byNum = (a: string, b: string) => {
  const x = Number(a), y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) && x !== y ? x - y : cmp(a, b);
};
export const localName = (n: string) => n.slice(n.indexOf(":") + 1);

/** The day of a start date, and of a finish date (midnight belongs to the day before). */
export const p6Day = mspdiDay;
export const p6FinishDay = mspdiFinishDay;

/** Minutes from midnight of a time HH:MM:SS. */
const minutes = (t: string | undefined) => {
  const m = /^\s*(\d{2}):(\d{2})(?::(\d{2}))?/.exec(t ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) + Number(m[3] ?? 0) / 60 : undefined;
};

/** A WorkTime span in minutes: its finish is the last minute worked, so the span ends one minute later. */
export function workSpan(w: XmlElement): [number, number] | undefined {
  const f = minutes(valueOf(w, "Start")), t = minutes(valueOf(w, "Finish"));
  if (f === undefined || t === undefined) return undefined;
  return [f, t + 1];
}

/** True when an exception's work times make it a working day; none, a nil one, or 00:00 to 23:59 mean a holiday. */
export function exceptionWorks(x: XmlElement): boolean {
  const spans = elements(x, "WorkTime").map(workSpan);
  if (spans.length === 1 && (!spans[0] || (spans[0][0] === 0 && spans[0][1] === 1440))) return false;
  return spans.some((s) => s !== undefined && s[1] > s[0]);
}

/** Hours worked in a day's work times. */
export const dayHours = (e: XmlElement) => {
  const total = elements(e, "WorkTime").map(workSpan).reduce((t, s) => t + (s && s[1] > s[0] ? s[1] - s[0] : 0), 0);
  return Math.round((total / 60) * 1e6) / 1e6;
};

export interface WeekRead { workweek?: Weekday[]; longest?: number }

/** The work week a calendar sets: the days with work time, and the longest day's hours. Undefined when it sets none. */
export function readWeek(c: XmlElement, issue: (code: string, where: string, message: string) => void, where: string): WeekRead {
  const week = child(c, "StandardWorkWeek");
  if (!week) return {};
  const days = new Map<Weekday, number>();
  for (const h of elements(week, "StandardWorkHours")) {
    const name = valueOf(h, "DayOfWeek") ?? "";
    const k = Number(name);
    const day = DAY_NAMES.find(([n]) => n === name)?.[1] ?? (Number.isInteger(k) && k >= 1 && k <= 7 ? DAY_NAMES[k - 1]![1] : undefined);
    if (!day) { issue("unknownCode", `${where}.StandardWorkWeek`, `day ${name || "(empty)"} is not known; skipped`); continue; }
    days.set(day, dayHours(h));
  }
  if (days.size === 0) return {};
  const order: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  // A day the file leaves out reads as a weekday working and a weekend day off, as the published reader does.
  const workweek = order.filter((d) => (days.has(d) ? days.get(d)! > 0 : d !== "sat" && d !== "sun"));
  const hours = [...days.values()].filter((h) => h > 0);
  return { workweek, longest: hours.length ? Math.max(...hours) : undefined };
}

/** The exceptions a calendar lists, one per day, sorted. */
export function readExceptions(c: XmlElement, issue: (code: string, where: string, message: string) => void, where: string): CalendarException[] {
  const byDate = new Map<string, CalendarException>();
  const list = child(c, "HolidayOrExceptions");
  for (const x of list ? elements(list, "HolidayOrException") : []) {
    const date = p6Day(valueOf(x, "Date"));
    if (!date) { issue("badException", `${where}.HolidayOrExceptions`, "an exception has no readable date; skipped"); continue; }
    byDate.set(date, { date, working: exceptionWorks(x) });
  }
  return [...byDate.values()].sort((a, b) => cmp(a.date, b.date));
}

/** Hours per day of a calendar: HoursPerDay, else its longest working day, else 8. */
export const calendarHours = (c: XmlElement, week: WeekRead) => {
  const h = num(valueOf(c, "HoursPerDay"));
  if (h !== undefined && h > 0 && h <= 24) return h;
  return week.longest !== undefined && week.longest > 0 && week.longest <= 24 ? week.longest : 8;
};

/** The constraint a type name and date give; finish-side types take the finish day. Null when it cannot be read. */
export function constraintOf(type: string | undefined, date: string | undefined): Constraint | undefined | null {
  if (type === undefined || type === "" || type === "<None>" || type === "None") return undefined;
  const t = CONSTRAINT_TYPES[type];
  if (!t) return null;
  if (t === "asLateAsPossible") return { type: t };
  const finishSide = t === "finishOnOrAfter" || t === "finishOnOrBefore" || t === "finishOn" || t === "mandatoryFinish";
  const d = finishSide ? p6FinishDay(date) : p6Day(date);
  return d ? { type: t, date: d } : null;
}

/** Percent complete in the activity's own measure, as the XER reader counts it; rounded to hundredths. */
export function percentOf(a: Activity, physical: number | undefined, units: number | undefined, actualWork: number, remainingWork: number): number {
  if (a.actualFinish) return 100;
  const round = (x: number) => Math.round(Math.min(100, Math.max(0, x)) * 100) / 100;
  if (a.percentCompleteType === "physical") return round((physical ?? 0) * 100);
  if (!a.actualStart) return 0;
  if (a.percentCompleteType === "units") {
    if (units !== undefined) return round(units * 100);
    return actualWork + remainingWork > 0 ? round((actualWork / (actualWork + remainingWork)) * 100) : 0;
  }
  const rem = a.remainingDuration ?? a.originalDuration;
  return a.originalDuration > 0 ? round(((a.originalDuration - rem) / a.originalDuration) * 100) : 0;
}

/** The projects of a file, and the one the options pick. */
export function pickProject(root: XmlElement, want: string | undefined) {
  const projects = elements(root, "Project");
  const p = want === undefined ? projects[0] : projects.find((x) => valueOf(x, "Id") === want || valueOf(x, "ObjectId") === want);
  return { projects, project: p };
}

/** The ScheduleOptions of a project: its own, else one under the root that names it. */
export function scheduleOptionsOf(root: XmlElement, project: XmlElement) {
  const pid = valueOf(project, "ObjectId");
  return child(project, "ScheduleOptions") ?? elements(root, "ScheduleOptions").find((o) => valueOf(o, "ProjectObjectId") === pid);
}

/** The model id of the project node: the project's WBSObjectId, else its ObjectId, made unique among WBS keys. */
export function projectNodeId(project: XmlElement, wbsIds: Set<string>) {
  const base = valueOf(project, "WBSObjectId") || valueOf(project, "ObjectId") || "0";
  return wbsIds.has(base) ? `${base}-project` : base;
}

/** Whether a calendar element belongs to the project read: global and resource calendars, and the project's own. */
export const calendarInProject = (c: XmlElement, pid: string) => {
  const t = valueOf(c, "Type");
  return t !== "Project" || valueOf(c, "ProjectObjectId") === pid || valueOf(c, "ProjectObjectId") === undefined;
};

/** The model's code scope for a Scope text: EPS and Project as named, anything else global. */
export const codeScopeOf = (text: string | undefined): CodeScope => (text === "Project" ? "project" : text === "EPS" ? "eps" : "global");
/** The Scope text for a model code scope. */
export const CODE_SCOPE_TEXT: Record<CodeScope, string> = { global: "Global", eps: "EPS", project: "Project" };

/** Whether a code type under the root is read with the project: global and EPS types, and project types naming it. */
export const codeTypeInProject = (t: XmlElement, pid: string) => valueOf(t, "Scope") !== "Project" || valueOf(t, "ProjectObjectId") === pid;

export function readP6Xml(text: string, options: P6XmlReadOptions = {}): P6XmlReadResult {
  const parsed = parseXml(text);
  const doc = parsed.doc;
  const issues: P6XmlIssue[] = [...parsed.issues];
  const issue = (code: string, where: string, message: string) => issues.push({ code, where, message });
  const keys: P6XmlKeys = {
    project: "", projectNode: "", calendars: {}, wbs: {}, activities: {}, resources: {}, roles: {}, curves: {}, assignments: {}, expenses: {},
    costAccounts: {}, codeTypes: {}, codeValues: {}, baselines: {},
  };
  const unreadSets: Record<string, Set<string>> = {};
  const noteUnread = (kind: string, e: XmlElement) => {
    const used = READ_ELEMENTS[kind]!;
    for (const c of elements(e)) {
      const n = localName(c.name);
      if (!used.includes(n)) (unreadSets[kind] ??= new Set()).add(n);
    }
  };
  const finish = (schedule?: Schedule): P6XmlReadResult => {
    const unread: Record<string, string[]> = {};
    for (const k of Object.keys(unreadSets).sort(cmp)) unread[k] = [...unreadSets[k]!].sort(cmp);
    return { schedule, doc, keys, unread, issues: issues.sort((a, b) => cmp(a.where, b.where) || cmp(a.code, b.code) || cmp(a.message, b.message)) };
  };

  const root = rootOf(doc);
  const rootName = root ? localName(root.name) : "";
  if (!root || (rootName !== "APIBusinessObjects" && rootName !== "BusinessObjects")) {
    issue("noRoot", "APIBusinessObjects", "the file has no APIBusinessObjects element");
    return finish();
  }
  const { projects, project } = pickProject(root, options.project);
  if (!project) {
    issue("noProject", "Project", options.project === undefined ? "the file holds no project" : `the file holds no project ${options.project}`);
    return finish();
  }
  noteUnread("Project", project);
  const pid = valueOf(project, "ObjectId") ?? "";
  keys.project = pid;
  const pw = `Project[${pid}]`;
  if (projects.length > 1) issue("otherProjects", "Project", `the file holds ${projects.length} projects; ${valueOf(project, "Id") ?? pid} is read and the rest are kept as written`);
  for (const name of PROJECT_RECORDS) {
    const n = elements(root, name).length;
    if (n) issue("outsideProject", name, `${n} ${name} record(s) sit outside any project; kept in the file only`);
  }
  // Baseline projects of this project: those naming it as their original project, or the one it names as its baseline.
  const currentBaseline = valueOf(project, "CurrentBaselineProjectObjectId") || undefined;
  const baseEls = elements(root, "BaselineProject");
  const mineEls = baseEls.filter((b) => valueOf(b, "OriginalProjectObjectId") === pid || (currentBaseline !== undefined && valueOf(b, "ObjectId") === currentBaseline));
  if (baseEls.length > mineEls.length)
    issue("baselineProjects", "BaselineProject", `${baseEls.length - mineEls.length} baseline project(s) belong to no project read; kept as written`);

  // Calendars: global and resource calendars under the root, project calendars of this project.
  const calEls = [...elements(root, "Calendar").filter((c) => calendarInProject(c, pid)), ...elements(project, "Calendar")];
  const calendars: Calendar[] = [];
  const isDefault = new Set<string>();
  for (const c of calEls) {
    noteUnread("Calendar", c);
    const id = valueOf(c, "ObjectId") ?? "";
    const w = `Calendar[${id}]`;
    if (id === "") { issue("emptyId", "Calendar", "a calendar has no ObjectId; skipped"); continue; }
    if (id in keys.calendars) { issue("duplicateId", w, `calendar ${id} is listed more than once; the later one is skipped`); continue; }
    const t = valueOf(c, "Type");
    let scope = t === undefined || t === "" ? "global" : CALENDAR_TYPES[t];
    if (!scope) { issue("unknownCode", `${w}.Type`, `calendar type ${t} is not known; read as global`); scope = "global"; }
    const week = readWeek(c, issue, w);
    if (!week.workweek) issue("noWorkWeek", `${w}.StandardWorkWeek`, "the calendar names no work week; read as Monday to Friday");
    const cal: Calendar = {
      id, name: valueOf(c, "Name") ?? "", scope, workweek: week.workweek ?? ["mon", "tue", "wed", "thu", "fri"],
      hoursPerDay: calendarHours(c, week), exceptions: readExceptions(c, issue, w),
    };
    const base = valueOf(c, "BaseCalendarObjectId");
    if (base) cal.baseCalendarId = base;
    if (flag(valueOf(c, "IsDefault"))) isDefault.add(id);
    calendars.push(cal);
    keys.calendars[id] = id;
  }
  for (const c of calendars) {
    if (c.baseCalendarId !== undefined && !(c.baseCalendarId in keys.calendars)) {
      issue("unknownRef", `Calendar[${c.id}].BaseCalendarObjectId`, `base calendar ${c.baseCalendarId} is not in the file; dropped`);
      delete c.baseCalendarId;
    }
  }
  calendars.sort((a, b) => byNum(a.id, b.id));
  const calById = new Map(calendars.map((c) => [c.id, c]));
  let defaultCalendarId = valueOf(project, "ActivityDefaultCalendarObjectId") ?? "";
  if (!calById.has(defaultCalendarId) || calById.get(defaultCalendarId)!.scope === "resource") {
    const fallback = calendars.find((c) => isDefault.has(c.id) && c.scope !== "resource")?.id ?? calendars.find((c) => c.scope !== "resource")?.id ?? "";
    issue("unknownRef", `${pw}.ActivityDefaultCalendarObjectId`, `default calendar ${defaultCalendarId || "(none)"} is not a calendar of the project; read as ${fallback || "(none)"}`);
    defaultCalendarId = fallback;
  }
  const hpdOf = (calId: string | undefined) => calById.get(calId ?? defaultCalendarId)?.hoursPerDay ?? 8;

  // Settings: the schedule options win over the project's own lag calendar.
  const opts = scheduleOptionsOf(root, project);
  if (opts) noteUnread("ScheduleOptions", opts);
  let lagCalendar: LagCalendar = "successor";
  const lagText = (opts && valueOf(opts, "RelationshipLagCalendar")) || valueOf(project, "RelationshipLagCalendar");
  if (lagText) {
    if (LAG_CALENDARS[lagText]) lagCalendar = LAG_CALENDARS[lagText]!;
    else issue("unknownCode", `${pw}.RelationshipLagCalendar`, `lag calendar ${lagText} is not known; read as successor`);
  }
  let progressMode: ProgressMode = "retainedLogic";
  const modeText = opts ? valueOf(opts, "OutOfSequenceScheduleType") : undefined;
  if (modeText) {
    if (PROGRESS_MODES[modeText]) progressMode = PROGRESS_MODES[modeText]!;
    else issue("unknownCode", "ScheduleOptions.OutOfSequenceScheduleType",
      `progress mode ${modeText} is not held; read as retained logic`);
  }
  const projectId = valueOf(project, "Id") || pid;
  if (!valueOf(project, "Id")) issue("noProjectId", `${pw}.Id`, `the project has no Id; read as ${projectId}`);
  const projectName = valueOf(project, "Name") || projectId;
  let start = p6Day(valueOf(project, "PlannedStartDate"));
  if (!start) {
    start = p6Day(valueOf(project, "StartDate"));
    issue("badDate", `${pw}.PlannedStartDate`, start ? "the project has no planned start; its start date is read" : "the project has no readable planned start");
  }

  // WBS: the project is the root node; WBS elements with no parent in the project sit under it.
  const wbsEls = elements(project, "WBS");
  const wbsIds = new Set(wbsEls.map((e) => valueOf(e, "ObjectId") ?? ""));
  const nodeId = projectNodeId(project, wbsIds);
  keys.projectNode = nodeId;
  const wbs: WbsNode[] = [{ id: nodeId, code: projectId, name: projectName, seq: 0 }];
  for (const e of wbsEls) {
    noteUnread("WBS", e);
    const id = valueOf(e, "ObjectId") ?? "";
    const w = `WBS[${id}]`;
    if (id === "") { issue("emptyId", "WBS", "a WBS element has no ObjectId; skipped"); continue; }
    if (id in keys.wbs) { issue("duplicateId", w, `WBS ${id} is listed more than once; the later one is skipped`); continue; }
    const parent = valueOf(e, "ParentObjectId");
    const seqText = valueOf(e, "SequenceNumber");
    const node: WbsNode = {
      id, code: valueOf(e, "Code") ?? "", name: valueOf(e, "Name") ?? "", seq: Math.trunc(num(seqText) ?? 0),
      parentId: parent && parent !== id && wbsIds.has(parent) ? parent : nodeId,
    };
    wbs.push(node);
    keys.wbs[id] = id;
  }
  wbs.sort((a, b) => byNum(a.id, b.id));

  // Activities
  const activities: Activity[] = [];
  const actByObj = new Map<string, Activity>();
  const actEl = new Map<Activity, XmlElement>();
  const code = <T>(map: Record<string, T>, v: string | undefined, fallback: T, where: string, what: string): T => {
    if (v === undefined || v === "") return fallback;
    if (v in map) return map[v]!;
    issue("unknownCode", where, `${what} ${v} is not known; read as ${String(fallback)}`);
    return fallback;
  };
  for (const e of elements(project, "Activity")) {
    noteUnread("Activity", e);
    const obj = valueOf(e, "ObjectId") ?? "";
    const w = `Activity[${obj}]`;
    if (obj === "") { issue("emptyId", "Activity", "an activity has no ObjectId; skipped"); continue; }
    const id = valueOf(e, "Id") ?? "";
    if (id === "") { issue("emptyId", `${w}.Id`, "an activity has no activity ID; skipped"); continue; }
    if (id in keys.activities) { issue("duplicateId", `${w}.Id`, `activity ID ${id} is used more than once; the later activity is skipped`); continue; }
    if (actByObj.has(obj)) { issue("duplicateId", w, `activity ${obj} is listed more than once; the later one is skipped`); continue; }
    let calendarId = valueOf(e, "CalendarObjectId") ?? "";
    if (!calById.has(calendarId) || calById.get(calendarId)!.scope === "resource") {
      if (calendarId !== "") issue("unknownRef", `${w}.CalendarObjectId`, `calendar ${calendarId} is not a calendar of the project; read as the default`);
      calendarId = defaultCalendarId;
    }
    const hpd = hpdOf(calendarId);
    const wbsObj = valueOf(e, "WBSObjectId");
    const type = code(ACTIVITY_TYPES, valueOf(e, "Type"), "task", `${w}.Type`, "activity type");
    const milestone = type === "startMilestone" || type === "finishMilestone";
    const pctText = valueOf(e, "PercentCompleteType");
    const pctType = pctText === "Scope" ? "physical" : code(PERCENT_TYPES, pctText, "duration", `${w}.PercentCompleteType`, "percent complete type");
    if (pctText === "Scope") issue("scopePercent", `${w}.PercentCompleteType`, "scope percent complete is not held; read as physical");
    const hours = (name: string) => {
      const t = valueOf(e, name);
      const h = num(t);
      if (t !== undefined && t !== "" && h === undefined) issue("badNumber", `${w}.${name}`, `${t} is not a number; read as 0`);
      return h;
    };
    const original = milestone ? 0 : hoursToDays(Math.max(0, hours("PlannedDuration") ?? 0), hpd, `${w}.PlannedDuration`, issue);
    const a: Activity = {
      id, name: valueOf(e, "Name") ?? "", wbsId: wbsObj && wbsIds.has(wbsObj) ? wbsObj : nodeId, calendarId, type,
      durationType: code(DURATION_TYPES, valueOf(e, "DurationType"), "fixedDurationAndUnits", `${w}.DurationType`, "duration type"),
      percentCompleteType: pctType, originalDuration: original, percentComplete: 0,
    };
    const actualStart = p6Day(valueOf(e, "ActualStartDate"));
    const actualFinish = p6FinishDay(valueOf(e, "ActualFinishDate"));
    const rem = hours("RemainingDuration");
    if (rem !== undefined) a.remainingDuration = actualFinish || milestone ? 0 : hoursToDays(Math.max(0, rem), hpd, `${w}.RemainingDuration`, issue);
    if (actualStart) a.actualStart = actualStart;
    if (actualFinish) {
      a.actualFinish = actualFinish;
      if (!actualStart) { a.actualStart = actualFinish; issue("finishWithoutStart", `${w}.ActualStartDate`, "an actual finish with no actual start; the start is read as the finish day"); }
    }
    const suspendDate = p6Day(valueOf(e, "SuspendDate")), resumeDate = p6Day(valueOf(e, "ResumeDate"));
    if (suspendDate) a.suspendDate = suspendDate;
    if (resumeDate) a.resumeDate = resumeDate;
    const sp = suspendProblem(a);
    if (sp) {
      issue("badSuspend", `${w}.SuspendDate`, `the activity ${sp.message}; suspend and resume dates dropped`);
      delete a.suspendDate;
      delete a.resumeDate;
    }
    const work = (...names: string[]) => names.reduce((t, n) => t + (num(valueOf(e, n)) ?? 0), 0);
    a.percentComplete = percentOf(a, num(valueOf(e, "PhysicalPercentComplete")), num(valueOf(e, "UnitsPercentComplete")),
      work("ActualLaborUnits", "ActualNonLaborUnits"), work("RemainingLaborUnits", "RemainingNonLaborUnits"));
    const c1 = constraintOf(valueOf(e, "PrimaryConstraintType"), valueOf(e, "PrimaryConstraintDate"));
    const c2 = constraintOf(valueOf(e, "SecondaryConstraintType"), valueOf(e, "SecondaryConstraintDate"));
    if (c1 === null) issue("badConstraint", `${w}.PrimaryConstraintType`, "the constraint has an unknown type or no readable date; dropped");
    if (c2 === null) issue("badConstraint", `${w}.SecondaryConstraintType`, "the constraint has an unknown type or no readable date; dropped");
    if (c1) a.constraint = c1;
    if (c2) { if (c1) a.secondaryConstraint = c2; else a.constraint = c2; }
    activities.push(a);
    actByObj.set(obj, a);
    actEl.set(a, e);
    keys.activities[id] = obj;
  }

  // Relationships: links between activities of the project; the rest stay in the file.
  const lagHpd = (pred: Activity, succ: Activity) => {
    switch (lagCalendar) {
      case "twentyFourHour": return 24;
      case "predecessor": return hpdOf(pred.calendarId);
      case "projectDefault": return hpdOf(defaultCalendarId);
      default: return hpdOf(succ.calendarId);
    }
  };
  const relationships: Relationship[] = [];
  const seenLinks = new Set<string>();
  for (const e of elements(project, "Relationship")) {
    noteUnread("Relationship", e);
    const obj = valueOf(e, "ObjectId") ?? "";
    const w = `Relationship[${obj}]`;
    const pred = actByObj.get(valueOf(e, "PredecessorActivityObjectId") ?? "");
    const succ = actByObj.get(valueOf(e, "SuccessorActivityObjectId") ?? "");
    const other = [valueOf(e, "PredecessorProjectObjectId"), valueOf(e, "SuccessorProjectObjectId")].some((p) => p !== undefined && p !== pid);
    if (!pred || !succ || other) { issue("externalLink", w, "the link reaches an activity outside the project; kept in the file only"); continue; }
    const tt = valueOf(e, "Type") ?? "Finish to Start";
    const type = RELATIONSHIP_TYPES[tt];
    if (!type) { issue("unknownCode", `${w}.Type`, `link type ${tt} is not known; skipped`); continue; }
    const k = `${pred.id}>${succ.id}>${type}`;
    if (seenLinks.has(k)) { issue("duplicateLink", w, `${pred.id} and ${succ.id} are linked ${type} more than once; the later link is kept in the file only`); continue; }
    seenLinks.add(k);
    const lagH = num(valueOf(e, "Lag")) ?? 0;
    relationships.push({ predId: pred.id, succId: succ.id, type, lag: hoursToDays(lagH, lagHpd(pred, succ), `${w}.Lag`, issue) });
  }
  relationships.sort((a, b) => cmp(a.predId, b.predId) || cmp(a.succId, b.succId) || cmp(a.type, b.type));

  // Resources and their rates.
  const resources: Resource[] = [];
  const resByObj = new Map<string, Resource>();
  for (const e of elements(root, "Resource")) {
    noteUnread("Resource", e);
    const obj = valueOf(e, "ObjectId") ?? "";
    const w = `Resource[${obj}]`;
    if (obj === "") { issue("emptyId", "Resource", "a resource has no ObjectId; skipped"); continue; }
    const id = valueOf(e, "Id") || obj;
    if (id in keys.resources) { issue("duplicateId", `${w}.Id`, `resource ID ${id} is used more than once; the later resource is skipped`); continue; }
    let calendarId = valueOf(e, "CalendarObjectId");
    if (calendarId === "") calendarId = undefined;
    if (calendarId !== undefined && (!calById.has(calendarId) || calById.get(calendarId)!.scope === "project")) {
      issue("unknownRef", `${w}.CalendarObjectId`, `calendar ${calendarId} is not a global or resource calendar of the file; dropped`);
      calendarId = undefined;
    }
    const perHour = num(valueOf(e, "DefaultUnitsPerTime")) ?? num(valueOf(e, "MaxUnitsPerTime")) ?? 1;
    const r: Resource = {
      id, name: valueOf(e, "Name") ?? "", type: code(RESOURCE_TYPES, valueOf(e, "ResourceType"), "labor", `${w}.ResourceType`, "resource type"),
      unitsPerDay: Math.round(perHour * hpdOf(calendarId) * 1e6) / 1e6, rates: [],
    };
    if (calendarId !== undefined) r.calendarId = calendarId;
    resources.push(r);
    resByObj.set(obj, r);
    keys.resources[id] = obj;
  }
  for (const e of elements(root, "ResourceRate")) {
    noteUnread("ResourceRate", e);
    const r = resByObj.get(valueOf(e, "ResourceObjectId") ?? "");
    const w = `ResourceRate[${valueOf(e, "ObjectId") ?? ""}]`;
    if (!r) { issue("unknownRef", `${w}.ResourceObjectId`, "the rate names no resource in the file; kept in the file only"); continue; }
    const effectiveDate = p6Day(valueOf(e, "EffectiveDate"));
    const price = valueOf(e, "PricePerUnit");
    const centsPerUnit = price === undefined || price === "" ? 0 : currencyToCents(price);
    if (!effectiveDate || centsPerUnit === undefined) { issue("badRate", w, "a rate has no readable date or price; skipped"); continue; }
    if (r.rates.some((x) => x.effectiveDate === effectiveDate)) { issue("duplicateRate", w, `two rates start on ${effectiveDate}; the later is skipped`); continue; }
    const rate: ResourceRate = { effectiveDate, centsPerUnit };
    // The second to fifth prices: an empty or missing element holds none.
    for (const [f, name] of EXTRA_PRICE_ELEMENTS) {
      const v = valueOf(e, name);
      if (v === undefined || v.trim() === "") continue;
      const c = currencyToCents(v);
      if (c === undefined || c < 0) issue("badNumber", `${w}.${name}`, `${v} is not a price; not read`);
      else rate[f] = c;
    }
    r.rates.push(rate);
  }
  for (const r of resources) r.rates.sort((a, b) => cmp(a.effectiveDate, b.effectiveDate));
  resources.sort((a, b) => cmp(a.id, b.id));

  // Roles: the role ID people see is the model key, as for resources.
  const roles: Role[] = [];
  const roleByObj = new Map<string, Role>();
  const roleEls = elements(root, "Role");
  for (const e of roleEls) {
    noteUnread("Role", e);
    const obj = valueOf(e, "ObjectId") ?? "";
    const w = `Role[${obj}]`;
    if (obj === "") { issue("emptyId", "Role", "a role has no ObjectId; skipped"); continue; }
    const id = valueOf(e, "Id") || obj;
    if (id in keys.roles) { issue("duplicateId", `${w}.Id`, `role ID ${id} is used more than once; the later role is skipped`); continue; }
    const role: Role = { id, name: valueOf(e, "Name") ?? "" };
    roles.push(role);
    roleByObj.set(obj, role);
    keys.roles[id] = obj;
  }
  for (const e of roleEls) {
    const obj = valueOf(e, "ObjectId") ?? "";
    const role = roleByObj.get(obj);
    const p = valueOf(e, "ParentObjectId");
    if (!role || keys.roles[role.id] !== obj || !p) continue;
    const parent = roleByObj.get(p);
    if (parent && parent !== role) role.parentId = parent.id;
    else issue("unknownRef", `Role[${obj}].ParentObjectId`, `parent role ${p} is not in the file; read as a top role`);
  }
  for (const role of roles) {
    const seen = new Set<string>([role.id]);
    let at = role.parentId;
    while (at !== undefined) {
      if (seen.has(at)) { issue("cycle", `Role[${keys.roles[role.id]}].ParentObjectId`, "the role is its own ancestor; read as a top role"); delete role.parentId; break; }
      seen.add(at);
      at = roles.find((x) => x.id === at)?.parentId;
    }
  }
  roles.sort((a, b) => cmp(a.id, b.id));

  // Resource curves, keyed by ObjectId.
  const curves: ResourceCurve[] = [];
  for (const e of elements(root, "ResourceCurve")) {
    noteUnread("ResourceCurve", e);
    const id = valueOf(e, "ObjectId") ?? "";
    const w = `ResourceCurve[${id}]`;
    if (id === "" || id in keys.curves) { issue(id === "" ? "emptyId" : "duplicateId", w, "a curve has no ObjectId or repeats one; skipped"); continue; }
    const vals = child(e, "Values");
    const values = CURVE_VALUE_ELEMENTS.map((n) => (vals ? num(valueOf(vals, n)) : undefined));
    if (values.some((v) => v === undefined || v < 0) || !values.some((v) => v! > 0)) {
      issue("badCurve", w, "the curve's values are not 21 numbers, zero or more, with one above zero; skipped");
      continue;
    }
    curves.push({ id, name: valueOf(e, "Name") ?? "", values: values as number[] });
    keys.curves[id] = id;
  }
  curves.sort((a, b) => byNum(a.id, b.id));

  // Cost accounts
  const costAccounts: CostAccount[] = [];
  const acctEls = elements(root, "CostAccount");
  const acctIds = new Set(acctEls.map((e) => valueOf(e, "ObjectId") ?? ""));
  for (const e of acctEls) {
    noteUnread("CostAccount", e);
    const id = valueOf(e, "ObjectId") ?? "";
    if (id === "" || id in keys.costAccounts) { issue(id === "" ? "emptyId" : "duplicateId", `CostAccount[${id}]`, "a cost account has no ObjectId or repeats one; skipped"); continue; }
    const a: CostAccount = { id, code: valueOf(e, "Id") ?? "", name: valueOf(e, "Name") ?? "" };
    const p = valueOf(e, "ParentObjectId");
    if (p && p !== id && acctIds.has(p)) a.parentId = p;
    costAccounts.push(a);
    keys.costAccounts[id] = id;
  }
  costAccounts.sort((a, b) => byNum(a.id, b.id));
  const acct = (v: string | undefined, where: string) => {
    if (v === undefined || v === "") return undefined;
    if (v in keys.costAccounts) return v;
    issue("unknownRef", where, `cost account ${v} is not in the file; dropped`);
    return undefined;
  };

  // Assignments and expenses
  const cents = (e: XmlElement, name: string, where: string) => {
    const v = valueOf(e, name);
    if (v === undefined || v === "") return undefined;
    const c = currencyToCents(v);
    if (c === undefined) issue("badNumber", `${where}.${name}`, `${v} is not a number; read as 0`);
    return c ?? 0;
  };
  const sum = (a: number | undefined, b: number | undefined) => (a ?? 0) + (b ?? 0);
  const assignments: Assignment[] = [];
  for (const e of elements(project, "ResourceAssignment")) {
    noteUnread("ResourceAssignment", e);
    const id = valueOf(e, "ObjectId") ?? "";
    const w = `ResourceAssignment[${id}]`;
    const act = actByObj.get(valueOf(e, "ActivityObjectId") ?? "");
    const resObj = valueOf(e, "ResourceObjectId") ?? "";
    const res = resByObj.get(resObj);
    const roleObj = valueOf(e, "RoleObjectId") ?? "";
    const role = roleByObj.get(roleObj);
    if (id === "" || !act || (!res && (resObj !== "" || !role)) || id in keys.assignments) {
      issue("unreadAssignment", w, "the assignment names no activity, resource or role the model holds; kept in the file only");
      continue;
    }
    const u = (n: string) => num(valueOf(e, n));
    const a: Assignment = {
      id, activityId: act.id, ...(res ? { resourceId: res.id } : {}), budgetedUnits: u("PlannedUnits") ?? 0,
      actualUnits: u("ActualUnits") ?? sum(u("ActualRegularUnits"), u("ActualOvertimeUnits")), remainingUnits: u("RemainingUnits") ?? 0,
      budgetedCost: cents(e, "PlannedCost", w) ?? 0,
      actualCost: cents(e, "ActualCost", w) ?? sum(cents(e, "ActualRegularCost", w), cents(e, "ActualOvertimeCost", w)),
      remainingCost: cents(e, "RemainingCost", w) ?? 0,
    };
    if (role) a.roleId = role.id;
    else if (roleObj !== "") issue("unknownRef", `${w}.RoleObjectId`, `role ${roleObj} is not in the file; dropped`);
    const curveObj = valueOf(e, "ResourceCurveObjectId") ?? "";
    if (curveObj in keys.curves) a.curveId = curveObj;
    else if (curveObj !== "") issue("unknownRef", `${w}.ResourceCurveObjectId`, `curve ${curveObj} is not in the file; read as an even spread`);
    const ca = acct(valueOf(e, "CostAccountObjectId"), `${w}.CostAccountObjectId`);
    if (ca) a.costAccountId = ca;
    const driving = p6Flag(valueOf(e, "DrivingActivityDatesFlag"));
    if (driving !== undefined) a.driving = driving;
    const linked = p6Flag(valueOf(e, "IsCostUnitsLinked"));
    if (linked !== undefined) a.costLinked = linked;
    const rt = valueOf(e, "RateType");
    if (rt !== undefined && rt !== "") {
      if (RATE_TYPE_NAMES[rt] === undefined) issue("unknownCode", `${w}.RateType`, `rate type ${rt} is not known; read as the first price`);
      else a.rateType = RATE_TYPE_NAMES[rt];
    }
    assignments.push(a);
    keys.assignments[id] = id;
  }
  assignments.sort((a, b) => byNum(a.id, b.id));
  const expenses: Expense[] = [];
  for (const e of elements(project, "ActivityExpense")) {
    noteUnread("ActivityExpense", e);
    const id = valueOf(e, "ObjectId") ?? "";
    const w = `ActivityExpense[${id}]`;
    const act = actByObj.get(valueOf(e, "ActivityObjectId") ?? "");
    if (id === "" || !act || id in keys.expenses) { issue("unreadExpense", w, "the expense names no activity of the project; kept in the file only"); continue; }
    const x: Expense = {
      id, activityId: act.id, name: valueOf(e, "ExpenseItem") ?? "", budgetedCost: cents(e, "PlannedCost", w) ?? 0,
      actualCost: cents(e, "ActualCost", w) ?? 0, remainingCost: cents(e, "RemainingCost", w) ?? 0,
    };
    const ca = acct(valueOf(e, "CostAccountObjectId"), `${w}.CostAccountObjectId`);
    if (ca) x.costAccountId = ca;
    const ac = valueOf(e, "AccrualType");
    if (ac !== undefined && ac !== "") {
      if (ACCRUAL_NAMES[ac] === undefined) issue("unknownCode", `${w}.AccrualType`, `accrual type ${ac} is not known; read as uniform`);
      else x.accrual = ACCRUAL_NAMES[ac];
    }
    expenses.push(x);
    keys.expenses[id] = id;
  }
  expenses.sort((a, b) => byNum(a.id, b.id));

  // Activity codes: global and EPS types under the root, project types of this project there or inside it.
  const typeEls = [...elements(root, "ActivityCodeType").filter((t) => codeTypeInProject(t, pid)), ...elements(project, "ActivityCodeType")];
  const codeTypes: CodeType[] = [];
  const typeById = new Map<string, CodeType>();
  for (const e of typeEls) {
    noteUnread("ActivityCodeType", e);
    const id = valueOf(e, "ObjectId") ?? "";
    if (id === "" || typeById.has(id)) { issue(id === "" ? "emptyId" : "duplicateId", `ActivityCodeType[${id}]`, "a code type has no ObjectId or repeats one; skipped"); continue; }
    const scopeText = valueOf(e, "Scope");
    if (scopeText !== undefined && scopeText !== "Global" && scopeText !== "EPS" && scopeText !== "Project")
      issue("unknownCode", `ActivityCodeType[${id}].Scope`, `code scope ${scopeText} is not known; read as global`);
    const t: CodeType = { id, name: valueOf(e, "Name") ?? "", scope: codeScopeOf(scopeText), values: [] };
    const eps = valueOf(e, "EPSObjectId");
    if (t.scope === "eps" && eps) t.epsId = eps;
    codeTypes.push(t);
    typeById.set(id, t);
    keys.codeTypes[id] = id;
    keys.codeValues[id] = {};
  }
  const valueEls = [...elements(root, "ActivityCode"), ...elements(project, "ActivityCode")]
    .filter((e) => typeById.has(valueOf(e, "CodeTypeObjectId") ?? ""));
  for (const e of valueEls) {
    noteUnread("ActivityCode", e);
    const t = typeById.get(valueOf(e, "CodeTypeObjectId")!)!;
    const id = valueOf(e, "ObjectId") ?? "";
    if (id === "" || id in keys.codeValues[t.id]!) { issue(id === "" ? "emptyId" : "duplicateId", `ActivityCode[${id}]`, "a code value has no ObjectId or repeats one; skipped"); continue; }
    t.values.push({ id, code: valueOf(e, "CodeValue") ?? "", name: valueOf(e, "Description") ?? "", parentId: valueOf(e, "ParentObjectId") } as CodeValue);
    keys.codeValues[t.id]![id] = id;
  }
  for (const t of codeTypes) {
    const ids = new Set(t.values.map((v) => v.id));
    for (const v of t.values) if (v.parentId === undefined || v.parentId === "" || v.parentId === v.id || !ids.has(v.parentId)) delete v.parentId;
    t.values.sort((a, b) => byNum(a.id, b.id));
  }
  codeTypes.sort((a, b) => byNum(a.id, b.id));
  const codeAssignments = [...actEl].flatMap(([a, e]) => elements(e, "Code").flatMap((c) => {
    const tid = valueOf(c, "TypeObjectId") ?? "", vid = valueOf(c, "ValueObjectId") ?? "";
    const t = typeById.get(tid);
    if (!t || !t.values.some((v) => v.id === vid)) {
      issue("unreadCodeAssignment", `Activity[${keys.activities[a.id]}].Code[${tid}]`, "the code names no code type or value the model holds; kept in the file only");
      return [];
    }
    return [{ activityId: a.id, codeTypeId: tid, valueId: vid }];
  })).sort((a, b) => cmp(a.activityId, b.activityId) || byNum(a.codeTypeId, b.codeTypeId) || byNum(a.valueId, b.valueId));

  // Baselines: dates and durations from each baseline project's planned dates.
  const actById = new Map(activities.map((a) => [a.id, a]));
  const baselines: Baseline[] = [];
  for (const b of mineEls) {
    noteUnread("BaselineProject", b);
    for (const e of elements(b, "Activity")) noteUnread("BaselineActivity", e);
    const id = valueOf(b, "ObjectId") ?? "";
    if (id === "" || id in keys.baselines) { issue(id === "" ? "emptyId" : "duplicateId", `BaselineProject[${id}]`, "a baseline project has no ObjectId or repeats one; kept in the file only"); continue; }
    const hpdFor = (calKey: string | undefined, actId: string) =>
      calKey !== undefined && calById.has(calKey) && calById.get(calKey)!.scope !== "resource" ? calById.get(calKey)!.hoursPerDay : hpdOf(actById.get(actId)?.calendarId);
    baselines.push(readBaselineProject(b, hpdFor, issue));
    keys.baselines[id] = id;
  }
  baselines.sort((a, b) => byNum(a.id, b.id));

  activities.sort((a, b) => cmp(a.id, b.id));
  const schedule: Schedule = {
    project: { id: projectId, name: projectName, start: start ?? "", defaultCalendarId, lagCalendar, progressMode },
    calendars, wbs, activities, relationships, resources, assignments, costAccounts, expenses, codeTypes, codeAssignments,
  };
  const dataDate = p6Day(valueOf(project, "DataDate"));
  if (dataDate) schedule.project.dataDate = dataDate;
  const mustFinishBy = p6FinishDay(valueOf(project, "MustFinishByDate"));
  if (mustFinishBy) schedule.project.mustFinishBy = mustFinishBy;
  if (roles.length) schedule.roles = roles;
  if (curves.length) schedule.curves = curves;
  if (baselines.length) schedule.baselines = baselines;
  if (currentBaseline !== undefined) {
    if (currentBaseline in keys.baselines) schedule.baselineChoice = { project: currentBaseline };
    else issue("unknownRef", `${pw}.CurrentBaselineProjectObjectId`, `baseline project ${currentBaseline} is not in the file; the project baseline is read as none`);
  }
  return finish(schedule);
}

/**
 * One baseline project as a held baseline: its ObjectId, its name (else its Id), its data date, and for each activity
 * its planned start and finish (else its start and finish) and planned duration. hpdFor gives the hours per day for
 * an activity, from its own calendar key or its activity ID. Activities with no readable dates are skipped.
 */
export function readBaselineProject(b: XmlElement, hpdFor: (calKey: string | undefined, actId: string) => number,
  issue: (code: string, where: string, message: string) => void): Baseline {
  const id = valueOf(b, "ObjectId") ?? "";
  const w = `BaselineProject[${id}]`;
  const out: Baseline = { id, name: valueOf(b, "Name") || valueOf(b, "Id") || id, activities: [] };
  const dataDate = p6Day(valueOf(b, "DataDate"));
  if (dataDate) out.dataDate = dataDate;
  const seen = new Set<string>();
  for (const e of elements(b, "Activity")) {
    const aid = valueOf(e, "Id") ?? "";
    const aw = `${w}.Activity[${valueOf(e, "ObjectId") ?? aid}]`;
    if (aid === "") { issue("emptyId", aw, "a baseline activity has no activity ID; skipped"); continue; }
    if (seen.has(aid)) { issue("duplicateId", aw, `baseline activity ${aid} is listed more than once; the later one is skipped`); continue; }
    const start = p6Day(valueOf(e, "PlannedStartDate")) ?? p6Day(valueOf(e, "StartDate"));
    let finish = p6FinishDay(valueOf(e, "PlannedFinishDate")) ?? p6FinishDay(valueOf(e, "FinishDate"));
    if (!start || !finish) { issue("baselineDates", aw, `baseline activity ${aid} has no readable planned dates; skipped`); continue; }
    if (finish < start) { issue("baselineDates", aw, `baseline activity ${aid} finishes before it starts; its finish is read as its start`); finish = start; }
    seen.add(aid);
    const type = ACTIVITY_TYPES[valueOf(e, "Type") ?? ""];
    const milestone = type === "startMilestone" || type === "finishMilestone";
    const hours = num(valueOf(e, "PlannedDuration")) ?? 0;
    const duration = milestone ? 0 : hoursToDays(Math.max(0, hours), hpdFor(valueOf(e, "CalendarObjectId") || undefined, aid), `${aw}.PlannedDuration`, issue);
    out.activities.push({ id: aid, start, finish, duration } satisfies BaselineActivity);
  }
  out.activities.sort((x, y) => cmp(x.id, y.id));
  return out;
}

/** A boolean element: true or false (1 or 0 also read); anything else is undefined. */
export function p6Flag(v: string | undefined): boolean | undefined {
  const t = v?.trim().toLowerCase();
  return t === "true" || t === "1" ? true : t === "false" || t === "0" ? false : undefined;
}
