import { describe, expect, it } from "vitest";
import { validateSchedule } from "../src/engine/model";
import {
  calendarWeek, decimalToCents, decodeXer, parseCalendarBlob, parseXer, readXer, serialToDate, tableRecords,
  xerDay, xerFinishDay,
} from "../src/formats/xer";
import pump from "./fixtures/xer/pump-station.xer?raw";
import two from "./fixtures/xer/two-projects.xer?raw";

// Builds XER text from rows of cells, LF line ends, with an end mark.
const xer = (...lines: string[][]) => [...lines.map((l) => l.join("\t")), "%E", ""].join("\n");
const WEEK8 = "(0||CalendarData()((0||DaysOfWeek()((0||2()((0||0(s|08:00|f|16:00)())))(0||3()((0||0(s|08:00|f|16:00)())))(0||4()((0||0(s|08:00|f|16:00)())))(0||5()((0||0(s|08:00|f|16:00)())))(0||6()((0||0(s|08:00|f|16:00)())))))(0||Exceptions()())))";
const WEEK10 = WEEK8.replace(/16:00/g, "18:00");
// A one-project file with two activities on two calendars; extra rows and fields are added by each test.
const small = (opts: { sched?: string[]; task?: string[][]; pred?: string[][]; cal?: string[][] } = {}) => xer(
  ["ERMHDR", "20.12"],
  ["%T", "PROJECT"], ["%F", "proj_id", "proj_short_name", "clndr_id", "plan_start_date"],
  ["%R", "1", "P1", "10", "2027-03-01 08:00"],
  ...(opts.sched ? [["%T", "SCHEDOPTIONS"], ["%F", "proj_id", "sched_retained_logic", "sched_progress_override", "sched_calendar_on_relationship_lag"], ["%R", "1", ...opts.sched]] : []),
  ["%T", "CALENDAR"], ["%F", "clndr_id", "clndr_name", "clndr_type", "day_hr_cnt", "clndr_data"],
  ...(opts.cal ?? [["%R", "10", "Eight", "CA_Base", "8", WEEK8], ["%R", "20", "Ten", "CA_Base", "10", WEEK10]]),
  ["%T", "PROJWBS"], ["%F", "wbs_id", "proj_id", "wbs_short_name", "wbs_name", "seq_num", "proj_node_flag"],
  ["%R", "5", "1", "P1", "Job", "0", "Y"],
  ["%T", "TASK"], ["%F", "task_id", "proj_id", "wbs_id", "clndr_id", "task_code", "task_name", "task_type", "duration_type", "complete_pct_type", "target_drtn_hr_cnt", "cstr_type", "cstr_date"],
  ...(opts.task ?? [["%R", "1", "1", "5", "10", "A", "First", "TT_Task", "DT_FixedDUR2", "CP_Drtn", "16"], ["%R", "2", "1", "5", "20", "B", "Second", "TT_Task", "DT_FixedDUR2", "CP_Drtn", "20"]]),
  ["%T", "TASKPRED"], ["%F", "task_pred_id", "task_id", "pred_task_id", "proj_id", "pred_proj_id", "pred_type", "lag_hr_cnt"],
  ...(opts.pred ?? [["%R", "1", "2", "1", "1", "1", "PR_FS", "40"]]),
);
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);

