import { describe, expect, it } from "vitest";
import g2 from "./golden/g2.json";
import md from "../docs/G2.md?raw";

// Checks that the hand-worked G2 file agrees with itself under the rules in docs/G2.md (G1's rules plus the
// progress rules 11 to 16), in both modes. E3 and E4 reproduce these numbers from the network; this test only checks
// the working.

type Cal = { id: string; workweek: string[]; holidays: { date: string }[] };
type Act = (typeof g2.activities)[number] & { actualStart?: string; actualFinish?: string; remainingDuration?: number };
type Rel = (typeof g2.relationships)[number];
type Res = {
  id: string; status: string; earlyStart: string | null; earlyFinish: string | null; lateStart: string | null;
  lateFinish: string | null; totalFloat: number | null; freeFloat: number | null; critical: boolean; drivenBy: string[];
};
type Mode = "retainedLogic" | "progressOverride";
const MODES: Mode[] = ["retainedLogic", "progressOverride"];

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MS = 86_400_000;
const num = (d: string) => Date.parse(`${d}T00:00:00Z`) / MS;
const cals = new Map<string, Cal>(g2.calendars.map((c) => [c.id, c]));
const works = (c: Cal, n: number) =>
  c.workweek.includes(DAYS[new Date(n * MS).getUTCDay()]!) && !c.holidays.some((h) => num(h.date) === n);
const next = (c: Cal, n: number) => { while (!works(c, n)) n++; return n; };
const finishOf = (c: Cal, s: number, days: number) => { let n = s; for (let k = 1; k < days;) if (works(c, ++n)) k++; return n; };
const count = (c: Cal, a: number, b: number) => { let k = 0; for (let n = a; n < b; n++) if (works(c, n)) k++; return k; };
const step = (c: Cal, n: number, k: number) => { for (let i = 0; i < k;) if (works(c, ++n)) i++; return n; };
const move = (c: Cal, p: number, lag: number) => {
  let n = lag > 0 ? p - 1 : p;
  for (let k = 0; k < Math.abs(lag);) { n += Math.sign(lag); if (works(c, n)) k++; }
  return lag > 0 ? n + 1 : n;
};

const acts = new Map<string, Act>(g2.activities.map((a) => [a.id, a as Act]));
const cal = (id: string) => cals.get(acts.get(id)!.calendar)!;
const status = (a: Act) => (a.actualFinish ? "complete" : a.actualStart ? "inProgress" : "notStarted");
const st = (id: string) => status(acts.get(id)!);
const days = (id: string) => (st(id) === "inProgress" ? acts.get(id)!.remainingDuration! : acts.get(id)!.duration);
const dd = num(g2.project.dataDate);
const results = (m: Mode) => new Map<string, Res>((g2.modes[m].results as Res[]).map((r) => [r.id, r]));

// Rule 14: which links are in the forward pass. Rule 15: which of those also limit the backward pass.
const forward = (m: Mode, r: Rel) => {
  if (st(r.succ) === "complete") return false;
  if (st(r.succ) === "inProgress") return st(r.pred) !== "complete" && m === "retainedLogic";
  return true;
};
const backward = (m: Mode, r: Rel) =>
  forward(m, r) && st(r.pred) !== "complete" && !(st(r.pred) === "inProgress" && r.type[0] === "S");

type Dates = { s: number; f: number };
// Early or late dates of the work left (rule 13: a start-type link from an in-progress activity uses its actual start).
function datesFor(m: Mode, which: "early" | "late") {
  const res = results(m);
  return (id: string): Dates => {
    const a = acts.get(id)!;
    if (st(id) === "complete") return { s: num(a.actualStart!), f: num(a.actualFinish!) };
    const r = res.get(id)!;
    return which === "early" ? { s: num(r.earlyStart!), f: num(r.earlyFinish!) } : { s: num(r.lateStart!), f: num(r.lateFinish!) };
  };
}
function asks(r: Rel, pred: Dates, predId: string): ["s" | "f", number] {
  const c = cal(r.succ);
  const from = st(predId) === "inProgress" ? num(acts.get(predId)!.actualStart!) : pred.s;
  const q = move(c, r.type[0] === "F" ? pred.f + 1 : from, r.lag);
  return r.type[1] === "S" ? ["s", next(c, q)] : ["f", next(c, q - 1)];
}
const holds = (r: Rel, dates: (id: string) => Dates) => {
  const [edge, d] = asks(r, dates(r.pred), r.pred);
  return edge === "s" ? dates(r.succ).s >= d : dates(r.succ).f >= d;
};
const open = g2.activities.filter((a) => status(a as Act) !== "complete");

