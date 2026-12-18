// Project XML (the published XML Data Interchange schema) to the schedule model. Element names, order and coded
// values are listed with their sources in docs/MSPDI.md.
//
// readMspdi takes the file text and returns the model, the whole parsed file (every byte, for the writer to put
// back), the file keys behind each model record, the elements the model does not read, and issues as data. It never
// throws.
//
// Mapping, in short:
// - Summary tasks are WBS nodes and the other tasks activities; the outline levels give the tree. Activities with no
//   summary above them sit under a node for the project. The project summary task (UID 0) and blank rows are left in
//   the file.
// - The ID people see is the task text field the file's extended attributes name "Activity ID" (it holds the WBS
//   node's id on summary tasks), else the UID. Resources take Code, else the UID.
// - Durations are working time; hours become workdays with the hours per day of the task's calendar, found from the
//   calendar's working times. Lags are tenths of a minute on the successor's calendar.
// - Costs in the file are in cents; rates are currency per hour.
// - Assignments of cost resources are the model's expenses, named after the resource.
// - Task outline codes 1 to 10 are activity code types, with ids "1" to "10".

import {
  type Activity, type ActivityType, type Assignment, type Baseline, type BaselineActivity, type Calendar, type CalendarException, type CodeType,
  type Constraint, type ConstraintType, type DateString, type DurationType, type Expense, type Relationship,
  type RelationshipType, type Resource, type ResourceRate, type Schedule, type WbsNode, type Weekday, isDateString,
} from "../../engine/model";
import { type XmlDoc, type XmlElement, type XmlIssue, child, elements, itemsOf, parseXml, rootOf, valueOf } from "./xml";

export type MspdiIssue = XmlIssue;

/** Task Type: 0 fixed units, 1 fixed duration, 2 fixed work. */
export const TASK_TYPE_CODES: Record<string, DurationType> = {
  "0": "fixedUnitsPerTime", "1": "fixedDurationAndUnits", "2": "fixedUnits",
};
/** PredecessorLink Type: 0 FF, 1 FS, 2 SF, 3 SS. */
export const LINK_TYPE_CODES: Record<string, RelationshipType> = { "0": "FF", "1": "FS", "2": "SF", "3": "SS" };
/** ConstraintType: 0 as soon as possible (no constraint) to 7 finish no later than. */
export const CONSTRAINT_TYPE_CODES: Record<string, ConstraintType | undefined> = {
  "0": undefined, "1": "asLateAsPossible", "2": "startOn", "3": "finishOn", "4": "startOnOrAfter",
  "5": "startOnOrBefore", "6": "finishOnOrAfter", "7": "finishOnOrBefore",
};
/** DayType: 1 Sunday to 7 Saturday; 0 marks an exception day in the older form. */
export const DAY_TYPES: Record<string, Weekday> = { "1": "sun", "2": "mon", "3": "tue", "4": "wed", "5": "thu", "6": "fri", "7": "sat" };
/** Duration and lag formats counted in elapsed time (em, eh, ed, ew, emo and their estimated forms). */
export const ELAPSED_FORMATS = new Set(["4", "6", "8", "10", "12", "36", "38", "40", "42", "44"]);
export const PERCENT_FORMATS = new Set(["19", "20", "51", "52"]);

/** Field ids of task Text1 to Text10 and task Outline Code1 to Outline Code10 (docs/MSPDI.md). */
export const TEXT_FIELDS = ["188743731", "188743734", "188743737", "188743740", "188743743", "188743746", "188743747", "188743748", "188743749", "188743750"];
export const OUTLINE_CODE_FIELDS = ["188744096", "188744098", "188744100", "188744102", "188744104", "188744106", "188744108", "188744110", "188744112", "188744114"];
/** The extended attribute alias that marks the text field holding ids. */
export const ID_ALIAS = "Activity ID";
/** The resource UID the file uses for an assignment with no resource. */
export const NO_RESOURCE = "-65535";

/** The child elements each record the reader uses takes from the file. Anything else is kept and listed as unread. */
export const READ_ELEMENTS: Record<string, readonly string[]> = {
  Project: ["Name", "Title", "StartDate", "StatusDate", "BaselineForEarnedValue", "CalendarUID", "MinutesPerDay", "DefaultTaskType", "ExtendedAttributes", "OutlineCodes", "Calendars", "Tasks", "Resources", "Assignments"],
  Calendar: ["UID", "Name", "IsBaseCalendar", "BaseCalendarUID", "WeekDays", "Exceptions"],
  Task: [
    "UID", "Name", "Type", "IsNull", "WBS", "OutlineNumber", "OutlineLevel", "Duration", "DurationFormat", "Milestone",
    "Summary", "ExternalTask", "PercentComplete", "ActualStart", "ActualFinish", "RemainingDuration", "ConstraintType",
    "CalendarUID", "ConstraintDate", "Deadline", "PhysicalPercentComplete", "EarnedValueMethod", "PredecessorLink",
    "ExtendedAttribute", "OutlineCode", "Baseline",
  ],
  Resource: ["UID", "Name", "Type", "IsNull", "Code", "MaxUnits", "StandardRate", "CalendarUID", "IsCostResource", "Rates"],
  Assignment: ["UID", "TaskUID", "ResourceUID", "ActualCost", "ActualWork", "Cost", "RemainingCost", "RemainingWork", "Work"],
};

