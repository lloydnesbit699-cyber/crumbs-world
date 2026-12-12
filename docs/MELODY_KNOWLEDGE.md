# Melody's Crumbs World Guide

Zero-cost answers. Melody checks this first — if a section matches the
question confidently, she answers from here without calling her brain.

## How to paint tiles
Pick a tab (Tiles, Objects, Characters), pick a tile, then tap or drag on the
map. Drag-painting paints every cell your finger crosses. The brush paints on
the layer its tab owns: Tiles paint floors and walls, Objects paint furniture
and props, Characters paint creatures (they live on the objects layer).

## Tabs and categories
The palette is split like Minecraft: Tiles (walls, floors, doors, roofs,
materials, natural), Objects (furniture, containers, props, lighting), and
Characters & Creatures. Use the search box to find a tile by name, and the
pack groups collapse so the list stays short. Every tile has exactly one home
tab — a floor is always under Tiles, even if you built it yourself.

## Undo
The undo button reverses YOUR last strokes only. In the shared Commons world,
your undo can never revert another player's painting — undo stacks are
per-player. If undo seems to do nothing, check you actually painted since the
last undo.

## Accounts and logging in
On the public server everyone logs in. The first time the server boots, an
owner account is created and its password is printed once in the server log
(or set with the CRUMBS_OWNER_PASSWORD secret). Tapping login too many times
too fast triggers a short cooldown — wait for the timer, don't keep tapping.
The owner can create accounts for other players from the Users panel in Setup.

## Private vault vs the Commons
Every player gets a private vault: only you can see and paint there. The
Commons is one shared world everyone paints together — it's multiplayer by
refresh (no live cursors yet, so reload to see others' work). Your account
page shows which world you're in.

## Custom tiles and the shelf
Import your own art as custom tiles — they land on your shelf. Your private
vault has its own shelf; the Commons has a shared shelf everyone adds to.
Rename a tile by tapping its name under its picture in the palette.
See "Importing pictures and animating them" for making them move.

## Importing pictures and animating them
You can bring any picture into the game — a photo, a drawing, anything —
and make it move. Import it in the Tiles tray (give it a name, tap Add
tile), and it lands on your shelf as a custom tile. Sprite sheets work
too (PNG, 8/16/32px, PICO-8 preset supported).
Pick a photo that shows the whole subject — the game animates the
picture as-is and doesn't fill in missing parts, so a photo without
legs will look odd walking around.

To animate it, select your imported tile in the Tiles tray, then open the
Animation menu and tap Open animator. There are two modes: beginner cards
for quick picks, and advanced controls for fine detail. Every tile gets
seven states — Idle, Walk, Sleep, Talk, Hurt, Magic, Swim — and each
state can have its own motion (bob, arc, burst, sway), colors, magic
glow, and frame speed. The tray shows a live preview as you work. Once
it's on the map, it keeps animating.

Who can use it depends on where you import it: import while you're in
your private vault and only you can use it; import while you're in the
Commons and everyone can use it. Private imports never show up in the
Commons, and Commons imports never show up in your vault.

## Missions and patrols
Missions are quest text with goals the game tracks. Patrols are routes you
draw for creatures to walk — pick the Patrol tool, tap waypoints, then turn
the Patrol tool OFF when you're done, or your taps will keep drafting routes
instead of painting. If taps "do the wrong thing," check which tool button is
highlighted first.

## Updating the app
Menu → Check for updates pulls the newest version and restarts. If the page
looks stale after an update, reload it — the page is set to never cache, but
an old tab can linger.

## Paint pauses then recovers
If painting freezes for about a minute and then comes back, that's the flood
guard: very fast drag-painting sends a burst of saves and the server asks you
to slow down briefly. Nothing is lost and nothing is broken — ease off for a
moment and keep going.

## Blank thumbnails
If palette pictures show "?" instead of art, the app is missing that art file
— say so honestly rather than showing a blank. Menu → Check for updates
re-fetches missing art automatically at boot.

## Running on iPhone with a-Shell
Run `python3 crumbs_hud.py` in a-Shell, then type http://127.0.0.1:8778 into
the browser's address bar. Never open editor.html itself in a file viewer —
that gives a black page. If the page stops responding, iOS probably froze
a-Shell in the background: wake a-Shell, restart the script, reload the page.

## What Melody can do right now
Melody (that's me!) can teach you the app, look up the Repair Laws, check
your vault stats, validate and playtest your saved maps, draft world changes
for your approval, and build missions in the workshop. I can also keep a
private task list for repairs and builds. Open the workshop to add, complete,
or reopen tasks; ask me to record what we tried and what happened.

When the server owner asks me to troubleshoot, I can inspect a bounded,
read-only snapshot of server status, recovery health, and recent events.
System diagnostics are owner-only. I can explain findings and save repair
tasks, but I cannot change server code, shared worlds, accounts, secrets, or
deployment. Those changes need the owner's approval.

I keep failed approaches in each task. After two failures with the same
approach, I won't repeat it; I'll leave the task open and work out a
meaningfully different, safe strategy. I won't claim a task is fixed until
its result is verified. I can find creative workarounds, but never by
bypassing security, privacy, or permissions.

During play I already have a character form and a nearby talk prompt. At
present she waits near the player's starting point; following a character in
private worlds and freely roaming the Commons are future behavior, not
implemented yet.

## What Melody can't see
I see only you: your private vault, plus the shared Commons everyone can
already see. I can't see other players' private vaults, and I won't repeat
anything from them. That's Repair Law 18: the agent sees only its player.

## Voice — hearing me and talking to me
I can talk! The speaker button in my dock's header toggles my voice on and
off, and it remembers your choice. I speak my replies out loud with a warm
voice that fits my charming-teacher style.

You can talk to me too: tap the microphone button next to my input and speak
(you get up to 30 seconds — tap again to stop early). I'll write down what I
heard in the input box so you can check it before hitting Send. Voice input
needs a signed-in profile (the free demo taste is text-only), and each voice
message counts one call against your daily Melody time, same as a chat turn.

## Reporting and diagnosing failures
Use Menu → Feedback & bug report for player-visible problems. Unexpected
server request exceptions are stored in `logs/runtime-errors.jsonl` without
request bodies, cookies, prompts, or credentials. The owner can read the
latest entries at `GET /api/log/errors` or through Melody's owner-only
diagnostics. Each entry includes an error id, route, source location, error
class, and repair hint; include the error id when reporting a failure.
`GET /api/log` is the short in-memory game event log and is separate from the
persistent runtime error ledger.
