// The schedule model to Project XML. Element names, order and codes are the reader's (read.ts, docs/MSPDI.md).
//
// writeMspdi writes one schedule. Given the file it was read from (the result of readMspdi), it writes into that file:
// each record the reader read is matched back to its element by the file key, and an element's value is rewritten
// only when reading the file as it stands would not give the model's value. Elements and records the reader does not
// read, comments, spacing and the declaration are kept as written, so an unchanged model writes the file back byte
// for byte. Records the model no longer holds lose their elements; new records get new elements with new keys, laid
// out like the file and in the schema's element order. With no file it writes a new one the same way, from a file
// holding only the save version.
//
// Conversions are the reader's in reverse: workdays become hours with the hours per day of the calendar the reader
// will use; a start is written at the calendar's first working time and a finish at its last (a day ending at
// midnight writes 00:00 the next day); costs are written in cents and rates as currency per hour.

import { type Activity, type BaselineActivity, type Constraint, type ConstraintType, type DateString, type Schedule, EXTRA_PRICES, isMilestone } from "../../engine/model";
import {
  ELAPSED_FORMATS, ID_ALIAS, baselineName, LINK_TYPE_CODES, type MspdiIssue, type MspdiKeys, NO_RESOURCE,
  OUTLINE_CODE_FIELDS, PERCENT_FORMATS, TASK_TYPE_CODES, TEXT_FIELDS, addDays, constraintOf, currencyToCents,
  decimalToWhole, durationHours, extendedValue, flag, mspdiDay, mspdiFinishDay, num, ownCode, percentFor,
  plainException, readCalendarElement, resolveCalendars, statusDay, taskKind,
} from "./read";
import {
  type Layout, type XmlDoc, type XmlElement, child, cloneNode, elements, formatXml, indent, insertChild, itemsOf,
  layoutOf, makeElement, parseXml, removeChild, rootOf, setText, valueOf,
} from "./xml";

export interface MspdiWriteOptions {
  /** The file the schedule was read from and its keys, as readMspdi returned them. */
  base?: { doc: XmlDoc; keys: MspdiKeys };
}

export interface MspdiWriteResult {
  text: string;
  doc: XmlDoc;
  /** The file key each model record was written under. */
  keys: MspdiKeys & { codeValues: Record<string, Record<string, string>> };
  /** What the file cannot hold, as data. */
  issues: MspdiIssue[];
}

// Child element order, from the published 2007 schema (mspdi_pj12.xsd).
export const ORDER = {
  Project: [
    "SaveVersion", "UID", "Name", "Title", "Subject", "Category", "Company", "Manager", "Author", "CreationDate", "Revision",
    "LastSaved", "ScheduleFromStart", "StartDate", "FinishDate", "FYStartDate", "CriticalSlackLimit", "CurrencyDigits",
    "CurrencySymbol", "CurrencyCode", "CurrencySymbolPosition", "CalendarUID", "DefaultStartTime", "DefaultFinishTime",
    "MinutesPerDay", "MinutesPerWeek", "DaysPerMonth", "DefaultTaskType", "DefaultFixedCostAccrual", "DefaultStandardRate",
    "DefaultOvertimeRate", "DurationFormat", "WorkFormat", "EditableActualCosts", "HonorConstraints", "EarnedValueMethod",
    "InsertedProjectsLikeSummary", "MultipleCriticalPaths", "NewTasksEffortDriven", "NewTasksEstimated",
    "SplitsInProgressTasks", "SpreadActualCost", "SpreadPercentComplete", "TaskUpdatesResource", "FiscalYearStart",
    "WeekStartDay", "MoveCompletedEndsBack", "MoveRemainingStartsBack", "MoveRemainingStartsForward",
    "MoveCompletedEndsForward", "BaselineForEarnedValue", "AutoAddNewResourcesAndTasks", "StatusDate", "CurrentDate",
    "MicrosoftProjectServerURL", "Autolink", "NewTaskStartDate", "DefaultTaskEVMethod", "ProjectExternallyEdited",
    "ExtendedCreationDate", "ActualsInSync", "RemoveFileProperties", "AdminProject", "OutlineCodes", "WBSMasks",
    "ExtendedAttributes", "Calendars", "Tasks", "Resources", "Assignments",
  ],
  Calendar: ["UID", "Name", "IsBaseCalendar", "BaseCalendarUID", "WeekDays", "Exceptions", "WorkWeeks"],
  WeekDay: ["DayType", "DayWorking", "TimePeriod", "WorkingTimes"],
  Exception: [
    "EnteredByOccurrences", "TimePeriod", "Occurrences", "Name", "Type", "Period", "DaysOfWeek", "MonthItem",
    "MonthPosition", "Month", "MonthDay", "DayWorking", "WorkingTimes",
  ],
  Task: [
    "UID", "ID", "Name", "Type", "IsNull", "CreateDate", "Contact", "WBS", "WBSLevel", "OutlineNumber", "OutlineLevel",
    "Priority", "Start", "Finish", "Duration", "DurationFormat", "Work", "Stop", "Resume", "ResumeValid", "EffortDriven",
    "Recurring", "OverAllocated", "Estimated", "Milestone", "Summary", "Critical", "IsSubproject", "IsSubprojectReadOnly",
    "SubprojectName", "ExternalTask", "ExternalTaskProject", "EarlyStart", "EarlyFinish", "LateStart", "LateFinish",
    "StartVariance", "FinishVariance", "WorkVariance", "FreeSlack", "TotalSlack", "FixedCost", "FixedCostAccrual",
    "PercentComplete", "PercentWorkComplete", "Cost", "OvertimeCost", "OvertimeWork", "ActualStart", "ActualFinish",
    "ActualDuration", "ActualCost", "ActualOvertimeCost", "ActualWork", "ActualOvertimeWork", "RegularWork",
    "RemainingDuration", "RemainingCost", "RemainingWork", "RemainingOvertimeCost", "RemainingOvertimeWork", "ACWP", "CV",
    "ConstraintType", "CalendarUID", "ConstraintDate", "Deadline", "LevelAssignments", "LevelingCanSplit", "LevelingDelay",
    "LevelingDelayFormat", "PreLeveledStart", "PreLeveledFinish", "Hyperlink", "HyperlinkAddress", "HyperlinkSubAddress",
    "IgnoreResourceCalendar", "Notes", "HideBar", "Rollup", "BCWS", "BCWP", "PhysicalPercentComplete", "EarnedValueMethod",
    "PredecessorLink", "ActualWorkProtected", "ActualOvertimeWorkProtected", "ExtendedAttribute", "Baseline",
    "OutlineCode", "IsPublished", "StatusManager", "CommitmentStart", "CommitmentFinish", "CommitmentType", "TimephasedData",
  ],
  TaskBaseline: [
    "TimephasedData", "Number", "Interim", "Start", "Finish", "Duration", "DurationFormat", "EstimatedDuration", "Work",
    "Cost", "BCWS", "BCWP",
  ],
  PredecessorLink: ["PredecessorUID", "Type", "CrossProject", "CrossProjectName", "LinkLag", "LagFormat"],
  TaskExtendedAttribute: ["FieldID", "Value", "ValueGUID", "DurationFormat"],
  TaskOutlineCode: ["FieldID", "ValueID", "ValueGUID"],
  Resource: [
    "UID", "ID", "Name", "Type", "IsNull", "Initials", "Phonetics", "NTAccount", "MaterialLabel", "Code", "Group",
    "WorkGroup", "EmailAddress", "Hyperlink", "HyperlinkAddress", "HyperlinkSubAddress", "MaxUnits", "PeakUnits",
    "OverAllocated", "AvailableFrom", "AvailableTo", "Start", "Finish", "CanLevel", "AccrueAt", "Work", "RegularWork",
    "OvertimeWork", "ActualWork", "RemainingWork", "ActualOvertimeWork", "RemainingOvertimeWork", "PercentWorkComplete",
    "StandardRate", "StandardRateFormat", "Cost", "OvertimeRate", "OvertimeRateFormat", "OvertimeCost", "CostPerUse",
    "ActualCost", "ActualOvertimeCost", "RemainingCost", "RemainingOvertimeCost", "WorkVariance", "CostVariance", "SV",
    "CV", "ACWP", "CalendarUID", "Notes", "BCWS", "BCWP", "IsGeneric", "IsInactive", "IsEnterprise", "BookingType",
    "ActualWorkProtected", "ActualOvertimeWorkProtected", "ActiveDirectoryGUID", "CreationDate", "ExtendedAttribute",
    "Baseline", "OutlineCode", "IsCostResource", "AssnOwner", "AssnOwnerGuid", "IsBudget", "AvailabilityPeriods", "Rates",
    "TimephasedData",
  ],
  Rate: ["RatesFrom", "RatesTo", "RateTable", "StandardRate", "StandardRateFormat", "OvertimeRate", "OvertimeRateFormat", "CostPerUse"],
  Assignment: [
    "UID", "TaskUID", "ResourceUID", "PercentWorkComplete", "ActualCost", "ActualFinish", "ActualOvertimeCost",
    "ActualOvertimeWork", "ActualStart", "ActualWork", "ACWP", "Confirmed", "Cost", "CostRateTable", "CostVariance", "CV",
    "Delay", "Finish", "FinishVariance", "Hyperlink", "HyperlinkAddress", "HyperlinkSubAddress", "WorkVariance",
    "HasFixedRateUnits", "FixedMaterial", "LevelingDelay", "LevelingDelayFormat", "LinkedFields", "Milestone", "Notes",
    "Overallocated", "OvertimeCost", "OvertimeWork", "PeakUnits", "RegularWork", "RemainingCost", "RemainingOvertimeCost",
    "RemainingOvertimeWork", "RemainingWork", "ResponsePending", "Start", "Stop", "Resume", "StartVariance", "Summary",
    "SV", "Units", "UpdateNeeded", "VAC", "Work", "WorkContour", "BCWS", "BCWP", "BookingType", "ActualWorkProtected",
    "ActualOvertimeWorkProtected", "CreationDate", "AssnOwner", "AssnOwnerGuid", "BudgetCost", "BudgetWork",
    "ExtendedAttribute", "Baseline", "TimephasedData",
  ],
  ExtendedAttribute: [
    "FieldID", "FieldName", "CFType", "Guid", "ElemType", "MaxMultiValues", "UserDef", "Alias", "SecondaryPID",
    "AutoRollDown", "DefaultGuid", "Ltuid", "PhoneticAlias", "RollupType", "CalculationType", "Formula", "RestrictValues",
    "ValuelistSortOrder", "AppendNewValues", "Default", "ValueList",
  ],
  OutlineCode: [
    "Guid", "FieldID", "FieldName", "Alias", "PhoneticAlias", "Values", "Enterprise", "EnterpriseOutlineCodeAlias",
    "ResourceSubstitutionEnabled", "LeafOnly", "AllLevelsRequired", "OnlyTableValuesAllowed", "Masks",
  ],
  Value: ["ValueID", "FieldGUID", "Type", "ParentValueID", "Value", "Description"],
} as const;

