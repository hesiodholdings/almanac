// The XER line grammar (docs/XER.md): a header line, then tables of field names and rows, then an end mark.
//
// parseXer keeps every table, field and value exactly as written, in file order, so a writer can put back what the
// reader does not use. It never throws; lines it cannot place are returned as issues.

export interface XerTable {
  name: string;
  fields: string[];
  /** Values as written, positional against fields. A row may be shorter than fields (trailing empties left off). */
  rows: string[][];
}

export interface XerFile {
  /** The values after ERMHDR on the first line. */
  header: string[];
  tables: XerTable[];
  /** True when the file ends with %E. */
  ended: boolean;
  /** The line break the file uses, so a writer can repeat it. */
  lineEnd: "\r\n" | "\n";
  /** True when the last line ends with a line break. */
  finalLineEnd: boolean;
}

export interface XerIssue {
  code: string;
  /** Where the issue is: a line number, or table[key].field. */
  where: string;
  message: string;
}

/**
 * Bytes to text. A UTF-8 byte order mark selects UTF-8; anything else is read as Windows-1252, the format's default.
 */
export function decodeXer(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  return new TextDecoder("windows-1252").decode(bytes);
}

export function parseXer(text: string): { file: XerFile; issues: XerIssue[] } {
  const issues: XerIssue[] = [];
  const issue = (code: string, line: number, message: string) => issues.push({ code, where: `line ${line}`, message });
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lineEnd = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r?\n/);
  const finalLineEnd = lines.length > 1 && lines[lines.length - 1] === "";
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const file: XerFile = { header: [], tables: [], ended: false, lineEnd, finalLineEnd };
  let table: XerTable | undefined;
  lines.forEach((line, i) => {
    const n = i + 1;
    const cells = line.split("\t");
    const mark = cells[0];
    if (file.ended) {
      if (line !== "") issue("afterEnd", n, "text after the end mark is ignored");
      return;
    }
    if (n === 1) {
      if (mark === "ERMHDR") { file.header = cells.slice(1); return; }
      issue("noHeader", n, "the first line does not start with ERMHDR");
    }
    switch (mark) {
      case "%T":
        table = { name: cells[1] ?? "", fields: [], rows: [] };
        if (!table.name) issue("noTableName", n, "a table starts with no name");
        file.tables.push(table);
        return;
      case "%F":
        if (!table) { issue("fieldsOutsideTable", n, "field names appear before any table"); return; }
        if (table.fields.length) issue("fieldsTwice", n, `table ${table.name} lists its fields twice; the later list is used`);
        table.fields = cells.slice(1);
        return;
      case "%R":
        if (!table) { issue("rowOutsideTable", n, "a row appears before any table"); return; }
        if (cells.length - 1 > table.fields.length)
          issue("rowTooLong", n, `a row of ${table.name} has ${cells.length - 1} values for ${table.fields.length} fields`);
        table.rows.push(cells.slice(1));
        return;
      case "%E":
        file.ended = true;
        return;
      default:
        if (line !== "") issue("unknownLine", n, `a line starts with ${JSON.stringify(mark)}, which is not a record mark`);
    }
  });
  if (!file.ended) issues.push({ code: "noEnd", where: `line ${lines.length}`, message: "the file has no end mark %E" });
  return { file, issues };
}

/** A table's rows as field-name records. Missing trailing values read as empty strings. */
export function tableRecords(t: XerTable): Record<string, string>[] {
  return t.rows.map((row) => {
    const rec: Record<string, string> = {};
    t.fields.forEach((f, i) => { rec[f] = row[i] ?? ""; });
    return rec;
  });
}

/**
 * A parsed file back to text: the header line, each table with its field line and rows, the end mark, joined with the
 * file's own line break. Text that parseXer keeps comes back exactly as it was read.
 */
export function formatXer(file: XerFile): string {
  const line = (mark: string, cells: string[]) => [mark, ...cells].join("\t");
  const lines = [line("ERMHDR", file.header)];
  for (const t of file.tables) {
    lines.push(line("%T", [t.name]), line("%F", t.fields));
    for (const r of t.rows) lines.push(line("%R", r));
  }
  if (file.ended) lines.push("%E");
  return lines.join(file.lineEnd) + (file.finalLineEnd ? file.lineEnd : "");
}

// Windows-1252 bytes 0x80 to 0x9F that are not the same code point in Unicode.
const CP1252_HIGH: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88,
  0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93,
  0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b,
  0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};
// The five bytes Windows-1252 leaves undefined decode to the same code point, so they encode back to themselves.
const CP1252_SELF = new Set([0x81, 0x8d, 0x8f, 0x90, 0x9d]);

/**
 * Text to bytes, the reverse of decodeXer: Windows-1252 when every character has a byte there, else UTF-8 with a byte
 * order mark, which decodeXer reads back as UTF-8.
 */
export function encodeXer(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const b = c < 0x80 || (c >= 0xa0 && c <= 0xff) || CP1252_SELF.has(c) ? c : CP1252_HIGH[c];
    if (b === undefined) {
      const utf = new TextEncoder().encode(text);
      const withMark = new Uint8Array(utf.length + 3);
      withMark.set([0xef, 0xbb, 0xbf]);
      withMark.set(utf, 3);
      return withMark;
    }
    out[i] = b;
  }
  return out;
}
