-- WHAT THE OWNER HAS ON IN SYSTEM SETTINGS, SOUND, put into the output it is for (../../../../../../../README.md, "Sound").
--
-- The filters run inside the output's own node (PipeWire's `audioconvert.filter-graph.N`): there is no second output, the
-- volume keeps working on what comes out of them, and with nothing on the output is left as it was, to the bit. `ic os
-- sound set-effects` sets the three settings, which WirePlumber keeps and says here when they change.
--
-- - `intentic.sound.fuller` and `intentic.sound.even` are the filter of ../../../../../../../sound/finish.c.
-- - `intentic.sound.surround` makes headphones an output of eight channels, which programs then send all they have, and
--   plays each from its own place in the room of ../../../../../../../sound/room.py. A TV or a receiver on HDMI that takes
--   more than two channels is sent them. Every other output then plays all of them in the channels it has, which together
--   can be louder than it plays: it gets the limiter of that same filter.

cutils = require ("common-utils")
lutils = require ("linking-utils")
log = Log.open_topic ("s-intentic")

FULLER, EVEN, SURROUND = "intentic.sound.fuller", "intentic.sound.even", "intentic.sound.surround"
ROOM = "/usr/lib/os/programs/sound/room.wav"
-- In the order of a 7.1 output, with the channel of the room's file that its own ear hears, the other ear's, and which its
-- own is. The low-frequency one has no direction and goes to both.
SEATS = {
  { name = "FL", near = 0, far = 1, ear = "Left" }, { name = "FR", near = 0, far = 1, ear = "Right" },
  { name = "FC", near = 2, far = 2, ear = "Left" }, { name = "LFE" },
  { name = "RL", near = 5, far = 6, ear = "Left" }, { name = "RR", near = 5, far = 6, ear = "Right" },
  { name = "SL", near = 3, far = 4, ear = "Left" }, { name = "SR", near = 3, far = 4, ear = "Right" },
}

-- What each output has now, by its number.
applied = {}

function objects (kind)
  source = source or Plugin.find ("standard-event-source")
  return source:call ("get-object-manager", kind)
end

-- The socket of its device an output plays through: "speaker", "headphones", "headset", "hdmi", or nil.
function port_of (node, device)
  for p in device:iterate_params ("Route") do
    local route = cutils.parseParam (p, "Route")
    if route and route.direction == "Output" and tostring (route.device) == node.properties ["card.profile.device"] then
      for i, word in ipairs (route.info or {}) do
        if word == "port.type" then return route.info [i + 1] end
      end
    end
  end
end

-- "speakers" for the computer's own, "headphones", or "other": a TV, a receiver, speakers somebody chose for their sound.
function kind_of (node)
  local said = node.properties ["intentic.sound.kind"]
  if said then return said end
  local device = objects ("device"):lookup { Constraint { "bound-id", "=", node.properties ["device.id"] or -1, type = "gobject" } }
  if not device then return "other" end
  local form = device.properties ["device.form-factor"] or ""
  if form:find ("head") or form == "hands-free" then return "headphones" end
  if device.properties ["device.api"] == "bluez5" or form ~= "" and form ~= "internal" then return "other" end
  local port = port_of (node, device)
  if port == "headphones" or port == "headset" then return "headphones" end
  if port == "speaker" and device.properties ["device.bus"] ~= "usb" then return "speakers" end
  -- A stick with a socket in it, or a headset that is not called one. The base says the bus, and the form where the name of
  -- the thing has it (../../../../../../../base/udev.blood).
  if device.properties ["device.bus"] == "usb" and port ~= "hdmi" then return "headphones" end
  return "other"
end

function filter (fuller, even)
  return string.format ("{ type = ladspa name = finish plugin = finish label = finish control = { Fuller = %d Even = %d } }",
      fuller and 1 or 0, even and 1 or 0)
end

function link (from, to) return string.format ("{ output = \"%s\" input = \"%s\" }", from, to) end

function room (even)
  local nodes, links, inputs, at = {}, {}, {}, { Left = 0, Right = 0 }
  local function to_ear (from, ear)
    at [ear] = at [ear] + 1
    table.insert (links, link (from .. ":Out", ear .. ":In " .. at [ear]))
  end
  for _, seat in ipairs (SEATS) do
    table.insert (nodes, "{ type = builtin name = " .. seat.name .. " label = copy }")
    table.insert (inputs, "\"" .. seat.name .. ":In\"")
    for _, ear in ipairs { "Left", "Right" } do
      if seat.near then
        local name = seat.name .. ear
        table.insert (nodes, string.format (
            "{ type = builtin name = %s label = convolver config = { filename = \"%s\" channel = %d } }",
            name, ROOM, ear == seat.ear and seat.near or seat.far))
        table.insert (links, link (seat.name .. ":Out", name .. ":In"))
        to_ear (name, ear)
      else
        to_ear (seat.name, ear)
      end
    end
  end
  for _, ear in ipairs { "Left", "Right" } do
    -- The low-frequency channel is the fourth into each ear, and both get half of it.
    table.insert (nodes, "{ type = builtin name = " .. ear .. " label = mixer control = { \"Gain 4\" = 0.7 } }")
    table.insert (links, link (ear .. ":Out", "finish:In " .. ear))
  end
  table.insert (nodes, filter (false, even))
  return "{ nodes = [ " .. table.concat (nodes, " ") .. " ] links = [ " .. table.concat (links, " ") .. " ] inputs = [ "
      .. table.concat (inputs, " ") .. " ] outputs = [ \"finish:Out Left\" \"finish:Out Right\" ] }"
