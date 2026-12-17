import { describe, expect, it } from "vitest";
import {
  findLoops, isCents, isDateString, remainingDurationOf, validateSchedule,
  type Activity, type Schedule,
} from "../src/engine/model";
import g1 from "./golden/g1.json";
import g2 from "./golden/g2.json";
import { scheduleFromGolden } from "./helpers/golden-model";

const act = (id: string, over: Partial<Activity> = {}): Activity => ({
  id, name: `Activity ${id}`, wbsId: "W1", calendarId: "C5", type: "task",
  durationType: "fixedDurationAndUnits", percentCompleteType: "duration",
  originalDuration: 5, percentComplete: 0, ...over,
});

// A small valid schedule touching every collection.
const base = (): Schedule => ({
  project: {
    id: "P1", name: "Pump station", start: "2027-03-01", dataDate: "2027-03-15", mustFinishBy: "2027-09-30",
    defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "retainedLogic",
  },
  calendars: [
    { id: "C5", name: "Five-day week", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8,
      exceptions: [{ date: "2027-05-31", working: false, name: "Holiday" }, { date: "2027-06-05", working: true }] },
    { id: "C5P", name: "Five-day project week", scope: "project", baseCalendarId: "C5",
      workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 10, exceptions: [] },
    { id: "CR", name: "Crane hours", scope: "resource", baseCalendarId: "C5",
      workweek: ["mon", "tue", "wed", "thu"], hoursPerDay: 10, exceptions: [] },
  ],
  wbs: [
    { id: "W0", code: "PS", name: "Pump station", seq: 1 },
    { id: "W1", code: "PS.1", name: "Wet well", parentId: "W0", seq: 1 },
  ],
  activities: [
    act("A010", { type: "startMilestone", originalDuration: 0, actualStart: "2027-03-01", actualFinish: "2027-03-01", percentComplete: 100 }),
    act("A020", { actualStart: "2027-03-02", remainingDuration: 2, percentComplete: 60 }),
    act("A030", { calendarId: "C5P", constraint: { type: "startOnOrAfter", date: "2027-04-01" },
      secondaryConstraint: { type: "finishOnOrBefore", date: "2027-05-01" } }),
    act("A040", { type: "finishMilestone", originalDuration: 0 }),
  ],
  relationships: [
    { predId: "A010", succId: "A020", type: "FS", lag: 0 },
    { predId: "A020", succId: "A030", type: "SS", lag: -2 },
    { predId: "A030", succId: "A040", type: "FF", lag: 3 },
  ],
  resources: [
    { id: "R1", name: "Crane", type: "nonlabor", calendarId: "CR", unitsPerDay: 8,
      rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 18_550 }, { effectiveDate: "2027-07-01", centsPerUnit: 19_125 }] },
  ],
  assignments: [
    { id: "AS1", activityId: "A020", resourceId: "R1", costAccountId: "CA2", budgetedUnits: 40, actualUnits: 24,
      remainingUnits: 16, budgetedCost: 742_000, actualCost: 445_200, remainingCost: 296_800 },
  ],
  costAccounts: [
    { id: "CA1", code: "03", name: "Concrete" },
    { id: "CA2", code: "03.1", name: "Equipment", parentId: "CA1" },
  ],
  expenses: [
    { id: "E1", activityId: "A030", name: "Pump rental", costAccountId: "CA1", budgetedCost: 125_000, actualCost: 0, remainingCost: 125_000 },
  ],
  codeTypes: [
    { id: "AREA", name: "Area", scope: "project", values: [
      { id: "V1", code: "N", name: "North" }, { id: "V2", code: "N1", name: "North pit", parentId: "V1" }] },
  ],
  codeAssignments: [{ activityId: "A020", codeTypeId: "AREA", valueId: "V2" }],
});

const codes = (s: Schedule) => validateSchedule(s).map((e) => `${e.code} ${e.path}`);
const withChange = (f: (s: Schedule) => void) => { const s = base(); f(s); return codes(s); };

