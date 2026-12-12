#!/usr/bin/env node
// sheet_dismiss_test.js — client tests, rewritten 2026-10-23 for the
// Docked editor (PR #3 + Harley local fixes), rewritten again 2026-11-16
// for the UI fix batch (items 1+7): the floating palette popup and its
// bottom dock bar are GONE — the palette is the 7-slot hotbar strip and
// the tray strip is the tile picker. The suite guards the same two
// promises against the new design: (1) modal dialogs render ABOVE the
// editor's panel surfaces, so an "Install update" tap can always land
// (the v5.49.2 bug: the update sheet opened underneath the tile panel);
// (2) nothing about the bottom surface can strand the player — tile
// picking needs no reopen, the map owns the full frame, and in Docked
// the side trays are pinned — they never close.
// Run: node sheet_dismiss_test.js
const fs = require("fs");
const path = require("path");

const html = fs.readFileSync(path.join(__dirname, "..", "editor.html"), "utf8");

let PASS = 0, FAIL = 0;
function check(name, cond, detail) {
  if (cond) { PASS++; console.log("  ok: " + name); }
  else { FAIL++; console.log("  FAIL: " + name + (detail ? " — " + detail : "")); }
}

// z-index of the LAST rule whose selector is exactly `sel` at a rule
// start. (The sheet-era helper used lastIndexOf(sel + " {"), which the
// body.docked override rules silently broke — e.g. ".menu-drop" matched
// the docked left-offset rule, which carries no z-index.)
function ruleZ(sel) {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp("(?:^|[}\\n])\\s*" + esc + "\\s*\\{([^}]*)\\}", "g");
  let m, z = null;
  while ((m = re.exec(html)) !== null) {
    const zm = m[1].match(/z-index:\s*(\d+);/);
    if (zm) z = parseInt(zm[1], 10);
  }
  return z;
}

console.log("== modal layer stack: dialogs above the panel surfaces ==");
const sheetZ = ruleZ(".sheet"), scrimZ = ruleZ("#scrim"), menuZ = ruleZ(".menu-drop"),
      dTrayZ = ruleZ("body.docked .tray"),
      dHotZ = ruleZ("body.docked #nwc-hotbar");
check("the retired sheet can never cover a dialog (#hud-sheet display:none)",
  /#hud-sheet \{ display: none !important; \}.*retired: the bottom panel is gone/.test(html));
check("modal .sheet above the hotbar (" + sheetZ + " > " + dHotZ + ")",
  sheetZ !== null && dHotZ !== null && sheetZ > dHotZ);
check("scrim above the hotbar, below .sheet (" + scrimZ + ")",
  scrimZ !== null && sheetZ !== null && dHotZ !== null && scrimZ > dHotZ && scrimZ < sheetZ,
  "tap-outside dismissal has to land on the scrim, not the panel");
check("in Docked, .sheet above pinned trays and hotbar (" +
      dTrayZ + "/" + dHotZ + ")",
  sheetZ !== null && dTrayZ !== null && dHotZ !== null &&
  sheetZ > dTrayZ && sheetZ > dHotZ);
check("scrim above every Docked surface (" + scrimZ + ")",
  scrimZ !== null && dTrayZ !== null && dHotZ !== null &&
  scrimZ > dTrayZ && scrimZ > dHotZ);
check(".menu-drop above the scrim (" + menuZ + " > " + scrimZ + ")",
  menuZ !== null && scrimZ !== null && menuZ > scrimZ,
  "menus keep their old relative order, just lifted with the stack");

console.log("== no palette popup to dismiss — and picking never strands ==");
check("no floating palette popup: #nwc-palette and #nwc-palette-dock are gone (UI fix batch items 1+7)",
  !html.includes('id="nwc-palette"') && !html.includes('id="nwc-palette-dock"'));
check("no palette hide/float wiring left: hidePalette/openPalette/syncDockState are gone",
  !html.includes("hidePalette") && !html.includes("openPalette") && !html.includes("syncDockState"));
check("no dock grip left: #nwc-dock-grip went with the dock",
  !html.includes('id="nwc-dock-grip"') && !html.includes("#nwc-dock-grip"));
check("no Palette pill to reopen anything: the 🎨 button is gone from the pill row",
  !html.includes('id="nwc-palette-fab"'));
check("tile picking needs no reopen: #paint-strip is not hidden (the tray strip is the picker)",
  !/#paint-strip[^{]*\{display:none!important;\}/.test(html));
check("the map owns the full frame: docked #stage bottom is 0 (no dock bar reserving space)",
  /body\.docked #stage \{ bottom: 0; \}/.test(html));
check("Esc still dismisses overlays (closeOverlays), now including the classic menus (UI fix batch item 5)",
  /function classicMenuKeys\(e\) \{ if \(e\.key === "Escape"\) closeOverlays\(\); \}/.test(html));
check("docked trays have no dismiss at all — pinned by design",
  /function toggleOverlay\(id\) \{[\s\S]*?document\.body\.classList\.contains\("docked"\) && id\.startsWith\("tray-"\)\) return;/.test(html) &&
  /function closeOverlays\(\) \{[\s\S]*?dockTrays\(\);/.test(html),
  "toggleOverlay refuses tray toggles and closeOverlays re-pins them");

console.log(`\n${PASS} passed, ${FAIL} failed`);
process.exit(FAIL ? 1 : 0);
