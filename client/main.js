const UI = "fw://resources/noticeboard/ui/index.html";

let board = null;
let range = 300;
let near = false;
let view = null;

// The server sends payloads as JSON text.
function parse(p) {
  if (typeof p !== "string") return p;
  try { return JSON.parse(p); } catch (e) { return p; }
}

// Ask the server where the board is.
Events.emitServer("noticeboard:hello");
Events.on("noticeboard:board", (raw) => {
  const info = parse(raw);
  board = info.board;
  range = info.range;
});

// Show the game-style "[F] Read" prompt when standing near the board.
setInterval(() => {
  const pos = LocalPlayer.getPosition();
  const isNear = !!board && !!pos && view === null &&
    Math.hypot(pos.x - board.x, pos.y - board.y, pos.z - board.z) <= range;
  if (isNear && !near) Hud.showPrompt(Key.getLabel("f"), "Read", board.x, board.y, board.z + 80);
  if (!isNear && near) Hud.hidePrompt();
  near = isNear;
}, 200);

Key.bind("f", () => {
  if (near && view === null) Events.emitServer("noticeboard:open");
});

// Open the board, or refresh it if it's already open.
Events.on("noticeboard:show", (raw) => {
  const posts = parse(raw);
  if (view !== null) {
    Web.emit(view, "board:posts", posts);
    return;
  }
  Hud.hidePrompt();
  near = false;
  view = Web.createView(UI, { focus: true });
  Web.on(view, "board:ready", () => Web.emit(view, "board:posts", posts));
  Web.on(view, "board:add", (msg) => Events.emitServer("noticeboard:add", { text: String(msg.text) }));
  Web.on(view, "board:remove", (msg) => Events.emitServer("noticeboard:remove", { id: msg.id }));
  Web.on(view, "board:close", closeBoard);
});

Events.on("noticeboard:error", (raw) => {
  if (view !== null) Web.emit(view, "board:error", parse(raw));
});

function closeBoard() {
  if (view === null) return;
  Web.destroyView(view);
  view = null;
  Events.emitServer("noticeboard:closed");
}
