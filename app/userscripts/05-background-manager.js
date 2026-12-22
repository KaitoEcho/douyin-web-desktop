/* SPDX-License-Identifier: MIT - Copyright (c) 2026 YG */
(function () {
  'use strict';
  if (window.top !== window.self || window.__DY_BACKGROUND_MANAGER__) return;

  var state = { hidden: false };
  window.__DY_BACKGROUND_MANAGER__ = state;

  function pauseForBackground(force) {
    if (state.hidden && !force) return;
    state.hidden = true;
    if (window.__DWD_PIP_SWITCHING__) return;
    var pip = document.pictureInPictureElement;
    document.querySelectorAll('video').forEach(function (video) {
      if (video === pip) return;
      if (video.paused || video.ended) return;
      try { video.pause(); } catch (e) {}
    });
  }

  function resumeVisibility() {
    state.hidden = false;
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') pauseForBackground();
    else resumeVisibility();
  });
  document.addEventListener('leavepictureinpicture', function () {
    if (window.__DWD_PIP_SWITCHING__ || window.__DWD_PIP_BACK_TO_TAB__) return;
    if (!state.hidden) return;
    // Wait briefly so 23-pip can detect Chromium's "Back to tab" (which keeps video playing)
    // and ask the host to restore the window before background-pause stops playback.
    setTimeout(function () {
      if (window.__DWD_PIP_SWITCHING__ || window.__DWD_PIP_BACK_TO_TAB__) return;
      if (state.hidden && document.visibilityState === 'hidden') pauseForBackground(true);
    }, 110);
  }, true);
  if (document.visibilityState === 'hidden') pauseForBackground();
})();
