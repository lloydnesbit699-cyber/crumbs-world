#===========================================================================================
# Crumbs Core — headless game-logic core extracted from Vaults World Editor v3.0
#===========================================================================================
# Phone-safe, GUI-free. stdlib only, except an OPTIONAL Pillow import:
#   - everything except ImageProcessor and image loading works with bare python3
#     (e.g. iSH). Pillow is bundled with a-Shell, so image features work there.
#   - if Pillow is missing, importing this module still works and ImageProcessor
#     methods raise a clear error instead of breaking.
# The original Tkinter editor (vaults_editor.py) is untouched; this file shares
# its data formats (sprite_library.json, vault_map.txt / CSV maps).
#===========================================================================================

import os
import json
import random
import math
import re
import shutil
from collections import deque

try:
    from PIL import Image, ImageOps, ImageDraw, ImageEnhance
    PIL_AVAILABLE = True
except ImportError:
    PIL_AVAILABLE = False
    Image = None
    ImageEnhance = None

__all__ = [
    "PIL_AVAILABLE",
    "SCRIPT_DIR", "ASSET_LIBRARY_PATH",
    "DEFAULT_TILE_SIZE", "DEFAULT_GRID_WIDTH", "DEFAULT_GRID_HEIGHT",
    "BIOMES",
    "ImageProcessor",
    "Command", "SetTileCommand", "MultiCommand", "MapSnapshotCommand",
    "HistoryManager",
    "NoiseGenerator",
    "AssetManager",
    "WorldMap",
    "Player",
]


# ==========================================
# CONFIGURATION
# ==========================================
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ASSET_LIBRARY_PATH = os.path.join(SCRIPT_DIR, "asset_library")
DEFAULT_TILE_SIZE = 64
DEFAULT_GRID_WIDTH = 40
DEFAULT_GRID_HEIGHT = 40


# ==========================================
# BIOME DATA
# ==========================================
BIOMES = {
    "grassland": {
        "name": "Grassland",
        "colors": {
            "deep_water": "#2a6b9e", "water": "#3d8bce", "sand": "#d2c290",
            "grass_dark": "#4a8c2e", "grass": "#5a9c33", "grass_light": "#6ab844",
            "dirt": "#7b5233", "stone": "#6a6a6a", "snow": "#f0f8ff",
            "hill": "#7a9c4a", "mountain": "#8a8a8a"
        },
        # v5.29: rugged shapes the elevation noise — 0 is table-flat, 1 is
        # jagged. Biomes influence height, not just tile type.
        "noise_settings": {"water_level": 0.35, "sand_level": 0.42, "grass_level": 0.65, "stone_level": 0.85,
                           "rugged": 0.45}
    },
    "desert": {
        "name": "Desert",
        "colors": {
            "deep_water": "#1a4d6b", "water": "#2d6b9e", "sand_dark": "#a0825a",
            "sand": "#c2b280", "sand_light": "#e6c88a", "rock": "#8b7355",
            "stone": "#6b5a4a", "cactus": "#2d5a2e",
            "hill": "#b89a6a", "mountain": "#7a6a5a"
        },
        "noise_settings": {"water_level": 0.25, "sand_level": 0.40, "grass_level": 0.70, "stone_level": 0.90,
                           "rugged": 0.35}
    },
    "arctic": {
        "name": "Arctic",
        "colors": {
            "deep_water": "#1a3d5b", "water": "#2d5b8e", "ice": "#a8d8ea",
            "snow_dark": "#e8f4f8", "snow": "#ffffff", "ice_rock": "#6b7c85",
            "stone": "#4a5a6a",
            "hill": "#c8e0ea", "mountain": "#7a8a94"
        },
        "noise_settings": {"water_level": 0.30, "sand_level": 0.45, "grass_level": 0.60, "stone_level": 0.80,
                           "rugged": 0.50}
    },
    "forest": {
        "name": "Forest",
        "colors": {
            "deep_water": "#0d3d5b", "water": "#1d5b7e", "mud": "#4a3728",
            "grass_dark": "#1d4a1a", "grass": "#2d5a1a", "grass_light": "#3d6a2a",
            "dirt": "#3d2818", "stone": "#2a2a2a",
            "hill": "#4a7a3a", "mountain": "#5a5a5a"
        },
        "noise_settings": {"water_level": 0.30, "sand_level": 0.40, "grass_level": 0.70, "stone_level": 0.88,
                           "rugged": 0.40}
    },
    "ocean": {
        "name": "Ocean",
        "colors": {
            "deep_ocean": "#0a1628", "ocean": "#1a3d5b", "water": "#2d6b9e",
            "shallow": "#4a90c2", "sand": "#f4d03f", "beach": "#e6c88a",
            "grass": "#3d8b3d", "stone": "#5a5a5a",
            "hill": "#4a8b4d", "mountain": "#6a6a6a"
        },
        "noise_settings": {"water_level": 0.50, "sand_level": 0.60, "grass_level": 0.75, "stone_level": 0.90,
                           "rugged": 0.15}
    },
    "dungeon": {
        "name": "Dungeon",
        "colors": {
            "floor": "#757575", "floor_dark": "#555555", "wall": "#9a9a9a",
            "wall_dark": "#6a6a6a", "door": "#8b5a2b", "chest": "#c9a227",
            "hill": "#8a8a8a", "mountain": "#5a5a5a"
        },
        "noise_settings": {"water_level": 0.0, "sand_level": 0.0, "grass_level": 0.0, "stone_level": 0.0,
                           "rugged": 0.0}
    }
}

# v5.16: deterministic generation presets — named recipes with a fixed biome
# plus noise overrides, so the same seed always rebuilds the same map with
# a distinct identity. {preset: {biome, noise overrides, label, blurb}}.
GENERATION_PRESETS = {
    "archipelago": {
        "label": "Archipelago", "biome": "ocean",
        "noise": {"water_level": 0.58, "sand_level": 0.66, "grass_level": 0.78},
        "blurb": "Scattered isles in open water — boats and bridges country.",
    },
    "highlands": {
        "label": "Highlands", "biome": "grassland",
        "noise": {"water_level": 0.30, "sand_level": 0.38, "grass_level": 0.58,
                  "stone_level": 0.78},
        "blurb": "Rolling ridges and rocky tors; cliffs everywhere.",
    },
    "dune-sea": {
        "label": "Dune Sea", "biome": "desert",
        "noise": {"water_level": 0.12, "sand_level": 0.45, "grass_level": 0.75,
                  "stone_level": 0.92},
        "blurb": "Endless sand with rare stone teeth. Bring water.",
    },
    "frostwild": {
        "label": "Frostwild", "biome": "arctic",
        "noise": {"water_level": 0.34, "sand_level": 0.48, "grass_level": 0.62,
                  "stone_level": 0.80},
        "blurb": "Frozen lakes, ice fields, and snow-drowned rock.",
    },
    "deepwood": {
        "label": "Deepwood", "biome": "forest",
        "noise": {"water_level": 0.32, "sand_level": 0.40, "grass_level": 0.68,
                  "stone_level": 0.86},
        "blurb": "Thick dark forest cut by muddy streams.",
    },
    "undercrypt": {
        "label": "Undercrypt", "biome": "dungeon",
        "noise": {},
        "blurb": "Classic dungeon floors, walls, and doors.",
    },
}


# ==========================================
# IMAGE PROCESSOR (requires Pillow)
# ==========================================
def _require_pil():
    if not PIL_AVAILABLE:
        raise RuntimeError(
            "ImageProcessor needs Pillow, which is not installed in this Python. "
            "On iSH: this Python can't do image work — use the map/text features only. "
            "On a-Shell: Pillow is bundled, so this should not happen. "
            "On a computer: pip install Pillow"
        )


class ImageProcessor:
    @staticmethod
    def crop(img, box):
        _require_pil()
        return img.crop((box[0], box[1], box[0]+box[2], box[1]+box[3]))

    @staticmethod
    def rotate(img, angle):
        _require_pil()
        return img.rotate(angle, expand=True, resample=Image.Resampling.NEAREST)

    @staticmethod
    def flip(img, horizontal=True, vertical=False):
        _require_pil()
        if horizontal and vertical:
            return img.transpose(Image.Transpose.ROTATE_180)
        elif horizontal:
            return img.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        elif vertical:
            return img.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
        return img

    @staticmethod
    def resize(img, width, height):
        _require_pil()
        return img.resize((width, height), Image.Resampling.NEAREST)

    @staticmethod
    def slice_sprite_sheet(img, rows, cols, tile_size=None):
        _require_pil()
        frames = []
        w, h = img.size
        tile_w = tile_size[0] if tile_size else w // cols
        tile_h = tile_size[1] if tile_size else h // rows
        for row in range(rows):
            for col in range(cols):
                x, y = col * tile_w, row * tile_h
                frames.append(img.crop((x, y, x + tile_w, y + tile_h)))
        return frames

    @staticmethod
    def auto_detect_grid(img, min_tile=16, max_tile=256):
        _require_pil()
        # prefer grids that divide the image evenly into square tiles of a
        # sensible size, instead of an error term that is always zero
        w, h = img.size
        best_fit = None
        best_score = float('inf')
        for cols in range(1, 17):
            if w % cols != 0:
                continue
            tw = w // cols
            for rows in range(1, 17):
                if h % rows != 0:
                    continue
                th = h // rows
                if not (min_tile <= tw <= max_tile and min_tile <= th <= max_tile):
                    continue
                # prefer square tiles, tile sizes near 64px, modest grid counts
                score = abs(tw - th) + abs(tw - 64) * 0.5 + (cols + rows) * 0.1
                if score < best_score:
                    best_score = score
                    best_fit = (rows, cols, (tw, th))
        return best_fit if best_fit else (1, 1, (w, h))


# ==========================================
# UNDO/REDO SYSTEM
# ==========================================
class Command:
    def execute(self): pass
    def undo(self): pass


class SetTileCommand(Command):
    def __init__(self, world, x, y, old_val, new_val, layer='tiles'):
        self.world = world
        self.x, self.y = x, y
        self.old_val, self.new_val = old_val, new_val
        self.layer = layer

    def _grid(self):
        # collision painting edits the collision layer
        if self.layer == 'objects':
            return self.world.object_layer
        if self.layer == 'collision':
            return self.world.collision_layer
        # v5.46: semantic painting's tag + hazard grids ride the same
        # command path — one stroke, one undo step, no special cases.
        if self.layer == 'semantic':
            return self.world.semantic_layer
        if self.layer == 'hazard':
            return self.world.hazard_layer
        return self.world.data

    def execute(self):
        self._grid()[self.y][self.x] = self.new_val

    def undo(self):
        self._grid()[self.y][self.x] = self.old_val


class MultiCommand(Command):
    """One undo step for a multi-cell brush stroke."""
    def __init__(self, commands):
        self.commands = commands

    def execute(self):
        for c in self.commands:
            c.execute()

    def undo(self):
        for c in reversed(self.commands):
            c.undo()


class MapSnapshotCommand(Command):
    """One undo step that restores whole map layers (used for generation)."""
    def __init__(self, world, old_layers, new_layers):
        self.world = world
        self.old_data, self.old_objects, self.old_collision = old_layers
        self.new_data, self.new_objects, self.new_collision = new_layers

    def _apply(self, data, objects, collision):
        self.world.data = [row[:] for row in data]
        self.world.object_layer = [row[:] for row in objects]
        self.world.collision_layer = [row[:] for row in collision]

    def execute(self):
        self._apply(self.new_data, self.new_objects, self.new_collision)

    def undo(self):
        self._apply(self.old_data, self.old_objects, self.old_collision)


class StateSnapshotCommand(Command):
    """v5.0: undo/redo for everything that isn't a map-layer paint —
    patrols, nature traits, rules, game rules, world profile, and the map
    itself. get_state/set_state are supplied by the host (crumbs_hud.py),
    which owns those stores; this command just carries before/after."""
    def __init__(self, get_state, set_state, label="edit"):
        self.get_state = get_state
        self.set_state = set_state
        self.before = get_state()
        self.after = None
        self.label = label

    def capture_after(self):
        self.after = self.get_state()

    def execute(self):
        self.set_state(self.after if self.after is not None else self.before)

    def undo(self):
        self.set_state(self.before)

    def redo(self):
        self.set_state(self.after)


