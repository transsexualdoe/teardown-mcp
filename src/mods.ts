import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config.js";
import { ToolError } from "./errors.js";

export type ModSource = "own" | "builtin" | "workshop";

export interface Mod {
  /** What tools take as `mod`: a folder name, `builtin:<name>` or `workshop:<id>`. */
  id: string;
  folder: string;
  root: string;
  source: ModSource;
  writable: boolean;
}

export interface ModFile {
  mod: Mod;
  /** Relative to the mod root, with forward slashes. */
  rel: string;
  abs: string;
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

function sourceDir(config: Config, source: ModSource): string | null {
  if (source === "own") return config.modsDir;
  if (source === "workshop") return config.workshopDir;
  return config.gameDir && path.join(config.gameDir, "mods");
}

export function checkFolderName(name: string): void {
  if (!name || name !== name.trim() || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /^\.+$/.test(name) || name.endsWith(".") || RESERVED.test(name))
    throw new ToolError(`"${name}" is not a valid mod folder name.`);
}

export function resolveMod(config: Config, id: string): Mod {
  const m = /^(builtin|workshop):(.*)$/.exec(id);
  const source = (m?.[1] ?? "own") as ModSource;
  const folder = m ? m[2]! : id;
  checkFolderName(folder);
  const dir = sourceDir(config, source);
  if (!dir) throw new ToolError(`The ${source === "builtin" ? "game install" : "Workshop folder"} was not found. Set ${source === "builtin" ? "TEARDOWN_GAME_DIR" : "TEARDOWN_WORKSHOP_DIR"}.`);
  const root = path.join(dir, folder);
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new ToolError(`Mod "${id}" was not found. Use list_mods to see the available ids.`);
  return { id, folder, root, source, writable: source === "own" };
}

export function listMods(config: Config, source: ModSource | "all"): Mod[] {
  const sources: ModSource[] = source === "all" ? ["own", "builtin", "workshop"] : [source];
  return sources.flatMap((s) => {
    const dir = sourceDir(config, s);
    if (!dir || !fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((n) => !n.startsWith("."))
      .flatMap((n) => {
        try {
          return [resolveMod(config, s === "own" ? n : `${s}:${n}`)];
        } catch {
          return [];
        }
      });
  });
}

function realOfNearest(p: string): string {
  const rest: string[] = [];
  for (let cur = p; ; ) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest);
    } catch {
      const up = path.dirname(cur);
      if (up === cur) throw new ToolError(`Cannot resolve ${p}`);
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
}

/** Resolve a path inside a mod, refusing anything that could land outside it. */
export function resolveInMod(mod: Mod, rel: string, extensions?: string[]): ModFile {
  const parts = rel.replace(/\\/g, "/").split("/");
  const bad = parts.some((p) => !p || p === "." || p === ".." || /[:*?"<>|\x00-\x1f]/.test(p) || /[. ]$/.test(p) || RESERVED.test(p));
  if (bad) throw new ToolError(`"${rel}" is not a valid path. Use a path relative to the mod folder, such as "scripts/door.lua".`);
  const clean = parts.join("/");
  if (extensions && !extensions.includes(path.extname(clean).toLowerCase())) throw new ToolError(`"${clean}" must end in ${extensions.join(" or ")}.`);
  const abs = path.join(mod.root, ...parts);
  const inside = path.relative(fs.realpathSync.native(mod.root), realOfNearest(abs));
  if (inside === ".." || inside.startsWith(".." + path.sep) || path.isAbsolute(inside)) throw new ToolError(`"${rel}" points outside the mod folder.`);
  return { mod, rel: clean, abs };
}

/** Every file in a mod, relative paths with forward slashes. Links are not followed. */
export function walkMod(mod: Mod): { rel: string; size: number }[] {
  const out: { rel: string; size: number }[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      if (e.isDirectory()) walk(path.join(dir, e.name), prefix + e.name + "/");
      else if (e.isFile()) out.push({ rel: prefix + e.name, size: fs.statSync(path.join(dir, e.name)).size });
    }
  };
  walk(mod.root, "");
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}
