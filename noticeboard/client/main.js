// NOTICE BOARD - client
const BOARD_UI = "fw://resources/noticeboard/ui/index.html";
const ADMIN_UI = "fw://resources/noticeboard/ui/admin.html";
const PLACE_UI = "fw://resources/noticeboard/ui/place.html";
const SIGN_MESH = "SM_HM_Notice_Sign_Small";
const RAD = Math.PI / 180;

let boards = [];      // { id, name, x, y, z } - where each board's prompt sits
let range = 300;
let gameSigns = true;
let known = new Set(); // game signs the server already knows about (or has switched off)
let nearId = null;     // board whose prompt is showing
let boardView = null;
let adminView = null;
let placeView = null;
let placing = null;    // the board an admin is placing right now
let picking = null;    // set while an admin picks an object to turn into a board

// The server sends payloads as JSON text.
function parse(p) {
  if (typeof p !== "string") return p || {};
  try { return JSON.parse(p); } catch (e) { return {}; }
}

// Ask the server for the boards. Keep asking until it answers: right after joining,
// the server may not have finished setting the player up yet.
let gotBoards = false;
function hello() { if (!gotBoards) Events.emitServer("noticeboard:hello"); }
hello();
const helloTimer = setInterval(() => { if (gotBoards) clearInterval(helloTimer); else hello(); }, 2000);

Events.on("noticeboard:boards", (raw) => {
  gotBoards = true;
  const info = parse(raw);
  boards = Array.isArray(info.boards) ? info.boards : [];
  range = info.range || 300;
  gameSigns = info.gameSigns !== false;
  known = new Set(info.known || []);
});

// ---------- the [F] Read prompt ----------
function nearestBoard() {
  const pos = LocalPlayer.getPosition();
  if (!pos) return null;
  let best = null, bestD = range;
  for (const b of boards) {
    const d = Math.hypot(pos.x - b.x, pos.y - b.y, pos.z - b.z);
    if (d <= bestD) { best = b; bestD = d; }
  }
  return best;
}

setInterval(() => {
  const busy = boardView !== null || adminView !== null || placing !== null || picking !== null;
  const b = busy ? null : nearestBoard();
  const id = b ? b.id : null;
  if (id !== nearId) {
    Hud.hidePrompt();
    if (b) Hud.showPrompt(Key.getLabel("f"), "Read", b.x, b.y, b.z);
    nearId = id;
  }
}, 200);

Key.bind("f", () => {
  if (nearId && boardView === null && placing === null) Events.emitServer("noticeboard:open", { board: nearId });
});

// ---------- finding the game's own notice signs ----------
// Each one becomes a board the first time someone walks near it.
setInterval(() => {
  if (!gameSigns || typeof LevelObjects === "undefined" || !LevelObjects.near) return;
  let found = [];
  try { found = LevelObjects.near({ radius: 4000, instances: true, limit: 300 }); } catch (e) { return; }
  for (const o of found) {
    if (!o || !o.mesh || o.mesh.indexOf(SIGN_MESH) === -1) continue;
    const id = "game:" + o.key;
    if (known.has(id)) continue;
    const c = (o.bounds && o.bounds.center) || o.position;
    if (!c) continue;
    const top = o.bounds && o.bounds.extent ? c.z + o.bounds.extent.z * 0.4 : c.z + 100;
    known.add(id);
    Events.emitServer("noticeboard:found", { key: o.key, x: c.x, y: c.y, z: top });
  }
}, 3000);

