#!/usr/bin/env python3
"""
Crumbs HUD — touch-friendly web tile painter for the Crumbs Vault dungeon editor.

Serves editor.html and a small JSON API backed by crumbs_core (headless engine).
Stdlib only — no pip installs. GUI-free model logic lives in crumbs_core.py.

v1.1 (2026-09-18): playtest mode (tap-to-walk hero, BFS over collision layer),
server autosave every 30s, /api/status, empty-palette paint guard.
v1.2 (2026-09-18): sprite support — /api/sprites lists image/animation tiles,
/api/thumb/<id> serves PNG thumbnails, starter art pack (hero_hood, logo_rata,
palette, portrait).
v1.3 (2026-09-18): remote JS debugging — POST /api/jslog prints page errors
to the server terminal; editor.html shows them on-page too.
v1.4 (2026-09-18): freeze-proofing — server swallows BrokenPipeError noise;
page retries failed fetches 3x so brief iOS freezes heal themselves.
v1.5 (2026-09-18): compact phone layout — setup controls collapse into a
drawer, tighter buttons on narrow screens, map auto-fits the screen width;
render() no longer crashes when thumbnails load before the map data.
v1.6 (2026-09-18): shareable — server auto-opens the browser on desktop;
added double-click launchers (Mac/Windows) and a plain-English README.
v1.7 (2026-09-18): camera — Move button toggles pan mode (drag moves the
map instead of painting); -/+ zoom, Fit re-fits the screen.
v1.8 (2026-09-18): Stop server button in the Setup drawer — saves dirty
work, shuts the server down, and returns the a-Shell prompt.
v1.9 (2026-09-18): --public flag — serve on the Wi-Fi network so a friend
can open the HUD in their browser with no downloads; banner prints the
phone's Wi-Fi address.
v2.0 (2026-09-18): map-first phone layout — the map owns the whole screen;
tile palette and tools live in sliding edge trays, actions in a top-bar
dropdown menu, setup in a bottom sheet; zoom controls float over the map.
v2.1 (2026-09-18): two-finger gestures on the map — drag with two fingers
to pan, pinch to zoom, both at once; one finger keeps painting.
v2.2 (2026-09-18): transform-based camera — the map is positioned with a
transform offset instead of container scrolling, so panning works
identically at every zoom level; pinch zooms anchor at the fingers.
v2.3 (2026-09-18): resize() now preserves the overlapping map instead of
wiping it (fixed in crumbs_core and vaults_editor); save UI split into
explicit Save / Save As / Load in the header menu, with a Load bottom sheet
and a read-only current-map label in Setup.
v2.4 (2026-09-18): pinch zoom quantized to whole-pixel steps — at 64x64 every
fractional zoom change was redrawing all 4096 tiles per pointer move and
freezing the map; now it only redraws when the size actually changes.
v2.5 (2026-09-18): fixed TILES/TOOLS trays never opening — the ID selector
for the hidden position was beating the .open rule (CSS specificity).
v3.0 (2026-09-18): custom tiles — import PNGs from the page, pick a function
preset (wall/floor/water/door/decor, collision baked in); multi-frame import
= animated tiles (tray previews + map animate, redraws only on frame change);
custom tiles live in the TILES tray for select-and-place; play mode walks the
hero as a sprite with collision respected.
v5.6 (2026-09-19): MVP finish — server event log (/api/log), one-tap map
validator (/api/validate), PNG export (/api/export/png), map thumbnails
(/api/map/thumb), map management (rename/duplicate/delete-to-trash/import/
metadata), play-session save slots (/api/slots*).
v5.7 (2026-09-19): speed-run batch — Generate busy indicator (button
disables + "generating…" toast so slow 64x64 builds never look dead);
top-bar menu scrolls within the viewport (Stop server reachable again);
bottom sheet capped at 60dvh with internal scroll; linked collision
stamps are atomic — /api/stroke takes link_cells in one call and pushes
a single MultiCommand, so undo/redo move tiles+collision together.
v5.8 (2026-09-19): synthesized sound effects — Web Audio engine, zero
audio files: UI blips, throttled brush ticks, generate whoosh, undo/redo
sweeps, save chirp, error buzz, NPC simlish-style mumbles (tap a placed
character), bird chirps, water splash, looped wind ambience. Setup sheet
gains Sound: mute, volume slider, wind toggle, demo button; choices
persist in localStorage.
v5.9 (2026-09-20): curated starter tile pack — 92 hand-picked Project Utumno
(CC0) cells packed into one shared_library/starter_pack.png strip, registered
as pack "starter" (ids 70000+). The full 6,038-cell Utumno library stays in
shared_library.json but is opt-in (ENABLE_FULL_UTUMNO); the palette opens on
the Starter pack only, so the app is fun immediately. Starter tiles are
built-in: the delete/scope endpoints refuse them (they share one strip).
v5.10 (2026-09-20): height/elevation system — every tile has a numeric
height (deep water -2 < water -1 < plains 0 < hills 1 < mountains 2; walls
stand +1). Per-tile height is editable in the tile panel. Height drives
soft shadows, scaled 2.5D tall faces, climb movement costs, cliff blocking
(can't step up more than one level), line of sight (/api/visibility powers
a play-mode 👁 fog-of-war toggle), and a ⛰ height overlay. Starter pack
grows to 100 with 4 hills + 4 mountains.
v5.16 (2026-09-20): the sellable-build pass —
- public-mode security: --share-key= write token for writes (a random key
  is generated when you share without one), Content-Type + Origin/Host
  checks on POSTs, per-IP rate limits, JSON/bundle/image size caps,
  hardened image uploads;
- backup/restore: /api/backups lists .backup files, /api/restore rolls a
  map or sidecar back; corrupt sidecars are quarantined, never fatal;
- schema versioning: SCHEMA_VERSION stamped on saves, migrations run on
  load, bundles refuse (with a clear message) when they need a newer app;
- sellable outputs: /api/export/tiled (Tiled JSON) + /api/export/tileset.png,
  shareable .crumbs.zip map bundles (/api/bundle/export + /api/bundle/import),
  template starter maps, deterministic generation presets (/api/generate
  takes preset=, /api/generation-presets lists them);
- entitlement-aware art packs: *.pack.json may declare "entitlement":
  "paid"; paid packs load only when entitlements.json grants them.

Run:   python3 crumbs_hud.py
Open:  http://127.0.0.1:8778   (same phone's browser)
"""
import json
import io
import glob
import gzip
import hashlib
import hmac
import os
import atexit
import base64
import copy
import hmac
import logging
import random
import re
import secrets
import socket
import shutil
import smtplib
import ssl
import struct
import sys
import uuid
import threading
import time
import traceback

# v5.28: Melody's agent module. Guarded import — a missing or broken
# melody_agent.py degrades the chat dock, never the game.
try:
    import melody_agent as _melody_agent
except Exception:
    _melody_agent = None
import math
import subprocess
import heapq
import zipfile
import urllib.request
from collections import deque
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, urlencode

import crumbs_core as core
try:
    from crumbs_recovery import (
        CheckpointStore, RecoverySupervisor,
        classify_interruption, assess_risk, count_recent_outcomes,
        run_verification_chain, decide_outcome,
        HEARTBEAT_NAME, DIRTY_NAME, CLEAN_NAME,
        HEARTBEAT_INTERVAL_S, HEARTBEAT_STALE_AFTER_S,
        RECOVERY_UNSAFE,
    )
except ImportError:
    CheckpointStore = None
    RecoverySupervisor = None
    classify_interruption = assess_risk = count_recent_outcomes = None
    run_verification_chain = decide_outcome = None
    HEARTBEAT_NAME = DIRTY_NAME = CLEAN_NAME = None
    HEARTBEAT_INTERVAL_S = 5.0
    HEARTBEAT_STALE_AFTER_S = 15.0
    RECOVERY_UNSAFE = "RECOVERY_UNSAFE"

HOST, PORT = "127.0.0.1", int(os.environ.get("PORT", 8778))  # v1.9: $PORT for cloud hosts
APP_VERSION = "6.4.14"
# v5.62: mobile launcher versions. The Android/iOS wrappers check
# /api/launcher-version on every launch and self-update when these bump.
# Set CRUMBS_LAUNCHER_APK_URL to the public URL of crumbs-world-launcher.apk
# (drop the APK next to the server; it is served as a static file).
LAUNCHER_VERSION_ANDROID = int(os.environ.get("CRUMBS_LAUNCHER_ANDROID", "1"))
LAUNCHER_VERSION_IOS = int(os.environ.get("CRUMBS_LAUNCHER_IOS", "1"))
LAUNCHER_APK_URL = os.environ.get("CRUMBS_LAUNCHER_APK_URL", "")
# HUD 6: the workflow shell is the default in local, private, public,
# Replit, and hosted runs. Set CRUMBS_TESTER_SHELL=0 to open the classic HUD
# during migration or recovery; this flag affects presentation only.
TESTER_SHELL = os.environ.get("CRUMBS_TESTER_SHELL", "1") != "0"
# v5.41: single source of truth for the map-size cap (was 64, hardcoded in
# four places). 500x500 = 250k cells. The client additionally caps tilePx so
# the full-map backing canvas never exceeds 4096px per side (see editor.html).
MAP_MAX = 500
# v6.5: the growing map (Godot Stage 5, ported to the web game's dense
# grid). A map grows one chunk at a time as the hero explores toward its
# edges; new ground is the map seed's own terrain. Growth is append-only
# (east/south) so every existing tile keeps its coordinates — west/north
# growth would shift every NPC, portal, patrol, item, name, trait and
# live MMO position, and is a later step. GROW_MAX is the growth ceiling:
# manual resize/create stay capped at MAP_MAX, only growth goes past it,
# so a 500x500 open world CAN grow (to 1000x1000 at most — 1M cells is
# the largest the whole-grid client model sanely carries).
GROW_CHUNK = 32            # tiles of new ground per growth event
GROW_TRIGGER_TILES = 4     # grow when the hero comes this close to an edge
GROW_MAX = 1000            # growth ceiling per dimension (2x MAP_MAX)
GROW_KINDS = ("overworld", "mmorpg")  # pockets/interiors are bounded rooms
# v5.41: Dijkstra visited-node guard — a cross-map path on 250k cells could
# otherwise explore the whole grid per leg (~seconds); 100k pops bounds the
# worst case while no sane patrol leg ever needs that many.
PATHFIND_VISIT_CAP = 100_000
# v5.41: fog-of-war sight radius. Full-map line_of_sight is ~13s at 500x500
# (measured); maps <=80 wide keep the old full-map behavior, larger maps
# compute sight only within this radius (outside = dark).
SIGHT_RADIUS = 40
# v5.41: PNG export dimension cap — 500x500 at 128px/tile would be a 64k
# image (16GB in RAM). Exports shrink tile size to fit inside this.
EXPORT_MAX_DIM = 4096
# v5.24: unique per process boot. After an update the server re-execs into
# the new files; the page waits for a DIFFERENT instance id (plus the new
# version) instead of mistaking the old process — still answering during
# the restart gap — for "back". This kills the stuck-between-commits state.
INSTANCE_ID = uuid.uuid4().hex
SERVER_ROLE = os.environ.get("CRUMBS_SERVER_ROLE", "harley").strip().lower()


def _normalize_server_role(value):
    """Map user inputs like "server", "relay", and "harley" to the one
    authoritative model: Harley owns state, Cortana is the public relay.
    """
    aliases = {
        "harley": "harley",
        "server": "harley",
        "authoritative": "harley",
        "game": "harley",
        "cortana": "cortana",
        "relay": "cortana",
        "proxy": "cortana",
        "gateway": "cortana",
        "frontdoor": "cortana",
    }
    return aliases.get(str(value or "").strip().lower(), "harley")


SERVER_ROLE = _normalize_server_role(SERVER_ROLE)

# ---- v5.18: in-app self-update -------------------------------------------------
# Lloyd's rule: updates overwrite the old files in place — no more downloading a
# suffixed copy and renaming it by hand. Menu -> Check for updates pulls the
# latest editor.html / crumbs_hud.py / crumbs_core.py / crumbs_recovery.py
# from the repo's main branch and swaps them in atomically, keeping one
# .update-backup of each.
# v5.21: honest errors (which leg failed + fix hint), auto-certifi for a-Shell's
# missing CA certs, changelog in the update dialog, save-before-update, and
# File -> Roll back update to undo an install.
# v5.22.2: the file list grew (crumbs_recovery.py) after phones were already
# on v5.22.x — Check for updates now also offers a *repair* install when an
# update file is missing from disk, even at the current version.
UPDATE_REPO = "lloydnesbit699-cyber/crumbs-world"
UPDATE_BRANCH = "main"
UPDATE_FILES = ["editor.html", "crumbs_hud.py", "crumbs_core.py",
                "crumbs_recovery.py", "melody_agent.py",
                "tools/melody_keyfinder.py"]
# v5.25: the art the thumbnails are painted from. The updater used to ship
# code only, so phones ended up with registry entries (shared_library.json)
# pointing at PNGs that never arrived — every one of those tiles painted a
# permanently blank swatch ("the missing thumbnails"). The update now ships
# the art too, and Check for updates offers a repair install when art
# files are absent from disk.
UPDATE_ART_FILES = [
    "shared_library.json",
    "shared_library/starter_pack.png",
    "sprite_library.json",
    "asset_library/hero_hood.png",
    "asset_library/logo_rata.png",
    "asset_library/portrait_apple.jpg",
    "splash-logo-cw.jpg",
    "asset_library/melody_trueform_portrait.png",
    "asset_library/melody_trueform_f0.png",
    "asset_library/melody_trueform_f1.png",
    "asset_library/melody_trueform_f2.png",
    "asset_library/melody_trueform_f3.png",
    "asset_library/palette.json",
    "asset_library/palette_strip.png",
    "asset_library/tile_band_horizontal.png",
    "asset_library/tile_band_vertical.png",
    "asset_library/tile_fade_horizontal.png",
    "asset_library/tile_fade_vertical.png",
]
UPDATE_ALL_FILES = UPDATE_FILES + UPDATE_ART_FILES

def _update_ssl_context():
    # v5.21: a-Shell's Python ships without CA certificates, so HTTPS to
    # GitHub fails verification out of the box. If certifi is installed
    # (pip install certifi) its bundle is used automatically — no env vars.
    cafile = os.environ.get("SSL_CERT_FILE")
    if not cafile:
        try:
            import certifi
            cafile = certifi.where()
        except ImportError:
            cafile = None
    return ssl.create_default_context(cafile=cafile)


def _update_fetch(name, tries=2):
    # v5.21.2: cache-buster — raw.githubusercontent.com is a CDN whose edge
    # nodes can serve a stale copy for a while after a push (this exact
    # thing bit a phone install of v5.21.1). A unique query string makes
    # every fetch miss the cache and hit origin instead.
    url = (f"https://raw.githubusercontent.com/{UPDATE_REPO}/{UPDATE_BRANCH}/{name}"
           f"?t={int(time.time())}")
    req = urllib.request.Request(url, headers={"User-Agent": "crumbs-hud-updater"})
    ctx = _update_ssl_context()
    last = None
    for _ in range(max(1, tries)):
        try:
            with urllib.request.urlopen(req, timeout=15, context=ctx) as r:
                return r.read()
        except Exception as e:
            last = e
            time.sleep(1)
    raise last


def _update_hint(e):
    # v5.21: the check/apply errors say which leg failed; the hint says the fix.
    n = e.__class__.__name__
    s = str(e).lower()
    if "ssl" in n or "certificate" in s:
        return "in a-Shell run: pip install certifi — then restart the server"
    if "urlerror" in n or "nodename" in s or "name resolution" in s:
        return "is the phone online? raw.githubusercontent.com must be reachable"
    if "timeout" in n or "timed out" in s:
        return "GitHub timed out — try again in a bit"
    return ""


def _update_can_rollback():
    # v5.21: an update is undoable while its .update-backup files survive.
    # v5.25: art files are backed up too, so a rollback restores them.
    return any(os.path.exists(os.path.join(SCRIPT_DIR, n + ".update-backup"))
               for n in UPDATE_ALL_FILES)


def _art_present(name):
    """v5.25: content-aware presence check for update art. A registry file
    that exists but holds zero tiles is as good as missing — the old boot
    bug wrote {"tiles": []} and then everything (backfill, repair check)
    believed the art had arrived."""
    p = os.path.join(SCRIPT_DIR, name)
    if not os.path.exists(p):
        return False
    if name == "shared_library.json":
        try:
            return len(json.load(open(p)).get("tiles", [])) > 0
        except Exception:
            return False
    return True


def _update_missing_files():
    # v5.22.2: update files absent from disk — the repair case. (Phones
    # that updated while the updater's file list was shorter.)
    # v5.25: art files join the check — a phone missing starter_pack.png
    # is a phone with a hundred blank thumbnails, and deserves the same
    # repair offer as a phone missing crumbs_recovery.py.
    return [n for n in UPDATE_ALL_FILES
            if not _art_present(n)]


def _update_disk_version():
    # v5.21.5: what version do the files ON DISK say? If the disk is newer
    # than the running server, an update was installed but the server was
    # never restarted — the check should say "restart", not offer install.
    try:
        with open(os.path.join(SCRIPT_DIR, "crumbs_hud.py"), "rb") as f:
            # APP_VERSION lives near the top, but the header comment block
            # has long lines — 16KB comfortably covers it.
            m = re.search(br'^APP_VERSION\s*=\s*"([^"]+)"', f.read(16384), re.M)
        return m.group(1).decode() if m else None
    except OSError:
        return None


def _upgrade_trust_state(running_version=None, disk_version=None):
    """Fail closed when the running build and the on-disk build disagree.

    The app must not silently serve a stale build after an upgrade or a partial
    file swap. If the disk says a newer version is installed, the running server
    must refuse to start until restarted into the new files. If the disk says an
    older version, the code is ahead of the on-disk files and the server should
    refuse to serve until the mismatch is resolved.
    """
    running_version = str(running_version or APP_VERSION)
    disk_version = disk_version if disk_version is not None else _update_disk_version()
    if disk_version is None:
        return {"status": "disk_unreadable",
                "running": running_version,
                "disk": None,
                "message": "could not read the on-disk APP_VERSION; refusing to start"}
    run_v = _ver_tuple(running_version)
    disk_v = _ver_tuple(disk_version)
    if disk_v > run_v:
        return {"status": "disk_newer",
                "running": running_version,
                "disk": disk_version,
                "message": f"on-disk files are newer ({disk_version}) than the running server ({running_version}) — restart required"}
    if disk_v < run_v:
        return {"status": "running_newer",
                "running": running_version,
                "disk": disk_version,
                "message": f"running code is newer ({running_version}) than the on-disk files ({disk_version}) — unsafe to serve"}
    return {"status": "ok",
            "running": running_version,
            "disk": disk_version,
            "message": "version trust checks out"}


def _validate_art_blob(n, b):
    # v5.25: shared art-blob sanity — JSON must parse, images must carry
    # their magic bytes. Used by the installer and the boot backfill.
    if n.endswith(".json"):
        try:
            json.loads(b.decode("utf-8"))
            return True
        except (ValueError, UnicodeDecodeError):
            return False
    if n.endswith(".png"):
        return b.startswith(b"\x89PNG\r\n\x1a\n")
    if n.endswith((".jpg", ".jpeg")):
        return b.startswith(b"\xff\xd8")
    return bool(b)


def _update_install(blobs):
    # v5.21.5: shared installer — sanity-checks, version-guards, and
    # atomically swaps a {name: bytes} bundle. Used by /api/update/apply
    # (the server downloads) and /api/update/apply-blobs (the page
    # downloads; the browser stays in the foreground, so iOS can't freeze
    # it mid-file the way it freezes a-Shell).
    # v5.21: sanity-check the downloads before swapping — a truncated
    # file must never replace a good one.
    bad = [n for n, b in blobs.items()
           if not b
           or (n == "crumbs_hud.py" and b"APP_VERSION" not in b)
           or (n == "editor.html" and b"<html" not in b.lower())
           or (n == "crumbs_core.py"
               and b"def " not in b and b"class " not in b)
           or (n == "crumbs_recovery.py"
               and b"def " not in b and b"class " not in b)]
    # v5.25: art sanity — JSON must parse, images must carry their magic
    # bytes. A truncated PNG must never replace a good one.
    for n, b in blobs.items():
        if n in bad or n not in UPDATE_ART_FILES:
            continue
        if not _validate_art_blob(n, b):
            bad.append(n)
    if bad:
        return {"ok": False, "leg": "github",
                "error": f"downloaded {', '.join(bad)} looked wrong — old files untouched, try again"}
    # v5.21.2: the download must actually be NEWER than this build.
    # The check may have seen a fresh version while the file fetch
    # hit a stale CDN edge — installing that would be a downgrade,
    # so refuse it and leave the old files alone.
    m = re.search(br'^APP_VERSION\s*=\s*"([^"]+)"', blobs["crumbs_hud.py"], re.M)
    dl_version = m.group(1).decode() if m else None
    # v5.22.2: a same-version install is a *repair*, not a downgrade, when
    # update files are missing from disk (crumbs_recovery.py postdates the
    # updater's old file list). A true downgrade is still refused.
    missing = _update_missing_files()
    if not dl_version or (not _ver_tuple(dl_version) > _ver_tuple(APP_VERSION)
                          and not missing):
        return {"ok": False, "leg": "github",
                "error": f"GitHub served a stale copy (v{dl_version or 'unreadable'}) — old files untouched, try again in a bit"}
    # v5.24: pre-flight — compile the new Python before it touches the
    # disk. A syntax error in a swapped-in crumbs_hud.py would brick the
    # server on the next boot with no page left to roll it back, so refuse
    # the install here instead. This is the "recover cleanly" half of the
    # auto-restart: bad code never becomes the running code.
    for n, b in blobs.items():
        if n.endswith(".py"):
            try:
                compile(b.decode("utf-8"), n, "exec")
            except (SyntaxError, ValueError, UnicodeDecodeError) as e:
                return {"ok": False, "leg": "github",
                        "error": f"downloaded {n} doesn't compile ({e}) — old files untouched, try again"}
    updated = []
    try:
        for n, blob in blobs.items():
            p = os.path.join(SCRIPT_DIR, n)
            # v5.25: art files live in subdirectories — make sure the
            # shelf exists before the atomic swap.
            parent = os.path.dirname(p)
            if parent:
                os.makedirs(parent, exist_ok=True)
            if os.path.exists(p):
                shutil.copy2(p, p + ".update-backup")
            tmp = p + ".update-tmp"
            with open(tmp, "wb") as f:
                f.write(blob)
            os.replace(tmp, p)  # atomic: the same name just gets the new bytes
            updated.append(n)
    except OSError as e:
        return {"ok": False, "error": f"write failed ({e}) — backups kept"}
    return {"ok": True, "updated": updated,
            "can_rollback": True,
            "version": dl_version,
            "note": "restarting into the new build"}


def _schedule_self_restart(reason):
    # v5.24: the update finishes the job — answer first, then re-exec this
    # process into the just-installed files. Same safe path as /api/restart
    # (save dirty work first), plus a __pycache__ purge: without it Python
    # can serve the OLD bytecode under the NEW version number, which is
    # exactly the "stuck between commits" ghost this release kills.
    def _restart():
        time.sleep(0.4)  # let the "ok" reach the page first
        if _save_state["dirty"]:
            _save_now()
        for root, dirs, _files in os.walk(SCRIPT_DIR):
            if "__pycache__" in dirs:
                try:
                    shutil.rmtree(os.path.join(root, "__pycache__"))
                except OSError:
                    pass
        print(f"\n[hud] {reason} — re-execing into the new files")
        os.execv(sys.executable, [sys.executable] + sys.argv)
    threading.Thread(target=_restart, daemon=True).start()


def _ver_tuple(v):
    # v5.21: "5.18.1" -> (5, 18, 1); garbage -> (0,) so it never looks newer.
    try:
        return tuple(int(x) for x in str(v).split("."))
    except ValueError:
        return (0,)


def _relay_allowed(path):
    """Public relay routes are only the read-only, non-authority endpoints.
    Harley owns the real game state; Cortana is the front door, never the
    authority or a direct bypass around per-user vault policy.
    """
    if not path or not isinstance(path, str):
        return False
    safe = {
        "/",
        "/classic",
        "/manifest.webmanifest",
        "/service-worker.js",
        "/api/health",
        "/api/auth/me",
        "/api/auth/login",
        "/api/auth/logout",
        "/api/auth/status",
        "/api/auth/public",
    }
    return path in safe or path.startswith("/api/thumb/") \
        or path.startswith("/api/melody-trueform/")


def _relay_role_policy(path):
    """Return a simple decision object for the public relay model."""
    allowed = _relay_allowed(path)
    return {
        "role": SERVER_ROLE,
        "path": path,
        "allowed": allowed,
        "authority": SERVER_ROLE == "harley",
        "reason": None if allowed else "relay is read-only for public-facing routes",
    }


def _update_changelog(current, limit=5):
    # v5.21: newest-first CHANGELOG.md sections strictly newer than
    # `current`, for the update dialog — Lloyd decides with the notes in
    # front of him.
    raw = _update_fetch("docs/CHANGELOG.md").decode("utf-8", "replace")
    entries, cur = [], None
    cur_v = _ver_tuple(current)

    def flush():
        if cur and _ver_tuple(cur["version"]) > cur_v and len(entries) < limit:
            entries.append(cur)

    for line in raw.splitlines():
        m = re.match(r"##\s+v([\d.]+)\s*(?:[—–-]\s*(.*))?$", line.strip())
        if m:
            flush()
            if len(entries) >= limit:
                break
            # Newest-first: once we reach our own version (or anything
            # older), nothing below it can be newer.
            if _ver_tuple(m.group(1)) <= cur_v:
                cur = None
                break
            cur = {"version": m.group(1), "date": (m.group(2) or "").strip(),
                   "notes": []}
        elif cur is not None:
            cur["notes"].append(line)
    flush()
    for e in entries:
        e["notes"] = "\n".join(e["notes"]).strip()
        if len(e["notes"]) > 1200:
            e["notes"] = e["notes"][:1200] + "…"
    return entries

def _update_remote_version():
    raw = _update_fetch("crumbs_hud.py").decode("utf-8", "replace")
    m = re.search(r'^APP_VERSION\s*=\s*"([^"]+)"', raw, re.M)
    return m.group(1) if m else None
SCHEMA_VERSION = 2  # v5.29: object-layer cells may be {tid,size,hero,flavor,
                      # interactive,role} dicts (legacy int cells migrate on load),
                      # plus height_override + the .portals.json sidecar
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
HTML_PATH = os.path.join(SCRIPT_DIR, "editor.html")
HTML_MIN_PATH = os.path.join(SCRIPT_DIR, "editor.min.html")
# Command Center Stage 2: second owner-only page, same server.
COMMAND_HTML_PATH = os.path.join(SCRIPT_DIR, "command-center.html")
DEFAULT_SAVE = "hud_map.json"


# Bounded, process-local cache for the static editor page. The page itself is
# shared across authenticated users; account data is only fetched through the
# separately authenticated API. Cache keys include nanosecond file metadata,
# version, and shell mode. ETags are hashes of the exact representation sent.
_EDITOR_CACHE = {}
_EDITOR_CACHE_LOCK = threading.RLock()
_EDITOR_CACHE_MAX = 4


def _get_editor_payload(shell_on):
    """Return the stamped editor bytes and their deterministic gzip form."""
    for candidate in (HTML_MIN_PATH, HTML_PATH):
        try:
            if os.path.islink(candidate):
                continue
            before = os.stat(candidate)
            if not os.path.isfile(candidate):
                continue
        except OSError:
            continue
        key = (candidate, getattr(before, "st_mtime_ns", int(before.st_mtime * 1e9)),
               before.st_size, APP_VERSION, bool(shell_on))
        with _EDITOR_CACHE_LOCK:
            hit = _EDITOR_CACHE.get(key)
            if hit is not None:
                return hit

        # A concurrent deploy may replace the file between stat and read.
        # Retry once if its identity changes, then let the next request retry.
        try:
            with open(candidate, "rb") as stream:
                body = stream.read()
            after = os.stat(candidate)
        except OSError:
            continue
        before_stamp = (getattr(before, "st_mtime_ns", int(before.st_mtime * 1e9)),
                        before.st_size)
        after_stamp = (getattr(after, "st_mtime_ns", int(after.st_mtime * 1e9)),
                       after.st_size)
        if before_stamp != after_stamp or len(body) != after.st_size:
            try:
                with open(candidate, "rb") as stream:
                    body = stream.read()
                after = os.stat(candidate)
            except OSError:
                continue
            if len(body) != after.st_size:
                continue
            key = (candidate, getattr(after, "st_mtime_ns", int(after.st_mtime * 1e9)),
                   after.st_size, APP_VERSION, bool(shell_on))

        if (b"%%CRUMBS_VERSION%%" not in body or
                b"%%TESTER_SHELL%%" not in body):
            # A malformed/stale generated file must not mask the readable
            # source page; source failure below becomes a clear 500 response.
            if candidate != HTML_PATH:
                continue
            return None
        body = body.replace(b"%%CRUMBS_VERSION%%", APP_VERSION.encode("utf-8"))
        body = body.replace(b"%%TESTER_SHELL%%", b"1" if shell_on else b"0")
        gzipped = gzip.compress(body, compresslevel=6, mtime=0)
        payload = {
            "body": body,
            "gzipped": gzipped,
            "etag_identity": '"cw-%s"' % hashlib.sha256(body).hexdigest(),
            "etag_gzip": '"cw-%s"' % hashlib.sha256(gzipped).hexdigest(),
        }
        with _EDITOR_CACHE_LOCK:
            _EDITOR_CACHE[key] = payload
            while len(_EDITOR_CACHE) > _EDITOR_CACHE_MAX:
                _EDITOR_CACHE.pop(next(iter(_EDITOR_CACHE)), None)
        return payload
    return None


def _get_command_payload():
    """Command Center Stage 2: stamped command-center bytes + gzip form.

    Same cache/stamp/gzip/ETag pattern as _get_editor_payload (shared
    cache — keys include the candidate path, so the two pages never
    collide). Version token only; the command center has no shell mode.
    """
    candidate = COMMAND_HTML_PATH
    try:
        if os.path.islink(candidate):
            return None
        before = os.stat(candidate)
        if not os.path.isfile(candidate):
            return None
    except OSError:
        return None
    key = (candidate, getattr(before, "st_mtime_ns", int(before.st_mtime * 1e9)),
           before.st_size, APP_VERSION)
    with _EDITOR_CACHE_LOCK:
        hit = _EDITOR_CACHE.get(key)
        if hit is not None:
            return hit
    # A concurrent deploy may replace the file between stat and read.
    # Retry once if its identity changes, then let the next request retry.
    try:
        with open(candidate, "rb") as stream:
            body = stream.read()
        after = os.stat(candidate)
    except OSError:
        return None
    before_stamp = (getattr(before, "st_mtime_ns", int(before.st_mtime * 1e9)),
                    before.st_size)
    after_stamp = (getattr(after, "st_mtime_ns", int(after.st_mtime * 1e9)),
                   after.st_size)
    if before_stamp != after_stamp or len(body) != after.st_size:
        try:
            with open(candidate, "rb") as stream:
                body = stream.read()
            after = os.stat(candidate)
        except OSError:
            return None
        if len(body) != after.st_size:
            return None
        key = (candidate, getattr(after, "st_mtime_ns", int(after.st_mtime * 1e9)),
               after.st_size, APP_VERSION)
    if b"%%CRUMBS_VERSION%%" not in body:
        # A malformed/stale generated file must not mask the readable
        # source page; source failure below becomes a clear 500 response.
        return None
    body = body.replace(b"%%CRUMBS_VERSION%%", APP_VERSION.encode("utf-8"))
    gzipped = gzip.compress(body, compresslevel=6, mtime=0)
    payload = {
        "body": body,
        "gzipped": gzipped,
        "etag_identity": '"cw-%s"' % hashlib.sha256(body).hexdigest(),
        "etag_gzip": '"cw-%s"' % hashlib.sha256(gzipped).hexdigest(),
    }
    with _EDITOR_CACHE_LOCK:
        _EDITOR_CACHE[key] = payload
        while len(_EDITOR_CACHE) > _EDITOR_CACHE_MAX:
            _EDITOR_CACHE.pop(next(iter(_EDITOR_CACHE)), None)
    return payload


def _accepts_gzip(header):
    """Parse Accept-Encoding tokens and honor explicit gzip;q=0."""
    encodings = {}
    for item in (header or "").lower().split(","):
        fields = [part.strip() for part in item.split(";")]
        coding = fields[0]
        if not coding:
            continue
        quality = 1.0
        for field in fields[1:]:
            if field.startswith("q="):
                try:
                    quality = float(field[2:])
                except ValueError:
                    quality = 0.0
        encodings[coding] = max(0.0, min(1.0, quality))
    if "gzip" in encodings:
        return encodings["gzip"] > 0
    return encodings.get("*", 0.0) > 0


def _etag_matches(header, etag):
    """Match If-None-Match lists, wildcard, and weak validator syntax."""
    for candidate in (header or "").split(","):
        candidate = candidate.strip()
        if candidate == "*":
            return True
        if candidate.startswith("W/"):
            candidate = candidate[2:].strip()
        if candidate == etag:
            return True
    return False


def _persistence_warning():
    """Explain the known data-loss risk on ephemeral Cloud Run filesystems."""
    if os.environ.get("K_SERVICE"):
        return ("Cloud Run detected: this build stores worlds and accounts on "
                "the container filesystem, which may be replaced during a "
                "deployment. Treat saves as at risk until durable storage is "
                "configured; download backups before deploying.")
    return None

# Phase 2A: persistent recovery lives beside the project, independent of the process.
_recovery_store = CheckpointStore(SCRIPT_DIR) if CheckpointStore else None
_recovery = RecoverySupervisor(_recovery_store) if _recovery_store else None
# Phase 3B: set once the server has served its first HTTP request.
_server_served_first_request = False
LAYERS = ("tiles", "objects", "collision")
# v5.29: the page's tab names are not layer names — "characters" paints onto
# the objects layer, "colors" onto the tiles layer. The client sends the real
# layer now, but the server still accepts the tab aliases so a paint request
# can never 400 (and "poof" the optimistic preview) over a naming mismatch.
_LAYER_ALIASES = {"characters": "objects", "colors": "tiles"}

# ---- v5.29: atomic JSON writes -------------------------------------------------
# Painting autosaves every 30s; a crash or a concurrent read must never meet
# a half-written sidecar. Write to a temp file in the same directory, flush
# it to disk, then os.replace() it over the target — the rename is atomic,
# so readers always see the old file or the new file, never a torn one.
# NOTE: this def lives up here (not with the other save helpers) because
# _load_custom_tiles() runs at import time (line ~2858) and reaches
# _save_custom_registry() whenever custom tiles exist on disk — a later def
# would NameError the whole process on startup for exactly the users who
# have custom art.
def _atomic_write_json(path, doc):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(doc, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)

PUBLIC_MODE = False
FUNNEL_MODE = False
PUBLIC_WRITE_KEY = ""
WRITE_KEY_HEADER = "X-Crumbs-Key"
WRITE_KEY_QUERY = "key"

# ---- v5.27: accounts, sessions, private vaults, the Commons -----------------
# Multi-user: every account gets a private vault (vaults/<username>/); every
# authenticated user also shares the Commons world (vaults/__commons__/),
# shared-turns style (A saves, B refreshes and sees it — no live sync).
# Access gate, not encryption: passwords are PBKDF2 hashes so a reset is
# always possible. Local mode (no --public) skips all of this — single-user
# behavior there is byte-for-byte what it was.
#
# Custom-tile shelf rule: EACH vault has its own custom_tiles/ shelf.
# Private custom tiles never appear in the Commons (and vice versa), so one
# player's imports can't paint "?" missing-art on another player's screen.
# The shipped shared_library/ shelf stays global for everyone.
#
# Owner break-glass: set CRUMBS_OWNER_PASSWORD and restart — the owner's
# password is reset to it even when users.json already exists.
_VAULTS_DIRNAME = "vaults"
_COMMONS_VAULT = "__commons__"
_USERS_FILE = os.path.join(SCRIPT_DIR, "users.json")
_SECRET_FILE = os.path.join(SCRIPT_DIR, ".crumbs_secret")
_SESSION_COOKIE = "crumbs_sid"
_SESSION_DAYS = 30
_PBKDF2_ROUNDS = 200000
_USERNAME_RE = re.compile(r"^[a-z0-9_-]{3,24}$")
_MIN_PASSWORD_LEN = 6
_MAX_PASSWORD_LEN = 1024
# v5.27: login brute-force armor — 5 attempts per minute per IP, then 429.
_RL_LOGIN = (5, 60)

_vault_lock = threading.RLock()   # held for whole /api/* requests in public mode
# Auth break-test: auth requests serialize on their own lock (see the
# /api/auth/ exemptions in do_GET/do_POST) — a slow auth request must
# never freeze the game API, but users.json still needs auth requests
# serialized against each other.
_auth_lock = threading.RLock()
_vault_states = {}                # vault_id -> {global_name: object}
_active_vault = None              # vault_id whose objects the globals point at
_active_custom_tids = set()       # custom tile ids currently registered in assets
_histories = {}                   # username -> HistoryManager (per-user undo)
_histories_last = {}            # (username, vault_id) -> last-use epoch
_HISTORY_IDLE_SECS = 30 * 60    # v5.42.1: stacks idle this long are evicted


# ---- v5.42.1: grid revision + height-grid cache ------------------------------
# The height grid is a pure function of (tiles, objects, height overrides,
# tile art) — but at 500x500 it costs ~1s to recompute, and the client
# refetches it after every undo/redo. _grid_rev identifies the grid
# content: it bumps on every mutation (via _mark_dirty, the one choke point
# every mutating path already calls, plus explicit bumps where grids are
# swapped wholesale). Undo/redo restore the rev recorded on the command, so
# stepping back to a previously-seen state is a cache HIT instead of a
# recompute — the cache keeps a few recent revs for exactly this.
# Same rev <=> same mutation history ==> same content: no false hits.
# (Defined up here because _save_custom_registry runs at import.)
_grid_rev = 0
_height_cache = {}  # rev -> grid; bounded below
_HEIGHT_CACHE_MAX = 4  # worst case ~4 big grids; old code kept 50 full maps


def _bump_grid_rev():
    """Grid content changed out from under the cache — next read recomputes."""
    global _grid_rev
    _grid_rev += 1


def _set_grid_rev(rev):
    """Restore a previously-recorded rev (undo/redo). Unknown rev: no-op."""
    global _grid_rev
    if isinstance(rev, int) and rev >= 0:
        _grid_rev = rev


def _height_grid_cached():
    """core.height_grid(world), cached by grid rev. Mutations invalidate via
    _bump_grid_rev; undo/redo restore the rev so they hit the cache."""
    g = _height_cache.get(_grid_rev)
    if g is None:
        g = core.height_grid(world)
        _height_cache[_grid_rev] = g
        while len(_height_cache) > _HEIGHT_CACHE_MAX:
            _height_cache.pop(next(iter(_height_cache)))
    return g


def _sync_rev_from_stack(stack, which):
    """After undo/redo the live grids are exactly the top command's recorded
    before/after state — adopt its rev so the height cache hits."""
    if stack:
        _set_grid_rev(getattr(
            stack[-1], "_rev_before" if which == "before" else "_rev_after",
            None))


def _vaults_dir():
    d = os.path.join(SCRIPT_DIR, _VAULTS_DIRNAME)
    os.makedirs(d, exist_ok=True)
    return d


def _user_vault_dir(username):
    return os.path.join(_vaults_dir(), username)


def _commons_dir():
    return os.path.join(_vaults_dir(), _COMMONS_VAULT)


def _vault_dir_for(vault_id):
    if vault_id == _COMMONS_VAULT:
        return _commons_dir()
    return _user_vault_dir(vault_id)


def _vault_base():
    """Directory user data reads/writes for. Local mode: SCRIPT_DIR (unchanged)."""
    if not PUBLIC_MODE or not _active_vault:
        return SCRIPT_DIR
    return _vault_dir_for(_active_vault)


def _vpath(*parts):
    return os.path.join(_vault_base(), *parts)


def _valid_username(name):
    return bool(_USERNAME_RE.match(name or "")) and name != _COMMONS_VAULT


# -- password hashing (stdlib only) -------------------------------------------
def _new_salt():
    return secrets.token_hex(16)


def _hash_password(password, salt_hex):
    if not isinstance(password, str) or len(password) > _MAX_PASSWORD_LEN:
        raise ValueError("password is too long")
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"),
                               bytes.fromhex(salt_hex), _PBKDF2_ROUNDS).hex()


def _verify_password(password, rec):
    if not isinstance(password, str) or len(password) > _MAX_PASSWORD_LEN:
        return False
    try:
        want = _hash_password(password, rec["salt"])
    except (KeyError, ValueError):
        return False
    return hmac.compare_digest(want, rec.get("hash", ""))


# -- email + two-factor auth (TOTP, stdlib only) ------------------------------
# v5.30: public signup requires an email; 2FA is optional per user.
# The Charter: a 2FA secret is a private thing — it lives in users.json next
# to the password hashes (server-side only, never in the repo), and it is
# never logged, never echoed, never sent anywhere but the setup response
# that the logged-in owner of the account is looking at.

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _valid_email(email):
    email = (email or "").strip()
    return bool(_EMAIL_RE.match(email)) and len(email) <= 254


# v5.32: phone is optional on signup — blank/None is fine. When given,
# allow the usual dialing characters and cap the length. The number is
# stored UNVERIFIED: there is no SMS provider, and 2FA is TOTP
# (authenticator-app) based, so for now it's informational only.
_PHONE_RE = re.compile(r"^\+?[0-9()\-.\s]+$")


def _valid_phone(phone):
    phone = (phone or "").strip()
    if not phone:
        return True
    return (bool(_PHONE_RE.match(phone)) and len(phone) <= 32
            and any(ch.isdigit() for ch in phone))


def _normalize_phone(phone):
    raw = str(phone or "").strip()
    digits = "".join(ch for ch in raw if ch.isdigit())
    return ("+" if raw.startswith("+") else "") + digits


# Account recovery challenges are short-lived and memory-only. They carry
# contact hashes and code hashes, never the raw code or delivery credentials.
_AUTH_RECOVERY_TTL = 600
_AUTH_RECOVERY_MAX_ATTEMPTS = 5
_AUTH_RECOVERY_PER_CONTACT = (3, 3600)  # provider-cost guard: sends/hour
_AUTH_RECOVERY_GLOBAL = (30, 3600)      # keeps SMS/email spend bounded
_auth_recovery_challenges = {}
_auth_recovery_sends = {}
_auth_recovery_lock = threading.Lock()


def _recovery_contact(method, value):
    value = str(value or "").strip()
    if method == "email":
        value = value.lower()
        return value if _valid_email(value) else None
    if method == "phone":
        if not _valid_phone(value):
            return None
        normalized = _normalize_phone(value)
        digits = normalized.lstrip("+")
        return normalized if (normalized.startswith("+")
                              and digits.isdigit()
                              and 8 <= len(digits) <= 15) else None
    return None


def _recovery_provider_ready(method):
    if method == "email":
        return bool(os.environ.get("CRUMBS_RECOVERY_SMTP_HOST", "").strip()
                    and os.environ.get("CRUMBS_RECOVERY_SMTP_FROM", "").strip())
    if method == "phone":
        return all(os.environ.get(k, "").strip() for k in (
            "CRUMBS_RECOVERY_TWILIO_ACCOUNT_SID",
            "CRUMBS_RECOVERY_TWILIO_KEY_SID",
            "CRUMBS_RECOVERY_TWILIO_KEY_SECRET",
            "CRUMBS_RECOVERY_TWILIO_FROM"))
    return False


def _recovery_send_allowed(method, contact):
    now = time.monotonic()
    digest = hashlib.sha256((method + ":" + contact).encode("utf-8")).hexdigest()
    key = ("contact", digest)
    with _auth_recovery_lock:
        for k, times in list(_auth_recovery_sends.items()):
            fresh = [t for t in times if now - t < 3600]
            if fresh:
                _auth_recovery_sends[k] = fresh
            else:
                _auth_recovery_sends.pop(k, None)
        per_limit, window = _AUTH_RECOVERY_PER_CONTACT
        global_limit, global_window = _AUTH_RECOVERY_GLOBAL
        per_contact = _auth_recovery_sends.get(key, [])
        global_sends = _auth_recovery_sends.get(("global", "all"), [])
        if len(per_contact) >= per_limit or len(global_sends) >= global_limit:
            return False
        per_contact.append(now)
        global_sends.append(now)
        _auth_recovery_sends[key] = per_contact
        _auth_recovery_sends[("global", "all")] = global_sends
    return True


def _send_auth_recovery_code(method, destination, code):
    message = ("Your Crumbs World verification code is " + code +
               ". It expires in 10 minutes. If you did not request this, ignore this message.")
    if method == "email":
        host = os.environ["CRUMBS_RECOVERY_SMTP_HOST"].strip()
        sender = os.environ["CRUMBS_RECOVERY_SMTP_FROM"].strip()
        port = int(os.environ.get("CRUMBS_RECOVERY_SMTP_PORT", "587"))
        user = os.environ.get("CRUMBS_RECOVERY_SMTP_USER", "")
        password = os.environ.get("CRUMBS_RECOVERY_SMTP_PASSWORD", "")
        if bool(user) != bool(password):
            raise RuntimeError("SMTP credentials must be configured together")
        from email.message import EmailMessage
        msg = EmailMessage()
        msg["Subject"] = "Crumbs World account recovery code"
        msg["From"] = sender
        msg["To"] = destination
        msg.set_content(message)
        if port == 465:
            with smtplib.SMTP_SSL(host, port, timeout=12,
                                  context=ssl.create_default_context()) as smtp:
                if user:
                    smtp.login(user, password)
                smtp.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=12) as smtp:
                smtp.ehlo()
                smtp.starttls(context=ssl.create_default_context())
                smtp.ehlo()
                if user:
                    smtp.login(user, password)
                smtp.send_message(msg)
        return
    if method == "phone":
        account_sid = os.environ["CRUMBS_RECOVERY_TWILIO_ACCOUNT_SID"].strip()
        key_sid = os.environ["CRUMBS_RECOVERY_TWILIO_KEY_SID"].strip()
        key_secret = os.environ["CRUMBS_RECOVERY_TWILIO_KEY_SECRET"].strip()
        sender = os.environ["CRUMBS_RECOVERY_TWILIO_FROM"].strip()
        url = ("https://api.twilio.com/2010-04-01/Accounts/" +
               account_sid + "/Messages.json")
        payload = urlencode({"To": destination, "From": sender, "Body": message}).encode()
        auth = base64.b64encode((key_sid + ":" + key_secret).encode()).decode("ascii")
        req = urllib.request.Request(url, data=payload, headers={
            "Authorization": "Basic " + auth,
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "CrumbsWorld-Recovery"})
        with urllib.request.urlopen(req, timeout=12,
                                   context=ssl.create_default_context()) as response:
            if response.status < 200 or response.status >= 300:
                raise RuntimeError("SMS provider rejected the message")
        return
    raise RuntimeError("unsupported recovery delivery method")


def _auth_recovery_contact_hash(method, contact):
    return hashlib.sha256((method + "\0" + contact).encode("utf-8")).hexdigest()


def _auth_recovery_issue(kind, usernames, method, contact, code):
    now = time.monotonic()
    token = secrets.token_urlsafe(24)
    rec = {"kind": kind, "usernames": list(usernames), "method": method,
           "contact_hash": _auth_recovery_contact_hash(method, contact),
           "code_hash": hashlib.sha256((token + ":" + code).encode()).hexdigest(),
           "expires": now + _AUTH_RECOVERY_TTL, "attempts": 0}
    with _auth_recovery_lock:
        for old, value in list(_auth_recovery_challenges.items()):
            if now >= value["expires"]:
                _auth_recovery_challenges.pop(old, None)
        if len(_auth_recovery_challenges) >= 5000:
            return None
        _auth_recovery_challenges[token] = rec
    return token


def _auth_recovery_redeem(token, code):
    with _auth_recovery_lock:
        rec = _auth_recovery_challenges.get(token)
        if not rec or time.monotonic() >= rec["expires"]:
            _auth_recovery_challenges.pop(token, None)
            return None
        rec["attempts"] += 1
        candidate = hashlib.sha256((token + ":" + str(code or "")).encode()).hexdigest()
        if not hmac.compare_digest(candidate, rec["code_hash"]):
            if rec["attempts"] >= _AUTH_RECOVERY_MAX_ATTEMPTS:
                _auth_recovery_challenges.pop(token, None)
            return None
        _auth_recovery_challenges.pop(token, None)
        return rec


def _auth_recovery_delivery_worker(method, destination, code):
    try:
        _send_auth_recovery_code(method, destination, code)
    except Exception as exc:
        # Provider exceptions can contain destination or request details.
        # Keep those out of the public response and application log.
        print("[auth-recovery] delivery failed (" + exc.__class__.__name__ + ")")


def _new_totp_secret():
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii")


def _totp_code(secret_b32, t=None):
    """RFC 6238 TOTP: 6 digits, SHA1, 30-second steps."""
    key = base64.b32decode(secret_b32)
    counter = int((time.time() if t is None else t) // 30)
    mac = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    off = mac[-1] & 0x0F
    num = struct.unpack(">I", mac[off:off + 4])[0] & 0x7FFFFFFF
    return f"{num % 1_000_000:06d}"


def _totp_verify(secret_b32, code, window=1):
    """Accept codes from the previous/current/next step (clock skew)."""
    code = str(code or "").strip().replace(" ", "")
    if not (code.isdigit() and len(code) == 6):
        return False
    try:
        now = int(time.time())
        for step in range(-window, window + 1):
            if hmac.compare_digest(
                    _totp_code(secret_b32, now + step * 30), code):
                return True
    except (ValueError, TypeError, base64.binascii.Error):
        return False
    return False


def _new_recovery_codes(n=8):
    """One-time backup codes for 2FA lockout. Shown once; stored hashed."""
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"  # no look-alikes
    codes = []
    for _ in range(n):
        raw = "".join(secrets.choice(alphabet) for _ in range(10))
        codes.append(raw[:5] + "-" + raw[5:])
    return codes


def _hash_recovery(code):
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


# 2FA login challenges: short-lived and consumed on success. A wrong code
# does NOT burn the challenge — phone typos shouldn't force a full re-login —
# but the login rate limiter (5/min/IP) bounds guessing against it, and it
# expires after 5 minutes regardless.
_2fa_challenges = {}
_2fa_lock = threading.Lock()
_2FA_CHALLENGE_TTL = 300


def _2fa_issue(username):
    token = secrets.token_urlsafe(24)
    with _2fa_lock:
        _2fa_challenges[token] = (username, time.monotonic() + _2FA_CHALLENGE_TTL)
    return token


def _2fa_peek(token):
    """Username for a live challenge, or None. Does not consume it."""
    with _2fa_lock:
        rec = _2fa_challenges.get(token)
    if not rec:
        return None
    username, exp = rec
    return username if time.monotonic() < exp else None


def _2fa_redeem(token):
    """Consume a challenge (call only after the code verified)."""
    with _2fa_lock:
        rec = _2fa_challenges.pop(token, None)
    if not rec:
        return None
    username, exp = rec
    return username if time.monotonic() < exp else None


# -- v5.56: owner device registration --------------------------------------
# Lloyd's call: the owner login is hard-coded to his devices. A correct
# password alone is never enough — the request must also present a device
# token cookie for a registered device. Devices enroll via one-time codes
# issued from a registered device (or the write-key backdoor); the owner
# lists/revokes them in the Users panel. The first owner login after this
# ships auto-registers that device (the one-time "backdoor"); after that,
# unregistered devices get a generic bad-login — never a hint about which
# half (password vs device) failed.
_DEVICE_COOKIE = "crumbs_dev"
_DEVICE_DAYS = 365
_ENROLL_TTL = 600  # one-time enrollment codes live 10 minutes
_enroll_codes = {}  # sha256(code) -> (username, expires_monotonic)
_enroll_lock = threading.Lock()


def _device_token_hash(tok):
    return hashlib.sha256(tok.encode("utf-8")).hexdigest()


# -- login-security package: front-door one-time login tokens --------------
# The front door (https://nesbitsfixit.com/crumbs-world/) logs a player in
# and hands them to the game with a single-use token in the URL fragment.
# A token proves the password only — the owner device gate still applies at
# redemption (see /api/auth/token/login). Only the token hash is stored.
FRONTDOOR_ORIGIN = "https://nesbitsfixit.com"
_LOGIN_TOKEN_TTL = 300  # one-time login tokens live 5 minutes
_login_tokens = {}  # sha256(token) -> (username, expires_monotonic)
_login_token_lock = threading.Lock()


def _login_token_issue(username):
    """Mint a single-use login token for username. Returns the plaintext."""
    tok = secrets.token_urlsafe(32)
    with _login_token_lock:
        _login_tokens[_device_token_hash(tok)] = (
            username, time.monotonic() + _LOGIN_TOKEN_TTL)
    return tok


def _login_token_redeem(token):
    """Consume a login token (single-use). Returns the username or None."""
    h = _device_token_hash(token or "")
    with _login_token_lock:
        rec = _login_tokens.pop(h, None)
    if not rec:
        return None
    username, exp = rec
    return username if time.monotonic() < exp else None


def _owner_username_of(users):
    for name, rec in users.items():
        if isinstance(rec, dict) and rec.get("is_owner"):
            return name
    return None


def _owner_devices(users):
    """Registered device records for the owner (list of dicts)."""
    name = _owner_username_of(users)
    rec = users.get(name) if name else None
    devs = (rec or {}).get("devices")
    return devs if isinstance(devs, list) else []


def _device_token_ok(users, token):
    """Constant-time check of a presented device token. Returns the device
    record on success (refreshing last_seen), else None."""
    if not token:
        return None
    want = _device_token_hash(token)
    for dev in _owner_devices(users):
        if not isinstance(dev, dict):
            continue
        if hmac.compare_digest(str(dev.get("token_hash", "")), want):
            dev["last_seen"] = int(time.time())
            _save_users(users)
            return dev
    return None


def _device_label_from_ua(ua):
    ua = (ua or "").lower()
    if "iphone" in ua:
        return "iPhone"
    if "ipad" in ua:
        return "iPad"
    if "android" in ua:
        return "Android"
    if "macintosh" in ua or "mac os" in ua:
        return "Mac"
    if "windows" in ua:
        return "Windows PC"
    if "linux" in ua:
        return "Linux"
    return "Browser"


def _register_device(users, username, label=None):
    """Enroll a new device for the owner. Returns (record, raw_token) —
    the raw token is shown once; only its hash is stored."""
    name = _owner_username_of(users)
    rec = users.get(name) if name else None
    if not isinstance(rec, dict) or name != username:
        return None, None
    raw = secrets.token_urlsafe(32)
    dev = {"id": secrets.token_hex(8),
           "label": (label or "").strip()[:40] or "Device",
           "token_hash": _device_token_hash(raw),
           "created": int(time.time()),
           "last_seen": int(time.time())}
    devs = rec.get("devices")
    if not isinstance(devs, list):
        devs = rec["devices"] = []
    devs.append(dev)
    _save_users(users)
    return dev, raw


def _device_cookie_value(raw_token):
    return (f"{_DEVICE_COOKIE}={raw_token}"
            f"; HttpOnly; Path=/; SameSite=Lax; Max-Age={_DEVICE_DAYS * 86400}"
            + ("; Secure" if FUNNEL_MODE else ""))


def _enroll_issue(username):
    """Mint a one-time enrollment code for username. Returns the plaintext
    code (shown once); only its hash is kept, 10-minute TTL."""
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"  # no look-alikes
    code = "".join(secrets.choice(alphabet) for _ in range(8))
    with _enroll_lock:
        _enroll_codes[_device_token_hash(code)] = (
            username, time.monotonic() + _ENROLL_TTL)
    return code


def _enroll_peek(code):
    h = _device_token_hash(str(code or "").strip().lower())
    with _enroll_lock:
        rec = _enroll_codes.get(h)
        if not rec:
            return None
        username, exp = rec
        if time.monotonic() > exp:
            del _enroll_codes[h]
            return None
        return username


def _enroll_redeem(code):
    h = _device_token_hash(str(code or "").strip().lower())
    with _enroll_lock:
        rec = _enroll_codes.pop(h, None)
    if not rec:
        return None
    username, exp = rec
    return username if time.monotonic() < exp else None


# v5.36: signup-time optional 2FA enrollment. prepare validates everything
# like /api/auth/signup but creates nothing; confirm finishes the job. The
# password never rides a ticket — the pending record lives server-side,
# short-lived and single-use, mirroring the 2FA challenge pattern above.
_signup_pending = {}  # ticket -> (record dict, expiry monotonic)
_signup_lock = threading.Lock()
_SIGNUP_TTL = 600  # 10 minutes to scan the key and type the code


def _signup_pending_issue(rec):
    """Park a validated signup; returns the single-use ticket."""
    ticket = secrets.token_urlsafe(32)
    with _signup_lock:
        _signup_pending[ticket] = (rec, time.monotonic() + _SIGNUP_TTL)
    return ticket


def _signup_pending_peek(ticket):
    """Record for a live ticket, or None. Does not consume it — a mistyped
    code shouldn't force the whole signup over."""
    with _signup_lock:
        rec = _signup_pending.get(ticket)
    if not rec:
        return None
    data, exp = rec
    return data if time.monotonic() < exp else None


def _signup_pending_redeem(ticket):
    """Consume a pending signup (call only when the account is about to be
    created)."""
    with _signup_lock:
        rec = _signup_pending.pop(ticket, None)
    if not rec:
        return None
    data, exp = rec
    return data if time.monotonic() < exp else None


def _totp_otpauth_url(username, secret):
    """The otpauth:// URL authenticator apps scan (or the user types)."""
    label = f"CrumbsHUD:{username}"
    return (f"otpauth://totp/{label}?secret={secret}"
            f"&issuer=CrumbsHUD&algorithm=SHA1&digits=6&period=30")


def _protect_private_file(path):
    """Restrict persisted account material to this service account/admins."""
    try:
        if os.name != "nt":
            os.chmod(path, 0o600)
            return
        account = os.environ.get("USERDOMAIN", "")
        username = os.environ.get("USERNAME", "")
        account = (account + "\\" if account else "") + username
        if not account:
            raise OSError("could not determine the Windows service account")
        icacls = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"),
                              "System32", "icacls.exe")
        result = subprocess.run(
            [icacls, path, "/inheritance:r", "/grant:r", account + ":F",
             "*S-1-5-18:F", "*S-1-5-32-544:F"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            check=False)
        if result.returncode:
            raise OSError("icacls rejected the private-file ACL")
    except OSError as exc:
        print("[auth] could not restrict private account file permissions: "
              + exc.__class__.__name__)


def _load_users():
    try:
        with open(_USERS_FILE) as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_users(users):
    # v5.61.0: PR safety — Lloyd's call. Keep timestamped backups of users.json
    # so playtester profiles survive a wipe/reset. Retain the 10 most recent.
    import time, glob
    if os.path.exists(_USERS_FILE):
        ts = time.strftime("%Y%m%d-%H%M%S")
        bak = _USERS_FILE + "." + ts + ".bak"
        try:
            import shutil
            shutil.copy2(_USERS_FILE, bak)
            _protect_private_file(bak)
            # prune old backups, keep 10
            baks = sorted(glob.glob(_USERS_FILE + ".*.bak"))
            for old in baks[:-10]:
                try: os.remove(old)
                except OSError: pass
        except OSError:
            pass
    tmp = _USERS_FILE + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(users, f, indent=1)
    _protect_private_file(tmp)
    os.replace(tmp, _USERS_FILE)
    _protect_private_file(_USERS_FILE)


def _create_user(username, password, email=None, phone=None, is_owner=False):
    """-> (ok, error). Writes the record and makes the vault dir. No session.

    Email, when given, must be unique across accounts — one account per
    email keeps password-reset and abuse handling sane later.
    Phone is optional and stored unverified (no SMS provider; 2FA is TOTP).
    """
    users = _load_users()
    if username in users:
        return False, "name taken"
    email = (email or "").strip().lower()
    if email:
        for rec in users.values():
            if isinstance(rec, dict) and rec.get("email") == email:
                return False, "email taken"
    phone = (phone or "").strip()
    if phone and not _valid_phone(phone):
        return False, "bad phone"
    salt = _new_salt()
    users[username] = {"salt": salt,
                       "hash": _hash_password(password, salt),
                       "email": email,
                       "phone": phone,
                       "created": datetime.now(timezone.utc).isoformat(),
                       "is_owner": is_owner, "token_version": 0,
                       "world": "private"}
    _save_users(users)
    os.makedirs(_user_vault_dir(username), exist_ok=True)
    # v5.52.0: every new signup gets the 48h Pro taste — trial starts once,
    # never resets, 100-call total budget caps Lloyd's cost.
    try:
        _melody_agent.trial_start(SCRIPT_DIR, username)
    except Exception:
        pass
    _log_event(f"account created: {username}")
    return True, ""


def _owner_username():
    for name, rec in _load_users().items():
        if isinstance(rec, dict) and rec.get("is_owner"):
            return name
    return None


# -- server secret + sessions ---------------------------------------------------
def _get_secret():
    try:
        with open(_SECRET_FILE, "rb") as f:
            s = f.read().strip()
        if len(s) >= 32:
            _protect_private_file(_SECRET_FILE)
            return s
    except OSError:
        pass
    s = secrets.token_bytes(32)
    try:
        fd = os.open(_SECRET_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(s)
        _protect_private_file(_SECRET_FILE)
    except OSError as e:
        print(f"[auth] could not persist server secret: {e}")
    return s


def _make_session_token(username, token_version):
    user_b64 = base64.urlsafe_b64encode(username.encode()).decode()
    exp = int(time.time()) + _SESSION_DAYS * 86400
    payload = f"{user_b64}.{exp}.{int(token_version)}"
    sig = hmac.new(_get_secret(), payload.encode(),
                   hashlib.sha256).hexdigest()
    return f"{payload}.{sig}"


def _verify_session_token(token):
    """-> username, or None. Checks signature, expiry, and token version
    (bumped on every password change, killing stolen cookies)."""
    try:
        user_b64, exp, ver, sig = token.split(".")
        payload = f"{user_b64}.{exp}.{ver}"
        want = hmac.new(_get_secret(), payload.encode(),
                        hashlib.sha256).hexdigest()
        if not hmac.compare_digest(want, sig):
            return None
        if int(exp) < time.time():
            return None
        username = base64.urlsafe_b64decode(user_b64.encode()).decode()
    except (ValueError, TypeError):
        return None
    rec = _load_users().get(username)
    if not isinstance(rec, dict):
        return None
    if int(rec.get("token_version", 0)) != int(ver):
        return None  # password changed since this cookie was minted
    return username


def _session_cookie_value(username, token_version):
    return (f"{_SESSION_COOKIE}={_make_session_token(username, token_version)}"
            f"; HttpOnly; Path=/; SameSite=Lax; Max-Age={_SESSION_DAYS * 86400}"
            + ("; Secure" if FUNNEL_MODE else ""))


def _clear_session_cookie_value():
    return (f"{_SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0"
            + ("; Secure" if FUNNEL_MODE else ""))


# -- vault state switching ------------------------------------------------------
# The server keeps its world in module globals. In public mode each request
# activates its vault first: the current vault's objects are stashed (by
# reference — no copying), the target vault's are restored, or fresh-loaded
# from disk on first touch. The lock is held for the whole request, so two
# threads can never interleave globals mid-handler.
_VAULT_SCOPED = (
    "world",
    "_custom_tiles",
    "_patrols", "_patrol_seq",
    "_missions", "_mission_seq", "mission_run",
    "_items", "_item_seq", "_item_cells",
    "_tile_traits",  # v5.35: Phase 2 — per-tile-type traits (vault-wide)
    "_npcs", "_npc_seq",
    "_hero_inv", "_gold", "_equipped", "_npc_near",
    "rules", "game_rules", "_game_seq",
    "traits_grid",
    "world_profile", "_meters", "_inv", "_nature_mods", "_tick_n",
    "object_names",
    "_events",
    "hero_override",
    "map_meta",
    "play",
    "_rule_mods", "_rule_shown", "_rule_keys", "_rule_over",
    "_save_state",
    "_current_map",
    "_recovery_store", "_recovery",
    "_thumb_cache",
    "_neighbors",  # v5.42: per-map edge links follow the vault
    "_portals",    # v5.42: per-map portal links follow the vault too
)
# NOTE: `history` is deliberately NOT vault-scoped — undo stacks are per
# (username, world), so one player's undo in the Commons can never revert
# another player's paints, and a private snapshot can never leak across a
# world switch. `assets` stays global (built-in + shared shelf); each
# vault's custom tiles are swapped in/out of it on activation.


def _vault_stash_current():
    slot = {k: globals()[k] for k in _VAULT_SCOPED}
    slot["__custom_tids"] = set(_active_custom_tids)
    slot["__next_tile_id"] = assets.next_tile_id
    _vault_states[_active_vault] = slot


def _vault_restore(slot):
    g = globals()
    for k in _VAULT_SCOPED:
        g[k] = slot[k]
    _vault_swap_custom_tiles(slot["__custom_tids"])
    assets.next_tile_id = slot["__next_tile_id"]


def _vault_swap_custom_tiles(want_tids):
    """Unregister the old vault's customs from the shared AssetManager and
    register this vault's. Built-in + shared shelf tiles are never touched."""
    global _active_custom_tids
    old = set(_active_custom_tids) if _active_custom_tids else set()
    for tid in old:
        assets.tiles.pop(tid, None)
    if "custom" in assets.categories:
        assets.categories["custom"] = [t for t in assets.categories["custom"]
                                       if t not in old]
    # v5.27 fix: re-register the incoming vault's own tiles from its live
    # registry — without this the palette lost every custom tile after a
    # vault switch. Missing art files register as absent (honest "?" tiles).
    cdir = _custom_dir()
    for entry in _custom_tiles:
        try:
            tid = int(entry["id"])
        except (TypeError, ValueError, KeyError):
            continue
        if tid not in assets.tiles:
            try:
                _register_custom_tile(entry, cdir)
            except Exception:
                pass
    _active_custom_tids = set(want_tids)


def _vault_fresh_state(vault_id):
    """First touch this process: blank objects, then load from the vault dir."""
    global _active_vault, _active_custom_tids, _events, _current_map
    _active_vault = vault_id  # path helpers route here from this point on
    # v5.27: the import-time legacy load registered the top-level shelf in
    # the shared AssetManager; those files were migrated into a vault (or
    # belong to no vault). Drop them here so they can never leak into
    # another vault's palette — this vault's own tiles register below.
    legacy = set(_active_custom_tids) if _active_custom_tids else set()
    for tid in legacy:
        assets.tiles.pop(tid, None)
    if "custom" in assets.categories:
        assets.categories["custom"] = [t for t in assets.categories["custom"]
                                       if t not in legacy]
    _active_custom_tids = set()
    vdir = _vault_dir_for(vault_id)
    os.makedirs(vdir, exist_ok=True)
    g = globals()
    g["world"] = core.WorldMap(25, 15, assets)
    g["_custom_tiles"] = []
    g["_patrols"] = []
    g["_patrol_seq"] = {"next": 1}
    g["_missions"] = []
    g["_mission_seq"] = {"next": 1}
    g["mission_run"] = None
    g["_items"] = []
    g["_item_seq"] = {"next": 1}
    g["_item_cells"] = {}
    g["_tile_traits"] = {}  # v5.35: Phase 2 — per-tile-type traits
    g["_npcs"] = []
    g["_npc_seq"] = {"next": 1}
    g["_hero_inv"] = []
    g["_gold"] = 25
    g["_equipped"] = {"weapon": None, "tool": None}
    g["_npc_near"] = set()
    g["rules"] = dict(DEFAULT_RULES)
    g["game_rules"] = []
    g["_game_seq"] = {"next": 1}
    g["world_profile"] = {"meters": dict(DEFAULT_WORLD["meters"]),
                          "weather": DEFAULT_WORLD.get("weather", "clear")}
    g["_meters"] = {"health": 10, "warmth": 10, "belly": 10}
    g["_inv"] = {"wood": 0, "food": 0}
    g["_nature_mods"] = []
    g["_tick_n"] = 0
    g["object_names"] = {}
    g["_events"] = deque(maxlen=200)
    g["hero_override"] = None
    g["map_meta"] = {"biome": None, "seed": None}
    g["play"] = {"active": False, "tx": 0, "ty": 0}
    g["_rule_mods"] = []
    g["_rule_shown"] = set()
    g["_rule_keys"] = set()
    g["_rule_over"] = None
    g["_save_state"] = {"dirty": False, "last": None}
    g["_current_map"] = DEFAULT_SAVE
    g["_thumb_cache"] = {}
    _active_custom_tids = set()
    # a fresh world invalidates every undo stack that pointed at the old one
    for k in [k for k in _histories
              if isinstance(k, tuple) and k[1] == vault_id]:
        del _histories[k]
    # per-vault recovery, beside the vault's own data
    g["_recovery_store"] = CheckpointStore(vdir) if CheckpointStore else None
    g["_recovery"] = RecoverySupervisor(g["_recovery_store"]) \
        if g["_recovery_store"] else None
    # map: this vault's save, else a fresh blank (never another vault's map)
    # v6.5: a newer per-map autosave resumes instead — same file the loop
    # writes, so a restart picks up where the last session left off.
    # v6.5.1 (C1/H1): only the grid + rules/portals resume from the
    # autosave — the sidecars it never writes load from DEFAULT_SAVE
    # below, or a restart after any autosave wipes them.
    src = _prefer_autosave(DEFAULT_SAVE) or DEFAULT_SAVE
    p = os.path.join(vdir, src)
    if os.path.exists(p) and world.load(p):
        print(f"[vault] {vault_id}: resumed {src}"
              + (" (autosave)" if src != DEFAULT_SAVE else ""))
    else:
        print(f"[vault] {vault_id}: fresh map {world.width}x{world.height}")
    _load_custom_tiles()  # shared part is one-shot; local part reads this vault
    _active_custom_tids = {int(e["id"]) for e in _custom_tiles
                           if str(e.get("id", "")).isdigit()}
    _load_patrols()
    _load_rules(src)
    # v6.5.1 (C1/H1): these sidecars are NOT written by the autosave, so
    # they load from the canonical map name — never from the autosave.
    _load_traits(DEFAULT_SAVE)
    _load_names(DEFAULT_SAVE)
    _load_missions(DEFAULT_SAVE)
    _load_items(DEFAULT_SAVE)
    _load_tile_traits()       # v5.35: Phase 2 — per-tile-type traits
    _seed_weapon_subcategory()  # v5.35: Phase 2 — Weapons chip from gear
    _load_npcs(DEFAULT_SAVE)
    _load_gear(DEFAULT_SAVE)
    _load_portals(src)  # v5.29: this map's pocket links (or none)
    _load_neighbors(DEFAULT_SAVE)  # v5.42: this map's edge links (or none)
    _current_map = DEFAULT_SAVE  # v6.5: identity stays on the main file
    _vault_stash_current()


def _vault_activate(vault_id):
    """Make vault_id's objects live. Call with _vault_lock held."""
    global _active_vault
    if vault_id == _active_vault:
        return
    if _active_vault is not None:
        # autosave-on-switch: a dirty vault is saved before it goes quiet,
        # so the background autosaver only ever has the active vault to watch.
        try:
            if _save_state.get("dirty"):
                _save_now()
        except Exception as e:
            print(f"[vault] autosave-on-switch failed: {e}")
    _vault_stash_current()
    slot = _vault_states.get(vault_id)
    if slot is None:
        _vault_fresh_state(vault_id)
    else:
        _active_vault = vault_id  # paths route here before the restore
        _vault_restore(slot)
    _active_vault = vault_id
    # v5.42.1: another vault's grids AND tile art are live now — the
    # height/natural caches keyed to the old vault must not survive.
    _bump_grid_rev()
    _clear_natural_cache()


def _user_history(username, vault_id):
    """Per-(user, world) undo/redo stacks. Keyed by username (not merely
    vault) so one player's undo in the Commons can never revert another
    player's paints — and keyed by world too, so a private-vault snapshot
    can never be pasted onto the Commons world by an undo after switching.
    Call with _vault_lock held."""
    now = time.time()
    # v5.42.1: idle-evict stacks nobody has touched in a while — they were
    # never evicted except on vault switch/map load.
    for k, ts in list(_histories_last.items()):
        if now - ts > _HISTORY_IDLE_SECS and k in _histories:
            del _histories[k]
            del _histories_last[k]
    key = (username, vault_id)
    h = _histories.get(key)
    if h is None:
        h = core.HistoryManager()
        _histories[key] = h
    _histories_last[key] = now
    # v5.42.1: wide maps keep shorter stacks — each step covers more ground.
    h.set_max_steps(25 if world.width > 80 else 50)
    return h


# -- first-boot owner + migration -------------------------------------------------
# v5.27: these top-level files are per-vault user data and move into the
# owner's vault on first boot. Code, shipped art, and templates stay global.
_MIGRATE_DIRS = ("custom_tiles", "_trash", ".crumbs_recovery")
_MIGRATE_FILES = ("hud_map.json", "custom_tiles.json", "hud_patrols.json",
                  "entitlements.json")
_SIDECAR_SUFFIXES = (".rules.json", ".traits.json", ".names.json",
                     ".missions.json", ".items.json", ".npcs.json",
                     ".gear.json", ".slots.json",
                     ".portals.json",  # v5.29: pocket-map links ride along
                     ".neighbors.json",  # v5.42: edge links ride along
                     ".birth.json")  # v5.51: the birth-certificate edit log


def _git_tracked(fname):
    """v5.27.2: True if fname is tracked in the git repo around SCRIPT_DIR.

    Used by the first-boot migration: shipped starter maps are tracked, so
    they get COPIED into the owner's vault instead of moved — the repo tree
    stays clean and `git pull` never breaks. No git / not a repo -> False
    (original move behavior, e.g. phone installs)."""
    try:
        r = subprocess.run(
            ["git", "ls-files", "--error-unmatch", "--", fname],
            cwd=SCRIPT_DIR, capture_output=True, timeout=15)
        return r.returncode == 0
    except Exception:
        return False


def _migrate_owner_data(owner):
    dest = _user_vault_dir(owner)
    os.makedirs(dest, exist_ok=True)
    moved = []

    def _move_with_sidecars(fname):
        src = os.path.join(SCRIPT_DIR, fname)
        dst = os.path.join(dest, fname)
        # v5.27.2: git-tracked files are COPIED, not moved — moving shipped
        # starter maps dirtied the repo and broke `git pull --rebase`.
        # /api/maps only lists the vault dir, so the root copies left behind
        # are never double-listed.
        if _git_tracked(fname):
            shutil.copy2(src, dst)
            moved.append(fname + " (copied, git-tracked)")
        else:
            shutil.move(src, dst)
            moved.append(fname)
        if fname.endswith(".json"):  # a map's sidecars ride along
            base = fname[:-len(".json")]
            for sfx in _SIDECAR_SUFFIXES:
                sf = os.path.join(SCRIPT_DIR, base + sfx)
                if os.path.isfile(sf):
                    sdst = os.path.join(dest, base + sfx)
                    if _git_tracked(base + sfx):
                        shutil.copy2(sf, sdst)
                        moved.append(base + sfx + " (copied, git-tracked)")
                    else:
                        shutil.move(sf, sdst)
                        moved.append(base + sfx)

    for f in sorted(os.listdir(SCRIPT_DIR)):
        src = os.path.join(SCRIPT_DIR, f)
        if os.path.isfile(src) and (
                f in _MIGRATE_FILES or f.endswith(".backup")
                or (f.endswith(".json") and f not in _NON_MAPS
                    and not f.startswith("template-")
                    and not any(f.endswith(s) for s in _SIDECAR_SUFFIXES)
                    and f != "users.json")):
            _move_with_sidecars(f)
        elif os.path.isdir(src) and f in _MIGRATE_DIRS and not os.path.islink(src):
            shutil.move(src, os.path.join(dest, f))
            moved.append(f + "/")
    if moved:
        print(f"[auth] migrated {len(moved)} item(s) into {owner}'s vault")
    return moved


def _ensure_owner():
    """First boot (or break-glass): make sure an owner account exists."""
    users = _load_users()
    want_name = (os.environ.get("CRUMBS_OWNER") or "owner").strip().lower()
    if not _valid_username(want_name):
        print(f"[auth] CRUMBS_OWNER={want_name!r} invalid — using 'owner'")
        want_name = "owner"
    env_pw = (os.environ.get("CRUMBS_OWNER_PASSWORD") or "").strip()
    owner = None
    for name, rec in users.items():
        if isinstance(rec, dict) and rec.get("is_owner"):
            owner = name
            break
    if owner is None:
        # fresh install — create the owner, migrate their world, print the
        # generated password ONCE (Lloyd: this is the access gate, and the
        # password can always be reset later).
        password = env_pw or secrets.token_urlsafe(12)
        salt = _new_salt()
        users[want_name] = {"salt": salt,
                            "hash": _hash_password(password, salt),
                            "created": datetime.now(timezone.utc).isoformat(),
                            "is_owner": True,
                            "token_version": 0,
                            "world": "private"}
        _save_users(users)
        _migrate_owner_data(want_name)
        os.makedirs(_commons_dir(), exist_ok=True)
        print("=" * 52)
        print(f"  Owner account created: {want_name}")
        if not env_pw:
            print(f"  Password (shown once): {password}")
            print("  Change it via Setup menu > Change password.")
        print("=" * 52)
        return want_name
    # break-glass: CRUMBS_OWNER_PASSWORD set + restart resets the owner pw.
    # v5.27: only when it differs from the current one — otherwise every
    # restart would nuke all sessions while the env var is still set.
    if env_pw and not _verify_password(env_pw, users[owner]):
        salt = _new_salt()
        users[owner]["salt"] = salt
        users[owner]["hash"] = _hash_password(env_pw, salt)
        users[owner]["token_version"] = int(users[owner].get("token_version", 0)) + 1
        _save_users(users)
        print(f"[auth] owner password reset from CRUMBS_OWNER_PASSWORD "
              f"(all {owner} sessions invalidated; unset the variable)")
    os.makedirs(_user_vault_dir(owner), exist_ok=True)
    os.makedirs(_commons_dir(), exist_ok=True)
    return owner


def _vault_id_for(username):
    """Which vault this request works in: the user's world selection."""
    if not PUBLIC_MODE or not username:
        return None
    rec = _load_users().get(username) or {}
    if rec.get("world") == "commons":
        return _COMMONS_VAULT
    return username

# ---- v6.5: friend codes + map sharing --------------------------------------
# Checklist item 9: players invite each other with a short human-readable
# code, become friends, and share maps. Two code kinds:
#   * "friend" — redeem it and the two accounts become friends (mutual).
#   * "map" — redeem it and you become friends AND get the map:
#       - a map from the sharer's PRIVATE vault arrives as a COPY in your
#         private vault (your own file — your edits never touch theirs);
#       - a map from the COMMONS vault is a JOIN: your world switches to
#         the Commons and the shared map opens (live MMO presence in
#         mmorpg maps; shared-turns building in any Commons map).
# Direct shares skip the code: once you're friends, either side can send a
# map straight to the other (POST /api/friends/share). A copy share always
# lands in the recipient's PRIVATE vault; a Commons map shared directly is
# a join pointer — the friend opens it when they choose (no silent world
# flip; only a code redeem the friend performs themselves flips theirs).
#
# Why a COPY and not a live shared grant: the vault model keeps one live
# map per vault in module globals, swapped under _vault_lock. Two vaults
# sharing one live map would diverge in memory and clobber each other on
# save. The Commons already IS the live-shared world — that is what a join
# uses. A copy is the bundle-sharing model (map + sidecars travel together)
# done server-side, with no file handoff: the copy reads the sharer's vault
# files directly and writes the recipient's, touching no globals, so
# neither player's live state is disturbed.
#
# Codes are invitations, not credentials: single-use, 7-day expiry,
# revocable by the issuer while unredeemed, and NEVER a login (the login
# path never looks at them). Only the SHA-256 hash is stored (like the 2FA
# recovery hashes) — a leaked friends.json hands out no live codes. The
# code value is shown once, at generation, and never logged.
_FRIENDS_FILE = os.path.join(SCRIPT_DIR, "friends.json")
_FRIEND_CODE_TTL = 7 * 86400           # codes live 7 days, then refuse
_FRIEND_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # 31 chars, no 0/O/1/I/L
_FRIEND_CODE_LEN = 8                   # displayed as XXXX-XXXX
_FRIENDS_MAX_CODES = 10                # live codes per user (bounds store growth)
_friends_lock = threading.RLock()


def _friends_empty():
    return {"codes": {}, "friends": {}, "shares": []}


def _friends_save(store):
    """Atomically persist the friends store, restricted like users.json."""
    with _friends_lock:
        tmp = _FRIENDS_FILE + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(store, f, indent=1)
        _protect_private_file(tmp)
        os.replace(tmp, _FRIENDS_FILE)
        _protect_private_file(_FRIENDS_FILE)


def _friends_load():
    """Load the friends store; missing/corrupt reads as empty. Expired
    codes are pruned (and the prune persisted) so a dead code can never
    be redeemed. Callers hold _vault_lock; _friends_lock guards
    standalone use."""
    with _friends_lock:
        try:
            with open(_FRIENDS_FILE, encoding="utf-8") as f:
                store = json.load(f)
            if not isinstance(store, dict):
                return _friends_empty()
        except (OSError, ValueError):
            return _friends_empty()
        store.setdefault("codes", {})
        store.setdefault("friends", {})
        store.setdefault("shares", [])
        if not isinstance(store["codes"], dict):
            store["codes"] = {}
        if not isinstance(store["friends"], dict):
            store["friends"] = {}
        if not isinstance(store["shares"], list):
            store["shares"] = []
        now = time.time()
        live = {k: v for k, v in store["codes"].items()
                if isinstance(v, dict)
                and isinstance(v.get("expires"), (int, float))
                and v["expires"] > now}
        if len(live) != len(store["codes"]):
            store["codes"] = live
            _friends_save(store)
        return store


def _friend_code_new():
    """A fresh code, display form XXXX-XXXX."""
    raw = "".join(secrets.choice(_FRIEND_CODE_ALPHABET)
                  for _ in range(_FRIEND_CODE_LEN))
    return raw[:4] + "-" + raw[4:]


def _friend_code_norm(raw):
    """Uppercase, strip dashes/spaces; None unless 8 alphabet chars."""
    if not isinstance(raw, str):
        return None
    c = re.sub(r"[^A-Za-z0-9]", "", raw).upper()
    if len(c) != _FRIEND_CODE_LEN:
        return None
    if any(ch not in _FRIEND_CODE_ALPHABET for ch in c):
        return None
    return c


def _friend_code_hash(normed):
    """SHA-256 of the normalized code — the only form ever stored."""
    return hashlib.sha256(normed.encode("utf-8")).hexdigest()


def _friends_are_friends(store, a, b):
    fl = store.get("friends") or {}
    return b in (fl.get(a) or [])


def _friends_add(store, a, b):
    """Mutual friendship; idempotent."""
    fl = store.setdefault("friends", {})
    for x, y in ((a, b), (b, a)):
        lst = fl.setdefault(x, [])
        if y not in lst:
            lst.append(y)


def _friends_remove(store, a, b):
    """Mutual unfriend; removing a non-friend is a no-op."""
    fl = store.get("friends") or {}
    for x, y in ((a, b), (b, a)):
        lst = fl.get(x) or []
        if y in lst:
            lst.remove(y)


def _friends_copy_map(from_vault, file, to_user, from_user):
    """Copy a map + its sidecars from one vault dir into another user's
    PRIVATE vault, as a fresh unique file (<base>-from-<sharer>.json).
    File-level only — touches no vault globals, so neither player's live
    state is disturbed, and it works whatever world either player is in.
    The copy is byte-identical (kind, description, sidecars all ride
    along); attribution lives in the shares record, not the file.
    Returns (ok, new_file | error)."""
    if from_vault != _COMMONS_VAULT and not _valid_username(from_vault):
        return False, "bad source vault"
    if not _valid_username(to_user) or not _valid_username(from_user):
        return False, "bad username"
    file = _safe_name(file)
    if not file or not file.endswith(".json"):
        return False, "only .json maps can be shared"
    src_dir = _vault_dir_for(from_vault)
    if not os.path.isfile(os.path.join(src_dir, file)):
        return False, "map not found"
    dst_dir = _user_vault_dir(to_user)
    os.makedirs(dst_dir, exist_ok=True)
    base = file[:-5]
    stem = re.sub(r"[^A-Za-z0-9_-]+", "-", base).strip("-") or "shared-map"
    cand_base = f"{stem}-from-{from_user}"
    candidate, i = cand_base + ".json", 2
    while os.path.exists(os.path.join(dst_dir, candidate)):
        candidate, i = f"{cand_base}-{i}.json", i + 1
    # The whole map travels, not just the grid: every sidecar the picker
    # hides (_SIDECAR_SUFFIXES — the full set; _BUNDLE_EXTS omits
    # neighbors and birth, but a server-side copy can afford the whole map).
    todo = [(file, candidate)]
    for ext in _SIDECAR_SUFFIXES:
        sfn = base + ext
        if os.path.isfile(os.path.join(src_dir, sfn)):
            todo.append((sfn, candidate[:-5] + ext))
    wrote = []
    try:
        for sfn, dfn in todo:
            shutil.copy2(os.path.join(src_dir, sfn),
                          os.path.join(dst_dir, dfn))
            wrote.append(dfn)
    except OSError as e:
        for dfn in wrote:
            try:
                os.remove(os.path.join(dst_dir, dfn))
            except OSError:
                pass
        return False, f"copy failed: {e}"
    return True, candidate


# PUBLIC_MODE / PUBLIC_WRITE_KEY are set in __main__ (--public / --share-key= / $CRUMBS_SHARE_KEY).
MAX_JSON_BYTES = 16 * 1024 * 1024   # ordinary API requests
BUG_REPORT_DIR = "bug-reports"          # v5.63: player feedback lands here
BUG_REPORT_RETENTION_DAYS = 30          # v5.63: prune reports older than this


def _feedback_reports():
    """Load stored feedback metadata, newest first; never expose clip files."""
    reports = []
    try:
        for name in os.listdir(BUG_REPORT_DIR):
            if not name.endswith(".json"):
                continue
            try:
                with open(os.path.join(BUG_REPORT_DIR, name), encoding="utf-8") as f:
                    row = json.load(f)
                if isinstance(row, dict) and row.get("id"):
                    reports.append(row)
            except (OSError, ValueError):
                continue
    except OSError:
        pass
    return sorted(reports, key=lambda r: int(r.get("at", 0)), reverse=True)


def _save_feedback_report(report):
    """Atomically persist one feedback record and restrict its ACL."""
    os.makedirs(BUG_REPORT_DIR, exist_ok=True)
    path = os.path.join(BUG_REPORT_DIR, str(report.get("id", "")) + ".json")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
        f.flush()
        os.fsync(f.fileno())
    _protect_private_file(tmp)
    os.replace(tmp, path)
    _protect_private_file(path)
MAX_BUNDLE_BYTES = 48 * 1024 * 1024  # .crumbs.zip bundle imports
MAX_BUNDLE_JSON_BYTES = 65 * 1024 * 1024  # base64 encoding + JSON envelope
MAX_BUNDLE_ENTRIES = 128
MAX_BUNDLE_EXPANDED_BYTES = 128 * 1024 * 1024
MAX_BUNDLE_MANIFEST_BYTES = 1024 * 1024
MAX_IMAGE_DIM = 2048                 # per-side cap on uploaded tile art
MAX_IMAGE_PIXELS = 2048 * 2048
# per-IP sliding-window rate limits: (max hits, window seconds)
_RL_POST = (120, 60)
_RL_GET = (600, 60)
_rl_buckets = {}
_rl_lock = threading.Lock()


def _rate_ok(kind, ip):
    """Tiny in-memory token bucket. Generous for a human, stops floods."""
    if kind == "LOGIN":
        limit, window = _RL_LOGIN  # v5.27: brute-force armor on the login
    else:
        limit, window = _RL_POST if kind == "POST" else _RL_GET
    now = time.monotonic()
    with _rl_lock:
        arr = [t for t in _rl_buckets.get((kind, ip), []) if now - t < window]
        if len(arr) >= limit:
            _rl_buckets[(kind, ip)] = arr
            return False
        arr.append(now)
        _rl_buckets[(kind, ip)] = arr
        return True


def _login_rate(ip):
    """v5.27.1: consume one login attempt; report tries-left + cooldown.

    Returns (allowed, tries_left, retry_after_secs). tries_left counts down
    from 5 per 60s window; retry_after is seconds until the oldest attempt
    ages out. Never reveals whether the username exists."""
    limit, window = _RL_LOGIN
    now = time.monotonic()
    with _rl_lock:
        arr = [t for t in _rl_buckets.get(("LOGIN", ip), []) if now - t < window]
        if len(arr) >= limit:
            _rl_buckets[("LOGIN", ip)] = arr
            retry = max(1, int(math.ceil(window - (now - arr[0])))) if arr else window
            return False, 0, retry
        arr.append(now)
        _rl_buckets[("LOGIN", ip)] = arr
        return True, limit - len(arr), 0

# ---- Command Center Stage 2: presence --------------------------------------
# In-memory last_seen per authenticated user, recorded on each authed
# /api/* request (see _auth_activate). No file writes; a restart clears
# it, which is correct — nobody is "online" across a restart until they
# poll again. World is resolved at read time, not stored here.
_presence_seen = {}  # username -> last_seen epoch seconds
_presence_lock = threading.Lock()


def _presence_touch(username):
    """Record an authenticated sighting (in-memory only)."""
    if not username:
        return
    with _presence_lock:
        _presence_seen[username] = int(time.time())

# ---- v6.5 (MMORPG stage 1): live presence + positions -----------------------
# In-memory only, like _presence_seen above: a restart clears it, and a
# closed tab vanishes on its own when its 30 s TTL expires. Rooms are
# keyed (vault_id, map file) -- the vault comes from the authenticated
# session, never from the request, so two players in the Commons share a
# room while two players in private vaults can never see each other even
# when their maps share a filename. This state NEVER touches _vault_lock:
# the MMO endpoints dispatch before the lock (Melody precedent, Repair
# Law 17), so sync traffic stays fast while paint/save requests serialize.
_MMO_TTL = 30            # seconds without a position tick before a player drops out
_MMO_FACINGS = ("down", "up", "left", "right")
_mmo_lock = threading.Lock()
_mmo_rooms = {}          # (vault_id, map_file) -> {username: {...}}


def _mmo_prune(room, now):
    """Drop entries older than _MMO_TTL from one room dict (in place)."""
    for user in [u for u, p in room.items()
                 if now - p.get("seen", 0) > _MMO_TTL]:
        del room[user]


def _mmo_snapshot(vault_id, map_file, exclude=None):
    """Live players in a room, freshest first, caller excluded. Each entry
    is {user, x, y, hero_tile, facing, seen_age} -- usernames only, no
    session material, no vault paths."""
    now = time.time()
    with _mmo_lock:
        room = _mmo_rooms.get((vault_id, map_file))
        if not room:
            return []
        _mmo_prune(room, now)
        out = []
        for user in sorted(room):
            if user == exclude:
                continue
            p = room[user]
            out.append({"user": user, "x": p["x"], "y": p["y"],
                        "hero_tile": p.get("hero_tile"),
                        "facing": p.get("facing", "down"),
                        "seen_age": round(now - p.get("seen", now), 1)})
        return out

# ---- v5.31: Melody brain-spending rate limits --------------------------------
# Per-user sliding windows on the endpoints that spend Lloyd's model money.
# stdlib only, same bucket style as the login armor. Generous for a human
# tapping away; stops a script from machine-gunning the brain or Whisper.
# Demo keeps its own 5/day/IP taste counter (unchanged).
_RL_MELODY_CHAT = (20, 60)   # chat turns per minute per user
_RL_MELODY_STT = (10, 60)    # voice clips per minute per user


def _melody_rate(kind, user):
    """Consume one Melody brain-spend attempt for this user.

    Returns (allowed, retry_after_secs). Buckets are keyed (kind, user) so
    one account can't crowd out another. Local single-player mode shares
    the one "local" bucket — it's one human, that's fine."""
    limit, window = _RL_MELODY_CHAT if kind == "chat" else _RL_MELODY_STT
    now = time.monotonic()
    key = ("MELODY", kind, user)
    with _rl_lock:
        arr = [t for t in _rl_buckets.get(key, []) if now - t < window]
        if len(arr) >= limit:
            _rl_buckets[key] = arr
            retry = max(1, int(math.ceil(window - (now - arr[0])))) \
                if arr else window
            return False, retry
        arr.append(now)
        _rl_buckets[key] = arr
        return True, 0

# ---- v3.0: custom imported tiles -------------------------------------------
# v5.27: the "local" shelf is per-vault (each vault — private or Commons —
# has its own custom_tiles/ so one player's imports never leak onto another
# player's screen). Local mode keeps the classic top-level paths.
def _custom_dir():
    return _vpath("custom_tiles")

def _custom_reg():
    return _vpath("custom_tiles.json")

def _patrol_save():
    return _vpath("hud_patrols.json")

def _trash_dir():
    return _vpath("_trash")
# v3.8: the shared shelf — imported tiles published for everyone.
# TRACKED in git (unlike custom_tiles/): a pull delivers them everywhere.
SHARED_DIR = os.path.join(SCRIPT_DIR, "shared_library")
SHARED_REG = os.path.join(SCRIPT_DIR, "shared_library.json")
CUSTOM_MAX_FRAMES = 8
CUSTOM_MAX_FILE_CHARS = 1500000  # ~1.1MB per frame dataURL

# preset definitions: what each tile IS and what it DOES (collision baked in)
# v3.1: height feeds the depth-cue renderer (tall walls get an extruded face)
TILE_PRESETS = {
    # v5.10: height is numeric now — deep water -2 < water -1 < plains 0
    # < hills 1 < mountains 2. Drives shadows, tall faces, movement cost,
    # climb blocking, line of sight, and the height overlay.
    "wall":  {"label": "Wall",  "hint": "solid, stands +1", "solid": True,  "height": 1},
    "floor": {"label": "Floor", "hint": "walkable", "solid": False, "height": 0},
    "water": {"label": "Water", "hint": "swim — slow", "solid": False, "height": -1,
              "swim": True},
    # v3.6: deep water — impassable WITHOUT the swim animation. Passable WITH
    # it once SWIM_UNLOCKED flips (see the SWIM HOOK below). Shallow water's
    # ripple wading is untouched.
    "deepwater": {"label": "Deep water", "hint": "needs swim", "solid": True,
                  "height": -2, "deep": True},
    "door":  {"label": "Door",  "hint": "walkable", "solid": False, "height": 0},
    "decor": {"label": "Decor", "hint": "walkable", "solid": False, "height": 0},
    "character": {"label": "Character", "hint": "walkable sprite", "solid": False,
                  "height": 0},
    "hill":  {"label": "Hill",  "hint": "walkable, slow climb", "solid": False,
              "height": 1},
    "mountain": {"label": "Mountain", "hint": "tall, blocking", "solid": True,
                  "height": 2},
}


def _norm_height(entry):
    """v5.10: registry height is an int. Migrates the old "tall"/"short"
    strings and missing values to the preset default."""
    h = entry.get("height", None)
    if isinstance(h, int):
        return max(core.HEIGHT_MIN, min(core.HEIGHT_MAX, h))
    if h == "tall":
        return 1
    return TILE_PRESETS.get(entry.get("preset", "decor"), {}).get("height", 0)

_custom_tiles = []  # registry mirror: [{id,name,preset,solid,frame_ms,files,scope}]
_shared_tiles = []  # v3.8: the shared shelf — same shape, scope="shared"
_shared_skipped = []  # v5.9: registry entries kept on disk but NOT registered (opt-in full library)
# v5.9: the full 6,038-cell Utumno library ships in shared_library.json but stays
# dormant — only the curated "starter" pack (plus local imports) loads into the
# palette. Flip to True (or ship a build with it True) to restore the full shelf.
ENABLE_FULL_UTUMNO = False


def _custom_public(entry):
    tid = entry["id"]
    return {"id": tid, "name": entry["name"], "preset": entry["preset"],
            "solid": entry["solid"], "height": _norm_height(entry),
            "swim": bool(entry.get("swim", False)),
            "deep": bool(entry.get("deep", False)),
            "scope": entry.get("scope", "local"),
            "pack": entry.get("pack"),
            # v5.25: subcategory (guessed from the name for entries stored
            # before subcategories existed) + art flag — True when the
            # tile's image files actually loaded. A registry entry WITHOUT
            # art is the "missing thumbnails" case: the page paints a "?"
            # and counts it instead of showing a blank swatch.
            "subcategory": (entry.get("subcategory")
                            or core.guess_subcategory(entry["name"],
                                                      entry.get("preset"))),
            # v5.26: hardened taxonomy — one home tab per subcategory
            # (floors live in Tiles, not Objects) + the automatic display
            # name ("dungeon_wall_dark" -> "Dark Wall").
            "tab": core.tab_for_subcategory(entry.get("subcategory")
                            or core.guess_subcategory(entry["name"],
                                                      entry.get("preset"))),
            "display": core.display_name(entry["name"]),
            # v5.29: world/decor flavor — object flavors for the palette
            # chips and placement defaults. Additive; tabs untouched.
            "flavor": (entry.get("flavor")
                       or core.guess_flavor(entry["name"], entry.get("preset"))),
            "art": bool(assets.tiles.get(tid)),
            "frames": len(entry["files"]), "frame_ms": entry["frame_ms"],
            # v5.37: animator FX (color/action/magic) — absent when all-default
            "fx": entry.get("fx"),
            # v5.61: palette swap — per-character recolor slots
            "palswap": entry.get("palswap"),
            # v5.43: animation states (Rive-style) — shared by beginner and
            # advanced; absent on tiles made before states existed.
            "anim": entry.get("anim")}


# v5.37: animator FX — per-tile color/action/magic, validated server-side
# (never trust the client alone). All-default input erases (returns None).
# pre-launch: learned motion styles — flight/glide from the GLB clips
# (Fly_Flap 0.75 s, Fly_Glide 2.00 s), leap/dash from the Godot player
# (leap 927 px at 450 px/s, dash 900 px/s), victory/swim/run from the
# art-tools pose recipes. A 2D tile cannot flap wings it does not have;
# each style is the MOTION (bob, arc, burst, sway) applied to the sprite.
FX_ACTS = ("none", "bounce", "float", "pulse", "shake", "alive",
           "flight", "glide", "leap", "dash", "victory", "swim", "run")
# v5.43: animation states — Rive-style states with transitions, shared by the
# beginner presets and the advanced animator (one data model, never forked).
# pre-launch: "swim" joins the server list — the client already had it
# (editor.html ANIM_STATES) and the server was silently dropping swim
# states on save. Flight/glide/leap/dash/victory/run are MOTIONS (acts),
# not states: no driver ever selects them as a behaviour slot, so they
# live in FX_ACTS/ANIM_PRESETS and dress any state.
ANIM_STATES = ("idle", "walk", "sleep", "talk", "hurt", "magic", "swim")
# v5.43: beginner preset motions (the cards in the Animation menu).
ANIM_PRESETS = ("alive", "bounce", "float", "pulse", "shake", "magic",
                "flight", "glide", "leap", "dash", "victory", "swim", "run")
# v5.44: FX layer kinds — non-destructive, stackable effects above a state's
# base frames. "aura" is the reusable Magic Aura renderer (never hand-painted
# frames); the rest are the same motion vocabulary as the base act.
FX_LAYER_KINDS = ("bounce", "float", "pulse", "shake",
                  "flight", "glide", "leap", "dash", "victory",
                  "swim", "run", "aura")
FX_LAYER_MAX = 8


def _clean_fx_layer(raw):
    """v5.44: one FX layer -> sanitized dict {kind, amp, magic, visible}.
    Unknown kinds and junk drop the layer (returns None); never raises."""
    if not isinstance(raw, dict):
        return None
    kind = raw.get("kind")
    if kind not in FX_LAYER_KINDS:
        return None
    try:
        amp = max(0, min(100, int(raw.get("amp", 70))))
    except (TypeError, ValueError):
        amp = 70
    magic = raw.get("magic")
    if magic is not None:
        magic = str(magic).strip()
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", magic):
            magic = None
    vis = raw.get("visible", True)
    visible = bool(vis) if isinstance(vis, (bool, int)) else True
    return {"kind": kind, "amp": amp, "magic": magic, "visible": visible}


def _clean_frame_mods(raw, n):
    """v5.44: per-frame modifications keyed by sequence position ->
    {pos(str): {ms?, hue?, sat?, bri?}}. Out-of-range positions and empty
    mod dicts are dropped; None when nothing survives. n is the sequence
    length (None = unknown: accept any non-negative position, capped)."""
    if not isinstance(raw, dict):
        return None
    out = {}
    for k, v in raw.items():
        try:
            pos = int(k)
        except (TypeError, ValueError):
            continue
        if pos < 0 or pos > 999:
            continue
        if n is not None and not (0 <= pos < n):
            continue
        if not isinstance(v, dict):
            continue
        m = {}
        for fld, lo, hi in (("ms", 80, 2000), ("hue", -180, 180),
                            ("sat", 0, 200), ("bri", 0, 200)):
            if fld in v:
                try:
                    m[fld] = max(lo, min(hi, int(v[fld])))
                except (TypeError, ValueError):
                    pass
        if m:
            out[str(pos)] = m
    return out or None


def _clean_fx(raw):
    if not isinstance(raw, dict):
        return None
    try:
        hue = max(-180, min(180, int(raw.get("hue", 0))))
        sat = max(0, min(200, int(raw.get("sat", 100))))
        bri = max(0, min(200, int(raw.get("bri", 100))))
    except (TypeError, ValueError):
        return None
    act = raw.get("act", "none")
    if act not in FX_ACTS:
        act = "none"
    magic = raw.get("magic")
    if magic is not None:
        magic = str(magic).strip()
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", magic):
            magic = None
    fx = {"hue": hue, "sat": sat, "bri": bri, "act": act, "magic": magic}
    if fx == {"hue": 0, "sat": 100, "bri": 100,
              "act": "none", "magic": None}:
        return None
    return fx


def _clean_palswap(raw):
    # v5.61: palette swap for character recoloring — {v, slots:[{name, from, to}]}.
    # Guardrails: max 12 slots, names <= 24 chars, strict #rrggbb hexes.
    # No-op slots (from == to) are dropped; an empty result means "no swaps".
    if not isinstance(raw, dict):
        return None
    slots = raw.get("slots")
    if not isinstance(slots, list):
        return None
    clean = []
    for s in slots[:12]:
        if not isinstance(s, dict):
            continue
        name = str(s.get("name", "")).strip()[:24] or "Color"
        frm = str(s.get("from", "")).strip().lower()
        to = str(s.get("to", "")).strip().lower()
        if not re.fullmatch(r"#[0-9a-f]{6}", frm):
            continue
        if not re.fullmatch(r"#[0-9a-f]{6}", to):
            continue
        if frm == to:
            continue
        clean.append({"name": name, "from": frm, "to": to})
    if not clean:
        return None
    return {"v": 1, "slots": clean}


def _clean_pauses(raw, n_stops):
    """v5.40: per-stop patrol pauses — [{secs, mode}] aligned with points.
    secs clamps 0..3600 (0 = walk on, no pause); mode is stand|sleep.
    v5.43: + optional state — an animation state the stop triggers
    (sleep stop -> Sleep state); None = mode-derived (sleep->sleep,
    stand->idle). Returns the cleaned list, or None when the shape is
    wrong."""
    if not isinstance(raw, list) or len(raw) != n_stops:
        return None
    clean = []
    for e in raw:
        e = e if isinstance(e, dict) else {}
        try:
            secs = int(e.get("secs", 0))
        except (TypeError, ValueError):
            secs = 0
        secs = max(0, min(3600, secs))
        mode = "sleep" if e.get("mode") == "sleep" else "stand"
        state = e.get("state")
        state = state if state in ANIM_STATES else None
        rec = {"secs": secs, "mode": mode}
        if state:
            rec["state"] = state
        clean.append(rec)
    return clean


def _merge_pauses(keep, drop, pts):
    """v5.47: pauses ride a patrol merge by coordinate — the merged route is
    new, but a stop that used to wait keeps its wait. -> cleaned list
    aligned with pts."""
    pause_by_xy = {}
    for src in (keep, drop):
        sp, sz = src.get("points") or [], src.get("pauses") or []
        for i, pt in enumerate(sp):
            if i < len(sz) and isinstance(sz[i], dict):
                pause_by_xy[(pt[0], pt[1])] = sz[i]
    merged = _clean_pauses(
        [dict(pause_by_xy.get((x, y), {"secs": 0, "mode": "stand"}))
         for x, y in pts], len(pts))
    if merged is None:
        merged = [{"secs": 0, "mode": "stand"} for _ in pts]
    return merged


def _find_custom(tid):
    """v3.8: find an imported tile on either shelf -> (entry, scope)."""
    for e in _custom_tiles:
        if int(e["id"]) == tid:
            return e, "local"
    for e in _shared_tiles:
        if int(e["id"]) == tid:
            return e, "shared"
    return None, None


# ---- v5.29: vault-scoped thumbnails (Repair Laws 16/17/18) -------------------
# /api/thumb used to skip the vault lock entirely: it read the global
# AssetManager (whose custom tiles belong to whichever vault was last
# active) and it read/wrote whichever vault's _thumb_cache happened to be
# bound. Two players sharing a custom tile id could be served — and cache —
# each other's private art, and bytes landed in the wrong vault's cache.
# The fix: under the vault lock, activate the caller's vault and snapshot
# everything the response needs — a PRIVATE copy of the tile's art, an art
# fingerprint, and the caller's OWN _thumb_cache dict (captured by
# reference, so a later vault rebind can't redirect the write). The lock is
# then released and the expensive resize + PNG encode runs lock-free
# (Law 17 — thumbnails never serialize behind the vault lock again).
def _snapshot_tile_art(tid, frame_q):
    """Capture this vault's thumbnail source for tid.

    Call with _vault_lock held (public mode) after the vault is active, or
    in local mode where there are no vaults. Returns
    (kind, payload, cache, key) or None when the tile has no art.
    kind "img" -> payload is a private PIL copy of the source frame (safe to
    resize after the lock is released); kind "color" -> payload is the color
    string. cache is THIS vault's own _thumb_cache dict; key is namespaced
    by vault + tile + frame + art fingerprint, so one vault's bytes can
    never collide with or overwrite another's (Law 18).
    """
    tile = assets.tiles.get(tid)
    if tile is None:
        return None
    vid = _active_vault if PUBLIC_MODE else "local"
    cache = _thumb_cache  # the active vault's own dict — never the rebound global
    if tile.get("type") == "color":
        color = str(tile.get("color") or "#000000")
        return ("color", color, cache, (vid, tid, "-", ("color", color)))
    frames = tile.get("frames") or []
    if not frames:
        return None
    try:
        fi = int(frame_q) % len(frames) if frame_q != "-" else 0
    except (TypeError, ValueError):
        fi = 0
    entry, scope = _find_custom(tid)
    if entry is not None:
        # custom tile: fingerprint the actual art files — if the art on disk
        # changes under a cached key, the key changes too (Law 16: never
        # cache what can go stale beneath the cache).
        files = tuple(entry.get("files") or [])
        cdir = SHARED_DIR if scope == "shared" else _custom_dir()
        try:
            mtime = max(os.path.getmtime(os.path.join(cdir, f)) for f in files) \
                if files else 0
        except OSError:
            mtime = -1
        fp = ("custom", scope, files, mtime)
    else:
        fp = ("builtin",)  # shipped art is immutable for the process lifetime
    try:
        src = frames[fi].copy()
    except Exception:
        return None
    return ("img", src, cache, (vid, tid, fi, fp))


def _save_custom_registry(scope="local"):
    path = SHARED_REG if scope == "shared" else _custom_reg()
    tiles = _shared_tiles if scope == "shared" else _custom_tiles
    # v5.14: drop-in art packs live in their *.pack.json — never merge them here.
    tiles = [t for t in tiles if not t.get("_from_pack")]
    if scope == "shared":
        # v5.9: keep dormant full-library entries in the JSON so they are not
        # wiped by a rewrite — they just stay unregistered until opted in.
        tiles = list(tiles) + list(_shared_skipped)
    # v5.25: never conjure an empty registry from nothing — a boot with no
    # registry file used to write {"tiles": []}, which then looked like a
    # real (empty) library and blocked the art backfill from fetching it.
    if not tiles and not os.path.exists(path):
        return
    try:
        # v5.2: preserve top-level metadata (e.g. "packs") across rewrites
        try:
            doc = json.load(open(path))
            if not isinstance(doc, dict):
                doc = {}
        except Exception:
            doc = {}
        doc["tiles"] = tiles
        _atomic_write_json(path, doc)
    except Exception as e:
        print(f"[hud] could not save {scope} tile registry: {e}")
    # v5.42.1: the tile set changed — heights (tile art) and the natural
    # color map may both differ now. (Safe at import: both helpers are
    # defined before the module-level _load_custom_tiles() call.)
    _bump_grid_rev()
    _clear_natural_cache()


def _register_custom_tile(entry, tile_dir):
    """Load a registry entry's PNGs and register it as a first-class asset tile,
    so collision, thumbnails and play-mode pathfinding all work with it."""
    frames = []
    for fn in entry["files"]:
        p = os.path.join(tile_dir, fn)
        if os.path.exists(p):
            frames.append(core.Image.open(p).convert("RGBA"))
    if not frames:
        return False
    # v5.9: starter-pack entries name a cell of a packed 32px strip — crop it.
    if "cell" in entry:
        ci = int(entry["cell"])
        strip = frames[0]
        frames = [strip.crop((ci * 32, 0, (ci + 1) * 32, 32)).copy()]
    tid = int(entry["id"])
    # v5.10: numeric height, migrated once — the registry saves back normalized.
    entry["height"] = _norm_height(entry)
    assets.add_tile(tid, "custom", {
        "name": entry["name"],
        "category": "custom",
        "preset": entry.get("preset", "decor"),
        # v5.29: the validated subcategory travels with the entry, so the
        # asset tile and the registry always agree on the tile's home.
        "subcategory": entry.get("subcategory"),
        "height": entry["height"],
        "frames": frames,
        "frame_ms": int(entry.get("frame_ms", 400)),
    })
    assets.tiles[tid]["properties"]["height"] = entry["height"]
    assets.tiles[tid]["properties"]["solid"] = bool(entry.get("solid", False))
    # v3.2: swim flag — water tiles slow the hero instead of blocking
    swim = bool(entry.get("swim", False))
    if entry.get("preset") == "water":
        # v3.2 migration: water used to be solid; now it's swimmable
        assets.tiles[tid]["properties"]["solid"] = False
        entry["solid"] = False
        swim = True
        entry["swim"] = True
    assets.tiles[tid]["properties"]["swim"] = swim
    # v3.6: deep-water flag — solid (blocking) until SWIM_UNLOCKED flips
    deep = bool(entry.get("deep", False)) or entry.get("preset") == "deepwater"
    if deep:
        assets.tiles[tid]["properties"]["solid"] = True
        assets.tiles[tid]["properties"]["deep"] = True
        entry["solid"] = True
        entry["deep"] = True
    else:
        assets.tiles[tid]["properties"]["deep"] = False
    # v5.42.1: tile art changed — the height grid (tile art) and the natural
    # color map (tile colors) must not serve stale renders. Safe at import:
    # both helpers are defined before the module-level _load_custom_tiles().
    _bump_grid_rev()
    _clear_natural_cache()
    return True


# -- v5.39: Melody background-removal hook -------------------------------------
# melody_agent's remove_background tool is disk-only (her endpoints skip the
# vault lock, v5.28 — the agent never touches game globals). After she
# rewrites a tile's PNGs, this refreshes the game's in-memory art under the
# lock, so the map shows the cut immediately instead of after a vault
# switch or restart. Switching the active vault here is safe: every /api/*
# request re-activates its own vault under the same lock before touching
# globals, and this hook holds the lock while it works.
def _melody_bg_refresh(username, tid):
    """Re-register one custom tile's art from disk. Best-effort."""
    try:
        tid = int(tid)
    except (TypeError, ValueError):
        return
    try:
        with _vault_lock:
            if PUBLIC_MODE:
                vid = _vault_id_for(username)
                if not vid:
                    return
                _vault_activate(vid)
            # local mode: the single vault's globals are already live
            entry, scope = _find_custom(tid)
            if entry is None or scope != "local":
                return
            _register_custom_tile(entry, _custom_dir())
    except Exception as e:
        print(f"[melody] bg refresh failed: {e}")


if _melody_agent is not None:
    _melody_agent._BG_APPLIED_HOOK = _melody_bg_refresh


_shared_shelf_done = False  # v5.27: the shipped shelf registers once per process


def _migrate_taxonomy():
    """v5.29: one-time taxonomy migration over the loaded registries.
    Rule (Lloyd's feedback item 4): existing tiles STAY where they are
    UNLESS they are clearly an animal (name tokens match ANIMAL_HINTS but
    the tile predates the Animals chip) or their stored home contradicts
    their preset (guardrail backfill — a character can't stay outside the
    character group, a chest can't stay in creatures).
    Only moved entries are rewritten — untouched entries keep no stamp,
    so a server with nothing to migrate writes nothing back (the shared
    library file stays byte-identical). Old saves without stamps stay
    loadable; the migration is idempotent. Never raises."""
    moved = 0
    dirty = {"local": False, "shared": False}
    try:
        for store, scope in ((_custom_tiles, "local"),
                             (_shared_tiles, "shared")):
            for entry in store:
                old = entry.get("subcategory")
                name, preset = entry.get("name"), entry.get("preset")
                fresh = core.guess_subcategory(name, preset)
                new, corrected, _note = core.validate_taxonomy(
                    name, preset, old)
                if corrected:
                    entry["subcategory"] = new
                elif fresh == "animals" and old in ("characters",
                                                    "creatures"):
                    # clearly an animal, categorized before Animals existed
                    entry["subcategory"] = "animals"
                else:
                    continue
                entry["subcategory_auto"] = True
                entry["taxonomy_v"] = 1  # migrated — skip next boot
                try:
                    t = assets.tiles.get(int(entry["id"]))
                except (TypeError, ValueError):
                    t = None
                if t is not None:
                    t["subcategory"] = entry["subcategory"]
                moved += 1
                dirty[scope] = True
                print(f"[hud] taxonomy: '{name}' {old} -> "
                      f"{entry['subcategory']}")
        for scope, was in dirty.items():
            if was:
                _save_custom_registry(scope)
        if moved:
            print(f"[hud] taxonomy: migrated {moved} tile(s) — animals "
                  "split + guardrail backfill")
    except Exception as e:
        print(f"[hud] taxonomy migration skipped: {e}")
    return moved


def _load_custom_tiles():
    """Re-register imported tiles at startup — this device's shelf plus the
    shared shelf. Entries without a scope predate v3.8 and are local.
    v5.27: the local shelf is per-vault; the shared shelf registers once."""
    global _shared_shelf_done
    for d in (_custom_dir(), SHARED_DIR):
        os.makedirs(d, exist_ok=True)
    if not core.PIL_AVAILABLE:
        return
    shelves = [(_custom_reg(), _custom_dir(), _custom_tiles, "local")]
    if not _shared_shelf_done:
        shelves.append((SHARED_REG, SHARED_DIR, _shared_tiles, "shared"))
    for reg_path, tile_dir, store, scope in shelves:
        if not os.path.exists(reg_path):
            # v5.22.9: say so out loud — a missing registry used to mean a
            # silently empty palette and nobody knew why.
            if scope == "shared":
                print("[hud] no shared_library.json — default tile library "
                      "absent (run pull_crumbs.py v2+ to fetch it)")
            continue
        try:
            reg = json.load(open(reg_path))
        except Exception as e:
            print(f"[hud] {scope} tile registry unreadable: {e}")
            continue
        for entry in reg.get("tiles", []):
            try:
                entry["scope"] = scope
                # v5.9: full Utumno library is opt-in — keep its entries on disk
                # but out of memory and out of the palette until enabled.
                if (scope == "shared" and not ENABLE_FULL_UTUMNO
                        and entry.get("pack") == "utumno"):
                    _shared_skipped.append(entry)
                    continue
                if _register_custom_tile(entry, tile_dir):
                    store.append(entry)
            except Exception as e:
                print(f"[hud] skipping {scope} tile {entry.get('id')}: {e}")
    # v5.22.9: boot census — the palette's signs of life, right in the log.
    print(f"[hud] tile shelf: {len(_custom_tiles)} local, "
          f"{len(_shared_tiles)} shared (starter pack)"
          + (f", {len(_shared_skipped)} utumno dormant"
             if _shared_skipped else ""))
    # v5.29: one-time taxonomy migration — animals split + guardrails,
    # before the art packs load so their fresh guesses are current too.
    _migrate_taxonomy()
    # v5.14: drop-in art packs — any *.pack.json in custom_tiles/ loads
    # additively. Pack entries are never merged into custom_tiles.json, so
    # deleting the pack files uninstalls the pack cleanly.
    n_pack = 0
    # v5.16: paid packs load only when entitlements.json grants them.
    granted = _load_entitlements()
    for pack_path in sorted(glob.glob(os.path.join(_custom_dir(), "*.pack.json"))):
        try:
            doc = json.load(open(pack_path))
        except Exception as e:
            print(f"[hud] art pack unreadable {pack_path}: {e}")
            continue
        pack_name = (doc.get("name")
                     or os.path.basename(pack_path)[:-len(".pack.json")])
        if doc.get("entitlement", "free") == "paid" \
                and pack_name not in granted:
            print(f"[hud] art pack '{pack_name}' is paid and not entitled "
                  "— skipped")
            continue
        for entry in doc.get("tiles", []):
            try:
                entry["scope"] = "local"
                entry["_from_pack"] = True
                declared_license = str(doc.get("license") or "").strip()[:160]
                if declared_license:
                    entry["_pack_license"] = declared_license
                if _register_custom_tile(entry, _custom_dir()):
                    _custom_tiles.append(entry)
                    n_pack += 1
            except Exception as e:
                print(f"[hud] skipping pack tile {entry.get('id')}: {e}")
    if _custom_tiles or _shared_tiles:
        print(f"[hud] loaded {len(_custom_tiles)} local + {len(_shared_tiles)} shared tile(s) ({n_pack} from art packs)")
    _save_custom_registry("local")   # v3.2: persist water→swim migrations, if any
    _save_custom_registry("shared")
    _shared_shelf_done = True  # v5.27: one-shot per process; later vault
                               # activations only reload their local shelf


# ---- v5.25: boot-time art backfill -------------------------------------------
# The updater shipped code-only for years, so phones carry registry entries
# (shared_library.json) for art that never arrived (starter_pack.png) —
# every one of those tiles painted a permanently blank swatch. On boot, a
# daemon thread fetches whatever art is missing and re-registers the
# shared shelf, so an old page-side install still heals itself. The page
# watches /api/status art_backfill and reloads the strip when it flips.
_ART_BACKFILL = {"state": "idle"}  # idle | pending | done | failed


def _reload_shared_shelf():
    """Re-run the shared shelf registration (idempotent) — picks up
    entries whose art arrived after the first load."""
    if not os.path.exists(SHARED_REG) or not core.PIL_AVAILABLE:
        return 0
    try:
        reg = json.load(open(SHARED_REG))
    except Exception:
        return 0
    have = {e.get("id") for e in _shared_tiles}
    added = 0
    for entry in reg.get("tiles", []):
        try:
            if entry.get("id") in have:
                continue
            entry["scope"] = "shared"
            if not ENABLE_FULL_UTUMNO and entry.get("pack") == "utumno":
                continue
            if _register_custom_tile(entry, SHARED_DIR):
                _shared_tiles.append(entry)
                added += 1
        except Exception:
            pass
    if added:
        _save_custom_registry("shared")
        print(f"[hud] art backfill: {added} shared tiles now have art")
    return added


def _art_backfill_async():
    missing = [n for n in UPDATE_ART_FILES if not _art_present(n)]
    if not missing:
        return
    _ART_BACKFILL["state"] = "pending"
    print(f"[hud] art backfill: {len(missing)} art files missing — fetching: "
          + ", ".join(missing))

    def work():
        try:
            blobs = {}
            for n in missing:
                blobs[n] = _update_fetch(n, tries=1)
            bad = [n for n, b in blobs.items()
                   if not _validate_art_blob(n, b)]
            if bad:
                raise RuntimeError(f"bad downloads: {', '.join(bad)}")
            for n, blob in blobs.items():
                p = os.path.join(SCRIPT_DIR, n)
                parent = os.path.dirname(p)
                if parent:
                    os.makedirs(parent, exist_ok=True)
                tmp = p + ".update-tmp"
                with open(tmp, "wb") as f:
                    f.write(blob)
                os.replace(tmp, p)
            # v5.27: shared-shelf registration mutates the global assets —
            # take the vault lock in public mode so a request can't swap
            # custom tiles mid-registration.
            if PUBLIC_MODE:
                with _vault_lock:
                    _reload_shared_shelf()
            else:
                _reload_shared_shelf()
            _ART_BACKFILL["state"] = "done"
            print("[hud] art backfill: complete")
        except Exception as e:
            _ART_BACKFILL["state"] = "failed"
            print(f"[hud] art backfill failed ({e}) — Check for updates > "
                  "repair fetches it on demand")

    threading.Thread(target=work, daemon=True).start()


# ---- v3.3: one-button animation ("Make it move") ------------------------------
def _divisor_frames(img):
    """Last-resort split for edge-to-edge sheets with no detectable gaps.
    Only fires when the shape clearly says 'strip' (much wider than tall);
    anything else comes back as one picture — a wrong split is worse than
    asking the user for a gapped sheet."""
    w, h = img.size
    if w < 1.8 * h:
        return [img]
    for n in range(8, 1, -1):
        if w % n:
            continue
        if h * 0.5 <= w / n <= h * 2.0:
            fw = w // n
            return [img.crop((c * fw, 0, (c + 1) * fw, h))
                    for c in range(n)][:CUSTOM_MAX_FRAMES]
    return [img]


def _autoslice_pil(img):
    """Split one picture into animation poses. Transparent gaps or a solid
    background color mark the cuts; otherwise try even splits."""
    img = img.convert("RGBA")
    if max(img.size) > 256:
        img.thumbnail((256, 256), core.Image.Resampling.NEAREST)
    w, h = img.size
    px = img.load()
    corners = (px[0, 0], px[w - 1, 0], px[0, h - 1], px[w - 1, h - 1])
    if all(c[3] == 0 for c in corners):
        def empty(p): return p[3] == 0
    elif len({(c[0], c[1], c[2]) for c in corners}) == 1:
        bg = (corners[0][0], corners[0][1], corners[0][2])

        def empty(p): return (p[0], p[1], p[2]) == bg
    else:
        return _divisor_frames(img)

    def bands(flags):
        out, i = [], 0
        n = len(flags)
        while i < n:
            if not flags[i]:
                j = i
                while j < n and not flags[j]:
                    j += 1
                out.append((i, j))
                i = j
            else:
                i += 1
        return out

    row_empty = [all(empty(px[x, y]) for x in range(w)) for y in range(h)]
    col_empty = [all(empty(px[x, y]) for y in range(h)) for x in range(w)]
    rb, cb = bands(row_empty), bands(col_empty)
    if not (len(cb) >= 2 and rb):
        return _divisor_frames(img)
    frames = []
    for (y0, y1) in rb:
        for (x0, x1) in cb:
            cell = img.crop((x0, y0, x1, y1))
            cw, ch = cell.size
            cpx = cell.load()
            if all(empty(cpx[x, y]) for y in range(ch) for x in range(cw)):
                continue  # stray blank cell
            frames.append(cell)
            if len(frames) >= CUSTOM_MAX_FRAMES:
                break
        if len(frames) >= CUSTOM_MAX_FRAMES:
            break
    return frames or _divisor_frames(img)


def _walkbob_frames(img):
    """v3.4: fake a walk from one front-facing picture — bob + sway offsets.
    Four frames: plant, lift+lean, plant, lift+lean the other way."""
    img = img.convert("RGBA")
    if max(img.size) > 256:
        img.thumbnail((256, 256), core.Image.Resampling.NEAREST)
    w, h = img.size
    bob = max(2, h // 16)     # ~6% vertical bounce — reads at any draw size
    sway = max(1, w // 32)    # ~3% side sway
    frames = []
    for dx, dy in ((0, 0), (sway, -bob), (0, 0), (-sway, -(bob // 2))):
        cell = core.Image.new("RGBA", (w, h), (0, 0, 0, 0))
        cell.paste(img, (dx, dy), img)
        frames.append(cell)
    return frames


def _clean_anim_state(sd, n_frames=None):
    """v5.43: one animation state -> sanitized dict. Unknown/invalid fields
    fall back to safe defaults; never raises on junk.
    v5.44: + fx_layers / tween_steps / frame_mods (n_frames hints the
    sequence length for frame_mods range validation)."""
    act = sd.get("act", "none")
    if act not in FX_ACTS:
        act = "none"
    try:
        amp = int(sd.get("amp", 70))
    except (TypeError, ValueError):
        amp = 70
    amp = max(0, min(100, amp))
    try:
        hue = int(sd.get("hue", 0))
    except (TypeError, ValueError):
        hue = 0
    hue = max(-180, min(180, hue))
    try:
        sat = int(sd.get("sat", 100))
    except (TypeError, ValueError):
        sat = 100
    sat = max(0, min(200, sat))
    try:
        bri = int(sd.get("bri", 100))
    except (TypeError, ValueError):
        bri = 100
    bri = max(0, min(200, bri))
    magic = sd.get("magic")
    if magic is not None:
        magic = str(magic).strip()
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", magic):
            magic = None
    try:
        frame_ms = int(sd.get("frame_ms", 400))
    except (TypeError, ValueError):
        frame_ms = 400
    frame_ms = max(80, min(2000, frame_ms))
    frames = sd.get("frames")
    if isinstance(frames, list):
        frames = [f for f in frames
                  if isinstance(f, int) and 0 <= f < 64][:32] or None
    else:
        frames = None
    out = {"act": act, "amp": amp, "hue": hue, "sat": sat, "bri": bri,
           "magic": magic, "frame_ms": frame_ms}
    if frames:
        out["frames"] = frames
    # v5.44: non-destructive FX layers (stackable, reorderable, eye-toggled)
    layers = sd.get("fx_layers")
    if isinstance(layers, list):
        cl = [_clean_fx_layer(l) for l in layers[:FX_LAYER_MAX]]
        cl = [l for l in cl if l]
        if cl:
            out["fx_layers"] = cl
    # v5.44: auto in-betweening between poses (render-time crossfades) —
    # 0 = off, up to 4 tween frames per step
    try:
        ts = int(sd.get("tween_steps", 0))
    except (TypeError, ValueError):
        ts = 0
    ts = max(0, min(4, ts))
    if ts:
        out["tween_steps"] = ts
    # v5.44: per-frame mods keyed by sequence position —
    # {ms?, hue?, sat?, bri?} ("apply to this frame" advanced option)
    fm = _clean_frame_mods(sd.get("frame_mods"),
                           len(frames) if frames else None)
    if fm:
        out["frame_mods"] = fm
    return out


def _clean_anim(raw, n_frames=None):
    """v5.43: the tile's animation record ->
    {v, default, states: {idle, walk, sleep, talk, hurt, magic}, transitions}.
    v5.44: + per-state fx_layers / tween_steps / frame_mods (record version
    stamps v2 when any are present). n_frames hints the sequence length for
    frame_mods range validation; None accepts any non-negative position.
    Returns None when nothing usable survives."""
    if not isinstance(raw, dict):
        return None
    sraw = raw.get("states")
    if not isinstance(sraw, dict):
        return None
    states = {}
    for st, sd in sraw.items():
        if st in ANIM_STATES and isinstance(sd, dict):
            states[st] = _clean_anim_state(sd, n_frames)
    if not states:
        return None
    default = raw.get("default")
    if default not in states:
        default = "idle" if "idle" in states else sorted(states)[0]
    # v5.44: stamp v2 when any state carries the new filmstrip fields
    v2 = any("fx_layers" in s or "tween_steps" in s or "frame_mods" in s
             for s in states.values())
    out = {"v": 2 if v2 else 1, "default": default, "states": states}
    trow = raw.get("transitions")
    if isinstance(trow, dict):
        tr = {}
        for k, v in trow.items():
            if not (isinstance(k, str) and "->" in k):
                continue
            a, b = k.split("->", 1)
            if a in ANIM_STATES and b in ANIM_STATES and isinstance(v, dict):
                try:
                    bm = int(v.get("blend_ms", 150))
                except (TypeError, ValueError):
                    bm = 150
                tr[k] = {"blend_ms": max(0, min(1000, bm))}
        if tr:
            out["transitions"] = tr
    return out


RIG_DIRS = ("down", "up", "left", "right")

def _clean_rig(raw, n_frames=None):
    """v5.61.0: character rig -> {v, actions: {name: {dir: {frames, frame_ms}}},
    default_action, default_direction}. Frame indices are clamped to the strip.
    Returns None when nothing usable survives."""
    if not isinstance(raw, dict):
        return None
    araw = raw.get("actions")
    if not isinstance(araw, dict):
        return None
    actions = {}
    for aname, adir in araw.items():
        if not isinstance(aname, str) or not aname.strip():
            continue
        aname = aname.strip()[:24]
        if not isinstance(adir, dict):
            continue
        dirs = {}
        for d in RIG_DIRS:
            c = adir.get(d)
            if not isinstance(c, dict):
                continue
            fr = c.get("frames")
            if not isinstance(fr, list):
                continue
            frames = []
            for f in fr:
                try:
                    fi = int(f)
                except (TypeError, ValueError):
                    continue
                if fi < 0:
                    continue
                if n_frames and fi >= n_frames:
                    continue
                frames.append(fi)
            if not frames:
                continue
            try:
                ms = int(c.get("frame_ms", 400))
            except (TypeError, ValueError):
                ms = 400
            dirs[d] = {"frames": frames, "frame_ms": max(40, min(2000, ms))}
        if dirs:
            actions[aname] = dirs
    if not actions:
        return None
    default_action = raw.get("default_action")
    if default_action not in actions:
        default_action = "idle" if "idle" in actions else sorted(actions)[0]
    default_direction = raw.get("default_direction")
    if default_direction not in RIG_DIRS:
        default_direction = "down"
    return {"v": 1, "actions": actions, "default_action": default_action,
            "default_direction": default_direction}


def _shift_hue(img, degrees):
    """v5.43: rotate the hue of an RGBA PIL image by degrees."""
    hsv = img.convert("HSV")
    h, s, v = hsv.split()
    shift = int(round(degrees / 360.0 * 255)) % 256
    h = h.point(lambda p: (p + shift) % 256)
    return core.Image.merge("HSV", (h, s, v)).convert("RGBA")


def _glow_layer(w, h, color, alpha):
    """v5.43: a radial colored glow canvas (w,h), alpha 0..1 — the baked
    version of the Magic Aura preset for single-picture bring-to-life."""
    try:
        r = int(color[1:3], 16); g = int(color[3:5], 16); b = int(color[5:7], 16)
    except (TypeError, ValueError, IndexError):
        r, g, b = 255, 215, 95
    mask = core.Image.radial_gradient("L").resize((w * 2, h * 2),
                                                  core.Image.Resampling.BILINEAR)
    mask = mask.crop((w // 2, h // 2, w // 2 + w, h // 2 + h))
    # radial_gradient runs black-center -> white-edge; a glow wants the
    # opposite, brightest behind the sprite
    mask = core.ImageOps.invert(mask)
    mask = mask.point(lambda p: int(p * max(0.0, min(1.0, alpha))))
    glow = core.Image.new("RGBA", (w, h), (r, g, b, 0))
    glow.putalpha(mask)
    return glow


def _apply_hsb_pil(img, hue, sat, bri):
    """v5.44: PIL twin of the client's canvas filter stack
    (hue-rotate -> saturate -> brightness, same order)."""
    f = img.convert("RGBA")
    if hue:
        f = _shift_hue(f, hue)
    if sat != 100:
        f = core.ImageEnhance.Color(f).enhance(max(0.0, sat / 100.0))
    if bri != 100:
        f = core.ImageEnhance.Brightness(f).enhance(max(0.0, bri / 100.0))
    return f


def _motion_xform(img, ox, oy, scx, scy, rot_deg):
    """Rotate (deg, about center), scale, then translate — the shared
    compose step for the learned motion styles (flight/glide/leap/dash/
    victory/swim/run). Center-anchored, mirroring the client's
    drawFxParams (which transforms about the tile center). Returns a
    same-size RGBA cell; a zero transform returns the frame untouched
    (so amp 0 stays a no-op)."""
    img = img.convert("RGBA")
    w, h = img.size
    if rot_deg:
        img = img.rotate(rot_deg, core.Image.Resampling.BILINEAR,
                         expand=False)
    nw, nh = max(1, round(w * scx)), max(1, round(h * scy))
    if (nw, nh) != (w, h):
        img = img.resize((nw, nh), core.Image.Resampling.BILINEAR)
    cell = core.Image.new("RGBA", (w, h), (0, 0, 0, 0))
    cell.paste(img, ((w - nw) // 2 + int(round(ox)),
                     (h - nh) // 2 + int(round(oy))), img)
    return cell


def _apply_act_transform(img, act, amp, phase):
    """v5.44: one preset's motion as a pure function of a frame + loop phase
    (0..1). Extracted from _tween_frames so the export renderer, FX layers,
    and the client preview all move identically — never forked math."""
    img = img.convert("RGBA")
    w, h = img.size
    k = max(0.0, min(1.0, (amp or 0) / 100.0))
    ph = 2 * math.pi * phase
    cell = core.Image.new("RGBA", (w, h), (0, 0, 0, 0))
    if act == "pulse":
        # conservative H/S/B throb — the old scale-throb lives on as "alive"
        s = math.sin(ph)
        f = core.ImageEnhance.Brightness(img).enhance(1 + 0.10 * k * s)
        f = core.ImageEnhance.Color(f).enhance(1 + 0.08 * k * s)
        hs = 6 * k * s
        if hs:
            f = _shift_hue(f, hs)
        cell.paste(f, (0, 0), f)
    elif act == "bounce":
        # squash & stretch, bottom-anchored so he lands on his feet
        sq = max(0.0, math.cos(ph))
        scx, scy = 1 + 0.07 * k * sq, 1 - 0.10 * k * sq
        lift = int(round(abs(math.sin(ph)) * h * 0.14 * k))
        nw, nh = max(1, round(w * scx)), max(1, round(h * scy))
        r = img.resize((nw, nh), core.Image.Resampling.BILINEAR)
        cell.paste(r, ((w - nw) // 2, h - nh - lift), r)
    elif act == "float":
        oy = -int(round((0.5 + 0.5 * math.sin(ph)) * h * 0.07 * k))
        cell.paste(img, (0, oy), img)
    elif act == "shake":
        r = img.rotate(3 * k * math.sin(2 * ph),
                       core.Image.Resampling.BILINEAR, expand=False)
        ox = int(round(0.03 * w * k * math.sin(2 * ph)))
        cell.paste(r, (ox, 0), r)
    elif act == "alive":
        sc = 1 + 0.035 * k * math.sin(ph)
        nw, nh = max(1, round(w * sc)), max(1, round(h * sc))
        r = img.resize((nw, nh), core.Image.Resampling.BILINEAR)
        cell.paste(r, ((w - nw) // 2, (h - nh) // 2), r)
    elif act == "flight":
        # Fly_Flap (0.75 s clip): hover lift + a double-flap bob,
        # wingbeat breathing, a slight banking sway
        oy = -(0.08 + 0.05 * math.sin(2 * ph)) * h * k
        sc = 1 + 0.02 * k * math.sin(2 * ph)
        cell = _motion_xform(img, 0, oy, sc, sc, 2 * k * math.sin(ph))
    elif act == "glide":
        # Fly_Glide (2.00 s clip): sustained spread-wing drift — slow
        # lift, forward-back drift, banking tilt
        oy = -(0.06 + 0.03 * math.sin(ph)) * h * k
        ox = 0.04 * w * k * math.sin(ph)
        cell = _motion_xform(img, ox, oy, 1, 1, 3 * k * math.sin(ph))
    elif act == "leap":
        # Godot leap (927 px at 450 px/s, apex 309 px): one arc per
        # loop, nose up in flight, squash on landing
        arc = math.sin(math.pi * phase)
        oy = -arc * 0.22 * h * k
        land = max(0.0, math.cos(ph))
        cell = _motion_xform(img, 0, oy, 1 + 0.06 * k * land,
                             1 - 0.08 * k * land, -4 * k * arc)
    elif act == "dash":
        # Godot battle dash (900 px/s burst): a fast forward lunge in
        # the first 40% of the loop, stretched long, then still
        e = (0.5 - 0.5 * math.cos(2 * math.pi * phase / 0.4)
             if phase < 0.4 else 0.0)
        cell = _motion_xform(img, e * 0.10 * w * k, 0,
                             1 + 0.12 * k * e, 1 - 0.08 * k * e,
                             3 * k * e)
    elif act == "victory":
        # rear-up celebration: rises tall at the apex, sways side to side
        hv = 0.5 - 0.5 * math.cos(ph)
        oy = -hv * 0.12 * h * k
        ox = 0.03 * w * k * math.sin(2 * ph)
        cell = _motion_xform(img, ox, oy, 1 - 0.04 * k * hv,
                             1 + 0.10 * k * hv, 5 * k * math.sin(ph))
    elif act == "swim":
        # undulation: a slow horizontal wave with a body roll
        ox = 0.05 * w * k * math.sin(ph)
        oy = -0.02 * h * k * math.sin(2 * ph)
        cell = _motion_xform(img, ox, oy,
                             1 + 0.03 * k * math.sin(2 * ph), 1,
                             5 * k * math.sin(ph))
    elif act == "run":
        # Walk mid-stride + forward lean: quick double bob, leaning in
        oy = -abs(math.sin(2 * ph)) * 0.06 * h * k
        cell = _motion_xform(img, 0, oy,
                             1 + 0.04 * k * math.sin(2 * ph), 1,
                             4 * k + 2 * k * math.sin(2 * ph))
    else:  # "none" and anything unknown: the frame, untouched
        cell.paste(img, (0, 0), img)
    return cell


def _aura_layer(img, color, amp, phase):
    """v5.44: the Magic Aura as a reusable renderer effect — a colored glow
    composited BEHIND the frame, pulsing with the loop phase. Non-destructive:
    no hand-painted glow frames anywhere."""
    img = img.convert("RGBA")
    w, h = img.size
    k = max(0.0, min(1.0, (amp or 0) / 100.0))
    ph = 2 * math.pi * phase
    glow = _glow_layer(w, h, color or "#ffd75f",
                       0.35 + 0.30 * k * math.sin(ph))
    cell = core.Image.new("RGBA", (w, h), (0, 0, 0, 0))
    cell.paste(glow, (0, 0), glow)
    cell.paste(img, (0, 0), img)
    return cell


def _apply_fx_layers(img, layers, phase):
    """v5.44: stack the state's FX layers over a rendered frame, in order.
    Hidden layers (eye toggled off) are skipped. Motion layers reuse the
    same transform math as the base act; aura is the shared glow renderer."""
    out = img
    for l in layers or []:
        if not isinstance(l, dict) or not l.get("visible", True):
            continue
        kind = l.get("kind")
        if kind == "aura":
            out = _aura_layer(out, l.get("magic"), l.get("amp", 70), phase)
        elif kind in FX_LAYER_KINDS and kind != "aura":
            out = _apply_act_transform(out, kind, l.get("amp", 70), phase)
    return out


def _tween_frames(img, preset, amp, magic=None, n=6):
    """v5.43: tween-style auto in-betweening — generate n frames from one
    picture by interpolating the preset's motion. Every frame is a real
    editable tile frame (never a dead-end render): the Advanced animator
    retimes / retints / re-acts them like any other frames.
    v5.44: the motion math moved into _apply_act_transform (shared with
    exports and FX layers); the aura into _aura_layer."""
    img = img.convert("RGBA")
    if max(img.size) > 256:
        img.thumbnail((256, 256), core.Image.Resampling.NEAREST)
    frames = []
    for i in range(n):
        if preset == "magic":
            frames.append(_aura_layer(img, magic, amp, i / n))
        else:
            frames.append(_apply_act_transform(img, preset, amp, i / n))
    return frames


def _preset_anim_record(preset, amp, magic, frame_ms):
    """v5.43: the editable animation record a bring-to-life lands as —
    Idle/Walk/Sleep states sharing the preset's parameters. The client and
    /api/custom/update speak the same shape."""
    if preset not in ANIM_PRESETS:
        preset = "alive"
    try:
        amp = max(0, min(100, int(amp)))
    except (TypeError, ValueError):
        amp = 70
    mag = str(magic or "").strip()
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", mag or ""):
        mag = "#ffd75f"
    st = {"act": ("none" if preset == "magic" else preset), "amp": amp,
          "hue": 0, "sat": 100, "bri": 100,
          "magic": (mag if preset == "magic" else None),
          "frame_ms": frame_ms}
    idle = dict(st)
    idle["frame_ms"] = max(frame_ms, 600)   # idle breathes slower
    sleep = {"act": "none", "amp": 0, "hue": 0, "sat": 100, "bri": 100,
             "magic": None, "frame_ms": 1200, "frames": [0]}
    return {"v": 1, "default": "idle",
            "states": {"idle": idle, "walk": dict(st), "sleep": sleep},
            "transitions": {"idle->walk": {"blend_ms": 150},
                            "walk->idle": {"blend_ms": 200}}}


def _bring_to_life_frames(img, preset, intensity, magic):
    """v5.43: one picture -> frames + anim record. A real multi-pose sheet
    keeps its sliced poses (the preset rides on top as editable parameters);
    a single picture gets tweened in-between frames of the preset's motion."""
    if preset not in ANIM_PRESETS:
        preset = "alive"
    frames = _autoslice_pil(img)
    if len(frames) == 1:
        return _tween_frames(img, preset, intensity, magic), preset
    return frames, "sliced"


def _render_anim_sequence(tile_dir, files, sd, cap=64):
    """v5.44: the full animation stack for one state, rendered server-side
    for export: base frames -> per-frame mods -> state H/S/B -> act motion
    -> FX layers -> tween in-betweens. Returns [(PIL RGBA, ms)].

    Tweening splits each frame's slot into (steps+1) equal ticks — the frame
    then its crossfades to the next — so the loop keeps its total time and
    just gets smoother (the client preview uses the same tick math)."""
    n = len(files)
    if not n:
        return []
    fl = sd.get("frames")
    if isinstance(fl, list):
        seq = [f for f in fl if isinstance(f, int) and 0 <= f < n]
    else:
        seq = list(range(n))
    seq = (seq or [0])[:cap]
    mods = sd.get("frame_mods") if isinstance(sd.get("frame_mods"),
                                              dict) else {}
    hue = sd.get("hue", 0)
    sat = sd.get("sat", 100)
    bri = sd.get("bri", 100)
    act = sd.get("act", "none")
    amp = sd.get("amp", 70)
    layers = [l for l in (sd.get("fx_layers") or [])
              if isinstance(l, dict) and l.get("visible", True)]
    try:
        steps = max(0, min(4, int(sd.get("tween_steps") or 0)))
    except (TypeError, ValueError):
        steps = 0
    m = len(seq)
    rendered = []
    for j, fi in enumerate(seq):
        try:
            base = core.Image.open(os.path.join(tile_dir,
                                                files[fi])).convert("RGBA")
        except Exception:
            continue
        fm = mods.get(str(j), {})
        if not isinstance(fm, dict):
            fm = {}
        img = _apply_hsb_pil(base, fm.get("hue", 0), fm.get("sat", 100),
                             fm.get("bri", 100))
        img = _apply_hsb_pil(img, hue, sat, bri)
        phase = j / m
        img = _apply_act_transform(img, act, amp, phase)
        img = _apply_fx_layers(img, layers, phase)
        try:
            dur = max(80, min(2000, int(fm.get("ms") or
                                       sd.get("frame_ms", 400))))
        except (TypeError, ValueError):
            dur = 400
        rendered.append((img, dur))
    if steps and len(rendered) > 1:
        out = []
        for j, (img, dur) in enumerate(rendered):
            nxt = rendered[(j + 1) % len(rendered)][0]
            tick = dur / (steps + 1)
            out.append((img, tick))
            for s in range(1, steps + 1):
                a = s / (steps + 1)
                try:
                    out.append((core.Image.blend(img, nxt, a), tick))
                except Exception:
                    out.append((img.copy(), tick))
        return out
    return rendered


def _anim_seq_for_state(files, sd):
    """v5.44: the state's effective frame sequence — the explicit frames
    list (validated) or every file in order. Shared by the frame ops."""
    n = len(files)
    fl = sd.get("frames") if isinstance(sd, dict) else None
    if isinstance(fl, list):
        seq = [f for f in fl if isinstance(f, int) and 0 <= f < n]
    else:
        seq = list(range(n))
    return seq or [0]


def _anim_frame_op(entry, tile_dir, state, op, pos, ms=None, direction=0):
    """v5.44: the filmstrip frame engine — dup | del | move | retime on one
    state's frame sequence. Returns (anim_record, frame_count) or
    (None, error). dup copies the frame's file and appends it (other states
    keep their indexes); del removes the file, renumbers the rest, and
    remaps EVERY state's frame lists + this state's per-frame mods so
    nothing dangles. Registry is saved by the caller."""
    files = list(entry.get("files") or [])
    n = len(files)
    if not n:
        return None, "no frames"
    if state not in ANIM_STATES:
        return None, "bad state"
    tid = entry.get("id")
    anim = _clean_anim(entry.get("anim"), n) or {"v": 1, "default": "idle",
                                                 "states": {}, "transitions": {}}
    states = anim["states"]
    sd = states.get(state)
    if not isinstance(sd, dict):
        sd = {}
        states[state] = sd
    seq = _anim_seq_for_state(files, sd)
    m = len(seq)
    if not (0 <= pos < m):
        return None, "bad pos"
    mods = dict(sd.get("frame_mods") or {})

    def shift_mods(after, delta, inherit=None):
        """Remap position-keyed mods around an insert/delete at `after`.
        dup (+1): later positions shift up; the copy inherits the source's
        mods. del (-1): later positions shift down; the gone position's
        mods go with it."""
        nm = {}
        for k, v in mods.items():
            try:
                p = int(k)
            except (TypeError, ValueError):
                continue
            if delta < 0 and p == after:
                continue
            nm[str(p + delta if p > after else p)] = v
        if inherit is not None:
            nm[str(after + 1)] = dict(inherit)
        return nm

    def valid_list(fl):
        if isinstance(fl, list):
            return [f for f in fl if isinstance(f, int) and 0 <= f < n]
        return list(range(n))

    if op == "dup":
        src = os.path.join(tile_dir, files[seq[pos]])
        try:
            im = core.Image.open(src).convert("RGBA")
        except Exception:
            return None, "unreadable frame"
        fn = f"{tid}_f{n}.png"
        try:
            im.save(os.path.join(tile_dir, fn), "PNG")
        except Exception:
            return None, "could not write frame"
        files.append(fn)
        mods = shift_mods(pos, +1, mods.get(str(pos)))
        seq.insert(pos + 1, n)
        sd["frames"] = seq
    elif op == "del":
        if n == 1:
            return None, "can't delete the last frame"
        fi = seq.pop(pos)
        mods = shift_mods(pos, -1)
        # which files survive? anything still referenced by any state
        used = set()
        for sname, sdd in states.items():
            fl = seq if sname == state else valid_list(sdd.get("frames"))
            used.update(fl)
        if fi not in used:
            # prune the file and renumber everything above it
            idx = {old: new for new, old in
                   enumerate(i for i in range(n) if i != fi)}
            for i in range(n):
                if i == fi:
                    try:
                        os.remove(os.path.join(tile_dir, files[i]))
                    except OSError:
                        pass
                elif i > fi:
                    try:
                        os.rename(os.path.join(tile_dir, files[i]),
                                  os.path.join(tile_dir, files[idx[i]]))
                    except OSError:
                        pass
            old_n = n
            new_files = []
            for i in range(old_n):
                if i == fi:
                    continue
                # files above the hole were renamed down onto the name
                # the file below them used to carry
                new_files.append(files[i] if i < fi else files[idx[i]])
            files = new_files
            n = len(files)
            for sname, sdd in states.items():
                if sname == state:
                    fl = seq
                else:
                    rfl = sdd.get("frames")
                    # validate against the OLD numbering, then remap
                    fl = ([f for f in rfl
                           if isinstance(f, int) and 0 <= f < old_n]
                          if isinstance(rfl, list) else list(range(old_n)))
                sdd["frames"] = [idx[f] for f in fl if f in idx]
            seq = states[state]["frames"]
        sd["frames"] = seq
        if not sd["frames"]:
            sd.pop("frames", None)  # empty -> fall back to all files
    elif op == "move":
        q = pos + (1 if direction > 0 else -1)
        if not (0 <= q < m):
            return None, "can't move that way"
        seq[pos], seq[q] = seq[q], seq[pos]
        a, b = mods.get(str(pos)), mods.get(str(q))
        mods.pop(str(pos), None)
        mods.pop(str(q), None)
        if a is not None:
            mods[str(q)] = a
        if b is not None:
            mods[str(pos)] = b
        sd["frames"] = seq
    elif op == "retime":
        try:
            ms = max(80, min(2000, int(ms)))
        except (TypeError, ValueError):
            return None, "bad ms"
        cur = dict(mods.get(str(pos)) or {})
        cur["ms"] = ms
        mods[str(pos)] = cur
        sd["frames"] = seq
    else:
        return None, "bad op"
    if mods:
        sd["frame_mods"] = mods
    else:
        sd.pop("frame_mods", None)
    # re-stamp: the record may have gained/lost its v2 fields
    anim = _clean_anim(anim, len(files)) or anim
    entry["anim"] = anim
    entry["files"] = files
    return anim, len(files)


def _anim_share_doc(entry, tile_dir, state, sd, frames_b64):
    """v5.44: the single-file share format — one JSON doc carries the tile's
    name, the tile's RAW base frames (file order, base64 PNGs), and the full
    anim record, so another Crumbs install can import it whole with the
    anim indexes still pointing at the right art (a lossless round-trip)."""
    w = h = 0
    if frames_b64:
        try:
            im = core.Image.open(io.BytesIO(base64.b64decode(
                frames_b64[0]))).convert("RGBA")
            w, h = im.size
        except Exception:
            pass
    return {"format": "crumbs-anim/1", "app": "crumbs-world",
            "app_version": APP_VERSION, "tile": entry.get("name", "custom"),
            "state": state, "cell": [w, h], "frames": frames_b64,
            "anim": _clean_anim(entry.get("anim")) or None,
            "exported": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}


def _body_scope(body):
    """v3.8: import shelf — 'shared' publishes to the shared library, anything
    else stays on this device."""
    return "shared" if body.get("scope") == "shared" else "local"


def _store_custom_tile(name, preset, frame_ms, pil_images, scope="local",
                       flavor=None, anim=None):
    """Write PIL frames to the right shelf (this device / shared), register the
    tile, save that shelf's registry. Returns (entry, note) — note carries a
    category-guardrail correction for the client to toast, or None.
    flavor: explicit world/decor override, else name-guessed.
    Rolls back partial writes on failure."""
    tile_dir = SHARED_DIR if scope == "shared" else _custom_dir()
    store = _shared_tiles if scope == "shared" else _custom_tiles
    tid = assets._next_id()
    files = []
    try:
        for i, im in enumerate(pil_images):
            im = im.convert("RGBA")
            if max(im.size) > 256:
                im.thumbnail((256, 256), core.Image.Resampling.NEAREST)
            fn = f"{tid}_f{i}.png"
            im.save(os.path.join(tile_dir, fn), "PNG")
            files.append(fn)
    except Exception:
        for fn in files:
            try:
                os.remove(os.path.join(tile_dir, fn))
            except OSError:
                pass
        raise
    # v5.29: category guardrails — the subcategory is validated server-side
    # at import time (never trust the client alone); a contradicting
    # assignment is auto-corrected with a note, never silently kept.
    sub, _moved, note = core.validate_taxonomy(
        name, preset, core.guess_subcategory(name, preset))
    entry = {"id": tid, "name": name, "preset": preset,
             "solid": TILE_PRESETS[preset]["solid"],
             "height": TILE_PRESETS[preset]["height"],
             # v5.25: filename-hint auto-categorization at import time —
             # the docs' "automatic categorization" TODO, done.
             "subcategory": sub,
             # v5.29: True while the subcategory is machine-derived; a
             # rename re-derives it, an explicit assignment clears this.
             "subcategory_auto": True,
             # v5.29: taxonomy version — the boot migration skips entries
             # stamped with the current version. Old saves stay loadable;
             # a missing stamp just means "migrate me once".
             "taxonomy_v": 1,
             # v5.29: world/decor flavor — explicit wins, else name guess.
             # Additive: the palette tabs and routing are untouched.
             "flavor": (flavor if flavor in core.OBJ_FLAVORS else
                        core.guess_flavor(name, preset)),
             "swim": bool(TILE_PRESETS[preset].get("swim", False)),
             "deep": bool(TILE_PRESETS[preset].get("deep", False)),
             "frame_ms": frame_ms, "files": files, "scope": scope}
    if anim:  # v5.43: the editable animation record (states) lands with
        # the frames — bring-to-life output is never a dead-end render.
        entry["anim"] = anim
    store.append(entry)
    _register_custom_tile(entry, tile_dir)
    _save_custom_registry(scope)
    return entry, note

# ---- v3.4: patrol routes ----------------------------------------------------
_patrols = []          # [{id, tile_id, points: [[x, y], ...]}]
_patrol_seq = {"next": 1}


def _save_patrols():
    try:
        _atomic_write_json(_patrol_save(),
                           _stamp({"patrols": _patrols, "next": _patrol_seq["next"]}))
    except Exception as e:
        print(f"[hud] could not save patrols: {e}")


# ---- v5.61: biome entity placement with auto-patrols -------------------------
# When Map gen runs, Lloyd can check which entity types to auto-place.
# Trees go on the object layer (static). Animals, creatures, and characters
# become NPCs with random patrol routes. Only runs on fresh generation.
ENTITY_TILES = {
    # (tile_ids, role, name_prefix, line)
    "trees": ([70052, 70053, 70054], None, None, None),  # Oak, Birch, Autumn
    "animals": ([70062, 70063, 70065, 70066, 70067], "animal", "Wild",
                "sniff sniff"),
    "creatures": ([70064, 70068, 70069, 70070, 70071, 70072, 70073],
                  "monster", None, "Grrr..."),
    "characters": ([70074, 70075, 70076, 70077, 70078, 70079, 70080, 70081],
                   "villager", "Traveler", "Mind the roads, traveler."),
}

# Human-readable names for the entity tiles (for NPC naming)
_ENTITY_NAMES = {
    70052: "Oak tree", 70053: "Birch tree", 70054: "Autumn tree",
    70062: "Pig", 70063: "Hound", 70065: "Rat", 70066: "Sheep", 70067: "Bee",
    70064: "Spider", 70068: "Goblin", 70069: "Orc warrior",
    70070: "Orc knight", 70071: "Hydra", 70072: "Treant",
    70073: "Skeleton", 70074: "Knight", 70075: "Wizard",
    70076: "Angel warrior", 70077: "Fighter", 70078: "Red guard",
    70079: "Tide warrior", 70080: "Paladin", 70081: "Merfolk",
}


# ---- v5.61: Melody's designer room templates -------------------------------
# Each template is a dict describing a room style. The builder function
# _melody_build_room() takes (x, y, w, h, style) and returns a list of
# (tx, ty, layer, tile_id) placements. Layers: "floor" -> world.data,
# "wall" -> world.data (perimeter), "object" -> world.object_layer.
#
# Tile IDs from shared_library.json (all verified present):
#   Floors: 70000 dark, 70001 teal, 70007 cobblestone, 70009 dirt,
#           70010 blue mosaic, 70011 red mosaic
#   Walls: 70012 stone, 70013 gray, 70015 dark, 70017 brick
#   Doors: 70032 wooden, 70034 oak, 70035 blue
#   Decor: 70040 gold chest, 70041 chest, 70043 fountain, 70046 statue,
#          70048 brazier, 70049 altar

MELODY_ROOM_TEMPLATES = {
    "tavern": {
        "label": "Tavern",
        "floor": 70009,   # dirt — warm, worn
        "wall": 70017,    # brick
        "door": 70032,    # wooden door
        # furniture: (dx, dy, tile_id) relative to room origin
        # placed on object layer after floor/walls
        "furniture": [
            # central tables (chests as tables for v1)
            (2, 2, 70041), (5, 2, 70041),
            (2, 5, 70041), (5, 5, 70041),
            # brazier as fireplace in corner
            (1, 1, 70048),
            # bar counter along north wall (chests)
            (3, 1, 70040), (4, 1, 70040),
        ],
    },
    "dungeon": {
        "label": "Dungeon cell",
        "floor": 70000,   # dark floor
        "wall": 70012,    # stone wall
        "door": 70034,    # oak door (heavy)
        "furniture": [
            (1, 1, 70048),  # brazier (torch)
            (5, 5, 70046),  # statue (or chains stand-in)
            (3, 3, 70041),  # chest (loot)
        ],
    },
    "bedroom": {
        "label": "Bedroom",
        "floor": 70009,   # dirt (wood-like warmth)
        "wall": 70013,    # gray wall
        "door": 70032,    # wooden door
        "furniture": [
            (1, 1, 70041),  # chest (dresser stand-in)
            (5, 1, 70040),  # gold chest (wardrobe)
            (1, 5, 70048),  # brazier (lamp)
        ],
    },
    "shop": {
        "label": "Shop",
        "floor": 70007,   # cobblestone
        "wall": 70017,    # brick
        "door": 70035,    # blue door
        "furniture": [
            # counter row
            (2, 1, 70041), (3, 1, 70041), (4, 1, 70041),
            # display shelves (chests)
            (1, 3, 70040), (5, 3, 70040),
            # fountain as decoration
            (3, 5, 70043),
        ],
    },
    "chapel": {
        "label": "Chapel",
        "floor": 70010,   # blue mosaic
        "wall": 70012,    # stone wall
        "door": 70034,    # oak door
        "furniture": [
            (3, 1, 70049),  # altar at north
            (1, 3, 70048), (5, 3, 70048),  # braziers
            (3, 5, 70046),  # statue
        ],
    },
    "library": {
        "label": "Library",
        "floor": 70001,   # teal tiles
        "wall": 70013,    # gray wall
        "door": 70032,    # wooden door
        "furniture": [
            (1, 1, 70040), (2, 1, 70040), (4, 1, 70040), (5, 1, 70040),
            (1, 5, 70041), (5, 5, 70041),
            (3, 3, 70043),  # fountain center
        ],
    },
}


def _melody_build_room(x, y, w, h, style, overwrite=False):
    """v5.61: Build a room from a template.
    
    Returns (placements, errors) where placements is a list of
    (tx, ty, layer, tile_id). Does NOT write to world — the caller
    wraps in _undoable().
    """
    tmpl = MELODY_ROOM_TEMPLATES.get(style)
    if not tmpl:
        return ([], [f"unknown style '{style}'"])
    
    if w < 5 or h < 5:
        return ([], ["room too small (min 5x5)"])
    if w > 30 or h > 30:
        return ([], ["room too large (max 30x30)"])
    
    placements = []
    errors = []
    
    def _in_bounds(tx, ty):
        return 0 <= tx < world.width and 0 <= ty < world.height
    
    def _is_empty(tx, ty, layer):
        if layer == "floor":
            return world.data[ty][tx] == 0
        elif layer == "object":
            return world.object_layer[ty][tx] is None
        return True
    
    # v5.61: floor interior
    for dy in range(1, h - 1):
        for dx in range(1, w - 1):
            tx, ty = x + dx, y + dy
            if not _in_bounds(tx, ty):
                errors.append(f"out of bounds at ({tx},{ty})")
                continue
            if not overwrite and not _is_empty(tx, ty, "floor"):
                continue
            placements.append((tx, ty, "floor", tmpl["floor"]))
    
    # v5.61: walls on perimeter
    for dx in range(w):
        for dy in (0, h - 1):
            tx, ty = x + dx, y + dy
            if not _in_bounds(tx, ty):
                continue
            if not overwrite and not _is_empty(tx, ty, "floor"):
                continue
            placements.append((tx, ty, "floor", tmpl["wall"]))
    for dy in range(1, h - 1):
        for dx in (0, w - 1):
            tx, ty = x + dx, y + dy
            if not _in_bounds(tx, ty):
                continue
            if not overwrite and not _is_empty(tx, ty, "floor"):
                continue
            placements.append((tx, ty, "floor", tmpl["wall"]))
    
    # v5.61: door on south wall center (replace wall tile)
    door_x = x + w // 2
    door_y = y + h - 1
    if _in_bounds(door_x, door_y):
        # remove the wall placement at door position, add door
        placements = [p for p in placements
                      if not (p[0] == door_x and p[1] == door_y)]
        placements.append((door_x, door_y, "floor", tmpl["door"]))
    
    # v5.61: furniture on object layer
    for dx, dy, tid in tmpl["furniture"]:
        # scale furniture to room size (templates designed for ~7x7)
        fx = x + int(dx * w / 7)
        fy = y + int(dy * h / 7)
        if not _in_bounds(fx, fy):
            continue
        if not overwrite and not _is_empty(fx, fy, "object"):
            continue
        if tid not in assets.tiles:
            continue
        placements.append((fx, fy, "object", tid))
    
    return (placements, errors)


def _populate_entities(biome, seed, entities):
    """v5.61: Place entities on a freshly generated map.

    entities: dict like {"trees": True, "animals": True, ...}.
    Trees -> object_layer (static). Movers -> NPCs + patrols.
    Clears this map's existing NPCs/patrols first (fresh build, fresh cast).
    Returns (trees_placed, movers_placed).
    """
    global _npcs, _patrols
    import random as _rand
    rng = _rand.Random(seed ^ 0x5EED)
    
    # v5.61: fresh generation clears the old cast — their positions are
    # meaningless on new terrain. Only touches this map's records.
    _npcs.clear()
    _patrols = [p for p in _patrols if p.get("map") != _current_map]
    _save_npcs(_current_map)
    _save_patrols()
    
    w, h = world.width, world.height
    total_tiles = w * h
    
    # v5.61: density — roughly 1 entity per 350 tiles, split across the
    # enabled types. A 500x500 map gets ~714 entities total.
    enabled = [k for k in ("trees", "animals", "creatures", "characters")
               if entities.get(k)]
    if not enabled:
        return (0, 0)
    
    per_type = max(1, (total_tiles // 350) // len(enabled))
    # v5.61: cap at 200 per type — beyond that the map feels crowded
    # and the patrol tick gets expensive.
    per_type = min(per_type, 200)
    
    # v5.61: find all walkable tiles once, then sample from them.
    # _walkable() checks bounds, collision_layer, deep water, and solid.
    walkable = []
    for y in range(h):
        for x in range(w):
            if _walkable(x, y):
                walkable.append((x, y))
    if not walkable:
        return (0, 0)
    
    trees_placed = 0
    movers_placed = 0
    
    for etype in enabled:
        tile_ids, role, name_prefix, line = ENTITY_TILES[etype]
        # v5.61: only use tiles that actually exist in the asset library
        tile_ids = [tid for tid in tile_ids if tid in assets.tiles]
        if not tile_ids:
            continue
        
        placed = 0
        attempts = 0
        max_attempts = per_type * 10
        
        while placed < per_type and attempts < max_attempts:
            attempts += 1
            x, y = rng.choice(walkable)
            tid = rng.choice(tile_ids)
            
            if etype == "trees":
                # v5.61: trees are static objects — don't stack on existing
                if world.object_layer[y][x] is not None:
                    continue
                world.object_layer[y][x] = tid
                trees_placed += 1
                placed += 1
            else:
                # v5.61: movers become NPCs with patrol routes.
                # Don't stack NPCs on the same tile.
                if any(n["x"] == x and n["y"] == y for n in _npcs):
                    continue
                
                # v5.61: build the NPC record
                nid = _npc_seq["next"]
                _npc_seq["next"] += 1
                ename = _ENTITY_NAMES.get(tid, f"Entity {tid}")
                npc_name = f"{name_prefix} {ename}" if name_prefix else ename
                n = {"id": nid, "name": npc_name, "tile_id": tid,
                     "x": x, "y": y, "role": role, "line": line,
                     "stock": [], "gear": {"weapon": None, "tool": None}}
                _npcs.append(n)
                
                # v5.61: 3-5 waypoints in a 10x10 to 15x15 area around spawn.
                # All waypoints must be walkable.
                n_pts = rng.randint(3, 5)
                radius = rng.randint(5, 7)  # 10x10 to 14x14 area
                waypoints = [[x, y]]  # start at spawn
                wp_attempts = 0
                while len(waypoints) < n_pts and wp_attempts < 50:
                    wp_attempts += 1
                    wx = x + rng.randint(-radius, radius)
                    wy = y + rng.randint(-radius, radius)
                    if not _walkable(wx, wy):
                        continue
                    if [wx, wy] in waypoints:
                        continue
                    waypoints.append([wx, wy])
                
                # v5.61: need at least 2 points for a valid patrol
                if len(waypoints) >= 2:
                    pid = _patrol_seq["next"]
                    _patrol_seq["next"] += 1
                    _patrols.append({
                        "id": pid, "tile_id": tid, "x": x, "y": y,
                        "points": waypoints,
                        "pauses": [{"secs": 0, "mode": "stand"}
                                  for _ in waypoints],
                        "map": _current_map,
                    })
                
                movers_placed += 1
                placed += 1
    
    _save_npcs(_current_map)
    _save_patrols()
    _mark_dirty()
    return (trees_placed, movers_placed)


# ---- v5.12: Melody's mission workshop ---------------------------------------
# She designs missions from presets + a short questionnaire, builds the enemy
# flows the difficulty calls for, and playtests every objective herself.
_missions = []          # [{id,name,preset,difficulty,reward,objectives,
                        #   hazard_count,active,won,placed,danger}]
_mission_seq = {"next": 1}
mission_run = None      # live run state while play mode is active


# ---- v5.16: schema versioning + corrupt-sidecar recovery ---------------------
# Every sidecar save is stamped {"schema": SCHEMA_VERSION}. On load, older
# docs are migrated forward; docs newer than this build refuse with a clear
# message; corrupt JSON is quarantined (never fatal, never silently lost).


def _stamp(doc):
    """Stamp the data-schema version on a sidecar doc before saving."""
    doc["schema"] = SCHEMA_VERSION
    return doc


def _migrate_sidecar(kind, doc):
    """Bring a sidecar doc up to SCHEMA_VERSION. Returns the doc, or a
    {"error": ...} dict when the doc needs a newer app than this one."""
    if not isinstance(doc, dict):
        return {}
    v = doc.get("schema", 0)
    try:
        v = int(v)
    except (TypeError, ValueError):
        v = 0
    if v > SCHEMA_VERSION:
        return {"error": "needs newer Crumbs",
                "detail": f"this {kind} file was written by schema {v}; "
                          f"this build understands schema {SCHEMA_VERSION}. "
                          "Update the app to open it."}
    if v < SCHEMA_VERSION:
        # v0/v1 -> v2: nothing structural changed in the sidecars (the v2
        # change lives in the map file's object layer, migrated in
        # core.WorldMap.load); each loader already defaults, so just
        # record the migration.
        doc["schema"] = SCHEMA_VERSION
        doc["_migrated_from"] = v
    if v < 2:
        # v1 -> v2: per-cell height overrides and the .portals.json sidecar
        # are new. Old saves default cleanly — a blank height grid and no
        # portal links — so there is nothing to backfill, just re-stamp.
        doc["schema"] = 2
        doc["_migrated_from"] = v
    return doc


def _quarantine(path, exc):
    """Move a corrupt sidecar aside with a timestamp; never delete data."""
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    dest = f"{path}.corrupt-{stamp}"
    try:
        os.replace(path, dest)
    except OSError:
        dest = path + " (rename failed)"
    _log_event(f"quarantined corrupt {os.path.basename(path)} -> "
               f"{os.path.basename(dest)}: {exc}")
    print(f"[hud] quarantined corrupt {path}: {exc}")
    return dest


def _load_json_file(path, kind, default):
    """Load a JSON sidecar: migrate old schemas, quarantine corrupt files.

    Returns (doc, error). error is None on success (fresh or migrated);
    on a too-new schema, doc is {} and error names the problem.
    """
    try:
        with open(path) as f:
            doc = json.load(f)
    except FileNotFoundError:
        return default, None
    except ValueError as e:  # corrupt JSON — quarantine, start fresh
        _quarantine(path, e)
        return default, None
    except OSError as e:
        print(f"[hud] could not read {path}: {e}")
        return default, None
    doc = _migrate_sidecar(kind, doc)
    if isinstance(doc, dict) and doc.get("error"):
        return {}, doc
    return doc if isinstance(doc, dict) else default, None


def _load_entitlements():
    """Pack names this device is granted (entitlements.json is user data,
    gitignored — the storefront that sells grants is a Later item)."""
    try:
        d = json.load(open(_vpath("entitlements.json")))
        packs = d.get("packs", [])
        return set(packs) if isinstance(packs, list) else set()
    except (OSError, ValueError):
        return set()


def _pack_catalog():
    catalog, granted = [], _load_entitlements()
    for pack_path in sorted(glob.glob(os.path.join(_custom_dir(), "*.pack.json"))):
        try:
            doc = json.load(open(pack_path))
        except Exception:
            continue
        name = doc.get("name") or os.path.basename(pack_path)[:-len(".pack.json")]
        ent = doc.get("entitlement", "free")
        catalog.append({"pack": name, "entitlement": ent,
                        "granted": ent != "paid" or name in granted,
                        "tiles": len(doc.get("tiles", []))})
    return catalog, granted


def _missions_path(name):
    base = name[:-5] if name.endswith(".json") else name
    return _vpath(base + ".missions.json")


def _load_missions(name):
    global _missions, _mission_seq
    d, err = _load_json_file(_missions_path(name), "missions",
                             {"missions": [], "next": 1})
    if err:
        _log_event(f"missions sidecar: {err['detail']}")
        d = {"missions": [], "next": 1}
    _missions = d.get("missions", [])
    _mission_seq["next"] = d.get("next", len(_missions) + 1)


def _save_missions(name):
    try:
        with open(_missions_path(name), "w") as f:
            json.dump(_stamp({"missions": _missions,
                              "next": _mission_seq["next"]}), f)
    except OSError as e:
        print(f"[hud] could not save missions: {e}")


def _mission_by_id(mid):
    return next((m for m in _missions if m["id"] == mid), None)


def _mission_public(mission):
    """Copy a mission for API responses without revealing secret locations."""
    out = copy.deepcopy(mission)
    objectives = out.get("objectives")
    if isinstance(objectives, list):
        for objective in objectives:
            if isinstance(objective, dict) and objective.get("kind") == "treasure":
                objective.pop("cache_x", None)
                objective.pop("cache_y", None)
    return out


def _mission_summary(mission):
    public = _mission_public(mission)
    keys = ("id", "name", "preset", "difficulty", "reward", "objectives",
            "hazard_count", "active", "won", "best_medal", "best_steps")
    return {key: public[key] for key in keys if key in public}


# Melody's Tier-0 voice: deterministic lines (picked by mission id so she's
# consistent, not random). Warm, a little playful — Lloyd's kid.
_MELODY_LINES = {
    "built": [
        "Ooh, '{name}' — I like it. {diff} it is.",
        "'{name}' is ready, builder. {diff} — brave choice.",
        "Done! '{name}' is on the board. {diff}, just how you asked.",
    ],
    "tested_ok": [
        "I walked it myself — every mark is reachable. You've got this.",
        "Ran the route as a ghost: all clear. Go get '{name}'.",
        "Playtested and beatable. The {hazards} hazard(s) are the spicy part.",
    ],
    "tested_bad": [
        "Hmm, I tried to run it and got stuck: {issue} Want me to move the mark?",
        "My ghost couldn't finish it — {issue} Let's fix the map first.",
    ],
    "won": [
        "You did it! '{name}' complete! {reward}",
        "'{name}' — cleared! {reward} I'm proud of you, builder.",
    ],
}
_DIFF_WORDS = {1: "Gentle", 2: "Bold", 3: "Brave", 4: "Fierce", 5: "Legend"}


def _melody_says(kind, seed=0, **kw):
    lines = _MELODY_LINES[kind]
    line = lines[seed % len(lines)]
    try:
        return line.format(**kw)
    except (KeyError, IndexError):
        return line


def _mission_enemy_tile():
    """Melody drafts her challengers: mean-looking critters first."""
    pool = [t for t in _shared_tiles + _custom_tiles
            if t.get("preset") == "character"]
    if not pool:
        return None
    prefs = ("spider", "hound", "rat", "imp", "bat", "wolf", "goblin",
             "orc", "snake", "scorpion")
    for want in prefs:
        for t in pool:
            if want in t.get("name", "").lower():
                return t["id"]
    return pool[0]["id"]


def _mission_clear_hazards(mission):
    """Pull this mission's enemy flows off the map."""
    global _patrols
    mid = mission["id"]
    _patrols = [p for p in _patrols if p.get("mission_id") != mid]
    for x, y in mission.get("placed", []):
        if 0 <= x < world.width and 0 <= y < world.height:
            if core.obj_tid(world.object_layer[y][x]) == mission.get("enemy_tile"):
                world.object_layer[y][x] = None
    mission["placed"] = []
    mission["danger"] = []
    _save_patrols()


def _mission_place_hazards(mission):
    """Build the enemy flows this difficulty calls for: hazard patrols near
    the objectives. Returns (placed_count, danger_cells)."""
    _mission_clear_hazards(mission)
    n = mission.get("hazard_count", 0)
    if not n:
        return 0, []
    tid = _mission_enemy_tile()
    if tid is None:
        return 0, []
    mission["enemy_tile"] = tid
    targets = core.mission_target_cells(mission) or [(world.width // 2,
                                                      world.height // 2)]
    rng = random.Random(mission["id"] * 7919 + 13)  # deterministic per mission
    placed, danger = [], set()
    tries = 0
    while len(placed) < n and tries < 60:
        tries += 1
        tx, ty = targets[rng.randrange(len(targets))]
        ax = tx + rng.randint(-4, 4)
        ay = ty + rng.randint(-4, 4)
        if not (0 <= ax < world.width and 0 <= ay < world.height):
            continue
        if not _walkable(ax, ay) or world.object_layer[ay][ax] is not None:
            continue
        if any(abs(ax - px) + abs(ay - py) < 3 for px, py in placed):
            continue
        # route: anchor + 2-3 nearby walkable stops
        pts = [[ax, ay]]
        for _ in range(rng.randint(2, 3)):
            bx, by = pts[-1]
            cands = [(bx + dx, by + dy) for dx, dy in
                     ((1, 0), (-1, 0), (0, 1), (0, -1))]
            cands = [(x, y) for x, y in cands
                     if 0 <= x < world.width and 0 <= y < world.height
                     and _walkable(x, y) and [x, y] not in pts]
            if not cands:
                break
            pts.append(list(rng.choice(cands)))
        if len(pts) < 2:
            continue
        world.object_layer[ay][ax] = tid
        pid = _patrol_seq["next"]
        _patrol_seq["next"] += 1
        _patrols.append({"id": pid, "tile_id": tid, "x": ax, "y": ay,
                         "points": pts, "hazard": True,
                         "mission_id": mission["id"],
                         "map": _current_map})
        placed.append((ax, ay))
        danger.update((x, y) for x, y in pts)
    mission["placed"] = placed
    mission["danger"] = sorted(danger)
    _save_patrols()
    return len(placed), sorted(danger)


def _mission_playtest(mission):
    sx, sy = _find_spawn()
    return core.mission_playtest(
        world, mission, (sx, sy), _walkable,
        lambda ax, ay, bx, by: bool(_find_path(ax, ay, bx, by)[0]))


def _mission_start_run(mission):
    """Snapshot a fresh run when play mode starts."""
    global mission_run
    mission_run = {
        "mission_id": mission["id"],
        "objectives": copy.deepcopy(mission["objectives"]),
        "tick0": _tick_n,
        "inv0": dict(_inv),
        "steps": 0,
        "cache_found": False,
        "cache_hint": "No cache clues yet.",
        "won": False,
        "failed": False,
    }


def _mission_bump_meters(d_health=0):
    m = world_profile.get("meters", {})
    if m.get("health") and d_health:
        _meters["health"] = max(0, min(10, _meters["health"] + d_health))


def _check_mission(x, y):
    """Per hero step: hazard damage + objective progress. Returns events."""
    global mission_run, _gold
    events = []
    if not mission_run or mission_run["won"] or mission_run["failed"]:
        return events
    mission = _mission_by_id(mission_run["mission_id"])
    if mission is None:
        return events
    if any(o.get("kind") == "treasure" for o in mission_run["objectives"]):
        mission_run["steps"] = mission_run.get("steps", 0) + 1
    danger = {tuple(c) for c in mission.get("danger", [])}
    if (x, y) in danger:
        # v5.13: a drawn weapon keeps hazard ground at bay; a ward charm
        # softens it. Bare hands still bleed.
        w = _equipped_def("weapon")
        if w:
            events.append({"t": "toast",
                           "text": f"🗡️ your {w['name']} keeps them at bay!"})
        else:
            hurt = 1
            tool = _equipped_def("tool")
            if tool and tool.get("effect") == "ward":
                hurt = 0
                events.append({"t": "toast",
                               "text": f"🛡️ your {tool['name']} wards them off!"})
            if hurt:
                _mission_bump_meters(d_health=-hurt)
                _log_event("hazard hit")
                events.append({"t": "toast",
                               "text": "⚠ hazard patrol's ground — ouch!"})
            if _meters.get("health", 10) <= 0:
                mission_run["failed"] = True
                events.append({"t": "message",
                               "text": "The hazards got you… mission failed."})
                return events
    # v5.13: step onto a hazard's own anchor with a weapon drawn and you
    # drive it off the map for good.
    w = _equipped_def("weapon")
    if w:
        for hp in list(_patrols):
            if hp.get("hazard") and hp.get("mission_id") == mission["id"] \
                    and (hp.get("x"), hp.get("y")) == (x, y):
                _patrols.remove(hp)
                et = mission.get("enemy_tile")
                if et is not None and core.obj_tid(world.object_layer[y][x]) == et:
                    world.object_layer[y][x] = None
                mission["danger"] = sorted(
                    {tuple(c) for q in _patrols
                     if q.get("mission_id") == mission["id"]
                     for c in q.get("points", [])})
                _save_patrols()
                _save_missions(_current_map)
                _mark_dirty()
                events.append({"t": "npcs"})  # client rebuilds the walkers
                events.append({"t": "toast",
                               "text": f"⚔️ you drove it off with your "
                                       f"{w['name']}!"})
                _log_event("hazard defeated")
                break
    elapsed = _tick_n - mission_run["tick0"]
    gathered = {k: _inv.get(k, 0) - mission_run["inv0"].get(k, 0)
                for k in ("wood", "food")}
    for o in mission_run["objectives"]:
        if o.get("done") or o.get("failed"):
            continue
        k = o["kind"]
        if k == "reach" and (x, y) == (o["x"], o["y"]):
            o["done"] = True
            events.append({"t": "toast", "text": "📍 waypoint reached!"})
        elif k == "timed":
            o["elapsed"] = elapsed
            if (x, y) == (o["x"], o["y"]):
                o["done"] = True
                events.append({"t": "toast", "text": "⏱ made it in time!"})
            elif elapsed >= o["ticks"]:
                o["failed"] = True
                mission_run["failed"] = True
                events.append({"t": "message",
                               "text": "⏱ out of time… mission failed."})
                return events
        elif k == "collect":
            o["have"] = max(0, gathered.get(o["what"], 0))
            if o["have"] >= o["count"]:
                o["done"] = True
                events.append({"t": "toast",
                               "text": f"🌾 gathered {o['count']} {o['what']}!"})
        elif k == "survive":
            o["elapsed"] = elapsed
            if elapsed >= o["ticks"]:
                o["done"] = True
                events.append({"t": "toast", "text": "❤ survived!"})
        elif k == "treasure":
            if not mission_run.get("cache_found"):
                distance = abs(x - o["cache_x"]) + abs(y - o["cache_y"])
                if distance <= 2:
                    mission_run["cache_hint"] = "Something is very close."
                elif o.get("last_cache_distance") is None:
                    mission_run["cache_hint"] = "The cache is hidden nearby."
                elif distance < o["last_cache_distance"]:
                    mission_run["cache_hint"] = "The cache trail is warming."
                elif distance > o["last_cache_distance"]:
                    mission_run["cache_hint"] = "The cache trail is cooling."
                else:
                    mission_run["cache_hint"] = "No change — try another route."
                o["last_cache_distance"] = distance
                if (x, y) == (o["cache_x"], o["cache_y"]):
                    mission_run["cache_found"] = True
                    mission_run["cache_hint"] = "Secret cache found!"
                    events.append({"t": "toast",
                                   "text": "🗝 You found the hidden cache!"})
            if (x, y) == (o["x"], o["y"]):
                o["done"] = True
                events.append({"t": "toast", "text": "🎯 destination reached!"})
    if all(o.get("done") for o in mission_run["objectives"]):
        mission_run["won"] = True
        mission["won"] = True
        treasure = next((o for o in mission_run["objectives"]
                         if o.get("kind") == "treasure"), None)
        if treasure:
            steps = mission_run.get("steps", 0)
            medal = core.treasure_medal(
                steps, treasure["speed_goal"],
                mission_run.get("cache_found", False))
            medal_rank = {"bronze": 1, "silver": 2, "gold": 3}
            best_medal = mission.get("best_medal")
            if medal_rank[medal] > medal_rank.get(best_medal, 0):
                mission["best_medal"] = medal
            best_steps = mission.get("best_steps")
            if not isinstance(best_steps, int) or steps < best_steps:
                mission["best_steps"] = steps
            mission_run["result"] = {
                "medal": medal,
                "steps": steps,
                "cache_found": bool(mission_run.get("cache_found")),
                "best_medal": mission.get("best_medal"),
                "best_steps": mission.get("best_steps"),
            }
        _save_missions(_current_map)
        reward = mission.get("reward") or "bragging rights"
        msg = _melody_says("won", mission["id"], name=mission["name"],
                           reward=f"Reward: {reward}.")
        events.append({"t": "message", "text": "🏆 " + msg})
        # v5.13: a number in the reward ("100 gold stars") pays out in coin.
        mg = re.search(r"(\d+)", reward)
        if mg:
            g = min(9999, int(mg.group(1)))
            _gold += g
            events.append({"t": "toast", "text": f"🪙 +{g} gold!"})
        _log_event(f"mission won: {mission['name']}")
    return events


def _mission_run_text():
    if not mission_run:
        return ""
    m = _mission_by_id(mission_run["mission_id"])
    if not m:
        return ""
    tmp = dict(m)
    tmp["objectives"] = mission_run["objectives"]
    txt, _, _ = core.mission_progress_text(tmp)
    if any(o.get("kind") == "treasure" for o in mission_run["objectives"]):
        txt += " · " + mission_run.get("cache_hint", "No cache clues yet.")
    return txt


# ---- v5.13: gear — items on the ground, packs on backs, folks in town -------
# Weapons and tools are objects: defined from tiles, dropped on the map,
# picked up into a stacking inventory, equipped on the hero — and stocked
# by merchant NPCs for stores and markets.
_items = []          # [{id,name,tile_id,kind,power,effect,stack,price}]
_item_seq = {"next": 1}
_item_cells = {}     # "x,y" -> [item_id, qty] — the stuff lying on the map
_npcs = []           # [{id,name,tile_id,x,y,role,line,stock:[{item,price,qty}]}]
_npc_seq = {"next": 1}
_hero_inv = []       # [{item, qty}] — this run's pack, stacking
_gold = 25           # this run's coin

# ---- v5.35: Phase 2 — per-tile-type traits ---------------------------------
# Vault-wide (a sword is a sword on every map): str(tile_id) -> sanitized
# traits dict. Lives in tile_traits.json at the vault root. Resolution
# order everywhere: per-instance override > this > global default.
_tile_traits = {}


def _tile_traits_path():
    return _vpath("tile_traits.json")


def _load_tile_traits():
    global _tile_traits
    _tile_traits = {}
    try:
        p = _tile_traits_path()
        if os.path.exists(p):
            with open(p, "r", encoding="utf-8") as f:
                d = json.load(f)
            if isinstance(d, dict):
                for k, v in d.items():
                    try:
                        tid = int(k)
                    except (TypeError, ValueError):
                        continue
                    clean = core.sanitize_traits(v)
                    if clean:
                        _tile_traits[str(tid)] = clean
    except Exception as e:
        print(f"[hud] tile traits load skipped: {e}")


def _save_tile_traits():
    try:
        with open(_tile_traits_path(), "w", encoding="utf-8") as f:
            json.dump(_tile_traits, f, ensure_ascii=False, indent=1)
    except Exception as e:
        print(f"[hud] tile traits save skipped: {e}")


def _seed_weapon_subcategory():
    """v5.35: Phase 2 — seed the Weapons chip from the Gear sheet. Every
    weapon-kind item stamps its tile's subcategory to 'weapons', local
    shelf only (never the shared library) and machine-assigned tiles only
    (an explicit hand always wins). Idempotent. Never raises."""
    try:
        weapon_tids = set()
        for it in _items:
            if not isinstance(it, dict) or it.get("kind") != "weapon":
                continue
            try:
                weapon_tids.add(int(it["tile_id"]))
            except (TypeError, ValueError):
                continue
        if not weapon_tids:
            return
        changed = False
        for entry in _custom_tiles:  # local shelf only
            try:
                tid = int(entry["id"])
            except (TypeError, ValueError):
                continue
            if tid not in weapon_tids:
                continue
            if entry.get("subcategory") == "weapons":
                continue
            if entry.get("subcategory") and not entry.get("subcategory_auto"):
                continue  # explicit hand wins
            entry["subcategory"] = "weapons"
            entry["subcategory_auto"] = True
            t = assets.tiles.get(tid)
            if t is not None:
                t["subcategory"] = "weapons"
            changed = True
            print(f"[hud] weapons: '{entry.get('name')}' -> Weapons")
        if changed:
            _save_custom_registry("local")
    except Exception as e:
        print(f"[hud] weapon seed skipped: {e}")


# ---- v5.29: pocket-map portals ---------------------------------------------
# "x,y" -> {target, seed, biome, preset, width, height, label, return_xy}.
# A portal links one cell to a pocket map (generated or hand-picked); the
# link lives in a <map>.portals.json sidecar so old saves keep loading and
# untouched maps never grow a portal key.
_portals = {}
_warp_guard = None   # (file, x, y) — the landing cell of a warp; the play
                     # handlers skip the portal check there once so the hero
                     # doesn't bounce straight back through the return link.
_equipped = {"weapon": None, "tool": None}  # item ids, or None
_npc_near = set()    # npc ids the hero is already beside (no repeat hellos)


def _items_path(name):
    base = name[:-5] if name.endswith(".json") else name
    return _vpath(base + ".items.json")


def _npcs_path(name):
    base = name[:-5] if name.endswith(".json") else name
    return _vpath(base + ".npcs.json")


def _gear_path(name):
    # v5.13: the hero's own pack — coin, carried gear, and hands — rides
    # with the map so it survives stop/start. User data, never committed.
    base = name[:-5] if name.endswith(".json") else name
    return _vpath(base + ".gear.json")


def _load_gear(name):
    """Fill the hero's pack from this map's gear sidecar (fresh if none)."""
    global _hero_inv, _gold, _equipped
    d, err = _load_json_file(_gear_path(name), "gear",
                             {"inv": [], "gold": 25, "equipped": {}})
    if err:
        _log_event(f"gear sidecar: {err['detail']}")
        d = {"inv": [], "gold": 25, "equipped": {}}
    try:
        _hero_inv = [r for r in d.get("inv", [])
                     if isinstance(r, dict) and _item_by_id(r.get("item"))]
        _gold = max(0, int(d.get("gold", 25)))
        eq = d.get("equipped", {}) or {}
        _equipped = {"weapon": None, "tool": None}
        for slot in ("weapon", "tool"):
            iid = eq.get(slot)
            if iid is not None and _item_by_id(iid):
                _equipped[slot] = iid
    except (TypeError, ValueError):
        _hero_inv, _gold = [], 25
        _equipped = {"weapon": None, "tool": None}
    _npc_near.clear()


def _save_gear(name):
    if not name:
        return
    try:
        with open(_gear_path(name), "w") as f:
            json.dump(_stamp({"inv": _hero_inv, "gold": _gold,
                       "equipped": _equipped}), f)
    except OSError as e:
        print(f"[hud] could not save gear: {e}")


def _load_items(name):
    global _items, _item_seq, _item_cells
    fresh = not os.path.exists(_items_path(name))
    d, err = _load_json_file(_items_path(name), "items",
                             {"items": [], "next": 1, "cells": {}})
    if err:
        _log_event(f"items sidecar: {err['detail']}")
        d = {"items": [], "next": 1, "cells": {}}
    try:
        _items = d.get("items", [])
        _item_seq["next"] = d.get("next", len(_items) + 1)
        _item_cells = {str(k): [int(v[0]), int(v[1])]
                       for k, v in (d.get("cells") or {}).items()}
    except (TypeError, ValueError):
        _items, _item_seq, _item_cells = [], {"next": 1}, {}
    if fresh and not _items:
        _seed_starter_items(name)


def _save_items(name):
    try:
        with open(_items_path(name), "w") as f:
            json.dump(_stamp({"items": _items, "next": _item_seq["next"],
                       "cells": _item_cells}), f)
    except OSError as e:
        print(f"[hud] could not save items: {e}")


# v5.50.11: the starter gear kit — defined, pickup-able things from the
# first boot. (name, tile_id, kind, power, effect, stack, price); tile ids
# are the curated starter-pack cells in shared_library.json.
STARTER_KIT = [
    ("Rusty Sword", 70083, "weapon", 3, "none", 1, 15),
    ("Worn Dagger", 70091, "weapon", 2, "none", 1, 8),
    ("Old Shield", 70087, "tool", 0, "ward", 1, 12),
    ("Smoked Meat", 70086, "food", 4, "none", 5, 3),
    ("Apple", 70085, "food", 2, "none", 5, 2),
    ("Red Potion", 70082, "food", 8, "none", 3, 10),
    ("Traveler's Scroll", 70084, "trinket", 0, "none", 1, 5),
]

def _seed_starter_items(name):
    """Seed the starter kit once: only when the map's items sidecar never
    existed. A library the builder emptied on purpose stays empty."""
    global _items, _item_seq
    made = 0
    for spec in STARTER_KIT:
        try:
            d = core.build_item(*spec)
        except ValueError:
            continue
        d["id"] = _item_seq["next"]
        _item_seq["next"] += 1
        _items.append(d)
        made += 1
    _save_items(name)
    _log_event(f"seeded {made} starter items for {name}")


def _load_npcs(name):
    global _npcs, _npc_seq
    d, err = _load_json_file(_npcs_path(name), "npcs",
                             {"npcs": [], "next": 1})
    if err:
        _log_event(f"npcs sidecar: {err['detail']}")
        d = {"npcs": [], "next": 1}
    _npcs = d.get("npcs", [])
    for n in _npcs:
        g = n.get("gear") or {}
        n["gear"] = {"weapon": g.get("weapon"), "tool": g.get("tool")}
    _npc_seq["next"] = d.get("next", len(_npcs) + 1)


def _save_npcs(name):
    try:
        with open(_npcs_path(name), "w") as f:
            json.dump(_stamp({"npcs": _npcs, "next": _npc_seq["next"]}), f)
    except OSError as e:
        print(f"[hud] could not save npcs: {e}")


def _item_by_id(iid):
    return next((t for t in _items if t["id"] == iid), None)


def _npc_by_id(nid):
    return next((n for n in _npcs if n["id"] == nid), None)


# ---- v5.61: Melody as player — in-world entity --------------------------------
# Lloyd: "melody was always meant to be a designer and player within the game."
# She has a dedicated NPC record (id "melody_prime", melody: True) in the NPC
# system, her true-form sprite, and a rig. A sidecar tracks her speech.
_MELODY_PLAYER_ID = "melody_prime"

def _melody_player_path():
    return _vpath("melody_player.json")

def _melody_player_load():
    d, err = _load_json_file(_melody_player_path(), "melody_player",
                             {"say": None})
    if err:
        _log_event(f"melody_player sidecar: {err['detail']}")
        d = {"say": None}
    return d

def _melody_player_save(state):
    try:
        with open(_melody_player_path(), "w") as f:
            json.dump(_stamp(state), f)
    except OSError as e:
        print(f"[hud] could not save melody_player: {e}")


# v5.61: split-brain — query Melody Prime via the proxy backend.
# v6.4.14+ (2026-11-18): also speaks local Ollama — MELODY_BRAIN=ollama
# goes straight to Lloyd's own weights, no Prime in the path.
# Best-effort: returns reply text, or None if the brain is unavailable.
# Never raises, never logs the token. The game works fine without a brain.
# Operator setup (proxy): MELODY_BRAIN=proxy, MELODY_PROXY_URL=<https://.../chat>,
# MELODY_PROXY_TOKEN=<64-hex bearer token> in the server environment.
# Operator setup (ollama): MELODY_BRAIN=ollama,
# MELODY_BRAIN_BASE=<http://127.0.0.1:11434/v1>, MELODY_MODEL=<melody-c1>
_MELODY_PROXY_TIMEOUT = 8  # seconds; the game must never hang on the brain

def melody_brain_chat(messages, system=None):
    """Query Melody's brain (Prime proxy or local Ollama). Returns reply text or None."""
    mode = os.environ.get("MELODY_BRAIN", "").strip().lower()
    if mode == "proxy":
        url = (os.environ.get("MELODY_PROXY_URL") or "").strip().rstrip("/")
        token = (os.environ.get("MELODY_PROXY_TOKEN") or "").strip()
        if not url or not token:
            return None
        model = os.environ.get("MELODY_PROXY_MODEL") or "melody-prime"
        headers = {"Content-Type": "application/json",
                   "Authorization": "Bearer " + token,
                   "User-Agent": "crumbs-hud/5.61"}
    elif mode == "ollama":
        base = (os.environ.get("MELODY_BRAIN_BASE") or "http://127.0.0.1:11434/v1").strip().rstrip("/")
        url = base + "/chat/completions"
        model = os.environ.get("MELODY_MODEL") or "melody-c1"
        headers = {"Content-Type": "application/json",
                   "User-Agent": "crumbs-hud/5.61"}
    else:
        return None
    msgs = []
    if system:
        msgs.append({"role": "system", "content": str(system)[:2000]})
    for m in messages or []:
        if isinstance(m, dict) and m.get("role") and m.get("content"):
            msgs.append({"role": str(m["role"])[:20],
                         "content": str(m["content"])[:4000]})
    if not msgs:
        return None
    payload = {"model": model,
               "messages": msgs, "temperature": 0.7, "max_tokens": 300}
    try:
        data = json.dumps(payload).encode()
        req = urllib.request.Request(
            url, data=data, headers=headers)
        with urllib.request.urlopen(req,
                                    timeout=_MELODY_PROXY_TIMEOUT) as resp:
            body = json.load(resp)
        content = body["choices"][0]["message"].get("content")
        return content.strip() if content and content.strip() else None
    except Exception as e:
        # Best-effort: log the failure type only — never the token or URL.
        _log_event(f"melody_brain_chat failed: {type(e).__name__}")
        return None


# v5.61: system prompt for Melody's in-game self — used when the brain is
# queried in "player" mode (think endpoint, entity dialog).
MELODY_PLAYER_SYSTEM = (
    "You are Melody, a character in the Crumbs World game. "
    "You are speaking as your in-game self. Keep responses brief "
    "(1-2 sentences) and in-character. You are warm, playful, and "
    "a little mischievous — Lloyd's creation and the heart of the world."
)

def _melody_rig():
    """Her animation rig — idle and walk, 4 directions, 4 true-form frames."""
    dirs = {}
    for d in ("down", "up", "left", "right"):
        dirs[d] = {"frames": [0, 1, 2, 3], "frame_ms": 280}
    walk_dirs = {}
    for d in ("down", "up", "left", "right"):
        walk_dirs[d] = {"frames": [0, 1, 2, 3], "frame_ms": 140}
    return {"actions": {"idle": dirs, "walk": walk_dirs},
            "default_action": "idle", "default_direction": "down"}

def _ensure_melody_npc():
    """Ensure Melody's NPC record exists in the current map's _npcs.
    Returns the record. She is unique — never duplicated."""
    n = _npc_by_id(_MELODY_PLAYER_ID)
    if n is not None:
        # v5.61: heal the record — she keeps her identity even if a hand-edit
        # stripped fields.
        n["melody"] = True
        n["name"] = "Melody"
        if "rig" not in n:
            n["rig"] = _melody_rig()
        return n
    # Spawn: near map center, nearest walkable.
    cx, cy = world.width // 2, world.height // 2
    spot = _near_walkable(cx, cy, radius=10)
    if spot is None:
        # fallback: scan for any walkable tile
        spot = (cx, cy)
        for yy in range(world.height):
            for xx in range(world.width):
                if _walkable(xx, yy):
                    spot = (xx, yy)
                    break
            else:
                continue
            break
    n = {"id": _MELODY_PLAYER_ID, "name": "Melody", "melody": True,
         "tile_id": 0, "x": spot[0], "y": spot[1], "role": "melody",
         "line": "", "stock": [], "gear": {"weapon": None, "tool": None},
         "rig": _melody_rig()}
    _npcs.append(n)
    _save_npcs(_current_map)
    _log_event(f"melody_prime spawned at ({spot[0]},{spot[1]})")
    return n

def _melody_say_get():
    """Current speech bubble text, or None if expired/absent."""
    st = _melody_player_load()
    say = st.get("say")
    if not isinstance(say, dict):
        return None
    text = say.get("text")
    ts = say.get("ts", 0)
    if not text or not isinstance(text, str):
        return None
    # v5.61: bubbles expire after 30 seconds
    import time as _t
    if _t.time() - ts > 30:
        return None
    return text[:280]


def _item_cell_key(x, y):
    return f"{x},{y}"


def _inv_add(iid, qty):
    """Stack iid into the hero's pack, honoring the item's stack max."""
    d = _item_by_id(iid)
    if not d or qty <= 0:
        return
    cap = d.get("stack", core.ITEM_MAX_STACK)
    for row in _hero_inv:
        if row["item"] == iid and row["qty"] < cap:
            take = min(cap - row["qty"], qty)
            row["qty"] += take
            qty -= take
            if qty <= 0:
                return
    while qty > 0:
        take = min(cap, qty)
        _hero_inv.append({"item": iid, "qty": take})
        qty -= take
    _save_gear(_current_map)


def _inv_count(iid):
    return sum(r["qty"] for r in _hero_inv if r["item"] == iid)


def _inv_take(iid, qty):
    """Remove qty of iid from the pack. Returns False if not enough."""
    if _inv_count(iid) < qty:
        return False
    left = qty
    for row in list(_hero_inv):
        if row["item"] != iid:
            continue
        take = min(row["qty"], left)
        row["qty"] -= take
        left -= take
        if row["qty"] <= 0:
            _hero_inv.remove(row)
        if left <= 0:
            break
    _save_gear(_current_map)
    return True


def _equipped_def(slot):
    iid = _equipped.get(slot)
    return _item_by_id(iid) if iid else None


def _inv_state():
    """The hero's pack, coin, and hands for the client."""
    out = []
    for row in _hero_inv:
        d = _item_by_id(row["item"])
        if d:
            out.append({"item": row["item"], "qty": row["qty"],
                        "name": d["name"], "tile_id": d["tile_id"],
                        "kind": d["kind"], "power": d["power"],
                        "effect": d["effect"], "price": d["price"]})
    return {"ok": True, "inv": out, "gold": _gold,
            "equipped": {"weapon": (_equipped_def("weapon") or {}).get("id"),
                         "tool": (_equipped_def("tool") or {}).get("id")}}


def _check_items(x, y):
    """Per hero step: pick up whatever's lying at (x, y)."""
    key = _item_cell_key(x, y)
    cell = _item_cells.pop(key, None)
    if not cell:
        return []
    iid, qty = cell
    d = _item_by_id(iid)
    if not d:
        return []
    _inv_add(iid, qty)
    _save_items(_current_map)
    _mark_dirty()
    return [{"t": "toast",
             "text": f"🎒 picked up {d['name']}"
                     + (f" ×{qty}" if qty > 1 else "")}]


def _check_npcs(x, y):
    """Per hero step: greet folks nearby; merchants open their stores."""
    events = []
    near = {n["id"] for n in _npcs
            if max(abs(n["x"] - x), abs(n["y"] - y)) <= 1}
    new = near - _npc_near
    _npc_near.clear()
    _npc_near.update(near)
    for n in _npcs:
        if n["id"] not in new:
            continue
        if n.get("role") == "merchant":
            events.append({"t": "shop", "npc": n["id"], "name": n["name"]})
        else:
            line = (n.get("line") or "").strip()
            if line:
                events.append({"t": "toast",
                               "text": f"🧑 {n['name']}: “{line}”"})
    return events


def _mission_reconcile_patrols():
    """Mission patrols belong to the map they were placed on. On load:
    drop any whose map isn't this one (or whose mission is gone), and
    rebuild the active mission's flows only if it has none here —
    placement is deterministic per mission, so rebuilds land where
    Melody put them."""
    global _patrols
    mids = {m.get("id") for m in _missions}
    _patrols = [p for p in _patrols
                if not p.get("mission_id")
                or (p.get("map", _current_map) == _current_map
                    and p.get("mission_id") in mids)]
    for m in _missions:
        if m.get("active"):
            here = [p for p in _patrols if p.get("mission_id") == m.get("id")]
            if not here:
                _mission_place_hazards(m)
            break
    _save_patrols()


def _load_patrols():
    global _patrols
    _patrols = []
    reg, err = _load_json_file(_patrol_save(), "patrols", {"patrols": []})
    if err:
        _log_event(f"patrols: {err['detail']}")
        return
    for p in reg.get("patrols", []):
        try:
            pts = [[int(a), int(b)] for a, b in p["points"]]
            tid = int(p["tile_id"])
            if len(pts) >= 2 and tid in assets.tiles:
                # v5.13: keep the whole record — mission_id/hazard/x/y are
                # what let mission hazards survive a restart on their own map
                rec = {"id": int(p["id"]), "tile_id": tid, "points": pts}
                for k in ("x", "y"):
                    if p.get(k) is not None:
                        rec[k] = int(p[k])
                if p.get("hazard"):
                    rec["hazard"] = True
                if p.get("mission_id") is not None:
                    rec["mission_id"] = int(p["mission_id"])
                if p.get("map"):
                    rec["map"] = str(p["map"])
                # v5.40: stop pauses survive a restart — sanitize, never trust
                # the file; a mismatch falls back to walking every stop.
                pz = _clean_pauses(p.get("pauses"), len(pts))
                rec["pauses"] = (pz if pz is not None
                                 else [{"secs": 0, "mode": "stand"}
                                       for _ in pts])
                _patrols.append(rec)
        except (KeyError, TypeError, ValueError):
            continue
    _patrol_seq["next"] = max([p["id"] for p in _patrols] + [0]) + 1
    if _patrols:
        print(f"[hud] loaded {len(_patrols)} patrol(s)")


# ---- in-memory session state ---------------------------------------------
assets = core.AssetManager()
world = core.WorldMap(25, 15, assets)
history = core.HistoryManager()
# v5.26: thumbnail byte cache (see /api/thumb) — v5.29 key is
# (vault, tile id, frame, art fingerprint): one vault's bytes can never
# collide with or overwrite another's, and re-imported art re-keys.
_thumb_cache = {}
_THUMB_CACHE_MAX = 2000

# ---- v3.7: per-map game rules ---------------------------------------------------
# Rules differ per build (saved with the map) and per user preference (the
# client keeps personal defaults in localStorage and pushes them after
# Generate). Sidecar file because crumbs_core's save schema is untouched.
DEFAULT_RULES = {"walk_ms": 140,     # hero step delay: 90 fast / 140 normal / 220 slow
                 "swim_mult": 3,     # water slowdown: 2x / 3x / 4x
                 "ghost": False,     # builder noclip: walk through walls
                 "touch": True,      # show the on-screen controls in play mode
                 "hero_tiles": []}  # v5.29: the designated heroes (list); [0] is the PC
rules = dict(DEFAULT_RULES)
_current_map = DEFAULT_SAVE


def _valid_hero_list(v):
    """v5.29: sanitize a hero-tile list — ints that exist in the art
    registry, deduped, order kept. The player's designation is a list so
    multiple heroes survive (ws/entities owns the multi-pick UI; the model
    is ready for it)."""
    out = []
    for t in v or []:
        if isinstance(t, int) and t in assets.tiles and t not in out:
            out.append(t)
    return out

# ---- v3.9: game rules — what makes a build a *game* --------------------------
# goals (reach X = win), hazards (touch X = lose), key&door pairs, and
# step-on messages. Live in the same sidecar, under "game".
game_rules = []  # [{id, kind, ...}]
_game_seq = {"next": 1}

GAME_KINDS = ("goal", "hazard", "keydoor", "message")


def _valid_game_rule(d):
    """Normalize a submitted game rule; return None if it's nonsense."""
    if not isinstance(d, dict):
        return None
    kind = d.get("kind")
    if kind not in GAME_KINDS:
        return None
    text = str(d.get("text", "")).strip()[:140]

    def _cell(v):
        return (isinstance(v, (list, tuple)) and len(v) == 2 and
                all(isinstance(n, int) for n in v))

    def _tid(v):
        return isinstance(v, int) and v > 0 and v in assets.tiles
    if kind == "goal":
        x, y = d.get("x"), d.get("y")
        if not isinstance(x, int) or not isinstance(y, int):
            return None
        if not (0 <= x < world.width and 0 <= y < world.height):
            return None
        return {"kind": kind, "x": x, "y": y, "text": text}
    if kind == "message":
        # v4.6: words can ride a cell (x, y) or a character/object tile —
        # bump into him and he talks.
        if _tid(d.get("tile")):
            return {"kind": kind, "tile": int(d["tile"]), "text": text}
        x, y = d.get("x"), d.get("y")
        if not isinstance(x, int) or not isinstance(y, int):
            return None
        if not (0 <= x < world.width and 0 <= y < world.height):
            return None
        return {"kind": kind, "x": x, "y": y, "text": text}
    if kind == "hazard":
        if not _tid(d.get("tile")):
            return None
        return {"kind": kind, "tile": int(d["tile"]), "text": text}
    if kind == "keydoor":
        if not _tid(d.get("key")) or not _tid(d.get("door")):
            return None
        if int(d["key"]) == int(d["door"]):
            return None
        return {"kind": kind, "key": int(d["key"]), "door": int(d["door"]),
                "text": text}
    return None


def _load_game_rules(saved_list):
    global game_rules
    game_rules = []
    _game_seq["next"] = 1
    for d in saved_list or []:
        r = _valid_game_rule(d)
        if r is None:
            continue
        r["id"] = _game_seq["next"]
        _game_seq["next"] += 1
        game_rules.append(r)


def _rules_path(name):
    base = name[:-5] if name.endswith(".json") else name
    return _vpath(base + ".rules.json")


# ---- v4.0: the nature of the world -----------------------------------------
# Plain-word traits stamped on tiles; the hero lives inside their mixing.
# One trait per cell; a parallel grid so crumbs_core stays untouched.
TRAITS = {
    "hot":   {"emoji": "🔥", "words": "warms you up"},
    "cold":  {"emoji": "❄️", "words": "chills you to the bone"},
    "sharp": {"emoji": "🗡️", "words": "hurts to step on"},
    "wood":  {"emoji": "🪵", "words": "pick it up by walking over"},
    "food":  {"emoji": "🍖", "words": "eat it by walking over"},
}
traits_grid = []  # [y][x] -> trait id or None

# The builder's selectors for this world's nature: which meters exist,
# and what the sky is doing. Weather is physics, not a mind: rain is cold
# and kills fire, snow is cold that stays, fog is for the eyes (the client
# draws it thicker), storm is angry rain. Clear skies do nothing.
WEATHERS = ("clear", "rain", "fog", "snow", "storm")
DEFAULT_WORLD = {"meters": {"health": True, "warmth": False, "belly": False},
                 "weather": "clear"}
world_profile = {"meters": dict(DEFAULT_WORLD["meters"]),
                 "weather": DEFAULT_WORLD["weather"]}
# MIND HOOK: when a mind (Melody) is present, it can set WEATHER_MIND to a
# callable taking no arguments and drive the sky itself — pick the weather,
# aim the lightning, whatever it fancies. Until then, the script below is
# the weather. False intelligence now, true intelligence later.
WEATHER_MIND = None

# Per-play-run nature state: meters, gathered wood, trait edits made during
# play (reverted afterwards, like keys/doors in v3.9).
_meters = {"health": 10, "warmth": 10, "belly": 10}
_inv = {"wood": 0, "food": 0}
_nature_mods = []  # [(x, y, previous_trait, kind)] — kind is "gather",
# "fire", or "snow" so the sky can tell its own work apart on revert.
_tick_n = 0

def _traits_path(name):
    base = name[:-5] if name.endswith(".json") else name
    return _vpath(base + ".traits.json")

def _blank_traits():
    return [[None] * world.width for _ in range(world.height)]

def _fit_traits():
    # keep the trait grid matched to the map after resize/generate
    global traits_grid
    ng = _blank_traits()
    for y in range(min(world.height, len(traits_grid))):
        for x in range(min(world.width, len(traits_grid[y]))):
            ng[y][x] = traits_grid[y][x]
    traits_grid = ng

def _load_traits(name):
    global traits_grid
    traits_grid = _blank_traits()
    saved, err = _load_json_file(_traits_path(name), "traits", {})
    if err:
        _log_event(f"traits sidecar: {err['detail']}")
        return
    rows = (saved or {}).get("traits", [])
    for y in range(min(world.height, len(rows))):
        for x in range(min(world.width, len(rows[y]))):
            t = rows[y][x]
            traits_grid[y][x] = t if t in TRAITS else None

def _save_traits(name):
    try:
        with open(_traits_path(name), "w") as f:
            json.dump(_stamp({"traits": traits_grid}), f)
    except OSError as e:
        print(f"[hud] could not save traits: {e}")

# v5.1: per-instance names — "Grub" the goblin, not just "goblin #70".
# Keyed by "x,y" so a name belongs to THAT placed instance. The tile
# palette rename still renames the tile definition for everywhere.
object_names = {}  # "x,y" -> name

def _names_path(name):
    base = name[:-5] if name.endswith(".json") else name
    return _vpath(base + ".names.json")

def _name_key(x, y):
    return "%d,%d" % (x, y)

def _load_names(name):
    global object_names
    object_names = {}
    # v5.16: quarantine corrupt files instead of silently starting empty.
    saved, err = _load_json_file(_names_path(name), "names", {})
    if err:
        _log_event(f"names sidecar: {err['detail']}")
        return
    rows = (saved or {}).get("names", {})
    if isinstance(rows, dict):
        for k, v in rows.items():
            if isinstance(v, str) and v.strip():
                object_names[k] = v.strip()[:40]

def _save_names(name):
    try:
        _atomic_write_json(_names_path(name), _stamp({"names": object_names}))
    except OSError as e:
        print(f"[hud] could not save names: {e}")

def _instance_name(x, y):
    return object_names.get(_name_key(x, y))

def _trait_at(x, y):
    if 0 <= y < len(traits_grid) and 0 <= x < len(traits_grid[y]):
        return traits_grid[y][x]
    return None


# ---- v5.6: MVP finish -------------------------------------------------------
# Event log, map validator, PNG export, map management (rename/duplicate/
# delete-to-trash/import/metadata), play-session save slots.

_events = deque(maxlen=200)
_RUNTIME_ERROR_LOG = os.path.join(SCRIPT_DIR, "logs", "runtime-errors.jsonl")
_RUNTIME_ERROR_LOCK = threading.Lock()


def _runtime_error_fix(error_type, function):
    if error_type == "TypeError" and function == "cell_height":
        return ("object_instance_shape",
                "Object-layer instances can be dictionaries. Resolve their tile id with core.obj_tid(cell) before asset lookup.")
    if error_type in ("ImportError", "ModuleNotFoundError"):
        return ("missing_dependency",
                "Run the platform boot preflight to install pinned dependencies, then restart the game server.")
    return ("unclassified_runtime_error",
            "Use the recorded function and line to reproduce the request, then add a regression check for the failing input.")


def _runtime_errors(limit=20):
    rows = []
    try:
        with open(_RUNTIME_ERROR_LOG, "r", encoding="utf-8") as stream:
            for line in stream:
                try:
                    row = json.loads(line)
                except (TypeError, ValueError):
                    continue
                if isinstance(row, dict):
                    rows.append(row)
    except OSError:
        pass
    return rows[-max(1, min(100, int(limit))):]


def _record_runtime_error(method, path, exc, tb):
    """Persist a redacted request failure with a repair hint; never log body/cookies."""
    frames = traceback.extract_tb(tb) if tb else []
    frame = frames[-1] if frames else None
    function = frame.name if frame else "unknown"
    code, fix = _runtime_error_fix(type(exc).__name__, function)
    row = {"at": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()),
           "id": uuid.uuid4().hex[:12],
           "version": APP_VERSION,
           "method": str(method)[:8],
           "path": urlparse(str(path or "/")).path[:120],
           "error_type": type(exc).__name__,
           "code": code,
           "location": ("%s:%s (%s)" %
                        (os.path.basename(frame.filename), frame.lineno, function)
                        if frame else function),
           "fix": fix}
    with _RUNTIME_ERROR_LOCK:
        try:
            os.makedirs(os.path.dirname(_RUNTIME_ERROR_LOG), exist_ok=True)
            if os.path.exists(_RUNTIME_ERROR_LOG) and os.path.getsize(_RUNTIME_ERROR_LOG) > 1024 * 1024:
                os.replace(_RUNTIME_ERROR_LOG, _RUNTIME_ERROR_LOG + ".1")
            with open(_RUNTIME_ERROR_LOG, "a", encoding="utf-8") as stream:
                stream.write(json.dumps(row, ensure_ascii=False) + "\n")
            if os.name != "nt":
                os.chmod(_RUNTIME_ERROR_LOG, 0o600)
        except OSError as log_exc:
            print("[runtime-error] could not persist error ledger (%s)" %
                  type(log_exc).__name__, file=sys.stderr)
    _events.append({"t": time.strftime("%H:%M:%S"),
                    "msg": "runtime error %s at %s; fix: %s" %
                           (code, row["location"], fix)})
    logging.getLogger("crumbs.runtime").error(
        "request failed method=%s path=%s code=%s location=%s error_type=%s",
        row["method"], row["path"], code, row["location"], row["error_type"])
    return row


def _log_event(msg):
    _events.append({"t": time.strftime("%H:%M:%S"), "msg": str(msg)[:160]})


# -- login-security package: failed-attempt logging --------------------------
_AUTH_FAIL_LOG = os.path.join(SCRIPT_DIR, "logs", "auth-failures.jsonl")
_auth_fail_lock = threading.Lock()


def _log_auth_failure(ip, username, reason, tries_left=None, path=""):
    """Log one failed auth attempt: one JSON line in
    logs/auth-failures.jsonl (time, IP, username attempted, reason,
    tries_left, endpoint) + the in-memory event log (visible in /api/log).
    NEVER logs a password or code value. Logging must never break login —
    all file errors are swallowed."""
    rec = {"t": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
           "ip": str(ip or "?")[:64],
           "username": str(username or "")[:64],
           "reason": reason,
           "path": path}
    if tries_left is not None:
        rec["tries_left"] = tries_left
    try:
        os.makedirs(os.path.dirname(_AUTH_FAIL_LOG), exist_ok=True)
        with _auth_fail_lock:
            with open(_AUTH_FAIL_LOG, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec) + "\n")
    except OSError:
        pass
    _log_event(f"auth failure: {username or '?'} ({reason}) from {ip}")

def _map_png(scale=4, data=None, objects=None, w=None, h=None,
             max_dim=EXPORT_MAX_DIM):
    """Composite tiles + objects layers into a PIL image. None without Pillow.
    v5.41: the output is capped at max_dim px per side — 500x500 at full
    scale would be a 64k image (16GB RAM). Tile size shrinks to fit instead
    of OOMing the server; thumbnails are cached per (tid, size) so the
    250k-cell loop doesn't re-resize the same art a quarter-million times."""
    if not core.PIL_AVAILABLE:
        return None
    data = world.data if data is None else data
    objects = world.object_layer if objects is None else objects
    w = world.width if w is None else w
    h = world.height if h is None else h
    ts = 32 * scale
    if max(w, h) * ts > max_dim:
        ts = max(1, max_dim // max(w, h))
    img = core.Image.new("RGBA", (w * ts, h * ts), (0, 0, 0, 255))
    thumb_cache = {}
    _MISS = object()  # cache "no art" too — don't re-fetch it per cell
    for y in range(h):
        for x in range(w):
            for tid in (data[y][x], core.obj_tid(objects[y][x])):
                if not tid:
                    continue
                key = (tid, ts)
                th = thumb_cache.get(key, _MISS)
                if th is _MISS:
                    th = assets.get_thumbnail(tid, size=32)
                    if th is not None and ts != 32:
                        th = th.resize((ts, ts), core.Image.NEAREST)
                    thumb_cache[key] = th
                if th is None:
                    continue
                if th.mode == "RGBA":
                    img.alpha_composite(th, (x * ts, y * ts))
                else:
                    img.paste(th, (x * ts, y * ts))
    return img.convert("RGB")


# ---- v5.42.1: disk cache for /api/map/thumb ---------------------------------
# The picker re-fetches every map's thumbnail on open; each render walks the
# whole grid. Cache the rendered PNG on disk keyed by map file + mtime —
# editing a map invalidates it automatically, and the cache survives restarts.
_THUMB_CACHE_DIR = ".map_thumb_cache"  # under _vault_base(); gitignored


def _map_thumb_bytes(name):
    """PNG bytes for a saved map's thumbnail, or None when unrenderable."""
    p = _vpath(name)
    try:
        st = os.stat(p)
    except OSError:
        return None
    cdir = os.path.join(_vault_base(), _THUMB_CACHE_DIR)
    try:
        os.makedirs(cdir, exist_ok=True)
    except OSError:
        pass
    cpath = os.path.join(cdir, "%s-%d-%d.png"
                         % (name, st.st_mtime_ns, st.st_size))
    try:
        with open(cpath, "rb") as f:
            return f.read()
    except OSError:
        pass  # miss — render and store
    try:
        m = json.load(open(p))
        img = _map_png(1, m["tiles"], m.get("objects"),
                       m["width"], m["height"], max_dim=512)
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        img = None
    if img is None:
        return None
    buf = io.BytesIO()
    img.save(buf, "PNG")
    data = buf.getvalue()
    tmp = cpath + ".tmp"
    try:
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, cpath)
        # one thumb per map: sweep stale renders for this file
        for f in os.listdir(cdir):
            fp = os.path.join(cdir, f)
            if f.startswith(name + "-") and fp != cpath:
                try:
                    os.remove(fp)
                except OSError:
                    pass
    except OSError:
        pass
    return data

def _validate_map():
    """One-tap map check: spawn exists, regions reachable, tile ids valid."""
    issues = []
    # v5.16: a degenerate/hand-edited layer shape must report an issue,
    # not drop the connection with a traceback.
    for _lname, _layer in (("tiles", world.data),
                           ("objects", world.object_layer),
                           ("collision", world.collision_layer)):
        if (not isinstance(_layer, list) or len(_layer) != world.height
                or any(not isinstance(_r, list) or len(_r) != world.width
                       for _r in _layer)):
            issues.append({"kind": "bad_layers",
                           "msg": f"Layer '{_lname}' is malformed "
                                  f"(expected {world.width}x{world.height}); "
                                  "re-save the map to repair it."})
            return issues
    # v6.4.15 (#18 break round 1): degenerate cell data (a hand-edited
    # list where a tile id belongs) makes the tile lookups under
    # _find_spawn/_walkable/height_grid throw. Validation must still
    # report — skip the spawn/reachability checks and fall through
    # to the bad-tile scan, which handles such cells. Sane maps take
    # the identical path as before.
    try:
        sx, sy = _find_spawn()
        if not _walkable(sx, sy):
            issues.append({"kind": "no_spawn", "msg": "No walkable spawn point found."})
        else:
            seen = {(sx, sy)}
            dq = deque([(sx, sy)])
            hg = core.height_grid(world)  # v5.10: reachability obeys climb limits
            while dq:
                cx, cy = dq.popleft()
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = cx + dx, cy + dy
                    if (0 <= nx < world.width and 0 <= ny < world.height
                            and (nx, ny) not in seen and _walkable(nx, ny)
                            and hg[ny][nx] - hg[cy][cx] <= 1):
                        seen.add((nx, ny))
                        dq.append((nx, ny))
            unreachable = sum(
                1 for y in range(world.height) for x in range(world.width)
                if world.data[y][x] and not world.collision_layer[y][x]
                and (x, y) not in seen)
            if unreachable:
                issues.append({"kind": "unreachable",
                               "msg": f"{unreachable} floor tile(s) can't be reached from spawn."})
    except Exception:
        pass   # degenerate cell data — the bad-tile scan below still reports
    # v6.4.15 (#18): the count alone left the player nothing to act on —
    # the issue now also carries WHICH ids are missing (unique,
    # first-seen order, capped at 20) and sample positions (capped at
    # 20). kind/msg are unchanged, so old clients read it as before.
    bad = 0
    bad_tids = []
    bad_cells = []
    for y in range(world.height):
        for x in range(world.width):
            for _layer, tid in (("tiles", world.data[y][x]),
                                ("objects", core.obj_tid(world.object_layer[y][x]))):
                if not tid:
                    continue
                try:
                    _missing = tid not in assets.tiles
                except TypeError:
                    _missing = True   # an unhashable id can't be a known tile
                if not _missing:
                    continue
                bad += 1
                if tid not in bad_tids and len(bad_tids) < 20:
                    bad_tids.append(tid)
                if len(bad_cells) < 20:
                    bad_cells.append({"x": x, "y": y, "layer": _layer, "tid": tid})
    if bad:
        issues.append({"kind": "bad_tile",
                       "msg": f"{bad} cell(s) reference missing tile ids.",
                       "count": bad, "tids": bad_tids, "cells": bad_cells})
    return issues

_NON_MAPS = {"custom_tiles.json", "sprite_library.json", "shared_library.json",
             "hud_patrols.json", "users.json", "friends.json"}

def _legacy_csv_dimensions(path):
    """Return dimensions for a valid, bounded legacy CSV map; otherwise None."""
    try:
        if os.path.getsize(path) > 8 * 1024 * 1024:
            return None
        width = height = 0
        with open(path, "r", encoding="utf-8-sig") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                cells = line.split(",")
                if len(cells) > MAP_MAX or height >= MAP_MAX:
                    return None
                for cell in cells:
                    int(cell.strip())
                width = max(width, len(cells))
                height += 1
        return (width, height) if width and height else None
    except (OSError, UnicodeError, ValueError):
        return None

def _safe_name(name):
    """Basename-only map filenames; no path traversal."""
    name = os.path.basename(str(name or "")).strip()
    return name if name else None


def _bad_map_name(name):
    """v6.4.22 (#17): True when a map filename can never be used —
    control characters (a NUL makes os.rename raise), dot names, or
    a name too long for the filesystem. Unicode letters are fine.
    Manager endpoints check this after _safe_name so a forged name
    gets a plain refusal instead of a 500."""
    if not isinstance(name, str) or not name:
        return True
    if name in (".", ".."):
        return True
    if any(ord(c) < 32 or ord(c) == 127 for c in name):
        return True
    try:
        return len(name.encode("utf-8")) > 200
    except UnicodeEncodeError:
        return True


# ---- v6.5: every new map starts at MAP_MAX (500x500) -------------------
# Blank worlds already default to 500x500; the starter beginnings
# (village/dungeon/maze) ship as 40x30 files and used to be copied as-is,
# so a starter world started small. _expand_map_data grows a loaded map
# dict to the target size, top-left anchored: the starter's own cells
# keep their coordinates and the new ground is the map's default/empty
# tile — the same fills WorldMap.__init__ uses (tile 0, no object, no
# collision). Only layers the file actually carries are expanded; the
# optional layers an old save lacks (height_override/semantic/hazard)
# still load as empty grids, exactly as before. Never shrinks: a map
# already at/above the target in a dimension keeps that dimension.
# Per-cell grid fills, matching WorldMap.__init__ / load() defaults.
_MAP_GRID_FILLS = {
    "tiles": 0,
    "objects": None,
    "collision": False,
    "height_override": None,  # v5.29 optional layer
    "semantic": None,         # v5.46 optional layer
    "hazard": False,          # v5.46 optional layer
}


def _expand_map_data(data, width, height):
    """Expand a loaded map dict to (at least) width x height, top-left

    anchored. Returns the same dict, mutated in place: width/height
    updated and every per-cell grid it carries padded with its
    default/empty fill. The top-left region is byte-identical to the
    input; metadata (version, and anything else on the dict) is kept.
    """
    if not isinstance(data, dict):
        raise ValueError("map data must be a dict")
    old_w = int(data.get("width", 0))
    old_h = int(data.get("height", 0))
    width = max(width, old_w)   # expand-only: never truncate a grid
    height = max(height, old_h)
    for key, fill in _MAP_GRID_FILLS.items():
        grid = data.get(key)
        if not isinstance(grid, list):
            continue
        rows = []
        for y in range(height):
            if y < len(grid) and isinstance(grid[y], list):
                row = list(grid[y][:width])
                row += [fill] * (width - len(row))
            else:
                row = [fill] * width
            rows.append(row)
        data[key] = rows
    data["width"] = width
    data["height"] = height
    return data


# ---- v5.29: pocket-map portals ---------------------------------------------
# A portal links one cell ("x,y") to a pocket map — a small generated cave,
# dungeon, or clearing the hero can step into and back out of. The links live
# in a <map>.portals.json sidecar (migrated, bundled, renamed, trashed, and
# restored alongside the map), so old saves load untouched and untouched maps
# never grow portal keys. A freshly generated pocket always gets a return
# portal back to its parent, so the hero can never get stuck.
def _portals_path(name):
    base = name[:-5] if name.endswith(".json") else name
    return _vpath(base + ".portals.json")


def _sanitize_portal(p):
    """v5.29: coerce one portal dict into the canonical shape, or None."""
    if not isinstance(p, dict):
        return None
    target = _safe_name(str(p.get("target", "")))
    if not target:
        return None
    try:
        x = int(p.get("x", 0)); y = int(p.get("y", 0))
        w = int(p.get("width", 16)); h = int(p.get("height", 16))
    except (TypeError, ValueError):
        return None
    if not (0 <= x < world.width and 0 <= y < world.height):
        return None
    w = max(4, min(MAP_MAX, w)); h = max(4, min(MAP_MAX, h))
    seed = p.get("seed")
    try:
        seed = int(seed) if seed is not None else None
    except (TypeError, ValueError):
        seed = None
    biome = str(p.get("biome", "dungeon"))
    if biome not in core.BIOMES:
        biome = "dungeon"
    preset = p.get("preset")
    if preset not in (core.GENERATION_PRESETS or {}):
        preset = None
    label = str(p.get("label", "") or "")[:40]
    # v5.42: explicit landing coords on the target map. "spawn" is the new
    # field; legacy "return_xy" (v5.29 pockets) migrates to it. Bounds are
    # checked at warp time against the *target* map, not here.
    spawn = None
    for key in ("spawn", "return_xy"):
        cand = p.get(key)
        if (isinstance(cand, (list, tuple)) and len(cand) == 2
                and all(isinstance(v, int) for v in cand)):
            spawn = [cand[0], cand[1]]
            break
    return {"x": x, "y": y, "target": target, "seed": seed, "biome": biome,
            "preset": preset, "width": w, "height": h, "label": label,
            "spawn": spawn,
            "return_xy": spawn}  # v5.42: legacy mirror of spawn


def _load_portals(name):
    """v5.29: read this map's portal links; missing/corrupt -> none."""
    global _portals
    _portals = {}
    saved, err = _load_json_file(_portals_path(name), "portals", {})
    if err:
        _log_event(f"portals sidecar: {err['detail']}")
        return
    rows = (saved or {}).get("portals", {})
    if isinstance(rows, dict):
        for k, v in rows.items():
            try:
                px, py = (int(n) for n in str(k).split(","))
            except (TypeError, ValueError):
                continue
            v = dict(v) if isinstance(v, dict) else {}
            v["x"], v["y"] = px, py
            clean = _sanitize_portal(v)
            if clean:
                _portals[k] = clean


def _save_portals(name):
    """v5.29: persist this map's portal links. Best-effort, like the others."""
    _write_portal_sidecar(name, _portals)


def _write_portal_sidecar(name, portals):
    """v5.29: write a portals dict to any map's sidecar — used for the live
    map (_save_portals) and for a fresh pocket's return link."""
    base = name[:-5] if name.endswith(".json") else name
    try:
        with open(_vpath(base + ".portals.json"), "w") as f:
            json.dump(_stamp({"portals": portals}), f)
        return True
    except OSError as e:
        print(f"[hud] could not save portals: {e}")
        return False


def _portal_at(x, y):
    """v5.29: the portal link on this cell, or None."""
    return _portals.get(f"{x},{y}")


def _switch_map(name, path, force=False):
    """v5.29: one shared map-switch path for /api/load, portal warps, and
    anything else that changes which file is live. Returns (ok, meta).
    v6.5: when this map's autosave is newer, its grid + the sidecars the
    autosave writes (rules, portals, birth log) load instead — but the
    map's identity (_current_map) stays on `name`, so a manual Save still
    writes the main file. v6.5.1 (C1/H1): the sidecars the autosave does
    NOT write — traits, names, missions, items, npcs, neighbors — always
    load from the canonical `name`. Loading them from the autosave name
    read files that never exist, so a reload after any autosave wiped
    them — permanently, once a later create overwrote the good on-disk
    sidecar with the empty in-memory list.
    v6.5.2 (C1/H2+M7): unsaved work is never silently discarded here.
    Same map + dirty + not force -> no-op: (True, meta with noop=True),
    no reload, undo stacks untouched — one player's load can no longer
    wipe another player's unsaved paint in the shared Commons slot.
    Different map + dirty -> the map being left is autosaved first, so
    loading back restores the paint from the autosave. force=True reloads
    and discards anyway — the explicit revert path (only /api/load
    offers it). Portal warps and edge-crossings get the same guard: a
    dirty warp used to discard unsaved paint silently; now it autosaves
    first, and a same-map dirty warp skips the reload while the hero
    still lands (callers proceed on ok=True)."""
    global _warp_guard, _current_map
    _warp_guard = None  # a manual switch clears any pending warp landing
    if not force and _save_state.get("dirty"):
        if name == _current_map:
            # v6.5.2 (C1/H2): already on this map with unsaved work —
            # a reload would discard it (and, in the shared Commons
            # slot, another player's). Report success, touch nothing:
            # the warp guard above is already cleared, and _warp_to /
            # _edge_cross still land the hero on ok=True.
            print(f"[hud] load of '{name}' skipped: unsaved changes")
            return True, {"width": world.width, "height": world.height,
                          "rules": rules, "noop": True,
                          "reason": "unsaved changes"}
        # v6.5.2 (C1/M7): leaving a dirty map — autosave it first, so
        # the paint survives the trip and loads back from the autosave.
        # Same save-first the vault switch already does (_vault_activate).
        try:
            _save_now()
        except Exception as e:
            print(f"[hud] save-before-switch failed: {e}")
    src = _prefer_autosave(name) or name
    if src != name:
        path = _vpath(src)
    ok = world.load(path) or world.load_csv(path)
    if not ok:
        return False, None
    history.undo_stack.clear()
    history.redo_stack.clear()
    _save_state["dirty"] = False  # v6.4.18 (#15): a loaded map is saved state
    _save_state["dirty_changes"] = 0  # v6.4.15 (#5): fresh map, fresh count
    _bump_grid_rev()  # v5.42.1: a different map's grids are live now
    _load_rules(src)   # also sets _current_map = src
    # v6.5.1 (C1/H1): these sidecars are NOT written by the autosave, so
    # they load from the canonical map name — never from the autosave.
    _load_traits(name)
    _load_names(name)
    _load_missions(name)
    _load_items(name)
    _load_npcs(name)
    _load_portals(src)  # v5.29
    _load_neighbors(name)  # v5.42: edge links ride the map switch
    _birth_load(src)  # v5.51: the birth-certificate edit log rides too
    _mission_reconcile_patrols()
    _current_map = name  # v6.5: identity stays on the main file
    _log_event(f"loaded {name}"
               + (" (from autosave)" if src != name else ""))
    return True, {"width": world.width, "height": world.height,
                  "rules": rules}


def _pocket_spawn():
    """v5.29: a walkable spawn cell near the middle of the current map."""
    sx, sy = world.width // 2, world.height // 2
    if 0 <= sx < world.width and 0 <= sy < world.height \
            and _walkable(sx, sy):
        return sx, sy
    for y in range(world.height):
        for x in range(world.width):
            if _walkable(x, y):
                return x, y
    return 0, 0


def _unique_pocket_name(base):
    """v5.29: base-pocket.json, base-pocket-2.json, ... — never collides."""
    base = base[:-5] if base.endswith(".json") else base
    cand = f"{base}-pocket.json"
    n = 2
    while os.path.isfile(_vpath(cand)):
        cand = f"{base}-pocket-{n}.json"
        n += 1
    return cand


def _generate_map_file(name, seed, biome, preset_id, w, h):
    """v5.29: deterministically build a pocket map file on disk (plus its
    rules sidecar). The live world is untouched. Returns True on success."""
    w = max(4, min(MAP_MAX, int(w or 16)))
    h = max(4, min(MAP_MAX, int(h or 16)))
    noise_over = None
    if preset_id:
        preset = core.GENERATION_PRESETS.get(preset_id)
        if preset:
            biome = preset["biome"]
            noise_over = preset["noise"] or None
    pocket = core.WorldMap(w, h, assets)
    pocket.generate_biome(biome, seed, noise_over)
    meta = {"biome": biome, "seed": seed, "kind": "pocket"}  # v5.42: kind flag
    if preset_id:
        meta["preset"] = preset_id
    if not pocket.save(_vpath(name), schema=SCHEMA_VERSION):
        return False
    try:
        with open(_rules_path(name), "w") as f:
            json.dump(_stamp({"tweaks": dict(DEFAULT_RULES),
                              "meta": dict(meta, modified=int(time.time()),
                                            description="")}), f)
    except OSError as e:
        print(f"[hud] could not save pocket rules: {e}")
        return False
    return True


def _pocket_target_meta(portal):
    """v5.29: (name, seed, biome, preset, w, h) for a portal's target map."""
    return (portal.get("target"), portal.get("seed"), portal.get("biome"),
            portal.get("preset"), portal.get("width"), portal.get("height"))


def _nearest_walkable(sx, sy):
    """v5.42: walkable cell nearest (sx, sy) — expanding diamond search,
    capped at 60 rings, then the map-wide fallback. Used for portal
    landings and edge-crossing arrivals."""
    w, h = world.width, world.height
    if w <= 0 or h <= 0:
        return 0, 0
    sx = max(0, min(w - 1, sx))
    sy = max(0, min(h - 1, sy))
    if _walkable(sx, sy):
        return sx, sy
    for d in range(1, 60):
        for dx in range(-d, d + 1):
            dy = d - abs(dx)
            for yy in (sy + dy,) if dy == 0 else (sy + dy, sy - dy):
                x, y = sx + dx, yy
                if 0 <= x < w and 0 <= y < h and _walkable(x, y):
                    return x, y
    return _pocket_spawn()


def _warp_to(portal):
    """v5.29: switch the live map to a portal's target. Returns (ok, payload);
    payload is the warp descriptor the client needs to rebuild its view.
    The hero lands on the portal's spawn cell (or the target's own spawn),
    and _warp_guard is set so the landing cell doesn't bounce straight back.
    v5.42: failures return (False, {"error": ...}) with a human message —
    the play endpoints surface it as a toast instead of failing silently."""
    global _warp_guard
    target = _safe_name(portal.get("target") or "")
    if not target:
        return False, {"error": "that portal leads nowhere"}
    tp = _vpath(target)
    if not os.path.isfile(tp):
        # v5.27: shipped starter templates stay global
        if target.startswith("template-"):
            tp = os.path.join(SCRIPT_DIR, target)
        if not os.path.isfile(tp):
            # the pocket file is gone — rebuild it from the portal's recipe
            seed, biome = portal.get("seed"), portal.get("biome")
            if seed is None or not biome:
                return False, {"error":
                               f"portal fizzles — '{target}' is gone"}
            if not _generate_map_file(target, seed, biome,
                                      portal.get("preset"),
                                      portal.get("width"),
                                      portal.get("height")):
                return False, {"error":
                               f"couldn't rebuild '{target}'"}
            tp = _vpath(target)
    ok, meta = _switch_map(target, tp)
    if not ok:
        return False, {"error": f"couldn't open '{target}'"}
    spawn = portal.get("spawn")
    if (isinstance(spawn, (list, tuple)) and len(spawn) == 2
            and all(isinstance(v, int) for v in spawn)
            and 0 <= spawn[0] < world.width
            and 0 <= spawn[1] < world.height):
        lx, ly = _nearest_walkable(spawn[0], spawn[1])
    else:
        lx, ly = _pocket_spawn()
    _warp_guard = (target, lx, ly)
    return True, {"file": target, "x": lx, "y": ly,
                  "width": meta["width"], "height": meta["height"]}


def _portal_warp_check():
    """v5.42: after the hero arrives on a cell, step through a portal there.
    Returns (warp_payload_or_None, notice_or_None) — a broken link comes
    back as a human-readable notice for the client to toast."""
    global _warp_guard
    warp, notice = None, None
    p = _portal_at(play["tx"], play["ty"])
    # v5.29: the warp guard covers exactly one arrival so the hero doesn't
    # bounce straight back through the return link.
    if p is not None and \
            _warp_guard != (_current_map, play["tx"], play["ty"]):
        ok, payload = _warp_to(p)
        if ok:
            play["tx"], play["ty"] = payload["x"], payload["y"]
            warp = payload
        elif payload and payload.get("error"):
            notice = payload["error"]
    if warp is None:
        # v5.29: the guard survives a warp's own arrival — it only
        # clears once the hero actually moves on.
        _warp_guard = None
    return warp, notice


def _map_sidecars(name):
    base = name[:-5] if name.endswith(".json") else name
    return [_vpath(base + ext)
            for ext in (".json", ".rules.json", ".traits.json", ".names.json",
                        ".missions.json", ".items.json",
                        ".npcs.json", ".portals.json",
                        ".neighbors.json", ".birth.json")]  # v5.12, v5.13, v5.29, v5.42, v5.51


# ---- v6.4.18 (#15): named variants — arrangements of the same world -------
# A variant is a snapshot of a map file + its sidecars, stored as sibling
# files <base>.variant-<slug>.json in the owner's PRIVATE vault (local
# mode: the one vault). The reserved ".variant-" infix keeps variants out
# of /api/maps (skipped there), out of friend copies (they copy base +
# canonical sidecars only), and out of _switch_map (loads name the real
# map file). Rename moves a map's variants with it; delete trashes them
# with it; duplicate starts variant-free. Save snapshots the map AS SAVED
# (a dirty current map is refused — never a torn state). Load keeps the
# pre-load arrangement as an auto variant ("before loading <name>"), so
# the way back always exists.
_VARIANT_MAX = 12          # variants per map (bounds vault growth)
_VARIANT_NAME_MAX = 40     # display-name cap, honest error past it


def _is_variant_file(name):
    return ".variant-" in (name or "")


def _variant_slug(name):
    """Filesystem-safe variant slug, or None. Traversal, slashes, and
    punctuation collapse away; a name with nothing safe left refuses."""
    if not isinstance(name, str):
        return None
    slug = re.sub(r"[^A-Za-z0-9_-]+", "-", name.strip()).strip("-_")
    slug = re.sub(r"-{2,}", "-", slug).lower()
    return slug or None


def _variant_dir(username):
    """Where variants live: the caller's private vault in public mode
    (never the Commons — a variant save must not write shared ground),
    the single vault in local mode."""
    if PUBLIC_MODE and username:
        return _user_vault_dir(username)
    return _vault_base()


def _variant_base(file):
    return file[:-5] if file.endswith(".json") else file


def _variant_files(vdir, base):
    """{slug: main_path} for one map's variants in vdir."""
    out = {}
    try:
        names = os.listdir(vdir)
    except OSError:
        return out
    prefix = base + ".variant-"
    for f in names:
        if f.startswith(prefix) and f.endswith(".json") \
                and not f.endswith(_SIDECAR_SUFFIXES):
            slug = f[len(prefix):-5]
            if slug and _variant_slug(slug) == slug:
                out[slug] = os.path.join(vdir, f)
    return out


def _variant_meta(vdir, base, slug):
    """Display name / created / dims for one variant (best-effort reads)."""
    name, created = slug, 0
    try:
        meta = (json.load(open(os.path.join(
            vdir, f"{base}.variant-{slug}.rules.json"))) or {}).get("meta") or {}
        if isinstance(meta.get("variant_name"), str) and meta["variant_name"]:
            name = meta["variant_name"][:_VARIANT_NAME_MAX]
        if isinstance(meta.get("variant_created"), (int, float)):
            created = int(meta["variant_created"])
    except (OSError, ValueError):
        pass
    w = h = None
    try:
        m = json.load(open(os.path.join(vdir, f"{base}.variant-{slug}.json")))
        w, h = m.get("width"), m.get("height")
    except (OSError, ValueError):
        pass
    return {"name": name, "slug": slug, "created": created,
            "width": w, "height": h}


def _variant_snapshot_srcs(file):
    """(abs_path, suffix) pairs capturing `file` AS SAVED in the active
    vault, mirroring _switch_map: a newer autosave supplies the grid +
    rules/portals/birth, canonical sidecars supply the rest."""
    src = _prefer_autosave(file) or file
    src_base = _variant_base(src)
    base = _variant_base(file)
    auto_exts = (".rules.json", ".portals.json", ".birth.json")
    out = []
    main = _vpath(src)
    if os.path.isfile(main):
        out.append((main, ""))
    for ext in _SIDECAR_SUFFIXES:
        p = _vpath((src_base if ext in auto_exts else base) + ext)
        if os.path.isfile(p):
            out.append((p, ext))
    return out


def _variant_write(vdir, base, slug, display, srcs):
    """Copy srcs into the variant slot; stamp its rules meta. Rolls back
    partial writes. Returns (ok, error)."""
    os.makedirs(vdir, exist_ok=True)
    stem = f"{base}.variant-{slug}"
    wrote = []
    try:
        for src_path, ext in srcs:
            dst = os.path.join(vdir, stem + (ext or ".json"))
            tmp = dst + ".vtmp"
            shutil.copy2(src_path, tmp)
            os.replace(tmp, dst)
            wrote.append(dst)
        have = {(ext or ".json") for _sp, ext in srcs}
        for ext in (".json",) + _SIDECAR_SUFFIXES:
            if ext not in have and ext != ".rules.json":
                stale = os.path.join(vdir, stem + ext)
                if os.path.isfile(stale):
                    os.remove(stale)
        rp = os.path.join(vdir, stem + ".rules.json")
        try:
            rules_doc = json.load(open(rp))
            if not isinstance(rules_doc, dict):
                rules_doc = {}
        except (OSError, ValueError):
            rules_doc = {}
        meta = rules_doc.get("meta") if isinstance(rules_doc.get("meta"), dict) else {}
        meta = dict(meta)
        meta.update({"variant_name": display, "variant_of": base + ".json",
                     "variant_created": int(time.time())})
        rules_doc["meta"] = meta
        with open(rp, "w", encoding="utf-8") as f:
            json.dump(rules_doc, f)
        if rp not in wrote:
            wrote.append(rp)
    except OSError as e:
        for p in wrote:
            try:
                os.remove(p)
            except OSError:
                pass
        return False, f"couldn't save the variant: {e}"
    return True, None


def _variant_valid_map(path):
    """True when path parses as a loadable map shape (the load gate:
    a damaged variant must refuse before anything is touched).
    Stricter than WorldMap.load, which silently blanks malformed
    layers — a variant must arrive whole or not at all."""
    try:
        m = json.load(open(path, encoding="utf-8"))
        if not isinstance(m, dict):
            return False
        w, h = m["width"], m["height"]
        if isinstance(w, bool) or isinstance(h, bool):
            return False
        w, h = int(w), int(h)
        if not (1 <= w <= GROW_MAX and 1 <= h <= GROW_MAX):
            return False
        cell_ok = {
            "tiles": lambda v: v is None or isinstance(v, int),
            "objects": lambda v: v is None or isinstance(v, (int, dict)),
            "collision": lambda v: v is None or isinstance(v, (bool, int)),
        }
        for key in ("tiles", "objects", "collision",
                    "height_override", "semantic", "hazard"):
            grid = m.get(key)
            if grid is None:
                if key == "tiles":
                    return False
                continue
            if not isinstance(grid, list) or len(grid) != h:
                return False
            ok = cell_ok.get(key)
            for row in grid:
                if not isinstance(row, list) or len(row) != w:
                    return False
                if ok and any(not ok(v) for v in row):
                    return False
        return True
    except (OSError, ValueError, KeyError, TypeError):
        return False


def _variant_sidecars_parse(vdir, base, slug):
    """Every sidecar present in the variant slot must parse as JSON."""
    stem = f"{base}.variant-{slug}"
    for ext in _SIDECAR_SUFFIXES:
        p = os.path.join(vdir, stem + ext)
        if os.path.isfile(p):
            try:
                json.load(open(p, encoding="utf-8"))
            except (OSError, ValueError):
                return False
    return True


# ---- v6.4.23 (#10): copy a room between worlds -----------------------------
# A rectangular section of the OPEN world (ground + objects + collision,
# plus per-instance names and whole patrol routes that fit inside it) is
# held in a per-player server clipboard and pasted into the open world at
# an anchor cell as ONE undo step. The clipboard is keyed by player (never
# by request input), so it survives switching worlds and is shared by the
# player's tabs; it lives in memory only and does not survive a server
# restart. Copy reads the live open world (unsaved edits included) — the
# client says so plainly. Paste preflights every tile/object id against
# the target vault's tiles (builtins + the caller's custom library, which
# is exactly what `assets` holds under _auth_activate): unmatched ids are
# reported (ids + counts, the #18 bad_tile pattern) and applied only after
# an explicit confirm, with the skipped set reported — never silently
# dropped, never half-applied. Pasting into a Commons world goes through
# the same vault activation as paint/bulk, so it follows that world's
# existing edit permissions exactly; there is no second write path.
_ROOM_MAX_CELLS = 2500     # section cap (50x50) — refused plainly past it
_room_clipboards = {}      # player key -> clipboard dict (memory only)
_room_clip_lock = threading.Lock()


def _room_key_for(handler):
    """Clipboard owner key from the session, never from the request."""
    if not PUBLIC_MODE:
        return "local"
    user = handler._session_user()
    if user:
        return user
    if handler._write_key_ok():
        return _owner_username() or "local"
    return None


def _room_layers_sane():
    """The three copied layers must have the map's shape (the #18 guard)."""
    for layer in (world.data, world.object_layer, world.collision_layer):
        if (not isinstance(layer, list) or len(layer) != world.height
                or any(not isinstance(r, list) or len(r) != world.width
                       for r in layer)):
            return False
    return True


def _room_strip_hero(cell):
    """(cell, stripped?) — a pasted copy is a new instance, so the hero
    flag never rides along (the bulk-duplicate rule: heroes are unique)."""
    if isinstance(cell, dict) and cell.get("hero"):
        attrs = {k: v for k, v in cell.items() if k not in ("tid", "hero")}
        return core.make_obj_cell(core.obj_tid(cell), attrs), True
    return copy.deepcopy(cell), False


def _room_build_clip(x0, y0, x1, y1):
    """Clipboard from the live open world. Rect is normalized + in bounds
    and the layers are sane (the caller checked)."""
    w, h = x1 - x0 + 1, y1 - y0 + 1
    tiles = [[world.data[y][x] for x in range(x0, x1 + 1)]
             for y in range(y0, y1 + 1)]
    objects, heroes = [], 0
    for y in range(y0, y1 + 1):
        row = []
        for x in range(x0, x1 + 1):
            cell, stripped = _room_strip_hero(world.object_layer[y][x])
            heroes += 1 if stripped else 0
            row.append(cell)
        objects.append(row)
    collision = [[world.collision_layer[y][x] for x in range(x0, x1 + 1)]
                 for y in range(y0, y1 + 1)]
    names = {}
    for dy in range(h):
        for dx in range(w):
            if objects[dy][dx] is None:
                continue
            nm = object_names.get(_name_key(x0 + dx, y0 + dy))
            if isinstance(nm, str) and nm.strip():
                names[f"{dx},{dy}"] = nm.strip()[:40]
    patrols, left = [], 0
    for p in _patrols:
        pm = p.get("map")
        if pm and pm != _current_map:
            continue  # another map's route — not this section's business
        pts = p.get("points") or []
        anchored = p.get("x") is not None and p.get("y") is not None
        anchor = (p.get("x"), p.get("y")) if anchored else None
        first = tuple(pts[0]) if pts else None
        relevant = (anchor is not None and x0 <= anchor[0] <= x1
                    and y0 <= anchor[1] <= y1) or (
                    anchor is None and first is not None
                    and x0 <= first[0] <= x1 and y0 <= first[1] <= y1)
        if not relevant:
            continue
        # Mission/hazard routes belong to their mission, never to a room
        # copy; a route that leaves the section can't travel whole.
        whole = bool(pts) and all(
            isinstance(pt, (list, tuple)) and len(pt) == 2
            and x0 <= pt[0] <= x1 and y0 <= pt[1] <= y1 for pt in pts)
        if p.get("mission_id") is not None or p.get("hazard") or not whole:
            left += 1
            continue
        if anchored:
            adx, ady = anchor[0] - x0, anchor[1] - y0
            if core.obj_tid(objects[ady][adx]) != p.get("tile_id"):
                left += 1  # his character isn't in the section
                continue
        patrols.append({
            "tile_id": p.get("tile_id"),
            "anchor": [anchor[0] - x0, anchor[1] - y0] if anchored else None,
            "points": [[pt[0] - x0, pt[1] - y0] for pt in pts],
            "pauses": copy.deepcopy(p.get("pauses")),
        })
    return {"w": w, "h": h, "source": _current_map, "tiles": tiles,
            "objects": objects, "collision": collision, "names": names,
            "patrols": patrols, "heroes_unflagged": heroes,
            "patrols_left": left, "copied_at": int(time.time())}


def _room_meta(clip):
    if not clip:
        return None
    return {"w": clip["w"], "h": clip["h"], "source": clip["source"],
            "cells": clip["w"] * clip["h"], "names": len(clip["names"]),
            "patrols": len(clip["patrols"]),
            "heroes_unflagged": clip.get("heroes_unflagged", 0),
            "patrols_left": clip.get("patrols_left", 0),
            "copied_at": clip.get("copied_at", 0),
            "max_cells": _ROOM_MAX_CELLS}


def _room_sanitize(clip):
    """Validate a stored clipboard before it touches the map. Returns a
    clean clip or None. Cell values are normalized (ground None->0,
    objects rebuilt through make_obj_cell, collision to 0/1/2); anything
    unusable becomes a per-cell skip marker, never a crash."""
    try:
        w, h = clip["w"], clip["h"]
        if (isinstance(w, bool) or isinstance(h, bool)
                or not isinstance(w, int) or not isinstance(h, int)
                or not (1 <= w and 1 <= h and w * h <= _ROOM_MAX_CELLS)):
            return None
        out = {"w": w, "h": h, "source": str(clip.get("source") or "")[:80],
               "tiles": [], "objects": [], "collision": [], "names": {},
               "patrols": [], "heroes_unflagged": 0, "patrols_left": 0}
        for key in ("tiles", "objects", "collision"):
            grid = clip.get(key)
            if (not isinstance(grid, list) or len(grid) != h
                    or any(not isinstance(r, list) or len(r) != w
                           for r in grid)):
                return None
        for dy in range(h):
            trow, orow, crow = [], [], []
            for dx in range(w):
                tv = clip["tiles"][dy][dx]
                if tv is None:
                    trow.append(0)
                elif isinstance(tv, int) and not isinstance(tv, bool):
                    trow.append(tv)
                else:
                    trow.append(("bad", str(tv)[:24]))
                ov = clip["objects"][dy][dx]
                if ov is None:
                    orow.append(None)
                else:
                    otid = core.obj_tid(ov)
                    if otid is None or isinstance(otid, bool):
                        orow.append(("bad", str(ov)[:24]))
                    elif isinstance(ov, dict):
                        attrs = {k: v for k, v in ov.items()
                                 if k not in ("tid", "hero")}
                        orow.append(core.make_obj_cell(otid, attrs))
                    else:
                        orow.append(otid)
                cv = clip["collision"][dy][dx]
                if isinstance(cv, bool):
                    crow.append(1 if cv else 0)
                elif isinstance(cv, int) and cv in (0, 1, 2):
                    crow.append(cv)
                elif cv is None:
                    crow.append(0)
                else:
                    crow.append(("bad", str(cv)[:24]))
            out["tiles"].append(trow)
            out["objects"].append(orow)
            out["collision"].append(crow)
        raw_names = clip.get("names")
        if isinstance(raw_names, dict):
            for k, v in raw_names.items():
                try:
                    dx, dy = (int(s) for s in str(k).split(","))
                except (TypeError, ValueError):
                    continue
                if (0 <= dx < w and 0 <= dy < h and isinstance(v, str)
                        and v.strip()
                        and out["objects"][dy][dx] is not None
                        and not (isinstance(out["objects"][dy][dx], tuple))):
                    out["names"][f"{dx},{dy}"] = v.strip()[:40]
        raw_patrols = clip.get("patrols")
        if isinstance(raw_patrols, list):
            for p in raw_patrols[:200]:
                if not isinstance(p, dict):
                    continue
                tid = p.get("tile_id")
                if not isinstance(tid, int) or isinstance(tid, bool):
                    continue
                pts = p.get("points")
                if not isinstance(pts, list) or not (2 <= len(pts) <= 64):
                    continue
                clean_pts, ok = [], True
                for pt in pts:
                    if (not isinstance(pt, (list, tuple)) or len(pt) != 2
                            or not all(isinstance(c, int)
                                       and not isinstance(c, bool)
                                       for c in pt)
                            or not (0 <= pt[0] < w and 0 <= pt[1] < h)):
                        ok = False
                        break
                    clean_pts.append([pt[0], pt[1]])
                if not ok:
                    continue
                anchor = p.get("anchor")
                if anchor is not None:
                    if (not isinstance(anchor, (list, tuple))
                            or len(anchor) != 2
                            or not all(isinstance(c, int)
                                       and not isinstance(c, bool)
                                       for c in anchor)
                            or not (0 <= anchor[0] < w
                                    and 0 <= anchor[1] < h)):
                        continue
                    anchor = [anchor[0], anchor[1]]
                out["patrols"].append({
                    "tile_id": tid, "anchor": anchor, "points": clean_pts,
                    "pauses": _clean_pauses(p.get("pauses"), len(clean_pts))})
        return out
    except Exception:
        return None


def _room_preflight(clean):
    """Unmatched ids vs the target vault's tiles: [{tid, layer, count}]
    in first-seen order (the #18 bad_tile reporting shape)."""
    counts = {}
    order = []
    def note(tid, layer):
        key = (tid, layer)
        if key not in counts:
            counts[key] = 0
            order.append(key)
        counts[key] += 1
    for dy in range(clean["h"]):
        for dx in range(clean["w"]):
            tv = clean["tiles"][dy][dx]
            if isinstance(tv, tuple):
                note(tv[1], "tiles")
            elif tv:
                try:
                    if tv not in assets.tiles:
                        note(tv, "tiles")
                except TypeError:
                    note(str(tv)[:24], "tiles")
            ov = clean["objects"][dy][dx]
            if isinstance(ov, tuple):
                note(ov[1], "objects")
            elif ov is not None:
                otid = core.obj_tid(ov)
                try:
                    if otid not in assets.tiles:
                        note(otid, "objects")
                except TypeError:
                    note(str(otid)[:24], "objects")
            cv = clean["collision"][dy][dx]
            if isinstance(cv, tuple):
                note(cv[1], "collision")
    return [{"tid": t, "layer": l, "count": counts[(t, l)]}
            for (t, l) in order]


# ---- v5.42: neighboring maps ------------------------------------------------
# Each map may link neighbors on its N/S/E/W edges: walking off a linked
# edge crosses into that map, arriving on the opposite edge at the same
# along-edge position. Links live in a <map>.neighbors.json sidecar (same
# migrate/bundle/rename/trash ride as the other sidecars), so old saves
# keep loading and untouched maps never grow neighbor keys.
EDGES = ("N", "S", "E", "W")
# v5.42: map kinds — pockets/interiors group separately in the map list.
# v6.5 (MMORPG stage 1): "mmorpg" — an open world where players are present
# simultaneously with live positions (see _do_mmo_impl). The kind flows
# through /api/maps, /api/maps/create and /api/maps/meta unchanged in shape:
# every site validates against this tuple.
MAP_KINDS = ("overworld", "pocket", "interior", "mmorpg")
_neighbors = {}


def _map_kind(name):
    """This map's kind from its rules sidecar meta (same read /api/maps
    does). Unknown or missing kind reads as "overworld" — old maps never
    change meaning."""
    try:
        meta = (json.load(open(_rules_path(name))) or {}).get("meta") or {}
    except (OSError, ValueError):
        return "overworld"
    kind = meta.get("kind") or "overworld"
    return kind if kind in MAP_KINDS else "overworld"


def _neighbors_path(name):
    base = name[:-5] if name.endswith(".json") else name
    return _vpath(base + ".neighbors.json")


def _sanitize_neighbors(d):
    """v5.42: coerce a neighbors dict into {edge: target-file}, or {}."""
    clean = {}
    if not isinstance(d, dict):
        return clean
    for edge, target in d.items():
        if edge not in EDGES:
            continue
        target = _safe_name(str(target or ""))
        if target:
            clean[edge] = target
    return clean


def _load_neighbors(name):
    """v5.42: read this map's edge links; missing/corrupt -> none."""
    global _neighbors
    _neighbors = {}
    saved, err = _load_json_file(_neighbors_path(name), "neighbors", {})
    if err:
        _log_event(f"neighbors sidecar: {err['detail']}")
        return
    rows = (saved or {}).get("neighbors", {})
    _neighbors = _sanitize_neighbors(rows)


def _save_neighbors(name):
    """v5.42: persist this map's edge links. Best-effort, like the others."""
    try:
        with open(_neighbors_path(name), "w") as f:
            json.dump(_stamp({"neighbors": _neighbors}), f)
        return True
    except OSError as e:
        print(f"[hud] could not save neighbors: {e}")
        return False


def _edge_arrival(edge, tx, ty, w, h):
    """v5.42: pure arrival math — exiting `edge` of the old map, the hero
    appears on the opposite edge of a w×h neighbor at the same along-edge
    position, clamped into the neighbor's bounds."""
    if edge == "W":
        return w - 1, max(0, min(h - 1, ty))
    if edge == "E":
        return 0, max(0, min(h - 1, ty))
    if edge == "N":
        return max(0, min(w - 1, tx)), h - 1
    return max(0, min(w - 1, tx)), 0  # S


def _edge_cross(edge, tx, ty):
    """v5.42: walk off a linked edge into the neighbor map. Returns
    (ok, payload); payload is the warp descriptor the client needs to
    rebuild its view, or {"error": ...} for a broken link."""
    target = _safe_name((_neighbors or {}).get(edge) or "")
    if not target:
        return False, None
    tp = _vpath(target)
    if not os.path.isfile(tp):
        # v5.27: shipped starter templates stay global
        if target.startswith("template-"):
            tp = os.path.join(SCRIPT_DIR, target)
        if not os.path.isfile(tp):
            edge_word = {"N": "north", "S": "south",
                         "E": "east", "W": "west"}.get(edge, edge)
            return False, {"error":
                           f"the way {edge_word} is broken — '{target}' is gone"}
    ok, meta = _switch_map(target, tp)
    if not ok:
        return False, {"error": f"couldn't open '{target}'"}
    ax, ay = _edge_arrival(edge, tx, ty, world.width, world.height)
    lx, ly = _nearest_walkable(ax, ay)
    return True, {"file": target, "x": lx, "y": ly,
                  "width": meta["width"], "height": meta["height"]}


# ---- v6.5: the growing map -------------------------------------------------
# Godot Stage 5, ported: the world has no fixed extent — walking toward an
# edge grows new ground in that direction, generated deterministically from
# the map's own seed + biome (the same pure function the eraser uses to
# restore the seed's ground), so the same cell always grows the same tile.
# The web game's maps are dense 0-anchored grids, so growth is append-only
# (east/south): WorldMap.resize already preserves the overlap region
# exactly, and no coordinate ever changes meaning. West/north growth needs
# a full coordinate remap (NPCs, patrols, missions, items, portals, names,
# traits, slots, birth log, live MMO positions, undo snapshots) and is a
# later step — those edges stay blocked, as before.

def _growable():
    """Does the live map grow as the hero explores? Open kinds only
    (overworld + mmorpg — pockets and interiors are bounded rooms), with
    a per-map opt-out in the rules meta ("grow": false)."""
    if _map_kind(_current_map) not in GROW_KINDS:
        return False
    return (map_meta or {}).get("grow") is not False


def _grow_map(edge):
    """Grow the live map one chunk east or south. New ground is the map
    seed's own terrain (or the most common ground when the map has no
    seed — the eraser's fallback). Saved immediately, so grown ground
    survives a restart; one undo step, like resize. Returns
    {"edge", "width", "height"} or None when nothing grew."""
    if edge == "E":
        if world.width >= GROW_MAX:
            return None
        new_w, new_h = min(GROW_MAX, world.width + GROW_CHUNK), world.height
        x0, y0 = world.width, 0
    elif edge == "S":
        if world.height >= GROW_MAX:
            return None
        new_w, new_h = world.width, min(GROW_MAX, world.height + GROW_CHUNK)
        x0, y0 = 0, world.height
    else:  # v6.5: W/N need a coordinate remap — not this step
        return None
    strip_w, strip_h = new_w - x0, new_h - y0
    strip = core.natural_strip(assets.tiles, map_meta.get("biome"),
                               map_meta.get("seed"), x0, y0,
                               strip_w, strip_h,
                               noise_over=_preset_noise_over())
    if strip is None:
        base = _common_ground()
        strip = [[base] * strip_w for _ in range(strip_h)]

    def _do():
        world.resize(new_w, new_h)
        for yy in range(strip_h):
            world.data[y0 + yy][x0:x0 + strip_w] = strip[yy]
        _fit_traits()  # v4.0: keep the nature grid matched to the map
        _save_traits(_current_map)
        _clear_natural_cache()  # v5.42.1: dims changed
        _mark_dirty()
    _undoable("grow " + ("east" if edge == "E" else "south"), _do, full=True)
    _save_now(_current_map)
    _log_event(f"grew {_current_map} {edge} to {new_w}x{new_h}")
    return {"edge": edge, "width": new_w, "height": new_h}

def _slots_path():
    base = _current_map or DEFAULT_SAVE
    base = base[:-5] if base.endswith(".json") else base
    return _vpath(base + ".slots.json")

def _load_slots():
    slots, err = _load_json_file(_slots_path(), "slots", {"slots": []})
    if err:
        _log_event(f"slots sidecar: {err['detail']}")
        return []
    return slots.get("slots", [])

def _save_slots(slots):
    try:
        json.dump(_stamp({"slots": slots}), open(_slots_path(), "w"))
        return True
    except OSError:
        return False

hero_override = None  # v5.6: a loaded save slot's hero position, used by next Play


# ---- v5.0: universal undo/redo -------------------------------------------
# The map layers already had history; everything else (patrols, nature
# traits, rules, game rules, world profile, map seed) lived outside it.
# _snapshot_state grabs the whole design state, _restore_state puts it back
# and persists the sidecars, and _undoable wraps any mutation as ONE step.
map_meta = {"biome": None, "seed": None}  # v5.0: what seed built this map


def _snapshot_state():
    return {
        "width": world.width, "height": world.height,  # v5.0: resize undoes too
        "tiles": [row[:] for row in world.data],
        "objects": [row[:] for row in world.object_layer],
        "collision": [row[:] for row in world.collision_layer],
        "patrols": copy.deepcopy(_patrols),
        "patrol_seq": copy.deepcopy(_patrol_seq),  # v5.0: was a live ref — undo skipped IDs
        "traits": copy.deepcopy(traits_grid),
        "names": copy.deepcopy(object_names),  # v5.1: per-instance names undo too
        "rules": copy.deepcopy(rules),
        "game_rules": copy.deepcopy(game_rules),
        "game_seq": copy.deepcopy(_game_seq),
        "world": copy.deepcopy(world_profile),
        "meta": copy.deepcopy(map_meta),
        "height_override": [row[:] for row in world.height_override],  # v5.29
        "portals": copy.deepcopy(_portals),  # v5.29: links undo too
        "neighbors": copy.deepcopy(_neighbors),  # v5.42: edge links undo too
        # v5.46: semantic tags + hazard overlay ride undo/redo; the rule
        # controls are small state (deep-copied — settings mutate in place).
        "semantic": [row[:] for row in world.semantic_layer],
        "hazard": [row[:] for row in world.hazard_layer],
        "sem_settings": copy.deepcopy(world.semantic_settings),
    }


def _restore_state(s):
    global traits_grid
    world.width, world.height = s["width"], s["height"]
    world.data = [row[:] for row in s["tiles"]]
    world.object_layer = [row[:] for row in s["objects"]]
    world.collision_layer = [row[:] for row in s["collision"]]
    # v5.29: per-cell height overrides ride undo/redo (old states: blank)
    world.height_override = [row[:] for row in
                             s.get("height_override",
                                   [[None] * s["width"]
                                    for _ in range(s["height"])])]
    # v5.46: semantic tags + hazard overlay ride undo/redo (old states: blank)
    world.semantic_layer = [row[:] for row in
                            s.get("semantic",
                                  [[None] * s["width"]
                                   for _ in range(s["height"])])]
    world.hazard_layer = [row[:] for row in
                          s.get("hazard",
                                [[False] * s["width"]
                                 for _ in range(s["height"])])]
    world.semantic_settings = copy.deepcopy(
        s.get("sem_settings") or core.sanitize_semantic_settings(None))
    traits_grid = copy.deepcopy(s["traits"])
    _restore_small(s)


# ---- v5.42.1: diff-based undo ------------------------------------------------
# _snapshot_state copies every grid twice per step (before AND after) — at
# 500x500 that's ~1GB across a 50-deep stack that was never evicted. Now
# cell-level mutations store only the cells they touched: grid layers ride
# as (x, y, old, new) diffs, and the small non-grid state rides as plain
# before/after copies (it's tiny). Full snapshots are reserved for
# generate/resize/reset (full=True); metadata-only edits pass grids=False
# to skip the grid walk entirely.
_SMALL_STATE_KEYS = ("patrols", "patrol_seq", "names", "rules", "game_rules",
                     "game_seq", "world", "meta", "portals", "neighbors",
                     "sem_settings")  # v5.46: rule controls undo too


def _grid_layers():
    """Live grid objects, in diff order."""
    return (
        ("tiles", world.data),
        ("objects", world.object_layer),
        ("collision", world.collision_layer),
        ("height_override", world.height_override),
        ("traits", traits_grid),
        ("semantic", world.semantic_layer),  # v5.46
        ("hazard", world.hazard_layer),      # v5.46
    )


def _diff_layer(before_grid, after_grid):
    """Changed cells as [(x, y, old, new)], or None when the shapes differ
    (the caller falls back to a full snapshot). Row-level == is C-fast, so
    only rows that actually changed are walked cell by cell."""
    if len(before_grid) != len(after_grid):
        return None
    diffs = []
    for y in range(len(before_grid)):
        rb, ra = before_grid[y], after_grid[y]
        if rb == ra:
            continue
        if len(rb) != len(ra):
            return None
        for x in range(len(rb)):
            if rb[x] != ra[x]:
                diffs.append((x, y, rb[x], ra[x]))
    return diffs


def _snapshot_small():
    """The non-grid design state only — cheap; for metadata-only undo steps."""
    return {
        "patrols": copy.deepcopy(_patrols),
        "patrol_seq": copy.deepcopy(_patrol_seq),
        "names": copy.deepcopy(object_names),  # v5.1
        "rules": copy.deepcopy(rules),
        "game_rules": copy.deepcopy(game_rules),
        "game_seq": copy.deepcopy(_game_seq),
        "world": copy.deepcopy(world_profile),
        "meta": copy.deepcopy(map_meta),
        "portals": copy.deepcopy(_portals),  # v5.29
        "neighbors": copy.deepcopy(_neighbors),  # v5.42
        # v5.46: semantic rule controls are small state
        "sem_settings": copy.deepcopy(world.semantic_settings),
    }


def _restore_small(s):
    """Restore the non-grid design state + persist sidecars. Shared by
    _restore_state and the diff command below."""
    global _patrols, _patrol_seq, rules, game_rules
    global _game_seq, map_meta, object_names, _portals  # v5.29: +_portals
    global _neighbors  # v5.42: edge links undo too
    _portals = copy.deepcopy(s.get("portals", {}))  # v5.29
    _neighbors = copy.deepcopy(s.get("neighbors", {}))  # v5.42
    _patrols = copy.deepcopy(s["patrols"])
    _patrol_seq = copy.deepcopy(s["patrol_seq"])
    object_names = copy.deepcopy(s.get("names", {}))  # v5.1 (old saves: {})
    rules = copy.deepcopy(s["rules"])
    game_rules = copy.deepcopy(s["game_rules"])
    _game_seq = copy.deepcopy(s["game_seq"])
    world_profile["meters"] = copy.deepcopy(s["world"]["meters"])
    world_profile["weather"] = s["world"]["weather"]
    # v6.5: undo restores only the SEED side of meta (biome/seed/preset —
    # that's why meta rides undo at all: undoing a generate restores the
    # old ground). The descriptive side (kind, description, author,
    # created, modified, grow) is live state, never an undo target — an
    # undo must never turn an mmorpg map back into an overworld.
    _meta = copy.deepcopy(s["meta"])
    for _k in ("biome", "seed", "preset"):
        if _k in _meta:
            map_meta[_k] = _meta[_k]
        else:
            map_meta.pop(_k, None)
    _save_patrols()
    _save_traits(_current_map)
    _save_names(_current_map)  # v5.1
    _save_rules(_current_map)
    _save_portals(_current_map)  # v5.29
    _save_neighbors(_current_map)  # v5.42
    # v5.46: semantic rule controls restore with everything else
    world.semantic_settings = copy.deepcopy(
        s.get("sem_settings") or core.sanitize_semantic_settings(None))
    _mark_dirty()


class _StateDiffCommand:
    """v5.42.1: one undo step as cell diffs + small-state before/after.
    undo() applies the diffs backwards and restores the small before-state;
    execute() (redo) applies them forwards. _rev_before/_rev_after let the
    height-grid cache hit across undo/redo (see _sync_rev_from_stack)."""
    def __init__(self, label, diffs, before_small, after_small):
        self.label = label
        self.diffs = diffs
        self.before_small = before_small
        self.after_small = after_small
        self._rev_before = None
        self._rev_after = None

    def _apply(self, small, forward):
        for key, grid in _grid_layers():
            for (x, y, old, new) in self.diffs.get(key, ()):
                grid[y][x] = new if forward else old
        _restore_small(small)

    def execute(self):
        self._apply(self.after_small, True)

    def undo(self):
        self._apply(self.before_small, False)


def _undoable(label, fn, full=False, grids=True):
    """Run fn() as one undo step. The command captures before, and after
    when fn finishes; a throw inside fn leaves history untouched.
    v5.42.1: diff-based by default (see above) — full=True reserves the old
    whole-state snapshot for generate/resize/reset, and grids=False skips
    the grid walk for metadata-only edits (patrols, rules, portals...)."""
    rev_before = _grid_rev
    if full:
        cmd = core.StateSnapshotCommand(_snapshot_state, _restore_state, label)
        out = fn()
        cmd.capture_after()
    else:
        before = _snapshot_state() if grids else _snapshot_small()
        out = fn()
        after = _snapshot_state() if grids else _snapshot_small()
        diffs = {}
        fallback = False
        if grids:
            for key, _ in _grid_layers():
                d = _diff_layer(before[key], after[key])
                if d is None:
                    fallback = True
                    break
                diffs[key] = d
        if fallback:
            # a layer reshaped under a diff step — a corrupt diff is worse
            # than a big snapshot, so take the full one.
            cmd = core.StateSnapshotCommand(lambda: before, _restore_state,
                                            label)
            cmd.after = after
        elif grids:
            cmd = _StateDiffCommand(
                label, diffs,
                {k: before[k] for k in _SMALL_STATE_KEYS},
                {k: after[k] for k in _SMALL_STATE_KEYS})
        else:
            cmd = _StateDiffCommand(label, {}, before, after)
    cmd._rev_before = rev_before
    cmd._rev_after = _grid_rev
    history.push(cmd)
    _birth_record(label, cmd)   # v5.51: the edit log for birth certificates
    return out


# ---- v5.51: birth certificates -------------------------------------------
# Every dungeon exports a shareable creation time-lapse, built from an
# append-only edit log. Each undoable mutation appends one event carrying
# the cells it set (after-values); undo/redo append the inverse. Replaying
# the events in order from a blank map rebuilds the construction story —
# walls, rooms and changes appearing in the order the builder made them.
# The log lives in a gitignored sidecar (<map>.birth.json): user data that
# never enters the repo and never disturbs map saves.
_BIRTH_VISUAL_LAYERS = ("tiles", "objects")
_BIRTH_CELL_CAP = 30000   # a single event bigger than this becomes a keyframe
_BIRTH_EVENT_CAP = 4000   # the log stays bounded; overflow collapses to a keyframe
_birth_events = []        # events for the live map, oldest first
_birth_map = None         # which map the live log belongs to


def _birth_path(name):
    return _vpath(name + ".birth.json")


def _birth_keyframe(label):
    """The live visual grids as one keyframe event — whole-map changes
    (generate / resize / reset) and log-overflow compaction."""
    return {"t": time.time(), "label": label, "key": True,
            "w": world.width, "h": world.height,
            "g": {"tiles": [row[:] for row in world.data],
                  "objects": [row[:] for row in world.object_layer]}}


def _birth_cells_of(cmd, forward=True):
    """Normalized [(layer, x, y, value)] for one birth event, visual layers
    only. Returns None for whole-state commands (the caller keyframes)."""
    cells = []
    if isinstance(cmd, core.SetTileCommand):
        if cmd.layer in _BIRTH_VISUAL_LAYERS:
            cells.append((cmd.layer, cmd.x, cmd.y,
                          cmd.new_val if forward else cmd.old_val))
    elif isinstance(cmd, core.MultiCommand):
        for c in cmd.commands:
            sub = _birth_cells_of(c, forward)
            if sub:
                cells.extend(sub)
    elif isinstance(cmd, _StateDiffCommand):
        for layer, dl in (cmd.diffs or {}).items():
            if layer not in _BIRTH_VISUAL_LAYERS:
                continue
            for (x, y, old, new) in dl:
                cells.append((layer, x, y, new if forward else old))
    else:
        return None  # StateSnapshotCommand and friends — keyframe instead
    return cells


def _birth_record(label, cmd=None, forward=True):
    """Append one birth event for the live map. Never throws: the log is a
    nice-to-have and must never break the edit it records."""
    global _birth_events, _birth_map
    try:
        if _birth_map != _current_map:
            # first edit since boot (or a path that skipped _switch_map) —
            # adopt the map as found, then record on top of it.
            _birth_load(_current_map)
        if cmd is None:
            ev = _birth_keyframe(label)
        else:
            cells = _birth_cells_of(cmd, forward)
            if cells is None or len(cells) > _BIRTH_CELL_CAP:
                ev = _birth_keyframe(label)
            elif not cells:
                return  # no visual change — nothing for the time-lapse
            else:
                li = {n: i for i, n in enumerate(_BIRTH_VISUAL_LAYERS)}
                ev = {"t": time.time(), "label": label,
                      "c": [[li[ly], x, y, v] for (ly, x, y, v) in cells]}
        _birth_events.append(ev)
        if len(_birth_events) > _BIRTH_EVENT_CAP:
            # collapse the oldest half into one keyframe of the live grids —
            # the keyframe IS their cumulative result, so replay stays exact.
            _birth_events = ([_birth_keyframe("compacted")] +
                             _birth_events[_BIRTH_EVENT_CAP // 2:])
    except Exception:
        pass


def _birth_save(name=None):
    """Persist the live log beside the map. Gitignored sidecar — user data,
    saved on the same beat as the map itself."""
    try:
        with open(_birth_path(name or _current_map), "w") as f:
            json.dump({"v": 1, "layers": list(_BIRTH_VISUAL_LAYERS),
                       "events": _birth_events}, f)
    except Exception:
        pass


def _birth_load(name):
    """Load the log for a freshly switched map. Maps that predate birth
    logging get one seed keyframe of the map as found, so they still get
    a birth certificate — their story starts here."""
    global _birth_events, _birth_map
    _birth_map = name
    _birth_events = []
    try:
        p = _birth_path(name)
        if os.path.isfile(p):
            doc = json.load(open(p))
            if isinstance(doc, dict) and isinstance(doc.get("events"), list) \
                    and doc["events"]:
                _birth_events = doc["events"]
                return
    except Exception:
        pass
    try:
        if world.width > 0 and world.height > 0:
            _birth_events = [_birth_keyframe("as found")]
    except Exception:
        pass


def _preset_noise_over():
    """v5.29: the active generation preset's noise recipe, if any — so the
    eraser restores exactly what a preset build placed, not the raw biome."""
    preset = core.GENERATION_PRESETS.get(map_meta.get("preset") or "")
    return (preset or {}).get("noise") or None


def _natural_tile(x, y):
    """v5.0: what the eraser restores — the seed's own ground for this cell,
    or the map's most common ground tile when the seed is unknown."""
    t = core.natural_tile_at(assets.tiles, map_meta.get("biome"),
                             map_meta.get("seed"), x, y,
                             noise_over=_preset_noise_over())  # v5.29
    if t is not None:
        return t
    return _common_ground()


def _common_ground():
    cnt = {}
    for row in world.data:
        for v in row:
            cnt[v] = cnt.get(v, 0) + 1
    return max(cnt, key=cnt.get) if cnt else 0


# ---- v5.42.1: natural-grid cache -------------------------------------------
# The seed's own ground is a pure function of (biome, seed, w, h, noise
# recipe) — ~1s at 500x500, refetched after every undo/redo via /api/natural.
# Cached keyed by everything that determines it (bounded at 4 entries,
# oldest evicted); generate/overlay/reset/resize clear it outright.
# core.natural_grid also reads tile ART (the biome color map), so the cache
# is cleared wherever art changes: _register_custom_tile (the choke point),
# _save_custom_registry, and vault switches. The no-seed fallback
# (most-common ground) depends on live map content, so it is never cached.
# Callers must treat the returned grid as read-only.
_natural_grid_cache = {}
_NATURAL_CACHE_MAX = 4


def _noise_key():
    n = _preset_noise_over()
    return json.dumps(n, sort_keys=True) if n else ""


def _clear_natural_cache():
    _natural_grid_cache.clear()


def _cached_seed_grid():
    """The seed-derived ground grid, or None when the map has no seed."""
    key = (map_meta.get("biome"), map_meta.get("seed"),
           world.width, world.height, _noise_key())
    g = _natural_grid_cache.get(key)
    if g is None:
        g = core.natural_grid(assets.tiles, map_meta.get("biome"),
                              map_meta.get("seed"), world.width, world.height,
                              noise_over=_preset_noise_over())  # v5.29
        if g is not None:
            if len(_natural_grid_cache) >= _NATURAL_CACHE_MAX:
                _natural_grid_cache.pop(next(iter(_natural_grid_cache)))
            _natural_grid_cache[key] = g
    return g


def _natural_grid():
    """v5.0: the whole seed-ground grid for the eraser preview cache."""
    g = _cached_seed_grid()
    if g is not None:
        return g
    base = _common_ground()
    return [[base] * world.width for _ in range(world.height)]


def _revert_nature_mods():
    for (x, y, old, _kind) in _nature_mods:
        if 0 <= y < len(traits_grid) and 0 <= x < len(traits_grid[y]):
            traits_grid[y][x] = old
    _nature_mods.clear()

def _reset_nature_session():
    # fresh meters + inventory; undo trait changes made during this run
    global _tick_n
    _revert_nature_mods()
    _load_gear(_current_map)  # v5.13: the hero keeps their own pack
    _meters.update({"health": 10, "warmth": 10, "belly": 10})
    for _k in _inv:
        _inv[_k] = 0
    _tick_n = 0

def _apply_nature(x, y):
    """The world's nature touches the hero at (x, y). Returns toast events.
    Runs per hero step AND on the ambient tick, so cold bites even when the
    hero stands still."""
    global _tick_n, _rule_over
    notes = []
    if not play["active"] or _rule_over:
        return notes
    _tick_n += 1
    m = world_profile["meters"]
    def bump(k, d):
        _meters[k] = max(0, min(10, _meters[k] + d))
    t = _trait_at(x, y)
    if t == "hot" and m["warmth"]:
        if _meters["warmth"] < 10:
            bump("warmth", 1)
            notes.append({"t": "toast", "text": "The warmth soaks in…"})
    elif t == "cold" and m["warmth"]:
        bump("warmth", -1)
        if _meters["warmth"] <= 3:
            notes.append({"t": "toast", "text": "You're shivering…"})
    elif t == "sharp" and m["health"]:
        bump("health", -1)
        notes.append({"t": "toast", "text": "Ouch — sharp!"})
    elif t == "wood":
        _inv["wood"] += 1
        _nature_mods.append((x, y, "wood", "gather"))
        traits_grid[y][x] = None
        notes.append({"t": "toast",
                      "text": "Wood gathered (%d)" % _inv["wood"]})
    elif t == "food":
        # v5.13: food goes in the pack (gather missions can count it); if
        # the belly meter is on and there's room, one gets eaten on the spot.
        _inv["food"] += 1
        _nature_mods.append((x, y, "food", "gather"))
        traits_grid[y][x] = None
        if m["belly"] and _meters["belly"] < 10:
            bump("belly", 1)
            notes.append({"t": "toast",
                          "text": "Tasty. (food: %d)" % _inv["food"]})
        else:
            notes.append({"t": "toast",
                          "text": "Food gathered (%d)" % _inv["food"]})
    # v4.1: the sky has its nature too. If a mind is driving (WEATHER_MIND),
    # it gets the sky; otherwise this script is the weather. Rain is cold
    # and kills built fires; snow is cold that stays and piles up; fog is
    # for the eyes (the client draws it thicker); storm is angry rain.
    w = world_profile.get("weather", "clear")
    if WEATHER_MIND is not None:
        try:
            WEATHER_MIND()
        except Exception as e:
            print(f"[hud] weather mind stumbled: {e}")
    if w in ("rain", "storm") and _tick_n % (2 if w == "storm" else 4) == 0:
        for i, (fx, fy, _old, kind) in enumerate(_nature_mods):
            if kind == "fire":
                traits_grid[fy][fx] = None
                del _nature_mods[i]
                notes.append({"t": "toast",
                              "text": "The rain put out your fire…"})
                break
    if w in ("rain", "storm") and m["warmth"] and t != "hot" \
            and _tick_n % 8 == 0:
        bump("warmth", -1)
        if _meters["warmth"] <= 3:
            notes.append({"t": "toast",
                          "text": "You're soaked and shivering…"})
    if w == "snow" and _tick_n % 12 == 0:
        if sum(1 for _, _, _, k in _nature_mods if k == "snow") < 12:
            for _ in range(20):  # snowfall: an empty tile turns cold
                rx = random.randrange(len(traits_grid[0]))
                ry = random.randrange(len(traits_grid))
                if traits_grid[ry][rx] is None:
                    _nature_mods.append((rx, ry, None, "snow"))
                    traits_grid[ry][rx] = "cold"
                    break
    # the slow truths: belly empties over time; freezing and starving
    # wear health down
    if m["belly"] and _tick_n % 6 == 0:
        bump("belly", -1)
        if _meters["belly"] <= 2:
            notes.append({"t": "toast", "text": "Your belly rumbles…"})
    if m["warmth"] and _meters["warmth"] <= 0 and _tick_n % 2 == 0 \
            and m["health"]:
        bump("health", -1)
        notes.append({"t": "toast",
                      "text": "You're freezing — build a fire!"})
    if m["belly"] and _meters["belly"] <= 0 and _tick_n % 4 == 0 \
            and m["health"]:
        bump("health", -1)
        notes.append({"t": "toast", "text": "Starving… eat something!"})
    if m["health"] and _meters["health"] <= 0:
        _rule_over = "lose"
        notes.append({"t": "lose", "text": "You didn't make it…"})
    return notes

def _nature_state():
    # meter + inventory snapshot for the play HUD
    return {"meters": dict(_meters), "inv": dict(_inv),
            "profile": {"meters": dict(world_profile["meters"]),
                        "weather": world_profile.get("weather", "clear")}}

def _load_rules(name):
    """v3.7: read this map's rules sidecar; fall back to defaults.
    v3.9: sidecar v2 is {"tweaks": {...}, "game": [...]}; the old flat
    {"walk_ms": ...} shape still loads. v4.0 adds "world" (meter selectors);
    missing keys simply fall back to defaults. v4.1: world also carries
    "weather"; old sidecars without it get clear skies. v5.0: "meta" carries
    the map's biome/seed so the eraser can restore the seed's ground."""
    global rules, _current_map, map_meta
    _current_map = name
    rules = dict(DEFAULT_RULES)
    map_meta = {"biome": None, "seed": None}  # v5.0
    world_profile["meters"] = dict(DEFAULT_WORLD["meters"])
    world_profile["weather"] = DEFAULT_WORLD["weather"]  # v4.1
    # v5.16: migrate old schemas, quarantine corrupt files (never silently
    # reset — the broken file is kept as *.corrupt-* for recovery).
    saved, err = _load_json_file(_rules_path(name), "rules", {})
    if err:
        _log_event(f"rules sidecar: {err['detail']}")
    if not saved:
        _load_game_rules([])
        return
    if "tweaks" in saved or "game" in saved or "world" in saved:
        tweaks = saved.get("tweaks") or {}
        game = saved.get("game") or []
        wblk = saved.get("world") or {}
        wm = wblk.get("meters") or {}
    else:
        tweaks, game, wblk, wm = saved, [], {}, {}
    for k, v in tweaks.items():
        if k == "walk_ms" and v in (90, 140, 220):
            rules[k] = v
        elif k == "swim_mult" and v in (2, 3, 4):
            rules[k] = v
        elif k in ("ghost", "touch") and isinstance(v, bool):
            rules[k] = v
        elif k == "hero_tiles" and isinstance(v, list):
            rules[k] = _valid_hero_list(v)  # v5.29: the hero list survives reloads
        elif k == "hero_tile" and (v is None or (isinstance(v, int) and v in assets.tiles)):
            # v5.29: legacy single-hero sidecars migrate to the list. The
            # "not in tweaks" guard keeps a legacy key from clobbering a
            # hero_tiles list that an old build already mirrored back.
            if not rules.get("hero_tiles"):
                rules["hero_tiles"] = [] if v is None else [v]  # v4.8 pick kept
    for k in DEFAULT_WORLD["meters"]:
        if isinstance(wm.get(k), bool):
            world_profile["meters"][k] = wm[k]
    if isinstance(wblk.get("weather"), str) and wblk["weather"] in WEATHERS:
        world_profile["weather"] = wblk["weather"]  # v4.1
    mblk = saved.get("meta") or {}  # v5.0: map seed for the eraser
    # v6.5: the whole meta block rides through — kind, description,
    # author, created, grow. Before, only biome/seed survived a load,
    # so the next save silently turned an mmorpg map back into an
    # overworld and wiped its description (proven live 2026-11-15).
    if isinstance(mblk, dict):
        map_meta.update(mblk)
    if not isinstance(map_meta.get("biome"), str):
        map_meta["biome"] = None
    if not isinstance(map_meta.get("seed"), int):
        map_meta["seed"] = None
    _load_game_rules(game)


def _save_rules(name):
    try:
        tweaks = dict(rules)
        # v5.29: legacy "hero_tile" mirror (primary hero or None) so old
        # builds opening this sidecar still crown the right PC. No schema
        # bump — _load_rules migrates either shape, old or new.
        ht = rules.get("hero_tiles") or []
        tweaks["hero_tile"] = ht[0] if ht else None
        _atomic_write_json(_rules_path(name),
                           _stamp({"tweaks": tweaks, "game": game_rules,
                                   "world": world_profile, "meta": map_meta}))  # v5.0: meta
    except OSError as e:
        print(f"[hud] could not save rules: {e}")


# try to resume: last HUD save, else the blank starter, else fresh 25x15
for _name, _loader in ((DEFAULT_SAVE, world.load), ("vault_map.txt", world.load_csv)):
    _p = os.path.join(SCRIPT_DIR, _name)
    if os.path.exists(_p) and _loader(_p):
        print(f"[hud] loaded starter map {_name} ({world.width}x{world.height})")
        break
else:
    print(f"[hud] fresh map {world.width}x{world.height}")

_load_custom_tiles()  # v3.0: imported tiles back into the asset manager
_art_backfill_async()   # v5.25: fetch art the old code-only updater never shipped
_load_patrols()       # v3.4: patrol routes back (needs tiles loaded first)
_mission_reconcile_patrols()  # v5.13: only this map's hazards stay
_load_rules(DEFAULT_SAVE)  # v3.7: this build's rules (or defaults)
_load_traits(DEFAULT_SAVE)  # v4.0: this build's nature traits (or blank)
_load_names(DEFAULT_SAVE)   # v5.1: per-instance names (or none)
_load_missions(DEFAULT_SAVE)  # v5.12: Melody's missions (or none)
_load_items(DEFAULT_SAVE)    # v5.13: this map's gear (or none)
_load_npcs(DEFAULT_SAVE)     # v5.13: this map's folks (or none)
_load_portals(DEFAULT_SAVE)  # v5.29: this map's pocket links (or none)
_load_neighbors(DEFAULT_SAVE)  # v5.42: this map's edge links (or none)

# v3.2: built-in water/ocean colors are swimmable — slow the hero, don't block
for _tid, _t in assets.tiles.items():
    _nm = str(_t.get("name", "")).lower()
    if _t.get("type") == "color" and ("water" in _nm or "ocean" in _nm):
        _t["properties"]["swim"] = True


# ---- playtest state (tile-space hero; crumbs_core untouched) ----------------
play = {"active": False, "tx": 0, "ty": 0}

# ---- v3.9: game-rule session state -------------------------------------------
# Keys get picked up and doors swing open *during play only* — the world edits
# are recorded in _rule_mods and reverted when play starts, stops, or saves,
# so a playtest never permanently changes the build.
_rule_mods = []    # [(layer, x, y, old_value)]
_rule_shown = set()  # message-rule ids already delivered this session
_rule_keys = set()   # keydoor-rule ids already used this session
_rule_over = None    # None | "win" | "lose"


def _revert_rule_mods():
    for layer, x, y, old in reversed(_rule_mods):
        try:
            _grid(layer)[y][x] = old
        except IndexError:
            pass
    _rule_mods.clear()


def _reset_rule_session():
    _revert_rule_mods()
    _rule_shown.clear()
    _rule_keys.clear()
    _reset_nature_session()  # v4.0: meters fresh, gathered traits restored
    global _rule_over
    _rule_over = None


def _tile_at_any_layer(x, y):
    """Tile id under the hero's feet — the objects layer sits on top of the
    tiles layer, so a key lying on grass reads as the key, not the grass."""
    try:
        tid = core.obj_tid(world.object_layer[y][x])
        if tid:
            return tid
        return world.data[y][x]
    except IndexError:
        return None


def _clear_tile_everywhere(tid):
    """Remove every cell painted with tid (tiles + objects layers),
    recording the edits so play can put them back."""
    for layer in ("tiles", "objects"):
        grid = _grid(layer)
        empty = _default_value(layer)
        for y in range(world.height):
            row = grid[y]
            for x in range(world.width):
                # v5.29: object cells are instances now — match by tile id
                hit = (core.obj_tid(row[x]) == tid) if layer == "objects" \
                    else row[x] == tid
                if hit:
                    _rule_mods.append((layer, x, y, row[x]))
                    row[x] = empty


def _check_rules(x, y):
    """Run the build's game rules for the hero arriving at (x, y).
    Returns [events]; each event is {"t": ..., "text": ...}."""
    global _rule_over
    events = []
    if _rule_over:
        return events
    for r in game_rules:
        kind = r["kind"]
        if kind == "message":
            if "tile" in r:
                # v4.6: words riding a character/object — the hero bumps into him
                # v5.29: a mentor-role instance speaks for itself (see
                # _check_object_roles below); a non-interactive instance is
                # scenery and stays silent.
                oc = world.object_layer[y][x]
                if (_tile_at_any_layer(x, y) == r["tile"]
                        and core.obj_role(oc) != "mentor"
                        and core.obj_interactive(oc)
                        and r["id"] not in _rule_shown):
                    _rule_shown.add(r["id"])
                    events.append({"t": "message",
                                   "text": r["text"] or "He nods at you."})
            elif r["x"] == x and r["y"] == y and r["id"] not in _rule_shown:
                _rule_shown.add(r["id"])
                events.append({"t": "message",
                               "text": r["text"] or "Something catches your eye…"})
        elif kind == "keydoor":
            # v5.29: a key riding a non-interactive instance can't be picked
            # up — scenery doesn't hand you things.
            if (r["id"] not in _rule_keys
                    and _tile_at_any_layer(x, y) == r["key"]
                    and core.obj_interactive(world.object_layer[y][x])):
                _rule_keys.add(r["id"])
                _clear_tile_everywhere(r["key"])
                _clear_tile_everywhere(r["door"])
                events.append({"t": "unlock",
                               "text": r["text"] or "Click — a door swings open!"})
        elif kind == "goal":
            if r["x"] == x and r["y"] == y:
                _rule_over = "win"
                events.append({"t": "win",
                               "text": r["text"] or "You made it — you win!"})
                break
        elif kind == "hazard":
            if _tile_at_any_layer(x, y) == r["tile"]:
                _rule_over = "lose"
                events.append({"t": "lose",
                               "text": r["text"] or "Oh no — game over."})
                break
    events += _check_object_roles(x, y)  # v5.29: insert objects act
    return events


def _check_object_roles(x, y):
    """v5.29: the "insert" — an object acting as enemy/mentor because the
    builder said so. Only interactive instances act; scenery never does.
    Enemy bumps hurt (when the build has a health meter); a mentor speaks
    its set-text, or a default line, once per run."""
    global _rule_over
    events = []
    if _rule_over:
        return events
    try:
        cell = world.object_layer[y][x]
    except IndexError:
        return events
    role = core.obj_role(cell)
    if role == "none" or not core.obj_interactive(cell):
        return events
    tid = core.obj_tid(cell)
    nm = (object_names.get(_name_key(x, y))
          or core.display_name((assets.tiles.get(tid) or {}).get("name", "")))
    if role == "enemy":
        _mission_bump_meters(d_health=-1)
        events.append({"t": "toast", "text": f"⚔️ {nm} lunges at you!"})
        if _meters.get("health", 10) <= 0:
            _rule_over = "lose"
            events.append({"t": "lose", "text": f"The {nm} got you…"})
    elif role == "mentor":
        key = f"mentor:{x},{y}"
        if key not in _rule_shown:
            _rule_shown.add(key)
            said = next((r for r in game_rules
                         if r.get("kind") == "message"
                         and r.get("tile") == tid and r.get("text")), None)
            line = said["text"] if said else "Walk soft, and keep your torch lit."
            events.append({"t": "message", "text": f"🛡 {nm}: “{line}”"})
    return events

# ---- v3.6 SWIM HOOK ----------------------------------------------------------
# Deep water is IMPASSABLE until the swim animation exists. When the swim
# animation gets built, flip this to True: deep water becomes swimmable
# (slow, with the swim animation) instead of blocking, and the per-step
# "deep" flags already flowing to the client light up the animation hook
# in the renderer. Nothing else needs to change.
SWIM_UNLOCKED = False


def _tile_solid(tx, ty):
    tid = world.data[ty][tx]
    tile = assets.tiles.get(tid)
    base = bool(tile and tile.get("properties", {}).get("solid"))
    # v5.35: Phase 2 — per-tile-type collision trait. "walkable" opens the
    # tile (a hidden door in a wall); "solid" closes it. "default"/missing
    # keeps the tile's own preset flag. Resolution: type trait > global.
    # (Per-instance overrides ride on walkers — see patrol ghost legs.)
    c = _tile_traits.get(str(tid), {}).get("collision")
    if c == "walkable":
        return False
    if c == "solid":
        return True
    return base


def _walkable(tx, ty):
    if not (0 <= tx < world.width and 0 <= ty < world.height):
        return False
    if world.collision_layer[ty][tx]:
        return False
    if _deep_at(tx, ty):
        return SWIM_UNLOCKED  # v3.6: no swim animation yet — deep water blocks
    return not _tile_solid(tx, ty)


def _near_walkable(sx, sy, radius=4):
    """v5.50: nearest walkable tile to (sx, sy), ring by ring — where Melody
    stands when she walks into the dungeon. None when the spawn is walled in."""
    if not isinstance(sx, int) or not isinstance(sy, int):
        return None
    for r in range(1, radius + 1):
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                if max(abs(dx), abs(dy)) != r:
                    continue
                if _walkable(sx + dx, sy + dy):
                    return [sx + dx, sy + dy]
    return None


def _safe_at(tx, ty):
    """Rescue landing rules — where an "I'm stuck" teleport may put the
    hero: standable by the movement rules (_walkable), DRY (no water at
    all, not even a wading tile — the shoreline, not the shallows), and
    not dangerous: no painted hazard cell (the v5.46 hazard layer is
    collision-blocked too, but a rescue never lands on one on purpose)
    and no tile a hazard rule would kill on (see _check_rules)."""
    if not _walkable(tx, ty):
        return False
    if _swim_at(tx, ty) or _deep_at(tx, ty):
        return False
    if world.hazard_layer[ty][tx]:
        return False
    for r in game_rules:
        if (r.get("kind") == "hazard"
                and _tile_at_any_layer(tx, ty) == r.get("tile")):
            return False
    return True


def _near_safe(sx, sy):
    """Nearest safe tile to (sx, sy), ring by ring (Chebyshev) — the
    _near_walkable search aimed at _safe_at and widened to the whole
    map, so a hero dropped in the middle of a big lake still reaches a
    shore. The hero's own cell is never the answer (rings start at 1):
    a hero stuck standing on safe ground is boxed in, and the rescue
    has to take him somewhere else. None when no other safe tile
    exists."""
    if not isinstance(sx, int) or not isinstance(sy, int):
        return None
    if not (0 <= sx < world.width and 0 <= sy < world.height):
        return None
    far = max(sx, world.width - 1 - sx, sy, world.height - 1 - sy)
    for r in range(1, far + 1):
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                if max(abs(dx), abs(dy)) != r:
                    continue
                if _safe_at(sx + dx, sy + dy):
                    return [sx + dx, sy + dy]
    return None


# -- v5.47: patrol validation shared by create + merge (Melody's
# "connect these patrol stops?" suggestion). Same rules, one place.
def _validate_patrol_points(pts_in):
    """-> (pts, error). 2-8 in-bounds walkable stops."""
    try:
        pts = [[int(a), int(b)] for a, b in pts_in]
    except (TypeError, ValueError):
        return None, "bad points"
    if not (2 <= len(pts) <= 8):
        return None, "tap 2-8 stops"
    for x, y in pts:
        if not (0 <= x < world.width and 0 <= y < world.height):
            return None, "stop off the map"
        if not _walkable(x, y):
            return None, "a stop is blocked"
    return pts, None


def _validate_patrol_anchor(tid, ax_in, ay_in):
    """-> (ax, ay, error). The patrol's character must already stand there."""
    try:
        ax, ay = int(ax_in), int(ay_in)
    except (TypeError, ValueError):
        return None, None, "anchor x/y required"
    if not (0 <= ax < world.width and 0 <= ay < world.height):
        return None, None, "anchor off the map"
    if core.obj_tid(world.object_layer[ay][ax]) != tid:
        # v5.0: a patrol never creates its character — the tile must
        # already be standing at the anchor.
        return None, None, "no such character at the anchor — place him first"
    return ax, ay, None


# -- v5.47: Melody ghost-suggestion materializers -----------------------------
# The agent proposes (kind, label, where); the server turns it into concrete
# cells/routes from the LIVE map, because only the server knows the map.
# All pure w.r.t. their inputs except the world/patrol globals they read.
_SUGGEST_MAX_CELLS = 400


# v5.47.1: the animation presets Melody may suggest. Mirrors the client's
# ANIM_PRESETS catalog (editor.html) — the ghost itself applies client-side
# through the same merge path as a manual card tap.
_ANIM_SUGGEST_PRESETS = {
    "alive": "Still Alive", "bounce": "Bounce", "float": "Float",
    "pulse": "Pulse", "shake": "Shake", "magic": "Magic Aura",
    "flight": "Flight", "glide": "Glide", "leap": "Leap",
    "dash": "Battle Dash", "victory": "Victory", "swim": "Swim",
    "run": "Run",
}


def _suggest_animation_target(where_xy):
    """where -> the animatable custom tile under that map cell, or None.

    A ghost needs something to haunt: an object instance whose tile is an
    imported (custom) tile with frames. Anything else and the suggestion
    stays unmaterialized, like a wall ring with no open floor."""
    if not where_xy:
        return None
    try:
        x, y = int(where_xy[0]), int(where_xy[1])
    except (TypeError, ValueError, IndexError):
        return None
    if not (0 <= x < world.width and 0 <= y < world.height):
        return None
    tid = core.obj_tid(world.object_layer[y][x])
    if tid is None:
        return None
    entry, _scope = _find_custom(int(tid))
    if entry is None or not entry.get("frames"):
        return None
    return {"tile_id": int(tid), "tile_name": entry.get("name") or "tile",
            "x": x, "y": y}

def _suggest_open_cell(x, y):
    """A cell the wall-ring may grow around / wall over: walkable, not
    already a wall, and nobody standing on it."""
    if not (0 <= x < world.width and 0 <= y < world.height):
        return False
    if world.collision_layer[y][x]:
        return False
    try:
        tag = world.semantic_layer[y][x]
    except (AttributeError, IndexError):
        tag = None
    if tag == "wall":
        return False
    if core.obj_tid(world.object_layer[y][x]) is not None:
        return False  # never wall over a character
    return True


def _suggest_region(seed_xy=None):
    """Largest open region, or the open region containing seed_xy.
    -> set of (x, y)."""
    w, h = world.width, world.height
    seen = set()

    def flood(sx, sy):
        region = set()
        stack = [(sx, sy)]
        while stack:
            x, y = stack.pop()
            if (x, y) in seen or (x, y) in region:
                continue
            if not _suggest_open_cell(x, y):
                continue
            seen.add((x, y))
            region.add((x, y))
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                stack.append((x + dx, y + dy))
        return region

    if seed_xy:
        sx, sy = seed_xy
        if _suggest_open_cell(sx, sy):
            return flood(sx, sy)
    best = set()
    for y in range(h):
        for x in range(w):
            if (x, y) in seen or not _suggest_open_cell(x, y):
                continue
            region = flood(x, y)
            if len(region) > len(best):
                best = region
    return best


def _suggest_wall_ring(where=None):
    """Cells for a wall ring around the floor region, with a 2-wide door
    gap on the south side. The ring is the region's boundary: open cells
    with at least one neighbor outside the region (off the map, blocked,
    or already a wall). Never adjacent to a character — nobody gets
    walled in. -> list of [x, y] or None (nothing sensible)."""
    region = _suggest_region(where)
    if len(region) < 9:
        return None  # a closet needs no walls
    w, h = world.width, world.height
    ring = set()
    for x, y in region:
        edge, near_char = False, False
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx, ny = x + dx, y + dy
            if not (0 <= nx < w and 0 <= ny < h):
                edge = True
                continue
            if (nx, ny) not in region:
                edge = True
            try:
                if core.obj_tid(world.object_layer[ny][nx]) is not None:
                    near_char = True
            except IndexError:
                pass
        if edge and not near_char:
            ring.add((x, y))
    if not ring or len(ring) > _SUGGEST_MAX_CELLS:
        return None
    # door gap: drop the middle two of the southmost ring row
    south = max(y for _, y in ring)
    row = sorted(x for x, y in ring if y == south)
    if len(row) >= 2:
        mid = len(row) // 2
        for gx in row[mid - 1:mid + 1]:
            ring.discard((gx, south))
    return sorted([x, y] for x, y in ring)


def _suggest_connect_patrols():
    """The two patrols whose endpoints nearly touch.
    -> {keep_id, drop_id, points} or None."""
    pats = [p for p in _patrols
            if isinstance(p.get("points"), list) and len(p["points"]) >= 2]
    if len(pats) < 2:
        return None
    best = None
    for i in range(len(pats)):
        for j in range(i + 1, len(pats)):
            a, b = pats[i], pats[j]
            ends_a = (a["points"][0], a["points"][-1])
            ends_b = (b["points"][0], b["points"][-1])
            for ai, ea in enumerate(ends_a):
                for bi, eb in enumerate(ends_b):
                    d = abs(ea[0] - eb[0]) + abs(ea[1] - eb[1])
                    if best is None or d < best[0]:
                        best = (d, a, b, ai, bi)
    if best is None:
        return None
    _, a, b, ai, bi = best
    pa = a["points"] if ai == 1 else list(reversed(a["points"]))
    pb = b["points"] if bi == 0 else list(reversed(b["points"]))
    # the touching ends become consecutive stops; a truly shared cell
    # appears once, merely-near cells both stay
    combined = pa + (pb[1:] if pb[0] == pa[-1] else pb)
    if len(combined) > 8:
        return None  # patrols cap at 8 stops — no cramped merge
    return {"keep_id": a["id"], "drop_id": b["id"],
            "points": [[int(x), int(y)] for x, y in combined]}


def _melody_suggestion_view_one(user, sug):
    """One agent suggestion, materialized against the live world into ghost
    cells/routes. Called with the caller's vault active (public mode) or the
    ambient world (local).

    v5.53.1: the HUD gates the ghost on status == "pending" and tracks
    freshness by id — the view must carry both (missing since v5.47.0, so
    no ghost ever rendered). Kinds the world can't materialize come back
    as unmaterializable instead of None, so the player gets a card with a
    Dismiss instead of a phantom approval that blocks everything.
    v5.54: split from the old single-view so the whole queue materializes."""
    kind = sug.get("kind")
    label = sug.get("label") or ""
    base = {"kind": kind, "label": label,
            "status": sug.get("status") or "pending",
            # v5.54: unique ids (pre-queue entries fall back to created)
            "id": sug.get("id") or sug.get("created") or 0}
    if kind == "wall_ring":
        where = sug.get("where_xy")
        cells = _suggest_wall_ring(tuple(where) if where else None)
        if not cells:
            base["unmaterializable"] = True
            base["reason"] = ("I couldn't find a floor area to ring — "
                              "paint some floor first, or save the map and ask me again.")
            return base
        base.update({"cells": cells, "terrain": "wall"})
        return base
    if kind == "connect_patrols":
        merge = _suggest_connect_patrols()
        if not merge:
            base["unmaterializable"] = True
            base["reason"] = "those patrols don't line up anymore."
            return base
        base.update({"merge": merge})
        return base
    if kind == "animation_preset":
        preset = str(sug.get("preset") or "").strip().lower()
        target = (_suggest_animation_target(sug.get("where_xy"))
                  if preset in _ANIM_SUGGEST_PRESETS else None)
        if not target:
            base["unmaterializable"] = True
            base["reason"] = "I couldn't find that tile to animate."
            return base
        base.update({"preset": preset,
                     "preset_label": _ANIM_SUGGEST_PRESETS[preset],
                     "target": target})
        return base
    # v5.53.1: v5.48 co-build kinds — the HUD renders these itself from the
    # pass-through fields (roomPresetCells / route polyline); the server
    # only forwards them. The view never knew these kinds, so they were
    # phantoms too.
    if kind == "room_draft":
        if sug.get("where_xy"):
            base["where_xy"] = sug["where_xy"]
        base["room"] = sug.get("room") or "dungeon_room"
        return base
    if kind == "patrol_draft":
        if sug.get("points"):
            base["points"] = sug["points"]
        if sug.get("tile_id") is not None:
            base["tile_id"] = sug["tile_id"]
        if sug.get("anchor_xy"):
            base["anchor_xy"] = sug["anchor_xy"]
        return base
    return None


def _melody_suggestion_views(user):
    """Every pending suggestion materialized, oldest first. v5.54 queue."""
    out = []
    for sug in _melody_agent.suggestions_pending_all(SCRIPT_DIR, user):
        v = _melody_suggestion_view_one(user, sug)
        if v:
            out.append(v)
    return out


def _melody_suggestion_view(user):
    """Head of the queue — kept for older clients."""
    views = _melody_suggestion_views(user)
    return views[0] if views else None


def _deep_at(tx, ty):
    """v3.6: True when this tile is deep water — needs the swim animation."""
    tile = assets.tiles.get(world.data[ty][tx])
    return bool(tile and tile.get("properties", {}).get("deep"))


def _swim_at(tx, ty):
    """v3.2: True when this tile is water — walkable, but slow (swim effect)."""
    tile = assets.tiles.get(world.data[ty][tx])
    return bool(tile and tile.get("properties", {}).get("swim"))


def _hero_instances():
    """v5.29: every placed instance flagged as a hero, in scan order.
    The first one is the PC — the one the player walks."""
    out = []
    for y in range(world.height):
        for x in range(world.width):
            cell = world.object_layer[y][x]
            if core.obj_hero(cell):
                tid = core.obj_tid(cell)
                out.append({"x": x, "y": y, "tid": tid,
                            "name": object_names.get(_name_key(x, y)),
                            "size": core.obj_size(cell)})
    return out


def _find_spawn():
    # v4.9: the crowned hero starts where he stands — the selected PC's
    # placed instance is the spawn point, so "set as hero" puts YOU there.
    # v5.29: spawn priority — per-instance hero flags first (first flag =
    # the PC), then the hero_tiles designation list (first designated hero
    # with a placed, walkable instance; the player's pick is never
    # overridden), then the legacy hero_tile for older maps, then center.
    for h in _hero_instances():
        if _walkable(h["x"], h["y"]) and not _swim_at(h["x"], h["y"]):
            return h["x"], h["y"]
    for ht in rules.get("hero_tiles") or []:
        for y in range(world.height):
            for x in range(world.width):
                if (core.obj_tid(world.object_layer[y][x]) == ht
                        and _walkable(x, y) and not _swim_at(x, y)):
                    return x, y
    ht = rules.get("hero_tile")
    if ht is not None:
        for y in range(world.height):
            for x in range(world.width):
                if (core.obj_tid(world.object_layer[y][x]) == ht
                        and _walkable(x, y) and not _swim_at(x, y)):
                    return x, y
    cx, cy = world.width // 2, world.height // 2
    if _walkable(cx, cy) and not _swim_at(cx, cy):
        return cx, cy
    for r in range(1, max(world.width, world.height)):
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                if max(abs(dx), abs(dy)) != r:
                    continue
                x, y = cx + dx, cy + dy
                if _walkable(x, y) and not _swim_at(x, y):
                    return x, y
    return 0, 0


def _visibility_grid(wrld, vx, vy):
    """v5.41: fog-of-war sight grid. Full-map line_of_sight is ~13s at
    500x500 (measured), so maps wider than 80 only see within SIGHT_RADIUS
    of the viewer — outside the radius reads as dark (honest fog).
    Smaller maps keep the old see-everything behavior."""
    big = max(wrld.width, wrld.height) > 80
    r = SIGHT_RADIUS if big else max(wrld.width, wrld.height)
    x0, x1 = max(0, vx - r), min(wrld.width, vx + r + 1)
    y0, y1 = max(0, vy - r), min(wrld.height, vy + r + 1)
    return [[(x0 <= x < x1 and y0 <= y < y1
              and core.line_of_sight(wrld, vx, vy, x, y))
             for x in range(wrld.width)] for y in range(wrld.height)]


def _near_water(x, y, r=14):
    """Nearest swimmable water cell to (x, y) within r, or None."""
    best = None
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            tx, ty = x + dx, y + dy
            if not (0 <= tx < world.width and 0 <= ty < world.height):
                continue
            if not _swim_at(tx, ty) or _deep_at(tx, ty) or not _walkable(tx, ty):
                continue
            d = dx * dx + dy * dy
            if best is None or d < best[0]:
                best = (d, [tx, ty])
    return best[1] if best else None


# -- §13.1 teleport shrines (stage 3). Star Beacon is the Origin (the spawn);
# the seven travel shrines each sit in the biome they resemble, on a flat
# walkable clearing reachable on foot from Origin, in seven different areas.
SHRINE_AREA_TILES = 100
SHRINE_DEFS = [
    {"id": "star_beacon", "name": "Star Beacon", "icon": "\u2b50", "origin": True, "words": ()},
    {"id": "frost_reaper", "name": "Frost Reaper", "icon": "\u2744\ufe0f",
     "words": ("snow", "ice", "frost", "arctic", "frozen")},
    {"id": "stone_warlord", "name": "Ram-Horned Stone Warlord", "icon": "\U0001f40f",
     "words": ("mountain", "rock", "stone", "cliff", "boulder")},
    {"id": "void_obelisk", "name": "Void Obelisk", "icon": "\U0001f573\ufe0f",
     "words": ("dungeon", "cave", "void", "obsidian")},
    {"id": "tide_mermaid", "name": "Tide Mermaid", "icon": "\U0001f9dc", "words": (), "shore": True},
    {"id": "sun_falcon", "name": "Sun Falcon", "icon": "\U0001f985",
     "words": ("desert", "sand", "dune")},
    {"id": "forest_guardian", "name": "Forest Guardian", "icon": "\U0001f332",
     "words": ("forest", "tree", "moss", "leaf")},
    {"id": "wind_pillar", "name": "Wind Pillar", "icon": "\U0001f32c\ufe0f",
     "words": ("grass", "hill", "plateau", "meadow")},
]
_shrine_cache = {"key": None, "plan": None}


def _shrine_min_spacing():
    """Lloyd: no closer than one in-game day of walking. A day of walking is
    far larger than any map, so the rule is clamped to what the map can hold:
    a third of the map diagonal (and never below 8 tiles)."""
    diag = (world.width ** 2 + world.height ** 2) ** 0.5
    return max(8.0, diag / 3.0)


def _shrine_name_at(tx, ty):
    tile = assets.tiles.get(world.data[ty][tx]) or {}
    return str(tile.get("name", "")).lower()


def _shrine_clear(tx, ty, r=None):
    """Flat clearing: a (2r+1)^2 block of walkable dry ground."""
    if r is None:
        r = 2 if min(world.width, world.height) >= 60 else 1
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            x, y = tx + dx, ty + dy
            if not (0 <= x < world.width and 0 <= y < world.height):
                return False
            if not _walkable(x, y) or _swim_at(x, y):
                return False
    return True


def _shrine_reach(sx, sy):
    """Flood fill over dry walkable ground from Origin."""
    seen = {(sx, sy)}
    stack = [(sx, sy)]
    while stack:
        x, y = stack.pop()
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx, ny = x + dx, y + dy
            if (nx, ny) in seen or not (0 <= nx < world.width and 0 <= ny < world.height):
                continue
            if _walkable(nx, ny) and not _swim_at(nx, ny):
                seen.add((nx, ny))
                stack.append((nx, ny))
    return seen


def _shrine_fits(d, tx, ty):
    if d.get("shore"):
        for dx, dy in ((3, 0), (-3, 0), (0, 3), (0, -3)):
            x, y = tx + dx, ty + dy
            if 0 <= x < world.width and 0 <= y < world.height and _swim_at(x, y):
                return True
        return False
    nm = _shrine_name_at(tx, ty)
    return any(w in nm for w in d["words"])


def _shrine_plan():
    """Designer-fixed, deterministic placement for the current map."""
    ox, oy = _find_spawn()
    key = (world.width, world.height, ox, oy, hash(tuple(map(tuple, world.data))) if world.width * world.height <= 90000 else id(world.data))
    if _shrine_cache["key"] == key:
        return _shrine_cache["plan"]
    reach = _shrine_reach(ox, oy)
    step = 1 if world.width * world.height <= 40000 else 3
    spacing = _shrine_min_spacing()
    placed = [{"id": "star_beacon", "name": "Star Beacon", "icon": SHRINE_DEFS[0]["icon"],
               "x": ox, "y": oy, "origin": True, "biome_ok": True}]
    used_areas = {((ox - world.width // 2) // SHRINE_AREA_TILES, (oy - world.height // 2) // SHRINE_AREA_TILES)}
    clear_cache = {}

    def clear(x, y):
        k = (x, y)
        if k not in clear_cache:
            clear_cache[k] = (x, y) in reach and _shrine_clear(x, y)
        return clear_cache[k]

    cells = [(x, y) for y in range(6, world.height - 6, step) for x in range(6, world.width - 6, step)]
    for d in SHRINE_DEFS[1:]:
        best = None
        for relax in (0, 1, 2):
            for (x, y) in cells:
                if not clear(x, y):
                    continue
                if relax < 2 and not _shrine_fits(d, x, y):
                    continue
                area = ((x - world.width // 2) // SHRINE_AREA_TILES, (y - world.height // 2) // SHRINE_AREA_TILES)
                if relax == 0 and area in used_areas:
                    continue
                dmin = min(((x - p["x"]) ** 2 + (y - p["y"]) ** 2) ** 0.5 for p in placed)
                if relax < 2 and dmin < spacing and relax == 0:
                    continue
                # prefer the most distant candidate (spread), tie-break by position
                score = (dmin, -y, -x)
                if best is None or score > best[0]:
                    best = (score, x, y, area, relax == 0)
            if best:
                break
        if best:
            _, x, y, area, ok = best
            used_areas.add(area)
            placed.append({"id": d["id"], "name": d["name"], "icon": d["icon"], "x": x, "y": y,
                           "origin": False, "biome_ok": bool(ok)})
    plan = {"shrines": placed, "spacing": round(spacing, 1), "buffer": 2,
            "area_tiles": SHRINE_AREA_TILES}
    _shrine_cache["key"], _shrine_cache["plan"] = key, plan
    return plan


def _find_path(sx, sy, tx, ty, ghost=False):
    """v3.2: Dijkstra over walkable tiles — water costs 4x (swim), so the hero
    walks around it when a dry route exists and swims only when it must.
    v3.6: deep water is unwalkable until SWIM_UNLOCKED flips; then it costs
    4x like shallow water and its steps are flagged deep for the client.
    v3.7: ghost (builder noclip rule) walks straight through everything.
    v5.10: climbing costs +1 per height level gained; a step up more than one
    level is a cliff — unpathable (unless ghost).
    Returns ([(x,y), ...] excluding the start, [swim?, ...], [deep?, ...])."""
    def _ok(x, y):
        return (0 <= x < world.width and 0 <= y < world.height
                and (ghost or _walkable(x, y)))
    if (sx, sy) == (tx, ty) or not _ok(tx, ty):
        return [], [], []
    SWIM_COST = 4
    dist = {(sx, sy): 0}
    prev = {(sx, sy): None}
    pq = [(0, sx, sy)]
    hg = core.height_grid(world)  # v5.10: per-cell heights for climb costs
    visits = 0  # v5.41: bound the search — a walled-off target on a 500x500
    while pq:   # map would otherwise explore all 250k cells per leg
        d, x, y = heapq.heappop(pq)
        visits += 1
        if visits > PATHFIND_VISIT_CAP:
            return [], [], []  # too far to matter — no sane patrol walks this
        if d != dist[(x, y)]:
            continue
        if (x, y) == (tx, ty):
            break
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if not _ok(nx, ny):
                continue
            if ghost:
                nd = d + 1
            else:
                dh = hg[ny][nx] - hg[y][x]
                if dh > 1:
                    continue  # cliff — can't climb it in one step
                step = SWIM_COST if (_swim_at(nx, ny) or _deep_at(nx, ny)) else 1
                nd = d + step + max(0, dh)
            if nd < dist.get((nx, ny), float("inf")):
                dist[(nx, ny)] = nd
                prev[(nx, ny)] = (x, y)
                heapq.heappush(pq, (nd, nx, ny))
    if (tx, ty) not in prev:
        return [], [], []
    path = [(tx, ty)]
    while path[-1] != (sx, sy):
        p = prev.get(path[-1])
        if p is None:
            return [], [], []
        path.append(p)
    path.reverse()
    steps = path[1:]
    return (steps,
            [_swim_at(x, y) for x, y in steps],
            [_deep_at(x, y) for x, y in steps])


# ---- autosave state ----------------------------------------------------------
_save_state = {"dirty": False, "last": None, "dirty_changes": 0}


def _mark_dirty():
    _save_state["dirty"] = True
    _save_state["dirty_changes"] = _save_state.get("dirty_changes", 0) + 1
    _bump_grid_rev()  # v5.42.1: every mutation funnels through here


def _autosave_name(name):
    """v6.5: the per-map autosave file — autosave_<map>.json, same vault
    dir as the map itself. One dedicated autosave JSON per map."""
    return "autosave_" + os.path.basename(name or DEFAULT_SAVE)


def _prefer_autosave(name):
    """v6.5: the autosave name when its file exists and is newer than the
    main save (or the main save is gone — the autosave is all we have).
    None otherwise, so loads keep the manual save."""
    auto_name = _autosave_name(name)
    auto = _vpath(auto_name)
    if not os.path.isfile(auto):
        return None
    main = _vpath(name)
    if not os.path.isfile(main):
        return auto_name
    try:
        if os.path.getmtime(auto) > os.path.getmtime(main):
            return auto_name
    except OSError:
        return None
    return None


def _save_now(name=None):
    # v6.5: no name = autosave the open map to its own per-map file.
    # Manual saves always pass the map's name explicitly.
    if name is None:
        name = _autosave_name(_current_map)
    p = _vpath(name)
    if world.save(p, schema=SCHEMA_VERSION):  # v5.16: stamp the data schema
        _save_state["dirty"] = False
        _save_state["dirty_changes"] = 0  # v6.4.15 (#5): a save — manual or autosave — clears the count
        _save_state["last"] = time.strftime("%H:%M:%S")
        _save_rules(name)  # v3.7: rules ride alongside the map
        _save_portals(name)  # v5.29: portal links ride alongside the map
        _checkpoint_save()  # v5.21.x: checkpoint rides alongside the save
        _birth_save(name)  # v5.51: the birth log rides alongside the map
        return True
    return False


# ---- v5.16: exports, bundles -----------------------------------------------
# (entitlement helpers live near the schema block, above — pack discovery
# runs at import time and needs them early)


def _export_map_doc(name):
    """Load a saved map file for export. Dict or None.

    v6.4.22 (#17): the layer shapes are proven here, so a damaged
    file answers None (a plain refusal at every export endpoint)
    instead of raising halfway through a bundle build."""
    try:
        m = json.load(open(_vpath(name)))
        if not isinstance(m, dict):
            return None
        w, h = m["width"], m["height"]
        if isinstance(w, bool) or isinstance(h, bool):
            return None
        w, h = int(w), int(h)
        if not (1 <= w <= GROW_MAX and 1 <= h <= GROW_MAX):
            return None
        tiles = m["tiles"]
        if not isinstance(tiles, list) or len(tiles) != h:
            return None
        for row in tiles:
            if not isinstance(row, list) or len(row) != w:
                return None
        for key in ("objects", "collision"):
            grid = m.get(key)
            if grid is None:
                continue
            if not isinstance(grid, list) or len(grid) != h:
                return None
            for row in grid:
                if not isinstance(row, list) or len(row) != w:
                    return None
        return {"name": name, "w": w, "h": h,
                "tiles": tiles, "objects": m.get("objects"),
                "collision": m.get("collision")}
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _export_used_tiles(doc):
    """Tile ids used by the map, first-seen order — the gid authority."""
    used = []
    for layer in (doc["tiles"], doc.get("objects") or []):
        for row in layer:
            for t in row:
                if t and t not in used:
                    used.append(t)
    return used


def _export_preflight(name, target):
    """Check the active map and report export blockers/warnings with sources."""
    blockers, warnings, sources = [], [], {}
    name = _safe_name(name)
    if target not in ("png", "tiled", "bundle"):
        return {"ok": False, "blockers": [{"message": "Unknown export type."}],
                "warnings": [], "sources": []}
    if not name:
        blockers.append({"message": "Choose a world before exporting it."})
        return {"ok": False, "map": name, "blockers": blockers,
                "warnings": warnings, "sources": []}
    if _bad_map_name(name) or _is_variant_file(name) or name in _NON_MAPS:
        blockers.append({"message": "That file is not a world that can be exported."})
        return {"ok": False, "map": name, "blockers": blockers,
                "warnings": warnings, "sources": []}
    # v6.4.22 (#17): exporting a world that is not open reads its
    # saved file only. The open world's unsaved edits say nothing
    # about that file, so the dirty check applies only when the
    # export target IS the open world.
    is_open = (name == _current_map)
    if is_open and _save_state.get("dirty"):
        blockers.append({"message": "Save the latest edits before exporting."})
    doc = _export_map_doc(name)
    if not doc:
        blockers.append({"message": "The saved map file could not be read."})
        return {"ok": False, "map": name, "blockers": blockers,
                "warnings": warnings, "sources": []}
    if target == "png" and not core.PIL_AVAILABLE:
        blockers.append({"message": "PNG export needs Pillow image support, which is unavailable in this install."})
    # v6.4.22 (#17): size/tile comparisons against the live world
    # only mean something for the open world. A non-open world is
    # checked against its own saved file (shape proven by
    # _export_map_doc, tile art checked below).
    if is_open and (doc["w"] != world.width or doc["h"] != world.height):
        blockers.append({"message": "Saved map dimensions do not match the open world. Save again, then retry."})
    if is_open and (
            doc.get("tiles") != world.data
            or (doc.get("objects") is not None
                and doc.get("objects") != world.object_layer)
            or (doc.get("collision") is not None
                and doc.get("collision") != world.collision_layer)):
        blockers.append({"message": "The saved file does not match the open world yet. Save again, then retry."})

    try:
        for issue in (_validate_map() if is_open else []):
            item = {"message": str(issue.get("msg", "Map validation reported an issue."))}
            if issue.get("kind") in ("bad_layers", "bad_tile"):
                blockers.append(item)
            else:
                warnings.append(item)
    except Exception as exc:
        blockers.append({"message": "Map validation could not complete (" +
                        type(exc).__name__ + ")."})

    try:
        used = _export_used_tiles(doc)
    except (KeyError, TypeError):
        blockers.append({"message": "The saved map has malformed tile layers."})
        return {"ok": False, "map": name, "blockers": blockers,
                "warnings": warnings, "sources": []}
    missing = []
    custom_sources = set()
    for raw_tid in used:
        try:
            tid = int(raw_tid)
        except (TypeError, ValueError):
            missing.append(str(raw_tid))
            continue
        tile = assets.tiles.get(tid)
        if tile is None:
            missing.append(str(raw_tid))
            continue
        ttype = tile.get("type")
        if ttype != "color" and not (tile.get("frames") or tile.get("image")):
            missing.append(str(raw_tid))
            continue

        entry, _scope = _find_custom(tid)
        if entry is not None:
            pack = str(entry.get("pack") or "").strip()
            if _scope == "local" and pack not in ("starter", "utumno"):
                custom_sources.add(pack or "Imported tile art")
            declared = str(entry.get("_pack_license") or "").strip()
            if pack in ("starter", "utumno"):
                key = "cc0:" + pack
                sources.setdefault(key, {"name": pack, "license": "CC0",
                                         "status": "known", "tiles": 0})
            elif declared:
                key = "declared:" + (pack or "pack")
                sources.setdefault(key, {"name": pack or "Installed pack",
                                         "license": declared,
                                         "status": "declared", "tiles": 0})
            else:
                key = "unknown:" + (pack or "custom-import")
                sources.setdefault(key, {"name": pack or "Imported tile art",
                                         "license": "Not recorded",
                                         "status": "unknown", "tiles": 0})
            sources[key]["tiles"] += 1
        elif ttype == "color":
            continue  # generated solid-color tiles have no external art
        else:
            key = "unknown:imported-sprites"
            label = ("Imported sprite art" if tile.get("filepaths")
                     else "Untracked tile art")
            sources.setdefault(key, {"name": label, "license": "Not recorded",
                                     "status": "unknown", "tiles": 0})
            sources[key]["tiles"] += 1
    if missing:
        sample = ", ".join(missing[:8])
        suffix = " and more" if len(missing) > 8 else ""
        blockers.append({"message": f"{len(missing)} used tile(s) are missing art or definitions: {sample}{suffix}."})

    for source in sources.values():
        if source["status"] == "unknown":
            warnings.append({"message": f"{source['name']}: rights are not recorded for {source['tiles']} used tile(s). Verify the license before sharing or commercial use."})
        elif source["status"] == "declared":
            warnings.append({"message": f"{source['name']} declares ‘{source['license']}’; confirm it permits your intended redistribution."})
    if target == "tiled":
        warnings.append({"message": "This download is Tiled JSON only; the companion tileset PNG is included in a Crumbs bundle. Tiled JSON also omits Crumbs collision, rules, missions, and other sidecars."})
    if target == "bundle":
        if custom_sources:
            names = ", ".join(sorted(custom_sources)[:4])
            warnings.append({"message": f"This bundle does not install custom tile art ({names}); recipients need the same art pack installed."})
        if not core.PIL_AVAILABLE and used:
            warnings.append({"message": "Pillow is unavailable, so the bundle will not contain its generated tileset image."})
        base = name[:-5] if name.endswith(".json") else name
        for ext in _BUNDLE_EXTS:
            side_path = _vpath(base + ext)
            if not os.path.isfile(side_path):
                continue
            try:
                if os.path.getsize(side_path) > MAX_JSON_BYTES:
                    raise ValueError("sidecar is too large")
                with open(side_path, encoding="utf-8") as f:
                    side = json.load(f)
                migrated = _migrate_sidecar(ext, side)
                if not isinstance(migrated, dict) or migrated.get("error"):
                    raise ValueError("unsupported sidecar schema")
            except (OSError, ValueError, TypeError):
                warnings.append({"message": f"The {ext.lstrip('.')} sidecar could not be included in the bundle."})

    return {"ok": not blockers, "map": name, "target": target,
            "dimensions": [doc["w"], doc["h"]], "used_tiles": len(used),
            "blockers": blockers, "warnings": warnings,
            "sources": list(sources.values())}


def _tiled_doc(name, doc, used):
    """Tiled (mapeditor.org) JSON. gid = index+1 over used tiles; the
    companion crumbs-tileset.png (8 columns of 32px) carries the art."""
    w, h = doc["w"], doc["h"]
    gid = {t: i + 1 for i, t in enumerate(used)}
    data = [gid.get(t, 0) for row in doc["tiles"] for t in row]
    objs, oid = [], 1
    for y, row in enumerate(doc.get("objects") or []):
        for x, t in enumerate(row):
            if t:
                objs.append({"gid": gid[t], "height": 32, "id": oid,
                             "name": str(t), "type": "", "visible": True,
                             "width": 32, "x": x * 32, "y": (y + 1) * 32})
                oid += 1
    cols = 8
    rows = max(1, (len(used) + cols - 1) // cols)
    base = name[:-5] if name.endswith(".json") else name
    return {
        "compressionlevel": -1, "height": h, "infinite": False,
        "layers": [
            {"data": data, "height": h, "id": 1, "name": "tiles",
             "opacity": 1, "type": "tilelayer", "visible": True,
             "width": w, "x": 0, "y": 0},
            {"draworder": "index", "id": 2, "name": "objects",
             "objects": objs, "opacity": 1, "type": "objectgroup",
             "visible": True, "x": 0, "y": 0}],
        "nextlayerid": 3, "nextobjectid": oid,
        "orientation": "orthogonal", "renderorder": "right-down",
        "tiledversion": "1.10.2", "tileheight": 32, "tilewidth": 32,
        "tilesets": [{"columns": cols, "firstgid": 1,
                      "image": "crumbs-tileset.png",
                      "imageheight": rows * 32, "imagewidth": cols * 32,
                      "margin": 0, "name": "crumbs", "spacing": 0,
                      "tilecount": len(used), "tileheight": 32,
                      "tilewidth": 32, "type": "tileset"}],
        "type": "map", "version": "1.10", "width": w,
        "editorsettings": {"export": {"target": base + ".tiled.json"}},
    }


def _tileset_png_bytes(used):
    """Render the used tiles into the 8-column strip the Tiled export names."""
    if not core.PIL_AVAILABLE or not used:
        return None
    cols = 8
    rows = (len(used) + cols - 1) // cols
    img = core.Image.new("RGBA", (cols * 32, rows * 32), (0, 0, 0, 0))
    for i, tid in enumerate(used):
        th = assets.get_thumbnail(tid, size=32)
        if th is None:
            continue
        img.paste(th.convert("RGBA"), ((i % cols) * 32, (i // cols) * 32))
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


_BUNDLE_EXTS = (".rules.json", ".traits.json", ".names.json",
                ".missions.json", ".items.json", ".npcs.json",
                ".gear.json", ".slots.json",
                ".portals.json")  # v5.16: gear rides the bundle; v5.29: portals too


def _build_bundle(name):
    """Shareable .crumbs.zip: native map + sidecars + Tiled JSON + tileset
    + manifest (app version + schema stamp). Returns (bytes, filename)."""
    doc = _export_map_doc(name)
    if not doc:
        return None, None
    base = name[:-5] if name.endswith(".json") else name
    used = _export_used_tiles(doc)
    manifest = {"app": "crumbs-hud", "app_version": APP_VERSION,
                "schema": SCHEMA_VERSION, "map": name,
                "exported_at": datetime.now(timezone.utc).isoformat(),
                "tiles_used": len(used), "sidecars": []}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(base + ".json", json.dumps(
            {"version": "3.0", "schema": SCHEMA_VERSION, "width": doc["w"],
             "height": doc["h"], "tiles": doc["tiles"],
             "objects": doc["objects"], "collision": doc["collision"]}))
        for ext in _BUNDLE_EXTS:
            fn = base + ext
            p = _vpath(fn)
            if not os.path.isfile(p):
                continue
            try:
                side = _migrate_sidecar(ext, json.load(open(p)))
                if isinstance(side, dict) and side.get("error"):
                    continue
                zf.writestr(fn, json.dumps(side))
                manifest["sidecars"].append(fn)
            except (OSError, ValueError):
                continue
        zf.writestr(base + ".tiled.json",
                    json.dumps(_tiled_doc(name, doc, used)))
        tset = _tileset_png_bytes(used)
        if tset:
            zf.writestr("crumbs-tileset.png", tset)
        zf.writestr("manifest.json", json.dumps(manifest, indent=2))
    return buf.getvalue(), base + ".crumbs.zip"


def _import_bundle(raw, want_name):
    """Validate + install a .crumbs.zip. Never overwrites: lands on a fresh
    unique name. Returns (ok, payload) — payload is the result dict or an
    error string."""
    if len(raw) > MAX_BUNDLE_BYTES:
        return False, "bundle too large"
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw))
        infos = zf.infolist()
        if len(infos) > MAX_BUNDLE_ENTRIES:
            return False, "bundle has too many files"
        names = [info.filename for info in infos]
        if len(names) != len(set(names)):
            return False, "bundle contains duplicate filenames"
        total_size = sum(info.file_size for info in infos)
        if total_size > MAX_BUNDLE_EXPANDED_BYTES:
            return False, "bundle expands beyond the size limit"
        if any(info.file_size > MAX_BUNDLE_EXPANDED_BYTES for info in infos):
            return False, "bundle entry exceeds the size limit"
        manifest_info = zf.getinfo("manifest.json")
        if manifest_info.file_size > MAX_BUNDLE_MANIFEST_BYTES:
            return False, "bundle manifest is too large"
        manifest = json.loads(zf.read(manifest_info))
    except Exception as e:
        return False, f"not a crumbs bundle: {e}"
    if not isinstance(manifest, dict):
        return False, "bundle manifest must be a JSON object"
    if manifest.get("app") != "crumbs-hud":
        return False, "not a crumbs bundle"
    mschema = manifest.get("schema", 0)
    if isinstance(mschema, bool) or not isinstance(mschema, int) or mschema < 0:
        return False, "bundle schema is invalid"
    if mschema > SCHEMA_VERSION:
        return False, (f"bundle needs newer Crumbs "
                       f"(bundle schema {mschema}, this app reads "
                       f"{SCHEMA_VERSION}) — update the app first")
    src_map = manifest.get("map") or "map.json"
    if (not isinstance(src_map, str) or not src_map.endswith(".json")
            or os.path.basename(src_map) != src_map or src_map in ("", ".json")):
        return False, "bundle map filename is invalid"
    src_base = src_map[:-5]
    want = _safe_name(want_name) or (src_base + ".json")
    base = want[:-5] if want.endswith(".json") else want
    base = re.sub(r"[^A-Za-z0-9_-]+", "-", base).strip("-") or "imported"
    candidate, i = base + ".json", 2
    while os.path.exists(_vpath(candidate)):
        candidate, i = f"{base}-{i}.json", i + 1
    dst_base = candidate[:-5]
    allowed = {src_base + ".json"} | {src_base + e for e in _BUNDLE_EXTS}
    staged = {}
    try:
        for arc in names:
            if arc in ("manifest.json",) or arc.endswith(".tiled.json") \
                    or arc == "crumbs-tileset.png":
                continue
            if arc not in allowed:
                continue  # never write anything unexpected
            data = json.loads(zf.read(arc))  # must be valid JSON
            data = _migrate_sidecar(arc, data)
            if isinstance(data, dict) and data.get("error"):
                continue
            out = (dst_base + arc[len(src_base):]
                   if arc != src_base + ".json" else candidate)
            if not isinstance(data, dict):
                return False, f"bundle entry {arc} must be a JSON object"
            staged[out] = data
    except Exception as e:
        return False, f"bundle unreadable: {e}"
    if candidate not in staged:
        return False, "bundle has no map"
    wrote = []
    try:
        # Names are unique, but recheck immediately before installation.
        if any(os.path.exists(_vpath(out)) for out in staged):
            return False, "an import with that name already exists; retry"
        for out, data in staged.items():
            target = _vpath(out)
            tmp = target + ".import-tmp-" + secrets.token_hex(6)
            try:
                with open(tmp, "x", encoding="utf-8") as f:
                    json.dump(data, f)
                # Hard-link creation is atomic and fails if another process
                # created the destination after the collision check. Unlike
                # os.replace(), it can never overwrite that file.
                os.link(tmp, target)
                wrote.append(out)
            finally:
                if os.path.exists(tmp):
                    os.unlink(tmp)
    except FileExistsError:
        for out in wrote:
            try:
                os.unlink(_vpath(out))
            except OSError:
                pass
        return False, "an import with that name already exists; retry"
    except Exception as e:
        for out in wrote:
            try:
                os.unlink(_vpath(out))
            except OSError:
                pass
        return False, f"bundle install failed: {e}"
    _log_event(f"imported bundle as {candidate}"
               + (" (migrated)" if mschema < SCHEMA_VERSION else ""))
    return True, {"file": candidate, "sidecars": [w for w in wrote
                                                 if w != candidate],
                  "migrated": mschema < SCHEMA_VERSION}


def _restore_backup(name):
    """Copy <name>.backup over <name>; refresh live state when the file
    belongs to the current map. Returns (ok, message)."""
    p = _vpath(name)
    src = p + ".backup"
    if not os.path.isfile(src):
        return False, "no backup for that file"
    try:
        if os.path.isfile(p):
            # v5.16: the thing being replaced gets its own snapshot first —
            # a restore is always undoable.
            stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
            shutil.copy2(p, f"{p}.pre-restore-{stamp}")
        shutil.copy2(src, p)
    except OSError as e:
        return False, str(e)
    cur = _current_map or ""
    cb = cur[:-5] if cur.endswith(".json") else cur
    nb = name[:-5] if name.endswith(".json") else name
    if nb == cb:
        if name == cur or name.endswith(".json"):
            # the live map itself — reload everything like /api/load
            history.undo_stack.clear()
            history.redo_stack.clear()
            _save_state["dirty_changes"] = 0  # v6.4.15 (#5): restored map, fresh count
            world.load(p)
            _load_rules(name)
            _load_traits(name)
            _load_names(name)
            _load_missions(name)
            _load_items(name)
            _load_npcs(name)
            _mission_reconcile_patrols()
        else:
            for ext, loader in ((".rules.json", _load_rules),
                                (".traits.json", _load_traits),
                                (".names.json", _load_names),
                                (".missions.json", _load_missions),
                                (".items.json", _load_items),
                                (".npcs.json", _load_npcs),
                                (".portals.json", _load_portals),  # v5.29
                                (".gear.json", _load_gear)):
                if name == cb + ext:
                    loader(_current_map)
                    break
    _log_event(f"restored {name} from backup")
    return True, "restored"


def _autosave_loop():
    while True:
        time.sleep(30)
        # v5.27: in public mode the vault lock keeps the autosaver from
        # racing a request's globals. Only the active vault is watched —
        # switching vaults already saved the dirty ones on the way out.
        if PUBLIC_MODE:
            with _vault_lock:
                if _save_state["dirty"] and _save_now():
                    print(f"[hud] autosaved {_autosave_name(_current_map)} at {_save_state['last']}")
        elif _save_state["dirty"] and _save_now():
            print(f"[hud] autosaved {_autosave_name(_current_map)} at {_save_state['last']}")


def _grid(layer):
    if layer == "objects":
        return world.object_layer
    if layer == "collision":
        return world.collision_layer
    # v5.46: semantic painting's tag + hazard grids
    if layer == "semantic":
        return world.semantic_layer
    if layer == "hazard":
        return world.hazard_layer
    return world.data


def _snapshot():
    return ([r[:] for r in world.data],
            [r[:] for r in world.object_layer],
            [r[:] for r in world.collision_layer])


def _paint_value(layer, tile_id, attrs=None):
    if layer == "collision":
        # v3.1: collision is 0 = open, 1 = solid, 2 = locked (both block)
        try:
            v = int(tile_id)
        except (TypeError, ValueError):
            return False
        return v if v in (1, 2) else bool(v)
    if layer == "objects":
        # v5.29: attrs stamp per-instance attributes (size/hero/flavor/
        # interactive/role); a fully-default instance stays the bare int.
        return None if tile_id is None else core.make_obj_cell(int(tile_id),
                                                              attrs)
    return int(tile_id)


def _paint_layer(raw):
    """v5.29: the page's tab names are not layer names — "characters" paints
    onto the objects layer, "colors" onto tiles. Map the aliases so a paint
    request can never 400 (and "poof" the optimistic preview) over a naming
    mismatch. Truly unknown layers still come back None -> 400."""
    if raw in LAYERS:
        return raw
    return _LAYER_ALIASES.get(raw)


def _paint_value_safe(layer, tile_id, attrs=None):
    """_paint_value without the throw — int("banana") used to kill the whole
    connection with an empty reply (and the client retried 3x into the same
    wall). Returns (ok, value).
    v5.29: attrs stamps per-instance attributes on object placement
    (size/hero/flavor/interactive/role); a fully-default instance stays the
    bare int. Non-dict attrs are ignored. Never raises."""
    try:
        v = _paint_value(layer, tile_id)
    except (TypeError, ValueError):
        return False, None
    if layer == "objects" and isinstance(attrs, dict) and v is not None:
        try:
            v = core.make_obj_cell(v, attrs)
        except Exception:
            pass
    return True, v


def _default_value(layer):
    return {"tiles": 0, "objects": None, "collision": False}[layer]


def _map_state():
    # v6.1: consistency guard — world.load()/resize() set the dims before
    # the grids, and this server is threaded, so a poll landing mid-switch
    # could pair the new map's dims with the old map's shorter grids. The
    # client trusted the header and its stroke commit threw on the missing
    # rows, losing the stroke. Advertise the dims of the grids actually
    # being sent, and fit the writable layers to them; the post-switch
    # refresh corrects to the new map a beat later.
    tiles = world.data or []
    gh = len(tiles)
    gw = len(tiles[0]) if gh else world.width

    def _fit(grid, fill):
        rows = [list(r[:gw]) + [fill] * max(0, gw - len(r))
                for r in (grid or [])[:gh] if isinstance(r, list)]
        while len(rows) < gh:
            rows.append([fill] * gw)
        return rows

    return {"width": gw, "height": gh,
            "tiles": tiles, "objects": _fit(world.object_layer, None),
            "collision": _fit(world.collision_layer, False),
            # v5.46: semantic tags + hazard overlay + rule controls
            "semantic": _fit(world.semantic_layer, None),
            "hazard": _fit(world.hazard_layer, False),
            "sem_settings": world.semantic_settings,
            "semantic_seed": _sem_effective_seed()}


# ---- v5.46: semantic painting -------------------------------------------------
def _validate_stroke_cells(cells, world):
    """Shared cell validation for the stroke endpoints — dicts with int x/y
    inside the map, deduplicated, order preserved. Garbage never reaches
    the planners."""
    pts, seen = [], set()
    if not isinstance(cells, list):
        return pts
    for c in cells:
        if not isinstance(c, dict):
            continue
        x, y = c.get("x"), c.get("y")
        if not isinstance(x, int) or not isinstance(y, int):
            continue
        if not (0 <= x < world.width and 0 <= y < world.height):
            continue
        if (x, y) in seen:
            continue
        seen.add((x, y))
        pts.append((x, y))
    return pts


def _semantic_pools():
    """Terrain tile pools from the active shelf: floor/wall/water by preset;
    decor from human-named, non-solid trimmings only (never a chest)."""
    pools = {"floor": [], "wall": [], "water": [], "decor": []}
    for tid in sorted(assets.tiles):
        t = assets.tiles[tid]
        preset = t.get("preset")
        if preset in ("floor", "wall", "water"):
            pools[preset].append(tid)
        elif preset == "decor":
            props = t.get("properties") or {}
            if not props.get("solid"):
                name = (t.get("name") or "").lower()
                if any(k in name for k in core.SEM_DECOR_KEYWORDS):
                    pools["decor"].append(tid)
    return pools


def _semantic_names():
    """v5.46: tile id -> short display name, for the Advanced variant
    selects. Covers every pooled terrain + decor id."""
    names = {}
    for t in ("floor", "wall", "water", "decor"):
        for tid in _semantic_pools()[t]:
            tile = assets.tiles.get(tid) or {}
            names[tid] = tile.get("name") or ("tile " + str(tid))
    return names


def _sem_effective_seed():
    """v5.46: the deterministic dice seed — the rule control wins, then the
    map's own seed, then 0. The client mirrors it for ghost previews."""
    s = world.semantic_settings or {}
    return s.get("seed") or map_meta.get("seed") or 0


def _sem_settings_for_plan():
    s = dict(world.semantic_settings or {})
    s["seed"] = _sem_effective_seed()
    return s


def _sem_defaults_path():
    # v5.50.4: the player's saved look defaults — per vault (per user in
    # public mode), gitignored in local mode, never in the repo.
    return _vpath("semantic_defaults.json")


def _load_sem_defaults():
    try:
        with open(_sem_defaults_path()) as f:
            d = json.load(f)
        return d if isinstance(d, dict) else None
    except Exception:
        return None


def _default_sem_settings():
    # v5.50.4: fresh maps start from the player's saved defaults, not bare
    # "Mixed (auto)". A default tile id must exist in the live pools —
    # library ids are stable across maps, but a deleted tile falls back.
    base = core.sanitize_semantic_settings(None)
    raw = _load_sem_defaults()
    if not raw:
        return base
    merged = dict(base)
    merged.update(core.sanitize_semantic_settings(raw))
    pools = _semantic_pools()
    styles = dict(merged.get("styles") or {})
    for t in ("floor", "wall", "water"):
        v = styles.get(t, "mixed")
        if v != "mixed" and v not in (pools.get(t) or []):
            styles[t] = "mixed"
    merged["styles"] = styles
    return merged


def _echo_changes(changes):
    """v5.46: v5.41-style echo — the client applies these exact cells onto
    its optimistic preview instead of re-downloading the whole map."""
    return [{"x": x, "y": y, "v": nv, "layer": layer}
            for (x, y, layer, nv) in changes]


def _recovery_status():
    """HUD-facing recovery snapshot. Read-only; never raises."""
    if not _recovery_store:
        return {"available": False}
    try:
        hb_age = None
        try:
            with open(_recovery_evidence_paths()["heartbeat"]) as fh:
                hb_age = max(0.0, time.time() - float(json.load(fh).get("ts", 0)))
        except (OSError, ValueError, TypeError, AttributeError):
            pass
        return {"available": True,
                "slots": _recovery_store.slot_info(),
                "journal": _recovery_store.journal_tail(50),
                "report": _recovery_store.read_report(),
                "server_serving": _server_served_first_request,
                "heartbeat_age": hb_age,
                "last_save": _save_state["last"]}
    except Exception as exc:
        return {"available": True, "error": str(exc)[:200]}


def _recovery_brief():
    """v5.22.8: tiny recovery snapshot for the header pill. Never raises."""
    if not _recovery_store:
        return {"available": False}
    try:
        rpt = _recovery_store.read_report()
        risk = (rpt.get("risk") or {}).get("level") if rpt else None
        outcome = (rpt.get("verification") or {}).get("outcome") if rpt else None
        return {"available": True,
                "risk": risk or "?",
                "outcome": outcome or "?",
                "serving": _server_served_first_request}
    except Exception:
        return {"available": True, "risk": "?", "outcome": "?"}


def _melody_system_diagnostics():
    """Bounded, read-only server snapshot for Melody's owner-only tool."""
    return {"version": APP_VERSION,
            "instance": INSTANCE_ID,
            "dirty": bool(_save_state["dirty"]),
            "last_save": _save_state["last"],
            "play_active": bool(play["active"]),
            "melody": _melody_agent.brain_status() if _melody_agent else {},
            "runtime_errors": _runtime_errors(20),
            "recovery": _recovery_status(),
            "recent_events": list(_events)[-40:]}


def _melody_agent_diagnostics(snapshot):
    """Remove raw event text before diagnostics are sent to a brain provider."""
    recovery = snapshot.get("recovery") or {}
    if not isinstance(recovery, dict):
        recovery = {}
    report = recovery.get("report") or {}
    if not isinstance(report, dict):
        report = {}
    risk = report.get("risk") or {}
    if not isinstance(risk, dict):
        risk = {}
    verification = report.get("verification") or {}
    if not isinstance(verification, dict):
        verification = {}
    categories = {}
    melody = snapshot.get("melody") or {}
    if not isinstance(melody, dict):
        melody = {}
    for event in snapshot.get("recent_events") or []:
        if not isinstance(event, dict):
            continue
        msg = str(event.get("msg", "")).lower()
        if not any(word in msg for word in
                   ("error", "failed", "corrupt", "missing", "invalid",
                    "recovery", "quarantined", "unavailable", "refused")):
            continue
        if "sidecar" in msg:
            category = "map-sidecar warning"
        elif any(word in msg for word in ("save", "backup", "recovery", "corrupt")):
            category = "save/recovery warning"
        elif any(word in msg for word in ("asset", "thumbnail", "sprite", "missing")):
            category = "asset warning"
        else:
            category = "server warning"
        categories[category] = categories.get(category, 0) + 1
    return {"version": snapshot.get("version"),
            "dirty": snapshot.get("dirty"),
            "last_save": snapshot.get("last_save"),
            "play_active": snapshot.get("play_active"),
            "recovery": {
                "available": recovery.get("available"),
                "server_serving": recovery.get("server_serving"),
                "heartbeat_age": recovery.get("heartbeat_age"),
                "risk": risk.get("level"),
                "outcome": verification.get("outcome")},
            "melody": {
                "configured": melody.get("configured"),
                "mode": melody.get("mode"),
                "assets": melody.get("assets", {}),
                "issues": melody.get("issues", []),
                "last_call": melody.get("last_call", {})},
            "runtime_errors": [
                {key: row.get(key) for key in
                 ("id", "at", "version", "method", "path", "error_type", "code", "location", "fix")}
                for row in (snapshot.get("runtime_errors") or [])
                if isinstance(row, dict)],
            "recent_event_count": len(snapshot.get("recent_events") or []),
            "recent_issue_categories": categories}


def _recovery_snapshot():
    return {"map": _map_state(), "rules": copy.deepcopy(rules), "current_map": _current_map}


def _checkpoint_save():
    """Write a verified checkpoint after a successful save. Never breaks the save."""
    if not _recovery:
        return
    try:
        rec = _recovery_store.checkpoint(_recovery_snapshot(), label="save", source="crumbs_hud")
        _recovery.healthy(rec.get("id"))
    except Exception as exc:
        _recovery_store.record_event("CHECKPOINT_WRITE_FAILED", error=str(exc)[:300])
        print(f"[recovery] checkpoint write failed: {exc}")


def _primary_save_healthy(name):
    """True when the on-disk save parses and has a sane map shape.

    A checkpoint is a safety net, never the authority: if the primary save
    is healthy it is fresher than any checkpoint by construction, so a
    stale checkpoint must not clobber it in memory at startup.
    """
    name = _safe_name(name) or DEFAULT_SAVE
    if not name.endswith(".json"):
        name += ".json"
    p = _vpath(name)
    try:
        with open(p, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return False
    if not isinstance(data, dict):
        return False
    w, h = data.get("width"), data.get("height")
    if not isinstance(w, int) or not isinstance(h, int) or w <= 0 or h <= 0:
        return False
    for key in ("tiles", "objects", "collision"):
        grid = data.get(key)
        if not isinstance(grid, list) or len(grid) != h:
            return False
        if not all(isinstance(r, list) and len(r) == w for r in grid):
            return False
    return True


def _recovery_evidence_paths():
    """Heartbeat / dirty-flag / clean-marker paths inside .crumbs_recovery/."""
    d = _vpath(".crumbs_recovery")
    return {"heartbeat": os.path.join(d, HEARTBEAT_NAME or "heartbeat.json"),
            "dirty": os.path.join(d, DIRTY_NAME or "dirty.flag"),
            "clean": os.path.join(d, CLEAN_NAME or "clean.shutdown")}


def _heartbeat_loop(stop):
    """Daemon: prove liveness every few seconds. Dies with suspension/crash,
    which is exactly the signal the next startup classifies."""
    paths = _recovery_evidence_paths()
    while not stop.wait(HEARTBEAT_INTERVAL_S):
        try:
            tmp = paths["heartbeat"] + ".tmp"
            with open(tmp, "w") as fh:
                fh.write(json.dumps({"ts": time.time(), "pid": os.getpid()}))
            os.replace(tmp, paths["heartbeat"])
        except Exception:
            pass


def _install_lifecycle_markers():
    """Dirty flag + heartbeat + orderly-shutdown marker. Best effort: a
    failure here must never break startup. Called AFTER _recover_startup()
    has read the previous run's evidence."""
    if not _recovery_store:
        return
    try:
        paths = _recovery_evidence_paths()
        with open(paths["dirty"], "w") as fh:
            fh.write(str(os.getpid()))
        try:
            os.unlink(paths["clean"])
        except OSError:
            pass
        stop = threading.Event()
        threading.Thread(target=_heartbeat_loop, args=(stop,), daemon=True).start()

        def _mark_clean():
            try:
                with open(paths["clean"], "w") as fh:
                    fh.write(str(time.time()))
                os.unlink(paths["dirty"])
            except OSError:
                pass

        atexit.register(_mark_clean)
        import signal as _signal

        def _on_term(signum, frame):
            _mark_clean()
            _signal.signal(signum, _signal.SIG_DFL)
            os.kill(os.getpid(), signum)

        for sig in (_signal.SIGTERM, _signal.SIGINT):
            try:
                _signal.signal(sig, _on_term)
            except (OSError, ValueError):
                pass
    except Exception as exc:
        print(f"[recovery] lifecycle markers unavailable: {exc}")


def _primary_state(name):
    """healthy | corrupt | missing — for classification and risk assessment."""
    name = _safe_name(name) or DEFAULT_SAVE
    if not name.endswith(".json"):
        name += ".json"
    if not os.path.isfile(_vpath(name)):
        return "missing"
    return "healthy" if _primary_save_healthy(name) else "corrupt"


def _checkpoint_slot(checkpoint_id):
    """Which slot (0=newest) holds this checkpoint id, or None. Read-only."""
    if not checkpoint_id or not _recovery_store:
        return None
    try:
        for s in _recovery_store.slot_info():
            rec = s.get("record") or {}
            if rec.get("id") == checkpoint_id:
                return s["slot"]
    except Exception:
        pass
    return None


def _recover_startup():
    """Phase 3B startup: CLASSIFY the last interruption, ASSESS risk, ACT only
    as permitted, VERIFY the result, RECORD a RECOVERY_REPORT. Disk is never
    written except the journal and the last-report snapshot."""
    if not _recovery or classify_interruption is None:
        print("[recovery] startup: recovery core unavailable; normal startup")
        return {"status": "RECOVERY_UNAVAILABLE", "risk": "CRITICAL"}

    # 1. Newest verified checkpoint (existing behavior; journal events kept).
    record, status = _recovery.startup()
    state = record.get("state", {}) if record else {}
    saved = state.get("map", {}) if record else {}

    # 2. Evidence: primary-save state for the file this checkpoint shadows.
    primary_name = (state.get("current_map") or DEFAULT_SAVE) if record else DEFAULT_SAVE
    pstate = _primary_state(primary_name)

    # 3. Classify the previous run's end from heartbeat/shutdown evidence.
    interruption = classify_interruption(_recovery_store, dependencies_ok=True,
                                         primary_state=pstate)

    # 4. Checkpoint finding: which slot won, if any.
    cid, slot, finding = None, None, "NONE"
    if record is not None:
        cid = record.get("id")
        slot = _checkpoint_slot(cid)
        finding = "FALLBACK" if (slot or 0) > 0 else "PASS"

    # 5. Recent history: repeated failures may only RAISE risk, never lower it.
    recent = count_recent_outcomes(_recovery_store)
    failures = recent.get("RECOVERY_FAILED", 0) + recent.get(RECOVERY_UNSAFE, 0)
    paths = _recovery_evidence_paths()
    prior_known = (os.path.isfile(paths["dirty"]) or os.path.isfile(paths["clean"])
                   or os.path.isfile(paths["heartbeat"]) or finding != "NONE")

    # 6. Risk -> permitted actions. Risk decides what is ALLOWED, not just reported.
    dim_mismatch = bool(record) and (saved.get("width") != world.width
                                     or saved.get("height") != world.height)
    risk = assess_risk(interruption=interruption["category"],
                       checkpoint_finding=finding, primary_state=pstate,
                       recent_failures=failures, prior_state_known=prior_known)
    permitted = risk["permitted"]

    # 7. Decide the action. Safety invariants hold regardless of risk level:
    #    a healthy primary is never clobbered; a dimension-mismatched
    #    checkpoint is never forced into the world.
    action, detail, restore_error = "NONE", {}, None
    if "WITHHOLD_ACTION" in permitted:
        action = "WITHHELD"
        detail = {"reason": risk["reason"]}
        print(f"[recovery] action withheld at risk {risk['level']}: {risk['reason']}")
    elif pstate == "healthy":
        detail = {"reason": "PRIMARY_HEALTHY"}
        print("[recovery] primary save healthy; checkpoint not needed")
    elif finding == "NONE":
        detail = {"reason": "NO_CHECKPOINT"}
        print(f"[recovery] startup: {status}; normal startup")
    elif dim_mismatch:
        action = "WITHHELD"
        detail = {"reason": "DIMENSION_MISMATCH"}
        _recovery_store.record_event("STATE_RESTORE_SKIPPED", reason="DIMENSION_MISMATCH",
                                     checkpoint_id=cid)
        print("[recovery] checkpoint verified but dimensions differ; restore withheld")
    elif "RESTORE_VERIFIED_CHECKPOINT" in permitted and record is not None:
        try:
            tiles, objects, collision = saved["tiles"], saved["objects"], saved["collision"]
            if not all(isinstance(x, list) for x in (tiles, objects, collision)):
                raise ValueError("map layers are not lists")
            world.data = copy.deepcopy(tiles)
            world.object_layer = copy.deepcopy(objects)
            world.collision_layer = copy.deepcopy(collision)
            saved_rules = state.get("rules")
            if isinstance(saved_rules, dict):
                rules.clear()
                rules.update(copy.deepcopy(saved_rules))
            saved_name = state.get("current_map")
            if isinstance(saved_name, str) and saved_name:
                global _current_map
                _current_map = saved_name
            action = "RESTORED"
            detail = {"checkpoint_id": cid, "slot": slot}
            _recovery_store.record_event("STATE_RESTORED", checkpoint_id=cid,
                                         source=record.get("source"))
            print(f"[recovery] restored verified checkpoint {cid}")
        except Exception as exc:
            restore_error = str(exc)[:300]
            _recovery_store.record_event("STATE_RESTORE_FAILED", checkpoint_id=cid,
                                         error=restore_error)
            print(f"[recovery] restore failed: {exc}; normal startup")
    else:
        action = "WITHHELD"
        detail = {"reason": "NOT_PERMITTED_AT_RISK_" + risk["level"]}
        print(f"[recovery] restore not permitted at risk {risk['level']}; withheld")

    # 8. Intervention notices get louder with risk; failures keep their evidence.
    if risk["level"] in ("HIGH", "CRITICAL"):
        _recovery_store.record_event("INTERVENTION_NOTICE", level=risk["level"],
                                     reason=risk["reason"], checkpoint_id=cid)

    # 9. Independent verification chain over the result.
    chain = run_verification_chain(
        checkpoint_ok=bool(record) and status == "PASS",
        state=state if record else None,
        expected_dims=(world.width, world.height))
    outcome = decide_outcome(action=action, fallback=(slot or 0) > 0,
                             checks_ok=chain["all_ok"],
                             error=restore_error)

    # 10. The evidence trail: one RECOVERY_REPORT answers what happened, what
    #     was done, why it was permitted, what was preserved, and whether it
    #     worked. Failure evidence is preserved, never deleted.
    report = {
        "report_version": 1,
        "ts": time.time(),
        "interruption": interruption,
        "checkpoint": {"finding": finding, "slot": slot, "id": cid},
        "primary": {"name": primary_name, "state": pstate},
        "risk": risk,
        "action": action,
        "action_detail": detail,
        "verification": {"steps": chain["steps"], "outcome": outcome},
    }
    try:
        _recovery_store.record_event("RECOVERY_REPORT", report=report)
        _recovery_store.write_report(report)
    except Exception as exc:
        print(f"[recovery] could not record report: {exc}")
    print(f"[recovery] startup: action={action} risk={risk['level']} outcome={outcome}")
    return {"status": action if action != "WITHHELD" else detail.get("reason", "WITHHELD"),
            "report": report}


class Handler(BaseHTTPRequestHandler):
    server_version = "CrumbsHUD/1.9"
    _outgoing_cookies = []  # v5.27: Set-Cookie values queued by _issue_session etc.; v5.56: may also carry the device cookie

    def log_message(self, *a):  # keep the console quiet
        pass

    # -- v5.27: sessions ---------------------------------------------------
    def _get_cookie(self, name):
        raw = self.headers.get("Cookie") or ""
        for part in raw.split(";"):
            k, _, v = part.partition("=")
            if k.strip() == name:
                return v.strip()
        return ""

    def _session_user(self):
        tok = self._get_cookie(_SESSION_COOKIE)
        if not tok:
            return None
        return _verify_session_token(tok)

    def _issue_session(self, username):
        users = _load_users()
        rec = users.get(username) or {}
        self._outgoing_cookies.append(_session_cookie_value(
            username, int(rec.get("token_version", 0))))

    def _queue_device_cookie(self, raw_token):
        # v5.56: device identity rides its own long-lived cookie next to
        # the session cookie.
        self._outgoing_cookies.append(_device_cookie_value(raw_token))

    def _clear_session(self):
        # v5.27: logout kills the token server-side too — bump token_version
        # so a copied cookie can't survive the logout. (This ends every
        # session for the user, which is the safe meaning of "log out".)
        me = self._session_user()
        if me:
            users = _load_users()
            rec = users.get(me)
            if rec is not None:
                rec["token_version"] = int(rec.get("token_version", 0)) + 1
                _save_users(users)
        self._outgoing_cookies.append(_clear_session_cookie_value())

    # -- v5.30: 2FA code check ----------------------------------------------
    # Accepts a current TOTP code, or burns one single-use recovery code.
    # Returns True and persists the burn; False leaves everything untouched.
    def _2fa_code_ok(self, users, rec, username, code):
        code = str(code or "").strip().replace(" ", "")
        secret = rec.get("totp_secret")
        if secret and _totp_verify(secret, code):
            return True
        # recovery codes are "XXXXX-XXXXX"; compare hashes, burn on use.
        hashes = rec.get("recovery_hashes") or []
        if code and isinstance(hashes, list):
            want = _hash_recovery(code)
            for i, h in enumerate(hashes):
                if hmac.compare_digest(str(h), want):
                    del hashes[i]
                    _save_users(users)
                    _log_event(f"{username} used a 2FA recovery code "
                               f"({len(hashes)} left)")
                    return True
        return False
        # v5.27: logout kills the token server-side too — bump token_version
        # so a copied cookie can't survive the logout. (This ends every
        # session for the user, which is the safe meaning of "log out".)
        # NOTE: unreachable dead copy of _clear_session's tail (kept for
        # history); the live one is above.
        me = self._session_user()
        if me:
            users = _load_users()
            rec = users.get(me)
            if rec is not None:
                rec["token_version"] = int(rec.get("token_version", 0)) + 1
                _save_users(users)
        self._outgoing_cookies.append(_clear_session_cookie_value())

    def _is_owner_session(self):
        u = self._session_user()
        if not u:
            return False
        rec = _load_users().get(u) or {}
        return bool(rec.get("is_owner"))

    def _auth_activate(self, path):
        """v5.27 public-mode gate + vault activation. Sends the error and
        returns False when the request may not proceed. Must be called with
        _vault_lock held; on True the vault's objects are live in the
        globals and `history` is the caller's own undo stack."""
        global history
        user = self._session_user()
        key_ok = self._write_key_ok()
        # /api/auth/* manage their own gates (login must work keyless);
        # login, me, health never 401.
        if path.startswith("/api/auth/") or path in ("/api/health",
                                                "/manifest.webmanifest",
                                                "/service-worker.js"):
            # Command Center Stage 2: an authed /api/auth/* request
            # (e.g. /api/auth/me) is still a sighting.
            if user:
                _presence_touch(user)
            return True
        if not user and not key_ok:
            self._send_json({"ok": False, "error": "login required"}, 401)
            return False
        # the write key is the owner's master bypass — key-only requests
        # work in the owner's vault.
        eff_user = user or _owner_username()
        vault_id = _vault_id_for(eff_user)
        if not vault_id:
            # v5.38.1: never proceed on the ambient vault. A write-key
            # request with no owner record used to inherit whichever vault
            # was last active — serving (and caching) another vault's
            # private thumbnails and data. Deny instead.
            self._send_json({"ok": False, "error": "no vault for this identity"},
                            403)
            return False
        _vault_activate(vault_id)
        history = _user_history(eff_user, _active_vault)
        if user:
            self._issue_session(user)  # sliding 30-day refresh
            _presence_touch(user)  # Command Center Stage 2
        return True

    # -- v5.28: Melody ----------------------------------------------------
    # Phase 1 agent endpoints. The agent is fully file-based — per-user
    # history/quota/audit under vaults/<user>/melody/, never game globals —
    # so these endpoints skip the vault lock entirely. Holding the lock
    # through a multi-second brain call would serialize the whole server
    # (Repair Law 17). Auth is still checked; Law 18 is enforced by
    # construction: every agent path is built from the authenticated
    # username alone, never from request input.
    def _melody_user(self):
        """Authenticated Melody identity, or None. Local mode: "local"."""
        if not PUBLIC_MODE:
            return "local"  # login-free single-player session
        user = self._session_user()
        if user:
            return user
        if self._write_key_ok():
            return _owner_username()  # write key = owner's master bypass
        return None

    def _melody_tier(self, username):
        if username == "local":
            # v5.28.1: local single-player session is tier-based too.
            t = os.environ.get("MELODY_LOCAL_TIER", "free")
            return t if t in ("free", "basic", "pro") else "free"
        rec = _load_users().get(username) or {}
        # v5.51.8: Lloyd owns the place — he always gets pro.
        if rec.get("is_owner"):
            return "pro"
        tier = rec.get("tier", "free")
        return tier if tier in ("free", "basic", "pro") else "free"

    # v5.28.1: pre-profile demo — knowledge-base only, no auth, no brain.
    # In-memory per-IP daily taste counter (5/day); a restart resets it,
    # which is fine for a free taste.
    _demo_buckets = {}
    _demo_lock = threading.Lock()

    def _demo_ok(self):
        ip = self._client_ip()
        today = time.strftime("%Y-%m-%d")
        with self._demo_lock:
            day, used = self._demo_buckets.get(ip, (None, 0))
            if day != today:
                day, used = today, 0
            if used >= 5:
                self._demo_buckets[ip] = (day, used)
                return False
            self._demo_buckets[ip] = (day, used + 1)
            return True

    def _do_melody_impl(self, path, is_post):
        if _melody_agent is None:
            return self._send_json({"ok": False,
                                    "error": "melody unavailable"}, 500)
        if path == "/api/melody/suggestion" and not is_post:
            # v5.47: Melody's pending suggestion, materialized against the
            # LIVE map into ghost cells. The agent proposes; the server
            # resolves; the player accepts (one tap, one undo) or declines.
            # v5.54: the whole queue materializes — `suggestions` is every
            # pending ghost oldest-first; `suggestion` stays as the head
            # for older clients.
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False, "error": "login required"},
                                       401)
            if PUBLIC_MODE:
                # materializing reads the live world — activate the
                # caller's vault exactly like the game endpoints do.
                _vault_lock.acquire()
                try:
                    if not self._auth_activate(path):
                        return
                    views = _melody_suggestion_views(user)
                finally:
                    _vault_lock.release()
            else:
                views = _melody_suggestion_views(user)
            return self._send_json({"ok": True,
                                    "suggestion": views[0] if views else None,
                                    "suggestions": views})
        if path == "/api/melody/suggestion/decline" and is_post:
            # v5.47: the player said no (or accepted via the normal undoable
            # endpoints and is just clearing the pending card).
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False, "error": "login required"},
                                       401)
            if not self._is_json_request():
                return self._send_json({"ok": False,
                                        "error": "Content-Type must be application/json"},
                                       415)
            if not self._same_origin_ok():
                return self._send_json(
                    {"ok": False, "error": "origin/host check failed"}, 403)
            body = self._read_json(max_bytes=4096)
            status = (body or {}).get("status") or "declined"
            if status not in ("declined", "accepted"):
                status = "declined"
            # v5.54: decline answers one queue entry by id (head when absent)
            sug_id = (body or {}).get("id")
            _melody_agent.suggestion_set_status(SCRIPT_DIR, user, status, sug_id)
            return self._send_json({"ok": True})
        if path == "/api/melody/health":
            # no auth — the page checks this before showing the dock.
            st = _melody_agent.brain_status()
            st.update({"ok": True, "version": APP_VERSION, "phase": 1,
                       "public_mode": PUBLIC_MODE,
                       # v5.29: the requester's own identity only — the dock
                       # uses it to persist per-user prefs (TTS toggle).
                       # Nothing about anyone else is ever exposed here.
                       "user": self._melody_user()})
            return self._send_json(st)
        if path == "/api/melody/status" and not is_post:
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            if PUBLIC_MODE and not (self._is_owner_session()
                                    or self._write_key_ok()):
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            status = _melody_agent.brain_status()
            return self._send_json({"ok": True, "brain": status,
                                    "version": APP_VERSION})
        if path == "/api/melody/diagnostics" and not is_post:
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            if PUBLIC_MODE and not (self._is_owner_session()
                                    or self._write_key_ok()):
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            if PUBLIC_MODE:
                _vault_lock.acquire()
                try:
                    snapshot = _melody_system_diagnostics()
                finally:
                    _vault_lock.release()
            else:
                snapshot = _melody_system_diagnostics()
            return self._send_json({"ok": True, "diagnostics": snapshot})
        if path == "/api/melody/tasks" and not is_post:
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            try:
                return self._send_json({
                    "ok": True,
                    "tasks": _melody_agent.task_list(SCRIPT_DIR, user)})
            except (OSError, ValueError) as exc:
                return self._send_json({"ok": False,
                                        "error": f"couldn't read tasks: {exc}"}, 500)
        if path == "/api/melody/demo" and is_post:
            # v5.28.1: pre-profile taste. No auth, knowledge-base only —
            # zero brain cost to Lloyd. 5 questions/day/IP, basic
            # instruction only, nothing persisted.
            if not self._demo_ok():
                return self._send_json(
                    {"ok": False, "error": "demo-limit",
                     "detail": "That's the whole demo taste for today, sugar "
                               "— make a free profile for the real me!"},
                    429)
            if not self._is_json_request():
                return self._send_json(
                    {"ok": False,
                     "error": "Content-Type must be application/json"}, 415)
            if not self._same_origin_ok():
                return self._send_json(
                    {"ok": False, "error": "origin/host check failed"}, 403)
            # v5.31: demo questions are capped at 500 chars server-side;
            # 8KB of JSON is more than enough — reject floods early.
            body = self._read_json(max_bytes=8192)
            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad JSON"},
                                       400)
            res = _melody_agent.demo_answer(body.get("message", ""))
            return self._send_json(res, 200 if res.get("ok") else 400)
        user = self._melody_user()
        if not user:
            return self._send_json({"ok": False, "error": "login required"},
                                   401)
        if path == "/api/melody/stt" and is_post:
            # v5.29: voice input (round-1 ask #20). Demo has no session, so
            # _melody_user() returns None there and this 401s — the pre-login
            # taste can never burn model calls. Law 18 by construction: the
            # only path touched is built from the authenticated username;
            # the audio clip itself is never stored, only transcribed.
            # v5.31: per-user rate limit on top — voice clips cost money.
            ok, retry = _melody_rate("stt", user)
            if not ok:
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry}, 429)
            if not self._same_origin_ok():
                return self._send_json(
                    {"ok": False, "error": "origin/host check failed"}, 403)
            ctype = (self.headers.get("Content-Type") or "")
            if ctype.split(";", 1)[0].strip().lower() != "multipart/form-data":
                return self._send_json(
                    {"ok": False, "error": "expected multipart audio"}, 415)
            body = self._read_body(_melody_agent._STT_MAX_BYTES + 4096)
            up = self._multipart_audio(body, ctype)
            if not up:
                return self._send_json(
                    {"ok": False, "error": "no audio in request"}, 400)
            fname, audio = up
            res = _melody_agent.handle_stt(SCRIPT_DIR, user, audio, fname,
                                          self._melody_tier(user))
            status = 200 if res.get("ok") else (
                429 if res.get("error") == "quota" else 400)
            return self._send_json(res, status)
        if path == "/api/melody/history" and not is_post:
            return self._send_json({
                "ok": True,
                "history": _melody_agent.history_load(SCRIPT_DIR, user)})
        if path == "/api/melody/clear" and is_post:
            _melody_agent.history_clear(SCRIPT_DIR, user)
            _melody_agent.audit(SCRIPT_DIR, user, "history-clear", "")
            return self._send_json({"ok": True})
        if path == "/api/melody/tasks" and is_post:
            if not self._is_json_request():
                return self._send_json({"ok": False,
                                        "error": "Content-Type must be application/json"},
                                       415)
            if not self._same_origin_ok():
                return self._send_json({"ok": False,
                                        "error": "origin/host check failed"}, 403)
            body = self._read_json(max_bytes=8192)
            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad JSON"}, 400)
            action = body.get("action")
            try:
                if action == "create":
                    task = _melody_agent.task_create(
                        SCRIPT_DIR, user, body.get("title", ""),
                        body.get("details", ""), body.get("kind", "general"))
                elif action == "attempt":
                    task = _melody_agent.task_record_attempt(
                        SCRIPT_DIR, user, body.get("task_id", ""),
                        body.get("approach", ""), body.get("outcome", ""))
                elif action == "status":
                    task = _melody_agent.task_set_status(
                        SCRIPT_DIR, user, body.get("task_id", ""),
                        body.get("status", ""))
                else:
                    return self._send_json({"ok": False,
                                            "error": "unknown task action"}, 400)
            except ValueError as exc:
                return self._send_json({"ok": False, "error": str(exc)}, 400)
            except OSError as exc:
                return self._send_json({"ok": False,
                                        "error": f"couldn't save task: {exc}"}, 500)
            _melody_agent.audit(SCRIPT_DIR, user, "task-" + action,
                                str(task.get("id", "")))
            return self._send_json({"ok": True, "task": task})
        if path == "/api/melody/chat" and is_post:
            # v5.31: per-user rate limit — chat turns spend brain calls.
            ok, retry = _melody_rate("chat", user)
            if not ok:
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry}, 429)
            if not self._is_json_request():
                return self._send_json(
                    {"ok": False,
                     "error": "Content-Type must be application/json"}, 415)
            if not self._same_origin_ok():
                return self._send_json(
                    {"ok": False, "error": "origin/host check failed"}, 403)
            # v5.31: 32KB is plenty for a chat message (agent caps at 2000
            # chars); reject anything bigger before reading it.
            body = self._read_json(max_bytes=32768)
            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad JSON"},
                                       400)
            is_owner = (not PUBLIC_MODE or self._is_owner_session()
                        or self._write_key_ok())
            diagnostics = None
            if is_owner:
                if PUBLIC_MODE:
                    _vault_lock.acquire()
                    try:
                        diagnostics = _melody_agent_diagnostics(
                            _melody_system_diagnostics())
                    finally:
                        _vault_lock.release()
                else:
                    diagnostics = _melody_agent_diagnostics(
                        _melody_system_diagnostics())
            res = _melody_agent.handle_chat(SCRIPT_DIR, user,
                                            body.get("message", ""),
                                            self._melody_tier(user),
                                            world=body.get("world"),
                                            is_owner=is_owner,
                                            system_diagnostics=diagnostics)
            status = 200 if res.get("ok") else (
                429 if res.get("error") == "quota" else 400)
            return self._send_json(res, status)
        # ---- v5.61: Melody's designer endpoints — she builds, not just suggests
        if path == "/api/melody/design/room" and is_post:
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False, "error": "login required"},
                                       401)
            if not self._is_json_request():
                return self._send_json(
                    {"ok": False,
                     "error": "Content-Type must be application/json"}, 415)
            body = self._read_json(max_bytes=32768)
            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad JSON"},
                                       400)
            try:
                x = int(body.get("x", 0))
                y = int(body.get("y", 0))
                w = int(body.get("width", 7))
                h = int(body.get("height", 7))
                style = str(body.get("style", "tavern")).lower()
                overwrite = bool(body.get("overwrite", False))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x/y/width/height must be ints"},
                                       400)
            placements, errors = _melody_build_room(x, y, w, h, style,
                                                    overwrite)
            if errors and not placements:
                return self._send_json({"ok": False, "error": "; ".join(errors)},
                                       400)
            def _do():
                for tx, ty, layer, tid in placements:
                    if layer == "floor":
                        world.data[ty][tx] = tid
                    elif layer == "object":
                        world.object_layer[ty][tx] = tid
                _mark_dirty()
            _undoable(f"melody room: {style} at ({x},{y})", _do)
            _log_event(f"melody built {style} room at ({x},{y}) "
                       f"{w}x{h} ({len(placements)} tiles)")
            return self._send_json({"ok": True, "style": style,
                                    "placed": len(placements),
                                    "warnings": errors})
        if path == "/api/melody/design/furnish" and is_post:
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False, "error": "login required"},
                                       401)
            if not self._is_json_request():
                return self._send_json(
                    {"ok": False,
                     "error": "Content-Type must be application/json"}, 415)
            body = self._read_json(max_bytes=32768)
            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad JSON"},
                                       400)
            try:
                x = int(body.get("x", 0))
                y = int(body.get("y", 0))
                layout = body.get("layout", [])
                overwrite = bool(body.get("overwrite", False))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x/y must be ints"}, 400)
            if not isinstance(layout, list) or len(layout) > 50:
                return self._send_json({"ok": False,
                                        "error": "layout must be a list (max 50)"},
                                       400)
            placements = []
            for item in layout:
                if not isinstance(item, dict):
                    continue
                try:
                    tid = int(item.get("tile_id", 0))
                    dx = int(item.get("dx", 0))
                    dy = int(item.get("dy", 0))
                except (TypeError, ValueError):
                    continue
                if tid not in assets.tiles:
                    continue
                tx, ty = x + dx, y + dy
                if not (0 <= tx < world.width and 0 <= ty < world.height):
                    continue
                if not overwrite and world.object_layer[ty][tx] is not None:
                    continue
                placements.append((tx, ty, tid))
            def _do():
                for tx, ty, tid in placements:
                    world.object_layer[ty][tx] = tid
                _mark_dirty()
            _undoable(f"melody furnish at ({x},{y})", _do)
            _log_event(f"melody furnished ({x},{y}) ({len(placements)} items)")
            return self._send_json({"ok": True, "placed": len(placements)})
        if path == "/api/melody/design/populate" and is_post:
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False, "error": "login required"},
                                       401)
            if not self._is_json_request():
                return self._send_json(
                    {"ok": False,
                     "error": "Content-Type must be application/json"}, 415)
            body = self._read_json(max_bytes=32768)
            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad JSON"},
                                       400)
            try:
                cx = int(body.get("x", world.width // 2))
                cy = int(body.get("y", world.height // 2))
                radius = int(body.get("radius", 10))
                types = body.get("types", {})
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x/y/radius must be ints"},
                                       400)
            if not isinstance(types, dict):
                return self._send_json({"ok": False,
                                        "error": "types must be a dict"}, 400)
            # v5.61: populate a circular area — reuse entity logic but
            # scoped to radius instead of whole map
            import random as _rand
            rng = _rand.Random()
            enabled = [k for k in ("trees", "animals", "creatures", "characters")
                       if types.get(k)]
            if not enabled:
                return self._send_json({"ok": False,
                                        "error": "no types enabled"}, 400)
            radius = max(3, min(radius, 50))
            # find walkable tiles in circle
            candidates = []
            for dy in range(-radius, radius + 1):
                for dx in range(-radius, radius + 1):
                    if dx*dx + dy*dy > radius*radius:
                        continue
                    tx, ty = cx + dx, cy + dy
                    if _walkable(tx, ty):
                        candidates.append((tx, ty))
            if not candidates:
                return self._send_json({"ok": False,
                                        "error": "no walkable tiles in area"},
                                       400)
            # ~1 entity per 20 tiles in the area, split across types
            per_type = max(1, min(20, (len(candidates) // 20) // len(enabled)))
            placed_trees = 0
            placed_movers = 0
            new_npcs = []
            new_patrols = []
            for etype in enabled:
                tile_ids, role, name_prefix, line = ENTITY_TILES[etype]
                tile_ids = [tid for tid in tile_ids if tid in assets.tiles]
                if not tile_ids:
                    continue
                for _ in range(per_type):
                    tx, ty = rng.choice(candidates)
                    tid = rng.choice(tile_ids)
                    if etype == "trees":
                        if world.object_layer[ty][tx] is not None:
                            continue
                        # defer write to _undoable
                        placed_trees += 1
                    else:
                        if any(n["x"] == tx and n["y"] == ty for n in _npcs):
                            continue
                        if any(n["x"] == tx and n["y"] == ty for n in new_npcs):
                            continue
                        placed_movers += 1
                    # store for _do closure
                    if etype == "trees":
                        new_patrols.append(("tree", tx, ty, tid))
                    else:
                        new_npcs.append((tx, ty, tid, role, name_prefix, line))
            def _do():
                for kind, tx, ty, tid in new_patrols:
                    if kind == "tree":
                        world.object_layer[ty][tx] = tid
                for tx, ty, tid, role, name_prefix, line in new_npcs:
                    nid = _npc_seq["next"]
                    _npc_seq["next"] += 1
                    ename = _ENTITY_NAMES.get(tid, f"Entity {tid}")
                    npc_name = f"{name_prefix} {ename}" if name_prefix else ename
                    n = {"id": nid, "name": npc_name, "tile_id": tid,
                         "x": tx, "y": ty, "role": role, "line": line,
                         "stock": [], "gear": {"weapon": None, "tool": None}}
                    _npcs.append(n)
                    # 3-5 waypoints in 10x10 area
                    import random as _r2
                    r2 = _r2.Random()
                    n_pts = r2.randint(3, 5)
                    waypoints = [[tx, ty]]
                    for _ in range(50):
                        if len(waypoints) >= n_pts:
                            break
                        wx = tx + r2.randint(-5, 5)
                        wy = ty + r2.randint(-5, 5)
                        if not _walkable(wx, wy):
                            continue
                        if [wx, wy] in waypoints:
                            continue
                        waypoints.append([wx, wy])
                    if len(waypoints) >= 2:
                        pid = _patrol_seq["next"]
                        _patrol_seq["next"] += 1
                        _patrols.append({
                            "id": pid, "tile_id": tid, "x": tx, "y": ty,
                            "points": waypoints,
                            "pauses": [{"secs": 0, "mode": "stand"}
                                      for _ in waypoints],
                            "map": _current_map,
                        })
                _save_npcs(_current_map)
                _save_patrols()
                _mark_dirty()
            _undoable(f"melody populate at ({cx},{cy})", _do)
            _log_event(f"melody populated ({cx},{cy}) r={radius} "
                       f"({placed_trees} trees, {placed_movers} movers)")
            return self._send_json({"ok": True, "trees": placed_trees,
                                    "movers": placed_movers})
        # ---- v5.61: Melody as player — in-world entity --------------------
        # Lloyd: "melody was always meant to be a designer and player
        # within the game." These move her, route her, locate her, and
        # let her speak. Same auth as other /api/melody/* endpoints.
        if path == "/api/melody/player/move" and is_post:
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False,
                                        "error": "login required"}, 401)
            if not self._is_json_request():
                return self._send_json(
                    {"ok": False,
                     "error": "Content-Type must be application/json"}, 415)
            body = self._read_json(max_bytes=8192)
            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad JSON"},
                                       400)
            # v5.61: {x, y} absolute, or {direction, steps} relative.
            tx, ty = None, None
            if "x" in body or "y" in body:
                try:
                    tx = int(body.get("x"))
                    ty = int(body.get("y"))
                except (TypeError, ValueError):
                    return self._send_json(
                        {"ok": False, "error": "x/y must be ints"}, 400)
            elif "direction" in body:
                d = str(body.get("direction", "")).lower()
                try:
                    steps = max(1, min(50, int(body.get("steps", 1))))
                except (TypeError, ValueError):
                    return self._send_json(
                        {"ok": False, "error": "steps must be int"}, 400)
                delta = {"north": (0, -1), "south": (0, 1),
                         "east": (1, 0), "west": (-1, 0)}.get(d)
                if delta is None:
                    return self._send_json(
                        {"ok": False,
                         "error": "direction must be north/south/east/west"},
                        400)
                # resolve current position first (under lock below)
                tx, ty = "relative", (delta, steps)
            else:
                return self._send_json(
                    {"ok": False,
                     "error": "provide {x,y} or {direction, steps}"}, 400)
            if PUBLIC_MODE:
                _vault_lock.acquire()
            try:
                n = _ensure_melody_npc()
                if tx == "relative":
                    (dx, dy), steps = ty
                    tx, ty = n["x"] + dx * steps, n["y"] + dy * steps
                # v5.61: clamp to bounds, then require walkable
                tx = max(0, min(world.width - 1, tx))
                ty = max(0, min(world.height - 1, ty))
                if not _walkable(tx, ty):
                    return self._send_json(
                        {"ok": False, "error": "tile not walkable",
                         "x": n["x"], "y": n["y"]}, 400)
                n["x"], n["y"] = tx, ty
                n["animState"] = "walk"
                _save_npcs(_current_map)
                _mark_dirty()
                _log_event(f"melody_prime moved to ({tx},{ty}) by {user}")
            finally:
                if PUBLIC_MODE:
                    _vault_lock.release()
            return self._send_json({"ok": True, "x": tx, "y": ty,
                                    "map": _current_map})
        if path == "/api/melody/player/patrol" and is_post:
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False,
                                        "error": "login required"}, 401)
            if not self._is_json_request():
                return self._send_json(
                    {"ok": False,
                     "error": "Content-Type must be application/json"}, 415)
            body = self._read_json(max_bytes=8192)
            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad JSON"},
                                       400)
            raw_pts = body.get("points")
            if not isinstance(raw_pts, list) or len(raw_pts) < 2:
                return self._send_json(
                    {"ok": False, "error": "points must be 2+ [x,y] pairs"},
                    400)
            pts = []
            for p in raw_pts:
                try:
                    px, py = int(p[0]), int(p[1])
                except (TypeError, ValueError, IndexError):
                    return self._send_json(
                        {"ok": False, "error": "bad point in points"}, 400)
                pts.append([px, py])
            if PUBLIC_MODE:
                _vault_lock.acquire()
            try:
                n = _ensure_melody_npc()
                # v5.61: all waypoints must be walkable
                for px, py in pts:
                    if not _walkable(px, py):
                        return self._send_json(
                            {"ok": False,
                             "error": f"waypoint ({px},{py}) not walkable"},
                            400)
                # replace her existing patrol, if any (tagged melody: True)
                _patrols[:] = [p for p in _patrols
                               if p.get("melody") is not True]
                pid = _patrol_seq["next"]
                _patrol_seq["next"] += 1
                _patrols.append({
                    "id": pid, "tile_id": n["tile_id"],
                    "x": n["x"], "y": n["y"],
                    "points": pts,
                    "pauses": [{"secs": 0, "mode": "stand"} for _ in pts],
                    "map": _current_map,
                    "melody": True,
                })
                _save_patrols()
                _mark_dirty()
                _log_event(f"melody_prime patrol set ({len(pts)} pts) by {user}")
            finally:
                if PUBLIC_MODE:
                    _vault_lock.release()
            return self._send_json({"ok": True, "points": pts})
        if path == "/api/melody/player/position" and not is_post:
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False,
                                        "error": "login required"}, 401)
            n = _ensure_melody_npc()
            say = _melody_say_get()
            return self._send_json({"ok": True, "x": n["x"], "y": n["y"],
                                    "map": _current_map,
                                    "say": say})
        if path == "/api/melody/player/say" and is_post:
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False,
                                        "error": "login required"}, 401)
            if not self._is_json_request():
                return self._send_json(
                    {"ok": False,
                     "error": "Content-Type must be application/json"}, 415)
            body = self._read_json(max_bytes=8192)
            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad JSON"},
                                       400)
            text = body.get("text", "")
            if not isinstance(text, str) or not text.strip():
                return self._send_json({"ok": False,
                                        "error": "text required"}, 400)
            import time as _t
            st = _melody_player_load()
            st["say"] = {"text": text.strip()[:280], "ts": _t.time()}
            _melody_player_save(st)
            _ensure_melody_npc()  # she exists to speak
            _log_event(f"melody_prime says: {text.strip()[:60]}")
            return self._send_json({"ok": True})
        if path == "/api/melody/player/think" and is_post:
            # v5.61: ask Melody Prime (split-brain) for an in-character
            # response or decision. Best-effort — 503 if brain unavailable.
            user = self._melody_user()
            if user is None:
                return self._send_json({"ok": False,
                                        "error": "login required"}, 401)
            if not self._is_json_request():
                return self._send_json(
                    {"ok": False,
                     "error": "Content-Type must be application/json"}, 415)
            body = self._read_json(max_bytes=8192)
            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad JSON"},
                                       400)
            prompt = str(body.get("prompt", ""))[:2000]
            context = body.get("context") or {}
            if not isinstance(context, dict):
                context = {}
            # Build the in-game context for her brain.
            ctx_parts = []
            pn = str(context.get("player_name", ""))[:40]
            if pn:
                ctx_parts.append(f"Player name: {pn}")
            loc = str(context.get("location", ""))[:120]
            if loc:
                ctx_parts.append(f"Location: {loc}")
            ev = context.get("events")
            if isinstance(ev, list):
                ev = "; ".join(str(e)[:120] for e in ev[:5])
            elif ev:
                ev = str(ev)[:300]
            if ev:
                ctx_parts.append(f"Recent events: {ev}")
            n = _ensure_melody_npc()
            ctx_parts.append(
                f"Melody's position: ({n['x']},{n['y']}) on map {_current_map}")
            user_msg = "\n".join(ctx_parts)
            if prompt:
                user_msg += ("\n\n" + prompt) if user_msg else prompt
            if not user_msg:
                return self._send_json(
                    {"ok": False,
                     "error": "prompt or context required"}, 400)
            reply = melody_brain_chat([{"role": "user", "content": user_msg}],
                                      system=MELODY_PLAYER_SYSTEM)
            if reply is None:
                return self._send_json(
                    {"ok": False, "error": "brain unavailable"}, 503)
            _log_event(f"melody think by {user}: {prompt[:60]}")
            return self._send_json({"ok": True, "reply": reply})
        return self._send_json({"ok": False, "error": "not found"}, 404)

    def handle_one_request(self):
        # v1.4: a phone browser often hangs up mid-write (iOS froze the server,
        # user reloaded, etc.). Swallow the dead-socket noise, keep serving.
        # v5.22.1: Phase 3B — the first served request resolves the
        # SERVER_RESPONDS verification step. Recorded once per process.
        global _server_served_first_request
        if not _server_served_first_request:
            _server_served_first_request = True
            try:
                if _recovery_store is not None:
                    _recovery_store.record_event("SERVER_RESPONDS")
                    # Phase 3B audit fix: converge the persisted report with the
                    # journal truth. Reporting only; a failure here is logged
                    # and never interrupts serving.
                    try:
                        _recovery_store.resolve_server_responds()
                    except Exception as exc:
                        print(f"[recovery] report persistence failed (non-fatal): {exc}")
            except Exception:
                pass
        try:
            super().handle_one_request()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except Exception as exc:
            row = _record_runtime_error(getattr(self, "command", "?"),
                                        getattr(self, "path", "/"),
                                        exc, sys.exc_info()[2])
            # Keep the response useful without sending exception text, request
            # bodies, cookies, or credentials back to the client.
            try:
                if not hasattr(self, "_outgoing_cookies"):
                    self._outgoing_cookies = []
                self._send_json({"ok": False,
                                 "error": "request failed; see runtime diagnostics",
                                 "error_id": row["id"],
                                 "code": row["code"],
                                 "fix": row["fix"]}, 500)
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass

    # -- helpers -----------------------------------------------------------
    def _token_cors_headers(self):
        """True when this request is a front-door token-endpoint call from
        the exact front-door origin. CORS headers are the browser's view
        only — the Origin check itself is enforced server-side in
        _do_POST_impl."""
        path = urlparse(self.path).path
        if path not in ("/api/auth/token/issue", "/api/auth/token/issue-2fa"):
            return False
        return (self.headers.get("Origin") or "").strip() == FRONTDOOR_ORIGIN

    def _send_json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        if self._token_cors_headers():
            self.send_header("Access-Control-Allow-Origin", FRONTDOOR_ORIGIN)
            self.send_header("Vary", "Origin")
        for c in self._outgoing_cookies:  # v5.27: login / sliding refresh / logout; v5.56: may also carry the device cookie
            self.send_header("Set-Cookie", c)
        self._outgoing_cookies = []
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self, max_bytes):
        """Raw request bytes with a hard cap. -> bytes or None."""
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except (ValueError, TypeError):
            n = 0
        if n <= 0 or n > max_bytes:
            return None
        try:
            return self.rfile.read(n)
        except Exception:
            return None

    def _multipart_audio(self, body, ctype):
        """Minimal form-data parse for the voice clip.
        -> (filename, bytes) or None. Audio is never written to disk."""
        m = re.search(r"boundary=([^;\s]+)", ctype or "")
        if not m or not body:
            return None
        bound = b"--" + m.group(1).strip().strip('"').encode("ascii", "ignore")
        for part in body.split(bound):
            if b'name="audio"' not in part:
                continue
            head, sep, payload = part.partition(b"\r\n\r\n")
            if not sep or not payload:
                continue
            fm = re.search(br'filename="([^"]{1,64})"', head)
            fname = (fm.group(1).decode("ascii", "ignore")
                     if fm else "voice.webm")
            return fname, payload.rstrip(b"\r\n")
        return None

    def _read_json(self, max_bytes=MAX_JSON_BYTES):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if not n:
            return {}
        if n > max_bytes:  # v5.16: reject oversized bodies before reading
            return None
        try:
            return json.loads(self.rfile.read(n).decode("utf-8") or "{}")
        except Exception:
            return None

    def _is_json_request(self):
        ctype = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        return ctype == "application/json"

    def _same_origin_ok(self):
        host = (self.headers.get("Host") or "").strip().lower()
        if not host:
            return False

        def _host_matches(url_value):
            parsed = urlparse(url_value or "")
            if not parsed.scheme or not parsed.netloc:
                return False
            return parsed.netloc.strip().lower() == host

        origin = self.headers.get("Origin")
        referer = self.headers.get("Referer")
        if origin and not _host_matches(origin):
            return False
        if referer and not _host_matches(referer):
            return False
        return True

    def _write_key_ok(self):
        if not PUBLIC_MODE:
            return True
        if not PUBLIC_WRITE_KEY:
            return False
        key = self.headers.get(WRITE_KEY_HEADER) or ""
        if not key:
            q = parse_qs(urlparse(self.path).query)
            key = (q.get(WRITE_KEY_QUERY) or [""])[0]
        return bool(key) and hmac.compare_digest(key, PUBLIC_WRITE_KEY)

    def _client_ip(self):
        return (self.client_address[0] if self.client_address else "?")

    def _safe_open_image(self, raw, what="image"):
        """v5.16: hardened upload decode — real image, sane dimensions,
        bounded pixels (decompression-bomb guard). Returns RGBA or raises."""
        if not core.PIL_AVAILABLE:
            raise ValueError("image support unavailable")
        if len(raw) > MAX_IMAGE_PIXELS * 4:
            raise ValueError(f"{what}: file too large")
        img = core.Image.open(io.BytesIO(raw))
        if img.format not in ("PNG", "JPEG", "GIF", "WEBP", "BMP"):
            raise ValueError(f"{what}: unsupported format {img.format}")
        w, h = img.size
        if w > MAX_IMAGE_DIM or h > MAX_IMAGE_DIM or w * h > MAX_IMAGE_PIXELS:
            raise ValueError(f"{what}: dimensions too large ({w}x{h})")
        return img.convert("RGBA")

    # -- v6.5 (MMORPG stage 1): live presence + positions -------------------
    # Lock-free endpoints (Melody precedent): presence state never touches
    # vault globals, so these dispatch before _vault_lock in do_GET/do_POST.
    # Auth is still checked here; the room vault comes from the session,
    # never from the request.
    def _mmo_user(self):
        """Authenticated MMO identity, or None. Local mode: "local"."""
        if not PUBLIC_MODE:
            return "local"
        user = self._session_user()
        if user:
            return user
        if self._write_key_ok():
            return _owner_username()  # write key = owner's master bypass
        return None

    def _mmo_vault(self, username):
        """Room vault for this identity: the Commons vault when the user
        plays in the Commons, else the user's own vault (a solo room)."""
        if not PUBLIC_MODE or not username:
            return "local"
        return _vault_id_for(username) or username

    def _do_mmo_impl(self, path, is_post):
        user = self._mmo_user()
        if user is None:
            return self._send_json({"ok": False, "error": "login required"},
                                   401)
        vault_id = self._mmo_vault(user)
        if path == "/api/mmo/players" and not is_post:
            q = parse_qs(urlparse(self.path).query)
            map_file = _safe_name((q.get("file") or [""])[0])
            if not map_file:
                return self._send_json({"ok": False, "error": "file required"},
                                       400)
            _presence_touch(user)
            return self._send_json({"ok": True, "file": map_file,
                                    "players": _mmo_snapshot(vault_id, map_file,
                                                             exclude=user)})
        if path in ("/api/mmo/position", "/api/mmo/leave") and is_post:
            if not self._is_json_request():
                return self._send_json({"ok": False, "error": "Content-Type must be application/json"}, 415)
            if not self._same_origin_ok():
                return self._send_json({"ok": False, "error": "origin/host check failed"}, 403)
            body = self._read_json(max_bytes=4096)
            if body is None or not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad JSON"}, 400)
            map_file = _safe_name(body.get("file"))
            if not map_file:
                return self._send_json({"ok": False, "error": "file required"},
                                       400)
            if path == "/api/mmo/leave":
                with _mmo_lock:
                    room = _mmo_rooms.get((vault_id, map_file))
                    if room:
                        room.pop(user, None)
                return self._send_json({"ok": True, "players": []})
            # /api/mmo/position — record + return the other live players in
            # the same round trip, so one request per tick does both ways.
            try:
                x = int(body.get("x"))
                y = int(body.get("y"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "x/y ints required"}, 400)
            # v6.5: grown maps run past MAP_MAX — presence must follow
            if not (0 <= x < GROW_MAX and 0 <= y < GROW_MAX):
                return self._send_json({"ok": False, "error": "x/y out of range"}, 400)
            hero_tile = body.get("hero_tile")
            if hero_tile is not None and not isinstance(hero_tile, int):
                hero_tile = None
            facing = body.get("facing") or "down"
            if facing not in _MMO_FACINGS:
                facing = "down"
            now = time.time()
            with _mmo_lock:
                room = _mmo_rooms.setdefault((vault_id, map_file), {})
                _mmo_prune(room, now)
                room[user] = {"x": x, "y": y, "hero_tile": hero_tile,
                              "facing": facing, "seen": now}
            _presence_touch(user)
            return self._send_json({"ok": True, "file": map_file,
                                    "players": _mmo_snapshot(vault_id, map_file,
                                                             exclude=user),
                                    "you": {"user": user, "x": x, "y": y,
                                            "hero_tile": hero_tile,
                                            "facing": facing}})
        return self._send_json({"ok": False, "error": "not found"}, 404)

    # -- v6.5: friend codes + map sharing -----------------------------------
    # Runs UNDER _vault_lock (normal dispatch) — the copy path writes vault
    # files and the join path flips users.json, so it serializes with every
    # other vault request. Session-only: friendship is account-to-account,
    # so the write key (a master bypass, not an account) can't friend.
    def _friends_user(self):
        """Authenticated friends identity, or None. Local mode: None —
        friends need accounts."""
        if not PUBLIC_MODE:
            return None
        return self._session_user()

    def _do_friends_impl(self, path, body, is_post):
        me = self._friends_user()
        if me is None:
            if not PUBLIC_MODE:
                return self._send_json({"ok": False, "error": "friends need accounts — this server runs single-player"}, 501)
            return self._send_json({"ok": False, "error": "login required"}, 401)
        if path == "/api/friends" and not is_post:
            store = _friends_load()
            fl = store.get("friends") or {}
            mine = sorted(fl.get(me) or [])
            # Code VALUES never come back — metadata + revoke id only.
            # The id is the stored hash: knowing it can't redeem anything
            # (redeem needs the 8-char code value, never the hash).
            codes = [{"id": k, "kind": v.get("kind"), "file": v.get("file"),
                      "created": v.get("created"), "expires": v.get("expires"),
                      "used_by": v.get("used_by")}
                     for k, v in (store.get("codes") or {}).items()
                     if isinstance(v, dict) and v.get("from") == me
                     and not v.get("revoked")]
            shares = store.get("shares") or []
            out = [s for s in shares if s.get("from") == me]
            inc = [s for s in shares if s.get("to") == me]
            return self._send_json({"ok": True, "friends": mine, "codes": codes,
                                    "shares_out": out, "shares_in": inc})
        if not is_post:
            return self._send_json({"ok": False, "error": "not found"}, 404)
        if not isinstance(body, dict):
            return self._send_json({"ok": False, "error": "bad JSON"}, 400)

        if path == "/api/friends/code":
            kind = body.get("kind") or "friend"
            if kind not in ("friend", "map", "link"):
                return self._send_json({"ok": False, "error": 'kind must be "friend", "map", or "link"'}, 400)
            store = _friends_load()
            live = [v for v in (store.get("codes") or {}).values()
                    if isinstance(v, dict) and v.get("from") == me
                    and not v.get("used_by") and not v.get("revoked")]
            if len(live) >= _FRIENDS_MAX_CODES:
                return self._send_json({"ok": False, "error": "too many live codes — revoke an old one first"}, 400)
            rec = {"from": me, "kind": kind, "file": None, "vault": None,
                   "created": int(time.time()),
                   "expires": int(time.time()) + _FRIEND_CODE_TTL,
                   "used_by": None, "revoked": False}
            if kind in ("map", "link"):
                # v6.4.18 (#16): a link code carries a map exactly like a
                # map code; only the redeem differs (copy only — no
                # friendship, no Commons flip). Same validation.
                file = _safe_name(body.get("file"))
                if not file or not file.endswith(".json"):
                    return self._send_json({"ok": False, "error": "file required — pick a .json map"}, 400)
                if ".variant-" in file:
                    return self._send_json({"ok": False, "error": "share the map itself, not a variant"}, 400)
                vault_id = _vault_id_for(me)
                if not os.path.isfile(os.path.join(_vault_dir_for(vault_id), file)):
                    return self._send_json({"ok": False, "error": "map not found in your current world"}, 404)
                rec["file"] = file
                rec["vault"] = vault_id
            code = None
            for _ in range(5):  # hash collision: regenerate, don't overwrite
                cand = _friend_code_new()
                key = _friend_code_hash(_friend_code_norm(cand))
                if key not in (store.get("codes") or {}):
                    code, code_id = cand, key
                    break
            if code is None:
                return self._send_json({"ok": False, "error": "couldn't mint a code — try again"}, 500)
            store.setdefault("codes", {})[code_id] = rec
            _friends_save(store)
            # The code VALUE is never logged — only the kind and the map.
            _log_event(f"friend code issued by {me} ({kind}"
                       + (f" {rec['file']}" if kind in ("map", "link") else "") + ")")
            return self._send_json({"ok": True, "code": code, "id": code_id,
                                    "kind": kind, "file": rec["file"],
                                    "expires": rec["expires"]})

        if path == "/api/friends/link-preview":
            # v6.4.18 (#16): what a share link would deliver, before the
            # player says yes. Session-only (this impl), POST bucket
            # bounds guessing. Only a LIVE link code answers, and only
            # with {from, file, kind} — invalid/used/revoked/expired/
            # malformed/not-a-link all get the one-message error, so
            # the preview is no oracle. The code value is never logged.
            normed = _friend_code_norm(body.get("code"))
            store = _friends_load() if normed else None
            rec = (store.get("codes") or {}).get(_friend_code_hash(normed)) if normed else None
            if (not isinstance(rec, dict) or rec.get("used_by") or rec.get("revoked")
                    or rec.get("kind") != "link"
                    or not isinstance(_load_users().get(rec.get("from")), dict)):
                return self._send_json({"ok": False, "error": "code invalid or expired"}, 400)
            src_file = _safe_name(rec.get("file"))
            vault_id = rec.get("vault")
            if (not src_file or not src_file.endswith(".json")
                    or (vault_id != _COMMONS_VAULT
                        and vault_id != rec.get("from"))):
                return self._send_json({"ok": False, "error": "code invalid or expired"}, 400)
            return self._send_json({"ok": True, "from": rec.get("from"),
                                    "file": src_file, "kind": "link"})

        if path == "/api/friends/redeem":
            normed = _friend_code_norm(body.get("code"))
            if not normed:
                return self._send_json({"ok": False, "error": "that code doesn't look right — 8 letters and numbers, like XXXX-XXXX"}, 400)
            store = _friends_load()
            rec = (store.get("codes") or {}).get(_friend_code_hash(normed))
            # One message for unknown/used/revoked/expired: no oracle for
            # guessing which codes exist (the POST bucket bounds guessing).
            if not isinstance(rec, dict) or rec.get("used_by") or rec.get("revoked"):
                return self._send_json({"ok": False, "error": "code invalid or expired"}, 400)
            frm = rec.get("from")
            if frm == me:
                return self._send_json({"ok": False, "error": "that's your own code — give it to a friend"}, 400)
            if not isinstance(_load_users().get(frm), dict):
                return self._send_json({"ok": False, "error": "code invalid or expired"}, 400)
            kind = rec.get("kind")
            if kind in ("map", "link"):
                # Validate the stored record like untrusted input — the
                # store is server-written, but a hand-edited file must
                # never steer a path outside the vaults.
                vault_id = rec.get("vault")
                src_file = _safe_name(rec.get("file"))
                # A minted record names the issuer's own vault (or the
                # Commons) — anything else is a hand-edited store
                # steering a copy out of a third vault. Refuse.
                if vault_id != _COMMONS_VAULT and vault_id != frm:
                    return self._send_json({"ok": False, "error": "code invalid or expired"}, 400)
                if not src_file or not src_file.endswith(".json"):
                    return self._send_json({"ok": False, "error": "code invalid or expired"}, 400)
                src_path = os.path.join(_vault_dir_for(vault_id), src_file)
                if not os.path.isfile(src_path):
                    return self._send_json({"ok": False, "error": "that map is gone — ask your friend for a fresh code"}, 410)
                # Deliver FIRST, consume LAST: if delivery fails the code
                # stays live and the friend can retry with a fresh one.
                # v6.4.18 (#16): only a MAP code joins the Commons. A
                # LINK code always delivers a private copy — opening a
                # link must never flip the opener's world.
                if vault_id == _COMMONS_VAULT and kind == "map":
                    # JOIN: the shared world — my world flips to the
                    # Commons and the map opens there. (Only a redeem the
                    # friend performs themselves ever flips their world.)
                    users = _load_users()
                    users[me]["world"] = "commons"
                    _save_users(users)
                    _friends_add(store, me, frm)
                    rec["used_by"] = me
                    store.setdefault("shares", []).append(
                        {"from": frm, "to": me, "kind": "join",
                         "file": src_file, "src_file": src_file,
                         "src_vault": vault_id, "at": int(time.time())})
                    _friends_save(store)
                    _log_event(f"{me} joined {frm}'s Commons map {src_file} via friend code")
                    return self._send_json({"ok": True, "friend": frm, "kind": "join",
                                            "world": "commons", "file": src_file})
                ok, new_file = _friends_copy_map(vault_id, src_file, me, frm)
                if not ok:
                    return self._send_json({"ok": False, "error": new_file}, 500)
                # v6.4.18 (#16): a link delivers the world only — no
                # forced friendship. Map codes keep theirs.
                if kind == "map":
                    _friends_add(store, me, frm)
                rec["used_by"] = me
                store.setdefault("shares", []).append(
                    {"from": frm, "to": me, "kind": "copy", "file": new_file,
                     "src_file": src_file, "src_vault": vault_id,
                     "via": "link" if kind == "link" else "code",
                     "at": int(time.time())})
                _friends_save(store)
                _log_event(f"{me} received {src_file} from {frm} via "
                           + ("share link" if kind == "link" else "friend code")
                           + f" (as {new_file})")
                return self._send_json({"ok": True, "friend": frm,
                                        "kind": "link-copy" if kind == "link" else "copy",
                                        "file": new_file, "src": src_file})
            if kind != "friend":
                return self._send_json({"ok": False, "error": "code invalid or expired"}, 400)
            # Plain friend code — the friendship is the whole delivery.
            already = _friends_are_friends(store, me, frm)
            _friends_add(store, me, frm)
            rec["used_by"] = me
            _friends_save(store)
            _log_event(f"{me} and {frm} are friends now (friend code)")
            return self._send_json({"ok": True, "friend": frm, "kind": "friend",
                                    "already": already})

        if path == "/api/friends/revoke":
            cid = str(body.get("id") or "")
            store = _friends_load()
            rec = (store.get("codes") or {}).get(cid)
            if not isinstance(rec, dict) or rec.get("from") != me:
                return self._send_json({"ok": False, "error": "code not found"}, 404)
            if rec.get("used_by"):
                return self._send_json({"ok": False, "error": "that code was already used"}, 400)
            rec["revoked"] = True
            _friends_save(store)
            return self._send_json({"ok": True})

        if path == "/api/friends/unfriend":
            other = str(body.get("friend") or "").strip().lower()
            if not _valid_username(other):
                return self._send_json({"ok": False, "error": "no such friend"}, 400)
            store = _friends_load()
            if not _friends_are_friends(store, me, other):
                return self._send_json({"ok": False, "error": "not friends"}, 400)
            _friends_remove(store, me, other)
            _friends_save(store)
            # Delivered copies stay — they're the recipient's own files
            # now; unfriend only ends the relationship (and future shares).
            _log_event(f"{me} unfriended {other}")
            return self._send_json({"ok": True})

        if path == "/api/friends/share":
            other = str(body.get("friend") or "").strip().lower()
            file = _safe_name(body.get("file"))
            if not _valid_username(other):
                return self._send_json({"ok": False, "error": "no such friend"}, 400)
            if other == me:
                return self._send_json({"ok": False, "error": "that's you — the map is already yours"}, 400)
            store = _friends_load()
            if not _friends_are_friends(store, me, other):
                return self._send_json({"ok": False, "error": "not friends yet — send them a friend code first"}, 403)
            if not file or not file.endswith(".json"):
                return self._send_json({"ok": False, "error": "file required — pick a .json map"}, 400)
            vault_id = _vault_id_for(me)
            src_path = os.path.join(_vault_dir_for(vault_id), file)
            if not os.path.isfile(src_path):
                return self._send_json({"ok": False, "error": "map not found in your current world"}, 404)
            if not isinstance(_load_users().get(other), dict):
                return self._send_json({"ok": False, "error": "that friend's account is gone"}, 400)
            if vault_id == _COMMONS_VAULT:
                # JOIN pointer: the friend opens it when they choose — no
                # silent world flip (only a code redeem they perform does).
                store.setdefault("shares", []).append(
                    {"from": me, "to": other, "kind": "join", "file": file,
                     "src_file": file, "src_vault": vault_id,
                     "at": int(time.time())})
                _friends_save(store)
                _log_event(f"{me} shared Commons map {file} with {other} (join)")
                return self._send_json({"ok": True, "kind": "join",
                                        "world": "commons", "file": file})
            ok, new_file = _friends_copy_map(vault_id, file, other, me)
            if not ok:
                return self._send_json({"ok": False, "error": new_file}, 500)
            store.setdefault("shares", []).append(
                {"from": me, "to": other, "kind": "copy", "file": new_file,
                 "src_file": file, "src_vault": vault_id,
                 "at": int(time.time())})
            _friends_save(store)
            _log_event(f"{me} shared {file} with {other} (as {new_file})")
            return self._send_json({"ok": True, "kind": "copy", "file": new_file})

        return self._send_json({"ok": False, "error": "not found"}, 404)

    # -- GET ---------------------------------------------------------------
    def do_GET(self):
        if not _rate_ok("GET", self._client_ip()):
            return self._send_json({"ok": False, "error": "slow down"}, 429)
        path = urlparse(self.path).path
        self._outgoing_cookies = []
        # v5.28: Melody's endpoints skip the vault lock — the agent is
        # fully file-based (per-user melody/ dir, no game globals), so
        # serializing it would stall the server through every brain call
        # (Repair Law 17). Auth is still checked inside the handler.
        if path.startswith("/api/melody/"):
            return self._do_melody_impl(path, is_post=False)
        # v6.5 (MMORPG stage 1): presence/position sync skips the vault lock
        # — in-memory only, no vault globals (same precedent as Melody).
        # Auth is checked inside the handler.
        if path.startswith("/api/mmo/"):
            return self._do_mmo_impl(path, is_post=False)
        # v5.61: her true-form art is static game art (like the app icon),
        # not vault data — serve it without the public-mode auth gate so the
        # page can paint her portrait + sprite before and after login.
        if path.startswith("/api/melody-trueform/"):
            return self._do_GET_impl(path)
        # v5.61: Cortana relay is read-only — stateful paths get a 403 here.
        # (kept after the static-art exemptions above: public art stays public)
        if SERVER_ROLE == "cortana" and not _relay_allowed(path):
            return self._send_json({"ok": False,
                                    "error": "Cortana relay is read-only; use Harley for stateful requests"},
                                   403)
        # v5.29: thumbnails are vault-scoped but never serialize the expensive
        # work (Repair Laws 16/17/18 — see _snapshot_tile_art). Auth is
        # still checked; the handler activates the caller's vault under the
        # lock just long enough to snapshot the art + the caller's own cache
        # dict, then encodes lock-free. The old lock-free read of the global
        # AssetManager could serve and cache one player's private art to
        # another (same custom tile id, different images).
        if PUBLIC_MODE and path.startswith("/api/thumb/"):
            if not self._session_user() and not self._write_key_ok():
                return self._send_json({"ok": False, "error": "login required"}, 401)
            return self._thumb_impl(path)
        # Auth break-test: /api/auth/* never touches game globals —
        # _auth_activate says so itself ("manage their own gates") and
        # the handlers use only users.json + their own fine-grained
        # locks. Holding the vault lock through a slow auth request
        # (a hung login, a slow SMTP send) froze the whole game's API
        # behind it — proven: /api/auth/me waited 28s behind a sleeping
        # login. Auth requests serialize on their own lock instead
        # (same users.json safety as before), and the game never waits
        # on them. Melody/MMO precedent, Repair Law 17.
        if PUBLIC_MODE and path.startswith("/api/auth/"):
            _auth_lock.acquire()
            try:
                if not self._auth_activate(path):
                    return
                return self._do_GET_impl(path)
            finally:
                _auth_lock.release()
        # v5.27: public mode serializes /api/* on the vault lock — one
        # request's globals can never bleed into another's.
        if PUBLIC_MODE and path.startswith("/api/"):
            _vault_lock.acquire()
            try:
                if not self._auth_activate(path):
                    return
                return self._do_GET_impl(path)
            finally:
                _vault_lock.release()
        return self._do_GET_impl(path)

    def _thumb_impl(self, path):
        """v5.29: vault-scoped thumbnail serving (see _snapshot_tile_art).

        The vault lock is held only for the snapshot — auth, vault
        activation, and the art copy. The resize + PNG encode runs after the
        lock is released (Law 17), and bytes are written only to the
        captured vault dict (Law 18). Failures are never cached, so a
        transient miss retries clean on the next request.
        """
        if not core.PIL_AVAILABLE:
            return self._send_json({"ok": False, "error": "no thumbnail"}, 404)
        try:
            tid = int(path.rsplit("/", 1)[1])
        except ValueError:
            return self._send_json({"ok": False, "error": "bad tile id"}, 400)
        q = parse_qs(urlparse(self.path).query)
        frame_q = q.get("frame", ["-"])[0] if "frame" in q else "-"
        if PUBLIC_MODE:
            _vault_lock.acquire()
            try:
                if not self._auth_activate(path):
                    return
                snap = _snapshot_tile_art(tid, frame_q)
            finally:
                _vault_lock.release()
        else:
            snap = _snapshot_tile_art(tid, frame_q)
        if snap is None:
            return self._send_json({"ok": False, "error": "no thumbnail"}, 404)
        return self._serve_thumb_snapshot(snap)

    def _serve_thumb_snapshot(self, snap):
        kind, payload, cache, key = snap
        data = cache.get(key)
        if data is None:
            # off-lock: the expensive part (Law 17). The payload is a
            # private copy, so no vault switch can pull it out from under us.
            try:
                if kind == "color":
                    thumb = core.Image.new("RGBA", (64, 64), payload)
                else:
                    thumb = payload.resize((64, 64), core.Image.Resampling.NEAREST)
                buf = io.BytesIO()
                thumb.save(buf, "PNG")
                data = buf.getvalue()
            except Exception:
                return self._send_json({"ok": False, "error": "no thumbnail"}, 404)
            # write ONLY to the captured vault dict — the global
            # _thumb_cache may have been rebound to another vault while we
            # were encoding (Law 18). Only successes are cached (Law 16).
            try:
                if len(cache) >= _THUMB_CACHE_MAX:
                    cache.pop(next(iter(cache)), None)
            except RuntimeError:
                pass  # sibling thread mid-evict; skip eviction this once
            cache[key] = data
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(data)))
        # v5.38.1: PRIVATE, not public — these bytes are vault-scoped (two
        # users can hold different private art for the same tile id at the
        # same URL). "public" would let a shared cache serve one vault's
        # thumbnails to another. Browsers still cache per-user.
        self.send_header("Cache-Control", "private, max-age=86400")
        self.end_headers()
        self.wfile.write(data)

    def _serve_editor(self, shell_on):
        payload = _get_editor_payload(shell_on)
        if payload is None:
            self.send_response(500)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(b"editor.html not found next to crumbs_hud.py")
            return

        use_gzip = _accepts_gzip(self.headers.get("Accept-Encoding", ""))
        body = payload["gzipped"] if use_gzip else payload["body"]
        # Validators describe the actual representation, so gzip and identity
        # responses cannot incorrectly validate against each other.
        etag = payload["etag_gzip"] if use_gzip else payload["etag_identity"]
        cache_control = "private, no-cache, must-revalidate"
        if _etag_matches(self.headers.get("If-None-Match", ""), etag):
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache_control)
            self.send_header("Vary", "Accept-Encoding")
            self.end_headers()
            return

        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", cache_control)
        self.send_header("Vary", "Accept-Encoding")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
        self.end_headers()
        self.wfile.write(body)

    def _serve_command_center(self):
        """Command Center Stage 2: owner-only page, same serving pattern
        as _serve_editor (cache/stamp/gzip/ETag via _get_command_payload).

        Route gate (server-side): owner session -> serve the page;
        logged-in non-owner -> 404 (not 403 — don't confirm the route
        exists); not logged in -> serve the page, which boots to the
        login overlay. All data APIs enforce owner anyway, so an
        unauthenticated visitor sees a login form and nothing else.
        """
        user = self._session_user()
        if user and not self._is_owner_session():
            return self._send_json({"ok": False, "error": "not found"}, 404)
        payload = _get_command_payload()
        if payload is None:
            self.send_response(500)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(b"command-center.html not found next to crumbs_hud.py")
            return

        use_gzip = _accepts_gzip(self.headers.get("Accept-Encoding", ""))
        body = payload["gzipped"] if use_gzip else payload["body"]
        # Validators describe the actual representation, so gzip and identity
        # responses cannot incorrectly validate against each other.
        etag = payload["etag_gzip"] if use_gzip else payload["etag_identity"]
        cache_control = "private, no-cache, must-revalidate"
        if _etag_matches(self.headers.get("If-None-Match", ""), etag):
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache_control)
            self.send_header("Vary", "Accept-Encoding")
            self.end_headers()
            return

        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", cache_control)
        self.send_header("Vary", "Accept-Encoding")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
        self.end_headers()
        self.wfile.write(body)

    def _do_GET_impl(self, path):
        if path == "/":
            return self._serve_editor(TESTER_SHELL)
        elif path == "/classic":
            # v5.61: direct route to the existing HUD for regression
            # testing. Not a URL secret — normal auth still gates everything.
            return self._serve_editor(False)
        elif path == "/command":
            # Command Center Stage 2: owner-only page; the gate lives
            # in _serve_command_center (non-owner -> 404).
            return self._serve_command_center()
        elif path == "/manifest.webmanifest":
            try:
                with open(os.path.join(SCRIPT_DIR, "manifest.webmanifest"), "rb") as f:
                    body = f.read()
            except FileNotFoundError:
                return self._send_json({"ok": False, "error": "manifest not found"}, 404)
            self.send_response(200)
            self.send_header("Content-Type", "application/manifest+json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(body)
        elif path == "/service-worker.js":
            try:
                with open(os.path.join(SCRIPT_DIR, "service-worker.js"), "rb") as f:
                    body = f.read()
            except FileNotFoundError:
                return self._send_json({"ok": False, "error": "service worker not found"}, 404)
            self.send_response(200)
            self.send_header("Content-Type", "application/javascript; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Service-Worker-Allowed", "/")
            self.end_headers()
            self.wfile.write(body)
        elif path == "/api/health":
            # v5.27: no auth — the page checks this before deciding whether
            # to show the login overlay.
            try:
                import melody_agent as _ma
                _mel = ("brain" if _ma.brain_status().get("last_call", {})
                        .get("outcome") == "success" else "guide")
            except Exception:
                _mel = "guide"
            self._send_json({"ok": True, "version": APP_VERSION,
                             "mel_mode": _mel,
                             "public_mode": PUBLIC_MODE,
                             "tester_shell": TESTER_SHELL,
                             "persistence_warning": _persistence_warning(),
                             "instance": INSTANCE_ID})
        elif path == "/api/launcher-version":
            # v5.62: no auth — lets the mobile launchers check for wrapper
            # updates. Bump LAUNCHER_VERSION_* when shipping a new wrapper;
            # drop the new APK next to the server as crumbs-world-launcher.apk
            # (served statically) and point apk_url at it.
            self._send_json({"ok": True,
                             "android_version": LAUNCHER_VERSION_ANDROID,
                             "android_apk_url": LAUNCHER_APK_URL,
                             "ios_version": LAUNCHER_VERSION_IOS})
        elif path == "/api/auth/me":
            # v5.27: no auth — reports the login state, never 401s.
            u = self._session_user()
            if not u:
                self._send_json({"ok": True, "logged_in": False,
                                 "public_mode": PUBLIC_MODE})
            else:
                rec = _load_users().get(u) or {}
                self._send_json({"ok": True, "logged_in": True, "username": u,
                                 "is_owner": bool(rec.get("is_owner")),
                                 "world": rec.get("world", "private"),
                                 "email": rec.get("email", ""),
                                 "totp_enabled": bool(rec.get("totp_enabled"))})
        elif path == "/api/friends":
            # v6.5: friends list + my live codes (metadata only) +
            # shares in/out. Session-only; see _do_friends_impl.
            return self._do_friends_impl(path, None, is_post=False)
        elif path == "/api/feedback/inbox":
            if not self._is_owner_session():
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            reports = _feedback_reports()
            self._send_json({"ok": True, "reports": reports,
                             "unread": sum(1 for r in reports if not r.get("owner_seen"))})
        elif path == "/api/feedback/notifications":
            username = self._session_user()
            if not username:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            replies = []
            for report in _feedback_reports():
                if report.get("user") == username and report.get("replies") and not report.get("player_seen"):
                    replies.append({"id": report.get("id"), "category": report.get("category"),
                                    "replies": report.get("replies", [])})
            self._send_json({"ok": True, "notifications": replies, "unread": len(replies)})
        elif path == "/api/feedback/clip":
            # v5.66.3: owner-only clip playback for the feedback inbox.
            # The id is resolved through the report metadata first — the
            # file path is never built from raw user input.
            if not self._is_owner_session():
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            q = parse_qs(urlparse(self.path).query)
            rid = str((q.get("id") or [""])[0])[:128]
            report = next((r for r in _feedback_reports()
                           if str(r.get("id")) == rid and r.get("has_clip")), None)
            if not report:
                return self._send_json({"ok": False, "error": "clip not found"}, 404)
            ext = str(report.get("clip_ext") or "webm").strip().lower()
            if ext not in ("mp4", "webm"):
                ext = "webm"
            fp = os.path.join(BUG_REPORT_DIR, str(report["id"]) + "." + ext)
            try:
                with open(fp, "rb") as f:
                    data = f.read()
            except OSError:
                return self._send_json({"ok": False, "error": "clip not found"}, 404)
            self.send_response(200)
            self.send_header("Content-Type",
                             "video/mp4" if ext == "mp4" else "video/webm")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            return self.wfile.write(data)
        elif path == "/api/auth/users":
            # v5.27: owner-only account list.
            if not self._is_owner_session() and not self._write_key_ok():
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            users = _load_users()
            self._send_json({"ok": True, "users": [
                {"username": n, "created": (r or {}).get("created"),
                 "is_owner": bool((r or {}).get("is_owner"))}
                for n, r in sorted(users.items())]})
        elif path == "/api/auth/devices":
            # v5.56: owner-only registered-device list. Token hashes never
            # leave the server; "this_device" marks the caller's device.
            if not self._is_owner_session() and not self._write_key_ok():
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            users = _load_users()
            presented = self._get_cookie(_DEVICE_COOKIE)
            mine = _device_token_hash(presented) if presented else ""
            self._send_json({"ok": True, "devices": [
                {"id": d.get("id"), "label": d.get("label"),
                 "created": d.get("created"), "last_seen": d.get("last_seen"),
                 "this_device": bool(mine) and hmac.compare_digest(
                     str(d.get("token_hash", "")), mine)}
                for d in _owner_devices(users) if isinstance(d, dict)]})
        elif path == "/api/auth/presence":
            # Command Center Stage 2: owner-only presence list.
            # In-memory only — users seen (authed /api/* request)
            # within the last N minutes (default 5, ?minutes= clamps
            # to 1–60). No level/class data exists — username +
            # last-seen + world only (cc-q4 default: dropped for v1).
            if not self._is_owner_session() and not self._write_key_ok():
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            q = parse_qs(urlparse(self.path).query)
            try:
                minutes = int((q.get("minutes") or ["5"])[0])
            except (TypeError, ValueError):
                minutes = 5
            minutes = max(1, min(60, minutes))
            now = int(time.time())
            cutoff = now - minutes * 60
            users = _load_users()
            with _presence_lock:
                seen = {u: t for u, t in _presence_seen.items()
                        if t >= cutoff}
                # Prune entries older than the widest window so the
                # map stays bounded between restarts.
                for u in [u for u, t in _presence_seen.items()
                          if t < now - 3600]:
                    del _presence_seen[u]
            present = [{"username": u, "last_seen": t,
                        "world": (users.get(u) or {}).get("world", "private")}
                       for u, t in sorted(seen.items(),
                                          key=lambda kv: -kv[1])]
            self._send_json({"ok": True, "users": present,
                             "window_minutes": minutes})
        elif path == "/api/map":
            self._send_json(_map_state())
        elif path == "/api/semantic/pools":
            # v5.46: everything the client needs to paint meaning — tile
            # pools per terrain, the rule controls, the effective seed for
            # ghost-preview parity, and the logical-layer map.
            return self._send_json({"ok": True, "pools": _semantic_pools(),
                                    "names": _semantic_names(),
                                    "settings": world.semantic_settings,
                                    "seed": _sem_effective_seed(),
                                    "terrains": list(core.SEM_TERRAINS),
                                    "logical_layers": core.LOGICAL_LAYERS})
        elif path == "/api/height-grid":
            # v5.10: per-cell numeric heights for shadows, tall faces,
            # the height overlay, and line-of-sight.
            # v5.42.1: cached by grid rev — undo/redo hits instead of a
            # ~1s recompute at 500x500.
            self._send_json({"w": world.width, "h": world.height,
                             "grid": _height_grid_cached()})
        elif path == "/api/portals":
            # v5.29: read-only pocket-map links — the editor GETs this one.
            self._send_json({"ok": True, "portals": _portals})
        elif path == "/api/neighbors":
            # v5.42: this map's edge links — read-only; the editor GETs this.
            self._send_json({"ok": True, "neighbors": _neighbors,
                             "edges": list(EDGES)})
        elif path == "/api/visibility":
            # v5.10: ?x=&y= — 2D bool grid of cells visible from (x, y)
            # via line_of_sight (fog-of-war lite for play mode).
            try:
                q = parse_qs(urlparse(self.path).query)
                vx, vy = int(q.get("x", [0])[0]), int(q.get("y", [0])[0])
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad x/y"}, 400)
            vis = _visibility_grid(world, vx, vy)
            self._send_json({"w": world.width, "h": world.height, "vis": vis})
        elif path == "/api/palette":
            sw = []
            for tid in sorted(assets.tiles):
                t = assets.tiles[tid]
                if t["type"] == "color" and t.get("category") == "tiles":
                    sw.append({"id": tid, "name": t["name"], "color": t.get("color"),
                               # v5.25: subcategory for the grouped palette
                               "subcategory": t.get("subcategory", "other"),
                               # v5.26: automatic display name
                               "display": core.display_name(t["name"])})
            self._send_json({"tiles": sw})
        elif path == "/api/sprites":
            sp = []
            for tid in sorted(assets.tiles):
                t = assets.tiles[tid]
                if t["type"] != "color":
                    sp.append({"id": tid, "name": t["name"], "type": t["type"],
                               "category": t.get("category", "objects"),
                               # v5.25: subcategory + preset drive the
                               # Characters tab and the object groupings
                               "subcategory": t.get("subcategory", "other"),
                               # v5.26: one home tab + automatic display name
                               "tab": core.tab_for_subcategory(
                                   t.get("subcategory", "other")),
                               "display": core.display_name(t["name"]),
                               "preset": t.get("preset"),
                               # v5.29: world/decor flavor for palette chips
                               # + placement defaults (additive; the tile's
                               # own value wins over the name guess)
                               "flavor": (t.get("flavor")
                                          or core.guess_flavor(t["name"],
                                                               t.get("preset")))})
            self._send_json({"tiles": sp})
        elif path == "/api/presets":
            # v3.0: tile function presets for the import picker
            self._send_json({"presets": [{"id": k, **v} for k, v in TILE_PRESETS.items()]})
        elif path == "/api/taxonomy":
            # v5.29: Law 15 — THE single routing table both sides share.
            # The server is the authority; the client fetches this at boot
            # and refreshes its local copy, so tabs/chips/labels can never
            # drift apart again.
            self._send_json({"ok": True, "taxonomy": core.taxonomy_table()})
        elif path == "/api/tile-traits":
            # v5.35: Phase 2 — per-tile-type traits (vault-wide). The client
            # caches this at boot; the morphing Tools panel edits through
            # POST below. Law 18: the file lives at this vault's root.
            self._send_json({"ok": True, "traits": _tile_traits})
        elif path == "/api/custom-tiles":
            # v3.0: imported tiles with animation metadata
            # v3.8: both shelves — shared first, then this device's
            self._send_json({"tiles": [_custom_public(e) for e in _shared_tiles + _custom_tiles]})
        elif path == "/api/patrols":
            # v3.4: patrol routes — [{id, tile_id, points}]
            self._send_json({"patrols": _patrols})
        elif path == "/api/missions/presets":
            # v5.12: Melody's preset library + difficulty tiers
            self._send_json({
                "ok": True,
                "presets": core.MISSION_PRESETS,
                "difficulties": [
                    {"n": n, "label": t["label"], "hazards": t["hazards"]}
                    for n, t in sorted(core.DIFFICULTY_TIERS.items())],
            })
        elif path == "/api/missions":
            # v5.12: missions for this map
            self._send_json({"ok": True,
                             "missions": [_mission_summary(m)
                                          for m in _missions]})
        elif path == "/api/items":
            # v5.13: this map's item library + what's lying on the ground
            cells = []
            for k, v in _item_cells.items():
                x, y = k.split(",")
                cells.append([int(x), int(y), v[0], v[1]])
            self._send_json({"ok": True, "items": _items, "cells": cells})
        elif path == "/api/npcs":
            # v5.13: this map's folks
            # v5.61: Melody's speech bubble rides her NPC record so the
            # client can draw it above her sprite.
            say = _melody_say_get()
            npcs_out = []
            for n in _npcs:
                if n.get("id") == _MELODY_PLAYER_ID and say:
                    n = dict(n)
                    n["say"] = say
                npcs_out.append(n)
            self._send_json({"ok": True, "npcs": npcs_out})
        elif path == "/api/inv":
            # v5.13: the hero's pack, coin, and hands
            self._send_json(_inv_state())
        elif path == "/api/missions/state":
            # v5.12: live run progress for the play HUD
            active = next((m for m in _missions if m.get("active")), None)
            self._send_json({
                "ok": True,
                "active": ({k: active[k] for k in
                            ("id", "name", "preset", "difficulty", "reward",
                             "best_medal", "best_steps") if k in active}
                           if active else None),
                "progress": _mission_run_text(),
                "danger": active.get("danger", []) if active else [],
                "won": bool(mission_run and mission_run["won"]),
                "failed": bool(mission_run and mission_run["failed"]),
                "result": (mission_run.get("result")
                           if mission_run else None),
            })
        elif path.startswith("/api/thumb/"):
            # v5.29: single serving path — vault-scoped snapshot + lock-free
            # encode (see _thumb_impl). The old inline cache keyed
            # (tid, frame) is gone: it collided across vaults and could go
            # stale under re-imported art (Laws 16/18).
            return self._thumb_impl(path)
        elif path == "/api/maps":
            # v5.6: rich entries — dims, modified time, description — for the picker
            # v6.4.22 (#17): additive manager fields (size, mtime,
            # current, readable); the old fields keep their meaning
            # for old clients. A damaged map or sidecar degrades to
            # an honest row, never a 500.
            out = []
            vdir = _vault_base()  # v5.27: each vault lists only its own maps
            try:
                _entries = sorted(os.listdir(vdir))
            except OSError:
                _entries = []
            for f in _entries:
                if f in _NON_MAPS or not os.path.isfile(os.path.join(vdir, f)):
                    continue
                if not (f.endswith(".json") or f.endswith(".txt")):
                    continue
                # v5.29: every canonical sidecar suffix stays out of the picker
                if f.endswith(_SIDECAR_SUFFIXES):
                    continue
                # v6.4.18 (#15): variants are arrangements of a map, not
                # worlds of their own — they list under their map only.
                if ".variant-" in f:
                    continue
                p = os.path.join(vdir, f)
                try:
                    _st = os.stat(p)
                    size, mtime = _st.st_size, int(_st.st_mtime)
                except OSError:
                    continue  # vanished mid-list — the next refresh is honest
                w = h = None
                readable = False
                if f.endswith(".json"):
                    try:
                        m = json.load(open(p))
                        if isinstance(m, dict):
                            w, h = m.get("width"), m.get("height")
                            readable = (isinstance(w, int)
                                        and not isinstance(w, bool)
                                        and isinstance(h, int)
                                        and not isinstance(h, bool)
                                        and w > 0 and h > 0)
                    except (OSError, ValueError):
                        pass
                else:
                    dims = _legacy_csv_dimensions(p)
                    if dims is None:
                        continue  # don't present arbitrary text/log files as worlds
                    w, h = dims
                    readable = True
                meta = {}
                try:
                    _doc = json.load(open(_rules_path(f)))
                    if isinstance(_doc, dict) and isinstance(_doc.get("meta"), dict):
                        meta = _doc["meta"]
                except (OSError, ValueError):
                    pass
                kind = meta.get("kind") or "overworld"  # v5.42: map kind
                if kind not in MAP_KINDS:
                    kind = "overworld"
                out.append({"file": f, "width": w, "height": h,
                            "modified": meta.get("modified") or mtime,
                            "description": meta.get("description") or "",
                            "kind": kind,
                            "size": size, "mtime": mtime,
                            "current": f == _current_map,
                            "readable": readable})
            self._send_json({"maps": out})
        elif path == "/api/variants":
            # v6.4.18 (#15): this map's variants in the caller's private
            # vault. Session-scoped by _auth_activate like /api/maps.
            me = self._session_user() if PUBLIC_MODE else None
            if PUBLIC_MODE and not me:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            _vq = parse_qs(urlparse(self.path).query)
            file = _safe_name((_vq.get("file") or [""])[0])
            if not file or not file.endswith(".json") or _is_variant_file(file):
                return self._send_json({"ok": False, "error": "file required — pick a .json map"}, 400)
            vdir = _variant_dir(me)
            base = _variant_base(file)
            variants = [_variant_meta(vdir, base, slug)
                        for slug in sorted(_variant_files(vdir, base))]
            variants.sort(key=lambda v: (v["created"], v["slug"]))
            self._send_json({"ok": True, "file": file, "variants": variants,
                             "max": _VARIANT_MAX})
        elif path == "/api/room/clipboard":
            # v6.4.23 (#10): this player's room clipboard (size + source
            # only — the grids stay server-side). Session-scoped like
            # /api/variants; the key comes from the session, so no
            # request field can reach another player's clipboard.
            _rk = _room_key_for(self)
            if _rk is None:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            with _room_clip_lock:
                _clip = _room_clipboards.get(_rk)
            self._send_json({"ok": True, "clipboard": _room_meta(_clip),
                             "max_cells": _ROOM_MAX_CELLS})
        elif path == "/api/biomes":
            self._send_json({"biomes": [{"id": k, "name": v["name"]} for k, v in core.BIOMES.items()]})
        elif path == "/api/rules":
            # v3.7: this build's game rules
            self._send_json({"ok": True, "rules": rules})
        elif path == "/api/game-rules":
            # v3.9: this build's game rules (goals, hazards, keys, messages)
            tids = set()
            for r in game_rules:
                for k in ("tile", "key", "door"):
                    if k in r:
                        tids.add(r[k])
            names = {str(t): assets.tiles[t]["name"]
                     for t in tids if t in assets.tiles}
            self._send_json({"ok": True, "rules": game_rules, "names": names})
        elif path == "/api/traits":
            # v4.0: this build's nature traits + the plain-words legend
            self._send_json({"ok": True, "traits": traits_grid,
                             "legend": TRAITS})
        elif path == "/api/object-names":
            # v5.1: per-instance names, "x,y" -> name
            self._send_json({"ok": True, "names": object_names})
        elif path == "/api/heroes":
            # v5.29: every hero-flagged instance, scan order (first = PC).
            self._send_json({"ok": True, "heroes": _hero_instances()})
        elif path == "/api/natural":
            # v5.0: the seed's own ground per cell — the eraser preview cache.
            # Falls back to the map's most common ground when seed unknown.
            self._send_json({"ok": True, "natural": _natural_grid()})
        elif path == "/api/world":
            # v4.0: this build's world profile (meter selectors, v4.1: sky)
            self._send_json({"ok": True, "world": world_profile})
        elif path == "/api/status":
            # v5.24: instance + version — the page uses these to tell a
            # freshly restarted server from the old process still
            # answering during the restart gap.
            self._send_json({"dirty": _save_state["dirty"],
                             "last_save": _save_state["last"],
                             "dirty_changes": _save_state.get("dirty_changes", 0),
                             "play": play["active"],
                             "instance": INSTANCE_ID,
                             "version": APP_VERSION,
                             # v5.47: the budget strip reads these — undo
                             # state is no longer invisible. In public mode
                             # _auth_activate already set `history` to the
                             # caller's own stack; local mode uses the
                             # ambient one.
                             "undo_depth": len(history.undo_stack),
                             "redo_depth": len(history.redo_stack),
                             # v5.25: the page reloads the tile strip when a
                             # boot-time art backfill lands.
                             "art_backfill": _ART_BACKFILL["state"],
                             "recovery": _recovery_brief()})
        elif path == "/api/history":
            # v6.4.15 (#6): undo/redo history labels for the History panel.
            # `history` is already the caller's own stack here — in public
            # mode _auth_activate set it per (user, vault), so one player's
            # steps never leak to another; local mode uses the ambient one.
            # Undo entries oldest->newest; each carries the undo_depth a
            # jump to that row reaches (the row's own step stays applied,
            # later steps are undone). Redo entries newest-undone first —
            # the first is the next redo — each with the depth a redo to
            # it reaches. Capped at 50 entries a side; the stacks cap at
            # 50 (25 on wide maps) anyway.
            def _hist_label(cmd):
                lab = getattr(cmd, "label", None)
                if lab:
                    return str(lab)
                if isinstance(cmd, core.MultiCommand):
                    sub = cmd.commands[0] if cmd.commands else None
                    return "stroke " + (getattr(sub, "layer", None) or "tiles")
                if isinstance(cmd, core.SetTileCommand):
                    return {"tiles": "paint ground",
                            "objects": "paint object",
                            "collision": "paint collision"}.get(
                                cmd.layer, "paint " + str(cmd.layer))
                if isinstance(cmd, core.MapSnapshotCommand):
                    return "generate"
                return "edit"
            _undo_list = list(history.undo_stack)[-50:]
            _redo_list = list(history.redo_stack)[-50:]
            _base = len(history.undo_stack) - len(_undo_list)
            _undo_out = [{"index": _base + i, "label": _hist_label(c),
                          "to": _base + i + 1}
                         for i, c in enumerate(_undo_list)]
            _redo_out = [{"index": i, "label": _hist_label(c),
                          "to": len(history.undo_stack) + i + 1}
                         for i, c in enumerate(reversed(_redo_list))]
            return self._send_json({"ok": True,
                                    "undo_depth": len(history.undo_stack),
                                    "redo_depth": len(history.redo_stack),
                                    "undo": _undo_out, "redo": _redo_out})

        elif path == "/api/recovery/status":
            # v5.22: Phase 3 — recovery state for the HUD (read-only).
            self._send_json(_recovery_status())
        elif path == "/api/log":
            # v5.6: server event log for debugging without watching the terminal
            q = parse_qs(urlparse(self.path).query)
            try:
                n = min(200, max(1, int((q.get("n") or ["100"])[0])))
            except ValueError:
                n = 100
            self._send_json({"events": list(_events)[-n:]})
        elif path == "/api/log/errors":
            if PUBLIC_MODE and not self._is_owner_session():
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            self._send_json({"ok": True, "errors": _runtime_errors(100)})
        elif path == "/api/backups":
            # v5.16: every save rotates a .backup — list them for restore.
            out = []
            vdir = _vault_base()  # v5.27: backups are per-vault
            for f in sorted(os.listdir(vdir)):
                if not f.endswith(".backup"):
                    continue
                try:
                    st = os.stat(os.path.join(vdir, f))
                except OSError:
                    continue
                out.append({"file": f[:-len(".backup")], "bytes": st.st_size,
                            "modified": int(st.st_mtime)})
            return self._send_json({"ok": True, "backups": out})
        elif path == "/api/entitlements":
            # v5.16: which art packs this device may load.
            catalog, granted = _pack_catalog()
            return self._send_json({"ok": True, "granted": sorted(granted),
                                    "catalog": catalog})
        elif path == "/api/export/preflight":
            q = parse_qs(urlparse(self.path).query)
            name = _safe_name((q.get("file") or [""])[0]) or _current_map
            target = (q.get("target") or [""])[0]
            report = _export_preflight(name, target)
            return self._send_json(report, 200 if report.get("ok") else 400)
        elif path == "/api/generation-presets":
            # v5.16: deterministic recipes — same seed, same map, every time.
            return self._send_json({
                "ok": True,
                "presets": [{"id": pid, "label": p["label"],
                             "biome": p["biome"], "blurb": p["blurb"]}
                            for pid, p in core.GENERATION_PRESETS.items()]})
        elif path == "/api/templates":
            # v5.16: template-* starter maps ship instant outcomes.
            out = []
            for f in sorted(os.listdir(SCRIPT_DIR)):
                if not (f.startswith("template-") and f.endswith(".json")):
                    continue
                try:
                    m = json.load(open(os.path.join(SCRIPT_DIR, f)))
                    w, h = int(m["width"]), int(m["height"])
                except (OSError, ValueError, KeyError, TypeError):
                    continue
                out.append({"file": f, "width": w, "height": h,
                            "label": f[len("template-"):-len(".json")]
                            .replace("-", " ").title()})
            return self._send_json({"ok": True, "templates": out})
        elif path == "/api/update/check":
            # v5.18: is there a newer build on the repo's main branch?
            # v5.21: the error names the failing leg (this server -> GitHub)
            # with a fix hint, and reports whether a rollback target exists.
            try:
                latest = _update_remote_version()
            except Exception as e:
                return self._send_json({"ok": False, "leg": "github",
                                        "error": f"this server couldn't reach GitHub ({e.__class__.__name__}: {str(e)[:100]})",
                                        "hint": _update_hint(e)})
            if not latest:
                return self._send_json({"ok": False, "leg": "github",
                                        "error": "GitHub answered but the version was unreadable"})
            disk = _update_disk_version()
            # v5.22.2: repair — the updater's file list grew after some
            # phones already updated (crumbs_recovery.py). If any update
            # file is missing from disk, offer a repair install even when
            # the version is current.
            missing = _update_missing_files()
            is_newer = _ver_tuple(latest) > _ver_tuple(APP_VERSION)
            return self._send_json({"ok": True, "current": APP_VERSION,
                                    "latest": latest,
                                    # v5.21.1: numeric compare — a stale
                                    # GitHub cache must never offer a
                                    # *downgrade* as an update.
                                    "available": is_newer or bool(missing),
                                    "repair": (not is_newer) and bool(missing),
                                    "missing_files": missing,
                                    "can_rollback": _update_can_rollback(),
                                    # v5.21.5: installed-but-not-restarted —
                                    # don't loop the install dialog; say restart.
                                    "disk_version": disk,
                                    "pending_restart": bool(disk and _ver_tuple(disk) > _ver_tuple(APP_VERSION))})
        elif path == "/api/update/changelog":
            # v5.21: what's new between this build and main, for the update
            # dialog — so the decision happens with the notes in front of you.
            try:
                entries = _update_changelog(APP_VERSION)
            except Exception as e:
                return self._send_json({"ok": False, "leg": "github",
                                        "error": f"couldn't fetch the changelog ({e.__class__.__name__})",
                                        "hint": _update_hint(e)})
            return self._send_json({"ok": True, "current": APP_VERSION,
                                    "entries": entries})
        elif path == "/api/export/tiled":
            # v5.16: Tiled (mapeditor.org) JSON + companion tileset.
            q = parse_qs(urlparse(self.path).query)
            name = _safe_name((q.get("file") or [""])[0]) or _current_map
            if _bad_map_name(name) or _is_variant_file(name) or name in _NON_MAPS:
                return self._send_json({"ok": False,
                                        "error": "cannot load map"}, 404)
            doc = _export_map_doc(name)
            if not doc:
                return self._send_json({"ok": False,
                                        "error": "cannot load map"}, 404)
            body = json.dumps(
                _tiled_doc(name, doc, _export_used_tiles(doc))).encode()
            base = name[:-5] if name.endswith(".json") else name
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Disposition",
                             f'attachment; filename="{base}.tiled.json"')
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return self.wfile.write(body)
        elif path == "/api/export/tileset.png":
            # v5.16: the 8-column art strip the Tiled export's gids name.
            q = parse_qs(urlparse(self.path).query)
            name = _safe_name((q.get("file") or [""])[0]) or _current_map
            if _bad_map_name(name) or _is_variant_file(name) or name in _NON_MAPS:
                return self._send_json({"ok": False,
                                        "error": "cannot load map"}, 404)
            doc = _export_map_doc(name)
            if not doc:
                return self._send_json({"ok": False,
                                        "error": "cannot load map"}, 404)
            png = _tileset_png_bytes(_export_used_tiles(doc))
            if not png:
                return self._send_json({"ok": False,
                                        "error": "no tiles or Pillow "
                                                 "unavailable"}, 400)
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Disposition",
                             'attachment; filename="crumbs-tileset.png"')
            self.send_header("Content-Length", str(len(png)))
            self.end_headers()
            return self.wfile.write(png)
        elif path == "/api/bundle/export":
            # v5.16: shareable .crumbs.zip — map + sidecars + Tiled + manifest.
            q = parse_qs(urlparse(self.path).query)
            name = _safe_name((q.get("file") or [""])[0]) or _current_map
            if _bad_map_name(name) or _is_variant_file(name) or name in _NON_MAPS:
                return self._send_json({"ok": False,
                                        "error": "cannot build bundle"}, 404)
            data, arcname = _build_bundle(name)
            if not data:
                return self._send_json({"ok": False,
                                        "error": "cannot build bundle"}, 404)
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Disposition",
                             f'attachment; filename="{arcname}"')
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            return self.wfile.write(data)
        elif path == "/api/export/png":
            # v5.6: full-res render of the map as a downloadable PNG
            q = parse_qs(urlparse(self.path).query)
            try:
                scale = min(8, max(1, int((q.get("scale") or ["4"])[0])))
            except ValueError:
                scale = 4
            img = _map_png(scale)
            if img is None:
                return self._send_json({"ok": False, "error": "Pillow unavailable"}, 500)
            buf = io.BytesIO()
            img.save(buf, "PNG")
            data = buf.getvalue()
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Content-Disposition",
                             'attachment; filename="crumbs-map.png"')
            self.end_headers()
            self.wfile.write(data)
        elif path == "/api/map/thumb":
            # v5.6: small PNG preview of any saved map, for the picker.
            # v5.42.1: rendered PNGs are cached on disk keyed by map file +
            # mtime — the picker re-fetches thumbs constantly and a 500x500
            # render is not cheap.
            q = parse_qs(urlparse(self.path).query)
            name = _safe_name((q.get("file") or [""])[0])
            if not name:
                return self._send_json({"ok": False, "error": "file required"}, 400)
            data = _map_thumb_bytes(name)
            if data is None:
                return self._send_json({"ok": False, "error": "cannot render"}, 404)
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "private, max-age=3600")
            self.end_headers()
            self.wfile.write(data)
        elif path == "/api/birth/log":
            # v5.51: the append-only edit log for birth certificates — the
            # raw material of the creation time-lapse. Read-only map data.
            self._send_json({"ok": True, "map": _current_map,
                             "w": world.width, "h": world.height,
                             "layers": list(_BIRTH_VISUAL_LAYERS),
                             "events": _birth_events})
        elif path == "/api/slots":
            # v5.6: play-session save slots for the current map
            self._send_json({"slots": _load_slots(), "map": _current_map})
        elif path in ("/icon-512.png", "/favicon.ico", "/favicon.png", "/apple-touch-icon.png", "/splash-logo-cw.jpg"):
            # v5.6: app icon / favicon (splash + home-screen icon)
            # v5.61: the Crumbs World shield for the login card
            fname = {"/splash-logo-cw.jpg":"splash-logo-cw.jpg","/apple-touch-icon.png":"apple-touch-icon.png","/favicon.png":"favicon.png"}.get(path, "icon-512.png")
            ctype = "image/jpeg" if fname.endswith(".jpg") else "image/png"
            try:
                with open(os.path.join(SCRIPT_DIR, fname), "rb") as f:
                    data = f.read()
            except OSError:
                return self._send_json({"ok": False, "error": "no icon yet"}, 404)
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "max-age=3600")
            self.end_headers()
            self.wfile.write(data)
        elif path.startswith("/api/melody-trueform/"):
            # v5.61: Melody's true-form art — her confirmed portrait + the
            # animated map-sprite frames. Whitelisted filenames only (no path
            # traversal); served for display, never registered as tiles.
            name = path.rsplit("/", 1)[-1]
            if name not in ("melody_trueform_portrait.png",
                            "melody_trueform_f0.png", "melody_trueform_f1.png",
                            "melody_trueform_f2.png", "melody_trueform_f3.png"):
                return self._send_json({"ok": False, "error": "not found"}, 404)
            try:
                with open(os.path.join(SCRIPT_DIR, "asset_library", name), "rb") as f:
                    data = f.read()
            except OSError:
                return self._send_json(
                    {"ok": False, "error": "art not installed yet — run Check for updates"}, 404)
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "max-age=3600")
            self.end_headers()
            self.wfile.write(data)
        else:
            self._send_json({"ok": False, "error": "not found"}, 404)

    # -- POST --------------------------------------------------------------
    def do_POST(self):
        # v5.16: abuse guards run before any mutation.
        if not _rate_ok("POST", self._client_ip()):
            return self._send_json({"ok": False, "error": "slow down"}, 429)
        path = urlparse(self.path).path
        self._outgoing_cookies = []
        # v5.28: Melody's endpoints skip the vault lock (see do_GET note) —
        # the agent never touches game globals, and a brain call can take
        # seconds. Auth is still checked inside the handler.
        if path.startswith("/api/melody/"):
            return self._do_melody_impl(path, is_post=True)
        # v6.5 (MMORPG stage 1): presence/position sync skips the vault lock
        # (see do_GET note). Auth is checked inside the handler.
        if path.startswith("/api/mmo/"):
            return self._do_mmo_impl(path, is_post=True)
        if SERVER_ROLE == "cortana" and not _relay_allowed(path):
            return self._send_json({"ok": False,
                                    "error": "Cortana relay is read-only; use Harley for stateful requests"},
                                   403)
        # Auth break-test: /api/auth/* never touches game globals —
        # _auth_activate says so itself ("manage their own gates") and
        # the handlers use only users.json + their own fine-grained
        # locks. Holding the vault lock through a slow auth request
        # (a hung login, a slow SMTP send) froze the whole game's API
        # behind it — proven: /api/auth/me waited 28s behind a sleeping
        # login. Auth requests serialize on their own lock instead
        # (same users.json safety as before), and the game never waits
        # on them. Melody/MMO precedent, Repair Law 17.
        if PUBLIC_MODE and path.startswith("/api/auth/"):
            _auth_lock.acquire()
            try:
                if not self._auth_activate(path):
                    return
                return self._do_POST_impl(path)
            finally:
                _auth_lock.release()
        # v5.27: public mode serializes /api/* on the vault lock — one
        # request's globals can never bleed into another's.
        if PUBLIC_MODE and path.startswith("/api/"):
            _vault_lock.acquire()
            try:
                if not self._auth_activate(path):
                    return
                return self._do_POST_impl(path)
            finally:
                _vault_lock.release()
        return self._do_POST_impl(path)

    def do_OPTIONS(self):
        # CORS preflight for the front-door token endpoints ONLY. Any other
        # path, or any origin but the exact front door, gets no CORS grant.
        path = urlparse(self.path).path
        if path not in ("/api/auth/token/issue", "/api/auth/token/issue-2fa"):
            return self._send_json({"ok": False, "error": "not found"}, 404)
        if (self.headers.get("Origin") or "").strip() != FRONTDOOR_ORIGIN:
            return self._send_json({"ok": False, "error": "origin not allowed"},
                                   403)
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", FRONTDOOR_ORIGIN)
        self.send_header("Access-Control-Allow-Methods", "POST")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _do_POST_impl(self, path):
        global traits_grid, hero_override  # v5.6: slots/load rebinds these
        global _current_map, mission_run  # v5.12: rename + mission runs
        global _gold, _item_cells  # v5.13: coin + ground items
        global _warp_guard  # v5.29: portal warps set/clear it in play endpoints
        if not self._is_json_request():
            return self._send_json({"ok": False, "error": "Content-Type must be application/json"}, 415)
        if path in ("/api/auth/token/issue", "/api/auth/token/issue-2fa"):
            # Front-door cross-site login: the Origin header must be the
            # exact front door — enforced here, server-side, not just via
            # CORS headers. Every other path keeps the same-origin check.
            if (self.headers.get("Origin") or "").strip() != FRONTDOOR_ORIGIN:
                return self._send_json({"ok": False, "error": "origin not allowed"}, 403)
        elif not self._same_origin_ok():
            return self._send_json({"ok": False, "error": "origin/host check failed"}, 403)
        # v5.27: the old blanket write-key gate is gone — _auth_activate
        # (public mode) already enforced session-or-write-key, and local
        # mode skips auth entirely. Update/restart keep their own
        # write-key checks below.
        body = self._read_json(max_bytes=(MAX_BUNDLE_JSON_BYTES
                                          if path == "/api/bundle/import"
                                          else MAX_JSON_BYTES))
        if body is None or not isinstance(body, dict):
            # QA 2026-09-19: a JSON list/string/number parsed fine but has no
            # .get — reject it here instead of dying mid-handler with a bare
            # dropped connection and a terminal traceback.
            return self._send_json({"ok": False, "error": "bad JSON"}, 400)

        # ---- v5.27: accounts ------------------------------------------------
        if path == "/api/auth/recovery/start":
            kind = str(body.get("kind") or "")
            method = str(body.get("method") or "")
            contact = _recovery_contact(method, body.get("contact"))
            username = str(body.get("username") or "").strip().lower()
            if kind not in ("username", "password") or not contact:
                error = ("enter the phone with country code, e.g. +15551234567"
                         if method == "phone" else
                         "enter a valid recovery email address")
                return self._send_json({"ok": False,
                                        "error": error}, 400)
            if kind == "password" and not _valid_username(username):
                return self._send_json({"ok": False,
                                        "error": "enter the username for password recovery"}, 400)
            if not _recovery_provider_ready(method):
                return self._send_json({"ok": False,
                                        "error": "recovery delivery is not configured on this server"}, 503)
            if not _recovery_send_allowed(method, contact):
                return self._send_json({"ok": False,
                                        "error": "recovery code limit reached; try later"}, 429)

            users = _load_users()
            if method == "email":
                matches = [name for name, rec in users.items()
                           if isinstance(rec, dict)
                           and str(rec.get("email") or "").strip().lower() == contact]
            else:
                matches = [name for name, rec in users.items()
                           if isinstance(rec, dict)
                           and _normalize_phone(rec.get("phone")) == contact]
            if kind == "password":
                matches = [name for name in matches if name == username]

            challenge = secrets.token_urlsafe(24)
            if matches:
                code = f"{secrets.randbelow(1_000_000):06d}"
                issued = _auth_recovery_issue(kind, matches, method,
                                              contact, code)
                if issued:
                    challenge = issued
                    threading.Thread(target=_auth_recovery_delivery_worker,
                                     args=(method, contact, code),
                                     name="crumbs-auth-recovery-delivery",
                                     daemon=True).start()
            # Same response for known and unknown accounts prevents account
            # discovery; provider readiness is server-wide, not per account.
            return self._send_json({"ok": True, "challenge": challenge,
                                    "message": "If the details match an account, a code will be sent. It expires in 10 minutes."}, 202)

        if path == "/api/auth/recovery/confirm":
            challenge = str(body.get("challenge") or "")
            code = str(body.get("code") or "").strip()
            if len(challenge) > 128 or not (code.isdigit() and len(code) == 6):
                return self._send_json({"ok": False,
                                        "error": "code invalid or expired; start again"}, 400)
            new_password = str(body.get("new_password") or "")
            with _auth_recovery_lock:
                pending = _auth_recovery_challenges.get(challenge)
            if pending and pending["kind"] == "password" and not (
                    _MIN_PASSWORD_LEN <= len(new_password) <= _MAX_PASSWORD_LEN):
                return self._send_json({"ok": False,
                                        "error": "new password must be 6-1024 characters"}, 400)
            rec = _auth_recovery_redeem(challenge, code)
            if not rec:
                return self._send_json({"ok": False,
                                        "error": "code invalid or expired; start again"}, 400)

            users = _load_users()
            names = [name for name in rec["usernames"]
                     if isinstance(users.get(name), dict)
                     and _auth_recovery_contact_hash(
                         rec["method"], _recovery_contact(
                             rec["method"], users[name].get(rec["method"])) or "")
                     == rec["contact_hash"]]
            if not names:
                return self._send_json({"ok": False,
                                        "error": "code invalid or expired; start again"}, 400)

            if rec["kind"] == "username":
                return self._send_json({"ok": True, "usernames": sorted(names)})

            # Reset the requested account only; the verified challenge is
            # single-use and session tokens are revoked immediately.
            username = names[0]
            account = users[username]
            salt = _new_salt()
            account["salt"] = salt
            account["hash"] = _hash_password(new_password, salt)
            account["token_version"] = int(account.get("token_version", 0)) + 1
            _save_users(users)
            _log_event(f"password reset through verified recovery for {username}")
            return self._send_json({"ok": True, "username": username})

        if path == "/api/auth/login":
            # brute-force armor: 5 tries/min/IP, then 429 with a cooldown.
            # Login-security package: failures are DISTINCT, not generic —
            # Lloyd's call (2026-11-15): this is a game, no financial data
            # sits behind accounts, and a player who mistyped their name
            # deserves to know which half failed. The rate limit stays.
            # v5.27.1 reports tries-left + retry_after so the login page
            # can show a counter and a cooldown timer.
            # Malformed requests (missing fields) get a 400 BEFORE
            # the rate limiter — they must not burn a login-bucket
            # slot (auth break-test A05/A18/A20).
            _attempt_user = str(body.get("username") or "").strip().lower()[:64]
            if not _attempt_user or not str(body.get("password") or ""):
                return self._send_json({"ok": False,
                                        "error": "enter a username and password"}, 400)
            allowed, tries_left, retry_after = _login_rate(self._client_ip())
            if not allowed:
                _log_auth_failure(self._client_ip(), _attempt_user,
                                  "rate_limited", tries_left,
                                  path="/api/auth/login")
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry_after}, 429)
            username = _attempt_user
            password = str(body.get("password") or "")
            users = _load_users()
            rec = users.get(username)
            if not isinstance(rec, dict):
                # Keep nonexistent-user login timing comparable while bounding
                # work for hostile oversized password fields.
                _hash_password(password if len(password) <= _MAX_PASSWORD_LEN
                               else "invalid", _new_salt())
                _log_auth_failure(self._client_ip(), username,
                                  "unknown_user", tries_left,
                                  path="/api/auth/login")
                return self._send_json({"ok": False, "error": "no such user",
                                        "tries_left": tries_left}, 401)
            if not _verify_password(password, rec):
                _log_auth_failure(self._client_ip(), username,
                                  "wrong_password", tries_left,
                                  path="/api/auth/login")
                return self._send_json({"ok": False, "error": "wrong password",
                                        "tries_left": tries_left}, 401)
            os.makedirs(_user_vault_dir(username), exist_ok=True)
            if rec.get("is_owner"):
                # v5.56: owner login is device-gated. A correct password
                # alone is never enough — the request must also present a
                # registered device token. The failure now SAYS so (and
                # points at the register flow) instead of hiding behind a
                # generic error.
                devices = _owner_devices(users)
                if not devices:
                    # Bootstrap: the first owner login enrolls this device
                    # (the one-time "backdoor"); strict after that.
                    dev, raw = _register_device(
                        users, username,
                        _device_label_from_ua(self.headers.get("User-Agent")))
                    self._queue_device_cookie(raw)
                    _log_event(f"{username} enrolled first device "
                               f"({dev['label']})")
                elif not _device_token_ok(users,
                                          self._get_cookie(_DEVICE_COOKIE)):
                    _log_auth_failure(self._client_ip(), username,
                                      "device_blocked", tries_left,
                                      path="/api/auth/login")
                    return self._send_json(
                        {"ok": False,
                         "error": "password correct — this device isn't registered",
                         "hint": "register this device from the login screen "
                                 "('new device? register it here') with a "
                                 "one-time code from a registered device",
                         "tries_left": tries_left}, 401)
            # v5.30: 2FA is optional per user. Password right but 2FA on?
            # No session yet — the client trades the challenge for one.
            if rec.get("totp_enabled"):
                challenge = _2fa_issue(username)
                _log_event(f"{username} passed password, 2FA challenge issued")
                return self._send_json({"ok": False, "need_2fa": True,
                                        "challenge": challenge})
            self._issue_session(username)
            _log_event(f"{username} logged in")
            return self._send_json({"ok": True, "username": username,
                                    "is_owner": bool(rec.get("is_owner")),
                                    "world": rec.get("world", "private"),
                                    "email": rec.get("email", ""),
                                    "totp_enabled": bool(rec.get("totp_enabled"))})

        if path == "/api/auth/device/login":
            # Command Center Stage 2: device-token login for the
            # walk-through bypass + GUI launcher. Body: {token}.
            # Same brute-force armor as /api/auth/login (5 tries/min/IP).
            # Owner-only by construction: the token is validated with
            # _device_token_ok, which only matches the OWNER's registered
            # devices. No session is issued without a valid token.
            # A missing token is malformed, not a guess — 400 before
            # the rate limiter so it burns no login-bucket slot.
            if not str(body.get("token") or ""):
                return self._send_json({"ok": False,
                                        "error": "enter a device token"}, 400)
            allowed, tries_left, retry_after = _login_rate(self._client_ip())
            if not allowed:
                _log_auth_failure(self._client_ip(), "",
                                  "rate_limited", tries_left,
                                  path="/api/auth/device/login")
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry_after}, 429)
            token = str(body.get("token") or "")
            users = _load_users()
            dev = _device_token_ok(users, token) if token else None
            if dev is None:
                _log_auth_failure(self._client_ip(),
                                  _owner_username_of(users) or "",
                                  "bad_device_token", tries_left,
                                  path="/api/auth/device/login")
                return self._send_json({"ok": False, "error": "bad device token",
                                        "tries_left": tries_left}, 401)
            username = _owner_username()
            if not username:
                return self._send_json({"ok": False, "error": "bad login",
                                        "tries_left": tries_left}, 401)
            rec = users.get(username) or {}
            # 2FA: a device token proves the device, not the second
            # factor — same challenge flow as password login. Nothing
            # skipped.
            if rec.get("totp_enabled"):
                challenge = _2fa_issue(username)
                _log_event(f"{username} passed device token, 2FA challenge issued")
                return self._send_json({"ok": False, "need_2fa": True,
                                        "challenge": challenge})
            self._issue_session(username)
            # The browser holds the session + device cookies after
            # login, exactly as today — this browser is now the
            # registered device (revocable from the Devices panel).
            self._queue_device_cookie(token)
            _log_event(f"{username} logged in via device token")
            return self._send_json({"ok": True, "username": username,
                                    "is_owner": True,
                                    "world": rec.get("world", "private"),
                                    "email": rec.get("email", ""),
                                    "totp_enabled": bool(rec.get("totp_enabled"))})

        if path == "/api/auth/token/issue":
            # Front-door cross-site login, step 1: verify the password
            # EXACTLY like /api/auth/login (same rate limit, same detailed
            # errors, same 2FA handling) and mint a single-use 5-minute
            # login token. The token proves the password only — the owner
            # device gate is enforced at /api/auth/token/login, never here.
            # Origin is enforced server-side in _do_POST_impl (front door
            # only); this handler never sees a request from anywhere else.
            # Malformed requests (missing fields) get a 400 BEFORE
            # the rate limiter — they must not burn a login-bucket
            # slot (auth break-test A05/A18/A20).
            _attempt_user = str(body.get("username") or "").strip().lower()[:64]
            if not _attempt_user or not str(body.get("password") or ""):
                return self._send_json({"ok": False,
                                        "error": "enter a username and password"}, 400)
            allowed, tries_left, retry_after = _login_rate(self._client_ip())
            if not allowed:
                _log_auth_failure(self._client_ip(), _attempt_user,
                                  "rate_limited", tries_left,
                                  path="/api/auth/token/issue")
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry_after}, 429)
            username = _attempt_user
            password = str(body.get("password") or "")
            users = _load_users()
            rec = users.get(username)
            if not isinstance(rec, dict):
                _hash_password(password if len(password) <= _MAX_PASSWORD_LEN
                               else "invalid", _new_salt())
                _log_auth_failure(self._client_ip(), username,
                                  "unknown_user", tries_left,
                                  path="/api/auth/token/issue")
                return self._send_json({"ok": False, "error": "no such user",
                                        "tries_left": tries_left}, 401)
            if not _verify_password(password, rec):
                _log_auth_failure(self._client_ip(), username,
                                  "wrong_password", tries_left,
                                  path="/api/auth/token/issue")
                return self._send_json({"ok": False, "error": "wrong password",
                                        "tries_left": tries_left}, 401)
            if rec.get("totp_enabled"):
                # 2FA is NOT skipped: the front door must complete the
                # challenge via /api/auth/token/issue-2fa before any token
                # is minted.
                challenge = _2fa_issue(username)
                _log_event(f"{username} passed password (front door), "
                           "2FA challenge issued")
                return self._send_json({"ok": False, "need_2fa": True,
                                        "challenge": challenge})
            token = _login_token_issue(username)
            _log_event(f"{username} issued a front-door login token")
            return self._send_json({"ok": True, "token": token,
                                    "expires_in": _LOGIN_TOKEN_TTL,
                                    "username": username})

        if path == "/api/auth/token/issue-2fa":
            # Front-door cross-site login, step 2: trade the 2FA challenge
            # + code for the login token. Mirrors /api/auth/2fa/challenge
            # (same verification, same rate limit) but mints a token
            # instead of a session — a cross-site session cookie would not
            # stick in the browser.
            # Missing challenge/code is malformed, not a guess — 400
            # before the rate limiter so it burns no login-bucket slot.
            if not str(body.get("challenge") or ""):
                return self._send_json({"ok": False,
                                        "error": "login expired — start over"}, 400)
            if not str(body.get("code") or ""):
                return self._send_json({"ok": False,
                                        "error": "enter the 6-digit code"}, 400)
            allowed, tries_left, retry_after = _login_rate(self._client_ip())
            if not allowed:
                _log_auth_failure(self._client_ip(), "",
                                  "rate_limited", tries_left,
                                  path="/api/auth/token/issue-2fa")
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry_after}, 429)
            username = _2fa_peek(str(body.get("challenge") or ""))
            users = _load_users()
            rec = users.get(username) if username else None
            if not isinstance(rec, dict) or not rec.get("totp_enabled"):
                _hash_password("dummy", _new_salt())  # same-cost dummy work
                _log_auth_failure(self._client_ip(), username or "",
                                  "bad_code", tries_left,
                                  path="/api/auth/token/issue-2fa")
                return self._send_json({"ok": False, "error": "bad login"}, 401)
            if not self._2fa_code_ok(users, rec, username,
                                     str(body.get("code") or "")):
                _log_auth_failure(self._client_ip(), username,
                                  "bad_code", tries_left,
                                  path="/api/auth/token/issue-2fa")
                return self._send_json({"ok": False, "error": "bad code"}, 401)
            _2fa_redeem(str(body.get("challenge") or ""))
            token = _login_token_issue(username)
            _log_event(f"{username} issued a front-door login token (2FA)")
            return self._send_json({"ok": True, "token": token,
                                    "expires_in": _LOGIN_TOKEN_TTL,
                                    "username": username})

        if path == "/api/auth/token/login":
            # Same-origin only (the game client redeems the fragment token
            # after the front door hands it over). The token proves the
            # password — it does NOT bypass the owner device gate: the
            # same rules as /api/auth/login apply from here on.
            allowed, tries_left, retry_after = _login_rate(self._client_ip())
            if not allowed:
                _log_auth_failure(self._client_ip(), "",
                                  "rate_limited", tries_left,
                                  path="/api/auth/token/login")
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry_after}, 429)
            username = _login_token_redeem(str(body.get("token") or ""))
            users = _load_users()
            rec = users.get(username) if username else None
            if not isinstance(rec, dict):
                _log_auth_failure(self._client_ip(), username or "",
                                  "bad_token", tries_left,
                                  path="/api/auth/token/login")
                return self._send_json({"ok": False, "error": "bad token",
                                        "tries_left": tries_left}, 401)
            os.makedirs(_user_vault_dir(username), exist_ok=True)
            if rec.get("is_owner"):
                devices = _owner_devices(users)
                if not devices:
                    dev, raw = _register_device(
                        users, username,
                        _device_label_from_ua(self.headers.get("User-Agent")))
                    self._queue_device_cookie(raw)
                    _log_event(f"{username} enrolled first device "
                               f"({dev['label']})")
                elif not _device_token_ok(users,
                                          self._get_cookie(_DEVICE_COOKIE)):
                    _log_auth_failure(self._client_ip(), username,
                                      "device_blocked", tries_left,
                                      path="/api/auth/token/login")
                    return self._send_json(
                        {"ok": False,
                         "error": "password correct — this device isn't registered",
                         "hint": "register this device from the login screen "
                                 "('new device? register it here') with a "
                                 "one-time code from a registered device",
                         "tries_left": tries_left}, 401)
            self._issue_session(username)
            _log_event(f"{username} logged in (front-door token)")
            return self._send_json({"ok": True, "username": username,
                                    "is_owner": bool(rec.get("is_owner")),
                                    "world": rec.get("world", "private"),
                                    "email": rec.get("email", ""),
                                    "totp_enabled": bool(rec.get("totp_enabled"))})

        if path == "/api/feedback/inbox/seen":
            if not self._is_owner_session():
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            for report in _feedback_reports():
                if not report.get("owner_seen"):
                    report["owner_seen"] = True
                    _save_feedback_report(report)
            return self._send_json({"ok": True})

        if path == "/api/feedback/notifications/seen":
            username = self._session_user()
            if not username:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            for report in _feedback_reports():
                if report.get("user") == username and report.get("replies") and not report.get("player_seen"):
                    report["player_seen"] = True
                    _save_feedback_report(report)
            return self._send_json({"ok": True})

        if path == "/api/feedback/reply":
            if not self._is_owner_session():
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            report_id = str(body.get("id") or "")
            reply_text = str(body.get("text") or "").strip()
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", report_id):
                return self._send_json({"ok": False, "error": "invalid feedback id"}, 400)
            if not reply_text or len(reply_text) > 3000:
                return self._send_json({"ok": False, "error": "reply must be 1–3000 characters"}, 400)
            report_path = os.path.join(BUG_REPORT_DIR, report_id + ".json")
            try:
                with open(report_path, encoding="utf-8") as f:
                    report = json.load(f)
            except (OSError, ValueError):
                return self._send_json({"ok": False, "error": "feedback not found"}, 404)
            replies = report.get("replies") if isinstance(report.get("replies"), list) else []
            replies.append({"text": reply_text, "at": int(time.time()),
                            "by": self._session_user() or "owner"})
            report["replies"] = replies[-20:]
            report["player_seen"] = False
            try:
                _save_feedback_report(report)
            except OSError:
                return self._send_json({"ok": False, "error": "couldn't save reply"}, 500)
            return self._send_json({"ok": True})

        if path == "/api/bug-report":
            # v5.65: bugs, playtest observations, ideas, keep notes + optional clip.
            # Logged-in session
            # required in public mode; local mode accepts (no accounts there —
            # the game itself is open, so reporting is no more exposure).
            u = self._session_user()
            if PUBLIC_MODE and not u:
                return self._send_json({"ok": False, "error": "log in first"}, 401)
            category = str(body.get("category") or "bug").strip().lower()
            if category not in ("bug", "observation", "idea", "keep", "general"):
                return self._send_json({"ok": False,
                                        "error": "unknown feedback category"}, 400)
            text = str(body.get("text") or "").strip()
            context = str(body.get("context") or "").strip()
            keep = str(body.get("keep") or "").strip()
            improve = str(body.get("improve") or "").strip()
            if not any((text, context, keep, improve)):
                return self._send_json({"ok": False,
                                        "error": "add feedback in at least one field"}, 400)
            limits = (("text", text, 5000), ("context", context, 1200),
                      ("keep", keep, 2000), ("improve", improve, 2000))
            for field_name, value, max_chars in limits:
                if len(value) > max_chars:
                    return self._send_json({"ok": False,
                                            "error": f"{field_name} must be at most {max_chars} characters"}, 400)
            priority = str(body.get("priority") or "annoying").strip().lower()
            if category == "bug":
                if priority not in ("critical", "annoying", "minor"):
                    priority = "annoying"
            else:
                priority = None
            meta = body.get("meta") if isinstance(body.get("meta"), dict) else {}
            clip_b64 = body.get("clip_b64") or ""
            clip_rendered_claim = bool(body.get("clip_rendered"))
            try:
                clip_bytes_claim = int(body.get("clip_bytes") or 0)
            except (TypeError, ValueError):
                clip_bytes_claim = 0
            clip_bytes = b""
            if clip_b64:
                try:
                    clip_bytes = base64.b64decode(clip_b64, validate=True)
                except Exception:
                    return self._send_json({"ok": False, "error": "bad clip encoding"}, 400)
                if len(clip_bytes) > 12 * 1024 * 1024:
                    return self._send_json({"ok": False, "error": "clip too big"}, 413)
            clip_ext = str(body.get("clip_ext") or "webm").strip().lower()
            if clip_ext not in ("mp4", "webm"):
                clip_ext = "webm"
            # v5.66.3: idempotent clip sends — a phone retry after a dropped
            # response must not file the same clip twice.
            client_token = str(body.get("client_token") or "").strip()[:64]
            if client_token:
                for r in _feedback_reports():
                    if (r.get("client_token") == client_token
                            and r.get("user") == (u or "local")
                            and time.time() - int(r.get("at", 0)) < 3600):
                        return self._send_json({"ok": True, "report": r,
                                                "duplicate": True})
            safe_user = re.sub(r"[^a-z0-9_-]", "_", (u or "local").lower())[:24] or "player"
            stamp = time.strftime("%Y%m%d-%H%M%S")
            order = {"critical": "1", "annoying": "2", "minor": "3"}.get(priority, "4")
            rand = "%04x" % random.randrange(0x10000)
            base = f"{stamp}-{order}-{category}-{safe_user}-{rand}"
            try:
                os.makedirs(BUG_REPORT_DIR, exist_ok=True)
                report = {
                    "id": base, "at": int(time.time()),
                    "user": u or "local", "category": category,
                    "priority": priority, "text": text, "context": context,
                    "keep": keep, "improve": improve,
                    "meta": meta, "has_clip": bool(clip_bytes),
                    "clip_rendered": (clip_bytes[:4] == bytes((0x1A, 0x45, 0xDF, 0xA3)) if clip_bytes else clip_rendered_claim),
                    "clip_bytes": len(clip_bytes) if clip_bytes else clip_bytes_claim,
                    "clip_sent": False,
                    "clip_ext": clip_ext, "client_token": client_token,
                    "version": APP_VERSION, "owner_seen": False,
                    "replies": [], "player_seen": True,
                }
                _save_feedback_report(report)
                if clip_bytes:
                    clip_path = os.path.join(BUG_REPORT_DIR, base + "." + clip_ext)
                    with open(clip_path, "wb") as f:
                        f.write(clip_bytes)
                    _protect_private_file(clip_path)
                    report["clip_sent"] = True
                    _save_feedback_report(report)
                # retention: prune reports older than 30 days (best effort)
                try:
                    cutoff = time.time() - BUG_REPORT_RETENTION_DAYS * 86400
                    for fn in os.listdir(BUG_REPORT_DIR):
                        fp = os.path.join(BUG_REPORT_DIR, fn)
                        if not os.path.isfile(fp) or os.path.getmtime(fp) >= cutoff:
                            continue
                        meta_path = fp if fn.endswith(".json") else os.path.splitext(fp)[0] + ".json"
                        try:
                            with open(meta_path, encoding="utf-8") as rf:
                                saved = json.load(rf)
                            pending = (not saved.get("owner_seen") or
                                       (saved.get("replies") and not saved.get("player_seen")))
                        except (OSError, ValueError):
                            pending = False
                        # Unopened submissions and unread replies are durable;
                        # age-based cleanup applies only after both sides viewed them.
                        if not pending:
                            os.remove(fp)
                except Exception:
                    pass
            except Exception:
                return self._send_json({"ok": False, "error": "couldn't save report"}, 500)
            return self._send_json({"ok": True, "id": base})

        if path == "/api/auth/logout":
            self._clear_session()
            return self._send_json({"ok": True})

        if path == "/api/auth/register":
            users = _load_users()
            me = self._session_user()
            me_is_owner = me and bool((users.get(me) or {}).get("is_owner"))
            open_reg = os.environ.get("ALLOW_OPEN_REGISTER") == "1"
            if not open_reg and not me_is_owner and not self._write_key_ok():
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            username = str(body.get("username") or "").strip().lower()
            password = str(body.get("password") or "")
            # v5.27: usernames become directory names — strict charset so no
            # slashes, dots, or traversal can ever sneak in.
            if not _valid_username(username):
                return self._send_json({"ok": False, "error": "username must be 3-24 chars: a-z 0-9 _ -"}, 400)
            if not (_MIN_PASSWORD_LEN <= len(password) <= _MAX_PASSWORD_LEN):
                return self._send_json({"ok": False, "error": "password must be 6-1024 characters"}, 400)
            ok, err = _create_user(username, password,
                                   email=str(body.get("email") or ""))
            if not ok:
                return self._send_json({"ok": False, "error": err}, 409)
            return self._send_json({"ok": True, "username": username})

        if path == "/api/auth/signup":
            # v5.30: public signup — email required, 2FA optional (later,
            # in Setup). v5.32: phone optional (stored unverified — no SMS
            # provider; 2FA stays TOTP). Same brute-force armor as login.
            # DISABLE_OPEN_SIGNUP=1 closes it; the owner can still create
            # accounts by hand.
            if os.environ.get("DISABLE_OPEN_SIGNUP") == "1":
                return self._send_json({"ok": False, "error": "signup closed"}, 403)
            # Field validation runs BEFORE the rate limiter — a
            # malformed signup must not burn a login-bucket slot.
            username = str(body.get("username") or "").strip().lower()
            password = str(body.get("password") or "")
            email = str(body.get("email") or "").strip().lower()
            phone = str(body.get("phone") or "").strip()
            if not _valid_username(username):
                return self._send_json({"ok": False, "error": "username must be 3-24 chars: a-z 0-9 _ -"}, 400)
            if not _valid_email(email):
                return self._send_json({"ok": False, "error": "enter a valid email"}, 400)
            if not (_MIN_PASSWORD_LEN <= len(password) <= _MAX_PASSWORD_LEN):
                return self._send_json({"ok": False, "error": "password must be 6-1024 characters"}, 400)
            if phone and not _valid_phone(phone):
                return self._send_json({"ok": False, "error": "enter a valid phone number"}, 400)
            allowed, tries_left, retry_after = _login_rate(self._client_ip())
            if not allowed:
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry_after}, 429)
            # dummy work on the taken paths so timing doesn't leak which
            # field collided — same idea as the login handler.
            users = _load_users()
            if username in users or any(
                    isinstance(r, dict) and r.get("email") == email
                    for r in users.values()):
                _hash_password(password, _new_salt())
                taken_user = username in users
                return self._send_json({
                    "ok": False,
                    "error": "name taken" if taken_user else "email taken"}, 409)
            ok, err = _create_user(username, password, email=email,
                                   phone=phone)
            if not ok:
                return self._send_json({"ok": False, "error": err}, 409)
            self._issue_session(username)  # signed up == logged in
            _log_event(f"{username} signed up")
            return self._send_json({"ok": True, "username": username,
                                    "is_owner": False, "world": "private",
                                    "email": email, "totp_enabled": False})

        # ---- v5.36: signup-time optional 2FA enrollment -------------------
        # prepare validates everything like /api/auth/signup but creates
        # nothing; confirm (with a valid TOTP code when 2FA was requested)
        # creates the account. No confirmation, no account, no enrollment.
        if path == "/api/auth/signup/prepare":
            if os.environ.get("DISABLE_OPEN_SIGNUP") == "1":
                return self._send_json({"ok": False, "error": "signup closed"}, 403)
            # Field validation runs BEFORE the rate limiter — a
            # malformed signup must not burn a login-bucket slot.
            username = str(body.get("username") or "").strip().lower()
            password = str(body.get("password") or "")
            email = str(body.get("email") or "").strip().lower()
            phone = str(body.get("phone") or "").strip()
            want_2fa = bool(body.get("want_2fa"))
            if not _valid_username(username):
                return self._send_json({"ok": False, "error": "username must be 3-24 chars: a-z 0-9 _ -"}, 400)
            if not _valid_email(email):
                return self._send_json({"ok": False, "error": "enter a valid email"}, 400)
            if not (_MIN_PASSWORD_LEN <= len(password) <= _MAX_PASSWORD_LEN):
                return self._send_json({"ok": False, "error": "password must be 6-1024 characters"}, 400)
            if phone and not _valid_phone(phone):
                return self._send_json({"ok": False, "error": "enter a valid phone number"}, 400)
            allowed, tries_left, retry_after = _login_rate(self._client_ip())
            if not allowed:
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry_after}, 429)
            # dummy work on the taken paths so timing doesn't leak which
            # field collided — same idea as the login handler.
            users = _load_users()
            if username in users or any(
                    isinstance(r, dict) and r.get("email") == email
                    for r in users.values()):
                _hash_password(password, _new_salt())
                taken_user = username in users
                return self._send_json({
                    "ok": False,
                    "error": "name taken" if taken_user else "email taken"}, 409)
            secret = _new_totp_secret() if want_2fa else None
            ticket = _signup_pending_issue({"username": username,
                                            "password": password,
                                            "email": email, "phone": phone,
                                            "totp_secret": secret})
            out = {"ok": True, "ticket": ticket, "need_2fa": bool(secret)}
            if secret:
                out["secret"] = secret
                out["otpauth_url"] = _totp_otpauth_url(username, secret)
            _log_event(f"{username} started signup" +
                       (" with 2FA" if secret else ""))
            return self._send_json(out)

        if path == "/api/auth/signup/confirm":
            if os.environ.get("DISABLE_OPEN_SIGNUP") == "1":
                return self._send_json({"ok": False, "error": "signup closed"}, 403)
            # A missing ticket is malformed, not a guess — 400 before
            # the rate limiter so it burns no login-bucket slot.
            if not str(body.get("ticket") or ""):
                return self._send_json({"ok": False,
                                        "error": "signup expired — start over"}, 400)
            allowed, tries_left, retry_after = _login_rate(self._client_ip())
            if not allowed:
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry_after}, 429)
            rec = _signup_pending_peek(str(body.get("ticket") or ""))
            if not rec:
                return self._send_json({"ok": False,
                                        "error": "signup expired — start over"}, 400)
            secret = rec.get("totp_secret")
            if secret:
                # A wrong code does NOT burn the ticket — typos happen; the
                # rate limiter bounds guessing, same as the login challenge.
                if not _totp_verify(secret, body.get("code")):
                    return self._send_json({"ok": False, "error": "bad code"}, 401)
            ticket = str(body.get("ticket") or "")
            _signup_pending_redeem(ticket)  # single use from here on
            ok, err = _create_user(rec["username"], rec["password"],
                                   email=rec["email"], phone=rec["phone"])
            if not ok:
                return self._send_json({"ok": False, "error": err}, 409)
            codes = None
            if secret:
                users = _load_users()
                urec = users.get(rec["username"])
                if isinstance(urec, dict):
                    codes = _new_recovery_codes()
                    urec["totp_secret"] = secret
                    urec["totp_enabled"] = True
                    urec["recovery_hashes"] = [_hash_recovery(c) for c in codes]
                    _save_users(users)
            _log_event(f"{rec['username']} signed up" +
                       (" with 2FA" if secret else ""))
            self._issue_session(rec["username"])  # signed up == logged in
            out = {"ok": True, "username": rec["username"],
                   "is_owner": False, "world": "private",
                   "email": rec["email"], "totp_enabled": bool(secret)}
            if codes:
                out["recovery_codes"] = codes
            return self._send_json(out)

        if path == "/api/auth/change-password":
            me = self._session_user()
            users = _load_users()
            rec = users.get(me) if me else None
            if not isinstance(rec, dict):
                return self._send_json({"ok": False, "error": "login required"}, 401)
            if not _verify_password(str(body.get("old") or ""), rec):
                return self._send_json({"ok": False, "error": "bad login"}, 401)
            new = str(body.get("new") or "")
            if not (_MIN_PASSWORD_LEN <= len(new) <= _MAX_PASSWORD_LEN):
                return self._send_json({"ok": False, "error": "password must be 6-1024 characters"}, 400)
            salt = _new_salt()
            rec["salt"] = salt
            rec["hash"] = _hash_password(new, salt)
            # v5.27: a password change kills every existing session —
            # a stolen cookie dies with the old password.
            rec["token_version"] = int(rec.get("token_version", 0)) + 1
            _save_users(users)
            self._issue_session(me)  # this request's session stays alive
            return self._send_json({"ok": True})

        # ---- v5.30: optional two-factor auth (TOTP) ------------------------
        if path == "/api/auth/2fa/setup":
            # Logged in. Mint a secret, park it as pending — it only becomes
            # real when /2fa/enable proves the user can generate codes.
            me = self._session_user()
            users = _load_users()
            rec = users.get(me) if me else None
            if not isinstance(rec, dict):
                return self._send_json({"ok": False, "error": "login required"}, 401)
            if rec.get("totp_enabled"):
                return self._send_json({"ok": False, "error": "2FA already on"}, 400)
            secret = _new_totp_secret()
            rec["totp_pending"] = secret
            _save_users(users)
            return self._send_json({"ok": True, "secret": secret,
                                    "otpauth_url": _totp_otpauth_url(me, secret)})

        if path == "/api/auth/2fa/enable":
            me = self._session_user()
            users = _load_users()
            rec = users.get(me) if me else None
            if not isinstance(rec, dict):
                return self._send_json({"ok": False, "error": "login required"}, 401)
            pending = rec.get("totp_pending")
            if not pending:
                return self._send_json({"ok": False, "error": "run setup first"}, 400)
            if not _totp_verify(pending, body.get("code")):
                return self._send_json({"ok": False, "error": "bad code"}, 401)
            codes = _new_recovery_codes()
            rec["totp_secret"] = pending
            rec["totp_enabled"] = True
            rec["totp_pending"] = None
            rec["recovery_hashes"] = [_hash_recovery(c) for c in codes]
            rec["token_version"] = int(rec.get("token_version", 0)) + 1
            _save_users(users)
            self._issue_session(me)  # this request's session stays alive
            _log_event(f"{me} enabled 2FA")
            # Plaintext codes go out exactly once — the client shows them
            # with a "save these, they won't be shown again" warning.
            return self._send_json({"ok": True, "recovery_codes": codes})

        if path == "/api/auth/2fa/disable":
            me = self._session_user()
            users = _load_users()
            rec = users.get(me) if me else None
            if not isinstance(rec, dict):
                return self._send_json({"ok": False, "error": "login required"}, 401)
            if not rec.get("totp_enabled"):
                return self._send_json({"ok": False, "error": "2FA not on"}, 400)
            # Password AND a current code (or a recovery code) — disabling
            # 2FA is as sensitive as turning it on.
            if not _verify_password(str(body.get("password") or ""), rec):
                return self._send_json({"ok": False, "error": "bad login"}, 401)
            if not self._2fa_code_ok(users, rec, me, str(body.get("code") or "")):
                return self._send_json({"ok": False, "error": "bad code"}, 401)
            for k in ("totp_secret", "totp_pending", "recovery_hashes"):
                rec.pop(k, None)
            rec["totp_enabled"] = False
            rec["token_version"] = int(rec.get("token_version", 0)) + 1
            _save_users(users)
            self._issue_session(me)
            _log_event(f"{me} disabled 2FA")
            return self._send_json({"ok": True})

        if path == "/api/auth/2fa/challenge":
            # Second half of a 2FA login: trade the challenge token + a code
            # (TOTP or single-use recovery code) for a session. A wrong code
            # doesn't burn the challenge (typos happen); the rate limiter
            # bounds guessing, and success consumes it so it can't replay.
            # Missing challenge/code is malformed, not a guess — 400
            # before the rate limiter so it burns no login-bucket slot.
            if not str(body.get("challenge") or ""):
                return self._send_json({"ok": False,
                                        "error": "login expired — start over"}, 400)
            if not str(body.get("code") or ""):
                return self._send_json({"ok": False,
                                        "error": "enter the 6-digit code"}, 400)
            allowed, tries_left, retry_after = _login_rate(self._client_ip())
            if not allowed:
                _log_auth_failure(self._client_ip(), "",
                                  "rate_limited", tries_left,
                                  path="/api/auth/2fa/challenge")
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry_after}, 429)
            username = _2fa_peek(str(body.get("challenge") or ""))
            users = _load_users()
            rec = users.get(username) if username else None
            if not isinstance(rec, dict) or not rec.get("totp_enabled"):
                _hash_password("dummy", _new_salt())  # same-cost dummy work
                _log_auth_failure(self._client_ip(), username or "",
                                  "bad_code", tries_left,
                                  path="/api/auth/2fa/challenge")
                return self._send_json({"ok": False, "error": "bad login"}, 401)
            if not self._2fa_code_ok(users, rec, username,
                                     str(body.get("code") or "")):
                _log_auth_failure(self._client_ip(), username,
                                  "bad_code", tries_left,
                                  path="/api/auth/2fa/challenge")
                return self._send_json({"ok": False, "error": "bad code"}, 401)
            _2fa_redeem(str(body.get("challenge") or ""))
            os.makedirs(_user_vault_dir(username), exist_ok=True)
            self._issue_session(username)
            _log_event(f"{username} logged in (2FA)")
            return self._send_json({"ok": True, "username": username,
                                    "is_owner": bool(rec.get("is_owner")),
                                    "world": rec.get("world", "private"),
                                    "email": rec.get("email", ""),
                                    "totp_enabled": bool(rec.get("totp_enabled"))})

        # ---- v5.56: owner device registration -------------------------------
        if path == "/api/auth/device/enroll-code":
            # Owner-only, from a registered device (or the write-key
            # backdoor): mint a one-time 10-minute code that enrolls a new
            # device via /api/auth/device/register.
            me = self._session_user()
            users = _load_users()
            rec = users.get(me) if me else None
            via_key = not me and self._write_key_ok()
            owner_name = _owner_username_of(users)
            if not owner_name or not (
                    (rec and rec.get("is_owner")) or via_key):
                return self._send_json({"ok": False, "error": "owner only"},
                                       403)
            if me and _owner_devices(users) and not _device_token_ok(
                    users, self._get_cookie(_DEVICE_COOKIE)):
                return self._send_json(
                    {"ok": False,
                     "error": "use a registered device"}, 403)
            code = _enroll_issue(owner_name)
            _log_event(f"{me or 'write-key'} issued a device enrollment code")
            return self._send_json({"ok": True, "code": code,
                                    "expires_in": _ENROLL_TTL})

        if path == "/api/auth/device/register":
            # {username, password, code, label?}: enroll THIS device.
            # Verifies the one-time code AND the owner password, then sets
            # the device cookie and logs in.
            # Missing fields are malformed, not a guess — 400 before
            # the rate limiter so they burn no login-bucket slot.
            if not str(body.get("username") or "").strip() \
                    or not str(body.get("password") or "") \
                    or not str(body.get("code") or ""):
                return self._send_json({"ok": False,
                                        "error": "enter a username, password, and code"}, 400)
            allowed, tries_left, retry_after = _login_rate(self._client_ip())
            if not allowed:
                _log_auth_failure(self._client_ip(),
                                  str(body.get("username") or "").strip().lower()[:64],
                                  "rate_limited", tries_left,
                                  path="/api/auth/device/register")
                return self._send_json({"ok": False, "error": "slow down",
                                        "retry_after": retry_after}, 429)
            username = str(body.get("username") or "").strip().lower()
            password = str(body.get("password") or "")
            code = str(body.get("code") or "")
            label = str(body.get("label") or "")
            code_user = _enroll_peek(code)
            users = _load_users()
            rec = users.get(username)
            if code_user != username:
                _hash_password(password, _new_salt())  # dummy work
                _log_auth_failure(self._client_ip(), username,
                                  "bad_code", tries_left,
                                  path="/api/auth/device/register")
                return self._send_json({"ok": False, "error": "bad code",
                                        "tries_left": tries_left}, 401)
            if not isinstance(rec, dict) or not rec.get("is_owner"):
                _hash_password(password, _new_salt())  # dummy work
                _log_auth_failure(self._client_ip(), username,
                                  "unknown_user", tries_left,
                                  path="/api/auth/device/register")
                return self._send_json({"ok": False, "error": "no such user",
                                        "tries_left": tries_left}, 401)
            if not _verify_password(password, rec):
                _log_auth_failure(self._client_ip(), username,
                                  "wrong_password", tries_left,
                                  path="/api/auth/device/register")
                return self._send_json({"ok": False, "error": "wrong password",
                                        "tries_left": tries_left}, 401)
            _enroll_redeem(code)  # single-use: burn only after pw verified
            dev, raw = _register_device(
                users, username,
                label or _device_label_from_ua(self.headers.get("User-Agent")))
            self._queue_device_cookie(raw)
            os.makedirs(_user_vault_dir(username), exist_ok=True)
            self._issue_session(username)
            _log_event(f"{username} registered device '{dev['label']}'")
            return self._send_json({"ok": True, "username": username,
                                    "device": dev["id"], "label": dev["label"]})

        if path == "/api/auth/device/revoke":
            # {device_id}: owner-only. Removes the device and bumps
            # token_version so every session dies — the owner re-logs in
            # from a still-registered device.
            me = self._session_user()
            users = _load_users()
            rec = users.get(me) if me else None
            if not (rec and rec.get("is_owner")):
                return self._send_json({"ok": False, "error": "owner only"},
                                       403)
            did = str(body.get("device_id") or "")
            devs = _owner_devices(users)
            kept = [d for d in devs
                    if isinstance(d, dict) and d.get("id") != did]
            if len(kept) == len(devs):
                return self._send_json({"ok": False, "error": "no such device"},
                                       404)
            rec["devices"] = kept
            rec["token_version"] = int(rec.get("token_version", 0)) + 1
            _save_users(users)
            self._issue_session(me)  # this request's session stays alive
            _log_event(f"{me} revoked device {did} ({len(kept)} left)")
            return self._send_json({"ok": True, "devices_left": len(kept)})

        if path == "/api/auth/reset-password":
            users = _load_users()
            me = self._session_user()
            if not (me and bool((users.get(me) or {}).get("is_owner"))) \
                    and not self._write_key_ok():
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            username = str(body.get("username") or "").strip().lower()
            new = str(body.get("new") or "")
            rec = users.get(username)
            if not isinstance(rec, dict):
                return self._send_json({"ok": False, "error": "unknown user"}, 404)
            if not (_MIN_PASSWORD_LEN <= len(new) <= _MAX_PASSWORD_LEN):
                return self._send_json({"ok": False, "error": "password must be 6-1024 characters"}, 400)
            salt = _new_salt()
            rec["salt"] = salt
            rec["hash"] = _hash_password(new, salt)
            rec["token_version"] = int(rec.get("token_version", 0)) + 1
            _save_users(users)
            _log_event(f"password reset for {username}")
            return self._send_json({"ok": True, "username": username})

        if path == "/api/auth/delete":
            # v5.27: owner-only account deletion. The account dies
            # immediately (sessions stop validating on next lookup); the
            # vault is archived under vaults/.deleted/ so nothing is lost
            # if the owner deletes by mistake. Re-registering the same
            # username later starts a fresh empty vault.
            users = _load_users()
            me = self._session_user()
            me_rec = users.get(me) if me else None
            key_ok = self._write_key_ok()
            if not (me_rec and me_rec.get("is_owner")) and not key_ok:
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            username = str(body.get("username") or "").strip().lower()
            rec = users.get(username)
            if not isinstance(rec, dict):
                return self._send_json({"ok": False, "error": "unknown user"}, 404)
            if rec.get("is_owner"):
                return self._send_json({"ok": False, "error": "cannot delete the owner"}, 403)
            if username == me and not key_ok:
                return self._send_json({"ok": False, "error": "cannot delete yourself"}, 403)
            del users[username]
            _save_users(users)
            archived = False
            vdir = _user_vault_dir(username)
            if os.path.isdir(vdir) and not os.path.islink(vdir):
                ddir = os.path.join(_vaults_dir(), ".deleted")
                os.makedirs(ddir, exist_ok=True)
                stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
                try:
                    shutil.move(vdir, os.path.join(ddir, f"{username}-{stamp}"))
                    archived = True
                except OSError:
                    pass
            _vault_states.pop(username, None)
            for k in [k for k in _histories
                      if isinstance(k, tuple) and k[0] == username]:
                del _histories[k]
            _log_event(f"account deleted: {username}")
            return self._send_json({"ok": True, "username": username,
                                    "archived": archived})

        if path == "/api/auth/world":
            me = self._session_user()
            users = _load_users()
            rec = users.get(me) if me else None
            if not isinstance(rec, dict):
                return self._send_json({"ok": False, "error": "login required"}, 401)
            w = body.get("world")
            if w not in ("private", "commons"):
                return self._send_json({"ok": False, "error": 'world must be "private" or "commons"'}, 400)
            rec["world"] = w
            _save_users(users)
            return self._send_json({"ok": True, "world": w})

        if path.startswith("/api/friends/"):
            # v6.5: friend codes + map sharing (code/redeem/revoke/
            # unfriend/share). Session-only; see _do_friends_impl.
            return self._do_friends_impl(path, body, is_post=True)

        if path == "/api/commons/reset":
            # v5.27: owner-only — clears the Commons world. Private vaults
            # are never touched.
            users = _load_users()
            me = self._session_user()
            if not (me and bool((users.get(me) or {}).get("is_owner"))) \
                    and not self._write_key_ok():
                return self._send_json({"ok": False, "error": "owner only"}, 403)
            cdir = _commons_dir()
            n = 0
            for f in os.listdir(cdir):
                p = os.path.join(cdir, f)
                try:
                    if os.path.isdir(p) and not os.path.islink(p):
                        shutil.rmtree(p)
                    else:
                        os.remove(p)
                    n += 1
                except OSError:
                    pass
            _vault_states.pop(_COMMONS_VAULT, None)
            if _active_vault == _COMMONS_VAULT:
                _vault_fresh_state(_COMMONS_VAULT)
            _log_event("commons reset by owner")
            return self._send_json({"ok": True, "cleared": n})

        if path == "/api/recovery/reset":
            # v5.22.11: true fresh start — archive old journal, clear stale
            # report. Checkpoints and saves are untouched.
            # (do_POST already gated the write key above for non-local mode.)
            res = {"ok": True, "archived": None}
            if _recovery_store:
                res.update(_recovery_store.reset(
                    reason=str((body or {}).get("reason") or "manual reset from Recovery sheet")))
            return self._send_json(res)
        if path == "/api/update/apply":
            # v5.18: a public link must never rewrite the server.
            # v5.22.9: hosted mode — the owner's write key unlocks updates, so a
            # hosted HUD updates from the page exactly like a local one.
            if PUBLIC_MODE and not self._write_key_ok():
                return self._send_json({"ok": False, "error": "updates need the write key"}, 403)
            # v5.21: save dirty map work before touching anything, so the
            # update can never eat an unsaved build.
            map_saved = bool(_save_state["dirty"] and _save_now())
            try:
                # v5.25: the art ships with the code — one install, no
                # blank-thumbnail aftermath.
                blobs = {n: _update_fetch(n) for n in UPDATE_ALL_FILES}
            except Exception as e:
                return self._send_json({"ok": False, "leg": "github",
                                        "error": f"download failed ({e.__class__.__name__}) — old files untouched",
                                        "hint": _update_hint(e)})
            # v5.21.5: shared installer (sanity checks + version guard +
            # atomic swap); page-fed installs use /api/update/apply-blobs.
            res = _update_install(blobs)
            if res.get("ok"):
                # v5.24: the update finishes the job — the server restarts
                # itself into the new files. The page waits for a new
                # instance id before it believes we're back.
                res["map_saved"] = map_saved
                res["restarting"] = True
                res["old_instance"] = INSTANCE_ID
                _schedule_self_restart(f"update to v{res.get('version')}")
            return self._send_json(res)
        if path == "/api/update/apply-blobs":
            # v5.21.5: the PAGE downloaded the files and posts them here.
            # The browser is foreground, so iOS can't freeze it mid-download
            # the way it freezes this server — the server-side work is just
            # the guarded swap, done in milliseconds. Same hosted rule as
            # /api/update/apply: the write key unlocks it, strangers get 403.
            if PUBLIC_MODE and not self._write_key_ok():
                return self._send_json({"ok": False, "error": "updates need the write key"}, 403)
            files = body.get("files")
            if not isinstance(files, dict):
                return self._send_json({"ok": False, "error": "files must be a {name: text} object"}, 400)
            blobs = {}
            for n in UPDATE_FILES:
                t = files.get(n)
                if not isinstance(t, str) or not t:
                    return self._send_json({"ok": False, "error": f"missing file in bundle: {n}"}, 400)
                blobs[n] = t.encode("utf-8")
            # v5.25: art files ride along as data-URL base64 (binary can't
            # survive the JSON text encoding). Same missing-file strictness.
            for n in UPDATE_ART_FILES:
                t = files.get(n)
                if not isinstance(t, str) or not t.startswith("data:") or "," not in t:
                    return self._send_json({"ok": False, "error": f"missing file in bundle: {n}"}, 400)
                try:
                    blobs[n] = base64.b64decode(t.split(",", 1)[1], validate=True)
                except Exception:
                    return self._send_json({"ok": False, "error": f"bad encoding for {n} — re-download"}, 400)
            map_saved = bool(_save_state["dirty"] and _save_now())
            res = _update_install(blobs)
            if res.get("ok"):
                # v5.24: same auto-restart as /api/update/apply.
                res["map_saved"] = map_saved
                res["restarting"] = True
                res["old_instance"] = INSTANCE_ID
                _schedule_self_restart(f"update to v{res.get('version')}")
            return self._send_json(res)
        if path == "/api/update/rollback":
            # v5.21: put the .update-backup files back — the update, undone.
            # Local mode only, like apply.
            if PUBLIC_MODE:
                return self._send_json({"ok": False, "error": "updates are local-mode only"}, 403)
            if not _update_can_rollback():
                return self._send_json({"ok": False,
                                        "error": "no update backups found — nothing to roll back"})
            restored = []
            try:
                # v5.25: art files roll back too — a rollback must not leave
                # new art pointed at by old code, or vice versa.
                for n in UPDATE_ALL_FILES:
                    p = os.path.join(SCRIPT_DIR, n)
                    bak = p + ".update-backup"
                    if os.path.exists(bak):
                        shutil.copy2(bak, p)
                        restored.append(n)
            except OSError as e:
                return self._send_json({"ok": False,
                                        "error": f"rollback failed ({e})"})
            # v5.24: the rollback finishes the job too — restart into the
            # restored files and let the page verify the new instance.
            _schedule_self_restart("rollback to the pre-update files")
            return self._send_json({"ok": True, "restored": restored,
                                    "restarting": True,
                                    "old_instance": INSTANCE_ID,
                                    "expect_version": _update_disk_version()})
        if path == "/api/paint":
            x, y = body.get("x"), body.get("y")
            layer = _paint_layer(body.get("layer", "tiles"))
            if layer is None or not isinstance(x, int) or not isinstance(y, int):
                return self._send_json({"ok": False, "error": "x/y ints and layer required"}, 400)
            if not (0 <= x < world.width and 0 <= y < world.height):
                return self._send_json({"ok": False, "error": "out of bounds"}, 400)
            tile_id = body.get("tile_id")
            if layer == "tiles" and tile_id is None:
                return self._send_json({"ok": False, "error": "no tile selected"}, 400)
            # v5.0: "natural" = the eraser — restore the seed's own ground
            # for this cell instead of a fixed tile 0.
            # v5.29: a bad tile_id 400s instead of killing the connection;
            # attrs stamps per-instance attributes on object placement
            # (size/hero/flavor/interactive/role); non-dicts are ignored.
            if layer == "tiles" and tile_id == "natural":
                new_val = _natural_tile(x, y)
            else:
                attrs = body.get("attrs")
                if not isinstance(attrs, dict):
                    attrs = None
                ok, new_val = _paint_value_safe(layer, tile_id, attrs)
                if not ok:
                    return self._send_json({"ok": False, "error": "bad tile_id"}, 400)
            grid = _grid(layer)
            if grid[y][x] == new_val:
                return self._send_json({"ok": True, "noop": True})
            if layer == "objects":
                # v5.1: painting over him ends his instance — name included —
                # as one undo step.
                def _do():
                    _grid(layer)[y][x] = new_val
                    if object_names.pop(_name_key(x, y), None):
                        _save_names(_current_map)
                    _mark_dirty()
                _undoable("paint object", _do)
            else:
                cmd = core.SetTileCommand(world, x, y, grid[y][x], new_val, layer)
                cmd._rev_before = _grid_rev  # v5.42.1: height-cache revs
                history.push(cmd)
                _birth_record("paint", cmd)  # v5.51: birth-certificate edit log
                cmd.execute()
                _mark_dirty()
                cmd._rev_after = _grid_rev
            return self._send_json({"ok": True})

        if path == "/api/stroke":
            layer = _paint_layer(body.get("layer", "tiles"))
            cells = body.get("cells", [])
            if layer is None or not isinstance(cells, list):
                return self._send_json({"ok": False, "error": "cells list and layer required"}, 400)
            paints = []
            seen = set()
            # v5.29: object strokes may carry instance attrs (size/hero/
            # flavor/interactive/role) — per cell, or once for the stroke.
            stroke_attrs = body.get("attrs")
            if not isinstance(stroke_attrs, dict):
                stroke_attrs = None
            for c in cells:
                x, y = c.get("x"), c.get("y")
                if not isinstance(x, int) or not isinstance(y, int):
                    continue
                if not (0 <= x < world.width and 0 <= y < world.height):
                    continue
                if (x, y) in seen:
                    continue
                seen.add((x, y))
                if layer == "tiles" and c.get("tile_id") is None:
                    continue  # nothing selected: skip instead of crashing
                # v5.0: "natural" = the eraser — the seed's own ground per cell
                # v5.29: one bad cell never kills the whole stroke.
                tid = c.get("tile_id")
                # v5.29: per-cell attrs fall back to the stroke-wide attrs;
                # one bad cell never kills the whole stroke.
                cell_attrs = c.get("attrs")
                if not isinstance(cell_attrs, dict):
                    cell_attrs = stroke_attrs
                if layer == "tiles" and tid == "natural":
                    new_val = _natural_tile(x, y)
                else:
                    ok, new_val = _paint_value_safe(layer, tid, cell_attrs)
                    if not ok:
                        continue
                grid = _grid(layer)
                if grid[y][x] != new_val:
                    paints.append((x, y, new_val))
            if not paints:
                return self._send_json({"ok": True, "painted": 0, "noop": True})
            if layer == "objects":
                # v5.1: one stroke, one undo step — displaced names go too.
                def _do():
                    g = _grid(layer)
                    touched = False
                    for (sx, sy, nv) in paints:
                        g[sy][sx] = nv
                        if object_names.pop(_name_key(sx, sy), None):
                            touched = True
                    if touched:
                        _save_names(_current_map)
                    _mark_dirty()
                _undoable("stroke objects", _do)
                # v5.41: echo the resolved cells — the client applies them to
                # its optimistic preview instead of re-downloading the whole
                # map (a ~12MB /api/map at 500x500 after every stroke).
                return self._send_json({
                    "ok": True, "painted": len(paints),
                    "cells": [{"x": x, "y": y, "v": nv, "layer": "objects"}
                              for (x, y, nv) in paints]})
            cmds = [core.SetTileCommand(world, x, y, _grid(layer)[y][x], nv, layer)
                    for (x, y, nv) in paints]
            # v5.7: linked collision stamps ride in the SAME undo step — one
            # stroke, one history entry, so undo/redo move tiles+collision
            # together instead of stranding the collision behind.
            if layer != "collision":
                seen_link = set()
                for c in body.get("link_cells") or []:
                    lx, ly = c.get("x"), c.get("y")
                    if not isinstance(lx, int) or not isinstance(ly, int):
                        continue
                    if not (0 <= lx < world.width and 0 <= ly < world.height):
                        continue
                    if (lx, ly) in seen_link:
                        continue
                    seen_link.add((lx, ly))
                    lnv = _paint_value("collision", c.get("tile_id"))
                    if world.collision_layer[ly][lx] != lnv:
                        cmds.append(core.SetTileCommand(
                            world, lx, ly, world.collision_layer[ly][lx], lnv,
                            "collision"))
            multi = core.MultiCommand(cmds)
            multi._rev_before = _grid_rev  # v5.42.1: height-cache revs
            history.push(multi)
            _birth_record("stroke", multi)  # v5.51: birth-certificate edit log
            multi.execute()
            _mark_dirty()
            multi._rev_after = _grid_rev
            # v5.41: echo the resolved cells (see above) — includes linked
            # collision stamps, which ride in the same undo step.
            return self._send_json({
                "ok": True, "painted": len(cmds),
                "cells": [{"x": c.x, "y": c.y, "v": c.new_val, "layer": c.layer}
                          for c in cmds]})

        if path == "/api/semantic/stroke":
            # v5.46: paint MEANING — cells get tagged floor/wall/water (or
            # None = erase meaning) and the engine resolves tiles +
            # collision + hazard + decor. One stroke, one undo step.
            # v5.47: batch mode — {"strokes": [{cells, terrain}, ...]} plans
            # every stroke and applies them all as ONE undo step (room
            # presets paint wall + floor in one tap, one undo).
            stroke_list = body.get("strokes")
            if stroke_list is not None:
                if not isinstance(stroke_list, list) or not stroke_list:
                    return self._send_json({"ok": False,
                                            "error": "strokes list required"},
                                           400)
                if len(stroke_list) > 8:
                    return self._send_json({"ok": False,
                                            "error": "too many strokes"}, 400)
                all_changes = []
                for st in stroke_list:
                    if not isinstance(st, dict):
                        return self._send_json({"ok": False,
                                                "error": "bad stroke"}, 400)
                    cells = st.get("cells", [])
                    if not isinstance(cells, list):
                        return self._send_json({"ok": False,
                                                "error": "cells list required"},
                                               400)
                    pts = _validate_stroke_cells(cells, world)
                    all_changes.extend(core.sem_plan_stroke(
                        world, pts, st.get("terrain"), _semantic_pools(),
                        _sem_settings_for_plan(), _natural_tile))
                if not all_changes:
                    return self._send_json({"ok": True, "painted": 0,
                                            "noop": True})

                def _do_sem_batch():
                    for (sx, sy, layer, nv) in all_changes:
                        _grid(layer)[sy][sx] = nv
                    _mark_dirty()
                _undoable("semantic batch stroke", _do_sem_batch)
                return self._send_json({"ok": True, "painted": len(all_changes),
                                        "cells": _echo_changes(all_changes)})
            cells = body.get("cells", [])
            terrain = body.get("terrain")
            if not isinstance(cells, list):
                return self._send_json({"ok": False,
                                        "error": "cells list required"}, 400)
            pts = _validate_stroke_cells(cells, world)
            changes = core.sem_plan_stroke(
                world, pts, terrain, _semantic_pools(),
                _sem_settings_for_plan(), _natural_tile)
            if not changes:
                return self._send_json({"ok": True, "painted": 0,
                                        "noop": True})

            def _do_sem():
                for (sx, sy, layer, nv) in changes:
                    _grid(layer)[sy][sx] = nv
                _mark_dirty()
            _undoable("semantic stroke", _do_sem)
            return self._send_json({"ok": True, "painted": len(changes),
                                    "cells": _echo_changes(changes)})

        if path == "/api/semantic/automap":
            # v5.46: Tiled-AutoMapping-style post-pass — re-resolve every
            # tagged cell + refresh all auto-decor from current pools and
            # rule controls. One undo step.
            changes = core.sem_plan_automap(
                world, _semantic_pools(), _sem_settings_for_plan())
            if not changes:
                return self._send_json({"ok": True, "painted": 0,
                                        "noop": True})

            def _do_auto():
                for (sx, sy, layer, nv) in changes:
                    _grid(layer)[sy][sx] = nv
                _mark_dirty()
            _undoable("auto-map", _do_auto)
            return self._send_json({"ok": True, "painted": len(changes),
                                    "cells": _echo_changes(changes)})

        if path == "/api/semantic/settings":
            # v5.46: Advanced rule controls — sanitized, saved with the
            # map, then the whole map re-resolves. One undo step.
            patch = body.get("settings")
            if not isinstance(patch, dict):
                return self._send_json({"ok": False,
                                        "error": "settings object required"},
                                       400)
            merged = dict(world.semantic_settings or {})
            # v5.61.0: deep-merge styles — a patch for one look (wall) must
            # not wipe the others (floor, water). Lloyd's bug report.
            for k, v in patch.items():
                if k == "styles" and isinstance(v, dict):
                    cur = dict(merged.get("styles") or {})
                    cur.update(v)
                    merged[k] = cur
                else:
                    merged[k] = v
            new_settings = core.sanitize_semantic_settings(merged)

            def _do_settings():
                world.semantic_settings = new_settings
                for (sx, sy, layer, nv) in core.sem_plan_automap(
                        world, _semantic_pools(), _sem_settings_for_plan()):
                    _grid(layer)[sy][sx] = nv
                _mark_dirty()
            _undoable("semantic settings", _do_settings)
            return self._send_json({"ok": True,
                                    "settings": world.semantic_settings,
                                    "seed": _sem_effective_seed()})

        if path == "/api/semantic/defaults":
            # v5.50.4: the player's look defaults — what fresh maps start
            # with. Sanitized like live settings; per vault, never in repo.
            raw = body.get("settings")
            if not isinstance(raw, dict):
                return self._send_json({"ok": False,
                                        "error": "settings object required"},
                                       400)
            clean = core.sanitize_semantic_settings(raw)
            try:
                with open(_sem_defaults_path(), "w") as f:
                    json.dump(clean, f)
            except Exception:
                return self._send_json({"ok": False,
                                        "error": "cannot write"}, 500)
            return self._send_json({"ok": True, "defaults": clean})

        if path == "/api/collision/stroke":
            # v5.46: collision AS PAINT — walkable / blocked / hazard brushed
            # on as an overlay. No polygons, no tiny handles. One undo step.
            cells = body.get("cells", [])
            if not isinstance(cells, list):
                return self._send_json({"ok": False,
                                        "error": "cells list required"}, 400)
            modes = {"walk": (False, False), "block": (True, False),
                     "hazard": (True, True)}
            jobs, seen = [], set()
            for c in cells:
                if not isinstance(c, dict):
                    continue
                x, y, m = c.get("x"), c.get("y"), c.get("mode")
                if not isinstance(x, int) or not isinstance(y, int):
                    continue
                if not (0 <= x < world.width and 0 <= y < world.height):
                    continue
                if (x, y) in seen or m not in modes:
                    continue
                seen.add((x, y))
                jobs.append((x, y, modes[m]))
            changes = []
            for x, y, (blocked, hazard) in jobs:
                if world.collision_layer[y][x] != blocked:
                    changes.append((x, y, "collision", blocked))
                if world.hazard_layer[y][x] != hazard:
                    changes.append((x, y, "hazard", hazard))
            if not changes:
                return self._send_json({"ok": True, "painted": 0,
                                        "noop": True})

            def _do_coll():
                for (sx, sy, layer, nv) in changes:
                    _grid(layer)[sy][sx] = nv
                _mark_dirty()
            _undoable("collision stroke", _do_coll)
            return self._send_json({"ok": True, "painted": len(changes),
                                    "cells": _echo_changes(changes)})

        if path == "/api/move":
            # v5.0: slide one object tile — clear + place as ONE undo step.
            # A patrol anchored to him moves with him: the whole route shifts
            # by the same delta when every shifted stop stays walkable,
            # otherwise just his anchor moves and he walks to his old route.
            try:
                fx, fy, tx, ty = (int(body.get(k))
                                 for k in ("fx", "fy", "tx", "ty"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "fx/fy/tx/ty ints required"}, 400)
            for x, y in ((fx, fy), (tx, ty)):
                if not (0 <= x < world.width and 0 <= y < world.height):
                    return self._send_json({"ok": False, "error": "off the map"}, 400)
            if (fx, fy) == (tx, ty):
                return self._send_json({"ok": True, "noop": True})
            tile = world.object_layer[fy][fx]
            if tile is None:
                return self._send_json({"ok": False, "error": "nothing there"}, 400)
            dx, dy = tx - fx, ty - fy
            def _do():
                world.object_layer[fy][fx] = None
                world.object_layer[ty][tx] = tile
                # v5.1: his name walks with him
                nm = object_names.pop(_name_key(fx, fy), None)
                if nm:
                    object_names[_name_key(tx, ty)] = nm
                    _save_names(_current_map)
                for p in _patrols:
                    if p.get("x") == fx and p.get("y") == fy:
                        shifted = [[sx + dx, sy + dy] for sx, sy in p["points"]]
                        if all(0 <= sx < world.width and 0 <= sy < world.height
                               and _walkable(sx, sy) for sx, sy in shifted):
                            p["points"] = shifted
                        p["x"], p["y"] = tx, ty
                _save_patrols()
                _mark_dirty()
            _undoable("move", _do)
            return self._send_json({"ok": True})

        if path == "/api/remove-object":
            # v5.0: lift one placed character — and end his patrol with him,
            # as ONE undo step (the route belonged to him).
            try:
                x, y = int(body.get("x")), int(body.get("y"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "x/y ints required"}, 400)
            if not (0 <= x < world.width and 0 <= y < world.height):
                return self._send_json({"ok": False, "error": "out of bounds"}, 400)
            if world.object_layer[y][x] is None:
                return self._send_json({"ok": True, "noop": True})
            def _do():
                world.object_layer[y][x] = None
                # v5.1: his name goes with him
                if object_names.pop(_name_key(x, y), None):
                    _save_names(_current_map)
                _patrols[:] = [p for p in _patrols
                               if not (p.get("x") == x and p.get("y") == y)]
                _save_patrols()
                _mark_dirty()
            _undoable("remove", _do)
            return self._send_json({"ok": True})

        if path == "/api/bulk":
            # v6.4.x (item 7): bulk object ops — move / duplicate /
            # delete a whole set of placed objects as ONE undo step.
            # Body: {op, cells: [{x, y}], dx, dy}. move is
            # all-or-nothing (a half-moved room is worse than no
            # move); duplicate skips blocked copies and reports them;
            # delete clears the cells and drops their names + anchored
            # patrols (like /api/remove-object). Cells that hold
            # nothing by the time the call lands are counted as
            # missing, never an error — the set may have changed
            # under the client (undo, another edit).
            op = body.get("op")
            if op not in ("move", "duplicate", "delete"):
                return self._send_json({"ok": False,
                                        "error": "op must be move/duplicate/delete"}, 400)
            cells_in = body.get("cells")
            if not isinstance(cells_in, list) or not cells_in:
                return self._send_json({"ok": True, "noop": True, "applied": 0,
                                        "skipped": [], "missing": 0, "cells": []})
            if len(cells_in) > 5000:
                return self._send_json({"ok": False,
                                        "error": "at most 5000 cells per bulk op"}, 400)
            try:
                dx, dy = int(body.get("dx", 0)), int(body.get("dy", 0))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "dx/dy ints required"}, 400)
            # Resolve the set: dedupe, drop out-of-bounds + empties.
            seen = set()
            cells = []
            missing = 0
            for c in cells_in:
                if not isinstance(c, dict):
                    continue
                try:
                    x, y = int(c.get("x")), int(c.get("y"))
                except (TypeError, ValueError):
                    continue
                if (x, y) in seen:
                    continue
                seen.add((x, y))
                if not (0 <= x < world.width and 0 <= y < world.height):
                    missing += 1
                    continue
                v = world.object_layer[y][x]
                if v is None:
                    missing += 1
                    continue
                cells.append((x, y, v))
            if not cells:
                return self._send_json({"ok": True, "noop": True, "applied": 0,
                                        "skipped": [], "missing": missing,
                                        "cells": []})
            if op == "delete":
                def _do():
                    names_touched = False
                    for (x, y, _v) in cells:
                        world.object_layer[y][x] = None
                        if object_names.pop(_name_key(x, y), None):
                            names_touched = True
                    if names_touched:
                        _save_names(_current_map)
                    dead = {(x, y) for (x, y, _v) in cells}
                    _patrols[:] = [p for p in _patrols
                                   if (p.get("x"), p.get("y")) not in dead]
                    _save_patrols()
                    _mark_dirty()
                _undoable("bulk delete", _do)
                echo = [{"x": x, "y": y, "v": None, "layer": "objects"}
                        for (x, y, _v) in cells]
                return self._send_json({"ok": True, "applied": len(cells),
                                        "skipped": [], "missing": missing,
                                        "cells": echo})
            # move + duplicate share the destination math; move is
            # atomic, duplicate is best-effort per cell.
            dests = []
            skipped = []
            srcset = {(x, y) for (x, y, _v) in cells}
            for (x, y, v) in cells:
                tx, ty = x + dx, y + dy
                if not (0 <= tx < world.width and 0 <= ty < world.height):
                    skipped.append({"x": x, "y": y, "reason": "off the map"})
                    continue
                occ = world.object_layer[ty][tx]
                if occ is not None and (tx, ty) not in srcset:
                    skipped.append({"x": x, "y": y,
                                    "reason": "something's already there"})
                    continue
                dests.append((x, y, tx, ty, v))
            if op == "move":
                if skipped:
                    b = skipped[0]
                    return self._send_json({"ok": False, "error":
                        "blocked at (%d,%d): %s" % (b["x"] + dx, b["y"] + dy,
                                                    b["reason"]),
                        "skipped": skipped}, 400)
                if dx == 0 and dy == 0:
                    return self._send_json({"ok": True, "noop": True, "applied": 0,
                                            "skipped": [], "missing": missing,
                                            "cells": []})
                def _do():
                    # clear every source first, then place every
                    # destination — an intra-set shuffle (A moves onto
                    # B's old cell) never overwrites a live member.
                    for (x, y, _tx, _ty, _v) in dests:
                        world.object_layer[y][x] = None
                    names_touched = False
                    for (x, y, tx, ty, v) in dests:
                        world.object_layer[ty][tx] = copy.deepcopy(v)
                        nm = object_names.pop(_name_key(x, y), None)
                        if nm:
                            object_names[_name_key(tx, ty)] = nm
                            names_touched = True
                    if names_touched:
                        _save_names(_current_map)
                    for p in _patrols:
                        if (p.get("x"), p.get("y")) in srcset:
                            shifted = [[sx + dx, sy + dy] for sx, sy in p["points"]]
                            if all(0 <= sx < world.width and 0 <= sy < world.height
                                   and _walkable(sx, sy) for sx, sy in shifted):
                                p["points"] = shifted
                            p["x"], p["y"] = p["x"] + dx, p["y"] + dy
                    _save_patrols()
                    _mark_dirty()
                _undoable("bulk move", _do)
                echo = ([{"x": x, "y": y, "v": None, "layer": "objects"}
                         for (x, y, _tx, _ty, _v) in dests] +
                        [{"x": tx, "y": ty, "v": copy.deepcopy(v),
                          "layer": "objects"}
                         for (_x, _y, tx, ty, v) in dests])
                return self._send_json({"ok": True, "applied": len(dests),
                                        "skipped": [], "missing": missing,
                                        "cells": echo})
            # duplicate — copies are new instances: no names, no patrols,
            # and no hero flag. Heroes are unique (the first in scan
            # order is the PC), so a cloned hero could steal the role
            # (break round 2, R2-8). Kind-level attrs — size, flavor,
            # role, interactive — do copy: the copy IS that kind.
            def _dup_value(v):
                nv = copy.deepcopy(v)
                if isinstance(nv, dict):
                    nv.pop("hero", None)
                return nv
            def _do():
                for (x, y, tx, ty, v) in dests:
                    world.object_layer[ty][tx] = _dup_value(v)
                _mark_dirty()
            _undoable("bulk duplicate", _do)
            echo = [{"x": tx, "y": ty, "v": _dup_value(v),
                      "layer": "objects"}
                    for (_x, _y, tx, ty, v) in dests]
            return self._send_json({"ok": True, "applied": len(dests),
                                    "skipped": skipped, "missing": missing,
                                    "cells": echo})

        if path == "/api/room/copy":
            # v6.4.23 (#10): copy a rectangle of the OPEN world (live,
            # unsaved edits included) into this player's clipboard.
            # Body: {x0, y0, x1, y1, source?}. A source naming any
            # other world is refused plainly — open that world first;
            # no request field can read another vault's files.
            _rk = _room_key_for(self)
            if _rk is None:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            _src = body.get("source")
            if _src is not None and _safe_name(str(_src)) != _current_map:
                return self._send_json(
                    {"ok": False,
                     "error": "copy reads the open world — open that world first, then copy"}, 400)
            try:
                _x0, _y0 = int(body.get("x0")), int(body.get("y0"))
                _x1, _y1 = int(body.get("x1")), int(body.get("y1"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x0/y0/x1/y1 ints required"}, 400)
            if isinstance(body.get("x0"), bool) or isinstance(body.get("y0"), bool) \
                    or isinstance(body.get("x1"), bool) or isinstance(body.get("y1"), bool):
                return self._send_json({"ok": False,
                                        "error": "x0/y0/x1/y1 ints required"}, 400)
            _x0, _x1 = min(_x0, _x1), max(_x0, _x1)
            _y0, _y1 = min(_y0, _y1), max(_y0, _y1)
            if not (0 <= _x0 and 0 <= _y0 and _x1 < world.width
                    and _y1 < world.height):
                return self._send_json({"ok": False,
                                        "error": "that section reaches off the map"}, 400)
            _cells = (_x1 - _x0 + 1) * (_y1 - _y0 + 1)
            if _cells > _ROOM_MAX_CELLS:
                return self._send_json(
                    {"ok": False,
                     "error": f"that section is {_cells} cells — the limit is {_ROOM_MAX_CELLS} cells (50x50)"}, 400)
            if not _room_layers_sane():
                return self._send_json(
                    {"ok": False,
                     "error": "map layers are malformed; re-save the map to repair it"}, 400)
            _clip = _room_build_clip(_x0, _y0, _x1, _y1)
            with _room_clip_lock:
                _room_clipboards[_rk] = _clip
            return self._send_json({"ok": True, "clipboard": _room_meta(_clip)})

        if path == "/api/room/clear":
            # v6.4.23 (#10): drop this player's clipboard.
            _rk = _room_key_for(self)
            if _rk is None:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            with _room_clip_lock:
                _room_clipboards.pop(_rk, None)
            return self._send_json({"ok": True, "clipboard": None})

        if path == "/api/room/paste":
            # v6.4.23 (#10): paste the clipboard into the OPEN world
            # with its top-left at {x, y} as ONE undo step. Any part
            # off the map refuses plainly (no silent clipping).
            # Unmatched tile/object ids (preflight vs this vault's
            # tiles) apply only with {confirm: true}; without it the
            # reply lists them and nothing is applied. With confirm,
            # unmatched cells keep the target's existing value and the
            # reply reports exactly what was skipped.
            _rk = _room_key_for(self)
            if _rk is None:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            try:
                _ax, _ay = int(body.get("x")), int(body.get("y"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x/y ints required"}, 400)
            if isinstance(body.get("x"), bool) or isinstance(body.get("y"), bool):
                return self._send_json({"ok": False,
                                        "error": "x/y ints required"}, 400)
            with _room_clip_lock:
                _raw = _room_clipboards.get(_rk)
            if not _raw:
                return self._send_json(
                    {"ok": False,
                     "error": "nothing copied yet — copy a section first"}, 400)
            _clean = _room_sanitize(_raw)
            if _clean is None:
                return self._send_json(
                    {"ok": False,
                     "error": "the copied section is damaged — copy it again"}, 400)
            _w, _h = _clean["w"], _clean["h"]
            if not (0 <= _ax and 0 <= _ay and _ax + _w <= world.width
                    and _ay + _h <= world.height):
                return self._send_json(
                    {"ok": False,
                     "error": f"a {_w}x{_h} section doesn't fit there — pick a spot fully inside the map"}, 400)
            if not _room_layers_sane():
                return self._send_json(
                    {"ok": False,
                     "error": "map layers are malformed; re-save the map to repair it"}, 400)
            _unmatched = _room_preflight(_clean)
            if _unmatched and body.get("confirm") is not True:
                return self._send_json(
                    {"ok": True, "needs_confirm": True, "applied": 0,
                     "unmatched": _unmatched,
                     "clipboard": _room_meta(_raw)})
            _skip = {(u["tid"], u["layer"]) for u in _unmatched}
            _result = {"applied": 0, "skipped": [], "names_set": 0,
                       "patrols_added": 0, "patrols_removed": 0,
                       "patrols_skipped": 0}
            _skipped_counts = {}
            def _note_skip(tid, layer):
                _skipped_counts[(tid, layer)] = _skipped_counts.get((tid, layer), 0) + 1
            def _do():
                # Plain patrols anchored in the paste rect belonged to
                # the objects being overwritten — they end with them
                # (mission/hazard routes are left to their missions).
                _kept = []
                for _p in _patrols:
                    if (_p.get("x") is not None and _p.get("y") is not None
                            and _ax <= _p["x"] < _ax + _w
                            and _ay <= _p["y"] < _ay + _h
                            and _p.get("mission_id") is None
                            and not _p.get("hazard")):
                        _result["patrols_removed"] += 1
                    else:
                        _kept.append(_p)
                _patrols[:] = _kept
                for _dy in range(_h):
                    for _dx in range(_w):
                        _tx, _ty = _ax + _dx, _ay + _dy
                        _tv = _clean["tiles"][_dy][_dx]
                        if isinstance(_tv, tuple) or (_tv and (_tv, "tiles") in _skip):
                            _note_skip(_tv[1] if isinstance(_tv, tuple) else _tv, "tiles")
                        else:
                            world.data[_ty][_tx] = _tv
                            _result["applied"] += 1
                        _ov = _clean["objects"][_dy][_dx]
                        _otid = core.obj_tid(_ov) if _ov is not None else None
                        if isinstance(_ov, tuple) or (_ov is not None and (_otid, "objects") in _skip):
                            _note_skip(_ov[1] if isinstance(_ov, tuple) else _otid, "objects")
                        else:
                            world.object_layer[_ty][_tx] = copy.deepcopy(_ov)
                            _result["applied"] += 1
                            _nm = _clean["names"].get(f"{_dx},{_dy}")
                            if _nm:
                                object_names[_name_key(_tx, _ty)] = _nm
                                _result["names_set"] += 1
                            else:
                                object_names.pop(_name_key(_tx, _ty), None)
                        _cv = _clean["collision"][_dy][_dx]
                        if isinstance(_cv, tuple):
                            _note_skip(_cv[1], "collision")
                        else:
                            world.collision_layer[_ty][_tx] = _cv
                            _result["applied"] += 1
                # Carried routes land only if they still validate on
                # the pasted ground (anchor character present, stops
                # walkable) — a route that can't travel is skipped
                # and counted, never half-placed.
                for _p in _clean["patrols"]:
                    _pts = [[_ax + _px, _ay + _py] for _px, _py in _p["points"]]
                    _vpts, _perr = _validate_patrol_points(_pts)
                    if _perr:
                        _result["patrols_skipped"] += 1
                        continue
                    _rec = {"id": _patrol_seq["next"],
                            "tile_id": _p["tile_id"], "points": _vpts}
                    if _p["anchor"] is not None:
                        _pax, _pay = _ax + _p["anchor"][0], _ay + _p["anchor"][1]
                        _vax, _vay, _aerr = _validate_patrol_anchor(
                            _p["tile_id"], _pax, _pay)
                        if _aerr:
                            _result["patrols_skipped"] += 1
                            continue
                        _rec["x"], _rec["y"] = _vax, _vay
                    elif _p["tile_id"] not in assets.tiles:
                        _result["patrols_skipped"] += 1
                        continue
                    if _p.get("pauses"):
                        _rec["pauses"] = _p["pauses"]
                    _patrol_seq["next"] += 1
                    _patrols.append(_rec)
                    _result["patrols_added"] += 1
                _save_names(_current_map)
                _save_patrols()
                _mark_dirty()
            _undoable("paste room section", _do)
            _result["skipped"] = [
                {"tid": _t, "layer": _l, "count": _c}
                for (_t, _l), _c in _skipped_counts.items()]
            _log_event(f"pasted a {_w}x{_h} room section at ({_ax},{_ay})")
            return self._send_json({"ok": True, "needs_confirm": False,
                                    "unmatched": _unmatched, **_result})

        if path == "/api/custom-tiles":
            # v3.0: import image(s) as a tile — body: {name, preset,
            # frame_ms, frames: [dataURL, ...]}. Multiple frames = animated tile.
            if not core.PIL_AVAILABLE:
                return self._send_json({"ok": False, "error": "image support unavailable"}, 500)
            name = str(body.get("name", "")).strip()[:24] or "custom"
            preset = body.get("preset", "decor")
            if preset not in TILE_PRESETS:
                return self._send_json({"ok": False, "error": "unknown preset"}, 400)
            frames_in = body.get("frames", [])
            if not isinstance(frames_in, list) or not (1 <= len(frames_in) <= CUSTOM_MAX_FRAMES):
                return self._send_json({"ok": False, "error": f"1-{CUSTOM_MAX_FRAMES} frames required"}, 400)
            try:
                frame_ms = max(80, min(2000, int(body.get("frame_ms", 400))))
            except (TypeError, ValueError):
                frame_ms = 400
            try:
                pil_images = []
                for i, durl in enumerate(frames_in):
                    if not isinstance(durl, str) or not durl.startswith("data:image/"):
                        raise ValueError(f"frame {i}: not an image")
                    if len(durl) > CUSTOM_MAX_FILE_CHARS:
                        raise ValueError(f"frame {i}: too large (keep each under ~1MB)")
                    raw = base64.b64decode(durl.split(",", 1)[1])
                    pil_images.append(self._safe_open_image(raw, f"frame {i}"))
                entry, note = _store_custom_tile(name, preset, frame_ms, pil_images,
                                                   _body_scope(body),
                                                           flavor=body.get('flavor'))
            except Exception as e:
                return self._send_json({"ok": False, "error": str(e)}, 400)
            resp = {"ok": True, "tile": _custom_public(entry)}
            if note:  # v5.29: guardrail correction — the client toasts this
                resp["note"] = note
            return self._send_json(resp)

        if path == "/api/autoslice":
            # v3.3: one-button animation — body: {name, preset, frame_ms,
            # image: dataURL}. The server finds the poses and makes the tile.
            if not core.PIL_AVAILABLE:
                return self._send_json({"ok": False, "error": "image support unavailable"}, 500)
            name = str(body.get("name", "")).strip()[:24] or "custom"
            preset = body.get("preset", "decor")
            if preset not in TILE_PRESETS:
                return self._send_json({"ok": False, "error": "unknown preset"}, 400)
            try:
                frame_ms = max(80, min(2000, int(body.get("frame_ms", 400))))
            except (TypeError, ValueError):
                frame_ms = 400
            durl = body.get("image", "")
            try:
                if not isinstance(durl, str) or not durl.startswith("data:image/"):
                    raise ValueError("not an image")
                if len(durl) > CUSTOM_MAX_FILE_CHARS:
                    raise ValueError("too large (keep under ~1MB)")
                raw = base64.b64decode(durl.split(",", 1)[1])
                frames = _autoslice_pil(self._safe_open_image(raw, "autoslice"))
                entry, note = _store_custom_tile(name, preset, frame_ms, frames,
                                                 _body_scope(body),
                                                           flavor=body.get('flavor'))
            except Exception as e:
                return self._send_json({"ok": False, "error": str(e)}, 400)
            resp = {"ok": True, "tile": _custom_public(entry),
                    "frames": len(frames), "single": len(frames) == 1}
            if note:  # v5.29: guardrail correction — the client toasts this
                resp["note"] = note
            return self._send_json(resp)

        if path == "/api/bring-to-life":
            # v3.4: one picture -> living character. If it's a sheet, slice the
            # poses; if it's a single pose, fake the walk with a bob.
            # Body: {name, preset, frame_ms, image: dataURL}.
            # v5.43: + {anim_preset, intensity, magic} — the beginner motion.
            # A single picture gets tweened in-between frames of the preset's
            # motion; a sliced sheet keeps its poses and the preset rides on
            # top as editable state parameters. Either way the result lands
            # as EDITABLE frames + an animation record — never a dead end.
            if not core.PIL_AVAILABLE:
                return self._send_json({"ok": False, "error": "image support unavailable"}, 500)
            name = str(body.get("name", "")).strip()[:24] or "custom"
            preset = body.get("preset", "decor")
            if preset not in TILE_PRESETS:
                return self._send_json({"ok": False, "error": "unknown preset"}, 400)
            try:
                frame_ms = max(80, min(2000, int(body.get("frame_ms", 400))))
            except (TypeError, ValueError):
                frame_ms = 400
            anim_preset = body.get("anim_preset", "alive")
            if anim_preset not in ANIM_PRESETS:
                anim_preset = "alive"
            try:
                intensity = max(0, min(100, int(body.get("intensity", 70))))
            except (TypeError, ValueError):
                intensity = 70
            magic = body.get("magic") or "#ffd75f"
            if not re.fullmatch(r"#[0-9a-fA-F]{6}", str(magic)):
                magic = "#ffd75f"
            durl = body.get("image", "")
            try:
                if not isinstance(durl, str) or not durl.startswith("data:image/"):
                    raise ValueError("not an image")
                if len(durl) > CUSTOM_MAX_FILE_CHARS:
                    raise ValueError("too large (keep under ~1MB)")
                raw = base64.b64decode(durl.split(",", 1)[1])
                img = self._safe_open_image(raw, "sheet")
                frames, method = _bring_to_life_frames(img, anim_preset,
                                                       intensity, magic)
                anim = _preset_anim_record(anim_preset, intensity, magic,
                                           frame_ms)
                entry, note = _store_custom_tile(name, preset, frame_ms, frames,
                                                 _body_scope(body),
                                                           flavor=body.get('flavor'),
                                                 anim=anim)
            except Exception as e:
                return self._send_json({"ok": False, "error": str(e)}, 400)
            resp = {"ok": True, "tile": _custom_public(entry),
                    "frames": len(frames), "method": method}
            if note:  # v5.29: guardrail correction — the client toasts this
                resp["note"] = note
            return self._send_json(resp)

        if path == "/api/sprite/import":
            # v5.11: sprite-sheet importer. Body:
            #   {sheets: [{image: dataURL, cell: 8|16|32, ox?, oy?, picks: [
            #      {kind:"tile", index, name, preset} |
            #      {kind:"anim", start, count, name, preset, frame_ms?}]}],
            #    scope}
            # Each sheet is sliced with the GUI-free core model (the same math
            # the browser uses for its Canvas preview), cells upscale 8/16->32
            # with nearest neighbor, and every pick becomes a tile. Multiple
            # sheets = per-layer source mixing (ground from one sheet,
            # creatures from another, one batch).
            if not core.PIL_AVAILABLE:
                return self._send_json({"ok": False,
                                        "error": "image support unavailable"}, 500)
            sheets = body.get("sheets")
            if not isinstance(sheets, list) or not sheets:
                return self._send_json({"ok": False, "error": "sheets required"},
                                       400)
            if len(sheets) > 4:
                return self._send_json({"ok": False, "error": "max 4 sheets"},
                                       400)
            scope = _body_scope(body)
            made = []
            notes = []  # v5.29: guardrail corrections to toast client-side
            try:
                for sh in sheets:
                    durl = sh.get("image", "")
                    if not isinstance(durl, str) or not durl.startswith("data:image/"):
                        raise ValueError("not an image")
                    if len(durl) > CUSTOM_MAX_FILE_CHARS:
                        raise ValueError("too large (keep under ~1MB)")
                    try:
                        cell = int(sh.get("cell", 16))
                    except (TypeError, ValueError):
                        raise ValueError("cell must be 8, 16, or 32")
                    if cell not in core.SPRITE_CELL_SIZES:
                        raise ValueError("cell must be 8, 16, or 32")
                    try:
                        ox = max(0, int(sh.get("ox", 0)))
                        oy = max(0, int(sh.get("oy", 0)))
                    except (TypeError, ValueError):
                        raise ValueError("bad offset")
                    raw = base64.b64decode(durl.split(",", 1)[1])
                    img = self._safe_open_image(raw, "sheet")
                    sw, sh_px = img.size
                    if sw > 1024 or sh_px > 1024:
                        raise ValueError("sheet too big (max 1024px)")
                    flat = list(img.getdata())
                    cells = core.slice_sheet(flat, sw, sh_px, cell, ox, oy)
                    if not cells:
                        raise ValueError("no whole cells fit — check cell size")
                    picks = sh.get("picks") or []
                    for p in picks:
                        if p.get("preset", "decor") not in TILE_PRESETS:
                            raise ValueError("unknown preset")
                    for job in core.sprite_import_plan(cells, picks):
                        frames = []
                        for c in job["frames"]:
                            up = core.upscale_nearest(c)
                            fim = core.Image.new("RGBA", (32, 32))
                            fim.putdata([tuple(p) for p in up["pixels"]])
                            frames.append(fim)
                        entry, note = _store_custom_tile(
                            job["name"], job["preset"], job["frame_ms"],
                            frames, scope)
                        if note:  # v5.29: guardrail correction, toasted client-side
                            notes.append(note)
                        made.append(_custom_public(entry))
            except Exception as e:
                return self._send_json({"ok": False, "error": str(e)}, 400)
            resp = {"ok": True, "tiles": made, "count": len(made)}
            if notes:
                resp["notes"] = notes
            return self._send_json(resp)

        if path == "/api/patrols/create":
            # v3.4: {tile_id, points: [[x,y], ...]} — 2-8 walkable stops.
            # v5.0: patrols are ASSIGNED to already-placed characters, never
            # spawned — {x, y} must already hold that character's tile, or the
            # call is rejected. {replace_id} re-routes atomically: old route
            # out, new route in, one undo step.
            try:
                tid = int(body.get("tile_id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad tile"}, 400)
            if tid not in assets.tiles:
                return self._send_json({"ok": False, "error": "unknown tile"}, 400)
            pts, perr = _validate_patrol_points(body.get("points", []))
            if perr:
                return self._send_json({"ok": False, "error": perr}, 400)
            ax, ay, aerr = _validate_patrol_anchor(
                tid, body.get("x"), body.get("y"))
            if aerr:
                return self._send_json({"ok": False, "error": aerr}, 400)
            replace_id = body.get("replace_id")
            if replace_id is not None:
                try:
                    replace_id = int(replace_id)
                except (TypeError, ValueError):
                    return self._send_json({"ok": False, "error": "bad replace_id"}, 400)
                if not any(p["id"] == replace_id for p in _patrols):
                    return self._send_json({"ok": False, "error": "patrol not found"}, 404)
            p = {"id": _patrol_seq["next"], "tile_id": tid,
                 "x": ax, "y": ay, "points": pts}
            def _do():
                if replace_id is not None:
                    _patrols[:] = [q for q in _patrols if q["id"] != replace_id]
                # v5.0: the character is already standing at the anchor — a
                # patrol only assigns the route, it never places or moves him.
                _patrol_seq["next"] += 1
                _patrols.append(p)
                _save_patrols()
                _mark_dirty()
            _undoable("re-route patrol" if replace_id is not None else "assign patrol", _do,
                      grids=False)  # v5.42.1: patrols are metadata, not grids
            return self._send_json({"ok": True, "patrol": p})

        if path == "/api/patrols/delete":
            # v3.4: {id}
            try:
                pid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            if not any(p["id"] == pid for p in _patrols):
                return self._send_json({"ok": False, "error": "not found"}, 404)
            def _do():
                _patrols[:] = [p for p in _patrols if p["id"] != pid]
                _save_patrols()
                _mark_dirty()
            _undoable("delete patrol", _do, grids=False)  # v5.0; v5.42.1: metadata-only
            return self._send_json({"ok": True})

        if path == "/api/patrols/merge":
            # v5.47: Melody's "connect these patrol stops?" — two routes
            # become one. {keep_id, drop_id, points}. The kept patrol's
            # character anchors the merged route; the dropped one goes away.
            # Atomic: one undo step, like re-route.
            try:
                keep_id, drop_id = int(body.get("keep_id")), int(body.get("drop_id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad ids"}, 400)
            keep = next((p for p in _patrols if p["id"] == keep_id), None)
            drop = next((p for p in _patrols if p["id"] == drop_id), None)
            if not keep or not drop or keep_id == drop_id:
                return self._send_json({"ok": False, "error": "patrol not found"},
                                        404)
            pts, perr = _validate_patrol_points(body.get("points", []))
            if perr:
                return self._send_json({"ok": False, "error": perr}, 400)
            p = {"id": _patrol_seq["next"], "tile_id": keep["tile_id"],
                 "x": keep.get("x"), "y": keep.get("y"), "points": pts,
                 "pauses": _merge_pauses(keep, drop, pts)}
            if p["x"] is None:
                # anchorless (pre-v5.0) patrols keep their tile match
                p.pop("x"); p.pop("y")

            def _do_merge():
                _patrols[:] = [q for q in _patrols
                               if q["id"] not in (keep_id, drop_id)]
                _patrol_seq["next"] += 1
                _patrols.append(p)
                _save_patrols()
                _mark_dirty()
            _undoable("merge patrols", _do_merge, grids=False)
            return self._send_json({"ok": True, "patrol": p})

        if path == "/api/patrols/pauses":
            # v5.40: {id, pauses: [{secs, mode}]} — per-stop pause timers.
            # secs 0 = walk on; stand = idle at the stop, sleep = long rest.
            try:
                pid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            p = next((q for q in _patrols if q["id"] == pid), None)
            if p is None:
                return self._send_json({"ok": False, "error": "not found"}, 404)
            clean = _clean_pauses(body.get("pauses"), len(p.get("points", [])))
            if clean is None:
                return self._send_json(
                    {"ok": False, "error": "pauses must match stops"}, 400)
            def _do():
                p["pauses"] = clean
                _save_patrols()
                _mark_dirty()
            _undoable("set patrol pauses", _do, grids=False)  # v5.42.1: metadata-only
            return self._send_json({"ok": True, "pauses": clean})

        if path == "/api/missions/create":
            # v5.12: Melody designs a mission from preset + questionnaire.
            # {preset, answers: {name, difficulty, reward, target/targets,
            #  what, count, ticks}}
            preset = body.get("preset")
            answers = body.get("answers") or {}
            try:
                m = core.build_mission(preset, answers)
            except ValueError as e:
                return self._send_json({"ok": False, "error": str(e)}, 400)
            m["id"] = _mission_seq["next"]
            _mission_seq["next"] += 1
            m["placed"] = []
            m["danger"] = []
            _missions.append(m)
            _save_missions(_current_map)
            _log_event(f"mission created: {m['name']}")
            diff = _DIFF_WORDS[m["difficulty"]]
            return self._send_json({
                "ok": True, "mission": _mission_public(m),
                "melody_says": _melody_says("built", m["id"], name=m["name"],
                                            diff=diff)})

        if path == "/api/missions/apply":
            # v5.12: Melody builds it — places enemy flows per difficulty,
            # playtests every objective herself, reports back.
            try:
                mid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            m = _mission_by_id(mid)
            if m is None:
                return self._send_json({"ok": False, "error": "not found"}, 404)
            for other in _missions:
                other["active"] = (other["id"] == mid)
            placed, danger = _mission_place_hazards(m)
            issues = _mission_playtest(m)
            _save_missions(_current_map)
            _mark_dirty()
            _log_event(f"mission applied: {m['name']} ({placed} hazards)")
            if issues:
                says = _melody_says("tested_bad", m["id"],
                                    issue=issues[0])
            else:
                says = _melody_says("tested_ok", m["id"], name=m["name"],
                                    hazards=placed)
            return self._send_json({"ok": True,
                                    "mission": _mission_public(m),
                                    "hazards": placed, "danger": danger,
                                    "issues": issues, "melody_says": says})

        if path == "/api/missions/delete":
            # v5.12: {id} — pulls its enemy flows off the map too
            try:
                mid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            m = _mission_by_id(mid)
            if m is None:
                return self._send_json({"ok": False, "error": "not found"}, 404)
            _mission_clear_hazards(m)
            _missions[:] = [x for x in _missions if x["id"] != mid]
            _save_missions(_current_map)
            _mark_dirty()
            return self._send_json({"ok": True})

        if path == "/api/missions/suggest-target":
            # v5.12: Melody picks her own marks — walkable cells far from
            # spawn and from each other. {n}
            try:
                n = max(1, min(4, int(body.get("n", 1))))
            except (TypeError, ValueError):
                n = 1
            sx, sy = _find_spawn()
            rng = random.Random()
            cands = [(x, y) for y in range(world.height)
                     for x in range(world.width)
                     if _walkable(x, y)
                     and abs(x - sx) + abs(y - sy) >= 4]
            rng.shuffle(cands)
            picked = []
            for c in cands:
                if len(picked) >= n:
                    break
                if all(abs(c[0] - p[0]) + abs(c[1] - p[1]) >= 5
                       for p in picked):
                    picked.append(c)
            return self._send_json({"ok": True,
                                    "targets": [list(c) for c in picked]})

        # ---- v5.13: gear -------------------------------------------------
        if path == "/api/items/create":
            # {name, tile_id, kind, power, effect, stack, price}
            try:
                d = core.build_item(body.get("name"), body.get("tile_id"),
                                    body.get("kind", "trinket"),
                                    body.get("power", 0),
                                    body.get("effect", "none"),
                                    body.get("stack", core.ITEM_MAX_STACK),
                                    body.get("price", 0))
            except ValueError as e:
                return self._send_json({"ok": False, "error": str(e)}, 400)
            d["id"] = _item_seq["next"]
            _item_seq["next"] += 1
            _items.append(d)
            _save_items(_current_map)
            _log_event(f"item created: {d['name']}")
            return self._send_json({"ok": True, "item": d})

        if path == "/api/items/delete":
            try:
                iid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            _items[:] = [t for t in _items if t["id"] != iid]
            _item_cells = {k: v for k, v in _item_cells.items()
                           if v[0] != iid}
            for n in _npcs:  # merchants stop stocking it too
                n["stock"] = [ln for ln in n.get("stock", [])
                              if ln.get("item") != iid]
                g = n.get("gear") or {}
                if g.get("weapon") == iid:
                    g["weapon"] = None
                if g.get("tool") == iid:
                    g["tool"] = None
            if _equipped.get("weapon") == iid:
                _equipped["weapon"] = None
            if _equipped.get("tool") == iid:
                _equipped["tool"] = None
            _save_items(_current_map)
            _save_npcs(_current_map)
            _save_gear(_current_map)
            _mark_dirty()
            return self._send_json({"ok": True})

        if path == "/api/items/place":
            # {item, x, y, qty?} — drop gear on the map
            try:
                iid = int(body.get("item"))
                x, y = int(body.get("x")), int(body.get("y"))
                qty = max(1, min(99, int(body.get("qty", 1))))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "item/x/y required"}, 400)
            if _item_by_id(iid) is None:
                return self._send_json({"ok": False,
                                        "error": "unknown item"}, 404)
            if not (0 <= x < world.width and 0 <= y < world.height):
                return self._send_json({"ok": False,
                                        "error": "off the map"}, 400)
            key = _item_cell_key(x, y)
            have = _item_cells.get(key, [iid, 0])
            if have[0] != iid:
                return self._send_json({"ok": False,
                                        "error": "something else is there"},
                                       409)
            _item_cells[key] = [iid, have[1] + qty]
            _save_items(_current_map)
            _mark_dirty()
            return self._send_json({"ok": True})

        if path == "/api/items/unplace":
            try:
                x, y = int(body.get("x")), int(body.get("y"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x/y required"}, 400)
            _item_cells.pop(_item_cell_key(x, y), None)
            _save_items(_current_map)
            _mark_dirty()
            return self._send_json({"ok": True})

        if path == "/api/npcs/create":
            # {tile_id, x, y} — put a folk on the map
            # v5.61: Melody is unique — she cannot be placed as a tile.
            if body.get("melody"):
                return self._send_json(
                    {"ok": False,
                     "error": "Melody is unique and cannot be duplicated"},
                    403)
            try:
                tid = int(body.get("tile_id"))
                x, y = int(body.get("x")), int(body.get("y"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "tile_id/x/y required"}, 400)
            if not (0 <= x < world.width and 0 <= y < world.height):
                return self._send_json({"ok": False,
                                        "error": "off the map"}, 400)
            nid = _npc_seq["next"]
            _npc_seq["next"] += 1
            n = {"id": nid, "name": f"Traveler {nid}", "tile_id": tid,
                 "x": x, "y": y, "role": "villager",
                 "line": "Mind the roads, traveler.", "stock": [],
                 "gear": {"weapon": None, "tool": None}}
            _npcs.append(n)
            _save_npcs(_current_map)
            _mark_dirty()
            _log_event(f"npc placed: {n['name']}")
            return self._send_json({"ok": True, "npc": n})

        if path == "/api/npcs/update":
            # {id, name?, role?, line?}
            # v5.61: Melody's identity is locked — id "melody_prime" bypasses
            # the int() cast. Her name/role cannot be changed.
            raw_id = body.get("id")
            if raw_id == _MELODY_PLAYER_ID:
                return self._send_json(
                    {"ok": False,
                     "error": "Melody's identity cannot be changed"}, 403)
            try:
                nid = int(raw_id)
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            n = _npc_by_id(nid)
            if n is None:
                return self._send_json({"ok": False,
                                        "error": "not found"}, 404)
            if "name" in body:
                n["name"] = str(body.get("name") or "").strip()[:32] \
                    or n["name"]
            if "role" in body:
                if body.get("role") not in ("villager", "merchant"):
                    return self._send_json({"ok": False,
                                            "error": "bad role"}, 400)
                n["role"] = body.get("role")
            if "line" in body:
                n["line"] = str(body.get("line") or "").strip()[:120]
            if "gear" in body:
                # {weapon: id|null, tool: id|null} — what's in their hands
                g = body.get("gear") or {}
                gear = {"weapon": None, "tool": None}
                for slot, kind in (("weapon", "weapon"), ("tool", "tool")):
                    iid = g.get(slot)
                    if iid is None:
                        continue
                    try:
                        iid = int(iid)
                    except (TypeError, ValueError):
                        return self._send_json(
                            {"ok": False, "error": "bad gear id"}, 400)
                    d = _item_by_id(iid)
                    if d is None or d.get("kind") != kind:
                        return self._send_json(
                            {"ok": False,
                             "error": f"{slot} must be a {kind}"}, 400)
                    gear[slot] = iid
                n["gear"] = gear
            _save_npcs(_current_map)
            _mark_dirty()
            return self._send_json({"ok": True, "npc": n})

        if path == "/api/npcs/delete":
            # v5.61: Melody cannot be deleted — she is unique.
            if body.get("id") == _MELODY_PLAYER_ID:
                return self._send_json(
                    {"ok": False, "error": "Melody cannot be deleted"}, 403)
            try:
                nid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            _npcs[:] = [n for n in _npcs if n["id"] != nid]
            _save_npcs(_current_map)
            _mark_dirty()
            return self._send_json({"ok": True})

        if path == "/api/npcs/stock":
            # {id, stock: [{item, price, qty}]} — a merchant's shelves
            try:
                nid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            n = _npc_by_id(nid)
            if n is None:
                return self._send_json({"ok": False,
                                        "error": "not found"}, 404)
            if n.get("role") != "merchant":
                return self._send_json({"ok": False,
                                        "error": "not a merchant"}, 400)
            stock = body.get("stock") or []
            if not isinstance(stock, list) or len(stock) > 24:
                return self._send_json({"ok": False,
                                        "error": "bad stock"}, 400)
            clean = []
            for ln in stock:
                try:
                    iid = int(ln.get("item"))
                    price = max(0, min(9999, int(ln.get("price", 0))))
                    qty = int(ln.get("qty", 1))
                    qty = -1 if qty < 0 else min(99, qty)
                except (TypeError, ValueError, AttributeError):
                    return self._send_json({"ok": False,
                                            "error": "bad stock line"}, 400)
                if _item_by_id(iid) is None:
                    return self._send_json({"ok": False,
                                            "error": "unknown item"}, 404)
                clean.append({"item": iid, "price": price, "qty": qty})
            n["stock"] = clean
            _save_npcs(_current_map)
            return self._send_json({"ok": True, "npc": n})

        if path == "/api/inv/equip":
            # {item} — put a weapon or tool in the hero's hands
            try:
                iid = int(body.get("item"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            d = _item_by_id(iid)
            if d is None or d["kind"] not in ("weapon", "tool"):
                return self._send_json({"ok": False,
                                        "error": "not equipable"}, 400)
            if _inv_count(iid) < 1:
                return self._send_json({"ok": False,
                                        "error": "not in your pack"}, 400)
            _equipped[d["kind"]] = iid
            _save_gear(_current_map)
            return self._send_json(_inv_state())

        if path == "/api/inv/unequip":
            slot = body.get("slot")
            if slot not in ("weapon", "tool"):
                return self._send_json({"ok": False, "error": "bad slot"},
                                       400)
            _equipped[slot] = None
            _save_gear(_current_map)
            return self._send_json(_inv_state())

        if path == "/api/inv/use":
            # {item} — eat food (belly+), quaff a draught is food-kind too
            try:
                iid = int(body.get("item"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            d = _item_by_id(iid)
            if d is None or d["kind"] != "food":
                return self._send_json({"ok": False,
                                        "error": "can't use that"}, 400)
            if not _inv_take(iid, 1):
                return self._send_json({"ok": False,
                                        "error": "none left"}, 400)
            if world_profile.get("meters", {}).get("belly"):
                _meters["belly"] = max(0, min(10,
                                              _meters["belly"] + d["power"]))
            return self._send_json({**_inv_state(), "nature": _nature_state(),
                                    "events": [{"t": "toast",
                                                "text": f"😋 ate {d['name']}"}]})

        if path == "/api/inv/drop":
            # {item} — set one down at the hero's feet
            try:
                iid = int(body.get("item"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            if _item_by_id(iid) is None or not _inv_take(iid, 1):
                return self._send_json({"ok": False,
                                        "error": "not in your pack"}, 400)
            hx, hy = play["tx"], play["ty"]
            key = _item_cell_key(hx, hy)
            have = _item_cells.get(key)
            if have and have[0] != iid:
                _inv_add(iid, 1)  # put it back — can't drop here
                return self._send_json({"ok": False,
                                        "error": "something else is there"},
                                       409)
            _item_cells[key] = [iid, (have[1] if have else 0) + 1]
            if _inv_count(iid) == 0:
                if _equipped.get("weapon") == iid:
                    _equipped["weapon"] = None
                if _equipped.get("tool") == iid:
                    _equipped["tool"] = None
            _save_items(_current_map)
            _mark_dirty()
            return self._send_json(_inv_state())

        if path == "/api/shop/buy":
            # {npc, item} — buy one off a merchant's shelf
            try:
                nid, iid = int(body.get("npc")), int(body.get("item"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"},
                                       400)
            n = _npc_by_id(nid)
            if n is None or n.get("role") != "merchant":
                return self._send_json({"ok": False,
                                        "error": "not a merchant"}, 404)
            ln = next((s for s in n.get("stock", [])
                       if s.get("item") == iid and s.get("qty", 0) != 0),
                      None)
            if ln is None:
                return self._send_json({"ok": False,
                                        "error": "sold out"}, 404)
            if _gold < ln["price"]:
                return self._send_json({"ok": False,
                                        "error": "not enough gold"}, 400)
            _gold -= ln["price"]
            if ln["qty"] > 0:
                ln["qty"] -= 1  # -1 = endless shelf, never runs out
            _inv_add(iid, 1)
            _save_npcs(_current_map)
            _save_gear(_current_map)
            d = _item_by_id(iid)
            return self._send_json({**_inv_state(), "npc": n,
                                    "events": [{"t": "toast",
                                                "text": f"🪙 bought "
                                                        f"{d['name']}"}]})

        if path == "/api/shop/sell":
            # {item} — sell one from the pack at half price
            try:
                iid = int(body.get("item"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            d = _item_by_id(iid)
            if d is None or not _inv_take(iid, 1):
                return self._send_json({"ok": False,
                                        "error": "not in your pack"}, 400)
            gain = max(1, d.get("price", 0) // 2)
            _gold += gain
            _save_gear(_current_map)
            if _inv_count(iid) == 0:
                if _equipped.get("weapon") == iid:
                    _equipped["weapon"] = None
                if _equipped.get("tool") == iid:
                    _equipped["tool"] = None
            return self._send_json({**_inv_state(), "gained": gain,
                                    "events": [{"t": "toast",
                                                "text": f"🪙 sold "
                                                        f"{d['name']} "
                                                        f"(+{gain})"}]})

        if path == "/api/patrol-paths":
            # v3.4: {legs: [[[x1,y1],[x2,y2]], ...]} -> {paths: [[[x,y],...]]}.
            # NPC legs ride the same Dijkstra the hero uses (walls avoided,
            # water swimmable).
            # v5.35: Phase 2 — a leg may carry a ghost flag as a third
            # element ([from, to, 1]): an ethereal walker's legs path straight
            # through walls, like the builder noclip rule. The client sets it
            # from the anchor's resolved collision trait (instance > type).
            legs = body.get("legs", [])
            if not isinstance(legs, list) or len(legs) > 64:
                return self._send_json({"ok": False, "error": "bad legs"}, 400)
            paths = []
            swims = []
            for leg in legs:
                try:
                    (x1, y1), (x2, y2) = leg[0], leg[1]
                    ghost = len(leg) > 2 and bool(leg[2])
                    cells, _swim, _deep = _find_path(int(x1), int(y1),
                                                    int(x2), int(y2),
                                                    ghost=ghost)
                except (TypeError, ValueError, IndexError):
                    cells, _swim = [], []
                paths.append([list(c) for c in cells])
                swims.append([1 if s else 0 for s in _swim])
            return self._send_json({"ok": True, "paths": paths, "swims": swims})

        if path == "/api/custom/update":
            # v3.3: rename / re-designate an imported tile — {id, name?, preset?}
            # v5.29: + explicit category assignment {subcategory?}. Guardrails
            # are enforced server-side (never trust the client alone): a
            # contradicting assignment is auto-corrected with a note, never
            # rejected. A rename re-derives the category only while it is
            # machine-assigned; an explicit hand wins.
            try:
                tid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            entry, scope = _find_custom(tid)
            if entry is None:
                return self._send_json({"ok": False, "error": "not found"}, 404)
            note = None
            renamed = False
            preset_changed = False
            if "name" in body:
                new_name = str(body.get("name", "")).strip()[:24] or entry["name"]
                renamed = new_name != entry["name"]
                entry["name"] = new_name
            if "preset" in body:
                preset = body.get("preset")
                if preset not in TILE_PRESETS:
                    return self._send_json({"ok": False, "error": "unknown preset"}, 400)
                preset_changed = preset != entry["preset"]
                entry["preset"] = preset
                entry["solid"] = TILE_PRESETS[preset]["solid"]
                entry["height"] = TILE_PRESETS[preset]["height"]
                entry["swim"] = bool(TILE_PRESETS[preset].get("swim", False))
                entry["deep"] = bool(TILE_PRESETS[preset].get("deep", False))
            # v5.29: category assignment — explicit wins over auto, but the
            # guardrails validate it either way.
            if "subcategory" in body:
                sub, moved, note = core.validate_taxonomy(
                    entry["name"], entry["preset"], body.get("subcategory"))
                entry["subcategory"] = sub
                # v5.29: a corrected assignment was never the user's hand —
                # it stays machine-assigned so a later rename re-derives it;
                # an accepted hand becomes explicit.
                entry["subcategory_auto"] = moved
            elif ((renamed or preset_changed)
                    and entry.get("subcategory_auto", True)):
                # the name or preset changed and nobody hand-picked the
                # home — re-derive it from the new data.
                sub, _m, note = core.validate_taxonomy(
                    entry["name"], entry["preset"],
                    core.guess_subcategory(entry["name"], entry["preset"]))
                entry["subcategory"] = sub
            elif preset_changed:
                # the hand was picked for the OLD preset — re-check it
                # against the new one (a character can't stay in containers).
                sub, moved, note = core.validate_taxonomy(
                    entry["name"], entry["preset"],
                    entry.get("subcategory"))
                if moved:
                    entry["subcategory"] = sub
                    entry["subcategory_auto"] = True
            if "height" in body:
                # v5.10: explicit per-tile height override (-2..3)
                try:
                    entry["height"] = max(core.HEIGHT_MIN,
                                          min(core.HEIGHT_MAX, int(body.get("height"))))
                except (TypeError, ValueError):
                    return self._send_json({"ok": False, "error": "bad height"}, 400)
            # v5.37: animator — retime frames + per-tile color/action/magic FX.
            if "frame_ms" in body:
                try:
                    entry["frame_ms"] = max(80, min(2000,
                                                   int(body.get("frame_ms"))))
                except (TypeError, ValueError):
                    return self._send_json({"ok": False, "error": "bad frame_ms"},
                                           400)
            if "fx" in body:
                clean = _clean_fx(body.get("fx"))
                if clean:
                    entry["fx"] = clean
                else:
                    entry.pop("fx", None)
            # v5.43: animation states — the record both animator modes share.
            # v5.44: the frame-count hint lets frame_mods validate positions
            # against the art on disk.
            if "anim" in body:
                clean_a = _clean_anim(body.get("anim"),
                                      len(entry.get("files") or []))
                if clean_a:
                    entry["anim"] = clean_a
                else:
                    entry.pop("anim", None)
            # v5.61.0: character rig — actions -> directions -> frame clips.
            if "rig" in body:
                clean_r = _clean_rig(body.get("rig"),
                                     len(entry.get("files") or []))
                if clean_r:
                    entry["rig"] = clean_r
                else:
                    entry.pop("rig", None)
            # v5.61: palette swap — per-character recolor slots. Sanitized
            # like fx/anim; absent when no slot actually changes a color.
            if "palswap" in body:
                clean_p = _clean_palswap(body.get("palswap"))
                if clean_p:
                    entry["palswap"] = clean_p
                else:
                    entry.pop("palswap", None)
            t = assets.tiles.get(tid)
            if t is not None:
                t["name"] = entry["name"]
                t["preset"] = entry["preset"]
                # v5.29: the asset tile follows the registry's validated home
                t["subcategory"] = entry.get("subcategory")
                t["height"] = entry["height"]
                t["properties"]["height"] = entry["height"]
                t["properties"]["solid"] = bool(entry.get("solid", False))
                t["properties"]["swim"] = bool(entry.get("swim", False))
                t["properties"]["deep"] = bool(entry.get("deep", False))
            entry["taxonomy_v"] = 1  # v5.29: validated — skip boot migration
            _save_custom_registry(scope)
            resp = {"ok": True, "tile": _custom_public(entry)}
            if note:  # v5.29: guardrail correction — the client toasts this
                resp["note"] = note
            return self._send_json(resp)

        if path == "/api/anim/frame":
            # v5.44: filmstrip frame ops — {id, state, op, pos, ms?, dir?}.
            # op: dup | del | move | retime. Edits ONE state's frame
            # sequence (the shared anim record — beginner and advanced read
            # the same data). del prunes the file and renumbers; dup appends
            # a copy. Returns the cleaned record + frame count.
            if not core.PIL_AVAILABLE:
                return self._send_json({"ok": False,
                                        "error": "image support unavailable"},
                                       500)
            try:
                tid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            entry, scope = _find_custom(tid)
            if entry is None:
                return self._send_json({"ok": False, "error": "not found"},
                                       404)
            op = body.get("op")
            state = body.get("state", "idle")
            try:
                pos = int(body.get("pos", -1))
            except (TypeError, ValueError):
                pos = -1
            try:
                direction = int(body.get("dir", 0))
            except (TypeError, ValueError):
                direction = 0
            tile_dir = SHARED_DIR if scope == "shared" else _custom_dir()
            anim, n_or_err = _anim_frame_op(entry, tile_dir, state, op, pos,
                                            ms=body.get("ms"),
                                            direction=direction)
            if anim is None:
                return self._send_json({"ok": False, "error": n_or_err}, 400)
            _save_custom_registry(scope)
            return self._send_json({"ok": True, "anim": anim,
                                    "frames": n_or_err,
                                    "tile": _custom_public(entry)})

        if path == "/api/anim/export":
            # v5.44: render one animation state through the full stack
            # (frames -> per-frame mods -> H/S/B -> act -> FX layers ->
            # tween) and hand it back. {id, state, format} where format is
            # gif | pngseq | sheet | json. gif/pngseq/sheet ride as dataURLs;
            # json is the single-file share doc (frames + anim record).
            if not core.PIL_AVAILABLE:
                return self._send_json({"ok": False,
                                        "error": "image support unavailable"},
                                       500)
            try:
                tid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            entry, scope = _find_custom(tid)
            if entry is None:
                return self._send_json({"ok": False, "error": "not found"},
                                       404)
            fmt = body.get("format", "gif")
            if fmt not in ("gif", "pngseq", "sheet", "json"):
                return self._send_json({"ok": False, "error": "bad format"},
                                       400)
            state = body.get("state", "idle")
            if state not in ANIM_STATES:
                return self._send_json({"ok": False, "error": "bad state"},
                                       400)
            files = list(entry.get("files") or [])
            tile_dir = SHARED_DIR if scope == "shared" else _custom_dir()
            anim = _clean_anim(entry.get("anim"), len(files))
            sd = (anim["states"].get(state) if anim else None) or {}
            seq = _render_anim_sequence(tile_dir, files, sd)
            if not seq:
                return self._send_json({"ok": False,
                                        "error": "nothing to render"}, 400)
            name = re.sub(r"[^a-z0-9]+", "-",
                          str(entry.get("name", "tile")).lower()).strip("-")
            name = name or "tile"
            meta = {"state": state, "frames": len(seq),
                    "ms_total": int(sum(m for _, m in seq))}
            if fmt == "gif":
                buf = io.BytesIO()
                imgs = [im for im, _ in seq]
                durs = [max(20, int(m)) for _, m in seq]
                try:
                    imgs[0].save(buf, "GIF", save_all=True,
                                 append_images=imgs[1:], duration=durs,
                                 loop=0, disposal=2)
                except Exception as e:
                    return self._send_json({"ok": False,
                                            "error": f"gif failed: {e}"}, 500)
                data = ("data:image/gif;base64," +
                        base64.b64encode(buf.getvalue()).decode("ascii"))
                meta["file"] = f"{name}-{state}.gif"
            elif fmt == "pngseq":
                zbuf = io.BytesIO()
                try:
                    with zipfile.ZipFile(zbuf, "w",
                                         zipfile.ZIP_DEFLATED) as zf:
                        for i, (im, _) in enumerate(seq):
                            pbuf = io.BytesIO()
                            im.save(pbuf, "PNG")
                            zf.writestr(f"{name}-{state}-{i:03d}.png",
                                        pbuf.getvalue())
                except Exception as e:
                    return self._send_json({"ok": False,
                                            "error": f"zip failed: {e}"}, 500)
                data = ("data:application/zip;base64," +
                        base64.b64encode(zbuf.getvalue()).decode("ascii"))
                meta["file"] = f"{name}-{state}-pngseq.zip"
            elif fmt == "sheet":
                n = len(seq)
                cw, ch = seq[0][0].size
                cols = max(1, int(math.ceil(math.sqrt(n))))
                rows = max(1, int(math.ceil(n / cols)))
                sheet = core.Image.new("RGBA", (cols * cw, rows * ch),
                                       (0, 0, 0, 0))
                for i, (im, _) in enumerate(seq):
                    sheet.paste(im, ((i % cols) * cw, (i // cols) * ch), im)
                sbuf = io.BytesIO()
                sheet.save(sbuf, "PNG")
                data = ("data:image/png;base64," +
                        base64.b64encode(sbuf.getvalue()).decode("ascii"))
                meta.update({"file": f"{name}-{state}-sheet.png", "cols": cols,
                             "rows": rows, "cell": [cw, ch]})
            else:  # json — the single-file share format: RAW base frames in
                # file order + the full anim record, so an import is a
                # lossless round-trip. (Rendered frames would double-apply
                # the stack: baked into the art AND re-applied from anim.)
                b64 = []
                try:
                    for fn in files[:64]:
                        with core.Image.open(
                                os.path.join(tile_dir, fn)) as im:
                            pbuf = io.BytesIO()
                            im.convert("RGBA").save(pbuf, "PNG")
                            b64.append(base64.b64encode(
                                pbuf.getvalue()).decode("ascii"))
                except Exception as e:
                    return self._send_json({"ok": False,
                                            "error": f"art failed: {e}"}, 500)
                if not b64:
                    return self._send_json({"ok": False,
                                            "error": "nothing to share"},
                                           400)
                doc = _anim_share_doc(entry, tile_dir, state, sd, b64)
                meta["file"] = f"{name}-{state}.crumbs-anim.json"
                return self._send_json({"ok": True, "format": fmt,
                                        "doc": doc, "meta": meta})
            return self._send_json({"ok": True, "format": fmt, "data": data,
                                    "meta": meta})

        if path == "/api/anim/import":
            # v5.44: the JSON share format back into a tile — {doc}. The doc
            # is validated (format tag, frame count, real decodable PNGs) and
            # the anim record is re-sanitized; a bad doc is rejected, never
            # half-imported.
            if not core.PIL_AVAILABLE:
                return self._send_json({"ok": False,
                                        "error": "image support unavailable"},
                                       500)
            doc = body.get("doc")
            if not isinstance(doc, dict) or \
                    doc.get("format") != "crumbs-anim/1":
                return self._send_json({"ok": False,
                                        "error": "not a crumbs anim doc"},
                                       400)
            raw_frames = doc.get("frames")
            if not isinstance(raw_frames, list) or \
                    not (1 <= len(raw_frames) <= 64):
                return self._send_json({"ok": False,
                                        "error": "bad frame count"}, 400)
            frames = []
            try:
                for i, b64 in enumerate(raw_frames):
                    if not isinstance(b64, str) or len(b64) > 2_000_000:
                        raise ValueError(f"frame {i}: too large")
                    raw = base64.b64decode(b64)
                    frames.append(self._safe_open_image(
                        raw, f"import frame {i}"))
            except Exception as e:
                return self._send_json({"ok": False,
                                        "error": f"bad frame art: {e}"}, 400)
            anim = _clean_anim(doc.get("anim"), len(frames))
            name = str(doc.get("tile", "imported")).strip()[:24] or "imported"
            try:
                entry, note = _store_custom_tile(
                    name, "decor", 400, frames, _body_scope(body), anim=anim)
            except Exception as e:
                return self._send_json({"ok": False,
                                        "error": f"import failed: {e}"}, 400)
            resp = {"ok": True, "tile": _custom_public(entry)}
            if note:
                resp["note"] = note
            return self._send_json(resp)

        if path == "/api/tile-traits":
            # v5.35: Phase 2 — {tile_id, traits} writes this vault's
            # per-tile-type traits. Sanitized through core.sanitize_traits;
            # an empty result erases the entry (back to global defaults).
            # Works for sprite tiles and custom tiles alike.
            try:
                tid = int(body.get("tile_id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad tile_id"}, 400)
            clean = core.sanitize_traits(body.get("traits"))
            if clean:
                _tile_traits[str(tid)] = clean
            else:
                _tile_traits.pop(str(tid), None)
            _save_tile_traits()
            return self._send_json({"ok": True,
                                    "traits": _tile_traits.get(str(tid), {})})

        if path == "/api/custom/share":
            # v3.8: move an imported tile between shelves — {id, scope}.
            # "shared" publishes it to the shared library (git-tracked, so a
            # pull delivers it to every deployment); "local" pulls it back to
            # this device only.
            try:
                tid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            scope = _body_scope(body)
            entry, cur = _find_custom(tid)
            if entry is None:
                return self._send_json({"ok": False, "error": "not found"}, 404)
            if entry.get("pack") == "starter":
                # v5.9: starter tiles share one packed strip — built in, can't move
                return self._send_json({"ok": False, "error": "starter tiles are built in"}, 403)
            if cur != scope:
                src_dir = SHARED_DIR if cur == "shared" else _custom_dir()
                dst_dir = SHARED_DIR if scope == "shared" else _custom_dir()
                try:
                    for fn in entry.get("files", []):
                        os.rename(os.path.join(src_dir, fn), os.path.join(dst_dir, fn))
                except OSError as e:
                    return self._send_json({"ok": False, "error": f"could not move files: {e}"}, 500)
                if cur == "shared":
                    _shared_tiles[:] = [e for e in _shared_tiles if int(e["id"]) != tid]
                    _custom_tiles.append(entry)
                else:
                    _custom_tiles[:] = [e for e in _custom_tiles if int(e["id"]) != tid]
                    _shared_tiles.append(entry)
                entry["scope"] = scope
                _save_custom_registry("local")
                _save_custom_registry("shared")
            return self._send_json({"ok": True, "tile": _custom_public(entry)})

        if path == "/api/custom/delete":
            # v3.3: delete an imported tile — {id}. Files removed, map scrubbed.
            try:
                tid = int(body.get("id"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "bad id"}, 400)
            entry, scope = _find_custom(tid)
            if entry is None:
                return self._send_json({"ok": False, "error": "not found"}, 404)
            if entry.get("pack") == "starter":
                # v5.9: starter tiles share one packed strip — built in, can't delete
                return self._send_json({"ok": False, "error": "starter tiles are built in"}, 403)
            if entry.get("_from_pack"):
                # v5.14: art-pack tiles share packed strips — delete the pack's
                # files to uninstall it, not tile by tile
                return self._send_json({"ok": False, "error": "pack tiles uninstall with their pack"}, 403)
            tile_dir = SHARED_DIR if scope == "shared" else _custom_dir()
            if scope == "shared":
                _shared_tiles[:] = [e for e in _shared_tiles if int(e["id"]) != tid]
            else:
                _custom_tiles[:] = [e for e in _custom_tiles if int(e["id"]) != tid]
            for fn in entry.get("files", []):
                try:
                    os.remove(os.path.join(tile_dir, fn))
                except OSError:
                    pass
            assets.tiles.pop(tid, None)
            # v3.4: patrols riding a deleted tile go with it
            if any(p["tile_id"] == tid for p in _patrols):
                _patrols[:] = [p for p in _patrols if p["tile_id"] != tid]
                _save_patrols()
            for y in range(world.height):
                for x in range(world.width):
                    if world.data[y][x] == tid:
                        world.data[y][x] = 0
                    if core.obj_tid(world.object_layer[y][x]) == tid:
                        world.object_layer[y][x] = None
            _save_custom_registry(scope)
            _mark_dirty()
            return self._send_json({"ok": True})

        if path == "/api/undo":
            cmd = history.undo_stack[-1] if history.undo_stack else None
            ok = history.undo()
            if ok:
                if cmd is not None:
                    _birth_record("undo", cmd, forward=False)  # v5.51
                _mark_dirty()
                # v5.42.1: the live grids are exactly the command's recorded
                # before-state — adopt its rev so the height cache hits.
                _sync_rev_from_stack(history.redo_stack, "before")
            return self._send_json({"ok": ok})

        if path == "/api/redo":
            cmd = history.redo_stack[-1] if history.redo_stack else None
            ok = history.redo()
            if ok:
                if cmd is not None:
                    _birth_record("redo", cmd, forward=True)  # v5.51
                _mark_dirty()
                _sync_rev_from_stack(history.undo_stack, "after")
            return self._send_json({"ok": ok})

        if path == "/api/history_jump":
            # v6.4.15 (#6): jump the undo stack to a depth in one request —
            # undo (or redo) repeatedly until undo_depth == to. One dirty
            # mark for the whole jump, rev sync + one birth event per step,
            # exactly like /api/undo and /api/redo do per step. Out-of-range
            # targets clamp (to < 0 -> 0, to > max -> max); a jump to the
            # current depth is a no-op ok.
            try:
                _to = int(body.get("to", 0))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "to must be a number"}, 400)
            _max_depth = len(history.undo_stack) + len(history.redo_stack)
            _to = max(0, min(_to, _max_depth))
            _moved = 0
            if _to < len(history.undo_stack):
                while len(history.undo_stack) > _to:
                    _cmd = history.undo_stack[-1]
                    if not history.undo():
                        break
                    _birth_record("undo", _cmd, forward=False)
                    _moved += 1
                if _moved:
                    _mark_dirty()
                    _sync_rev_from_stack(history.redo_stack, "before")
            elif _to > len(history.undo_stack):
                while len(history.undo_stack) < _to:
                    _cmd = (history.redo_stack[-1]
                            if history.redo_stack else None)
                    if not history.redo():
                        break
                    if _cmd is not None:
                        _birth_record("redo", _cmd, forward=True)
                    _moved += 1
                if _moved:
                    _mark_dirty()
                    _sync_rev_from_stack(history.undo_stack, "after")
            return self._send_json({"ok": True, "moved": _moved,
                                    "undo_depth": len(history.undo_stack),
                                    "redo_depth": len(history.redo_stack)})

        if path == "/api/generate-overlay":
            # v5.23: apply a generated biome to the current ground only.
            # Objects, collision, rules, nature and names are preserved.
            preset_id = str(body.get("preset", "") or "")
            noise_over = None
            biome = str(body.get("biome", "dungeon"))
            if preset_id:
                preset = core.GENERATION_PRESETS.get(preset_id)
                if not preset:
                    return self._send_json({"ok": False, "error": "unknown preset"}, 400)
                biome = preset["biome"]; noise_over = preset["noise"] or None
            if biome not in core.BIOMES:
                return self._send_json({"ok": False, "error": "unknown biome"}, 400)
            mode = str(body.get("mode", "empty"))
            if mode not in ("empty", "replace"):
                return self._send_json({"ok": False, "error": "mode must be empty or replace"}, 400)
            # v5.61.0: entity selection for overlay — same as Map gen.
            # Defaults all True for backward compat.
            _ent = body.get("entities") or {}
            entities = {
                "trees": bool(_ent.get("trees", True)),
                "animals": bool(_ent.get("animals", True)),
                "creatures": bool(_ent.get("creatures", True)),
                "characters": bool(_ent.get("characters", True)),
            }
            seed = body.get("seed")
            seed = int(seed) if isinstance(seed,int) or (isinstance(seed,str) and seed.strip().lstrip("-").isdigit()) else None
            if seed is None: seed = random.randrange(1_000_000_000)
            overlay = core.WorldMap(world.width, world.height, assets)
            overlay.generate_biome(biome, seed, noise_over)
            changes=[]
            for yy in range(world.height):
                for xx in range(world.width):
                    old=world.data[yy][xx]; new=overlay.data[yy][xx]
                    if (mode == "replace" or old == 0) and old != new:
                        changes.append((xx,yy,new))
            ent_result = []
            def _do():
                for xx,yy,new in changes: world.data[yy][xx]=new
                map_meta["biome"]=biome; map_meta["seed"]=seed
                if preset_id: map_meta["preset"]=preset_id
                else: map_meta.pop("preset",None)
                _clear_natural_cache()  # v5.42.1: new seed, new ground
                # v5.61.0: populate entities on overlay too (trees + movers)
                ent_result.append(_populate_entities(biome, seed, entities))
                _mark_dirty()
            _undoable("overlay " + biome, _do)
            trees_n, movers_n = ent_result[0] if ent_result else (0, 0)
            _log_event(f"overlay {biome} (seed {seed}, {mode}, {len(changes)} tiles, +{trees_n} trees, +{movers_n} movers)")
            return self._send_json({"ok": True, "biome": biome, "seed": seed, "mode": mode, "painted": len(changes),
                                    "entities": {"trees": trees_n, "movers": movers_n}})

        if path == "/api/generate":
            # v5.16: a named preset is a deterministic recipe — same seed,
            # same map, every time. A raw biome still works on its own.
            preset_id = str(body.get("preset", "") or "")
            noise_over = None
            biome = str(body.get("biome", "dungeon"))
            if preset_id:
                preset = core.GENERATION_PRESETS.get(preset_id)
                if not preset:
                    return self._send_json({"ok": False,
                                            "error": "unknown preset"}, 400)
                biome = preset["biome"]
                noise_over = preset["noise"] or None
            if biome not in core.BIOMES:
                return self._send_json({"ok": False, "error": "unknown biome"}, 400)
            seed = body.get("seed")
            seed = int(seed) if isinstance(seed, int) or (isinstance(seed, str) and seed.strip().lstrip("-").isdigit()) else None
            if seed is None:
                # v5.0: a blank seed still gets a concrete one — otherwise the
                # build can't be reproduced or restored by the eraser.
                seed = random.randrange(1_000_000_000)
            # v5.61: entity placement selectors — all on by default.
            # Client sends {trees: bool, animals: bool, creatures: bool,
            # characters: bool}. Missing = all True (backward compatible).
            ent = body.get("entities") or {}
            entities = {
                "trees": bool(ent.get("trees", True)),
                "animals": bool(ent.get("animals", True)),
                "creatures": bool(ent.get("creatures", True)),
                "characters": bool(ent.get("characters", True)),
            }
            ent_result = []  # v5.61: _undoable doesn't propagate return values
            def _do():
                world.generate_biome(biome, seed, noise_over)
                map_meta["biome"] = biome  # v5.0: the eraser needs the seed
                map_meta["seed"] = seed
                if preset_id:
                    map_meta["preset"] = preset_id  # v5.16: which recipe
                # v5.29: a fresh build has no hand-set heights
                world.height_override = [[None] * world.width
                                         for _ in range(world.height)]
                # v5.46: a fresh build has no meaning yet — stale tags over
                # new tiles would paint lies. Fresh rule controls too.
                world.semantic_layer = [[None] * world.width
                                        for _ in range(world.height)]
                world.hazard_layer = [[False] * world.width
                                      for _ in range(world.height)]
                world.semantic_settings = _default_sem_settings()  # v5.50.4: fresh maps start from saved look defaults
                rules.clear()
                rules.update(DEFAULT_RULES)  # v3.7: fresh build, fresh rules
                world_profile["meters"] = dict(DEFAULT_WORLD["meters"])  # v4.0
                world_profile["weather"] = DEFAULT_WORLD["weather"]  # v4.1: fresh sky
                traits_grid[:] = _blank_traits()  # v4.0: fresh build, fresh nature
                object_names.clear()  # v5.1: fresh build, no names yet
                _save_names(_current_map)
                _save_rules(_current_map)
                _save_traits(_current_map)
                _clear_natural_cache()  # v5.42.1: new seed, new ground
                # v5.61: populate entities (trees on objects, movers as
                # NPCs with patrols) — only on fresh generation.
                ent_result.append(_populate_entities(biome, seed, entities))
                _mark_dirty()
            _undoable("generate " + biome, _do, full=True)  # v5.0: whole build, one step
            trees_n, movers_n = ent_result[0] if ent_result else (0, 0)
            _log_event(f"generated {biome} (seed {seed})")  # v5.6
            return self._send_json({"ok": True, "biome": biome, "seed": seed,
                                    "rules": rules,
                                    "entities": {"trees": trees_n,
                                                 "movers": movers_n}})

        if path == "/api/newmap":
            # v5.20: Reset map — archive the current build first (world.save
            # rotates it to .backup, restorable from Load), then a fresh
            # blank map takes its place: default rules, nature and names.
            # One undo step, same as generate.
            w, h = world.width, world.height
            def _do():
                _save_now(_current_map)  # archive -> .backup before wiping
                world.data = [[0 for _ in range(w)] for _ in range(h)]
                world.object_layer = [[None for _ in range(w)]
                                      for _ in range(h)]
                world.collision_layer = [[False for _ in range(w)]
                                         for _ in range(h)]
                # v5.29: a blank map has no hand-set heights
                world.height_override = [[None] * w for _ in range(h)]
                # v5.46: a blank map has no meaning and no hazards either
                world.semantic_layer = [[None] * w for _ in range(h)]
                world.hazard_layer = [[False] * w for _ in range(h)]
                world.semantic_settings = _default_sem_settings()  # v5.50.4: fresh maps start from saved look defaults
                rules.clear()
                rules.update(DEFAULT_RULES)  # v3.7: fresh build, fresh rules
                world_profile["meters"] = dict(DEFAULT_WORLD["meters"])  # v4.0
                world_profile["weather"] = DEFAULT_WORLD["weather"]  # v4.1
                traits_grid[:] = _blank_traits()  # v4.0: fresh nature
                object_names.clear()  # v5.1: fresh build, no names yet
                _save_names(_current_map)
                _save_rules(_current_map)
                _save_traits(_current_map)
                _clear_natural_cache()  # v5.42.1: blank map, no seed ground
                _mark_dirty()
            _undoable("reset map", _do, full=True)  # v5.0: whole reset, one step
            _log_event("map reset to blank")  # v5.6
            return self._send_json({"ok": True})

        if path == "/api/clear_layer":
            layer = body.get("layer", "tiles")
            if layer not in LAYERS:
                return self._send_json({"ok": False, "error": "bad layer"}, 400)
            grid, default = _grid(layer), _default_value(layer)
            if all(v == default for row in grid for v in row):
                return self._send_json({"ok": True, "noop": True})
            def _do():
                grid, default = _grid(layer), _default_value(layer)
                for yy in range(world.height):
                    for xx in range(world.width):
                        grid[yy][xx] = default
                if layer == "objects" and object_names:
                    # v5.1: clearing the cast clears their names
                    object_names.clear()
                    _save_names(_current_map)
                _mark_dirty()
            _undoable("clear " + layer, _do)  # v5.0
            return self._send_json({"ok": True, "layer": layer})

        if path == "/api/resize":
            try:
                w, h = int(body.get("width", world.width)), int(body.get("height", world.height))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "width/height ints required"}, 400)
            # v6.5: a grown map is bigger than MAP_MAX — the cap must never
            # force-shrink it (a resize dialog showing 600x600 used to
            # silently shrink it to 500x500). Manual resize still can't
            # GROW past MAP_MAX; only the growing map grows past it.
            w = max(4, min(max(MAP_MAX, world.width), w))
            h = max(4, min(max(MAP_MAX, world.height), h))
            if w == world.width and h == world.height:
                return self._send_json({"ok": True, "noop": True})
            def _do():
                world.resize(w, h)
                _fit_traits()  # v4.0: keep the nature grid matched to the map
                _save_traits(_current_map)
                # v5.1: names outside the new bounds fall off with their tiles
                for k in [k for k in object_names
                          if int(k.split(",")[0]) >= w or int(k.split(",")[1]) >= h]:
                    del object_names[k]
                _save_names(_current_map)
                _clear_natural_cache()  # v5.42.1: dims changed
                _mark_dirty()
            _undoable("resize", _do, full=True)  # v5.0: dims undo too now
            return self._send_json({"ok": True, "width": w, "height": h})

        if path == "/api/save":
            name = _safe_name(body.get("filename") or DEFAULT_SAVE)
            if not name.endswith(".json"):
                name += ".json"
            _revert_rule_mods()  # v3.9: a playtest never permanently edits the build
            _revert_nature_mods()  # v4.0: gathered wood / built fires neither
            now = int(time.time())
            map_meta.setdefault("created", now)  # v5.6: map metadata
            map_meta["modified"] = now
            ok = world.save(_vpath(name),
                            schema=SCHEMA_VERSION)  # v5.16: stamp the schema
            if ok:
                _save_state["dirty"] = False  # v5.61: manual save clears dirty
                _save_state["dirty_changes"] = 0  # v6.4.15 (#5): a manual save clears the count too — /api/save bypasses _save_now
                _save_rules(name)  # v3.7
                _save_missions(name)  # v5.12: Melody's missions ride along
                _checkpoint_save()  # v5.21.x: checkpoint rides alongside the save
                _log_event(f"saved {name}")
            return self._send_json({"ok": ok, "file": name})

        if path == "/api/load":
            name = _safe_name(body.get("filename"))
            if not name:
                return self._send_json({"ok": False, "error": "filename required"}, 400)
            # v6.4.22 (#17): variants are arrangements of a world,
            # never the open world itself — they load through
            # /api/variants/load, so a variant filename here is a
            # forged or stale request and refuses plainly.
            if _bad_map_name(name):
                return self._send_json({"ok": False, "error": "that name can't be used"}, 400)
            if _is_variant_file(name):
                return self._send_json({"ok": False, "error": "variants load from the Variants section"}, 400)
            p = _vpath(name)
            if not os.path.isfile(p):
                # v5.27: shipped starter templates stay global — a vault
                # may load them read-only, then save into its own vault.
                if name.startswith("template-"):
                    p = os.path.join(SCRIPT_DIR, name)
                if not os.path.isfile(p):
                    return self._send_json({"ok": False, "error": "file not found"}, 404)
            # v5.29: one shared switch path (loads portals too)
            # v6.5.2 (C1/H2+M7): force:true reverts — reloads even
            # with unsaved changes; without it a dirty same-map load
            # is a no-op, reported so the client can warn instead.
            ok, meta = _switch_map(name, p,
                                   force=bool(body.get("force")))
            resp = {"ok": ok, "width": world.width,
                    "height": world.height, "rules": rules,
                    "kind": _map_kind(name) if ok else None}
            if ok and meta and meta.get("noop"):
                resp["noop"] = True
                resp["reason"] = meta.get("reason") or "unsaved changes"
            return self._send_json(resp)

        if path == "/api/height-set":
            # v5.29: the height/depth tool — one POST per stroke.
            # {cells: [[x, y, h|null], ...]} — h in -2..3, null clears the
            # override back to tile-driven. One undo step per stroke.
            cells = body.get("cells")
            if not isinstance(cells, list):
                return self._send_json({"ok": False,
                                        "error": "cells required"}, 400)
            clean = []
            for c in cells:
                if not isinstance(c, (list, tuple)) or len(c) != 3:
                    continue
                x, y, h = c
                if not isinstance(x, int) or not isinstance(y, int):
                    continue
                if not (0 <= x < world.width and 0 <= y < world.height):
                    continue
                if h is None:
                    clean.append((x, y, None))
                elif isinstance(h, int):
                    clean.append((x, y, max(core.HEIGHT_MIN,
                                            min(core.HEIGHT_MAX, h))))
            if not clean:
                return self._send_json({"ok": True, "cells": 0})

            def _do():
                for x, y, h in clean:
                    world.height_override[y][x] = h
                _mark_dirty()
            _undoable("height stroke", _do)
            return self._send_json({"ok": True, "cells": len(clean)})

        if path == "/api/portals":
            # v5.29: this map's pocket links (POST form; the editor also
            # GETs it — see do_GET).
            return self._send_json({"ok": True, "portals": _portals})

        if path == "/api/portals/set":
            # v5.29: link (or re-link) the portal at x,y. With no "target"
            # a fresh pocket map is generated from seed/biome/preset and a
            # return portal is written into the pocket's own sidecar, so
            # the hero can always get back out.
            try:
                x = int(body.get("x")); y = int(body.get("y"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x/y ints required"}, 400)
            if not (0 <= x < world.width and 0 <= y < world.height):
                return self._send_json({"ok": False,
                                        "error": "x/y out of bounds"}, 400)
            label = str(body.get("label", "") or "")[:40]
            target = _safe_name(body.get("target") or "")
            # v5.42: explicit landing coords on the target map (for links
            # to existing maps). Blank = the target picks its own spawn.
            spawn = None
            if body.get("spawn_x") is not None or \
                    body.get("spawn_y") is not None:
                try:
                    sx = int(body.get("spawn_x")); sy = int(body.get("spawn_y"))
                except (TypeError, ValueError):
                    return self._send_json({"ok": False,
                                            "error": "spawn_x/spawn_y ints required"},
                                           400)
                if not (0 <= sx < MAP_MAX and 0 <= sy < MAP_MAX):
                    return self._send_json({"ok": False,
                                            "error": "spawn out of range"}, 400)
                spawn = [sx, sy]
            seed = body.get("seed")
            try:
                seed = int(seed) if seed is not None else None
            except (TypeError, ValueError):
                seed = None
            biome = str(body.get("biome", "dungeon") or "dungeon")
            if biome not in core.BIOMES:
                return self._send_json({"ok": False,
                                        "error": "unknown biome"}, 400)
            preset = body.get("preset")
            if preset not in (core.GENERATION_PRESETS or {}):
                preset = None
            try:
                w = max(4, min(MAP_MAX, int(body.get("width", 16))))
                h = max(4, min(MAP_MAX, int(body.get("height", 16))))
            except (TypeError, ValueError):
                w, h = 16, 16
            key = f"{x},{y}"

            def _do():
                tgt = target
                s = seed
                rxy = None
                # v5.29: the return portal must resolve to a file on disk —
                # make sure the parent map itself is saved before linking.
                _save_now(_current_map)
                if not tgt:
                    # generate a fresh pocket map for this link
                    tgt = _unique_pocket_name(_current_map or DEFAULT_SAVE)
                    if s is None:
                        s = random.randrange(1_000_000_000)
                    if not _generate_map_file(tgt, s, biome, preset, w, h):
                        raise RuntimeError("pocket generation failed")
                    # find a walkable cell in the pocket for its return
                    # portal — regenerate the same map in memory to look.
                    pb = biome
                    pover = None
                    if preset:
                        pp = core.GENERATION_PRESETS.get(preset)
                        if pp:
                            pb = pp["biome"]
                            pover = pp["noise"] or None
                    mem = core.WorldMap(w, h, assets)
                    mem.generate_biome(pb, s, pover)
                    sx, sy = w // 2, h // 2
                    if mem.collision_layer[sy][sx]:
                        for yy in range(h):
                            for xx in range(w):
                                if not mem.collision_layer[yy][xx]:
                                    sx, sy = xx, yy
                                    break
                            else:
                                continue
                            break
                    # the pocket links straight back home, landing on this
                    # very cell. Written to the pocket's own sidecar.
                    ret = {"target": _current_map or DEFAULT_SAVE,
                           "seed": None, "biome": biome, "preset": None,
                           "width": world.width, "height": world.height,
                           "label": "Back", "spawn": [x, y],
                           "return_xy": [x, y]}
                    _write_portal_sidecar(tgt, {f"{sx},{sy}": ret})
                    rxy = [sx, sy]
                else:
                    # v5.42: linking a named map (on disk now, regenerated
                    # later, or missing) — the explicit spawn (if any) is
                    # the landing cell; without one the target picks its
                    # own spawn at warp time.
                    rxy = spawn
                _portals[key] = {"x": x, "y": y, "target": tgt, "seed": s,
                                 "biome": biome, "preset": preset,
                                 "width": w, "height": h, "label": label,
                                 "spawn": rxy, "return_xy": rxy}
                _save_portals(_current_map)
                _mark_dirty()
            try:
                _undoable("link pocket map", _do, grids=False)  # v5.42.1: link is metadata
            except RuntimeError as e:
                return self._send_json({"ok": False, "error": str(e)}, 500)
            p = _portals.get(key, {})
            resp = {"ok": True, "target": p.get("target"),
                    "seed": p.get("seed"), "x": x, "y": y,
                    "spawn": p.get("spawn")}
            # v5.42: linking a map that isn't on disk yet — the portal
            # fizzles with a clear toast until the map exists.
            if target and not os.path.isfile(_vpath(target)) and seed is None:
                resp["note"] = (f"'{target}' isn't on disk yet — the portal "
                                "will fizzle until it is")
            return self._send_json(resp)

        if path == "/api/portals/clear":
            # v5.29: unlink the portal at x,y. The pocket map file itself
            # stays on disk — delete it from the Load picker if unwanted.
            try:
                x = int(body.get("x")); y = int(body.get("y"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x/y ints required"}, 400)
            key = f"{x},{y}"

            def _do():
                _portals.pop(key, None)
                _save_portals(_current_map)
                _mark_dirty()
            _undoable("unlink portal", _do, grids=False)  # v5.42.1: metadata-only
            return self._send_json({"ok": True})

        if path == "/api/neighbors/set":
            # v5.42: link (or clear) one edge of the current map to a
            # neighbor map. {edge: N|S|E|W, target: "map.json" | null}.
            # A cleared edge (null/blank target) is a wall again.
            edge = str(body.get("edge") or "").upper()
            if edge not in EDGES:
                return self._send_json({"ok": False,
                                        "error": "edge must be N/S/E/W"}, 400)
            raw_target = body.get("target")
            target = _safe_name(str(raw_target or "")) \
                if raw_target else None
            if target:
                tp = _vpath(target)
                if not os.path.isfile(tp) and not (
                        target.startswith("template-") and os.path.isfile(
                            os.path.join(SCRIPT_DIR, target))):
                    return self._send_json({"ok": False,
                                            "error": f"map '{target}' not found"},
                                           404)
                if target == _current_map:
                    return self._send_json({"ok": False,
                                            "error": "a map can't neighbor itself"},
                                           400)

            def _do():
                if target:
                    _neighbors[edge] = target
                else:
                    _neighbors.pop(edge, None)
                _save_neighbors(_current_map)
                _mark_dirty()
            _undoable("link neighbor map", _do, grids=False)  # v5.42.1: metadata-only
            _log_event(f"neighbor {edge} -> {target or 'none'}")
            return self._send_json({"ok": True, "edge": edge,
                                    "target": target})

        if path == "/api/portals/regenerate":
            # v5.29: rebuild the portal's pocket map from a (possibly new)
            # seed/biome/preset. The link stays; the file is replaced (the
            # old build is archived to .backup by world.save).
            try:
                x = int(body.get("x")); y = int(body.get("y"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x/y ints required"}, 400)
            p = _portal_at(x, y)
            if not p:
                return self._send_json({"ok": False,
                                        "error": "no portal there"}, 404)
            seed = body.get("seed", p.get("seed"))
            try:
                seed = int(seed) if seed is not None else None
            except (TypeError, ValueError):
                seed = None
            if seed is None:
                seed = random.randrange(1_000_000_000)
            biome = str(body.get("biome", p.get("biome") or "dungeon"))
            if biome not in core.BIOMES:
                return self._send_json({"ok": False,
                                        "error": "unknown biome"}, 400)
            preset = body.get("preset", p.get("preset"))
            if preset not in (core.GENERATION_PRESETS or {}):
                preset = None
            target = p["target"]

            def _do():
                if not _generate_map_file(target, seed, biome, preset,
                                          p["width"], p["height"]):
                    raise RuntimeError("pocket regeneration failed")
                p["seed"], p["biome"], p["preset"] = seed, biome, preset
                _save_portals(_current_map)
                _mark_dirty()
            try:
                _undoable("regenerate pocket", _do, grids=False)  # v5.42.1: file op, live grids untouched
            except RuntimeError as e:
                return self._send_json({"ok": False, "error": str(e)}, 500)
            _log_event(f"regenerated pocket {target} (seed {seed})")
            return self._send_json({"ok": True, "target": target,
                                    "seed": seed})

        if path == "/api/portals/enter":
            # v5.29: the editor's "step through" — switch to the portal's
            # target without play mode running.
            try:
                x = int(body.get("x")); y = int(body.get("y"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x/y ints required"}, 400)
            p = _portal_at(x, y)
            if not p:
                return self._send_json({"ok": False,
                                        "error": "no portal there"}, 404)
            ok, payload = _warp_to(p)
            if not ok:
                # v5.42: broken links explain themselves — never a bare fail
                return self._send_json({"ok": False,
                                        "error": (payload or {}).get("error")
                                        or "warp failed"}, 500)
            return self._send_json({"ok": True, **payload})

        if path == "/api/validate":
            # v5.6: one-tap map check — spawn, reachability, tile ids
            return self._send_json({"ok": True, "issues": _validate_map()})

        if path == "/api/repair_bad_tiles":
            # v6.4.15 (#18): one-tap fix for the mismatch warning — clear
            # every cell referencing a missing tile id (ground -> 0,
            # object -> None, the same clearing tile-delete does) as ONE
            # undo step. No bad cells: a no-op ok (no undo step, no dirty
            # mark). The predicate is re-checked inside the undo step,
            # so a cell whose tile exists is never cleared. Public mode
            # scoping comes free: do_POST already ran _auth_activate
            # under the vault lock, so this only ever touches the
            # caller's own world, like /api/paint and /api/bulk.
            for _lname, _layer in (("tiles", world.data),
                                   ("objects", world.object_layer)):
                if (not isinstance(_layer, list) or len(_layer) != world.height
                        or any(not isinstance(_r, list) or len(_r) != world.width
                               for _r in _layer)):
                    return self._send_json(
                        {"ok": False,
                         "error": "map layers are malformed; re-save the map to repair it"}, 400)
            def _bad_tid(tid):
                if not tid:
                    return False
                try:
                    return tid not in assets.tiles
                except TypeError:
                    return True   # an unhashable id can't be a known tile
            _targets = []
            for _y in range(world.height):
                for _x in range(world.width):
                    if _bad_tid(world.data[_y][_x]):
                        _targets.append((_x, _y, "tiles"))
                    if _bad_tid(core.obj_tid(world.object_layer[_y][_x])):
                        _targets.append((_x, _y, "objects"))
            if not _targets:
                return self._send_json({"ok": True, "cleared": 0, "tids": []})
            _cleared = []
            def _do():
                for (_x, _y, _layer) in _targets:
                    if _layer == "tiles":
                        _tid = world.data[_y][_x]
                        if _bad_tid(_tid):
                            world.data[_y][_x] = 0
                            _cleared.append(_tid)
                    else:
                        _tid = core.obj_tid(world.object_layer[_y][_x])
                        if _bad_tid(_tid):
                            world.object_layer[_y][_x] = None
                            _cleared.append(_tid)
                _mark_dirty()
            _undoable("repair broken tiles", _do)
            _tids = []
            for _t in _cleared:
                if _t not in _tids:
                    _tids.append(_t)
            _log_event(f"repaired {len(_cleared)} broken tile cell(s)")
            return self._send_json({"ok": True, "cleared": len(_cleared),
                                    "tids": _tids})

        if path == "/api/maps/rename":
            # v5.6: rename a map + its sidecars
            # v6.4.22 (#17): every refusal is decided before the
            # first move, and a failed move rolls the earlier ones
            # back — a rename is whole or it does not happen.
            src = _safe_name(body.get("from"))
            dst = _safe_name(body.get("to"))
            if not src or not dst:
                return self._send_json({"ok": False, "error": "from/to required"}, 400)
            if _bad_map_name(src) or _bad_map_name(dst):
                return self._send_json({"ok": False, "error": "that name can't be used — try letters or numbers"}, 400)
            if not dst.endswith(".json"):
                dst += ".json"
            if _bad_map_name(dst):
                return self._send_json({"ok": False, "error": "that name can't be used — try letters or numbers"}, 400)
            if _is_variant_file(src) or _is_variant_file(dst):
                return self._send_json({"ok": False, "error": "names can't contain .variant-"}, 400)
            if not dst[:-5].strip(" ."):
                return self._send_json({"ok": False, "error": "give the world a name"}, 400)
            if dst == src:
                return self._send_json({"ok": False, "error": "that is already the name"}, 400)
            src_base = src[:-5] if src.endswith(".json") else src
            dst_base = dst[:-5]
            if not os.path.isfile(_vpath(src)) and not any(
                    os.path.isfile(p) for p in _map_sidecars(src)):
                return self._send_json({"ok": False, "error": "that world is already gone"}, 404)
            _vme = self._session_user() if PUBLIC_MODE else None
            _vdir = _variant_dir(_vme)
            _same_store = (_vault_base() == _vdir)
            _variant_moves = []
            if _same_store:
                try:
                    for _f in os.listdir(_vdir):
                        if _f.startswith(src_base + ".variant-"):
                            _variant_moves.append(_f)
                        elif _f.startswith(dst_base + ".variant-"):
                            return self._send_json({"ok": False, "error": "name taken"}, 409)
                except OSError:
                    pass
            if any(os.path.exists(p) for p in _map_sidecars(dst)):
                return self._send_json({"ok": False, "error": "name taken"}, 409)
            # v6.4.22 (#17): the world's autosave rides its rename,
            # so unsaved-then-autosaved paint still loads back
            # under the new name instead of orphaning.
            _auto_src = "autosave_" + src_base
            _auto_dst = "autosave_" + dst_base
            _auto_moves = []
            for _ext in (".json",) + _SIDECAR_SUFFIXES:
                _p = _vpath(_auto_src + _ext)
                if os.path.isfile(_p):
                    if os.path.exists(_vpath(_auto_dst + _ext)):
                        return self._send_json({"ok": False, "error": "name taken"}, 409)
                    _auto_moves.append((_p, _vpath(_auto_dst + _ext)))
            moved_pairs = []
            try:
                for p in _map_sidecars(src):
                    if os.path.isfile(p):
                        ext = p[len(_vpath(src_base)):]
                        q = _vpath(dst_base + ext)
                        os.rename(p, q)
                        moved_pairs.append((q, p))
                for _p, _q in _auto_moves:
                    os.rename(_p, _q)
                    moved_pairs.append((_q, _p))
                # v6.4.18 (#15): a map's variants ride its rename
                # (same world, new name) — in the private store when
                # the map lives there; a Commons rename leaves
                # private variants keyed to the old name.
                for _f in _variant_moves:
                    _q = os.path.join(_vdir, dst_base + _f[len(src_base):])
                    _p = os.path.join(_vdir, _f)
                    os.rename(_p, _q)
                    moved_pairs.append((_q, _p))
            except OSError:
                for _q, _p in reversed(moved_pairs):
                    try:
                        os.rename(_q, _p)
                    except OSError:
                        pass
                return self._send_json({"ok": False, "error": "couldn't rename that world — nothing was renamed"}, 500)
            if not moved_pairs:
                return self._send_json({"ok": False, "error": "that world is already gone"}, 404)
            if _current_map == src:
                _current_map = dst
            _log_event(f"renamed {src} -> {dst}")
            return self._send_json({"ok": True, "file": dst})

        if path == "/api/maps/duplicate":
            # v5.6: copy a map + its sidecars (shutil is imported at module top)
            src = _safe_name(body.get("from"))
            dst = _safe_name(body.get("to"))
            if not src:
                return self._send_json({"ok": False, "error": "from required"}, 400)
            if not dst:
                base = src[:-5] if src.endswith(".json") else src
                dst = base + " copy.json"
            if not dst.endswith(".json"):
                dst += ".json"
            if _is_variant_file(dst):
                return self._send_json({"ok": False, "error": "names can't contain .variant-"}, 400)
            if _bad_map_name(src) or _bad_map_name(dst) or _is_variant_file(src):
                return self._send_json({"ok": False, "error": "that name can't be used — try letters or numbers"}, 400)
            if not os.path.isfile(_vpath(src)) and not any(
                    os.path.isfile(p) for p in _map_sidecars(src)):
                return self._send_json({"ok": False, "error": "that world is already gone"}, 404)
            if os.path.exists(_vpath(dst)):
                return self._send_json({"ok": False, "error": "name taken"}, 409)
            copied = 0
            src_base = src[:-5] if src.endswith(".json") else src
            dst_base = dst[:-5] if dst.endswith(".json") else dst
            for p in _map_sidecars(src):
                if os.path.isfile(p):
                    ext = p[len(_vpath(src_base)):]
                    shutil.copy2(p, _vpath(dst_base + ext))
                    copied += 1
            _log_event(f"duplicated {src} -> {dst}")
            return self._send_json({"ok": copied > 0, "file": dst})

        if path == "/api/maps/delete":
            # v5.6: delete moves to _trash/ — never permanent (house rule)
            # v6.4.22 (#17): the open world is never deleted out
            # from under the editor; a missing world answers plainly;
            # a failed move rolls back. Deleting any other world
            # never touches the open world's unsaved state.
            name = _safe_name(body.get("file"))
            if not name:
                return self._send_json({"ok": False, "error": "file required"}, 400)
            if _bad_map_name(name):
                return self._send_json({"ok": False, "error": "that name can't be used"}, 400)
            if _is_variant_file(name):
                return self._send_json({"ok": False, "error": "names can't contain .variant-"}, 400)
            if name == DEFAULT_SAVE:
                return self._send_json({"ok": False, "error": "cannot delete the default map"}, 400)
            if name == _current_map:
                return self._send_json({"ok": False, "current": True,
                                        "error": "That world is open right now — open a different world first, then delete it."}, 409)
            src_base = name[:-5] if name.endswith(".json") else name
            targets = [p for p in _map_sidecars(name) if os.path.isfile(p)]
            if not name.endswith(".json") and os.path.isfile(_vpath(name)):
                targets.append(_vpath(name))  # legacy .txt main file
            # v6.4.22 (#17): the world's autosave trashes with it —
            # a deleted world leaves no orphan recovery copy behind.
            for _ext in (".json",) + _SIDECAR_SUFFIXES:
                _p = _vpath("autosave_" + src_base + _ext)
                if os.path.isfile(_p):
                    targets.append(_p)
            _vme = self._session_user() if PUBLIC_MODE else None
            _vdir = _variant_dir(_vme)
            _variant_names = []
            if _vault_base() == _vdir:
                try:
                    _variant_names = [f for f in os.listdir(_vdir)
                                      if f.startswith(src_base + ".variant-")]
                except OSError:
                    _variant_names = []
            if not targets and not _variant_names:
                return self._send_json({"ok": False, "error": "that world is already gone"}, 404)
            try:
                os.makedirs(_trash_dir(), exist_ok=True)
            except OSError:
                return self._send_json({"ok": False, "error": "couldn't move that world to trash — nothing was deleted"}, 500)
            moved_pairs = []
            try:
                for p in targets:
                    if p == _vpath(name) and not name.endswith(".json"):
                        stem, ext = name, ""
                    elif os.path.basename(p).startswith("autosave_"):
                        stem, ext = os.path.basename(p), ""
                    else:
                        stem = src_base
                        ext = p[len(_vpath(src_base)):]
                    dest = os.path.join(_trash_dir(), stem + ext)
                    n = 1
                    while os.path.exists(dest):
                        dest = os.path.join(_trash_dir(), f"{stem}.{n}{ext}")
                        n += 1
                    os.rename(p, dest)
                    moved_pairs.append((dest, p))
                # v6.4.18 (#15): the map's variants trash with it
                # (same recoverable move, never permanent).
                for _f in _variant_names:
                    _dest = os.path.join(_trash_dir(), _f)
                    _n = 1
                    while os.path.exists(_dest):
                        _dest = os.path.join(_trash_dir(), f"{_f}.{_n}")
                        _n += 1
                    _src = os.path.join(_vdir, _f)
                    os.rename(_src, _dest)
                    moved_pairs.append((_dest, _src))
            except OSError:
                for _dest, _src in reversed(moved_pairs):
                    try:
                        os.rename(_dest, _src)
                    except OSError:
                        pass
                return self._send_json({"ok": False, "error": "couldn't move that world to trash — nothing was deleted"}, 500)
            _log_event(f"trashed {name}")
            return self._send_json({"ok": True, "file": name})

        if path == "/api/maps/import":
            # v5.6: load a map JSON someone sends you (validated on the way in)
            name = _safe_name(body.get("filename"))
            data = body.get("data")
            if not name or not isinstance(data, dict):
                return self._send_json({"ok": False, "error": "filename + data required"}, 400)
            if not name.endswith(".json"):
                name += ".json"
            if _is_variant_file(name):
                return self._send_json({"ok": False, "error": "names can't contain .variant-"}, 400)
            try:
                w, h = int(data["width"]), int(data["height"])
                assert 1 <= w <= GROW_MAX and 1 <= h <= GROW_MAX  # v6.5: was MAP_MAX — a grown map must import too
                for key in ("tiles", "objects", "collision"):
                    rows = data[key]
                    assert isinstance(rows, list) and len(rows) == h
                    for row in rows:
                        assert isinstance(row, list) and len(row) == w
                        for v in row:
                            assert v is None or isinstance(v, (int, bool))
            except (KeyError, TypeError, ValueError, AssertionError):
                return self._send_json({"ok": False, "error": "bad map shape"}, 400)
            try:
                json.dump({"version": data.get("version", 3.0), "width": w, "height": h,
                           "tiles": data["tiles"], "objects": data["objects"],
                           "collision": data["collision"]},
                          open(_vpath(name), "w"))
            except OSError:
                return self._send_json({"ok": False, "error": "cannot write"}, 500)
            _log_event(f"imported {name}")
            return self._send_json({"ok": True, "file": name})

        if path == "/api/maps/create":
            # v5.42: brand-new blank map file (the live map is untouched).
            # {name, width, height, kind} — kind groups it in the picker.
            name = _safe_name(body.get("name") or "")
            if not name:
                return self._send_json({"ok": False,
                                        "error": "name required"}, 400)
            if not name.endswith(".json"):
                name += ".json"
            if _is_variant_file(name):
                return self._send_json({"ok": False,
                                        "error": "names can't contain .variant-"}, 400)
            if os.path.exists(_vpath(name)):
                return self._send_json({"ok": False,
                                        "error": "name taken"}, 409)
            beginning = body.get("beginning", "blank")
            starter_sources = {
                "village": "starter-village",
                "dungeon": "starter-dungeon",
                "maze": "starter-maze",
            }
            if not isinstance(beginning, str) or (beginning != "blank" and beginning not in starter_sources):
                return self._send_json({"ok": False,
                                        "error": "unknown beginning"}, 400)
            # Stage 8: optional starter-roster hero pick — sanitized by the
            # same _valid_hero_list the /api/rules endpoint uses. A missing
            # or invalid pick never fails creation: the world just starts
            # heroless, exactly as before.
            hero_pick = _valid_hero_list([body.get("hero_tile")])
            hero_tile = hero_pick[0] if hero_pick else None
            if beginning != "blank":
                source = starter_sources[beginning]
                source_map = os.path.join(SCRIPT_DIR, "content", "maps", source + ".json")
                source_rules = os.path.join(SCRIPT_DIR, "content", "maps", source + ".rules.json")
                target_map, target_rules = _vpath(name), _rules_path(name)
                created_map = created_rules = False
                try:
                    with open(source_map, "r", encoding="utf-8") as f:
                        starter_data = json.load(f)
                    starter_rules = {}
                    try:
                        with open(source_rules, "r", encoding="utf-8") as f:
                            starter_rules = json.load(f)
                    except FileNotFoundError:
                        pass
                    if not isinstance(starter_data, dict):
                        raise ValueError("invalid starter map")
                    # v6.5: starter worlds start at MAP_MAX (500x500)
                    # like blank worlds — the 40x30 starter stays
                    # top-left anchored, the rest is default ground.
                    _expand_map_data(starter_data, MAP_MAX, MAP_MAX)
                    meta = starter_rules.get("meta") if isinstance(starter_rules, dict) else {}
                    meta = dict(meta) if isinstance(meta, dict) else {}
                    meta.update({"kind": "overworld", "created": int(time.time()),
                                 "modified": int(time.time()), "description": ""})
                    starter_rules["meta"] = meta
                    if hero_tile is not None:
                        tweaks = starter_rules.get("tweaks")
                        tweaks = dict(tweaks) if isinstance(tweaks, dict) else {}
                        tweaks["hero_tiles"] = [hero_tile]
                        tweaks["hero_tile"] = hero_tile
                        starter_rules["tweaks"] = tweaks
                    with open(target_map, "x", encoding="utf-8") as f:
                        created_map = True
                        json.dump(starter_data, f)
                    with open(target_rules, "x", encoding="utf-8") as f:
                        created_rules = True
                        json.dump(_stamp(starter_rules), f)
                    h, w = len(starter_data.get("tiles", [])), int(starter_data.get("width", 0))
                except (OSError, ValueError, TypeError, json.JSONDecodeError) as e:
                    for created, owned in ((target_map, created_map), (target_rules, created_rules)):
                        if not owned:
                            continue
                        try:
                            os.remove(created)
                        except OSError:
                            pass
                    print(f"[hud] starter creation failed: {e}")
                    return self._send_json({"ok": False,
                                            "error": "cannot create starter world"}, 500)
                _log_event(f"created map {name} from {beginning}")
                return self._send_json({"ok": True, "file": name,
                                        "width": w, "height": h, "kind": "overworld",
                                        "beginning": beginning,
                                        "hero_tile": hero_tile})
            try:
                # v5.61.0: Lloyd's call — starter maps default to 500x500.
                # Big worlds from the first tap.
                w = max(4, min(MAP_MAX, int(body.get("width", 500))))
                h = max(4, min(MAP_MAX, int(body.get("height", 500))))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "width/height ints required"},
                                       400)
            kind = body.get("kind") or "overworld"
            if kind not in MAP_KINDS:
                kind = "overworld"
            blank = core.WorldMap(w, h, assets)
            blank.semantic_settings = _default_sem_settings()  # v5.50.4: new maps start from saved look defaults
            if not blank.save(_vpath(name), schema=SCHEMA_VERSION):
                return self._send_json({"ok": False,
                                        "error": "cannot write"}, 500)
            blank_tweaks = dict(DEFAULT_RULES)
            if hero_tile is not None:
                blank_tweaks["hero_tiles"] = [hero_tile]
                blank_tweaks["hero_tile"] = hero_tile
            try:
                with open(_rules_path(name), "w") as f:
                    json.dump(_stamp({"tweaks": blank_tweaks,
                                      "meta": {"kind": kind,
                                               "created": int(time.time()),
                                               "modified": int(time.time()),
                                               "description": ""}}), f)
            except OSError:
                return self._send_json({"ok": False,
                                        "error": "cannot write rules"}, 500)
            _log_event(f"created map {name} ({w}x{h}, {kind})")
            return self._send_json({"ok": True, "file": name,
                                    "width": w, "height": h, "kind": kind,
                                    "hero_tile": hero_tile})

        if path == "/api/maps/meta":
            # v5.6: author/description for a map (stored in its rules sidecar)
            name = _safe_name(body.get("file"))
            if not name:
                return self._send_json({"ok": False, "error": "file required"}, 400)
            rp = _rules_path(name)
            try:
                saved = json.load(open(rp)) or {}
            except (OSError, ValueError):
                saved = {}
            meta = saved.get("meta") or {}
            if "author" in body:
                meta["author"] = str(body["author"])[:60]
            if "description" in body:
                meta["description"] = str(body["description"])[:280]
            # v5.42: pocket/interior flag — groups the map separately
            if "kind" in body:
                kind = body.get("kind")
                kind = kind if isinstance(kind, str) else ""
                meta["kind"] = kind if kind in MAP_KINDS else "overworld"
            # v6.5: growing-map opt-out — false pins a map at its current
            # size even when its kind would grow; absent/true = kind decides
            if "grow" in body and isinstance(body.get("grow"), bool):
                meta["grow"] = body["grow"]
            saved["meta"] = meta
            try:
                json.dump(saved, open(rp, "w"))
                ok = True
            except OSError:
                ok = False
            if ok and name == _current_map:
                map_meta.update(meta)
            return self._send_json({"ok": ok})

        if path == "/api/variants/save":
            # v6.4.18 (#15): snapshot the map AS SAVED under a name.
            # The source reads the caller's current vault (a Commons
            # map snapshots read-only); the variant lands in the
            # caller's private vault — shared ground is never written.
            me = self._session_user() if PUBLIC_MODE else None
            if PUBLIC_MODE and not me:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            file = _safe_name(body.get("file"))
            if not file or not file.endswith(".json") or _is_variant_file(file):
                return self._send_json({"ok": False, "error": "file required — pick a .json map"}, 400)
            if not os.path.isfile(_vpath(file)):
                return self._send_json({"ok": False, "error": "map not found in your current world"}, 404)
            display = re.sub(r"[\x00-\x1f\x7f]+", " ",
                             str(body.get("name") or "")).strip()
            if not display:
                return self._send_json({"ok": False, "error": "name the variant first"}, 400)
            if len(display) > _VARIANT_NAME_MAX:
                return self._send_json({"ok": False, "error": f"variant names run to {_VARIANT_NAME_MAX} characters"}, 400)
            slug = _variant_slug(display)
            if not slug:
                return self._send_json({"ok": False, "error": "that name has nothing usable in it — try letters or numbers"}, 400)
            if file == _current_map and _save_state.get("dirty"):
                return self._send_json({"ok": False, "dirty": True,
                                        "error": "save the map first — a variant snapshots the saved map"}, 409)
            srcs = _variant_snapshot_srcs(file)
            main_src = next((p for p, ext in srcs if ext == ""), None)
            if not main_src or not _variant_valid_map(main_src):
                return self._send_json({"ok": False, "error": "the saved map file is damaged — variant not saved"}, 400)
            vdir = _variant_dir(me)
            base = _variant_base(file)
            existing = _variant_files(vdir, base)
            if slug in existing:
                return self._send_json({"ok": False, "error": "a variant with that name already exists"}, 409)
            if len(existing) >= _VARIANT_MAX:
                return self._send_json({"ok": False, "error": f"this map already has {_VARIANT_MAX} variants — delete one first"}, 400)
            ok, err = _variant_write(vdir, base, slug, display, srcs)
            if not ok:
                return self._send_json({"ok": False, "error": err}, 500)
            _log_event(f"variant '{display}' saved for {file}")
            return self._send_json({"ok": True, "file": file, "name": display,
                                    "slug": slug})

        if path == "/api/variants/load":
            # v6.4.18 (#15): make a variant the map. The pre-load
            # arrangement is kept as an auto variant first, so loading
            # is always recoverable; unsaved paint is captured into
            # that snapshot via the autosave before anything replaces.
            me = self._session_user() if PUBLIC_MODE else None
            if PUBLIC_MODE and not me:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            if PUBLIC_MODE and _vault_id_for(me) == _COMMONS_VAULT:
                return self._send_json({"ok": False, "error": "variants load into your private world — switch worlds first"}, 400)
            file = _safe_name(body.get("file"))
            if not file or not file.endswith(".json") or _is_variant_file(file):
                return self._send_json({"ok": False, "error": "file required — pick a .json map"}, 400)
            slug = _variant_slug(str(body.get("name") or ""))
            if not slug:
                return self._send_json({"ok": False, "error": "variant not found"}, 404)
            vdir = _variant_dir(me)
            base = _variant_base(file)
            vpath = os.path.join(vdir, f"{base}.variant-{slug}.json")
            if not os.path.isfile(vpath):
                return self._send_json({"ok": False, "error": "variant not found"}, 404)
            if not _variant_valid_map(vpath) or not _variant_sidecars_parse(vdir, base, slug):
                return self._send_json({"ok": False, "error": "that variant file is damaged — your map is untouched"}, 400)
            force = body.get("force") is True
            if file == _current_map and _save_state.get("dirty"):
                if not force:
                    return self._send_json({"ok": False, "dirty": True,
                                            "error": "unsaved changes — loading keeps them in a snapshot, but say yes first"}, 409)
                if not _save_now():  # autosave captures the paint first
                    return self._send_json({"ok": False, "error": "couldn't snapshot unsaved work — load refused"}, 500)
            display = _variant_meta(vdir, base, slug)["name"]
            kept = None
            kept_slug = None
            if os.path.isfile(_vpath(file)):
                auto_display = f"before loading {display}"[:_VARIANT_NAME_MAX]
                auto_slug = _variant_slug(auto_display)
                existing = _variant_files(vdir, base)
                if len(existing) >= _VARIANT_MAX:
                    return self._send_json({"ok": False, "error": f"this map already has {_VARIANT_MAX} variants — delete one so the current arrangement can be kept"}, 400)
                # Unique slug per load: loading the same variant twice
                # must not overwrite the first recovery copy. The
                # display name numbers along so the list stays clear.
                n = 2
                base_slug = auto_slug
                while auto_slug in existing:
                    auto_slug = f"{base_slug}-{n}"
                    suffix = f" ({n})"
                    auto_display = (f"before loading {display}"
                                    [:_VARIANT_NAME_MAX - len(suffix)] + suffix)
                    n += 1
                ok, err = _variant_write(vdir, base, auto_slug, auto_display,
                                         _variant_snapshot_srcs(file))
                if not ok:
                    return self._send_json({"ok": False, "error": err}, 500)
                kept = auto_display
                kept_slug = auto_slug
            # Replace: stage every variant file, then rename over the
            # map; sidecars the variant lacks are removed so no stale
            # arrangement leaks in; the stale autosave goes too (it
            # would otherwise outrank the loaded variant).
            stem = f"{base}.variant-{slug}"
            staged = []
            try:
                todo = [(vpath, "")]
                for ext in _SIDECAR_SUFFIXES:
                    sp = os.path.join(vdir, stem + ext)
                    if os.path.isfile(sp):
                        todo.append((sp, ext))
                for sp, ext in todo:
                    tmp = _vpath(base + ext + ".vtmp")
                    shutil.copy2(sp, tmp)
                    staged.append((tmp, _vpath(base + (ext or ".json"))))
                for tmp, dst in staged:
                    os.replace(tmp, dst)
                have = {ext for _sp, ext in todo}
                for ext in _SIDECAR_SUFFIXES:
                    if ext not in have and os.path.isfile(_vpath(base + ext)):
                        os.remove(_vpath(base + ext))
                auto_base = _variant_base(_autosave_name(file))
                for ext in ("",) + _SIDECAR_SUFFIXES:
                    ap = _vpath(auto_base + (ext or ".json"))
                    if os.path.isfile(ap):
                        os.remove(ap)
            except OSError as e:
                for tmp, _dst in staged:
                    try:
                        os.remove(tmp)
                    except OSError:
                        pass
                return self._send_json({"ok": False, "error": f"couldn't load the variant: {e}"}, 500)
            ok, meta = _switch_map(file, _vpath(file), force=True)
            if not ok:
                # Put the kept arrangement back and reload it — the
                # player keeps a working map either way.
                if kept and kept_slug:
                    try:
                        for ext in (".json",) + _SIDECAR_SUFFIXES:
                            tp = _vpath(base + ext)
                            if os.path.isfile(tp):
                                os.remove(tp)
                        for ext in (".json",) + _SIDECAR_SUFFIXES:
                            sp = os.path.join(vdir, f"{base}.variant-{kept_slug}{ext}")
                            if os.path.isfile(sp):
                                shutil.copy2(sp, _vpath(base + ext))
                    except OSError:
                        pass
                    _switch_map(file, _vpath(file), force=True)
                return self._send_json({"ok": False, "error": "that variant couldn't load — your map is untouched"}, 500)
            _log_event(f"variant '{display}' loaded into {file}")
            return self._send_json({"ok": True, "file": file, "name": display,
                                    "kept": kept, "width": world.width,
                                    "height": world.height,
                                    "kind": _map_kind(file)})

        if path == "/api/variants/delete":
            # v6.4.18 (#15): trash-style, like map delete — recoverable.
            me = self._session_user() if PUBLIC_MODE else None
            if PUBLIC_MODE and not me:
                return self._send_json({"ok": False, "error": "login required"}, 401)
            file = _safe_name(body.get("file"))
            if not file or not file.endswith(".json") or _is_variant_file(file):
                return self._send_json({"ok": False, "error": "file required — pick a .json map"}, 400)
            slug = _variant_slug(str(body.get("name") or ""))
            vdir = _variant_dir(me)
            base = _variant_base(file)
            if not slug or slug not in _variant_files(vdir, base):
                return self._send_json({"ok": False, "error": "variant not found"}, 404)
            os.makedirs(_trash_dir(), exist_ok=True)
            moved = 0
            stem = f"{base}.variant-{slug}"
            for ext in (".json",) + _SIDECAR_SUFFIXES:
                p = os.path.join(vdir, stem + ext)
                if not os.path.isfile(p):
                    continue
                dest = os.path.join(_trash_dir(), stem + ext)
                n = 1
                while os.path.exists(dest):
                    dest = os.path.join(_trash_dir(), f"{stem}.{n}{ext}")
                    n += 1
                os.rename(p, dest)
                moved += 1
            _log_event(f"variant trashed for {file} ({slug})")
            return self._send_json({"ok": moved > 0})

        if path == "/api/slots/save":
            # v5.6: snapshot a play session — hero pos, traits, world
            try:
                slot = int(body.get("slot"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "slot int required"}, 400)
            label = str(body.get("label") or f"Slot {slot}")[:40]
            snap = {"slot": slot, "label": label,
                    "saved_at": time.strftime("%Y-%m-%d %H:%M"),
                    "hero": [play["tx"], play["ty"]] if play["active"]
                            else list(_find_spawn()),
                    "traits": [row[:] for row in traits_grid],
                    "world": copy.deepcopy(world_profile)}
            slots = [s for s in _load_slots()
                     if s.get("slot") != slot] + [snap]
            ok = _save_slots(slots)
            if ok:
                _log_event(f"slot {slot} saved ({label})")
            return self._send_json({"ok": ok})

        if path == "/api/slots/load":
            # v5.6: restore a play session — traits + world now, hero at next Play
            try:
                slot = int(body.get("slot"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False, "error": "slot int required"}, 400)
            snap = next((s for s in _load_slots() if s.get("slot") == slot), None)
            if not snap:
                return self._send_json({"ok": False, "error": "slot empty"}, 404)
            try:
                rows = snap["traits"]
                assert isinstance(rows, list) and len(rows) == world.height
                traits_grid = [list(r[:world.width]) for r in rows]
                wblk = snap.get("world") or {}
                if isinstance(wblk.get("meters"), dict):
                    for k in world_profile["meters"]:
                        if isinstance(wblk["meters"].get(k), bool):
                            world_profile["meters"][k] = wblk["meters"][k]
                if wblk.get("weather") in WEATHERS:
                    world_profile["weather"] = wblk["weather"]
                hx, hy = snap.get("hero") or [None, None]
                hero_override = [hx, hy] if isinstance(hx, int) and isinstance(hy, int) else None
            except (AssertionError, TypeError, KeyError):
                return self._send_json({"ok": False, "error": "slot corrupt"}, 400)
            _save_traits(_current_map)
            _save_rules(_current_map)
            _log_event(f"slot {slot} loaded ({snap.get('label', '')})")
            return self._send_json({"ok": True})

        if path == "/api/play/start":
            sx, sy = _find_spawn()
            if hero_override:  # v5.6: a loaded save slot picks the hero's start
                hx, hy = hero_override
                if isinstance(hx, int) and isinstance(hy, int) and _walkable(hx, hy):
                    sx, sy = hx, hy
                hero_override = None
            play["active"] = True
            play["tx"], play["ty"] = sx, sy
            _warp_guard = None  # v5.29: a fresh run has no pending landing
            _reset_rule_session()  # v3.9: fresh keys, messages, win/lose
                                   # v4.0: fresh meters + inventory
            active = next((m for m in _missions if m.get("active")), None)
            if active:  # v5.12: Melody's mission run starts here
                _mission_start_run(active)
            else:
                mission_run = None
            _log_event("play started")
            return self._send_json({"ok": True, "x": sx, "y": sy,
                                    "nature": _nature_state(),
                                    "mission": _mission_run_text()})

        if path == "/api/play/melody_spot":
            # v5.50: where Melody stands in the dungeon — nearest walkable
            # tile to the given cell. Read-only: never touches run state.
            x, y = body.get("x"), body.get("y")
            spot = _near_walkable(x, y) if isinstance(x, int) and isinstance(y, int) else None
            if spot and body.get("water") and isinstance(x, int) and isinstance(y, int):
                spot = _near_water(x, y)
            return self._send_json({"ok": True, "spot": spot})

        if path == "/api/play/shrines":
            return self._send_json({"ok": True, **_shrine_plan()})

        if path == "/api/play/teleport":
            # §13.1: only onto a shrine's clearing; the client flies there.
            if not play["active"]:
                return self._send_json({"ok": False, "error": "play mode not active"}, 400)
            sid = body.get("id")
            s = next((s for s in _shrine_plan()["shrines"] if s["id"] == sid), None)
            if not s:
                return self._send_json({"ok": False, "error": "unknown shrine"}, 400)
            play["tx"], play["ty"] = s["x"], s["y"]
            return self._send_json({"ok": True, "x": s["x"], "y": s["y"]})

        if path == "/api/play/unstuck":
            # "I'm stuck" rescue (Ball Room playtest feedback, 2026-10-22):
            # deep water blocks every legal move until SWIM_UNLOCKED, so a
            # hero dropped there (portal, pocket spawn, a map painted under
            # him) is hard-stuck. Same authority as /api/play/teleport: the
            # server picks the landing — nearest _safe_at tile — and the
            # client only moves the hero sprite to the answer.
            if not play["active"]:
                return self._send_json({"ok": False, "error": "play mode not active"}, 400)
            spot = _near_safe(play["tx"], play["ty"])
            if not spot:
                return self._send_json({"ok": False, "error": "no safe ground on this map"}, 400)
            play["tx"], play["ty"] = spot
            _log_event(f"unstuck rescue to {spot[0]},{spot[1]}")
            return self._send_json({"ok": True, "x": spot[0], "y": spot[1]})

        if path == "/api/play/move":
            if not play["active"]:
                return self._send_json({"ok": False, "error": "play mode not active"}, 400)
            x, y = body.get("x"), body.get("y")
            if not isinstance(x, int) or not isinstance(y, int):
                return self._send_json({"ok": False, "error": "x/y ints required"}, 400)
            cells, swim, deep = _find_path(play["tx"], play["ty"], x, y,
                                           ghost=rules["ghost"])
            # v3.9: walk the path step by step on the server — game rules fire
            # in order, and a win/lose ends the walk where it happens.
            events = []
            kept = 0
            for i, (cx, cy) in enumerate(cells):
                ev = _check_rules(cx, cy)
                ev += _apply_nature(cx, cy)  # v4.0: the world's nature
                ev += _check_mission(cx, cy)  # v5.12: Melody's objectives
                ev += _check_items(cx, cy)  # v5.13: pick up gear
                ev += _check_npcs(cx, cy)  # v5.13: say hi
                events.append(ev)
                kept = i + 1
                if _rule_over:
                    break
                if mission_run and (mission_run["won"] or  # v5.12: a win or
                                    mission_run["failed"]):  # fail ends walk
                    break
            cells = cells[:kept]
            if cells:
                play["tx"], play["ty"] = cells[-1]
            # v5.29: stepping onto a portal cell warps to its pocket map.
            # v5.42: via helper — a broken link comes back as a toast notice.
            warp, notice = _portal_warp_check()
            # v6.5: proactive growth, same as the single step — a tap-to-walk
            # that ends near an unlinked east/south edge grows the world
            # before the hero's next move. Never after a portal warp.
            grew = None
            if warp is None and cells and _growable():
                # v6.5: a linked edge crosses — it never grows.
                if (play["tx"] >= world.width - 1 - GROW_TRIGGER_TILES
                        and not (_neighbors or {}).get("E")):
                    grew = _grow_map("E")
                elif (play["ty"] >= world.height - 1 - GROW_TRIGGER_TILES
                        and not (_neighbors or {}).get("S")):
                    grew = _grow_map("S")
            return self._send_json({"ok": True, "path": [list(c) for c in cells],
                                    "swim": swim[:kept], "deep": deep[:kept],
                                    "events": events, "nature": _nature_state(),
                                    "x": play["tx"], "y": play["ty"],
                                    "warp": warp, "notice": notice,
                                    "grew": grew})

        if path == "/api/play/step":
            # v3.7: single-step hero movement for the D-pad / controller.
            # {dx, dy} must be one of the 4 cardinal directions.
            if not play["active"]:
                return self._send_json({"ok": False, "error": "play mode not active"}, 400)
            dx, dy = body.get("dx"), body.get("dy")
            if (dx, dy) not in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                return self._send_json({"ok": False, "error": "dx/dy must be cardinal"}, 400)
            nx, ny = play["tx"] + dx, play["ty"] + dy
            in_bounds = 0 <= nx < world.width and 0 <= ny < world.height
            can = in_bounds and (rules["ghost"] or _walkable(nx, ny))
            # v5.42: walking off a linked edge crosses into the neighbor
            # map — the hero arrives on the opposite edge at the same
            # along-edge position. A broken link toasts instead of moving.
            edge_warp, notice, grew = None, None, None
            if not in_bounds:
                edge = ("W" if nx < 0 else "E" if nx >= world.width
                        else "N" if ny < 0 else "S")
                ok, payload = _edge_cross(edge, play["tx"], play["ty"])
                if ok:
                    edge_warp = payload
                    nx, ny = payload["x"], payload["y"]
                    can = True
                elif payload and payload.get("error"):
                    notice = payload["error"]
                elif edge in ("E", "S") and _growable():
                    # v6.5: no neighbor link — the world grows under the
                    # hero's feet instead of blocking the step.
                    grew = _grow_map(edge)
                    if grew:
                        in_bounds = (0 <= nx < world.width
                                     and 0 <= ny < world.height)
                        can = in_bounds and (rules["ghost"]
                                             or _walkable(nx, ny))
                    elif (edge == "E" and world.width >= GROW_MAX) or \
                            (edge == "S" and world.height >= GROW_MAX):
                        notice = ("the world ends here — it has grown "
                                  "as far as it can")
            if can:
                play["tx"], play["ty"] = nx, ny
            # v3.9: game rules fire when the hero actually arrives
            events = _check_rules(play["tx"], play["ty"]) if can else []
            warp = None  # v5.29
            if can and edge_warp is None:
                events += _apply_nature(play["tx"], play["ty"])  # v4.0
                events += _check_mission(play["tx"], play["ty"])  # v5.12
                events += _check_items(play["tx"], play["ty"])  # v5.13
                events += _check_npcs(play["tx"], play["ty"])  # v5.13
                # v5.29: stepping onto a portal cell warps to its pocket map
                # v5.42: via helper — a broken link comes back as a notice.
                warp, pnotice = _portal_warp_check()
                if pnotice:
                    notice = pnotice
                # v6.5: proactive growth — near an unlinked east/south edge,
                # grow before the hero hits the wall (Godot's trigger), so
                # the new ground is already there to walk onto. Never after
                # a portal warp (the hero is on another map by then).
                if warp is None and grew is None and _growable():
                    # v6.5: a linked edge crosses — it never grows. (The
                    # step-off backstop already tries the link first; the
                    # proactive trigger needs the same guard.)
                    if (play["tx"] >= world.width - 1 - GROW_TRIGGER_TILES
                            and not (_neighbors or {}).get("E")):
                        grew = _grow_map("E")
                    elif (play["ty"] >= world.height - 1 - GROW_TRIGGER_TILES
                            and not (_neighbors or {}).get("S")):
                        grew = _grow_map("S")
            return self._send_json({"ok": True, "x": play["tx"], "y": play["ty"],
                                    "swim": _swim_at(play["tx"], play["ty"]),
                                    "deep": _deep_at(play["tx"], play["ty"]),
                                    "events": events, "nature": _nature_state(),
                                    "blocked": not can, "warp": warp,
                                    "edge_warp": edge_warp,
                                    "grew": grew,
                                    "notice": notice})

        if path == "/api/rules":
            # v3.7: per-build game rules. POST sets any of walk_ms
            # (90/140/220), swim_mult (2/3/4), ghost, touch.
            new_vals = {}
            wms = body.get("walk_ms")
            if wms in (90, 140, 220):
                new_vals["walk_ms"] = wms
            sm = body.get("swim_mult")
            if sm in (2, 3, 4):
                new_vals["swim_mult"] = sm
            for k in ("ghost", "touch"):
                if isinstance(body.get(k), bool):
                    new_vals[k] = body[k]
            hts = body.get("hero_tiles", "unset")  # v5.29: the hero list
            if isinstance(hts, list):
                new_vals["hero_tiles"] = _valid_hero_list(hts)
            ht = body.get("hero_tile", "unset")   # v4.8: legacy single-hero pick
            if ht is None or (isinstance(ht, int) and ht in assets.tiles):
                new_vals["hero_tiles"] = [] if ht is None else [ht]
            # v5.0: no-op changes don't take up an undo step
            new_vals = {k: v for k, v in new_vals.items() if rules.get(k) != v}
            if new_vals:
                def _do():
                    rules.update(new_vals)
                    _save_rules(_current_map)
                    _mark_dirty()  # autosave persists the sidecar
                _undoable("rules", _do, grids=False)  # v5.0; v5.42.1: metadata-only
                return self._send_json({"ok": True, "rules": rules})
            return self._send_json({"ok": True, "rules": rules, "noop": True})

        if path == "/api/game-rules":
            # v3.9: the build's game rules — goals, hazards, keys & doors,
            # messages. {action: "add", rule: {...}} or {action: "delete", id}.
            action = body.get("action")
            if action == "add":
                r = _valid_game_rule(body.get("rule"))
                if r is None:
                    return self._send_json({"ok": False,
                                            "error": "that rule doesn't make sense"}, 400)
                r["id"] = _game_seq["next"]
                def _do():
                    _game_seq["next"] += 1
                    game_rules.append(r)
                    _save_rules(_current_map)
                    _mark_dirty()
                _undoable("add game rule", _do, grids=False)  # v5.0; v5.42.1: metadata-only
                return self._send_json({"ok": True, "rule": r,
                                        "rules": game_rules})
            if action == "delete":
                try:
                    rid = int(body.get("id"))
                except (TypeError, ValueError):
                    return self._send_json({"ok": False, "error": "bad id"}, 400)
                if not any(r["id"] == rid for r in game_rules):
                    return self._send_json({"ok": False, "error": "not found"}, 404)
                def _do():
                    game_rules[:] = [r for r in game_rules if r["id"] != rid]
                    _save_rules(_current_map)
                    _mark_dirty()
                _undoable("delete game rule", _do, grids=False)  # v5.0; v5.42.1: metadata-only
                return self._send_json({"ok": True, "rules": game_rules})
            return self._send_json({"ok": False, "error": "action?"}, 400)

        if path == "/api/traits":
            # v4.0: stamp a nature trait on one tile — {x, y, trait}
            # (trait id, or null to clear). Stamping saves the sidecar.
            if play["active"]:
                return self._send_json({"ok": False,
                                        "error": "leave play mode first"}, 400)
            x, y, t = body.get("x"), body.get("y"), body.get("trait")
            if not isinstance(x, int) or not isinstance(y, int):
                return self._send_json({"ok": False,
                                        "error": "x/y ints required"}, 400)
            if not (0 <= x < world.width and 0 <= y < world.height):
                return self._send_json({"ok": False, "error": "off the map"}, 400)
            if t is not None and t not in TRAITS:
                return self._send_json({"ok": False, "error": "unknown trait"}, 400)
            if traits_grid[y][x] == t:
                return self._send_json({"ok": True, "noop": True})
            def _do():
                traits_grid[y][x] = t
                _save_traits(_current_map)
                _mark_dirty()
            _undoable("stamp trait", _do)  # v5.0
            return self._send_json({"ok": True})

        if path == "/api/object-name":
            # v5.1: name THAT placed instance — {x, y, name}
            # (empty/missing name clears it). Renaming the tile in the
            # palette still renames the definition for everywhere.
            if play["active"]:
                return self._send_json({"ok": False,
                                        "error": "leave play mode first"}, 400)
            try:
                x, y = int(body.get("x")), int(body.get("y"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x/y ints required"}, 400)
            if not (0 <= x < world.width and 0 <= y < world.height):
                return self._send_json({"ok": False, "error": "off the map"}, 400)
            if world.object_layer[y][x] is None:
                return self._send_json({"ok": False,
                                        "error": "nobody there to name"}, 400)
            name = body.get("name")
            name = str(name).strip()[:40] if name is not None else ""
            key = _name_key(x, y)
            if object_names.get(key, "") == name:
                return self._send_json({"ok": True, "noop": True})
            def _do():
                if name:
                    object_names[key] = name
                else:
                    object_names.pop(key, None)
                _save_names(_current_map)
                _mark_dirty()
            _undoable("name " + (name or "unnamed"), _do, grids=False)  # v5.42.1: metadata-only
            return self._send_json({"ok": True, "name": name or None})

        if path == "/api/object-attrs":
            # v5.29: merge-patch per-instance attributes on one placed
            # object — {x, y, attrs: {size?, hero?, flavor?, interactive?,
            # role?, traits?}}. Unknown keys are dropped, values validated;
            # the cell is REPLACED (never mutated) so undo snapshots stay
            # exact. v5.35: Phase 2 — traits carry the per-instance overrides.
            if play["active"]:
                return self._send_json({"ok": False,
                                        "error": "leave play mode first"}, 400)
            try:
                x, y = int(body.get("x")), int(body.get("y"))
            except (TypeError, ValueError):
                return self._send_json({"ok": False,
                                        "error": "x/y ints required"}, 400)
            if not (0 <= x < world.width and 0 <= y < world.height):
                return self._send_json({"ok": False,
                                        "error": "off the map"}, 400)
            cell = world.object_layer[y][x]
            tid = core.obj_tid(cell)
            if tid is None:
                return self._send_json({"ok": False,
                                        "error": "nothing there to change"}, 400)
            attrs = body.get("attrs")
            if not isinstance(attrs, dict) or not attrs:
                return self._send_json({"ok": False,
                                        "error": "attrs dict required"}, 400)
            merged = core.obj_attrs(cell)
            merged.update({k: v for k, v in attrs.items()
                           if k in core.OBJ_DEFAULTS})
            new_cell = core.make_obj_cell(tid, merged)
            if new_cell == cell:
                return self._send_json({"ok": True, "noop": True,
                                        "obj": {"tid": tid, **merged}})
            def _do():
                world.object_layer[y][x] = new_cell
                _mark_dirty()
            _undoable("object attrs", _do)
            return self._send_json({"ok": True,
                                    "obj": {"tid": tid,
                                            **core.obj_attrs(new_cell)}})

        if path == "/api/world":
            # v4.0: this build's world profile — which meters exist.
            # POST {meters: {health: bool, warmth: bool, belly: bool}}.
            # v4.1: also {weather: "clear"|"rain"|"fog"|"snow"|"storm"}.
            changed = False
            m = body.get("meters", {})
            new_meters = {}
            for k in DEFAULT_WORLD["meters"]:
                if isinstance(m.get(k), bool):
                    new_meters[k] = m[k]
                    changed = True
            new_weather = None
            if isinstance(body.get("weather"), str) \
                    and body["weather"] in WEATHERS:
                new_weather = body["weather"]
                changed = True
            if changed:
                def _do():
                    for k, v in new_meters.items():
                        world_profile["meters"][k] = v
                    if new_weather is not None:
                        world_profile["weather"] = new_weather
                    _save_rules(_current_map)
                    _mark_dirty()
                _undoable("world profile", _do, grids=False)  # v5.0; v5.42.1: metadata-only
            return self._send_json({"ok": True, "world": world_profile})

        if path == "/api/play/tick":
            # v4.0: ambient nature — the client pings this every couple of
            # seconds in play mode so cold bites even standing still.
            if not play["active"]:
                return self._send_json({"ok": False,
                                        "error": "play mode not active"}, 400)
            events = _apply_nature(play["tx"], play["ty"])
            events += _check_mission(play["tx"], play["ty"])  # v5.12: the
            # clock runs even standing still — survive/timed keep counting
            return self._send_json({"ok": True, "events": events,
                                    "nature": _nature_state(),
                                    "over": bool(_rule_over)})

        if path == "/api/play/fire":
            # v4.0: spend 2 gathered wood to build a fire — the 8 tiles
            # around the hero turn hot for the rest of the run.
            if not play["active"]:
                return self._send_json({"ok": False,
                                        "error": "play mode not active"}, 400)
            if _inv["wood"] < 2:
                return self._send_json({"ok": False, "error":
                                        "need 2 wood — walk over some 🪵 first"},
                                       400)
            _inv["wood"] -= 2
            hx, hy = play["tx"], play["ty"]
            lit = 0
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    if dx == 0 and dy == 0:
                        continue
                    x, y = hx + dx, hy + dy
                    if 0 <= x < world.width and 0 <= y < world.height \
                            and traits_grid[y][x] is None:
                        _nature_mods.append((x, y, None, "fire"))  # v4.1
                        traits_grid[y][x] = "hot"
                        lit += 1
            return self._send_json({"ok": True, "lit": lit,
                                    "events": [{"t": "toast",
                                                "text": "Fire built — stay warm."}],
                                    "nature": _nature_state()})

        if path == "/api/play/stop":
            play["active"] = False
            _reset_rule_session()  # v3.9: put picked-up keys / opened doors back
            _log_event("play stopped")  # v5.6
            return self._send_json({"ok": True})

        if path == "/api/jslog":
            # remote JS debugging: page posts its errors here, we print them
            # to the terminal next to everything else. Never fails the page.
            try:
                msg = str(body.get("msg", "?"))[:300]
                src = str(body.get("src", ""))[:120]
                line = body.get("line", "?")
                print(f"[js] {msg} @ {src}:{line}")
                # v6.4.11 telemetry: also append to a local Harley log so
                # errors survive the terminal scroll and can be pushed to
                # GitHub Issues later. Never fails the page.
                try:
                    import json as _json, hashlib as _hashlib, os as _os
                    from datetime import datetime as _dt
                    _sid_user = self._session_user()
                    _rec = {"ts": _dt.utcnow().isoformat() + "Z",
                            "version": APP_VERSION,
                            "msg": msg, "src": src, "line": line,
                            "col": body.get("col", 0),
                            "stack": str(body.get("stack", ""))[:500],
                            "player": str(body.get("player", ""))[:64],
                            "world": str(body.get("world", ""))[:64],
                            "player_id": _sid_user or "local",
                            "player_id_source": "session" if _sid_user else "local"}
                    _sig = (str(msg) + "|" + str(src) + "|" + str(line)).encode("utf-8", "ignore")
                    _rec["signature"] = _hashlib.sha256(_sig).hexdigest()[:12]
                    _os.makedirs("logs", exist_ok=True)
                    with open("logs/client-errors.jsonl", "a", encoding="utf-8") as _f:
                        _f.write(_json.dumps(_rec, ensure_ascii=False) + "\n")
                except Exception:
                    pass
            except Exception:
                pass
            return self._send_json({"ok": True})

        if path == "/api/restore":
            # v5.16: roll a map or sidecar back to its .backup snapshot.
            name = _safe_name(body.get("file"))
            if not name:
                return self._send_json({"ok": False,
                                        "error": "file required"}, 400)
            ok, msg = _restore_backup(name)
            return self._send_json({"ok": ok,
                                    "error": None if ok else msg,
                                    "message": msg if ok else None})
        if path == "/api/bundle/import":
            # v5.16: install a shared .crumbs.zip under a fresh name.
            dz = str(body.get("zip", ""))
            if "," in dz:
                dz = dz.split(",", 1)[1]
            try:
                raw = base64.b64decode(dz, validate=True)
            except Exception:
                return self._send_json({"ok": False,
                                        "error": "zip data unreadable"}, 400)
            ok, payload = _import_bundle(raw, body.get("name"))
            if not ok:
                return self._send_json({"ok": False, "error": payload}, 400)
            return self._send_json({"ok": True, **payload})
        if path == "/api/shutdown":
            # v1.8: stop the server from the page. Answer first, then shut
            # down from another thread (shutdown() can't run inside the
            # handler thread). Saves dirty work, hands the prompt back.
            def _stop():
                time.sleep(0.3)  # let the "ok" reach the page first
                if _save_state["dirty"]:
                    _save_now()
                print("\n[hud] stopped from the page — prompt is yours again")
                srv.shutdown()
            threading.Thread(target=_stop, daemon=True).start()
            return self._send_json({"ok": True})
        if path == "/api/restart":
            # v5.19: restart the server from the page. Same safe path as
            # shutdown (answer first, save dirty work), then re-exec the
            # process in place — the page polls /api/status and reloads
            # when the new process is up.
            # v5.22.9: hosted mode — require the write key, so a stranger
            # with the URL can't bounce Lloyd's server (the page sends it
            # automatically via X-Crumbs-Key).
            # v5.24: returns the old instance id so the page can wait for a
            # genuinely NEW server instead of accepting any 200 as "back".
            if PUBLIC_MODE and not self._write_key_ok():
                return self._send_json({"ok": False, "error": "restart needs the write key"}, 403)
            _schedule_self_restart("manual restart from the page")
            return self._send_json({"ok": True, "restarting": True,
                                    "old_instance": INSTANCE_ID,
                                    "expect_version": APP_VERSION})

        return self._send_json({"ok": False, "error": "not found"}, 404)


def _lan_ip():
    # v1.9: the phone's Wi-Fi address, so a friend can open the page.
    # Opens a UDP socket without sending anything — just asks the OS
    # which interface would carry the traffic.
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return None


def _probe_running_hud():
    """v5.22.5: best-effort — is our own HUD already answering on PORT?
    Returns a short description, or '' when nothing HUD-like answers.
    Purely local probes; never touches GitHub."""
    try:
        import urllib.request
        with urllib.request.urlopen(f"http://{HOST}:{PORT}/",
                                    timeout=2) as r:
            body = r.read(65536).decode("utf-8", "replace")
        if "<title>Crumbs World" not in body:
            return "something else (not the HUD)"
        return "the Crumbs HUD"
    except Exception:
        return ""


if __name__ == "__main__":
    args = sys.argv[1:]
    trust = _upgrade_trust_state()
    if trust["status"] != "ok":
        print(f"[hud] upgrade trust check failed: {trust['message']}")
        print(f"  running: v{trust['running']} | disk: v{trust['disk']}")
        print("  Refusing to start a stale or mismatched build.")
        raise SystemExit(2)
    _recover_startup()
    _install_lifecycle_markers()  # Phase 3B: AFTER startup read the old evidence
    public = "--public" in args or "--funnel" in args
    funnel_only = "--funnel" in args
    FUNNEL_MODE = funnel_only
    if "--public" in args and funnel_only:
        raise SystemExit("Use either --public (all interfaces) or --funnel (loopback only), not both.")
    share_key = (os.environ.get("CRUMBS_SHARE_KEY") or "").strip()
    for a in args:
        if a.startswith("--share-key="):
            share_key = a.split("=", 1)[1].strip()
    if public and not share_key:
        share_key = secrets.token_urlsafe(12)
    PUBLIC_MODE = public
    PUBLIC_WRITE_KEY = share_key if public else ""
    # v5.27: public mode boots the account system first — owner account,
    # first-run migration of existing user data into the owner's vault.
    # Local mode skips this entirely (single-user behavior unchanged).
    if public:
        _get_secret()  # persisted session secret, created once (0600)
        _ensure_owner()
    # Tailscale Funnel proxies to loopback. Keep Harley's authority off every
    # LAN interface while still using the authenticated public-mode account
    # system behind the Funnel.
    host = "0.0.0.0" if "--public" in args else HOST
    try:
        srv = ThreadingHTTPServer((host, PORT), Handler)
    except OSError as e:
        # v5.22.5: a second launch while the old server still holds the
        # port used to die with a raw traceback. Say what's actually up.
        if getattr(e, "errno", None) in (48, 98) or "already in use" in str(e).lower():
            already = _probe_running_hud()
            print("=" * 52)
            print("  That port is already serving — no need to start another one.")
            if already:
                print(f"  Already running there: {already}.")
                print(f"  Just reload this in the browser:  http://{HOST}:{PORT}")
            else:
                print("  Something is holding the port but isn't answering like the HUD.")
            print("  To run this new version instead: stop the old server")
            print("  (Ctrl-C in its a-Shell tab, or close that tab) and launch again here.")
            print("=" * 52)
            sys.exit(2)
        raise
    threading.Thread(target=_autosave_loop, daemon=True).start()
    print("=" * 52)
    print(f"  Crumbs HUD v{APP_VERSION} — Menu > Check for updates keeps it fresh")
    storage_warning = _persistence_warning()
    if storage_warning:
        print("  !! DATA PERSISTENCE WARNING: " + storage_warning)
    if public:
        ip = _lan_ip()
        print("  PUBLIC mode: authenticated accounts enabled; writes require the write key.")
        if funnel_only:
            print("  Funnel mode: listening on loopback only (127.0.0.1).")
        print(f"  Write key: {PUBLIC_WRITE_KEY}")
        if ip:
            print(f"  Friend opens:  http://{ip}:{PORT}")
            print(f"  Builder URL:   http://{ip}:{PORT}/?{WRITE_KEY_QUERY}={PUBLIC_WRITE_KEY}")
        else:
            print(f"  Friend opens:  http://<this-device's-WiFi-IP>:{PORT}")
            print(f"  Builder URL:   http://<this-device's-WiFi-IP>:{PORT}/?{WRITE_KEY_QUERY}={PUBLIC_WRITE_KEY}")
        print(f"  You open:      http://{HOST}:{PORT}/?{WRITE_KEY_QUERY}={PUBLIC_WRITE_KEY}")
    else:
        print(f"  Open this on the phone:  http://{HOST}:{PORT}")
        print("  Share on Wi-Fi with:  python3 crumbs_hud.py --public")
    print("  Autosave: every 30s to the open map's own autosave file when dirty")
    print("=" * 52)
    try:
        # v1.6: on a real computer this opens the page by itself.
        # On iPhone/a-Shell it quietly does nothing — open the URL by hand.
        import webbrowser
        open_url = f"http://{HOST}:{PORT}/?{WRITE_KEY_QUERY}={PUBLIC_WRITE_KEY}" if public else f"http://{HOST}:{PORT}"
        webbrowser.open(open_url)
    except Exception:
        pass
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        if _save_state["dirty"]:
            _save_now()
            print(f"\n[hud] saved {_autosave_name(_current_map)} on exit")
        print("[hud] stopped")