describe("schedule model basics", () => {
  it("accepts a schedule that uses every collection", () => expect(validateSchedule(base())).toEqual([]));

  it("reads real calendar days only", () => {
    expect(isDateString("2027-02-28")).toBe(true);
    expect(isDateString("2028-02-29")).toBe(true);
    expect(isDateString("2027-02-29")).toBe(false);
    expect(isDateString("2100-02-29")).toBe(false);
    expect(isDateString("2000-02-29")).toBe(true);
    expect(isDateString("2027-04-31")).toBe(false);
    expect(isDateString("2027-13-01")).toBe(false);
    expect(isDateString("2027-1-01")).toBe(false);
    expect(isDateString("2027-01-01T00:00")).toBe(false);
    expect(isDateString(20270101)).toBe(false);
  });

  it("holds money as whole cents", () => {
    expect(isCents(125_000)).toBe(true);
    expect(isCents(-5)).toBe(true);
    expect(isCents(12.5)).toBe(false);
    expect(isCents(2 ** 60)).toBe(false);
    expect(isCents(Number.NaN)).toBe(false);
  });

  it("defaults remaining duration from progress", () => {
    expect(remainingDurationOf(act("X"))).toBe(5);
    expect(remainingDurationOf(act("X", { actualStart: "2027-03-01", actualFinish: "2027-03-05" }))).toBe(0);
    expect(remainingDurationOf(act("X", { actualStart: "2027-03-01", remainingDuration: 2 }))).toBe(2);
  });

  it("returns errors sorted by path, the same on every run", () => {
    const s = base();
    s.activities.push(act("A050", { calendarId: "NONE", wbsId: "NONE" }), act("A005", { originalDuration: -1 }));
    const first = validateSchedule(s);
    expect(first.map((e) => e.path)).toEqual([
      "activities[A005].originalDuration", "activities[A050].calendarId", "activities[A050].wbsId",
    ]);
    expect(JSON.stringify(validateSchedule(s))).toBe(JSON.stringify(first));
    expect(first[0]).toEqual({ code: "negative", path: "activities[A005].originalDuration",
      message: "activities[A005].originalDuration must not be negative" });
  });

  it("does not change the schedule it checks", () => {
    const s = base();
    const before = JSON.stringify(s);
    validateSchedule(s);
    expect(JSON.stringify(s)).toBe(before);
  });
});

describe("golden networks load into the model", () => {
  it("G1 validates clean", () => expect(validateSchedule(scheduleFromGolden(g1))).toEqual([]));
  it("G2 validates clean", () => expect(validateSchedule(scheduleFromGolden(g2))).toEqual([]));
  it("G2 keeps its progress", () => {
    const s = scheduleFromGolden(g2);
    expect(s.activities.filter((a) => a.actualFinish).length).toBe(10);
    expect(s.activities.filter((a) => a.actualStart && !a.actualFinish).length).toBe(5);
  });
});

describe("project", () => {
  it("needs real dates", () => expect(withChange((s) => { s.project.start = "2027-02-30"; })).toEqual(["badDate project.start"]));
  it("needs a known default calendar", () =>
    expect(withChange((s) => { s.project.defaultCalendarId = "X"; })).toEqual(["unknownRef project.defaultCalendarId"]));
  it("puts the data date on or after the start", () =>
    expect(withChange((s) => { s.project.dataDate = "2027-02-01"; })).toEqual(["dataDateBeforeStart project.dataDate"]));
  it("puts the must-finish-by date on or after the start", () =>
    expect(withChange((s) => { s.project.mustFinishBy = "2027-01-01"; })).toEqual(["finishBeforeStart project.mustFinishBy"]));
  it("names a known lag calendar and progress mode", () =>
    expect(withChange((s) => {
      (s.project as { lagCalendar: string }).lagCalendar = "moon";
      (s.project as { progressMode: string }).progressMode = "guess";
    })).toEqual(["badValue project.lagCalendar", "badValue project.progressMode"]));
});

