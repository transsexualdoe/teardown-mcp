import { ENTITIES, checkValue } from "./entities.js";
import { ToolError } from "./errors.js";
import { type XmlDocument, XmlElement, attrsOf, descendants, getAttr, insertChild, parseFragment, pathOf, removeElement, resolvePath, serializeNode, setAttr } from "./xml.js";

export type Vec3 = [number, number, number];

/** Exactly one way of pointing at an entity. */
export interface Selector {
  path?: string;
  id?: string;
  name?: string;
  tag?: string;
}

export interface EntitySummary {
  path: string;
  type: string;
  name?: string;
  tags?: string;
  id?: string;
  pos?: string;
  rot?: string;
  file?: string;
  children?: number;
}

const ROOTS = ["scene", "prefab"];

export function summarize(el: XmlElement): EntitySummary {
  const s: EntitySummary = { path: pathOf(el), type: el.tag };
  for (const k of ["name", "tags", "pos", "rot", "file"] as const) {
    const v = getAttr(el, k);
    if (v) s[k] = v;
  }
  const id = getAttr(el, "id_");
  if (id) s.id = id;
  const n = el.elements.length;
  if (n) s.children = n;
  return s;
}

/** Teardown tags are space separated, each `key` or `key=value`. */
function hasTag(el: XmlElement, tag: string): boolean {
  return (getAttr(el, "tags") ?? "").split(/\s+/).some((t) => t === tag || t.split("=")[0] === tag);
}

export function select(doc: XmlDocument, sel: Selector): XmlElement[] {
  const given = (["path", "id", "name", "tag"] as const).filter((k) => sel[k]);
  if (given.length !== 1) throw new ToolError("Point at an entity with exactly one of: path, id, name, tag.");
  if (sel.path) return [resolvePath(doc, sel.path)];
  return [...descendants(doc.root)].filter((el) =>
    sel.id ? getAttr(el, "id_") === sel.id : sel.name ? getAttr(el, "name") === sel.name : hasTag(el, sel.tag!),
  );
}

export function selectOne(doc: XmlDocument, sel: Selector): XmlElement {
  const found = select(doc, sel);
  if (found.length === 1) return found[0]!;
  const what = JSON.stringify(sel);
  if (!found.length) throw new ToolError(`No entity matches ${what}. Use find_entities to look for it.`);
  const list = found.slice(0, 10).map((e) => `  ${pathOf(e)}`);
  throw new ToolError(`${found.length} entities match ${what}. Choose one by path:\n${list.join("\n")}${found.length > 10 ? "\n  ..." : ""}`);
}

export interface FindOptions {
  type?: string;
  name_contains?: string;
  tag?: string;
  attribute?: string;
  value_contains?: string;
  under?: Selector;
  limit?: number;
  offset?: number;
}

export function findEntities(doc: XmlDocument, o: FindOptions): { total: number; entities: EntitySummary[] } {
  const start = o.under ? selectOne(doc, o.under) : doc.root;
  const name = o.name_contains?.toLowerCase();
  const value = o.value_contains?.toLowerCase();
  const hits = [...descendants(start)].filter(
    (el) =>
      (!o.type || el.tag === o.type) &&
      (!name || !!getAttr(el, "name")?.toLowerCase().includes(name)) &&
      (!o.tag || hasTag(el, o.tag)) &&
      (!(o.attribute || value) || el.attrs.some((a) => (!o.attribute || a.name === o.attribute) && (!value || getAttr(el, a.name)!.toLowerCase().includes(value)))),
  );
  const offset = o.offset ?? 0;
  return { total: hits.length, entities: hits.slice(offset, offset + (o.limit ?? 50)).map(summarize) };
}

export function sceneTree(doc: XmlDocument, o: { under?: Selector; depth?: number; max_lines?: number }): { text: string; shown: number; total: number } {
  const start = o.under ? selectOne(doc, o.under) : doc.root;
  const maxDepth = o.depth ?? 3;
  const maxLines = o.max_lines ?? 300;
  const lines: string[] = [];
  let total = 0;
  const visit = (el: XmlElement, label: string, depth: number) => {
    total++;
    if (depth <= maxDepth && lines.length < maxLines) {
      const attrs = ["name", "tags", "pos", "file"].flatMap((k) => (getAttr(el, k) ? [`${k}="${getAttr(el, k)}"`] : []));
      const hidden = depth === maxDepth && el.elements.length ? ` (+${el.elements.length} children)` : "";
      lines.push("  ".repeat(depth) + [label, ...attrs].join(" ") + hidden);
    }
    const seen = new Map<string, number>();
    for (const c of el.elements) {
      const n = (seen.get(c.tag) ?? 0) + 1;
      seen.set(c.tag, n);
      visit(c, `${c.tag}[${n}]`, depth + 1);
    }
  };
  visit(start, pathOf(start), 0);
  return { text: lines.join("\n"), shown: lines.length, total };
}

