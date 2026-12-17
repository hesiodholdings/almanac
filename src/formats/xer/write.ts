// The schedule model to XER. Field names and coded values are the reader's (read.ts, docs/XER.md).
//
// writeXer writes one schedule. Given the file it was read from (the result of readXer), it writes into that file:
// each record the reader read is matched back to its row by the file key, and a field is rewritten only when reading
// the file as it stands would not give the model's value. Rows the reader did not read (other projects, links that
// leave the project), tables it does not read, unread fields, short rows and the line break are kept as written, so
// an unchanged model writes the file back byte for byte. Records the model no longer holds lose their rows; new
// records get new rows with new keys. With no file it writes a new one in the same way, from an empty file.
//
// Conversions are the reader's in reverse: workdays become hours with the hours per day of the calendar the reader
// will use; a start date is written at the calendar's first shift start and a finish at its last shift end (a shift
// ending at midnight writes 00:00 the next day); cents are written as decimal text with two places.

import type { Activity, Constraint, DateString, Schedule, WbsNode } from "../../engine/model";
import { type BlobNode, calendarNode, calendarWeek, formatCalendarBlob, parseCalendarBlob, workTimes } from "./calendar";
import { type XerFile, type XerIssue, type XerTable, formatXer, tableRecords } from "./parse";
import {
  ACCRUAL_CODES, ACTIVITY_TYPE_CODES, CALENDAR_TYPE_CODES, CURVE_FIELDS, EXTRA_PRICE_FIELDS, RATE_TYPE_CODES, CODE_SCOPE_CODES, CONSTRAINT_CODES, DURATION_TYPE_CODES,
  LAG_CALENDAR_CODES, PERCENT_TYPE_CODES, RELATIONSHIP_CODES, RESOURCE_TYPE_CODES, type Rec, type XerKeys,
  decimalToCents, num, percentOf, xerDay, xerFinishDay,
} from "./read";

export interface XerWriteOptions {
  /** The file the schedule was read from and its keys, as readXer returned them. */
  base?: { file: XerFile; keys: XerKeys };
  /** Header values after ERMHDR for a new file. Default: DEFAULT_HEADER with the data date, else the start. */
  header?: string[];
}

export interface XerWriteResult {
  text: string;
  file: XerFile;
  /** The file key each model record was written under. */
  keys: XerKeys;
  /** What the file cannot hold, as data. */
  issues: XerIssue[];
}

/** Export version, export date, then the remaining header values seen in public sample files (docs/XER.md). */
export const DEFAULT_HEADER = ["20.12", "", "Project", "almanac", "almanac", "dbxDatabaseNoName", "Project Management", "USD"];

/** Table order in a new file: each table after the tables its keys point to. */
export const WRITE_ORDER = [
  "PROJECT", "CALENDAR", "SCHEDOPTIONS", "PROJWBS", "ACCOUNT", "ROLES", "RSRCCURVDATA", "RSRC", "RSRCRATE", "ACTVTYPE", "ACTVCODE", "TASK",
  "TASKPRED", "TASKRSRC", "PROJCOST", "TASKACTV",
] as const;

