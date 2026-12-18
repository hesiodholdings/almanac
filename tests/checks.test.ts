import { describe, expect, it } from "vitest";
import md from "../docs/SPEC-CHECKS.md?raw";
import g1 from "./golden/g1.json";
import g2 from "./golden/g2.json";
import { scheduleFromGolden } from "./helpers/golden-model";
import {
  addMonths, CHECK_IDS, checkSchedule, indexText, percentText, type CheckInput, type CheckProfile, type ContractTime, type WorkWindow,
} from "../src/engine/checks";
import type { Activity, Calendar, CodeType, Expense, Project, Relationship, Schedule, Weekday } from "../src/engine/model";

// 2027-03-01 is a Monday. The base schedule passes every check that runs on it: a start milestone M0 on the contract
// start, A1 and A2 (five workdays each, 1000.00 apiece), and a finish milestone MF limited to the contract
// completion date 2027-03-31, which is also the project's must-finish-by date, so the work has 13 workdays of float.
const C5: Calendar = { id: "C5", name: "Five", scope: "project", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [] };

type Act = Partial<Activity> & { id: string };
const act = (a: Act): Activity => ({
  name: `Work ${a.id}`, wbsId: "W", calendarId: "C5", type: "task", durationType: "fixedDurationAndUnits",
  percentCompleteType: "physical", originalDuration: 5, percentComplete: 0, ...a,
});
const link = (predId: string, succId: string, type: Relationship["type"] = "FS", lag = 0): Relationship => ({ predId, succId, type, lag });
const expense = (activityId: string, budgetedCost: number): Expense =>
  ({ id: `E-${activityId}`, activityId, name: "Work", budgetedCost, actualCost: 0, remainingCost: budgetedCost });

const BASE_ACTS: Act[] = [
  { id: "M0", name: "Notice to proceed", type: "startMilestone", originalDuration: 0 },
  { id: "A1" },
  { id: "A2" },
  { id: "MF", name: "Contract completion", type: "finishMilestone", originalDuration: 0, constraint: { type: "finishOnOrBefore", date: "2027-03-31" } },
];
const BASE_LINKS = [link("M0", "A1"), link("A1", "A2"), link("A2", "MF")];

interface Opts { acts?: Act[]; links?: Relationship[]; project?: Partial<Project>; expenses?: Expense[]; calendars?: Calendar[]; codeTypes?: CodeType[]; codes?: Schedule["codeAssignments"] }
function sched(o: Opts = {}): Schedule {
  return {
    project: { id: "P", name: "P", start: "2027-03-01", dataDate: "2027-03-01", mustFinishBy: "2027-03-31", defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "retainedLogic", ...o.project },
    calendars: o.calendars ?? [C5], wbs: [{ id: "W", code: "W", name: "W", seq: 1 }],
    activities: (o.acts ?? BASE_ACTS).map(act), relationships: o.links ?? BASE_LINKS,
    resources: [], assignments: [], costAccounts: [], expenses: o.expenses ?? [expense("A1", 100000), expense("A2", 100000)],
    codeTypes: o.codeTypes ?? [], codeAssignments: o.codes ?? [],
  };
}
/** The base activities with some replaced or added by id. */
const withActs = (...changes: Act[]) => {
  const out = BASE_ACTS.map((a) => ({ ...a, ...changes.find((c) => c.id === a.id) }));
  return [...out, ...changes.filter((c) => !BASE_ACTS.some((a) => a.id === c.id))];
};
/** The update: data date 2027-03-08, M0 and A1 done. */
const UPDATE_ACTS = withActs({ id: "M0", actualStart: "2027-03-01" }, { id: "A1", actualStart: "2027-03-01", actualFinish: "2027-03-05", percentComplete: 100 });
const updateSched = (o: Opts = {}) => sched({ acts: UPDATE_ACTS, ...o, project: { dataDate: "2027-03-08", ...o.project } });

const PROFILE: Partial<CheckProfile> = { contractStart: "2027-03-01", contractCompletion: "2027-03-31", requiredCodeTypes: [], contractValue: 200000 };
const run = (s: Schedule, input: CheckInput = {}) => checkSchedule(s, { ...input, profile: { ...PROFILE, ...input.profile } });
const of = (s: Schedule, id: string, input: CheckInput = {}) => {
  const r = run(s, input);
  return { result: r.results.find((x) => x.id === id)!, findings: r.findings.filter((f) => f.checkId === id) };
};
const keys = (x: ReturnType<typeof of>) => x.findings.map((f) => `${f.severity} ${f.activityId ?? f.ref ?? "project"} ${f.key}`);

