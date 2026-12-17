import { describe, expect, it } from "vitest";
import { type Schedule, validateSchedule } from "../src/engine/model";
import { elements, formatXml, parseXml, rootOf, valueOf, type XmlElement } from "../src/formats/mspdi";
import { ORDER, centsToMoney, readP6Xml, workTimes, writeP6Xml } from "../src/formats/p6xml";
import { readXer } from "../src/formats/xer";
import { scheduleFromGolden } from "./helpers/golden-model";
import g1 from "./golden/g1.json";
import g2 from "./golden/g2.json";
import culvert from "./fixtures/p6xml/culvert.xml?raw";
import yard from "./fixtures/p6xml/yard-drainage.xml?raw";
import pump from "./fixtures/xer/pump-station.xer?raw";

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);
const sameAs = (got: Schedule, want: Schedule) => {
  const norm = (s: Schedule) => {
    const x = clone(s);
    x.relationships.sort((a, b) => cmp(a.predId, b.predId) || cmp(a.succId, b.succId) || cmp(a.type, b.type));
    const byId = <T extends { id: string }>(l: T[]) => l.sort((a, b) => cmp(a.id, b.id));
    byId(x.calendars); byId(x.wbs); byId(x.activities); byId(x.resources); byId(x.assignments); byId(x.expenses); byId(x.costAccounts); byId(x.codeTypes);
    for (const t of x.codeTypes) byId(t.values);
    x.codeAssignments.sort((a, b) => cmp(a.activityId, b.activityId) || cmp(a.codeTypeId, b.codeTypeId));
    return x;
  };
  expect(norm(got)).toEqual(norm(want));
};
// Calendar ids are ObjectIds in the file; renames them as the writer's keys say, everywhere they are used.
function renameCalendars(s: Schedule, keys: Record<string, string>): Schedule {
  const m = (id: string) => keys[id] ?? id;
  const out = clone(s);
  out.project.defaultCalendarId = m(out.project.defaultCalendarId);
  for (const c of out.calendars) { c.id = m(c.id); if (c.baseCalendarId) c.baseCalendarId = m(c.baseCalendarId); for (const x of c.exceptions) delete x.name; }
  for (const a of out.activities) a.calendarId = m(a.calendarId);
  for (const r of out.resources) if (r.calendarId) r.calendarId = m(r.calendarId);
  return out;
}
const root = (text: string) => rootOf(parseXml(text).doc)!;
const projectEl = (text: string, id: string) => elements(root(text), "Project").find((p) => valueOf(p, "Id") === id)!;
const record = (parent: XmlElement, name: string, key: string) => elements(parent, name).find((e) => valueOf(e, "ObjectId") === key)!;

// A small schedule built in code, with ids that are not file keys.
const small = (): Schedule => ({
  project: { id: "S1", name: "Small job", start: "2027-03-01", defaultCalendarId: "WK", lagCalendar: "successor", progressMode: "retainedLogic" },
  calendars: [
    { id: "WK", name: "Weekdays", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [{ date: "2027-03-12", working: false }] },
    { id: "RND", name: "Round the clock", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], hoursPerDay: 24, exceptions: [] },
  ],
  wbs: [{ id: "TOP", code: "S1", name: "Small job", seq: 0 }],
  activities: [
    { id: "A", name: "First", wbsId: "TOP", calendarId: "WK", type: "task", durationType: "fixedDurationAndUnits", percentCompleteType: "duration", originalDuration: 3, percentComplete: 0 },
    { id: "B", name: "Second", wbsId: "TOP", calendarId: "RND", type: "task", durationType: "fixedDurationAndUnits", percentCompleteType: "duration", originalDuration: 2, percentComplete: 0 },
  ],
  relationships: [{ predId: "A", succId: "B", type: "FS", lag: 1 }],
  resources: [], assignments: [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
});

describe("P6 XML value text written", () => {
  it("writes money without trailing zeros and work times that end on their last minute", () => {
    expect(centsToMoney(125050)).toBe("1250.5");
    expect(centsToMoney(742000)).toBe("7420");
    expect(centsToMoney(1999)).toBe("19.99");
    expect(centsToMoney(-5)).toBe("-0.05");
    expect(centsToMoney(0)).toBe("0");
    const spans = (h: number) => workTimes(h).map((w) => `${valueOf(w, "Start")}-${valueOf(w, "Finish")}`);
    expect(spans(8)).toEqual(["08:00:00-15:59:00"]);
    expect(spans(10)).toEqual(["08:00:00-17:59:00"]);
    expect(spans(24)).toEqual(["00:00:00-11:59:00", "12:00:00-23:59:00"]);
  });
});