export interface EntityCheck {
  errors: { message: string; line: number }[];
  warnings: { message: string; line: number; code: "unknown_element" | "unknown_attribute" }[];
}

/** Check an element and everything below it against the known entity types. */
export function checkEntity(root: XmlElement): EntityCheck {
  const out: EntityCheck = { errors: [], warnings: [] };
  for (const el of [root, ...descendants(root)]) {
    const spec = ENTITIES[el.tag];
    if (!spec) {
      out.warnings.push({ code: "unknown_element", line: el.line, message: `<${el.tag}> is not an element used in any official mod.` });
      continue;
    }
    for (const [name, value] of Object.entries(attrsOf(el))) {
      const type = spec.attrs[name];
      const problem = type && checkValue(type, value);
      if (problem) out.errors.push({ line: el.line, message: `<${el.tag}> ${name}="${value}" ${problem}.` });
      else if (!type && !spec.open?.test(name)) out.warnings.push({ code: "unknown_attribute", line: el.line, message: `<${el.tag}> has "${name}", which no official mod uses there. Check the spelling.` });
    }
  }
  return out;
}

/** For content a client is about to add: unknown elements and missing essentials are errors too. */
function checkNew(root: XmlElement): string[] {
  const { errors, warnings } = checkEntity(root);
  const problems = [...errors, ...warnings.filter((w) => w.code === "unknown_element")].map((e) => e.message);
  for (const el of [root, ...descendants(root)]) {
    if (ROOTS.includes(el.tag)) problems.push(`<${el.tag}> can only be the root of a file.`);
    for (const r of ENTITIES[el.tag]?.required ?? []) if (!getAttr(el, r)) problems.push(`<${el.tag}> needs "${r}".`);
  }
  if (problems.length) throw new ToolError(`Nothing was changed.\n${problems.join("\n")}\nSee the resource teardown://reference/entities for valid types and attributes.`);
  return warnings.map((w) => w.message);
}

export interface AddOptions {
  type?: string;
  attributes?: Record<string, string>;
  xml?: string;
  parent?: Selector;
  index?: number;
}

export function addEntity(doc: XmlDocument, o: AddOptions): { path: string; warnings: string[] } {
  if (!!o.type === !!o.xml) throw new ToolError("Give either type (with attributes) or xml, not both.");
  if (o.xml && o.attributes) throw new ToolError("attributes only goes with type. Put them in the xml instead.");
  let el: XmlElement;
  if (o.xml) el = parseFragment(o.xml);
  else {
    if (!/^[A-Za-z_][\w\-]*$/.test(o.type!)) throw new ToolError(`"${o.type}" is not a valid entity type.`);
    el = new XmlElement(o.type!);
    el.selfClosing = true;
    for (const [k, v] of Object.entries(o.attributes ?? {})) setAttr(el, k, v);
  }
  const warnings = checkNew(el);
  const parent = o.parent ? selectOne(doc, o.parent) : doc.root;
  place(doc, el, parent, o.index);
  return { path: pathOf(el), warnings };
}

function place(doc: XmlDocument, el: XmlElement, parent: XmlElement, index?: number): void {
  if (index !== undefined && index > parent.elements.length) throw new ToolError(`index ${index} is past the end: ${pathOf(parent)} has ${parent.elements.length} children.`);
  // The editor keeps <layers> last in a scene, so new entities go in front of it.
  const layers = parent === doc.root ? parent.elements.findIndex((e) => e.tag === "layers") : -1;
  insertChild(parent, el, index ?? (layers >= 0 ? layers : undefined));
}

