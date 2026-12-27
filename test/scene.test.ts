import { describe, expect, it } from "vitest";
import { addEntity, checkEntity, duplicateEntity, findEntities, moveEntity, sceneTree, select, selectOne, transformEntity, updateEntity } from "../src/scene.js";
import { parseXml, serialize } from "../src/xml.js";

const src = `<scene version="2.0.0">
	<body id_="11" name="crate" tags="target heavy=3" pos="0.0 1.0 0.0" dynamic="true">
		<vox id_="12" file="MOD/vox/crate.vox"/>
	</body>
	<body name="crate" pos="5 0 0"/>
	<light name="lamp" type="cone" color="1 1 1"/>
	<layers/>
</scene>
`;
const load = () => parseXml(src);

describe("selectors", () => {
  it("finds by id, name, tag and path", () => {
    const d = load();
    expect(selectOne(d, { id: "11" }).tag).toBe("body");
    expect(selectOne(d, { name: "lamp" }).tag).toBe("light");
    expect(selectOne(d, { tag: "target" })).toBe(selectOne(d, { tag: "heavy=3" }));
    expect(selectOne(d, { path: "scene/body[2]" }).attrs[1]!.raw).toBe("5 0 0");
  });
  it("refuses ambiguous, empty and missing selectors with help", () => {
    const d = load();
    expect(() => selectOne(d, { name: "crate" })).toThrow(/scene\/body\[1\][\s\S]*scene\/body\[2\]/);
    expect(select(d, { name: "crate" })).toHaveLength(2);
    expect(() => selectOne(d, {})).toThrow();
    expect(() => selectOne(d, { name: "nope" })).toThrow(/nope/);
  });
  it("filters and pages", () => {
    const r = findEntities(load(), { type: "body", limit: 1, offset: 1 });
    expect(r).toMatchObject({ total: 2, entities: [{ path: "scene/body[2]", pos: "5 0 0" }] });
    expect(findEntities(load(), { attribute: "file", value_contains: "crate" }).total).toBe(1);
    expect(sceneTree(load(), { depth: 1 }).text).not.toContain("vox[1]");
  });
});

describe("edits", () => {
  it("adds before <layers> and reports the path", () => {
    const d = load();
    const r = addEntity(d, { type: "trigger", attributes: { name: "goal", type: "box", size: "2 2 2", pos: "1 0 1" } });
    expect(r.path).toBe("scene/trigger[1]");
    expect(serialize(d)).toBe(src.replace("\t<layers/>", '\t<trigger name="goal" type="box" size="2 2 2" pos="1 0 1"/>\n\t<layers/>'));
  });
  it("adds nested xml under a parent", () => {
    const d = load();
    addEntity(d, { parent: { id: "11" }, xml: '<vehicle><body dynamic="true"><wheel name="fl"/></body></vehicle>' });
    expect(findEntities(d, { type: "wheel" }).entities[0]!.path).toBe("scene/body[1]/vehicle[1]/body[1]/wheel[1]");
  });
  it.each([
    [{ type: "bdy", attributes: {} }, /bdy/],
    [{ type: "body", attributes: { pos: "1 2" } }, /pos/],
    [{ type: "body", attributes: { pos: "1 2 x" } }, /pos/],
    [{ type: "body", attributes: { dynamic: "yes" } }, /dynamic/],
    [{ type: "joint", attributes: { type: "hing" } }, /hinge/],
    [{ type: "vox", attributes: {} }, /file/],
    [{ xml: "<scene/>" }, /scene/],
    [{}, /type/],
    [{ type: "body", xml: "<body/>" }, /./],
  ])("refuses %j", (args, msg) => {
    const d = load();
    expect(() => addEntity(d, args as any)).toThrow(msg);
    expect(serialize(d)).toBe(src);
  });
  it("warns about unknown attributes but allows script params", () => {
    expect(addEntity(load(), { type: "body", attributes: { colour: "red" } }).warnings).toHaveLength(1);
    expect(addEntity(load(), { type: "script", attributes: { file: "MOD/a.lua", param0: "x=1" } }).warnings).toEqual([]);
  });
  it("updates and unsets, all or nothing", () => {
    const d = load();
    updateEntity(d, selectOne(d, { id: "11" }), { set: { tags: "a b=2" }, unset: ["dynamic"] });
    expect(serialize(d)).toBe(src.replace("target heavy=3", "a b=2").replace(' dynamic="true"', ""));
    const e = load();
    expect(() => updateEntity(e, selectOne(e, { id: "11" }), { set: { name: "new", pos: "bad" } })).toThrow();
    expect(serialize(e)).toBe(src);
  });
  it("transforms absolutely and relatively", () => {
    const d = load();
    const el = selectOne(d, { id: "11" });
    expect(transformEntity(el, { move_by: [0.1, 0.2, -1] })).toMatchObject({ pos: "0.1 1.2 -1" });
    expect(transformEntity(el, { rot: [0, 350, 0], rotate_by: undefined })).toMatchObject({ rot: "0 350 0" });
    expect(transformEntity(el, { rotate_by: [0, 20, 0] })).toMatchObject({ rot: "0 10 0" });
    expect(() => transformEntity(el, { pos: [0, 0, 0], move_by: [1, 1, 1] })).toThrow();
    expect(() => transformEntity(el, {})).toThrow();
    expect(() => transformEntity(selectOne(d, { path: "scene/layers" }), { pos: [1, 1, 1] })).toThrow(/layers/);
  });
  it("moves, and refuses to move into itself", () => {
    const d = load();
    const vox = selectOne(d, { id: "12" });
    expect(moveEntity(d, vox, { path: "scene/body[2]" }).path).toBe("scene/body[2]/vox[1]");
    expect(() => moveEntity(d, selectOne(d, { id: "11" }), { id: "11" })).toThrow();
    expect(() => moveEntity(d, d.root, { id: "11" })).toThrow();
  });
  it("duplicates with offsets and without reusing ids", () => {
    const d = load();
    const r = duplicateEntity(d, selectOne(d, { id: "11" }), { count: 2, offset: [2, 0, 0] });
    expect(r.paths).toEqual(["scene/body[2]", "scene/body[3]"]);
    expect(findEntities(d, { type: "body" }).entities.map((e) => e.pos)).toEqual(["0.0 1.0 0.0", "2 1 0", "4 1 0", "5 0 0"]);
    expect(serialize(d).match(/id_=/g)).toHaveLength(2);
  });
  it("checks values without changing the scene", () => {
    expect(checkEntity(load().root)).toEqual({ errors: [], warnings: [] });
  });
});
