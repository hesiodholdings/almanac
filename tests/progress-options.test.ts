// X8: the actual dates progress option and suspend and resume dates, in the passes and in the XER and P6 XML files.
import { describe, expect, it } from "vitest";
import { cpm, type ActivityDates } from "../src/engine/cpm";
import { floatAnalysis } from "../src/engine/float";
import {
  type Activity, type Calendar, type Project, type Relationship, type Schedule, suspendProblem, validateSchedule,
} from "../src/engine/model";
import { writeMspdi } from "../src/formats/mspdi";
import { readP6Xml, writeP6Xml } from "../src/formats/p6xml";
import { readXer, writeXer } from "../src/formats/xer";
import culvert from "./fixtures/p6xml/culvert.xml?raw";
import pump from "./fixtures/xer/pump-station.xer?raw";

// 2027-03-01 is a Monday. C5 works Monday to Friday.
const C5: Calendar = { id: "C5", name: "Five", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [] };

type Act = Partial<Activity> & { id: string };
const act = (a: Act): Activity => ({
  name: a.id, wbsId: "W", calendarId: "C5", type: "task", durationType: "fixedDurationAndUnits",
  percentCompleteType: "duration", originalDuration: 1, percentComplete: 0, ...a,
});
const link = (predId: string, succId: string, type: Relationship["type"] = "FS", lag = 0): Relationship => ({ predId, succId, type, lag });
function sched(acts: Act[], rels: Relationship[] = [], project: Partial<Project> = {}): Schedule {
  return {
    project: { id: "P", name: "P", start: "2027-03-01", defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "actualDates", ...project },
    calendars: [C5], wbs: [{ id: "W", code: "W", name: "W", seq: 1 }], activities: acts.map(act), relationships: rels,
    resources: [], assignments: [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
  };
}
const by = (s: Schedule) => new Map(cpm(s).activities.map((a) => [a.id, a]));
const dates = (a: ActivityDates | undefined) => a && [a.earlyStart, a.earlyFinish, a.lateStart, a.lateFinish, a.totalFloat];
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);

describe("actual dates option in the passes", () => {
  // A has not started; B, its successor, started on 2027-03-03, before the data date 2027-03-08.
  const started = (mode: Project["progressMode"], bStart = "2027-03-03") => sched(
    [{ id: "A", originalDuration: 5 }, { id: "B", originalDuration: 5, remainingDuration: 3, actualStart: bStart }],
    [link("A", "B")], { dataDate: "2027-03-08", progressMode: mode },
  );

  it("runs remaining work from the data date and leaves the unfinished predecessor negative float", () => {
    const m = by(started("actualDates"));
    expect(dates(m.get("B"))).toEqual(["2027-03-08", "2027-03-10", "2027-03-10", "2027-03-12", 2]);
    // A must have finished by the end of 2027-03-02 for B to start when it did.
    expect(dates(m.get("A"))).toEqual(["2027-03-08", "2027-03-12", "2027-02-24", "2027-03-02", -8]);
    expect(m.get("A")!.critical).toBe(true);
  });

  it("gives negative float when an actual date falls after the data date", () => {
    const m = by(started("actualDates", "2027-03-10"));
    expect(dates(m.get("A"))).toEqual(["2027-03-08", "2027-03-12", "2027-03-03", "2027-03-09", -3]);
  });

  it("differs from retained logic, which holds the remaining work behind the predecessor", () => {
    const m = by(started("retainedLogic"));
    expect(dates(m.get("B"))).toEqual(["2027-03-15", "2027-03-17", "2027-03-15", "2027-03-17", 0]);
    expect(dates(m.get("A"))).toEqual(["2027-03-08", "2027-03-12", "2027-03-08", "2027-03-12", 0]);
    expect(cpm(started("actualDates")).progressMode).toBe("actualDates");
  });

  it("limits a predecessor of a complete activity from its actual finish", () => {
    const s = sched(
      [{ id: "A", originalDuration: 5 }, { id: "B", originalDuration: 4, actualStart: "2027-03-01", actualFinish: "2027-03-04" }],
      [link("A", "B", "FF")], { dataDate: "2027-03-08" },
    );
    expect(dates(by(s).get("A"))).toEqual(["2027-03-08", "2027-03-12", "2027-02-26", "2027-03-04", -6]);
    expect(by(s).get("B")!.status).toBe("complete");
    expect(dates(by({ ...s, project: { ...s.project, progressMode: "retainedLogic" } }).get("A"))).toEqual(["2027-03-08", "2027-03-12", "2027-03-08", "2027-03-12", 0]);
  });

  it("limits a predecessor under way through a finish link, and not through a start link", () => {
    const acts: Act[] = [
      { id: "A", originalDuration: 8, remainingDuration: 5, actualStart: "2027-03-01" },
      { id: "B", originalDuration: 3, remainingDuration: 1, actualStart: "2027-03-03" },
    ];
    const fs = by(sched(acts, [link("A", "B")], { dataDate: "2027-03-08" }));
    expect(fs.get("A")!.totalFloat).toBe(-8);
    const ss = by(sched(acts, [link("A", "B", "SS")], { dataDate: "2027-03-08" }));
    expect(ss.get("A")!.totalFloat).toBe(0);
  });

  it("carries the negative float into the link floats", () => {
    const r = floatAnalysis(started("actualDates"));
    expect(r.links.find((l) => l.predId === "A" && l.succId === "B")!.totalFloat).toBe(-8);
    const kept = floatAnalysis(started("progressOverride"));
    expect(kept.links.find((l) => l.predId === "A" && l.succId === "B")!.totalFloat).toBeNull();
  });

  it("is a valid progress mode and reports the same out-of-sequence link as the other modes", () => {
    expect(validateSchedule(started("actualDates"))).toEqual([]);
    for (const mode of ["retainedLogic", "progressOverride", "actualDates"] as const)
      expect(cpm(started(mode)).outOfSequence).toEqual([{ activityId: "B", predId: "A", type: "FS", lag: 0 }]);
  });
});

