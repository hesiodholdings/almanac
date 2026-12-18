import { describe, expect, it } from "vitest";
import g1 from "./golden/g1.json";
import g2 from "./golden/g2.json";
import { scheduleFromGolden } from "./helpers/golden-model";
import { cpm, lagPoint, latestBeforeLag, type ActivityDates } from "../src/engine/cpm";
import { workCalendar } from "../src/engine/calendar";
import type { Activity, Calendar, Constraint, Project, Relationship, Schedule } from "../src/engine/model";

// 2027-03-01 is a Monday. C5 works Monday to Friday, C7 every day.
const C5: Calendar = { id: "C5", name: "Five", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [] };
const C7: Calendar = { ...C5, id: "C7", name: "Seven", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] };

type Act = Partial<Activity> & { id: string };
const act = (a: Act): Activity => ({
  name: a.id, wbsId: "W", calendarId: "C5", type: "task", durationType: "fixedDurationAndUnits",
  percentCompleteType: "duration", originalDuration: 1, percentComplete: 0, ...a,
});
const link = (predId: string, succId: string, type: Relationship["type"] = "FS", lag = 0): Relationship => ({ predId, succId, type, lag });
function sched(acts: Act[], rels: Relationship[] = [], project: Partial<Project> = {}, calendars = [C5, C7]): Schedule {
  return {
    project: { id: "P", name: "P", start: "2027-03-01", defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "retainedLogic", ...project },
    calendars, wbs: [{ id: "W", code: "W", name: "W", seq: 1 }], activities: acts.map(act), relationships: rels,
    resources: [], assignments: [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
  };
}
const run = (...args: Parameters<typeof sched>) => {
  const r = cpm(sched(...args));
  return { ...r, by: new Map(r.activities.map((a) => [a.id, a])) };
};
const dates = (a: ActivityDates | undefined) => a && [a.earlyStart, a.earlyFinish, a.lateStart, a.lateFinish];

describe("CPM matches golden G1", () => {
  const r = cpm(scheduleFromGolden(g1));

  it("reproduces every early and late date, total float, critical flag and driver", () => {
    expect(r.activities.map((a) => a.id)).toEqual(g1.results.map((x) => x.id));
    for (const want of g1.results) {
      const got = r.activities.find((a) => a.id === want.id)!;
      expect(got, want.id).toEqual({
        id: want.id, status: "notStarted", actualStart: null, actualFinish: null, earlyStart: want.earlyStart, earlyFinish: want.earlyFinish, lateStart: want.lateStart,
        lateFinish: want.lateFinish, totalFloat: want.totalFloat, critical: want.critical, drivenBy: want.drivenBy,
      });
    }
  });

  it("finds the project finish", () => {
    expect(r.projectStart).toBe(g1.project.start);
    expect(r.earlyFinish).toBe(g1.project.earlyFinish);
    expect(r.lateFinish).toBe(g1.project.earlyFinish);
  });

  it("gives byte-identical output whatever the input order", () => {
    const s = scheduleFromGolden(g1);
    const shuffled = { ...s, activities: [...s.activities].reverse(), relationships: [...s.relationships].reverse() };
    expect(JSON.stringify(cpm(shuffled))).toBe(JSON.stringify(r));
  });
});

describe("CPM matches golden G2", () => {
  const base = scheduleFromGolden(g2);
  for (const mode of ["retainedLogic", "progressOverride"] as const) {
    describe(mode, () => {
      const s = { ...base, project: { ...base.project, progressMode: mode } };
      const r = cpm(s);
      const want = g2.modes[mode];

      it("reproduces every status, early and late date, total float, critical flag and driver", () => {
        expect(r.activities.map((a) => a.id)).toEqual(want.results.map((x) => x.id));
        for (const w of want.results) {
          const got = r.activities.find((a) => a.id === w.id)!;
          const act = g2.activities.find((a) => a.id === w.id)! as { actualStart?: string; actualFinish?: string };
          expect(got, w.id).toEqual({
            id: w.id, status: w.status, actualStart: act.actualStart ?? null, actualFinish: act.actualFinish ?? null,
            earlyStart: w.earlyStart, earlyFinish: w.earlyFinish, lateStart: w.lateStart, lateFinish: w.lateFinish,
            totalFloat: w.totalFloat, critical: w.critical, drivenBy: w.drivenBy,
          });
        }
      });

      it("finds the mode's project finish and keeps the data date", () => {
        expect(r.earlyFinish).toBe(want.projectFinish);
        expect(r.lateFinish).toBe(want.projectFinish);
        expect(r.dataDate).toBe(g2.project.dataDate);
        expect(r.progressMode).toBe(mode);
      });

      it("finds the one out-of-sequence activity", () => {
        expect(r.outOfSequence).toEqual(g2.outOfSequence.map((o) => ({
          activityId: o.activity, predId: o.predecessor, type: o.type, lag: o.lag,
        })));
      });

      it("gives byte-identical output whatever the input order", () => {
        const shuffled = { ...s, activities: [...s.activities].reverse(), relationships: [...s.relationships].reverse() };
        expect(JSON.stringify(cpm(shuffled))).toBe(JSON.stringify(r));
      });
    });
  }
});

describe("lag inverse", () => {
  const holiday = workCalendar([{ ...C5, exceptions: [{ date: "2027-03-10", working: false }] }], "C5");
  const seven = workCalendar([C7], "C7");
  it("is the latest point whose lag lands at or before the target, for every lag", () => {
    const base = 20878; // 2027-03-01
    for (const c of [holiday, seven]) {
      for (let lag = -4; lag <= 4; lag++) {
        for (let t = base + 5; t < base + 20; t++) {
          const p = latestBeforeLag(c, t, lag);
          expect(lagPoint(c, p, lag), `lag ${lag} t ${t}`).toBeLessThanOrEqual(t);
          expect(lagPoint(c, p + 1, lag), `lag ${lag} t ${t}`).toBeGreaterThan(t);
        }
      }
    }
  });
});

describe("relationship types and lags", () => {
  it("FS starts the successor on the next workday after the predecessor finishes", () => {
    const { by } = run([{ id: "A", originalDuration: 5 }, { id: "B", originalDuration: 2 }], [link("A", "B")]);
    expect(dates(by.get("A"))).toEqual(["2027-03-01", "2027-03-05", "2027-03-01", "2027-03-05"]);
    expect(dates(by.get("B"))).toEqual(["2027-03-08", "2027-03-09", "2027-03-08", "2027-03-09"]);
  });

  it("SS with a lag starts the successor that many workdays after the predecessor starts", () => {
    const { by } = run([{ id: "A", originalDuration: 5 }, { id: "B", originalDuration: 2 }], [link("A", "B", "SS", 2)]);
    expect(by.get("B")!.earlyStart).toBe("2027-03-03");
    expect(by.get("B")!.drivenBy).toEqual(["A SS 2"]);
  });

  it("FF with a lag finishes the successor that many workdays after the predecessor finishes", () => {
    const { by } = run([{ id: "A", originalDuration: 3 }, { id: "B", originalDuration: 2 }], [link("A", "B", "FF", 1)]);
    expect(by.get("B")!.earlyFinish).toBe("2027-03-04");
    expect(by.get("B")!.earlyStart).toBe("2027-03-03");
  });

  it("SF finishes the successor no earlier than the end of the day before the predecessor starts", () => {
    const { by } = run(
      [{ id: "A", originalDuration: 1, constraint: { type: "startOnOrAfter", date: "2027-03-10" } }, { id: "B", originalDuration: 2 }],
      [link("A", "B", "SF", 0)],
    );
    expect(by.get("B")!.earlyFinish).toBe("2027-03-09");
    expect(by.get("B")!.earlyStart).toBe("2027-03-08");
  });

  it("a negative lag lets the successor start before the predecessor finishes", () => {
    const { by } = run([{ id: "A", originalDuration: 5 }, { id: "B", originalDuration: 2 }], [link("A", "B", "FS", -2)]);
    expect(by.get("B")!.earlyStart).toBe("2027-03-04");
    expect(by.get("A")!.lateFinish).toBe("2027-03-05");
  });

  it("the backward pass inverts each type with lags", () => {
    // B is long enough to set the project finish; A's late dates come back through the link.
    for (const [type, lag, lateFinish] of [
      ["FS", 0, "2027-03-05"], ["FS", 2, "2027-03-03"], ["SS", 1, "2027-03-09"], ["FF", 2, "2027-03-17"], ["SF", 0, "2027-03-19"],
    ] as const) {
      const { by } = run([{ id: "A", originalDuration: 3 }, { id: "B", originalDuration: 10 }, { id: "Z", originalDuration: 15 }], [link("A", "B", type, lag)]);
      const b = by.get("B")!;
      const a = by.get("A")!;
      expect(a.lateFinish, `${type} ${lag} (B late ${b.lateStart} to ${b.lateFinish})`).toBe(lateFinish);
    }
  });

  it("counts lags on the calendar the project names", () => {
    const acts = [{ id: "A", originalDuration: 1, calendarId: "C5", constraint: { type: "startOnOrAfter", date: "2027-03-05" } as Constraint }, { id: "B", originalDuration: 1, calendarId: "C7" }];
    const rels = [link("A", "B", "FS", 2)];
    expect(run(acts, rels).by.get("B")!.earlyStart).toBe("2027-03-08"); // two C7 days: Sat, Sun
    expect(run(acts, rels, { lagCalendar: "predecessor" }).by.get("B")!.earlyStart).toBe("2027-03-10"); // two C5 days: Mon, Tue
    expect(run(acts, rels, { lagCalendar: "projectDefault" }).by.get("B")!.earlyStart).toBe("2027-03-10");
    expect(run(acts, rels, { lagCalendar: "projectDefault", defaultCalendarId: "C7" }).by.get("B")!.earlyStart).toBe("2027-03-08");
    expect(run(acts, rels, { lagCalendar: "twentyFourHour" }).by.get("B")!.earlyStart).toBe("2027-03-08");
  });

  it("schedules each activity on its own calendar", () => {
    const { by } = run([{ id: "A", originalDuration: 3, calendarId: "C5", constraint: { type: "startOnOrAfter", date: "2027-03-04" } }, { id: "B", originalDuration: 3, calendarId: "C7" }, { id: "C", originalDuration: 1 }], [link("A", "B"), link("B", "C")]);
    expect(dates(by.get("A"))).toEqual(["2027-03-04", "2027-03-08", "2027-03-04", "2027-03-08"]);
    expect(dates(by.get("B"))).toEqual(["2027-03-09", "2027-03-11", "2027-03-09", "2027-03-11"]);
  });

  it("lists every driver when two links give the same date", () => {
    const { by } = run([{ id: "A", originalDuration: 2 }, { id: "B", originalDuration: 2 }, { id: "C" }], [link("A", "C"), link("B", "C")]);
    expect(by.get("C")!.drivenBy).toEqual(["A FS 0", "B FS 0"]);
  });
});

describe("milestones", () => {
  it("a start milestone sits at the start of a workday and a finish milestone at the end of one", () => {
    const { by } = run(
      [{ id: "S", type: "startMilestone", originalDuration: 0 }, { id: "A", originalDuration: 2 }, { id: "F", type: "finishMilestone", originalDuration: 0 }, { id: "B", originalDuration: 1 }],
      [link("S", "A"), link("A", "F"), link("F", "B")],
    );
    expect(dates(by.get("S"))).toEqual(["2027-03-01", "2027-03-01", "2027-03-01", "2027-03-01"]);
    expect(dates(by.get("A"))).toEqual(["2027-03-01", "2027-03-02", "2027-03-01", "2027-03-02"]);
    expect(dates(by.get("F"))).toEqual(["2027-03-02", "2027-03-02", "2027-03-02", "2027-03-02"]);
    expect(by.get("B")!.earlyStart).toBe("2027-03-03");
    expect(by.get("F")!.totalFloat).toBe(0);
  });

  it("a zero-duration task is placed as a finish milestone", () => {
    const { by } = run([{ id: "A", originalDuration: 5 }, { id: "M", originalDuration: 0 }], [link("A", "M")]);
    expect(dates(by.get("M"))).toEqual(["2027-03-05", "2027-03-05", "2027-03-05", "2027-03-05"]);
  });

  it("a start milestone after a Friday finish moves to Monday", () => {
    const { by } = run([{ id: "A", originalDuration: 5 }, { id: "S", type: "startMilestone", originalDuration: 0 }], [link("A", "S")]);
    expect(by.get("S")!.earlyStart).toBe("2027-03-08");
  });
});

describe("constraints", () => {
  const two = (c: Constraint, also?: Constraint) => run(
    [{ id: "A", originalDuration: 3, constraint: c, secondaryConstraint: also }, { id: "Z", originalDuration: 10 }],
  ).by.get("A")!;

  it("start on or after moves the early start only", () => {
    const a = two({ type: "startOnOrAfter", date: "2027-03-06" });
    expect(dates(a)).toEqual(["2027-03-08", "2027-03-10", "2027-03-10", "2027-03-12"]);
    expect(a.drivenBy).toEqual(["start on or after"]);
  });

  it("finish on or after moves the early finish only", () => {
    const a = two({ type: "finishOnOrAfter", date: "2027-03-09" });
    expect(dates(a)).toEqual(["2027-03-05", "2027-03-09", "2027-03-10", "2027-03-12"]);
  });

  it("start on or before and finish on or before move the late dates only", () => {
    expect(dates(two({ type: "startOnOrBefore", date: "2027-03-03" }))).toEqual(["2027-03-01", "2027-03-03", "2027-03-03", "2027-03-05"]);
    expect(dates(two({ type: "finishOnOrBefore", date: "2027-03-07" }))).toEqual(["2027-03-01", "2027-03-03", "2027-03-03", "2027-03-05"]);
  });

  it("start on and finish on bound both passes", () => {
    const s = two({ type: "startOn", date: "2027-03-03" });
    expect(dates(s)).toEqual(["2027-03-03", "2027-03-05", "2027-03-03", "2027-03-05"]);
    const f = two({ type: "finishOn", date: "2027-03-09" });
    expect(dates(f)).toEqual(["2027-03-05", "2027-03-09", "2027-03-05", "2027-03-09"]);
  });

  it("a late bound earlier than logic allows gives negative float", () => {
    const { by } = run([{ id: "A", originalDuration: 5 }, { id: "B", originalDuration: 2, constraint: { type: "finishOnOrBefore", date: "2027-03-05" } }], [link("A", "B")]);
    expect(by.get("B")!.lateFinish).toBe("2027-03-05");
    expect(by.get("B")!.totalFloat).toBe(-2);
    expect(by.get("A")!.lateFinish).toBe("2027-03-03");
    expect(by.get("A")!.totalFloat).toBe(-2);
    expect(by.get("B")!.critical).toBe(true);
  });

  it("mandatory start overrides its predecessors and holds its successors' late dates", () => {
    const { by } = run(
      [{ id: "A", originalDuration: 5 }, { id: "B", originalDuration: 2, constraint: { type: "mandatoryStart", date: "2027-03-03" } }, { id: "C", originalDuration: 10 }],
      [link("A", "B"), link("B", "C")],
    );
    expect(dates(by.get("B"))).toEqual(["2027-03-03", "2027-03-04", "2027-03-03", "2027-03-04"]);
    expect(by.get("B")!.drivenBy).toEqual(["mandatory start"]);
    expect(by.get("A")!.lateFinish).toBe("2027-03-02");
    expect(by.get("A")!.totalFloat).toBe(-3);
  });

  it("mandatory finish fixes both finishes", () => {
    const { by } = run([{ id: "A", originalDuration: 2, constraint: { type: "mandatoryFinish", date: "2027-03-12" } }, { id: "Z", originalDuration: 15 }]);
    expect(dates(by.get("A"))).toEqual(["2027-03-11", "2027-03-12", "2027-03-11", "2027-03-12"]);
  });

  it("a mandatory date on a day off moves to the next workday", () => {
    const { by } = run([{ id: "A", originalDuration: 1, constraint: { type: "mandatoryStart", date: "2027-03-06" } }]);
    expect(dates(by.get("A"))).toEqual(["2027-03-08", "2027-03-08", "2027-03-08", "2027-03-08"]);
  });

  it("applies a secondary constraint with the primary", () => {
    const a = two({ type: "startOnOrAfter", date: "2027-03-02" }, { type: "finishOnOrBefore", date: "2027-03-05" });
    expect(dates(a)).toEqual(["2027-03-02", "2027-03-04", "2027-03-03", "2027-03-05"]);
  });

  it("as late as possible takes up the room before its successor", () => {
    const { by } = run(
      [{ id: "A", originalDuration: 2, constraint: { type: "asLateAsPossible" } }, { id: "B", originalDuration: 1 }, { id: "C", originalDuration: 6 }],
      [link("A", "B"), link("C", "B")],
    );
    expect(dates(by.get("A"))).toEqual(["2027-03-05", "2027-03-08", "2027-03-05", "2027-03-08"]);
    expect(by.get("A")!.drivenBy).toEqual(["as late as possible"]);
    expect(by.get("B")!.earlyStart).toBe("2027-03-09");
  });

  it("the project's must-finish-by date sets the late dates of open ends", () => {
    const r = run([{ id: "A", originalDuration: 5 }], [], { mustFinishBy: "2027-03-12" });
    expect(r.earlyFinish).toBe("2027-03-05");
    expect(r.lateFinish).toBe("2027-03-12");
    expect(r.by.get("A")!.totalFloat).toBe(5);
    expect(run([{ id: "A", originalDuration: 5 }], [], { mustFinishBy: "2027-03-03" }).by.get("A")!.totalFloat).toBe(-2);
  });

  it("the project start is a lower bound for every activity", () => {
    const { by } = run([{ id: "A", originalDuration: 1 }], [], { start: "2027-03-06" });
    expect(by.get("A")!.earlyStart).toBe("2027-03-08");
  });
});

describe("refusals", () => {
  it("throws on a logic loop, an unknown activity or an unknown calendar", () => {
    expect(() => cpm(sched([{ id: "A" }, { id: "B" }], [link("A", "B"), link("B", "A")]))).toThrow(/loop/);
    expect(() => cpm(sched([{ id: "A" }], [link("A", "X")]))).toThrow(/no activity/);
    expect(() => cpm(sched([{ id: "A", calendarId: "C9" }]))).toThrow(/no calendar/);
  });
});

describe("progress and the data date", () => {
  // Data date Wed 2027-03-10 throughout unless a test says otherwise.
  const dd = { dataDate: "2027-03-10" };
  const done = (id: string, s: string, f: string, d = 5): Act => ({ id, originalDuration: d, actualStart: s, actualFinish: f, percentComplete: 100 });
  const going = (id: string, s: string, rem: number, d = 5): Act => ({ id, originalDuration: d, actualStart: s, remainingDuration: rem });

  it("starts unstarted work no earlier than the data date, on the next workday of its calendar", () => {
    const { by } = run([{ id: "A", originalDuration: 2 }], [], { dataDate: "2027-03-06" });
    expect(dates(by.get("A"))).toEqual(["2027-03-08", "2027-03-09", "2027-03-08", "2027-03-09"]);
    expect(by.get("A")!.drivenBy).toEqual(["data date"]);
    expect(by.get("A")!.status).toBe("notStarted");
  });

  it("keeps a complete activity's actual dates, with no early or late dates or float", () => {
    const { by } = run([done("A", "2027-03-01", "2027-03-05")], [], dd);
    expect(by.get("A")).toEqual({
      id: "A", status: "complete", actualStart: "2027-03-01", actualFinish: "2027-03-05", earlyStart: null,
      earlyFinish: null, lateStart: null, lateFinish: null, totalFloat: null, critical: false, drivenBy: [],
    });
  });

  it("asks from a complete predecessor's actual dates", () => {
    const { by } = run([done("A", "2027-03-01", "2027-03-11"), { id: "B", originalDuration: 2 }], [link("A", "B")], dd);
    expect(by.get("B")!.earlyStart).toBe("2027-03-12");
    expect(by.get("B")!.drivenBy).toEqual(["A FS 0"]);
  });

  it("schedules only the remaining duration of work under way, from the data date", () => {
    const { by } = run([going("A", "2027-03-03", 3)], [], dd);
    expect(by.get("A")).toMatchObject({
      status: "inProgress", actualStart: "2027-03-03", actualFinish: null, earlyStart: "2027-03-10",
      earlyFinish: "2027-03-12", lateStart: "2027-03-10", lateFinish: "2027-03-12", totalFloat: 0, drivenBy: ["data date"],
    });
  });

  it("asks SS links from the actual start of work under way, and does not let them limit its late dates", () => {
    const { by } = run([going("A", "2027-03-03", 1), { id: "B", originalDuration: 10 }], [link("A", "B", "SS", 2)], dd);
    // SS 2 from the start of Wed 3/3 lands at the end of Thu 3/4, but the data date holds B to Wed 3/10.
    expect(by.get("B")!.earlyStart).toBe("2027-03-10");
    expect(by.get("A")!.lateFinish).toBe(by.get("B")!.earlyFinish);
    expect(by.get("A")!.totalFloat).toBe(9);
  });

  it("drops links into work under way from complete predecessors", () => {
    const { by } = run([done("A", "2027-03-01", "2027-03-11"), going("B", "2027-03-08", 2)], [link("A", "B")], dd);
    expect(by.get("B")!.earlyStart).toBe("2027-03-10");
    expect(by.get("B")!.drivenBy).toEqual(["data date"]);
  });

  const oos = [going("A", "2027-03-08", 3), going("B", "2027-03-09", 2), { id: "C", originalDuration: 1 }];
  const oosLinks = [link("A", "B"), link("B", "C")];

  it("under retained logic, holds remaining work behind an unfinished predecessor", () => {
    const { by, earlyFinish } = run(oos, oosLinks, { ...dd, progressMode: "retainedLogic" });
    expect(dates(by.get("B"))).toEqual(["2027-03-15", "2027-03-16", "2027-03-15", "2027-03-16"]);
    expect(by.get("B")!.drivenBy).toEqual(["A FS 0"]);
    expect(by.get("A")!.critical).toBe(true);
    expect(earlyFinish).toBe("2027-03-17");
  });

  it("under progress override, drops the link from both passes", () => {
    const { by, earlyFinish } = run(oos, oosLinks, { ...dd, progressMode: "progressOverride" });
    expect(dates(by.get("B"))).toEqual(["2027-03-10", "2027-03-11", "2027-03-10", "2027-03-11"]);
    expect(by.get("B")!.drivenBy).toEqual(["data date"]);
    expect(earlyFinish).toBe("2027-03-12");
    // A has no successor left in the pass, so it finishes by the project finish.
    expect(by.get("A")!.lateFinish).toBe("2027-03-12");
  });

  it("lists links the actual dates break as out of sequence, for every type", () => {
    const acts = [
      done("A", "2027-03-01", "2027-03-05"), going("B", "2027-03-04", 2), going("C", "2027-03-08", 1),
      done("D", "2027-03-03", "2027-03-04"), { id: "E", originalDuration: 1 },
    ];
    const rels = [link("A", "B"), link("A", "C"), link("A", "D", "SS", 2), link("B", "E"), link("E", "C", "SS"), link("A", "D", "FF")];
    const { outOfSequence } = run(acts, rels, dd);
    expect(outOfSequence).toEqual([
      { activityId: "B", predId: "A", type: "FS", lag: 0 },
      { activityId: "C", predId: "E", type: "SS", lag: 0 },
      { activityId: "D", predId: "A", type: "FF", lag: 0 },
    ]);
  });

  it("drops start constraints once an activity is under way and keeps finish constraints", () => {
    const { by } = run([{
      ...going("A", "2027-03-03", 2), constraint: { type: "startOnOrAfter", date: "2027-03-15" },
      secondaryConstraint: { type: "finishOnOrBefore", date: "2027-03-10" },
    }], [], dd);
    expect(by.get("A")!.earlyStart).toBe("2027-03-10");
    expect(by.get("A")!.lateFinish).toBe("2027-03-10");
    expect(by.get("A")!.totalFloat).toBe(-1);
  });

  it("counts a start milestone with an actual start as complete", () => {
    const { by } = run([{ id: "M", type: "startMilestone", originalDuration: 0, actualStart: "2027-03-03" }], [], dd);
    expect(by.get("M")).toMatchObject({ status: "complete", actualStart: "2027-03-03", actualFinish: "2027-03-03" });
  });

  it("finishes a fully complete project at its last actual finish", () => {
    const r = run([done("A", "2027-03-01", "2027-03-05"), done("B", "2027-03-02", "2027-03-09")], [], dd);
    expect(r.earlyFinish).toBe("2027-03-09");
    expect(r.lateFinish).toBe("2027-03-09");
  });

  it("starts remaining work from the project start when there is no data date", () => {
    const { by } = run([going("A", "2027-03-01", 2)]);
    expect(by.get("A")).toMatchObject({ earlyStart: "2027-03-01", earlyFinish: "2027-03-02", drivenBy: ["project start"] });
  });
});

describe("calendar of listed workdays only", () => {
  // Found by the volume test (eval/volume in hesiod-checks-api): a finish bound that reaches back past a listed-day
  // calendar's first workday threw "no workday on or before" although the project start bound decides the date.
  const days = ["2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04", "2027-03-05", "2027-03-08", "2027-03-09", "2027-03-10",
    "2027-03-11", "2027-03-12", "2027-03-15", "2027-03-16"];
  const CL: Calendar = { ...C5, id: "CL", name: "Listed", workweek: [], exceptions: days.map((date) => ({ date, working: true })) };

  it("places a task whose finish bound would start it before the first listed day", () => {
    const r = run([{ id: "A1" }, { id: "A2", calendarId: "CL", originalDuration: 10 }], [link("A1", "A2", "FF")], {}, [C5, C7, CL]);
    expect(dates(r.by.get("A2"))).toEqual(["2027-03-01", "2027-03-12", "2027-03-01", "2027-03-12"]);
    expect(r.by.get("A2")!.drivenBy).toEqual(["project start", "A1 FF 0"]);
  });
});