describe("XER line grammar", () => {
  const { file, issues } = parseXer(pump);

  it("reads the header, every table in file order, and the end mark", () => {
    expect(issues).toEqual([]);
    expect(file.header).toEqual(["20.12", "2027-03-22", "Project", "PLANNER", "planner", "dbxDatabaseNoName", "Project Management", "USD"]);
    expect(file.tables.map((t) => t.name)).toEqual([
      "CURRTYPE", "PROJECT", "SCHEDOPTIONS", "CALENDAR", "PROJWBS", "TASK", "TASKPRED", "MEMOTYPE", "RSRC", "RSRCRATE",
      "ACCOUNT", "TASKRSRC", "PROJCOST", "ACTVTYPE", "ACTVCODE", "TASKACTV", "UDFTYPE", "UDFVALUE",
    ]);
    expect(file.ended).toBe(true);
    expect(file.lineEnd).toBe("\r\n");
    expect(parseXer(two).file.lineEnd).toBe("\n");
  });

  it("keeps each row as written, short rows unpadded", () => {
    const task = file.tables.find((t) => t.name === "TASK")!;
    expect(task.fields).toHaveLength(26);
    expect(task.rows).toHaveLength(9);
    const loe = task.rows.find((r) => r[10] === "A1060")!;
    expect(loe).toHaveLength(18);
    expect(tableRecords(task).find((r) => r.task_code === "A1060")!.guid).toBe("");
  });

  it("strips a byte order mark from text", () => {
    expect(parseXer("﻿" + xer(["ERMHDR", "1"])).file.header).toEqual(["1"]);
  });

  it("reports lines it cannot place and never throws", () => {
    const r = parseXer(["%R\t1", "%T\tX", "%R\t1\t2", "%F\ta", "%R\t1\t2", "%F\tb", "junk", "", "%E", "after", ""].join("\n"));
    expect(codes(r)).toEqual(["noHeader", "rowOutsideTable", "rowTooLong", "rowTooLong", "fieldsTwice", "unknownLine", "afterEnd"]);
    expect(r.file.tables[0]).toEqual({ name: "X", fields: ["b"], rows: [["1", "2"], ["1", "2"]] });
    expect(codes(parseXer("ERMHDR\n%T\tX\n%F\ta\n"))).toEqual(["noEnd"]);
    expect(codes(parseXer("ERMHDR\n%T\n%F\ta\n%E\n"))).toEqual(["noTableName"]);
    expect(codes(parseXer("ERMHDR\n%F\ta\n%E\n"))).toEqual(["fieldsOutsideTable"]);
  });

  it("decodes Windows-1252 bytes by default and UTF-8 after a byte order mark", () => {
    const cp = new Uint8Array([0x45, 0x52, 0x4d, 0x48, 0x44, 0x52, 0x09, 0x96, 0xe9]);
    expect(decodeXer(cp)).toBe("ERMHDR\t–é");
    const utf = new Uint8Array([0xef, 0xbb, 0xbf, 0x45, 0x09, 0xc3, 0xa9]);
    expect(decodeXer(utf)).toBe("E\té");
  });
});

describe("XER calendar data", () => {
  it("parses nested nodes with attributes and skips padding", () => {
    const root = parseCalendarBlob("(0||CalendarData()( (0||Exceptions()((0||0(d|46458)()))) ))\x7f\x7f");
    expect(root).toEqual({
      name: "CalendarData", attrs: {},
      children: [{ name: "Exceptions", attrs: {}, children: [{ name: "0", attrs: { d: "46458" }, children: [] }] }],
    });
  });

  it("returns undefined for text that is not well formed", () => {
    for (const bad of ["", "(0||X()(", "(0||X()())extra", "(0X()())", "(0||X())", "((0||X()())"])
      expect(parseCalendarBlob(bad)).toBeUndefined();
  });

  it("counts exception days from 1899-12-30", () => {
    expect(serialToDate(0)).toBe("1899-12-30");
    expect(serialToDate(1)).toBe("1899-12-31");
    expect(serialToDate(46458)).toBe("2027-03-12");
    expect(serialToDate(46812)).toBe("2028-02-29");
  });

  it("reads the work week from Sunday-first day numbers, with shift hours and worked exceptions", () => {
    const cal = parseXer(pump).file.tables.find((t) => t.name === "CALENDAR")!;
    const week = calendarWeek(parseCalendarBlob(tableRecords(cal)[0]!.clndr_data!)!);
    expect(week).toEqual({
      workweek: ["mon", "tue", "wed", "thu", "fri"],
      shiftHours: [8, 8, 8, 8, 8],
      exceptions: [
        { date: "2027-03-12", working: false }, { date: "2027-04-06", working: false }, { date: "2027-04-10", working: true },
      ],
    });
  });

  it("leaves the work week undefined when the data names none, and runs a 00:00 finish to midnight", () => {
    expect(calendarWeek(parseCalendarBlob("(0||CalendarData()())")!)).toEqual({ exceptions: [], shiftHours: [] });
    const night = calendarWeek(parseCalendarBlob("(0||CalendarData()((0||DaysOfWeek()((0||1()((0||0(s|18:00|f|00:00)())))))))")!);
    expect(night).toEqual({ workweek: ["sun"], shiftHours: [6], exceptions: [] });
  });
});

