/* ============================================================
   PROJECT TRITON — js/main.js (INPUT slice)
   Keyboard layer ONLY: key -> Triton.UI.keybinds -> Game.action.
   Owns DAS/ARR/soft-drop repeat; everything else (screens,
   buttons, audio unlock, music) belongs to ui.js.
   Edge-triggered actions: rotate_cw, rotate_ccw, hard_drop,
   hold, pause. Repeaters: left/right (DAS then ARR),
   soft_drop (steady interval, no DAS). Last-pressed movement
   key wins; a small hold-stack restores the previous key when
   the newer one is released first.
   ============================================================ */
(function () {
  'use strict';

  var root = window.Triton;
  var CONFIG = root.CONFIG;
  var Game = root.Game;
  var UI = root.UI;

  /* action -> repeat profile; absent = edge-triggered */
  var REPEATERS = {
    left: 'das',
    right: 'das',
    soft_drop: 'soft'
  };

  /* held key stack; last entry is the active one */
  var held = [];

  function isRepeatable(action) {
    return Object.prototype.hasOwnProperty.call(REPEATERS, action);
  }

  function actionForCode(code) {
    if (!UI || !UI.keybinds) { return null; }
    var kb = UI.keybinds;
    var actions = root.ACTIONS;
    for (var i = 0; i < actions.length; i++) {
      if (kb[actions[i]] === code) { return actions[i]; }
    }
    return null;
  }

  function isTypingTarget(t) {
    if (!t || !t.tagName) { return false; }
    var tag = t.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
           t.isContentEditable === true;
  }

  function onKeyDown(e) {
    if (!e || !e.code) { return; }
    /* UI's capture listener already eats keys during rebinding;
       this is the belt in case of listener-order surprises. */
    if (UI && UI.rebinding) { return; }
    if (isTypingTarget(e.target)) { return; }

    var action = actionForCode(e.code);
    if (!action) { return; }

    e.preventDefault();

    if (!isRepeatable(action)) {
      if (e.repeat) { return; }          /* edge-triggered only */
      Game.action(action);                 /* engine gates state ('pause' toggles) */
      return;
    }

    /* repeater: OS auto-repeat on the same code is ignored (rAF owns repeats) */
    for (var i = 0; i < held.length; i++) {
      if (held[i].code === e.code) { return; }
    }

    var now = (window.performance && performance.now) ?
              performance.now() : Date.now();
    held.push({
      action: action,
      code: e.code,
      since: now,      /* start of the current hold */
      last: now        /* last repeat tick */
    });
    Game.action(action);                  /* initial press fires immediately */
  }

  function onKeyUp(e) {
    if (!e || !e.code) { return; }
    for (var i = 0; i < held.length; i++) {
      if (held[i].code === e.code) {
        held.splice(i, 1);
        return;
      }
    }
  }

  function clearHeld() {
    held.length = 0;
  }

  function tick() {
    if (held.length && Game.getState() === 'playing') {
      var h = held[held.length - 1];
      var now = (window.performance && performance.now) ?
                performance.now() : Date.now();
      if (REPEATERS[h.action] === 'das') {
        if (now - h.since >= CONFIG.DAS && now - h.last >= CONFIG.ARR) {
          h.last = now;
          Game.action(h.action);
        }
      } else { /* soft_drop: steady interval, no DAS delay */
        if (now - h.last >= CONFIG.SOFT_DROP_INTERVAL) {
          h.last = now;
          Game.action(h.action);
        }
      }
    }
    requestAnimationFrame(tick);
  }

  function init() {
    document.addEventListener('keydown', onKeyDown, false);
    document.addEventListener('keyup', onKeyUp, false);
    window.addEventListener('blur', clearHeld);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { clearHeld(); }
    });
    requestAnimationFrame(tick);
  }

  try {
    init();
  } catch (err) {
    var devlog = document.getElementById('devlog');
    if (devlog) {
      devlog.style.display = 'block';
      devlog.textContent = 'MAIN INIT ERR ' +
        (err && err.message ? err.message : String(err));
    }
  }
})();
