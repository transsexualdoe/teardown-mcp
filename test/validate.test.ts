import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findAssetUsage, listVoxAssets, replaceAssetReference } from "../src/assets.js";
import { resolveInMod, resolveMod } from "../src/mods.js";
import { FileStore } from "../src/store.js";
import { validateMod } from "../src/validate.js";
import { makeVox, sandbox } from "./helpers.js";

const vox = makeVox([{ name: "door", size: [1, 1, 1] }]);
const INFO = "name = T\nauthor = A\ndescription = D\ntags = Map\n";
const good = {
  "mods/good/info.txt": INFO,
  "mods/good/main.lua": '#version 2\n#include "script/common.lua"\nfunction client.init() s = LoadSound("MOD/snd/a.ogg") end\n',
  "mods/good/snd/a.ogg": "x",
  "mods/good/vox/a.vox": vox,
  "mods/good/vox/unused.vox": vox,
  "mods/good/main/vox/l.vox": vox,
  "mods/good/main.xml": `<scene version="2"><vox file="MOD/vox/a.vox" object="door"/><vox file="LEVEL/vox/l.vox"/><vox file="BUILT-IN/vox/b.vox"/><script file="alarm.lua"/><voxbox size="1 1 1" brush="MOD/vox/a.vox"/></scene>`,
  "game/data/built-in/vox/b.vox": vox,
  "game/data/script/common.lua": "",
  "game/data/script/alarm.lua.tde": "enc",
};
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code).sort();

describe("validateMod", () => {
  it("passes a good mod", () => {
    const c = sandbox(good);
    expect(validateMod(c, resolveMod(c, "good"))).toMatchObject({ ok: true, type: "content", issues: [] });
  });
  it("reports each problem with file and line", () => {
    const c = sandbox({
      "mods/bad!/info.txt": "nmae = x\ntags = #Gameplay\nstray\n",
      "mods/bad!/main.lua": '#include "nope.lua"\nfunction init(\n',
      "mods/bad!/ok.lua": 'x = "MOD/snd/none.ogg"',
      "mods/bad!/main.xml": '<scene>\n<vox file="MOD/vox/a.vox" object="window"/>\n<vox file="MOD/gone.vox"/>\n<blob/>\n<body pos="1 2 x"/>\n<voxscript file="old.lua"/></scene>',
      "mods/bad!/broken.xml": "<prefab>\n<a></prefab>",
      "mods/bad!/vox/a.vox": vox,
      "mods/bad!/vox/junk.vox": "junk",
      "mods/bad!/spawn.txt": "#c\nprefab/no.xml : A/B\nnocolon\n",
    });
    const r = validateMod(c, resolveMod(c, "bad!"));
    expect(r.ok).toBe(false);
    expect(new Set(codes(r))).toEqual(new Set(["folder_name", "info_missing_name", "info_missing_field", "info_unknown_tag", "info_unknown_line", "lua_syntax", "missing_include", "missing_asset", "vox_object_missing", "unknown_element", "bad_value", "legacy_path", "xml_syntax", "vox_unreadable", "spawn_missing", "spawn_format"]));
    expect(r.issues.find((i) => i.code === "lua_syntax")).toMatchObject({ file: "main.lua", severity: "error" });
    expect(r.issues.find((i) => i.code === "vox_object_missing")).toMatchObject({ file: "main.xml", line: 2, message: expect.stringContaining("door") });
    expect(r.issues.find((i) => i.code === "xml_syntax")).toMatchObject({ file: "broken.xml", line: 2 });
    expect(r.issues[0]!.severity).toBe("error");
  });
  it("does not call built-in assets broken when the game is not installed", () => {
    const c = { ...sandbox(good), gameDir: null };
    const r = validateMod(c, resolveMod(c, "good"));
    expect(r).toMatchObject({ ok: true, issues: [{ code: "unchecked_builtin", severity: "info" }] });
  });
  it("needs info.txt and something to run", () => {
    const c = sandbox({ "mods/empty/readme.md": "" });
    expect(codes(validateMod(c, resolveMod(c, "empty")))).toEqual(["info_missing", "nothing_to_run"]);
  });
  it("follows includes through .. inside the mod, but not out of it", () => {
    const c = sandbox({ "mods/m/info.txt": INFO, "mods/m/main.lua": '#include "lib/a.lua"', "mods/m/lib/a.lua": '#include "../lib/b.lua"\n#include "../../x.lua"', "mods/m/lib/b.lua": "", "mods/x.lua": "" });
    expect(validateMod(c, resolveMod(c, "m")).issues).toMatchObject([{ code: "missing_include", file: "lib/a.lua", line: 2 }]);
  });
  it("downgrades broken paths in files nothing uses", () => {
    const broken = '<prefab><vox file="MOD/gone.vox"/></prefab>';
    const c = sandbox({ "mods/m/info.txt": INFO, "mods/m/main.xml": '<scene><instance file="MOD/used.xml"/></scene>', "mods/m/used.xml": broken, "mods/m/old.xml": broken });
    const r = validateMod(c, resolveMod(c, "m"));
    expect(r.issues.map((i) => [i.file, i.severity])).toEqual([["used.xml", "error"], ["old.xml", "warning"]]);
  });
  it("is lenient where the game may be", () => {
    const c = sandbox({
      "mods/m/info.txt": INFO,
      "mods/m/main.lua": 'if HasFile("MOD/opt.png") then end',
      "mods/m/main.xml": Buffer.from('<scene><group name="caf\xe9"/><script file="../../data/script/x.lua"/></scene>', "latin1"),
      "mods/m/vox/old.vox": "junk",
    });
    const r = validateMod(c, resolveMod(c, "m"));
    expect(r.ok).toBe(true);
    expect(codes(r)).toEqual(["legacy_path", "missing_asset", "not_utf8", "vox_unreadable"]);
  });
  it("treats a path that climbs out as missing", () => {
    const c = sandbox({ "mods/m/info.txt": INFO, "mods/m/main.xml": '<scene><vox file="MOD/../x.vox"/></scene>', "mods/x.vox": vox });
    expect(codes(validateMod(c, resolveMod(c, "m")))).toEqual(["missing_asset"]);
  });
});

