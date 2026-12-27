import luaparse from "luaparse";

export interface LuaCheck {
  ok: boolean;
  error?: { line: number; column: number; message: string };
  version: string | null;
  includes: { line: number; path: string }[];
  /** Complete MOD/, BUILT-IN/ and LEVEL/ paths written as string literals. */
  assets: { line: number; path: string }[];
}

const DIRECTIVE = /^[ \t]*#(version|include)\b[ \t]*(.*?)[ \t]*$/;

export const ASSET_EXTENSIONS = ["vox", "lua", "xml", "png", "jpg", "jpeg", "dds", "ogg", "wav", "ttf", "bin", "tga"];
export const ASSET_PATH = new RegExp(`^(MOD|BUILT-IN|LEVEL)/.+\\.(${ASSET_EXTENSIONS.join("|")})$`, "i");

/**
 * Check syntax as Teardown sees it: Lua 5.1 plus `#version` and `#include`.
 * Those two directives are blanked, not removed, so line and column stay right.
 * Only the first syntax error is reported. Nothing is executed.
 */
export function checkLua(source: string): LuaCheck {
  const result: LuaCheck = { ok: true, version: null, includes: [], assets: [] };
  const code = source
    .replace(/^\ufeff/, "")
    .split(/\r?\n/)
    .map((line, i) => {
      const m = DIRECTIVE.exec(line);
      if (!m) return line;
      // The game accepts an #include whose closing quote is missing.
      const arg = m[2]!.replace(/^["'<]|["'>].*$/g, "");
      if (m[1] === "version") result.version = arg;
      else result.includes.push({ line: i + 1, path: arg });
      return "";
    })
    .join("\n");
  try {
    luaparse.parse(code, {
      luaVersion: "5.1",
      comments: false,
      locations: true,
      onCreateNode(node) {
        if (node.type !== "StringLiteral") return;
        const path = node.raw.replace(/^(["']|\[=*\[)|(["']|\]=*\])$/g, "");
        // "%02d" and the like are format strings, not file names.
        if (ASSET_PATH.test(path) && !path.includes("%")) result.assets.push({ line: node.loc!.start.line, path });
      },
    });
  } catch (e) {
    const err = e as { line?: number; column?: number; message: string };
    result.ok = false;
    result.error = { line: err.line ?? 0, column: (err.column ?? 0) + 1, message: err.message.replace(/^\[\d+:\d+\]\s*/, "") };
  }
  return result;
}
