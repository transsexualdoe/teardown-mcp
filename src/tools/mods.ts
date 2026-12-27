import fs from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { type Context, EDIT, READ, REPLACE, defineTool, modArg } from "../context.js";
import { ToolError } from "../errors.js";
import { parseInfo, updateInfo } from "../info.js";
import { type Mod, checkFolderName, listMods, resolveInMod, resolveMod, walkMod } from "../mods.js";
import { modType, validateMod } from "../validate.js";

const INFO_COMMENTS = `
# If description contains [noupload] the description on Steam workshop will not be overwritten.
# Available tags (comma-separated):
# Map      - A custom map with no particular gameplay
# Gameplay - Mod has a mission, objective or other gameplay
# Asset    - A collection of assets for others to use
# Vehicle  - Mod contains drivable, custom vehicles
# Tool     - Mod adds a custom weapon or other tool
`;
const MAIN_LUA = `#version 2

function server.init()
end

function server.tick(dt)
end

function client.init()
end

function client.tick(dt)
end

function client.draw()
end
`;
const MAIN_XML = '<scene version="2.3.0"/>\n';

export function modInfo(mod: Mod): Record<string, string> {
  const p = path.join(mod.root, "info.txt");
  return fs.existsSync(p) ? parseInfo(fs.readFileSync(p, "utf8")).values : {};
}

export function registerModTools(server: McpServer, ctx: Context): void {
  const { config, store } = ctx;

  defineTool(server, "list_mods", {
    title: "List mods",
    description: "List Teardown mods with the ids other tools need. Only your own mods can be changed; built-in and Workshop mods are useful as examples.",
    input: { source: z.enum(["own", "builtin", "workshop", "all"]).default("own") },
    annotations: READ,
  }, ({ source }) => ({
    mods_folder: config.modsDir,
    game_found: config.gameDir !== null,
    mods: listMods(config, source).map((m) => {
      const info = modInfo(m);
      return { id: m.id, name: info.name || info.en_name || null, type: modType(m), writable: m.writable };
    }),
  }));

  defineTool(server, "create_mod", {
    title: "Create a mod",
    description: "Create a new mod folder with info.txt and starter files. A global mod gets main.lua and runs in every level. A content mod gets main.xml and is its own level.",
    input: {
      name: z.string().min(1).max(60).regex(/^[A-Za-z0-9][A-Za-z0-9 _-]*$/, "Use Latin letters, digits and spaces").describe("Folder and display name."),
      type: z.enum(["global", "content"]),
      author: z.string().default(""),
      description: z.string().default(""),
      tags: z.array(z.enum(["Map", "Gameplay", "Asset", "Vehicle", "Tool"])).default([]),
    },
    annotations: EDIT,
  }, ({ name, type, author, description, tags }) => {
    checkFolderName(name);
    const info = updateInfo(INFO_COMMENTS, { name, author, description, tags: tags.join(", "), version: "2" });
    const root = path.join(config.modsDir, name);
    fs.mkdirSync(config.modsDir, { recursive: true });
    try {
      fs.mkdirSync(root);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new ToolError(`A mod folder named "${name}" already exists.`);
      throw e;
    }
    const mod = resolveMod(config, name);
    const files: Record<string, string> = { "info.txt": info, ...(type === "content" ? { "main.xml": MAIN_XML } : { "main.lua": MAIN_LUA }) };
    for (const [rel, text] of Object.entries(files)) store.write(resolveInMod(mod, rel), text);
    return { mod: mod.id, folder: root, files: Object.keys(files) };
  });

  defineTool(server, "scan_mod", {
    title: "List a mod's files",
    description: "List the files in a mod with sizes, optionally filtered by extension or by text in the path.",
    input: {
      mod: modArg,
      extension: z.string().optional().describe('Such as "vox" or "lua".'),
      contains: z.string().optional(),
      limit: z.number().int().min(1).max(2000).default(300),
      offset: z.number().int().min(0).default(0),
    },
    annotations: READ,
  }, (a) => {
    const mod = resolveMod(config, a.mod);
    const ext = a.extension && "." + a.extension.replace(/^\./, "").toLowerCase();
    const all = walkMod(mod);
    const hits = all.filter((f) => (!ext || f.rel.toLowerCase().endsWith(ext)) && (!a.contains || f.rel.toLowerCase().includes(a.contains.toLowerCase())));
    const by: Record<string, number> = {};
    for (const f of all) by[path.extname(f.rel).toLowerCase() || "(none)"] = (by[path.extname(f.rel).toLowerCase() || "(none)"] ?? 0) + 1;
    return { mod: mod.id, type: modType(mod), files_by_extension: by, total: hits.length, files: hits.slice(a.offset, a.offset + a.limit).map((f) => `${f.rel} (${f.size} bytes)`) };
  });

  defineTool(server, "validate_mod", {
    title: "Validate a mod",
    description: "Check a whole mod: folder and info.txt, scene XML, entity values, Lua syntax, #include files, asset paths, .vox files and object names, and spawn.txt. Errors come first. Run it after making changes.",
    input: { mod: modArg, min_severity: z.enum(["error", "warning", "info"]).default("warning"), max_issues: z.number().int().min(1).max(1000).default(100) },
    annotations: READ,
  }, (a) => {
    const report = validateMod(config, resolveMod(config, a.mod));
    const rank = ["error", "warning", "info"];
    const shown = report.issues.filter((i) => rank.indexOf(i.severity) <= rank.indexOf(a.min_severity));
    return { ...report, issues: shown.slice(0, a.max_issues), not_shown: report.issues.length - Math.min(shown.length, a.max_issues) };
  });

  defineTool(server, "get_mod_info", {
    title: "Read info.txt",
    description: "Read a mod's info.txt as key/value pairs.",
    input: { mod: modArg },
    annotations: READ,
  }, (a) => parseInfo(store.read(resolveInMod(resolveMod(config, a.mod), "info.txt"))));

  defineTool(server, "update_mod_info", {
    title: "Edit info.txt",
    description: "Set or remove info.txt keys such as name, author, description, tags, preview or a translation like de_name. Comments and other lines are kept.",
    input: {
      mod: modArg,
      set: z.record(z.string(), z.string()).default({}),
      unset: z.array(z.string()).default([]),
    },
    annotations: EDIT,
  }, (a) => {
    if (!Object.keys(a.set).length && !a.unset.length) throw new ToolError("Nothing to do: give set, unset or both.");
    const file = resolveInMod(resolveMod(config, a.mod), "info.txt");
    const old = store.exists(file) ? store.readForEdit(file, false) : "";
    const text = updateInfo(old, { ...a.set, ...Object.fromEntries(a.unset.map((k) => [k, null])) });
    return { ...store.write(file, text), ...parseInfo(text) };
  });

  const fileArg = z.string().describe("File relative to the mod folder.");
  defineTool(server, "list_backups", {
    title: "List backups",
    description: "List the automatic backups of a file, newest first. One is made before every change to an existing file.",
    input: { mod: modArg, file: fileArg },
    annotations: READ,
  }, (a) => ({ backups: store.listBackups(resolveInMod(resolveMod(config, a.mod), a.file)) }));

  defineTool(server, "restore_backup", {
    title: "Restore a backup",
    description: "Put a file back to an earlier backup. The current content is backed up first, so this can be undone too.",
    input: { mod: modArg, file: fileArg, backup: z.string().describe("Backup id from list_backups or from the result of an edit.") },
    annotations: REPLACE,
  }, (a) => ({ restored: a.backup, ...store.restore(resolveInMod(resolveMod(config, a.mod), a.file), a.backup) }));
}
