# Crumbs World `editor.html` — Structural Audit (Stage 1)

Source: origin/main @ `f8b5623` — 21,708 lines, 4 inline `<script>` blocks.
Purpose: map every major UI region, tile-data source, and tool wiring point so the
new-console layout (Stage 1 shell → Stage 2 wiring) can mount **alongside** the
existing UI without breaking it.

## 1. Layout model (read this first)

The editor is a **fixed-position app shell**, not a flow layout:

| Selector | Lines | Notes |
|---|---|---|
| `#stage` | 276 (CSS), 3624 (HTML) | `position:fixed; top:48px; left:0; right:0; bottom:0` — full-bleed map area. Contains `canvas#grid` (3624). |
| `.tray` | 331–337 (CSS) | `position:fixed; top:48px; bottom:0; width:min(76vw,300px); z-index:70`. **Slide-over panels**: `#tray-left{left:0; transform:translateX(-103%)}`, `#tray-right{right:0; transform:translateX(103%)}`. `.open` class slides them in (337). They overlay the map; they are NOT persistent sidebars. |
| `#menubar` | 3427 (HTML) | Top bar (the 48px the stage/trays offset from). |
| `#palette-probe` | 3759 | Tester-visible diagnostic (probe-gate patch pending — separate work). |

Implication for Stage 1: the approved prototype assumes persistent side trays, but the
live editor's trays slide over the canvas. The Stage-1 shell therefore mounts **new,
separate components** (it does not restyle `.tray` or `#stage`).

## 2. Menu bar — `#menubar` (3427–~3520)

Buttons (all `menu-*` ids): New map (3450), Save (3451), Save As (3452), Load (3453),
Save slots (3454), Export PNG (3455), Birth certificate (3457), Recovery (3458),
Users (3468, hidden), Feedback inbox (3469, hidden), Replies (3470, hidden),
Setup (3472), Key (3473), Server log (3474), Feedback & bug report (3475),
Check for updates (3477), Roll back update (3478), D-pad (3493), Hide buttons (3494),
Walls overlay (3496), Height tint (3497), Sight (3498), Bring to life (3511).
Owner-only buttons carry `hidden` until an owner session unlocks them.

## 3. Center / canvas — `#stage` (3624)

`<div id="stage"><canvas id="grid"></canvas></div>`. All map rendering and pointer
painting happen here. Other canvases: `#rig-preview-cv` (3533), `#film-canvas`
(3550), `#minimap-cv` (4337), `#brush-scope-cv` (4419), `#wheel-cv` (21408).

## 4. Left tray — `#tray-left` (3642–3766)

`tray-head` "Tiles" + `#layer-hint` (3643). Contents, in order:
- `#anim-preview` (3646): animated tile preview canvas `#anim-preview-cv` (3648).
- `#sel-card` (3651, hidden) / `#sel-empty` (3658): selected placed-character card.
- `#tile-edit-form` (3659, hidden): rename / home-tab select / presets / height / Save·Share·Delete·Done.
- `#btn-import` (3729) + `#import-form` (3731, hidden): image import incl. bg-removal status.
- `#btn-sheet` (3745) + `#sheet-form` (3747, hidden): sprite-sheet slicer.
- `#layer-seg` (3732): tab buttons `data-layer="tiles|colors|objects|characters|collision"` (3733–3741). Colors is default-on.
- `#theme-row` (3743): color-theme select.
- `#stamp-row` (3753): stamp-shape picker. `#scatter-row` (3754, hidden).
- `#strip-search-row` (3756): `#strip-search` input — filters the strip.
- `#subcat-row` (3755): subcategory chips, built by JS (~11669); hidden on colors/collision tabs.
- `#paint-strip` (3757): **the tile grid**. Rebuilt by `buildPalette()` (11695) and `buildCustomTiles()` (11861).
- `#palette-probe` (3759): diagnostic line.
- `#collide-palette` (3760): solid/locked/clear chips, shown only on collision tab.

## 5. Right tray — `#tray-right` (3768–3789)

`tray-head` "Tools" (3769). `#traits-morph` (3771, hidden). Tool buttons:
`btn-select` (3773), `btn-eraser` (3774), `btn-height` (3775), `btn-portal` (3776),
`btn-patrol` (3777) + `btn-patrol-done` (3778, hidden), `btn-traits` (3779),
`btn-link` "Stamp collision: off" (3780), `btn-clear` danger (3781). Then `<hr>` and
menu buttons: `menu-rules` (3785), `menu-world` (3786), `menu-items` (3787),
`menu-npcs` (3788). Followed by `#sheet-inspect` bottom sheet (3791+).

