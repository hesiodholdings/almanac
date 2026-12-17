// An invented sample schedule: a small pump station upgrade with two weeks of progress, and two activity
// codes (area and responsibility) to group by. Every name, date and amount here is made up for the sample.
import type { Activity, Relationship, Schedule } from "./engine/model";

type Row = [id: string, name: string, wbsId: string, days: number, extra?: Partial<Activity>];

const rows: Row[] = [
  ["A1000", "Notice to proceed", "W1", 0, { type: "startMilestone", actualStart: "2027-03-01", actualFinish: "2027-03-01", percentComplete: 100 }],
  ["A1010", "Mobilize to site", "W1", 3, { actualStart: "2027-03-02", actualFinish: "2027-03-04", percentComplete: 100 }],
  ["A1020", "Submittals: pumps and motors", "W1", 10, { actualStart: "2027-03-02", remainingDuration: 2, percentComplete: 80 }],
  ["A1030", "Fabricate and deliver pumps", "W1", 40],
  ["A1040", "Excavate wet well", "W2", 8, { actualStart: "2027-03-08", remainingDuration: 3, percentComplete: 62 }],
  ["A1050", "Place base slab", "W3", 3],
  ["A1060", "Cure base slab", "W3", 7, { calendarId: "C7" }],
  ["A1070", "Form and place walls", "W3", 12],
  ["A1080", "Backfill wet well", "W2", 5],
  ["A1090", "Set pumps and piping", "W4", 4],
  ["A1100", "Electrical and controls", "W4", 15],
  ["A1110", "Start-up and testing", "W4", 5],
  ["A1120", "Site restoration", "W2", 6],
  ["A1130", "Substantial completion", "W5", 0, { type: "finishMilestone", constraint: { type: "finishOnOrBefore", date: "2027-08-31" } }],
];

const links: [pred: string, succ: string, type?: Relationship["type"], lag?: number][] = [
  ["A1000", "A1010"], ["A1000", "A1020"], ["A1020", "A1030"], ["A1010", "A1040"], ["A1040", "A1050"],
  ["A1050", "A1060"], ["A1060", "A1070"], ["A1070", "A1080"], ["A1070", "A1090"], ["A1030", "A1090"],
  ["A1090", "A1100", "SS", 2], ["A1090", "A1110"], ["A1100", "A1110"], ["A1080", "A1120"], ["A1110", "A1130"],
  ["A1120", "A1130"],
];

const activity = ([id, name, wbsId, days, extra]: Row): Activity => ({
  id, name, wbsId, calendarId: "C5", type: "task", durationType: "fixedDurationAndUnits",
  percentCompleteType: "duration", originalDuration: days, percentComplete: 0, ...extra,
});

