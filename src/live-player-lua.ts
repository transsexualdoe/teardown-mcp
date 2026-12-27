/** The player half of the companion mod: joined into main.lua, so it can use the locals defined there. */
export const PLAYER_LUA = String.raw`
-- Settings are applied on every tick, because the game forgets some of them after one frame.
local settings = {}
-- The walk or drive in progress, or the last one.
local activity

local function idOf(h)
	return session .. ":" .. h
end

local function dead()
	return GetPlayerHealth(0) <= 0
end

local function num(a)
	return a and tonumber(a) or nil
end

-- Yaw and pitch in degrees of a transform's forward direction.
local function heading(t)
	local f = TransformToParentVec(t, Vec(0, 0, -1))
	return math.deg(math.atan2(-f[1], -f[3])), math.deg(math.asin(math.max(-1, math.min(1, f[2]))))
end

local function place(pos, yaw, pitch)
	local t = GetPlayerTransform(0)
	if yaw or pitch then
		local y = heading(t)
		local _, p = heading(GetPlayerEyeTransform(0))
		SetPlayerTransformWithPitch(Transform(pos or t.pos, QuatEuler(pitch or p, yaw or y, 0)), 0)
	elseif pos then
		SetPlayerTransform(Transform(pos, t.rot), 0)
	end
end

local function flat(v)
	return Vec(v[1], 0, v[3])
end

local function distanceTo(p)
	return VecLength(VecSub(p, GetPlayerTransform(0).pos))
end

local function boundsOf(h)
	local kind = GetEntityType(h)
	if kind == "vehicle" then return GetBodyBounds(GetVehicleBody(h)) end
	if kind == "body" then return GetBodyBounds(h) end
	return GetShapeBounds(h)
end

local function centerOf(h)
	local lo, hi = boundsOf(h)
	return VecLerp(lo, hi, 0.5)
end

local function nearest(list, where)
	local best, bestDist
	for i = 1, #list do
		local d = distanceTo(where(list[i]))
		if not best or d < bestDist then best, bestDist = list[i], d end
	end
	return best
end

local function vehicleOf(h)
	local kind = GetEntityType(h)
	if kind == "vehicle" then return h end
	if kind == "shape" then h = GetShapeBody(h) end
	return GetBodyVehicle(h)
end

-- The nearest marker, or else the nearest object, that an id or tag names.
local function findPlace(a)
	if a.id then
		local list, err = targets(a)
		return list and list[1], err
	end
	local marks = FindLocations(a.tag, true)
	if #marks > 0 then return nearest(marks, function(h) return GetLocationTransform(h).pos end) end
	local things = collect(FindShapes(a.tag, true), FindBodies(a.tag, true))
	local vehicles = FindVehicles(a.tag, true)
	for i = 1, #vehicles do things[#things + 1] = vehicles[i] end
	if #things == 0 then return nil, "Nothing in the running level has the tag '" .. a.tag .. "'." end
	return nearest(things, centerOf)
end

local function pointOf(h)
	if GetEntityType(h) == "location" then return GetLocationTransform(h).pos end
	return centerOf(h)
end

-- The point an action is aimed at: a position, an object, or the surface under the crosshair.
local function aimPoint(a)
	if a.pos then return parseVec(a.pos) end
	if a.id or a.tag then
		local h, err = findPlace(a)
		return h and pointOf(h), err
	end
	local p = lookRay()
	if not p then return nil, "The player is not looking at a surface. Give a position." end
	return p
end

local function describeActivity()
	if not activity then return nil end
	return obj({ kind = activity.kind, state = activity.state, seconds_left = math.max(0, activity.left) })
end

local function playerState()
	local v = GetPlayerVehicle(0)
	return {
		pos = vec(GetPlayerTransform(0).pos),
		health = GetPlayerHealth(0),
		alive = not dead(),
		tool = GetPlayerTool(0),
		vehicle = v ~= 0 and idOf(v) or nil,
		activity = describeActivity(),
	}
end

local function finish(state)
	if activity and activity.state == "running" then
		activity.state = state
		if activity.kind == "walk" then SetPlayerVelocity(Vec(0, GetPlayerVelocity(0)[2], 0), 0) end
	end
end

function ops.player()
	local r = playerState()
	local t = GetPlayerTransform(0)
	r.yaw = heading(t)
	local _, pitch = heading(GetPlayerEyeTransform(0))
	r.pitch = pitch
	r.velocity = vec(GetPlayerVelocity(0))
	r.grounded = IsPlayerGrounded(0)
	r.settings = obj({ god_mode = settings.god or false, fly = settings.fly or false, walking_speed = settings.speed, time_scale = settings.time })
	local ids = ListKeys("game.tool")
	table.sort(ids)
	r.tools = {}
	for i = 1, #ids do
		local ammo = GetToolAmmo(ids[i], 0)
		-- The game uses 9999 for tools that do not run out.
		r.tools[i] = obj({ id = ids[i], ammo = ammo < 9999 and ammo or nil, locked = not IsToolEnabled(ids[i], 0) or nil })
	end
	local point, shape = lookRay()
	if point and shape ~= 0 then
		r.looking_at = describe(targetOf(shape))
		r.looking_at.distance = VecLength(VecSub(point, GetPlayerEyeTransform(0).pos))
		r.looking_at.point = vec(point)
	end
	local cars = {}
	local found = FindVehicles("", true)
	for i = 1, #found do
		local pos = GetVehicleTransform(found[i]).pos
		cars[i] = obj({ id = idOf(found[i]), tags = ListTags(found[i]), pos = vec(pos), distance = distanceTo(pos), health = GetVehicleHealth(found[i]) })
	end
	table.sort(cars, function(x, y) return x.distance < y.distance end)
	r.vehicles = {}
	for i = 1, math.min(5, #cars) do r.vehicles[i] = cars[i] end
	return r
end

function ops.teleport(a)
	if dead() then return nil, "The player is dead. Respawn first." end
	local from = GetPlayerTransform(0).pos
	local yaw, pitch = num(a.yaw), num(a.pitch)
	local pos = parseVec(a.pos)
	if a.by then
		pos = VecAdd(from, parseVec(a.by))
	elseif a.id or a.tag then
		local h, err = findPlace(a)
		if not h then return nil, err end
		if GetEntityType(h) == "location" then
			local t = GetLocationTransform(h)
			pos = t.pos
			yaw = yaw or (heading(t))
		else
			local _, hi = boundsOf(h)
			pos = centerOf(h)
			pos[2] = hi[2] + 0.1
		end
	elseif a.look then
		local point, _, normal = lookRay()
		if not point then return nil, "The player is not looking at a surface. Give a position." end
		-- The position is at the feet: stand on floors, keep clear of walls, fit under ceilings.
		pos = VecAdd(point, VecScale(normal, normal[2] > 0.5 and 0.1 or 0.5))
		if normal[2] < -0.5 then pos[2] = point[2] - 2 end
	end
	pos = pos or from
	finish("stopped")
	local function go(left)
		place(pos, yaw, pitch)
		return { from = vec(from), pos = vec(pos), left_vehicle = left }
	end
	if GetPlayerVehicle(0) == 0 then return go() end
	SetPlayerVehicle(0, 0)
	return function()
		if GetPlayerVehicle(0) == 0 then return go(true) end
	end, "The player could not leave the vehicle."
end

function ops.set(a)
	if a.tool and a.tool ~= "none" and not HasKey("game.tool." .. a.tool) then
		local ids = ListKeys("game.tool")
		table.sort(ids)
		return nil, "There is no tool '" .. a.tool .. "'. Tools: " .. table.concat(ids, ", ") .. "."
	end
	if dead() and (a.health or a.tool or a.look_at) then return nil, "The player is dead. Respawn first." end
	if a.look_at and GetPlayerVehicle(0) ~= 0 then return nil, "The player cannot be turned while in a vehicle." end
	if a.god then
		settings.god = a.god == "1" or nil
		SetPlayerParam("godMode", a.god == "1", 0)
	end
	if a.fly then
		settings.fly = a.fly == "1" or nil
		SetPlayerParam("flyMode", a.fly == "1", 0)
	end
	if a.speed then settings.speed = tonumber(a.speed) > 0 and tonumber(a.speed) or nil end
	if a.time then settings.time = tonumber(a.time) ~= 1 and tonumber(a.time) or nil end
	if a.health then SetPlayerHealth(tonumber(a.health), 0) end
	local tool = a.tool or GetPlayerTool(0)
	if a.tool and tool ~= "none" then SetToolEnabled(tool, true, 0) end
	if a.ammo then SetToolAmmo(tool, tonumber(a.ammo), 0) end
	if a.tool then SetPlayerTool(tool, 0) end
	if a.look_at then
		local d = VecSub(parseVec(a.look_at), GetPlayerEyeTransform(0).pos)
		place(nil, math.deg(math.atan2(-d[1], -d[3])), math.deg(math.atan2(d[2], VecLength(flat(d)))))
	end
	return playerState, "The game did not apply the settings."
end

local acts = {}

function acts.kill()
	settings.god = nil
	SetPlayerParam("godMode", false, 0)
	SetPlayerHealth(0, 0)
	return function() return dead() and playerState() or nil end, "The player is still alive. The level or another mod may protect them."
end

function acts.respawn()
	finish("stopped")
	RespawnPlayer(0)
	return function() return not dead() and playerState() or nil end, "The player did not respawn. The level may not allow it."
end

function acts.jump()
	if not IsPlayerGrounded(0) then return nil, "The player is not standing on the ground." end
	local v = GetPlayerVelocity(0)
	SetPlayerVelocity(Vec(v[1], 5, v[3]), 0)
	return playerState()
end

function acts.shoot(a, size)
	local eye = GetPlayerEyeTransform(0)
	local dir = TransformToParentVec(eye, Vec(0, 0, -1))
	if a.pos or a.id or a.tag then
		local p, err = aimPoint(a)
		if not p then return nil, err end
		dir = VecNormalize(VecSub(p, eye.pos))
	end
	-- Half a metre ahead, so the shot does not start inside the player.
	Shoot(VecAdd(eye.pos, VecScale(dir, 0.5)), dir, a.kind, size)
	return playerState()
end

-- Actions on one point in the world.
local function atPoint(effect)
	return function(a, size)
		local p, err = aimPoint(a)
		if not p then return nil, err end
		local r = playerState()
		r.at = vec(p)
		r.voxels = effect(p, size)
		return r
	end
end

acts.explode = atPoint(function(p, size) Explosion(p, size) end)
acts.burn = atPoint(function(p) SpawnFire(p) end)
acts["break"] = atPoint(function(p, size) return MakeHole(p, size, size, size) end)
acts.paint = atPoint(function(p, size) Paint(p, size, "spraycan") end)
acts.extinguish = atPoint(function(p, size)
	local r = Vec(size, size, size)
	RemoveAabbFires(VecSub(p, r), VecAdd(p, r))
end)

function acts.push(a, size)
	local list, err = targets(a)
	if not list then return nil, err end
	local h = list[1]
	if not isBody(h) or not IsBodyDynamic(h) then return nil, "That object is fixed in place and cannot be pushed." end
	local dir = TransformToParentVec(GetPlayerEyeTransform(0), Vec(0, 0, -1))
	ApplyBodyImpulse(h, centerOf(h), VecScale(dir, GetBodyMass(h) * size))
	return playerState()
end

function acts.enter_vehicle(a)
	if dead() then return nil, "The player is dead. Respawn first." end
	local v = 0
	if a.id then
		local list, err = targets(a)
		if not list then return nil, err end
		v = vehicleOf(list[1])
		if v == 0 then return nil, "That object is not a vehicle." end
	else
		if not a.tag then
			local _, shape = lookRay()
			if shape and shape ~= 0 then v = vehicleOf(shape) end
		end
		if v == 0 then v = nearest(FindVehicles(a.tag or "", true), function(h) return GetVehicleTransform(h).pos end) end
		if not v then return nil, a.tag and "No vehicle has the tag '" .. a.tag .. "'." or "There is no vehicle in this level." end
	end
	finish("stopped")
	SetPlayerVehicle(v, 0)
	return function() return GetPlayerVehicle(0) == v and playerState() or nil end, "The player could not get into the vehicle. It may be broken."
end

function acts.exit_vehicle()
	if GetPlayerVehicle(0) == 0 then return nil, "The player is not in a vehicle." end
	finish("stopped")
	SetPlayerVehicle(0, 0)
	return function() return GetPlayerVehicle(0) == 0 and playerState() or nil end, "The player could not leave the vehicle."
end

function acts.release()
	ReleasePlayerGrab(0)
	return playerState()
end

function acts.stop()
	finish("stopped")
	return playerState()
end

function ops.act(a)
	return acts[a.action](a, tonumber(a.size))
end

function ops.walk(a)
	if dead() then return nil, "The player is dead. Respawn first." end
	if GetPlayerVehicle(0) ~= 0 then return nil, "The player is in a vehicle. Drive, or leave it first." end
	local dest, err
	if a.pos or a.id or a.tag then
		dest, err = aimPoint(a)
		if not dest then return nil, err end
	end
	local start = GetPlayerTransform(0)
	local dir = not dest and VecNormalize(flat(TransformToParentVec(start, Vec(tonumber(a.right), 0, -tonumber(a.forward)))))
	activity = { kind = "walk", state = "running", left = tonumber(a.seconds), speed = tonumber(a.speed), dest = dest, dir = dir, mark = start.pos, since = 0 }
	return playerState()
end

function ops.drive(a)
	local v = GetPlayerVehicle(0)
	if v == 0 then return nil, "The player is not in a vehicle." end
	activity = { kind = "drive", state = "running", left = tonumber(a.seconds), vehicle = v, drive = tonumber(a.drive), steer = tonumber(a.steer), brake = a.handbrake == "1" }
	return playerState()
end

local steps = {}

function steps.walk(w, dt)
	if GetPlayerVehicle(0) ~= 0 then return "the player got into a vehicle" end
	local pos = GetPlayerTransform(0).pos
	local dir = w.dir
	if w.dest then
		local d = flat(VecSub(w.dest, pos))
		if VecLength(d) < math.max(0.5, w.speed * dt) then return "arrived" end
		dir = VecNormalize(d)
	end
	w.since = w.since + dt
	if w.since >= 1 then
		if VecLength(flat(VecSub(pos, w.mark))) < w.speed * 0.1 then return "stuck" end
		w.mark, w.since = pos, 0
	end
	SetPlayerVelocity(Vec(dir[1] * w.speed, GetPlayerVelocity(0)[2], dir[3] * w.speed), 0)
end

function steps.drive(d)
	if GetPlayerVehicle(0) ~= d.vehicle then return "the player left the vehicle" end
	DriveVehicle(d.vehicle, d.drive, d.steer, d.brake)
end

local function playerTick(dt)
	if settings.god then SetPlayerParam("godMode", true, 0) end
	if settings.fly then SetPlayerParam("flyMode", true, 0) end
	if settings.speed then SetPlayerWalkingSpeed(settings.speed, 0) end
	if settings.time then SetTimeScale(settings.time) end
	if activity and activity.state == "running" then
		activity.left = activity.left - dt
		local over = dead() and "the player died" or activity.left <= 0 and "time is up" or steps[activity.kind](activity, dt)
		if over then finish(over) end
	end
end
`;
