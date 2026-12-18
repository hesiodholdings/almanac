import { describe, expect, it } from "vitest";
import { type Schedule, validateSchedule } from "../src/engine/model";
import {
  ORDER, centsToCurrency, dayFinish, dayStart, daySpans, elements, formatDuration, formatNumber, formatXml, itemsOf,
  parseXml, readMspdi, rootOf, valueOf, writeMspdi,
} from "../src/formats/mspdi";
import { readXer } from "../src/formats/xer";
import { scheduleFromGolden } from "./helpers/golden-model";
import g1 from "./golden/g1.json";
import g2 from "./golden/g2.json";
import lift from "./fixtures/mspdi/lift-station.xml?raw";
import paving from "./fixtures/mspdi/night-paving.xml?raw";
import pump from "./fixtures/xer/pump-station.xer?raw";

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);
// The reader's order: links by predecessor, successor, type; WBS seq as sibling position.
const sortLinks = (s: Schedule) => { s.relationships.sort((a, b) => cmp(a.predId, b.predId) || cmp(a.succId, b.succId) || cmp(a.type, b.type)); return s; };
const tasks = (text: string) => itemsOf(rootOf(parseXml(text).doc), "Tasks", "Task");
const task = (text: string, uid: string) => tasks(text).find((t) => valueOf(t, "UID") === uid)!;
// Calendar ids are UIDs in the file; renames them as the writer's keys say, everywhere they are used.
function renameCalendars(s: Schedule, keys: Record<string, string>): Schedule {
  const m = (id: string) => keys[id] ?? id;
  const out = clone(s);
  out.project.defaultCalendarId = m(out.project.defaultCalendarId);
  for (const c of out.calendars) { c.id = m(c.id); if (c.baseCalendarId) c.baseCalendarId = m(c.baseCalendarId); }
  for (const a of out.activities) a.calendarId = m(a.calendarId);
  for (const r of out.resources) if (r.calendarId) r.calendarId = m(r.calendarId);
  return out;
}
const sameAs = (got: Schedule, want: Schedule) => {
  const norm = (s: Schedule) => {
    const x = sortLinks(clone(s));
    const byId = <T extends { id: string }>(l: T[]) => l.sort((a, b) => cmp(a.id, b.id));
    byId(x.calendars); byId(x.wbs); byId(x.activities); byId(x.resources); byId(x.assignments); byId(x.expenses); byId(x.codeTypes);
    return x;
  };
  expect(norm(got)).toEqual(norm(want));
};

// A small schedule built in code, with ids that are not file keys.
const small = (): Schedule => ({
  project: { id: "S1", name: "Small job", start: "2027-03-01", defaultCalendarId: "WK", lagCalendar: "successor", progressMode: "retainedLogic" },
  calendars: [
    { id: "WK", name: "Weekdays", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [{ date: "2027-03-12", working: false }] },
    { id: "RND", name: "Round the clock", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], hoursPerDay: 24, exceptions: [] },
  ],
  wbs: [{ id: "TOP", code: "S1", name: "Small job", seq: 1 }],
  activities: [
    { id: "A", name: "First", wbsId: "TOP", calendarId: "WK", type: "task", durationType: "fixedDurationAndUnits", percentCompleteType: "duration", originalDuration: 3, percentComplete: 0 },
    { id: "B", name: "Second", wbsId: "TOP", calendarId: "RND", type: "task", durationType: "fixedDurationAndUnits", percentCompleteType: "duration", originalDuration: 2, percentComplete: 0 },
  ],
  relationships: [{ predId: "A", succId: "B", type: "FS", lag: 1 }],
  resources: [], assignments: [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
});

describe("Project XML value text written", () => {
  it("writes durations, numbers and rates without float tails", () => {
    expect(formatDuration(16)).toBe("PT16H0M0S");
    expect(formatDuration(7.5)).toBe("PT7H30M0S");
    expect(formatDuration(0.01)).toBe("PT0H0M36S");
    expect(formatDuration(1 / 3)).toBe("PT0H20M0S");
    expect(formatDuration(-8)).toBe("-PT8H0M0S");
    expect(formatDuration(0)).toBe("PT0H0M0S");
    expect(formatNumber(10 / 8)).toBe("1.25");
    expect(formatNumber(0.1 + 0.2)).toBe("0.3");
    expect(centsToCurrency(19250)).toBe("192.50");
    expect(centsToCurrency(-5)).toBe("-0.05");
  });

  it("makes working times that add up to the hours of a day, and dates at their ends", () => {
    expect(daySpans(8)).toEqual([[480, 960]]);
    expect(daySpans(10)).toEqual([[480, 1080]]);
    expect(daySpans(24)).toEqual([[0, 720], [720, 1440]]);
    expect(daySpans(20)).toEqual([[240, 720], [720, 1440]]);
    expect(dayStart("2027-03-01", 8)).toBe("2027-03-01T08:00:00");
    expect(dayFinish("2027-03-01", 8)).toBe("2027-03-01T16:00:00");
    expect(dayStart("2027-03-01", 24)).toBe("2027-03-01T00:00:00");
    expect(dayFinish("2027-03-01", 24)).toBe("2027-03-02T00:00:00");
    expect(dayFinish("2027-12-31", 24)).toBe("2028-01-01T00:00:00");
  });
});