/** A new file before the model is merged in: the declaration, the namespace MPXJ's schema binding uses, the save version. */
export const NEW_FILE =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Project xmlns="http://schemas.microsoft.com/project">\n  <SaveVersion>12</SaveVersion>\n</Project>\n';
/** RatesTo of the last rate: the latest date the file's dates are taken to reach. */
export const LAST_RATE_DAY = "2049-12-31";

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byNum = (a: string, b: string) => {
  const x = Number(a), y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) && x !== y ? x - y : cmp(a, b);
};
const NUMERIC_KEY = /^[1-9]\d{0,9}$/;
const MODEL_CONSTRAINT_CODE: Record<ConstraintType, string> = {
  asLateAsPossible: "1", startOn: "2", finishOn: "3", startOnOrAfter: "4", startOnOrBefore: "5", finishOnOrAfter: "6",
  finishOnOrBefore: "7", mandatoryStart: "2", mandatoryFinish: "3",
};
const codeFor = <T>(map: Record<string, T>, v: T) => Object.keys(map).find((k) => map[k] === v) ?? "";
const quiet = () => undefined;

/** Hours as an xsd:duration, PT#H#M#S, seconds to three places at most. */
export function formatDuration(hours: number): string {
  const neg = hours < 0;
  const ms = Math.round(Math.abs(hours) * 3_600_000);
  const h = Math.floor(ms / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000), s = (ms % 60_000) / 1000;
  return `${neg && ms > 0 ? "-" : ""}PT${h}H${m}M${s}S`;
}

/** A number as text without float tails, to six places. */
export const formatNumber = (n: number) => {
  const r = Math.round(n * 1e6) / 1e6;
  return String(r === 0 ? 0 : r);
};