class HistoryManager:
    def __init__(self, max_steps=50):
        self.undo_stack = deque(maxlen=max_steps)
        self.redo_stack = deque(maxlen=max_steps)

    def set_max_steps(self, n):
        """v5.42.1: shrink/grow both stacks, keeping the newest entries."""
        n = max(1, int(n))
        if self.undo_stack.maxlen != n:
            self.undo_stack = deque(self.undo_stack, maxlen=n)
            self.redo_stack = deque(self.redo_stack, maxlen=n)

    def push(self, command):
        self.undo_stack.append(command)
        self.redo_stack.clear()

    def undo(self):
        if self.undo_stack:
            cmd = self.undo_stack.pop()
            cmd.undo()
            self.redo_stack.append(cmd)
            return True
        return False

    def redo(self):
        if self.redo_stack:
            cmd = self.redo_stack.pop()
            cmd.execute()
            self.undo_stack.append(cmd)
            return True
        return False


# ==========================================
# NOISE GENERATOR
# ==========================================
class NoiseGenerator:
    def __init__(self, seed=None):
        self.seed = seed if seed is not None else random.randint(0, 10000)
        self.rng = random.Random(self.seed)  # private generator; never touches global random
        self.permutation = list(range(256)) * 2
        self.rng.shuffle(self.permutation)

    def fade(self, t):
        return t * t * t * (t * (t * 6 - 15) + 10)

    def lerp(self, t, a, b):
        return a + t * (b - a)

    def grad(self, hash, x, y):
        h = hash & 3
        return {0: x + y, 1: -x + y, 2: x - y, 3: -x - y}.get(h, x + y)

    def noise2d(self, x, y):
        X, Y = int(math.floor(x)) & 255, int(math.floor(y)) & 255
        x -= math.floor(x)
        y -= math.floor(y)
        u, v = self.fade(x), self.fade(y)
        A, B = self.permutation[X] + Y, self.permutation[X + 1] + Y
        return self.lerp(
            v,
            self.lerp(u, self.grad(self.permutation[A], x, y),
                         self.grad(self.permutation[B], x - 1, y)),
            self.lerp(u, self.grad(self.permutation[A + 1], x, y - 1),
                         self.grad(self.permutation[B + 1], x - 1, y - 1))
        )


# ==========================================
# SUBCATEGORY TAXONOMY (v5.25)
# Minecraft-style separation for the palette: tiles split into
# walls/floors/doors/roofs/materials/natural, objects into
# furniture/containers/props/lighting, and characters & creatures get
# their own group. Tiles carry a 'subcategory' field, guessed from the
# name when nothing explicit was assigned (this is the "automatic
# categorization" the asset docs called out as still needing work).
# (subcategory, [name-token keywords]); first match wins, so the
# specific comes before the general.
SUBCATEGORY_HINTS = [
    ("lighting",   ["torch", "lamp", "lantern", "candle", "brazier",
                    "chandelier", "glow"]),
    ("furniture",  ["chair", "table", "bed", "sofa", "stool", "desk",
                    "shelf", "throne", "bench", "cabinet", "dresser"]),
    ("containers", ["chest", "barrel", "crate", "box", "sack", "pot", "urn",
                    "coffer", "basket"]),
    # v5.35: Phase 2 — dedicated weapons category, seeded from the Gear
    # sheet's weapon-kind items and from name hints on import.
    ("weapons",    ["sword", "axe", "bow", "dagger", "spear", "blade",
                    "mace", "staff", "wand", "knife", "shield",
                    "crossbow", "sling", "hammer"]),
    ("walls",      ["wall"]),
    ("floors",     ["floor"]),
    ("doors",      ["door", "gate", "portal"]),
    ("roofs",      ["roof"]),
    ("materials",  ["brick", "stone", "wood", "plank", "metal", "marble"]),
    ("natural",    ["grass", "sand", "water", "dirt", "mud", "snow", "lava",
                    "swamp", "tree", "bush", "flower", "rock", "cactus",
                    "beach", "ocean", "ice"]),
    ("props",      ["statue", "pillar", "column", "rubble", "bones", "altar",
                    "fountain", "well", "sign", "banner", "rug", "carpet",
                    "stairs", "trap", "grid", "noise", "fade", "band",
                    "gradient"]),
]
# creature name-tokens — a character-preset tile matching one of these
# lands in "creatures", otherwise in "characters".
# v5.29: split into animals vs creatures — Lloyd's feedback item 4.
# ANIMAL_HINTS are real-world critters (usually passive); CREATURE_HINTS are
# fantasy/hostile monsters. Order matters: animals are checked first.
ANIMAL_HINTS = ["rat", "bat", "spider", "wolf", "snake", "hound",
                "scorpion", "serpent", "rabbit", "bunny", "deer", "horse",
                "cow", "pig", "sheep", "goat", "chicken", "bird", "crow",
                "owl", "frog", "toad", "fish", "shark", "crab", "turtle",
                "squirrel", "mouse", "fox", "bear", "lion", "tiger", "cat",
                "dog", "duck", "bee", "ant", "butterfly", "lizard", "penguin",
                "parrot", "hawk", "beast", "critter", "pet", "animal"]
CREATURE_HINTS = ["goblin", "orc", "imp", "skeleton", "zombie", "dragon",
                  "slime", "troll", "ghost", "demon", "wraith", "lich",
                  "golem", "mimic", "basilisk", "hydra", "kraken", "griffin",
                  "phoenix", "unicorn", "fairy", "pixie", "cyclops",
                  "minotaur", "ogre", "yeti", "mermaid", "monster"]
# palette display order per tab ("other" is appended only when non-empty —
# Law 11: no dead buttons, so empty groups never render a chip).
SUBCATEGORY_ORDER = {
    "tiles": ["walls", "floors", "doors", "roofs", "materials", "natural"],
    # v5.35: Phase 2 — dedicated weapons category, first in Objects.
    "objects": ["weapons", "furniture", "containers", "props", "lighting"],
    # v5.29: animals get their own chip — characters / animals / creatures
    # are distinct (Lloyd's feedback item 4).
    "characters": ["characters", "animals", "creatures"],
}
# v5.29: the preset is explicit data about what a tile IS, so when the name
# gives no hint it decides the home (hardens the starter pack — "Starter
# Teal tiles" is a floor even though its name says nothing the guesser
# knows). Name hints still win when they match.
PRESET_SUBCATEGORY = {
    "floor": "floors", "wall": "walls", "door": "doors",
    "water": "natural", "deepwater": "natural",
    "hill": "natural", "mountain": "natural",
}


def guess_subcategory(name, preset=None, category="tiles"):
    """v5.25: filename/name-hint auto-categorization. Returns a subcategory
    string; never raises, never returns empty.
    v5.29: animals split off from creatures (real-world critters vs fantasy
    monsters), and the preset decides the home when the name gives no hint."""
    try:
        tokens = set(re.split(r"[^a-z0-9]+", (name or "").lower()))
        tokens.discard("")
        # characters, animals & creatures are their own group — by preset, or
        # by the hero token for built-ins that predate presets (e.g. "Hood
        # Hero"). A hero is always a character, even a spider hero.
        if preset == "character" or "hero" in tokens:
            for kw in ANIMAL_HINTS:
                if kw in tokens and "hero" not in tokens:
                    return "animals"
            for kw in CREATURE_HINTS:
                if kw in tokens and "hero" not in tokens:
                    return "creatures"
            return "characters"
        for sub, kws in SUBCATEGORY_HINTS:
            for kw in kws:
                if kw in tokens:
                    return sub
        # v5.29: no name hint — the preset decides (never "other" for a
        # tile whose function is known).
        if preset in PRESET_SUBCATEGORY:
            return PRESET_SUBCATEGORY[preset]
    except Exception:
        pass
    return "other"


# v5.26: hardened taxonomy — every subcategory has exactly ONE home tab.
# A floor is a floor: it lives in Tiles under the Floors chip, even though
# it's a "made thing" like an object. Imports keep the subcategory guessed
# at import time, so the routing is stable and automatic.
SUBCATEGORY_TABS = {
    "walls": "tiles", "floors": "tiles", "doors": "tiles",
    "roofs": "tiles", "materials": "tiles", "natural": "tiles",
    "furniture": "objects", "containers": "objects", "props": "objects",
    "lighting": "objects", "other": "objects",
    "weapons": "objects",  # v5.35: Phase 2 — the weapons category
    # v5.29: animals share the characters tab (characters / animals /
    # creatures are chips, not tabs — Lloyd's feedback item 4).
    "characters": "characters", "animals": "characters",
    "creatures": "characters",
}
# v5.29: chip labels — part of the shared routing table, served at
# /api/taxonomy so the client never carries a stale copy of its own.
SUBCATEGORY_LABELS = {
    "walls": "Walls", "floors": "Floors", "doors": "Doors",
    "roofs": "Roofs", "materials": "Materials", "natural": "Natural",
    "furniture": "Furniture", "containers": "Containers", "props": "Props",
    "lighting": "Lighting", "characters": "Characters", "animals": "Animals",
    "creatures": "Creatures", "other": "Other",
    "weapons": "Weapons",  # v5.35: Phase 2
}
def tab_for_subcategory(sub):
    """v5.26: which palette tab a subcategory belongs to. Never raises,
    never returns empty — unknown subcategories are objects."""
    try:
        return SUBCATEGORY_TABS.get((sub or "other").lower(), "objects")
    except Exception:
        return "objects"


def taxonomy_table():
    """v5.29: THE single routing table, per Law 15 — the canonical
    subcategory->tab map, chip order, and labels. The server is the
    authority; the client fetches this at /api/taxonomy on boot and
    refreshes its local copy. Never raises."""
    try:
        return {"version": 1,
                "tabs": dict(SUBCATEGORY_TABS),
                "order": {k: list(v) for k, v in SUBCATEGORY_ORDER.items()},
                "labels": dict(SUBCATEGORY_LABELS)}
    except Exception:
        return {"version": 1, "tabs": {}, "order": {}, "labels": {}}


# v5.29: category guardrails — subcategory names the client is allowed to
# claim explicitly (anything else is auto-corrected, never kept).
CHARACTER_SUBS = ("characters", "animals", "creatures")
def validate_taxonomy(name, preset, subcategory):
    """v5.29: validate a tile's category — on import AND on explicit
    assignment. Returns (subcategory, corrected, note).

    The home is decided by what the tile IS (name + preset, per Law 15).
    A claimed subcategory that contradicts the data is AUTO-CORRECTED
    with a note — never silently kept, and never rejected: a reject would
    strand the tile with no home and force a re-import on the phone,
    while the server can always derive the right home. The caller toasts
    the note so the correction is explained, not hidden.

    Never raises, never returns empty."""
    try:
        claimed = (subcategory or "").strip().lower()
        fresh = guess_subcategory(name, preset)
        if not claimed or claimed not in SUBCATEGORY_TABS:
            # unknown or blank — file it somewhere sane.
            if claimed:
                return ("other", True,
                        "unknown category '%s' — filed under Other" % claimed)
            return (fresh, False, None)
        if preset == "character":
            # character-preset tiles can never live in Tiles/Objects —
            # a tree must not land in the tiles section, so a character
            # must not land outside the character group.
            if claimed not in CHARACTER_SUBS:
                label = SUBCATEGORY_LABELS.get(fresh, fresh)
                return (fresh, True,
                        "'%s' is a character — moved to %s" % (name, label))
            return (claimed, False, None)
        if claimed in CHARACTER_SUBS:
            # only character-preset tiles live under Characters — a chest
            # must not land in creatures.
            label = SUBCATEGORY_LABELS.get(fresh, fresh)
            return (fresh, True,
                    "'%s' isn't a character — moved to %s" % (name, label))
        return (claimed, False, None)
    except Exception:
        return ("other", False, None)
# ==========================================
# v5.29: object-instance attributes (entities workstream)
# ------------------------------------------
# An object-layer cell is None | int | dict. The int is the legacy form — a
# bare tile id with every default applied. The dict form carries per-instance
# attributes on top of the tile it was stamped from:
#   {tid, size?, hero?, flavor?, interactive?, role?}
# Only non-default keys are stored, so a fully-default instance saves as the
# bare int and old saves load unchanged. Never mutate a dict cell in place —
# the undo snapshots copy rows shallowly, so always REPLACE the cell.
OBJ_SIZE_MIN, OBJ_SIZE_MAX = 0.25, 3.0   # a mouse ~0.4, a person 1.0
OBJ_ROLES = ("none", "enemy", "mentor")   # "insert" roles: the defined,
                                          # non-hack way an object acts
