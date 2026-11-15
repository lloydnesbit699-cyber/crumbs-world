
// v5.61 tester shell: the server stamps %%TESTER_SHELL%% as "1" (shell on)
// or "0" (classic). Default OFF — the classic HUD boots unless the server
// enables the shell via the CRUMBS_TESTER_SHELL environment variable.
window.CRUMBS_TESTER_SHELL = ("%%TESTER_SHELL%%" === "1");


"use strict";
const WRITE_KEY = (new URLSearchParams(location.search).get("key") || "").trim();
// Keep the convenience builder link, but remove its credential from the
// address bar/history as soon as the page has captured it.
if (WRITE_KEY && window.history && window.history.replaceState) {
  const clean = new URL(location.href);
  clean.searchParams.delete("key");
  window.history.replaceState(null, "", clean.pathname + clean.search + clean.hash);
}
// ---- v1.3 remote debug: mirror page errors to the server terminal + on-page
(function () {
  const dbg = document.getElementById("dbg");
  function show(msg) {
    dbg.style.display = "block";
    dbg.textContent = "JS: " + msg + "\n(tap to hide)";
  }
  dbg.onclick = () => { dbg.style.display = "none"; };
  // v5.21.4: browser-extension noise filter — dark-mode/theme extensions
  // inject their own scripts into the page, and their internal errors used
  // to spam the debug panel and the server log. None of these strings ever
  // appear in our code, so drop them silently.
  const EXT_NOISE = ["createThemeAndWatchForUpdates", "hostsWithOddScrollbars",
    "evaluating 'e.copyright'"];
  function isExtNoise(msg, stack) {
    const s = String(msg) + "\n" + String(stack || "");
    return EXT_NOISE.some(n => s.indexOf(n) !== -1);
  }
  function report(msg, src, line, col, stack) {
    if (isExtNoise(msg, stack)) return;   // v5.21.4: extension noise, not ours
    // v5.50.3: the on-page panel now carries the first stack frames, so a
    // phone screenshot identifies the throwing line — not just the message.
    let at = "";
    try {
      at = String(stack || "").split("\n").slice(0, 3).join(" ")
        .replace(/\s+/g, " ").slice(0, 160);
    } catch (_) {}
    show(String(msg).slice(0, 200) + " @ " + (src || "") + ":" + (line || "?") +
      (at ? "\n" + at : ""));
    try {
      const headers = { "Content-Type": "application/json" };
      if (WRITE_KEY) headers["X-Crumbs-Key"] = WRITE_KEY;
      fetch("/api/jslog", {
        method: "POST", headers,
        body: JSON.stringify({ msg: String(msg).slice(0, 300),
          src: String(src || "").slice(0, 120), line: line || 0,
          col: col || 0, stack: String(stack || "").slice(0, 500) })
      }).catch(function () { /* server unreachable — on-page panel still shows it */ });
    } catch (e) { /* sync failure — on-page panel still shows it */ }
  }
  window.onerror = (msg, src, line, col, err) =>
    report(msg, src, line, col, err && err.stack);
  window.addEventListener("unhandledrejection", e => {
    const r = e.reason || {};
    const label = "unhandled rejection: " + (r.name ? r.name + ": " : "") + (r.message || r);
    report(label, "", 0, 0, r.stack);
  });
  if (location.protocol === "file:") {
    show("opened as a file — serve it instead: run crumbs_hud.py, then open http://127.0.0.1:8778");
  }
})();
const $ = id => document.getElementById(id);
const canvas = $("grid"), ctx = canvas.getContext("2d");
const stage = $("stage");

let W = 25, H = 15;                 // map dims from server
let tiles = [], objects = [], coll = [];
// v5.46: semantic painting — the tag grid, the hazard overlay, tile pools,
// rule controls, the effective seed (ghost parity), the logical layer the
// Beginner face shows, and the armed meaning / collision brushes.
let semGrid = [], hazGrid = [];
let semPools = { floor: [], wall: [], water: [], decor: [] };
let semNames = {};
let semSettings = null, semSeed = 0;
let logicalLayer = "ground";
let semMode = "beginner";   // v5.61.0: the Simple/Advanced toggle is gone —
  // hints always show. The ⚙ button opens the real Advanced panel.
let semBrush = null;    // armed meaning: "floor" | "wall" | "water" | "erase"
let collBrush = null;   // armed collision paint: "walk" | "block" | "hazard"
const COLL_MODES = { walk: [false, false], block: [true, false], hazard: [true, true] };
let palette = [];                   // [{id,name,color}]
let spriteTiles = [];               // [{id,name,type,category}] image/animation tiles
let thumbImg = {};                  // tile id -> preloaded Image thumbnail
// v3.0: custom imported tiles + animator state
let customTiles = [];               // [{id,name,preset,solid,frames,frame_ms}]
let customById = {};                // id -> tile
let customFrames = {};              // id -> [Image per frame]
let presets = [];                   // tile function presets from server
let importFiles = [];               // pending import [{name,dataUrl}]
let importPreset = "floor";
let importScope = "local";   // v3.8: this device vs shared with everyone
document.querySelectorAll("#import-scope button").forEach(b => {
  b.onclick = ev => {
    ev.preventDefault();
    importScope = b.dataset.v;
    document.querySelectorAll("#import-scope button").forEach(x =>
      x.classList.toggle("on", x === b));
  };
});
let customEditMode = false;          // v3.3: tile manager edit mode
let editingTile = null, editPreset = null;
let animOnMap = new Set();          // custom animated tile ids currently placed
let fxOnMap = new Set();            // v5.37: custom tile ids on the map carrying animator FX
let heroTileIds = [];              // v5.29: designated heroes (list); [0] is the PC —
// the designation survives mode switches, never nulled by paint mode
function primaryHeroTile() { return heroTileIds.length ? heroTileIds[0] : null; }
let colorOf = {};                   // tile id -> css color
let layer = "colors";   // v5.26: boot on Colors — the flat-color paint flow,
// so open-and-paint works exactly like the old Tiles tab did.
// v5.25: the Characters tab is a palette mode, not a map layer — its brush
// paints onto the objects layer, where characters live. Every dispatch
// v5.25: the Characters tab paints onto the objects layer.
// v5.26: the Colors tab paints onto the tiles layer — every branch point
// that branches on the layer goes through paintLayer().
const paintLayer = () => layer === "characters" ? "objects" : layer === "colors" ? "tiles" : layer;
let erasing = false;
let selTile = null;                 // selected tile id (tiles/objects layers)
let selCollide = 1;                 // collision brush: 0 = clear, 1 = solid, 2 = locked
let currentTheme = "dungeon";       // v3.1: palette shows the map's theme colors
let selByLayer = { tiles: null, colors: null, objects: null, characters: null };  // v3.1: remembered brush per layer
let linkCollision = false;          // v3.1: painting tiles also stamps collision
let lightingOn = true;              // v3.1: fog/lighting overlay in play mode
let lightCv = null;                 // v4.9: the darkness lives on its own layer
const LAYER_HINTS = { tiles: "paint the ground", colors: "flat colors for the ground",
  objects: "things that sit on tiles",
                      characters: "walkers & beasties — painted onto the objects layer",
                      collision: "red = solid · amber = locked" };
let tilePx = 32;
let manualZoom = false;   // v1.5: until the user zooms, tiles auto-fit the screen
function fitTiles() {
  if (manualZoom || !W) return;
  const w = $("stage").clientWidth - 16;
  if (w > 0) tilePx = Math.max(8, Math.min(40, maxTilePx(), Math.floor(w / W)));
}
// v5.41: canvas memory guard — the full-map backing canvas must stay ≤4096px
// per side (67MB), the largest dimension safe on every iOS Safari. On a
// 500×500 map that means 8px tiles max; smaller maps are unaffected.
const MAX_CANVAS_DIM = 4096;
function maxTilePx() { return Math.max(8, Math.min(64, Math.floor(MAX_CANVAS_DIM / Math.max(W, H, 1)))); }
window.addEventListener("resize", () => { fitTiles(); clampPan(); clampDpad(); render(); maybeHintPageZoomSoon(); });
// v2.2 camera: the canvas is absolutely positioned; layout() centers it in
// the stage and applies the pan offset. No scroll container is involved, so
// dragging behaves the same at every zoom level.
function clampPan() {
  const sw = stage.clientWidth, sh = stage.clientHeight;
  const mx = (sw + W * tilePx) / 2, my = (sh + H * tilePx) / 2;
  panX = Math.max(-mx, Math.min(mx, panX));
  panY = Math.max(-my, Math.min(my, panY));
}
function layout() {
  const baseX = (stage.clientWidth - W * tilePx) / 2;
  const baseY = (stage.clientHeight - H * tilePx) / 2;
  canvas.style.transform = "translate(" + (baseX + panX) + "px," + (baseY + panY) + "px)";
}
// v5.41: visible tile range — the canvas is full-map sized and CSS-panned,
// so per-frame overlay loops (animated tiles, collision, height, traits)
// only walk the on-screen cells instead of all 250k.
function visibleTiles() {
  const ox = (stage.clientWidth - W * tilePx) / 2 + panX;
  const oy = (stage.clientHeight - H * tilePx) / 2 + panY;
  return {
    x0: Math.max(0, Math.floor(-ox / tilePx) - 1),
    y0: Math.max(0, Math.floor(-oy / tilePx) - 1),
    x1: Math.min(W - 1, Math.ceil((stage.clientWidth - ox) / tilePx) + 1),
    y1: Math.min(H - 1, Math.ceil((stage.clientHeight - oy) / tilePx) + 1)
  };
}
 // ---- v5.61.0: dynamic minimap with static toggle — Lloyd's call ---------------
let minimapMode = "dynamic";   // "dynamic" (live, throttled) or "static" (frozen)
let minimapLastDraw = 0;
const MINIMAP_SIZE = 120;
const MINIMAP_THROTTLE = 500;  // ms between live updates (500x500-safe)
let minimapOff = null;         // offscreen canvas for the sampled map image
function minimapTileColor(id) {
  if (id == null || id === "natural") return [26, 26, 26];
  const c = (typeof colorOf !== "undefined" && colorOf[id]) || "#222222";
  let hex = String(c).replace("#", "");
  if (hex.length === 3) hex = hex.split("").map(x => x + x).join("");
  const n = parseInt(hex, 16);
  if (isNaN(n)) return [34, 34, 34];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function renderMinimap(force) {
  const cv = $("minimap-cv");
  if (!cv || !W || !H || !tiles.length) return;
  const now = performance.now();
  if (minimapMode === "static" && !force) return;
  if (!force && now - minimapLastDraw < MINIMAP_THROTTLE) return;
  minimapLastDraw = now;
  if (!minimapOff) {
    minimapOff = document.createElement("canvas");
    minimapOff.width = MINIMAP_SIZE; minimapOff.height = MINIMAP_SIZE;
  }
  const octx = minimapOff.getContext("2d");
  const img = octx.createImageData(MINIMAP_SIZE, MINIMAP_SIZE);
  const data = img.data;
  for (let py = 0; py < MINIMAP_SIZE; py++) {
    const ty = Math.min(H - 1, Math.floor(py * H / MINIMAP_SIZE));
    const row = tiles[ty];
    if (!row) continue;
    for (let px = 0; px < MINIMAP_SIZE; px++) {
      const tx = Math.min(W - 1, Math.floor(px * W / MINIMAP_SIZE));
      let v = row[tx];
      if (v && typeof v === "object") v = v.tid;
      const cc = minimapTileColor(v);
      const i = (py * MINIMAP_SIZE + px) * 4;
      data[i] = cc[0]; data[i+1] = cc[1]; data[i+2] = cc[2]; data[i+3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  const ctx = cv.getContext("2d");
  ctx.clearRect(0, 0, MINIMAP_SIZE, MINIMAP_SIZE);
  ctx.drawImage(minimapOff, 0, 0);
  try {
    const vt = visibleTiles();
    const x0 = vt.x0 * MINIMAP_SIZE / W, y0 = vt.y0 * MINIMAP_SIZE / H;
    const x1 = (vt.x1 + 1) * MINIMAP_SIZE / W, y1 = (vt.y1 + 1) * MINIMAP_SIZE / H;
    ctx.strokeStyle = "#ffd75f"; ctx.lineWidth = 2;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  } catch (e) {}
}
function minimapJump(clientX, clientY) {
  const cv = $("minimap-cv");
  if (!cv || !W || !H) return;
  const r = cv.getBoundingClientRect();
  const px = (clientX - r.left) * (MINIMAP_SIZE / r.width);
  const py = (clientY - r.top) * (MINIMAP_SIZE / r.height);
  const tx = Math.max(0, Math.min(W - 1, Math.floor(px * W / MINIMAP_SIZE)));
  const ty = Math.max(0, Math.min(H - 1, Math.floor(py * H / MINIMAP_SIZE)));
  panX = (W / 2 - tx) * tilePx;
  panY = (H / 2 - ty) * tilePx;
  clampPan(); queueRender();
  renderMinimap(true);
}
function initMinimap() {
  const cv = $("minimap-cv");
  if (!cv) return;
  const tg = $("minimap-toggle");
  if (tg) tg.onclick = (e) => {
    e.stopPropagation();
    minimapMode = minimapMode === "dynamic" ? "static" : "dynamic";
    tg.textContent = minimapMode === "dynamic" ? "⏸" : "▶";
    tg.classList.toggle("static", minimapMode === "static");
    tg.title = minimapMode === "dynamic" ? "Pause live minimap" : "Resume live minimap";
    if (minimapMode === "dynamic") renderMinimap(true);
    toast("minimap: " + minimapMode);
  };
  cv.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    minimapJump(e.clientX, e.clientY);
  });
}
function zoomAt(clientX, clientY, newPx) {
  newPx = Math.max(8, Math.min(maxTilePx(), newPx));
  if (newPx === tilePx || !W) return;
  const r = stage.getBoundingClientRect();
  const ax = clientX - r.left, ay = clientY - r.top;
  const baseX = (stage.clientWidth - W * tilePx) / 2 + panX;
  const baseY = (stage.clientHeight - H * tilePx) / 2 + panY;
  const tx = (ax - baseX) / tilePx, ty = (ay - baseY) / tilePx;
  tilePx = newPx;
  panX = ax - tx * tilePx - (stage.clientWidth - W * tilePx) / 2;
  panY = ay - ty * tilePx - (stage.clientHeight - H * tilePx) / 2;
  clampPan(); render();
}
let stroke = null;                  // {cells:Map, layer}
// v5.51.2: page-zoom guard — Lloyd's "ballooning buttons" turned out to be the
// *browser's* zoom (Ctrl+Plus / trackpad pinch on his Chromebook), which scales
// the whole page including every HUD button. The HUD's own zoom only ever
// changes tilePx (the map canvas is redrawn at the new tile size); all HUD
// chrome is fixed-px CSS with zero tilePx references, so map zoom can never
// balloon it. When a desktop-class browser runs the page zoomed, say so once
// per session and point at the HUD's own + / − for map-only zoom.
function pageZoomFactor() {
  try {
    const iw = window.innerWidth, ow = window.outerWidth;
    if (iw > 0 && ow > 0) return ow / iw;
  } catch (e) {}
  return 1;
}
let _pzHintShown = false, _pzHintT = 0;
function maybeHintPageZoom() {
  if (_pzHintShown) return;
  try {
    if (!window.matchMedia("(pointer:fine)").matches) return;  // desktop-class only
    if (sessionStorage.getItem("crumbs.pzHint")) { _pzHintShown = true; return; }
  } catch (e) { return; }
  const f = pageZoomFactor();
  if (f > 1.3 || f < 0.75) {
    _pzHintShown = true;
    try { sessionStorage.setItem("crumbs.pzHint", "1"); } catch (e) {}
    toast("Browser zoom is at " + Math.round(f * 100) + "% — it enlarges the HUD buttons too. Use the HUD's + / − for map-only zoom.");
  }
}
function maybeHintPageZoomSoon() {
  clearTimeout(_pzHintT);
  _pzHintT = setTimeout(maybeHintPageZoom, 600);
}
let panMode = false, panStart = null;   // v1.7 camera: pan instead of paint
let touchDrag = false;                  // v5.36.1: finger down on canvas — the
                                        // 150ms timers skip redraws until it lifts
let panX = 0, panY = 0;                 // v2.2: canvas offset in px, relative to centered
const ptrs = new Map();                 // v2.1: active pointers for gestures
let gesture = null;                     // v2.1: two-finger pan/pinch state
let playMode = false, hero = null, heroTimer = null, heroSwimming = false;   // v3.2: swim state
let buildBreak = false;   // v5.29: paint-during-play — the sim is paused and the
                          // brush is unlocked; the play session itself never stops
let playHeroTid = null, playHeroSize = 1.0;   // v5.29: the flagged PC's sprite + size for this run
let heroInDeep = false;   // v3.6 SWIM HOOK: true on deep-water steps (only once SWIM_UNLOCKED flips server-side)
// v3.4: patrol NPCs — routes from the server, live walkers in play mode
let patrolTool = false, draftPoints = [], patrols = [], npcs = [], npcTimer = null;
let patrolAnchor = null;   // v5.0: {x, y} — the placed character this route is assigned to
let rerouteId = null;      // v5.0: patrol id being re-routed (replaced on Done)
let savedBrush = null;     // v5.4: brush stashed while the patrol flow borrows selTile
let walkingAnchors = new Set();  // v5.0: "x,y" cells whose placed character is walking in play mode

let crumbsKey = "";  // v5.16: share key for a public HUD (localStorage, this device only)
try { crumbsKey = localStorage.getItem("crumbsKey") || ""; } catch (e) {}

async function api(path, body) {
  // v1.4: iOS freezes the server when a-Shell backgrounds; a fetch that dies
  // mid-freeze throws "Load failed". Retry a few times before giving up —
  // all our endpoints are idempotent so a retry is always safe.
  const opt = { headers: { "Content-Type": "application/json" } };
  const writeKey = WRITE_KEY || crumbsKey;  // v5.16: URL ?key= wins, else saved key
  if (writeKey) opt.headers["X-Crumbs-Key"] = writeKey;
  if (body !== undefined) {
    opt.method = "POST";
    opt.body = JSON.stringify(body);
  }
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(path, opt);
      const j = await r.json();
      // v5.27: Lloyd's firm direction — players NEVER deal with the share
      // key. The old auto-prompt dialog is gone for good: in public mode
      // an unauthenticated visitor gets the login overlay (see authGate /
      // the 401 handler below), a logged-in player never needs a key at
      // all, and the key survives only as a silent programmatic bypass
      // (X-Crumbs-Key header, ?key= URL, or the owner's Setup → Key…
      // entry). A 403 here just flows through — each caller toasts r.error
      // honestly.
      setServerDown(false);
      // v5.27: the session died (or was never established) — show the
      // login overlay instead of failing silently. Don't do this for the
      // auth endpoints themselves (the login form lives behind them).
      if (r.status === 401 && !/\/api\/auth\//.test(path) && !/\/api\/health/.test(path)) {
        showLogin("your session expired — log in again");
        const err = new Error("login required");
        err.auth = true;
        throw err;
      }
      return j;
    } catch (e) {
      if (e && e.auth) throw e;  // v5.27: a dead session isn't a retryable blip
      lastErr = e;
      await new Promise(res => setTimeout(res, 400 * (attempt + 1)));
    }
  }
  setServerDown(true);
  throw lastErr;
}
// v5.21.3: sticky server banner — one place owns the "server away" state.
// api() clears it on any success and raises it when retries are exhausted,
// so a frozen server (iOS backgrounded a-Shell) can never fail silently.
// The 10s pollStatus clears it by itself once the server is back.
let _serverDown = false;
function setServerDown(on) {
  if (_serverDown === on) return;
  _serverDown = on;
  const b = $("server-banner");
  if (b) b.style.display = on ? "block" : "none";
}
$("server-banner").onclick = async () => {
  try { await api("/api/status"); } catch (e) { /* stays up */ }
};
function toast(msg) {
  const t = $("toast");
  t.textContent = msg; t.style.display = "block";
  clearTimeout(t._h); t._h = setTimeout(() => t.style.display = "none", 2200);
}

// ---- v5.27: accounts ----------------------------------------------------
// Public mode gates the HUD behind a login: the page asks /api/auth/me
// first; local mode reports public_mode:false and boots straight in.
let ME = null;          // {username, is_owner, world} while logged in
let PUBLIC_MODE = false;

function showLogin(msg) {
  if (msg) $("login-err").textContent = msg;
  loginTab("login");
  $("login-overlay").classList.add("show");
  setTimeout(() => $("login-user").focus(), 50);
}
// ---- v5.30: Log in / Sign up tabs + the 2FA step ---------------------------
function loginTab(which) {
  $("login-tabs").hidden = false;
  $("pane-recovery").hidden = true;
  $("tab-login").classList.toggle("on", which === "login");
  $("tab-signup").classList.toggle("on", which === "signup");
  $("pane-login").hidden = which !== "login";
  $("pane-signup").hidden = which !== "signup";
  $("pane-2fa").hidden = true;
  $("pane-signup-2fa").hidden = true;  // v5.36
  $("login-err").textContent = "";
  $("su-err").textContent = "";
  $("tfa-err").textContent = "";
}
let _recoveryChallenge = "", _recoveryKind = "username";
function openLoginRecovery(kind) {
  loginTab("login");
  _recoveryKind = kind === "password" ? "password" : "username";
  _recoveryChallenge = "";
  $("login-tabs").hidden = true;
  ["pane-login", "pane-signup", "pane-2fa", "pane-signup-2fa", "pane-device"]
    .forEach(id => { $(id).hidden = true; });
  $("pane-recovery").hidden = false;
  $("recovery-title").textContent = _recoveryKind === "username" ?
    "Recover your username" : "Reset your password";
  $("recovery-username").hidden = _recoveryKind !== "password";
  $("recovery-contact").value = "";
  $("recovery-username").value = "";
  $("recovery-code").value = "";
  $("recovery-new-password").value = "";
  $("recovery-new-password").hidden = _recoveryKind !== "password";
  $("recovery-code-step").hidden = true;
  $("recovery-msg").textContent = "";
  $("recovery-method").value = "email";
  $("recovery-contact").type = "email";
  $("recovery-contact").placeholder = "account email";
  $("recovery-confirm").textContent = _recoveryKind === "username" ?
    "Verify code" : "Verify code & reset password";
}
async function recoveryRequest(kind, payload) {
  // Deliberately no automatic retry: an uncertain timeout must not send a
  // second paid SMS/email. The server response itself is account-agnostic.
  const r = await fetch("/api/auth/recovery/" + kind, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  let data = {};
  try { data = await r.json(); } catch (e) {}
  if (!r.ok) throw new Error(data.error || "Recovery request failed.");
  return data;
}
$("recover-user-open").onclick = () => openLoginRecovery("username");
$("recover-password-open").onclick = () => openLoginRecovery("password");
$("recovery-back").onclick = () => loginTab("login");
$("recovery-method").onchange = () => {
  const phone = $("recovery-method").value === "phone";
  $("recovery-contact").type = phone ? "tel" : "email";
  $("recovery-contact").placeholder = phone ? "account phone number" : "account email";
};
$("recovery-send").onclick = async () => {
  const btn = $("recovery-send"), msg = $("recovery-msg");
  btn.disabled = true; msg.textContent = "Requesting a code…";
  try {
    const result = await recoveryRequest("start", {
      kind: _recoveryKind, method: $("recovery-method").value,
      contact: $("recovery-contact").value.trim(),
      username: $("recovery-username").value.trim().toLowerCase()
    });
    _recoveryChallenge = result.challenge || "";
    $("recovery-code-step").hidden = false;
    msg.textContent = result.message || "If the details match an account, a code will be sent.";
  } catch (e) {
    msg.textContent = e.message || "Couldn't request a code. Try again later.";
  } finally { btn.disabled = false; }
};
$("recovery-confirm").onclick = async () => {
  const btn = $("recovery-confirm"), msg = $("recovery-msg");
  btn.disabled = true; msg.textContent = "Checking the code…";
  try {
    const payload = { challenge: _recoveryChallenge, code: $("recovery-code").value.trim() };
    if (_recoveryKind === "password") payload.new_password = $("recovery-new-password").value;
    const result = await recoveryRequest("confirm", payload);
    if (_recoveryKind === "username") {
      msg.textContent = "Your username" + (result.usernames.length === 1 ? " is: " : "s are: ") +
        result.usernames.join(", ");
      $("recovery-code-step").hidden = true;
    } else {
      const username = result.username || $("recovery-username").value.trim();
      loginTab("login");
      $("login-user").value = username;
      $("login-err").textContent = "Password changed. Sign in with your new password.";
    }
  } catch (e) {
    msg.textContent = e.message || "Code invalid or expired. Start again.";
  } finally { btn.disabled = false; }
};
$("tab-login").onclick = () => loginTab("login");
$("tab-signup").onclick = () => loginTab("signup");
// one funnel for every successful auth (login, 2FA, signup)
function loginComplete(r) {
  ME = { username: r.username, is_owner: r.is_owner, world: r.world || "private",
         email: r.email || "", totp_enabled: !!r.totp_enabled };
  hideLogin();
  updateUserMenu();
  if (window._loginResolve) {
    const res = window._loginResolve; window._loginResolve = null; res(true);
  } else {
    location.reload();  // session expired mid-use — reboot into a clean state
  }
}
async function doSignup() {
  const u = $("su-user").value.trim().toLowerCase();
  const e = $("su-email").value.trim().toLowerCase();
  const p = $("su-pass").value;
  const ph = $("su-phone").value.trim();
  const err = m => { $("su-err").textContent = m; };
  if (!u || !e || !p) return err("fill in username, email, and password");
  if (!_USERNAME_RE.test(u)) return err("username: 3-24 chars, a-z 0-9 _ -");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return err("that email doesn't look right");
  if (p.length < 6 || p.length > 1024) return err("password must be 6-1024 characters");
  if (ph && !/^[+]?[0-9().\-\s]+$/.test(ph)) return err("that phone number doesn't look right");
  err("");
  if ($("su-2fa").checked) { doSignup2fa(u, e, p, ph); return; }  // v5.36
  try {
    const r = await api("/api/auth/signup", { username: u, email: e, password: p, phone: ph });
    if (!r.ok) {
      if (r.retry_after) { err("slow down — try again in " + r.retry_after + "s"); return; }
      err(r.error || "signup failed");
      return;
    }
    loginComplete(r);
  } catch (ex) {
    if (!ex.auth) err("can't reach the server");
  }
}
// ---- v5.38: dependency-free QR encoder (byte mode, EC-M, v1-10).
// Hand-rolled for Crumbs World so TOTP secrets never leave the device
// (no external QR API, no library download at runtime). Verified:
// bit-packing vs hand vector, RS syndromes all zero, format-info
// round-trip, data round-trip, otpauth URLs -> V7/V8.
// Minimal QR Code encoder — byte mode, EC level M, versions 1-10.
// Written for Crumbs World v5.38 (signup 2FA QR). No dependencies.
// Renders via qrDrawToCanvas(canvas, text).
var QRCode2FA = (function () {
"use strict";
// ---- GF(256), primitive poly x^8+x^4+x^3+x^2+1 ----
var EXP = new Array(512), LOG = new Array(256);
(function () {
  var x = 1, i;
  for (i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11D; }
  for (i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();
function gmul(a, b) { return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]]; }
// generator poly of degree ec, leading-first: [1, g_{ec-1}, ..., g_0]
function rsGen(ec) {
  var p = [1], i, j;
  for (i = 0; i < ec; i++) {
    var q = new Array(p.length + 1);
    q[0] = p[0];
    for (j = 1; j < p.length; j++) q[j] = p[j] ^ gmul(p[j - 1], EXP[i]);
    q[p.length] = gmul(p[p.length - 1], EXP[i]);
    p = q;
  }
  return p;
}
function rsEncode(data, ec) {
  var gen = rsGen(ec), res = [], i, j;
  for (i = 0; i < ec; i++) res.push(0);
  for (i = 0; i < data.length; i++) {
    var f = data[i] ^ res[0];
    res.shift(); res.push(0);
    for (j = 0; j < ec; j++) res[j] ^= gmul(gen[j + 1], f);
  }
  return res;
}
// ---- capacity: EC level M, versions 1..10 ----
var DATA_CW = [16, 28, 44, 64, 86, 108, 124, 154, 182, 216];
// [blockCount, totalCodewords, dataCodewords] per group
var BLOCKS = [
  [[1, 26, 16]],
  [[1, 44, 28]],
  [[1, 70, 44]],
  [[2, 50, 32]],
  [[2, 67, 43]],
  [[4, 43, 27]],
  [[4, 49, 31]],
  [[2, 60, 38], [2, 61, 39]],
  [[3, 58, 36], [2, 59, 37]],
  [[4, 69, 43], [1, 70, 44]]
];
var ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
             [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
function encodeData(str, ver) {
  var bytes = [], i;
  for (i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c > 255) throw new Error("qr: non-latin1 char");
    bytes.push(c);
  }
  var bits = [];
  function put(v, len) { for (var k = len - 1; k >= 0; k--) bits.push((v >> k) & 1); }
  put(4, 4);                       // byte mode
  put(bytes.length, ver < 10 ? 8 : 16);
  for (i = 0; i < bytes.length; i++) put(bytes[i], 8);
  var cap = DATA_CW[ver - 1] * 8;
  if (bits.length > cap) throw new Error("qr: overflow");
  put(0, Math.min(4, cap - bits.length));   // terminator
  while (bits.length % 8) bits.push(0);
  var data = [];
  for (i = 0; i < bits.length; i += 8) {
    var b = 0, j;
    for (j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    data.push(b);
  }
  for (var p = 0; data.length < DATA_CW[ver - 1]; p++) data.push(p % 2 ? 0x11 : 0xEC);
  return data;
}
function buildCodewords(data, ver) {
  var groups = BLOCKS[ver - 1], blist = [], g, k;
  for (g = 0; g < groups.length; g++)
    for (k = 0; k < groups[g][0]; k++) blist.push({ total: groups[g][1], dc: groups[g][2] });
  var dcB = [], off = 0, i, j;
  for (i = 0; i < blist.length; i++) { dcB.push(data.slice(off, off + blist[i].dc)); off += blist[i].dc; }
  var ecB = [];
  for (i = 0; i < blist.length; i++) ecB.push(rsEncode(dcB[i], blist[i].total - blist[i].dc));
  var maxDc = 0, maxEc = 0;
  for (i = 0; i < blist.length; i++) {
    if (blist[i].dc > maxDc) maxDc = blist[i].dc;
    if (blist[i].total - blist[i].dc > maxEc) maxEc = blist[i].total - blist[i].dc;
  }
  var out = [];
  for (i = 0; i < maxDc; i++) for (j = 0; j < blist.length; j++) if (i < dcB[j].length) out.push(dcB[j][i]);
  for (i = 0; i < maxEc; i++) for (j = 0; j < blist.length; j++) if (i < ecB[j].length) out.push(ecB[j][i]);
  return out;
}
var MASKS = [
  function (r, c) { return (r + c) % 2 === 0; },
  function (r, c) { return r % 2 === 0; },
  function (r, c) { return c % 3 === 0; },
  function (r, c) { return (r + c) % 3 === 0; },
  function (r, c) { return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; },
  function (r, c) { return (r * c) % 2 + (r * c) % 3 === 0; },
  function (r, c) { return ((r * c) % 2 + (r * c) % 3) % 2 === 0; },
  function (r, c) { return ((r + c) % 2 + (r * c) % 3) % 2 === 0; }
];
// 15-bit format info, BCH + mask 101010000010010. EC level M = 0b00.
function formatBits(mask) {
  var data = mask & 7, bits = data << 10, g = 0x537, i;
  for (i = 4; i >= 0; i--) if ((bits >> (i + 10)) & 1) bits ^= g << i;
  return (((data << 10) | (bits & 0x3FF)) ^ 0x5412) & 0x7FFF;
}
function buildMatrix(ver, codewords, mask) {
  var n = ver * 4 + 17, m = [], r, c, i, j;
  for (r = 0; r < n; r++) { m.push([]); for (c = 0; c < n; c++) m[r].push(null); }
  function finder(fr, fc) {
    for (var dr = -1; dr <= 7; dr++) for (var dc = -1; dc <= 7; dc++) {
      var rr = fr + dr, cc = fc + dc;
      if (rr < 0 || rr >= n || cc < 0 || cc >= n) continue;
      m[rr][cc] = (0 <= dr && dr <= 6 && (dc === 0 || dc === 6)) ||
                  (0 <= dc && dc <= 6 && (dr === 0 || dr === 6)) ||
                  (2 <= dr && dr <= 4 && 2 <= dc && dc <= 4);
    }
  }
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  for (i = 8; i < n - 8; i++) {
    if (m[i][6] === null) m[i][6] = (i % 2 === 0);
    if (m[6][i] === null) m[6][i] = (i % 2 === 0);
  }
  var pos = ALIGN[ver - 1];
  for (i = 0; i < pos.length; i++) for (j = 0; j < pos.length; j++) {
    var pr = pos[i], pc = pos[j];
    if (m[pr][pc] !== null) continue;
    for (var dr = -2; dr <= 2; dr++) for (var dc = -2; dc <= 2; dc++)
      m[pr + dr][pc + dc] = (Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0));
  }
  // format info
  var f = formatBits(mask);
  function fb(i) { return ((f >> i) & 1) === 1; }
  for (i = 0; i < 15; i++) {
    if (i < 6) m[i][8] = fb(i);
    else if (i < 8) m[i + 1][8] = fb(i);
    else m[n - 15 + i][8] = fb(i);
    if (i < 8) m[8][n - i - 1] = fb(i);
    else if (i < 9) m[8][15 - i] = fb(i);
    else m[8][15 - i - 1] = fb(i);
  }
  m[n - 8][8] = true;
  // data (zigzag, skip timing col 6)
  var mf = MASKS[mask], row = n - 1, bit = 7, idx = 0, dir = -1;
  for (c = n - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    while (true) {
      for (var k = 0; k < 2; k++) {
        if (m[row][c - k] === null) {
          var dark = false;
          if (idx < codewords.length) dark = (((codewords[idx] >>> bit) & 1) === 1);
          if (mf(row, c - k)) dark = !dark;
          m[row][c - k] = dark;
          if (--bit < 0) { idx++; bit = 7; }
        }
      }
      row += dir;
      if (row < 0 || row >= n) { row -= dir; dir = -dir; break; }
    }
  }
  return m;
}
function lostPoint(m) {
  var n = m.length, r, c, lost = 0;
  function runs(get, len) {
    for (var a = 0; a < len; a++) {
      var run = 1, prev = get(a, 0);
      for (var b = 1; b < len; b++) {
        var v = get(a, b);
        if (v === prev) run++;
        else { if (run >= 5) lost += 3 + (run - 5); run = 1; prev = v; }
      }
      if (run >= 5) lost += 3 + (run - 5);
    }
  }
  runs(function (a, b) { return m[a][b]; }, n);
  runs(function (a, b) { return m[b][a]; }, n);
  for (r = 0; r < n - 1; r++) for (c = 0; c < n - 1; c++)
    if (m[r][c] === m[r + 1][c] && m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c + 1]) lost += 3;
  function pat10111010000(vals) {
    return vals[0] && !vals[1] && vals[2] && vals[3] && vals[4] && !vals[5] && vals[6] &&
           !vals[7] && !vals[8] && !vals[9] && !vals[10];
  }
  function pat00001011101(vals) {
    return !vals[0] && !vals[1] && !vals[2] && !vals[3] && vals[4] && !vals[5] && vals[6] &&
           vals[7] && vals[8] && !vals[9] && vals[10];
  }
  for (r = 0; r < n; r++) for (c = 0; c <= n - 11; c++) {
    var h = [], k;
    for (k = 0; k < 11; k++) h.push(m[r][c + k]);
    if (pat10111010000(h) || pat00001011101(h)) lost += 40;
  }
  for (c = 0; c < n; c++) for (r = 0; r <= n - 11; r++) {
    var v = [], k2;
    for (k2 = 0; k2 < 11; k2++) v.push(m[r + k2][c]);
    if (pat10111010000(v) || pat00001011101(v)) lost += 40;
  }
  var dark = 0;
  for (r = 0; r < n; r++) for (c = 0; c < n; c++) if (m[r][c]) dark++;
  lost += Math.floor(Math.abs(100 * dark / (n * n) - 50) / 5) * 10;
  return lost;
}
function qrMatrix(str) {
  var ver, data = null;
  for (ver = 1; ver <= 10; ver++) {
    try { data = encodeData(str, ver); break; }
    catch (e) { if (!/overflow/.test(e.message)) throw e; }
  }
  if (!data) throw new Error("qr: data too long (max ~233 bytes at EC-M)");
  var codewords = buildCodewords(data, ver);
  var best = null, bestLost = Infinity;
  for (var mask = 0; mask < 8; mask++) {
    var bm = buildMatrix(ver, codewords, mask);
    var lp = lostPoint(bm);
    if (lp < bestLost) { bestLost = lp; best = bm; }
  }
  return { matrix: best, version: ver, codewords: codewords };
}
function drawToCanvas(canvas, str, px) {
  var q = qrMatrix(str), m = q.matrix, n = m.length, quiet = 4;
  px = px || 240;
  var scale = Math.max(2, Math.floor(px / (n + quiet * 2)));
  var size = (n + quiet * 2) * scale;
  canvas.width = size; canvas.height = size;
  var ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#000";
  for (var r = 0; r < n; r++) for (var c = 0; c < n; c++)
    if (m[r][c]) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
  return q.version;
}
return { matrix: qrMatrix, draw: drawToCanvas, _fmt: formatBits, _enc: encodeData, _rs: rsEncode, _blocks: BLOCKS };
// test hooks below when run under node
})();
// ---- v5.36: signup-time optional 2FA enrollment ---------------------------
// prepare parks the validated signup server-side (no account created yet);
// confirm finishes it once the user proves the authenticator code works.
// Unchecked box = the plain path above, byte-for-byte the old behavior.
let _suTicket = null;
function showSignup2fa(secret, otpauthUrl) {
  $("pane-signup").hidden = true;
  $("pane-2fa").hidden = true;
  $("pane-signup-2fa").hidden = false;
  $("su2-secret").textContent = (secret.match(/.{1,4}/g) || [secret]).join(" ");
  var qr = $("su2-qr");   // v5.38: QR beside the manual key, same secret
  if (otpauthUrl) {
    try { QRCode2FA.draw(qr, otpauthUrl, 200); qr.hidden = false; }
    catch (e) { qr.hidden = true; }
  } else qr.hidden = true;
  $("su2-code").value = "";
  $("su2-err").textContent = "";
  $("su2-code").focus();
}
async function doSignup2fa(u, e, p, ph) {
  const err = m => { $("su-err").textContent = m; };
  let r;
  try {
    r = await api("/api/auth/signup/prepare",
      { username: u, email: e, password: p, phone: ph, want_2fa: true });
  } catch (ex) { if (!ex.auth) err("can't reach the server"); return; }
  if (!r.ok) {
    if (r.retry_after) { err("slow down — try again in " + r.retry_after + "s"); return; }
    err(r.error || "signup failed");
    return;
  }
  _suTicket = r.ticket;
  showSignup2fa(r.secret, r.otpauth_url);
}
async function doSignup2faConfirm() {
  const code = $("su2-code").value.trim();
  const err = m => { $("su2-err").textContent = m; };
  if (!code) { err("enter the 6-digit code"); return; }
  err("");
  let r;
  try {
    r = await api("/api/auth/signup/confirm", { ticket: _suTicket, code });
  } catch (ex) { if (!ex.auth) err("can't reach the server"); return; }
  if (!r.ok) { err(r.error || "confirmation failed"); return; }
  if (r.recovery_codes && r.recovery_codes.length) {
    // One-time recovery codes, same as Setup's flow — shown once, then the
    // vault. (Server-generated alphanumerics; the Setup panel injects them
    // the same way.)
    const pane = $("pane-signup-2fa");
    pane.innerHTML =
      '<div class="login-sub"><b>2FA is on.</b> Save these recovery codes ' +
      "somewhere safe — each works once if you lose your phone, and they " +
      "won't be shown again:</div>" +
      '<div class="tfa-codes">' +
      r.recovery_codes.map(c => "<div>" + c + "</div>").join("") +
      '</div><button id="su2-done" class="tfa-btn">Done — enter my vault</button>';
    $("su2-done").onclick = () => loginComplete(r);
    return;
  }
  loginComplete(r);
}
$("su2-go").onclick = doSignup2faConfirm;
$("su2-back").onclick = () => {
  $("pane-signup-2fa").hidden = true;
  $("pane-signup").hidden = false;
};
$("su2-code").addEventListener("keydown", e => { if (e.key === "Enter") doSignup2faConfirm(); });
$("su-go").onclick = doSignup;
$("su-user").addEventListener("keydown", e => { if (e.key === "Enter") $("su-email").focus(); });
$("su-email").addEventListener("keydown", e => { if (e.key === "Enter") $("su-pass").focus(); });
$("su-pass").addEventListener("keydown", e => { if (e.key === "Enter") $("su-phone").focus(); });
$("su-phone").addEventListener("keydown", e => { if (e.key === "Enter") doSignup(); });
let _tfaChallenge = null;
async function do2fa() {
  const c = $("tfa-code").value.trim();
  if (!c) { $("tfa-err").textContent = "enter the 6-digit code"; return; }
  $("tfa-err").textContent = "";
  try {
    const r = await api("/api/auth/2fa/challenge", { challenge: _tfaChallenge, code: c });
    if (!r.ok) { $("tfa-err").textContent = r.error || "bad code"; return; }
    loginComplete(r);
  } catch (ex) {
    if (!ex.auth) $("tfa-err").textContent = "can't reach the server";
  }
}
$("tfa-go").onclick = do2fa;
$("tfa-code").addEventListener("keydown", e => { if (e.key === "Enter") do2fa(); });
function hideLogin() {
  $("login-overlay").classList.remove("show");
  $("login-err").textContent = "";
  $("login-pass").value = "";
}
function updateUserMenu() {
  const sec = $("user-section");
  // v5.27: the share key is a hidden owner-only path now — players never
  // see it. In local mode (no accounts) the button stays as it always was.
  const keyBtn = $("menu-key");
  if (keyBtn) keyBtn.style.display = (PUBLIC_MODE && ME && !ME.is_owner) ? "none" : "";
  // v5.27: Setup → Users… is owner-only. The button is hidden for everyone
  // else; the server re-checks owner on the panel's API calls too.
  const usersBtn = $("menu-users");
  if (usersBtn) usersBtn.hidden = !(ME && ME.is_owner);
  const inboxBtn = $("menu-feedback-inbox");
  if (inboxBtn) inboxBtn.hidden = !(ME && ME.is_owner);
  const replyBtn = $("menu-feedback-notifications");
  if (replyBtn) replyBtn.hidden = !(ME && !ME.is_owner);
  if (ME) refreshFeedbackNotice();
  if (!ME) { sec.hidden = true; return; }
  sec.hidden = false;
  $("user-name").textContent = (ME.is_owner ? "\u2B50 " : "") +
    (ME.totp_enabled ? "\u{1F510} " : "") + ME.username;
  $("world-label").textContent = ME.world === "commons"
    ? "\u{1F310} Commons (shared)" : "\u{1F512} My vault";
}
// true when the HUD may boot; in public mode without a session this parks
// on the login overlay until the user logs in.
async function authGate() {
  let me;
  try {
    const r = await fetch("/api/auth/me");
    me = await r.json();
  } catch (e) { return true; }  // server unreachable — init's catch reports it
  PUBLIC_MODE = !!me.public_mode;
  if (!PUBLIC_MODE || (me.logged_in && me.username)) {
    ME = me.logged_in
      ? { username: me.username, is_owner: me.is_owner, world: me.world || "private",
          email: me.email || "", totp_enabled: !!me.totp_enabled }
      : null;
    updateUserMenu();
    return true;
  }
  showLogin();
  return await new Promise(resolve => { window._loginResolve = resolve; });
}
let _loginCooldownTimer = null;  // v5.27.1: visible cooldown, no blind tapping
function startLoginCooldown(secs) {
  const btn = $("login-go"), err = $("login-err");
  if (_loginCooldownTimer) clearTimeout(_loginCooldownTimer);
  btn.disabled = true;
  let left = Math.max(1, Math.ceil(secs));
  const tick = () => {
    if (left <= 0) {
      btn.disabled = false;
      btn.textContent = "Log in";
      err.textContent = "";
      _loginCooldownTimer = null;
      return;
    }
    btn.textContent = "Wait " + left + "s";
    err.textContent = "slow down \u2014 try again in " + left + "s";
    left--;
    _loginCooldownTimer = setTimeout(tick, 1000);
  };
  tick();
}
async function doLogin() {
  if (_loginCooldownTimer) return;  // cooling down — the timer owns the button
  const u = $("login-user").value.trim().toLowerCase();
  const p = $("login-pass").value;
  if (!u || !p) { $("login-err").textContent = "enter a username and password"; return; }
  $("login-err").textContent = "";
  try {
    const r = await api("/api/auth/login", { username: u, password: p });
    if (!r.ok) {
      if (r.retry_after) { startLoginCooldown(r.retry_after); return; }
      if (r.need_2fa) {
        // v5.30: password was right, but this account has 2FA on.
        _tfaChallenge = r.challenge;
        $("pane-login").hidden = true;
        $("pane-2fa").hidden = false;
        $("tfa-code").value = "";
        $("tfa-err").textContent = "";
        setTimeout(() => $("tfa-code").focus(), 50);
        return;
      }
      const left = (typeof r.tries_left === "number")
        ? " \u2014 " + r.tries_left + (r.tries_left === 1 ? " try" : " tries") + " left"
        : "";
      $("login-err").textContent = (r.error || "login failed") + left;
      return;
    }
    loginComplete(r);
  } catch (e) {
    if (!e.auth) $("login-err").textContent = "can't reach the server";
  }
}
$("login-go").onclick = doLogin;
$("login-user").addEventListener("keydown", e => { if (e.key === "Enter") $("login-pass").focus(); });
$("login-pass").addEventListener("keydown", e => { if (e.key === "Enter") doLogin(); });
// ---- v5.56: owner device registration ------------------------------------
$("login-newdevice").onclick = () => {
  $("pane-login").hidden = true;
  $("pane-device").hidden = false;
  $("dev-err").textContent = "";
  setTimeout(() => $("dev-code").focus(), 50);
};
$("dev-back").onclick = () => {
  $("pane-device").hidden = true;
  $("pane-login").hidden = false;
};
async function doDeviceRegister() {
  const u = $("login-user").value.trim().toLowerCase();
  const p = $("login-pass").value;
  const code = $("dev-code").value.trim().toLowerCase();
  const label = $("dev-label").value.trim();
  const err = $("dev-err");
  err.textContent = "";
  if (!u || !p) { err.textContent = "enter your username and password first"; return; }
  if (!code) { err.textContent = "enter the one-time code"; return; }
  try {
    const r = await api("/api/auth/device/register",
      { username: u, password: p, code: code, label: label });
    if (!r.ok) {
      err.textContent = r.error || "registration failed";
      return;
    }
    toast("device registered" + (r.label ? " as " + r.label : ""));
    location.reload();  // device cookie + session are set — lands logged in
  } catch (e) {
    err.textContent = (e && e.auth) ? "session issue — try again" : "can't reach the server";
  }
}
$("dev-go").onclick = doDeviceRegister;
$("dev-code").addEventListener("keydown", e => { if (e.key === "Enter") doDeviceRegister(); });
$("btn-logout").onclick = async () => {
  // POST (with a body) — the server only implements /api/auth/logout under
  // POST; a bodyless GET answers "not found" and the session survives.
  try { await api("/api/auth/logout", {}); } catch (e) {}
  location.reload();  // the gate shows the login overlay on the way back in
};
$("btn-world-switch").onclick = async () => {
  if (!ME) return;
  const next = ME.world === "commons" ? "private" : "commons";
  try {
    const r = await api("/api/auth/world", { world: next });
    if (!r.ok) { toast(r.error || "switch failed"); return; }
  } catch (e) { if (e.auth) return; toast("switch failed"); return; }
  location.reload();  // boot fresh into the other world
};
$("btn-change-pass").onclick = async () => {
  const oldp = prompt("Current password:");
  if (oldp === null) return;
  const np = prompt("New password (6-1024 characters):");
  if (np === null) return;
  try {
    const r = await api("/api/auth/change-password", { old: oldp, new: np });
    toast(r.ok ? "password changed" : (r.error || "change failed"));
  } catch (e) { if (!e.auth) toast("change failed"); }
};

// ---- v5.30: two-factor auth panel (Setup → Two-factor auth…) ----------------
// Optional per user. Setup shows the secret once; enabling shows 8 one-time
// recovery codes once. The server never shows either of them again.
function close2fa() { $("tfa-overlay").classList.remove("show"); }
$("tfa-close").onclick = close2fa;
async function open2fa() {
  const body = $("tfa-body");
  $("tfa-overlay").classList.add("show");
  if (ME && ME.totp_enabled) {
    body.innerHTML =
      '<div class="tfa-text">2FA is <b>on</b> for this account. ' +
      'Logins ask for your password plus a 6-digit code.</div>' +
      '<button id="tfa-disable-go" class="tfa-btn tfa-danger">Disable 2FA</button>' +
      '<div id="tfa-msg" class="tfa-err"></div>';
    $("tfa-disable-go").onclick = tfaDisableForm;
    return;
  }
  body.innerHTML =
    '<div class="tfa-text">Add a second step to logins: after your password, ' +
    "you'll enter a 6-digit code from an authenticator app " +
    '(Google Authenticator, Authy, 1Password, …).</div>' +
    '<button id="tfa-setup-go" class="tfa-btn">Set up 2FA</button>' +
    '<div id="tfa-msg" class="tfa-err"></div>';
  $("tfa-setup-go").onclick = tfaSetup;
}
$("btn-2fa").onclick = open2fa;
async function tfaSetup() {
  const body = $("tfa-body");
  let r;
  try { r = await api("/api/auth/2fa/setup", {}); }
  catch (e) { if (!e.auth) $("tfa-msg").textContent = "can't reach the server"; return; }
  if (!r.ok) { $("tfa-msg").textContent = r.error || "setup failed"; return; }
  const spaced = (r.secret.match(/.{1,4}/g) || [r.secret]).join(" ");
  body.innerHTML =
    '<div class="tfa-text">1. Open your authenticator app, add an account — ' +
    'scan the code or type the key:</div>' +
    '<canvas id="tfa-qr" class="tfa-qr"' + (r.otpauth_url ? "" : " hidden") + "></canvas>" +
    '<div class="tfa-secret">' + spaced + '</div>' +
    '<div class="tfa-text">2. Enter the 6-digit code it shows:</div>' +
    '<input id="tfa-confirm-code" class="tfa-input" inputmode="text" ' +
    'placeholder="123456" maxlength="12" autocapitalize="none" autocorrect="off">' +
    '<button id="tfa-confirm-go" class="tfa-btn">Confirm &amp; turn on</button>' +
    '<div id="tfa-msg" class="tfa-err"></div>';
  if (r.otpauth_url) {  // v5.38: QR beside the manual key, same secret
    try { QRCode2FA.draw($("tfa-qr"), r.otpauth_url, 200); }
    catch (e) { $("tfa-qr").hidden = true; }
  }
  $("tfa-confirm-go").onclick = async () => {
    const code = $("tfa-confirm-code").value.trim();
    if (!code) { $("tfa-msg").textContent = "enter the 6-digit code"; return; }
    let r2;
    try { r2 = await api("/api/auth/2fa/enable", { code }); }
    catch (e) { if (!e.auth) $("tfa-msg").textContent = "can't reach the server"; return; }
    if (!r2.ok) { $("tfa-msg").textContent = r2.error || "bad code"; return; }
    ME.totp_enabled = true;
    updateUserMenu();
    body.innerHTML =
      '<div class="tfa-text"><b>2FA is on.</b> Save these recovery codes ' +
      "somewhere safe — each works once if you lose your phone, and they " +
      "won't be shown again:</div>" +
      '<div class="tfa-codes">' +
      r2.recovery_codes.map(c => "<div>" + c + "</div>").join("") +
      '</div><button id="tfa-done" class="tfa-btn">Done</button>';
    $("tfa-done").onclick = close2fa;
  };
  $("tfa-confirm-code").addEventListener("keydown",
    e => { if (e.key === "Enter") $("tfa-confirm-go").click(); });
  setTimeout(() => $("tfa-confirm-code").focus(), 50);
}
function tfaDisableForm() {
  const body = $("tfa-body");
  body.innerHTML =
    '<div class="tfa-text">Enter your password and a current 6-digit code ' +
    "(or one recovery code) to turn 2FA off:</div>" +
    '<input id="tfa-dis-pass" type="password" class="tfa-input" placeholder="password" autocomplete="current-password">' +
    '<input id="tfa-dis-code" class="tfa-input" inputmode="text" placeholder="123456 or recovery code" maxlength="12" autocapitalize="none" autocorrect="off" spellcheck="false">' +
    '<button id="tfa-dis-go" class="tfa-btn tfa-danger">Disable 2FA</button>' +
    '<div id="tfa-msg" class="tfa-err"></div>';
  $("tfa-dis-go").onclick = async () => {
    const pw = $("tfa-dis-pass").value, code = $("tfa-dis-code").value.trim();
    if (!pw || !code) { $("tfa-msg").textContent = "enter both"; return; }
    let r;
    try { r = await api("/api/auth/2fa/disable", { password: pw, code }); }
    catch (e) { if (!e.auth) $("tfa-msg").textContent = "can't reach the server"; return; }
    if (!r.ok) { $("tfa-msg").textContent = r.error || "disable failed"; return; }
    ME.totp_enabled = false;
    updateUserMenu();
    close2fa();
    toast("2FA off");
  };
}

// ---- v5.27: owner Users panel -------------------------------------------
// Setup → Users… is visible only to the owner (see updateUserMenu); the
// server re-checks owner on every call, so non-owners can never reach it.
const _USERNAME_RE = /^[a-z0-9_-]{3,24}$/;  // matches the server's _USERNAME_RE
function openUsers() {
  $("nu-err").textContent = "";
  $("users-overlay").classList.add("show");
  refreshUsers();
  refreshDevices();
}
function closeUsers() { $("users-overlay").classList.remove("show"); }
async function refreshUsers() {
  const list = $("users-list");
  list.innerHTML = '<div class="users-loading">loading…</div>';
  let r;
  try { r = await api("/api/auth/users"); }
  catch (e) {
    list.innerHTML = '<div class="users-loading">' +
      (e && e.auth ? "session expired — log in again" : "couldn't reach the server") + "</div>";
    return;
  }
  if (!r.ok) {
    list.innerHTML = '<div class="users-loading">' + esc(r.error || "couldn't load users") + "</div>";
    return;
  }
  list.innerHTML = "";
  (r.users || []).forEach(u => {
    const row = document.createElement("div");
    row.className = "u-row";
    const badge = u.is_owner ? ' <span class="u-owner">⭐ owner</span>' : "";
    const created = u.created ? String(u.created).slice(0, 10) : "—";
    row.innerHTML = '<span class="u-name">' + esc(u.username) + badge + "</span>" +
      '<span class="u-date">' + esc(created) + '</span><span class="u-sp"></span>';
    if (!u.is_owner) {
      const rp = document.createElement("button");
      rp.className = "u-btn"; rp.textContent = "Reset pw";
      rp.onclick = () => resetUserPw(u.username);
      const del = document.createElement("button");
      del.className = "u-btn u-danger"; del.textContent = "Delete";
      del.onclick = () => deleteUser(u.username);
      row.appendChild(rp);
      row.appendChild(del);
    }
    list.appendChild(row);
  });
  if (!list.children.length)
    list.innerHTML = '<div class="users-loading">no users yet</div>';
}
// ---- v5.56: owner device registration ------------------------------------
// The owner login only works from registered devices. Enroll a new one
// with a one-time code minted here; revoke a lost one here.
async function refreshDevices() {
  const list = $("devices-list");
  list.innerHTML = '<div class="users-loading">loading…</div>';
  $("dev-code-wrap").hidden = true;
  let r;
  try { r = await api("/api/auth/devices"); }
  catch (e) {
    list.innerHTML = '<div class="users-loading">couldn\'t load devices</div>';
    return;
  }
  if (!r.ok) {
    list.innerHTML = '<div class="users-loading">' + esc(r.error || "couldn't load devices") + "</div>";
    return;
  }
  list.innerHTML = "";
  (r.devices || []).forEach(d => {
    const row = document.createElement("div");
    row.className = "u-row";
    const seen = d.last_seen ? new Date(d.last_seen * 1000).toLocaleDateString() : "—";
    const thisMark = d.this_device ? ' <span class="dev-this">← this device</span>' : "";
    row.innerHTML = '<span class="u-name">' + esc(d.label || "Device") + thisMark + "</span>" +
      '<span class="u-date">last seen ' + esc(seen) + '</span><span class="u-sp"></span>';
    const rev = document.createElement("button");
    rev.className = "u-btn u-danger"; rev.textContent = "Revoke";
    rev.onclick = () => revokeDevice(d.id, d.label);
    row.appendChild(rev);
    list.appendChild(row);
  });
  if (!list.children.length)
    list.innerHTML = '<div class="users-loading">no devices yet — your next owner login registers this one</div>';
}
async function enrollDevice() {
  const wrap = $("dev-code-wrap"), out = $("dev-code-out");
  wrap.hidden = true;
  let r;
  try { r = await api("/api/auth/device/enroll-code", {}); }
  catch (e) { toast("couldn't reach the server"); return; }
  if (!r.ok) { toast(r.error || "enroll failed"); return; }
  out.textContent = r.code;
  wrap.hidden = false;
}
async function revokeDevice(id, label) {
  if (!confirm("Revoke '" + (label || "device") + "'? It will be signed out everywhere immediately. You can re-enroll it later.")) return;
  try {
    const r = await api("/api/auth/device/revoke", { device_id: id });
    if (!r.ok) { toast(r.error || "revoke failed"); return; }
    toast("device revoked");
    refreshDevices();
  } catch (e) { toast("revoke failed"); }
}
$("dev-enroll-btn").onclick = enrollDevice;
async function createUser() {
  // same rules as the server: trim + lowercase, then the strict charset.
  // A created account works immediately — no approval, no pending state.
  const uname = $("nu-user").value.trim().toLowerCase();
  const pw = $("nu-pass").value;
  const err = $("nu-err");
  err.textContent = "";
  if (!_USERNAME_RE.test(uname)) {
    err.textContent = "username: 3–24 chars, a–z 0–9 _ - only";
    return;
  }
  if (pw.length < 6 || pw.length > 1024) { err.textContent = "password must be 6-1024 characters"; return; }
  let r;
  try { r = await api("/api/auth/register", { username: uname, password: pw }); }
  catch (e) {
    err.textContent = (e && e.auth) ? "session expired — log in again" : "couldn't reach the server";
    return;
  }
  if (!r.ok) { err.textContent = r.error || "create failed"; return; }  // 409: name taken
  $("nu-user").value = ""; $("nu-pass").value = "";
  toast("user " + uname + " created — they can log in now");
  refreshUsers();
}
async function resetUserPw(username) {
  const np = prompt("New password for " + username + " (6-1024 characters):");
  if (np === null) return;
  try {
    const r = await api("/api/auth/reset-password", { username: username, new: np });
    toast(r.ok ? "password reset for " + username : (r.error || "reset failed"));
  } catch (e) { if (!e.auth) toast("reset failed"); }
}
async function deleteUser(username) {
  if (!confirm("Delete user " + username + "?\n\nTheir account is removed immediately and their vault is archived on the server.")) return;
  try {
    const r = await api("/api/auth/delete", { username: username });
    if (!r.ok) { toast(r.error || "delete failed"); return; }
    toast("deleted " + username);
    refreshUsers();
  } catch (e) { if (!e.auth) toast("delete failed"); }
}
$("menu-users").onclick = () => { closeOverlays(); openUsers(); };
$("users-close").onclick = closeUsers;
$("nu-go").onclick = createUser;
$("nu-user").addEventListener("keydown", e => { if (e.key === "Enter") $("nu-pass").focus(); });
$("nu-pass").addEventListener("keydown", e => { if (e.key === "Enter") createUser(); });

// ---- v5.8: synthesized sound effects — Web Audio, zero audio files --------
// Every sound is generated: UI blips, paint ticks, generate whoosh, undo/redo
// sweeps, save chirp, error buzz, NPC mumbles (simlish-style), bird chirps,
// water splash, and a looped wind ambience. No downloads, works offline.
const Sfx = (() => {
  let ctx = null, master = null, noiseBuf = null, ambNodes = null, lastTick = 0, recDest = null;
  const cfg = { muted: false, vol: 0.7, amb: false };
  try { Object.assign(cfg, JSON.parse(localStorage.getItem("crumbs_sfx") || "{}")); } catch (e) {}
  const save = () => { try { localStorage.setItem("crumbs_sfx", JSON.stringify(cfg)); } catch (e) {} };

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC();
      master = ctx.createGain();
      master.connect(ctx.destination);
      applyCfg();
    }
    if (ctx.state === "suspended") ctx.resume();
    return true;
  }
  function applyCfg() {
    if (master) master.gain.setTargetAtTime(cfg.muted ? 0 : cfg.vol * cfg.vol, ctx.currentTime, 0.02);
  }
  // iOS wakes audio only inside a user gesture — arm it on every touch.
  window.addEventListener("pointerdown", ensure, { capture: true });

  function tone(o) {
    if (!ensure() || cfg.muted) return;
    const t0 = ctx.currentTime + (o.at || 0);
    const osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = o.t || "sine";
    osc.frequency.setValueAtTime(o.f, t0);
    if (o.f2) osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.f2), t0 + o.d);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(o.g || 0.15, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.d);
    osc.connect(g); g.connect(master);
    osc.start(t0); osc.stop(t0 + o.d + 0.05);
  }
  function noiseBufGet() {
    if (!noiseBuf) {
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const ch = noiseBuf.getChannelData(0);
      for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    }
    return noiseBuf;
  }
  function noise(o) {
    if (!ensure() || cfg.muted) return;
    const t0 = ctx.currentTime + (o.at || 0);
    const src = ctx.createBufferSource(); src.buffer = noiseBufGet(); src.loop = true;
    const flt = ctx.createBiquadFilter();
    flt.type = o.type || "bandpass";
    flt.frequency.setValueAtTime(o.fc || 1200, t0);
    flt.Q.value = o.q || 0.8;
    if (o.fc2) flt.frequency.exponentialRampToValueAtTime(o.fc2, t0 + o.d);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(o.g || 0.15, t0 + o.d * 0.25);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.d);
    src.connect(flt); flt.connect(g); g.connect(master);
    src.start(t0); src.stop(t0 + o.d + 0.05);
  }

  function ambStart() {
    if (!ensure() || ambNodes) return;
    const src = ctx.createBufferSource(); src.buffer = noiseBufGet(); src.loop = true;
    const flt = ctx.createBiquadFilter(); flt.type = "lowpass"; flt.frequency.value = 320; flt.Q.value = 0.4;
    const g = ctx.createGain(); g.gain.value = 0.05;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
    const lfoG = ctx.createGain(); lfoG.gain.value = 140;
    lfo.connect(lfoG); lfoG.connect(flt.frequency);
    src.connect(flt); flt.connect(g); g.connect(master);
    src.start(); lfo.start();
    const timer = setInterval(() => { if (!cfg.muted && Math.random() < 0.5) api.chirp(); }, 9000);
    ambNodes = { src, lfo, timer };
  }
  function ambStop() {
    if (!ambNodes) return;
    try { ambNodes.src.stop(); ambNodes.lfo.stop(); } catch (e) {}
    clearInterval(ambNodes.timer);
    ambNodes = null;
  }

  const api = {
    tap()      { tone({ f: 700, t: "square", d: 0.05, g: 0.07 }); },
    paint()    { const n = performance.now(); if (n - lastTick < 110) return; lastTick = n;
                 noise({ d: 0.06, g: 0.09, fc: 2600, q: 1.2 }); },
    generate() { noise({ d: 0.7, g: 0.2, fc: 400, fc2: 3800, q: 1.5 });
                 tone({ f: 180, f2: 720, t: "triangle", d: 0.5, g: 0.09, at: 0.1 }); },
    undo()     { tone({ f: 520, f2: 260, d: 0.14, g: 0.13 }); },
    redo()     { tone({ f: 260, f2: 520, d: 0.14, g: 0.13 }); },
    save()     { tone({ f: 880, d: 0.09, g: 0.13 }); tone({ f: 1174, d: 0.12, g: 0.13, at: 0.09 }); },
    error()    { tone({ f: 130, t: "sawtooth", d: 0.22, g: 0.15 }); },
    splash()   { noise({ d: 0.25, g: 0.16, fc: 900, type: "lowpass" }); },
    chirp()    { const f = 2200 + Math.random() * 1200;
                 tone({ f, f2: f * 1.6, d: 0.09, g: 0.06 });
                 tone({ f: f * 1.6, f2: f * 0.9, d: 0.11, g: 0.05, at: 0.09 }); },
    // simlish-style NPC mumble: a few wobbly syllables at speech pitch
    mumble(n)  {
      if (!ensure() || cfg.muted) return;
      let at = 0;
      n = n || 3 + Math.floor(Math.random() * 3);
      for (let i = 0; i < n; i++) {
        const f = 140 + Math.random() * 160, d = 0.09 + Math.random() * 0.12;
        tone({ f, f2: f * (0.7 + Math.random() * 0.7), t: "triangle", d, g: 0.15, at });
        at += d + 0.03 + Math.random() * 0.05;
      }
    },
    isMuted()  { return cfg.muted; },
    // v5.53: auto clips — tap the master bus into a MediaStreamDestination so
    // the recorder captures game SFX/music. Melody's speechSynthesis voice is
    // NOT routable (browsers expose no tap for it), so her words burn in as
    // captions instead.
    recStream() {
      if (!ensure()) return null;
      try {
        if (!recDest) { recDest = ctx.createMediaStreamDestination(); master.connect(recDest); }
        return recDest.stream;
      } catch (e) { return null; }
    },
    getVol()   { return cfg.vol; },
    ambOn()    { return cfg.amb; },
    toggleMute() { cfg.muted = !cfg.muted; ensure(); applyCfg(); save(); return cfg.muted; },
    setVol(v)  { cfg.vol = Math.max(0, Math.min(1, v)); ensure(); applyCfg(); save(); },
    toggleAmb() { cfg.amb = !cfg.amb; ensure(); if (cfg.amb) ambStart(); else ambStop(); save(); return cfg.amb; },
    syncAmb()  { if (cfg.amb) ambStart(); },
  };
  return api;
})();

async function refresh() {
  const m = await api("/api/map");
  W = m.width; H = m.height;
  tiles = m.tiles; objects = m.objects; coll = m.collision;
  // v5.46: the meaning + hazard grids ride the same snapshot — a resize,
  // undo, or map switch replaces all three atomically.
  semGrid = m.semantic || []; hazGrid = m.hazard || [];
  if (m.semantic_settings) semSettings = m.semantic_settings;
  if (m.semantic_seed != null) semSeed = m.semantic_seed;
  markBaseDirty();   // v5.41: whole grid replaced — full base redraw
  invalidateHeroes();   // v5.41: objects grid replaced
  tilePx = Math.min(tilePx, maxTilePx());   // v5.41: huge map, smaller tiles
  $("rw").value = W; $("rh").value = H;
  fitTiles();
  // v3.0: note which animated custom tiles are on the map so the anim
  // tick knows whether a redraw is worthwhile (64x64 = 4096 tiles)
  animOnMap = new Set();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const t = customById[tiles[y][x]];
    if (t && t.frames > 1) animOnMap.add(tiles[y][x]);
  }
  rebuildFxOnMap();   // v5.37: tiles carrying animator FX overdraw live too
  render();
  refreshHeight();   // v5.10: elevation grid follows every map reload
}

// v5.0: the seed's own ground per cell — what the eraser restores.
// Fetched after generate/resize/load/undo/redo; the erase preview paints
// from this cache and the server re-resolves on pointer-up.
let naturalGrid = [];
async function loadNatural() {
  try {
    const r = await api("/api/natural");
    if (r.ok && r.natural) naturalGrid = r.natural;
  } catch (e) { /* offline — keep last known */ }
}

// v5.0: undo/redo can change everything — map, patrols, traits, rules,
// game rules, world, seed — so reload the whole design state.
async function refreshAll() {
  moveArmed = null;
  await refresh();
  await loadNatural();
  try { await loadSemantic(); } catch (e) {}   // v5.46: pools + seed (ghost parity)
  renderSemDock();   // v5.46: the dock follows undo/redo/resize too
  try { await loadPatrols(); } catch (e) {}
  try { await loadItems(); } catch (e) {}    // v5.13: gear sidecars
  try { await loadNpcs(); } catch (e) {}
  try { if (typeof melodyPlayerPollStart === "function") melodyPlayerPollStart(); } catch (e) {}
  await loadTraits();
  await loadNames();   // v5.1: per-instance names
  await refreshRules();
  await loadGameRules();
  await loadWorld();
  renderSelCard();     // v5.1: the tray card follows undo/redo too
  renderInspect();
  refreshBudget();     // v5.47: the strip follows undo/redo/resize too
  render();
}

// v3.0: animator — which frame of a tile is showing right now
function frameIdx(t) { return Math.floor(performance.now() / t.frame_ms) % t.frames; }
// v5.37: animator FX — per-tile color/action/magic. Normalized view of the
// tile's fx record; null when absent or all-default (nothing to draw).
const FX_DEFAULT = { hue: 0, sat: 100, bri: 100, act: "none", magic: null };
function tileFx(id) {
  const t = customById[id];
  const f = t && t.fx;
  if (!f) return null;
  const n = Object.assign({}, FX_DEFAULT, f);
  if (n.hue === 0 && n.sat === 100 && n.bri === 100 &&
      n.act === "none" && !n.magic) return null;
  return n;
}
// v5.37: which tiles layer ids carry FX (rebuilt on map load / paint).
function rebuildFxOnMap() {
  fxOnMap = new Set();
  if (!tiles.length) return;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const id = tiles[y][x];
    if (id != null && tileHasMotion(id)) fxOnMap.add(id);
  }
}
// v5.43: animation states — Rive-style states with transitions, ONE data
// model shared by the beginner cards and the advanced animator. A tile's
// anim record is {v, default, states: {idle, walk, sleep, talk, hurt,
// magic}, transitions}. Fallback chain: states[state] -> states[default]
// -> the legacy per-tile fx (so pre-state tiles keep their look).
const ANIM_STATES = ["idle", "walk", "sleep", "talk", "hurt", "magic"];
const ANIM_STATE_DEFAULTS = { act: "none", amp: 100, hue: 0, sat: 100,
                              bri: 100, magic: null, frame_ms: 400,
                              frames: null,
                              // v5.44: the filmstrip fields — FX layers,
                              // tween steps, per-frame mods. Pass through
                              // untouched; null/0 = absent.
                              fx_layers: null, tween_steps: 0,
                              frame_mods: null };
// v5.44: tag chips — the six states, labeled for thumbs (never rows).
const ANIM_TAG_META = {
  idle:  { emoji: "🌿", label: "Idle" },
  walk:  { emoji: "🚶", label: "Walk" },
  sleep: { emoji: "😴", label: "Sleep" },
  talk:  { emoji: "💬", label: "Talk" },
  hurt:  { emoji: "💥", label: "Hurt" },
  magic: { emoji: "✨", label: "Magic" },
};
function stateParams(t, state) {
  const base = Object.assign({}, ANIM_STATE_DEFAULTS);
  const A = t && t.anim, S = A && A.states;
  const sd = S && (S[state] || S[A.default] || S.idle);
  if (sd) {
    base.frame_ms = (t && t.frame_ms) || 400;
    return Object.assign(base, sd);
  }
  // no state record — the legacy fx is the look, for every state
  const f = Object.assign({}, FX_DEFAULT, t && t.fx);
  base.act = f.act; base.hue = f.hue; base.sat = f.sat; base.bri = f.bri;
  base.magic = f.magic;
  base.frame_ms = (t && t.frame_ms) || 400;
  return base;
}
// v5.44: the filmstrip's sequence — the state's explicit frames list
// (validated against the art on disk) or every frame in order. Positions
// in this list are what per-frame mods and strip ops address.
function filmstripFrames(t, state) {
  const n = (t && t.frames) || 1;
  const p = stateParams(t, state);
  const fl = p.frames;
  if (Array.isArray(fl) && fl.length) {
    const seq = fl.filter(f => Number.isInteger(f) && f >= 0 && f < n);
    if (seq.length) return seq;
  }
  const seq = [];
  for (let i = 0; i < n; i++) seq.push(i);
  return seq;
}
// v5.44: the per-frame mods for one strip position ({ms?, hue?, sat?,
// bri?} — "apply to this frame"), or null. Keys may be ints or strings.
function frameModsFor(p, pos) {
  const mods = (p && p.frame_mods && typeof p.frame_mods === "object")
    ? p.frame_mods : {};
  const m = mods[pos] !== undefined ? mods[pos] : mods[String(pos)];
  return (m && typeof m === "object") ? m : null;
}
// v5.44: the tween-aware playhead — which strip position is showing, its
// file, its duration, and the crossfade into the next frame. Each frame's
// slot splits into (steps+1) equal ticks (the frame, then its in-betweens),
// so tweening never changes the loop's total time — it just gets smoother.
// `now` may be passed explicitly (tests, frozen strip scrubbing).
function stateTick(t, state, now) {
  const p = stateParams(t, state);
  const seq = filmstripFrames(t, state);
  const n = seq.length;
  const durs = seq.map((f, j) => {
    const m = frameModsFor(p, j) || {};
    return Math.max(80, Math.min(2000, +m.ms || p.frame_ms || 400));
  });
  const total = durs.reduce((a, b) => a + b, 0) || 400;
  const s = Math.max(0, Math.min(4, p.tween_steps | 0));
  let tt = (now === undefined ? performance.now() : now) % total;
  if (tt < 0) tt += total;
  let j = 0;
  while (j < n - 1 && tt >= durs[j]) { tt -= durs[j]; j++; }
  const tick = durs[j] / (s + 1);
  const k = Math.min(s, Math.floor(tt / tick));
  return { pos: j, file: seq[j], ms: durs[j], step: k,
           blend: (s ? k / (s + 1) : 0), bfile: seq[(j + 1) % n],
           bpos: (j + 1) % n, steps: s, phase: j / n, n: n };
}
// v5.43: which frame of a state is showing — honors the state's own
// frame list (sleep can freeze on frame 0) and its own timing.
// v5.44: delegates to the tween-aware playhead so per-frame timing reads
// on the map too (the map skips the crossfade itself).
function stateFrameIdx(t, state, now) {
  return stateTick(t, state, now).file;
}
function stateTileImage(id, state) {
  const ct = customById[id];
  if (ct) {
    const fr = ensureFrames(ct);   // v5.2: lazy — painted tiles fetch on demand
    // v5.43: clamp — a state's frame list can outrun the art on disk
    const idx = fr && fr.length ? Math.min(stateFrameIdx(ct, state || "idle"), fr.length - 1) : 0;
    const im = fr && fr[idx];
    return (im && im.complete && im.naturalWidth) ? im : null;
  }
  return tileFrameImage(id);
}
// v5.61.0: rig-aware image — resolves action+direction through the character
// rig to a frame index. Falls back to stateTileImage when no rig applies.
function rigTileImage(id, action, direction, now) {
  const ct = customById[id];
  if (ct && ct.rig && ct.rig.actions) {
    const fr = ensureFrames(ct);
    if (!fr || !fr.length) return null;
    const idx = Math.min(rigFrameIdx(ct, action, direction, now), fr.length - 1);
    const im = fr[idx];
    return (im && im.complete && im.naturalWidth) ? im : null;
  }
  return stateTileImage(id, action);
}
// v5.43: any visible motion on this tile — legacy fx OR a state record
// with a non-still state. Drives the map overdraw set.
function tileHasMotion(id) {
  if (tileFx(id)) return true;
  const t = customById[id];
  const S = t && t.anim && t.anim.states;
  if (!S) return false;
  return Object.keys(S).some(s => {
    const p = S[s] || {};
    // v5.44: a lone FX layer counts as motion even with act "none"
    return (p.act && p.act !== "none") || !!p.magic ||
           (p.fx_layers && p.fx_layers.some(l => l && l.visible !== false)) ||
           !!p.tween_steps;
  });
}
// v5.43: Rive-style state blend — numeric params lerp, act/magic/frames
// cut at the midpoint. `t` is 0..1.
function animLerpParams(a, b, t) {
  const o = {};
  ["amp", "hue", "sat", "bri", "frame_ms"].forEach(k => {
    o[k] = a[k] + (b[k] - a[k]) * t;
  });
  o.act = t < 0.5 ? a.act : b.act;
  o.magic = t < 0.5 ? a.magic : b.magic;
  o.frames = t < 0.5 ? a.frames : b.frames;
  // v5.44: the filmstrip fields cut at the midpoint with the motion
  o.fx_layers = t < 0.5 ? a.fx_layers : b.fx_layers;
  o.tween_steps = t < 0.5 ? a.tween_steps : b.tween_steps;
  o.frame_mods = t < 0.5 ? a.frame_mods : b.frame_mods;
  return o;
}
// v5.43: which animation state a patrol stop triggers — an explicit
// per-stop state wins; otherwise sleep mode -> Sleep, stand -> Idle.
function npcAnimStateFor(pz) {
  if (pz && pz.state && ANIM_STATES.indexOf(pz.state) >= 0) return pz.state;
  return (pz && pz.mode === "sleep") ? "sleep" : "idle";
}
// v5.43: flip an NPC's state with a blend from the previous one.
function setNpcState(n, st, now) {
  if (n.animState === st) return;
  const prev = n.animState || "walk";
  n.animState = st;
  n.animBlend = { from: prev, at: (now === undefined ? performance.now() : now),
                  ms: 150 };
}
// v5.37: draw a custom tile sprite with its animator FX — magic aura behind,
// action transform, color filter. Map, NPCs, objects, hero, and the tray
// preview all come through here so FX reads the same everywhere.
// v5.43: state-aware — `state` picks the animation state (default idle),
// `blend` is an in-progress Rive-style transition {from, at, ms}. The raw
// motion math lives in drawFxParams so the beginner card previews can share
// it with a synthetic parameter set.
function drawFxTile(g, id, im, dx, dy, dw, dh, now, state, blend) {
  const t = customById[id];
  // v5.61: palette swap — a recolored character draws his swapped sprite
  // everywhere (map, NPCs, tray preview all come through here). Cached.
  if (t && t.palswap) im = palSwapApply(id, im);
  if (!tileFx(id) && !(t && t.anim)) { g.drawImage(im, dx, dy, dw, dh); return; }
  if (now === undefined) now = performance.now();
  let p = stateParams(t, state || "idle");
  if (blend && blend.from && now < blend.at + blend.ms) {
    const bt = Math.min(1, Math.max(0, (now - blend.at) / Math.max(1, blend.ms)));
    p = animLerpParams(stateParams(t, blend.from), p, bt);
  }
  // v5.44: the per-frame tint rides along on the map too
  p.fmods = frameModsFor(p, stateTick(t, state || "idle", now).pos);
  drawFxParams(g, im, dx, dy, dw, dh, now, p);
}
// v5.44: one motion kind's transform deltas at a loop phase — mirrors the
// server's _apply_act_transform so the preview and the export agree.
function fxMotion(kind, amp, phase, dw, dh) {
  const k = Math.max(0, Math.min(1, (amp === undefined || amp === null ? 70 : amp) / 100));
  const ph = 2 * Math.PI * (((phase % 1) + 1) % 1);
  const o = { ox: 0, oy: 0, sc: 1, scx: 1, scy: 1, rot: 0,
              hue: 0, sat: 0, bri: 0 };
  if (kind === "alive") o.sc = 1 + 0.035 * k * Math.sin(ph);
  else if (kind === "bounce") {
    const sq = Math.max(0, Math.cos(ph));
    o.oy = -Math.abs(Math.sin(ph)) * dh * 0.14 * k;
    o.scx = 1 + 0.07 * k * sq; o.scy = 1 - 0.10 * k * sq;
  }
  else if (kind === "float") o.oy = -(0.5 + 0.5 * Math.sin(ph)) * dh * 0.07 * k;
  else if (kind === "pulse") {
    const s = Math.sin(ph) * k;
    o.hue = 6 * s; o.sat = 8 * s; o.bri = 10 * s;
  }
  else if (kind === "shake") {
    o.ox = Math.sin(2 * ph) * dw * 0.03 * k;
    o.rot = (3 * Math.PI / 180) * k * Math.sin(2 * ph);
  }
  return o;
}
// v5.44: the Magic Aura as a reusable renderer effect — colored glow behind
// the sprite, pulsing with the loop phase. Never hand-painted frames.
function fxAuraDraw(g, cx, cy, dw, dh, color, amp, phase) {
  if (!color) return;
  const k = Math.max(0, Math.min(1, (amp === undefined || amp === null ? 70 : amp) / 100));
  const a = 0.35 + 0.30 * k * Math.sin(2 * Math.PI * phase);
  if (a <= 0.01) return;
  const r = Math.max(dw, dh) * 0.85 * (0.55 + 0.45 * k);
  g.save();
  g.globalAlpha = Math.min(1, a);
  const gr = g.createRadialGradient(cx, cy, 0, cx, cy, r);
  gr.addColorStop(0, color);
  gr.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gr;
  g.fillRect(cx - r, cy - r, r * 2, r * 2);
  g.restore();
}
function drawFxParams(g, im, dx, dy, dw, dh, now, p) {
  const cx = dx + dw / 2, cy = dy + dh / 2;
  // v5.44: per-frame tint ("apply to this frame") wins over the state's
  // H/S/B for that frame only — the state still owns the default look.
  const fm = p.fmods || null;
  let hue = (fm && fm.hue !== undefined) ? fm.hue : (p.hue || 0);
  let sat = (fm && fm.sat !== undefined) ? fm.sat
    : (p.sat === undefined ? 100 : p.sat);
  let bri = (fm && fm.bri !== undefined) ? fm.bri
    : (p.bri === undefined ? 100 : p.bri);
  // v5.44: FX layers — visible ones only; auras glow behind the sprite,
  // motion kinds accumulate onto the base act's transform.
  const layers = Array.isArray(p.fx_layers) ? p.fx_layers : [];
  const vis = layers.filter(l => l && l.visible !== false &&
                                 FX_LAYER_KINDS.indexOf(l.kind) >= 0);
  const auras = vis.filter(l => l.kind === "aura");
  const motions = vis.filter(l => l.kind !== "aura");
  const amp = ((p.amp === undefined || p.amp === null) ? 100 : p.amp);
  const k = amp / 100;
  // the layer clock: an explicit loop phase (preview/export parity) or a
  // free wall-clock loop for the map
  const phased = (p.phase !== undefined && p.phase !== null);
  const ph = phased ? p.phase : ((((now || 0) / 2400) % 1) + 1) % 1;
  let ox = 0, oy = 0, sc = 1, scx = 1, scy = 1, rot = 0;
  const acc = m => {
    ox += m.ox; oy += m.oy; sc *= m.sc; scx *= m.scx; scy *= m.scy;
    rot += m.rot; hue += m.hue; sat += m.sat; bri += m.bri;
  };
  if (phased) {
    // phase-driven full stack — what the export bakes
    if (p.magic) fxAuraDraw(g, cx, cy, dw, dh, p.magic, amp, ph);
    auras.forEach(l => fxAuraDraw(g, cx, cy, dw, dh,
                                  l.magic || p.magic || "#ffd75f",
                                  l.amp, ph));
    acc(fxMotion(p.act || "none", amp, ph, dw, dh));
    motions.forEach(l => acc(fxMotion(l.kind, l.amp, ph, dw, dh)));
  } else {
    // legacy wall-clock base act — the map's look, untouched
    const act = p.act || "none";
    if (act === "alive") sc = 1 + 0.035 * k * Math.sin(now / 700);
    else if (act === "bounce") {
      const sq = Math.max(0, Math.cos(now / 180));
      oy = -Math.abs(Math.sin(now / 180)) * dh * 0.14 * k;
      scx = 1 + 0.07 * k * sq; scy = 1 - 0.10 * k * sq;   // squash on landing
    }
    else if (act === "float") oy = -(0.5 + 0.5 * Math.sin(now / 900)) * dh * 0.07 * k;
    else if (act === "pulse") {   // v5.43: conservative H/S/B throb
      const s = Math.sin(now / 400) * k;
      hue += 6 * s; sat += 8 * s; bri += 10 * s;
    }
    else if (act === "shake") {
      ox = Math.sin(now / 55) * dw * 0.035 * k;
      rot = 0.035 * k * Math.sin(now / 70);
    }
    if (p.magic) {
      g.save();
      const r = Math.max(dw, dh) * 0.85 * (0.55 + 0.45 * k);
      g.globalAlpha = 0.30 + 0.35 * k;
      const gr = g.createRadialGradient(cx, cy, 0, cx, cy, r);
      gr.addColorStop(0, p.magic);
      gr.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = gr;
      g.fillRect(cx - r, cy - r, r * 2, r * 2);
      g.restore();
    }
    auras.forEach(l => fxAuraDraw(g, cx, cy, dw, dh,
                                  l.magic || p.magic || "#ffd75f",
                                  l.amp, ph));
    motions.forEach(l => acc(fxMotion(l.kind, l.amp, ph, dw, dh)));
  }
  g.save();
  if (rot) { g.translate(cx, cy); g.rotate(rot); g.translate(-cx, -cy); }
  if (sc !== 1 || scx !== 1 || scy !== 1) {
    g.translate(cx, cy); g.scale(sc * scx, sc * scy); g.translate(-cx, -cy);
  }
  if (ox || oy) g.translate(ox, oy);
  if (hue || sat !== 100 || bri !== 100)
    g.filter = "hue-rotate(" + hue + "deg) saturate(" + sat +
               "%) brightness(" + bri + "%)";
  g.drawImage(im, dx, dy, dw, dh);
  g.restore();   // restores transform AND filter
}
// v5.44: the FX layer kinds the client knows how to draw (mirrors the
// server's FX_LAYER_KINDS — the eye toggle and add-row validate against it).
const FX_LAYER_KINDS = ["bounce", "float", "pulse", "shake", "aura"];
const FX_LAYER_META = {
  bounce: { emoji: "🦘", name: "Bounce", desc: "squash & stretch" },
  float:  { emoji: "🎈", name: "Float", desc: "gentle hover" },
  pulse:  { emoji: "💓", name: "Pulse", desc: "color throb" },
  shake:  { emoji: "📳", name: "Shake", desc: "tiny tremble" },
  aura:   { emoji: "✨", name: "Aura", desc: "colored glow" },
};
// v5.44: the full-stack frame renderer — ONE code path for the tray preview
// and the filmstrip canvas: per-frame timing, per-frame tint, state H/S/B,
// base act, FX layers, and the tween crossfade. opts: {w, h, tick?, onion?}.
// tick overrides the playhead (frozen scrubbing); onion ghosts the real
// prev/next frames (red = before, green = after) behind the current one.
function drawAnimFrame(g, t, state, now, opts) {
  opts = opts || {};
  const W = opts.w || 300, H = opts.h || 150;
  g.clearRect(0, 0, W, H);
  const fr = ensureFrames(t);
  const tick = opts.tick || stateTick(t, state, now);
  const seq = filmstripFrames(t, state);
  const n = seq.length || 1;
  const p = stateParams(t, state);
  const ready = i => {
    const im = fr && fr[i];
    return (im && im.complete && im.naturalWidth) ? im : null;
  };
  const im = ready(tick.file);
  if (!im) return false;
  const iw = im.naturalWidth || 48, ih = im.naturalHeight || 48;
  const s = Math.min((W - 16) / iw, (H - 16) / ih, 4);
  const dw = Math.max(1, Math.round(iw * s)), dh = Math.max(1, Math.round(ih * s));
  const dx = Math.round((W - dw) / 2), dy = Math.round((H - dh) / 2);
  const drawOne = (file, pos, alpha) => {
    const img = ready(file);
    if (!img) return;
    const q = Object.assign({}, p, { phase: pos / n,
                                     fmods: frameModsFor(p, pos) });
    if (alpha !== 1) { g.save(); g.globalAlpha = alpha; }
    drawFxParams(g, img, dx, dy, dw, dh, now, q);
    if (alpha !== 1) g.restore();
  };
  if (opts.onion && n > 1 && !tick.blend) {
    // onion skin: previous frame ghosted red, next ghosted green — raw
    // poses with no motion, so the spacing reads honestly
    const pim = ready(seq[(tick.pos - 1 + n) % n]);
    const nim = ready(seq[(tick.pos + 1) % n]);
    g.save();
    g.globalAlpha = 0.35;
    if (pim) {
      g.filter = "sepia(1) saturate(4) hue-rotate(-45deg)";
      g.drawImage(pim, dx, dy, dw, dh);
    }
    if (nim) {
      g.filter = "sepia(1) saturate(4) hue-rotate(95deg)";
      g.drawImage(nim, dx, dy, dw, dh);
    }
    g.restore();
  }
  drawOne(tick.file, tick.pos, 1);
  if (tick.blend > 0.01) drawOne(tick.bfile, tick.bpos, tick.blend);
  return true;
}
// v5.29: object-layer cells are None | int | {tid,size,hero,flavor,
// interactive,role}. The int is the legacy shape — a bare tile id with
// every default. Helpers keep every reader honest.
function objTid(c) {
  if (c == null) return null;
  if (typeof c === "object") return (typeof c.tid === "number") ? c.tid : null;
  return (typeof c === "number") ? c : null;
}
function objA(c) {
  // effective per-instance attributes — defaults + whatever the cell carries
  // v5.35: Phase 2 — traits carries the per-instance overrides (or null)
  const d = { size: 1.0, hero: false, flavor: null, interactive: true, role: "none",
              traits: null };
  if (c && typeof c === "object") {
    for (const k of Object.keys(d)) if (k in c) d[k] = c[k];
  }
  return d;
}
function objSize(c) {
  const a = objA(c);
  return Math.min(3, Math.max(0.25, +a.size || 1));
}
let _heroesCache = null;
function invalidateHeroes() { _heroesCache = null; }  // v5.41: call whenever the objects grid changes
function flagHeroes() {
  // v5.41: cached — this scanned all 250k cells on EVERY render() frame
  // (~25ms on a 500x500 map). The objects grid only changes via paint /
  // undo / refresh / object-attrs (all invalidate or go through refresh);
  // play-mode walking moves hero.x/hero.y, never the grid.
  if (_heroesCache) return _heroesCache;
  // every hero-flagged instance, scan order — the first is the PC
  const out = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = objects[y] && objects[y][x];
    if (c && objA(c).hero) out.push({ x, y, tid: objTid(c), size: objSize(c) });
  }
  return (_heroesCache = out);
}
function tileDefById(tid) {
  // the palette definition behind a tile id (sprites + customs)
  return (spriteTiles.find(t => t.id === tid) ||
          customTiles.find(t => t.id === tid) || null);
}
// v3.0: current drawable image for any tile id (custom animated frame,
// sprite thumbnail, or null while still loading)
function tileFrameImage(id) {
  const ct = customById[id];
  if (ct) {
    const fr = ensureFrames(ct);   // v5.2: lazy — painted tiles fetch on demand
    const im = fr && fr[frameIdx(ct)];
    return (im && im.complete && im.naturalWidth) ? im : null;
  }
  const im = thumbImg[id];
  return (im && im.complete && im.naturalWidth) ? im : null;
}

function cellColor(x, y) {
  const id = tiles[y][x];
  return colorOf[id] || "#000";
}

// v5.3: the static base layer — tiles, shadows, tall faces, grid lines.
// v5.41: dirty-rect rendering — a paint stroke redraws only the cells it
// touched (expanded by 1: tall faces and shadows spill into neighbors),
// not all 250k cells. Structural changes (load/resize/undo/theme/height
// reload, late-arriving tile art) invalidate the whole base via
// markBaseDirty(). Replaces the old full-grid checksum, which cost ~30ms
// per render on a 500x500 map.
let baseCv = null;
let baseDirty = { full: true };   // null = clean; {full:true} or {x0,y0,x1,y1}
function markBaseDirty(x0, y0, x1, y1) {
  if (x0 === undefined || (baseDirty && baseDirty.full)) { baseDirty = { full: true }; return; }
  baseDirty = {
    x0: Math.max(0, Math.min(baseDirty ? baseDirty.x0 : x0, x0)),
    y0: Math.max(0, Math.min(baseDirty ? baseDirty.y0 : y0, y0)),
    x1: Math.min(W - 1, Math.max(baseDirty ? baseDirty.x1 : x1, x1)),
    y1: Math.min(H - 1, Math.max(baseDirty ? baseDirty.y1 : y1, y1)),
    full: false
  };
}
function drawTallFace(b, im, px, py, hgt) {
  // v3.1: fake 2.5D — the bottom of the sprite, stretched down and darkened,
  // drawn after the base pass so it overlaps the tile below.
  // v5.10: the face grows with numeric height (walls +1, mountains +2).
  if (!im || !im.complete || !im.naturalWidth) return;
  const h = Math.max(1, Math.min(2, hgt || 1));
  const faceH = Math.round(tilePx * 0.38 * h);
  b.drawImage(im, 0, im.naturalHeight * 0.62, im.naturalWidth, im.naturalHeight * 0.38,
              px, py + tilePx - 1, tilePx, faceH);
  b.fillStyle = "rgba(0,0,0,0.35)";
  b.fillRect(px, py + tilePx - 1, tilePx, faceH);
}
function renderBase() {
  const cw = W * tilePx, ch = H * tilePx;
  if (!baseCv) baseCv = document.createElement("canvas");
  if (baseCv.width !== cw || baseCv.height !== ch) {
    baseCv.width = cw; baseCv.height = ch;   // resizing wipes it — full redraw
    baseDirty = { full: true };
  }
  if (!baseDirty) return;
  const b = baseCv.getContext("2d");
  b.imageSmoothingEnabled = false;
  // v5.41: draw only the dirty rect; a full pass uses the whole map
  const r = baseDirty.full ? { x0: 0, y0: 0, x1: W - 1, y1: H - 1 } : baseDirty;
  for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) {
    const id = tiles[y][x];
    const im = tileFrameImage(id);   // v3.0: animated custom tiles draw current frame
    const px = x * tilePx, py = y * tilePx;
    if (im) {
      // v3.1: depth cues — soft shadow under art tiles
      if (customById[id] || thumbImg[id]) {
        b.fillStyle = "rgba(0,0,0,0.30)";
        b.beginPath();
        b.ellipse(px + tilePx / 2, py + tilePx * 0.88, tilePx * 0.34, tilePx * 0.13, 0, 0, Math.PI * 2);
        b.fill();
      }
      b.drawImage(im, px, py, tilePx, tilePx);
      const th = tileHt(id);
      // v5.10: the face shows when this tile stands at or above its
      // southern neighbor — never buried under a taller tile below
      const below = (heightGrid && y + 1 < H) ? heightGrid[y + 1][x] : -9;
      if (th >= 1 && th >= below) drawTallFace(b, im, px, py, th);
    } else {
      b.fillStyle = customById[id] ? "#1c1c1c" : (colorOf[id] || "#000");
      b.fillRect(px, py, tilePx, tilePx);
    }
  }
  // v5.10: height shadows — light falls from the northwest, so a taller
  // cell throws a soft shadow onto lower neighbors south and east of it.
  if (heightGrid && heightGrid.length === H && heightGrid[0] && heightGrid[0].length === W) {
    for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) {
      const h = heightGrid[y][x], px = x * tilePx, py = y * tilePx;
      if (y + 1 < H) {
        const dh = h - heightGrid[y + 1][x];
        if (dh > 0) {
          const g = b.createLinearGradient(0, py + tilePx, 0, py + tilePx * 1.5);
          g.addColorStop(0, "rgba(0,0,0," + Math.min(0.42, 0.16 * dh).toFixed(2) + ")");
          g.addColorStop(1, "rgba(0,0,0,0)");
          b.fillStyle = g;
          b.fillRect(px, py + tilePx, tilePx, tilePx * 0.5);
        }
      }
      if (x + 1 < W) {
        const dh = h - heightGrid[y][x + 1];
        if (dh > 0) {
          const g = b.createLinearGradient(px + tilePx, 0, px + tilePx * 1.5, 0);
          g.addColorStop(0, "rgba(0,0,0," + Math.min(0.30, 0.11 * dh).toFixed(2) + ")");
          g.addColorStop(1, "rgba(0,0,0,0)");
          b.fillStyle = g;
          b.fillRect(px + tilePx, py, tilePx * 0.5, tilePx);
        }
      }
    }
  }
  // v5.51.1: grid lines are a toggle now (zoom cluster ▦) — pre-rendered
  // here instead of rebuilt every frame. v5.41: on a dirty rect, only the
  // lines crossing it.
  if (showGrid) {
    b.strokeStyle = "rgba(0,0,0,0.25)"; b.lineWidth = 1;
    b.beginPath();
    for (let x = r.x0; x <= r.x1 + 1; x++) { b.moveTo(x * tilePx + .5, r.y0 * tilePx); b.lineTo(x * tilePx + .5, (r.y1 + 1) * tilePx); }
    for (let y = r.y0; y <= r.y1 + 1; y++) { b.moveTo(r.x0 * tilePx, y * tilePx + .5); b.lineTo((r.x1 + 1) * tilePx, y * tilePx + .5); }
    b.stroke();
  }
  baseDirty = null;
}

// v5.3: render diet — high-frequency paths (paint strokes, NPC movement,
// weather + animation ticks) coalesce into one render per animation frame
// instead of one render per event.
let renderQueued = false;
function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

// ---- v5.46: semantic overlays ------------------------------------------------------
// The auto-layer pass, Tiled-AutoMapping-style but art-independent: edges,
// corners, and wall shadows derive from the semantic tags at render time
// (overlays, never baked tiles), so shadow strength stays a live control
// and no variant tileset is required.
function ghostSemView() {
// the buffered meaning tags overlaid on the live tag grid — a fake 2D
// array the pure mask functions can read like the real thing.
const rowCache = {};
return new Proxy({}, {
  get(t, py) {
    const y = +py;
    if (!rowCache[y]) {
      rowCache[y] = new Proxy({}, {
        get(tt, px) {
          const x = +px, k = x + "," + y;
          if (stroke && stroke.cells.has(k)) return stroke.semTerrain;
          const r = semGrid[y];
          return r ? semValidTerrain(r[x]) : null;
        }
      });
    }
    return rowCache[y];
  }
});
}
function drawSemCellOverlay(sem, x, y, w, h, alphaMul) {
// one cell's auto-layer dressing: wall faces catch light, floor/water
// cells take shadows from wall neighbours + shoreline seams. alphaMul
// lets the ghost preview share this painter.
const tag = semGet(sem, x, y, w, h);
if (tag !== "floor" && tag !== "wall" && tag !== "water") return;
const st = semSettings || {};
const edgesOn = st.auto_edges !== false;
const strength = (st.shadow_strength == null ? 70
  : Math.max(0, Math.min(100, +st.shadow_strength))) / 100;
const px = x * tilePx, py = y * tilePx, s = tilePx, am = alphaMul || 1;
const wm = semWallMask(sem, x, y, w, h);
if (tag === "wall") {
  if (!edgesOn) return;
  const em = semEdgeMask(sem, x, y, w, h);
  if (!em) return;
  ctx.fillStyle = "rgba(255,240,200," + (0.20 * am).toFixed(3) + ")";
  const t = Math.max(2, Math.round(s * 0.09));
  if (em & SEM_N) ctx.fillRect(px, py, s, t);
  if (em & SEM_S) ctx.fillRect(px, py + s - t, s, t);
  if (em & SEM_W) ctx.fillRect(px, py, t, s);
  if (em & SEM_E) ctx.fillRect(px + s - t, py, t, s);
  return;
}
if (wm && strength > 0) {
  const a = ((0.12 + 0.38 * strength) * am).toFixed(3);
  for (const side of semShadowSides(wm)) {
    const g = side === "N" ? ctx.createLinearGradient(0, py, 0, py + s * 0.45)
      : side === "S" ? ctx.createLinearGradient(0, py + s, 0, py + s * 0.55)
      : side === "W" ? ctx.createLinearGradient(px, 0, px + s * 0.45, 0)
      : ctx.createLinearGradient(px + s, 0, px + s * 0.55, 0);
    g.addColorStop(0, "rgba(0,0,0," + a + ")");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(px, py, s, s);
  }
  ctx.fillStyle = "rgba(0,0,0," + ((0.10 + 0.30 * strength) * am).toFixed(3) + ")";
  const q = s * 0.5;
  for (const cn of semShadowCorners(wm)) {
    ctx.beginPath();
    if (cn === "NE") { ctx.moveTo(px + s, py); ctx.lineTo(px + s - q, py); ctx.lineTo(px + s, py + q); }
    else if (cn === "SE") { ctx.moveTo(px + s, py + s); ctx.lineTo(px + s - q, py + s); ctx.lineTo(px + s, py + s - q); }
    else if (cn === "SW") { ctx.moveTo(px, py + s); ctx.lineTo(px + q, py + s); ctx.lineTo(px, py + s - q); }
    else { ctx.moveTo(px, py); ctx.lineTo(px + q, py); ctx.lineTo(px, py + q); }
    ctx.closePath(); ctx.fill();
  }
}
if (edgesOn) {
  // shoreline: a different NON-wall neighbour (a floor|water seam)
  const seam = semEdgeMask(sem, x, y, w, h) & ~wm & 0xFF;
  if (seam) {
    ctx.fillStyle = "rgba(0,0,0," + (0.28 * am).toFixed(3) + ")";
    const t = Math.max(1, Math.round(s * 0.05));
    if (seam & SEM_N) ctx.fillRect(px, py, s, t);
    if (seam & SEM_S) ctx.fillRect(px, py + s - t, s, t);
    if (seam & SEM_W) ctx.fillRect(px, py, t, s);
    if (seam & SEM_E) ctx.fillRect(px + s - t, py, t, s);
  }
}
}
function drawSemOverlays() {
if (!semGrid.length || semGrid.length < H || !semGrid[0] || semGrid[0].length < W) return;
const av = visibleTiles();
for (let y = av.y0; y <= av.y1; y++)
  for (let x = av.x0; x <= av.x1; x++)
    drawSemCellOverlay(semGrid, x, y, W, H, 1);
// v5.46: hazard tint — always on but subtle; loud on the FX layer.
if (hazGrid.length === H && hazGrid[0] && hazGrid[0].length === W) {
  const loud = logicalLayer === "fx";
  for (let y = av.y0; y <= av.y1; y++) {
    const row = hazGrid[y]; if (!row) continue;
    for (let x = av.x0; x <= av.x1; x++) {
      if (!row[x]) continue;
      const px = x * tilePx, py = y * tilePx;
      ctx.fillStyle = loud ? "rgba(255,90,40,0.42)" : "rgba(255,90,40,0.22)";
      ctx.fillRect(px, py, tilePx, tilePx);
      if (loud) {
        ctx.strokeStyle = "rgba(255,140,60,0.9)"; ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px + 3, py + tilePx - 3); ctx.lineTo(px + tilePx - 3, py + 3);
        ctx.stroke();
      }
    }
  }
}
}

// ---- v5.46: semantic dock UI ------------------------------------------------------
// The conceptual-layer face of painting. Five fat buttons name the layer;
// the palette row under them carries only that layer's brushes. The Advanced
// drawer exposes the engine knobs (variant, shadows, decor, automap) —
// never a raw neighbour matrix, never collision polygons.
const SEM_LAYER_DEFS = {
  ground: { brushes: [["floor", "🟫", "Floor", "walkable ground"],
                      ["water", "🌊", "Water", "blocked + hazard"],
                      ["erase", "🧽", "Clear", "remove meaning"]] },
  walls:  { brushes: [["wall", "🧱", "Wall", "blocked"],
                      ["erase", "🧽", "Clear", "remove meaning"]] },
  objects:{ brushes: [] },
  routes: { brushes: [] },
  fx:     { brushes: [["walk", "🟢", "Walkable", "heroes can walk"],
                      ["block", "🔴", "Blocked", "heroes can't pass"],
                      ["hazard", "⚠️", "Hazard", "hurts + blocks"]] },
};
function semTileLabel(id) {
  if (id === "mixed") return "Mixed (auto)";
  const nm = (semNames && semNames[id]) || ("#" + id);
  return String(nm).slice(0, 26);
}
function setLogicalLayer(name) {
  if (!SEM_LAYER_DEFS[name]) return;
  disarmMeaning(true);   // silent — the layer arms its own brush next
  logicalLayer = name;
  document.querySelectorAll("#sem-layers button")
    .forEach(b => b.classList.toggle("on", b.dataset.ll === name));
  if (name === "ground") { layer = "colors"; armMeaning(semBrush === "water" ? "water" : "floor"); }
  else if (name === "walls") { layer = "colors"; armMeaning("wall"); }
  else if (name === "fx") { layer = "colors"; armColl(collBrush || "block"); }
  else if (name === "objects") { layer = "objects"; buildPalette(); renderSemDock(); }
  else if (name === "routes") {
    layer = "colors"; renderSemDock();
    const bp = $("btn-patrol");
    if (bp && !patrolTool) bp.click();   // hand off to the real patrol flow
    toast("routes — tap a placed character, then his stops, then Done");
  }
  queueRender();
}
function armMeaning(t) {
  // t: "floor" | "wall" | "water" | "erase"(=null meaning)
  if (semPools.floor.length + semPools.wall.length + semPools.water.length === 0) {
    toast("still loading the tile packs…"); return;
  }
  disarmMeaning(true);
  semBrush = t; collBrush = null;
  if (brushTool === "erase" || brushTool === "select" || brushTool === "eyedropper")
    setBrushTool("stamp");   // meaning needs a shape brush, not the eraser
  renderSemDock(); queueRender();
  const lbl = t === "erase" ? "clear meaning" : t;
  toast("painting " + lbl + " — drag on the map");
}
function armColl(m) {
  if (!COLL_MODES[m]) return;
  disarmMeaning(true);
  collBrush = m; semBrush = null;
  if (brushTool === "erase" || brushTool === "select" || brushTool === "eyedropper")
    setBrushTool("stamp");
  renderSemDock(); queueRender();
  const lbl = m === "walk" ? "walkable" : m === "block" ? "blocked" : "hazard";
  toast("painting " + lbl + " ground — drag on the map");
}
function disarmMeaning(silent) {
  if (!semBrush && !collBrush) return;
  semBrush = null; collBrush = null;
  if (!silent) { renderSemDock(); queueRender(); }
}
function renderSemDock() {
  const pal = $("sem-palette"); if (!pal) return;
  pal.innerHTML = "";
  const def = SEM_LAYER_DEFS[logicalLayer] || { brushes: [] };
  for (const b of def.brushes) {
    const key = b[0], on = (key === "walk" || key === "block" || key === "hazard")
      ? collBrush === key : semBrush === (key === "erase" ? "erase" : key);
    const btn = document.createElement("button");
    if (on) btn.classList.add("on");
    btn.innerHTML = "<span>" + b[1] + "</span> " + b[2] +
      "<span class=\"phint\">" + b[3] + "</span>";
    btn.title = b[2] + " — " + b[3];
    btn.onclick = () => {
      if (key === "walk" || key === "block" || key === "hazard") armColl(key);
      else armMeaning(key);
    };
    pal.appendChild(btn);
  }
  // the Advanced drawer is the same face for both modes — beginner just
  // gets plain words on the brushes; the knobs stay one tap away.
  const tg = $("sem-adv-toggle");
  if (tg) { tg.hidden = false; tg.textContent = $("sem-adv").hidden ? "⚙ Advanced" : "⚙ Hide"; }
  if (semSettings) {
    const sh = $("sem-shadow"), dv = $("sem-decor");
    if (sh) { sh.value = semSettings.shadow_strength; $("sem-shadow-val").textContent = semSettings.shadow_strength + "%"; }
    if (dv) { dv.value = semSettings.decor_density; $("sem-decor-val").textContent = semSettings.decor_density + "%"; }
    buildSemStyleSelects();
  }
  const sl = $("sem-seedline");
  if (sl) sl.textContent = "details seed " + semSeed + " — same seed, same room";
}
function buildSemStyleSelects() {
  if (!semSettings) return;
  const styles = semSettings.styles || {};
  for (const t of ["floor", "wall", "water"]) {
    const sel = $("sem-style-" + t); if (!sel) continue;
    const cur = styles[t] === undefined ? "mixed" : String(styles[t]);
    sel.innerHTML = "";
    const o0 = document.createElement("option");
    o0.value = "mixed"; o0.textContent = "Mixed (auto)"; sel.appendChild(o0);
    for (const id of (semPools[t] || [])) {
      const o = document.createElement("option");
      o.value = String(id); o.textContent = semTileLabel(id);
      sel.appendChild(o);
    }
    sel.value = cur;
    sel.onchange = () => {
      const v = sel.value === "mixed" ? "mixed" : +sel.value;
      const patch = { styles: {} }; patch.styles[t] = v;
      saveSemSettings(patch);
    };
  }
}
async function loadSemantic() {
  // pools + rules + the effective seed — the ghost preview must hash the
  // same seed the server commits with, or previews lie.
  try {
    const p = await api("/api/semantic/pools");
    if (p.ok !== false) {
      semPools = p.pools || semPools; semNames = p.names || {};
      semSettings = p.settings || semSettings; semSeed = p.seed || 0;
    }
  } catch (e) { /* server away — boot continues, brushes refuse politely */ }
  renderSemDock();
}
async function saveSemSettings(patch) {
  const r = await api("/api/semantic/settings", { settings: patch });
  if (!r.ok) { toast(r.error || "couldn't save"); await loadSemantic(); return; }
  semSettings = r.settings; semSeed = r.seed || semSeed;
  markBaseDirty(); renderSemDock(); queueRender();
  toast("details updated");
}
async function semAutomap() {
  const r = await api("/api/semantic/automap", {});
  if (!r.ok) { toast(r.error || "automap failed"); return; }
  if (r.changed && r.changed.length) {
    applyStrokeEcho(r.changed);
    markBaseDirty(); queueRender();
  }
  toast("details re-painted");
}
function initSemDock() {
  document.querySelectorAll("#sem-layers button")
    .forEach(b => b.onclick = () => setLogicalLayer(b.dataset.ll));
  const tg = $("sem-adv-toggle");
  if (tg) tg.onclick = () => {
    const adv = $("sem-adv"); adv.hidden = !adv.hidden;
    tg.textContent = adv.hidden ? "⚙ Advanced" : "⚙ Hide";
  };
  const sh = $("sem-shadow"), dv = $("sem-decor");
  if (sh) sh.oninput = () => { $("sem-shadow-val").textContent = sh.value + "%"; };
  if (dv) dv.oninput = () => { $("sem-decor-val").textContent = dv.value + "%"; };
  if (sh) sh.onchange = () => saveSemSettings({ shadow_strength: +sh.value });
  if (dv) dv.onchange = () => saveSemSettings({ decor_density: +dv.value });
  const am = $("sem-automap");
  if (am) am.onclick = semAutomap;
  const sd = $("sem-save-defaults");
  if (sd) sd.onclick = async () => {
    // v5.50.4: the current looks/shadows/decor become every NEW map's
    // starting point. Per-map settings still win once a map has its own.
    const r = await api("/api/semantic/defaults", { settings: semSettings || {} });
    toast(r.ok ? "defaults saved — new maps start here" : "couldn't save defaults");
  };
  // mode toggle: a small long-press-proof double-tap on the layers row? No —
  // a real button, appended once, plain words.
  renderSemDock();
}

function render() {
  // v1.5: thumbnails can finish loading before /api/map returns — don't
  // crash on the empty grid, just wait for refresh() to draw for real.
  if (!tiles.length || tiles.length < H) return;
  // v5.3: resetting canvas.width wipes the whole canvas — only pay for it
  // when the size actually changed.
  const cw = W * tilePx, ch = H * tilePx;
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  ctx.imageSmoothingEnabled = false;
  renderBase();                 // the cached static layer (tiles, grid)
  ctx.drawImage(baseCv, 0, 0);
  // v5.3: animated tiles stay live — overdrawn with the current frame.
  // v5.37: FX tiles overdraw here too, with their animator effects.
  if (animOnMap.size || fxOnMap.size) {
    const nowFx = performance.now();
    const av = visibleTiles();   // v5.41: cull off-screen cells
    for (let y = av.y0; y <= av.y1; y++) for (let x = av.x0; x <= av.x1; x++) {
      const id = tiles[y][x];
      if (!animOnMap.has(id) && !fxOnMap.has(id)) continue;
      const im = stateTileImage(id, "idle");   // v5.43: idle state on the map
      if (!im) continue;
      const px = x * tilePx, py = y * tilePx;
      ctx.fillStyle = "rgba(0,0,0,0.30)";
      ctx.beginPath();
      ctx.ellipse(px + tilePx / 2, py + tilePx * 0.88, tilePx * 0.34, tilePx * 0.13, 0, 0, Math.PI * 2);
      ctx.fill();
      drawFxTile(ctx, id, im, px, py, tilePx, tilePx, nowFx);
      const th2 = tileHt(id);
      const below2 = (heightGrid && y + 1 < H) ? heightGrid[y + 1][x] : -9;
      if (th2 >= 1 && th2 >= below2) drawTallFace(ctx, im, px, py, th2);
    }
  }
  drawSemOverlays();   // v5.46: auto edges/corners/shadows + hazard tint
// collision overlay — v3.1: edit mode only. Play mode keeps the solidity
  // but hides the red X (and amber diamonds for locked).
  // v5.6: showCollide paints the overlay over any layer, no layer switch.
  if (layer === "collision" || showCollide) {
    ctx.lineWidth = 2;
    const colr = visibleTiles();   // v5.41: cull off-screen cells
    for (let y = colr.y0; y <= colr.y1; y++) for (let x = colr.x0; x <= colr.x1; x++) {
      const cv = coll[y][x];
      if (!cv) continue;
      const px = x * tilePx, py = y * tilePx;
      if (cv === 2) {   // locked — amber diamond
        const cx = px + tilePx / 2, cy = py + tilePx / 2, r = tilePx * 0.3;
        ctx.strokeStyle = "rgba(255,170,40,0.95)";
        ctx.beginPath();
        ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy);
        ctx.lineTo(cx, cy + r); ctx.lineTo(cx - r, cy);
        ctx.closePath(); ctx.stroke();
      } else {          // solid — red X
        ctx.strokeStyle = "rgba(255,80,80,0.9)";
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + tilePx, py + tilePx);
        ctx.moveTo(px + tilePx, py); ctx.lineTo(px, py + tilePx); ctx.stroke();
      }
    }
  }
  // v5.29: height overlay — stacked cliff faces instead of numbers. Each
  // level above 0 draws a shaded earth band rising from the cell's south
  // edge; each level below 0 carves a dark water band down from the north
  // edge. Hills literally stack, pits visibly deepen.
  if (showHeight && heightGrid && heightGrid.length === H) {
    const hv = visibleTiles();   // v5.41: cull off-screen cells
    for (let y = hv.y0; y <= hv.y1; y++) for (let x = hv.x0; x <= hv.x1; x++) {
      const h = heightGrid[y][x];
      if (!h) continue;
      const px = x * tilePx, py = y * tilePx;
      const band = Math.max(2, Math.round(tilePx * 0.16));
      if (h > 0) {
        ctx.fillStyle = "rgba(127,191,58,0.16)";  // sunlit top face
        ctx.fillRect(px, py, tilePx, Math.max(0, tilePx - h * band));
        for (let i = 1; i <= h; i++) {
          const by = py + tilePx - i * band;
          ctx.fillStyle = "rgba(101,67,33," + (0.55 + i * 0.13).toFixed(2) + ")";
          ctx.fillRect(px, by, tilePx, band);
          ctx.fillStyle = "rgba(255,235,200,0.28)";  // lit lip of each face
          ctx.fillRect(px, by, tilePx, Math.max(1, Math.round(band * 0.2)));
          ctx.fillStyle = "rgba(0,0,0,0.35)";  // shadow under each face
          ctx.fillRect(px, by + band - 1, tilePx, 1);
        }
      } else {
        for (let i = 1; i <= -h; i++) {
          const by = py + (i - 1) * band;
          ctx.fillStyle = "rgba(20,50,110," + (0.5 + i * 0.15).toFixed(2) + ")";
          ctx.fillRect(px, by, tilePx, band);
          ctx.fillStyle = "rgba(0,0,0,0.4)";
          ctx.fillRect(px, by + band - 1, tilePx, 1);
        }
      }
    }
  }
  // v5.29: pocket-map portal markers — edit mode always shows where the
  // doors are, so a linked tile is never a mystery.
  if (!playMode) {
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const pfs = Math.max(12, Math.round(tilePx * 0.44));
    ctx.font = pfs + "px sans-serif";
    for (const k in portals) {
      const c = k.split(",");
      const qx = +c[0], qy = +c[1];
      if (!(qx >= 0 && qy >= 0 && qx < W && qy < H)) continue;
      ctx.fillText("\ud83c\udf00",
        qx * tilePx + tilePx / 2, qy * tilePx + tilePx / 2);
    }
  }
  // v4.0: nature traits — a small emoji in the cell corner, edit + play
  // alike (a fire you built should be visible while you warm by it).
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const tv = visibleTiles();   // v5.41: cull off-screen cells
  for (let y = tv.y0; y <= tv.y1; y++) for (let x = tv.x0; x <= tv.x1; x++) {
    const t = traitGrid[y] && traitGrid[y][x];
    if (!t || !traitLegend[t]) continue;
    ctx.font = Math.round(tilePx * 0.42) + "px sans-serif";
    ctx.fillText(traitLegend[t].emoji,
                 x * tilePx + tilePx * 0.78, y * tilePx + tilePx * 0.72);
  }
  drawGhostStroke();   // v5.45: commit-on-release preview — buffered, never half-painted
  drawHeightGhost();   // v5.45.2: sculpt preview — buffered levels, grid untouched
  // hero marker in play mode — v3.0: hero sprite when available
  if (playMode && hero) {
    const hx = hero.x * tilePx, hy = hero.y * tilePx;
    if (heroSwimming) {   // v3.2: ripple ring while swimming
      ctx.strokeStyle = "rgba(150,210,255,0.85)"; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(hx + tilePx / 2, hy + tilePx * 0.72, tilePx * 0.36, tilePx * 0.14,
                  0, 0, Math.PI * 2);
      ctx.stroke();
    }
    // v3.6 SWIM HOOK: the deep-water swim animation plugs in right here.
    // Unreachable for now — deep water blocks the hero until SWIM_UNLOCKED
    // flips server-side, at which point heroInDeep goes true on deep steps
    // and this branch draws the swim animation instead of the wade ripple.
    if (heroInDeep) {
      // TODO(swim): draw the swim animation (strokes, splash, submerged bob).
    }
    // v5.29: PC sprite — flagged instance first (mirrors server _find_spawn),
    // then the tile-level hero designation, then the gold circle fallback.
    const pcTid = playHeroTid != null ? playHeroTid : primaryHeroTile();
    const him = pcTid != null ? tileFrameImage(pcTid) : null;
    if (him) {
      // v5.29: the PC keeps his build size — a mouse hero stays mouse-sized
      const _hw = tilePx * playHeroSize, _hh = tilePx * playHeroSize;
      drawFxTile(ctx, pcTid, him, hx + (tilePx - _hw) / 2, hy + tilePx - _hh, _hw, _hh);
    } else {
      const cx = hero.x * tilePx + tilePx / 2, cy = hero.y * tilePx + tilePx / 2, r = tilePx * 0.32;
      ctx.fillStyle = "#ffd75f"; ctx.strokeStyle = "#000"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    // v4.6: the PC is unmistakable — gold ring + tag; walkers keep the dark shadow
    ctx.strokeStyle = "#ffd75f"; ctx.lineWidth = Math.max(2, tilePx * 0.07);
    ctx.beginPath();
    ctx.ellipse(hx + tilePx / 2, hy + tilePx * 0.88, tilePx * 0.38, tilePx * 0.15,
                0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.save();
    ctx.font = "bold " + Math.round(tilePx * 0.32) + "px sans-serif";
    ctx.textAlign = "center"; ctx.fillStyle = "#ffd75f";
    ctx.fillText("YOU", hx + tilePx / 2, hy - Math.round(tilePx * 0.06));
    ctx.restore();
  }
  // v3.4: patrol NPCs — moving walkers in play mode, standing figures + routes
  // while editing. v5.0: assigned patrols don't draw a standing figure — the
  // placed character is already on the map; only anchorless (pre-v5.0)
  // patrols draw their figure so the route stays visible.
  // v5.13: gear on the ground + folks standing around (both modes)
  itemCells.forEach(c => {
    const d = itemById(c[2]); if (!d) return;
    const im = tileFrameImage(d.tile_id); if (!im) return;
    ctx.drawImage(im, c[0] * tilePx + tilePx * 0.2, c[1] * tilePx + tilePx * 0.2, tilePx * 0.6, tilePx * 0.6);
    if (c[3] > 1) {
      ctx.fillStyle = "#fff"; ctx.strokeStyle = "rgba(0,0,0,0.7)"; ctx.lineWidth = 2;
      ctx.font = `${Math.max(10, Math.round(tilePx * 0.3))}px sans-serif`;
      const lx = c[0] * tilePx + 2, ly = c[1] * tilePx + tilePx - 2;
      ctx.strokeText("×" + c[3], lx, ly); ctx.fillText("×" + c[3], lx, ly);
    }
  });
  npcsReal.forEach(n => {
    // v5.61.0: rig-aware — placed characters show their idle/down clip
    const im = rigTileImage(n.tile_id, "idle", "down"); if (!im) return;
    drawFxTile(ctx, n.tile_id, im, n.x * tilePx, n.y * tilePx, tilePx, tilePx);
    ctx.font = `${Math.max(10, Math.round(tilePx * 0.26))}px sans-serif`;
    const w = ctx.measureText(n.name).width, nx = n.x * tilePx + tilePx / 2 - w / 2 - 3;
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(nx, n.y * tilePx - 15, w + 6, 14);
    ctx.fillStyle = n.role === "merchant" ? "#ffd76d" : "#cfe8d4";
    ctx.fillText(n.name, nx + 3, n.y * tilePx - 4);
  });
  if (playMode) {
    if (missionDanger.size) {   // v5.12: hazard ground glows faintly red
      ctx.fillStyle = "rgba(255,60,60,0.10)";
      missionDanger.forEach(k => {
        const [dx, dy] = k.split(",").map(Number);
        ctx.fillRect(dx * tilePx, dy * tilePx, tilePx, tilePx);
      });
    }
    npcs.forEach(drawNpc);
  } else {
    patrols.forEach(p => {
      if (p.x != null && p.y != null) return;
      drawNpc({ tile_id: p.tile_id, x: p.points[0][0], y: p.points[0][1], flip: false });
    });
    if (patrolTool) {
      patrols.forEach(p => {
        ctx.strokeStyle = "rgba(150,140,255,0.5)"; ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        p.points.forEach(([x, y], i) => {
          const cx = x * tilePx + tilePx / 2, cy = y * tilePx + tilePx / 2;
          i ? ctx.lineTo(cx, cy) : ctx.moveTo(cx, cy);
        });
        ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
      });
      draftPoints.forEach(([x, y], i) => {
        const cx = x * tilePx + tilePx / 2, cy = y * tilePx + tilePx / 2, r = tilePx * 0.3;
        ctx.fillStyle = "#8a6dd7"; ctx.strokeStyle = "#fff"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = "#fff"; ctx.font = "bold " + Math.round(tilePx * 0.32) + "px sans-serif";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(String(i + 1), cx, cy);
      });
    }
    // v5.47: patrol routes render as numbered pins joined by a route line —
    // the pins are tappable (a pin tap opens the walker's event card).
    drawPatrolRoutes();
    // v5.47: Melody's pending suggestion renders as a ghost — a violet tint
    // for wall cells, a glowing dashed route for patrol joins.
    drawSuggestGhost();
    // v4.8: the working selection wears a gold dashed outline on the map
    const _sel = moveArmed || (selectTool && inspectPos);
    if (_sel) {
      ctx.save();
      ctx.strokeStyle = "#ffd75f"; ctx.lineWidth = Math.max(2, tilePx * 0.08);
      ctx.setLineDash([tilePx * 0.28, tilePx * 0.16]);
      ctx.strokeRect(_sel.x * tilePx + 3, _sel.y * tilePx + 3, tilePx - 6, tilePx - 6);
      ctx.restore();
    }
  }
  // object markers — v5.29: per-instance size (a mouse is not a person),
  // hero flags, insert roles, interactive + flavor badges.
  const _fh = flagHeroes();   // hero-flagged instances, scan order
  const _pcKey = (_fh.length && playMode) ? _fh[0].x + "," + _fh[0].y : null;
  const ov = visibleTiles();   // v5.41: cull off-screen cells
  for (let y = ov.y0; y <= ov.y1; y++) for (let x = ov.x0; x <= ov.x1; x++) {
    const ocell = objects[y][x];
    const oid = objTid(ocell);
    if (oid == null) continue;
    const oa = objA(ocell);
    if (playMode) {
      if (_pcKey != null) { if (x + "," + y === _pcKey) continue; }   // he walks himself now — no twin at the spawn
      else if (primaryHeroTile() != null && oid === primaryHeroTile()) continue;  // v5.29: designated hero walks himself too
      if (walkingAnchors.has(x + "," + y)) continue;   // v5.0: he's walking his patrol — the npc draws him, no twin at the anchor
    }
    const sz = objSize(ocell);
    const oim = tileFrameImage(oid);   // v3.0: custom tiles work as objects too
    if (oim) {
      ctx.fillStyle = "rgba(0,0,0,0.30)";   // v3.1: shadow under art objects
      ctx.beginPath();
      ctx.ellipse(x * tilePx + tilePx / 2, y * tilePx + tilePx * 0.88,
                  tilePx * 0.34 * sz, tilePx * 0.13 * sz, 0, 0, Math.PI * 2);
      ctx.fill();
      // v5.29: scale about the cell's bottom-center — big things grow up,
      // small things shrink to the ground
      const _w = tilePx * sz, _h = tilePx * sz;
      drawFxTile(ctx, oid, oim, x * tilePx + (tilePx - _w) / 2, y * tilePx + tilePx - _h, _w, _h);
    } else {
      const cx = x * tilePx + tilePx / 2, cy = y * tilePx + tilePx / 2, r = tilePx * 0.28 * sz;
      ctx.fillStyle = colorOf[oid] || "#fff";
      ctx.strokeStyle = "#000"; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy); ctx.lineTo(cx, cy + r); ctx.lineTo(cx - r, cy);
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    // v5.29: instance badges — what this placed thing IS, at a glance.
    // Ring color names the specialness; corner emoji name it twice.
    // v5.29: the hero persists in paint mode — tile-level designated heroes
    // get the ⭐ treatment on their placed instances too, not just flags.
    const _isHero = oa.hero || (!playMode && heroTileIds.includes(oid));
    let _ring = null;
    if (_isHero) _ring = "#ffd75f";                                // ⭐ hero
    else if (oa.role === "enemy") _ring = "rgba(255,90,90,0.95)";  // ⚔️ insert: enemy
    else if (oa.role === "mentor") _ring = "rgba(110,230,200,0.95)"; // 🛡 insert: mentor
    if (_ring) {
      ctx.strokeStyle = _ring; ctx.lineWidth = Math.max(2, tilePx * 0.07);
      ctx.strokeRect(x * tilePx + 3, y * tilePx + 3, tilePx - 6, tilePx - 6);
    }
    ctx.font = Math.round(tilePx * 0.32) + "px sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const _bx = x * tilePx, _by = y * tilePx;
    if (!playMode && oa.flavor)   // flavor is a builder's note — edit mode only
      ctx.fillText(oa.flavor === "world" ? "🌿" : "🏛", _bx + tilePx * 0.18, _by + tilePx * 0.20);
    if (_isHero) ctx.fillText("⭐", _bx + tilePx * 0.82, _by + tilePx * 0.20);
    else if (oa.role === "enemy") ctx.fillText("⚔️", _bx + tilePx * 0.82, _by + tilePx * 0.80);
    else if (oa.role === "mentor") ctx.fillText("🛡", _bx + tilePx * 0.82, _by + tilePx * 0.80);
    if (!oa.interactive) ctx.fillText("🚫", _bx + tilePx * 0.18, _by + tilePx * 0.80);
  }
  // v5.3: grid lines live in the base layer now — pre-rendered, not rebuilt.
  // v3.1: fog/lighting — darkness over the map with a pool of light around
  // the hero, so dungeons feel like dungeons.
  // v4.2: the dark listens to the sky — a clear day stays bright, a storm
  // broods. (Fog gets its wash from drawWeather instead.)
  // v4.9: the dark lives on its own layer. Punching the light pool with
  // destination-out used to erase the hero and the map along with it,
  // leaving a black hole where the hero stood.
  const darkFor = { clear: 0.12, rain: 0.35, snow: 0.25, storm: 0.45, fog: 0.20 };
  if (playMode && lightingOn && hero) {
    const hx = hero.x * tilePx + tilePx / 2, hy = hero.y * tilePx + tilePx / 2;
    const lr = tilePx * 4;
    if (!lightCv || lightCv.width !== canvas.width || lightCv.height !== canvas.height) {
      lightCv = document.createElement("canvas");
      lightCv.width = canvas.width; lightCv.height = canvas.height;
    }
    const d = lightCv.getContext("2d");
    d.clearRect(0, 0, lightCv.width, lightCv.height);
    d.fillStyle = "rgba(3,3,14," + (darkFor[worldWeather] ?? 0.62) + ")";
    d.fillRect(0, 0, lightCv.width, lightCv.height);
    d.globalCompositeOperation = "destination-out";
    const g = d.createRadialGradient(hx, hy, tilePx * 0.6, hx, hy, lr);
    g.addColorStop(0, "rgba(0,0,0,1)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    d.fillStyle = g;
    d.beginPath(); d.arc(hx, hy, lr, 0, Math.PI * 2); d.fill();
    d.globalCompositeOperation = "source-over";
    ctx.drawImage(lightCv, 0, 0);
  }
  // v5.10: sight — line-of-sight fog of war. Cells the hero can't see
  // (a taller cell blocks the sight line) go dark. Refreshes when he stops.
  if (playMode && showSight && visGrid && visGrid.length === H) {
    ctx.fillStyle = "rgba(2,2,10,0.62)";
    const sv = visibleTiles();   // v5.41: cull off-screen cells
    for (let y = sv.y0; y <= sv.y1; y++) for (let x = sv.x0; x <= sv.x1; x++) {
      if (!visGrid[y][x]) ctx.fillRect(x * tilePx, y * tilePx, tilePx, tilePx);
    }
  }
  if (playMode && worldWeather !== "clear") drawWeather();  // v4.1: the sky performs
  if (clipCaption) drawClipCaption();   // v5.53: auto-clip subtitles — her words on the film
  layout();   // v2.2: re-center + apply pan offset after every draw
  if (typeof renderMinimap === "function") renderMinimap();  // v5.61.0: throttled live minimap
}

// ---- painting -------------------------------------------------------------
function evCell(e) {
  const r = canvas.getBoundingClientRect();
  const x = Math.floor((e.clientX - r.left) / tilePx);
  const y = Math.floor((e.clientY - r.top) / tilePx);
  if (x < 0 || y < 0 || x >= W || y >= H) return null;
  return { x, y };
}
function brushValue() {
  if (paintLayer() === "collision") return erasing ? false : selCollide;
  if (paintLayer() === "objects")   return erasing ? null  : selTile;
  // v5.0: the eraser sends "natural" — the server restores the seed's own
  // ground for each cell instead of a fixed tile 0.
  return erasing ? "natural" : selTile;
}
function localGrid() { const pl = paintLayer(); return pl === "objects" ? objects : pl === "collision" ? coll : tiles; }

function addStrokeCell(x, y, bv) {
  // v5.46: meaning brushes — paint MEANING, the engine resolves the tile.
  // The stroke is tagged on its first buffered cell; every shape tool
  // (stamp/paint/line/rect/scatter/fill) funnels through here, so all of
  // them paint meaning for free.
  if (stroke) {
    if (semBrush && stroke.semTerrain === undefined)
      stroke.semTerrain = semBrush === "erase" ? null : semBrush;
    if (collBrush && stroke.collMode === undefined) stroke.collMode = collBrush;
  }
  if (stroke && stroke.semTerrain !== undefined) {
    const terrain = stroke.semTerrain;
    let pv;
    if (terrain) {
      const style = semSettings && semSettings.styles ? semSettings.styles[terrain] : "mixed";
      pv = semBaseTile(terrain, x, y, semPools, style, semSeed);
    } else {
      // meaning-erase previews the seed's ground, like the classic eraser
      pv = (naturalGrid[y] && naturalGrid[y][x] != null) ? naturalGrid[y][x] : tiles[y][x];
    }
    if (pv == null) pv = (tiles[y] && tiles[y][x] != null) ? tiles[y][x] : 0;
    stroke.cells.set(x + "," + y, { x: x, y: y, tile_id: terrain, pv: pv });
    return;   // the server resolves collision/hazard/decor — no linkCells
  }
  if (stroke && stroke.collMode) {
    // v5.46: collision-as-paint — the ghost is a tint, not a tile.
    stroke.cells.set(x + "," + y, { x: x, y: y, tile_id: null, pv: { coll: stroke.collMode } });
    return;
  }
  // v5.45: buffer ONE cell into the stroke — the ghost preview only. The
  // grid is NOT touched until the finger lifts (commit-on-release), so a
  // two-finger pan can never catch a half-painted stroke.
  // v5.0: the erase preview paints the seed's ground from the cache
  // (the server re-resolves on pointer-up, so undo stays exact).
  let pv = (bv === "natural")
    ? ((naturalGrid[y] && naturalGrid[y][x] != null)
       ? naturalGrid[y][x] : tiles[y][x])
    : bv;
  const cellOut = { x: x, y: y, tile_id: bv, pv: pv };
  // v5.29: object strokes carry placement attrs — the palette flavor goes
  // with the tile so a placed tree is green unless the builder says otherwise.
  if (layer === "objects" && !erasing && bv !== "erase") {
    const def = tileDefById(bv);
    if (def && def.flavor) {
      cellOut.attrs = { flavor: def.flavor };
      cellOut.pv = pv = { tid: pv, flavor: def.flavor };   // ghost, dict shape
    }
  }
  stroke.cells.set(x + "," + y, cellOut);
  // v3.1: "stamp collision" — painting a solid wall stamps its collision too
  if (linkCollision && layer !== "collision" && !erasing) {
    stroke.linkCells.set(x + "," + y, { x: x, y: y, tile_id: selCollide, pv: selCollide });
  }
}
function strokeAdd(cell) {
  const key = cell.x + "," + cell.y;
  if (stroke.cells.has(key)) return;
  if (buildBreak && hero && cell.x === hero.x && cell.y === hero.y) return;  // v5.29: never paint over him mid-drag
  addStrokeCell(cell.x, cell.y, brushValue());
  dirtyFlag = true;   // v2.0: assume unsaved until the server says otherwise
  queueRender();      // v5.3: strokes coalesce into one render per frame
  updateScope(cell);  // v5.45: the magnifier follows the footprint
  Sfx.paint();        // v5.8: throttled brush ticks while dragging
}
function commitStrokeCells(s) {
  // v5.46: collision-as-paint commits to the overlay grids only — never tiles.
  if (s.collMode) {
    const bh = COLL_MODES[s.collMode] || [false, false];
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (const c of s.cells.values()) {
      if (c.x < 0 || c.y < 0 || c.x >= W || c.y >= H) continue;
      coll[c.y][c.x] = bh[0];
      if (hazGrid.length === H && hazGrid[c.y]) hazGrid[c.y][c.x] = bh[1];
      if (c.x < x0) x0 = c.x; if (c.y < y0) y0 = c.y;
      if (c.x > x1) x1 = c.x; if (c.y > y1) y1 = c.y;
    }
    if (x1 >= x0) markBaseDirty(x0, y0, x1, y1);
    queueRender();
    return;
  }
  // v5.45: commit-on-release — the ghost-buffered cells land on the grid
  // now, in one shot, so one stroke is always one undo step.
  const pl = s.layer === "characters" ? "objects" : s.layer === "colors" ? "tiles" : s.layer;
  const g = pl === "objects" ? objects : pl === "collision" ? coll : tiles;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (const c of s.cells.values()) {
    if (c.x < 0 || c.y < 0 || c.x >= W || c.y >= H) continue;
    g[c.y][c.x] = c.pv;
    // v5.46: optimistic tag grid for meaning strokes — the server echo
    // reconciles tiles, collision, hazard, and decor right after.
    if (s.semTerrain !== undefined && semGrid.length === H && semGrid[c.y])
      semGrid[c.y][c.x] = s.semTerrain;
    if (c.x < x0) x0 = c.x; if (c.y < y0) y0 = c.y;
    if (c.x > x1) x1 = c.x; if (c.y > y1) y1 = c.y;
    const bt = customById[c.tile_id];          // v3.0: track animated placements
    if (bt && bt.frames > 1) animOnMap.add(c.tile_id);
    if (typeof tileHasMotion === "function" && tileHasMotion(c.tile_id)) fxOnMap.add(c.tile_id);  // v5.37
  }
  for (const lc of s.linkCells.values()) {
    if (lc.x < 0 || lc.y < 0 || lc.x >= W || lc.y >= H) continue;
    coll[lc.y][lc.x] = (lc.pv != null) ? lc.pv : lc.tile_id;
  }
  if (x1 >= x0) markBaseDirty(x0 - 1, y0 - 1, x1 + 1, y1 + 1);  // v5.41: dirty-rect
  if (pl === "objects") invalidateHeroes();   // v5.41: hero flags may move
  queueRender();
}

// ---- v5.45: the touch painting toolkit -------------------------------------
// Phone-first: exactly 4 tools visible (stamp/paint/erase/more), stamp is the
// hero and the default, every brush commits on release. Pure helpers
// (stampCells, bresenham, rectCells, floodFillCells, scatterPick) carry no
// DOM so the node suite exercises them directly.
function lsGet(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

// -- stamp footprints: [dx,dy] offsets from the anchor -----------------------
const STAMP_SHAPES = {
  single: { name: "Single", glyph: "\u25AA", cells: [[0,0]] },
  b2:     { name: "2x2",    glyph: "\u25A6", cells: [[0,0],[1,0],[0,1],[1,1]] },
  b3:     { name: "3x3",    glyph: "\u25BC", cells: [[0,0],[1,0],[2,0],[0,1],[1,1],[2,1],[0,2],[1,2],[2,2]] },
  corner: { name: "Corner", glyph: "\u25E4", cells: [[0,0],[1,0],[2,0],[0,1],[0,2]] },
  ring:   { name: "Ring",   glyph: "\u25CB", cells: [[0,0],[1,0],[2,0],[0,1],[2,1],[0,2],[1,2],[2,2]] },
  plus:   { name: "Plus",   glyph: "\u271A", cells: [[1,0],[0,1],[1,1],[2,1],[1,2]] },
};
function stampCells(shape, x, y, w, h) {
  const sh = STAMP_SHAPES[shape] || STAMP_SHAPES.single;
  const out = [];
  for (const c of sh.cells) {
    const cx = x + c[0], cy = y + c[1];
    if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;   // clipped at edges
    out.push([cx, cy]);
  }
  return out;
}
// -- scatter gate: rand() in [0,1); null = the density gate said no --------
function scatterPick(mix, density, rand) {
  if (!mix.length || density <= 0) return null;
  if (rand() * 100 >= density) return null;
  return mix[Math.floor(rand() * mix.length) % mix.length];
}
// -- flood fill over a passed grid (4-way, matching the start cell) ---------
function fillNorm(v) {
  if (v && typeof v === "object") return "o:" + v.tid + ":" + (v.flavor || "");
  return "t:" + String(v);
}
function floodFillCells(grid, w, h, sx, sy, cap) {
  const out = [];
  if (sx < 0 || sy < 0 || sx >= w || sy >= h || !grid[sy]) return { cells: out, truncated: false };
  const target = fillNorm(grid[sy][sx]);
  const seen = new Uint8Array(w * h);
  const stack = [[sx, sy]];
  seen[sy * w + sx] = 1;
  let truncated = false;
  while (stack.length) {
    if (out.length >= cap) { truncated = true; break; }
    const c = stack.pop(), x = c[0], y = c[1];
    out.push([x, y]);
    if (x > 0     && !seen[y * w + x - 1] && fillNorm(grid[y][x - 1]) === target) { seen[y * w + x - 1] = 1; stack.push([x - 1, y]); }
    if (x + 1 < w && !seen[y * w + x + 1] && fillNorm(grid[y][x + 1]) === target) { seen[y * w + x + 1] = 1; stack.push([x + 1, y]); }
    if (y > 0     && !seen[(y - 1) * w + x] && fillNorm(grid[y - 1][x]) === target) { seen[(y - 1) * w + x] = 1; stack.push([x, y - 1]); }
    if (y + 1 < h && !seen[(y + 1) * w + x] && fillNorm(grid[y + 1][x]) === target) { seen[(y + 1) * w + x] = 1; stack.push([x, y + 1]); }
  }
  return { cells: out, truncated: truncated };
}
// -- line + rectangle cells ---------------------------------------------------
function bresenham(x0, y0, x1, y1) {
  const out = [];
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy, x = x0, y = y0;
  for (;;) {
    out.push([x, y]);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
  return out;
}
function rectCells(x0, y0, x1, y1, filled) {
  const xa = Math.min(x0, x1), xb = Math.max(x0, x1);
  const ya = Math.min(y0, y1), yb = Math.max(y0, y1);
  const out = [];
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    if (filled || x === xa || x === xb || y === ya || y === yb) out.push([x, y]);
  }
  return out;
}

// -- brush tool state ----------------------------------------------------------
const BRUSH_TOOLS = ["stamp","paint","erase","scatter","fill","eyedropper","line","rect","select"];
let brushTool = "stamp";    // the hero default — multi-tile stamps
let lastBrush = "stamp";    // last real brush (eraser/select/eyedropper yield back here)
let stampShape = "b2";
function clampDensity(v) {
  // v5.45.3: pure — the scatter slider lives at 10–100%. A missing,
  // garbage, or hand-edited localStorage value falls back to the 60%
  // default instead of silently scattering nothing (0%) or everything.
  const n = +v || 60;
  return Math.max(10, Math.min(100, n));
}
let scatterMix = [], scatterDensity = 60, scatterArming = false;
let rectFill = false;
let shapeAnchor = null, shapeCur = null;
let lastTouchX = 0, lastTouchY = 0;   // fingertip client coords, for the scope
let scopeCtx = null;
function restBrushTools(skipModal) {
  // v5.45: legacy "other tools rest" sites route here — erase/select yield
  // back to the last real brush so the brush bar never lies.
  // v5.45.3: skipModal when a modal tool is being ACTIVATED — setBrushTool
  // would otherwise rest the very tool being switched on (height/traits/
  // portal silently failed to arm while erase or select was the brush).
  if (brushTool === "erase" || brushTool === "select") setBrushTool(lastBrush, skipModal);
}
function setBrushTool(t, skipModal) {
  if (BRUSH_TOOLS.indexOf(t) < 0) return;
  if (t !== "erase" && t !== "select" && t !== "eyedropper") lastBrush = t;
  brushTool = t;
  erasing = (t === "erase");
  selectTool = (t === "select");
  const be = $("btn-eraser"), bs = $("btn-select");
  if (be) be.classList.toggle("on", erasing);
  if (bs) bs.classList.toggle("on", selectTool);
  // one brush at a time — the modal tools rest (call-time safe: every one
  // of these is initialized by the time a tap can reach here).
  // v5.45.3: skipped while a modal tool is being activated (see restBrushTools).
  if (!skipModal) {
    if (patrolTool) cancelPatrol();
    setHeightTool(false);
    portalTool = false;
    const bp = $("btn-portal"); if (bp) bp.classList.remove("on");
    if (traitTool) { traitTool = false; const bt = $("btn-traits"); if (bt) bt.classList.remove("on"); }
  }
  melodyPick = null; itemPlace = null; npcPlace = false;
  if (ruleDraft) { grCancel(); }
  moveArmed = null;
  // the bar + the sheet agree on what's armed
  document.querySelectorAll("#brush-bar button").forEach(b => b.classList.remove("on"));
  const bb = { stamp: "bb-stamp", paint: "bb-paint", erase: "bb-erase" }[t];
  if (bb && $(bb)) $(bb).classList.add("on");
  else if ($("bb-more")) $("bb-more").classList.add("on");
  document.querySelectorAll("#more-sheet .mrow").forEach(b =>
    b.classList.toggle("on", b.dataset.tool === t));
  const sr = $("scatter-row");
  if (sr) sr.hidden = (t !== "scatter");
  if (t === "scatter" && !scatterMix.length && selTile != null) {
    scatterMix = [selTile]; persistMix(); buildScatterRow();   // seed from the brush
  }
  if (t === "scatter" && !scatterMix.length) {
    // v5.50.5: the mix lives in the Tiles panel — open it so the + is on
    // screen instead of the toast pointing at a closed tray.
    try { PanelSys.open("tiles"); } catch (e) {}
    toast("tap ＋, then palette tiles, to build the mix");
  }
  // v5.61.0: Lloyd's call — the eyedropper opens the color wheel immediately.
  // No more "select tool, then tap map". The wheel has a From-map button.
  if (t === "eyedropper" && typeof showWheel === "function") {
    const cur = (typeof selTile !== "undefined" && typeof colorOf !== "undefined"
                 && colorOf[selTile]) || "#3a7bd5";
    // defer one tick so the tool UI settles before the popup
    setTimeout(() => {
      if (brushTool !== "eyedropper") return;  // user switched already
      showWheel(cur, (pickedHex) => {
        const [pr, pg_, pb] = hexToRgb(pickedHex);
        let best = null, bestD = 1e9;
        for (const tt of (typeof palette !== "undefined" ? palette : [])) {
          const c = tt.color || "#000000";
          const [r, g, b] = hexToRgb(c);
          const d = (r - pr) ** 2 + (g - pg_) ** 2 + (b - pb) ** 2;
          if (d < bestD) { bestD = d; best = tt.id; }
        }
        if (best != null && typeof selectTile === "function") {
          selectTile(best);
          toast("color picked: " + pickedHex);
        }
        setBrushTool(lastBrush);
      });
    }, 50);
  }
}

// ---- v5.47: the one bottom sheet — pure state machine ----------------------------
// Heights cycle peek -> half -> full -> peek. Views switch by selection like
// a Godot/Unity inspector. No DOM in here by construction — the node suite
// extracts this block and drives it with fake selection states.
// -- end v5.47 sheet state machine marker above; code below --
const SHEET_HEIGHTS = ["peek", "half", "full"];
const SHEET_VIEWS = ["paint", "tiles", "inspect", "anim", "npc", "suggest", "assets"];
const SHEET_TITLES = { paint: "🎨 Paint", tiles: "🧱 Tiles", inspect: "🔍 Inspect",
  anim: "🎞 Animate", npc: "🚶 Patrol", suggest: "💡 Melody suggests",
  assets: "🗂 Assets" };
// v5.61.0: layer-aware sheet — Lloyd's call. The sheet only shows views that
// make sense for the active map layer, cutting the overcrowded feeling. The
// Tiles/Objects/Characters layers get the art views; Colors and Collision
// are data layers, so they get the lean set.
const SHEET_VIEWS_BY_LAYER = {
  tiles:      ["paint", "tiles", "inspect", "anim", "assets", "suggest"],
  colors:     ["paint", "inspect", "assets", "suggest"],
  objects:    ["paint", "tiles", "inspect", "anim", "assets", "suggest"],
  characters: ["paint", "tiles", "inspect", "anim", "npc", "assets", "suggest"],
  collision:  ["paint", "inspect", "assets", "suggest"],
};
function sheetViewsForLayer(l) {
  return SHEET_VIEWS_BY_LAYER[l] || SHEET_VIEWS.slice();
}
function sheetNextHeight(h) {
  const i = SHEET_HEIGHTS.indexOf(h);
  return SHEET_HEIGHTS[(i + 1) % SHEET_HEIGHTS.length] || "peek";
}
function sheetAutoView(sel) {
  // sel: {suggestion, npc, animOpen, inspectPos, tilesOpen} — first truthy
  // wins; nothing selected means the paint companion.
  sel = sel || {};
  if (sel.suggestion) return "suggest";
  if (sel.npc) return "npc";
  if (sel.animOpen) return "anim";
  if (sel.inspectPos) return "inspect";
  if (sel.tilesOpen) return "tiles";
  return "paint";
}
// one-line peek summaries — what the collapsed sheet whispers
function sheetPeekLine(view, info) {
  info = info || {};
  if (view === "paint") return (info.layerName || "ground") + " · " + (info.brush || "brush");
  if (view === "tiles") return info.tileName || "pick a tile";
  if (view === "inspect") return info.xy ? info.xy + " · " + (info.tileName || "") : "tap the map";
  if (view === "anim") return info.targetName ? "dressing " + info.targetName : "pick a picture";
  if (view === "npc") return info.npcName ? info.npcName + " · " + (info.stops || 0) + " stops" : "no patrol";
  if (view === "suggest") return info.label || "ghost preview";
  return "";
}
// -- end v5.47 sheet pure block --

// ---- v5.47: budget strip — pure counts ------------------------------------------
// Painted = semantic-tagged cells + placed objects (everything the creator
// put down this map). FX = tiles-layer cells carrying animator FX. Budgets
// are SOFT: the strip warns, never blocks — invisible walls are the enemy.
// -- end v5.47 budget pure marker; code below --
const FX_CELL_BUDGET = 400;   // soft: animated cells before old phones chug
const NPC_SOFT_BUDGET = 20;   // soft: patrols before the pathfinder sweats
function budgetCounts(st) {
  // st: {tags: [[..]|null], objects: [[..]], patrols: [...], fxIds: Set|[...],
  //      tiles: [[..]], undoDepth, redoDepth}
  let painted = 0;
  const tags = st.tags || [], objects = st.objects || [];
  for (let y = 0; y < tags.length; y++) {
    const row = tags[y] || [];
    for (let x = 0; x < row.length; x++) if (row[x] != null) painted++;
  }
  for (let y = 0; y < objects.length; y++) {
    const row = objects[y] || [];
    for (let x = 0; x < row.length; x++) if (row[x] != null) painted++;
  }
  let fx = 0;
  const fxIds = st.fxIds;
  const hasFx = fxIds && typeof fxIds.has === "function" ? id => fxIds.has(id)
    : a => (fxIds || []).indexOf(a) >= 0;
  const tiles = st.tiles || [];
  for (let y = 0; y < tiles.length; y++) {
    const row = tiles[y] || [];
    for (let x = 0; x < row.length; x++) if (hasFx(row[x])) fx++;
  }
  const npcs = (st.patrols || []).length;
  return { painted, npcs, fx,
    fxOver: fx > FX_CELL_BUDGET, npcsOver: npcs > NPC_SOFT_BUDGET,
    undoDepth: st.undoDepth | 0, redoDepth: st.redoDepth | 0 };
}
// -- end v5.47 budget pure block --

// ---- v5.47: play camera/selection snapshot — pure --------------------------------
// Entering/exiting preview preserves camera AND selection. The pure core
// copies plain objects; thin wrappers bind the real globals.
// -- end v5.47 play-snapshot pure marker; code below --
function snapViewState(S) {
  return { panX: S.panX, panY: S.panY, tilePx: S.tilePx, manualZoom: !!S.manualZoom };
}
function restoreViewState(S, snap) {
  if (!snap) return;
  S.panX = snap.panX; S.panY = snap.panY;
  S.tilePx = snap.tilePx; S.manualZoom = !!snap.manualZoom;
}
function snapSelState(S) {
  return {
    inspectPos: S.inspectPos ? { x: S.inspectPos.x, y: S.inspectPos.y } : null,
    selectedInstance: S.selectedInstance ? { x: S.selectedInstance.x, y: S.selectedInstance.y } : null,
    selTile: (S.selTile == null ? null : S.selTile),
    logicalLayer: S.logicalLayer || "ground",
  };
}
function restoreSelState(S, snap) {
  if (!snap) return;
  S.inspectPos = snap.inspectPos ? { x: snap.inspectPos.x, y: snap.inspectPos.y } : null;
  S.selectedInstance = snap.selectedInstance ? { x: snap.selectedInstance.x, y: snap.selectedInstance.y } : null;
  S.selTile = snap.selTile; S.logicalLayer = snap.logicalLayer || "ground";
}
// -- end v5.47 play-snapshot pure block --

// ---- v5.47: NPC event cards — pure plain-words -----------------------------------
// Patrol stops render as numbered pins; each stop's card line is plain
// words from the per-stop pause/state data — no raw timers or flags on the
// beginner surface. -- end marker below; code now --
const NPC_STATE_WORDS = { idle: "Idle", walk: "Walk", sleep: "Sleep", talk: "Talk", hurt: "Hurt", magic: "Magic" };
function npcSecsWords(s) {
  s = +s || 0;
  if (s < 60) return s + "s";
  const m = s / 60;
  return (m % 1 ? m.toFixed(1) : m) + "m";
}
function stopWords(stop, idx) {
  // stop: {secs, mode, state} (pauseListFor shape). -> plain words.
  const s = stop || {};
  const secs = Math.max(0, s.secs | 0);
  const mode = s.mode === "sleep" ? "sleep" : "stand";
  const st = NPC_STATE_WORDS[s.state] || null;
  const at = "at stop " + (idx + 1);
  if (!secs) {
    if (st) return at + " → " + st;          // passes through, doing the state
    return "walk through";                    // plain pass-through
  }
  const how = mode === "sleep" ? "sleep" : "stand and look around";
  let w = "wait here: " + how + ", " + npcSecsWords(secs);
  if (st) w += " → " + st;
  return w;
}
function npcRouteSummary(p) {
  const n = (p.points || []).length;
  const pauses = (p.pauses || []).filter(e => e && (e.secs | 0) > 0).length;
  return n + " stops" + (pauses ? ", waits at " + pauses : ", no waits") + " · loops back to start";
}
// -- end v5.47 npc-cards pure block --

// ---- v5.47: room presets — pure shape planner ------------------------------------
// One-tap starting layouts, planned as semantic strokes (wall ring + floor
// fill) so the engine resolves edges, shadows, and collision. Door gaps
// included — a room with no door is a trap.
// -- end marker below; code now --
function roomPresetCells(kind, cx, cy, W, H) {
  // -> {strokes: [{cells: [{x,y}], terrain}]}. Cells clipped to the map.
  const wall = [], floor = [];
  const put = (arr, x, y) => {
    if (x >= 0 && y >= 0 && x < W && y < H) arr.push({ x, y });
  };
  const rect = (w, h, gaps) => {
    const x0 = Math.round(cx - w / 2), y0 = Math.round(cy - h / 2);
    for (let x = x0; x < x0 + w; x++)
      for (let y = y0; y < y0 + h; y++) {
        const edge = x === x0 || y === y0 || x === x0 + w - 1 || y === y0 + h - 1;
        if (edge) {
          if ((gaps || []).some(g => g[0] === x && g[1] === y)) { put(floor, x, y); continue; }
          put(wall, x, y);
        } else put(floor, x, y);
      }
    return { x0, y0 };
  };
  if (kind === "boss_arena") {
    const { x0, y0 } = rect(15, 13, []);
    // door gaps: 2 wide, centered, north + south
    const gx = Math.round(cx);
    [[gx - 1, y0], [gx, y0], [gx - 1, y0 + 12], [gx, y0 + 12]].forEach(([x, y]) => {
      const wi = wall.findIndex(c => c.x === x && c.y === y);
      if (wi >= 0) wall.splice(wi, 1);
      put(floor, x, y);
    });
    // four pillar stubs, 2x2, at the quadrant centers
    [[x0 + 3, y0 + 3], [x0 + 10, y0 + 3], [x0 + 3, y0 + 8], [x0 + 10, y0 + 8]]
      .forEach(([px, py]) => {
        for (let x = px; x < px + 2; x++) for (let y = py; y < py + 2; y++) {
          const fi = floor.findIndex(c => c.x === x && c.y === y);
          if (fi >= 0) floor.splice(fi, 1);
          put(wall, x, y);
        }
      });
  } else {
    // "dungeon_room" (default): 11x9 with a 2-wide door gap, south center
    const { x0, y0 } = rect(11, 9, []);
    const gx = Math.round(cx);
    [[gx - 1, y0 + 8], [gx, y0 + 8]].forEach(([x, y]) => {
      const wi = wall.findIndex(c => c.x === x && c.y === y);
      if (wi >= 0) wall.splice(wi, 1);
      put(floor, x, y);
    });
  }
  return { strokes: [{ cells: wall, terrain: "wall" }, { cells: floor, terrain: "floor" }] };
}
// -- end v5.47 room-presets pure block --

// ---- v5.46: semantic painting — pure engine --------------------------------------
// Paint MEANING (floor/wall/water); the engine resolves tiles, edges,
// corners, shadows, and decor. Exact mirror of crumbs_core.py — the node
// suite asserts vector parity with the Python side, so ghost previews match
// what the server commits. No DOM in here: the tests eval() these by name.
const SEM_TERRAINS = ["floor", "wall", "water"];
const SEM_N = 1, SEM_NE = 2, SEM_E = 4, SEM_SE = 8;
const SEM_S = 16, SEM_SW = 32, SEM_W = 64, SEM_NW = 128;
const SEM_DIRS = [[0,-1,1],[1,-1,2],[1,0,4],[1,1,8],[0,1,16],[-1,1,32],[-1,0,64],[-1,-1,128]];
const SEM_ORTHO = [[0,-1,1,"N"],[1,0,4,"E"],[0,1,16,"S"],[-1,0,64,"W"]];
function semHash(x, y, seed) {
  // FNV-1a 32-bit over "seed:x,y" — mirrors crumbs_core.sem_hash exactly.
  let h = 2166136261 >>> 0;
  const s = String(seed) + ":" + x + "," + y;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function semValidTerrain(t) { return SEM_TERRAINS.indexOf(t) >= 0 ? t : null; }
function semGet(sem, x, y, w, h) {
  if (x < 0 || y < 0 || x >= w || y >= h) return null;   // off-map reads as different
  const r = sem[y]; if (!r) return null;
  return semValidTerrain(r[x]);
}
function semEdgeMask(sem, x, y, w, h) {
  // 8-bit mask — bit set where the neighbour's tag differs from this cell's.
  const me = semGet(sem, x, y, w, h);
  if (me == null) return 0;
  let mask = 0;
  for (const d of SEM_DIRS) if (semGet(sem, x + d[0], y + d[1], w, h) !== me) mask |= d[2];
  return mask;
}
function semWallMask(sem, x, y, w, h) {
  // 8-bit mask — bit set where the neighbour is tagged "wall".
  let mask = 0;
  for (const d of SEM_DIRS) if (semGet(sem, x + d[0], y + d[1], w, h) === "wall") mask |= d[2];
  return mask;
}
function semShadowSides(wallMask) {
  const out = [];
  for (const d of SEM_ORTHO) if (wallMask & d[2]) out.push(d[3]);
  return out;
}
function semShadowCorners(wallMask) {
  // inner corners: a diagonal wall neighbour whose two adjacent orthogonal
  // neighbours are NOT wall.
  const out = [];
  const diag = [["NE", 2, 1, 4], ["SE", 8, 16, 4], ["SW", 32, 16, 64], ["NW", 128, 1, 64]];
  for (const c of diag) if ((wallMask & c[1]) && !(wallMask & c[2]) && !(wallMask & c[3])) out.push(c[0]);
  return out;
}
function semBaseTile(terrain, x, y, pools, style, seed) {
  // the concrete tile id — a deterministic pool pick, or the Advanced
  // style choice when it's a single tile from the pool.
  const pool = (pools && pools[terrain]) || [];
  if (!pool.length) return null;
  if (typeof style === "number" && pool.indexOf(style) >= 0) return style;
  return pool[semHash(x, y, seed) % pool.length];
}
function semDecorPick(sem, x, y, w, h, density, decorPool, seed) {
  // floor INTERIOR cells only, sprinkled at density% on an independent hash
  // stream so decor never correlates with the base-tile variant.
  if (semGet(sem, x, y, w, h) !== "floor") return null;
  if (!decorPool || !decorPool.length || !(density > 0)) return null;
  for (const d of SEM_DIRS) if (semGet(sem, x + d[0], y + d[1], w, h) !== "floor") return null;
  const hh = semHash(x, y, String(seed) + ":decor");
  const dd = Math.max(0, Math.min(100, density));
  if (hh % 100 >= dd) return null;
  return decorPool[hh % decorPool.length];
}
function semCellPhysics(terrain) {
  if (terrain === "wall") return [true, false];
  if (terrain === "water") return [true, true];
  return [false, false];
}

// -- the ghost overlay ----------------------------------------------------------
function ghostTileId(pv) { return (pv && typeof pv === "object") ? pv.tid : pv; }
function drawGhostCell(c2, pv, px, py, s) {
  c2.imageSmoothingEnabled = false;
  // v5.46: collision-as-paint ghost — a tint, not a tile: walk green,
  // block red, hazard amber.
  if (pv && typeof pv === "object" && pv.coll) {
    c2.fillStyle = pv.coll === "walk" ? "rgba(90,220,130,0.50)"
      : pv.coll === "hazard" ? "rgba(255,150,50,0.55)" : "rgba(255,80,80,0.50)";
    c2.fillRect(px, py, s, s);
    return;
  }
  const im = tileFrameImage(ghostTileId(pv));
  if (im) { c2.drawImage(im, px, py, s, s); return; }
  c2.fillStyle = colorOf[ghostTileId(pv)] || "rgba(140,140,140,0.55)";
  c2.fillRect(px, py, s, s);
  if (pv == null || pv === false) {   // erasing to empty — red X ghost
    c2.strokeStyle = "rgba(255,90,90,0.95)"; c2.lineWidth = Math.max(2, s * 0.1);
    c2.beginPath();
    c2.moveTo(px, py); c2.lineTo(px + s, py + s);
    c2.moveTo(px + s, py); c2.lineTo(px, py + s);
    c2.stroke();
  }
}
function drawGhostStroke() {
  // v5.45: the commit-on-release preview — buffered cells at 65% with a
  // gold footprint outline. Called from render(); the grid is untouched.
  if (!stroke || !stroke.cells.size || !tiles.length || tiles.length < H) return;
  const gv = visibleTiles();
  ctx.save();
  ctx.globalAlpha = 0.65;
  for (const c of stroke.cells.values()) {
    if (c.x < gv.x0 || c.x > gv.x1 || c.y < gv.y0 || c.y > gv.y1) continue;
    drawGhostCell(ctx, c.pv, c.x * tilePx, c.y * tilePx, tilePx);
  }
  // v5.46: meaning strokes preview the engine's edges/shadows too — the
  // buffered tags overlaid on the live tag grid, rendered through the same
  // overlay painter as the committed map.
  if (stroke.semTerrain !== undefined && stroke.semTerrain) {
    const view = ghostSemView();
    for (const c of stroke.cells.values()) {
      if (c.x < gv.x0 || c.x > gv.x1 || c.y < gv.y0 || c.y > gv.y1) continue;
      drawSemCellOverlay(view, c.x, c.y, W, H, 1);
    }
  }
  ctx.restore();
  ctx.strokeStyle = "rgba(255,215,95,0.85)";
  ctx.lineWidth = Math.max(2, tilePx * 0.07);
  for (const c of stroke.cells.values()) {
    if (c.x < gv.x0 || c.x > gv.x1 || c.y < gv.y0 || c.y > gv.y1) continue;
    ctx.strokeRect(c.x * tilePx + 1, c.y * tilePx + 1, tilePx - 2, tilePx - 2);
  }
}
// -- the brush scope: magnified footprint above the fingertip ------------------
function hideScope() { const b = $("brush-scope"); if (b) b.style.display = "none"; }
function updateScope(cell) {
  const box = $("brush-scope");
  if (!box || !scopeCtx || !stroke || !stroke.cells.size || !cell || !baseCv || !baseCv.width) {
    hideScope(); return;
  }
  box.style.display = "block";
  const S = 150, R = 2, cs = S / (2 * R + 1);
  box.style.left = Math.max(4, Math.min(window.innerWidth - S - 4, lastTouchX - S / 2)) + "px";
  box.style.top = Math.max(4, lastTouchY - S - 48) + "px";
  const c = scopeCtx;
  c.imageSmoothingEnabled = false;
  c.clearRect(0, 0, S, S);
  try {
    c.drawImage(baseCv, (cell.x - R) * tilePx, (cell.y - R) * tilePx,
                tilePx * (2 * R + 1), tilePx * (2 * R + 1), 0, 0, S, S);
  } catch (e) { /* base not ready yet */ }
  c.globalAlpha = 0.7;
  for (const gc of stroke.cells.values()) {
    const dx = gc.x - (cell.x - R), dy = gc.y - (cell.y - R);
    if (dx < 0 || dy < 0 || dx > 2 * R || dy > 2 * R) continue;
    drawGhostCell(c, gc.pv, dx * cs, dy * cs, cs);
  }
  c.globalAlpha = 1;
  c.strokeStyle = "#ffd75f"; c.lineWidth = 3;
  c.strokeRect(R * cs + 2, R * cs + 2, cs - 4, cs - 4);
}

// -- brush behaviors --------------------------------------------------------------
function stampStrokeAdd(cell) {
  // v5.45: stamp the footprint at the anchor; dragging re-stamps as the
  // anchor moves. First touch wins per cell (stroke dedup).
  const bv = brushValue();
  for (const c of stampCells(stampShape, cell.x, cell.y, W, H)) {
    const key = c[0] + "," + c[1];
    if (stroke.cells.has(key)) continue;
    if (buildBreak && hero && c[0] === hero.x && c[1] === hero.y) continue;
    addStrokeCell(c[0], c[1], bv);
  }
  dirtyFlag = true;
  queueRender(); updateScope(cell); Sfx.paint();
}
function scatterStrokeAdd(cell) {
  const key = cell.x + "," + cell.y;
  if (stroke.cells.has(key)) return;
  if (buildBreak && hero && cell.x === hero.x && cell.y === hero.y) return;
  const pick = scatterPick(scatterMix, scatterDensity, Math.random);
  // v5.46: meaning brushes ignore the tile MIX but honor the density gate —
  // scatter + meaning = sparse meaning, not an all-or-nothing dead end.
  if (semBrush || collBrush) {
    if (!(scatterDensity > 0) || Math.random() * 100 >= scatterDensity) return;
  } else if (pick == null) return;   // the density gate said no — cell stays untouched
  const pl = paintLayer();
  addStrokeCell(cell.x, cell.y, pl === "collision" ? selCollide : pick);
  dirtyFlag = true;
  queueRender(); updateScope(cell); Sfx.paint();
}
function floodFillStroke(cell) {
  // v5.45: bucket fill — one tap, one stroke, one undo step.
  const pl = paintLayer();
  const g = pl === "objects" ? objects : pl === "collision" ? coll : tiles;
  if (!g[cell.y]) return;
  const bv = brushValue();
  const nat = (naturalGrid[cell.y] && naturalGrid[cell.y][cell.x] != null)
    ? naturalGrid[cell.y][cell.x] : tiles[cell.y][cell.x];
  if (fillNorm(g[cell.y][cell.x]) === fillNorm(bv === "natural" ? nat : bv)) {
    toast("already that tile — nothing to fill"); return;
  }
  const r = floodFillCells(g, W, H, cell.x, cell.y, 100000);
  stroke = { cells: new Map(), linkCells: new Map(), layer: pl };
  for (const c of r.cells) addStrokeCell(c[0], c[1], bv);
  const n = stroke.cells.size;
  endStroke();
  toast("filled " + n + " tiles" + (r.truncated ? " (area capped at 100k)" : ""));
}
// ---- color wheel (v5.61.0: Lloyd's call — eyedropper refinement) ---------------
const wheel = { h: 0, s: 1, v: 1, picked: "#000000", onPick: null, fromMap: null };
let wheelPickingFromMap = false;   // v5.61.0: wheel hidden, next map tap picks
function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r, g, b;
  if (h < 60) { r = c; g = x; b = 0; } else if (h < 120) { r = x; g = c; b = 0; }
  else if (h < 180) { r = 0; g = c; b = x; } else if (h < 240) { r = 0; g = x; b = c; }
  else if (h < 300) { r = x; g = 0; b = c; } else { r = c; g = 0; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = 60 * (((g - b) / d) % 6);
    else if (mx === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  return [((h % 360) + 360) % 360, mx ? d / mx : 0, mx];
}
function hexToRgb(hex) {
  hex = hex.replace("#", "");
  if (hex.length === 3) hex = hex.split("").map(c => c + c).join("");
  const n = parseInt(hex, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex(r, g, b) {
  return "#" + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, "0")).join("");
}
function drawWheel() {
  const cv = $("wheel-cv"); if (!cv) return;
  const ctx = cv.getContext("2d"), S = 280, C = S / 2;
  ctx.clearRect(0, 0, S, S);
  const R_OUT = 138, R_IN = 108, SQ = 150;  // ring radii, SV square size
  // hue ring
  for (let a = 0; a < 360; a += 1) {
    const r0 = a * Math.PI / 180, r1 = (a + 1.5) * Math.PI / 180;
    ctx.beginPath();
    ctx.arc(C, C, R_OUT, r0, r1); ctx.arc(C, C, R_IN, r1, r0, true);
    ctx.closePath();
    const [r, g, b] = hsvToRgb(a, 1, 1);
    ctx.fillStyle = `rgb(${r},${g},${b})`; ctx.fill();
  }
  // hue cursor
  const ha = wheel.h * Math.PI / 180, hr = (R_OUT + R_IN) / 2;
  ctx.beginPath();
  ctx.arc(C + hr * Math.cos(ha), C - hr * Math.sin(ha), 8, 0, 7);
  ctx.fillStyle = "#fff"; ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = "#000"; ctx.stroke();
  // SV square (for current hue)
  const x0 = C - SQ / 2, y0 = C - SQ / 2;
  for (let y = 0; y < SQ; y++) {
    for (let x = 0; x < SQ; x++) {
      const [r, g, b] = hsvToRgb(wheel.h, x / SQ, 1 - y / SQ);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x0 + x, y0 + y, 1, 1);
    }
  }
  ctx.strokeStyle = "#888"; ctx.lineWidth = 2;
  ctx.strokeRect(x0, y0, SQ, SQ);
  // SV cursor
  ctx.beginPath();
  ctx.arc(x0 + wheel.s * SQ, y0 + (1 - wheel.v) * SQ, 7, 0, 7);
  ctx.fillStyle = "#fff"; ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = "#000"; ctx.stroke();
  // swatches + hex
  const [r, g, b] = hsvToRgb(wheel.h, wheel.s, wheel.v);
  const hex = rgbToHex(r, g, b);
  $("wheel-new").style.background = hex;
  $("wheel-hex").textContent = hex;
  wheel.current = hex;
}
function wheelFromEvent(e) {
  const cv = $("wheel-cv"), r = cv.getBoundingClientRect();
  const t = (e.touches && e.touches[0]) || e;
  const x = (t.clientX - r.left) * (280 / r.width), y = (t.clientY - r.top) * (280 / r.height);
  const C = 140, dx = x - C, dy = C - y, dist = Math.hypot(dx, dy);
  const R_OUT = 138, R_IN = 108, SQ = 150, x0 = C - SQ / 2, y0 = C - SQ / 2;
  if (dist >= R_IN - 8 && dist <= R_OUT + 8) {
    // hue ring
    let h = Math.atan2(dy, dx) * 180 / Math.PI;
    wheel.h = ((h % 360) + 360) % 360;
  } else if (x >= x0 && x <= x0 + SQ && y >= y0 && y <= y0 + SQ) {
    // SV square
    wheel.s = Math.min(1, Math.max(0, (x - x0) / SQ));
    wheel.v = Math.min(1, Math.max(0, 1 - (y - y0) / SQ));
  }
  drawWheel();
}
function showWheel(hex, onPick) {
  const [r, g, b] = hexToRgb(hex);
  const [h, s, v] = rgbToHsv(r, g, b);
  wheel.h = h; wheel.s = s; wheel.v = Math.max(v, 0.05);
  wheel.picked = hex; wheel.onPick = onPick || null;
  $("wheel-picked").style.background = hex;
  $("wheel-pop").hidden = false;
  drawWheel();
}
function hideWheel() { $("wheel-pop").hidden = true; wheel.onPick = null; }
function initWheel() {
  const cv = $("wheel-cv"); if (!cv) return;
  const h = e => { e.preventDefault(); wheelFromEvent(e); };
  cv.addEventListener("pointerdown", h);
  cv.addEventListener("pointermove", e => { if (e.buttons) h(e); });
  $("wheel-use").onclick = () => {
    const hex = wheel.current || wheel.picked;
    const cb = wheel.onPick;
    hideWheel();
    if (cb) cb(hex);
  };
  $("wheel-cancel").onclick = () => {
    wheelPickingFromMap = false;
    hideWheel();
    // v5.61.0: cancel hands the brush back — Lloyd's bug. Otherwise the
    // eyedropper stays armed and the next map tap reopens the wheel.
    if (typeof setBrushTool === "function" && typeof lastBrush !== "undefined") {
      setBrushTool(lastBrush);
    }
  };
  // v5.61.0: pick from map — hide wheel, next map tap grabs the color
  $("wheel-frommap").onclick = () => {
    wheelPickingFromMap = true;
    wheel.fromMap = wheel.onPick;   // stash the callback
    $("wheel-pop").hidden = true;
    toast("tap the map to pick a color");
  };
  $("wheel-pop").addEventListener("pointerdown", e => {
    if (e.target.id === "wheel-pop") hideWheel();
  });
}

// ---- palette swap (v5.61: Lloyd's call — recolor characters slot by slot) ----
// Retro palette-swap adapted for RGB sprites: the "palette" is extracted by
// clustering the sprite's actual pixels. Each cluster becomes a named slot
// (Robe, Eyes, …); the user picks a replacement color per slot on the wheel.
// At draw time pixels near a slot's original color are remapped. Cached.
const PALS = { THRESH: 34,   // cluster radius (euclidean RGB) for extraction
               MATCH: 30,    // remap radius at draw time
               MAX: 12 };    // slots shown
const palSwapCache = {};     // "tid:json(slots)" -> canvas
function palHex(r, g, b) {
  return "#" + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v)))
    .toString(16).padStart(2, "0")).join("");
}
function palDist(a, b) {   // a, b: [r,g,b]
  const dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}
// draw the tile's first frame to an offscreen canvas; null if art missing
function palTileCanvas(tid) {
  const t = (typeof customById !== "undefined") ? customById[tid] : null;
  if (!t) return null;
  const fr = (typeof ensureFrames === "function") ? ensureFrames(t) : null;
  const im = fr && fr[0];
  if (!im || !im.complete || !im.naturalWidth) return null;
  const cv = document.createElement("canvas");
  cv.width = im.naturalWidth; cv.height = im.naturalHeight;
  cv.getContext("2d").drawImage(im, 0, 0);
  return cv;
}
// cluster the sprite's opaque pixels into up to PALS.MAX colors
function extractPalette(tid) {
  const cv = palTileCanvas(tid);
  if (!cv) return null;
  const g = cv.getContext("2d");
  let d;
  try { d = g.getImageData(0, 0, cv.width, cv.height); }
  catch (e) { return null; }   // tainted canvas — can't read
  const px = d.data, clusters = [];
  const step = Math.max(1, Math.floor((cv.width * cv.height) / 4000));  // sample big art
  for (let i = 0; i < px.length; i += 4 * step) {
    if (px[i + 3] < 24) continue;   // transparent
    const c = [px[i], px[i + 1], px[i + 2]];
    let best = null, bd = 1e9;
    for (const cl of clusters) {
      const dd = palDist(c, cl.rgb);
      if (dd < bd) { bd = dd; best = cl; }
    }
    if (best && bd <= PALS.THRESH) {
      best.n++;
      // running mean keeps the centroid honest
      best.rgb[0] += (c[0] - best.rgb[0]) / best.n;
      best.rgb[1] += (c[1] - best.rgb[1]) / best.n;
      best.rgb[2] += (c[2] - best.rgb[2]) / best.n;
    } else if (clusters.length < 64) {
      clusters.push({ rgb: [c[0], c[1], c[2]], n: 1 });
    }
  }
  clusters.sort((a, b) => b.n - a.n);
  return clusters.slice(0, PALS.MAX).map(cl => ({
    hex: palHex(cl.rgb[0], cl.rgb[1], cl.rgb[2]),
    rgb: [Math.round(cl.rgb[0]), Math.round(cl.rgb[1]), Math.round(cl.rgb[2])],
    count: cl.n,
  }));
}
// hue-based slot name suggestions — the user renames freely
function suggestSlotName(hex) {
  const [r, g, b] = hexToRgb(hex);
  const [h, s, v] = rgbToHsv(r, g, b);
  if (s < 0.18) {
    if (v < 0.22) return "Outline";
    if (v > 0.82) return "Highlight";
    return "Shade";
  }
  if ((h < 18 || h >= 342)) return "Trim";
  if (h < 48) return (s < 0.62 ? "Skin" : "Trim");
  if (h < 75) return "Detail";
  if (h < 168) return "Detail";
  if (h < 262) return "Robe";
  return "Robe";   // purples read as cloth too
}
// the remapped sprite, cached. Returns `im` untouched when nothing to do.
function palSwapApply(tid, im) {
  const t = (typeof customById !== "undefined") ? customById[tid] : null;
  const ps = t && t.palswap;
  if (!ps || !ps.slots || !ps.slots.length) return im;
  if (!im || !im.naturalWidth) return im;
  const key = tid + ":" + JSON.stringify(ps.slots);
  if (t._psKey === key && t._psCanvas) return t._psCanvas;
  const cv = document.createElement("canvas");
  cv.width = im.naturalWidth; cv.height = im.naturalHeight;
  const g = cv.getContext("2d");
  g.drawImage(im, 0, 0);
  let d;
  try { d = g.getImageData(0, 0, cv.width, cv.height); }
  catch (e) { return im; }
  const px = d.data;
  const slots = ps.slots.map(s => ({
    rgb: hexToRgb(s.from), to: hexToRgb(s.to),
  }));
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 24) continue;
    const c = [px[i], px[i + 1], px[i + 2]];
    let best = null, bd = 1e9;
    for (const s of slots) {
      const dd = palDist(c, s.rgb);
      if (dd < bd) { bd = dd; best = s; }
    }
    if (best && bd <= PALS.MATCH) {
      px[i] = best.to[0]; px[i + 1] = best.to[1]; px[i + 2] = best.to[2];
    }
  }
  g.putImageData(d, 0, 0);
  t._psKey = key; t._psCanvas = cv;
  return cv;
}
function palSwapInvalidate(tid) {
  const t = (typeof customById !== "undefined") ? customById[tid] : null;
  if (t) { t._psKey = null; t._psCanvas = null; }
}

function eyedropperTap(cell) {
  // v5.45: pick the tile under the tap, then hand the brush straight back.
  const pl = paintLayer();
  if (pl === "collision") {
    selCollide = (coll[cell.y] && coll[cell.y][cell.x]) ? 1 : 0;
    document.querySelectorAll("#collide-palette .sw").forEach(x =>
      x.classList.toggle("sel", +x.dataset.cv === selCollide));
  } else if (layer === "colors" || wheelPickingFromMap) {
    // v5.61.0: on the colors layer (or picking from map via the wheel) the
    // eyedropper picks a COLOR — show Lloyd's color wheel to refine it.
    const g = tiles;
    let v = g[cell.y] ? g[cell.y][cell.x] : null;
    if (v && typeof v === "object") v = v.tid;
    const hex = (v != null && v !== "natural") ? (colorOf[v] || "#888888") : "#888888";
    if (v == null || v === "natural") {
      toast("nothing to pick there");
      wheelPickingFromMap = false;
      // v5.61.0: hand the brush back — don't leave the eyedropper armed
      if (typeof setBrushTool === "function" && typeof lastBrush !== "undefined") {
        setBrushTool(lastBrush);
      }
      return;
    }
    const cb = wheelPickingFromMap ? wheel.fromMap : null;
    wheelPickingFromMap = false;
    // v5.61.0: ensure swatches paint — set after popup is visible
    showWheel(hex, (pickedHex) => {
      if (cb) { cb(pickedHex); return; }
      // find the closest palette color to the refined pick
      const [pr, pg_, pb] = hexToRgb(pickedHex);
      let best = null, bestD = 1e9;
      for (const t of palette) {
        const c = t.color || "#000000";
        const [r, g, b] = hexToRgb(c);
        const d = (r - pr) ** 2 + (g - pg_) ** 2 + (b - pb) ** 2;
        if (d < bestD) { bestD = d; best = t.id; }
      }
      if (best != null) {
        selectTile(best);
        toast("color picked: " + pickedHex);
      }
      setBrushTool(lastBrush);
    });
    // v5.61.0: force swatch repaint after the popup is visible
    requestAnimationFrame(() => {
      $("wheel-picked").style.background = hex;
      drawWheel();
    });
    return;  // wheel handles the brush handoff
  } else {
    const g = pl === "objects" ? objects : tiles;
    let v = g[cell.y] ? g[cell.y][cell.x] : null;
    if (v && typeof v === "object") v = v.tid;
    if (v == null || v === "natural") { toast("nothing to pick there"); return; }
    selectTile(v);
  }
  setBrushTool(lastBrush);
  toast("picked — back to the brush");
}
function shapeStrokeMove(cell) {
  // v5.45: line/rect — rebuild the ghost from anchor to the finger.
  shapeCur = { x: cell.x, y: cell.y };
  stroke.cells.clear(); stroke.linkCells.clear();
  const bv = brushValue();
  const cells = brushTool === "line"
    ? bresenham(shapeAnchor.x, shapeAnchor.y, shapeCur.x, shapeCur.y)
    : rectCells(shapeAnchor.x, shapeAnchor.y, shapeCur.x, shapeCur.y, rectFill);
  for (const c of cells) {
    if (c[0] < 0 || c[1] < 0 || c[0] >= W || c[1] >= H) continue;
    addStrokeCell(c[0], c[1], bv);
  }
  dirtyFlag = true;
  queueRender(); updateScope(cell);
}

// -- tray UI: stamp picker + scatter mix -------------------------------------------
function buildStampRow() {
  const box = document.querySelector("#stamp-row .shapes");
  if (!box) return;
  box.innerHTML = "";
  for (const key of Object.keys(STAMP_SHAPES)) {
    const sh = STAMP_SHAPES[key];
    const b = document.createElement("button");
    b.className = "shape" + (key === stampShape ? " on" : "");
    b.title = sh.name + " stamp";
    b.innerHTML = '<span class="g">' + sh.glyph + "</span>" + sh.name;
    b.onclick = () => {
      stampShape = key; lsSet("cw_stampShape", key);
      box.querySelectorAll(".shape").forEach(x => x.classList.remove("on"));
      b.classList.add("on");
      if (brushTool !== "stamp") setBrushTool("stamp");
      toast("stamp: " + sh.name);
    };
    box.appendChild(b);
  }
}
function tileLabel(id) {
  const t = customById[id];
  if (t) return String(t.display || t.name || ("#" + id)).slice(0, 10);
  const p = palette.find(x => x.id === id);
  if (p) return String(p.display || p.name || ("#" + id)).slice(0, 10);
  return "#" + id;
}
function persistMix() { lsSet("cw_scatterMix", JSON.stringify(scatterMix)); }
function buildScatterRow() {
  const box = document.querySelector("#scatter-row .mix");
  if (!box) return;
  box.innerHTML = "";
  for (const id of scatterMix) {
    const d = document.createElement("button");
    d.className = "mx"; d.title = tileLabel(id) + " — tap to drop";
    d.style.background = colorOf[id] || "#3a3f4d";
    d.innerHTML = "<span>" + esc(tileLabel(id)) + "</span>";
    d.onclick = () => {
      scatterMix = scatterMix.filter(v => v !== id);
      persistMix(); buildScatterRow();
    };
    box.appendChild(d);
  }
  const add = document.createElement("button");
  add.className = "mx add"; add.title = "add tiles to the mix";
  add.innerHTML = "<span style='font-size:22px'>" + (scatterArming ? "x" : "+") + "</span>";
  add.onclick = () => {
    scatterArming = !scatterArming;
    toast(scatterArming ? "tap palette tiles to add them — tap + again to stop"
                        : "mix closed");
    buildScatterRow();
  };
  box.appendChild(add);
  const sd = $("scatter-density"), sv = $("scatter-density-val");
  if (sd) { sd.value = scatterDensity; sd.oninput = () => {
    scatterDensity = +sd.value; lsSet("cw_scatterDensity", String(scatterDensity));
    if (sv) sv.textContent = scatterDensity + "%";
  }; }
  if (sv) sv.textContent = scatterDensity + "%";
}
function addScatterTile(id) {
  if (scatterMix.indexOf(id) >= 0) { toast("already in the mix"); return; }
  if (scatterMix.length >= 6) { toast("mix is full — tap a chip to drop it"); return; }
  scatterMix.push(id); persistMix(); buildScatterRow();
  toast("added — " + scatterMix.length + "/6");
}
// -- the more-tools sheet -------------------------------------------------------------
const MORE_TOOLS = [
  ["fill", "\uD83E\uDEA3", "Fill", "bucket-fill a matching area"],
  ["eyedropper", "\uD83D\uDCA7", "Eyedropper", "pick a tile off the map"],
  ["line", "\uD83D\uDCCF", "Line", "press-drag-release a straight line"],
  ["rect", "\u25AD", "Rectangle", "press-drag-release a box"],
  ["scatter", "\uD83C\uDFB2", "Scatter", "random texture from your mix"],
  ["select", "\uD83D\uDD0D", "Select", "inspect instead of painting"],
];
function buildMoreSheet() {
  const sh = $("more-sheet");
  if (!sh) return;
  sh.innerHTML = "";
  for (const mt of MORE_TOOLS) {
    const key = mt[0];
    const b = document.createElement("button");
    b.className = "mrow" + (brushTool === key ? " on" : "");
    b.dataset.tool = key;
    b.innerHTML = '<span class="e">' + mt[1] + "</span><span>" + mt[2] +
                  '<span class="d">' + mt[3] + "</span></span>";
    if (key === "rect") {
      const tg = document.createElement("span");
      tg.style.cssText = "margin-left:auto;font-size:13px;color:#ffd75f;border:1px solid #665f3a;border-radius:8px;padding:6px 10px";
      tg.textContent = "fill: " + (rectFill ? "on" : "off");
      tg.onclick = ev => {
        ev.stopPropagation();
        rectFill = !rectFill; lsSet("cw_rectFill", rectFill ? "1" : "0");
        tg.textContent = "fill: " + (rectFill ? "on" : "off");
      };
      b.appendChild(tg);
    }
    b.onclick = () => { setBrushTool(key); closeMoreSheet(); buzz(10); };
    sh.appendChild(b);
  }
}
function openMoreSheet() { const sh = $("more-sheet"); if (sh) sh.classList.add("open"); }
function closeMoreSheet() { const sh = $("more-sheet"); if (sh) sh.classList.remove("open"); }
function toggleMoreSheet() { const sh = $("more-sheet"); if (sh) sh.classList.toggle("open"); }

// -- init --------------------------------------------------------------------------------
(function initTouchTools() {
  stampShape = lsGet("cw_stampShape", "b2");
  if (!STAMP_SHAPES[stampShape]) stampShape = "b2";
  try { scatterMix = JSON.parse(lsGet("cw_scatterMix", "[]")) || []; }
  catch (e) { scatterMix = []; }
  scatterMix = scatterMix.filter(v => typeof v === "number").slice(0, 6);
  scatterDensity = clampDensity(lsGet("cw_scatterDensity", 60));
  rectFill = lsGet("cw_rectFill", "0") === "1";
  buildStampRow(); buildScatterRow(); buildMoreSheet();
  scopeCtx = $("brush-scope-cv").getContext("2d");
  $("bb-stamp").onclick = () => { closeMoreSheet(); setBrushTool("stamp"); buzz(10); };
  $("bb-paint").onclick = () => { closeMoreSheet(); setBrushTool("paint"); buzz(10); };
  $("bb-erase").onclick = () => { closeMoreSheet(); setBrushTool("erase"); buzz(10); };
  // v5.45: the more button opens on tap (discoverable) or on long-press (spec).
  let moreLpTimer = null, moreLpFired = false;
  const bbMore = $("bb-more");
  bbMore.addEventListener("pointerdown", () => {
    moreLpFired = false;
    moreLpTimer = setTimeout(() => { moreLpFired = true; buzz(10); openMoreSheet(); }, 450);
  });
  bbMore.addEventListener("pointerup", () => clearTimeout(moreLpTimer));
  bbMore.addEventListener("pointercancel", () => clearTimeout(moreLpTimer));
  bbMore.addEventListener("click", () => { if (!moreLpFired) { buzz(10); toggleMoreSheet(); } });
  $("bb-stamp").classList.add("on");   // stamp is the hero default
})();

// ---- v5.45.1: touch arbitration --------------------------------------------
// The gesture language, as pure logic (no DOM) — the node suite drives it,
// the page implements it with its own pointer bookkeeping:
//   one finger + brush armed  -> paint (ghost buffers, commits on release)
//   one finger, quick tap     -> one-shot tools fire (select/fill/eyedropper)
//   one finger, ~500ms still  -> contextual actions menu
//   two fingers               -> pan/zoom always wins, any ghost is dropped
function arbiterNew() {
  return { pts: {}, order: [], mode: "idle", menu: false };
}
function arbiterDown(st, id, x, y, t) {
  if (st.order.length >= 2) return null;   // third finger: ignored
  st.pts[id] = { x0: x, y0: y, x: x, y: y, t0: t, moved: false };
  st.order.push(id);
  if (st.order.length === 2) { st.mode = "pan"; return "pan"; }
  st.mode = "one"; st.menu = false;
  return "brush";
}
function arbiterMove(st, id, x, y, t) {
  const p = st.pts[id];
  if (!p) return null;
  p.x = x; p.y = y;
  if (st.mode === "pan") return "pan";
  if (st.mode !== "one") return null;
  if (Math.hypot(x - p.x0, y - p.y0) > 12) {   // fat-finger drag threshold
    p.moved = true; st.mode = "paint";
    return "paint";
  }
  return null;
}
function arbiterUp(st, id, x, y, t) {
  const p = st.pts[id];
  if (!p) return null;
  delete st.pts[id];
  st.order = st.order.filter(k => k !== id);
  let out = null;
  if (st.mode === "one" && !p.moved && !st.menu && (t - p.t0) <= 300) out = "tap";
  else if (st.mode === "paint") out = "paint-end";
  else if (st.menu) out = "menu-end";
  if (!st.order.length) { st.mode = "idle"; st.menu = false; }
  else if (st.mode === "pan") {
    // the pan collapsed back to one finger — it becomes a fresh touch
    const r = st.pts[st.order[0]];
    if (r) { r.x0 = r.x; r.y0 = r.y; r.t0 = t; r.moved = false; }
    st.mode = "one"; st.menu = false;
  }
  return out;
}
function arbiterLongCheck(st, id, t) {
  // the page's ~500ms timer calls this — a still finger sends no moves.
  const p = st.pts[id];
  if (!p || st.mode !== "one" || st.order.length !== 1 || p.moved) return null;
  if (Math.hypot(p.x - p.x0, p.y - p.y0) > 12) return null;
  if (t - p.t0 < 500) return null;
  st.mode = "menu"; st.menu = true;
  return "menu";
}

// -- page wiring: the long-press menu -----------------------------------------
let lpTimer = null, lpId = null, lpX0 = 0, lpY0 = 0, pendingTap = null, strokeMoved = false;
function disarmLongPress() {
  if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
  lpId = null; pendingTap = null;
}
function armLongPress(e, cell) {
  // v5.45.1: single finger, brush or select armed. Starts the ~500ms clock:
  // a still finger gets the contextual menu, a drag paints, a quick lift
  // is a tap (one-shot tools fire on release, not on press).
  disarmLongPress();
  lpId = e.pointerId; lpX0 = e.clientX; lpY0 = e.clientY;
  if (brushTool === "fill" || brushTool === "eyedropper" || brushTool === "select")
    pendingTap = { tool: brushTool, cell: { x: cell.x, y: cell.y } };
  lpTimer = setTimeout(() => {
    lpTimer = null;
    if (ptrs.size !== 1 || !ptrs.has(lpId)) return;          // now panning
    const p = ptrs.get(lpId);
    if (Math.hypot(p.x - lpX0, p.y - lpY0) > 12) return;     // it was a drag
    if (strokeMoved) return;
    // a stationary long-press was asking for actions, not paint — drop the
    // ghost if the finger never dragged.
    if (stroke) { stroke = null; hideScope(); queueRender(); }
    pendingTap = null;
    closeMoreSheet(); closeOverlays();   // v5.53.2: was closeTray() — never
    buzz(25);   // v5.45.3: the hold registered — here's your menu
    openCtxMenu(cell, p.x, p.y);
  }, 520);
}
function firePendingTap(e) {
  // v5.45.1: one-shot tools commit on the quick lift, not on press, so a
  // long-press can claim the gesture for the contextual menu instead.
  const pt = pendingTap;
  pendingTap = null;
  if (!pt) return;
  const cell = (e && evCell(e)) || pt.cell;
  if (!cell) return;
  if (pt.tool === "fill") floodFillStroke(cell);
  else if (pt.tool === "eyedropper") eyedropperTap(cell);
  else if (pt.tool === "select") {
    if (moveArmed) moveTap(cell); else inspectTap(cell);
  }
}
function openCtxMenu(cell, cx, cy) {
  // v5.45.1: thumb-reachable actions at the fingertip — pick, inspect, undo.
  const m = $("ctx-menu");
  m.innerHTML = "";
  const rows = [
    ["\uD83D\uDCA7", "Pick tile here", () => eyedropperTap(cell)],
    ["\uD83D\uDD0D", "Inspect here", () => inspectTap(cell)],
    ["\u21A9", "Undo", () => doUndo()],
  ];
  for (const r of rows) {
    const b = document.createElement("button");
    b.className = "crow";
    b.innerHTML = '<span class="e">' + r[0] + "</span>" + r[1];
    b.onclick = () => { closeCtxMenu(); r[2](); };
    m.appendChild(b);
  }
  m.style.left = Math.max(8, Math.min(window.innerWidth - 220, cx - 100)) + "px";
  m.style.top = Math.max(8, cy - 200) + "px";
  m.classList.add("open");
}
function closeCtxMenu() { const m = $("ctx-menu"); if (m) m.classList.remove("open"); }
function buzz(ms) {
  // v5.45.3: haptic ticks for tool switches, sheets, the long-press menu,
  // and stroke commits. Guarded — iPhone Safari simply has no vibrate.
  try { if (navigator.vibrate) navigator.vibrate(ms || 12); } catch (e) {}
}

// -- v5.45.1: animated palette tiles -------------------------------------------
// Torches, water, portals dance in the tray with zero animation UI — the
// same 150ms heartbeat as the tray preview, repainting only visible swatches
// whose frame signature actually changed.
const palAnimLast = {};
function palAnimSig(t, now) {
  // pure repaint signature: stable within a frame, changes when the frame
  // does. FX-layer motion has no frame index, so it rides the 150ms clock.
  const fi = stateFrameIdx(t, "idle", now);
  const fx = ((t.frames || 0) <= 1) && tileHasMotion(t.id);
  return fi + (fx ? ":" + Math.floor(now / 150) : "");
}
function animSwatchIds(tiles) {
  // pure: which tile ids earn a live palette swatch. Node-testable.
  const out = [];
  for (const t of tiles || []) {
    if (!t) continue;
    if (((t.frames || 0) > 1) || tileHasMotion(t.id)) out.push(t.id);
  }
  return out;
}
function paletteAnimTick() {
  if (document.hidden) return;
  if (sheetView !== "tiles") return;   // v5.47: the palette lives in the sheet now
  const tray = $("sheet-view-tiles") || $("tray-left");
  const now = performance.now();
  const tr = tray.getBoundingClientRect();
  const cvs = document.querySelectorAll('#paint-strip canvas[data-tid]');
  for (let i = 0; i < cvs.length; i++) {
    const cv = cvs[i];
    const tid = +cv.dataset.tid;
    const t = customById[tid];
    if (!t) continue;
    if (((t.frames || 0) <= 1) && !tileHasMotion(tid)) continue;
    const r = cv.getBoundingClientRect();
    if (r.bottom < tr.top || r.top > tr.bottom) continue;   // scrolled away
    const sig = palAnimSig(t, now);
    if (palAnimLast[tid] === sig) continue;
    palAnimLast[tid] = sig;
    drawAnimFrame(cv.getContext("2d"), t, "idle", now, { w: cv.width, h: cv.height });
  }
}

canvas.addEventListener("pointerdown", async e => {
  e.preventDefault();
  lastTouchX = e.clientX; lastTouchY = e.clientY;   // v5.45: the scope follows
  touchDrag = true;   // v5.36.1: timers skip redraws until the finger lifts
  closeCtxMenu();      // v5.45.1: a new touch dismisses the action menu
  disarmLongPress();   // v5.45.1: re-armed below only for the brush path
  strokeMoved = false; // v5.45.1: the long-press menu needs an undragged stroke
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  if (ptrs.size === 2) {
    // v2.1: second finger down — drop any in-progress paint, gesture takes over
    gesture = null;
    if (stroke) { stroke = null; hideScope(); queueRender(); }  // v5.45: ghost-only — nothing was written
    if (hstroke) { hstroke = null; queueRender(); }  // v5.45.2: ghost-only — grid untouched, no refresh needed
    panStart = null;
    return;
  }
  if (ptrs.size > 2) return;
  if (panMode) {  // v2.2: single-finger drag pans via transform offset
    panStart = { x: e.clientX, y: e.clientY, px: panX, py: panY };
    return;
  }
  const cell = evCell(e); if (!cell) return;
  // v5.61 Stage 5: shell drawer outside-tap. A confirmed map tap with no tool
  // armed tells the parent shell to close the Build Drawer. The parent reads
  // live iframe state (itemPlace/npcPlace/brush) so an active placement never
  // dismisses. Additive, shellframe only, never fires in the classic HUD.
  try {
    if (document.documentElement.dataset.shellframe === "1" &&
        window.parent && window.parent !== window &&
        typeof window.parent.shellMapTapped === "function")
      window.parent.shellMapTapped();
  } catch (e) {}
  // v5.47: a numbered patrol pin under the finger opens the walker's event
  // card — only when no other tool claims the tap.
  if (!playMode && !buildBreak && !selectTool && !patrolTool && !ruleDraft && !traitTool &&
      !melodyPick && !itemPlace && !npcPlace && !erasing && !heightTool && !portalTool) {
    const pinHit = patrolPinAt(cell.x, cell.y);
    if (pinHit) { selectNpcPatrol(pinHit); return; }
  }
  if (playMode && !buildBreak) { playTap(cell); return; }
  if (buildBreak) {
    // v5.29: build-break — the sim is paused, so taps paint instead of walking.
    // Only the brush (and tile eraser): inspect/select/patrol/rule/trait tools
    // stay rested, and the eraser never lifts gear/folks (they belong to the
    // paused run). The hero's own cell is off-limits — never strand him.
    if (hero && cell.x === hero.x && cell.y === hero.y) { toast("that's where the hero stands"); return; }
    stroke = { cells: new Map(), linkCells: new Map(), layer };
    strokeAdd(cell);
    return;
  }
  // v5.23.3: direct object inspect.
  if (!selectTool && paintLayer() === "objects" && !erasing &&
      objects[cell.y] && objects[cell.y][cell.x] != null) {
    inspectTap(cell);
    return;
  }
  if (selectTool) {   // v4.3: the inspector, not paint
    if (moveArmed) { moveTap(cell); return; }   // v4.8: carrying something — places now
    armLongPress(e, cell);   // v5.45.1: tap inspects, long-press opens actions
    return;
  }
  if (patrolTool) { patrolTap(cell); return; }   // v3.4: patrol stops, not paint
  if (ruleDraft) { ruleTap(cell); return; }      // v3.9: binding a game rule
  if (traitTool) { traitTap(cell); return; }    // v4.0: stamping nature
  if (melodyPick) { melodyPickTap(cell); return; }  // v5.12: marking a mission target
  if (itemPlace) { itemPlaceTap(cell); return; }      // v5.13: dropping gear
  if (npcPlace) { npcPlaceTap(cell); return; }        // v5.13: placing folks
  if (erasing && await eraseGearTap(cell)) return;    // v5.13: eraser lifts gear/folks
  if (heightTool) { hstroke = { cells: new Map() }; heightStrokeAdd(cell); return; }  // v5.29
  if (portalTool) { portalTap(cell); return; }  // v5.29: link a pocket map
  // v5.45: the touch painting toolkit — one finger paints through the active
  // brush; two fingers pan/zoom; commit happens on release.
  // v5.45.1: one-shot tools (fill, eyedropper) wait for the quick lift, so a
  // long-press can claim the gesture for the contextual menu instead.
  armLongPress(e, cell);
  if (brushTool === "fill" || brushTool === "eyedropper") return;
  if (brushTool === "line" || brushTool === "rect") {
    shapeAnchor = { x: cell.x, y: cell.y }; shapeCur = { x: cell.x, y: cell.y };
    stroke = { cells: new Map(), linkCells: new Map(), layer: paintLayer() };
    shapeStrokeMove(cell);
    return;
  }
  if (brushTool === "scatter") {
    stroke = { cells: new Map(), linkCells: new Map(), layer: paintLayer() };
    scatterStrokeAdd(cell);
    return;
  }
  if (brushTool === "stamp") {
    stroke = { cells: new Map(), linkCells: new Map(), layer: paintLayer() };
    stampStrokeAdd(cell);
    return;
  }
  stroke = { cells: new Map(), linkCells: new Map(), layer: paintLayer() };
  // v5.29: the WIRE layer, not the tab name — the server only knows
  // tiles/objects/collision, and a "characters"/"colors" tab name used to
  // 400 the whole stroke, wiping the optimistic preview on refresh
  // (placed characters "poofed" the moment the finger lifted).
  strokeAdd(cell);
});
// v2.2: two fingers on the map — drag pans, pinch zooms around the fingers
function onGestureMove() {
  const p = [...ptrs.values()];
  if (p.length < 2) return;
  const dist = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  const mid = { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 };
  if (!gesture) { gesture = { startDist: dist, startPx: tilePx, lastMid: mid }; return; }
  // v2.4: quantize zoom to whole px — at 64x64 a redraw paints 4096 tiles, so
  // only re-render when the integer size actually changes. Finger tremor no
  // longer spams redraws; panning stays cheap (layout only, no redraw).
  const newPx = Math.max(8, Math.min(64, Math.round(gesture.startPx * dist / gesture.startDist)));
  if (newPx !== tilePx) { manualZoom = true; zoomAt(mid.x, mid.y, newPx); }
  panX += mid.x - gesture.lastMid.x;
  panY += mid.y - gesture.lastMid.y;
  clampPan(); layout();
  gesture.lastMid = mid;
}
canvas.addEventListener("pointermove", e => {
  if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size >= 2) { e.preventDefault(); onGestureMove(); return; }
  if (panMode) {
    if (!panStart) return;
    e.preventDefault();
    panX = panStart.px + (e.clientX - panStart.x);
    panY = panStart.py + (e.clientY - panStart.y);
    clampPan(); layout();
    return;
  }
  if (hstroke) {  // v5.29: sculpting drag
    e.preventDefault();
    const cell = evCell(e); if (cell) heightStrokeAdd(cell);
    return;
  }
  if (!stroke) return;
  e.preventDefault();
  const cell = evCell(e); if (!cell) return;
  strokeMoved = true;   // v5.45.1: this stroke was a drag, not a long-press
  lastTouchX = e.clientX; lastTouchY = e.clientY;   // v5.45
  if (brushTool === "line" || brushTool === "rect") shapeStrokeMove(cell);
  else if (brushTool === "stamp") stampStrokeAdd(cell);
  else if (brushTool === "scatter") scatterStrokeAdd(cell);
  else strokeAdd(cell);
  updateScope(cell);   // v5.45.3: the scope tracks the fingertip live, even over visited cells
});
// v5.29: serialized paint queue. Strokes used to fire overlapping
// /api/stroke requests, and an earlier stroke's trailing refresh() could
// land in the middle of a NEW stroke, wiping its optimistic preview
// (refresh() replaces tiles/objects/coll wholesale). Strokes now queue:
// one request in flight at a time, and a single refresh() runs only after
// the queue drains with no stroke active. Failures toast the server's
// actual error (or the network error) instead of a bare "paint failed",
// and a failed stroke still funnels through the drain refresh so the
// canvas can never lie about what stuck.
let paintQueue = [];   // [{layer, cells, link_cells}]
let paintBusy = false;
let paintClean = true;   // v5.41: every pumped stroke echoed back cleanly
async function pumpPaintQueue() {
  if (paintBusy) return;
  const job = paintQueue.shift();
  if (!job) {
    // queue drained — v5.41: echoed strokes need no re-sync (the old full
    // refresh was a ~12MB download per stroke at 500x500). Refresh only
    // when a stroke failed or went unechoed, and never under a live stroke,
    // so a trailing refresh can't wipe a new stroke's optimistic preview.
    // Skipped reconciles stay dirty (paintClean untouched) so the next
    // drain retries them.
    if (!paintClean && !stroke) {
      try { await refresh(); } catch (e) {}
      paintClean = true;
    }
    return;
  }
  paintBusy = true;
  try {
    // v5.46: meaning + collision strokes ride their own endpoints.
    const r = job.semantic ? await api("/api/semantic/stroke", { cells: job.cells, terrain: job.terrain })
      : job.collStroke ? await api("/api/collision/stroke", { cells: job.cells })
      : await api("/api/stroke", job);
    if (!r.ok) { toast("paint failed: " + (r.error || "unknown error")); paintClean = false; }
    else if (job.file === currentFile && r.cells && r.cells.length) applyStrokeEcho(r.cells);
    else if (job.file !== currentFile) { /* map switched mid-stroke — grids already replaced */ }
    else paintClean = false;   // no echo (old server?) — reconcile the old way
  } catch (e) {
    // v5.27: auth failures already surface the login overlay via api()
    paintClean = false;
    if (!(e && e.auth)) toast("paint failed: " + ((e && e.message) || "network error"));
  }
  paintBusy = false;
  pumpPaintQueue();
}
// v5.41: apply the server's resolved stroke cells (authoritative values,
// including linked collision stamps) onto the optimistic preview — the
// preview becomes exact with no full-map re-download.
function applyStrokeEcho(cells) {
  for (const c of cells) {
    if (c.x < 0 || c.y < 0 || c.x >= W || c.y >= H) continue;
    // v5.46: meaning/collision strokes echo tag + hazard cells too.
    const g = c.layer === "objects" ? objects : c.layer === "collision" ? coll
      : c.layer === "semantic" ? semGrid : c.layer === "hazard" ? hazGrid : tiles;
    if (!g || !g[c.y]) continue;
    g[c.y][c.x] = c.v;
    // v5.41: the old trailing refresh() rebuilt these sets — a newly
    // painted animated/FX tile must join them now, or it sits still until
    // the next full reload. Removals leave stale ids behind harmlessly
    // (one Set lookup per visible cell; no cell carries the id anymore).
    if (c.layer === "tiles" && c.v) {
      const t = customById[c.v];
      if (t && t.frames > 1) animOnMap.add(c.v);
      if (typeof tileHasMotion === "function" && tileHasMotion(c.v)) fxOnMap.add(c.v);
    }
    markBaseDirty(c.x - 1, c.y - 1, c.x + 1, c.y + 1);
  }
  if (cells.some(c => c.layer === "objects")) invalidateHeroes();
  queueRender();
}
function endStroke() {
  if (panMode) { panStart = null; return; }
  if (!stroke) return;
  const s = stroke; stroke = null;
  hideScope();   // v5.45
  if (s.cells.size) {
    commitStrokeCells(s);   // v5.45: the buffered ghost lands on the grid now
    buzz(15);   // v5.45.3: the stroke landed
    // v5.46: meaning strokes and collision strokes ride their own endpoints —
    // the server resolves tags/decor/overlays and echoes every touched cell.
    if (s.semTerrain !== undefined)
      paintQueue.push({ semantic: true, terrain: s.semTerrain,
                        cells: [...s.cells.values()], file: currentFile });
    else if (s.collMode)
      paintQueue.push({ collStroke: true,
                        cells: [...s.cells.values()].map(c => ({ x: c.x, y: c.y, mode: s.collMode })),
                        file: currentFile });
    else
      paintQueue.push({ layer: s.layer, cells: [...s.cells.values()],
        link_cells: [...s.linkCells.values()], file: currentFile });   // v5.7: one call, one undo step
    // v5.61 Stage 5: shell feedback — the gesture landed. Guarded inside.
    if (typeof window.shellNotifyPlaced === "function")
      window.shellNotifyPlaced("paint", { count: s.cells.size });
  } else queueRender();
  pumpPaintQueue();
}
canvas.addEventListener("pointerup", e => {
  const mine = e.pointerId === lpId;   // v5.45.1: the long-press-tracked finger
  ptrs.delete(e.pointerId);
  if (ptrs.size < 2) gesture = null;
  if (mine) { firePendingTap(e); disarmLongPress(); }   // v5.45.1: one-shot tools commit on the quick lift
  if (ptrs.size === 0) { touchDrag = false; endStroke(); endHeightStroke(); queueRender(); }  // v5.29; v5.36.1: one catch-up redraw
});
canvas.addEventListener("pointercancel", e => {
  ptrs.delete(e.pointerId);
  touchDrag = false;   // v5.36.1
  gesture = null; panStart = null;
  disarmLongPress();   // v5.45.1
  hideScope();   // v5.45
  if (stroke) { stroke = null; queueRender(); }   // v5.45: ghost only — nothing to revert
  if (hstroke) { hstroke = null; queueRender(); }   // v5.45.2: ghost only — nothing was written
});
// v5.51.3: trackpad pinch zooms the MAP — desktop browsers report a two-finger
// trackpad pinch as wheel events with ctrlKey === true, which the browser would
// otherwise eat as *page* zoom (magnifying the whole HUD — Lloyd's "can they
// not respect each other"). Intercept only on the canvas: preventDefault blocks
// the browser's page zoom and the gesture routes into the existing zoomAt(),
// anchored at the cursor, exactly like the HUD's + / − buttons. Plain wheel
// keeps today's behavior (nothing is bound to it — there is no scroll
// container), keyboard Ctrl+Plus stays the browser's (the v5.51.2 hint covers
// it), and touch pinch keeps its own Pointer Events path.
let _pinchAccum = 0;   // v5.51.3: accumulated ctrl+wheel delta between zoom steps
function onCanvasWheel(e) {
  if (!e.ctrlKey) return;              // plain wheel: no binding today — untouched
  e.preventDefault();                  // block the browser's page zoom
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;  // wheel lines -> px
  _pinchAccum += dy;
  // v5.51.3: sweep continuously — apply in the same 8px steps as the +/−
  // buttons so one pinch sweeps smoothly instead of jumping; zoomAt clamps.
  const THRESH = 50;
  const steps = Math.trunc(_pinchAccum / THRESH);
  if (steps) {
    _pinchAccum -= steps * THRESH;
    manualZoom = true;
    zoomAt(e.clientX, e.clientY, tilePx - steps * 8);  // pinch-out (dy<0) zooms in
  }
}
canvas.addEventListener("wheel", onCanvasWheel, { passive: false });

// v1.7 camera: Move toggles pan mode, -/+ zoom, Fit re-fits the screen
$("btn-pan").onclick = () => {
  panMode = !panMode;
  $("btn-pan").classList.toggle("on", panMode);
  toast(panMode ? "move mode — drag the map to pan" : "paint mode");
};

// ---- playtest ---------------------------------------------------------------
let playOver = false;   // v3.9: a win/lose freezes movement until Play again
async function syncMap() {
  // v3.9: re-pull the tile grids without touching zoom — game rules (keys,
  // doors) change the map server-side during play and the cache goes stale.
  // v4.0: traits can change during play too (gathered wood, built fires).
  try {
    const m = await api("/api/map");
    tiles = m.tiles; objects = m.objects; coll = m.collision;
    markBaseDirty();   // v5.41: server changed the map under us — full redraw
    invalidateHeroes();   // v5.41: objects grid may have changed
  } catch (e) {}
  await loadTraits();
}
// v3.9: run the per-step events the server attached — messages toast, unlocks
// re-sync the map, a win/lose ends the walk and shows the overlay.
async function playEvents(evs) {
  let over = false;
  for (const e of evs || []) {
    if (e.t === "message" || e.t === "unlock" || e.t === "toast") {  // v4.0: nature toasts
      toast(e.text);
      if (e.t === "unlock") await syncMap();
    } else if (e.t === "win" || e.t === "lose") {
      over = true;
      endPlay(e.t, e.text);
    } else if (e.t === "shop") {   // v5.13: merchant time
      await syncInv(); await openShop(e.npc);
    } else if (e.t === "npcs") {   // v5.13: villager moved around
      await loadNpcs();
    }
  }
  return over;
}
function endPlay(kind, text) {
  playOver = true;
  if (heroTimer) { clearTimeout(heroTimer); heroTimer = null; }
  if (stepTimer) { clearTimeout(stepTimer); stepTimer = null; }
  heroSwimming = false; heroInDeep = false;
  $("end-emoji").textContent = kind === "win" ? "🏁" : "💀";
  $("end-text").textContent = text;
  $("end-overlay").hidden = false;
  render();
}
$("end-again").onclick = async () => {
  const r = await api("/api/play/start", {});
  $("end-overlay").hidden = true;
  playOver = false;
  if (r.ok) hero = { x: r.x, y: r.y };
  syncNature(r);   // v4.0: fresh meters for the new run
  await syncMap();   // picked-up keys and opened doors come back
  toast("back to the start — go again");
};
async function playTap(cell) {
  if (heroTimer || playOver) return;  // let the current walk finish first
  // v5.40: tapping a paused walker while standing next to him = hello, no walk
  if (hero) {
    // v5.50: tapping Melody herself while standing close = talk, no walk
    if (melodyNpc &&
        Math.round(melodyNpc.x) === cell.x && Math.round(melodyNpc.y) === cell.y &&
        Math.max(Math.abs(melodyNpc.x - hero.x), Math.abs(melodyNpc.y - hero.y)) <= 2) {
      openMelDock(); return;
    }
    const w = npcs.find(n => n.pauseUntil &&
      Math.round(n.x) === cell.x && Math.round(n.y) === cell.y &&
      Math.max(Math.abs(n.x - hero.x), Math.abs(n.y - hero.y)) <= 1);
    if (w) { fireWalkerInteract(w); return; }
  }
  const r = await api("/api/play/move", { x: cell.x, y: cell.y });
  if (!r.ok) { toast("play failed"); return; }
  if (r.edge_warp && !r.warp) r.warp = r.edge_warp;  // v5.42: edge crossing
  if (r.warp) { await warpRefresh(r); return; }   // v5.29: stepped through a portal
  if (r.notice) toast(r.notice);   // v5.42: broken portal link
  syncNature(r);   // v4.0: the walk may change meters / inventory
  const path = r.path || [];
  if (!path.length) { toast("can't reach that tile"); return; }
  const swim = r.swim || [];   // v3.2: per-step water flags from the server
  const deep = r.deep || [];   // v3.6: per-step deep-water flags (swim hook)
  const evts = r.events || []; // v3.9: per-step game-rule events
  let i = 0;
  const step = async () => {
    hero = { x: path[i][0], y: path[i][1] };
    heroSwimming = !!swim[i];   // ripple + slow wading through water
    heroInDeep = !!deep[i];     // v3.6: lights the swim-animation hook below
    const evs = evts[i] || [];
    i++; render();
    // v5.40: walked up to a resting walker — he notices you
    for (const w of walkerNear(hero.x, hero.y)) fireWalkerInteract(w);
    melodyProximity();   // v5.50: close enough to Melody to talk?
    if (await playEvents(evs)) { heroTimer = null; return; }
    if (i >= path.length) { heroTimer = null; heroSwimming = false; heroInDeep = false; refreshSight(); syncMissionHud(); return; }
    const wms = RULES.walk_ms;   // v3.7: tap-to-walk obeys this build's rules
    heroTimer = setTimeout(step, (swim[i] || deep[i]) ? wms * RULES.swim_mult : wms);
  };
  heroTimer = setTimeout(step, 0);
}
// v5.47: the always-visible Play — the menu button and the floating FAB
// share this one toggle. Entering snapshots camera + selection; exiting
// hands both back exactly (restoreCameraSel).
async function togglePlay() {
  if (!playMode) {
    // v5.47: snapshot before the run — the camera and selection below are
    // the creator's, and the run returns them untouched.
    snapCameraSel();
    buildBreakUIOff();   // v5.29: a fresh run never starts mid-break
    const r = await api("/api/play/start", {});
    if (!r.ok) { toast("play failed"); return; }
    playMode = true; hero = { x: r.x, y: r.y };
    walkerShown = new Set();   // v5.40: fresh hellos for a fresh run
    // v5.29: the flagged PC leads this run — his sprite and his size.
    // No flags: the tile pick (or the gold circle, as before).
    const _fh0 = flagHeroes();
    playHeroTid = _fh0.length ? _fh0[0].tid : primaryHeroTile();
    playHeroSize = _fh0.length ? _fh0[0].size : 1.0;
    refreshSight();   // v5.10: fog of war starts from the spawn
    restBrushTools();   // v5.45: the brush bar is the single source of truth
    // v3.4: patrol tool rests during play; NPCs start walking their routes
    cancelPatrol();
    grCancel();   // v3.9: a half-drafted rule doesn't follow you into play
    traitTool = false; $("btn-traits").classList.remove("on");  // v4.0: stamping rests
    restBrushTools();   // v5.45
    setHeightTool(false); portalTool = false; $("btn-portal").classList.remove("on");  // v5.29: tools rest
    syncNature(r);   // v4.0: meters + inventory onto the HUD
    natureTimer = setInterval(natureTick, 2000);   // v4.0: ambient nature
    wxStart();   // v4.1: the sky performs
    playOver = false; $("end-overlay").hidden = true;
    runHintShown = false;   // v4.5: the run hint teaches once per run
    await buildNpcs();
    // v5.50: she walks into the dungeon — this world is her home, not the pockets
    melodyHomeMap = currentFile; melodyGreeted = false;
    await spawnMelodyNpc();
    if (npcs.length) npcTimer = setInterval(() => npcTick(0.1), 100);
    await syncMissionHud();   // v5.12: Melody's objective HUD for this run
    await syncInv();   // v5.13: pack + gold onto the HUD
    // "can't reach" confusion was play mode intercepting taps — paint tools rest now
    $("btn-play").classList.add("on");
    $("budget-strip").hidden = true;   // v5.50.14: meters owns this corner during a run
    // v5.47: full map for the run — the panel UI hides, the FAB becomes Stop
    // v5.50: the renderer hides its own panels (sheet: closed; trays: shut)
    PanelSys.renderer().close();
    const _fab = $("btn-play-fab");
    _fab.textContent = "■"; _fab.classList.add("playing");
    await refreshRules();   // v3.7: this build's rules + touch controls
    padStart();             // v3.7: controller polling
    toast("play mode — tap a tile to walk there");
  } else {
    await api("/api/play/stop", {});
    if (buildBreak) buildBreakUIOff();   // v5.29: leaving play ends the break too (timers already cleared below)
    playMode = false; hero = null; heroSwimming = false; heroInDeep = false;
    playHeroTid = null; playHeroSize = 1.0;   // v5.29: run's hero pick rests
    if (heroTimer) { clearInterval(heroTimer); heroTimer = null; }
    if (npcTimer) { clearInterval(npcTimer); npcTimer = null; }   // v3.4: walkers rest
    if (natureTimer) { clearInterval(natureTimer); natureTimer = null; }  // v4.0: nature rests
    wxStop();   // v4.1: the sky rests
    npcs = [];
    melodyNpc = null; melodyGreeted = false; $("mel-talk").hidden = true;   // v5.50: she leaves with the run
    clearTimeout(stepTimer); stepTimer = null;   // v3.7: D-pad repeat stops
    $("mission-hud").hidden = true; missionDanger = new Set();  // v5.12
    updateDpad();   // v3.7: hide the touch controls (pad loop self-stops)
    $("btn-play").classList.remove("on");
    // v5.47: the panel UI comes back, the FAB becomes Play again
    // v5.50: the renderer brings its own panels back (trays stay shut)
    PanelSys.renderer().reopen();
    const _fab2 = $("btn-play-fab");
    _fab2.textContent = "▶"; _fab2.classList.remove("playing");
    playOver = false; $("end-overlay").hidden = true;   // v3.9
    await syncMap();   // v3.9: picked-up keys / opened doors come back
    $("gear-hud").hidden = true; $("pack-btn").hidden = true;   // v5.13: pack rests
    $("budget-strip").hidden = false;   // v5.50.14: budget + tap-undo back for editing
    packState = null;
    toast("back to editing");
    // v5.47: hand his camera and selection back exactly
    restoreCameraSel();
  }
  render();
}
$("btn-play").onclick = togglePlay;
// v5.29: build-break — paint while play is active (Lloyd's feedback #12).
// Chosen approach: unlock the brush with the simulation PAUSED — not save-state
// snapshot/restore. Why: a snapshot would have to serialize the whole server
// play session (hero pos, rule session, meters, mission run, NPCs, weather)
// and restore it exactly — any missed field corrupts the run. Pausing tears
// nothing down: the server session sits idle untouched, the client stops its
// timers, and painting goes through the normal /api/paint + /api/stroke
// endpoints (which already accept paint while a session is active). Resume =
// syncMap + restart timers. Nothing serialized, nothing to restore wrong.
function buildBreakUIOff() {
  buildBreak = false;
  const b = $("btn-buildbreak");
  b.classList.remove("on");
  b.innerHTML = "&#128396;&#65039; Touch up (pause sim)";
  $("buildbreak-chip").hidden = true;
}
async function toggleBuildBreak() {
  if (!playMode) { toast("play first, then touch up"); return; }
  if (playOver) { toast("the run is over — play again first"); return; }
  if (!buildBreak) {
    if (heroTimer) { toast("let the hero finish walking first"); return; }
    // freeze the sim: no walks, no NPC steps, no nature ticks, no weather.
    // The server session (hero pos, keys, meters, NPCs) is untouched — idle.
    clearTimeout(stepTimer); stepTimer = null; runMode = false;  // D-pad repeat halts
    if (npcTimer) { clearInterval(npcTimer); npcTimer = null; }   // walkers rest
    if (natureTimer) { clearInterval(natureTimer); natureTimer = null; }  // nature holds its breath
    wxStop();   // the sky rests
    buildBreak = true;
    const b = $("btn-buildbreak");
    b.classList.add("on");
    b.innerHTML = "&#9654; Resume play";
    $("buildbreak-chip").hidden = false;
    updateDpad();   // the pad hides while painting
    toast("sim paused — paint away");
  } else {
    await exitBuildBreak();
    toast("sim resumed — right where you left it");
  }
  render();
}
async function exitBuildBreak() {
  // The session never died, so resume = re-sync the painted map and restart
  // the ambient timers. Hero, keys, meters, NPCs never moved.
  buildBreakUIOff();
  await syncMap();      // painted changes are the server's truth now
  refreshSight();       // new walls change what the hero can see
  if (playMode && !playOver) {
    natureTimer = setInterval(natureTick, 2000);   // v4.0: ambient nature
    wxStart();   // v4.1: the sky performs
    if (npcs.length) npcTimer = setInterval(() => npcTick(0.1), 100);  // v3.4
    padStart();   // v3.7: controller polling (no-op if already running)
  }
  updateDpad();
}
$("btn-buildbreak").onclick = toggleBuildBreak;
$("buildbreak-chip").onclick = () => { if (buildBreak) toggleBuildBreak(); };
// v3.1: fog/lighting toggle for play mode
$("btn-light").onclick = () => {
  lightingOn = !lightingOn;
  $("btn-light").textContent = "Lighting: " + (lightingOn ? "on" : "off");
  render();
};

// ---- v4.3: D-pad show/hide + clean screen -------------------------------------
// D-pad visibility rides the Controls rule (one truth with the Rules sheet);
// the clean-screen toggle is a per-device pref for recordings and showing off.
let uiClean = false;
try { uiClean = !!(JSON.parse(localStorage.getItem("crumbs_ui") || "{}").clean); } catch (e) {}
// ---- v5.29: panel opacity + hide-all (item 19) --------------------------------
// Stored in the same crumbs_ui blob, keyed per player when logged in
// ("crumbs_ui:<username>") so each player's setting is remembered on this device.
let panelOpacity = 1, panelsHidden = false;
function uiPrefsKey() { return "crumbs_ui" + (ME && ME.username ? ":" + ME.username : ""); }
function readUiPrefs() {
  let p = {};
  try { p = JSON.parse(localStorage.getItem("crumbs_ui") || "{}"); } catch (e) {}
  if (ME && ME.username) {
    try { p = Object.assign(p, JSON.parse(localStorage.getItem("crumbs_ui:" + ME.username) || "{}")); }
    catch (e) {}
  }
  return p;
}
function saveUiPrefs() {
  try {
    localStorage.setItem(uiPrefsKey(),
      JSON.stringify({ clean: uiClean, panelOpacity, panelsHidden,
        panelLayout: PanelSys.layout }));   // v5.50: sides vs bottom
  } catch (e) {}
}
function loadUiPrefs() {   // call after authGate — ME is known by then
  const p = readUiPrefs();
  if (typeof p.clean === "boolean") uiClean = p.clean;
  if (typeof p.panelOpacity === "number") panelOpacity = Math.min(1, Math.max(0.2, p.panelOpacity));
  panelsHidden = !!p.panelsHidden;
}
function applyPanelPrefs() {
  document.body.style.setProperty("--panel-op", panelOpacity);
  document.body.classList.toggle("panels-hidden", panelsHidden);
  const s = $("panel-opacity"), v = $("panel-op-val"), hb = $("panel-hide-btn");
  if (s) s.value = Math.round(panelOpacity * 100);
  if (v) v.textContent = Math.round(panelOpacity * 100) + "%";
  if (hb) {
    hb.innerHTML = panelsHidden ? "&#128064; Show panels" : "&#128683; Hide panels";
    hb.classList.toggle("on", panelsHidden);
  }
}
$("panel-ui-btn").onclick = () => {
  const p = $("panel-sheet");
  p.classList.toggle("open");
  // v5.61.0: shift zoom cluster when panel opens — keeps minus button visible
  document.body.classList.toggle("panel-open", p.classList.contains("open"));
};
// v5.57 (A-1): the popup finally has its own close — scrim taps reach it
// via closeOverlays(), and this handles the × directly.
$("panel-x").onclick = () => {
  $("panel-sheet").classList.remove("open");
  document.body.classList.remove("panel-open");
};
$("panel-opacity").oninput = e => {
  panelOpacity = e.target.value / 100;
  applyPanelPrefs(); saveUiPrefs();
};
$("panel-hide-btn").onclick = () => {
  panelsHidden = !panelsHidden;
  if (panelsHidden) closeOverlays();  // trays/sheets off, scrim off — nothing stranded behind
  $("panel-sheet").classList.remove("open");
  applyPanelPrefs(); saveUiPrefs();
  toast(panelsHidden ? "panels hidden — tap ◨ to bring them back" : "panels back");
};
function applyUiClean() {
  document.body.classList.toggle("clean", uiClean);
  $("menu-clean").textContent = uiClean ? "Show buttons" : "Hide buttons";
  $("menu-clean").classList.toggle("on", uiClean);
}
function syncMenuDpad() {
  $("menu-dpad").textContent = "D-pad: " + (RULES.touch ? "on" : "off");
  $("menu-dpad").classList.toggle("on", RULES.touch);
}
$("menu-dpad").onclick = async () => {
  await setRules({ touch: !RULES.touch });
  syncMenuDpad(); closeOverlays();
  toast(RULES.touch ? "D-pad on" : "D-pad hidden — flip it back here any time");
};
$("menu-clean").onclick = () => {
  uiClean = !uiClean;
  saveUiPrefs();   // v5.29: one blob for all UI prefs (clean + panel opacity/hide)
  applyUiClean(); closeOverlays();
  toast(uiClean ? "buttons hidden — tap \u2630 to bring them back" : "buttons back");
};

// ---- v3.5: screen recording ---------------------------------------------------
// Records the map canvas as a video for TikTok / sharing / showing off.
// Pure client-side: canvas.captureStream -> MediaRecorder. MP4 on Safari,
// WebM elsewhere. The video holds the canvas only — no UI chrome.
let recorder = null, recChunks = [], recTimer = null, recStart = 0;
const REC_MIME = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"]
  .find(m => { try { return window.MediaRecorder && MediaRecorder.isTypeSupported(m); } catch (e) { return false; } });
// v5.53: startRecording(opts) — opts.auto marks an auto-clip (30s cap, lands
// in the clips gallery, never the share sheet). Manual recordings keep the
// 60s cap and the immediate share sheet.
let recAuto = null;   // {trigger} while an auto-clip is recording, else null
function startRecording(opts) {
  opts = opts || {};
  if (recorder) { stopRecording(); return false; }
  if (!REC_MIME || typeof canvas.captureStream !== "function") {
    toast("recording isn't supported in this browser"); return false;
  }
  try {
    recChunks = [];
    // video: the map canvas. audio: game SFX/music tapped off the Sfx bus
    // (video-only when audio never unlocked — Sfx.ensure needs a gesture).
    // Game world ONLY: no mic, no camera, ever.
    const tracks = canvas.captureStream(30).getVideoTracks();
    try {
      const as = (typeof Sfx !== "undefined" && Sfx.recStream) ? Sfx.recStream() : null;
      if (as) as.getAudioTracks().forEach(t => tracks.push(t));
    } catch (e) {}
    recorder = new MediaRecorder(new MediaStream(tracks),
      { mimeType: REC_MIME, videoBitsPerSecond: 8000000 });
    recorder.ondataavailable = e => { if (e.data && e.data.size) recChunks.push(e.data); };
    recorder.onstop = finishRecording;
    recorder.start(250);
    recAuto = opts.auto ? { trigger: opts.trigger || "melody-build" } : null;
    if (recAuto) clipBump();   // hoisted function — counts only on a real start
    recStart = Date.now();
    const cap = recAuto ? CLIP_SECS : 60;
    if (!recAuto) closeOverlays();
    $("btn-record").classList.add("on");
    recTimer = setInterval(() => {
      const s = Math.floor((Date.now() - recStart) / 1000);
      $("btn-record").innerHTML = "&#9679; " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
      if (s >= cap) stopRecording();   // auto 30s / manual 60s — phone-friendly files
    }, 500);
    if (!recAuto) toast("recording — open the menu and tap Record to stop");
    return true;
  } catch (e) { toast("couldn't start recording"); recorder = null; recAuto = null; return false; }
}
$("btn-record").onclick = () => startRecording({});
function stopRecording() {
  clearInterval(recTimer); recTimer = null;
  if (recorder && recorder.state !== "inactive") recorder.stop();
  // -> onstop -> finishRecording
}
async function finishRecording() {
  const mime = REC_MIME, ext = mime.includes("mp4") ? "mp4" : "webm";
  const blob = new Blob(recChunks, { type: mime });
  const wasAuto = recAuto, trig = (wasAuto && wasAuto.trigger) || "melody-build";
  const file = new File([blob], "crumbs-world." + ext, { type: mime });
  recorder = null; recChunks = []; recAuto = null;
  $("btn-record").classList.remove("on");
  $("btn-record").innerHTML = "&#9679; Record";
  if (wasAuto) {
    // v5.53: auto-clips never ambush the share sheet — they wait in the gallery.
    clipSave(blob, trig);
    toast("\u{1F3AC} clip saved — check Clips when you get a sec");
    return;
  }
  // v5.66.3: voluntary sharing — the review overlay first, the sheet
  // only when the player asks for it.
  openClipReview(blob, file, ext);
}

// ---- v5.66.3: voluntary clip sharing --------------------------------------
// Nothing leaves the device until the player picks a destination on the
// review overlay. Auto-clips still wait in the gallery (v5.53).
let reviewBlob = null, reviewFile = null, reviewExt = "webm", reviewUrl = null;
function openClipReview(blob, file, ext) {
  reviewBlob = blob; reviewFile = file; reviewExt = ext || "webm";
  if (reviewUrl) URL.revokeObjectURL(reviewUrl);
  reviewUrl = URL.createObjectURL(blob);
  const v = $("clip-review-video");
  v.src = reviewUrl;
  $("clip-review-note").value = "";
  const mb = (blob.size / 1048576).toFixed(1);
  // 12MB server cap minus base64 inflation (~4/3): ~9MB raw is the wire max.
  const tooBig = blob.size > 9 * 1024 * 1024;
  $("clip-review-size").textContent = mb + " MB \u00B7 game video + game sound only";
  $("clip-review-send").style.display = tooBig ? "none" : "";
  const tb = $("clip-review-toobig");
  tb.style.display = tooBig ? "" : "none";
  if (tooBig) tb.textContent = "Too big to send to Lloyd (" + mb + " MB) \u2014 share it instead, or record a shorter clip.";
  $("clip-review-overlay").classList.add("show");
}
function closeClipReview() {
  $("clip-review-overlay").classList.remove("show");
  const v = $("clip-review-video");
  try { v.pause(); } catch (e) {}
  v.removeAttribute("src"); v.load();
  if (reviewUrl) { URL.revokeObjectURL(reviewUrl); reviewUrl = null; }
  reviewBlob = null; reviewFile = null;
}
function blobToB64(blob) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(",")[1] || "");
    fr.onerror = () => rej(new Error("couldn't read clip"));
    fr.readAsDataURL(blob);
  });
}
function clipToken() {
  try {
    const b = new Uint8Array(16);
    (crypto.getRandomValues ? crypto.getRandomValues(b) : b.map(() => Math.floor(Math.random() * 256)));
    return Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
  } catch (e) { return "t" + Date.now().toString(36) + Math.floor(Math.random() * 1e9).toString(36); }
}
async function sendClipToLloyd() {
  if (!reviewBlob) return;
  const btn = $("clip-review-send");
  btn.disabled = true; btn.textContent = "Sending\u2026";
  try {
    const b64 = await blobToB64(reviewBlob);
    const note = $("clip-review-note").value.trim();
    const r = await api("/api/bug-report", {
      category: "observation",
      text: note || "playtest clip",
      context: "sent from the clip review screen",
      clip_b64: b64,
      clip_ext: reviewExt,
      client_token: clipToken()
    });
    if (!r || !r.ok) throw new Error((r && r.error) || "send failed");
    closeClipReview();
    toast(r.duplicate ? "already sent \u2014 no duplicate" : "clip sent to Lloyd \u{1F4EC}");
  } catch (e) {
    toast(e.message || "send failed");
  } finally {
    btn.disabled = false; btn.textContent = "Send to Lloyd";
  }
}
async function shareReviewedClip() {
  if (!reviewFile) return;
  // iOS share sheet -> TikTok, Messages, Save to Photos, Facebook, Instagram
  try {
    if (navigator.canShare && navigator.canShare({ files: [reviewFile] })) {
      await navigator.share({ files: [reviewFile], title: "Crumbs World" });
      toast("sent to the share sheet");
      closeClipReview();
      return;
    }
  } catch (e) { /* user cancelled — fall through to download */ }
  const a = document.createElement("a");
  a.href = reviewUrl; a.download = reviewFile.name;
  document.body.appendChild(a); a.click(); a.remove();
  toast("video saved — share it anywhere");
  closeClipReview();
}
$("clip-review-send").onclick = sendClipToLloyd;
$("clip-review-share").onclick = shareReviewedClip;
$("clip-review-delete").onclick = () => { closeClipReview(); toast("clip deleted"); };

// ---- v5.53: auto clips -------------------------------------------------------
// She films herself. When Melody drops a new build ghost, the game records
// the next 30 seconds by itself — Lloyd kept forgetting the record button.
// Max 2 auto-clips per day; clips wait in the gallery, never the share sheet.
// Game world only: canvas video + game SFX. No mic, no camera, ever.
// Her voice can't be captured (speechSynthesis has no routable output), so
// her words burn in as captions — better for TikTok anyway, most watch muted.
const CLIP_CAP = 2, CLIP_SECS = 30;
function clipDay() { return new Date().toISOString().slice(0, 10); }
function clipCount() {
  try {
    const s = JSON.parse(localStorage.getItem("crumbs_clipauto") || "{}");
    return (s.day === clipDay()) ? (s.n | 0) : 0;
  } catch (e) { return 0; }
}
function clipBump() {
  try { localStorage.setItem("crumbs_clipauto", JSON.stringify({ day: clipDay(), n: clipCount() + 1 })); }
  catch (e) {}
}
// Pure gate — checked twice (at kick and at fire) since a lot can change in 1.5s.
function clipAutoAllow(recording, hidden, playing, count) {
  return !recording && !hidden && !playing && count < CLIP_CAP;
}
function clipAutoKick(trigger) {
  if (!clipAutoAllow(!!recorder, document.hidden, !!playMode, clipCount())) return;
  setTimeout(() => {
    if (!clipAutoAllow(!!recorder, document.hidden, !!playMode, clipCount())) return;
    startRecording({ auto: true, trigger: trigger || "melody-build" });
  }, 1500);   // let the ghost actually render before the camera rolls
}
// -- captions: her words, burned onto the canvas while a clip rolls ---------
let clipCaption = null;   // {text, until}
function clipSetCaption(text) {
  let t = "";
  try { t = melPlain(text); } catch (e) { t = String(text || ""); }
  t = t.replace(/\s+/g, " ").trim().slice(0, 140);
  if (!t) return;
  clipCaption = { text: t, until: performance.now() + 5000 };
}
function drawClipCaption() {
  if (!clipCaption) return;
  if (performance.now() > clipCaption.until) { clipCaption = null; return; }
  const pad = 10, fs = Math.max(13, Math.round(canvas.width / 48));
  ctx.save();
  ctx.font = "600 " + fs + "px system-ui, sans-serif";
  ctx.textBaseline = "alphabetic";
  const words = ("Melody: " + clipCaption.text).split(" "), lines = [];
  const maxW = canvas.width - pad * 2;
  let line = "";
  for (const w of words) {
    const t = line ? line + " " + w : w;
    if (line && ctx.measureText(t).width > maxW) { lines.push(line); line = w; }
    else line = t;
  }
  if (line) lines.push(line);
  const lh = Math.round(fs * 1.35), bh = lines.length * lh + pad;
  ctx.fillStyle = "rgba(0,0,0,0.62)";
  ctx.fillRect(0, canvas.height - bh, canvas.width, bh);
  ctx.fillStyle = "#fff";
  lines.forEach((ln, i) => ctx.fillText(ln, pad, canvas.height - bh + pad * 0.6 + (i + 1) * lh - 4));
  ctx.restore();
}
// -- gallery: IndexedDB, reviewed on his schedule -----------------------------
function clipDB() {
  return new Promise((res, rej) => {
    try {
      const q = indexedDB.open("crumbs-clips", 1);
      q.onupgradeneeded = () => q.result.createObjectStore("clips", { keyPath: "id", autoIncrement: true });
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    } catch (e) { rej(e); }
  });
}
function clipUnseen() {
  try { return parseInt(localStorage.getItem("crumbs_clips_unseen") || "0", 10) || 0; }
  catch (e) { return 0; }
}
function clipBadge(delta) {
  let n = clipUnseen() + (delta || 0);
  try { localStorage.setItem("crumbs_clips_unseen", String(n)); } catch (e) {}
  const b = $("btn-clips");
  if (b) b.innerHTML = "&#127916; Clips" + (n > 0 ? " (" + n + ")" : "");
}
async function clipSave(blob, trigger) {
  try {
    const db = await clipDB();
    await new Promise((res, rej) => {
      const tx = db.transaction("clips", "readwrite");
      tx.objectStore("clips").add({ ts: Date.now(), trigger: trigger || "melody-build", mime: blob.type, blob });
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
    db.close();
  } catch (e) {
    clipDownload(blob, "crumbs-clip");   // gallery unavailable — don't lose the clip
  }
  clipBadge(1);
}
function clipDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = (name || "crumbs-world") + "." + (blob.type.includes("mp4") ? "mp4" : "webm");
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function clipAll() {
  const db = await clipDB();
  const rows = await new Promise((res, rej) => {
    const tx = db.transaction("clips", "readonly");
    const q = tx.objectStore("clips").getAll();
    q.onsuccess = () => res(q.result || []); q.onerror = () => rej(q.error);
  });
  db.close();
  rows.sort((a, b) => b.ts - a.ts);
  return rows;
}
async function clipRenderList() {
  const list = $("clips-list");
  list.innerHTML = "<div class='tray-hint' style='margin:6px 10px;'>loading…</div>";
  let rows = [];
  try { rows = await clipAll(); } catch (e) {}
  if (!rows.length) {
    list.innerHTML = "<div class='tray-hint' style='margin:6px 10px;'>no clips yet — ask Melody to build something and she'll film it 🎬</div>";
    return;
  }
  list.innerHTML = "";
  rows.forEach(r => {
    const d = document.createElement("div");
    d.className = "clip-row";
    const when = new Date(r.ts).toLocaleString();
    const meta = document.createElement("div");
    meta.className = "clip-meta";
    meta.textContent = when + " · " + (r.trigger === "melody-build" ? "Melody built something" : r.trigger);
    d.appendChild(meta);
    const mk = (label, fn, ghost) => {
      const b = document.createElement("button");
      b.textContent = label; if (ghost) b.className = "ghost";
      b.onclick = () => fn(r); return b;
    };
    d.appendChild(mk("▶ Preview", clipPreview));
    d.appendChild(mk("Share", clipShare));
    d.appendChild(mk("Delete", clipDel, true));
    list.appendChild(d);
  });
}
async function clipPreview(r) {
  const v = $("clips-preview");
  v.src = URL.createObjectURL(r.blob);
  v.hidden = false; v.play().catch(() => {});
}
async function clipShare(r) {
  const ext = (r.mime || "").includes("mp4") ? "mp4" : "webm";
  const file = new File([r.blob], "crumbs-world-clip." + ext, { type: r.mime });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: "Crumbs World" });
      return;
    }
  } catch (e) { /* user cancelled — fall through to download */ }
  clipDownload(r.blob, "crumbs-world-clip");
}
async function clipDel(r) {
  try {
    const db = await clipDB();
    await new Promise((res, rej) => {
      const tx = db.transaction("clips", "readwrite");
      tx.objectStore("clips").delete(r.id);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
    db.close();
  } catch (e) {}
  clipRenderList();
}
$("btn-clips").onclick = async () => {
  closeOverlays();
  try { localStorage.setItem("crumbs_clips_unseen", "0"); } catch (e) {}
  clipBadge(0);
  const v = $("clips-preview");
  v.hidden = true; v.removeAttribute("src");
  await clipRenderList();
  toggleOverlay("sheet-clips");
};
$("btn-clips-close").onclick = () => toggleOverlay("sheet-clips");
clipBadge(0);   // restore the unseen count on boot

// ---- v5.51: birth certificates ----------------------------------------------
// A shareable creation time-lapse, replayed from the append-only edit log
// (/api/birth/log). The events rebuild each sampled frame on an offscreen
// canvas — tiles then objects, oldest edit first — and canvas.captureStream
// + MediaRecorder (the v3.5 pattern) turns it into a shareable video.
// Pure client-side; the live map is never touched.
let birthRec = null;
$("menu-birth").onclick = async () => {
  closeOverlays();
  let r = null;
  try { r = await api("/api/birth/log"); } catch (e) {}
  const evts = (r && r.ok && Array.isArray(r.events)) ? r.events : [];
  if (evts.length < 2) {
    toast("not enough build history yet — paint something, then come back");
    return;
  }
  const keys = evts.filter(e => e.key).length;
  $("birth-info").textContent = evts.length + " recorded edits" +
    (keys ? " (" + keys + " full-map moment" + (keys > 1 ? "s" : "") + ")" : "") +
    " — the time-lapse replays them in the order they were built.";
  $("birth-progress").textContent = "";
  $("btn-birth-record").disabled = false;
  toggleOverlay("sheet-birth");
};
$("btn-birth-close").onclick = () => toggleOverlay("sheet-birth");
function birthDrawCell(b, id, px, py, tp, imgCache) {
  // v5.51: one replay cell — the tile art if it's loaded, else its flat
  // color, else black. Same fallback order as renderBase.
  let im = imgCache.get(id);
  if (im === undefined) {
    try { im = tileFrameImage(id) || null; } catch (e) { im = null; }
    imgCache.set(id, im);
  }
  if (im) { b.drawImage(im, px, py, tp, tp); return; }
  b.fillStyle = colorOf[id] || "#000";
  b.fillRect(px, py, tp, tp);
}
$("btn-birth-record").onclick = async () => {
  if (birthRec) return;
  if (!REC_MIME || typeof HTMLCanvasElement === "undefined") {
    toast("recording isn't supported in this browser"); return;
  }
  let r = null;
  try { r = await api("/api/birth/log"); } catch (e) {}
  const evts = (r && r.ok && Array.isArray(r.events)) ? r.events : [];
  if (evts.length < 2) { toast("build history went missing — try again"); return; }
  const bw = r.w | 0, bh = r.h | 0;
  if (!bw || !bh) { toast("map has no size yet"); return; }
  // v5.51: phone-friendly frame — longest edge ~960px, whole tiles only.
  const tp = Math.max(2, Math.floor(960 / Math.max(bw, bh)));
  const bc = document.createElement("canvas");
  bc.width = bw * tp; bc.height = bh * tp;
  const b = bc.getContext("2d");
  b.imageSmoothingEnabled = false;
  const imgCache = new Map();
  // replay grids — blank until the first keyframe or cell event fills them
  let gTiles = null, gObjs = null;
  const blank = () => Array.from({ length: bh }, () => new Array(bw).fill(0));
  function applyEvent(e) {
    if (e.key && e.g) {
      // keyframe — wholesale state. Normalized onto the live map size so a
      // mid-log resize can't skew the replay grid.
      const srcT = e.g.tiles || [], srcO = e.g.objects || [];
      gTiles = blank(); gObjs = blank();
      const rows = Math.min(bh, srcT.length);
      for (let y = 0; y < rows; y++) {
        const sr = srcT[y] || [], dr = gTiles[y], n = Math.min(bw, sr.length);
        for (let x = 0; x < n; x++) dr[x] = sr[x];
      }
      const rowsO = Math.min(bh, srcO.length);
      for (let y = 0; y < rowsO; y++) {
        const sr = srcO[y] || [], dr = gObjs[y], n = Math.min(bw, sr.length);
        for (let x = 0; x < n; x++) dr[x] = sr[x];
      }
      return;
    }
    if (!gTiles) { gTiles = blank(); gObjs = blank(); }
    const cells = e.c || [];
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i], li = c[0], x = c[1], y = c[2], v = c[3];
      if (x < 0 || y < 0 || x >= bw || y >= bh) continue;
      if (li === 0) gTiles[y][x] = v; else gObjs[y][x] = v;
    }
  }
  function drawFrame() {
    b.fillStyle = "#000"; b.fillRect(0, 0, bc.width, bc.height);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++)
      birthDrawCell(b, gTiles[y][x], x * tp, y * tp, tp, imgCache);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const oid = objTid(gObjs[y][x]);
      if (oid != null) birthDrawCell(b, oid, x * tp, y * tp, tp, imgCache);
    }
  }
  // v5.51: sample the story down to a ~20s clip — events spread evenly so
  // a long build and a quick sketch both watch well.
  const FPS = 12, FRAMES = 240, HOLD = 12;
  let recChunks = [];
  try {
    birthRec = new MediaRecorder(bc.captureStream(FPS),
      { mimeType: REC_MIME, videoBitsPerSecond: 6000000 });
  } catch (e) { toast("couldn't start recording"); birthRec = null; return; }
  birthRec.ondataavailable = e => { if (e.data && e.data.size) recChunks.push(e.data); };
  birthRec.onstop = async () => {
    const mime = REC_MIME, ext = mime.includes("mp4") ? "mp4" : "webm";
    const blob = new Blob(recChunks, { type: mime });
    const file = new File([blob], "birth-certificate." + ext, { type: mime });
    birthRec = null; recChunks = [];
    $("btn-birth-record").disabled = false;
    $("birth-progress").textContent = "";
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: "Birth certificate" });
        toast("sent to the share sheet");
        return;
      }
    } catch (e) { /* user cancelled — fall through to download */ }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast("time-lapse saved — share it anywhere");
  };
  $("btn-birth-record").disabled = true;
  birthRec.start(250);
  const t0 = Date.now();
  let applied = 0, frame = 0;
  const total = FRAMES + HOLD;
  const timer = setInterval(() => {
    // draw the next sampled frame (or hold the finished map at the end)
    if (frame < FRAMES) {
      const target = Math.round(frame * (evts.length - 1) / (FRAMES - 1));
      while (applied <= target) { applyEvent(evts[applied]); applied++; }
      drawFrame();
      frame++;
    } else if (frame < total) {
      drawFrame();   // hold the finished dungeon for the last second
      frame++;
    } else {
      clearInterval(timer);
      try { if (birthRec && birthRec.state !== "inactive") birthRec.stop(); }
      catch (e) { birthRec = null; }
      return;
    }
    const s = Math.floor((Date.now() - t0) / 1000);
    $("birth-progress").textContent = "recording " + s + "s of ~" +
      Math.ceil(total / FPS) + "s — keep this page open…";
  }, 1000 / FPS);
};

// ---- v3.7: rules, touch controls, controller --------------------------------
// Rules live per build (server sidecar) + per user (localStorage defaults).
// Movement: tap-to-walk, on-screen D-pad (draggable), or a real controller
// (Bluetooth/wired via the Gamepad API — iOS Safari 10.3+).
let RULES = { walk_ms: 140, swim_mult: 3, ghost: false, touch: true, hero_tiles: [] };
async function refreshRules() {
  try {
    const r = await api("/api/rules");
    if (r.ok && r.rules) RULES = r.rules;
  } catch (e) { /* offline — keep last known */ }
  syncRulesSheet();
  renderHeroes();   // v5.29: the party list rides with the rules sheet
  updateDpad();
  resolveHero();   // v4.8: the saved PC pick applies
}
// v5.29: the Heroes list — every flagged hero instance. Tap one to open
// his card (unset him there). The first row is the one who walks as you.
function renderHeroes() {
  const box = $("heroes-list");
  if (!box) return;
  const fh = flagHeroes();
  if (!fh.length) {
    box.innerHTML = '<div><small style="color:#777">no heroes yet — open an object\'s card and tap ⭐ Hero</small></div>';
    return;
  }
  box.innerHTML = "";
  fh.forEach((h, i) => {
    const row = document.createElement("div");
    row.className = "hero-row";
    const nm = instanceName(h.x, h.y);
    row.innerHTML = '<span class="hero-star">' + (i === 0 ? "⭐ PC" : "⭐") + '</span> ' +
      esc(nm || tileLabel(h.tid)) + ' <small>(' + h.x + ", " + h.y + ')</small>';
    row.title = "tap to open his card";
    row.onclick = () => {
      inspectPos = { x: h.x, y: h.y };
      selectedInstance = { x: h.x, y: h.y };
      textEdit = null; $("inspect-textedit").hidden = true;
      $("inspect-xy").textContent = "(" + h.x + ", " + h.y + ")";
      renderSelCard(); renderInspect(); render();
      npcSelectedId = null;   // v5.47: the inspector lives in the one bottom sheet
      openSheet("inspect");
    };
    box.appendChild(row);
  });
}
// v5.23: hero selection is explicit only.
function resolveHero() {
  // v5.23.3: hero selection is explicit only; never infer from tile names.
  // v5.29: the designation is a list — legacy single hero_tile migrates in.
  // It is loaded on map load and play enter, and NEVER nulled by paint mode:
  // the hero persists across modes, and play never overrides the player's pick.
  const hl = Array.isArray(RULES.hero_tiles) ? RULES.hero_tiles
    : (RULES.hero_tile != null ? [RULES.hero_tile] : []);
  heroTileIds = hl.filter(t => Number.isInteger(t));
}
function syncRulesSheet() {
  document.querySelectorAll("#rules-walk button").forEach(b =>
    b.classList.toggle("on", +b.dataset.v === RULES.walk_ms));
  document.querySelectorAll("#rules-swim button").forEach(b =>
    b.classList.toggle("on", +b.dataset.v === RULES.swim_mult));
  $("rules-ghost").textContent = "Ghost: " + (RULES.ghost ? "on" : "off");
  $("rules-ghost").classList.toggle("on", RULES.ghost);
  $("rules-touch").textContent = "Controls: " + (RULES.touch ? "on" : "off");
  $("rules-touch").classList.toggle("on", RULES.touch);
}
async function setRules(patch) {
  try {
    const r = await api("/api/rules", patch);
    if (r.ok && r.rules) RULES = r.rules;
  } catch (e) { toast("couldn't reach server"); }
  syncRulesSheet();
  updateDpad();
  resolveHero();   // v4.8: keep the PC pick in sync
}
$("menu-rules").onclick = () => { refreshRules(); loadGameRules(); toggleOverlay("sheet-rules"); };
document.querySelectorAll("#rules-walk button").forEach(b =>
  b.onclick = () => setRules({ walk_ms: +b.dataset.v }));
document.querySelectorAll("#rules-swim button").forEach(b =>
  b.onclick = () => setRules({ swim_mult: +b.dataset.v }));
$("rules-ghost").onclick = () => setRules({ ghost: !RULES.ghost });
$("rules-touch").onclick = () => setRules({ touch: !RULES.touch });
$("rules-defaults").onclick = () => {
  try { localStorage.setItem("crumbs_rules", JSON.stringify(RULES)); } catch (e) {}
  toast("saved as your defaults for new maps");
};
function myDefaults() {
  try { return JSON.parse(localStorage.getItem("crumbs_rules")) || null; }
  catch (e) { return null; }
}

// ---- v3.9: game rules — goals, hazards, keys & doors, messages --------------
// The deeper "rules" drawer: what makes a build a *game*. Builders tap the map
// to bind rules; play mode evaluates them server-side on every hero step.
// ---- v4.0: nature of the world ----------------------------------------------
// Traits stamped on tiles; meters the hero lives inside. Plain words only.
let traitTool = false, traitBrush = "hot", traitGrid = [], traitLegend = {};
let meters = { health: 10, warmth: 10, belly: 10 }, woodCount = 0;
let meterProfile = { health: true, warmth: false, belly: false };
let natureTimer = null;
let wxFrame = 0, wxTimer = null;   // v4.1: weather animation in play mode
// v4.1: the sky performs — rain streaks, snowfall, fog wash, lightning.
// Positions are a pure function of (i, wxFrame) so no state to clean up.
function wxRand(i, s) {
  let h = ((i * 2654435761 + s * 40503) >>> 0);
  h ^= h >> 15; h = (h * 0x9e3779b1) >>> 0;
  return (h % 1000) / 1000;
}
function drawWeather() {
  const wpx = canvas.width, hpx = canvas.height;
  if (worldWeather === "fog") {
    ctx.fillStyle = "rgba(150,160,175,0.30)";
    ctx.fillRect(0, 0, wpx, hpx);
    return;
  }
  if (worldWeather === "storm" && wxFrame % 45 < 2) {
    ctx.fillStyle = "rgba(240,245,255,0.45)";   // lightning
    ctx.fillRect(0, 0, wpx, hpx);
  }
  if (worldWeather === "rain" || worldWeather === "storm") {
    ctx.strokeStyle = "rgba(150,190,230,0.55)"; ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < 60; i++) {
      const x = (wxRand(i, 1) * wpx + wxFrame * 9) % wpx;
      const y = (wxRand(i, 7) * hpx + wxFrame * 22) % hpx;
      ctx.moveTo(x, y); ctx.lineTo(x - 4, y + 12);
    }
    ctx.stroke();
  }
  if (worldWeather === "snow") {
    ctx.fillStyle = "rgba(245,248,255,0.85)";
    for (let i = 0; i < 60; i++) {
      const x = (wxRand(i, 3) * wpx + wxFrame * 2 + Math.sin(wxFrame * 0.12 + i) * 10 + wpx * 2) % wpx;
      const y = (wxRand(i, 11) * hpx + wxFrame * 6) % hpx;
      ctx.beginPath(); ctx.arc(x, y, 2.2, 0, Math.PI * 2); ctx.fill();
    }
  }
}
function wxStart() {
  wxStop();
  if (worldWeather === "clear") return;
  wxTimer = setInterval(() => { wxFrame++; if (!touchDrag) queueRender(); }, 150);   // v5.3: batched; v5.36.1: no redraws mid-drag
}
function wxStop() { if (wxTimer) { clearInterval(wxTimer); wxTimer = null; } }

async function loadTraits() {
  try {
    const r = await api("/api/traits");
    if (r.ok) { traitGrid = r.traits || []; traitLegend = r.legend || {}; buildTraitList(); }
  } catch (e) {}
  render();
}
function buildTraitList() {
  const el = $("trait-list"); if (!el) return; el.innerHTML = "";
  const row = document.createElement("div");
  row.className = "opt-row"; row.style.flexWrap = "wrap";
  for (const id of Object.keys(traitLegend)) {
    const t = traitLegend[id];
    const b = document.createElement("button");
    b.textContent = t.emoji + " " + id; b.title = t.words;
    if (id === traitBrush) b.classList.add("on");
    b.onclick = () => { traitBrush = id; buildTraitList(); };
    row.appendChild(b);
  }
  el.appendChild(row);
  $("trait-clear").classList.toggle("on", traitBrush === null);
}
async function traitTap(cell) {
  const r = await api("/api/traits", { x: cell.x, y: cell.y, trait: traitBrush });
  if (!r.ok) { toast(r.error || "couldn't stamp that"); return; }
  if (!traitGrid[cell.y]) traitGrid[cell.y] = [];
  traitGrid[cell.y][cell.x] = traitBrush;
  render();
}

// ---- v4.3: the inspector -----------------------------------------------------
// One tap, everything on the tile: ground, object (+ its patrol), collision,
// trait, and every game rule that touches it — each with its own small lever.
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function tileLabel(id) {
  if (id == null) return "—";
  const c = customById[id];
  if (c) return c.name ? c.name : "custom #" + id;
  return "tile #" + id;
}
const COLL_WORDS = { 1: "solid ⛔", 2: "locked 🔶" };
const TRAIT_WORDS = { hot: "🔥 hot", cold: "❄️ cold", sharp: "🗡️ sharp", wood: "🪵 wood", food: "🍖 food" };
function ruleWords(r) {
  if (r.kind === "goal") return "🏁 goal — you win here";
  if (r.kind === "message") {
    // v4.6: words can ride a cell or a character
    if (r.tile != null) return "💬 " + tileLabel(r.tile) + " says: “" + (r.text || "") + "”";
    return "💬 message — “" + (r.text || "") + "”";
  }
  if (r.kind === "hazard") return "☠️ hazard — " + tileLabel(r.tile) + (r.text ? " · " + r.text : "");
  if (r.kind === "keydoor") return "🗝️ " + tileLabel(r.key) + " opens " + tileLabel(r.door);
  return r.kind;
}
// Which rules touch a cell? Goals/messages live on it; hazards ride the tile
// kind under it; key/door rules ride either tile under it.
function rulesOnCell(x, y) {
  const tv = tiles[y][x], ov = objTid(objects[y][x]);
  return gameRules.filter(r => {
    if (r.kind === "goal") return r.x === x && r.y === y;
    if (r.kind === "message") {
      // v4.6: cell-bound messages live on the cell; character-bound ones
      // ride whatever tile they're tied to, ground or object
      if (r.tile != null) return r.tile === tv || r.tile === ov;
      return r.x === x && r.y === y;
    }
    if (r.kind === "hazard") return r.tile === tv;
    if (r.kind === "keydoor") return r.key === tv || r.key === ov || r.door === tv || r.door === ov;
    return false;
  });
}
function inspectTap(cell) {
  inspectPos = cell;
  textEdit = null; $("inspect-textedit").hidden = true;   // a fresh tile, a fresh editor
  $("inspect-xy").textContent = "(" + cell.x + ", " + cell.y + ")";
  // v5.1: tapping a placed character also parks him on the tray card
  if (objects[cell.y] && objects[cell.y][cell.x] != null) {
    selectedInstance = { x: cell.x, y: cell.y };
    Sfx.mumble();   // v5.8: he says hello (simlish-style)
  }
  renderSelCard();
  renderInspect();
  // v5.47: the inspector lives in the one bottom sheet now — a new tile
  // selection supersedes the patrol card.
  npcSelectedId = null;
  openSheet("inspect");
}
// v4.8: the working selection walks to a new cell
async function moveTap(cell) {
  const m = moveArmed; moveArmed = null;
  if (!m) return;
  if (cell.x === m.x && cell.y === m.y) { render(); return; }   // set back down
  if (objects[cell.y][cell.x] != null) { toast("something's already there"); render(); return; }
  // v5.0: one call, one undo step — his patrol route moves with him too.
  const r = await api("/api/move", { fx: m.x, fy: m.y, tx: cell.x, ty: cell.y });
  if (!r.ok) { toast("couldn't move him"); await refresh(); render(); return; }
  await refresh();
  await loadPatrols();
  inspectPos = { x: cell.x, y: cell.y };   // the selection follows him
  selectedInstance = { x: cell.x, y: cell.y };   // v5.1: the tray card too
  renderSelCard();
  renderInspect(); render();
  toast("moved");
}
function inspRow(k, v, btns) {
  return '<div class="insp-row"><div class="k">' + k + '</div><div class="v">' + v + '</div>' +
         (btns || "") + "</div>";
}
function renderInspect() {
  if (!inspectPos) return;
  const x = inspectPos.x, y = inspectPos.y;
  const tv = tiles[y][x], ocell = objects[y][x], ov = objTid(ocell), oa = objA(ocell), cv = coll[y][x];
  const tr = (traitGrid[y] && traitGrid[y][x]) || null;
  let h = "";
  h += inspRow("tile", esc(tileLabel(tv)), "");
  if (ov != null) {
    // v5.0: the patrol belongs to THIS placed character (anchor match);
    // anchorless patrols from before v5.0 still match by tile.
    const p = patrols.find(p => (p.x != null && p.x === x && p.y === y) ||
                                (p.x == null && p.tile_id === ov));
    const said = gameRules.find(r => r.kind === "message" && r.tile === ov);
    const isHero = oa.hero || heroTileIds.includes(ov);
    const iname = instanceName(x, y);   // v5.1: HIS name, not the tile's
    let v = "🚶 " + esc(iname || tileLabel(ov));
    if (iname) v += '<br><small>' + esc(tileLabel(ov)) + '</small>';
    if (oa.hero) v += '<br><small>⭐ hero — one of the party</small>';
    else if (isHero) v += '<br><small>⭐ your hero — the PC</small>';
    if (oa.role === "enemy") v += '<br><small>⚔️ insert — acts as an enemy</small>';
    else if (oa.role === "mentor") v += '<br><small>🛡 insert — acts as a mentor</small>';
    const kindBits = [];
    if (oa.flavor) kindBits.push(oa.flavor === "world" ? "🌿 world" : "🏛 decor");
    if (!oa.interactive) kindBits.push("🚫 not interactive");
    if (+oa.size !== 1) kindBits.push("📏 " + (+oa.size).toFixed(2) + "×");
    if (kindBits.length) v += '<br><small>' + kindBits.join(" · ") + '</small>';
    if (p) v += '<br><small>patrol — ' + p.points.length + ' stops</small>';
    if (said) v += '<br><small>💬 “' + esc(said.text) + '”</small>';
    let btns = '<button data-act="delobj" class="danger">Remove</button>';
    btns += '<button data-act="move">' + (moveArmed ? "Cancel move" : "Move") + "</button>";
    btns += '<button data-act="sethero">' + (oa.hero ? "Unset hero" : "⭐ Hero") + "</button>";
    if (p) btns += '<button data-act="reroute" data-pid="' + p.id + '">Re-route</button>' +
                   '<button data-act="delpatrol" data-pid="' + p.id + '" class="danger">End patrol</button>';
    else btns += '<button data-act="givepatrol">Give patrol</button>';
    btns += said ? '<button data-act="edittext" data-rid="' + said.id + '">Edit text</button>' +
                   '<button data-act="cleartext" data-rid="' + said.id + '" class="danger">Clear text</button>'
                 : '<button data-act="settext">Set text</button>';
    h += inspRow("object", v, btns);
    if (p) {
      // v5.40: per-stop pauses — tap ⏸ to cycle the timer, 🧍/😴 picks the
      // pose. While he rests at a stop you can walk up and say hi.
      const pz = p.pauses || [];
      let sh = '<small>stop pauses — he rests here, walk up and talk</small>';
      p.points.forEach((pt, i) => {
        const e = pz[i] || { secs: 0, mode: "stand" };
        // v5.43: the third control picks which animation state this stop
        // triggers (auto = sleep->Sleep, stand->Idle).
        let stOpts = '<option value="">auto</option>';
        ANIM_STATES.forEach(s => {
          stOpts += '<option value="' + s + '"' +
            ((e.state || "") === s ? " selected" : "") + '>' + s + '</option>';
        });
        sh += '<div class="stoprow"><span class="sn">#' + (i + 1) + '</span>' +
          '<button data-act="stoppause" data-pid="' + p.id + '" data-i="' + i + '">' +
          (e.secs > 0 ? "⏸ " + fmtPauseSecs(e.secs) : "⏸ off") + '</button>' +
          '<button data-act="stopmode" data-pid="' + p.id + '" data-i="' + i + '"' +
          (e.mode === "sleep" ? ' class="on"' : "") +
          (e.secs > 0 ? "" : " disabled") + '>' +
          (e.mode === "sleep" ? "😴 sleep" : "🧍 stand") + '</button>' +
          '<select data-act="stopstate" data-pid="' + p.id + '" data-i="' + i + '"' +
          (e.secs > 0 ? "" : " disabled") + ' title="animation state at this stop">' +
          stOpts + '</select></div>';
      });
      h += inspRow("pauses", sh, "");
    }
    // v5.29: entity controls — size, kind (world/decor + interactive),
    // and the insert role. One tap each, all saved with the map.
    h += '<div class="insp-row"><div class="k">size</div><div class="v">' +
         '<input type="range" min="0.25" max="2" step="0.05" value="' + (+oa.size) + '" data-size style="width:130px"> ' +
         '<span data-sizeval>' + (+oa.size).toFixed(2) + '×</span><br>' +
         '<small>a mouse and a person don\'t render the same size</small></div></div>';
    h += '<div class="insp-row"><div class="k">kind</div><div class="v"><div class="seg">' +
         '<button data-act="flavor" data-v="world" class="' + (oa.flavor === "world" ? "on" : "") + '">🌿 world</button>' +
         '<button data-act="flavor" data-v="decor" class="' + (oa.flavor === "decor" ? "on" : "") + '">🏛 decor</button>' +
         '<button data-act="flavor" data-v="" class="' + (!oa.flavor ? "on" : "") + '">✕</button>' +
         '</div> <button data-act="interactive" class="' + (oa.interactive ? "on" : "") + '">' +
         (oa.interactive ? "👆 interactive" : "🚫 quiet") + '</button><br>' +
         '<small>world = natural · decor = made · quiet things are scenery</small></div></div>';
    h += '<div class="insp-row"><div class="k">insert</div><div class="v"><div class="seg">' +
         '<button data-act="role" data-v="none" class="' + (oa.role === "none" ? "on" : "") + '">✕ none</button>' +
         '<button data-act="role" data-v="enemy" class="' + (oa.role === "enemy" ? "on" : "") + '">⚔️ enemy</button>' +
         '<button data-act="role" data-v="mentor" class="' + (oa.role === "mentor" ? "on" : "") + '">🛡 mentor</button>' +
         '</div><br><small>an object acting as enemy/mentor — because you can</small></div></div>';
  } else {
    h += inspRow("object", '<span style="color:#777">nothing here</span>', "");
  }
  h += inspRow("collision",
    cv ? esc(COLL_WORDS[cv] || "solid") : '<span style="color:#777">open</span>',
    cv ? '<button data-act="clearcoll" class="danger">Clear</button>' : "");
  let th = '<div class="insp-traits">';
  Object.keys(TRAIT_WORDS).forEach(t => {
    th += '<button data-act="trait" data-t="' + t + '"' + (tr === t ? ' class="on"' : "") +
          '>' + TRAIT_WORDS[t] + '</button>';
  });
  th += '<button data-act="trait" data-t=""' + (!tr ? ' class="on"' : "") + '>✕ none</button></div>';
  h += inspRow("trait", (tr ? TRAIT_WORDS[tr] : '<span style="color:#777">none</span>') + th, "");
  const rs = rulesOnCell(x, y);
  if (rs.length) {
    rs.forEach(r => {
      h += inspRow("rule", esc(ruleWords(r)),
        '<button data-act="delrule" data-rid="' + r.id + '" class="danger">Delete</button>');
    });
  } else {
    h += inspRow("rules", '<span style="color:#777">no rules touch this tile</span>', "");
  }
  const box = $("inspect-body");
  box.innerHTML = h;
  box.querySelectorAll("button[data-act]").forEach(b => {
    b.onclick = () => inspectAction(b.dataset.act, b.dataset);
  });
  // v5.43: per-stop animation-state selects ride the same action dispatcher
  box.querySelectorAll("select[data-act]").forEach(s => {
    s.onchange = () => inspectAction(s.dataset.act,
      Object.assign({}, s.dataset, { v: s.value }));
  });
  // v5.29: the size slider previews live, commits on release
  const sizeInp = box.querySelector("input[data-size]");
  if (sizeInp) {
    const val = box.querySelector("[data-sizeval]");
    sizeInp.oninput = () => { if (val) val.textContent = (+sizeInp.value).toFixed(2) + "×"; };
    sizeInp.onchange = () => inspectAction("size", { v: +sizeInp.value });
  }
  refreshTraitsMorph();   // v5.35: Phase 2 — the tools tray morphs
}
async function inspectAction(act, d) {
  const x = inspectPos.x, y = inspectPos.y, ocell = objects[y][x], ov = objTid(ocell);
  // v5.29: one shared commit for every per-instance attribute change —
  // merge-patch the cell, re-pull, re-render everything that shows him.
  const commitAttrs = async (attrs, what) => {
    const r = await api("/api/object-attrs", { x, y, attrs });
    if (!r.ok) { toast(r.error || "couldn't change that"); return false; }
    await refresh();
    renderInspect(); renderSelCard(); render();
    if (what) toast(what);
    return true;
  };
  if (act === "delobj") {
    // v5.0: lifting him ends his patrol too — one undo step.
    const r = await api("/api/remove-object", { x, y });
    if (!r.ok) { toast("couldn't remove that"); return; }
    await refresh(); await loadPatrols();
  } else if (act === "clearcoll") {
    const r = await api("/api/paint", { layer: "collision", x, y, tile_id: 0 });
    if (!r.ok) { toast("couldn't clear that"); return; }
    await refresh();
  } else if (act === "trait") {
    const r = await api("/api/traits", { x, y, trait: d.t || null });
    if (!r.ok) { toast(r.error || "couldn't set that"); return; }
    await loadTraits();
  } else if (act === "delrule") {
    const r = await api("/api/game-rules", { action: "delete", id: +d.rid });
    if (!r.ok) { toast("couldn't delete that rule"); return; }
    await loadGameRules();
  } else if (act === "delpatrol") {
    await removePatrol(+d.pid);   // reloads patrols + toasts
  } else if (act === "move") {
    // v4.8: arm the working selection — the next tap is his new home
    // v5.4: arming also closes the sheet+scrim — otherwise the destination
    // tap lands on the scrim (which just closes the sheet) and he looks locked.
    if (moveArmed) { moveArmed = null; toast("move cancelled"); }
    else { moveArmed = { x, y, tile: ov }; toast("tap where he goes"); closeOverlays(); }
    renderInspect(); render();
    return;
  } else if (act === "sethero") {
    // v5.29: hero is a per-instance flag now — a spider can be the hero,
    // and the party can hold many. First flag in scan order walks as the PC.
    const now = !objA(objects[y][x]).hero;
    await commitAttrs({ hero: now }, now ? "⭐ they're in the party now" : "no longer a hero");
  } else if (act === "size") {
    await commitAttrs({ size: +d.v });
  } else if (act === "flavor") {
    await commitAttrs({ flavor: d.v || null },
      d.v === "world" ? "🌿 marked as world (natural)" : d.v === "decor" ? "🏛 marked as decor (made)" : "kind cleared");
  } else if (act === "interactive") {
    const now = !objA(objects[y][x]).interactive;
    await commitAttrs({ interactive: now }, now ? "👆 interactive again" : "🚫 quiet — scenery now");
  } else if (act === "role") {
    // v5.29: the insert — an explicit flag, not a hack. Enemy bumps hurt,
    // mentors talk; both wear their badge on the map.
    await commitAttrs({ role: d.v || "none" },
      d.v === "enemy" ? "⚔️ they'll fight for real now" : d.v === "mentor" ? "🛡 they'll mentor now" : "insert cleared");
  } else if (act === "settext" || act === "edittext") {
    // v4.6: words for the character — the little editor opens under the rows
    const rid = +(d.rid || 0);
    const old = rid ? gameRules.find(r => r.id === rid) : null;
    textEdit = { tile: ov, rid: rid || null };
    $("inspect-textinput").value = old ? (old.text || "") : "";
    $("inspect-textedit").hidden = false;
    setTimeout(() => $("inspect-textinput").focus(), 60);
    return;   // the editor stays open; no re-render
  } else if (act === "cleartext") {
    const r = await api("/api/game-rules", { action: "delete", id: +d.rid });
    if (!r.ok) { toast("couldn't clear that"); return; }
    await loadGameRules();
  } else if (act === "givepatrol") {
    // v5.0: the patrol is ASSIGNED to him — he stays on the map, the route
    // is anchored to the cell he stands on. No more lifting.
    restBrushTools();   // v5.45
    patrolTool = true; $("btn-patrol").classList.add("on");
    patrolAnchor = { x, y }; rerouteId = null;
    draftPoints = [[x, y]]; $("btn-patrol-done").hidden = true;
    stashBrush(); selTile = ov; buildPalette();
    closeOverlays(); render();
    toast("tap where he should walk, then Done ✓");
    return;
  } else if (act === "stoppause" || act === "stopmode") {
    // v5.40: per-stop pause timers — ⏸ cycles off→3s→10s→30s→1m→2m→5m,
    // 🧍/😴 flips the pose. One call saves the whole stop list.
    // v5.43: the list preserves each stop's animation state (see stopstate).
    const p = patrols.find(p => p.id === +d.pid);
    if (!p) { toast("that patrol is gone"); return; }
    const i = +d.i;
    if (!(i >= 0 && i < p.points.length)) return;
    const pz = pauseListFor(p);
    if (act === "stoppause") {
      const CYCLE = [0, 3, 10, 30, 60, 120, 300];
      pz[i].secs = CYCLE[(CYCLE.indexOf(pz[i].secs) + 1) % CYCLE.length];
    } else {
      pz[i].mode = pz[i].mode === "sleep" ? "stand" : "sleep";
    }
    const r = await api("/api/patrols/pauses", { id: p.id, pauses: pz });
    if (!r.ok) { toast("pause didn't save"); return; }
    await loadPatrols(); renderInspect(); render();
    return;
  } else if (act === "stopstate") {
    // v5.43: per-stop animation state — at stop 3 he can enter the Sleep
    // state (or any state); "auto" follows the pause mode (sleep->Sleep,
    // stand->Idle).
    const p = patrols.find(p => p.id === +d.pid);
    if (!p) { toast("that patrol is gone"); return; }
    const i = +d.i;
    if (!(i >= 0 && i < p.points.length)) return;
    const pz = pauseListFor(p);
    const v = d.v || "";
    if (ANIM_STATES.indexOf(v) >= 0) pz[i].state = v;
    else delete pz[i].state;
    const r = await api("/api/patrols/pauses", { id: p.id, pauses: pz });
    if (!r.ok) { toast("pause didn't save"); return; }
    await loadPatrols(); renderInspect(); render();
    toast(v ? "at stop " + (i + 1) + " he enters " + v : "stop " + (i + 1) + " back to auto");
    return;
  } else if (act === "reroute") {
    // v5.0: re-route without deleting first — the old route is replaced
    // atomically when Done is tapped, as one undo step.
    const p = patrols.find(p => p.id === +d.pid);
    if (!p) { toast("that patrol is gone"); return; }
    restBrushTools();   // v5.45
    patrolTool = true; $("btn-patrol").classList.add("on");
    rerouteId = p.id;
    patrolAnchor = (p.x != null && p.y != null) ? { x: p.x, y: p.y } : null;
    if (p.tile_id != null) { stashBrush(); selTile = p.tile_id; buildPalette(); }
    draftPoints = []; $("btn-patrol-done").hidden = true;
    closeOverlays(); render();
    toast("tap his new stops, then Done ✓");
    return;
  }
  renderInspect(); render();
}
// v4.6: the inspector's little text editor — words riding a character
let textEdit = null;   // {tile, rid} while open
$("inspect-textsave").onclick = async () => {
  if (!textEdit) return;
  const text = $("inspect-textinput").value.trim();
  if (textEdit.rid) await api("/api/game-rules", { action: "delete", id: textEdit.rid });
  let r = { ok: true };
  if (text) r = await api("/api/game-rules",
    { action: "add", rule: { kind: "message", tile: textEdit.tile, text } });
  textEdit = null; $("inspect-textedit").hidden = true;
  if (!r.ok) { toast("couldn't save that"); return; }
  await loadGameRules(); renderInspect(); render();
  toast("he'll say it when you bump into him");
};
$("inspect-textcancel").onclick = () => {
  textEdit = null; $("inspect-textedit").hidden = true;
};
$("btn-traits").onclick = () => {
  traitTool = !traitTool;
  $("btn-traits").classList.toggle("on", traitTool);
  if (traitTool) {
    // one nature tool at a time — the patrol tool rests
    cancelPatrol();
    restBrushTools(true);   // v5.45.3: traits is being activated — don't rest it
    setHeightTool(false); portalTool = false; $("btn-portal").classList.remove("on");  // v5.29: tools rest
    toggleOverlay("sheet-traits");
  }
};
$("trait-clear").onclick = () => {
  traitBrush = null; buildTraitList();
  toast("tap tiles to clear their traits");
};
// v5.29: the height/depth tool — drag to sculpt terrain elevation. Tapping
// the active button cycles raise (+1) / lower (−1) / clear (tile-driven).
let heightTool = false, heightDir = 1, hstroke = null;
const HEIGHT_MODE_LABEL = { "1": "Height +", "-1": "Height \u2212", "0": "Height \u00d7" };
async function setHeightTool(on) {
  heightTool = on;
  $("btn-height").classList.toggle("on", on);
  $("btn-height").textContent = HEIGHT_MODE_LABEL[String(heightDir)];
  if (on) {
    // one tool at a time — the other stamping tools rest
    cancelPatrol();
    traitTool = false; $("btn-traits").classList.remove("on");
    restBrushTools(true);   // v5.45.3: height is being activated — don't rest it
    portalTool = false; $("btn-portal").classList.remove("on");
    closeOverlays();
    if (!heightGrid) await refreshHeight();  // need current levels to sculpt
    toast("height tool — drag to " +
      (heightDir === 1 ? "raise" : heightDir === -1 ? "lower" : "clear") + " terrain");
  }
  render();
}
$("btn-height").onclick = async () => {
  if (playMode) return;
  if (heightTool) {  // repeat taps cycle the mode — no extra UI needed
    heightDir = heightDir === 1 ? -1 : heightDir === -1 ? 0 : 1;
    $("btn-height").textContent = HEIGHT_MODE_LABEL[String(heightDir)];
    toast("height mode: " + (heightDir === 1 ? "raise +1" :
      heightDir === -1 ? "lower \u22121" : "clear back to tile-driven"));
    return;
  }
  setHeightTool(true);
};
function heightCellValue(cur, dir) {
  // v5.45.2: pure — the level a sculpt stroke writes for one cell.
  // dir: 1 raise, -1 lower, 0 clear back to tile-driven (null).
  // Returns null to clear, a number to set, or false when the cell is
  // already at the cap (a no-op the stroke can skip).
  const c = cur || 0;
  if (dir === 0) return null;
  const nh = Math.max(-2, Math.min(3, c + dir));
  return nh === c ? false : nh;
}
function heightStrokeAdd(cell) {
  // v5.45.2: ghost-buffered — the stroke records target levels only; the
  // grid is untouched until release, so a two-finger pan cancels cleanly.
  // The pending levels render as a tinted ghost (drawHeightGhost).
  const k = cell.x + "," + cell.y;
  if (hstroke.cells.has(k) || !heightGrid || !heightGrid[cell.y]) return;
  const nv = heightCellValue(heightGrid[cell.y][cell.x], heightDir);
  if (nv === false) return;
  hstroke.cells.set(k, [cell.x, cell.y, nv]);
  queueRender();
}
function drawHeightGhost() {
  // v5.45.2: the sculpt preview — buffered levels as a translucent tint
  // with the same gold footprint outline as the brush ghost. The grid
  // underneath is still the old terrain until the finger lifts.
  if (!hstroke || !hstroke.cells.size) return;
  const gv = visibleTiles();
  ctx.save();
  ctx.globalAlpha = 0.6;
  for (const c of hstroke.cells.values()) {
    if (c[0] < gv.x0 || c[0] > gv.x1 || c[1] < gv.y0 || c[1] > gv.y1) continue;
    const px = c[0] * tilePx, py = c[1] * tilePx;
    ctx.fillStyle = c[2] === null ? "rgba(150,150,150,0.55)" :
      (c[2] > (heightGrid && heightGrid[c[1]] ? heightGrid[c[1]][c[0]] || 0 : 0)
        ? "rgba(255,200,80,0.55)" : "rgba(90,160,255,0.55)");
    ctx.fillRect(px, py, tilePx, tilePx);
  }
  ctx.restore();
  ctx.strokeStyle = "rgba(255,215,95,0.85)";
  ctx.lineWidth = Math.max(2, tilePx * 0.07);
  for (const c of hstroke.cells.values()) {
    if (c[0] < gv.x0 || c[0] > gv.x1 || c[1] < gv.y0 || c[1] > gv.y1) continue;
    ctx.strokeRect(c[0] * tilePx + 1, c[1] * tilePx + 1, tilePx - 2, tilePx - 2);
  }
}
async function endHeightStroke() {
  // v5.45.2: commit-on-release — the buffered levels land on the grid now;
  // v5.7 pattern: one call, one undo step. A cancelled stroke never
  // touched the grid, so there is nothing to revert.
  const s = hstroke; hstroke = null;
  if (!s || !s.cells.size) return;
  for (const c of s.cells.values()) {
    if (heightGrid && heightGrid[c[1]]) heightGrid[c[1]][c[0]] = c[2] === null ? 0 : c[2];
    markBaseDirty(c[0] - 1, c[1] - 1, c[0] + 1, c[1] + 1);  // v5.41: dirty-rect
  }
  heightSig++;
  const r = await api("/api/height-set", { cells: [...s.cells.values()] });
  if (!r.ok) toast("height failed: " + (r.error || ""));
  await refreshHeight();  // server is source of truth
}
// v5.29: pocket-map portals — tap a door/cave tile, link it to its own
// seeded pocket map. Blank target = generate a fresh one (a return portal
// is created inside so the hero can come back).
let portalTool = false, portals = {}, portalPos = null;
async function refreshPortals() {
  try {
    const r = await api("/api/portals");
    portals = (r && r.ok && r.portals) || {};
  } catch (e) { portals = {}; }
  queueRender();
}
$("btn-portal").onclick = () => {
  if (playMode) return;
  portalTool = !portalTool;
  $("btn-portal").classList.toggle("on", portalTool);
  if (portalTool) {
    // one tool at a time — the other stamping tools rest
    cancelPatrol();
    traitTool = false; $("btn-traits").classList.remove("on");
    restBrushTools(true);   // v5.45.3: portal is being activated — don't rest it
    setHeightTool(false);
    closeOverlays();
    refreshPortals();
    toast("portal tool — tap a door or cave tile to link its pocket map");
  }
  render();
};
async function portalTap(cell) {
  portalPos = cell;
  await refreshPortals();
  const p = portals[cell.x + "," + cell.y];
  $("portal-xy").textContent = cell.x + "," + cell.y;
  $("portal-existing").hidden = !p;
  $("portal-target-label").textContent = p ?
    ("\u2192 " + p.target + (p.seed != null ? " \u00b7 seed " + p.seed : "")) : "";
  $("portal-label").value = p ? (p.label || "") : "";
  $("portal-target").value = "";
  // v5.42: pick an existing map from the list, or type/generate below
  const pick = $("portal-target-pick");
  pick.innerHTML = '<option value="">— generate new pocket —</option>';
  try {
    const m = await api("/api/maps");
    for (const mp of (m.maps || [])) {
      const o = document.createElement("option");
      o.value = mp.file; o.textContent = friendlyName(mp.file) +
        (mp.width && mp.height ? " (" + mp.width + "×" + mp.height + ")" : "");
      pick.appendChild(o);
    }
    if (p && p.target) {
      const match = [...pick.options].find(o => o.value === p.target);
      if (match) { pick.value = p.target; $("portal-target").value = ""; }
      else $("portal-target").value = p.target;
    }
  } catch (e) { /* the typed input still works */ }
  pick.onchange = () => { $("portal-target").value = pick.value; };
  const spawn = p && p.spawn;
  $("portal-sx").value = spawn ? spawn[0] : "";
  $("portal-sy").value = spawn ? spawn[1] : "";
  $("portal-seed").value = p && p.seed != null ? p.seed : "";
  $("portal-biome").value = p ? p.biome : "dungeon";
  $("portal-preset").value = p ? (p.preset || "") : "";
  $("portal-w").value = p ? p.width : 24;
  $("portal-h").value = p ? p.height : 24;
  $("portal-save").textContent = p ? "Update link" : "Link portal";
  $("portal-enter").hidden = !p;
  $("portal-regen").hidden = !p;
  $("portal-unlink").hidden = !p;
  toggleOverlay("sheet-portal");
}
$("portal-save").onclick = async () => {
  if (!portalPos) return;
  const seedRaw = $("portal-seed").value.trim();
  const sxRaw = $("portal-sx").value.trim();   // v5.42: landing spot
  const syRaw = $("portal-sy").value.trim();
  const btn = $("portal-save"); btn.disabled = true;
  try {
    const r = await api("/api/portals/set", {
      x: portalPos.x, y: portalPos.y,
      label: $("portal-label").value.trim(),
      target: ($("portal-target").value.trim() || $("portal-target-pick").value),
      spawn_x: sxRaw === "" ? null : parseInt(sxRaw, 10),
      spawn_y: syRaw === "" ? null : parseInt(syRaw, 10),
      seed: seedRaw === "" ? null : parseInt(seedRaw, 10),
      biome: $("portal-biome").value, preset: $("portal-preset").value || null,
      width: parseInt($("portal-w").value, 10) || 24,
      height: parseInt($("portal-h").value, 10) || 24 });
    if (r.ok) {
      toast("portal linked \u2192 " + r.target + (r.note ? " — " + r.note : ""));
      Sfx.save();
      await refreshPortals();
      renderLoadList();  // a fresh pocket map appears in the picker
      portalTap(portalPos);  // re-open the sheet in its linked state
    } else { toast("portal failed: " + (r.error || "")); Sfx.error(); }
  } finally { btn.disabled = false; }
};
$("portal-unlink").onclick = async () => {
  if (!portalPos) return;
  const r = await api("/api/portals/clear", { x: portalPos.x, y: portalPos.y });
  if (r.ok) { toast("portal unlinked — the pocket map file stays");
              await refreshPortals(); closeOverlays(); }
  else toast("unlink failed: " + (r.error || ""));
};
$("portal-regen").onclick = async () => {
  if (!portalPos) return;
  if (!confirm("Regenerate this pocket map from its seed? Your edits inside it will be replaced.")) return;
  const r = await api("/api/portals/regenerate", { x: portalPos.x, y: portalPos.y });
  if (r.ok) { toast("regenerated " + r.target + " (seed " + r.seed + ")"); renderLoadList(); }
  else toast("regenerate failed: " + (r.error || ""));
};
$("portal-enter").onclick = () => {
  if (!portalPos) return;
  const p = portals[portalPos.x + "," + portalPos.y];
  if (!p) return;
  closeOverlays();
  enterPortal(p.target, portalPos.x, portalPos.y);
};
// v4.3: the Select tool — tap anything, inspect and micromanage everything on
// that tile: the ground, the object, its patrol, collision, trait, and rules.
let selectTool = false, inspectPos = null;
let moveArmed = null;   // v4.8: {x, y, tile} — the working selection, waiting for a destination
$("btn-select").onclick = () => {
  if (playMode) return;
  // v5.45: the tray Select button is the same tool as the more-sheet's —
  // one source of truth (setBrushTool rests the modal tools itself).
  setBrushTool(brushTool === "select" ? lastBrush : "select");
  if (brushTool === "select") {
    moveArmed = null;   // v4.8: leaving Select drops whatever you were carrying
    closeOverlays();
    toast("select — tap a tile to see everything living on it");
  }
  render();
};
// ===== v5.35: Phase 2 — the morphing selection-aware Tools panel ==========
// The tray stops being a fixed tool list and becomes an editor for whatever
// is currently selected. Two sources, reused — no parallel selection state:
//   instance scope: the select tool parked on a placed object (inspectPos)
//   type scope:     the palette brush (selTile)
// Trait vocabulary (mirrors the server's TRAIT_*_KEYS):
//   weapon:    damage, magic, magicCost, combos, attack, sneak
//   character: health, history, carry, inventory (+ name via the card's rename)
//   terrain:   elevation
//   every kind: collision, environment, customRule
// Resolution order everywhere: per-instance override > per-tile-type trait >
// global default.
let tileTraits = {};        // str(tile_id) -> traits — this vault's type registry
let _morphKey = null;       // identity guard: skip redundant re-renders
let _morphScopeLock = null; // "instance" | "type" — his manual override, or null
async function loadTileTraits() {
  try {
    const r = await api("/api/tile-traits");
    if (r.ok && r.traits) tileTraits = r.traits;
  } catch (e) {}
  refreshTraitsMorph();
}
// Weapon tiles are never hardcoded: the Gear sheet's weapon-kind items and
// the weapons subcategory both feed this set.
let _weaponTileIds = null;
function weaponTileIds() {
  if (_weaponTileIds) return _weaponTileIds;
  _weaponTileIds = new Set();
  try {
    for (const it of (itemsLib || []))
      if (it && it.kind === "weapon" && it.tile_id != null)
        _weaponTileIds.add(+it.tile_id);
  } catch (e) {}
  return _weaponTileIds;
}
function tileKind(tid) {
  try {
    if (weaponTileIds().has(+tid)) return "weapon";
    const c = customById[tid];
    const sub = String((c && c.subcategory) || "").toLowerCase();
    if (sub === "weapons") return "weapon";
    if (isCharSub(sub)) return "character";
    const tab = (typeof tabOf === "function") ? tabOf(tid) : null;
    if (tab === "characters") return "character";
    if (tab === "tiles") return "terrain";
  } catch (e) {}
  return "object";   // props & decor — the common fields only
}
function typeTraitsOf(tid) { return tileTraits[String(tid)] || {}; }
// One resolution order, client side too: instance > type > default.
function traitVal(sel, key, def) {
  try {
    const inst = (sel.scope === "instance") ? ((objA(sel.ocell).traits) || {}) : {};
    if (inst[key] !== undefined && inst[key] !== "") return inst[key];
    const tt = typeTraitsOf(sel.tid);
    if (tt[key] !== undefined && tt[key] !== "") return tt[key];
  } catch (e) {}
  return def;
}
function morphSelection() {
  // The select tool parked on a placed object wins over the palette brush.
  if (selectTool && inspectPos && objects[inspectPos.y] &&
      objects[inspectPos.y][inspectPos.x] != null) {
    const ocell = objects[inspectPos.y][inspectPos.x];
    const tid = objTid(ocell);
    if (tid != null)
      return { scope: "instance", x: inspectPos.x, y: inspectPos.y,
               ocell, tid };
  }
  if (selTile != null) return { scope: "type", tid: selTile };
  return null;
}
function refreshTraitsMorph() {
  const box = $("traits-morph");
  if (!box) return;
  let sel = morphSelection();
  // A manual scope lock only sticks while its target is real; otherwise the
  // panel drops back to whatever the selection actually is.
  if (sel && _morphScopeLock && _morphScopeLock !== sel.scope) {
    if (_morphScopeLock === "instance" && inspectPos && objects[inspectPos.y] &&
        objects[inspectPos.y][inspectPos.x] != null &&
        objTid(objects[inspectPos.y][inspectPos.x]) != null) {
      const ocell = objects[inspectPos.y][inspectPos.x];
      sel = { scope: "instance", x: inspectPos.x, y: inspectPos.y, ocell,
              tid: objTid(ocell) };
    } else if (_morphScopeLock === "type" && sel.tid != null) {
      sel = { scope: "type", tid: sel.tid };
    } else {
      _morphScopeLock = null;
    }
  }
  const eff = sel;
  // identity key — don't clobber his half-written fields on every render
  const key = eff ? (eff.scope + ":" + eff.tid + ":" +
    ((eff.scope === "instance") ? eff.x + "," + eff.y : "") +
    ":" + JSON.stringify(eff.scope === "instance" ?
      ((objA(eff.ocell).traits) || {}) : typeTraitsOf(eff.tid))) : "none";
  if (key === _morphKey) return;
  _morphKey = key;
  if (!eff) { box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;
  renderMorph(box, eff);
}
const _TRAIT_FIELDS = {
  weapon: [["damage", "⚔️ Damage", "num", 0, 9999],
           ["magic", "✨ Magic effect", "text"],
           ["magicCost", "💱 Magic cost / tradeoff", "text"],
           ["combos", "🔗 Combos", "text"],
           ["attack", "🗡️ Attack behavior", "text"],
           ["sneak", "🥷 Sneak behavior", "text"]],
  character: [["health", "❤️ Health", "num", 0, 9999],
              ["history", "📜 History / backstory", "text"],
              ["carry", "🎒 Carry capacity", "num", 0, 9999],
              ["inventory", "🎒 Inventory", "text"]],
  terrain: [["elevation", "⛰️ Exact elevation", "num", -9, 9, 1]],
};
const _TRAIT_COMMON = [["environment", "🌿 Environment exceptions", "text"],
                       ["customRule", "✍️ Your own rule", "text"]];
function _morphField(fkind, key, label, val, min, max, step) {
  const v = (val === undefined || val === null) ? "" : val;
  if (fkind === "num")
    return '<label class="field"><span class="lbl">' + esc(label) + '</span>' +
      '<input type="number" data-tk="' + key + '" value="' + esc(String(v)) +
      '" min="' + min + '" max="' + max + '"' +
      (step ? ' step="' + step + '"' : "") + '></label>';
  return '<label class="field"><span class="lbl">' + esc(label) + '</span>' +
    '<textarea data-tk="' + key + '" rows="2">' + esc(String(v)) +
    '</textarea></label>';
}
function _morphCollision(val, sel) {
  // collision meanings: solid closes a tile, walkable opens one (a hidden
  // door is a wall typed walkable), ethereal lets a walker pass through
  // walls (a ghost's patrol legs path through). Stored per type AND per
  // instance; walkers resolve instance > type.
  const opts = [["default", "— default —"],
                ["solid", "🧱 solid — blocks movement"],
                ["walkable", "🚪 walkable — like a hidden door"],
                ["ethereal", "👻 ethereal — passes through walls"]];
  const cur = val || "default";
  let h = '<label class="field"><span class="lbl">🚧 Collision</span><select data-tk="collision">';
  for (const [v, lbl] of opts)
    h += '<option value="' + v + '"' + (cur === v ? " selected" : "") + ">" + lbl + "</option>";
  h += "</select></label>";
  return h;
}
function renderMorph(box, sel) {
  const kind = tileKind(sel.tid);
  const tname = tileLabel(sel.tid);
  const isInst = sel.scope === "instance";
  const fields = (_TRAIT_FIELDS[kind] || []).concat(_TRAIT_COMMON);
  let h = '<div class="m-head">🛠️ ' + esc(isInst ? instanceName(sel.x, sel.y) || tname : tname) + "</div>";
  h += '<div class="m-scope">';
  if (isInst) {
    h += 'this one <a data-scope="instance" class="on">this one</a> · ' +
         '<a data-scope="type">every ' + esc(tname) + '</a>';
  } else {
    h += 'every ' + esc(tname);
    if (selectTool && inspectPos)
      h += ' · <a data-scope="instance">this one instead</a>';
  }
  h += "</div>";
  for (const [key, label, fkind, min, max, step] of fields)
    h += _morphField(fkind, key, label, traitVal(sel, key), min, max, step);
  h += _morphCollision(traitVal(sel, "collision"), sel);
  h += '<button id="morph-save" style="margin-top:8px">💾 Save traits</button>';
  if (kind === "character" && isInst)
    h += '<div class="m-note">rename him by tapping his name on the left card</div>';
  h += '<div class="m-note">' +
    (isInst ? "overrides just this one — the type keeps its own"
            : "applies to every " + esc(tname) + " in this vault") +
    "</div>";
  box.innerHTML = h;
  box.querySelectorAll("[data-scope]").forEach(a => {
    a.onclick = () => {
      _morphScopeLock = (a.dataset.scope === _morphScopeLock) ? null : a.dataset.scope;
      _morphKey = null; refreshTraitsMorph();
    };
  });
  $("morph-save").onclick = saveMorph;
}
async function saveMorph() {
  const box = $("traits-morph");
  if (!box || box.hidden) return;
  // Resolve the scope the panel is actually showing (same coherent-lock
  // logic as the renderer) — a save can never target a stale scope.
  const sel = morphSelection();
  let eff = sel;
  if (sel && _morphScopeLock && _morphScopeLock !== sel.scope) {
    if (_morphScopeLock === "instance" && inspectPos && objects[inspectPos.y] &&
        objects[inspectPos.y][inspectPos.x] != null &&
        objTid(objects[inspectPos.y][inspectPos.x]) != null) {
      const ocell = objects[inspectPos.y][inspectPos.x];
      eff = { scope: "instance", x: inspectPos.x, y: inspectPos.y, ocell,
              tid: objTid(ocell) };
    } else if (_morphScopeLock === "type" && sel.tid != null) {
      eff = { scope: "type", tid: sel.tid };
    } else {
      _morphScopeLock = null;
    }
  }
  if (!eff) return;
  // Merge over what's already stored: a trait the panel doesn't show (set
  // under a different kind, or a hand-edited key) survives a save; clearing
  // a visible field deletes that key. An empty result erases server-side.
  const base = (eff.scope === "instance")
    ? Object.assign({}, (objA(eff.ocell).traits) || {})
    : Object.assign({}, typeTraitsOf(eff.tid));
  box.querySelectorAll("[data-tk]").forEach(el => {
    const k = el.dataset.tk;
    const v = el.value;
    if (el.type === "number") {
      if (v === "" || v == null || !isFinite(+v)) { delete base[k]; return; }
      base[k] = +v;
    } else {
      const t = String(v).trim();
      if (!t || t === "default") { delete base[k]; return; }
      base[k] = t;
    }
  });
  const traits = base;
  if (eff.scope === "instance") {
    const r = await api("/api/object-attrs",
      { x: eff.x, y: eff.y, attrs: { traits } });
    if (!r.ok) { toast(r.error || "couldn't save"); return; }
    await refresh();
    _morphKey = null;
    renderInspect(); renderSelCard(); refreshTraitsMorph(); render();
    toast(r.noop ? "nothing changed" : "saved for this one ✍️");
  } else {
    const r = await api("/api/tile-traits",
      { tile_id: eff.tid, traits });
    if (!r.ok) { toast(r.error || "couldn't save"); return; }
    tileTraits[String(eff.tid)] = r.traits || {};
    _morphKey = null;
    refreshTraitsMorph(); render();
    toast("saved for every " + tileLabel(eff.tid) + " ✍️");
  }
}
let worldWeather = "clear";   // v4.1: what the sky is doing
async function loadWorld() {
  try {
    const r = await api("/api/world");
    if (r.ok && r.world) {
      if (r.world.meters) { meterProfile = r.world.meters; }
      if (r.world.weather) { worldWeather = r.world.weather; }
      paintWorld();
    }
  } catch (e) {}
}
function paintWorld() {
  document.querySelectorAll("#world-meters button").forEach(b => {
    b.classList.toggle("on", !!meterProfile[b.dataset.m]);
  });
  document.querySelectorAll("#world-weather button").forEach(b => {
    b.classList.toggle("on", b.dataset.w === worldWeather);
  });
}
document.querySelectorAll("#world-meters button").forEach(b => {
  b.onclick = async () => {
    meterProfile[b.dataset.m] = !meterProfile[b.dataset.m];
    paintWorld();
    await api("/api/world", { meters: meterProfile });
    paintMeters();
  };
});
document.querySelectorAll("#world-weather button").forEach(b => {
  b.onclick = async () => {
    worldWeather = b.dataset.w;
    paintWorld();
    await api("/api/world", { weather: worldWeather });
  };
});
$("menu-world").onclick = () => { loadWorld(); toggleOverlay("sheet-world"); };
function syncNature(r) {
  const n = r && r.nature;
  if (!n) return;
  meters = n.meters || meters;
  woodCount = (n.inv && n.inv.wood) || 0;
  if (n.profile && n.profile.meters) meterProfile = n.profile.meters;
  if (n.profile && n.profile.weather) worldWeather = n.profile.weather;  // v4.1
  paintMeters();
}
function paintMeters() {
  const el = $("meters"), fb = $("btn-fire");
  if (!playMode) { el.classList.remove("show"); fb.classList.remove("show"); return; }
  const parts = [];
  if (meterProfile.health) parts.push("❤️ " + meters.health);
  if (meterProfile.warmth) parts.push("🔥 " + meters.warmth);
  if (meterProfile.belly) parts.push("🍖 " + meters.belly);
  if (woodCount > 0) parts.push("🪵 " + woodCount);
  el.textContent = parts.join("   ");
  el.classList.toggle("show", parts.length > 0);
  fb.classList.toggle("show", woodCount >= 2);
}
async function natureTick() {
  // v4.0: ambient nature — cold bites even when the hero stands still.
  // v5.29: the interval is cleared on a build-break; this guard is the belt.
  if (!playMode || playOver || buildBreak) return;
  try {
    const r = await api("/api/play/tick", {});
    if (!r.ok) return;
    syncNature(r);
    syncMissionHud();   // v5.12: survive/timed count down standing still too
    await playEvents(r.events);
  } catch (e) {}
}
$("btn-fire").onclick = async () => {
  const r = await api("/api/play/fire", {});
  if (!r.ok) { toast(r.error || "no fire yet"); return; }
  syncNature(r);
  await playEvents(r.events);
  await loadTraits();   // the new hot tiles show immediately
};

let gameRules = [], grNames = {}, ruleDraft = null;

function rulesTab(which) {
  $("rules-tabbtn-play").classList.toggle("on", which === "play");
  $("rules-tabbtn-game").classList.toggle("on", which === "game");
  $("rules-tab-play").hidden = which !== "play";
  $("rules-tab-game").hidden = which !== "game";
  // v5.58 (C-2): re-page the newly visible tab panel
  if (which === "play" && rulesPagerPlay) rulesPagerPlay.render();
  if (which === "game" && rulesPagerGame) rulesPagerGame.render();
}
$("rules-tabbtn-play").onclick = () => rulesTab("play");
$("rules-tabbtn-game").onclick = () => rulesTab("game");

async function loadGameRules() {
  try {
    const r = await api("/api/game-rules");
    if (r.ok) { gameRules = r.rules || []; grNames = r.names || {}; }
  } catch (e) { /* offline — keep last known */ }
  renderGameRules();
}
function grSummary(r) {
  const nm = id => grNames[id] || ("tile " + id);
  if (r.kind === "goal") return "🏁 Reach (" + r.x + ", " + r.y + ") → win";
  if (r.kind === "hazard") return "☠️ Touch " + nm(r.tile) + " → game over";
  if (r.kind === "keydoor") return "🗝️ " + nm(r.key) + " opens " + nm(r.door);
  if (r.kind === "message")
    return "💬 At (" + r.x + ", " + r.y + "): “" +
      (r.text || "…").slice(0, 42) + ((r.text || "").length > 42 ? "…" : "") + "”";
  return r.kind;
}
function renderGameRules() {
  const box = $("game-rules-list"); box.innerHTML = "";
  if (!gameRules.length) {
    box.innerHTML = '<div class="lbl">no rules yet — this build is a diorama. ' +
      "Add a goal and it's a game.</div>";
    return;
  }
  gameRules.forEach(r => {
    const d = document.createElement("div");
    d.className = "gr-row";
    const s = document.createElement("span"); s.textContent = grSummary(r);
    const x = document.createElement("button");
    x.className = "gr-x"; x.textContent = "✕"; x.title = "remove this rule";
    x.onclick = async () => {
      const res = await api("/api/game-rules", { action: "delete", id: r.id });
      if (!res.ok) { toast("couldn't remove it"); return; }
      await loadGameRules(); toast("rule removed");
    };
    d.appendChild(s); d.appendChild(x); box.appendChild(d);
  });
}

// --- rule drafting: pick a kind, then tap the map to bind it ---
const GR_HINTS = {
  goal: "tap the tile the hero must reach",
  hazard: "tap the dangerous tile",
  keydoor0: "tap the KEY tile",
  keydoor1: "now tap the DOOR it opens",
  message: "tap where the hero should stand",
};
$("gr-addbtn").onclick = () => {
  $("gr-add").hidden = false; $("gr-addbtn").hidden = true;
  $("gr-text").hidden = true; ruleDraft = null;
  $("gr-hint").textContent = "pick what kind of rule";
  document.querySelectorAll("#gr-kinds button").forEach(b => b.classList.remove("on"));
};
function grCancel() {
  ruleDraft = null;
  $("gr-add").hidden = true; $("gr-addbtn").hidden = false;
  $("gr-text").hidden = true; $("gr-text-input").value = "";
}
$("gr-cancel").onclick = grCancel;
document.querySelectorAll("#gr-kinds button").forEach(b => {
  b.onclick = ev => {
    ev.preventDefault();
    document.querySelectorAll("#gr-kinds button").forEach(x =>
      x.classList.toggle("on", x === b));
    ruleDraft = { kind: b.dataset.k, stage: 0 };
    $("gr-text").hidden = true;
    $("gr-hint").textContent = GR_HINTS[b.dataset.k === "keydoor" ? "keydoor0" : b.dataset.k];
    toast("tap the map — " + $("gr-hint").textContent);
  };
});
function cellTileId(cell) {
  // tiles layer first, then objects — a rule binds the art that's there
  return (tiles[cell.y] && tiles[cell.y][cell.x]) ||
         (objects[cell.y] && objTid(objects[cell.y][cell.x])) || 0;
}
function ruleTap(cell) {
  const d = ruleDraft;
  if (d.kind === "goal" || d.kind === "message") {
    d.x = cell.x; d.y = cell.y;
  } else if (d.kind === "hazard") {
    const t = cellTileId(cell);
    if (!t) { toast("tap a tile, not empty ground"); return; }
    d.tile = t;
  } else if (d.kind === "keydoor") {
    const t = cellTileId(cell);
    if (!t) { toast("tap a tile, not empty ground"); return; }
    if (d.stage === 0) {
      d.key = t; d.stage = 1;
      $("gr-hint").textContent = GR_HINTS.keydoor1;
      toast("key picked — now tap the door it opens");
      return;
    }
    if (t === d.key) { toast("the door can't be the key itself"); return; }
    d.door = t;
  }
  $("gr-hint").textContent = "what should it say? (optional)";
  $("gr-text").hidden = false;
  $("gr-text-input").value = "";
  setTimeout(() => $("gr-text-input").focus(), 50);
}
$("gr-save").onclick = async () => {
  const d = ruleDraft; if (!d) return;
  const rule = { kind: d.kind, text: $("gr-text-input").value.trim().slice(0, 140) };
  if (d.kind === "goal" || d.kind === "message") { rule.x = d.x; rule.y = d.y; }
  else if (d.kind === "hazard") rule.tile = d.tile;
  else if (d.kind === "keydoor") { rule.key = d.key; rule.door = d.door; }
  const r = await api("/api/game-rules", { action: "add", rule });
  if (!r.ok) { toast("couldn't save that rule"); return; }
  grCancel(); await loadGameRules();
  toast("rule added — try it in play mode");
};

// ---- on-screen D-pad --------------------------------------------------------
const dpad = $("dpad");
let stepTimer = null;
function placeDpad() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem("crumbs_dpad")); } catch (e) {}
  if (p && typeof p.x === "number") {
    dpad.style.left = p.x + "px"; dpad.style.top = p.y + "px";
    dpad.style.right = "auto"; dpad.style.bottom = "auto";
  } else {
    dpad.style.left = "12px"; dpad.style.bottom = "96px";
    dpad.style.right = "auto"; dpad.style.top = "auto";
  }
  clampDpad();   // v5.29: stale saved coords (other viewport/rotation) get rescued here
}
// v5.29 (item 19): the pad used to be draggable fully offscreen and the stale
// coords were saved, so it never came back — clamp it to the live viewport.
function clampDpad() {
  const w = dpad.offsetWidth || 156, h = dpad.offsetHeight || 156;
  let x = parseFloat(dpad.style.left), y = parseFloat(dpad.style.top);
  if (!isFinite(x)) x = 12;
  if (!isFinite(y)) y = Math.max(56, window.innerHeight - h - 96);
  x = Math.max(0, Math.min(x, window.innerWidth - w));
  y = Math.max(48, Math.min(y, window.innerHeight - h - 8));  // below the topbar, above the bottom edge
  dpad.style.left = x + "px"; dpad.style.top = y + "px";
  dpad.style.right = "auto"; dpad.style.bottom = "auto";
}
function updateDpad() {
  dpad.classList.toggle("show", playMode && RULES.touch && !buildBreak);  // v5.29: pad hides while painting
  placeDpad();
}
// v4.3: grab the ⠿ handle and drag the pad anywhere — no mode to enter first
$("dpad-grip").addEventListener("pointerdown", e => {
  e.preventDefault(); e.stopPropagation();
  try { $("dpad-grip").setPointerCapture(e.pointerId); } catch (_) {}
  const ox = e.clientX - dpad.offsetLeft, oy = e.clientY - dpad.offsetTop;
  const mv = ev => {
    dpad.style.left = (ev.clientX - ox) + "px";
    dpad.style.top = (ev.clientY - oy) + "px";
    dpad.style.right = "auto"; dpad.style.bottom = "auto";
    clampDpad();   // v5.29: the pad can't leave the viewport mid-drag
  };
  const up = () => {
    window.removeEventListener("pointermove", mv);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    clampDpad();   // v5.29: only on-screen coords ever get saved
    try { localStorage.setItem("crumbs_dpad",
      JSON.stringify({ x: dpad.offsetLeft, y: dpad.offsetTop })); } catch (err) {}
  };
  window.addEventListener("pointermove", mv);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
});
// ---- Melody button: draggable, position persists --------------------------------
// v5.34: tap still opens the dock; drag parks the Mel button anywhere (like the
// d-pad). Saved coords live in localStorage "crumbs_melfab" and get clamped to
// the live viewport so a stale spot (rotation, other device) can't strand it.
function placeMelFab() {
  const fab = $("melody-fab");
  let p = null;
  try { p = JSON.parse(localStorage.getItem("crumbs_melfab")); } catch (e) {}
  if (p && typeof p.x === "number" && typeof p.y === "number") {
    fab.style.left = p.x + "px"; fab.style.top = p.y + "px";
    fab.style.right = "auto"; fab.style.bottom = "auto";
  } else {
    fab.style.left = "auto"; fab.style.top = "auto";
    fab.style.right = "14px"; fab.style.bottom = "14px";
  }
  clampMelFab();
}
function clampMelFab() {
  const fab = $("melody-fab");
  if (!fab) return;
  const w = fab.offsetWidth || 52, h = fab.offsetHeight || 52;
  let x = parseFloat(fab.style.left), y = parseFloat(fab.style.top);
  if (!isFinite(x)) x = window.innerWidth - w - 14;
  if (!isFinite(y)) y = Math.max(56, window.innerHeight - h - 14);
  x = Math.max(0, Math.min(x, window.innerWidth - w));
  y = Math.max(48, Math.min(y, window.innerHeight - h - 8));  // below the topbar, above the bottom edge
  fab.style.left = x + "px"; fab.style.top = y + "px";
  fab.style.right = "auto"; fab.style.bottom = "auto";
}
window.addEventListener("resize", () => { try { clampMelFab(); } catch (_) {} });
// v5.49.1: the Mel button never parks on top of the open bottom sheet. The
// sheet animates its detents with a transform, so the dodge aims at the
// detent's *target* top edge rather than the mid-animation rect. A manual
// drag always wins — it clears the dodge and parks like before; the dodge
// only re-runs on sheet open, detent change, or page load.
let melFabDodged = false;
function melSheetTargetTop() {
  const sh = $("hud-sheet");
  if (!sh || sh.classList.contains("closed")) return null;
  const vh = window.innerHeight;
  if (sh.classList.contains("full")) return vh - vh * 0.82;
  if (sh.classList.contains("half")) return vh - vh * 0.45;
  return vh - 64; // peek — matches #hud-sheet.peek's 64px grab strip
}
function dodgeMelFab() {
  const fab = $("melody-fab");
  if (!fab || fab.hidden) return;
  // v5.50: the facade is a const later in this script — if anything ever
  // fires this mid-boot, skip the dodge instead of dying on the TDZ
  let sys = null;
  try { sys = PanelSys; } catch (e) { return; }
  // the active renderer says what to avoid — {top} keeps the button
  // above a bottom sheet's edge, {left} steps it left of a full-height tray.
  // null means nothing to avoid: hand back the parked spot.
  const av = sys.fabAvoid();
  if (!av) {
    if (melFabDodged) { melFabDodged = false; placeMelFab(); }
    return;
  }
  const fr = fab.getBoundingClientRect();
  const h = fr.height || 52, w = fr.width || 52;
  if (av.top != null) {
    const top = av.top;
    if (fr.bottom <= top + 4) return;  // already clear of the sheet
    fab.style.left = Math.min(Math.max(0, fr.left), window.innerWidth - w) + "px";
    fab.style.top = Math.max(48, top - h - 10) + "px";  // 10px air, below the topbar
  } else if (av.right != null) {
    const right = av.right;
    if (fr.left >= right - 4) return;  // already clear of the left tray
    fab.style.top = Math.min(Math.max(48, fr.top), window.innerHeight - h - 8) + "px";
    fab.style.left = (right + 10) + "px";  // 10px air, right of the tray
  } else {
    const left = av.left;
    if (fr.right <= left + 4) return;  // already clear of the tray
    fab.style.top = Math.min(Math.max(48, fr.top), window.innerHeight - h - 8) + "px";
    fab.style.left = Math.max(8, left - w - 10) + "px";  // 10px air, off the tray
  }
  fab.style.right = "auto"; fab.style.bottom = "auto";
  melFabDodged = true;  // never persisted — the parked spot survives underneath
}
// v5.50.8: the draggable Play button could be parked on top of an open tray
// (Lloyd's tiles were under it). Like the Melody button, it steps clear of
// open panels and hands back the parked spot when they close.
let playFabDodged = false, playFabPark = null;
function dodgePlayFab() {
  const fab = $("btn-play-fab");
  if (!fab) return;
  // same TDZ guard as dodgeMelFab — the facade is a const later in this script
  let sys = null;
  try { sys = PanelSys; } catch (e) { return; }
  const av = sys.fabAvoid();
  const fr = fab.getBoundingClientRect();
  const h = fr.height || 64, w = fr.width || 64;
  let overlap = false;
  if (av) {
    if (av.top != null) overlap = fr.bottom > av.top + 4;
    else if (av.right != null) overlap = fr.left < av.right - 4;
    else if (av.left != null) overlap = fr.right > av.left + 4;
  }
  if (!overlap) {
    if (playFabDodged) {
      playFabDodged = false;
      if (playFabPark) { fab.style.left = playFabPark.left; fab.style.top = playFabPark.top; }
      fab.style.right = "auto"; fab.style.bottom = "auto";
    }
    return;
  }
  if (!playFabDodged) {
    playFabPark = { left: fab.style.left, top: fab.style.top };
    playFabDodged = true;
  }
  if (av.top != null) {
    fab.style.left = Math.min(Math.max(0, fr.left), window.innerWidth - w) + "px";
    fab.style.top = Math.max(48, av.top - h - 10) + "px";  // 10px air, above the sheet
  } else if (av.right != null) {
    fab.style.top = Math.min(Math.max(48, fr.top), window.innerHeight - h - 8) + "px";
    fab.style.left = (av.right + 10) + "px";  // 10px air, right of the left tray
  } else {
    fab.style.top = Math.min(Math.max(48, fr.top), window.innerHeight - h - 8) + "px";
    fab.style.left = Math.max(8, av.left - w - 10) + "px";  // 10px air, left of the right tray
  }
  fab.style.right = "auto"; fab.style.bottom = "auto";
}
// v4.5: touch = go, release = halt, double-tap-hold the same arrow = run.
let runMode = false, lastTap = { t: 0, btn: null }, runHintShown = false;
let dpadHeld = null;   // v5.50.9: which dpad button is currently held (null = none)
dpad.querySelectorAll("button").forEach(b => {
  const dx = +b.dataset.dx, dy = +b.dataset.dy;
  b.addEventListener("pointerdown", e => {
    if (!playMode || buildBreak) return;   // v5.29: the pad rests during a build-break
    e.preventDefault();
    const now = performance.now();
    runMode = (lastTap.btn === b && now - lastTap.t < 320);
    lastTap = { t: 0, btn: null };   // the tap is spent
    if (runMode && !runHintShown) { runHintShown = true; toast("running — release to stop"); }
    dpadHeld = b;   // v5.50.9: the repeat chain below only continues while held
    doStep(dx, dy, true);   // tap steps once; hold walks; double-tap-hold runs
  });
  ["pointerup", "pointercancel", "pointerleave"].forEach(ev =>
    b.addEventListener(ev, () => {
      lastTap = { t: performance.now(), btn: b };
      runMode = false;
      if (dpadHeld === b) dpadHeld = null;
      clearTimeout(stepTimer); stepTimer = null;   // release = halt
    }));
});
async function doStep(dx, dy, repeat) {
  if (!playMode || playOver || buildBreak) return;   // v3.9: a win/lose freezes movement; v5.29: so does a build-break
  let r;
  try { r = await api("/api/play/step", { dx, dy }); }
  catch (e) { return; }
  if (!r.ok) return;
  if (r.edge_warp && !r.warp) r.warp = r.edge_warp;  // v5.42: edge crossing
  if (r.warp) { await warpRefresh(r); return; }   // v5.29: stepped through a portal
  if (r.notice) toast(r.notice);   // v5.42: broken link / broken edge
  hero = { x: r.x, y: r.y };
  heroSwimming = !!r.swim; heroInDeep = !!r.deep;
  syncNature(r);   // v4.0: meters move on every step
  render();
  syncMissionHud();   // v5.12: objectives update per step
  clearTimeout(stepTimer); stepTimer = null;
  if (await playEvents(r.events)) return;   // v3.9: win/lose ends the walk
  // v5.50.9: only chain the next step while the dpad button is still held —
  // a quick tap used to outrun the release and keep walking on its own
  if (repeat && !r.blocked && dpadHeld) {
    // v4.5: run gear — half the walk delay, floored so the server keeps up
    let stepMs = runMode ? Math.max(Math.round(RULES.walk_ms / 2), 60) : RULES.walk_ms;
    if (r.swim || r.deep) stepMs *= RULES.swim_mult;
    stepTimer = setTimeout(() => doStep(dx, dy, true), Math.max(stepMs, runMode ? 60 : 120));
  }
}

// ---- controller (Gamepad API) ------------------------------------------------
let padIdx = null, padLoop = null, padCool = 0;
function padShort(id) {
  return String(id || "").split("(")[0].trim().slice(0, 28) || "controller";
}
window.addEventListener("gamepadconnected", e => {
  padIdx = e.gamepad.index;
  $("pad-status").textContent = padShort(e.gamepad.id);
  toast("controller connected: " + padShort(e.gamepad.id));
});
window.addEventListener("gamepaddisconnected", e => {
  if (padIdx === e.gamepad.index) padIdx = null;
  $("pad-status").textContent = "none \u2014 press a button on it";
  toast("controller disconnected");
});
function padTick() {
  if (!playMode) { padLoop = null; return; }
  padLoop = requestAnimationFrame(padTick);
  if (padIdx == null || !("getGamepads" in navigator)) return;
  const gp = navigator.getGamepads()[padIdx];
  if (!gp || !gp.connected) return;
  const now = performance.now();
  if (now < padCool) return;
  let dx = 0, dy = 0;
  const b = gp.buttons || [];
  if (b[14] && b[14].pressed) dx = -1;
  else if (b[15] && b[15].pressed) dx = 1;
  if (b[12] && b[12].pressed) dy = -1;
  else if (b[13] && b[13].pressed) dy = 1;
  const ax = gp.axes || [];
  if (!dx && !dy && ax.length >= 2) {
    if (Math.abs(ax[0]) > 0.5) dx = Math.sign(ax[0]);
    else if (Math.abs(ax[1]) > 0.5) dy = Math.sign(ax[1]);
  }
  if (dx || dy) {
    padCool = now + Math.max(RULES.walk_ms, 150);
    doStep(dx, dy, false);   // the rAF loop is the repeat
  }
}
function padStart() { if (!padLoop) padLoop = requestAnimationFrame(padTick); }

// ---- v3.4: patrol NPCs -------------------------------------------------------
// Pick a character tile, tap Patrol, tap the stops in order, Done. In play
// mode he walks the route on his own — flipping to face his direction.
async function loadPatrols() {
  const r = await api("/api/patrols");
  patrols = r.patrols || [];
}
// v5.0: a patrol is ASSIGNED to a placed character — it never spawns one.
// First tap picks the character the route belongs to, then tap his stops.
function cancelPatrol() {
  patrolTool = false; $("btn-patrol").classList.remove("on");
  draftPoints = []; patrolAnchor = null; rerouteId = null;
  $("btn-patrol-done").hidden = true;
  restoreBrush();
}
// v5.5: the patrol flow borrows selTile to tag the route's character —
// stash the real brush first, hand it back on every exit, so paint never
// keeps stamping the last patrolled character.
function stashBrush() { if (savedBrush == null) savedBrush = selTile; }
function restoreBrush() {
  if (savedBrush != null) { selTile = savedBrush; savedBrush = null; buildPalette(); }
}
$("btn-patrol").onclick = () => {
  if (playMode) return;
  patrolTool = !patrolTool;
  $("btn-patrol").classList.toggle("on", patrolTool);
  draftPoints = []; patrolAnchor = null; rerouteId = null;  // v5.0: cancel drops the re-route too
  $("btn-patrol-done").hidden = true;
  restoreBrush();   // v5.5: toggling off mid-draft hands the brush back too
  restBrushTools();   // v5.45
  setHeightTool(false); portalTool = false; $("btn-portal").classList.remove("on");  // v5.29: tools rest
  toast(patrolTool ? "patrol — tap one of your placed characters first, then his stops, then Done" : "patrol off");
  render();
};
function patrolTap(cell) {
  const ov = objTid(objects[cell.y] && objects[cell.y][cell.x]);
  if (!patrolAnchor && rerouteId == null) {
    // no character chosen yet — this tap picks him (or removes a patrol)
    if (ov == null) {
      const hit = patrols.find(p => p.points[0][0] === cell.x && p.points[0][1] === cell.y);
      if (hit && confirm("Remove this patrol?")) { removePatrol(hit.id); return; }
      toast("tap one of your placed characters first — the patrol belongs to him");
      return;
    }
    patrolAnchor = { x: cell.x, y: cell.y };
    stashBrush(); selTile = ov; buildPalette();
    draftPoints = [[cell.x, cell.y]];
    $("btn-patrol-done").hidden = true;
    toast("he's got it — tap where he should walk, then Done ✓");
    render();
    return;
  }
  if (draftPoints.length >= 8) { toast("that's enough stops — tap Done"); return; }
  draftPoints.push([cell.x, cell.y]);
  $("btn-patrol-done").hidden = draftPoints.length < 2;
  render();
}
$("btn-patrol-done").onclick = async () => {
  if (draftPoints.length < 2 || selTile == null || !patrolAnchor) return;
  // v5.0: the route is assigned to the character at the anchor — picked by
  // tapping him (or via Give patrol / Re-route). The server rejects the call
  // when he isn't there, so a failed tap never touches the old route.
  const body = { tile_id: selTile, x: patrolAnchor.x, y: patrolAnchor.y,
                 points: draftPoints };
  const wasReroute = rerouteId != null;
  if (wasReroute) body.replace_id = rerouteId;
  const r = await api("/api/patrols/create", body);
  if (!r.ok) { toast("patrol failed: " + (r.error || "unknown")); return; }
  draftPoints = []; patrolAnchor = null; rerouteId = null;
  $("btn-patrol-done").hidden = true;
  patrolTool = false; $("btn-patrol").classList.remove("on");
  restoreBrush();
  await refresh(); await loadPatrols(); render();
  toast(wasReroute ? "his route is updated" : "he's on patrol — stop pauses live on his inspect card, then Play");
};
async function removePatrol(id) {
  await api("/api/patrols/delete", { id });
  await loadPatrols(); render();
  toast("patrol removed");
};
// NPC walkers: legs ride the server pathfinder, concatenated into a loop
// NPC walkers: legs ride the server pathfinder, concatenated into a loop.
// v5.0: a patrol is ASSIGNED to a placed character — the walker IS the
// character standing at the patrol's anchor, not a separately spawned NPC.
// Patrols from before v5.0 have no anchor and keep the old spawn behavior.
// v5.35: Phase 2 — true when this patrol leg's walker is ethereal: the
// anchor instance's own collision trait wins, else the tile type's, else
// solid-walls-block (a ghost passes through walls).
function effWalkerCollision(l) {
  try {
    let inst = null, tid = l.tile_id;
    if (l.ax != null && objects[l.ay] && objects[l.ay][l.ax] != null) {
      const oc = objects[l.ay][l.ax];
      inst = objA(oc).traits || null;
      const t2 = objTid(oc);
      if (t2 != null) tid = t2;
    }
    const c = (inst && inst.collision) || typeTraitsOf(tid).collision;
    return c === "ethereal";
  } catch (e) { return false; }
}
// v5.40: which route stop (index into p.points) a patrol leg ENDS at — the
// walker rests there if the stop has a pause timer. The anchor itself
// (way[0] of an anchored route) is home, not a stop: null.
function legStopIdx(wayLen, legI, anchored) {
  const w = (legI + 1) % wayLen;
  return anchored ? (w === 0 ? null : w - 1) : w;
}
async function buildNpcs() {
  npcs = [];
  walkingAnchors = new Set();
  if (!patrols.length) return;
  const legs = [];
  const starts = [];
  patrols.forEach((p, pi) => {
    let way = p.points;
    let sx = p.points[0][0], sy = p.points[0][1];
    if (p.x != null && p.y != null) {
      const oid = objTid(objects[p.y] && objects[p.y][p.x]);
      if (oid !== p.tile_id) return;   // his character is gone — the patrol waits
      way = [[p.x, p.y], ...p.points];
      sx = p.x; sy = p.y;
      walkingAnchors.add(p.x + "," + p.y);
    }
    // v5.40: the walker carries what pause-to-interact needs — his anchor
    // cell (the server owns interactions there), his manners, and his name
    let interactive = true, role = "none", nm = null;
    if (p.x != null && p.y != null) {
      const oc = objects[p.y] && objects[p.y][p.x];
      if (oc != null) {
        const oa = objA(oc);
        interactive = oa.interactive !== false;
        role = oa.role || "none";
        nm = instanceName(p.x, p.y);
      }
    }
    starts[pi] = { x: sx, y: sy, tile_id: p.tile_id,
      // v5.29: anchored walkers keep the anchor instance's size
      size: (p.x != null) ? objSize(objects[p.y] && objects[p.y][p.x]) : 1.0,
      interactive, role, nm };
    for (let i = 0; i < way.length; i++)
      legs.push({ pi, from: way[i], to: way[(i + 1) % way.length],
        stopIdx: legStopIdx(way.length, i, p.x != null),  // v5.40: pause here?
        // v5.35: Phase 2 — the anchor feeds the ethereal check below
        ax: (p.x != null) ? p.x : null, ay: (p.y != null) ? p.y : null,
        tile_id: p.tile_id });
  });
  // v5.35: Phase 2 — an ethereal anchor's legs path straight through walls,
  // like the builder noclip rule. Collision resolves instance > type.
  const r = await api("/api/patrol-paths", { legs: legs.map(l =>
    [l.from, l.to, effWalkerCollision(l) ? 1 : 0]) });
  const paths = (r && r.paths) || [];
  patrols.forEach((p, pi) => {
    if (!starts[pi]) return;
    const loop = [], stopAt = [];
    legs.forEach((l, li) => {
      if (l.pi === pi && paths[li] && paths[li].length) {
        loop.push(...paths[li]);
        // v5.40: the leg's last cell is the stop just reached
        if (l.stopIdx != null) stopAt[loop.length - 1] = l.stopIdx;
      }
    });
    if (loop.length) npcs.push({ tile_id: starts[pi].tile_id, loop, seg: 0, stopAt,
      pi,   // v5.40: back-reference for pause + pause-to-interact
      pauses: Array.isArray(p.pauses) ? p.pauses : [],
      ax: (p.x != null) ? p.x : null, ay: (p.y != null) ? p.y : null,
      interactive: starts[pi].interactive, role: starts[pi].role, nm: starts[pi].nm,
      size: starts[pi].size || 1.0,   // v5.29: walkers keep their build size
      animState: "walk", animBlend: null,   // v5.43: Rive-style states
      x: starts[pi].x, y: starts[pi].y, flip: false, away: false,
      pauseUntil: 0, pauseMode: null, pauseStop: -1,   // v5.40: stop pauses
      hazard: !!patrols[pi].hazard });  // v5.12: Melody's hazard patrols
  });
}
function npcTick(dt) {
  const SPEED = 2.4;   // tiles per second
  const now = (typeof performance !== "undefined" && performance.now)
    ? performance.now() : Date.now();
  let moved = false, resting = false;
  // v5.61: her true-form sprite animates (orb-glow frames + hover) — she
  // needs frames even though she never walks a patrol loop.
  const melodyLive = npcs.some(n => n.melody);
  npcs.forEach(n => {
    if (!n.loop.length) return;
    // v5.40: stop pauses — the timer runs on the wall clock, so a pause
    // survives a slept tab and he walks on when it ends. Tapping him
    // mid-pause never touches the timer.
    if (n.pauseUntil) {
      if (now < n.pauseUntil) { if (n.pauseMode === "sleep") resting = true; return; }
      n.pauseUntil = 0; n.pauseMode = null;   // timer done — walk on
      setNpcState(n, "walk", now);            // v5.43: back to the Walk state
    }
    let rem = dt * SPEED, guard = 0;
    while (rem > 0 && guard++ < 10) {
      const t = n.loop[n.seg];
      const dx = t[0] - n.x, dy = t[1] - n.y;
      const d = Math.hypot(dx, dy);
      if (d < 1e-6) { n.seg = (n.seg + 1) % n.loop.length; continue; }
      if (Math.abs(dx) > 1e-3) n.flip = dx < 0;
      // v3.4: walking away from the camera (up-screen) -> back-of-the-hood
      if (Math.abs(dx) > 1e-3 || Math.abs(dy) > 1e-3)
        n.away = Math.abs(dy) > Math.abs(dx) && dy < 0;
      const step = Math.min(d, rem);
      const arrived = n.seg;
      n.x += dx / d * step; n.y += dy / d * step; rem -= step; moved = true;
      if (step >= d - 1e-9) {
        n.seg = (n.seg + 1) % n.loop.length;
        // v5.40: just reached loop cell `arrived` — a route stop with a timer?
        const si = n.stopAt ? n.stopAt[arrived] : null;
        const pz = (si != null && n.pauses) ? n.pauses[si] : null;
        if (pz && pz.secs > 0) {
          n.pauseUntil = now + pz.secs * 1000;
          n.pauseMode = pz.mode === "sleep" ? "sleep" : "stand";
          n.pauseStop = si;
          // v5.43: the stop triggers an animation state — sleep pause ->
          // Sleep state, standing pause -> Idle, or the stop's own pick.
          setNpcState(n, npcAnimStateFor(pz), now);
          break;   // he rests here — leftover movement is dropped, no sliding
        }
      }
    }
  });
  if (moved) queueRender();   // v5.3: batched with the frame
  else if (resting) queueRender();   // v5.40: the 💤 bob needs frames too
  else if (melodyLive && typeof melodySpriteReady === "function" && melodySpriteReady()) queueRender();   // v5.61: her glow + hover
}
function drawNpc(n) {
  // v5.43: the walker's current animation state picks his frame + motion
  // v5.61.0: the rig resolves action+direction — facing follows movement.
  const st = n.animState || "walk";
  const dir = rigDirFor(n);
  const im = n.away ? npcSilhouette(n.tile_id) : rigTileImage(n.tile_id, st, dir);
  const px = n.x * tilePx, py = n.y * tilePx;   // v5.50: up early — her marker needs it too
  // v5.50: Melody's marker — purple glow ring, 💜 overhead, her name on a
  // pill. Drawn even when her body tile is missing: she's herself regardless.
  if (n.melody) {
    const cx = px + tilePx / 2;
    ctx.save();
    ctx.strokeStyle = "rgba(190,120,255,0.9)";
    ctx.lineWidth = Math.max(2, tilePx / 16);
    ctx.beginPath(); ctx.arc(cx, py + tilePx / 2, tilePx * 0.46, 0, Math.PI * 2); ctx.stroke();
    ctx.font = "bold " + Math.round(tilePx * 0.40) + "px sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("💜", cx, py - tilePx * 0.16);
    const fs = Math.max(10, Math.round(tilePx * 0.24));
    ctx.font = fs + "px sans-serif";
    const w = ctx.measureText("Melody").width;
    const by = py - tilePx * 0.16 - tilePx * 0.22 - fs;
    ctx.fillStyle = "rgba(30,16,54,0.88)";
    ctx.fillRect(cx - w / 2 - 4, by, w + 8, fs + 6);
    ctx.fillStyle = "#e3c6ff";
    ctx.fillText("Melody", cx, by + fs / 2 + 3);
    ctx.restore();
  }
  // v5.61: her true form on the map — animated sprite (orb-glow frames +
  // gentle hover), never a borrowed tile. Falls back to the old body tile
  // only while her art is still arriving.
  if (n.melody && melodySpriteReady()) {
    // v5.61: rig-aware timing — her walk cycle runs faster than idle.
    let frameMs = 280;
    try {
      const rig = n.rig;
      const acts = rig && rig.actions;
      const act = acts && (acts[st] || acts[rig.default_action]);
      const clip = act && (act.down || act[rig.default_direction]);
      if (clip && clip.frame_ms) frameMs = Math.max(40, Math.min(2000, clip.frame_ms));
    } catch (e) {}
    const fr = melodySpriteFrames[Math.floor(Date.now() / frameMs) % 4];
    const sw2 = tilePx * 1.15, sh2 = sw2 * (fr.naturalHeight / fr.naturalWidth);
    const bob = Math.sin(Date.now() / 650) * tilePx * 0.05;
    const dx2 = px + (tilePx - sw2) / 2, dy2 = py + tilePx - sh2 + bob;
    ctx.fillStyle = "rgba(0,0,0,0.30)";
    ctx.beginPath();
    ctx.ellipse(px + tilePx / 2, py + tilePx * 0.92, tilePx * 0.30, tilePx * 0.11, 0, 0, Math.PI * 2);
    ctx.fill();
    const aura = ctx.createRadialGradient(px + tilePx / 2, py + tilePx / 2, 2,
      px + tilePx / 2, py + tilePx / 2, tilePx * 0.9);
    aura.addColorStop(0, "rgba(166,120,255,0.20)");
    aura.addColorStop(1, "rgba(166,120,255,0)");
    ctx.fillStyle = aura;
    ctx.fillRect(px - tilePx * 0.4, py - tilePx * 0.4, tilePx * 1.8, tilePx * 1.8);
    ctx.drawImage(fr, dx2, dy2, sw2, sh2);
    // her ring sits above the sprite — the tall figure would hide it
    ctx.strokeStyle = "rgba(190,120,255,0.9)";
    ctx.lineWidth = Math.max(2, tilePx / 16);
    ctx.beginPath();
    ctx.arc(px + tilePx / 2, py + tilePx / 2, tilePx * 0.46, 0, Math.PI * 2);
    ctx.stroke();
    // v5.61: her speech bubble — from /api/melody/player/say, expires in 30s
    if (n.say) {
      const cx = px + tilePx / 2;
      const fs = Math.max(11, Math.round(tilePx * 0.28));
      ctx.font = fs + "px sans-serif";
      const lines = String(n.say).split("\n").slice(0, 3);
      let maxW = 0;
      lines.forEach(l => { maxW = Math.max(maxW, ctx.measureText(l).width); });
      const bw = maxW + 16, bh = lines.length * (fs + 4) + 12;
      const bx = Math.max(4, Math.min(cx - bw / 2, ctx.canvas.width - bw - 4));
      const byy = py - bh - tilePx * 0.55;
      ctx.fillStyle = "rgba(255,255,255,0.95)";
      ctx.strokeStyle = "rgba(190,120,255,0.9)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, byy, bw, bh, 8);
      else ctx.rect(bx, byy, bw, bh);
      ctx.fill(); ctx.stroke();
      // tail
      ctx.beginPath();
      ctx.moveTo(cx - 6, byy + bh); ctx.lineTo(cx + 6, byy + bh);
      ctx.lineTo(cx, byy + bh + 8); ctx.closePath();
      ctx.fillStyle = "rgba(255,255,255,0.95)"; ctx.fill();
      ctx.fillStyle = "#2a1a3e";
      ctx.textAlign = "center"; ctx.textBaseline = "top";
      lines.forEach((l, i) => {
        ctx.fillText(l, bx + bw / 2, byy + 6 + i * (fs + 4));
      });
    }
    return;
  }
  if (!im) return;
  const sz = n.size || 1.0;   // v5.29: walkers keep their build size
  const dw = tilePx * sz, dh = tilePx * sz;
  const dx = px + (tilePx - dw) / 2, dy = py + tilePx - dh;
  ctx.fillStyle = "rgba(0,0,0,0.30)";
  ctx.beginPath();
  ctx.ellipse(px + tilePx / 2, py + tilePx * 0.88, tilePx * 0.34 * sz, tilePx * 0.13 * sz, 0, 0, Math.PI * 2);
  ctx.fill();
  const nowD = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
  if (!n.away && n.flip) {   // walking left — mirror him (no flip needed for a back view)
    ctx.save(); ctx.translate(dx + dw, dy); ctx.scale(-1, 1);
    drawFxTile(ctx, n.tile_id, im, 0, 0, dw, dh, nowD, st, n.animBlend); ctx.restore();
  } else {
    drawFxTile(ctx, n.tile_id, im, dx, dy, dw, dh, nowD, st, n.animBlend);
  }
  if (n.hazard) {   // v5.12: Melody's challengers wear a red ring
    ctx.strokeStyle = "rgba(255,90,90,0.95)"; ctx.lineWidth = Math.max(2, tilePx / 16);
    ctx.beginPath(); ctx.arc(px + tilePx / 2, py + tilePx / 2, tilePx * 0.44, 0, Math.PI * 2); ctx.stroke();
  }
  if (n.pauseMode === "sleep") {   // v5.40: a sleeping walker dreams out loud
    const bob = Math.sin(Date.now() / 550) * tilePx * 0.07;
    ctx.font = "bold " + Math.round(tilePx * 0.42) + "px sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("💤", px + tilePx / 2, py - tilePx * 0.12 + bob);
  }
}
// v3.4: the "silo" trick — a back view faked from the front picture.
// v4.4: the old near-black fill read as a roaming blob on real art — now the
// sprite just sinks into shadow, so the walker stays recognizable.
const silCache = {};
function npcSilhouette(tile_id) {
  const im = tileFrameImage(tile_id);
  if (!im) return null;
  const t = customById[tile_id];
  const key = tile_id + ":shade2:" + (t ? frameIdx(t) : 0);
  if (silCache[key]) return silCache[key];
  const c = document.createElement("canvas");
  c.width = im.naturalWidth || 48; c.height = im.naturalHeight || 48;
  const g = c.getContext("2d");
  g.imageSmoothingEnabled = false;
  g.drawImage(im, 0, 0);
  g.globalCompositeOperation = "source-atop";
  g.fillStyle = "rgba(8,8,18,0.62)";
  g.fillRect(0, 0, c.width, c.height);
  silCache[key] = c;
  return c;
}
// ---- v5.40: patrol stop pauses — pause-to-interact --------------------------
// A walker resting at a stop is catchable: walk up (or tap him while
// adjacent) and he says hello — his set-text, his mentor line, or just a
// mumble. Per-run memory, like the server's _rule_shown: one hello per
// stop-visit. The anchor cell stays the server's territory (its rules fire
// on the object layer), so the client only speaks for pauses away from home.
// v5.43: the stop list the pause editor sends — preserves secs, mode, and
// the per-stop animation state (extractable for tests).
function pauseListFor(p) {
  return p.points.map((_, j) => {
    const e = (p.pauses && p.pauses[j]) || {};
    const rec = { secs: Math.max(0, e.secs | 0),
                  mode: e.mode === "sleep" ? "sleep" : "stand" };
    if (e.state && ANIM_STATES.indexOf(e.state) >= 0) rec.state = e.state;
    return rec;
  });
}
let walkerShown = new Set();
function walkerNear(x, y) {
  return npcs.filter(n => n.pauseUntil &&
    !(n.ax != null && Math.round(n.x) === n.ax && Math.round(n.y) === n.ay) &&
    Math.max(Math.abs(n.x - x), Math.abs(n.y - y)) <= 1);
}
function fireWalkerInteract(n) {
  const key = n.pi + ":" + n.pauseStop;
  if (walkerShown.has(key)) return;
  walkerShown.add(key);
  if (n.interactive === false) return;   // quiet things are scenery
  const nm = n.nm || tileLabel(n.tile_id);
  const said = gameRules.find(r => r.kind === "message" && r.tile === n.tile_id);
  if (n.role === "mentor") {
    const line = (said && said.text) || "Walk soft, and keep your torch lit.";
    toast("🛡 " + nm + ": \u201c" + line + "\u201d");
  } else if (said) {
    toast("💬 " + (said.text || "He nods at you."));
  } else {
    Sfx.mumble();   // nothing scripted — he just says hello
  }
}
// ---- v5.50: Melody walks into the dungeon --------------------------------
// She becomes a character in Play mode: she spawns on the nearest walkable
// tile to your spawn and waits there (no patrol — she's waiting for YOU).
// Walk up and talk to her — the 💬 chip, tapping her, or the 💜 FAB all open
// the same dock. Chat-only in the world: Law 18 holds, she never touches
// the map from play mode, and pockets have their own cast (she stays home).
let melodyNpc = null, melodyGreeted = false, melodyHomeMap = null;

// v5.61: Melody's true form — her confirmed portrait + animated map sprite,
// derived from her own true-form art (platinum hair, knowledge-orb, dark
// circuit-woven gown). EXCLUSIVITY LOCK: these assets are never tiles. They
// live outside every tile registry, and melodyLockTiles() strips them from
// the palette, sprite list, and custom tiles if they ever show up there —
// so her design can never be picked from the palette or spawned by players.
const MELODY_TRUEFORM_PREFIX = "melody_trueform_";
const MELODY_TRUEFORM_FILES = ["melody_trueform_portrait.png",
  "melody_trueform_f0.png", "melody_trueform_f1.png",
  "melody_trueform_f2.png", "melody_trueform_f3.png"];
function melodyLockedAsset(name) {
  return typeof name === "string" &&
    name.toLowerCase().indexOf(MELODY_TRUEFORM_PREFIX) === 0;
}
function melodyLockTiles(tiles) {
  return (tiles || []).filter(t => !melodyLockedAsset(t.name) &&
    !melodyLockedAsset(t.id) && !melodyLockedAsset(t.art));
}
// her animated map sprite — 4 orb-glow frames, cycled at draw time
const melodySpriteFrames = [];
MELODY_TRUEFORM_FILES.slice(1).forEach(f => {
  const im = new Image();
  im.src = "/api/melody-trueform/" + f;
  melodySpriteFrames.push(im);
});
function melodySpriteReady() {
  return melodySpriteFrames.length === 4 &&
    melodySpriteFrames.every(im => im.complete && im.naturalWidth > 0);
}
// v5.61: Melody as player — poll her server-side position/speech so moves
// and say bubbles appear live in the editor. 5s cadence, cheap.
let _melodyPollT = null;
function melodyPlayerPollStart() {
  if (_melodyPollT) return;
  _melodyPollT = setInterval(async () => {
    try {
      const r = await api("/api/melody/player/position").catch(() => null);
      if (!r || !r.ok) return;
      let n = (typeof npcsReal !== "undefined")
        ? npcsReal.find(x => x.id === "melody_prime") : null;
      let changed = false;
      if (!n) {
        // she isn't in this map's list yet — reload to pick her up
        if (typeof loadNpcs === "function") { await loadNpcs().catch(() => {}); }
        return;
      }
      if (n.x !== r.x || n.y !== r.y) { n.x = r.x; n.y = r.y; changed = true; }
      const say = r.say || null;
      if ((n.say || null) !== say) { n.say = say; changed = true; }
      if (changed && typeof queueRender === "function") queueRender();
    } catch (e) {}
  }, 5000);
}

function melodyBodyTile() {
  // what she looks like standing there — a tile with "melody" in its name
  // wins (draw her own tile and she wears it), else another character from
  // the map, else your own hero tile; the 💜 + nameplate carry her regardless
  try {
    for (const id in customById) {
      const t = customById[id];
      if (t && /melody/i.test(t.name || "")) return t.id;
    }
  } catch (_) {}
  const other = flagHeroes().find(h => h.tid !== playHeroTid);
  if (other) return other.tid;
  return playHeroTid;
}

async function spawnMelodyNpc() {
  melodyNpc = null;
  $("mel-talk").hidden = true;
  if (!hero) return;
  const r = await api("/api/play/melody_spot",
    { x: Math.round(hero.x), y: Math.round(hero.y) }).catch(() => null);
  const spot = r && r.ok && r.spot;
  if (!spot) return;   // walled in — she sits this run out
  melodyNpc = { melody: true, tile_id: melodyBodyTile(),
    x: spot[0], y: spot[1], loop: [], seg: 0, size: 1.0,
    nm: "Melody", interactive: true };
  npcs.push(melodyNpc);
  queueRender();
  melodyProximity();   // she may have spawned within earshot
}

function melodyProximity() {
  const chip = $("mel-talk");
  if (!playMode || !melodyNpc || !hero) { chip.hidden = true; return; }
  const near = Math.max(Math.abs(melodyNpc.x - hero.x),
                        Math.abs(melodyNpc.y - hero.y)) <= 2;
  chip.hidden = !near;
  if (near && !melodyGreeted) {
    melodyGreeted = true;
    toast("💜 Melody: “There you are! Tap me, or the 💬 button, to talk.”");
  }
}

// v5.50: the one way her dock opens — the FAB, the talk chip, and tapping
// her in the world all come through here
function openMelDock() {
  const dock = $("melody-dock");
  dock.hidden = false;
  MELODY.open = true;
  melTtsUnlock();  // v5.29.1: real tap — prime her voice (iOS needs this first)
  // v5.29.1: on touch screens don't yank the keyboard up — the tap already
  // opened the panel, and iOS can shove a bottom-fixed panel behind the keyboard
  if (!matchMedia("(pointer: coarse)").matches) $("melody-input").focus();
}

// v5.40: pause timer labels — 3s, 10s, 30s, 1m, 2m, 5m
function fmtPauseSecs(s) {
  s = +s || 0;
  if (s < 60) return s + "s";
  const m = s / 60;
  return (m % 1 ? m.toFixed(1) : m) + "m";
}

// ---- palette ---------------------------------------------------------------
const BIOME_ORDER = ["dungeon", "grassland", "desert", "arctic", "forest", "ocean"];
function biomeOf(name) {
  for (const b of BIOME_ORDER) if (name.startsWith(b + "_")) return b;
  return "core";
}
function shortName(name) {
  const b = biomeOf(name);
  return b === "core" ? name : name.slice(b.length + 1);
}
// v3.1: one helper for picking a brush — remembers it per layer
function selectTile(id) {
  if (scatterArming && brushTool === "scatter") { addScatterTile(id); return; }  // v5.45: building the mix
  disarmMeaning(true);   // v5.46: a concrete tile wins over a meaning brush
  renderSemDock();
  selTile = id; selByLayer[layer] = id;
  if (brushTool === "erase") setBrushTool(lastBrush);   // v5.45: picking a tile rests the eraser
  buildPalette();
  refreshTraitsMorph();   // v5.35: Phase 2 — the tools tray morphs
}
function defaultBrush(l) {
  // v5.23.3: never silently select an object/hero brush.
  // v5.25: the Characters tab is object-like — same rule.
  // v5.26: the Tiles tab is art tiles now — same rule. Only the Colors
  // tab gets an automatic brush (the theme's ground color).
  if (l === "objects" || l === "characters" || l === "tiles") return null;
  const th = palette.find(t => biomeOf(t.name) === currentTheme);
  return th ? th.id : (palette.length ? palette[0].id : null);
}
function updatePaletteProbe() {
  const box = $("palette-probe");
  if (!box) return;
  // v5.26: the probe watches the flat-color swatches — they live on the
  // Colors tab now.
  if (layer !== "colors") { box.style.display = "none"; box.innerHTML = ""; return; }
  const chip = document.querySelector('#paint-strip .sw.sel .chip');
  const t = palette.find(x => x.id === selTile);
  if (!chip || !t) { box.style.display = "none"; box.innerHTML = ""; return; }
  const want = t.color || "(missing)";
  const data = chip.dataset.color || "(none)";
  const inline = chip.style.backgroundColor || "(none)";
  const computed = getComputedStyle(chip).backgroundColor || "(none)";
  box.style.display = "block";
  box.innerHTML = 'probe ' + esc(shortName(t.name)) +
    ': want <code>' + esc(want) + '</code> · data <code>' + esc(data) +
    '</code> · inline <code>' + esc(inline) + '</code> · css <code>' +
    esc(computed) + '</code>';
}
// ---- v5.25: subcategory filters -------------------------------------------
// Minecraft-style separation: tiles → walls/floors/doors/roofs/materials/
// natural, objects → furniture/containers/props/lighting, and characters,
// animals & creatures get their own menu. Chips are built from the data on
// hand — an empty group never renders a chip (Law 11: no dead buttons).
// v5.29: Law 15 — the SERVER owns the one routing table, served at
// /api/taxonomy. The copies below are only the boot fallback (old server,
// dead server); loadTaxonomy() replaces them with the live table at boot,
// so chips, labels and tab routing can never drift apart again.
let SUBCAT_ORDER = {
  tiles: ["walls", "floors", "doors", "roofs", "materials", "natural"],
  objects: ["weapons", "furniture", "containers", "props", "lighting"],  // v5.35: weapons leads
  characters: ["characters", "animals", "creatures"],
};
let SUBCAT_TABS = { walls: "tiles", floors: "tiles", doors: "tiles",
  roofs: "tiles", materials: "tiles", natural: "tiles",
  weapons: "objects",  // v5.35: Phase 2
  furniture: "objects", containers: "objects", props: "objects",
  lighting: "objects", other: "objects",
  characters: "characters", animals: "characters", creatures: "characters" };
let SUBCAT_LABEL = { walls: "Walls", floors: "Floors", doors: "Doors",
  roofs: "Roofs", materials: "Materials", natural: "Natural",
  weapons: "Weapons",  // v5.35: Phase 2
  furniture: "Furniture", containers: "Containers", props: "Props",
  lighting: "Lighting", characters: "Characters", animals: "Animals",
  creatures: "Creatures", other: "Other" };
async function loadTaxonomy() {
  try {
    const r = await api("/api/taxonomy");
    const t = r && r.taxonomy;
    if (t && t.tabs && t.order && t.labels) {
      SUBCAT_TABS = t.tabs; SUBCAT_ORDER = t.order; SUBCAT_LABEL = t.labels;
    }
  } catch (e) { /* fallback tables above stay in force */ }
}
function tabOf(t) { return t.tab || SUBCAT_TABS[subOf(t)] || "objects"; }
const isCharSub = s => (SUBCAT_ORDER.characters || []).includes(s);
const subFilter = { tiles: "all", objects: "all", characters: "all" };  // per-tab memory
let customTabKey = "objects";   // v5.25: which tab buildCustomTiles filters for
const subOf = t => t.subcategory || "other";
function subMatch(tabKey, sub) {
  const f = subFilter[tabKey];
  if (f === "all") return true;
  if (f === "other") return !SUBCAT_ORDER[tabKey].includes(sub);
  return sub === f;
}
let missingArtCount = 0;   // v5.25: customs whose PNGs never reached this phone
function renderSubChips(tabKey, items) {
  const row = $("subcat-row"); row.innerHTML = "";
  const counts = {};
  items.forEach(t => { const s = subOf(t); counts[s] = (counts[s] || 0) + 1; });
  const groups = SUBCAT_ORDER[tabKey].filter(s => counts[s]);
  if (Object.keys(counts).some(s => !SUBCAT_ORDER[tabKey].includes(s))) groups.push("other");
  if (!groups.length) { row.style.display = "none"; return; }
  row.style.display = "flex";
  const mk = (val, label) => {
    const b = document.createElement("button");
    b.className = "subcat-chip" + (subFilter[tabKey] === val ? " on" : "");
    b.textContent = label;
    b.onclick = () => { subFilter[tabKey] = val; buildPalette(); };
    row.appendChild(b);
  };
  mk("all", "All");
  groups.forEach(s => mk(s, (SUBCAT_LABEL[s] || s) + " (" + counts[s] + ")"));
  // v5.25: the honest count — tiles whose art never reached this phone.
  // Menu → Check for updates → repair fetches them (see the tooltip).
  if (missingArtCount > 0 && tabKey !== "tiles") {
    const w = document.createElement("span");
    w.className = "art-warn";
    w.textContent = "⚠ " + missingArtCount + " missing art";
    w.title = "those tiles' image files never arrived on this phone — Menu → Check for updates → repair fetches them";
    row.appendChild(w);
  }
}
function buildPalette() {
  colorOf = {};
  palette.forEach(t => colorOf[t.id] = t.color);
  const box = $("paint-strip"); box.innerHTML = "";
  packWin = null;   // v5.3: strip rebuilt — drop any virtualized pack window
  // v5.1: one elongated strip — everything paintable for this layer.
  // The WHOLE swatch taps (no more tiny-target hunting on phones).
  const sw = (sel, title, inner, onclick) => {
    const d = document.createElement("div");
    d.className = "sw" + (sel ? " sel" : "");
    d.title = title;
    if (typeof inner === "string") d.innerHTML = inner;
    else if (inner) d.appendChild(inner);
    d.onclick = onclick;
    box.appendChild(d);
    return d;
  };
  if (layer === "collision") {
    box.style.display = "none";
    $("subcat-row").style.display = "none";   // v5.25: no chips on this tab
    $("collide-palette").style.display = "block";
    updatePaletteProbe();
    return;
  }
  box.style.display = "grid";
  box.classList.toggle("editing", customEditMode);
  $("collide-palette").style.display = "none";
  if (layer === "tiles") {
    // v5.26: the Tiles tab is ART tiles now — customs whose subcategory is
    // tile-like (walls/floors/doors/…). A floor is a floor: it lives here
    // under the Floors chip, not in Objects. The strip reuses the pack
    // groups + windowing, so the 6k Utumno pack stays usable here too.
    // Flat colors moved to the Colors tab.
    customTabKey = "tiles";
    renderSubChips("tiles", customTiles.filter(t => tabOf(t) === "tiles"));
    buildCustomTiles();
  } else if (layer === "colors") {
    // v5.26: straight colors — the old Tiles-tab content, no chips.
    // v3.1: theme-aware colors — a dungeon map shows dungeon colors only.
    // Same-color tiles collapse into one swatch.
    $("subcat-row").style.display = "none";   // v5.26: no chips on this tab
    const seen = new Set();
    palette.filter(t => {
      if (biomeOf(t.name) !== currentTheme) return false;
      if (seen.has(t.color)) return false;
      seen.add(t.color);
      return true;
    }).forEach(t => {
      const frag = document.createDocumentFragment();
      const chip = document.createElement("div");
      chip.className = "chip";
      chip.dataset.color = t.color || "";
      chip.style.backgroundColor = t.color || "#000";
      const lbl = document.createElement("div");
      lbl.className = "lbl";
      lbl.textContent = t.display || shortName(t.name);
      frag.append(chip, lbl);
      sw(t.id === selTile, (t.display || t.name) + " (#" + t.id + ")",
         frag,
         () => selectTile(t.id));
    });
  } else {
    // v5.25: the Objects tab, or the Characters tab — characters, animals
    // & creatures get their own menu. Both paint onto the objects layer.
    // v5.26: customs are routed by their ONE home tab — tile-like customs
    // (walls/floors/…) no longer leak into Objects; they live in Tiles.
    const charTab = layer === "characters";
    const tabKey = charTab ? "characters" : "objects";
    const sprites = spriteTiles.filter(t => t.type !== "custom")
      .filter(t => charTab === isCharSub(subOf(t)));
    const customs = customTiles.filter(t => tabOf(t) === tabKey);
    renderSubChips(tabKey, sprites.concat(customs));
    customTabKey = tabKey;   // v5.25: buildCustomTiles filters on this too
    sprites.filter(t => subMatch(tabKey, subOf(t))).forEach(t => {
      // v5.29: flavor chip — the palette names the tile's kind at a glance
      const fchip = t.flavor
        ? '<div class="fchip" title="' + (t.flavor === "world" ? "world — natural" : "decor — made") + '">' +
          (t.flavor === "world" ? "🌿" : "🏛") + "</div>"
        : "";
      sw(t.id === selTile, (t.display || t.name) + " (#" + t.id + " · " + t.type + ")" +
         (t.flavor ? " · " + t.flavor : ""),
         fchip +
         '<div class="chip"><img src="/api/thumb/' + t.id + '" alt="" onerror="thumbImgFail(this)"></div>' +
         '<div class="lbl">' + esc(t.display || t.name) + "</div>",
         () => selectTile(t.id));
    });
    buildCustomTiles();   // v5.1: customs join the same strip
  }
  requestAnimationFrame(updatePaletteProbe);
  previewTick(true);   // v5.37: the tray preview follows the brush
  if (animMode === "advanced" && animViewOpen()) loadAnimTarget();   // v5.47: the animation panel lives in the sheet
}

// ---- v3.0: custom imported tiles + animator --------------------------------
// v5.2: frames load lazily — only tiles that actually get rendered (a strip
// swatch, a map cell, the selected card) ever fetch their /api/thumb images.
// A 6k-tile pack would otherwise fire 6k requests on every page load.
// v5.25: thumbnail failure tracking — a tile whose art never arrived used
// to paint a permanently blank swatch with no way to tell it was broken.
const thumbFailed = {};   // tile id -> true once its thumbnail 404'd
// v5.29: a transient thumbnail miss (e.g. a 404 during a server vault
// switch) used to condemn the tile for the whole session — the dead Image
// objects were cached forever and every swatch painted "?" from then on.
// Now a failed tile may retry its fetch (backed off), so the next palette
// rebuild heals it instead of memorializing the glitch.
const thumbRetryAt = {};  // tile id -> performance.now() when a retry is allowed
const THUMB_RETRY_MS = 15000;
function paintThumbPlaceholder(c) {
  // the honest placeholder: missing art shows as "?", never blank.
  c.clearRect(0, 0, 48, 48);
  c.fillStyle = "#3a2b2b"; c.fillRect(0, 0, 48, 48);
  c.strokeStyle = "#8a5a5a"; c.lineWidth = 2; c.strokeRect(2, 2, 44, 44);
  c.fillStyle = "#c98"; c.font = "bold 28px sans-serif";
  c.textAlign = "center"; c.textBaseline = "middle";
  c.fillText("?", 24, 26);
}
function thumbImgFail(img) {
  // v5.25: <img> chips (objects tab) get the same honest placeholder.
  img.style.display = "none";
  const chip = img.parentElement;
  if (chip && !chip.querySelector(".thumb-q")) {
    const q = document.createElement("div");
    q.className = "thumb-q"; q.textContent = "?";
    q.title = "thumbnail missing — Menu → Check for updates → repair fetches the art";
    chip.appendChild(q);
  }
}
function ensureFrames(t) {
  let fr = customFrames[t.id];
  if (fr && thumbFailed[t.id] && (thumbRetryAt[t.id] || 0) <= performance.now()) {
    // the cached Images are permanently errored — drop them and fetch
    // again; onload repaints the swatch, the sel card, and the base layer.
    fr = null; customFrames[t.id] = null;
    thumbRetryAt[t.id] = performance.now() + THUMB_RETRY_MS;
  }
  if (!fr) {
    fr = [];
    for (let i = 0; i < (t.frames || 0); i++) {
      const im = new Image();
      // v4.7: the tray chip is a still — frame 0 paints it once it arrives
      im.onload = () => { markBaseDirty(); render(); renderSelCard();   // v5.3: a newly-arrived tile image invalidates the cached base layer
        paintSwatch(document.querySelector('#paint-strip canvas[data-tid="' + t.id + '"]'), t.id); };
      im.onerror = () => { thumbFailed[t.id] = true;
        paintSwatch(document.querySelector('#paint-strip canvas[data-tid="' + t.id + '"]'), t.id); };
      im.src = "/api/thumb/" + t.id + "?frame=" + i;
      fr.push(im);
    }
    customFrames[t.id] = fr;
  }
  return fr;
}
async function loadCustomTiles() {
  const r = await api("/api/custom-tiles");
  customTiles = melodyLockTiles(r.tiles);   // v5.61: exclusivity lock
  customById = {}; customFrames = {};
  // v5.29: a fresh registry fetch clears the failure ledger too — art that
  // arrived since the last load gets its thumbnails back instead of a "?".
  for (const k in thumbFailed) delete thumbFailed[k];
  for (const t of customTiles) customById[t.id] = t;
  // v5.25: the honest count — registry entries whose PNGs never arrived.
  missingArtCount = customTiles.filter(t => !t.art).length;
  buildCustomTiles();
}
function buildCustomTiles() {
  // v5.2: strip search + collapsible pack groups. Packs over 300 tiles start
  // collapsed so the strip stays usable; search matches across everything.
  const box = $("paint-strip");
  box.innerHTML = "";
  packWin = null;   // v5.3: any rebuild drops the virtualized pack window
  const q = stripQuery.trim().toLowerCase();
  const match = t => !q || t.name.toLowerCase().includes(q);
  // v5.25: the strip follows the active tab — the Characters tab shows only
  // characters, animals & creatures, the Objects tab shows everything else, and the
  // subcategory chips filter both.
  // v5.26: hardened — a custom appears on exactly ONE tab, its home tab
  // (floors in Tiles, not Objects). tabOf() falls back to the local table
  // for payloads that predate t.tab.
  const charOnly = customTabKey === "characters";
  const vis = t => match(t) && subMatch(customTabKey, subOf(t)) &&
                   tabOf(t) === customTabKey;
  const groups = [["shared", "SHARED"], ["local", "DEVICE"]];
  const nonEmpty = groups.filter(([s]) => customTiles.some(t => (t.scope || "local") === s && vis(t)));
  const showLabels = nonEmpty.length > 1;
  for (const [scope, label] of nonEmpty) {
    if (showLabels) {
      const h = document.createElement("div");
      h.className = "strip-label"; h.textContent = label;
      box.appendChild(h);
    }
    const tiles = customTiles.filter(t => (t.scope || "local") === scope && vis(t));
    let i = 0;
    while (i < tiles.length) {
      const t = tiles[i];
      const pk = (!q && t.pack) || null;
      if (!pk) { box.appendChild(customSwatch(t)); i++; continue; }
      let j = i;
      while (j < tiles.length && tiles[j].pack === pk) j++;
      const members = tiles.slice(i, j);
      if (packCollapsed[pk] === undefined) packCollapsed[pk] = members.length > 300;
      const collapsed = packCollapsed[pk];
      const h = document.createElement("div");
      h.className = "strip-label pack-head";
      h.textContent = (collapsed ? "▸ " : "▾ ") + pk.toUpperCase() + " (" + members.length + ")";
      h.title = "tap to " + (collapsed ? "expand" : "collapse");
      h.onclick = () => { packCollapsed[pk] = !packCollapsed[pk]; buildCustomTiles(); };
      box.appendChild(h);
      if (!collapsed) {
        // v5.3: big expanded packs render windowed — only the swatches near
        // the visible scroll area get DOM nodes, not all 6k.
        if (members.length > 300) mountPackWindow(box, pk, members);
        else for (const m of members) box.appendChild(customSwatch(m));
      }
      i = j;
    }
  }
  const n = box.querySelectorAll(".sw").length;
  const srow = $("strip-search-row");
  if (srow) srow.style.display = customTiles.length ? "" : "none";
  if (q && !n) {
    const h = document.createElement("div");
    h.className = "strip-label"; h.textContent = "no tiles match “" + stripQuery.trim() + "”";
    box.appendChild(h);
  }
}
// v5.2: strip search state + pack collapse state
let stripQuery = "";
const packCollapsed = {};
// v5.23.2: windowed pack rendering, vertical edition — an expanded 6k-tile
// pack only mounts the swatches near the visible scroll rows (+overscan),
// so the grid never holds 6k DOM nodes at once.
const PACK_COL_W = 84;      // 76px column + 8px gap
const PACK_ROW_H = 96;      // swatch height + gap (48px art + labels + padding)
const PACK_OVERSCAN_ROWS = 4;
let packWin = null;         // {pk, members, el} | null
function packCols() {
  return Math.max(1, Math.floor(($("paint-strip").clientWidth + 8) / PACK_COL_W));
}
function mountPackWindow(box, pk, members) {
  const el = document.createElement("div");
  el.className = "pack-window";
  const cols = packCols();
  el._cols = cols;
  el.style.height = (Math.ceil(members.length / cols) * PACK_ROW_H) + "px";
  box.appendChild(el);
  packWin = { pk, members, el };
  paintPackWindow();
}
function paintPackWindow() {
  if (!packWin) return;
  const tray = $("sheet-view-tiles") || $("tray-left");   // v5.47: the palette lives in the sheet now
  const { members, el } = packWin;
  let cols = el._cols || packCols();
  const nowCols = packCols();
  if (nowCols !== cols) {   // tray resized (rotation) — re-measure the grid
    cols = el._cols = nowCols;
    el.style.height = (Math.ceil(members.length / cols) * PACK_ROW_H) + "px";
    el._lo = -1;            // force a repaint below
  }
  const viewTop = tray.scrollTop - el.offsetTop;
  const viewBot = viewTop + tray.clientHeight;
  const lo = Math.max(0, (Math.max(0, Math.floor(viewTop / PACK_ROW_H) - PACK_OVERSCAN_ROWS)) * cols);
  const hi = Math.min(members.length, (Math.ceil(viewBot / PACK_ROW_H) + PACK_OVERSCAN_ROWS) * cols);
  if (el._lo === lo && el._hi === hi) return;   // window didn't move — nothing to do
  el._lo = lo; el._hi = hi;
  el.innerHTML = "";
  for (let i = lo; i < hi; i++) {
    const sw = customSwatch(members[i]);
    sw.style.left = ((i % cols) * PACK_COL_W) + "px";
    sw.style.top = (Math.floor(i / cols) * PACK_ROW_H) + "px";
    el.appendChild(sw);
  }
}
function customSwatch(t) {
  ensureFrames(t);   // v5.2: lazy — only rendered swatches fetch thumbnails
  const label = t.display || t.name;   // v5.26: automatic display name
  const d = document.createElement("div");
  d.className = "sw" + (t.id === selTile ? " sel" : "");
  d.title = label + " (" + t.preset + (t.frames > 1 ? ", " + t.frames + " frames" : "") +
            (t.flavor ? ", " + t.flavor : "") + ")";
  // v5.29: flavor chip — world/decor reads at a glance in the strip
  const fchip = t.flavor
    ? '<div class="fchip" title="' + (t.flavor === "world" ? "world — natural" : "decor — made") + '">' +
      (t.flavor === "world" ? "🌿" : "🏛") + "</div>"
    : "";
  d.innerHTML = fchip +
                '<canvas width="48" height="48" data-tid="' + t.id + '"></canvas>' +
                '<div class="lbl">' + esc(label) + '</div>' +
                '<div class="preset-tag">' + esc(t.preset) + '</div>';
  paintSwatch(d.querySelector("canvas"), t.id);   // v4.7: still chip, painted now if loaded
  d.onclick = () => {
    if (customEditMode) openTileEditor(t.id);   // v3.3: tile manager
    else selectTile(t.id);
  };
  return d;
}

// ---- v5.1: the selected one — his card, his name, his jobs -----------------
// Per-instance names ("Grub", not just "goblin #70"), keyed by "x,y".
let objectNames = {};
let selectedInstance = null;  // {x, y} — the placed character being managed
let renaming = false;

async function loadNames() {
  try { const r = await api("/api/object-names"); objectNames = r.names || {}; }
  catch (e) { objectNames = {}; }
}
function instanceName(x, y) { return objectNames[x + "," + y] || null; }

// v5.1: the card's thumbnail — any tile id, custom or built-in.
function paintSelThumb(tid) {
  const cv = $("sel-canvas");
  if (!cv) return;
  const c = cv.getContext("2d");
  c.imageSmoothingEnabled = false;
  c.clearRect(0, 0, 48, 48);
  const im = tileFrameImage(tid);   // v5.2: was tileImage (undefined) — card thumb never painted
  if (im) c.drawImage(im, 0, 0, 48, 48);
}

function renderSelCard() {
  const card = $("sel-card"), empty = $("sel-empty");
  // Drop the selection if he walked away / was removed / undone.
  if (selectedInstance) {
    const sx = selectedInstance.x, sy = selectedInstance.y;
    if (!objects[sy] || objects[sy][sx] == null) selectedInstance = null;
  }
  if (!selectedInstance) { card.hidden = true; empty.hidden = false; return; }
  if (renaming) return;   // don't clobber the inline rename editor
  const x = selectedInstance.x, y = selectedInstance.y;
  const ocell = objects[y][x], tid = objTid(ocell), oa = objA(ocell);
  card.hidden = false; empty.hidden = true;
  paintSelThumb(tid);   // his thumbnail
  const nm = instanceName(x, y);
  const tname = tileLabel(tid);
  const c = customById[tid];
  const isHero = oa.hero || heroTileIds.includes(tid);
  // v5.0 patrols anchor to THIS cell; older ones match by tile.
  const p = patrols.find(pp => (pp.x != null && pp.x === x && pp.y === y) ||
                               (pp.x == null && pp.tile_id === tid));
  $("sel-name").innerHTML = esc(nm || tname) +
    ' <span class="edit-hint">tap to rename</span>';
  // v5.29: the card names what he IS — size, kind, insert role
  const bits = [];
  if (oa.hero) bits.push("⭐ hero");
  if (oa.role !== "none") bits.push(oa.role === "enemy" ? "⚔️ enemy" : "🛡 mentor");
  if (oa.flavor) bits.push(oa.flavor === "world" ? "🌿 world" : "🏛 decor");
  if (!oa.interactive) bits.push("🚫 quiet");
  if (+oa.size !== 1) bits.push("📏 " + (+oa.size).toFixed(2) + "×");
  $("sel-desig").textContent =
    (c ? c.preset : "tile") + " · (" + x + ", " + y + ")" +
    (bits.length ? " · " + bits.join(" · ") : "") +
    (p ? " · 🚶 " + p.points.length + " stops" : "");
  const acts = [];
  acts.push(["sethero", oa.hero ? "⭐ Unset hero" : "⭐ Hero"]);
  acts.push(p ? ["reroute", "🚶 Re-route"] : ["givepatrol", "🚶 Patrol"]);
  if (p) acts.push(["delpatrol", "End patrol"]);
  acts.push(["settext", "💬 Text"]);
  acts.push(["move", moveArmed ? "Cancel move" : "Move"]);
  acts.push(["delobj", "Remove"]);
  const bb = $("sel-btns"); bb.innerHTML = "";
  acts.forEach(([act, label]) => {
    const b = document.createElement("button");
    b.textContent = label;
    if (act === "delobj" || act === "delpatrol") b.className = "danger";
    b.onclick = async () => {
      inspectPos = { x, y };
      const d = (act === "reroute" || act === "delpatrol") && p ? { pid: p.id } : {};
      await inspectAction(act, d);
      if (act === "delobj") selectedInstance = null;
      renderSelCard(); render();
    };
    bb.appendChild(b);
  });
  $("sel-name").onclick = () => renameInstance();
}

function renameInstance() {
  if (!selectedInstance || renaming) return;
  renaming = true;
  const x = selectedInstance.x, y = selectedInstance.y;
  const cur = instanceName(x, y) || "";
  const el = $("sel-name");
  el.innerHTML = "";
  const inp = document.createElement("input");
  inp.value = cur; inp.maxLength = 40;
  inp.placeholder = tileLabel(objTid(objects[y][x]));
  el.appendChild(inp);
  inp.focus(); inp.select();
  let done = false;
  const commit = async (save) => {
    if (done) return; done = true; renaming = false;
    const v = inp.value.trim();
    if (save && v !== cur) {
      const r = await api("/api/object-name", { x, y, name: v });
      if (!r.ok) toast(r.error || "couldn't name him");
      else { await loadNames(); toast(v ? "named “" + v + "”" : "name cleared"); }
    }
    renderSelCard(); render();
  };
  inp.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Enter") commit(true);
    else if (e.key === "Escape") commit(false);
  };
  inp.onblur = () => commit(true);
}
// v4.7: tray chips are stills — the animation lives on the map, not in the tray.
// (This also fixes single-frame customs, whose swatches the old tick never drew.)
function paintSwatch(cv, tid) {
  if (!cv) return;
  const fr = customFrames[tid], im = fr && fr[0];
  const c = cv.getContext("2d");
  if (im && im.complete && im.naturalWidth) {
    c.imageSmoothingEnabled = false;
    c.clearRect(0, 0, 48, 48);
    c.drawImage(im, 0, 0, 48, 48);
  } else if (!im || thumbFailed[tid]) {
    // v5.25: no image (zero frames / 404'd art) paints "?", never blank.
    // A still-loading image keeps its placeholder until onload repaints.
    paintThumbPlaceholder(c);
  }
}
// animator tick: map redraws when an on-map frame actually changed — never
// redraws a 64x64 map for nothing. v4.7: tray chips are stills; the animation
// lives on the map, not in the tray.
let lastAnimSig = "";
setInterval(() => {
  if (document.hidden || touchDrag) return;   // v5.36.1: no redraws mid-drag; the
                                              // stale lastAnimSig re-renders once after
  let sig = "";
  // v5.43: idle-state frames drive the map signature now
  animOnMap.forEach(id => { const t = customById[id]; if (t) sig += stateFrameIdx(t, "idle") + ","; });
  // v5.37: action FX moves on the same tick — a time quantum keeps him dancing
  let fxAct = false;
  fxOnMap.forEach(id => { const t = customById[id];
    if (t && stateParams(t, "idle").act !== "none") fxAct = true; });
  if (fxAct) sig += "a" + Math.floor(performance.now() / 150) + ",";
  if (!playMode) patrols.forEach(p => {   // v3.4: standing NPCs animate too
    const t = customById[p.tile_id];
    if (t && t.frames > 1) sig += "p" + stateFrameIdx(t, "idle") + ",";
  });
  if (!sig) return;
  if (sig !== lastAnimSig) { lastAnimSig = sig; queueRender(); }   // v5.3: batched
}, 150);

// ---- v3.0: image import ------------------------------------------------------
function readFile(f) {
  return new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
}
// v3.1: normalize everything to PNG on-device — iPhone HEIC photos and huge
// camera shots get decoded, capped at 256px, and re-encoded so the server
// always receives a plain PNG it can actually read.
function normalizeImage(dataUrl) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxSide = 256;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const cv = document.createElement("canvas");
        cv.width = w; cv.height = h;
        cv.getContext("2d").drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL("image/png"));
      } catch (_) { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}
// ---- v5.39: automatic background removal on import --------------------------
// Lloyd's rule, in code: automatic when the subject is clear, never a guess
// when it isn't. Corner/edge flood-fill with a conservative tolerance —
// pixel-art-safe (4-connected, so diagonal gaps don't leak). The same
// algorithm and BG_* constants live server-side in melody_agent.py (her
// remove_background tool); keep the three copies in sync.
const BG_TOL = 32;          // per-channel distance still counted as "background"
const BG_ALPHA_MIN = 128;   // below this a pixel is already transparent
const BG_BORDER_MIN = 0.55; // auto needs this much bg-colored border
const BG_FILL_MIN = 0.05;   // below this there's nothing worth removing
const BG_KEEP_MIN = 0.005;  // auto needs this much opaque subject left
// (no raw fill-fraction ceiling on purpose: a small sprite on a big canvas
// legitimately clears 95%+ of its pixels — the guard is the surviving subject)
function bgChDist(a, b) {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}
// px: RGBA bytes (ImageData.data), length w*h*4. Canvas-free — testable in node.
function bgAnalyze(px, w, h) {
  const n = w * h, at = (x, y) => (y * w + x) * 4;
  const corners = [];
  for (const [x, y] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]]) {
    const i = at(x, y);
    if (px[i + 3] >= BG_ALPHA_MIN) corners.push([px[i], px[i + 1], px[i + 2]]);
  }
  const mask = new Uint8Array(n);
  if (corners.length < 2)
    return { confident: false, reason: "no-clear-corners", mask, keptFrac: 0 };
  const bg = [0, 1, 2].map(k =>
    Math.round(corners.reduce((s, c) => s + c[k], 0) / corners.length));
  const cornersAgree = corners.every(c => bgChDist(c, bg) <= BG_TOL);
  let bMatch = 0, bOpq = 0;
  const scan = (x, y) => {
    const i = at(x, y);
    if (px[i + 3] < BG_ALPHA_MIN) return;
    bOpq++;
    if (bgChDist([px[i], px[i + 1], px[i + 2]], bg) <= BG_TOL) bMatch++;
  };
  for (let x = 0; x < w; x++) { scan(x, 0); scan(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { scan(0, y); scan(w - 1, y); }
  const borderFrac = bOpq ? bMatch / bOpq : 0;
  const stack = [];
  const seed = (x, y) => {
    const idx = y * w + x;
    if (mask[idx]) return;
    const i = idx * 4;
    if (px[i + 3] >= BG_ALPHA_MIN &&
        bgChDist([px[i], px[i + 1], px[i + 2]], bg) <= BG_TOL) {
      mask[idx] = 1; stack.push(idx);
    }
  };
  for (let x = 0; x < w; x++) { seed(x, 0); seed(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { seed(0, y); seed(w - 1, y); }
  let filled = 0;
  while (stack.length) {
    const idx = stack.pop(); filled++;
    const x = idx % w, y = (idx / w) | 0;
    if (x > 0) seed(x - 1, y);
    if (x < w - 1) seed(x + 1, y);
    if (y > 0) seed(x, y - 1);
    if (y < h - 1) seed(x, y + 1);
  }
  const fillFrac = filled / n;
  let kept = 0;
  for (let i = 0; i < n; i++)
    if (!mask[i] && px[i * 4 + 3] >= BG_ALPHA_MIN) kept++;
  const keptFrac = kept / n;
  let reason = "ok";
  if (!cornersAgree) reason = "corners-disagree";
  else if (borderFrac < BG_BORDER_MIN) reason = "border-dirty";
  else if (fillFrac < BG_FILL_MIN) reason = "nothing-to-remove";
  else if (keptFrac < BG_KEEP_MIN) reason = "no-subject";
  return { bg, borderFrac, fillFrac, keptFrac, cornersAgree,
           confident: reason === "ok", reason, mask };
}
function bgApply(px, mask) {
  const out = new Uint8ClampedArray(px);
  for (let i = 0; i < mask.length; i++) if (mask[i]) out[i * 4 + 3] = 0;
  return out;
}
function bgDecode(dataUrl) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      try {
        const cv = document.createElement("canvas");
        cv.width = img.naturalWidth; cv.height = img.naturalHeight;
        const cx = cv.getContext("2d", { willReadFrequently: true });
        cx.drawImage(img, 0, 0);
        resolve(cx.getImageData(0, 0, cv.width, cv.height));
      } catch (_) { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}
function bgEncode(px, w, h) {
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  cv.getContext("2d").putImageData(new ImageData(px, w, h), 0, 0);
  return cv.toDataURL("image/png");
}
// The auto pass: confident cuts apply, everything else is left alone.
async function bgAutoCut(dataUrl) {
  const id = await bgDecode(dataUrl);
  if (!id) return { dataUrl, removed: false, reason: "unreadable" };
  const r = bgAnalyze(id.data, id.width, id.height);
  if (!r.confident) return { dataUrl, removed: false, reason: r.reason };
  return { dataUrl: bgEncode(bgApply(id.data, r.mask), id.width, id.height),
           removed: true, reason: "ok", fillFrac: r.fillFrac };
}
const BG_WHY = {
  "no-clear-corners": "couldn't spot a clean background",
  "corners-disagree": "couldn't spot a clean background",
  "border-dirty": "couldn't spot a clean background",
  "no-subject": "looks like it's all background",
  "unreadable": "couldn't read it",
};
function refreshImportPreviews() {
  const pv = $("import-previews");
  pv.innerHTML = "";
  importFiles.forEach(f => {
    const im = document.createElement("img");
    im.src = f.dataUrl; im.title = f.name;
    pv.appendChild(im);
  });
}
function renderBgStatus() {
  const box = $("import-bgstatus");
  box.innerHTML = "";
  importFiles.forEach((f, i) => {
    if (!f.bgState || f.bgState === "clean") return;
    const row = document.createElement("div");
    row.className = "bg-row";
    const label = document.createElement("span");
    const btn = document.createElement("button");
    btn.type = "button";
    if (f.bgState === "auto") {
      label.textContent = "✓ " + f.name + ": background removed";
      btn.textContent = "Undo";
      btn.onclick = () => bgUndo(i);
    } else {  // "manual" — the ambiguous case: offer the cut, never guess
      label.textContent = f.name + ": " +
        (f.bgNote || (BG_WHY[f.bgReason] || "left as-is") + " — left untouched");
      btn.textContent = "Remove background";
      btn.onclick = () => bgManual(i);
    }
    row.appendChild(label); row.appendChild(btn);
    box.appendChild(row);
  });
  box.hidden = !box.children.length;
}
function bgUndo(i) {
  const f = importFiles[i];
  if (!f || !f.origDataUrl) return;
  f.dataUrl = f.origDataUrl;   // the exact original bytes back
  f.origDataUrl = null;
  f.bgState = "manual"; f.bgReason = "ok";
  f.bgNote = "background restored — cut it again any time";
  refreshImportPreviews(); renderBgStatus();
}
async function bgManual(i) {
  const f = importFiles[i];
  if (!f) return;
  const id = await bgDecode(f.dataUrl);
  if (!id) { toast("couldn't read that picture"); return; }
  const r = bgAnalyze(id.data, id.width, id.height);
  // the hand asked for it, so confidence is waived — but never nuke the art
  if (r.keptFrac < BG_KEEP_MIN) {
    toast("that would erase the whole picture — leaving it");
    return;
  }
  if (!f.origDataUrl) f.origDataUrl = f.dataUrl;
  f.dataUrl = bgEncode(bgApply(id.data, r.mask), id.width, id.height);
  f.bgState = "auto"; f.bgReason = "ok"; f.bgNote = null;
  refreshImportPreviews(); renderBgStatus();
  toast("background removed — Undo is there if it ate too much");
}
async function buildImportPresets() {
  if (!presets.length) {
    const r = await api("/api/presets");
    presets = r.presets || [];
  }
  const box = $("import-presets"); box.innerHTML = "";
  presets.forEach(p => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = p.label; b.title = p.hint;
    b.className = p.id === importPreset ? "on" : "";
    b.onclick = ev => { ev.preventDefault(); importPreset = p.id; buildImportPresets(); };
    box.appendChild(b);
  });
}
$("btn-import").onclick = () => $("import-files").click();
$("import-files").onchange = async e => {
  importFiles = [];
  const files = [...e.target.files].slice(0, 8);
  for (const f of files) {
    if (f.size > 8000000) { toast(f.name + " too big — skipped"); continue; }
    const norm = await normalizeImage(await readFile(f));   // v3.1: HEIC → PNG
    if (!norm) { toast("couldn't read " + f.name + " — try PNG or JPEG"); continue; }
    // v5.39: automatic background removal — confident cuts apply themselves
    // and offer Undo; ambiguous pictures are left alone with a manual button.
    const entry = { name: f.name.replace(/\.[^.]+$/, ""), dataUrl: norm,
                    origDataUrl: null, bgState: null, bgReason: null };
    const bg = await bgAutoCut(norm);
    if (bg.removed) {
      entry.origDataUrl = norm;
      entry.dataUrl = bg.dataUrl;
      entry.bgState = "auto"; entry.bgReason = "ok";
    } else if (bg.reason !== "nothing-to-remove" && bg.reason !== "unreadable") {
      entry.bgState = "manual"; entry.bgReason = bg.reason;
    } else {
      entry.bgState = "clean";   // already transparent / nothing to cut: no row
    }
    importFiles.push(entry);
  }
  e.target.value = "";
  if (!importFiles.length) return;
  $("import-form").hidden = false;
  $("import-name").value = importFiles[0].name.slice(0, 24);
  refreshImportPreviews();
  renderBgStatus();
  $("import-speed").hidden = !importFiles.length;
  buildImportPresets();
};
$("import-cancel").onclick = () => { $("import-form").hidden = true; importFiles = []; renderBgStatus(); };
// v3.3: one button = animation. The server finds the poses in the picture —
// no slicing talk, no grid talk.
// v3.4: "Bring to life" — a sheet gets sliced, a single pose gets a walk
// faked for it. Either way one tap makes a living character.
// v5.33: named so the Animation menu's beginner button shares it — the menu
// button bails with a hint when there's no import waiting.
async function bringToLife() {
  if (importFiles.length !== 1) {
    toast("import one picture in the Tiles tray first, then bring it to life");
    return;
  }
  const r = await api("/api/bring-to-life", {
    name: $("import-name").value.trim().slice(0, 24) || "custom",
    preset: importPreset,
    scope: importScope,   // v3.8
    frame_ms: +$("import-ms").value || 400,
    image: importFiles[0].dataUrl,
    // v5.43: the picked beginner motion rides along (default Still Alive)
    anim_preset: beginnerPreset,
    intensity: (cardAmp[beginnerPreset] == null ? 70 : cardAmp[beginnerPreset]),
    magic: beginnerMagic,
  });
  if (!r.ok) { toast("couldn't bring it to life: " + (r.error || "unknown")); return; }
  $("import-form").hidden = true; importFiles = []; renderBgStatus();
  await loadCustomTiles();
  const t = customById[r.tile.id];
  if (t) { if (r.tile.anim) t.anim = r.tile.anim; t.fx = r.tile.fx || null; }
  lastLifeTile = r.tile.id; appliedPreset[r.tile.id] = beginnerPreset;
  selTile = r.tile.id;
  buildPalette();
  // v5.29: a guardrail correction outranks the flourish — he needs to
  // know where it landed more than that it walked.
  if (r.note) { toast(r.note); return; }
  const motionName = (ANIM_PRESETS[beginnerPreset] || ANIM_PRESETS.alive).name;
  toast(r.method === "sliced"
    ? "Found " + r.frames + " poses — he's alive! The motion cards below can change how he moves"
    : "One picture, no problem — " + motionName + " frames baked in, all editable. The motion cards below can change it");
}
// v5.40.1: the import-block duplicate is gone — the Animation menu's
// beginner button is the one home for Bring to life.
$("menu-animate-life").onclick = () => { closeOverlays(); bringToLife(); };
// v5.43: beginner preset cards — live thumbnails, one feel slider each.
// Tapping a card dresses the target tile in that motion as EDITABLE
// frames + an animation-state record (the same record Advanced edits) —
// never a dead-end render. The last-tapped card also rides along on the
// next Bring to life.
const ANIM_PRESETS = {
  alive:  { name: "Still Alive", emoji: "🌿", desc: "subtle breathing", act: "alive" },
  bounce: { name: "Bounce", emoji: "🦘", desc: "squash & stretch", act: "bounce" },
  float:  { name: "Float", emoji: "🎈", desc: "gentle hover", act: "float" },
  pulse:  { name: "Pulse", emoji: "💓", desc: "soft color throb", act: "pulse" },
  shake:  { name: "Shake", emoji: "📳", desc: "tiny tremble", act: "shake" },
  magic:  { name: "Magic Aura", emoji: "✨", desc: "colored glow", act: "none", magic: true },
};
const ANIM_MAGIC_COLORS = ["#ffd75f", "#6db7ff", "#7dff8a", "#c99aff", "#ff7d7d", "#ffffff"];
let beginnerPreset = "alive", beginnerMagic = "#ffd75f";
const cardAmp = {};   // per-preset feel, 0..100
try {
  beginnerPreset = localStorage.getItem("crumbs.animPreset") || "alive";
  beginnerMagic = localStorage.getItem("crumbs.animMagic") || "#ffd75f";
  const sa = JSON.parse(localStorage.getItem("crumbs.animAmp") || "{}");
  Object.keys(ANIM_PRESETS).forEach(k => {
    cardAmp[k] = (sa[k] == null ? 70 : Math.max(0, Math.min(100, +sa[k] || 0)));
  });
} catch (e) {
  Object.keys(ANIM_PRESETS).forEach(k => { cardAmp[k] = 70; });
}
if (!ANIM_PRESETS[beginnerPreset]) beginnerPreset = "alive";
function saveCardAmp() {
  try {
    localStorage.setItem("crumbs.animPreset", beginnerPreset);
    localStorage.setItem("crumbs.animMagic", beginnerMagic);
    localStorage.setItem("crumbs.animAmp", JSON.stringify(cardAmp));
  } catch (e) {}
}
let lastLifeTile = 0;       // most recent bring-to-life tile id
const appliedPreset = {};   // tileId -> preset key currently dressing him
function beginnerTargetTile() {
  let t = customById[selTile];
  if (t && t.frames) return t;
  t = lastLifeTile && customById[lastLifeTile];
  return (t && t.frames) ? t : null;
}
function buildAnimCards() {
  const box = $("anim-cards");
  if (!box || box.children.length) return;
  Object.keys(ANIM_PRESETS).forEach(key => {
    const P = ANIM_PRESETS[key];
    const card = document.createElement("div");
    card.className = "anim-card" + (key === beginnerPreset ? " picked" : "");
    card.dataset.preset = key;
    card.innerHTML =
      '<button class="anim-card-tap" title="Dress him in ' + P.name + '">' +
      '<canvas width="56" height="56"></canvas>' +
      '<span class="anim-card-meta"><span class="anim-card-name">' + P.emoji + " " + P.name + '</span><br>' +
      '<span class="anim-card-desc">' + P.desc + '</span></span></button>' +
      '<div class="anim-card-ctl"><span>feel</span>' +
      '<input type="range" min="0" max="100" step="1" value="' + cardAmp[key] + '" aria-label="motion intensity">' +
      '<span class="av">' + cardAmp[key] + '</span></div>' +
      (P.magic ? '<div class="anim-card-sw">' +
        ANIM_MAGIC_COLORS.map(c => '<button data-c="' + c + '" title="aura color" style="background:' + c + '"' +
          (c === beginnerMagic ? ' class="on"' : "") + '></button>').join("") + '</div>' : "");
    card.querySelector(".anim-card-tap").onclick = () => applyBeginnerPreset(key);
    const rng = card.querySelector("input[type=range]");
    const val = card.querySelector(".av");
    rng.oninput = () => {
      cardAmp[key] = +rng.value; val.textContent = rng.value; saveCardAmp();
      // live: if this motion is dressing him now, retune it in place
      const t = beginnerTargetTile();
      if (t && appliedPreset[t.id] === key) applyBeginnerPreset(key, true);
    };
    if (P.magic) card.querySelectorAll(".anim-card-sw button").forEach(b => {
      b.onclick = () => {
        beginnerMagic = b.dataset.c; saveCardAmp();
        card.querySelectorAll(".anim-card-sw button")
          .forEach(x => x.classList.toggle("on", x === b));
        const t = beginnerTargetTile();
        if (t && appliedPreset[t.id] === "magic") applyBeginnerPreset("magic", true);
      };
    });
    box.appendChild(card);
  });
}
// the cards' live thumbnails — the target tile, dancing each card's motion
function animCardsTick() {
  const m = $("m-anim");
  if (!m || !animViewOpen() || animMode !== "beginner") return;   // v5.47: cards live in the sheet now
  const t = beginnerTargetTile();
  document.querySelectorAll("#anim-cards .anim-card").forEach(card => {
    const cv = card.querySelector("canvas");
    if (!cv) return;
    const g = cv.getContext("2d");
    g.clearRect(0, 0, cv.width, cv.height);
    if (!t) return;
    const im = tileFrameImage(t.id);
    if (!im) return;
    const key = card.dataset.preset, P = ANIM_PRESETS[key];
    const iw = im.naturalWidth || 48, ih = im.naturalHeight || 48;
    const s = Math.min((cv.width - 8) / iw, (cv.height - 8) / ih);
    const dw = Math.max(1, Math.round(iw * s)), dh = Math.max(1, Math.round(ih * s));
    const dx = Math.round((cv.width - dw) / 2), dy = Math.round((cv.height - dh) / 2);
    drawFxParams(g, im, dx, dy, dw, dh, performance.now(), {
      act: P.act, amp: cardAmp[key],
      hue: 0, sat: 100, bri: 100,
      magic: P.magic ? beginnerMagic : null, frame_ms: 500,
    });
  });
}
let applyT = null;
async function pushAnimState(t) {
  const r = await api("/api/custom/update",
                      { id: t.id, anim: t.anim, fx: t.fx || null });
  if (!r.ok) { toast("couldn't save motion: " + (r.error || "unknown")); return false; }
  if (r.tile) { if (r.tile.anim) t.anim = r.tile.anim; t.fx = r.tile.fx || null; }
  return true;
}
// v5.44: two views, same data — a beginner card tap is a MERGE, not a
// wipe. The card's motion (act/amp/magic/timing) lands on idle+walk; every
// Advanced edit (frame lists, per-frame mods, FX layers, tweening, other
// states, transitions) survives. Pure: operates on the record object only,
// so the filmstrip tests can exercise the round-trip.
function mergeBeginnerPreset(anim, key, amp, magicColor) {
  const P = (typeof ANIM_PRESETS !== "undefined" && ANIM_PRESETS[key]) ||
            (typeof ANIM_PRESETS !== "undefined" && ANIM_PRESETS.alive);
  const A = (anim && typeof anim === "object" && anim.states)
    ? JSON.parse(JSON.stringify(anim))
    : { v: 1, states: {}, transitions: {} };
  A.v = 2;
  A.default = A.default || "idle";
  const keep = st => {
    st = st || {};
    return { frames: st.frames, frame_mods: st.frame_mods,
             fx_layers: st.fx_layers, tween_steps: st.tween_steps,
             hue: st.hue, sat: st.sat, bri: st.bri };
  };
  const mk = (old, ms) => {
    const o = Object.assign(keep(old),
      { act: P.act, amp: amp, magic: P.magic ? magicColor : null,
        frame_ms: ms });
    Object.keys(o).forEach(k => { if (o[k] === undefined) delete o[k]; });
    return o;
  };
  A.states.idle = mk(A.states.idle, 900);
  A.states.walk = mk(A.states.walk, 420);
  if (!A.states.sleep)
    A.states.sleep = { act: "none", amp: 0, hue: 0, sat: 100, bri: 100,
                       magic: null, frame_ms: 1200, frames: [0] };
  A.transitions = A.transitions || {};
  if (!A.transitions["idle->walk"])
    A.transitions["idle->walk"] = { blend_ms: 150 };
  if (!A.transitions["walk->idle"])
    A.transitions["walk->idle"] = { blend_ms: 200 };
  return A;
}
// v5.44: the legacy fx mirror follows the default state's effective look
function mirrorLegacyFx(t) {
  const st = (t.anim && t.anim.states &&
              t.anim.states[t.anim.default || "idle"]) || {};
  const hue = st.hue || 0, sat = (st.sat === undefined ? 100 : st.sat),
        bri = (st.bri === undefined ? 100 : st.bri);
  t.fx = (st.act === "none" && !hue && sat === 100 && bri === 100 &&
          !st.magic)
    ? null
    : { hue: hue, sat: sat, bri: bri, act: st.act || "none",
        magic: st.magic || null };
  if (st.frame_ms) t.frame_ms = st.frame_ms;
}
async function applyBeginnerPreset(key, live) {
  const t = beginnerTargetTile();
  if (!t) {
    if (!live) toast("bring a picture to life first — then pick his motion");
    return;
  }
  const P = ANIM_PRESETS[key];
  const amp = (cardAmp[key] == null ? 70 : cardAmp[key]);
  beginnerPreset = key; saveCardAmp();
  document.querySelectorAll("#anim-cards .anim-card").forEach(c =>
    c.classList.toggle("picked", c.dataset.preset === key));
  // v5.44: merge — the card dresses idle+walk, Advanced edits survive
  // v5.47: hold-Play A/B — the first non-live apply snapshots the before;
  // every apply records the after.
  if (!live && !animABBefore.has(t.id))
    animABBefore.set(t.id, JSON.parse(JSON.stringify(t.anim || null)));
  t.anim = mergeBeginnerPreset(t.anim, key, amp, beginnerMagic);
  animABAfter.set(t.id, JSON.parse(JSON.stringify(t.anim)));
  mirrorLegacyFx(t);
  appliedPreset[t.id] = key;
  rebuildFxOnMap(); queueRender(); previewTick(true);
  if (animMode === "advanced") { loadAnimTarget(); loadFilmstrip(); }
  if (live) {   // slider drag — save debounced, no toast storm
    clearTimeout(applyT);
    applyT = setTimeout(() => pushAnimState(t), 600);
    return;
  }
  if (await pushAnimState(t))
    toast(P.emoji + " " + P.name + " — flip to Advanced to tweak every knob");
  animRevert = null;   // v5.47.1: a manual edit supersedes the suggestion revert
}
// v5.37: the animator's one home — beginner/advanced toggle in the Animation
// menu, and the live tray preview up top of the Tiles tray.
let animMode = "beginner";
try { animMode = localStorage.getItem("crumbs.animMode") || "beginner"; } catch (e) {}
function setAnimMode(m) {
  animMode = (m === "advanced") ? "advanced" : "beginner";
  try { localStorage.setItem("crumbs.animMode", animMode); } catch (e) {}
  document.querySelectorAll("#anim-mode-seg button").forEach(b =>
    b.classList.toggle("on", b.dataset.m === animMode));
  $("anim-beginner").hidden = animMode !== "beginner";
  $("anim-advanced").hidden = animMode !== "advanced";
  if (animMode === "advanced") loadAnimTarget();
}
document.querySelectorAll("#anim-mode-seg button").forEach(b =>
  b.onclick = () => setAnimMode(b.dataset.m));
// the advanced controls dress up the selected imported tile
function animTargetTile() {
  const t = customById[selTile];
  return (t && t.frames) ? t : null;
}
// v5.43: the advanced controls dress up one animation STATE of the
// selected imported tile — the same record the beginner cards write.
let animEditState = "idle";
document.querySelectorAll("#anim-state button").forEach(b => b.onclick = () => {
  animEditState = b.dataset.s;
  filmPos = 0;   // a new tag starts at its first frame
  document.querySelectorAll("#anim-state button")
    .forEach(x => x.classList.toggle("on", x === b));
  loadAnimTarget();
});
function ensureAnim(t) {
  if (!t.anim || typeof t.anim !== "object" || !t.anim.states)
    t.anim = { v: 1, default: "idle", states: {}, transitions: {} };
  return t.anim;
}
// ---- v5.61.0: character animation rig --------------------------------------
// Actions -> directions -> frame clips. The game engine thinks in actions
// ("he's walking"); the rig resolves action+direction to a frame list.
// Frame indices reference the tile's shared frame strip (like Aseprite tags).
// Migration: tiles with frames but no rig get a single "idle" action with all
// four directions sharing the full strip — existing tiles keep working.
const RIG_DIRS = ["down", "up", "left", "right"];
const RIG_DIR_LABEL = { down: "⬇ down", up: "⬆ up", left: "⬅ left", right: "➡ right" };
function ensureRig(t) {
  if (!t.rig || typeof t.rig !== "object" || !t.rig.actions || typeof t.rig.actions !== "object") {
    const n = Math.max(1, t.frames | 0 || 1);
    const all = [];
    for (let i = 0; i < n; i++) all.push(i);
    let ms = 400;
    try {
      const st = t.anim && t.anim.states;
      const idle = st && (st.idle || st[Object.keys(st)[0]]);
      if (idle && idle.frame_ms) ms = idle.frame_ms;
      else if (t.frame_ms) ms = t.frame_ms;
    } catch (e) {}
    ms = Math.max(80, Math.min(2000, +ms || 400));
    const clip = () => ({ frames: all.slice(), frame_ms: ms });
    const dirs = {};
    RIG_DIRS.forEach(d => dirs[d] = clip());
    t.rig = { v: 1, actions: { idle: dirs }, default_action: "idle", default_direction: "down" };
  }
  // backfill: every action gets all four directions
  Object.keys(t.rig.actions || {}).forEach(a => {
    const act = t.rig.actions[a] || (t.rig.actions[a] = {});
    RIG_DIRS.forEach(d => {
      if (!act[d] || !Array.isArray(act[d].frames)) {
        const sib = act[RIG_DIRS.find(x => act[x] && Array.isArray(act[x].frames))];
        act[d] = sib ? { frames: sib.frames.slice(), frame_ms: sib.frame_ms } : { frames: [0], frame_ms: 400 };
      }
    });
  });
  return t.rig;
}
function rigClip(t, action, direction) {
  if (!t) return null;
  const rig = ensureRig(t);
  const acts = rig.actions || {};
  const act = acts[action] || acts[rig.default_action] || acts["idle"] || acts[Object.keys(acts)[0]];
  if (!act) return null;
  return act[direction] || act[rig.default_direction] || act["down"] || act[RIG_DIRS.find(d => act[d])] || null;
}
function rigFrameIdx(t, action, direction, now) {
  const clip = rigClip(t, action, direction);
  if (!clip || !clip.frames || !clip.frames.length) return 0;
  const ms = Math.max(40, +clip.frame_ms || 400);
  const tnow = (now != null) ? now : ((typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now());
  return clip.frames[Math.floor(tnow / ms) % clip.frames.length];
}
// direction from an NPC's movement flags (flip = left/right, away = up)
function rigDirFor(n) {
  if (!n) return "down";
  if (n.dir && RIG_DIRS.indexOf(n.dir) >= 0) return n.dir;
  if (n.away) return "up";
  if (n.flip) return "left";
  // moving horizontally right, or standing: face right if last moved right, else down
  if (n.lastDx != null) return n.lastDx < 0 ? "left" : (n.lastDx > 0 ? "right" : "down");
  return "down";
}
function loadAnimTarget() {
  const t = animTargetTile();
  const ok = !!t;
  ["anim-ms", "anim-hue", "anim-sat", "anim-bri", "anim-amp", "anim-clear",
   "anim-tween", "film-play", "film-scrub", "film-onion",
   "fe-ms", "fe-tint", "fe-left", "fe-right", "fe-hue", "fe-sat", "fe-bri",
   "palswap-analyze"
  ].forEach(id => {
    $(id).disabled = !ok;
  });
  document.querySelectorAll("#anim-act button, #anim-magic-sw button, #anim-state button, #anim-export button, #fx-add button").forEach(b => {
    b.disabled = !ok;
  });
  if (!t) {
    $("anim-target").innerHTML = "Select an <b>imported tile</b> in the Tiles tray first — then dress him up here.";
    renderAnimTags(); loadFilmstrip(); renderPalSwap();
    return;
  }
  const p = stateParams(t, animEditState);
  $("anim-target").innerHTML = "<b>Target:</b> " + esc(t.name) +
    (t.frames > 1 ? " · " + t.frames + " frames" : " · still") +
    " · <b>" + animEditState + "</b>";
  $("anim-ms").value = p.frame_ms;
  $("anim-ms-val").textContent = p.frame_ms + "ms";
  $("anim-hue").value = p.hue; $("anim-hue-val").textContent = p.hue + "°";
  $("anim-sat").value = p.sat; $("anim-sat-val").textContent = p.sat + "%";
  $("anim-bri").value = p.bri; $("anim-bri-val").textContent = p.bri + "%";
  $("anim-amp").value = p.amp; $("anim-amp-val").textContent = p.amp;
  // v5.44: tween slider follows the state
  const tw = p.tween_steps | 0;
  $("anim-tween").value = tw;
  $("anim-tween-val").textContent = tw ? tw + " in-between" + (tw > 1 ? "s" : "") : "off";
  document.querySelectorAll("#anim-act button").forEach(b =>
    b.classList.toggle("on", b.dataset.a === p.act));
  document.querySelectorAll("#anim-magic-sw button").forEach(b =>
    b.classList.toggle("on", (b.dataset.c || null) === p.magic));
  $("anim-ms").disabled = !(t.frames > 1);   // timing only matters when he moves
  renderAnimTags(); loadFilmstrip(); renderPalSwap(); renderRigEditor();
}
// ---- character rig editor (v5.61.0) ---------------------------------------
// Actions -> directions -> frame clips. The editor lives in the anim panel's
// Rig section. Changes save debounced through animPush (same as anim FX).
let rigEditAction = null;
let rigPreviewTimer = null;
let rigPreviewDir = "down";
function rigEditorTile() { return animTargetTile(); }
function renderRigEditor() {
  const t = rigEditorTile();
  const actsBox = $("rig-actions"), dirsBox = $("rig-dirs"), prevWrap = $("rig-preview-wrap");
  if (!actsBox) return;
  actsBox.innerHTML = ""; dirsBox.innerHTML = "";
  if (prevWrap) prevWrap.hidden = true;
  rigStopPreview();
  if (!t) return;
  const rig = ensureRig(t);
  const names = Object.keys(rig.actions || {});
  if (!rigEditAction || !rig.actions[rigEditAction]) {
    rigEditAction = rig.default_action && rig.actions[rig.default_action]
      ? rig.default_action : (names[0] || "idle");
  }
  // action chips
  names.forEach(a => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = a;
    b.classList.toggle("on", a === rigEditAction);
    b.onclick = () => { rigEditAction = a; rigStopPreview(); renderRigEditor(); };
    b.ondblclick = () => {
      if (names.length <= 1) { toast("keep at least one action"); return; }
      if (!confirm("Delete action '" + a + "'?")) return;
      delete rig.actions[a];
      if (rig.default_action === a) rig.default_action = Object.keys(rig.actions)[0];
      rigEditAction = rig.default_action;
      animPush(); renderRigEditor();
    };
    b.title = a + " — double-click to delete";
    actsBox.appendChild(b);
  });
  const add = document.createElement("button");
  add.type = "button"; add.textContent = "+ Add";
  add.onclick = () => {
    const name = prompt("Action name (idle, walk, attack…):", "") || "";
    const clean = name.trim().toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 24);
    if (!clean) return;
    if (rig.actions[clean]) { toast("already have '" + clean + "'"); return; }
    const src = rig.actions[rigEditAction] || {};
    const dirs = {};
    RIG_DIRS.forEach(d => {
      const s = src[d] || { frames: [0], frame_ms: 400 };
      dirs[d] = { frames: s.frames.slice(), frame_ms: s.frame_ms };
    });
    rig.actions[clean] = dirs;
    rigEditAction = clean;
    animPush(); renderRigEditor();
  };
  actsBox.appendChild(add);
  // direction rows for the selected action
  const act = rig.actions[rigEditAction];
  if (!act) return;
  const nFrames = Math.max(1, t.frames | 0 || 1);
  RIG_DIRS.forEach(d => {
    const clip = act[d] || (act[d] = { frames: [0], frame_ms: 400 });
    const row = document.createElement("div");
    row.className = "rig-dir-row";
    const lbl = document.createElement("span");
    lbl.className = "rd-lbl"; lbl.textContent = RIG_DIR_LABEL[d];
    row.appendChild(lbl);
    const fs = clip.frames.length ? Math.min.apply(null, clip.frames) : 0;
    const fe = clip.frames.length ? Math.max.apply(null, clip.frames) : 0;
    const mkNum = (val, title) => {
      const inp = document.createElement("input");
      inp.type = "number"; inp.min = 0; inp.max = nFrames - 1; inp.value = val;
      inp.title = title; inp.setAttribute("aria-label", title);
      return inp;
    };
    const sInp = mkNum(fs, "first frame"), eInp = mkNum(fe, "last frame");
    const applyRange = () => {
      let s = Math.max(0, Math.min(nFrames - 1, +sInp.value | 0));
      let e = Math.max(0, Math.min(nFrames - 1, +eInp.value | 0));
      if (e < s) e = s;
      sInp.value = s; eInp.value = e;
      const arr = [];
      for (let i = s; i <= e; i++) arr.push(i);
      clip.frames = arr;
      animPush();
    };
    sInp.onchange = applyRange; eInp.onchange = applyRange;
    row.appendChild(sInp);
    const dash = document.createElement("span"); dash.textContent = "–"; row.appendChild(dash);
    row.appendChild(eInp);
    const sl = document.createElement("input");
    sl.type = "range"; sl.min = 40; sl.max = 2000; sl.step = 10;
    sl.value = clip.frame_ms || 400;
    const val = document.createElement("span");
    val.className = "rd-ms"; val.textContent = (clip.frame_ms || 400) + "ms";
    sl.oninput = () => {
      clip.frame_ms = +sl.value;
      val.textContent = sl.value + "ms";
    };
    sl.onchange = () => animPush();
    row.appendChild(sl); row.appendChild(val);
    dirsBox.appendChild(row);
  });
  if (prevWrap) {
    prevWrap.hidden = false;
    $("rig-preview-label").textContent = rigEditAction + " — tap a direction to preview it";
    renderRigPreviewButtons();
  }
}
function renderRigPreviewButtons() {
  let picker = $("rig-preview-dirs");
  if (!picker) {
    picker = document.createElement("div");
    picker.id = "rig-preview-dirs";
    picker.className = "anim-tags";
    picker.style.margin = "6px 0";
    $("rig-preview-wrap").insertBefore(picker, $("rig-preview-cv"));
  }
  picker.innerHTML = "";
  RIG_DIRS.forEach(d => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = RIG_DIR_LABEL[d];
    b.classList.toggle("on", d === rigPreviewDir);
    b.onclick = () => { rigPreviewDir = d; rigStopPreview(); renderRigPreviewButtons(); rigPlayPreview(); };
    picker.appendChild(b);
  });
}
function rigPlayPreview() {
  const t = rigEditorTile(); if (!t) return;
  rigStopPreview();
  const cv = $("rig-preview-cv"); if (!cv) return;
  const ctx = cv.getContext("2d");
  const fr = ensureFrames(t);
  if (!fr || !fr.length) return;
  const draw = () => {
    const idx = rigFrameIdx(t, rigEditAction, rigPreviewDir);
    const im = fr[Math.min(idx, fr.length - 1)];
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.imageSmoothingEnabled = false;
    if (im && im.complete && im.naturalWidth) {
      ctx.drawImage(im, 0, 0, cv.width, cv.height);
    }
    const clip = rigClip(t, rigEditAction, rigPreviewDir);
    const ms = (clip && clip.frame_ms) || 400;
    rigPreviewTimer = setTimeout(draw, ms);
  };
  draw();
}
function rigStopPreview() {
  if (rigPreviewTimer) { clearTimeout(rigPreviewTimer); rigPreviewTimer = null; }
}
// ---- palette swap UI (v5.61) -----------------------------------------------
// The slot editor lives in the anim panel's Palette swap section. Analyze
// reads the sprite's colors; each row names a slot and picks its new color
// on the wheel. Changes preview instantly and save debounced like anim FX.
function palSwapTile() { return animTargetTile(); }
function renderPalSwap() {
  const wrap = $("palswap-rows"), empty = $("palswap-empty"),
        clearB = $("palswap-clear");
  if (!wrap) return;
  const t = palSwapTile();
  wrap.innerHTML = "";
  if (!t) {
    if (empty) { empty.hidden = false;
      empty.innerHTML = "Select an <b>imported tile</b> first."; }
    if (clearB) clearB.hidden = true;
    return;
  }
  const ps = t.palswap, slots = (ps && ps.slots) || [];
  if (empty) empty.hidden = slots.length > 0;
  if (clearB) clearB.hidden = !slots.length;
  slots.forEach((s, i) => {
    const row = document.createElement("div");
    row.className = "ps-row";
    const chip = document.createElement("div");
    chip.className = "ps-chip"; chip.style.background = s.from;
    chip.title = "original: " + s.from;
    const nm = document.createElement("input");
    nm.className = "ps-name"; nm.value = s.name || ("Color " + (i + 1));
    nm.maxLength = 24; nm.placeholder = "slot name";
    nm.onchange = () => { s.name = nm.value.trim().slice(0, 24) || ("Color " + (i + 1)); palSwapPush(); };
    const to = document.createElement("div");
    to.className = "ps-to"; to.style.background = s.to; to.title = "tap to pick a new color";
    to.onclick = () => showWheel(s.to, hex => {
      s.to = hex; to.style.background = hex;
      palSwapInvalidate(t.id); queueRender(); previewTick(true); palSwapPush();
    });
    const del = document.createElement("button");
    del.className = "ps-del"; del.textContent = "✕"; del.title = "remove this slot";
    del.onclick = () => {
      t.palswap.slots.splice(i, 1);
      if (!t.palswap.slots.length) delete t.palswap;
      palSwapInvalidate(t.id); renderPalSwap(); queueRender(); previewTick(true); palSwapPush();
    };
    row.appendChild(chip); row.appendChild(nm); row.appendChild(to); row.appendChild(del);
    wrap.appendChild(row);
  });
}
let palSwapSaveT = null;
function palSwapPush() {
  const t = palSwapTile(); if (!t) return;
  palSwapInvalidate(t.id);
  queueRender(); previewTick(true);
  clearTimeout(palSwapSaveT);
  palSwapSaveT = setTimeout(async () => {
    const body = { id: t.id, palswap: t.palswap || null };
    const r = await api("/api/custom/update", body);
    if (!r.ok) { toast("couldn't save palette: " + (r.error || "unknown")); return; }
    if (r.tile && r.tile.palswap) t.palswap = r.tile.palswap;
    else if (r.tile) delete t.palswap;
  }, 700);
}
// changes hit the tile instantly (map + preview) and save themselves, debounced
let animSaveT = null;
function animPush() {
  rebuildFxOnMap(); queueRender(); previewTick(true);
  clearTimeout(animSaveT);
  animSaveT = setTimeout(async () => {
    const t = animTargetTile(); if (!t) return;
    const body = { id: t.id, frame_ms: t.frame_ms };
    body.fx = t.fx || null;   // null erases server-side
    body.anim = t.anim || null;   // v5.43: the shared state record
    body.rig = t.rig || null;   // v5.61.0: the character rig
    const r = await api("/api/custom/update", body);
    if (!r.ok) toast("couldn't save FX: " + (r.error || "unknown"));
    else if (r.tile && r.tile.anim) t.anim = r.tile.anim;
  }, 700);
}
function animSetFx(patch) {
  const t = animTargetTile(); if (!t) return;
  ensureAnim(t);
  const old = (t.anim.states && t.anim.states[animEditState]) || {};
  const cur = stateParams(t, animEditState);
  const next = Object.assign({}, cur, patch);
  const st = { act: next.act, amp: Math.max(0, Math.min(100, Math.round(next.amp))),
               hue: next.hue, sat: next.sat, bri: next.bri, magic: next.magic,
               frame_ms: Math.max(80, Math.min(2000, Math.round(next.frame_ms))) };
  // v5.44: the filmstrip fields survive knob tweaks — a patch only touches
  // what it names; the old state's lists ride along untouched
  ["frames", "frame_mods", "fx_layers", "tween_steps"].forEach(k => {
    const v = (patch[k] !== undefined) ? patch[k] : old[k];
    if (v !== undefined && v !== null) st[k] = v;
  });
  t.anim.states[animEditState] = st;
  t.anim.v = 2;
  if (animEditState === (t.anim.default || "idle")) {
    // the default state IS the legacy fx view — keep both in step so the
    // map, tray, and old saves render the same tile the same way
    mirrorLegacyFx(t);
  }
  animPush();
}
$("anim-ms").oninput = e => {
  $("anim-ms-val").textContent = e.target.value + "ms";
  animSetFx({ frame_ms: +e.target.value });
};
$("anim-hue").oninput = e => {
  $("anim-hue-val").textContent = e.target.value + "°";
  animSetFx({ hue: +e.target.value });
};
$("anim-sat").oninput = e => {
  $("anim-sat-val").textContent = e.target.value + "%";
  animSetFx({ sat: +e.target.value });
};
$("anim-bri").oninput = e => {
  $("anim-bri-val").textContent = e.target.value + "%";
  animSetFx({ bri: +e.target.value });
};
$("anim-amp").oninput = e => {
  $("anim-amp-val").textContent = e.target.value;
  animSetFx({ amp: +e.target.value });
};
// v5.44: tweening — auto in-betweening between poses, per state
$("anim-tween").oninput = e => {
  const n = +e.target.value;
  $("anim-tween-val").textContent = n ? n + " in-between" + (n > 1 ? "s" : "") : "off";
  animSetFx({ tween_steps: n });
};
document.querySelectorAll("#anim-act button").forEach(b => b.onclick = () => {
  document.querySelectorAll("#anim-act button").forEach(x => x.classList.remove("on"));
  b.classList.add("on");
  animSetFx({ act: b.dataset.a });
});
document.querySelectorAll("#anim-magic-sw button").forEach(b => b.onclick = () => {
  document.querySelectorAll("#anim-magic-sw button").forEach(x => x.classList.remove("on"));
  b.classList.add("on");
  animSetFx({ magic: b.dataset.c || null });
});
$("anim-clear").onclick = () => {
  const t = animTargetTile(); if (!t) return;
  t.fx = null; t.anim = null; delete appliedPreset[t.id];
  loadAnimTarget(); animPush(); toast("FX cleared");
};
// ---- v5.61: palette swap wiring --------------------------------------------
$("palswap-analyze").onclick = () => {
  const t = palSwapTile();
  if (!t) { toast("select an imported tile first"); return; }
  const cols = extractPalette(t.id);
  if (!cols) { toast("couldn't read his colors — art still loading?"); return; }
  if (!cols.length) { toast("no solid colors found"); return; }
  // merge: keep existing slots for colors still present, add new ones
  const old = (t.palswap && t.palswap.slots) || [];
  const slots = cols.map((c, i) => {
    const keep = old.find(s => s.from === c.hex);
    if (keep) return keep;
    return { name: suggestSlotName(c.hex), from: c.hex, to: c.hex };
  });
  t.palswap = { v: 1, slots };
  palSwapInvalidate(t.id);
  renderPalSwap(); queueRender(); previewTick(true);
  toast(cols.length + " colors — name them, then tap a dashed chip to repaint");
};
$("palswap-clear").onclick = () => {
  const t = palSwapTile(); if (!t) return;
  delete t.palswap;
  palSwapInvalidate(t.id);
  renderPalSwap(); queueRender(); previewTick(true); palSwapPush();
  toast("palette restored");
};
// ---- v5.44: the filmstrip --------------------------------------------------
// Aseprite-style, phone-first: horizontal cards, per-frame timing badges,
// scrubber, duplicate/delete, onion skinning. Everything here edits the
// shared anim record — beginner cards and the strip never fork.
let filmPos = 0;            // selected strip position
let filmPlaying = false;    // transport play state
let onionOn = false;        // onion skin toggle (default OFF, auto-off on play)
let filmNonce = 0;          // bumps when frame files change (thumb cache-bust)
let filmRafOn = false;

function filmTarget() { return animTargetTile(); }

// v5.44: tags as labeled chips — frame count under each tag
function renderAnimTags() {
  const t = filmTarget();
  document.querySelectorAll("#anim-state button").forEach(b => {
    const cap = b.querySelector(".tc");
    if (cap) cap.textContent = t ? filmstripFrames(t, b.dataset.s).length + " fr" : "·";
  });
}

function loadFilmstrip() {
  const t = filmTarget();
  if (!t) {
    $("filmstrip").innerHTML = "";
    $("frame-editor").hidden = true;
    renderFxLayers(); filmDrawEmpty();
    return;
  }
  const seq = filmstripFrames(t, animEditState);
  if (filmPos >= seq.length) filmPos = 0;
  filmPlaying = false; updateFilmPlayBtn();
  buildFilmstripCards(t, seq);
  loadFrameEditor(t);
  renderFxLayers();
  startFilmLoop();
}

function buildFilmstripCards(t, seq) {
  const box = $("filmstrip");
  box.innerHTML = "";
  const p = stateParams(t, animEditState);
  seq.forEach((file, pos) => {
    const card = document.createElement("div");
    card.className = "fcard" + (pos === filmPos ? " sel" : "");
    const m = frameModsFor(p, pos) || {};
    const ms = Math.max(80, Math.min(2000, +m.ms || p.frame_ms || 400));
    const tinted = (m.hue !== undefined || m.sat !== undefined ||
                    m.bri !== undefined);
    card.innerHTML =
      '<span class="fpos">' + (pos + 1) + '</span>' +
      '<span class="fms' + (m.ms ? " mod" : "") + '"' +
        (tinted ? ' title="this frame has its own tint"' : "") + ">" +
        (tinted ? "🎨" : "") + ms + "ms</span>" +
      '<img alt="frame ' + (pos + 1) + '">' +
      '<div class="fops"><button data-op="dup" title="duplicate this frame">⧉</button>' +
      '<button data-op="del" title="delete this frame">🗑</button></div>';
    const img = card.querySelector("img");
    img.src = "/api/thumb/" + t.id + "?frame=" + file + "&v=" + filmNonce;
    img.onclick = () => {
      filmPos = pos; filmPlaying = false; updateFilmPlayBtn();
      const tt = filmTarget();
      if (tt) {
        buildFilmstripCards(tt, filmstripFrames(tt, animEditState));
        loadFrameEditor(tt); filmDrawNow();
      }
    };
    card.querySelectorAll(".fops button").forEach(b => {
      b.onclick = ev => { ev.stopPropagation(); filmOp(b.dataset.op, pos); };
    });
    box.appendChild(card);
  });
  const sc = $("film-scrub");
  sc.max = Math.max(0, seq.length - 1);
  sc.value = filmPos;
  const sel = box.querySelector(".fcard.sel");
  if (sel) sel.scrollIntoView({ inline: "nearest", block: "nearest" });
}

// structural ops go through the server (file copy/delete + index remap)
async function filmOp(op, pos, extra) {
  const t = filmTarget(); if (!t) return;
  const r = await api("/api/anim/frame", Object.assign(
    { id: t.id, state: animEditState, op: op, pos: pos }, extra || {}));
  if (!r.ok) { toast("frame " + op + " failed: " + (r.error || "unknown")); return; }
  t.anim = r.anim; t.frames = r.frames; filmNonce++;
  // v5.44: dup/del renumber the art on disk — the cached Images are stale
  const cf = (typeof customFrames !== "undefined") ? customFrames : null;
  if (cf) cf[t.id] = null;
  const n = filmstripFrames(t, animEditState).length;
  if (op === "dup") filmPos = Math.min(pos + 1, n - 1);
  else if (op === "move" && extra && extra.dir)
    filmPos = Math.max(0, Math.min(n - 1, pos + extra.dir));
  else if (filmPos >= n) filmPos = Math.max(0, n - 1);
  rebuildFxOnMap(); queueRender(); previewTick(true);
  loadAnimTarget();   // refreshes sliders, tags, and the strip
}

// ---- transport: play/pause, scrubber, onion skinning ------------------------
function updateFilmPlayBtn() {
  const b = $("film-play");
  b.textContent = filmPlaying ? "⏸" : "▶";
  b.classList.toggle("on", filmPlaying);
  // v5.44: onion skinning auto-disables during playback
  if (filmPlaying && onionOn) setOnion(false);
}
function setOnion(on) {
  onionOn = on;
  $("film-onion").classList.toggle("on", on);
}
$("film-play").onclick = () => {
  if (!filmTarget()) return;
  filmPlaying = !filmPlaying;
  updateFilmPlayBtn();
};
// v5.61.0: rig preview transport
$("rig-preview-play").onclick = () => rigPlayPreview();
$("rig-preview-stop").onclick = () => rigStopPreview();
$("film-scrub").oninput = e => {
  filmPos = +e.target.value;
  filmPlaying = false; updateFilmPlayBtn();
  const t = filmTarget();
  if (t) {
    buildFilmstripCards(t, filmstripFrames(t, animEditState));
    loadFrameEditor(t); filmDrawNow();
  }
};
$("film-onion").onclick = () => {
  if (!filmTarget()) return;
  setOnion(!onionOn);
  if (onionOn && filmPlaying) { filmPlaying = false; updateFilmPlayBtn(); }
  filmDrawNow();
};
function filmDrawNow() {
  const cv = $("film-canvas");
  if (!cv) return;
  const g = cv.getContext("2d");
  g.imageSmoothingEnabled = false;
  const t = filmTarget();
  if (!t) { g.clearRect(0, 0, cv.width, cv.height); return; }
  const seq = filmstripFrames(t, animEditState);
  const n = seq.length || 1;
  let tick;
  if (filmPlaying) {
    tick = stateTick(t, animEditState, performance.now());
    filmPos = tick.pos;
    const sc = $("film-scrub");
    if (document.activeElement !== sc) sc.value = tick.pos;
    document.querySelectorAll("#filmstrip .fcard").forEach((c, i) =>
      c.classList.toggle("sel", i === tick.pos));
  } else {
    // frozen: the picked frame at its own loop phase (matches the export)
    const pos = Math.max(0, Math.min(n - 1, filmPos));
    tick = { pos: pos, file: seq[pos], ms: 400, step: 0, blend: 0,
             bfile: seq[(pos + 1) % n], bpos: (pos + 1) % n, steps: 0,
             phase: pos / n, n: n };
  }
  drawAnimFrame(g, t, animEditState, performance.now(),
                { w: cv.width, h: cv.height, tick: tick,
                  onion: onionOn && !filmPlaying });
}
function startFilmLoop() {
  if (filmRafOn) return;
  filmRafOn = true;
  const loop = () => {
    if (animMode === "advanced" && animViewOpen()) filmDrawNow();   // v5.47: the animation panel lives in the sheet
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
function filmDrawEmpty() {
  const cv = $("film-canvas");
  if (cv) cv.getContext("2d").clearRect(0, 0, cv.width, cv.height);
}
// ---- frame editor: per-frame timing, per-frame tint, reorder ---------------
function filmEditPos() {
  const t = filmTarget();
  const n = t ? filmstripFrames(t, animEditState).length : 1;
  return Math.max(0, Math.min(n - 1, filmPos));
}
function loadFrameEditor(t) {
  const ed = $("frame-editor");
  if (!t) { ed.hidden = true; return; }
  ed.hidden = false;
  const p = stateParams(t, animEditState);
  const pos = filmEditPos();
  const m = frameModsFor(p, pos) || {};
  const ms = Math.max(80, Math.min(2000, +m.ms || p.frame_ms || 400));
  $("fe-ms").value = ms; $("fe-ms-val").textContent = ms + "ms";
  const tinted = (m.hue !== undefined || m.sat !== undefined ||
                  m.bri !== undefined);
  $("fe-tint").textContent = "🎨 tint: " + (tinted ? "on" : "off");
  $("fe-tint-rows").hidden = !tinted;
  if (tinted) {
    $("fe-hue").value = m.hue !== undefined ? m.hue : (p.hue || 0);
    $("fe-sat").value = m.sat !== undefined ? m.sat : (p.sat === undefined ? 100 : p.sat);
    $("fe-bri").value = m.bri !== undefined ? m.bri : (p.bri === undefined ? 100 : p.bri);
    $("fe-hue-val").textContent = $("fe-hue").value + "°";
    $("fe-sat-val").textContent = $("fe-sat").value + "%";
    $("fe-bri-val").textContent = $("fe-bri").value + "%";
  }
}
// per-frame mods are edited client-side and ride the debounced whole-record
// save (animPush); structural ops (dup/del/move) go through /api/anim/frame
function setFrameMod(patch, erase) {
  const t = filmTarget(); if (!t) return;
  ensureAnim(t);
  if (!t.anim.states[animEditState]) t.anim.states[animEditState] = {};
  const st = t.anim.states[animEditState];
  st.frames = filmstripFrames(t, animEditState).slice();  // stable positions
  const mods = Object.assign({}, st.frame_mods || {});
  const key = String(filmEditPos());
  const cur = Object.assign({}, mods[key] || {});
  if (erase) Object.keys(patch).forEach(k => delete cur[k]);
  else Object.assign(cur, patch);
  if (Object.keys(cur).length) mods[key] = cur; else delete mods[key];
  if (Object.keys(mods).length) st.frame_mods = mods;
  else delete st.frame_mods;
  t.anim.v = 2;
  animPush();
  loadFrameEditor(t); previewTick(true); filmDrawNow();
  buildFilmstripCards(t, filmstripFrames(t, animEditState));  // badge refresh
}
$("fe-ms").oninput = e => { $("fe-ms-val").textContent = e.target.value + "ms"; };
$("fe-ms").onchange = e => setFrameMod({ ms: +e.target.value });
$("fe-tint").onclick = () => {
  const t = filmTarget(); if (!t) return;
  const p = stateParams(t, animEditState);
  const m = frameModsFor(p, filmEditPos()) || {};
  const tinted = (m.hue !== undefined || m.sat !== undefined ||
                  m.bri !== undefined);
  if (tinted) setFrameMod({ hue: 1, sat: 1, bri: 1 }, true);
  else setFrameMod({ hue: p.hue || 0,
                     sat: p.sat === undefined ? 100 : p.sat,
                     bri: p.bri === undefined ? 100 : p.bri });
};
[["fe-hue", "fe-hue-val", "hue", "°"], ["fe-sat", "fe-sat-val", "sat", "%"],
 ["fe-bri", "fe-bri-val", "bri", "%"]].forEach(([id, lab, k, unit]) => {
  $(id).oninput = e => { $(lab).textContent = e.target.value + unit; };
  $(id).onchange = e => { const o = {}; o[k] = +e.target.value; setFrameMod(o); };
});
$("fe-left").onclick = () => filmOp("move", filmEditPos(), { dir: -1 });
$("fe-right").onclick = () => filmOp("move", filmEditPos(), { dir: 1 });
// ---- FX layers -------------------------------------------------------------
function fxLayersOf(t) {
  const p = stateParams(t, animEditState);
  return Array.isArray(p.fx_layers) ? p.fx_layers : [];
}
function setFxLayers(layers) {
  const t = filmTarget(); if (!t) return;
  ensureAnim(t);
  if (!t.anim.states[animEditState]) t.anim.states[animEditState] = {};
  const st = t.anim.states[animEditState];
  if (layers && layers.length) st.fx_layers = layers;
  else delete st.fx_layers;
  t.anim.v = 2;
  animPush(); renderFxLayers(); previewTick(true); filmDrawNow();
}
// v5.44: pure, testable layer ops — the buttons call these
function fxMoveLayer(layers, i, dir) {
  const nl = layers.slice();
  const j = i + dir;
  if (j < 0 || j >= nl.length) return nl;
  nl[i] = layers[j]; nl[j] = layers[i];
  return nl;
}
function fxToggleLayer(layers, i) {
  const nl = layers.slice();
  const l = nl[i] || {};
  nl[i] = Object.assign({}, l, { visible: !(l.visible !== false) });
  return nl;
}
// v5.44: onion skinning is only drawn when the toggle is on AND paused
function onionVisible(onionOn, playing) { return !!onionOn && !playing; }
function renderFxLayers() {
  const t = filmTarget();
  const box = $("fx-layers"); box.innerHTML = "";
  const add = $("fx-add"); add.innerHTML = "";
  if (!t) return;
  const layers = fxLayersOf(t);
  layers.forEach((l, i) => {
    const meta = FX_LAYER_META[l.kind] || { emoji: "✨", name: l.kind, desc: "" };
    const row = document.createElement("div");
    row.className = "fx-layer" + (l.visible === false ? " off" : "");
    row.innerHTML =
      '<span class="fe">' + meta.emoji + '</span>' +
      '<span class="fn">' + esc(meta.name) + '<small>' + esc(meta.desc) +
        " · " + (l.amp | 0) + "</small></span>" +
      (l.kind === "aura"
        ? '<button data-k="color" title="aura color" style="background:' +
          (l.magic || "#ffd75f") + '">&nbsp;</button>' : "") +
      '<input type="range" min="0" max="100" value="' + (l.amp | 0) +
        '" aria-label="layer strength">' +
      '<button data-k="up" title="move layer up">▲</button>' +
      '<button data-k="down" title="move layer down">▼</button>' +
      '<button data-k="eye" title="show / hide layer" class="' +
        (l.visible === false ? "eye-off" : "") + '">' +
        (l.visible === false ? "🚫" : "👁") + "</button>" +
      '<button data-k="del" title="remove layer">✕</button>';
    const ampR = row.querySelector("input[type=range]");
    ampR.oninput = () => {
      row.querySelector(".fn small").textContent = meta.desc + " · " + ampR.value;
    };
    ampR.onchange = () => {
      const nl = layers.slice();
      nl[i] = Object.assign({}, l, { amp: +ampR.value });
      setFxLayers(nl);
    };
    row.querySelectorAll("button").forEach(b => {
      b.onclick = () => {
        let nl = layers.slice(); const kk = b.dataset.k;
        if (kk === "del") nl.splice(i, 1);
        else if (kk === "eye") nl = fxToggleLayer(layers, i);
        else if (kk === "up" && i > 0) nl = fxMoveLayer(layers, i, -1);
        else if (kk === "down" && i < layers.length - 1)
          nl = fxMoveLayer(layers, i, +1);
        else if (kk === "color") {
          const cols = ANIM_MAGIC_COLORS;
          const ci = cols.indexOf(l.magic || "#ffd75f");
          nl[i] = Object.assign({}, l, { magic: cols[(ci + 1) % cols.length] });
        } else return;
        setFxLayers(nl);
      };
    });
    box.appendChild(row);
  });
  Object.keys(FX_LAYER_META).forEach(kind => {
    const meta = FX_LAYER_META[kind];
    const b = document.createElement("button");
    b.innerHTML = "＋ " + meta.emoji + " " + esc(meta.name);
    b.title = "add " + meta.name + " layer";
    b.onclick = () => {
      if (layers.length >= 8) { toast("8 layers max — remove one first"); return; }
      setFxLayers(layers.concat([{ kind: kind, amp: 70,
        magic: kind === "aura" ? beginnerMagic : null, visible: true }]));
    };
    add.appendChild(b);
  });
}
// ---- export ----------------------------------------------------------------
document.querySelectorAll("#anim-export button").forEach(b =>
  b.onclick = () => exportAnim(b.dataset.x));
async function exportAnim(fmt) {
  const t = filmTarget(); if (!t) return;
  toast("rendering " + fmt + "…");
  let r;
  try {
    r = await api("/api/anim/export",
                  { id: t.id, state: animEditState, format: fmt });
  } catch (e) { toast("export failed: network"); return; }
  if (!r || !r.ok) {
    toast("export failed: " + ((r && r.error) || "unknown")); return;
  }
  const dl = (url, name) => {
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => a.remove(), 800);
  };
  if (fmt === "json") {
    const blob = new Blob([JSON.stringify(r.doc)],
                          { type: "application/json" });
    const url = URL.createObjectURL(blob);
    dl(url, r.meta.file);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } else dl(r.data, r.meta.file);
  toast("exported " + r.meta.file +
        (r.meta.ms_total ? " · " + (r.meta.ms_total / 1000).toFixed(1) + "s loop" : ""));
}
$("anim-import-file").onchange = async e => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  let doc = null;
  try { doc = JSON.parse(await f.text()); }
  catch (err) { toast("that file isn't JSON"); e.target.value = ""; return; }
  e.target.value = "";
  const r = await api("/api/anim/import", { doc: doc });
  if (!r || !r.ok) {
    toast("import failed: " + ((r && r.error) || "unknown")); return;
  }
  await loadCustomTiles();
  selTile = r.tile.id; buildPalette(); previewTick(true);
  toast("imported “" + r.tile.name + "” — tap the map to place him");
};
// v5.47: opening the Animation sheet refreshes the advanced target
document.querySelector('.mtop[data-menu="m-anim"]').addEventListener("click", () => {
  if (animViewOpen() && animMode === "advanced") loadAnimTarget();
});
// v5.37: the tray's live preview — the selected tile, animated, with his FX.
const pvCv = $("anim-preview-cv"), pvCtx = pvCv.getContext("2d");
pvCtx.imageSmoothingEnabled = false;
function previewTick(force) {
  // v5.47: the preview lives in the sheet's tiles view now
  if (!force && (document.hidden || sheetView !== "tiles")) return;
  const t = customById[selTile];
  const W2 = pvCv.width, H2 = pvCv.height;
  pvCtx.clearRect(0, 0, W2, H2);
  if (!t) { $("anim-preview-cap").textContent = "select a tile to see him move"; return; }
  // v5.44: the full stack renders through the shared preview path
  const pvState = (typeof animEditState !== "undefined") ? animEditState : "idle";
  if (!drawAnimFrame(pvCtx, t, pvState, performance.now(), { w: W2, h: H2 })) {
    $("anim-preview-cap").textContent = t.name + " — loading…"; return;
  }
  const f = tileFx(t.id);
  // v5.43: caption describes the state being edited (falls back to legacy fx)
  const pf = stateParams(t, pvState);
  let cap = t.name + (t.frames > 1
    ? " · " + t.frames + " frames · " + (pf.frame_ms || 400) + "ms" : " · still");
  {
    const bits = [];
    if (pf.act !== "none") bits.push(pf.act);
    if (pf.magic) bits.push("magic");
    if (pf.hue || pf.sat !== 100 || pf.bri !== 100) bits.push("tinted");
    // v5.44: layers + tween read on the caption too
    const lays = (pf.fx_layers || []).filter(l => l && l.visible !== false);
    if (lays.length) bits.push(lays.length + " fx");
    if (pf.tween_steps) bits.push("tween " + pf.tween_steps);
    if (bits.length) cap += " · " + bits.join(" · ");
  }
  // v5.43: the beginner motion dressing him, if one is
  const ap = appliedPreset[t.id];
  if (ap && ANIM_PRESETS[ap]) cap += " · " + ANIM_PRESETS[ap].name;
  $("anim-preview-cap").textContent = cap;
}
setInterval(() => { previewTick(false); animCardsTick(); paletteAnimTick(); }, 150);   // v5.45.1: palette swatches dance too
buildAnimCards();   // v5.43: beginner preset cards
$("import-add").onclick = async () => {
  // v4.9: every picture becomes its own tile — importing three characters
  // gives you three thumbnails, not one chip with three faces stacked in it.
  // (Bring-to-life still animates a single picture into a walking character.)
  const files = importFiles.slice();
  const base = $("import-name").value.trim().slice(0, 24) || "custom";
  $("import-form").hidden = true; importFiles = []; renderBgStatus();
  let made = 0, lastId = null, fail = 0, note = null;
  for (const f of files) {
    const r = await api("/api/custom-tiles", {
      name: files.length > 1 ? f.name.slice(0, 24) : base,
      preset: importPreset,
      scope: importScope,   // v3.8
      frame_ms: +$("import-ms").value || 400,
      frames: [f.dataUrl],
    });
    if (r.ok) { made++; lastId = r.tile.id; if (r.note) note = r.note; } else fail++;
  }
  await loadCustomTiles();
  if (made) { selTile = lastId; buildPalette(); }
  // v5.29: a guardrail correction rides along with the count — he needs
  // to know where it landed, not just how many.
  toast(made + (made === 1 ? " character" : " characters") + " added" +
        (fail ? " — " + fail + " failed" : "") +
        (made ? " — tap the map to place " + (made === 1 ? "it" : "them") : "") +
        (note ? " · " + note : ""));
};

// ---- v5.11: sprite-sheet importer -------------------------------------------
// The browser slices with Canvas (instant preview); the server re-slices with
// Pillow using the same math in crumbs_core, so preview and import agree.
let sheetFiles = [];      // [{name, dataUrl, img, cell, grid:{cols,rows,cells}, sel:Set}]
let sheetTab = 0;
let sheetRole = "decor";
let sheetPicks = [];      // [{sheet, kind, index|start, count, name, preset}]

function normalizeSheet(dataUrl) {
  // like normalizeImage but keeps pixels crisp: no smoothing, 512px cap.
  // Resolves with an <img> decoded from the *downscaled* PNG so the slicer
  // sees exactly what the server will decode.
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const cv = document.createElement("canvas");
        cv.width = w; cv.height = h;
        const c = cv.getContext("2d");
        c.imageSmoothingEnabled = false;
        c.drawImage(img, 0, 0, w, h);
        const durl = cv.toDataURL("image/png");
        const im2 = new Image();
        im2.onload = () => resolve({ dataUrl: durl, img: im2 });
        im2.onerror = () => resolve(null);
        im2.src = durl;
      } catch (_) { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}
function sliceSheetCells(img, cell, ox, oy) {
  // mirrors crumbs_core.slice_sheet: row-major, index = row*cols+col,
  // partial edge cells dropped. ox/oy = grid offset for misaligned sheets.
  ox = ox || 0; oy = oy || 0;
  const cv = document.createElement("canvas");
  cv.width = img.naturalWidth; cv.height = img.naturalHeight;
  const c = cv.getContext("2d", { willReadFrequently: true });
  c.drawImage(img, 0, 0);
  const data = c.getImageData(0, 0, cv.width, cv.height).data;
  const cols = Math.floor((cv.width - ox) / cell), rows = Math.floor((cv.height - oy) / cell);
  const cells = [];
  for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
    const ccv = document.createElement("canvas");
    ccv.width = ccv.height = cell;
    const cx = ccv.getContext("2d");
    const imd = cx.createImageData(cell, cell);
    let used = false;
    for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
      const si = (((r * cell + oy + y) * cv.width) + (q * cell + ox + x)) * 4;
      const di = (y * cell + x) * 4;
      imd.data[di] = data[si]; imd.data[di + 1] = data[si + 1];
      imd.data[di + 2] = data[si + 2]; imd.data[di + 3] = data[si + 3];
      if (data[si + 3] >= 8) used = true;
    }
    cx.putImageData(imd, 0, 0);
    cells.push({ index: r * cols + q, col: q, row: r, used, cv: ccv });
  }
  return { cols, rows, cells };
}
function sheetCur() { return sheetFiles[sheetTab]; }
function bestSheetCell(img) {
  const span = Math.min(img.naturalWidth || 0, img.naturalHeight || 0);
  if (span >= 16) return 16;
  return 8;
}
function resliceSheet(f) {
  const ox = +($("sheet-ox")?.value || 0), oy = +($("sheet-oy")?.value || 0);
  f.grid = sliceSheetCells(f.img, f.cell, ox, oy);
  f.autoFitCell = false;
  if (!f.grid.cells.length) {
    const fit = bestSheetCell(f.img);
    if (fit !== f.cell) {
      f.cell = fit;
      f.grid = sliceSheetCells(f.img, f.cell, ox, oy);
      f.autoFitCell = true;
    }
  }
  f.sel = new Set();
}
function renderSheetTabs() {
  const box = $("sheet-tabs"); box.innerHTML = "";
  sheetFiles.forEach((f, i) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = f.name.slice(0, 14) || ("Sheet " + (i + 1));
    b.className = i === sheetTab ? "on" : "";
    b.onclick = () => { sheetTab = i; renderSheetTabs(); renderSheetGrid(); syncSheetSizes(); };
    box.appendChild(b);
  });
  box.style.display = sheetFiles.length > 1 ? "" : "none";
}
function syncSheetSizes() {
  const f = sheetCur(); if (!f) return;
  document.querySelectorAll("#sheet-cellsizes button").forEach(b => {
    const v = b.dataset.c;
    b.classList.toggle("on", (v === "pico" && f.pico) || (+v === f.cell && !f.pico));
  });
}
function renderSheetGrid() {
  const f = sheetCur(); if (!f) return;
  const showEmpty = $("sheet-showempty").checked;
  const usedCount = f.grid.cells.reduce((n, cell) => n + (cell.used ? 1 : 0), 0);
  $("sheet-hint").textContent =
    f.grid.cols + "×" + f.grid.rows + " = " + f.grid.cells.length + " cells" +
    (f.pico ? " — PICO-8 sheet" : "") + " · " + f.cell + "px → 32px" +
    (f.autoFitCell ? " · auto-fit to image" : "") +
    (!showEmpty && !usedCount ? " · auto-showing all cells" : "");
  const g = $("sheet-grid"); g.innerHTML = "";
  const revealAll = !showEmpty && !usedCount;
  f.grid.cells.forEach(cell => {
    if (!cell.used && !showEmpty && !revealAll) return;
    const cv = cell.cv;
    cv.classList.toggle("sel", f.sel.has(cell.index));
    cv.title = "cell " + cell.index;
    cv.onclick = () => {
      f.sel.has(cell.index) ? f.sel.delete(cell.index) : f.sel.add(cell.index);
      cv.classList.toggle("sel");
      renderSheetSelInfo();
    };
    g.appendChild(cv);
  });
  renderSheetSelInfo();
}
function renderSheetSelInfo() {
  const f = sheetCur();
  const n = f ? f.sel.size : 0;
  const usedCount = f ? f.grid.cells.reduce((m, cell) => m + (cell.used ? 1 : 0), 0) : 0;
  $("sheet-selinfo").textContent = n
    ? n + " selected — role: " + sheetRole
    : (!f || f.grid.cells.length)
      ? (!usedCount && f && !$("sheet-showempty").checked)
        ? "tap cells to select them — no solid cells were detected, so all cells are shown"
        : "tap cells to select them"
      : "no cells yet — try 8px, PICO-8, or a larger source image";
}
async function buildSheetRoles() {
  if (!presets.length) {
    const r = await api("/api/presets");
    presets = r.presets || [];
  }
  const box = $("sheet-roles"); box.innerHTML = "";
  presets.forEach(p => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = p.label; b.title = p.hint;
    b.className = p.id === sheetRole ? "on" : "";
    b.onclick = () => { sheetRole = p.id; buildSheetRoles(); renderSheetSelInfo(); };
    box.appendChild(b);
  });
}
function renderSheetPicks() {
  const box = $("sheet-picks"); box.innerHTML = "";
  sheetPicks.forEach((p, i) => {
    const d = document.createElement("div");
    d.className = "pick";
    d.innerHTML = "<b>" + (p.kind === "anim" ? "🎞" : "▦") + "</b> " +
      p.name + " <i>(" + p.preset + (p.kind === "anim" ? ", " + p.count + "f" : "") + ")</i> ";
    const x = document.createElement("span");
    x.textContent = "×"; x.title = "remove";
    x.onclick = () => { sheetPicks.splice(i, 1); renderSheetPicks(); };
    d.appendChild(x);
    box.appendChild(d);
  });
  $("sheet-import").textContent = "Import" + (sheetPicks.length ? " (" + sheetPicks.length + ")" : "");
}
function sheetPickName(base, n) {
  base = (base || "sprite").slice(0, 24);
  return n > 1 ? (base + " " + n).slice(0, 24) : base;
}
$("btn-sheet").onclick = () => $("sheet-files").click();
$("sheet-files").onchange = async e => {
  sheetFiles = []; sheetPicks = []; sheetTab = 0;
  const files = [...e.target.files].slice(0, 4);
  for (const f of files) {
    if (f.size > 8000000) { toast(f.name + " too big — skipped"); continue; }
    const norm = await normalizeSheet(await readFile(f));
    if (!norm) { toast("couldn't read " + f.name); continue; }
    const sf = { name: f.name.replace(/\.[^.]+$/, ""), dataUrl: norm.dataUrl,
                 img: norm.img, cell: bestSheetCell(norm.img), pico: false,
                 sel: new Set(), autoFitCell: false };
    // wait for the image to be fully decodable at natural size
    await new Promise(res => {
      if (norm.img.complete && norm.img.naturalWidth) res();
      else { norm.img.onload = res; norm.img.onerror = res; }
    });
    if (!norm.img.naturalWidth) { toast("couldn't read " + f.name); continue; }
    resliceSheet(sf);
    sheetFiles.push(sf);
  }
  e.target.value = "";
  if (!sheetFiles.length) return;
  $("sheet-form").hidden = false;
  $("sheet-name").value = sheetFiles[0].name.slice(0, 24);
  renderSheetTabs(); renderSheetGrid(); syncSheetSizes();
  buildSheetRoles(); renderSheetPicks();
};
document.querySelectorAll("#sheet-cellsizes button").forEach(b => {
  b.onclick = () => {
    const f = sheetCur(); if (!f) return;
    if (b.dataset.c === "pico") { f.cell = 8; f.pico = true; }
    else { f.cell = +b.dataset.c; f.pico = false; }
    resliceSheet(f); renderSheetGrid(); syncSheetSizes();
  };
});
$("sheet-showempty").onchange = renderSheetGrid;
// v5.61.0: grid offset for misaligned sheets — Lloyd's fix
$("sheet-offset-apply").onclick = () => {
  const f = sheetCur(); if (!f) return;
  resliceSheet(f); renderSheetGrid(); syncSheetSizes();
  toast("grid offset applied");
};
$("sheet-addtiles").onclick = () => {
  const f = sheetCur(); if (!f || !f.sel.size) { toast("select some cells first"); return; }
  const base = $("sheet-name").value.trim() || f.name;
  const idx = [...f.sel].sort((a, b) => a - b);
  idx.forEach((ci, i) => sheetPicks.push({
    sheet: sheetTab, kind: "tile", index: ci,
    name: sheetPickName(base, idx.length > 1 ? i + 1 : 1), preset: sheetRole }));
  f.sel.clear(); renderSheetGrid(); renderSheetPicks();
  toast(idx.length + (idx.length === 1 ? " tile" : " tiles") + " queued");
};
$("sheet-mkanim").onclick = () => {
  const f = sheetCur(); if (!f || f.sel.size < 2) { toast("select 2+ cells in a row"); return; }
  const idx = [...f.sel].sort((a, b) => a - b);
  for (let i = 1; i < idx.length; i++)
    if (idx[i] !== idx[i - 1] + 1) { toast("cells must be consecutive — pick a run"); return; }
  sheetPicks.push({ sheet: sheetTab, kind: "anim", start: idx[0], count: idx.length,
    name: ($("sheet-name").value.trim() || f.name).slice(0, 24), preset: sheetRole });
  f.sel.clear(); renderSheetGrid(); renderSheetPicks();
  toast("🎞 " + idx.length + "-frame animation queued");
};
$("sheet-cancel").onclick = () => {
  $("sheet-form").hidden = true; sheetFiles = []; sheetPicks = [];
};
$("sheet-import").onclick = async () => {
  if (!sheetPicks.length) { toast("queue some tiles first"); return; }
  const bySheet = {};
  sheetPicks.forEach(p => {
    const q = { kind: p.kind, name: p.name, preset: p.preset };
    if (p.kind === "anim") {
      q.start = p.start; q.count = p.count;
      q.frame_ms = Math.max(80, Math.min(2000, +$("sheet-ms").value || 400));
    } else q.index = p.index;
    (bySheet[p.sheet] = bySheet[p.sheet] || []).push(q);
  });
  const sheets = Object.entries(bySheet).map(([si, picks]) => ({
    image: sheetFiles[si].dataUrl, cell: sheetFiles[si].cell, picks }));
  const r = await api("/api/sprite/import", { sheets, scope: importScope });
  if (!r.ok) { toast("import failed: " + (r.error || "unknown")); return; }
  $("sheet-form").hidden = true; sheetFiles = []; sheetPicks = [];
  await loadCustomTiles();
  buildPalette();
  const first = (r.tiles || [])[0];
  if (first && first.id != null) {
    selTile = first.id;
    const objectRole = ["character", "creature", "object", "inventory"].includes(first.preset);
    // v5.26: the import lands on its ONE home tab (a floor goes to Tiles,
    // not Objects) — the server's tab field is authoritative.
    layer = first.tab || (objectRole ? "objects" : "tiles");
    selByLayer[layer] = selTile;
    if (brushTool === "erase") setBrushTool(lastBrush);   // v5.45
    document.querySelectorAll("#layer-seg button").forEach(b =>
      b.classList.toggle("on", b.dataset.layer === layer));
    buildPalette();
    render();
    // v5.29: guardrail corrections ride along — he needs to know a tile
    // landed somewhere other than its name implied.
    const note = (r.notes || [])[0];
    toast("🧩 imported " + r.count + (r.count === 1 ? " tile" : " tiles") +
          " — selected and ready to place" +
          (note ? " · " + note : ""));
  } else {
    toast("🧩 import returned no usable tile");
  }
};

// ---- v3.3: custom tile manager (rename / change type / delete) ---------------
$("btn-custom-edit").onclick = () => {
  customEditMode = !customEditMode;
  $("btn-custom-edit").textContent = customEditMode ? "Done" : "Edit";
  $("paint-strip").classList.toggle("editing", customEditMode);
  $("tile-edit-form").hidden = true; editingTile = null;
  buildCustomTiles();
};
function openTileEditor(id) {
  editingTile = customById[id];
  if (!editingTile) return;
  editPreset = editingTile.preset;
  editHeight = tileHt(editingTile.id);   // v5.10: per-tile height stepper
  syncHeightUI();
  $("tile-edit-form").hidden = false;
  $("tile-edit-name").value = editingTile.name;
  buildTileEditHome(editingTile.subcategory || "other");  // v5.29
  // v3.8: Share publishes to the shared library; shared tiles can come home
  $("tile-edit-share").textContent =
    (editingTile.scope || "local") === "shared" ? "Make private" : "Share";
  buildTileEditPresets();
}
// v5.29: the tile's home, hand-picked — every subcategory is choosable,
// grouped by tab. The server validates the pick (guardrails: a chest
// can't land in creatures) and the save toasts if it moved the tile.
// The pick is only sent when the user actually touched the dropdown —
// otherwise a rename keeps re-deriving the home from the new name.
let homeTouched = false;
function buildTileEditHome(cur) {
  const sel = $("tile-edit-home"); sel.innerHTML = "";
  homeTouched = false;
  sel.onchange = () => { homeTouched = true; };
  const tabName = { tiles: "Tiles", objects: "Objects", characters: "Characters" };
  for (const tab of ["tiles", "objects", "characters"]) {
    const subs = Object.keys(SUBCAT_TABS).filter(s => SUBCAT_TABS[s] === tab);
    const ordered = (SUBCAT_ORDER[tab] || [])
      .concat(subs.filter(s => !(SUBCAT_ORDER[tab] || []).includes(s)));
    if (!ordered.length) continue;
    const g = document.createElement("optgroup");
    g.label = tabName[tab] || tab;
    for (const s of ordered) {
      const o = document.createElement("option");
      o.value = s; o.textContent = SUBCAT_LABEL[s] || s;
      if (s === cur) o.selected = true;
      g.appendChild(o);
    }
    sel.appendChild(g);
  }
}
$("tile-edit-share").onclick = async () => {
  if (!editingTile) return;
  const cur = editingTile.scope || "local";
  const target = cur === "shared" ? "local" : "shared";
  const r = await api("/api/custom/share", { id: editingTile.id, scope: target });
  if (!r.ok) { toast("couldn't move it: " + (r.error || "unknown")); return; }
  const kept = editingTile.id;
  $("tile-edit-form").hidden = true; editingTile = null;
  await loadCustomTiles();
  selTile = kept;
  buildPalette();
  toast(target === "shared"
    ? "published — the shared library gets it on the next pull"
    : "back on this device only");
};
function buildTileEditPresets() {
  const box = $("tile-edit-presets"); box.innerHTML = "";
  presets.forEach(p => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = p.label; b.title = p.hint;
    b.className = p.id === editPreset ? "on" : "";
    b.onclick = ev => { ev.preventDefault(); editPreset = p.id; buildTileEditPresets(); };
    box.appendChild(b);
  });
}
// v5.10: per-tile height stepper (-2..3) — explicit override, saved with the tile
let editHeight = 0;
function syncHeightUI() {
  editHeight = Math.max(-2, Math.min(3, editHeight));
  $("tile-h-val").textContent = (editHeight > 0 ? "+" : "") + editHeight;
  $("tile-h-name").textContent = HEIGHT_NAMES[String(editHeight)] || "";
}
$("tile-h-minus").onclick = ev => { ev.preventDefault(); editHeight--; syncHeightUI(); };
$("tile-h-plus").onclick = ev => { ev.preventDefault(); editHeight++; syncHeightUI(); };
$("tile-edit-done").onclick = () => { $("tile-edit-form").hidden = true; editingTile = null; };
$("tile-edit-save").onclick = async () => {
  if (!editingTile) return;
  const body = {
    id: editingTile.id,
    name: $("tile-edit-name").value.trim().slice(0, 24),
    preset: editPreset,
    height: editHeight,   // v5.10: explicit per-tile height
  };
  // v5.29: hand-picked home goes along only when he touched the picker —
  // an untouched picker means the rename re-derives the category instead.
  if (homeTouched) body.subcategory = $("tile-edit-home").value;
  const r = await api("/api/custom/update", body);
  if (!r.ok) { toast("couldn't save: " + (r.error || "unknown")); return; }
  const renamed = editingTile.id;
  $("tile-edit-form").hidden = true; editingTile = null;
  await loadCustomTiles();
  await refreshHeight();   // v5.10: faces/shadows/overlay follow the new height
  selTile = renamed;
  buildPalette();
  // v5.29: the guardrail note explains a correction ("a chest can't land
  // in creatures") — it replaces the plain "saved", not hides behind it.
  toast(r.note || "saved");
};
$("tile-edit-delete").onclick = async () => {
  if (!editingTile) return;
  if (!confirm("Delete '" + editingTile.name + "'? It comes off the map too.")) return;
  const gone = editingTile.id;
  const r = await api("/api/custom/delete", { id: gone });
  if (!r.ok) { toast("couldn't delete: " + (r.error || "unknown")); return; }
  $("tile-edit-form").hidden = true; editingTile = null;
  await loadCustomTiles();
  if (selTile === gone) selTile = defaultBrush(layer);
  buildPalette(); render();
  toast("deleted");
};

// ---- toolbar wiring ----------------------------------------------------------
document.querySelectorAll("#layer-seg button").forEach(b => {
  b.onclick = () => {
    selByLayer[layer] = selTile;   // v3.1: each layer remembers its brush
    document.querySelectorAll("#layer-seg button").forEach(x => x.classList.remove("on"));
    b.classList.add("on"); layer = b.dataset.layer;
    $("layer-hint").textContent = LAYER_HINTS[layer];
    const st = selByLayer[layer];
    selTile = (st != null) ? st : defaultBrush(layer);
    buildPalette(); render();
    syncSheetViewToLayer();   // v5.61.0: sheet follows the layer
  };
});
$("btn-eraser").onclick = () => {
  // v5.45: the tray Eraser button is the same tool as the brush bar's —
  // toggling off hands the last real brush back.
  setBrushTool(brushTool === "erase" ? lastBrush : "erase");
  toast(brushTool === "erase" ? "eraser on" : "eraser off");
};
// v5.0: undo/redo are top-bar citizens now — one pair of functions drives
// the top-bar buttons and the menu copies, and refreshAll() reloads every
// aspect of the design they can change.
async function doUndo() {
  // v5.21.3: a dead server used to make this die silently (unhandled
  // rejection). The sticky banner now owns that case — here we just make
  // sure a throw never escapes as silence.
  try {
    const r = await api("/api/undo", {});
    if (!r.ok) toast("nothing to undo"); else Sfx.undo();
    await refreshAll();
  } catch (e) { /* banner is up — nothing more to say */ }
}
async function doRedo() {
  try {
    const r = await api("/api/redo", {});
    if (!r.ok) toast("nothing to redo"); else Sfx.redo();
    await refreshAll();
  } catch (e) { /* banner is up — nothing more to say */ }
}
$("btn-undo").onclick = doUndo;
$("btn-redo").onclick = doRedo;
$("btn-undo2").onclick = doUndo;
$("btn-redo2").onclick = doRedo;
$("btn-clear").onclick = async () => {
  if (!confirm("Clear the " + layer + " layer? (undoable)")) return;
  await api("/api/clear_layer", { layer }); await refresh(); toast("layer cleared");
};
function zoomCenter(d) {
  manualZoom = true;
  // v5.41: say why zoom-in stops on huge maps instead of silently ignoring it
  if (d > 0 && tilePx >= maxTilePx() && maxTilePx() < 64)
    { toast("max zoom-in for a " + W + "×" + H + " map"); return; }
  const r = stage.getBoundingClientRect();
  zoomAt(r.left + r.width / 2, r.top + r.height / 2, tilePx + d);
}
$("zoom-in").onclick  = () => zoomCenter(8);
$("zoom-out").onclick = () => zoomCenter(-8);
$("zoom-fit").onclick = () => { manualZoom = false; panX = 0; panY = 0; fitTiles(); render(); toast("fit to screen"); };
// v5.51.1: grid lines toggle — per-device, default on (the historical look).
let showGrid = true;
try { showGrid = localStorage.getItem("crumbs.showGrid") !== "0"; } catch (e) {}
function applyGridBtn() { const b = $("btn-grid"); if (b) b.classList.toggle("off", !showGrid); }
$("btn-grid").onclick = () => {
  showGrid = !showGrid;
  try { localStorage.setItem("crumbs.showGrid", showGrid ? "1" : "0"); } catch (e) {}
  applyGridBtn(); markBaseDirty(); queueRender();
  toast(showGrid ? "grid on" : "grid off");
};
applyGridBtn();
$("btn-gen").onclick = async () => {
  // v5.7: busy indicator — at 64x64 the post-generate chain takes seconds
  // on the phone with zero feedback, which reads as "broken". Disable the
  // button and toast immediately so a tap always answers.
  const genBtn = $("btn-gen");
  if (genBtn.disabled) return;
  genBtn.disabled = true;
  toast("generating…");
  Sfx.generate();
  try {
  const seedRaw = $("seed").value.trim();
  const preset = $("gen-preset").value || undefined;  // v5.16
  // v5.61: entity placement selectors
  const entities = {
    trees: $("gen-ent-trees").checked,
    animals: $("gen-ent-animals").checked,
    creatures: $("gen-ent-creatures").checked,
    characters: $("gen-ent-characters").checked,
  };
  const r = await api("/api/generate", { biome: $("biome").value, seed: seedRaw === "" ? null : parseInt(seedRaw, 10), preset, entities });
  if (r.ok) {
    $("seed").value = r.seed;   // v5.29: a blank seed still shows the real one — reproducible
    await refresh();
    await loadTraits();   // v4.0: fresh build, fresh nature
    await loadWorld();    // v4.0: fresh build, default meters
    await loadNatural();  // v5.0: the seed's ground for the eraser
    splashStep(80, "Loading map data\u2026");
    // v3.1: the palette follows the generated biome
    currentTheme = r.biome || "dungeon"; $("theme-sel").value = currentTheme; markBaseDirty();
    if (layer === "tiles" || layer === "colors") { selTile = defaultBrush(layer); selByLayer[layer] = selTile; }
    buildPalette();
    // v3.7: fresh build — apply the user's saved rule defaults, if any
    const def = myDefaults();
    if (def) await setRules(def);
    // v5.61: report entity placement
    const ent = r.entities || {};
    const entMsg = (ent.trees || ent.movers)
      ? ` (+${ent.trees || 0} trees, +${ent.movers || 0} movers)`
      : "";
    toast("generated " + r.biome + entMsg);
  } else { toast("generate failed"); Sfx.error(); }
  } finally {
    genBtn.disabled = false;
  }
};
// v5.23.3: non-destructive biome overlay. Objects/collision stay intact.
$("btn-biome-overlay").onclick = async () => {
  const preset = $("gen-preset").value || undefined;
  const biome = $("biome").value;
  const seedRaw = $("seed").value.trim();
  const mode = prompt("Apply biome to current map:\n\nempty = paint only blank tiles\nreplace = replace ground/tile layer\n\nEnter empty or replace:", "empty");
  if (mode !== "empty" && mode !== "replace") { toast("overlay cancelled"); return; }
  // v5.61.0: reuse the Map gen entity checkboxes for the overlay
  const entities = {
    trees: $("gen-ent-trees")?.checked ?? true,
    animals: $("gen-ent-animals")?.checked ?? true,
    creatures: $("gen-ent-creatures")?.checked ?? true,
    characters: $("gen-ent-characters")?.checked ?? true,
  };
  const btn = $("btn-biome-overlay"); btn.disabled = true; btn.textContent = "Applying…";
  try {
    const r = await api("/api/generate-overlay", {biome, preset, seed: seedRaw === "" ? null : parseInt(seedRaw,10), mode, entities});
    if (!r.ok) { toast("overlay failed: " + (r.error || "unknown")); Sfx.error(); return; }
    $("seed").value = r.seed;   // v5.29: keep the seed visible and reproducible
    await refresh(); await loadNatural();
    currentTheme = r.biome || currentTheme; $("theme-sel").value = currentTheme; markBaseDirty();
    buildPalette(); render();
    const ent = r.entities ? ` (+${r.entities.trees} trees, +${r.entities.movers} movers)` : "";
    toast("applied " + r.biome + " (" + r.painted + " tiles)" + ent);
  } catch (e) { toast("overlay failed"); Sfx.error(); }
  finally { btn.disabled = false; btn.textContent = "Apply biome…"; }
};

// ---- v2.3: explicit Save / Save As / Load ------------------------------------
let currentFile = "hud_map.json";
function setFile(name) {
  currentFile = name;
  $("map-name").textContent = name;
}
async function doSave() {
  const r = await api("/api/save", { filename: currentFile });
  if (r.ok) { setFile(r.file); rememberLastMap(r.file); toast("saved " + r.file); pollStatus(); Sfx.save(); }
  else { toast("save failed"); Sfx.error(); }
}
async function doSaveAs() {
  const name = prompt("Save map as\u2026", currentFile);
  if (name === null) return;   // cancelled
  const r = await api("/api/save", { filename: name.trim() || currentFile });
  if (r.ok) { setFile(r.file); rememberLastMap(r.file); toast("saved " + r.file); pollStatus(); }
  else toast("save failed");
}
// ---- v5.47.2: last map per player ------------------------------------------
// Lloyd's call: the map he was on comes back on login / reload. Stored in
// localStorage keyed by username (Repair Law 18 — one player's key never
// steers another player's vault); "local" for single-user local mode. A
// stored name that no longer loads is forgotten and the default wins.
function lastMapKey() {
  const u = (typeof ME !== "undefined" && ME && ME.username) ? ME.username : "local";
  return "crumbs.lastMap." + u;
}
function rememberLastMap(file) {
  if (!file) return;
  try { localStorage.setItem(lastMapKey(), file); } catch (e) {}
}
function forgetLastMap() {
  try { localStorage.removeItem(lastMapKey()); } catch (e) {}
}
async function restoreLastMap() {
  // after authGate (ME known), before the first refresh: switch the server
  // to the stored map so refresh() paints it. Miss → forget, keep default.
  let file = null;
  try { file = localStorage.getItem(lastMapKey()); } catch (e) {}
  if (!file || file === currentFile) return;
  try {
    const r = await api("/api/load", { filename: file });
    if (r && r.ok) currentFile = file;
    else forgetLastMap();
  } catch (e) { forgetLastMap(); }
}
// v5.29: map loading is atomic — one veil, cache invalidation up front, one
// refresh. The old "warp" was render() running between /api/load and the
// follow-up fetches with stale height/visibility grids and base canvas.
let loadingMap = false;
function showVeil(text) { $("veil-text").textContent = text || "Loading…"; $("load-veil").hidden = false; }
function hideVeil() { $("load-veil").hidden = true; }
function friendlyName(file) {
  return String(file || "").replace(/\\/g, "/").split("/").pop()
    .replace(/\.(json|txt)$/i, "");
}
function fmtModified(ts) {
  if (!ts) return "date unknown";
  const d = new Date(ts * 1000);
  if (isNaN(d)) return "date unknown";
  return d.toLocaleString([], { month: "short", day: "numeric", year: "numeric",
                               hour: "numeric", minute: "2-digit" });
}
async function reloadMapView(file) {
  // v5.29: the second half of every map switch — invalidate every old-map
  // cache BEFORE the first draw, then one atomic refresh. Zoom is preserved
  // explicitly; the view re-corners and clamps to the new dims.
  setFile(file);
  heightGrid = null; visGrid = null; heightSig++;
  naturalGrid = [];
  panX = 0; panY = 0;
  await refreshAll();
  await refreshPortals();   // v5.29: pocket links ride the map
  clampPan(); layout();
  closeOverlays();
}
async function endMapSwitch() {
  hideVeil();
  const list = $("load-list");
  if (list) list.classList.remove("busy");
  loadingMap = false;
  renderLoadList();  // repaint badges / sort with the new current map
}
async function loadMapFile(file, opts) {
  if (loadingMap) return;
  if (!opts || !opts.keepTrail) { portalTrail = []; renderPortalTrail(); }  // v5.55
  loadingMap = true;
  $("load-list").classList.add("busy");
  showVeil("Loading " + friendlyName(file) + "…");
  try {
    const r = await api("/api/load", { filename: file });
    if (!r.ok) throw new Error(r.error || "load failed");
    await reloadMapView(file);
    rememberLastMap(file);
    toast("loaded " + file);
  } catch (e) { toast("load failed: " + (e.message || e)); Sfx.error(); }
  endMapSwitch();
}
// v5.55: portal trail — the way back out when editing inside a pocket map.
// Pushed on every edit-mode portal entry, popped by the floating chip.
// A manual load from the map list clears it (you chose your own path).
let portalTrail = [];
function renderPortalTrail() {
  let chip = $("portal-trail");
  if (!chip) {
    chip = document.createElement("button");
    chip.id = "portal-trail"; chip.type = "button";
    chip.style.cssText = "position:fixed;left:10px;top:56px;z-index:44;display:none;" +
      "padding:10px 14px;border-radius:12px;font-size:15px;";
    chip.onclick = () => {
      const prev = portalTrail.pop();
      renderPortalTrail();
      if (prev) loadMapFile(prev.file, { keepTrail: true });
    };
    document.body.appendChild(chip);
  }
  if (portalTrail.length > 10) portalTrail = portalTrail.slice(-10);
  const top = portalTrail[portalTrail.length - 1];
  chip.style.display = portalTrail.length ? "" : "none";
  if (top) {
    chip.textContent = "‹ " + friendlyName(top.file);
    chip.title = "Back to " + top.file;
  }
}
async function enterPortal(file, x, y) {
  // v5.29: edit-mode walk through a portal — the server saves the map we're
  // leaving first, then the same atomic refresh as a load.
  if (loadingMap) return;
  portalTrail.push({ file: currentFile });   // v5.55: remember the way back
  loadingMap = true;
  $("load-list").classList.add("busy");
  showVeil("Entering " + friendlyName(file) + "…");
  try {
    const r = await api("/api/portals/enter", { x, y });
    if (!r.ok) throw new Error(r.error || "enter failed");
    await reloadMapView(r.file);
    rememberLastMap(r.file);
    renderPortalTrail();   // v5.55: show the way back out
    toast("entered " + r.file);
  } catch (e) { portalTrail.pop(); renderPortalTrail(); toast("enter failed: " + (e.message || e)); Sfx.error(); }
  endMapSwitch();
}
async function warpRefresh(r) {
  // v5.29: play-mode portal warp — the server already switched maps mid-move,
  // so skip the walk animation and do the atomic refresh straight away.
  if (heroTimer) { clearInterval(heroTimer); heroTimer = null; }
  showVeil("Entering " + friendlyName(r.warp.file) + "…");
  try {
    await reloadMapView(r.warp.file);
    rememberLastMap(r.warp.file);
    hero = { x: r.x, y: r.y };
    heroSwimming = false; heroInDeep = false;
    npcs = []; await buildNpcs();   // the pocket has its own cast
    // v5.50: she stays home — back in her world, she walks back in
    melodyNpc = null; $("mel-talk").hidden = true;
    if (r.warp.file === melodyHomeMap) await spawnMelodyNpc();
    await refreshSight();
    syncMissionHud();
    toast("entered " + r.warp.file);
  } catch (e) { toast("warp failed: " + (e.message || e)); }
  hideVeil();
  render();
}
// v5.42: map kinds — worlds first, then pockets & interiors, the current
// map top of its group. Pure function (portal_client_test.js exercises it).
function groupMaps(maps) {
  const worlds = [], pockets = [];
  for (const m of (maps || []))
    (((m.kind === "pocket") || (m.kind === "interior")) ? pockets : worlds).push(m);
  const sortFn = (a, b) =>
    ((b.file === currentFile) - (a.file === currentFile)) ||
    ((b.modified || 0) - (a.modified || 0));
  worlds.sort(sortFn); pockets.sort(sortFn);
  return [{ title: "Worlds", maps: worlds },
          { title: "Pockets & interiors", maps: pockets }];
}
async function renderLoadList() {
  const list = $("load-list");
  list.innerHTML = "";
  renderBackups();  // v5.16: backups live under the maps
  renderNeighborEditor();  // v5.42: this map's edge links
  try {
    const m = await api("/api/maps");
    if (!m.maps.length) { list.innerHTML = "<small>no saved maps yet</small>"; return; }
    // v5.42: worlds first, then pockets & interiors — the map you were
    // just editing stays at the top of its group.
    for (const group of groupMaps(m.maps)) {
      if (!group.maps.length) continue;
      const head = document.createElement("div");
      head.className = "tray-head";
      head.textContent = group.title;
      list.appendChild(head);
      group.maps.forEach(mp => {
      const row = document.createElement("div");
      const isCur = mp.file === currentFile;
      row.className = "maprow" + (isCur ? " cur" : "");
      const dims = (mp.width && mp.height) ? mp.width + "\u00d7" + mp.height : "—";
      // v5.29: textContent throughout — no raw HTML from map metadata.
      const img = document.createElement("img");
      img.className = "thumb"; img.alt = "";
      img.src = "/api/map/thumb?file=" + encodeURIComponent(mp.file);
      img.onerror = () => {   // v5.29: broken thumbs get a visible fallback
        const fb = document.createElement("div");
        fb.className = "thumb-fallback"; fb.textContent = "\ud83d\uddfa";
        img.replaceWith(fb);
      };
      const info = document.createElement("div");
      info.className = "minfo";
      const nameEl = document.createElement("div");
      nameEl.className = "mname";
      nameEl.textContent = friendlyName(mp.file);
      if (isCur) {
        const badge = document.createElement("span");
        badge.className = "curbadge"; badge.textContent = "current";
        nameEl.appendChild(badge);
      }
      if (mp.kind && mp.kind !== "overworld") {   // v5.42: kind badge
        const kb = document.createElement("span");
        kb.className = "kindbadge"; kb.textContent = mp.kind;
        nameEl.appendChild(kb);
      }
      const meta = document.createElement("div");
      meta.className = "mmeta"; meta.textContent = dims;
      const date = document.createElement("div");
      date.className = "mdate"; date.textContent = fmtModified(mp.modified);
      info.appendChild(nameEl); info.appendChild(meta); info.appendChild(date);
      if (mp.description) {
        const d2 = document.createElement("div");
        d2.className = "mmeta"; d2.textContent = mp.description;
        info.appendChild(d2);
      }
      row.appendChild(img); row.appendChild(info);
      const acts = document.createElement("div");
      acts.className = "macts";
      const mk = (label, fn) => {
        const b = document.createElement("button");
        b.textContent = label; b.className = "ghost";
        b.onclick = e => { e.stopPropagation(); fn(); };
        acts.appendChild(b);
      };
      mk("Rename", async () => {
        const to = prompt("Rename to:", mp.file);
        if (!to || to === mp.file) return;
        const r = await api("/api/maps/rename", { from: mp.file, to });
        if (r.ok) { if (mp.file === currentFile) setFile(r.file); renderLoadList(); toast("renamed"); }
        else toast("rename failed: " + (r.error || ""));
      });
      mk("Copy", async () => {
        const r = await api("/api/maps/duplicate", { from: mp.file });
        if (r.ok) { renderLoadList(); toast("copied to " + r.file); }
        else toast("copy failed: " + (r.error || ""));
      });
      mk("Info", async () => {
        const author = prompt("Author (blank keeps):", "");
        const description = prompt("Description (blank keeps):", mp.description || "");
        if (author === null && description === null) return;
        const r = await api("/api/maps/meta", { file: mp.file,
          author: author || "", description: description || "" });
        if (r.ok) { renderLoadList(); toast("saved"); }
        else toast("info failed");
      });
      mk("Kind", async () => {   // v5.42: cycle overworld → pocket → interior
        const kinds = ["overworld", "pocket", "interior"];
        const next = kinds[(kinds.indexOf(mp.kind || "overworld") + 1) % kinds.length];
        const r = await api("/api/maps/meta", { file: mp.file, kind: next });
        if (r.ok) { renderLoadList(); toast(friendlyName(mp.file) + " → " + next); }
        else toast("kind failed");
      });
      const del = document.createElement("button");
      del.textContent = "Del"; del.className = "ghost";
      del.onclick = async e => {
        e.stopPropagation();
        if (!confirm("Move " + mp.file + " to trash? (recoverable, never permanent)")) return;
        const r = await api("/api/maps/delete", { file: mp.file });
        if (r.ok) { renderLoadList(); toast("trashed"); }
        else toast("delete failed: " + (r.error || ""));
      };
      acts.appendChild(del);
      row.appendChild(acts);
      // v5.29: the whole row is the load button — one unambiguous target.
      row.onclick = () => { if (!loadingMap) loadMapFile(mp.file); };
      list.appendChild(row);
      });
    }
  } catch (e) { list.innerHTML = "<small>couldn't reach server</small>"; }
}
// v5.42: this map's edge neighbors — four fat-finger-friendly dropdowns.
// Walking off a linked edge crosses into that map on the opposite edge.
async function renderNeighborEditor() {
  const box = $("neighbor-editor");
  if (!box) return;
  box.innerHTML = "<small>loading…</small>";
  let maps = [], cur = {};
  try {
    const m = await api("/api/maps");
    maps = m.maps || [];
    const n = await api("/api/neighbors");
    cur = (n && n.ok && n.neighbors) || {};
  } catch (e) { box.innerHTML = "<small>couldn't reach server</small>"; return; }
  box.innerHTML = "";
  const edges = [["N", "North \u2191"], ["S", "South \u2193"],
                 ["E", "East \u2192"], ["W", "West \u2190"]];
  for (const [edge, label] of edges) {
    const row = document.createElement("div");
    row.className = "field";
    const lab = document.createElement("span");
    lab.className = "lbl"; lab.textContent = label;
    const sel = document.createElement("select");
    const none = document.createElement("option");
    none.value = ""; none.textContent = "— wall —";
    sel.appendChild(none);
    for (const mp of maps) {
      if (mp.file === currentFile) continue;  // a map can't neighbor itself
      const o = document.createElement("option");
      o.value = mp.file; o.textContent = friendlyName(mp.file);
      sel.appendChild(o);
    }
    sel.value = cur[edge] || "";
    if (sel.value && ![...sel.options].some(o => o.value === sel.value)) {
      // the linked map is gone — show it as broken, not silently dropped
      const o = document.createElement("option");
      o.value = sel.value;
      o.textContent = "\u26a0 " + sel.value + " (gone)";
      sel.appendChild(o);
    }
    sel.onchange = async () => {
      const r = await api("/api/neighbors/set",
                          { edge, target: sel.value || null });
      if (r.ok) toast(sel.value ? (label + " \u2192 " + friendlyName(sel.value))
                                : (label + " is a wall again"));
      else { toast("neighbor failed: " + (r.error || "")); renderNeighborEditor(); }
    };
    row.appendChild(lab); row.appendChild(sel);
    box.appendChild(row);
  }
}
$("btn-new-map").onclick = async () => {   // v5.42: brand-new blank map
  const name = prompt("New map name:");
  if (!name || !name.trim()) return;
  const dims = prompt("Size (W×H):", "25×15");
  let w = 25, h = 15;
  if (dims) {
    const mm = dims.match(/(\d+)\s*[x×, ]\s*(\d+)/);
    if (mm) { w = parseInt(mm[1], 10); h = parseInt(mm[2], 10); }
  }
  const r = await api("/api/maps/create",
                      { name: name.trim(), width: w, height: h });
  if (r.ok) { renderLoadList(); toast("created " + r.file); }
  else toast("create failed: " + (r.error || ""));
};
$("btn-new-interior").onclick = async () => {   // v5.55: Steph's direct path —
  const name = prompt("Interior name:", "interior");   // create the inside without
  if (!name || !name.trim()) return;                   // the portal-tool scavenger hunt
  const r = await api("/api/maps/create",
                      { name: name.trim(), width: 24, height: 24, kind: "interior" });
  if (r.ok) { renderLoadList(); toast("created " + r.file + " — tap it in the list to enter"); }
  else toast("create failed: " + (r.error || ""));
};
function escHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
$("btn-import-map").onclick = () => $("file-import-map").click();
$("file-import-map").onchange = async e => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const r = await api("/api/maps/import", { filename: f.name, data });
    if (r.ok) { renderLoadList(); toast("imported " + r.file); }
    else toast("import failed: " + (r.error || ""));
  } catch (err) { toast("that file isn't a map"); }
};
$("btn-resize").onclick = async () => {
  const r = await api("/api/resize", { width: parseInt($("rw").value, 10), height: parseInt($("rh").value, 10) });
  if (r.ok) { panX = 0; panY = 0; await refresh(); await loadNatural(); toast("resized " + r.width + "x" + r.height + " \u2014 map kept"); }
};
// v1.8: stop the server from the page — saves first, then your a-Shell prompt comes back
$("btn-stop").onclick = async () => {
  if (!confirm("Stop the HUD server? The page goes dead until you restart it.")) return;
  try { await api("/api/shutdown", {}); } catch (e) { /* server is going away */ }
  toast("server stopping — restart it in a-Shell when ready");
};
// v5.19: restart the server from the page — it re-execs itself, then the
// page polls /api/status and reloads when the new process answers.
// v5.24: wait for a NEW instance id, not any 200 — the old process answers
// during the restart gap, and that answer is not "back".
$("btn-restart").onclick = async () => {
  if (!confirm("Restart the HUD server? Dirty work is saved first.")) return;
  let rr = null;
  try { rr = await api("/api/restart", {}); } catch (e) { /* server is going away */ }
  if (rr && !rr.ok && /write key/i.test(rr.error || "")) {
    // v5.50.15: same public-mode lock as installs — say where the key lives
    // instead of waiting 45s on a restart that was never allowed.
    closeOverlays();
    $("update-title").textContent = "That needs the write key";
    $("update-notes").innerHTML = writeKeyHelpHtml();
    $("btn-update-install").style.display = "none";
    toggleOverlay("sheet-update");
    Sfx.error();
    return;
  }
  toast("restarting — waiting for the NEW server instance\u2026");
  const w = await waitForNewInstance(rr && rr.old_instance, rr && rr.expect_version, 45000);
  if (w.ok) { location.reload(); return; }
  toast(w.wrongVersion
    ? "server came back as v" + w.wrongVersion + " — not what was expected"
    : "server didn't come back — restart it in a-Shell");
  Sfx.error();
};
document.querySelectorAll("#collide-palette .sw").forEach(d => {
  d.onclick = () => {
    selCollide = parseInt(d.dataset.cv, 10); if (brushTool === "erase") setBrushTool(lastBrush);   // v5.45
    document.querySelectorAll("#collide-palette .sw").forEach(x => x.classList.remove("sel"));
    d.classList.add("sel");
  };
});
$("btn-link").onclick = () => {
  linkCollision = !linkCollision;
  $("btn-link").textContent = "Stamp collision: " + (linkCollision ? "on" : "off");
  $("btn-link").classList.toggle("on", linkCollision);
  toast(linkCollision ? "painting now stamps " + (selCollide === 2 ? "locked" : "solid") + " collision too"
                      : "collision stamp off");
};

// ---- v2.0 trays & dropdown menu ------------------------------------------------
function closeOverlays() {
  // v5.57 (A-1): #panel-sheet is covered too — its scrim taps used to leave
  // it stranded open with no way back except re-tapping ◨.
  document.querySelectorAll(".tray.open, .sheet.open, #panel-sheet.open, .menu-drop.open, .mtop.open")
    .forEach(el => el.classList.remove("open"));
  document.body.classList.remove("panel-open");  // v5.61.0: zoom cluster back
  $("scrim").classList.remove("on");
  dodgeMelFab();   // v5.50: a closed tray hands the Mel button back its park
  dodgePlayFab();  // v5.50.8: same for the draggable Play button
}
function toggleOverlay(id) {
  const el = $(id);
  const wasOpen = el.classList.contains("open");
  closeOverlays();
  if (!wasOpen) {
    el.classList.add("open"); $("scrim").classList.add("on");
    // v5.57 (A-7): move focus into the opened sheet so keyboard and screen-
    // reader users land in the dialog, not behind it.
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    try { el.focus({ preventScroll: true }); } catch (e) {}
  }
  dodgeMelFab();   // v5.50: an open tray moves the Mel button clear of it
  dodgePlayFab();  // v5.50.8: same for the draggable Play button
  // v5.58 (C-2): reader pagers re-render on open — content may have grown
  if (typeof readerPagers !== "undefined") readerPagers.forEach(p => p.render());
}

// ---- v5.58 (C-2): reader pager --------------------------------------------
// Paged navigation for long reader sheets (pilots: Log, Rules). The content's
// child blocks are chunked into pages; the pager (‹ / "Page n of m" / dots /
// ›) replaces momentum scroll, so the black-void scroll flash is gone by
// construction on pilot sheets. Page turns never exit — ‹ Back still does.
// Dots carry text aria-labels; the numeric label is never color-only (A-6).
var readerPagers = [];
var rulesPagerPlay = null, rulesPagerGame = null, logPager = null;
function initReaderPager(sheetId, contentSel, perPage) {
  const sheet = $(sheetId);
  const content = sheet ? sheet.querySelector(contentSel) : null;
  if (!sheet || !content) return null;
  const pager = { sheetId, page: 0,
    blocks() {
      return Array.from(content.children).filter(k => !k.classList.contains("rpager"));
    },
    pages() {
      const bs = pager.blocks(), out = [];
      for (let i = 0; i < bs.length; i += perPage) out.push(bs.slice(i, i + perPage));
      return out.length ? out : [[]];
    },
    render() {
      const ps = pager.pages();
      if (pager.page >= ps.length) pager.page = ps.length - 1;
      if (pager.page < 0) pager.page = 0;
      pager.blocks().forEach(k => { k.style.display = "none"; });
      ps[pager.page].forEach(k => { k.style.display = ""; });
      let nav = sheet.querySelector(":scope > .rpager");
      if (!nav) {
        nav = document.createElement("div");
        nav.className = "rpager";
        nav.setAttribute("role", "navigation");
        nav.setAttribute("aria-label", "Sheet pages");
        nav.innerHTML =
          '<button type="button" class="rprev" aria-label="Previous page">‹</button>' +
          '<span class="rpagenum" aria-live="polite"></span>' +
          '<span class="rdots" aria-hidden="true"></span>' +
          '<button type="button" class="rnext" aria-label="Next page">›</button>';
        nav.querySelector(".rprev").onclick = e => { e.stopPropagation(); pager.page--; pager.render(); buzz(8); };
        nav.querySelector(".rnext").onclick = e => { e.stopPropagation(); pager.page++; pager.render(); buzz(8); };
        sheet.appendChild(nav);
      }
      nav.querySelector(".rpagenum").textContent = "Page " + (pager.page + 1) + " of " + ps.length;
      const dots = nav.querySelector(".rdots");
      dots.innerHTML = "";
      if (ps.length > 1 && ps.length <= 12) {
        ps.forEach((_, i) => {
          const d = document.createElement("button");
          d.type = "button";
          d.className = "rdot" + (i === pager.page ? " on" : "");
          d.setAttribute("aria-label", "Go to page " + (i + 1) + " of " + ps.length);
          d.onclick = e => { e.stopPropagation(); pager.page = i; pager.render(); buzz(8); };
          dots.appendChild(d);
        });
      }
      const active = ps.length > 1;
      nav.style.display = active ? "" : "none";
      // paged sheets don't scroll — the pager IS the navigation
      content.style.overflowY = active ? "hidden" : "";
      sheet.style.overflowY = active ? "hidden" : "";
    }
  };
  // live content (the log grows) re-pages without losing your place;
  // render() only touches display styles, so this never loops.
  new MutationObserver(() => pager.render()).observe(content, { childList: true });
  readerPagers.push(pager);
  pager.render();
  return pager;
}
function initReaderPagers() {
  logPager = initReaderPager("sheet-log", "#log-list", 8);
  rulesPagerPlay = initReaderPager("sheet-rules", "#rules-tab-play", 6);
  rulesPagerGame = initReaderPager("sheet-rules", "#rules-tab-game", 6);
}
// v5.20: Windows-style menu bar — each top label toggles its own dropdown
document.querySelectorAll(".mtop").forEach(b => {
  b.onclick = () => {
    // v5.47: animation lives in the one bottom sheet now — not a dropdown
    if (b.dataset.menu === "m-anim") { openSheet("anim"); return; }
    const wasOpen = $(b.dataset.menu).classList.contains("open");
    toggleOverlay(b.dataset.menu);
    b.classList.toggle("open", !wasOpen);
  };
});
// v5.47: the tile tray lives in the one bottom sheet now
$("tab-left").onclick = () => openSheet("tiles");
$("tab-right").onclick = () => toggleOverlay("tray-right");
$("scrim").onclick = closeOverlays;
$("menu-setup").onclick = () => toggleOverlay("sheet-setup");
// ---- v5.8: sound controls (Setup sheet) ----
function sfxPaintUI() {
  $("sfx-mute").textContent = "Sound: " + (Sfx.isMuted() ? "off" : "on");
  $("sfx-amb").textContent = "Wind: " + (Sfx.ambOn() ? "on" : "off");
  $("sfx-vol").value = Math.round(Sfx.getVol() * 100);
}
$("sfx-mute").onclick = () => { Sfx.toggleMute(); sfxPaintUI(); };
$("sfx-amb").onclick = () => { Sfx.toggleAmb(); sfxPaintUI(); };
$("sfx-vol").oninput = (e) => Sfx.setVol(e.target.value / 100);
$("sfx-test").onclick = () => { Sfx.mumble(); Sfx.chirp(); Sfx.splash(); };
sfxPaintUI();
Sfx.syncAmb();   // restore wind if it was on
$("menu-save").onclick = () => { closeOverlays(); doSave(); };
$("menu-saveas").onclick = () => { closeOverlays(); doSaveAs(); };
// v5.20: reset map — the server archives the current build to .backup first,
// so Load can always bring it back
$("menu-new").onclick = async () => {
  if (!confirm("Start a new map? The current one is archived first — Load can bring it back.")) return;
  closeOverlays();
  const r = await api("/api/newmap", {});
  if (r.ok) {
    await refresh(); await loadTraits(); await loadWorld(); await loadNatural();
    buildPalette();
    toast("fresh blank map — old build archived");
  } else { toast("reset failed"); Sfx.error(); }
};
$("menu-load").onclick = () => { toggleOverlay("sheet-load"); renderLoadList(); };
// ---- Export preflight: save, validate, disclose asset-rights gaps, export.
let exportPreflightBusy = false;
async function preflightExport(target) {
  if (exportPreflightBusy) return;
  exportPreflightBusy = true;
  closeOverlays();
  try {
    toast("saving and checking export\u2026");
    const saved = await api("/api/save", { filename: currentFile });
    if (!saved || !saved.ok) {
      alert("Export stopped: the current world could not be saved. Check the server and try again.");
      return;
    }
    setFile(saved.file);
    rememberLastMap(saved.file);
    const qs = new URLSearchParams({ file: saved.file, target });
    const report = await api("/api/export/preflight?" + qs.toString());
    if (!report || !report.ok) {
      const blocked = (report && report.blockers || []).map(x => "\u2022 " + x.message);
      alert("Export blocked:\n\n" + (blocked.join("\n") || "The world could not be checked."));
      return;
    }
    const lines = [];
    lines.push((report.dimensions || []).join(" \u00d7 ") + " tiles \u00b7 " +
      report.used_tiles + " used tile types");
    (report.sources || []).forEach(s => {
      if (s.status === "known") lines.push("Known art license: " + s.name + " (" + s.license + ")");
    });
    (report.warnings || []).forEach(w => lines.push("\u2022 " + w.message));
    if (report.warnings && report.warnings.length) {
      if (!confirm("Export check for “" + friendlyName(saved.file) + "”:\n\n" +
          lines.join("\n") + "\n\nContinue with export?")) return;
    }
    let url;
    if (target === "png") {
      url = "/api/export/png?scale=4";
      toast(Math.max(W, H) * 128 > 4096
        ? "big map \u2014 exporting at reduced size\u2026"
        : "rendering PNG\u2026");
    } else if (target === "tiled") {
      url = "/api/export/tiled?file=" + encodeURIComponent(saved.file);
      toast("downloading Tiled JSON\u2026");
    } else {
      url = "/api/bundle/export?file=" + encodeURIComponent(saved.file);
      toast("building share bundle\u2026");
    }
    window.location.href = url;
  } catch (e) {
    toast("export check failed: " + (e.message || "server unavailable"));
    Sfx.error();
  } finally {
    exportPreflightBusy = false;
  }
}

// ---- v5.6: MVP finish — export, slots, validate, collision overlay, server log
$("menu-export").onclick = () => preflightExport("png");
// ---- v5.16: share key, engine exports, shareable bundles, backups ---------
$("menu-key").onclick = () => {
  closeOverlays();
  const cur = crumbsKey ? "(one is saved — blank clears it)" : "(none saved)";
  let k = prompt("Share key for this HUD " + cur + "\nBlank clears the saved key:", "");
  if (k === null) return;
  k = k.trim();  // v5.22.4: see the api() prompt — same keyboard trap
  crumbsKey = k;
  try {
    if (k) localStorage.setItem("crumbsKey", k);
    else localStorage.removeItem("crumbsKey");
  } catch (e) {}
  toast(k ? "share key saved on this device" : "share key cleared");
};
// v5.21: honest update flow — names the failing leg, shows what's new,
// lets the map save first, and offers rollback. One check, one decision.
function escHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function syncRollback(r) {
  const b = $("menu-rollback");
  if (b) b.disabled = !(r && r.ok && r.can_rollback);
}
let _serverVersionSeen = null;
let _serverReloadVersion = null;
async function updateCheck() {
  let r;
  try { r = await api("/api/update/check"); }
  catch (e) {
    // v5.21: this leg is phone -> HUD server, NOT GitHub — say so.
    toast("HUD server isn't answering — is it still running? Wake a-Shell, rerun python3 crumbs_hud.py, reload.");
    Sfx.error(); return null;
  }
  syncRollback(r);
  if (!r.ok) {
    toast("update check failed: " + (r.error || "unknown") + (r.hint ? " — " + r.hint : ""));
    Sfx.error(); return null;
  }
  const updateButton = $("menu-update");
  if (updateButton) updateButton.classList.toggle("update-ready", !!r.available || !!_serverReloadVersion);
  return r;
}
// v5.24: wait for a NEW server instance after an update/restart/rollback.
// The server re-execs into the new files ~0.4s after answering; during that
// gap the OLD process is still answering /api/status. A bare "server
// answered" is not proof we're back — only a different instance id (plus
// the expected version) is. Returns {ok} on the new instance,
// {wrongVersion} if something else booted, {timeout} if nothing new shows.
// oldInstance may be null when talking to a pre-5.24 server — then any
// status carrying an instance id proves the new build booted.
async function waitForNewInstance(oldInstance, expectVersion, timeoutMs) {
  const t0 = Date.now();
  for (;;) {
    await new Promise(res => setTimeout(res, 1000));
    let s = null;
    try { s = await api("/api/status"); } catch (e) { /* still down */ }
    if (s && s.instance && (!oldInstance || s.instance !== oldInstance)) {
      if (expectVersion && s.version !== expectVersion)
        return { wrongVersion: s.version };
      return { ok: true, status: s };
    }
    if (Date.now() - t0 > timeoutMs) return { timeout: true };
  }
}
function restartFailedHtml(detail) {
  return "<div class='tray-hint'>The server didn't come back as the new build. "
    + detail + "<br><br>Wake a-Shell and run <b>python3 crumbs_hud.py</b> \u2014 "
    + "if it crashes on launch, read the error, then File &rarr; Roll back update "
    + "once it's up (or restore the <b>.update-backup</b> files by hand).</div>";
}
// v5.50.15: public mode locks installs/restarts behind the write key so a
// stranger with the link can't rewrite the server. When the owner hits the
// lock, say where the key lives instead of just repeating the 403.
function writeKeyHelpHtml() {
  return "<div class='tray-hint'>This HUD runs in <b>public mode</b>, so installs "
    + "need the <b>write key</b> \u2014 it's what proves you're the owner and not "
    + "a visitor with the link.<br><br>Find it in the server logs at startup "
    + "(the <b>Write key:</b> line), then <b>File &rarr; Key\u2026</b> and paste it in. "
    + "After that, Install works from this page.</div>";
}
$("menu-update").onclick = async () => {
  closeOverlays();
  $("btn-update-install").style.display = "";  // v5.24: reset after a failed-restart state hid it
  $("btn-update-later").textContent = "Later";
  if (_serverReloadVersion) {
    if (!confirm("Harley has updated to v" + _serverReloadVersion + ". Save your current work and reload the game now?")) return;
    try {
      const saved = await api("/api/save", { filename: currentFile });
      if (!saved || !saved.ok) { toast((saved && saved.error) || "couldn't save before reloading"); return; }
    } catch (e) { toast("couldn't save before reloading"); return; }
    location.reload();
    return;
  }
  toast("checking for updates\u2026");
  const r = await updateCheck();
  if (!r) return;
  if (!r.available) { toast("already on v" + r.current + " \u2014 you're up to date"); return; }
  if (PUBLIC_MODE && ME && !ME.is_owner) {
    $("update-title").textContent = "v" + r.latest + " is ready";
    $("update-notes").innerHTML = "<div class='tray-hint'>The game server is still running v" + escHtml(r.current) + ". The owner needs to install the update on Harley; once Harley restarts, reload this page to play the new version.</div>";
    $("btn-update-install").style.display = "none";
    $("btn-update-later").textContent = "Okay";
    $("btn-update-later").onclick = () => closeOverlays();
    toggleOverlay("sheet-update");
    return;
  }
  let notes = [];
  try {
    const c = await api("/api/update/changelog");
    if (c && c.ok) notes = c.entries || [];
  } catch (e) { /* notes are nice-to-have; the update stands on its own */ }
  if (r.pending_restart) {
    // v5.21.5: the files are already new — don't offer the install again,
    // say restart. This kills the "update loop" when iOS froze a-Shell
    // between the file swap and the restart.
    $("update-title").textContent = "v" + r.disk_version + " is downloaded — restart the server to finish";
    $("update-notes").innerHTML = "<div class='tray-hint'>The new files are already in place. The running server is still v" + r.current + " — restart it, then reload.</div>";
    $("btn-update-install").textContent = "Restart server";
    $("btn-update-install").onclick = async () => {
      closeOverlays();
      if (!confirm("Restart the HUD server? Dirty work is saved first.")) return;
      let rr = null;
      try { rr = await api("/api/restart", {}); } catch (e) { /* server is going away */ }
      toast("restarting — waiting for the NEW server instance\u2026");
      // v5.24: don't accept any 200 as "back" — the old process answers
      // during the restart gap. Wait for a new instance id (or, talking to
      // a pre-5.24 server, for any instance id at the new version).
      const w = await waitForNewInstance(rr && rr.old_instance, r.disk_version, 45000);
      if (w.ok) { location.reload(); return; }
      $("update-title").textContent = "The server didn't come back";
      $("update-notes").innerHTML = restartFailedHtml(w.wrongVersion
        ? "It came back as v" + escHtml(w.wrongVersion) + " instead of v" + escHtml(r.disk_version) + "."
        : "45 seconds, no new server instance.");
      $("btn-update-install").style.display = "none";
      toggleOverlay("sheet-update");
      Sfx.error();
    };
    $("btn-update-later").onclick = () => closeOverlays();
    toggleOverlay("sheet-update");
    return;
  }
  if (r.repair && r.missing_files && r.missing_files.length) {
    // v5.22.2: repair — same version, but update files never made it to
    // this phone (e.g. crumbs_recovery.py). Fetch just the missing ones.
    // v5.25: the missing list can be long now that art files are checked
    // too — cap the title at three names.
    const mf = r.missing_files;
    const mfShort = mf.length > 3 ? mf.slice(0, 3).join(", ") + ", and " + (mf.length - 3) + " more" : mf.join(", ");
    $("update-title").textContent = "Repair: " + mfShort + " missing on this phone";
    $("update-notes").innerHTML = "<div class='tray-hint'>You're already on v" + escHtml(r.current) + " — but " + escHtml(mfShort) + " never arrived here, so that part stays offline. This fetches the missing file(s); restart the server after.</div>";
    $("btn-update-install").textContent = "Fetch missing files";
  }
  else {
  $("update-title").textContent = "v" + r.latest + " is ready (you have v" + r.current + ")";
  $("update-notes").innerHTML = notes.length
    ? notes.map(e => "<div class='upd-ver'>v" + escHtml(e.version) + (e.date ? " \u2014 " + escHtml(e.date) : "") + "</div><div>" + escHtml(e.notes) + "</div>").join("")
    : "<div class='tray-hint'>couldn't load the what's-new notes — the update itself is unaffected.</div>";
  $("btn-update-install").textContent = "Install update";
  }
  $("btn-update-install").onclick = async () => {
    closeOverlays();
    toast("installing v" + r.latest + "\u2026");
    let a = null, pageDlFailed = false;
    // v5.21.5: download in the PAGE, not on the server — the browser is
    // foreground, so iOS can't freeze it mid-download the way it freezes
    // a-Shell. raw.githubusercontent.com allows cross-origin fetches.
    try {
      const t = Date.now();
      const gh = "https://raw.githubusercontent.com/lloydnesbit699-cyber/crumbs-world/main/";
      // v5.22.2: keep in step with the server's UPDATE_FILES — a file the
      // page doesn't fetch can never arrive via a page-side install.
      const names = [
        "editor.html",
        "crumbs_hud.py",
        "crumbs_core.py",
        "crumbs_recovery.py",
        "melody_agent.py",
        "tools/melody_keyfinder.py",
      ];
      // v5.25: keep in step with the server's UPDATE_ART_FILES — the art
      // rides the same install as base64 data URLs (binary can't survive
      // the JSON text encoding).
      const artNames = ["shared_library.json", "shared_library/starter_pack.png",
        "sprite_library.json", "asset_library/hero_hood.png",
        "asset_library/logo_rata.png", "asset_library/portrait_apple.jpg",
        "splash-logo-cw.jpg",
        "asset_library/melody_trueform_portrait.png",
        "asset_library/melody_trueform_f0.png",
        "asset_library/melody_trueform_f1.png",
        "asset_library/melody_trueform_f2.png",
        "asset_library/melody_trueform_f3.png",
        "asset_library/palette.json", "asset_library/palette_strip.png",
        "asset_library/tile_band_horizontal.png", "asset_library/tile_band_vertical.png",
        "asset_library/tile_fade_horizontal.png", "asset_library/tile_fade_vertical.png"];
      const binToB64 = buf => {
        const bytes = new Uint8Array(buf); let s = "";
        for (let i = 0; i < bytes.length; i += 0x8000)
          s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return btoa(s);
      };
      const files = {};
      const parts = await Promise.all(names.map(async n => {
        const resp = await fetch(gh + n + "?t=" + t);
        if (!resp.ok) throw new Error("http " + resp.status + " for " + n);
        return [n, await resp.text()];
      }));
      const artParts = await Promise.all(artNames.map(async n => {
        const resp = await fetch(gh + n + "?t=" + t);
        if (!resp.ok) throw new Error("http " + resp.status + " for " + n);
        return [n, "data:application/octet-stream;base64," + binToB64(await resp.arrayBuffer())];
      }));
      for (const [n, text] of parts) files[n] = text;
      for (const [n, durl] of artParts) files[n] = durl;
      a = await api("/api/update/apply-blobs", { files });
    } catch (e) { pageDlFailed = true; }
    if (pageDlFailed) {
      // page-side download failed — fall back to the server doing it.
      try { a = await api("/api/update/apply", {}); }
      catch (e2) { a = { ok: false, error: "HUD server stopped answering mid-update" }; }
    }
    if (a && a.ok) {
      syncRollback({ ok: true, can_rollback: true });
      const fb = document.querySelector('.mtop[data-menu="m-file"] .upd-dot');
      if (fb) fb.remove();
      if (a.restarting) {
        // v5.24: the server is re-execing into the new files itself — no
        // more "stop the server and rerun it by hand". Wait for the NEW
        // instance, then reload into it. Never declare success off the old
        // process answering.
        const ver = a.version || r.latest;
        toast("installed v" + ver + (a.map_saved ? " (map saved)" : "") + " \u2014 restarting into it\u2026");
        const w = await waitForNewInstance(a.old_instance, ver, 45000);
        if (w.ok) { location.reload(); return; }
        $("update-title").textContent = "The server didn't come back";
        $("update-notes").innerHTML = restartFailedHtml(w.wrongVersion
          ? "It came back as v" + escHtml(w.wrongVersion) + " instead of v" + escHtml(ver) + "."
          : "45 seconds, no new server instance. The new files ARE in place, though.");
        $("btn-update-install").style.display = "none";
        toggleOverlay("sheet-update");
        Sfx.error();
      }
      else {
        // legacy server without auto-restart — manual path.
        toast("updated to v" + r.latest + (a.map_saved ? " (map saved)" : "") + " \u2014 stop the server, run python3 crumbs_hud.py again, then reload");
      }
    }
    else {
      const errMsg = (a && a.error) || "unknown";
      if (/write key/i.test(errMsg)) {
        // v5.50.15: the owner hit the public-mode lock — show where the key
        // lives instead of just echoing the 403.
        $("update-title").textContent = "That needs the write key";
        $("update-notes").innerHTML = writeKeyHelpHtml();
        $("btn-update-install").style.display = "none";
        toggleOverlay("sheet-update");
      } else {
        toast("update failed: " + (errMsg + ((a && a.hint) ? " \u2014 " + a.hint : "")));
      }
      Sfx.error();
    }
  };
  $("btn-update-later").onclick = () => closeOverlays();
  toggleOverlay("sheet-update");
};
$("menu-rollback").onclick = async () => {
  closeOverlays();
  if (!confirm("Roll back to the app files from before the last update? Restart the server after.")) return;
  let r;
  try { r = await api("/api/update/rollback", {}); }
  catch (e) { toast("HUD server isn't answering — wake a-Shell and reload."); Sfx.error(); return; }
  if (r.ok) {
    syncRollback({ ok: true, can_rollback: false });
    if (r.restarting) {
      // v5.24: the server restarts itself into the restored files — wait
      // for the new instance before believing it.
      toast("rolled back (" + r.restored.join(", ") + ") \u2014 restarting into the restored files\u2026");
      const w = await waitForNewInstance(r.old_instance, r.expect_version, 45000);
      if (w.ok) { location.reload(); return; }
      toast("rollback installed, but the server didn't come back — wake a-Shell, run python3 crumbs_hud.py, then reload.");
      Sfx.error();
    }
    else {
      toast("rolled back (" + r.restored.join(", ") + ") \u2014 stop the server, run python3 crumbs_hud.py again, then reload");
    }
  }
  else { toast("rollback failed: " + (r.error || "unknown")); Sfx.error(); }
};
$("btn-export-tiled").onclick = () => {
  preflightExport("tiled");
};
$("btn-share-bundle").onclick = () => {
  preflightExport("bundle");
};
$("btn-import-bundle").onclick = () => $("file-import-bundle").click();
$("file-import-bundle").onchange = async e => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  toast("reading bundle\u2026");
  const dz = await new Promise(res => {
    const rd = new FileReader();
    rd.onload = () => res(rd.result);
    rd.readAsDataURL(f);
  });
  const r = await api("/api/bundle/import", { zip: dz, name: f.name });
  if (r && r.ok) {
    renderLoadList(); renderBackups();
    toast("installed as " + r.file + (r.migrated ? " (migrated)" : ""));
  } else toast("bundle failed: " + ((r && r.error) || "unreadable"));
};
async function renderBackups() {
  const list = $("backups-list");
  list.innerHTML = "<small>loading\u2026</small>";
  try {
    const b = await api("/api/backups");
    if (!b.backups || !b.backups.length) { list.innerHTML = "<small>no backups yet — they appear after each save</small>"; return; }
    list.innerHTML = "";
    b.backups.forEach(bk => {
      const row = document.createElement("div");
      row.className = "maprow";
      const when = new Date(bk.modified * 1000).toLocaleString();
      row.innerHTML = `<div class="minfo"><button class="mname">${escHtml(bk.file)}</button>` +
        `<div class="mmeta">${when} &middot; ${(bk.bytes / 1024).toFixed(1)} KB</div></div><div class="macts"></div>`;
      const btn = document.createElement("button");
      btn.textContent = "Restore"; btn.className = "ghost";
      btn.onclick = async ev => {
        ev.stopPropagation();
        if (!confirm("Restore " + bk.file + " from backup?\nCurrent edits will be overwritten (a fresh backup is taken first).")) return;
        const r = await api("/api/restore", { file: bk.file });
        if (r && r.ok) {
          if (bk.file === currentFile) { await refresh(); await loadTraits(); await loadWorld(); await loadNatural(); await loadPatrols(); await loadItems(); await loadNpcs(); }
          renderBackups();
          toast("restored " + bk.file);
        } else toast("restore failed: " + ((r && r.error) || ""));
      };
      row.querySelector(".macts").appendChild(btn);
      list.appendChild(row);
    });
  } catch (e) { list.innerHTML = "<small>couldn't reach server</small>"; }
}
$("btn-backups-refresh").onclick = renderBackups;
let showCollide = false;   // v5.6: walls overlay while painting, no layer switch
$("menu-collide").onclick = () => {
  showCollide = !showCollide;
  $("menu-collide").textContent = "Walls: " + (showCollide ? "on" : "off");
  $("menu-collide").classList.toggle("on", showCollide);
  render();
};
// v5.10: height/elevation — overlay tint, per-cell shadow grid, sight (fog of war lite)
let showHeight = false, showSight = false;
let heightGrid = null, heightSig = 0, visGrid = null;
const HEIGHT_NAMES = {"-2": "deep water", "-1": "water", "0": "plains",
                      "1": "hills", "2": "mountains", "3": "peaks"};
const HEIGHT_COLORS = {"-2": "#1a3a8f", "-1": "#2a7fbf", "1": "#7fbf3a",
                       "2": "#8f6a3a", "3": "#e8e8e8"};
function tileHt(id) {
  // numeric height of a custom tile for tall faces; built-ins resolve
  // server-side into heightGrid (they have no sprite to stretch anyway)
  const ct = customById[id];
  if (!ct) return 0;
  if (ct.height === "tall") return 1;   // legacy registry strings
  const n = Number(ct.height);
  return Number.isFinite(n) ? Math.max(-2, Math.min(3, Math.round(n))) : 0;
}
async function refreshHeight() {
  // keep the elevation grid in step with the map — called from refresh()
  try {
    const g = await api("/api/height-grid");
    if (g && g.w === W && g.h === H && g.grid) { heightGrid = g.grid; heightSig++; markBaseDirty(); }
  } catch (e) { /* offline — shadows/overlay wait for the next refresh */ }
  queueRender();
}
async function refreshSight() {
  visGrid = null;
  if (showSight && playMode && hero) {
    try {
      const v = await api("/api/visibility?x=" + hero.x + "&y=" + hero.y);
      if (v && v.w === W && v.h === H && v.vis) visGrid = v.vis;
    } catch (e) {}
  }
  queueRender();
}
$("menu-height").onclick = () => {
  showHeight = !showHeight;
  $("menu-height").innerHTML = "&#9978; Height: " + (showHeight ? "on" : "off");
  $("menu-height").classList.toggle("on", showHeight);
  $("height-legend").hidden = !showHeight;
  if (showHeight && !heightGrid) refreshHeight(); else queueRender();
};
$("menu-sight").onclick = async () => {
  showSight = !showSight;
  $("menu-sight").innerHTML = "&#128065; Sight: " + (showSight ? "on" : "off");
  $("menu-sight").classList.toggle("on", showSight);
  await refreshSight();
};
async function renderSlots() {
  const list = $("slots-list");
  list.innerHTML = "";
  const m = await api("/api/slots");
  const have = {};
  (m.slots || []).forEach(s => have[s.slot] = s);
  for (let i = 1; i <= 3; i++) {
    const s = have[i];
    const row = document.createElement("div");
    row.className = "slotrow";
    row.innerHTML = `<div class="sinfo"><div class="slabel">${s ? escHtml(s.label) : "Slot " + i + " — empty"}</div>` +
      (s ? `<div class="smeta">${escHtml(s.saved_at || "")}</div>` : "") + `</div>`;
    const bs = document.createElement("button");
    bs.textContent = "Save"; bs.className = "ghost";
    bs.onclick = async () => {
      const label = prompt("Label this save:", s ? s.label : "Slot " + i);
      if (label === null) return;
      const r = await api("/api/slots/save", { slot: i, label: label || ("Slot " + i) });
      if (r.ok) { renderSlots(); toast("slot " + i + " saved"); }
      else toast("slot save failed");
    };
    const bl = document.createElement("button");
    bl.textContent = "Load"; bl.className = "ghost"; bl.disabled = !s;
    bl.onclick = async () => {
      const r = await api("/api/slots/load", { slot: i });
      if (r.ok) { await refresh(); await loadWorld(); renderSlots(); closeOverlays(); toast("slot " + i + " loaded — hit Play"); }
      else toast("slot load failed: " + (r.error || ""));
    };
    row.appendChild(bs); row.appendChild(bl);
    list.appendChild(row);
  }
}
$("menu-slots").onclick = () => { toggleOverlay("sheet-slots"); renderSlots(); };
async function renderLog() {
  const list = $("log-list");
  list.innerHTML = "<small>loading\u2026</small>";
  try {
    const m = await fetch("/api/log?n=100").then(r => r.json());
    list.innerHTML = "";
    if (!m.events.length) list.innerHTML = "<small>no events yet</small>";
    m.events.slice().reverse().forEach(e => {
      const d = document.createElement("div");
      d.className = "logrow";
      d.innerHTML = `<span class="lt">${escHtml(e.t)}</span>${escHtml(e.msg)}`;
      list.appendChild(d);
    });
  } catch (e) { list.innerHTML = "<small>couldn't reach server</small>"; }
}
$("menu-log").onclick = () => { toggleOverlay("sheet-log"); renderLog(); };
$("btn-log-refresh").onclick = renderLog;
// v5.22: Phase 3 — recovery state in the HUD (read-only).
function fmtTs(ts) {
  if (!ts) return "\u2014";
  try { return new Date(ts * 1000).toLocaleString(); } catch (e) { return "\u2014"; }
}
async function renderRecovery() {
  const sum = $("recovery-summary"), slots = $("recovery-slots"), evts = $("recovery-events");
  sum.textContent = "loading\u2026"; slots.innerHTML = ""; evts.innerHTML = "";
  try {
    const m = await fetch("/api/recovery/status").then(r => r.json());
    if (!m.available) { sum.textContent = "recovery unavailable on this server"; return; }
    if (m.error) { sum.textContent = "status error: " + m.error; return; }
    const ok = m.slots.filter(s => s.status === "PASS").length;
    const newest = m.slots.length && m.slots[0].record;
    sum.textContent = ok + " of " + m.slots.length + " checkpoint slots verified" +
      (newest ? " \u00b7 newest " + fmtTs(newest.created_at) : "");
    // Phase 3B: state block, report, intervention panel.
    const rpt = m.report || null;
    const rLevel = rpt && rpt.risk ? rpt.risk.level : "\u2014";
    const rOutcome = rpt && rpt.verification ? rpt.verification.outcome : "\u2014";
    const rAction = rpt ? rpt.action : "\u2014";
    const ck = rpt && rpt.checkpoint;
    const ckTxt = ck && ck.finding !== "NONE"
      ? ck.finding + (ck.slot != null ? " \u00b7 slot " + ck.slot : "")
      : "none";
    const lvlBadge = rLevel === "LOW" ? "ok" : (rLevel === "MEDIUM" ? "empty" : "bad");
    $("recovery-state").innerHTML =
      `<div class="recrow"><span class="recname">SERVER</span><small>${m.server_serving ? "HEALTHY \u00b7 serving" : "HEALTHY \u00b7 starting"}</small></div>` +
      `<div class="recrow"><span class="recname">CHECKPOINT</span><small>${escHtml(ckTxt)}</small></div>` +
      `<div class="recrow"><span class="recname">LAST SAVE</span><small>${m.last_save ? escHtml(fmtTs(m.last_save)) : "never"}</small></div>` +
      `<div class="recrow"><span class="recname">RECOVERY</span><small>${escHtml(rAction)}</small></div>` +
      `<div class="recrow"><span class="recbadge ${lvlBadge}">${escHtml(rLevel)}</span><span class="recname">RISK</span></div>`;
    const iv = $("recovery-intervention");
    const needIv = rpt && (rLevel === "HIGH" || rLevel === "CRITICAL" ||
      rOutcome === "RECOVERY_UNSAFE" || rOutcome === "RECOVERY_FAILED");
    if (needIv) {
      const reason = (rpt.risk && rpt.risk.reason) || rOutcome;
      iv.style.display = "";
      iv.innerHTML = `<div class="recrow"><span class="recbadge bad">\u26a0</span>` +
        `<span class="recname">INTERVENTION REQUIRED</span></div>` +
        `<small>Recovery action withheld. Known-good state preserved.<br>Reason: ${escHtml(reason)}</small>`;
    } else { iv.style.display = "none"; iv.innerHTML = ""; }
    const rp = $("recovery-report");
    if (!rpt) {
      rp.innerHTML = "<small>no recovery report yet (this startup predates Phase 3B)</small>";
    } else {
      const cause = rpt.interruption ? rpt.interruption.category : "\u2014";
      const why = rpt.risk ? rpt.risk.reason : "";
      const det = rpt.action_detail && rpt.action_detail.reason ? rpt.action_detail.reason : "";
      const steps = (rpt.verification && rpt.verification.steps) || [];
      const oBadge = rOutcome === "RECOVERY_SUCCESS" ? "ok" :
        (rOutcome === "RECOVERY_PARTIAL" ? "empty" : "bad");
      let html = `<div class="recrow"><span class="recname">CAUSE</span><small>${escHtml(cause)}</small></div>` +
        `<div class="recrow"><span class="recname">ACTION</span><small>${escHtml(rAction)}${det ? " \u00b7 " + escHtml(det) : ""}</small></div>` +
        `<div class="recrow"><span class="recname">PERMITTED BY</span><small>risk ${escHtml(rLevel)} \u00b7 ${escHtml(why)}</small></div>` +
        `<div class="recrow"><span class="recbadge ${oBadge}">${escHtml(rOutcome)}</span><span class="recname">OUTCOME</span></div>`;
      steps.forEach(s => {
        const b = s.status === "pass" ? "ok" : (s.status === "pending" ? "empty" : "bad");
        html += `<div class="recrow"><span class="recbadge ${b}">${escHtml(s.status.toUpperCase())}</span>` +
          `<span class="recname">${escHtml(s.name)}</span>` +
          (s.detail ? `<small>${escHtml(s.detail)}</small>` : "") + `</div>`;
      });
      rp.innerHTML = html;
    }
    m.slots.forEach(s => {
      const d = document.createElement("div");
      d.className = "recrow";
      const badge = s.status === "PASS" ? "ok" : (s.status === "EMPTY" ? "empty" : "bad");
      d.innerHTML = `<span class="recbadge ${badge}">${escHtml(s.status)}</span>` +
        `<span class="recname">${escHtml(s.name)}</span>` +
        (s.record ? `<small>${escHtml(s.record.id.slice(0, 24))}\u2026 \u00b7 ${escHtml(fmtTs(s.record.created_at))}</small>` : "");
      slots.appendChild(d);
    });
    const ev = (m.journal || []).slice().reverse().slice(0, 15);
    if (!ev.length) evts.innerHTML = "<small>no recovery events yet</small>";
    ev.forEach(e => {
      const d = document.createElement("div");
      d.className = "logrow";
      d.innerHTML = `<span class="lt">${escHtml(fmtTs(e.timestamp))}</span>${escHtml(e.event)}`;
      evts.appendChild(d);
    });
  } catch (e) { sum.textContent = "couldn't reach server"; }
}
$("menu-recovery").onclick = () => { toggleOverlay("sheet-recovery"); renderRecovery(); };
$("btn-recovery-refresh").onclick = renderRecovery;
$("btn-recovery-reset").onclick = async () => {
  if (!confirm("Reset recovery state? Clears old failure history. Your map and checkpoints are untouched.")) return;
  try {
    const r = await api("/api/recovery/reset", {});
    if (r.ok) { renderRecovery(); pollStatus(); }
    else alert("reset failed: " + (r.error || "?"));
  } catch (e) { alert("reset failed: " + e.message); }
};
// dismiss the menu after any of its action buttons fire — but never while a
// sheet it just opened is still being read (v4.9: Rules/World were flashing
// open then getting closed 60ms later by this very timer)
// v5.20: same dismiss behavior across all six menu-bar dropdowns
document.querySelectorAll(".menu-drop").forEach(dd => {
dd.addEventListener("click", e => {
  const b = e.target.closest("button");
  if (b && !["menu-setup", "menu-save", "menu-saveas", "menu-load",
             "menu-rules", "menu-world", "menu-slots", "menu-log", "menu-recovery"].includes(b.id)) setTimeout(closeOverlays, 60);
});
});

// ---- v2.0: catch unsaved work before the tab closes ---------------------------
// If the map is dirty and the tab gets closed or refreshed, the browser pops
// its "leave site?" prompt instead of silently dropping the player's work.
let dirtyFlag = false;
window.addEventListener("beforeunload", e => {
  if (dirtyFlag) { e.preventDefault(); e.returnValue = ""; }
});

// ---- save status -------------------------------------------------------------

// v5.22.8: header status pills — update + recovery "signs of life".
function setPill(which, dotCls, text, title) {
  const p = $("pill-" + which);
  if (!p) return;
  p.querySelector(".pdot").className = "pdot " + dotCls;
  p.querySelector(".ptxt").textContent = text;
  p.title = title;
}
async function pollStatus() {
  try {
    const s = await api("/api/status");
    if (s.version) {
      if (_serverVersionSeen && s.version !== _serverVersionSeen) {
        _serverReloadVersion = s.version;
        const updateButton = $("menu-update");
        if (updateButton) {
          updateButton.classList.add("update-ready");
          updateButton.textContent = "\u{1F504} Reload game for v" + s.version;
          updateButton.title = "Harley is updated; save and reload this game page";
        }
        const fileMenu = document.querySelector('.mtop[data-menu="m-file"]');
        if (fileMenu && !fileMenu.querySelector(".upd-dot"))
          fileMenu.insertAdjacentHTML("beforeend", ' <span class="upd-dot" title="new game version is live">&#9679;</span>');
        toast("Harley updated to v" + s.version + " — use File → Reload game to switch versions.");
      }
      _serverVersionSeen = s.version;
    }
    dirtyFlag = !!s.dirty;   // v2.0: server is the source of truth
    // v5.25: a boot-time art backfill can land after the strip first
    // painted — when it flips to done, reload the customs so the "?"
    // tiles become real art without a manual refresh.
    if (s.art_backfill === "done" && !window._artBackfilled) {
      window._artBackfilled = true;
      await loadCustomTiles();
      buildPalette();
    }
    $("save-status").textContent = s.dirty ? "● unsaved changes"
      : (s.last_save ? "saved " + s.last_save : "no changes yet");
    // v5.47: undo/redo depths feed the budget strip; Melody's pending
    // suggestion arrives as a ghost (polled — this HUD has no socket).
    undoDepth = s.undo_depth | 0; redoDepth = s.redo_depth | 0;
    refreshBudget();
    suggestPoll();
    // v5.22.8: recovery pill — risk level at a glance, breathing while healthy.
    const rb = s.recovery;
    if (!rb || !rb.available) {
      setPill("recovery", "grey", "shield \u2026", "recovery unavailable on this server \u2014 tap for details");
    } else {
      const lvl = rb.risk || "?";
      const bad = lvl === "HIGH" || lvl === "CRITICAL" || (rb.outcome && /UNSAFE|FAILED/.test(rb.outcome));
      const mid = !bad && lvl === "MEDIUM";
      setPill("recovery", bad ? "r" : (mid ? "gold" : "g live"), "shield " + String(lvl).toLowerCase(),
        "recovery risk " + lvl + " \u00b7 " + (rb.outcome || "?") + " \u2014 tap for details");
    }
  } catch (e) { /* server away */ }
}
// v5.22.8: pills are shortcuts — update pill opens the updater,
// recovery pill opens the Recovery sheet.
$("pill-update").onclick = () => $("menu-update").click();
$("pill-recovery").onclick = () => $("menu-recovery").click();

// ---- init ----------------------------------------------------------------------
// v5.17.1: melody state lives up here — the map tap handler can fire while
// init() is still awaiting, and these used to be in the temporal dead zone.
let melodyPresets = [], melodyDiffs = [];
let melodyForm = null;    // {preset, name, difficulty, reward, target, cache, targets, what, count, ticks, speed_goal}
let melodyPick = null;    // "target" | "cache" | "waypoint" — next map tap marks it
// v5.18.1: same tap-during-boot race — itemPlace/npcPlace are read by the map
// tap handler, so they live up here too instead of down in the v5.13 section.
let itemPlace = null, npcPlace = false;

// v5.17: honest boot progress on the splash — each milestone moves the bar, so a
// stuck load says where it's stuck instead of looking dead.
const _splashT0 = Date.now();
function splashStep(frac, label) {
  const f = $("splash-fill"), l = $("splash-label");
  if (f) f.style.width = Math.max(4, Math.min(100, frac)) + "%";
  if (l && label) l.textContent = label;
}
function splashDone() {
  window._splashDone = true;
  splashStep(100, "Ready");
  const wait = Math.max(0, 1600 - (Date.now() - _splashT0));  // show the brand before fading
  setTimeout(() => { const sp = $("splash"); if (sp) sp.classList.add("gone"); }, wait);
  setTimeout(() => { const sp = $("splash"); if (sp) sp.remove(); }, wait + 700);
}
setTimeout(() => {
  const sp = $("splash"), l = $("splash-label");
  if (sp && l && !window._splashDone && !sp.classList.contains("gone"))
    l.textContent = "Still loading \u2014 is the server running? a-Shell must stay awake.";
}, 12000);
// ---- v5.21.6: gear + mission HUD live up here, NOT inside init() ----------------
// v5.13 defined all of this inside init()'s try block, but render()/renderBase(),
// refreshAll(), playTap(), natureTick(), doStep() and playEvents() are global and
// call into it — every one of those calls threw ReferenceError: itemCells (and
// itemById/npcsReal/loadItems/loadNpcs/syncMissionHud/syncInv/openShop with it).
// State + functions are global now; init() still drives the boot sequence below.
let missionDanger = new Set();  // v5.21.6: hoisted — render() reads it globally
// v5.12: the play-mode objective HUD — Melody keeps score while you run
async function syncMissionHud() {
  const hud = $("mission-hud");
  const r = await api("/api/missions/state").catch(() => null);
  if (!r || !r.ok || !r.active || !playMode) {
    hud.hidden = true; missionDanger = new Set(); return;
  }
  missionDanger = new Set((r.danger || []).map(c => c[0] + "," + c[1]));
  hud.hidden = false;
  const result = r.result && r.result.medal
    ? `<span>🏅 This run: ${esc(r.result.medal)} · ${esc(r.result.steps)} steps${r.result.cache_found ? " · cache found" : ""} · best: ${esc(r.result.best_medal)}</span>`
    : "";
  hud.innerHTML = `<b>💜 ${esc(r.active.name)}</b><span>${esc(r.progress || "")}</span>${result}`;
}

// ---- v5.13: gear — items on the ground, packs on backs, folks in town --------
let itemsLib = [], itemCells = [], npcsReal = [];
// (v5.21.6: this whole gear section + missionDanger moved above init — render() is
//  global and reads itemCells/npcsReal/missionDanger every frame; v5.13 had them
//  trapped inside init()'s scope, so every render threw ReferenceError)
let packState = null, shopNpcId = null;
const KIND_EMOJI = { weapon: "🗡️", tool: "🛠️", food: "🍖", trinket: "🔮" };

function itemById(id) { return itemsLib.find(t => t.id === id); }
function npcById(id) { return npcsReal.find(n => n.id === id); }

function gearIcon(tid) {
  const im = tileFrameImage(tid);
  const sp = document.createElement("span");
  sp.className = "gear-ico";
  if (im) {
    let el;
    if (im.tagName === "CANVAS") {
      el = document.createElement("canvas");
      el.width = im.width || 32; el.height = im.height || 32;
      el.getContext("2d").drawImage(im, 0, 0);
    } else { el = document.createElement("img"); el.src = im.src; }
    sp.appendChild(el);
  }
  return sp;
}

async function loadItems() {
  const r = await api("/api/items");
  if (r && r.ok) { itemsLib = r.items || []; itemCells = r.cells || []; }
  renderItems(); queueRender();
}

function itemDesc(d) {
  const bits = [`${KIND_EMOJI[d.kind] || "📦"} ${d.kind}`];
  if (d.kind === "weapon") bits.push(`${d.power} dmg`);
  if (d.kind === "food") bits.push(`+${d.power} belly`);
  if (d.kind === "tool" && d.effect !== "none") bits.push(d.effect);
  if (d.stack > 1) bits.push(`stacks ×${d.stack}`);
  if (d.price) bits.push(`${d.price}g`);
  return bits.join(" · ");
}

function renderItems() {
  const box = $("items-list"); box.innerHTML = "";
  if (!itemsLib.length) box.innerHTML = `<div class="melody-empty">no gear yet — make some below</div>`;
  itemsLib.forEach(d => {
    const row = document.createElement("div"); row.className = "irow";
    row.appendChild(gearIcon(d.tile_id));
    const main = document.createElement("div"); main.className = "irow-main";
    const b = document.createElement("b"); b.textContent = d.name;
    const sub = document.createElement("span"); sub.className = "irow-sub";
    sub.textContent = itemDesc(d);
    main.appendChild(b); main.appendChild(sub); row.appendChild(main);
    const pb = document.createElement("button");
    pb.textContent = itemPlace === d.id ? "Placing…" : "Place";
    pb.onclick = () => {
      itemPlace = itemPlace === d.id ? null : d.id;
      npcPlace = false; syncNpcPlaceBtn();
      renderItems();
      toast(itemPlace ? `tap the map to drop ${d.name}` : "place off");
    };
    const db = document.createElement("button"); db.textContent = "✕"; db.className = "ghost";
    db.onclick = async () => {
      if (!confirm(`Delete ${d.name}?`)) return;
      await api("/api/items/delete", { id: d.id });
      if (itemPlace === d.id) itemPlace = null;
      await loadItems(); await loadNpcs();
    };
    row.appendChild(pb); row.appendChild(db);
    box.appendChild(row);
  });
}

$("items-new").onclick = () => {
  if (selTile == null) { toast("pick a tile first — the gear is made from it"); return; }
  showItemForm();
};

function showItemForm() {
  const f = $("items-form"); f.hidden = false;
  const st = { kind: "trinket", effect: "none" };
  f.innerHTML =
    `<div class="tray-head">New gear <span class="tray-hint">from the selected tile</span></div>
     <div id="if-preview" style="margin:4px 0"></div>
     <label class="mlab">Name<input id="if-name" type="text" maxlength="32" placeholder="Iron sword"></label>
     <div class="mlab">Kind<div id="if-kind" class="seg">` +
       ["weapon", "tool", "food", "trinket"].map(k =>
         `<button data-k="${k}" class="${k === "trinket" ? "on" : ""}">${KIND_EMOJI[k]} ${k}</button>`).join("") +
     `</div></div>
     <label class="mlab">Power (damage / belly+)<input id="if-power" type="number" value="1" min="0" max="99"></label>
     <div class="mlab">Tool effect<div id="if-effect" class="seg">
       <button data-e="none" class="on">none</button><button data-e="ward">ward</button>
     </div><div class="tray-hint">ward: −1 hazard damage while held</div></div>
     <label class="mlab">Stack max<input id="if-stack" type="number" value="10" min="1" max="99"></label>
     <label class="mlab">Price (gold)<input id="if-price" type="number" value="5" min="0" max="9999"></label>
     <div class="row2"><button id="if-create">✨ Make it</button><button id="if-cancel" class="ghost">Cancel</button></div>`;
  $("if-preview").appendChild(gearIcon(selTile));
  $("if-kind").querySelectorAll("button").forEach(b => b.onclick = () => {
    $("if-kind").querySelectorAll("button").forEach(x => x.classList.remove("on"));
    b.classList.add("on"); st.kind = b.dataset.k;
  });
  $("if-effect").querySelectorAll("button").forEach(b => b.onclick = () => {
    $("if-effect").querySelectorAll("button").forEach(x => x.classList.remove("on"));
    b.classList.add("on"); st.effect = b.dataset.e;
  });
  $("if-cancel").onclick = () => { f.hidden = true; };
  $("if-create").onclick = async () => {
    const r = await api("/api/items/create", {
      name: $("if-name").value, tile_id: selTile, kind: st.kind,
      power: +$("if-power").value || 0, effect: st.effect,
      stack: +$("if-stack").value || 10, price: +$("if-price").value || 0 });
    if (!r || !r.ok) { toast((r && r.error) || "couldn't make it"); return; }
    f.hidden = true; await loadItems(); toast(`${r.item.name} made`);
  };
}

async function itemPlaceTap(cell) {
  const r = await api("/api/items/place", { item: itemPlace, x: cell.x, y: cell.y, qty: 1 });
  if (!r.ok) toast(r.error || "can't drop it there");
  else {
    await loadItems();
    // v5.61 Stage 5: shell feedback — guarded inside shellNotifyPlaced.
    if (typeof window.shellNotifyPlaced === "function") {
      const d = (typeof itemById === "function") ? itemById(itemPlace) : null;
      window.shellNotifyPlaced("item", { id: itemPlace, name: (d && d.name) || "Object" });
    }
  }
}

// ---- folks ------------------------------------------------------------------
async function loadNpcs() {
  const r = await api("/api/npcs");
  if (r && r.ok) npcsReal = r.npcs || [];
  renderNpcs(); queueRender();
}

function renderNpcs() {
  const box = $("npcs-list"); box.innerHTML = "";
  if (!npcsReal.length) box.innerHTML = `<div class="melody-empty">nobody lives here yet</div>`;
  npcsReal.forEach(n => {
    const row = document.createElement("div"); row.className = "irow";
    row.appendChild(gearIcon(n.tile_id));
    const main = document.createElement("div"); main.className = "irow-main";
    const b = document.createElement("b"); b.textContent = n.name;
    const tag = document.createElement("span");
    tag.className = "kindtag" + (n.role === "merchant" ? " merch" : "");
    tag.textContent = n.role === "merchant" ? "🏪 merchant" : "🧑 villager";
    b.appendChild(document.createTextNode(" ")); b.appendChild(tag);
    const sub = document.createElement("span"); sub.className = "irow-sub";
    const held = [];
    const gw = n.gear && n.gear.weapon != null ? itemById(n.gear.weapon) : null;
    const gt = n.gear && n.gear.tool != null ? itemById(n.gear.tool) : null;
    if (gw) held.push("🗡️ " + gw.name);
    if (gt) held.push("🛠️ " + gt.name);
    sub.textContent = (n.line || "…") + (held.length ? " · holds " + held.join(", ") : "");
    main.appendChild(b); main.appendChild(sub); row.appendChild(main);
    const eb = document.createElement("button"); eb.textContent = "Edit";
    eb.onclick = () => editNpc(n.id);
    const db = document.createElement("button"); db.textContent = "✕"; db.className = "ghost";
    db.onclick = async () => {
      if (!confirm(`${n.name} moves away?`)) return;
      await api("/api/npcs/delete", { id: n.id }); await loadNpcs();
    };
    row.appendChild(eb); row.appendChild(db);
    box.appendChild(row);
  });
}

$("npcs-place").onclick = () => {
  if (selTile == null) { toast("pick a tile first — that's their look"); return; }
  npcPlace = !npcPlace; itemPlace = null; renderItems(); syncNpcPlaceBtn();
  toast(npcPlace ? "tap the map to put someone down" : "place off");
  if (!npcPlace) closeOverlays();
};
function syncNpcPlaceBtn() {
  const b = $("npcs-place"); if (b) b.textContent = npcPlace ? "📍 Placing… (tap to cancel)" : "📍 Place someone…";
}

async function npcPlaceTap(cell) {
  const r = await api("/api/npcs/create", { tile_id: selTile, x: cell.x, y: cell.y });
  if (!r.ok) { toast(r.error || "can't place them"); return; }
  npcPlace = false; syncNpcPlaceBtn(); closeOverlays();
  await loadNpcs(); toast(`${r.npc.name} moved in`);
  // v5.61 Stage 5: shell feedback — guarded inside shellNotifyPlaced.
  if (typeof window.shellNotifyPlaced === "function")
    window.shellNotifyPlaced("npc", { id: r.npc.id, name: r.npc.name || "Person" });
}

function stockRowHtml(ln) {
  const d = itemById(ln.item);
  return `<div class="stockrow" data-iid="${ln.item}">
    <select>${itemsLib.map(t =>
      `<option value="${t.id}" ${t.id === ln.item ? "selected" : ""}>${esc(t.name)}${t.price ? ` (${t.price}g)` : ""}</option>`).join("")}</select>
    <input type="number" class="st-price" value="${ln.price}" min="0" max="9999" title="price">
    <input type="number" class="st-qty" value="${ln.qty < 0 ? "" : ln.qty}" min="0" max="999" title="qty (blank = ∞)" placeholder="∞">
    <button class="st-del ghost">✕</button>
  </div>`;
}

function editNpc(id) {
  const n = npcById(id); if (!n) return;
  const f = $("npcs-form"); f.hidden = false;
  let role = n.role;
  f.innerHTML =
    `<div class="tray-head">Edit ${esc(n.name)}</div>
     <label class="mlab">Name<input id="nf-name" type="text" maxlength="24" value="${esc(n.name)}"></label>
     <div class="mlab">Role<div id="nf-role" class="seg">
       <button data-r="villager" class="${role === "villager" ? "on" : ""}">🧑 villager</button>
       <button data-r="merchant" class="${role === "merchant" ? "on" : ""}">🏪 merchant</button>
     </div></div>
     <label class="mlab">Greeting<input id="nf-line" type="text" maxlength="120" value="${esc(n.line)}"></label>
     <div class="mlab">In their hands<div class="stockrow">
       <select id="nf-weapon"><option value="">no weapon</option>${itemsLib.filter(t => t.kind === "weapon").map(t =>
         `<option value="${t.id}" ${n.gear && n.gear.weapon === t.id ? "selected" : ""}>🗡️ ${esc(t.name)}</option>`).join("")}</select>
       <select id="nf-tool"><option value="">no tool</option>${itemsLib.filter(t => t.kind === "tool").map(t =>
         `<option value="${t.id}" ${n.gear && n.gear.tool === t.id ? "selected" : ""}>🛠️ ${esc(t.name)}</option>`).join("")}</select>
     </div></div>
     <div id="nf-stockwrap" ${role === "merchant" ? "" : "hidden"}>
       <div class="tray-hint">Stock (blank qty = endless)</div>
       <div id="nf-stock">${(n.stock || []).map(stockRowHtml).join("")}</div>
       <button id="nf-addstock" class="ghost">＋ stock something…</button>
     </div>
     <div class="row2"><button id="nf-save">Save</button><button id="nf-cancel" class="ghost">Cancel</button></div>`;
  $("nf-role").querySelectorAll("button").forEach(b => b.onclick = () => {
    $("nf-role").querySelectorAll("button").forEach(x => x.classList.remove("on"));
    b.classList.add("on"); role = b.dataset.r;
    $("nf-stockwrap").hidden = role !== "merchant";
  });
  $("nf-addstock").onclick = () => {
    if (!itemsLib.length) { toast("make some gear first"); return; }
    const tmp = document.createElement("div");
    tmp.innerHTML = stockRowHtml({ item: itemsLib[0].id, price: itemsLib[0].price || 5, qty: -1 });
    $("nf-stock").appendChild(tmp.firstChild);
    bindStockDels();
  };
  const bindStockDels = () => $("nf-stock").querySelectorAll(".st-del").forEach(b =>
    b.onclick = () => b.closest(".stockrow").remove());
  bindStockDels();
  $("nf-cancel").onclick = () => { f.hidden = true; };
  $("nf-save").onclick = async () => {
    const wv = $("nf-weapon").value, tv = $("nf-tool").value;
    let r = await api("/api/npcs/update", { id, name: $("nf-name").value, role, line: $("nf-line").value,
      gear: { weapon: wv === "" ? null : +wv, tool: tv === "" ? null : +tv } });
    if (!r.ok) { toast(r.error || "couldn't save"); return; }
    if (role === "merchant") {
      const stock = [...$("nf-stock").querySelectorAll(".stockrow")].map(row => ({
        item: +row.querySelector("select").value,
        price: +row.querySelector(".st-price").value || 0,
        qty: row.querySelector(".st-qty").value === "" ? -1 : Math.max(0, +row.querySelector(".st-qty").value || 0)
      }));
      r = await api("/api/npcs/stock", { id, stock });
      if (!r.ok) { toast(r.error || "stock wouldn't save"); return; }
    }
    f.hidden = true; await loadNpcs(); toast("saved");
  };
}

async function eraseGearTap(cell) {
  const hit = itemCells.find(c => c[0] === cell.x && c[1] === cell.y);
  if (hit) { await api("/api/items/unplace", { x: cell.x, y: cell.y }); await loadItems(); return true; }
  const n = npcsReal.find(n => n.x === cell.x && n.y === cell.y);
  if (n) { await api("/api/npcs/delete", { id: n.id }); await loadNpcs(); toast(`${n.name} moved away`); return true; }
  return false;
}

// ---- the pack (play mode) ----------------------------------------------------
async function syncInv() {
  const r = await api("/api/inv").catch(() => null);
  if (!r || !r.ok) return;
  packState = r;
  const g = $("gear-hud");
  const row = id => r.inv.find(i => i.item === id);
  const w = r.equipped.weapon != null ? row(r.equipped.weapon) : null;
  const t = r.equipped.tool != null ? row(r.equipped.tool) : null;
  g.hidden = !playMode; $("pack-btn").hidden = !playMode;
  g.innerHTML = `🪙 <b>${r.gold}</b> &nbsp; 🎒 ${r.inv.reduce((a, i) => a + i.qty, 0)}` +
    (w ? ` &nbsp; 🗡️ ${esc(w.name)}` : "") + (t ? ` &nbsp; 🛠️ ${esc(t.name)}` : "");
  renderPack();
}

function renderPack() {
  const r = packState; if (!r) return;
  $("pack-gold").textContent = `${r.gold} gold`;
  const row = id => r.inv.find(i => i.item === id);
  const w = r.equipped.weapon != null ? row(r.equipped.weapon) : null;
  const t = r.equipped.tool != null ? row(r.equipped.tool) : null;
  $("pack-hands").textContent =
    `hands: ${w ? "🗡️ " + w.name : "empty"} · ${t ? "🛠️ " + t.name : "empty"}`;
  const box = $("pack-list"); box.innerHTML = "";
  if (!r.inv.length) box.innerHTML = `<div class="melody-empty">empty pockets — pick things up</div>`;
  r.inv.forEach(it => {
    const d = itemById(it.item) || { name: it.name, kind: "trinket", tile_id: 0 };
    const isW = r.equipped.weapon === it.item, isT = r.equipped.tool === it.item;
    const el = document.createElement("div"); el.className = "irow";
    el.appendChild(gearIcon(d.tile_id));
    const main = document.createElement("div"); main.className = "irow-main";
    const b = document.createElement("b"); b.textContent = `${it.name} ×${it.qty}`;
    const sub = document.createElement("span"); sub.className = "irow-sub";
    sub.textContent = (isW ? "in hand · " : "") + (isT ? "in hand · " : "") + itemDesc(d);
    main.appendChild(b); main.appendChild(sub); el.appendChild(main);
    const mk = (label, act) => {
      const btn = document.createElement("button"); btn.textContent = label;
      btn.onclick = () => packAct(act, it.item); el.appendChild(btn);
    };
    if (d.kind === "weapon") mk(isW ? "Sheathe" : "Wield", isW ? "unequipw" : "equip");
    if (d.kind === "tool") mk(isT ? "Stow" : "Hold", isT ? "unequipt" : "equip");
    if (d.kind === "food") mk("Eat", "use");
    mk("Drop", "drop");
    box.appendChild(el);
  });
}

async function packAct(act, id) {
  let r;
  if (act === "unequipw") r = await api("/api/inv/unequip", { slot: "weapon" });
  else if (act === "unequipt") r = await api("/api/inv/unequip", { slot: "tool" });
  else r = await api("/api/inv/" + act, { item: id });
  if (!r || !r.ok) { toast((r && r.error) || "that didn't work"); return; }
  if (r.nature) syncNature(r);
  if (r.events) playEvents(r.events);
  await syncInv();
  if (shopNpcId != null && $("sheet-shop").classList.contains("open")) await renderShopById();
}

// ---- the shop ----------------------------------------------------------------
async function openShop(npcId) {
  shopNpcId = npcId;
  await loadItems();
  await loadNpcs();
  await renderShopById();
  closeOverlays();
  $("sheet-shop").classList.add("open"); $("scrim").classList.add("on");
}

async function renderShopById() {
  const n = npcById(shopNpcId);
  if (!n) { closeOverlays(); return; }
  $("shop-name").textContent = n.name;
  $("shop-gold").textContent = `${packState ? packState.gold : 0} gold`;
  const box = $("shop-stock"); box.innerHTML = "";
  if (!n.stock || !n.stock.length) box.innerHTML = `<div class="melody-empty">bare shelves</div>`;
  (n.stock || []).forEach(ln => {
    const d = itemById(ln.item); if (!d) return;
    const row = document.createElement("div"); row.className = "irow";
    row.appendChild(gearIcon(d.tile_id));
    const main = document.createElement("div"); main.className = "irow-main";
    const b = document.createElement("b"); b.textContent = d.name + (ln.qty >= 0 ? ` ×${ln.qty}` : "");
    const sub = document.createElement("span"); sub.className = "irow-sub";
    sub.textContent = itemDesc(d);
    main.appendChild(b); main.appendChild(sub); row.appendChild(main);
    const buy = document.createElement("button");
    buy.textContent = `Buy ${ln.price}g`;
    const broke = !packState || packState.gold < ln.price, out = ln.qty === 0;
    buy.disabled = broke || out;
    if (out) buy.textContent = "Sold out";
    buy.onclick = () => shopBuy(d.id);
    row.appendChild(buy); box.appendChild(row);
  });
  const sell = $("shop-sell"); sell.innerHTML = "";
  const inv = packState ? packState.inv : [];
  if (!inv.length) sell.innerHTML = `<div class="melody-empty">nothing to sell</div>`;
  inv.forEach(it => {
    const d = itemById(it.item) || { name: it.name, price: 0, tile_id: 0 };
    const val = Math.max(1, Math.floor((d.price || 0) / 2));
    const row = document.createElement("div"); row.className = "irow";
    row.appendChild(gearIcon(d.tile_id));
    const main = document.createElement("div"); main.className = "irow-main";
    const b = document.createElement("b"); b.textContent = `${it.name} ×${it.qty}`;
    const sub = document.createElement("span"); sub.className = "irow-sub";
    sub.textContent = itemDesc(d);
    main.appendChild(b); main.appendChild(sub); row.appendChild(main);
    const sb = document.createElement("button"); sb.textContent = `Sell +${val}g`;
    sb.onclick = () => shopSell(d.id || it.item);
    row.appendChild(sb); sell.appendChild(row);
  });
}

async function shopBuy(iid) {
  const r = await api("/api/shop/buy", { npc: shopNpcId, item: iid });
  if (!r || !r.ok) { toast((r && r.error) || "no deal"); return; }
  if (r.events) await playEvents(r.events);
  await syncInv(); await loadNpcs(); await renderShopById();
}

async function shopSell(iid) {
  const r = await api("/api/shop/sell", { npc: shopNpcId, item: iid });
  if (!r || !r.ok) { toast((r && r.error) || "no deal"); return; }
  if (r.events) await playEvents(r.events);
  await syncInv(); await loadNpcs(); await renderShopById();
}

// ---- menu wiring --------------------------------------------------------------
$("menu-items").onclick = () => { toggleOverlay("sheet-items"); loadItems(); };
$("menu-npcs").onclick = () => { toggleOverlay("sheet-npcs"); loadItems(); loadNpcs(); };
// v5.50.10: the Pack button drags — it kept sitting under Lloyd's thumb in
// play mode. A tap still opens the pack sheet; a drag parks it, and the spot
// persists per device like the Play and Melody buttons.
let packBtnMoved = false;
$("pack-btn").onclick = () => {
  if (packBtnMoved) { packBtnMoved = false; return; }   // it was a drag, not a tap
  toggleOverlay("sheet-pack"); syncInv();
};
(function initPackBtnDrag() {
  const btn = $("pack-btn");
  const clamp = () => {
    const w = btn.offsetWidth || 80, h = btn.offsetHeight || 44;
    btn.style.left = Math.min(Math.max(0, btn.offsetLeft), window.innerWidth - w) + "px";
    btn.style.top = Math.min(Math.max(48, btn.offsetTop), window.innerHeight - h - 8) + "px";
    btn.style.right = "auto"; btn.style.bottom = "auto";
  };
  try {   // restore the parked spot, if any
    const p = JSON.parse(localStorage.getItem("crumbs.packBtnPos") || "null");
    if (p && isFinite(p.left) && isFinite(p.top)) {
      btn.style.left = Math.min(Math.max(0, p.left), window.innerWidth - 80) + "px";
      btn.style.top = Math.min(Math.max(48, p.top), window.innerHeight - 52) + "px";
      btn.style.right = "auto"; btn.style.bottom = "auto";
    }
  } catch (e) {}
  let drag = null;
  btn.addEventListener("pointerdown", e => {
    e.preventDefault();
    try { btn.setPointerCapture(e.pointerId); } catch (_) {}
    drag = { x0: e.clientX, y0: e.clientY, l0: btn.offsetLeft, t0: btn.offsetTop, moved: false };
  });
  btn.addEventListener("pointermove", e => {
    if (!drag) return;
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.moved && Math.hypot(dx, dy) < 10) return;   // 10px: tap or drag?
    drag.moved = true;
    e.preventDefault();
    btn.style.left = (drag.l0 + dx) + "px";
    btn.style.top = (drag.t0 + dy) + "px";
    btn.style.right = "auto"; btn.style.bottom = "auto";
    clamp();
  });
  const release = () => {
    if (drag && drag.moved) {
      packBtnMoved = true;   // swallow the click that follows a drag
      clamp();   // only on-screen coords ever get saved
      try { localStorage.setItem("crumbs.packBtnPos",
        JSON.stringify({ left: btn.offsetLeft, top: btn.offsetTop })); } catch (e) {}
    }
    drag = null;
  };
  btn.addEventListener("pointerup", release);
  btn.addEventListener("pointercancel", release);
})();

// v5.28: Melody chat dock — Phase 1 agent (teach + diagnose, read-only).
// v5.28.1: demo mode — pre-login taste, knowledge-base only, 5/day/IP.
const MELODY = { open: false, ready: false, busy: false, demo: false, phase: "boot", tier: null };  // v5.51.8: tier arrives with the first quota
// v5.29.2: bootloader — she warms up before she thinks. Phases:
// boot (loading her remembered self) -> warmup (the makeup beat) ->
// ready (she takes questions) | offline (health check failed).
function melodyPhase(p) {
  MELODY.phase = p;
  MELODY.ready = (p === "ready");
  const dot = $("melody-dot"), ty = $("melody-typing"), send = $("melody-send");
  if (send) send.disabled = (p !== "ready") || MELODY.busy;
  if (dot) {
    dot.textContent = p === "ready" ? "\uD83D\uDFE2" : p === "offline" ? "\u26AB" : "\uD83D\uDFE1";
    dot.title = p === "ready" ? "Melody is ready" :
      p === "offline" ? "Melody is offline" : "Melody is getting ready\u2026";
  }
  if (ty && !MELODY.busy) {
    if (p === "boot") { ty.hidden = false; ty.textContent = "Melody is waking up\u2026"; }
    else if (p === "warmup") { ty.hidden = false; ty.textContent = "\uD83D\uDC84 Putting her makeup on\u2026"; }
    else { ty.hidden = true; }
  }
}
// v5.29.2: her remembered self is cached per user — the dock paints instantly
// from cache and refreshes behind her back, instead of re-reading her
// whole memory on every single boot.
function melHistKey() { return "melody-hist-" + (MEL_TTS.user || "anon"); }
function melHistLoad() {
  try {
    const arr = JSON.parse(localStorage.getItem(melHistKey()) || "[]");
    return Array.isArray(arr) ? arr.slice(-40) : [];
  } catch (e) { return []; }
}
function melHistSave(hist) {
  try { localStorage.setItem(melHistKey(), JSON.stringify((hist || []).slice(-40))); }
  catch (e) {}
}
function melodyEsc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function melodyFmt(text) {
  return melodyEsc(text).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
}
function melodyAdd(role, text) {
  const log = $("melody-log");
  const d = document.createElement("div");
  d.className = "mel-msg " + (role === "user" ? "user" : "mel");
  d.innerHTML = melodyFmt(text);
  log.appendChild(d);
  log.scrollTop = log.scrollHeight;
}
// v5.51.8: Lloyd's tier ladder — free texts, basic talks (default voice),
// pro talks in any voice and she builds. Voice UI follows the tier.
function melTierUI() {
  const t = MELODY.tier || "free";
  const voice = (t === "basic" || t === "pro");  // mic + speaker
  const picker = (t === "basic" || t === "pro");  // v5.51.9: basic picks
                                                  // female/male, pro gets the shelf
  $("melody-mic").style.display = voice ? "" : "none";
  $("melody-speaker").style.display = voice ? "" : "none";
  $("melody-voicebtn").style.display = picker ? "" : "none";
  if (!picker) $("melody-voicerow").hidden = true;
}
function melodySetQuota(q) {
  if (!q) return;
  if (q.tier && q.tier !== MELODY.tier) {
    MELODY.tier = q.tier;
    melTierUI();
  }
  // v5.52.0: trial banner + token jar in the quota readout
  let txt = "";
  if (q.trial) txt = "PRO TRIAL · " + q.trial_left + " calls left · ";
  else if (MELODY.tier) txt = MELODY.tier + " · ";
  if (typeof q.remaining === "number") txt += q.remaining + " left this month";
  if (q.tokens > 0) txt += " · " + q.tokens + " tokens";
  if (txt) $("melody-quota").textContent = txt;
}
// v5.29: voice both ways (round-1 ask #20) — TTS out, mic in.
// TTS is client-side Web Speech only (no server change, zero cost);
// the mic records with MediaRecorder and POSTs to /api/melody/stt,
// which transcribes with Groq Whisper on the chat brain's key.
const MEL_TTS = { on: true, user: "", unlocked: false };
// v5.29.1: iOS Safari refuses speechSynthesis until a user gesture primes it —
// her voice stays gated behind an unlock that only real taps can trigger.
function melTtsUnlock() {  // call from tap handlers only: needs the gesture
  if (MEL_TTS.unlocked) return;
  try {
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(" ");  // near-silent primer
    u.volume = 0;
    speechSynthesis.speak(u);
    MEL_TTS.unlocked = true;
  } catch (e) {}
}
function melTtsKey() { return "melody-tts-" + (MEL_TTS.user || "anon"); }
function melTtsLoad() {
  try {
    const v = localStorage.getItem(melTtsKey());
    MEL_TTS.on = (v === null) ? true : v === "1";  // default: voice on
  } catch (e) { MEL_TTS.on = true; }
}
function melTtsSave() {
  try { localStorage.setItem(melTtsKey(), MEL_TTS.on ? "1" : "0"); } catch (e) {}
}
function melTtsIcon() {
  $("melody-speaker").textContent = MEL_TTS.on ? "\uD83D\uDD0A" : "\uD83D\uDD07";
  $("melody-speaker").title = MEL_TTS.on ? "Melody's voice: on" : "Melody's voice: off";
}
// v5.51.7: Lloyd picks her voice — his saved choice beats her default.
function melVoiceKey() { return "melody-voice-" + (MEL_TTS.user || "anon"); }
// v5.51.9: Basic gets the two curated defaults (female/male); the full
// device library stays a Pro extra.
function melLoadVoices() {
  try {
    if (!("speechSynthesis" in window)) return;
    const sel = $("melody-voice");
    if (!sel) return;
    const all = speechSynthesis.getVoices() || [];
    const en = all.filter(v => v.lang && v.lang.toLowerCase().indexOf("en") === 0);
    const saved = localStorage.getItem(melVoiceKey());
    const isPro = (MELODY.tier === "pro");
    sel.innerHTML = "";
    if (isPro) {
      const auto = document.createElement("option");
      auto.value = "";
      auto.textContent = "Auto (her default voice)";
      sel.appendChild(auto);
      en.forEach(v => {
        const o = document.createElement("option");
        o.value = v.name;
        o.textContent = v.name + " (" + v.lang + ")";
        sel.appendChild(o);
      });
      sel.value = saved && en.some(v => v.name === saved) ? saved : "";
    } else {
      // basic: one female, one male — the default pair
      const f = document.createElement("option");
      f.value = "female"; f.textContent = "\u2640 Female (default)";
      const m = document.createElement("option");
      m.value = "male"; m.textContent = "\u2642 Male";
      sel.appendChild(f); sel.appendChild(m);
      sel.value = (saved === "male") ? "male" : "female";
    }
  } catch (e) {}
}
function melSaveVoice(name) {
  try {
    if (name) localStorage.setItem(melVoiceKey(), name);
    else localStorage.removeItem(melVoiceKey());
  } catch (e) {}
}
function melPickMaleVoice(en) {
  // his male register — a warm male voice when one is on the device
  const masc = ["daniel", "david", "mark", "alex", "fred", "aaron",
    "google uk english male", "microsoft david", "microsoft mark",
    "microsoft guy", "microsoft christopher", "nicolas", "paul", "jorge"];
  for (const m of masc) {
    const hit = en.find(v => v.name.toLowerCase().indexOf(m) >= 0);
    if (hit) return hit;
  }
  return null;
}
function melPickVoice() {
  try {
    const all = speechSynthesis.getVoices() || [];
    const en = all.filter(v => v.lang && v.lang.toLowerCase().indexOf("en") === 0);
    if (!en.length) return null;
    // his pick wins — he didn't care for her default sound
    try {
      const saved = localStorage.getItem(melVoiceKey());
      if (saved === "male") {
        // basic's male default
        return melPickMaleVoice(en) || en[0];
      }
      if (saved && saved !== "female") {
        // pro's specific voice
        const hit = en.find(v => v.name === saved);
        if (hit) return hit;
      }
    } catch (e) {}
    // her register is the charming teacher — a warm female voice when one
    // is on the device, otherwise the first English voice
    const fem = ["samantha", "zira", "aria", "jenny", "susan", "karen",
      "moira", "tessa", "google us english", "microsoft aria",
      "microsoft jenny", "microsoft zira", "microsoft sara"];
    for (const f of fem) {
      const hit = en.find(v => v.name.toLowerCase().indexOf(f) >= 0);
      if (hit) return hit;
    }
    return en[0];
  } catch (e) { return null; }
}
function melPlain(text) {  // strip markdown for the voice — speak words, not markup
  return String(text).replace(/\*\*/g, "").replace(/[*_`#]/g, "")
    .replace(/\s+/g, " ").trim().slice(0, 600);
}
// v5.51.6: she speaks the reply's language — detect the script and pick a
// matching device voice, falling back to her English voice.
function melLangOf(text) {
  const t = String(text || "");
  if (/[\u4e00-\u9fff]/.test(t)) return "zh";
  if (/[\u3040-\u30ff]/.test(t)) return "ja";
  if (/[\uac00-\ud7af]/.test(t)) return "ko";
  if (/[\u0600-\u06ff]/.test(t)) return "ar";
  if (/[\u0400-\u04ff]/.test(t)) return "ru";
  if (/[\u0900-\u097f]/.test(t)) return "hi";
  if (/[\u0e00-\u0e7f]/.test(t)) return "th";
  if (/[\u0590-\u05ff]/.test(t)) return "he";
  return "en";
}
function melPickVoiceFor(text) {
  try {
    const lang = melLangOf(text);
    if (lang !== "en") {
      const all = speechSynthesis.getVoices() || [];
      const hit = all.find(v => v.lang && v.lang.toLowerCase().indexOf(lang) === 0);
      if (hit) return hit;
    }
  } catch (e) {}
  return melPickVoice();  // English (her warm female default) or bust
}
function melSpeak(text) {
  if (!MEL_TTS.on || !MEL_TTS.unlocked) return;  // v5.29.1: silent until a tap unlocks her voice
  try {
    if (!("speechSynthesis" in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(melPlain(text));
    const v = melPickVoiceFor(text);
    if (v) u.voice = v;
    u.rate = 1.02; u.pitch = 1.05;  // warm and teacher-y
    speechSynthesis.speak(u);
  } catch (e) {}
}
function melSay(text) {
  melodyAdd("mel", text);
  if (typeof recorder !== "undefined" && recorder && recAuto) clipSetCaption(text);   // v5.53: her words burn into the clip
  melSpeak(text);
}  // she speaks her replies
function melTtsToggle() {
  melTtsUnlock();  // v5.29.1: tap counts as the gesture, so the test line always plays
  MEL_TTS.on = !MEL_TTS.on; melTtsSave(); melTtsIcon();
  try { speechSynthesis.cancel(); } catch (e) {}
  if (MEL_TTS.on) melSpeak("Voice on, sugar!");
}
// ---- mic: MediaRecorder -> /api/melody/stt (iOS Safari has no web SpeechRecognition)
let melRec = null, melChunks = [], melStream = null, melRecTimer = 0;
function melMicMime() {
  const cands = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  try {
    for (const m of cands)
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
  } catch (e) {}
  return "";
}
function melStopRec() {
  clearTimeout(melRecTimer);
  try { if (melRec && melRec.state !== "inactive") melRec.stop(); } catch (e) {}
  melRec = null;
  if (melStream) {
    try { melStream.getTracks().forEach(t => t.stop()); } catch (e) {}
    melStream = null;
  }
  $("melody-mic").classList.remove("rec");
  $("melody-mic").title = "Talk to Melody";
}
async function melSendClip(mime) {
  $("melody-typing").textContent = "Heard you \u2014 writing it down\u2026";
  const blob = new Blob(melChunks, { type: (mime.split(";")[0]) || "audio/webm" });
  melChunks = [];
  if (!blob.size) {
    $("melody-typing").hidden = true;
    melSay("I didn't catch anything \u2014 try again?");
    return;
  }
  const fd = new FormData();
  fd.append("audio", blob, "voice." + (mime.indexOf("mp4") >= 0 ? "m4a" : "webm"));
  try {
    const r = await fetch("/api/melody/stt", { method: "POST", body: fd });
    const j = await r.json();
    $("melody-typing").hidden = true;
    if (j.ok && j.text) {
      // v5.51.6: she heard him — send it straight through, no confirmation
      // step. The "check my hearing" stop only happens when her hearing is
      // doubtful (empty or too short to trust).
      const heard = j.text.trim();
      melodySetQuota(j.quota);
      if (heard.length > 3) {
        $("melody-input").value = heard;
        melodySend();
      } else {
        $("melody-input").value = heard;
        $("melody-input").focus();
        melSay("I didn't quite catch that \u2014 check below and hit Send, or try again?");
      }
    } else {
      const why = j.retry_after ? ("slow down — try again in " + j.retry_after + "s")
                                : (j.detail || j.error || "Voice input hiccuped \u2014 type it for me?");
      melSay(why);
    }
  } catch (e) {
    $("melody-typing").hidden = true;
    melSay("I can't reach the server right now \u2014 is crumbs_hud.py running?");
  }
}
async function melodyMicTap() {
  if (MELODY.demo) return;  // mic is hidden in demo — belt and suspenders
  if (MELODY.phase !== "ready") {  // v5.29.2: bootloader governor
    toast("Give her a sec \u2014 she's still getting ready \uD83D\uDC84");
    return;
  }
  if (melRec) { melStopRec(); return; }  // tap again to stop early
  if (!window.MediaRecorder || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    melSay("This browser can't do voice input \u2014 type it for me instead?");
    return;
  }
  try { melStream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) {
    melSay("I can't hear you \u2014 the mic is blocked. " +
      "Check the browser's mic permission and tap me again.");
    return;
  }
  melChunks = [];
  const mime = melMicMime();
  try { melRec = new MediaRecorder(melStream, mime ? { mimeType: mime } : {}); }
  catch (e) { melRec = null; }
  if (!melRec) {
    try { melStream.getTracks().forEach(t => t.stop()); } catch (e) {}
    melStream = null;
    melSay("Recording didn't start on this device \u2014 type it for me?");
    return;
  }
  melRec.ondataavailable = e => { if (e.data && e.data.size) melChunks.push(e.data); };
  melRec.onstop = () => melSendClip(mime);
  melRec.start();
  $("melody-mic").classList.add("rec");
  $("melody-mic").title = "Recording\u2026 tap to stop";
  $("melody-typing").hidden = false;
  $("melody-typing").textContent = "Listening\u2026 tap the mic to stop";
  melRecTimer = setTimeout(melStopRec, 30000);  // 30s cap — auto-stop
}
function melodyGreet() {
  melSay("Hey! I'm Melody \u2014 your guide inside Crumbs World. " +
    "Ask me how to paint, find tiles, undo, or what's wrong with your map!");
}
// v5.48: her eyes — a compact snapshot of the live game rides with every
// chat message. The server treats it as untrusted data (cleaned + capped);
// here we just keep it small: dims, cursor, open panel, budget, placed
// characters (cap 12), patrol count.
function melodyWorld() {
  try {
    const npcs = [];
    outer:
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const oc = objects[y] && objects[y][x];
      const oid = oc == null ? null : objTid(oc);
      if (oid == null) continue;
      npcs.push({ id: oid, x: x, y: y });
      if (npcs.length >= 12) break outer;
    }
    let sel = null;
    try {
      if (typeof inspectPos !== "undefined" && inspectPos &&
          inspectPos.x >= 0 && inspectPos.y >= 0)
        sel = { x: inspectPos.x, y: inspectPos.y };
    } catch (e) {}
    let budget = null;
    try {
      const c = budgetCounts({ tags: semGrid, objects: objects, patrols: patrols,
        fxIds: fxOnMap, tiles: tiles, undoDepth: undoDepth, redoDepth: redoDepth });
      budget = { painted: c.painted | 0, npcs: c.npcs | 0, fx: c.fx | 0 };
    } catch (e) {}
    const snap = { w: W, h: H, npcs: npcs,
      counts: { patrols: (patrols || []).length } };
    if (sel) snap.sel = sel;
    try { if (typeof sheetView !== "undefined" && sheetView) snap.tool = sheetView; } catch (e) {}
    if (budget) snap.budget = budget;
    return snap;
  } catch (e) { return null; }
}
async function melodySend() {
  melTtsUnlock();  // v5.29.1: send is a tap — her reply may speak
  if (MELODY.phase !== "ready") {  // v5.29.2: bootloader governor — no thinking before she's dressed
    toast("Give her a sec \u2014 she's still getting ready \uD83D\uDC84");
    return;
  }
  const inp = $("melody-input");
  const msg = inp.value.trim();
  if (!msg || MELODY.busy) return;
  inp.value = "";
  melodyAdd("user", msg);
  MELODY.busy = true;
  $("melody-send").disabled = true;
  $("melody-typing").textContent = "Melody is thinking\u2026";
  $("melody-typing").hidden = false;
  try {
    // v5.28.1: demo posts to the no-auth taste endpoint
    const url = MELODY.demo ? "/api/melody/demo" : "/api/melody/chat";
    const r = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: msg, world: melodyWorld() }) });
    const j = await r.json();
    if (j.ok) {
      melSay(j.reply); melodySetQuota(j.quota);
      // v5.29.2: keep the cached self current for the next boot
      try {
        melHistSave([...$("melody-log").children].map(d => ({
          role: d.classList.contains("user") ? "user" : "mel",
          content: d.textContent
        })));
      } catch (e) {}
    }
    else {
      const why = j.retry_after ? ("slow down — try again in " + j.retry_after + "s")
                                : (j.detail || j.error || "Hmm, that didn't go through \u2014 try again?");
      melodyAdd("mel", why);
    }
  } catch (e) {
    melodyAdd("mel", "I can't reach the server right now \u2014 " +
      "is crumbs_hud.py running?");
  }
  MELODY.busy = false;
  if (MELODY.phase === "ready") {  // v5.29.2: stay governed if she's still warming up
    $("melody-send").disabled = false;
    $("melody-typing").hidden = true;
  }
  inp.focus();
}
async function melodyInitInner() {
  melodyPhase("boot");
  let h;
  try { h = await (await fetch("/api/melody/health")).json(); }
  catch (e) { melodyPhase("offline"); return; }
  if (!h || !h.ok) { melodyPhase("offline"); return; }  // agent module missing — dock stays hidden
  // v5.28.1: leaving demo mode behind — full dock for the logged-in player
  MELODY.demo = false;
  $("melody-dock").classList.remove("demo");
  $("melody-title").textContent = "Melody";
  $("melody-status").onclick = async () => {
    const btn = $("melody-status");
    btn.disabled = true;
    try {
      const r = await fetch("/api/melody/status");
      const j = await r.json();
      if (!r.ok || !j.ok) {
        melodyAdd("mel", r.status === 403 ? "That server status is private to the world owner." : "I couldn't read my server status right now.");
      } else {
        const b = j.brain || {};
        const state = b.configured ? "configured (not live-tested)" : "not configured";
        const provider = b.primary || b.mode || "none";
        const model = b.model ? " · " + b.model : "";
        const credential = b.credential_present ? "Credential detected; validity hasn't been checked." : "No credential detected.";
        const call = b.last_call || {};
        const recent = call.at
          ? " Last call: " + call.outcome + " at " + call.at +
            (call.latency_ms == null ? "" : " (" + call.latency_ms + " ms)") +
            (call.provider ? " via " + call.provider + (call.fallback_used ? " after fallback" : "") : "") +
            (call.error_type ? " [" + call.error_type + "]" : "") + "."
          : " No provider call has completed since this server started.";
        melodyAdd("mel", "Server status: brain " + state + " via " + provider + model + ". " + credential + recent + " No key value is shown here.");
      }
    } catch (e) {
      melodyAdd("mel", "I couldn't reach the status check. Is the game server running?");
    } finally { btn.disabled = false; }
  };
  $("melody-clear").style.display = "";
  // v5.29: voice — TTS toggle persisted per user, mic for signed-in players
  MEL_TTS.user = h.user || "anon"; melTtsLoad(); melTtsIcon();
  $("melody-speaker").onclick = melTtsToggle;
  // v5.51.7: voice picker — tap the face to open the list, pick one to hear it
  $("melody-voicebtn").onclick = () => {
    const row = $("melody-voicerow");
    row.hidden = !row.hidden;
    if (!row.hidden) melLoadVoices();
  };
  $("melody-voice").onchange = e => {
    melSaveVoice(e.target.value);
    melTtsUnlock();
    melSpeak("Hi! This is my new voice — how do I sound?");
  };
  melLoadVoices();
  try {
    if ("speechSynthesis" in window)
      speechSynthesis.onvoiceschanged = () => melLoadVoices();
  } catch (e) {}
  $("melody-mic").style.display = "";
  $("melody-mic").onclick = melodyMicTap;
  $("melody-log").innerHTML = "";
  $("melody-fab").hidden = false;
  placeMelFab();  // v5.34: restore the parked spot (or the default corner)
  placeMelDock(); melDockDragInit();  // v5.51.6: the chat dock parks where you drag it
  dodgeMelFab();  // v5.49.1: …but never on top of the open sheet
  // v5.34: the Mel button drags — a tap (no movement) opens the dock, a drag
  // parks it. melFabMoved swallows the click that follows a drag.
  let melFabMoved = false;
  $("melody-fab").onclick = () => {
    if (melFabMoved) { melFabMoved = false; return; }
    if ($("melody-dock").hidden) openMelDock();   // v5.50: the one door in
    else { $("melody-dock").hidden = true; MELODY.open = false; }
  };
  $("mel-talk").onclick = () => openMelDock();   // v5.50: the talk chip knocks too
// v5.51.6: the chat dock drags by its header and remembers where you park it.
function placeMelDock() {
  const dock = $("melody-dock");
  if (!dock) return;
  let p = null;
  try { p = JSON.parse(localStorage.getItem("crumbs_meldock")); } catch (e) {}
  if (p && typeof p.x === "number" && typeof p.y === "number") {
    dock.style.left = p.x + "px"; dock.style.top = p.y + "px";
    dock.style.right = "auto"; dock.style.bottom = "auto";
  }
  clampMelDock();
}
function clampMelDock() {
  const dock = $("melody-dock");
  if (!dock || dock.hidden) return;
  const w = dock.offsetWidth || 320, h = dock.offsetHeight || 420;
  let x = parseFloat(dock.style.left), y = parseFloat(dock.style.top);
  if (!isFinite(x)) x = window.innerWidth - w - 14;
  if (!isFinite(y)) y = window.innerHeight - h - 76;
  x = Math.max(0, Math.min(x, window.innerWidth - w));
  y = Math.max(48, Math.min(y, window.innerHeight - 60));
  dock.style.left = x + "px"; dock.style.top = y + "px";
  dock.style.right = "auto"; dock.style.bottom = "auto";
}
function melDockDragInit() {
  const dock = $("melody-dock"), head = $("melody-head");
  if (!dock || !head || head.dataset.dragInit) return;
  head.dataset.dragInit = "1";
  head.style.cursor = "grab";
  head.style.touchAction = "none";
  head.addEventListener("pointerdown", e => {
    if (e.target.closest("button")) return;  // the header buttons still tap
    e.preventDefault();
    try { head.setPointerCapture(e.pointerId); } catch (_) {}
    const sx = e.clientX, sy = e.clientY;
    const r = dock.getBoundingClientRect();
    const ox = sx - r.left, oy = sy - r.top;
    let dragging = false;
    const mv = ev => {
      if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 10) return;
      dragging = true;
      head.style.cursor = "grabbing";
      dock.style.left = (ev.clientX - ox) + "px";
      dock.style.top = (ev.clientY - oy) + "px";
      dock.style.right = "auto"; dock.style.bottom = "auto";
    };
    const up = () => {
      head.removeEventListener("pointermove", mv);
      head.removeEventListener("pointerup", up);
      head.removeEventListener("pointercancel", up);
      head.style.cursor = "grab";
      if (dragging) {
        clampMelDock();
        try { localStorage.setItem("crumbs_meldock",
          JSON.stringify({ x: parseFloat(dock.style.left), y: parseFloat(dock.style.top) })); } catch (_) {}
      }
    };
    head.addEventListener("pointermove", mv);
    head.addEventListener("pointerup", up);
    head.addEventListener("pointercancel", up);
  });
}
window.addEventListener("resize", () => { try { clampMelDock(); } catch (_) {} });
  $("melody-fab").addEventListener("pointerdown", e => {
    e.preventDefault();
    const fab = $("melody-fab");
    try { fab.setPointerCapture(e.pointerId); } catch (_) {}
    const sx = e.clientX, sy = e.clientY;
    const ox = e.clientX - fab.offsetLeft, oy = e.clientY - fab.offsetTop;
    let dragging = false;
    const mv = ev => {
      if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 10) return;
      dragging = true;
      fab.classList.add("dragging");
      fab.style.left = (ev.clientX - ox) + "px";
      fab.style.top = (ev.clientY - oy) + "px";
      fab.style.right = "auto"; fab.style.bottom = "auto";
      clampMelFab();
    };
    const up = () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      fab.classList.remove("dragging");
      if (dragging) {
        melFabMoved = true;
        melFabDodged = false;  // v5.49.1: a manual park always beats the dodge
        clampMelFab();   // only on-screen coords ever get saved
        try { localStorage.setItem("crumbs_melfab",
          JSON.stringify({ x: fab.offsetLeft, y: fab.offsetTop })); } catch (err) {}
      }
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  });
  $("melody-min").onclick = () => {
    $("melody-dock").hidden = true; MELODY.open = false;
  };
  $("melody-send").onclick = melodySend;
  $("melody-input").onkeydown = e => { if (e.key === "Enter") melodySend(); };
  $("melody-clear").onclick = async () => {
    try {
      await fetch("/api/melody/clear", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: "{}" });
    } catch (e) { /* best effort */ }
    melHistSave([]);  // v5.29.2: clearing wipes the cached self too
    $("melody-log").innerHTML = "";
    melodyGreet();
  };
  // v5.29.2: bootloader — paint her remembered self instantly from cache,
  // then refresh her memory behind her back while she warms up.
  melHistLoad().forEach(m => melodyAdd(m.role === "user" ? "user" : "mel", m.content));
  melodyPhase("boot");
  let hist = null;
  try {
    hist = (await (await fetch("/api/melody/history")).json()).history || [];
  } catch (e) { /* offline — the cached self stands in */ }
  if (hist) {
    if (hist.length || $("melody-log").children.length) {
      $("melody-log").innerHTML = "";
      hist.forEach(m => melodyAdd(m.role === "user" ? "user" : "mel", m.content));
    }
    melHistSave(hist);
  }
  if (!$("melody-log").children.length) melodyGreet();
  // v5.29.2: the makeup beat — she's loaded, now she gets dressed
  melodyPhase("warmup");
  await new Promise(r => setTimeout(r, 1100));
  melodyPhase("ready");
}
async function melodyInit() {
  // v5.50.3: loader guard — an internal stumble marks her offline instead
  // of hanging at "getting ready" and leaking an unhandled rejection.
  try { await melodyInitInner(); }
  catch (e) {
    melodyPhase("offline");
    try { toast("Melody's loader stumbled: " + (e && e.message || e)); } catch (_) {}
  }
}
// v5.28.1: pre-login demo — the taste before the profile. Knowledge-base
// only (zero brain cost), 5 questions/day/IP, nothing remembered.
function melodyGreetDemo() {
  melSay("Hey sugar, I'm Melody — this is just a little taste! " +
    "Ask me how to paint, use the tabs, or undo. Want the real me, with a " +
    "memory, a brain, and a voice? Make a free profile and log in!");
}
async function melodyDemo() {
  if (MELODY.busy) return;
  melodyPhase("boot");  // v5.29.2: bootloader even for the taste
  let h;
  try { h = await (await fetch("/api/melody/health")).json(); }
  catch (e) { melodyPhase("offline"); return; }
  if (!h || !h.ok) { melodyPhase("offline"); return; }
  MELODY.demo = true;
  melTtsUnlock();  // v5.29.1: demo tap is a gesture — prime her voice too
  $("melody-dock").classList.add("demo");
  $("melody-title").textContent = "Melody (demo)";
  $("melody-quota").textContent = "";
  $("melody-clear").style.display = "none";
  // v5.29: demo is zero-model-calls by design — no mic here. TTS still
  // works (it's client-side speech, free). Voice input unlocks with a profile.
  MEL_TTS.user = "demo"; melTtsLoad(); melTtsIcon();
  $("melody-speaker").onclick = melTtsToggle;
  // v5.51.7: voice picker — tap the face to open the list, pick one to hear it
  $("melody-voicebtn").onclick = () => {
    const row = $("melody-voicerow");
    row.hidden = !row.hidden;
    if (!row.hidden) melLoadVoices();
  };
  $("melody-voice").onchange = e => {
    melSaveVoice(e.target.value);
    melTtsUnlock();
    melSpeak("Hi! This is my new voice — how do I sound?");
  };
  melLoadVoices();
  try {
    if ("speechSynthesis" in window)
      speechSynthesis.onvoiceschanged = () => melLoadVoices();
  } catch (e) {}
  $("melody-mic").style.display = "none";
  $("melody-log").innerHTML = "";
  // wire the dock the same way the full init does
  $("melody-send").onclick = melodySend;
  $("melody-input").onkeydown = e => { if (e.key === "Enter") melodySend(); };
  $("melody-min").onclick = () => {
    $("melody-dock").hidden = true; MELODY.open = false;
  };
  $("melody-dock").hidden = false;
  MELODY.open = true;
  melodyGreetDemo();
  melodyPhase("warmup");  // v5.29.2: the makeup beat, then she's all yours
  await new Promise(r => setTimeout(r, 700));
  melodyPhase("ready");
  $("melody-input").focus();
}
(function () {  // demo button lives on the login overlay (pre-login)
  const b = $("login-demo");
  if (b) b.onclick = melodyDemo;
})();

// ============================================================================
// ---- v5.47: the HUD pass -----------------------------------------------------
// One bottom sheet (tile tray, inspector, animation, conceptual layers),
// a persistent budget strip, an always-visible Play button, NPC event cards
// with numbered pins, and Melody's reversible ghost suggestions.
// ============================================================================
let sheetView = "paint", sheetHeight = "peek";
let npcSelectedId = null;      // the patrol whose event card is open
let ghostSug = null;           // Melody's pending suggestion, rendered as ghost
// v5.53.5: tombstones for dismissed suggestions (their server-side id).
// Once the player accepts/declines, the poll never resurrects that
// suggestion — no matter what the server's file says (replica flap, a
// decline that raced the poll, a restarted server). Fresh proposals carry
// fresh ids, so they still render.
let sugDead = new Set();
let sugPollBusy = false;
// v5.54: the queue — every pending ghost oldest-first; ghostSug stays the head.
let sugQueue = [];
let sugQueueSig = "";
let sugSeen = new Set();       // v5.54: ghost ids already announced/filmed
let animGhost = null;          // v5.47.1: unaccepted animation ghost {tileId, preset, accepted}
let animRevert = null;         // v5.47.1: accepted animation suggestion, one-tap revert {tileId}
let viewSnap = null, selSnap = null;   // play-mode camera/selection snapshot
const animABBefore = new Map();  // v5.47: hold-Play A/B — tile id -> anim before the last preset
const animABAfter = new Map();   // tile id -> anim after the last preset

function animViewOpen() {
  if (sheetView !== "anim") return false;
  // v5.50: the animation panel lives wherever the renderer put it
  return PanelSys.layout === "trays"
    ? $("tray-right").classList.contains("open") && trayTab.right === "anim"
    : !$("hud-sheet").classList.contains("closed");
}

// -- the sheet's height/view state -------------------------------------------
// (v5.50: openSheet now lives on the PanelSys facade as an alias — the
// canonical open routes through whichever renderer is active)
function setSheetHeight(h) {
  var changed = (h !== sheetHeight);
  sheetHeight = h;
  const el = $("hud-sheet");
  el.classList.remove("peek", "half", "full", "closed");
  el.classList.add(sheetHeight);
  // v5.57 (A-3): the grab handle names its snap, with a haptic tick on change.
  var snapNames = { peek: "PEEK — drag up for tools", half: "HALF — drag up for full",
                    full: "FULL — drag down to close", closed: "CLOSED" };
  var sl = $("sheet-snaplabel");
  if (sl) sl.textContent = snapNames[sheetHeight] || sheetHeight.toUpperCase();
  if (changed) buzz(12);
  positionFabForSheet();
  dodgeMelFab();  // v5.49.1: the Mel button steps above the sheet, never on it
  renderSheet();
}
// v5.47.3: the brush bar docks above the sheet, so in peek the Play FAB
// steps up to clear it (bar top = 64 + 12 + 56 = 132 from viewport bottom;
// FAB bottom = 144). In half/full the bar rides high above the FAB's home,
// and in play (sheet closed) the bar is off-screen with the sheet — so the
// FAB keeps its classic spot everywhere else.
function positionFabForSheet() {
  const fab = $("btn-play-fab"), sh = $("hud-sheet");
  if (!fab || !sh) return;
  const closed = sh.classList.contains("closed");
  fab.style.bottom = (!closed && sheetHeight === "peek")
    ? "calc(144px + env(safe-area-inset-bottom))" : "";
}
// (v5.50: setSheetView now lives on the PanelSys facade as an alias — the
// canonical view switch also keeps the tray tabs in sync)
// the auto state machine picks the view from the selection; an override
// lets a caller force one facet (e.g. the Animation button)
function driveSheetView(over) {
  const sel = Object.assign({
    suggestion: !!ghostSug || !!animRevert,
    npc: npcSelectedId != null,
    animOpen: false,
    inspectPos: !!inspectPos,
    tilesOpen: selTile != null,
  }, over || {});
  const v = sheetAutoView(sel);
  // v5.50: the facade drives whichever renderer is active
  if (v !== sheetView) PanelSys.setView(v); else PanelSys.render();
}
function peekInfo() {
  if (sheetView === "paint")
    // v5.47.2: was `semLayer` — never declared, so every boot died here
    // with a ReferenceError (black map). The dock's layer is `logicalLayer`.
    return ((SEM_LAYER_DEFS[logicalLayer] || {}).name || logicalLayer || "ground") + " · " + (brushTool || "brush");
  if (sheetView === "tiles")
    return selTile != null ? tileLabel(selTile) : "pick a tile";
  if (sheetView === "inspect")
    return inspectPos ? "(" + inspectPos.x + "," + inspectPos.y + ")" : "tap the map";
  if (sheetView === "anim") {
    const t = (typeof beginnerTargetTile === "function") ? beginnerTargetTile() : null;
    return t ? (t.name || tileLabel(t.id)) : "pick a picture";
  }
  if (sheetView === "npc") {
    const p = patrols.find(p => p.id === npcSelectedId);
    return p ? npcCardName(p) + " · " + (p.points || []).length + " stops" : "no patrol";
  }
  if (sheetView === "suggest") return ghostSug ? (ghostSug.label || "ghost preview") : "ghost preview";
  return "";
}
function npcCardName(p) {
  if (p.x != null && p.y != null) {
    const nm = (typeof instanceName === "function") ? instanceName(p.x, p.y) : null;
    if (nm) return nm;
  }
  return tileLabel(p.tile_id);
}
function renderSheet() {
  const el = $("hud-sheet");
  if (!el) return;
  $("sheet-title").textContent = SHEET_TITLES[sheetView] || "Panel";
  const tabs = $("sheet-tabs");
  tabs.innerHTML = "";
  // v5.55: same back/forward as the tray tab bars
  const mkN = (label, title, fn, can) => {
    const n = document.createElement("button");
    n.type = "button"; n.textContent = label; n.title = title;
    n.className = "tnav"; n.disabled = !can; n.onclick = fn;
    tabs.appendChild(n);
  };
  mkN("‹", "Back — panel history, then back to the map",
      () => PanelSys.back(), true);
  mkN("›", "Forward (panel history)",
      () => PanelSys.fwd(), PanelSys.hix < PanelSys.hist.length - 1);
  const meta = [["paint", "🎨"], ["tiles", "🧱"], ["inspect", "🔍"], ["anim", "🎞"],
                ["npc", "🚶"], ["assets", "🗂"], ["suggest", "💡"]];
  // v5.61.0: layer-aware tabs — only views relevant to the active layer.
  const allowed = sheetViewsForLayer(typeof layer !== "undefined" ? layer : null);
  for (const [v, g] of meta) {
    if (!allowed.includes(v)) continue;
    // v5.57 (A-5): Law 11 retired for the suggest tab here too — it stays
    // visible always, matching renderTrayTabs (v5.54.1). A button that only
    // exists sometimes is undiscoverable.
    const b = document.createElement("button");
    b.type = "button"; b.textContent = g; b.title = SHEET_TITLES[v];
    b.classList.toggle("on", v === sheetView);
    // v5.61.0: on phone, tabs open the popup overlay instead of the sheet
    b.onclick = () => {
      if (typeof PhonePopup !== "undefined" && PhonePopup.isPhone()) {
        PhonePopup.open(v);
      } else {
        setSheetView(v);
      }
    };
    tabs.appendChild(b);
  }
  // v5.61.0: contextual Advanced toggle — Lloyd's call. Opens the sub-panel
  // with settings for the current view/layer.
  const ab = document.createElement("button");
  ab.type = "button"; ab.textContent = "⚙"; ab.title = "Advanced — contextual settings";
  ab.classList.toggle("on", !$("sheet-advanced").hidden);
  ab.onclick = () => {
    const p = $("sheet-advanced");
    p.hidden = !p.hidden;
    if (!p.hidden) renderAdvanced();
    renderSheet();
  };
  tabs.appendChild(ab);
  for (const v of SHEET_VIEWS) $("sheet-view-" + v).hidden = (v !== sheetView);
  $("sheet-peekline").textContent = sheetPeekLine(sheetView, peekInfo());
  if (sheetView === "npc") renderNpcCards();
  if (sheetView === "suggest") renderSuggestCard();
  if (sheetView === "assets") renderAssets();
  // v5.61.0: refresh Advanced if open — context may have changed
  if (!$("sheet-advanced").hidden) renderAdvanced();
}
// the grab: tap cycles peek -> half -> full; drag snaps up/down
function initSheetGrab() {
  const g = $("sheet-grab");
  let y0 = null, moved = false;
  g.addEventListener("pointerdown", e => { y0 = e.clientY; moved = false; });
  // v5.49.5: the [x] dismisses the sheet — stop its pointer from reaching the
  // grabber so the tap doesn't also cycle the sheet size
  const xc = $("sheet-close");
  xc.addEventListener("pointerdown", e => e.stopPropagation());
  xc.addEventListener("click", e => { e.stopPropagation(); setSheetHeight("closed"); });
  g.addEventListener("pointermove", e => {
    if (y0 == null) return;
    if (Math.abs(e.clientY - y0) > 12) moved = true;
  });
  const up = e => {
    if (y0 == null) return;
    const dy = e.clientY - y0; y0 = null;
    if (!moved) { setSheetHeight(sheetNextHeight(sheetHeight)); return; }
    // v5.49.2: drag down past peek dismisses the sheet — tap only cycles
    // sizes, and Play mode was the only way out before this
    const order = ["closed", "peek", "half", "full"];
    let i = order.indexOf(sheetHeight);
    if (i < 0) i = 1;
    i = i + (dy < 0 ? 1 : -1);
    // v5.49.2: dismissing takes a deliberate drag — a 12px nudge from peek
    // shouldn't close the panel by accident
    if (i === 0 && dy < 48) i = 1;
    i = Math.max(0, Math.min(3, i));
    setSheetHeight(order[i]);
  };
  g.addEventListener("pointerup", up);
  g.addEventListener("pointercancel", () => { y0 = null; });
}
// -- v5.50: panel modules — content that doesn't know its container ----------
// A module is a DOM subtree with a preferred tray. The sheet views are
// already wrapper divs, so they ARE the module roots; the tools get a
// wrapper so the renderers can move them like everything else. Renderers
// move the roots around; nothing inside a root cares where it lives.
const PANEL_MODULES = [
  { id: "paint",   icon: "🎨", tray: "left"  },
  { id: "tiles",   icon: "🧱", tray: "left"  },
  { id: "tools",   icon: "🛠", tray: "right" },
  { id: "inspect", icon: "🔍", tray: "right" },
  { id: "anim",    icon: "🎞", tray: "right" },
  { id: "npc",     icon: "🚶", tray: "right" },
  { id: "assets",  icon: "🗂", tray: "right" },
  { id: "suggest", icon: "💡", tray: "right" },
];
function panelRoot(id) {
  return id === "tools" ? $("tray-view-tools") : $("sheet-view-" + id);
}
function panelHome(id) {   // the authored home a renderer returns a root to
  return id === "tools" ? $("tray-right") : $("sheet-body");
}
// one tab per tray remembers its module; the auto view machine drives them
let trayTab = { left: "tiles", right: "tools" };
// the brush bar + ••• tools' authored home (viewport bottom) — the sheet
// renderer docks them above the sheet, the tray renderer sends them home
let brushBarHome = null, moreSheetHome = null;

// content assembly (once): every module's nodes gather under its module
// root. This is the old v5.47 consolidation with the layout opinions removed.
function assemblePanelModules() {
  // paint view: the v5.46 conceptual-layer ribbon + room presets
  const pv = $("sheet-view-paint");
  const dock = $("sem-dock");
  if (dock) Array.from(dock.children).forEach(ch => pv.appendChild(ch));
  if (!$("room-presets")) {
    const rp = document.createElement("div");
    rp.id = "room-presets";
    rp.innerHTML = '<button id="btn-room" type="button">🏠 Dungeon room</button>' +
      '<button id="btn-arena" type="button">🏰 Boss arena</button>';
    rp.title = "one-tap starting layouts — editable after, one undo";
    pv.appendChild(rp);
    $("btn-room").onclick = () => placeRoomPreset("dungeon_room");
    $("btn-arena").onclick = () => placeRoomPreset("boss_arena");
  }
  // tiles view: the whole old left tray (palette, selected card, preview)
  const tv = $("sheet-view-tiles");
  const tray = $("tray-left");
  if (tray) Array.from(tray.children).forEach(ch => tv.appendChild(ch));
  // inspect view: the morphing inspector
  const iv = $("sheet-view-inspect");
  const si = $("sheet-inspect");
  if (si) { Array.from(si.children).forEach(ch => iv.appendChild(ch)); si.style.display = "none"; }
  // anim view: the animation panel (mode seg + beginner + advanced)
  const av = $("sheet-view-anim");
  ["anim-mode-seg", "anim-beginner", "anim-advanced"].forEach(id => {
    const n = $(id); if (n && n.parentElement !== av) av.appendChild(n);
  });
  // tools: wrap the right tray's buttons in their own module root so the
  // renderers can move them like any other module
  if (!$("tray-view-tools")) {
    const tw = document.createElement("div");
    tw.id = "tray-view-tools"; tw.className = "tray-view";
    const tr = $("tray-right");
    Array.from(tr.children).forEach(ch => tw.appendChild(ch));
    tr.appendChild(tw);
  }
  const bb = $("brush-bar"), ms = $("more-sheet");
  if (bb && !brushBarHome) brushBarHome = bb.parentElement;
  if (ms && !moreSheetHome) moreSheetHome = ms.parentElement;
  // the visible tab follows the auto view's tray
  const m0 = PANEL_MODULES.find(m => m.id === sheetView);
  if (m0) trayTab[m0.tray] = sheetView;
}

// -- v5.50: renderers — containers that don't know content ------------------
// Both implement: mount(), render(), openView(view, height), close(),
// reopen(), fabAvoid(). The sheet keeps every v5.47–v5.49 behavior; the
// trays resurrect the pre-v5.47 sides around the same modules.
const SheetRenderer = {
  id: "sheet",
  mount() {
    // every module root home, in tab order; tools stay a right-tray overlay
    SHEET_VIEWS.forEach(v => {
      const r = panelRoot(v), h = panelHome(v);
      if (r && h && r.parentElement !== h) h.appendChild(r);
    });
    const tw = panelRoot("tools"), tr = $("tray-right");
    if (tw && tr) {
      if (tw.parentElement !== tr) tr.appendChild(tw);
      tw.hidden = false;   // the tray renderer may have hidden it behind a tab
    }
    // the tray renderer's tab bars don't belong here
    ["tray-left", "tray-right"].forEach(id => {
      const t = $(id), bar = t && t.querySelector(":scope > .tray-tabs");
      if (bar) bar.remove();
    });
    // v5.47.3: the brush bar + ••• tools dock above the sheet
    const sh = $("hud-sheet"), bb = $("brush-bar"), ms = $("more-sheet");
    if (bb && bb.parentElement !== sh) sh.prepend(bb);
    if (ms && ms.parentElement !== sh) sh.prepend(ms);
    sh.style.display = "";
    // edge tabs: TILES opens the sheet; TOOLS still toggles the right tray
    const tl = $("tab-left"), er = $("tab-right");
    tl.textContent = "TILES"; tl.title = "Tile palette";
    tl.onclick = () => PanelSys.open("tiles");
    er.textContent = "TOOLS"; er.title = "Tools";
    er.onclick = () => toggleOverlay("tray-right");
    positionFabForSheet();   // v5.47.3: boot starts in peek — FAB clears the docked bar
    dodgeMelFab();           // a tray dodge may be stale — re-evaluate
    this.render();
  },
  render() { renderSheet(); },
  openView(view, height) {
    if (height) sheetHeight = height;
    // v5.49.2: a dismissed sheet reopens instead of staying shut — the
    // TILES edge tab is the way back in
    else if (sheetHeight === "peek" || sheetHeight === "closed") sheetHeight = "half";
    setSheetHeight(sheetHeight);
  },
  close() {   // play mode: full map for the run
    $("hud-sheet").classList.add("closed");
    positionFabForSheet();
  },
  reopen() {
    $("hud-sheet").classList.remove("closed");
    positionFabForSheet();
  },
  fabAvoid() {   // v5.49.1's dodge, now behind the renderer seam
    const top = melSheetTargetTop();
    return top === null ? null : { top };
  },
};

const TrayRenderer = {
  id: "trays",
  mount() {
    const tl = $("tray-left"), tr = $("tray-right");
    tl.style.display = ""; tr.style.display = "";
    PANEL_MODULES.forEach(m => {
      const host = m.tray === "left" ? tl : tr;
      const root = panelRoot(m.id);
      if (root && root.parentElement !== host) host.appendChild(root);
    });
    // no sheet, so the brush bar + ••• tools float at viewport bottom again
    const bb = $("brush-bar"), ms = $("more-sheet");
    if (bb && brushBarHome && bb.parentElement !== brushBarHome) brushBarHome.appendChild(bb);
    if (ms && moreSheetHome && ms.parentElement !== moreSheetHome) moreSheetHome.appendChild(ms);
    const fab = $("btn-play-fab");
    if (fab) fab.style.bottom = "";   // the peek clearance was sheet-only
    $("hud-sheet").style.display = "none";
    // edge tabs toggle the trays
    const el = $("tab-left"), er = $("tab-right");
    el.innerHTML = "◀ PANELS"; el.title = "Panels: tiles, paint";
    el.onclick = () => toggleOverlay("tray-left");
    er.innerHTML = "PANELS ▶"; er.title = "Panels: tools, inspect, animate";
    er.onclick = () => toggleOverlay("tray-right");
    this.render();
    dodgeMelFab();   // a sheet dodge may be stale — re-evaluate for trays
  },
  render() { renderTrayTabs(); },
  openView(view) {
    const m = PANEL_MODULES.find(m => m.id === view);
    if (!m) return;
    trayTab[m.tray] = view;
    const tray = $("tray-" + m.tray);
    if (tray.classList.contains("open")) this.render();
    else toggleOverlay(tray.id);
    dodgeMelFab();
  },
  close() { closeOverlays(); },   // play mode: trays shut till summoned
  reopen() { /* trays stay shut — the edge tabs summon them */ },
  fabAvoid() {   // v5.49.1's dodge, now behind the renderer seam
    const tr = $("tray-right");   // the open right tray is full-height: the button steps left of it
    if (tr && tr.classList.contains("open")) {
      const r = tr.getBoundingClientRect();
      if (r.width > 8) return { left: r.left };
    }
    // v5.50.8: same for the left tray — the button steps right of it
    const tl = $("tray-left");
    if (tl && tl.classList.contains("open")) {
      const r = tl.getBoundingClientRect();
      if (r.width > 8) return { right: r.right };
    }
    return null;
  },
};

// one tab bar per tray; the active module's root shows, the rest hide.
// v5.54.1: the suggest tab stays visible always (Law 11 retired for it) —
// a button that only exists sometimes is undiscoverable.
function renderTrayTabs() {
  ["left", "right"].forEach(side => {
    const tray = $("tray-" + side);
    let bar = tray.querySelector(":scope > .tray-tabs");
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "tray-tabs";
      tray.prepend(bar);
    }
    bar.innerHTML = "";
    // v5.55: Steph's back/forward — ‹ walks panel history, then back to the
    // map when history runs out; › walks forward again
    const mkNav = (label, title, fn, can) => {
      const n = document.createElement("button");
      n.type = "button"; n.textContent = label; n.title = title;
      n.className = "tnav"; n.disabled = !can; n.onclick = fn;
      bar.appendChild(n);
    };
    mkNav("‹", "Back — panel history, then back to the map",
          () => PanelSys.back(), true);
    mkNav("›", "Forward (panel history)",
          () => PanelSys.fwd(), PanelSys.hix < PanelSys.hist.length - 1);
    PANEL_MODULES.filter(m => m.tray === side).forEach(m => {
      // v5.61.0: layer-aware — only modules relevant to the active layer.
      // (The suggest tab used to stay visible always; Lloyd asked for the
      // filter everywhere to cut the overcrowded feeling.)
      if (typeof layer !== "undefined") {
        const allowed = sheetViewsForLayer(layer);
        // "tools" is the right-tray's own module root, always visible there.
        if (m.id !== "tools" && !allowed.includes(m.id)) return;
      }
      // v5.54.1: the suggest tab stays visible always — a button that only
      // exists sometimes is undiscoverable. Empty state handled in the card.
      const b = document.createElement("button");
      b.type = "button"; b.textContent = m.icon;
      b.title = SHEET_TITLES[m.id] || m.id;
      b.classList.toggle("on", trayTab[side] === m.id);
      // v5.61.0: on phone, tray tabs open the popup overlay too
      b.onclick = () => {
        if (typeof PhonePopup !== "undefined" && PhonePopup.isPhone()
            && m.id !== "tools") {
          PhonePopup.open(m.id);
        } else {
          PanelSys.setView(m.id);
        }
      };
      bar.appendChild(b);
    });
    // v5.49.5: small [x] at the end of the tab bar — the explicit backup for
    // tap-the-map-to-close (the scrim), carried by every open tray
    const x = document.createElement("button");
    x.type = "button"; x.textContent = "×"; x.title = "Close panel";
    x.className = "tx";
    x.onclick = () => closeOverlays();
    bar.appendChild(x);
    PANEL_MODULES.filter(m => m.tray === side).forEach(m => {
      const r = panelRoot(m.id);
      if (r) r.hidden = (trayTab[side] !== m.id);
    });
  });
  // the sheet's render() refreshes these; the tray renderer owns its own
  if (sheetView === "npc") renderNpcCards();
  if (sheetView === "suggest") renderSuggestCard();
}

// -- v5.50: the facade — the rest of the app talks to PanelSys, never to a
// renderer directly. openSheet/setSheetView stay as aliases: the old names
// stuck around in a few call sites and both still work.
const PanelSys = {
  layout: "trays",   // Lloyd's pick; saved per player on this device
  hist: [],          // v5.55: view history — back/forward across trays+sheet
  hix: -1,
  renderer() { return this.layout === "trays" ? TrayRenderer : SheetRenderer; },
  setView(v, opts) {
    if (!PANEL_MODULES.some(m => m.id === v)) return;
    sheetView = v;
    const m = PANEL_MODULES.find(m => m.id === v);
    trayTab[m.tray] = v;
    if (!opts || !opts.noHist) {   // programmatic back/fwd moves don't re-record
      if (this.hist[this.hix] !== v) {
        this.hist = this.hist.slice(0, this.hix + 1);
        this.hist.push(v);
        if (this.hist.length > 30) this.hist.shift();
        this.hix = this.hist.length - 1;
      }
    }
    this.renderer().render();
  },
  back() {   // v5.55: Steph's back button — history first, then back to the map
    if (this.hix > 0) { this.hix--; this.setView(this.hist[this.hix], { noHist: true }); }
    else closeOverlays();
  },
  fwd() {
    if (this.hix < this.hist.length - 1) { this.hix++; this.setView(this.hist[this.hix], { noHist: true }); }
  },
  open(view, height) {
    if (view) this.setView(view);
    this.renderer().openView(sheetView, height);
  },
  render() { this.renderer().render(); },
  fabAvoid() { return this.renderer().fabAvoid(); },
};
// v5.61.0: phone popup overlays — Lloyd's fix for cramped bottom sheet.
// On ≤600px, panel content moves into a modal popup instead of the sheet.
// The DOM node is MOVED (not cloned), so event handlers and state survive.
// On close, it's moved back to its home in #sheet-body.
const PhonePopup = {
  _view: null,
  _home: null,
  _advHome: null,
  isPhone() {
    return window.matchMedia("(max-width: 600px)").matches;
  },
  open(view) {
    if (!this.isPhone()) return false;
    // if a different panel is already open, put it back first
    if (this._view && this._view !== view) this.close();
    const root = panelRoot(view);
    if (!root) return false;
    // remember where it lives so we can put it back
    this._view = view;
    this._home = root.parentElement;
    // v5.61.0: also move the contextual Advanced sub-panel into the popup
    // so the ⚙ toggle works inside the modal on phone
    const adv = $("sheet-advanced");
    if (adv) {
      this._advHome = adv.parentElement;
      // insert after the main panel root in the popup body
    }
    // set title
    const t = (typeof SHEET_TITLES !== "undefined" && SHEET_TITLES[view]) || "Panel";
    $("phone-popup-title").textContent = t;
    // move the panel into the popup body
    const body = $("phone-popup-body");
    body.appendChild(root);
    if (adv && adv.parentElement !== body) body.appendChild(adv);
    root.hidden = false;
    // show the popup
    $("phone-popup").hidden = false;
    // prevent background scroll
    document.body.style.overflow = "hidden";
    // focus the close button for accessibility
    $("phone-popup-x").focus();
    return true;
  },
  close() {
    if (this._view && this._home) {
      const root = panelRoot(this._view);
      if (root && root.parentElement === $("phone-popup-body")) {
        this._home.appendChild(root);
      }
    }
    // put the Advanced sub-panel back too
    const adv = $("sheet-advanced");
    if (adv && this._advHome && adv.parentElement === $("phone-popup-body")) {
      this._advHome.appendChild(adv);
    }
    this._view = null;
    this._home = null;
    this._advHome = null;
    $("phone-popup").hidden = true;
    document.body.style.overflow = "";
  },
  get currentView() { return this._view; },
  _wire() {
    const x = $("phone-popup-x"), s = $("phone-popup-scrim");
    if (x) x.onclick = () => PhonePopup.close();
    if (s) s.onclick = () => PhonePopup.close();
    // Escape key closes
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && !$("phone-popup").hidden) PhonePopup.close();
    });
  },
};
// wire scrim tap and X button (deferred — DOM must exist)
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => PhonePopup._wire());
} else {
  PhonePopup._wire();
}
// v5.61.0: contextual Advanced panel — Lloyd's vision. The sub-panel adapts
// to what you're doing: animation gets timing + actions, the world gets
// zoom/pixels, characters get detailing, colors get variants.
function renderAdvanced() {
  const p = $("sheet-advanced"); if (!p) return;
  p.innerHTML = "";
  // v5.61.0: sections are collapsible <details>, collapsed by default —
  // Lloyd's fix: the top section was eating the whole panel.
  let curSec = null;
  const mkTitle = t => {
    const det = document.createElement("details");
    det.className = "adv-sec";
    const sum = document.createElement("summary");
    sum.className = "adv-title"; sum.textContent = t;
    det.appendChild(sum);
    p.appendChild(det);
    curSec = det;
  };
  const _parent = () => curSec || p;
  const mkRow = (label, ctrl) => {
    const d = document.createElement("div");
    d.className = "adv-row";
    const l = document.createElement("label"); l.textContent = label;
    d.appendChild(l); d.appendChild(ctrl); _parent().appendChild(d);
    return d;
  };
  const mkNote = t => {
    const d = document.createElement("div");
    d.className = "adv-note"; d.textContent = t; _parent().appendChild(d);
  };
  const mkSlider = (min, max, val, fn) => {
    const w = document.createElement("div");
    w.style.cssText = "display:flex;flex:1;align-items:center;gap:8px;";
    const s = document.createElement("input");
    s.type = "range"; s.min = min; s.max = max; s.value = val;
    const v = document.createElement("span"); v.className = "aval";
    s.oninput = () => { fn(+s.value, v); };
    w.appendChild(s); w.appendChild(v);
    fn(+s.value, v);  // init label
    return w;
  };

  // --- Animation context ---
  if (sheetView === "anim") {
    mkTitle("🎞 Animation");
    // frame rate
    const ms = mkSlider(80, 2000, 400, (val, lbl) => {
      lbl.textContent = val + "ms";
    });
    // wire to actual anim if a tile is selected
    const sl = ms.querySelector("input");
    sl.onchange = () => {
      const t = getAnimTarget && getAnimTarget();
      if (t) { t.frame_ms = +sl.value; saveTileFrameMs && saveTileFrameMs(t); }
      toast("frame rate: " + sl.value + "ms");
    };
    mkRow("Frame rate", ms);
    mkNote("Directionals + per-action animations are on the roadmap — the frame rate applies to the selected tile now.");
  }

  // --- Character context ---
  if (layer === "characters") {
    mkTitle("🚶 Character detailing");
    const b = document.createElement("button");
    b.textContent = "🎨 Tint color";
    b.onclick = () => {
      const cur = "#ffffff";
      showWheel(cur, hex => {
        toast("tint: " + hex + " — applied to selected character");
        // v1: whole-sprite tint. Per-part (robe/eyes) needs art metadata.
      });
    };
    mkRow("Sprite tint", b);
    mkNote("Per-part colors (robe, eyes) need the art tagged by part — that's next. For now, tint shifts the whole sprite.");
  }

  // --- Color context ---
  if (layer === "colors") {
    mkTitle("🎨 Color variants");
    const b = document.createElement("button");
    b.textContent = "🌈 Pick a variant";
    b.onclick = () => {
      const cur = (typeof selTile !== "undefined" && colorOf[selTile]) || "#3a7bd5";
      showWheel(cur, hex => {
        toast("variant: " + hex + " — use the eyedropper to paint it");
      });
    };
    mkRow("Water / ground", b);
    mkNote("Pick a different blue for water, a new ground tone — the wheel refines it.");
  }

  // --- World context (always shown) ---
  mkTitle("🌍 World view");
  const z = mkSlider(16, 96, (typeof tilePx !== "undefined" ? tilePx : 48), (val, lbl) => {
    lbl.textContent = val + "px";
  });
  z.querySelector("input").oninput = e => {
    const v = +e.target.value;
    e.target.nextSibling.textContent = v + "px";
    if (typeof tilePx !== "undefined") { tilePx = v; queueRender(); }
  };
  mkRow("Zoom", z);
  const gb = document.createElement("button");
  gb.textContent = "Grid: on/off";
  gb.onclick = () => { const g = $("btn-grid"); if (g) g.click(); };
  mkRow("Grid", gb);

  if (!p.children.length) mkNote("Nothing contextual here — pick a layer or view.");
}
function setSheetView(v) { PanelSys.setView(v); }   // alias — the old name stuck around
function openSheet(view, height) { PanelSys.open(view, height); }   // alias
// v5.61.0: keep the sheet on a view that makes sense for the layer. Called
// after every layer change; if the current view isn't in the layer's set,
// fall back to the layer's first view (usually paint).
function syncSheetViewToLayer() {
  if (typeof layer === "undefined" || typeof sheetView === "undefined") return;
  const allowed = sheetViewsForLayer(layer);
  if (!allowed.includes(sheetView)) {
    sheetView = allowed[0] || "paint";
  }
  if (typeof renderSheet === "function") renderSheet();
}

function setPanelLayout(which, opts) {
  opts = opts || {};
  which = (which === "sheet") ? "sheet" : "trays";
  document.querySelectorAll("#layout-seg button").forEach(b =>
    b.classList.toggle("on", b.dataset.layout === which));
  if (PanelSys.layout === which && !opts.first) return;
  PanelSys.layout = which;
  closeOverlays();            // a half-open tray doesn't survive the switch
  PanelSys.renderer().mount();
  if (!opts.first) {
    saveUiPrefs();
    toast(which === "trays" ? "panels: sides ◀▶" : "panels: bottom ▲");
  }
}

// v5.55: Steph's law — every overlay sheet gets an explicit back button.
// If you opened it, you can see your way back to the map. Injected once at
// boot so all 19 sheets (and any future ones) are covered without touching
// each block; only the sheet's own title header gets one.
function initSheetBackButtons() {
  document.querySelectorAll(".sheet").forEach(sh => {
    const head = sh.querySelector(":scope > .tray-head");
    if (!head || head.querySelector(".sheet-back")) return;
    const b = document.createElement("button");
    b.type = "button"; b.className = "sheet-back ghost";
    b.textContent = "‹ Back"; b.title = "Back to the map";
    b.onclick = () => closeOverlays();
    head.insertBefore(b, head.firstChild);
  });
}

function initPanelSystem() {
  assemblePanelModules();
  initSheetBackButtons();
  // the saved layout (read directly — loadUiPrefs runs later in boot)
  const p = readUiPrefs();
  if (p.panelLayout === "sheet" || p.panelLayout === "trays")
    PanelSys.layout = p.panelLayout;
  initSheetGrab();    // sheet chrome never moves — wire once, not per mount
  initWheel();        // v5.61.0: color wheel popup
  initMinimap();      // v5.61.0: dynamic minimap with static toggle
  initPlayFab();
  initBudgetStrip();
  initReaderPagers();   // v5.58 (C-2): paged navigation on pilot reader sheets
  document.querySelectorAll("#layout-seg button").forEach(b => {
    b.onclick = () => setPanelLayout(b.dataset.layout);
  });
  setPanelLayout(PanelSys.layout, { first: true });
}

// -- the budget strip ---------------------------------------------------------
let undoDepth = 0, redoDepth = 0;
function refreshBudget() {
  const b = $("budget-strip");
  if (!b) return;
  const c = budgetCounts({ tags: semGrid, objects, patrols, fxIds: fxOnMap,
    tiles, undoDepth, redoDepth });
  const npc = c.npcsOver ? '<span class="over">' + c.npcs + "</span>" : "<b>" + c.npcs + "</b>";
  const fx = c.fxOver ? '<span class="over">' + c.fx + "/" + FX_CELL_BUDGET + "</span>"
    : "<b>" + c.fx + "</b>";
  b.innerHTML = "🧱 <b>" + c.painted + "</b> · 🚶 " + npc + " · ✨ " + fx +
    " · ↩ " + c.undoDepth + (c.redoDepth ? " ↪ " + c.redoDepth : "");
  b.title = "budget — tap to undo" +
    (c.fxOver ? " · FX past the soft " + FX_CELL_BUDGET + " budget (old phones may chug)" : "") +
    (c.npcsOver ? " · past the soft " + NPC_SOFT_BUDGET + " patrol budget" : "");
}
function initBudgetStrip() {
  $("budget-strip").onclick = () => doUndo();   // one tap = undo
}

// -- the always-visible Play --------------------------------------------------
function snapCameraSel() {
  viewSnap = snapViewState({ panX, panY, tilePx, manualZoom });
  selSnap = snapSelState({ inspectPos, selectedInstance, selTile, logicalLayer });
}
function restoreCameraSel() {
  if (viewSnap) {
    panX = viewSnap.panX; panY = viewSnap.panY;
    tilePx = viewSnap.tilePx; manualZoom = viewSnap.manualZoom;
  }
  if (selSnap) {
    inspectPos = selSnap.inspectPos ? { x: selSnap.inspectPos.x, y: selSnap.inspectPos.y } : null;
    selectedInstance = selSnap.selectedInstance ? { x: selSnap.selectedInstance.x, y: selSnap.selectedInstance.y } : null;
    selTile = selSnap.selTile; logicalLayer = selSnap.logicalLayer || "ground";
  }
  viewSnap = selSnap = null;
  driveSheetView();
  render();
}
// hold the Play button: a quick before/after of the current animation
function initPlayFab() {
  const fab = $("btn-play-fab");
  let abTimer = null, abShown = false;
  // v5.50.4: the button drags anywhere on screen — it kept sitting under
  // Lloyd's thumb. A drag cancels the hold-to-compare timer and never
  // toggles play; the spot persists per device.
  let drag = null;
  const saveFabPos = () => {
    try {
      const r = fab.getBoundingClientRect();
      localStorage.setItem("crumbs.playFabPos",
        JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) }));
    } catch (e) {}
  };
  try {
    const p = JSON.parse(localStorage.getItem("crumbs.playFabPos") || "null");
    if (p && isFinite(p.left) && isFinite(p.top)) {
      fab.style.left = Math.min(Math.max(0, p.left), window.innerWidth - 60) + "px";
      fab.style.top = Math.min(Math.max(48, p.top), window.innerHeight - 60) + "px";
      fab.style.right = "auto"; fab.style.bottom = "auto";
    }
  } catch (e) {}
  fab.addEventListener("pointerdown", e => {
    e.preventDefault();
    try { fab.setPointerCapture(e.pointerId); } catch (_) {}
    const r = fab.getBoundingClientRect();
    drag = { x0: e.clientX, y0: e.clientY, l0: r.left, t0: r.top, moved: false };
    abTimer = setTimeout(() => {
      if (playMode) return;   // A/B is an edit-mode comparison
      const t = (typeof beginnerTargetTile === "function") ? beginnerTargetTile() : null;
      const before = t ? animABBefore.get(t.id) : undefined;
      if (t && before !== undefined) {
        abShown = true;
        t.anim = JSON.parse(JSON.stringify(before));
        rebuildFxOnMap(); markBaseDirty(); queueRender(); previewTick(true);
        fab.classList.add("ab");
        toast("before — lift your finger to see after");
      }
    }, 550);
  });
  fab.addEventListener("pointermove", e => {
    if (!drag) return;
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.moved && Math.hypot(dx, dy) > 10) {
      drag.moved = true;   // it's a drag, not a hold — kill the A/B timer
      clearTimeout(abTimer); abTimer = null;
    }
    if (drag.moved) {
      e.preventDefault();
      const w = fab.offsetWidth || 64, h = fab.offsetHeight || 64;
      fab.style.left = Math.min(Math.max(0, drag.l0 + dx), window.innerWidth - w) + "px";
      fab.style.top = Math.min(Math.max(48, drag.t0 + dy), window.innerHeight - h - 8) + "px";
      fab.style.right = "auto"; fab.style.bottom = "auto";
    }
  });
  const release = e => {
    clearTimeout(abTimer); abTimer = null;
    const wasDrag = !!(drag && drag.moved);
    drag = null;
    if (wasDrag) {
      saveFabPos();
      // v5.50.8: the drop is the new parked spot — re-dodge from there so a
      // tray it landed on can't keep it (or the tiles under it) trapped
      playFabDodged = false; playFabPark = null; dodgePlayFab();
      return;
    }   // a drag is never a tap
    if (abShown) {
      abShown = false;
      const t = (typeof beginnerTargetTile === "function") ? beginnerTargetTile() : null;
      if (t) {
        const after = animABAfter.get(t.id);
        t.anim = after !== undefined ? JSON.parse(JSON.stringify(after)) : t.anim;
        rebuildFxOnMap(); markBaseDirty(); queueRender(); previewTick(true);
      }
      fab.classList.remove("ab");
      return;   // it was a hold — not a tap
    }
    if (e && e.type === "pointerup") togglePlay();
  };
  fab.addEventListener("pointerup", release);
  fab.addEventListener("pointercancel", () => release(null));
  fab.addEventListener("pointerleave", () => { if (abShown) release(null); });
}

// -- NPC event cards: numbered pins + plain-words stops -----------------------
function drawPatrolRoutes() {
  const s = tilePx;
  patrols.forEach(p => {
    const pts = p.points || [];
    if (pts.length < 2) return;
    const sel = p.id === npcSelectedId;
    // the route line — patrols loop back to their first stop
    ctx.strokeStyle = sel ? "rgba(190,170,255,0.95)" : "rgba(150,140,255,0.35)";
    ctx.lineWidth = Math.max(2, s * 0.08);
    ctx.setLineDash(sel ? [] : [6, 5]);
    ctx.beginPath();
    pts.forEach((pt, i) => {
      const X = (pt[0] + 0.5) * s, Y = (pt[1] + 0.5) * s;
      if (i === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
    });
    ctx.lineTo((pts[0][0] + 0.5) * s, (pts[0][1] + 0.5) * s);
    ctx.stroke();
    ctx.setLineDash([]);
    // the numbered pins — fat-finger targets, tappable
    pts.forEach((pt, i) => {
      const X = (pt[0] + 0.5) * s, Y = (pt[1] + 0.5) * s;
      const r = Math.max(8, s * (sel ? 0.30 : 0.22));
      ctx.beginPath(); ctx.arc(X, Y, r, 0, Math.PI * 2);
      ctx.fillStyle = sel ? "#8a6dd7" : "rgba(110,100,170,0.7)";
      ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = "#fff"; ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.font = "700 " + Math.max(10, Math.round(s * 0.26)) + "px system-ui";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(String(i + 1), X, Y + 1);
    });
  });
}
function patrolPinAt(tx, ty) {
  // tile coords -> the patrol whose pin sits under the finger (or null).
  // Mirrors drawPatrolRoutes: single-stop patrols draw no pins.
  for (const p of patrols) {
    const pts = p.points || [];
    if (pts.length < 2) continue;
    for (let i = 0; i < pts.length; i++) {
      const dx = tx - (pts[i][0] + 0.5), dy = ty - (pts[i][1] + 0.5);
      if (dx * dx + dy * dy < 0.55) return p;
    }
  }
  return null;
}
function selectNpcPatrol(p) {
  npcSelectedId = p ? p.id : null;
  if (npcSelectedId == null) { driveSheetView(); queueRender(); return; }
  if (sheetHeight === "peek") setSheetHeight("half");
  setSheetView("npc");
  queueRender();
}
function renderNpcCards() {
  const v = $("sheet-view-npc");
  if (!v) return;
  v.innerHTML = "";
  const p = patrols.find(p => p.id === npcSelectedId);
  if (!p) {
    v.innerHTML = '<div class="phint">tap a numbered pin on the map to meet your walkers — each stop gets a plain-words card right here.</div>';
    return;
  }
  const card = document.createElement("div");
  card.className = "evcard";
  const head = document.createElement("div");
  head.className = "evhead";
  head.textContent = "🚶 " + npcCardName(p);
  card.appendChild(head);
  const sub = document.createElement("div");
  sub.className = "phint"; sub.style.marginBottom = "4px";
  sub.textContent = npcRouteSummary(p);
  card.appendChild(sub);
  const pz = pauseListFor(p);
  (p.points || []).forEach((pt, i) => {
    const row = document.createElement("div");
    row.className = "evrow";
    const pin = document.createElement("div");
    pin.className = "pin"; pin.textContent = String(i + 1);
    const words = document.createElement("div");
    words.className = "words";
    words.textContent = stopWords(pz[i], i);
    const btns = document.createElement("div");
    btns.className = "evbtns";
    const b1 = document.createElement("button");
    b1.type = "button"; b1.textContent = "⏸"; b1.title = "tap to change how long he waits here";
    b1.onclick = async () => { await inspectAction("stoppause", { pid: p.id, i }); renderNpcCards(); };
    const b2 = document.createElement("button");
    b2.type = "button";
    b2.textContent = (pz[i] && pz[i].mode === "sleep") ? "😴" : "🧍";
    b2.title = "tap to flip between standing and sleeping while he waits";
    b2.onclick = async () => { await inspectAction("stopmode", { pid: p.id, i }); renderNpcCards(); };
    btns.appendChild(b1); btns.appendChild(b2);
    row.appendChild(pin); row.appendChild(words); row.appendChild(btns);
    card.appendChild(row);
  });
  const del = document.createElement("button");
  del.type = "button"; del.className = "ghost danger";
  del.style.cssText = "margin-top:6px;min-height:44px;width:100%";
  del.textContent = "remove this route";
  del.onclick = async () => {
    await inspectAction("delpatrol", { pid: p.id });
    if (npcSelectedId === p.id) npcSelectedId = null;
    driveSheetView(); queueRender();
  };
  card.appendChild(del);
  v.appendChild(card);
}

// -- Melody's ghost suggestions: fetch, render, accept, decline ---------------
// v5.54: the QUEUE — every pending ghost renders, oldest first; the card
// answers the head and the next one surfaces.
async function suggestPoll() {
  if (sugPollBusy || playMode) return;
  sugPollBusy = true;
  try {
    const r = await api("/api/melody/suggestion");
    // Newer servers send `suggestions` (the queue); older ones send one
    // `suggestion` — both feed the same queue.
    let list = (r && r.ok && Array.isArray(r.suggestions)) ? r.suggestions
      : (r && r.ok && r.suggestion ? [r.suggestion] : []);
    // v5.53.5: a dismissed suggestion stays dismissed — the tombstone wins
    // over the server's file, so a decline that raced the poll (or a
    // replica that never saw it) can't resurrect the card.
    list = list.filter(s => s && s.status === "pending" && !sugDead.has(s.id));
    const head = list[0] || null;
    if (head && (!ghostSug || ghostSug.id !== head.id)) {
      clearAnimGhost(true);   // a new sketch replaces the old ghost
      animRevert = null;      // ...and retires any earlier revert card
      ghostSug = head;
      if (head.kind === "animation_preset") applyAnimGhost(head);
      driveSheetView();   // the auto state machine opens the suggest view
      // v5.50: the renderer brings the ghost card forward (sheet: half
      // height; trays: the right tray opens on the suggest tab)
      if (sheetView === "suggest") PanelSys.open("suggest");
    }
    const sig = list.map(s => s.id).join(",");
    if (sig !== sugQueueSig) {
      sugQueueSig = sig;
      sugQueue = list;
      // every fresh build ghost gets its 15s of fame — the 2/day cap lives
      // in the kicker, so a burst of sketches can't spam the gallery.
      for (const s of list) {
        if (sugSeen.has(s.id)) continue;
        sugSeen.add(s.id);
        if (sugSeen.size > 40) sugSeen.delete(sugSeen.values().next().value);
        // v5.53.1: only film a real ghost — an unmaterializable suggestion
        // has nothing to show, and filming it would be a blank clip.
        if (!s.unmaterializable) clipAutoKick("melody-build");   // v5.53: she films her builds
      }
      queueRender();
    }
    if (!head && ghostSug) {
      clearAnimGhost(true);
      ghostSug = null; driveSheetView(); queueRender();
    }
  } catch (e) { /* her sketchpad is quiet */ }
  finally { sugPollBusy = false; }
}
function applyAnimGhost(s) {
  // v5.47.1: the ghost is the motion itself — merge the preset into the
  // target tile WITHOUT pushing. Accept pushes through the normal endpoint;
  // decline (or a vanishing suggestion) restores the before.
  const tgt = s.target || {};
  const t = customById[tgt.tile_id];
  if (!t || !t.frames || !ANIM_PRESETS[s.preset]) return false;
  if (!animABBefore.has(t.id))
    animABBefore.set(t.id, JSON.parse(JSON.stringify(t.anim || null)));
  t.anim = mergeBeginnerPreset(t.anim, s.preset, 70, beginnerMagic);
  mirrorLegacyFx(t);
  animGhost = { tileId: t.id, preset: s.preset, accepted: false };
  rebuildFxOnMap(); queueRender();
  return true;
}
function clearAnimGhost(revert) {
  // revert=true: an unaccepted ghost evaporates back to the before-motion.
  // An accepted ghost stays — its undo is the ↩ revert on the card.
  if (!animGhost) return;
  if (revert && !animGhost.accepted) {
    const t = customById[animGhost.tileId];
    if (t && animABBefore.has(t.id)) {
      t.anim = JSON.parse(JSON.stringify(animABBefore.get(t.id)));
      mirrorLegacyFx(t);
    }
  }
  animGhost = null;
  rebuildFxOnMap(); queueRender();
}
async function revertAnimSuggestion() {
  // v5.47.1: one-tap undo for an accepted animation suggestion.
  const t = animRevert && customById[animRevert.tileId];
  if (t && animABBefore.has(t.id)) {
    t.anim = JSON.parse(JSON.stringify(animABBefore.get(t.id)));
    mirrorLegacyFx(t);
    await pushAnimState(t);
    rebuildFxOnMap(); queueRender(); refreshBudget();
  }
  animRevert = null;
  driveSheetView();
  toast("motion reverted");
}
// v5.48: resolve a room draft's full stroke plan with the HUD's own room
// layout — her spot if she picked one, else the visible center (same as the
// manual room buttons). Unknown kinds fall through to dungeon_room, never crash.
function suggestRoomPlan(s) {
  let cx = Math.floor(W / 2), cy = Math.floor(H / 2);
  if (s.where_xy && s.where_xy.length === 2) {
    cx = s.where_xy[0]; cy = s.where_xy[1];
  } else {
    try {
      const ov = visibleTiles();
      if (ov) { cx = Math.floor((ov.x0 + ov.x1) / 2); cy = Math.floor((ov.y0 + ov.y1) / 2); }
    } catch (e) {}
  }
  const room = (s.room === "boss_arena") ? "boss_arena" : "dungeon_room";
  return roomPresetCells(room, cx, cy, W, H);
}
function suggestRoomCells(s) {
  const cells = [];
  for (const st of suggestRoomPlan(s).strokes || [])
    for (const c of st.cells || []) cells.push(c);
  return cells;
}
function drawSuggestGhost() {
  // v5.54: the whole queue ghosts — every pending sketch in violet.
  for (const g of sugQueue) drawOneSuggestGhost(g);
}
function drawOneSuggestGhost(ghostSug) {
  // v5.53.1: an unmaterializable suggestion has no cells to draw — its
  // card carries the reason and a Dismiss instead.
  if (!ghostSug || ghostSug.status !== "pending" || ghostSug.unmaterializable) return;
  const s = tilePx;
  // v5.48: a room draft ghosts with the HUD's own room layout — the same
  // cells accept() will paint, so the preview never lies.
  if (ghostSug.kind === "room_draft") {
    const cells = suggestRoomCells(ghostSug);
    ctx.fillStyle = "rgba(150,110,255,0.35)";
    ctx.strokeStyle = "rgba(190,170,255,0.85)";
    ctx.setLineDash([4, 3]);
    for (const c of cells) {
      ctx.fillRect(c.x * s, c.y * s, s, s);
      ctx.strokeRect(c.x * s + 1, c.y * s + 1, s - 2, s - 2);
    }
    ctx.setLineDash([]);
    return;
  }
  // v5.48: a patrol draft ghosts its route — dashed violet path, anchor ringed.
  if (ghostSug.kind === "patrol_draft" && ghostSug.points) {
    const pts = ghostSug.points;
    ctx.strokeStyle = "rgba(200,180,255,0.95)";
    ctx.lineWidth = Math.max(3, s * 0.1);
    ctx.setLineDash([8, 5]);
    ctx.beginPath();
    pts.forEach((pt, i) => {
      const X = (pt[0] + 0.5) * s, Y = (pt[1] + 0.5) * s;
      if (i === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    if (ghostSug.anchor_xy) {
      const ax = ghostSug.anchor_xy[0], ay = ghostSug.anchor_xy[1];
      ctx.strokeStyle = "rgba(220,200,255,1)";
      ctx.lineWidth = Math.max(2, s * 0.06);
      ctx.strokeRect(ax * s + 2, ay * s + 2, s - 4, s - 4);
    }
    return;
  }
  if (ghostSug.kind === "wall_ring" && ghostSug.cells) {
    for (const c of ghostSug.cells) {
      const x = c[0], y = c[1];
      ctx.fillStyle = "rgba(150,110,255,0.35)";
      ctx.fillRect(x * s, y * s, s, s);
      ctx.strokeStyle = "rgba(190,170,255,0.85)";
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x * s + 1, y * s + 1, s - 2, s - 2);
      ctx.setLineDash([]);
    }
  } else if (ghostSug.kind === "connect_patrols" && ghostSug.points) {
    const pts = ghostSug.points;
    ctx.strokeStyle = "rgba(200,180,255,0.95)";
    ctx.lineWidth = Math.max(3, s * 0.1);
    ctx.setLineDash([8, 5]);
    ctx.beginPath();
    pts.forEach((pt, i) => {
      const X = (pt[0] + 0.5) * s, Y = (pt[1] + 0.5) * s;
      if (i === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
    });
    ctx.lineTo((pts[0][0] + 0.5) * s, (pts[0][1] + 0.5) * s);
    ctx.stroke();
    ctx.setLineDash([]);
  } else if (ghostSug.kind === "animation_preset" && ghostSug.target) {
    // v5.47.1: the motion plays on the tile itself; ring the stage in violet.
    const gx = ghostSug.target.x, gy = ghostSug.target.y;
    ctx.strokeStyle = "rgba(200,180,255,0.95)";
    ctx.lineWidth = Math.max(2, s * 0.06);
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(gx * s + 2, gy * s + 2, s - 4, s - 4);
    ctx.setLineDash([]);
  }
}
function renderSuggestCard() {
  const v = $("sheet-view-suggest");
  if (!v) return;
  v.innerHTML = "";
  if (!ghostSug) {
    // v5.47.1: an accepted animation suggestion leaves a one-tap revert.
    if (animRevert) {
      const t = customById[animRevert.tileId];
      const card = document.createElement("div");
      card.id = "suggest-card";
      const lbl = document.createElement("div");
      lbl.className = "sg-label";
      lbl.textContent = "🎬 motion kept" + (t ? " on " + (t.name || "tile") : "");
      const sub = document.createElement("div");
      sub.className = "sg-sub";
      sub.textContent = "by Melody · changed your mind? one tap puts the old motion back";
      const btns = document.createElement("div");
      btns.className = "sg-btns";
      const back = document.createElement("button");
      back.type = "button"; back.textContent = "↩ Revert motion";
      back.onclick = revertAnimSuggestion;
      const done = document.createElement("button");
      done.type = "button"; done.className = "ghost"; done.textContent = "Keep it";
      done.onclick = () => { animRevert = null; driveSheetView(); };
      btns.appendChild(back); btns.appendChild(done);
      card.appendChild(lbl); card.appendChild(sub); card.appendChild(btns);
      v.appendChild(card);
      return;
    }
    v.innerHTML = '<div class="phint">no suggestions right now — ask Melody for layout or motion ideas and she\u2019ll sketch them here as a ghost. Nothing paints until you say so.</div>';
    return;
  }
  const card = document.createElement("div");
  card.id = "suggest-card";
  const lbl = document.createElement("div");
  lbl.className = "sg-label"; lbl.textContent = "💡 " + (ghostSug.label || "map idea");
  const sub = document.createElement("div");
  sub.className = "sg-sub";
  sub.textContent = ghostSug.kind === "animation_preset"
    ? "by Melody · the motion is playing on the map right now — accept to keep it, or it evaporates"
    : ghostSug.kind === "room_draft"
    ? "by Melody · a room sketched in violet — accept to paint it in one undoable stroke"
    : ghostSug.kind === "patrol_draft"
    ? "by Melody · a walking route sketched in violet — accept to assign it, one tap undoes"
    : "by Melody · a ghost preview — the map keeps its paint until you accept";
  // v5.53.1: a suggestion the world can't draw (stale map, no floor area
  // yet) still gets a card — the reason plus a Dismiss — instead of a
  // phantom approval the player can never see or clear.
  const unmat = !!ghostSug.unmaterializable;
  if (unmat) {
    sub.textContent = "by Melody · " + (ghostSug.reason || "I couldn't sketch this one — save the map and ask me again.");
  }
  // v5.54: the queue — how many sketches wait behind this one.
  card.appendChild(lbl); card.appendChild(sub);
  if (sugQueue.length > 1) {
    const q = document.createElement("div");
    q.className = "sg-sub";
    const nq = sugQueue.length - 1;
    q.textContent = "+" + nq + " more sketch" + (nq > 1 ? "es" : "") + " waiting — tap through in order";
    card.appendChild(q);
  }
  const btns = document.createElement("div");
  btns.className = "sg-btns";
  if (!unmat) {
    const ok = document.createElement("button");
    ok.type = "button"; ok.id = "suggest-accept"; ok.textContent = "✅ Do it";
    ok.onclick = acceptSuggestion;
    btns.appendChild(ok);
  }
  const no = document.createElement("button");
  no.type = "button"; no.id = "suggest-decline"; no.className = "ghost"; no.textContent = "Not now";
  no.onclick = () => declineSuggestion("declined");
  btns.appendChild(no);
  card.appendChild(btns);
  v.appendChild(card);
}
// ---- v5.61.0: Asset Manager — Lloyd's call ---------------------------------
// Replaces the fragile sprite-sheet import flow with a proper asset browser.
// Thumbnails use <img> tags (robust), never the canvas-stacking pattern.
const assetState = { tiles: [], q: "", tag: "all", sort: "name", loaded: false };
const ASSET_PRESETS = ["wall", "floor", "water", "door", "decor", "character"];
async function loadAssets() {
  try {
    const r = await api("/api/custom-tiles");
    assetState.tiles = (r.tiles || []).filter(t => !t.pack);  // customs only
    assetState.loaded = true;
  } catch (e) {
    assetState.tiles = [];
  }
}
function assetTags() {
  const s = new Set();
  assetState.tiles.forEach(t => { if (t.preset) s.add(t.preset); });
  return ["all", ...Array.from(s).sort()];
}
function filteredAssets() {
  let list = assetState.tiles.slice();
  const q = assetState.q.trim().toLowerCase();
  if (q) list = list.filter(t => (t.name || "").toLowerCase().includes(q) ||
                                 (t.display || "").toLowerCase().includes(q));
  if (assetState.tag !== "all") list = list.filter(t => t.preset === assetState.tag);
  if (assetState.sort === "name") list.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  else if (assetState.sort === "frames") list.sort((a, b) => (b.frames || 1) - (a.frames || 1));
  return list;
}
let assetRenderToken = 0;
async function renderAssets() {
  const v = $("sheet-view-assets");
  if (!v) return;
  const myToken = ++assetRenderToken;
  v.innerHTML = "";
  if (!assetState.loaded) {
    v.textContent = "loading assets…";
    await loadAssets();
    if (myToken !== assetRenderToken) return;  // superseded
    if (!$("sheet-view-assets")) return;
    v.innerHTML = "";  // clear the loading text
  }
  // toolbar: search + tag filter + sort + import
  const tb = document.createElement("div");
  tb.id = "assets-toolbar";
  const search = document.createElement("input");
  search.type = "search"; search.placeholder = "🔍 search assets…";
  search.value = assetState.q; search.setAttribute("aria-label", "search assets");
  search.oninput = () => { assetState.q = search.value; renderAssetGrid(); };
  tb.appendChild(search);
  const tagSel = document.createElement("select");
  tagSel.setAttribute("aria-label", "filter by tag");
  assetTags().forEach(tg => {
    const o = document.createElement("option");
    o.value = tg; o.textContent = tg === "all" ? "all tags" : tg;
    if (tg === assetState.tag) o.selected = true;
    tagSel.appendChild(o);
  });
  tagSel.onchange = () => { assetState.tag = tagSel.value; renderAssetGrid(); };
  tb.appendChild(tagSel);
  const sortSel = document.createElement("select");
  sortSel.setAttribute("aria-label", "sort assets");
  [["name", "name A–Z"], ["frames", "most frames"]].forEach(([val, lbl]) => {
    const o = document.createElement("option");
    o.value = val; o.textContent = lbl;
    if (val === assetState.sort) o.selected = true;
    sortSel.appendChild(o);
  });
  sortSel.onchange = () => { assetState.sort = sortSel.value; renderAssetGrid(); };
  tb.appendChild(sortSel);
  const impBtn = document.createElement("button");
  impBtn.id = "assets-import-btn"; impBtn.type = "button"; impBtn.textContent = "＋ Import";
  impBtn.onclick = () => showAssetImport();
  tb.appendChild(impBtn);
  v.appendChild(tb);
  // drop zone
  const dz = document.createElement("div");
  dz.id = "assets-drop";
  dz.textContent = "drop PNGs here, or tap ＋ Import";
  ["dragenter", "dragover"].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); dz.classList.add("over");
  }));
  ["dragleave", "drop"].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); dz.classList.remove("over");
  }));
  dz.addEventListener("drop", e => {
    const files = Array.from(e.dataTransfer.files || []).filter(f => f.type.startsWith("image/"));
    if (files.length) showAssetImport(files[0]);
  });
  v.appendChild(dz);
  // import preview slot
  const pv = document.createElement("div");
  pv.id = "assets-import-slot";
  v.appendChild(pv);
  // grid
  const grid = document.createElement("div");
  grid.id = "assets-grid";
  v.appendChild(grid);
  renderAssetGrid();
}
function renderAssetGrid() {
  const grid = $("assets-grid");
  if (!grid) return;
  grid.innerHTML = "";
  const list = filteredAssets();
  if (!list.length) {
    grid.innerHTML = '<div style="color:#888;font-size:13px;grid-column:1/-1;text-align:center;padding:20px;">' +
      (assetState.tiles.length ? "no assets match" : "no imported assets yet — tap ＋ Import") + "</div>";
    return;
  }
  list.forEach(t => {
    const card = document.createElement("div");
    card.className = "asset-card";
    // v5.61.0: <img> thumbnails — never canvas stacking.
    const img = document.createElement("img");
    img.src = "/api/thumb/" + t.id;
    img.alt = t.name || "";
    img.loading = "lazy";
    img.onerror = () => { img.style.opacity = "0.3"; };
    card.appendChild(img);
    if ((t.frames || 1) > 1) {
      const fb = document.createElement("div");
      fb.className = "aframes"; fb.textContent = "🎞" + t.frames;
      card.appendChild(fb);
    }
    const nm = document.createElement("div");
    nm.className = "aname"; nm.textContent = t.display || t.name || ("#" + t.id);
    card.appendChild(nm);
    const meta = document.createElement("div");
    meta.className = "ameta";
    meta.textContent = (t.preset || "decor") + (t.scope === "shared" ? " · shared" : "");
    card.appendChild(meta);
    const del = document.createElement("button");
    del.className = "adel"; del.type = "button"; del.textContent = "×";
    del.title = "delete " + (t.name || "");
    del.setAttribute("aria-label", "delete " + (t.name || "asset"));
    del.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm("Delete \"" + (t.display || t.name) + "\"? This can't be undone.")) return;
      const r = await api("/api/custom/delete", { id: t.id });
      if (r.ok) {
        toast("deleted");
        assetState.loaded = false;
        renderAssets();
        if (typeof buildPalette === "function") buildPalette();
      } else {
        toast(r.error || "couldn't delete");
      }
    };
    card.appendChild(del);
    // tap card = select as brush (if paintable)
    card.onclick = () => {
      if (typeof selectTile === "function") {
        selectTile(t.id);
        toast("selected: " + (t.display || t.name));
      }
    };
    grid.appendChild(card);
  });
}
// ---- asset import flow ----
let assetImportFile = null;
function showAssetImport(file) {
  const slot = $("assets-import-slot");
  if (!slot) return;
  slot.innerHTML = "";
  const doFile = (f) => {
    if (!f || !f.type.startsWith("image/")) { toast("need an image file"); return; }
    assetImportFile = f;
    const rd = new FileReader();
    rd.onload = () => buildAssetPreview(rd.result, f.name);
    rd.readAsDataURL(f);
  };
  if (file) { doFile(file); return; }
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = "image/*"; inp.style.display = "none";
  inp.onchange = () => { doFile(inp.files[0]); inp.remove(); };
  document.body.appendChild(inp);
  inp.click();
}
function buildAssetPreview(dataUrl, fname) {
  const slot = $("assets-import-slot");
  if (!slot) return;
  slot.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.id = "assets-preview";
  const img = document.createElement("img");
  img.src = dataUrl; img.alt = "preview";
  wrap.appendChild(img);
  const form = document.createElement("div");
  form.className = "aform";
  const nameIn = document.createElement("input");
  nameIn.placeholder = "name";
  nameIn.maxLength = 24;
  nameIn.value = (fname || "custom").replace(/\.[^.]+$/, "").slice(0, 24);
  nameIn.setAttribute("aria-label", "asset name");
  form.appendChild(nameIn);
  const presetSel = document.createElement("select");
  presetSel.setAttribute("aria-label", "asset preset");
  ASSET_PRESETS.forEach(p => {
    const o = document.createElement("option");
    o.value = p; o.textContent = p;
    presetSel.appendChild(o);
  });
  form.appendChild(presetSel);
  const msIn = document.createElement("input");
  msIn.type = "number"; msIn.min = 80; msIn.max = 2000; msIn.step = 40;
  msIn.value = 400; msIn.title = "frame ms (for animation)";
  msIn.setAttribute("aria-label", "frame milliseconds");
  form.appendChild(msIn);
  const row = document.createElement("div");
  row.className = "arow";
  const go = document.createElement("button");
  go.id = "assets-doimport"; go.type = "button"; go.textContent = "Import";
  go.onclick = async () => {
    const nm = nameIn.value.trim() || "custom";
    // slice the preview into a single frame (or keep as-is for autoslice)
    const r = await api("/api/custom-tiles", {
      name: nm,
      preset: presetSel.value,
      frame_ms: Math.max(80, Math.min(2000, +msIn.value || 400)),
      frames: [dataUrl],
    });
    if (r.ok) {
      toast("imported: " + (r.tile.display || r.tile.name));
      slot.innerHTML = "";
      assetState.loaded = false;
      renderAssets();
      if (typeof buildPalette === "function") buildPalette();
    } else {
      toast(r.error || "import failed");
    }
  };
  const cx = document.createElement("button");
  cx.type = "button"; cx.textContent = "Cancel"; cx.className = "ghost";
  cx.onclick = () => { slot.innerHTML = ""; assetImportFile = null; };
  row.appendChild(go); row.appendChild(cx);
  form.appendChild(row);
  wrap.appendChild(form);
  slot.appendChild(wrap);
  // show dimensions
  const probe = new Image();
  probe.onload = () => {
    const d = document.createElement("div");
    d.style.cssText = "font-size:11px;color:#888;";
    d.textContent = probe.naturalWidth + "×" + probe.naturalHeight + "px";
    form.insertBefore(d, form.firstChild);
  };
  probe.src = dataUrl;
}
async function acceptSuggestion() {
  const g = ghostSug;
  if (!g) return;
  if (g.kind === "wall_ring") {
    // v5.47: one stroke, one undo — the ghost becomes real paint.
    const r = await api("/api/semantic/stroke", {
      strokes: [{ cells: g.cells.map(c => ({ x: c[0], y: c[1] })), terrain: "wall" }],
    });
    if (!r.ok) { toast("couldn't place it: " + (r.error || "unknown")); return; }
    if (r.cells && r.cells.length) applyStrokeEcho(r.cells);
    else { try { await refresh(); } catch (e) {} }
    refreshBudget();
  } else if (g.kind === "connect_patrols") {
    const r = await api("/api/patrols/merge", {
      keep_id: g.keep_id, drop_id: g.drop_id, points: g.points,
    });
    if (!r.ok) { toast("couldn't join them: " + (r.error || "unknown")); return; }
    await loadPatrols(); render(); refreshBudget();
  } else if (g.kind === "animation_preset") {
    // v5.47.1: the ghost is already merged — accept pushes it through the
    // normal save endpoint (the same one a manual card tap uses).
    const t = animGhost && customById[animGhost.tileId];
    if (!t) { toast("the tile is gone — nothing to do"); return; }
    if (!await pushAnimState(t)) return;
    refreshBudget();
  } else if (g.kind === "room_draft") {
    // v5.48: her room draft paints through the same stroke endpoint as the
    // manual room buttons — one stroke, one undo, the ghost becomes real.
    const r = await api("/api/semantic/stroke", { strokes: suggestRoomPlan(g).strokes });
    if (!r.ok) { toast("couldn't place it: " + (r.error || "unknown")); return; }
    if (r.cells && r.cells.length) applyStrokeEcho(r.cells);
    else { try { await refresh(); } catch (e) {} }
    refreshBudget();
  } else if (g.kind === "patrol_draft") {
    // v5.48: her patrol draft assigns through the normal patrol endpoint —
    // the server re-validates anchor, stops, and walkability, one undo step.
    const r = await api("/api/patrols/create", {
      tile_id: g.tile_id, x: g.anchor_xy[0], y: g.anchor_xy[1],
      points: g.points,
    });
    if (!r.ok) { toast("couldn't walk it: " + (r.error || "unknown")); return; }
    await loadPatrols(); render(); refreshBudget();
  } else {
    toast("that kind isn't paintable yet");
    return;
  }
  const cleared = await declineSuggestion("accepted");
  toast(!cleared
    ? "painted — but the approval didn't clear, tap ✅ again to retry"
    : g.kind === "animation_preset"
    ? "done — hold ▶ to compare before/after, ↩ on the card reverts it"
    : "done — changed your mind? one tap on ↩ undoes it");
}
async function declineSuggestion(status) {
  // v5.47.1: an accepted animation ghost stays merged (its undo is the
  // ↩ revert on the card); a declined one evaporates back to the before.
  // v5.53.5: the decline must actually land — the old silent catch let a
  // failed POST resurrect the card on the next poll ("the approval does not
  // go away"). On failure the card stays and the tap can be retried.
  const g = ghostSug;
  let r = null;
  // v5.54: the decline answers one queue entry by id — the next sketch
  // surfaces on the following poll.
  try { r = await api("/api/melody/suggestion/decline", { status: status || "declined", id: g ? g.id : null }); } catch (e) {}
  if (!r || !r.ok) {
    toast("couldn't clear it" + (r && r.error ? ": " + r.error : " — tap again to retry"));
    return false;
  }
  if (g && g.id !== undefined && g.id !== null) {
    sugDead.add(g.id);   // this suggestion never renders again, whatever the server says
    if (sugDead.size > 30) sugDead.delete(sugDead.values().next().value);
  }
  if (status === "accepted" && g && g.kind === "animation_preset" && animGhost) {
    animGhost.accepted = true;
    animRevert = { tileId: animGhost.tileId };
  } else {
    clearAnimGhost(true);
    animRevert = null;
  }
  ghostSug = null; animGhost = null;
  driveSheetView();
  queueRender();
  suggestPoll();   // v5.54: don't wait for the next cycle — surface the next sketch now
  return true;
}

// -- room presets: one-tap starting layouts -----------------------------------
async function placeRoomPreset(kind) {
  // center on the visible map area when zoomed, else the map center
  let cx = Math.floor(W / 2), cy = Math.floor(H / 2);
  try {
    const ov = visibleTiles();
    if (ov) { cx = Math.floor((ov.x0 + ov.x1) / 2); cy = Math.floor((ov.y0 + ov.y1) / 2); }
  } catch (e) {}
  const plan = roomPresetCells(kind, cx, cy, W, H);
  const r = await api("/api/semantic/stroke", { strokes: plan.strokes });
  if (!r.ok) { toast("room didn't place: " + (r.error || "unknown")); return; }
  if (r.cells && r.cells.length) applyStrokeEcho(r.cells);
  else { try { await refresh(); } catch (e) {} }
  refreshBudget();
  toast((kind === "boss_arena" ? "boss arena" : "dungeon room") +
        " placed — it's all editable, and ↩ undoes it in one tap");
}

// ================= TESTER SHELL (v5.61+, Stage 2) =================
// Presentation layer over the classic HUD — not a rewrite. The shell owns
// the boot flow when the server enables it (window.CRUMBS_TESTER_SHELL);
// the classic HUD stays fully working at /classic and behind Creator Tools.
// Spec: Crumbs-World-Tester-Shell-Crumb.txt (15 screens, state model, a11y).
// Stage 2: Account Entry, First-Light Welcome, World Home. Auth is delegated
// to the existing doLogin()/doSignup() — the shell only re-presents them;
// no auth, vault, or save behavior changes.
window.CrumbsShell = {
  // Spec state model. mode: simple | creator | play
  // destination: home | build | world | play | menu | creator
  // welcome: "not completed" | completed
  // drawer: closed | half | full ; save: idle|saving|saved|error|disconnected|recovered
  state: { mode: "simple", destination: "home",
           welcome: "not completed", drawer: "closed", save: "idle" },
  // Device-local PRESENTATION prefs only — never permissions, never secrets.
  // coachDismissed: per-world first-entry coach card dismissal (Stage 4).
  // creatorSeen: the Creator Tools introduction was shown and entered (Stage 8).
  // Stage 9: appearance ("dark"|"light"), drawerSide ("auto"|"bottom"|"side"),
  // safeExtra (extra edge padding). All device-local presentation prefs.
  prefs: { welcomeCompleted: false, reduceMotion: false,
           textSize: "normal", highContrast: false, coachDismissed: {},
           buildRecents: [], creatorSeen: false, appearance: "dark",
           drawerSide: "auto", safeExtra: false },
  // Stage 4 working state (not part of the spec's state model): which world
  // file the canvas currently shows, so the nav can return to it.
  currentFile: null,
};
// ---- Stage 2: device-local presentation prefs (localStorage) ----
// PRESENTATION ONLY — never permissions, never secrets, never credentials.
var SHELL_PREFS_KEY = "crumbs.shell.prefs.v1";
function shellLoadPrefs() {
  try {
    var raw = localStorage.getItem(SHELL_PREFS_KEY);
    if (!raw) return;
    var p = JSON.parse(raw), cur = window.CrumbsShell.prefs;
    if (typeof p.welcomeCompleted === "boolean") cur.welcomeCompleted = p.welcomeCompleted;
    if (typeof p.reduceMotion === "boolean") cur.reduceMotion = p.reduceMotion;
    if (p.textSize === "large" || p.textSize === "normal") cur.textSize = p.textSize;
    if (typeof p.highContrast === "boolean") cur.highContrast = p.highContrast;
    // Stage 4: per-world coach-card dismissal map { "<file>": true }.
    if (p.coachDismissed && typeof p.coachDismissed === "object") {
      for (var k in p.coachDismissed)
        if (p.coachDismissed[k] === true) cur.coachDismissed[k] = true;
    }
    // Stage 5: recently placed item ids (most recent first, capped at 6).
    if (Array.isArray(p.buildRecents))
      cur.buildRecents = p.buildRecents.filter(function (x) { return typeof x === "string" || typeof x === "number"; }).slice(0, 6);
    // Stage 8: the Creator Tools introduction was shown and entered — later
    // entries skip the gateway (resettable from the Menu).
    // Stage 9: appearance / drawer position / extra edge padding.
    if (p.appearance === "light" || p.appearance === "dark") cur.appearance = p.appearance;
    if (p.drawerSide === "bottom" || p.drawerSide === "side" || p.drawerSide === "auto") cur.drawerSide = p.drawerSide;
    if (typeof p.safeExtra === "boolean") cur.safeExtra = p.safeExtra;
  } catch (e) {}
}
function shellSavePrefs() {
  try { localStorage.setItem(SHELL_PREFS_KEY, JSON.stringify(window.CrumbsShell.prefs)); }
  catch (e) {}
}
function shellApplyPrefs() {
  var p = window.CrumbsShell.prefs, de = document.documentElement;
  de.classList.toggle("sh-reduce-motion", !!p.reduceMotion);
  de.classList.toggle("sh-text-large", p.textSize === "large");
  de.classList.toggle("sh-high-contrast", !!p.highContrast);
  // Stage 9: appearance + drawer position + extra edge padding.
  de.classList.toggle("sh-light", p.appearance === "light");
  de.classList.toggle("sh-drawer-bottom", p.drawerSide === "bottom");
  de.classList.toggle("sh-drawer-side", p.drawerSide === "side");
  de.classList.toggle("sh-safe-extra", !!p.safeExtra);
  window.CrumbsShell.state.welcome = p.welcomeCompleted ? "completed" : "not completed";
}

// ---- Stage 2: screen plumbing ----
function shellRootEl() {
  var root = document.getElementById("shell-root");
  if (!root) {
    root = document.createElement("div");
    root.id = "shell-root";
    document.body.appendChild(root);
  }
  return root;
}
function shellShow(html, label) {
  var root = shellRootEl();
  root.style.display = "";
  root.setAttribute("role", "main");
  root.setAttribute("aria-label", label || "Crumbs World");
  root.innerHTML = html;
  return root;
}
function shellLoadingScreen(text) {
  shellShow(
    '<div class="sh-screen sh-loading"><div class="sh-wrap">' +
    '<div class="sh-mark" aria-hidden="true">\u25FC</div>' +
    '<p role="status">' + text + "</p></div></div>",
    "Loading");
}
function shellErrorScreen(title, body, retryLabel, onRetry) {
  var root = shellShow(
    '<div class="sh-screen sh-error"><div class="sh-wrap">' +
    '<div class="sh-mark" aria-hidden="true">\u25FC</div>' +
    "<h2></h2><p></p>" +
    '<button class="sh-btn-primary" id="sh-err-retry"></button>' +
    "</div></div>",
    "Something went wrong");
  root.querySelector("h2").textContent = title;
  root.querySelector("p").textContent = body;
  var b = root.querySelector("#sh-err-retry");
  b.textContent = retryLabel || "Try again";
  b.onclick = onRetry;
  b.focus();
}

// ---- Stage 2, Screen 01: Account Entry ----
// Restyled presentation only. Signup/login still run through the existing
// doSignup()/doLogin(): values are copied into the classic fields first and
// window._loginResolve is pointed at the shell, so the existing
// loginComplete() resolves the shell's wait instead of reloading the page.
var _shellAuthTab = "signup";
function shellField(id, label, type, placeholder, attrs) {
  var a = "";
  if (attrs) for (var k in attrs) a += " " + k + '="' + attrs[k] + '"';
  return '<div class="sh-field"><label for="' + id + '">' + label + "</label>" +
    '<input id="' + id + '" type="' + type + '" placeholder="' + placeholder + '"' + a +
    ' aria-describedby="' + id + '-err">' +
    '<div class="sh-err" id="' + id + '-err" hidden>' +
    '<span class="sh-err-icon" aria-hidden="true">\u26A0</span><span></span></div></div>';
}
function shellShowAccount() {
  window.CrumbsShell.state.destination = "home";
  _shellAuthTab = "signup";
  shellShow(
  '<div class="sh-screen"><div class="sh-scroll"><div class="sh-wrap">' +
    '<div class="sh-brand"><div class="sh-scene" aria-hidden="true"></div>' +
      '<img class="sh-logo" src="/splash-logo-cw.jpg" alt="Crumbs World shield">' +
      "<h1>Crumbs World</h1>" +
      '<p class="sh-tag">Build it. Explore it. Bring it to life.</p>' +
    "</div>" +
    '<div class="sh-card sh-enter" role="form" aria-label="Your account">' +
      '<div class="sh-err-summary" id="sh-auth-summary" role="alert" hidden></div>' +
      '<div class="sh-tabs" role="tablist" aria-label="Account">' +
        '<button id="sh-tab-signup" role="tab" aria-selected="true" aria-controls="sh-pane-signup">Create Account</button>' +
        '<button id="sh-tab-login" role="tab" aria-selected="false" aria-controls="sh-pane-login">Sign In</button>' +
      "</div>" +
      '<div id="sh-pane-signup" role="tabpanel" aria-labelledby="sh-tab-signup">' +
        shellField("sh-su-user", "Username", "text", "pick-a-name",
          { autocomplete: "username", autocapitalize: "none", autocorrect: "off" }) +
        shellField("sh-su-email", "Email", "email", "you@example.com",
          { autocomplete: "email", autocapitalize: "none", autocorrect: "off" }) +
        shellField("sh-su-pass", "Password", "password", "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022",
          { autocomplete: "new-password" }) +
        shellField("sh-su-phone", "Phone (optional)", "tel", "(optional)",
          { autocomplete: "tel", autocapitalize: "none", autocorrect: "off" }) +
        '<p class="sh-hint">Use a unique test password \u2014 not an important personal password.</p>' +
        '<button class="sh-btn-primary" id="sh-su-go">Enter Crumbs World</button>' +
      "</div>" +
      '<div id="sh-pane-login" role="tabpanel" aria-labelledby="sh-tab-login" hidden>' +
        shellField("sh-login-user", "Username", "text", "your username",
          { autocomplete: "username", autocapitalize: "none", autocorrect: "off" }) +
        shellField("sh-login-pass", "Password", "password", "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022",
          { autocomplete: "current-password" }) +
        '<button class="sh-btn-primary" id="sh-login-go">Sign In</button>' +
        '<div><button class="sh-linkbtn" id="sh-forgot-user">Forgot username?</button> ' +
          '<button class="sh-linkbtn" id="sh-forgot-password">Forgot password?</button></div>' +
      "</div>" +
    "</div>" +
    '<div class="sh-foot"><p>Your worlds stay private to your account. ' +
      "New here? Creating an account takes a few seconds \u2014 pick any username you like.</p></div>" +
  "</div></div></div>",
  "Crumbs World \u2014 your account");
  $("sh-tab-signup").onclick = function () { shellAuthTab("signup"); };
  $("sh-tab-login").onclick = function () { shellAuthTab("login"); };
  $("sh-su-go").onclick = function () { shellSubmitAuth("signup"); };
  $("sh-login-go").onclick = function () { shellSubmitAuth("login"); };
  $("sh-forgot-user").onclick = function () { openLoginRecovery("username"); };
  $("sh-forgot-password").onclick = function () { openLoginRecovery("password"); };
  var enterSubmits = function (kind) {
    return function (e) { if (e.key === "Enter") { e.preventDefault(); shellSubmitAuth(kind); } };
  };
  ["sh-su-user", "sh-su-email", "sh-su-pass", "sh-su-phone"].forEach(function (id) {
    $(id).addEventListener("keydown", enterSubmits("signup"));
  });
  ["sh-login-user", "sh-login-pass"].forEach(function (id) {
    $(id).addEventListener("keydown", enterSubmits("login"));
  });
  setTimeout(function () { var f = $("sh-su-user"); if (f) f.focus(); }, 60);
}
function shellAuthTab(which) {
  _shellAuthTab = which;
  var su = which === "signup";
  $("sh-tab-signup").setAttribute("aria-selected", su ? "true" : "false");
  $("sh-tab-login").setAttribute("aria-selected", su ? "false" : "true");
  $("sh-pane-signup").hidden = !su;
  $("sh-pane-login").hidden = su;
  shellClearAuthErrors();
}
function shellClearAuthErrors() {
  var sum = $("sh-auth-summary");
  if (sum) { sum.hidden = true; sum.textContent = ""; }
  ["sh-su-user", "sh-su-email", "sh-su-pass", "sh-su-phone",
   "sh-login-user", "sh-login-pass"].forEach(function (id) {
    var e = document.getElementById(id + "-err"), f = document.getElementById(id);
    if (e) { e.hidden = true; e.querySelector("span:last-child").textContent = ""; }
    if (f) f.setAttribute("aria-invalid", "false");
  });
}
function shellFieldError(inputId, msg) {
  var f = document.getElementById(inputId), e = document.getElementById(inputId + "-err");
  if (f) f.setAttribute("aria-invalid", "true");
  if (e) { e.hidden = false; e.querySelector("span:last-child").textContent = msg; }
}
function shellSummaryError(msg) {
  var sum = $("sh-auth-summary");
  if (sum) { sum.hidden = false; sum.textContent = msg; }
}
function shellMapAuthError(kind, msg) {
  var m = String(msg).toLowerCase();
  var idPre = kind === "signup" ? "sh-su" : "sh-login";
  var field = null;
  if (/user ?name/.test(m)) field = idPre + "-user";
  else if (/email/.test(m)) field = idPre + "-email";
  else if (/password/.test(m)) field = idPre + "-pass";
  else if (/phone/.test(m)) field = idPre + "-phone";
  if (field && document.getElementById(field)) {
    shellFieldError(field, msg);
    shellSummaryError(msg);
  } else {
    shellSummaryError(msg);
  }
}
async function shellSubmitAuth(kind) {
  shellClearAuthErrors();
  var btn = document.getElementById(kind === "signup" ? "sh-su-go" : "sh-login-go");
  var label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "One moment\u2026";
  var isNew = kind === "signup";
  if (isNew) {
    $("su-user").value = $("sh-su-user").value;
    $("su-email").value = $("sh-su-email").value;
    $("su-pass").value = $("sh-su-pass").value;
    $("su-phone").value = $("sh-su-phone").value;
  } else {
    $("login-user").value = $("sh-login-user").value;
    $("login-pass").value = $("sh-login-pass").value;
  }
  var authed = false;
  window._loginResolve = function () { authed = true; };
  try {
    if (isNew) await doSignup(); else await doLogin();
  } finally {
    window._loginResolve = null;
  }
  if (authed && ME) { shellAuthComplete(isNew); return; }
  // A 2FA step opened inside the classic overlay: hand off to the existing,
  // tested 2FA panes rather than re-implementing them in the shell.
  if (!$("pane-2fa").hidden || !$("pane-signup-2fa").hidden) {
    shellShowClassicLogin(!$("pane-signup-2fa").hidden);
    return;
  }
  btn.disabled = false;
  btn.textContent = label;
  var msg = (isNew ? $("su-err").textContent : $("login-err").textContent) ||
            "Something went wrong. Please try again.";
  shellMapAuthError(kind, msg);
}
// 2FA fallback: the classic overlay (with its tested panes) covers the
// shell until the existing loginComplete() routes back into the shell flow.
function shellShowClassicLogin(isNew) {
  var root = document.getElementById("shell-root");
  if (root) root.style.display = "none";
  window._loginResolve = function () {
    window._loginResolve = null;
    $("login-overlay").classList.remove("show");
    shellAuthComplete(isNew);
  };
  $("login-overlay").classList.add("show");
}
function shellAuthComplete(isNew) {
  // ME was set by the existing loginComplete(); the shell only routes.
  if (isNew || !window.CrumbsShell.prefs.welcomeCompleted) shellShowWelcome();
  else shellShowHome();
}

// ---- Stage 2, Screen 02: First-Light Welcome ----
function shellShowWelcome() {
  window.CrumbsShell.state.destination = "home";
  shellShow(
  '<div class="sh-screen sh-welcome"><div class="sh-scene" aria-hidden="true"></div>' +
    '<div class="sh-welcome-inner sh-enter">' +
      '<img class="sh-logo" src="/splash-logo-cw.jpg" alt="Crumbs World shield">' +
      "<h1>Crumbs World</h1>" +
      '<p class="sh-promise">Build it. Explore it. Bring it to life.</p>' +
      '<button class="sh-btn-primary sh-welcome-enter" id="sh-welcome-enter">Enter Crumbs World</button>' +
      '<button class="sh-linkbtn" id="sh-a11y-open">Accessibility and Display Options</button>' +
    "</div>" +
    '<div class="sh-foot sh-foot-quiet"><p>v%%CRUMBS_VERSION%% \u00B7 tester build</p></div>' +
  "</div>",
  "Welcome to Crumbs World");
  $("sh-welcome-enter").onclick = function () {
    window.CrumbsShell.prefs.welcomeCompleted = true;
    shellSavePrefs();
    shellApplyPrefs();
    shellShowHome();
  };
  $("sh-a11y-open").onclick = function () { shellOpenA11y($("sh-a11y-open")); };
}
var _a11yReturnFocus = null;
// Stage 9: the tester-visible Settings screen — consolidates EVERY shell
// accessibility and display choice in one place (spec: text size, contrast,
// reduced motion, safe area, dark/light preference, plus drawer position).
// Used pre-entry (the "Accessibility and Display Options" link) and from the
// Menu. Every control applies immediately and persists on this device.
function shellOpenSettings(returnTo) {
  _a11yReturnFocus = returnTo || null;
  var root = shellRootEl(), p = window.CrumbsShell.prefs;
  // Close any existing settings dialog first (single instance).
  shellCloseSettings(true);
  var wrap = document.createElement("div");
  wrap.id = "sh-a11y-wrap";
  wrap.innerHTML =
  '<div class="sh-scrim" id="sh-a11y-scrim"><div class="sh-dialog sh-settings" role="dialog" ' +
    'aria-modal="true" aria-labelledby="sh-a11y-h">' +
    "<h2 id=\"sh-a11y-h\">Settings</h2>" +
    '<p class="sh-sub">Display and accessibility. Everything here is saved on this device and applies right away.</p>' +
    '<div class="sh-seg-label" id="sh-ts-label">Text size</div>' +
    '<div class="sh-seg" role="group" aria-labelledby="sh-ts-label">' +
      '<button type="button" id="sh-opt-text-normal" aria-pressed="' + (p.textSize !== "large") + '">Normal</button>' +
      '<button type="button" id="sh-opt-text-large" aria-pressed="' + (p.textSize === "large") + '">Large</button>' +
    "</div>" +
    '<label class="sh-check"><input type="checkbox" id="sh-opt-motion"' +
      (p.reduceMotion ? " checked" : "") + "> Reduce motion</label>" +
    '<label class="sh-check"><input type="checkbox" id="sh-opt-contrast"' +
      (p.highContrast ? " checked" : "") + "> High contrast</label>" +
    '<div class="sh-seg-label" id="sh-ap-label">Appearance</div>' +
    '<div class="sh-seg" role="group" aria-labelledby="sh-ap-label">' +
      '<button type="button" id="sh-opt-ap-dark" aria-pressed="' + (p.appearance !== "light") + '">Dark</button>' +
      '<button type="button" id="sh-opt-ap-light" aria-pressed="' + (p.appearance === "light") + '">Light</button>' +
    "</div>" +
    '<div class="sh-seg-label" id="sh-ds-label">Drawer position</div>' +
    '<div class="sh-seg" role="group" aria-labelledby="sh-ds-label">' +
      '<button type="button" id="sh-opt-ds-auto" aria-pressed="' + (p.drawerSide !== "bottom" && p.drawerSide !== "side") + '">Automatic</button>' +
      '<button type="button" id="sh-opt-ds-bottom" aria-pressed="' + (p.drawerSide === "bottom") + '">Bottom</button>' +
      '<button type="button" id="sh-opt-ds-side" aria-pressed="' + (p.drawerSide === "side") + '">Side</button>' +
    "</div>" +
    '<p class="sh-hint">Drawers open at the bottom on phones and at the side on wide screens. ' +
      "Automatic follows the screen; Bottom or Side pins it.</p>" +
    '<label class="sh-check"><input type="checkbox" id="sh-opt-safe"' +
      (p.safeExtra ? " checked" : "") + "> Extra edge padding</label>" +
    '<p class="sh-hint">Adds breathing room inside the screen edges, on top of the device safe areas.</p>' +
    '<p class="sh-hint">Chosen options always show more than color \u2014 ' +
      "look for the \u2713 and the thicker border.</p>" +
    '<button class="sh-btn-primary" id="sh-a11y-done">Done</button>' +
  "</div></div>";
  root.appendChild(wrap);
  var apply = function () { shellSavePrefs(); shellApplyPrefs(); };
  var seg = function (ids, vals, cur, set) {
    for (var i = 0; i < ids.length; i++) (function (i) {
      $(ids[i]).onclick = function () {
        set(vals[i]);
        for (var j = 0; j < ids.length; j++)
          $(ids[j]).setAttribute("aria-pressed", String(vals[j] === vals[i]));
        apply();
      };
    })(i);
  };
  seg(["sh-opt-text-normal", "sh-opt-text-large"], ["normal", "large"], p.textSize,
    function (v) { window.CrumbsShell.prefs.textSize = v; });
  seg(["sh-opt-ap-dark", "sh-opt-ap-light"], ["dark", "light"], p.appearance,
    function (v) { window.CrumbsShell.prefs.appearance = v; });
  seg(["sh-opt-ds-auto", "sh-opt-ds-bottom", "sh-opt-ds-side"], ["auto", "bottom", "side"], p.drawerSide,
    function (v) { window.CrumbsShell.prefs.drawerSide = v; });
  $("sh-opt-motion").onchange = function () {
    window.CrumbsShell.prefs.reduceMotion = $("sh-opt-motion").checked; apply();
  };
  $("sh-opt-contrast").onchange = function () {
    window.CrumbsShell.prefs.highContrast = $("sh-opt-contrast").checked; apply();
  };
  $("sh-opt-safe").onchange = function () {
    window.CrumbsShell.prefs.safeExtra = $("sh-opt-safe").checked; apply();
  };
  $("sh-a11y-scrim").onclick = function (e) {
    if (e.target.id === "sh-a11y-scrim") shellCloseSettings();
  };
  $("sh-a11y-done").onclick = function () { shellCloseSettings(); };
  document.addEventListener("keydown", shellA11yKeys);
  $("sh-a11y-done").focus();
}
// Pre-entry name kept for the welcome-screen link; same Settings screen.
function shellOpenA11y(returnTo) { shellOpenSettings(returnTo); }
function shellA11yKeys(e) { if (e.key === "Escape") shellCloseSettings(); }
function shellCloseSettings(silent) {
  var wrap = document.getElementById("sh-a11y-wrap");
  if (wrap) wrap.remove();
  document.removeEventListener("keydown", shellA11yKeys);
  if (silent) return;
  if (_a11yReturnFocus && _a11yReturnFocus.focus) {
    try { _a11yReturnFocus.focus(); } catch (e) {}
  }
  _a11yReturnFocus = null;
}
function shellCloseA11y() { shellCloseSettings(); }

// ---- Stage 2, Screen 03: World Home ----
function shellRelTime(ts) {
  if (!ts) return "Not opened yet";
  var s = Math.floor(Date.now() / 1000) - ts;
  if (s < 60) return "Opened just now";
  if (s < 3600) {
    var m = Math.floor(s / 60);
    return "Opened " + m + " minute" + (m === 1 ? "" : "s") + " ago";
  }
  if (s < 86400) {
    var h = Math.floor(s / 3600);
    return "Opened " + h + " hour" + (h === 1 ? "" : "s") + " ago";
  }
  if (s < 86400 * 7) {
    var d = Math.floor(s / 86400);
    return "Opened " + d + " day" + (d === 1 ? "" : "s") + " ago";
  }
  return "Opened " + new Date(ts * 1000).toLocaleDateString([], {
    month: "short", day: "numeric", year: "numeric" });
}
function shellWorldStatus(mp) {
  // Honest signal from data the server already provides: a map it could
  // parse (dims present) is Ready to Play; otherwise Needs Attention.
  // Icon + text — never color alone.
  if (mp.width && mp.height)
    return '<span class="sh-status"><span class="sh-dot" aria-hidden="true"></span>' +
      '<span aria-hidden="true">\u2713</span> Ready to Play</span>';
  return '<span class="sh-status sh-warn"><span class="sh-dot" aria-hidden="true"></span>' +
    '<span aria-hidden="true">\u26A0</span> Needs Attention</span>';
}
function shellPreviewImg(file) {
  return '<img class="sh-preview" alt="" src="/api/map/thumb?file=' +
    encodeURIComponent(file) + '" ' +
    'onerror="this.hidden=true;this.nextElementSibling.hidden=false">' +
    '<div class="sh-preview-fallback" hidden>' +
    '<div class="sh-mark" aria-hidden="true">\u25FC</div><span>Crumbs World</span></div>';
}
function shellActionCard(id, icon, title, sub) {
  return '<button class="sh-action-card" id="' + id + '">' +
    '<span class="sh-ic" aria-hidden="true">' + icon + "</span>" +
    '<span><b>' + title + "</b><small>" + sub + "</small></span>" +
    '<span class="sh-go" aria-hidden="true">\u2192</span></button>';
}
// Stage 2 routing: the full canvas/create/play flows land in Stages 4-7.
// Stage 10, Screen 04: Create a World is the shell's own 3-step flow
// (Name -> Choose a Beginning -> Enter) over the real /api/maps/create.
function shellGoClassic() { location.href = "/classic"; }
async function shellShowHome() {
  window.CrumbsShell.state.destination = "home";
  shellLoadingScreen("Opening your worlds\u2026");
  var maps = [];
  try {
    var m = await shellApi("/api/maps");
    maps = (m && m.maps) || [];
  } catch (e) {
    if (e && e.auth) {
      $("login-overlay").classList.remove("show");  // keep the shell's own entry
      shellShowAccount();
      return;
    }
    shellErrorScreen("Couldn't load your worlds",
      "Your worlds are safe \u2014 we just couldn't reach them right now.",
      "Try again", shellShowHome);
    return;
  }
  maps.sort(function (a, b) { return (b.modified || 0) - (a.modified || 0); });
  var root = shellShow(
  '<div class="sh-screen"><div class="sh-scroll"><div class="sh-wrap">' +
    '<div class="sh-topbar"><p class="sh-title">Crumbs World</p>' +
      '<button class="sh-menu-btn" id="sh-menu-open" aria-label="Menu" aria-haspopup="dialog">\u2630</button></div>' +
    '<div id="sh-home-body"></div>' +
  "</div></div></div>",
  "Crumbs World \u2014 home");
  $("sh-menu-open").onclick = function () { shellOpenMenu($("sh-menu-open")); };
  var body = $("sh-home-body"), html = "";
  if (maps.length) {
    var top = maps[0];
    html +=
    '<div class="sh-card sh-hero sh-hero-continue sh-enter">' +
      shellPreviewImg(top.file) +
      '<div class="sh-hero-body">' +
        '<span class="sh-continue-badge"><span aria-hidden="true">\u2713</span> Continue</span>' +
        "<h2></h2>" +
        '<p class="sh-sub">' + shellRelTime(top.modified) + "</p>" +
        '<div class="sh-world-meta">' + shellWorldStatus(top) + "</div>" +
        '<div class="sh-hero-actions">' +
          '<button class="sh-btn-primary" id="sh-continue">Continue</button>' +
          '<button class="sh-btn-secondary" id="sh-play">Play</button>' +
        "</div>" +
      "</div>" +
    "</div>";
  } else {
    // Empty-account state: the page must not look empty.
    html +=
    '<div class="sh-card sh-hero sh-enter">' +
      '<div class="sh-hero-body">' +
        '<p class="sh-eyebrow">Welcome in</p>' +
        "<h2>Create Your First World</h2>" +
        '<p class="sh-sub">Start small. You can change everything later.</p>' +
        '<button class="sh-btn-primary" id="sh-create-first">Create a World</button>' +
      "</div>" +
    "</div>";
  }
  // No "Try a Starter World" card in Stage 2: the starter beginnings are not
  // wired to a shell create flow yet (Stage 4), and the spec forbids
  // advertising unavailable features.
  html +=
  '<div class="sh-grid">' +
    shellActionCard("sh-create", "+", "Create a World", "Start something new") +
    shellActionCard("sh-myworlds", "\u25A6", "My Worlds", "Browse everything you've made") +
  "</div>";
  body.innerHTML = html;
  if (maps.length) {
    body.querySelector(".sh-hero h2").textContent = "Continue " + friendlyName(top.file);
    // Stage 4: Continue opens the shell's Canvas Home (framed map).
    // Stage 7: Play opens the shell's Play Entry / Play Mode flow.
    $("sh-continue").onclick = function () { shellShowCanvas(top.file); };
    $("sh-play").onclick = function () { shellEnterPlay(top.file); };
  } else {
    // Stage 10: Create a World opens the shell's Screen 04 flow.
    $("sh-create-first").onclick = function () { shellShowCreate("home"); };
  }
  // Stage 10: the action card opens the shell's Screen 04 flow.
  $("sh-create").onclick = function () { shellShowCreate("home"); };
  $("sh-myworlds").onclick = shellShowWorlds;
}
// ---- Stage 3, Screen 05: My Worlds ----
// The visual world library. Real server APIs only:
//   GET  /api/maps            list
//   POST /api/maps/rename     {from, to}
//   POST /api/maps/duplicate  {from}      (server names it "<name> copy")
//   POST /api/maps/delete     {file}      (moves to _trash/ — never permanent)
// Deliberately NOT in the overflow menu:
//   World Check — /api/validate only checks the currently OPEN map; the server
//     has no per-world check, so a per-card item would be fake.
//   Restore — stays behind the recovery condition / Creator Tools per the spec;
//     no recovery testing has been assigned.
// Open/Play route through the shell's canvas and Play flows (Stages 4-7);
// Create opens the shell's Screen 04 flow (Stage 10). Cards never carry raw filenames — data-idx only,
// display names via friendlyName().
var _worldsAll = [];
var _worldsList = [];
var _worldsSearch = "";
var _pendingToast = null;
function shellWorldCardHTML(idx) {
  var mp = _worldsList[idx];
  return '<article class="sh-world-card" data-idx="' + idx + '">' +
    shellPreviewImg(mp.file) +
    '<div class="sh-world-body">' +
      "<h3></h3>" +
      '<p class="sh-sub">' + shellRelTime(mp.modified) + "</p>" +
      '<div class="sh-world-meta">' + shellWorldStatus(mp) + "</div>" +
      '<div class="sh-card-actions">' +
        '<button class="sh-btn-primary" data-act="open">Open</button>' +
        '<button class="sh-btn-secondary" data-act="play">Play</button>' +
        '<div class="sh-overflow-wrap">' +
          '<button class="sh-icon-btn" data-act="more" aria-haspopup="menu" ' +
            'aria-label="More actions">\u22EF</button>' +
        "</div>" +
      "</div>" +
    "</div>" +
  "</article>";
}
function shellRenderWorldCards() {
  var grid = $("sh-worlds-grid");
  if (!grid) return;
  var q = _worldsSearch.trim().toLowerCase();
  _worldsList = _worldsAll.filter(function (mp) {
    return !q || friendlyName(mp.file).toLowerCase().indexOf(q) !== -1;
  });
  var html = '<button class="sh-world-new" id="sh-world-new">' +
    '<span class="sh-ic" aria-hidden="true">+</span>' +
    "<b>Create New World</b><small>Start something new</small></button>";
  for (var i = 0; i < _worldsList.length; i++) html += shellWorldCardHTML(i);
  if (q && !_worldsList.length)
    html += '<p class="sh-hint">No worlds match your search.</p>';
  grid.innerHTML = html;
  // Stage 10: "Create New World" opens the shell's Screen 04 flow
  // (Name -> Choose a Beginning -> Enter) over /api/maps/create.
  $("sh-world-new").onclick = function () { shellShowCreate("worlds"); };
  var cards = grid.querySelectorAll(".sh-world-card");
  for (var c = 0; c < cards.length; c++) (function (card, idx) {
    var mp = _worldsList[idx], nm = friendlyName(mp.file);
    card.querySelector("h3").textContent = nm;
    var more = card.querySelector('[data-act="more"]');
    more.setAttribute("aria-label", "More actions for " + nm);
    card.querySelector('[data-act="open"]').onclick = function () { shellShowCanvas(mp.file); };
    card.querySelector('[data-act="play"]').onclick = function () { shellEnterPlay(mp.file); };
    more.onclick = function () {
      if (document.getElementById("sh-overflow-menu") && _ovReturnFocus === more)
        shellCloseOverflow();
      else shellOpenOverflow(more, mp);
    };
  })(cards[c], c);
}
async function shellShowWorlds() {
  // Stage 4: destination follows the spec's state model ("world"). The
  // persistent Build/World/Play nav lives on this screen too.
  window.CrumbsShell.state.destination = "world";
  shellLoadingScreen("Opening your worlds\u2026");
  try {
    var m = await shellApi("/api/maps");
    _worldsAll = ((m && m.maps) || []).slice();
  } catch (e) {
    if (e && e.auth) {
      $("login-overlay").classList.remove("show");  // keep the shell's own entry
      shellShowAccount();
      return;
    }
    shellErrorScreen("Couldn't load your worlds",
      "Your worlds are safe \u2014 we just couldn't reach them right now.",
      "Try again", shellShowWorlds);
    return;
  }
  _worldsAll.sort(function (a, b) { return (b.modified || 0) - (a.modified || 0); });
  var root = shellShow(
  '<div class="sh-screen"><div class="sh-scroll"><div class="sh-wrap">' +
    '<div class="sh-topbar">' +
      '<button class="sh-back-btn" id="sh-worlds-back" aria-label="Back to World Home">' +
        "\u2190 Back</button>" +
      '<p class="sh-title">My Worlds</p>' +
      '<button class="sh-menu-btn" id="sh-worlds-menu" aria-label="Menu" aria-haspopup="dialog">' +
        "\u2630</button>" +
    "</div>" +
    '<div id="sh-worlds-search-slot"></div>' +
    '<div class="sh-worlds-grid" id="sh-worlds-grid"></div>' +
  "</div></div>" + shellBottomNav("world") + "</div>",
  "My Worlds");
  $("sh-worlds-back").onclick = shellShowHome;
  $("sh-worlds-menu").onclick = function () { shellOpenMenu($("sh-worlds-menu")); };
  shellWireNav(root);
  // Search appears only when the library is big enough to need it.
  if (_worldsAll.length >= 8) {
    $("sh-worlds-search-slot").innerHTML =
      '<div class="sh-search"><label for="sh-worlds-q">Search worlds</label>' +
      '<input id="sh-worlds-q" type="search" placeholder="Search by name" ' +
        'autocomplete="off" autocapitalize="none" autocorrect="off"></div>';
    var q = $("sh-worlds-q");
    q.value = _worldsSearch;
    q.addEventListener("input", function () {
      _worldsSearch = q.value;
      shellRenderWorldCards();  // the input lives outside the grid: no focus loss
    });
  }
  shellRenderWorldCards();
  if (_pendingToast) { var t = _pendingToast; _pendingToast = null; shellToast(t); }
}
// ---- Stage 3: overflow menu (Rename / Duplicate / Delete) ----
var _ovReturnFocus = null, _ovCleanup = null;
function shellOpenOverflow(btn, mp) {
  shellCloseOverflow();
  _ovReturnFocus = btn;
  var wrap = btn.parentNode, nm = friendlyName(mp.file);
  var menu = document.createElement("div");
  menu.className = "sh-overflow-menu";
  menu.id = "sh-overflow-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Actions for " + nm);
  menu.innerHTML =
    '<button class="sh-overflow-item" role="menuitem" data-op="rename">' +
      '<span aria-hidden="true">\u270E</span> Rename</button>' +
    '<button class="sh-overflow-item" role="menuitem" data-op="duplicate">' +
      '<span aria-hidden="true">\u29C9</span> Duplicate</button>' +
    '<button class="sh-overflow-item danger" role="menuitem" data-op="delete">' +
      '<span aria-hidden="true">\uD83D\uDDD1</span> Delete</button>';
  wrap.appendChild(menu);
  var items = Array.prototype.slice.call(menu.querySelectorAll(".sh-overflow-item"));
  items.forEach(function (it) {
    it.onclick = function () {
      var op = it.getAttribute("data-op"), backTo = _ovReturnFocus;
      shellCloseOverflow();
      if (op === "rename") shellRenameDialog(mp, backTo);
      else if (op === "duplicate") shellDuplicateWorld(mp);
      else if (op === "delete") shellDeleteDialog(mp, backTo);
    };
  });
  var onOutside = function (e) { if (!wrap.contains(e.target)) shellCloseOverflow(); };
  var onKey = function (e) { if (e.key === "Escape") { e.preventDefault(); shellCloseOverflow(); } };
  document.addEventListener("pointerdown", onOutside);
  document.addEventListener("keydown", onKey);
  _ovCleanup = function () {
    document.removeEventListener("pointerdown", onOutside);
    document.removeEventListener("keydown", onKey);
  };
  items[0].focus();
}
function shellCloseOverflow() {
  var menu = document.getElementById("sh-overflow-menu");
  if (menu) menu.remove();
  if (_ovCleanup) { _ovCleanup(); _ovCleanup = null; }
  if (_ovReturnFocus && _ovReturnFocus.focus) {
    try { _ovReturnFocus.focus(); } catch (e) {}
  }
  _ovReturnFocus = null;
}
// ---- Stage 3: world dialogs (rename / delete confirm) ----
var _wdlgReturnFocus = null;
function shellOpenWorldDialog(returnTo, title, body) {
  shellCloseWorldDialog();
  _wdlgReturnFocus = returnTo || null;
  var wrap = document.createElement("div");
  wrap.id = "sh-world-dlg";
  wrap.innerHTML =
  '<div class="sh-scrim" id="sh-wdlg-scrim"><div class="sh-dialog" role="dialog" ' +
    'aria-modal="true" aria-labelledby="sh-wdlg-h">' + title + body +
  "</div></div>";
  shellRootEl().appendChild(wrap);
  return wrap;
}
function shellWorldDialogKeys(e) { if (e.key === "Escape") shellCloseWorldDialog(); }
function shellCloseWorldDialog() {
  var wrap = document.getElementById("sh-world-dlg");
  if (wrap) wrap.remove();
  document.removeEventListener("keydown", shellWorldDialogKeys);
  if (_wdlgReturnFocus && _wdlgReturnFocus.focus) {
    try { _wdlgReturnFocus.focus(); } catch (e) {}
  }
  _wdlgReturnFocus = null;
}
function shellRenameDialog(mp, returnTo) {
  var wrap = shellOpenWorldDialog(returnTo,
    "<h2 id=\"sh-wdlg-h\">Rename world</h2>",
    '<p class="sh-sub">Choose a new name for \u201C<span id="sh-wdlg-cur"></span>\u201D.</p>' +
    shellField("sh-wdlg-name", "World name", "text", "World name", { maxlength: "80" }) +
    '<button class="sh-btn-primary" id="sh-wdlg-save">Save name</button>' +
    '<button class="sh-btn-secondary" id="sh-wdlg-cancel">Cancel</button>');
  wrap.querySelector("#sh-wdlg-cur").textContent = friendlyName(mp.file);
  var input = $("sh-wdlg-name");
  input.value = friendlyName(mp.file);
  input.addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); $("sh-wdlg-save").click(); }
  });
  $("sh-wdlg-scrim").onclick = function (e) {
    if (e.target.id === "sh-wdlg-scrim") shellCloseWorldDialog();
  };
  $("sh-wdlg-cancel").onclick = shellCloseWorldDialog;
  document.addEventListener("keydown", shellWorldDialogKeys);
  $("sh-wdlg-save").onclick = async function () {
    var v = input.value.trim();
    if (!v) { shellFieldError("sh-wdlg-name", "Give your world a name."); input.focus(); return; }
    var btn = $("sh-wdlg-save");
    btn.disabled = true; btn.textContent = "Saving\u2026";
    try {
      var r = await api("/api/maps/rename", { from: mp.file, to: v });
      if (r && r.ok) {
        shellCloseWorldDialog();
        _pendingToast = "Renamed to \u201C" + friendlyName(r.file || (v + ".json")) + "\u201D.";
        shellShowWorlds();
        return;
      }
      var msg = String((r && r.error) || "Couldn't rename this world.");
      shellFieldError("sh-wdlg-name",
        /name taken/i.test(msg) ? "That name is already used. Pick another." : msg);
      input.focus();
    } catch (e) {
      shellFieldError("sh-wdlg-name", "Couldn't reach the server. Your world is unchanged.");
      input.focus();
    }
    btn.disabled = false; btn.textContent = "Save name";
  };
  input.focus();
  input.select();
}
async function shellDuplicateWorld(mp) {
  shellToast("Duplicating \u201C" + friendlyName(mp.file) + "\u201D\u2026");
  try {
    var r = await api("/api/maps/duplicate", { from: mp.file });
    if (r && r.ok) {
      _pendingToast = "Created \u201C" + friendlyName(r.file) + "\u201D.";
      shellShowWorlds();
    } else {
      shellToast("Couldn't duplicate: " + String((r && r.error) || "unknown error") + ".");
    }
  } catch (e) {
    shellToast("Couldn't reach the server. Nothing was copied.");
  }
}
function shellDeleteDialog(mp, returnTo) {
  var wrap = shellOpenWorldDialog(returnTo,
    "<h2 id=\"sh-wdlg-h\">Delete this world?</h2>",
    '<p class="sh-danger-note">\u201C<span id="sh-wdlg-cur"></span>\u201D will be moved ' +
      "to the trash. It won't be permanently erased.</p>" +
    '<button class="sh-btn-danger" id="sh-wdlg-del">Delete this world</button>' +
    '<button class="sh-btn-secondary" id="sh-wdlg-cancel">Keep my world</button>');
  wrap.querySelector("#sh-wdlg-cur").textContent = friendlyName(mp.file);
  $("sh-wdlg-scrim").onclick = function (e) {
    if (e.target.id === "sh-wdlg-scrim") shellCloseWorldDialog();
  };
  $("sh-wdlg-cancel").onclick = shellCloseWorldDialog;
  document.addEventListener("keydown", shellWorldDialogKeys);
  $("sh-wdlg-del").onclick = async function () {
    var btn = $("sh-wdlg-del");
    btn.disabled = true; btn.textContent = "Deleting\u2026";
    try {
      var r = await api("/api/maps/delete", { file: mp.file });
      if (r && r.ok) {
        shellCloseWorldDialog();
        _pendingToast = "\u201C" + friendlyName(mp.file) + "\u201D moved to the trash.";
        shellShowWorlds();
        return;
      }
      var msg = String((r && r.error) || "Couldn't delete this world.");
      shellCloseWorldDialog();
      shellToast(/default/i.test(msg)
        ? "The starting world can't be deleted."
        : "Couldn't delete: " + msg + ".");
    } catch (e) {
      shellCloseWorldDialog();
      shellToast("Couldn't reach the server. Your world is safe.");
    }
  };
  $("sh-wdlg-cancel").focus();
}
// ---- Stage 3: toast ----
var _toastTimer = null;
// ---- Stage 10: offline fast-path ----
// When the browser KNOWS the connection is dead, fail fast instead of
// running api()'s full retry/backoff loop (which exists for iOS freezes,
// not for known-dead connections). Callers keep their existing try/catch,
// so the only change is speed: honest error states appear at once.
function shellIsOffline() {
  try { return navigator.onLine === false; } catch (e) { return false; }
}
async function shellApi(path, body) {
  if (shellIsOffline()) throw new Error("offline");
  return api(path, body);
}
// ---- Stage 10, Screen 04: Create a World ----
// The spec's 3-step flow: Name -> Choose a Beginning -> Enter.
// The create API clones only bundled starter maps or creates a blank canvas.
// Creation errors stay
// on the screen with Retry and Back — never a blank loading state.
var _createReturnTo = "home"; // "home" | "worlds"
var _createName = "";
var _createBeginning = "blank";
var _createEsc = null;
var _createSugg = ["My First World", "Pixel Hollow", "The Quiet Dungeon", "Ember Isles", "Mossy Depths"];
var _createSuggIdx = 0;
function shellCreateEscName(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
  });
}
function shellCreateKeys(e) {
  if (e.key === "Escape" && _createEsc) { e.preventDefault(); _createEsc(); }
}
function shellCreateUnwire() {
  document.removeEventListener("keydown", shellCreateKeys);
  _createEsc = null;
}
function shellCreateBack() {  // leave the flow entirely
  if (_createReturnTo === "worlds") shellShowWorlds(); else shellShowHome();
}
function shellCreateSteps(cur) {
  var steps = ["Name", "Choose a Beginning", "Enter"], html = "";
  for (var i = 0; i < steps.length; i++)
    html += '<li' + (i === cur ? ' aria-current="step"' : '') + '><span aria-hidden="true">' +
      (i + 1) + ".</span> " + steps[i] + "</li>";
  return '<ol class="sh-steps" aria-label="Create a world, step ' + (cur + 1) + " of 3\">" + html + "</ol>";
}
function shellCreateTopbar() {
  return '<div class="sh-topbar">' +
    '<button class="sh-back-btn" id="sh-cr-back">\u2190 Back</button>' +
    '<p class="sh-title">Create a World</p>' +
    '<button class="sh-menu-btn" id="sh-cr-menu" aria-label="Menu" aria-haspopup="dialog">\u2630</button></div>';
}
function shellShowCreateStep1() {
  // Step 1 re-render that keeps the typed name (used by Step 2's Back).
  shellCreateUnwire();
  var root = shellShow(
    '<div class="sh-screen"><div class="sh-scroll"><div class="sh-wrap">' +
    shellCreateTopbar() +
    '<div class="sh-card sh-enter" role="form" aria-label="Name your world">' +
    shellCreateSteps(0) +
    '<h2 class="sh-h2">Name your world</h2>' +
    shellField("sh-cr-name", "World Name", "text", "World name", { maxlength: "80" }) +
    '<button class="sh-suggest" id="sh-cr-suggest" type="button">' +
      '<span aria-hidden="true">\uD83C\uDFB2</span> Suggest another name</button>' +
    '<button class="sh-btn-primary" id="sh-cr-next">Next</button>' +
    "</div></div></div></div>", "Create a World");
  var input = $("sh-cr-name");
  input.value = _createName;
  _createEsc = function () { shellCreateUnwire(); shellCreateBack(); };
  $("sh-cr-menu").onclick = function () { shellOpenMenu($("sh-cr-menu")); };
  $("sh-cr-suggest").onclick = function () {
    _createSuggIdx++;
    input.value = _createSugg[_createSuggIdx % _createSugg.length];
    input.focus();
  };
  $("sh-cr-back").onclick = function () { shellCreateUnwire(); shellCreateBack(); };
  var go = function () {
    var v = input.value.trim();
    if (!v) { shellFieldError("sh-cr-name", "Give your world a name."); input.focus(); return; }
    _createName = v;
    shellShowCreateStep2();
  };
  $("sh-cr-next").onclick = go;
  input.addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); go(); }
  });
  document.addEventListener("keydown", shellCreateKeys);
  input.focus(); input.select();
}
function shellShowCreate(returnTo) {
  _createReturnTo = (returnTo === "worlds") ? "worlds" : "home";
  window.CrumbsShell.state.destination = "create";
  _createName = _createSugg[_createSuggIdx % _createSugg.length];
  _createBeginning = "blank";
  shellShowCreateStep1();
}
function shellShowCreateStep2() {
  shellCreateUnwire();
  var root = shellShow(
    '<div class="sh-screen"><div class="sh-scroll"><div class="sh-wrap">' +
    shellCreateTopbar() +
    '<div class="sh-card sh-enter">' + shellCreateSteps(1) +
    '<h2 class="sh-h2">Choose a beginning</h2>' +
    '<p class="sh-sub">Pick how your world starts. You can change everything later.</p>' +
    '<div role="group" aria-label="Choose a world beginning">' +
    shellCreateBeginningCard("blank", "\u25FB", "Blank Canvas", "A fresh 25\u00D715 map. Everything is yours to build.") +
    shellCreateBeginningCard("village", "\uD83C\uDFD8\uFE0F", "Quiet Village", "A peaceful little world, ready to explore.") +
    shellCreateBeginningCard("dungeon", "\uD83D\uDD25", "Ember Dungeon", "A shadowy maze of rooms and secrets.") +
    shellCreateBeginningCard("maze", "\uD83E\uDDED", "Stone Maze", "A winding stone labyrinth to get lost in.") +
    '</div>' +
    '<div class="sh-err" id="sh-cr-err" role="alert" hidden>' +
      '<span class="sh-err-icon" aria-hidden="true">\u26A0</span><span></span></div>' +
    '<button class="sh-btn-primary" id="sh-cr-make">Create World</button>' +
    '<button class="sh-btn-secondary" id="sh-cr-back2">Back</button>' +
    "</div></div></div></div>", "Choose a beginning");
  _createEsc = shellShowCreateStep1;
  $("sh-cr-menu").onclick = function () { shellOpenMenu($("sh-cr-menu")); };
  $("sh-cr-back").onclick = shellShowCreateStep1;
  $("sh-cr-back2").onclick = shellShowCreateStep1;
  Array.prototype.forEach.call(document.querySelectorAll("#shell-root .sh-begin-card"), function (card) {
    card.onclick = function () {
      _createBeginning = card.getAttribute("data-beginning") || "blank";
      Array.prototype.forEach.call(document.querySelectorAll("#shell-root .sh-begin-card"), function (item) {
        var isSelected = item === card;
        item.setAttribute("aria-pressed", isSelected ? "true" : "false");
        var title = item.querySelector("b"), detail = item.querySelector("small");
        item.setAttribute("aria-label", (title ? title.textContent : "Beginning") +
          (isSelected ? ", selected. " : ". ") + (detail ? detail.textContent : ""));
        var check = item.querySelector(".sh-pc-check");
        if (check) check.textContent = isSelected ? "\u2713" : "";
      });
    };
  });
  $("sh-cr-make").onclick = shellCreateDo;
  document.addEventListener("keydown", shellCreateKeys);
  $("sh-cr-make").focus();
}
function shellCreateBeginningCard(id, icon, title, description) {
  var selected = id === _createBeginning;
  return '<button type="button" class="sh-begin-card" data-beginning="' + id + '" aria-pressed="' + selected + '"' +
    ' aria-label="' + shellCreateEscName(title + (selected ? ", selected. " : ". ") + description) + '">' +
    '<span class="sh-bc-ico" aria-hidden="true">' + icon + '</span>' +
    '<span><b>' + title + '</b><small>' + description + '</small></span>' +
    '<span class="sh-pc-check" aria-hidden="true">' + (selected ? "\u2713" : "") + '</span></button>';
}
async function shellCreateDo() {
  var btn = $("sh-cr-make"), err = $("sh-cr-err");
  if (!btn || btn.disabled) return;
  err.hidden = true;
  btn.disabled = true;
  btn.textContent = "Creating\u2026";
  var fail = function (msg) {
    err.hidden = false;
    err.querySelector("span:last-child").textContent = msg;
    btn.disabled = false;
    btn.textContent = "Retry";
    btn.focus();
  };
  try {
    var r = await shellApi("/api/maps/create", { name: _createName, width: 25, height: 15, beginning: _createBeginning });
    if (r && r.ok && r.file) { shellShowCreateStep3(r.file); return; }
    var msg = String((r && r.error) || "Couldn't create your world.");
    fail(/name taken|already (exists|used)/i.test(msg)
      ? "That name is already used. Pick another."
      : msg + " Your world wasn't created \u2014 nothing was lost.");
  } catch (e) {
    fail("Couldn't reach the server. Your world wasn't created \u2014 try again.");
  }
}
function shellShowCreateStep3(file) {
  shellCreateUnwire(); // terminal step: Escape has no target here
  var root = shellShow(
    '<div class="sh-screen"><div class="sh-scroll"><div class="sh-wrap">' +
    shellCreateTopbar() +
    '<div class="sh-card sh-enter">' + shellCreateSteps(2) +
    '<h2 class="sh-h2">Your world is ready.</h2>' +
    shellPreviewImg(file) +
    '<p class="sh-world-line">' + shellCreateEscName(_createName) + "</p>" +
    '<button class="sh-btn-primary" id="sh-cr-build">Start Building</button>' +
    '<button class="sh-btn-secondary" id="sh-cr-play">Play First</button>' +
    "</div></div></div></div>", "Your world is ready");
  $("sh-cr-menu").onclick = function () { shellOpenMenu($("sh-cr-menu")); };
  $("sh-cr-back").onclick = function () { shellShowCanvas(file); };
  $("sh-cr-build").onclick = function () { shellShowCanvas(file); };
  $("sh-cr-play").onclick = function () { shellEnterPlay(file); };
  $("sh-cr-build").focus();
}
function shellToast(msg) {
  var old = document.getElementById("sh-toast");
  if (old) old.remove();
  var t = document.createElement("div");
  t.id = "sh-toast";
  t.className = "sh-toast";
  t.setAttribute("role", "status");
  t.textContent = msg;
  shellRootEl().appendChild(t);
  if (_toastTimer) clearTimeout(_toastTimer);
  _toastTimer = setTimeout(function () {
    var el = document.getElementById("sh-toast");
    if (el) el.remove();
    _toastTimer = null;
  }, 3600);
}
var _menuReturnFocus = null;
function shellOpenMenu(returnTo) {
  _menuReturnFocus = returnTo || null;
  var root = shellRootEl();
  var who = (ME && ME.username) ? ME.username : "This device";
  var sub = (ME && ME.username) ? "Tester account" : "Local session";
  var wrap = document.createElement("div");
  wrap.id = "sh-menu-wrap";
  // Stage 8: the "Show introduction again" row appears only after the
  // Creator Tools gateway has been seen once — it resets the choice.
  var gwResetRow = "";
  if (window.CrumbsShell.prefs.creatorSeen)
    gwResetRow = '<button class="sh-menu-item" id="sh-mi-gwreset"><span class="sh-mi" aria-hidden="true">\u21BA</span> Show Creator Tools introduction again</button>';
  wrap.innerHTML =
  '<div class="sh-scrim" id="sh-menu-scrim"><div class="sh-menu-sheet" role="dialog" ' +
    'aria-modal="true" aria-label="Menu">' +
    '<div class="sh-grab" aria-hidden="true"></div>' +
    '<p class="sh-menu-user"></p><p class="sh-menu-sub">' + sub + "</p>" +
    '<button class="sh-menu-item" id="sh-mi-population"><span class="sh-mi" aria-hidden="true">&#9787;</span> Population</button>' +
    '<button class="sh-menu-item" id="sh-mi-assets"><span class="sh-mi" aria-hidden="true">&#9635;</span> Assets and imports</button>' +
    '<button class="sh-menu-item" id="sh-mi-creator"><span class="sh-mi" aria-hidden="true">\uD83D\uDEE0\uFE0F</span> Creator Tools</button>' +
    '<button class="sh-menu-item" id="sh-mi-settings"><span class="sh-mi" aria-hidden="true">\u2699</span> Settings</button>' +
    '<button class="sh-menu-item" id="sh-mi-help"><span class="sh-mi" aria-hidden="true">\u2139</span> Help</button>' +
    '<button class="sh-menu-item" id="sh-mi-report"><span class="sh-mi" aria-hidden="true">\u26A0</span> Report a Problem</button>' +
    '<button class="sh-menu-item" id="sh-mi-about"><span class="sh-mi" aria-hidden="true">?</span> About this build</button>' +
    '<button class="sh-menu-item" id="sh-mi-signout"><span class="sh-mi" aria-hidden="true">\u2192</span> Sign out</button>' +
    gwResetRow +
    '<button class="sh-menu-item" id="sh-mi-close"><span class="sh-mi" aria-hidden="true">\u2715</span> Close</button>' +
  "</div></div>";
  root.appendChild(wrap);
  root.querySelector(".sh-menu-user").textContent = who;
  $("sh-mi-population").onclick = function () { shellCloseMenu(); shellNavGo("population"); };
  $("sh-mi-assets").onclick = function () { shellCloseMenu(); shellNavGo("assets"); };
  // Stage 8: Creator Tools opens through its gateway, not a raw /classic hop.
  $("sh-mi-creator").onclick = function () { shellEnterCreator(); };
  // Stage 9: Settings opens standalone (menu closes first) so Escape exits
  // exactly one layer.
  $("sh-mi-settings").onclick = function () { shellCloseMenu(); shellOpenSettings(null); };
  $("sh-mi-help").onclick = shellMenuHelp;
  $("sh-mi-report").onclick = shellMenuReport;
  var gwreset = $("sh-mi-gwreset");
  if (gwreset) gwreset.onclick = function () {
    window.CrumbsShell.prefs.creatorSeen = false;
    shellSavePrefs();
    shellEnterCreator();  // pref cleared → the gateway shows again
  };
  $("sh-mi-about").onclick = shellMenuAbout;
  $("sh-mi-signout").onclick = shellSignOut;
  $("sh-mi-close").onclick = shellCloseMenu;
  $("sh-menu-scrim").onclick = function (e) {
    if (e.target.id === "sh-menu-scrim") shellCloseMenu();
  };
  document.addEventListener("keydown", shellMenuKeys);
  $("sh-mi-close").focus();
}
function shellMenuKeys(e) { if (e.key === "Escape") shellCloseMenu(); }
function shellCloseMenu() {
  var wrap = document.getElementById("sh-menu-wrap");
  if (wrap) wrap.remove();
  document.removeEventListener("keydown", shellMenuKeys);
  if (_menuReturnFocus && _menuReturnFocus.focus) _menuReturnFocus.focus();
  _menuReturnFocus = null;
}
// Device-visible diagnostics: app info and display state only — no key,
// token, password, path, or secret. Shared by About and Report a Problem.
function shellDiagText() {
  var p = window.CrumbsShell.prefs, st = window.CrumbsShell.state;
  return "Crumbs World v%%CRUMBS_VERSION%% (tester build)\n" +
    "Shell: mode=" + st.mode + " destination=" + st.destination + "\n" +
    "Display: appearance=" + p.appearance + " text=" + p.textSize +
    " motion=" + (p.reduceMotion ? "reduced" : "full") +
    " contrast=" + (p.highContrast ? "high" : "standard") +
    " drawer=" + p.drawerSide + " edgepad=" + (p.safeExtra ? "extra" : "normal") + "\n" +
    "Screen: " + window.innerWidth + "x" + window.innerHeight +
    " @" + (window.devicePixelRatio || 1) + "x";
}
function shellCopyDiag(noteId) {
  var txt = shellDiagText();
  var note = noteId ? document.getElementById(noteId) : null;
  var done = function (ok) {
    if (note) {
      note.hidden = false;
      note.textContent = ok ? "Diagnostics copied." : "Couldn't copy \u2014 you can read the details in About this build.";
    }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt).then(function () { done(true); }, function () { done(false); });
  } else { done(false); }
}
function shellMenuSheetBack() {
  var rt = _menuReturnFocus;
  shellCloseMenu();
  shellOpenMenu(rt);
}
// Stage 10: the spec's task-based Help — short lines that name the shell's
// real destinations, never workshop internals.
function shellMenuHelp() {
  var sheet = document.querySelector("#sh-menu-wrap .sh-menu-sheet");
  if (!sheet) return;
  sheet.innerHTML =
    '<div class="sh-grab" aria-hidden="true"></div>' +
    '<p class="sh-menu-user">Help</p>' +
    '<div class="sh-menu-help">' +
    "<p><b>Build something.</b><br>Open Build, then pick Paint or Place. Population opens people and NPCs; Assets opens art, imports, and animation.</p>" +
    "<p><b>Open another world.</b><br>Open World, then My Worlds.</p>" +
    "<p><b>Play your world.</b><br>Choose Play in primary navigation. Exit Play brings you back to building.</p>" +
    "<p><b>Check your world.</b><br>Open World, then World Check, for plain-language results.</p>" +
    "<p><b>Find an action.</b><br>Use Search at the top of the canvas or press Ctrl+K / Command+K.</p>" +
    "<p><b>System tools.</b><br>System opens settings, recovery, export, and Creator Tools.</p>" +
    "</div>" +
    '<button class="sh-menu-item" id="sh-mi-back"><span class="sh-mi" aria-hidden="true">\u2190</span> Back</button>';
  $("sh-mi-back").onclick = shellMenuSheetBack;
  $("sh-mi-back").focus();
}
// Stage 10: the spec's Report a Problem — diagnostics the tester can copy
// and send to whoever invited them, with no invented ticket system.
function shellMenuReport() {
  var sheet = document.querySelector("#sh-menu-wrap .sh-menu-sheet");
  if (!sheet) return;
  sheet.innerHTML =
    '<div class="sh-grab" aria-hidden="true"></div>' +
    '<p class="sh-menu-user">Report a Problem</p>' +
    '<p class="sh-menu-sub">Tell the person who invited you to test what happened ' +
      "and what you were doing, and include these details:</p>" +
    '<button class="sh-menu-item" id="sh-mi-diag"><span class="sh-mi" aria-hidden="true">\u2398</span> Copy diagnostics</button>' +
    '<p class="sh-menu-sub" id="sh-diag-note" hidden></p>' +
    '<button class="sh-menu-item" id="sh-mi-back"><span class="sh-mi" aria-hidden="true">\u2190</span> Back</button>';
  $("sh-mi-diag").onclick = function () { shellCopyDiag("sh-diag-note"); };
  $("sh-mi-back").onclick = shellMenuSheetBack;
  $("sh-mi-diag").focus();
}
function shellMenuAbout() {
  var sheet = document.querySelector("#sh-menu-wrap .sh-menu-sheet");
  if (!sheet) return;
  sheet.innerHTML =
    '<div class="sh-grab" aria-hidden="true"></div>' +
    '<p class="sh-menu-user">About this build</p>' +
    '<p class="sh-menu-sub">Crumbs World v%%CRUMBS_VERSION%% \u00B7 tester build</p>' +
    '<p class="sh-menu-sub">Your worlds and account live on the server. ' +
      "This device only keeps display choices like text size.</p>" +
    '<button class="sh-menu-item" id="sh-mi-diag"><span class="sh-mi" aria-hidden="true">\u2398</span> Copy diagnostics</button>' +
    '<p class="sh-menu-sub" id="sh-diag-note" hidden></p>' +
    '<button class="sh-menu-item" id="sh-mi-back"><span class="sh-mi" aria-hidden="true">\u2190</span> Back</button>';
  $("sh-mi-diag").onclick = function () { shellCopyDiag("sh-diag-note"); };
  $("sh-mi-back").onclick = shellMenuSheetBack;
  $("sh-mi-diag").focus();
}
async function shellSignOut() {
  // POST (with a body) — the server only implements /api/auth/logout under
  // POST; a bodyless GET answers "not found" and the session survives.
  try { await api("/api/auth/logout", {}); } catch (e) {}
  location.reload();  // boot re-runs: logged out -> Account Entry
}

// ---- Stage 4, Screen 06: Canvas Home + persistent Build/World/Play nav ----
// The canvas reuses the existing map renderer: the shell frames /classic in
// shellframe trim mode (data-shellframe CSS in the main <style>). No map
// engine code is duplicated or rewritten here. Pan/zoom/edit internals are
// the real classic ones; the shell only provides the frame.
function shellCurrentUser() {
  return (typeof ME !== "undefined" && ME && ME.username) ? ME.username : "local";
}
function shellRememberCanvasFile(file) {
  // The classic boot restores this key (restoreLastMap), so the framed
  // /classic opens the same world the tester picked in the shell.
  try { localStorage.setItem("crumbs.lastMap." + shellCurrentUser(), file); }
  catch (e) {}
}
function shellNavBtn(dest, icon, label, active, desktopOnly) {
  return '<button type="button" class="sh-navbtn' + (desktopOnly ? ' sh-desktop-only' : '') + '" data-nav="' + dest + '"' +
    (active ? ' aria-current="page"' : "") + ">" +
    '<span class="sh-nav-ic" aria-hidden="true">' + icon + "</span>" +
    "<span>" + label + "</span></button>";
}
function shellBottomNav(active) {
  return '<nav class="sh-bottomnav" aria-label="Primary">' +
    shellNavBtn("build", "&#9874;", "Build", active === "build") +
    shellNavBtn("world", "&#9689;", "World", active === "world") +
    shellNavBtn("population", "&#9787;", "Population", active === "population", true) +
    shellNavBtn("assets", "&#9635;", "Assets", active === "assets", true) +
    shellNavBtn("play", "&#9654;", "Play", active === "play") +
    shellNavBtn("system", "&#9881;", "System", active === "system", true) +
    "</nav>";
}
function shellWireNav(root) {
  var btns = root.querySelectorAll("[data-nav]");
  for (var i = 0; i < btns.length; i++) (function (b) {
    b.onclick = function () { shellNavGo(b.getAttribute("data-nav")); };
  })(btns[i]);
}
// STAGE-6: world -> the World Drawer over the canvas (no navigation).
// STAGE-7: play -> the Play Entry card (when preparation is needed) or the
// Play transition straight into the framed classic play mode.
// Build opens the Build Drawer over the canvas; World opens the World
// Drawer. Tapping either while its drawer is open closes it (toggle).
function shellNavGo(dest) {
  var st = window.CrumbsShell.state;
  shellNavMark(dest);
  if (dest === "build") {
    if ($("sh-build-drawer")) {
      if (_buildView !== "home") { shellBuildShow("home"); return; }
      shellCloseBuildDrawer(); return;
    }
    shellCloseWorldDrawer();
    var f = window.CrumbsShell.currentFile;
    if (!f) { shellShowHome(); return; }
    if (!$("sh-canvas-frame")) shellShowCanvas(f);
    shellOpenBuildDrawer("home");
    return;
  }
  if (dest === "world") {
    if ($("sh-world-drawer")) { shellCloseWorldDrawer(); return; }
    var f2 = window.CrumbsShell.currentFile;
    if (!f2) { shellShowHome(); return; }
    shellOpenWorldDrawer("home");
    return;
  }
  if (dest === "population" || dest === "assets") {
    shellCloseWorldDrawer();
    shellCloseMenu();
    var f3 = window.CrumbsShell.currentFile;
    if (!f3) { shellShowHome(); return; }
    shellOpenBuildDrawer(dest === "population" ? "population" : "assets");
    st.destination = dest;
    return;
  }
  if (dest === "system") {
    shellCloseBuildDrawer();
    shellCloseWorldDrawer();
    shellOpenMenu();
    return;
  }
  if (st.destination === dest) return;
  st.destination = dest;
  shellCloseBuildDrawer();
  shellCloseWorldDrawer();
  if (dest === "play") {
    shellEnterPlay();
    return;
  }
}
function shellNavMark(dest) {
  var nav = document.querySelector("#shell-root .sh-bottomnav");
  if (!nav) return;
  var buttons = nav.querySelectorAll("[data-nav]");
  for (var i = 0; i < buttons.length; i++) {
    if (buttons[i].getAttribute("data-nav") === dest)
      buttons[i].setAttribute("aria-current", "page");
    else buttons[i].removeAttribute("aria-current");
  }
}
var SHELL_COMMANDS = [
  { group: "Build", label: "Paint terrain", keywords: "brush height collision", run: function () {
    shellNavGo("build"); shellOpenBuildDrawer("paint");
  }},
  { group: "Build", label: "Place objects", keywords: "items decor", run: function () {
    shellNavGo("build"); shellOpenBuildDrawer("place");
  }},
  { group: "Population", label: "Manage people and NPCs", keywords: "villagers patrol", run: function () {
    shellNavGo("population");
  }},
  { group: "Population", label: "Open mission studio", keywords: "objectives rewards", run: function () {
    shellEnterCreator();
  }},
  { group: "Assets", label: "Browse art and animations", keywords: "tiles import library", run: function () {
    shellNavGo("assets");
  }},
  { group: "World", label: "Open world map", keywords: "maps neighbors", run: function () {
    shellNavGo("world"); shellOpenWorldDrawer("map");
  }},
  { group: "World", label: "Manage portals", keywords: "links destinations", run: function () {
    shellNavGo("world"); shellOpenWorldDrawer("portals");
  }},
  { group: "Play", label: "Play this world", keywords: "test game", run: function () {
    shellNavGo("play");
  }},
  { group: "Play", label: "Validate this world", keywords: "check report", run: function () {
    shellNavGo("world"); shellOpenWorldDrawer("check");
  }},
  { group: "System", label: "Open settings and system tools", keywords: "recovery export", run: function () {
    shellNavGo("system");
  }},
  { group: "System", label: "Open the full Creator Tools workspace", keywords: "advanced editor", run: function () {
    shellEnterCreator();
  }}
];
function shellOpenCommandPalette() {
  if (document.getElementById("sh-command-wrap")) return;
  var root = shellRootEl();
  if (!root) return;
  var wrap = document.createElement("div");
  wrap.id = "sh-command-wrap";
  wrap.className = "sh-command-wrap";
  wrap.innerHTML = '<section class="sh-command-dialog" role="dialog" aria-modal="true" aria-label="Command palette">' +
    '<div class="sh-command-head"><label for="sh-command-search">What do you want to do?</label>' +
    '<input id="sh-command-search" class="sh-command-search" type="search" autocomplete="off" placeholder="Search actions…" aria-controls="sh-command-list"></div>' +
    '<div id="sh-command-list" class="sh-command-list" role="listbox" aria-label="Actions"></div></section>';
  root.appendChild(wrap);
  var input = document.getElementById("sh-command-search");
  var list = document.getElementById("sh-command-list");
  function draw() {
    var query = input.value.trim().toLowerCase();
    list.textContent = "";
    var count = 0;
    for (var i = 0; i < SHELL_COMMANDS.length; i++) {
      var cmd = SHELL_COMMANDS[i];
      if (query && (cmd.group + " " + cmd.label + " " + cmd.keywords).toLowerCase().indexOf(query) < 0) continue;
      var button = document.createElement("button");
      button.type = "button";
      button.className = "sh-command-item";
      button.setAttribute("role", "option");
      var group = document.createElement("span");
      group.className = "sh-command-group";
      group.textContent = cmd.group;
      var label = document.createElement("span");
      label.textContent = cmd.label;
      button.appendChild(group); button.appendChild(label);
      button.onclick = (function (action) { return function () {
        shellCloseCommandPalette(); action();
      }; })(cmd.run);
      list.appendChild(button); count++;
    }
    if (!count) {
      var empty = document.createElement("div");
      empty.className = "sh-command-empty";
      empty.textContent = "No matching actions. Try a tool, world, or system name.";
      list.appendChild(empty);
    }
  }
  input.addEventListener("input", draw);
  wrap.addEventListener("click", function (e) { if (e.target === wrap) shellCloseCommandPalette(); });
  input.addEventListener("keydown", function (e) {
    if (e.key === "Escape") { e.preventDefault(); shellCloseCommandPalette(); }
    else if (e.key === "Enter") {
      var first = list.querySelector("button");
      if (first) { e.preventDefault(); first.click(); }
    } else if (e.key === "ArrowDown") {
      var next = list.querySelector("button");
      if (next) { e.preventDefault(); next.focus(); }
    }
  });
  document.addEventListener("keydown", shellCommandKeys);
  draw(); input.focus();
}
function shellCommandKeys(e) {
  if (e.key === "Escape") { e.preventDefault(); shellCloseCommandPalette(); }
}
function shellCloseCommandPalette() {
  var wrap = document.getElementById("sh-command-wrap");
  if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
  document.removeEventListener("keydown", shellCommandKeys);
}
function shellGlobalKeys(e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault(); shellOpenCommandPalette();
  }
}
// ---- Stage 4: first-entry coach card (per-world dismissal, device-local) ----
function shellCoachDismissed(file) {
  var d = window.CrumbsShell.prefs.coachDismissed;
  return !!(d && d[file]);
}
function shellDismissCoach(file) {
  var p = window.CrumbsShell.prefs;
  if (!p.coachDismissed) p.coachDismissed = {};
  p.coachDismissed[file] = true;
  shellSavePrefs();
  var c = $("sh-coach");
  if (c) c.hidden = true;
}
function shellShowCanvas(file) {
  window.CrumbsShell.state.destination = "build";
  window.CrumbsShell.state.mode = "simple";
  window.CrumbsShell.currentFile = file;
  shellRememberCanvasFile(file);
  var coach = "";
  if (!shellCoachDismissed(file)) {
    coach =
    '<div class="sh-coach" id="sh-coach" role="dialog" aria-label="Getting started">' +
      '<button type="button" class="sh-coach-x" id="sh-coach-x" aria-label="Dismiss">\u00D7</button>' +
      "<h2>Your world is ready.</h2>" +
      "<p>Paint the ground, place something, or press Play to explore.</p>" +
      '<div class="sh-coach-actions">' +
        '<button type="button" class="sh-btn-secondary" id="sh-coach-paint">Paint</button>' +
        '<button type="button" class="sh-btn-secondary" id="sh-coach-place">Place</button>' +
        '<button type="button" class="sh-btn-secondary" id="sh-coach-play">Play</button>' +
      "</div>" +
    "</div>";
  }
  var root = shellShow(
    '<div class="sh-screen sh-canvas-screen">' +
      '<div class="sh-canvas-topbar">' +
        '<span class="sh-world-chip" id="sh-canvas-chip"></span>' +
        '<button type="button" class="sh-command-open" id="sh-command-open" aria-label="Search actions" title="Search actions (Ctrl+K)">&#8981; <span>Search</span></button>' +
        '<button type="button" class="sh-menu-btn" id="sh-canvas-menu" aria-label="Menu" aria-haspopup="dialog">\u2630</button>' +
      "</div>" +
      '<div class="sh-canvas-wrap">' +
        '<div class="sh-canvas-loading" id="sh-canvas-loading" role="status">Warming up the map&hellip;</div>' +
        '<iframe id="sh-canvas-frame" title="World map" src="/classic?shellframe=1"></iframe>' +
      "</div>" +
      shellBottomNav("build") +
      coach +
    "</div>",
    "Canvas");
  $("sh-canvas-chip").textContent = friendlyName(file);
  $("sh-canvas-menu").onclick = function () { shellOpenMenu($("sh-canvas-menu")); };
  $("sh-command-open").onclick = shellOpenCommandPalette;
  shellWireNav(root);
  // Stage 9: honest loading state while the framed map boots (first open can
  // take a few seconds). Hides on iframe load; if it takes too long, say so.
  (function () {
    var veil = $("sh-canvas-loading"), frame = $("sh-canvas-frame");
    if (!veil || !frame) return;
    var done = false;
    var hide = function () {
      if (done) return; done = true;
      if (veil.parentNode) veil.parentNode.removeChild(veil);
    };
    frame.addEventListener("load", hide);
    setTimeout(function () {
      if (!done && !shellFrameReady()) {
        veil.innerHTML = "The map is taking a while. Check your connection \u2014 " +
          "your world is safe, this is only the view warming up.";
      }
    }, 20000);
  })();
  if (!shellCoachDismissed(file)) {
    // STAGE-5: Paint/Place open the Build Drawer on the matching view.
    $("sh-coach-paint").onclick = function () {
      shellDismissCoach(file); shellOpenBuildDrawer("paint");
    };
    $("sh-coach-place").onclick = function () {
      shellDismissCoach(file); shellOpenBuildDrawer("place");
    };
    // Stage 7: Play opens the shell's Play Entry / Play Mode flow.
    $("sh-coach-play").onclick = function () {
      shellDismissCoach(file); shellEnterPlay();
    };
    $("sh-coach-x").onclick = function () { shellDismissCoach(file); };
  }
}

// ---- Stage 5: Build Drawer (Screen 07) ----
// A simplified doorway into creation. The drawer lives in the shell (parent
// page); the map canvas lives in the iframe (/classic?shellframe=1). The
// drawer drives the REAL classic tools through the iframe — selectTile,
// setBrushTool, itemPlace/npcPlace arming, doUndo/doRedo — and the iframe
// reports placements back via shellPlacedFeedback (see the shellNotifyPlaced
// hooks in the classic code). Nothing is duplicated; nothing is faked.
var _buildReturnFocus = null;
var _buildView = "home";
var _buildConfirmTimer = null;
// True once THIS drawer session arms a tool (brush/item/NPC). Reset on close
// and on disarm. shellMapTapped uses this — not live iframe state — so a
// brush left armed from an earlier session never traps the drawer open.
var _buildSessionArmed = false;

function shellFrameWin() {
  try {
    var f = document.getElementById("sh-canvas-frame");
    return (f && f.contentWindow) ? f.contentWindow : null;
  } catch (e) { return null; }
}
function shellFrameReady() {
  var fw = shellFrameWin();
  try { return !!(fw && typeof fw.selectTile === "function" && typeof fw.doUndo === "function"); }
  catch (e) { return false; }
}

function shellOpenBuildDrawer(view) {
  shellCloseMenu();  // one drawer at a time
  shellCloseWorldDrawer();
  var st = window.CrumbsShell.state;
    if (!$("sh-canvas-frame")) {
    var f = window.CrumbsShell.currentFile;
    if (!f) { shellShowHome(); return; }
    shellShowCanvas(f);
  }
  if ($("sh-build-drawer")) { if (view) shellBuildShow(view); return; }
  _buildReturnFocus = document.activeElement;
  st.drawer = "half";
  st.destination = "build";
  var wrap = document.createElement("div");
  wrap.id = "sh-build-drawer";
  wrap.className = "sh-build-drawer";
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-modal", "false");
  wrap.setAttribute("aria-label", "Build");
  wrap.innerHTML =
    '<div class="sh-build-head">' +
      '<div class="sh-build-grab" aria-hidden="true"></div>' +
      '<button type="button" class="sh-build-back" id="sh-build-back" aria-label="Back">&lsaquo;</button>' +
      '<h2 class="sh-build-title" id="sh-build-title">Build</h2>' +
      '<button type="button" class="sh-build-close" id="sh-build-close" aria-label="Close build tools">&times;</button>' +
    "</div>" +
    '<div class="sh-build-body" id="sh-build-body"></div>';
  shellRootEl().appendChild(wrap);
  var canvasScreen = document.querySelector("#shell-root .sh-canvas-screen");
  if (canvasScreen) canvasScreen.classList.add("sh-panel-open");
  shellDrawerParkAboveNav(wrap);
  $("sh-build-back").onclick = function () { shellBuildShow("home"); };
  $("sh-build-close").onclick = shellCloseBuildDrawer;
  document.addEventListener("keydown", shellBuildKeys);
  shellBuildShow(view || "home");
  $("sh-build-close").focus();
}
function shellBuildKeys(e) { if (e.key === "Escape") shellCloseBuildDrawer(); }
function shellCloseBuildDrawer() {
  var d = $("sh-build-drawer");
  if (d && d.parentNode) d.parentNode.removeChild(d);
  var canvasScreen = document.querySelector("#shell-root .sh-canvas-screen");
  if (canvasScreen && !$('sh-world-drawer')) canvasScreen.classList.remove("sh-panel-open");
  document.removeEventListener("keydown", shellBuildKeys);
  window.CrumbsShell.state.drawer = "closed";
  _buildSessionArmed = false;
  var c = $("sh-build-confirm");
  if (c && c.parentNode) c.parentNode.removeChild(c);
  if (_buildConfirmTimer) { clearTimeout(_buildConfirmTimer); _buildConfirmTimer = null; }
  if (_buildReturnFocus && _buildReturnFocus.focus) {
    try { _buildReturnFocus.focus(); } catch (e) {}
  }
  _buildReturnFocus = null;
  _buildView = "home";
}

var SHELL_BUILD_TITLES = { home: "Build", paint: "Paint", place: "Place",
  people: "People", population: "Population", assets: "Assets",
  more: "More", look: "Pick a Look" };
function shellBuildShow(view) {
  _buildView = view;
  var t = $("sh-build-title");
  if (t) t.textContent = SHELL_BUILD_TITLES[view] || "Build";
  var back = $("sh-build-back");
  if (back) back.style.visibility = (view === "home" || view === "look" ||
    view === "population" || view === "assets") ? "hidden" : "visible";
  var body = $("sh-build-body");
  if (!body) return;
  body.innerHTML = '<div class="sh-build-empty">Loading&hellip;</div>';
  body.scrollTop = 0;
  if (view === "home") shellBuildHomeInto(body);
  else if (view === "paint") shellBuildPaintInto(body);
  else if (view === "place") shellBuildPlaceInto(body);
  else if (view === "people") shellBuildPeopleInto(body);
  else if (view === "population") shellBuildPeopleInto(body);
  else if (view === "assets") shellBuildMoreInto(body);
  else if (view === "look") shellBuildLookInto(body);
  else if (view === "more") shellBuildMoreInto(body);
  else shellBuildHomeInto(body);
}

function shellBuildHomeInto(body) {
  body.innerHTML =
    '<div class="sh-build-cards">' +
      '<button type="button" class="sh-build-card" data-bview="paint">' +
        '<span class="sh-bc-ico" aria-hidden="true">\uD83D\uDD8C\uFE0F</span><b>Paint</b><small>Brushes, undo, redo</small>' +
      "</button>" +
      '<button type="button" class="sh-build-card" data-bview="place">' +
        '<span class="sh-bc-ico" aria-hidden="true">\uD83D\uDCE6</span><b>Place</b><small>Objects and decorations</small>' +
      "</button>" +
      '<button type="button" class="sh-build-card" data-bview="people">' +
        '<span class="sh-bc-ico" aria-hidden="true">\uD83E\uDDD1</span><b>People</b><small>Villagers and merchants</small>' +
      "</button>" +
      '<button type="button" class="sh-build-card" data-bview="more">' +
        '<span class="sh-bc-ico" aria-hidden="true">\u22EF</span><b>More</b><small>Portals, rules, art, tools</small>' +
      "</button>" +
    "</div>" +
    '<p class="sh-build-hint">Pick what you want to do — the map stays right there above.</p>';
  var cards = body.querySelectorAll("[data-bview]");
  for (var i = 0; i < cards.length; i++) (function (c) {
    c.onclick = function () { shellBuildShow(c.getAttribute("data-bview")); };
  })(cards[i]);
}

// ---- Paint view: simplified doorway to the real brush ----
async function shellBuildPaintInto(body) {
  var pal = [];
  try {
    var r = await shellApi("/api/palette");
    if (r && r.tiles) pal = r.tiles;
  } catch (e) {}
  if (!pal.length) {
    body.innerHTML = '<div class="sh-build-empty">Couldn\'t load the tile set. Check the connection and try again.</div>' +
      '<div class="sh-build-row"><button type="button" class="sh-btn-secondary" id="sh-b-paint-retry">Retry</button></div>';
    $("sh-b-paint-retry").onclick = function () { shellBuildShow("paint"); };
    return;
  }
  var fw = shellFrameWin(), curId = null, curName = "No brush selected";
  try {
    var ts = fw && fw.shellToolState ? fw.shellToolState() : null;
    if (ts) curId = ts.selTile;
  } catch (e) {}
  var cur = null;
  for (var i = 0; i < pal.length; i++) if (pal[i].id === curId) { cur = pal[i]; break; }
  if (cur) curName = cur.name || ("Tile " + cur.id);
  var h = '<div class="sh-build-section-title">Current brush</div>' +
    '<div class="sh-current-brush">' +
      (cur ? '<img src="/api/thumb/' + encodeURIComponent(cur.id) + '" alt="">' : "") +
      '<div class="sh-cb-meta"><b></b><small>Tap a tile below to change it</small></div>' +
    "</div>" +
    '<div class="sh-build-row">' +
      '<button type="button" class="sh-btn-secondary" id="sh-b-undo">\u21A9 Undo</button>' +
      '<button type="button" class="sh-btn-secondary" id="sh-b-redo">\u21AA Redo</button>' +
    "</div>" +
    '<div class="sh-build-section-title">Tiles</div>' +
    '<div class="sh-swatch-grid" role="group" aria-label="Paint tiles">';
  for (var j = 0; j < pal.length; j++) {
    var t = pal[j], sel = (t.id === curId);
    h += '<button type="button" class="sh-swatch" data-tid="' + esc(String(t.id)) + '"' +
      ' aria-pressed="' + (sel ? "true" : "false") + '" title="' + esc(t.name || ("Tile " + t.id)) + '">' +
      '<img src="/api/thumb/' + encodeURIComponent(t.id) + '" alt="" loading="lazy">' +
      '<span class="sh-sw-name">' + esc(t.name || ("Tile " + t.id)) + "</span></button>";
  }
  h += "</div>" +
    '<div class="sh-build-row"><button type="button" class="sh-btn-secondary" id="sh-b-morepaint">More Paint Options</button></div>' +
    '<p class="sh-build-hint">Pick a tile, then paint right on the map above. Your change lands when you lift your finger.</p>';
  body.innerHTML = h;
  body.querySelector(".sh-cb-meta b").textContent = curName;
  var sw = body.querySelectorAll(".sh-swatch");
  for (var k = 0; k < sw.length; k++) (function (s) {
    s.onclick = function () { shellArmBrush(s.getAttribute("data-tid")); };
  })(sw[k]);
  $("sh-b-undo").onclick = async function () {
    var f2 = shellFrameWin();
    try { if (f2 && f2.doUndo) await f2.doUndo(); } catch (e) {}
    shellBuildShow("paint");
  };
  $("sh-b-redo").onclick = async function () {
    var f2 = shellFrameWin();
    try { if (f2 && f2.doRedo) await f2.doRedo(); } catch (e) {}
    shellBuildShow("paint");
  };
  // Honest bridge: the full paint workshop (scatter, fill, meaning brushes…)
  // lives in the classic HUD until a simplified version lands.
  $("sh-b-morepaint").onclick = function () { location.href = "/classic"; };
}
function shellArmBrush(tid) {
  var fw = shellFrameWin();
  if (!shellFrameReady()) { shellBuildConfirm("Canvas is still warming up — try again in a moment"); return; }
  try {
    var id = (/^\d+$/.test(tid)) ? parseInt(tid, 10) : tid;
    fw.selectTile(id);
    fw.setBrushTool("paint");
    _buildSessionArmed = true;
  } catch (e) {}
  shellBuildShow("paint");
}

// ---- Place view: real item library, arming the real placement tool ----
async function shellBuildPlaceInto(body) {
  var items = [];
  try {
    var r = await shellApi("/api/items");
    if (r && r.ok && r.items) items = r.items;
  } catch (e) {}
  var fw = shellFrameWin(), armedId = null, armedName = "";
  try {
    var ts = fw && fw.shellToolState ? fw.shellToolState() : null;
    if (ts) armedId = ts.itemPlace;
  } catch (e) {}
  var byId = {};
  for (var i = 0; i < items.length; i++) byId[items[i].id] = items[i];
  if (armedId != null && byId[armedId]) armedName = byId[armedId].name;
  var h = "";
  if (armedId != null) {
    h += '<div class="sh-arm-banner" role="status"><span>\uD83D\uDCE6 <b></b> — tap the map to place it</span>' +
      '<button type="button" class="sh-btn-secondary" id="sh-b-disarm">Done</button></div>';
  }
  var recents = window.CrumbsShell.prefs.buildRecents || [];
  var recentItems = [], rest = [], seen = {};
  for (var ri = 0; ri < recents.length; ri++) {
    var rit = byId[recents[ri]];
    if (rit) { recentItems.push(rit); seen[rit.id] = true; }
  }
  for (var ai = 0; ai < items.length; ai++) if (!seen[items[ai].id]) rest.push(items[ai]);
  function card(t) {
    var sel = (t.id === armedId);
    return '<button type="button" class="sh-place-card" data-iid="' + esc(String(t.id)) + '"' +
      ' aria-pressed="' + (sel ? "true" : "false") + '">' +
      '<img src="/api/thumb/' + encodeURIComponent(t.tile_id) + '" alt="" loading="lazy">' +
      '<span class="sh-pc-meta"><b></b><small>' + esc(t.kind || "object") + "</small></span>" +
      (sel ? '<span class="sh-pc-check" aria-hidden="true">\u2713</span>' : "") + "</button>";
  }
  if (recentItems.length) {
    h += '<div class="sh-build-section-title">Recently used</div><div class="sh-place-grid">';
    for (var q = 0; q < recentItems.length; q++) h += card(recentItems[q]);
    h += "</div>";
  }
  h += '<div class="sh-build-section-title">All objects</div>';
  if (!items.length) {
    h += '<div class="sh-build-empty">No objects yet — make some in the full workshop.</div>';
  } else {
    h += '<div class="sh-place-grid">';
    for (var w = 0; w < rest.length; w++) h += card(rest[w]);
    h += "</div>";
  }
  h += '<p class="sh-build-hint">Pick an object, then tap the map to place it. It stays selected until you tap Done.</p>';
  body.innerHTML = h;
  if (armedId != null) {
    var bn = body.querySelector(".sh-arm-banner b");
    if (bn) bn.textContent = armedName || "Object";
    $("sh-b-disarm").onclick = shellDisarmPlace;
  }
  var names = body.querySelectorAll(".sh-place-card .sh-pc-meta b");
  var cards = body.querySelectorAll(".sh-place-card");
  for (var c = 0; c < cards.length; c++) {
    (function (el, idx) {
      var t = (idx < recentItems.length) ? recentItems[idx] :
        rest[idx - recentItems.length];
      if (names[idx]) names[idx].textContent = t.name || ("Object " + t.id);
      el.onclick = function () { shellArmItem(t.id); };
    })(cards[c], c);
  }
}
function shellArmItem(id) {
  if (!shellFrameReady()) { shellBuildConfirm("Canvas is still warming up — try again in a moment"); return; }
  var fw = shellFrameWin();
  try { if (fw && fw.shellArmItem) { fw.shellArmItem(id); _buildSessionArmed = true; } } catch (e) {}
  shellBuildShow("place");
}
function shellDisarmPlace() {
  var fw = shellFrameWin();
  try { if (fw && fw.shellDisarmTools) fw.shellDisarmTools(); } catch (e) {}
  _buildSessionArmed = false;
  shellBuildShow("place");
}

// ---- People view: real NPC roster + Add Person flow ----
async function shellBuildPeopleInto(body) {
  var npcs = [];
  try {
    var r = await shellApi("/api/npcs");
    if (r && r.ok && r.npcs) npcs = r.npcs;
  } catch (e) {}
  var fw = shellFrameWin(), npcArmed = false;
  try {
    var ts = fw && fw.shellToolState ? fw.shellToolState() : null;
    npcArmed = !!(ts && ts.npcPlace);
  } catch (e) {}
  var h = "";
  if (npcArmed) {
    h += '<div class="sh-arm-banner" role="status"><span>\uD83E\uDDD1 <b>Placing someone</b> — tap the map to put them down</span>' +
      '<button type="button" class="sh-btn-secondary" id="sh-b-npc-cancel">Cancel</button></div>';
  }
  h += '<div class="sh-build-row" style="margin-top:0;margin-bottom:6px;">' +
    '<button type="button" class="sh-btn-primary" id="sh-b-addperson" style="flex:1">+ Add Person</button></div>' +
    '<div class="sh-build-section-title">People in this world</div>';
  if (!npcs.length) {
    h += '<div class="sh-build-empty">Nobody lives here yet — add the first person above.</div>';
  } else {
    for (var i = 0; i < npcs.length; i++) {
      var n = npcs[i];
      h += '<div class="sh-npc-row"><img src="/api/thumb/' + encodeURIComponent(n.tile_id) + '" alt="" loading="lazy">' +
        '<span class="sh-npc-meta"><b></b><small>' +
        esc(n.role === "merchant" ? "\uD83C\uDFEA merchant" : "\uD83E\uDDD1 villager") + "</small></span></div>";
    }
  }
  h += '<div class="sh-build-row"><button type="button" class="sh-btn-secondary" id="sh-b-npcdetails">Edit Details</button>' +
    '<button type="button" class="sh-btn-secondary" id="sh-b-missions">Mission Studio</button></div>' +
    '<p class="sh-build-hint">Traits, dialogue, patrols, and mission publishing open in the full workshop.</p>';
  body.innerHTML = h;
  var rows = body.querySelectorAll(".sh-npc-row .sh-npc-meta b");
  for (var b = 0; b < rows.length; b++) rows[b].textContent = npcs[b].name || ("Person " + npcs[b].id);
  $("sh-b-addperson").onclick = function () { shellBuildShow("look"); };
  // Honest bridge: advanced NPC editing stays in the classic workshop.
  $("sh-b-npcdetails").onclick = function () { location.href = "/classic"; };
  $("sh-b-missions").onclick = function () { shellEnterCreator(); };
  var cancel = $("sh-b-npc-cancel");
  if (cancel) cancel.onclick = function () {
    var f2 = shellFrameWin();
    try { if (f2 && f2.shellArmNpc) f2.shellArmNpc(false); } catch (e) {}
    _buildSessionArmed = false;
    shellBuildShow("people");
  };
}
// Look picker for Add Person: choose the tile that becomes their appearance.
async function shellBuildLookInto(body) {
  var pal = [];
  try {
    var r = await shellApi("/api/palette");
    if (r && r.tiles) pal = r.tiles;
  } catch (e) {}
  if (!pal.length) {
    body.innerHTML = '<div class="sh-build-empty">Couldn\'t load the tile set.</div>' +
      '<div class="sh-build-row"><button type="button" class="sh-btn-secondary" id="sh-b-look-retry">Retry</button></div>';
    $("sh-b-look-retry").onclick = function () { shellBuildShow("look"); };
    return;
  }
  var h = '<div class="sh-build-section-title">Pick their look</div><div class="sh-swatch-grid" role="group" aria-label="Person appearance">';
  for (var i = 0; i < pal.length; i++) {
    var t = pal[i];
    h += '<button type="button" class="sh-swatch" data-tid="' + esc(String(t.id)) + '" title="' + esc(t.name || ("Tile " + t.id)) + '">' +
      '<img src="/api/thumb/' + encodeURIComponent(t.id) + '" alt="" loading="lazy">' +
      '<span class="sh-sw-name">' + esc(t.name || ("Tile " + t.id)) + "</span></button>";
  }
  h += '</div><p class="sh-build-hint">Choose how they look, then tap the map to place them.</p>';
  body.innerHTML = h;
  var sw = body.querySelectorAll(".sh-swatch");
  for (var k = 0; k < sw.length; k++) (function (s) {
    s.onclick = function () { shellArmNpc(s.getAttribute("data-tid")); };
  })(sw[k]);
}
function shellArmNpc(tid) {
  if (!shellFrameReady()) { shellBuildConfirm("Canvas is still warming up — try again in a moment"); return; }
  var fw = shellFrameWin();
  try {
    var id = (/^\d+$/.test(tid)) ? parseInt(tid, 10) : tid;
    if (fw && fw.shellArmNpc) { fw.shellArmNpc(true, id); _buildSessionArmed = true; }
  } catch (e) {}
  shellBuildShow("people");
}

// ---- More view: the bridge to the full workshop (never faked) ----
var SHELL_BUILD_MORE = [
  { id: "details", icon: "\uD83D\uDD0D", name: "Details", desc: "Inspect anything up close" },
  { id: "portals", icon: "\uD83C\uDF00", name: "Portals", desc: "Link maps together" },
  { id: "rules", icon: "\uD83D\uDCDC", name: "Rules", desc: "Game rules and logic" },
  { id: "art", icon: "\uD83C\uDFA8", name: "Art", desc: "Tile art and imports" },
  { id: "animation", icon: "\uD83C\uDF9E\uFE0F", name: "Animation", desc: "Bring tiles to life" },
  { id: "suggestions", icon: "\uD83D\uDCA1", name: "Suggestions", desc: "Ideas and helpers" },
  // Stage 8: Creator Tools opens through its gateway screen.
  { id: "creator", icon: "\uD83D\uDEE0\uFE0F", name: "Creator Tools", desc: "The full workshop" }
];
function shellBuildMoreInto(body) {
  var h = "";
  for (var i = 0; i < SHELL_BUILD_MORE.length; i++) {
    var m = SHELL_BUILD_MORE[i];
    h += '<button type="button" class="sh-more-item" data-more="' + m.id + '">' +
      '<span class="sh-mi" aria-hidden="true">' + m.icon + "</span>" +
      '<span><b></b><br><small style="font-size:14px;color:#8f8672">' + esc(m.desc) + "</small></span>" +
      '<span class="sh-go" aria-hidden="true">&rsaquo;</span></button>';
  }
  h += '<p class="sh-build-hint">These open the full workshop — nothing here is simplified or hidden.</p>';
  body.innerHTML = h;
  var items = body.querySelectorAll(".sh-more-item");
  for (var k = 0; k < items.length; k++) (function (el, idx) {
    el.querySelector("b").textContent = SHELL_BUILD_MORE[idx].name;
    // Stage 8: Creator Tools opens through its gateway; the other modules
    // bridge straight to the full workshop — the honest destination.
    if (SHELL_BUILD_MORE[idx].id === "creator")
      el.onclick = function () { shellEnterCreator(); };
    else
      el.onclick = function () { location.href = "/classic"; };
  })(items[k], k);
}

// ---- Placement feedback: called by the iframe via shellNotifyPlaced ----
function shellPlacedFeedback(kind, info) {
  info = info || {};
  var label = kind === "paint" ? "Tile Painted" :
              kind === "item" ? "Object Placed" :
              kind === "npc" ? "Person Added" : "Done";
  if (kind === "item" && info.id != null) {
    var p = window.CrumbsShell.prefs, rec = p.buildRecents || [];
    rec = rec.filter(function (x) { return x !== info.id; });
    rec.unshift(info.id);
    p.buildRecents = rec.slice(0, 6);
    shellSavePrefs();
    if (_buildView === "place") shellBuildShow("place");
  }
  if (kind === "npc" && _buildView === "people") shellBuildShow("people");
  // The classic NPC flow disarms itself on a successful placement.
  if (kind === "npc") _buildSessionArmed = false;
  // Undo stays visible after the action — the Paint view keeps its buttons;
  // the confirmation is deliberately brief and never per-cell (the iframe
  // notifies once per completed gesture, not per cell).
  shellBuildConfirm(label);
}
function shellBuildConfirm(label) {
  var old = $("sh-build-confirm");
  if (old && old.parentNode) old.parentNode.removeChild(old);
  var el = document.createElement("div");
  el.id = "sh-build-confirm";
  el.className = "sh-build-confirm";
  el.setAttribute("role", "status");
  el.innerHTML = '<span class="sh-cc-check" aria-hidden="true">\u2713</span><span></span>';
  el.querySelector("span:last-child").textContent = label;
  shellRootEl().appendChild(el);
  if (_buildConfirmTimer) clearTimeout(_buildConfirmTimer);
  _buildConfirmTimer = setTimeout(function () {
    if (el.parentNode) el.parentNode.removeChild(el);
    _buildConfirmTimer = null;
  }, 2200);
}

// ---- Outside-tap: called by the iframe on a confirmed map tap ----
function shellMapTapped() {
  // The World Drawer never arms tools, so a bare map tap always closes it.
  if ($("sh-world-drawer")) { shellCloseWorldDrawer(); return; }
  if (!$("sh-build-drawer")) return;
  // A tap while this drawer session has a tool armed is work, not dismissal.
  // A bare tap (nothing armed since the drawer opened) closes the drawer.
  if (!_buildSessionArmed) shellCloseBuildDrawer();
}

// ---- Stage 6, Screen 08: World Drawer ----
// World-level actions, no building tools mixed in. Same drawer chrome as the
// Build Drawer (bottom half-height on phones, side panel on wide screens).
// Every row drives REAL endpoints — /api/status, /api/maps, /api/portals,
// /api/validate, /api/rules, /api/game-rules. Advanced editing stays in
// Creator Tools (Stage 8 gateway). Nothing is faked: a row with no real
// backend behind it does not appear.
var _worldReturnFocus = null;
var _worldView = "home";

function shellNavSetActive(dest) {
  // The bottom nav renders once with the canvas; keep its selected state
  // honest when a drawer changes the destination without re-rendering.
  var btns = document.querySelectorAll("#shell-root [data-nav]");
  for (var i = 0; i < btns.length; i++) {
    if (btns[i].getAttribute("data-nav") === dest) btns[i].setAttribute("aria-current", "page");
    else btns[i].removeAttribute("aria-current");
  }
}

function shellDrawerParkAboveNav(wrap) {
  // Phone bottom-sheet mode only. The spec's nav is persistent and the
  // nav-toggle in shellNavGo needs it tappable, so park the drawer just
  // above the bottom nav instead of covering it. Desktop keeps the
  // full-height side panel (media query), where the nav stays clear.
  try {
    if (window.matchMedia("(min-width: 720px)").matches) return;
    var nb = document.querySelector("#shell-root .sh-bottomnav");
    if (!nb || !wrap) return;
    var r = nb.getBoundingClientRect();
    if (r && r.height > 0) wrap.style.bottom = Math.ceil(r.height) + "px";
  } catch (e) {}
}

function shellOpenWorldDrawer(view) {
  shellCloseMenu();
  shellCloseBuildDrawer();  // one drawer at a time
  // The drawer lives over the canvas. If the frame is already up, leave it
  // alone — re-rendering would reload the map. Otherwise get to the canvas.
  if (!$("sh-canvas-frame")) {
    var f = window.CrumbsShell.currentFile;
    if (!f) { shellShowHome(); return; }
    shellShowCanvas(f);
  }
  if ($("sh-world-drawer")) { if (view) shellWorldShow(view); return; }
  _worldReturnFocus = document.activeElement;
  window.CrumbsShell.state.drawer = "half";
  window.CrumbsShell.state.destination = "world";
  shellNavSetActive("world");
  var wrap = document.createElement("div");
  wrap.id = "sh-world-drawer";
  wrap.className = "sh-world-drawer";
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-modal", "false");
  wrap.setAttribute("aria-label", "World");
  wrap.innerHTML =
    '<div class="sh-world-head">' +
      '<div class="sh-world-grab" aria-hidden="true"></div>' +
      '<button type="button" class="sh-world-back" id="sh-world-back" aria-label="Back">\u2039</button>' +
      '<h2 class="sh-world-title" id="sh-world-title">World</h2>' +
      '<button type="button" class="sh-world-close" id="sh-world-close" aria-label="Close world panel">\u00D7</button>' +
    "</div>" +
    '<div class="sh-world-body" id="sh-world-body"></div>';
  shellRootEl().appendChild(wrap);
  var canvasScreen = document.querySelector("#shell-root .sh-canvas-screen");
  if (canvasScreen) canvasScreen.classList.add("sh-panel-open");
  shellDrawerParkAboveNav(wrap);
  $("sh-world-back").onclick = function () { shellWorldShow("home"); };
  $("sh-world-close").onclick = shellCloseWorldDrawer;
  document.addEventListener("keydown", shellWorldKeys);
  shellWorldShow(view || "home");
  $("sh-world-close").focus();
}
function shellWorldKeys(e) { if (e.key === "Escape") shellCloseWorldDrawer(); }
function shellCloseWorldDrawer() {
  var d = $("sh-world-drawer");
  if (!d) return;
  if (d.parentNode) d.parentNode.removeChild(d);
  var canvasScreen = document.querySelector("#shell-root .sh-canvas-screen");
  if (canvasScreen && !$('sh-build-drawer')) canvasScreen.classList.remove("sh-panel-open");
  document.removeEventListener("keydown", shellWorldKeys);
  // The drawer only ever opens over the canvas, so closing lands on Canvas
  // Home: destination "build", nav highlight to match.
  window.CrumbsShell.state.drawer = "closed";
  window.CrumbsShell.state.destination = "build";
  shellNavSetActive("build");
  _worldView = "home";
  if (_worldReturnFocus && _worldReturnFocus.focus) {
    try { _worldReturnFocus.focus(); } catch (e) {}
  }
  _worldReturnFocus = null;
}

// ---- Stage 7: Play Entry + Play Mode (Screens 09 + 10) ----
// The shell frames the REAL classic play mode (togglePlay in the canvas
// iframe) — no duplication. Flow: shellEnterPlay (single entry point) ->
// dirty? Play Entry card : direct shellBeginPlay -> shellExitPlay.
// State model: mode "play", destination "play"; exit restores Canvas Home.
var _playReturnDest = "build";

function shellPlayBridge() {
  var f = document.getElementById("sh-canvas-frame");
  var fw = f && f.contentWindow;
  return (fw && typeof fw.shellStartPlay === "function") ? fw : null;
}
function shellWaitPlayBridge(timeoutMs) {
  // The framed classic boots async (a few seconds on first canvas open).
  return new Promise(function (resolve) {
    var waited = 0, step = 250, max = timeoutMs || 20000;
    (function tick() {
      if (shellPlayBridge()) { resolve(true); return; }
      waited += step;
      if (waited >= max) { resolve(false); return; }
      setTimeout(tick, step);
    })();
  });
}

// Single entry point — replaces every STAGE-7 marker (World Home hero,
// My Worlds cards, bottom-nav Play, coach Play).
async function shellEnterPlay(file) {
  var st = window.CrumbsShell.state;
  if (st.mode === "play") return;  // already playing
  if (file) {
    window.CrumbsShell.currentFile = file;
    shellRememberCanvasFile(file);
  }
  var cur = window.CrumbsShell.currentFile;
  if (!cur) { shellShowHome(); return; }
  // The play flow frames the canvas. Build it if it isn't up yet.
  if (!$("sh-canvas-frame")) shellShowCanvas(cur);
  var ready = await shellWaitPlayBridge(20000);
  if (!ready) {
    shellToast("The world isn't responding — try again.");
    return;
  }
  var fw = shellPlayBridge();
  var dirty = fw && fw.shellDirtyState ? !!fw.shellDirtyState() : false;
  if (dirty) {
    // Preparation required: unsaved changes. The Play Entry card handles it.
    shellShowPlayCard(cur, true);
    return;
  }
  // Nothing to prepare: straight into the Play transition.
  shellBeginPlay();
}

function shellShowPlayCard(file, dirty) {
  var old = $("sh-play-card");
  if (old) old.remove();
  var card = document.createElement("div");
  card.id = "sh-play-card";
  card.className = "sh-play-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Ready to explore?");
  var statusHtml, actionsHtml;
  if (dirty) {
    // Honest status: never claim "saved" when the server says dirty.
    statusHtml = '<p class="sh-play-status sh-warn">You have unsaved changes.</p>';
    actionsHtml =
      '<button type="button" class="sh-btn-primary" id="sh-play-save">Save &amp; Play</button>' +
      '<button type="button" class="sh-btn-secondary" id="sh-play-go">Play This World</button>' +
      '<button type="button" class="sh-btn-secondary" id="sh-play-back">Back</button>';
  } else {
    // Safety net only — shellEnterPlay skips the card when clean.
    statusHtml = '<p class="sh-play-status">Progress is saved.</p>';
    actionsHtml =
      '<button type="button" class="sh-btn-primary" id="sh-play-go">Play This World</button>' +
      '<button type="button" class="sh-btn-secondary" id="sh-play-back">Back</button>';
  }
  // No Play Settings button: the classic play mode exposes no settings, and
  // the spec forbids advertising what doesn't exist.
  card.innerHTML =
    "<h2>Ready to explore?</h2>" +
    shellPreviewImg(file) +
    '<p class="sh-play-world"></p>' +
    statusHtml +
    '<p class="sh-play-err" id="sh-play-err" hidden></p>' +
    actionsHtml;
  var scr = document.querySelector(".sh-canvas-screen");
  (scr || shellRootEl()).appendChild(card);
  card.querySelector(".sh-play-world").textContent = friendlyName(file);
  // Stage 9: every dialog gets Escape. Back is the safe exit here.
  var playCardKeys = function (e) {
    if (e.key === "Escape") { var b = $("sh-play-back"); if (b) b.click(); }
  };
  var closePlayCard = function () {
    document.removeEventListener("keydown", playCardKeys);
    card.remove();
  };
  document.addEventListener("keydown", playCardKeys);
  $("sh-play-go").onclick = function () { closePlayCard(); shellBeginPlay(); };
  $("sh-play-back").onclick = function () { closePlayCard(); };
  var saveBtn = $("sh-play-save");
  if (saveBtn) saveBtn.onclick = async function () {
    saveBtn.disabled = true;
    var err = $("sh-play-err");
    var fw = shellPlayBridge();
    var ok = fw ? await fw.shellDoSave() : false;
    // pollStatus flips dirtyFlag from the server truth; give it a beat.
    await new Promise(function (r) { setTimeout(r, 1200); });
    var stillDirty = fw && fw.shellDirtyState ? !!fw.shellDirtyState() : true;
    if (ok && !stillDirty) { closePlayCard(); shellBeginPlay(); }
    else {
      saveBtn.disabled = false;
      if (err) {
        err.hidden = false;
        err.textContent = "Save didn't finish — check your connection and try again.";
      }
    }
  };
  var primary = card.querySelector(".sh-btn-primary");
  if (primary) primary.focus();
}

function shellSetPlaying(on) {
  var scr = document.querySelector(".sh-canvas-screen");
  if (!scr) return;
  if (on) {
    scr.classList.add("sh-playing");
    var tb = scr.querySelector(".sh-canvas-topbar");
    if (tb) tb.style.display = "none";
    if (!scr.querySelector(".sh-playbar")) {
      var pb = document.createElement("div");
      pb.className = "sh-playbar";
      var nm = document.createElement("span");
      nm.className = "sh-play-world-mini";
      nm.textContent = friendlyName(window.CrumbsShell.currentFile || "");
      var ex = document.createElement("button");
      ex.type = "button";
      ex.className = "sh-exit-play";
      ex.id = "sh-exit-play";
      ex.textContent = "Exit Play";
      ex.setAttribute("aria-label", "Exit Play and return to building");
      ex.onclick = shellExitPlay;
      pb.appendChild(nm);
      pb.appendChild(ex);
      scr.appendChild(pb);
    }
  } else {
    scr.classList.remove("sh-playing");
    var tb2 = scr.querySelector(".sh-canvas-topbar");
    if (tb2) tb2.style.display = "";
    var pb2 = scr.querySelector(".sh-playbar");
    if (pb2 && pb2.parentNode) pb2.parentNode.removeChild(pb2);
  }
}

function shellShowExploreLabel() {
  var scr = document.querySelector(".sh-canvas-screen");
  if (!scr) return;
  var old = scr.querySelector(".sh-explore-label");
  if (old) old.remove();
  var el = document.createElement("div");
  el.className = "sh-explore-label";
  el.textContent = "Explore";
  el.setAttribute("aria-hidden", "true");
  scr.appendChild(el);
  var reduce = !!window.CrumbsShell.prefs.reduceMotion;
  setTimeout(function () {
    if (el.parentNode) el.parentNode.removeChild(el);
  }, reduce ? 1200 : 1700);
  if (reduce) shellToast("Explore — you're playing now.");
}

async function shellBeginPlay() {
  var st = window.CrumbsShell.state;
  _playReturnDest = "build";  // exit always lands on Canvas Home per the spec
  // Editor controls recede: drawers, menu, coach.
  shellCloseBuildDrawer();
  shellCloseWorldDrawer();
  shellCloseMenu();
  var c = $("sh-coach");
  if (c) c.hidden = true;
  st.mode = "play";
  st.destination = "play";
  shellNavSetActive("play");
  var reduce = !!window.CrumbsShell.prefs.reduceMotion;
  // Map-focus beat, then the Explore moment, then the real play controls.
  var scr = document.querySelector(".sh-canvas-screen");
  if (scr && !reduce) {
    scr.classList.add("sh-play-focus");
    setTimeout(function () { scr.classList.remove("sh-play-focus"); }, 1000);
  }
  shellSetPlaying(true);
  shellShowExploreLabel();
  if (!reduce) await new Promise(function (r) { setTimeout(r, 650); });
  else await new Promise(function (r) { setTimeout(r, 150); });
  var fw = shellPlayBridge();
  var ok = fw ? await fw.shellStartPlay() : false;
  if (!ok) {
    shellSetPlaying(false);
    st.mode = "simple";
    st.destination = _playReturnDest;
    shellNavSetActive(_playReturnDest);
    shellToast("Couldn't start Play mode — try again.");
    return false;
  }
  return true;
}

function shellShowPlayConfirm(title, body, okLabel, cancelLabel, onOk) {
  var old = $("sh-play-confirm");
  if (old) old.remove();
  var d = document.createElement("div");
  d.id = "sh-play-confirm";
  d.className = "sh-play-confirm";
  d.setAttribute("role", "dialog");
  d.setAttribute("aria-label", title);
  d.innerHTML = "<h2></h2><p></p>" +
    '<div class="sh-confirm-actions">' +
    '<button type="button" class="sh-btn-primary" id="sh-pc-ok"></button>' +
    '<button type="button" class="sh-btn-secondary" id="sh-pc-cancel"></button>' +
    "</div>";
  d.querySelector("h2").textContent = title;
  d.querySelector("p").textContent = body;
  d.querySelector("#sh-pc-ok").textContent = okLabel;
  d.querySelector("#sh-pc-cancel").textContent = cancelLabel;
  var scr = document.querySelector(".sh-canvas-screen");
  (scr || shellRootEl()).appendChild(d);
  // Stage 9: Escape cancels, like the Stay button.
  var pcKeys = function (e) {
    if (e.key === "Escape") { var c = d.querySelector("#sh-pc-cancel"); if (c) c.click(); }
  };
  var pcClose = function () {
    document.removeEventListener("keydown", pcKeys);
    d.remove();
  };
  document.addEventListener("keydown", pcKeys);
  d.querySelector("#sh-pc-ok").onclick = function () { pcClose(); onOk(); };
  d.querySelector("#sh-pc-cancel").onclick = function () { pcClose(); };
  d.querySelector("#sh-pc-ok").focus();
}

async function shellExitPlay() {
  var st = window.CrumbsShell.state;
  if (st.mode !== "play") return;
  var fw = shellPlayBridge();
  // Confirmation ONLY when play left unsaved work (e.g. a build-break paint).
  var dirty = fw && fw.shellDirtyState ? !!fw.shellDirtyState() : false;
  if (dirty) {
    shellShowPlayConfirm(
      "Exit Play?",
      "You have unsaved changes from this session. Exit without saving them?",
      "Exit Play", "Stay",
      function () { shellFinishExitPlay(); });
    return;
  }
  shellFinishExitPlay();
}

async function shellFinishExitPlay() {
  var st = window.CrumbsShell.state;
  var fw = shellPlayBridge();
  // The classic stop path restores camera + selection exactly (v5.47) and
  // brings the panels back; the shell just re-shows its own chrome.
  if (fw) await fw.shellStopPlay();
  shellSetPlaying(false);
  st.mode = "simple";
  st.destination = _playReturnDest || "build";
  shellNavSetActive(st.destination);
  if (!$("sh-canvas-frame") && window.CrumbsShell.currentFile)
    shellShowCanvas(window.CrumbsShell.currentFile);
  shellToast("Back to building.");
}

// ---- Stage 8, Screen 12: Creator Tools gateway + workshop ----
// The gateway is a framed TRANSITION, not a color change: a full-screen
// screen that names the mode change, lists what lives inside, and offers
// Enter / Stay. Tester-safe is a promise and a state, not a color — the
// gateway never implies the tester did something dangerous by opening it.
// The workshop itself is the REAL classic HUD framed in an overlay iframe
// (/classic, full — never rebuilt, never trimmed). The canvas iframe stays
// alive underneath the overlay, so world/map/camera/tool/material survive
// untouched; Return to Simple View only removes the overlay and reopens
// whichever drawer was open. prefs.creatorSeen (device-local): the first
// entry shows the gateway, later entries go straight in; the Menu offers
// "Show Creator Tools introduction again" to reset it.
var _creatorReturn = null;       // {destination, buildView, worldView}
var _creatorReturnFocus = null;

var SHELL_CREATOR_MODULES = [
  { icon: "🔍", name: "Details", desc: "Inspect anything in your world up close" },
  { icon: "🌀", name: "Portals", desc: "Link maps together and place portals" },
  { icon: "📜", name: "Rules", desc: "Game rules and logic, fully editable" },
  { icon: "🎨", name: "Art", desc: "Tile art and imports" },
  { icon: "🎞️", name: "Animation", desc: "Bring tiles to life" },
  { icon: "💡", name: "Suggestions", desc: "Ideas and helpers" }
];

// Single entry point — replaces every STAGE-8 marker (Build Drawer More →
// Creator Tools, World Drawer Add Portal, World Drawer rule editing, and
// Menu → Creator Tools).
async function shellEnterCreator() {
  var st = window.CrumbsShell.state;
  if (st.mode === "play") return;    // advanced access never appears in Play
  if (st.mode === "creator") return; // already in the workshop
  shellCloseMenu();
  var cur = window.CrumbsShell.currentFile;
  if (!cur) { shellShowHome(); return; }
  if (!$("sh-canvas-frame")) shellShowCanvas(cur);
  var fw = shellFrameWin();
  if (!(fw && typeof fw.shellDirtyState === "function")) {
    shellToast("The world isn't responding — try again.");
    return;
  }
  // Unsaved changes: prompt save-first (the Stage 7 save-verification
  // pattern), never silently carry dirt into the workshop.
  if (fw.shellDirtyState()) { shellShowCreatorSaveCard(); return; }
  shellCreatorGatewayOrOpen();
}

function shellCreatorGatewayOrOpen() {
  if (window.CrumbsShell.prefs.creatorSeen) shellOpenCreator();
  else shellShowCreatorGateway();
}

// Save-first card for entering Creator Tools with unsaved changes. Same card
// language as the Play Entry card; the save-verify pattern mirrors Stage 7.
function shellShowCreatorSaveCard() {
  var old = $("sh-creator-save");
  if (old) old.remove();
  var card = document.createElement("div");
  card.id = "sh-creator-save";
  card.className = "sh-play-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Unsaved changes");
  card.innerHTML =
    "<h2>Unsaved changes</h2>" +
    '<p class="sh-play-world"></p>' +
    '<p class="sh-play-status sh-warn">You have unsaved changes. Save them before opening Creator Tools?</p>' +
    '<p class="sh-play-err" id="sh-creator-save-err" hidden></p>' +
    '<button type="button" class="sh-btn-primary" id="sh-cs-save">Save &amp; Continue</button>' +
    '<button type="button" class="sh-btn-secondary" id="sh-cs-skip">Continue without saving</button>' +
    '<button type="button" class="sh-btn-secondary" id="sh-cs-back">Back</button>';
  var scr = document.querySelector(".sh-canvas-screen");
  (scr || shellRootEl()).appendChild(card);
  card.querySelector(".sh-play-world").textContent = friendlyName(window.CrumbsShell.currentFile || "");
  // Stage 9: Escape behaves like Back — never silently discards.
  var csKeys = function (e) {
    if (e.key === "Escape") { var b = $("sh-cs-back"); if (b) b.click(); }
  };
  var csClose = function () {
    document.removeEventListener("keydown", csKeys);
    card.remove();
  };
  document.addEventListener("keydown", csKeys);
  $("sh-cs-back").onclick = function () { csClose(); };
  $("sh-cs-skip").onclick = function () { csClose(); shellCreatorGatewayOrOpen(); };
  $("sh-cs-save").onclick = async function () {
    var btn = $("sh-cs-save"), err = $("sh-creator-save-err");
    btn.disabled = true;
    var fw = shellFrameWin();
    var ok = fw ? await fw.shellDoSave() : false;
    // pollStatus flips dirtyFlag from the server truth; give it a beat.
    await new Promise(function (r) { setTimeout(r, 1200); });
    var stillDirty = fw && fw.shellDirtyState ? !!fw.shellDirtyState() : true;
    if (ok && !stillDirty) { csClose(); shellCreatorGatewayOrOpen(); }
    else {
      btn.disabled = false;
      if (err) {
        err.hidden = false;
        err.textContent = "Save didn't finish — check your connection and try again.";
      }
    }
  };
  $("sh-cs-save").focus();
}

// The gateway: full-screen, explicit, inviting. First entry only.
function shellShowCreatorGateway() {
  var old = $("sh-creator-gateway");
  if (old) old.remove();
  _creatorReturnFocus = document.activeElement;
  var g = document.createElement("div");
  g.id = "sh-creator-gateway";
  g.className = "sh-gateway";
  g.setAttribute("role", "dialog");
  g.setAttribute("aria-label", "Creator Tools");
  var items = "";
  for (var i = 0; i < SHELL_CREATOR_MODULES.length; i++) {
    items += '<li><span class="sh-mi" aria-hidden="true">' + SHELL_CREATOR_MODULES[i].icon + "</span>" +
      "<span><b></b><small></small></span></li>";
  }
  g.innerHTML =
    '<div class="sh-gateway-card">' +
    "<h2>Creator Tools \u2014 the full workshop</h2>" +
    '<p class="sh-gw-sub">Advanced editing, recovery, system, and detailed world controls live here. ' +
      "Your current world will remain open.</p>" +
    '<ul class="sh-gateway-list">' + items + "</ul>" +
    '<button type="button" class="sh-btn-primary" id="sh-gw-enter">Enter Creator Tools</button>' +
    '<button type="button" class="sh-btn-secondary" id="sh-gw-stay">Stay in Simple View</button>' +
    "<p class=\"sh-gateway-note\">You\u2019ll only see this introduction once on this device.</p>" +
    "</div>";
  var lis = g.querySelectorAll(".sh-gateway-list li");
  for (var j = 0; j < lis.length && j < SHELL_CREATOR_MODULES.length; j++) {
    lis[j].querySelector("b").textContent = SHELL_CREATOR_MODULES[j].name;
    lis[j].querySelector("small").textContent = SHELL_CREATOR_MODULES[j].desc;
  }
  shellRootEl().appendChild(g);
  $("sh-gw-stay").onclick = function () { shellCloseCreatorGateway(); };
  $("sh-gw-enter").onclick = function () {
    window.CrumbsShell.prefs.creatorSeen = true;
    shellSavePrefs();
    shellCloseCreatorGateway();
    shellOpenCreator();
  };
  document.addEventListener("keydown", shellGatewayKeys);
  $("sh-gw-enter").focus();
}
function shellGatewayKeys(e) { if (e.key === "Escape") shellCloseCreatorGateway(); }
function shellCloseCreatorGateway() {
  var g = $("sh-creator-gateway");
  if (g) g.remove();
  document.removeEventListener("keydown", shellGatewayKeys);
  if (_creatorReturnFocus && _creatorReturnFocus.focus) _creatorReturnFocus.focus();
  _creatorReturnFocus = null;
}

// The workshop: the real classic HUD in a full-screen overlay iframe. The
// canvas iframe is never unloaded, so there is no state to snapshot and no
// restore logic that can get it wrong — Return to Simple View just removes
// the overlay and reopens whichever drawer was open.
function shellOpenCreator() {
  var st = window.CrumbsShell.state;
  if (st.mode === "creator") return;
  _creatorReturn = {
    destination: st.destination,
    buildView: $("sh-build-drawer") ? _buildView : null,
    worldView: $("sh-world-drawer") ? _worldView : null
  };
  _creatorReturnFocus = document.activeElement;
  shellCloseBuildDrawer();
  shellCloseWorldDrawer();
  var c = $("sh-coach");
  if (c) c.hidden = true;
  st.mode = "creator";
  st.destination = "creator";
  shellNavSetActive("creator");  // no nav destination matches; clears selection
  var old = $("sh-creator-screen");
  if (old) old.remove();
  var scr = document.createElement("div");
  scr.id = "sh-creator-screen";
  scr.className = "sh-creator-screen";
  scr.setAttribute("role", "region");
  scr.setAttribute("aria-label", "Creator Tools workshop");
  scr.innerHTML =
    '<div class="sh-creator-bar">' +
      '<span class="sh-creator-title">Creator Tools</span>' +
      '<button type="button" class="sh-btn-secondary" id="sh-return-simple">Return to Simple View</button>' +
    "</div>" +
    '<div class="sh-creator-wrap">' +
      '<div class="sh-creator-loading" role="status">Opening the full workshop\u2026</div>' +
      '<iframe id="sh-creator-frame" title="Creator Tools workshop" src="/classic"></iframe>' +
    "</div>";
  shellRootEl().appendChild(scr);
  var fr = $("sh-creator-frame"), done = false;
  fr.addEventListener("load", function () {
    if (done) return; done = true;
    var l = scr.querySelector(".sh-creator-loading");
    if (l) l.style.display = "none";
  });
  // If the frame never loads (offline), the loading text stays as the honest
  // state — role=status, not a spinner that lies.
  $("sh-return-simple").onclick = shellExitCreator;
  document.addEventListener("keydown", shellCreatorKeys);
  $("sh-return-simple").focus();
}
function shellCreatorKeys(e) { if (e.key === "Escape") shellExitCreator(); }
function shellExitCreator() {
  var st = window.CrumbsShell.state;
  if (st.mode !== "creator") return;
  var scr = $("sh-creator-screen");
  if (scr) scr.remove();
  document.removeEventListener("keydown", shellCreatorKeys);
  st.mode = "simple";
  var rt = _creatorReturn || {};
  var dest = (rt.destination && rt.destination !== "creator") ? rt.destination : "build";
  st.destination = dest;
  shellNavSetActive(dest);
  // The canvas iframe was never unloaded: world, map, camera, tool, and
  // material are exactly as left. The drawer helpers skip the canvas rebuild
  // when the frame already exists, so reopening loses nothing.
  if (rt.buildView) shellOpenBuildDrawer(rt.buildView);
  else if (rt.worldView) shellOpenWorldDrawer(rt.worldView);
  _creatorReturn = null;
  if (_creatorReturnFocus && _creatorReturnFocus.focus) {
    try { _creatorReturnFocus.focus(); } catch (e) {}
  }
  _creatorReturnFocus = null;
  shellToast("Back to Simple View.");
}

var SHELL_WORLD_TITLES = { home: "World", map: "World Map", portals: "Portals",
  check: "World Check", rules: "Rules" };
function shellWorldShow(view) {
  _worldView = view;
  var t = $("sh-world-title");
  if (t) t.textContent = SHELL_WORLD_TITLES[view] || "World";
  var back = $("sh-world-back");
  if (back) back.style.visibility = (view === "home") ? "hidden" : "visible";
  var body = $("sh-world-body");
  if (!body) return;
  body.innerHTML = '<div class="sh-build-empty">Loading\u2026</div>';
  body.scrollTop = 0;
  if (view === "home") shellWorldHomeInto(body);
  else if (view === "map") shellWorldMapInto(body);
  else if (view === "portals") shellWorldPortalsInto(body);
  else if (view === "check") shellWorldCheckInto(body);
  else if (view === "rules") shellWorldRulesInto(body);
  else shellWorldHomeInto(body);
}

function shellWorldRow(view, icon, label, sub) {
  return '<button type="button" class="sh-more-item" data-wview="' + view + '">' +
    '<span class="sh-mi" aria-hidden="true">' + icon + "</span>" +
    '<span class="sh-wr-meta"><b>' + esc(label) + "</b><small>" + esc(sub) + "</small></span>" +
    '<span class="sh-go" aria-hidden="true">\u203A</span></button>';
}
function shellWorldWireRows(body) {
  var rows = body.querySelectorAll("[data-wview]");
  for (var i = 0; i < rows.length; i++) (function (r) {
    r.onclick = function () {
      var v = r.getAttribute("data-wview");
      // My Worlds is the full Stage 3 library screen, not a drawer view.
      if (v === "worlds") { shellCloseWorldDrawer(); shellShowWorlds(); return; }
      shellWorldShow(v);
    };
  })(rows[i]);
}

// ---- World Drawer home: status summary + five world-level rows ----
async function shellWorldHomeInto(body) {
  var file = window.CrumbsShell.currentFile, name = friendlyName(file) || "World";
  var saveIco = "\u2026", saveTxt = "Checking save state\u2026", saveCls = "";
  var counts = [];
  try {
    var s = await shellApi("/api/status");
    if (s && s.dirty) { saveIco = "\u270E"; saveTxt = "Unsaved changes"; saveCls = "warn"; }
    else { saveIco = "\u2713"; saveTxt = (s && s.last_save) ? "Saved" : "No changes yet"; saveCls = "ok"; }
  } catch (e) { saveIco = "\u26A0"; saveTxt = "Connection lost \u2014 changes may not be saved"; saveCls = "err"; }
  try {
    var m = await shellApi("/api/maps");
    var n = (m && m.maps) ? m.maps.length : 0;
    counts.push(n === 1 ? "1 world" : n + " worlds");
  } catch (e) {}
  try {
    var p = await shellApi("/api/portals");
    var pn = (p && p.portals) ? Object.keys(p.portals).length : 0;
    counts.push(pn === 1 ? "1 portal" : pn + " portals");
  } catch (e) {}
  body.innerHTML =
    '<div class="sh-world-status">' +
      '<div class="sh-ws-name"></div>' +
      '<div class="sh-ws-line ' + saveCls + '"><span aria-hidden="true">' + saveIco + "</span><span>" + esc(saveTxt) + "</span></div>" +
      (counts.length ? '<div class="sh-ws-line dim"><span>' + esc(counts.join(" \u00B7 ")) + "</span></div>" : "") +
    "</div>" +
    '<button type="button" class="sh-btn-primary sh-world-view" id="sh-w-viewworld">View World</button>' +
    '<div class="sh-build-section-title">This world</div>' +
    shellWorldRow("worlds", "\u25C9", "My Worlds", "All your worlds") +
    shellWorldRow("map", "\uD83D\uDDFA\uFE0F", "World Map", "The map you're standing in") +
    shellWorldRow("portals", "\uD83D\uDEAA", "Portals", "Doorways to other places") +
    shellWorldRow("check", "\u2713", "World Check", "Is everything in order?") +
    shellWorldRow("rules", "\u2699\uFE0F", "Rules", "How this world plays");
  body.querySelector(".sh-ws-name").textContent = name;
  $("sh-w-viewworld").onclick = shellCloseWorldDrawer;
  shellWorldWireRows(body);
}

// ---- World Map: the honest single map. Worlds ARE map files in this
// build — there is no multi-map world object — so this shows the one map
// you're standing in, with its real details.
async function shellWorldMapInto(body) {
  var file = window.CrumbsShell.currentFile, name = friendlyName(file) || "World";
  var info = null;
  try {
    var m = await shellApi("/api/maps");
    var maps = (m && m.maps) || [];
    for (var i = 0; i < maps.length; i++)
      if (maps[i].file === file) { info = maps[i]; break; }
  } catch (e) {}
  if (!info) {
    body.innerHTML = '<div class="sh-build-empty">Couldn\'t load this world\'s details. Check the connection and try again.</div>' +
      '<div class="sh-build-row"><button type="button" class="sh-btn-secondary" id="sh-w-map-retry">Retry</button></div>';
    $("sh-w-map-retry").onclick = function () { shellWorldShow("map"); };
    return;
  }
  var dims = (info.width && info.height) ? info.width + " \u00D7 " + info.height + " tiles" : "Size unknown";
  var mod = "";
  if (info.modified) {
    try { mod = " \u00B7 updated " + new Date(info.modified * 1000).toLocaleDateString([], { month: "short", day: "numeric" }); }
    catch (e) {}
  }
  body.innerHTML =
    '<div class="sh-world-mapcard">' +
      '<img src="/api/map/thumb?file=' + encodeURIComponent(file) + '" alt="Map preview" ' +
        'onerror="this.style.display=\'none\'">' +
      '<div class="sh-wm-meta"><b></b><small>' + esc(dims + mod) + "</small></div>" +
    "</div>" +
    '<p class="sh-build-hint">Each world is a single map \u2014 this is the one you\'re standing in.</p>' +
    '<div class="sh-build-row"><button type="button" class="sh-btn-primary" id="sh-w-map-view">View World</button></div>';
  body.querySelector(".sh-wm-meta b").textContent = name;
  $("sh-w-map-view").onclick = shellCloseWorldDrawer;
}

// ---- Portals: the real portal list for the open map. Adding a portal
// means picking its cell on the map, so that stays in Creator Tools.
async function shellWorldPortalsInto(body) {
  var list = [], failed = false;
  try {
    var p = await shellApi("/api/portals");
    var po = (p && p.portals) || {};
    for (var k in po) list.push(po[k]);
  } catch (e) { failed = true; }
  if (failed) {
    body.innerHTML = '<div class="sh-build-empty">Couldn\'t load portals. Check the connection and try again.</div>' +
      '<div class="sh-build-row"><button type="button" class="sh-btn-secondary" id="sh-w-port-retry">Retry</button></div>';
    $("sh-w-port-retry").onclick = function () { shellWorldShow("portals"); };
    return;
  }
  var h = "";
  if (!list.length) {
    h = '<div class="sh-build-empty">No portals here yet.<br>Portals are doorways you step through to reach pocket maps.</div>';
  } else {
    for (var i = 0; i < list.length; i++) {
      var pt = list[i] || {};
      var tgt = pt.target ? friendlyName(pt.target) : "a pocket map";
      h += '<div class="sh-w-row"><span class="sh-mi" aria-hidden="true">\uD83D\uDEAA</span>' +
        '<span class="sh-wr-meta"><b></b><small>' + esc("to " + tgt + " \u00B7 at (" + pt.x + ", " + pt.y + ")") + "</small></span></div>";
    }
  }
  h += '<div class="sh-build-row"><button type="button" class="sh-btn-secondary" id="sh-w-port-add">Add Portal in Creator Tools</button></div>' +
    '<p class="sh-build-hint">Adding a portal means picking its spot on the map \u2014 that lives in the full workshop for now.</p>';
  body.innerHTML = h;
  var labels = body.querySelectorAll(".sh-w-row .sh-wr-meta b");
  for (var j = 0; j < labels.length && j < list.length; j++)
    labels[j].textContent = list[j].label || "Portal";
  // Stage 8: portal placement is a map-tap flow — it lives in Creator Tools.
  $("sh-w-port-add").onclick = function () { shellEnterCreator(); };
}

// ---- World Check: friendly validation of the OPEN map. /api/validate only
// checks the currently open map, so the UI says so honestly. Categories
// (Errors/Warnings) appear only when the data has them.
var SHELL_CHECK_KINDS = {
  bad_layers: { sev: "error", title: "The map's data is damaged",
    why: "The game can't read a map whose layers are the wrong shape.",
    next: "Re-save the map to repair it." },
  no_spawn: { sev: "error", title: "No starting point",
    why: "The hero needs a walkable tile to appear on when you press Play.",
    next: "Paint a walkable tile, then set it as the spawn in Creator Tools." },
  unreachable: { sev: "warn", title: "{n} floor tiles can't be reached",
    why: "Those parts of the world are cut off from the starting point.",
    next: "Connect them with walkable tiles, or paint over them." },
  bad_tile: { sev: "error", title: "{n} tiles the game doesn't recognize",
    why: "Those cells can't be drawn.",
    next: "Repaint them with tiles from the palette." }
};
function shellWorldCheckInto(body) {
  var name = friendlyName(window.CrumbsShell.currentFile) || "this world";
  body.innerHTML =
    '<p class="sh-build-hint" style="margin-top:0">Checks <b></b>\u2019s open map for problems \u2014 a missing start, cut-off areas, broken tiles.</p>' +
    '<div class="sh-build-row" style="margin-top:12px"><button type="button" class="sh-btn-primary" id="sh-w-check-run">Run World Check</button></div>' +
    '<div id="sh-w-check-out" style="margin-top:12px"></div>';
  body.querySelector(".sh-build-hint b").textContent = name;
  $("sh-w-check-run").onclick = function () { shellWorldCheckRun(); };
}
async function shellWorldCheckRun() {
  var out = $("sh-w-check-out");
  if (!out) return;
  out.innerHTML = '<div class="sh-build-empty">Checking\u2026</div>';
  var issues = null;
  try {
    // NOTE: /api/validate is POST-only on the server (do_POST). A GET 404s
    // with a JSON body, which would falsely render as "clean" — always POST.
    var r = await shellApi("/api/validate", {});
    issues = (r && r.ok && r.issues) || [];
  } catch (e) {
    out.innerHTML = '<div class="sh-build-empty">Couldn\'t run the check. Check the connection and try again.</div>';
    return;
  }
  if (!issues.length) {
    out.innerHTML = '<div class="sh-check-clean"><span aria-hidden="true">\u2713</span><span>Your world is ready for this check.</span></div>';
    return;
  }
  var errs = [], warns = [];
  for (var i = 0; i < issues.length; i++) {
    var k = SHELL_CHECK_KINDS[issues[i].kind] ||
      { sev: "warn", title: issues[i].msg || "Something needs attention",
        why: "", next: "Open Creator Tools for details." };
    var nm = (issues[i].msg || "").match(/(\d[\d,]*)/);
    var title = k.title.replace("{n}", nm ? nm[1] : "?");
    var h = '<div class="sh-check-item ' + (k.sev === "error" ? "error" : "warn") + '">' +
      '<span class="sh-ci-ico" aria-hidden="true">' + (k.sev === "error" ? "\u26A0" : "\u2139") + "</span>" +
      '<div><b></b>' +
      (k.why ? "<p>Why it matters: " + esc(k.why) + "</p>" : "") +
      "<p>Next step: " + esc(k.next) + "</p></div></div>";
    (k.sev === "error" ? errs : warns).push({ h: h, t: title });
  }
  var html = "";
  if (errs.length) html += '<div class="sh-build-section-title">Errors</div>' + errs.map(function (e) { return e.h; }).join("");
  if (warns.length) html += '<div class="sh-build-section-title">Warnings</div>' + warns.map(function (e) { return e.h; }).join("");
  out.innerHTML = html;
  var bs = out.querySelectorAll(".sh-check-item b"), all = errs.concat(warns);
  for (var j = 0; j < bs.length && j < all.length; j++) bs[j].textContent = all[j].t;
}

// ---- Rules: the real per-map game rules, simplified. Editing stays in
// Creator Tools (Stage 8 gateway).
async function shellWorldRulesInto(body) {
  var rules = null, grules = [];
  try {
    var r = await shellApi("/api/rules");
    if (r && r.ok) rules = r.rules || {};
  } catch (e) {}
  try {
    var g = await shellApi("/api/game-rules");
    if (g && g.ok && g.rules) grules = g.rules;
  } catch (e) {}
  if (!rules && !grules.length) {
    body.innerHTML = '<div class="sh-build-empty">Couldn\'t load the rules. Check the connection and try again.</div>' +
      '<div class="sh-build-row"><button type="button" class="sh-btn-secondary" id="sh-w-rules-retry">Retry</button></div>';
    $("sh-w-rules-retry").onclick = function () { shellWorldShow("rules"); };
    return;
  }
  var rows = [];
  if (rules) {
    var wm = rules.walk_ms;
    rows.push(["\uD83D\uDEB6", "Walk speed",
      wm === 90 ? "Fast" : wm === 220 ? "Slow" : wm === 140 ? "Normal" : wm + "ms per step"]);
    rows.push(["\uD83C\uDF0A", "Water slowdown", "\u00D7" + rules.swim_mult + " slower in water"]);
    rows.push(["\uD83D\uDC7B", "Walk through walls", rules.ghost ? "On" : "Off"]);
    rows.push(["\uD83D\uDCF1", "On-screen controls in Play", rules.touch ? "On" : "Off"]);
    var hn = (rules.hero_tiles || []).length;
    rows.push(["\uD83E\uDDD1", "Hero", hn ? (hn === 1 ? "1 chosen" : hn + " chosen") : "None chosen yet"]);
  }
  var kinds = {};
  for (var i = 0; i < grules.length; i++) kinds[grules[i].kind] = (kinds[grules[i].kind] || 0) + 1;
  var kNames = { goal: "Goals", hazard: "Hazards", keydoor: "Keys & doors", message: "Messages" };
  for (var k in kNames)
    if (kinds[k]) rows.push(["\uD83C\uDFAF", kNames[k], kinds[k] + " active"]);
  var h = '<div class="sh-build-section-title">How this world plays</div>';
  for (var j = 0; j < rows.length; j++) {
    h += '<div class="sh-w-row"><span class="sh-mi" aria-hidden="true">' + rows[j][0] + "</span>" +
      '<span class="sh-wr-meta"><b>' + esc(rows[j][1]) + "</b><small>" + esc(rows[j][2]) + "</small></span></div>";
  }
  h += '<div class="sh-build-row"><button type="button" class="sh-btn-secondary" id="sh-w-rules-edit">Change in Creator Tools</button></div>' +
    '<p class="sh-build-hint">Rule editing lives in the full workshop for now.</p>';
  body.innerHTML = h;
  // Stage 8: rule editing is a workshop flow — it lives in Creator Tools.
  $("sh-w-rules-edit").onclick = function () { shellEnterCreator(); };
}

// ---- Stage 2: boot ----
// The shell owns boot when the server enables it. Classic init() below is
// untouched; /classic always boots the classic HUD.
async function shellBoot() {
  document.addEventListener("keydown", shellGlobalKeys);
  document.documentElement.setAttribute("data-shell-mode", "simple");
  var spl = document.getElementById("splash");
  // Keep the splash visible long enough for the shield and title to register (1.6s +
  // fade) before the shell paints over it — no more flash-then-overwrite.
  var _splashWait = Math.max(0, 1600 - (Date.now() - _splashT0));
  if (_splashWait > 0) await new Promise(function (r) { setTimeout(r, _splashWait); });
  if (spl) spl.classList.add("gone");  // classic splash must not cover the shell
  await new Promise(function (r) { setTimeout(r, 500); });  // let the fade finish
  shellLoadPrefs();
  shellApplyPrefs();
  shellLoadingScreen("Opening Crumbs World\u2026");
  var me = null;
  try {
    me = await api("/api/auth/me");
  } catch (e) {
    shellErrorScreen("Can't reach the server",
      "Nothing you've made is at risk \u2014 the server just isn't answering right now.",
      "Try again", shellBoot);
    return;
  }
  PUBLIC_MODE = !!me.public_mode;
  var loggedIn = !!(me.logged_in && me.username);
  if (loggedIn) {
    ME = { username: me.username, is_owner: me.is_owner, world: me.world || "private",
           email: me.email || "", totp_enabled: !!me.totp_enabled };
    updateUserMenu();
  }
  // Local (non-public) mode has no login — same as the classic boot path.
  if (loggedIn || !PUBLIC_MODE) {
    if (window.CrumbsShell.prefs.welcomeCompleted) shellShowHome();
    else shellShowWelcome();
  } else {
    shellShowAccount();
  }
}

(async function init() {
  try {
    // v5.61 tester shell: when enabled, the shell owns boot; the classic
    // HUD below is untouched and reachable at /classic.
    if (window.CRUMBS_TESTER_SHELL) { shellBoot(); return; }
    // v5.61 Stage 4: shell-frame trim — /classic?shellframe=1 hides the
    // workshop chrome for the shell's Canvas Home iframe. Additive only;
    // the default classic boot is unchanged.
    try {
      if (new URLSearchParams(location.search).get("shellframe") === "1")
        document.documentElement.dataset.shellframe = "1";
    } catch (e) {}
    // v5.61 Stage 5: shell placement feedback + pulse. Additive and
    // shellframe-only: the shell drawer (parent page) arms tools through this
    // frame; these hooks let it confirm placements and pulse the touch point.
    // Never fires in the classic HUD (dataset guard). Defined here so it is
    // available before any stroke/placement can complete.
    window.shellNotifyPlaced = function (kind, info) {
      try {
        if (document.documentElement.dataset.shellframe !== "1") return;
        info = info || {};
        var x = (typeof lastTouchX === "number") ? lastTouchX : window.innerWidth / 2;
        var y = (typeof lastTouchY === "number") ? lastTouchY : window.innerHeight / 2;
        var d = document.createElement("div");
        d.className = "shell-pulse"; d.setAttribute("aria-hidden", "true");
        d.style.left = (x - 26) + "px"; d.style.top = (y - 26) + "px";
        document.body.appendChild(d);
        setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 700);
        if (window.parent && window.parent !== window &&
            typeof window.parent.shellPlacedFeedback === "function")
          window.parent.shellPlacedFeedback(kind, info);
      } catch (e) {}
    };
    // v5.61 Stage 5: shell tool bridge. The classic tool state uses `let`
    // bindings, which do NOT become window properties — so the parent shell
    // cannot set them via frame.itemPlace = x (that would only shadow).
    // These functions run in classic scope and touch the real bindings.
    // selectTile/setBrushTool/doUndo/doRedo are function declarations, so
    // the parent can call them directly; the lets need these setters.
    window.shellToolState = function () {
      try { return { itemPlace: itemPlace, npcPlace: npcPlace, selTile: selTile, brushTool: brushTool }; }
      catch (e) { return null; }
    };
    window.shellArmItem = function (id) {
      try {
        itemPlace = id; npcPlace = false;
        if (typeof syncNpcPlaceBtn === "function") syncNpcPlaceBtn();
      } catch (e) {}
    };
    window.shellArmNpc = function (on, tid) {
      try {
        if (tid != null && typeof selectTile === "function") selectTile(tid);
        npcPlace = !!on; if (on) itemPlace = null;
        if (typeof syncNpcPlaceBtn === "function") syncNpcPlaceBtn();
      } catch (e) {}
    };
    window.shellDisarmTools = function () {
      try {
        itemPlace = null; npcPlace = false;
        if (typeof syncNpcPlaceBtn === "function") syncNpcPlaceBtn();
      } catch (e) {}
    };
    // v5.61 Stage 7: shell play bridge. The parent shell frames the real
    // classic play mode (togglePlay) — no duplication. dirtyFlag is the
    // server-truth save state (pollStatus); doSave is the real save path.
    window.shellPlayState = function () {
      try { return !!playMode; } catch (e) { return false; }
    };
    window.shellDirtyState = function () {
      try { return !!dirtyFlag; } catch (e) { return false; }
    };
    window.shellStartPlay = async function () {
      try { if (!playMode) await togglePlay(); return !!playMode; }
      catch (e) { return false; }
    };
    window.shellStopPlay = async function () {
      try { if (playMode) await togglePlay(); return !playMode; }
      catch (e) { return false; }
    };
    window.shellDoSave = async function () {
      try { await doSave(); return true; } catch (e) { return false; }
    };
    // v5.27: public mode parks on the login overlay until the user logs
    // in; local mode skips the gate and boots straight in.
    if (!(await authGate())) return;
    melodyInit();  // v5.28: Melody dock — fire-and-forget, never blocks boot
    splashStep(6, "Waking the server\u2026");
    setAnimMode(animMode);   // v5.37: restore the animator's last mode
    const b = await api("/api/biomes");
    b.biomes.forEach(x => {
      const o = document.createElement("option");
      o.value = x.id; o.textContent = x.name; $("biome").appendChild(o);
    });
    splashStep(16, "Loading biomes\u2026");
    $("biome").value = "dungeon";
    // v5.16: named generation recipes — same seed, same map
    try {
      const gp = await api("/api/generation-presets");
      (gp.presets || []).forEach(x => {
        const o = document.createElement("option");
        o.value = x.id; o.textContent = x.label; o.title = x.blurb || "";
        o.dataset.biome = x.biome;
        $("gen-preset").appendChild(o);
      });
      $("gen-preset").onchange = () => {
        const sel = $("gen-preset").selectedOptions[0];
        if (sel && sel.dataset.biome) $("biome").value = sel.dataset.biome;
      };
    } catch (e) {}
    // v5.29: the portal sheet mirrors the main biome/preset picks
    $("portal-biome").innerHTML = $("biome").innerHTML;
    $("portal-preset").innerHTML = $("gen-preset").innerHTML;
    $("portal-biome").value = "dungeon";
    splashStep(28, "Loading recipes\u2026");
    await loadTaxonomy();   // v5.29: the server's one routing table (Law 15)
    loadTileTraits();       // v5.35: Phase 2 — per-tile-type traits (async, no block)
    initPanelSystem();        // v5.50: modules + renderers (layout is a setting now)
    initSemDock();          // v5.46: the meaning-painting dock (wiring only)
    try { await loadSemantic(); } catch (e) {}   // pools + rules + seed
    const p = await api("/api/palette");
    palette = melodyLockTiles(p.tiles);   // v5.61: exclusivity lock
    splashStep(42, "Loading tiles\u2026");
    const s = await api("/api/sprites");
    spriteTiles = melodyLockTiles(s.tiles);   // v5.61: exclusivity lock
    spriteTiles.forEach(t => {
      const im = new Image();
      im.onload = () => { markBaseDirty(); render(); renderSelCard(); };   // v5.1: card thumb too; v5.3: invalidate cached base
      im.onerror = () => { thumbFailed[t.id] = true; };   // v5.25: honest placeholder instead of blank
      im.src = "/api/thumb/" + t.id;
      thumbImg[t.id] = im;
    });
    splashStep(56, "Loading sprites\u2026");
    resolveHero();   // v4.8: saved PC pick wins, else the /hero/i name-guess
    splashStep(68, "Loading your tiles\u2026");
    await loadCustomTiles();      // v3.0: imported tiles before first render
    // v5.2: strip search — filters the palette as he types
    $("strip-search").addEventListener("input", e => { stripQuery = e.target.value; buildCustomTiles(); });
    // v5.23.2: the virtualized pack window follows the sheet's vertical
    // scroll now (v5.47: the palette is a grid in the bottom sheet, not a
    // sideways strip in the left tray)
    let packScrollQ = false;
    $("sheet-body").addEventListener("scroll", () => {
      if (packScrollQ || !packWin) return;
      packScrollQ = true;
      requestAnimationFrame(() => { packScrollQ = false; paintPackWindow(); });
    }, { passive: true });
    await loadPatrols();          // v3.4: patrol routes back
    await loadTraits();           // v4.0: nature traits before first render
    await loadNames();            // v5.1: per-instance names before first render
    await loadNatural();          // v5.0: the seed's ground for the eraser
    document.querySelector('#collide-palette .sw[data-cv="1"]').classList.add("sel");
    // v3.1: theme selector — the palette follows the map's theme
    ["dungeon", ...BIOME_ORDER.filter(b => b !== "dungeon"), "core"].forEach(th => {
      const o = document.createElement("option");
      o.value = th; o.textContent = th; $("theme-sel").appendChild(o);
    });
    $("theme-sel").value = currentTheme;
    $("theme-sel").onchange = e => {
      currentTheme = e.target.value;
      markBaseDirty();   // v5.41: theme recolors every tile
      if (layer === "tiles" || layer === "colors") { selTile = defaultBrush(layer); selByLayer[layer] = selTile; }
      buildPalette();
    };
    selTile = defaultBrush(layer); selByLayer[layer] = selTile;   // v3.1: first dungeon color, not tile #0
    buildPalette();
    await restoreLastMap();   // v5.47.2: this player's last map comes back (miss → default)
    setFile(currentFile);
    await refresh();
    refreshBudget();          // v5.47.2: the strip is always visible — fill it at boot
    await refreshRules();   // v4.3: RULES.touch known before first D-pad sync
    applyUiClean(); syncMenuDpad();
    loadUiPrefs(); applyUiClean(); applyPanelPrefs();   // v5.29: per-player UI prefs (ME known now)
    pollStatus();
    setInterval(pollStatus, 10000);
    splashStep(92, "Painting the map\u2026");
    // v5.17: splash out once boot really finished, then the first-run tour (once ever)
    splashDone();
    maybeHintPageZoom();   // v5.51.2: catch a zoomed browser on the way in
    // v5.21: one quiet update check per session — a gold dot on File, one
    // toast, no nagging. Failures (offline, asleep server) stay silent.
    // v5.21.8: also re-checks hourly while the page is open, so updates
    // "push" themselves to you instead of waiting for a manual check.
    let _lastNotifiedVer = null;
    // v5.22.7: fallback — a new editor.html served by an older server
    // (pulled but not restarted yet) leaks the raw %%CRUMBS_VERSION%%
    // placeholder onto the banner/splash. Patch it client-side from the
    // check's "current" — the running server's version, which is honest.
    function patchVersionPlaceholder(ver) {
      if (!ver) return;
      document.querySelectorAll("#title small, .splash-sub, .menu-ver .ver-num").forEach(el => {
        if (el.textContent.includes("%%CRUMBS_VERSION%%"))
          el.textContent = el.textContent.replace(/%%CRUMBS_VERSION%%/g, ver);
      });
    }
    async function quietUpdateCheck() {
      try {
        const r = await api("/api/update/check");
        syncRollback(r);
        if (r && r.ok) {
          patchVersionPlaceholder(r.current);
          const updateButton = $("menu-update");
          if (updateButton) updateButton.classList.toggle("update-ready", !!r.available || !!_serverReloadVersion);
          // v5.22.8: update pill — version always visible, dot says the state.
          setPill("update", r.available ? "gold" : "g", "v" + r.current,
            r.available ? "v" + r.latest + " is ready \u2014 tap for updates"
                        : "v" + r.current + " \u2014 up to date \u2014 tap to check");
        } else {
          setPill("update", "r", "v?", "update check failed \u2014 tap to retry");
        }
        if (r && r.ok && r.available && r.latest !== _lastNotifiedVer) {
          _lastNotifiedVer = r.latest;
          const isRepair = r.repair && r.missing_files && r.missing_files.length;
          const dotTip = isRepair ? "missing files — repair available"
                                  : "v" + escHtml(r.latest) + " is ready";
          const toastMsg = isRepair ? "missing app files — File \u2192 Check for updates to repair"
                                    : "v" + r.latest + " is ready \u2014 open File \u2192 Check for updates";
          const fb = document.querySelector('.mtop[data-menu="m-file"]');
          if (fb && !fb.querySelector(".upd-dot")) {
            fb.insertAdjacentHTML("beforeend", ' <span class="upd-dot" title="' + dotTip + '">&#9679;</span>');
            fb.title = isRepair ? "missing files \u2014 File \u2192 Check for updates to repair"
                                : "v" + r.latest + " is ready \u2014 File \u2192 Check for updates";
          }
          toast(toastMsg);
        }
      } catch (e) { /* stay silent */ }
    }
    setTimeout(quietUpdateCheck, 4000);
    setInterval(quietUpdateCheck, 60 * 60 * 1000);
    if (!localStorage.crumbs_tour) {
      localStorage.crumbs_tour = "1";
      const steps = [
        "Welcome to Crumbs World \u2014 pick a tile from the left tray.",
        "Stamp is the hero brush: drag to stamp, lift to commit. Two fingers pan & zoom.",
        "Hold still ~half a second for actions (pick, inspect, undo). \u2022\u2022\u2022 holds the rest.",
        "Menu \u2192 Generate builds a whole map from a seed.",
        "Hit \u25b6 Play to walk it. Rules, items & folks now live in the Tools tray."
      ];
      steps.forEach((s, i) => setTimeout(() => toast(s), 1800 + i * 2600));
    }
// ---- v5.12: Melody's workshop ------------------------------------------------
// She designs missions from presets + a short questionnaire, builds the
// enemy flows the difficulty calls for, and playtests every objective.
const MELODY_HELLOS = [
  "Hey builder 💜 — pick a mission preset below, or tap “New mission” and answer my little questionnaire. I'll design it, build the challengers, and playtest it myself.",
  "Welcome to my workshop! Missions, goals, playtests — I keep the flows running. What are we building today?",
  "Got a dungeon that needs a purpose? Give me the goal, the difficulty, the reward — I'll handle the board.",
];
function melodySay(t) { $("melody-says").textContent = t; }
// v5.33: workshop entry moved here from the old Build menu — the dock is
// Melody's single entry point now.
$("melody-workshop").onclick = () => { toggleOverlay("sheet-melody"); openMelody(); };

async function openMelody() {
  try {  // v5.50.3: fire-and-forget caller — never leak a rejection
  melodySay(MELODY_HELLOS[Math.floor(Math.random() * MELODY_HELLOS.length)]);
  const r = await api("/api/missions/presets");
  if (r.ok) { melodyPresets = r.presets || []; melodyDiffs = r.difficulties || []; }
  $("melody-presets").hidden = true; $("melody-form").hidden = true;
  $("melody-new").hidden = false; melodyPick = null;
  await loadMelodyMissions();
  await loadMelodyTasks();
  } catch (e) { toast("workshop hit a snag — " + (e && e.message || e)); }
}
async function loadMelodyTasks() {
  const box = $("melody-tasks");
  const r = await api("/api/melody/tasks");
  if (!r.ok) throw new Error(r.error || "couldn't load tasks");
  const tasks = Array.isArray(r.tasks) ? r.tasks : [];
  if (!tasks.length) {
    box.innerHTML = '<div class="melody-empty">No saved tasks yet. Add one here or ask me to track a repair/build.</div>';
    return;
  }
  box.innerHTML = tasks.slice().reverse().map(t => {
    const attempts = Array.isArray(t.attempts) ? t.attempts : [];
    const last = attempts[attempts.length - 1];
    const note = last
      ? `${attempts.length} logged attempt(s) · latest: ${esc(last.approach || "")} — ${esc(last.outcome || "")}`
      : (t.details ? esc(t.details) : "No attempts logged yet");
    const done = t.status === "done";
    return `<div class="mrow${done ? "" : " on"}">
      <div class="mrow-main"><b>${esc(t.title || "Untitled task")}</b>
        <span class="mrow-sub">${esc(t.kind || "general")} · ${esc(t.status || "open")} · ${note}</span>
      </div>
      <button data-task-id="${esc(t.id || "")}" data-task-status="${done ? "open" : "done"}">${done ? "Reopen" : "Done"}</button>
    </div>`;
  }).join("");
  box.querySelectorAll("button[data-task-id]").forEach(b => {
    b.onclick = async () => {
      b.disabled = true;
      try {
        const saved = await api("/api/melody/tasks", {
          action: "status", task_id: b.dataset.taskId,
          status: b.dataset.taskStatus
        });
        if (!saved.ok) throw new Error(saved.error || "couldn't update task");
        await loadMelodyTasks();
      } catch (e) {
        b.disabled = false;
        toast("task update hit a snag — " + (e && e.message || e));
      }
    };
  });
}
async function createMelodyTask() {
  const title = $("melody-task-title").value.trim();
  if (!title) { toast("Give the task a short title first."); return; }
  const button = $("melody-task-add");
  button.disabled = true;
  try {
    const r = await api("/api/melody/tasks", {
      action: "create", title,
      details: $("melody-task-details").value.trim(),
      kind: $("melody-task-kind").value
    });
    if (!r.ok) throw new Error(r.error || "couldn't save task");
    $("melody-task-title").value = "";
    $("melody-task-details").value = "";
    await loadMelodyTasks();
    toast("task saved");
  } catch (e) {
    toast("task save hit a snag — " + (e && e.message || e));
  } finally {
    button.disabled = false;
  }
}
$("melody-task-add").onclick = createMelodyTask;
$("melody-task-title").onkeydown = e => {
  if (e.key === "Enter") createMelodyTask();
};
// ---- v5.61: Melody's designer — keyword prompt to build -------------------
// She was always meant to be a designer and player, not just a suggester.
// v1 uses keyword matching; full NLP is out of scope.
const MELODY_DESIGN_KEYWORDS = {
  // rooms: keyword -> style
  "tavern": "tavern", "inn": "tavern", "bar": "tavern", "pub": "tavern",
  "dungeon": "dungeon", "cell": "dungeon", "prison": "dungeon",
  "bedroom": "bedroom", "bed": "bedroom", "sleep": "bedroom",
  "shop": "shop", "store": "shop", "market": "shop",
  "chapel": "chapel", "church": "chapel", "temple": "chapel", "shrine": "chapel",
  "library": "library", "books": "library", "study": "library",
  // populate: keyword -> entity types
  "forest": {trees: true, animals: true},
  "trees": {trees: true},
  "animals": {animals: true}, "wildlife": {animals: true},
  "creatures": {creatures: true}, "monsters": {creatures: true},
  "village": {characters: true}, "people": {characters: true},
  "characters": {characters: true},
};
function melodyDesignStatus(msg, isErr) {
  const el = $("melody-design-status");
  el.textContent = msg;
  el.style.color = isErr ? "#ff8888" : "";
}
// v5.61: get viewport center in tile coords for placement
function melodyDesignCenter() {
  // Use the map center if viewport math isn't available
  try {
    if (typeof viewX !== "undefined" && typeof viewY !== "undefined" &&
        typeof viewW !== "undefined" && typeof viewH !== "undefined") {
      return [Math.floor(viewX + viewW / 2), Math.floor(viewY + viewH / 2)];
    }
  } catch (e) {}
  return [Math.floor(W / 2), Math.floor(H / 2)];
}
$("melody-design-build").onclick = async () => {
  const prompt = $("melody-design-prompt").value.trim().toLowerCase();
  if (!prompt) { melodyDesignStatus("Tell me what to build.", true); return; }
  melodyDesignStatus("Melody is building…");
  const [cx, cy] = melodyDesignCenter();
  try {
    // v5.61: check for room keywords first
    let roomStyle = null;
    for (const [kw, style] of Object.entries(MELODY_DESIGN_KEYWORDS)) {
      if (typeof style === "string" && prompt.includes(kw)) {
        roomStyle = style;
        break;
      }
    }
    if (roomStyle) {
      // v5.61: build a 9x9 room centered on viewport
      const w = 9, h = 9;
      const x = Math.max(0, cx - Math.floor(w / 2));
      const y = Math.max(0, cy - Math.floor(h / 2));
      const r = await api("/api/melody/design/room", {
        x, y, width: w, height: h, style: roomStyle,
      });
      if (!r.ok) throw new Error(r.error || "build failed");
      melodyDesignStatus(`Built ${roomStyle} (${r.placed} tiles).`);
      await refresh();
      toast(`Melody built a ${roomStyle}`);
      return;
    }
    // v5.61: check for populate keywords
    let types = null;
    for (const [kw, t] of Object.entries(MELODY_DESIGN_KEYWORDS)) {
      if (typeof t === "object" && prompt.includes(kw)) {
        types = t;
        break;
      }
    }
    if (types) {
      const r = await api("/api/melody/design/populate", {
        x: cx, y: cy, radius: 12, types,
      });
      if (!r.ok) throw new Error(r.error || "populate failed");
      melodyDesignStatus(`Placed ${r.trees} trees, ${r.movers} movers.`);
      await refresh();
      toast("Melody populated the area");
      return;
    }
    melodyDesignStatus(
      "Try: tavern, dungeon, bedroom, shop, chapel, library, forest, village…",
      true);
  } catch (e) {
    melodyDesignStatus("Build failed: " + e.message, true);
  }
};
$("melody-design-prompt").onkeydown = e => {
  if (e.key === "Enter") $("melody-design-build").click();
};
function diffLabel(n) {
  const d = melodyDiffs.find(d => d.n === n);
  return d ? `${d.label} — ${d.hazards} hazard patrol${d.hazards === 1 ? "" : "s"}` : "";
}
async function loadMelodyMissions() {
  const r = await api("/api/missions");
  const box = $("melody-missions");
  const ms = (r.ok && r.missions) || [];
  if (!ms.length) {
    box.innerHTML = `<div class="melody-empty">no missions yet — start one below and I'll build it</div>`;
    return;
  }
  box.innerHTML = ms.map(m => {
    const p = melodyPresets.find(p => p.id === m.preset);
    const d = melodyDiffs.find(d => d.n === m.difficulty);
    const record = m.best_medal
      ? ` · best ${esc(m.best_medal)}${Number.isInteger(m.best_steps) ? ` · ${esc(m.best_steps)} steps` : ""}`
      : "";
    return `<div class="mrow${m.active ? " on" : ""}">
      <div class="mrow-main"><b>${esc(m.name)}</b>
        <span class="mrow-sub">${p ? p.label : m.preset} · ${"★".repeat(m.difficulty)}${d ? " " + d.label : ""}${m.won ? " · 🏆 won" : ""}${record}</span>
      </div>
      <button data-act="apply" data-id="${m.id}" title="Melody builds the enemy flows and playtests">Build</button>
      <button data-act="del" data-id="${m.id}" class="ghost" title="Delete">✕</button>
    </div>`;
  }).join("");
  box.querySelectorAll("button").forEach(b => b.onclick = () => {
    const id = +b.dataset.id;
    if (b.dataset.act === "apply") applyMission(id); else deleteMission(id);
  });
}
$("melody-new").onclick = () => {
  const box = $("melody-presets");
  box.hidden = false; $("melody-new").hidden = true;
  box.innerHTML = `<div class="tray-head">Pick a starting point</div>` +
    melodyPresets.map(p => `<button class="mpreset" data-id="${p.id}"><b>${esc(p.label)}</b><span>${esc(p.hint)}</span></button>`).join("");
  box.querySelectorAll(".mpreset").forEach(b => b.onclick = () => showMissionForm(b.dataset.id));
};
function targetPickerHtml(kind) {
  const multi = kind === "targets";
  const label = multi ? "Waypoints (tap 2–4)"
    : kind === "cache" ? "Hidden cache (only the builder sees its location)" : "Goal";
  return `<div class="mlab">${label}<div class="row2">
    <button id="mf-pick-${kind}">📍 Tap map${multi ? " to add" : ""}</button>
    <button id="mf-suggest-${kind}" class="ghost">✨ Melody picks</button>
    ${multi ? `<button id="mf-clear-${kind}" class="ghost">Clear</button>` : ""}
  </div><div id="mf-targetlab-${kind}" class="tray-hint">none yet</div></div>`;
}
function updateTargetLab(kind) {
  const lab = $(`mf-targetlab-${kind}`);
  if (!lab || !melodyForm) return;
  if (kind === "targets" && melodyForm.targets.length) {
    lab.textContent = `waypoints: ${melodyForm.targets.map(t => `(${t[0]},${t[1]})`).join(" ")}`;
  } else {
    const point = melodyForm[kind];
    lab.textContent = point ? `${kind === "cache" ? "hidden cache" : "goal"} set`
      : (kind === "cache" ? "not set — hidden from players" : "none yet");
  }
}
function showMissionForm(pid) {
  const p = melodyPresets.find(p => p.id === pid);
  if (!p) return;
  melodyForm = { preset: pid, name: "", difficulty: 2,
                 reward: pid === "treasure" ? "25 gold" : "",
                 target: null, cache: null, targets: [], what: "wood",
                 count: 5, ticks: 90, speed_goal: 120 };
  const f = $("melody-form");
  f.hidden = false; $("melody-presets").hidden = true;
  let h = `<div class="tray-head">${esc(p.label)} <span class="tray-hint">${esc(p.hint)}</span></div>`;
  h += `<label class="mlab">Mission name<input id="mf-name" type="text" maxlength="32" placeholder="${esc(p.label)}"></label>`;
  h += `<div class="mlab">Difficulty<div id="mf-diff" class="seg">` +
       melodyDiffs.map(d => `<button data-n="${d.n}" class="${d.n === 2 ? "on" : ""}">${d.n}★</button>`).join("") +
       `</div><div id="mf-difflab" class="tray-hint">${diffLabel(2)}</div></div>`;
  if (p.fields.includes("target")) h += targetPickerHtml("target");
  if (p.fields.includes("cache")) h += targetPickerHtml("cache");
  if (p.fields.includes("targets")) h += targetPickerHtml("targets");
  if (p.fields.includes("what"))
    h += `<div class="mlab">Gather<div id="mf-what" class="seg"><button data-w="wood" class="on">🪵 wood</button><button data-w="food">🍎 food</button></div></div>
          <label class="mlab">How many<input id="mf-count" type="number" value="5" min="1" max="20"></label>`;
  if (p.fields.includes("ticks"))
    h += `<label class="mlab">Ticks<input id="mf-ticks" type="number" value="${pid === "timed" ? 120 : 90}" min="20" max="600"></label>`;
  if (p.fields.includes("speed_goal"))
    h += `<label class="mlab">Steps for a speed medal<input id="mf-speed-goal" type="number" value="120" min="20" max="600"></label>`;
  h += `<label class="mlab">Reward<input id="mf-reward" type="text" maxlength="48" value="${esc(melodyForm.reward)}" placeholder="e.g. 100 gold stars"></label>`;
  h += `<div class="row2"><button id="mf-create">✨ Create mission</button><button id="mf-cancel" class="ghost">Cancel</button></div>`;
  f.innerHTML = h;
  $("mf-name").oninput = e => melodyForm.name = e.target.value;
  $("mf-reward").oninput = e => melodyForm.reward = e.target.value;
  $("mf-diff").querySelectorAll("button").forEach(b => b.onclick = () => {
    $("mf-diff").querySelectorAll("button").forEach(x => x.classList.remove("on"));
    b.classList.add("on");
    melodyForm.difficulty = +b.dataset.n;
    $("mf-difflab").textContent = diffLabel(melodyForm.difficulty);
  });
  const what = $("mf-what");
  if (what) what.querySelectorAll("button").forEach(b => b.onclick = () => {
    what.querySelectorAll("button").forEach(x => x.classList.remove("on"));
    b.classList.add("on"); melodyForm.what = b.dataset.w;
  });
  const cnt = $("mf-count");
  if (cnt) cnt.oninput = e => melodyForm.count = Math.max(1, Math.min(20, +e.target.value || 5));
  const tks = $("mf-ticks");
  if (tks) tks.oninput = e => melodyForm.ticks = Math.max(20, Math.min(600, +e.target.value || 90));
  ["target", "cache", "targets"].forEach(kind => {
    if (!p.fields.includes(kind)) return;
    const pk = $(`mf-pick-${kind}`);
    pk.onclick = () => {
      melodyPick = kind === "targets" ? "waypoint" : kind;
      toast(kind === "cache" ? "tap the map to hide the cache"
        : kind === "targets" ? "tap the map to add a waypoint"
        : "tap the map to set the goal");
    };
    const sg = $(`mf-suggest-${kind}`);
    sg.onclick = async () => {
      const r = await api("/api/missions/suggest-target", {
        n: kind === "targets" ? 3 : 1,
      });
      const tg = (r.ok && r.targets) || [];
      if (!tg.length) { toast("no good spots — the map might be all walls"); return; }
      if (kind === "targets") melodyForm.targets = tg.slice(0, 4);
      else melodyForm[kind] = tg[0];
      updateTargetLab(kind);
      melodySay(kind === "cache"
        ? "I picked a secret spot; only the builder can see where it is."
        : "Picked a good spot — tap Create when you're ready.");
    };
    const cl = $(`mf-clear-${kind}`);
    if (cl) cl.onclick = () => { melodyForm.targets = []; updateTargetLab(kind); };
  });
  const speedGoal = $("mf-speed-goal");
  if (speedGoal) speedGoal.oninput = e => {
    melodyForm.speed_goal = Math.max(20, Math.min(600, +e.target.value || 120));
  };
  $("mf-cancel").onclick = () => { f.hidden = true; $("melody-new").hidden = false; melodyForm = null; melodyPick = null; };
  $("mf-create").onclick = createMission;
}
function melodyPickTap(cell) {
  if (!melodyForm) { melodyPick = null; return; }
  if (melodyPick === "target" || melodyPick === "cache") {
    melodyForm[melodyPick] = [cell.x, cell.y];
    updateTargetLab(melodyPick);
  } else if (melodyPick === "waypoint") {
    if (melodyForm.targets.length >= 4) { toast("4 waypoints max"); return; }
    melodyForm.targets.push([cell.x, cell.y]);
    updateTargetLab("targets");
  }
  melodyPick = null;
  toast("marked ✓");
}
async function createMission() {
  try {  // v5.50.3: honest toast instead of a mystery rejection
  const f = melodyForm, p = melodyPresets.find(p => p.id === f.preset);
  const answers = { name: f.name, difficulty: f.difficulty, reward: f.reward };
  if (p.fields.includes("target")) {
    if (!f.target) { toast("pick a target first 📍"); return; }
    answers.target = f.target;
  }
  if (p.fields.includes("cache")) {
    if (!f.cache) { toast("pick a hidden cache location first 📍"); return; }
    answers.cache = f.cache;
    answers.speed_goal = f.speed_goal;
  }
  if (p.fields.includes("targets")) {
    if (f.targets.length < 2) { toast("add at least 2 waypoints 📍"); return; }
    answers.targets = f.targets;
  }
  if (p.fields.includes("what")) { answers.what = f.what; answers.count = f.count; }
  if (p.fields.includes("ticks")) answers.ticks = f.ticks;
  const r = await api("/api/missions/create", { preset: f.preset, answers });
  if (!r.ok) { toast(r.error || "mission failed"); return; }
  melodySay(r.melody_says);
  $("melody-form").hidden = true; $("melody-new").hidden = false;
  melodyForm = null; melodyPick = null;
  await loadMelodyMissions();
  toast("designed ✓ — tap Build and I'll set the board + playtest it");
  } catch (e) { toast("mission hit a snag — " + (e && e.message || e)); }
}
async function applyMission(id) {
  try {  // v5.50.3: a dead server used to surface as a mystery rejection toast
  const r = await api("/api/missions/apply", { id });
  if (!r.ok) { toast(r.error || "build failed"); return; }
  melodySay(r.melody_says + (r.issues && r.issues.length ? " Problem: " + r.issues.join(" ") : ""));
  await loadPatrols(); await loadMelodyMissions();
  render();
  } catch (e) { toast("build hit a snag — " + (e && e.message || e)); }
}
async function deleteMission(id) {
  try {  // v5.50.3: same guard as applyMission
  const r = await api("/api/missions/delete", { id });
  if (!r.ok) { toast(r.error || "delete failed"); return; }
  await loadPatrols(); await loadMelodyMissions();
  render();
  toast("mission deleted");
  } catch (e) { toast("delete hit a snag — " + (e && e.message || e)); }
}

  } catch (e) {
    toast("can't reach the HUD server — is crumbs_hud.py running?");
    const spl = $("splash-label"); if (spl) spl.textContent = "Couldn't reach the server.";
    const sp = $("splash"); if (sp) sp.classList.add("gone");
  }
})();


if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/service-worker.js", { scope: "/" })
      .catch(error => console.warn("Crumbs service worker registration failed:", error));
  });
}


// ---- v5.63: in-game bug report + 30s replay clip ---------------------
// Rolling recorder: captures the map canvas, keeps only the last 30s.
// Nothing leaves the device until the player submits a report.
var bugClipChunks = [];   // [{t, blob}]
var bugRecorder = null;
var bugErrLog = [];       // last 20 console errors/warnings

(function bugErrCapture() {
  function push(kind, args) {
    try {
      var msg = Array.prototype.map.call(args, function (a) {
        try { return typeof a === "string" ? a : JSON.stringify(a); }
        catch (e) { return String(a); }
      }).join(" ").slice(0, 300);
      bugErrLog.push(new Date().toISOString().slice(11, 19) + " " + kind + ": " + msg);
      if (bugErrLog.length > 20) bugErrLog.shift();
    } catch (e) {}
  }
  var _err = console.error, _warn = console.warn;
  console.error = function () { push("ERR", arguments); return _err.apply(console, arguments); };
  console.warn = function () { push("WARN", arguments); return _warn.apply(console, arguments); };
})();

function bugClipMime() {
  var types = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", ""];
  for (var i = 0; i < types.length; i++) {
    try {
      if (!types[i] || (window.MediaRecorder && MediaRecorder.isTypeSupported(types[i]))) return types[i];
    } catch (e) {}
  }
  return "";
}

function bugClipStart() {
  try {
    var canvas = document.getElementById("grid");
    if (!canvas || !canvas.captureStream || !window.MediaRecorder) return;
    var stream = canvas.captureStream(10);
    var mime = bugClipMime();
    var opts = { videoBitsPerSecond: 500000 };
    if (mime) opts.mimeType = mime;
    bugRecorder = new MediaRecorder(stream, opts);
    bugRecorder.ondataavailable = function (ev) {
      if (ev.data && ev.data.size > 0) {
        bugClipChunks.push({ t: Date.now(), blob: ev.data });
        var cutoff = Date.now() - 30000;
        while (bugClipChunks.length && bugClipChunks[0].t < cutoff) bugClipChunks.shift();
      }
    };
    bugRecorder.onerror = function () { bugRecorder = null; };
    bugRecorder.start(1000);
  } catch (e) { bugRecorder = null; }
}

function bugShowForm() {
  $("bug-overlay").classList.add("show");
  var clipBox = $("bug-clip");
  if (clipBox) {
    clipBox.checked = false;
    clipBox.disabled = !(bugRecorder && bugClipChunks.length);
  }
  setTimeout(function () { var t = $("bug-text"); if (t) t.focus(); }, 50);
}
function bugHideForm() { $("bug-overlay").classList.remove("show"); }

function feedbackKindChanged() {
  var isBug = $("feedback-kind").value === "bug";
  $("bug-impact-wrap").hidden = !isBug;
}

let _feedbackNoticeTimer = null;
async function refreshFeedbackNotice() {
  if (!ME) return;
  const owner = !!ME.is_owner;
  const button = $(owner ? "menu-feedback-inbox" : "menu-feedback-notifications");
  if (!button) return;
  try {
    const r = await api(owner ? "/api/feedback/inbox" : "/api/feedback/notifications");
    if (!r || !r.ok) return;
    const count = Number(r.unread || 0);
    button.innerHTML = owner
      ? "&#x1F4EC; Feedback inbox" + (count ? ' <span class="feedback-badge">(' + count + ")</span>" : "")
      : "&#x1F514; Replies" + (count ? ' <span class="feedback-badge">(' + count + ")</span>" : "");
    button.title = count ? (owner ? count + " new player feedback item(s)" : count + " unread reply/replies") :
      (owner ? "Player feedback inbox" : "Replies to your feedback");
  } catch (e) { /* offline: unread state remains persisted on the server */ }
}

function feedbackCard(label, body, unread) {
  const card = document.createElement("section");
  card.className = "feedback-card" + (unread ? " unread" : "");
  const head = document.createElement("small"); head.textContent = label; card.appendChild(head);
  const text = document.createElement("div"); text.textContent = body || "(no text)"; card.appendChild(text);
  return card;
}

async function openFeedbackInbox() {
  const overlay = $("feedback-inbox-overlay"), list = $("feedback-inbox-list");
  list.replaceChildren(); overlay.classList.add("show");
  const loading = document.createElement("p"); loading.textContent = "Loading feedback…"; list.appendChild(loading);
  try {
    const r = await api("/api/feedback/inbox");
    if (!r || !r.ok) throw new Error(r && r.error || "couldn't load inbox");
    list.replaceChildren();
    if (!r.reports.length) { const p = document.createElement("p"); p.textContent = "No feedback yet."; list.appendChild(p); }
    r.reports.forEach(report => {
      const card = document.createElement("article");
      card.className = "feedback-card" + (!report.owner_seen ? " unread" : "");
      const heading = document.createElement("small");
      heading.textContent = (report.category || "feedback") + " · " + (report.user || "player") + " · " + new Date((report.at || 0) * 1000).toLocaleString();
      card.appendChild(heading);
      [["Thought", report.text], ["Context", report.context], ["Keep", report.keep], ["Improve", report.improve]].forEach(pair => {
        if (!pair[1]) return;
        const p = document.createElement("p"); p.textContent = pair[0] + ": " + pair[1]; card.appendChild(p);
      });
      (report.replies || []).forEach(reply => {
        const p = document.createElement("p"); p.textContent = "Your reply: " + reply.text; card.appendChild(p);
      });
      if (report.has_clip) {
        const watch = document.createElement("button");
        watch.textContent = "\u25B6 Watch clip";
        watch.onclick = () => playInboxClip(report.id, card);
        card.appendChild(watch);
      }
      const input = document.createElement("textarea"); input.className = "feedback-reply-input";
      input.maxLength = 3000; input.placeholder = "Reply to this player (up to 3000 characters)"; card.appendChild(input);
      const send = document.createElement("button"); send.className = "feedback-send-reply"; send.textContent = "Send reply";
      send.onclick = async () => {
        send.disabled = true;
        try {
          const sent = await api("/api/feedback/reply", { id: report.id, text: input.value });
          if (!sent || !sent.ok) throw new Error(sent && sent.error || "reply failed");
          input.value = ""; toast("Reply sent — the player will see it in Notifications.");
          openFeedbackInbox();
        } catch (e) { toast(e.message || "reply failed"); send.disabled = false; }
      };
      card.appendChild(send); list.appendChild(card);
    });
    await api("/api/feedback/inbox/seen", {});
    await refreshFeedbackNotice();
  } catch (e) {
    list.replaceChildren(); const p = document.createElement("p"); p.textContent = e.message || "Couldn't load feedback."; list.appendChild(p);
  }
}

// v5.66.3: owner-only clip playback inside the feedback inbox.
async function playInboxClip(id, card) {
  let v = card.querySelector("video.inbox-clip");
  if (v) {
    const hidden = v.style.display === "none";
    v.style.display = hidden ? "" : "none";
    if (!hidden) { try { v.pause(); } catch (e) {} }
    return;
  }
  try {
    const r = await fetch("/api/feedback/clip?id=" + encodeURIComponent(id), { credentials: "same-origin" });
    if (!r.ok) throw new Error("clip unavailable");
    const blob = await r.blob();
    v = document.createElement("video");
    v.className = "inbox-clip";
    v.controls = true; v.playsInline = true; v.preload = "metadata";
    v.style.cssText = "width:100%;border-radius:8px;margin:8px 0;background:#000";
    v.src = URL.createObjectURL(blob);
    card.appendChild(v);
  } catch (e) { toast(e.message || "couldn't load clip"); }
}
async function openFeedbackNotifications() {
  const overlay = $("feedback-inbox-overlay"), list = $("feedback-inbox-list");
  list.replaceChildren(); overlay.classList.add("show");
  const loading = document.createElement("p"); loading.textContent = "Loading replies…"; list.appendChild(loading);
  try {
    const r = await api("/api/feedback/notifications");
    if (!r || !r.ok) throw new Error(r && r.error || "couldn't load notifications");
    list.replaceChildren();
    if (!r.notifications.length) { const p = document.createElement("p"); p.textContent = "No new replies."; list.appendChild(p); }
    r.notifications.forEach(item => (item.replies || []).forEach(reply => {
      list.appendChild(feedbackCard("Reply to your " + (item.category || "feedback"), reply.text,
        Number(reply.at || 0) >= Date.now() / 1000 - 86400 * 30));
    }));
    await api("/api/feedback/notifications/seen", {});
    await refreshFeedbackNotice();
  } catch (e) {
    list.replaceChildren(); const p = document.createElement("p"); p.textContent = e.message || "Couldn't load replies."; list.appendChild(p);
  }
}

$("menu-feedback-inbox").onclick = openFeedbackInbox;
$("menu-feedback-notifications").onclick = openFeedbackNotifications;
$("feedback-inbox-close").onclick = () => $("feedback-inbox-overlay").classList.remove("show");
if (!_feedbackNoticeTimer) _feedbackNoticeTimer = setInterval(refreshFeedbackNotice, 30000);

function bugBlobToB64(blob) {
  return new Promise(function (resolve, reject) {
    var r = new FileReader();
    r.onload = function () {
      var s = String(r.result || "");
      resolve(s.indexOf(",") >= 0 ? s.split(",")[1] : s);
    };
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

async function bugSubmit() {
  var btn = $("bug-send");
  var text = ($("bug-text").value || "").trim();
  var context = ($("feedback-context").value || "").trim();
  var keep = ($("feedback-keep").value || "").trim();
  var improve = ($("feedback-improve").value || "").trim();
  if (!text && !context && !keep && !improve) {
    $("bug-err").textContent = "Add a thought in any of the boxes above."; return;
  }
  if (btn) btn.disabled = true;
  $("bug-err").textContent = "Sending…";
  try {
    var clipB64 = null;
    if ($("bug-clip").checked && bugClipChunks.length) {
      var blob = new Blob(bugClipChunks.map(function (c) { return c.blob; }), { type: "video/webm" });
      if (blob.size <= 8 * 1024 * 1024) clipB64 = await bugBlobToB64(blob);
    }
    var meta = {
      version: "%%CRUMBS_VERSION%%",
      userAgent: navigator.userAgent,
      viewport: window.innerWidth + "x" + window.innerHeight,
      url: location.pathname,
      errors: bugErrLog.slice()
    };
    var r = await fetch("/api/bug-report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        category: $("feedback-kind").value,
        text: text,
        context: context,
        keep: keep,
        improve: improve,
        priority: $("bug-priority").value,
        meta: meta,
        clip_b64: clipB64
      })
    });
    var j = await r.json();
    if (!j.ok) throw new Error(j.error || "server said no");
    bugHideForm();
    $("bug-text").value = "";
    $("feedback-context").value = "";
    $("feedback-keep").value = "";
    $("feedback-improve").value = "";
    $("feedback-kind").value = "observation";
    feedbackKindChanged();
    toast("Feedback sent — thanks!" + (clipB64 ? " (clip attached)" : ""));
  } catch (e) {
    $("bug-err").textContent = "Couldn't send: " + (e && e.message ? e.message : e);
  } finally {
    if (btn) btn.disabled = false;
  }
}

(function bugWire() {
  try {
    var b = document.getElementById("menu-bug");
    if (b) b.onclick = bugShowForm;
    var kind = document.getElementById("feedback-kind");
    if (kind) { kind.onchange = feedbackKindChanged; feedbackKindChanged(); }
    var c = document.getElementById("bug-cancel");
    if (c) c.onclick = bugHideForm;
    var s = document.getElementById("bug-send");
    if (s) s.onclick = bugSubmit;
    bugClipStart();
  } catch (e) {}
})();


// v5.67 stage 2: live wiring for the new-console layout.
// Wrapped in an IIFE; touches only nwc-* element ids plus REAL editor controls
// (layer tabs, subcat chips, tool buttons) via .click() — the same code paths a
// manual tap takes. The palette bar stays a control surface: it never owns
// editor state, it mirrors and drives the real one.
(function(){
"use strict";
var pal=document.getElementById("nwc-palette");
if(!pal){return;} /* shell not mounted — bail without touching anything */
var palBody=document.getElementById("nwc-palette-body"),
    palTitle=document.getElementById("nwc-palette-title"),
    fab=document.getElementById("nwc-palette-fab"),
    dockEl=document.getElementById("nwc-palette-dock"),
    dockBtn=document.getElementById("nwc-palette-dockbtn"),
    catsEl=document.getElementById("nwc-cat-grid"),
    toolsEl=document.getElementById("nwc-tool-grid"),
    detailEl=document.getElementById("nwc-detail");

/* v5.67 stage 2: live mapping — each category drives the real layer tab +
   subcategory chip (audit §7), then mirrors the real strip swatches. */
var CATS=[
  {id:"walls",label:"Walls",ico:"🧱",layer:"tiles",chip:"Walls"},
  {id:"floors",label:"Floors",ico:"🟩",layer:"tiles",chip:"Floors"},
  {id:"objects",label:"Objects",ico:"📦",layer:"objects",chip:"All"},
  {id:"characters",label:"Characters",ico:"🧑",layer:"characters",chip:"All"},
  {id:"creatures",label:"Creatures",ico:"👾",layer:"characters",chip:"Creatures"},
  {id:"colors",label:"Colors",ico:"🎨",layer:"colors",chip:null},
  {id:"collision",label:"Collision",ico:"🚧",layer:"collision",chip:null}
];
/* v5.67 stage 2: each tool delegates to its real handler (audit §8). Paint has
   no button — painting is the default brush — so it calls setBrushTool.
   Brush size has no real counterpart in the editor (no brush-size variable
   exists), so Paint/Eraser carry hints instead of size options. */
var TOOLS=[
  {id:"select",label:"Select",ico:"⌖",btn:"btn-select",hint:"Tap anything placed on the map to inspect it."},
  {id:"paint",label:"Paint",ico:"🖌",brush:"paint",hint:"Pick a tile from a category on the left, then paint the map."},
  {id:"eraser",label:"Eraser",ico:"🧽",btn:"btn-eraser",hint:"Toggles the eraser — tap again to hand your brush back."},
/* v5.67 stage 4: the six brush modes that lived only in the floating brush bar /
   ••• more-sheet now have tool-grid cells (same brush: + setBrushTool pattern
   as Paint). Nothing removed — the brush bar and more-sheet keep working. */
  {id:"stamp",label:"Stamp",ico:"🏷",brush:"stamp",hint:"Multi-tile stamp brush — the hero default. Pick a tile, stamp footprints."},
  {id:"fill",label:"Fill",ico:"🪣",brush:"fill",hint:"Bucket-fill a matching area with the selected tile."},
  {id:"eyedropper",label:"Eyedropper",ico:"💧",brush:"eyedropper",hint:"Pick a tile right off the map."},
  {id:"line",label:"Line",ico:"📏",brush:"line",hint:"Press-drag-release a straight line."},
  {id:"rect",label:"Rectangle",ico:"◭",brush:"rect",hint:"Press-drag-release a box (fill on/off toggle lives in the ••• sheet)."},
  {id:"scatter",label:"Scatter",ico:"🎲",brush:"scatter",hint:"Random texture from your scatter mix."},
  {id:"height",label:"Height",ico:"⛰",btn:"btn-height",opts:[["raise","Raise"],["lower","Lower"],["flatten","Flatten"]],optTitle:"Sculpt mode"},
  {id:"portal",label:"Portal",ico:"🌀",btn:"btn-portal",hint:"Tap a door/cave tile, then tap its destination."},
  {id:"patrol",label:"Patrol",ico:"🚶",btn:"btn-patrol",hint:"Tap one of your placed characters, then his stops, then Done ✓."},
  {id:"pan",label:"Pan",ico:"✋",btn:"btn-pan",hint:"Drag the map to move around."},
  {id:"traits",label:"Traits",ico:"✨",btn:"btn-traits",hint:"Stamp nature traits: hot, cold, sharp, wood, food."},
  {id:"link",label:"Collision stamp",ico:"🔗",btn:"btn-link",dynHint:nwcLinkHint},
  {id:"clear",label:"Clear layer",ico:"🗑",btn:"btn-clear",hint:"Clears the current layer (asks first, undoable)."}
];
/* v5.67 stage 3: live state read for the collision-stamp toggle cell. */
function nwcLinkHint(){var b=document.getElementById("btn-link");return b?("Now: "+b.textContent):"";}

function markOn(sel,el,id){
  var ns=el.querySelectorAll(sel),i;
  for(i=0;i<ns.length;i++){ns[i].classList.toggle("on",ns[i].getAttribute("data-id")===id);}
}
function dockPalette(){
  pal.classList.remove("nwc-floating");pal.classList.add("nwc-docked");
  dockEl.appendChild(pal);pal.style.left="";pal.style.top="";
  dockEl.classList.remove("nwc-collapsed");
  dockBtn.textContent="⤢";dockBtn.title="float the palette";
}
function floatPalette(x,y){
  document.body.appendChild(pal);
  pal.classList.remove("nwc-docked");pal.classList.add("nwc-floating");
  if(x!==undefined){pal.style.left=x+"px";pal.style.top=Math.max(0,y)+"px";}
  dockBtn.textContent="⇲";dockBtn.title="dock the palette";
}
function openPalette(){pal.hidden=false;dockEl.classList.remove("nwc-collapsed");fab.hidden=true;}
function hidePalette(){pal.hidden=true;dockEl.classList.add("nwc-collapsed");fab.hidden=false;}
document.getElementById("nwc-palette-hide").onclick=hidePalette;
dockBtn.onclick=function(){
  if(pal.classList.contains("nwc-docked")){floatPalette(Math.max(0,window.innerWidth/2-170),120);}
  else{dockPalette();}
};
fab.onclick=openPalette;
document.addEventListener("keydown",function(e){if(e.key==="Escape"){hidePalette();}});
/* v5.67 stage 1: drag the header — undocks a docked palette, moves a floating one */
(function(){
  var head=document.getElementById("nwc-palette-head"),sx,sy,sl,st;
  head.addEventListener("pointerdown",function(e){
    if(e.target.closest("button")){return;}
    if(pal.classList.contains("nwc-docked")){
      var r0=pal.getBoundingClientRect();floatPalette(r0.left,r0.top);
    }
    sx=e.clientX;sy=e.clientY;
    var r=pal.getBoundingClientRect();sl=r.left;st=r.top;
    try{head.setPointerCapture(e.pointerId);}catch(err){}
    function mv(ev){pal.style.left=(sl+ev.clientX-sx)+"px";pal.style.top=Math.max(0,st+ev.clientY-sy)+"px";}
    function up(){head.removeEventListener("pointermove",mv);head.removeEventListener("pointerup",up);}
    head.addEventListener("pointermove",mv);
    head.addEventListener("pointerup",up);
  });
})();

/* v5.67 stage 2: drive the REAL layer tab + subcategory chip — exactly what a
   manual tap does. The tray strip rebuilds itself; the palette then mirrors it. */
function clickSubChip(prefix){
  var chips=document.querySelectorAll("#subcat-row .subcat-chip"),i,tx;
  for(i=0;i<chips.length;i++){
    tx=(chips[i].textContent||"").trim();
    if(tx===prefix||tx.indexOf(prefix+" ")===0||tx.indexOf(prefix+"(")===0){chips[i].click();return true;}
  }
  return false;
}
var nwcCurCat=null;
var nwcSearchText="";
function activateCategory(cat){
  nwcCurCat=cat;
  nwcSearchText="";
  var si=document.getElementById("strip-search");
  if(si&&si.value){si.value="";si.dispatchEvent(new Event("input",{bubbles:true}));}
  var lb=document.querySelector('#layer-seg button[data-layer="'+cat.layer+'"]');
  if(lb){lb.click();}
  if(cat.chip){clickSubChip(cat.chip);}
  renderLiveTiles(cat);
  openPalette();
  refreshDetail();
}
/* v5.67 stage 2: the palette shows the REAL tiles — clones of the tray strip's
   own swatches (same thumbnails, same order). A tap on a clone fires the
   ORIGINAL swatch's onclick, so the outcome is identical to tapping the tray
   strip (one selectTile path, audit §7). cloneNode never copies the onclick
   property, so clones are clean slates we wire ourselves. */
function liveSwatchSource(cat){
  return cat.layer==="collision"
    ? document.querySelectorAll("#collide-palette .sw")
    : document.querySelectorAll("#paint-strip .sw");
}
/* v5.67 stage 3: the palette carries its own search box — it drives the real
   #strip-search filter, then the grid re-clones (same tiles, same order). */
function renderLiveTiles(cat){
  palBody.innerHTML="";
  palTitle.textContent=cat.label+" — tap a tile";
  var si=document.createElement("input");
  si.id="nwc-search";si.setAttribute("placeholder","search tiles…");
  si.setAttribute("autocomplete","off");si.value=nwcSearchText;
  si.addEventListener("input",function(){
    nwcSearchText=si.value;
    var real=document.getElementById("strip-search");
    if(real){real.value=si.value;real.dispatchEvent(new Event("input",{bubbles:true}));}
    refreshTileGrid(cat);
  });
  si.addEventListener("keydown",function(e){e.stopPropagation();});
  palBody.appendChild(si);
  renderChipRow(cat);
  var wrap=document.createElement("div");wrap.className="nwc-pgrid";wrap.id="nwc-pgrid";
  palBody.appendChild(wrap);
  refreshTileGrid(cat);
  var h=document.createElement("div");h.className="nwc-phint";
  h.textContent="the same tiles as the tray strip — tap one to select it";
  palBody.appendChild(h);
}
/* v5.67 stage 3: sub-category chips live in the palette now (the tray row is
   hidden). Clones of the real chips — a tap IS a tap on the real chip.
   Index-matched at tap time because the main script re-renders the row. */
function renderChipRow(cat){
  var chips=document.querySelectorAll("#subcat-row .subcat-chip");
  if(!chips.length){return;}
  var row=document.createElement("div");row.className="nwc-chips";row.id="nwc-chips";
  var i;
  for(i=0;i<chips.length;i++){
    (function(idx){
      var c=document.createElement("button");
      c.type="button";
      c.className="nwc-chip"+(chips[idx].classList.contains("on")?" on":"");
      c.textContent=(chips[idx].textContent||"").trim();
      c.onclick=function(){
        var fresh=document.querySelectorAll("#subcat-row .subcat-chip");
        if(fresh[idx]){fresh[idx].click();}
        markChipRow();refreshTileGrid(cat);
      };
      row.appendChild(c);
    })(i);
  }
  palBody.appendChild(row);
}
function markChipRow(){
  var origs=document.querySelectorAll("#subcat-row .subcat-chip"),
      clones=document.querySelectorAll("#nwc-chips .nwc-chip"),k;
  for(k=0;k<clones.length&&k<origs.length;k++){
    clones[k].classList.toggle("on",origs[k].classList.contains("on"));
  }
}
function refreshTileGrid(cat){
  var wrap=document.getElementById("nwc-pgrid");
  if(!wrap){return;}
  wrap.innerHTML="";
  var src=liveSwatchSource(cat),i;
  for(i=0;i<src.length;i++){
    (function(orig){
      var c=orig.cloneNode(true);
      c.removeAttribute("id");
      c.classList.add("nwc-ptile");
      c.classList.toggle("on",orig.classList.contains("sel"));
      c.onclick=function(){
        if(typeof orig.onclick==="function"){orig.onclick();}
        syncLiveSel(cat,wrap);
        refreshDetail();
      };
      wrap.appendChild(c);
    })(src[i]);
  }
  markChipRow();
}
function syncLiveSel(cat,wrap){
  /* the real onclick rebuilt the strip synchronously — mirror its .sel */
  var fresh=liveSwatchSource(cat),
      tiles=wrap.querySelectorAll(".nwc-ptile"),k,selIdx=-1;
  if(fresh.length!==tiles.length){renderLiveTiles(cat);return;}
  for(k=0;k<fresh.length;k++){if(fresh[k].classList.contains("sel")){selIdx=k;break;}}
  for(k=0;k<tiles.length;k++){tiles[k].classList.toggle("on",k===selIdx);}
}
/* v5.67 stage 2: tool cells delegate to the real handlers — a tap here IS a
   tap on the tray's own button (audit §8). */
function activateTool(tool){
  nwcCurCat=null;
  if(tool.btn){
    var b=document.getElementById(tool.btn);
    if(b){b.click();}
  }else if(tool.brush&&window.setBrushTool){
    window.setBrushTool(tool.brush);
  }
  renderToolPalette(tool);
  openPalette();
  refreshDetail();
}
/* v5.67 stage 2: Height +/−/× labels live in the main script (const
   HEIGHT_MODE_LABEL, script-scoped) — the palette reads the real button's text
   and cycles it through real clicks until the wanted mode lands. */
var NWC_HEIGHT_LABELS={raise:"Height +",lower:"Height \u2212",flatten:"Height \u00d7"};
function setHeightMode(mode){
  var b=document.getElementById("btn-height");if(!b){return;}
  if(!b.classList.contains("on")){b.click();}
  var target=NWC_HEIGHT_LABELS[mode],k;
  for(k=0;k<4;k++){
    if(b.textContent===target){break;}
    b.click();
  }
  markHeightOpt();
}
function markHeightOpt(){
  var b=document.getElementById("btn-height");if(!b){return;}
  var btns=palBody.querySelectorAll("[data-nwc-hmode]"),k;
  for(k=0;k<btns.length;k++){
    btns[k].classList.toggle("on",NWC_HEIGHT_LABELS[btns[k].getAttribute("data-nwc-hmode")]===b.textContent);
  }
}
function renderToolPalette(tool){
  palBody.innerHTML="";
  palTitle.textContent=tool.label+" — options";
  var h,row,i;
  if(tool.opts){
    h=document.createElement("div");h.className="nwc-phint";h.textContent=tool.optTitle;
    palBody.appendChild(h);
    row=document.createElement("div");row.className="nwc-popt";
    for(i=0;i<tool.opts.length;i++){
      (function(key,label){
        var bb=document.createElement("button");
        bb.textContent=label;bb.setAttribute("data-nwc-hmode",key);
        bb.onclick=function(){setHeightMode(key);};
        row.appendChild(bb);
      })(tool.opts[i][0],tool.opts[i][1]);
    }
    palBody.appendChild(row);
    markHeightOpt();
  }
  var hintText=(typeof tool.dynHint==="function")?tool.dynHint():tool.hint;
  if(hintText){
    h=document.createElement("div");h.className="nwc-phint";h.textContent=hintText;
    palBody.appendChild(h);
  }
}
/* v5.67 stage 2: the new surface follows the menubar's owner rule —
   #menu-users stays hidden unless ME.is_owner (updateUserMenu). Mirror it, and
   watch it, so testers never get the new tool surface. */
function nwcSecLabel(el){return el&&el.previousElementSibling;}
function applyNwcGating(){
  var ownerBtn=document.getElementById("menu-users");
  var owner=!!(ownerBtn&&!ownerBtn.hidden);
  var hide=function(el,on){if(el){el.hidden=!!on;}};
  hide(catsEl,!owner);hide(nwcSecLabel(catsEl),!owner);
  hide(toolsEl,!owner);hide(nwcSecLabel(toolsEl),!owner);
  hide(dockEl,!owner);
  /* v5.67 stage 3: probe diagnostic + import/sheet buttons are owner-only too. */
  hide(document.getElementById("palette-probe"),!owner);
  hide(document.getElementById("btn-import"),!owner);
  hide(document.getElementById("btn-sheet"),!owner);
  if(!owner){hide(fab,true);}else{fab.hidden=pal.hidden;}
}
function buildCell(kind,item){
  var d=document.createElement("div");d.className="nwc-cell";d.setAttribute("data-id",item.id);
  var ico=document.createElement("div");ico.className="nwc-ico";ico.textContent=item.ico;
  var lb=document.createElement("div");lb.className="nwc-lbl";lb.textContent=item.label;
  d.appendChild(ico);d.appendChild(lb);
  d.onclick=function(){
    if(kind==="cat"){markOn(".nwc-cell",catsEl,item.id);markOn(".nwc-cell",toolsEl,null);activateCategory(item);}
    else{markOn(".nwc-cell",toolsEl,item.id);markOn(".nwc-cell",catsEl,null);activateTool(item);}
  };
  return d;
}
/* v5.67 stage 3: orphaned tray sections get palette-contextual homes. The nodes
   move (ids + handlers intact — nothing references them via a tray-scoped
   selector); the main script's own show/hide logic keeps working. */
function moveOrphans(){
  if(!detailEl){return;}
  var ids=["anim-preview","sel-card","sel-empty","tile-edit-form"],i,el;
  for(i=0;i<ids.length;i++){
    el=document.getElementById(ids[i]);
    if(el&&el.parentNode!==detailEl){detailEl.appendChild(el);}
  }
  if(!detailEl.querySelector(".nwc-dlabel")){
    var lb=document.createElement("div");lb.className="nwc-dlabel";lb.textContent="Selection";
    detailEl.insertBefore(lb,detailEl.firstChild);
  }
}
/* v5.67 stage 3: the detail area shows when its content is relevant — a tile
   category is active (anim preview), a character is selected, or the tile
   editor opened. Otherwise it stays out of the way. */
function refreshDetail(){
  if(!detailEl){return;}
  var show=!!nwcCurCat;
  var sc=document.getElementById("sel-card"),tef=document.getElementById("tile-edit-form");
  if((sc&&!sc.hidden)||(tef&&!tef.hidden)){show=true;}
  detailEl.hidden=!show;
}
(function init(){
  var i;
  for(i=0;i<CATS.length;i++){catsEl.appendChild(buildCell("cat",CATS[i]));}
  for(i=0;i<TOOLS.length;i++){toolsEl.appendChild(buildCell("tool",TOOLS[i]));}
  palTitle.textContent="Palette";
  var h=document.createElement("div");h.className="nwc-phint";
  h.textContent="Tap a tile category (left) or a tool (right) — this strip becomes its palette. Drag ⠿ to float it, × to hide it.";
  palBody.appendChild(h);
  applyNwcGating();
  moveOrphans();refreshDetail();
  if(window.MutationObserver){
    var mu=document.getElementById("menu-users");
    if(mu){new MutationObserver(applyNwcGating).observe(mu,{attributes:true,attributeFilter:["hidden"]});}
    /* v5.67 stage 3: the detail area follows the card / edit form. */
    ["sel-card","tile-edit-form"].forEach(function(id){
      var n=document.getElementById(id);
      if(n){new MutationObserver(refreshDetail).observe(n,{attributes:true,attributeFilter:["hidden"]});}
    });
  }
})();
})();
