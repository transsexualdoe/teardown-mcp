import { isUtf8 } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import { Resolver, VoxCache, checkVoxFile, parseSpawn, sceneReferences, type Reference } from "./assets.js";
import type { Config } from "./config.js";
import { errorMessage } from "./errors.js";
import { parseInfo } from "./info.js";
import { checkLua } from "./lua.js";
import { type Mod, walkMod } from "./mods.js";
import { checkEntity } from "./scene.js";
import { type XmlDocument, XmlError, parseXml } from "./xml.js";

export type Severity = "error" | "warning" | "info";
export interface Issue {
  severity: Severity;
  code: string;
  file: string;
  line?: number;
  message: string;
}
export interface Report {
  /** False when there is at least one error. */
  ok: boolean;
  type: "content" | "global";
  checked: { scenes: number; scripts: number; vox: number };
  counts: Record<Severity, number>;
  issues: Issue[];
}

const TAGS = ["map", "gameplay", "asset", "vehicle", "tool", "spawn"];
const SCENE_ROOTS = ["scene", "prefab", "group"];
const RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

export function modType(mod: Mod): "content" | "global" {
  return fs.existsSync(path.join(mod.root, "main.xml")) ? "content" : "global";
}

/** `only` limits the report to asset paths. */
export function validateMod(config: Config, mod: Mod, only?: "assets"): Report {
  const files = walkMod(mod);
  const has = (rel: string) => files.some((f) => f.rel.toLowerCase() === rel);
  const issues: Issue[] = [];
  const add = (severity: Severity, code: string, file: string, message: string, line?: number) => issues.push({ severity, code, file, ...(line ? { line } : {}), message });
  const read = (rel: string): string => {
    const bytes = fs.readFileSync(path.join(mod.root, rel));
    if (!isUtf8(bytes)) add("warning", "not_utf8", rel, "The file is not valid UTF-8 text. It cannot be edited here until it is saved again as UTF-8.");
    return bytes.toString("utf8");
  };
  const resolver = new Resolver(config, mod);
  const vox = new VoxCache();
  let unchecked = 0;
  /** File -> files it uses, as lower-case absolute paths. */
  const uses = new Map<string, Set<string>>();
  const key = (rel: string) => path.join(mod.root, rel).toLowerCase();
  const link = (rel: string, abs: string) => {
    const set = uses.get(key(rel)) ?? new Set();
    uses.set(key(rel), set.add(abs.toLowerCase()));
  };
  const entries = ["main.xml", "main.lua", "options.lua", "spawn.txt"].map(key);
  if (has("gamemodes.txt")) for (const m of read("gamemodes.txt").matchAll(/^[ \t]*path[ \t]*=[ \t]*(.+?)[ \t]*\r?$/gm)) entries.push(key(m[1]!));

  const checkReference = (r: Reference) => {
    const found = resolver.asset(r.value, r);
    if (found.status === "ok") link(r.file, found.abs);
    if (found.status === "unchecked") unchecked++;
    else if (found.status === "legacy") add("warning", "legacy_path", r.file, `"${r.value}" has no MOD/, LEVEL/ or BUILT-IN/ prefix and was not found.`, r.line);
    else if (found.status === "missing") {
      // LEVEL/ inside a prefab depends on the level it is placed in, so it may still be right.
      // A script may test for the file first, or never get that far.
      const unsure = r.file.endsWith(".lua") || (r.value.startsWith("LEVEL/") && r.file !== "main.xml");
      add(unsure ? "warning" : "error", "missing_asset", r.file, `"${r.value}" does not exist.`, r.line);
    } else if (r.object && !found.encrypted && found.abs.toLowerCase().endsWith(".vox")) {
      const v = vox.get(found.abs);
      if (typeof v !== "string" && !v.objects.some((o) => o.name === r.object)) {
        const names = [...new Set(v.objects.map((o) => o.name))];
        add("warning", "vox_object_missing", r.file, `"${r.value}" has no object named "${r.object}". It has: ${names.slice(0, 12).join(", ") || "none"}${names.length > 12 ? ", ..." : ""}.`, r.line);
      }
    }
  };

  if (!only) {
    if (!/^[A-Za-z0-9_ \-]+$/.test(mod.folder)) add("warning", "folder_name", ".", `Folder name "${mod.folder}" should use only Latin letters, digits and spaces.`);
    if (!has("info.txt")) add("error", "info_missing", "info.txt", "info.txt is missing, so the game cannot list the mod.");
    if (!["main.lua", "main.xml", "spawn.txt", "options.lua", "gamemodes.txt"].some(has)) add("warning", "nothing_to_run", ".", "There is no main.lua, main.xml or spawn.txt, so the mod does nothing.");
  }
  if (!only && has("info.txt")) {
    const text = read("info.txt");
    const { values, unknownLines } = parseInfo(text);
    const filled = (k: string) => !!(values[k] || values[`en_${k}`]);
    if (!filled("name")) add("error", "info_missing_name", "info.txt", "There is no name.");
    for (const k of ["author", "description"]) if (!filled(k)) add("warning", "info_missing_field", "info.txt", `There is no ${k}.`);
    for (const l of unknownLines) add("warning", "info_unknown_line", "info.txt", "This line is not `key = value` or a # comment.", l);
    const bad = (values.tags ?? "").split(/[,\s]+/).filter((t) => t && !TAGS.includes(t.toLowerCase()));
    if (bad.length) add("warning", "info_unknown_tag", "info.txt", `Unknown tag ${bad.map((t) => `"${t}"`).join(", ")}. Use Map, Gameplay, Asset, Vehicle or Tool.`);
    if (values.preview && !has(values.preview.toLowerCase())) add("warning", "missing_asset", "info.txt", `Preview image "${values.preview}" does not exist.`);
  }

  let scenes = 0;
  let scripts = 0;
  let voxes = 0;
  for (const { rel } of files) {
    const lower = rel.toLowerCase();
    if (lower.endsWith(".xml")) {
      scenes++;
      let doc: XmlDocument;
      try {
        doc = parseXml(read(rel));
      } catch (e) {
        add("error", "xml_syntax", rel, errorMessage(e), e instanceof XmlError ? e.line : undefined);
        continue;
      }
      if (lower === "main.xml" && doc.root.tag !== "scene") add("error", "not_a_scene", rel, `main.xml must have a <scene> root, not <${doc.root.tag}>.`);
      if (!SCENE_ROOTS.includes(doc.root.tag)) continue;
      if (!only) {
        const { errors, warnings } = checkEntity(doc.root);
        for (const e of errors) add("warning", "bad_value", rel, e.message, e.line);
        for (const w of warnings) add(w.code === "unknown_element" ? "warning" : "info", w.code, rel, w.message, w.line);
      }
      sceneReferences(doc, rel).forEach(checkReference);
    } else if (lower.endsWith(".lua")) {
      scripts++;
      const lua = checkLua(read(rel));
      if (!only && lua.error) add("error", "lua_syntax", rel, lua.error.message, lua.error.line);
      for (const i of lua.includes) {
        const found = resolver.include(i.path, rel);
        if (found.status === "ok") link(rel, found.abs);
        else if (found.status === "missing") add("error", "missing_include", rel, `#include "${i.path}" was not found.`, i.line);
        else if (found.status === "unchecked") unchecked++;
      }
      for (const a of lua.assets) checkReference({ file: rel, line: a.line, value: a.path });
    } else if (lower.endsWith(".vox")) {
      voxes++;
      const problem = checkVoxFile(path.join(mod.root, rel));
      if (problem) add("error", "vox_unreadable", rel, problem);
    } else if (lower === "spawn.txt") {
      for (const e of parseSpawn(read(rel))) {
        const found = e.path ? resolver.asset(e.path.startsWith("MOD/") ? e.path : `MOD/${e.path}`, { file: rel }) : null;
        if (!found) add("warning", "spawn_format", rel, "Expected `path/to/prefab.xml : Category/Name`.", e.line);
        else if (found.status === "ok") link(rel, found.abs);
        else if (found.status === "missing") add("error", "spawn_missing", rel, `"${e.path}" does not exist.`, e.line);
      }
    }
  }

  // Old prefabs with broken paths are common and harmless until something uses them.
  const used = new Set(entries);
  for (const f of used) for (const next of uses.get(f) ?? []) used.add(next);
  for (const i of issues)
    if (i.severity === "error" && ["missing_asset", "missing_include", "vox_unreadable"].includes(i.code) && !used.has(key(i.file))) {
      i.severity = "warning";
      i.message += " Nothing seems to use this file.";
    }
  if (unchecked) add("info", "unchecked_builtin", ".", `${unchecked} reference(s) to built-in files were not checked, because the Teardown install was not found. Set TEARDOWN_GAME_DIR.`);

  issues.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  const counts = { error: 0, warning: 0, info: 0 };
  for (const i of issues) counts[i.severity]++;
  return { ok: counts.error === 0, type: modType(mod), checked: { scenes, scripts, vox: voxes }, counts, issues };
}