end

-- The filter of eight channels, for an output that has these. Nil where one of them is none of the eight.
function around (positions, even)
  local ins, outs = {}, {}
  for name in positions:gmatch ("%w+") do
    local known = false
    for _, seat in ipairs (SEATS) do known = known or seat.name == name end
    if not known then return nil end
    table.insert (ins, "\"finish:In " .. name .. "\"")
    table.insert (outs, "\"finish:Out " .. name .. "\"")
  end
  return string.format ("{ nodes = [ { type = ladspa name = finish plugin = finish label = finish-around control = { Even = %d } } ]"
      .. " inputs = [ %s ] outputs = [ %s ] }", even and 1 or 0, table.concat (ins, " "), table.concat (outs, " "))
end

-- By their places: not every output says how many it has. PipeWire would run a filter of two over each pair of more.
function own_channels (node)
  local _, places = (node.properties ["audio.position"] or ""):gsub ("%w+", "")
  return places > 0 and places or tonumber (node.properties ["audio.channels"]) or 2
end

-- What goes into this output now, or "" for nothing, and how many channels programs are told it has.
function wanted (node)
  local kind, own = kind_of (node), own_channels (node)
  local even, surround = Settings.get_boolean (EVEN), Settings.get_boolean (SURROUND)
  if kind == "headphones" and surround and own == 2 then return room (even), 8 end
  local fuller = kind == "speakers" and Settings.get_boolean (FULLER)
  if own == 2 and (fuller or even or surround) then return "{ nodes = [ " .. filter (fuller, even) .. " ] }", own end
  if own > 2 and (even or surround) then return around (node.properties ["audio.position"] or "?", even) or "", own end
  return "", own
end

function channels_of (item)
  local format = item:get_ports_format ()
  return format and format:parse ().properties.channels or 2
end

-- What plays into an output, or listens to it, is linked to the channels it has now. These go, and WirePlumber would go on
-- believing in the link and leave the program silent. So it is taken away first, and the program is linked as a new one is.
function unlink (item)
  for made in objects ("session-item"):iterate { type = "SiLink" } do
    local from, to = tonumber (made.properties ["out.item.id"]), tonumber (made.properties ["in.item.id"])
    if from == item.id or to == item.id then
      lutils:clear_flags (from == item.id and to or from)
      made:remove ()
    end
  end
end

function apply (node)
  local graph, channels = wanted (node)
  local before = applied [node.id] or { graph = "", channels = own_channels (node) }
  if graph == before.graph then return end
  applied [node.id] = { graph = graph, channels = channels }
  log:info (node, "sound: " .. (graph == "" and "nothing" or graph))
  -- What drives the card is told as well, has no use for it and writes "can't copy value" in the log. The filter is in.
  local function put ()
    node:set_params ("Props", Pod.Object {
      "Spa:Pod:Object:Param:Props", "Props",
      params = Pod.Struct { "audioconvert.filter-graph.0", graph },
    })
  end
  if channels == before.channels then return put () end
  local item = objects ("session-item"):lookup { Constraint { "node.id", "=", node ["bound-id"], type = "pw-global" } }
  if not item then return put () end
  local positions = { "Spa:Enum:AudioChannel" }
  if channels == 8 then for _, seat in ipairs (SEATS) do table.insert (positions, seat.name) end
  else table.insert (positions, "FL") table.insert (positions, "FR") end
  put ()
  unlink (item)
  item:set_ports_format (Pod.Object {
    "Spa:Pod:Object:Param:Format", "Format",
    mediaType = "audio", mediaSubtype = "raw", format = "F32P", rate = 48000, channels = channels,
    position = Pod.Array (positions),
  }, "dsp", function (_, e)
    if e then log:warning (node, "its channels could not be changed: " .. tostring (e)) end
    -- An output has none while they change, and one without is passed over when WirePlumber picks where sound goes: of
    -- headphones that had just been plugged in, one in ten was.
    source:call ("schedule-rescan", "default-nodes")
    source:call ("schedule-rescan", "linking")
  end)