// ---------- reading the board ----------
Events.on("noticeboard:show", (raw) => {
  const info = parse(raw);
  const posts = info.posts || [];
  if (info.refresh && boardView === null) return; // a live update for a board you already closed
  if (boardView !== null) {
    Web.emit(boardView, "board:posts", posts);
    Web.emit(boardView, "board:name", info.board || "");
    return;
  }
  Hud.hidePrompt();
  nearId = null;
  const view = Web.createView(BOARD_UI, { focus: true });
  boardView = view;
  Web.on(view, "board:ready", () => {
    Web.emit(view, "board:name", info.board || "");
    Web.emit(view, "board:posts", posts);
  });
  Web.on(view, "board:add", (msg) => Events.emitServer("noticeboard:add", { text: String(msg.text) }));
  Web.on(view, "board:remove", (msg) => Events.emitServer("noticeboard:remove", { id: msg.id }));
  Web.on(view, "board:close", closeBoard);
});
Events.on("noticeboard:hide", closeBoard);
Events.on("noticeboard:error", (raw) => {
  if (boardView !== null) Web.emit(boardView, "board:error", parse(raw));
});
function closeBoard() {
  if (boardView === null) return;
  Web.destroyView(boardView);
  boardView = null;
  Events.emitServer("noticeboard:closed");
}

// ---------- board manager (admins) ----------
Events.on("noticeboard:admin", (raw) => {
  const list = parse(raw);
  if (adminView !== null) { Web.emit(adminView, "admin:list", list); return; }
  if (!list.show) return; // an update for a manager you already closed
  if (placing) return;
  Hud.hidePrompt();
  nearId = null;
  const view = Web.createView(ADMIN_UI, { focus: true });
  adminView = view;
  Web.on(view, "admin:ready", () => Web.emit(view, "admin:list", list));
  Web.on(view, "admin:action", (msg) => {
    Events.emitServer("noticeboard:admin-action", msg);
    if (msg.action === "new" || msg.action === "move" || msg.action === "goto") closeAdmin();
    if (msg.action === "link") { closeAdmin(); startPicking(); }
  });
  Web.on(view, "admin:close", closeAdmin);
});
function closeAdmin() {
  if (adminView === null) return;
  Web.destroyView(adminView);
  adminView = null;
  Events.emitServer("noticeboard:admin-closed");
}

// ---------- placing a board ----------
// Look where it goes, scroll to turn it, left click to place, right click to cancel.
// It stands on the ground facing you, or sits flat on a wall. (Left/Right arrows also turn it.)
// Your character stands still meanwhile so clicks don't cast spells. The camera still turns.
const REACH = 1500;   // how far away you can place a board (cm)
const GOLD = { r: 0.85, g: 0.66, b: 0.32 };
const RED = { r: 0.9, g: 0.2, b: 0.2 };

Events.on("noticeboard:place", (raw) => {
  const info = parse(raw);
  closeAdmin();
  closeBoard();
  placing = {
    id: info.id, moving: !!info.moving,
    offset: 0, auto: true, frozen: 0,  // facing: follows you until you turn it yourself
    lift: 0, wallSnap: true,
    sent: 0, last: null, spot: null, status: "",
  };
  holdPlayer(true);
  openBar("place");
});

// The hint bar at the bottom of the screen ("place" or "pick" mode).
function openBar(mode) {
  if (placeView !== null) Web.destroyView(placeView);
  const view = Web.createView(PLACE_UI, { focus: false, zIndex: 5 });
  placeView = view;
  Web.on(view, "bar:ready", () => Web.emit(view, "bar:mode", { mode, wheel: wheelWorks }));
}
function barStatus(status) {
  if (placeView !== null) Web.emit(placeView, "bar:status", status);
}

// What the camera is pointing at, up to REACH away.
function lookTrace(options) {
  const view = Camera.capture();
  if (!view || typeof World === "undefined" || !World.lineTrace) return null;
  const pitch = view.rotation.pitch * RAD, yaw = view.rotation.yaw * RAD;
  const start = view.position;
  const end = {
    x: start.x + Math.cos(pitch) * Math.cos(yaw) * REACH,
    y: start.y + Math.cos(pitch) * Math.sin(yaw) * REACH,
    z: start.z + Math.sin(pitch) * REACH,
  };
  try { return World.lineTrace(start, end, options); } catch (e) { return null; }
}

function wrap(deg) { return ((Math.round(deg) % 360) + 360) % 360; }

