# PROJECT TRITON トリトン

A neon-Tokyo take on Tetris: clear lines, chain glyph detonations,
ride the cascade. Pure HTML5 — no install, no build, no network.

## What is it

PROJECT TRITON is a single-screen falling-block game built on classic
Tetris rules, with a second layer bolted on: occasionally a spawned
piece carries a **glyph** — and a glyphed piece never detonates alone.
Lock **six or more** connected same-glyph cells (two same-glyph pieces
placed touching) and the combo detonates, clears, and cascades —
Tetris meets bomb-chain puzzle.

The HUD keeps score, level, lines, and a run timer (pausing does not
count toward it). The **HELP** screen — from the main menu or the pause
menu — explains scoring, glyph mechanics, and your current keybinds.
The landing preview's brightness has its own slider in Settings, and
big clears pop score numbers in the left flank of the playfield. A
**CREDITS** screen — from the menu and the pause menu — names the
crew and the music.

## Run

Double-click `index.html`. Works straight from `file://` in
Chrome, Edge, and Firefox.

- Everything runs locally; settings, keybinds, and the leaderboard
  live in `localStorage` (`triton.settings`, `triton.keybinds`,
  `triton.scores.v2`).
- Dev hook: append `?debug=1` to the URL to expose
  `Triton.Game.debug` (`endGame()`, `addScore(n)`) for testing.

## Controls

| Action | Default |
|---|---|
| Move left | ← |
| Move right | → |
| Rotate CW | ↑ |
| Rotate CCW | Z |
| Soft drop | ↓ |
| Hard drop | Space |
| Hold | C |
| Pause | Esc |

All keys are rebindable in **Settings**. If you bind a key that
already belongs to another action, the two **swap** — the old action
takes the key you just vacated. Press Esc to cancel a rebind or to
leave the HELP screen.

### Touch

On touch devices the whole screen is the control surface while a game
runs — your finger never has to stay on the board (append `?touch=1`
to the URL to force the layer on desktop and test with the mouse):

| Gesture | Action |
|---|---|
| Drag horizontally | Move — one column per cell dragged |
| Drag down | Soft drop |
| Fast flick down | Hard drop |
| Tap, left third of the screen | Rotate CCW |
| Tap, rest of the screen | Rotate CW |
| Button bar (DROP · HOLD · PAUSE) | Same as the keys |

The layout reflows automatically for portrait and landscape phones — the
board scales to fit and needs no zooming. In landscape the board renders
~25% wider than strictly square cells would allow (a classic mobile-Tetris
stretch, one CSS constant to tune), and overlay screens scroll when
taller than the viewport.

## The Glyph System

About **3 in 10** spawned pieces carry a random glyph; the rest are
inert NULL. A single glyphed piece can never fire — a tetromino is at
most 4 cells and the trigger is 6. **Place two same-glyph pieces
touching** and the effect fires; chains cascade up to 5 deep. Glyphed
cells are unmistakable at a glance (v0.1.11): each renders an identity
plate — dark backing, piece-colored edge, glyph-colored core, glowing
white symbol — identically on the falling piece, its ghost, locked
cells, and the NEXT/HOLD previews; no glyph hue comes close to any
piece color. Big detonations shake the screen, and themed
side-shows paint into the space beside the board on every layout
(VOLT arcs, HEAT embers, CRYO shards, VIRUS blooms).

| Glyph | Effect | Bonus |
|---|---|---|
| ⚡ VOLT | clears every row the cluster touches | 150 / cell |
| ▲ HEAT | melts a 3×3 area around the cluster | 100 / cell |
| ❄ CRYO | shatters the whole connected component, slows gravity ×2 for 4 s | 50 / cell |
| ☣ VIRUS | spreads one step to adjacent locked cells, then clears the infected zone | 125 / cell |

Lines score 1,000 / 3,000 / 5,000 / 8,000 (single → tetris), all
multiplied by your level and any cascade chain; glyph detonations
pay per cell × level × cascade. Column collapse after glyph
clears, row gravity after line clears.

## Roadmap

- Online leaderboard — the local `Triton.Leaderboard` API is already
  backend-shaped (`all() / qualifies() / submit()`), so a server swap
  touches one module, not the game.
- Original soundtrack and stage themes — the placeholder pool rotates
  in-game since v0.1.9 (11 tracks, random start, next track when one
  ends); commissioned tracks remain a later item.
- More glyph types and combo modifiers.
- iOS-safe audio — MP3 swap shipped in v0.1.6, device re-test pending
  (touch controls v0.1.4, mobile layout v0.1.5 + landscape rework
  v0.1.7 + landscape ergonomics v0.1.10).
- Tutorial level for this mode.
- A family of game modes built on this core — possibly 1v1.

## Credits

- Music: "Synthwave House Loop" by **Fupi** (OpenGameArt), CC0 —
  shipped as MP3 since v0.1.6 (OGG original removed 2026-12-22).
- Rotation pool (wired v0.1.9): the 10 catalog tracks at 112 kbps in
  `assets/audio/` join the legacy track in a shuffle — a random one
  starts each run, the next follows when one ends (originals in
  `assets/audio/source/`; the in-game CREDITS screen lists them).
- Background: four placeholder backgrounds rotate every 5 levels
  (random start; soft-blurred since v0.1.8).
- Code: Gleam & chaot.