// A set of fields written together. same says whether the old values already read as the model's value; want gives
// the values to write, and may keep part of the old values.
interface Group {
  fields: string[];
  want: (old: string[]) => string[];
  same: (old: string[]) => boolean;
}
interface Want {
  key: string;
  groups: Group[];
}
interface TableSpec {
  name: (typeof WRITE_ORDER)[number];
  /** True for a row the reader read into the model. */
  ours: (r: Rec) => boolean;
  /** The match key of a row the reader read; wants carry the same key. */
  keyOf: (r: Rec) => string;
  wants: Want[];
  /** A key field filled with a new number on new rows only. */
  autoKey?: string;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const codeFor = <T>(map: Record<string, T>, v: T): string => Object.keys(map).find((k) => map[k] === v) ?? "";
const NUMERIC_KEY = /^[1-9]\d{0,14}$/;

/** Hours as text, to four places so that hours per day like 8.4 leave no float tail. */
export function formatHours(h: number): string {
  const r = Math.round(h * 10_000) / 10_000;
  return String(r === 0 ? 0 : r);
}

/** Integer cents as decimal text with two places. */
export function centsToDecimal(c: number): string {
  const a = Math.abs(c);
  return `${c < 0 ? "-" : ""}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

const nextDay = (d: DateString) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)) + 1)).toISOString().slice(0, 10);

// The constraint the reader makes of a type and date, without issues.
function readConstraint(type: string, date: string): Constraint | undefined {
  const t = CONSTRAINT_CODES[type];
  if (!t) return undefined;
  if (t === "asLateAsPossible") return { type: t };
  const finishSide = t === "finishOnOrAfter" || t === "finishOnOrBefore" || t === "finishOn" || t === "mandatoryFinish";
  const d = finishSide ? xerFinishDay(date) : xerDay(date);
  return d ? { type: t, date: d } : undefined;
}
const sameConstraint = (a?: Constraint, b?: Constraint) => a?.type === b?.type && a?.date === b?.date;
const isFinishSide = (c: Constraint) =>
  c.type === "finishOnOrAfter" || c.type === "finishOnOrBefore" || c.type === "finishOn" || c.type === "mandatoryFinish";

/**
 * Model ids to file keys. A record the base file holds keeps its key; a new record keeps its own id when ids are file
 * keys and the id is a number the table does not use; the rest take the next free numbers, in the order given.
 */
function allocate(ids: string[], base: Record<string, string> | undefined, used: Set<string>, idIsKey: boolean): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of ids) {
    const b = base?.[id];
    if (b !== undefined) out.set(id, b);
    else if (idIsKey && NUMERIC_KEY.test(id) && !used.has(id)) { out.set(id, id); used.add(id); }
  }
  let next = Math.max(0, ...[...used].map(Number).filter(Number.isSafeInteger)) + 1;
  for (const id of ids) {
    if (out.has(id)) continue;
    while (used.has(String(next))) next++;
    out.set(id, String(next));
    used.add(String(next));
  }
  return out;
}

function mergeTable(file: XerFile, spec: TableSpec) {
  const occ = file.tables.filter((t) => t.name === spec.name);
  const queue = new Map<string, Want[]>();
  for (const w of spec.wants) queue.set(w.key, [...(queue.get(w.key) ?? []), w]);
  const done = new Set<Want>();
  const put = (t: XerTable, row: string[], g: Group, vals: string[]) => {
    g.fields.forEach((f, k) => {
      let i = t.fields.indexOf(f);
      const v = vals[k] ?? "";
      if (i < 0) {
        if (v === "") return;
        t.fields.push(f);
        i = t.fields.length - 1;
      }
      while (row.length <= i) row.push("");
      row[i] = v;
    });
  };
  for (const t of occ) {
    t.rows = t.rows.flatMap((row) => {
      const rec: Rec = {};
      t.fields.forEach((f, i) => { rec[f] = row[i] ?? ""; });
      if (!spec.ours(rec)) return [row];
      const w = queue.get(spec.keyOf(rec))?.shift();
      if (!w) return [];
      done.add(w);
      const out = [...row];
      for (const g of w.groups) {
        const old = g.fields.map((f) => rec[f] ?? "");
        if (!g.same(old)) put(t, out, g, g.want(old));
      }
      return [out];
    });
  }
  const fresh = spec.wants.filter((w) => !done.has(w));
  if (fresh.length === 0) return;
  let t = occ[occ.length - 1];
  if (!t) {
    const fields = [...new Set([...(spec.autoKey ? [spec.autoKey] : []), ...fresh[0]!.groups.flatMap((g) => g.fields)])];
    t = { name: spec.name, fields, rows: [] };
    const at = WRITE_ORDER.indexOf(spec.name);
    const before = file.tables.findIndex((x) => WRITE_ORDER.indexOf(x.name as (typeof WRITE_ORDER)[number]) > at);
    if (before < 0) file.tables.push(t);
    else file.tables.splice(before, 0, t);
  }
  const used = new Set(file.tables.filter((x) => x.name === spec.name).flatMap((x) => tableRecords(x).map((r) => r[spec.autoKey ?? ""] ?? "")));
  let next = Math.max(0, ...[...used].map(Number).filter(Number.isSafeInteger)) + 1;
  for (const w of fresh) {
    const row: string[] = t.fields.map(() => "");
    if (spec.autoKey) {
      while (used.has(String(next))) next++;
      put(t, row, { fields: [spec.autoKey], want: () => [], same: () => false }, [String(next)]);
      used.add(String(next));
    }
    for (const g of w.groups) put(t, row, g, g.want(g.fields.map(() => "")));
    t.rows.push(row);
  }
}

export function writeXer(schedule: Schedule, options: XerWriteOptions = {}): XerWriteResult {
  const s = schedule;
  const issues: XerIssue[] = [];
  const issue = (code: string, where: string, message: string) => issues.push({ code, where, message });
  const base = options.base;
  const file: XerFile = base
    ? { ...base.file, header: [...base.file.header], tables: base.file.tables.map((t) => ({ name: t.name, fields: [...t.fields], rows: t.rows.map((r) => [...r]) })) }
    : {
        header: options.header ?? DEFAULT_HEADER.map((h, i) => (i === 1 ? s.project.dataDate ?? s.project.start : h)),
        tables: [], ended: true, lineEnd: "\r\n", finalLineEnd: true,
      };
  for (const a of [...s.activities].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)))
    if (a.deadline !== undefined) issue("notHeld", `activities[${a.id}].deadline`, `XER holds no deadline; ${a.deadline} is not written (Project XML holds it)`);
  if (s.baselines?.length) issue("notHeld", "baselines", `XER export carries no baselines; ${s.baselines.length} held baseline(s) not written (P6 XML and Project XML carry them)`);
  const bk = base?.keys;
  const usedKeys = (table: string, field: string) =>
    new Set(file.tables.filter((t) => t.name === table).flatMap((t) => tableRecords(t).map((r) => r[field] ?? "")).filter((k) => k !== ""));
  const clean = (v: string, where: string) => {
    if (!/[\t\r\n]/.test(v)) return v;
    issue("lineBreakInText", where, "tabs and line breaks cannot sit in an XER value; written as spaces");
    return v.replace(/[\t\r\n]/g, " ");
  };

  // Field groups.
  const one = (field: string, want: string, same: (o: string) => boolean): Group =>
    ({ fields: [field], want: () => [want], same: ([o]) => same(o ?? "") });
  const text = (field: string, v: string, where = field) => { const c = clean(v, where); return one(field, c, (o) => o === c); };
  const newOnly = (field: string, v: string) => one(field, v, () => true);
  const code = <T>(field: string, map: Record<string, T>, v: T) => one(field, codeFor(map, v), (o) => map[o] === v);
  const quantity = (field: string, n: number) => one(field, String(n), (o) => (num(o) ?? 0) === n);
  const money = (field: string, c: number) =>
    one(field, centsToDecimal(c), (o) => (o.trim() === "" ? 0 : decimalToCents(o) ?? 0) === c);
  const ref = (field: string, key: string | undefined, known: Set<string>) =>
    one(field, key ?? "", (o) => (key === undefined ? o === "" || !known.has(o) : o === key));
  const roundDays = (x: number) => { const r = Math.round(x); return r === 0 ? 0 : r; };
  const hours = (field: string, days: number, hpd: number) =>
    one(field, formatHours(days * hpd), (o) => roundDays((num(o) ?? 0) / hpd) === days);

  // Calendars: the packed text is settled first, since dates are written at its shift times.
  const calMap = allocate(s.calendars.map((c) => c.id), bk?.calendars, usedKeys("CALENDAR", "clndr_id"), true);
  const calKeys = new Set(calMap.values());
  const calById = new Map(s.calendars.map((c) => [c.id, c]));
  const hpdOf = (id: string | undefined) => calById.get(id ?? "")?.hoursPerDay ?? 8;
  const baseRows = (table: string) => file.tables.filter((t) => t.name === table).flatMap(tableRecords);
  const oldCal = new Map(baseRows("CALENDAR").map((r) => [r.clndr_id ?? "", r]));
  const blobs = new Map<string, { node: BlobNode; keep: boolean }>();
  const times = new Map<string, { start: string; end: string }>();
  const order = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  for (const c of s.calendars) {
    const old = oldCal.get(calMap.get(c.id)!);
    const parsed = old?.clndr_data ? parseCalendarBlob(old.clndr_data) : undefined;
    const week = parsed ? calendarWeek(parsed) : undefined;
    const exc = [...c.exceptions].sort((a, b) => cmp(a.date, b.date));
    const keep = !!week?.workweek
      && week.workweek.join() === [...c.workweek].sort((a, b) => order.indexOf(a) - order.indexOf(b)).join()
      && week.exceptions.length === exc.length && week.exceptions.every((e, i) => e.date === exc[i]!.date && e.working === exc[i]!.working);
    const node = keep ? parsed! : calendarNode(c, parsed);
    blobs.set(c.id, { node, keep });
    // A calendar with no working weekday writes dates at the times a Monday of its hours would have.
    times.set(c.id, workTimes(node) ?? workTimes(calendarNode({ workweek: ["mon"], hoursPerDay: c.hoursPerDay, exceptions: [] }))!);
    if (c.exceptions.some((e) => e.name !== undefined))
      issue("exceptionName", `calendars[${c.id}].exceptions`, "names of calendar exceptions have no place in the calendar data; not written");
  }
  const startStamp = (d: DateString, calId: string | undefined) => `${d} ${times.get(calId ?? "")?.start ?? "00:00"}`;
  const finishStamp = (d: DateString, calId: string | undefined) => {
    const end = times.get(calId ?? "")?.end ?? "24:00";
    return end === "24:00" ? `${nextDay(d)} 00:00` : `${d} ${end}`;
  };
  const startDate = (field: string, d: DateString | undefined, calId: string | undefined) =>
    one(field, d ? startStamp(d, calId) : "", (o) => xerDay(o) === d);
  const finishDate = (field: string, d: DateString | undefined, calId: string | undefined) =>
    one(field, d ? finishStamp(d, calId) : "", (o) => xerFinishDay(o) === d);

  // Project
  const pid = bk?.project || "1";
  const proj = s.project;
  const defaultCal = proj.defaultCalendarId;
  const defaultCalKey = calMap.get(defaultCal) ?? defaultCal;
  const mineProj = (o: string) => o === "" || o === pid;
  const specs: TableSpec[] = [];
  specs.push({
    name: "PROJECT", ours: (r) => r.proj_id === pid, keyOf: (r) => r.proj_id ?? "",
    wants: [{
      key: pid, groups: [
        text("proj_id", pid), text("proj_short_name", proj.id, "project.id"), text("clndr_id", defaultCalKey),
        startDate("plan_start_date", proj.start || undefined, defaultCal),
        finishDate("plan_end_date", proj.mustFinishBy, defaultCal),
        startDate("last_recalc_date", proj.dataDate, defaultCal),
        newOnly("export_flag", "Y"),
      ],
    }],
  });

  specs.push({
    name: "CALENDAR", ours: (r) => !!bk && Object.values(bk.calendars).includes(r.clndr_id ?? ""), keyOf: (r) => r.clndr_id ?? "",
    wants: s.calendars.map((c): Want => {
      const key = calMap.get(c.id)!;
      const b = blobs.get(c.id)!;
      const shiftMax = () => { const w = calendarWeek(b.node).shiftHours; return w.length ? Math.max(...w) : 8; };
      return {
        key, groups: [
          text("clndr_id", key), text("clndr_name", c.name, `calendars[${c.id}].name`),
          code("clndr_type", CALENDAR_TYPE_CODES, c.scope),
          one("proj_id", c.scope === "project" ? pid : "", (o) => c.scope !== "project" || o === pid),
          ref("base_clndr_id", c.baseCalendarId === undefined ? undefined : calMap.get(c.baseCalendarId) ?? c.baseCalendarId, calKeys),
          one("day_hr_cnt", formatHours(c.hoursPerDay), (o) => {
            const n = num(o);
            return (n !== undefined && n > 0 && n <= 24 ? n : shiftMax()) === c.hoursPerDay;
          }),
          newOnly("week_hr_cnt", formatHours(c.hoursPerDay * c.workweek.length)),
          one("clndr_data", formatCalendarBlob(b.node), () => b.keep),
        ],
      };
    }),
  });

  // Schedule options. A file without a row for the project gets one only when the model differs from what the
  // reader assumes without it.
  const hasOptions = baseRows("SCHEDOPTIONS").some((r) => r.proj_id === pid);
  const optionsNeeded = !base || hasOptions || proj.lagCalendar !== "successor" || proj.progressMode !== "retainedLogic";
  let optionsTaken = false;
  specs.push({
    name: "SCHEDOPTIONS", autoKey: "schedoptions_id",
    ours: (r) => { if (optionsTaken || r.proj_id !== pid) return false; optionsTaken = true; return true; },
    keyOf: () => "options",
    wants: optionsNeeded ? [{
      key: "options", groups: [
        text("proj_id", pid),
        {
          fields: ["sched_retained_logic", "sched_progress_override"],
          want: () => (proj.progressMode === "progressOverride" ? ["N", "Y"] : proj.progressMode === "actualDates" ? ["N", "N"] : ["Y", "N"]),
          same: ([rl, po]) => (rl === "Y" ? "retainedLogic" : po === "Y" ? "progressOverride" : "actualDates") === proj.progressMode,
        },
        one("sched_calendar_on_relationship_lag", codeFor(LAG_CALENDAR_CODES, proj.lagCalendar),
          (o) => (LAG_CALENDAR_CODES[o] ?? "successor") === proj.lagCalendar),
      ],
    }] : [],
  });

  // WBS. The project's own node is the old one if the model still holds it at the top, else the top node coded
  // with the project ID, else the only top node; with none of these a project node is added above the top nodes.
  const wbsMap = allocate(s.wbs.map((w) => w.id), bk?.wbs, usedKeys("PROJWBS", "wbs_id"), true);
  const tops = s.wbs.filter((w) => w.parentId === undefined);
  const oldRoot = baseRows("PROJWBS").find((r) => r.proj_id === pid && r.proj_node_flag === "Y")?.wbs_id;
  let root: WbsNode | undefined = tops.find((w) => oldRoot !== undefined && wbsMap.get(w.id) === oldRoot)
    ?? tops.find((w) => w.code === proj.id) ?? (tops.length === 1 ? tops[0] : undefined);
  let added: string | undefined;
  if (!root) {
    added = allocate(["(project)"], undefined, new Set([...usedKeys("PROJWBS", "wbs_id"), ...wbsMap.values()]), false).get("(project)")!;
    issue("addedProjectNode", "wbs", "the WBS has no single top node; a project node is written above the top nodes");
  } else if (proj.name !== (root.name || proj.id)) {
    issue("projectName", "project.name", `the project name is the name of its WBS node, ${root.name}; the model's project name is not written`);
  }
  const wbsKeys = new Set([...wbsMap.values(), ...(added ? [added] : [])]);
  const rootKey = added ?? wbsMap.get(root!.id)!;
  const wbsWants: Want[] = s.wbs.map((w) => {
    const key = wbsMap.get(w.id)!;
    const isRoot = key === rootKey;
    const parent = w.parentId !== undefined ? wbsMap.get(w.parentId) ?? w.parentId : added;
    return {
      key, groups: [
        text("wbs_id", key), text("proj_id", pid),
        one("parent_wbs_id", parent ?? "", (o) => isRoot || (parent === undefined ? o === "" || !wbsKeys.has(o) : o === parent)),
        text("wbs_short_name", w.code, `wbs[${w.id}].code`), text("wbs_name", w.name, `wbs[${w.id}].name`),
        one("seq_num", String(w.seq), (o) => Math.trunc(num(o) ?? 0) === w.seq),
        one("proj_node_flag", isRoot ? "Y" : "N", (o) => (o === "Y") === isRoot),
      ],
    };
  });
  if (added) wbsWants.unshift({
    key: added, groups: [
      text("wbs_id", added), text("proj_id", pid), text("parent_wbs_id", ""), text("wbs_short_name", proj.id, "project.id"),
      text("wbs_name", proj.name, "project.name"), text("seq_num", "0"), text("proj_node_flag", "Y"),
    ],
  });
  specs.push({
    name: "PROJWBS", ours: (r) => r.proj_id === pid && !!bk && Object.values(bk.wbs).includes(r.wbs_id ?? ""),
    keyOf: (r) => r.wbs_id ?? "", wants: wbsWants,
  });