OBJ_FLAVORS = ("world", "decor")          # world = natural, decor = made
OBJ_DEFAULTS = {"size": 1.0, "hero": False, "flavor": None,
                "interactive": True, "role": "none",
                # v5.35: Phase 2 — per-instance trait overrides
                # ({damage?, magic?, collision?, customRule?, ...}). Empty
                # means "no overrides"; sanitized by sanitize_traits().
                "traits": {}}


def obj_tid(cell):
    """Tile id of an object-layer cell, whatever its shape. Never raises."""
    try:
        if cell is None:
            return None
        if isinstance(cell, dict):
            tid = cell.get("tid")
            return tid if isinstance(tid, int) else None
        return cell if isinstance(cell, int) else None
    except Exception:
        return None


def obj_attrs(cell):
    """Effective per-instance attributes: defaults + whatever the cell
    carries. The legacy int form gets every default. Never raises."""
    a = dict(OBJ_DEFAULTS)
    try:
        if isinstance(cell, dict):
            for k in OBJ_DEFAULTS:
                if k in cell:
                    a[k] = cell[k]
    except Exception:
        pass
    return a


def obj_hero(cell):
    """True when this placed instance is flagged as a hero."""
    try:
        return bool(cell.get("hero")) if isinstance(cell, dict) else False
    except Exception:
        return False


def obj_interactive(cell):
    """False only when the builder explicitly toggled it off."""
    try:
        if isinstance(cell, dict) and "interactive" in cell:
            return bool(cell["interactive"])
    except Exception:
        pass
    return True


def obj_role(cell):
    """The insert role: 'none', 'enemy', or 'mentor'."""
    try:
        if isinstance(cell, dict) and cell.get("role") in OBJ_ROLES:
            return cell["role"]
    except Exception:
        pass
    return "none"


def obj_size(cell):
    """Render scale of this instance, clamped. 1.0 = one cell."""
    try:
        if isinstance(cell, dict) and isinstance(cell.get("size"), (int, float)):
            return max(OBJ_SIZE_MIN, min(OBJ_SIZE_MAX, float(cell["size"])))
    except Exception:
        pass
    return 1.0


# v5.35: Phase 2 — the morphing Tools panel's trait vocabulary. One shared
# list on both sides of the wire (the client mirrors these keys):
#   weapon:    damage, magic, magicCost, combos, attack, sneak
#   character: health, history, carry, inventory (+ name via /api/object-name)
#   terrain:   elevation
#   every kind: collision, environment, customRule
# Resolution order everywhere: per-instance override > per-tile-type trait >
# global default (the tile's own preset behavior).
TRAIT_TEXT_KEYS = ("magic", "magicCost", "combos", "attack", "sneak",
                   "history", "inventory", "environment", "customRule")
TRAIT_NUM_KEYS = ("damage", "health", "carry", "elevation")
TRAIT_COLLISION = ("default", "solid", "walkable", "ethereal")
# collision semantics: tile types honor solid/walkable (a hidden door is a
# wall typed walkable); walkers honor ethereal (a ghost passes through
# walls). "default" is never stored — it means "no override".
TRAIT_TEXT_MAX = 500


def sanitize_traits(raw):
    """Whitelist + validate a traits dict from the client. Unknown keys are
    dropped, texts are trimmed + capped, numbers are clamped, collision must
    be a known value ("default" counts as no override and isn't stored).
    Returns a clean dict, possibly empty. Never raises."""
    out = {}
    try:
        if not isinstance(raw, dict):
            return out
        for k in TRAIT_TEXT_KEYS:
            v = raw.get(k)
            if isinstance(v, str):
                v = v.strip()
                if v:
                    out[k] = v[:TRAIT_TEXT_MAX]
        for k in TRAIT_NUM_KEYS:
            v = raw.get(k)
            if isinstance(v, bool):
                continue
            try:
                f = float(v)
            except (TypeError, ValueError):
                continue
            if k == "elevation":
                f = max(-9, min(9, round(f)))
            else:
                f = max(0, min(9999, round(f)))
            # whole numbers stay ints — cleaner in saves and on the wire
            out[k] = int(f) if float(f).is_integer() else f
        c = raw.get("collision")
        if isinstance(c, str):
            c = c.strip().lower()
            if c in TRAIT_COLLISION and c != "default":
                out["collision"] = c
    except Exception:
        pass
    return out


def resolve_trait(inst_traits, type_traits, key, default=None):
    """v5.35: Phase 2 — one resolution order: per-instance override >
    per-tile-type trait > global default. Blanks don't count as values."""
    try:
        for src in (inst_traits, type_traits):
            if isinstance(src, dict):
                v = src.get(key)
                if v is not None and v != "":
                    return v
    except Exception:
        pass
    return default


def make_obj_cell(tid, attrs=None):
    """Build the cell to stamp: bare int when everything is default, dict
    otherwise. attrs may carry any of size/hero/flavor/interactive/role/
    traits. Unknown keys are dropped; values are validated. Never raises."""
    tid = tid if isinstance(tid, int) else None
    if tid is None:
        return None
    a = dict(attrs or {})
    cell = {"tid": tid}
    try:
        s = a.get("size", 1.0)
        if isinstance(s, (int, float)) and abs(float(s) - 1.0) > 1e-9:
            cell["size"] = max(OBJ_SIZE_MIN, min(OBJ_SIZE_MAX, float(s)))
        if a.get("hero"):
            cell["hero"] = True
        if a.get("flavor") in OBJ_FLAVORS:
            cell["flavor"] = a["flavor"]
        if "interactive" in a and not a["interactive"]:
            cell["interactive"] = False
        if a.get("role") in OBJ_ROLES and a["role"] != "none":
            cell["role"] = a["role"]
        # v5.35: Phase 2 — per-instance trait overrides, sanitized.
        tr = sanitize_traits(a.get("traits"))
        if tr:
            cell["traits"] = tr
        # v5.46: semantic-painting decor marker — flags objects the auto
        # decor pass sprinkled, so automap clears only its own work and
        # never eats a user-placed chest.
        if a.get("auto_decor"):
            cell["auto_decor"] = True
    except Exception:
        pass
    if len(cell) == 1:
        return tid  # all defaults — the legacy shape, on purpose
    return cell


def norm_obj_cell(cell):
    """Load-time migration for one object-layer cell (schema v1 -> v2):
    None and ints pass through untouched; dicts are re-validated through
    make_obj_cell so hand-edited saves can't smuggle junk in. Never raises."""
    if cell is None or isinstance(cell, int):
        return cell
    if isinstance(cell, dict):
        tid = obj_tid(cell)
        return make_obj_cell(tid, cell) if tid is not None else None
    return None


# flavor hints — world = natural (trees, forests, dirt, gravel),
# decor = unnatural (buildings, walls, torches, paintings, tables, chests).
# An additive attribute on the tile definition; the category system itself
# (tabs, subcategories, routing) is untouched. Characters get no flavor —
# they're entities, not scenery.
FLAVOR_HINTS = [
    ("world", ["tree", "forest", "grove", "grass", "dirt", "gravel", "sand",
               "rock", "boulder", "pebble", "bush", "flower", "moss",
               "mushroom", "leaf", "leaves", "vine", "root", "stump", "log",
               "pine", "oak", "palm", "willow", "birch", "cactus", "reed",
               "pond", "river", "lake", "ocean", "beach", "swamp", "mud",
               "ice", "snow", "lava", "cave", "cliff", "hill", "garden"]),
    ("decor", ["building", "house", "hut", "cabin", "tower", "castle", "wall",
               "torch", "lamp", "lantern", "candle", "brazier", "chandelier",
               "painting", "portrait", "tapestry", "table", "chair", "stool",
               "bench", "desk", "throne", "bed", "shelf", "cabinet",
               "dresser", "chest", "barrel", "crate", "box", "sack", "pot",
               "urn", "basket", "coffer", "door", "gate", "portal", "statue",
               "pillar", "column", "altar", "fountain", "well", "forge",
               "anvil", "furnace", "counter", "banner", "sign", "rug",
               "carpet", "stairs", "trap", "tent", "bridge", "fence", "cart",
               "brick", "plank", "marble", "beam", "roof"]),
]
_FLAVOR_PRESET = {"wall": "decor", "door": "decor",
                  "water": "world", "deepwater": "world",
                  "hill": "world", "mountain": "world"}
# NOTE: the generic "decor" preset is NOT mapped — an imported oak tree and
# an imported throne share that preset, and guessing "unnatural" for the
# tree would be a lie. Name keywords decide; unknown stays None.


def guess_flavor(name, preset=None):
    """v5.29: world/decor flavor derived from the tile's name (or preset
    fallback). Additive — the palette tabs and subcategory routing are
    untouched. Returns 'world', 'decor', or None. Never raises."""
    try:
        if preset == "character":
            return None  # entities aren't scenery
        tokens = set(re.split(r"[^a-z0-9]+", (name or "").lower()))
        tokens.discard("")
        for flavor, kws in FLAVOR_HINTS:
            for kw in kws:
                if kw in tokens:
                    return flavor
        return _FLAVOR_PRESET.get(preset)
    except Exception:
        return None


_BIOME_PREFIXES = ("dungeon", "grassland", "desert", "arctic", "forest",
                   "ocean", "core")
def display_name(name):
    """v5.26: the automatic name system — one clean human-readable label
    derived from the raw tile name. 'dungeon_wall_dark' -> 'Dark Wall',
    'Starter Dark floor' -> 'Starter Dark Floor', 'cell_4521' -> 'Cell 4521'.
    v5.29: also strips filename collision suffixes ('torch_2' -> 'Torch'),
    dashes, and stray punctuation. Never raises, never returns empty."""
    try:
        s = (name or "").replace("_", " ").replace("-", " ").strip()
        s = re.sub(r"\.(png|jpe?g|gif|webp|bmp|heic)$", "", s,
                   flags=re.IGNORECASE).strip()
        low = s.lower()
        for b in _BIOME_PREFIXES:
            if low.startswith(b + " ") and len(s) > len(b) + 1:
                s = s[len(b) + 1:].strip()
                break
        words = re.sub(r"[^a-z0-9 ]+", "", s.lower()).split()
        if words and words[-1] in ("dark", "light"):
            words.insert(0, words.pop())
        labeled = " ".join(w[:1].upper() + w[1:] for w in words)
        return labeled or "Tile"
    except Exception:
        return "Tile"


