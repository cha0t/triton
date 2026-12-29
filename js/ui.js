/* ============================================================
   PROJECT TRITON — js/ui.js (UI-LOGIC slice)
   Settings persistence, leaderboard, state-driven screens/HUD,
   next/hold canvas rendering, keybind editor, button wiring.
   Classic IIFE -> window.Triton.{Settings,Leaderboard,UI}.
   Contract: reacts to Triton.Game callbacks + getters only;
   never calls Game.action()/init()/destroy(); never touches
   #board-canvas. All rendering is idempotent, so out-of-order
   engine events (queue-change before idle, hold-change right
   before game over) are harmless repaints.
   ============================================================ */
(function () {
  'use strict';

  var root = window.Triton;

  var CONFIG           = root.CONFIG;
  var TETROMINOES      = root.TETROMINOES;
  var GLYPHS           = root.GLYPHS;
  var ACTIONS          = root.ACTIONS;
  var DEFAULT_KEYBINDS = root.DEFAULT_KEYBINDS;
  var STORAGE          = root.STORAGE;
  var utils            = root.utils;
  var Game             = root.Game;
  var Audio            = root.Audio; /* local alias; shadows window.Audio inside this IIFE only */

  var el = {};           /* DOM cache — every id cached once in init */
  var screenNodes = [];  /* the 6 overlay screens */
  var screenMap = {};    /* screen id -> cached node */
  var lastScore = 0;     /* set by onGameOver (fires before state 'over') */
  var kbButtons = {};    /* action -> live .kb-key button, rebuilt by renderKeybinds */
  var helpReturn = 'screen-menu'; /* help screen's BACK target: menu or pause */
  var settingsReturn = 'screen-menu'; /* settings screen's BACK target (v0.1.5) */
  var creditsReturn  = 'screen-menu'; /* credits screen's BACK target (v0.1.8) */

  /* ── 1. Settings ─────────────────────────────────────────── */

  var Settings = {
    master: true,  /* master OFF pushes 0 volumes (Audio has no master switch) */
    music: 0.7,
    sfx: 0.7,
    ghost: 0.55,   /* v0.1.3 landing-preview brightness, pushed to CONFIG.GHOST_ALPHA */

    load: function () {
      try {
        var raw = localStorage.getItem(STORAGE.settings);
        if (!raw) { return; }
        var parsed = JSON.parse(raw);
        if (typeof parsed.master === 'boolean') { this.master = parsed.master; }
        if (typeof parsed.music === 'number' && isFinite(parsed.music)) {
          this.music = utils.clamp(parsed.music, 0, 1);
        }
        if (typeof parsed.sfx === 'number' && isFinite(parsed.sfx)) {
          this.sfx = utils.clamp(parsed.sfx, 0, 1);
        }
        if (typeof parsed.ghost === 'number' && isFinite(parsed.ghost)) {
          this.ghost = utils.clamp(parsed.ghost,
                                   CONFIG.GHOST_ALPHA_MIN, CONFIG.GHOST_ALPHA_MAX);
        }
      } catch (e) { /* unavailable or corrupt -> keep defaults */ }
    },

    save: function () {
      try {
        localStorage.setItem(STORAGE.settings, JSON.stringify(this));
      } catch (e) { /* keep in-memory only */ }
    },

    /* Master OFF pauses the music element via volume 0; music is NOT
       auto-resumed here — the next PLAY flow restarts it. */
    apply: function () {
      if (!this.master) {
        Audio.setMusicVolume(0);
        Audio.setSfxVolume(0);
      } else {
        Audio.setMusicVolume(this.music);
        Audio.setSfxVolume(this.sfx);
      }
      /* engine reads CONFIG.GHOST_ALPHA live every frame — no restart */
      CONFIG.GHOST_ALPHA = utils.clamp(this.ghost,
                                       CONFIG.GHOST_ALPHA_MIN, CONFIG.GHOST_ALPHA_MAX);
    }
  };
  root.Settings = Settings;

  /* 1b. Play-background rotation (v0.1.9, director round 5): use ALL
     staged backgrounds — random start each game, then a new draw every
     CONFIG.BG_EVERY levels. Idle/menu reverts to the shipped default
     (pool index 0). CSS classes body.bg-N carry the images (style.css);
     index 0 = no class. Pure UI-seam work on the onLevel callback —
     zero engine involvement. */
  var bgBag = [];    /* remaining pool indices for this game */
  var bgStamp = 0;   /* last level that triggered a rotation */

  function bgShuffle() {
    var pool = CONFIG.BG_POOL || [CONFIG.BG_ASSET];
    var idx = [], i, j, t;
    for (i = 0; i < pool.length; i++) { idx.push(i); }
    for (i = idx.length - 1; i > 0; i--) {
      j = Math.floor(Math.random() * (i + 1));
      t = idx[i]; idx[i] = idx[j]; idx[j] = t;
    }
    return idx;
  }

  function bgApply(i) {
    var b = document.body;
    if (!b) { return; }
    var pool = CONFIG.BG_POOL || [CONFIG.BG_ASSET];
    for (var k = 1; k < pool.length; k++) { b.classList.remove('bg-' + k); }
    if (i > 0) { b.classList.add('bg-' + i); }
  }

  function bgStart() {          /* random start; PLAY / PLAY AGAIN */
    bgBag = bgShuffle();
    bgStamp = 0;
    bgApply(bgBag.pop());
  }

  function bgOnLevel(n) {       /* engine callback: rotate every 5 */
    if (!CONFIG.BG_POOL || CONFIG.BG_POOL.length < 2) { return; }
    if (n > 0 && n % (CONFIG.BG_EVERY || 5) === 0 && n !== bgStamp) {
      bgStamp = n;
      if (!bgBag.length) { bgBag = bgShuffle(); }
      bgApply(bgBag.pop());
    }
  }

  function bgReset() {          /* idle/menu: shipped default bg */
    bgBag = [];
    bgStamp = 0;
    bgApply(0);
  }

  /* ── 2. Leaderboard (API-stable for a future HTTP backend) ─ */

  // Storage is isolated behind all()/qualifies()/submit() so a later HTTP backend can replace it without changing the API.
  var Leaderboard = {
    MAX: 10,

    _read: function () {
      try {
        var raw = localStorage.getItem(STORAGE.scores);
        if (!raw) { return []; }
        var parsed = JSON.parse(raw);
        if (Object.prototype.toString.call(parsed) !== '[object Array]') { return []; }
        return parsed;
      } catch (e) {
        return [];
      }
    },

    _write: function (list) {
      try {
        localStorage.setItem(STORAGE.scores, JSON.stringify(list));
      } catch (e) { /* write failed -> next read falls back to [] */ }
    },

    all: function () {
      var list = this._read().slice();
      list.sort(function (a, b) {
        return (Number(b && b.score) || 0) - (Number(a && a.score) || 0);
      });
      return list;
    },

    qualifies: function (score) {
      if (!(score > 0)) { return false; }
      var list = this.all();
      if (list.length < this.MAX) { return true; }
      return score > list[this.MAX - 1].score;
    },

    submit: function (entry) {
      if (!entry) { return 0; }
      var list = this.all();
      var e = {
        name: String(entry.name).slice(0, 12),
        score: Number(entry.score) || 0,
        lines: Number(entry.lines) || 0,
        level: Number(entry.level) || 1,
        time: Number(entry.time) || 0,  /* run seconds; 0 = pre-v0.1.3 entry */
        date: new Date().toISOString().slice(0, 10)
      };
      list.push(e);
      list.sort(function (a, b) {
        return (Number(b && b.score) || 0) - (Number(a && a.score) || 0);
      });
      if (list.length > this.MAX) { list = list.slice(0, this.MAX); }
      var rank = 0;
      for (var i = 0; i < list.length; i++) {
        if (list[i] === e) { rank = i + 1; break; } /* by === identity, before any copying */
      }
      this._write(list);
      return rank;
    }
  };
  root.Leaderboard = Leaderboard;

  /* ── 3. UI ───────────────────────────────────────────────── */

  var UI = {
    init: init,
    keybinds: null,   /* live map action -> event.code; main.js reads this */
    rebinding: null   /* action currently being rebound, or null; main.js skips game input while set */
  };
  root.UI = UI;

  function cacheEls() {
    el.score     = document.getElementById('hud-score');
    el.level     = document.getElementById('hud-level');
    el.lines     = document.getElementById('hud-lines');
    el.time      = document.getElementById('hud-time');
    el.ticker    = document.getElementById('hud-ticker');
    el.fxLeft    = document.getElementById('fx-left');
    el.fxFlank   = document.getElementById('fx-flank');  /* v0.1.11 side-show overlay */
    el.sidePanel = document.getElementById('side-panel');

    el.screenMenu        = document.getElementById('screen-menu');
    el.screenSettings    = document.getElementById('screen-settings');
    el.screenLeaderboard = document.getElementById('screen-leaderboard');
    el.screenPause       = document.getElementById('screen-pause');
    el.screenGameOver    = document.getElementById('screen-gameover');
    el.screenHelp        = document.getElementById('screen-help');
    el.screenCredits     = document.getElementById('screen-credits');

    el.play        = document.getElementById('btn-play');
    el.settings    = document.getElementById('btn-settings');
    el.leaderboard = document.getElementById('btn-leaderboard');
    el.help        = document.getElementById('btn-help');

    el.optMaster     = document.getElementById('opt-master');
    el.optMusic      = document.getElementById('opt-music');
    el.optSfx        = document.getElementById('opt-sfx');
    el.optGhost      = document.getElementById('opt-ghost');
    el.fullscreen    = document.getElementById('btn-fullscreen');
    el.keybindList   = document.getElementById('keybind-list');
    el.resetKeybinds = document.getElementById('btn-reset-keybinds');
    el.settingsBack  = document.getElementById('btn-settings-back');

    el.lbRows  = document.getElementById('lb-rows');
    el.lbEmpty = document.getElementById('lb-empty');
    el.lbBack  = document.getElementById('btn-lb-back');

    el.resume    = document.getElementById('btn-resume');
    el.pauseHelp = document.getElementById('btn-pause-help');
    el.pauseSettings = document.getElementById('btn-pause-settings');
    el.quit      = document.getElementById('btn-quit');

    el.goScore = document.getElementById('go-score');
    el.goStats = document.getElementById('go-stats');
    el.goEntry = document.getElementById('go-entry');
    el.goName  = document.getElementById('go-name');
    el.submit  = document.getElementById('btn-submit');
    el.again   = document.getElementById('btn-again');
    el.gmMenu  = document.getElementById('btn-gm-menu');

    el.nextCanvas = document.getElementById('next-canvas');
    el.holdCanvas = document.getElementById('hold-canvas');

    el.helpBack     = document.getElementById('btn-help-back');
    el.helpKeybinds = document.getElementById('help-keybinds');

    el.credits      = document.getElementById('btn-credits');
    el.pauseCredits = document.getElementById('btn-pause-credits');
    el.creditsBack  = document.getElementById('btn-credits-back');

    screenMap = {
      'screen-menu':         el.screenMenu,
      'screen-settings':     el.screenSettings,
      'screen-leaderboard':  el.screenLeaderboard,
      'screen-pause':        el.screenPause,
      'screen-gameover':     el.screenGameOver,
      'screen-help':         el.screenHelp,
      'screen-credits':      el.screenCredits
    };
    screenNodes = [
      el.screenMenu, el.screenSettings, el.screenLeaderboard,
      el.screenPause, el.screenGameOver, el.screenHelp, el.screenCredits
    ];
  }

  /* null = all overlays hidden = gameplay visible */
  function showScreen(idOrNull) {
    for (var i = 0; i < screenNodes.length; i++) {
      if (screenNodes[i]) { screenNodes[i].classList.remove('active'); }
    }
    if (!idOrNull) { return; }
    var s = screenMap[idOrNull];
    if (s) { s.classList.add('active'); }
  }

  /* 74 -> "1:14"; 3674 -> "1:01:14" — input is whole SECONDS (v0.1.3) */
  function formatTime(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var r = s % 60;
    var ss = (r < 10 ? '0' : '') + r;
    return (h > 0 ? h + ':' + (m < 10 ? '0' : '') + m : String(m)) + ':' + ss;
  }

  function seedHud() {
    if (el.score) { el.score.textContent = utils.formatScore(Game.getScore()); }
    if (el.level) { el.level.textContent = Game.getLevel(); }
    if (el.lines) { el.lines.textContent = Game.getLines(); }
    if (el.time) { el.time.textContent = formatTime(Math.floor(Game.getElapsed() / 1000)); }
  }

  /* Mini renderer: spawn matrix (rot 0 — never rotated), 20px cells,
     centered in its (w,h) box; glyph symbol stamped into each filled cell. */
  function drawPieceInto(ctx, piece, x0, y0, w, h) {
    if (!piece || !piece.type || !TETROMINOES[piece.type]) { return; }
    var def = TETROMINOES[piece.type];
    var m = def.matrix;
    var minR = m.length, maxR = -1, minC = 99, maxC = -1;
    for (var r = 0; r < m.length; r++) {
      for (var c = 0; c < m[r].length; c++) {
        if (m[r][c]) {
          if (r < minR) { minR = r; }
          if (r > maxR) { maxR = r; }
          if (c < minC) { minC = c; }
          if (c > maxC) { maxC = c; }
        }
      }
    }
    if (maxR < 0) { return; }
    var cell = 22;  /* v0.1.11: +2px — bigger preview cells = readable glyph plates */
    var pieceW = (maxC - minC + 1) * cell;
    var pieceH = (maxR - minR + 1) * cell;
    var ox = x0 + (w - pieceW) / 2;
    var oy = y0 + (h - pieceH) / 2;
    for (var r2 = 0; r2 < m.length; r2++) {
      for (var c2 = 0; c2 < m[r2].length; c2++) {
        if (!m[r2][c2]) { continue; }
        var px = ox + (c2 - minC) * cell;
        var py = oy + (r2 - minR) * cell;
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = def.color;
        ctx.fillRect(px, py, cell, cell);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = def.color;
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 0.5, py + 0.5, cell - 1, cell - 1);
        var g = GLYPHS[piece.glyph];
        if (piece.glyph && piece.glyph !== 'NULL' && g && g.symbol) {
          /* v0.1.11 plate grammar (director legibility round), preview
             scale: dark plate + piece-color edge + glyph-color core +
             white glowing symbol. The old render stamped a glyph-
             colored symbol straight onto the piece fill — unreadable
             the moment glyph and piece hues met. Mirrors game.js. */
          ctx.fillStyle = 'rgba(4,6,14,0.85)';
          ctx.fillRect(px + 1, py + 1, cell - 2, cell - 2);
          ctx.strokeStyle = def.color;
          ctx.lineWidth = 2;
          ctx.strokeRect(px + 1, py + 1, cell - 2, cell - 2);
          ctx.globalAlpha = 0.85;
          ctx.fillStyle = g.color;
          ctx.fillRect(px + 4, py + 4, cell - 8, cell - 8);
          ctx.globalAlpha = 1;
          ctx.font = '14px Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#ffffff';
          ctx.shadowColor = g.color;
          ctx.shadowBlur = 8;
          ctx.fillText(g.symbol, px + cell / 2, py + cell / 2);
          ctx.shadowBlur = 0;
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  function renderNext() {
    if (!el.nextCanvas) { return; }
    var ctx = el.nextCanvas.getContext('2d');
    if (!ctx) { return; }
    ctx.clearRect(0, 0, 120, 252); /* 3 slots x 84px */
    var queue = Game.getQueue();
    var slots = Math.min(queue ? queue.length : 0, CONFIG.NEXT_QUEUE);
    for (var i = 0; i < slots; i++) {
      drawPieceInto(ctx, queue[i], 0, i * 84, 120, 84);
    }
    ctx.strokeStyle = 'rgba(0,240,255,0.15)';
    ctx.lineWidth = 1;
    for (var y = 84; y <= 168; y += 84) { /* separators between slots */
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(120, y + 0.5);
      ctx.stroke();
    }
  }

  function renderHold() {
    if (!el.holdCanvas) { return; }
    var ctx = el.holdCanvas.getContext('2d');
    if (!ctx) { return; }
    ctx.clearRect(0, 0, 120, 84);
    var p = Game.getHold();
    if (p) { drawPieceInto(ctx, p, 0, 0, 120, 84); }
  }

  function pushTicker(info) {
    if (!el.ticker || !info) { return; }
    var g = GLYPHS[info.glyph];
    /* engine v0.1.3 sends real awarded points (level + cascade included);
       fallback keeps old-payload tolerance */
    var pts = (info.points != null) ? info.points
              : (info.bonus * (info.cellsCleared || 1) * (info.cascade || 1));
    var line = info.label + ' +' + utils.formatScore(pts) +
               (info.cascade > 1 ? ' x' + info.cascade : '');
    var div = document.createElement('div');
    div.style.color = (g && g.color) || '#b0ff00';
    div.textContent = line;
    el.ticker.appendChild(div);
    while (el.ticker.childNodes.length > 4) {
      el.ticker.removeChild(el.ticker.firstChild);
    }
  }

  /* ── v0.1.3 FX: floating “damage numbers” in the left flank ────── */

  function spawnPopup(text, points, color, cascade) {
    if (!el.fxLeft) { return; }
    var div = document.createElement('div');
    div.className = 'fx-popup';
    div.style.color = color || '#00f0ff';
    div.textContent = text + '  +' + utils.formatScore(points || 0);
    if (cascade > 1) {
      var c = document.createElement('span');
      c.className = 'fx-cascade';
      c.textContent = 'CASCADE ×' + cascade;
      div.appendChild(c);
    }
    el.fxLeft.appendChild(div);
    while (el.fxLeft.childNodes.length > 6) {
      el.fxLeft.removeChild(el.fxLeft.firstChild);
    }
    div.addEventListener('animationend', function () {
      if (div.parentNode) { div.parentNode.removeChild(div); }
    });
  }

  /* void offsetWidth forces a style flush so rapid repeats restart it */
  function pulsePanel() {
    if (!el.sidePanel) { return; }
    el.sidePanel.classList.remove('cascade-pulse');
    void el.sidePanel.offsetWidth;
    el.sidePanel.classList.add('cascade-pulse');
  }

  function onClearFx(info) {
    if (!info) { return; }
    var label = ['SINGLE', 'DOUBLE', 'TRIPLE', 'TETRIS', 'TETRIS'][
      utils.clamp(info.rows, 1, 5) - 1
    ];
    spawnPopup(label, info.points, '#00f0ff', info.cascade);
    if (info.cascade > 1) { pulsePanel(); }
    /* v0.1.11: line-clear shake — triple = small, TETRIS+ = large */
    if ((info.rows || 0) >= 4) { shakeStage('lg'); }
    else if ((info.rows || 0) === 3) { shakeStage('sm'); }
  }

  function onEffectFx(info) {
    if (!info) { return; }
    var g = GLYPHS[info.glyph];
    spawnPopup(info.label, info.points, (g && g.color) || '#b0ff00', info.cascade);
    if (info.cascade > 1) { pulsePanel(); }
    /* v0.1.11 impact grading: VOLT/HEAT are the heavy detonations;
       chains escalate to large at cascade >= 3. Side-shows fire in
       the same seam, on every layout since v0.1.11.1. */
    shakeStage((info.glyph === 'VOLT' || info.glyph === 'HEAT' ||
                (info.cascade || 1) >= 3) ? 'lg' : 'sm');
    fxSpawn(info);
  }

  /* ── v0.1.11 impact feedback: screen shake + flank side-shows ──
     Director round 8. Two systems, both living on the onEffect/onClear
     seam (no new engine hooks — the callbacks already existed):
       shake — #stage (and only #stage) jitters via CSS keyframes
       (style.css). Overlay screens are #stage's siblings, so menus
       never shake. sm/lg graded by event class above.
       flank FX — glyph-themed side-shows painted into #fx-flank, a
       full-bleed absolutely-positioned canvas over #playfield:
       VOLT jagged arcs, HEAT rising embers, CRYO falling shards,
       VIRUS expanding blooms. Particles spawn at the board's left
       and right edges at the vertical position of the cleared cells
       and drift into the dead flank space the director wants spent.
       v0.1.11.1 (director ask): side-shows run on every layout —
       the landscape-phone gate is gone; ?fx=0 force-off is the
       escape hatch. The rAF loop runs only while particles are
       alive — zero idle cost on every layout. */

  var shakeTimer = null;

  function shakeStage(kind) {
    var stage = document.getElementById('stage');
    if (!stage) { return; }
    stage.classList.remove('shake-sm', 'shake-lg');
    void stage.offsetWidth; /* style flush: rapid repeats restart */
    stage.classList.add(kind === 'lg' ? 'shake-lg' : 'shake-sm');
    if (shakeTimer) { clearTimeout(shakeTimer); }
    shakeTimer = setTimeout(function () {
      stage.classList.remove('shake-sm', 'shake-lg');
      shakeTimer = null;
    }, 340);
  }

  var fxCtx = null;        /* #fx-flank 2d context, lazily prepared */
  var fxW = 0, fxH = 0;    /* canvas CSS size */
  var fxParts = [];        /* live particles */
  var fxRaf = 0, fxLast = 0;

  function fxFlankLive() {
    if (/(?:^|[?&])fx=0(?:&|$)/.test(window.location.search || '')) { return false; }
    return true; /* v0.1.11.1: side-shows on every layout, not just landscape */
  }

  /* resize check per burst: cheap (two client* reads) and self-healing
     after orientation changes */
  function fxPrepare() {
    if (!el.fxFlank) { return false; }
    var dpr = window.devicePixelRatio || 1;
    var w = el.fxFlank.clientWidth, h = el.fxFlank.clientHeight;
    if (w < 40 || h < 40) { return false; }
    if (!fxCtx || el.fxFlank.width !== Math.round(w * dpr) ||
        el.fxFlank.height !== Math.round(h * dpr)) {
      el.fxFlank.width = Math.round(w * dpr);
      el.fxFlank.height = Math.round(h * dpr);
      fxCtx = el.fxFlank.getContext('2d');
      fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    fxW = w; fxH = h;
    return !!fxCtx;
  }

  function fxSpawn(info) {
    if (!info || !fxFlankLive() || !fxPrepare()) { return; }
    var board = document.getElementById('board-canvas');
    if (!board) { return; }
    var fr = el.fxFlank.getBoundingClientRect();
    var br = board.getBoundingClientRect();
    /* vertical focus: cleared rows' mean height, else board middle */
    var cy = br.top - fr.top + br.height / 2;
    var cells = info.cells || [];
    if (cells.length) {
      var sum = 0, i0;
      for (i0 = 0; i0 < cells.length; i0++) { sum += cells[i0].r; }
      cy = br.top - fr.top +
           (sum / cells.length + 0.5) * (br.height / CONFIG.ROWS);
    }
    var xl = br.left - fr.left - 2;    /* just outside the board's left edge */
    var xr = br.right - fr.left + 2;   /* and right */
    var glyph = GLYPHS[info.glyph];
    var color = (glyph && glyph.color) || '#00f0ff';
    var i, dir, px0, py0, life;
    for (i = 0; i < 32; i++) {
      dir = (i % 2 === 0) ? -1 : 1;               /* even -> left flank */
      px0 = dir < 0 ? xl : xr;
      py0 = cy + (Math.random() - 0.5) * Math.min(120, br.height);
      if (info.glyph === 'VOLT') {                /* jagged arc streaks */
        life = 240 + Math.random() * 160;
        fxParts.push({ type: 'bolt', x: px0, y: py0,
          vx: dir * (240 + Math.random() * 260),
          vy: (Math.random() - 0.5) * 320,
          size: 1.5 + Math.random() * 1.5,
          life: life, max: life,
          color: (Math.random() < 0.5 ? '#ffffff' : color) });
      } else if (info.glyph === 'HEAT') {          /* rising embers */
        life = 800 + Math.random() * 700;
        fxParts.push({ type: 'ember', x: px0, y: py0,
          vx: dir * (30 + Math.random() * 80),
          vy: -(30 + Math.random() * 90),
          size: 1.5 + Math.random() * 2.5,
          life: life, max: life,
          color: (Math.random() < 0.35 ? '#ffd9a0' : color) });
      } else if (info.glyph === 'CRYO') {         /* falling frost shards */
        life = 900 + Math.random() * 700;
        fxParts.push({ type: 'shard', x: px0, y: py0,
          vx: dir * (25 + Math.random() * 70),
          vy: 15 + Math.random() * 45,
          size: 2.5 + Math.random() * 4,
          rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 3,
          life: life, max: life, color: color });
      } else {                                    /* VIRUS: spreading blooms */
        life = 600 + Math.random() * 500;
        fxParts.push({ type: 'bloom', x: px0, y: py0,
          vx: dir * (20 + Math.random() * 55),
          vy: (Math.random() - 0.5) * 40,
          size: 3 + Math.random() * 6,
          life: life, max: life, color: color });
      }
    }
    fxKick();
  }

  function fxFrame(now) {
    var dt = now - fxLast;
    fxLast = now;
    if (!(dt >= 0) || dt > 100) { dt = 16; }  /* clock guard, like game.js */
    var i, p, a, prog;
    fxCtx.clearRect(0, 0, fxW, fxH);
    for (i = fxParts.length - 1; i >= 0; i--) {
      p = fxParts[i];
      p.x += p.vx * dt / 1000;
      p.y += p.vy * dt / 1000;
      if (p.type === 'ember') { p.vy -= 40 * dt / 1000; }  /* buoyancy */
      if (p.type === 'shard') { p.rot += p.vr * dt / 1000; }
      p.life -= dt;
      if (p.life <= 0) { fxParts.splice(i, 1); }
    }
    for (i = 0; i < fxParts.length; i++) {
      p = fxParts[i];
      a = Math.max(0, p.life / p.max);
      prog = 1 - a;
      fxCtx.globalAlpha = a;
      fxCtx.shadowBlur = 8;
      fxCtx.shadowColor = p.color;
      if (p.type === 'bolt') {
        /* streak = short line against travel direction */
        fxCtx.strokeStyle = p.color;
        fxCtx.lineWidth = p.size;
        fxCtx.beginPath();
        fxCtx.moveTo(p.x, p.y);
        fxCtx.lineTo(p.x - p.vx * 0.045, p.y - p.vy * 0.045);
        fxCtx.stroke();
      } else if (p.type === 'ember') {
        fxCtx.fillStyle = p.color;
        fxCtx.beginPath();
        fxCtx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        fxCtx.fill();
      } else if (p.type === 'shard') {
        fxCtx.save();
        fxCtx.translate(p.x, p.y);
        fxCtx.rotate(p.rot);
        fxCtx.strokeStyle = p.color;
        fxCtx.lineWidth = 1.5;
        fxCtx.strokeRect(-p.size / 2, -p.size / 2, p.size, p.size);
        fxCtx.restore();
      } else {  /* bloom: ring expands and fades over a soft fill */
        fxCtx.strokeStyle = p.color;
        fxCtx.lineWidth = 1.5;
        fxCtx.beginPath();
        fxCtx.arc(p.x, p.y, p.size * (1 + prog * 2.2), 0, Math.PI * 2);
        fxCtx.stroke();
        fxCtx.globalAlpha = a * 0.30;
        fxCtx.fillStyle = p.color;
        fxCtx.beginPath();
        fxCtx.arc(p.x, p.y, p.size * (0.4 + prog * 1.2), 0, Math.PI * 2);
        fxCtx.fill();
      }
    }
    fxCtx.globalAlpha = 1;
    fxCtx.shadowBlur = 0;
    if (fxParts.length) {
      fxRaf = requestAnimationFrame(fxFrame);
    } else {
      fxRaf = 0;
      fxCtx.clearRect(0, 0, fxW, fxH);
    }
  }

  function fxKick() {
    if (fxRaf) { return; }
    fxLast = (window.performance && performance.now) ? performance.now() : 0;
    fxRaf = requestAnimationFrame(fxFrame);
  }

  function fxFlush() {  /* menu return: kill the show instantly */
    fxParts.length = 0;
    if (fxCtx) { fxCtx.clearRect(0, 0, fxW, fxH); }
  }

  function prepareGameOver() {
    if (el.goScore) { el.goScore.textContent = utils.formatScore(lastScore); }
    if (el.goStats) {
      el.goStats.textContent =
        'LINES ' + Game.getLines() +
        '  ·  LEVEL ' + Game.getLevel() +
        '  ·  TIME ' + formatTime(Math.floor(Game.getElapsed() / 1000));
    }
    if (el.goEntry && Leaderboard.qualifies(lastScore)) {
      el.goEntry.classList.remove('hidden');
      if (el.goName) {
        el.goName.value = '';
        try { el.goName.focus(); } catch (e) {}
      }
    } else if (el.goEntry) {
      el.goEntry.classList.add('hidden');
    }
  }

  function renderLeaderboard() {
    if (!el.lbRows) { return; }
    el.lbRows.innerHTML = '';
    var list = Leaderboard.all();
    if (!list.length) {
      if (el.lbEmpty) { el.lbEmpty.classList.remove('hidden'); }
      return;
    }
    if (el.lbEmpty) { el.lbEmpty.classList.add('hidden'); }
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      var tr = document.createElement('tr');
      var cells = [
        String(i + 1), e.name, utils.formatScore(e.score),
        String(e.lines), String(e.level),
        (e.time ? formatTime(e.time) : '--'),  /* pre-v0.1.3 rows: '--' */
        e.date
      ];
      for (var j = 0; j < cells.length; j++) {
        var td = document.createElement('td');
        td.textContent = cells[j];
        tr.appendChild(td);
      }
      el.lbRows.appendChild(tr);
    }
  }

  function syncSettingsControls() {
    if (el.optMaster) { el.optMaster.checked = Settings.master; }
    if (el.optMusic) { el.optMusic.value = String(Settings.music); }
    if (el.optSfx) { el.optSfx.value = String(Settings.sfx); }
    if (el.optGhost) { el.optGhost.value = String(Settings.ghost); }
  }

  /* ── Keybinds ────────────────────────────────────────────── */

  function defaultKeybinds() {
    var b = {};
    for (var i = 0; i < ACTIONS.length; i++) { b[ACTIONS[i]] = DEFAULT_KEYBINDS[ACTIONS[i]]; }
    return b;
  }

  function buildKeybinds() {
    var b = defaultKeybinds();
    try {
      var raw = localStorage.getItem(STORAGE.keybinds);
      if (raw) {
        var parsed = JSON.parse(raw);
        for (var i = 0; i < ACTIONS.length; i++) {
          var a = ACTIONS[i];
          if (parsed && typeof parsed[a] === 'string') { b[a] = parsed[a]; }
        }
      }
    } catch (e) { /* corrupt -> defaults */ }
    return b;
  }

  function saveKeybinds() {
    try {
      var bindObj = {};
      for (var i = 0; i < ACTIONS.length; i++) { bindObj[ACTIONS[i]] = UI.keybinds[ACTIONS[i]]; }
      localStorage.setItem(STORAGE.keybinds, JSON.stringify(bindObj));
    } catch (e) { /* storage unavailable */ }
  }

  function keyLabel(code) {
    if (code === 'ArrowLeft')  { return '\u2190'; }
    if (code === 'ArrowRight') { return '\u2192'; }
    if (code === 'ArrowUp')    { return '\u2191'; }
    if (code === 'ArrowDown')  { return '\u2193'; }
    if (code === 'Space')      { return 'SPACE'; }
    if (code === 'Escape')     { return 'ESC'; }
    if (code.indexOf('Key') === 0)   { return code.slice(3); }
    if (code.indexOf('Digit') === 0) { return code.slice(5); }
    return code;
  }

  function renderKeybinds() {
    if (!el.keybindList) { return; }
    el.keybindList.innerHTML = '';
    kbButtons = {};
    for (var i = 0; i < ACTIONS.length; i++) {
      var action = ACTIONS[i];
      var row = document.createElement('div');
      row.className = 'kb-row';

      var left = document.createElement('span');
      left.className = 'kb-action';
      left.textContent = action.replace(/_/g, ' ').toUpperCase();

      var right = document.createElement('button');
      right.type = 'button';
      right.className = 'kb-key';
      right.textContent = keyLabel(UI.keybinds[action]);
      (function (act) {
        right.addEventListener('click', function () { startListen(act); });
      })(action);

      row.appendChild(left);
      row.appendChild(right);
      el.keybindList.appendChild(row);
      kbButtons[action] = right;
    }
  }

  /* Help screen shows the SAME live keybinds — read-only, no rebind listening. */
  function renderHelpKeybinds() {
    if (!el.helpKeybinds) { return; }
    el.helpKeybinds.innerHTML = '';
    for (var i = 0; i < ACTIONS.length; i++) {
      var action = ACTIONS[i];
      var row = document.createElement('div');
      row.className = 'kb-row';

      var left = document.createElement('span');
      left.className = 'kb-action';
      left.textContent = action.replace(/_/g, ' ').toUpperCase();

      var right = document.createElement('span');
      right.className = 'kb-key';
      right.textContent = keyLabel(UI.keybinds[action]);

      row.appendChild(left);
      row.appendChild(right);
      el.helpKeybinds.appendChild(row);
    }
  }

  function startListen(action) {
    UI.rebinding = null;  /* silently cancel any in-flight listen first */
    renderKeybinds();     /* restores any button stuck on 'listening' */
    UI.rebinding = action;
    var b = kbButtons[action];
    if (b) {
      b.textContent = 'PRESS KEY\u2026';
      b.classList.add('listening');
    }
  }

  /* ── Wiring ──────────────────────────────────────────────── */

  function wireButtons() {
    if (el.play) {
      el.play.addEventListener('click', function () {
        Audio.init();
        bgStart();               /* v0.1.9: random start background */
        Game.start();
        if (Settings.master) { Audio.playMusic(); }
      });
    }
    if (el.settings) {
      el.settings.addEventListener('click', function () {
        settingsReturn = 'screen-menu';
        syncSettingsControls();
        showScreen('screen-settings');
      });
    }
    if (el.leaderboard) {
      el.leaderboard.addEventListener('click', function () {
        renderLeaderboard();
        showScreen('screen-leaderboard');
      });
    }
    if (el.help) {
      el.help.addEventListener('click', function () {
        helpReturn = 'screen-menu';
        renderHelpKeybinds();
        showScreen('screen-help');
      });
    }
    if (el.settingsBack) {
      el.settingsBack.addEventListener('click', function () { showScreen(settingsReturn); });
    }
    if (el.lbBack) {
      el.lbBack.addEventListener('click', function () { showScreen('screen-menu'); });
    }
    if (el.fullscreen) {
      el.fullscreen.addEventListener('click', function () {
        if (document.fullscreenElement) {
          if (document.exitFullscreen) { document.exitFullscreen(); }
        } else if (document.documentElement.requestFullscreen) {
          document.documentElement.requestFullscreen();
        }
      });
    }
    if (el.resetKeybinds) {
      el.resetKeybinds.addEventListener('click', function () {
        /* reset in place so any cached root.UI.keybinds reference stays live */
        var kb = UI.keybinds || (UI.keybinds = defaultKeybinds());
        for (var i = 0; i < ACTIONS.length; i++) { kb[ACTIONS[i]] = DEFAULT_KEYBINDS[ACTIONS[i]]; }
        saveKeybinds();
        renderKeybinds();
      });
    }
    if (el.optMaster) {
      el.optMaster.addEventListener('change', function () {
        Settings.master = el.optMaster.checked;
        Settings.save();
        Settings.apply(); /* master just turned OFF -> volume 0 pauses music */
      });
    }
    if (el.optMusic) {
      el.optMusic.addEventListener('input', function () {
        var v = parseFloat(el.optMusic.value);
        if (isNaN(v)) { v = 0.7; }
        Settings.music = utils.clamp(v, 0, 1);
        Settings.save();
        Settings.apply();
      });
    }
    if (el.optSfx) {
      el.optSfx.addEventListener('input', function () {
        var v = parseFloat(el.optSfx.value);
        if (isNaN(v)) { v = 0.7; }
        Settings.sfx = utils.clamp(v, 0, 1);
        Settings.save();
        Settings.apply();
      });
    }
    if (el.optGhost) {
      el.optGhost.addEventListener('input', function () {
        var v = parseFloat(el.optGhost.value);
        if (isNaN(v)) { v = 0.55; }
        Settings.ghost = utils.clamp(v, CONFIG.GHOST_ALPHA_MIN, CONFIG.GHOST_ALPHA_MAX);
        Settings.save();
        Settings.apply();  /* pushes into CONFIG.GHOST_ALPHA — live render */
      });
    }
    if (el.resume) {
      el.resume.addEventListener('click', function () { Game.resume(); });
    }
    if (el.pauseHelp) {
      el.pauseHelp.addEventListener('click', function () {
        helpReturn = 'screen-pause';
        renderHelpKeybinds();
        showScreen('screen-help');
      });
    }
    if (el.pauseSettings) {
      el.pauseSettings.addEventListener('click', function () {
        settingsReturn = 'screen-pause';
        syncSettingsControls();
        showScreen('screen-settings');
      });
    }
    if (el.helpBack) {
      el.helpBack.addEventListener('click', function () { showScreen(helpReturn); });
    }
    if (el.credits) {
      el.credits.addEventListener('click', function () {
        creditsReturn = 'screen-menu';
        showScreen('screen-credits');
      });
    }
    if (el.pauseCredits) {
      el.pauseCredits.addEventListener('click', function () {
        creditsReturn = 'screen-pause';
        showScreen('screen-credits');
      });
    }
    if (el.creditsBack) {
      el.creditsBack.addEventListener('click', function () { showScreen(creditsReturn); });
    }
    if (el.quit) {
      el.quit.addEventListener('click', function () {
        Game.newGame();   /* -> onState 'idle' paints the menu */
        Audio.stopMusic();
      });
    }
    if (el.again) {
      el.again.addEventListener('click', function () {
        Audio.init();
        bgStart();               /* v0.1.9: random start background */
        Game.newGame();
        Game.start();
        if (Settings.master) { Audio.playMusic(); }
      });
    }
    if (el.gmMenu) {
      el.gmMenu.addEventListener('click', function () {
        Game.newGame();
        Audio.stopMusic();
      });
    }
    if (el.submit) {
      el.submit.addEventListener('click', function () {
        var name = el.goName ? String(el.goName.value) : '';
        name = name.trim().slice(0, 12) || 'GHOST';
        Leaderboard.submit({
          name: name,
          score: Game.getScore(),
          lines: Game.getLines(),
          level: Game.getLevel(),
          time: Math.floor(Game.getElapsed() / 1000)
        });
        if (el.goEntry) { el.goEntry.classList.add('hidden'); }
        /* stay on gameover until AGAIN / MENU */
      });
    }

    /* Delegated SFX + audio unlock — ONE listener, walks up to the button */
    document.body.addEventListener('click', function (e) {
      var b = e.target;
      while (b && b !== document.body) {
        if (b.tagName === 'BUTTON') { break; }
        b = b.parentNode;
      }
      if (!b || b.tagName !== 'BUTTON') { return; }
      Audio.init();
      if (b.classList.contains('btn') || b.classList.contains('kb-key')) {
        var back = (b.id === 'btn-settings-back' || b.id === 'btn-lb-back' ||
                    b.id === 'btn-help-back' || b.id === 'btn-credits-back');
        Audio.sfx(back ? 'ui_back' : 'ui_click');
      }
    });

    /* Rebind capture listener — registered ONCE, capture phase, so it wins
       over game input; main.js also checks root.UI.rebinding. */
    document.addEventListener('keydown', function (e) {
      /* Escape on the help/credits overlays = BACK (v0.1.8 adds credits).
         Capture phase: this listener runs before main.js's bubble-phase
         listener; stopPropagation() keeps main.js from resuming the engine
         underneath the overlay (both are reachable from PAUSE — that
         resume-under-overlay was the hazard). */
      var overlayHelp    = el.screenHelp    && el.screenHelp.classList.contains('active');
      var overlayCredits = el.screenCredits && el.screenCredits.classList.contains('active');
      if (e.code === 'Escape' && !UI.rebinding && (overlayHelp || overlayCredits)) {
        e.preventDefault();
        e.stopPropagation();
        showScreen(overlayHelp ? helpReturn : creditsReturn);
        return;
      }
      if (!UI.rebinding) { return; }
      e.preventDefault();
      e.stopPropagation();
      var code = e.code;
      var action = UI.rebinding;
      UI.rebinding = null;
      if (code === 'Escape') {
        /* cancel, keep old bind */
      } else if (code) {
        /* CONFLICT RULE = SWAP: any other action holding the new code
           receives the code this action just vacated. */
        var oldCode = UI.keybinds[action];
        UI.keybinds[action] = code;
        for (var a in UI.keybinds) {
          if (a !== action && UI.keybinds[a] === code) {
            UI.keybinds[a] = oldCode;
          }
        }
        saveKeybinds();
      }
      renderKeybinds();
    }, true);
  }

  /* ── Init ────────────────────────────────────────────────── */

  function init() {
    cacheEls();
    Settings.load();
    Settings.apply();

    /* Engine callbacks — all 10 (v0.1.3 adds onTime, onClear). UI is
       state-driven: buttons only CALL the engine. */
    Game.setCallbacks({
      onState: function (state) {
        if (state === 'idle') {
          showScreen('screen-menu');
          bgReset();             /* v0.1.9: menu shows the default bg */
          if (el.ticker) { el.ticker.innerHTML = ''; }
          if (el.fxLeft) { el.fxLeft.innerHTML = ''; }
          fxFlush();  /* v0.1.11: no side-shows behind the menu */
          seedHud();
        } else if (state === 'playing') {
          showScreen(null);
        } else if (state === 'paused') {
          showScreen('screen-pause');
        } else if (state === 'over') {
          prepareGameOver();
          showScreen('screen-gameover');
        }
      },
      onScore: function (n) { if (el.score) { el.score.textContent = utils.formatScore(n); } },
      onLevel: function (n) {
        if (el.level) { el.level.textContent = n; }
        bgOnLevel(n);          /* v0.1.9: rotate bg every BG_EVERY levels */
      },
      onLines: function (n) { if (el.lines) { el.lines.textContent = n; } },
      onTime: function (sec) { if (el.time) { el.time.textContent = formatTime(sec); } },
      onClear: function (info) { onClearFx(info); },
      onQueueChange: function () { renderNext(); },
      onHoldChange: function () { renderHold(); },
      onEffect: function (info) { pushTicker(info); onEffectFx(info); },
      onGameOver: function (finalScore) { lastScore = finalScore; } /* fires before state 'over' */
    });

    /* Seed from getters — the engine self-booted before this file loaded. */
    seedHud();
    renderNext();
    renderHold();

    UI.keybinds = buildKeybinds();
    renderKeybinds();

    wireButtons();
    showScreen('screen-menu');
  }

  /* Boot — scripts sit at the end of <body>, the DOM is complete. */
  try {
    root.UI.init();
  } catch (err) {
    var devlog = document.getElementById('devlog');
    if (devlog) {
      devlog.style.display = 'block';
      devlog.textContent = 'UI INIT ERR ' + (err && err.message ? err.message : String(err));
    }
  }
})();
