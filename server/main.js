// NOTICE BOARD
// Uses the notice board that's already in Hogsmeade. Nothing is spawned.
//
// Setup (once): stand in front of the board and type /setboard
// Players walk up, press F, and the board opens. The + button pins a note.
//
// Admin commands:  /setboard    set the board to where you're standing
//                  /clearboard  remove every note
//
// Notes take themselves down after 72 hours.
// Each player can have one note up at a time. There's no limit on the board.

// Nicknames allowed to use /setboard, /clearboard and take down anyone's note.
// Leave empty to let anyone (fine for testing).
const ADMINS = [];

const RANGE = 300;       // how close (cm) you need to be to the board
const LIFETIME = 72 * 60 * 60 * 1000;  // notes expire after 72 hours
const MAX_LENGTH = 200;  // characters per note

const fs = require("fs");
const FILE = "resources/noticeboard/data.json";

let data = { board: null, posts: [] };

function load() {
  try { if (fs.existsSync(FILE)) data = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) {}
  if (!Array.isArray(data.posts)) data.posts = [];
  // Notes saved before expiry existed start their 72 hours now.
  for (const p of data.posts) if (!p.created) p.created = Date.now();
  expire();
  save();
}

// Remove notes older than 72 hours. Returns true if anything was removed.
function expire() {
  const before = data.posts.length;
  const now = Date.now();
  data.posts = data.posts.filter((p) => now - p.created < LIFETIME);
  return data.posts.length !== before;
}
function save() {
  try { fs.writeFileSync(FILE, JSON.stringify(data, null, 2)); } catch (e) {}
}

function isAdmin(player) {
  return ADMINS.length === 0 || ADMINS.includes(player.nickname);
}

function nearBoard(player) {
  if (!data.board) return false;
  const p = player.position;
  const b = data.board;
  return Math.hypot(p.x - b.x, p.y - b.y, p.z - b.z) <= RANGE + 100;
}

// The notes as this player sees them (mine = they can take it down).
function postsFor(player) {
  const now = Date.now();
  // Newest first, so fresh notes are on page one.
  return data.posts.slice().reverse().map((p) => ({
    id: p.id,
    author: p.author,
    text: p.text,
    mine: p.author === player.nickname || isAdmin(player),  // can take it down
    own: p.author === player.nickname,                       // wrote it
    left: Math.max(0, p.created + LIFETIME - now),  // ms until it comes down
  }));
}

// Payloads from clients may arrive as JSON text or as objects.
function parse(p) {
  if (typeof p !== "string") return p || {};
  try { return JSON.parse(p); } catch (e) { return {}; }
}

// Players who have the board open right now, so everyone sees new notes live.
const viewers = new Set();

function refreshViewers() {
  for (const player of PlayerManager.getAll()) {
    if (!viewers.has(player.id)) continue;
    if (nearBoard(player)) send(player, "noticeboard:show", postsFor(player));
    else viewers.delete(player.id);
  }
}

// player.emit only takes text, so payloads are sent as JSON.
function send(player, name, payload) {
  player.emit(name, JSON.stringify(payload));
}

function sendBoard(player) {
  send(player, "noticeboard:board", { board: data.board, range: RANGE });
}

// Client asks where the board is when it loads.
Events.onClient("noticeboard:hello", (player) => sendBoard(player));

Events.onClient("noticeboard:open", (player) => {
  if (!nearBoard(player)) return;
  if (expire()) save();
  viewers.add(player.id);
  send(player, "noticeboard:show", postsFor(player));
});

Events.onClient("noticeboard:closed", (player) => viewers.delete(player.id));
Events.on("playerDisconnect", (player) => viewers.delete(player.id));

Events.onClient("noticeboard:add", (player, raw) => {
  const payload = parse(raw);
  if (!nearBoard(player)) return;
  const text = String(payload?.text ?? "").trim().slice(0, MAX_LENGTH);
  if (!text) return;
  expire();
  if (data.posts.some((p) => p.author === player.nickname)) {
    send(player, "noticeboard:error", "You already have a note on the board. Take it down to pin a new one.");
    return;
  }
  data.posts.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), author: player.nickname, text, created: Date.now() });
  save();
  viewers.add(player.id);
  refreshViewers();
});

Events.onClient("noticeboard:remove", (player, raw) => {
  const payload = parse(raw);
  if (!nearBoard(player)) return;
  const i = data.posts.findIndex((p) => p.id === payload?.id);
  if (i === -1) return;
  if (data.posts[i].author !== player.nickname && !isAdmin(player)) return;
  data.posts.splice(i, 1);
  save();
  viewers.add(player.id);
  refreshViewers();
});

Events.on("chatCommand", (player, message, command) => {
  const cmd = command.toLowerCase();

  if (cmd === "setboard" && isAdmin(player)) {
    const p = player.position;
    data.board = { x: p.x, y: p.y, z: p.z };
    save();
    Events.emitAllClients("noticeboard:board", { board: data.board, range: RANGE });
    player.sendChat("Notice board set here.");
  }

  if (cmd === "clearboard" && isAdmin(player)) {
    data.posts = [];
    save();
    refreshViewers();
    player.sendChat("Notice board cleared.");
  }
});

Events.on("resourceStart", (name) => {
  if (name === "noticeboard") load();
});

// Check for expired notes once a minute.
setInterval(() => {
  if (expire()) { save(); refreshViewers(); }
}, 60 * 1000);
