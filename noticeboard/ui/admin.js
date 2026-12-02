// Board manager: two choices, and your boards with Go to / Move / Rename / Remove.
const $ = (id) => document.getElementById(id);
const send = (name, payload) => callEvent(name, payload === undefined ? null : JSON.stringify(payload));
const act = (action, extra) => send("admin:action", Object.assign({ action }, extra || {}));

let boards = [];
let editing = null;     // board being renamed
let confirming = null;  // board waiting for a second "Remove" click
let flashId = null;

function button(label, onClick, cls) {
  const b = document.createElement("button");
  b.className = "mini" + (cls ? " " + cls : "");
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
}

function render() {
  $("empty").classList.toggle("hidden", boards.length > 0);
  $("count").textContent = boards.length;
  $("list").replaceChildren(...boards.map((b) => {
    const row = document.createElement("div");
    row.className = "row" + (b.id === flashId ? " flash" : "");
    const badge = document.createElement("div");
    badge.className = "badge " + b.kind;

    const info = document.createElement("div");
    info.className = "info";
    const name = document.createElement("div");
    name.className = "name";
    if (editing === b.id) {
      const input = document.createElement("input");
      input.maxLength = 32;
      input.value = b.name;
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") { act("rename", { id: b.id, name: input.value }); editing = null; render(); }
        if (e.key === "Escape") { editing = null; render(); }
      });
      name.append(input);
      setTimeout(() => { input.focus(); input.select(); }, 0);
    } else {
      name.textContent = b.name;
    }
    const meta = document.createElement("div");
    meta.className = "meta-line";
    meta.textContent = b.notes + (b.notes === 1 ? " note" : " notes") +
      (b.distance !== null && b.distance !== undefined ? "  ·  " + (b.distance < 1 ? "right here" : b.distance + " m away") : "") +
      "  ·  " + (b.kind === "placed" ? "placed sign" : "existing object");
    info.append(name, meta);

    const actions = document.createElement("div");
    actions.className = "actions-row";
    actions.append(button("Go to", () => act("goto", { id: b.id })));
    if (b.kind === "placed") actions.append(button("Move", () => act("move", { id: b.id })));
    actions.append(button(editing === b.id ? "Save" : "Rename", () => {
      if (editing === b.id) act("rename", { id: b.id, name: row.querySelector("input").value });
      editing = editing === b.id ? null : b.id;
      render();
    }));
    const sure = confirming === b.id;
    actions.append(button(sure ? "Sure?" : "Remove", () => {
      if (sure) { confirming = null; act("remove", { id: b.id }); return; }
      confirming = b.id;
      render();
      setTimeout(() => { if (confirming === b.id) { confirming = null; render(); } }, 3000);
    }, "danger" + (sure ? " confirm" : "")));

    row.append(badge, info, actions);
    return row;
  }));
  flashId = null;
}

let toastTimer = 0;
window.addEventListener("admin:list", (e) => {
  const d = e.detail || {};
  boards = Array.isArray(d.boards) ? d.boards : [];
  flashId = d.highlight || null;
  if (d.message) {
    $("toast").textContent = d.message;
    $("toast").classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3000);
  }
  render();
});

$("new").addEventListener("click", () => act("new"));
$("link").addEventListener("click", () => act("link"));
// Close: hide right away, then tell the game.
function closeManager() {
  document.querySelector(".manager").style.display = "none";
  send("admin:close");
}
$("close").addEventListener("click", closeManager);
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && editing === null) closeManager(); });

send("admin:ready");
