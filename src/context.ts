import type { McpServer, ToolAnnotations } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { Config } from "./config.js";
import { ToolError, errorMessage } from "./errors.js";
import { type ModFile, resolveInMod, resolveMod } from "./mods.js";
import { FileStore, matchEol } from "./store.js";
import { type XmlDocument, parseXml, serialize } from "./xml.js";

export interface Context {
  config: Config;
  store: FileStore;
}

export const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
export const EDIT: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
export const REPLACE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

/** Text to show as is, with a short JSON header. */
export class Document {
  constructor(readonly header: Record<string, unknown>, readonly text: string) {}
}

/** Register a tool. Results become JSON text; failures become readable tool errors instead of protocol errors. */
export function defineTool<S extends z.ZodRawShape>(
  server: McpServer,
  name: string,
  config: { title: string; description: string; input: S; annotations: ToolAnnotations },
  run: (args: z.output<z.ZodObject<S>>) => object | Promise<object>,
): void {
  server.registerTool(
    name,
    { title: config.title, description: config.description, inputSchema: z.strictObject(config.input), annotations: config.annotations },
    async (args) => {
      try {
        const result = await run(args as z.output<z.ZodObject<S>>);
        const blocks = result instanceof Document ? [JSON.stringify(result.header), result.text] : [JSON.stringify(result, null, 1)];
        return { content: blocks.map((text) => ({ type: "text" as const, text })) };
      } catch (e) {
        if (!(e instanceof ToolError)) console.error(`[teardown-mcp] ${name} failed:`, e);
        return { isError: true, content: [{ type: "text" as const, text: e instanceof ToolError ? e.message : `${name} failed: ${errorMessage(e)}` }] };
      }
    },
  );
}

export const modArg = z.string().min(1).describe('Mod id from list_mods: a folder name such as "My Mod", or "builtin:lasergun" / "workshop:123" (read-only).');
export const sceneArg = z.string().default("main.xml").describe('Scene or prefab file, relative to the mod folder. Default "main.xml".');
export const scriptArg = z.string().describe('Script file relative to the mod folder, such as "main.lua".');
export const vec3 = z.tuple([coordinate(), coordinate(), coordinate()]);
function coordinate() {
  return z.number().min(-1e6).max(1e6);
}
export const selector = z
  .strictObject({
    path: z.string().optional().describe('Position in the tree, such as "scene/group[2]/vox[1]". Numbers start at 1.'),
    id: z.string().optional().describe("The id_ attribute."),
    name: z.string().optional().describe("Exact name."),
    tag: z.string().optional().describe('A Teardown tag, "key" or "key=value".'),
  })
  .describe("Points at one entity. Use exactly one field. Paths shift when siblings are added or removed.");

export const openScene = (ctx: Context, mod: string, file: string) => resolveInMod(resolveMod(ctx.config, mod), file, [".xml"]);
export const openScript = (ctx: Context, mod: string, file: string) => resolveInMod(resolveMod(ctx.config, mod), file, [".lua"]);

export function loadScene(ctx: Context, mod: string, file: string): XmlDocument {
  return parseXml(ctx.store.read(openScene(ctx, mod, file)));
}

/** Parse, change and save a scene in one step. A failure at any point leaves the file alone. */
export function editScene<T extends object>(ctx: Context, a: { mod: string; file: string }, usesPath: boolean, edit: (doc: XmlDocument) => T): T & { file: string; backup: string | null } {
  const file = openScene(ctx, a.mod, a.file);
  const doc = parseXml(ctx.store.readForEdit(file, usesPath));
  const result = edit(doc);
  const text = serialize(doc);
  parseXml(text);
  return { file: file.rel, ...result, ...ctx.store.write(file, text) };
}

/** Replace a whole text file, keeping its byte order mark and line endings. */
export function overwrite(ctx: Context, file: ModFile, text: string): { created: boolean; backup: string | null } {
  const old = ctx.store.exists(file) ? ctx.store.peek(file) : null;
  const bom = old?.startsWith("\ufeff") ? "\ufeff" : "";
  return { created: old === null, ...ctx.store.write(file, bom + matchEol(text.replace(/^\ufeff/, ""), old)) };
}

const MAX_CHARS = 100_000;

/** Part of a text file by lines, capped so one read cannot flood the conversation. */
export function page(file: string, text: string, start: number, count: number): Document {
  const lines = text.replace(/^\ufeff/, "").split(/\r?\n/);
  const out: string[] = [];
  let chars = 0;
  for (let i = start - 1; i < lines.length && out.length < count; i++) {
    chars += lines[i]!.length + 1;
    if (chars > MAX_CHARS && out.length) break;
    out.push(lines[i]!);
  }
  const next = start + out.length;
  return new Document({ file, total_lines: lines.length, start_line: start, ...(next <= lines.length ? { next_line: next } : {}) }, out.join("\n"));
}

export const pageArgs = {
  start_line: z.number().int().min(1).default(1),
  max_lines: z.number().int().min(1).max(5000).default(1000),
};
