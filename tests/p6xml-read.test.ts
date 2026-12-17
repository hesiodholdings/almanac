import { describe, expect, it } from "vitest";
import { type Activity, validateSchedule } from "../src/engine/model";
import { parseXml, rootOf } from "../src/formats/mspdi";
import { constraintOf, exceptionWorks, p6Day, p6FinishDay, percentOf, readP6Xml, workSpan } from "../src/formats/p6xml";
import culvert from "./fixtures/p6xml/culvert.xml?raw";
import yard from "./fixtures/p6xml/yard-drainage.xml?raw";

const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);
const el = (xml: string) => rootOf(parseXml(xml).doc)!;
const act = (over: Partial<Activity>): Activity => ({
  id: "A", name: "A", wbsId: "W", calendarId: "C", type: "task", durationType: "fixedDurationAndUnits",
  percentCompleteType: "duration", originalDuration: 10, percentComplete: 0, ...over,
});

describe("P6 XML values", () => {
  it("counts a work time to one minute after its finish, and reads holidays in each written form", () => {
    expect(workSpan(el("<WorkTime><Start>08:00:00</Start><Finish>11:59:00</Finish></WorkTime>"))).toEqual([480, 720]);
    expect(workSpan(el("<WorkTime><Start>18:00:00</Start><Finish>23:59:00</Finish></WorkTime>"))).toEqual([1080, 1440]);
    expect(workSpan(el('<WorkTime xsi:nil="true"/>'))).toBeUndefined();
    expect(exceptionWorks(el("<HolidayOrException><Date>2027-05-31T00:00:00</Date></HolidayOrException>"))).toBe(false);
    expect(exceptionWorks(el('<HolidayOrException><Date>2027-05-31T00:00:00</Date><WorkTime xsi:nil="true"/></HolidayOrException>'))).toBe(false);
    expect(exceptionWorks(el("<HolidayOrException><Date>x</Date><WorkTime><Start>00:00:00</Start><Finish>23:59:00</Finish></WorkTime></HolidayOrException>"))).toBe(false);
    expect(exceptionWorks(el("<HolidayOrException><Date>x</Date><WorkTime><Start>08:00:00</Start><Finish>11:59:00</Finish></WorkTime></HolidayOrException>"))).toBe(true);
  });

  it("reads days, finish days at midnight as the day before, and constraint names", () => {
    expect(p6Day("2027-06-14T08:00:00")).toBe("2027-06-14");
    expect(p6FinishDay("2027-07-17T00:00:00")).toBe("2027-07-16");
    expect(p6FinishDay("2027-07-16T17:00:00")).toBe("2027-07-16");
    expect(p6Day("not a date")).toBeUndefined();
    expect(constraintOf("Start On or After", "2027-06-21T07:00:00")).toEqual({ type: "startOnOrAfter", date: "2027-06-21" });
    expect(constraintOf("Mandatory Finish", "2027-07-17T00:00:00")).toEqual({ type: "mandatoryFinish", date: "2027-07-16" });
    expect(constraintOf("As Late As Possible", undefined)).toEqual({ type: "asLateAsPossible" });
    expect(constraintOf("", undefined)).toBeUndefined();
    expect(constraintOf("Start On", undefined)).toBeNull();
    expect(constraintOf("Sometime", "2027-01-01T00:00:00")).toBeNull();
  });

  it("counts percent complete in each measure, as the XER reader does", () => {
    const started = { actualStart: "2027-06-01" };
    expect(percentOf(act({ ...started, remainingDuration: 4 }), 0.9, 0.9, 1, 1)).toBe(60);
    expect(percentOf(act({ ...started, percentCompleteType: "physical" }), 0.255, undefined, 0, 0)).toBe(25.5);
    expect(percentOf(act({ ...started, percentCompleteType: "units" }), undefined, 0.5, 0, 0)).toBe(50);
    expect(percentOf(act({ ...started, percentCompleteType: "units" }), undefined, undefined, 3, 9)).toBe(25);
    expect(percentOf(act({ percentCompleteType: "units" }), undefined, 0.5, 0, 0)).toBe(0);
    expect(percentOf(act({ ...started, actualFinish: "2027-06-09" }), 0.2, 0.2, 0, 0)).toBe(100);
  });
});

