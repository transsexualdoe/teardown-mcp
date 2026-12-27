import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { LINK_LUA } from "../src/live-mod.js";

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = createRequire(import.meta.url)("fengari");

/** A tiny stand-in for the game, so the companion mod's real Lua runs in tests. */
const GAME = String.raw`
math.atan2 = math.atan2 or function(y, x) return math.atan(y, x) end
math.pow = math.pow or function(a, b) return a ^ b end
function Vec(x, y, z) return { x or 0, y or 0, z or 0 } end
function VecAdd(a, b) return Vec(a[1] + b[1], a[2] + b[2], a[3] + b[3]) end
function VecSub(a, b) return Vec(a[1] - b[1], a[2] - b[2], a[3] - b[3]) end
function VecScale(a, s) return Vec(a[1] * s, a[2] * s, a[3] * s) end
function VecLength(a) return math.sqrt(a[1] ^ 2 + a[2] ^ 2 + a[3] ^ 2) end
function VecNormalize(a) local l = VecLength(a) return l == 0 and Vec() or VecScale(a, 1 / l) end
function VecLerp(a, b, t) return VecAdd(a, VecScale(VecSub(b, a), t)) end
function VecCopy(a) return Vec(a[1], a[2], a[3]) end
function QuatEuler(x, y, z) return { x, y, z } end
function GetQuatEuler(q) return q[1], q[2], q[3] end
function Transform(p, r) return { pos = p or Vec(), rot = r or QuatEuler(0, 0, 0) } end
-- Only yaw matters here.
function TransformToParentVec(t, v)
	local a = math.rad(t.rot[2])
	return Vec(v[1] * math.cos(a) + v[3] * math.sin(a), v[2], -v[1] * math.sin(a) + v[3] * math.cos(a))
end
log, saved, commands, files = {}, {}, {}, 1
player = { t = Transform(Vec(0, 0, 0)), pitch = 0, health = 1, vehicle = 0, vel = Vec(), tool = "sledge", params = {}, blocked = false }
ents = {
	[10] = { type = "body", tags = { crate = "" }, lo = Vec(4, 0, -1), hi = Vec(6, 2, 1), dynamic = true },
	[20] = { type = "vehicle", tags = { car = "" }, pos = Vec(0, 0, 8) },
	[21] = { type = "body", tags = {}, lo = Vec(-1, 0, 7), hi = Vec(1, 1, 9), dynamic = true, vehicle = 20 },
	[30] = { type = "location", tags = { home = "" }, pos = Vec(50, 5, 50) },
	[40] = { type = "shape", tags = {}, lo = Vec(0, 0, -11), hi = Vec(1, 3, -10), body = 1 },
}
local function note(...) log[#log + 1] = table.concat({ ... }, " ") end
local function v(p) return string.format("%.2f,%.2f,%.2f", p[1], p[2], p[3]) end
local function find(kind, tag)
	local out = {}
	for h, e in pairs(ents) do if e.type == kind and (tag == "" or e.tags[tag]) then out[#out + 1] = h end end
	table.sort(out) return out
end
function GetWorldBody() return 1 end
function GetEntityType(h) return ents[h] and ents[h].type or "" end
function IsHandleValid(h) return ents[h] ~= nil end
function GetShapeBody(h) return ents[h].body end
function GetBodyAnimator() return 0 end
function GetBodyBounds(h) return ents[h].lo, ents[h].hi end
GetShapeBounds = GetBodyBounds
function GetBodyTransform(h) return Transform(ents[h] and ents[h].lo) end
GetShapeWorldTransform = GetBodyTransform
function IsBodyDynamic(h) return ents[h].dynamic end
function GetBodyMass() return 100 end
function GetBodyVehicle(h) return ents[h] and ents[h].vehicle or 0 end
function ApplyBodyImpulse(h, p, i) note("impulse", h, v(i)) end
function FindShapes(t) return find("shape", t) end
function FindBodies(t) return find("body", t) end
function FindLocations(t) return find("location", t) end
function FindVehicles(t) return find("vehicle", t) end
function GetLocationTransform(h) return Transform(ents[h].pos, QuatEuler(0, 90, 0)) end
function GetVehicleTransform(h) return Transform(ents[h].pos) end
function GetVehicleHealth() return 1 end
function GetVehicleBody() return 21 end
function DriveVehicle(h, d, s, b) driven = { h, d, s, b } end
function GetPlayerTransform() return Transform(VecCopy(player.t.pos), player.t.rot) end
function SetPlayerTransform(t) if player.vehicle == 0 then player.t = t end end
function GetPlayerEyeTransform() return Transform(VecAdd(player.t.pos, Vec(0, 1.7, 0)), player.t.rot) end
function SetPlayerTransformWithPitch(t) if player.vehicle == 0 then player.t = Transform(t.pos, QuatEuler(0, t.rot[2], 0)) player.pitch = t.rot[1] end end
function GetPlayerHealth() return player.health end
function SetPlayerHealth(h) if h > 0 or not player.params.godMode then player.health = h end end
function GetPlayerVehicle() return player.vehicle end
function SetPlayerVehicle(x) player.leaving = x == 0 and player.vehicle ~= 0 if x ~= 0 then player.vehicle = x end end
function GetPlayerVelocity() return player.vel end
function SetPlayerVelocity(x) player.vel = x end
function IsPlayerGrounded() return true end
function RespawnPlayer() player.health = 1 player.t = Transform(Vec(1, 1, 1)) end
function SetPlayerParam(k, x) player.params[k] = x end
function SetPlayerWalkingSpeed(s) player.speed = s end
function SetTimeScale(s) player.scale = s end
function GetPlayerTool() return player.tool end
function SetPlayerTool(t) player.tool = t end
function ReleasePlayerGrab() note("release") end
tools = { sledge = {}, gun = { ammo = 3 } }
function ListKeys() return { "gun", "sledge" } end
function HasKey(k) return tools[k:match("^game%.tool%.(.+)$") or ""] ~= nil end
function IsToolEnabled(t) return tools[t].on ~= false end
function SetToolEnabled(t, on) tools[t].on = on end
function GetToolAmmo(t) return tools[t].ammo or 9999 end
function SetToolAmmo(t, n) tools[t].ammo = n end
function QueryRejectPlayer() end
function QueryRaycast(o, d) -- a wall ten metres north
	if d[3] >= -0.5 then return false, 0, Vec(), 0 end
	return true, (o[3] + 10) / -d[3], Vec(0, 0, 1), 40
end
function Shoot(o, d, k, s) note("shoot", v(d), k, s) end
function Explosion(p, s) note("explosion", v(p), s) end
function MakeHole(p, a, b, c) note("hole", v(p), a, b, c) return 5 end
function SpawnFire(p) note("fire", v(p)) end
function RemoveAabbFires(a, b) note("extinguish", v(a), v(b)) end
function Paint(p, r) note("paint", v(p), r) end
function GetInt(k) return saved[k] or 0 end
function SetInt(k, x) saved[k] = x end
function SetString(k, x) saved[k] = x end
function GetString() return "" end
function HasFile(f) return commands[tonumber(f:match("cmd_(%d+)"))] ~= nil end
function Spawn(f) current = commands[tonumber(f:match("cmd_(%d+)"))] return { 900 } end
local realTags = function(h) local o = {} for k in pairs(h == 900 and current or ents[h].tags) do o[#o + 1] = k end return o end
ListTags = realTags
function GetTagValue(h, k) return h == 900 and current[k] or ents[h].tags[k] end
function Delete() end
-- Physics: velocity moves the player unless blocked; leaving a vehicle takes one frame.
function frame(dt)
	server.tick(dt)
	if player.leaving then player.vehicle = 0 player.leaving = false
	elseif not player.blocked then player.t.pos = VecAdd(player.t.pos, VecScale(player.vel, dt)) end
end
server = {}
`;