describe("XER value conversions", () => {
  it("turns decimal text into cents, half away from zero, without float error", () => {
    expect(decimalToCents("185.5000")).toBe(18550);
    expect(decimalToCents("191.2550")).toBe(19126);
    expect(decimalToCents("165.0040")).toBe(16500);
    expect(decimalToCents("0.285")).toBe(29);
    expect(decimalToCents("1.005")).toBe(101);
    expect(decimalToCents("-1.005")).toBe(-101);
    expect(decimalToCents("-0.001")).toBe(0);
    expect(decimalToCents("12")).toBe(1200);
    expect(decimalToCents(".5")).toBe(50);
    expect(decimalToCents("")).toBeUndefined();
    expect(decimalToCents("1e3")).toBeUndefined();
    expect(decimalToCents("abc")).toBeUndefined();
  });

  it("keeps the day of a date and moves a 00:00 finish to the day before", () => {
    expect(xerDay("2027-03-15 07:00")).toBe("2027-03-15");
    expect(xerDay("2027-02-30 07:00")).toBeUndefined();
    expect(xerDay("")).toBeUndefined();
    expect(xerFinishDay("2027-03-05 16:00")).toBe("2027-03-05");
    expect(xerFinishDay("2027-07-01 00:00")).toBe("2027-06-30");
    expect(xerFinishDay("2028-01-01 00:00")).toBe("2027-12-31");
    expect(xerFinishDay("2028-03-01 00:00")).toBe("2028-02-29");
  });
});