describe("golden G2", () => {
  it("has the shape the item asks for", () => {
    expect(g2.activities).toHaveLength(40);
    expect(new Set(g2.activities.map((a) => a.wbs))).toEqual(new Set(g2.wbs.map((w) => w.id)));
    expect(g2.wbs.map((w) => w.name)).toEqual(["Site work", "Clarifier", "Filter building", "Process piping", "Electrical", "Start-up"]);
    const progressed = g2.activities.filter((a) => status(a as Act) !== "notStarted");
    expect(progressed).toHaveLength(15);
    expect(num(g2.project.dataDate)).toBeGreaterThan(num(g2.project.start));
    for (const m of MODES) expect(g2.modes[m].results.map((r) => r.id), m).toEqual(g2.activities.map((a) => a.id));
    expect(g2.modes.retainedLogic.projectFinish).not.toBe(g2.modes.progressOverride.projectFinish);
  });

  it("records progress that sits before the data date and fits the durations", () => {
    for (const a of g2.activities as Act[]) {
      const c = cal(a.id);
      if (a.actualStart) { expect(works(c, num(a.actualStart)), a.id).toBe(true); expect(num(a.actualStart), a.id).toBeLessThan(dd); }
      if (a.actualFinish) {
        expect(works(c, num(a.actualFinish)), a.id).toBe(true);
        expect(num(a.actualFinish), a.id).toBeLessThan(dd);
        expect(num(a.actualFinish), a.id).toBeGreaterThanOrEqual(num(a.actualStart!));
        expect(a.remainingDuration, a.id).toBeUndefined();
      }
      if (status(a) === "inProgress") {
        expect(a.remainingDuration, a.id).toBeGreaterThan(0);
        expect(a.remainingDuration!, a.id).toBeLessThan(a.duration);
      }
    }
  });

  it("finds exactly the one out-of-sequence activity the file names", () => {
    // Out of sequence: started while an FS predecessor had not finished before the start.
    const found = (g2.relationships as Rel[]).filter((r) => {
      const p = acts.get(r.pred)!, s = acts.get(r.succ)!;
      if (r.type !== "FS" || !s.actualStart) return false;
      return !p.actualFinish || num(p.actualFinish) >= num(s.actualStart);
    }).map((r) => ({ activity: r.succ, predecessor: r.pred, type: r.type, lag: r.lag }));
    expect(found).toEqual(g2.outOfSequence.map(({ activity, predecessor, type, lag }) => ({ activity, predecessor, type, lag })));
    // Every other link is met by the actual dates already recorded.
    for (const r of g2.relationships as Rel[]) {
      if (found.some((f) => f.activity === r.succ && f.predecessor === r.pred) || !acts.get(r.succ)!.actualStart) continue;
      const actual = (id: string): Dates => { const a = acts.get(id)!; return { s: num(a.actualStart!), f: a.actualFinish ? num(a.actualFinish) : Infinity }; };
      if (r.type[1] === "F" && !acts.get(r.succ)!.actualFinish) continue;
      if (r.type[0] === "F" && !acts.get(r.pred)!.actualFinish) continue;
      expect(holds(r, actual), `${r.pred} ${r.type} ${r.succ} actual`).toBe(true);
    }
  });

  for (const m of MODES) {
    describe(m, () => {
      const res = results(m);
      const early = datesFor(m, "early"), late = datesFor(m, "late");
      const pf = num(g2.modes[m].projectFinish);

      it("leaves complete activities without dates or float", () => {
        for (const a of g2.activities) {
          const r = res.get(a.id)!;
          expect(r.status, a.id).toBe(status(a as Act));
          if (r.status !== "complete") continue;
          expect([r.earlyStart, r.earlyFinish, r.lateStart, r.lateFinish, r.totalFloat, r.freeFloat], a.id).toEqual([null, null, null, null, null, null]);
          expect(r.critical, a.id).toBe(false);
        }
      });

      it("puts remaining work on workdays from the data date and spans the remaining duration", () => {
        for (const a of open) {
          const c = cal(a.id);
          const e = early(a.id), l = late(a.id);
          for (const n of [e.s, e.f, l.s, l.f]) expect(works(c, n), a.id).toBe(true);
          expect(e.s, a.id).toBeGreaterThanOrEqual(next(c, dd));
          expect(finishOf(c, e.s, days(a.id)), a.id).toBe(e.f);
          expect(finishOf(c, l.s, days(a.id)), a.id).toBe(l.f);
        }
      });

      it("meets every link in the pass, and the drivers are tight", () => {
        for (const r of g2.relationships as Rel[]) {
          if (forward(m, r)) expect(holds(r, early), `${r.pred} ${r.type} ${r.succ} early`).toBe(true);
          if (backward(m, r)) expect(holds(r, late), `${r.pred} ${r.type} ${r.succ} late`).toBe(true);
        }
        for (const a of open) {
          const e = early(a.id);
          const drivers = res.get(a.id)!.drivenBy;
          expect(drivers.length, a.id).toBeGreaterThan(0);
          for (const d of drivers) {
            if (d === "data date") { expect(e.s, a.id).toBe(next(cal(a.id), dd)); continue; }
            const r = (g2.relationships as Rel[]).find((x) => `${x.pred} ${x.type} ${x.lag}` === d && x.succ === a.id);
            expect(r && forward(m, r), `${a.id} driven by ${d}`).toBe(true);
            const [edge, v] = asks(r!, early(r!.pred), r!.pred);
            expect(edge === "s" ? e.s : e.f, `${a.id} driven by ${d}`).toBe(v);
          }
        }
        expect(Math.max(...open.map((a) => early(a.id).f))).toBe(pf);
      });

      it("gives each late finish as the latest the successors and the project finish allow", () => {
        for (const a of open) {
          const c = cal(a.id);
          const l = late(a.id);
          expect(l.f, a.id).toBeLessThanOrEqual(pf);
          // One workday later breaks a backward link or passes the project finish.
          const f1 = step(c, l.f, 1);
          const later = { s: step(c, l.s, 1), f: f1 };
          const dates = (id: string) => (id === a.id ? later : late(id));
          const links = (g2.relationships as Rel[]).filter((r) => r.pred === a.id && backward(m, r));
          expect(f1 > pf || links.some((r) => !holds(r, dates)), a.id).toBe(true);
        }
      });

      it("counts total float on the activity calendar and marks zero float critical", () => {
        for (const a of open) {
          const c = cal(a.id);
          const r = res.get(a.id)!;
          expect(count(c, early(a.id).f, late(a.id).f), a.id).toBe(r.totalFloat);
          expect(count(c, early(a.id).s, late(a.id).s), a.id).toBe(r.totalFloat);
          expect(r.critical, a.id).toBe(r.totalFloat! <= 0);
          expect(r.freeFloat!, a.id).toBeGreaterThanOrEqual(0);
          expect(r.freeFloat!, a.id).toBeLessThanOrEqual(r.totalFloat!);
        }
      });

      it("gives free float as the largest slip that moves no successor and not the project finish", () => {
        for (const a of open) {
          const c = cal(a.id);
          const fits = (k: number) => {
            const s = step(c, early(a.id).s, k);
            const d = { s, f: finishOf(c, s, days(a.id)) };
            const dates = (id: string) => (id === a.id ? d : early(id));
            return d.f <= pf && (g2.relationships as Rel[]).filter((r) => r.pred === a.id && forward(m, r)).every((r) => holds(r, dates));
          };
          const ff = res.get(a.id)!.freeFloat!;
          expect(fits(ff), a.id).toBe(true);
          expect(fits(ff + 1), a.id).toBe(false);
        }
      });
    });
  }

  it("parts the modes at the out-of-sequence activity", () => {
    const rl = results("retainedLogic"), po = results("progressOverride");
    const [oos] = g2.outOfSequence;
    expect(rl.get(oos!.activity)!.drivenBy).toEqual([`${oos!.predecessor} ${oos!.type} ${oos!.lag}`]);
    expect(po.get(oos!.activity)!.drivenBy).toEqual(["data date"]);
    expect(rl.get(oos!.predecessor)!.critical).toBe(true);
    expect(po.get(oos!.predecessor)!.critical).toBe(false);
  });

  it("shows the working for every activity that is not complete, in both modes", () => {
    for (const a of open) expect(md.split(`### ${a.id} `).length - 1, a.id).toBe(4);
    for (const a of g2.activities) expect(md, a.id).toContain(`| ${a.id} |`);
  });
});