describe("calendars", () => {
  it("rejects repeated ids", () =>
    expect(withChange((s) => { s.calendars.push({ ...s.calendars[0]! }); })).toEqual(["duplicateId calendars[C5]"]));
  it("needs at least one workday", () =>
    expect(withChange((s) => { s.calendars[1]!.workweek = []; })).toEqual(["noWorkdays calendars[C5P].workweek"]));
  it("counts a working exception as a workday", () =>
    expect(withChange((s) => { s.calendars[1]!.workweek = []; s.calendars[1]!.exceptions = [{ date: "2027-03-06", working: true }]; })).toEqual([]));
  it("rejects unknown and repeated weekdays", () =>
    expect(withChange((s) => { s.calendars[0]!.workweek = ["mon", "mon", "fun" as "mon"]; }))
      .toEqual(["badValue calendars[C5].workweek", "duplicateWeekday calendars[C5].workweek"]));
  it("keeps hours per day above 0 and at most 24", () => {
    expect(withChange((s) => { s.calendars[0]!.hoursPerDay = 0; })).toEqual(["badHoursPerDay calendars[C5].hoursPerDay"]);
    expect(withChange((s) => { s.calendars[0]!.hoursPerDay = 25; })).toEqual(["badHoursPerDay calendars[C5].hoursPerDay"]);
    expect(withChange((s) => { s.calendars[0]!.hoursPerDay = 24; })).toEqual([]);
  });
  it("rejects bad and repeated exception dates", () =>
    expect(withChange((s) => {
      s.calendars[0]!.exceptions.push({ date: "2027-05-31", working: true }, { date: "31/05/2027", working: false });
    })).toEqual(["duplicateException calendars[C5].exceptions[2027-05-31]", "badDate calendars[C5].exceptions[31/05/2027]"]));
  it("needs a known base calendar", () =>
    expect(withChange((s) => { s.calendars[1]!.baseCalendarId = "X"; })).toEqual(["unknownRef calendars[C5P].parentId"]));
  it("rejects a base calendar loop", () =>
    expect(withChange((s) => { s.calendars[0]!.baseCalendarId = "C5P"; }))
      .toEqual(["cycle calendars[C5P].parentId", "cycle calendars[C5].parentId"]));
  it("does not inherit from a resource calendar", () =>
    expect(withChange((s) => { s.calendars[1]!.baseCalendarId = "CR"; })).toEqual(["badBaseCalendar calendars[C5P].baseCalendarId"]));
  it("keeps resource calendars off activities and project calendars off resources", () => {
    expect(withChange((s) => { s.activities[1]!.calendarId = "CR"; })).toEqual(["resourceCalendarOnActivity activities[A020].calendarId"]);
    expect(withChange((s) => { s.resources[0]!.calendarId = "C5P"; })).toEqual(["projectCalendarOnResource resources[R1].calendarId"]);
  });
});

describe("WBS", () => {
  it("needs a known parent", () =>
    expect(withChange((s) => { s.wbs[1]!.parentId = "X"; })).toEqual(["unknownRef wbs[W1].parentId"]));
  it("rejects a loop", () =>
    expect(withChange((s) => { s.wbs[0]!.parentId = "W1"; })).toEqual(["cycle wbs[W0].parentId", "cycle wbs[W1].parentId"]));
  it("needs a whole sort number", () =>
    expect(withChange((s) => { s.wbs[0]!.seq = 1.5; })).toEqual(["badValue wbs[W0].seq"]));
  it("rejects activities in an unknown element", () =>
    expect(withChange((s) => { s.activities[2]!.wbsId = "X"; })).toEqual(["unknownRef activities[A030].wbsId"]));
});

