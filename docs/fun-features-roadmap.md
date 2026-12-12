# Crumbs World: Player Fun Features Roadmap

This roadmap focuses on what players do, discover, decide, and remember while
playing a map. It complements the existing creator roadmap: better creation
tools help builders make levels, while these features make those levels more
rewarding to play.

## Product principles

- Keep Crumbs World offline-first and playable without accounts or a cloud
  service.
- Make the first few minutes understandable: show one clear goal, useful
  controls, and feedback when an action matters.
- Reward curiosity and replay without making optional content mandatory.
- Make danger readable before it is punishing. A player should be able to learn
  why they took damage or lost.
- Prefer small systems that map creators can combine over a large campaign
  framework.
- Keep progress and rewards understandable, saveable, and recoverable.
- Design for touch first, then verify keyboard, mouse, and controller play.

## First vertical slice: Treasure Run

**Goal:** Give a player one short, satisfying map run with a reason to explore
and a reason to play again.

### Player experience

1. A mission names a visible destination and explains its reward.
2. The player can also discover one optional cache at a secret map location.
   The cache location is not shown in the objective HUD or player-facing
   mission state.
3. The HUD keeps the destination clear and gives a restrained clue as the
   player gets closer to the cache; it does not reveal exact coordinates.
4. Reaching the destination completes the run whether or not the cache was
   found.
5. A finish medal rewards completion, a better medal rewards finishing within
   the builder's step goal, and the top medal additionally requires finding
   the cache.
6. Replaying the mission shows the best medal and best finish time, while the
   current run starts fresh.

### Builder experience

- Choose a walkable goal and a separate cache location using the existing map
  picker.
- Optionally ask Melody to suggest either location.
- Set the step goal used for the speed medal.
- Run Melody's existing reachability playtest against both locations.
- See the best medal/time on the saved mission card.

### Acceptance checks

- The secret coordinates never appear in the play HUD, progress string, or
  player-facing mission-state response.
- The goal is required; the cache is optional and only affects the top medal.
- A cache can be discovered once per run and is reset on replay.
- Completion, speed, and discovery produce consistent medals on every device.
- A replay never downgrades the saved best medal or replaces a faster record
  with a slower one.
- A mission with an unreachable goal or cache fails the builder playtest.
- Existing mission types and old mission sidecars continue to load unchanged.

## Feature catalog

### 1. Secrets and exploration

- **Hidden caches:** map-authored optional rewards, announced through distance
  clues instead of a marker.
- **Secret rooms and shortcuts:** hidden doors, one-way discoveries, and
  alternate routes that rejoin the main path.
- **Environmental clues:** signs, NPC hints, landmarks, and matching visual
  details that let players reason out a secret rather than search randomly.
- **Discovery log:** a small local record of found secrets per map, with an
  optional spoiler-safe replay view.
- **Fairness tools for builders:** preview hidden content, check reachability,
  and confirm a secret has at least one clue.

### 2. Replayable missions and medals

- **Medal grades:** completion, speed, and optional discovery criteria, shown
  after a run and on the mission card.
- **Best-run records:** best medal and fastest completion per mission, saved
  with the map and kept separate from the current attempt.
- **Optional challenges:** finish without damage, collect a bonus item, avoid
  a hazard, or take an alternate route.
- **Mission variety:** treasure run, multi-stop delivery, gather-and-return,
  timed escape, survive-and-reach, and rescue missions using shared objective
  pieces.
- **Readable debrief:** show what the player did well and which optional
  objective remains, without making a failure screen feel punitive.

### 3. Critters with readable behavior

- **Distinct roles:** chasers pursue, guards protect a zone, skittish critters
  flee, and patrols follow routes.
- **Telegraphed danger:** visible patrol direction, warning animation/sound,
  and a short reaction window before a hit where the existing rules allow it.
- **Counterplay:** lure, distract, avoid, stun, or defeat a critter with a
  suitable tool; do not require combat on every map.
- **Builder controls:** role, territory, alert distance, speed, and reward,
  with a playtest view showing likely paths.
- **Accessibility:** color is never the only signal for a critter's intent.

### 4. Lightweight crafting and resource decisions

- **Small recipe set:** healing snack, simple key, light source, and a
  temporary hazard counter.
- **Clear affordances:** recipes appear only when the player has the required
  ingredients, with an explicit preview of what will be consumed and made.
- **Run-scale economy:** ingredients are placed in the map; crafting supports
  that run rather than requiring a grind across maps.
- **Balance safeguards:** recipes cannot consume equipped/unique gear by
  accident; confirm costly or irreversible choices.