  // Cost accounts
  const acctMap = allocate(s.costAccounts.map((a) => a.id), bk?.costAccounts, usedKeys("ACCOUNT", "acct_id"), true);
  const acctKeys = new Set(acctMap.values());
  const acctKey = (id: string | undefined) => (id === undefined ? undefined : acctMap.get(id) ?? id);
  specs.push({
    name: "ACCOUNT", ours: (r) => !!bk && Object.values(bk.costAccounts).includes(r.acct_id ?? ""), keyOf: (r) => r.acct_id ?? "",
    wants: s.costAccounts.map((a, i) => {
      const key = acctMap.get(a.id)!;
      return {
        key, groups: [
          text("acct_id", key), ref("parent_acct_id", acctKey(a.parentId), acctKeys), newOnly("acct_seq_num", String(i + 1)),
          text("acct_name", a.name, `costAccounts[${a.id}].name`), text("acct_short_name", a.code, `costAccounts[${a.id}].code`),
        ],
      };
    }),
  });

  // Roles, matched by key; the role ID people see is the short name.
  const roles = [...(s.roles ?? [])].sort((a, b) => cmp(a.id, b.id));
  const roleMap = allocate(roles.map((r) => r.id), bk?.roles, usedKeys("ROLES", "role_id"), false);
  const roleKeys = new Set(roleMap.values());
  const ourRoles = new Set(bk ? Object.values(bk.roles) : []);
  specs.push({
    name: "ROLES", ours: (r) => ourRoles.has(r.role_id ?? ""), keyOf: (r) => r.role_id ?? "",
    wants: roles.map((role) => {
      const key = roleMap.get(role.id)!;
      return {
        key, groups: [
          text("role_id", key), text("role_short_name", role.id, `roles[${role.id}].id`),
          text("role_name", role.name, `roles[${role.id}].name`),
          ref("parent_role_id", role.parentId === undefined ? undefined : roleMap.get(role.parentId) ?? role.parentId, roleKeys),
        ],
      };
    }),
  });

