// One entry point for the three exchange formats: detect the format from the bytes, read it into the model, and
// write the model back out in any of the three.

import type { Schedule } from "./engine/model";
import { decodeXer, encodeXer, readXer, writeXer } from "./formats/xer";
import { readP6Xml, writeP6Xml } from "./formats/p6xml";
import { readMspdi, writeMspdi } from "./formats/mspdi";

export type ScheduleFormat = "xer" | "p6xml" | "mspdi";

export const FORMAT_NAMES: Record<ScheduleFormat, string> = {
  xer: "Primavera P6 XER",
  p6xml: "Primavera P6 XML",
  mspdi: "Microsoft Project XML (MSPDI)",
};

export interface ScheduleIssue {
  code: string;
  where?: string;
  message: string;
}

export interface ReadScheduleResult {
  format: ScheduleFormat;
  /** Undefined when the file holds no project. */
  schedule?: Schedule;
  /** What the reader could not hold or had to adjust, in the reader's own order. */
  issues: ScheduleIssue[];
}

export interface ReadScheduleOptions {
  /** Skip detection. */
  format?: ScheduleFormat;
  /** XER and P6 XML: the project to read when the file holds several (id or short name). */
  project?: string;
}

/** Text from bytes: XER is Windows-1252 unless it starts with a UTF-8 byte order mark; XML is UTF-8. */
function toText(input: string | Uint8Array, format?: ScheduleFormat): string {
  if (typeof input === "string") return input;
  const xerLike = format === "xer" || (format === undefined && looksLikeXer(input));
  return xerLike ? decodeXer(input) : new TextDecoder("utf-8").decode(input).replace(/^﻿/, "");
}

function looksLikeXer(bytes: Uint8Array): boolean {
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  return new TextDecoder("latin1").decode(bytes.subarray(start, start + 6)) === "ERMHDR";
}

/** The format of a schedule file from its content, or null when it is none of the three. */
export function detectFormat(input: string | Uint8Array): ScheduleFormat | null {
  const head = (typeof input === "string" ? input.slice(0, 4096) : new TextDecoder("latin1").decode(input.subarray(0, 4096)))
    .replace(/^﻿|^ï»¿/, "");
  if (head.startsWith("ERMHDR")) return "xer";
  if (/<APIBusinessObjects[\s>]/.test(head) || /<BusinessObjects[\s>]/.test(head)) return "p6xml";
  if (/<Project[\s>]/.test(head)) return "mspdi";
  return null;
}

/** Reads a schedule from file content in any of the three formats. */
export function readSchedule(input: string | Uint8Array, options: ReadScheduleOptions = {}): ReadScheduleResult {
  const format = options.format ?? detectFormat(input);
  if (format === null) throw new Error("not a schedule file this library reads (XER, P6 XML or Microsoft Project XML)");
  const text = toText(input, format);
  const project = options.project;
  if (format === "xer") {
    const r = readXer(text, project === undefined ? {} : { project });
    return { format, schedule: r.schedule, issues: r.issues.map(issue) };
  }
  if (format === "p6xml") {
    const r = readP6Xml(text, project === undefined ? {} : { project });
    return { format, schedule: r.schedule, issues: r.issues.map(issue) };
  }
  const r = readMspdi(text);
  return { format, schedule: r.schedule, issues: r.issues.map(issue) };
}

export interface WriteScheduleResult {
  format: ScheduleFormat;
  /** XER as Windows-1252 bytes (UTF-8 with a byte order mark when a character needs it); XML as UTF-8. */
  bytes: Uint8Array;
  text: string;
  issues: ScheduleIssue[];
}

/** Writes a schedule as a new file in the given format. */
export function writeSchedule(schedule: Schedule, format: ScheduleFormat): WriteScheduleResult {
  if (format === "xer") {
    const r = writeXer(schedule);
    return { format, text: r.text, bytes: encodeXer(r.text), issues: r.issues.map(issue) };
  }
  const r = format === "p6xml" ? writeP6Xml(schedule) : writeMspdi(schedule);
  return { format, text: r.text, bytes: new TextEncoder().encode(r.text), issues: r.issues.map(issue) };
}

function issue(i: { code: string; where?: string; message: string }): ScheduleIssue {
  return i.where === undefined ? { code: i.code, message: i.message } : { code: i.code, where: i.where, message: i.message };
}
