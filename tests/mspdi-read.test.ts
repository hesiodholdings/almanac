import { describe, expect, it } from "vitest";
import { validateSchedule } from "../src/engine/model";
import {
  currencyToCents, decimalToWhole, durationHours, formatXml, mspdiDay, mspdiFinishDay, parseXml, readMspdi, rootOf,
  statusDay, textOf, valueOf, workingHours, child,
} from "../src/formats/mspdi";
import lift from "./fixtures/mspdi/lift-station.xml?raw";
import paving from "./fixtures/mspdi/night-paving.xml?raw";

const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);
const L = readMspdi(lift);
const S = L.schedule!;
const act = (id: string) => S.activities.find((a) => a.id === id)!;

// A minimal file around some tasks, for the cases the fixtures do not hold.
const wrap = (tasks: string, extra = "") => `<?xml version="1.0"?>
<Project xmlns="http://schemas.microsoft.com/project">
  <Name>T</Name>
  <StartDate>2027-03-01T08:00:00</StartDate>
  <CalendarUID>1</CalendarUID>
  ${extra}
  <Calendars><Calendar><UID>1</UID><Name>Std</Name><IsBaseCalendar>1</IsBaseCalendar><WeekDays>
    ${[2, 3, 4, 5, 6].map((d) => `<WeekDay><DayType>${d}</DayType><DayWorking>1</DayWorking><WorkingTimes><WorkingTime><FromTime>08:00:00</FromTime><ToTime>16:00:00</ToTime></WorkingTime></WorkingTimes></WeekDay>`).join("")}
  </WeekDays></Calendar></Calendars>
  <Tasks>${tasks}</Tasks>
</Project>`;

describe("Project XML tree", () => {
  it("formats a parsed file back to the same text", () => {
    expect(formatXml(parseXml(lift).doc)).toBe(lift);
    expect(formatXml(parseXml(paving).doc)).toBe(paving);
    const odd = `﻿<?xml version="1.0"?>\r\n<!DOCTYPE x>\n<a b='1 > 0' c="&quot;">x &amp; y<![CDATA[<raw>]]><e/><f  /><!-- c --><?pi z?></a >\n`;
    expect(parseXml(odd).issues).toEqual([]);
    expect(formatXml(parseXml(odd).doc)).toBe(odd);
  });

  it("decodes references and CDATA in text", () => {
    const root = rootOf(parseXml("<a><b>x &amp; &lt;y&gt; &#65;&#x42; &bogus;</b><c><![CDATA[1 < 2]]></c><d/></a>").doc)!;
    expect(valueOf(root, "b")).toBe("x & <y> AB &bogus;");
    expect(valueOf(root, "c")).toBe("1 < 2");
    expect(valueOf(root, "d")).toBe("");
    expect(valueOf(root, "missing")).toBeUndefined();
    expect(textOf(child(root, "b"))).toBe("x & <y> AB &bogus;");
  });

  it("keeps broken markup as text and reports it", () => {
    const r = parseXml("<a><b>1</a></c><d");
    expect(r.issues.map((i) => i.code)).toEqual(["unclosedElement", "strayEndTag", "unclosed"]);
    expect(formatXml(r.doc)).toBe("<a><b>1</a></c><d");
  });
});