// ---------- drawing guides in the world (only you see them) ----------
const hasShapes = () => typeof Shapes !== "undefined" && Shapes.create;
function shape(key, def) { if (hasShapes()) { try { Shapes.create("nb:" + key, def); } catch (e) {} } }
function clearShapes() { if (hasShapes()) { try { Shapes.destroyAll(); } catch (e) {} } }

function drawPlacement(spot, ok, onWall) {
  const color = ok ? GOLD : RED;
  const fy = spot.yaw * RAD;
  shape("ring", { type: "ring", center: { x: spot.x, y: spot.y, z: spot.z + 2 }, radius: 55, thickness: 3,
    color: { ...color, a: 0.9 }, fill: { ...color, a: 0.12 }, ground: !onWall });
  shape("arrow", { type: "line", thickness: 4, color: { ...color, a: 0.95 },
    from: { x: spot.x, y: spot.y, z: spot.z + 4 },
    to: { x: spot.x + Math.cos(fy) * 110, y: spot.y + Math.sin(fy) * 110, z: spot.z + 4 } });
}

// ---------- turning ----------
function turn(step) {
  if (!placing) return;
  if (placing.auto && !placing.onWall) { placing.frozen = placing.base; placing.auto = false; } // stop following your view
  placing.offset += step;
}
let wheelWorks = false;
function bindWheel(name, dir) {
  try {
    Key.bind(name, () => turn(dir * 15));
    wheelWorks = true;
  } catch (e) {
    console.log("[noticeboard] mouse wheel binding not available on this ArcaneMP version: " + e.message);
  }
}
bindWheel("wheelup", 1);
bindWheel("wheeldown", -1);
function tryBind(key, fn) { try { Key.bind(key, fn); } catch (e) {} }

setInterval(() => {
  if (!placing) return;
  if (Key.isDown("left")) turn(-3);
  if (Key.isDown("right")) turn(3);

  const view = Camera.capture();
  const hit = lookTrace({ objectTypes: ["worldStatic"] });
  if (!view || !hit || !hit.location) {
    placing.spot = null;
    if (placing.last) drawPlacement(placing.last, false, false);
    sendStatus({ ok: false });
    return;
  }

  const n = hit.normal || { x: 0, y: 0, z: 1 };
  const onWall = placing.wallSnap && Math.abs(n.z) < 0.5;
  placing.onWall = onWall;
  placing.base = view.rotation.yaw + 180; // facing you
  let x = hit.location.x, y = hit.location.y, z = hit.location.z;
  let yaw;
  if (onWall) {
    yaw = Math.atan2(n.y, n.x) / RAD + placing.offset; // flat against the wall, facing out
    x += n.x * 4; y += n.y * 4;
  } else {
    yaw = (placing.auto ? placing.base : placing.frozen) + placing.offset;
  }
  const spot = { x, y, z: z + placing.lift, yaw: wrap(yaw) };
  placing.spot = spot;
  drawPlacement(spot, true, onWall);

  sendStatus({ ok: true });

  const now = Date.now();
  const l = placing.last;
  const changed = !l || Math.abs(l.x - spot.x) > 2 || Math.abs(l.y - spot.y) > 2 || Math.abs(l.z - spot.z) > 2 || l.yaw !== spot.yaw;
  if (changed && now - placing.sent >= 120) {
    placing.sent = now;
    placing.last = spot;
    Events.emitServer("noticeboard:place-move", spot);
  }
}, 30);

let lastStatus = "";
function sendStatus(s) {
  const text = JSON.stringify(s);
  if (text === lastStatus) return;
  lastStatus = text;
  barStatus(s);
}