**No central tool registry**: each button gets its own `$("btn-x").onclick = …`
handler scattered through the main script (8741, 10324, 11065, 13952, …).
There is **no `btn-paint` / `btn-fill` / `btn-stamp`** — painting is the default mode
once a tile is selected from the strip; only `btn-pan` (8741) exists among the
prototype's assumed tools.

## 6. Sheets, dialogs, overlays

- `#sheet-inspect` (3791): bottom-sheet inspector for tapped tiles.
- `#feedback-inbox-overlay` (4202), `#clip-review-overlay` (4210): `role="dialog"` modals.
- JS-generated: `.sh-scrim` dialogs (18445, 18830, 19158, 19379), `#phone-popup-modal` (21426).

## 7. Tile data sources (what feeds `#paint-strip`)

- `let layer = "colors"` (4566) — active layer tab; `customTabKey` mirrors it for custom tiles.
- `buildPalette()` (11695): clears `#paint-strip`, builds `.sw` swatches from the
  `palette` array for the current layer; special-cases `layer==="collision"`
  (hides strip + subcat row, shows `#collide-palette`).
- `buildCustomTiles()` (11861): appends user/imported tiles (`customTiles[]`), honors
  `stripQuery` (search), `subMatch`/`tabOf`/`subOf` filters, collapsible pack groups.
- Taxonomy: `SUBCAT_TABS` (11635) maps subcategories → tabs
  (walls/floors/doors/roofs/materials/natural → tiles; weapons/furniture/containers/
  props/lighting/other → objects; characters/animals/creatures → characters),
  `SUBCAT_LABEL` (11640) holds display names. `loadTaxonomy()` (11644) can
  override from server.
- Subcategory chips: built ~11669 into `#subcat-row`; click sets the sub filter and
  rebuilds the strip.
- `$ = id => document.getElementById(id)` helper (4520).

## 8. Tool wiring (tray-right buttons → handlers)

| Button | Handler line | Effect |
|---|---|---|
| `btn-select` | 10324 | Inspect mode |
| `btn-eraser` | 13952 | Eraser mode |
| `btn-height` | 10133 | Terrain sculpt |
| `btn-portal` | 10215 | Portal linking |
| `btn-patrol` | 11065 | Route painting (+ `btn-patrol-done` 11100) |
| `btn-traits` | 10097 | Trait stamping |
| `btn-link` | (toggle) | Stamp collision on/off |
| `btn-clear` | 13982 | Clear current layer |
| `btn-pan` | 8741 | Pan mode |

Stage-2 note: new tool thumbnails can delegate to these handlers
(e.g. ` $("btn-select").click()` ) — five lines per tool, no refactor needed.

## 9. Inline script blocks

1. **L16** — tester-shell flag (`window.CRUMBS_TESTER_SHELL`, server-stamped).
2. **L4459** — the main app (`"use strict"`, ~16.9k lines). Everything above lives here.
3. **L21395** — service-worker registration.
4. **L21434** — v5.63 bug-report / 30s replay-clip recorder (`var bugClipChunks`, …).

## 10. Stage-1 insertion anchors (verified in f8b5623)

| # | Anchor (exact text) | Insert |
|---|---|---|
| 1 | `</head>` (3423) | new `<style>` block before it |
| 2 | `<div class="tray-head">Tiles<span class="tray-hint" id="layer-hint">paint the ground</span></div>` (3643) | category thumbnail grid after it |
| 3 | `<div class="tray-head">Tools</div>` (3769) | tool thumbnail grid after it |
| 4 | `</aside>` closing `#tray-right` (3790, just before `<div id="sheet-inspect"`) | palette dock + palette + fab |
| 5 | `</body>` (21707) | new `<script>` (IIFE) before it |

## 11. Additive-feasibility verdict

✅ **Feasible everywhere.** No region required modification:
- New CSS is a separate `<style>` block with `nwc-`-prefixed selectors — zero overlap with existing rules.
- New HTML is appended *inside* existing containers (trays) or *after* them (palette) — no existing node moved or altered.
- New JS is a single IIFE in its own `<script>`; it touches only `nwc-*` ids. It reads no existing globals and writes none (thumbnail clicks are shell-only in Stage 1).
- Known collision check: no existing `nwc-*` ids, classes, or globals (grep-clean).