describe("activities", () => {
  it("rejects repeated activity ids", () =>
    expect(withChange((s) => { s.activities.push(act("A030")); })).toEqual(["duplicateId activities[A030]"]));
  it("rejects an empty id and an empty name", () =>
    expect(withChange((s) => { s.activities.push(act("", { name: "" })); }))
      .toEqual(["emptyId activities[]", "emptyName activities[].name"]));
  it("accepts every activity, duration and percent complete type", () => {
    const types = ["task", "resourceDependent", "levelOfEffort"] as const;
    const durs = ["fixedDurationAndUnitsPerTime", "fixedDurationAndUnits", "fixedUnits", "fixedUnitsPerTime"] as const;
    const pcts = ["duration", "units", "physical"] as const;
    expect(withChange((s) => {
      types.forEach((t, i) => durs.forEach((d, j) => pcts.forEach((p, k) =>
        s.activities.push(act(`T${i}${j}${k}`, { type: t, durationType: d, percentCompleteType: p }))))); 
      s.activities.push(act("S1", { type: "wbsSummary" }));
    })).toEqual([]);
  });
  it("rejects unknown types", () =>
    expect(withChange((s) => {
      const a = s.activities[2] as unknown as Record<string, string>;
      a.type = "hammock"; a.durationType = "fixedFeelings"; a.percentCompleteType = "vibes";
    })).toEqual(["badValue activities[A030].durationType", "badValue activities[A030].percentCompleteType", "badValue activities[A030].type"]));
  it("counts durations in whole workdays, zero or more", () => {
    expect(withChange((s) => { s.activities[2]!.originalDuration = 2.5; })).toEqual(["notWholeDays activities[A030].originalDuration"]);
    expect(withChange((s) => { s.activities[1]!.remainingDuration = -1; })).toEqual(["negative activities[A020].remainingDuration"]);
  });
  it("gives milestones zero duration", () =>
    expect(withChange((s) => { s.activities[3]!.originalDuration = 1; })).toEqual(["milestoneDuration activities[A040].originalDuration"]));
  it("gives milestones one actual day", () =>
    expect(withChange((s) => { s.activities[0]!.actualFinish = "2027-03-02"; })).toEqual(["milestoneDates activities[A010].actualFinish"]));
  it("keeps percent complete from 0 to 100", () => {
    expect(withChange((s) => { s.activities[1]!.percentComplete = 101; })).toEqual(["badPercent activities[A020].percentComplete"]);
    expect(withChange((s) => { s.activities[1]!.percentComplete = -1; })).toEqual(["badPercent activities[A020].percentComplete"]);
    expect(withChange((s) => { s.activities[1]!.percentComplete = 37.5; })).toEqual([]);
  });
  it("needs an actual start before an actual finish", () => {
    expect(withChange((s) => { s.activities[2]!.actualFinish = "2027-03-10"; })).toEqual(["finishWithoutStart activities[A030].actualFinish"]);
    expect(withChange((s) => { s.activities[1]!.actualFinish = "2027-03-01"; s.activities[1]!.remainingDuration = 0; }))
      .toEqual(["finishBeforeStart activities[A020].actualFinish"]);
    expect(withChange((s) => { s.activities[1]!.actualStart = "2027-3-2"; })).toEqual(["badDate activities[A020].actualStart"]);
  });
  it("leaves no remaining duration on complete work", () =>
    expect(withChange((s) => { s.activities[1]!.actualFinish = "2027-03-09"; })).toEqual(["completeWithRemaining activities[A020].remainingDuration"]));
});

describe("constraints", () => {
  it("accepts every dated constraint type", () => {
    const dated = ["startOnOrAfter", "startOnOrBefore", "finishOnOrAfter", "finishOnOrBefore", "startOn", "finishOn",
      "mandatoryStart", "mandatoryFinish"] as const;
    expect(withChange((s) => { dated.forEach((t) => s.activities.push(act(`K${t}`, { constraint: { type: t, date: "2027-04-01" } }))); })).toEqual([]);
  });
  it("needs a date on a dated constraint", () =>
    expect(withChange((s) => { delete s.activities[2]!.constraint!.date; })).toEqual(["badDate activities[A030].constraint.date"]));
  it("takes no date on as late as possible", () => {
    expect(withChange((s) => { s.activities[2]!.secondaryConstraint = { type: "asLateAsPossible" }; })).toEqual([]);
    expect(withChange((s) => { s.activities[2]!.secondaryConstraint = { type: "asLateAsPossible", date: "2027-04-01" }; }))
      .toEqual(["constraintDate activities[A030].secondaryConstraint.date"]);
  });
  it("rejects an unknown constraint type", () =>
    expect(withChange((s) => { (s.activities[2]!.constraint as { type: string }).type = "startWhenever"; }))
      .toEqual(["badValue activities[A030].constraint.type"]));
  it("needs a primary before a secondary, and two different types", () => {
    expect(withChange((s) => { delete s.activities[2]!.constraint; })).toEqual(["secondaryWithoutPrimary activities[A030].secondaryConstraint"]);
    expect(withChange((s) => { s.activities[2]!.secondaryConstraint!.type = "startOnOrAfter"; }))
      .toEqual(["sameConstraintTwice activities[A030].secondaryConstraint"]);
  });
  it("keeps constraints off level of effort and WBS summary activities", () =>
    expect(withChange((s) => {
      s.activities.push(act("L1", { type: "levelOfEffort", constraint: { type: "startOn", date: "2027-04-01" } }),
        act("S1", { type: "wbsSummary", constraint: { type: "finishOn", date: "2027-04-01" } }));
    })).toEqual(["constraintNotAllowed activities[L1].constraint", "constraintNotAllowed activities[S1].constraint"]));
});

