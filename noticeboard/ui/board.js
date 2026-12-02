// Notice board UI. The server is the source of truth; this just draws it.
const $ = (id) => document.getElementById(id);
const notesEl = $("notes"), emptyEl = $("empty"), boardEl = $("board");
const writer = $("writer"), textEl = $("text"), countEl = $("count");
const reader = $("reader"), toastEl = $("toast");
const pagerEl = $("pager"), dotsEl = $("dots"), prevBtn = $("prev"), nextBtn = $("next");

const PAPERS = ["p1", "p2", "p3", "p4", "p5", "p6"];
const PINS = ["pin-iron", "pin-iron", "pin-brass", "pin-crimson"];
const PER_PAGE = 6;
const INKS = ["ink-black", "ink-black", "ink-brown", "ink-blue", "ink-sepia"];

// ---------- sounds ----------
const SOUNDS = {};
for (const name of ["open", "flip", "pin", "unpin", "click"]) {
  const a = new Audio("sounds/" + name + ".wav");
  a.volume = name === "click" ? 0.25 : 0.4;
  SOUNDS[name] = a;
}
function play(name) {
  const a = SOUNDS[name];
  if (!a) return;
  try { const c = a.cloneNode(); c.volume = a.volume; c.play().catch(() => {}); } catch (e) {}
}

let posts = [];
let pages = [[]];
let page = 0;
let reading = null;    // id of the note open in the reader
let firstDraw = true;
let hasOwn = false;

const send = (name, payload) => callEvent(name, payload === undefined ? null : JSON.stringify(payload));

// Same id -> same paper, pin, tilt and size every time.
function seeded(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
function looks(post) {
  const r = seeded(String(post.id));
  return {
    paper: PAPERS[Math.floor(r() * PAPERS.length)],
    pin: PINS[Math.floor(r() * PINS.length)],
    ink: INKS[Math.floor(r() * INKS.length)],
    tilt: (r() * 4 - 2).toFixed(2) + "deg",
    w: Math.round(220 + r() * 50) + "px",
    dx: Math.round(r() * 16 - 8) + "px",
    dy: Math.round(r() * 10 - 2) + "px",
  };
}

function ago(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 1) return "just now";
  if (m < 60) return m + "m ago";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h ago";
  return Math.floor(h / 24) + "d " + (h % 24) + "h ago";
}

function timeLeft(ms) {
  const h = Math.floor(ms / 3600000);
  if (h >= 24) return Math.floor(h / 24) + "d " + (h % 24) + "h left";
  if (h >= 1) return h + "h left";
  return Math.max(1, Math.ceil(ms / 60000)) + "m left";
}

// Everything players write goes in with textContent, never as HTML.
function makeNote(post, index) {
  const look = looks(post);
  const note = document.createElement("div");
  note.className = "note " + look.paper + " " + look.pin + " " + look.ink;
  note.style.setProperty("--tilt", look.tilt);
  note.style.setProperty("--w", look.w);
  note.style.setProperty("--dx", look.dx);
  note.style.setProperty("--dy", look.dy);
  note.style.setProperty("--delay", firstDraw ? (80 + index * 55) + "ms" : "0ms");

  const text = document.createElement("div");
  text.className = "text";
  text.textContent = post.text;

  const foot = document.createElement("div");
  foot.className = "foot";
  const left = document.createElement("span");
  left.className = "left";
  if (typeof post.left === "number") {
    left.textContent = timeLeft(post.left);
    if (post.left < 6 * 3600000) left.classList.add("soon");
  }
  const author = document.createElement("span");
  author.className = "author";
  author.textContent = post.author;
  foot.append(left, author);

  note.append(text, foot);
  note.addEventListener("click", () => openReader(post.id));
  return note;
}

// ---------- pages ----------
function paginate() {
  pages = [];
  for (let i = 0; i < posts.length; i += PER_PAGE) pages.push(posts.slice(i, i + PER_PAGE));
  if (!pages.length) pages = [[]];
}