/** Integer cents as currency text with two places, for rates. */
export function centsToCurrency(c: number): string {
  const a = Math.abs(c);
  return `${c < 0 ? "-" : ""}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

/** Working times for a day of the given hours: one span from 08:00 up to 16 hours, else two spans meeting at noon. */
export function daySpans(hoursPerDay: number): [number, number][] {
  const m = Math.round(hoursPerDay * 60);
  if (m <= 16 * 60) return [[8 * 60, 8 * 60 + m]];
  return [[24 * 60 - m, 12 * 60], [12 * 60, 24 * 60]];
}
const hhmm = (min: number) => `${String(Math.floor((min % 1440) / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}:00`;
const workingTimes = (hoursPerDay: number) =>
  makeElement("WorkingTimes", daySpans(hoursPerDay).map(([f, t]) =>
    makeElement("WorkingTime", [makeElement("FromTime", hhmm(f)), makeElement("ToTime", hhmm(t))])));

/** The written start and finish of a day on a calendar of the given hours. */
export function dayStart(d: DateString, hoursPerDay: number) {
  return `${d}T${hhmm(daySpans(hoursPerDay)[0]![0])}`;
}
export function dayFinish(d: DateString, hoursPerDay: number) {
  const end = daySpans(hoursPerDay).at(-1)![1];
  return end >= 1440 ? `${addDays(d, 1)}T00:00:00` : `${d}T${hhmm(end)}`;
}

/** Model ids to file keys: a record the base holds keeps its key; else its own id when free and numeric; else the next free number. */
function allocate(ids: string[], base: Record<string, string> | undefined, used: Set<string>, idIsKey: boolean): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of ids) {
    const b = base?.[id];
    if (b !== undefined) out.set(id, b);
  }
  for (const id of ids) {
    if (out.has(id)) continue;
    if (idIsKey && NUMERIC_KEY.test(id) && !used.has(id)) { out.set(id, id); used.add(id); }
  }
  let next = Math.max(0, ...[...used].map(Number).filter(Number.isSafeInteger)) + 1;
  for (const id of ids) {
    if (out.has(id)) continue;
    while (used.has(String(next))) next++;
    out.set(id, String(next));
    used.add(String(next));
  }
  return out;
}

interface Ctx {
  layout: Layout;
}

/**
 * Sets one child element's value when reading the old value would not give the model's. want undefined takes the
 * element out. same defaults to equal text.
 */
function field(ctx: Ctx, parent: XmlElement, depth: number, order: readonly string[], name: string, want: string | undefined,
  same: (old: string | undefined) => boolean = (old) => old === want) {
  const el = child(parent, name);
  const old = el ? valueOf(parent, name) : undefined;
  if (same(old)) return false;
  if (want === undefined) { if (el) removeChild(parent, el); return true; }
  if (el) setText(el, want);
  else insertChild(parent, makeElement(name, want), order, depth, ctx.layout);
  return true;
}

/** Replaces a child element wholesale (or takes it out when content is undefined), in schema order. */
function replace(ctx: Ctx, parent: XmlElement, depth: number, order: readonly string[], el: XmlElement | undefined) {
  const name = el?.name;
  return (old: XmlElement | undefined) => {
    if (old) {
      const k = parent.children.indexOf(old);
      if (el) { parent.children[k] = indent(el, depth + 1, ctx.layout); return; }
      removeChild(parent, old);
      return;
    }
    if (el && name) insertChild(parent, el, order, depth, ctx.layout);
  };
}

function collection(ctx: Ctx, root: XmlElement, name: string): XmlElement {
  return child(root, name) ?? insertChild(root, makeElement(name, undefined), ORDER.Project, 0, ctx.layout);
}

export function writeMspdi(schedule: Schedule, options: MspdiWriteOptions = {}): MspdiWriteResult {
  // Records in key order, so the same schedule writes the same bytes whatever order its lists are in.
  const byId = <T extends { id: string }>(l: T[]) => [...l].sort((a, b) => byNum(a.id, b.id));
  const s: Schedule = {
    ...schedule, calendars: byId(schedule.calendars), wbs: byId(schedule.wbs), activities: byId(schedule.activities),
    relationships: [...schedule.relationships].sort((a, b) => cmp(a.predId, b.predId) || cmp(a.succId, b.succId) || cmp(a.type, b.type)),
    resources: byId(schedule.resources), assignments: byId(schedule.assignments), expenses: byId(schedule.expenses),
    codeTypes: byId(schedule.codeTypes).map((t) => ({ ...t, values: byId(t.values) })),
    codeAssignments: [...schedule.codeAssignments].sort((a, b) => cmp(a.activityId, b.activityId) || byNum(a.codeTypeId, b.codeTypeId)),
  };
  const issues: MspdiIssue[] = [];
  const issue = (code: string, where: string, message: string) => issues.push({ code, where, message });
  const base = options.base;
  const bk = base?.keys;
  const doc: XmlDoc = base ? { nodes: base.doc.nodes.map(cloneNode) } : parseXml(NEW_FILE).doc;
  const root = rootOf(doc)!;
  const ctx: Ctx = { layout: layoutOf(doc) };
  const keys: MspdiWriteResult["keys"] = {
    calendars: {}, wbs: {}, activities: {}, resources: {}, costResources: {}, assignments: {}, expenses: {}, codeTypes: {},
    codeValues: {}, baselines: {},
  };
  const P = ORDER.Project;

  // What the model holds that the file cannot.
  const pr = s.project;
  if (pr.mustFinishBy) issue("notHeld", "project.mustFinishBy", "the file holds no must-finish-by date for a project scheduled from its start; not written");
  if (pr.progressMode !== "retainedLogic") issue("notHeld", "project.progressMode", `progress mode ${pr.progressMode} is not held; the file reads as retained logic`);
  if (pr.lagCalendar !== "successor") issue("notHeld", "project.lagCalendar", `lags are written in ${pr.lagCalendar} hours but the file reads them on the successor's calendar`);
  if (s.costAccounts.length) issue("notHeld", "costAccounts", "the file holds no cost accounts; not written");
  for (const a of s.activities)
    if (a.suspendDate !== undefined || a.resumeDate !== undefined)
      issue("notHeld", `activities[${a.id}].suspendDate`, "suspend and resume dates are not written to Project XML; the suspended days read back as work");

  // Calendars
  const calIds = s.calendars.map((c) => c.id);
  const calEls = new Map(itemsOf(root, "Calendars", "Calendar").map((c) => [valueOf(c, "UID") ?? "", c]));
  const calKey = allocate(calIds, bk?.calendars, new Set(calEls.keys()), true);
  const calModelByUid = new Map([...calKey].map(([id, uid]) => [uid, id]));
  const calById = new Map(s.calendars.map((c) => [c.id, c]));
  const hpdOf = (calId: string | undefined) => calById.get(calId ?? pr.defaultCalendarId)?.hoursPerDay ?? calById.get(pr.defaultCalendarId)?.hoursPerDay ?? 8;
  const defaultHours = hpdOf(pr.defaultCalendarId);

  // Project fields
  field(ctx, root, 0, P, "Title", pr.name, (old) => (old || pr.id) === pr.name);
  const title = valueOf(root, "Title");
  field(ctx, root, 0, P, "Name", pr.id, (old) => (old || title || "1") === pr.id);
  if (!base) field(ctx, root, 0, P, "ScheduleFromStart", "1");
  field(ctx, root, 0, P, "StartDate", pr.start ? dayStart(pr.start, defaultHours) : undefined, (old) => mspdiDay(old) === (pr.start || undefined));
  if (!child(root, "CurrencyCode")) field(ctx, root, 0, P, "CurrencyCode", "USD");
  field(ctx, root, 0, P, "CalendarUID", calKey.get(pr.defaultCalendarId), (old) => calModelByUid.get(old ?? "") === pr.defaultCalendarId);
  const mpd = Math.round(defaultHours * 60);
  if (field(ctx, root, 0, P, "MinutesPerDay", String(mpd), (old) => base !== undefined && (num(old) ?? 480) === mpd) || !base) {
    const days = calById.get(pr.defaultCalendarId)?.workweek.length ?? 5;
    field(ctx, root, 0, P, "MinutesPerWeek", String(mpd * days));
  }
  field(ctx, root, 0, P, "StatusDate", pr.dataDate ? `${pr.dataDate}T00:00:00` : undefined, (old) => statusDay(old) === pr.dataDate);

  // Calendars: each matched by UID, week and exceptions rewritten together when either reads differently.
  const calsEl = s.calendars.length || calEls.size ? collection(ctx, root, "Calendars") : undefined;
  for (const c of s.calendars) {
    const uid = calKey.get(c.id)!;
    keys.calendars[c.id] = uid;
    let el = calEls.get(uid);
    if (!el) el = insertChild(calsEl!, makeElement("Calendar", [makeElement("UID", uid)]), ["Calendar"], 1, ctx.layout);
    const w = `calendars[${c.id}]`;
    if (c.scope === "project") issue("notHeld", `${w}.scope`, "the file holds no project calendars; written as a base calendar");
    const isBase = c.scope !== "resource";
    const baseUid = c.baseCalendarId !== undefined ? calKey.get(c.baseCalendarId) : undefined;
    field(ctx, el, 2, ORDER.Calendar, "Name", c.name, (old) => (old ?? "") === c.name);
    // The base UID first: with no IsBaseCalendar, the reader takes a calendar with a base for a resource calendar.
    field(ctx, el, 2, ORDER.Calendar, "BaseCalendarUID", baseUid, (old) => (old === undefined || old === "-1" ? undefined : old) === baseUid);
    field(ctx, el, 2, ORDER.Calendar, "IsBaseCalendar", isBase ? "1" : "0", (old) => {
      const b = valueOf(el, "BaseCalendarUID");
      return (old === undefined ? !b || b === "-1" : flag(old)) === isBase;
    });
    // Read the element as it stands, against the model's base calendar.
    const read = readCalendarElement(el, quiet);
    const baseCal = c.baseCalendarId !== undefined ? calById.get(c.baseCalendarId) : undefined;
    const virtualBase = baseCal ? [{
      uid: "\u0000base", name: "", isBase: true,
      days: Object.fromEntries((["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const).map((d) => [d, { working: baseCal.workweek.includes(d), hours: baseCal.hoursPerDay }])),
      exceptions: [],
    }] : [];
    const asRead = resolveCalendars([{ ...read, baseUid: baseCal ? "\u0000base" : undefined }, ...virtualBase], defaultHours, quiet)[0]!;
    const sameWeek = asRead.workweek.join() === c.workweek.join() && asRead.hoursPerDay === c.hoursPerDay;
    const want = [...c.exceptions].sort((a, b) => cmp(a.date, b.date));
    const sameExc = JSON.stringify(read.exceptions) === JSON.stringify(want.map((e) => (e.name ? { date: e.date, working: e.working, name: e.name } : { date: e.date, working: e.working })));
    if (!sameWeek || !sameExc) {
      const days = (["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const).map((d, k) => {
        const working = c.workweek.includes(d);
        return makeElement("WeekDay", [
          makeElement("DayType", String(k + 1)), makeElement("DayWorking", working ? "1" : "0"),
          ...(working ? [workingTimes(c.hoursPerDay)] : []),
        ]);
      });
      replace(ctx, el, 2, ORDER.Calendar, makeElement("WeekDays", days))(child(el, "WeekDays"));
      // Recurring exceptions the reader does not read stay, after the ones it writes.
      const keep = itemsOf(el, "Exceptions", "Exception").filter((x) => !plainException(x)).map(cloneNode);
      const list = [...exceptionElements(want, c.hoursPerDay), ...keep];
      replace(ctx, el, 2, ORDER.Calendar, list.length ? makeElement("Exceptions", list) : undefined)(child(el, "Exceptions"));
    }
  }
  const keptCalUids = new Set(calKey.values());
  for (const [uid, el] of calEls) if (bk && uid in invert(bk.calendars) && !keptCalUids.has(uid)) removeChild(child(root, "Calendars")!, el);

  // Baselines: numbers 0 to 10. A baseline read from the file keeps its number, one numbered 0 to 10 takes that
  // number, the rest the lowest free numbers in id order; past eleven they are not written.
  const baseList = byId(s.baselines ?? []);
  const blNumber = new Map<string, number>();
  const taken = new Set<number>();
  const free = (n: number | undefined) => n !== undefined && Number.isInteger(n) && n >= 0 && n <= 10 && !taken.has(n);
  const assign = (id: string, n: number) => { blNumber.set(id, n); taken.add(n); };
  for (const b of baseList) { const n = bk?.baselines?.[b.id]; if (n !== undefined && free(Number(n))) assign(b.id, Number(n)); }
  for (const b of baseList) if (!blNumber.has(b.id) && /^(?:[0-9]|10)$/.test(b.id) && free(Number(b.id))) assign(b.id, Number(b.id));
  for (const b of baseList) {
    if (blNumber.has(b.id)) continue;
    const n = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].find((k) => !taken.has(k));
    if (n === undefined) { issue("baselineNotHeld", `baselines[${b.id}]`, "the file holds eleven baselines at most; not written"); continue; }
    assign(b.id, n);
  }
  const blByNumber = new Map([...blNumber].map(([id, n]) => [n, id]));
  const blActs = new Map<string, Map<number, BaselineActivity>>();
  const actIds = new Set(s.activities.map((a) => a.id));
  for (const b of baseList) {
    const n = blNumber.get(b.id);
    if (n === undefined) continue;
    keys.baselines[b.id] = String(n);
    const w = `baselines[${b.id}]`;
    if (b.name !== baselineName(n)) issue("baselineName", `${w}.name`, `the file names baselines by number; ${b.name} reads back as ${baselineName(n)}`);
    if (b.dataDate !== undefined) issue("notHeld", `${w}.dataDate`, "the file holds no data date for a baseline; not written");
    const missing = b.activities.filter((x) => !actIds.has(x.id)).length;
    if (missing) issue("baselineActivityNotHeld", `${w}.activities`, `${missing} baseline activit${missing === 1 ? "y names a task" : "ies name tasks"} the schedule no longer holds; not written`);
    for (const x of b.activities) {
      const m = blActs.get(x.id) ?? new Map<number, BaselineActivity>();
      m.set(n, x);
      blActs.set(x.id, m);
    }
  }
  const choice = s.baselineChoice ?? {};
  const evBack = (old: string | undefined) => blByNumber.get(Number(old === undefined || old === "" ? "0" : old));
  if (choice.project === undefined) {
    if (evBack(valueOf(root, "BaselineForEarnedValue")) !== undefined) issue("notHeld", "baselineChoice.project", "the file always reads a project baseline when it holds Baseline; it reads back as the one earned value uses");
  } else if (blNumber.has(choice.project)) {
    field(ctx, root, 0, P, "BaselineForEarnedValue", String(blNumber.get(choice.project)), (old) => evBack(old) === choice.project);
  }
  for (const role of ["primary", "secondary", "tertiary"] as const)
    if (choice[role] !== undefined) issue("notHeld", `baselineChoice.${role}`, `the file holds the earned value baseline only; the ${role} baseline choice is not written`);

  // Tasks: keys for WBS nodes and activities share the UID space; UID 0 is the project summary task.
  const tasksEl0 = child(root, "Tasks");
  const baseTasks = itemsOf(root, "Tasks", "Task");
  const taskByUid = new Map(baseTasks.map((t) => [valueOf(t, "UID") ?? "", t]));
  const baseIndex = new Map(baseTasks.map((t, k) => [valueOf(t, "UID") ?? "", k]));
  const heldUids = new Set([...Object.values(bk?.wbs ?? {}), ...Object.values(bk?.activities ?? {})]);
  const projectNode = bk?.projectNode !== undefined && s.wbs.some((n) => n.id === bk.projectNode) ? bk.projectNode : undefined;
  const usedUids = new Set([...taskByUid.keys(), "0"]);
  // Project XML makes a task a summary only over the tasks below it, so a WBS element with no activity anywhere
  // beneath it would read back as a task of its own; it is left out and listed.
  const filled = new Set<string>();
  const parentOf = new Map(s.wbs.map((n) => [n.id, n.parentId]));
  for (const a of s.activities) {
    for (let id: string | undefined = a.wbsId; id !== undefined && !filled.has(id); id = parentOf.get(id)) filled.add(id);
  }
  const wbsList = s.wbs.filter((n) => n.id !== projectNode && filled.has(n.id));
  for (const n of s.wbs) if (n.id !== projectNode && !filled.has(n.id)) issue("emptyWbs", `wbs[${n.id}]`, `WBS ${n.code} holds no activities; a summary task needs tasks under it, so it is left out`);
  const wbsKey = allocate(wbsList.map((n) => n.id), bk?.wbs, usedUids, true);
  const actKey = allocate(s.activities.map((a) => a.id), bk?.activities, usedUids, true);
  if (projectNode !== undefined && bk!.wbs[projectNode] !== undefined) keys.wbs[projectNode] = bk!.wbs[projectNode]!;
  if (projectNode !== undefined) keys.projectNode = projectNode;
  for (const [id, uid] of wbsKey) keys.wbs[id] = uid;
  for (const [id, uid] of actKey) keys.activities[id] = uid;
  const keptUids = new Set([...wbsKey.values(), ...actKey.values()]);
  // The project summary task stays whether or not the model keeps a node for it.
  const removedUids = new Set([...heldUids].filter((u) => !keptUids.has(u) && u !== "0"));
  const baseActUids = new Set(Object.values(bk?.activities ?? {}));
  const actUidToId = new Map([...actKey].map(([id, uid]) => [uid, id]));

  // The text field that holds ids, when any id is not its UID.
  let idField = bk?.idField;
  const needsId = [...wbsKey, ...actKey].some(([id, uid]) => id !== uid);
  if (needsId && idField === undefined) {
    const defs = itemsOf(root, "ExtendedAttributes", "ExtendedAttribute");
    const taken = new Set(defs.map((d) => valueOf(d, "FieldID") ?? ""));
    for (const t of baseTasks) for (const x of elements(t, "ExtendedAttribute")) taken.add(valueOf(x, "FieldID") ?? "");
    const k = TEXT_FIELDS.findIndex((f) => !taken.has(f));
    if (k < 0) issue("noIdField", "ExtendedAttributes", "task Text1 to Text10 are all in use; ids that are not UIDs are not written");
    else {
      idField = TEXT_FIELDS[k]!;
      insertChild(collection(ctx, root, "ExtendedAttributes"), makeElement("ExtendedAttribute", [
        makeElement("FieldID", idField), makeElement("FieldName", `Text${k + 1}`), makeElement("Alias", ID_ALIAS),
      ]), ["ExtendedAttribute"], 1, ctx.layout);
    }
  }
  if (idField !== undefined) keys.idField = idField;

  // Activity code types: task outline codes 1 to 10, matched by slot.
  const ocEls = new Map(itemsOf(root, "OutlineCodes", "OutlineCode").map((o) => [valueOf(o, "FieldID") ?? "", o]));
  const slots = new Map<string, number>();
  const freeSlots = new Set(OUTLINE_CODE_FIELDS.map((_, k) => k));
  for (const [f] of ocEls) { const k = OUTLINE_CODE_FIELDS.indexOf(f); if (k >= 0 && !Object.values(bk?.codeTypes ?? {}).includes(f)) freeSlots.delete(k); }
  for (const t of s.codeTypes) {
    const b = bk?.codeTypes[t.id];
    if (b !== undefined && OUTLINE_CODE_FIELDS.includes(b)) { slots.set(t.id, OUTLINE_CODE_FIELDS.indexOf(b)); freeSlots.delete(OUTLINE_CODE_FIELDS.indexOf(b)); }
  }
  for (const t of s.codeTypes) {
    if (slots.has(t.id)) continue;
    const k = Number(t.id) - 1;
    if (/^([1-9]|10)$/.test(t.id) && freeSlots.has(k)) { slots.set(t.id, k); freeSlots.delete(k); }
  }
  for (const t of s.codeTypes) {
    if (slots.has(t.id)) continue;
    const k = [...freeSlots].sort((a, b) => a - b)[0];
    if (k === undefined) { issue("notHeld", `codeTypes[${t.id}]`, "the file holds ten task outline codes; this code type is not written"); continue; }
    slots.set(t.id, k);
    freeSlots.delete(k);
  }
  const valueKey = new Map<string, Map<string, string>>();
  const keptFields = new Set<string>();
  for (const t of s.codeTypes) {
    const k = slots.get(t.id);
    if (k === undefined) continue;
    const fid = OUTLINE_CODE_FIELDS[k]!;
    keptFields.add(fid);
    keys.codeTypes[t.id] = fid;
    if (t.scope !== "global") issue("notHeld", `codeTypes[${t.id}].scope`, `outline codes have no ${t.scope === "eps" ? "EPS" : "project"} scope; reads as global`);
    const vk = allocate(t.values.map((v) => v.id), undefined, new Set(), true);
    valueKey.set(t.id, vk);
    keys.codeValues[t.id] = Object.fromEntries(vk);
    let el = ocEls.get(fid);
    if (!el) el = insertChild(collection(ctx, root, "OutlineCodes"), makeElement("OutlineCode", [makeElement("Guid", guidFor(k)), makeElement("FieldID", fid), makeElement("FieldName", `Outline Code${k + 1}`)]), ["OutlineCode"], 1, ctx.layout);
    const fieldName = valueOf(el, "FieldName");
    field(ctx, el, 2, ORDER.OutlineCode, "Alias", t.name, (old) => (old || fieldName || `Outline Code${k + 1}`) === t.name);
    const guid = valueOf(el, "Guid") ?? guidFor(k);
    const oldVals = itemsOf(el, "Values", "Value").map((v) => ({ id: valueOf(v, "ValueID") ?? "", code: valueOf(v, "Value") ?? "", name: valueOf(v, "Description") ?? "", parent: valueOf(v, "ParentValueID") ?? "" }));
    const oldIds = new Set(oldVals.map((v) => v.id));
    const norm = (v: { id: string; code: string; name: string; parent: string }) => `${v.id}\u0000${v.code}\u0000${v.name}\u0000${v.parent && v.parent !== "0" && v.parent !== v.id && oldIds.has(v.parent) ? v.parent : ""}`;
    const wantVals = t.values.map((v) => ({ id: vk.get(v.id)!, code: v.code, name: v.name, parent: v.parentId !== undefined ? vk.get(v.parentId) ?? "" : "" }));
    const sortN = (a: string, b: string) => Number(a.split("\u0000")[0]) - Number(b.split("\u0000")[0]) || cmp(a, b);
    if (oldVals.map(norm).sort(sortN).join("\n") !== wantVals.map((v) => `${v.id}\u0000${v.code}\u0000${v.name}\u0000${v.parent}`).sort(sortN).join("\n")) {
      const vals = [...wantVals].sort((a, b) => Number(a.id) - Number(b.id)).map((v) => makeElement("Value", [
        makeElement("ValueID", v.id), makeElement("FieldGUID", guid), makeElement("Type", "21"),
        ...(v.parent ? [makeElement("ParentValueID", v.parent)] : []), makeElement("Value", v.code), makeElement("Description", v.name),
      ]));
      replace(ctx, el, 2, ORDER.OutlineCode, vals.length ? makeElement("Values", vals) : undefined)(child(el, "Values"));
    }
  }
  const droppedFields = new Set(Object.values(bk?.codeTypes ?? {}).filter((f) => !keptFields.has(f)));
  for (const f of droppedFields) { const el = ocEls.get(f); if (el) removeChild(child(root, "OutlineCodes")!, el); }

  // The order of tasks: a walk of the WBS tree; siblings keep the file's order, new ones follow.
  type Item = { kind: "wbs"; id: string; level: number } | { kind: "act"; a: Activity; level: number };
  const items: Item[] = [];
  const pos = (uid: string | undefined) => (uid !== undefined && baseIndex.has(uid) ? baseIndex.get(uid)! : Infinity);
  const walk = (parent: string | undefined, level: number) => {
    const acts = s.activities.filter((a) => (parent === undefined ? a.wbsId === projectNode || !s.wbs.some((n) => n.id === a.wbsId) : a.wbsId === parent))
      .map((a) => ({ k: pos(actKey.get(a.id)), t: 0, seq: 0, id: a.id, item: { kind: "act" as const, a, level } }));
    const nodes = wbsList.filter((n) => (parent === undefined ? n.parentId === undefined || n.parentId === projectNode || !s.wbs.some((m) => m.id === n.parentId) : n.parentId === parent))
      .map((n) => ({ k: pos(wbsKey.get(n.id)), t: 1, seq: n.seq, id: n.id, item: { kind: "wbs" as const, id: n.id, level } }));
    const all = [...acts, ...nodes].sort((x, y) => (x.k !== y.k ? (x.k < y.k ? -1 : 1) : x.t - y.t || x.seq - y.seq || cmp(x.id, y.id)));
    for (const x of all) {
      items.push(x.item);
      if (x.item.kind === "wbs") walk(x.item.id, level + 1);
    }
  };
  walk(undefined, 1);
  for (const a of s.activities) if (!s.wbs.some((n) => n.id === a.wbsId)) issue("unknownRef", `activities[${a.id}].wbsId`, `WBS ${a.wbsId} is not in the schedule; written at the top level`);

  // Rebuild the task list: held tasks in walk order; the rest stay after the task they followed.
  const desired: XmlElement[] = [];
  const unheld = baseTasks.filter((t) => !keptUids.has(valueOf(t, "UID") ?? "") && !removedUids.has(valueOf(t, "UID") ?? ""));
  const after = new Map<string, XmlElement[]>();
  const lead: XmlElement[] = [], tail: XmlElement[] = [];
  const held = (x: XmlElement) => keptUids.has(valueOf(x, "UID") ?? "");
  for (const t of unheld) {
    const k = baseTasks.indexOf(t);
    const prev = baseTasks.slice(0, k).reverse().find(held);
    if (!baseTasks.slice(k + 1).some(held)) tail.push(t);
    else if (prev) after.set(valueOf(prev, "UID")!, [...(after.get(valueOf(prev, "UID")!) ?? []), t]);
    else lead.push(t);
  }
  desired.push(...lead);
  const newTask = (uid: string) => indent(makeElement("Task", [makeElement("UID", uid)]), 2, ctx.layout);
  const itemEl = new Map<Item, XmlElement>();
  for (const it of items) {
    const uid = it.kind === "wbs" ? wbsKey.get(it.id)! : actKey.get(it.a.id)!;
    const el = taskByUid.get(uid) ?? newTask(uid);
    itemEl.set(it, el);
    desired.push(el, ...(after.get(uid) ?? []));
  }
  desired.push(...tail);
  const tasksEl = desired.length || tasksEl0 ? tasksEl0 ?? collection(ctx, root, "Tasks") : undefined;
  if (tasksEl) {
    const same = desired.length === baseTasks.length && desired.every((t, k) => t === baseTasks[k]);
    if (!same) {
      const kids = tasksEl.children;
      const firstEl = kids.findIndex((c) => c.kind === "element");
      const inner = firstEl > 0 && kids[firstEl - 1]!.kind === "text" && /^\s+$/.test((kids[firstEl - 1] as { raw: string }).raw)
        ? (kids[firstEl - 1] as { raw: string }).raw : ctx.layout.eol + ctx.layout.unit.repeat(2);
      const last = kids[kids.length - 1];
      const outer = last && last.kind === "text" && /^\s+$/.test(last.raw) && firstEl >= 0 ? last.raw : ctx.layout.eol + ctx.layout.unit;
      const others = kids.filter((c) => c.kind === "raw" || (c.kind === "element" && c.name !== "Task" && !c.name.endsWith(":Task")));
      if (tasksEl.close === undefined) { tasksEl.open = tasksEl.open.replace(/\s*\/>$/, ">"); tasksEl.close = `</${tasksEl.name}>`; }
      tasksEl.children = desired.length || others.length
        ? [...[...others, ...desired].flatMap((e) => [{ kind: "text" as const, raw: inner }, e]), { kind: "text", raw: outer }]
        : [];
    }
  }

  // Each task's fields.
  const T = ORDER.Task;
  const wbsText = new Map<string, string>();
  const outline: number[] = [];
  let rowId = 1;
  for (const t of desired) field(ctx, t, 2, T, "ID", taskKind(t) === "project" ? "0" : String(rowId++));
  for (const it of items) {
    const t = itemEl.get(it)!;
    const uid = valueOf(t, "UID")!;
    outline.length = it.level;
    outline[it.level - 1] = (outline[it.level - 1] ?? 0) + 1;
    const outlineNumber = outline.slice(0, it.level).map((n) => n ?? 1).join(".");
    const id = it.kind === "wbs" ? it.id : it.a.id;
    // The id text field.
    const idEl = idField !== undefined ? elements(t, "ExtendedAttribute").find((x) => valueOf(x, "FieldID") === idField) : undefined;
    const oldId = idField !== undefined ? extendedValue(t, idField) : undefined;
    if ((oldId !== undefined && oldId !== "" ? oldId : uid) !== id) {
      if (id === uid) { if (idEl) removeChild(t, idEl); }
      else if (idField === undefined) { /* reported above */ }
      else if (idEl) field(ctx, idEl, 3, ORDER.TaskExtendedAttribute, "Value", id);
      else insertChild(t, makeElement("ExtendedAttribute", [makeElement("FieldID", idField), makeElement("Value", id)]), T, 2, ctx.layout);
    }
    if (it.kind === "wbs") {
      const n = s.wbs.find((x) => x.id === it.id)!;
      const parentText = n.parentId !== undefined ? wbsText.get(n.parentId) : undefined;
      field(ctx, t, 2, T, "Name", n.name, (old) => (old ?? "") === n.name);
      field(ctx, t, 2, T, "OutlineNumber", outlineNumber);
      field(ctx, t, 2, T, "OutlineLevel", String(it.level));
      const full = parentText ? `${parentText}.${n.code}` : n.code;
      field(ctx, t, 2, T, "WBS", full, (old) => ownCode(old, parentText, outlineNumber) === n.code);
      wbsText.set(n.id, valueOf(t, "WBS") ?? full);
      field(ctx, t, 2, T, "Summary", "1", (old) => flag(old));
      continue;
    }
    writeActivity(ctx, t, it.a, uid, outlineNumber, it.level);
  }

  function writeActivity(ctx: Ctx, t: XmlElement, a: Activity, uid: string, outlineNumber: string, level: number) {
    const w = `activities[${a.id}]`;
    const hpd = hpdOf(a.calendarId);
    const fresh = !taskByUid.has(uid);
    field(ctx, t, 2, T, "Name", a.name, (old) => (old ?? "") === a.name);
    let dt = a.durationType;
    if (dt === "fixedDurationAndUnitsPerTime") { issue("notHeld", `${w}.durationType`, "fixed duration and units per time is written as fixed duration"); dt = "fixedDurationAndUnits"; }
    const defaultType = valueOf(root, "DefaultTaskType") ?? "0";
    field(ctx, t, 2, T, "Type", codeFor(TASK_TYPE_CODES, dt), (old) => TASK_TYPE_CODES[old ?? defaultType] === dt);
    field(ctx, t, 2, T, "OutlineNumber", outlineNumber);
    field(ctx, t, 2, T, "OutlineLevel", String(level));
    const ms = isMilestone(a.type);
    if (a.type === "startMilestone") issue("notHeld", `${w}.type`, "milestones have no start or finish kind in the file; reads as a finish milestone");
    if (a.type === "levelOfEffort" || a.type === "resourceDependent" || a.type === "wbsSummary")
      issue("notHeld", `${w}.type`, `activity type ${a.type} is written as a task`);
    // Whole days as the reader counts them; a part day is rewritten.
    const days = (old: string | undefined) => {
      const h = durationHours(old);
      if (h === undefined) return undefined;
      const d = Math.max(0, h) / hpd, r = Math.round(d);
      return Math.abs(d - r) < 1e-6 ? r : NaN;
    };
    const durChanged = field(ctx, t, 2, T, "Duration", formatDuration(ms ? 0 : a.originalDuration * hpd), (old) => ms ? true : (days(old) ?? 0) === a.originalDuration);
    if (fresh) field(ctx, t, 2, T, "DurationFormat", "7");
    field(ctx, t, 2, T, "Milestone", ms ? "1" : "0", (old) => flag(old) === ms);
    field(ctx, t, 2, T, "Summary", "0", (old) => !flag(old));
    // Progress
    const physical = a.percentCompleteType === "physical";
    if (a.percentCompleteType === "units") issue("notHeld", `${w}.percentCompleteType`, "units percent complete is written as duration percent complete");
    const pct = Math.round(a.percentComplete);
    const derived = percentFor({ ...a, percentCompleteType: "duration" }, undefined);
    if (!physical && derived !== a.percentComplete)
      issue("percentDerived", `${w}.percentComplete`, `percent complete ${a.percentComplete} reads back as ${derived}, from the durations`);
    if (physical && pct !== a.percentComplete) issue("percentRounded", `${w}.percentComplete`, `the file holds whole percents; ${a.percentComplete} is written as ${pct}`);
    const dp = Math.round(derived);
    field(ctx, t, 2, T, "PercentComplete", String(dp), (old) => (num(old) ?? 0) === dp);
    field(ctx, t, 2, T, "ActualStart", a.actualStart ? dayStart(a.actualStart, hpd) : undefined, (old) => mspdiDay(old) === a.actualStart);
    field(ctx, t, 2, T, "ActualFinish", a.actualFinish ? dayFinish(a.actualFinish, hpd) : undefined, (old) => mspdiFinishDay(old) === a.actualFinish);
    const rem = a.remainingDuration;
    const remChanged = field(ctx, t, 2, T, "RemainingDuration", rem === undefined ? undefined : formatDuration((ms ? 0 : rem) * hpd), (old) => {
      if (old === undefined || rem === undefined) return old === undefined && rem === undefined;
      return a.actualFinish || ms ? rem === 0 : days(old) === rem;
    });
    if (fresh || durChanged || remChanged) {
      const actual = a.actualStart ? Math.max(0, a.originalDuration - (rem ?? (a.actualFinish ? 0 : a.originalDuration))) : 0;
      field(ctx, t, 2, T, "ActualDuration", a.actualStart && !ms ? formatDuration(actual * hpd) : undefined);
    }
    // Constraints: the primary as the constraint type; the deadline as the deadline. A task holds one constraint.
    const expressible = (c?: Constraint): Constraint | undefined => {
      if (!c) return undefined;
      if (c.type === "mandatoryStart") return { type: "startOn", date: c.date };
      if (c.type === "mandatoryFinish") return { type: "finishOn", date: c.date };
      return c;
    };
    const c1 = expressible(a.constraint);
    if (a.constraint && c1 !== a.constraint) issue("notHeld", `${w}.constraint`, `${a.constraint.type} is written as ${c1!.type}`);
    if (a.secondaryConstraint)
      issue("notHeld", `${w}.secondaryConstraint`, "a task holds one constraint; the secondary is not written (a deadline is held as the deadline)");
    const old1 = constraintOf(valueOf(t, "ConstraintType"), valueOf(t, "ConstraintDate")) ?? undefined;
    const sameC = (x?: Constraint, y?: Constraint) => x?.type === y?.type && x?.date === y?.date;
    if (!sameC(old1, c1)) {
      field(ctx, t, 2, T, "ConstraintType", c1 ? MODEL_CONSTRAINT_CODE[c1.type] : "0");
      const finishSide = c1?.type.startsWith("finish");
      field(ctx, t, 2, T, "ConstraintDate", c1?.date ? (finishSide ? dayFinish(c1.date, hpd) : dayStart(c1.date, hpd)) : undefined);
    }
    field(ctx, t, 2, T, "Deadline", a.deadline ? dayFinish(a.deadline, hpd) : undefined, (old) => (mspdiFinishDay(old) ?? undefined) === a.deadline);
    field(ctx, t, 2, T, "CalendarUID", calKey.get(a.calendarId), (old) => (old === undefined || old === "" || old === "-1" ? pr.defaultCalendarId : calModelByUid.get(old)) === a.calendarId);
    field(ctx, t, 2, T, "PhysicalPercentComplete", String(pct), (old) => !physical || (num(old) ?? 0) === pct);
    field(ctx, t, 2, T, "EarnedValueMethod", physical ? "1" : undefined, (old) => (old === "1") === physical);

    // Links into this task, matched by predecessor and type.
    const mine = s.relationships.filter((r) => r.succId === a.id && actKey.has(r.predId));
    const wantLinks = new Map(mine.map((r) => [`${actKey.get(r.predId)}/${codeFor(LINK_TYPE_CODES, r.type)}`, r]));
    const done = new Set<string>();
    // Lags are written in the successor's hours, as the reader counts them.
    const tenthsOf = (lag: number) => String(Math.round(lag * hpd * 600));
    for (const l of elements(t, "PredecessorLink")) {
      const pu = valueOf(l, "PredecessorUID") ?? "";
      const k = `${pu}/${valueOf(l, "Type") ?? "1"}`;
      const r = wantLinks.get(k);
      if (r && !done.has(k) && !flag(valueOf(l, "CrossProject"))) {
        done.add(k);
        const fmt = valueOf(l, "LagFormat") ?? "7";
        const readLag = (old: string | undefined) => {
          if (PERCENT_FORMATS.has(fmt) || ELAPSED_FORMATS.has(fmt)) return NaN;
          const d = (num(old) ?? 0) / 600 / hpd, k = Math.round(d);
          return Math.abs(d - k) < 1e-6 ? k : NaN;
        };
        if (field(ctx, l, 3, ORDER.PredecessorLink, "LinkLag", tenthsOf(r.lag), (old) => readLag(old) === r.lag) && (ELAPSED_FORMATS.has(fmt) || PERCENT_FORMATS.has(fmt)))
          field(ctx, l, 3, ORDER.PredecessorLink, "LagFormat", "7");
        continue;
      }
      // A link the model held or could hold and no longer wants goes; links from tasks it does not hold stay.
      if (baseActUids.has(pu) || removedUids.has(pu) || actUidToId.has(pu)) removeChild(t, l);
    }
    for (const [k, r] of wantLinks) {
      if (done.has(k)) continue;
      insertChild(t, makeElement("PredecessorLink", [
        makeElement("PredecessorUID", actKey.get(r.predId)!), makeElement("Type", codeFor(LINK_TYPE_CODES, r.type)),
        makeElement("CrossProject", "0"), makeElement("LinkLag", tenthsOf(r.lag)), makeElement("LagFormat", "7"),
      ]), T, 2, ctx.layout);
    }

    // Baselines, matched by number.
    const wantBl = blActs.get(a.id) ?? new Map<number, BaselineActivity>();
    const doneBl = new Set<number>();
    const B = ORDER.TaskBaseline;
    for (const be of elements(t, "Baseline")) {
      const text = valueOf(be, "Number") ?? "";
      if (!/^(?:[0-9]|10)$/.test(text) || flag(valueOf(be, "Interim"))) continue;
      const n = Number(text);
      if (doneBl.has(n)) continue;
      const x = wantBl.get(n);
      if (!x) {
        if (mspdiDay(valueOf(be, "Start")) && mspdiFinishDay(valueOf(be, "Finish"))) removeChild(t, be);
        continue;
      }
      doneBl.add(n);
      field(ctx, be, 3, B, "Start", dayStart(x.start, hpd), (old) => mspdiDay(old) === x.start);
      field(ctx, be, 3, B, "Finish", dayFinish(x.finish, hpd), (old) => {
        const f = mspdiFinishDay(old), st = mspdiDay(valueOf(be, "Start"));
        return f !== undefined && st !== undefined && (f < st ? st : f) === x.finish;
      });
      field(ctx, be, 3, B, "Duration", formatDuration(ms ? 0 : x.duration * hpd), (old) => ms || (days(old) ?? 0) === x.duration);
    }
    for (const [n, x] of [...wantBl].sort((p, q) => p[0] - q[0])) {
      if (ms && x.duration !== 0) issue("baselineDuration", `baselines[${blByNumber.get(n)}].activities[${a.id}]`, `${a.id} is a milestone; its baseline duration of ${x.duration} reads back as 0`);
      if (doneBl.has(n)) continue;
      insertChild(t, makeElement("Baseline", [
        makeElement("Number", String(n)), makeElement("Start", dayStart(x.start, hpd)), makeElement("Finish", dayFinish(x.finish, hpd)),
        makeElement("Duration", formatDuration(ms ? 0 : x.duration * hpd)), makeElement("DurationFormat", "7"),
      ]), T, 2, ctx.layout);
    }

    // Activity codes, one outline code element per code type.
    const codes = s.codeAssignments.filter((c) => c.activityId === a.id && keys.codeTypes[c.codeTypeId] !== undefined);
    const seen = new Set<string>();
    for (const oc of elements(t, "OutlineCode")) {
      const fid = valueOf(oc, "FieldID") ?? "";
      if (droppedFields.has(fid)) { removeChild(t, oc); continue; }
      if (!keptFields.has(fid)) continue;
      const c = codes.find((x) => keys.codeTypes[x.codeTypeId] === fid);
      if (!c || seen.has(fid)) { removeChild(t, oc); continue; }
      seen.add(fid);
      field(ctx, oc, 3, ORDER.TaskOutlineCode, "ValueID", valueKey.get(c.codeTypeId)?.get(c.valueId) ?? c.valueId);
    }
    for (const c of codes) {
      const fid = keys.codeTypes[c.codeTypeId]!;
      if (seen.has(fid)) continue;
      seen.add(fid);
      insertChild(t, makeElement("OutlineCode", [makeElement("FieldID", fid), makeElement("ValueID", valueKey.get(c.codeTypeId)?.get(c.valueId) ?? c.valueId)]), T, 2, ctx.layout);
    }
  }

  // Links in tasks the model does not hold that point at removed tasks go with them.
  for (const t of desired) for (const l of elements(t, "PredecessorLink")) if (removedUids.has(valueOf(l, "PredecessorUID") ?? "")) removeChild(t, l);

  // Resources: work and material resources, then the cost resources that carry expenses.
  const baseRes = itemsOf(root, "Resources", "Resource");
  const resByUid = new Map(baseRes.map((r) => [valueOf(r, "UID") ?? "", r]));
  const usedRes = new Set(resByUid.keys());
  const resKey = allocate(s.resources.map((r) => r.id), bk?.resources, usedRes, true);
  const expenseNames = [...new Set(s.expenses.map((e) => e.name))].sort(cmp);
  const costKey = allocate(expenseNames, bk?.costResources, usedRes, false);
  const baseAssign = itemsOf(root, "Assignments", "Assignment");
  const baseExpenseRes = new Set(baseAssign.filter((x) => (valueOf(x, "UID") ?? "") in invert(bk?.expenses ?? {})).map((x) => valueOf(x, "ResourceUID") ?? ""));
  const removedRes = new Set([
    ...Object.values(bk?.resources ?? {}).filter((u) => ![...resKey.values()].includes(u)),
    ...[...baseExpenseRes].filter((u) => ![...costKey.values()].includes(u)),
  ]);
  const resEl = s.resources.length || expenseNames.length || baseRes.length ? collection(ctx, root, "Resources") : undefined;
  let nextResId = Math.max(0, ...baseRes.map((r) => num(valueOf(r, "ID")) ?? 0)) + 1;
  const R = ORDER.Resource;
  const resourceEl = (uid: string) => {
    let el = resByUid.get(uid);
    if (!el) el = insertChild(resEl!, makeElement("Resource", [makeElement("UID", uid), makeElement("ID", String(nextResId++))]), ["Resource"], 1, ctx.layout);
    return el;
  };
  for (const r of s.resources) {
    const uid = resKey.get(r.id)!;
    keys.resources[r.id] = uid;
    const el = resourceEl(uid);
    const w = `resources[${r.id}]`;
    field(ctx, el, 2, R, "Name", r.name, (old) => (old ?? "") === r.name);
    if (r.type === "nonlabor") issue("notHeld", `${w}.type`, "the file has work and material resources only; nonlabor is written as work and reads as labor");
    const tc = r.type === "material" ? "0" : "1";
    field(ctx, el, 2, R, "Type", tc, (old) => ((old ?? "1") === "0") === (tc === "0"));
    field(ctx, el, 2, R, "Code", r.id === uid ? undefined : r.id, (old) => (old || uid) === r.id);
    const hpd = hpdOf(r.calendarId);
    const mu = r.unitsPerDay / hpd;
    if (Math.abs(Number(formatNumber(mu)) * hpd - r.unitsPerDay) > 1e-6) issue("unitsRounded", `${w}.unitsPerDay`, `${r.unitsPerDay} units a day is ${mu} of ${hpd} hours; written to six places`);
    field(ctx, el, 2, R, "MaxUnits", formatNumber(mu), (old) => Math.round((num(old) ?? 1) * hpd * 1e6) / 1e6 === r.unitsPerDay);
    const calUid = r.calendarId !== undefined ? calKey.get(r.calendarId) : undefined;
    field(ctx, el, 2, R, "CalendarUID", calUid, (old) => {
      const m = old === undefined || old === "" || old === "-1" ? undefined : calModelByUid.get(old);
      return (m !== undefined && calById.get(m)?.scope !== "project" ? m : undefined) === r.calendarId;
    });
    // Rates: table A, rewritten together when they read differently.
    const rates = [...r.rates].sort((a, b) => cmp(a.effectiveDate, b.effectiveDate));
    const ratesEl = child(el, "Rates");
    const oldA = itemsOf(el, "Rates", "Rate").filter((x) => (valueOf(x, "RateTable") ?? "0") === "0");
    const oldRates = ratesEl
      ? oldA.map((x) => `${mspdiDay(valueOf(x, "RatesFrom"))}=${valueOf(x, "StandardRate") === undefined ? 0 : currencyToCents(valueOf(x, "StandardRate"))}`)
      : (() => { const sr = currencyToCents(valueOf(el, "StandardRate")); return sr !== undefined && sr !== 0 && pr.start ? [`${pr.start}=${sr}`] : []; })();
    const wantRates = rates.map((x) => `${x.effectiveDate}=${x.centsPerUnit}`);
    if (rates.some((x) => EXTRA_PRICES.some((f) => x[f] !== undefined)))
      issue("notHeld", `resources[${r.id}].rates`, "the file holds the first price of a rate only; the second to fifth are not written");
    if ([...oldRates].sort().join() !== wantRates.join()) {
      for (const x of oldA) removeChild(ratesEl!, x);
      const now = rates.filter((x) => x.effectiveDate <= pr.start).at(-1) ?? rates[0];
      field(ctx, el, 2, R, "StandardRate", centsToCurrency(now?.centsPerUnit ?? 0));
      if (rates.length) {
        const list = ratesEl ?? insertChild(el, makeElement("Rates", undefined), R, 2, ctx.layout);
        rates.forEach((x, k) => {
          const next = rates[k + 1];
          insertChild(list, makeElement("Rate", [
            makeElement("RatesFrom", `${x.effectiveDate}T00:00:00`), makeElement("RatesTo", `${next ? addDays(next.effectiveDate, -1) : LAST_RATE_DAY}T23:59:00`),
            makeElement("RateTable", "0"), makeElement("StandardRate", centsToCurrency(x.centsPerUnit)), makeElement("StandardRateFormat", "2"),
          ]), ["Rate"], 3, ctx.layout);
        });
      } else if (ratesEl && elements(ratesEl).length === 0) removeChild(el, ratesEl);
    }
  }
  for (const name of expenseNames) {
    const uid = costKey.get(name)!;
    keys.costResources[name] = uid;
    const el = resourceEl(uid);
    field(ctx, el, 2, R, "Name", name, (old) => (old ?? "") === name);
    field(ctx, el, 2, R, "IsCostResource", "1", (old) => flag(old) || valueOf(el, "Type") === "2");
  }
  for (const [uid, el] of resByUid) if (removedRes.has(uid)) removeChild(resEl!, el);

  // Assignments and expenses share the assignment UID space.
  const asgByUid = new Map(baseAssign.map((x) => [valueOf(x, "UID") ?? "", x]));
  const usedAsg = new Set(asgByUid.keys());
  const asgKey = allocate(s.assignments.map((a) => a.id), bk?.assignments, usedAsg, true);
  const expKey = allocate(s.expenses.map((e) => e.id), bk?.expenses, usedAsg, true);
  const keptAsg = new Set([...asgKey.values(), ...expKey.values()]);
  const heldAsg = new Set([...Object.values(bk?.assignments ?? {}), ...Object.values(bk?.expenses ?? {})]);
  const asgEl = s.assignments.length || s.expenses.length || baseAssign.length ? collection(ctx, root, "Assignments") : undefined;
  const A = ORDER.Assignment;
  const unitsSame = (want: number) => (old: string | undefined) => Math.round((durationHours(old) ?? 0) * 1e6) / 1e6 === want;
  const centsSame = (want: number) => (old: string | undefined) => (old === undefined || old === "" ? 0 : decimalToWhole(old)) === want;
  const writeMoney = (el: XmlElement, x: { budgetedCost: number; actualCost: number; remainingCost: number }) => {
    field(ctx, el, 2, A, "Cost", String(x.budgetedCost), centsSame(x.budgetedCost));
    field(ctx, el, 2, A, "ActualCost", String(x.actualCost), centsSame(x.actualCost));
    field(ctx, el, 2, A, "RemainingCost", String(x.remainingCost), centsSame(x.remainingCost));
  };
  const assignmentEl = (uid: string) =>
    asgByUid.get(uid) ?? insertChild(asgEl!, makeElement("Assignment", [makeElement("UID", uid)]), ["Assignment"], 1, ctx.layout);
  if (s.roles?.length) issue("notHeld", "roles", `the file holds no roles; ${s.roles.length} role(s) not written`);
  if (s.curves?.length) issue("notHeld", "curves", `the file holds no resource curves of ours; ${s.curves.length} curve(s) not written`);
  for (const a of s.assignments) {
    const uid = asgKey.get(a.id)!;
    keys.assignments[a.id] = uid;
    const el = assignmentEl(uid);
    const w = `assignments[${a.id}]`;
    if (a.costAccountId !== undefined) issue("notHeld", `${w}.costAccountId`, "the file holds no cost accounts; not written");
    if (a.driving === false) issue("notHeld", `${w}.driving`, "the file holds no driving flag on assignments; reads back as driving");
    if (a.costLinked !== undefined) issue("notHeld", `${w}.costLinked`, "the file holds no costs linked to units flag; the costs are written as held");
    if (a.rateType !== undefined && a.rateType !== 1) issue("notHeld", `${w}.rateType`, "the file holds the first price only; reads back on it");
    if (a.roleId !== undefined)
      issue("notHeld", `${w}.roleId`, a.resourceId === undefined
        ? "the file holds no roles; the role-only assignment is written with no resource and does not read back"
        : "the file holds no roles; the role is not written");
    if (a.curveId !== undefined) issue("notHeld", `${w}.curveId`, "the file holds no resource curves of ours; reads back as an even spread");
    field(ctx, el, 2, A, "TaskUID", actKey.get(a.activityId));
    field(ctx, el, 2, A, "ResourceUID", a.resourceId === undefined ? undefined : resKey.get(a.resourceId));
    for (const [name, v] of [["Work", a.budgetedUnits], ["ActualWork", a.actualUnits], ["RemainingWork", a.remainingUnits]] as const) {
      const text = formatDuration(v);
      if (Math.abs((durationHours(text) ?? 0) - v) > 1e-6) issue("unitsRounded", `${w}.${name}`, `${v} units are written to the thousandth of a second`);
      field(ctx, el, 2, A, name, text, unitsSame(v));
    }
    writeMoney(el, a);
  }
  for (const e of s.expenses) {
    const uid = expKey.get(e.id)!;
    keys.expenses[e.id] = uid;
    const el = assignmentEl(uid);
    if (e.costAccountId !== undefined) issue("notHeld", `expenses[${e.id}].costAccountId`, "the file holds no cost accounts; not written");
    if (e.accrual !== undefined && e.accrual !== "uniform") issue("notHeld", `expenses[${e.id}].accrual`, "the file holds no accrual on an expense; reads back as uniform");
    field(ctx, el, 2, A, "TaskUID", actKey.get(e.activityId));
    field(ctx, el, 2, A, "ResourceUID", costKey.get(e.name));
    writeMoney(el, e);
  }
  for (const [uid, el] of asgByUid) {
    const tu = valueOf(el, "TaskUID") ?? "", ru = valueOf(el, "ResourceUID") ?? "";
    if ((heldAsg.has(uid) && !keptAsg.has(uid)) || removedUids.has(tu) || (ru !== NO_RESOURCE && removedRes.has(ru))) removeChild(asgEl!, el);
  }

  return {
    text: formatXml(doc), doc, keys,
    issues: issues.sort((a, b) => cmp(a.where, b.where) || cmp(a.code, b.code) || cmp(a.message, b.message)),
  };
}

const invert = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [v, k]));

/** A fixed GUID per outline code slot, so the same schedule writes the same bytes. */
const guidFor = (slot: number) => `00000000-0000-0000-0000-${String(slot + 1).padStart(12, "0")}`;

/** Percent complete from durations, as the file's PercentComplete for a physical activity. */
function durationPercent(a: Activity) {
  return Math.round(percentFor({ ...a, percentCompleteType: "duration" }, undefined));
}

/** Exceptions as elements: runs of days with the same working state and name make one exception over a period. */
function exceptionElements(list: { date: DateString; working: boolean; name?: string }[], hoursPerDay: number): XmlElement[] {
  const runs: { from: DateString; to: DateString; working: boolean; name?: string; days: number }[] = [];
  for (const e of list) {
    const last = runs[runs.length - 1];
    if (last && addDays(last.to, 1) === e.date && last.working === e.working && last.name === e.name) { last.to = e.date; last.days++; }
    else runs.push({ from: e.date, to: e.date, working: e.working, name: e.name, days: 1 });
  }
  return runs.map((r) => makeElement("Exception", [
    makeElement("EnteredByOccurrences", "0"),
    makeElement("TimePeriod", [makeElement("FromDate", `${r.from}T00:00:00`), makeElement("ToDate", `${r.to}T23:59:00`)]),
    makeElement("Occurrences", String(r.days)), ...(r.name ? [makeElement("Name", r.name)] : []), makeElement("Type", "1"),
    makeElement("DayWorking", r.working ? "1" : "0"), ...(r.working ? [workingTimes(hoursPerDay)] : []),
  ]));
}