describe("readP6Xml on the culvert replacement", () => {
  const r = readP6Xml(culvert);
  const s = r.schedule!;
  const a = (id: string) => s.activities.find((x) => x.id === id)!;

  it("reads a schedule that validates clean", () => {
    expect(validateSchedule(s)).toEqual([]);
    expect(s.activities).toHaveLength(11);
  });

  it("reads the project, with the schedule options' lag calendar over the project's", () => {
    expect(s.project).toEqual({
      id: "CR-07", name: "Sample culvert replacement", start: "2027-05-03", dataDate: "2027-06-14", mustFinishBy: "2027-09-30",
      defaultCalendarId: "1", lagCalendar: "successor", progressMode: "retainedLogic",
    });
    expect(r.keys.project).toBe("500");
  });

  it("reads global, resource and project calendars, hours from HoursPerDay or the work week", () => {
    expect(s.calendars.map((c) => [c.id, c.scope, c.workweek.join(" "), c.hoursPerDay, c.baseCalendarId ?? "-"])).toEqual([
      ["1", "global", "mon tue wed thu fri", 8, "-"],
      ["2", "global", "mon tue wed thu fri sat", 10, "1"],
      ["3", "resource", "mon tue wed thu fri", 8, "-"],
      ["4", "project", "mon tue wed thu fri", 6, "-"],
    ]);
    expect(s.calendars[0]!.exceptions).toEqual([
      { date: "2027-05-31", working: false }, { date: "2027-06-12", working: true }, { date: "2027-07-05", working: false },
    ]);
  });

  it("makes the project the root WBS node, keyed by its WBSObjectId and coded with the project ID", () => {
    expect(s.wbs).toEqual([
      { id: "600", code: "CR-07", name: "Sample culvert replacement", seq: 0 },
      { id: "601", code: "PRE", name: "Preconstruction", seq: 10, parentId: "600" },
      { id: "602", code: "CON", name: "Construction", seq: 20, parentId: "600" },
      { id: "603", code: "STR", name: "Structure & backfill", seq: 10, parentId: "602" },
    ]);
    expect(r.keys.projectNode).toBe("600");
    expect(a("CR1090").wbsId).toBe("600");
  });

  it("keys activities by activity ID and keeps the ObjectIds as file keys", () => {
    expect(s.activities.map((x) => x.id)).toEqual(["CR1000", "CR1010", "CR1015", "CR1020", "CR1030", "CR1040", "CR1050", "CR1060", "CR1070", "CR1080", "CR1090"]);
    expect(r.keys.activities).toMatchObject({ CR1000: "701", CR1015: "706", CR1090: "711" });
  });

  it("reads types, duration types and durations in hours on each activity's calendar", () => {
    expect(s.activities.map((x) => `${x.id} ${x.type} ${x.durationType} ${x.originalDuration}/${x.remainingDuration ?? "-"}`)).toEqual([
      "CR1000 startMilestone fixedDurationAndUnits 0/0",
      "CR1010 task fixedDurationAndUnits 10/0",
      "CR1015 task fixedDurationAndUnits 3/1",
      "CR1020 task fixedDurationAndUnitsPerTime 3/1",
      "CR1030 resourceDependent fixedUnits 4/4",
      "CR1040 task fixedDurationAndUnits 5/5",
      "CR1050 task fixedDurationAndUnits 2/2",
      "CR1060 task fixedDurationAndUnits 6/6",
      "CR1070 finishMilestone fixedDurationAndUnits 0/0",
      "CR1080 task fixedDurationAndUnits 2/2",
      "CR1090 levelOfEffort fixedDurationAndUnits 0/-",
    ]);
  });

  it("reads progress: actual dates and percent complete in each activity's own measure", () => {
    expect(a("CR1010")).toMatchObject({ actualStart: "2027-05-03", actualFinish: "2027-05-14", percentComplete: 100 });
    expect(a("CR1015")).toMatchObject({ percentCompleteType: "units", actualStart: "2027-06-11", percentComplete: 50 });
    expect(a("CR1020")).toMatchObject({ percentCompleteType: "physical", actualStart: "2027-06-10", percentComplete: 60 });
    expect(a("CR1040")).toMatchObject({ percentCompleteType: "duration", percentComplete: 0 });
    expect(a("CR1040").actualStart).toBeUndefined();
  });

  it("reads primary and secondary constraints, a finish at midnight as the day before", () => {
    expect(a("CR1030").constraint).toEqual({ type: "startOnOrAfter", date: "2027-06-21" });
    expect(a("CR1030").secondaryConstraint).toEqual({ type: "finishOnOrBefore", date: "2027-06-30" });
    expect(a("CR1050").constraint).toEqual({ type: "mandatoryFinish", date: "2027-07-16" });
    expect(a("CR1080").constraint).toEqual({ type: "asLateAsPossible" });
  });

  it("reads links of all four types with lags on the successor's calendar, and leaves the outside link in the file", () => {
    expect(s.relationships.map((x) => `${x.predId}>${x.succId} ${x.type} ${x.lag}`)).toEqual([
      "CR1000>CR1010 FS 0", "CR1000>CR1090 SS 0", "CR1010>CR1015 FS 0", "CR1015>CR1020 SS 1", "CR1020>CR1030 FS 0",
      "CR1030>CR1040 FF 1", "CR1030>CR1040 SS 2", "CR1040>CR1050 FS -1", "CR1040>CR1060 FS 0", "CR1050>CR1080 SF 0",
      "CR1060>CR1070 FS 0", "CR1070>CR1080 FS 0", "CR1070>CR1090 FF 0",
    ]);
    expect(r.issues.find((i) => i.code === "externalLink")!.where).toBe("Relationship[820]");
  });

  it("reads resources by ID with units a day on their calendar and dated rates in cents", () => {
    expect(s.resources).toEqual([
      { id: "EXC", name: "Excavator crew", type: "labor", calendarId: "3", unitsPerDay: 8, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 18550 }, { effectiveDate: "2027-07-01", centsPerUnit: 19225 }] },
      { id: "LDR", name: "Wheel loader", type: "nonlabor", unitsPerDay: 8, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 9500, centsPerUnit2: 11000 }] },
      { id: "RCP", name: "Precast box section", type: "material", unitsPerDay: 16, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 6400 }] },
    ]);
    expect(r.keys.resources).toEqual({ EXC: "10", RCP: "11", LDR: "12" });
  });

  it("reads assignments with actuals from their regular and overtime parts, expenses, and cost accounts", () => {
    expect(s.assignments.map((x) => [x.id, x.activityId, x.resourceId, x.costAccountId, x.budgetedUnits, x.actualUnits, x.remainingUnits, x.budgetedCost, x.actualCost, x.remainingCost])).toEqual([
      ["901", "CR1030", "EXC", "21", 40, 0, 40, 742000, 0, 742000],
      ["902", "CR1020", "LDR", "21", 30, 18, 12, 285000, 199500, 114000],
      ["903", "CR1040", "RCP", "22", 120, 0, 120, 768000, 0, 768000],
    ]);
    expect(s.expenses).toEqual([
      { id: "951", activityId: "CR1040", name: "Precast delivery", costAccountId: "22", budgetedCost: 450000, actualCost: 0, remainingCost: 450000 },
      { id: "952", activityId: "CR1010", name: "Permit fees", costAccountId: "20", budgetedCost: 125050, actualCost: 125050, remainingCost: 0 },
    ]);
    expect(s.costAccounts).toEqual([
      { id: "20", code: "CA-10", name: "Direct field cost" },
      { id: "21", code: "CA-11", name: "Equipment", parentId: "20" },
      { id: "22", code: "CA-12", name: "Materials", parentId: "20" },
    ]);
  });

  it("reads global and project code types, values in a tree, and the codes on activities", () => {
    expect(s.codeTypes).toEqual([
      { id: "30", name: "Phase", scope: "global", values: [
        { id: "31", code: "PRE", name: "Preconstruction" }, { id: "32", code: "CON", name: "Construction" },
        { id: "33", code: "CON-A", name: "In the channel", parentId: "32" },
      ] },
      { id: "40", name: "Crew", scope: "project", values: [{ id: "41", code: "A", name: "Crew A" }] },
    ]);
    expect(s.codeAssignments).toEqual([
      { activityId: "CR1010", codeTypeId: "30", valueId: "31" },
      { activityId: "CR1030", codeTypeId: "30", valueId: "33" },
      { activityId: "CR1030", codeTypeId: "40", valueId: "41" },
    ]);
  });

  it("lists what it does not read and reports what it leaves in the file", () => {
    expect(r.unread).toEqual({
      Activity: ["ActualDuration", "GUID"], ActivityCode: ["SequenceNumber"], ActivityCodeType: ["IsSecureCode", "Length", "SequenceNumber"],
      ActivityExpense: ["Vendor"], Calendar: ["HoursPerWeek", "IsPersonal"], CostAccount: ["SequenceNumber"],
      Project: ["CreateDate", "GUID", "Status"], Resource: ["GUID", "UnitOfMeasureObjectId"],
      ResourceRate: ["MaxUnitsPerTime"], ScheduleOptions: ["MakeOpenEndedActivitiesCritical"], WBS: ["Status"],
    });
    expect(r.issues.map((i) => `${i.code} ${i.where}`)).toEqual([
      "unreadCodeAssignment Activity[705].Code[99]", "externalLink Relationship[820]", "unreadAssignment ResourceAssignment[904]",
    ]);
  });
});