describe("writeMspdi into the file it was read from", () => {
  it("writes an unchanged schedule back byte for byte", () => {
    for (const text of [lift, paving]) {
      const r = readMspdi(text);
      const w = writeMspdi(r.schedule!, { base: r });
      expect(w.text).toBe(text);
      expect(w.issues).toEqual([]);
      expect(w.keys).toMatchObject({ activities: r.keys.activities, wbs: r.keys.wbs, resources: r.keys.resources });
    }
  });

  it("leaves the base untouched", () => {
    const r = readMspdi(lift);
    const s = clone(r.schedule!);
    s.activities[0]!.name = "Changed";
    writeMspdi(s, { base: r });
    expect(formatXml(r.doc)).toBe(lift);
  });

  it("writes an edit set that reads back as the edited schedule and keeps what it does not read", () => {
    const r = readMspdi(lift);
    const s = clone(r.schedule!);
    const a = (id: string) => s.activities.find((x) => x.id === id)!;
    a("LS110").name = "Excavate & shore wet well";
    a("LS110").remainingDuration = 3;
    a("LS110").percentComplete = 70;
    a("LS130").originalDuration = 9;
    a("LS130").constraint = { type: "startOnOrAfter", date: "2027-05-20" };
    a("LS130").deadline = "2027-07-02";
    delete a("LS200").deadline;
    a("LS120").percentComplete = 25;
    // LS140 goes; LS150 comes in its place, on the four-tens calendar.
    s.activities = s.activities.filter((x) => x.id !== "LS140");
    s.activities.push({ id: "LS150", name: "Backfill wet well", wbsId: "4", calendarId: "2", type: "task", durationType: "fixedUnits", percentCompleteType: "duration", originalDuration: 4, percentComplete: 0 });
    s.relationships = s.relationships.filter((x) => x.predId !== "LS140" && x.succId !== "LS140");
    s.relationships.push({ predId: "LS130", succId: "LS150", type: "FS", lag: 2 }, { predId: "LS150", succId: "LS200", type: "FS", lag: 0 });
    s.relationships.find((x) => x.type === "SS")!.lag = 2;
    // A new WBS node under Equipment with one activity.
    s.wbs.push({ id: "CTL", code: "CT", name: "Controls", seq: 1, parentId: "8" });
    s.activities.push({ id: "LS220", name: "Panel wiring", wbsId: "CTL", calendarId: "1", type: "task", durationType: "fixedDurationAndUnits", percentCompleteType: "physical", originalDuration: 5, percentComplete: 0 });
    s.calendars[0]!.exceptions.push({ date: "2027-09-06", working: false, name: "Autumn holiday" });
    s.resources.find((x) => x.id === "EXC")!.rates[1]!.centsPerUnit = 19500;
    s.resources.push({ id: "ELEC", name: "Electrician", type: "labor", unitsPerDay: 8, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 9800 }] });
    s.assignments.push({ id: "A9", activityId: "LS220", resourceId: "ELEC", budgetedUnits: 40, actualUnits: 0, remainingUnits: 40, budgetedCost: 392000, actualCost: 0, remainingCost: 392000 });
    s.assignments = s.assignments.filter((x) => x.id !== "3");
    s.expenses[0]!.actualCost = 100000;
    s.expenses[0]!.remainingCost = 150000;
    s.codeAssignments.push({ activityId: "LS220", codeTypeId: "1", valueId: "3" });
    s.codeAssignments = s.codeAssignments.filter((x) => x.activityId !== "LS110");
    s.codeTypes[0]!.values.push({ id: "4", code: "EQ-C", name: "Controls", parentId: "3" });
    expect(validateSchedule(s)).toEqual([]);

    const w = writeMspdi(s, { base: r });
    expect(w.issues).toEqual([]);
    const back = readMspdi(w.text);
    const want = clone(s);
    want.assignments.find((x) => x.id === "A9")!.id = w.keys.assignments.A9!;
    want.activities.find((x) => x.id === "LS110")!.percentComplete = 70;
    sameAs(back.schedule!, want);
    expect(w.keys.wbs.CTL).toBe("12");
    expect(w.keys.activities).toMatchObject({ LS150: "13", LS220: "14" });

    // What the reader leaves alone stays as written.
    for (const kept of [
      "<!-- The wet well is dug before the base slab is placed. -->", "<Baseline>", "Crew A &amp; Crew B",
      "<CrossProjectName>Power feed\\77</CrossProjectName>", "<RateTable>1</RateTable>", "<IsNull>1</IsNull>",
      "<ResourceUID>-65535</ResourceUID>", "<CreationDate>2027-04-20T09:30:00</CreationDate>", "<Name>Year end</Name>",
    ]) expect(w.text).toContain(kept);
    expect(back.issues.map((i) => i.code)).toEqual(codes(r));
    // The deleted task is gone with its link; the rows are renumbered and placed in the tree.
    expect(tasks(w.text).map((t) => `${valueOf(t, "UID")}:${valueOf(t, "ID")}:${valueOf(t, "OutlineNumber")}`)).toEqual([
      "0:0:0", "1:1:1", "2:2:1.1", "3:3:1.2", "4:4:1.3", "5:5:1.3.1", "6:6:1.3.2", "13:7:1.3.3", "8:8:2", "9:9:2.1",
      "10:10:2.2", "12:11:2.3", "14:12:2.3.1", "11:13:undefined",
    ]);
    expect(valueOf(task(w.text, "12"), "WBS")).toBe("EQ.CT");
    expect(w.text).not.toContain("<PredecessorUID>7</PredecessorUID>");
    // The assignment of the removed pump row is gone; the one on a summary task stays.
    expect(itemsOf(rootOf(parseXml(w.text).doc), "Assignments", "Assignment").map((x) => valueOf(x, "UID"))).toEqual(["1", "2", "4", "5", "6", "7"]);
  });

  it("changes only the elements an edit touches", () => {
    const r = readMspdi(lift);
    const s = clone(r.schedule!);
    s.activities.find((x) => x.id === "LS130")!.originalDuration = 9;
    const w = writeMspdi(s, { base: r });
    const before = lift.split("\r\n"), after = w.text.split("\r\n");
    expect(after.length).toBe(before.length);
    expect(before.filter((l, k) => l !== after[k])).toEqual(["      <Duration>PT80H0M0S</Duration>"]);
    expect(after.filter((l, k) => l !== before[k])).toEqual(["      <Duration>PT90H0M0S</Duration>"]);
  });

  it("rewrites values the reader could not use into ones it can", () => {
    const text = lift.replace("<Duration>PT24H0M0S</Duration>", "<Duration>PT20H0M0S</Duration>").replace("<LinkLag>4800</LinkLag>", "<LinkLag>4000</LinkLag>");
    const r = readMspdi(text);
    expect(codes(r).filter((c) => c === "partDay")).toEqual(["partDay", "partDay"]);
    const w = writeMspdi(r.schedule!, { base: r });
    expect(w.text).toBe(lift);
  });

  it("writes the id field into a file that had none, only on tasks whose id is not their UID", () => {
    const r = readMspdi(paving);
    const s = clone(r.schedule!);
    s.activities.push({ id: "P40", name: "Sweep", wbsId: "0", calendarId: "5", type: "task", durationType: "fixedUnitsPerTime", percentCompleteType: "duration", originalDuration: 1, percentComplete: 0 });
    s.activities.push({ id: "7", name: "Inspect", wbsId: "0", calendarId: "5", type: "finishMilestone", durationType: "fixedUnitsPerTime", percentCompleteType: "duration", originalDuration: 0, percentComplete: 0 });
    s.relationships.push({ predId: "3", succId: "P40", type: "FS", lag: 0 });
    const w = writeMspdi(s, { base: r });
    expect(w.keys.idField).toBe("188743731");
    expect(w.keys.activities).toMatchObject({ P40: "8", 7: "7" });
    const back = readMspdi(w.text);
    sameAs(back.schedule!, s);
    expect(w.text).toContain("<ExtendedAttributes>\n    <ExtendedAttribute>\n      <FieldID>188743731</FieldID>\n      <FieldName>Text1</FieldName>\n      <Alias>Activity ID</Alias>");
    expect(elements(task(w.text, "7"), "ExtendedAttribute")).toEqual([]);
    expect(valueOf(elements(task(w.text, "8"), "ExtendedAttribute")[0], "Value")).toBe("P40");
    // New tasks follow the file's four-space layout and LF line ends; the old tasks are as they were.
    expect(w.text).toContain(paving.slice(paving.indexOf("  <Tasks>"), paving.indexOf("  </Tasks>")));
    expect(w.text).toContain("\n    <Task>\n      <UID>8</UID>\n      <ID>5</ID>\n      <Name>Sweep</Name>\n");
    expect(w.text).not.toContain("\r");
  });

  it("drops links, assignments and codes of deleted records, and links to removed tasks from tasks it does not hold", () => {
    const r = readMspdi(lift);
    const s = clone(r.schedule!);
    s.activities = s.activities.filter((x) => x.id !== "LS200");
    s.relationships = s.relationships.filter((x) => x.predId !== "LS200" && x.succId !== "LS200");
    s.assignments = s.assignments.filter((x) => x.activityId !== "LS200");
    s.expenses = [];
    s.codeAssignments = s.codeAssignments.filter((x) => x.activityId !== "LS200");
    s.codeTypes = [];
    s.codeAssignments = [];
    s.resources = s.resources.filter((x) => x.id !== "CRN");
    s.calendars = s.calendars.filter((x) => x.id !== "3");
    const w = writeMspdi(s, { base: r });
    const back = readMspdi(w.text);
    sameAs(back.schedule!, s);
    expect(w.text).not.toContain("<OutlineCode>");
    expect(w.text).not.toContain("<Name>Freight</Name>");
    expect(w.text).not.toContain("<Name>Crane crew</Name>");
    expect(itemsOf(rootOf(parseXml(w.text).doc), "Assignments", "Assignment").map((x) => valueOf(x, "UID"))).toEqual(["1", "5", "6"]);
    expect(w.text).toContain("<OutlineCodes>");
  });
});