describe("relationships", () => {
  it("accepts all four types and positive and negative lags", () =>
    expect(withChange((s) => { s.relationships.push({ predId: "A010", succId: "A040", type: "SF", lag: 4 }); })).toEqual([]));
  it("needs known activities", () =>
    expect(withChange((s) => { s.relationships.push({ predId: "A010", succId: "ZZ", type: "FS", lag: 0 }); }))
      .toEqual(["unknownRef relationships[A010>ZZ].succId"]));
  it("rejects an unknown type and a part-day lag", () =>
    expect(withChange((s) => { s.relationships.push({ predId: "A010", succId: "A040", type: "XX" as "FS", lag: 0.5 }); }))
      .toEqual(["notWholeDays relationships[A010>A040].lag", "badValue relationships[A010>A040].type"]));
  it("rejects a link to itself", () =>
    expect(withChange((s) => { s.relationships.push({ predId: "A030", succId: "A030", type: "FS", lag: 0 }); }))
      .toEqual(["selfLink relationships[A030>A030]"]));
  it("rejects a second link of the same type between the same pair", () =>
    expect(withChange((s) => { s.relationships.push({ predId: "A020", succId: "A030", type: "SS", lag: 1 }); }))
      .toEqual(["duplicateLink relationships[A020>A030]"]));
  it("allows an SS and FF pair between the same two activities", () =>
    expect(withChange((s) => { s.relationships.push({ predId: "A020", succId: "A030", type: "FF", lag: 2 }); })).toEqual([]));
  it("keeps logic off WBS summary activities", () =>
    expect(withChange((s) => {
      s.activities.push(act("S1", { type: "wbsSummary" }));
      s.relationships.push({ predId: "S1", succId: "A040", type: "FS", lag: 0 });
    })).toEqual(["linkToSummary relationships[S1>A040]"]));
  it("reports a logic loop once, from its smallest id", () => {
    const errs = validateSchedule((() => { const s = base(); s.relationships.push({ predId: "A040", succId: "A020", type: "FS", lag: 0 }); return s; })());
    expect(errs).toEqual([{ code: "logicLoop", path: "activities[A020]", message: "logic loop: A020 > A030 > A040 > A020" }]);
  });
});

describe("loop finder", () => {
  const graph = (edges: string) => {
    const m = new Map<string, string[]>();
    for (const e of edges.split(" ")) { const [a, b] = e.split(">") as [string, string]; m.set(a, [...(m.get(a) ?? []), b]); }
    return m;
  };
  it("finds nothing in an open network", () => expect(findLoops(graph("A>B B>C A>C C>D"))).toEqual([]));
  it("finds each separate loop", () =>
    expect(findLoops(graph("E>F F>E A>B B>C C>A C>D"))).toEqual([["A", "B", "C"], ["E", "F"]]));
  it("traces the shortest way round in a tangled loop", () =>
    expect(findLoops(graph("A>B B>C C>D D>A B>A"))).toEqual([["A", "B"]]));
  it("gives the same answer whatever the input order", () =>
    expect(findLoops(graph("C>A B>C A>B"))).toEqual(findLoops(graph("A>B B>C C>A"))));
  it("handles a long chain without running out of stack", () => {
    const m = new Map<string, string[]>();
    for (let i = 0; i < 20_000; i++) m.set(`N${String(i).padStart(5, "0")}`, [`N${String(i + 1).padStart(5, "0")}`]);
    expect(findLoops(m)).toEqual([]);
    m.set("N20000", ["N00000"]);
    expect(findLoops(m)[0]!.length).toBe(20_001);
  });
});