describe("suspend and resume in the passes", () => {
  const one = (extra: Partial<Activity>, dataDate = "2027-03-03") =>
    by(sched([{ id: "A", originalDuration: 8, remainingDuration: 5, actualStart: "2027-03-01", ...extra }], [], { dataDate, progressMode: "retainedLogic" })).get("A")!;

  it("treats the days from suspend to the day before resume as nonwork", () => {
    expect([one({}).earlyStart, one({}).earlyFinish]).toEqual(["2027-03-03", "2027-03-09"]);
    const a = one({ suspendDate: "2027-03-04", resumeDate: "2027-03-09" });
    expect([a.earlyStart, a.earlyFinish]).toEqual(["2027-03-03", "2027-03-12"]);
  });

  it("starts remaining work at the resume date when the data date falls in the gap", () => {
    const a = one({ suspendDate: "2027-03-04", resumeDate: "2027-03-09" }, "2027-03-05");
    expect([a.earlyStart, a.earlyFinish]).toEqual(["2027-03-09", "2027-03-15"]);
  });

  it("leaves the dates alone with a suspend date and no resume date", () => {
    const a = one({ suspendDate: "2027-03-04" });
    expect([a.earlyStart, a.earlyFinish]).toEqual(["2027-03-03", "2027-03-09"]);
  });

  it("counts total float without the suspended days", () => {
    const s = sched([
      { id: "A", originalDuration: 4, remainingDuration: 2, actualStart: "2027-03-01", suspendDate: "2027-03-08", resumeDate: "2027-03-10" },
      { id: "C", originalDuration: 8 },
    ], [], { dataDate: "2027-03-03", progressMode: "retainedLogic" });
    expect(dates(by(s).get("A"))).toEqual(["2027-03-03", "2027-03-04", "2027-03-11", "2027-03-12", 4]);
  });

  it("counts lags on the plain calendar", () => {
    const acts = (extra: Partial<Activity>): Act[] => [
      { id: "A", originalDuration: 3, remainingDuration: 1, actualStart: "2027-03-08", ...extra }, { id: "B", originalDuration: 1 },
    ];
    const run = (extra: Partial<Activity>) =>
      by(sched(acts(extra), [link("A", "B", "FS", 1)], { dataDate: "2027-03-12", progressMode: "retainedLogic", lagCalendar: "predecessor" })).get("B")!;
    const plain = run({});
    expect(run({ suspendDate: "2027-03-15", resumeDate: "2027-03-17" })).toEqual(plain);
    expect(plain.earlyStart).toBe("2027-03-16");
  });

  it("keeps a complete activity at its actual dates", () => {
    const a = one({ remainingDuration: 0, actualFinish: "2027-03-10", suspendDate: "2027-03-03", resumeDate: "2027-03-05" }, "2027-03-11");
    expect([a.status, a.actualStart, a.actualFinish, a.earlyStart]).toEqual(["complete", "2027-03-01", "2027-03-10", null]);
  });
});

