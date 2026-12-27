import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { fakeGame, makeVox, put, sandbox } from "./helpers.js";

/** Set SERVER_ENTRY=plugin/server/index.mjs to test the plugin bundle instead of the build. */
const entry = path.resolve(process.env.SERVER_ENTRY ?? "dist/index.js");

/** Drives the server the way Claude does: a child process speaking MCP over stdio. */
const c = sandbox({
  "mods/My 100% Mod/info.txt": "name = My Mod\r\n# note\r\nauthor = Me\r\ndescription = d\r\ntags = Map\r\n",
  "mods/My 100% Mod/main.xml": '<scene version="2.3.0"/>\n\n',
  "mods/My 100% Mod/sub dir/a b.lua": "x = 1\n",
  "mods/My 100% Mod/vox/door.vox": makeVox([{ name: "door", size: [10, 2, 20] }]),
  "mods/My 100% Mod/vox/door2.vox": makeVox([{ name: "door", size: [10, 2, 20] }]),
  "game/data/built-in/vox/x.vox": makeVox([{ name: "x", size: [1, 1, 1] }]),
  "game/mods/lasergun/info.txt": "en_name = Laser\n",
  "game/mods/lasergun/main.lua": "x = 1\n",
});
const mod = "My 100% Mod";
const disk = (f: string) => fs.readFileSync(path.join(c.modsDir, mod, f), "utf8");
let client: Client;
const called = new Set<string>();

async function raw(name: string, args: Record<string, unknown> = {}) {
  called.add(name);
  const r: any = await client.callTool({ name, arguments: args });
  return { error: !!r.isError, blocks: r.content.map((b: any) => b.text as string) as string[] };
}
async function ok(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = await raw(name, args);
  if (r.error) throw new Error(`${name}: ${r.blocks[0]}`);
  return { ...JSON.parse(r.blocks[0]!), text: r.blocks[1] };
}
async function fails(name: string, args: Record<string, unknown>, message: RegExp) {
  const r = await raw(name, args).catch((e) => ({ error: true, blocks: [String(e.message)] }));
  expect(r.error).toBe(true);
  expect(r.blocks[0]).toMatch(message);
}
async function connect(env: Record<string, string>) {
  const cl = new Client({ name: "test", version: "1" });
  await cl.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env: { ...(process.env as Record<string, string>), ...env }, stderr: "ignore" }));
  return cl;
}

beforeAll(async () => {
  client = await connect({ TEARDOWN_MODS_DIR: c.modsDir, TEARDOWN_GAME_DIR: c.gameDir!, TEARDOWN_WORKSHOP_DIR: c.workshopDir!, TEARDOWN_BACKUP_DIR: c.backupDir, TEARDOWN_SAVEGAME: c.savegame, TEARDOWN_LIVE_TIMEOUT_MS: "700" });
});
afterAll(() => client?.close());

