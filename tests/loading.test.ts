import { describe, expect, it } from "vitest";
import g1 from "./golden/g1.json";
import g2 from "./golden/g2.json";
import { scheduleFromGolden } from "./helpers/golden-model";
import { loading, periodStartOf, spreadDays, spreadEvenly, type LoadingOptions } from "../src/engine/loading";
import { dateOf, dayNumber, workCalendar } from "../src/engine/calendar";
import type { Activity, Assignment, Calendar, Expense, Project, Relationship, Resource, Schedule } from "../src/engine/model";
import { validateSchedule } from "../src/engine/model";

// 2027-03-01 is a Monday. C5 works Monday to Friday, C7 every day. All money is integer cents.
const C5: Calendar = { id: "C5", name: "Five", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [] };
const C7: Calendar = { ...C5, id: "C7", name: "Seven", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] };
const LAB: Resource = { id: "LAB", name: "Crew", type: "labor", unitsPerDay: 8, rates: [] };
const EQP: Resource = { id: "EQP", name: "Loader", type: "nonlabor", unitsPerDay: 8, rates: [] };

type Act = Partial<Activity> & { id: string };
const act = (a: Act): Activity => ({
  name: a.id, wbsId: "W", calendarId: "C5", type: "task", durationType: "fixedDurationAndUnits",
  percentCompleteType: "duration", originalDuration: 1, percentComplete: 0, ...a,
});
const link = (predId: string, succId: string, type: Relationship["type"] = "FS", lag = 0): Relationship => ({ predId, succId, type, lag });
/** An assignment with budgeted = actual + remaining, units and cost given as [actual, remaining]. */
const asg = (id: string, activityId: string, cost: [number, number], units: [number, number] = [0, 0], resourceId = "LAB"): Assignment => ({
  id, activityId, resourceId,
  budgetedUnits: units[0] + units[1], actualUnits: units[0], remainingUnits: units[1],
  budgetedCost: cost[0] + cost[1], actualCost: cost[0], remainingCost: cost[1],
});
const exp = (id: string, activityId: string, cost: [number, number]): Expense => ({
  id, activityId, name: id, budgetedCost: cost[0] + cost[1], actualCost: cost[0], remainingCost: cost[1],
});
interface Extra { rels?: Relationship[]; project?: Partial<Project>; assignments?: Assignment[]; expenses?: Expense[] }
function sched(acts: Act[], x: Extra = {}): Schedule {
  return {
    project: { id: "P", name: "P", start: "2027-03-01", defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "retainedLogic", ...x.project },
    calendars: [C5, C7], wbs: [{ id: "W", code: "W", name: "W", seq: 1 }], activities: acts.map(act), relationships: x.rels ?? [],
    resources: [LAB, EQP], assignments: x.assignments ?? [], costAccounts: [], expenses: x.expenses ?? [], codeTypes: [], codeAssignments: [],
  };
}
const run = (acts: Act[], x: Extra = {}, o: LoadingOptions = {}) => {
  const s = sched(acts, x);
  expect(validateSchedule(s)).toEqual([]);
  return loading(s, o);
};
/** Period start and one cost part per period. */
const col = (r: ReturnType<typeof loading>, part: "budgeted" | "actual" | "remaining") => r.periods.map((p) => [p.start, p.cost[part]]);

describe("spreading an amount", () => {
  it("splits cents evenly with later days taking the remainder, and the parts add up exactly", () => {
    expect(spreadEvenly(100, 3)).toEqual([33, 33, 34]);
    expect(spreadEvenly(100_000, 5)).toEqual([20_000, 20_000, 20_000, 20_000, 20_000]);
    expect(spreadEvenly(2, 5)).toEqual([0, 0, 1, 0, 1]);
    expect(spreadEvenly(-100, 3)).toEqual([-34, -33, -33]);
    expect(spreadEvenly(7, 1)).toEqual([7]);
    for (const [t, n] of [[1, 7], [999_999_999_99, 13], [-5, 4], [Number.MAX_SAFE_INTEGER, 997]] as const)
      expect(spreadEvenly(t, n).reduce((a, b) => a + b, 0), `${t} over ${n}`).toBe(t);
  });

  it("refuses part cents and an empty span", () => {
    expect(() => spreadEvenly(1.5, 2)).toThrow(RangeError);
    expect(() => spreadEvenly(100, 0)).toThrow(RangeError);
  });

  it("spreads over the calendar's workdays, else over every day of the span", () => {
    const c5 = workCalendar([C5], "C5");
    const n = (d: string) => dayNumber(d);
    expect(spreadDays(c5, n("2027-03-05"), n("2027-03-09")).map(dateOf)).toEqual(["2027-03-05", "2027-03-08", "2027-03-09"]);
    expect(spreadDays(c5, n("2027-03-06"), n("2027-03-07")).map(dateOf)).toEqual(["2027-03-06", "2027-03-07"]);
  });

  it("finds the first day of a week (any first weekday) and of a month", () => {
    const n = dayNumber("2027-03-10"); // a Wednesday
    expect(dateOf(periodStartOf(n, "week"))).toBe("2027-03-08");
    expect(dateOf(periodStartOf(n, "week", "sun"))).toBe("2027-03-07");
    expect(dateOf(periodStartOf(n, "week", "wed"))).toBe("2027-03-10");
    expect(dateOf(periodStartOf(n, "month"))).toBe("2027-03-01");
    expect(dateOf(periodStartOf(dayNumber("2028-02-29"), "month"))).toBe("2028-02-01");
  });
});