describe("readXer on the pump station fixture", () => {
  const r = readXer(pump);
  const s = r.schedule!;
  const act = (id: string) => s.activities.find((a) => a.id === id);

  it("reads a schedule the model accepts", () => {
    expect(validateSchedule(s)).toEqual([]);
  });

  it("reads the project and its schedule options", () => {
    expect(s.project).toEqual({
      id: "PS-01", name: "Sample pump station", start: "2027-03-01", dataDate: "2027-03-22", mustFinishBy: "2027-06-30",
      defaultCalendarId: "10", lagCalendar: "successor", progressMode: "retainedLogic",
    });
    expect(r.keys.project).toBe("100");
  });

  it("reads global, resource and this project's calendars only", () => {
    expect(s.calendars).toEqual([
      { id: "10", name: "Five-day week", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8,
        exceptions: [{ date: "2027-03-12", working: false }, { date: "2027-04-06", working: false }, { date: "2027-04-10", working: true }] },
      { id: "11", name: "Seven-day cure", scope: "project", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], hoursPerDay: 10, exceptions: [] },
      { id: "12", name: "Crane hours", scope: "resource", baseCalendarId: "10", workweek: ["mon", "tue", "wed", "thu"], hoursPerDay: 10, exceptions: [] },
    ]);
  });

  it("reads the WBS with the project node as its root", () => {
    expect(s.wbs).toEqual([
      { id: "1000", code: "PS-01", name: "Sample pump station", seq: 0 },
      { id: "1001", code: "SITE", name: "Site work", parentId: "1000", seq: 10 },
      { id: "1002", code: "WW", name: "Wet well", parentId: "1000", seq: 20 },
      { id: "1003", code: "STR", name: "Structure", parentId: "1002", seq: 10 },
    ]);
  });

  it("reads activities sorted by activity ID, hours turned into workdays", () => {
    expect(s.activities.map((a) => a.id)).toEqual(["A1000", "A1010", "A1020", "A1030", "A1035", "A1040", "A1050", "A1060", "A1070"]);
    expect(act("A1000")).toEqual({
      id: "A1000", name: "Notice to proceed", wbsId: "1001", calendarId: "10", type: "startMilestone",
      durationType: "fixedDurationAndUnits", percentCompleteType: "duration", originalDuration: 0, remainingDuration: 0,
      actualStart: "2027-03-01", actualFinish: "2027-03-01", percentComplete: 100,
    });
    expect(act("A1010")).toMatchObject({ originalDuration: 5, remainingDuration: 0, actualStart: "2027-03-01", actualFinish: "2027-03-05", percentComplete: 100 });
    expect(act("A1020")).toEqual({
      id: "A1020", name: "Excavate wet well", wbsId: "1003", calendarId: "10", type: "task",
      durationType: "fixedDurationAndUnitsPerTime", percentCompleteType: "physical", originalDuration: 10, remainingDuration: 4,
      actualStart: "2027-03-15", percentComplete: 55,
    });
    expect(act("A1030")).toMatchObject({
      durationType: "fixedUnits", percentCompleteType: "units", originalDuration: 3, percentComplete: 0,
      constraint: { type: "startOnOrAfter", date: "2027-04-12" },
      secondaryConstraint: { type: "finishOnOrBefore", date: "2027-04-30" },
    });
    expect(act("A1040")).toMatchObject({ calendarId: "11", durationType: "fixedUnitsPerTime", originalDuration: 7, remainingDuration: 7 });
    expect(act("A1050")).toMatchObject({ type: "resourceDependent", originalDuration: 15 });
    expect(act("A1060")).toMatchObject({ type: "levelOfEffort", originalDuration: 20 });
    expect(act("A1060")!.constraint).toBeUndefined();
    expect(act("A1070")).toMatchObject({ type: "finishMilestone", constraint: { type: "finishOnOrBefore", date: "2027-06-30" } });
    expect(r.keys.activities).toMatchObject({ A1000: "2000", A1070: "2007" });
  });

  it("rounds a part day to the nearest whole day and reports it", () => {
    expect(act("A1035")).toMatchObject({ originalDuration: 2, remainingDuration: 2 });
    expect(r.issues.filter((i) => i.code === "partDay").map((i) => i.where)).toEqual([
      "TASK[2008].remain_drtn_hr_cnt", "TASK[2008].target_drtn_hr_cnt",
    ]);
  });

  it("reads relationships inside the project with lags on the successor's calendar", () => {
    expect(s.relationships).toEqual([
      { predId: "A1000", succId: "A1010", type: "FS", lag: 0 },
      { predId: "A1010", succId: "A1020", type: "FS", lag: 0 },
      { predId: "A1020", succId: "A1030", type: "SS", lag: 2 },
      { predId: "A1030", succId: "A1035", type: "FS", lag: 0 },
      { predId: "A1030", succId: "A1040", type: "FS", lag: 2 },
      { predId: "A1035", succId: "A1050", type: "FS", lag: 0 },
      { predId: "A1040", succId: "A1050", type: "FF", lag: -1 },
      { predId: "A1050", succId: "A1070", type: "FS", lag: 0 },
      { predId: "A1060", succId: "A1070", type: "SF", lag: 0 },
    ]);
    expect(r.issues.find((i) => i.code === "externalLink")!.where).toBe("TASKPRED[3009]");
  });

  it("reads resources keyed by resource ID with rates in cents", () => {
    expect(s.resources).toEqual([
      { id: "CONC", name: "Ready-mix concrete", type: "material", unitsPerDay: 8, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 16500 }] },
      { id: "CRANE", name: "Crawler crane", type: "nonlabor", calendarId: "12", unitsPerDay: 10,
        rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 18550, centsPerUnit2: 20000 }, { effectiveDate: "2027-07-01", centsPerUnit: 19126 }] },
      { id: "LAB", name: "Laborer crew", type: "labor", unitsPerDay: 16, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 6200 }] },
    ]);
    expect(r.keys.resources).toEqual({ CONC: "402", CRANE: "400", LAB: "401" });
  });

  it("reads assignments with regular and overtime actuals added, and leaves role-only ones in the file", () => {
    expect(s.assignments).toEqual([
      { id: "600", activityId: "A1050", resourceId: "CRANE", costAccountId: "702", budgetedUnits: 120, actualUnits: 0,
        remainingUnits: 120, budgetedCost: 2_226_000, actualCost: 0, remainingCost: 2_226_000, costLinked: true },
      { id: "601", activityId: "A1020", resourceId: "LAB", costAccountId: "701", budgetedUnits: 160, actualUnits: 88,
        remainingUnits: 72, budgetedCost: 992_000, actualCost: 570_400, remainingCost: 446_400, costLinked: true },
    ]);
    expect(r.issues.find((i) => i.code === "unreadAssignment")!.where).toBe("TASKRSRC[602]");
  });

  it("reads cost accounts and expenses", () => {
    expect(s.costAccounts).toEqual([
      { id: "700", code: "03", name: "Concrete" },
      { id: "701", code: "02", name: "Earthwork" },
      { id: "702", code: "03.EQ", name: "Concrete equipment", parentId: "700" },
    ]);
    expect(s.expenses).toEqual([
      { id: "800", activityId: "A1030", name: "Pump rental", costAccountId: "700", budgetedCost: 125_000, actualCost: 0, remainingCost: 125_000, accrual: "uniform" },
    ]);
  });

  it("reads global, EPS and this project's activity codes and their assignments", () => {
    expect(s.codeTypes).toEqual([
      { id: "900", name: "Phase", scope: "global", values: [{ id: "950", code: "CON", name: "Construction" }, { id: "951", code: "STU", name: "Start-up" }] },
      { id: "901", name: "Area", scope: "project", values: [{ id: "952", code: "WW", name: "Wet well" }, { id: "953", code: "WW-N", name: "North wall", parentId: "952" }] },
      { id: "903", name: "Region", scope: "eps", values: [] },
    ]);
    expect(s.codeAssignments).toEqual([
      { activityId: "A1020", codeTypeId: "900", valueId: "950" },
      { activityId: "A1050", codeTypeId: "901", valueId: "953" },
      { activityId: "A1070", codeTypeId: "900", valueId: "951" },
    ]);
  });

  it("lists the tables and fields it does not read and keeps them all in the file", () => {
    expect(r.unread.tables).toEqual(["CURRTYPE", "MEMOTYPE", "UDFTYPE", "UDFVALUE"]);
    expect(r.unread.fields.TASK).toEqual(["early_start_date", "est_wt", "guid", "rsrc_id", "status_code", "total_float_hr_cnt"]);
    expect(r.unread.fields.PROJECT).toEqual(["fy_start_month_num", "guid"]);
    expect(r.unread.fields.RSRCRATE).toEqual(["max_qty_per_hr"]);
    expect(r.file).toEqual(parseXer(pump).file);
    const udf = r.file.tables.find((t) => t.name === "UDFVALUE")!;
    expect(udf.rows).toEqual([["1100", "2003", "100", "", "", "Permit 27-114"]]);
  });

  it("reports exactly the issues the fixture holds, sorted", () => {
    // Sorted by where, then code.
    expect(r.issues.map((i) => `${i.code} ${i.where}`)).toEqual([
      "externalLink TASKPRED[3009]",
      "unreadAssignment TASKRSRC[602]",
      "partDay TASK[2008].remain_drtn_hr_cnt",
      "partDay TASK[2008].target_drtn_hr_cnt",
    ]);
  });

  it("gives the same model whatever order the rows come in", () => {
    const lines = pump.split("\r\n");
    const out: string[] = [];
    let block: string[] = [];
    const flush = () => { out.push(...block.reverse()); block = []; };
    for (const l of lines) {
      if (l.startsWith("%R")) block.push(l);
      else { flush(); out.push(l); }
    }
    flush();
    const shuffled = readXer(out.join("\r\n"));
    expect(JSON.stringify(shuffled.schedule)).toBe(JSON.stringify(s));
    expect(JSON.stringify(readXer(pump))).toBe(JSON.stringify(r));
  });
});