describe("Project XML values", () => {
  it("reads durations, days and money", () => {
    expect(durationHours("PT16H0M0S")).toBe(16);
    expect(durationHours("PT7H30M0S")).toBe(7.5);
    expect(durationHours("PT0H0M36S")).toBe(0.01);
    expect(durationHours("P1DT2H")).toBe(26);
    expect(durationHours("-PT8H0M0S")).toBe(-8);
    expect(durationHours("PT")).toBeUndefined();
    expect(durationHours("8h")).toBeUndefined();
    expect(mspdiDay("2027-03-01T08:00:00")).toBe("2027-03-01");
    expect(mspdiDay("2027-02-30T08:00:00")).toBeUndefined();
    expect(mspdiFinishDay("2027-03-01T17:00:00")).toBe("2027-03-01");
    expect(mspdiFinishDay("2027-03-01T00:00:00")).toBe("2027-02-28");
    expect(statusDay("2027-05-14T17:00:00")).toBe("2027-05-15");
    expect(statusDay("2027-05-17T00:00:00")).toBe("2027-05-17");
    expect(statusDay("2027-05-17")).toBe("2027-05-17");
    expect(currencyToCents("192.5")).toBe(19250);
    expect(currencyToCents("0.125")).toBe(13);
    expect(currencyToCents("-3.334")).toBe(-333);
    expect(currencyToCents("x")).toBeUndefined();
    expect(decimalToWhole("1480000")).toBe(1480000);
    expect(decimalToWhole("12.5")).toBe(13);
    expect(decimalToWhole("-12.5")).toBe(-13);
    expect(decimalToWhole("1.5E3")).toBe(1500);
  });

  it("counts working time, a span to midnight running to the end of the day", () => {
    const wt = (spans: [string, string][]) => rootOf(parseXml(`<WorkingTimes>${spans.map(([f, t]) => `<WorkingTime><FromTime>${f}</FromTime><ToTime>${t}</ToTime></WorkingTime>`).join("")}</WorkingTimes>`).doc);
    expect(workingHours(wt([["08:00:00", "12:00:00"], ["13:00:00", "17:00:00"]]))).toBe(8);
    expect(workingHours(wt([["07:00:00", "12:00:00"], ["12:30:00", "17:30:00"]]))).toBe(10);
    expect(workingHours(wt([["00:00:00", "00:00:00"]]))).toBe(24);
    expect(workingHours(wt([["20:00:00", "00:00:00"]]))).toBe(4);
    expect(workingHours(wt([]))).toBeUndefined();
  });
});