  // Resource curves, matched by key: the 21 points as numbers.
  const curves = [...(s.curves ?? [])].sort((a, b) => cmp(a.id, b.id));
  const curveMap = allocate(curves.map((c) => c.id), bk?.curves, usedKeys("RSRCCURVDATA", "curv_id"), true);
  const curveKeys = new Set(curveMap.values());
  const ourCurves = new Set(bk ? Object.values(bk.curves) : []);
  specs.push({
    name: "RSRCCURVDATA", ours: (r) => ourCurves.has(r.curv_id ?? ""), keyOf: (r) => r.curv_id ?? "",
    wants: curves.map((c) => {
      const key = curveMap.get(c.id)!;
      return {
        key, groups: [
          text("curv_id", key), text("curv_name", c.name, `curves[${c.id}].name`),
          ...CURVE_FIELDS.map((f, i) => quantity(f, c.values[i]!)),
        ],
      };
    }),
  });

  // Resources and rates
  const resMap = allocate(s.resources.map((r) => r.id), bk?.resources, usedKeys("RSRC", "rsrc_id"), false);
  const ourRes = new Set(bk ? Object.values(bk.resources) : []);
  specs.push({
    name: "RSRC", ours: (r) => ourRes.has(r.rsrc_id ?? ""),
    keyOf: (r) => r.rsrc_id ?? "",
    wants: s.resources.map((res) => {
      const key = resMap.get(res.id)!;
      const hpd = hpdOf(res.calendarId ?? defaultCal);
      const perHour = res.unitsPerDay / hpd;
      if (Number(String(perHour)) * hpd !== res.unitsPerDay)
        issue("unitsPerDay", `resources[${res.id}].unitsPerDay`, "units per day do not divide into units per hour exactly; written to the nearest");
      return {
        key, groups: [
          text("rsrc_id", key), text("clndr_id", res.calendarId === undefined ? "" : calMap.get(res.calendarId) ?? res.calendarId),
          text("rsrc_name", res.name, `resources[${res.id}].name`), text("rsrc_short_name", res.id, `resources[${res.id}].id`),
          one("def_qty_per_hr", String(perHour), (o) => (num(o) ?? 1) * hpd === res.unitsPerDay),
          code("rsrc_type", RESOURCE_TYPE_CODES, res.type),
        ],
      };
    }),
  });
  // A second to fifth price column is added only when a rate holds that price or the file has the column.
  const hasColumn = (table: string, field: string) => file.tables.some((t) => t.name === table && t.fields.includes(field));
  const priceColumns = EXTRA_PRICE_FIELDS.filter(([f, col]) => hasColumn("RSRCRATE", col) || s.resources.some((r) => r.rates.some((x) => x[f] !== undefined)));
  const priceOf = (o: string) => { const v = o.trim(); return v === "" ? undefined : decimalToCents(v); };
  specs.push({
    name: "RSRCRATE", autoKey: "rsrc_rate_id",
    ours: (r) => ourRes.has(r.rsrc_id ?? "") && !!xerDay(r.start_date ?? "") && decimalToCents(r.cost_per_qty ?? "") !== undefined,
    keyOf: (r) => `${r.rsrc_id}|${xerDay(r.start_date ?? "")}`,
    wants: s.resources.flatMap((res) => [...res.rates].sort((a, b) => cmp(a.effectiveDate, b.effectiveDate)).map((rate) => {
      const key = resMap.get(res.id)!;
      return {
        key: `${key}|${rate.effectiveDate}`, groups: [
          text("rsrc_id", key), one("cost_per_qty", centsToDecimal(rate.centsPerUnit), (o) => decimalToCents(o) === rate.centsPerUnit),
          startDate("start_date", rate.effectiveDate, undefined),
          ...priceColumns.map(([f, col]) => one(col, rate[f] === undefined ? "" : centsToDecimal(rate[f]!), (o) => {
            const p = priceOf(o);
            return rate[f] === undefined ? p === undefined || p < 0 : p === rate[f];
          })),
        ],
      };
    })),
  });

