import { describe, expect, it } from "vitest";
import { linkedCosts, loading, spreadByCurve, spreadEvenly } from "../src/engine/loading";
import type { Activity, Assignment, Calendar, Resource, ResourceCurve, Role, Schedule } from "../src/engine/model";
import { validateSchedule } from "../src/engine/model";
import { readXer, writeXer } from "../src/formats/xer";
import { readP6Xml, writeP6Xml } from "../src/formats/p6xml";
import { writeMspdi } from "../src/formats/mspdi";
import pump from "./fixtures/xer/pump-station.xer?raw";
import culvert from "./fixtures/p6xml/culvert.xml?raw";

// 2027-03-01 is a Monday. C5 works Monday to Friday. Money is integer cents; units are hours.
const C5: Calendar = { id: "C5", name: "Five", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [] };
const CREW: Resource = { id: "CREW", name: "Crew", type: "labor", unitsPerDay: 8, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 1_000 }] };
const FLAT = Array.from({ length: 21 }, () => 5);
// Falls in a straight line from 20 at the start to 0 at the finish: the share done by x of the span is 2x - x².
const DOWN = Array.from({ length: 21 }, (_, i) => 20 - i);
const CURVES: ResourceCurve[] = [{ id: "7", name: "Front loaded", values: DOWN }];
const ROLES: Role[] = [{ id: "TRADES", name: "Trades" }, { id: "CARP", name: "Carpenter", parentId: "TRADES" }];

