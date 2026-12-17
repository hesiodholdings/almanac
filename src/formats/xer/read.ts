// XER to the schedule model. Field names and coded values are listed with their sources in docs/XER.md.
//
// readXer takes the file text and returns the model for one project, the whole parsed file (every table, field and
// row as written, for the writer to put back), the file keys behind each model record, the tables and fields the
// model does not read, and issues as data. It never throws.
//
// Conversions:
// - Hours become workdays with the hours per day of the activity's calendar (lags: the calendar the project's lag
//   setting names). A part day is rounded to the nearest whole day and reported.
// - Dates keep the day. A finish written at 00:00 is the end of the day before.
// - Money becomes integer cents, rounded half away from zero from the decimal text, with no float arithmetic.

import {
  type Activity, type ActivityType, type Assignment, type Calendar, type CalendarScope, type CodeScope, type CodeType,
  type Constraint, type ConstraintType, type CostAccount, type DateString, type DurationType, type Expense,
  type LagCalendar, type PercentCompleteType, type ProgressMode, type Relationship, type RelationshipType,
  type Resource, type ResourceRate, type ResourceType, type Schedule, type WbsNode, type AccrualType, type RateType,
  type ResourceCurve, type Role, CURVE_POINTS, EXTRA_PRICES, isDateString, suspendProblem,
} from "../../engine/model";
import { calendarWeek, parseCalendarBlob } from "./calendar";
import { type XerFile, type XerIssue, parseXer, tableRecords } from "./parse";

export type Rec = Record<string, string>;

export const ACTIVITY_TYPE_CODES: Record<string, ActivityType> = {
  TT_Task: "task", TT_Rsrc: "resourceDependent", TT_Mile: "startMilestone", TT_FinMile: "finishMilestone",
  TT_LOE: "levelOfEffort", TT_WBS: "wbsSummary",
};
export const DURATION_TYPE_CODES: Record<string, DurationType> = {
  DT_FixedDrtn: "fixedDurationAndUnitsPerTime", DT_FixedDUR2: "fixedDurationAndUnits",
  DT_FixedQty: "fixedUnits", DT_FixedRate: "fixedUnitsPerTime",
};
export const PERCENT_TYPE_CODES: Record<string, PercentCompleteType> = {
  CP_Drtn: "duration", CP_Units: "units", CP_Phys: "physical",
};
export const RELATIONSHIP_CODES: Record<string, RelationshipType> = { PR_FS: "FS", PR_SS: "SS", PR_FF: "FF", PR_SF: "SF" };
export const CONSTRAINT_CODES: Record<string, ConstraintType> = {
  CS_MSOA: "startOnOrAfter", CS_MSOB: "startOnOrBefore", CS_MEOA: "finishOnOrAfter", CS_MEOB: "finishOnOrBefore",
  CS_MSO: "startOn", CS_MEO: "finishOn", CS_MANDSTART: "mandatoryStart", CS_MANDFIN: "mandatoryFinish",
  CS_ALAP: "asLateAsPossible",
};
export const RESOURCE_TYPE_CODES: Record<string, ResourceType> = { RT_Labor: "labor", RT_Equip: "nonlabor", RT_Mat: "material" };
export const CALENDAR_TYPE_CODES: Record<string, CalendarScope> = { CA_Base: "global", CA_Project: "project", CA_Rsrc: "resource" };
/** Code scope codes; an EPS-scoped type names its EPS node in wbs_id. */
export const CODE_SCOPE_CODES: Record<string, CodeScope> = { AS_Global: "global", AS_EPS: "eps", AS_Project: "project" };
/** Expense accrual codes (PROJCOST cost_load_type). */
export const ACCRUAL_CODES: Record<string, AccrualType> = { CL_Start: "start", CL_End: "end", CL_Uniform: "uniform" };
/** Assignment rate type codes (TASKRSRC rate_type), the first to fifth price. */
export const RATE_TYPE_CODES: Record<string, RateType> = {
  COST_PER_QTY: 1, COST_PER_QTY2: 2, COST_PER_QTY3: 3, COST_PER_QTY4: 4, COST_PER_QTY5: 5,
};
/** RSRCRATE columns of the second to fifth prices, beside the model fields. */
export const EXTRA_PRICE_FIELDS = EXTRA_PRICES.map((f, i) => [f, `cost_per_qty${i + 2}`] as const);
export const LAG_CALENDAR_CODES: Record<string, LagCalendar> = {
  rcal_Successor: "successor", rcal_Predecessor: "predecessor", rcal_24Hour: "twentyFourHour",
  rcal_ProjDefault: "projectDefault",
};

/** RSRCCURVDATA columns of a curve's 21 points, at 0%, 5%, ... 100% of the span. */
export const CURVE_FIELDS = Array.from({ length: CURVE_POINTS }, (_, i) => `pct_usage_${i}`);