  // Activity codes
  const typeMap = allocate(s.codeTypes.map((t) => t.id), bk?.codeTypes, usedKeys("ACTVTYPE", "actv_code_type_id"), true);
  const valueIds = s.codeTypes.flatMap((t) => t.values.map((v) => v.id));
  const oldValueKeys = new Set(bk ? baseRows("ACTVCODE").filter((r) => Object.values(bk.codeTypes).includes(r.actv_code_type_id ?? "")).map((r) => r.actv_code_id ?? "") : []);
  const valueMap = allocate(valueIds, Object.fromEntries(valueIds.filter((v) => oldValueKeys.has(v)).map((v) => [v, v])), usedKeys("ACTVCODE", "actv_code_id"), true);
  const ourTypes = new Set(bk ? Object.values(bk.codeTypes) : []);
  specs.push({
    name: "ACTVTYPE", ours: (r) => ourTypes.has(r.actv_code_type_id ?? ""), keyOf: (r) => r.actv_code_type_id ?? "",
    wants: s.codeTypes.map((t, i) => {
      const key = typeMap.get(t.id)!;
      return {
        key, groups: [
          text("actv_code_type_id", key), newOnly("seq_num", String(i + 1)), text("actv_code_type", t.name, `codeTypes[${t.id}].name`),
          one("proj_id", t.scope === "project" ? pid : "", (o) => t.scope !== "project" || o === pid),
          // wbs_id holds the EPS node of an EPS-scoped type; other types keep what the file had, since it is not read.
          one("wbs_id", t.scope === "eps" ? t.epsId ?? "" : "", (o) => t.scope !== "eps" || o === (t.epsId ?? "")),
          code("actv_code_type_scope", CODE_SCOPE_CODES, t.scope),
        ],
      };
    }),
  });
  specs.push({
    name: "ACTVCODE", ours: (r) => ourTypes.has(r.actv_code_type_id ?? ""), keyOf: (r) => r.actv_code_id ?? "",
    wants: s.codeTypes.flatMap((t) => {
      const keys = new Set(t.values.map((v) => valueMap.get(v.id)!));
      return t.values.map((v, i) => {
        const key = valueMap.get(v.id)!;
        return {
          key, groups: [
            text("actv_code_id", key),
            ref("parent_actv_code_id", v.parentId === undefined ? undefined : valueMap.get(v.parentId) ?? v.parentId, keys),
            text("actv_code_type_id", typeMap.get(t.id)!), text("actv_code_name", v.name, `codeTypes[${t.id}].values[${v.id}].name`),
            text("short_name", v.code, `codeTypes[${t.id}].values[${v.id}].code`), newOnly("seq_num", String(i + 1)),
          ],
        };
      });
    }),
  });

