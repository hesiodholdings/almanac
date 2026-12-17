import { describe, expect, it } from "vitest";
import g1 from "./golden/g1.json";
import g2 from "./golden/g2.json";
import { scheduleFromGolden } from "./helpers/golden-model";
import type { Calendar } from "../src/engine/model";
import {
  countWorkdays, dateOf, dayNumber, finishAtOrAfter, finishAtOrBefore, finishFrom, hoursToWorkdays, isWorkday,
  movePoint, nextWorkday, prevWorkday, startAtOrAfter, startAtOrBefore, startFrom, weekdayOf, workCalendar,
  workCalendars, workdaysToHours, type Point,
} from "../src/engine/calendar";

const g1Cals = workCalendars(scheduleFromGolden(g1).calendars);
const g1Cal = (id: string) => g1Cals.get(id)!;

const cal = (over: Partial<Calendar> & { id: string }): Calendar => ({
  name: over.id, scope: "global", workweek: ["mon", "tue", "wed", "thu", "fri"], hoursPerDay: 8, exceptions: [], ...over,
});
const one = (c: Calendar, others: Calendar[] = []) => workCalendar([c, ...others], c.id);
const C5 = one(cal({ id: "C5" }));

describe("day numbers", () => {
  it("counts from 1970-01-01 and round-trips", () => {
    expect(dayNumber("1970-01-01")).toBe(0);
    expect(dayNumber("1969-12-31")).toBe(-1);
    expect(dayNumber("2000-03-01") - dayNumber("2000-02-28")).toBe(2);
    expect(dayNumber("2100-03-01") - dayNumber("2100-02-28")).toBe(1);
    expect(dayNumber("2027-03-01") - dayNumber("2027-02-28")).toBe(1);
    for (let n = dayNumber("1999-12-25"); n < dayNumber("2001-01-10"); n++) expect(dayNumber(dateOf(n))).toBe(n);
    expect(dateOf(dayNumber("2028-02-29"))).toBe("2028-02-29");
  });

  it("rejects text that is not a date", () => {
    expect(() => dayNumber("2027-02-29")).toThrow(RangeError);
    expect(() => dayNumber("2027-3-1")).toThrow(RangeError);
    expect(() => dateOf(1.5)).toThrow(RangeError);
  });

  it("names weekdays", () => {
    expect(weekdayOf("1970-01-01")).toBe("thu");
    expect(weekdayOf("2027-03-01")).toBe("mon");
    expect(weekdayOf("2027-03-12")).toBe("fri");
    expect(weekdayOf("1969-12-28")).toBe("sun");
  });
});

describe("golden G1 calendar steps", () => {
  it("reproduces every step in the golden file", () => {
    for (const st of g1.calendarSteps) {
      const c = g1Cal(st.calendar);
      const label = JSON.stringify(st);
      if (st.op === "next") expect(nextWorkday(c, st.date!), label).toBe(st.result);
      else if (st.op === "finish") expect(finishFrom(c, st.start!, st.days!), label).toBe(st.result);
      else if (st.op === "start") expect(startFrom(c, st.finish!, st.days!), label).toBe(st.result);
      else if (st.op === "count") expect(countWorkdays(c, st.from as string, st.to!), label).toBe(st.result);
      else if (st.op === "move") expect(movePoint(c, st.from as Point, st.lag!), label).toEqual(st.result);
      else throw new Error(`unknown step ${label}`);
    }
    expect(g1.calendarSteps).toHaveLength(18);
  });

  it("spans every G1 activity's early and late dates and counts its total float", () => {
    const acts = new Map(g1.activities.map((a) => [a.id, a]));
    for (const r of g1.results) {
      const a = acts.get(r.id)!;
      const c = g1Cal(a.calendar);
      for (const d of [r.earlyStart, r.earlyFinish, r.lateStart, r.lateFinish]) expect(isWorkday(c, d), r.id).toBe(true);
      expect(finishFrom(c, r.earlyStart, a.duration), r.id).toBe(r.earlyFinish);
      expect(startFrom(c, r.lateFinish, a.duration), r.id).toBe(r.lateStart);
      expect(countWorkdays(c, r.earlyStart, r.lateStart), r.id).toBe(r.totalFloat);
      expect(countWorkdays(c, r.earlyFinish, r.lateFinish), r.id).toBe(r.totalFloat);
    }
  });

  it("asks the successor dates G1's forward pass worked out (rule 5)", () => {
    // A110 SF 0 to A050: start of Mon 4/5 asks the C7 finish Sun 4/4.
    expect(finishAtOrAfter(g1Cal("C7"), { date: "2027-04-05", edge: "start" })).toBe("2027-04-04");
    // A090 FS 0 to A110: end of Fri 4/2 asks the C5 start Mon 4/5.
    expect(startAtOrAfter(g1Cal("C5"), { date: "2027-04-02", edge: "end" })).toBe("2027-04-05");
    // A080 FS 0 to A090: end of Fri 3/26 asks the C7 start Sat 3/27.
    expect(startAtOrAfter(g1Cal("C7"), { date: "2027-03-26", edge: "end" })).toBe("2027-03-27");
    // A100 FF 2 to A110: end of Thu 3/25 moved two C5 days lands at the end of Mon 3/29; finish Mon 3/29.
    const p = movePoint(g1Cal("C5"), { date: "2027-03-25", edge: "end" }, 2);
    expect(finishAtOrAfter(g1Cal("C5"), p)).toBe("2027-03-29");
    // Backward: A080 must finish by Sun 3/28; the latest C5 workday ending by then is Fri 3/26.
    expect(finishAtOrBefore(g1Cal("C5"), { date: "2027-03-28", edge: "end" })).toBe("2027-03-26");
    expect(startAtOrBefore(g1Cal("C5"), { date: "2027-04-06", edge: "start" })).toBe("2027-04-05");
  });

  it("spans every G2 activity not yet started in both progress modes", () => {
    const cals = workCalendars(scheduleFromGolden(g2).calendars);
    const acts = new Map(g2.activities.map((a) => [a.id, a]));
    let n = 0;
    for (const mode of [g2.modes.retainedLogic, g2.modes.progressOverride]) {
      for (const r of mode.results) {
        if (r.status !== "notStarted") continue;
        const a = acts.get(r.id)!;
        const c = cals.get(a.calendar)!;
        expect(finishFrom(c, r.earlyStart!, a.duration), r.id).toBe(r.earlyFinish);
        expect(startFrom(c, r.lateFinish!, a.duration), r.id).toBe(r.lateStart);
        expect(countWorkdays(c, r.earlyFinish!, r.lateFinish!), r.id).toBe(r.totalFloat);
        n++;
      }
    }
    expect(n).toBe(50);
  });
});