describe("readXer project choice", () => {
  it("reads the first project marked for export by default", () => {
    const r = readXer(two);
    expect(r.schedule!.project).toMatchObject({ id: "TANK-B", name: "Storage tank B", start: "2027-06-07", dataDate: "2027-06-07" });
    expect(r.schedule!.activities.map((a) => [a.id, a.name, a.calendarId, a.originalDuration])).toEqual([
      ["T100", "Tank B footing", "10", 3], ["T200", "Tank B shell", "10", 10],
    ]);
    expect(r.schedule!.relationships).toEqual([{ predId: "T100", succId: "T200", type: "FS", lag: 0 }]);
    expect(r.issues.map((i) => `${i.code} ${i.where}`)).toEqual(["externalLink TASKPRED[2]"]);
    expect(validateSchedule(r.schedule!)).toEqual([]);
  });

  it("reads a named project by short name or key", () => {
    for (const p of ["TANK-A", "100"]) {
      const r = readXer(two, { project: p });
      expect(r.schedule!.project.id).toBe("TANK-A");
      expect(r.schedule!.project.dataDate).toBeUndefined();
      expect(r.schedule!.project.mustFinishBy).toBeUndefined();
      expect(r.schedule!.activities.map((a) => a.name)).toEqual(["Tank A footing"]);
    }
  });

  it("returns no schedule and an issue when the project is not there", () => {
    expect(readXer(two, { project: "NONE" })).toMatchObject({ schedule: undefined, issues: [{ code: "noProject" }] });
    expect(readXer(xer(["ERMHDR"])).schedule).toBeUndefined();
  });

  it("falls back to the first project when none is marked for export", () => {
    expect(readXer(two.replace("\tY\n", "\tN\n")).schedule!.project.id).toBe("TANK-A");
  });
});

