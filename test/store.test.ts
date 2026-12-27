import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listMods, resolveInMod, resolveMod } from "../src/mods.js";
import { FileStore } from "../src/store.js";
import { put, sandbox } from "./helpers.js";

describe("path safety", () => {
  const c = sandbox({ "mods/My Mod/main.lua": "x=1", "mods/other/secret.lua": "s=1", "workshop/123/main.lua": "w=1", "game/mods/lasergun/main.lua": "l=1" });
  const mod = resolveMod(c, "My Mod");

  it.each(["../other/secret.lua", "a/../../other/secret.lua", "..\\other\\secret.lua", "C:/Windows/x.lua", "C:x.lua", "/etc/x.lua", "\\\\srv\\share\\x.lua", "main.lua:stream", "a\0b.lua", "", ".", "NUL", "sub/con.lua"])(
    "refuses %j",
    (p) => expect(() => resolveInMod(mod, p)).toThrow(),
  );
  it.each(["..", ".", "", "a/b", "a\\b", "builtin:..", "workshop:../mods", "nope"])("refuses mod id %j", (id) => expect(() => resolveMod(c, id)).toThrow());

  it("refuses a link that leaves the mod", () => {
    fs.symlinkSync(path.join(c.modsDir, "other"), path.join(mod.root, "link"), "junction");
    expect(() => resolveInMod(mod, "link/secret.lua")).toThrow(/outside/);
    expect(() => resolveInMod(mod, "link/new/file.lua")).toThrow(/outside/);
  });
  it("accepts names with spaces and nested new files", () => {
    expect(resolveInMod(mod, "scripts/new file.lua").rel).toBe("scripts/new file.lua");
  });
  it("lists every source and marks only own mods writable", () => {
    const all = listMods(c, "all");
    expect(all.map((m) => [m.id, m.writable])).toEqual(expect.arrayContaining([["My Mod", true], ["builtin:lasergun", false], ["workshop:123", false]]));
    expect(listMods(c, "own").every((m) => m.writable)).toBe(true);
  });
});

describe("store", () => {
  const setup = () => {
    const c = sandbox({ "mods/m/main.lua": "a = 1\r\n", "game/mods/ro/main.lua": "a=1" });
    const store = new FileStore(c);
    return { c, store, file: resolveInMod(resolveMod(c, "m"), "main.lua") };
  };

  it("refuses an edit when the file changed after it was read", () => {
    const { store, file } = setup();
    store.read(file);
    fs.writeFileSync(file.abs, "a = 2\r\n");
    expect(() => store.readForEdit(file, false)).toThrow(/changed/);
    expect(() => store.write(file, "a = 3")).toThrow(/changed/);
    expect(fs.readFileSync(file.abs, "utf8")).toBe("a = 2\r\n");
    store.read(file);
    store.write(file, "a = 3");
    expect(fs.readFileSync(file.abs, "utf8")).toBe("a = 3");
  });
  it("refuses to overwrite a file it has not read", () => {
    const { store, file } = setup();
    expect(() => store.write(file, "x")).toThrow(/read/i);
    expect(() => store.readForEdit(file, true)).toThrow(/read/i);
  });
  it("backs up, prunes and restores exact bytes", () => {
    const { c, store, file } = setup();
    store.read(file);
    for (const n of [2, 3, 4, 5, 6]) store.write(file, `a = ${n}`);
    const list = store.listBackups(file);
    expect(list).toHaveLength(c.maxBackups);
    expect(list[0]!.created >= list[1]!.created).toBe(true);
    store.restore(file, list[0]!.id);
    expect(fs.readFileSync(file.abs, "utf8")).toBe("a = 5");
    expect(() => store.restore(file, "../../x")).toThrow();
    expect(fs.readdirSync(path.dirname(file.abs))).toEqual(["main.lua"]);
  });
  it("refuses read-only mods and invalid UTF-8", () => {
    const { c, store } = setup();
    const ro = resolveInMod(resolveMod(c, "builtin:ro"), "main.lua");
    store.read(ro);
    expect(() => store.write(ro, "x")).toThrow(/read-only/);
    put(c.modsDir, "m/bad.lua", Buffer.from([0x61, 0xff, 0xfe]));
    expect(() => store.read(resolveInMod(resolveMod(c, "m"), "bad.lua"))).toThrow(/UTF-8/);
  });
  it("creates new files, including folders", () => {
    const { c, store } = setup();
    const f = resolveInMod(resolveMod(c, "m"), "scripts/a/b.lua");
    store.write(f, "b=1");
    expect(fs.readFileSync(f.abs, "utf8")).toBe("b=1");
  });
});
