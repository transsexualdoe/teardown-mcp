import { describe, expect, it } from "vitest";
import { parseInfo, updateInfo } from "../src/info.js";
import { checkLua } from "../src/lua.js";
import { checkVoxHeader, readVox } from "../src/vox.js";
import { XmlElement, getAttr, insertChild, parseFragment, parseXml, pathOf, removeElement, resolvePath, serialize, setAttr } from "../src/xml.js";
import { makeVox } from "./helpers.js";

const SCENE = `<scene version="2.0.0">\r\n\t<!-- keep <me> -->\r\n\t<group name="a &amp; b"   pos='1 2 3' >\r\n\t\t<vox file="MOD/a.vox"/>\r\n\t\t<vox file="MOD/b.vox" />\r\n\t</group>\r\n\t<layers/>\r\n</scene>\r\n`;

describe("xml", () => {
  it.each([SCENE, "\ufeff" + SCENE, '<?xml version="1.0"?>\n<a><![CDATA[<x>]]>t</a>', "<a/>"])("round trips byte for byte", (s) => {
    expect(serialize(parseXml(s))).toBe(s);
  });
  it("changes only the edited attribute", () => {
    const doc = parseXml(SCENE);
    const g = resolvePath(doc, "scene/group[1]");
    expect(getAttr(g, "name")).toBe("a & b");
    setAttr(g, "pos", "4 5 6");
    expect(serialize(doc)).toBe(SCENE.replace("1 2 3", "4 5 6"));
    setAttr(g, "tags", 'x="<1>"');
    expect(getAttr(resolvePath(parseXml(serialize(doc)), "scene/group"), "tags")).toBe('x="<1>"');
  });
  it("adds then removes an entity without leaving a trace", () => {
    for (const [parent, index] of [["scene/group", undefined], ["scene/group", 0], ["scene/layers", undefined], ["scene", 1]] as const) {
      const doc = parseXml(SCENE);
      const el = parseFragment('<body name="n"><vox file="MOD/c.vox"/></body>');
      insertChild(resolvePath(doc, parent), el, index);
      const out = serialize(doc);
      expect(out).toMatch(/\r\n\t+<body name="n">\r\n\t+<vox file="MOD\/c.vox"\/>\r\n\t+<\/body>\r\n/);
      expect(out.replace(/\r\n/g, "")).not.toContain("\n");
      removeElement(el);
      expect(serialize(doc)).toBe(SCENE);
    }
  });
  it("uses stable paths and refuses ambiguous ones", () => {
    const doc = parseXml(SCENE);
    const v = resolvePath(doc, "scene/group[1]/vox[2]");
    expect(getAttr(v, "file")).toBe("MOD/b.vox");
    expect(pathOf(v)).toBe("scene/group[1]/vox[2]");
    expect(() => resolvePath(doc, "scene/group/vox")).toThrow(/2/);
    expect(() => resolvePath(doc, "scene/group[9]")).toThrow(/scene/);
    expect(() => resolvePath(doc, "prefab")).toThrow();
  });
  it.each([
    ["<a>\n<b></a>", 2, /b/],
    ["<a>\n<b x=1/></a>", 2, /quot/],
    ['<a>\n<b x="1" x="2"/></a>', 2, /x/],
    ['<a>\n<b x="<"/></a>', 2, /</],
    ["<a>\n<b", 2, /./],
    ["<a/><b/>", 1, /root/],
    ["", 1, /empty|root/],
    ["<a/>junk", 1, /root/],
  ])("rejects %j with its line", (src, line, msg) => {
    let err: any;
    try { parseXml(src); } catch (e) { err = e; }
    expect(err?.line).toBe(line);
    expect(err.message).toMatch(msg);
  });
  it("rejects absurd nesting instead of overflowing", () => {
    expect(() => parseXml("<a>".repeat(5000))).toThrow(/nest/);
  });
  it("fragments must be a single element", () => {
    expect(() => parseFragment("<a/><b/>")).toThrow();
    expect(parseFragment("  <a/> \n")).toBeInstanceOf(XmlElement);
  });
});