export function updateEntity(_doc: XmlDocument, el: XmlElement, o: { set?: Record<string, string>; unset?: string[] }): { warnings: string[] } {
  const set = Object.entries(o.set ?? {});
  if (!set.length && !o.unset?.length) throw new ToolError("Nothing to do: give set, unset or both.");
  const spec = ENTITIES[el.tag];
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const [k, v] of set) {
    const type = spec?.attrs[k];
    const problem = type && checkValue(type, v);
    if (problem) errors.push(`<${el.tag}> ${k}="${v}" ${problem}.`);
    else if (spec && !type && !spec.open?.test(k)) warnings.push(`No official mod sets "${k}" on <${el.tag}>. Check the spelling.`);
  }
  for (const k of o.unset ?? []) {
    if (o.set && k in o.set) errors.push(`"${k}" is in both set and unset.`);
    if (spec?.required?.includes(k)) errors.push(`<${el.tag}> needs "${k}", so it cannot be removed.`);
    if (getAttr(el, k) === undefined) warnings.push(`"${k}" was not set.`);
  }
  if (errors.length) throw new ToolError(`Nothing was changed.\n${errors.join("\n")}`);
  for (const [k, v] of set) setAttr(el, k, v);
  for (const k of o.unset ?? []) setAttr(el, k, null);
  return { warnings };
}

function vec(el: XmlElement, name: "pos" | "rot"): Vec3 {
  const v = getAttr(el, name)?.trim();
  if (!v) return [0, 0, 0];
  const n = v.split(/\s+/).map(Number);
  if (n.length !== 3 || !n.every(Number.isFinite)) throw new ToolError(`${pathOf(el)} has an unreadable ${name} ("${v}"). Set ${name} to an absolute value instead.`);
  return n as Vec3;
}

function format(v: number[]): string {
  return v.map((n) => String(Number(n.toFixed(4)) || 0)).join(" ");
}

const plus = (a: Vec3, b: Vec3) => a.map((n, i) => n + b[i]!) as Vec3;

export interface Transform {
  pos?: Vec3;
  rot?: Vec3;
  move_by?: Vec3;
  rotate_by?: Vec3;
}

/** Positions and rotations are relative to the parent entity, as in the file. */
export function transformEntity(el: XmlElement, t: Transform): { pos: string; rot: string } {
  if (!t.pos && !t.rot && !t.move_by && !t.rotate_by) throw new ToolError("Give at least one of pos, rot, move_by, rotate_by.");
  if ((t.pos && t.move_by) || (t.rot && t.rotate_by)) throw new ToolError("Use pos or move_by, and rot or rotate_by, not both.");
  const spec = ENTITIES[el.tag];
  if (spec && !spec.attrs.rot) throw new ToolError(`<${el.tag}> has no 3D position. ${spec.attrs.pos ? "Use update_entity to set its 2D pos." : ""}`.trim());
  const pos = t.pos ?? (t.move_by && plus(vec(el, "pos"), t.move_by));
  const rot = t.rot ?? (t.rotate_by && plus(vec(el, "rot"), t.rotate_by).map((n) => (Math.abs(n) >= 360 ? n % 360 : n)));
  if (pos) setAttr(el, "pos", format(pos));
  if (rot) setAttr(el, "rot", format(rot));
  return { pos: getAttr(el, "pos") ?? "0 0 0", rot: getAttr(el, "rot") ?? "0 0 0" };
}

export function moveEntity(doc: XmlDocument, el: XmlElement, parentSel: Selector, index?: number): { path: string } {
  const parent = selectOne(doc, parentSel);
  if (!el.parent) throw new ToolError("The root element cannot be moved.");
  for (let p: XmlElement | null = parent; p; p = p.parent) if (p === el) throw new ToolError("An entity cannot be moved into itself or its own children.");
  removeElement(el);
  place(doc, el, parent, index);
  return { path: pathOf(el) };
}

export function duplicateEntity(_doc: XmlDocument, el: XmlElement, o: { count?: number; offset?: Vec3 }): { paths: string[] } {
  const parent = el.parent;
  if (!parent) throw new ToolError("The root element cannot be duplicated.");
  const at = parent.elements.indexOf(el);
  const copies: XmlElement[] = [];
  for (let i = 1; i <= (o.count ?? 1); i++) {
    const copy = parseFragment(serializeNode(el));
    for (const e of [copy, ...descendants(copy)]) setAttr(e, "id_", null);
    if (o.offset) transformEntity(copy, { move_by: o.offset.map((n) => n * i) as Vec3 });
    insertChild(parent, copy, at + i < parent.elements.length ? at + i : undefined);
    copies.push(copy);
  }
  return { paths: copies.map(pathOf) };
}
