import { ToolError } from "./errors.js";

/**
 * A lossless XML tree. Every byte of the source is kept in some node, so
 * serializing an unedited document gives back the same text, and an edit
 * changes only what it touches. Teardown scenes are hand-edited and kept in
 * version control, so reformatting them would be a real cost.
 */
export class XmlError extends ToolError {
  constructor(message: string, readonly line: number, readonly column: number) {
    super(`Line ${line}, column ${column}: ${message}`);
  }
}

interface Attr {
  pre: string;
  name: string;
  eq: string;
  quote: string;
  raw: string;
}

export class XmlElement {
  parent: XmlElement | null = null;
  attrs: Attr[] = [];
  children: XmlNode[] = [];
  /** Whitespace before the closing `>` or `/>`. */
  tail = "";
  selfClosing = false;
  close = "";
  line = 0;
  constructor(readonly tag: string) {}

  get elements(): XmlElement[] {
    return this.children.filter((c): c is XmlElement => c instanceof XmlElement);
  }
}

/** Text, a comment, CDATA, a processing instruction or a doctype. */
export interface RawNode {
  type: "text" | "other";
  text: string;
}
export type XmlNode = XmlElement | RawNode;

export interface XmlDocument {
  before: string;
  root: XmlElement;
  after: string;
}

const NAME = /[A-Za-z_:][\w:.\-]*/y;
const SPACE = /[ \t\r\n]*/y;
const MAX_DEPTH = 500;
const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function parseXml(src: string): XmlDocument {
  let pos = 0;
  const fail = (msg: string, at = pos): never => {
    const upto = src.slice(0, at);
    const line = upto.split("\n").length;
    throw new XmlError(msg, line, at - upto.lastIndexOf("\n"));
  };
  const match = (re: RegExp): string => {
    re.lastIndex = pos;
    const s = re.exec(src)?.[0] ?? "";
    pos += s.length;
    return s;
  };
  const until = (end: string, what: string): string => {
    const start = pos;
    const i = src.indexOf(end, pos);
    if (i < 0) fail(`${what} is never closed.`);
    pos = i + end.length;
    return src.slice(start, pos);
  };

  let lines = 1;
  let counted = 0;
  const lineAt = (at: number): number => {
    for (let i = src.indexOf("\n", counted); i >= 0 && i < at; i = src.indexOf("\n", i + 1)) lines++;
    counted = at;
    return lines;
  };

  let root: XmlElement | null = null;
  let current: XmlElement | null = null;
  let depth = 0;
  let before = "";
  let after = "";
  const add = (node: RawNode) => {
    if (current) current.children.push(node);
    else if (root) after += node.text;
    else before += node.text;
  };

  if (src.startsWith("\ufeff")) {
    before = "\ufeff";
    pos = 1;
  }
  while (pos < src.length) {
    const start = pos;
    if (src[pos] !== "<") {
      const next = src.indexOf("<", pos);
      pos = next < 0 ? src.length : next;
      const text = src.slice(start, pos);
      if (!current && text.trim()) fail("Text outside the root element.", start + text.search(/\S/));
      add({ type: "text", text });
    } else if (src.startsWith("<!--", pos)) add({ type: "other", text: until("-->", "Comment") });
    else if (src.startsWith("<![CDATA[", pos)) {
      if (!current) fail("CDATA outside the root element.");
      add({ type: "other", text: until("]]>", "CDATA section") });
    } else if (src.startsWith("<?", pos)) add({ type: "other", text: until("?>", "Processing instruction") });
    else if (src.startsWith("<!", pos)) add({ type: "other", text: until(">", "Declaration") });
    else if (src.startsWith("</", pos)) {
      pos += 2;
      const tag = match(NAME);
      match(SPACE);
      if (src[pos] !== ">") fail(`Closing tag </${tag}> is malformed.`, start);
      pos++;
      if (!current) fail(`</${tag}> closes nothing.`, start);
      const el: XmlElement = current!;
      if (el.tag !== tag) fail(`</${tag}> does not match <${el.tag}> opened on line ${el.line}.`, start);
      el.close = src.slice(start, pos);
      current = el.parent;
      depth--;
    } else {
      pos++;
      const tag = match(NAME);
      if (!tag) fail('A "<" here does not start a tag. Write &lt; for a literal one.', start);
      if (!current && root) fail("More than one root element.", start);
      const el = new XmlElement(tag);
      el.line = lineAt(start);
      for (;;) {
        const pre = match(SPACE);
        const c = src[pos];
        if (c === undefined) fail(`<${tag}> is never closed.`, start);
        if (c === ">" || src.startsWith("/>", pos)) {
          el.tail = pre;
          el.selfClosing = c === "/";
          pos += el.selfClosing ? 2 : 1;
          break;
        }
        const at = pos;
        const name = match(NAME);
        if (!name) fail(`Unexpected "${c}" in <${tag}>.`);
        if (!pre) fail(`Missing space before "${name}" in <${tag}>.`, at);
        if (el.attrs.some((a) => a.name === name)) fail(`"${name}" is set twice in <${tag}>.`, at);
        const eqStart = pos;
        match(SPACE);
        if (src[pos] !== "=") fail(`"${name}" in <${tag}> has no value.`, at);
        pos++;
        match(SPACE);
        const eq = src.slice(eqStart, pos);
        const quote = src[pos] ?? "";
        if (quote !== '"' && quote !== "'") fail(`The value of "${name}" in <${tag}> must be in quotes.`);
        pos++;
        const end = src.indexOf(quote, pos);
        if (end < 0) fail(`The value of "${name}" in <${tag}> is missing its closing quote.`, at);
        const raw = src.slice(pos, end);
        if (raw.includes("<")) fail(`"<" is not allowed in the value of "${name}". A quote may be missing, or write &lt;.`, pos + raw.indexOf("<"));
        pos = end + 1;
        el.attrs.push({ pre, name, eq, quote, raw });
      }
      el.parent = current;
      if (current) (current as XmlElement).children.push(el);
      else root = el;
      if (!el.selfClosing) {
        current = el;
        if (++depth > MAX_DEPTH) fail(`Elements are nested more than ${MAX_DEPTH} levels deep.`, start);
      }
    }
  }
  const open = current as XmlElement | null;
  if (open) fail(`<${open.tag}> opened on line ${open.line} is never closed.`);
  if (!root) return fail("The file is empty: it has no root element.");
  return { before, root, after };
}

