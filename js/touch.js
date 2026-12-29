/* ============================================================
   PROJECT TRITON — js/touch.js (TOUCH slice, v0.1.6)
   Pointer-Event gesture layer for touch devices. Desktop is
   untouched unless ?touch=1 is in the URL (mouse gestures then
   work for testing). The keyboard layer (main.js) stays frozen
   and untouched; this file MIRRORS it — every dispatch goes
   through Game.action(action), so the engine's state gating is
   the single source of truth for both input worlds.

   Gesture scheme (thresholds tunable in CONFIG) — v0.1.6: the
   whole viewport is the control surface while a game runs; any
   overlay screen open (menu/pause/settings/gameover/help/...)
   suspends gestures, and interactive elements keep their events:
     drag horizontally ... move: one piece column per displayed cell
     drag down .......... soft drop: one row per displayed cell
     fast flick down .... hard drop
     tap ................ rotate: left third of the board = CCW,
                          rest = CW
     button bar ......... DROP / HOLD / PAUSE, created only when this
                          layer is active — visible controls, no
                          guessing. (v0.1.9, director: CCW/CW retired —
                          tap zones already rotate; landscape docks the
                          bar into the dead left column, css-side.)

   One gesture pointer at a time (first wins, others ignored);
   the buttons are separate elements and answer to a second
   finger normally. Pointer capture keeps drags alive when the
   finger leaves the canvas mid-gesture.
   ============================================================ */
(function () {
  'use strict';

  var root = window.Triton;
  var C = root.CONFIG;
  var Game = root.Game;

  var canvas = document.getElementById('board-canvas');
  var playfield = document.getElementById('playfield');

  /* Activation: real touch hardware, or explicit ?touch=1 for
     desktop/mouse testing. Without either, this file installs
     NOTHING — zero listeners, zero DOM: no desktop regression. */
  function wanted() {
    if (/[?&]touch=1/.test(window.location.search)) { return true; }
    return (navigator.maxTouchPoints > 0) ||
           ('ontouchstart' in window);
  }

  if (!canvas || !playfield || !Game || !C || !wanted()) { return; }

  function now() {
    return (window.performance && performance.now) ?
           performance.now() : Date.now();
  }

  /* ── on-screen buttons (own elements, own handlers) ── */
  function makeButton(id, label, action) {
    var b = document.createElement('button');
    b.id = id;
    b.className = 'touch-btn';
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      e.stopPropagation();
      Game.action(action);   /* engine gates state; 'pause' toggles */
    }, false);
    bar.appendChild(b);
  }

  /* v0.1.5: one visible bar instead of hidden corner buttons —
     controls you can see, gestures you can keep using */
  playfield.classList.add('touch-on'); /* v0.1.9: css band/dock hooks */
  var bar = document.createElement('div');
  bar.id = 'touch-bar';
  playfield.appendChild(bar);

  /* v0.1.9 (director): CCW/CW retired — tap zones rotate; the bar keeps
     DROP / HOLD / PAUSE and reclaims play area below the board. */
  makeButton('touch-drop',  'DROP',  'hard_drop');
  makeButton('touch-hold',  'HOLD',  'hold');
  makeButton('touch-pause', 'PAUSE', 'pause');

  /* ── gesture state machine ──────────────────────── */
  var g = null;        /* active gesture — one at a time */
  var samples = [];    /* recent {t,y} pairs for flick velocity */
  var CELL_CSS = 30;  /* displayed cell WIDTH; measured per gesture */
  var CELL_Y = 30;    /* displayed cell HEIGHT; measured per gesture.
                         v0.1.10: landscape anamorphic stretch renders
                         cells wider than tall, so horizontal and
                         vertical gestures must scale independently. */

  function startGesture(e) {
    CELL_CSS = (canvas.clientWidth / C.COLS) || C.CELL;
    CELL_Y = (canvas.clientHeight / C.ROWS) || C.CELL;
    g = {
      pid: e.pointerId,
      x0: e.clientX, y0: e.clientY,
      lastX: e.clientX, lastY: e.clientY,
      t0: now(),
      accX: 0, accY: 0,
      moved: false
    };
    samples.length = 0;
    /* capture: drags survive the finger leaving the canvas */
    if (canvas.setPointerCapture) {
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    }
  }

  function onDown(e) {
    /* v0.1.6: whole-viewport gesture surface. Two hard gates:
       interactive elements keep their own events, and any open
       overlay screen suspends gestures — DOM truth, no engine
       state needed here. */
    if (e.target.closest &&
        e.target.closest('button,input,a,select,textarea,label,#touch-bar')) {
      return;
    }
    if (document.querySelector('.screen.active')) { return; }
    if (g) { return; }                    /* one gesture at a time */
    e.preventDefault();
    startGesture(e);
  }

  function onMove(e) {
    if (!g || e.pointerId !== g.pid) { return; }
    e.preventDefault();
    g.accX += e.clientX - g.lastX;
    g.accY += e.clientY - g.lastY;
    g.lastX = e.clientX;
    g.lastY = e.clientY;
    samples.push({ t: now(), y: e.clientY });
    if (samples.length > 8) { samples.shift(); }
    if (Math.abs(e.clientX - g.x0) + Math.abs(e.clientY - g.y0) >
        C.TOUCH_TAP_PX) {
      g.moved = true;
    }
    /* horizontal: one piece column per displayed cell dragged */
    while (g.accX >= CELL_CSS)  { Game.action('right');     g.accX -= CELL_CSS; }
    while (g.accX <= -CELL_CSS) { Game.action('left');      g.accX += CELL_CSS; }
    /* soft drop: one row per displayed cell dragged downward */
    while (g.accY >= CELL_Y)     { Game.action('soft_drop'); g.accY -= CELL_Y; }
    /* upward drag banks no motion */
    if (g.accY < 0) { g.accY = 0; }
  }

  function isTap() {
    return !g.moved && (now() - g.t0) <= C.TOUCH_TAP_MS;
  }

  function onUp(e) {
    if (!g || e.pointerId !== g.pid) { return; }
    e.preventDefault();

    if (isTap()) {
      /* tap → rotate; left third of the board = CCW, rest = CW */
      var rect = canvas.getBoundingClientRect();
      var rel = (e.clientX - rect.left) / (rect.width || 1);
      Game.action(rel < 0.34 ? 'rotate_ccw' : 'rotate_cw');
      g = null;
      return;
    }

    /* flick down → hard drop: velocity across the recent samples */
    var v = 0, dy = 0, dt = 0;
    if (samples.length >= 2) {
      var a = samples[0], b = samples[samples.length - 1];
      dy = b.y - a.y;
      dt = b.t - a.t;
      if (dt > 0) { v = dy / dt; }
    }
    if (dy > 0 && v >= C.TOUCH_FLICK_V &&
        (e.clientY - g.y0) >= C.TOUCH_FLICK_D) {
      Game.action('hard_drop');
    }
    g = null;
  }

  function onLost(e) {
    if (g && (!e || e.pointerId === g.pid)) { g = null; }
  }

  function init() {
    document.addEventListener('pointerdown', onDown, false);
    document.addEventListener('pointermove', onMove, false);
    document.addEventListener('pointerup', onUp, false);
    document.addEventListener('pointercancel', onLost, false);
    window.addEventListener('blur', function () { onLost(); }, false);
  }

  try {
    init();
  } catch (err) {
    var devlog = document.getElementById('devlog');
    if (devlog) {
      devlog.style.display = 'block';
      devlog.textContent = 'TOUCH INIT ERR ' +
        (err && err.message ? err.message : String(err));
    }
  }
})();