describe("cost by week", () => {
  it("puts a five-day task's cost in its one week", () => {
    const r = run([{ id: "A", originalDuration: 5 }], { assignments: [asg("X", "A", [0, 100_000], [0, 40])] });
    expect(r.periods).toEqual([{
      start: "2027-03-01", finish: "2027-03-07",
      cost: { budgeted: 100_000, actual: 0, remaining: 100_000 },
      cumulativeCost: { budgeted: 100_000, actual: 0, atCompletion: 100_000 },
      hours: { budgeted: 40, actual: 0, remaining: 40 },
      cumulativeHours: { budgeted: 40, actual: 0, atCompletion: 40 },
    }]);
    expect(r.totalCost).toEqual({ budgeted: 100_000, actual: 0, remaining: 100_000 });
  });

  it("splits a task across a weekend by workdays, with the odd cent on the last day", () => {
    // Thursday, Friday, then Monday: 33 + 33 in the first week, 34 in the second.
    const r = run([{ id: "A", originalDuration: 3, constraint: { type: "startOnOrAfter", date: "2027-03-04" } }],
      { assignments: [asg("X", "A", [0, 100])] });
    expect(col(r, "budgeted")).toEqual([["2027-03-01", 66], ["2027-03-08", 34]]);
    expect(r.periods.map((p) => p.cumulativeCost.budgeted)).toEqual([66, 100]);
  });

  it("skips the weekend: six days from a Friday are one day then five", () => {
    const r = run([{ id: "A", originalDuration: 6, constraint: { type: "startOnOrAfter", date: "2027-03-05" } }],
      { assignments: [asg("X", "A", [0, 600])] });
    expect(col(r, "remaining")).toEqual([["2027-03-01", 100], ["2027-03-08", 500]]);
  });

  it("spreads over every day on a seven-day calendar", () => {
    const r = run([{ id: "A", originalDuration: 7, calendarId: "C7", constraint: { type: "startOnOrAfter", date: "2027-03-05" } }],
      { assignments: [asg("X", "A", [0, 700])] });
    expect(col(r, "remaining")).toEqual([["2027-03-01", 300], ["2027-03-08", 400]]);
  });

  it("keeps empty weeks between work, so the curve has no gaps", () => {
    const r = run([
      { id: "A", originalDuration: 1 },
      { id: "B", originalDuration: 1, constraint: { type: "startOnOrAfter", date: "2027-03-17" } },
    ], { assignments: [asg("X", "A", [0, 250]), asg("Y", "B", [0, 750])] });
    expect(col(r, "budgeted")).toEqual([["2027-03-01", 250], ["2027-03-08", 0], ["2027-03-15", 750]]);
    expect(r.periods.map((p) => p.cumulativeCost.budgeted)).toEqual([250, 250, 1000]);
    expect(r.periods[1]!.finish).toBe("2027-03-14");
  });

  it("starts weeks on the weekday the options name", () => {
    const r = run([{ id: "A", originalDuration: 5 }], { assignments: [asg("X", "A", [0, 500])] }, { weekStart: "wed" });
    expect(col(r, "budgeted")).toEqual([["2027-02-24", 200], ["2027-03-03", 300]]);
    expect(r.weekStart).toBe("wed");
  });

  it("puts a milestone's cost on its one day", () => {
    const r = run([
      { id: "A", originalDuration: 5 },
      { id: "M", type: "finishMilestone", originalDuration: 0 },
    ], { rels: [link("A", "M")], expenses: [exp("E", "M", [0, 12_345])] });
    expect(col(r, "budgeted")).toEqual([["2027-03-01", 12_345]]);
  });

  it("adds expenses to cost and never to hours", () => {
    const r = run([{ id: "A", originalDuration: 2 }], { assignments: [asg("X", "A", [0, 1000], [0, 16])], expenses: [exp("E", "A", [0, 501])] });
    expect(r.totalCost.budgeted).toBe(1501);
    expect(r.totalHours.budgeted).toBe(16);
    expect(r.resources.map((x) => [x.resourceId, x.totalCost.budgeted])).toEqual([["LAB", 1000]]);
  });

  it("returns no periods when nothing carries an amount", () => {
    const r = run([{ id: "A", originalDuration: 5 }]);
    expect(r.periods).toEqual([]);
    expect(r.totalCost).toEqual({ budgeted: 0, actual: 0, remaining: 0 });
  });
});