describe("readMspdi on the lift station", () => {
  it("reads a schedule that validates clean", () => {
    expect(validateSchedule(S)).toEqual([]);
    expect(validateSchedule(readMspdi(paving).schedule!)).toEqual([]);
  });

  it("reads the project: name as id, title, start, calendar and the data date after the status date", () => {
    expect(S.project).toEqual({
      id: "LS4", name: "Lift station 4 rebuild", start: "2027-05-03", defaultCalendarId: "1", lagCalendar: "successor",
      progressMode: "retainedLogic", dataDate: "2027-05-15",
    });
  });

  it("reads calendars from both exception forms, with hours from the working times and base weekdays inherited", () => {
    expect(S.calendars).toEqual([
      {
        id: "1", name: "Standard", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8,
        exceptions: [
          { date: "2027-05-31", working: false, name: "Spring holiday" },
          { date: "2027-07-05", working: false, name: "Summer break" },
          { date: "2027-07-06", working: false, name: "Summer break" },
        ],
      },
      { id: "2", name: "Four tens", scope: "global", workweek: ["mon", "tue", "wed", "thu"], hoursPerDay: 10, exceptions: [] },
      {
        id: "3", name: "Crane crew", scope: "resource", workweek: ["mon", "tue", "wed", "thu", "fri", "sat"], hoursPerDay: 8,
        exceptions: [{ date: "2027-06-11", working: false, name: "Crane inspection" }], baseCalendarId: "1",
      },
    ]);
  });

  it("reads summary tasks as the WBS tree, codes less the parent's", () => {
    expect(S.wbs).toEqual([
      { id: "1", code: "SW", name: "Site work", seq: 1 },
      { id: "4", code: "ST", name: "Structure", seq: 1, parentId: "1" },
      { id: "8", code: "EQ", name: "Equipment", seq: 2 },
    ]);
    expect(S.activities.map((a) => `${a.id}:${a.wbsId}`)).toEqual([
      "LS100:1", "LS110:1", "LS120:4", "LS130:4", "LS140:4", "LS200:8", "LS210:8",
    ]);
  });

  it("takes activity IDs from the text field named Activity ID and keeps the UIDs as keys", () => {
    expect(L.keys.idField).toBe("188743731");
    expect(L.keys.activities).toEqual({ LS100: "2", LS110: "3", LS120: "5", LS130: "6", LS140: "7", LS200: "9", LS210: "10" });
    expect(L.keys.wbs).toEqual({ 1: "1", 4: "4", 8: "8" });
  });

  it("reads durations on each task's calendar, task types and progress", () => {
    expect(act("LS100")).toMatchObject({ originalDuration: 2, remainingDuration: 0, actualStart: "2027-05-03", actualFinish: "2027-05-04", percentComplete: 100 });
    expect(act("LS110")).toMatchObject({ originalDuration: 10, remainingDuration: 5, actualStart: "2027-05-05", percentComplete: 50, durationType: "fixedDurationAndUnits" });
    expect(act("LS130")).toMatchObject({ originalDuration: 8, calendarId: "2" });
    expect(act("LS140").durationType).toBe("fixedUnits");
    expect(act("LS200").durationType).toBe("fixedUnitsPerTime");
    expect(act("LS120")).toMatchObject({ percentCompleteType: "physical", percentComplete: 0 });
    expect(act("LS210")).toMatchObject({ type: "finishMilestone", originalDuration: 0, durationType: "fixedUnitsPerTime" });
  });

  it("reads constraints, and a deadline as a deadline of its own that sets no constraint", () => {
    expect(act("LS120").constraint).toEqual({ type: "startOnOrAfter", date: "2027-05-12" });
    expect(act("LS130").constraint).toBeUndefined();
    expect(act("LS130").deadline).toBe("2027-06-30");
    expect(act("LS200").constraint).toEqual({ type: "startOnOrBefore", date: "2027-06-21" });
    expect(act("LS200").secondaryConstraint).toBeUndefined();
    expect(act("LS200").deadline).toBe("2027-06-25");
    expect(act("LS100").constraint).toBeUndefined();
    expect(act("LS100").deadline).toBeUndefined();
  });

  it("reads links of all four types with lags on the successor's calendar, and leaves outside links in the file", () => {
    expect(S.relationships).toEqual([
      { predId: "LS100", succId: "LS110", type: "FS", lag: 0 },
      { predId: "LS110", succId: "LS120", type: "FF", lag: 2 },
      { predId: "LS110", succId: "LS120", type: "SS", lag: 1 },
      { predId: "LS110", succId: "LS200", type: "SF", lag: 0 },
      { predId: "LS120", succId: "LS130", type: "FS", lag: -1 },
      { predId: "LS130", succId: "LS140", type: "FS", lag: 0 },
      { predId: "LS140", succId: "LS200", type: "FS", lag: 0 },
      { predId: "LS200", succId: "LS210", type: "FS", lag: 0 },
    ]);
  });

  it("reads resources by code with units a day and table A rates, cost resources as expenses", () => {
    expect(S.resources).toEqual([
      { id: "CRN", name: "Crane and rigger", type: "labor", unitsPerDay: 16, rates: [{ effectiveDate: "1984-01-01", centsPerUnit: 24000 }], calendarId: "3" },
      {
        id: "EXC", name: "Excavator crew", type: "labor", unitsPerDay: 8,
        rates: [{ effectiveDate: "1984-01-01", centsPerUnit: 18500 }, { effectiveDate: "2027-07-01", centsPerUnit: 19250 }],
      },
      { id: "PMP", name: "Submersible pump", type: "material", unitsPerDay: 8, rates: [{ effectiveDate: "2027-05-03", centsPerUnit: 1850000 }] },
    ]);
    expect(L.keys.resources).toEqual({ EXC: "1", CRN: "2", PMP: "3" });
    expect(L.keys.costResources).toEqual({ Freight: "4" });
    expect(S.assignments).toEqual([
      { id: "1", activityId: "LS110", resourceId: "EXC", budgetedUnits: 80, actualUnits: 40, remainingUnits: 40, budgetedCost: 1480000, actualCost: 740000, remainingCost: 740000 },
      { id: "2", activityId: "LS200", resourceId: "CRN", budgetedUnits: 64, actualUnits: 0, remainingUnits: 64, budgetedCost: 1536000, actualCost: 0, remainingCost: 1536000 },
      { id: "3", activityId: "LS200", resourceId: "PMP", budgetedUnits: 2, actualUnits: 0, remainingUnits: 2, budgetedCost: 3700000, actualCost: 0, remainingCost: 3700000 },
    ]);
    expect(S.expenses).toEqual([{ id: "4", activityId: "LS200", name: "Freight", budgetedCost: 250000, actualCost: 0, remainingCost: 250000 }]);
    expect(S.costAccounts).toEqual([]);
  });

  it("reads task outline codes as activity codes, values in a tree", () => {
    expect(S.codeTypes).toEqual([{
      id: "1", name: "Area", scope: "global",
      values: [{ id: "1", code: "WW", name: "Wet well" }, { id: "2", code: "WW-B", name: "Wet well base", parentId: "1" }, { id: "3", code: "EQ", name: "Equipment" }],
    }]);
    expect(L.keys.codeTypes).toEqual({ 1: "188744096" });
    expect(S.codeAssignments).toEqual([
      { activityId: "LS110", codeTypeId: "1", valueId: "1" },
      { activityId: "LS120", codeTypeId: "1", valueId: "2" },
      { activityId: "LS200", codeTypeId: "1", valueId: "3" },
    ]);
  });

  it("lists what it does not read and reports what it leaves in the file", () => {
    expect(L.unread).toEqual({
      Assignment: ["Units"],
      Project: ["CreationDate", "CurrencyCode", "DaysPerMonth", "DefaultStartTime", "FinishDate", "MinutesPerWeek", "SaveVersion", "ScheduleFromStart"],
      Resource: ["ID", "Initials", "MaterialLabel", "StandardRateFormat"],
      Task: ["ActualDuration", "ID"],
    });
    expect(L.issues.map((i) => `${i.code} ${i.where}`)).toEqual([
      "unreadAssignment Assignment[6]",
      "recurringException Calendar[1].Exceptions[Year end]",
      "externalLink Task[10].PredecessorLink[77]",
      "externalLink Task[10].PredecessorLink[8]",
      "summaryLink Task[8]",
    ]);
  });
});

