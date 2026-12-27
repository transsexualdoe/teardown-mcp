import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { type Context, EDIT, READ, REPLACE, defineTool, modArg, openScript, overwrite, page, pageArgs, scriptArg } from "../context.js";
import { ToolError } from "../errors.js";
import { checkLua } from "../lua.js";
import { resolveInMod, resolveMod, walkMod } from "../mods.js";

const allow = z.boolean().default(false).describe("Save even if the script does not parse.");

function refuseBroken(text: string, allowed: boolean, file: string): void {
  const { error } = checkLua(text);
  if (error && !allowed) throw new ToolError(`Nothing was written. ${file} would have a syntax error at line ${error.line}, column ${error.column}: ${error.message}. Teardown uses Lua 5.1 (no goto, no bitwise operators, no +=).`);
}

export function registerScriptTools(server: McpServer, ctx: Context): void {
  defineTool(server, "read_script", {
    title: "Read a script",
    description: "Read a Lua file by lines. Long files come in parts: continue from next_line.",
    input: { mod: modArg, file: scriptArg, ...pageArgs },
    annotations: READ,
  }, (a) => page(a.file, ctx.store.read(openScript(ctx, a.mod, a.file)), a.start_line, a.max_lines));

  defineTool(server, "write_script", {
    title: "Write a script",
    description: 'Create a Lua file, or replace all of an existing one. Syntax is checked first. New scripts should start with "#version 2" and use server.* and client.* callbacks. An existing file must have been read first.',
    input: { mod: modArg, file: scriptArg, code: z.string(), allow_syntax_errors: allow },
    annotations: REPLACE,
  }, (a) => {
    const file = openScript(ctx, a.mod, a.file);
    refuseBroken(a.code, a.allow_syntax_errors, file.rel);
    return { file: file.rel, ...overwrite(ctx, file, a.code) };
  });

  defineTool(server, "edit_script", {
    title: "Edit a script",
    description: "Replace pieces of text in a Lua file. Each old_text must appear exactly once, unless replace_all is set. Edits apply in order, and either all are saved or none.",
    input: {
      mod: modArg,
      file: scriptArg,
      edits: z.array(z.strictObject({ old_text: z.string().min(1), new_text: z.string(), replace_all: z.boolean().default(false) })).min(1).max(100),
      allow_syntax_errors: allow,
    },
    annotations: EDIT,
  }, (a) => {
    const file = openScript(ctx, a.mod, a.file);
    const before = ctx.store.readForEdit(file, false);
    const eol = (s: string) => (before.includes("\r\n") ? s.replace(/\r?\n/g, "\r\n") : s.replace(/\r\n/g, "\n"));
    let text = before;
    a.edits.forEach((e, i) => {
      const parts = text.split(eol(e.old_text));
      if (parts.length === 1) throw new ToolError(`Nothing was written. The old_text of edit ${i + 1} was not found in ${file.rel}. Read the file and copy the text exactly.`);
      if (parts.length > 2 && !e.replace_all) throw new ToolError(`Nothing was written. The old_text of edit ${i + 1} appears ${parts.length - 1} times. Include more surrounding text, or set replace_all.`);
      text = parts.join(eol(e.new_text));
    });
    // A file that was already broken may need several edits to repair, so it can still be saved.
    refuseBroken(text, a.allow_syntax_errors || !checkLua(before).ok, file.rel);
    const { error } = checkLua(text);
    return { file: file.rel, ...ctx.store.write(file, text), ...(error ? { syntax_error: error } : {}) };
  });

  defineTool(server, "check_lua", {
    title: "Check Lua syntax",
    description: "Check one script, or every script in the mod, for syntax errors. Handles Teardown's #version and #include. It finds the first error in each file, not run-time mistakes.",
    input: { mod: modArg, file: scriptArg.optional() },
    annotations: READ,
  }, (a) => {
    const mod = resolveMod(ctx.config, a.mod);
    const files = a.file ? [openScript(ctx, a.mod, a.file)] : walkMod(mod).filter((f) => f.rel.toLowerCase().endsWith(".lua")).map((f) => resolveInMod(mod, f.rel));
    const errors = files.flatMap((f) => {
      const { error } = checkLua(ctx.store.peek(f));
      return error ? [{ file: f.rel, ...error }] : [];
    });
    return { ok: !errors.length, checked: files.length, errors };
  });
}
