/* PROJECT TRITON — js/audio.js
 * Triton.Audio: music element control + procedural WebAudio SFX synth.
 *
 * Contract (SPEC "Audio contract"):
 *   init()            — lazy AudioContext + wire the #bgm element; safe under
 *                       autoplay policies; UI calls it on the first gesture.
 *   playMusic() / stopMusic()
 *                       v0.1.9: playMusic() starts a RANDOM track from
 *                       CONFIG.MUSIC_POOL (fresh bag each game); when a
 *                       track ends, the next one plays — the single-track
 *                       loop is retired (director round 5). stopMusic()
 *                       pauses; the bag persists but each new game
 *                       reshuffles from scratch.
 *   setMusicVolume(v)  — 0..1 clamped; 0 pauses the music element.
 *   setSfxVolume(v)    — 0..1 clamped; 0 turns sfx() into a no-op.
 *   sfx(name)          — procedural synth; never throws when WebAudio or the
 *                       audio element is unavailable (degrades silently).
 *
 * Classic script: attaches to window.Triton (created by js/config.js).
 * No modules, no network, no DOM ids beyond #bgm.
 */
(function () {
  'use strict';
  if (!window.Triton) window.Triton = {};
  var root = window.Triton;

  var AC = window.AudioContext || window.webkitAudioContext || null;
  var ctx = null;        // lazily created AudioContext
  var master = null;     // sfx master gain node
  var noiseBuf = null;   // shared white-noise buffer
  var enabled = !!AC;    // flips false permanently if construction fails
  var musicVol = 0.7;    // mirrors Triton.Settings defaults
  var sfxVol = 0.7;
  var musicWanted = false;
  var bgm = null;        // #bgm element (lazily resolved)
  var wired = false;     // gesture listeners attached
  var endedWired = false; // 'ended' chain listener attached (v0.1.9)
  var playlist = null;    // CONFIG.MUSIC_POOL snapshot (lazy)
  var bag = [];          // remaining indices into the playlist (bag)
  var currentSrc = '';   // last applied track (no-immediate-repeat guard)

  function clamp01(v) {
    v = Number(v);
    if (!isFinite(v)) v = 0;
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  function getBgm() {
    if (!bgm && typeof document !== 'undefined' && document.getElementById) {
      bgm = document.getElementById('bgm') || null;
    }
    return bgm;
  }

  /* v0.1.9 rotation: shuffle-bag over CONFIG.MUSIC_POOL. */

  function getPlaylist() {
    if (!playlist) {
      var C = (window.Triton && window.Triton.CONFIG) || {};
      var pool = C.MUSIC_POOL;
      if (!pool || !pool.length) {
        pool = [C.MUSIC_ASSET || 'assets/audio/bgm.mp3'];
      }
      playlist = pool.slice();
    }
    return playlist;
  }

  /* Fisher-Yates. The bag pops from the END, so the element popped
     next is the last in the array — keep it different from currentSrc
     when the pool allows; no track repeats before the bag is spent. */
  function shuffledIndices() {
    var list = getPlaylist();
    var idx = [], i, j, t;
    for (i = 0; i < list.length; i++) { idx.push(i); }
    for (i = idx.length - 1; i > 0; i--) {
      j = Math.floor(Math.random() * (i + 1));
      t = idx[i]; idx[i] = idx[j]; idx[j] = t;
    }
    if (list.length > 1 && idx.length > 1 &&
        currentSrc === list[idx[idx.length - 1]]) {
      t = idx[0]; idx[0] = idx[idx.length - 1]; idx[idx.length - 1] = t;
    }
    return idx;
  }

  /* startSrc: fresh bag, random first track (each game starts fresh). */
  function startSrc() {
    bag = shuffledIndices();
    var list = getPlaylist();
    var i = bag.pop();
    if (list.length > 1 && currentSrc === list[i] && bag.length > 0) {
      var j2 = bag.pop();
      bag.push(i);
      i = j2;
    }
    currentSrc = list[i];
    return currentSrc;
  }

  /* nextSrc: advance within the running bag; reshuffle on exhaustion. */
  function nextSrc() {
    var list = getPlaylist();
    if (!bag.length) { bag = shuffledIndices(); }
    var i = bag.pop();
    if (list.length > 1 && currentSrc === list[i] && bag.length > 0) {
      var j2 = bag.pop();
      bag.push(i);
      i = j2;
    }
    currentSrc = list[i];
    return currentSrc;
  }

  function applySrc(src, andLoad) {
    var el = getBgm();
    if (!el) { return; }
    try { el.src = src; } catch (e) {}
    if (andLoad) { try { el.load(); } catch (e2) {} }
  }

  function ensureCtx() {
    if (!enabled) return null;
    if (!ctx) {
      try {
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = sfxVol;
        master.connect(ctx.destination);
      } catch (e) {
        enabled = false;
        ctx = null;
        master = null;
        return null;
      }
    }
    if (ctx.state === 'suspended') {
      try {
        var p = ctx.resume();
        if (p && p.catch) p.catch(function () {});
      } catch (e) { /* ignore */ }
    }
    return ctx;
  }

  /* ── synth primitives ────────────────────────────────── */

  // o: {type, f0, f1, dur, vol, delay, attack, slide}
  function tone(o) {
    var t0 = ctx.currentTime + (o.delay || 0);
    var dur = o.dur || 0.1;
    var vol = o.vol == null ? 0.25 : o.vol;
    var osc = ctx.createOscillator();
    var g = ctx.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(Math.max(1, o.f0 || 440), t0);
    if (o.f1 && o.f1 !== o.f0) {
      if (o.slide === 'lin') {
        osc.frequency.linearRampToValueAtTime(Math.max(1, o.f1), t0 + dur);
      } else {
        osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.f1), t0 + dur);
      }
    }
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + (o.attack || 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  function ensureNoise() {
    if (noiseBuf || !ctx) return noiseBuf;
    try {
      var len = Math.floor(ctx.sampleRate * 0.5);
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      var d = noiseBuf.getChannelData(0);
      for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch (e) { noiseBuf = null; }
    return noiseBuf;
  }

  // o: {filter, f, f1, q, dur, vol, delay}
  function noise(o) {
    var buf = ensureNoise();
    if (!buf) return;
    var dur = o.dur || 0.1;
    var t0 = ctx.currentTime + (o.delay || 0);
    var src = ctx.createBufferSource();
    src.buffer = buf;
    var f = ctx.createBiquadFilter();
    f.type = o.filter || 'lowpass';
    f.frequency.setValueAtTime(Math.max(1, o.f || 800), t0);
    if (o.f1) f.frequency.exponentialRampToValueAtTime(Math.max(1, o.f1), t0 + dur);
    if (o.q) f.Q.value = o.q;
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(o.vol == null ? 0.2 : o.vol, t0 + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f);
    f.connect(g);
    g.connect(master);
    src.start(t0);
    src.stop(t0 + dur + 0.03);
  }

  // low carrier with vibrato (frequency LFO) — grimy wobble
  // o: {type, f, depth, rate, dur, vol, delay}
  function wobble(o) {
    var t0 = ctx.currentTime + (o.delay || 0);
    var dur = o.dur || 0.4;
    var osc = ctx.createOscillator();
    var lfo = ctx.createOscillator();
    var lg = ctx.createGain();
    var g = ctx.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(Math.max(1, o.f || 100), t0);
    lfo.frequency.value = o.rate || 8;
    lg.gain.value = o.depth || 20;
    lfo.connect(lg);
    lg.connect(osc.frequency);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(o.vol == null ? 0.3 : o.vol, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(master);
    osc.start(t0);
    lfo.start(t0);
    osc.stop(t0 + dur + 0.03);
    lfo.stop(t0 + dur + 0.03);
  }

  /* ── sound recipes ──────────────────────────────────── */
  var sounds = {
    move: function () {
      tone({ type: 'triangle', f0: 230, f1: 175, dur: 0.05, vol: 0.18 });
    },
    rotate: function () {
      tone({ type: 'triangle', f0: 330, f1: 430, dur: 0.06, vol: 0.2 });
    },
    lock: function () {
      tone({ type: 'sine', f0: 170, f1: 60, dur: 0.1, vol: 0.5 });
      noise({ filter: 'lowpass', f: 320, dur: 0.07, vol: 0.22 });
    },
    clear: function () {
      var f = [523.25, 659.25, 783.99, 1046.5];
      for (var i = 0; i < f.length; i++) {
        tone({ type: 'triangle', f0: f[i], dur: 0.17, vol: 0.28, delay: i * 0.055 });
      }
      noise({ filter: 'highpass', f: 2200, dur: 0.25, vol: 0.08 });
    },
    levelup: function () {
      var f = [392, 523.25, 659.25, 783.99, 1046.5, 1318.5];
      for (var i = 0; i < f.length; i++) {
        tone({ type: 'triangle', f0: f[i], dur: 0.24, vol: 0.24, delay: i * 0.07 });
        tone({ type: 'square', f0: f[i] / 2, dur: 0.24, vol: 0.08, delay: i * 0.07 });
      }
      noise({ filter: 'highpass', f: 3600, dur: 0.5, vol: 0.1, delay: 0.25 });
    },
    effect_volt: function () {  // electric zap: fast down-sweep + snap
      tone({ type: 'sawtooth', f0: 1600, f1: 90, dur: 0.16, vol: 0.32 });
      tone({ type: 'square', f0: 2400, f1: 220, dur: 0.1, vol: 0.12 });
      noise({ filter: 'highpass', f: 2600, dur: 0.12, vol: 0.2 });
    },
    effect_heat: function () {  // buzzy warm blast: low saw + square + rumble
      tone({ type: 'sawtooth', f0: 110, f1: 55, dur: 0.32, vol: 0.36 });
      tone({ type: 'square', f0: 72, f1: 45, dur: 0.3, vol: 0.16 });
      noise({ filter: 'lowpass', f: 900, f1: 200, dur: 0.3, vol: 0.28 });
    },
    effect_cryo: function () {  // icy shimmer: detuned high sines, slow decay
      var f = [1568, 2093, 2637, 3136];
      for (var i = 0; i < f.length; i++) {
        tone({ type: 'sine', f0: f[i] * (1 + Math.random() * 0.008 - 0.004),
               dur: 0.55, vol: 0.12, delay: i * 0.03, attack: 0.04 });
      }
      noise({ filter: 'highpass', f: 6000, dur: 0.35, vol: 0.05 });
    },
    effect_virus: function () {  // grimy low wobble + dirty sub
      wobble({ type: 'sine', f: 110, depth: 45, rate: 9, dur: 0.42, vol: 0.4 });
      wobble({ type: 'sawtooth', f: 55, depth: 16, rate: 5, dur: 0.4, vol: 0.14 });
      noise({ filter: 'lowpass', f: 500, dur: 0.35, vol: 0.14 });
    },
    gameover: function () {
      var f = [440, 349.23, 261.63, 196];
      for (var i = 0; i < f.length; i++) {
        tone({ type: 'sawtooth', f0: f[i], f1: f[i] * 0.94, dur: 0.3, vol: 0.24, delay: i * 0.13 });
      }
      tone({ type: 'sine', f0: 65, f1: 38, dur: 0.9, vol: 0.3, delay: 0.1 });
    },
    ui_click: function () { tone({ type: 'square', f0: 660, dur: 0.035, vol: 0.15 }); },
    ui_back: function () { tone({ type: 'square', f0: 330, f1: 250, dur: 0.05, vol: 0.15 }); }
  };

  function sfx(name) {
    try {
      if (!enabled || sfxVol <= 0) return;        // master gate
      if (!ensureCtx() || ctx.state !== 'running') return;
      var fn = sounds[name];
      if (typeof fn === 'function') fn();
    } catch (e) { /* degrade silently */ }
  }

  /* ── music element (#bgm) ────────────────────────────── */

  function tryPlayBgm() {
    var el = getBgm();
    if (!el || musicVol <= 0) return;
    try { el.volume = musicVol; } catch (e2) {}
    try {
      var p = el.play();
      if (p && p.catch) {
        p.catch(function () { /* autoplay blocked: retried on next gesture */ });
      }
    } catch (e3) { /* ignore */ }
  }

  function onGesture() {
    // first user gesture: unlock AudioContext, retry music if wanted
    try { ensureCtx(); } catch (e) {}
    try {
      var el = getBgm();
      if (el && musicWanted && el.paused) tryPlayBgm();
    } catch (e2) { /* ignore */ }
  }

  function init() {
    try {
      ensureCtx();
      var el = getBgm();
      if (el) {
        try { el.volume = musicVol; } catch (e2) {}
        /* v0.1.9: looping is retired — the 'ended' chain advances the
           bag (director: play another track when one finishes) */
        try { el.loop = false; } catch (e3) {}
        if (!endedWired && el.addEventListener) {
          endedWired = true;
          el.addEventListener('ended', function () {
            try {
              if (musicWanted && musicVol > 0) {
                applySrc(nextSrc(), false);
                tryPlayBgm();
              }
            } catch (eE) { /* degrade silently */ }
          }, false);
        }
      }
      if (!wired && typeof document !== 'undefined' && document.addEventListener) {
        wired = true;
        document.addEventListener('pointerdown', onGesture, false);
        document.addEventListener('keydown', onGesture, false);
      }
    } catch (e) { /* degrade silently */ }
  }

  root.Audio = {
    init: init,
    playMusic: function () {
      try {
        musicWanted = true;
        var el = getBgm();
        if (!el) return;
        /* v0.1.9: fresh random start track each game. src is set even
           when volume is 0, so a mid-game volume-up resumes real audio
           instead of a stale element. */
        applySrc(startSrc(), false);
        if (musicVol <= 0) return;                // master gate
        try { el.load(); } catch (e2) {}         // SPEC: may need load() first
        tryPlayBgm();
      } catch (e) { /* degrade silently */ }
    },
    stopMusic: function () {
      try {
        musicWanted = false;
        var el = getBgm();
        if (el) el.pause();
      } catch (e) { /* degrade silently */ }
    },
    setMusicVolume: function (v) {
      try {
        musicVol = clamp01(v);
        var el = getBgm();
        if (!el) return;
        try { el.volume = musicVol; } catch (e2) {}
        if (musicVol <= 0) {
          try { el.pause(); } catch (e3) {}       // master gate: 0 = paused
        } else if (musicWanted && el.paused) {
          tryPlayBgm();
        }
      } catch (e) { /* degrade silently */ }
    },
    setSfxVolume: function (v) {
      try {
        sfxVol = clamp01(v);
        if (master) { try { master.gain.value = sfxVol; } catch (e2) {} }
      } catch (e) { /* degrade silently */ }
    },
    sfx: sfx
  };
})();
