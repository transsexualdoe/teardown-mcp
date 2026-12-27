import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { checkLua } from "../src/lua.js";
import { listMods, walkMod } from "../src/mods.js";
import { readVox } from "../src/vox.js";
import { parseXml, serialize } from "../src/xml.js";

/** Runs over the mods shipped with the game, read-only. Skipped when Teardown is not installed. */
const config = loadConfig();
const mods = listMods(config, "builtin");

describe.skipIf(!mods.length)("official mods", () => {
  const files = mods.flatMap((m) => walkMod(m).map((f) => ({ abs: path.join(m.root, f.rel), rel: `${m.folder}/${f.rel}`, size: f.size })));
  const failures = (ext: string, check: (b: Buffer) => void) =>
    files.filter((f) => f.rel.endsWith(ext)).flatMap((f) => {
      try { check(fs.readFileSync(f.abs)); return []; } catch (e) { return [`${f.rel}: ${(e as Error).message}`]; }
    });

  it("round trips every scene byte for byte", () => {
    const bad = failures(".xml", (b) => { const s = b.toString("utf8"); if (serialize(parseXml(s)) !== s) throw new Error("changed"); });
    // One shipped prefab really is malformed; the game's own files are not perfect.
    expect(bad).toEqual([expect.stringContaining("inner_wood_regular_left_blue_dark.xml: Line 3")]);
  }, 60_000);
  it("accepts every script", () => {
    expect(failures(".lua", (b) => { const r = checkLua(b.toString("utf8")); if (!r.ok) throw new Error(JSON.stringify(r.error)); })).toEqual([]);
  }, 60_000);
  it("reads a sample of vox files", () => {
    const vox = files.filter((f) => f.rel.endsWith(".vox") && f.size < 2e6).filter((_, i) => i % 5 === 0).slice(0, 300);
    const bad = vox.flatMap((f) => { try { readVox(fs.readFileSync(f.abs)); return []; } catch (e) { return [`${f.rel}: ${(e as Error).message}`]; } });
    expect(vox.length).toBeGreaterThan(50);
    expect(bad).toEqual([]);
  }, 60_000);
});
