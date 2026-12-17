import { describe, expect, it } from "vitest";
import {
  baselineDates, captureBaseline, chooseBaseline, comparisonBaseline, heldBaseline, nextBaselineId, summaryBaseline,
  withBaseline, withoutBaseline,
} from "../src/engine/baselines";
import { checkSchedule } from "../src/engine/checks";
import { compareSchedules, compareWithBaseline } from "../src/engine/compare";
import { type Baseline, type Schedule, validateSchedule } from "../src/engine/model";
import { elements, itemsOf, parseXml, readMspdi, rootOf, valueOf, writeMspdi } from "../src/formats/mspdi";
import { readP6Xml, writeP6Xml } from "../src/formats/p6xml";
import { readXer, writeXer } from "../src/formats/xer";
import { SAMPLE, SAMPLE_BASELINE } from "../src/sample";
import culvert from "./fixtures/p6xml/culvert.xml?raw";
import lift from "./fixtures/mspdi/lift-station.xml?raw";
import pump from "./fixtures/xer/pump-station.xer?raw";

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);
const held = (s: Schedule, b: Baseline, roles: ("project" | "primary")[] = ["project"]): Schedule =>
  roles.reduce((x, r) => chooseBaseline(x, r, b.id), withBaseline(s, b));
const SAMPLE_HELD = held(SAMPLE, captureBaseline(SAMPLE_BASELINE, "B1", "Sample baseline"));

// The culvert file with one baseline project of CR-07, named as its project baseline, and one of no project read.
const BASELINE_PROJECT = [
  "  <BaselineProject>",
  "    <DataDate>2027-05-03T08:00:00</DataDate>",
  "    <Id>CR-07 B1</Id>",
  "    <Name>Culvert target</Name>",
  "    <ObjectId>550</ObjectId>",
  "    <OriginalProjectObjectId>500</OriginalProjectObjectId>",
  "    <Activity>",
  "      <CalendarObjectId>1</CalendarObjectId>",
  "      <Id>CR1010</Id>",
  "      <ObjectId>5501</ObjectId>",
  "      <PlannedDuration>64</PlannedDuration>",
  "      <PlannedFinishDate>2027-05-12T17:00:00</PlannedFinishDate>",
  "      <PlannedStartDate>2027-05-03T08:00:00</PlannedStartDate>",
  "      <ProjectObjectId>550</ProjectObjectId>",
  "    </Activity>",
  "    <Activity>",
  "      <Id>CR1000</Id>",
  "      <ObjectId>5502</ObjectId>",
  "      <PlannedDuration>0</PlannedDuration>",
  "      <PlannedFinishDate>2027-05-03T08:00:00</PlannedFinishDate>",
  "      <PlannedStartDate>2027-05-03T08:00:00</PlannedStartDate>",
  "      <ProjectObjectId>550</ProjectObjectId>",
  "      <Type>Start Milestone</Type>",
  "    </Activity>",
  "    <Activity>",
  "      <Id>CR0990</Id>",
  "      <ObjectId>5503</ObjectId>",
  "      <PlannedDuration>16</PlannedDuration>",
  "      <StartDate>2027-04-28T08:00:00</StartDate>",
  "      <FinishDate>2027-04-29T17:00:00</FinishDate>",
  "      <ProjectObjectId>550</ProjectObjectId>",
  "    </Activity>",
  "  </BaselineProject>",
  "  <BaselineProject>",
  "    <Id>OTHER</Id>",
  "    <ObjectId>551</ObjectId>",
  "    <OriginalProjectObjectId>999</OriginalProjectObjectId>",
  "  </BaselineProject>",
].join("\r\n");
const withBaselines = culvert
  .replace("    <CreateDate>2027-04-20T09:30:00</CreateDate>\r\n", "    <CreateDate>2027-04-20T09:30:00</CreateDate>\r\n    <CurrentBaselineProjectObjectId>550</CurrentBaselineProjectObjectId>\r\n")
  .replace("  </Project>\r\n", `  </Project>\r\n${BASELINE_PROJECT}\r\n`);
const CULVERT_TARGET: Baseline = {
  id: "550", name: "Culvert target", dataDate: "2027-05-03",
  activities: [
    { id: "CR0990", start: "2027-04-28", finish: "2027-04-29", duration: 2 },
    { id: "CR1000", start: "2027-05-03", finish: "2027-05-03", duration: 0 },
    { id: "CR1010", start: "2027-05-03", finish: "2027-05-12", duration: 8 },
  ],
};