describe("assets", () => {
  it("counts usage across scenes and scripts", () => {
    const c = sandbox(good);
    const mod = resolveMod(c, "good");
    expect(listVoxAssets(c, mod).map((v) => [v.path, v.uses])).toEqual([["MOD/main/vox/l.vox", 1], ["MOD/vox/a.vox", 2], ["MOD/vox/unused.vox", 0]]);
    expect(findAssetUsage(c, mod, "MOD/snd/a.ogg")).toMatchObject([{ file: "main.lua", line: 3 }]);
  });
  it("repoints references in every file, or previews", () => {
    const c = sandbox({ ...good, "mods/good/snd/b.ogg": "y", "mods/good/p.xml": '<prefab><vox file="MOD/vox/a.vox"/></prefab>' });
    const mod = resolveMod(c, "good");
    const store = new FileStore(c);
    const read = (f: string) => fs.readFileSync(path.join(mod.root, f), "utf8");
    const before = read("main.xml");
    expect(replaceAssetReference(c, store, mod, "MOD/vox/a.vox", "MOD/vox/unused.vox", { dry_run: true }).total).toBe(3);
    expect(read("main.xml")).toBe(before);
    replaceAssetReference(c, store, mod, "MOD/vox/a.vox", "MOD/vox/unused.vox", {});
    expect(read("main.xml")).toBe(before.replaceAll("MOD/vox/a.vox", "MOD/vox/unused.vox"));
    expect(read("p.xml")).toContain("unused.vox");
    replaceAssetReference(c, store, mod, "MOD/snd/a.ogg", "MOD/snd/b.ogg", {});
    expect(read("main.lua")).toContain('LoadSound("MOD/snd/b.ogg")');
    expect(() => replaceAssetReference(c, store, mod, "MOD/snd/b.ogg", "MOD/snd/none.ogg", {})).toThrow(/none/);
    expect(() => replaceAssetReference(c, store, mod, "MOD/zzz.vox", "MOD/vox/a.vox", {})).toThrow(/No reference/);
  });
  it("writes nothing when one of the files is stale", () => {
    const c = sandbox({ ...good, "mods/good/a.xml": '<prefab><vox file="MOD/vox/a.vox"/></prefab>' });
    const mod = resolveMod(c, "good");
    const store = new FileStore(c);
    const main = resolveInMod(mod, "main.xml");
    store.read(main);
    fs.appendFileSync(main.abs, "\n");
    expect(() => replaceAssetReference(c, store, mod, "MOD/vox/a.vox", "MOD/vox/unused.vox", {})).toThrow(/changed/);
    expect(fs.readFileSync(path.join(mod.root, "a.xml"), "utf8")).toContain("a.vox");
  });
});
