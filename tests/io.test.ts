import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectFormat, readSchedule, writeSchedule } from "../src/io";
import { validateSchedule } from "../src/engine/model";
import { cpm } from "../src/engine/cpm";
import { fixtureFiles, FIXTURE_SCHEDULES } from "../scripts/fixtures";

const dir = join(__dirname, "fixtures", "synthetic");
const bytes = (name: string) => new Uint8Array(readFileSync(join(dir, name)));

describe("synthetic fixtures", () => {
  it("are exactly what scripts/fixtures.ts writes today", () => {
    for (const [name, want] of fixtureFiles()) expect(Buffer.from(bytes(name)).equals(Buffer.from(want)), name).toBe(true);
  });

  it("are valid schedules", () => {
    for (const [name, s] of Object.entries(FIXTURE_SCHEDULES)) expect(validateSchedule(s), name).toEqual([]);
  });
});

describe("detectFormat", () => {
  it("tells the three formats apart from text or bytes", () => {
    expect(detectFormat(bytes("grid-200.xer"))).toBe("xer");
    expect(detectFormat(bytes("grid-200.p6.xml"))).toBe("p6xml");
    expect(detectFormat(bytes("grid-200.mspdi.xml"))).toBe("mspdi");
    expect(detectFormat(new TextDecoder().decode(bytes("grid-200.mspdi.xml")))).toBe("mspdi");
    expect(detectFormat("﻿ERMHDR\t20.12")).toBe("xer");
    expect(detectFormat("hello")).toBeNull();
  });
});

describe("readSchedule", () => {
  it("reads the same network from all three formats", () => {
    const finish = new Set<string>();
    for (const ext of [".xer", ".p6.xml", ".mspdi.xml"]) {
      const r = readSchedule(bytes(`grid-200${ext}`));
      expect(r.schedule, ext).toBeDefined();
      expect(validateSchedule(r.schedule!), ext).toEqual([]);
      expect(r.schedule!.activities).toHaveLength(202);
      expect(r.schedule!.relationships).toHaveLength(279);
      finish.add(cpm(r.schedule!).earlyFinish);
    }
    expect([...finish]).toEqual([cpm(FIXTURE_SCHEDULES["grid-200"]!).earlyFinish]);
  });

  it("keeps progress through each format", () => {
    for (const ext of [".xer", ".p6.xml", ".mspdi.xml"]) {
      const s = readSchedule(bytes(`sample-update${ext}`)).schedule!;
      expect(s.project.dataDate, ext).toBe("2027-03-15");
      const a = s.activities.find((x) => x.id === "A1010")!;
      expect([a.actualStart, a.actualFinish], ext).toEqual(["2027-03-02", "2027-03-04"]);
    }
  });

  it("refuses content that is no schedule", () => {
    expect(() => readSchedule("not a schedule")).toThrow(/not a schedule file/);
  });

  it("honours an explicit format", () => {
    const r = readSchedule(bytes("sample-baseline.xer"), { format: "xer" });
    expect(r.format).toBe("xer");
    expect(r.schedule!.project.id).toBe("SAMPLE-1");
  });
});

describe("writeSchedule", () => {
  it("round-trips a schedule through each format to the same dates", () => {
    const s = FIXTURE_SCHEDULES["sample-update"]!;
    const want = cpm(s).activities.map((d) => [d.id, d.earlyStart, d.earlyFinish, d.totalFloat]);
    for (const f of ["xer", "p6xml", "mspdi"] as const) {
      const back = readSchedule(writeSchedule(s, f).bytes).schedule!;
      expect(cpm(back).activities.map((d) => [d.id, d.earlyStart, d.earlyFinish, d.totalFloat]), f).toEqual(want);
    }
  });

  it("writes XER as Windows-1252 bytes, with UTF-8 and a byte order mark only when needed", () => {
    const s = FIXTURE_SCHEDULES["sample-baseline"]!;
    const named = (name: string) => ({ ...s, activities: s.activities.map((a) => (a.id === "A1050" ? { ...a, name } : a)) });
    const plain = writeSchedule(named("Café slab"), "xer").bytes;
    expect(plain[0]).toBe(0x45); // "E", no byte order mark
    expect(plain.includes(0xe9)).toBe(true); // é as one Windows-1252 byte
    const wide = writeSchedule(named("Slab 一"), "xer").bytes;
    expect([...wide.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(readSchedule(wide).schedule!.activities.find((a) => a.id === "A1050")!.name).toBe("Slab 一");
  });
});