  // Activities
  const actMap = allocate(s.activities.map((a) => a.id), bk?.activities, usedKeys("TASK", "task_id"), false);
  const ourTasks = new Set(bk ? Object.values(bk.activities) : []);
  const work = new Map<string, { act: number; rem: number }>();
  for (const a of s.assignments) {
    const w = work.get(a.activityId) ?? { act: 0, rem: 0 };
    work.set(a.activityId, { act: w.act + a.actualUnits, rem: w.rem + a.remainingUnits });
  }
  const constraintCells = (c: Constraint | undefined, calId: string) =>
    !c ? ["", ""] : [codeFor(CONSTRAINT_CODES, c.type), c.date === undefined ? "" : isFinishSide(c) ? finishStamp(c.date, calId) : startStamp(c.date, calId)];
  const percentGroup = (a: Activity): Group => {
    const rec = (o: string[]): Rec => ({ phys_complete_pct: o[0] ?? "", act_work_qty: o[1] ?? "", remain_work_qty: o[2] ?? "" });
    const want = (o: string[]): string[] => {
      const p = String(a.percentComplete);
      if (a.percentCompleteType === "physical") return [p, o[1] ?? "", o[2] ?? ""];
      if (a.percentCompleteType === "units") {
        // The old work quantities, else the assignments' units, else the percent itself out of 100.
        const w = work.get(a.id);
        const tries = [[o[1] ?? "", o[2] ?? ""], ...(w ? [[String(w.act), String(w.rem)]] : []), [p, String(100 - a.percentComplete)]];
        const fit = tries.find(([x, y]) => percentOf(a, rec(["", x!, y!])) === a.percentComplete) ?? tries[tries.length - 1]!;
        return [o[0] || "0", fit[0]!, fit[1]!];
      }
      return [o[0] || "0", o[1] ?? "", o[2] ?? ""];
    };
    const same = (o: string[]) => percentOf(a, rec(o)) === a.percentComplete;
    if (!same(want(["", "", ""])))
      issue("percentComplete", `activities[${a.id}].percentComplete`,
        `the file holds ${a.percentCompleteType} percent complete from the activity's dates and quantities; ${a.percentComplete} reads back as ${percentOf(a, rec(want(["", "", ""])))}`);
    return { fields: ["phys_complete_pct", "act_work_qty", "remain_work_qty"], want, same };
  };
  const suspendColumns = s.activities.some((a) => a.suspendDate !== undefined || a.resumeDate !== undefined)
    || file.tables.some((t) => t.name === "TASK" && (t.fields.includes("suspend_date") || t.fields.includes("resume_date")));
  specs.push({
    name: "TASK", ours: (r) => r.proj_id === pid && ourTasks.has(r.task_id ?? ""), keyOf: (r) => r.task_id ?? "",
    wants: s.activities.map((a) => {
      const key = actMap.get(a.id)!;
      const w = `activities[${a.id}]`;
      const hpd = hpdOf(a.calendarId);
      const calKey = calMap.get(a.calendarId) ?? a.calendarId;
      const wbsKey = wbsMap.get(a.wbsId) ?? a.wbsId;
      const rem = a.remainingDuration;
      const status = a.actualFinish ? "TK_Complete" : a.actualStart ? "TK_Active" : "TK_NotStart";
      return {
        key, groups: [
          text("task_id", key), text("proj_id", pid),
          one("wbs_id", wbsKey, (o) => (wbsKeys.has(o) ? o : rootKey) === wbsKey),
          one("clndr_id", calKey, (o) => (o || defaultCalKey) === calKey),
          text("task_code", a.id, `${w}.id`), text("task_name", a.name, `${w}.name`),
          code("task_type", ACTIVITY_TYPE_CODES, a.type), code("duration_type", DURATION_TYPE_CODES, a.durationType),
          code("complete_pct_type", PERCENT_TYPE_CODES, a.percentCompleteType),
          // The reader takes progress from the dates; a file that leaves status empty is left so.
          one("status_code", status, (o) => o === status || o === ""),
          hours("target_drtn_hr_cnt", a.originalDuration, hpd),
          one("remain_drtn_hr_cnt", rem === undefined ? "" : formatHours(rem * hpd), (o) => {
            const n = num(o);
            if (rem === undefined) return n === undefined;
            return n !== undefined && (a.actualFinish ? rem === 0 : roundDays(n / hpd) === rem);
          }),
          startDate("act_start_date", a.actualStart, a.calendarId),
          finishDate("act_end_date", a.actualFinish, a.calendarId),
          // Suspend and resume take effect from the start of their day; the columns are added only when needed.
          ...(suspendColumns ? [startDate("suspend_date", a.suspendDate, a.calendarId), startDate("resume_date", a.resumeDate, a.calendarId)] : []),
          percentGroup(a),
          {
            fields: ["cstr_type", "cstr_date", "cstr_type2", "cstr_date2"],
            want: () => [...constraintCells(a.constraint, a.calendarId), ...constraintCells(a.secondaryConstraint, a.calendarId)],
            same: ([t1, d1, t2, d2]) => {
              const c1 = readConstraint(t1 ?? "", d1 ?? ""), c2 = readConstraint(t2 ?? "", d2 ?? "");
              const [p, q] = c1 ? [c1, c2] : [c2, undefined];
              return sameConstraint(p, a.constraint) && sameConstraint(q, a.secondaryConstraint);
            },
          },
        ],
      };
    }),
  });

