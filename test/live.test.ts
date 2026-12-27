import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import type { Context } from "../src/context.js";
import { checkLua } from "../src/lua.js";
import { LINK_FOLDER, LINK_LUA, LINK_VERSION } from "../src/live-mod.js";
import { gameModId, installLink, linkState, sendLive } from "../src/live.js";
import { FileStore } from "../src/store.js";
import { spawnable } from "../src/tools/live.js";
import { fakeGame, put, sandbox } from "./helpers.js";

const stops: (() => void)[] = [];
afterEach(() => stops.splice(0).forEach((s) => s()));
const start = (c: Config, reply: (a: Record<string, string>) => object) => stops.push(fakeGame(c, reply));
const context = (config: Config): Context => ({ config, store: new FileStore(config) });
const liveDir = (c: Config) => path.join(c.modsDir, LINK_FOLDER, "live");

describe("companion mod", () => {
  it("is valid Lua", () => expect(checkLua(LINK_LUA).error ?? null).toBeNull());
  it("installs, updates and leaves other people's folders alone", () => {
    const c = sandbox();
    expect(linkState(context(c))).toBe("missing");
    expect(installLink(context(c)).state).toBe("installed");
    expect(installLink(context(c)).state).toBe("already installed");
    put(c.modsDir, `${LINK_FOLDER}/main.lua`, "x = 1\n");
    expect(linkState(context(c))).toBe("outdated");
    expect(installLink(context(c)).state).toBe("updated");
    const other = sandbox({ [`mods/${LINK_FOLDER}/info.txt`]: "name = Mine\n" });
    expect(() => installLink(context(other))).toThrow(/did not create/);
  });
  it("uses the ids the game gives mods", () => {
    expect(gameModId({ source: "own", folder: "MCP Live Test" } as any)).toBe("local-mcp-live-test");
    expect(gameModId({ source: "workshop", folder: "123" } as any)).toBe("steam-123");
  });
});

describe("sending commands", () => {
  it("passes odd characters both ways and cleans up", async () => {
    const c = sandbox();
    installLink(context(c));
    let body = "";
    start(c, (a) => {
      if (a.src) body = fs.readFileSync(path.join(liveDir(c), path.basename(a.src)), "utf8");
      return { echo: a.text };
    });
    const text = `it's "50%" <a> & žluť = x`;
    expect(await sendLive(context(c), "t", { text }, "<prefab/>")).toEqual({ echo: text });
    expect(body).toBe("<prefab/>");
    expect(fs.readdirSync(liveDir(c))).toEqual([]);
  });
  it("runs simultaneous commands one at a time, each with its own reply", async () => {
    const c = sandbox();
    installLink(context(c));
    start(c, (a) => ({ n: a.n }));
    const r = await Promise.all([1, 2, 3, 4].map((n) => sendLive(context(c), "t", { n: String(n) })));
    expect(r.map((x) => x.n)).toEqual(["1", "2", "3", "4"]);
  });
  it("reports errors from the game and version differences", async () => {
    const c = sandbox();
    installLink(context(c));
    start(c, (a) => (a.op === "bad" ? { error: "no such object" } : { link: LINK_VERSION + 1 }));
    await expect(sendLive(context(c), "bad", {})).rejects.toThrow("no such object");
    expect((await sendLive(context(c), "ok", {})).note).toMatch(/live_setup/);
  });
  it("withdraws a command nobody answered", async () => {
    const c = sandbox();
    installLink(context(c));
    await expect(sendLive(context(c), "delete", { tag: "x" })).rejects.toThrow(/withdrawn/);
    expect(fs.readdirSync(liveDir(c))).toEqual([]);
  });
  it("does not overwrite another server's command, but clears an abandoned one", async () => {
    const c = sandbox();
    installLink(context(c));
    put(c.base, "savegame.xml", `<registry><local-claude-live-link><next value="900"/></local-claude-live-link></registry>`);
    const theirs = put(liveDir(c), "cmd_900.xml", "theirs");
    await expect(sendLive(context(c), "t", {})).rejects.toThrow(/Another command/);
    expect(fs.readFileSync(theirs, "utf8")).toBe("theirs");
    fs.utimesSync(theirs, new Date(0), new Date(0));
    await expect(sendLive(context(c), "t", {})).rejects.toThrow(/withdrawn/);
  });
});

describe("spawnable", () => {
  it("puts everything in one group, because the game spawns only the first entity", () => {
    const want = '<prefab version="2.3.0"><group><a x="1"/><b/></group></prefab>\n';
    expect(spawnable('<a x="1"/><b/>')).toBe(want);
    expect(spawnable('<?xml version="1.0"?><prefab version="2.3.0"><a x="1"/><b/></prefab>')).toBe(want);
  });
  it("refuses scenes, broken XML and nothing", () => {
    expect(() => spawnable("<scene/>")).toThrow(/whole scene/);
    expect(() => spawnable("<a>")).toThrow();
    expect(() => spawnable("hello")).toThrow(/no entity/);
  });
});
