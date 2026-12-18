/*
 * Keeps the game focused and makes a real focus loss recoverable.
 *
 * The game treats a window blur as "pause now" and ignores menu clicks until it gets a focus
 * event. Browsers can send a blur while clicking or locking the pointer, or miss the matching
 * focus event, which leaves the pause menu open and Back to Game dead. This script filters a
 * false blur and sends a focus event before the next click or key press when the page really
 * has focus. It also delays an unlock report slightly so a blur that comes with it is handled
 * first and does not look like an Escape press.
 */
(function () {
  "use strict";

  var gameFocused = !(document.hasFocus && !document.hasFocus());
  if (document.hidden) gameFocused = false;

  function canvas() {
    return document.getElementById("incari-canvas");
  }

  function deliverFocus() {
    if (document.hidden) return;
    gameFocused = true;
    window.dispatchEvent(new Event("focus"));
  }

  function focusCanvasIfIdle() {
    var c = canvas();
    if (!c) return;
    var a = document.activeElement;
    if (!a || a === document.body || a === document.documentElement) {
      try { c.focus({ preventScroll: true }); } catch (e) { try { c.focus(); } catch (e2) {} }
    }
  }

  // A blur while the page still has focus is not a real focus loss. Drop it before the
  // game sees it. A real blur (another window, or a hidden tab) still reaches the game.
  window.addEventListener("blur", function (e) {
    if (e.target !== window) return;
    var stillFocused = document.hasFocus && document.hasFocus();
    if (stillFocused && !document.hidden) {
      e.stopImmediatePropagation();
      e.preventDefault();
      gameFocused = true;
      return;
    }
    gameFocused = false;
  }, true);

  window.addEventListener("focus", function (e) {
    if (e.target !== window) return;
    gameFocused = true;
  }, true);

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      gameFocused = false;
    } else if (!document.hasFocus || document.hasFocus()) {
      // The game's own visibility handler sends focus when the page is visible and focused.
      gameFocused = true;
    }
  }, true);

  // Give a blur or visibility change that comes with pointer-lock loss time to reach the
  // game first. Then the unlock does not become a made-up Escape press that opens the menu.
  document.addEventListener("pointerlockchange", function (e) {
    if (e.__incariReplay) return;
    if (document.pointerLockElement) return;
    e.stopImmediatePropagation();
    setTimeout(function () {
      if (document.pointerLockElement) return;
      var replay = new Event("pointerlockchange");
      replay.__incariReplay = true;
      document.dispatchEvent(replay);
    }, 120);
  }, true);

  // If the pointer lock request failed or ended, restore the game's focus state when the
  // page still has focus, so pause-menu buttons accept clicks.
  document.addEventListener("pointerlockerror", function () {
    if (!gameFocused && !document.hidden && (!document.hasFocus || document.hasFocus())) {
      deliverFocus();
    }
  }, true);

  // Before a click or key reaches the game, restore focus if needed and make sure the
  // canvas is the active element (unless the invisible text input is in use).
  function beforeInput() {
    if (document.hidden) return;
    if (!gameFocused) {
      focusCanvasIfIdle();
      deliverFocus();
    } else if (!document.hasFocus || document.hasFocus()) {
      focusCanvasIfIdle();
    }
  }

  window.addEventListener("pointerdown", beforeInput, true);
  window.addEventListener("mousedown", beforeInput, true);
  window.addEventListener("touchstart", beforeInput, { capture: true, passive: true });
  window.addEventListener("keydown", function (e) {
    if (e.key === "Escape") return;
    beforeInput();
  }, true);
})();
