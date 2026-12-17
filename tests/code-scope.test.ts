import { describe, expect, it } from "vitest";
import { type Schedule, validateSchedule } from "../src/engine/model";
import { readP6Xml, writeP6Xml } from "../src/formats/p6xml";
import { readXer, writeXer } from "../src/formats/xer";
import { writeMspdi } from "../src/formats/mspdi";
import culvert from "./fixtures/p6xml/culvert.xml?raw";
import pump from "./fixtures/xer/pump-station.xer?raw";

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const scopes = (s: Schedule) => s.codeTypes.map((t) => `${t.id} ${t.scope}${t.epsId ? ` ${t.epsId}` : ""}`).sort();

// The pump station with its EPS-scoped Region type naming EPS node 7001.
const pumpEps = pump.replace("%R\t903\t4\t4\tRegion\t\t\tAS_EPS", "%R\t903\t4\t4\tRegion\t\t7001\tAS_EPS");
// The culvert with its global Phase type moved to EPS node 61.
const culvertEps = culvert.replace(
  "    <Name>Phase</Name>\r\n    <ObjectId>30</ObjectId>\r\n    <Scope>Global</Scope>",
  "    <EPSObjectId>61</EPSObjectId>\r\n    <Name>Phase</Name>\r\n    <ObjectId>30</ObjectId>\r\n    <Scope>EPS</Scope>",
);

describe("EPS code scope in the model", () => {
  it("holds a code type scoped to one EPS node", () => {
    const s = readXer(pumpEps).schedule!;
    expect(validateSchedule(s)).toEqual([]);
    expect(s.codeTypes.find((t) => t.id === "903")).toEqual({ id: "903", name: "Region", scope: "eps", epsId: "7001", values: [] });
  });

  it("rejects an EPS node on a type that is not EPS-scoped, and an empty one", () => {
    const s = readXer(pumpEps).schedule!;
    const a = clone(s); a.codeTypes.find((t) => t.id === "900")!.epsId = "7001";
    expect(validateSchedule(a).map((e) => `${e.code} ${e.path}`)).toEqual(["epsIdNotEps codeTypes[900].epsId"]);
    const b = clone(s); b.codeTypes.find((t) => t.id === "903")!.epsId = "";
    expect(validateSchedule(b).map((e) => `${e.code} ${e.path}`)).toEqual(["emptyId codeTypes[903].epsId"]);
  });
});

describe("EPS code scope through XER", () => {
  it("reads AS_EPS as EPS scope with its node from wbs_id", () => {
    const r = readXer(pumpEps);
    expect(scopes(r.schedule!)).toEqual(["900 global", "901 project", "903 eps 7001"]);
    expect(r.issues.filter((i) => i.where.startsWith("ACTVTYPE"))).toEqual([]);
  });

  it("writes an EPS-scoped type back byte for byte", () => {
    const r = readXer(pumpEps);
    expect(writeXer(r.schedule!, { base: r }).text).toBe(pumpEps);
  });

  it("writes a scope changed to EPS as AS_EPS with its node, and reads it back", () => {
    const r = readXer(pump);
    const s = clone(r.schedule!);
    Object.assign(s.codeTypes.find((t) => t.id === "900")!, { scope: "eps", epsId: "7002" });
    const text = writeXer(s, { base: r }).text;
    expect(text).toContain("%R\t900\t4\t1\tPhase\t\t7002\tAS_EPS");
    expect(scopes(readXer(text).schedule!)).toEqual(["900 eps 7002", "901 project", "903 eps"]);
  });

  it("writes EPS scope into a new file and reads it back", () => {
    const s = readXer(pumpEps).schedule!;
    const back = readXer(writeXer(s).text).schedule!;
    expect(scopes(back)).toEqual(scopes(s));
  });
});

describe("EPS code scope through P6 XML", () => {
  it("reads Scope EPS as EPS scope with its node from EPSObjectId", () => {
    const r = readP6Xml(culvertEps);
    expect(scopes(r.schedule!)).toEqual(["30 eps 61", "40 project"]);
    expect(r.issues.filter((i) => i.where.startsWith("ActivityCodeType"))).toEqual([]);
  });

  it("writes an EPS-scoped type back byte for byte", () => {
    const r = readP6Xml(culvertEps);
    expect(writeP6Xml(r.schedule!, { base: r }).text).toBe(culvertEps);
  });

  it("writes a scope changed to EPS with its EPSObjectId in schema order, and back to global", () => {
    const r = readP6Xml(culvert);
    const s = clone(r.schedule!);
    Object.assign(s.codeTypes.find((t) => t.id === "30")!, { scope: "eps", epsId: "61" });
    const text = writeP6Xml(s, { base: r }).text;
    expect(text).toContain("    <Length>8</Length>\r\n    <EPSObjectId>61</EPSObjectId>\r\n    <Name>Phase</Name>");
    expect(text).toContain("<Scope>EPS</Scope>");
    const r2 = readP6Xml(text);
    expect(scopes(r2.schedule!)).toEqual(["30 eps 61", "40 project"]);
    const s2 = clone(r2.schedule!);
    const t = s2.codeTypes.find((x) => x.id === "30")!;
    t.scope = "global"; delete t.epsId;
    expect(scopes(readP6Xml(writeP6Xml(s2, { base: r2 }).text).schedule!)).toEqual(["30 global", "40 project"]);
  });

  it("writes EPS scope into a new file and reads it back", () => {
    const s = readP6Xml(culvertEps).schedule!;
    expect(scopes(readP6Xml(writeP6Xml(s).text).schedule!)).toEqual(scopes(s));
  });

  it("carries EPS scope from XER to P6 XML and back", () => {
    const s = readXer(pumpEps).schedule!;
    const viaXml = readP6Xml(writeP6Xml(s).text).schedule!;
    expect(scopes(viaXml)).toEqual(scopes(s));
    expect(scopes(readXer(writeXer(viaXml).text).schedule!)).toEqual(scopes(s));
  });
});

describe("EPS code scope through Project XML", () => {
  it("reports EPS scope as not held, since outline codes have none", () => {
    const s = readXer(pumpEps).schedule!;
    expect(writeMspdi(s).issues.filter((i) => i.where === "codeTypes[903].scope").map((i) => i.code)).toEqual(["notHeld"]);
  });
});