describe("baselines in the model", () => {
  it("validates held baselines and the roles that name them", () => {
    expect(validateSchedule(SAMPLE_HELD)).toEqual([]);
    const bad = clone(SAMPLE_HELD);
    bad.baselines![0]!.activities[0]!.finish = "2027-02-01";
    bad.baselines![0]!.activities[1]!.duration = 1.5;
    bad.baselines![0]!.activities.push({ ...bad.baselines![0]!.activities[2]! });
    bad.baselines!.push({ id: "B1", name: "Again", activities: [], dataDate: "2027-02-30" });
    bad.baselineChoice = { project: "B9", primary: "B1" };
    expect(validateSchedule(bad).map((e) => `${e.code} ${e.path}`)).toEqual([
      "unknownRef baselineChoice.project",
      "duplicateId baselines[B1]",
      "finishBeforeStart baselines[B1].activities[A1000].finish",
      "notWholeDays baselines[B1].activities[A1010].duration",
      "duplicateId baselines[B1].activities[A1020]",
      "badDate baselines[B1].dataDate",
    ]);
  });

  it("keeps a schedule as a baseline from its dates, and sets, clears and removes roles", () => {
    const b = captureBaseline(SAMPLE, "B1", "Kept");
    expect(b.dataDate).toBe("2027-03-15");
    expect(b.activities[0]).toEqual({ id: "A1000", start: "2027-03-01", finish: "2027-03-01", duration: 0 });
    expect(b.activities.find((a) => a.id === "A1040")).toEqual({ id: "A1040", start: "2027-03-08", finish: "2027-03-17", duration: 8 });
    expect(b.activities.map((a) => a.id)).toEqual(SAMPLE.activities.map((a) => a.id).sort());
    let s = held(SAMPLE, b, ["project"]);
    expect(nextBaselineId(s)).toBe("B2");
    s = withBaseline(s, { ...b, id: "B2", name: "Second" });
    s = chooseBaseline(s, "primary", "B2");
    expect(summaryBaseline(s)!.id).toBe("B1");
    expect(comparisonBaseline(s)!.id).toBe("B2");
    expect(heldBaseline(s, "tertiary")).toBeNull();
    expect(() => chooseBaseline(s, "secondary", "B7")).toThrow(RangeError);
    s = withoutBaseline(s, "B2");
    expect(s.baselineChoice).toEqual({ project: "B1" });
    expect(comparisonBaseline(s)!.id).toBe("B1");
    s = chooseBaseline(s, "project", null);
    expect(s.baselineChoice).toBeUndefined();
    expect(withoutBaseline(s, "B1").baselines).toBeUndefined();
    expect(baselineDates(b).get("A1040")).toEqual({ start: "2027-03-08", finish: "2027-03-17", duration: 8 });
  });
});

describe("Compare against a held baseline", () => {
  it("moves dates as a compare with the baseline schedule does, from the held dates", () => {
    const fromFile = compareSchedules(SAMPLE_BASELINE, SAMPLE);
    const fromHeld = compareWithBaseline(summaryBaseline(SAMPLE_HELD)!, SAMPLE_HELD);
    const dates = (r: typeof fromFile) => r.activities.map((m) => [m.id, m.startBefore, m.finishBefore, m.startAfter, m.finishAfter, m.startVariance, m.finishVariance]);
    expect(dates(fromHeld)).toEqual(dates(fromFile));
    expect(fromHeld.project.finishBefore).toBe(fromFile.project.finishBefore);
    expect(fromHeld.project.finishVariance).toBe(fromFile.project.finishVariance);
    expect(fromHeld.added).toEqual(["A1120"]);
    expect(fromHeld.heldBaseline).toEqual({ id: "B1", name: "Sample baseline" });
    expect(fromHeld.activities.every((m) => m.totalFloatBefore === null && !m.criticalBefore && !m.longestPathBefore)).toBe(true);
    expect(fromHeld.longestPath.before).toEqual([]);
  });

  it("lists durations changed, progress since and deleted activities; links and attributes are not held", () => {
    const b = captureBaseline(SAMPLE_BASELINE, "B1", "Sample baseline");
    b.activities.push({ id: "A0900", start: "2027-02-22", finish: "2027-02-26", duration: 5 });
    const r = compareWithBaseline(b, SAMPLE);
    expect(r.deleted).toEqual(["A0900"]);
    expect(r.changes.filter((c) => c.kind === "duration").map((c) => [c.activityId, c.before, c.after])).toEqual([["A1070", 10, 12], ["A1100", 12, 15]]);
    // Links come from the open schedule, so only the links of the activity added since are new.
    expect(r.changes.filter((c) => c.group === "logic").map((c) => c.key)).toEqual(["link added A1080 FS A1120", "link added A1120 FS A1130"]);
    expect(r.counts.lag + r.counts.linkDeleted + r.counts.name + r.counts.constraint).toBe(0);
    expect(r.changes.filter((c) => c.kind === "actualStart").map((c) => c.activityId)).toEqual(["A1000", "A1010", "A1020", "A1040"]);
    expect(r.project.dataDateBefore).toBeNull();
    expect(compareWithBaseline(b, SAMPLE)).toEqual(r);
  });
});