export interface MspdiKeys {
  /** Model id to the file's key (UID, or outline code field id), per collection. */
  calendars: Record<string, string>;
  wbs: Record<string, string>;
  activities: Record<string, string>;
  resources: Record<string, string>;
  /** Expense name to the UID of the cost resource that carries it. */
  costResources: Record<string, string>;
  assignments: Record<string, string>;
  expenses: Record<string, string>;
  codeTypes: Record<string, string>;
  /** Model baseline id to the baseline's Number in the file, 0 (Baseline) to 10 (Baseline10). */
  baselines: Record<string, string>;
  /** The field id of the task text field holding ids, when the file names one. */
  idField?: string;
  /** The model WBS node that stands for the project summary task, when the reader made one. */
  projectNode?: string;
}

export interface MspdiReadResult {
  /** Undefined when the file holds no project. */
  schedule?: Schedule;
  doc: XmlDoc;
  keys: MspdiKeys;
  /** Child elements not read, per record kind, sorted. */
  unread: Record<string, string[]>;
  issues: MspdiIssue[];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byNum = (a: string, b: string) => {
  const x = Number(a), y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) && x !== y ? x - y : cmp(a, b);
};

/** The day of a dateTime written YYYY-MM-DDTHH:MM:SS. */
export function mspdiDay(v: string | undefined): DateString | undefined {
  const d = (v ?? "").trim().slice(0, 10);
  return isDateString(d) ? d : undefined;
}

export const addDays = (d: DateString, n: number) =>
  new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)) + n)).toISOString().slice(0, 10);

/** The day a finish falls on: midnight belongs to the day before. */
export function mspdiFinishDay(v: string | undefined): DateString | undefined {
  const d = mspdiDay(v);
  if (d === undefined) return undefined;
  return /^\d{4}-\d{2}-\d{2}T00:00(:00(\.0+)?)?$/.test((v ?? "").trim()) ? addDays(d, -1) : d;
}

/** The data date a status date gives: the day itself at midnight, else the day after (the status date ends progress). */
export function statusDay(v: string | undefined): DateString | undefined {
  const d = mspdiDay(v);
  if (!d) return undefined;
  const t = (v ?? "").trim();
  return t.length === 10 || /T00:00(:00(\.0+)?)?$/.test(t) ? d : addDays(d, 1);
}

/** Hours in an xsd:duration such as PT16H0M0S. A day counts 24 hours; years and months are not read. */
export function durationHours(v: string | undefined): number | undefined {
  const m = /^\s*(-)?P(?:(\d+(?:\.\d*)?)D)?(?:T(?:(\d+(?:\.\d*)?)H)?(?:(\d+(?:\.\d*)?)M)?(?:(\d+(?:\.\d*)?)S)?)?\s*$/.exec(v ?? "");
  if (!m || (v ?? "").trim() === "P" || /T\s*$/.test(v ?? "")) return undefined;
  const h = Number(m[2] ?? 0) * 24 + Number(m[3] ?? 0) + Number(m[4] ?? 0) / 60 + Number(m[5] ?? 0) / 3600;
  const r = Math.round(h * 1e9) / 1e9;
  return m[1] && r !== 0 ? -r : r;
}

/** A whole-number amount from decimal text, rounded half away from zero on the digits. */
export function decimalToWhole(v: string | undefined): number | undefined {
  const m = /^\s*([-+])?(\d*)(?:\.(\d*))?(?:[eE][-+]?\d+)?\s*$/.exec(v ?? "");
  if (!m || (m[2] === "" && (m[3] ?? "") === "")) return undefined;
  if (/[eE]/.test(v ?? "")) {
    const n = Math.round(Math.abs(Number(v)));
    return Number.isSafeInteger(n) ? (Number(v) < 0 && n !== 0 ? -n : n) : undefined;
  }
  let n = Number(m[2] || "0");
  if (Number((m[3] ?? "0")[0] ?? "0") >= 5) n += 1;
  if (!Number.isSafeInteger(n)) return undefined;
  return m[1] === "-" && n !== 0 ? -n : n;
}

/** Decimal text to integer cents (two places moved), rounded half away from zero. */
export function currencyToCents(v: string | undefined): number | undefined {
  const m = /^\s*([-+])?(\d*)(?:\.(\d*))?\s*$/.exec(v ?? "");
  if (!m || (m[2] === "" && (m[3] ?? "") === "")) return undefined;
  const frac = (m[3] ?? "").padEnd(3, "0");
  return decimalToWhole(`${m[1] ?? ""}${m[2] || "0"}${frac.slice(0, 2)}.${frac.slice(2)}`);
}