describe("server over stdio", () => {
  it("describes itself", async () => {
    const { tools } = await client.listTools();
    for (const t of tools) {
      expect(t.description, t.name).toBeTruthy();
      expect(t.inputSchema.type).toBe("object");
      expect(t.annotations?.readOnlyHint).toBeTypeOf("boolean");
    }
    expect(client.getInstructions()).toContain("list_mods");
  });

  it("builds a scene step by step", async () => {
    expect((await ok("list_mods")).mods).toEqual([{ id: mod, name: "My Mod", type: "content", writable: true }]);
    const added = await ok("add_entity", { mod, xml: '<script file="MOD/door.lua"><body name="frame" pos="0 1 0"><vox name="leaf" tags="door" file="MOD/vox/door.vox" object="door"/></body></script>' });
    expect(added.path).toBe("scene/script[1]");
    await ok("add_entity", { mod, type: "light", attributes: { name: "lamp", type: "sphere", color: "1 1 1", pos: "0 3 0" } });
    await ok("update_entity", { mod, entity: { tag: "door" }, set: { tags: "door slow" } });
    await ok("transform_entity", { mod, entity: { name: "lamp" }, move_by: [1, 0, 0] });
    await ok("duplicate_entity", { mod, entity: { name: "lamp" }, count: 2, offset: [2, 0, 0] });
    await fails("remove_entity", { mod, entity: { name: "lamp" } }, /3 entities match/);
    await ok("get_scene_tree", { mod });
    await ok("remove_entity", { mod, entity: { path: "scene/light[3]" } });
    await ok("move_entity", { mod, entity: { path: "scene/light[2]" }, parent: { name: "frame" } });
    expect(disk("main.xml")).toBe(`<scene version="2.3.0">
	<script file="MOD/door.lua">
		<body name="frame" pos="0 1 0">
			<vox name="leaf" tags="door slow" file="MOD/vox/door.vox" object="door"/>
			<light name="lamp" type="sphere" color="1 1 1" pos="3 3 0"/>
		</body>
	</script>
	<light name="lamp" type="sphere" color="1 1 1" pos="1 3 0"/>
</scene>

`);
    expect((await ok("get_scene_tree", { mod, depth: 1 })).text).toContain('light[1] name="lamp" pos="1 3 0"');
    expect(await ok("find_entities", { mod, attribute: "file", value_contains: "door" })).toMatchObject({ total: 2 });
    expect((await ok("get_entity", { mod, entity: { name: "leaf" } })).text).toContain("<vox ");
    expect(await ok("read_scene_xml", { mod, max_lines: 2 })).toMatchObject({ next_line: 3, text: expect.stringContaining("<script") });
  });

  it("refuses bad edits and leaves the file alone", async () => {
    const before = disk("main.xml");
    await fails("add_entity", { mod, type: "body", attributes: { pos: "a b c" } }, /pos/);
    await fails("update_entity", { mod, entity: { name: "leaf" }, set: { prop: "maybe" } }, /true/);
    await fails("transform_entity", { mod, entity: { name: "leaf" }, pos: [1, 2] }, /pos|input/i);
    await fails("add_entity", { mod, type: "body", bogus: 1 }, /bogus/);
    await fails("write_scene_xml", { mod, file: "main.xml", xml: "<scene><a></scene>" }, /Line 1/);
    await fails("write_scene_xml", { mod, file: "../x.xml", xml: "<scene/>" }, /not a valid path/);
    await fails("write_script", { mod: "builtin:lasergun", file: "new.lua", code: "x=1" }, /read-only/);
    await fails("get_mod_info", { mod: "../mods" }, /valid mod/);
    expect(disk("main.xml")).toBe(before);
  });

  it("notices changes made by another program", async () => {
    await ok("read_scene_xml", { mod });
    fs.appendFileSync(path.join(c.modsDir, mod, "main.xml"), "<!-- editor -->\n");
    await fails("transform_entity", { mod, entity: { name: "leaf" }, pos: [0, 0, 0] }, /changed by another program/);
    await ok("read_scene_xml", { mod });
    await ok("transform_entity", { mod, entity: { name: "leaf" }, pos: [0, 0, 0] });
    expect(disk("main.xml")).toContain("<!-- editor -->");
  });

  it("writes, edits and checks scripts", async () => {
    await fails("write_script", { mod, file: "door.lua", code: "x += 1" }, /line 1/);
    await ok("write_script", { mod, file: "door.lua", code: '#version 2\nfunction server.init()\n\tlocal s = "MOD/vox/door.vox"\nend\n' });
    await ok("edit_script", { mod, file: "door.lua", edits: [{ old_text: "local s", new_text: "local path" }] });
    await fails("edit_script", { mod, file: "door.lua", edits: [{ old_text: "nope", new_text: "" }] }, /not found/);
    await fails("edit_script", { mod, file: "door.lua", edits: [{ old_text: "end\n", new_text: "" }] }, /syntax error/);
    expect((await ok("read_script", { mod, file: "door.lua" })).text).toContain("local path =");
    expect(await ok("check_lua", { mod })).toMatchObject({ ok: true, checked: 2 });
    put(c.modsDir, `${mod}/bad.lua`, "x = = 1\n");
    expect((await ok("check_lua", { mod })).errors).toMatchObject([{ file: "bad.lua", line: 1 }]);
    await ok("edit_script", { mod, file: "bad.lua", edits: [{ old_text: "= =", new_text: "=" }] });
  });

  it("manages assets", async () => {
    expect((await ok("list_vox_assets", { mod })).assets).toMatchObject([{ path: "MOD/vox/door.vox", uses: 2 }, { path: "MOD/vox/door2.vox", uses: 0 }]);
    expect((await ok("inspect_vox", { mod, path: "MOD/vox/door.vox" })).objects).toEqual([{ name: "door", size: "10 x 2 x 20" }]);
    await ok("inspect_vox", { mod, path: "BUILT-IN/vox/x.vox" });
    await fails("inspect_vox", { mod, path: "MOD/../../game/data/built-in/vox/x.vox" }, /not a valid path/);
    expect(await ok("find_asset_usage", { mod, asset: "MOD/vox/door.vox" })).toMatchObject({ total: 2 });
    await ok("replace_asset_reference", { mod, from: "MOD/vox/door.vox", to: "MOD/vox/door2.vox" });
    expect(disk("main.xml") + disk("door.lua")).not.toContain("door.vox");
    expect(await ok("check_asset_paths", { mod })).toMatchObject({ ok: true, issues: [] });
  });

  it("creates, describes and validates mods", async () => {
    expect((await ok("create_mod", { name: "Fresh", type: "global", author: "A", description: "D", tags: ["Tool"] })).files).toEqual(["info.txt", "main.lua"]);
    await fails("create_mod", { name: "Fresh", type: "content" }, /already exists/);
    expect(await ok("validate_mod", { mod: "Fresh" })).toMatchObject({ ok: true, issues: [] });
    expect((await ok("scan_mod", { mod, extension: "vox" })).total).toBe(2);
    await ok("update_mod_info", { mod, set: { author: "You" }, unset: ["tags"] });
    expect(disk("info.txt")).toBe("name = My Mod\r\n# note\r\nauthor = You\r\ndescription = d\r\n");
    expect((await ok("get_mod_info", { mod })).values.author).toBe("You");
    expect((await ok("validate_mod", { mod })).counts.error).toBe(0);
    const { backups } = await ok("list_backups", { mod, file: "info.txt" });
    await ok("restore_backup", { mod, file: "info.txt", backup: backups[0].id });
    expect(disk("info.txt")).toContain("author = Me");
    await ok("write_scene_xml", { mod, file: "prefab/new.xml", xml: '<prefab version="2.3.0"/>' });
  });

  it("serves resources, including awkward names", async () => {
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri);
    expect(uris).toEqual(expect.arrayContaining(["teardown://mods", "teardown://reference/entities", "teardown://mods/My%20100%25%20Mod/info", "teardown://mods/My%20100%25%20Mod/script/sub%20dir/a%20b.lua", "teardown://mods/My%20100%25%20Mod/scene/main.xml"]));
    for (const uri of uris) {
      const r: any = await client.readResource({ uri });
      expect(r.contents[0].text.length, uri).toBeGreaterThan(0);
    }
    await expect(client.readResource({ uri: "teardown://mods/My%20100%25%20Mod/script/..%2F..%2Fsecret.lua" })).rejects.toThrow();
  });

  it("serves prompts", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual(["add_scripted_object", "new_mod", "review_mod"]);
    const r: any = await client.getPrompt({ name: "review_mod", arguments: { mod: "Fresh" } });
    expect(r.messages[0].content.text).toContain('"Fresh"');
  });

  it("also serves clients that use the older initialize handshake", async () => {
    const p = spawn(process.execPath, [entry], { env: { ...process.env, TEARDOWN_MODS_DIR: c.modsDir }, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    const replies = new Promise<any[]>((done) => p.stdout.on("data", (d) => { out += d; const l = out.trim().split("\n"); if (l.length >= 2) done(l.map((x) => JSON.parse(x))); }));
    const send = (m: object) => p.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } } });
    send({ method: "notifications/initialized" });
    send({ id: 2, method: "tools/list" });
    const [init, list] = await replies;
    expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "teardown-mcp" } });
    expect(list.result.tools.length).toBeGreaterThan(20);
    const closed = new Promise((r) => p.on("exit", r));
    p.stdin.end();
    expect(await closed).toBe(0);
  });

  it("changes a running level", async () => {
    put(c.modsDir, `${mod}/prefab/two.xml`, '<prefab version="2.3.0"><voxbox size="1 1 1"/><voxbox size="1 1 1"/></prefab>');
    expect(await ok("live_status")).toMatchObject({ connected: false, companion_mod: "missing" });
    await fails("live_find", {}, /live_setup/);
    expect((await ok("live_setup")).state).toBe("installed");
    expect(await ok("live_status")).toMatchObject({ connected: false, companion_mod: "current" });
    const stop = fakeGame(c, ({ token, ...args }) => ({ args }));
    try {
      expect((await ok("live_status")).connected).toBe(true);
      expect((await ok("live_find", { tag: "door" })).args).toEqual({ op: "find", tag: "door", limit: "20" });
      expect((await ok("live_find", { looking_at: true })).args.look).toBe("1");
      expect((await ok("live_spawn", { xml: '<voxbox size="1 1 1"/>', pos: [1, 2, 3] })).args).toMatchObject({ pos: "1.0000,2.0000,3.0000", src: expect.stringMatching(/^MOD\/live\/body_/) });
      const prefab = await ok("live_spawn", { mod, file: "prefab/two.xml" });
      expect(prefab.args.src).toBe("local-my-100%-mod:prefab/two.xml");
      expect(prefab.warning).toMatch(/1 were left out/);
      expect((await ok("live_move", { id: "1:5", move_by: [0, 1, 0] })).args).toEqual({ op: "move", id: "1:5", by: "0.0000,1.0000,0.0000" });
      expect((await ok("live_delete", { tag: "door", all: true })).args).toEqual({ op: "delete", tag: "door", all: "1" });
      await fails("live_delete", {}, /either id or tag/);
      expect((await ok("live_player")).args).toEqual({ op: "player" });
      expect((await ok("live_teleport", { pos: [1, 2, 3], yaw: 90 })).args).toEqual({ op: "teleport", pos: "1.0000,2.0000,3.0000", yaw: "90" });
      expect((await ok("live_teleport", { looking_at: true })).args).toEqual({ op: "teleport", look: "1" });
      await fails("live_teleport", {}, /Say where/);
      await fails("live_teleport", { tag: "a", pos: [0, 0, 0] }, /only one/);
      expect((await ok("live_action", { action: "kill" })).args).toEqual({ op: "act", action: "kill" });
      expect((await ok("live_action", { action: "shoot", tag: "door", projectile: "rocket" })).args).toEqual({ op: "act", action: "shoot", tag: "door", kind: "rocket", size: "1" });
      await fails("live_action", { action: "kill", tag: "door" }, /no target/);
      await fails("live_action", { action: "push", pos: [0, 0, 0] }, /id or tag/);
      await fails("live_action", { action: "explode", size: 9 }, /0.5 to 4/);
      expect((await ok("live_set_player", { god_mode: false, tool: "gun", ammo: 5 })).args).toEqual({ op: "set", god: "0", tool: "gun", ammo: "5" });
      await fails("live_set_player", {}, /at least one/);
      expect((await ok("live_walk", { forward: 1 })).args).toEqual({ op: "walk", forward: "1", right: "0", speed: "5", seconds: "2" });
      expect((await ok("live_walk", { tag: "door" })).args).toEqual({ op: "walk", tag: "door", speed: "5", seconds: "30" });
      await fails("live_walk", {}, /either a destination/);
      expect((await ok("live_drive", { drive: 1 })).args).toEqual({ op: "drive", drive: "1", steer: "0", handbrake: "0", seconds: "2" });
      await fails("live_move", { id: "1:5" }, /Give pos/);
      await fails("live_move", { tag: "a", all: true, pos: [0, 0, 0] }, /same place/);
      await fails("live_spawn", { xml: '<vox file="MOD/vox/a.vox"/>' }, /MOD\/ paths/);
      await fails("live_spawn", { mod, file: "main.xml" }, /not a prefab/);
    } finally {
      stop();
    }
  });

  it("exercised every tool", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).filter((n) => !called.has(n))).toEqual([]);
  });
});

const real = loadConfig();
const crater = real.gameDir && path.join(real.gameDir, "mods", "cratertown", "main.xml");
describe.skipIf(!crater || !fs.existsSync(crater))("on a copy of a large official level", () => {
  it("changes one line and nothing else", async () => {
    const before = fs.readFileSync(crater as string, "utf8");
    put(c.modsDir, "Crater/main.xml", before);
    const t = Date.now();
    const found = await ok("find_entities", { mod: "Crater", type: "vox", limit: 1, offset: 100 });
    await ok("transform_entity", { mod: "Crater", entity: { path: found.entities[0].path }, move_by: [0, 1, 0] });
    const after = fs.readFileSync(path.join(c.modsDir, "Crater/main.xml"), "utf8");
    const a = before.split("\n");
    const b = after.split("\n");
    expect(b.length).toBe(a.length);
    expect(a.filter((l, i) => l !== b[i])).toHaveLength(1);
    expect(Date.now() - t).toBeLessThan(5000);
  });
});
