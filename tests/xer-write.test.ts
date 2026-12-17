import { describe, expect, it } from "vitest";
import { type Schedule, validateSchedule } from "../src/engine/model";
import {
  calendarNode, calendarWeek, centsToDecimal, dateToSerial, dayShifts, decodeXer, encodeXer, formatCalendarBlob,
  formatHours, formatXer, parseCalendarBlob, parseXer, readXer, serialToDate, tableRecords, workTimes, writeXer,
} from "../src/formats/xer";
import { scheduleFromGolden } from "./helpers/golden-model";
import g1 from "./golden/g1.json";
import g2 from "./golden/g2.json";
import pump from "./fixtures/xer/pump-station.xer?raw";
import two from "./fixtures/xer/two-projects.xer?raw";

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
// Relationships in the reader's order: predecessor, successor, type.
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortLinks = (s: Schedule) =>
  s.relationships.sort((a, b) => cmp(a.predId, b.predId) || cmp(a.succId, b.succId) || cmp(a.type, b.type));
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);
// The lines of one table, from its %T line to the next table or the end mark.
const block = (text: string, name: string) => {
  const lines = text.split(/\r?\n/);
  const at = lines.indexOf(`%T\t${name}`);
  if (at < 0) return undefined;
  const end = lines.findIndex((l, i) => i > at && (l.startsWith("%T\t") || l === "%E"));
  return lines.slice(at, end).join("\n");
};
const rowsOf = (text: string, table: string) =>
  parseXer(text).file.tables.filter((t) => t.name === table).flatMap(tableRecords);

// A small schedule built in code, with ids that are not file keys.
const small = (): Schedule => ({
  project: { id: "S1", name: "Small job", start: "2027-03-01", defaultCalendarId: "WK", lagCalendar: "successor", progressMode: "retainedLogic" },
  calendars: [
    { id: "WK", name: "Weekdays", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [{ date: "2027-03-12", working: false }] },
    { id: "RND", name: "Round the clock", scope: "project", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], hoursPerDay: 24, exceptions: [] },
  ],
  wbs: [{ id: "TOP", code: "S1", name: "Small job", seq: 0 }],
  activities: [
    { id: "A", name: "First", wbsId: "TOP", calendarId: "WK", type: "task", durationType: "fixedDurationAndUnits", percentCompleteType: "duration", originalDuration: 3, percentComplete: 0 },
    { id: "B", name: "Second", wbsId: "TOP", calendarId: "RND", type: "task", durationType: "fixedDurationAndUnits", percentCompleteType: "duration", originalDuration: 2, percentComplete: 0 },
  ],
  relationships: [{ predId: "A", succId: "B", type: "FS", lag: 1 }],
  resources: [], assignments: [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
});