# ==========================================
# ASSET MANAGER (headless — no Tkinter)
# ==========================================
class AssetManager:
    def __init__(self, sprite_library_path=None):
        self.tiles = {}
        self.selected_id = 0
        self.pil_available = PIL_AVAILABLE
        self.sprite_library_path = sprite_library_path or os.path.join(SCRIPT_DIR, "sprite_library.json")
        self.categories = {'tiles': [], 'objects': [], 'animations': []}
        self.next_tile_id = 0  # single shared tile-ID counter; never reuses a number
        # library entries whose files are missing (e.g. PNGs still on the old
        # PC) can't become tiles, but they must survive every later save
        self._preserved_entries = []
        self._reserved_ids = set()  # IDs owned by preserved entries; never handed out

        if not os.path.exists(ASSET_LIBRARY_PATH):
            os.makedirs(ASSET_LIBRARY_PATH, exist_ok=True)

        self.create_default_tiles()
        self.load_sprite_library()
        self.create_biome_tiles()

    def _next_id(self):
        """Hand out a tile ID that is not already in use."""
        while self.next_tile_id in self.tiles or self.next_tile_id in self._reserved_ids:
            self.next_tile_id += 1
        tid = self.next_tile_id
        self.next_tile_id += 1
        return tid

    def unique_asset_path(self, basename):
        """Pick a filename in asset_library/ that does not exist yet,
        appending _2, _3... on collision instead of silently reusing the old file."""
        name, ext = os.path.splitext(basename)
        dest = os.path.join(ASSET_LIBRARY_PATH, basename)
        n = 2
        while os.path.exists(dest):
            dest = os.path.join(ASSET_LIBRARY_PATH, f"{name}_{n}{ext}")
            n += 1
        return dest

    def _resolve_filepath(self, fp):
        """Resolve a library filepath for loading. Entries store paths relative
        to the sprite_library.json folder; fall back to CWD like the editor did."""
        if not fp:
            return None
        if os.path.isabs(fp) and os.path.exists(fp):
            return fp
        if os.path.exists(fp):
            return fp
        lib_dir = os.path.dirname(os.path.abspath(self.sprite_library_path))
        candidate = os.path.join(lib_dir, fp)
        if os.path.exists(candidate):
            return candidate
        return None

    def create_default_tiles(self):
        colors = [('#1a4d6b', 'deep_water'), ('#2d6b9e', 'water'), ('#c2b280', 'sand'),
                  ('#3d6b2e', 'grass_dark'), ('#4a7c23', 'grass'), ('#5a5a5a', 'stone')]
        # v5.29: hardened — default tiles carry explicit subcategories, never
        # left to the guesser (Lloyd's feedback item 2).
        subs = {'deep_water': 'natural', 'water': 'natural', 'sand': 'natural',
                'grass_dark': 'natural', 'grass': 'natural', 'stone': 'materials'}
        for i, (color, name) in enumerate(colors):
            self.add_tile(i, 'color', {'color': color, 'name': name, 'category': 'tiles',
                                       'subcategory': subs[name]})

    def create_biome_tiles(self):
        for biome_name, data in BIOMES.items():
            for color_name, color_hex in data['colors'].items():
                exists = False
                for tid, t in self.tiles.items():
                    if t.get('color') == color_hex and t.get('name') == f'{biome_name}_{color_name}':
                        exists = True
                        break
                if not exists:
                    self.add_tile(self._next_id(), 'color', {
                        'color': color_hex, 'name': f'{biome_name}_{color_name}', 'category': 'tiles'
                    })

    def add_tile(self, tid, ttype, data):
        self.tiles[tid] = {
            'type': ttype,
            'name': data.get('name', f'ID {tid}'),
            'category': data.get('category', 'tiles'),
            'properties': {'passable': True, 'solid': False, 'interactive': False},
            **data
        }
        # v5.25: every tile knows its subcategory — explicit assignment
        # wins, otherwise the name-hint guesser categorizes it.
        if not self.tiles[tid].get('subcategory'):
            self.tiles[tid]['subcategory'] = guess_subcategory(
                self.tiles[tid]['name'], data.get('preset'),
                self.tiles[tid]['category'])
        cat = self.tiles[tid]['category']
        if cat not in self.categories:
            self.categories[cat] = []
        if tid not in self.categories[cat]:
            self.categories[cat].append(tid)
        if tid >= self.next_tile_id:  # keep the counter ahead of every used ID
            self.next_tile_id = tid + 1

    def load_sprite_library(self):
        if not os.path.exists(self.sprite_library_path):
            return
        try:
            with open(self.sprite_library_path, 'r') as f:
                library = json.load(f)
            for entry in library:
                if not self.pil_available:
                    # keep entries we can't load so a save doesn't erase them
                    self._preserve_entry(entry)
                    continue
                tid = entry.get('id')
                if tid is None or tid in self.tiles:
                    tid = self._next_id()  # saved ID collides: remap, never clobber
                frames = []
                resolved = []  # resolved paths used for loading; originals stay saved
                for fp in entry.get('filepaths', []):
                    rp = self._resolve_filepath(fp)
                    if rp:
                        img = Image.open(rp).convert("RGBA")
                        img = img.resize((DEFAULT_TILE_SIZE, DEFAULT_TILE_SIZE), Image.Resampling.NEAREST)
                        frames.append(img)
                        resolved.append(rp)
                if frames:
                    # frames load in filepath order; frame_order rebuilds
                    # the exact playing sequence the user chose
                    order = entry.get('frame_order')
                    if order:
                        ordered = [frames[i] for i in order if 0 <= i < len(frames)]
                        if len(ordered) == len(order):
                            frames = ordered
                    ttype = 'animation' if (entry.get('type') == 'animation' or len(frames) > 1) else 'image'
                    data = {'frames': frames, 'filepaths': entry.get('filepaths', []),
                            'frame_order': entry.get('frame_order', []),
                            'current_frame': 0, 'frame_delay': entry.get('frame_delay', 150)}
                    if ttype == 'image':
                        data['image'] = frames[0]
                    self.add_tile(tid, ttype, {'name': entry.get('name', f'Sprite {tid}'),
                                               'category': entry.get('category', 'objects'), **data})
                else:
                    # the entry's files are missing (PNGs still on the old PC):
                    # it can't become a tile, but it must survive later saves
                    self._preserve_entry(entry)
        except Exception as e:
            print(f"WARNING: library load error: {e}")

    def _preserve_entry(self, entry):
        """Keep an unloadable library entry and reserve its ID so no
        generated tile can take it and no later save can drop it."""
        tid = entry.get('id')
        if isinstance(tid, int) and tid in self.tiles:
            # collides with a built-in tile: keep the entry under a fresh ID
            tid = self._next_id()
            entry = dict(entry, id=tid)
        self._preserved_entries.append(entry)
        if isinstance(entry.get('id'), int):
            self._reserved_ids.add(entry['id'])

    def load_images(self, filepaths, category="tiles", process_ops=None):
        if not self.pil_available:
            return False, "Pillow not installed"
        try:
            loaded_count = 0
            new_id = None
            for filepath in filepaths:
                basename = os.path.basename(filepath)
                dest_path = self.unique_asset_path(basename)  # never reuse an old file
                shutil.copy2(filepath, dest_path)
                img = Image.open(dest_path).convert("RGBA")
                if process_ops:
                    img = self.apply_operations(img, process_ops)
                img = img.resize((DEFAULT_TILE_SIZE, DEFAULT_TILE_SIZE), Image.Resampling.NEAREST)
                new_id = self._next_id()
                self.add_tile(new_id, 'image', {
                    'name': os.path.splitext(os.path.basename(dest_path))[0],
                    'category': category,
                    'image': img,
                    'frames': [img],
                    'filepaths': [dest_path]
                })
                loaded_count += 1
            if new_id is not None:
                self.selected_id = new_id
            self.save_sprite_library()
            return True, f"Loaded {loaded_count} tile(s)"
        except Exception as e:
            return False, str(e)

    def load_sprite_sheet(self, filepath, rows, cols, tile_size=None, category="tiles"):
        if not self.pil_available:
            return False, "Pillow not installed"
        try:
            img = Image.open(filepath).convert("RGBA")
            frames = ImageProcessor.slice_sprite_sheet(img, rows, cols, tile_size)
            basename = os.path.basename(filepath)
            dest_path = self.unique_asset_path(basename)
            shutil.copy2(filepath, dest_path)
            new_id = None
            for i, frame in enumerate(frames):
                new_id = self._next_id()
                frame_resized = frame.resize((DEFAULT_TILE_SIZE, DEFAULT_TILE_SIZE), Image.Resampling.NEAREST)
                # persist each sliced frame as its own PNG so reloads keep the slices
                frame_path = self.unique_asset_path(f"{os.path.splitext(basename)[0]}_{i}.png")
                frame_resized.save(frame_path)
                self.add_tile(new_id, 'image', {
                    'name': f"{os.path.splitext(basename)[0]}_{i}",
                    'category': category,
                    'image': frame_resized,
                    'frames': [frame_resized],
                    'filepaths': [frame_path],
                    'sheet_index': i
                })
            if new_id is not None:
                self.selected_id = new_id
            self.save_sprite_library()
            return True, f"Sliced {len(frames)} frames"
        except Exception as e:
            return False, str(e)

    def create_animation(self, frame_ids, name=None, category="objects", frame_delay=150):
        try:
            frames = []
            filepaths = []
            frame_order = []  # filepath index per frame, in the exact playing order
            for fid in frame_ids:
                tile = self.tiles.get(fid)
                if tile and tile['type'] in ('image', 'animation'):
                    src_fps = tile.get('filepaths', [])
                    src_fp = src_fps[0] if src_fps else None
                    if src_fp not in filepaths:
                        filepaths.append(src_fp)
                    frames.append(tile['frames'][0])
                    frame_order.append(filepaths.index(src_fp))
            if not frames:
                return False, "No valid frames"
            new_id = self._next_id()
            self.add_tile(new_id, 'animation', {
                'name': name or f'Animation_{new_id}',
                'category': category,
                'frames': frames,
                'frame_order': frame_order,
                'filepaths': filepaths,
                'current_frame': 0,
                'frame_delay': frame_delay
            })
            self.selected_id = new_id
            self.save_sprite_library()
            return True, f"Created animation ({len(frames)} frames)"
        except Exception as e:
            return False, str(e)

    def apply_operations(self, img, ops):
        _require_pil()
        for op in ops:
            if op['type'] == 'crop':
                img = ImageProcessor.crop(img, op['box'])
            elif op['type'] == 'rotate':
                img = ImageProcessor.rotate(img, op['angle'])
            elif op['type'] == 'flip':
                img = ImageProcessor.flip(img, op.get('horizontal', False), op.get('vertical', False))
        return img

    def save_sprite_library(self):
        library = []
        seen_ids = set()
        for tid, tile in self.tiles.items():
            if tile['type'] in ('image', 'animation'):
                seen_ids.add(tid)
                library.append({
                    'id': tid,
                    'name': tile['name'],
                    'type': tile['type'],
                    'category': tile['category'],
                    'filepaths': tile.get('filepaths', []),
                    'frame_order': tile.get('frame_order', []),  # exact playing order
                    'frame_delay': tile.get('frame_delay', 150)
                })
        # re-emit entries whose files were missing at load time, so a save
        # can never silently erase them
        for entry in self._preserved_entries:
            if entry.get('id') not in seen_ids:
                library.append(entry)
                seen_ids.add(entry.get('id'))
        with open(self.sprite_library_path, 'w') as f:
            json.dump(library, f, indent=2)

    def get_category_tiles(self, category):
        return self.categories.get(category, [])

    def get_thumbnail(self, tid, size=40):
        """Headless version: returns a PIL Image (or None), never a Tk PhotoImage.
        v5.25: never throws — a tile with missing art yields None (the
        /api/thumb caller turns that into a 404, and the page paints a
        "?" placeholder), never a dead connection."""
        try:
            if not PIL_AVAILABLE:
                return None
            tile = self.tiles.get(tid)
            if not tile:
                return None
            if tile['type'] == 'color':
                return Image.new("RGBA", (size, size), tile['color'])
            frames = tile.get('frames') or []
            if not frames:
                return None
            frame = frames[tile.get('current_frame', 0) % len(frames)]
            return frame.resize((size, size), Image.Resampling.NEAREST)
        except Exception:
            return None


# ==========================================
# WORLD MAP
# ==========================================
def _build_color_map(assets_tiles, biome_name):
    """v5.0: resolve this biome's color names -> tile ids (shared by
    generate_biome and natural_tile_at)."""
    biome = BIOMES.get(biome_name, BIOMES["grassland"])
    # only tiles from THIS biome's own set are candidates, so shared
    # color names like "sand"/"water" can't resolve to another biome's tile.
    # Biome-owned tiles are named like "dungeon_wall"; nameless-prefix tiles
    # (the built-in defaults, user customs) stay shared.
    color_map = {}
    for tid, tile in assets_tiles.items():
        if tile['type'] != 'color':
            continue
        tname = tile.get('name', '')
        owner = next((b for b in BIOMES if tname.startswith(b + '_')), None)
        if owner is not None and owner != biome_name:
            continue  # belongs to a different biome
        for c_name, c_hex in biome["colors"].items():
            if tile.get('color') == c_hex:
                color_map[c_name] = tid
    # dungeon fallbacks resolve from the biome's own generated tiles,
    # not hardcoded IDs (7 and 8 are grassland water/sand)
    fallback = {'water': 1, 'sand': 2, 'grass': 4, 'stone': 5,
                'floor': color_map.get('floor', 0), 'wall': color_map.get('wall', 0),
                # v5.29: elevation tiles fall back to stone when the biome
                # has no hill/mountain of its own.
                'hill': color_map.get('hill', color_map.get('stone', 5)),
                'mountain': color_map.get('mountain', color_map.get('stone', 5))}
    return color_map, fallback


