// Float and paths over the CPM passes (docs/G1.md rules 9 and 10, G2.md rule 16).
//
// Total float comes from the passes: start float counts the activity's own workdays from early start to late start,
// finish float from early finish to late finish, and the project picks one of them or the smaller. Free float is the
// most own workdays the activity (its remaining work, once under way) can slip, start and finish together, before a
// successor's early date, through a link still in the pass, or the project early finish moves.
//
// Each link in the backward pass also carries two floats of its own, counted on the predecessor's calendar from the
// predecessor's early finish: link free float, the room before the link would move the successor's early date, and
// link total float, the room before it would move the successor's late date. A link with no link free float that
// sets the successor's early dates is driving.
//
// The longest path is traced back along driving links from every activity that finishes at the project early finish.
// Float paths cut the open network into chains: each path ends at the open activity not yet on a path with the least
// total float (then the latest early finish, then the smallest id) and is traced back through the predecessor link
// with the least link float, by total float or by free float as the options say, over activities not yet on a path.
// Near-critical bands sort open activities by total float into critical, near-critical and the rest.

import type { Relationship, RelationshipType, Schedule } from "./model";
import { RELATIONSHIP_TYPES } from "./model";
import { countWorkdaysN } from "./calendar";
import {
  cpmNetwork, finishFromFinishLimit, finishFromStartLimit, latestBeforeLag, linkLabel,
  type CpmResult, type Node, type ProgressStatus,
} from "./cpm";

export type TotalFloatFrom = "finish" | "start" | "smallest";
export type CriticalBy = "totalFloat" | "longestPath";
export type PathsBy = "totalFloat" | "freeFloat";
export type FloatBand = "critical" | "nearCritical" | "float";

export interface FloatOptions {
  /** Which float is the total float: finish float (the default, as cpm counts it), start float, or the smaller. */
  totalFloatFrom?: TotalFloatFrom;
  /** Critical means total float at or under this many workdays (default 0) or, by longestPath, on the longest path. */
  criticalBy?: CriticalBy;
  criticalFloat?: number;
  /** Near-critical means not critical and total float at or under this many workdays (default 10). */
  nearCriticalFloat?: number;
  /** Which link float the float paths follow back (default totalFloat). */
  pathsBy?: PathsBy;
  /** Most float paths to build (default: until every open activity is on one). */
  maxPaths?: number;
}

export interface ActivityFloat {
  id: string;
  status: ProgressStatus;
  /** Workdays of the activity's own calendar; null for a complete activity. */
  startFloat: number | null;
  finishFloat: number | null;
  totalFloat: number | null;
  freeFloat: number | null;
  critical: boolean;
  longestPath: boolean;
  band: FloatBand | null;
  /** Float path number, 1 the most critical; null when complete or past maxPaths. */
  path: number | null;
}

export interface LinkFloat {
  predId: string;
  succId: string;
  type: RelationshipType;
  lag: number;
  /** Predecessor workdays before the link moves the successor's early date; null when it cannot move it. */
  freeFloat: number | null;
  /** Predecessor workdays before the link moves the successor's late date; null when the link is not in the backward pass. */
  totalFloat: number | null;
  /** The link sets the successor's early dates. */
  driving: boolean;
}

export interface FloatPath {
  path: number;
  /** In the order the work runs: the first activity of the chain first. */
  activityIds: string[];
}

