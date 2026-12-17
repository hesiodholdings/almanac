import { describe, expect, it } from "vitest";
import { linkedCosts, loading, priceDays, priceOn, withLinkedCosts } from "../src/engine/loading";
import type { Activity, Assignment, Calendar, Expense, Resource, Schedule } from "../src/engine/model";
import { validateSchedule } from "../src/engine/model";
import { readXer, writeXer } from "../src/formats/xer";
import { readP6Xml, writeP6Xml } from "../src/formats/p6xml";
import { writeMspdi } from "../src/formats/mspdi";
import pump from "./fixtures/xer/pump-station.xer?raw";
import culvert from "./fixtures/p6xml/culvert.xml?raw";

// 2027-03-01 is a Monday. C5 works Monday to Friday. All money is integer cents; units are hours.
const C5: Calendar = { id: "C5", name: "Five", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [] };
// $10.00 an hour from the start, $30.00 from Wednesday 3 March; second prices $12.00 and $36.00.
const CREW: Resource = {
  id: "CREW", name: "Crew", type: "labor", unitsPerDay: 8,
  rates: [
    { effectiveDate: "2027-03-03", centsPerUnit: 3_000, centsPerUnit2: 3_600 },
    { effectiveDate: "2027-01-01", centsPerUnit: 1_000, centsPerUnit2: 1_200 },
  ],
};
const act = (a: Partial<Activity> & { id: string }): Activity => ({
  name: a.id, wbsId: "W", calendarId: "C5", type: "task", durationType: "fixedDurationAndUnits",
  percentCompleteType: "duration", originalDuration: 3, percentComplete: 0, ...a,
});
const asg = (a: Partial<Assignment> & { id: string }): Assignment => ({
  activityId: "A", resourceId: "CREW", budgetedUnits: 24, actualUnits: 0, remainingUnits: 24,
  budgetedCost: 1, actualCost: 0, remainingCost: 1, ...a,
});
const exp = (e: Partial<Expense> & { id: string }): Expense => ({
  activityId: "A", name: e.id, budgetedCost: 30_000, actualCost: 0, remainingCost: 30_000, ...e,
});
function sched(x: { acts?: Activity[]; assignments?: Assignment[]; expenses?: Expense[]; dataDate?: string } = {}): Schedule {
  const s: Schedule = {
    project: { id: "P", name: "P", start: "2027-03-01", defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "retainedLogic", ...(x.dataDate ? { dataDate: x.dataDate } : {}) },
    calendars: [C5], wbs: [{ id: "W", code: "W", name: "W", seq: 1 }], activities: x.acts ?? [act({ id: "A" })], relationships: [],
    resources: [CREW], assignments: x.assignments ?? [], costAccounts: [], expenses: x.expenses ?? [], codeTypes: [], codeAssignments: [],
  };
  expect(validateSchedule(s)).toEqual([]);
  return s;
}
const days = (s: Schedule) => loading(s, { period: "week" });

describe("the price in effect on a day", () => {
  it("takes the rate with the latest effective date on or before the day, whatever order the rates are in", () => {
    expect(priceOn(CREW, "2027-03-02")).toBe(1_000);
    expect(priceOn(CREW, "2027-03-03")).toBe(3_000);
    expect(priceOn(CREW, "2028-01-01")).toBe(3_000);
  });

  it("takes the price the rate type names, and 0 when the rate does not hold it", () => {
    expect(priceOn(CREW, "2027-03-02", 2)).toBe(1_200);
    expect(priceOn(CREW, "2027-03-04", 2)).toBe(3_600);
    expect(priceOn(CREW, "2027-03-04", 5)).toBe(0);
  });

  it("takes the earliest rate before the first effective date, and 0 with no rate", () => {
    expect(priceOn(CREW, "2026-06-01")).toBe(1_000);
    expect(priceOn({ rates: [] }, "2027-03-01")).toBe(0);
  });

  it("prices each day so the days add up to the rounded total", () => {
    // 1.333, 1.333 and 1.334 hours at 1001 cents: running totals 1334.333, 2668.666 and 4004 round to 1334, 2669, 4004.
    expect(priceDays([1_333, 1_333, 1_334], [1_001, 1_001, 1_001])).toEqual([1_334, 1_335, 1_335]);
    expect(priceDays([500], [1])).toEqual([1]);
    expect(priceDays([], [])).toEqual([]);
    expect(() => priceDays([1], [])).toThrow(RangeError);
  });
});

