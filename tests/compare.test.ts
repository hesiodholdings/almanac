import { describe, expect, it } from "vitest";
import g2 from "./golden/g2.json";
import { scheduleFromGolden } from "./helpers/golden-model";
import { CHANGE_KINDS, compareSchedules, listChanges } from "../src/engine/compare";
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

// M0 -> A1 (3) -> A2 (2) -> MF and M0 -> B1 (4) -> MF. A1 3/1-3/3, A2 3/4-3/5, B1 3/1-3/4 with 1 day of float, MF 3/5.
const ACTS: Act[] = [
  { id: "M0", type: "startMilestone", originalDuration: 0 },
  { id: "A1", originalDuration: 3 },
  { id: "A2", originalDuration: 2 },
  { id: "B1", originalDuration: 4 },
  { id: "MF", type: "finishMilestone", originalDuration: 0 },
];
const LINKS = [link("M0", "A1"), link("A1", "A2"), link("A2", "MF"), link("M0", "B1"), link("B1", "MF")];

function sched(o: { acts?: Act[]; links?: Relationship[]; project?: Partial<Project> } = {}): Schedule {
  return {
    project: { id: "P", name: "P", start: "2027-03-01", defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "retainedLogic", ...o.project },
    calendars: [C5, C7],
    wbs: [{ id: "W", code: "1", name: "Work", seq: 1 }, { id: "V", code: "2", name: "Other", seq: 2 }],
    activities: (o.acts ?? ACTS).map(act), relationships: o.links ?? LINKS,
    resources: [], assignments: [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
  };
}
const withActs = (...over: Act[]) => ACTS.map((a) => ({ ...a, ...over.find((o) => o.id === a.id) }));
const keys = (s: Schedule, t: Schedule) => listChanges(s, t).map((c) => c.key);
const move = (r: ReturnType<typeof compareSchedules>, id: string) => r.activities.find((a) => a.id === id)!;

describe("compare: what changed", () => {
  it("finds nothing between a schedule and itself", () => {
    const r = compareSchedules(sched(), sched());
    expect([r.changes, r.added, r.deleted, r.changed]).toEqual([[], [], [], []]);
    expect(Object.values(r.counts).every((n) => n === 0)).toBe(true);
    expect(r.activities.every((a) => a.startVariance === 0 && a.finishVariance === 0 && a.floatChange === 0)).toBe(true);
    expect(r.project).toEqual({
      dataDateBefore: null, dataDateAfter: null, finishBefore: "2027-03-05", finishAfter: "2027-03-05", finishVariance: 0,
      mustFinishByBefore: null, mustFinishByAfter: null,
    });
    expect(r.longestPath).toEqual({ before: ["M0", "A1", "A2", "MF"], after: ["M0", "A1", "A2", "MF"], joined: [], left: [], completed: [], deleted: [], stayed: ["A1", "A2", "M0", "MF"] });
  });

  it("lists added and deleted activities, and an id change as one of each", () => {
    const acts = [...ACTS.filter((a) => a.id !== "B1"), { id: "B9", name: "Form walls", originalDuration: 4 }, { id: "C1", originalDuration: 1 }];
    const links = [...LINKS.filter((l) => l.predId !== "B1" && l.succId !== "B1"), link("M0", "B9"), link("B9", "MF"), link("M0", "C1"), link("C1", "MF")];
    const r = compareSchedules(sched(), sched({ acts, links }));
    expect(r.added).toEqual(["B9", "C1"]);
    expect(r.deleted).toEqual(["B1"]);
    expect(r.changed).toEqual(["MF"]);
    expect(r.changes.filter((c) => c.group === "activity").map((c) => [c.key, c.before, c.after]))
      .toEqual([["deleted B1", "B1", null], ["added B9", null, "Form walls"], ["added C1", null, "C1"]]);
    expect(r.changes.find((c) => c.key === "added B9")!.message).toBe('B9 "Form walls" is new');
    expect(r.activities.map((a) => a.id)).toEqual(["A1", "A2", "M0", "MF"]);
  });

  it("lists each changed field with its value before and after", () => {
    const after = sched({
      acts: withActs(
        { id: "A1", name: "Excavate", wbsId: "V", calendarId: "C7", constraint: { type: "startOnOrAfter", date: "2027-03-02" } },
        { id: "A2", type: "resourceDependent", originalDuration: 3 },
        { id: "B1", secondaryConstraint: { type: "finishOnOrBefore", date: "2027-03-10" } },
      ),
    });
    const r = compareSchedules(sched(), after);
    expect(r.changes.map((c) => [c.kind, c.group, c.key, c.before, c.after])).toEqual([
      ["calendar", "attribute", "calendar A1", "C5", "C7"],
      ["constraint", "attribute", "constraint A1", null, "startOnOrAfter 2027-03-02"],
      ["name", "attribute", "name A1", "A1", "Excavate"],
      ["wbs", "attribute", "wbs A1", "1", "2"],
      ["duration", "duration", "duration A2", 2, 3],
      ["remaining", "duration", "remaining A2", 2, 3],
      ["type", "attribute", "type A2", "task", "resourceDependent"],
      ["constraint", "attribute", "constraint B1", null, "none; secondary finishOnOrBefore 2027-03-10"],
    ]);
    expect(r.changes.find((c) => c.key === "duration A2")!.message).toBe("A2 original duration changed from 2 workdays to 3 workdays");
    expect(r.changes.find((c) => c.key === "name A1")!.message).toBe('A1 name changed from "A1" to "Excavate"');
    expect(r.changed).toEqual(["A1", "A2", "B1"]);
    expect(r.groups).toEqual({ activity: 0, attribute: 6, duration: 2, logic: 0, progress: 0 });
  });

  it("compares WBS by code, so renumbered WBS ids with the same code are no change", () => {
    const after = sched();
    after.wbs = [{ id: "X", code: "1", name: "Work", seq: 1 }];
    after.activities = after.activities.map((a) => ({ ...a, wbsId: "X" }));
    expect(keys(sched(), after)).toEqual([]);
  });

  it("lists links added, deleted and re-lagged, and a changed link type as one deleted and one added", () => {
    const links = [link("M0", "A1"), link("A1", "A2", "SS", 1), link("A2", "MF", "FS", 2), link("M0", "B1"), link("A1", "B1")];
    const r = compareSchedules(sched(), sched({ links }));
    expect(r.changes.map((c) => [c.key, c.before, c.after])).toEqual([
      ["link added A1 SS A2", null, 1],
      ["link deleted A1 FS A2", 0, null],
      ["link added A1 FS B1", null, 0],
      ["lag A2 FS MF", 0, 2],
      ["link deleted B1 FS MF", 0, null],
    ]);
    expect(r.changes.every((c) => c.group === "logic")).toBe(true);
    expect(r.changes.find((c) => c.key === "lag A2 FS MF")!.relationship).toEqual({ predId: "A2", succId: "MF", type: "FS", lag: 2 });
    expect(r.changes.find((c) => c.key === "link deleted B1 FS MF")!.relationship).toEqual({ predId: "B1", succId: "MF", type: "FS", lag: 0 });
    expect([r.counts.linkAdded, r.counts.linkDeleted, r.counts.lag]).toEqual([2, 2, 1]);
  });

  it("lists progress: actual dates, percent complete and remaining duration", () => {
    const before = sched();
    const after = sched({
      project: { dataDate: "2027-03-03" },
      acts: withActs({ id: "M0", actualStart: "2027-03-01" }, { id: "A1", actualStart: "2027-03-01", remainingDuration: 1, percentComplete: 67 }),
    });
    expect(listChanges(before, after).map((c) => [c.kind, c.group, c.key, c.before, c.after])).toEqual([
      ["actualStart", "progress", "actual start A1", null, "2027-03-01"],
      ["percentComplete", "progress", "percent A1", 0, 67],
      ["remaining", "duration", "remaining A1", 3, 1],
      ["actualStart", "progress", "actual start M0", null, "2027-03-01"],
    ]);
    const r = compareSchedules(before, after);
    expect([r.project.dataDateBefore, r.project.dataDateAfter]).toEqual([null, "2027-03-03"]);
  });

  it("counts every change kind it can name", () => {
    const r = compareSchedules(sched(), sched());
    expect(Object.keys(r.counts)).toEqual([...CHANGE_KINDS]);
  });
});

describe("compare: what moved", () => {
  it("measures date and float variance and the critical path moving to another chain", () => {
    // B1 grows from 4 to 7 workdays: 3/1-3/9 over the weekend, so MF moves from 3/5 to 3/9, two workdays.
    const r = compareSchedules(sched(), sched({ acts: withActs({ id: "B1", originalDuration: 7 }) }));
    expect(r.project).toMatchObject({ finishBefore: "2027-03-05", finishAfter: "2027-03-09", finishVariance: 2 });
    expect(move(r, "B1")).toEqual({
      id: "B1", statusBefore: "notStarted", statusAfter: "notStarted",
      startBefore: "2027-03-01", startAfter: "2027-03-01", finishBefore: "2027-03-04", finishAfter: "2027-03-09",
      startVariance: 0, finishVariance: 3, totalFloatBefore: 1, totalFloatAfter: 0, floatChange: -1,
      criticalBefore: false, criticalAfter: true, longestPathBefore: false, longestPathAfter: true,
    });
    expect(move(r, "A2")).toMatchObject({ finishVariance: 0, totalFloatBefore: 0, totalFloatAfter: 2, floatChange: 2, criticalAfter: false });
    expect(move(r, "MF")).toMatchObject({ startVariance: 2, finishVariance: 2 });
    expect(r.longestPath).toEqual({
      before: ["M0", "A1", "A2", "MF"], after: ["M0", "B1", "MF"],
      joined: ["B1"], left: ["A1", "A2"], completed: [], deleted: [], stayed: ["M0", "MF"],
    });
    expect(r.critical).toMatchObject({ before: ["A1", "A2", "M0", "MF"], after: ["B1", "M0", "MF"], joined: ["B1"], left: ["A1", "A2"] });
  });

  it("counts a gain as negative variance", () => {
    const r = compareSchedules(sched(), sched({ acts: withActs({ id: "A1", originalDuration: 2 }) }));
    // A1 3/1-3/2, A2 3/3-3/4, B1 now drives MF at 3/4: one workday earlier.
    expect(r.project.finishVariance).toBe(-1);
    expect(move(r, "A2")).toMatchObject({ startVariance: -1, finishVariance: -1 });
    expect(r.longestPath.joined).toEqual(["B1"]);
  });

  it("counts variance on the later schedule's calendar", () => {
    // B1 on the seven-day calendar for 6 days: 3/1-3/6 (Saturday), two C7 workdays past 3/4; MF waits for Monday 3/8 on C5.
    const r = compareSchedules(sched(), sched({ acts: withActs({ id: "B1", calendarId: "C7", originalDuration: 6 }) }));
    expect(move(r, "B1")).toMatchObject({ finishBefore: "2027-03-04", finishAfter: "2027-03-06", finishVariance: 2 });
    expect(r.project).toMatchObject({ finishAfter: "2027-03-08", finishVariance: 1 });
  });

  it("separates work that left the longest path by finishing from work that left it open", () => {
    const after = sched({
      project: { dataDate: "2027-03-04" },
      acts: withActs({ id: "M0", actualStart: "2027-03-01" }, { id: "A1", actualStart: "2027-03-01", actualFinish: "2027-03-03", percentComplete: 100 },
        { id: "B1", actualStart: "2027-03-01", remainingDuration: 1, percentComplete: 75 }),
    });
    // From the 3/4 data date A2 runs 3/4-3/5 and B1's last day is 3/4, so A2 still drives MF.
    const r = compareSchedules(sched(), after);
    expect(move(r, "A1")).toMatchObject({ statusAfter: "complete", finishAfter: "2027-03-03", finishVariance: 0, totalFloatAfter: null, floatChange: null });
    expect(r.longestPath).toMatchObject({ completed: ["A1", "M0"], left: [], stayed: ["A2", "MF"], joined: [] });
    expect(move(r, "B1")).toMatchObject({ statusAfter: "inProgress", finishAfter: "2027-03-04", finishVariance: 0 });
  });

  it("names deleted work that was on the longest path", () => {
    const acts = ACTS.filter((a) => a.id !== "A2");
    const links = [link("M0", "A1"), link("A1", "MF"), link("M0", "B1"), link("B1", "MF")];
    const r = compareSchedules(sched(), sched({ acts, links }));
    expect(r.longestPath).toMatchObject({ deleted: ["A2"], after: ["M0", "B1", "MF"], joined: ["B1"], left: ["A1"] });
    expect(r.project.mustFinishByAfter).toBeNull();
  });

  it("passes float options to both schedules", () => {
    const r = compareSchedules(sched(), sched(), { float: { criticalFloat: 1 } });
    expect(r.critical.before).toEqual(["A1", "A2", "B1", "M0", "MF"]);
    const p = compareSchedules(sched(), sched({ project: { mustFinishBy: "2027-03-04" } }), { float: { criticalBy: "longestPath" } });
    expect(p.critical.after).toEqual(["A1", "A2", "M0", "MF"]);
    expect([p.project.mustFinishByBefore, p.project.mustFinishByAfter]).toEqual([null, "2027-03-04"]);
    expect(move(p, "A2")).toMatchObject({ totalFloatAfter: -1, floatChange: -1 });
  });
});

describe("compare: golden G2 against its own plan", () => {
  // The plan: G2's network with every actual date and remaining duration taken out and no data date.
  const update = scheduleFromGolden(g2);
  const plan: Schedule = {
    ...update,
    project: { ...update.project, dataDate: undefined },
    activities: update.activities.map(({ actualStart: _s, actualFinish: _f, remainingDuration: _r, ...a }) => ({ ...a, percentComplete: 0 })),
  };
  const r = compareSchedules(plan, update);

  it("finds only progress between the plan and the update", () => {
    expect([r.added, r.deleted]).toEqual([[], []]);
    expect(r.changes.every((c) => c.group === "progress" || c.kind === "remaining")).toBe(true);
    const started = update.activities.filter((a) => a.actualStart !== undefined).map((a) => a.id);
    expect(r.changes.filter((c) => c.kind === "actualStart").map((c) => c.activityId)).toEqual(started);
    expect(r.counts.actualFinish).toBe(update.activities.filter((a) => a.actualFinish !== undefined).length);
    expect(r.activities).toHaveLength(40);
  });

  it("keeps every longest path activity of the plan in exactly one of stayed, left or completed", () => {
    const lp = r.longestPath;
    expect([...lp.stayed, ...lp.left, ...lp.completed].sort()).toEqual([...lp.before].sort());
    for (const id of lp.completed) expect(move(r, id).statusAfter).toBe("complete");
    expect(r.project.dataDateAfter).toBe("2027-06-28");
  });

  it("gives byte-identical output whatever order the records come in", () => {
    const shuffled: Schedule = { ...update, activities: [...update.activities].reverse(), relationships: [...update.relationships].reverse() };
    const planShuffled: Schedule = { ...plan, activities: [...plan.activities].reverse(), relationships: [...plan.relationships].reverse() };
    expect(JSON.stringify(compareSchedules(planShuffled, shuffled))).toBe(JSON.stringify(r));
    expect(JSON.stringify(compareSchedules(plan, update))).toBe(JSON.stringify(r));
  });
});
