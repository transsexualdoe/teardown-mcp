import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type Context, overwrite } from "./context.js";
import { ToolError, errorMessage } from "./errors.js";
import { LINK_FOLDER, LINK_INFO, LINK_LUA, LINK_VERSION } from "./live-mod.js";
import { type Mod, resolveInMod, resolveMod } from "./mods.js";
import { decode } from "./xml.js";

const POLL_MS = 50;
/** A command file older than this was left behind by a server that stopped. */
const ABANDONED_MS = 60_000;

/** The id the game gives a mod, used in its saved data and in `Spawn("<id>:<file>")`. */
export function gameModId(mod: Mod): string {
  const prefix = { own: "local", builtin: "builtin", workshop: "steam" }[mod.source];
  return `${prefix}-${mod.folder.toLowerCase().replace(/ /g, "-")}`;
}

function installed(ctx: Context): Mod | null {
  return fs.existsSync(path.join(ctx.config.modsDir, LINK_FOLDER, "main.lua")) ? resolveMod(ctx.config, LINK_FOLDER) : null;
}

const files = { "info.txt": LINK_INFO, "main.lua": LINK_LUA };

export function linkState(ctx: Context): "missing" | "outdated" | "current" {
  const mod = installed(ctx);
  if (!mod) return "missing";
  const same = fs.readFileSync(path.join(mod.root, "main.lua"), "utf8").replace(/\r\n/g, "\n") === LINK_LUA;
  return same ? "current" : "outdated";
}

export function installLink(ctx: Context): { state: string } {
  const root = path.join(ctx.config.modsDir, LINK_FOLDER);
  const before = linkState(ctx);
  if (before === "current") return { state: "already installed" };
  const info = path.join(root, "info.txt");
  if (fs.existsSync(root) && !(fs.existsSync(info) && fs.readFileSync(info, "utf8").includes("author = teardown-mcp")))
    throw new ToolError(`A mod folder named "${LINK_FOLDER}" exists that this server did not create, so it was left alone. Rename it first.`);
  fs.mkdirSync(path.join(root, "live"), { recursive: true });
  const mod = resolveMod(ctx.config, LINK_FOLDER);
  for (const [name, text] of Object.entries(files)) {
    const file = resolveInMod(mod, name);
    if (ctx.store.exists(file)) ctx.store.read(file);
    overwrite(ctx, file, text);
  }
  return { state: before === "missing" ? "installed" : "updated" };
}

/** The companion mod's saved data. The game owns this file; it is only ever read. */
function savedData(ctx: Context, mod: Mod): Record<string, string> {
  let text: string;
  try {
    text = fs.readFileSync(ctx.config.savegame, "utf8");
  } catch {
    return {};
  }
  const id = gameModId(mod);
  const start = text.indexOf(`<${id}>`);
  const end = text.indexOf(`</${id}>`, start);
  if (start < 0 || end < 0) return {};
  // The game puts a value in single quotes when it contains double quotes, as replies do.
  return Object.fromEntries([...text.slice(start, end).matchAll(/<(\w+) value=(?:"([^"]*)"|'([^']*)')\s*\/>/g)].map((m) => [m[1]!, decode(m[2] ?? m[3]!)]));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const encodeValue = (v: string) => [...Buffer.from(v)].map((b) => (/[\w.,:/-]/.test(String.fromCharCode(b)) && b < 128 ? String.fromCharCode(b) : `%${b.toString(16).padStart(2, "0")}`)).join("");

let lastDone = 0;
let queue: Promise<unknown> = Promise.resolve();

/** Send one command to the running level and wait for its reply. Commands run one at a time. */
export function sendLive(ctx: Context, op: string, args: Record<string, string | undefined>, spawnXml?: string): Promise<Record<string, unknown>> {
  const result = queue.then(() => send(ctx, op, args, spawnXml));
  queue = result.catch(() => {});
  return result;
}

async function send(ctx: Context, op: string, args: Record<string, string | undefined>, spawnXml?: string): Promise<Record<string, unknown>> {
  const mod = installed(ctx);
  if (!mod) throw new ToolError("The live link is not installed. Run live_setup first.");
  const dir = path.join(mod.root, "live");
  fs.mkdirSync(dir, { recursive: true });
  const id = Math.max(Number(savedData(ctx, mod).next) || 1, lastDone + 1);
  const file = path.join(dir, `cmd_${id}.xml`);
  const token = crypto.randomBytes(8).toString("hex");
  const temp = path.join(dir, `.${token}.tmp`);
  const body = path.join(dir, `body_${token}.xml`);
  const values: Record<string, string | undefined> = { ...args, op, token };
  if (spawnXml !== undefined) values.src = `MOD/live/${path.basename(body)}`;
  const tags = Object.entries(values).flatMap(([k, v]) => (v === undefined ? [] : [`${k}=${encodeValue(v)}`]));
  try {
    if (spawnXml !== undefined) fs.writeFileSync(body, spawnXml);
    fs.writeFileSync(temp, `<prefab version="2.3.0">\n\t<location tags="${tags.join(" ")}"/>\n</prefab>\n`);
    const old = fs.statSync(file, { throwIfNoEntry: false });
    if (old && Date.now() - old.mtimeMs > ABANDONED_MS) fs.rmSync(file, { force: true });
    try {
      // A link appears complete and in one step, and fails if another server already took this number.
      fs.linkSync(temp, file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new ToolError("Another command is still waiting for the game. Try again in a moment.");
      throw new ToolError(`Could not write the command: ${errorMessage(e)}`);
    }
    fs.rmSync(temp, { force: true });
    const deadline = Date.now() + ctx.config.liveTimeoutMs;
    try {
      while (Date.now() < deadline) {
        await sleep(POLL_MS);
        const raw = savedData(ctx, mod).reply;
        if (!raw?.includes(token)) continue;
        const { token: _, link, error, ...reply } = JSON.parse(raw) as Record<string, unknown>;
        lastDone = id;
        if (error) throw new ToolError(String(error));
        return link === LINK_VERSION ? reply : { ...reply, note: "The game is running another version of the companion mod. Run live_setup, then restart the level." };
      }
    } finally {
      fs.rmSync(file, { force: true });
    }
    const started = Number(savedData(ctx, mod).next) > id;
    throw new ToolError(
      started
        ? "The game picked up the command but sent no reply, so it may or may not have taken effect. Check with live_find."
        : `The game did not answer, and the command was withdrawn. Check that "${LINK_FOLDER}" is enabled in the Mod Manager, that a level is running and not paused, and that the level was started after enabling it.`,
    );
  } finally {
    fs.rmSync(temp, { force: true });
    fs.rmSync(body, { force: true });
  }
}