def _biome_cell(biome_name, color_map, fallback, settings, noise, x, y):
    """v5.0: the single tile the seed's noise places at (x, y)."""
    v = (noise.noise2d(x / 20.0, y / 20.0) + 1) / 2
    if biome_name == 'dungeon':
        if v > 0.6:
            return color_map.get('wall', fallback['wall'])
        return color_map.get('floor', fallback['floor'])
    if v < settings["water_level"]:
        return color_map.get('deep_water', color_map.get('water', fallback['water']))
    elif v < settings["sand_level"]:
        return color_map.get('sand', fallback['sand'])
    elif v < settings["grass_level"]:
        return color_map.get('grass', fallback['grass'])
    # v5.29: high ground gets real elevation. A second, decorrelated noise
    # field (different scale + offset) shaped by the biome's ruggedness
    # places hills and mountains — biomes influence height, not just tile
    # type. Same seed + same settings = the same peaks, every time.
    # (Thresholds are calibrated to noise2d's real ~0.23..0.81 range.)
    e = (noise.noise2d(x / 37.0 + 100.0, y / 37.0 + 100.0) + 1) / 2
    rugged = settings.get("rugged", 0.4)
    if rugged > 0:
        if e > 0.78 - 0.18 * rugged:
            return color_map.get('mountain', fallback['mountain'])
        if e > 0.66 - 0.22 * rugged:
            return color_map.get('hill', fallback['hill'])
    return color_map.get('stone', fallback['stone'])


def natural_tile_at(assets_tiles, biome_name, seed, x, y, noise_over=None):
    """v5.0: the tile generate_biome(biome_name, seed) would have placed at
    (x, y) — the seed's own ground. The eraser restores this instead of a
    fixed tile 0. Returns None when the map has no known biome/seed."""
    if biome_name not in BIOMES or seed is None:
        return None
    biome = BIOMES[biome_name]
    color_map, fallback = _build_color_map(assets_tiles, biome_name)
    settings = dict(biome["noise_settings"])
    if noise_over:  # v5.29: preset recipes tweak the noise
        settings.update(noise_over)
    return _biome_cell(biome_name, color_map, fallback,
                       settings, NoiseGenerator(seed), x, y)


def natural_grid(assets_tiles, biome_name, seed, w, h, noise_over=None):
    """v5.0: the whole seed-ground grid at once (one noise/color-map build).
    None when the map has no known biome/seed."""
    if biome_name not in BIOMES or seed is None:
        return None
    biome = BIOMES[biome_name]
    color_map, fallback = _build_color_map(assets_tiles, biome_name)
    noise = NoiseGenerator(seed)
    settings = dict(biome["noise_settings"])
    if noise_over:  # v5.29: preset recipes tweak the noise — the eraser must
        settings.update(noise_over)  # restore exactly what the seed placed
    return [[_biome_cell(biome_name, color_map, fallback, settings,
                         noise, x, y) for x in range(w)] for y in range(h)]


def natural_strip(assets_tiles, biome_name, seed, x0, y0, w, h,
                  noise_over=None):
    """v6.5: the seed's own ground for the rectangle starting at (x0, y0) —
    the growing map's chunk generator. The same pure function as
    natural_grid, evaluated at ABSOLUTE coordinates, so a strip grown
    later matches exactly the ground the seed would have placed there
    all along (Godot Stage 5 rule: the same cell always grows the same
    tile). One noise/color-map build per strip. None when the map has
    no known biome/seed."""
    if biome_name not in BIOMES or seed is None:
        return None
    biome = BIOMES[biome_name]
    color_map, fallback = _build_color_map(assets_tiles, biome_name)
    noise = NoiseGenerator(seed)
    settings = dict(biome["noise_settings"])
    if noise_over:  # v5.29: preset recipes tweak the noise
        settings.update(noise_over)
    return [[_biome_cell(biome_name, color_map, fallback, settings,
                         noise, x0 + x, y0 + y) for x in range(w)]
            for y in range(h)]


class WorldMap:
    def __init__(self, width, height, assets):
        self.width, self.height = width, height
        self.assets = assets
        self.data = [[0 for _ in range(width)] for _ in range(height)]
        self.object_layer = [[None for _ in range(width)] for _ in range(height)]
        self.collision_layer = [[False for _ in range(width)] for _ in range(height)]
        # v5.29: per-cell height overrides from the height/depth tool.
        # None = no override — the cell's height comes from its tiles.
        # A number (-2..3) wins over whatever the tiles say.
        self.height_override = [[None for _ in range(width)] for _ in range(height)]
        # v5.46: semantic painting — per-cell MEANING tags ("floor"/"wall"/
        # "water"/None). The resolver turns tags into tiles + collision +
        # decor; the tag grid is the intent, the tile grid is the rendering.
        self.semantic_layer = [[None for _ in range(width)] for _ in range(height)]
        # v5.46: hazard overlay — True marks a dangerous cell. Hazard implies
        # blocked for the walker; painted with a brush, never polygons.
        self.hazard_layer = [[False for _ in range(width)] for _ in range(height)]
        # v5.46: the rule controls (shadow strength, decor density, terrain
        # styles) — per-map, saved with it, part of undo.
        self.semantic_settings = sanitize_semantic_settings(None)

    def resize(self, w, h):
        # keep every tile/object/collision in the overlapping region —
        # resizing must never wipe the map
        old_w, old_h = self.width, self.height
        old_data, old_obj, old_col = self.data, self.object_layer, self.collision_layer
        old_ho = self.height_override
        old_sem = self.semantic_layer  # v5.46: tags survive a resize too
        old_haz = self.hazard_layer    # v5.46: hazards survive a resize too
        self.width, self.height = w, h
        self.data = [[old_data[y][x] if y < old_h and x < old_w else 0
                      for x in range(w)] for y in range(h)]
        self.object_layer = [[old_obj[y][x] if y < old_h and x < old_w else None
                              for x in range(w)] for y in range(h)]
        self.collision_layer = [[old_col[y][x] if y < old_h and x < old_w else False
                                for x in range(w)] for y in range(h)]
        # v5.29: hand-tuned heights survive a resize too
        self.height_override = [[old_ho[y][x] if y < old_h and x < old_w else None
                                 for x in range(w)] for y in range(h)]
        # v5.46: semantic tags + hazards survive a resize too
        self.semantic_layer = [[old_sem[y][x] if y < old_h and x < old_w else None
                                for x in range(w)] for y in range(h)]
        self.hazard_layer = [[old_haz[y][x] if y < old_h and x < old_w else False
                              for x in range(w)] for y in range(h)]

    def generate_biome(self, biome_name, seed=None, noise_overrides=None):
        biome = BIOMES.get(biome_name, BIOMES["grassland"])
        noise = NoiseGenerator(seed)
        settings = dict(biome["noise_settings"])
        if noise_overrides:  # v5.16: preset recipes tweak the noise
            settings.update(noise_overrides)
        color_map, fallback = _build_color_map(self.assets.tiles, biome_name)
        for y in range(self.height):
            for x in range(self.width):
                # v5.0: per-cell logic shared with natural_tile_at so the
                # eraser can restore exactly what the seed placed here.
                self.data[y][x] = _biome_cell(
                    biome_name, color_map, fallback, settings, noise, x, y)

    def save(self, filepath, schema=None):
        try:
            if os.path.exists(filepath):
                shutil.copy2(filepath, filepath + ".backup")
            data = {
                'version': '3.0',
                'width': self.width,
                'height': self.height,
                'tiles': self.data,
                'objects': self.object_layer,
                'collision': self.collision_layer,
                # v5.29: per-cell height overrides (None = tile-driven).
                # Old saves simply lack the key and load the same as before.
                'height_override': self.height_override,
                # v5.46: semantic tags + hazard overlay — optional keys, same
                # as height_override: old saves load with empty grids.
                'semantic': self.semantic_layer,
                'hazard': self.hazard_layer,
                # v5.46: the rule controls travel with the map.
                'semantic_settings': self.semantic_settings,
            }
            if schema is not None:  # v5.16: data-schema stamp for migrations
                data['schema'] = schema
            # v5.29: atomic — a crash mid-save must never leave a torn map.
            # Write temp + fsync, then rename over the target; readers see
            # the old map or the new map, never half a JSON document.
            tmp = filepath + ".tmp"
            with open(tmp, 'w') as f:
                # v5.42.1: compact JSON — indent=2 doubled every save
                # (~11.8MB at 500x500); the loader never cared.
                json.dump(data, f)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, filepath)
            return True
        except Exception as e:
            print(f"ERROR saving map: {e}")
            return False

    def load(self, filepath):
        try:
            with open(filepath, 'r') as f:
                data = json.load(f)
            self.width, self.height = data['width'], data['height']
            w, h = self.width, self.height

            def _grid(key, fill):
                # v5.16: a present-but-malformed layer (hand-edited JSON)
                # normalizes to a blank grid instead of crashing later.
                g = data.get(key)
                if (isinstance(g, list) and len(g) == h
                        and all(isinstance(r, list) and len(r) == w
                                for r in g)):
                    return [row[:] for row in g]
                return [[fill] * w for _ in range(h)]

            self.data = _grid('tiles', 0)
            # v5.29: schema v1 -> v2 migration runs here — legacy int cells
            # pass through untouched, dict cells get re-validated. Old
            # saves load exactly as before.
            self.object_layer = [[norm_obj_cell(c) for c in row]
                                 for row in _grid('objects', None)]
            self.collision_layer = _grid('collision', False)
            # v5.29: height overrides are optional (pre-v5.29 saves lack
            # them) and sanitized — a hand-edited value outside -2..3 or a
            # non-number falls back to None (tile-driven height).
            raw_ho = _grid('height_override', None)
            self.height_override = [
                [(_sanitize_height_override(v)) for v in row]
                for row in raw_ho
            ]
            # v5.46: semantic tags + hazard overlay — optional (pre-v5.46
            # saves lack them) and sanitized; a hand-edited tag outside
            # floor/wall/water falls back to None, non-bool hazard to False.
            raw_sem = _grid('semantic', None)
            self.semantic_layer = [
                [(v if v in SEM_TERRAINS else None) for v in row]
                for row in raw_sem
            ]
            raw_haz = _grid('hazard', False)
            self.hazard_layer = [
                [(True if v is True else False) for v in row]
                for row in raw_haz
            ]
            # v5.46: rule controls — optional, sanitized on the way in.
            self.semantic_settings = sanitize_semantic_settings(
                data.get('semantic_settings'))
            return True
        except Exception as e:
            print(f"ERROR loading map: {e}")
            return False

    def load_csv(self, filepath):
        """Legacy vault_map.txt-style comma-separated maps."""
        try:
            rows = []
            with open(filepath, 'r') as f:
                for line in f:
                    line = line.strip()
                    if line:
                        rows.append([int(v) for v in line.split(',')])
            if not rows:
                print("WARNING: that file has no map data.")
                return False
            h = len(rows)
            w = max(len(r) for r in rows)
            self.width, self.height = w, h
            self.data = [[rows[y][x] if x < len(rows[y]) else 0 for x in range(w)] for y in range(h)]
            self.object_layer = [[None] * w for _ in range(h)]
            self.collision_layer = [[False] * w for _ in range(h)]
            self.height_override = [[None] * w for _ in range(h)]  # v5.29
            # v5.46: a legacy import is a new tile layout — no stale meaning
            self.semantic_layer = [[None] * w for _ in range(h)]
            self.hazard_layer = [[False] * w for _ in range(h)]
            self.semantic_settings = sanitize_semantic_settings(None)
            return True
        except Exception as e:
            print(f"ERROR loading CSV map: {e}")
            return False