describe("the baseline checks read a held baseline", () => {
  const ids = ["DC-08", "DC-11", "DC-14"];
  const pick = (r: ReturnType<typeof checkSchedule>) => [
    r.results.filter((x) => ids.includes(x.id)), r.findings.filter((f) => ids.includes(f.checkId)),
  ];

  it("gives DC-08, DC-11 and DC-14 the results the baseline file gives", () => {
    const fromFile = checkSchedule(SAMPLE, { baseline: SAMPLE_BASELINE });
    expect(pick(checkSchedule(SAMPLE_HELD))).toEqual(pick(fromFile));
    expect(checkSchedule(SAMPLE).results.find((x) => x.id === "DC-11")!.reason).toBe("no baseline");
    expect(checkSchedule(SAMPLE_HELD).results.find((x) => x.id === "DC-11")!.status).not.toBe("skipped");
  });

  it("reads the project baseline first, then the primary, and an earlier file over both", () => {
    const longer = captureBaseline({ ...SAMPLE_BASELINE, activities: SAMPLE_BASELINE.activities.map((a) => (a.id === "A1030" ? { ...a, originalDuration: 45 } : a)) }, "B2", "Longer");
    const s = chooseBaseline(withBaseline(SAMPLE_HELD, longer), "primary", "B2");
    const dc08 = (x: Schedule, input = {}) => checkSchedule(x, input).findings.filter((f) => f.checkId === "DC-08" && f.activityId !== null).map((f) => f.activityId);
    expect(dc08(s)).toEqual([]);
    expect(dc08(chooseBaseline(s, "project", null))).toEqual(["A1030"]);
    expect(dc08(chooseBaseline(s, "project", "B2"), { baseline: SAMPLE_BASELINE })).toEqual([]);
  });
});

describe("P6 XML baselines", () => {
  it("reads the baseline projects of the project read, and the project baseline it names", () => {
    const r = readP6Xml(withBaselines);
    const s = r.schedule!;
    expect(validateSchedule(s)).toEqual([]);
    expect(s.baselines).toEqual([CULVERT_TARGET]);
    expect(s.baselineChoice).toEqual({ project: "550" });
    expect(r.keys.baselines).toEqual({ 550: "550" });
    expect(codes(r)).toContain("baselineProjects");
    expect(r.unread.BaselineActivity).toEqual(["ProjectObjectId"]);
  });

  it("writes an unchanged schedule with its baselines back byte for byte", () => {
    const r = readP6Xml(withBaselines);
    const w = writeP6Xml(r.schedule!, { base: r });
    expect(w.text).toBe(withBaselines);
    expect(w.keys).toEqual(r.keys);
  });

  it("rewrites a changed baseline in place, drops a removed one, and reads both back", () => {
    const r = readP6Xml(withBaselines);
    const s = clone(r.schedule!);
    s.baselines![0]!.activities[2] = { id: "CR1010", start: "2027-05-04", finish: "2027-05-14", duration: 9 };
    s.baselines![0]!.name = "Culvert target, revised";
    const w = writeP6Xml(s, { base: r });
    const back = readP6Xml(w.text).schedule!;
    expect(back.baselines).toEqual(s.baselines);
    expect(back.baselineChoice).toEqual({ project: "550" });
    // The baseline project keeps its place before the one of no project read, and its activities keep their keys.
    const bps = elements(rootOf(parseXml(w.text).doc)!, "BaselineProject");
    expect(bps.map((b) => valueOf(b, "ObjectId"))).toEqual(["550", "551"]);
    expect(elements(bps[0]!, "Activity").map((a) => valueOf(a, "ObjectId"))).toEqual(["5503", "5502", "5501"]);
    const gone = writeP6Xml(withoutBaseline(s, "550"), { base: r });
    expect(gone.text).not.toContain("<ObjectId>550</ObjectId>");
    expect(gone.text).not.toContain("CurrentBaselineProjectObjectId");
    expect(gone.text).toContain("<ObjectId>551</ObjectId>");
    expect(readP6Xml(gone.text).schedule!.baselines).toBeUndefined();
  });

  it("writes held baselines into a new file under new keys, with the project baseline named", () => {
    const s = chooseBaseline(withBaseline(SAMPLE_HELD, { id: "B2", name: "Recovery", activities: [{ id: "A1130", start: "2027-08-20", finish: "2027-08-20", duration: 0 }] }), "primary", "B2");
    const w = writeP6Xml(s);
    expect(codes(w)).toContain("baselineChoiceNotHeld");
    const back = readP6Xml(w.text).schedule!;
    expect(validateSchedule(back)).toEqual([]);
    const k = w.keys.baselines;
    expect(back.baselines!.map((b) => [b.id, b.name])).toEqual([[k.B1, "Sample baseline"], [k.B2, "Recovery"]]);
    expect(back.baselines!.map((b) => b.activities)).toEqual(s.baselines!.map((b) => b.activities));
    expect(back.baselines![0]!.dataDate).toBeUndefined();
    expect(back.baselineChoice).toEqual({ project: k.B1 });
    expect(writeP6Xml(s).text).toBe(w.text);
  });
});

