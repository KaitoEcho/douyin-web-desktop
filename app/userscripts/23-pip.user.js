/* SPDX-License-Identifier: MIT - Copyright (c) 2026 YG */
/* 画中画（实验性）：原生 video PiP，默认关闭；由设置 → 增强里的独立开关启用。
 * 不复制站点视频节点，不接管站点 MediaSession；只调用原生 PiP 并提供悬浮按钮。
 */
(function () {
  'use strict';
  if (window.top !== window.self || window.__DWD_PIP__) return;
  window.__DWD_PIP__ = true;

  var state = {
    enabled: false,
    video: null,
    insideZone: false
  };
  var btnHideTimer = 0;
  var toastTimer = 0;
  var lastMoveTs = 0;
  var ui = {};
  var CSS_ID = 'dwd-pip-style';

  function mk(tag, id, cls) {
    var n = document.createElement(tag);
    if (id) n.id = id;
    if (cls) n.className = cls;
    return n;
  }

  function addStyle() {
    if (document.getElementById(CSS_ID)) return;
    var st = document.createElement('style');
    st.id = CSS_ID;
    st.textContent = [
      '#dwd-pip-btn {',
      '  position: fixed; right: var(--dwd-float-right, 16px); bottom: 294px; width: 34px; height: 34px; padding: 0; margin: 0;',
      '  border: 0; border-radius: 50%; display: none; align-items: center; justify-content: center;',
      '  color: #fff; background: rgba(30,30,30,.78); cursor: pointer; z-index: 2147483646;',
      '  user-select: none; box-shadow: 0 2px 10px rgba(0,0,0,.4); opacity: 0; pointer-events: none;',
      '  transition: background-color .16s, opacity .18s, color .16s, right var(--dwd-float-duration, 200ms) var(--dwd-float-ease, ease);',
      '}',
      '#dwd-pip-btn.is-visible { opacity: .9; pointer-events: auto; }',
      '#dwd-pip-btn:hover, #dwd-pip-btn:focus-visible { background: rgba(254,44,85,.94); opacity: 1; outline: none; }',
      '#dwd-pip-btn.is-active { background: #fe2c55; box-shadow: 0 0 0 3px rgba(254,44,85,.22), 0 2px 10px rgba(0,0,0,.4); opacity: .9; pointer-events: auto; }',
      '#dwd-pip-toast {',
      '  position: fixed; right: calc(var(--dwd-float-right, 16px) + 46px); bottom: 294px; max-width: 270px; padding: 8px 12px;',
      '  border-radius: 10px; background: rgba(20,20,22,.94); color: #fff; font: 12px/1.5 "Segoe UI Variable","Microsoft YaHei UI",system-ui,sans-serif;',
      '  z-index: 2147483647; display: none; box-shadow: 0 8px 24px rgba(0,0,0,.45); pointer-events: none;',
      '}',
      'html.dwd-placement-modal #dwd-pip-btn, html.dwd-opening-modal #dwd-pip-btn { display: none !important; }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  }

  function readSettings() {
    var p = window.__DY_PREFS || {};
    return { enabled: p.pipEnabled === true };
  }

  function supported() {
    return !!document.pictureInPictureEnabled && typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function';
  }

  function notifyHost(active) {
    try {
      if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') {
        window.chrome.webview.postMessage(JSON.stringify({ type: 'pipState', payload: !!active }));
      }
    } catch (e) {}
  }

  function showToast(text) {
    ensureToast();
    if (!ui.toast) return;
    ui.toast.textContent = text;
    ui.toast.style.display = 'block';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastTimer = 0;
      if (ui.toast) ui.toast.style.display = 'none';
    }, 2800);
  }

  function ensureToast() {
    if (ui.toast && ui.toast.isConnected) return;
    ui.toast = mk('div', 'dwd-pip-toast');
    ui.toast.setAttribute('role', 'status');
    ui.toast.setAttribute('aria-live', 'polite');
    document.documentElement.appendChild(ui.toast);
  }

  function showPipButton(on) {
    if (!ui.btn) return;
    if (!state.enabled) {
      ui.btn.classList.remove('is-visible');
      if (btnHideTimer) { clearTimeout(btnHideTimer); btnHideTimer = 0; }
      return;
    }
    if (on) {
      ui.btn.classList.add('is-visible');
      if (btnHideTimer) { clearTimeout(btnHideTimer); btnHideTimer = 0; }
    } else if (!btnHideTimer) {
      btnHideTimer = setTimeout(function () {
        btnHideTimer = 0;
        if (state.enabled && !state.insideZone && ui.btn && !document.pictureInPictureElement) ui.btn.classList.remove('is-visible');
      }, 1200);
    }
  }

  function renderButton() {
    if (!ui.btn) return;
    var active = !!document.pictureInPictureElement;
    ui.btn.classList.toggle('is-active', active);
    ui.btn.title = active ? '退出画中画' : '画中画（实验性：原生视频小窗）';
    ui.btn.setAttribute('aria-label', ui.btn.title);
    ui.btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }

  function applySettings(next) {
    var wasEnabled = state.enabled;
    state.enabled = !!(next && next.enabled);
    renderButton();
    if (!ui.btn) return;
    if (!state.enabled) {
      ui.btn.style.display = 'none';
      ui.btn.tabIndex = -1;
      ui.btn.classList.remove('is-visible', 'is-active');
      state.insideZone = false;
      if (btnHideTimer) { clearTimeout(btnHideTimer); btnHideTimer = 0; }
      if (document.pictureInPictureElement) {
        try { document.exitPictureInPicture().catch(function () {}); } catch (e) {}
      }
      return;
    }
    ui.btn.style.display = 'flex';
    ui.btn.tabIndex = 0;
    if (!wasEnabled) {
      showPipButton(true);
      if (!state.insideZone) showPipButton(false);
    }
  }

  function visibleBox(el) {
    var r = el.getBoundingClientRect();
    var left = Math.max(r.left, 0);
    var right = Math.min(r.right, window.innerWidth);
    var top = Math.max(r.top, 0);
    var bottom = Math.min(r.bottom, window.innerHeight);
    var p = el.parentElement;
    while (p && p !== document.body && p !== document.documentElement) {
      var cs = null;
      try { cs = getComputedStyle(p); } catch (e) {}
      if (cs && (cs.overflow !== 'visible' || cs.overflowX !== 'visible' || cs.overflowY !== 'visible')) {
        var pr = p.getBoundingClientRect();
        left = Math.max(left, pr.left);
        right = Math.min(right, pr.right);
        top = Math.max(top, pr.top);
        bottom = Math.min(bottom, pr.bottom);
      }
      p = p.parentElement;
    }
    var w = Math.max(0, right - left);
    var h = Math.max(0, bottom - top);
    return { area: w * h, width: r.width, height: r.height };
  }

  function pickVideo() {
    var pip = document.pictureInPictureElement;
    if (pip && pip.isConnected) return pip;
    var vids = document.querySelectorAll('video');
    var candidates = [];
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (!v.isConnected || v.ended || v.readyState < 1) continue;
      var cs = null;
      try { cs = getComputedStyle(v); } catch (e) {}
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0)) continue;
      var box = visibleBox(v);
      if (box.area < 1600 || box.area < 0.08 * Math.max(1, box.width * box.height)) continue;
      candidates.push({
        v: v,
        box: box,
        feedActive: !!(v.closest && v.closest("[data-e2e='feed-active-video']")),
        modal: v.closest ? v.closest('.modalPlayer') : null,
        slideActive: !!(v.closest && v.closest('.swiper-slide-active, [class*="swiper-slide-active"]'))
      });
    }
    if (!candidates.length) return null;
    var pool = candidates;
    var active = candidates.filter(function (c) { return c.feedActive; });
    if (active.length) {
      pool = active;
    } else {
      var modalCands = candidates.filter(function (c) { return !!c.modal; });
      if (modalCands.length) {
        var chosenModal = null, modalScore = -Infinity;
        modalCands.forEach(function (c) {
          var mr = c.modal.getBoundingClientRect();
          var score = c.box.area - Math.abs(mr.top) * 1000;
          if (score > modalScore) { modalScore = score; chosenModal = c.modal; }
        });
        pool = modalCands.filter(function (c) { return c.modal === chosenModal; });
      }
    }
    var best = null;
    var bestScore = -Infinity;
    pool.forEach(function (c) {
      var score = c.box.area;
      if (!c.v.paused && !c.v.ended) score += 150000;
      if (c.v.readyState >= 2) score += 20000;
      if (c.feedActive) score += 500000;
      if (c.slideActive) score += 80000;
      if (score > bestScore) { bestScore = score; best = c.v; }
    });
    return best;
  }

  function errorText(err) {
    var name = (err && err.name) || '';
    if (name === 'NotAllowedError') return '需要用户点击后触发画中画';
    if (name === 'NotSupportedError') return '当前视频不支持画中画';
    if (name === 'InvalidStateError') return '当前没有可用的视频画面';
    return (err && err.message) || '未知错误';
  }

  function togglePip() {
    if (!state.enabled) return;
    renderButton();
    var pip = document.pictureInPictureElement;
    if (pip) {
      try {
        var p0 = document.exitPictureInPicture();
        if (p0 && typeof p0.catch === 'function') p0.catch(function (err) { showToast('退出画中画失败：' + errorText(err)); });
      } catch (e) { showToast('退出画中画失败：' + errorText(e)); }
      return;
    }
    if (!supported()) {
      showToast('当前 WebView2 不支持原生画中画');
      return;
    }
    var video = pickVideo();
    if (!video) {
      showToast('没有找到可画中画的视频');
      return;
    }
    try {
      // 抖音 xgplayer 默认给 video 加了 disablepictureinpicture 属性；
      // 原生 PiP 仍由 Chromium 实现，只在用户点击进入前解除该标记。
      try {
        video.disablePictureInPicture = false;
        if (video.hasAttribute('disablepictureinpicture')) video.removeAttribute('disablepictureinpicture');
      } catch (e0) {}
      var p = video.requestPictureInPicture();
      if (p && typeof p.catch === 'function') {
        p.catch(function (err) {
          console.log('[DouyinPip] enter fail ' + errorText(err));
          showToast('进入画中画失败：' + errorText(err));
        });
      }
    } catch (err) {
      console.log('[DouyinPip] enter fail ' + errorText(err));
      showToast('进入画中画失败：' + errorText(err));
    }
  }

  function buildUi() {
    addStyle();
    ui.btn = mk('button', 'dwd-pip-btn');
    ui.btn.type = 'button';
    ui.btn.title = '画中画（实验性：原生视频小窗）';
    ui.btn.setAttribute('aria-label', ui.btn.title);
    ui.btn.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" style="display:block"><rect x="2.5" y="4" width="15" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="10.4" y="10" width="5.6" height="4" rx="0.8" fill="currentColor"/></svg>';
    ui.btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (!ev.isTrusted) return;
      togglePip();
    });
    ui.btn.addEventListener('mouseenter', function () { state.insideZone = true; showPipButton(true); });
    ui.btn.addEventListener('mouseleave', function () { state.insideZone = false; showPipButton(false); });
    document.documentElement.appendChild(ui.btn);

    document.addEventListener('enterpictureinpicture', function (ev) {
      var v = ev.target;
      if (!v || v.tagName !== 'VIDEO') return;
      state.video = v;
      notifyHost(true);
      renderButton();
    }, true);
    document.addEventListener('leavepictureinpicture', function () {
      if (document.pictureInPictureElement) return;
      state.video = null;
      notifyHost(false);
      renderButton();
      if (state.enabled && !state.insideZone) showPipButton(false);
    }, true);
    window.addEventListener('dwd-pip-settings', function (ev) {
      applySettings(ev.detail || readSettings());
    });
    window.addEventListener('dwd-prefs-refreshed', function () {
      applySettings(readSettings());
    });
    document.addEventListener('mousemove', function (ev) {
      var now = performance.now();
      if (now - lastMoveTs < 50) return;
      lastMoveTs = now;
      var layout = window.__DWD_FLOAT_LAYOUT__;
      var inside = (layout && typeof layout.isInZone === 'function')
        ? layout.isInZone(ev.clientX, ev.clientY)
        : (ev.clientX > window.innerWidth - 110 && ev.clientY > window.innerHeight - 352);
      if (inside !== state.insideZone) {
        state.insideZone = inside;
        showPipButton(inside);
      }
    }, { capture: true, passive: true });
  }

  function boot() {
    if (!document.documentElement) return;
    // A fresh document cannot inherit the previous document's PiP window.
    notifyHost(false);
    buildUi();
    state.enabled = readSettings().enabled;
    applySettings({ enabled: state.enabled });
    renderButton();
    console.log('[DouyinPip] mounted enabled=' + state.enabled + ' supported=' + supported());
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