describe("writeP6Xml into the file it was read from", () => {
  it("writes an unchanged schedule back byte for byte, each project of a file", () => {
    for (const [text, project] of [[culvert, undefined], [yard, undefined], [yard, "YD-02"]] as const) {
      const r = readP6Xml(text, { project });
      const w = writeP6Xml(r.schedule!, { base: r });
      expect(w.text).toBe(text);
      expect(w.issues).toEqual([]);
      expect(w.keys).toEqual(r.keys);
    }
  });

  it("leaves the base untouched", () => {
    const r = readP6Xml(culvert);
    const s = clone(r.schedule!);
    s.activities[0]!.name = "Changed";
    writeP6Xml(s, { base: r });
    expect(formatXml(r.doc)).toBe(culvert);
  });

  it("writes an edit set that reads back as the edited schedule and keeps what it does not read", () => {
    const r = readP6Xml(culvert);
    const s = clone(r.schedule!);
    const a = (id: string) => s.activities.find((x) => x.id === id)!;
    s.project.dataDate = "2027-06-21";
    s.project.progressMode = "progressOverride";
    a("CR1040").name = "Set precast box sections";
    a("CR1040").originalDuration = 6;
    a("CR1040").remainingDuration = 6;
    a("CR1020").percentComplete = 75;
    a("CR1015").percentComplete = 75;
    a("CR1030").constraint = { type: "finishOnOrBefore", date: "2027-07-02" };
    delete a("CR1030").secondaryConstraint;
    // CR1060 goes; CR1065 comes in its place on the six-day calendar.
    s.activities = s.activities.filter((x) => x.id !== "CR1060");
    s.relationships = s.relationships.filter((x) => x.predId !== "CR1060" && x.succId !== "CR1060");
    s.activities.push({ id: "CR1065", name: "Headwalls", wbsId: "603", calendarId: "2", type: "task", durationType: "fixedUnits", percentCompleteType: "duration", originalDuration: 4, percentComplete: 0 });
    s.relationships.push({ predId: "CR1040", succId: "CR1065", type: "FS", lag: 0 }, { predId: "CR1065", succId: "CR1070", type: "FS", lag: 2 });
    s.relationships.find((x) => x.predId === "CR1015")!.lag = 2;
    // A new WBS node under Construction with one physical-percent activity.
    s.wbs.push({ id: "LND", code: "LND", name: "Landscaping", seq: 30, parentId: "602" });
    s.activities.push({ id: "CR1075", name: "Seed and mulch", wbsId: "LND", calendarId: "1", type: "task", durationType: "fixedDurationAndUnits", percentCompleteType: "physical", originalDuration: 2, percentComplete: 0 });
    s.relationships.push({ predId: "CR1070", succId: "CR1075", type: "FS", lag: 0 });
    s.calendars[0]!.exceptions.push({ date: "2027-09-06", working: false });
    s.resources.find((x) => x.id === "EXC")!.rates[1]!.centsPerUnit = 19500;
    s.resources.push({ id: "OPR", name: "Operator", type: "labor", unitsPerDay: 8, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 9800 }] });
    s.assignments.push({ id: "A9", activityId: "CR1065", resourceId: "OPR", costAccountId: "21", budgetedUnits: 32, actualUnits: 0, remainingUnits: 32, budgetedCost: 313600, actualCost: 0, remainingCost: 313600 });
    s.assignments = s.assignments.filter((x) => x.id !== "903");
    const ldr = s.assignments.find((x) => x.id === "902")!;
    ldr.actualUnits = 20;
    ldr.actualCost = 210000;
    s.expenses.find((x) => x.id === "951")!.actualCost = 100000;
    s.expenses.find((x) => x.id === "951")!.remainingCost = 350000;
    s.codeTypes[0]!.values.push({ id: "34", code: "CON-B", name: "On the road", parentId: "32" });
    s.codeAssignments.push({ activityId: "CR1065", codeTypeId: "30", valueId: "34" });
    s.codeAssignments = s.codeAssignments.filter((x) => x.activityId !== "CR1010");
    expect(validateSchedule(s)).toEqual([]);

    const w = writeP6Xml(s, { base: r });
    expect(w.issues).toEqual([]);
    expect(w.keys.wbs.LND).toBe("604");
    expect(w.keys.activities).toMatchObject({ CR1065: "712", CR1075: "713" });
    expect(w.keys.resources.OPR).toBe("13");
    const back = readP6Xml(w.text);
    const want = clone(s);
    want.wbs.find((x) => x.id === "LND")!.id = "604";
    want.activities.find((x) => x.id === "CR1075")!.wbsId = "604";
    want.assignments.find((x) => x.id === "A9")!.id = w.keys.assignments.A9!;
    sameAs(back.schedule!, want);
    expect(codes(back)).toEqual(codes(r));

    // What the reader leaves alone stays as written.
    for (const kept of [
      "<!-- Invented sample: a culvert replacement under a two-lane road. -->", "<Vendor>Valley Precast</Vendor>",
      "<RoleObjectId>50</RoleObjectId>", "<PricePerUnit2>110</PricePerUnit2>", "<GUID>{6F1C2E30-0000-4000-8000-000000000500}</GUID>",
      "<CreateDate>2027-04-20T09:30:00</CreateDate>", "<TypeObjectId>99</TypeObjectId>", "<PredecessorProjectObjectId>777</PredecessorProjectObjectId>",
      "<RelationshipLagCalendar>Predecessor Activity Calendar</RelationshipLagCalendar>", "<MakeOpenEndedActivitiesCritical>0</MakeOpenEndedActivitiesCritical>",
    ]) expect(w.text).toContain(kept);
    const p = projectEl(w.text, "CR-07");
    expect(valueOf(child(p, "ScheduleOptions"), "OutOfSequenceScheduleType")).toBe("Progress Override");
    // The loader's actuals keep their overtime part.
    const ra = record(p, "ResourceAssignment", "902");
    expect(["ActualUnits", "ActualRegularUnits", "ActualOvertimeUnits", "ActualCost", "ActualRegularCost", "ActualOvertimeCost"].map((n) => valueOf(ra, n)))
      .toEqual(["20", "14", "6", "2100", "1245", "855"]);
    expect(valueOf(record(p, "Activity", "703"), "PhysicalPercentComplete")).toBe("0.75");
    expect(valueOf(record(p, "Activity", "706"), "UnitsPercentComplete")).toBe("0.75");
    expect(elements(p, "Activity").map((e) => valueOf(e, "ObjectId"))).not.toContain("708");
    expect(w.text).not.toContain("<SuccessorActivityObjectId>708</SuccessorActivityObjectId>");
    expect(elements(p, "ResourceAssignment").map((e) => valueOf(e, "ObjectId"))).toEqual(["901", "902", "904", w.keys.assignments.A9]);
    // New records are laid out like the file, with CRLF and two-space indents.
    expect(w.text).toContain("\r\n    <Activity>\r\n      <CalendarObjectId>2</CalendarObjectId>\r\n      <DurationType>Fixed Units</DurationType>\r\n      <Id>CR1065</Id>\r\n");
    expect(w.text.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("changes only the elements an edit touches", () => {
    const r = readP6Xml(culvert);
    const s = clone(r.schedule!);
    s.activities.find((x) => x.id === "CR1040")!.originalDuration = 6;
    const w = writeP6Xml(s, { base: r });
    const before = culvert.split("\r\n"), after = w.text.split("\r\n");
    expect(after.length).toBe(before.length);
    expect(before.filter((l, k) => l !== after[k])).toEqual(["      <PlannedDuration>50</PlannedDuration>"]);
    expect(after.filter((l, k) => l !== before[k])).toEqual(["      <PlannedDuration>60</PlannedDuration>"]);
  });

  it("rewrites values the reader could not use into ones it can", () => {
    const text = culvert.replace("<PlannedDuration>50</PlannedDuration>", "<PlannedDuration>45</PlannedDuration>").replace("<Lag>20</Lag>", "<Lag>16</Lag>");
    const r = readP6Xml(text);
    expect(codes(r).filter((c) => c === "partDay")).toEqual(["partDay", "partDay"]);
    expect(writeP6Xml(r.schedule!, { base: r }).text).toBe(culvert);
  });

  it("drops the links, assignments, rates, codes and values of deleted records", () => {
    const r = readP6Xml(culvert);
    const s = clone(r.schedule!);
    s.activities = s.activities.filter((x) => x.id !== "CR1030");
    s.relationships = s.relationships.filter((x) => x.predId !== "CR1030" && x.succId !== "CR1030");
    s.assignments = s.assignments.filter((x) => x.activityId !== "CR1030" && x.resourceId !== "LDR");
    s.codeAssignments = s.codeAssignments.filter((x) => x.activityId !== "CR1030");
    s.resources = s.resources.filter((x) => x.id !== "LDR");
    s.resources.find((x) => x.id === "EXC")!.calendarId = undefined;
    delete s.resources.find((x) => x.id === "EXC")!.calendarId;
    s.calendars = s.calendars.filter((x) => x.id !== "3");
    s.codeTypes = s.codeTypes.filter((x) => x.id !== "40");
    s.codeTypes[0]!.values = s.codeTypes[0]!.values.filter((v) => v.id !== "31");
    s.codeAssignments = s.codeAssignments.filter((x) => x.valueId !== "31");
    s.costAccounts = s.costAccounts.filter((x) => x.id !== "22");
    for (const x of [...s.assignments, ...s.expenses]) if (x.costAccountId === "22") delete x.costAccountId;
    expect(validateSchedule(s)).toEqual([]);
    const w = writeP6Xml(s, { base: r });
    expect(w.issues).toEqual([]);
    const back = readP6Xml(w.text);
    sameAs(back.schedule!, s);
    for (const gone of [
      "<SuccessorActivityObjectId>704</SuccessorActivityObjectId>", "<PredecessorActivityObjectId>704</PredecessorActivityObjectId>",
      "<Name>Wheel loader</Name>", "<ResourceObjectId>12</ResourceObjectId>", "<Name>Early crew</Name>", "<Name>Crew</Name>",
      "<CodeValue>A</CodeValue>", "<CodeValue>PRE</CodeValue>", "<Name>Materials</Name>", "<CostAccountObjectId>22</CostAccountObjectId>",
    ]) expect(w.text).not.toContain(gone);
    // The role assignment on a held activity stays; the outside link to the deleted activity goes.
    expect(w.text).toContain("<RoleObjectId>50</RoleObjectId>");
    expect(codes(back)).toEqual(["unreadCodeAssignment", "unreadAssignment"]);
  });

  it("writes into one project of a file and leaves the other project and the baseline as written", () => {
    const r = readP6Xml(yard, { project: "YD-02" });
    const s = clone(r.schedule!);
    s.activities.find((x) => x.id === "S20")!.originalDuration = 2;
    s.project.progressMode = "retainedLogic";
    const w = writeP6Xml(s, { base: r });
    const block = (text: string, open: string, close: string) => text.slice(text.indexOf(open), text.indexOf(close, text.indexOf(open)) + close.length);
    expect(block(w.text, "    <Project>", "</Project>")).toBe(block(yard, "    <Project>", "</Project>"));
    expect(block(w.text, "    <BaselineProject>", "</BaselineProject>")).toBe(block(yard, "    <BaselineProject>", "</BaselineProject>"));
    expect(w.text).toContain("<OutOfSequenceScheduleType>Retained Logic</OutOfSequenceScheduleType>");
    sameAs(readP6Xml(w.text, { project: "YD-02" }).schedule!, s);
    sameAs(readP6Xml(w.text).schedule!, readP6Xml(yard).schedule!);
  });

  it("writes the progress mode and lag calendar into the schedule options, adding them when the project has none", () => {
    const r = readP6Xml(culvert);
    const s = clone(r.schedule!);
    s.project.lagCalendar = "twentyFourHour";
    const w = writeP6Xml(s, { base: r });
    sameAs(readP6Xml(w.text).schedule!, s);
    const p = projectEl(w.text, "CR-07");
    expect(valueOf(p, "RelationshipLagCalendar")).toBe("24 Hour Calendar");
    expect(valueOf(child(p, "ScheduleOptions"), "RelationshipLagCalendar")).toBe("24 Hour Calendar");
    // Lags are now counted in 24-hour days.
    expect(valueOf(record(p, "Relationship", "805"), "Lag")).toBe("48");

    const y = readP6Xml(yard);
    const t = clone(y.schedule!);
    t.project.progressMode = "progressOverride";
    const wy = writeP6Xml(t, { base: y });
    expect(wy.text).toContain("        <ScheduleOptions>\n            <OutOfSequenceScheduleType>Progress Override</OutOfSequenceScheduleType>\n            <ProjectObjectId>31</ProjectObjectId>\n        </ScheduleOptions>\n    </Project>");
    sameAs(readP6Xml(wy.text).schedule!, t);
  });

  it("rebuilds a work week or exception list that reads differently, and moves a calendar whose scope changes", () => {
    const r = readP6Xml(culvert);
    const s = clone(r.schedule!);
    s.calendars.find((c) => c.id === "2")!.workweek = ["mon", "tue", "wed", "thu", "fri"];
    s.calendars.find((c) => c.id === "2")!.exceptions = [{ date: "2027-06-19", working: true }];
    s.calendars.find((c) => c.id === "4")!.scope = "global";
    const w = writeP6Xml(s, { base: r });
    sameAs(readP6Xml(w.text).schedule!, s);
    const cal2 = record(root(w.text), "Calendar", "2");
    expect(elements(child(cal2, "StandardWorkWeek")!, "StandardWorkHours").map((d) => `${valueOf(d, "DayOfWeek")}:${elements(d, "WorkTime").length}`))
      .toEqual(["Sunday:0", "Monday:1", "Tuesday:1", "Wednesday:1", "Thursday:1", "Friday:1", "Saturday:0"]);
    expect(valueOf(child(child(cal2, "HolidayOrExceptions"), "HolidayOrException"), "Date")).toBe("2027-06-19T00:00:00");
    expect(record(root(w.text), "Calendar", "4")).toBeDefined();
    expect(elements(projectEl(w.text, "CR-07"), "Calendar")).toEqual([]);
  });
});

describe("writeP6Xml to a new file", () => {
  it("writes the culvert replacement so that reading it gives the same schedule", () => {
    const s = readP6Xml(culvert).schedule!;
    const w = writeP6Xml(s);
    expect(w.issues).toEqual([]);
    const back = readP6Xml(w.text);
    expect(back.issues).toEqual([]);
    expect(back.schedule).toEqual(s);
    expect(writeP6Xml(back.schedule!, { base: back }).text).toBe(w.text);
  });

  it("starts from the declaration and an empty root, with LF and two-space indents, and a namespace when given", () => {
    const w = writeP6Xml(small());
    expect(w.text.split("\n").slice(0, 4)).toEqual([
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', "<APIBusinessObjects>", "  <Calendar>", "    <HoursPerDay>24</HoursPerDay>",
    ]);
    expect(w.text.endsWith("</APIBusinessObjects>\n")).toBe(true);
    expect(w.text).not.toContain("\r");
    const ns = writeP6Xml(small(), { namespace: "urn:example:business-objects" });
    expect(ns.text.split("\n")[1]).toBe('<APIBusinessObjects xmlns="urn:example:business-objects">');
    expect(readP6Xml(ns.text).schedule).toEqual(readP6Xml(w.text).schedule);
  });

  it("puts every element in the schema's order", () => {
    const text = writeP6Xml(readP6Xml(culvert).schedule!).text;
    const check = (e: XmlElement, order: readonly string[]) => {
      const ranks = elements(e).map((c) => order.indexOf(c.name));
      expect(ranks.every((x) => x >= 0)).toBe(true);
      expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    };
    const rt = root(text);
    check(rt, ORDER.Root);
    const p = elements(rt, "Project")[0]!;
    check(p, ORDER.Project);
    for (const [parent, name] of [
      [rt, "Calendar"], [p, "Calendar"], [rt, "Resource"], [rt, "ResourceRate"], [rt, "CostAccount"], [rt, "ActivityCodeType"],
      [rt, "ActivityCode"], [p, "ActivityCodeType"], [p, "ActivityCode"], [p, "WBS"], [p, "Activity"], [p, "Relationship"],
      [p, "ResourceAssignment"], [p, "ActivityExpense"],
    ] as const) for (const e of elements(parent, name)) check(e, ORDER[name]);
    for (const a of elements(p, "Activity")) for (const c of elements(a, "Code")) check(c, ORDER.Code);
  });

  it("writes the XER pump station so that reading it gives the same schedule", () => {
    const s = readXer(pump).schedule!;
    const w = writeP6Xml(s);
    expect(w.issues).toEqual([]);
    const back = readP6Xml(w.text);
    expect(back.issues).toEqual([]);
    expect(back.schedule).toEqual(s);
    expect(w.keys.projectNode).toBe(s.wbs.find((n) => n.parentId === undefined)!.id);
  });

  it("writes G1 and G2 so that they read back the same, calendars renumbered and losses reported", () => {
    const s1 = scheduleFromGolden(g1);
    const w1 = writeP6Xml(s1);
    expect(w1.issues.map((i) => `${i.code} ${i.where}`)).toEqual(["exceptionName calendars[C5].exceptions", "projectNodeCode wbs[1].code", "projectNodeSeq wbs[1].seq"]);
    const want1 = renameCalendars(s1, w1.keys.calendars);
    want1.wbs[0] = { ...want1.wbs[0]!, code: s1.project.id, seq: 0 };
    sameAs(readP6Xml(w1.text).schedule!, want1);

    const s2 = scheduleFromGolden(g2);
    const w2 = writeP6Xml(s2);
    expect(codes(w2)).toEqual(["percentDerived", "exceptionName", "projectNodeAdded"]);
    const back2 = readP6Xml(w2.text);
    const node = back2.keys.projectNode;
    const want2 = renameCalendars(s2, w2.keys.calendars);
    for (const n of want2.wbs) n.parentId ??= node;
    want2.wbs.push({ id: node, code: s2.project.id, name: s2.project.name, seq: 0 });
    want2.activities.find((a) => a.id === "A170")!.percentComplete = back2.schedule!.activities.find((a) => a.id === "A170")!.percentComplete;
    sameAs(back2.schedule!, want2);
    expect(validateSchedule(back2.schedule!)).toEqual([]);
  });

  it("writes the same bytes whatever order the lists are in", () => {
    const s = readP6Xml(culvert).schedule!;
    const r = clone(s);
    for (const k of ["calendars", "wbs", "activities", "relationships", "resources", "assignments", "costAccounts", "expenses", "codeTypes", "codeAssignments"] as const)
      (r[k] as unknown[]).reverse();
    for (const t of r.codeTypes) t.values.reverse();
    for (const x of r.resources) x.rates.reverse();
    expect(writeP6Xml(r).text).toBe(writeP6Xml(s).text);
  });

  it("keeps numeric ids as keys when free, numbers the rest, and keys the project node", () => {
    const s = small();
    s.calendars.push({ id: "5", name: "Fives", scope: "global", workweek: ["mon"], hoursPerDay: 8, exceptions: [] });
    const w = writeP6Xml(s);
    expect(w.keys).toMatchObject({ project: "1", projectNode: "1", calendars: { 5: "5", RND: "6", WK: "7" }, activities: { A: "2", B: "3" } });
    expect(valueOf(elements(root(w.text), "Project")[0], "WBSObjectId")).toBe("1");
    const back = readP6Xml(w.text);
    const want = renameCalendars(s, w.keys.calendars);
    want.wbs[0]!.id = "1";
    for (const a of want.activities) a.wbsId = "1";
    sameAs(back.schedule!, want);
    expect(back.schedule!.relationships).toEqual([{ predId: "A", succId: "B", type: "FS", lag: 1 }]);
    expect(valueOf(elements(projectEl(w.text, "S1"), "Relationship")[0], "Lag")).toBe("24");
  });

  it("writes every constraint type, with the secondary only beside a primary", () => {
    const s = small();
    const types = ["startOnOrAfter", "startOnOrBefore", "finishOnOrAfter", "finishOnOrBefore", "startOn", "finishOn", "mandatoryStart", "mandatoryFinish"] as const;
    s.activities = types.map((type, k) => ({
      id: `C${k}`, name: type, wbsId: "TOP", calendarId: k % 2 ? "RND" : "WK", type: "task", durationType: "fixedDurationAndUnits",
      percentCompleteType: "duration", originalDuration: 1, percentComplete: 0, constraint: { type, date: "2027-03-17" },
      ...(type === "startOnOrAfter" ? { secondaryConstraint: { type: "finishOnOrBefore" as const, date: "2027-03-31" } } : {}),
    }));
    s.activities.push({ ...s.activities[0]!, id: "C9", constraint: { type: "asLateAsPossible" }, secondaryConstraint: undefined });
    delete s.activities[8]!.secondaryConstraint;
    s.relationships = [];
    expect(validateSchedule(s)).toEqual([]);
    const w = writeP6Xml(s);
    const back = readP6Xml(w.text);
    sameAs(back.schedule!, (() => { const x = renameCalendars(s, w.keys.calendars); x.wbs[0]!.id = "1"; for (const a of x.activities) a.wbsId = "1"; return x; })());
    const p = projectEl(w.text, "S1");
    const c = (id: string) => record(p, "Activity", w.keys.activities[id]!);
    expect(valueOf(c("C7"), "PrimaryConstraintType")).toBe("Mandatory Finish");
    // A finish on the 24-hour calendar ends at midnight, written as 00:00 the next day.
    expect(valueOf(c("C7"), "PrimaryConstraintDate")).toBe("2027-03-18T00:00:00");
    expect(valueOf(c("C0"), "PrimaryConstraintDate")).toBe("2027-03-17T08:00:00");
    expect(valueOf(c("C0"), "SecondaryConstraintType")).toBe("Finish On or Before");
    expect(valueOf(c("C9"), "PrimaryConstraintDate")).toBeUndefined();
  });

  it("reports what the file cannot hold", () => {
    const s = small();
    s.wbs = [{ id: "W1", code: "W1", name: "One", seq: 1 }, { id: "W2", code: "W2", name: "Two", seq: 2 }];
    s.activities[0]!.wbsId = "W1";
    s.activities[1]!.wbsId = "W2";
    s.activities[1]!.percentComplete = 40;
    s.calendars[0]!.exceptions[0]!.name = "Spring break";
    const w = writeP6Xml(s);
    expect(w.issues.map((i) => `${i.code} ${i.where}`)).toEqual([
      "percentDerived activities[B].percentComplete", "exceptionName calendars[WK].exceptions", "projectNodeAdded wbs",
    ]);
    const back = readP6Xml(w.text).schedule!;
    expect(back.wbs.map((n) => [n.id, n.code, n.parentId ?? "-"])).toEqual([["1", "W1", "1-project"], ["1-project", "S1", "-"], ["2", "W2", "1-project"]]);
    expect(validateSchedule(back)).toEqual([]);
  });

  it("numbers new activities apart from every WBS node, the project's own included", () => {
    const s = small();
    s.wbs.push({ id: "2", code: "W2", name: "Second area", parentId: "TOP", seq: 1 });
    s.activities[1]!.wbsId = "2";
    const w = writeP6Xml(s);
    const wbsKeys = [w.keys.projectNode, ...Object.values(w.keys.wbs)];
    expect(new Set(wbsKeys).size).toBe(2);
    expect(Object.values(w.keys.activities).filter((k) => wbsKeys.includes(k))).toEqual([]);
    // An activity the base file numbers like a node keeps its number.
    const r = readP6Xml(yard, { project: "YD-02" });
    expect(writeP6Xml(r.schedule!, { base: r }).keys.activities.S10).toBe(r.keys.activities.S10);
  });

  it("gives a new activity under way a planned start at its actual start, and leaves records in the file as they are", () => {
    const s = small();
    s.project.dataDate = "2027-03-03";
    Object.assign(s.activities[0]!, { actualStart: "2027-03-01", remainingDuration: 1, percentComplete: 50 });
    const act = (text: string, id: string) => elements(projectEl(text, "S1"), "Activity").find((e) => valueOf(e, "Id") === id)!;
    const w = writeP6Xml(s);
    expect(valueOf(act(w.text, "A"), "PlannedStartDate")).toBe("2027-03-01T08:00:00");
    expect(valueOf(act(w.text, "B"), "PlannedStartDate")).toBeUndefined();
    // The culvert file's activities under way have none, and the written-back file still has none.
    const r = readP6Xml(culvert);
    const back = writeP6Xml(r.schedule!, { base: r }).text;
    expect(back).toBe(culvert);
    expect(back).not.toMatch(/<Activity>(?:(?!<\/Activity>)[\s\S])*<PlannedStartDate>/);
  });
});

function child(e: XmlElement | undefined, name: string) {
  return e ? elements(e, name)[0] : undefined;
}