function showPage(n, dir) {
  page = Math.max(0, Math.min(pages.length - 1, n));
  const sheet = document.createElement("div");
  sheet.className = "sheet" + (dir ? (dir > 0 ? " flip-next" : " flip-prev") : "");
  sheet.append(...pages[page].map(makeNote));
  notesEl.replaceChildren(sheet);

  // A page full of long notes gets scaled down a touch so nothing is cut off.
  const room = notesEl.clientHeight, need = sheet.scrollHeight;
  if (need > room) {
    const z = Math.max(0.72, room / need);
    sheet.style.zoom = z.toFixed(3);
    sheet.style.width = (notesEl.clientWidth / z) + "px";
  }

  // Lots of pages: show "Page 3 of 14" instead of a long row of diamonds.
  if (pages.length > 9) {
    const label = document.createElement("div");
    label.className = "page-label";
    label.textContent = "Page " + (page + 1) + " of " + pages.length;
    dotsEl.replaceChildren(label);
  } else dotsEl.replaceChildren(...pages.map((_, i) => {
    const d = document.createElement("button");
    d.className = "dot" + (i === page ? " on" : "");
    d.title = "Page " + (i + 1);
    d.addEventListener("click", () => turn(i - page));
    return d;
  }));
  prevBtn.disabled = page === 0;
  nextBtn.disabled = page === pages.length - 1;
  pagerEl.classList.toggle("single", pages.length < 2);
}

function turn(d) {
  const target = page + d;
  if (!d || target < 0 || target >= pages.length) return;
  firstDraw = false;
  play("flip");
  showPage(target, d);
}
prevBtn.addEventListener("click", () => turn(-1));
nextBtn.addEventListener("click", () => turn(1));
let wheelLock = 0;
boardEl.addEventListener("wheel", (e) => {
  const now = Date.now();
  if (now < wheelLock || Math.abs(e.deltaY) < 4) return;
  wheelLock = now + 380;
  turn(e.deltaY > 0 ? 1 : -1);
}, { passive: true });

// ---------- data from the game ----------
window.addEventListener("board:posts", (event) => {
  let incoming = event.detail;
  if (typeof incoming === "string") { try { incoming = JSON.parse(incoming); } catch (e) { incoming = []; } }
  posts = Array.isArray(incoming) ? incoming : [];
  if (firstDraw) play("open");
  paginate();
  showPage(page);
  firstDraw = false;
  emptyEl.classList.toggle("hidden", posts.length > 0);
  $("count-pinned").textContent = posts.length;
  // One note each: if yours is already up, + opens it instead of the writer.
  hasOwn = posts.some((p) => p.own);
  $("add").title = hasOwn ? "You already have a note up. Click to see it." : "Pin a note";
  if (reading) {
    const post = posts.find((p) => p.id === reading);
    if (post) fillReader(post); else closeReader();
  }
});
window.addEventListener("resize", () => showPage(page));
window.addEventListener("board:name", (event) => {
  const name = typeof event.detail === "string" ? event.detail : "";
  document.querySelector(".place").textContent = name || "Hogsmeade";
});

let toastTimer = 0;
function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 3200);
}
window.addEventListener("board:error", (event) => {
  toastEl.textContent = event.detail;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 3200);
});

// ---------- reading a note ----------
function fillReader(post) {
  const look = looks(post);
  $("big-note").className = "big-note " + look.paper + " " + look.pin + " " + look.ink;
  $("big-text").textContent = post.text;
  $("big-author").textContent = post.author;
  $("big-left").textContent = typeof post.left === "number"
    ? "Pinned " + ago(72 * 3600000 - post.left) + "  \u25C6  " + timeLeft(post.left) : "";
  $("reader-remove").classList.toggle("hidden", !post.mine);
}
function openReader(id) {
  const post = posts.find((p) => p.id === id);
  if (!post) return;
  reading = id;
  play("flip");
  fillReader(post);
  reader.classList.remove("hidden");
}
function closeReader() { reading = null; reader.classList.add("hidden"); }
$("reader-back").addEventListener("click", closeReader);
reader.addEventListener("click", (e) => { if (e.target === reader) closeReader(); });
$("reader-remove").addEventListener("click", () => {
  if (reading) { send("board:remove", { id: reading }); play("unpin"); }
  closeReader();
});