# ==========================================
# PLAYER
# ==========================================
class Player:
    def __init__(self, world, assets):
        self.world = world
        self.assets = assets
        self.x = (world.width * DEFAULT_TILE_SIZE) // 2
        self.y = (world.height * DEFAULT_TILE_SIZE) // 2
        self.speed = 4
        self.tile_id = None
        self.move_dx, self.move_dy = 0, 0

    def set_tile(self, tid):
        self.tile_id = tid

    def can_move_to(self, nx, ny):
        # no wrap-around: the player stops at the map edge
        tx = int(nx // DEFAULT_TILE_SIZE)
        ty = int(ny // DEFAULT_TILE_SIZE)
        if not (0 <= tx < self.world.width and 0 <= ty < self.world.height):
            return False
        # the collision layer actually blocks the player
        if self.world.collision_layer[ty][tx]:
            return False
        # v5.10: no climbing cliffs — one height level per step
        fx, fy = int(self.x // DEFAULT_TILE_SIZE), int(self.y // DEFAULT_TILE_SIZE)
        if climb_cost(self.world, fx, fy, tx, ty) is None:
            return False
        tile = self.assets.tiles.get(self.world.data[ty][tx])
        return not (tile and tile.get("properties", {}).get("solid"))

    def update(self):
        if self.move_dx == 0 and self.move_dy == 0:
            return
        nx, ny = self.x + self.move_dx * self.speed, self.y + self.move_dy * self.speed
        if self.can_move_to(nx, ny):
            self.x, self.y = nx, ny


# ==========================================
# HEIGHT / ELEVATION (v5.10)
# ==========================================
# One number per tile, derived from its preset (or an explicit override):
#   deep water -2 < water -1 < plains 0 < hills 1 < mountains 2.
# Walls sit one level above the terrain they stand on. Height drives
# shadows, tall faces, movement cost, climb blocking, line of sight,
# and the height overlay — all through the helpers below.
HEIGHT_MIN, HEIGHT_MAX = -2, 3
HEIGHT_DEFAULTS = {
    "deepwater": -2,
    "water": -1,
    "floor": 0,
    "decor": 0,
    "door": 0,
    "character": 0,
    "wall": 1,
    "hill": 1,
    "mountain": 2,
}
HEIGHT_NAMES = {
    -2: "deep water", -1: "water", 0: "plains",
    1: "hills", 2: "mountains", 3: "peaks",
}


def _builtin_height_from_name(name):
    """Height guess for built-in color tiles, which carry no preset —
    their names look like 'forest_deep_water' or 'dungeon_wall'."""
    n = (name or "").lower()
    if "deep_water" in n:
        return -2
    if "water" in n:
        return -1
    if "mountain" in n:
        return 2
    if "hill" in n:
        return 1
    if "wall" in n:
        return 1
    return 0


def tile_height(tile):
    """Numeric height of one tile asset. An explicit integer 'height' in
    properties wins; then a legacy top-level height; then the preset
    default; then a name guess for preset-less built-ins; else 0."""
    if not tile:
        return 0
    props = tile.get("properties", {}) or {}
    h = props.get("height", None)
    if isinstance(h, int):
        return max(HEIGHT_MIN, min(HEIGHT_MAX, h))
    th = tile.get("height", None)
    if th == "tall":
        return 1
    if isinstance(th, int):
        return max(HEIGHT_MIN, min(HEIGHT_MAX, th))
    preset = props.get("preset") or tile.get("preset")
    if preset in HEIGHT_DEFAULTS:
        return HEIGHT_DEFAULTS[preset]
    return _builtin_height_from_name(tile.get("name"))


def _sanitize_height_override(v):
    """v5.29: one height-override cell from a save file. None (or anything
    that isn't a number) means tile-driven; numbers clamp to -2..3."""
    if v is None:
        return None
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return max(HEIGHT_MIN, min(HEIGHT_MAX, int(round(v))))
    return None


def cell_height(world, x, y):
    """Effective height of a map cell. A hand-set override (the height/depth
    tool, v5.29) wins; otherwise the tallest of its ground tile and any
    object sitting on it. Out of bounds -> 0."""
    if not (0 <= x < world.width and 0 <= y < world.height):
        return 0
    ho = getattr(world, "height_override", None)
    if ho is not None:
        try:
            ov = ho[y][x]
        except (IndexError, TypeError):
            ov = None
        if ov is not None:
            return max(HEIGHT_MIN, min(HEIGHT_MAX, int(ov)))
    tiles = world.assets.tiles
    h = tile_height(tiles.get(world.data[y][x]))
    obj = world.object_layer[y][x]
    if obj:
        # Object instances may carry attributes as {tid: ..., ...}. Resolve
        # the tile id through the shared legacy/instance normalizer before
        # using it as an asset-registry key.
        h = max(h, tile_height(tiles.get(obj_tid(obj))))
    return h


def height_grid(world):
    """Full per-cell height map (for the overlay / shadows / visibility)."""
    return [[cell_height(world, x, y) for x in range(world.width)]
            for y in range(world.height)]


def climb_cost(world, x0, y0, x1, y1):
    """Extra movement cost stepping from (x0,y0) to (x1,y1).
    Returns None when the step is unclimbable (more than one level up)."""
    dh = cell_height(world, x1, y1) - cell_height(world, x0, y0)
    if dh > 1:
        return None
    return max(0, dh)


def line_of_sight(world, x0, y0, x1, y1):
    """True when (x1,y1) is visible from (x0,y0). A cell blocks sight when
    its top (height + 1, eye level) pokes above the sight line between the
    two endpoints. Endpoints never block themselves."""
    h0 = cell_height(world, x0, y0)
    h1 = cell_height(world, x1, y1)
    dx, dy = abs(x1 - x0), abs(y1 - y0)
    if dx == 0 and dy == 0:
        return True
    sx = 1 if x0 < x1 else -1
    sy = 1 if y0 < y1 else -1
    err, x, y = dx - dy, x0, y0
    total = max(dx, dy)
    dist = 0
    while (x, y) != (x1, y1):
        e2 = 2 * err
        if e2 > -dy:
            err -= dy
            x += sx
        if e2 < dx:
            err += dx
            y += sy
        dist += 1
        if (x, y) == (x1, y1):
            break
        if not (0 <= x < world.width and 0 <= y < world.height):
            return False
        line_h = (h0 + 1) + ((h1 + 1) - (h0 + 1)) * dist / total
        if cell_height(world, x, y) + 1 > line_h + 1e-6:
            return False
    return True


# ---- v5.11: sprite-sheet importer (GUI-free) ----------------------------------
# A sprite sheet is decoded to a flat row-major list of (r, g, b, a) pixel
# tuples. The browser decodes with Canvas (getImageData) for the live preview;
# the server and desktop decode with Pillow (list(img.convert("RGBA")
# .getdata())). Both feed the same slicer below, so preview and import agree
# cell-for-cell.
SPRITE_CELL_SIZES = (8, 16, 32)   # slice sizes we support; all upscale to 32
SPRITE_TARGET_PX = 32             # every imported cell lands at 32x32
PICO8_SHEET_PX = 128              # a PICO-8 sprite sheet is 128x128 px...
PICO8_CELL_PX = 8                 # ...of 8x8 cells -> a 16x16 grid, 256 sprites
SPRITE_MAX_PICKS = 64             # sanity cap per import request


def sheet_grid(sheet_w, sheet_h, cell, ox=0, oy=0):
    """(cols, rows) of whole `cell`-px cells that fit past the (ox, oy)
    offset. Partial edge cells are dropped, never stretched."""
    if cell not in SPRITE_CELL_SIZES:
        raise ValueError(f"cell must be one of {SPRITE_CELL_SIZES}")
    cols = max(0, (sheet_w - ox) // cell)
    rows = max(0, (sheet_h - oy) // cell)
    return cols, rows


def slice_sheet(pixels, sheet_w, sheet_h, cell, ox=0, oy=0):
    """Cut the sheet into cells. `pixels` is a flat row-major list of
    (r, g, b, a) tuples of length sheet_w * sheet_h. Returns a list of
    cell dicts in row-major order:
      {index, col, row, w, h, pixels}  (pixels flat, row-major)
    index == row * cols + col, so client and server address the same cell."""
    cols, rows = sheet_grid(sheet_w, sheet_h, cell, ox, oy)
    cells = []
    for row in range(rows):
        for col in range(cols):
            cp = []
            for dy in range(cell):
                sy = oy + row * cell + dy
                base = sy * sheet_w + ox + col * cell
                cp.extend(pixels[base:base + cell])
            cells.append({"index": row * cols + col, "col": col, "row": row,
                          "w": cell, "h": cell, "pixels": cp})
    return cells


def upscale_nearest(cell, target=SPRITE_TARGET_PX):
    """Integer nearest-neighbor upscale of a cell dict to `target` px.
    8px -> 4x, 16px -> 2x, 32px -> 1x. Crisp pixels, no blur."""
    w, h = cell["w"], cell["h"]
    if w == target and h == target:
        return dict(cell)
    sx, sy = target // w, target // h
    if sx < 1 or sy < 1 or w * sx != target or h * sy != target:
        raise ValueError(f"cannot upscale {w}x{h} to {target}x{target}")
    src = cell["pixels"]
    out = []
    for dy in range(target):
        srow = src[(dy // sy) * w:(dy // sy) * w + w]
        for dx in range(target):
            out.append(srow[dx // sx])
    return {"index": cell["index"], "col": cell["col"], "row": cell["row"],
            "w": target, "h": target, "pixels": out}


def cell_used(cell, alpha_min=8):
    """False for fully-transparent cells — the importer skips these unless
    the user explicitly shows and picks them."""
    return any(p[3] >= alpha_min for p in cell["pixels"])


def anim_cells(cells, start, count):
    """Consecutive cells -> animation frames. `start` is a cell index,
    `count` how many frames; clamps to the cells that exist."""
    if start < 0 or start >= len(cells):
        raise ValueError("animation start out of range")
    return cells[start:start + max(1, count)]


def sprite_import_plan(cells, picks):
    """Turn user picks into import jobs. `picks` is a list of:
        {kind: "tile", index, name, preset}
        {kind: "anim", start, count, name, preset, frame_ms?}
    Returns [{name, preset, frame_ms, frames: [cell, ...]}, ...] with frames
    still at sheet resolution — upscale with upscale_nearest() before saving.
    Raises ValueError on the first bad pick."""
    if len(picks) > SPRITE_MAX_PICKS:
        raise ValueError(f"too many picks (max {SPRITE_MAX_PICKS})")
    jobs = []
    for p in picks:
        kind = p.get("kind", "tile")
        name = str(p.get("name", "")).strip()[:24] or "sprite"
        preset = p.get("preset", "decor")
        if kind == "anim":
            try:
                frame_ms = max(80, min(2000, int(p.get("frame_ms", 400))))
            except (TypeError, ValueError):
                frame_ms = 400
            frames = anim_cells(cells, int(p["start"]), int(p.get("count", 2)))
            if len(frames) < 2:
                raise ValueError("animation needs at least 2 frames")
        elif kind == "tile":
            idx = int(p["index"])
            if not (0 <= idx < len(cells)):
                raise ValueError(f"cell {idx} out of range")
            frames, frame_ms = [cells[idx]], 400
        else:
            raise ValueError(f"unknown pick kind {kind!r}")
def sprite_import_plan(cells, picks):
    """Turn user picks into import jobs. `picks` is a list of:
        {kind: "tile", index, name, preset}
        {kind: "anim", start, count, name, preset, frame_ms?}
    Returns [{name, preset, frame_ms, frames: [cell, ...]}, ...] with frames
    still at sheet resolution — upscale with upscale_nearest() before saving.
    Raises ValueError on the first bad pick."""
    if len(picks) > SPRITE_MAX_PICKS:
        raise ValueError(f"too many picks (max {SPRITE_MAX_PICKS})")
    jobs = []
    for p in picks:
        kind = p.get("kind", "tile")
        name = str(p.get("name", "")).strip()[:24] or "sprite"
        preset = p.get("preset", "decor")
        if kind == "anim":
            try:
                frame_ms = max(80, min(2000, int(p.get("frame_ms", 400))))
            except (TypeError, ValueError):
                frame_ms = 400
            frames = anim_cells(cells, int(p["start"]), int(p.get("count", 2)))
            if len(frames) < 2:
                raise ValueError("animation needs at least 2 frames")
        elif kind == "tile":
            idx = int(p["index"])
            if not (0 <= idx < len(cells)):
                raise ValueError(f"cell {idx} out of range")
            frames, frame_ms = [cells[idx]], 400
        else:
            raise ValueError(f"unknown pick kind {kind!r}")
        jobs.append({"name": name, "preset": preset,
                     "frame_ms": frame_ms, "frames": frames})
    return jobs


# ---- v5.12: mission system (GUI-free) ---------------------------------------
# Melody's workshop: a preset library of mission templates, a short
# questionnaire (answers dict), difficulty tiers that scale the enemy flows,
# and a playtest that proves every objective is beatable before the player
# ever taps play. The server owns run state; this module owns the shape.
MISSION_PRESETS = [
    {"id": "reach", "label": "Reach the shrine",
     "hint": "Get your hero to one marked spot.",
     "fields": ["target", "difficulty", "reward"]},
    {"id": "visit", "label": "Waypoints",
     "hint": "Touch every marked waypoint, any order.",
     "fields": ["targets", "difficulty", "reward"]},
    {"id": "collect", "label": "Gatherer",
     "hint": "Gather wood or food from the land.",
     "fields": ["what", "count", "difficulty", "reward"]},
    {"id": "survive", "label": "Survivor",
     "hint": "Keep your meters alive for N ticks.",
     "fields": ["ticks", "difficulty", "reward"]},
    {"id": "timed", "label": "Beat the clock",
     "hint": "Reach the mark before time runs out.",
     "fields": ["target", "ticks", "difficulty", "reward"]},
    {"id": "treasure", "label": "Treasure run",
     "hint": "Reach the goal, find an optional hidden cache, and earn replay medals.",
     "fields": ["target", "cache", "speed_goal", "difficulty", "reward"]},
]
MISSION_PRESET_IDS = [p["id"] for p in MISSION_PRESETS]

# Difficulty tiers: how hard Melody makes the enemy flows. hazards = number of
# hazard patrols she places near the objective; drain = extra meter pressure
# she expects the hero to handle (informational for now).
DIFFICULTY_TIERS = {
    1: {"label": "Gentle", "hazards": 0},
    2: {"label": "Bold", "hazards": 1},
    3: {"label": "Brave", "hazards": 2},
    4: {"label": "Fierce", "hazards": 3},
    5: {"label": "Legend", "hazards": 4},
}
MISSION_MAX_WAYPOINTS = 4


def _mission_xy(v, name):
    try:
        x, y = int(v[0]), int(v[1])
    except (TypeError, ValueError, IndexError):
        raise ValueError(f"bad {name}")
    return x, y


def build_mission(preset_id, answers):
    """Build a mission dict from a preset + questionnaire answers.
    answers: {name?, difficulty? (1-5), reward?, target? [x,y],
              targets? [[x,y]...], cache? [x,y], speed_goal?,
              what? ("wood"/"food"), count?, ticks?}
    Returns a mission dict with objectives (all done=False). Raises
    ValueError on the first bad answer."""
    if preset_id not in MISSION_PRESET_IDS:
        raise ValueError(f"unknown mission preset {preset_id!r}")
    try:
        difficulty = int(answers.get("difficulty", 2))
    except (TypeError, ValueError):
        raise ValueError("difficulty must be 1-5")
    if difficulty not in DIFFICULTY_TIERS:
        raise ValueError("difficulty must be 1-5")
    name = str(answers.get("name", "")).strip()[:32] or \
        next(p["label"] for p in MISSION_PRESETS if p["id"] == preset_id)
    reward = str(answers.get("reward", "")).strip()[:48]
    if preset_id == "treasure" and not reward:
        reward = "25 gold"

    objectives = []
    if preset_id in ("reach", "timed"):
        x, y = _mission_xy(answers.get("target"), "target")
        if preset_id == "reach":
            objectives.append({"kind": "reach", "x": x, "y": y, "done": False})
        else:
            try:
                ticks = max(20, min(600, int(answers.get("ticks", 120))))
            except (TypeError, ValueError):
                raise ValueError("ticks must be a number")
            objectives.append({"kind": "timed", "x": x, "y": y,
                               "ticks": ticks, "elapsed": 0, "done": False,
                               "failed": False})
    elif preset_id == "visit":
        tgts = answers.get("targets") or []
        if not (2 <= len(tgts) <= MISSION_MAX_WAYPOINTS):
            raise ValueError(f"visit needs 2-{MISSION_MAX_WAYPOINTS} waypoints")
        for t in tgts:
            x, y = _mission_xy(t, "waypoint")
            objectives.append({"kind": "reach", "x": x, "y": y, "done": False})
    elif preset_id == "collect":
        what = answers.get("what", "wood")
        if what not in ("wood", "food"):
            raise ValueError('collect "what" must be wood or food')
        try:
            count = max(1, min(20, int(answers.get("count", 5))))
        except (TypeError, ValueError):
            raise ValueError("count must be a number")
        objectives.append({"kind": "collect", "what": what, "count": count,
                           "have": 0, "done": False})
    elif preset_id == "survive":
        try:
            ticks = max(20, min(600, int(answers.get("ticks", 90))))
        except (TypeError, ValueError):
            raise ValueError("ticks must be a number")
        objectives.append({"kind": "survive", "ticks": ticks, "elapsed": 0,
                           "done": False})
    elif preset_id == "treasure":
        x, y = _mission_xy(answers.get("target"), "target")
        cache_x, cache_y = _mission_xy(answers.get("cache"), "cache")
        if (x, y) == (cache_x, cache_y):
            raise ValueError("treasure goal and hidden cache must be different cells")
        try:
            speed_goal = max(20, min(600, int(answers.get("speed_goal", 120))))
        except (TypeError, ValueError):
            raise ValueError("speed goal must be a number from 20-600")
        objectives.append({
            "kind": "treasure", "x": x, "y": y,
            "cache_x": cache_x, "cache_y": cache_y,
            "speed_goal": speed_goal, "done": False,
        })
    return {"name": name, "preset": preset_id, "difficulty": difficulty,
            "reward": reward, "objectives": objectives,
            "hazard_count": DIFFICULTY_TIERS[difficulty]["hazards"],
            "active": False, "won": False}


def mission_target_cells(mission):
    """Every (x, y) the hero must physically reach for this mission."""
    cells = []
    for o in mission["objectives"]:
        if o["kind"] in ("reach", "timed"):
            cells.append((o["x"], o["y"]))
        elif o["kind"] == "treasure":
            cells.append((o["x"], o["y"]))
    return cells


def mission_playtest(world, mission, spawn, walkable, path_exists):
    """Can every objective actually be completed? `spawn` is (x, y);
    `walkable(x, y)` and `path_exists(sx, sy, tx, ty)` are callables.
    Returns a list of human-readable issue strings (empty = beatable)."""
    issues = []
    sx, sy = spawn
    if not walkable(sx, sy):
        return ["no walkable spawn — Melody can't even start the run"]
    for o in mission["objectives"]:
        targets = []
        if o["kind"] in ("reach", "timed"):
            targets.append(("target", o["x"], o["y"]))
        elif o["kind"] == "treasure":
            targets.extend((("goal", o["x"], o["y"]),
                            ("hidden cache", o["cache_x"], o["cache_y"])))
        for label, x, y in targets:
            if not (0 <= x < world.width and 0 <= y < world.height):
                issues.append(f"{label} ({x},{y}) is off the map")
            elif not walkable(x, y):
                issues.append(f"{label} ({x},{y}) can't be stood on")
            elif not path_exists(sx, sy, x, y):
                issues.append(f"{label} ({x},{y}) can't be reached "
                              f"from spawn — a cliff or wall cuts it off")
        # collect/survive need no path check — the land and the clock decide
    return issues


def mission_progress_text(mission):
    """One-line HUD text + (done, total)."""
    obs = mission["objectives"]
    total = len(obs)
    done = sum(1 for o in obs if o.get("done"))
    bits = []
    for o in obs:
        if o["kind"] == "reach":
            bits.append("📍 reach (%d,%d)%s" % (o["x"], o["y"],
                                                " ✓" if o["done"] else ""))
        elif o["kind"] == "timed":
            bits.append("⏱ reach (%d,%d) %d/%d%s" % (
                o["x"], o["y"], o.get("elapsed", 0), o["ticks"],
                " ✓" if o["done"] else (" ✗" if o.get("failed") else "")))
        elif o["kind"] == "collect":
            bits.append("🌾 %s %d/%d%s" % (o["what"], o.get("have", 0),
                                           o["count"],
                                           " ✓" if o["done"] else ""))
        elif o["kind"] == "survive":
            bits.append("❤ survive %d/%d%s" % (o.get("elapsed", 0), o["ticks"],
                                               " ✓" if o["done"] else ""))
        elif o["kind"] == "treasure":
            bits.append("🎯 destination (%d,%d)%s · 🗝 optional secret cache" % (
                o["x"], o["y"], " ✓" if o["done"] else ""))
    return "; ".join(bits), done, total


def treasure_medal(steps, speed_goal, cache_found):
    """Return the best treasure-run medal earned by this finished run."""
    try:
        steps = max(0, int(steps))
        speed_goal = max(1, int(speed_goal))
    except (TypeError, ValueError):
        raise ValueError("steps and speed goal must be integers")
    if steps <= speed_goal and cache_found:
        return "gold"
    if steps <= speed_goal:
        return "silver"
    return "bronze"


# ---- v5.13: gear — weapons, tools, and things to carry -----------------------
# Items are objects: a tile for a face, a kind for behavior, a price for
# the market. Heroes stack them, equip them, eat them, sell them.
ITEM_KINDS = ("weapon", "tool", "food", "trinket")
ITEM_TOOL_EFFECTS = ("none", "ward")  # ward: -1 hazard damage while equipped
ITEM_MAX_STACK = 99


def build_item(name, tile_id, kind="trinket", power=0, effect="none",
               stack=ITEM_MAX_STACK, price=0):
    """Validate questionnaire answers into an item dict. Raises ValueError."""
    name = str(name or "").strip()[:32] or "Odd thing"
    try:
        tile_id = int(tile_id)
    except (TypeError, ValueError):
        raise ValueError("item needs a tile")
    if kind not in ITEM_KINDS:
        raise ValueError(f"kind must be one of {', '.join(ITEM_KINDS)}")
    try:
        power = int(power)
    except (TypeError, ValueError):
        raise ValueError("power must be a number")
    power = max(0, min(99, power))
    if effect not in ITEM_TOOL_EFFECTS:
        raise ValueError(f"effect must be one of "
                         f"{', '.join(ITEM_TOOL_EFFECTS)}")
    try:
        stack = int(stack)
    except (TypeError, ValueError):
        raise ValueError("stack must be a number")
    stack = max(1, min(ITEM_MAX_STACK, stack))
    if kind in ("weapon", "tool"):
        stack = 1  # gear doesn't pile up; food and trinkets do
    try:
        price = int(price)
    except (TypeError, ValueError):
        raise ValueError("price must be a number")
    price = max(0, min(9999, price))
    return {"name": name, "tile_id": tile_id, "kind": kind, "power": power,
            "effect": effect, "stack": stack, "price": price}


# ---- v5.46: semantic painting -------------------------------------------------
# Paint MEANING (floor / wall / water) and the engine resolves the dungeon:
# base tile variants picked deterministically per cell, edges/corners/shadows
# derived from the 8-neighbourhood of tags at render time (art-independent —
# no variant tileset required), decoration sprinkled on floor interiors, and
# collision/hazard folded in automatically. The semantic grid is stored
# per-cell alongside tiles/collision so intent survives save/load and
# re-resolution (settings changes, automap) is deterministic.
SEM_TERRAINS = ("floor", "wall", "water")
# terrain -> (collision_blocked, hazard). Water is a hazard: it blocks the
# walker like a wall but is marked hazardous for future swim rules.
SEM_PHYSICS = {
    "floor": (False, False),
    "wall": (True, False),
    "water": (True, True),
}
# v5.46: auto-decor only ever uses human-named, non-solid decor tiles whose
# name reads as a small floor trimming — never a chest, sword, or throne.
# (Utumno's "r82 c03"-style names match nothing, so they stay out.)
SEM_DECOR_KEYWORDS = ("pebble", "flower", "rose", "lotus", "moss", "mushroom",
                      "tuft", "grass", "bone", "skull", "vine", "reed",
                      "shrub", "sprout", "fern", "bush")
# v5.46: 8-neighbourhood bitmask, clockwise from north.
SEM_N, SEM_NE, SEM_E, SEM_SE = 1, 2, 4, 8
SEM_S, SEM_SW, SEM_W, SEM_NW = 16, 32, 64, 128
SEM_DIRS = ((0, -1, SEM_N, "N"), (1, -1, SEM_NE, "NE"),
            (1, 0, SEM_E, "E"), (1, 1, SEM_SE, "SE"),
            (0, 1, SEM_S, "S"), (-1, 1, SEM_SW, "SW"),
            (-1, 0, SEM_W, "W"), (-1, -1, SEM_NW, "NW"))
SEM_ORTHO = ((0, -1, SEM_N, "N"), (1, 0, SEM_E, "E"),
             (0, 1, SEM_S, "S"), (-1, 0, SEM_W, "W"))


def sem_hash(x, y, seed):
    """v5.46: FNV-1a 32-bit over "seed:x,y" — the deterministic dice for
    variant/decor picks. Mirrored EXACTLY in editor.html (semHash); the
    client test asserts vector parity so previews match the server."""
    h = 2166136261
    for ch in "%s:%s,%s" % (seed, x, y):
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return h


def sem_valid_terrain(t):
    """v5.46: a tag is valid or it is nothing."""
    return t if t in SEM_TERRAINS else None


def _sem_at(sem_grid, x, y, w, h):
    if 0 <= x < w and 0 <= y < h:
        return sem_valid_terrain(sem_grid[y][x])
    return None  # off-map counts as "different" for every mask


def sem_edge_mask(sem_grid, x, y, w, h):
    """v5.46: 8-bit mask — bit set where the neighbour's tag differs from
    this cell's tag (off-map counts as different). Drives the edge/corner
    highlight overlay: beginners never place a corner tile by hand."""
    me = _sem_at(sem_grid, x, y, w, h)
    if me is None:
        return 0
    mask = 0
    for dx, dy, bit, _name in SEM_DIRS:
        if _sem_at(sem_grid, x + dx, y + dy, w, h) != me:
            mask |= bit
    return mask


def sem_wall_mask(sem_grid, x, y, w, h):
    """v5.46: 8-bit mask — bit set where the neighbour is tagged "wall".
    For floor/water cells this drives the shadow overlay; for wall cells
    the INVERSE (edge mask) drives the face highlight."""
    mask = 0
    for dx, dy, bit, _name in SEM_DIRS:
        if _sem_at(sem_grid, x + dx, y + dy, w, h) == "wall":
            mask |= bit
    return mask


def sem_shadow_sides(wall_mask):
    """v5.46: orthogonal sides ("N"/"E"/"S"/"W") where a wall neighbour
    throws a shadow onto this cell. Pure bit math — shared with the client."""
    return [name for _dx, _dy, bit, name in SEM_ORTHO if wall_mask & bit]


def sem_shadow_corners(wall_mask):
    """v5.46: inner corners — a diagonal wall neighbour whose two adjacent
    orthogonal neighbours are NOT wall (e.g. NE wall, N and E clear).
    Returns "NE"/"SE"/"SW"/"NW" names."""
    out = []
    diag = (("NE", SEM_NE, SEM_N, SEM_E), ("SE", SEM_SE, SEM_S, SEM_E),
            ("SW", SEM_SW, SEM_S, SEM_W), ("NW", SEM_NW, SEM_N, SEM_W))
    for name, dbit, ob1, ob2 in diag:
        if (wall_mask & dbit) and not (wall_mask & ob1) and not (wall_mask & ob2):
            out.append(name)
    return out


def sem_base_tile(terrain, x, y, pools, style, seed):
    """v5.46: the concrete tile id for a tagged cell — a deterministic pick
    from the terrain's pool so a floor never looks copy-pasted. style is
    "mixed" or a single tile id (the Advanced "which variant" control)."""
    pool = (pools or {}).get(terrain) or []
    if not pool:
        return None
    if isinstance(style, int) and style in pool:
        return style
    return pool[sem_hash(x, y, seed) % len(pool)]


def sem_decor_pick(sem_grid, x, y, w, h, density, decor_pool, seed):
    """v5.46: auto-decoration — floor INTERIOR cells only (all 8 neighbours
    floor), sprinkled at density% via an independent hash stream so decor
    never correlates with the base-tile variant. Returns a tile id or None."""
    if _sem_at(sem_grid, x, y, w, h) != "floor":
        return None
    if not decor_pool or density <= 0:
        return None
    for dx, dy, _bit, _name in SEM_DIRS:
        if _sem_at(sem_grid, x + dx, y + dy, w, h) != "floor":
            return None
    hh = sem_hash(x, y, "%s:decor" % (seed,))
    if hh % 100 >= max(0, min(100, density)):
        return None
    return decor_pool[hh % len(decor_pool)]


def sem_cell_physics(terrain):
    """v5.46: (collision_blocked, hazard) for a tag. Untagged -> walkable."""
    return SEM_PHYSICS.get(terrain, (False, False))


SEM_SETTINGS_DEFAULT = {
    "shadow_strength": 70,   # 0..100 — shadow overlay alpha
    "decor_density": 35,     # 0..100 — % of floor interiors sprinkled
    "auto_decor": True,
    "auto_edges": True,      # edge/corner highlight overlays
    "styles": {"floor": "mixed", "wall": "mixed", "water": "mixed"},
    "seed": 0,
}


def sanitize_semantic_settings(raw):
    """v5.46: hand-edited saves can't smuggle junk into the rule controls."""
    s = dict(SEM_SETTINGS_DEFAULT)
    # v5.46: the nested styles dict must be per-map — never mutate the
    # module default's dict through a shared reference.
    s["styles"] = dict(SEM_SETTINGS_DEFAULT["styles"])
    if not isinstance(raw, dict):
        return s
    try:
        s["shadow_strength"] = max(0, min(100, int(raw.get("shadow_strength", 70))))
    except (TypeError, ValueError):
        pass
    try:
        s["decor_density"] = max(0, min(100, int(raw.get("decor_density", 35))))
    except (TypeError, ValueError):
        pass
    s["auto_decor"] = bool(raw.get("auto_decor", True))
    s["auto_edges"] = bool(raw.get("auto_edges", True))
    styles = raw.get("styles")
    if isinstance(styles, dict):
        for t in SEM_TERRAINS:
            v = styles.get(t, "mixed")
            s["styles"][t] = v if (v == "mixed" or isinstance(v, int)) else "mixed"
    try:
        s["seed"] = int(raw.get("seed", 0))
    except (TypeError, ValueError):
        pass
    return s


def obj_is_auto_decor(cell):
    """v5.46: True when this object cell was sprinkled by the decor pass
    (as opposed to placed by the user) — only these are ever cleared."""
    try:
        return isinstance(cell, dict) and cell.get("auto_decor") is True
    except Exception:
        return False


def sem_plan_stroke(world, cells, terrain, pools, settings, natural_tile_fn):
    """v5.46: plan a semantic brush stroke — pure w.r.t. the world (reads
    grids, writes nothing). Returns [(x, y, layer, new_val)] covering tags,
    tiles, collision, hazard, and the decor refresh over the painted cells
    plus their 1-ring (painting a wall un-interiors its neighbours).
    terrain=None is meaning-erase: tag cleared, seed-natural tile restored,
    collision/hazard cleared."""
    w, h = world.width, world.height
    terrain = sem_valid_terrain(terrain)
    settings = sanitize_semantic_settings(settings)
    seed = settings.get("seed", 0)
    styles = settings.get("styles", {})
    decor_pool = (pools or {}).get("decor") or []
    density = settings.get("decor_density", 0) if settings.get("auto_decor") else 0

    # work on a scratch copy of the tag grid so multi-cell strokes see
    # each other's tags (one drag, one consistent resolution)
    tags = [row[:] for row in world.semantic_layer]
    pts = []
    for c in cells:
        try:
            x, y = int(c[0]), int(c[1])
        except (TypeError, ValueError, IndexError):
            continue
        if 0 <= x < w and 0 <= y < h:
            pts.append((x, y))
    if not pts:
        return []
    for x, y in pts:
        tags[y][x] = terrain

    changes = []
    for x, y in pts:
        if world.semantic_layer[y][x] != terrain:
            changes.append((x, y, "semantic", terrain))
        if terrain is None:
            tile = natural_tile_fn(x, y)
        else:
            tile = sem_base_tile(terrain, x, y, pools, styles.get(terrain), seed)
        if tile is not None and world.data[y][x] != tile:
            changes.append((x, y, "tiles", tile))
        blocked, hazard = sem_cell_physics(terrain)
        if world.collision_layer[y][x] != blocked:
            changes.append((x, y, "collision", blocked))
        if world.hazard_layer[y][x] != hazard:
            changes.append((x, y, "hazard", hazard))

    # decor refresh over the painted cells + 1-ring
    region = set()
    for x, y in pts:
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                nx, ny = x + dx, y + dy
                if 0 <= nx < w and 0 <= ny < h:
                    region.add((nx, ny))
    for x, y in sorted(region):
        cell = world.object_layer[y][x]
        if obj_is_auto_decor(cell):
            changes.append((x, y, "objects", None))
    for x, y in sorted(region):
        pick = sem_decor_pick(tags, x, y, w, h, density, decor_pool, seed)
        cell = world.object_layer[y][x]
        # v5.46: auto-decor cells are logically empty here — they were just
        # cleared above, so a re-sprinkle at the same spot must re-add them.
        if pick is not None and (cell is None or obj_is_auto_decor(cell)):
            # never clobber a user-placed object with a pebble
            changes.append((x, y, "objects",
                            make_obj_cell(pick, {"auto_decor": True})))
    return changes


def sem_plan_automap(world, pools, settings):
    """v5.46: whole-map re-resolution — every tagged cell re-resolves its
    tile/collision/hazard from current pools+settings, all auto-decor is
    cleared and re-sprinkled. Deterministic: same settings, same map.
    Returns [(x, y, layer, new_val)]."""
    w, h = world.width, world.height
    settings = sanitize_semantic_settings(settings)
    seed = settings.get("seed", 0)
    styles = settings.get("styles", {})
    decor_pool = (pools or {}).get("decor") or []
    density = settings.get("decor_density", 0) if settings.get("auto_decor") else 0
    tags = world.semantic_layer
    changes = []
    for y in range(h):
        for x in range(w):
            t = sem_valid_terrain(tags[y][x])
            if t is None:
                continue
            tile = sem_base_tile(t, x, y, pools, styles.get(t), seed)
            if tile is not None and world.data[y][x] != tile:
                changes.append((x, y, "tiles", tile))
            blocked, hazard = sem_cell_physics(t)
            if world.collision_layer[y][x] != blocked:
                changes.append((x, y, "collision", blocked))
            if world.hazard_layer[y][x] != hazard:
                changes.append((x, y, "hazard", hazard))
    for y in range(h):
        for x in range(w):
            if obj_is_auto_decor(world.object_layer[y][x]):
                changes.append((x, y, "objects", None))
    for y in range(h):
        for x in range(w):
            pick = sem_decor_pick(tags, x, y, w, h, density, decor_pool, seed)
            cell = world.object_layer[y][x]
            # v5.46: auto-decor cells are logically empty here — cleared
            # above, so the re-sprinkle must be able to re-add them.
            if pick is not None and (cell is None or obj_is_auto_decor(cell)):
                changes.append((x, y, "objects",
                                make_obj_cell(pick, {"auto_decor": True})))
    return changes


# v5.46: the logical-layer map — the Beginner face. Each conceptual layer
# the user sees maps onto the SAME physical grids underneath (two faces,
# same objects — never a forked data model).
LOGICAL_LAYERS = {
    "ground":  {"grids": ("tiles", "semantic"),
                "brushes": ("floor", "water", "erase-meaning"),
                "hint": "paint the ground — floor and water"},
    "walls":   {"grids": ("tiles", "semantic", "collision"),
                "brushes": ("wall", "erase-meaning"),
                "hint": "raise walls — they block walking by themselves"},
    "objects": {"grids": ("objects",),
                "brushes": ("object", "erase-object"),
                "hint": "furniture, loot, things that sit on the ground"},
    "routes":  {"grids": ("objects", "patrols"),
                "brushes": ("character", "patrol", "hero"),
                "hint": "who walks where — characters and their routes"},
    "fx":      {"grids": ("hazard", "collision"),
                "brushes": ("walk", "block", "hazard", "decor"),
                "hint": "danger zones and dressing — never polygons"},
}
