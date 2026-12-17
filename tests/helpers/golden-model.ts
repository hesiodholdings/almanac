import type { Activity, Schedule, Weekday } from "../../src/engine/model";

// Builds a schedule model from a golden file's network. Golden durations are whole workdays and every activity is a
// task with fixed duration, as docs/G1.md and G2.md work them.

type GoldenActivity = {
  id: string; name: string; calendar: string; duration: number; wbs?: string;
  constraint?: { type: string; date: string };
  actualStart?: string; actualFinish?: string; remainingDuration?: number;
};
type Golden = {
  id: string; title: string;
  project: { start: string; dataDate?: string };
  calendars: { id: string; name: string; workweek: string[]; holidays: { date: string; name: string }[] }[];
  wbs?: { id: string; name: string }[];
  activities: GoldenActivity[];
  relationships: { pred: string; succ: string; type: string; lag: number }[];
};

export function scheduleFromGolden(g: Golden): Schedule {
  const wbs = g.wbs?.length ? g.wbs : [{ id: "1", name: g.title }];
  return {
    project: {
      id: g.id, name: g.title, start: g.project.start, dataDate: g.project.dataDate,
      defaultCalendarId: g.calendars[0]!.id, lagCalendar: "successor", progressMode: "retainedLogic",
    },
    calendars: g.calendars.map((c) => ({
      id: c.id, name: c.name, scope: "global", workweek: c.workweek as Weekday[], hoursPerDay: 8,
      exceptions: c.holidays.map((h) => ({ date: h.date, working: false, name: h.name })),
    })),
    wbs: wbs.map((w, i) => ({ id: w.id, code: w.id, name: w.name, seq: i + 1 })),
    activities: g.activities.map((a): Activity => ({
      id: a.id, name: a.name, wbsId: a.wbs ?? wbs[0]!.id, calendarId: a.calendar, type: "task",
      durationType: "fixedDurationAndUnits", percentCompleteType: "duration",
      originalDuration: a.duration, remainingDuration: a.remainingDuration,
      actualStart: a.actualStart, actualFinish: a.actualFinish,
      percentComplete: a.actualFinish ? 100 : a.actualStart && a.remainingDuration !== undefined
        ? Math.round(((a.duration - a.remainingDuration) / a.duration) * 100) : 0,
      constraint: a.constraint ? { type: a.constraint.type as "startOnOrAfter", date: a.constraint.date } : undefined,
    })),
    relationships: g.relationships.map((r) => ({
      predId: r.pred, succId: r.succ, type: r.type as "FS", lag: r.lag,
    })),
    resources: [], assignments: [], costAccounts: [], expenses: [], codeTypes: [], codeAssignments: [],
  };
}
