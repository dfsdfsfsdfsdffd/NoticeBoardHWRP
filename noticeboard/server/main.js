// NOTICE BOARD - ArcaneMP
//
// Players walk up to a notice board, press F, and read or pin notes.
// Each board has its own notes. One note per player per board.
// Notes take themselves down after 72 hours.
//
// Admins make boards with /noticeboard, two ways:
//   - Place a new board: spawns a Hogsmeade notice sign wherever you want it.
//   - Use an existing object: look at any sign, door or prop already in the world.
// Boards stay forever, even after restarts, until an admin removes them.
//
// Admin commands (in game):
//   /noticeboard          open the board manager
//   /noticeboard remove   remove the board you're standing next to

// ---------------- settings ----------------
// Everything you'd want to change is in config.json (made for you on first start).
// You can also manage admins from the server console:
//   noticeboard admin add <name>      noticeboard admin remove <name>
//   noticeboard admins                noticeboard reload

const fs = require("fs");
const CONFIG_FILE = "resources/noticeboard/config.json";
const DEFAULTS = {
  admins: [],                       // nicknames, Steam ids or Discord ids allowed to use /noticeboard
  staffKeys: ["admin", "staff"],    // or: any player another plugin marks with player.state.set("staff", true)
  everyoneIsAdmin: false,           // true = anyone can manage boards (only for testing!)
  noteHours: 72,                    // notes come down after this many hours
  maxNoteLength: 200,               // characters per note
  readRange: 300,                   // how close (cm) you need to be for the [F] Read prompt
  useGameSigns: false,              // true = every one of the game's own notice signs becomes a board by itself
};
let config = { ...DEFAULTS };

function loadConfig() {
  let fromFile = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) fromFile = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) || {};
  } catch (e) {
    console.error("[noticeboard] config.json has a mistake in it (" + e.message + "). Using defaults until it's fixed.");
  }
  config = { ...DEFAULTS, ...fromFile };
  if (!Array.isArray(config.admins)) config.admins = [];
  if (!Array.isArray(config.staffKeys)) config.staffKeys = [];
  if (!fs.existsSync(CONFIG_FILE)) saveConfig();
}
function saveConfig() {
  try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + "\n"); } catch (e) {}
}

// The sign used for boards admins place.
const MODEL = "/Game/Environment/Hogsmeade/Common/Meshes/Signs/SM_HM_Notice_Sign_Small.SM_HM_Notice_Sign_Small";
const PROMPT_HEIGHT = 130;   // where the prompt floats above a placed board (cm)
const MAX_NAME = 32;         // characters per board name
const lifetime = () => Math.max(1, Number(config.noteHours) || 72) * 60 * 60 * 1000;
const RANGE_NOW = () => Number(config.readRange) || 300;

// ------------------------------------------

const FILE = "resources/noticeboard/data.json";
const SIGN_MESH = "SM_HM_Notice_Sign_Small";
const RAD = Math.PI / 180;

// boards:   { id, name, kind: "placed" | "game" | "linked" | "spot", x, y, z, yaw }
//           placed = spawned by an admin, game = the game's own notice sign,
//           linked = tied by an admin to an object already in the world, spot = an old /setboard spot
// disabled: ids of game signs an admin removed, so they stay off
// posts:    { id, board, author, text, created }
let data = { boards: [], disabled: [], posts: [] };

// ---------- saving ----------
function load() {
  try { if (fs.existsSync(FILE)) data = JSON.parse(fs.readFileSync(FILE, "utf8")) || {}; } catch (e) { data = {}; }
  if (!Array.isArray(data.boards)) data.boards = [];
  if (!Array.isArray(data.disabled)) data.disabled = [];
  if (!Array.isArray(data.posts)) data.posts = [];

  // Older versions had one board set with /setboard. Keep it and its notes.
  if (data.board && !data.boards.some((b) => b.id === "hogsmeade")) {
    data.boards.push({ id: "hogsmeade", name: "Hogsmeade", kind: "spot", x: data.board.x, y: data.board.y, z: data.board.z + 80, yaw: 0 });
  }
  delete data.board;
  for (const b of data.boards) if (typeof b.name !== "string" || b.name === "[object Object]") b.name = "Notice Board";
  for (const p of data.posts) {
    if (!p.board) p.board = data.boards[0] ? data.boards[0].id : "hogsmeade";
    if (!p.created) p.created = Date.now();
  }
  expire();
  save();
}
function save() {
  try { fs.writeFileSync(FILE, JSON.stringify(data, null, 2)); } catch (e) { console.error("[noticeboard] could not save:", e.message); }
}