describe("writeMspdi to a new file", () => {
  it("marks a shared calendar with a base calendar as a base calendar, so its tasks keep it", () => {
    const s = small();
    s.calendars[1]!.baseCalendarId = "WK";
    const w = writeMspdi(s);
    const cal = elements(elements(rootOf(parseXml(w.text).doc)!, "Calendars")[0]!, "Calendar").find((c) => valueOf(c, "Name") === "Round the clock")!;
    expect([valueOf(cal, "BaseCalendarUID"), valueOf(cal, "IsBaseCalendar")]).toEqual([w.keys.calendars.WK, "1"]);
    const back = readMspdi(w.text);
    expect(back.issues.map((i) => i.code)).not.toContain("resourceCalendarOnTask");
    const rnd = back.schedule!.calendars.find((c) => c.name === "Round the clock")!;
    expect(rnd.scope).toBe("global");
    expect(back.schedule!.activities.find((a) => a.id === "B")!).toMatchObject({ calendarId: rnd.id, originalDuration: 2 });
  });

  it("writes the lift station so that reading it gives the same schedule", () => {
    const s = readMspdi(lift).schedule!;
    const w = writeMspdi(s);
    expect(w.issues).toEqual([]);
    const back = readMspdi(w.text);
    expect(back.issues).toEqual([]);
    expect(back.schedule).toEqual(s);
    expect(writeMspdi(back.schedule!, { base: back }).text).toBe(w.text);
  });

  it("starts from the declaration, the namespace and the save version, with LF and two-space indents", () => {
    const w = writeMspdi(small());
    expect(w.text.split("\n").slice(0, 5)).toEqual([
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', '<Project xmlns="http://schemas.microsoft.com/project">',
      "  <SaveVersion>12</SaveVersion>", "  <Name>S1</Name>", "  <Title>Small job</Title>",
    ]);
    expect(w.text.endsWith("</Project>\n")).toBe(true);
    expect(w.text).not.toContain("\r");
  });

  it("puts every element in the schema's order", () => {
    const text = writeMspdi(readXer(pump).schedule!).text;
    const root = rootOf(parseXml(text).doc)!;
    const inOrder = (e: ReturnType<typeof rootOf>, order: readonly string[]) => {
      const names = elements(e!).map((c) => c.name);
      const ranks = names.map((n) => order.indexOf(n));
      expect(ranks.every((x) => x >= 0)).toBe(true);
      expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    };
    inOrder(root, ORDER.Project);
    for (const c of itemsOf(root, "Calendars", "Calendar")) {
      inOrder(c, ORDER.Calendar);
      for (const d of itemsOf(c, "WeekDays", "WeekDay")) inOrder(d, ORDER.WeekDay);
      for (const x of itemsOf(c, "Exceptions", "Exception")) inOrder(x, ORDER.Exception);
    }
    for (const t of itemsOf(root, "Tasks", "Task")) {
      inOrder(t, ORDER.Task);
      for (const l of elements(t, "PredecessorLink")) inOrder(l, ORDER.PredecessorLink);
    }
    for (const r of itemsOf(root, "Resources", "Resource")) {
      inOrder(r, ORDER.Resource);
      for (const x of itemsOf(r, "Rates", "Rate")) inOrder(x, ORDER.Rate);
    }
    for (const a of itemsOf(root, "Assignments", "Assignment")) inOrder(a, ORDER.Assignment);
    for (const o of itemsOf(root, "OutlineCodes", "OutlineCode")) {
      inOrder(o, ORDER.OutlineCode);
      for (const v of itemsOf(o, "Values", "Value")) inOrder(v, ORDER.Value);
    }
    for (const x of itemsOf(root, "ExtendedAttributes", "ExtendedAttribute")) inOrder(x, ORDER.ExtendedAttribute);
  });

  it("writes the XER pump station with what the file cannot hold reported and the rest read back", () => {
    const s = readXer(pump).schedule!;
    const w = writeMspdi(s);
    expect(w.issues.map((i) => `${i.code} ${i.where}`)).toEqual([
      "notHeld activities[A1000].type", "notHeld activities[A1020].durationType",
      "notHeld activities[A1030].percentCompleteType", "notHeld activities[A1030].secondaryConstraint",
      "notHeld activities[A1050].percentCompleteType",
      "notHeld activities[A1050].type", "notHeld activities[A1060].type", "notHeld assignments[600].costAccountId", "notHeld assignments[600].costLinked",
      "notHeld assignments[601].costAccountId", "notHeld assignments[601].costLinked", "notHeld calendars[11].scope", "notHeld codeTypes[901].scope", "notHeld codeTypes[903].scope",
      "notHeld costAccounts", "notHeld expenses[800].costAccountId", "notHeld project.mustFinishBy", "notHeld resources[CRANE].rates",
      "notHeld resources[CRANE].type",
    ]);
    const back = readMspdi(w.text);
    expect(back.issues).toEqual([]);
    expect(validateSchedule(back.schedule!)).toEqual([]);
    // The schedule as the file holds it.
    const want = clone(s);
    delete want.project.mustFinishBy;
    delete want.activities.find((a) => a.id === "A1030")!.secondaryConstraint;
    want.calendars.find((c) => c.id === "11")!.scope = "global";
    want.costAccounts = [];
    for (const x of [...want.assignments, ...want.expenses]) delete x.costAccountId;
    for (const x of want.assignments) delete x.costLinked;
    for (const x of want.expenses) if (x.accrual === "uniform") delete x.accrual;
    for (const r of want.resources) for (const x of r.rates) delete x.centsPerUnit2;
    want.resources.find((x) => x.id === "CRANE")!.type = "labor";
    const typeIds: Record<string, string> = { 900: "1", 901: "2", 903: "3" };
    for (const t of want.codeTypes) { t.id = typeIds[t.id]!; t.scope = "global"; }
    for (const c of want.codeAssignments) c.codeTypeId = typeIds[c.codeTypeId]!;
    expect(w.keys.codeTypes).toEqual({ 900: "188744096", 901: "188744098", 903: "188744100" });
    const seq = new Map(back.schedule!.wbs.map((n) => [n.id, n.seq]));
    for (const n of want.wbs) n.seq = seq.get(n.id)!;
    for (const a of want.activities) {
      const got = back.schedule!.activities.find((x) => x.id === a.id)!;
      if (a.type === "startMilestone") a.type = "finishMilestone";
      if (a.type === "levelOfEffort" || a.type === "resourceDependent") a.type = "task";
      if (a.durationType === "fixedDurationAndUnitsPerTime") a.durationType = "fixedDurationAndUnits";
      if (a.percentCompleteType === "units") { a.percentCompleteType = "duration"; a.percentComplete = got.percentComplete; }
    }
    sameAs(back.schedule!, want);
  });

  it("writes G1 and G2 so that they read back the same, calendars renumbered", () => {
    for (const g of [g1, g2]) {
      const s = scheduleFromGolden(g as Parameters<typeof scheduleFromGolden>[0]);
      const w = writeMspdi(s);
      const back = readMspdi(w.text);
      expect(back.issues).toEqual([]);
      const want = renameCalendars(s, w.keys.calendars);
      for (const a of want.activities) a.percentComplete = back.schedule!.activities.find((x) => x.id === a.id)!.percentComplete;
      sameAs(back.schedule!, want);
      expect(writeMspdi(back.schedule!, { base: back }).text).toBe(w.text);
    }
  });

  it("reports a percent complete that reads back otherwise from the durations", () => {
    const s = scheduleFromGolden(g2 as Parameters<typeof scheduleFromGolden>[0]);
    const w = writeMspdi(s);
    const derived = w.issues.filter((i) => i.code === "percentDerived");
    expect(derived.length).toBe(w.issues.length);
    for (const i of derived) {
      const a = s.activities.find((x) => `activities[${x.id}].percentComplete` === i.where)!;
      expect(a.actualStart && !a.actualFinish).toBeTruthy();
    }
  });

  it("writes dates at the calendar's working times, a day ending at midnight as 00:00 the next day", () => {
    const s = small();
    s.project.dataDate = "2027-03-03";
    Object.assign(s.activities[0]!, { actualStart: "2027-03-01", actualFinish: "2027-03-03", remainingDuration: 0, percentComplete: 100 });
    Object.assign(s.activities[1]!, { actualStart: "2027-03-04", remainingDuration: 1, percentComplete: 50, constraint: { type: "finishOnOrBefore", date: "2027-03-10" } });
    const w = writeMspdi(s);
    const a = task(w.text, w.keys.activities.A!), b = task(w.text, w.keys.activities.B!);
    expect([valueOf(a, "ActualStart"), valueOf(a, "ActualFinish"), valueOf(a, "ActualDuration")]).toEqual(["2027-03-01T08:00:00", "2027-03-03T16:00:00", "PT24H0M0S"]);
    expect([valueOf(b, "ActualStart"), valueOf(b, "RemainingDuration"), valueOf(b, "ActualDuration"), valueOf(b, "ConstraintDate")]).toEqual(["2027-03-04T00:00:00", "PT24H0M0S", "PT24H0M0S", "2027-03-11T00:00:00"]);
    expect(valueOf(rootOf(parseXml(w.text).doc), "StatusDate")).toBe("2027-03-03T00:00:00");
    // The lag is a day of the successor's 24-hour calendar, in tenths of a minute.
    expect(valueOf(elements(b, "PredecessorLink")[0], "LinkLag")).toBe("14400");
    sameAs(readMspdi(w.text).schedule!, renameCalendars(s, w.keys.calendars));
  });

  it("numbers records whose ids are not keys, keeps numeric ids, and gives a clashing id the next free number", () => {
    const s = small();
    s.wbs[0]!.id = "2";
    for (const a of s.activities) a.wbsId = "2";
    s.activities[0]!.id = "5";
    s.activities[1]!.id = "2";
    s.relationships = [{ predId: "5", succId: "2", type: "FS", lag: 1 }];
    const w = writeMspdi(s);
    expect(w.keys.calendars).toEqual({ RND: "1", WK: "2" });
    expect(w.keys.wbs).toEqual({ 2: "2" });
    expect(w.keys.activities).toEqual({ 2: "6", 5: "5" });
    const back = readMspdi(w.text).schedule!;
    expect(back.activities.map((a) => a.id)).toEqual(["2", "5"]);
    expect(back.wbs.map((n) => n.id)).toEqual(["2"]);
  });

  it("writes the same bytes whatever order the lists are in", () => {
    const s = readMspdi(lift).schedule!;
    const r = clone(s);
    for (const k of ["calendars", "wbs", "activities", "relationships", "resources", "assignments", "expenses", "codeTypes", "codeAssignments"] as const) (r[k] as unknown[]).reverse();
    r.codeTypes[0]!.values.reverse();
    expect(writeMspdi(r).text).toBe(writeMspdi(s).text);
  });

  it("writes every constraint type, mandatory ones as their nearest, the deadline as the deadline, and no secondary", () => {
    const s = small();
    const types = ["startOnOrAfter", "startOnOrBefore", "finishOnOrAfter", "finishOnOrBefore", "startOn", "finishOn", "mandatoryStart", "mandatoryFinish", "asLateAsPossible"] as const;
    s.activities = types.map((t, k) => ({
      id: `C${k}`, name: t, wbsId: "TOP", calendarId: "WK", type: "task", durationType: "fixedDurationAndUnits", percentCompleteType: "duration",
      originalDuration: 1, percentComplete: 0, constraint: t === "asLateAsPossible" ? { type: t } : { type: t, date: "2027-03-08" },
    }));
    s.activities[0]!.secondaryConstraint = { type: "finishOnOrBefore", date: "2027-03-19" };
    s.activities[1]!.secondaryConstraint = { type: "finishOnOrAfter", date: "2027-03-19" };
    s.activities[2]!.deadline = "2027-03-26";
    s.relationships = [];
    const w = writeMspdi(s);
    const t = (k: number) => task(w.text, w.keys.activities[`C${k}`]!);
    expect(types.map((_, k) => valueOf(t(k), "ConstraintType"))).toEqual(["4", "5", "6", "7", "2", "3", "2", "3", "1"]);
    expect(types.map((_, k) => valueOf(t(k), "ConstraintDate"))).toEqual([
      "2027-03-08T08:00:00", "2027-03-08T08:00:00", "2027-03-08T16:00:00", "2027-03-08T16:00:00", "2027-03-08T08:00:00",
      "2027-03-08T16:00:00", "2027-03-08T08:00:00", "2027-03-08T16:00:00", undefined,
    ]);
    expect(valueOf(t(0), "Deadline")).toBeUndefined();
    expect(valueOf(t(1), "Deadline")).toBeUndefined();
    expect(valueOf(t(2), "Deadline")).toBe("2027-03-26T16:00:00");
    expect(w.issues.map((i) => `${i.code} ${i.where}`)).toEqual([
      "notHeld activities[C0].secondaryConstraint", "notHeld activities[C1].secondaryConstraint", "notHeld activities[C6].constraint",
      "notHeld activities[C7].constraint",
    ]);
    const back = readMspdi(w.text).schedule!;
    expect(back.activities.find((a) => a.id === "C0")!.secondaryConstraint).toBeUndefined();
    expect(back.activities.find((a) => a.id === "C2")!).toMatchObject({ constraint: { type: "finishOnOrAfter", date: "2027-03-08" }, deadline: "2027-03-26" });
    expect(back.activities.find((a) => a.id === "C6")!.constraint).toEqual({ type: "startOn", date: "2027-03-08" });
    expect(back.activities.find((a) => a.id === "C8")!.constraint).toEqual({ type: "asLateAsPossible" });
  });

  it("writes runs of exception days as one period, worked days with working times", () => {
    const s = small();
    s.calendars[0]!.exceptions = [
      { date: "2027-12-24", working: false, name: "Winter break" }, { date: "2027-12-27", working: false, name: "Winter break" },
      { date: "2027-12-25", working: false, name: "Winter break" }, { date: "2027-12-26", working: false, name: "Winter break" },
      { date: "2027-12-28", working: false }, { date: "2027-12-18", working: true, name: "Make-up day" },
    ];
    const w = writeMspdi(s);
    const cal = itemsOf(rootOf(parseXml(w.text).doc), "Calendars", "Calendar").find((c) => valueOf(c, "Name") === "Weekdays")!;
    const exc = itemsOf(cal, "Exceptions", "Exception");
    expect(exc.map((x) => [valueOf(x.children.find((c) => c.kind === "element" && c.name === "TimePeriod") as never, "FromDate"), valueOf(x, "Occurrences"), valueOf(x, "Name"), valueOf(x, "DayWorking")])).toEqual([
      ["2027-12-18T00:00:00", "1", "Make-up day", "1"], ["2027-12-24T00:00:00", "4", "Winter break", "0"], ["2027-12-28T00:00:00", "1", undefined, "0"],
    ]);
    expect(w.text).toContain("<ToDate>2027-12-27T23:59:00</ToDate>");
    const back = readMspdi(w.text).schedule!;
    expect(back.calendars.find((c) => c.name === "Weekdays")!.exceptions).toEqual([...s.calendars[0]!.exceptions].sort((a, b) => cmp(a.date, b.date)).map((e) => (e.name ? e : { date: e.date, working: e.working })));
  });

  it("writes resources, rates, assignments in cents and expenses on cost resources", () => {
    const s = small();
    s.calendars.push({ id: "TENS", name: "Ten-hour crew", scope: "resource", baseCalendarId: "WK", workweek: ["mon", "tue", "wed", "thu"], hoursPerDay: 10, exceptions: [] });
    s.resources = [
      { id: "R1", name: "Operator", type: "labor", calendarId: "TENS", unitsPerDay: 15, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 7550 }, { effectiveDate: "2027-07-01", centsPerUnit: 8000 }] },
      { id: "M1", name: "Gravel", type: "material", unitsPerDay: 8, rates: [] },
    ];
    s.assignments = [
      { id: "1", activityId: "A", resourceId: "R1", budgetedUnits: 45, actualUnits: 12.5, remainingUnits: 32.5, budgetedCost: 339750, actualCost: 94375, remainingCost: 245375 },
      { id: "2", activityId: "A", resourceId: "M1", budgetedUnits: 120, actualUnits: 0, remainingUnits: 120, budgetedCost: 0, actualCost: 0, remainingCost: 0 },
    ];
    s.expenses = [
      { id: "1", activityId: "B", name: "Permit", budgetedCost: 50000, actualCost: 0, remainingCost: 50000 },
      { id: "E2", activityId: "A", name: "Permit", budgetedCost: 12345, actualCost: 12345, remainingCost: 0 },
    ];
    const w = writeMspdi(s);
    expect(w.issues).toEqual([]);
    expect(w.keys.resources).toEqual({ M1: "1", R1: "2" });
    expect(w.keys.costResources).toEqual({ Permit: "3" });
    expect(w.keys.assignments).toEqual({ 1: "1", 2: "2" });
    expect(w.keys.expenses).toEqual({ 1: "3", E2: "4" });
    const root = rootOf(parseXml(w.text).doc)!;
    const op = itemsOf(root, "Resources", "Resource").find((r) => valueOf(r, "Code") === "R1")!;
    expect([valueOf(op, "MaxUnits"), valueOf(op, "StandardRate"), itemsOf(op, "Rates", "Rate").map((x) => `${valueOf(x, "RatesFrom")} ${valueOf(x, "RatesTo")} ${valueOf(x, "StandardRate")}`)])
      .toEqual(["1.5", "75.50", ["2027-01-01T00:00:00 2027-06-30T23:59:00 75.50", "2027-07-01T00:00:00 2049-12-31T23:59:00 80.00"]]);
    const a1 = itemsOf(root, "Assignments", "Assignment")[0]!;
    expect(["Work", "ActualWork", "RemainingWork", "Cost", "ActualCost", "RemainingCost"].map((n) => valueOf(a1, n)))
      .toEqual(["PT45H0M0S", "PT12H30M0S", "PT32H30M0S", "339750", "94375", "245375"]);
    const back = readMspdi(w.text).schedule!;
    const want = renameCalendars(s, w.keys.calendars);
    want.expenses[0]!.id = "3";
    want.expenses[1]!.id = "4";
    sameAs(back, want);
  });

  it("reports what the file cannot hold", () => {
    const s = small();
    s.project.mustFinishBy = "2027-06-30";
    s.project.progressMode = "progressOverride";
    s.project.lagCalendar = "predecessor";
    s.calendars[1]!.scope = "project";
    s.activities[0]!.type = "startMilestone";
    s.activities[0]!.originalDuration = 0;
    s.activities[1]!.durationType = "fixedDurationAndUnitsPerTime";
    s.activities[1]!.percentCompleteType = "physical";
    s.activities[1]!.percentComplete = 12.5;
    s.resources = [{ id: "EQ", name: "Loader", type: "nonlabor", unitsPerDay: 7, rates: [] }];
    s.costAccounts = [{ id: "1", code: "01", name: "General" }];
    s.codeTypes = Array.from({ length: 11 }, (_, k) => ({ id: `T${k}`, name: `Code ${k}`, scope: "global" as const, values: [] }));
    const w = writeMspdi(s);
    expect(w.issues.map((i) => `${i.code} ${i.where}`)).toEqual([
      "notHeld activities[A].type", "notHeld activities[B].durationType", "percentRounded activities[B].percentComplete",
      "notHeld calendars[RND].scope", "notHeld codeTypes[T9]", "notHeld costAccounts", "notHeld project.lagCalendar",
      "notHeld project.mustFinishBy", "notHeld project.progressMode", "notHeld resources[EQ].type",
    ]);
    expect(valueOf(task(w.text, w.keys.activities.B!), "PhysicalPercentComplete")).toBe("13");
    expect(Object.keys(w.keys.codeTypes).length).toBe(10);
  });

  it("leaves out a WBS element with no activity beneath it, so no summary task reads back as a task", () => {
    const s = small();
    s.wbs.push({ id: "MID", code: "S1.1", name: "Structure", parentId: "TOP", seq: 1 },
      { id: "EMPTY", code: "S1.1.1", name: "Cover sheets", parentId: "MID", seq: 1 }, { id: "HELD", code: "S1.2", name: "Site", parentId: "TOP", seq: 2 });
    s.activities[1]!.wbsId = "HELD";
    const w = writeMspdi(s);
    expect(w.issues.filter((i) => i.code === "emptyWbs").map((i) => i.where)).toEqual(["wbs[EMPTY]", "wbs[MID]"]);
    expect(tasks(w.text).map((t) => valueOf(t, "Name"))).toEqual(["Small job", "First", "Site", "Second"]);
    const back = readMspdi(w.text).schedule!;
    expect(back.wbs.map((n) => n.name).sort()).toEqual(["Site", "Small job"]);
    expect(back.activities.map((a) => a.id).sort()).toEqual(["A", "B"]);
  });

  it("finds a free text field for ids when Text1 is taken", () => {
    const text = paving.replace("  <Calendars>", "  <ExtendedAttributes>\n    <ExtendedAttribute>\n      <FieldID>188743731</FieldID>\n      <Alias>Crew</Alias>\n    </ExtendedAttribute>\n  </ExtendedAttributes>\n  <Calendars>");
    const r = readMspdi(text);
    const s = clone(r.schedule!);
    s.activities[0]!.id = "MILL";
    s.relationships[0]!.predId = "MILL";
    const w = writeMspdi(s, { base: r });
    expect(w.keys.idField).toBe("188743734");
    sameAs(readMspdi(w.text).schedule!, s);
  });
});