describe("cost by month", () => {
  it("splits a task across a month end by workdays", () => {
    // Monday 29 March to Friday 2 April: three days in March, two in April.
    const r = run([{ id: "A", originalDuration: 5, constraint: { type: "startOnOrAfter", date: "2027-03-29" } }],
      { assignments: [asg("X", "A", [0, 1000])] }, { period: "month" });
    expect(r.periods.map((p) => [p.start, p.finish, p.cost.budgeted])).toEqual([
      ["2027-03-01", "2027-03-31", 600], ["2027-04-01", "2027-04-30", 400],
    ]);
  });

  it("runs months without a gap across a year end, with the right last day", () => {
    const r = run([
      { id: "A", originalDuration: 1, constraint: { type: "startOnOrAfter", date: "2027-12-01" } },
      { id: "B", originalDuration: 1, constraint: { type: "startOnOrAfter", date: "2028-02-28" } },
    ], { assignments: [asg("X", "A", [0, 1]), asg("Y", "B", [0, 2])], project: { start: "2027-12-01" } }, { period: "month" });
    expect(r.periods.map((p) => [p.start, p.finish, p.cost.budgeted, p.cumulativeCost.budgeted])).toEqual([
      ["2027-12-01", "2027-12-31", 1, 1], ["2028-01-01", "2028-01-31", 0, 1], ["2028-02-01", "2028-02-29", 2, 3],
    ]);
  });
});