const act = (a: Partial<Activity> & { id: string }): Activity => ({
  name: a.id, wbsId: "W", calendarId: "C5", type: "task", durationType: "fixedDurationAndUnits",
  percentCompleteType: "duration", originalDuration: 8, percentComplete: 0, ...a,
});
const asg = (a: Partial<Assignment> & { id: string }): Assignment => ({
  activityId: "A", resourceId: "CREW", budgetedUnits: 40, actualUnits: 0, remainingUnits: 40,
  budgetedCost: 100_000, actualCost: 0, remainingCost: 100_000, ...a,
});
function sched(x: { acts?: Activity[]; assignments?: Assignment[]; dataDate?: string } = {}): Schedule {
  const s: Schedule = {
    project: { id: "P", name: "P", start: "2027-03-01", defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "retainedLogic", ...(x.dataDate ? { dataDate: x.dataDate } : {}) },
    calendars: [C5], wbs: [{ id: "W", code: "P", name: "P", seq: 0 }], activities: x.acts ?? [act({ id: "A" })], relationships: [],
    resources: [CREW], roles: ROLES, curves: CURVES, assignments: x.assignments ?? [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
  };
  expect(validateSchedule(s)).toEqual([]);
  return s;
}
// Weeks from Monday: the first holds Monday 1 to Friday 5 March, the second Monday 8 to Wednesday 10.
const weeks = (s: Schedule) => loading(s, { period: "week" });

describe("spreading by a curve", () => {
  it("takes the area under the line through the points: 1000 over four days of a falling curve", () => {
    // Shares done by 1/4, 1/2, 3/4: 0.4375, 0.75, 0.9375.
    expect(spreadByCurve(1_000, DOWN, 4)).toEqual([437, 313, 187, 63]);
  });

  it("spreads a flat curve as evenly as an even spread", () => {
    for (const n of [1, 3, 7, 22]) expect(spreadByCurve(1_001, FLAT, n)).toEqual(spreadEvenly(1_001, n));
  });

  it("spreads over the tail of a span by the part of the curve the tail covers", () => {
    // From 1/2 to 1 of the falling curve: 3/4 of that area falls in the first of the two days.
    expect(spreadByCurve(100, DOWN, 4, 2)).toEqual([75, 25]);
  });

  it("spreads evenly where the part of the curve holds no area", () => {
    const early = [1, ...Array.from({ length: 20 }, () => 0)];
    expect(spreadByCurve(10, early, 4, 2)).toEqual([5, 5]);
  });

  it("loses no cent and gives no day a negative amount", () => {
    const bell = [0, 1, 2.5, 4, 6, 8, 9.5, 10, 9.5, 8, 6, 8, 9.5, 10, 9.5, 8, 6, 4, 2.5, 1, 0];
    for (const [total, n] of [[1_001, 3], [99_999, 17], [7, 30], [-500, 6]] as const) {
      const parts = spreadByCurve(total, bell, n);
      expect(parts).toHaveLength(n);
      expect(parts.reduce((t, p) => t + p, 0)).toBe(total);
      if (total > 0) expect(parts.every((p) => p >= 0)).toBe(true);
    }
  });

  it("rejects a curve of the wrong length, a negative point and a start outside the span", () => {
    expect(() => spreadByCurve(10, FLAT.slice(1), 4)).toThrow(RangeError);
    expect(() => spreadByCurve(10, [-1, ...FLAT.slice(1)], 4)).toThrow(RangeError);
    expect(() => spreadByCurve(10, FLAT, 4, 4)).toThrow(RangeError);
    expect(() => spreadByCurve(1.5, FLAT, 4)).toThrow(RangeError);
  });
});

describe("resource curves in the loading", () => {
  it("spreads budgeted units and cost by the curve on a fixed duration type", () => {
    // Five of eight days fall in the first week: 2(5/8) - (5/8)² = 0.859375 of the work.
    const r = weeks(sched({ assignments: [asg({ id: "1", curveId: "7" })] }));
    expect(r.periods.map((p) => p.cost.budgeted)).toEqual([85_937, 14_063]);
    expect(r.periods.map((p) => p.hours.budgeted)).toEqual([34.375, 5.625]);
    expect(r.totalCost.budgeted).toBe(100_000);
  });

  it("uses the curve on fixed duration and units per time as well", () => {
    const r = weeks(sched({ acts: [act({ id: "A", durationType: "fixedDurationAndUnitsPerTime" })], assignments: [asg({ id: "1", curveId: "7" })] }));
    expect(r.periods.map((p) => p.cost.budgeted)).toEqual([85_937, 14_063]);
  });

  it("holds the curve but spreads evenly on the two fixed units types", () => {
    for (const durationType of ["fixedUnits", "fixedUnitsPerTime"] as const) {
      const r = weeks(sched({ acts: [act({ id: "A", durationType })], assignments: [asg({ id: "1", curveId: "7" })] }));
      expect(r.periods.map((p) => p.cost.budgeted)).toEqual([62_500, 37_500]);
    }
  });

  it("spreads remaining amounts by the part of the curve the remaining days cover, and actuals evenly", () => {
    // Started Monday 1 March, data date Thursday 4: remaining work runs Thursday 4 to Wednesday 10, days 4 to 8 of 8.
    // The curve from 3/8 to 1 holds 3.90625 of 10; days 4 and 5 hold 2.5 of it, so 64% falls in the first week.
    const started = act({ id: "A", actualStart: "2027-03-01", remainingDuration: 5, percentComplete: 37.5 });
    const a = asg({ id: "1", curveId: "7", actualUnits: 15, remainingUnits: 25, actualCost: 3_000, remainingCost: 10_000 });
    const r = weeks(sched({ acts: [started], assignments: [a], dataDate: "2027-03-04" }));
    expect(r.periods.map((p) => p.cost.remaining)).toEqual([6_400, 3_600]);
    expect(r.periods.map((p) => p.cost.actual)).toEqual([3_000, 0]);
    expect(r.periods.map((p) => p.cost.budgeted)).toEqual([85_937, 14_063]);
    const even = weeks(sched({ acts: [{ ...started, durationType: "fixedUnits" }], assignments: [a], dataDate: "2027-03-04" }));
    expect(even.periods.map((p) => p.cost.remaining)).toEqual([4_000, 6_000]);
  });

  it("prices linked units day by day as the curve spreads them, with no cent lost", () => {
    const s = sched({ assignments: [asg({ id: "1", curveId: "7", costLinked: true })] });
    expect(linkedCosts(s)).toEqual([{ assignmentId: "1", budgetedCost: 40_000, actualCost: 0, remainingCost: 40_000 }]);
    // 34.375 hours at $10 in the first week.
    expect(weeks(s).periods.map((p) => p.cost.budgeted)).toEqual([34_375, 5_625]);
  });
});

describe("roles", () => {
  it("counts a role-only assignment's units as hours and keeps its held costs", () => {
    const s = sched({ assignments: [asg({ id: "1", resourceId: undefined, roleId: "CARP", costLinked: true, budgetedCost: 5_000, remainingCost: 5_000 })] });
    delete s.assignments[0]!.resourceId;
    expect(validateSchedule(s)).toEqual([]);
    const r = weeks(s);
    expect(r.totalHours.budgeted).toBe(40);
    expect(r.totalCost.budgeted).toBe(5_000);
    expect(r.resources).toEqual([]);
    expect(linkedCosts(s)).toEqual([]);
  });

  it("holds a role beside a resource on one assignment", () => {
    const r = weeks(sched({ assignments: [asg({ id: "1", roleId: "CARP" })] }));
    expect(r.resources.map((x) => x.resourceId)).toEqual(["CREW"]);
  });

  it("rejects an assignment with neither resource nor role, unknown roles and curves, bad curves and a role loop", () => {
    const s = sched();
    const bare = asg({ id: "1" });
    delete bare.resourceId;
    s.assignments = [bare, asg({ id: "2", roleId: "NONE", curveId: "99" })];
    s.curves = [...CURVES, { id: "8", name: "Short", values: FLAT.slice(1) }, { id: "9", name: "Flat zero", values: FLAT.map(() => 0) },
      { id: "10", name: "Below", values: [-1, ...FLAT.slice(1)] }];
    s.roles = [{ id: "X", name: "X", parentId: "Y" }, { id: "Y", name: "Y", parentId: "X" }];
    expect(validateSchedule(s).map((e) => `${e.code} ${e.path}`)).toEqual([
      "unknownRef assignments[1].resourceId",
      "unknownRef assignments[2].curveId",
      "unknownRef assignments[2].roleId",
      "badCurve curves[10].values",
      "badCurve curves[8].values",
      "badCurve curves[9].values",
      "cycle roles[X].parentId",
      "cycle roles[Y].parentId",
    ]);
  });
});

// A role table for the pump station file: role 9, which its third assignment names with no resource.
const pumpWithRoles = pump.replace("%T\tTASKRSRC\r\n",
  "%T\tROLES\r\n%F\trole_id\tparent_role_id\tseq_num\trole_name\trole_short_name\r\n%R\t8\t\t1\tTrades\tTRADES\r\n%R\t9\t8\t2\tCarpenter\tCARP\r\n%T\tTASKRSRC\r\n");

describe("roles and curves in XER", () => {
  it("reads roles and a role-only assignment, and writes the file back byte for byte", () => {
    expect(pumpWithRoles).not.toBe(pump);
    const r = readXer(pumpWithRoles);
    expect(r.schedule!.roles).toEqual([{ id: "CARP", name: "Carpenter", parentId: "TRADES" }, { id: "TRADES", name: "Trades" }]);
    const a = r.schedule!.assignments.find((x) => x.id === "602")!;
    expect(a.roleId).toBe("CARP");
    expect(a.resourceId).toBeUndefined();
    expect(r.issues.map((i) => i.code)).not.toContain("unreadAssignment");
    expect(r.keys.roles).toEqual({ CARP: "9", TRADES: "8" });
    expect(writeXer(r.schedule!, { base: { file: r.file, keys: r.keys } }).text).toBe(pumpWithRoles);
  });

  it("keeps a role-only row it cannot read in the file, as before", () => {
    const r = readXer(pump);
    expect(r.schedule!.roles).toBeUndefined();
    expect(r.issues.find((i) => i.code === "unreadAssignment")!.where).toBe("TASKRSRC[602]");
  });

  it("writes curves and the assignments' curves and roles into the file it was read from and reads them back", () => {
    const r = readXer(pumpWithRoles);
    const s = structuredClone(r.schedule!);
    s.curves = CURVES;
    s.assignments.find((x) => x.id === "600")!.curveId = "7";
    s.assignments.find((x) => x.id === "601")!.roleId = "TRADES";
    const w = writeXer(s, { base: { file: r.file, keys: r.keys } });
    expect(w.text).toContain("%F\tcurv_id\tcurv_name\tpct_usage_0\tpct_usage_1");
    expect(w.text).toContain("\r\n%T\tRSRCCURVDATA\r\n");
    const back = readXer(w.text);
    expect(back.schedule!.curves).toEqual(CURVES);
    expect(back.schedule!.assignments).toEqual(s.assignments);
    expect(back.schedule!.roles).toEqual(s.roles);
  });

  it("writes a new file with roles, curves and a role-only assignment, and reads it back", () => {
    const s = sched({ assignments: [asg({ id: "1", curveId: "7", roleId: "CARP" }), asg({ id: "2", roleId: "CARP" })] });
    delete s.assignments[1]!.resourceId;
    const w = writeXer(s);
    expect(w.issues).toEqual([]);
    const tables = [...w.text.matchAll(/%T\t(\w+)/g)].map((m) => m[1]);
    expect(tables.indexOf("ROLES")).toBeLessThan(tables.indexOf("RSRC"));
    expect(tables.indexOf("RSRCCURVDATA")).toBeLessThan(tables.indexOf("TASKRSRC"));
    const back = readXer(w.text).schedule!;
    expect(back.roles).toEqual(ROLES.slice().reverse());
    expect(back.curves).toEqual([{ ...CURVES[0]!, id: w.keys.curves["7"]! }]);
    expect(back.assignments.map((a) => [a.resourceId, a.roleId, a.curveId])).toEqual([["CREW", "CARP", w.keys.curves["7"]], [undefined, "CARP", undefined]]);
  });

  it("drops a role and a curve the model no longer holds, with the references to them", () => {
    const r = readXer(writeXer(sched({ assignments: [asg({ id: "1", curveId: "7", roleId: "CARP" })] })).text);
    const s = structuredClone(r.schedule!);
    s.roles = [{ id: "TRADES", name: "Trades" }];
    delete s.curves;
    delete s.assignments[0]!.roleId;
    delete s.assignments[0]!.curveId;
    const w = writeXer(s, { base: { file: r.file, keys: r.keys } });
    expect(w.text).not.toContain("Carpenter");
    expect(w.text).not.toContain("Front loaded");
    const back = readXer(w.text);
    expect(back.issues).toEqual([]);
    expect(back.schedule!.assignments).toEqual(s.assignments);
    expect(back.schedule!.roles).toEqual(s.roles);
  });

  it("adds no role or curve table or column for a schedule that holds none", () => {
    const s = sched({ assignments: [asg({ id: "1" })] });
    delete s.roles;
    delete s.curves;
    const w = writeXer(s);
    for (const t of ["ROLES", "RSRCCURVDATA", "role_id", "curv_id"]) expect(w.text).not.toContain(t);
  });
});

// A role for the culvert file: ObjectId 50, which its last assignment names with no resource.
const culvertWithRole = culvert.replace("  <Resource>", "  <Role>\n    <Id>CARP</Id>\n    <Name>Carpenter</Name>\n    <ObjectId>50</ObjectId>\n  </Role>\n  <Resource>");

describe("roles and curves in P6 XML", () => {
  it("reads a role and a role-only assignment, and writes the file back byte for byte", () => {
    expect(culvertWithRole).not.toBe(culvert);
    const r = readP6Xml(culvertWithRole);
    expect(r.schedule!.roles).toEqual([{ id: "CARP", name: "Carpenter" }]);
    const a = r.schedule!.assignments.find((x) => x.id === "904")!;
    expect([a.resourceId, a.roleId, a.budgetedUnits]).toEqual([undefined, "CARP", 50]);
    expect(r.issues.map((i) => i.code)).not.toContain("unreadAssignment");
    expect(writeP6Xml(r.schedule!, { base: r }).text).toBe(culvertWithRole);
  });

  it("writes a curve, a parent role and the assignments' curves into the file it was read from and reads them back", () => {
    const r = readP6Xml(culvertWithRole);
    const s = structuredClone(r.schedule!);
    s.roles = [{ id: "CARP", name: "Carpenter", parentId: "TRADES" }, { id: "TRADES", name: "Trades" }];
    s.curves = CURVES;
    s.assignments.find((x) => x.id === "904")!.curveId = "7";
    const w = writeP6Xml(s, { base: r });
    expect(w.text).toContain("<ResourceCurveObjectId>7</ResourceCurveObjectId>");
    expect(w.text).toContain("<Value100>0</Value100>");
    const back = readP6Xml(w.text);
    expect(back.schedule!.roles).toEqual(s.roles);
    expect(back.schedule!.curves).toEqual(CURVES);
    expect(back.schedule!.assignments).toEqual(s.assignments);
    // Root order from the schema: curves and roles before resources.
    const at = (t: string) => w.text.indexOf(t);
    expect(at("<ResourceCurve>")).toBeLessThan(at("<Role>"));
    expect(at("<Role>")).toBeLessThan(at("<Resource>"));
  });

  it("writes a new file with roles, curves and a role-only assignment, and reads it back", () => {
    const s = sched({ assignments: [asg({ id: "1", curveId: "7", roleId: "CARP" }), asg({ id: "2", roleId: "CARP" })] });
    delete s.assignments[1]!.resourceId;
    const w = writeP6Xml(s);
    expect(w.issues).toEqual([]);
    const back = readP6Xml(w.text).schedule!;
    expect(back.roles).toEqual(ROLES.slice().reverse());
    expect(back.curves).toEqual(CURVES);
    expect(back.assignments.map((a) => [a.resourceId, a.roleId, a.curveId])).toEqual([["CREW", "CARP", "7"], [undefined, "CARP", undefined]]);
  });

  it("drops a role and a curve the model no longer holds", () => {
    const r = readP6Xml(writeP6Xml(sched({ assignments: [asg({ id: "1", curveId: "7", roleId: "CARP" })] })).text);
    const s = structuredClone(r.schedule!);
    s.roles = [{ id: "TRADES", name: "Trades" }];
    delete s.curves;
    delete s.assignments[0]!.roleId;
    delete s.assignments[0]!.curveId;
    const w = writeP6Xml(s, { base: r });
    for (const t of ["<ResourceCurve>", "Carpenter", "RoleObjectId", "ResourceCurveObjectId"]) expect(w.text).not.toContain(t);
    expect(readP6Xml(w.text).schedule!.roles).toEqual([{ id: "TRADES", name: "Trades" }]);
  });
});

describe("roles and curves in Project XML", () => {
  it("reports roles, role-only assignments and curves as not held", () => {
    const s = sched({ assignments: [asg({ id: "1", curveId: "7", roleId: "CARP" }), asg({ id: "2", roleId: "CARP" })] });
    delete s.assignments[1]!.resourceId;
    const w = writeMspdi(s);
    expect(w.issues.filter((i) => i.code === "notHeld").map((i) => i.where)).toEqual([
      "assignments[1].curveId", "assignments[1].roleId", "assignments[2].roleId", "curves", "roles",
    ]);
  });
});