describe("schedule checks", () => {
  it("implements every check the checklist lists, in its order", () => {
    const listed = [...md.matchAll(/^#### ((SC|DC)-\d{2}) /gm)].map((m) => m[1]!);
    expect([...CHECK_IDS]).toEqual(listed);
  });

  it("passes the base schedule and the base update on every check that runs", () => {
    for (const [s, input] of [[sched(), {}], [updateSched(), { previous: sched(), priorDataDates: ["2027-02-08"] }]] as [Schedule, CheckInput][]) {
      const r = run(s, input);
      expect(r.results.filter((x) => x.status === "fail").map((x) => x.id), r.kind).toEqual([]);
      expect(r.findings.filter((f) => f.severity !== "info").map((f) => f.message), r.kind).toEqual([]);
    }
    expect(run(sched()).kind).toBe("baseline");
    expect(run(updateSched()).kind).toBe("update");
  });

  it("gives byte-identical reports for the same input, and runs on G1 and G2", () => {
    const input = { previous: sched(), baseline: sched() };
    expect(JSON.stringify(run(updateSched(), input))).toBe(JSON.stringify(run(updateSched(), input)));
    for (const g of [g1, g2]) {
      const r = checkSchedule(scheduleFromGolden(g));
      expect(r.results.length).toBe(CHECK_IDS.length);
      expect(JSON.stringify(r)).toBe(JSON.stringify(checkSchedule(scheduleFromGolden(g))));
    }
    expect(checkSchedule(scheduleFromGolden(g2)).findings.filter((f) => f.checkId === "SC-42").map((f) => f.key)).toEqual(["A160 FS A170"]);
  });

  it("writes percents and indices on whole numbers", () => {
    expect(percentText(3, 40)).toBe("3 of 40 (7.5%)");
    expect(percentText(1, 3)).toBe("1 of 3 (33.3%)");
    expect(percentText(1, 8)).toBe("1 of 8 (12.5%)");
    expect(percentText(1, 16)).toBe("1 of 16 (6.3%)");
    expect(indexText(23, 10)).toBe("2.30");
    expect(indexText(-2, 3)).toBe("-0.67");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2027-12-15", 1)).toBe("2028-01-15");
  });
});

describe("owner specification checks", () => {
  it("SC-01 native file type", () => {
    expect(of(sched(), "SC-01").result.status).toBe("skipped");
    expect(keys(of(sched(), "SC-01", { submission: { fileName: "x.pdf", fileType: "pdf" } }))).toEqual(["error project type"]);
    expect(keys(of(sched(), "SC-01", { submission: { fileName: "x.xer", fileType: "XER", formatVersion: "19.12" }, profile: { maxFormatVersion: "18.8" } })))
      .toEqual(["error project version"]);
    expect(of(sched(), "SC-01", { submission: { fileName: "x.xer", fileType: "xer", formatVersion: "18.8" }, profile: { maxFormatVersion: "18.8" } }).result.status).toBe("pass");
  });

  it("SC-02 file naming", () => {
    const sub = (fileName: string) => ({ submission: { fileName, fileType: "xer" }, profile: { contractNumber: "C-100" } });
    expect(of(sched(), "SC-02", sub("C-100 Baseline 2027_03_01.xer")).result.status).toBe("pass");
    expect(keys(of(sched(), "SC-02", sub("schedule.xer")))).toEqual(["warning project contract", "warning project dataDate", "warning project kind"]);
    expect(keys(of(updateSched(), "SC-02", sub("C-100 update 20270308.xer")))).toEqual([]);
  });

  it("SC-03 progress calculation mode", () => {
    expect(of(sched(), "SC-03").result.status).toBe("pass");
    expect(keys(of(sched({ project: { progressMode: "progressOverride" } }), "SC-03"))).toEqual(["error project mode"]);
  });

  it("SC-04 critical path definition", () => {
    expect(of(sched(), "SC-04").result.status).toBe("off");
    expect(of(sched(), "SC-04", { profile: { off: [] } }).result.status).toBe("skipped");
    expect(keys(of(sched(), "SC-04", { profile: { off: [] }, settings: { criticalBy: "totalFloat" } }))).toEqual(["warning project criticalBy"]);
    expect(of(sched(), "SC-04", { profile: { off: [] }, settings: { criticalBy: "longestPath" } }).result.status).toBe("pass");
  });

  it("SC-05 calendar rules", () => {
    const C7: Calendar = { ...C5, id: "C7", scope: "global", hoursPerDay: 10, workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] };
    const s = sched({ calendars: [C5, C7], acts: withActs({ id: "A2", calendarId: "C7" }) });
    expect(keys(of(s, "SC-05"))).toEqual(["warning C7 a C7", "warning C7 b C7"]);
    expect(keys(of(s, "SC-05", { profile: { singleCalendar: true } }))).toContain("error C7 c C7");
    expect(keys(of(sched(), "SC-05", { profile: { calendarNonWorkdays: ["sat", "sun"], holidays: ["2027-07-05"] } }))).toEqual(["error C5 d 2027-07-05 C5"]);
    expect(keys(of(sched({ calendars: [{ ...C5, workweek: [...C5.workweek, "sat"] }] }), "SC-05", { profile: { calendarNonWorkdays: ["sat", "sun"] } })))
      .toEqual(["error C5 d sat C5"]);
  });

  it("SC-06 duration and percent-complete settings", () => {
    const r = of(sched({ acts: withActs({ id: "A2", percentCompleteType: "duration", durationType: "fixedUnits" }) }), "SC-06", { profile: { off: [] } });
    expect(keys(r)).toEqual(["warning A2 A2 duration", "warning A2 A2 percent"]);
  });

  it("SC-10 maximum work activity duration", () => {
    const long = { id: "A1", originalDuration: 25 };
    expect(keys(of(sched({ acts: withActs(long) }), "SC-10"))).toEqual(["error A1 A1"]);
    expect(of(sched({ acts: withActs({ id: "A1", originalDuration: 20 }) }), "SC-10").result.status).toBe("pass");
    expect(of(sched({ acts: withActs(long) }), "SC-10", { profile: { durationExemptIds: ["A1"] } }).result.status).toBe("pass");
    const cat: CodeType = { id: "CT", name: "Category", scope: "project", values: [{ id: "V1", code: "PROCUREMENT", name: "Procurement" }] };
    expect(of(sched({ acts: withActs(long), codeTypes: [cat], codes: [{ activityId: "A1", codeTypeId: "CT", valueId: "V1" }] }), "SC-10").result.status).toBe("pass");
  });

  it("SC-11 maximum procurement activity duration", () => {
    const cat: CodeType = { id: "CT", name: "Category", scope: "project", values: [{ id: "V1", code: "procurement", name: "Procurement" }] };
    const s = (d: number) => sched({ acts: withActs({ id: "A1", originalDuration: d }), codeTypes: [cat], codes: [{ activityId: "A1", codeTypeId: "CT", valueId: "V1" }] });
    expect(of(s(40), "SC-11").result.status).toBe("pass"); // 3/1 to 4/23: 54 calendar days
    const r = of(s(50), "SC-11"); // 3/1 to 5/7: 68 calendar days
    expect(keys(r)).toEqual(["warning A1 A1"]);
    expect(r.findings[0]!.message).toContain("68 calendar days");
    expect(keys(of(s(70), "SC-11"))).toEqual(["warning A1 A1", "info A1 A1 long lead"]);
  });

  it("SC-12 minimum duration", () => {
    expect(keys(of(sched({ acts: withActs({ id: "A2", originalDuration: 0 }) }), "SC-12"))).toEqual(["error A2 A2"]);
    expect(of(sched(), "SC-12").result.status).toBe("pass");
  });

  it("SC-13 activity count", () => {
    expect(of(sched(), "SC-13").result.status).toBe("skipped");
    const r = of(sched(), "SC-13", { profile: { activityCountRange: [50, 500] } });
    expect(keys(r)).toEqual(["warning project count"]);
    expect(of(sched(), "SC-13", { profile: { activityCountRange: [4, 10] } }).result.status).toBe("pass");
  });

  it("SC-14 activity names", () => {
    const s = sched({ acts: withActs({ id: "A1", name: "Complete 2" }, { id: "A2", name: "Place and finish the east wall footing forms" }, { id: "A3", name: "Place and finish the east wall footing forms" }) });
    expect(keys(of(s, "SC-14"))).toEqual(["error A1 A1 a", "warning A2 A2 b", "warning A2 A2 c", "warning A3 A3 b", "warning A3 A3 c"]);
  });

  it("SC-15 activity id length and form", () => {
    const s = sched({ acts: withActs({ id: "A-0000000001" }, { id: "A 7" }) });
    expect(keys(of(s, "SC-15"))).toEqual(["warning A 7 A 7", "warning A-0000000001 A-0000000001"]);
  });

  it("SC-16 required activity codes", () => {
    expect(keys(of(sched(), "SC-16", { profile: { requiredCodeTypes: ["bidItem", "phase"] } }))).toEqual(["error bidItem type bidItem", "warning phase type phase"]);
    const bid: CodeType = { id: "BI", name: "Bid Item", scope: "project", values: [{ id: "B1", code: "B1", name: "Item 1" }] };
    const s = sched({ codeTypes: [bid], codes: ["M0", "A1", "MF"].map((activityId) => ({ activityId, codeTypeId: "BI", valueId: "B1" })) });
    expect(keys(of(s, "SC-16", { profile: { requiredCodeTypes: ["bidItem"] } }))).toEqual(["error A2 A2 bidItem"]);
    expect(keys(of(s, "SC-16", { profile: { requiredCodeTypes: ["bidItem"], costLoaded: false } }))).toEqual(["warning A2 A2 bidItem"]);
  });

  it("SC-17 required milestones", () => {
    expect(of(sched(), "SC-17").result.status).toBe("pass");
    const noStart = sched({ acts: BASE_ACTS.filter((a) => a.id !== "M0"), links: BASE_LINKS.slice(1) });
    expect(keys(of(noStart, "SC-17"))).toEqual(["error project a"]);
    expect(keys(of(sched(), "SC-17", { profile: { contractStart: "2027-02-26" } }))).toEqual(["error project d", "error M0 a"]);
    const noFinish = sched({ acts: BASE_ACTS.filter((a) => a.id !== "MF"), links: BASE_LINKS.slice(0, 2) });
    expect(keys(of(noFinish, "SC-17"))).toEqual(["error project b"]);
    expect(keys(of(sched(), "SC-17", { profile: { interimDates: [{ name: "Dry in", date: "2027-03-20" }] } }))).toEqual(["error Dry in c Dry in"]);
    expect(of(sched(), "SC-17", { profile: { interimDates: [{ name: "Finish", date: "2027-03-31" }] } }).result.status).toBe("pass");
  });

  it("SC-18 long-lead procurement shown", () => {
    expect(of(sched(), "SC-18").result.status).toBe("skipped");
    const items = { profile: { longLeadItems: [{ name: "Pumps", installActivityId: "A2" }] } };
    expect(keys(of(sched(), "SC-18", items))).toEqual(["warning A2 Pumps"]);
    const cat: CodeType = { id: "CT", name: "category", scope: "project", values: [{ id: "V1", code: "procurement", name: "Procurement" }] };
    const s = sched({ acts: withActs({ id: "P1", originalDuration: 3 }), links: [...BASE_LINKS, link("M0", "P1"), link("P1", "A1")], codeTypes: [cat], codes: [{ activityId: "P1", codeTypeId: "CT", valueId: "V1" }] });
    expect(of(s, "SC-18", items).result.status).toBe("pass");
  });

  it("SC-20 open ends", () => {
    expect(of(sched(), "SC-20").result.status).toBe("pass");
    expect(keys(of(sched({ acts: withActs({ id: "X1" }) }), "SC-20"))).toEqual(["error X1 X1 predecessor", "error X1 X1 successor"]);
    expect(of(sched({ acts: withActs({ id: "X1" }) }), "SC-20", { profile: { openEndExemptIds: ["X1"] } }).result.status).toBe("pass");
  });

  it("SC-21 dangling activities", () => {
    const s = sched({ links: [link("M0", "A1"), link("A1", "A2", "FF"), link("M0", "A2", "FF"), link("A2", "MF")] });
    expect(keys(of(s, "SC-21"))).toEqual(["error A2 A2 start"]);
    const t = sched({ links: [link("M0", "A1"), link("A1", "A2", "SS"), link("A2", "MF")] });
    expect(keys(of(t, "SC-21"))).toEqual(["error A1 A1 finish"]);
  });

  it("SC-22 relationship types allowed", () => {
    const s = sched({ links: [...BASE_LINKS, link("A1", "MF", "SF")] });
    expect(keys(of(s, "SC-22"))).toEqual(["error MF A1 SF MF"]);
    expect(keys(of(sched({ links: [...BASE_LINKS, link("A1", "A2", "FF")] }), "SC-22", { profile: { allowedRelationshipTypes: ["FS", "SS"] } }))).toEqual(["error A2 A1 FF A2"]);
  });

  it("SC-23 leads", () => {
    expect(keys(of(sched({ links: [link("M0", "A1"), link("A1", "A2", "FS", -1), link("A2", "MF")] }), "SC-23"))).toEqual(["error A2 A1 FS A2"]);
  });

  it("SC-24 positive lags", () => {
    const s = (lag: number) => sched({ links: [link("M0", "A1"), link("A1", "A2", "FS", lag), link("A2", "MF")] });
    expect(keys(of(s(2), "SC-24"))).toEqual(["warning A2 A1 FS A2"]);
    expect(of(s(2), "SC-24", { profile: { approvedLags: [{ predId: "A1", succId: "A2", type: "FS" }] } }).result.status).toBe("pass");
    expect(keys(of(s(2), "SC-24", { profile: { lagMode: "none" } }))).toEqual(["error A2 A1 FS A2"]);
    expect(of(s(5), "SC-24", { profile: { lagMode: "reasonable" } }).result.status).toBe("pass");
    expect(keys(of(s(6), "SC-24", { profile: { lagMode: "reasonable" } }))).toEqual(["warning A2 A1 FS A2"]);
  });

  it("SC-25 constraints limited to contract dates", () => {
    const s = sched({ acts: withActs(
      { id: "M0", constraint: { type: "mandatoryStart", date: "2027-03-01" } },
      { id: "A1", constraint: { type: "startOnOrAfter", date: "2027-03-02" } },
      { id: "A2", constraint: { type: "mandatoryFinish", date: "2027-03-31" }, secondaryConstraint: { type: "asLateAsPossible" } },
    ) });
    expect(keys(of(s, "SC-25"))).toEqual(["error A1 A1 a startOnOrAfter", "error A2 A2 b asLateAsPossible", "error A2 A2 c mandatoryFinish"]);
    expect(of(sched(), "SC-25").result.status).toBe("pass");
  });

  it("SC-26 contract finish shows float", () => {
    const loose = sched({ acts: withActs({ id: "MF", constraint: undefined }), project: { mustFinishBy: undefined } });
    expect(keys(of(loose, "SC-26"))).toEqual(["error MF MF"]);
    expect(of(sched({ acts: withActs({ id: "MF", constraint: undefined }), project: { mustFinishBy: "2027-03-31" } }), "SC-26").result.status).toBe("pass");
    expect(keys(of(sched({ acts: BASE_ACTS.slice(0, 3), links: BASE_LINKS.slice(0, 2) }), "SC-26"))).toEqual(["error project milestone"]);
    expect(keys(of(sched(), "SC-26", { profile: { ownerFloatActivityId: "OF" } }))).toEqual(["error project float"]);
  });

  it("SC-27 baseline within contract time", () => {
    expect(of(sched(), "SC-27").result.status).toBe("pass");
    expect(keys(of(sched(), "SC-27", { profile: { contractCompletion: "2027-03-11" } }))).toEqual(["error project finish"]);
    expect(of(updateSched(), "SC-27").result.status).toBe("notApplicable");
  });

  it("SC-28 critical and near-critical share", () => {
    expect(of(sched(), "SC-28").result.metric!.text).toBe("0 of 4 (0.0%)");
    const tight = of(sched({ project: { mustFinishBy: undefined } }), "SC-28");
    expect(keys(tight)).toEqual(["warning project share"]);
    expect(tight.result.metric!.text).toBe("4 of 4 (100.0%)");
  });

  it("SC-30 cost total equals contract value", () => {
    expect(of(sched(), "SC-30").result.status).toBe("pass");
    const r = of(sched(), "SC-30", { profile: { contractValue: 200001 } });
    expect(keys(r)).toEqual(["error project total"]);
    expect(r.findings[0]!.message).toContain("a difference of -1");
    expect(of(sched(), "SC-30", { profile: { costLoaded: false } }).result.status).toBe("skipped");
  });

  it("SC-31 cost per bid item equals bid value", () => {
    const bid: CodeType = { id: "BI", name: "Bid Item", scope: "project", values: [{ id: "B1", code: "B1", name: "Item 1" }, { id: "B2", code: "B2", name: "Item 2" }] };
    const s = sched({ codeTypes: [bid], codes: [{ activityId: "A1", codeTypeId: "BI", valueId: "B1" }] });
    const items = [{ code: "B1", valueCents: 100000 }, { code: "B2", valueCents: 100000 }];
    expect(keys(of(s, "SC-31", { profile: { bidItems: items } }))).toEqual(["error B2 item B2", "error A2 A2"]);
    const t = sched({ codeTypes: [bid], codes: [{ activityId: "A1", codeTypeId: "BI", valueId: "B1" }, { activityId: "A2", codeTypeId: "BI", valueId: "B2" }] });
    expect(of(t, "SC-31", { profile: { bidItems: items } }).result.status).toBe("pass");
  });

  it("SC-32 no negative cost", () => {
    const s = sched({ expenses: [expense("A1", 300000), expense("A2", -100000)] });
    expect(keys(of(s, "SC-32"))).toEqual(["error A2 A2"]);
  });

  it("SC-33 activities that must not carry cost", () => {
    const cat: CodeType = { id: "CT", name: "Category", scope: "project", values: [{ id: "V1", code: "Submittal", name: "Submittal" }] };
    const s = sched({ codeTypes: [cat], codes: [{ activityId: "A1", codeTypeId: "CT", valueId: "V1" }] });
    expect(keys(of(s, "SC-33"))).toEqual(["error A1 A1"]);
    expect(of(s, "SC-33", { profile: { costFreeExemptIds: ["A1"] } }).result.status).toBe("pass");
  });

  it("SC-34 work activities carry cost", () => {
    expect(keys(of(sched({ expenses: [expense("A1", 200000)] }), "SC-34"))).toEqual(["warning A2 A2"]);
    expect(of(sched(), "SC-34").result.status).toBe("pass");
  });

  it("SC-35 front-end loading", () => {
    // The first quarter of 3/1 to 3/12 is 3/1 to 3/3: three of A1's five days, three of ten work days (30%).
    expect(of(sched(), "SC-35").result.metric!.text).toBe("cost 60000 of 200000 (30.0%), work 3 of 10 (30.0%)");
    const heavy = of(sched({ expenses: [expense("A1", 900000), expense("A2", 100000)] }), "SC-35");
    expect(keys(heavy)).toEqual(["warning project quarter"]); // 54% of the cost against 45% allowed
    expect(of(sched({ expenses: [expense("A1", 150000), expense("A2", 100000)] }), "SC-35").result.status).toBe("pass"); // 36% against 45%
  });

  it("SC-36 closeout activities carry cost", () => {
    expect(of(sched(), "SC-36").result.status).toBe("skipped");
    expect(of(sched(), "SC-36", { profile: { closeoutShares: [{ activityId: "A2", basisPoints: 5000 }] } }).result.status).toBe("pass");
    expect(keys(of(sched(), "SC-36", { profile: { closeoutShares: [{ activityId: "A2", basisPoints: 5001 }, { activityId: "Z9", basisPoints: 100 }] } })))
      .toEqual(["warning Z9 Z9", "warning A2 A2"]);
  });

  it("SC-40 update cycle", () => {
    expect(keys(of(updateSched(), "SC-40", { priorDataDates: ["2027-01-15"] }))).toEqual(["error project gap 2027-01-15"]);
    expect(of(updateSched(), "SC-40", { priorDataDates: ["2027-02-08"] }).result.status).toBe("pass");
    expect(keys(of(updateSched(), "SC-40", { profile: { dataDateDay: 21 } }))).toEqual(["warning project day"]);
    expect(keys(of(updateSched(), "SC-40", { priorDataDates: ["2027-02-20"], profile: { updateCycle: { unit: "day", count: 14 } } }))).toEqual(["error project gap 2027-02-20"]);
  });

  it("SC-41 invalid dates", () => {
    const s = updateSched({ acts: withActs(...UPDATE_ACTS.filter((a) => a.id !== "A2"), { id: "A2", actualStart: "2027-03-08", remainingDuration: 3 }, { id: "X1", originalDuration: 2, constraint: { type: "mandatoryStart", date: "2027-03-02" } }) ,
      links: [...BASE_LINKS, link("M0", "X1"), link("X1", "MF")] });
    expect(keys(of(s, "SC-41"))).toEqual(["error A2 A2 actual start", "error X1 X1 forecast finish", "error X1 X1 forecast start"]);
  });

  it("SC-42 out-of-sequence progress", () => {
    const s = updateSched({ acts: withActs(...UPDATE_ACTS.filter((a) => a.id !== "A2"), { id: "A2", actualStart: "2027-03-04", remainingDuration: 2 }) });
    expect(keys(of(s, "SC-42"))).toEqual(["warning A2 A1 FS A2"]);
    expect(keys(of(s, "SC-42", { profile: { outOfSequence: "forbid" } }))).toEqual(["error A2 A1 FS A2"]);
  });

  it("SC-43 unstarted remaining duration", () => {
    const s = updateSched({ acts: withActs(...UPDATE_ACTS.filter((a) => a.id !== "A2"), { id: "A2", remainingDuration: 3 }) });
    expect(keys(of(s, "SC-43"))).toEqual(["error A2 A2"]);
  });

  it("SC-44 changes since the previous schedule", () => {
    expect(of(updateSched(), "SC-44").result.status).toBe("skipped");
    const s = updateSched({ acts: withActs(...UPDATE_ACTS.filter((a) => a.id !== "A2"), { id: "A2", originalDuration: 6, name: "Pour slab" }), links: [link("M0", "A1"), link("A1", "A2", "FS", 1), link("A2", "MF"), link("M0", "MF")] });
    const r = of(s, "SC-44", { previous: sched() });
    expect(keys(r)).toEqual(["warning A2 duration A2", "warning A2 lag A1 FS A2", "warning A2 name A2", "warning MF link added M0 FS MF"]);
    expect(of(s, "SC-44", { previous: sched(), profile: { approvedChanges: ["duration A2", "lag A1 FS A2", "name A2", "link added M0 FS MF"] } }).result.status).toBe("pass");
  });

  it("SC-45 revision trigger", () => {
    // Forecast completion 3/12; 2/22 is 14 workdays earlier, 3/1 is 9.
    expect(keys(of(updateSched(), "SC-45", { profile: { contractCompletion: "2027-02-22" } }))).toEqual(["warning MF completion"]);
    expect(of(updateSched(), "SC-45", { profile: { contractCompletion: "2027-03-01" } }).result.status).toBe("pass");
    // Lesser of 10 workdays and 50% of the 5 workdays left: 2.
    expect(keys(of(updateSched(), "SC-45", { profile: { contractCompletion: "2027-03-09", slipPercent: 50 } }))).toEqual(["warning MF completion"]);
  });

  it("SC-50 narrative report present and complete", () => {
    expect(keys(of(sched(), "SC-50", { submission: { fileName: "x.xer", fileType: "xer" } }))).toEqual(["error project narrative"]);
    const base = { 3: "Critical path: M0, A1, A2, MF.", 4: "None.", 9: "None." };
    expect(of(sched(), "SC-50", { submission: { fileName: "x.xer", fileType: "xer", narrative: base } }).result.status).toBe("pass");
    expect(keys(of(sched(), "SC-50", { submission: { fileName: "x.xer", fileType: "xer", narrative: { ...base, 3: "Critical path: M0, A1, MF.", 9: " " } } })))
      .toEqual(["warning project section 9", "warning A2 section 3 A2"]);
    const upd = { 1: "M0 reached; A1 started and finished.", 2: "A2.", 3: "A2, MF.", 4: "None.", 5: "None.", 6: "None.", 7: "None.", 8: "None.", 9: "None.", 10: "None." };
    expect(of(updateSched(), "SC-50", { previous: sched({ project: { dataDate: "2027-03-01" } }), submission: { fileName: "x.xer", fileType: "xer", narrative: upd } }).result.status).toBe("pass");
    expect(keys(of(updateSched(), "SC-50", { previous: sched(), submission: { fileName: "x.xer", fileType: "xer", narrative: { ...upd, 1: "Nothing." } } })))
      .toEqual(["warning A1 section 1 A1", "warning M0 section 1 M0"]);
  });
});

describe("DCMA 14 points", () => {
  const summary = (x: ReturnType<typeof of>) => x.findings.find((f) => f.key === "summary")!;

  it("DC-01 logic", () => {
    const pass = of(sched(), "DC-01");
    expect([pass.result.status, summary(pass).severity, pass.result.metric!.text]).toEqual(["pass", "info", "0 of 2 (0.0%)"]);
    const r = of(sched({ acts: withActs({ id: "X1" }) }), "DC-01");
    expect([r.result.status, r.result.metric!.text]).toEqual(["fail", "1 of 3 (33.3%)"]);
    expect(keys(r)).toEqual(["warning project summary", "warning X1 X1"]);
  });

  it("DC-02 leads", () => {
    const r = of(sched({ links: [link("M0", "A1"), link("A1", "A2", "FS", -1), link("A2", "MF")] }), "DC-02");
    expect([r.result.status, r.result.metric!.text]).toEqual(["fail", "1 of 2 (50.0%)"]);
    expect(keys(r)).toEqual(["warning project summary", "warning A2 A1 FS A2"]);
  });

  it("DC-03 lags", () => {
    expect(of(sched(), "DC-03").result.status).toBe("pass");
    const r = of(sched({ links: [link("M0", "A1"), link("A1", "A2", "FS", 1), link("A2", "MF")] }), "DC-03");
    expect(keys(r)).toEqual(["warning project summary", "warning A2 A1 FS A2"]);
  });

  it("DC-04 relationship types", () => {
    expect(of(sched(), "DC-04").result.metric!.text).toBe("2 of 2 (100.0%)");
    const r = of(sched({ links: [link("M0", "A1"), link("A1", "A2", "SS"), link("A1", "A2", "FF"), link("A2", "MF")] }), "DC-04");
    expect(r.result.status).toBe("fail");
    expect(summary(r).message).toBe("1 of 3 (33.3%); the limit is at least 90% finish-to-start (SS 1, FF 1, SF 0)");
    expect(keys(r)).toEqual(["warning project summary", "warning A2 A1 FF A2", "warning A2 A1 SS A2"]);
  });

  it("DC-05 hard constraints", () => {
    expect(of(sched({ acts: withActs({ id: "A1", constraint: { type: "startOnOrAfter", date: "2027-03-01" } }) }), "DC-05").result.status).toBe("pass");
    const r = of(sched({ acts: withActs({ id: "A1", constraint: { type: "finishOnOrBefore", date: "2027-03-20" } }) }), "DC-05");
    expect(keys(r)).toEqual(["warning project summary", "warning A1 A1"]);
  });

  it("DC-06 high float", () => {
    expect(of(sched(), "DC-06").result.status).toBe("pass");
    const r = of(sched({ project: { mustFinishBy: "2027-06-30" }, acts: withActs({ id: "MF", constraint: { type: "finishOnOrBefore", date: "2027-06-30" } }) }), "DC-06");
    expect([r.result.status, r.result.metric!.text]).toEqual(["fail", "2 of 2 (100.0%)"]);
  });

  it("DC-07 negative float", () => {
    expect(of(sched(), "DC-07").result.status).toBe("pass");
    const r = of(sched({ project: { mustFinishBy: "2027-03-10" } }), "DC-07");
    expect(keys(r)).toEqual(["warning project summary", "warning A1 A1", "warning A2 A2"]);
    expect(r.findings[1]!.message).toBe("A1 has -2 workdays of total float");
  });

  it("DC-08 high duration", () => {
    const long = sched({ acts: withActs({ id: "A1", originalDuration: 45 }) });
    expect(keys(of(long, "DC-08"))).toEqual(["warning project summary", "warning A1 A1"]);
    expect(of(long, "DC-08", { baseline: sched() }).result.status).toBe("pass");
    expect(of(long, "DC-08", { profile: { detailPlanningEnd: "2027-02-28" } }).result.status).toBe("pass");
  });

  it("DC-09 invalid dates", () => {
    expect(of(updateSched(), "DC-09").result.status).toBe("pass");
    const s = updateSched({ acts: withActs(...UPDATE_ACTS.filter((a) => a.id !== "A2"), { id: "A2", actualStart: "2027-03-09", remainingDuration: 3 }) });
    const r = of(s, "DC-09");
    expect([r.result.status, r.result.metric!.text]).toEqual(["fail", "1 of 1 (100.0%)"]);
    expect(keys(r)).toEqual(["warning project summary", "warning A2 A2 actual start"]);
  });

  it("DC-10 resources", () => {
    expect(of(sched(), "DC-10").result.status).toBe("pass");
    expect(keys(of(sched({ expenses: [expense("A1", 200000)] }), "DC-10"))).toEqual(["warning project summary", "warning A2 A2"]);
    expect(of(sched({ expenses: [] }), "DC-10").result.status).toBe("skipped");
  });

  it("DC-11 missed tasks", () => {
    expect(of(updateSched(), "DC-11").result.status).toBe("skipped");
    expect(of(updateSched(), "DC-11", { baseline: sched() }).result.metric!.text).toBe("0 of 1 (0.0%)");
    const r = of(updateSched(), "DC-11", { baseline: sched({ acts: withActs({ id: "A1", originalDuration: 3 }) }) });
    expect([r.result.status, r.result.metric!.text]).toEqual(["fail", "1 of 1 (100.0%)"]);
    expect(r.findings.find((f) => f.activityId === "A1")!.message).toBe("A1 was due by 2027-03-03 and finished 2027-03-05");
  });

  it("DC-12 critical path test", () => {
    const pass = of(sched(), "DC-12");
    expect([pass.result.status, pass.findings[0]!.activityId, pass.result.metric!.text]).toEqual(["pass", "A1", "600 of 600 workdays"]);
    // A1 leads A2 only from its start, so delaying A1's finish reaches nothing.
    const broken = of(sched({ links: [link("M0", "A1"), link("A1", "A2", "SS"), link("A2", "MF")] }), "DC-12");
    expect([broken.result.status, broken.findings[0]!.severity, broken.result.metric!.text]).toEqual(["fail", "warning", "0 of 600 workdays"]);
  });

  it("DC-12 passes an intact path that crosses calendars, though the finish moves a workday less", () => {
    // Found by the volume test (eval/volume in hesiod-checks-api): 149 of 600 clean, fully linked networks failed.
    // A1 delayed 600 C5 workdays finishes Fri 2029-06-22; A2 on the seven-day calendar then runs Sat 06-23 to Fri
    // 06-29 straight through the C5 holiday Wed 06-27, so MF moves 599 C5 workdays with the logic intact.
    const C5h: Calendar = { ...C5, exceptions: [{ date: "2029-06-27", working: false }] };
    const C7: Calendar = { ...C5, id: "C7", name: "Seven", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] };
    const r = of(sched({ calendars: [C5h, C7], acts: withActs({ id: "A2", calendarId: "C7", originalDuration: 7 }) }), "DC-12");
    expect([r.result.status, r.findings[0]!.activityId, r.result.metric!.text]).toEqual(["pass", "A1", "599 of 600 workdays"]);
    // A link out of the delayed activity's start carries nothing of its delay, even when it drives.
    const ss = of(sched({ calendars: [C5h, C7], links: [link("M0", "A1"), link("A1", "A2", "SS"), link("A2", "MF")] }), "DC-12");
    expect(ss.result.status).toBe("fail");
  });

  it("DC-13 critical path length index", () => {
    const pass = of(sched(), "DC-13");
    expect([pass.result.status, pass.result.metric!.text, pass.findings[0]!.activityId]).toEqual(["pass", "2.30", "MF"]);
    const r = of(sched({ project: { mustFinishBy: "2027-03-10" } }), "DC-13");
    expect([r.result.status, r.result.metric!.text, r.findings[0]!.severity]).toEqual(["fail", "0.80", "warning"]);
  });

  it("DC-14 baseline execution index", () => {
    expect(of(updateSched(), "DC-14").result.status).toBe("skipped");
    expect(of(updateSched(), "DC-14", { baseline: sched() }).result.metric!.text).toBe("1.00");
    const behind = updateSched({ acts: withActs({ id: "M0", actualStart: "2027-03-01" }, { id: "A1", actualStart: "2027-03-01", remainingDuration: 1 }) });
    const r = of(behind, "DC-14", { baseline: sched() });
    expect([r.result.status, r.result.metric!.text]).toEqual(["fail", "0.00"]);
  });
});