describe("progress", () => {
  // Data date Monday 8 March. A started Wednesday 3 March, 5 days, 2 left: actual Wed to Fri, remaining Mon and Tue.
  const progressed = (): Extra => ({
    project: { dataDate: "2027-03-08" },
    assignments: [asg("X", "A", [300, 200], [24, 16])],
  });
  const A: Act = { id: "A", originalDuration: 5, remainingDuration: 2, actualStart: "2027-03-03" };

  it("spreads actual cost over the actual dates up to the data date and remaining cost over the early dates", () => {
    const r = run([A], progressed());
    expect(r.periods.map((p) => [p.start, p.cost])).toEqual([
      ["2027-03-01", { budgeted: 300, actual: 300, remaining: 0 }],
      ["2027-03-08", { budgeted: 200, actual: 0, remaining: 200 }],
    ]);
    expect(r.periods.map((p) => p.cumulativeCost)).toEqual([
      { budgeted: 300, actual: 300, atCompletion: 300 },
      { budgeted: 500, actual: 300, atCompletion: 500 },
    ]);
    expect(r.periods.map((p) => p.hours)).toEqual([
      { budgeted: 24, actual: 24, remaining: 0 },
      { budgeted: 16, actual: 0, remaining: 16 },
    ]);
    expect(r.dataDate).toBe("2027-03-08");
  });

  it("spreads the budget over the whole current span, actual start to early finish", () => {
    // Budget 1000 over Wed, Thu, Fri, Mon, Tue: 200 a day, whatever the actual and remaining split.
    const r = run([A], { project: { dataDate: "2027-03-08" }, assignments: [asg("X", "A", [100, 900])] });
    expect(col(r, "budgeted")).toEqual([["2027-03-01", 600], ["2027-03-08", 400]]);
    expect(col(r, "actual")).toEqual([["2027-03-01", 100], ["2027-03-08", 0]]);
  });

  it("spreads complete work over its actual dates", () => {
    const r = run([{ id: "A", originalDuration: 3, actualStart: "2027-03-04", actualFinish: "2027-03-08" }],
      { project: { dataDate: "2027-03-15" }, assignments: [asg("X", "A", [900, 0])] });
    expect(col(r, "actual")).toEqual([["2027-03-01", 600], ["2027-03-08", 300]]);
    expect(col(r, "budgeted")).toEqual([["2027-03-01", 600], ["2027-03-08", 300]]);
  });

  it("spreads actual dates on days off over those days when no workday is among them", () => {
    const r = run([{ id: "A", originalDuration: 1, actualStart: "2027-03-06", actualFinish: "2027-03-07" }],
      { project: { dataDate: "2027-03-08" }, assignments: [asg("X", "A", [101, 0])] });
    expect(col(r, "actual")).toEqual([["2027-03-01", 101]]);
  });

  it("puts remaining cost left on complete work on its actual finish", () => {
    const r = run([{ id: "A", originalDuration: 3, actualStart: "2027-03-04", actualFinish: "2027-03-08" }],
      { project: { dataDate: "2027-03-15" }, assignments: [asg("X", "A", [0, 50])] });
    expect(col(r, "remaining")).toEqual([["2027-03-01", 0], ["2027-03-08", 50]]);
  });

  it("puts actual cost on work not yet started on the day before the data date", () => {
    const r = run([{ id: "A", originalDuration: 1, constraint: { type: "startOnOrAfter", date: "2027-03-22" } }],
      { project: { dataDate: "2027-03-15" }, assignments: [asg("X", "A", [40, 60])] });
    expect(r.periods.map((p) => [p.start, p.cost.actual, p.cost.remaining])).toEqual([
      ["2027-03-08", 40, 0], ["2027-03-15", 0, 0], ["2027-03-22", 0, 60],
    ]);
  });

  it("puts actual cost of work under way on its actual start when there is no data date", () => {
    const r = run([{ id: "A", originalDuration: 5, remainingDuration: 2, actualStart: "2027-03-10" }],
      { assignments: [asg("X", "A", [70, 0])] });
    expect(col(r, "actual")).toEqual([["2027-03-08", 70]]);
  });
});

describe("early and late dates", () => {
  // A runs ten days; B two days with nothing after it, so its late dates are the last two days of A.
  const acts: Act[] = [{ id: "A", originalDuration: 10 }, { id: "B", originalDuration: 2 }];
  const x: Extra = { assignments: [asg("X", "B", [0, 1000], [0, 16])] };

  it("spreads remaining work on early dates by default", () => {
    const r = run(acts, x);
    expect(r.basis).toBe("early");
    expect(col(r, "remaining")).toEqual([["2027-03-01", 1000]]);
  });

  it("spreads remaining work on late dates when asked", () => {
    const r = run(acts, x, { basis: "late" });
    expect(col(r, "remaining")).toEqual([["2027-03-08", 1000]]);
    expect(r.periods.map((p) => p.hours.remaining)).toEqual([16]);
  });
});

describe("hours and resources", () => {
  it("counts labour hours to the thousandth with no drift", () => {
    // 10.5 hours over four days is 2.625 a day; 1 hour over 3 days is 0.333, 0.333, 0.334.
    const r = run([
      { id: "A", originalDuration: 4, constraint: { type: "startOnOrAfter", date: "2027-03-04" } },
      { id: "B", originalDuration: 3, constraint: { type: "startOnOrAfter", date: "2027-03-04" } },
    ], { assignments: [asg("X", "A", [0, 0], [0, 10.5]), asg("Y", "B", [0, 0], [0, 1])] });
    expect(r.periods.map((p) => p.hours.budgeted)).toEqual([5.916, 5.584]);
    expect(r.totalHours.budgeted).toBe(11.5);
    expect(r.periods.at(-1)!.cumulativeHours.atCompletion).toBe(11.5);
  });

  it("keeps nonlabour units out of project hours and in the resource's own rows", () => {
    const r = run([{ id: "A", originalDuration: 2 }],
      { assignments: [asg("X", "A", [0, 300], [0, 16]), asg("Z", "A", [0, 500], [0, 10], "EQP")] });
    expect(r.totalHours.budgeted).toBe(16);
    expect(r.totalCost.budgeted).toBe(800);
    expect(r.resources.map((x) => [x.resourceId, x.type, x.totalUnits.budgeted, x.totalCost.budgeted])).toEqual([
      ["EQP", "nonlabor", 10, 500], ["LAB", "labor", 16, 300],
    ]);
  });

  it("gives each resource a row for every project period, empty ones included", () => {
    const r = run([
      { id: "A", originalDuration: 1 },
      { id: "B", originalDuration: 1, constraint: { type: "startOnOrAfter", date: "2027-03-08" } },
    ], { assignments: [asg("X", "A", [0, 10], [0, 8]), asg("Z", "B", [0, 20], [0, 4], "EQP")] });
    const eqp = r.resources.find((x) => x.resourceId === "EQP")!;
    expect(eqp.periods.map((p) => [p.start, p.units.budgeted, p.cost.budgeted])).toEqual([["2027-03-01", 0, 0], ["2027-03-08", 4, 20]]);
  });
});