// ---------- writing a note ----------
function openWriter() {
  if (hasOwn) {
    const mine = posts.find((p) => p.own);
    showToast("You already have a note up. Take it down to pin a new one.");
    if (mine) openReader(mine.id);
    return;
  }
  closeReader();
  textEl.value = "";
  countEl.textContent = "0 / 200";
  writer.classList.remove("hidden");
  play("flip");
  setTimeout(() => textEl.focus(), 30);
}
function closeWriter() { writer.classList.add("hidden"); }
function pin() {
  const text = textEl.value.trim();
  if (!text) return;
  send("board:add", { text });
  play("pin");
  closeWriter();
  page = 0; // new notes go on page one
}
$("add").addEventListener("click", openWriter);
$("cancel").addEventListener("click", closeWriter);
$("pin").addEventListener("click", pin);
// Close: hide right away, then tell the game. Escape does the same.
function closeBoard() {
  document.getElementById("stage").classList.add("closing");
  send("board:close");
}
$("close").addEventListener("click", closeBoard);
for (const b of document.querySelectorAll(".hit, .slot, .btn")) b.addEventListener("mousedown", () => play("click"));
writer.addEventListener("click", (e) => { if (e.target === writer) closeWriter(); });
textEl.addEventListener("input", () => { countEl.textContent = textEl.value.length + " / 200"; });

window.addEventListener("keydown", (e) => {
  const writing = !writer.classList.contains("hidden");
  const open = !reader.classList.contains("hidden");
  if (e.key === "Escape") {
    if (writing) closeWriter();
    else if (open) closeReader();
    else closeBoard();
  }
  if (e.key === "Enter" && writing && !e.shiftKey) { e.preventDefault(); pin(); }
  if (!writing && !open && e.key === "ArrowRight") turn(1);
  if (!writing && !open && e.key === "ArrowLeft") turn(-1);
});

// ---------- dust drifting through the lamplight ----------
(function dust() {
  const canvas = $("dust"), ctx = canvas.getContext("2d");
  let w = 0, h = 0, motes = [];
  function size() {
    const r = window.devicePixelRatio || 1;
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = w * r; canvas.height = h * r;
    ctx.setTransform(r, 0, 0, r, 0, 0);
  }
  function spawn(anywhere) {
    return {
      x: Math.random() * w, y: anywhere ? Math.random() * h : -5,
      r: .4 + Math.random() * 1.3, a: .15 + Math.random() * .35,
      vx: (Math.random() - .5) * .12, vy: .04 + Math.random() * .12, t: Math.random() * 6.28,
    };
  }
  size();
  for (let i = 0; i < 46; i++) motes.push(spawn(true));
  window.addEventListener("resize", size);
  function frame() {
    ctx.clearRect(0, 0, w, h);
    for (const m of motes) {
      m.t += .01; m.x += m.vx + Math.sin(m.t) * .08; m.y += m.vy;
      if (m.y > h + 5 || m.x < -5 || m.x > w + 5) Object.assign(m, spawn(false));
      // brighter near the lamp at the top middle
      const glow = Math.max(.25, 1 - Math.hypot((m.x - w / 2) / w, (m.y - h * .2) / h) * 1.6);
      ctx.fillStyle = "rgba(255,226,170," + (m.a * glow).toFixed(3) + ")";
      ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, 6.283); ctx.fill();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();

send("board:ready");
