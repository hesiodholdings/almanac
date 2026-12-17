// A stdio MCP server over @hesiod/almanac. Four read-only tools: read_schedule, schedule_health, critical_path and
// compare_schedules. Each takes local file paths (XER, P6 XML or Microsoft Project XML), reads them, and returns JSON.
// Nothing is written and nothing leaves the machine.

import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readSchedule, FORMAT_NAMES, type ReadScheduleResult, type ScheduleFormat } from "../io";
import { criticalPath, scheduleChanges, scheduleHealth, summarizeSchedule } from "../summary";
import type { Schedule } from "../engine/model";

export const VERSION = "0.1.0";
/** Files larger than this are refused (schedules of tens of thousands of activities stay well under it). */
export const MAX_BYTES = 200 * 1024 * 1024;

const formatArg = z.enum(["xer", "p6xml", "mspdi"]).optional()
  .describe("Skip detection: xer (P6 XER), p6xml (P6 XML), mspdi (Microsoft Project XML).");
const projectArg = z.string().optional()
  .describe("XER or P6 XML holding several projects: the project id or short name to read. Default: the first exported.");

export interface Loaded {
  path: string;
  format: ScheduleFormat;
  schedule: Schedule;
  issues: ReadScheduleResult["issues"];
}

/** Reads a schedule file from disk; throws a plain message when it cannot. */
export async function loadSchedule(path: string, format?: ScheduleFormat, project?: string): Promise<Loaded> {
  const full = resolve(path);
  const info = await stat(full).catch(() => null);
  if (!info || !info.isFile()) throw new Error(`no file at ${full}`);
  if (info.size > MAX_BYTES) throw new Error(`${full} is ${info.size} bytes; the limit is ${MAX_BYTES}`);
  const bytes = new Uint8Array(await readFile(full));
  const r = readSchedule(bytes, { ...(format ? { format } : {}), ...(project ? { project } : {}) });
  if (!r.schedule) {
    const why = r.issues.slice(0, 5).map((i) => i.message).join("; ");
    throw new Error(`${full} holds no project the ${FORMAT_NAMES[r.format]} reader could read${why ? `: ${why}` : ""}`);
  }
  return { path: full, format: r.format, schedule: r.schedule, issues: r.issues };
}

const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }],
});
const fileInfo = (l: Loaded, issueLimit = 50) => ({
  path: l.path,
  format: l.format,
  formatName: FORMAT_NAMES[l.format],
  readIssues: l.issues.length,
  issues: l.issues.slice(0, issueLimit),
});

export function createServer(): McpServer {
  const server = new McpServer({ name: "almanac", version: VERSION });

  server.registerTool("read_schedule", {
    title: "Read a schedule file",
    description:
      "Read a Primavera P6 XER, P6 XML or Microsoft Project XML schedule from a local path. Returns the project, "
      + "counts, activities (with calculated early dates, total float and critical flag), WBS, relationships, a "
      + "calendars summary, and what the reader could not hold.",
    inputSchema: {
      path: z.string().describe("Absolute or working-directory-relative path to the schedule file."),
      format: formatArg,
      project: projectArg,
      limit: z.number().int().min(1).max(20000).optional().describe("Most activities and relationships to list (default 500)."),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ path, format, project, limit }) => {
    try {
      const l = await loadSchedule(path, format, project);
      return ok({ file: fileInfo(l), ...summarizeSchedule(l.schedule, limit ? { limit } : {}) });
    } catch (e) { return fail(e); }
  });

  server.registerTool("schedule_health", {
    title: "Schedule health checks",
    description:
      "Run the DCMA 14-point assessment (logic, leads, lags, relationship types, hard constraints, high float, negative "
      + "float, high duration, invalid dates, resources, missed tasks, critical path test, CPLI, BEI) and the general "
      + "specification checks on a schedule file. Pass a baseline file to compare missed tasks and BEI against it.",
    inputSchema: {
      path: z.string().describe("The schedule to check."),
      baseline_path: z.string().optional().describe("The accepted baseline schedule (DC-08, DC-11, DC-14)."),
      previous_path: z.string().optional().describe("The previous accepted update, for the update-to-update checks."),
      kind: z.enum(["baseline", "update"]).optional().describe("Default: update when any activity has an actual date."),
      format: formatArg,
      project: projectArg,
      limit: z.number().int().min(1).max(5000).optional().describe("Most findings to list (default 200)."),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ path, baseline_path, previous_path, kind, format, project, limit }) => {
    try {
      const l = await loadSchedule(path, format, project);
      const baseline = baseline_path ? (await loadSchedule(baseline_path)).schedule : undefined;
      const previous = previous_path ? (await loadSchedule(previous_path)).schedule : undefined;
      const report = scheduleHealth(l.schedule, {
        ...(kind ? { kind } : {}), ...(baseline ? { baseline } : {}), ...(previous ? { previous } : {}),
      }, limit ? { limit } : {});
      return ok({ file: fileInfo(l, 20), ...report });
    } catch (e) { return fail(e); }
  });

  server.registerTool("critical_path", {
    title: "Critical path",
    description:
      "Calculate a schedule file (forward and backward pass from its data date) and return the project finish, the "
      + "longest path in work order with what drives each activity, the critical activities, float bands and the "
      + "first float paths.",
    inputSchema: {
      path: z.string().describe("The schedule file."),
      critical_by: z.enum(["totalFloat", "longestPath"]).optional().describe("Default totalFloat."),
      critical_float: z.number().optional().describe("Critical when total float is at or under this many workdays (default 0)."),
      near_critical_float: z.number().optional().describe("Near-critical limit in workdays (default 10)."),
      max_paths: z.number().int().min(0).max(100).optional().describe("Float paths to build (default 5)."),
      format: formatArg,
      project: projectArg,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ path, critical_by, critical_float, near_critical_float, max_paths, format, project }) => {
    try {
      const l = await loadSchedule(path, format, project);
      const report = criticalPath(l.schedule, {
        ...(critical_by ? { criticalBy: critical_by } : {}),
        ...(critical_float !== undefined ? { criticalFloat: critical_float } : {}),
        ...(near_critical_float !== undefined ? { nearCriticalFloat: near_critical_float } : {}),
        ...(max_paths !== undefined ? { maxPaths: max_paths } : {}),
      });
      return ok({ file: fileInfo(l, 20), ...report });
    } catch (e) { return fail(e); }
  });

  server.registerTool("compare_schedules", {
    title: "Compare two schedules",
    description:
      "Compare an earlier and a later version of a schedule (any mix of the three formats): activities added and "
      + "deleted, name, WBS, calendar, constraint, duration, logic, lag and progress changes, finish moves with float "
      + "change, and who joined or left the longest path.",
    inputSchema: {
      before_path: z.string().describe("The earlier schedule (baseline or previous update)."),
      after_path: z.string().describe("The later schedule."),
      limit: z.number().int().min(1).max(20000).optional().describe("Most changes and finish moves to list (default 300)."),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ before_path, after_path, limit }) => {
    try {
      const before = await loadSchedule(before_path);
      const after = await loadSchedule(after_path);
      const report = scheduleChanges(before.schedule, after.schedule, limit ? { limit } : {});
      return ok({ before: fileInfo(before, 10), after: fileInfo(after, 10), ...report });
    } catch (e) {
      const v = (e as { validation?: unknown }).validation;
      return v ? { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: (e as Error).message, validation: v }, null, 2) }] } : fail(e);
    }
  });

  return server;
}

/** Serves on stdin and stdout until the client closes the connection. */
export async function main(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}