describe("resources and assignments", () => {
  it("rejects an unknown resource type and calendar", () =>
    expect(withChange((s) => { (s.resources[0] as { type: string }).type = "robot"; s.resources[0]!.calendarId = "X"; }))
      .toEqual(["unknownRef resources[R1].calendarId", "badValue resources[R1].type"]));
  it("keeps prices in whole cents, not negative, one per date", () =>
    expect(withChange((s) => {
      s.resources[0]!.rates.push({ effectiveDate: "2027-01-01", centsPerUnit: 99.5 }, { effectiveDate: "2028-01-01", centsPerUnit: -1 });
    })).toEqual(["duplicateRate resources[R1].rates[2027-01-01]", "notCents resources[R1].rates[2027-01-01].centsPerUnit",
      "negative resources[R1].rates[2028-01-01].centsPerUnit"]));
  it("keeps units finite and zero or more", () =>
    expect(withChange((s) => { s.resources[0]!.unitsPerDay = -1; s.assignments[0]!.remainingUnits = Infinity; }))
      .toEqual(["badQuantity assignments[AS1].remainingUnits", "badQuantity resources[R1].unitsPerDay"]));
  it("keeps assignment costs in whole cents", () =>
    expect(withChange((s) => { s.assignments[0]!.budgetedCost = 7420.5; })).toEqual(["notCents assignments[AS1].budgetedCost"]));
  it("needs a known activity, resource and cost account", () =>
    expect(withChange((s) => { s.assignments[0]!.activityId = "X"; s.assignments[0]!.resourceId = "Y"; s.assignments[0]!.costAccountId = "Z"; }))
      .toEqual(["unknownRef assignments[AS1].activityId", "unknownRef assignments[AS1].costAccountId", "unknownRef assignments[AS1].resourceId"]));
  it("puts no resources on milestones", () =>
    expect(withChange((s) => { s.assignments[0]!.activityId = "A040"; })).toEqual(["assignmentNotAllowed assignments[AS1]"]));
  it("rejects repeated assignment ids", () =>
    expect(withChange((s) => { s.assignments.push({ ...s.assignments[0]! }); })).toEqual(["duplicateId assignments[AS1]"]));
});

describe("costs", () => {
  it("keeps expenses in whole cents on known activities and accounts", () =>
    expect(withChange((s) => { s.expenses[0]!.actualCost = 0.1; s.expenses[0]!.activityId = "X"; s.expenses[0]!.costAccountId = "Y"; }))
      .toEqual(["unknownRef expenses[E1].activityId", "notCents expenses[E1].actualCost", "unknownRef expenses[E1].costAccountId"]));
  it("lets an expense have no cost account", () =>
    expect(withChange((s) => { delete s.expenses[0]!.costAccountId; })).toEqual([]));
  it("rejects a cost account loop", () =>
    expect(withChange((s) => { s.costAccounts[0]!.parentId = "CA2"; }))
      .toEqual(["cycle costAccounts[CA1].parentId", "cycle costAccounts[CA2].parentId"]));
});

describe("activity codes", () => {
  it("rejects an unknown scope and repeated value ids", () =>
    expect(withChange((s) => { (s.codeTypes[0] as { scope: string }).scope = "galaxy"; s.codeTypes[0]!.values.push({ id: "V1", code: "S", name: "South" }); }))
      .toEqual(["badValue codeTypes[AREA].scope", "duplicateId codeTypes[AREA].values[V1]"]));
  it("rejects a value loop", () =>
    expect(withChange((s) => { s.codeTypes[0]!.values[0]!.parentId = "V2"; }))
      .toEqual(["cycle codeTypes[AREA].values[V1].parentId", "cycle codeTypes[AREA].values[V2].parentId"]));
  it("needs a value of the named code type", () => {
    expect(withChange((s) => { s.codeAssignments[0]!.valueId = "V9"; })).toEqual(["unknownRef codeAssignments[A020/AREA].valueId"]);
    expect(withChange((s) => { s.codeAssignments[0]!.codeTypeId = "PHASE"; })).toEqual(["unknownRef codeAssignments[A020/PHASE].codeTypeId"]);
  });
  it("holds one value per code type on an activity", () =>
    expect(withChange((s) => { s.codeAssignments.push({ activityId: "A020", codeTypeId: "AREA", valueId: "V1" }); }))
      .toEqual(["duplicateCode codeAssignments[A020/AREA]"]));
});
