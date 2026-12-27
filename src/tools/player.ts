import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { type Context, EDIT, READ, REPLACE, defineTool, vec3 } from "../context.js";
import { ToolError } from "../errors.js";
import { sendLive } from "../live.js";
import { join, target } from "./live.js";

const id = target.id.describe("Object or vehicle id from live_player or live_find.");
const tag = target.tag.describe("Tag of a marker (location), object or vehicle. If several match, the nearest is used.");
const degrees = z.number().min(-360).max(360);
const flag = (v?: boolean) => (v === undefined ? undefined : v ? "1" : "0");
const text = (v?: number) => v?.toString();

/** Size per action: default, lowest, highest and meaning. */
const SIZES: Record<string, [number, number, number, string]> = {
  shoot: [1, 0.1, 10, "strength"],
  explode: [1, 0.5, 4, "explosion size"],
  break: [1, 0.1, 10, "hole radius in metres"],
  paint: [1, 0.1, 5, "radius in metres"],
  extinguish: [3, 0.1, 50, "radius in metres"],
  push: [5, 0.1, 100, "speed in metres per second"],
};
const AIMED = ["shoot", "explode", "burn", "break", "paint", "extinguish"];
const TARGETED = [...AIMED, "push", "enter_vehicle"];
const ACTIONS = ["kill", "respawn", "jump", ...TARGETED, "exit_vehicle", "release", "stop"] as const;

function atMostOne(given: Record<string, unknown>): string[] {
  const names = Object.keys(given).filter((k) => given[k] !== undefined && given[k] !== false);
  if (names.length > 1) throw new ToolError(`Use only one of ${Object.keys(given).join(", ")}.`);
  return names;
}