describe("lua", () => {
  it("accepts Teardown directives and reads them", () => {
    const r = checkLua('#version 2\n  #include "script/common.lua"\nfunction client.draw()\n end\n');
    expect(r).toMatchObject({ ok: true, version: "2", includes: [{ line: 2, path: "script/common.lua" }] });
  });
  it("reads an include without its closing quote and skips format strings", () => {
    expect(checkLua('#include "ui/a.lua\n#include <b.lua>\n').includes.map((i) => i.path)).toEqual(["ui/a.lua", "b.lua"]);
    expect(checkLua('x = "MOD/ui/%02d.png"').assets).toEqual([]);
  });
  it("keeps a line that starts with the length operator", () => {
    expect(checkLua("local n = (\n#t)\n").ok).toBe(true);
  });
  it("reports the real line", () => {
    expect(checkLua("#version 2\nfunction init()\n  x = = 1\nend").error?.line).toBe(3);
    expect(checkLua("goto done").ok).toBe(false);
    expect(checkLua("local s = 'abc").error?.line).toBe(1);
  });
  it("finds literal asset paths, not partial ones or comments", () => {
    const r = checkLua('a = LoadSound("MOD/snd/x.ogg")\n-- "MOD/no.ogg"\nb = "MOD/snd/" .. n\n\nSpawn(\'MOD/p.xml\')');
    expect(r.assets).toEqual([{ line: 1, path: "MOD/snd/x.ogg" }, { line: 5, path: "MOD/p.xml" }]);
  });
});

describe("info.txt", () => {
  const src = "\ufeffname = My Mod\r\nauthor=Me\r\n\r\n# Tags: a = b\r\ntags = Map";
  it("reads keys and ignores comments", () => {
    expect(parseInfo(src).values).toEqual({ name: "My Mod", author: "Me", tags: "Map" });
  });
  it("changes one line, keeps the rest", () => {
    expect(updateInfo(src, { author: "You" })).toBe(src.replace("author=Me", "author=You"));
    expect(updateInfo(src, { tags: "Tool", version: "2" })).toBe(src.replace("tags = Map", "tags = Tool\r\nversion = 2"));
    expect(updateInfo(src, { author: null })).toBe(src.replace("author=Me\r\n", ""));
    expect(updateInfo("", { name: "x" })).toBe("name = x\n");
  });
  it("keeps $ in values literal and refuses line breaks and bad keys", () => {
    expect(updateInfo("name = a\n", { name: "$1 $& cash" })).toBe("name = $1 $& cash\n");
    expect(() => updateInfo(src, { name: "a\nb" })).toThrow();
    expect(() => updateInfo(src, { "a b": "x" })).toThrow();
  });
});

describe("vox", () => {
  const good = makeVox([{ name: "door", size: [10, 2, 20] }, { name: "frame", size: [3, 4, 5] }]);
  it("lists objects with sizes", () => {
    expect(readVox(good)).toMatchObject({ version: 150, modelCount: 2, objects: [{ name: "door", size: [10, 2, 20] }, { name: "frame", size: [3, 4, 5] }] });
  });
  it("spots a damaged file from its header alone", () => {
    expect(checkVoxHeader(good.subarray(0, 32), good.length)).toBeNull();
    expect(checkVoxHeader(good.subarray(0, 32), good.length - 1)).toMatch(/cut short/);
    expect(checkVoxHeader(Buffer.from("junk"), 4)).toMatch(/Not a/);
    expect(checkVoxHeader(Buffer.concat([good.subarray(0, 20)]), 20)).toMatch(/cut short/);
  });
  it("rejects damaged files at any cut without hanging", () => {
    expect(() => readVox(Buffer.from("nope"))).toThrow();
    for (let n = 0; n < good.length; n++) expect(() => readVox(good.subarray(0, n))).toThrow();
    const huge = Buffer.from(good);
    huge.writeInt32LE(0x7fffffff, 24);
    expect(() => readVox(huge)).toThrow();
  });
});
