import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config.js";
import { ToolError, errorMessage } from "./errors.js";
import { parseInfo } from "./info.js";
import { ASSET_PATH, checkLua } from "./lua.js";
import { type Mod, type ModFile, resolveInMod, walkMod } from "./mods.js";
import type { FileStore } from "./store.js";
import { type VoxFile, checkVoxHeader, readVox } from "./vox.js";
import { type XmlDocument, type XmlElement, attrsOf, descendants, getAttr, parseXml, serialize, setAttr } from "./xml.js";

export type Resolution =
  | { status: "ok"; abs: string; encrypted: boolean }
  | { status: "missing" }
  /** The game is not installed, so built-in files cannot be checked. */
  | { status: "unchecked" }
  /** No MOD/, LEVEL/ or BUILT-IN/ prefix and not found where the game keeps such files. */
  | { status: "legacy" };

/**
 * Finds the file an asset path means. Lookups are remembered, because large mods
 * repeat the same few paths thousands of times; make a new one for each tool call.
 */
export class Resolver {
  private readonly found = new Map<string, Resolution | null>();
  private levels: string[] | undefined;

  constructor(private readonly config: Config, private readonly mod: Mod) {}

  asset(value: string, from: { file: string; element?: string }): Resolution {
    const { config, mod } = this;
    const parts = value.replace(/\\/g, "/").split("/").filter(Boolean);
    const prefixed = ["MOD", "LEVEL", "BUILT-IN"].includes(parts[0] ?? "");
    if (parts.includes("..")) return { status: prefixed ? "missing" : "legacy" };
    const rest = parts.slice(1);
    switch (parts[0]) {
      case "MOD":
        return this.first(path.join(mod.root, ...rest)) ?? { status: "missing" };
      case "LEVEL":
        return this.first(...this.levelDirs(from.file).map((d) => path.join(d, ...rest))) ?? { status: "missing" };
      case "BUILT-IN":
        if (!config.gameDir) return { status: "unchecked" };
        return this.first(path.join(config.gameDir, "data", "built-in", ...rest)) ?? { status: "missing" };
    }
    const local = this.first(path.join(mod.root, ...parts), path.join(mod.root, path.dirname(from.file), ...parts));
    if (local) return local;
    if (!config.gameDir) return { status: "unchecked" };
    const dir = from.element === "vox" ? ["built-in", "vox"] : ["script"];
    return this.first(path.join(config.gameDir, "data", ...dir, ...parts)) ?? { status: "legacy" };
  }

  include(value: string, file: string): Resolution {
    const { config, mod } = this;
    const parts = value.replace(/\\/g, "/").split("/").filter(Boolean);
    const inMod = parts[0] === "MOD" ? parts.slice(1) : parts;
    // Official mods do include through "..", which is fine as long as it stays in the mod.
    const inside = [path.join(mod.root, path.dirname(file), ...parts), path.join(mod.root, ...inMod)].filter((p) => p.startsWith(mod.root + path.sep));
    const local = this.first(...inside);
    if (local) return local;
    if (parts.includes("..")) return { status: "missing" };
    if (!config.gameDir) return { status: "unchecked" };
    return this.first(path.join(config.gameDir, "data", ...parts), path.join(config.gameDir, "data", "ui", ...parts)) ?? { status: "missing" };
  }

  /** The game ships some of its own files with an extra .tde extension. */
  private first(...candidates: string[]): Resolution | null {
    for (const abs of candidates) {
      let hit = this.found.get(abs);
      if (hit === undefined) {
        if (fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) hit = { status: "ok", abs, encrypted: false };
        else hit = fs.existsSync(abs + ".tde") ? { status: "ok", abs: abs + ".tde", encrypted: true } : null;
        this.found.set(abs, hit);
      }
      if (hit) return hit;
    }
    return null;
  }

  /** Folders LEVEL/ can mean: the one named after the scene, or, from a prefab or script, that of any level in the mod. */
  private levelDirs(file: string): string[] {
    const { root } = this.mod;
    this.levels ??= fs.readdirSync(root).filter((n) => n.endsWith(".xml") && fs.existsSync(path.join(root, n.slice(0, -4)))).map((n) => path.join(root, n.slice(0, -4)));
    return file.endsWith(".xml") ? [path.join(root, file.slice(0, -4)), ...this.levels] : this.levels;
  }
}