describe("project requirement checks", () => {
  // The base schedule: M0 on 2027-03-01, A1 2027-03-01 to 03-05, A2 03-08 to 03-12, MF on 03-12.
  const ct = (t: Partial<ContractTime>): ContractTime =>
    ({ ref: "R-001", name: "Final Completion", milestone: "final", days: 12, dayKind: "calendar", from: "start", activityId: null, ldCentsPerDay: null, ...t });
  const C7: Calendar = { ...C5, id: "C7", name: "Seven", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] };

  it("SC-60 contract times met", () => {
    expect(of(sched(), "SC-60").result.status).toBe("skipped");
    const met = of(sched(), "SC-60", { profile: { contractTimes: [ct({})] } });
    expect(met.result.status).toBe("pass");
    expect(met.findings.map((f) => `${f.severity} ${f.message}`)).toEqual(["info MF Final Completion is forecast 2027-03-12, within the contract time ending 2027-03-12"]);
    const late = of(sched(), "SC-60", { profile: { contractTimes: [ct({ days: 10, ldCentsPerDay: 50000 })] } });
    expect(late.findings.map((f) => `${f.severity} ${f.activityId} ${f.key} ${f.message}`)).toEqual([
      "error MF R-001 MF Final Completion is forecast 2027-03-12, 2 calendar days after the contract time ends 2027-03-10; liquidated damages at $500.00 a day come to $1,000.00",
    ]);
    // Working days count on the project calendar: ten workdays from Monday 1 March end Friday 12 March.
    expect(of(sched(), "SC-60", { profile: { contractTimes: [ct({ days: 10, dayKind: "working" })] } }).result.status).toBe("pass");
    expect(keys(of(sched(), "SC-60", { profile: { contractTimes: [ct({ days: 9, dayKind: "working" })] } }))).toEqual(["error MF R-001"]);
    // Substantial Completion by name; final completion counted from the day after it.
    const withSub = sched({
      acts: [...BASE_ACTS, { id: "SC", name: "Substantial completion", type: "finishMilestone", originalDuration: 0 }],
      links: [...BASE_LINKS, link("A1", "SC"), link("SC", "MF")],
    });
    const sub = ct({ ref: "R-002", name: "Substantial Completion", milestone: "substantial", days: 5 });
    expect(keys(of(withSub, "SC-60", { profile: { contractTimes: [sub, ct({ ref: "R-003", days: 7, from: "substantial" })] } })))
      .toEqual(["info MF R-003", "info SC R-002"]);
    expect(keys(of(withSub, "SC-60", { profile: { contractTimes: [sub, ct({ ref: "R-003", days: 6, from: "substantial" })] } })))
      .toEqual(["error MF R-003", "info SC R-002"]);
    expect(keys(of(sched(), "SC-60", { profile: { contractTimes: [sub] } }))).toEqual(["error R-002 R-002"]);
    expect(keys(of(sched(), "SC-60", { profile: { contractTimes: [ct({ ref: "R-004", from: "substantial" })] } }))).toEqual(["error R-004 R-004"]);
    expect(keys(of(sched(), "SC-60", { profile: { contractTimes: [ct({ milestone: "interim", name: "Milestone 1", activityId: "A1" })] } }))).toEqual(["error R-001 R-001"]);
  });

  it("SC-61 work days and hours", () => {
    expect(of(sched(), "SC-61").result.status).toBe("skipped");
    const weekdays = { days: ["mon", "tue", "wed", "thu", "fri"] as Weekday[], ref: "R-005" };
    expect(of(sched(), "SC-61", { profile: { workDays: weekdays, workHours: { start: "07:00", end: "15:00", ref: "R-006" } } }).result.status).toBe("pass");
    const seven = sched({ calendars: [C5, C7], acts: withActs({ id: "A1", calendarId: "C7" }) });
    expect(keys(of(seven, "SC-61", { profile: { workDays: weekdays } }))).toEqual(["error C7 C7 sat", "error C7 C7 sun"]);
    expect(keys(of(sched(), "SC-61", { profile: { workHours: { start: "07:00", end: "14:30", ref: "R-006" } } }))).toEqual(["warning C5 C5 hours"]);
  });

  it("SC-62 work windows and shutdown limits", () => {
    expect(of(sched(), "SC-62").result.status).toBe("skipped");
    const s = sched({ acts: withActs({ id: "A2", name: "Shutdown basin 1" }) });
    const win = (w: Partial<WorkWindow>): WorkWindow => ({ ref: "R-007", name: "Shutdown window", from: "11-01", to: "03-31", mode: "inside", keywords: ["shutdowns"], ...w });
    expect(of(s, "SC-62", { profile: { workWindows: [win({})] } }).result.status).toBe("pass");
    expect(of(s, "SC-62", { profile: { workWindows: [win({ from: "11-01", to: "03-05" })] } }).findings.map((f) => f.message))
      .toEqual(["A2 runs 2027-03-08 to 2027-03-12, outside the Shutdown window (11-01 to 03-05) on 2027-03-08"]);
    expect(of(s, "SC-62", { profile: { workWindows: [win({ from: "03-10", to: "03-20", mode: "outside" })] } }).findings.map((f) => `${f.severity} ${f.key} ${f.message}`))
      .toEqual(["error R-007 A2 A2 runs 2027-03-08 to 2027-03-12, inside the Shutdown window (03-10 to 03-20) on 2027-03-10"]);
    expect(keys(of(s, "SC-62", { profile: { workWindows: [win({ keywords: ["paving"] })] } }))).toEqual(["warning R-007 R-007"]);
    const limit = (maxHours: number) => ({ shutdownLimits: [{ ref: "R-008", name: "Shutdown limit", maxHours, keywords: ["shutdown"] }] });
    expect(of(s, "SC-62", { profile: limit(48) }).result.status).toBe("pass");
    expect(of(s, "SC-62", { profile: limit(32) }).findings.map((f) => f.message)).toEqual(["A2 lasts 40 hours; the Shutdown limit (R-008) is 32 hours"]);
  });

  it("SC-63 owner-furnished items shown", () => {
    expect(of(sched(), "SC-63").result.status).toBe("skipped");
    const item = { ownerFurnished: [{ ref: "R-009", item: "standby generator", keywords: ["standby", "generator"] }] };
    expect(keys(of(sched(), "SC-63", { profile: item }))).toEqual(["warning R-009 R-009"]);
    expect(of(sched({ acts: withActs({ id: "A1", name: "Owner delivers standby generators" }) }), "SC-63", { profile: item }).result.status).toBe("pass");
    expect(keys(of(sched({ acts: withActs({ id: "MF", name: "Standby generator in service" }) }), "SC-63", { profile: item }))).toEqual(["warning MF R-009"]);
  });

  it("SC-64 long-lead submittals shown", () => {
    expect(of(sched(), "SC-64").result.status).toBe("skipped");
    const item = { longLeadSubmittals: [{ ref: "R-010", item: "blowers", keywords: ["blowers"] }] };
    expect(keys(of(sched(), "SC-64", { profile: item }))).toEqual(["warning R-010 R-010"]);
    expect(of(sched({ acts: withActs({ id: "A1", name: "Submit blower shop drawings" }) }), "SC-64", { profile: item }).result.status).toBe("pass");
    expect(keys(of(sched({ acts: withActs({ id: "MF", name: "Blowers running" }) }), "SC-64", { profile: item }))).toEqual(["warning MF R-010"]);
  });
});
