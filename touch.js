/*
 * Touch controls for phones and tablets.
 *
 * The game reads its input from one queue on the canvas (`canvas.__incariEvents`), filled by
 * `canvas.__incariSink`. This script feeds that same queue from touches, so the game's own UI,
 * chat, inventory and world all react exactly as they do to a mouse and keyboard. Nothing here
 * runs on desktop or laptop unless the screen is touched first (or the address asks for it with
 * `?touch=1` / `?touch=0`).
 *
 * Controls: a joystick on the left, buttons on the right (jump, sneak, sprint, inventory, chat)
 * and a small Esc button in the top-right corner. Look around by dragging on the play area.
 * The buttons are drawn on a small 2D canvas above the game canvas; menus, chat and inventory
 * are the game's own screens.
 */
(function () {
  "use strict";

  var canvas = document.getElementById("incari-canvas");
  if (!canvas) return;

  var params = new URLSearchParams(location.search);
  var forced = params.get("touch"); // "1" = always on, "0" = always off
  // Bridge used by the game's own Options button ("Touch Controls: ON/OFF").
  window.__incariNative = function () { return 1; };

  // ---- Low RAM Mode ---------------------------------------------------------
  // For Chromebooks and other computers with 4 GB of RAM. Saves the choice in
  // localStorage and accepts ?lowram=1 in the address. When on: at most 2
  // workers, 1x canvas pixels, a capped WebAssembly heap (boot.js 512 MB), no
  // single-file asset preload, and workers reuse the one compiled game module.
  var lowRamStored = null;
  try {
    lowRamStored = localStorage.getItem("incari.lowram");
  } catch (e) {}
  var lowRamParam = params.get("lowram");
  var lowRamOn = lowRamParam === "1" ? true : lowRamParam === "0" ? false : lowRamStored === "on";
  var lowRamAtLoad = lowRamOn;
  window.__incariLowRam = lowRamOn;
  function saveLowRam(on) {
    lowRamOn = !!on;
    window.__incariLowRam = lowRamOn;
    try {
      localStorage.setItem("incari.lowram", lowRamOn ? "on" : "off");
    } catch (e) {}
    console.log("[Incari] Low RAM Mode: " + (lowRamOn ? "ON" : "OFF") + " (reload to apply)");
  }
  if (lowRamOn) {
    installMemoryTracker();
    installMobileLimits();
  }

  // Vanilla-style button, drawn on its own small canvas above the game. It sits
  // in the top-left corner of menus (hidden while playing) and works with a
  // mouse, trackpad or finger.
  (function () {
    var btn = document.createElement("canvas");
    btn.id = "incari-lowram-ui";
    btn.style.cssText = "position:fixed;left:8px;top:8px;width:196px;height:40px;z-index:7;cursor:pointer;touch-action:manipulation;";
    var host = document.body || document.documentElement;
    host.appendChild(btn);
    var bctx = btn.getContext("2d");
    function draw() {
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      if (btn.width !== Math.round(196 * dpr) || btn.height !== Math.round(40 * dpr)) {
        btn.width = Math.round(196 * dpr);
        btn.height = Math.round(40 * dpr);
      }
      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bctx.clearRect(0, 0, 196, 40);
      // button body (Minecraft-style gray bevel with black border)
      bctx.fillStyle = "#000000";
      bctx.fillRect(0, 0, 196, 28);
      bctx.fillStyle = lowRamOn ? "#5f7f5f" : "#6f6f6f";
      bctx.fillRect(1, 1, 194, 26);
      bctx.fillStyle = lowRamOn ? "#9fc79f" : "#a8a8a8";
      bctx.fillRect(1, 1, 194, 2);
      bctx.fillStyle = lowRamOn ? "#34503a" : "#3f3f3f";
      bctx.fillRect(1, 25, 194, 2);
      bctx.font = '700 13px "Trebuchet MS", "Segoe UI", Arial, sans-serif';
      bctx.textAlign = "center";
      bctx.textBaseline = "middle";
      bctx.fillStyle = "#2b2b2b";
      bctx.fillText("Low RAM Mode: " + (lowRamOn ? "ON" : "OFF"), 100, 15);
      bctx.fillStyle = "#ffffff";
      bctx.fillText("Low RAM Mode: " + (lowRamOn ? "ON" : "OFF"), 99, 14);
      if (lowRamOn !== lowRamAtLoad) {
        bctx.font = '600 10px "Trebuchet MS", "Segoe UI", Arial, sans-serif';
        bctx.fillStyle = "#ffd75e";
        bctx.fillText("Reload to apply", 98, 35);
      }
    }
    function visible() {
      var playing = false;
      try {
        playing = document.pointerLockElement === canvas || !!(window.__incariTouch && window.__incariTouch.playing);
      } catch (e) {}
      return !playing && !document.hidden;
    }
    function flip(e) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      saveLowRam(!lowRamOn);
      draw();
    }
    btn.addEventListener("pointerdown", flip, { passive: false });
    btn.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); }, true);
    btn.addEventListener("touchstart", function (e) { e.preventDefault(); e.stopPropagation(); }, { passive: false });
    draw();
    setInterval(function () {
      var v = visible();
      var want = v ? "block" : "none";
      if (btn.style.display !== want) btn.style.display = want;
      if (v) draw();
    }, 250);
  })();

  if (forced === "0") return;

  var coarse = false;
  try {
    coarse = !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
  } catch (e) {}

  var storedControls = null;
  try {
    storedControls = localStorage.getItem("incari.touch.controls");
  } catch (e) {}
  // A saved Options choice wins after reload; `?touch=1` turns controls on when nothing is saved yet.
  var controlsOn = storedControls === null ? forced !== "0" : storedControls !== "off";

  var state = {
    active: false,
    controlsOn: controlsOn,
    simLocked: false, // pointer lock the game asked for, done in software (phones have no lock)
    playing: false,
    sneak: false,
    sprint: false,
    jump: false,
    touches: new Map(), // touch identifier -> { role, ... }
    joy: { id: null, kx: 0, ky: 0, nx: 0, ny: 0 },
    keys: { W: false, A: false, S: false, D: false },
    lastForwardUp: 0,
    lastTouch: 0,
    dirty: true,
    pressAt: {},
  };
  window.__incariTouch = state;

  // ---- canvas overlay -------------------------------------------------------
  var view = document.createElement("canvas");
  view.id = "incari-touch-ui";
  view.setAttribute("aria-hidden", "true");
  view.style.cssText =
    "position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:5;display:none;";
  document.body.insertBefore(view, document.body.firstChild);
  var ctx = view.getContext("2d");

  canvas.style.touchAction = "none";
  canvas.style.webkitTapHighlightColor = "transparent";

  // Reads the safe-area insets (notch, rounded corners, home indicator) from CSS env().
  var probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText =
    "position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
    "padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);";
  document.body.appendChild(probe);

  function num(v) {
    v = parseFloat(v);
    return isFinite(v) ? v : 0;
  }

  function safeInsets() {
    var cs = null;
    try {
      cs = window.getComputedStyle(probe);
    } catch (e) {}
    if (!cs) return { t: 0, r: 0, b: 0, l: 0 };
    return { t: num(cs.paddingTop), r: num(cs.paddingRight), b: num(cs.paddingBottom), l: num(cs.paddingLeft) };
  }

  // Layout is anchored to the part of the screen the player can really see: the visual viewport
  // (which shrinks when browser bars or the keyboard show), minus the safe-area insets and a
  // small edge margin. Everything is placed relative to those edges and kept fully inside.
  function layout() {
    var vv = window.visualViewport;
    var vw = vv && vv.width ? vv.width : window.innerWidth || 844;
    var vh = vv && vv.height ? vv.height : window.innerHeight || 390;
    var ox = vv && typeof vv.offsetLeft === "number" ? vv.offsetLeft : 0;
    var oy = vv && typeof vv.offsetTop === "number" ? vv.offsetTop : 0;
    var safe = safeInsets();
    var sl = Math.min(Math.max(0, safe.l), vw * 0.2), sr = Math.min(Math.max(0, safe.r), vw * 0.2);
    var st = Math.min(Math.max(0, safe.t), vh * 0.2), sb = Math.min(Math.max(0, safe.b), vh * 0.2);
    var m = 8;
    var x0 = sl + m, x1 = vw - sr - m, y0 = st + m, y1 = vh - sb - m;
    var uw = Math.max(120, x1 - x0), uh = Math.max(100, y1 - y0);
    var s = Math.max(0.7, Math.min(1.1, Math.min(uw / 764, uh / 346)));
    var smallR = 27 * s;
    var jump = { x: x1 - 16 - 38 * s, y: y1 - 16 - 38 * s, r: 38 * s };
    var colR = jump.x - 100 * s;
    var colL = jump.x - 184 * s;
    var rowB = y1 - 16 - smallR;
    var rowT = rowB - 67 * s;
    return {
      w: vw, h: vh, vw: vw, vh: vh, ox: ox, oy: oy, s: s,
      safe: { l: sl, r: sr, t: st, b: sb },
      joy: { x: x0 + 16 + 56 * s, y: y1 - 16 - 56 * s, r: 56 * s, knob: 23 * s, reach: 42 * s },
      jump: jump,
      sneak: { x: colR, y: rowB, r: smallR },
      sprint: { x: colR, y: rowT, r: smallR },
      inv: { x: colL, y: rowB, r: smallR },
      chat: { x: colL, y: rowT, r: smallR },
      esc: { x: x1 - 14 - 25 * s, y: y0 + 14 + 25 * s, r: 25 * s },
    };
  }
  var L = layout();
  state.layout = L;

  // ---- drawing --------------------------------------------------------------
  var C = {
    black: "#000000",
    base: "#6F6F6F",
    baseHover: "#8B8B8B",
    hi: "#A8A8A8",
    lo: "#3F3F3F",
    white: "#FFFFFF",
    shadow: "#2B2B2B",
    cyan: "#9BE9FF",
    toggled: "#7B8FA3",
    toggleHi: "#B9CADB",
    toggleLo: "#3B4753",
    label: "#FFFFFF",
  };

  function circle(x, y, r, fill, stroke, lw) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.lineWidth = lw || 2;
      ctx.strokeStyle = stroke;
      ctx.stroke();
    }
  }

  function ring(x, y, r, a0, a1, color, lw) {
    ctx.beginPath();
    ctx.arc(x, y, r, a0, a1);
    ctx.lineWidth = lw;
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  function label(text, x, y, size, color) {
    ctx.font = "700 " + Math.round(size) + 'px "Trebuchet MS", "Segoe UI", Arial, sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(0,0,0,0.75)";
    ctx.fillText(text, x + 1, y + 1);
    ctx.fillStyle = color || C.label;
    ctx.fillText(text, x, y);
  }

  function bevelButton(b, r, text, opts) {
    opts = opts || {};
    var down = !!opts.down;
    var on = !!opts.on;
    var base = down ? C.baseHover : on ? C.toggled : C.base;
    circle(b.x, b.y, r + 2, C.black);
    circle(b.x, b.y, r, base);
    if (!down) {
      ring(b.x, b.y, r - 1.5, Math.PI * 0.95, Math.PI * 1.75, on ? C.toggleHi : C.hi, 2.4);
      ring(b.x, b.y, r - 1.5, Math.PI * 0.2, Math.PI * 0.8, on ? C.toggleLo : C.lo, 2.4);
    } else {
      ring(b.x, b.y, r - 1.5, Math.PI * 0.1, Math.PI * 0.9, C.lo, 2.4);
    }
    if (on) ring(b.x, b.y, r - 5, 0, Math.PI * 2, C.cyan, 1.5);
    if (text) label(text, b.x, b.y + 0.5, opts.size || 10.5, C.white);
  }

  function drawJoystick() {
    var j = L.joy;
    circle(j.x, j.y, j.r, "rgba(18,18,18,0.38)", "rgba(0,0,0,0.7)", 2.5);
    ring(j.x, j.y, j.r - 7, 0, Math.PI * 2, "rgba(255,255,255,0.16)", 2);
    // direction pips (vanilla-style pixel triangles)
    var pip = "#E3E3E3";
    for (var i = 0; i < 4; i++) {
      var a = (i * Math.PI) / 2;
      var px = j.x + Math.cos(a) * (j.r - 15);
      var py = j.y + Math.sin(a) * (j.r - 15);
      var tx = Math.cos(a);
      var ty = Math.sin(a);
      ctx.beginPath();
      ctx.moveTo(px + tx * 6, py + ty * 6);
      ctx.lineTo(px - ty * 5.5 - tx * 2, py + tx * 5.5 - ty * 2);
      ctx.lineTo(px + ty * 5.5 - tx * 2, py - tx * 5.5 - ty * 2);
      ctx.closePath();
      ctx.fillStyle = "rgba(0,0,0,0.6)";
      ctx.fill();
      ctx.save();
      ctx.translate(0.8, 0.8);
      ctx.beginPath();
      ctx.moveTo(px + tx * 6, py + ty * 6);
      ctx.lineTo(px - ty * 5.5 - tx * 2, py + tx * 5.5 - ty * 2);
      ctx.lineTo(px + ty * 5.5 - tx * 2, py - tx * 5.5 - ty * 2);
      ctx.closePath();
      ctx.fillStyle = j.id === null ? "rgba(227,227,227,0.55)" : pip;
      ctx.fill();
      ctx.restore();
    }
    var kx = j.x + state.joy.kx;
    var ky = j.y + state.joy.ky;
    var kr = j.knob;
    circle(kx, ky, kr + 2, C.black);
    circle(kx, ky, kr, state.joy.id === null ? "#777777" : C.baseHover);
    ring(kx, ky, kr - 1.5, Math.PI * 0.95, Math.PI * 1.75, C.hi, 2);
    ring(kx, ky, kr - 1.5, Math.PI * 0.2, Math.PI * 0.8, C.lo, 2);
    // small "I" brand mark on the knob: cyan cap, white stem and foot
    var m = Math.max(1.4, kr * 0.13);
    ctx.fillStyle = C.cyan;
    ctx.fillRect(Math.round(kx - 4.5 * m), Math.round(ky - 5 * m), Math.round(9 * m), Math.round(2.2 * m));
    ctx.fillStyle = C.white;
    ctx.fillRect(Math.round(kx - 1.8 * m), Math.round(ky - 2.8 * m), Math.round(3.6 * m), Math.round(5 * m));
    ctx.fillRect(Math.round(kx - 4.5 * m), Math.round(ky + 2.2 * m), Math.round(9 * m), Math.round(2.2 * m));
  }

  function draw() {
    state.dirty = false;
    var dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    var W = Math.max(1, Math.round(L.vw * dpr));
    var H = Math.max(1, Math.round(L.vh * dpr));
    if (view.width !== W || view.height !== H) {
      view.width = W;
      view.height = H;
    }
    // The overlay covers exactly the visible part of the screen (visual viewport), and the
    // drawing transform maps layout units 1:1 to CSS pixels there, so taps line up with drawing.
    view.style.left = L.ox + "px";
    view.style.top = L.oy + "px";
    view.style.width = L.vw + "px";
    view.style.height = L.vh + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, L.vw, L.vh);
    if (!state.active || !state.controlsOn) {
      view.style.display = "none";
      return;
    }
    view.style.display = "block";
    var s = L.s;
    if (state.playing) {
      drawJoystick();
      bevelButton(L.jump, L.jump.r, "JUMP", { down: state.jump, size: Math.max(9, 11 * s) });
      bevelButton(L.sneak, L.sneak.r, "SNEAK", { on: state.sneak, size: Math.max(8, 9.5 * s) });
      bevelButton(L.sprint, L.sprint.r, "SPRINT", { on: state.sprint, size: Math.max(7.5, 9 * s) });
      bevelButton(L.inv, L.inv.r, "INV", { down: !!state.pressAt.inv, size: Math.max(8, 10 * s) });
      bevelButton(L.chat, L.chat.r, "CHAT", { down: !!state.pressAt.chat, size: Math.max(8, 10 * s) });
      bevelButton(L.esc, L.esc.r, "ESC", { down: !!state.pressAt.esc, size: Math.max(8, 9.5 * s) });
    } else {
      // In menus only the Esc / back button stays, clear of the module menu and corner button.
      bevelButton(L.esc, L.esc.r, "ESC", { down: !!state.pressAt.esc, size: Math.max(8, 9.5 * s) });
    }
  }

  function markDirty() {
    if (state.dirty) return;
    state.dirty = true;
    requestAnimationFrame(function () {
      if (state.dirty) draw();
    });
  }

  // ---- talking to the game --------------------------------------------------
  function sink(type, text, key, a, b, c, d, e, f) {
    var s = canvas.__incariSink;
    if (!s) return;
    s(type, text || "", key || "", a || 0, b || 0, c || 0, d || 0, e || 0, f || 0);
  }

  function flags() {
    return (state.sneak ? 1 : 0) | (state.sprint ? 2 : 0);
  }

  function keyEvent(type, code, key) {
    sink(type, code, key, type === "keydown" ? 0 : 0, 0, 0, 0, 0, flags());
  }

  function tapKey(code, key) {
    keyEvent("keydown", code, key);
    keyEvent("keyup", code, key);
  }

  function textField() {
    return canvas.__incariText || null;
  }

  function focusText() {
    if (!state.active) return;
    var t = textField();
    if (!t) return;
    try {
      t.focus({ preventScroll: true });
    } catch (e) {
      try {
        t.focus();
      } catch (e2) {}
    }
  }

  function setKey(name, on) {
    if (state.keys[name] === on) return;
    state.keys[name] = on;
    var map = { W: ["KeyW", "w"], A: ["KeyA", "a"], S: ["KeyS", "s"], D: ["KeyD", "d"] };
    keyEvent(on ? "keydown" : "keyup", map[name][0], map[name][1]);
  }

  function clearMove() {
    if (state.keys.W) state.lastForwardUp = performance.now();
    setKey("W", false);
    setKey("A", false);
    setKey("S", false);
    setKey("D", false);
    state.joy.id = null;
    state.joy.kx = state.joy.ky = 0;
    state.joy.nx = state.joy.ny = 0;
    for (var i = 0; i < state.touches.size; i++) {}
    state.touches.forEach(function (t) {
      if (t.role === "joy") t.role = "none";
    });
    markDirty();
  }

  function setSneak(on) {
    if (state.sneak === on) return;
    state.sneak = on;
    keyEvent(on ? "keydown" : "keyup", "ShiftLeft", "Shift");
    markDirty();
  }

  function setSprint(on) {
    if (state.sprint === on) return;
    state.sprint = on;
    keyEvent(on ? "keydown" : "keyup", "ControlLeft", "Control");
    markDirty();
  }

  window.__incariTouchSetControls = function (on) {
    controlsOn = !!on;
    state.controlsOn = controlsOn;
    try {
      localStorage.setItem("incari.touch.controls", controlsOn ? "on" : "off");
    } catch (e) {}
    if (!controlsOn) {
      releaseAll();
    }
    markDirty();
  };

  window.__incariNative = function (op) {
    if (op === 1) {
      window.__incariTouchSetControls(!controlsOn);
      return controlsOn ? 1 : 0;
    }
    return controlsOn ? 1 : 0;
  };

  function releaseAll() {
    state.touches.forEach(function (t) {
      clearLookTimers(t);
      if (t.role === "look") {
        if (t.left) sink("up", "", "", 0, 0, 0, 0, 0, flags());
        if (t.right) sink("up", "", "", 2, 0, 0, 0, 0, flags());
        t.left = t.right = false;
      }
    });
    state.touches.clear();
    clearMove();
    if (state.jump) {
      state.jump = false;
      keyEvent("keyup", "Space", " ");
    }
    if (state.sneak) {
      state.sneak = false;
      keyEvent("keyup", "ShiftLeft", "Shift");
    }
    if (state.sprint) {
      state.sprint = false;
      keyEvent("keyup", "ControlLeft", "Control");
    }
    state.pressAt = {};
    markDirty();
  }

  // ---- software pointer lock ------------------------------------------------
  // Phones have no mouse lock. The game asks for it when the player enters the world and lets
  // it go when any screen opens, so the same calls tell us when the player is playing and when
  // a menu is open. We also send the game the same lock events a real browser would.
  var nativeLockElement = Object.getOwnPropertyDescriptor(Document.prototype, "pointerLockElement");
  try {
    Object.defineProperty(document, "pointerLockElement", {
      configurable: true,
      get: function () {
        if (state.simLocked) return canvas;
        return nativeLockElement && nativeLockElement.get ? nativeLockElement.get.call(document) : null;
      },
    });
  } catch (e) {}

  var nativeRequest = canvas.requestPointerLock;
  var nativeExit = document.exitPointerLock;
  canvas.requestPointerLock = function (opts) {
    if (state.active) {
      if (!state.simLocked) {
        state.simLocked = true;
        sink("lock", "", "", 1, 0, 0, 0, 0, 0);
        updatePlaying();
      }
      return Promise.resolve();
    }
    return nativeRequest ? nativeRequest.call(canvas, opts) : undefined;
  };
  document.exitPointerLock = function () {
    if (state.active) {
      if (state.simLocked) {
        state.simLocked = false;
        sink("lock", "", "", 0, 0, 0, 0, 0, 0);
        updatePlaying();
      } else if (document.pointerLockElement === canvas && nativeExit) {
        try {
          nativeExit.call(document);
        } catch (e) {}
      }
      return;
    }
    return nativeExit ? nativeExit.call(document) : undefined;
  };

  function isGrabbed() {
    if (state.simLocked) return true;
    try {
      return !!(nativeLockElement && nativeLockElement.get && nativeLockElement.get.call(document) === canvas);
    } catch (e) {
      return false;
    }
  }

  function updatePlaying() {
    var playing = isGrabbed() && !canvas.__incariTextOn;
    if (playing !== state.playing) {
      state.playing = playing;
      if (!playing) releaseAll();
      markDirty();
    }
  }

  // ---- pointer-lock changes the browser makes itself (desktop pointer lock ending, e.g.) ----
  document.addEventListener("pointerlockchange", function () {
    updatePlaying();
  });

  // ---- touch handling -------------------------------------------------------
  function hitButton(x, y, b, pad) {
    var dx = x - b.x;
    var dy = y - b.y;
    var r = b.r + (pad || 4);
    return dx * dx + dy * dy <= r * r;
  }

  function inJoyZone(x, y) {
    var j = L.joy;
    var dx = x - j.x;
    var dy = y - j.y;
    var r = j.r + 26;
    return dx * dx + dy * dy <= r * r;
  }

  function pressButton(name) {
    state.pressAt[name] = true;
    if (name === "jump") {
      if (!state.jump) {
        state.jump = true;
        keyEvent("keydown", "Space", " ");
      }
    } else if (name === "sneak") {
      setSneak(!state.sneak);
    } else if (name === "sprint") {
      setSprint(!state.sprint);
    } else if (name === "inv") {
      tapKey("KeyE", "e");
    } else if (name === "chat") {
      tapKey("KeyT", "t");
      focusText();
    } else if (name === "esc") {
      tapKey("Escape", "Escape");
    }
    markDirty();
  }

  function releaseButton(name) {
    if (!state.pressAt[name]) return;
    delete state.pressAt[name];
    if (name === "jump" && state.jump) {
      state.jump = false;
      keyEvent("keyup", "Space", " ");
    }
    markDirty();
  }

  function applyJoystick(t) {
    var j = L.joy;
    var dx = t.x - j.x;
    var dy = t.y - j.y;
    var len = Math.hypot(dx, dy);
    if (len > j.reach) {
      dx = (dx / len) * j.reach;
      dy = (dy / len) * j.reach;
      len = j.reach;
    }
    state.joy.kx = dx;
    state.joy.ky = dy;
    var m = len / j.reach;
    var nx = 0;
    var ny = 0;
    if (m > 0.22) {
      var k = Math.min(1, (m - 0.22) / 0.55);
      nx = (dx / Math.max(1e-6, len)) * k;
      ny = (dy / Math.max(1e-6, len)) * k;
    }
    state.joy.nx = nx;
    state.joy.ny = ny;
    var fwd = ny < -0.38;
    if (fwd && !state.keys.W) {
      var now = performance.now();
      if (state.lastForwardUp && now - state.lastForwardUp < 300) setSprint(true);
      state.lastForwardUp = 0;
    } else if (!fwd && state.keys.W) {
      state.lastForwardUp = performance.now();
    }
    setKey("W", fwd);
    setKey("S", ny > 0.42);
    setKey("A", nx < -0.38);
    setKey("D", nx > 0.38);
    markDirty();
  }

  function uiMove(x, y, dx, dy) {
    // Game "move" events use client coordinates (relative to the canvas at the page origin).
    sink("move", "", "", x + L.ox, y + L.oy, dx, dy, 0, flags());
  }

  function onStart(e) {
    if (!state.active) activate();
    state.lastTouch = performance.now();
    if (e.cancelable) e.preventDefault();
    if (canvas.__incariTextOn) focusText();
    for (var i = 0; i < e.changedTouches.length; i++) {
      var ct = e.changedTouches[i];
      var x = ct.clientX - L.ox;
      var y = ct.clientY - L.oy;
      var id = ct.identifier;
      var t = { id: id, x: x, y: y, x0: x, y0: y, t0: performance.now(), role: "none", moved: false, lx: x, ly: y };
      // The Esc button works in every state, so menus never need a keyboard to leave them.
      if (state.controlsOn && hitButton(x, y, L.esc, 5)) {
        t.role = "button";
        t.name = "esc";
        pressButton("esc");
      } else if (state.playing) {
        var hit = null;
        if (state.controlsOn) {
          if (hitButton(x, y, L.jump, 6)) hit = "jump";
          else if (hitButton(x, y, L.sneak, 5)) hit = "sneak";
          else if (hitButton(x, y, L.sprint, 5)) hit = "sprint";
          else if (hitButton(x, y, L.inv, 5)) hit = "inv";
          else if (hitButton(x, y, L.chat, 5)) hit = "chat";
        }
        if (hit) {
          t.role = "button";
          t.name = hit;
          pressButton(hit);
        } else if (state.controlsOn && state.joy.id === null && inJoyZone(x, y)) {
          t.role = "joy";
          state.joy.id = id;
          applyJoystick(t);
        } else if (state.touches.size === 0 || !hasRole("ui")) {
          t.role = "look";
          armLook(t);
        } else {
          t.role = "none";
        }
      } else {
        // Any screen (title, pause, inventory, chat, module menu): a touch is a mouse pointer.
        if (!hasRole("ui")) {
          t.role = "ui";
          uiMove(x, y, 0, 0);
          sink("down", "", "", 0, 0, 0, 0, 0, flags());
        } else {
          t.role = "none";
        }
      }
      state.touches.set(id, t);
    }
    markDirty();
  }

  // ---- hold gestures in the world -------------------------------------------
  // Tap: left click. Hold still ~140 ms: hold left (break blocks with a visible breaking
  // state). Hold still ~460 ms: also press right (secondary use: place, open, use, eat).
  var HOLD_BREAK_MS = 140;
  var HOLD_USE_MS = 460;

  function clearLookTimers(t) {
    if (t.breakTimer) {
      clearTimeout(t.breakTimer);
      t.breakTimer = 0;
    }
    if (t.useTimer) {
      clearTimeout(t.useTimer);
      t.useTimer = 0;
    }
  }

  function lookLive(t) {
    return state.playing && state.touches.get(t.id) === t && !t.moved;
  }

  function lookMove(t) {
    sink("move", "", "", t.x + L.ox, t.y + L.oy, 0, 0, 0, flags());
  }

  function lookLeftDown(t) {
    if (t.left || t.right || !lookLive(t)) return;
    lookMove(t);
    sink("down", "", "", 0, 0, 0, 0, 0, flags());
    t.left = true;
  }

  function lookRightDown(t) {
    if (t.right || t.left !== true || !lookLive(t)) return;
    lookMove(t);
    sink("down", "", "", 2, 0, 0, 0, 0, flags());
    t.right = true;
  }

  function armLook(t) {
    t.left = false;
    t.right = false;
    clearLookTimers(t);
    t.breakTimer = setTimeout(function () {
      t.breakTimer = 0;
      lookLeftDown(t);
    }, HOLD_BREAK_MS);
    t.useTimer = setTimeout(function () {
      t.useTimer = 0;
      lookRightDown(t);
    }, HOLD_USE_MS);
  }

  function releaseLookButtons(t) {
    clearLookTimers(t);
    if (t.left) {
      t.left = false;
      sink("up", "", "", 0, 0, 0, 0, 0, flags());
    }
    if (t.right) {
      t.right = false;
      sink("up", "", "", 2, 0, 0, 0, 0, flags());
    }
  }

  function hasRole(role) {
    var found = false;
    state.touches.forEach(function (t) {
      if (t.role === role) found = true;
    });
    return found;
  }

  function onMove(e) {
    state.lastTouch = performance.now();
    if (e.cancelable) e.preventDefault();
    for (var i = 0; i < e.changedTouches.length; i++) {
      var ct = e.changedTouches[i];
      var t = state.touches.get(ct.identifier);
      if (!t) continue;
      var x = ct.clientX - L.ox;
      var y = ct.clientY - L.oy;
      if (t.role === "joy") {
        t.x = x;
        t.y = y;
        applyJoystick(t);
      } else if (t.role === "look") {
        var dx = x - t.lx;
        var dy = y - t.ly;
        t.lx = x;
        t.ly = y;
        if (!t.moved && Math.abs(x - t.x0) + Math.abs(y - t.y0) > 9) {
          t.moved = true;
          releaseLookButtons(t);
        }
        if (dx || dy) sink("move", "", "", x + L.ox, y + L.oy, dx, dy, 0, flags());
      } else if (t.role === "ui") {
        var ux = x - t.lx;
        var uy = y - t.ly;
        t.lx = x;
        t.ly = y;
        if (Math.abs(x - t.x0) + Math.abs(y - t.y0) > 6) t.moved = true;
        uiMove(x, y, ux, uy);
      }
      t.x = x;
      t.y = y;
    }
  }

  function onEnd(e) {
    state.lastTouch = performance.now();
    if (e.cancelable) e.preventDefault();
    for (var i = 0; i < e.changedTouches.length; i++) {
      var ct = e.changedTouches[i];
      var t = state.touches.get(ct.identifier);
      if (!t) continue;
      state.touches.delete(ct.identifier);
      var x = ct.clientX - L.ox;
      var y = ct.clientY - L.oy;
      if (t.role === "joy") {
        if (state.joy.id === t.id) clearMove();
      } else if (t.role === "button") {
        releaseButton(t.name);
      } else if (t.role === "look") {
        if (t.left || t.right) {
          // Release the held mouse buttons (break / secondary use).
          releaseLookButtons(t);
        } else {
          clearLookTimers(t);
          // A short, still touch in the world is a left click.
          if (!t.moved && performance.now() - t.t0 < 320) {
            sink("move", "", "", x + L.ox, y + L.oy, 0, 0, 0, flags());
            sink("down", "", "", 0, 0, 0, 0, 0, flags());
            sink("up", "", "", 0, 0, 0, 0, 0, flags());
          }
        }
      } else if (t.role === "ui") {
        uiMove(x, y, 0, 0);
        sink("up", "", "", 0, 0, 0, 0, 0, flags());
        // If the tap opened an in-game text box, focus it while the tap still counts as a gesture
        // so the phone keyboard comes up.
        setTimeout(watchText, 60);
        setTimeout(watchText, 280);
      }
    }
    markDirty();
  }

  function onCancel(e) {
    for (var i = 0; i < e.changedTouches.length; i++) {
      var ct = e.changedTouches[i];
      var t = state.touches.get(ct.identifier);
      if (!t) continue;
      state.touches.delete(ct.identifier);
      if (t.role === "joy" && state.joy.id === t.id) clearMove();
      else if (t.role === "button") releaseButton(t.name);
      else if (t.role === "look") releaseLookButtons(t);
      else if (t.role === "ui") sink("up", "", "", 0, 0, 0, 0, 0, flags());
    }
    markDirty();
  }

  // ---- stray mouse events after a touch -------------------------------------
  // Touch handlers prevent the browser's own mouse events, and this guard also drops any that
  // still arrive right after a touch so nothing fires twice.
  function stray(e) {
    if (!state.active) return false;
    if (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) return true;
    return performance.now() - state.lastTouch < 700;
  }
  ["mousedown", "mouseup", "mousemove", "click", "dblclick", "contextmenu"].forEach(function (type) {
    window.addEventListener(
      type,
      function (e) {
        if (stray(e)) {
          e.stopImmediatePropagation();
          if (type !== "mousemove") e.preventDefault();
        }
      },
      true
    );
  });

  // ---- activation and the hidden text field ---------------------------------
  var textWatch = 0;
  var enterSent = false;
  var textStyled = false;

  function styleText() {
    var t = textField();
    if (!t || textStyled) return;
    textStyled = true;
    // 16px keeps iOS from zooming; the field stays invisible but focusable so the phone keyboard
    // opens for chat and every in-game text box.
    t.style.fontSize = "16px";
    t.style.opacity = "0.01";
    t.setAttribute("inputmode", "text");
    t.setAttribute("enterkeyhint", "send");
    t.style.webkitUserSelect = "text";
    t.style.userSelect = "text";
  }

  function watchText() {
    if (!state.active) return;
    var t = textField();
    styleText();
    if (canvas.__incariTextOn && t && document.activeElement !== t) {
      try {
        t.focus({ preventScroll: true });
      } catch (e) {}
    }
  }

  function activate() {
    if (state.active) return;
    state.active = true;
    view.style.display = "block";
    canvas.addEventListener("touchstart", onStart, { passive: false });
    canvas.addEventListener("touchmove", onMove, { passive: false });
    canvas.addEventListener("touchend", onEnd, { passive: false });
    canvas.addEventListener("touchcancel", onCancel, { passive: false });
    // Pointer events for pens and browsers without touch events.
    if (window.PointerEvent) {
      canvas.addEventListener("pointerdown", onPointerDown);
      canvas.addEventListener("pointermove", onPointerMove);
      canvas.addEventListener("pointerup", onPointerUp);
      canvas.addEventListener("pointercancel", onPointerUp);
    }
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", function () {
      onResize();
      setTimeout(onResize, 150);
      setTimeout(onResize, 500);
    });
    window.addEventListener("fullscreenchange", onResize);
    document.addEventListener("fullscreenchange", onResize);
    document.addEventListener("webkitfullscreenchange", onResize);
    window.addEventListener("pageshow", onResize);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", onResize);
      window.visualViewport.addEventListener("scroll", onResize);
    }
    window.addEventListener("blur", releaseAll);
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) releaseAll();
    });
    textWatch = setInterval(watchText, 150);
    if (!enterSent) {
      enterSent = true;
      sink("enter", "", "", 0, 0, 0, 0, 0, 0);
    }
    updatePlaying();
    L = layout();
    state.layout = L;
    state.dirty = true;
    draw();
  }

  function onResize() {
    L = layout();
    state.layout = L;
    state.dirty = true;
    if (state.active) {
      // Keep an active joystick drag valid against the new layout.
      state.touches.forEach(function (t) {
        if (t.role === "joy" && state.joy.id === t.id) applyJoystick(t);
      });
      draw();
    }
  }

  // Pointer events: only for pens, or when the browser has no touch events. Fingers are handled
  // by the touch listeners above so they are never handled twice.
  var pointerIds = new Set();
  function onPointerDown(e) {
    if (e.pointerType === "touch") return;
    if (e.pointerType === "mouse") return;
    if (pointerIds.has(e.pointerId)) return;
    pointerIds.add(e.pointerId);
    if (e.cancelable) e.preventDefault();
    if (!state.active) activate();
    state.lastTouch = performance.now();
    var x = e.clientX - L.ox;
    var y = e.clientY - L.oy;
    var id = "p" + e.pointerId;
    var t = { id: id, x: x, y: y, x0: x, y0: y, t0: performance.now(), role: "none", moved: false, lx: x, ly: y };
    if (hitButton(x, y, L.esc, 5)) {
      t.role = "button";
      t.name = "esc";
      pressButton("esc");
    } else if (state.playing) {
      t.role = "look";
    } else if (!hasRole("ui")) {
      t.role = "ui";
      uiMove(x, y, 0, 0);
      sink("down", "", "", 0, 0, 0, 0, 0, flags());
    }
    state.touches.set(id, t);
    markDirty();
  }
  function onPointerMove(e) {
    if (e.pointerType !== "pen") return;
    var t = state.touches.get("p" + e.pointerId);
    if (!t) return;
    var x = e.clientX - L.ox;
    var y = e.clientY - L.oy;
    if (t.role === "look") {
      sink("move", "", "", x + L.ox, y + L.oy, x - t.lx, y - t.ly, 0, flags());
    } else if (t.role === "ui") {
      uiMove(x, y, x - t.lx, y - t.ly);
    }
    t.lx = x;
    t.ly = y;
  }
  function onPointerUp(e) {
    if (e.pointerType !== "pen") return;
    var id = "p" + e.pointerId;
    var t = state.touches.get(id);
    if (!t) return;
    state.touches.delete(id);
    pointerIds.delete(e.pointerId);
    if (t.role === "button") releaseButton(t.name);
    else if (t.role === "ui") sink("up", "", "", 0, 0, 0, 0, 0, flags());
  }

  // ---- phone memory limits --------------------------------------------------
  // Phones (iOS Safari) kill and reload a tab that uses too much memory. These
  // limits apply on touch devices only. Desktop and Chromebook are untouched.
  var mobileLog = params.get("mobilelog") === "1";

  function installMemoryTracker() {
    try {
      var NativeMemory = WebAssembly.Memory;
      if (NativeMemory && !NativeMemory.__incariWrapped) {
        function IncariMemory(desc) {
          var m = new NativeMemory(desc);
          (window.__incariMems || (window.__incariMems = [])).push(m);
          return m;
        }
        IncariMemory.prototype = NativeMemory.prototype;
        IncariMemory.__incariWrapped = true;
        WebAssembly.Memory = IncariMemory;
      }
    } catch (e) {}
  }

  function installMobileLimits() {
    // 1. Two background/mesh workers at most (the game uses hardwareConcurrency).
    try {
      Object.defineProperty(navigator, "hardwareConcurrency", {
        configurable: true,
        get: function () { return 2; },
      });
    } catch (e) {}
    // 2. Draw at 2x at most: phone screens are 3x, so this cuts the canvas and
    //    render target memory by more than half. Low RAM Mode draws at 1x.
    try {
      var cap = lowRamOn ? 1 : 2;
      if ((window.devicePixelRatio || 1) > cap) {
        Object.defineProperty(window, "devicePixelRatio", {
          configurable: true,
          get: function () { return cap; },
        });
      }
    } catch (e) {}
    // 3. Give a worker the page's compiled game module instead of letting it
    //    download and compile a second copy (about 350 MB on the phone).
    try {
      var NativeWorker = window.Worker;
      if (NativeWorker && !NativeWorker.__incariWrapped) {
        function IncariWorker(url, options) {
          var w = new NativeWorker(url, options);
          window.__incariWorkers = (window.__incariWorkers || 0) + 1;
          try {
            var post = w.postMessage.bind(w);
            w.postMessage = function (message, transfer) {
              try {
                var start = message && message.start;
                var mod = window.__incariWasmModule;
                if (start && start.module && String(start.module).indexOf("incari-fast.wasm") >= 0) {
                  var copy = {};
                  for (var k in message) {
                    if (Object.prototype.hasOwnProperty.call(message, k)) copy[k] = message[k];
                  }
                  copy.mobile = true;
                  if (mod) copy.compiled = mod;
                  try {
                    if (transfer === undefined) post(copy);
                    else post(copy, transfer);
                    return;
                  } catch (e) {}
                }
              } catch (e) {}
              if (transfer === undefined) post(message);
              else post(message, transfer);
            };
          } catch (e) {}
          return w;
        }
        IncariWorker.prototype = NativeWorker.prototype;
        IncariWorker.__incariWrapped = true;
        window.Worker = IncariWorker;
      }
    } catch (e) {}
  }

  // ---- opt-in phone diagnostic (?mobilelog=1) -------------------------------
  // Shows wasm memory, JS heap (where the browser reports it), worker count and
  // errors on screen. Keeps the last state in localStorage, so after iOS reloads
  // the page it can show where the last run stopped. It does not touch caches,
  // IndexedDB or worlds.
  function startMobileLog() {
    var startTime = Date.now();
    var box = document.createElement("div");
    box.id = "incari-mobile-log";
    box.setAttribute("aria-hidden", "true");
    box.style.cssText =
      "position:fixed;left:8px;top:8px;z-index:20;pointer-events:none;max-width:70vw;" +
      "padding:4px 6px;border-radius:4px;background:rgba(0,0,0,0.6);color:#9f9;" +
      "font:11px/1.35 monospace;white-space:pre-wrap;word-break:break-word;";
    if (document.body) document.body.appendChild(box);
    else window.addEventListener("DOMContentLoaded", function () { document.body.appendChild(box); });
    var events = [];
    var lastRecord = null;
    try { lastRecord = JSON.parse(localStorage.getItem("incari.mobilelog") || "null"); } catch (e) {}

    function addEvent(text) {
      events.push(String(text).slice(0, 140));
      if (events.length > 4) events.shift();
    }

    function readState() {
      var wasmBytes = 0;
      var mems = window.__incariMems || [];
      for (var i = 0; i < mems.length; i++) {
        try { wasmBytes += mems[i].buffer.byteLength; } catch (e) {}
      }
      var heapBytes = 0;
      try { if (window.performance && performance.memory) heapBytes = performance.memory.usedJSHeapSize || 0; } catch (e) {}
      var vv = window.visualViewport;
      return {
        t: Date.now(),
        up: Math.round((Date.now() - startTime) / 1000),
        wasmMB: Math.round(wasmBytes / 1048576),
        heapMB: Math.round(heapBytes / 1048576),
        workers: window.__incariWorkers || 0,
        dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
        vw: Math.round(vv && vv.width ? vv.width : window.innerWidth),
        vh: Math.round(vv && vv.height ? vv.height : window.innerHeight),
        locked: state.playing ? 1 : 0,
        clean: false,
      };
    }

    function render() {
      var r = readState();
      var lines = [
        "Incari log: wasm " + r.wasmMB + "MB, heap " + r.heapMB + "MB, workers " + r.workers +
          ", up " + r.up + "s, " + r.vw + "x" + r.vh + " @" + r.dpr + "x, play " + r.locked,
      ];
      if (lastRecord && !lastRecord.clean && lastRecord.up > 1) {
        lines.push(
          "Last run stopped suddenly at " + lastRecord.up + "s: wasm " + lastRecord.wasmMB +
            "MB, heap " + lastRecord.heapMB + "MB, workers " + lastRecord.workers +
            ", play " + lastRecord.locked,
        );
        if (lastRecord.events && lastRecord.events.length) lines.push("  " + lastRecord.events.join(" | "));
      }
      for (var i = 0; i < events.length; i++) lines.push(events[i]);
      box.textContent = lines.join("\n");
    }

    function beat() {
      try {
        var r = readState();
        r.events = events.slice();
        localStorage.setItem("incari.mobilelog", JSON.stringify(r));
      } catch (e) {}
      render();
    }

    window.__incariMobileLog = { state: readState, events: events };
    window.addEventListener("error", function (e) {
      if (e && e.filename && /^(chrome|moz|safari(-web)?)-extension:/.test(e.filename)) return;
      addEvent("error: " + (e && (e.message || e.error) || "?"));
      beat();
    });
    window.addEventListener("unhandledrejection", function (e) {
      addEvent("reject: " + (e && e.reason && e.reason.message || e && e.reason || "?"));
      beat();
    });
    window.addEventListener("pagehide", function () {
      try {
        var r = readState();
        r.clean = true;
        r.events = events.slice();
        localStorage.setItem("incari.mobilelog", JSON.stringify(r));
      } catch (e) {}
    });
    var wasPlaying = false;
    setInterval(function () {
      var nowPlaying = !!(state.playing || state.simLocked);
      if (nowPlaying !== wasPlaying) {
        wasPlaying = nowPlaying;
        addEvent(nowPlaying ? "entered game" : "left game");
      }
      beat();
    }, 2000);
    beat();
  }

  var touchWanted = forced === "1" || (forced !== "0" && coarse && (navigator.maxTouchPoints || 0) > 0);
  if (touchWanted || mobileLog) installMemoryTracker();
  if (touchWanted) installMobileLimits();
  if (mobileLog) startMobileLog();

  // Activate straight away on phones and tablets, or when the address asks for it.
  if (touchWanted) {
    if (document.body) activate();
    else window.addEventListener("DOMContentLoaded", activate);
  }
})();
