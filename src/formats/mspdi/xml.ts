// A small XML tree that keeps every byte: the reader takes values from it and the writer changes only the elements it
// must, so text it does not touch (declaration, comments, spacing, attributes, unknown elements) is written back as
// it came. Enough XML for the Project XML interchange file: elements, attributes kept as raw text, character data,
// entity and character references, CDATA, comments, processing instructions and a doctype. It never throws; text it
// cannot place is returned as issues and kept as raw text.

export interface XmlText { kind: "text"; raw: string }
/** A comment, processing instruction, CDATA section or doctype, kept as written. */
export interface XmlRaw { kind: "raw"; raw: string }
export interface XmlElement {
  kind: "element";
  name: string;
  /** The start tag as written, from "<" to ">" (or "/>" when empty). */
  open: string;
  /** The end tag as written; undefined for an empty-element tag. */
  close?: string;
  children: XmlNode[];
}
export type XmlNode = XmlText | XmlRaw | XmlElement;

export interface XmlDoc {
  /** Everything at the top level in order: declaration, comments, spacing and the root element. */
  nodes: XmlNode[];
}

export interface XmlIssue { code: string; where: string; message: string }

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Character data with entity and character references replaced. */
export function decodeText(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z]+);/g, (m, ref: string) => {
    if (ref[0] === "#") {
      const n = ref[1] === "x" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[ref] ?? m;
  });
}

/** Text escaped for character data. */
export const escapeText = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The local name of a tag name, without any prefix. */
const local = (n: string) => n.slice(n.indexOf(":") + 1);

export function parseXml(text: string): { doc: XmlDoc; issues: XmlIssue[] } {
  const issues: XmlIssue[] = [];
  const top: XmlNode[] = [];
  const stack: XmlElement[] = [];
  const add = (n: XmlNode) => (stack.length ? stack[stack.length - 1]!.children : top).push(n);
  const lineOf = (at: number) => String(text.slice(0, at).split("\n").length);
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0 || lt > i) {
      const end = lt < 0 ? text.length : lt;
      add({ kind: "text", raw: text.slice(i, end) });
      i = end;
      continue;
    }
    const rawUntil = (marker: string) => {
      const e = text.indexOf(marker, i);
      const end = e < 0 ? text.length : e + marker.length;
      if (e < 0) issues.push({ code: "unclosed", where: `line ${lineOf(i)}`, message: `no ${marker} after ${text.slice(i, i + 9)}` });
      add({ kind: "raw", raw: text.slice(i, end) });
      i = end;
    };
    if (text.startsWith("<!--", i)) { rawUntil("-->"); continue; }
    if (text.startsWith("<![CDATA[", i)) { rawUntil("]]>"); continue; }
    if (text.startsWith("<?", i)) { rawUntil("?>"); continue; }
    if (text.startsWith("<!", i)) { rawUntil(">"); continue; }
    // A tag: find its end outside quoted attribute values.
    let j = i + 1, quote = "";
    for (; j < text.length; j++) {
      const c = text[j]!;
      if (quote) { if (c === quote) quote = ""; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    if (j >= text.length) {
      issues.push({ code: "unclosed", where: `line ${lineOf(i)}`, message: "a tag has no closing >" });
      add({ kind: "text", raw: text.slice(i) });
      break;
    }
    const tag = text.slice(i, j + 1);
    i = j + 1;
    if (tag[1] === "/") {
      const name = tag.slice(2, -1).trim();
      const at = stack.map((e) => e.name).lastIndexOf(name);
      if (at < 0) {
        issues.push({ code: "strayEndTag", where: `line ${lineOf(i)}`, message: `end tag ${name} closes nothing; kept as text` });
        add({ kind: "raw", raw: tag });
        continue;
      }
      while (stack.length - 1 > at) {
        const e = stack.pop()!;
        issues.push({ code: "unclosedElement", where: e.name, message: `${e.name} is not closed before ${name}` });
        e.close = "";
      }
      stack.pop()!.close = tag;
      continue;
    }
    const name = /^<([^\s/>]+)/.exec(tag)?.[1] ?? "";
    const el: XmlElement = { kind: "element", name, open: tag, children: [] };
    add(el);
    if (!tag.endsWith("/>")) stack.push(el);
  }
  for (const e of stack) {
    issues.push({ code: "unclosedElement", where: e.name, message: `${e.name} is not closed at the end of the file` });
    e.close = "";
  }
  return { doc: { nodes: top }, issues };
}

const formatNode = (n: XmlNode): string =>
  n.kind === "element" ? n.open + n.children.map(formatNode).join("") + (n.close ?? "") : n.raw;

export const formatXml = (doc: XmlDoc) => doc.nodes.map(formatNode).join("");

export const cloneNode = <T extends XmlNode>(n: T): T =>
  (n.kind === "element" ? { ...n, children: n.children.map(cloneNode) } : { ...n }) as T;

export const rootOf = (doc: XmlDoc) => doc.nodes.find((n): n is XmlElement => n.kind === "element");

export const elements = (e: XmlElement, name?: string) =>
  e.children.filter((c): c is XmlElement => c.kind === "element" && (name === undefined || local(c.name) === name));

export const child = (e: XmlElement | undefined, name: string) => (e ? elements(e, name)[0] : undefined);

/** The items of a collection child, such as the Task elements of Tasks; empty when the collection is absent. */
export const itemsOf = (e: XmlElement | undefined, collection: string, item: string) => {
  const c = child(e, collection);
  return c ? elements(c, item) : [];
};