- **Builder tools:** place ingredients, configure recipe availability, and
  test whether required ingredients can be reached.

### 5. NPC errands and small story moments

- **Short errands:** fetch, visit, deliver, and choose-one tasks that can be
  understood in one conversation.
- **Consequences:** a completed errand may open a shortcut, change shop stock,
  grant a clue, or alter a later greeting.
- **Map-local narrative:** names, a few lines, and simple state flags authored
  with the map; no online account or large dialogue engine required.
- **Player choice:** make outcomes clear before a meaningful choice, and avoid
  permanently blocking the main objective.
- **Creator preview:** test each dialogue branch and verify its consequence.

### 6. Better moment-to-moment feedback

- **Objective feedback:** immediate, brief confirmation for a waypoint,
  pickup, clue, medal condition, or mission change.
- **World affordances:** distinguish interactable NPCs, usable objects,
  hazards, and decorative objects through more than color.
- **Useful map hints:** let players inspect a nearby goal or route without
  replacing exploration with a full-screen walkthrough.
- **Sound and motion polish:** short, optional cues for discovery, success,
  danger, and failure, with reduced-motion and mute options.
- **Controller and touch parity:** every essential action reachable without
  hover or a tiny target.

### 7. Optional map challenges and local social play

- **Daily-style challenge seeds:** a repeatable seed and ruleset generated
  locally, with no service dependency.
- **Ghost comparison:** replay a local best route or a builder's demonstration
  route; never move or compete against another live player's data.
- **Shareable challenge bundles:** package map, rules, mission, and a
  versioned seed so friends can play the same challenge.
- **Classroom/pass-the-device mode:** optional turn-taking and a local score
  board with a reset/clear control.
- These are later features; no accounts, telemetry, or public leaderboard are
  prerequisites.

### 8. Comfort, accessibility, and fair difficulty

- **Difficulty presets:** tune hazards, time pressure, hint strength, and
  resource availability separately instead of scaling damage alone.
- **Assist options:** optional extra health, slower hazards, additional hints,
  or no timer; show when an option changes medal eligibility.
- **Readable UI:** scalable text, high contrast, non-color indicators,
  consistent focus order, and screen-reader labels for mission state.
- **Forgiving controls:** undo accidental menu actions, pause cleanly, and
  make save/retry behavior predictable.
- **Short sessions:** support a satisfying objective that can be completed in
  a few minutes and resume longer runs safely.

## Delivery sequence

### Phase 1 — Treasure Run foundation

Implement the first vertical slice above: hidden optional cache, goal, step
goal, reachability checks, medals, saved best record, player HUD, and a focused
playtest. Keep it compatible with existing sidecars and mission types.

### Phase 2 — Make discovery fair and reusable

Add clue bands, clue pacing, builder secret preview, more than one optional
secret, and discovery logging. Add reusable optional objectives to existing
mission templates and make spoiler visibility explicit.

### Phase 3 — Add replay variety

Add medal criteria and mission templates for delivery, escape, rescue, and
gather-and-return. Add end-of-run summaries and builder test cases. Avoid
introducing a campaign/save migration until map-local records prove useful.

### Phase 4 — Critter decisions

Extend patrols with a small set of distinct, readable behaviors and clear
counterplay. Add predictable deterministic tests for movement, range, damage,
and map bounds before adding more species.

### Phase 5 — NPC errands and crafting

Connect short errands to existing NPC, item, shop, and inventory systems.
Then add a small recipe catalog with preview, confirmation, and reachability
checks.

### Phase 6 — Polish and local sharing

Improve audio/visual feedback, accessibility, and controller parity; add
seeded local challenges and shareable challenge bundles only after the core
loop is enjoyable on phones and desktop.

## Out of scope for this roadmap

- Mandatory accounts, cloud saves, or public rankings. (Live multiplayer
  used to sit on this line too — v6.5 stage 1 shipped it as the open-world
  MMORPG map option: kind `mmorpg`, live presence + positions in the
  Commons. See the pre-launch MMORPG scope notes for the stages.)
- A large open-ended RPG campaign or a grind-based progression economy.
- Random punishment, hidden damage rules, or secrets that require pixel
  hunting with no clue.
- Monetization mechanics that gate basic play or pressure players with timers.

## How to validate fun

For each phase, playtest on a phone and desktop with a new player and a
returning player. Record time to understand the objective, time to first
reward, confusion points, mission completion/retry rates, and whether players
choose to explore or replay without being prompted. Use observations and
opt-in feedback; do not add tracking pixels or third-party analytics.