end

function apply_all ()
  for node in objects ("node"):iterate { Constraint { "media.class", "=", "Audio/Sink" } } do apply (node) end
end

SimpleEventHook {
  name = "intentic/sound-of-an-output",
  after = "node/create-item",
  interests = {
    EventInterest {
      Constraint { "event.type", "=", "node-added" },
      Constraint { "media.class", "=", "Audio/Sink" },
      Constraint { "library.name", "=", "audioconvert/libspa-audioconvert", type = "pw" },
    },
  },
  execute = function (event) apply (event:get_subject ()) end,
}:register ()

SimpleEventHook {
  name = "intentic/sound-of-an-output-that-went",
  interests = {
    EventInterest {
      Constraint { "event.type", "=", "node-removed" },
      Constraint { "media.class", "=", "Audio/Sink" },
    },
  },
  execute = function (event) applied [event:get_subject ().id] = nil end,
}:register ()

-- Headphones going in or out of the socket: the same output, with something else to be done to it.
SimpleEventHook {
  name = "intentic/sound-of-another-socket",
  interests = {
    EventInterest {
      Constraint { "event.type", "=", "device-params-changed" },
      Constraint { "event.subject.param-id", "=", "Route" },
    },
  },
  execute = function (_) apply_all () end,
}:register ()

for _, setting in ipairs { FULLER, EVEN, SURROUND } do Settings.subscribe (setting, apply_all) end

-- ---- a TV or a receiver on HDMI that takes more than two channels

-- `hdmi-stereo`, `hdmi-surround` and `hdmi-surround71` are one socket, and each has its number behind it when there are more.
function widened (name, channels)
  local wide = channels >= 8 and "hdmi-surround71" or "hdmi-surround"
  return (name:gsub ("hdmi%-stereo", wide))
end

SimpleEventHook {
  name = "intentic/every-channel-over-hdmi",
  after = { "device/find-calling-profile", "device/find-stored-profile", "device/find-preferred-profile", "device/find-best-profile" },
  before = "device/apply-profile",
  interests = { EventInterest { Constraint { "event.type", "=", "select-profile" } } },
  execute = function (event)
    local device, chosen = event:get_subject (), event:get_data ("selected-profile")
    if not chosen or not Settings.get_boolean (SURROUND) or not chosen.name:find ("hdmi-stereo", 1, true) then return end
    local takes = 2
    for p in device:iterate_params ("EnumRoute") do
      local route = cutils.parseParam (p, "EnumRoute")
      if route and route.direction == "Output" and route.available ~= "no" and cutils.arrayContains (route.profiles or {}, chosen.index) then
        for i, word in ipairs (route.info or {}) do
          if word == "audio.channels.detected" then takes = tonumber (route.info [i + 1]) or takes end
        end
      end
    end
    if takes < 6 then return end
    for p in device:iterate_params ("EnumProfile") do
      local profile = cutils.parseParam (p, "EnumProfile")
      if profile and profile.available ~= "no" and profile.name == widened (chosen.name, takes) then
        log:info (device, "sound: all of its channels, " .. profile.name)
        event:set_data ("selected-profile", profile)
      end
    end
  end,
}:register ()

-- An output is called after its profile, and the owner chose it by that name. The same socket under its other name is what
-- was chosen.
SimpleEventHook {
  name = "intentic/the-same-output-by-its-other-name",
  after = "default-nodes/find-selected-default-node",
  before = "default-nodes/find-best-default-node",
  interests = { EventInterest { Constraint { "event.type", "=", "select-default-node" }, Constraint { "default-node.type", "=", "audio.sink" } } },
  execute = function (event)
    if (event:get_data ("selected-node-priority") or 0) >= 30000 then return end
    local metadata = objects ("metadata"):lookup { Constraint { "metadata.name", "=", "default" } }
    local chosen = metadata and metadata:find (0, "default.configured.audio.sink")
    local nodes = event:get_data ("available-nodes")
    if not chosen or not nodes then return end
    local function plain (name) return (name:gsub ("hdmi%-surround71", "hdmi-stereo"):gsub ("hdmi%-surround", "hdmi-stereo")) end
    local name = Json.Raw (chosen):parse ().name
    for _, node in ipairs (nodes:parse ()) do
      if node ["node.name"] ~= name and plain (node ["node.name"]) == plain (name) then
        event:set_data ("selected-node-priority", 30000)
        event:set_data ("selected-node", node ["node.name"])
      end
    end
  end,
}:register ()

Settings.subscribe (SURROUND, function ()
  for device in objects ("device"):iterate () do
    if device.properties ["device.api"] == "alsa" then source:call ("push-event", "select-profile", device, nil) end
  end
end)