describe("the golden schedules", () => {
  // Every G1 and G2 activity carries 100,001 cents and 9 labour hours; whatever the spread, nothing is lost.
  const loaded = (s: Schedule): Schedule => ({
    ...s,
    resources: [LAB],
    assignments: s.activities.filter((a) => a.type !== "levelOfEffort" && a.type !== "wbsSummary")
      .map((a) => asg(`X-${a.id}`, a.id, a.actualFinish ? [100_001, 0] : a.actualStart ? [40_000, 60_001] : [0, 100_001], [0, 9])),
  });

  for (const [name, g] of [["G1", g1], ["G2", g2]] as const) {
    it(`${name}: every period and resource row adds up to the totals to the cent, weekly and monthly, early and late`, () => {
      const s = loaded(scheduleFromGolden(g));
      const n = s.assignments.length;
      for (const period of ["week", "month"] as const) for (const basis of ["early", "late"] as const) {
        const r = loading(s, { period, basis });
        const sum = (f: (p: (typeof r.periods)[number]) => number) => r.periods.reduce((a, p) => a + f(p), 0);
        expect(sum((p) => p.cost.budgeted)).toBe(100_001 * n);
        expect(sum((p) => p.cost.actual) + sum((p) => p.cost.remaining)).toBe(100_001 * n);
        expect(r.totalCost.budgeted).toBe(100_001 * n);
        expect(r.periods.at(-1)!.cumulativeCost.budgeted).toBe(100_001 * n);
        expect(r.periods.at(-1)!.cumulativeCost.atCompletion).toBe(100_001 * n);
        expect(r.totalHours.budgeted).toBe(9 * n);
        expect(r.resources[0]!.totalCost.budgeted).toBe(100_001 * n);
        for (const p of r.periods) for (const v of [p.cost.budgeted, p.cost.actual, p.cost.remaining]) expect(Number.isSafeInteger(v)).toBe(true);
      }
    });
  }

  it("G2: actual cost ends before the data date and remaining cost starts on or after it", () => {
    const s = loaded(scheduleFromGolden(g2));
    const r = loading(s);
    const dd = s.project.dataDate!;
    for (const p of r.periods) {
      if (p.start > dd) expect(p.cost.actual, p.start).toBe(0);
      if (p.finish < dd) expect(p.cost.remaining, p.start).toBe(0);
    }
  });
});

describe("determinism", () => {
  it("gives byte-identical output whatever the order of the input", () => {
    const acts: Act[] = [
      { id: "A", originalDuration: 3 }, { id: "B", originalDuration: 4 }, { id: "C", originalDuration: 2, calendarId: "C7" },
    ];
    const x: Extra = {
      rels: [link("A", "B"), link("A", "C", "SS", 1)],
      assignments: [asg("X1", "A", [0, 1001], [0, 7.3]), asg("X2", "B", [0, 2002], [0, 3]), asg("X3", "C", [0, 5], [0, 1], "EQP")],
      expenses: [exp("E1", "B", [0, 77]), exp("E2", "C", [0, 13])],
    };
    const a = JSON.stringify(run(acts, x, { period: "month" }));
    const rev: Extra = { rels: [...x.rels!].reverse(), assignments: [...x.assignments!].reverse(), expenses: [...x.expenses!].reverse() };
    const b = JSON.stringify(run([...acts].reverse(), rev, { period: "month" }));
    expect(b).toBe(a);
  });

  it("refuses an unknown period, basis or weekday", () => {
    const s = sched([{ id: "A" }]);
    expect(() => loading(s, { period: "day" as never })).toThrow(RangeError);
    expect(() => loading(s, { basis: "mid" as never })).toThrow(RangeError);
    expect(() => loading(s, { weekStart: "xyz" as never })).toThrow(RangeError);
  });
});
