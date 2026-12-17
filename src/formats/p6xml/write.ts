// The schedule model to P6 XML. Element names, order and coded values are the reader's (read.ts,
// docs/P6-XML.md).
//
// writeP6Xml writes one schedule. Given the file it was read from (the result of readP6Xml), it writes into that file:
// each record the reader read is matched back to its element by ObjectId, and an element's value is rewritten only
// when reading the file as it stands would not give the model's value. Other projects, baseline projects, elements
// the reader does not read, comments and spacing are kept as written, so an unchanged model writes the file back byte
// for byte. Records the model no longer holds lose their elements (with the links, assignments, expenses, rates and
// codes that point at them); new records get new elements with new ObjectIds, laid out like the file and in the
// schema's element order. With no file it writes a new one the same way, from an empty root.
//
// Conversions are the reader's in reverse: workdays become hours with the hours per day of the calendar the reader
// will use; a start is written at the calendar's first working time and a finish at its last (a day ending at
// midnight writes 00:00 the next day); money is decimal currency and percents fractions of one.

import { type Activity, type Baseline, type Constraint, type ConstraintType, type Schedule, isMilestone } from "../../engine/model";
import { currencyToCents, num } from "../mspdi/read";
import { dayFinish, dayStart, daySpans, formatNumber } from "../mspdi/write";
import {
  type Layout, type XmlDoc, type XmlElement, child, cloneNode, elements, formatXml, indent, insertChild, layoutOf, makeElement,
  parseXml, removeChild, rootOf, setText, valueOf,
} from "../mspdi/xml";
import {
  ACCRUAL_NAMES, ACTIVITY_TYPES, CALENDAR_TYPES, CODE_SCOPE_TEXT, CURVE_VALUE_ELEMENTS, EXTRA_PRICE_ELEMENTS, RATE_TYPE_NAMES, CONSTRAINT_TYPES, DAY_NAMES, DURATION_TYPES, LAG_CALENDARS, PERCENT_TYPES,
  PROGRESS_MODES, type P6XmlIssue, type P6XmlKeys, RELATIONSHIP_TYPES, RESOURCE_TYPES, STATUS, byNum, calendarHours, codeScopeOf,
  constraintOf, localName, p6Day, p6Flag, p6FinishDay, percentOf, readBaselineProject, readExceptions, readWeek, scheduleOptionsOf,
} from "./read";

export interface P6XmlWriteOptions {
  /** The file the schedule was read from and its keys, as readP6Xml returned them. */
  base?: { doc: XmlDoc; keys: P6XmlKeys };
  /** The namespace a new file's root declares; none when absent (docs/P6-XML.md). */
  namespace?: string;
}

export interface P6XmlWriteResult {
  text: string;
  doc: XmlDoc;
  /** The ObjectId each model record was written under. */
  keys: P6XmlKeys;
  /** What the file cannot hold, as data. */
  issues: P6XmlIssue[];
}

// Child element order of each record, from the published schema binding (docs/P6-XML.md). Only the elements
// the writer may add are listed for the long records; others keep their place in the file.
export const ORDER = {
  Root: [
    "CHECKUID", "ProjectList", "DisplayCurrency", "ProjectResourceCategory", "UnitOfMeasure", "CostAccount", "Currency",
    "UDFType", "Location", "UDFCode", "ExpenseCategory", "NotebookTopic", "WBSCategory", "FundingSource",
    "ThresholdParameter", "OBS", "ShiftPeriod", "Shift", "Calendar", "ProjectCodeType", "ProjectCode",
    "ResourceCodeType", "ResourceCode", "RoleCodeType", "RoleCode", "ResourceCurve", "Role", "RoleRate", "RoleRateNew",
    "RoleLimit", "Resource", "ResourceRate", "ActivityCodeType", "ActivityCode", "ResourceAssignmentCodeType",
    "ResourceAssignmentCode", "FinancialPeriod", "ResourceRole", "EPS", "DocumentCategory", "DocumentStatusCode",
    "RiskCategory", "RiskThreshold", "RiskThresholdLevel", "RiskMatrix", "RiskMatrixScore", "RiskMatrixThreshold",
    "Activity", "ActivityCodeAssignment", "ActivityCodeUpdate", "ActivityComment", "ActivityExpense", "ActivityFilter",
    "ActivityNote", "ActivityNoteUpdate", "ActivityOwner", "ActivityPeriodActual", "ActivityRisk", "ActivityStep",
    "ActivityStepCreate", "ActivityStepDelete", "ActivityStepTemplate", "ActivityStepTemplateItem",
    "ActivityStepUpdate", "ActivityUpdate", "Alert", "AutovueAttr", "BaselineType", "CBS", "CBSDurationSummary",
    "ChangeSet", "Document", "EPSBudgetChangeLog", "EPSFunding", "EPSNote", "EPSSpendingPlan",
    "FinancialPeriodTemplate", "GatewayDeployment", "GlobalPreferences", "GlobalProfile", "GlobalReplace",
    "ImportOptionsTemplate", "IssueHistory", "JobService", "LeanTask", "MSPTemplate", "OverheadCode", "PAuditX",
    "Profile", "Project", "BaselineProject", "ProjectBudgetChangeLog", "ProjectCodeAssignment", "ProjectDeployment",
    "ProjectDocument", "ProjectFunding", "ProjectIssue", "ProjectNote", "ProjectPortfolio", "ProjectProfile",
    "ProjectResource", "ProjectResourceQuantity", "ProjectSpendingPlan", "ProjectThreshold", "Relationship",
    "ResourceAccess", "ResourceAssignment", "ResourceAssignmentCodeAssignment", "ResourceAssignmentCreate",
    "ResourceAssignmentPeriodActual", "ResourceAssignmentUpdate", "ResourceCodeAssignment", "ResourceHour",
    "ResourceLocation", "ResourceTeam", "Risk", "RiskImpact", "RiskResponseAction", "RiskResponseActionImpact",
    "RiskResponsePlan", "RoleCodeAssignment", "RoleTeam", "ScheduleCheckOption", "ScheduleOptions",
    "StepUserDefinedValueUpdate", "Timesheet", "TimesheetAudit", "TimesheetDelegate", "TimesheetPeriod", "UDFValue",
    "UpdateBaselineOption", "User", "UserConsent", "UserDefinedValueUpdate", "UserFieldTitle", "UserInterfaceView",
    "UserLicense", "UserOBS", "WBS", "WBSMilestone", "WBSReviewers",
  ],
  // The project's settings run alphabetically from ActivityDefaultActivityType to WebSiteURL, then its collections.
  Project: [
    "ActivityDefaultCalendarObjectId", "CreateDate", "CurrentBaselineProjectObjectId", "DataDate", "FinishDate", "GUID", "Id", "MustFinishByDate", "Name",
    "ObjectId", "PlannedStartDate", "RelationshipLagCalendar", "StartDate", "Status", "WBSObjectId", "WebSiteURL", "Code",
    "UDF", "Spread", "ProjectResourceSpread", "ProjectRoleSpread", "Calendar", "WBS", "ProjectResource",
    "ProjectResourceQuantity", "ProjectBudgetChangeLog", "WBSMilestone", "ProjectNote", "ProjectThreshold",
    "ProjectSpendingPlan", "ProjectFunding", "ActivityCodeType", "ActivityCode", "ResourceAssignmentCodeType",
    "ResourceAssignmentCode", "Activity", "ResourceAssignment", "ActivityExpense", "ActivityNote", "ActivityStep",
    "Relationship", "ActivityPeriodActual", "ProjectIssue", "ResourceAssignmentPeriodActual", "Document",
    "ProjectDocument", "ScheduleOptions", "Risk", "ActivityRisk", "RiskImpact", "RiskResponsePlan",
    "RiskResponseAction", "RiskResponseActionImpact",
  ],
  ScheduleOptions: ["OutOfSequenceScheduleType", "ProjectId", "ProjectObjectId", "RelationshipLagCalendar"],
  Calendar: [
    "BaseCalendarObjectId", "CreateDate", "CreateUser", "HoursPerDay", "HoursPerMonth", "HoursPerWeek", "HoursPerYear",
    "IsBaseline", "IsDefault", "IsPersonal", "IsTemplate", "LastUpdateDate", "LastUpdateUser", "Name", "ObjectId",
    "ProjectId", "ProjectObjectId", "Type", "StandardWorkWeek", "HolidayOrExceptions",
  ],
  StandardWorkHours: ["DayOfWeek", "WorkTime"],
  HolidayOrException: ["Date", "WorkTime"],
  WorkTime: ["Start", "Finish"],
  WBS: ["Code", "GUID", "Name", "ObjectId", "ParentObjectId", "ProjectId", "ProjectObjectId", "SequenceNumber", "Status", "UDF"],
  Activity: [
    "ActualDuration", "ActualFinishDate", "ActualLaborUnits", "ActualNonLaborUnits", "ActualStartDate", "AtCompletionDuration",
    "CalendarObjectId", "DurationPercentComplete", "DurationType", "FinishDate", "GUID", "Id", "Name", "ObjectId",
    "PercentComplete", "PercentCompleteType", "PhysicalPercentComplete", "PlannedDuration", "PlannedFinishDate",
    "PlannedStartDate", "PrimaryConstraintDate", "PrimaryConstraintType", "ProjectObjectId", "RemainingDuration",
    "RemainingLaborUnits", "RemainingNonLaborUnits", "ResumeDate", "SecondaryConstraintDate", "SecondaryConstraintType", "StartDate",
    "Status", "SuspendDate", "Type", "UnitsPercentComplete", "WBSObjectId", "Code", "UDF", "Spread",
  ],
  Code: ["TypeObjectId", "ValueObjectId"],
  Relationship: [
    "Lag", "ObjectId", "PredecessorActivityObjectId", "PredecessorProjectObjectId", "SuccessorActivityObjectId",
    "SuccessorProjectObjectId", "Type",
  ],
  Resource: [
    "CalendarObjectId", "DefaultUnitsPerTime", "GUID", "Id", "MaxUnitsPerTime", "Name", "ObjectId", "ResourceType",
    "SequenceNumber", "Code", "UDF",
  ],
  ResourceRate: [
    "EffectiveDate", "MaxUnitsPerTime", "ObjectId", "PricePerUnit", "PricePerUnit2", "PricePerUnit3", "PricePerUnit4",
    "PricePerUnit5", "ResourceObjectId",
  ],
  CostAccount: ["Description", "Id", "Name", "ObjectId", "ParentObjectId", "SequenceNumber"],
  Role: [
    "CalculateCostFromUnits", "CreateDate", "CreateUser", "Id", "LastUpdateDate", "LastUpdateUser", "Name", "ObjectId",
    "ParentObjectId", "Responsibilities", "SequenceNumber", "ProjectRoleSpread", "Code",
  ],
  ResourceCurve: ["CreateDate", "CreateUser", "IsDefault", "LastUpdateDate", "LastUpdateUser", "Name", "ObjectId", "Values"],
  ResourceAssignment: [
    "ActivityObjectId", "ActualCost", "ActualOvertimeCost", "ActualOvertimeUnits", "ActualRegularCost",
    "ActualRegularUnits", "ActualUnits", "CostAccountObjectId", "DrivingActivityDatesFlag", "IsCostUnitsLinked", "ObjectId",
    "PlannedCost", "PlannedUnits", "ProjectObjectId", "RateType", "RemainingCost", "RemainingUnits", "ResourceCurveObjectId",
    "ResourceObjectId", "RoleObjectId", "UDF",
  ],
  ActivityExpense: [
    "AccrualType", "ActivityObjectId", "ActualCost", "CostAccountObjectId", "ExpenseItem", "ObjectId", "PlannedCost", "ProjectObjectId",
    "RemainingCost", "UDF",
  ],
  ActivityCodeType: ["EPSObjectId", "Name", "ObjectId", "ProjectObjectId", "Scope", "SequenceNumber"],
  ActivityCode: ["CodeTypeObjectId", "CodeValue", "Description", "ObjectId", "ParentObjectId", "SequenceNumber"],
} as const;

