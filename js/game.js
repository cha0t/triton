/* PROJECT TRITON — js/game.js
 * Engine core: state machine, rAF loop, gravity + lock delay, 7-bag randomizer,
 * hold, ghost, glyph-cascade resolve, scoring, audio calls, and rendering of
 * #board-canvas ONLY (grid, active piece, ghost, particles, effect flash).
 * Loads after config.js, audio.js, board.js. ui.js calls Triton.Game.
 *
 * Public API:
 *   newGame() start() pause() resume() action(name)
 *   getScore() getLevel() getLines() getState() getQueue() getHold()
 *   getElapsed() getGhostAndPiece() setCallbacks(obj) destroy() init()
 *   Triton.Game.debug = { endGame(), addScore(n) }  — only when ?debug=1
 *
 * All timers are delta-based off rAF timestamps; pausing stops the loop and
 * resume() re-seeds the clock, so nothing accumulates while paused.
 */
(function () {
  'use strict';

  var root = window.Triton = window.Triton || {};

  /* ── contract shortcuts (all defined in config.js) ── */
  var C = root.CONFIG;
  var T = root.TETROMINOES;
  var SC = root.SPAWN_COL;
  var GL = root.GLYPHS;
  var GK = root.GLYPH_KEYS;
  var LS = root.LINE_SCORES;
  var SDP = root.SOFT_DROP_POINTS;
  var HDP = root.HARD_DROP_POINTS;
  var GT = root.GRAVITY_TABLE;
  var U = root.utils;

  var COLS = C.COLS, ROWS = C.ROWS, CELL = C.CELL;
  var TYPES = ['I', 'J', 'L', 'O', 'S', 'T', 'Z'];
  var KICKS = [[0, 0], [1, 0], [-1, 0], [0, -1], [2, 0], [-2, 0]]; // (dc, dr), tried in order

  /* ── state ── */
  var grid = null, piece = null, hold = null, holdUsed = false;
  var bag = [], queue = [];
  var score = 0, lines = 0, level = 1, state = 'idle';
  var callbacks = {};
  var canvas = null, ctx = null;
  var running = false, rafId = 0, lastTime = 0;
  var gravAcc = 0, lockTimer = 0, lockResets = 0, grounded = false;
  var cryoMs = 0;
  var elapsedMs = 0, lastSec = 0; /* run timer; counts ONLY while playing —
                                     pause stops the loop, resume re-seeds it */
  var particles = [];
  var flash = null; // {color, age}

  /* ── piece geometry ──────────────────────────────────── */

  // Rotate spawn matrix 90° CW `rot` times: m'[r][c] = m[N-1-c][r].
  function rotatedMatrix(type, rot) {
    var m = T[type].matrix, n = m.length, k, i, j, nm;
    for (k = 0; k < rot; k++) {
      nm = [];
      for (i = 0; i < n; i++) nm.push([]);
      for (i = 0; i < n; i++) {
        for (j = 0; j < n; j++) {
          nm[i][j] = m[n - 1 - j][i];
        }
      }
      m = nm;
    }
    return m;
  }

  // Grid cells occupied by piece {type, rot, r, c}.
  function cellsFor(p) {
    var m = rotatedMatrix(p.type, p.rot), n = m.length, out = [], i, j;
    for (i = 0; i < n; i++) {
      for (j = 0; j < n; j++) {
        if (m[i][j]) out.push({ r: p.r + i, c: p.c + j });
      }
    }
    return out;
  }

  function collidesAt(p) {
    return root.Board.collides(grid, cellsFor(p));
  }

  function canMoveDown() {
    if (!piece) return false;
    return !collidesAt({ type: piece.type, rot: piece.rot, r: piece.r + 1, c: piece.c, glyph: piece.glyph });
  }

  function ghostCells() {
    if (!piece) return [];
    var g = { type: piece.type, rot: piece.rot, r: piece.r, c: piece.c, glyph: piece.glyph };
    while (!collidesAt({ type: g.type, rot: g.rot, r: g.r + 1, c: g.c, glyph: g.glyph })) g.r++;
    return cellsFor(g);
  }

  /* ── randomizer ──────────────────────────────────────── */

  function refillBag() {
    var t = TYPES.slice(), i, j, tmp;
    for (i = t.length - 1; i > 0; i--) {
      j = U.rand(i + 1);
      tmp = t[i]; t[i] = t[j]; t[j] = tmp;
    }
    bag = t;
  }

  function makeDescriptor() {
    if (!bag.length) refillBag();
    var type = bag.pop();
    return {
      type: type,
      glyph: (Math.random() < C.NULL_CHANCE ? 'NULL' : U.choice(GK))
    };
  }

  function topUpQueue() {
    while (queue.length < C.NEXT_QUEUE) queue.push(makeDescriptor());
  }

  /* ── events ─────────────────────────────────────────── */

  function fire(name, data) {
    var cb = callbacks && callbacks[name];
    if (typeof cb === 'function') cb(data);
  }

  function sfx(name) {
    if (root.Audio && typeof root.Audio.sfx === 'function') root.Audio.sfx(name);
  }

  /* ── lifecycle ───────────────────────────────────────── */

  function gameOver() {
    if (state === 'over') return;
    state = 'over';
    stopSim();
    sfx('gameover');
    /* Contract (documented in ui.js): onGameOver fires BEFORE onState('over').
       The UI paints the game-over screen and gates the leaderboard entry box
       inside onState, using the score delivered here. Firing onState first
       made the screen show a stale/zero score and never offer entry —
       the v0.1.2 "game over shows 0" + "leaderboard dead" bug. */
    fire('onGameOver', score);
    fire('onState', state);
    render(); // paint the final board under the game-over overlay
  }

  function spawn() {
    topUpQueue();
    var d = queue.shift();
    piece = { type: d.type, rot: 0, r: 0, c: SC[d.type], glyph: d.glyph };
    holdUsed = false;
    lockTimer = 0; lockResets = 0; gravAcc = 0; grounded = false;
    topUpQueue();
    fire('onQueueChange', queue.slice());
    if (collidesAt(piece)) gameOver();
  }

  function newGame() {
    stopSim();
    grid = root.Board.createGrid();
    score = 0; lines = 0; level = 1;
    hold = null; holdUsed = false;
    bag = []; queue = [];
    particles = []; flash = null; cryoMs = 0;
    elapsedMs = 0; lastSec = 0;
    lockTimer = 0; lockResets = 0; gravAcc = 0; grounded = false;
    piece = null;
    state = 'idle';
    topUpQueue();
    spawn();
    fire('onState', state);
    fire('onScore', score);
    fire('onLevel', level);
    fire('onLines', lines);
    fire('onHoldChange', null);
    fire('onTime', 0);
    render();
  }

  function start() {
    if (state !== 'idle') return;
    state = 'playing';
    fire('onState', state);
    ensureSim();
  }

  function pause() {
    if (state !== 'playing') return;
    state = 'paused';
    stopSim();
    fire('onState', state);
  }

  function resume() {
    if (state !== 'paused') return;
    state = 'playing';
    fire('onState', state);
    ensureSim();
  }

  function destroy() {
    stopSim();
  }

  /* ── actions (edge-triggered; UI owns DAS/ARR repeat) ── */

  function noteMove() {
    // Called after a successful shift/rotate: recompute grounding; a
    // grounded move spends one lock-delay reset (capped), zeroing the timer.
    grounded = !canMoveDown();
    if (grounded && lockResets < C.MAX_LOCK_RESETS) {
      lockTimer = 0;
      lockResets++;
    }
  }

  function tryShift(dc) {
    if (!piece) return;
    if (collidesAt({ type: piece.type, rot: piece.rot, r: piece.r, c: piece.c + dc, glyph: piece.glyph })) return;
    piece.c += dc;
    noteMove();
    sfx('move');
  }

  function tryRotate(dir) {
    if (!piece) return;
    var target = (piece.rot + (dir > 0 ? 1 : 3)) % 4;
    var i, cand;
    for (i = 0; i < KICKS.length; i++) {
      cand = { type: piece.type, rot: target, r: piece.r + KICKS[i][1], c: piece.c + KICKS[i][0], glyph: piece.glyph };
      if (!collidesAt(cand)) {
        piece.rot = target;
        piece.r = cand.r;
        piece.c = cand.c;
        noteMove();
        sfx('rotate');
        return;
      }
    }
  }

  function softDrop() {
    if (!piece || !canMoveDown()) return;
    piece.r++;
    score += SDP;
    gravAcc = 0;
    fire('onScore', score);
  }

  function hardDrop() {
    if (!piece) return;
    var startR = piece.r;
    while (canMoveDown()) piece.r++;
    var dropped = piece.r - startR;
    if (dropped > 0) {
      score += dropped * HDP;
      fire('onScore', score);
    }
    lockPiece();
  }

  function doHold() {
    if (state !== 'playing' || !piece || holdUsed) return;
    var cur = { type: piece.type, glyph: piece.glyph };
    if (hold === null) {
      hold = cur;
      piece = null;
      spawn(); // pulls next from queue (fires onQueueChange; may gameOver)
    } else {
      var prev = hold;
      hold = cur;
      piece = { type: prev.type, rot: 0, r: 0, c: SC[prev.type], glyph: prev.glyph };
      lockTimer = 0; lockResets = 0; gravAcc = 0; grounded = false;
      if (collidesAt(piece)) gameOver();
    }
    holdUsed = true;
    fire('onHoldChange', hold);
  }

  function action(name) {
    if (name === 'pause') {
      if (state === 'playing') pause();
      else if (state === 'paused') resume();
      return;
    }
    if (state !== 'playing' || !piece) return;
    switch (name) {
      case 'left': tryShift(-1); break;
      case 'right': tryShift(1); break;
      case 'rotate_cw': tryRotate(1); break;
      case 'rotate_ccw': tryRotate(-1); break;
      case 'soft_drop': softDrop(); break;
      case 'hard_drop': hardDrop(); break;
      case 'hold': doHold(); break;
      default: break; // unknown actions: silent no-op
    }
  }

  /* ── lock + cascade resolve (SPEC order: glyphs first, then rows) ── */

  function lockPiece() {
    if (!piece) return;
    var cells = cellsFor(piece), i, cell, above = false;
    for (i = 0; i < cells.length; i++) {
      cell = cells[i];
      if (cell.r < 0) { above = true; continue; } // cell locked above the field
      if (cell.r < ROWS && cell.c >= 0 && cell.c < COLS) {
        grid[cell.r][cell.c] = { t: piece.type, glyph: piece.glyph };
      }
    }
    sfx('lock');
    piece = null;
    lockTimer = 0; lockResets = 0; grounded = false; gravAcc = 0;
    if (above) {
      // Lock-out (standard Tetris): part of the piece locked above row 0 —
      // the run ends here instead of leaving an orphan fragment in the grid.
      gameOver();
      return;
    }
    resolve();
    if (state !== 'over') spawn();
  }

  function resolve() {
    var cascade = 1, guard = 2 * C.MAX_CASCADE, i, comp, area, n, rows, newLevel;
    while (guard-- > 0) {
      var comps = root.Board.scanGlyphs(grid);
      if (comps.length) {
        for (i = 0; i < comps.length; i++) {
          comp = comps[i];
          area = root.Board.effectArea(grid, comp.glyph, comp.cells);
          n = root.Board.clearCells(grid, area.cells);
          /* v0.1.3: glyph bonus now scales with level like line clears —
             before, glyph income was flat and devalued as levels rose. */
          var gpts = GL[comp.glyph].bonus * n * level * cascade;
          score += gpts;
          fire('onScore', score);
          fire('onEffect', {
            glyph: comp.glyph,
            label: GL[comp.glyph].label,
            bonus: GL[comp.glyph].bonus,
            points: gpts,       /* actual award, level + cascade included */
            cascade: cascade,
            cellsCleared: n,
            cells: area.cells
          });
          sfx(GL[comp.glyph].sfx);
          if (comp.glyph === 'CRYO') cryoMs = C.CRYO_SLOW_MS;
          spawnParticles(area.cells, GL[comp.glyph].color);
          flash = { color: GL[comp.glyph].color, age: 0 };
        }
        root.Board.columnCollapse(grid);
        cascade++;
        continue;
      }
      rows = root.Board.fullRows(grid);
      if (rows.length) {
        root.Board.clearRows(grid, rows);
        lines += rows.length;
        /* Glyph clears + columnCollapse can complete 5+ rows at once —
           LINE_SCORES only defines 1..4. Unclamped, LS[5] is undefined and
           poisons the score with NaN (the "NA" bug: fires in long games,
           because it needs a near-full board and a glyph clear). 5+
           simultaneous rows score as a Tetris; explicit mega-clear values
           can be added to config in the gameplay pass. */
        var lpts = LS[U.clamp(rows.length, 1, LS.length - 1)] * level * cascade;
        score += lpts;
        fire('onScore', score);
        fire('onLines', lines);
        fire('onClear', { rows: rows.length, points: lpts, cascade: cascade });
        newLevel = 1 + Math.floor(lines / 10);
        if (newLevel > level) {
          level = newLevel;
          fire('onLevel', level);
          sfx('levelup');
        }
        sfx('clear');
        cascade++;
        continue;
      }
      break;
    }
  }

  /* ── simulation ──────────────────────────────────────── */

  function update(dt) {
    /* Run timer — accumulates only while playing. Pause is excluded by
       construction: the loop stops on pause(), resume() re-seeds the clock,
       so no catch-up dt ever lands here. onTime fires once per whole
       second for the HUD (idempotent UI; a missed tick is harmless). */
    if (state === 'playing') {
      elapsedMs += dt;
      var sec = Math.floor(elapsedMs / 1000);
      if (sec !== lastSec) { lastSec = sec; fire('onTime', sec); }
    }
    if (state !== 'playing' || !piece) return;
    var i, pt;

    if (cryoMs > 0) cryoMs = Math.max(0, cryoMs - dt);

    for (i = particles.length - 1; i >= 0; i--) {
      pt = particles[i];
      pt.x += pt.vx * dt / 1000;
      pt.y += pt.vy * dt / 1000;
      pt.life -= dt;
      if (pt.life <= 0) particles.splice(i, 1);
    }
    if (flash) {
      flash.age += dt;
      if (flash.age >= 150) flash = null;
    }

    grounded = !canMoveDown();
    if (grounded) {
      lockTimer += dt;
      if (lockTimer >= C.LOCK_DELAY) lockPiece();
      return;
    }
    lockTimer = 0;

    gravAcc += dt;
    var interval = GT[U.clamp(level - 1, 0, GT.length - 1)] * (cryoMs > 0 ? C.CRYO_SLOW_FACTOR : 1);
    while (gravAcc >= interval && state === 'playing' && piece) {
      gravAcc -= interval;
      if (canMoveDown()) piece.r++;
      else { grounded = true; break; }
    }
  }

  function loop(now) {
    var dt = now - lastTime;
    lastTime = now;
    if (!(dt >= 0)) dt = 0;   // first frame / clock guard
    if (dt > 100) dt = 100;   // tab was hidden: don't fast-forward
    update(dt);
    render();
    if (running) rafId = requestAnimationFrame(loop);
  }

  function ensureSim() {
    if (running) return;
    running = true;
    lastTime = (window.performance && performance.now) ? performance.now() : 0;
    rafId = requestAnimationFrame(loop);
  }

  function stopSim() {
    running = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  /* ── rendering (#board-canvas only) ──────────────────── */

  function resolveCanvas() {
    if (ctx) return true;
    var el = document.getElementById('board-canvas');
    if (!el || !el.getContext) return false;
    canvas = el;
    ctx = el.getContext('2d');
    return !!ctx;
  }

  function render() {
    if (!resolveCanvas()) return;
    var W = COLS * CELL, H = ROWS * CELL;
    var r, c, i, cell, x, y, pt;

    ctx.clearRect(0, 0, W, H);

    /* subtle grid lines */
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.06)';
    ctx.lineWidth = 1;
    for (r = 1; r < ROWS; r++) {
      ctx.beginPath();
      ctx.moveTo(0, r * CELL + 0.5);
      ctx.lineTo(W, r * CELL + 0.5);
      ctx.stroke();
    }
    for (c = 1; c < COLS; c++) {
      ctx.beginPath();
      ctx.moveTo(c * CELL + 0.5, 0);
      ctx.lineTo(c * CELL + 0.5, H);
      ctx.stroke();
    }

    /* locked cells: neon fill. v0.1.11 glyph identity grammar
       (director legibility round): glyphed cells render a dark plate
       + 2px piece-color edge + glyph-color core + glowing symbol, so
       glyph identity never fights the piece fill on the same pixels
       — the old tint wash mixed the two hues and glyphs were
       unidentifiable at a glance (director: VIRUS vs CRYO on mobile).
       The same grammar renders in the ghost, the falling piece and
       the ui.js previews — one identity across all four states.
       NULL cells keep the plain neon fill + inner border. */
    for (r = 0; r < ROWS; r++) {
      for (c = 0; c < COLS; c++) {
        cell = grid[r][c];
        if (!cell) continue;
        x = c * CELL; y = r * CELL;
        var g = GL[cell.glyph];
        var glyphed = g && g.symbol;
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = T[cell.t].color;
        ctx.fillRect(x, y, CELL, CELL);
        ctx.globalAlpha = 1;
        if (glyphed) {
          ctx.fillStyle = 'rgba(4,6,14,0.85)';
          ctx.fillRect(x + 2, y + 2, CELL - 4, CELL - 4);
          ctx.strokeStyle = T[cell.t].color;
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 2, y + 2, CELL - 4, CELL - 4);
          ctx.globalAlpha = 0.85;
          ctx.fillStyle = g.color;
          ctx.fillRect(x + 5, y + 5, CELL - 10, CELL - 10);
          ctx.globalAlpha = 1;
          ctx.font = '20px "Segoe UI", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#ffffff';
          ctx.shadowColor = g.color;
          ctx.shadowBlur = 10;
          ctx.fillText(g.symbol, x + CELL / 2, y + CELL / 2);
          ctx.shadowBlur = 0;
        } else {
          ctx.strokeStyle = T[cell.t].color;
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 1.5, y + 1.5, CELL - 3, CELL - 3);
        }
      }
    }

    /* ghost: landing preview. v0.1.3 (director): translucent FILL + solid
       2px border at CONFIG.GHOST_ALPHA (read LIVE every frame; the settings
       slider writes that value, no restart needed).
       v0.1.3.1 (director): glyphed pieces now carry their identity on the
       ghost as well — glyph-color tint + border + glowing symbol, all
       scaled by GHOST_ALPHA — so the landing preview shows the attributes
       that will lock in (a glyphed hard drop no longer reads as "gained
       attributes at spacebar"). NULL ghosts keep the piece-coded look.
       v0.1.11: glyphed ghosts switch to the plate grammar — dark plate +
       piece-color edge + glyph core + symbol, all scaled by ga — to
       match the locked/falling/preview identity. */
    if (piece) {
      var gc = ghostCells();
      var ga = U.clamp(Number(C.GHOST_ALPHA) || 0.55, 0.05, 1);
      var gg = GL[piece.glyph];
      var gglyphed = gg && gg.symbol;
      ctx.globalAlpha = ga * 0.35;
      ctx.fillStyle = T[piece.type].color;
      for (i = 0; i < gc.length; i++) {
        ctx.fillRect(gc[i].c * CELL + 2, gc[i].r * CELL + 2, CELL - 4, CELL - 4);
      }
      if (gglyphed) {
        ctx.globalAlpha = ga * 0.55;
        ctx.fillStyle = 'rgba(4,6,14,0.85)';
        for (i = 0; i < gc.length; i++) {
          ctx.fillRect(gc[i].c * CELL + 2, gc[i].r * CELL + 2, CELL - 4, CELL - 4);
        }
      }
      ctx.globalAlpha = ga;
      ctx.strokeStyle = T[piece.type].color;
      ctx.lineWidth = 2;
      for (i = 0; i < gc.length; i++) {
        ctx.strokeRect(gc[i].c * CELL + 1, gc[i].r * CELL + 1, CELL - 2, CELL - 2);
      }
      if (gglyphed) {
        ctx.globalAlpha = ga * 0.70;
        ctx.fillStyle = gg.color;
        for (i = 0; i < gc.length; i++) {
          ctx.fillRect(gc[i].c * CELL + 5, gc[i].r * CELL + 5, CELL - 10, CELL - 10);
        }
        ctx.globalAlpha = ga;
        ctx.font = '20px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = gg.color;
        ctx.shadowBlur = 10;
        for (i = 0; i < gc.length; i++) {
          ctx.fillText(gg.symbol, gc[i].c * CELL + CELL / 2, gc[i].r * CELL + CELL / 2);
        }
        ctx.shadowBlur = 0;
      }
      ctx.globalAlpha = 1;
    }

    /* active piece: full brightness + glow. Glyphed pieces carry the
       plate identity while FALLING too (v0.1.11) — what you saw in the
       NEXT preview is what lands in the grid. */
    if (piece) {
      var pc = cellsFor(piece);
      var pg = GL[piece.glyph];
      var pglyphed = pg && pg.symbol;
      ctx.fillStyle = T[piece.type].color;
      ctx.shadowColor = pglyphed ? pg.color : T[piece.type].color;
      ctx.shadowBlur = 12;
      for (i = 0; i < pc.length; i++) {
        ctx.fillRect(pc[i].c * CELL, pc[i].r * CELL, CELL, CELL);
      }
      ctx.shadowBlur = 0;
      if (pglyphed) {
        ctx.fillStyle = 'rgba(4,6,14,0.85)';
        for (i = 0; i < pc.length; i++) {
          ctx.fillRect(pc[i].c * CELL + 2, pc[i].r * CELL + 2, CELL - 4, CELL - 4);
        }
        ctx.strokeStyle = T[piece.type].color;
        ctx.lineWidth = 2;
        for (i = 0; i < pc.length; i++) {
          ctx.strokeRect(pc[i].c * CELL + 2, pc[i].r * CELL + 2, CELL - 4, CELL - 4);
        }
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = pg.color;
        for (i = 0; i < pc.length; i++) {
          ctx.fillRect(pc[i].c * CELL + 5, pc[i].r * CELL + 5, CELL - 10, CELL - 10);
        }
        ctx.globalAlpha = 1;
        ctx.font = '20px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = pg.color;
        ctx.shadowBlur = 10;
        for (i = 0; i < pc.length; i++) {
          ctx.fillText(pg.symbol, pc[i].c * CELL + CELL / 2, pc[i].r * CELL + CELL / 2);
        }
        ctx.shadowBlur = 0;
      }
    }

    /* effect flash: low-alpha glyph color overlay, ~150ms */
    if (flash && flash.age < 150) {
      ctx.globalAlpha = 0.15 * (1 - flash.age / 150);
      ctx.fillStyle = flash.color;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }

    /* particles: small glyph-colored squares fading out */
    for (i = 0; i < particles.length; i++) {
      pt = particles[i];
      ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
      ctx.fillStyle = pt.color;
      ctx.fillRect(pt.x - pt.size / 2, pt.y - pt.size / 2, pt.size, pt.size);
    }
    ctx.globalAlpha = 1;
  }

  function spawnParticles(cells, color) {
    var i, k, cx, cy, ang, spd, life;
    for (i = 0; i < cells.length; i++) {
      cx = cells[i].c * CELL + CELL / 2;
      cy = cells[i].r * CELL + CELL / 2;
      for (k = 0; k < 2; k++) {
        ang = Math.random() * Math.PI * 2;
        spd = 30 + Math.random() * 50;
        life = 400 + Math.random() * 200;
        particles.push({
          x: cx + (Math.random() * 8 - 4),
          y: cy + (Math.random() * 8 - 4),
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          life: life,
          maxLife: life,
          size: 3 + Math.random(),
          color: color
        });
      }
    }
  }

  /* ── public API ──────────────────────────────────────── */

  function getScore() { return score; }
  function getLevel() { return level; }
  function getLines() { return lines; }
  function getState() { return state; }
  function getElapsed() { return elapsedMs; } /* run time in ms, pauses excluded */
  function getQueue() { return queue.slice(); }
  function getHold() { return hold; }

  function getGhostAndPiece() {
    if (!piece) return null;
    return {
      ghost: ghostCells(),
      piece: { type: piece.type, glyph: piece.glyph, cells: cellsFor(piece) }
    };
  }

  function setCallbacks(obj) {
    if (!obj) return;
    var names = ['onState', 'onScore', 'onLevel', 'onLines', 'onTime', 'onClear',
                 'onQueueChange', 'onHoldChange', 'onEffect', 'onGameOver'];
    var i;
    for (i = 0; i < names.length; i++) {
      if (typeof obj[names[i]] === 'function') callbacks[names[i]] = obj[names[i]];
    }
  }

  function init() {
    var q = '';
    if (window.location) q = window.location.search || '';
    if (q.indexOf('debug=1') !== -1) {
      root.Game.debug = {
        endGame: function () {
          if (state === 'playing' || state === 'paused') gameOver();
        },
        addScore: function (n) {
          score += (n || 0);
          fire('onScore', score);
        }
      };
    }
  }

  root.Game = {
    newGame: newGame,
    start: start,
    pause: pause,
    resume: resume,
    action: action,
    getScore: getScore,
    getLevel: getLevel,
    getLines: getLines,
    getState: getState,
    getElapsed: getElapsed,
    getQueue: getQueue,
    getHold: getHold,
    getGhostAndPiece: getGhostAndPiece,
    setCallbacks: setCallbacks,
    destroy: destroy,
    init: init
  };

  /* boot: sane initial state so UI getters work before first interaction */
  newGame();
  init();
})();