export const SAMPLE: Schedule = {
  project: {
    id: "SAMPLE-1", name: "Sample pump station upgrade", start: "2027-03-01", dataDate: "2027-03-15",
    defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "retainedLogic",
  },
  calendars: [
    {
      id: "C5", name: "Five-day week", scope: "project", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8,
      exceptions: [
        { date: "2027-05-31", working: false, name: "Spring holiday" },
        { date: "2027-07-05", working: false, name: "Summer holiday" },
      ],
    },
    {
      id: "C7", name: "Seven-day week", scope: "project", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
      hoursPerDay: 8, exceptions: [],
    },
  ],
  wbs: [
    { id: "W0", code: "SAMPLE", name: "Sample pump station upgrade", seq: 1 },
    { id: "W1", code: "SAMPLE.1", name: "General and procurement", parentId: "W0", seq: 1 },
    { id: "W2", code: "SAMPLE.2", name: "Site work", parentId: "W0", seq: 2 },
    { id: "W3", code: "SAMPLE.3", name: "Wet well structure", parentId: "W0", seq: 3 },
    { id: "W4", code: "SAMPLE.4", name: "Mechanical and electrical", parentId: "W0", seq: 4 },
    { id: "W5", code: "SAMPLE.5", name: "Completion", parentId: "W0", seq: 5 },
  ],
  activities: rows.map(activity),
  relationships: links.map(([predId, succId, type = "FS", lag = 0]) => ({ predId, succId, type, lag })),
  resources: [
    { id: "R1", name: "Concrete crew", type: "labor", unitsPerDay: 32, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 8_500 }] },
    { id: "R2", name: "Electrician", type: "labor", unitsPerDay: 8, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 11_000 }] },
    { id: "R3", name: "Excavator", type: "nonlabor", unitsPerDay: 8, rates: [{ effectiveDate: "2027-01-01", centsPerUnit: 15_000 }] },
  ],
  assignments: [
    { id: "AS1", activityId: "A1040", resourceId: "R3", budgetedUnits: 64, actualUnits: 40, remainingUnits: 24,
      budgetedCost: 960_000, actualCost: 600_000, remainingCost: 360_000 },
    { id: "AS2", activityId: "A1050", resourceId: "R1", budgetedUnits: 96, actualUnits: 0, remainingUnits: 96,
      budgetedCost: 816_000, actualCost: 0, remainingCost: 816_000 },
    { id: "AS3", activityId: "A1070", resourceId: "R1", budgetedUnits: 384, actualUnits: 0, remainingUnits: 384,
      budgetedCost: 3_264_000, actualCost: 0, remainingCost: 3_264_000 },
    { id: "AS4", activityId: "A1100", resourceId: "R2", budgetedUnits: 240, actualUnits: 0, remainingUnits: 240,
      budgetedCost: 2_640_000, actualCost: 0, remainingCost: 2_640_000 },
  ],
  costAccounts: [],
  expenses: [
    { id: "E1", activityId: "A1030", name: "Pumps and motors", budgetedCost: 18_500_000, actualCost: 0, remainingCost: 18_500_000 },
  ],
  codeTypes: [
    {
      id: "CT1", name: "Area", scope: "project",
      values: [
        { id: "V1", code: "SITE", name: "Site" },
        { id: "V2", code: "WW", name: "Wet well" },
        { id: "V3", code: "WW.IN", name: "Wet well interior", parentId: "V2" },
      ],
    },
    {
      id: "CT2", name: "Responsibility", scope: "project",
      values: [
        { id: "V4", code: "GC", name: "General contractor" },
        { id: "V5", code: "EL", name: "Electrical subcontractor" },
      ],
    },
  ],
  codeAssignments: (
    [
      ["A1010", "CT1", "V1"], ["A1040", "CT1", "V2"], ["A1050", "CT1", "V2"], ["A1060", "CT1", "V2"], ["A1070", "CT1", "V2"],
      ["A1080", "CT1", "V1"], ["A1090", "CT1", "V3"], ["A1100", "CT1", "V3"], ["A1110", "CT1", "V3"], ["A1120", "CT1", "V1"],
      ["A1010", "CT2", "V4"], ["A1040", "CT2", "V4"], ["A1050", "CT2", "V4"], ["A1060", "CT2", "V4"], ["A1070", "CT2", "V4"],
      ["A1080", "CT2", "V4"], ["A1090", "CT2", "V4"], ["A1100", "CT2", "V5"], ["A1110", "CT2", "V5"], ["A1120", "CT2", "V4"],
    ] as const
  ).map(([activityId, codeTypeId, valueId]) => ({ activityId, codeTypeId, valueId })),
};

const BASELINE_DURATIONS: Record<string, number> = { A1070: 10, A1100: 12 };

/**
 * The sample's invented baseline, so Compare and the baseline checks have something to read on first open: no
 * progress, two shorter durations, a longer start-to-start lag, and site restoration not yet planned.
 */
export const SAMPLE_BASELINE: Schedule = {
  ...SAMPLE,
  project: { ...SAMPLE.project, dataDate: undefined },
  activities: SAMPLE.activities
    .filter((a) => a.id !== "A1120")
    .map(({ actualStart: _s, actualFinish: _f, remainingDuration: _r, ...a }) =>
      ({ ...a, percentComplete: 0, originalDuration: BASELINE_DURATIONS[a.id] ?? a.originalDuration })),
  relationships: SAMPLE.relationships
    .filter((r) => r.predId !== "A1120" && r.succId !== "A1120")
    .map((r) => (r.predId === "A1090" && r.succId === "A1100" ? { ...r, lag: 3 } : r))
    .concat([{ predId: "A1080", succId: "A1130", type: "FS", lag: 0 }]),
  assignments: SAMPLE.assignments.map((x) => ({ ...x, actualUnits: 0, remainingUnits: x.budgetedUnits, actualCost: 0, remainingCost: x.budgetedCost })),
  expenses: SAMPLE.expenses.map((x) => ({ ...x, actualCost: 0, remainingCost: x.budgetedCost })),
  codeAssignments: SAMPLE.codeAssignments.filter((c) => c.activityId !== "A1120"),
};