export function parseFragment(src: string): XmlElement {
  const el = parseXml(src.trim());
  return el.root;
}

export function serializeNode(node: XmlNode): string {
  if (!(node instanceof XmlElement)) return node.text;
  const attrs = node.attrs.map((a) => a.pre + a.name + a.eq + a.quote + a.raw + a.quote).join("");
  if (node.selfClosing) return `<${node.tag}${attrs}${node.tail}/>`;
  return `<${node.tag}${attrs}${node.tail}>${node.children.map(serializeNode).join("")}${node.close}`;
}

export function serialize(doc: XmlDocument): string {
  return doc.before + serializeNode(doc.root) + doc.after;
}

export function decode(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w+));/gi, (all, hex?: string, dec?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

function encode(value: string, quote: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(quote === '"' ? /"/g : /'/g, quote === '"' ? "&quot;" : "&apos;");
}

export function getAttr(el: XmlElement, name: string): string | undefined {
  const a = el.attrs.find((x) => x.name === name);
  return a && decode(a.raw);
}

export function attrsOf(el: XmlElement): Record<string, string> {
  return Object.fromEntries(el.attrs.map((a) => [a.name, decode(a.raw)]));
}

/** Set an attribute, or remove it with null. */
export function setAttr(el: XmlElement, name: string, value: string | null): void {
  if (value === null) {
    el.attrs = el.attrs.filter((a) => a.name !== name);
    return;
  }
  if (!/^[A-Za-z_:][\w:.\-]*$/.test(name)) throw new ToolError(`"${name}" is not a valid attribute name.`);
  // Control characters are not legal XML and Teardown attributes are single-line.
  if (/[\x00-\x1f\ufffe\uffff]/.test(value)) throw new ToolError(`The value of "${name}" must be a single line of plain text.`);
  const a = el.attrs.find((x) => x.name === name);
  if (a) a.raw = encode(value, a.quote);
  else el.attrs.push({ pre: " ", name, eq: "=", quote: '"', raw: encode(value, '"') });
}

export function* descendants(el: XmlElement): Generator<XmlElement> {
  for (const c of el.children)
    if (c instanceof XmlElement) {
      yield c;
      yield* descendants(c);
    }
}

export function pathOf(el: XmlElement): string {
  if (!el.parent) return el.tag;
  const same = el.parent.elements.filter((e) => e.tag === el.tag);
  return `${pathOf(el.parent)}/${el.tag}[${same.indexOf(el) + 1}]`;
}

export function resolvePath(doc: XmlDocument, path: string): XmlElement {
  const [first, ...rest] = path.split("/").filter(Boolean);
  if (first?.replace(/\[1\]$/, "") !== doc.root.tag) throw new ToolError(`Path "${path}" must start with "${doc.root.tag}", the root element of this file.`);
  let el = doc.root;
  for (const part of rest) {
    const m = /^([\w:.\-]+)(?:\[(\d+)\])?$/.exec(part);
    if (!m) throw new ToolError(`"${part}" in path "${path}" should look like "group[2]".`);
    const same = el.elements.filter((e) => e.tag === m[1]);
    if (!m[2] && same.length > 1) throw new ToolError(`"${part}" in path "${path}" matches ${same.length} elements. Add a number, such as ${part}[1].`);
    const next = same[Number(m[2] ?? 1) - 1];
    if (!next) throw new ToolError(`Nothing at "${path}": ${pathOf(el)} has ${same.length} <${m[1]}> children.`);
    el = next;
  }
  return el;
}

const isBlank = (n: XmlNode | undefined): n is RawNode => !!n && !(n instanceof XmlElement) && n.type === "text" && !n.text.trim();

function rootOf(el: XmlElement): XmlElement {
  let r = el;
  while (r.parent) r = r.parent;
  return r;
}

function indentOf(el: XmlElement): string {
  const sibs = el.parent?.children ?? [];
  const prev = sibs[sibs.indexOf(el) - 1];
  if (isBlank(prev) && prev.text.includes("\n")) return prev.text.slice(prev.text.lastIndexOf("\n") + 1);
  return el.parent ? indentOf(el.parent) + "\t" : "";
}

function newline(el: XmlElement): string {
  const first = rootOf(el).children.find((c) => isBlank(c) && c.text.includes("\n")) as RawNode | undefined;
  return first?.text.includes("\r\n") ? "\r\n" : "\n";
}

/** Lay out an inserted subtree one tab per level. Leaves elements that contain real text alone. */
function layout(el: XmlElement, indent: string, eol: string): void {
  if (el.children.some((c) => !(c instanceof XmlElement) && c.type === "text" && c.text.trim())) return;
  const kids = el.children.filter((c) => !isBlank(c));
  if (!kids.length) {
    el.children = [];
    return;
  }
  el.children = kids.flatMap((k): XmlNode[] => [{ type: "text", text: `${eol}${indent}\t` }, k]);
  el.children.push({ type: "text", text: eol + indent });
  for (const k of kids) if (k instanceof XmlElement) layout(k, indent + "\t", eol);
}

/** Insert a detached element as the index-th child element, or last. */
export function insertChild(parent: XmlElement, el: XmlElement, index?: number): void {
  const eol = newline(parent);
  const parentIndent = indentOf(parent);
  const before = index === undefined ? undefined : parent.elements[index];
  const sample = parent.elements[0];
  const indent = sample ? indentOf(sample) : parentIndent + "\t";
  el.parent = parent;
  layout(el, indent, eol);
  if (parent.children.every(isBlank)) {
    if (parent.selfClosing) {
      parent.selfClosing = false;
      parent.tail = "";
      parent.close = `</${parent.tag}>`;
    }
    parent.children = [{ type: "text", text: eol + indent }, el, { type: "text", text: eol + parentIndent }];
  } else if (before) {
    parent.children.splice(parent.children.indexOf(before), 0, el, { type: "text", text: eol + indent });
  } else {
    const last = parent.children.findLastIndex((c) => !isBlank(c));
    parent.children.splice(last + 1, 0, { type: "text", text: eol + indent }, el);
    if (!isBlank(parent.children.at(-1))) parent.children.push({ type: "text", text: eol + parentIndent });
  }
}

/** Detach an element together with the whitespace in front of it. */
export function removeElement(el: XmlElement): void {
  const parent = el.parent;
  if (!parent) throw new ToolError("The root element cannot be removed.");
  const i = parent.children.indexOf(el);
  const from = isBlank(parent.children[i - 1]) ? i - 1 : i;
  parent.children.splice(from, i - from + 1);
  el.parent = null;
  if (parent.children.every(isBlank)) {
    parent.children = [];
    parent.selfClosing = true;
    parent.close = "";
  }
}