// Remove notes older than 72 hours. Returns true if anything was removed.
function expire() {
  const before = data.posts.length;
  const now = Date.now();
  data.posts = data.posts.filter((p) => now - p.created < lifetime());
  return data.posts.length !== before;
}

// ---------- helpers ----------
function isAdmin(player) {
  if (config.everyoneIsAdmin) return true;
  const list = config.admins.map((a) => String(a).toLowerCase());
  if ([player.nickname, player.steamId, player.discordId].some((v) => v && list.includes(String(v).toLowerCase()))) return true;
  // Staff marked by another plugin, e.g. player.state.set("staff", true)
  try { return config.staffKeys.some((k) => player.state && player.state.has(k) && !!player.state.get(k)); } catch (e) { return false; }
}
function parse(p) {
  if (typeof p !== "string") return p || {};
  try { return JSON.parse(p); } catch (e) { return {}; }
}
// player.emit only takes text, so payloads go as JSON.
function send(player, name, payload) { player.emit(name, JSON.stringify(payload)); }
function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }
function findBoard(id) { return data.boards.find((b) => b.id === id); }
function cleanName(s) { return String(s || "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME); }

// Where the [F] prompt sits for a board.
function anchor(b) {
  return b.kind === "placed" ? { x: b.x, y: b.y, z: b.z + PROMPT_HEIGHT } : { x: b.x, y: b.y, z: b.z };
}
function nearBoard(player, b, extra = 150) {
  return !!b && !!player.position && dist(player.position, anchor(b)) <= RANGE_NOW() + extra;
}
function nearestBoard(player, within) {
  let best = null, bestD = Infinity;
  for (const b of data.boards) {
    const d = dist(player.position, anchor(b));
    if (d < bestD) { best = b; bestD = d; }
  }
  return bestD <= within ? best : null;
}

// ---------- the sign objects for placed boards ----------
const handles = new Map(); // board id -> WorldObject
function key(b) { return "noticeboard:" + b.id; }
function spawn(b, collision = true) {
  if (b.kind !== "placed") return null;
  try {
    const obj = WorldObject.create(key(b), MODEL, { x: b.x, y: b.y, z: b.z, yaw: b.yaw || 0, collision, streamRange: 30000 });
    if (obj) handles.set(b.id, obj);
    return obj || null;
  } catch (e) {
    console.error("[noticeboard] could not spawn board " + b.id + ":", e.message);
    return null;
  }
}
function despawn(b) {
  handles.delete(b.id);
  shownYaw.delete(b.id);
  try { WorldObject.destroy(key(b)); } catch (e) {}
}
// Slide a board to its new spot while an admin drags it around.
// Moving glides it smoothly; turning it re-creates it with the new facing.
const shownYaw = new Map();
function moveObject(b) {
  shownYaw.set(b.id, b.yaw);
  return !!spawn(b, false); // re-creating under the same key moves it reliably on every version
}
function spawnAll() { for (const b of data.boards) spawn(b); }

// ---------- telling clients where the boards are ----------
function boardList() {
  return { range: RANGE_NOW(), gameSigns: !!config.useGameSigns, known: data.boards.filter((b) => b.sign).map((b) => b.sign).concat(data.disabled),
    boards: data.boards.map((b) => ({ id: b.id, name: b.name, ...anchor(b) })) };
}
function broadcastBoards() {
  const list = JSON.stringify(boardList());
  for (const p of PlayerManager.getAll()) p.emit("noticeboard:boards", list);
}
Events.onClient("noticeboard:hello", (player) => send(player, "noticeboard:boards", boardList()));
// Also send the boards as soon as a player's world is ready, so the [F] prompts always show up.
Events.on("worldReady", (player) => send(player, "noticeboard:boards", boardList()));
Events.on("loadingFinished", (player) => send(player, "noticeboard:boards", boardList()));

// A client found one of the game's own notice signs near them.
Events.onClient("noticeboard:found", (player, raw) => {
  if (!config.useGameSigns) return;
  const msg = parse(raw);
  const k = String(msg.key || "").slice(0, 300);
  const pos = { x: Number(msg.x), y: Number(msg.y), z: Number(msg.z) };
  if (!k || ![pos.x, pos.y, pos.z].every(Number.isFinite)) return;
  const id = "game:" + k;
  if (data.boards.some((b) => b.sign === id) || data.disabled.includes(id)) return;
  if (!player.position || dist(player.position, pos) > 6000) return; // they must actually be near it

  // An old /setboard spot on the same sign becomes this sign and keeps its notes.
  const spot = data.boards.find((b) => b.kind === "spot" && dist(b, pos) < 500);
  if (spot) {
    Object.assign(spot, { kind: "game", sign: id, x: pos.x, y: pos.y, z: pos.z });
  } else {
    const count = data.boards.filter((b) => b.kind === "game").length + 1;
    data.boards.push({ id, sign: id, name: "Hogsmeade Sign " + count, kind: "game", x: pos.x, y: pos.y, z: pos.z, yaw: 0 });
  }
  save();
  broadcastBoards();
  refreshAdmins();
});

// ---------- reading and pinning notes ----------
const viewers = new Map(); // player id -> board id

function postsFor(player, boardId) {
  const now = Date.now();
  return data.posts.filter((p) => p.board === boardId).reverse().map((p) => ({
    id: p.id,
    author: p.author,
    text: p.text,
    mine: p.author === player.nickname || isAdmin(player), // can take it down
    own: p.author === player.nickname,                     // wrote it
    left: Math.max(0, p.created + lifetime() - now),
  }));
}
function refreshViewers(boardId) {
  for (const player of PlayerManager.getAll()) {
    const viewing = viewers.get(player.id);
    if (!viewing || (boardId && viewing !== boardId)) continue;
    const b = findBoard(viewing);
    if (b && nearBoard(player, b)) send(player, "noticeboard:show", { board: b.name, posts: postsFor(player, b.id), refresh: true });
    else { viewers.delete(player.id); send(player, "noticeboard:hide", {}); }
  }
}

Events.onClient("noticeboard:open", (player, raw) => {
  const b = findBoard(parse(raw).board);
  if (!nearBoard(player, b)) return;
  if (expire()) save();
  viewers.set(player.id, b.id);
  send(player, "noticeboard:show", { board: b.name, posts: postsFor(player, b.id) });
});
Events.onClient("noticeboard:closed", (player) => viewers.delete(player.id));

Events.onClient("noticeboard:add", (player, raw) => {
  const b = findBoard(viewers.get(player.id));
  if (!nearBoard(player, b)) return;
  const text = String(parse(raw).text ?? "").trim().slice(0, Number(config.maxNoteLength) || 200);
  if (!text) return;
  expire();
  if (data.posts.some((p) => p.board === b.id && p.author === player.nickname)) {
    send(player, "noticeboard:error", "You already have a note on this board. Take it down to pin a new one.");
    return;
  }
  data.posts.push({ id: newId(), board: b.id, author: player.nickname, text, created: Date.now() });
  save();
  refreshViewers(b.id);
});

Events.onClient("noticeboard:remove", (player, raw) => {
  const b = findBoard(viewers.get(player.id));
  if (!nearBoard(player, b)) return;
  const i = data.posts.findIndex((p) => p.id === parse(raw).id && p.board === b.id);
  if (i === -1) return;
  if (data.posts[i].author !== player.nickname && !isAdmin(player)) return;
  data.posts.splice(i, 1);
  save();
  refreshViewers(b.id);
});

// ---------- the board manager (admins) ----------
const managers = new Set(); // players with the manager open
const placing = new Map();  // player id -> { id, isNew, before }

function adminList(player, extra) {
  const counts = {};
  for (const p of data.posts) counts[p.board] = (counts[p.board] || 0) + 1;
  return {
    boards: data.boards.map((b) => ({
      id: b.id, name: b.name, kind: b.kind, notes: counts[b.id] || 0,
      distance: player.position ? Math.round(dist(player.position, b) / 100) : null,
    })).sort((a, b) => (a.distance ?? 1e9) - (b.distance ?? 1e9)),
    disabled: data.disabled.length,
    open: !!config.everyoneIsAdmin,
    ...(extra || {}),
  };
}
function openManager(player, extra) {
  managers.add(player.id);
  send(player, "noticeboard:admin", adminList(player, { ...(extra || {}), show: true }));
}
function refreshAdmins() {
  for (const p of PlayerManager.getAll()) if (managers.has(p.id)) send(p, "noticeboard:admin", adminList(p));
}

function removeBoard(b) {
  if (b.kind === "placed") despawn(b);
  if (b.sign && b.sign.startsWith("game:") && !data.disabled.includes(b.sign)) data.disabled.push(b.sign); // keep the game's sign switched off
  data.boards = data.boards.filter((x) => x !== b);
  data.posts = data.posts.filter((p) => p.board !== b.id);
  for (const [pid, bid] of viewers) if (bid === b.id) viewers.delete(pid);
  save();
  broadcastBoards();
  refreshViewers();
  refreshAdmins();
}

function startPlacing(player, b, isNew) {
  placing.set(player.id, { id: b.id, isNew, before: { x: b.x, y: b.y, z: b.z, yaw: b.yaw } });
  spawn(b, false); // no collision while it's being moved, so it doesn't get in the way
  managers.delete(player.id);
  send(player, "noticeboard:place", { id: b.id, yaw: b.yaw || 0 });
}

function stopPlacing(player, keep) {
  const job = placing.get(player.id);
  if (!job) return;
  placing.delete(player.id);
  const b = findBoard(job.id);
  if (!b) return;
  if (keep) {
    spawn(b, true);
    save();
    broadcastBoards();
    console.log("[noticeboard] " + player.nickname + " placed board " + b.id + " at " + Math.round(b.x) + ", " + Math.round(b.y) + ", " + Math.round(b.z));
    openManager(player, { highlight: b.id, message: (job.isNew ? "Placed " : "Moved ") + b.name });
  } else if (job.isNew) {
    despawn(b);
    data.boards = data.boards.filter((x) => x !== b);
    openManager(player, { message: "Cancelled" });
  } else {
    Object.assign(b, job.before);
    spawn(b, true);
    openManager(player, { highlight: b.id, message: "Move cancelled" });
  }
}

Events.on("chatCommand", (player, message, command, args) => {
  if (String(command).toLowerCase() !== "noticeboard") return;
  if (!isAdmin(player)) { player.sendChat("Only staff can manage notice boards."); return; }
  const sub = String(args[0] || "").toLowerCase();

  if (sub === "remove") {
    const b = nearestBoard(player, 600);
    if (!b) { player.sendChat("Stand next to a notice board to remove it."); return; }
    removeBoard(b);
    player.sendChat("Removed notice board \"" + b.name + "\".");
    return;
  }
  if (sub === "help") {
    player.sendChat("/noticeboard opens the board manager. /noticeboard remove removes the board next to you.");
    return;
  }
  openManager(player);
});

Events.onClient("noticeboard:admin-closed", (player) => managers.delete(player.id));

Events.onClient("noticeboard:admin-action", (player, raw) => {
  if (!isAdmin(player)) return;
  const msg = parse(raw);
  const b = findBoard(msg.id);

  switch (msg.action) {
    case "new": {
      if (placing.has(player.id)) return;
      const p = player.position;
      const yaw = (player.location()?.yaw ?? 0);
      const board = { id: newId(), name: cleanName(msg.name) || "Notice Board " + (data.boards.length + 1), kind: "placed",
        x: p.x + Math.cos(yaw * RAD) * 200, y: p.y + Math.sin(yaw * RAD) * 200, z: p.z - 90, yaw: yaw + 180 };
      data.boards.push(board);
      startPlacing(player, board, true);
      return;
    }
    case "move":
      if (b && b.kind === "placed" && !placing.has(player.id)) startPlacing(player, b, false);
      return;
    case "goto":
      if (b) player.teleport(b.x - 150, b.y, b.z + 20, { snapToGround: true });
      return;
    case "rename":
      if (b && typeof msg.name === "string" && cleanName(msg.name)) {
        b.name = cleanName(msg.name); save(); broadcastBoards(); refreshViewers(b.id);
        send(player, "noticeboard:admin", adminList(player, { highlight: b.id, message: "Renamed to " + b.name }));
        return;
      }
      break;
    case "clear":
      if (b) { data.posts = data.posts.filter((p) => p.board !== b.id); save(); refreshViewers(b.id); }
      break;
    case "remove":
      if (b) { removeBoard(b); send(player, "noticeboard:admin", adminList(player, { message: "Removed " + b.name })); }
      return;
    case "restore-signs":
      data.disabled = [];
      save();
      broadcastBoards();
      break;
  }
  refreshAdmins();
});

// An admin tied a board to an object that's already in the world.
Events.onClient("noticeboard:link", (player, raw) => {
  if (!isAdmin(player)) return;
  const m = parse(raw);
  const pos = { x: Number(m.x), y: Number(m.y), z: Number(m.z) };
  if (![pos.x, pos.y, pos.z].every(Number.isFinite) || !player.position || dist(player.position, pos) > 3000) return;
  const sign = m.key ? "obj:" + String(m.key).slice(0, 300) : null;
  const taken = data.boards.find((b) => (sign && (b.sign === sign || b.sign === "game:" + m.key)) || dist(anchor(b), pos) < 100);
  if (taken) { openManager(player, { highlight: taken.id, message: "That's already a board: " + taken.name }); return; }
  const name = typeof m.name === "string" ? cleanName(m.name) : "";
  const b = { id: newId(), name: name || "Notice Board " + (data.boards.length + 1), kind: "linked", x: pos.x, y: pos.y, z: pos.z, yaw: 0 };
  if (sign) b.sign = sign;
  data.boards.push(b);
  save();
  broadcastBoards();
  openManager(player, { highlight: b.id, message: b.name + " is now a board" });
});

// While placing, the admin's client streams where the board should go (about 8 times a second).
const lastMove = new Map();
Events.onClient("noticeboard:place-move", (player, raw) => {
  const now = Date.now();
  if (now - (lastMove.get(player.id) || 0) < 110) return;
  lastMove.set(player.id, now);
  const job = placing.get(player.id);
  if (!job) return;
  const b = findBoard(job.id);
  const m = parse(raw);
  const pos = { x: Number(m.x), y: Number(m.y), z: Number(m.z) };
  const yaw = Number(m.yaw);
  if (!b || ![pos.x, pos.y, pos.z, yaw].every(Number.isFinite)) return;
  if (dist(player.position, pos) > 3000) return; // keep it near the admin
  Object.assign(b, pos, { yaw: Math.round(((yaw % 360) + 360) % 360) });
  moveObject(b);
});

Events.onClient("noticeboard:place-done", (player, raw) => {
  // The final spot comes with the click, so the board lands exactly where the guide was.
  const job = placing.get(player.id);
  const b = job && findBoard(job.id);
  const m = parse(raw);
  const pos = { x: Number(m.x), y: Number(m.y), z: Number(m.z) };
  if (b && [pos.x, pos.y, pos.z, Number(m.yaw)].every(Number.isFinite) && dist(player.position, pos) <= 3000) {
    Object.assign(b, pos, { yaw: Math.round(((Number(m.yaw) % 360) + 360) % 360) });
  }
  stopPlacing(player, true);
});
Events.onClient("noticeboard:pick-cancel", (player) => { if (isAdmin(player)) openManager(player, { message: "Cancelled" }); });
Events.onClient("noticeboard:place-cancel", (player) => stopPlacing(player, false));

Events.on("playerDisconnect", (player) => {
  viewers.delete(player.id);
  managers.delete(player.id);
  stopPlacing(player, false);
});

// ---------- server console: manage admins without editing files ----------
Events.on("consoleCommand", (command, args) => {
  if (String(command).toLowerCase() !== "noticeboard") return;
  const sub = String(args[0] || "").toLowerCase();
  const what = String(args[1] || "").toLowerCase();
  const name = args.slice(2).join(" ").trim();
  if (sub === "admin" && what === "add" && name) {
    if (!config.admins.some((a) => String(a).toLowerCase() === name.toLowerCase())) config.admins.push(name);
    saveConfig();
    console.log("[noticeboard] " + name + " is now a notice board admin.");
  } else if (sub === "admin" && what === "remove" && name) {
    config.admins = config.admins.filter((a) => String(a).toLowerCase() !== name.toLowerCase());
    saveConfig();
    console.log("[noticeboard] " + name + " is no longer a notice board admin.");
  } else if (sub === "admins") {
    console.log("[noticeboard] Admins: " + (config.admins.join(", ") || "(none)") +
      (config.staffKeys.length ? "  |  plus anyone with player state: " + config.staffKeys.join(", ") : "") +
      (config.everyoneIsAdmin ? "  |  everyoneIsAdmin is ON" : ""));
  } else if (sub === "reload") {
    loadConfig();
    broadcastBoards();
    console.log("[noticeboard] config.json reloaded.");
  } else {
    console.log("[noticeboard] Commands: noticeboard admin add <name> | noticeboard admin remove <name> | noticeboard admins | noticeboard reload");
  }
});

// ---------- start up ----------
Events.on("resourceStart", (name) => {
  if (name !== "noticeboard") return;
  loadConfig();
  load();
  spawnAll();
  broadcastBoards();
  if (config.everyoneIsAdmin) console.warn("[noticeboard] everyoneIsAdmin is on in config.json, so ANYONE can manage notice boards.");
  else if (!config.admins.length && !config.staffKeys.length) console.warn("[noticeboard] No admins yet. Type: noticeboard admin add <YourName>");
});

// Check for expired notes once a minute.
setInterval(() => {
  if (expire()) { save(); refreshViewers(); refreshAdmins(); }
}, 60 * 1000);
