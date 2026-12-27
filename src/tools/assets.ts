import fs from "node:fs";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { findAssetUsage, listVoxAssets, replaceAssetReference, resolveAsset } from "../assets.js";
import { type Context, READ, REPLACE, defineTool, modArg } from "../context.js";
import { ToolError } from "../errors.js";
import { resolveInMod, resolveMod } from "../mods.js";
import { validateMod } from "../validate.js";
import { readVox } from "../vox.js";

export function registerAssetTools(server: McpServer, ctx: Context): void {
  const { config, store } = ctx;

  defineTool(server, "list_vox_assets", {
    title: "List .vox files",
    description: "List a mod's .vox files with how many times each is used. Use unused_only to find leftovers. A script that builds a path at run time is not counted.",
    input: { mod: modArg, unused_only: z.boolean().default(false), limit: z.number().int().min(1).max(1000).default(200), offset: z.number().int().min(0).default(0) },
    annotations: READ,
  }, (a) => {
    const all = listVoxAssets(config, resolveMod(config, a.mod)).filter((v) => !a.unused_only || v.uses === 0);
    return { total: all.length, assets: all.slice(a.offset, a.offset + a.limit) };
  });

  defineTool(server, "inspect_vox", {
    title: "Inspect a .vox file",
    description: "List the named objects in a .vox file with their sizes in voxels (MagicaVoxel axes, z up). Those names go in the object attribute of <vox>.",
    input: { mod: modArg, path: z.string().describe('Such as "MOD/vox/door.vox" or "BUILT-IN/vox/...".') },
    annotations: READ,
  }, (a) => {
    if (!a.path.toLowerCase().endsWith(".vox")) throw new ToolError(`"${a.path}" is not a .vox file.`);
    const mod = resolveMod(config, a.mod);
    if (a.path.startsWith("MOD/")) resolveInMod(mod, a.path.slice(4));
    const found = resolveAsset(config, mod, a.path, { file: "main.xml", element: "vox" });
    if (found.status === "unchecked") throw new ToolError("The Teardown install was not found, so built-in files cannot be read. Set TEARDOWN_GAME_DIR.");
    if (found.status !== "ok") throw new ToolError(`"${a.path}" was not found. Use list_vox_assets to see the mod's files.`);
    if (found.encrypted) throw new ToolError(`"${a.path}" is encrypted by the game and cannot be read.`);
    const v = readVox(fs.readFileSync(found.abs));
    return { path: a.path, models: v.modelCount, voxels: v.voxelCount, objects: v.objects.slice(0, 500).map((o) => ({ name: o.name, size: o.size?.join(" x ") ?? "group" })), ...(v.objects.length > 500 ? { more_objects: v.objects.length - 500 } : {}) };
  });

  defineTool(server, "find_asset_usage", {
    title: "Find where an asset is used",
    description: "Find every scene, script and list in the mod that refers to an asset path.",
    input: { mod: modArg, asset: z.string().describe('Such as "MOD/vox/door.vox".'), limit: z.number().int().min(1).max(1000).default(100) },
    annotations: READ,
  }, (a) => {
    const uses = findAssetUsage(config, resolveMod(config, a.mod), a.asset);
    return { total: uses.length, uses: uses.slice(0, a.limit) };
  });

  defineTool(server, "replace_asset_reference", {
    title: "Repoint an asset",
    description: 'Change every reference to an asset path across the mod\'s scenes, scripts and spawn.txt. Give two files, or two folders ending in "/". It edits references only and does not move files. Use dry_run to preview.',
    input: { mod: modArg, from: z.string().min(1), to: z.string().min(1), dry_run: z.boolean().default(false), allow_missing: z.boolean().default(false).describe("Allow new paths that do not exist yet.") },
    annotations: REPLACE,
  }, (a) => replaceAssetReference(config, store, resolveMod(config, a.mod), a.from, a.to, a));

  defineTool(server, "check_asset_paths", {
    title: "Check asset paths",
    description: "Report only broken asset references, #include files, spawn.txt entries and unreadable .vox files. validate_mod includes this.",
    input: { mod: modArg, max_issues: z.number().int().min(1).max(1000).default(100) },
    annotations: READ,
  }, (a) => {
    const r = validateMod(config, resolveMod(config, a.mod), "assets");
    return { ok: r.ok, counts: r.counts, issues: r.issues.slice(0, a.max_issues), not_shown: Math.max(0, r.issues.length - a.max_issues) };
  });
}