describe("work week and exceptions", () => {
  it("works the weekdays of the work week only", () => {
    expect(isWorkday(C5, "2027-03-05")).toBe(true);
    expect(isWorkday(C5, "2027-03-06")).toBe(false);
    const fourTen = one(cal({ id: "K", workweek: ["mon", "tue", "wed", "thu"], hoursPerDay: 10 }));
    expect(nextWorkday(fourTen, "2027-03-05")).toBe("2027-03-08");
    expect(finishFrom(fourTen, "2027-03-01", 5)).toBe("2027-03-08");
  });

  it("skips holidays and works extra workdays", () => {
    const c = one(cal({ id: "X", exceptions: [
      { date: "2027-03-12", working: false, name: "Holiday" },
      { date: "2027-03-13", working: true, name: "Make-up Saturday" },
    ] }));
    expect(isWorkday(c, "2027-03-12")).toBe(false);
    expect(isWorkday(c, "2027-03-13")).toBe(true);
    expect(nextWorkday(c, "2027-03-12")).toBe("2027-03-13");
    expect(finishFrom(c, "2027-03-11", 3)).toBe("2027-03-15");
    expect(countWorkdays(c, "2027-03-08", "2027-03-15")).toBe(5);
  });

  it("inherits exceptions from the base chain, the nearest calendar winning", () => {
    const root = cal({ id: "R", exceptions: [{ date: "2027-07-05", working: false }, { date: "2027-12-24", working: false }] });
    const mid = cal({ id: "M", baseCalendarId: "R", exceptions: [{ date: "2027-11-26", working: false }] });
    const leaf = cal({ id: "L", baseCalendarId: "M", workweek: ["mon", "tue", "wed", "thu", "fri", "sat"], hoursPerDay: 10,
      exceptions: [{ date: "2027-12-24", working: true }] });
    const c = workCalendar([leaf, root, mid], "L");
    expect(isWorkday(c, "2027-07-05")).toBe(false);
    expect(isWorkday(c, "2027-11-26")).toBe(false);
    expect(isWorkday(c, "2027-12-24")).toBe(true);
    expect(isWorkday(c, "2027-07-10")).toBe(true); // a Saturday: the work week is the calendar's own
    expect(c.hoursPerDay).toBe(10);
    expect(isWorkday(workCalendar([leaf, root, mid], "M"), "2027-12-24")).toBe(false);
  });

  it("refuses a missing calendar and a loop of bases", () => {
    expect(() => workCalendar([], "Z")).toThrow(RangeError);
    const a = cal({ id: "A", baseCalendarId: "B" }), b = cal({ id: "B", baseCalendarId: "A" });
    expect(() => workCalendar([a, b], "A")).toThrow(/loop/);
  });

  it("works a calendar whose only workdays are exceptions, and stops past the last one", () => {
    const c = one(cal({ id: "E", workweek: [], exceptions: [
      { date: "2027-05-02", working: true }, { date: "2027-05-09", working: true },
    ] }));
    expect(nextWorkday(c, "2027-05-03")).toBe("2027-05-09");
    expect(prevWorkday(c, "2027-05-08")).toBe("2027-05-02");
    expect(finishFrom(c, "2027-05-02", 2)).toBe("2027-05-09");
    expect(() => nextWorkday(c, "2027-05-10")).toThrow(RangeError);
    expect(() => prevWorkday(c, "2027-05-01")).toThrow(RangeError);
  });

  it("builds every calendar of a schedule the same way each time", () => {
    const cals = scheduleFromGolden(g1).calendars;
    const a = workCalendars(cals), b = workCalendars([...cals].reverse());
    expect([...a.keys()]).toEqual(["C5", "C7"]);
    expect([...b.keys()]).toEqual(["C5", "C7"]);
    expect(JSON.stringify([...a.get("C5")!.exceptions])).toBe(JSON.stringify([...b.get("C5")!.exceptions]));
  });
});