describe("Project XML baselines", () => {
  it("reads Baseline task dates as baseline 0, the project baseline", () => {
    const r = readMspdi(lift);
    expect(r.schedule!.baselines).toEqual([{ id: "0", name: "Baseline", activities: [{ id: "LS110", start: "2027-05-05", finish: "2027-05-18", duration: 10 }] }]);
    expect(r.schedule!.baselineChoice).toEqual({ project: "0" });
    expect(writeMspdi(r.schedule!, { base: r }).text).toBe(lift);
  });

  it("writes Baseline1 to Baseline10 and the earned value baseline, and reads them back", () => {
    const r = readMspdi(lift);
    let s = clone(r.schedule!);
    const dates = (k: number) => ({ id: "LS120", start: `2027-05-${String(10 + k).padStart(2, "0")}`, finish: `2027-05-${String(19 + k).padStart(2, "0")}`, duration: 5 + k });
    for (let k = 1; k <= 10; k++) s = withBaseline(s, { id: String(k), name: `Baseline${k}`, activities: [dates(k)] });
    s = chooseBaseline(s, "project", "3");
    s.baselines![0]!.activities[0] = { id: "LS110", start: "2027-05-06", finish: "2027-05-19", duration: 10 };
    const w = writeMspdi(s, { base: r });
    expect(codes(w)).toEqual([]);
    const back = readMspdi(w.text);
    expect(back.schedule!.baselines).toEqual([...s.baselines!].sort((a, b) => Number(a.id) - Number(b.id)));
    expect(back.schedule!.baselineChoice).toEqual({ project: "3" });
    expect(valueOf(rootOf(parseXml(w.text).doc)!, "BaselineForEarnedValue")).toBe("3");
    const t = itemsOf(rootOf(parseXml(w.text).doc)!, "Tasks", "Task").find((x) => valueOf(x, "UID") === w.keys.activities.LS120)!;
    expect(elements(t, "Baseline").map((b) => valueOf(b, "Number"))).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    expect(writeMspdi(back.schedule!, { base: back }).text).toBe(w.text);
  });

  it("numbers other baselines into free slots and reports what the file cannot hold", () => {
    const s = clone(SAMPLE_HELD);
    s.baselines![0]!.activities.push({ id: "A0900", start: "2027-02-22", finish: "2027-02-26", duration: 5 });
    s.baselines![0]!.dataDate = "2027-03-01";
    const w = writeMspdi(chooseBaseline(s, "secondary", "B1"));
    expect(w.keys.baselines).toEqual({ B1: "0" });
    expect(codes(w)).toEqual(expect.arrayContaining(["baselineName", "baselineActivityNotHeld", "notHeld"]));
    const back = readMspdi(w.text).schedule!;
    // The activity deleted since has no task to carry its dates; the rest read back as held.
    expect(back.baselines![0]!.activities).toEqual(s.baselines![0]!.activities.filter((a) => a.id !== "A0900"));
    let many = SAMPLE;
    for (let k = 1; k <= 12; k++) many = withBaseline(many, { id: `X${String(k).padStart(2, "0")}`, name: `Plan ${k}`, activities: [] });
    expect(codes(writeMspdi(many)).filter((c) => c === "baselineNotHeld")).toHaveLength(1);
  });
});

describe("XER export", () => {
  it("reports held baselines as not carried", () => {
    const r = readXer(pump);
    const s = withBaseline(r.schedule!, captureBaseline(r.schedule!, "B1", "Kept"));
    expect(codes(writeXer(s, { base: r }))).toContain("notHeld");
    expect(codes(writeXer(r.schedule!, { base: r }))).not.toContain("notHeld");
  });
});
