import { describe, expect, it } from "vitest";
import g1 from "./golden/g1.json";
import g2 from "./golden/g2.json";
import { scheduleFromGolden } from "./helpers/golden-model";
import { floatAnalysis, type FloatOptions } from "../src/engine/float";
import type { Activity, Calendar, Project, Relationship, Schedule } from "../src/engine/model";

// 2027-03-01 is a Monday. C5 works Monday to Friday, C7 every day.
const C5: Calendar = { id: "C5", name: "Five", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [] };
const C7: Calendar = { ...C5, id: "C7", name: "Seven", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] };

type Act = Partial<Activity> & { id: string };
const act = (a: Act): Activity => ({
  name: a.id, wbsId: "W", calendarId: "C5", type: "task", durationType: "fixedDurationAndUnits",
  percentCompleteType: "duration", originalDuration: 1, percentComplete: 0, ...a,
});
const link = (predId: string, succId: string, type: Relationship["type"] = "FS", lag = 0): Relationship => ({ predId, succId, type, lag });
function sched(acts: Act[], rels: Relationship[] = [], project: Partial<Project> = {}): Schedule {
  return {
    project: { id: "P", name: "P", start: "2027-03-01", defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "retainedLogic", ...project },
    calendars: [C5, C7], wbs: [{ id: "W", code: "W", name: "W", seq: 1 }], activities: acts.map(act), relationships: rels,
    resources: [], assignments: [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
  };
}
const run = (acts: Act[], rels: Relationship[] = [], project: Partial<Project> = {}, options: FloatOptions = {}) => {
  const r = floatAnalysis(sched(acts, rels, project), options);
  return { ...r, by: new Map(r.activities.map((a) => [a.id, a])) };
};
const ff = (r: ReturnType<typeof run>, id: string) => r.by.get(id)!.freeFloat;

const G1_CRITICAL = ["A010", "A020", "A040", "A060", "A070", "A080", "A110", "A120"];

describe("float matches golden G1", () => {
  const s = scheduleFromGolden(g1);
  const r = floatAnalysis(s);

  it("reproduces every total and free float", () => {
    expect(r.activities.map((a) => a.id)).toEqual(g1.results.map((w) => w.id));
    for (const w of g1.results) {
      const a = r.activities.find((x) => x.id === w.id)!;
      expect([a.totalFloat, a.freeFloat, a.critical], w.id).toEqual([w.totalFloat, w.freeFloat, w.critical]);
    }
  });

  it("counts the same total float from the start, the finish or the smaller", () => {
    for (const totalFloatFrom of ["start", "finish", "smallest"] as const) {
      const t = floatAnalysis(s, { totalFloatFrom });
      for (const w of g1.results) {
        const a = t.activities.find((x) => x.id === w.id)!;
        expect([a.startFloat, a.finishFloat, a.totalFloat], `${totalFloatFrom} ${w.id}`).toEqual([w.totalFloat, w.totalFloat, w.totalFloat]);
      }
    }
  });

  it("traces the longest path through A090, whose seven-day float the five-day work beside it cannot use", () => {
    expect(r.longestPath).toEqual(["A010", "A020", "A040", "A060", "A070", "A080", "A090", "A110", "A120"]);
    expect(r.activities.find((a) => a.id === "A090")).toMatchObject({ totalFloat: 2, critical: false, longestPath: true });
    expect(r.activities.filter((a) => a.critical).map((a) => a.id)).toEqual(G1_CRITICAL);
  });

  it("makes A090 critical when critical means the longest path or float of 2 or less", () => {
    const byPath = floatAnalysis(s, { criticalBy: "longestPath" });
    expect(byPath.activities.filter((a) => a.critical).map((a) => a.id)).toEqual(r.longestPath.slice().sort());
    const byTwo = floatAnalysis(s, { criticalFloat: 2 });
    expect(byTwo.activities.filter((a) => a.critical).map((a) => a.id)).toEqual([...G1_CRITICAL, "A090"].sort());
  });

  it("sorts the activities into near-critical bands", () => {
    expect(r.bands).toEqual({ critical: 8, nearCritical: 4, float: 0 });
    const tight = floatAnalysis(s, { nearCriticalFloat: 3 });
    expect(tight.bands).toEqual({ critical: 8, nearCritical: 3, float: 1 });
    expect(tight.activities.filter((a) => a.band === "float").map((a) => a.id)).toEqual(["A100"]);
    expect(tight.activities.filter((a) => a.band === "nearCritical").map((a) => a.id)).toEqual(["A030", "A050", "A090"]);
  });

  it("cuts the network into float paths, path 1 the most critical", () => {
    expect(r.paths).toEqual([
      { path: 1, activityIds: ["A010", "A020", "A040", "A060", "A070", "A080", "A090", "A110", "A120"] },
      { path: 2, activityIds: ["A050"] },
      { path: 3, activityIds: ["A030"] },
      { path: 4, activityIds: ["A100"] },
    ]);
    const byFree = floatAnalysis(s, { pathsBy: "freeFloat", maxPaths: 2 });
    expect(byFree.paths.map((p) => p.activityIds)).toEqual([
      ["A010", "A020", "A040", "A060", "A070", "A080", "A090", "A110", "A120"], ["A050"],
    ]);
    expect(byFree.activities.find((a) => a.id === "A100")!.path).toBeNull();
  });

  it("gives each link its free and total float and marks the driving ones", () => {
    const l = (p: string, q: string) => r.links.find((x) => x.predId === p && x.succId === q)!;
    expect(l("A010", "A020")).toEqual({ predId: "A010", succId: "A020", type: "FS", lag: 0, freeFloat: 0, totalFloat: 0, driving: true });
    expect(l("A030", "A040")).toMatchObject({ type: "FF", lag: 2, freeFloat: 3, totalFloat: 3, driving: false });
    expect(l("A100", "A110")).toMatchObject({ type: "FF", lag: 2, freeFloat: 8, totalFloat: 8, driving: false });
    // A link's free float is never less than the activity's: the activity takes the smallest.
    for (const a of r.activities) {
      const out = r.links.filter((x) => x.predId === a.id && x.freeFloat !== null).map((x) => x.freeFloat!);
      for (const f of out) expect(f, a.id).toBeGreaterThanOrEqual(a.freeFloat!);
    }
  });

  it("gives byte-identical output whatever the input order", () => {
    const shuffled = { ...s, activities: [...s.activities].reverse(), relationships: [...s.relationships].reverse() };
    expect(JSON.stringify(floatAnalysis(shuffled))).toBe(JSON.stringify(r));
  });
});

describe("float matches golden G2", () => {
  const base = scheduleFromGolden(g2);
  for (const mode of ["retainedLogic", "progressOverride"] as const) {
    describe(mode, () => {
      const s = { ...base, project: { ...base.project, progressMode: mode } };
      const r = floatAnalysis(s);
      const want = g2.modes[mode].results;

      it("reproduces every total and free float, none for complete work", () => {
        expect(r.activities.map((a) => a.id)).toEqual(want.map((w) => w.id));
        for (const w of want) {
          const a = r.activities.find((x) => x.id === w.id)!;
          expect([a.status, a.totalFloat, a.freeFloat, a.critical], w.id).toEqual([w.status, w.totalFloat, w.freeFloat, w.critical]);
          if (w.status === "complete") expect([a.band, a.path, a.longestPath], w.id).toEqual([null, null, false]);
        }
      });

      it("puts every open activity on exactly one float path and in one band", () => {
        const open = want.filter((w) => w.status !== "complete").map((w) => w.id).sort();
        expect(r.paths.flatMap((p) => p.activityIds).sort()).toEqual(open);
        expect(r.bands.critical + r.bands.nearCritical + r.bands.float).toBe(open.length);
        expect(r.paths[0]!.activityIds.at(-1)).toBe("A400");
      });

      it("keeps the longest path on critical, open work ending at the project finish", () => {
        const at = new Map(want.map((w) => [w.id, w]));
        for (const id of r.longestPath) expect([at.get(id)!.status !== "complete", at.get(id)!.critical], id).toEqual([true, true]);
        expect(r.longestPath.at(-1)).toBe("A400");
        expect(r.longestPath.includes("A160")).toBe(mode === "retainedLogic");
      });

      it("gives byte-identical output whatever the input order", () => {
        const shuffled = { ...s, activities: [...s.activities].reverse(), relationships: [...s.relationships].reverse() };
        expect(JSON.stringify(floatAnalysis(shuffled))).toBe(JSON.stringify(r));
      });
    });
  }

  it("under progress override leaves A160 all its float as free float", () => {
    const r = floatAnalysis({ ...base, project: { ...base.project, progressMode: "progressOverride" } });
    expect(r.activities.find((a) => a.id === "A160")).toMatchObject({ totalFloat: 67, freeFloat: 67, band: "float" });
  });
});

describe("free float", () => {
  it("is the room before the successor's early start moves", () => {
    const r = run([{ id: "A", originalDuration: 2 }, { id: "B", originalDuration: 5 }, { id: "C", originalDuration: 1 }],
      [link("A", "C"), link("B", "C")]);
    expect([ff(r, "A"), ff(r, "B"), ff(r, "C")]).toEqual([3, 0, 0]);
  });

  it("takes the smallest room over every successor", () => {
    const r = run([{ id: "A", originalDuration: 1 }, { id: "B", originalDuration: 3 }, { id: "C", originalDuration: 6 }, { id: "D", originalDuration: 2 }],
      [link("A", "B", "FS", 2), link("A", "C"), link("B", "D"), link("C", "D")]);
    // B starts with A's lag of 2 on day 4, C right after A on day 2: C leaves A no room.
    expect(ff(r, "A")).toBe(0);
    expect(ff(r, "B")).toBe(1);
  });

  it("is the room to the project early finish for an activity without successors", () => {
    const r = run([{ id: "A", originalDuration: 10 }, { id: "B", originalDuration: 4 }]);
    expect([ff(r, "A"), ff(r, "B")]).toEqual([0, 6]);
  });

  it("counts the slip in the activity's own workdays", () => {
    // B works seven days a week; A finishes Mon 3/8, so B may finish that day before A's FF link moves: seven of B's
    // workdays, where a five-day activity would have five.
    const r = run([{ id: "A", originalDuration: 6 }, { id: "B", originalDuration: 1, calendarId: "C7" }, { id: "Z", originalDuration: 10 }],
      [link("B", "A", "FF")]);
    expect(r.by.get("B")!.freeFloat).toBe(7);
  });

  it("follows SS, FF and SF links on the end each one asks from", () => {
    const r = run(
      [{ id: "A", originalDuration: 4 }, { id: "B", originalDuration: 4 }, { id: "C", originalDuration: 2 }, { id: "D", originalDuration: 8 }],
      [link("A", "B", "SS", 1), link("C", "B", "FF"), link("D", "B", "SF", 0)],
    );
    // B starts Tue 3/2 (A SS 1) and finishes Fri 3/5, 3 days before D ends the project on Wed 3/10; C finishing Tue
    // 3/2 may finish with B; D's SF asks B to finish after D starts, which it already does, but D ends the project.
    expect(r.by.get("B")!.freeFloat).toBe(3);
    expect([ff(r, "A"), ff(r, "C"), ff(r, "D")]).toEqual([0, 3, 0]);
    expect(r.links.find((l) => l.predId === "A")!.driving).toBe(true);
  });

  it("ignores a link into an activity a mandatory date holds", () => {
    const r = run([{ id: "A", originalDuration: 2 }, { id: "B", originalDuration: 1, constraint: { type: "mandatoryStart", date: "2027-03-10" } }],
      [link("A", "B")]);
    expect(r.links[0]!.freeFloat).toBeNull();
    // A may run up to the project finish, the end of B on Wed 3/10.
    expect(ff(r, "A")).toBe(6);
  });

  it("ignores an SS link from an activity already under way", () => {
    const r = run([
      { id: "A", originalDuration: 5, actualStart: "2027-03-01", remainingDuration: 3 },
      { id: "B", originalDuration: 2 }, { id: "Z", originalDuration: 10 },
    ], [link("A", "B", "SS", 1)], { dataDate: "2027-03-03" });
    expect(r.links[0]).toMatchObject({ freeFloat: null, totalFloat: null, driving: false });
    // A's remaining work ends Fri 3/5; Z ends the project on Tue 3/16, seven workdays later.
    expect(ff(r, "A")).toBe(7);
  });

  it("keeps counting from the early dates when a must-finish-by date gives negative total float", () => {
    const r = run([{ id: "A", originalDuration: 5 }, { id: "B", originalDuration: 3 }], [], { mustFinishBy: "2027-03-03" });
    expect(r.by.get("A")).toMatchObject({ totalFloat: -2, freeFloat: 0, critical: true, band: "critical" });
    expect(r.by.get("B")).toMatchObject({ totalFloat: 0, freeFloat: 2, critical: true });
  });
});

describe("longest path and float paths", () => {
  const acts: Act[] = [
    { id: "A", originalDuration: 3 }, { id: "B", originalDuration: 5 }, { id: "C", originalDuration: 2 },
    { id: "D", originalDuration: 4 }, { id: "E", originalDuration: 1 }, { id: "F", originalDuration: 2 },
  ];
  const rels = [link("A", "B"), link("A", "C"), link("B", "D"), link("C", "E"), link("D", "F"), link("E", "F")];

  it("traces back from the project finish along driving links", () => {
    const r = run(acts, rels);
    expect(r.longestPath).toEqual(["A", "B", "D", "F"]);
    expect(r.paths).toEqual([{ path: 1, activityIds: ["A", "B", "D", "F"] }, { path: 2, activityIds: ["C", "E"] }]);
  });

  it("keeps every activity that drives the finish when two chains tie", () => {
    const r = run([...acts.slice(0, 4), { id: "E", originalDuration: 7 }, acts[5]!], rels);
    // Listed by early start, then early finish: C and B both start Thu 3/4, C finishing first.
    expect(r.longestPath).toEqual(["A", "C", "B", "E", "D", "F"]);
    expect(r.by.get("C")!.critical && r.by.get("E")!.critical).toBe(true);
  });

  it("starts with every activity finishing at the project finish", () => {
    const r = run([{ id: "A", originalDuration: 4 }, { id: "B", originalDuration: 4 }, { id: "C", originalDuration: 2 }]);
    expect(r.longestPath).toEqual(["A", "B"]);
  });

  it("leaves complete work off the longest path", () => {
    const r = run([{ id: "A", originalDuration: 2, actualStart: "2027-03-01", actualFinish: "2027-03-02" }, { id: "B", originalDuration: 3 }],
      [link("A", "B")], { dataDate: "2027-03-03" });
    expect(r.longestPath).toEqual(["B"]);
    expect(r.paths).toEqual([{ path: 1, activityIds: ["B"] }]);
  });

  it("follows the least link free float when paths go by free float", () => {
    // D waits on B (driving) and on C with a day to spare; by total float both links have the same room to D's late start.
    const r = run(
      [{ id: "A", originalDuration: 1 }, { id: "B", originalDuration: 3 }, { id: "C", originalDuration: 2 }, { id: "D", originalDuration: 1 }, { id: "Z", originalDuration: 20 }],
      [link("A", "B"), link("A", "C"), link("B", "D"), link("C", "D")],
      {}, { pathsBy: "freeFloat" },
    );
    expect(r.paths.map((p) => p.activityIds)).toEqual([["Z"], ["A", "B", "D"], ["C"]]);
  });

  it("stops at maxPaths", () => {
    const r = run(acts, rels, {}, { maxPaths: 1 });
    expect(r.paths).toHaveLength(1);
    expect(r.by.get("C")!.path).toBeNull();
    expect(run(acts, rels, {}, { maxPaths: 0 }).paths).toEqual([]);
  });
});

describe("options", () => {
  it("refuse part days and broken path limits", () => {
    expect(() => run([{ id: "A" }], [], {}, { criticalFloat: 0.5 })).toThrow(RangeError);
    expect(() => run([{ id: "A" }], [], {}, { nearCriticalFloat: 1.5 })).toThrow(RangeError);
    expect(() => run([{ id: "A" }], [], {}, { maxPaths: -1 })).toThrow(RangeError);
  });

  it("band near-critical work above the critical limit only", () => {
    const r = run([{ id: "A", originalDuration: 10 }, { id: "B", originalDuration: 8 }, { id: "C", originalDuration: 5 }], [], {},
      { criticalFloat: 2, nearCriticalFloat: 4 });
    expect(["A", "B", "C"].map((id) => r.by.get(id)!.band)).toEqual(["critical", "critical", "float"]);
    const r2 = run([{ id: "A", originalDuration: 10 }, { id: "B", originalDuration: 7 }, { id: "C", originalDuration: 6 }], [], {},
      { criticalFloat: 2, nearCriticalFloat: 4 });
    expect(["A", "B", "C"].map((id) => r2.by.get(id)!.band)).toEqual(["critical", "nearCritical", "nearCritical"]);
    expect(r2.bands).toEqual({ critical: 1, nearCritical: 2, float: 0 });
  });
});