export const num = (v: string | undefined): number | undefined => {
  if (v === undefined || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
export const flag = (v: string | undefined) => v === "1" || v === "true";

/** Minutes from midnight of a time HH:MM:SS. */
const minutes = (t: string | undefined) => {
  const m = /^\s*(\d{2}):(\d{2})(?::(\d{2}))?/.exec(t ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) + Number(m[3] ?? 0) / 60 : undefined;
};

/** Hours of working time in a WorkingTimes element; a span ending at midnight runs to the end of the day. */
export function workingHours(e: XmlElement | undefined): number | undefined {
  if (!e) return undefined;
  let total = 0, any = false;
  for (const w of elements(e, "WorkingTime")) {
    const f = minutes(valueOf(w, "FromTime")), t = minutes(valueOf(w, "ToTime"));
    if (f === undefined || t === undefined) continue;
    total += (t <= f ? t + 24 * 60 : t) - f;
    any = true;
  }
  return any ? Math.round((total / 60) * 1e6) / 1e6 : undefined;
}

/** The days of an exception's time period, first to last; a period ending at midnight ends the day before. */
export function periodDays(from: string | undefined, to: string | undefined, limit = 3660): DateString[] | undefined {
  const f = mspdiDay(from), t = mspdiFinishDay(to) ?? f;
  if (!f || !t || t < f) return f && t ? [f] : undefined;
  const out: DateString[] = [];
  for (let d = f; d <= t && out.length <= limit; d = addDays(d, 1)) out.push(d);
  return out.length > limit ? undefined : out;
}

/** A daily exception every day (or with no recurrence) covers its period; other patterns are not read. */
export function plainException(x: XmlElement): boolean {
  const type = valueOf(x, "Type");
  return (type === undefined || type === "1" || type === "9") && (num(valueOf(x, "Period")) ?? 1) === 1;
}

/** What a Calendar element says, before base calendars are applied. */
export interface CalendarRead {
  uid: string;
  name: string;
  isBase: boolean;
  baseUid?: string;
  /** Weekdays the calendar sets, with their hours when it gives them. */
  days: Partial<Record<Weekday, { working: boolean; hours?: number }>>;
  exceptions: CalendarException[];
  /** The longest worked exception day's hours, for a calendar whose week names no working day. */
  exceptionHours?: number;
}

export function readCalendarElement(c: XmlElement, issue: (code: string, where: string, message: string) => void): CalendarRead {
  const uid = valueOf(c, "UID") ?? "";
  const w = `Calendar[${uid}]`;
  const baseUid = valueOf(c, "BaseCalendarUID");
  const isBaseText = valueOf(c, "IsBaseCalendar");
  const out: CalendarRead = {
    uid, name: valueOf(c, "Name") ?? "", isBase: isBaseText === undefined ? !baseUid || baseUid === "-1" : flag(isBaseText),
    days: {}, exceptions: [],
  };
  if (baseUid && baseUid !== "-1") out.baseUid = baseUid;
  const byDate = new Map<string, CalendarException>();
  const addException = (days: DateString[], working: boolean, name: string | undefined, times?: XmlElement) => {
    const h = working ? workingHours(times) : undefined;
    if (h !== undefined && h > 0) out.exceptionHours = Math.max(out.exceptionHours ?? 0, h);
    for (const date of days) {
      const e: CalendarException = { date, working };
      if (name) e.name = name;
      byDate.set(date, e);
    }
  };
  for (const d of itemsOf(c, "WeekDays", "WeekDay")) {
    const type = valueOf(d, "DayType") ?? "";
    const working = flag(valueOf(d, "DayWorking"));
    if (type === "0") {
      const tp = child(d, "TimePeriod");
      const days = periodDays(valueOf(tp, "FromDate"), valueOf(tp, "ToDate"));
      if (!days) { issue("badException", `${w}.WeekDays`, "an exception day has no readable period; skipped"); continue; }
      addException(days, working, undefined, child(d, "WorkingTimes"));
      continue;
    }
    const day = DAY_TYPES[type];
    if (!day) { issue("unknownCode", `${w}.WeekDays`, `day type ${type || "(empty)"} is not known; skipped`); continue; }
    const hours = working ? workingHours(child(d, "WorkingTimes")) : undefined;
    out.days[day] = hours === undefined ? { working } : { working, hours };
  }
  for (const x of itemsOf(c, "Exceptions", "Exception")) {
    const name = valueOf(x, "Name");
    const tp = child(x, "TimePeriod");
    if (!plainException(x)) {
      issue("recurringException", `${w}.Exceptions[${name ?? valueOf(tp, "FromDate") ?? ""}]`,
        "a recurring exception is not read; only exceptions over a plain period are");
      continue;
    }
    const days = periodDays(valueOf(tp, "FromDate"), valueOf(tp, "ToDate"));
    if (!days) { issue("badException", `${w}.Exceptions[${name ?? ""}]`, "an exception has no readable period; skipped"); continue; }
    addException(days, flag(valueOf(x, "DayWorking")), name, child(x, "WorkingTimes"));
  }
  if (child(c, "WorkWeeks")) issue("workWeeksNotRead", `${w}.WorkWeeks`, "work weeks for date ranges are not read; the default week is used");
  out.exceptions = [...byDate.values()].sort((a, b) => cmp(a.date, b.date));
  return out;
}

/** Calendars with base calendars applied: every weekday known, hours per day from the working days. */
export function resolveCalendars(reads: CalendarRead[], defaultHours: number, issue: (code: string, where: string, message: string) => void): Calendar[] {
  const byUid = new Map(reads.map((r) => [r.uid, r]));
  const chain = (r: CalendarRead) => {
    const out = [r];
    for (let at = r.baseUid; at !== undefined && out.length <= reads.length; ) {
      const b = byUid.get(at);
      if (!b || out.includes(b)) break;
      out.push(b);
      at = b.baseUid;
    }
    return out;
  };
  const order: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  return reads.map((r) => {
    const w = `Calendar[${r.uid}]`;
    const ch = chain(r);
    const day = (d: Weekday) => ch.map((x) => x.days[d]).find((x) => x !== undefined);
    const known = order.some((d) => day(d) !== undefined);
    if (!known) issue("noWorkWeek", `${w}.WeekDays`, "the calendar names no work week; read as Monday to Friday");
    const workweek = known ? order.filter((d) => day(d)?.working) : order.slice(0, 5);
    const hours = workweek.map((d) => day(d)?.hours).filter((h): h is number => h !== undefined && h > 0);
    // A week with no working day (a calendar of listed workdays) takes its hours from the worked exception days, not
    // from the project's minutes per day, which belong to another calendar (volume test, 2026-12-17).
    const listed = ch.map((x) => x.exceptionHours).find((x) => x !== undefined);
    let hoursPerDay = hours.length ? Math.max(...hours) : listed ?? defaultHours;
    if (!(hoursPerDay > 0 && hoursPerDay <= 24)) hoursPerDay = 8;
    const cal: Calendar = {
      id: r.uid, name: r.name, scope: r.isBase ? "global" : "resource", workweek, hoursPerDay, exceptions: r.exceptions,
    };
    if (r.baseUid !== undefined) {
      if (byUid.has(r.baseUid)) cal.baseCalendarId = r.baseUid;
      else issue("unknownRef", `${w}.BaseCalendarUID`, `base calendar ${r.baseUid} is not in the file; dropped`);
    }
    return cal;
  });
}

/** Where each task sits: its outline level, read from OutlineLevel, else OutlineNumber, else 1. */
export const outlineLevel = (t: XmlElement) => {
  const l = num(valueOf(t, "OutlineLevel"));
  if (l !== undefined && Number.isInteger(l) && l >= 0) return l;
  const n = valueOf(t, "OutlineNumber");
  return n ? n.split(".").length : 1;
};

/** How the reader sees a task element. */
export type TaskKind = "project" | "blank" | "external" | "summary" | "activity";
export const taskKind = (t: XmlElement): TaskKind => {
  if (valueOf(t, "UID") === "0" || outlineLevel(t) === 0) return "project";
  if (flag(valueOf(t, "IsNull"))) return "blank";
  if (flag(valueOf(t, "ExternalTask"))) return "external";
  if (flag(valueOf(t, "Summary"))) return "summary";
  return "activity";
};

/** The value of a task's extended attribute for a field id. */
export const extendedValue = (t: XmlElement, fieldId: string | undefined) =>
  fieldId === undefined ? undefined : valueOf(elements(t, "ExtendedAttribute").find((x) => valueOf(x, "FieldID") === fieldId), "Value");

/** A WBS node's own code: its WBS text less its parent's WBS text and a dot. */
export const ownCode = (wbs: string | undefined, parentWbs: string | undefined, outlineNumber: string | undefined) => {
  if (wbs === undefined || wbs === "") return outlineNumber?.split(".").pop() ?? "";
  if (parentWbs && wbs.startsWith(`${parentWbs}.`)) return wbs.slice(parentWbs.length + 1);
  return wbs;
};

/** The constraint a type code and date give; finish-side types take the finish day. */
export function constraintOf(type: string | undefined, date: string | undefined): Constraint | undefined | null {
  if (type === undefined || type === "") return undefined;
  if (!(type in CONSTRAINT_TYPE_CODES)) return null;
  const t = CONSTRAINT_TYPE_CODES[type];
  if (!t) return undefined;
  if (t === "asLateAsPossible") return { type: t };
  const d = t.startsWith("finish") ? mspdiFinishDay(date) : mspdiDay(date);
  return d ? { type: t, date: d } : null;
}

/** Percent complete in the activity's own measure, as the XER reader counts it; rounded to hundredths. */
export function percentFor(a: Activity, physical: number | undefined): number {
  if (a.actualFinish) return 100;
  const round = (x: number) => Math.round(Math.min(100, Math.max(0, x)) * 100) / 100;
  if (a.percentCompleteType === "physical") return round(physical ?? 0);
  if (!a.actualStart) return 0;
  const rem = a.remainingDuration ?? a.originalDuration;
  return a.originalDuration > 0 ? round(((a.originalDuration - rem) / a.originalDuration) * 100) : 0;
}

/** Whole workdays from hours; a part day is rounded and reported. */
export function hoursToDays(hours: number, hpd: number, where: string, issue: (code: string, where: string, message: string) => void) {
  const d = hours / hpd;
  const whole = Math.round(d);
  if (Math.abs(d - whole) > 1e-6) issue("partDay", where, `${hours} hours is ${Math.round(d * 1e4) / 1e4} days at ${hpd} hours a day; read as ${whole}`);
  return whole === 0 ? 0 : whole;
}

const units = (v: string | undefined) => {
  const h = durationHours(v);
  return h === undefined ? 0 : Math.round(h * 1e6) / 1e6;
};

export function readMspdi(text: string): MspdiReadResult {
  const parsed = parseXml(text);
  const doc = parsed.doc;
  const issues: MspdiIssue[] = [...parsed.issues];
  const issue = (code: string, where: string, message: string) => issues.push({ code, where, message });
  const keys: MspdiKeys = {
    calendars: {}, wbs: {}, activities: {}, resources: {}, costResources: {}, assignments: {}, expenses: {}, codeTypes: {},
    baselines: {},
  };
  const unreadSets: Record<string, Set<string>> = {};
  const noteUnread = (kind: string, e: XmlElement) => {
    const used = READ_ELEMENTS[kind]!;
    for (const c of elements(e)) {
      const n = c.name.slice(c.name.indexOf(":") + 1);
      if (!used.includes(n)) (unreadSets[kind] ??= new Set()).add(n);
    }
  };
  const finish = (schedule?: Schedule): MspdiReadResult => {
    const unread: Record<string, string[]> = {};
    for (const k of Object.keys(unreadSets).sort(cmp)) unread[k] = [...unreadSets[k]!].sort(cmp);
    return { schedule, doc, keys, unread, issues: issues.sort((a, b) => cmp(a.where, b.where) || cmp(a.code, b.code) || cmp(a.message, b.message)) };
  };

  const root = rootOf(doc);
  if (!root || root.name.slice(root.name.indexOf(":") + 1) !== "Project") {
    issue("noProject", "Project", "the file has no Project element");
    return finish();
  }
  noteUnread("Project", root);

  // Project
  const projectId = valueOf(root, "Name") || valueOf(root, "Title") || "1";
  if (!valueOf(root, "Name")) issue("noProjectName", "Project.Name", `the project has no name; its id is read as ${projectId}`);
  const projectName = valueOf(root, "Title") || projectId;
  const start = mspdiDay(valueOf(root, "StartDate"));
  if (!start) issue("badDate", "Project.StartDate", "the project has no readable start");
  const minutesPerDay = num(valueOf(root, "MinutesPerDay")) ?? 480;
  const defaultHours = minutesPerDay > 0 && minutesPerDay <= 1440 ? minutesPerDay / 60 : 8;
  const defaultTaskType = valueOf(root, "DefaultTaskType") ?? "0";

  // The text field that holds ids, and task outline codes.
  const idField = valueOf(itemsOf(root, "ExtendedAttributes", "ExtendedAttribute").find((x) => valueOf(x, "Alias") === ID_ALIAS), "FieldID");
  if (idField) keys.idField = idField;
  const codeTypes: CodeType[] = [];
  const codeFieldToType = new Map<string, CodeType>();
  for (const oc of itemsOf(root, "OutlineCodes", "OutlineCode")) {
    const fid = valueOf(oc, "FieldID") ?? "";
    const slot = OUTLINE_CODE_FIELDS.indexOf(fid);
    if (slot < 0) { issue("outlineCodeNotRead", `OutlineCode[${fid}]`, "only task outline codes 1 to 10 are read as activity codes"); continue; }
    const id = String(slot + 1);
    const vals = itemsOf(oc, "Values", "Value");
    const valIds = new Set(vals.map((v) => valueOf(v, "ValueID") ?? ""));
    const t: CodeType = {
      id, name: valueOf(oc, "Alias") || valueOf(oc, "FieldName") || `Outline Code${id}`, scope: "global",
      values: vals.map((v) => {
        const cv: CodeType["values"][number] = { id: valueOf(v, "ValueID") ?? "", code: valueOf(v, "Value") ?? "", name: valueOf(v, "Description") ?? "" };
        const p = valueOf(v, "ParentValueID");
        if (p && p !== "0" && valIds.has(p) && p !== cv.id) cv.parentId = p;
        return cv;
      }).sort((a, b) => byNum(a.id, b.id)),
    };
    codeTypes.push(t);
    codeFieldToType.set(fid, t);
    keys.codeTypes[id] = fid;
  }
  codeTypes.sort((a, b) => byNum(a.id, b.id));

  // Calendars
  const calEls = itemsOf(root, "Calendars", "Calendar");
  const calReads = calEls.map((c) => { noteUnread("Calendar", c); return readCalendarElement(c, issue); })
    .filter((r) => {
      if (r.uid === "") { issue("emptyId", "Calendar", "a calendar has no UID; skipped"); return false; }
      return true;
    }).sort((a, b) => byNum(a.uid, b.uid));
  const calendars = resolveCalendars(calReads, defaultHours, issue);
  for (const c of calendars) keys.calendars[c.id] = c.id;
  const calById = new Map(calendars.map((c) => [c.id, c]));
  let defaultCalendarId = valueOf(root, "CalendarUID") ?? "";
  if (!calById.has(defaultCalendarId)) {
    const fallback = calendars.find((c) => c.scope === "global")?.id ?? "";
    issue("unknownRef", "Project.CalendarUID", `default calendar ${defaultCalendarId || "(none)"} is not in the file; read as ${fallback || "(none)"}`);
    defaultCalendarId = fallback;
  }

  // Tasks: summary tasks are WBS nodes, the rest activities, placed by outline level.
  const taskEls = itemsOf(root, "Tasks", "Task");
  const wbs: WbsNode[] = [];
  const activities: Activity[] = [];
  const actByUid = new Map<string, Activity>();
  const actTaskEl = new Map<Activity, XmlElement>();
  const wbsWbsText = new Map<string, string | undefined>();
  const stack: { level: number; node: WbsNode }[] = [];
  const siblings = new Map<string, number>();
  let projectTask: XmlElement | undefined;
  const orphans: Activity[] = [];
  const baselineActs = new Map<number, BaselineActivity[]>();
  const idOf = (t: XmlElement, uid: string) => {
    const v = extendedValue(t, keys.idField);
    return v !== undefined && v !== "" ? v : uid;
  };
  for (const t of taskEls) {
    const uid = valueOf(t, "UID") ?? "";
    const w = `Task[${uid}]`;
    noteUnread("Task", t);
    const kind = taskKind(t);
    if (uid === "") { issue("emptyId", "Task", "a task has no UID; skipped"); continue; }
    if (kind === "project") { projectTask = t; continue; }
    if (kind === "blank") continue;
    if (kind === "external") { issue("externalTask", w, "an external task stands for another project's task; kept in the file only"); continue; }
    const level = outlineLevel(t);
    while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    const parent = stack[stack.length - 1]?.node;
    const id = idOf(t, uid);
    if (kind === "summary") {
      if (id in keys.wbs) { issue("duplicateId", w, `WBS id ${id} is used more than once; the later task is skipped`); continue; }
      const parentKey = parent?.id ?? "";
      const seq = (siblings.get(parentKey) ?? 0) + 1;
      siblings.set(parentKey, seq);
      const wbsText = valueOf(t, "WBS");
      const node: WbsNode = {
        id, code: ownCode(wbsText, parent ? wbsWbsText.get(parent.id) : undefined, valueOf(t, "OutlineNumber")),
        name: valueOf(t, "Name") ?? "", seq,
      };
      if (parent) node.parentId = parent.id;
      wbsWbsText.set(id, wbsText);
      wbs.push(node);
      keys.wbs[id] = uid;
      stack.push({ level, node });
      if (elements(t, "PredecessorLink").length) issue("summaryLink", w, "links on a summary task are not read; kept in the file only");
      continue;
    }
    if (id in keys.activities) { issue("duplicateId", w, `activity ID ${id} is used more than once; the later task is skipped`); continue; }
    let calendarId = valueOf(t, "CalendarUID") ?? "";
    if (calendarId === "" || calendarId === "-1") calendarId = defaultCalendarId;
    else if (!calById.has(calendarId)) {
      issue("unknownRef", `${w}.CalendarUID`, `calendar ${calendarId} is not in the file; read as the project calendar`);
      calendarId = defaultCalendarId;
    } else if (calById.get(calendarId)!.scope === "resource") {
      issue("resourceCalendarOnTask", `${w}.CalendarUID`, `calendar ${calendarId} is a resource calendar; read as the project calendar`);
      calendarId = defaultCalendarId;
    }
    const hpd = calById.get(calendarId)?.hoursPerDay ?? defaultHours;
    const milestone = flag(valueOf(t, "Milestone"));
    const type: ActivityType = milestone ? "finishMilestone" : "task";
    const typeCode = valueOf(t, "Type") ?? defaultTaskType;
    let durationType = TASK_TYPE_CODES[typeCode];
    if (!durationType) { issue("unknownCode", `${w}.Type`, `task type ${typeCode} is not known; read as fixed duration`); durationType = "fixedDurationAndUnits"; }
    const fmt = valueOf(t, "DurationFormat");
    if (fmt && ELAPSED_FORMATS.has(fmt)) issue("elapsedDuration", `${w}.DurationFormat`, "an elapsed duration is read as working time");
    const durText = valueOf(t, "Duration");
    const durHours = durationHours(durText);
    if (durText !== undefined && durHours === undefined) issue("badDuration", `${w}.Duration`, `duration ${durText} is not readable; read as 0`);
    const original = milestone ? 0 : hoursToDays(Math.max(0, durHours ?? 0), hpd, `${w}.Duration`, issue);
    const a: Activity = {
      id, name: valueOf(t, "Name") ?? "", wbsId: parent?.id ?? "", calendarId, type, durationType,
      percentCompleteType: valueOf(t, "EarnedValueMethod") === "1" ? "physical" : "duration",
      originalDuration: original, percentComplete: 0,
    };
    const actualStart = mspdiDay(valueOf(t, "ActualStart"));
    const actualFinish = mspdiFinishDay(valueOf(t, "ActualFinish"));
    const remText = valueOf(t, "RemainingDuration");
    if (remText !== undefined) {
      const rh = durationHours(remText);
      a.remainingDuration = actualFinish || milestone ? 0 : hoursToDays(Math.max(0, rh ?? 0), hpd, `${w}.RemainingDuration`, issue);
    }
    if (actualStart) a.actualStart = actualStart;
    if (actualFinish) {
      a.actualFinish = actualFinish;
      if (!actualStart) { a.actualStart = actualFinish; issue("finishWithoutStart", `${w}.ActualStart`, "an actual finish with no actual start; the start is read as the finish day"); }
    }
    a.percentComplete = percentFor(a, num(valueOf(t, "PhysicalPercentComplete")));
    const c1 = constraintOf(valueOf(t, "ConstraintType"), valueOf(t, "ConstraintDate"));
    if (c1 === null) issue("badConstraint", `${w}.ConstraintType`, "the constraint has an unknown type or no readable date; dropped");
    if (c1) a.constraint = c1;
    // A deadline is a target finish of its own: it moves no date (deadlines.ts).
    const dlText = valueOf(t, "Deadline");
    const deadline = mspdiFinishDay(dlText);
    if (deadline) a.deadline = deadline;
    else if (dlText !== undefined && dlText !== "" && !/^NA$/i.test(dlText)) issue("badDeadline", `${w}.Deadline`, `deadline ${dlText} is not a readable date; dropped`);
    for (const x of readTaskBaselines(t, hpd, w, issue, milestone)) {
      const list = baselineActs.get(x.number) ?? [];
      list.push({ id, start: x.start, finish: x.finish, duration: x.duration });
      baselineActs.set(x.number, list);
    }
    activities.push(a);
    actByUid.set(uid, a);
    actTaskEl.set(a, t);
    keys.activities[id] = uid;
    if (!parent) orphans.push(a);
  }
  if (orphans.length) {
    const pid = projectTask ? idOf(projectTask, "0") : "0";
    const id = pid in keys.wbs ? `${pid}-project` : pid;
    wbs.unshift({ id, code: projectId, name: projectTask ? valueOf(projectTask, "Name") || projectName : projectName, seq: 0 });
    for (const a of orphans) a.wbsId = id;
    keys.projectNode = id;
    if (projectTask) keys.wbs[id] = valueOf(projectTask, "UID") ?? "0";
  }

  // Relationships: links between activities of the file.
  const relationships: Relationship[] = [];
  for (const [succ, t] of actTaskEl) {
    for (const l of elements(t, "PredecessorLink")) {
      const predUid = valueOf(l, "PredecessorUID") ?? "";
      const w = `Task[${keys.activities[succ.id]}].PredecessorLink[${predUid}]`;
      const pred = actByUid.get(predUid);
      if (flag(valueOf(l, "CrossProject")) || !pred) {
        issue("externalLink", w, "the link reaches a task that is not an activity of this project; kept in the file only");
        continue;
      }
      const tc = valueOf(l, "Type") ?? "1";
      const type = LINK_TYPE_CODES[tc];
      if (!type) { issue("unknownCode", `${w}.Type`, `link type ${tc} is not known; skipped`); continue; }
      const fmt = valueOf(l, "LagFormat") ?? "7";
      let lag = 0;
      const raw = num(valueOf(l, "LinkLag")) ?? 0;
      if (PERCENT_FORMATS.has(fmt)) { if (raw !== 0) issue("percentLag", `${w}.LagFormat`, "a lag given as a percent of duration is not read; read as 0"); }
      else {
        const hpd = ELAPSED_FORMATS.has(fmt) ? 24 : calById.get(succ.calendarId)?.hoursPerDay ?? defaultHours;
        if (ELAPSED_FORMATS.has(fmt)) issue("elapsedLag", `${w}.LagFormat`, "an elapsed lag is counted at 24 hours a day of working time");
        lag = hoursToDays(raw / 600, hpd, `${w}.LinkLag`, issue);
      }
      relationships.push({ predId: pred.id, succId: succ.id, type, lag });
    }
  }
  relationships.sort((a, b) => cmp(a.predId, b.predId) || cmp(a.succId, b.succId) || cmp(a.type, b.type));

  // Resources: cost resources carry expenses and are not model resources.
  const resEls = itemsOf(root, "Resources", "Resource");
  const resources: Resource[] = [];
  const resByUid = new Map<string, Resource>();
  const costNameByUid = new Map<string, string>();
  for (const r of resEls) {
    const uid = valueOf(r, "UID") ?? "";
    const w = `Resource[${uid}]`;
    noteUnread("Resource", r);
    if (uid === "") { issue("emptyId", "Resource", "a resource has no UID; skipped"); continue; }
    const name = valueOf(r, "Name") ?? "";
    if (flag(valueOf(r, "IsNull")) || (uid === "0" && name === "")) continue;
    if (flag(valueOf(r, "IsCostResource")) || valueOf(r, "Type") === "2") {
      costNameByUid.set(uid, name);
      if (!(name in keys.costResources)) keys.costResources[name] = uid;
      continue;
    }
    const id = valueOf(r, "Code") || uid;
    if (id in keys.resources) { issue("duplicateId", `${w}.Code`, `resource ID ${id} is used more than once; the later resource is skipped`); continue; }
    const typeCode = valueOf(r, "Type") ?? "1";
    if (typeCode !== "0" && typeCode !== "1") issue("unknownCode", `${w}.Type`, `resource type ${typeCode} is not known; read as labor`);
    let calendarId = valueOf(r, "CalendarUID");
    if (calendarId === "-1" || calendarId === "") calendarId = undefined;
    if (calendarId !== undefined && !calById.has(calendarId)) {
      issue("unknownRef", `${w}.CalendarUID`, `calendar ${calendarId} is not in the file; dropped`);
      calendarId = undefined;
    }
    if (calendarId !== undefined && calById.get(calendarId)!.scope === "project") calendarId = undefined;
    const hpd = calById.get(calendarId ?? defaultCalendarId)?.hoursPerDay ?? defaultHours;
    const rateEls = itemsOf(r, "Rates", "Rate").filter((x) => (valueOf(x, "RateTable") ?? "0") === "0");
    let rates: ResourceRate[] = rateEls.flatMap((x) => {
      const effectiveDate = mspdiDay(valueOf(x, "RatesFrom"));
      const sr = valueOf(x, "StandardRate");
      const centsPerUnit = sr === undefined ? 0 : currencyToCents(sr);
      if (!effectiveDate || centsPerUnit === undefined) {
        issue("badRate", `${w}.Rates`, "a rate has no readable start or price; skipped");
        return [];
      }
      return [{ effectiveDate, centsPerUnit }];
    });
    if (!child(r, "Rates")) {
      const sr = currencyToCents(valueOf(r, "StandardRate"));
      if (sr !== undefined && sr !== 0 && start) rates = [{ effectiveDate: start, centsPerUnit: sr }];
    }
    const seen = new Set<string>();
    rates = rates.sort((a, b) => cmp(a.effectiveDate, b.effectiveDate)).filter((x) => {
      if (seen.has(x.effectiveDate)) { issue("duplicateRate", `${w}.Rates`, `two rates start on ${x.effectiveDate}; the later is skipped`); return false; }
      seen.add(x.effectiveDate);
      return true;
    });
    const maxUnits = num(valueOf(r, "MaxUnits")) ?? 1;
    const res: Resource = {
      id, name, type: typeCode === "0" ? "material" : "labor", unitsPerDay: Math.round(maxUnits * hpd * 1e6) / 1e6, rates,
    };
    if (calendarId !== undefined) res.calendarId = calendarId;
    resources.push(res);
    resByUid.set(uid, res);
    keys.resources[id] = uid;
  }
  resources.sort((a, b) => cmp(a.id, b.id));

  // Assignments and expenses
  const assignments: Assignment[] = [];
  const expenses: Expense[] = [];
  const cents = (v: string | undefined, where: string) => {
    if (v === undefined || v === "") return 0;
    const c = decimalToWhole(v);
    if (c === undefined) { issue("badNumber", where, `${v} is not a number; read as 0`); return 0; }
    return c;
  };
  for (const x of itemsOf(root, "Assignments", "Assignment")) {
    const uid = valueOf(x, "UID") ?? "";
    const w = `Assignment[${uid}]`;
    noteUnread("Assignment", x);
    const ruid = valueOf(x, "ResourceUID") ?? "";
    const act = actByUid.get(valueOf(x, "TaskUID") ?? "");
    if (ruid === NO_RESOURCE) continue;
    const res = resByUid.get(ruid);
    const costName = costNameByUid.get(ruid);
    if (uid === "" || !act || (!res && costName === undefined)) {
      issue("unreadAssignment", w, "the assignment names no activity or resource the model holds; kept in the file only");
      continue;
    }
    const money = {
      budgetedCost: cents(valueOf(x, "Cost"), `${w}.Cost`), actualCost: cents(valueOf(x, "ActualCost"), `${w}.ActualCost`),
      remainingCost: cents(valueOf(x, "RemainingCost"), `${w}.RemainingCost`),
    };
    if (res) {
      assignments.push({
        id: uid, activityId: act.id, resourceId: res.id, budgetedUnits: units(valueOf(x, "Work")),
        actualUnits: units(valueOf(x, "ActualWork")), remainingUnits: units(valueOf(x, "RemainingWork")), ...money,
      });
      keys.assignments[uid] = uid;
    } else {
      expenses.push({ id: uid, activityId: act.id, name: costName!, ...money });
      keys.expenses[uid] = uid;
    }
  }
  assignments.sort((a, b) => byNum(a.id, b.id));
  expenses.sort((a, b) => byNum(a.id, b.id));

  // Activity codes held on tasks.
  const codeAssignments = [...actTaskEl].flatMap(([a, t]) => elements(t, "OutlineCode").flatMap((oc) => {
    const fid = valueOf(oc, "FieldID") ?? "";
    const type = codeFieldToType.get(fid);
    const vid = valueOf(oc, "ValueID") ?? "";
    if (!type || !type.values.some((v) => v.id === vid)) {
      issue("unreadCodeAssignment", `Task[${keys.activities[a.id]}].OutlineCode[${fid}]`, "the outline code names no code type or value the model holds; kept in the file only");
      return [];
    }
    return [{ activityId: a.id, codeTypeId: type.id, valueId: vid }];
  })).sort((a, b) => cmp(a.activityId, b.activityId) || byNum(a.codeTypeId, b.codeTypeId) || cmp(a.valueId, b.valueId));

  activities.sort((a, b) => cmp(a.id, b.id));
  const schedule: Schedule = {
    project: {
      id: projectId, name: projectName, start: start ?? "", defaultCalendarId, lagCalendar: "successor", progressMode: "retainedLogic",
    },
    calendars, wbs, activities, relationships, resources, assignments, costAccounts: [], expenses, codeTypes, codeAssignments,
  };
  const dataDate = statusDay(valueOf(root, "StatusDate"));
  if (dataDate) schedule.project.dataDate = dataDate;
  // Baselines by number; the project baseline is the one earned value reads, Baseline unless the file names another.
  const baselines: Baseline[] = [...baselineActs].sort((x, y) => x[0] - y[0]).map(([n, list]) => ({
    id: String(n), name: baselineName(n), activities: list.sort((x, y) => cmp(x.id, y.id)),
  }));
  for (const b of baselines) keys.baselines[b.id] = b.id;
  if (baselines.length) schedule.baselines = baselines;
  const ev = valueOf(root, "BaselineForEarnedValue");
  const evId = ev === undefined || ev === "" ? "0" : ev;
  if (evId in keys.baselines) schedule.baselineChoice = { project: evId };
  else if (ev !== undefined && ev !== "" && baselines.length) issue("unknownRef", "Project.BaselineForEarnedValue", `baseline ${ev} holds no task dates; the project baseline is read as none`);
  return finish(schedule);
}

/** Baseline, Baseline1 to Baseline10, by number. */
export const baselineName = (n: number) => (n === 0 ? "Baseline" : `Baseline${n}`);

/**
 * A task's saved baselines: Number 0 to 10, Start, Finish and Duration. Interim plans and baselines with no readable
 * start or finish are skipped and reported; a milestone's duration is 0.
 */
export function readTaskBaselines(t: XmlElement, hpd: number, where: string, issue: (code: string, where: string, message: string) => void,
  milestone: boolean): { number: number; start: DateString; finish: DateString; duration: number }[] {
  const out: { number: number; start: DateString; finish: DateString; duration: number }[] = [];
  const seen = new Set<number>();
  for (const b of elements(t, "Baseline")) {
    const text = valueOf(b, "Number") ?? "";
    const w = `${where}.Baseline[${text}]`;
    const n = /^(?:[0-9]|10)$/.test(text) ? Number(text) : NaN;
    if (Number.isNaN(n)) { issue("baselineNumber", w, `baseline number ${text || "(none)"} is not 0 to 10; kept in the file only`); continue; }
    if (flag(valueOf(b, "Interim"))) { issue("interimPlan", w, "an interim plan is not a baseline; kept in the file only"); continue; }
    if (seen.has(n)) { issue("duplicateBaseline", w, `the task holds baseline ${n} more than once; the later is kept in the file only`); continue; }
    const start = mspdiDay(valueOf(b, "Start"));
    let finish = mspdiFinishDay(valueOf(b, "Finish"));
    if (!start || !finish) { issue("baselineDates", w, "the baseline has no readable start or finish; kept in the file only"); continue; }
    if (finish < start) finish = start;
    seen.add(n);
    const h = durationHours(valueOf(b, "Duration"));
    const duration = milestone ? 0 : hoursToDays(Math.max(0, h ?? 0), hpd, `${w}.Duration`, issue);
    out.push({ number: n, start, finish, duration });
  }
  return out.sort((x, y) => x.number - y.number);
}
