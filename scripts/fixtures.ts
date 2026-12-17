// The synthetic fixture schedules. Every name, date, quantity and amount is invented; none comes from a real project.
//
// - sample-baseline / sample-update: the invented pump station sample (src/sample.ts) as planned and two weeks in.
// - grid-200: a 200-activity network built from a fixed seed: ten parallel trades of twenty activities each, tied
//   across trades, with a few deliberate problems for the health checks (an open end, a lead, a long lag, a hard
//   constraint, a start-to-finish link and one long activity).

import type { Activity, Relationship, Schedule } from "../src/engine/model";
import { SAMPLE, SAMPLE_BASELINE } from "../src/sample";
import { writeSchedule, type ScheduleFormat } from "../src/io";

/** A small deterministic generator (a linear congruential sequence), so the same seed builds the same network. */
function sequence(seed: number) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 2 ** 32; };
}

export function grid(seed = 7): Schedule {
  const rnd = sequence(seed);
  const trades = ["Earthwork", "Underground", "Foundations", "Structure", "Envelope", "Mechanical", "Electrical", "Controls", "Finishes", "Sitework"];
  const acts: Activity[] = [];
  const rels: Relationship[] = [];
  const id = (t: number, k: number) => `G${String(t + 1).padStart(2, "0")}${String(k * 10 + 10).padStart(3, "0")}`;
  acts.push({ id: "G00000", name: "Start", wbsId: "W0", calendarId: "C5", type: "startMilestone", durationType: "fixedDurationAndUnits",
    percentCompleteType: "duration", originalDuration: 0, percentComplete: 0 });
  acts.push({ id: "G99999", name: "Finish", wbsId: "W0", calendarId: "C5", type: "finishMilestone", durationType: "fixedDurationAndUnits",
    percentCompleteType: "duration", originalDuration: 0, percentComplete: 0 });
  trades.forEach((trade, t) => {
    for (let k = 0; k < 20; k++) {
      acts.push({
        id: id(t, k), name: `${trade} step ${k + 1}`, wbsId: `W${t + 1}`, calendarId: t === 3 && k % 5 === 4 ? "C7" : "C5",
        type: "task", durationType: "fixedDurationAndUnits", percentCompleteType: "duration",
        originalDuration: 1 + Math.floor(rnd() * 12), percentComplete: 0,
      });
      if (k === 0) rels.push({ predId: "G00000", succId: id(t, k), type: "FS", lag: t * 2 });
      else rels.push({ predId: id(t, k - 1), succId: id(t, k), type: "FS", lag: 0 });
      if (t > 0 && k > 0 && rnd() < 0.35) rels.push({ predId: id(t - 1, k), succId: id(t, k), type: rnd() < 0.5 ? "FS" : "SS", lag: 0 });
    }
    if (t !== 9) rels.push({ predId: id(t, 19), succId: "G99999", type: "FS", lag: 0 });
  });
  // Deliberate problems for the checks.
  const at = (x: string) => acts.find((a) => a.id === x)!;
  at(id(4, 7)).originalDuration = 60;
  at(id(5, 3)).constraint = { type: "mandatoryStart", date: "2028-04-03" };
  rels.push({ predId: id(6, 4), succId: id(7, 6), type: "FS", lag: -2 });
  rels.push({ predId: id(1, 9), succId: id(2, 12), type: "FS", lag: 15 });
  rels.push({ predId: id(8, 2), succId: id(8, 5), type: "SF", lag: 0 });
  // Sitework's last step drives nothing: an open end.
  return {
    project: { id: "GRID-200", name: "Synthetic grid network", start: "2028-01-03", defaultCalendarId: "C5", lagCalendar: "successor", progressMode: "retainedLogic" },
    calendars: [
      { id: "C5", name: "Five-day week", scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8,
        exceptions: [{ date: "2028-01-17", working: false, name: "Winter holiday" }, { date: "2028-05-29", working: false, name: "Spring holiday" }] },
      { id: "C7", name: "Seven-day cure", scope: "project", workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], hoursPerDay: 8, exceptions: [] },
    ],
    wbs: [{ id: "W0", code: "GRID", name: "Synthetic grid network", seq: 1 },
      ...trades.map((name, t) => ({ id: `W${t + 1}`, code: `GRID.${t + 1}`, name, parentId: "W0", seq: t + 1 }))],
    activities: acts,
    relationships: rels,
    resources: [], assignments: [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
  };
}

export const FIXTURE_SCHEDULES: Record<string, Schedule> = {
  "sample-baseline": SAMPLE_BASELINE,
  "sample-update": SAMPLE,
  "grid-200": grid(),
};

export const EXTENSIONS: Record<ScheduleFormat, string> = { xer: ".xer", p6xml: ".p6.xml", mspdi: ".mspdi.xml" };

/** Every fixture file: name to bytes. */
export function fixtureFiles(): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const [name, s] of Object.entries(FIXTURE_SCHEDULES)) {
    for (const format of ["xer", "p6xml", "mspdi"] as const) out.set(`${name}${EXTENSIONS[format]}`, writeSchedule(s, format).bytes);
  }
  return out;
}
