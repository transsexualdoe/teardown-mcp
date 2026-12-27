import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { type Context, EDIT, READ, REPLACE, defineTool, openScene, vec3 } from "../context.js";
import { ToolError } from "../errors.js";
import { LINK_FOLDER } from "../live-mod.js";
import { gameModId, installLink, linkState, sendLive } from "../live.js";
import { parseXml, serializeNode, XmlElement } from "../xml.js";

const TEMPORARY = "Changes only the running level: it is gone after a restart, and scene files stay as they are.";
export const target = {
  id: z.string().regex(/^\d+:\d+$/).optional().describe("Object id from live_find or live_spawn. Valid until the level restarts."),
  tag: z.string().regex(/^[^\s=]+$/).optional().describe("Tag name, without a value."),
  all: z.boolean().default(false).describe("With tag: act on every match. Otherwise several matches are refused."),
};
export const join = (v?: number[]) => v?.map((n) => n.toFixed(4)).join(",");

function pick(a: { id?: string | undefined; tag?: string | undefined; all: boolean }): Record<string, string | undefined> {
  if ((a.id === undefined) === (a.tag === undefined)) throw new ToolError("Give either id or tag.");
  return { id: a.id, tag: a.tag, all: a.all ? "1" : undefined };
}

/** The game spawns only the first object of a prefab, so everything goes inside one group. */
export function spawnable(xml: string): string {
  const { root } = parseXml(`<group>${xml.replace(/^\ufeff?\s*<\?xml.*?\?>/, "")}</group>`);
  const top = root.children.filter((c) => c instanceof XmlElement);
  const only = top.length === 1 ? top[0]! : null;
  if (only?.tag === "scene") throw new ToolError("A whole scene cannot be spawned. Give one or more entities, or a prefab.");
  const parts = only?.tag === "prefab" ? only.children : root.children;
  if (!parts.some((c) => c instanceof XmlElement)) throw new ToolError("There is no entity in this XML.");
  return `<prefab version="2.3.0"><group>${parts.map(serializeNode).join("")}</group></prefab>\n`;
}

export function registerLiveTools(server: McpServer, ctx: Context): void {
  defineTool(server, "live_setup", {
    title: "Install the live link",
    description: `Install or update "${LINK_FOLDER}", a small companion mod that lets the other live_ tools change a level while it runs. The user must enable it once in the Mod Manager.`,
    input: {},
    annotations: EDIT,
  }, () => ({
    ...installLink(ctx),
    next_steps: `In Teardown, open the Mod Manager, enable "${LINK_FOLDER}" and start a level (restart it if one is running). Then use live_status.`,
  }));

  defineTool(server, "live_status", {
    title: "Check the live link",
    description: "Check whether a running level answers, which level it is and where the player stands.",
    input: {},
    annotations: READ,
  }, async () => {
    const companion_mod = linkState(ctx);
    if (companion_mod === "missing") return { connected: false, companion_mod, reason: "Run live_setup first." };
    try {
      return { connected: true, companion_mod, ...(await sendLive(ctx, "ping", {})) };
    } catch (e) {
      if (e instanceof ToolError) return { connected: false, companion_mod, reason: e.message };
      throw e;
    }
  });

  defineTool(server, "live_find", {
    title: "Find objects in the running level",
    description: "List objects in the running level, nearest to the player first, or the one the player is looking at. An object is a body with all its shapes, or a single shape of the static world. Names from the scene file do not exist in the game; use tags.",
    input: {
      tag: target.tag,
      looking_at: z.boolean().default(false).describe("Only the object under the player's crosshair."),
      limit: z.number().int().min(1).max(100).default(20),
    },
    annotations: READ,
  }, ({ tag, looking_at, limit }) => {
    if (tag !== undefined && looking_at) throw new ToolError("Use either tag or looking_at.");
    return sendLive(ctx, "find", { tag, look: looking_at ? "1" : undefined, limit: String(limit) });
  });

  defineTool(server, "live_spawn", {
    title: "Spawn into the running level",
    description: `Create objects in the running level from XML, or from a prefab file in a mod. ${TEMPORARY} In xml, use BUILT-IN/ assets or voxbox; MOD/ paths only work in a prefab file.`,
    input: {
      xml: z.string().max(200_000).optional().describe('Entities, such as <voxbox size="10 10 10" color="1 0 0" tags="box"/>. For something that falls, use <body dynamic="true"> around it.'),
      mod: z.string().optional().describe("Mod id that contains the prefab file."),
      file: z.string().optional().describe('Prefab file in that mod, such as "prefab/car.xml".'),
      pos: vec3.optional().describe("World position in metres; Y is up. Default: the surface the player is looking at."),
      rot: vec3.optional().describe("Rotation in degrees."),
    },
    annotations: EDIT,
  }, ({ xml, mod, file, pos, rot }) => {
    const place = { pos: join(pos), rot: join(rot) };
    if (xml !== undefined && mod === undefined && file === undefined) {
      if (/["']MOD\//.test(xml)) throw new ToolError("MOD/ paths do not work in xml, because it runs from the companion mod. Save it as a prefab in the mod and give mod and file.");
      return sendLive(ctx, "spawn", place, spawnable(xml));
    }
    if (xml !== undefined || mod === undefined || file === undefined) throw new ToolError("Give either xml, or mod and file.");
    const prefab = openScene(ctx, mod, file);
    const { root } = parseXml(ctx.store.peek(prefab));
    if (root.tag !== "prefab") throw new ToolError(`${prefab.rel} is a ${root.tag}, not a prefab.`);
    const dropped = root.children.filter((c) => c instanceof XmlElement).length - 1;
    const sent = sendLive(ctx, "spawn", { ...place, src: `${gameModId(prefab.mod)}:${prefab.rel}` });
    return dropped > 0 ? sent.then((r) => ({ ...r, warning: `The game spawns only the first entity of a prefab, so ${dropped} were left out. Put them in one group.` })) : sent;
  });

  defineTool(server, "live_move", {
    title: "Move objects in the running level",
    description: `Move or turn an object in the running level. ${TEMPORARY}`,
    input: {
      ...target,
      pos: vec3.optional().describe("New world position of the object's origin (its pos in live_find, not its center)."),
      move_by: vec3.optional().describe("Offset in metres."),
      rot: vec3.optional().describe("New world rotation in degrees."),
    },
    annotations: EDIT,
  }, (a) => {
    if (!a.pos && !a.move_by && !a.rot) throw new ToolError("Give pos, move_by or rot.");
    if (a.pos && a.move_by) throw new ToolError("Use either pos or move_by.");
    if (a.pos && a.all) throw new ToolError("pos would put every match in the same place. Use move_by with all.");
    return sendLive(ctx, "move", { ...pick(a), pos: join(a.pos), by: join(a.move_by), rot: join(a.rot) });
  });

  defineTool(server, "live_delete", {
    title: "Delete objects from the running level",
    description: `Delete an object from the running level. ${TEMPORARY} It cannot be undone except by restarting the level.`,
    input: target,
    annotations: REPLACE,
  }, (a) => sendLive(ctx, "delete", pick(a)));
}