/** A new file before the model is merged in: the declaration and an empty root. */
export const newFile = (namespace?: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<APIBusinessObjects${namespace ? ` xmlns="${namespace}"` : ""}></APIBusinessObjects>\n`;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const NUMERIC_KEY = /^[1-9]\d{0,9}$/;
const nameOf = <T>(map: Record<string, T>, v: T) => Object.keys(map).find((k) => map[k] === v) ?? "";
const FINISH_SIDE = new Set<ConstraintType>(["finishOnOrAfter", "finishOnOrBefore", "finishOn", "mandatoryFinish"]);
const quiet = () => undefined;

/** Integer cents as decimal currency, without trailing zeros. */
export const centsToMoney = (c: number) => (c === 0 ? "0" : String(c / 100));
/** A time of day HH:MM:00 from minutes. */
const hhmm = (min: number) => `${String(Math.floor((min % 1440) / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}:00`;
/** Work times for a day of the given hours; each finish is the span's last minute. */
export const workTimes = (hoursPerDay: number) =>
  daySpans(hoursPerDay).map(([f, t]) => makeElement("WorkTime", [makeElement("Start", hhmm(f)), makeElement("Finish", hhmm(t - 1))]));

/** Model ids to keys: a record the base holds keeps its key; else its own id when free and numeric; else the next free number. */
function allocate(ids: string[], base: Record<string, string> | undefined, used: Set<string>, idIsKey: boolean): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of ids) {
    const b = base?.[id];
    if (b !== undefined) { out.set(id, b); used.add(b); }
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

/** Every element of a name anywhere in the tree. */
function everywhere(e: XmlElement, name: string, out: XmlElement[] = []): XmlElement[] {
  for (const c of elements(e)) {
    if (localName(c.name) === name) out.push(c);
    everywhere(c, name, out);
  }
  return out;
}

/** The parent of an element in the tree. */
function parentOf(root: XmlElement, el: XmlElement): XmlElement | undefined {
  for (const c of elements(root)) {
    if (c === el) return root;
    const p = parentOf(c, el);
    if (p) return p;
  }
  return undefined;
}

export function writeP6Xml(schedule: Schedule, options: P6XmlWriteOptions = {}): P6XmlWriteResult {
  // Records in key order, so the same schedule writes the same bytes whatever order its lists are in.
  const byId = <T extends { id: string }>(l: T[]) => [...l].sort((a, b) => byNum(a.id, b.id));
  const s: Schedule = {
    ...schedule, calendars: byId(schedule.calendars), wbs: byId(schedule.wbs), activities: byId(schedule.activities),
    resources: byId(schedule.resources).map((r) => ({ ...r, rates: [...r.rates].sort((a, b) => cmp(a.effectiveDate, b.effectiveDate)) })),
    roles: byId(schedule.roles ?? []), curves: byId(schedule.curves ?? []),
    assignments: byId(schedule.assignments), costAccounts: byId(schedule.costAccounts), expenses: byId(schedule.expenses),
    codeTypes: byId(schedule.codeTypes).map((t) => ({ ...t, values: byId(t.values) })),
    relationships: [...schedule.relationships].sort((a, b) => cmp(a.predId, b.predId) || cmp(a.succId, b.succId) || cmp(a.type, b.type)),
    codeAssignments: [...schedule.codeAssignments].sort((a, b) => cmp(a.activityId, b.activityId) || byNum(a.codeTypeId, b.codeTypeId)),
  };
  const pr = s.project;
  const bk = options.base?.keys;
  const doc: XmlDoc = options.base ? { nodes: options.base.doc.nodes.map(cloneNode) } : parseXml(newFile(options.namespace)).doc;
  const root = rootOf(doc)!;
  const layout: Layout = layoutOf(doc);
  const issues: P6XmlIssue[] = [];
  const issue = (code: string, where: string, message: string) => issues.push({ code, where, message });

  // Records the writer adds: every value they are given is written, defaults included.
  const born = new Set<XmlElement>();
  /** Sets one child element's value when reading the old value would not give the model's; want undefined takes it out. */
  const field = (parent: XmlElement, depth: number, order: readonly string[], name: string, want: string | undefined,
    same: (old: string | undefined) => boolean = (old) => old === want) => {
    const el = child(parent, name);
    const old = el ? valueOf(parent, name) : undefined;
    if (!(born.has(parent) && !el && want !== undefined) && same(old)) return false;
    if (want === undefined) { if (el) removeChild(parent, el); return true; }
    if (el) setText(el, want);
    else insertChild(parent, makeElement(name, want), order, depth, layout);
    return true;
  };
  const add = (parent: XmlElement, depth: number, order: readonly string[], name: string, key: string) => {
    const e = insertChild(parent, makeElement(name, [makeElement("ObjectId", key)]), order, depth, layout);
    born.add(e);
    return e;
  };
  const keyOf = (e: XmlElement) => valueOf(e, "ObjectId") ?? "";
  const used = (name: string) => new Set(everywhere(root, name).map(keyOf).filter((k) => k !== ""));

  // The project element.
  let project = bk ? elements(root, "Project").find((p) => keyOf(p) === bk.project) : undefined;
  if (!project) {
    const pid0 = allocate(["p"], undefined, used("Project"), false).get("p")!;
    project = add(root, 0, ORDER.Root, "Project", pid0);
  }
  const pid = keyOf(project);
  const P = ORDER.Project;

  // Keys for every record, before any reference is written.
  const calKey = allocate(s.calendars.map((c) => c.id), bk?.calendars, used("Calendar"), true);
  const calByKey = new Map([...calKey].map(([id, k]) => [k, id]));
  const calById = new Map(s.calendars.map((c) => [c.id, c]));
  const hpdOf = (calId: string | undefined) => calById.get(calId ?? pr.defaultCalendarId)?.hoursPerDay ?? 8;

  // The project node: the one read, else the top node coded with the project ID, else the only top node.
  const tops = s.wbs.filter((n) => n.parentId === undefined || !s.wbs.some((m) => m.id === n.parentId));
  const projNode = (bk && tops.find((n) => n.id === bk.projectNode)) ?? (tops.filter((n) => n.code === pr.id).length === 1 ? tops.find((n) => n.code === pr.id) : undefined)
    ?? (tops.length === 1 ? tops[0] : undefined);
  if (!projNode && tops.length) issue("projectNodeAdded", "wbs", "no top WBS node stands for the project; reading the file adds one above the top nodes");
  if (projNode) {
    if (projNode.code !== pr.id) issue("projectNodeCode", `wbs[${projNode.id}].code`, `the project node's code is the project ID; ${projNode.code} reads back as ${pr.id}`);
    if (projNode.name !== pr.name) issue("projectNodeName", `wbs[${projNode.id}].name`, `the project node's name is the project name; ${projNode.name} reads back as ${pr.name}`);
    if (projNode.seq !== 0) issue("projectNodeSeq", `wbs[${projNode.id}].seq`, `the project node has no sequence number; ${projNode.seq} reads back as 0`);
  }
  const wbsList = s.wbs.filter((n) => n !== projNode);
  const wbsUsed = used("WBS");
  // The node read keeps the project's WBSObjectId, or none when the file gave none; a new one gets a WBS key.
  const nodeMatched = bk !== undefined && projNode?.id === bk.projectNode;
  const oldNodeKey = nodeMatched ? valueOf(project, "WBSObjectId") : undefined;
  if (oldNodeKey) wbsUsed.add(oldNodeKey);
  const wbsKey = allocate(wbsList.map((n) => n.id), bk?.wbs, wbsUsed, true);
  const nodeKey = !projNode ? undefined : nodeMatched ? oldNodeKey : allocate([projNode.id], undefined, wbsUsed, true).get(projNode.id)!;
  const wbsByKey = new Map([...wbsKey].map(([id, k]) => [k, id]));
  const projNodeId = projNode?.id;
  // New activities take numbers no WBS node uses: readers that hold nodes and activities in one list key both by
  // ObjectId, and an activity numbered as the project's node becomes every other activity's parent.
  const actUsed = used("Activity");
  for (const k of [...wbsUsed, ...wbsKey.values(), ...(nodeKey ? [nodeKey] : [])]) actUsed.add(k);
  const actKey = allocate(s.activities.map((a) => a.id), bk?.activities, actUsed, false);
  const resKey = allocate(s.resources.map((r) => r.id), bk?.resources, used("Resource"), false);
  const roleKey = allocate(s.roles!.map((r) => r.id), bk?.roles, used("Role"), false);
  const roleByKey = new Map([...roleKey].map(([id, k]) => [k, id]));
  const curveKey = allocate(s.curves!.map((c) => c.id), bk?.curves, used("ResourceCurve"), true);
  const curveByKey = new Map([...curveKey].map(([id, k]) => [k, id]));
  const acctKey = allocate(s.costAccounts.map((a) => a.id), bk?.costAccounts, used("CostAccount"), true);
  const acctByKey = new Map([...acctKey].map(([id, k]) => [k, id]));
  const asgKey = allocate(s.assignments.map((a) => a.id), bk?.assignments, used("ResourceAssignment"), true);
  const expKey = allocate(s.expenses.map((x) => x.id), bk?.expenses, used("ActivityExpense"), true);
  const typeKey = allocate(s.codeTypes.map((t) => t.id), bk?.codeTypes, used("ActivityCodeType"), true);
  const valueUsed = used("ActivityCode");
  const valueKey = new Map(s.codeTypes.map((t) => [t.id, allocate(t.values.map((v) => v.id), bk?.codeValues[t.id], valueUsed, true)]));

  // What the base read and the model no longer holds.
  const gone = (base: Record<string, string> | undefined, now: Map<string, string>) =>
    new Set(Object.values(base ?? {}).filter((k) => ![...now.values()].includes(k)));
  const goneCals = gone(bk?.calendars, calKey), goneWbs = gone(bk?.wbs, wbsKey), goneActs = gone(bk?.activities, actKey);
  const goneRes = gone(bk?.resources, resKey), goneAccts = gone(bk?.costAccounts, acctKey);
  const goneRoles = gone(bk?.roles, roleKey), goneCurves = gone(bk?.curves, curveKey);
  const goneAsg = gone(bk?.assignments, asgKey), goneExp = gone(bk?.expenses, expKey), goneTypes = gone(bk?.codeTypes, typeKey);
  const goneValues = new Set<string>();
  for (const [tid, vals] of Object.entries(bk?.codeValues ?? {})) {
    const now = valueKey.get(tid);
    for (const k of Object.values(vals)) if (!now || ![...now.values()].includes(k)) goneValues.add(k);
  }
  const drop = (parent: XmlElement, name: string, test: (e: XmlElement) => boolean) => {
    for (const e of elements(parent, name)) if (test(e)) removeChild(parent, e);
  };
  for (const parent of [root, project]) {
    drop(parent, "Calendar", (e) => goneCals.has(keyOf(e)));
    drop(parent, "ActivityCodeType", (e) => goneTypes.has(keyOf(e)));
    drop(parent, "ActivityCode", (e) => goneValues.has(keyOf(e)) || goneTypes.has(valueOf(e, "CodeTypeObjectId") ?? ""));
  }
  drop(root, "Resource", (e) => goneRes.has(keyOf(e)));
  drop(root, "ResourceRate", (e) => goneRes.has(valueOf(e, "ResourceObjectId") ?? ""));
  drop(root, "CostAccount", (e) => goneAccts.has(keyOf(e)));
  drop(root, "Role", (e) => goneRoles.has(keyOf(e)));
  drop(root, "ResourceCurve", (e) => goneCurves.has(keyOf(e)));
  drop(project, "WBS", (e) => goneWbs.has(keyOf(e)) || (projNode !== undefined && bk?.wbs[projNode.id] === keyOf(e)));
  drop(project, "Activity", (e) => goneActs.has(keyOf(e)));
  const onGone = (e: XmlElement) => goneActs.has(valueOf(e, "ActivityObjectId") ?? "");
  drop(project, "ResourceAssignment", (e) => goneAsg.has(keyOf(e)) || onGone(e) || goneRes.has(valueOf(e, "ResourceObjectId") ?? ""));
  drop(project, "ActivityExpense", (e) => goneExp.has(keyOf(e)) || onGone(e));
  drop(project, "Relationship", (e) => goneActs.has(valueOf(e, "PredecessorActivityObjectId") ?? "") || goneActs.has(valueOf(e, "SuccessorActivityObjectId") ?? ""));

  // Project settings.
  const defHpd = hpdOf(pr.defaultCalendarId);
  field(project, 1, P, "Id", pr.id);
  field(project, 1, P, "Name", pr.name, (old) => (old || pr.id) === pr.name);
  field(project, 1, P, "PlannedStartDate", pr.start ? dayStart(pr.start, defHpd) : undefined, (old) => (p6Day(old) ?? "") === pr.start);
  field(project, 1, P, "DataDate", pr.dataDate ? dayStart(pr.dataDate, defHpd) : undefined, (old) => p6Day(old) === pr.dataDate);
  field(project, 1, P, "MustFinishByDate", pr.mustFinishBy ? dayFinish(pr.mustFinishBy, defHpd) : undefined, (old) => p6FinishDay(old) === pr.mustFinishBy);
  field(project, 1, P, "ActivityDefaultCalendarObjectId", calKey.get(pr.defaultCalendarId));
  field(project, 1, P, "WBSObjectId", nodeKey, (old) => (nodeKey === undefined ? true : old === nodeKey));
  let opts = scheduleOptionsOf(root, project);
  const lagText = nameOf(LAG_CALENDARS, pr.lagCalendar);
  const readLag = LAG_CALENDARS[(opts && valueOf(opts, "RelationshipLagCalendar")) || valueOf(project, "RelationshipLagCalendar") || ""] ?? "successor";
  if (readLag !== pr.lagCalendar) {
    if (opts && child(opts, "RelationshipLagCalendar")) field(opts, opts === child(project, "ScheduleOptions") ? 2 : 1, ORDER.ScheduleOptions, "RelationshipLagCalendar", lagText);
    field(project, 1, P, "RelationshipLagCalendar", lagText);
  }
  const readMode = PROGRESS_MODES[(opts && valueOf(opts, "OutOfSequenceScheduleType")) || ""] ?? "retainedLogic";
  if (readMode !== pr.progressMode) {
    if (!opts) {
      opts = insertChild(project, makeElement("ScheduleOptions", [makeElement("ProjectObjectId", pid)]), P, 1, layout);
    }
    field(opts, opts === child(project, "ScheduleOptions") ? 2 : 1, ORDER.ScheduleOptions, "OutOfSequenceScheduleType", nameOf(PROGRESS_MODES, pr.progressMode));
  }

  // Calendars: global and resource calendars under the root, project calendars inside the project.
  const calEls = new Map([...elements(root, "Calendar"), ...elements(project, "Calendar")].map((e) => [keyOf(e), e]));
  for (const c of s.calendars) {
    const k = calKey.get(c.id)!;
    const home = c.scope === "project" ? project : root;
    const depth = home === root ? 1 : 2;
    let e = calEls.get(k);
    const fresh = !e;
    if (e && !elements(home, "Calendar").includes(e)) {
      removeChild(parentOf(root, e)!, e);
      e = insertChild(home, e, home === root ? ORDER.Root : P, depth - 1, layout);
    }
    e ??= add(home, depth - 1, home === root ? ORDER.Root : P, "Calendar", k);
    const C = ORDER.Calendar;
    const w = `calendars[${c.id}]`;
    field(e, depth, C, "Name", c.name, (old) => (old ?? "") === c.name);
    field(e, depth, C, "Type", nameOf(CALENDAR_TYPES, c.scope), (old) => (old === undefined || old === "" ? "global" : CALENDAR_TYPES[old] ?? "global") === c.scope);
    const baseKey = c.baseCalendarId !== undefined ? calKey.get(c.baseCalendarId) : undefined;
    field(e, depth, C, "BaseCalendarObjectId", baseKey, (old) => (old && calByKey.has(old) ? calByKey.get(old) : undefined) === c.baseCalendarId && !goneCals.has(old ?? ""));
    if (c.scope === "project") field(e, depth, C, "ProjectObjectId", pid, (old) => old === pid || old === undefined);
    const week = readWeek(e, quiet, w);
    const sameWeek = (week.workweek ?? ["mon", "tue", "wed", "thu", "fri"]).join() === c.workweek.join() && (week.workweek !== undefined || !fresh);
    if (!sameWeek) {
      const old = child(e, "StandardWorkWeek");
      if (old) removeChild(e, old);
      insertChild(e, makeElement("StandardWorkWeek", DAY_NAMES.map(([name, d]) =>
        makeElement("StandardWorkHours", [makeElement("DayOfWeek", name), ...(c.workweek.includes(d) ? workTimes(c.hoursPerDay) : [])]))), C, depth, layout);
    }
    field(e, depth, C, "HoursPerDay", formatNumber(c.hoursPerDay), () => calendarHours(e!, readWeek(e!, quiet, w)) === c.hoursPerDay);
    const exc = readExceptions(e, quiet, w);
    const sameExc = exc.length === c.exceptions.length && [...c.exceptions].sort((a, b) => cmp(a.date, b.date)).every((x, i) => exc[i]!.date === x.date && exc[i]!.working === x.working);
    if (!sameExc || (fresh && !child(e, "HolidayOrExceptions"))) {
      const old = child(e, "HolidayOrExceptions");
      if (old) removeChild(e, old);
      insertChild(e, makeElement("HolidayOrExceptions", [...c.exceptions].sort((a, b) => cmp(a.date, b.date)).map((x) =>
        makeElement("HolidayOrException", [makeElement("Date", `${x.date}T00:00:00`), ...(x.working ? workTimes(c.hoursPerDay) : [])]))), C, depth, layout);
    }
    if (c.exceptions.some((x) => x.name)) issue("exceptionName", `${w}.exceptions`, "the file holds no names for exception days; not written");
  }

  // Cost accounts
  const acctEls = new Map(elements(root, "CostAccount").map((e) => [keyOf(e), e]));
  for (const a of s.costAccounts) {
    const k = acctKey.get(a.id)!;
    const e = acctEls.get(k) ?? add(root, 0, ORDER.Root, "CostAccount", k);
    const A = ORDER.CostAccount;
    field(e, 1, A, "Id", a.code, (old) => (old ?? "") === a.code);
    field(e, 1, A, "Name", a.name, (old) => (old ?? "") === a.name);
    field(e, 1, A, "ParentObjectId", a.parentId !== undefined ? acctKey.get(a.parentId) : undefined,
      (old) => (old && old !== k && acctByKey.has(old) ? acctByKey.get(old) : undefined) === a.parentId && !goneAccts.has(old ?? ""));
  }

  // Roles
  const roleEls = new Map(elements(root, "Role").map((e) => [keyOf(e), e]));
  for (const r of s.roles!) {
    const k = roleKey.get(r.id)!;
    const e = roleEls.get(k) ?? add(root, 0, ORDER.Root, "Role", k);
    const O = ORDER.Role;
    field(e, 1, O, "Id", r.id, (old) => (old || k) === r.id);
    field(e, 1, O, "Name", r.name, (old) => (old ?? "") === r.name);
    field(e, 1, O, "ParentObjectId", r.parentId !== undefined ? roleKey.get(r.parentId) : undefined,
      (old) => (old && old !== k && roleByKey.has(old) ? roleByKey.get(old) : undefined) === r.parentId && !goneRoles.has(old ?? ""));
  }

  // Resource curves: the 21 values are written together whenever one differs.
  const curveEls = new Map(elements(root, "ResourceCurve").map((e) => [keyOf(e), e]));
  for (const c of s.curves!) {
    const k = curveKey.get(c.id)!;
    const e = curveEls.get(k) ?? add(root, 0, ORDER.Root, "ResourceCurve", k);
    field(e, 1, ORDER.ResourceCurve, "Name", c.name, (old) => (old ?? "") === c.name);
    const oldVals = child(e, "Values");
    if (oldVals && CURVE_VALUE_ELEMENTS.every((n, i) => num(valueOf(oldVals, n)) === c.values[i])) continue;
    if (oldVals) removeChild(e, oldVals);
    insertChild(e, makeElement("Values", CURVE_VALUE_ELEMENTS.map((n, i) => makeElement(n, formatNumber(c.values[i]!)))), ORDER.ResourceCurve, 1, layout);
  }

  // Resources and rates
  const resEls = new Map(elements(root, "Resource").map((e) => [keyOf(e), e]));
  const rateUsed = used("ResourceRate");
  for (const r of s.resources) {
    const k = resKey.get(r.id)!;
    const e = resEls.get(k) ?? add(root, 0, ORDER.Root, "Resource", k);
    const R = ORDER.Resource;
    field(e, 1, R, "Id", r.id);
    field(e, 1, R, "Name", r.name, (old) => (old ?? "") === r.name);
    field(e, 1, R, "ResourceType", nameOf(RESOURCE_TYPES, r.type), (old) => (old === undefined || old === "" ? "labor" : RESOURCE_TYPES[old]) === r.type);
    const calOk = (id: string | undefined) => id !== undefined && calById.has(id) && calById.get(id)!.scope !== "project";
    field(e, 1, R, "CalendarObjectId", r.calendarId !== undefined ? calKey.get(r.calendarId) : undefined, (old) => {
      const id = old ? calByKey.get(old) : undefined;
      return (calOk(id) ? id : undefined) === r.calendarId && !goneCals.has(old ?? "");
    });
    const hpd = hpdOf(r.calendarId);
    field(e, 1, R, "DefaultUnitsPerTime", formatNumber(r.unitsPerDay / hpd), (old) => {
      const v = num(old) ?? num(valueOf(e, "MaxUnitsPerTime")) ?? 1;
      return Math.round(v * hpd * 1e6) / 1e6 === r.unitsPerDay;
    });
    const rates = elements(root, "ResourceRate").filter((x) => valueOf(x, "ResourceObjectId") === k);
    const matched = new Set<XmlElement>();
    for (const rate of r.rates) {
      let x = rates.find((y) => !matched.has(y) && p6Day(valueOf(y, "EffectiveDate")) === rate.effectiveDate);
      if (!x) {
        const rk = allocate(["r"], undefined, rateUsed, false).get("r")!;
        x = add(root, 0, ORDER.Root, "ResourceRate", rk);
        field(x, 1, ORDER.ResourceRate, "EffectiveDate", `${rate.effectiveDate}T00:00:00`);
        field(x, 1, ORDER.ResourceRate, "ResourceObjectId", k);
      }
      matched.add(x);
      field(x, 1, ORDER.ResourceRate, "PricePerUnit", centsToMoney(rate.centsPerUnit), (old) => (old === undefined || old === "" ? 0 : currencyToCents(old)) === rate.centsPerUnit);
      for (const [f, name] of EXTRA_PRICE_ELEMENTS) {
        const v = rate[f];
        field(x, 1, ORDER.ResourceRate, name, v === undefined ? undefined : centsToMoney(v), (old) => {
          const c = old === undefined || old.trim() === "" ? undefined : currencyToCents(old);
          return (c === undefined || c < 0 ? undefined : c) === v;
        });
      }
    }
    for (const x of rates) if (!matched.has(x)) removeChild(root, x);
  }

  // Activity code types and values: global under the root, project types inside the project.
  const typeEls = new Map([...elements(root, "ActivityCodeType"), ...elements(project, "ActivityCodeType")].map((e) => [keyOf(e), e]));
  const valueEls = new Map([...elements(root, "ActivityCode"), ...elements(project, "ActivityCode")].map((e) => [keyOf(e), e]));
  for (const t of s.codeTypes) {
    const k = typeKey.get(t.id)!;
    const home = t.scope === "project" ? project : root;
    const depth = home === root ? 1 : 2;
    const order = home === root ? ORDER.Root : P;
    let e = typeEls.get(k);
    const readsAs = (x: XmlElement) => codeScopeOf(valueOf(x, "Scope"));
    if (e && readsAs(e) !== t.scope && !elements(home, "ActivityCodeType").includes(e)) {
      removeChild(parentOf(root, e)!, e);
      e = insertChild(home, e, order, depth - 1, layout);
    }
    e ??= add(home, depth - 1, order, "ActivityCodeType", k);
    const T = ORDER.ActivityCodeType;
    // EPSObjectId holds the EPS node of an EPS-scoped type; other types keep what the file had, since it is not read.
    field(e, depth, T, "EPSObjectId", t.scope === "eps" ? t.epsId : undefined, (old) => t.scope !== "eps" || (old || undefined) === t.epsId);
    field(e, depth, T, "Name", t.name, (old) => (old ?? "") === t.name);
    field(e, depth, T, "Scope", CODE_SCOPE_TEXT[t.scope], (old) => codeScopeOf(old) === t.scope);
    if (t.scope === "project") field(e, depth, T, "ProjectObjectId", pid, (old) => old === pid || old === undefined);
    const vk = valueKey.get(t.id)!;
    const vByKey = new Map([...vk].map(([id, x]) => [x, id]));
    for (const v of t.values) {
      const x = vk.get(v.id)!;
      const ve = valueEls.get(x) ?? add(home, depth - 1, order, "ActivityCode", x);
      const V = ORDER.ActivityCode;
      field(ve, depth, V, "CodeTypeObjectId", k);
      field(ve, depth, V, "CodeValue", v.code, (old) => (old ?? "") === v.code);
      field(ve, depth, V, "Description", v.name, (old) => (old ?? "") === v.name);
      field(ve, depth, V, "ParentObjectId", v.parentId !== undefined ? vk.get(v.parentId) : undefined,
        (old) => (old && old !== x && vByKey.has(old) ? vByKey.get(old) : undefined) === v.parentId && !goneValues.has(old ?? ""));
    }
  }

  // WBS
  const wbsEls = new Map(elements(project, "WBS").map((e) => [keyOf(e), e]));
  const W = ORDER.WBS;
  for (const n of wbsList) {
    const k = wbsKey.get(n.id)!;
    let e = wbsEls.get(k);
    const fresh = !e;
    e ??= add(project, 1, P, "WBS", k);
    field(e, 2, W, "Code", n.code, (old) => (old ?? "") === n.code);
    field(e, 2, W, "Name", n.name, (old) => (old ?? "") === n.name);
    const top = n.parentId === undefined || n.parentId === projNodeId || !wbsKey.has(n.parentId);
    // A top node names no parent, as the published writer leaves it; the project's ObjectId may equal a WBS key.
    field(e, 2, W, "ParentObjectId", top ? undefined : wbsKey.get(n.parentId!), (old) => {
      const id = old && old !== k ? wbsByKey.get(old) : undefined;
      return (top ? id === undefined : id === n.parentId) && !goneWbs.has(old ?? "");
    });
    if (fresh) field(e, 2, W, "ProjectObjectId", pid);
    field(e, 2, W, "SequenceNumber", String(n.seq), (old) => Math.trunc(num(old) ?? 0) === n.seq);
    if (n.parentId !== undefined && !s.wbs.some((m) => m.id === n.parentId)) issue("unknownRef", `wbs[${n.id}].parentId`, `WBS ${n.parentId} is not in the schedule; written at the top`);
  }

  // Activities
  const actEls = new Map(elements(project, "Activity").map((e) => [keyOf(e), e]));
  const A = ORDER.Activity;
  const heldTypes = new Set([...typeKey.values(), ...Object.values(bk?.codeTypes ?? {})]);
  for (const a of s.activities) {
    const k = actKey.get(a.id)!;
    let e = actEls.get(k);
    const fresh = !e;
    e ??= add(project, 1, P, "Activity", k);
    writeActivity(e, a, fresh);
    // Codes, matched by type among the types the model holds.
    const mine = new Map(s.codeAssignments.filter((c) => c.activityId === a.id && typeKey.has(c.codeTypeId) && valueKey.get(c.codeTypeId)!.has(c.valueId)).map((c) => [typeKey.get(c.codeTypeId)!, c]));
    const done = new Set<string>();
    for (const c of elements(e, "Code")) {
      const tk = valueOf(c, "TypeObjectId") ?? "";
      if (!heldTypes.has(tk)) continue;
      const want = mine.get(tk);
      if (!want || done.has(tk)) { removeChild(e, c); continue; }
      done.add(tk);
      field(c, 3, ORDER.Code, "ValueObjectId", valueKey.get(want.codeTypeId)!.get(want.valueId));
    }
    for (const [tk, want] of mine) {
      if (done.has(tk)) continue;
      insertChild(e, makeElement("Code", [makeElement("TypeObjectId", tk), makeElement("ValueObjectId", valueKey.get(want.codeTypeId)!.get(want.valueId)!)]), A, 2, layout);
    }
  }
  for (const c of s.codeAssignments) {
    if (!actKey.has(c.activityId) || !typeKey.has(c.codeTypeId) || !valueKey.get(c.codeTypeId)!.has(c.valueId))
      issue("unknownRef", `codeAssignments[${c.activityId}/${c.codeTypeId}]`, "the code names a record the schedule does not hold; not written");
  }

  function writeActivity(e: XmlElement, a: Activity, fresh: boolean) {
    const w = `activities[${a.id}]`;
    const hpd = hpdOf(a.calendarId);
    const ms = isMilestone(a.type);
    field(e, 2, A, "Id", a.id);
    field(e, 2, A, "Name", a.name, (old) => (old ?? "") === a.name);
    if (fresh) field(e, 2, A, "ProjectObjectId", pid);
    const onNode = a.wbsId === projNodeId || !wbsKey.has(a.wbsId);
    if (!s.wbs.some((n) => n.id === a.wbsId)) issue("unknownRef", `${w}.wbsId`, `WBS ${a.wbsId} is not in the schedule; written under the project`);
    if (a.deadline !== undefined) issue("notHeld", `${w}.deadline`, `the file holds no deadline; ${a.deadline} is not written (Project XML holds it)`);
    field(e, 2, A, "WBSObjectId", onNode ? nodeKey : wbsKey.get(a.wbsId), (old) => {
      const id = old ? wbsByKey.get(old) : undefined;
      return (onNode ? id === undefined && (old !== undefined || nodeKey === undefined) : id === a.wbsId) && !goneWbs.has(old ?? "");
    });
    field(e, 2, A, "CalendarObjectId", calKey.get(a.calendarId), (old) => {
      const id = old ? calByKey.get(old) : undefined;
      return (id !== undefined && calById.get(id)!.scope !== "resource" ? id : pr.defaultCalendarId) === a.calendarId && !goneCals.has(old ?? "");
    });
    field(e, 2, A, "Type", nameOf(ACTIVITY_TYPES, a.type), (old) => (old === undefined || old === "" ? a.type === "task" : ACTIVITY_TYPES[old] === a.type));
    field(e, 2, A, "DurationType", nameOf(DURATION_TYPES, a.durationType),
      (old) => (old === undefined || old === "" ? a.durationType === "fixedDurationAndUnits" : DURATION_TYPES[old] === a.durationType));
    field(e, 2, A, "PercentCompleteType", nameOf(PERCENT_TYPES, a.percentCompleteType), (old) => {
      if (old === undefined || old === "") return a.percentCompleteType === "duration";
      return (old === "Scope" ? "physical" : PERCENT_TYPES[old]) === a.percentCompleteType;
    });
    // Whole days as the reader counts them; a part day is rewritten.
    const days = (old: string | undefined) => {
      const h = num(old);
      if (h === undefined) return undefined;
      const d = Math.max(0, h) / hpd, r = Math.round(d);
      return Math.abs(d - r) < 1e-6 ? r : NaN;
    };
    field(e, 2, A, "PlannedDuration", formatNumber(ms ? 0 : a.originalDuration * hpd),
      (old) => ms || (days(old) ?? 0) === a.originalDuration);
    const rem = a.remainingDuration;
    field(e, 2, A, "RemainingDuration", rem === undefined ? undefined : formatNumber((ms ? 0 : rem) * hpd), (old) => {
      if (old === undefined || rem === undefined) return old === undefined && rem === undefined;
      return a.actualFinish || ms ? rem === 0 : days(old) === rem;
    });
    field(e, 2, A, "ActualStartDate", a.actualStart ? dayStart(a.actualStart, hpd) : undefined, (old) => p6Day(old) === a.actualStart);
    field(e, 2, A, "ActualFinishDate", a.actualFinish ? dayFinish(a.actualFinish, hpd) : undefined, (old) => p6FinishDay(old) === a.actualFinish);
    // Suspend and resume take effect from the start of their day.
    field(e, 2, A, "SuspendDate", a.suspendDate ? dayStart(a.suspendDate, hpd) : undefined, (old) => p6Day(old) === a.suspendDate);
    field(e, 2, A, "ResumeDate", a.resumeDate ? dayStart(a.resumeDate, hpd) : undefined, (old) => p6Day(old) === a.resumeDate);
    // A new activity under way gets a planned start, which other readers need to place its remaining work;
    // records already in the file are left as written.
    if (fresh && a.actualStart && !a.actualFinish) field(e, 2, A, "PlannedStartDate", dayStart(a.actualStart, hpd));
    // Percent complete: physical and units percents are held as fractions; duration percent is derived.
    const fraction = formatNumber(a.percentComplete / 100);
    const work = (...names: string[]) => names.reduce((t, n) => t + (num(valueOf(e, n)) ?? 0), 0);
    const readPct = (phys: string | undefined, units: string | undefined) =>
      percentOf(a, num(phys), num(units), work("ActualLaborUnits", "ActualNonLaborUnits"), work("RemainingLaborUnits", "RemainingNonLaborUnits"));
    if (a.percentCompleteType === "physical")
      field(e, 2, A, "PhysicalPercentComplete", fraction, (old) => readPct(old, undefined) === a.percentComplete);
    if (a.percentCompleteType === "units" && a.actualStart && !a.actualFinish)
      field(e, 2, A, "UnitsPercentComplete", fraction, (old) => readPct(undefined, old) === a.percentComplete);
    const back = readPct(valueOf(e, "PhysicalPercentComplete"), valueOf(e, "UnitsPercentComplete"));
    if (back !== a.percentComplete) issue("percentDerived", `${w}.percentComplete`, `percent complete ${a.percentComplete} reads back as ${back}`);
    const status = a.actualFinish ? STATUS.completed : a.actualStart ? STATUS.inProgress : STATUS.notStarted;
    field(e, 2, A, "Status", status, (old) => old === undefined || old === status);
    // Constraints, compared as the reader pairs them.
    const pair = (c1: Constraint | undefined | null, c2: Constraint | undefined | null) => {
      const x = c1 ?? undefined, y = c2 ?? undefined;
      return x ? [x, y] : [y, undefined];
    };
    const sameC = (x?: Constraint, y?: Constraint) => x?.type === y?.type && x?.date === y?.date;
    const [o1, o2] = pair(constraintOf(valueOf(e, "PrimaryConstraintType"), valueOf(e, "PrimaryConstraintDate")),
      constraintOf(valueOf(e, "SecondaryConstraintType"), valueOf(e, "SecondaryConstraintDate")));
    if (!sameC(o1, a.constraint) || !sameC(o2, a.secondaryConstraint)) {
      const put = (which: "Primary" | "Secondary", c: Constraint | undefined) => {
        field(e, 2, A, `${which}ConstraintType`, c ? nameOf(CONSTRAINT_TYPES, c.type) : undefined);
        field(e, 2, A, `${which}ConstraintDate`, c?.date ? (FINISH_SIDE.has(c.type) ? dayFinish(c.date, hpd) : dayStart(c.date, hpd)) : undefined);
      };
      put("Primary", a.constraint);
      put("Secondary", a.constraint ? a.secondaryConstraint : undefined);
    }
  }

  // Relationships: matched by predecessor, successor and type among links between activities of the project.
  const managed = new Set([...actKey.values(), ...Object.values(bk?.activities ?? {})]);
  const lagHpd = (predId: string, succId: string) => {
    const pred = s.activities.find((x) => x.id === predId), succ = s.activities.find((x) => x.id === succId);
    switch (pr.lagCalendar) {
      case "twentyFourHour": return 24;
      case "predecessor": return hpdOf(pred?.calendarId);
      case "projectDefault": return hpdOf(pr.defaultCalendarId);
      default: return hpdOf(succ?.calendarId);
    }
  };
  const wantLinks = new Map(s.relationships.filter((r) => actKey.has(r.predId) && actKey.has(r.succId))
    .map((r) => [`${actKey.get(r.predId)}>${actKey.get(r.succId)}>${r.type}`, r]));
  for (const r of s.relationships) if (!actKey.has(r.predId) || !actKey.has(r.succId))
    issue("unknownRef", `relationships[${r.predId}>${r.succId}]`, "the link names an activity the schedule does not hold; not written");
  const doneLinks = new Set<string>();
  const L = ORDER.Relationship;
  for (const e of elements(project, "Relationship")) {
    const pk = valueOf(e, "PredecessorActivityObjectId") ?? "", sk = valueOf(e, "SuccessorActivityObjectId") ?? "";
    const other = [valueOf(e, "PredecessorProjectObjectId"), valueOf(e, "SuccessorProjectObjectId")].some((p) => p !== undefined && p !== pid);
    if (other || !managed.has(pk) || !managed.has(sk)) continue;
    const type = RELATIONSHIP_TYPES[valueOf(e, "Type") ?? "Finish to Start"];
    if (!type) continue;
    const k = `${pk}>${sk}>${type}`;
    const r = wantLinks.get(k);
    if (!r || doneLinks.has(k)) { removeChild(project, e); continue; }
    doneLinks.add(k);
    writeLag(e, r.lag, lagHpd(r.predId, r.succId));
  }
  const relUsed = used("Relationship");
  for (const [k, r] of wantLinks) {
    if (doneLinks.has(k)) continue;
    const rk = allocate(["r"], undefined, relUsed, false).get("r")!;
    const e = add(project, 1, P, "Relationship", rk);
    field(e, 2, L, "PredecessorActivityObjectId", actKey.get(r.predId));
    field(e, 2, L, "PredecessorProjectObjectId", pid);
    field(e, 2, L, "SuccessorActivityObjectId", actKey.get(r.succId));
    field(e, 2, L, "SuccessorProjectObjectId", pid);
    field(e, 2, L, "Type", nameOf(RELATIONSHIP_TYPES, r.type));
    writeLag(e, r.lag, lagHpd(r.predId, r.succId));
  }
  function writeLag(e: XmlElement, lag: number, hpd: number) {
    field(e, 2, L, "Lag", formatNumber(lag * hpd), (old) => {
      const d = (num(old) ?? 0) / hpd, r = Math.round(d);
      return Math.abs(d - r) < 1e-6 && r === lag;
    });
  }

  // Assignments and expenses
  const money = (e: XmlElement, name: string) => {
    const v = valueOf(e, name);
    return v === undefined || v === "" ? undefined : currencyToCents(v) ?? 0;
  };
  const sameQty = (old: string | undefined, want: number) => Math.abs((num(old) ?? 0) - want) < 1e-9;
  const sameCents = (old: string | undefined, want: number) => (old === undefined || old === "" ? 0 : currencyToCents(old) ?? 0) === want;
  /** An actual total and its regular and overtime parts: the old overtime part is kept when it fits inside the total. */
  const actual = (e: XmlElement, depth: number, order: readonly string[], total: string, regular: string, overtime: string,
    want: number, read: (n: string) => number | undefined, text: (n: number) => string, fresh: boolean) => {
    const t = read(total), r = read(regular), o = read(overtime);
    const now = t ?? (r ?? 0) + (o ?? 0);
    if (Math.abs(now - want) < 1e-9 && !(fresh && t === undefined)) return;
    field(e, depth, order, total, text(want));
    if (r === undefined && o === undefined && !fresh) return;
    const ot = o !== undefined && o <= want ? o : 0;
    field(e, depth, order, regular, text(Math.round((want - ot) * 1e6) / 1e6));
    field(e, depth, order, overtime, text(ot));
  };
  const asgEls = new Map(elements(project, "ResourceAssignment").map((e) => [keyOf(e), e]));
  const RA = ORDER.ResourceAssignment;
  for (const x of s.assignments) {
    const k = asgKey.get(x.id)!;
    let e = asgEls.get(k);
    const fresh = !e;
    e ??= add(project, 1, P, "ResourceAssignment", k);
    const w = `assignments[${x.id}]`;
    if (!actKey.has(x.activityId) || (x.resourceId !== undefined && !resKey.has(x.resourceId)) || (x.roleId !== undefined && !roleKey.has(x.roleId)))
      issue("unknownRef", w, "the assignment names a record the schedule does not hold");
    field(e, 2, RA, "ActivityObjectId", actKey.get(x.activityId));
    field(e, 2, RA, "ResourceObjectId", x.resourceId === undefined ? undefined : resKey.get(x.resourceId));
    field(e, 2, RA, "RoleObjectId", x.roleId === undefined ? undefined : roleKey.get(x.roleId),
      (old) => (old && roleByKey.has(old) ? roleByKey.get(old) : undefined) === x.roleId && !goneRoles.has(old ?? ""));
    field(e, 2, RA, "ResourceCurveObjectId", x.curveId === undefined ? undefined : curveKey.get(x.curveId),
      (old) => (old && curveByKey.has(old) ? curveByKey.get(old) : undefined) === x.curveId && !goneCurves.has(old ?? ""));
    if (fresh) field(e, 2, RA, "ProjectObjectId", pid);
    field(e, 2, RA, "CostAccountObjectId", x.costAccountId !== undefined ? acctKey.get(x.costAccountId) : undefined,
      (old) => (old && acctByKey.has(old) ? acctByKey.get(old) : undefined) === x.costAccountId && !goneAccts.has(old ?? ""));
    field(e, 2, RA, "PlannedUnits", formatNumber(x.budgetedUnits), (old) => sameQty(old, x.budgetedUnits));
    field(e, 2, RA, "RemainingUnits", formatNumber(x.remainingUnits), (old) => sameQty(old, x.remainingUnits));
    actual(e, 2, RA, "ActualUnits", "ActualRegularUnits", "ActualOvertimeUnits", x.actualUnits, (n) => num(valueOf(e!, n)), formatNumber, fresh);
    field(e, 2, RA, "PlannedCost", centsToMoney(x.budgetedCost), (old) => sameCents(old, x.budgetedCost));
    field(e, 2, RA, "RemainingCost", centsToMoney(x.remainingCost), (old) => sameCents(old, x.remainingCost));
    actual(e, 2, RA, "ActualCost", "ActualRegularCost", "ActualOvertimeCost", x.actualCost, (n) => money(e!, n), centsToMoney, fresh);
    field(e, 2, RA, "DrivingActivityDatesFlag", x.driving === undefined ? undefined : String(x.driving), (old) => p6Flag(old) === x.driving);
    field(e, 2, RA, "IsCostUnitsLinked", x.costLinked === undefined ? undefined : String(x.costLinked), (old) => p6Flag(old) === x.costLinked);
    field(e, 2, RA, "RateType", x.rateType === undefined ? undefined : nameOf(RATE_TYPE_NAMES, x.rateType),
      (old) => (old ? RATE_TYPE_NAMES[old] : undefined) === x.rateType);
  }
  const expEls = new Map(elements(project, "ActivityExpense").map((e) => [keyOf(e), e]));
  const X = ORDER.ActivityExpense;
  for (const x of s.expenses) {
    const k = expKey.get(x.id)!;
    let e = expEls.get(k);
    const fresh = !e;
    e ??= add(project, 1, P, "ActivityExpense", k);
    if (!actKey.has(x.activityId)) issue("unknownRef", `expenses[${x.id}]`, "the expense names an activity the schedule does not hold");
    field(e, 2, X, "ActivityObjectId", actKey.get(x.activityId));
    if (fresh) field(e, 2, X, "ProjectObjectId", pid);
    field(e, 2, X, "ExpenseItem", x.name, (old) => (old ?? "") === x.name);
    field(e, 2, X, "CostAccountObjectId", x.costAccountId !== undefined ? acctKey.get(x.costAccountId) : undefined,
      (old) => (old && acctByKey.has(old) ? acctByKey.get(old) : undefined) === x.costAccountId && !goneAccts.has(old ?? ""));
    field(e, 2, X, "PlannedCost", centsToMoney(x.budgetedCost), (old) => sameCents(old, x.budgetedCost));
    field(e, 2, X, "ActualCost", centsToMoney(x.actualCost), (old) => sameCents(old, x.actualCost));
    field(e, 2, X, "RemainingCost", centsToMoney(x.remainingCost), (old) => sameCents(old, x.remainingCost));
    field(e, 2, X, "AccrualType", x.accrual === undefined ? undefined : nameOf(ACCRUAL_NAMES, x.accrual),
      (old) => (old ? ACCRUAL_NAMES[old] : undefined) === x.accrual);
  }

  // Baselines: one baseline project each, naming this project as its original. One that reads back as the model's
  // baseline is kept as written; any other is written whole from the model, in place.
  const baseList = byId(schedule.baselines ?? []);
  const blKey = allocate(baseList.map((b) => b.id), bk?.baselines, new Set([...used("BaselineProject"), ...used("Project")]), true);
  const blById = new Map([...blKey].map(([id, k]) => [k, id]));
  const goneBl = gone(bk?.baselines, blKey);
  drop(root, "BaselineProject", (e) => goneBl.has(keyOf(e)));
  const blEls = new Map(elements(root, "BaselineProject").map((e) => [keyOf(e), e]));
  const actById = new Map(s.activities.map((a) => [a.id, a]));
  const hpdFor = (ck: string | undefined, actId: string) => {
    const id = ck !== undefined ? calByKey.get(ck) : undefined;
    return id !== undefined && calById.get(id)!.scope !== "resource" ? hpdOf(id) : hpdOf(actById.get(actId)?.calendarId);
  };
  const sameBaseline = (x: Baseline, y: Baseline) =>
    x.name === y.name && x.dataDate === y.dataDate && JSON.stringify(x.activities) === JSON.stringify(y.activities);
  const blActUsed = new Set([...used("Activity"), ...wbsUsed, ...wbsKey.values(), ...(nodeKey ? [nodeKey] : [])]);
  for (const b of baseList) {
    const k = blKey.get(b.id)!;
    const w = `baselines[${b.id}]`;
    const want: Baseline = { ...b, activities: [...b.activities].sort((x, y) => cmp(x.id, y.id)) };
    const old = blEls.get(k);
    if (old && valueOf(old, "OriginalProjectObjectId") === pid && sameBaseline(readBaselineProject(old, hpdFor, quiet), { ...want, id: k })) continue;
    const oldActs = new Map((old ? elements(old, "Activity") : []).map((e) => [valueOf(e, "Id") ?? "", keyOf(e)]));
    const acts = want.activities.map((x) => {
      const a = actById.get(x.id);
      const hpd = hpdOf(a?.calendarId);
      if (a && isMilestone(a.type) && x.duration !== 0) issue("baselineDuration", `${w}.activities[${x.id}]`, `${x.id} is a milestone; its baseline duration of ${x.duration} reads back as 0`);
      let ak = oldActs.get(x.id);
      if (ak === undefined || ak === "") ak = allocate(["a"], undefined, blActUsed, false).get("a")!;
      blActUsed.add(ak);
      return makeElement("Activity", [
        ...(a ? [makeElement("CalendarObjectId", calKey.get(a.calendarId)!)] : []),
        makeElement("Id", x.id),
        ...(a ? [makeElement("Name", a.name)] : []),
        makeElement("ObjectId", ak),
        makeElement("PlannedDuration", formatNumber(x.duration * hpd)),
        makeElement("PlannedFinishDate", dayFinish(x.finish, hpd)),
        makeElement("PlannedStartDate", dayStart(x.start, hpd)),
        makeElement("ProjectObjectId", k),
        ...(a ? [makeElement("Type", nameOf(ACTIVITY_TYPES, a.type))] : []),
      ]);
    });
    const el = makeElement("BaselineProject", [
      ...(b.dataDate ? [makeElement("DataDate", dayStart(b.dataDate, defHpd))] : []),
      makeElement("Id", b.id), makeElement("Name", b.name || b.id), makeElement("ObjectId", k),
      makeElement("OriginalProjectObjectId", pid), ...acts,
    ]);
    if (old) root.children[root.children.indexOf(old)] = indent(el, 1, layout);
    else insertChild(root, el, ORDER.Root, 0, layout);
  }
  const choice = schedule.baselineChoice ?? {};
  field(project, 1, P, "CurrentBaselineProjectObjectId", choice.project !== undefined ? blKey.get(choice.project) : undefined,
    (old) => (old !== undefined && blById.has(old) ? blById.get(old) : undefined) === choice.project && !goneBl.has(old ?? ""));
  for (const role of ["primary", "secondary", "tertiary"] as const)
    if (choice[role] !== undefined) issue("baselineChoiceNotHeld", `baselineChoice.${role}`, `the file holds the project baseline only; the ${role} baseline choice is not written`);

  const keys: P6XmlKeys = {
    project: pid, projectNode: projNode ? nodeKey ?? pid : "",
    calendars: Object.fromEntries(calKey), wbs: Object.fromEntries(wbsKey), activities: Object.fromEntries(actKey),
    resources: Object.fromEntries(resKey), roles: Object.fromEntries(roleKey), curves: Object.fromEntries(curveKey), assignments: Object.fromEntries(asgKey), expenses: Object.fromEntries(expKey),
    costAccounts: Object.fromEntries(acctKey), codeTypes: Object.fromEntries(typeKey),
    codeValues: Object.fromEntries([...valueKey].map(([t, m]) => [t, Object.fromEntries(m)])),
    baselines: Object.fromEntries(blKey),
  };
  return {
    text: formatXml(doc), doc, keys,
    issues: issues.sort((a, b) => cmp(a.where, b.where) || cmp(a.code, b.code) || cmp(a.message, b.message)),
  };
}
