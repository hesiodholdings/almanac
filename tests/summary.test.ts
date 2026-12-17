import { describe, expect, it } from "vitest";
import { criticalPath, scheduleChanges, scheduleHealth, summarizeSchedule } from "../src/summary";
import { FIXTURE_SCHEDULES } from "../scripts/fixtures";

const grid = FIXTURE_SCHEDULES["grid-200"]!;
const base = FIXTURE_SCHEDULES["sample-baseline"]!;
const update = FIXTURE_SCHEDULES["sample-update"]!;

describe("summarizeSchedule", () => {
  it("counts what the schedule holds and calculates dates", () => {
    const s = summarizeSchedule(update);
    expect(s.project).toMatchObject({ id: "SAMPLE-1", dataDate: "2027-03-15", finish: "2027-06-11" });
    expect(s.counts).toMatchObject({ activities: 14, milestones: 2, wbsNodes: 6, relationships: 16, calendars: 2 });
    expect(s.progress).toEqual({ notStarted: 10, inProgress: 2, complete: 2 });
    expect(s.calendars.map((c) => [c.id, c.workweek.length, c.exceptions])).toEqual([["C5", 5, 2], ["C7", 7, 0]]);
    expect(s.wbs.find((w) => w.id === "W3")!.activities).toBe(3);
    expect(s.activities.find((a) => a.id === "A1130")).toMatchObject({ critical: true, earlyFinish: "2027-06-11" });
    expect(s.validation).toEqual([]);
  });

  it("truncates long lists and says so", () => {
    const s = summarizeSchedule(grid, { limit: 10 });
    expect(s.activities).toHaveLength(10);
    expect(s.truncated).toEqual({ activities: true, relationships: true });
  });

  it("reports validation problems instead of dates", () => {
    const bad = { ...update, relationships: [...update.relationships, { predId: "A1130", succId: "A1000", type: "FS" as const, lag: 0 }] };
    const s = summarizeSchedule(bad);
    expect(s.validation.length).toBeGreaterThan(0);
    expect(s.project.finish).toBeNull();
  });
});

describe("scheduleHealth", () => {
  it("runs the fourteen DCMA points and finds the planted problems", () => {
    const h = scheduleHealth(grid);
    expect(h.kind).toBe("baseline");
    expect(h.dcma.map((d) => d.id)).toEqual(Array.from({ length: 14 }, (_, i) => `DC-${String(i + 1).padStart(2, "0")}`));
    const by = Object.fromEntries(h.dcma.map((d) => [d.id, d]));
    expect(by["DC-01"]!.findings).toBeGreaterThan(0); // the open end
    expect(by["DC-02"]!.status).toBe("fail"); // the lead
    const all = scheduleHealth(grid, {}, { limit: 5000 }).findings;
    const at = (id: string) => all.filter((f) => f.checkId === id && f.activityId !== null).map((f) => f.activityId);
    expect(at("DC-01")).toEqual(["G10200"]); // the open end
    expect(at("DC-05")).toEqual(["G06040"]); // the hard constraint
    expect(at("DC-08")).toEqual(["G05080"]); // the long activity
    expect(h.truncated).toBe(true);
    expect(h.specification.length).toBeGreaterThan(0);
  });

  it("checks an update against its baseline", () => {
    const h = scheduleHealth(update, { baseline: base });
    expect(h.kind).toBe("update");
    const by = Object.fromEntries(h.dcma.map((d) => [d.id, d]));
    expect(by["DC-14"]!.status).not.toBe("notApplicable");
    expect(by["DC-11"]!.status).not.toBe("notApplicable");
  });
});

describe("criticalPath", () => {
  it("returns the longest path in work order, ending at the finish milestone", () => {
    const c = criticalPath(update);
    expect(c.projectFinish).toBe("2027-06-11");
    expect(c.longestPath.at(-1)!.id).toBe("A1130");
    expect(c.longestPath.every((a) => a.totalFloat === 0)).toBe(true);
    expect(c.critical).toContain("A1130");
    expect(c.paths[0]!.path).toBe(1);
  });

  it("is the same network whichever way critical is counted, with bands that add up", () => {
    const c = criticalPath(grid, { criticalBy: "longestPath" });
    expect(c.criticalBy).toBe("longestPath");
    expect(c.bands.critical + c.bands.nearCritical + c.bands.float).toBe(202);
  });
});

describe("scheduleChanges", () => {
  it("lists what changed from baseline to update", () => {
    const c = scheduleChanges(base, update);
    expect(c.added).toEqual(["A1120"]);
    expect(c.project).toMatchObject({ finishBefore: "2027-06-07", finishAfter: "2027-06-11", finishVariance: 4 });
    expect(c.counts.duration).toBe(2);
    expect(c.counts.lag).toBe(1);
    expect(c.counts.linkDeleted).toBe(1);
    expect(c.finishMoves[0]!.finishVariance).toBeGreaterThanOrEqual(c.finishMoves.at(-1)!.finishVariance);
  });

  it("refuses an invalid schedule with its validation", () => {
    const bad = { ...update, activities: update.activities.map((a) => (a.id === "A1050" ? { ...a, calendarId: "NOPE" } : a)) };
    expect(() => scheduleChanges(base, bad)).toThrow(/not valid/);
  });
});