  // Relationships, matched by predecessor, successor and type.
  const actById = new Map(s.activities.map((a) => [a.id, a]));
  const lagHpd = (predId: string, succId: string) => {
    switch (proj.lagCalendar) {
      case "twentyFourHour": return 24;
      case "predecessor": return hpdOf(actById.get(predId)?.calendarId);
      case "projectDefault": return hpdOf(defaultCal);
      default: return hpdOf(actById.get(succId)?.calendarId);
    }
  };
  specs.push({
    name: "TASKPRED", autoKey: "task_pred_id",
    ours: (r) => r.proj_id === pid && mineProj(r.pred_proj_id ?? "") && ourTasks.has(r.task_id ?? "") && ourTasks.has(r.pred_task_id ?? "")
      && (r.pred_type ?? "") in RELATIONSHIP_CODES,
    keyOf: (r) => `${r.pred_task_id}|${r.task_id}|${RELATIONSHIP_CODES[r.pred_type ?? ""]}`,
    wants: s.relationships.map((l) => {
      const p = actMap.get(l.predId) ?? l.predId, q = actMap.get(l.succId) ?? l.succId;
      return {
        key: `${p}|${q}|${l.type}`, groups: [
          text("task_id", q), text("pred_task_id", p), text("proj_id", pid), one("pred_proj_id", pid, mineProj),
          code("pred_type", RELATIONSHIP_CODES, l.type), hours("lag_hr_cnt", l.lag, lagHpd(l.predId, l.succId)),
        ],
      };
    }),
  });