export function resolveAsset(config: Config, mod: Mod, value: string, from: { file: string; element?: string }): Resolution {
  return new Resolver(config, mod).asset(value, from);
}

export interface Reference {
  /** File containing the reference, relative to the mod. */
  file: string;
  line: number;
  /** The path exactly as written. */
  value: string;
  /** Element and attribute, for scene files. */
  element?: string;
  attribute?: string;
  object?: string;
}

const FILE_ELEMENTS = ["vox", "script", "voxscript", "instance", "animator"];

/** Asset paths held by one element's attributes. */
export function elementReferences(el: XmlElement): { attribute: string; value: string }[] {
  return Object.entries(attrsOf(el)).flatMap(([attribute, value]) => {
    if (!value || ["name", "tags", "desc", "text"].includes(attribute)) return [];
    if (ASSET_PATH.test(value) || (attribute === "file" && FILE_ELEMENTS.includes(el.tag))) return [{ attribute, value }];
    return [];
  });
}

export function sceneReferences(doc: XmlDocument, file: string): Reference[] {
  return [doc.root, ...descendants(doc.root)].flatMap((el) =>
    elementReferences(el).map(({ attribute, value }) => ({
      file,
      line: el.line,
      value,
      element: el.tag,
      attribute,
      ...((attribute === "file" || attribute === "brush") && getAttr(el, "object") ? { object: getAttr(el, "object")! } : {}),
    })),
  );
}

export interface SpawnEntry {
  line: number;
  path: string | null;
}

/** spawn.txt lines look like `prefab/car.xml : Cars/My car`. */
export function parseSpawn(text: string): SpawnEntry[] {
  return text.replace(/^\ufeff/, "").split(/\r?\n/).flatMap((l, i) => {
    if (!l.trim() || l.trim().startsWith("#")) return [];
    const at = l.indexOf(":");
    return [{ line: i + 1, path: at > 0 ? l.slice(0, at).trim() : null }];
  });
}

function readText(mod: Mod, rel: string): string {
  return fs.readFileSync(path.join(mod.root, rel), "utf8");
}