export function registerPlayerTools(server: McpServer, ctx: Context): void {
  defineTool(server, "live_player", {
    title: "Look at the player",
    description: "The player in the running level: position, direction, health, tools and ammo, vehicle, what they look at, the nearest vehicles, active settings and the current walk or drive.",
    input: {},
    annotations: READ,
  }, () => sendLive(ctx, "player", {}));

  defineTool(server, "live_teleport", {
    title: "Teleport the player",
    description: "Move the player at once: to a position, by an offset, to a marker or onto an object, or to where they look. Give only yaw or pitch to turn on the spot. Leaves a vehicle first. It does not check that there is room at a given position.",
    input: {
      pos: vec3.optional().describe("World position of the feet, in metres; Y is up."),
      move_by: vec3.optional().describe("Offset in metres along the world axes."),
      id,
      tag,
      looking_at: z.boolean().default(false).describe("Go to the surface under the crosshair."),
      yaw: degrees.optional().describe("Direction in degrees: 0 is north (-Z), 90 is west (-X)."),
      pitch: z.number().min(-89).max(89).optional().describe("Degrees; up is positive."),
    },
    annotations: EDIT,
  }, ({ pos, move_by, id, tag, looking_at, yaw, pitch }) => {
    if (!atMostOne({ pos, move_by, id, tag, looking_at }).length && yaw === undefined && pitch === undefined)
      throw new ToolError("Say where to: pos, move_by, id, tag or looking_at. Or give yaw or pitch to turn.");
    return sendLive(ctx, "teleport", { pos: join(pos), by: join(move_by), id, tag, look: looking_at ? "1" : undefined, yaw: text(yaw), pitch: text(pitch) });
  });

  defineTool(server, "live_action", {
    title: "Make the player do something",
    description: `Do one thing in the running level.
kill, respawn, jump, release (let go of what is held), exit_vehicle, stop (end a walk or drive).
${AIMED.join(", ")}: at pos, id or tag, or else where the player looks. These act directly and use no ammo.
push: a loose object by id or tag, or else the one they look at, away from the player.
enter_vehicle: by id or tag, or else the one they look at, or the nearest.
Damage to the level lasts until it restarts.`,
    input: {
      action: z.enum(ACTIONS),
      pos: vec3.optional().describe("World position to aim at."),
      id,
      tag,
      size: z.number().optional().describe(Object.entries(SIZES).map(([k, [d, lo, hi, what]]) => `${k}: ${what}, ${lo} to ${hi}, default ${d}`).join("; ") + "."),
      projectile: z.enum(["bullet", "gun", "shotgun", "rocket"]).default("bullet").describe("For shoot."),
    },
    annotations: REPLACE,
  }, ({ action, pos, id, tag, size, projectile }) => {
    const aim = atMostOne({ pos, id, tag });
    if (aim.length && !TARGETED.includes(action)) throw new ToolError(`${action} takes no target.`);
    if (pos && !AIMED.includes(action)) throw new ToolError(`${action} needs an id or tag, not a position.`);
    const range = SIZES[action];
    if (size !== undefined && !range) throw new ToolError(`${action} has no size.`);
    if (size !== undefined && range && (size < range[1] || size > range[2])) throw new ToolError(`For ${action}, size (${range[3]}) must be from ${range[1]} to ${range[2]}.`);
    return sendLive(ctx, "act", { action, pos: join(pos), id, tag, size: text(size ?? range?.[0]), kind: action === "shoot" ? projectile : undefined });
  });

  defineTool(server, "live_set_player", {
    title: "Change the player's settings",
    description: "Set health, tool, ammo, view direction, god mode, flying, walking speed or game speed. The last four stay on until changed or the level restarts.",
    input: {
      health: z.number().min(0.01).max(1).optional().describe("From 0.01 to 1. To kill, use live_action."),
      tool: z.string().regex(/^[\w-]+$/).optional().describe('Tool id from live_player, such as "gun", or "none". It is unlocked if needed.'),
      ammo: z.number().int().min(0).max(9999).optional().describe("Ammo for that tool, or the one in hand. 9999 never runs out."),
      look_at: vec3.optional().describe("World position to look at."),
      god_mode: z.boolean().optional().describe("The player loses no health."),
      fly: z.boolean().optional(),
      walking_speed: z.number().min(0).max(100).optional().describe("Metres per second; the game's own is about 7. 0 means back to normal."),
      time_scale: z.number().min(0.05).max(2).optional().describe("1 is normal, 0.2 is slow motion."),
    },
    annotations: EDIT,
  }, (a) => {
    if (!Object.values(a).some((v) => v !== undefined)) throw new ToolError("Give at least one setting.");
    if (a.tool === "none" && a.ammo !== undefined) throw new ToolError('The tool "none" has no ammo.');
    return sendLive(ctx, "set", {
      health: text(a.health), tool: a.tool, ammo: text(a.ammo), look_at: join(a.look_at),
      god: flag(a.god_mode), fly: flag(a.fly), speed: text(a.walking_speed), time: text(a.time_scale),
    });
  });

  defineTool(server, "live_walk", {
    title: "Walk the player",
    description: "Walk in a straight line to a position, marker or object, or in a direction for some seconds. It does not find a way around obstacles. Returns at once; live_player shows whether it is running, arrived, stuck or out of time, and live_action stop ends it.",
    input: {
      pos: vec3.optional(),
      id,
      tag,
      forward: z.number().min(-1).max(1).optional().describe("Without a destination: 1 is forward, -1 back."),
      right: z.number().min(-1).max(1).optional().describe("Without a destination: 1 is right, -1 left."),
      speed: z.number().min(0.5).max(50).default(5).describe("Metres per second."),
      seconds: z.number().min(0.1).max(120).optional().describe("Longest time to walk. Default: 30 to a destination, 2 in a direction."),
    },
    annotations: EDIT,
  }, ({ pos, id, tag, forward, right, speed, seconds }) => {
    const there = atMostOne({ pos, id, tag }).length > 0;
    if (there === Boolean(forward || right)) throw new ToolError("Give either a destination (pos, id or tag) or a direction (forward, right).");
    const way = there ? { pos: join(pos), id, tag } : { forward: text(forward ?? 0), right: text(right ?? 0) };
    return sendLive(ctx, "walk", { ...way, speed: text(speed), seconds: text(seconds ?? (there ? 30 : 2)) });
  });

  defineTool(server, "live_drive", {
    title: "Drive the player's vehicle",
    description: "Hold the controls of the vehicle the player is in for some seconds. Use live_action enter_vehicle first. Returns at once; live_player shows where it got to, and live_action stop lets go.",
    input: {
      drive: z.number().min(-1).max(1).describe("1 is full speed ahead, -1 reverse."),
      steer: z.number().min(-1).max(1).default(0).describe("-1 is left, 1 is right."),
      handbrake: z.boolean().default(false),
      seconds: z.number().min(0.1).max(120).default(2),
    },
    annotations: EDIT,
  }, ({ drive, steer, handbrake, seconds }) => sendLive(ctx, "drive", { drive: text(drive), steer: text(steer), handbrake: flag(handbrake), seconds: text(seconds) }));
}
