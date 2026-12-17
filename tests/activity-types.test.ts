// X9: activity types in the passes. Level of effort spans from the activities it is linked to, WBS summary spans the
// activities of its WBS element, and resource dependent follows the calendar of its driving assignment; the driving
// flag on assignments is read and written in XER and P6 XML.
import { describe, expect, it } from "vitest";
import { cpm, drivingCalendars, type ActivityDates } from "../src/engine/cpm";
import { floatAnalysis } from "../src/engine/float";
import {
  type Activity, type Assignment, type Calendar, type Project, type Relationship, type Resource, type Schedule, type WbsNode,
  validateSchedule,
} from "../src/engine/model";
import { writeMspdi } from "../src/formats/mspdi";
import { readP6Xml, writeP6Xml } from "../src/formats/p6xml";
import { readXer, writeXer } from "../src/formats/xer";
import pump from "./fixtures/xer/pump-station.xer?raw";

// 2027-03-01 is a Monday. C5 works Monday to Friday; C4 Monday to Thursday; C6 Monday to Saturday.
const week = (n: number): Calendar["workweek"] => (["mon", "tue", "wed", "thu", "fri", "sat"] as const).slice(0, n);
const C5: Calendar = { id: "C5", name: "Five", scope: "global", workweek: week(5), hoursPerDay: 8, exceptions: [] };
const C4: Calendar = { id: "C4", name: "Four", scope: "resource", workweek: week(4), hoursPerDay: 8, exceptions: [] };
const C6: Calendar = { id: "C6", name: "Six", scope: "resource", workweek: week(6), hoursPerDay: 8, exceptions: [] };