describe("readP6Xml on other files", () => {
  it("reads the first project by default, with the project's ObjectId as its node when it names no WBS node", () => {
    const r = readP6Xml(yard);
    const s = r.schedule!;
    expect(validateSchedule(s)).toEqual([]);
    expect(s.project).toEqual({ id: "YD-01", name: "Yard drainage, north", start: "2027-08-02", defaultCalendarId: "7", lagCalendar: "successor", progressMode: "retainedLogic" });
    expect(s.wbs).toEqual([{ id: "31", code: "YD-01", name: "Yard drainage, north", seq: 0 }]);
    expect(s.activities.map((a) => [a.id, a.wbsId, a.calendarId, a.originalDuration])).toEqual([["N10", "31", "7", 4], ["N20", "31", "7", 3]]);
    // Days by number, a nil work time as a day off, hours from the longest day.
    expect(s.calendars).toEqual([{ id: "7", name: "Four 10s", scope: "global", workweek: ["mon", "tue", "wed", "thu"], hoursPerDay: 10, exceptions: [{ date: "2027-09-06", working: false }] }]);
    expect(codes(r)).toEqual(["baselineProjects", "otherProjects"]);
  });

  it("reads a named project, its options under the root, and leaves the link from the other project in the file", () => {
    for (const want of ["YD-02", "32"]) {
      const r = readP6Xml(yard, { project: want });
      const s = r.schedule!;
      expect(validateSchedule(s)).toEqual([]);
      expect(s.project).toMatchObject({ id: "YD-02", dataDate: "2027-08-16", lagCalendar: "twentyFourHour", progressMode: "progressOverride" });
      expect(s.relationships).toEqual([{ predId: "S10", succId: "S20", type: "FS", lag: 1 }]);
      expect(s.activities.find((a) => a.id === "S10")).toMatchObject({ remainingDuration: 2, percentComplete: 50, actualStart: "2027-08-09" });
      expect(r.keys).toMatchObject({ project: "32", projectNode: "3200", activities: { S10: "3201", S20: "3202" }, wbs: { 3201: "3201" } });
      expect(codes(r)).toEqual(["baselineProjects", "otherProjects", "externalLink"]);
    }
  });

  it("rounds part days, skips what it cannot read, and reports each", () => {
    const text = culvert
      .replace("<PlannedDuration>50</PlannedDuration>", "<PlannedDuration>45</PlannedDuration>")
      .replace("<Lag>20</Lag>", "<Lag>14</Lag>")
      .replace("<Type>Finish to Finish</Type>", "<Type>Finish to Somewhere</Type>")
      .replace("<DurationType>Fixed Units</DurationType>", "<DurationType>Fixed Effort</DurationType>")
      .replace("<PrimaryConstraintType>As Late As Possible</PrimaryConstraintType>", "<PrimaryConstraintType>Sometime</PrimaryConstraintType>")
      .replace("<CalendarObjectId>3</CalendarObjectId>\r\n    <DefaultUnitsPerTime>", "<CalendarObjectId>4</CalendarObjectId>\r\n    <DefaultUnitsPerTime>");
    const r = readP6Xml(text);
    const s = r.schedule!;
    expect(validateSchedule(s)).toEqual([]);
    expect(s.activities.find((a) => a.id === "CR1040")!.originalDuration).toBe(5);
    expect(s.relationships.find((x) => x.type === "SS" && x.succId === "CR1040")!.lag).toBe(1);
    expect(s.relationships.some((x) => x.type === "FF" && x.succId === "CR1040")).toBe(false);
    expect(s.activities.find((a) => a.id === "CR1030")!.durationType).toBe("fixedDurationAndUnits");
    expect(s.activities.find((a) => a.id === "CR1080")!.constraint).toBeUndefined();
    expect(s.resources.find((x) => x.id === "EXC")!.calendarId).toBeUndefined();
    expect(r.issues.map((i) => `${i.code} ${i.where}`)).toEqual([
      "unknownCode Activity[704].DurationType", "unreadCodeAssignment Activity[705].Code[99]", "partDay Activity[705].PlannedDuration",
      "badConstraint Activity[710].PrimaryConstraintType", "partDay Relationship[805].Lag", "unknownCode Relationship[806].Type",
      "externalLink Relationship[820]", "unreadAssignment ResourceAssignment[904]", "unknownRef Resource[10].CalendarObjectId",
    ]);
  });

  it("reads the modes and scopes it does not hold as their nearest, and reports records outside any project", () => {
    const text = yard
      .replace("<OutOfSequenceScheduleType>Progress Override</OutOfSequenceScheduleType>", "<OutOfSequenceScheduleType>Actual Dates</OutOfSequenceScheduleType>")
      .replace("    <BaselineProject>", "    <ActivityCodeType>\n        <Name>Area</Name>\n        <ObjectId>5</ObjectId>\n        <Scope>EPS</Scope>\n    </ActivityCodeType>\n    <Activity>\n        <Id>X1</Id>\n        <ObjectId>9</ObjectId>\n    </Activity>\n    <BaselineProject>");
    const r = readP6Xml(text, { project: "YD-02" });
    expect(r.schedule!.project.progressMode).toBe("actualDates");
    expect(r.schedule!.codeTypes).toEqual([{ id: "5", name: "Area", scope: "eps", values: [] }]);
    expect(codes(r)).toEqual(["outsideProject", "baselineProjects", "otherProjects", "externalLink"]);
  });

  it("reads a file with no root or no project as no schedule, and a calendar with no work week as Monday to Friday", () => {
    expect(codes(readP6Xml("<Project/>"))).toEqual(["noRoot"]);
    expect(readP6Xml("<APIBusinessObjects/>").schedule).toBeUndefined();
    expect(codes(readP6Xml(yard, { project: "YD-09" }))).toEqual(["noProject"]);
    const r = readP6Xml("<APIBusinessObjects><Calendar><Name>Bare</Name><ObjectId>1</ObjectId></Calendar><Project><Id>P</Id><ObjectId>2</ObjectId><PlannedStartDate>2027-01-04T08:00:00</PlannedStartDate></Project></APIBusinessObjects>");
    expect(r.schedule!.calendars).toEqual([{ id: "1", name: "Bare", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [] }]);
    expect(r.schedule!.project.defaultCalendarId).toBe("1");
    expect(codes(r)).toEqual(["noWorkWeek", "unknownRef"]);
    expect(validateSchedule(r.schedule!)).toEqual([]);
  });

  it("skips a second activity with the same activity ID", () => {
    const text = culvert.replace("<Id>CR1060</Id>", "<Id>CR1040</Id>");
    const r = readP6Xml(text);
    expect(r.schedule!.activities.some((a) => a.id === "CR1060")).toBe(false);
    expect(r.issues.find((i) => i.code === "duplicateId")!.where).toBe("Activity[708].Id");
  });
});