describe("calendar of listed workdays only", () => {
  // Found by the volume test (eval/volume in hesiod-checks-api): a calendar with no work week read back with the
  // project's minutes per day (here the 10-hour default calendar's), so its activities' durations shrank silently.
  it("keeps its hours per day and its activities' durations through a write and read", () => {
    const days = ["2027-03-02", "2027-03-04", "2027-03-09", "2027-03-11", "2027-03-16", "2027-03-18", "2027-03-23", "2027-03-25"];
    const s: Schedule = {
      project: { id: "P", name: "P", start: "2027-03-01", defaultCalendarId: "C4", lagCalendar: "successor", progressMode: "retainedLogic" },
      calendars: [
        { id: "C4", name: "Four tens", scope: "project", workweek: ["mon", "tue", "wed", "thu"], hoursPerDay: 10, exceptions: [] },
        { id: "CL", name: "Listed", scope: "project", workweek: [], hoursPerDay: 8, exceptions: days.map((date) => ({ date, working: true })) },
      ],
      wbs: [{ id: "W", code: "W", name: "W", seq: 1 }],
      activities: [{ id: "A1", name: "A1", wbsId: "W", calendarId: "CL", type: "task", durationType: "fixedDurationAndUnits",
        percentCompleteType: "duration", originalDuration: 5, percentComplete: 0 }],
      relationships: [], resources: [], assignments: [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
    };
    expect(validateSchedule(s)).toEqual([]);
    const back = readMspdi(writeMspdi(s).text).schedule!;
    const cl = back.calendars.find((c) => c.workweek.length === 0)!;
    expect([cl.hoursPerDay, back.activities[0]!.originalDuration, back.activities[0]!.calendarId]).toEqual([8, 5, cl.id]);
  });
});