describe("readMspdi on other files", () => {
  it("reads UIDs as ids and puts top-level tasks under a node for the project", () => {
    const r = readMspdi(paving);
    const s = r.schedule!;
    expect(r.issues).toEqual([]);
    expect(s.project).toEqual({ id: "Night paving", name: "Night paving", start: "2027-08-02", defaultCalendarId: "5", lagCalendar: "successor", progressMode: "retainedLogic" });
    expect(s.calendars[0]).toMatchObject({ id: "5", hoursPerDay: 24, workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] });
    expect(s.wbs).toEqual([{ id: "0", code: "Night paving", name: "Night paving", seq: 0 }]);
    expect(r.keys.projectNode).toBe("0");
    expect(s.activities.map((a) => [a.id, a.wbsId, a.originalDuration, a.durationType])).toEqual([
      ["1", "0", 2, "fixedUnitsPerTime"], ["2", "0", 3, "fixedUnitsPerTime"], ["3", "0", 1, "fixedUnitsPerTime"],
    ]);
    expect(s.activities[2]!.constraint).toEqual({ type: "asLateAsPossible" });
    expect(s.relationships).toEqual([{ predId: "1", succId: "2", type: "SS", lag: 1 }, { predId: "2", succId: "3", type: "FS", lag: 0 }]);
  });

  it("uses the project summary task for the project node when there is one", () => {
    const r = readMspdi(wrap(`<Task><UID>0</UID><ID>0</ID><Name>Whole job</Name><OutlineLevel>0</OutlineLevel><Summary>1</Summary></Task>
      <Task><UID>1</UID><ID>1</ID><Name>Only</Name><OutlineLevel>1</OutlineLevel><Duration>PT8H0M0S</Duration></Task>`));
    expect(r.schedule!.wbs).toEqual([{ id: "0", code: "T", name: "Whole job", seq: 0 }]);
    expect(r.keys.wbs).toEqual({ 0: "0" });
  });

  it("rounds part days, skips what it cannot read, and reports each", () => {
    const r = readMspdi(wrap(`
      <Task><UID>1</UID><Name>A</Name><Type>9</Type><Duration>PT20H0M0S</Duration><DurationFormat>8</DurationFormat><ConstraintType>4</ConstraintType></Task>
      <Task><UID>2</UID><Name>B</Name><Duration>soon</Duration><ActualFinish>2027-03-02T16:00:00</ActualFinish>
        <PredecessorLink><PredecessorUID>1</PredecessorUID><Type>1</Type><LinkLag>4800</LinkLag><LagFormat>19</LagFormat></PredecessorLink>
        <PredecessorLink><PredecessorUID>1</PredecessorUID><Type>3</Type><LinkLag>14400</LinkLag><LagFormat>8</LagFormat></PredecessorLink>
        <PredecessorLink><PredecessorUID>1</PredecessorUID><Type>7</Type></PredecessorLink>
        <CalendarUID>9</CalendarUID></Task>
      <Task><UID>3</UID><Name>B again</Name><ExternalTask>1</ExternalTask></Task>
      <Task><UID>4</UID><Name>Blank</Name><IsNull>1</IsNull></Task>`));
    const s = r.schedule!;
    expect(s.activities.map((a) => [a.id, a.originalDuration, a.durationType])).toEqual([["1", 3, "fixedDurationAndUnits"], ["2", 0, "fixedUnitsPerTime"]]);
    expect(s.activities[1]).toMatchObject({ actualStart: "2027-03-02", actualFinish: "2027-03-02", percentComplete: 100 });
    expect(s.relationships).toEqual([{ predId: "1", succId: "2", type: "FS", lag: 0 }, { predId: "1", succId: "2", type: "SS", lag: 1 }]);
    expect(codes(r).sort()).toEqual([
      "badConstraint", "badDuration", "elapsedDuration", "elapsedLag", "externalTask", "finishWithoutStart", "partDay",
      "percentLag", "unknownCode", "unknownCode", "unknownRef",
    ]);
  });

  it("reads exceptions over a range and a working day, and reports recurring ones and work weeks", () => {
    const cal = `<Calendars><Calendar><UID>1</UID><Name>Std</Name><IsBaseCalendar>1</IsBaseCalendar><WeekDays>
      <WeekDay><DayType>2</DayType><DayWorking>1</DayWorking></WeekDay></WeekDays>
      <Exceptions>
        <Exception><TimePeriod><FromDate>2027-03-01T00:00:00</FromDate><ToDate>2027-03-03T00:00:00</ToDate></TimePeriod><Type>1</Type><DayWorking>0</DayWorking></Exception>
        <Exception><TimePeriod><FromDate>2027-03-06T00:00:00</FromDate><ToDate>2027-03-06T23:59:00</ToDate></TimePeriod><Name>Make-up day</Name><DayWorking>1</DayWorking></Exception>
        <Exception><TimePeriod><FromDate>2027-03-08T00:00:00</FromDate><ToDate>2027-03-20T23:59:00</ToDate></TimePeriod><Type>1</Type><Period>2</Period><DayWorking>0</DayWorking></Exception>
      </Exceptions><WorkWeeks><WorkWeek/></WorkWeeks></Calendar></Calendars>`;
    const r = readMspdi(`<Project><Name>X</Name><StartDate>2027-03-01T08:00:00</StartDate><MinutesPerDay>600</MinutesPerDay><CalendarUID>1</CalendarUID>${cal}</Project>`);
    expect(r.schedule!.calendars[0]).toEqual({
      id: "1", name: "Std", scope: "global", workweek: ["mon"], hoursPerDay: 10,
      exceptions: [{ date: "2027-03-01", working: false }, { date: "2027-03-02", working: false }, { date: "2027-03-06", working: true, name: "Make-up day" }],
    });
    expect(codes(r)).toEqual(["recurringException", "workWeeksNotRead"]);
  });

  it("reads a file with no project as no schedule, and a file with no calendars with defaults", () => {
    expect(readMspdi("<Other/>").schedule).toBeUndefined();
    expect(codes(readMspdi("<Other/>"))).toEqual(["noProject"]);
    const r = readMspdi("<Project><Tasks><Task><UID>1</UID><Name>A</Name></Task><Task><UID>2</UID><Name>A2</Name></Task></Tasks></Project>");
    expect(r.schedule!.project.id).toBe("1");
    expect(codes(r).sort()).toEqual(["badDate", "noProjectName", "unknownRef"]);
  });

  it("skips a second task with the same activity ID", () => {
    const ext = `<ExtendedAttributes><ExtendedAttribute><FieldID>188743734</FieldID><Alias>Activity ID</Alias></ExtendedAttribute></ExtendedAttributes>`;
    const ea = (v: string) => `<ExtendedAttribute><FieldID>188743734</FieldID><Value>${v}</Value></ExtendedAttribute>`;
    const r = readMspdi(wrap(`<Task><UID>1</UID><Name>A</Name>${ea("X1")}</Task><Task><UID>2</UID><Name>B</Name>${ea("X1")}</Task><Task><UID>3</UID><Name>C</Name></Task>`, ext));
    expect(r.schedule!.activities.map((a) => a.id)).toEqual(["3", "X1"]);
    expect(r.keys.idField).toBe("188743734");
    expect(codes(r)).toEqual(["duplicateId"]);
  });
});