/** The fields each table the reader uses takes from the file. Anything else is kept in the file and listed as unread. */
export const READ_FIELDS: Record<string, readonly string[]> = {
  PROJECT: ["proj_id", "proj_short_name", "clndr_id", "plan_start_date", "plan_end_date", "last_recalc_date", "export_flag"],
  SCHEDOPTIONS: ["proj_id", "sched_retained_logic", "sched_progress_override", "sched_calendar_on_relationship_lag"],
  CALENDAR: ["clndr_id", "clndr_name", "clndr_type", "base_clndr_id", "proj_id", "day_hr_cnt", "clndr_data"],
  PROJWBS: ["wbs_id", "proj_id", "parent_wbs_id", "wbs_short_name", "wbs_name", "seq_num", "proj_node_flag"],
  TASK: [
    "task_id", "proj_id", "wbs_id", "clndr_id", "task_code", "task_name", "task_type", "duration_type",
    "complete_pct_type", "phys_complete_pct", "target_drtn_hr_cnt", "remain_drtn_hr_cnt", "act_start_date",
    "act_end_date", "act_work_qty", "remain_work_qty", "cstr_type", "cstr_date", "cstr_type2", "cstr_date2",
    "suspend_date", "resume_date",
  ],
  TASKPRED: ["task_pred_id", "task_id", "pred_task_id", "proj_id", "pred_proj_id", "pred_type", "lag_hr_cnt"],
  RSRC: ["rsrc_id", "rsrc_short_name", "rsrc_name", "rsrc_type", "clndr_id", "def_qty_per_hr"],
  ROLES: ["role_id", "parent_role_id", "role_short_name", "role_name"],
  RSRCCURVDATA: ["curv_id", "curv_name", ...CURVE_FIELDS],
  RSRCRATE: ["rsrc_rate_id", "rsrc_id", "start_date", "cost_per_qty", "cost_per_qty2", "cost_per_qty3", "cost_per_qty4", "cost_per_qty5"],
  TASKRSRC: [
    "taskrsrc_id", "task_id", "proj_id", "rsrc_id", "acct_id", "target_qty", "act_reg_qty", "act_ot_qty", "remain_qty",
    "target_cost", "act_reg_cost", "act_ot_cost", "remain_cost", "rollup_dates_flag",
    "cost_qty_link_flag", "rate_type", "role_id", "curv_id",
  ],
  ACCOUNT: ["acct_id", "parent_acct_id", "acct_short_name", "acct_name"],
  PROJCOST: ["cost_item_id", "task_id", "proj_id", "acct_id", "cost_name", "target_cost", "act_cost", "remain_cost", "cost_load_type"],
  ACTVTYPE: ["actv_code_type_id", "actv_code_type", "actv_code_type_scope", "proj_id", "wbs_id"],
  ACTVCODE: ["actv_code_id", "actv_code_type_id", "parent_actv_code_id", "short_name", "actv_code_name"],
  TASKACTV: ["task_id", "actv_code_type_id", "actv_code_id", "proj_id"],
};

export interface XerKeys {
  project: string;
  /** Model id to the file's key, per collection. */
  calendars: Record<string, string>;
  wbs: Record<string, string>;
  activities: Record<string, string>;
  resources: Record<string, string>;
  roles: Record<string, string>;
  curves: Record<string, string>;
  assignments: Record<string, string>;
  costAccounts: Record<string, string>;
  expenses: Record<string, string>;
  codeTypes: Record<string, string>;
}

export interface XerReadResult {
  /** Undefined when the file holds no project. */
  schedule?: Schedule;
  file: XerFile;
  keys: XerKeys;
  unread: { tables: string[]; fields: Record<string, string[]> };
  issues: XerIssue[];
}

export interface XerReadOptions {
  /** proj_id or proj_short_name of the project to read. Default: the first project marked for export, else the first. */
  project?: string;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byKey = (a: Rec, b: Rec, k: string) => {
  const x = Number(a[k]), y = Number(b[k]);
  return Number.isFinite(x) && Number.isFinite(y) && x !== y ? x - y : cmp(a[k] ?? "", b[k] ?? "");
};

/** The day of a start or plain date written YYYY-MM-DD HH:MM. */
export function xerDay(v: string): DateString | undefined {
  const d = v.trim().slice(0, 10);
  return isDateString(d) ? d : undefined;
}

/** The day a finish falls on: 00:00 belongs to the day before. */
export function xerFinishDay(v: string): DateString | undefined {
  const d = xerDay(v);
  if (d === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2} 00:00/.test(v.trim())) return d;
  const t = Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) - 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Decimal text to integer cents, rounding half away from zero on the digits themselves. */