function confirm() {
  if (placing) {
    if (!placing.spot) return; // nowhere valid yet
    Events.emitServer("noticeboard:place-move", placing.spot);
    Events.emitServer("noticeboard:place-done", placing.spot);
    endPlacing();
  } else if (picking) {
    finishPicking();
  }
}
function cancel() {
  if (!placing && !picking) return;
  Events.emitServer(placing ? "noticeboard:place-cancel" : "noticeboard:pick-cancel");
  endPlacing();
}
tryBind("mouse1", confirm);
tryBind("enter", confirm);
tryBind("mouse2", cancel);
tryBind("backspace", cancel);

// Stand the character still while placing, so clicks don't cast spells. The camera still turns.
let held = false;
function holdPlayer(on) {
  try {
    if (on && !held) { LocalPlayer.stopPlayerInput(); held = true; }
    if (!on && held) { LocalPlayer.restorePlayerInput(); held = false; }
  } catch (e) {}
}

function endPlacing() {
  placing = null;
  picking = null;
  lastStatus = "";
  holdPlayer(false);
  clearShapes();
  if (placeView !== null) { Web.destroyView(placeView); placeView = null; }
}

// ---------- turning an object that's already in the world into a board ----------
function startPicking() {
  closeBoard();
  picking = { hit: null, label: "", key: null, info: null };
  holdPlayer(true);
  openBar("pick");
}

// "/Game/.../SM_HW_RT_WindowDormFull37.SM_..." -> "Window Dorm Full"
function shortName(path) {
  if (!path || typeof path !== "string") return "";
  let name = path.split("/").pop().split(".")[0].replace(/_C$/, "");
  const parts = name.split("_").filter(Boolean);
  // drop short code prefixes like SM, BP, HW, HM, RT
  while (parts.length > 1 && /^[A-Z0-9]{1,3}$/.test(parts[0])) parts.shift();
  name = parts.join(" ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")   // WindowDorm -> Window Dorm
    .replace(/\s*\d+$/, "")                 // trailing numbers
    .replace(/\s+/g, " ").trim();
  return name;
}
function text(v) { return typeof v === "string" ? v : (v && typeof v.name === "string" ? v.name : ""); }

setInterval(() => {
  if (!picking) return;
  const hit = lookTrace();
  picking.hit = hit;
  picking.key = null;
  picking.info = null;
  let label = "";
  if (hit && hit.location) {
    const key = text(hit.key) || text(hit.levelObject && hit.levelObject.key) || null;
    let info = null;
    try { if (key && LevelObjects.describe) info = LevelObjects.describe(key); } catch (e) {}
    picking.key = key;
    picking.info = info;
    label = shortName(info && info.mesh) || shortName(text(hit.actor)) || (hit.entity ? "Placed object" : "") || "This spot";

    // Outline what you're pointing at.
    const b = info && info.bounds;
    if (b && b.center && b.extent) {
      shape("pick", { type: "box", center: b.center, size: { x: b.extent.x * 2 + 10, y: b.extent.y * 2 + 10, z: b.extent.z * 2 + 10 },
        thickness: 3, color: { ...GOLD, a: 0.95 }, fill: { ...GOLD, a: 0.06 } });
    } else {
      shape("pick", { type: "sphere", center: hit.location, radius: 18, color: { ...GOLD, a: 0.95 }, fill: { ...GOLD, a: 0.2 } });
    }
  } else if (hasShapes()) {
    try { Shapes.destroy("nb:pick"); } catch (e) {}
  }
  if (label !== picking.label) {
    picking.label = label;
    barStatus({ target: label });
  }
}, 100);

function finishPicking() {
  const hit = picking && picking.hit;
  if (!hit || !hit.location) return; // keep picking until they look at something
  const info = picking.info;
  let point = hit.location;
  // Float the prompt over the middle of the object when we know its size.
  if (info && info.bounds && info.bounds.center) {
    const c = info.bounds.center, e = info.bounds.extent || { z: 0 };
    point = { x: c.x, y: c.y, z: c.z + Math.min(e.z * 0.4, 120) };
  }
  Events.emitServer("noticeboard:link", { key: picking.key || "", name: picking.label || "", x: point.x, y: point.y, z: point.z });
  endPlacing();
}