describe("costs linked to units", () => {
  it("prices units on each day at the price in effect: 16 hours at $10 and 8 at $30 make $400", () => {
    const s = sched({ assignments: [asg({ id: "1", costLinked: true })] });
    expect(linkedCosts(s)).toEqual([{ assignmentId: "1", budgetedCost: 40_000, actualCost: 0, remainingCost: 40_000 }]);
    const r = days(s);
    expect(r.totalCost).toEqual({ budgeted: 40_000, actual: 0, remaining: 40_000 });
    expect(r.resources[0]!.totalCost).toEqual({ budgeted: 40_000, actual: 0, remaining: 40_000 });
  });

  it("uses the assignment's rate type", () => {
    const s = sched({ assignments: [asg({ id: "1", costLinked: true, rateType: 2 })] });
    expect(linkedCosts(s)[0]!.budgetedCost).toBe(16 * 1_200 + 8 * 3_600);
  });

  it("prices actual units over the actual dates and remaining units over the remaining dates", () => {
    // Started Monday, data date Wednesday: 8 actual hours on Monday and Tuesday; 16 remaining Wednesday and Thursday;
    // the 24 budgeted spread Monday to Thursday, 6 a day.
    const s = sched({
      dataDate: "2027-03-03",
      acts: [act({ id: "A", actualStart: "2027-03-01", remainingDuration: 2, percentComplete: 33 })],
      assignments: [asg({ id: "1", costLinked: true, budgetedUnits: 24, actualUnits: 8, remainingUnits: 16 })],
    });
    expect(linkedCosts(s)).toEqual([{ assignmentId: "1", budgetedCost: 12 * 1_000 + 12 * 3_000, actualCost: 8 * 1_000, remainingCost: 16 * 3_000 }]);
  });

  it("leaves unlinked assignments at their held costs and sets linked ones from their units", () => {
    const s = sched({ assignments: [asg({ id: "1", costLinked: true }), asg({ id: "2", budgetedCost: 777, remainingCost: 777 }), asg({ id: "3", costLinked: false, budgetedCost: 5, remainingCost: 5 })] });
    expect(linkedCosts(s).map((c) => c.assignmentId)).toEqual(["1"]);
    expect(days(s).totalCost.budgeted).toBe(40_000 + 777 + 5);
    const t = withLinkedCosts(s);
    expect(t.assignments.map((a) => [a.id, a.budgetedCost, a.remainingCost])).toEqual([["1", 40_000, 40_000], ["2", 777, 777], ["3", 5, 5]]);
    expect(validateSchedule(t)).toEqual([]);
    expect(withLinkedCosts(sched())).toEqual(sched());
  });

  it("gives zero cost to linked work with no units", () => {
    const s = sched({ assignments: [asg({ id: "1", costLinked: true, budgetedUnits: 0, remainingUnits: 0, budgetedCost: 900, remainingCost: 900 })] });
    expect(linkedCosts(s)).toEqual([{ assignmentId: "1", budgetedCost: 0, actualCost: 0, remainingCost: 0 }]);
  });
});

describe("expense accrual", () => {
  const week = (accrual?: Expense["accrual"]) => {
    // A ten-day task over two weeks, Monday 1 March to Friday 12 March.
    const s = sched({ acts: [act({ id: "A", originalDuration: 10 })], expenses: [exp({ id: "E", ...(accrual ? { accrual } : {}) })] });
    return days(s).periods.map((p) => [p.start, p.cost.budgeted]);
  };

  it("spreads a uniform expense evenly, as when no accrual is held", () => {
    expect(week("uniform")).toEqual([["2027-03-01", 15_000], ["2027-03-08", 15_000]]);
    expect(week()).toEqual(week("uniform"));
  });

  it("puts a start expense on the first workday and an end expense on the last", () => {
    expect(week("start")).toEqual([["2027-03-01", 30_000]]);
    expect(week("end")).toEqual([["2027-03-08", 30_000]]);
  });
});

describe("validating the new fields", () => {
  it("rejects an unknown accrual, a rate type outside 1 to 5, a non-boolean link flag and a negative or part-cent price", () => {
    const s = sched({ assignments: [asg({ id: "1" })], expenses: [exp({ id: "E" })] });
    (s.expenses[0] as { accrual?: unknown }).accrual = "monthly";
    (s.assignments[0] as { rateType?: unknown }).rateType = 6;
    (s.assignments[0] as { costLinked?: unknown }).costLinked = "Y";
    s.resources = [{ ...CREW, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 1, centsPerUnit3: -1, centsPerUnit4: 1.5 }] }];
    expect(validateSchedule(s).map((e) => `${e.code} ${e.path}`)).toEqual([
      "badValue assignments[1].costLinked",
      "badValue assignments[1].rateType",
      "badValue expenses[E].accrual",
      "negative resources[CREW].rates[2027-01-01].centsPerUnit3",
      "notCents resources[CREW].rates[2027-01-01].centsPerUnit4",
    ].sort());
  });
});

