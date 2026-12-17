import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/mcp/server";

const fx = (name: string) => join(__dirname, "fixtures", "synthetic", name);
type Text = { content: { type: string; text: string }[]; isError?: boolean };
const json = (r: unknown) => JSON.parse((r as Text).content[0]!.text);

let client: Client;

beforeAll(async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer().connect(a);
  client = new Client({ name: "test", version: "0" });
  await client.connect(b);
});
afterAll(async () => { await client.close(); });

describe("MCP server (in memory)", () => {
  it("lists the four read-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["compare_schedules", "critical_path", "read_schedule", "schedule_health"]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it("read_schedule returns activities, WBS, relationships and calendars", async () => {
    const r = json(await client.callTool({ name: "read_schedule", arguments: { path: fx("sample-update.xer") } }));
    expect(r.file.format).toBe("xer");
    expect(r.project).toMatchObject({ id: "SAMPLE-1", finish: "2027-06-11" });
    expect(r.activities).toHaveLength(14);
    expect(r.wbs).toHaveLength(6);
    expect(r.relationships).toHaveLength(16);
    expect(r.calendars.map((c: { name: string }) => c.name)).toEqual(["Five-day week", "Seven-day week"]);
  });

  it("schedule_health runs the DCMA points", async () => {
    const r = json(await client.callTool({ name: "schedule_health", arguments: { path: fx("grid-200.p6.xml") } }));
    expect(r.dcma).toHaveLength(14);
    expect(r.dcma.find((d: { id: string }) => d.id === "DC-02").status).toBe("fail");
  });

  it("schedule_health takes a baseline for an update", async () => {
    const r = json(await client.callTool({
      name: "schedule_health", arguments: { path: fx("sample-update.mspdi.xml"), baseline_path: fx("sample-baseline.mspdi.xml") },
    }));
    expect(r.kind).toBe("update");
    expect(r.dcma.find((d: { id: string }) => d.id === "DC-14").status).not.toBe("notApplicable");
  });

  it("critical_path returns the longest path", async () => {
    const r = json(await client.callTool({ name: "critical_path", arguments: { path: fx("sample-update.p6.xml") } }));
    expect(r.projectFinish).toBe("2027-06-11");
    expect(r.longestPath.at(-1).id).toBe("A1130");
  });

  it("compare_schedules works across formats", async () => {
    const r = json(await client.callTool({
      name: "compare_schedules", arguments: { before_path: fx("sample-baseline.xer"), after_path: fx("sample-update.mspdi.xml") },
    }));
    expect(r.added).toEqual(["A1120"]);
    expect(r.project.finishVariance).toBe(4);
  });

  it("returns an error result for a missing or unreadable file", async () => {
    const missing = (await client.callTool({ name: "read_schedule", arguments: { path: "/nonexistent/x.xer" } })) as Text;
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toMatch(/no file at/);
    const dir = mkdtempSync(join(tmpdir(), "sio-"));
    writeFileSync(join(dir, "notes.txt"), "hello");
    const junk = (await client.callTool({ name: "read_schedule", arguments: { path: join(dir, "notes.txt") } })) as Text;
    expect(junk.isError).toBe(true);
    expect(junk.content[0]!.text).toMatch(/not a schedule file/);
  });
});

const cli = join(__dirname, "..", "dist", "mcp", "cli.js");

describe.runIf(existsSync(cli))("MCP server over stdio (built dist)", () => {
  it("answers a real client through the almanac-mcp command", async () => {
    const c = new Client({ name: "stdio-test", version: "0" });
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [cli] }));
    try {
      const r = json(await c.callTool({ name: "critical_path", arguments: { path: fx("grid-200.xer") } }));
      expect(r.longestPath.length).toBeGreaterThan(0);
    } finally {
      await c.close();
    }
  });

  it("is importable as a library from dist", () => {
    const out = execFileSync(process.execPath, ["--input-type=module", "-e",
      `import { readSchedule, criticalPath } from ${JSON.stringify(join(__dirname, "..", "dist", "index.js"))};
       import { readFileSync } from "node:fs";
       const { schedule } = readSchedule(readFileSync(${JSON.stringify(fx("sample-update.xer"))}));
       console.log(criticalPath(schedule).projectFinish);`]).toString().trim();
    expect(out).toBe("2027-06-11");
  });
});