function game() {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const run = (code: string) => {
    if (lauxlib.luaL_dostring(L, to_luastring(code)) !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  };
  const get = (expr: string): string => {
    run(`return tostring(${expr})`);
    const s = to_jsstring(lua.lua_tostring(L, -1));
    lua.lua_pop(L, 1);
    return s;
  };
  run(GAME);
  run(LINK_LUA.replace("#version 2", ""));
  run("server.init()");
  let id = 0;
  return {
    run,
    get,
    pos: () => get('string.format("%.1f %.1f %.1f", player.t.pos[1], player.t.pos[2], player.t.pos[3])'),
    frames: (n: number) => run(`for i = 1, ${n} do frame(1 / 60) end`),
    send(op: string, args: Record<string, string> = {}): any {
      id++;
      run(`commands[${id}] = { ${Object.entries({ ...args, op, token: "t" }).map(([k, x]) => `[${JSON.stringify(k)}] = ${JSON.stringify(x)}`).join(", ")} } for i = 1, 8 do frame(1 / 60) end`);
      return JSON.parse(get('saved["savegame.mod.reply"]'));
    },
  };
}

describe("teleport", () => {
  it("goes to a position, by an offset, to a marker, onto an object and to the crosshair", () => {
    const g = game();
    expect(g.send("teleport", { pos: "1,2,3", yaw: "90", pitch: "-10" })).toMatchObject({ from: [0, 0, 0], pos: [1, 2, 3] });
    expect([g.pos(), Number(g.get("player.t.rot[2]")), Number(g.get("player.pitch"))]).toEqual(["1.0 2.0 3.0", 90, -10]);
    g.send("teleport", { by: "0,1,0" });
    expect(g.pos()).toBe("1.0 3.0 3.0");
    g.send("teleport", { tag: "home" });
    expect(g.pos()).toBe("50.0 5.0 50.0");
    g.send("teleport", { tag: "crate", yaw: "0" });
    expect(g.pos()).toBe("5.0 2.1 0.0");
    g.send("teleport", { look: "1" });
    expect(g.pos()).toBe("5.0 3.8 -9.5");
  });
  it("leaves the vehicle first and still arrives", () => {
    const g = game();
    g.run("player.vehicle = 20");
    expect(g.send("teleport", { pos: "9,0,9" })).toMatchObject({ left_vehicle: true });
    expect([g.pos(), g.get("player.vehicle")]).toEqual(["9.0 0.0 9.0", "0"]);
  });
  it("explains what is wrong", () => {
    const g = game();
    expect(g.send("teleport", { tag: "nothing" }).error).toMatch(/nothing/);
    g.run("player.t.rot = QuatEuler(0, 180, 0)");
    expect(g.send("teleport", { look: "1" }).error).toMatch(/not looking/);
    g.run("player.health = 0");
    expect(g.send("teleport", { pos: "1,1,1" }).error).toMatch(/dead/);
  });
});

describe("actions", () => {
  it("kills, even in god mode, and respawns", () => {
    const g = game();
    g.send("set", { god: "1" });
    expect(g.send("act", { action: "kill" }).alive).toBe(false);
    g.frames(30);
    expect(g.get("player.health")).toMatch(/^0/);
    expect(g.send("act", { action: "respawn" }).alive).toBe(true);
  });
  it("uses weapons where the player looks or at a point", () => {
    const g = game();
    g.send("act", { action: "shoot", kind: "rocket", size: "1" });
    g.send("act", { action: "shoot", kind: "gun", size: "1", pos: "10,1.7,0" });
    g.send("act", { action: "explode", size: "2" });
    g.send("act", { action: "burn", pos: "1,1,1" });
    expect(g.get('table.concat(log, "|")')).toMatch(/^shoot 0\.00,0\.00,-1\.00 rocket 1(\.0)?\|shoot 1\.00,0\.00,0\.00 gun 1(\.0)?\|explosion 0\.00,1\.70,-10\.00 2(\.0)?\|fire 1\.00,1\.00,1\.00$/);
    expect(g.send("act", { action: "break", size: "1" }).voxels).toBe(5);
  });
  it("pushes loose objects only", () => {
    const g = game();
    g.send("act", { action: "push", tag: "crate", size: "3" });
    expect(g.get("log[1]")).toBe("impulse 10 0.00,0.00,-300.00");
    expect(g.send("act", { action: "push", size: "3" }).error).toMatch(/cannot be pushed/);
  });
  it("gets in and out of vehicles", () => {
    const g = game();
    expect(g.send("act", { action: "enter_vehicle", tag: "car" }).vehicle).toBe("1:20");
    g.send("act", { action: "exit_vehicle" });
    expect(g.get("player.vehicle")).toBe("0");
    expect(g.send("act", { action: "enter_vehicle", id: "1:20" }).vehicle).toBe("1:20");
    g.send("act", { action: "exit_vehicle" });
    expect(g.send("act", { action: "enter_vehicle", id: "1:21" }).vehicle).toBe("1:20");
    expect(g.send("act", { action: "enter_vehicle", id: "1:10" }).error).toMatch(/not a vehicle/);
    g.send("act", { action: "exit_vehicle" });
    expect(g.send("act", { action: "enter_vehicle" }).vehicle).toBe("1:20");
  });
});

describe("settings", () => {
  it("reports the player", () => {
    const r = game().send("player");
    expect(r).toMatchObject({ pos: [0, 0, 0], health: 1, alive: true, tool: "sledge", tools: [{ id: "gun", ammo: 3 }, { id: "sledge" }], looking_at: { id: "1:40", distance: 10 }, vehicles: [{ id: "1:20", distance: 8 }] });
    expect(r.vehicle).toBeUndefined();
  });
  it("keeps settings on every frame until they are switched off", () => {
    const g = game();
    g.send("set", { god: "1", fly: "1", speed: "20", time: "0.5" });
    g.run("player.params = {} player.speed = nil player.scale = nil");
    g.frames(1);
    expect(g.get('player.params.godMode and player.params.flyMode and player.speed == 20 and player.scale == 0.5')).toBe("true");
    g.send("set", { god: "0", fly: "0", speed: "0", time: "1" });
    g.run("player.speed = nil player.scale = nil");
    g.frames(1);
    expect(g.get("tostring(player.params.godMode) .. tostring(player.params.flyMode) .. tostring(player.speed) .. tostring(player.scale)")).toBe("falsefalsenilnil");
  });
  it("gives tools and ammo, and changes nothing when the tool is unknown", () => {
    const g = game();
    expect(g.send("set", { tool: "gun", ammo: "50" })).toMatchObject({ tool: "gun" });
    expect(g.get("tools.gun.ammo")).toMatch(/^50/);
    expect(g.send("set", { tool: "laser", health: "0.5" }).error).toMatch(/gun, sledge/);
    expect(g.get("player.health")).toBe("1");
  });
  it("turns to look at a point", () => {
    const g = game();
    g.send("set", { look_at: "-10,1.7,0" });
    expect(Number(g.get("player.t.rot[2]"))).toBeCloseTo(90);
    g.send("set", { look_at: "0,11.7,-10" });
    expect(Number(g.get("player.pitch"))).toBeCloseTo(45);
  });
});

describe("walking and driving", () => {
  it("walks to a place and stops there", () => {
    const g = game();
    expect(g.send("walk", { pos: "0,0,5", speed: "5", seconds: "10" }).activity).toMatchObject({ kind: "walk", state: "running" });
    g.frames(90);
    const r = g.send("player");
    expect(r.activity.state).toBe("arrived");
    expect(r.pos[2]).toBeGreaterThan(4);
    expect(r.pos[2]).toBeLessThan(5.6);
  });
  it("walks in a direction for a time, and notices when it is stuck", () => {
    const g = game();
    g.send("walk", { forward: "1", right: "0", speed: "5", seconds: "1" });
    g.frames(120);
    const r = g.send("player");
    expect(r.activity.state).toBe("time is up");
    expect(r.pos[2]).toBeCloseTo(-5, 0);
    g.run("player.blocked = true");
    g.send("walk", { pos: "0,0,50", speed: "5", seconds: "20" });
    g.frames(150);
    expect(g.send("player").activity.state).toBe("stuck");
  });
  it("drives for a time, then lets go", () => {
    const g = game();
    expect(g.send("drive", { drive: "1", steer: "0", seconds: "1" }).error).toMatch(/not in a vehicle/);
    g.run("player.vehicle = 20");
    g.send("drive", { drive: "1", steer: "-0.5", seconds: "1" });
    expect(g.get("driven[1] .. ' ' .. driven[2] + 0 .. ' ' .. driven[3]")).toMatch(/^20 1(\.0)? -0\.5$/);
    g.frames(90);
    g.run("driven = nil");
    g.frames(5);
    expect(g.get("driven")).toBe("nil");
    expect(g.send("act", { action: "stop" }).activity.state).toBe("time is up");
  });
});
