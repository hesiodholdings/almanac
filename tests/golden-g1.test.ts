import { describe, expect, it } from "vitest";
import g1 from "./golden/g1.json";
import md from "../docs/G1.md?raw";

// Checks that the hand-worked G1 file agrees with itself under the rules in docs/G1.md. The engine items
// (E1, E2, E4) reproduce these numbers from the network alone; this test only checks the working.

type Cal = { id: string; workweek: string[]; holidays: { date: string }[] };
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MS = 86_400_000;
const num = (d: string) => Date.parse(`${d}T00:00:00Z`) / MS;
const cals = new Map<string, Cal>(g1.calendars.map((c) => [c.id, c]));
const cal = (id: string) => cals.get(id)!;
const works = (c: Cal, n: number) =>
  c.workweek.includes(DAYS[new Date(n * MS).getUTCDay()]!) && !c.holidays.some((h) => num(h.date) === n);

// A point is the boundary at the start of day p; the end of day d is the point d + 1.
const point = (date: string, edge: string) => num(date) + (edge === "end" ? 1 : 0);
const next = (c: Cal, n: number) => { while (!works(c, n)) n++; return n; };
const finishOf = (c: Cal, s: number, days: number) => { let n = s; for (let k = 1; k < days;) if (works(c, ++n)) k++; return n; };
const startOf = (c: Cal, f: number, days: number) => { let n = f; for (let k = 1; k < days;) if (works(c, --n)) k++; return n; };
const count = (c: Cal, a: number, b: number) => { let k = 0; for (let n = a; n < b; n++) if (works(c, n)) k++; return k; };
const move = (c: Cal, p: number, lag: number) => {
  let n = lag > 0 ? p - 1 : p;
  for (let k = 0; k < Math.abs(lag);) { n += Math.sign(lag); if (works(c, n)) k++; }
  return lag > 0 ? n + 1 : n;
};

const acts = new Map(g1.activities.map((a) => [a.id, a]));
const res = new Map(g1.results.map((r) => [r.id, r]));
type Dates = { s: number; f: number };
const early = (id: string): Dates => ({ s: num(res.get(id)!.earlyStart), f: num(res.get(id)!.earlyFinish) });
const late = (id: string): Dates => ({ s: num(res.get(id)!.lateStart), f: num(res.get(id)!.lateFinish) });

// The successor date a relationship asks for: ["s", earliest start] or ["f", earliest finish].
function asks(r: (typeof g1.relationships)[number], pred: Dates): ["s" | "f", number] {
  const c = cal(acts.get(r.succ)!.calendar);
  const q = move(c, r.type[0] === "F" ? pred.f + 1 : pred.s, r.lag);
  return r.type[1] === "S" ? ["s", next(c, q)] : ["f", next(c, q - 1)];
}
const holds = (r: (typeof g1.relationships)[number], dates: (id: string) => Dates) => {
  const [edge, d] = asks(r, dates(r.pred));
  return edge === "s" ? dates(r.succ).s >= d : dates(r.succ).f >= d;
};