describe("readXer options and fallbacks", () => {
  const lag = (code?: string) => readXer(small({ sched: ["Y", "N", code ?? ""] })).schedule!.relationships[0]!.lag;

  it("counts lags on the calendar the project's lag setting names", () => {
    expect(lag()).toBe(4);
    expect(lag("rcal_Successor")).toBe(4);
    expect(lag("rcal_Predecessor")).toBe(5);
    expect(lag("rcal_ProjDefault")).toBe(5);
    expect(lag("rcal_24Hour")).toBe(2);
  });

  it("reads the lag calendar setting into the project", () => {
    expect(readXer(small({ sched: ["Y", "N", "rcal_24Hour"] })).schedule!.project.lagCalendar).toBe("twentyFourHour");
    expect(readXer(small({ sched: ["Y", "N", "rcal_Odd"] })).issues.map((i) => i.code)).toContain("unknownCode");
  });

  it("reads progress override, and reads actual-dates scheduling as the actual dates option", () => {
    expect(readXer(small({ sched: ["N", "Y", ""] })).schedule!.project.progressMode).toBe("progressOverride");
    const r = readXer(small({ sched: ["N", "N", ""] }));
    expect(r.schedule!.project.progressMode).toBe("actualDates");
    expect(codes(r)).toEqual([]);
    expect(readXer(small()).schedule!.project.progressMode).toBe("retainedLogic");
  });

  it("falls back on unknown codes and reports each", () => {
    const r = readXer(small({ task: [["%R", "1", "1", "5", "10", "A", "First", "TT_Odd", "DT_Odd", "CP_Odd", "8", "CS_Odd", "2027-03-01 08:00"]], pred: [] }));
    expect(r.schedule!.activities[0]).toMatchObject({ type: "task", durationType: "fixedDurationAndUnits", percentCompleteType: "duration" });
    expect(r.schedule!.activities[0]!.constraint).toBeUndefined();
    expect(codes(r)).toEqual(["unknownCode", "unknownCode", "unknownCode", "unknownCode"]);
  });

  it("skips duplicate and empty activity IDs and unknown relationship types", () => {
    const r = readXer(small({
      task: [
        ["%R", "1", "1", "5", "10", "A", "First", "TT_Task", "DT_FixedDUR2", "CP_Drtn", "8"],
        ["%R", "2", "1", "5", "10", "A", "Again", "TT_Task", "DT_FixedDUR2", "CP_Drtn", "8"],
        ["%R", "3", "1", "5", "10", "", "Nameless", "TT_Task", "DT_FixedDUR2", "CP_Drtn", "8"],
      ],
      pred: [["%R", "1", "2", "1", "1", "1", "PR_XX", "0"]],
    }));
    expect(r.schedule!.activities.map((a) => a.name)).toEqual(["First"]);
    expect(codes(r)).toEqual(["externalLink", "duplicateId", "emptyId"]);
  });

  it("reads constraints with a date on finish types at the end of the day before 00:00, and as late as possible with none", () => {
    const r = readXer(small({
      task: [
        ["%R", "1", "1", "5", "10", "A", "First", "TT_Task", "DT_FixedDUR2", "CP_Drtn", "8", "CS_MANDFIN", "2027-03-09 00:00"],
        ["%R", "2", "1", "5", "10", "B", "Second", "TT_Task", "DT_FixedDUR2", "CP_Drtn", "8", "CS_MANDSTART", "2027-03-09 00:00"],
        ["%R", "3", "1", "5", "10", "C", "Third", "TT_Task", "DT_FixedDUR2", "CP_Drtn", "8", "CS_ALAP", "2027-03-09 00:00"],
        ["%R", "4", "1", "5", "10", "D", "Fourth", "TT_Task", "DT_FixedDUR2", "CP_Drtn", "8", "CS_MSO", ""],
        ["%R", "5", "1", "5", "10", "E", "Fifth", "TT_Task", "DT_FixedDUR2", "CP_Drtn", "8", "CS_MEO", "2027-03-09 16:00"],
      ],
      pred: [],
    }));
    expect(r.schedule!.activities.map((a) => a.constraint)).toEqual([
      { type: "mandatoryFinish", date: "2027-03-08" }, { type: "mandatoryStart", date: "2027-03-09" },
      { type: "asLateAsPossible" }, undefined, { type: "finishOn", date: "2027-03-09" },
    ]);
    expect(codes(r)).toEqual(["badDate"]);
  });

  it("reads Monday to Friday when calendar data is missing or broken, and hours per day from shifts when not given", () => {
    const r = readXer(small({ cal: [["%R", "10", "Broken", "CA_Base", "", "(0||oops"], ["%R", "20", "Empty", "CA_Odd", "0", WEEK10]] }));
    expect(r.schedule!.calendars).toEqual([
      { id: "10", name: "Broken", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [] },
      { id: "20", name: "Empty", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 10, exceptions: [] },
    ]);
    expect(r.issues.map((i) => `${i.code} ${i.where}`)).toEqual([
      "badCalendarData CALENDAR[10].clndr_data", "noWorkWeek CALENDAR[10].clndr_data", "noHoursPerDay CALENDAR[10].day_hr_cnt",
      "unknownCode CALENDAR[20].clndr_type", "noHoursPerDay CALENDAR[20].day_hr_cnt",
    ]);
  });
});