describe("suspend and resume rules", () => {
  const p = (x: Act) => suspendProblem(act({ originalDuration: 5, actualStart: "2027-03-01", ...x }))?.code;

  it("accepts a sound pair, a suspend alone, and a resume on the actual finish day", () => {
    expect(p({ id: "A", suspendDate: "2027-03-03", resumeDate: "2027-03-08" })).toBeUndefined();
    expect(p({ id: "A", suspendDate: "2027-03-03" })).toBeUndefined();
    expect(p({ id: "A", suspendDate: "2027-03-03", resumeDate: "2027-03-08", actualFinish: "2027-03-08", remainingDuration: 0 })).toBeUndefined();
    expect(p({ id: "A", type: "resourceDependent", suspendDate: "2027-03-03" })).toBeUndefined();
    expect(p({ id: "A" })).toBeUndefined();
  });

  it("names each broken rule", () => {
    expect(p({ id: "A", resumeDate: "2027-03-08" })).toBe("resumeWithoutSuspend");
    expect(p({ id: "A", type: "levelOfEffort", suspendDate: "2027-03-03" })).toBe("suspendNotAllowed");
    expect(p({ id: "A", type: "finishMilestone", originalDuration: 0, suspendDate: "2027-03-03" })).toBe("suspendNotAllowed");
    expect(p({ id: "A", actualStart: undefined, suspendDate: "2027-03-03" })).toBe("suspendWithoutStart");
    expect(p({ id: "A", suspendDate: "2027-03-01" })).toBe("suspendNotAfterStart");
    expect(p({ id: "A", suspendDate: "2027-03-03", actualFinish: "2027-03-09", remainingDuration: 0 })).toBe("completeWhileSuspended");
    expect(p({ id: "A", suspendDate: "2027-03-03", resumeDate: "2027-03-03" })).toBe("resumeNotAfterSuspend");
    expect(p({ id: "A", suspendDate: "2027-03-03", resumeDate: "2027-03-10", actualFinish: "2027-03-09", remainingDuration: 0 })).toBe("resumeAfterFinish");
  });

  it("is reported by validateSchedule at the field, with bad dates caught first", () => {
    const errs = (x: Act) => validateSchedule(sched([{ actualStart: "2027-03-01", ...x }])).map((e) => `${e.code} ${e.path}`);
    expect(errs({ id: "A", resumeDate: "2027-03-08" })).toEqual(["resumeWithoutSuspend activities[A].resumeDate"]);
    expect(errs({ id: "A", suspendDate: "2027-02-30" })).toEqual(["badDate activities[A].suspendDate"]);
  });
});

// A schedule with both features, to write and read back.
const progressed = (): Schedule => sched([
  { id: "A", originalDuration: 8, remainingDuration: 5, actualStart: "2027-03-01", suspendDate: "2027-03-04", resumeDate: "2027-03-09" },
  { id: "B", originalDuration: 3, remainingDuration: 1, actualStart: "2027-03-02", suspendDate: "2027-03-03" },
  { id: "C", originalDuration: 2 },
], [link("A", "C"), link("B", "C")], { dataDate: "2027-03-08", progressMode: "actualDates" });
const held = (s: Schedule) => [s.project.progressMode, ...s.activities.map((a) => `${a.id} ${a.suspendDate ?? "-"} ${a.resumeDate ?? "-"}`).sort()];
const want = ["actualDates", "A 2027-03-04 2027-03-09", "B 2027-03-03 -", "C - -"];