describe("counting and moving", () => {
  it("finishes on the start day for one day and refuses spans that do not start on a workday", () => {
    expect(finishFrom(C5, "2027-03-05", 1)).toBe("2027-03-05");
    expect(startFrom(C5, "2027-03-05", 1)).toBe("2027-03-05");
    expect(finishFrom(C5, "2027-03-05", 2)).toBe("2027-03-08");
    expect(() => finishFrom(C5, "2027-03-06", 2)).toThrow(RangeError);
    expect(() => startFrom(C5, "2027-03-07", 2)).toThrow(RangeError);
    expect(() => finishFrom(C5, "2027-03-05", 0)).toThrow(RangeError);
    expect(() => finishFrom(C5, "2027-03-05", 1.5)).toThrow(RangeError);
  });

  it("counts workdays up to, not including, the end date, negative when it is earlier", () => {
    expect(countWorkdays(C5, "2027-03-01", "2027-03-01")).toBe(0);
    expect(countWorkdays(C5, "2027-03-01", "2027-03-08")).toBe(5);
    expect(countWorkdays(C5, "2027-03-08", "2027-03-01")).toBe(-5);
    expect(countWorkdays(C5, "2027-03-06", "2027-03-08")).toBe(0);
  });

  it("moves a point forward to the end of a workday and back to the start of one", () => {
    expect(movePoint(C5, { date: "2027-03-05", edge: "end" }, 1)).toEqual({ date: "2027-03-08", edge: "end" });
    expect(movePoint(C5, { date: "2027-03-08", edge: "start" }, -1)).toEqual({ date: "2027-03-05", edge: "start" });
    expect(movePoint(C5, { date: "2027-03-06", edge: "start" }, 1)).toEqual({ date: "2027-03-08", edge: "end" });
    expect(movePoint(C5, { date: "2027-03-06", edge: "end" }, -2)).toEqual({ date: "2027-03-04", edge: "start" });
    // A zero lag leaves the point where it is, even on a day off.
    expect(movePoint(C5, { date: "2027-03-06", edge: "end" }, 0)).toEqual({ date: "2027-03-06", edge: "end" });
    expect(() => movePoint(C5, { date: "2027-03-06", edge: "end" }, 0.5)).toThrow(RangeError);
  });

  it("treats the end of one day and the start of the next as one point", () => {
    const a = movePoint(C5, { date: "2027-03-05", edge: "end" }, 3);
    const b = movePoint(C5, { date: "2027-03-06", edge: "start" }, 3);
    expect(a).toEqual(b);
    expect(startAtOrAfter(C5, { date: "2027-03-05", edge: "end" })).toBe("2027-03-08");
    expect(startAtOrAfter(C5, { date: "2027-03-05", edge: "start" })).toBe("2027-03-05");
    expect(finishAtOrAfter(C5, { date: "2027-03-08", edge: "start" })).toBe("2027-03-08");
    expect(finishAtOrAfter(C5, { date: "2027-03-06", edge: "start" })).toBe("2027-03-05");
  });
});

describe("hours per day", () => {
  it("turns hours into whole workdays on the calendar's hours per day", () => {
    expect(hoursToWorkdays(C5, 40)).toEqual({ days: 5, exact: true });
    expect(hoursToWorkdays(C5, 0)).toEqual({ days: 0, exact: true });
    expect(hoursToWorkdays(C5, -16)).toEqual({ days: -2, exact: true });
    expect(hoursToWorkdays(C5, 12)).toEqual({ days: 2, exact: false });
    expect(hoursToWorkdays(C5, -12)).toEqual({ days: -2, exact: false });
    expect(hoursToWorkdays(C5, 11)).toEqual({ days: 1, exact: false });
    expect(hoursToWorkdays(C5, 3)).toEqual({ days: 0, exact: false });
    const ten = one(cal({ id: "T", hoursPerDay: 10 }));
    expect(hoursToWorkdays(ten, 40)).toEqual({ days: 4, exact: true });
    const odd = one(cal({ id: "O", hoursPerDay: 7.6 }));
    expect(hoursToWorkdays(odd, 22.8)).toEqual({ days: 3, exact: true });
    expect(() => hoursToWorkdays(C5, Number.NaN)).toThrow(RangeError);
  });

  it("turns workdays back into hours", () => {
    expect(workdaysToHours(C5, 5)).toBe(40);
    expect(workdaysToHours(one(cal({ id: "D", hoursPerDay: 24, workweek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] })), 3)).toBe(72);
  });
});