describe("XER text back from the parsed file", () => {
  it("formats a parsed file back to the same text", () => {
    expect(formatXer(parseXer(pump).file)).toBe(pump);
    expect(formatXer(parseXer(two).file)).toBe(two);
    const bare = "ERMHDR\t1\n%T\tX\n%F\ta\tb\n%R\t1\n%R\n%E";
    expect(parseXer(bare).file.finalLineEnd).toBe(false);
    expect(formatXer(parseXer(bare).file)).toBe(bare);
    expect(formatXer(parseXer("ERMHDR\r\n%T\tX\r\n%F\ta\r\n").file)).toBe("ERMHDR\r\n%T\tX\r\n%F\ta\r\n");
  });

  it("encodes to Windows-1252 when it can and to UTF-8 with a byte order mark when it cannot", () => {
    const cp = encodeXer("A\t–é€");
    expect([...cp]).toEqual([0x41, 0x09, 0x96, 0xe9, 0x80]);
    expect(decodeXer(cp)).toBe("A\t–é€");
    const odd = encodeXer("Ω\u0081");
    expect([...odd.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(decodeXer(odd)).toBe("Ω\u0081");
    expect(decodeXer(encodeXer(pump))).toBe(pump);
    const all = Array.from({ length: 256 }, (_, i) => i);
    expect([...encodeXer(decodeXer(new Uint8Array(all)))]).toEqual(all);
  });
});

describe("XER calendar data written", () => {
  it("counts days from 1899-12-30, the reverse of the reader", () => {
    for (const d of ["1899-12-30", "2027-03-12", "2028-02-29", "2031-12-31"]) expect(serialToDate(dateToSerial(d))).toBe(d);
    expect(dateToSerial("2027-03-12")).toBe(46458);
  });

  it("makes shifts that add up to the hours of a day", () => {
    for (const h of [4, 7.5, 8, 10, 16, 20, 24]) {
      const node = calendarNode({ workweek: ["mon"], hoursPerDay: h, exceptions: [] });
      expect(calendarWeek(parseCalendarBlob(formatCalendarBlob(node))!).shiftHours).toEqual([h]);
    }
    expect(dayShifts(8).map((s) => s.attrs)).toEqual([{ s: "08:00", f: "16:00" }]);
    expect(dayShifts(24).map((s) => s.attrs)).toEqual([{ s: "00:00", f: "12:00" }, { s: "12:00", f: "00:00" }]);
  });

  it("writes a work week and exceptions the reader reads back, worked days with shifts", () => {
    const cal = {
      workweek: ["mon", "tue", "wed", "thu", "fri"] as const, hoursPerDay: 8,
      exceptions: [{ date: "2027-04-10", working: true }, { date: "2027-03-12", working: false }],
    };
    const text = formatCalendarBlob(calendarNode({ ...cal, workweek: [...cal.workweek] }));
    expect(text.startsWith("(0||CalendarData()((0||DaysOfWeek()((0||1()())(1||2()((0||0(s|08:00|f|16:00)())))")).toBe(true);
    expect(calendarWeek(parseCalendarBlob(text)!)).toEqual({
      workweek: ["mon", "tue", "wed", "thu", "fri"], shiftHours: [8, 8, 8, 8, 8],
      exceptions: [{ date: "2027-03-12", working: false }, { date: "2027-04-10", working: true }],
    });
  });

  it("keeps the old shifts of each weekday and worked day it still has", () => {
    const old = parseCalendarBlob("(0||CalendarData()((0||DaysOfWeek()((0||2()((0||0(s|07:00|f|11:00)())(0||1(s|12:00|f|16:00)())))))(0||Exceptions()((0||0(d|46487)((0||0(s|09:00|f|13:00)())))))))")!;
    const node = calendarNode({ workweek: ["mon", "tue"], hoursPerDay: 8, exceptions: [{ date: "2027-04-10", working: true }, { date: "2027-04-17", working: true }] }, old);
    const days = node.children[0]!.children;
    expect(days[1]!.children.map((s) => s.attrs)).toEqual([{ s: "07:00", f: "11:00" }, { s: "12:00", f: "16:00" }]);
    expect(days[2]!.children.map((s) => s.attrs)).toEqual([{ s: "08:00", f: "16:00" }]);
    expect(node.children[1]!.children.map((e) => e.children.map((s) => s.attrs.s))).toEqual([["09:00"], ["08:00"]]);
    expect(workTimes(node)).toEqual({ start: "07:00", end: "16:00" });
    expect(workTimes(calendarNode({ workweek: ["sat"], hoursPerDay: 24, exceptions: [] }))).toEqual({ start: "00:00", end: "24:00" });
    expect(workTimes(parseCalendarBlob("(0||CalendarData()())")!)).toBeUndefined();
  });
});

describe("XER value text written", () => {
  it("writes hours without float tails and cents with two places", () => {
    expect(formatHours(3 * 8.4)).toBe("25.2");
    expect(formatHours(-8)).toBe("-8");
    expect(formatHours(-0)).toBe("0");
    expect(centsToDecimal(2_226_000)).toBe("22260.00");
    expect(centsToDecimal(5)).toBe("0.05");
    expect(centsToDecimal(-101)).toBe("-1.01");
    expect(centsToDecimal(0)).toBe("0.00");
  });
});

describe("writeXer into the file it was read from", () => {
  it("writes an unchanged schedule back byte for byte", () => {
    const r = readXer(pump);
    const w = writeXer(r.schedule!, { base: r });
    expect(w.text).toBe(pump);
    expect(w.issues).toEqual([]);
    expect(w.keys).toEqual(r.keys);
    for (const p of ["TANK-A", "TANK-B"]) {
      const t = readXer(two, { project: p });
      expect(writeXer(t.schedule!, { base: t }).text).toBe(two);
    }
  });

  it("leaves the base untouched", () => {
    const r = readXer(pump);
    const before = JSON.stringify(r.file);
    const s = clone(r.schedule!);
    s.activities[0]!.name = "Changed";
    writeXer(s, { base: r });
    expect(JSON.stringify(r.file)).toBe(before);
  });

  describe("after edits", () => {
    const r = readXer(pump);
    const s = clone(r.schedule!);
    const act = (id: string) => s.activities.find((a) => a.id === id)!;
    act("A1030").originalDuration = 4;
    act("A1030").remainingDuration = 4;
    act("A1040").name = "Cure base slab, wet";
    s.activities = s.activities.filter((a) => a.id !== "A1035");
    s.relationships = s.relationships.filter((l) => l.predId !== "A1035" && l.succId !== "A1035");
    s.activities.push({
      id: "A1080", name: "Backfill", wbsId: "1001", calendarId: "10", type: "task", durationType: "fixedDurationAndUnits",
      percentCompleteType: "duration", originalDuration: 5, percentComplete: 0,
    });
    s.relationships.push({ predId: "A1050", succId: "A1080", type: "FS", lag: 1 });
    s.calendars[0]!.exceptions.push({ date: "2027-05-31", working: false });
    s.resources.find((x) => x.id === "CRANE")!.rates[1]!.centsPerUnit = 19_500;
    s.assignments.find((a) => a.id === "601")!.actualUnits = 90;
    s.codeAssignments.push({ activityId: "A1080", codeTypeId: "900", valueId: "950" });
    sortLinks(s);
    const w = writeXer(s, { base: r });
    const back = readXer(w.text);

    it("reads back as the edited schedule", () => {
      expect(w.issues).toEqual([]);
      expect(back.schedule).toEqual(s);
      expect(validateSchedule(back.schedule!)).toEqual([]);
      expect(w.keys.activities.A1080).toBe("2009");
      expect(back.keys.activities.A1080).toBe("2009");
    });

    it("keeps the tables it does not change byte for byte", () => {
      for (const t of ["CURRTYPE", "MEMOTYPE", "UDFTYPE", "UDFVALUE"]) expect(block(w.text, t)).toBe(block(pump, t));
      expect(w.text.split("\r\n").filter((l) => l.startsWith("%T"))).toEqual(pump.split("\r\n").filter((l) => l.startsWith("%T")));
      expect(w.text.endsWith("%E\r\n")).toBe(true);
    });

    it("keeps unchanged rows, unread fields and rows outside the model as written", () => {
      const lines = new Set(w.text.split("\r\n"));
      const keep = pump.split("\r\n").filter((l) =>
        /^%R\t(2000|2001|2002|2005|2006|2007)\t/.test(l) // activities not edited
        || /^%R\t(3009|602|13|902|954|500)\t/.test(l) // other job link, role-only assignment, other job calendar and code, first crane rate
        || l.startsWith("%R\t1\t100\t1\t0\tY")); // other rows are named by key below
      expect(keep.length).toBeGreaterThan(10);
      for (const l of keep) expect(lines.has(l)).toBe(true);
      expect(block(w.text, "PROJECT")).toBe(block(pump, "PROJECT"));
      expect(block(w.text, "PROJWBS")).toBe(block(pump, "PROJWBS"));
    });

    it("rewrites only the fields whose meaning changed", () => {
      const task = rowsOf(w.text, "TASK");
      const slab = task.find((t) => t.task_code === "A1030")!;
      const old = rowsOf(pump, "TASK").find((t) => t.task_code === "A1030")!;
      expect({ ...slab, target_drtn_hr_cnt: "", remain_drtn_hr_cnt: "" }).toEqual({ ...old, target_drtn_hr_cnt: "", remain_drtn_hr_cnt: "" });
      expect([slab.target_drtn_hr_cnt, slab.remain_drtn_hr_cnt]).toEqual(["32", "32"]);
      expect(task.map((t) => t.task_id)).toEqual(["2000", "2001", "2002", "2003", "2004", "2005", "2006", "2007", "2009"]);
      const lab = rowsOf(w.text, "TASKRSRC").find((t) => t.taskrsrc_id === "601")!;
      expect([lab.act_reg_qty, lab.act_ot_qty]).toEqual(["82", "8"]);
      expect(rowsOf(w.text, "RSRCRATE").map((x) => [x.rsrc_rate_id, x.cost_per_qty])).toEqual([
        ["500", "185.5000"], ["501", "195.00"], ["502", "62.0000"], ["503", "165.0040"],
      ]);
      expect(rowsOf(w.text, "TASKPRED").map((x) => x.task_pred_id)).toEqual(["3000", "3001", "3002", "3003", "3004", "3007", "3008", "3009", "3010"]);
      const added = rowsOf(w.text, "TASK").find((t) => t.task_code === "A1080")!;
      expect(added).toMatchObject({ task_id: "2009", proj_id: "100", wbs_id: "1001", clndr_id: "10", target_drtn_hr_cnt: "40", status_code: "TK_NotStart", guid: "" });
    });

    it("writes a changed calendar with its old shifts", () => {
      const cal = rowsOf(w.text, "CALENDAR").find((c) => c.clndr_id === "10")!;
      const node = parseCalendarBlob(cal.clndr_data!)!;
      expect(node.children[0]!.children[1]!.children.map((x) => x.attrs)).toEqual([{ s: "07:00", f: "11:00" }, { s: "12:00", f: "16:00" }]);
      expect(calendarWeek(node).exceptions.map((e) => e.date)).toEqual(["2027-03-12", "2027-04-06", "2027-04-10", "2027-05-31"]);
      const oldCal = rowsOf(pump, "CALENDAR").find((c) => c.clndr_id === "10")!;
      expect({ ...cal, clndr_data: "" }).toEqual({ ...oldCal, clndr_data: "" });
    });

    it("writes the same text every time", () => {
      expect(writeXer(clone(s), { base: readXer(pump) }).text).toBe(w.text);
    });
  });

  it("changes one project of several and leaves the other's rows alone", () => {
    const t = readXer(two);
    const s = clone(t.schedule!);
    s.activities[1]!.originalDuration = 12;
    s.activities[1]!.remainingDuration = 12;
    s.relationships[0]!.lag = 2;
    const w = writeXer(s, { base: t });
    expect(readXer(w.text).schedule).toEqual(s);
    const changed = w.text.split("\n").filter((l, i) => l !== two.split("\n")[i]);
    expect(changed).toEqual(["%R\t22\t200\t2\t\tT200\tTank B shell\tTT_Task\tDT_FixedDUR2\tCP_Drtn\t96\t96", "%R\t1\t22\t21\t200\t200\tPR_FS\t16"]);
    expect(readXer(w.text, { project: "TANK-A" }).schedule).toEqual(readXer(two, { project: "TANK-A" }).schedule);
  });

  it("adds schedule options only when the model needs them, in table order", () => {
    const t = readXer(two);
    const s = clone(t.schedule!);
    expect(block(writeXer(s, { base: t }).text, "SCHEDOPTIONS")).toBeUndefined();
    s.project.progressMode = "progressOverride";
    const w = writeXer(s, { base: t });
    expect(w.file.tables.map((x) => x.name)).toEqual(["PROJECT", "CALENDAR", "SCHEDOPTIONS", "PROJWBS", "TASK", "TASKPRED"]);
    expect(block(w.text, "SCHEDOPTIONS")).toBe("%T\tSCHEDOPTIONS\n%F\tschedoptions_id\tproj_id\tsched_retained_logic\tsched_progress_override\tsched_calendar_on_relationship_lag\n%R\t1\t200\tN\tY\trcal_Successor");
    expect(readXer(w.text).schedule).toEqual(s);
  });

  it("rewrites values the reader could not use into ones it can", () => {
    const text = two.replace("TT_Task\tDT_FixedDUR2\tCP_Drtn\t80", "TT_Odd\tDT_FixedDUR2\tCP_Drtn\t80");
    const r = readXer(text);
    expect(codes(r)).toContain("unknownCode");
    const w = writeXer(r.schedule!, { base: r });
    expect(w.text).toBe(two);
  });

  it("drops rows of deleted records and keeps the other project's rows that point at them", () => {
    const t = readXer(two);
    const s = clone(t.schedule!);
    s.activities = s.activities.filter((a) => a.id !== "T100");
    s.relationships = [];
    const w = writeXer(s, { base: t });
    expect(rowsOf(w.text, "TASK").map((x) => x.task_id)).toEqual(["11", "22"]);
    expect(rowsOf(w.text, "TASKPRED").map((x) => x.task_pred_id)).toEqual(["2"]);
    expect(readXer(w.text).schedule).toEqual(s);
  });
});

describe("writeXer to a new file", () => {
  it("writes the pump station schedule so that reading it gives the same schedule", () => {
    const r = readXer(pump);
    const w = writeXer(r.schedule!);
    expect(w.issues).toEqual([]);
    const back = readXer(w.text);
    expect(back.issues).toEqual([]);
    expect(back.schedule).toEqual(r.schedule);
    expect(writeXer(r.schedule!).text).toBe(w.text);
  });

  it("writes the tables in key order with CRLF line ends and the default header", () => {
    const w = writeXer(readXer(pump).schedule!);
    expect(w.file.tables.map((t) => t.name)).toEqual([
      "PROJECT", "CALENDAR", "SCHEDOPTIONS", "PROJWBS", "ACCOUNT", "RSRC", "RSRCRATE", "ACTVTYPE", "ACTVCODE", "TASK",
      "TASKPRED", "TASKRSRC", "PROJCOST", "TASKACTV",
    ]);
    expect(w.text.split("\r\n")[0]).toBe("ERMHDR\t20.12\t2027-03-22\tProject\talmanac\talmanac\tdbxDatabaseNoName\tProject Management\tUSD");
    expect(w.text.endsWith("\r\n%E\r\n")).toBe(true);
    expect(writeXer(small(), { header: ["1", "2"] }).text.startsWith("ERMHDR\t1\t2\r\n")).toBe(true);
  });

  it("writes dates at the calendar's shift times, a midnight end as 00:00 the next day", () => {
    const s = small();
    s.project.mustFinishBy = "2027-03-31";
    s.activities[1]!.actualStart = "2027-03-08";
    s.activities[1]!.actualFinish = "2027-03-09";
    s.activities[1]!.remainingDuration = 0;
    s.activities[1]!.percentComplete = 100;
    s.activities[0]!.actualStart = "2027-03-01";
    s.activities[0]!.actualFinish = "2027-03-05";
    s.activities[0]!.remainingDuration = 0;
    s.activities[0]!.percentComplete = 100;
    const w = writeXer(s);
    const [a, b] = rowsOf(w.text, "TASK");
    expect([a!.act_start_date, a!.act_end_date, a!.status_code]).toEqual(["2027-03-01 08:00", "2027-03-05 16:00", "TK_Complete"]);
    expect([b!.act_start_date, b!.act_end_date]).toEqual(["2027-03-08 00:00", "2027-03-10 00:00"]);
    expect(rowsOf(w.text, "PROJECT")[0]!.plan_end_date).toBe("2027-03-31 16:00");
    const back = readXer(w.text).schedule!;
    expect(back.activities.map((x) => [x.actualStart, x.actualFinish])).toEqual([["2027-03-01", "2027-03-05"], ["2027-03-08", "2027-03-09"]]);
    expect(back.project.mustFinishBy).toBe("2027-03-31");
  });

  it("numbers records whose ids are not file keys and returns the keys used", () => {
    const w = writeXer(small());
    expect(w.keys).toMatchObject({ project: "1", calendars: { RND: "2", WK: "1" }, wbs: { TOP: "1" }, activities: { A: "1", B: "2" } });
    const back = readXer(w.text).schedule!;
    expect(back.calendars.map((c) => [c.id, c.name, c.hoursPerDay])).toEqual([["1", "Weekdays", 8], ["2", "Round the clock", 24]]);
    expect(back.activities.map((a) => [a.id, a.calendarId, a.wbsId])).toEqual([["A", "1", "1"], ["B", "2", "1"]]);
    expect(back.relationships).toEqual([{ predId: "A", succId: "B", type: "FS", lag: 1 }]);
    expect(rowsOf(w.text, "TASKPRED")[0]!.lag_hr_cnt).toBe("24");
  });

  it("keeps numeric ids as keys and gives a clashing id the next free number", () => {
    const s = small();
    s.calendars[0]!.id = "7";
    s.calendars[1]!.id = "07";
    s.project.defaultCalendarId = "7";
    s.activities[0]!.calendarId = "7";
    s.activities[1]!.calendarId = "07";
    expect(writeXer(s).keys.calendars).toEqual({ "07": "8", "7": "7" });
  });

  it("counts lags on the calendar the project names and writes both progress modes", () => {
    for (const [lagCalendar, hours] of [["successor", "24"], ["predecessor", "8"], ["projectDefault", "8"], ["twentyFourHour", "24"]] as const) {
      for (const progressMode of ["retainedLogic", "progressOverride"] as const) {
        const s = small();
        s.project.lagCalendar = lagCalendar;
        s.project.progressMode = progressMode;
        const w = writeXer(s);
        expect(rowsOf(w.text, "TASKPRED")[0]!.lag_hr_cnt).toBe(hours);
        expect(readXer(w.text).schedule!.project).toMatchObject({ lagCalendar, progressMode });
      }
    }
  });

  it("writes part-hour days, constraints of every type, and all percent complete types", () => {
    const s = small();
    s.calendars[0]!.hoursPerDay = 7.5;
    s.activities[0]!.constraint = { type: "mandatoryFinish", date: "2027-03-10" };
    s.activities[0]!.secondaryConstraint = { type: "startOnOrAfter", date: "2027-03-02" };
    s.activities[1]!.constraint = { type: "asLateAsPossible" };
    s.activities.push(
      { id: "C", name: "Physical", wbsId: "TOP", calendarId: "WK", type: "task", durationType: "fixedUnits", percentCompleteType: "physical",
        originalDuration: 4, remainingDuration: 2, actualStart: "2027-03-02", percentComplete: 37.5 },
      { id: "D", name: "Units", wbsId: "TOP", calendarId: "WK", type: "task", durationType: "fixedUnits", percentCompleteType: "units",
        originalDuration: 4, remainingDuration: 3, actualStart: "2027-03-02", percentComplete: 25 },
      { id: "E", name: "Duration", wbsId: "TOP", calendarId: "WK", type: "finishMilestone", durationType: "fixedUnits", percentCompleteType: "duration",
        originalDuration: 0, percentComplete: 0, constraint: { type: "finishOn", date: "2027-03-31" } },
    );
    const w = writeXer(s);
    expect(w.issues).toEqual([]);
    const back = readXer(w.text);
    expect(back.issues).toEqual([]);
    const ids = w.keys.calendars;
    const expected = clone(s);
    expected.activities.forEach((a) => { a.calendarId = ids[a.calendarId]!; a.wbsId = "1"; });
    expect(back.schedule!.activities).toEqual(expected.activities);
    const task = rowsOf(w.text, "TASK");
    expect(task[0]!.target_drtn_hr_cnt).toBe("22.5");
    expect([task[0]!.cstr_type, task[0]!.cstr_date, task[0]!.cstr_type2, task[0]!.cstr_date2]).toEqual(["CS_MANDFIN", "2027-03-10 15:30", "CS_MSOA", "2027-03-02 08:00"]);
    expect([task[1]!.cstr_type, task[1]!.cstr_date]).toEqual(["CS_ALAP", ""]);
    expect([task[3]!.act_work_qty, task[3]!.remain_work_qty]).toEqual(["25", "75"]);
  });

  it("takes units percent complete from the activity's assignments when they agree", () => {
    const s = small();
    s.resources = [{ id: "R", name: "Crew", type: "labor", unitsPerDay: 8, rates: [] }];
    s.activities[0]!.percentCompleteType = "units";
    s.activities[0]!.actualStart = "2027-03-01";
    s.activities[0]!.remainingDuration = 2;
    s.activities[0]!.percentComplete = 40;
    s.assignments = [{ id: "X", activityId: "A", resourceId: "R", budgetedUnits: 20, actualUnits: 8, remainingUnits: 12, budgetedCost: 0, actualCost: 0, remainingCost: 0 }];
    const w = writeXer(s);
    const t = rowsOf(w.text, "TASK")[0]!;
    expect([t.act_work_qty, t.remain_work_qty]).toEqual(["8", "12"]);
    expect(readXer(w.text).schedule!.activities[0]!.percentComplete).toBe(40);
  });

  it("reports what the file cannot hold", () => {
    const s = small();
    s.project.name = "Another name";
    s.activities[0]!.name = "Tab\there";
    s.activities[0]!.actualStart = "2027-03-01";
    s.activities[0]!.remainingDuration = 2;
    s.activities[0]!.percentComplete = 50;
    s.calendars[0]!.exceptions[0]!.name = "Spring day";
    s.resources = [{ id: "R", name: "Crew", type: "labor", calendarId: "WK", unitsPerDay: 0.1, rates: [] }];
    s.calendars[0]!.hoursPerDay = 11;
    s.activities[0]!.originalDuration = 3;
    const w = writeXer(s);
    expect(w.issues.map((i) => `${i.code} ${i.where}`)).toEqual([
      "lineBreakInText activities[A].name",
      "percentComplete activities[A].percentComplete",
      "exceptionName calendars[WK].exceptions",
      "projectName project.name",
      "unitsPerDay resources[R].unitsPerDay",
    ]);
    const back = readXer(w.text).schedule!;
    expect(back.activities[0]!.name).toBe("Tab here");
    expect(back.activities[0]!.percentComplete).toBe(33.33);
    expect(back.project.name).toBe("Small job");
  });

  it("writes a project node above several top WBS nodes", () => {
    const s = small();
    s.wbs = [{ id: "5", code: "X", name: "X work", seq: 1 }, { id: "6", code: "Y", name: "Y work", seq: 2 }];
    s.activities[0]!.wbsId = "5";
    s.activities[1]!.wbsId = "6";
    const w = writeXer(s);
    expect(codes(w)).toEqual(["addedProjectNode"]);
    const back = readXer(w.text).schedule!;
    expect(back.wbs).toEqual([
      { id: "5", code: "X", name: "X work", parentId: "7", seq: 1 },
      { id: "6", code: "Y", name: "Y work", parentId: "7", seq: 2 },
      { id: "7", code: "S1", name: "Small job", seq: 0 },
    ]);
    expect(back.project.name).toBe("Small job");
  });
});

describe("writeXer on the golden schedules", () => {
  // The golden model with each id the file renumbers put through the keys the writer returns.
  const rekey = (s: Schedule, keys: ReturnType<typeof writeXer>["keys"]) => {
    const e = clone(s);
    sortLinks(e);
    const cal = (id: string) => keys.calendars[id] ?? id;
    e.project.defaultCalendarId = cal(e.project.defaultCalendarId);
    e.calendars = e.calendars.map((c) => ({ ...c, id: cal(c.id), exceptions: c.exceptions.map((x) => ({ date: x.date, working: x.working })) }));
    e.activities.forEach((a) => { a.calendarId = cal(a.calendarId); });
    return e;
  };

  it("reads G1 back as written, with holiday names reported", () => {
    const s = scheduleFromGolden(g1 as never);
    const w = writeXer(s);
    expect(codes(w)).toEqual(["exceptionName"]);
    const back = readXer(w.text);
    expect(back.issues).toEqual([]);
    expect(back.schedule).toEqual(rekey(s, w.keys));
  });

  it("reads G2 back with progress, under a project node", () => {
    const s = scheduleFromGolden(g2 as never);
    const w = writeXer(s);
    const back = readXer(w.text).schedule!;
    expect(validateSchedule(back)).toEqual([]);
    const e = rekey(s, w.keys);
    const node = w.keys.wbs;
    expect(back.wbs).toEqual([
      ...e.wbs.map((x) => ({ ...x, parentId: "7" })),
      { id: "7", code: "G2", name: s.project.name, seq: 0 },
    ]);
    expect(Object.keys(node)).toHaveLength(6);
    // The golden helper rounds percent complete to whole numbers; the file holds it from the durations.
    const pct = w.issues.filter((i) => i.code === "percentComplete").map((i) => /\[(.+)\]/.exec(i.where)![1]);
    for (const a of back.activities) {
      const want = e.activities.find((x) => x.id === a.id)!;
      if (pct.includes(a.id)) expect(Math.abs(a.percentComplete - want.percentComplete)).toBeLessThan(1);
      expect({ ...a, percentComplete: 0 }).toEqual({ ...want, percentComplete: 0 });
    }
    expect(back.activities).toHaveLength(40);
    expect(back.relationships).toEqual(e.relationships);
    expect(back.calendars).toEqual(e.calendars);
    expect(back.project).toEqual({ ...e.project, dataDate: "2027-06-28" });
    expect(w.issues.map((i) => i.code).filter((c) => c !== "percentComplete")).toEqual(["exceptionName", "addedProjectNode"]);
  });
});
