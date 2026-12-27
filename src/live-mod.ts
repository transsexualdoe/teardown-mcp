import { PLAYER_LUA } from "./live-player-lua.js";

/**
 * The companion mod that runs inside the game. All live logic is here; the server only sends data.
 *
 * Game scripts have no network or file access, so commands arrive as numbered prefab files holding one
 * tagged location, and replies leave through the mod's saved data (see live.ts).
 */
export const LINK_FOLDER = "Claude Live Link";
export const LINK_VERSION = 2;

export const LINK_INFO = `name = ${LINK_FOLDER}
author = teardown-mcp
description = Lets the Teardown MCP server change the running level and control the player. Created and updated by the server.
tags = Tool
version = 2
`;

export const LINK_LUA = String.raw`#version 2
-- Created by teardown-mcp. live_setup replaces this file.
local LINK_VERSION = ${LINK_VERSION}
local PREFIX = "savegame.mod."
local nextId = 1
local session = 0
local wait = 0

local function round(n)
	return math.floor(n * 1000 + 0.5) / 1000
end

local ESCAPES = { ['"'] = '\\"', ["\\"] = "\\\\" }
local function quote(s)
	s = tostring(s):gsub('["\\]', ESCAPES)
	return '"' .. s:gsub("%c", " ") .. '"'
end

-- Tables with items are lists, or objects when marked with obj().
local OBJECT = {}
local function obj(t)
	return setmetatable(t, OBJECT)
end
local function encode(v)
	if type(v) == "table" then
		local out = {}
		if getmetatable(v) == OBJECT then
			for k, x in pairs(v) do out[#out + 1] = quote(k) .. ":" .. encode(x) end
			return "{" .. table.concat(out, ",") .. "}"
		end
		for i = 1, #v do out[i] = encode(v[i]) end
		return "[" .. table.concat(out, ",") .. "]"
	elseif type(v) == "number" then
		if v ~= v or v == math.huge or v == -math.huge then return "null" end
		return string.format("%.10g", round(v))
	elseif type(v) == "boolean" then
		return tostring(v)
	end
	return quote(v)
end

local function vec(v)
	return { v[1], v[2], v[3] }
end

local function parseVec(s)
	if not s then return nil end
	local x, y, z = s:match("^([^,]+),([^,]+),([^,]+)$")
	return Vec(tonumber(x), tonumber(y), tonumber(z))
end

-- What gets moved or deleted: a whole body, or a single shape when it belongs to the static world body.
local function targetOf(shape)
	local body = GetShapeBody(shape)
	if body == 0 or body == GetWorldBody() then return shape end
	return body
end

local function isBody(h)
	return GetEntityType(h) == "body"
end

local function isCharacter(h)
	return GetBodyAnimator(isBody(h) and h or GetShapeBody(h)) ~= 0
end

local function describe(h)
	local lo, hi, t
	if isBody(h) then
		lo, hi = GetBodyBounds(h)
		t = GetBodyTransform(h)
	else
		lo, hi = GetShapeBounds(h)
		t = GetShapeWorldTransform(h)
	end
	local tags = {}
	for _, tag in ipairs(ListTags(h)) do
		local value = GetTagValue(h, tag)
		tags[#tags + 1] = value ~= "" and (tag .. "=" .. value) or tag
	end
	local x, y, z = GetQuatEuler(t.rot)
	local center = VecLerp(lo, hi, 0.5)
	return obj({
		id = session .. ":" .. h,
		type = GetEntityType(h),
		dynamic = isBody(h) and IsBodyDynamic(h),
		tags = tags,
		pos = vec(t.pos),
		rot = { x, y, z },
		center = vec(center),
		size = vec(VecSub(hi, lo)),
		distance = VecLength(VecSub(center, GetPlayerTransform(0).pos)),
	})
end

local function describeAll(handles)
	local out = {}
	for i = 1, #handles do out[i] = describe(handles[i]) end
	return out
end

local function collect(shapes, bodies)
	local seen, out = {}, {}
	local function add(h)
		if h ~= 0 and h ~= GetWorldBody() and not seen[h] and not isCharacter(h) then
			seen[h] = true
			out[#out + 1] = h
		end
	end
	for i = 1, #shapes do add(targetOf(shapes[i])) end
	for i = 1, #bodies do add(bodies[i]) end
	return out
end

local function lookRay()
	local eye = GetPlayerEyeTransform(0)
	local dir = TransformToParentVec(eye, Vec(0, 0, -1))
	QueryRejectPlayer(0)
	local hit, dist, normal, shape = QueryRaycast(eye.pos, dir, 200)
	if not hit then return nil end
	return VecAdd(eye.pos, VecScale(dir, dist)), shape, normal
end

-- The objects a command points at, or nil and a reason.
local function targets(a)
	if a.id then
		local s, h = a.id:match("^(%d+):(%d+)$")
		if tonumber(s) ~= session then return nil, "That id is from before the level was started or restarted. Use live_find again." end
		h = tonumber(h)
		if not IsHandleValid(h) then return nil, "That object no longer exists. Use live_find again." end
		if GetEntityType(h) == "vehicle" then h = GetVehicleBody(h) end
		return { h }
	elseif a.tag then
		local found = collect(FindShapes(a.tag, true), FindBodies(a.tag, true))
		if #found == 0 then return nil, "Nothing in the running level has the tag '" .. a.tag .. "'." end
		if #found > 1 and a.all ~= "1" then
			return nil, #found .. " objects have the tag '" .. a.tag .. "'. Pick one by id with live_find, or set all."
		end
		return found
	end
	local _, shape = lookRay()
	if not shape or shape == 0 then return nil, "The player is not looking at an object." end
	return { targetOf(shape) }
end

local ops = {}

function ops.ping()
	return { level = GetString("game.levelpath"), player = vec(GetPlayerTransform(0).pos) }
end

function ops.find(a)
	local found
	if a.look == "1" then
		local err
		found, err = targets({})
		if not found then return nil, err end
	else
		found = collect(FindShapes(a.tag or "", true), FindBodies(a.tag or "", true))
	end
	local list = describeAll(found)
	table.sort(list, function(x, y) return x.distance < y.distance end)
	local out = {}
	for i = 1, math.min(#list, tonumber(a.limit)) do out[i] = list[i] end
	return { total = #list, objects = out }
end

function ops.spawn(a)
	local pos = parseVec(a.pos)
	if not pos then
		pos = lookRay()
		if not pos then return nil, "The player is not looking at a surface. Give a position." end
	end
	local r = parseVec(a.rot) or Vec()
	local made = Spawn(a.src, Transform(pos, QuatEuler(r[1], r[2], r[3])), true)
	if #made == 0 then return nil, "The game spawned nothing. Check the XML and that its files exist." end
	local shapes, bodies = {}, {}
	for i = 1, #made do
		local kind = GetEntityType(made[i])
		if kind == "shape" then shapes[#shapes + 1] = made[i] elseif kind == "body" then bodies[#bodies + 1] = made[i] end
	end
	return { entities = #made, pos = vec(pos), objects = describeAll(collect(shapes, bodies)) }
end

function ops.move(a)
	local list, err = targets(a)
	if not list then return nil, err end
	local pos, by, rot = parseVec(a.pos), parseVec(a.by), parseVec(a.rot)
	for i = 1, #list do
		local h = list[i]
		local body = isBody(h)
		local t = body and GetBodyTransform(h) or GetShapeWorldTransform(h)
		if pos then t.pos = pos end
		if by then t.pos = VecAdd(t.pos, by) end
		if rot then t.rot = QuatEuler(rot[1], rot[2], rot[3]) end
		if body then
			SetBodyTransform(h, t)
			if IsBodyDynamic(h) then
				SetBodyVelocity(h, Vec())
				SetBodyActive(h, true)
			end
		else
			SetShapeLocalTransform(h, TransformToLocalTransform(GetBodyTransform(GetShapeBody(h)), t))
		end
	end
	return { moved = #list, objects = describeAll(list) }
end

function ops.delete(a)
	local list, err = targets(a)
	if not list then return nil, err end
	local gone = describeAll(list)
	for i = 1, #list do Delete(list[i]) end
	return { deleted = #list, objects = gone }
end

${PLAYER_LUA}
local function commandFile(id)
	return "MOD/live/cmd_" .. id .. ".xml"
end

local function readCommand(id)
	local e = Spawn(commandFile(id), Transform(), true)
	local a = {}
	if #e == 0 then return a end
	for _, k in ipairs(ListTags(e[1])) do
		a[k] = GetTagValue(e[1], k):gsub("%%(%x%x)", function(h) return string.char(tonumber(h, 16)) end)
	end
	for i = 1, #e do Delete(e[i]) end
	return a
end

local function answer(token, result, err)
	local reply = obj(result or { error = err })
	reply.token = token
	reply.link = LINK_VERSION
	SetString(PREFIX .. "reply", encode(reply))
end

-- A command that needs the game to react first: checked every tick until it has a result.
local pending

local function checkPending(dt)
	local ok, result = pcall(pending.check)
	pending.left = pending.left - dt
	if ok and not result and pending.left > 0 then return end
	local p = pending
	pending = nil
	answer(p.token, ok and result or nil, ok and p.err or "Error in the companion mod: " .. tostring(result))
end

local function run(id)
	local token = ""
	local ok, result, err = pcall(function()
		local a = readCommand(id)
		token = a.token or ""
		if not ops[a.op] then return nil, "The companion mod does not know this command. Run live_setup, then restart the level." end
		return ops[a.op](a)
	end)
	if ok and type(result) == "function" then
		pending = { check = result, err = err, token = token, left = 1 }
		return
	end
	if not ok then result, err = nil, "Error in the companion mod: " .. tostring(result) end
	answer(token, result, err)
end

function server.init()
	session = GetInt(PREFIX .. "session") + 1
	SetInt(PREFIX .. "session", session)
	-- Commands sent while no level was running are skipped, not replayed.
	nextId = math.max(1, GetInt(PREFIX .. "next"))
	while HasFile(commandFile(nextId)) do nextId = nextId + 1 end
	SetInt(PREFIX .. "next", nextId)
end

function server.tick(dt)
	playerTick(dt)
	if pending then
		checkPending(dt)
		return
	end
	wait = wait - dt
	if wait > 0 then return end
	wait = 0.1
	if HasFile(commandFile(nextId)) then
		local id = nextId
		nextId = id + 1
		SetInt(PREFIX .. "next", nextId)
		run(id)
	end
end
`;