describe("XER progress options", () => {
  it("writes and reads back the actual dates option and suspend and resume dates", () => {
    const w = writeXer(progressed());
    expect(w.text).toMatch(/\tN\tN\t/);
    expect(w.text).toContain("suspend_date\tresume_date");
    const r = readXer(w.text);
    expect(codes(r)).toEqual([]);
    expect(held(r.schedule!)).toEqual(want);
    expect(cpm(r.schedule!)).toEqual(cpm(progressed()));
  });

  it("adds no suspend columns to a schedule that has none, and keeps a file's bytes when nothing changed", () => {
    const s = progressed();
    for (const a of s.activities) { delete a.suspendDate; delete a.resumeDate; }
    expect(writeXer(s).text).not.toContain("suspend_date");
    const base = readXer(pump);
    expect(writeXer(base.schedule!, { base }).text).toBe(pump);
  });

  it("drops a suspend date that breaks a rule, with an issue", () => {
    const text = writeXer(progressed()).text.replace(/2027-03-03 08:00/, "2027-03-01 08:00");
    const r = readXer(text);
    expect(codes(r)).toEqual(["badSuspend"]);
    expect(r.schedule!.activities.find((a) => a.id === "B")!.suspendDate).toBeUndefined();
  });

  it("switches an existing file between retained logic and actual dates", () => {
    const base = readXer(pump);
    const s = { ...base.schedule!, project: { ...base.schedule!.project, progressMode: "actualDates" as const } };
    const w = writeXer(s, { base });
    expect(readXer(w.text).schedule!.project.progressMode).toBe("actualDates");
    const back = writeXer({ ...s, project: { ...s.project, progressMode: "retainedLogic" } }, { base: readXer(w.text) });
    expect(back.text).toBe(pump);
  });
});

describe("P6 XML progress options", () => {
  it("writes and reads back the actual dates option and suspend and resume dates", () => {
    const w = writeP6Xml(progressed());
    expect(w.text).toContain("<OutOfSequenceScheduleType>Actual Dates</OutOfSequenceScheduleType>");
    expect(w.text).toContain("<SuspendDate>2027-03-04T08:00:00</SuspendDate>");
    const r = readP6Xml(w.text);
    expect(codes(r)).toEqual([]);
    expect(held(r.schedule!)).toEqual(want);
    expect(cpm(r.schedule!)).toEqual(cpm(progressed()));
  });

  it("removes suspend and resume dates the model no longer holds, and keeps an unchanged file's bytes", () => {
    const w = writeP6Xml(progressed());
    const base = readP6Xml(w.text);
    const s = structuredClone(base.schedule!);
    for (const a of s.activities) { delete a.suspendDate; delete a.resumeDate; }
    const out = writeP6Xml(s, { base });
    expect(out.text).not.toContain("SuspendDate");
    expect(out.text).not.toContain("ResumeDate");
    const c = readP6Xml(culvert);
    expect(writeP6Xml(c.schedule!, { base: c }).text).toBe(culvert);
  });

  it("drops a resume date before its suspend date, with an issue", () => {
    const text = writeP6Xml(progressed()).text.replace("<ResumeDate>2027-03-09T08:00:00</ResumeDate>", "<ResumeDate>2027-03-02T08:00:00</ResumeDate>");
    const r = readP6Xml(text);
    expect(codes(r)).toEqual(["badSuspend"]);
    expect(r.schedule!.activities.find((a) => a.id === "A")!.suspendDate).toBeUndefined();
  });
});

describe("Project XML", () => {
  it("reports suspend and resume dates and the actual dates option as not held", () => {
    const w = writeMspdi(progressed());
    expect(w.issues.filter((i) => i.code === "notHeld").map((i) => i.where)).toEqual(expect.arrayContaining(["project.progressMode", "activities[A].suspendDate", "activities[B].suspendDate"]));
  });
});