type Act = Partial<Activity> & { id: string };
const act = (a: Act): Activity => ({
  name: a.id, wbsId: "W", calendarId: "C5", type: "task", durationType: "fixedDurationAndUnits",
  percentCompleteType: "duration", originalDuration: 1, percentComplete: 0, ...a,
});
const link = (predId: string, succId: string, type: Relationship["type"] = "FS", lag = 0): Relationship => ({ predId, succId, type, lag });
const res = (id: string, calendarId?: string): Resource => ({ id, name: id, type: "labor", unitsPerDay: 8, rates: [], ...(calendarId ? { calendarId } : {}) });
const asg = (id: string, activityId: string, resourceId: string, driving?: boolean): Assignment => ({
  id, activityId, resourceId, budgetedUnits: 40, actualUnits: 0, remainingUnits: 40, budgetedCost: 0, actualCost: 0, remainingCost: 0,
  ...(driving === undefined ? {} : { driving }),
});
interface Extra { project?: Partial<Project>; wbs?: WbsNode[]; resources?: Resource[]; assignments?: Assignment[] }
function sched(acts: Act[], rels: Relationship[] = [], x: Extra = {}): Schedule {
  return {
    project: { id: "P", name: "P", start: "2027-03-01", defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "retainedLogic", ...x.project },
    calendars: [C5, C4, C6], wbs: x.wbs ?? [{ id: "W", code: "W", name: "W", seq: 1 }], activities: acts.map(act), relationships: rels,
    resources: x.resources ?? [], assignments: x.assignments ?? [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
  };
}
const by = (s: Schedule) => {
  expect(validateSchedule(s)).toEqual([]);
  return new Map(cpm(s).activities.map((a) => [a.id, a]));
};
const dates = (a: ActivityDates | undefined) => a && [a.earlyStart, a.earlyFinish, a.lateStart, a.lateFinish, a.totalFloat];

describe("level of effort", () => {
  it("spans from the start of the activity linked to its start to the finish of the one linked to its finish", () => {
    const s = sched(
      [{ id: "A", originalDuration: 5 }, { id: "B", originalDuration: 5 }, { id: "L", type: "levelOfEffort" }],
      [link("A", "B"), link("A", "L", "SS"), link("B", "L", "FF")],
    );
    const m = by(s);
    expect(dates(m.get("L"))).toEqual(["2027-03-01", "2027-03-12", "2027-03-01", "2027-03-12", 0]);
    expect(m.get("L")!.drivenBy).toEqual(["A SS 0"]);
  });

  it("drives nothing: its own duration and its links out leave the successor and the finish where they are", () => {
    const acts: Act[] = [{ id: "A", originalDuration: 5 }, { id: "C", originalDuration: 3 }];
    const without = cpm(sched(acts, [link("A", "C")]));
    const s = sched([...acts, { id: "L", type: "levelOfEffort", originalDuration: 30 }], [link("A", "C"), link("A", "L", "SS"), link("L", "C")]);
    const m = by(s);
    // L finishes at the end of the last workday before C starts.
    expect(dates(m.get("L"))).toEqual(["2027-03-01", "2027-03-05", "2027-03-01", "2027-03-05", 0]);
    expect(dates(m.get("C"))).toEqual(dates(without.activities.find((a) => a.id === "C")));
    expect(cpm(s).earlyFinish).toBe(without.earlyFinish);
    const lc = floatAnalysis(s).links.find((l) => l.predId === "L")!;
    expect([lc.freeFloat, lc.totalFloat, lc.driving]).toEqual([null, null, false]);
  });

  it("moves its start by the lag of the link to its start", () => {
    const s = sched(
      [{ id: "A", originalDuration: 5 }, { id: "L", type: "levelOfEffort" }],
      [link("A", "L", "SS", 2), link("A", "L", "FF")],
    );
    expect(dates(by(s).get("L"))).toEqual(["2027-03-03", "2027-03-05", "2027-03-03", "2027-03-05", 0]);
  });

  it("takes its late dates from the late dates of the activities it is linked to", () => {
    const s = sched(
      [{ id: "A", originalDuration: 5 }, { id: "B", originalDuration: 2 }, { id: "C", originalDuration: 10 }, { id: "L", type: "levelOfEffort" }],
      [link("A", "B"), link("A", "L", "SS"), link("B", "L", "FF")],
    );
    expect(dates(by(s).get("L"))).toEqual(["2027-03-01", "2027-03-09", "2027-03-04", "2027-03-12", 3]);
  });

  it("with no links runs its own duration from the project start and does not set the project finish", () => {
    const s = sched([{ id: "A", originalDuration: 2 }, { id: "L", type: "levelOfEffort", originalDuration: 4 }]);
    const m = by(s);
    expect([m.get("L")!.earlyStart, m.get("L")!.earlyFinish]).toEqual(["2027-03-01", "2027-03-04"]);
    expect(m.get("L")!.drivenBy).toEqual(["project start"]);
    expect(cpm(s).earlyFinish).toBe("2027-03-02");
    expect(floatAnalysis(s).longestPath).toEqual(["A"]);
  });

  it("once under way runs from the data date, and its links are never out of sequence", () => {
    const s = sched(
      [{ id: "P", originalDuration: 2 }, { id: "L", type: "levelOfEffort", originalDuration: 5, remainingDuration: 2, actualStart: "2027-03-01" }],
      [link("P", "L")], { project: { dataDate: "2027-03-03" } },
    );
    const m = by(s);
    // P runs 2027-03-03 to 03-04, so the link asks for the start of 03-05; no link reaches the finish end, so the two
    // days left run on from there.
    expect(m.get("L")!.status).toBe("inProgress");
    expect([m.get("L")!.earlyStart, m.get("L")!.earlyFinish]).toEqual(["2027-03-05", "2027-03-08"]);
    expect(m.get("L")!.drivenBy).toEqual(["P FS 0"]);
    expect(cpm(s).outOfSequence).toEqual([]);
    const early = sched(
      [{ id: "A", originalDuration: 5, remainingDuration: 3, actualStart: "2027-03-01" }, { id: "L", type: "levelOfEffort", actualStart: "2027-03-01" }],
      [link("A", "L", "SS"), link("A", "L", "FF")], { project: { dataDate: "2027-03-03" } },
    );
    const e = by(early).get("L")!;
    expect([e.earlyStart, e.earlyFinish, e.drivenBy]).toEqual(["2027-03-03", "2027-03-05", ["data date"]]);
  });
});

describe("WBS summary", () => {
  const wbs: WbsNode[] = [
    { id: "W", code: "W", name: "W", seq: 1 },
    { id: "W1", code: "W.1", name: "W1", parentId: "W", seq: 1 },
    { id: "W2", code: "W.1.1", name: "W2", parentId: "W1", seq: 1 },
    { id: "W3", code: "W.2", name: "W3", parentId: "W", seq: 2 },
  ];
  const acts: Act[] = [
    { id: "A", wbsId: "W1", originalDuration: 5 }, { id: "B", wbsId: "W2", originalDuration: 2 },
    { id: "C", wbsId: "W3", originalDuration: 10 },
  ];
  const rels = [link("A", "B")];

  it("spans the activities of its element and the elements under it, early from early and late from late", () => {
    const s = sched([...acts, { id: "S", wbsId: "W1", type: "wbsSummary" }], rels, { wbs });
    const m = by(s);
    expect(dates(m.get("S"))).toEqual(["2027-03-01", "2027-03-09", "2027-03-04", "2027-03-12", 3]);
    expect(m.get("S")!.drivenBy).toEqual(["A"]);
  });

  it("at the top element spans the whole job and stays off the longest path", () => {
    const s = sched([...acts, { id: "S", wbsId: "W", type: "wbsSummary" }, { id: "S1", wbsId: "W1", type: "wbsSummary" }], rels, { wbs });
    const m = by(s);
    expect(dates(m.get("S"))).toEqual(["2027-03-01", "2027-03-12", "2027-03-01", "2027-03-12", 0]);
    expect(m.get("S")!.drivenBy).toEqual(["A", "C"]);
    expect(floatAnalysis(s).longestPath).toEqual(["C"]);
  });

  it("holds a level of effort in its element", () => {
    const s = sched(
      [...acts, { id: "L", wbsId: "W2", type: "levelOfEffort" }, { id: "S", wbsId: "W1", type: "wbsSummary" }],
      [...rels, link("A", "L", "SS"), link("C", "L", "FF")], { wbs },
    );
    // L runs to C's finish, so S does; its late start is A's (and L's, which follows A).
    expect(dates(by(s).get("S"))).toEqual(["2027-03-01", "2027-03-12", "2027-03-04", "2027-03-12", 0]);
  });

  it("leaves complete activities out, and with none open runs its own duration from the data date", () => {
    const s = sched(
      [{ id: "A", wbsId: "W1", originalDuration: 5, actualStart: "2027-03-01", actualFinish: "2027-03-05" },
        { id: "C", wbsId: "W3", originalDuration: 10 }, { id: "S", wbsId: "W1", type: "wbsSummary", originalDuration: 3 }],
      [], { wbs, project: { dataDate: "2027-03-08" } },
    );
    const m = by(s);
    expect([m.get("S")!.earlyStart, m.get("S")!.earlyFinish, m.get("S")!.drivenBy]).toEqual(["2027-03-08", "2027-03-10", ["data date"]]);
  });
});

describe("resource dependent", () => {
  const rd = (assignments: Assignment[], type: Activity["type"] = "resourceDependent", extra: Act[] = []) => sched(
    [{ id: "R", type, originalDuration: 5 }, ...extra], [],
    { resources: [res("CR", "C4"), res("SX", "C6"), res("NO")], assignments },
  );

  it("follows the calendar of its driving assignment's resource", () => {
    expect(dates(by(rd([asg("X1", "R", "CR")])).get("R"))).toEqual(["2027-03-01", "2027-03-08", "2027-03-01", "2027-03-08", 0]);
    expect(dates(by(rd([asg("X1", "R", "CR", true)])).get("R"))).toEqual(["2027-03-01", "2027-03-08", "2027-03-01", "2027-03-08", 0]);
  });

  it("keeps its own calendar when the assignment does not drive, the resource has no calendar, or it is a task", () => {
    const own = ["2027-03-01", "2027-03-05", "2027-03-01", "2027-03-05", 0];
    expect(dates(by(rd([asg("X1", "R", "CR", false)])).get("R"))).toEqual(own);
    expect(dates(by(rd([asg("X1", "R", "NO")])).get("R"))).toEqual(own);
    expect(dates(by(rd([asg("X1", "R", "CR")], "task")).get("R"))).toEqual(own);
    expect(dates(by(rd([])).get("R"))).toEqual(own);
  });

  it("with several driving resources takes the calendar giving the latest finish", () => {
    const s = rd([asg("X1", "R", "SX"), asg("X2", "R", "CR")]);
    expect(drivingCalendars(s, "R")).toEqual(["C6", "C4"]);
    expect(by(s).get("R")!.earlyFinish).toBe("2027-03-08");
    expect(by(rd([asg("X1", "R", "SX"), asg("X2", "R", "CR", false)])).get("R")!.earlyFinish).toBe("2027-03-05");
  });

  it("counts its float on the resource calendar", () => {
    // T runs to Friday 2027-03-12; R may finish on Thursday 03-11 at the latest, three of its workdays after 03-08,
    // and five of its workdays back from there start on Thursday 03-04. On its own calendar the float would be four.
    const m = by(rd([asg("X1", "R", "CR")], "resourceDependent", [{ id: "T", originalDuration: 10 }]));
    expect(dates(m.get("R"))).toEqual(["2027-03-01", "2027-03-08", "2027-03-04", "2027-03-11", 3]);
  });

  it("rejects a driving flag that is not true or false", () => {
    const s = rd([{ ...asg("X1", "R", "CR"), driving: "Y" as unknown as boolean }]);
    expect(validateSchedule(s).map((e) => [e.code, e.path])).toEqual([["badValue", "assignments[X1].driving"]]);
  });
});

describe("driving flag in the files", () => {
  const flagged = () => sched(
    [{ id: "R", type: "resourceDependent", originalDuration: 5 }, { id: "Q", type: "resourceDependent", originalDuration: 5 }], [],
    { resources: [res("CR", "C4"), res("SX", "C6")], assignments: [asg("1", "R", "CR", false), asg("2", "R", "SX", true), asg("3", "Q", "CR")] },
  );
  const flags = (s: Schedule) => s.assignments.map((a) => [a.activityId, a.resourceId, a.driving]).sort();
  const want = [["Q", "CR", undefined], ["R", "CR", false], ["R", "SX", true]];

  it("XER writes and reads drive activity dates, Y, N or empty", () => {
    const w = writeXer(flagged());
    expect(w.text).toContain("rollup_dates_flag");
    const r = readXer(w.text);
    expect(flags(r.schedule!)).toEqual(want);
    expect(cpm(r.schedule!).activities.map(dates)).toEqual(cpm(flagged()).activities.map(dates));
  });

  it("XER adds the column only when needed, and turns an assignment off in an existing file", () => {
    expect(writeXer({ ...flagged(), assignments: flagged().assignments.map(({ driving: _, ...a }) => a) }).text).not.toContain("rollup_dates_flag");
    const base = readXer(pump);
    const s = structuredClone(base.schedule!);
    const before = cpm(s).activities.find((a) => a.id === "A1050")!;
    s.assignments.find((a) => a.id === "600")!.driving = false;
    const back = readXer(writeXer(s, { base }).text);
    expect(back.schedule!.assignments.find((a) => a.id === "600")!.driving).toBe(false);
    // The crane works Monday to Thursday; off its calendar the wet well walls finish sooner.
    expect(cpm(back.schedule!).activities.find((a) => a.id === "A1050")!.earlyFinish! < before.earlyFinish!).toBe(true);
  });

  it("P6 XML writes and reads DrivingActivityDatesFlag", () => {
    const w = writeP6Xml(flagged());
    expect(w.text).toContain("<DrivingActivityDatesFlag>false</DrivingActivityDatesFlag>");
    expect(w.text).toContain("<DrivingActivityDatesFlag>true</DrivingActivityDatesFlag>");
    const r = readP6Xml(w.text);
    expect(flags(r.schedule!)).toEqual(want);
    expect(writeP6Xml(r.schedule!, { base: r }).text).toBe(w.text);
    const off = structuredClone(r.schedule!);
    for (const a of off.assignments) delete a.driving;
    expect(writeP6Xml(off, { base: r }).text).not.toContain("DrivingActivityDatesFlag");
  });

  it("Project XML reports an assignment that does not drive as not held", () => {
    const w = writeMspdi(flagged());
    const where = w.issues.filter((i) => i.code === "notHeld").map((i) => i.where);
    expect(where).toContain("assignments[1].driving");
    expect(where).not.toContain("assignments[2].driving");
  });
});