/** Every asset path in the mod's scenes, scripts, spawn list and info.txt. Files that do not parse are skipped. */
export function collectReferences(mod: Mod): Reference[] {
  return walkMod(mod).flatMap(({ rel }): Reference[] => {
    if (rel.endsWith(".xml")) {
      try {
        return sceneReferences(parseXml(readText(mod, rel)), rel);
      } catch {
        return [];
      }
    }
    if (rel.endsWith(".lua")) return checkLua(readText(mod, rel)).assets.map((a) => ({ file: rel, line: a.line, value: a.path }));
    if (rel === "spawn.txt") return parseSpawn(readText(mod, rel)).flatMap((e) => (e.path ? [{ file: rel, line: e.line, value: e.path.startsWith("MOD/") ? e.path : `MOD/${e.path}` }] : []));
    if (rel === "info.txt") {
      const preview = parseInfo(readText(mod, rel)).values.preview;
      return preview ? [{ file: rel, line: 0, value: `MOD/${preview}` }] : [];
    }
    return [];
  });
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function findAssetUsage(config: Config, mod: Mod, asset: string): Reference[] {
  const resolver = new Resolver(config, mod);
  const target = resolver.asset(asset, { file: "main.xml" });
  return collectReferences(mod).filter((r) => {
    if (same(r.value, asset)) return true;
    if (target.status !== "ok") return false;
    const found = resolver.asset(r.value, r);
    return found.status === "ok" && same(found.abs, target.abs);
  });
}

export function listVoxAssets(config: Config, mod: Mod): { path: string; bytes: number; uses: number }[] {
  const uses = new Map<string, number>();
  const resolver = new Resolver(config, mod);
  for (const r of collectReferences(mod)) {
    const found = resolver.asset(r.value, r);
    if (found.status === "ok") uses.set(found.abs.toLowerCase(), (uses.get(found.abs.toLowerCase()) ?? 0) + 1);
  }
  return walkMod(mod)
    .filter((f) => f.rel.toLowerCase().endsWith(".vox"))
    .map((f) => ({ path: `MOD/${f.rel}`, bytes: f.size, uses: uses.get(path.join(mod.root, f.rel).toLowerCase()) ?? 0 }));
}

/** Reads .vox files once per call that needs many of them. */
export class VoxCache {
  private readonly files = new Map<string, VoxFile | string>();
  /** The file's contents, or a message saying why it could not be read. */
  get(abs: string): VoxFile | string {
    let v = this.files.get(abs);
    if (v === undefined) {
      try {
        v = readVox(fs.readFileSync(abs));
      } catch (e) {
        v = errorMessage(e);
      }
      this.files.set(abs, v);
    }
    return v;
  }
}

/** What is wrong with a .vox file, judged from its first bytes, or null. */
export function checkVoxFile(abs: string): string | null {
  const fd = fs.openSync(abs, "r");
  try {
    const head = Buffer.alloc(20);
    const n = fs.readSync(fd, head, 0, 20, 0);
    return checkVoxHeader(head.subarray(0, n), fs.fstatSync(fd).size);
  } finally {
    fs.closeSync(fd);
  }
}

export interface ReplaceResult {
  total: number;
  files: { file: string; replacements: number }[];
  written: boolean;
}

/**
 * Point every reference to `from` at `to`. When both end in "/", every path in
 * that folder is moved. All files are prepared before the first one is written.
 */
export function replaceAssetReference(config: Config, store: FileStore, mod: Mod, from: string, to: string, o: { dry_run?: boolean; allow_missing?: boolean }): ReplaceResult {
  const folder = from.endsWith("/");
  if (folder !== to.endsWith("/")) throw new ToolError('Give two files, or two folders that both end in "/".');
  if (!/^(MOD|LEVEL|BUILT-IN)\/./.test(to)) throw new ToolError(`"${to}" must start with MOD/, LEVEL/ or BUILT-IN/.`);
  if (/["'<>\\\r\n]/.test(from + to)) throw new ToolError("Asset paths cannot contain quotes, backslashes or angle brackets.");
  if (from === to) throw new ToolError("Both paths are the same.");
  const swap = (v: string): string | null => (folder ? (v.startsWith(from) ? to + v.slice(from.length) : null) : v === from ? to : null);
  const missing = new Set<string>();
  const resolver = new Resolver(config, mod);
  const edits: { file: ModFile; text: string; replacements: number }[] = [];

  for (const { rel } of walkMod(mod)) {
    if (!rel.endsWith(".xml") && !rel.endsWith(".lua") && rel !== "spawn.txt") continue;
    const file = resolveInMod(mod, rel);
    let text = readText(mod, rel);
    let replacements = 0;
    const check = (next: string, element?: string) => {
      replacements++;
      if (["missing", "legacy"].includes(resolver.asset(next, { file: rel, element }).status)) missing.add(next);
      return next;
    };
    if (rel.endsWith(".xml")) {
      let doc: XmlDocument;
      try {
        doc = parseXml(text);
      } catch {
        continue;
      }
      for (const el of [doc.root, ...descendants(doc.root)])
        for (const { attribute, value } of elementReferences(el)) {
          const next = swap(value);
          if (next !== null) setAttr(el, attribute, check(next, el.tag));
        }
      if (replacements) text = serialize(doc);
    } else if (rel === "spawn.txt") {
      text = text.replace(/^([ \t]*)([^#:\r\n][^:\r\n]*?)([ \t]*:)/gm, (all, a: string, p: string, b: string) => {
        const next = swap(p.startsWith("MOD/") ? p : `MOD/${p}`);
        if (next === null) return all;
        check(next);
        return a + (p.startsWith("MOD/") ? next : next.replace(/^MOD\//, "")) + b;
      });
    } else {
      text = text.replace(/(["'])((?:MOD|LEVEL|BUILT-IN)\/[^"'\r\n]*)\1/g, (all, q: string, p: string) => {
        const next = swap(p);
        return next === null ? all : q + (folder && !ASSET_PATH.test(next) ? (replacements++, next) : check(next)) + q;
      });
    }
    if (replacements) edits.push({ file, text, replacements });
  }

  const total = edits.reduce((n, e) => n + e.replacements, 0);
  if (!total) throw new ToolError(`No reference to "${from}" was found in "${mod.id}".`);
  if (missing.size && !o.allow_missing) throw new ToolError(`Nothing was changed, because these files do not exist:\n${[...missing].slice(0, 20).join("\n")}\nSet allow_missing to repoint anyway.`);
  if (!o.dry_run) {
    for (const e of edits) store.readForEdit(e.file, false);
    for (const e of edits) store.write(e.file, e.text);
  }
  return { total, files: edits.map((e) => ({ file: e.file.rel, replacements: e.replacements })), written: !o.dry_run };
}