const held = (s: Schedule): Schedule => ({
  ...s,
  resources: [{ ...CREW }],
  assignments: [asg({ id: "1", costLinked: true, rateType: 3 }), asg({ id: "2", costLinked: false })],
  expenses: [exp({ id: "E1", accrual: "start" }), exp({ id: "E2", accrual: "end" }), exp({ id: "E3" })],
});

describe("the files", () => {
  it("XER reads the second price, the link flag and the accrual from the pump station", () => {
    const s = readXer(pump).schedule!;
    expect(s.resources.find((r) => r.id === "CRANE")!.rates[0]).toEqual({ effectiveDate: "2027-01-01", centsPerUnit: 18_550, centsPerUnit2: 20_000 });
    expect(s.assignments.map((a) => a.costLinked)).toEqual([true, true]);
    expect(s.expenses.map((e) => e.accrual)).toEqual(["uniform"]);
  });

  it("XER writes the prices, rate types, link flags and accruals and reads them back", () => {
    const s = held(sched());
    const w = writeXer(s);
    expect(w.text).toContain("COST_PER_QTY3");
    expect(w.text).toContain("CL_Start");
    const back = readXer(w.text).schedule!;
    expect(back.resources[0]!.rates).toEqual(CREW.rates.slice().reverse());
    expect(back.assignments.map((a) => [a.costLinked, a.rateType])).toEqual([[true, 3], [false, undefined]]);
    expect(back.expenses.map((e) => e.accrual)).toEqual(["start", "end", undefined]);
  });

  it("XER adds no new column for a schedule that holds none of them", () => {
    const s = sched({ assignments: [asg({ id: "1" })], expenses: [exp({ id: "E" })] });
    s.resources = [{ ...CREW, rates: CREW.rates.map((r) => ({ effectiveDate: r.effectiveDate, centsPerUnit: r.centsPerUnit })) }];
    const w = writeXer(s);
    for (const col of ["cost_qty_link_flag", "rate_type", "cost_load_type", "cost_per_qty2"]) expect(w.text).not.toContain(col);
  });

  it("XER rewrites a changed accrual and clears a dropped second price in the file it was read from", () => {
    const r = readXer(pump);
    const s = structuredClone(r.schedule!);
    s.expenses[0]!.accrual = "end";
    delete s.resources.find((x) => x.id === "CRANE")!.rates[0]!.centsPerUnit2;
    const back = readXer(writeXer(s, { base: { file: r.file, keys: r.keys } }).text).schedule!;
    expect(back.expenses[0]!.accrual).toBe("end");
    expect(back.resources.find((x) => x.id === "CRANE")!.rates[0]).toEqual({ effectiveDate: "2027-01-01", centsPerUnit: 18_550 });
  });

  it("P6 XML reads the second price from the culvert file", () => {
    const s = readP6Xml(culvert).schedule!;
    expect(s.resources.find((r) => r.id === "LDR")!.rates).toEqual([{ effectiveDate: "2027-01-01", centsPerUnit: 9_500, centsPerUnit2: 11_000 }]);
  });

  it("P6 XML writes the prices, rate types, link flags and accruals and reads them back", () => {
    const w = writeP6Xml(held(sched()));
    expect(w.text).toContain("<RateType>Price / Unit 3</RateType>");
    expect(w.text).toContain("<AccrualType>End of Activity</AccrualType>");
    expect(w.text).toContain("<PricePerUnit2>36</PricePerUnit2>");
    const back = readP6Xml(w.text).schedule!;
    expect(back.resources[0]!.rates).toEqual(CREW.rates.slice().reverse());
    expect(back.assignments.map((a) => [a.costLinked, a.rateType])).toEqual([[true, 3], [false, undefined]]);
    expect(back.expenses.map((e) => e.accrual)).toEqual(["start", "end", undefined]);
  });

  it("Project XML reports the second to fifth prices, the rate type, the link flag and a start or end accrual as not held", () => {
    const w = writeMspdi(held(sched()));
    expect(w.issues.filter((i) => i.code === "notHeld").map((i) => i.where).sort()).toEqual([
      "assignments[1].costLinked", "assignments[1].rateType", "assignments[2].costLinked",
      "expenses[E1].accrual", "expenses[E2].accrual", "resources[CREW].rates",
    ]);
  });
});