  // Assignments and expenses
  const asgMap = allocate(s.assignments.map((a) => a.id), bk?.assignments, usedKeys("TASKRSRC", "taskrsrc_id"), true);
  const ourAsg = new Set(bk ? Object.values(bk.assignments) : []);
  // Actuals are regular plus overtime: the old overtime is kept when it fits inside the new total.
  const split = (total: number, fmt: (n: number) => string, parse: (o: string) => number | undefined) => (o: string[]) => {
    const old = o[1] ?? "";
    const ot = old.trim() === "" ? undefined : parse(old);
    if (ot !== undefined && ot >= 0 && ot <= total && total - ot + ot === total) return [fmt(total - ot), old];
    return [fmt(total), old === "" ? "" : fmt(0)];
  };
  // The drive activity dates column is added only when an assignment holds the flag or the file has the column.
  const drivingColumn = s.assignments.some((a) => a.driving !== undefined)
    || file.tables.some((t) => t.name === "TASKRSRC" && t.fields.includes("rollup_dates_flag"));
  const flagOf = (o: string) => (o === "Y" ? true : o === "N" ? false : undefined);
  const linkColumn = s.assignments.some((a) => a.costLinked !== undefined) || hasColumn("TASKRSRC", "cost_qty_link_flag");
  const rateColumn = s.assignments.some((a) => a.rateType !== undefined) || hasColumn("TASKRSRC", "rate_type");
  // A reference to a role or curve: one the model dropped is cleared; one the reader never read is kept as written.
  const held = (field: string, key: string | undefined, known: Set<string>, read: Set<string>) =>
    one(field, key ?? "", (o) => (key === undefined ? o === "" || (!known.has(o) && !read.has(o)) : o === key));
  // The role and curve columns likewise.
  const roleColumn = s.assignments.some((a) => a.roleId !== undefined) || hasColumn("TASKRSRC", "role_id");
  const curveColumn = s.assignments.some((a) => a.curveId !== undefined) || hasColumn("TASKRSRC", "curv_id");
  specs.push({
    name: "TASKRSRC", ours: (r) => ourAsg.has(r.taskrsrc_id ?? ""), keyOf: (r) => r.taskrsrc_id ?? "",
    wants: s.assignments.map((a) => {
      const key = asgMap.get(a.id)!;
      return {
        key, groups: [
          text("taskrsrc_id", key), text("task_id", actMap.get(a.activityId) ?? a.activityId), text("proj_id", pid),
          ref("acct_id", acctKey(a.costAccountId), acctKeys),
          text("rsrc_id", a.resourceId === undefined ? "" : resMap.get(a.resourceId) ?? a.resourceId),
          ...(roleColumn ? [held("role_id", a.roleId === undefined ? undefined : roleMap.get(a.roleId) ?? a.roleId, roleKeys, ourRoles)] : []),
          ...(curveColumn ? [held("curv_id", a.curveId === undefined ? undefined : curveMap.get(a.curveId) ?? a.curveId, curveKeys, ourCurves)] : []),
          quantity("remain_qty", a.remainingUnits), quantity("target_qty", a.budgetedUnits),
          {
            fields: ["act_reg_qty", "act_ot_qty"], want: split(a.actualUnits, String, num),
            same: ([r, o]) => (num(r) ?? 0) + (num(o) ?? 0) === a.actualUnits,
          },
          money("target_cost", a.budgetedCost),
          {
            fields: ["act_reg_cost", "act_ot_cost"], want: split(a.actualCost, centsToDecimal, decimalToCents),
            same: ([r, o]) => [r, o].reduce((t, v) => t + ((v ?? "").trim() === "" ? 0 : decimalToCents(v!) ?? 0), 0) === a.actualCost,
          },
          money("remain_cost", a.remainingCost),
          ...(drivingColumn ? [one("rollup_dates_flag", a.driving === undefined ? "" : a.driving ? "Y" : "N", (o) => flagOf(o) === a.driving)] : []),
          ...(linkColumn ? [one("cost_qty_link_flag", a.costLinked === undefined ? "" : a.costLinked ? "Y" : "N", (o) => flagOf(o) === a.costLinked)] : []),
          ...(rateColumn ? [one("rate_type", a.rateType === undefined ? "" : codeFor(RATE_TYPE_CODES, a.rateType),
            (o) => (o === "" ? undefined : RATE_TYPE_CODES[o]) === a.rateType || (a.rateType === undefined && RATE_TYPE_CODES[o] === undefined))] : []),
        ],
      };
    }),
  });
  const expMap = allocate(s.expenses.map((e) => e.id), bk?.expenses, usedKeys("PROJCOST", "cost_item_id"), true);
  const ourExp = new Set(bk ? Object.values(bk.expenses) : []);
  const accrualColumn = s.expenses.some((e) => e.accrual !== undefined) || hasColumn("PROJCOST", "cost_load_type");
  specs.push({
    name: "PROJCOST", ours: (r) => ourExp.has(r.cost_item_id ?? ""), keyOf: (r) => r.cost_item_id ?? "",
    wants: s.expenses.map((e) => {
      const key = expMap.get(e.id)!;
      return {
        key, groups: [
          text("cost_item_id", key), ref("acct_id", acctKey(e.costAccountId), acctKeys), text("proj_id", pid),
          text("task_id", actMap.get(e.activityId) ?? e.activityId), text("cost_name", e.name, `expenses[${e.id}].name`),
          money("target_cost", e.budgetedCost), money("act_cost", e.actualCost), money("remain_cost", e.remainingCost),
          ...(accrualColumn ? [one("cost_load_type", e.accrual === undefined ? "" : codeFor(ACCRUAL_CODES, e.accrual),
            (o) => (o === "" ? undefined : ACCRUAL_CODES[o]) === e.accrual || (e.accrual === undefined && ACCRUAL_CODES[o] === undefined))] : []),
        ],
      };
    }),
  });

  // Code assignments, matched by activity and code type.
  specs.push({
    name: "TASKACTV",
    ours: (r) => mineProj(r.proj_id ?? "") && ourTasks.has(r.task_id ?? "") && ourTypes.has(r.actv_code_type_id ?? ""),
    keyOf: (r) => `${r.task_id}|${r.actv_code_type_id}`,
    wants: s.codeAssignments.map((c) => {
      const t = actMap.get(c.activityId) ?? c.activityId, ty = typeMap.get(c.codeTypeId) ?? c.codeTypeId;
      return {
        key: `${t}|${ty}`, groups: [
          text("task_id", t), text("actv_code_type_id", ty), text("actv_code_id", valueMap.get(c.valueId) ?? c.valueId),
          one("proj_id", pid, mineProj),
        ],
      };
    }),
  });

  for (const spec of specs) mergeTable(file, spec);

  const obj = (m: Map<string, string>) => Object.fromEntries([...m].sort((a, b) => cmp(a[0], b[0])));
  const keys: XerKeys = {
    project: pid, calendars: obj(calMap), wbs: obj(wbsMap), activities: obj(actMap), resources: obj(resMap),
    roles: obj(roleMap), curves: obj(curveMap), assignments: obj(asgMap), costAccounts: obj(acctMap), expenses: obj(expMap), codeTypes: obj(typeMap),
  };
  issues.sort((a, b) => cmp(a.where, b.where) || cmp(a.code, b.code) || cmp(a.message, b.message));
  return { text: formatXer(file), file, keys, issues };
}
