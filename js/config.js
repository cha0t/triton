/* PROJECT TRITON — js/config.js
 * Namespace, constants, piece + glyph definitions, default keybinds.
 * This file is the shared contract between engine and UI modules.
 * Do not rename exported symbols; board.js, game.js, audio.js, ui.js
 * and index.html all depend on them.
 */
(function () {
  'use strict';
  var root = window.Triton = window.Triton || {};

  /* ── Board & timing ──────────────────────────────── */
  root.CONFIG = {
    COLS: 10,
    ROWS: 20,
    CELL: 30,               // logical px per cell; board canvas is 300x600
    NEXT_QUEUE: 3,          // pieces visible in the queue
    LOCK_DELAY: 500,        // ms resting on ground before lock
    MAX_LOCK_RESETS: 15,    // move/rotate resets before forced lock
    DAS: 170,               // key auto-repeat delay (ms, ui-side)
    ARR: 40,                // key auto-repeat rate (ms, ui-side)
    SOFT_DROP_INTERVAL: 40, // ms per soft-drop step

    /* touch gestures (js/touch.js, v0.1.4) — desktop unaffected */
    TOUCH_TAP_MS: 220,       // max press duration counting as a tap (rotate)
    TOUCH_TAP_PX: 12,        // max movement (px) counting as a tap
    TOUCH_FLICK_V: 0.8,      // min downward flick velocity for hard drop (px/ms)
    TOUCH_FLICK_D: 90,       // min downward flick travel for hard drop (px)
    GHOST_ALPHA: 0.55,       // landing-preview visibility, 0.05..1; settings slider
                            // (director 2026-12-21: default pops; slider for personal
                            // comfort/vision needs). Engine reads this LIVE every frame —
                            // changing it needs no restart. Color stays piece-coded.
    GHOST_ALPHA_MIN: 0.05,
    GHOST_ALPHA_MAX: 1.0,
    MAX_CASCADE: 5,         // glyph-chain safety cap
    GLYPH_TRIGGER_SIZE: 6,  // connected same-glyph cells needed to detonate.
                          // Deliberately >4 (max tetromino size) so a single piece can
                          // never self-fire: place TWO same-glyph pieces touching.
                          // (Was 4 + per-piece glyphs = every piece exploded on lock.
                          // Director-approved redesign 2026-12-20.)
    NULL_CHANCE: 0.70,      // director setting 2026-12-20: ~30% of pieces carry a glyph
    CRYO_SLOW_FACTOR: 2,    // gravity interval multiplier while slowed
    CRYO_SLOW_MS: 4000,     // slow-time duration after a CRYO shatter
    BG_ASSET: 'assets/img/bg.png',
    MUSIC_ASSET: 'assets/audio/bgm.mp3',

    /* v0.1.9 (director round 5): use ALL staged assets, not candidates on
       a shelf. Backgrounds rotate during play every BG_EVERY levels from
       BG_POOL (random start; ui.js toggles body.bg-N classes); bg.png
       stays the menu default. Music: random start track per game, next
       track plays when one ends — the single-track loop is retired
       (audio.js shuffle-bag). Sources for the 10 tracks stay in
       assets/audio/source/. */
    BG_EVERY: 5,
    BG_POOL: [
      'assets/img/bg.png',
      'assets/img/CP_BG_1_Image_dd94bd31e74955c9.jpeg',
      'assets/img/CP_BG_2_Image_dd94bd31e74955c9.jpeg',
      'assets/img/CP_BG_3_Image_dd94bd31e74955c9.jpeg'
    ],
    MUSIC_POOL: [
      'assets/audio/bgm.mp3',
      'assets/audio/alex-morgan-synthwave-arcade-retro-nights-573647.mp3',
      'assets/audio/arpmedia-synthwave-retro-80s-569468.mp3',
      'assets/audio/echoes_of_lumen-neon-synthwave-vibe-554114.mp3',
      'assets/audio/fassounds-crypto-dreams-gaming-synthwave-chill-technology-280693.mp3',
      'assets/audio/monume-synthwave-retro-80s-519247.mp3',
      'assets/audio/octosound-chill-synthwave-563935.mp3',
      'assets/audio/prettyjohn1-synthwave-526520.mp3',
      'assets/audio/the_mountain-midnight-synthwave-317752.mp3',
      'assets/audio/the_mountain-synthwave-138606.mp3',
      'assets/audio/zephiramusic-lofi-synthwave-588188.mp3'
    ]
  };

  // ms per gravity step by level (index = level-1); engine clamps to last
  root.GRAVITY_TABLE = [
    800, 720, 630, 550, 470, 380, 300, 220, 130, 100, 80, 80, 70, 70, 60
  ];

  /* ── Tetrominoes: spawn matrices; engine rotates 90° CW ── */
  root.TETROMINOES = {
    I: { color: '#00f0ff', matrix: [[0, 0, 0, 0], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]] },
    J: { color: '#4d5dff', matrix: [[1, 0, 0], [1, 1, 1], [0, 0, 0]] },
    L: { color: '#ff9f1c', matrix: [[0, 0, 1], [1, 1, 1], [0, 0, 0]] },
    O: { color: '#ffe600', matrix: [[1, 1], [1, 1]] },
    S: { color: '#00ff9d', matrix: [[0, 1, 1], [1, 1, 0], [0, 0, 0]] },
    T: { color: '#b44dff', matrix: [[0, 1, 0], [1, 1, 1], [0, 0, 0]] },
    Z: { color: '#ff3860', matrix: [[1, 1, 0], [0, 1, 1], [0, 0, 0]] }
  };

  root.SPAWN_COL = { I: 3, J: 3, L: 3, O: 4, S: 3, T: 3, Z: 3 }; // matrix left edge at spawn

  /* ── Glyphs: the twist ─────────────────────────────
   * ~30% of spawned pieces carry one elemental glyph (director 2026-12-20);
   * the rest are NULL (inert). A glyphed piece can never detonate alone —
   * a tetromino is at most 4 cells and the trigger is GLYPH_TRIGGER_SIZE (6):
   * place TWO same-glyph pieces touching to detonate. Connection uses the
   * 4-neighborhood; candy-crush chains over classic tetris bones.
   */
  /* v0.1.11 (director legibility round): glyph colors remapped OFF the
     piece palette. The old set sat inside piece-hue neighborhoods
     (VOLT #00f0ff == piece I, HEAT #ff5f1f ~ L/Z, CRYO #9fd8ff ~ I/J,
     VIRUS #a8ff00 ~ S/O), so at preview scale the old tint wash mixed
     with the piece fill and glyph identity collapsed — the director
     could not tell VIRUS from CRYO on mobile landscape. New slots:
     VOLT takes the free magenta #ff2bd6, HEAT deep fire #ff3d00,
     CRYO near-white ice #d6faff (lightness-gap from every saturated
     tile), VIRUS stays acid #b0ff00. Paired with the render plate
     grammar in game.js/ui.js. */
  root.GLYPHS = {
    VOLT:  { symbol: '\u26A1', color: '#ff2bd6', bonus: 150, label: 'VOLT SURGE',    sfx: 'effect_volt' },
    HEAT:  { symbol: '\u25B2', color: '#ff3d00', bonus: 100, label: 'HEAT MELTDOWN', sfx: 'effect_heat' },
    CRYO:  { symbol: '\u2744', color: '#d6faff', bonus: 50,  label: 'CRYO SHATTER',  sfx: 'effect_cryo' },
    VIRUS: { symbol: '\u2623', color: '#b0ff00', bonus: 125, label: 'VIRUS BLOOM',   sfx: 'effect_virus' },
    NULL:  { symbol: '',        color: null,      bonus: 0,   label: '',             sfx: null }
  };
  root.GLYPH_KEYS = ['VOLT', 'HEAT', 'CRYO', 'VIRUS'];

  /* ── Scoring ─────────────────────────────────────── */
  /* v0.1.3 rescale (director 2026-12-21): “people like damage numbers” — a
     level-10 Tetris now pays 80,000 and a glyph-heavy run lands in the
     millions. Glyph base bonuses stay per-cell; the ENGINE multiplies them
     by level (same scaling as line clears) — before, glyph income was flat
     and devalued as levels rose. Drop points are flavor, not income. */
  root.LINE_SCORES = [0, 1000, 3000, 5000, 8000]; // per clear-step, x level, x cascade
  root.SOFT_DROP_POINTS = 10;
  root.HARD_DROP_POINTS = 20;

  /* ── Actions & default keybinds (KeyboardEvent.code) ── */
  root.ACTIONS = ['left', 'right', 'rotate_cw', 'rotate_ccw', 'soft_drop', 'hard_drop', 'hold', 'pause'];
  root.DEFAULT_KEYBINDS = {
    left: 'ArrowLeft',
    right: 'ArrowRight',
    rotate_cw: 'ArrowUp',
    rotate_ccw: 'KeyZ',
    soft_drop: 'ArrowDown',
    hard_drop: 'Space',
    hold: 'KeyC',
    pause: 'Escape'
  };

  /* ── localStorage keys ───────────────────────────── */
  /* scores bumped to v2 at v0.1.3: the rescale (LINE_SCORES x10, glyph bonus
     x level) makes old-scale entries incomparable — mixed scales in one board
     would mislead. Old data stays on disk under 'triton.scores'. */
  root.STORAGE = { settings: 'triton.settings', keybinds: 'triton.keybinds', scores: 'triton.scores.v2' };

  /* ── tiny shared utils ───────────────────────────── */
  root.utils = {
    clamp: function (v, lo, hi) { return Math.max(lo, Math.min(hi, v)); },
    rand: function (n) { return Math.floor(Math.random() * n); },
    choice: function (arr) { return arr[Math.floor(Math.random() * arr.length)]; },
    formatScore: function (n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  };
})();