describe("golden G1", () => {
  it("has the shape the item asks for", () => {
    expect(g1.activities).toHaveLength(12);
    expect(new Set(g1.relationships.map((r) => r.type))).toEqual(new Set(["FS", "SS", "FF", "SF"]));
    expect(g1.relationships.some((r) => r.lag > 0)).toBe(true);
    expect(g1.relationships.some((r) => r.lag < 0)).toBe(true);
    expect(g1.calendars.map((c) => c.workweek.length).sort()).toEqual([5, 7]);
    expect(g1.calendars.flatMap((c) => c.holidays)).toHaveLength(2);
    expect(g1.activities.filter((a) => "constraint" in a).map((a) => a.constraint!.type)).toEqual(["startOnOrAfter"]);
    expect(g1.results.map((r) => r.id)).toEqual(g1.activities.map((a) => a.id));
  });

  it("reproduces every calendar step", () => {
    for (const st of g1.calendarSteps) {
      const c = cal(st.calendar);
      const label = JSON.stringify(st);
      if (st.op === "next") expect(next(c, num(st.date!)), label).toBe(num(st.result as string));
      if (st.op === "finish") expect(finishOf(c, num(st.start!), st.days!), label).toBe(num(st.result as string));
      if (st.op === "start") expect(startOf(c, num(st.finish!), st.days!), label).toBe(num(st.result as string));
      if (st.op === "count") expect(count(c, num(st.from as string), num(st.to!)), label).toBe(st.result);
      if (st.op === "move") {
        const from = st.from as { date: string; edge: string };
        const to = st.result as { date: string; edge: string };
        expect(move(c, point(from.date, from.edge), st.lag!), label).toBe(point(to.date, to.edge));
      }
    }
  });

  it("puts every date on a workday and spans the duration on the activity calendar", () => {
    for (const a of g1.activities) {
      const c = cal(a.calendar);
      const e = early(a.id), l = late(a.id);
      for (const n of [e.s, e.f, l.s, l.f]) expect(works(c, n), a.id).toBe(true);
      expect(finishOf(c, e.s, a.duration), a.id).toBe(e.f);
      expect(finishOf(c, l.s, a.duration), a.id).toBe(l.f);
    }
  });

  it("meets every relationship and constraint in early and late dates, and the drivers are tight", () => {
    for (const r of g1.relationships) {
      expect(holds(r, early), `${r.pred} ${r.type} ${r.succ} early`).toBe(true);
      expect(holds(r, late), `${r.pred} ${r.type} ${r.succ} late`).toBe(true);
    }
    for (const a of g1.activities) {
      const c = cal(a.calendar);
      const e = early(a.id);
      expect(e.s, a.id).toBeGreaterThanOrEqual(next(c, num(g1.project.start)));
      if (a.constraint) expect(e.s, a.id).toBe(next(c, num(a.constraint.date)));
      for (const d of res.get(a.id)!.drivenBy) {
        const r = g1.relationships.find((x) => `${x.pred} ${x.type} ${x.lag}` === d && x.succ === a.id);
        if (!r) continue;
        const [edge, v] = asks(r, early(r.pred));
        expect(edge === "s" ? e.s : e.f, `${a.id} driven by ${d}`).toBe(v);
      }
    }
    const pf = Math.max(...g1.activities.map((a) => early(a.id).f));
    expect(pf).toBe(num(g1.project.earlyFinish));
    for (const a of g1.activities) expect(late(a.id).f, a.id).toBeLessThanOrEqual(pf);
  });

  it("counts total float on the activity calendar and marks zero float critical", () => {
    for (const a of g1.activities) {
      const c = cal(a.calendar);
      const r = res.get(a.id)!;
      expect(count(c, early(a.id).s, late(a.id).s), a.id).toBe(r.totalFloat);
      expect(count(c, early(a.id).f, late(a.id).f), a.id).toBe(r.totalFloat);
      expect(r.critical, a.id).toBe(r.totalFloat <= 0);
      expect(r.freeFloat, a.id).toBeGreaterThanOrEqual(0);
      expect(r.freeFloat, a.id).toBeLessThanOrEqual(r.totalFloat);
    }
  });

  it("gives free float as the largest slip that moves no successor and not the project finish", () => {
    const pf = num(g1.project.earlyFinish);
    for (const a of g1.activities) {
      const c = cal(a.calendar);
      const slipped = (k: number): Dates => {
        let s = early(a.id).s;
        for (let i = 0; i < k;) if (works(c, ++s)) i++;
        return { s, f: finishOf(c, s, a.duration) };
      };
      const fits = (k: number) => {
        const d = slipped(k);
        const dates = (id: string) => (id === a.id ? d : early(id));
        return d.f < pf + 1 && g1.relationships.filter((r) => r.pred === a.id).every((r) => holds(r, dates));
      };
      const ff = res.get(a.id)!.freeFloat;
      expect(fits(ff), a.id).toBe(true);
      expect(fits(ff + 1), a.id).toBe(false);
    }
  });

  it("shows the working for every activity", () => {
    for (const a of g1.activities) expect(md, a.id).toContain(`### ${a.id} `);
  });
});