/** The text of an element: character data and CDATA, references decoded. Undefined when the element is absent. */
export function textOf(e: XmlElement | undefined): string | undefined {
  if (!e) return undefined;
  return e.children.map((c) => {
    if (c.kind === "text") return decodeText(c.raw);
    if (c.kind === "raw" && c.raw.startsWith("<![CDATA[")) return c.raw.slice(9, c.raw.endsWith("]]>") ? -3 : undefined);
    return "";
  }).join("");
}

/** The text of a child element, trimmed; undefined when absent. */
export const valueOf = (e: XmlElement | undefined, name: string) => textOf(child(e, name))?.trim();

/** The spacing a parent puts before its child elements, and before its own end tag. */
function spacing(parent: XmlElement, depthIndent: string, unit: string, eol: string) {
  const firstText = parent.children.find((c, k) => c.kind === "text" && parent.children[k + 1]?.kind === "element") as XmlText | undefined;
  const lastText = parent.children[parent.children.length - 1];
  const inner = firstText && /^\s+$/.test(firstText.raw) ? firstText.raw : eol + depthIndent + unit;
  const outer = lastText?.kind === "text" && /^\s+$/.test(lastText.raw) ? lastText.raw : eol + depthIndent;
  return { inner, outer };
}

/** Layout used when inserting: the line break and one level of indentation, taken from the document. */
export interface Layout { eol: string; unit: string }

export function layoutOf(doc: XmlDoc): Layout {
  const root = rootOf(doc);
  const t = root?.children.find((c): c is XmlText => c.kind === "text" && /^\s*\n[ \t]*$/.test(c.raw));
  if (!t) return { eol: "\n", unit: "  " };
  return { eol: t.raw.includes("\r\n") ? "\r\n" : "\n", unit: t.raw.slice(t.raw.lastIndexOf("\n") + 1) };
}

/** A new element with text, or with child elements laid out one level deeper. */
export function makeElement(name: string, content: string | XmlElement[] | undefined): XmlElement {
  if (content === undefined || (Array.isArray(content) && content.length === 0)) return { kind: "element", name, open: `<${name}/>`, children: [] };
  if (typeof content === "string")
    return { kind: "element", name, open: `<${name}>`, close: `</${name}>`, children: [{ kind: "text", raw: escapeText(content) }] };
  return { kind: "element", name, open: `<${name}>`, close: `</${name}>`, children: [...content] };
}

/**
 * Lays out an element built with makeElement (and its new children) at the given depth: each child element on its
 * own line. Elements that came from a file keep their own spacing.
 */
export function indent(e: XmlElement, depth: number, layout: Layout): XmlElement {
  const kids = e.children.filter((c): c is XmlElement => c.kind === "element");
  if (kids.length === 0 || e.children.some((c) => c.kind !== "element")) return e;
  const pad = layout.unit.repeat(depth);
  const out: XmlNode[] = [];
  for (const k of kids) {
    out.push({ kind: "text", raw: layout.eol + pad + layout.unit });
    out.push(indent(k, depth + 1, layout));
  }
  out.push({ kind: "text", raw: layout.eol + pad });
  return { ...e, children: out };
}

/**
 * Puts a child element into a parent in schema order: after the last child that comes no later in order, before the
 * rest. Children whose names are not in the order are passed over. The new element is laid out at the parent's depth.
 */
export function insertChild(parent: XmlElement, node: XmlElement, order: readonly string[], depth: number, layout: Layout) {
  if (parent.close === undefined) {
    parent.open = parent.open.replace(/\s*\/>$/, ">");
    parent.close = `</${parent.name}>`;
  }
  const rank = (n: string) => order.indexOf(local(n));
  const r = rank(node.name);
  const kids = parent.children;
  let after = -1;
  for (let k = 0; k < kids.length; k++) {
    const c = kids[k]!;
    if (c.kind !== "element") continue;
    const cr = rank(c.name);
    if (cr < 0 || cr <= r) after = k;
    else break;
  }
  const pad = layout.unit.repeat(depth);
  const { inner, outer } = spacing(parent, pad, layout.unit, layout.eol);
  const laid = indent(node, depth + 1, layout);
  if (!kids.some((c) => c.kind === "element")) {
    // An empty parent: drop any spacing inside it and lay the child out on its own line.
    parent.children = [{ kind: "text", raw: inner }, laid, { kind: "text", raw: outer }];
    return laid;
  }
  if (after < 0) {
    const first = kids.findIndex((c) => c.kind === "element");
    kids.splice(first, 0, laid, { kind: "text", raw: inner });
  } else kids.splice(after + 1, 0, { kind: "text", raw: inner }, laid);
  return laid;
}

/** Takes a child element out with the spacing before it. */
export function removeChild(parent: XmlElement, node: XmlElement) {
  const k = parent.children.indexOf(node);
  if (k < 0) return;
  const before = parent.children[k - 1];
  const from = before?.kind === "text" && /^\s*$/.test(before.raw) ? k - 1 : k;
  parent.children.splice(from, k - from + 1);
}

/** Sets an element's text, keeping its tags. */
export function setText(e: XmlElement, v: string) {
  if (e.close === undefined) {
    e.open = e.open.replace(/\s*\/>$/, ">");
    e.close = `</${e.name}>`;
  }
  e.children = v === "" ? [] : [{ kind: "text", raw: escapeText(v) }];
}