export function decimalToCents(v: string): number | undefined {
  const m = /^\s*(-)?(\d*)(?:\.(\d*))?\s*$/.exec(v);
  if (!m || (m[2] === "" && (m[3] ?? "") === "")) return undefined;
  const frac = (m[3] ?? "").padEnd(3, "0");
  let cents = Number(m[2] || "0") * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += 1;
  if (!Number.isSafeInteger(cents)) return undefined;
  return m[1] && cents !== 0 ? -cents : cents;
}

export const num = (v: string | undefined): number | undefined => {
  if (v === undefined || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

export function readXer(text: string, options: XerReadOptions = {}): XerReadResult {
  const parsed = parseXer(text);
  const file = parsed.file;
  const issues: XerIssue[] = [...parsed.issues];
  const issue = (code: string, where: string, message: string) => issues.push({ code, where, message });
  const keys: XerKeys = {
    project: "", calendars: {}, wbs: {}, activities: {}, resources: {}, roles: {}, curves: {}, assignments: {}, costAccounts: {},
    expenses: {}, codeTypes: {},
  };

  // Tables by name; a table that appears twice reads as one.
  const tables = new Map<string, Rec[]>();
  for (const t of file.tables) tables.set(t.name, [...(tables.get(t.name) ?? []), ...tableRecords(t)]);
  const rows = (name: string) => tables.get(name) ?? [];
  const unreadTables = [...new Set(file.tables.map((t) => t.name))].filter((n) => !(n in READ_FIELDS)).sort(cmp);
  const unreadFields: Record<string, string[]> = {};
  for (const t of file.tables) {
    const used = READ_FIELDS[t.name];
    if (!used) continue;
    const extra = t.fields.filter((f) => !used.includes(f));
    if (extra.length) unreadFields[t.name] = [...new Set([...(unreadFields[t.name] ?? []), ...extra])].sort(cmp);
  }
  const unread = { tables: unreadTables, fields: unreadFields };
  const finish = (schedule?: Schedule): XerReadResult => ({
    schedule, file, keys, unread,
    issues: issues.sort((a, b) => cmp(a.where, b.where) || cmp(a.code, b.code) || cmp(a.message, b.message)),
  });

  // Project
  const projects = rows("PROJECT");
  const proj = options.project !== undefined
    ? projects.find((p) => p.proj_id === options.project || p.proj_short_name === options.project)
    : projects.find((p) => p.export_flag === "Y") ?? projects[0];
  if (!proj) {
    issue("noProject", "PROJECT", options.project !== undefined ? `no project ${options.project} in the file` : "the file holds no project");
    return finish();
  }
  const pid = proj.proj_id!;
  keys.project = pid;
  const mine = (r: Rec) => r.proj_id === undefined || r.proj_id === "" || r.proj_id === pid;

  // Calendars: global and resource calendars, and project calendars of this project.
  const calendars: Calendar[] = [];
  const hoursPerDay = new Map<string, number>();
  for (const r of [...rows("CALENDAR")].sort((a, b) => byKey(a, b, "clndr_id"))) {
    const id = r.clndr_id!;
    const w = `CALENDAR[${id}]`;
    const scope = CALENDAR_TYPE_CODES[r.clndr_type!];
    if (!scope) { issue("unknownCode", `${w}.clndr_type`, `calendar type ${r.clndr_type} is not known; read as global`); }
    if (scope === "project" && r.proj_id !== pid) continue;
    const blob = r.clndr_data ? parseCalendarBlob(r.clndr_data) : undefined;
    if (r.clndr_data && !blob) issue("badCalendarData", `${w}.clndr_data`, "the calendar data is not well formed; read as Monday to Friday");
    const week = blob ? calendarWeek(blob) : { exceptions: [], shiftHours: [] as number[] };
    if (!week.workweek) issue("noWorkWeek", `${w}.clndr_data`, "the calendar names no work week; read as Monday to Friday");
    let hpd = num(r.day_hr_cnt);
    if (hpd === undefined || hpd <= 0 || hpd > 24) {
      hpd = week.shiftHours.length ? Math.max(...week.shiftHours) : 8;
      issue("noHoursPerDay", `${w}.day_hr_cnt`, `hours per day missing or out of range; read as ${hpd}`);
    }
    hoursPerDay.set(id, hpd);
    const cal: Calendar = {
      id, name: r.clndr_name ?? "", scope: scope ?? "global",
      workweek: week.workweek ?? ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: hpd, exceptions: week.exceptions,
    };
    if (r.base_clndr_id) cal.baseCalendarId = r.base_clndr_id;
    calendars.push(cal);
    keys.calendars[id] = id;
  }
  const calIds = new Set(calendars.map((c) => c.id));
  for (const c of calendars)
    if (c.baseCalendarId !== undefined && !calIds.has(c.baseCalendarId)) {
      issue("unknownRef", `CALENDAR[${c.id}].base_clndr_id`, `base calendar ${c.baseCalendarId} is not in the file; dropped`);
      delete c.baseCalendarId;
    }

  // Schedule options
  const opts = rows("SCHEDOPTIONS").find((r) => r.proj_id === pid);
  let lagCalendar: LagCalendar = "successor";
  let progressMode: ProgressMode = "retainedLogic";
  if (opts) {
    const lc = LAG_CALENDAR_CODES[opts.sched_calendar_on_relationship_lag ?? ""];
    if (lc) lagCalendar = lc;
    else if (opts.sched_calendar_on_relationship_lag)
      issue("unknownCode", "SCHEDOPTIONS.sched_calendar_on_relationship_lag", `lag calendar ${opts.sched_calendar_on_relationship_lag} is not known; read as successor`);
    if (opts.sched_retained_logic === "Y") progressMode = "retainedLogic";
    else if (opts.sched_progress_override === "Y") progressMode = "progressOverride";
    else progressMode = "actualDates";
  }

  const pw = `PROJECT[${pid}]`;
  const start = xerDay(proj.plan_start_date ?? "");
  if (!start) issue("badDate", `${pw}.plan_start_date`, "the project has no readable planned start");
  if (!calIds.has(proj.clndr_id ?? "")) issue("unknownRef", `${pw}.clndr_id`, `default calendar ${proj.clndr_id} is not in the file`);
  const defaultCalendarId = proj.clndr_id ?? "";

  // WBS: the project's own node is the root, coded with the project ID.
  const wbsRows = rows("PROJWBS").filter((r) => r.proj_id === pid).sort((a, b) => byKey(a, b, "wbs_id"));
  const wbsIds = new Set(wbsRows.map((r) => r.wbs_id!));
  const wbs: WbsNode[] = wbsRows.map((r) => {
    const node: WbsNode = { id: r.wbs_id!, code: r.wbs_short_name ?? "", name: r.wbs_name ?? "", seq: Math.trunc(num(r.seq_num) ?? 0) };
    if (r.proj_node_flag !== "Y" && r.parent_wbs_id) {
      if (wbsIds.has(r.parent_wbs_id)) node.parentId = r.parent_wbs_id;
      else issue("unknownRef", `PROJWBS[${r.wbs_id}].parent_wbs_id`, `parent ${r.parent_wbs_id} is not in the project; read as a top node`);
    }
    keys.wbs[node.id] = node.id;
    return node;
  });
  const rootWbs = wbsRows.find((r) => r.proj_node_flag === "Y");

  // Activities
  const actByTask = new Map<string, Activity>();
  const activities: Activity[] = [];
  const toDays = (hours: number, hpd: number, where: string): number => {
    const d = hours / hpd;
    const whole = Math.round(d);
    if (Math.abs(d - whole) > 1e-9) issue("partDay", where, `${hours} hours is ${d} days at ${hpd} hours a day; read as ${whole}`);
    return whole === 0 ? 0 : whole;
  };
  const constraint = (type: string | undefined, date: string | undefined, where: string): Constraint | undefined => {
    if (!type) return undefined;
    const t = CONSTRAINT_CODES[type];
    if (!t) { issue("unknownCode", where, `constraint type ${type} is not known; dropped`); return undefined; }
    if (t === "asLateAsPossible") return { type: t };
    const finishSide = t === "finishOnOrAfter" || t === "finishOnOrBefore" || t === "finishOn" || t === "mandatoryFinish";
    const d = finishSide ? xerFinishDay(date ?? "") : xerDay(date ?? "");
    if (!d) { issue("badDate", where, `constraint ${type} has no readable date; dropped`); return undefined; }
    return { type: t, date: d };
  };
  const taskRows = rows("TASK").filter((r) => r.proj_id === pid).sort((a, b) => cmp(a.task_code ?? "", b.task_code ?? "") || byKey(a, b, "task_id"));
  for (const r of taskRows) {
    const w = `TASK[${r.task_id}]`;
    const id = r.task_code ?? "";
    if (!id) { issue("emptyId", `${w}.task_code`, "an activity has no activity ID; skipped"); continue; }
    if (id in keys.activities) { issue("duplicateId", `${w}.task_code`, `activity ID ${id} is used more than once; the later row is skipped`); continue; }
    const code = <T>(map: Record<string, T>, field: string, fallback: T): T => {
      const v = r[field] ?? "";
      if (v in map) return map[v]!;
      issue("unknownCode", `${w}.${field}`, `${field} ${v || "(empty)"} is not known; read as ${String(fallback)}`);
      return fallback;
    };
    const calendarId = r.clndr_id || defaultCalendarId;
    const hpd = hoursPerDay.get(calendarId) ?? 8;
    if (!hoursPerDay.has(calendarId)) issue("unknownRef", `${w}.clndr_id`, `calendar ${calendarId} is not in the file`);
    const wbsId = r.wbs_id && wbsIds.has(r.wbs_id) ? r.wbs_id : rootWbs?.wbs_id ?? r.wbs_id ?? "";
    if (r.wbs_id && !wbsIds.has(r.wbs_id)) issue("unknownRef", `${w}.wbs_id`, `WBS ${r.wbs_id} is not in the project; read under the project node`);
    const type = code(ACTIVITY_TYPE_CODES, "task_type", "task" as ActivityType);
    const pctType = code(PERCENT_TYPE_CODES, "complete_pct_type", "duration" as PercentCompleteType);
    const original = toDays(num(r.target_drtn_hr_cnt) ?? 0, hpd, `${w}.target_drtn_hr_cnt`);
    const remHours = num(r.remain_drtn_hr_cnt);
    const actualStart = xerDay(r.act_start_date ?? "");
    const actualFinish = xerFinishDay(r.act_end_date ?? "");
    const a: Activity = {
      id, name: r.task_name ?? "", wbsId, calendarId, type,
      durationType: code(DURATION_TYPE_CODES, "duration_type", "fixedDurationAndUnits" as DurationType),
      percentCompleteType: pctType, originalDuration: original, percentComplete: 0,
    };
    if (remHours !== undefined) a.remainingDuration = actualFinish ? 0 : toDays(remHours, hpd, `${w}.remain_drtn_hr_cnt`);
    if (actualStart) a.actualStart = actualStart;
    if (actualFinish) a.actualFinish = actualFinish;
    const suspendDate = xerDay(r.suspend_date ?? ""), resumeDate = xerDay(r.resume_date ?? "");
    if (suspendDate) a.suspendDate = suspendDate;
    if (resumeDate) a.resumeDate = resumeDate;
    const sp = suspendProblem(a);
    if (sp) {
      issue("badSuspend", `${w}.suspend_date`, `the activity ${sp.message}; suspend and resume dates dropped`);
      delete a.suspendDate;
      delete a.resumeDate;
    }
    a.percentComplete = percentOf(a, r);
    const c1 = constraint(r.cstr_type, r.cstr_date, `${w}.cstr_type`);
    const c2 = constraint(r.cstr_type2, r.cstr_date2, `${w}.cstr_type2`);
    if (c1) a.constraint = c1;
    if (c2) { if (c1) a.secondaryConstraint = c2; else a.constraint = c2; }
    activities.push(a);
    actByTask.set(r.task_id!, a);
    keys.activities[id] = r.task_id!;
  }

  // Relationships: only links inside the project; links to other projects are left in the file.
  const calById = new Map(calendars.map((c) => [c.id, c]));
  const lagHpd = (pred: Activity, succ: Activity): number => {
    switch (lagCalendar) {
      case "twentyFourHour": return 24;
      case "predecessor": return calById.get(pred.calendarId)?.hoursPerDay ?? 8;
      case "projectDefault": return calById.get(defaultCalendarId)?.hoursPerDay ?? 8;
      default: return calById.get(succ.calendarId)?.hoursPerDay ?? 8;
    }
  };
  const relationships: Relationship[] = [];
  for (const r of rows("TASKPRED").filter((x) => x.proj_id === pid).sort((a, b) => byKey(a, b, "task_pred_id"))) {
    const w = `TASKPRED[${r.task_pred_id}]`;
    const pred = actByTask.get(r.pred_task_id ?? ""), succ = actByTask.get(r.task_id ?? "");
    if ((r.pred_proj_id && r.pred_proj_id !== pid) || !pred || !succ) {
      issue("externalLink", w, "the link reaches an activity outside the project; kept in the file only");
      continue;
    }
    const type = RELATIONSHIP_CODES[r.pred_type ?? ""];
    if (!type) { issue("unknownCode", `${w}.pred_type`, `relationship type ${r.pred_type} is not known; skipped`); continue; }
    relationships.push({ predId: pred.id, succId: succ.id, type, lag: toDays(num(r.lag_hr_cnt) ?? 0, lagHpd(pred, succ), `${w}.lag_hr_cnt`) });
  }
  relationships.sort((a, b) => cmp(a.predId, b.predId) || cmp(a.succId, b.succId) || cmp(a.type, b.type));

  // Resources: the resource ID people see is the model key.
  const rateRows = rows("RSRCRATE");
  const resByKey = new Map<string, Resource>();
  const resources: Resource[] = [];
  for (const r of [...rows("RSRC")].sort((a, b) => cmp(a.rsrc_short_name ?? "", b.rsrc_short_name ?? "") || byKey(a, b, "rsrc_id"))) {
    const w = `RSRC[${r.rsrc_id}]`;
    const id = r.rsrc_short_name ?? "";
    if (!id) { issue("emptyId", `${w}.rsrc_short_name`, "a resource has no resource ID; skipped"); continue; }
    if (id in keys.resources) { issue("duplicateId", `${w}.rsrc_short_name`, `resource ID ${id} is used more than once; the later row is skipped`); continue; }
    const type = RESOURCE_TYPE_CODES[r.rsrc_type ?? ""];
    if (!type) issue("unknownCode", `${w}.rsrc_type`, `resource type ${r.rsrc_type || "(empty)"} is not known; read as labor`);
    const calendarId = r.clndr_id && calIds.has(r.clndr_id) ? r.clndr_id : undefined;
    if (r.clndr_id && !calendarId) issue("unknownRef", `${w}.clndr_id`, `calendar ${r.clndr_id} is not in the file; dropped`);
    const hpd = calById.get(calendarId ?? defaultCalendarId)?.hoursPerDay ?? 8;
    const rates = rateRows.filter((x) => x.rsrc_id === r.rsrc_id).flatMap((x) => {
      const effectiveDate = xerDay(x.start_date ?? "");
      const centsPerUnit = decimalToCents(x.cost_per_qty ?? "");
      if (!effectiveDate || centsPerUnit === undefined) {
        issue("badRate", `RSRCRATE[${x.rsrc_rate_id}]`, "a rate has no readable date or price; skipped");
        return [];
      }
      const rate: ResourceRate = { effectiveDate, centsPerUnit };
      // The second to fifth prices: an empty cell holds none.
      for (const [f, col] of EXTRA_PRICE_FIELDS) {
        const v = (x[col] ?? "").trim();
        if (v === "") continue;
        const c = decimalToCents(v);
        if (c === undefined || c < 0) issue("badNumber", `RSRCRATE[${x.rsrc_rate_id}].${col}`, `${v} is not a price; not read`);
        else rate[f] = c;
      }
      return [rate];
    }).sort((a, b) => cmp(a.effectiveDate, b.effectiveDate));
    const res: Resource = { id, name: r.rsrc_name ?? "", type: type ?? "labor", unitsPerDay: (num(r.def_qty_per_hr) ?? 1) * hpd, rates };
    if (calendarId) res.calendarId = calendarId;
    resources.push(res);
    resByKey.set(r.rsrc_id!, res);
    keys.resources[id] = r.rsrc_id!;
  }

  // Roles: the role ID people see is the model key, as for resources.
  const roles: Role[] = [];
  const roleByKey = new Map<string, Role>();
  const roleRows = [...rows("ROLES")].sort((a, b) => cmp(a.role_short_name ?? "", b.role_short_name ?? "") || byKey(a, b, "role_id"));
  for (const r of roleRows) {
    const w = `ROLES[${r.role_id}]`;
    const id = r.role_short_name ?? "";
    if (!id || !r.role_id) { issue("emptyId", `${w}.role_short_name`, "a role has no role ID; skipped"); continue; }
    if (id in keys.roles) { issue("duplicateId", `${w}.role_short_name`, `role ID ${id} is used more than once; the later row is skipped`); continue; }
    const role: Role = { id, name: r.role_name ?? "" };
    roles.push(role);
    roleByKey.set(r.role_id, role);
    keys.roles[id] = r.role_id;
  }
  for (const r of roleRows) {
    const role = roleByKey.get(r.role_id ?? "");
    if (!role || keys.roles[role.id] !== r.role_id || !r.parent_role_id) continue;
    const parent = roleByKey.get(r.parent_role_id);
    if (parent && parent !== role) role.parentId = parent.id;
    else issue("unknownRef", `ROLES[${r.role_id}].parent_role_id`, `parent role ${r.parent_role_id} is not in the file; read as a top role`);
  }
  // A parent chain that loops reads as a top role where it closes.
  for (const role of roles) {
    const seen = new Set<string>([role.id]);
    let at = role.parentId;
    while (at !== undefined) {
      if (seen.has(at)) { issue("cycle", `ROLES[${keys.roles[role.id]}].parent_role_id`, "the role is its own ancestor; read as a top role"); delete role.parentId; break; }
      seen.add(at);
      at = roles.find((x) => x.id === at)?.parentId;
    }
  }

  // Resource curves, keyed by the file's curve key.
  const curves: ResourceCurve[] = [];
  for (const r of [...rows("RSRCCURVDATA")].sort((a, b) => byKey(a, b, "curv_id"))) {
    const w = `RSRCCURVDATA[${r.curv_id}]`;
    const id = r.curv_id ?? "";
    if (!id || id in keys.curves) { issue(id ? "duplicateId" : "emptyId", w, "a curve has no key or repeats one; skipped"); continue; }
    const values = CURVE_FIELDS.map((f) => num(r[f]));
    if (values.some((v) => v === undefined || v < 0) || !values.some((v) => v! > 0)) {
      issue("badCurve", w, "the curve's points are not 21 numbers, zero or more, with one above zero; skipped");
      continue;
    }
    curves.push({ id, name: r.curv_name ?? "", values: values as number[] });
    keys.curves[id] = id;
  }

  // Cost accounts
  const acctRows = [...rows("ACCOUNT")].sort((a, b) => byKey(a, b, "acct_id"));
  const acctIds = new Set(acctRows.map((r) => r.acct_id!));
  const costAccounts: CostAccount[] = acctRows.map((r) => {
    const a: CostAccount = { id: r.acct_id!, code: r.acct_short_name ?? "", name: r.acct_name ?? "" };
    if (r.parent_acct_id && acctIds.has(r.parent_acct_id)) a.parentId = r.parent_acct_id;
    keys.costAccounts[a.id] = a.id;
    return a;
  });
  const acct = (v: string | undefined, where: string): string | undefined => {
    if (!v) return undefined;
    if (acctIds.has(v)) return v;
    issue("unknownRef", where, `cost account ${v} is not in the file; dropped`);
    return undefined;
  };
  const cents = (v: string | undefined, where: string): number => {
    if (v === undefined || v.trim() === "") return 0;
    const c = decimalToCents(v);
    if (c === undefined) { issue("badNumber", where, `${v} is not a number; read as 0`); return 0; }
    return c;
  };

  // Assignments
  const assignments: Assignment[] = [];
  for (const r of rows("TASKRSRC").filter((x) => x.proj_id === pid).sort((a, b) => byKey(a, b, "taskrsrc_id"))) {
    const w = `TASKRSRC[${r.taskrsrc_id}]`;
    const act = actByTask.get(r.task_id ?? ""), res = resByKey.get(r.rsrc_id ?? "");
    const role = r.role_id ? roleByKey.get(r.role_id) : undefined;
    if (!act || (!res && (r.rsrc_id || !role))) {
      issue("unreadAssignment", w, "the assignment names no activity, resource or role the model holds; kept in the file only");
      continue;
    }
    const a: Assignment = {
      id: r.taskrsrc_id!, activityId: act.id, ...(res ? { resourceId: res.id } : {}),
      budgetedUnits: num(r.target_qty) ?? 0, actualUnits: (num(r.act_reg_qty) ?? 0) + (num(r.act_ot_qty) ?? 0),
      remainingUnits: num(r.remain_qty) ?? 0,
      budgetedCost: cents(r.target_cost, `${w}.target_cost`),
      actualCost: cents(r.act_reg_cost, `${w}.act_reg_cost`) + cents(r.act_ot_cost, `${w}.act_ot_cost`),
      remainingCost: cents(r.remain_cost, `${w}.remain_cost`),
    };
    if (role) a.roleId = role.id;
    else if (r.role_id) issue("unknownRef", `${w}.role_id`, `role ${r.role_id} is not in the file; dropped`);
    if (r.curv_id) {
      if (r.curv_id in keys.curves) a.curveId = r.curv_id;
      else issue("unknownRef", `${w}.curv_id`, `curve ${r.curv_id} is not in the file; read as an even spread`);
    }
    const ca = acct(r.acct_id, `${w}.acct_id`);
    if (ca) a.costAccountId = ca;
    // Drive activity dates: Y or N; an empty or missing cell leaves the default, driving.
    if (r.rollup_dates_flag === "Y") a.driving = true;
    else if (r.rollup_dates_flag === "N") a.driving = false;
    // Calculate costs from units: Y or N; empty leaves it absent, costs as held.
    if (r.cost_qty_link_flag === "Y") a.costLinked = true;
    else if (r.cost_qty_link_flag === "N") a.costLinked = false;
    if (r.rate_type) {
      const rt = RATE_TYPE_CODES[r.rate_type];
      if (rt === undefined) issue("unknownCode", `${w}.rate_type`, `rate type ${r.rate_type} is not known; read as the first price`);
      else a.rateType = rt;
    }
    assignments.push(a);
    keys.assignments[a.id] = a.id;
  }

  // Expenses
  const expenses: Expense[] = [];
  for (const r of rows("PROJCOST").filter(mine).sort((a, b) => byKey(a, b, "cost_item_id"))) {
    const w = `PROJCOST[${r.cost_item_id}]`;
    const act = actByTask.get(r.task_id ?? "");
    if (!act) { issue("unreadExpense", w, "the expense names no activity in the project; kept in the file only"); continue; }
    const e: Expense = {
      id: r.cost_item_id!, activityId: act.id, name: r.cost_name ?? "",
      budgetedCost: cents(r.target_cost, `${w}.target_cost`), actualCost: cents(r.act_cost, `${w}.act_cost`),
      remainingCost: cents(r.remain_cost, `${w}.remain_cost`),
    };
    const ca = acct(r.acct_id, `${w}.acct_id`);
    if (ca) e.costAccountId = ca;
    if (r.cost_load_type) {
      const ac = ACCRUAL_CODES[r.cost_load_type];
      if (ac === undefined) issue("unknownCode", `${w}.cost_load_type`, `accrual type ${r.cost_load_type} is not known; read as uniform`);
      else e.accrual = ac;
    }
    expenses.push(e);
    keys.expenses[e.id] = e.id;
  }

  // Activity codes: global and EPS types, and project types of this project.
  const codeTypes: CodeType[] = [];
  const valueRows = rows("ACTVCODE");
  for (const r of [...rows("ACTVTYPE")].sort((a, b) => byKey(a, b, "actv_code_type_id"))) {
    const w = `ACTVTYPE[${r.actv_code_type_id}]`;
    const scope = CODE_SCOPE_CODES[r.actv_code_type_scope ?? ""];
    if (!scope) issue("unknownCode", `${w}.actv_code_type_scope`, `code scope ${r.actv_code_type_scope || "(empty)"} is not known; read as global`);
    if (r.actv_code_type_scope === "AS_Project" && r.proj_id !== pid) continue;
    const mineValues = valueRows.filter((v) => v.actv_code_type_id === r.actv_code_type_id).sort((a, b) => byKey(a, b, "actv_code_id"));
    const valIds = new Set(mineValues.map((v) => v.actv_code_id!));
    const ct: CodeType = {
      id: r.actv_code_type_id!, name: r.actv_code_type ?? "", scope: scope ?? "global",
      values: mineValues.map((v) => {
        const cv = { id: v.actv_code_id!, code: v.short_name ?? "", name: v.actv_code_name ?? "" } as CodeType["values"][number];
        if (v.parent_actv_code_id && valIds.has(v.parent_actv_code_id)) cv.parentId = v.parent_actv_code_id;
        return cv;
      }),
    };
    if (scope === "eps" && r.wbs_id) ct.epsId = r.wbs_id;
    codeTypes.push(ct);
    keys.codeTypes[r.actv_code_type_id!] = r.actv_code_type_id!;
  }
  const typeIds = new Set(codeTypes.map((t) => t.id));
  const codeAssignments = rows("TASKACTV").filter(mine).flatMap((r) => {
    const act = actByTask.get(r.task_id ?? "");
    if (!act || !typeIds.has(r.actv_code_type_id ?? "")) {
      issue("unreadCodeAssignment", `TASKACTV[${r.task_id}/${r.actv_code_type_id}]`, "the code assignment names no activity or code type the model holds; kept in the file only");
      return [];
    }
    return [{ activityId: act.id, codeTypeId: r.actv_code_type_id!, valueId: r.actv_code_id ?? "" }];
  }).sort((a, b) => cmp(a.activityId, b.activityId) || cmp(a.codeTypeId, b.codeTypeId) || cmp(a.valueId, b.valueId));

  const schedule: Schedule = {
    project: {
      id: proj.proj_short_name ?? pid, name: rootWbs?.wbs_name || proj.proj_short_name || pid, start: start ?? "",
      defaultCalendarId, lagCalendar, progressMode,
    },
    calendars, wbs, activities, relationships, resources, assignments, costAccounts, expenses, codeTypes, codeAssignments,
  };
  if (roles.length) schedule.roles = roles;
  if (curves.length) schedule.curves = curves;
  const dataDate = xerDay(proj.last_recalc_date ?? "");
  if (dataDate) schedule.project.dataDate = dataDate;
  const mustFinishBy = xerFinishDay(proj.plan_end_date ?? "");
  if (mustFinishBy) schedule.project.mustFinishBy = mustFinishBy;
  return finish(schedule);
}

/**
 * Percent complete in the activity's own measure: physical from the file, duration from original and remaining
 * duration, units from actual and remaining work. Complete is 100 and unstarted is 0. Rounded to hundredths.
 */
export function percentOf(a: Activity, r: Rec): number {
  if (a.actualFinish) return 100;
  const round = (x: number) => Math.round(Math.min(100, Math.max(0, x)) * 100) / 100;
  if (a.percentCompleteType === "physical") return round(num(r.phys_complete_pct) ?? 0);
  if (!a.actualStart) return 0;
  if (a.percentCompleteType === "units") {
    const act = num(r.act_work_qty) ?? 0, rem = num(r.remain_work_qty) ?? 0;
    return act + rem > 0 ? round((act / (act + rem)) * 100) : 0;
  }
  const rem = a.remainingDuration ?? a.originalDuration;
  return a.originalDuration > 0 ? round(((a.originalDuration - rem) / a.originalDuration) * 100) : 0;
}