export interface FloatResult {
  cpm: CpmResult;
  /** Sorted by activity id. */
  activities: ActivityFloat[];
  /** Sorted by predecessor, successor, then type. */
  links: LinkFloat[];
  /** Activities on the longest path, by early start, then early finish, then id. */
  longestPath: string[];
  paths: FloatPath[];
  /** Open activities in each band. */
  bands: Record<FloatBand, number>;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const typeRank = (t: RelationshipType) => RELATIONSHIP_TYPES.indexOf(t);
const noNegZero = (x: number) => (x === 0 ? 0 : x);
/** Nulls sort after every number. */
const byNumber = (a: number | null, b: number | null) =>
  a === null ? (b === null ? 0 : 1) : b === null ? -1 : a - b;

/** Runs the passes and works out float, the longest path, float paths and bands. Same input, same output. */
export function floatAnalysis(s: Schedule, options: FloatOptions = {}): FloatResult {
  const from = options.totalFloatFrom ?? "finish";
  const criticalBy = options.criticalBy ?? "totalFloat";
  const criticalFloat = options.criticalFloat ?? 0;
  const nearCriticalFloat = options.nearCriticalFloat ?? 10;
  const pathsBy = options.pathsBy ?? "totalFloat";
  const maxPaths = options.maxPaths ?? Infinity;
  for (const [name, v] of [["criticalFloat", criticalFloat], ["nearCriticalFloat", nearCriticalFloat]] as const)
    if (!Number.isInteger(v)) throw new RangeError(`${name} must be whole workdays: ${v}`);
  if (!(maxPaths === Infinity || (Number.isInteger(maxPaths) && maxPaths >= 0)))
    throw new RangeError(`maxPaths must be a whole number: ${maxPaths}`);

  const net = cpmNetwork(s);
  const { nodes, relationships, lagCal, inForward, succLimit, fixed } = net;
  const node = (id: string) => nodes.get(id)!;
  const open = (n: Node) => n.status !== "complete";
  const dates = new Map(net.result.activities.map((a) => [a.id, a]));

  // ---- Link floats ----

  /** The latest finish point of the predecessor the link allows against the successor's point t (start or finish). */
  const latestPredFinish = (r: Relationship, t: number) => {
    const p = latestBeforeLag(lagCal(r), t, r.lag);
    const pn = node(r.predId);
    return r.type[0] === "F" ? finishFromFinishLimit(pn, p) : finishFromStartLimit(pn, p);
  };
  const links: LinkFloat[] = relationships.map((r) => {
    const p = node(r.predId), q = node(r.succId);
    const lateAt = succLimit(r, true), earlyAt = succLimit(r, false);
    const early = earlyAt !== null && !fixed(q) ? latestPredFinish(r, earlyAt) : null;
    const late = lateAt !== null ? latestPredFinish(r, lateAt) : null;
    return {
      predId: r.predId, succId: r.succId, type: r.type, lag: r.lag,
      freeFloat: early === null ? null : noNegZero(countWorkdaysN(p.cal, p.ef, early)),
      totalFloat: late === null ? null : noNegZero(countWorkdaysN(p.cal, p.ef, late)),
      driving: inForward(r) && dates.get(r.succId)!.drivenBy.includes(linkLabel(r)),
    };
  });
  const linkKey = (predId: string, succId: string, type: RelationshipType) => `${predId}\t${succId}\t${type}`;
  const linkOf = new Map(links.map((l) => [linkKey(l.predId, l.succId, l.type), l]));
  const floatOfLink = (r: Relationship) => linkOf.get(linkKey(r.predId, r.succId, r.type))!;

  // ---- Activity floats ----

  const totalOf = new Map<string, number>();
  const freeOf = new Map<string, number>();
  for (const n of nodes.values()) {
    if (!open(n)) continue;
    const startFloat = noNegZero(countWorkdaysN(n.cal, n.es, n.ls));
    const finishFloat = noNegZero(countWorkdaysN(n.cal, n.ef, n.lf));
    totalOf.set(n.a.id, from === "start" ? startFloat : from === "finish" ? finishFloat : Math.min(startFloat, finishFloat));
    // Free float: the room to the project early finish and through every successor link that can move a successor.
    let free = countWorkdaysN(n.cal, n.ef, finishFromFinishLimit(n, net.earlyFinishPoint));
    for (const r of n.succs) {
      const l = floatOfLink(r);
      if (l.freeFloat !== null) free = Math.min(free, l.freeFloat);
    }
    freeOf.set(n.a.id, noNegZero(free));
  }

  // ---- Longest path ----

  const onLongest = new Set<string>();
  // Level of effort and WBS summary activities drive nothing, so no longest path ends on one.
  const stack = [...nodes.values()].filter((n) => open(n) && !n.derived && n.ef === net.earlyFinishPoint).map((n) => n.a.id);
  while (stack.length) {
    const id = stack.pop()!;
    if (onLongest.has(id)) continue;
    onLongest.add(id);
    for (const r of node(id).preds) if (open(node(r.predId)) && floatOfLink(r).driving) stack.push(r.predId);
  }
  const longestPath = [...onLongest].sort((x, y) => {
    const a = node(x), b = node(y);
    return a.es - b.es || a.ef - b.ef || cmp(x, y);
  });

  // ---- Float paths ----

  const pathOf = new Map<string, number>();
  const paths: FloatPath[] = [];
  const left = () => [...nodes.values()].filter((n) => open(n) && !pathOf.has(n.a.id));
  const linkOrder = (x: Relationship, y: Relationship) => {
    const a = floatOfLink(x), b = floatOfLink(y);
    const first = pathsBy === "freeFloat" ? byNumber(a.freeFloat, b.freeFloat) || byNumber(a.totalFloat, b.totalFloat)
      : byNumber(a.totalFloat, b.totalFloat) || byNumber(a.freeFloat, b.freeFloat);
    return first || totalOf.get(x.predId)! - totalOf.get(y.predId)! || cmp(x.predId, y.predId) || typeRank(x.type) - typeRank(y.type);
  };
  for (let rest = left(); rest.length && paths.length < maxPaths; rest = left()) {
    const end = rest.sort((a, b) => totalOf.get(a.a.id)! - totalOf.get(b.a.id)! || b.ef - a.ef || cmp(a.a.id, b.a.id))[0]!;
    const number = paths.length + 1;
    const chain: string[] = [];
    for (let n: Node | undefined = end; n; ) {
      pathOf.set(n.a.id, number);
      chain.push(n.a.id);
      const next: Relationship | undefined = n.preds
        .filter((r) => floatOfLink(r).totalFloat !== null && open(node(r.predId)) && !pathOf.has(r.predId))
        .sort(linkOrder)[0];
      n = next && node(next.predId);
    }
    paths.push({ path: number, activityIds: chain.reverse() });
  }

  // ---- Activities and bands ----

  const bands: Record<FloatBand, number> = { critical: 0, nearCritical: 0, float: 0 };
  const activities = [...nodes.values()].map((n): ActivityFloat => {
    const id = n.a.id;
    if (!open(n)) {
      return {
        id, status: n.status, startFloat: null, finishFloat: null, totalFloat: null, freeFloat: null,
        critical: false, longestPath: false, band: null, path: null,
      };
    }
    const totalFloat = totalOf.get(id)!;
    const critical = criticalBy === "longestPath" ? onLongest.has(id) : totalFloat <= criticalFloat;
    const band: FloatBand = critical ? "critical" : totalFloat <= nearCriticalFloat ? "nearCritical" : "float";
    bands[band]++;
    return {
      id, status: n.status,
      startFloat: noNegZero(countWorkdaysN(n.cal, n.es, n.ls)),
      finishFloat: noNegZero(countWorkdaysN(n.cal, n.ef, n.lf)),
      totalFloat, freeFloat: freeOf.get(id)!, critical, longestPath: onLongest.has(id), band, path: pathOf.get(id) ?? null,
    };
  });

  return { cpm: net.result, activities, links, longestPath, paths, bands };
}
