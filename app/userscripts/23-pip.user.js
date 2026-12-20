/* SPDX-License-Identifier: MIT - Copyright (c) 2026 YG */
/* 画中画（实验性）：原生 video PiP，默认关闭；由设置 → 增强里的独立开关启用。
 * 不复制站点视频节点；宿主捕获 PiP 窗口滚轮后调用本脚本的只读命令入口切换视频。
 */
(function () {
  'use strict';
  if (window.top !== window.self || window.__DWD_PIP__) return;
  window.__DWD_PIP__ = true;

  var state = {
    enabled: false,
    video: null,
    insideZone: false,
    switching: false,
    switchToken: 0,
    lastSwitchAt: 0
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

  function notifyPin(active) {
    try {
      if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') {
        window.chrome.webview.postMessage(JSON.stringify({ type: 'pipPin', payload: !!active }));
      }
    } catch (e) {}
  }

  function notifyOrientation(video) {
    try {
      var w = (video && video.videoWidth) || 0;
      var h = (video && video.videoHeight) || 0;
      if (!(w > 0 && h > 0)) return;
      var portrait = h > w;
      if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') {
        window.chrome.webview.postMessage(JSON.stringify({ type: 'pipOrientation', payload: { portrait: portrait, width: w, height: h } }));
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
      state.switchToken++;
      state.switching = false;
      window.__DWD_PIP_SWITCHING__ = false;
      ui.btn.style.display = 'none';
      ui.btn.tabIndex = -1;
      ui.btn.classList.remove('is-visible', 'is-active');
      state.insideZone = false;
      if (btnHideTimer) { clearTimeout(btnHideTimer); btnHideTimer = 0; }
      if (document.pictureInPictureElement) {
        try { document.exitPictureInPicture().catch(function () {}); } catch (e) {}
      }
      state.video = null;
      notifyHost(false);
      renderButton();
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

  function pickVideo(exclude, strict) {
    var pip = document.pictureInPictureElement;
    if (pip && pip !== exclude && pip.isConnected) return pip;
    var vids = document.querySelectorAll('video');
    var candidates = [];
    var hidden = !!(document.hidden || document.visibilityState === 'hidden');
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (v === exclude) continue;
      if (!v.isConnected || v.ended || v.readyState < 1) continue;
      var cs = null;
      try { cs = getComputedStyle(v); } catch (e) {}
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0)) continue;
      var box = visibleBox(v);
      if (hidden) {
        // While the host window is minimized the site stops laying out the
        // feed, so the new active slide may still sit at top:991 offscreen.
        // Use its full box; the active-feed marker below picks the right one.
        var full = v.getBoundingClientRect();
        if (full.width < 40 || full.height < 40) continue;
        box = { area: full.width * full.height, width: full.width, height: full.height };
      } else if (box.area < 1600 || box.area < 0.08 * Math.max(1, box.width * box.height)) continue;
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
      } else if (strict) {
        // 切换时只接受已迁移到新视频的 feed-active 标记或当前弹层，
        // 不把离屏预加载/相邻视频误当成当前视频。
        return null;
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

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function findSwitchArrow(dir) {
    var sel = dir > 0 ? '[data-e2e="video-switch-next-arrow"]' : '[data-e2e="video-switch-prev-arrow"]';
    var arrows = document.querySelectorAll(sel);
    var best = null, bestArea = 0;
    for (var i = 0; i < arrows.length; i++) {
      var arrow = arrows[i];
      var sw = arrow.closest ? arrow.closest('.xgplayer-playswitch') : null;
      if (!sw || sw.classList.contains('filter-bg')) continue;
      var cs = null;
      try { cs = getComputedStyle(sw); } catch (e) {}
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0)) continue;
      var r = arrow.getBoundingClientRect();
      var area = r.width * r.height;
      if (area > bestArea) { bestArea = area; best = arrow; }
    }
    return best;
  }

  function visibleLiveCard() {
    var cards = document.querySelectorAll("[data-e2e='feed-live']");
    var hidden = !!(document.hidden || document.visibilityState === 'hidden');
    var vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0;
    var vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0;
    var best = null, bestDistance = Infinity;
    for (var i = 0; i < cards.length; i++) {
      var el = cards[i];
      var r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 40) continue;
      var text = String(el.innerText || el.textContent || '');
      if (text.indexOf('进入直播间') < 0 && text.indexOf('直播中') < 0 && text.indexOf('LIVE') < 0) continue;
      if (hidden) {
        // 主窗最小化时站点停止排版：只接受停在信息流顶部的当前卡，忽略离屏预加载/残留卡。
        if (r.top < -10 || r.top > 140) continue;
      } else {
        if (!(vw > 0 && vh > 0)) continue;
        var visibleWidth = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
        var visibleHeight = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
        var referenceArea = Math.min(r.width * r.height, vw * vh);
        // 与 10 号增强脚本的实质可见门槛一致：滑入/滑出的相邻直播卡不算当前卡。
        if (visibleWidth * visibleHeight < referenceArea * 0.75) continue;
      }
      var distance = Math.abs(r.top);
      if (distance < bestDistance) { bestDistance = distance; best = el; }
    }
    return best;
  }

  function triggerNativeSwitch(dir) {
    var arrow = findSwitchArrow(dir);
    if (arrow) {
      try { arrow.click(); return true; } catch (e) {}
    }
    var key = dir > 0 ? 'ArrowDown' : 'ArrowUp';
    var code = dir > 0 ? 40 : 38;
    var target = document.activeElement || document.body || document.documentElement;
    var ev = new KeyboardEvent('keydown', { key: key, code: key, keyCode: code, which: code, bubbles: true, cancelable: true });
    try { target.dispatchEvent(ev); } catch (e2) {}
    try { document.dispatchEvent(ev); } catch (e3) {}
    return false;
  }

  async function switchVideo(dir) {
    if (!state.enabled || state.switching) return false;
    // Rapid wheel notches while the feed is still sliding would be swallowed by
    // Douyin's transition; keep a short cooldown instead of losing PiP entirely.
    if (Date.now() - state.lastSwitchAt < 1500) return false;
    if (!supported()) {
      showToast('当前 WebView2 不支持原生画中画');
      return false;
    }
    if (!findSwitchArrow(dir)) {
      // 精选等没有原生上下切换箭头的页面：不要退出正在播放的 PiP。
      showToast('当前页面不支持切换视频');
      return false;
    }
    state.lastSwitchAt = Date.now();
    var token = ++state.switchToken;
    state.switching = true;
    window.__DWD_PIP_SWITCHING__ = true;
    var oldVideo = state.video || document.pictureInPictureElement;
    var oldSrc = oldVideo ? (oldVideo.currentSrc || oldVideo.src || '') : '';
    console.log('[DouyinPip] switch start dir=' + dir);
    // 只有真正通过冷却/箭头检查并开始切条后才通知宿主固定窗口矩形。
    notifyPin(true);
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
    } catch (e) {}
    if (token !== state.switchToken) return false;
    triggerNativeSwitch(dir);
    var deadline = Date.now() + 6000;
    var next = null;
    var liveSkips = 0;
    // 从首次切条起算节流：即使直播卡还在滑入/滑出动画中，也至少等 700ms 再补点。
    var lastLiveActionAt = Date.now();
    while (Date.now() < deadline && token === state.switchToken) {
      await wait(120);
      if (token !== state.switchToken) return false;
      // 直播预告卡没有可接管 PiP 的普通点播视频。PiP 切换期间由本脚本
      // 单独负责跳过直播（10 号脚本看到 __DWD_PIP_SWITCHING__ 会暂停自动操作），
      // 主窗最小化时也不会留下无人处理的直播卡。
      if (visibleLiveCard()) {
        if (liveSkips < 3 && Date.now() - lastLiveActionAt >= 700) {
          liveSkips++;
          lastLiveActionAt = Date.now();
          console.log('[DouyinPip] live card detected, skip attempt=' + liveSkips);
          triggerNativeSwitch(dir);
          deadline = Math.max(deadline, Date.now() + 3500);
        }
        continue;
      }
      var cand = pickVideo(oldVideo, true);
      if (cand && cand.isConnected && !cand.ended && cand.readyState >= 2) { next = cand; break; }
      if (oldVideo && oldVideo.isConnected && !oldVideo.ended && oldVideo.readyState >= 2
        && (oldVideo.currentSrc || oldVideo.src || '') !== oldSrc) {
        next = oldVideo;
        break;
      }
    }
    if (token !== state.switchToken) return false;
    if (!next) {
      state.switching = false;
      window.__DWD_PIP_SWITCHING__ = false;
      state.video = null;
      notifyHost(false);
      renderButton();
      console.log('[DouyinPip] switch fail no candidate liveSkips=' + liveSkips);
      showToast(liveSkips > 0 ? '连续遇到直播，未找到可播放的视频' : (dir > 0 ? '没有找到下一视频' : '没有找到上一视频'));
      return false;
    }
    try {
      next.disablePictureInPicture = false;
      if (next.hasAttribute('disablepictureinpicture')) next.removeAttribute('disablepictureinpicture');
      try { await next.play(); } catch (e4) {}
      if (token !== state.switchToken) return false;
      notifyOrientation(next);
      await next.requestPictureInPicture();
      if (token !== state.switchToken || !state.enabled) {
        try { await document.exitPictureInPicture(); } catch (e6) {}
        state.video = null;
        state.switching = false;
        window.__DWD_PIP_SWITCHING__ = false;
        notifyHost(false);
        renderButton();
        return false;
      }
      state.video = next;
      state.switching = false;
      window.__DWD_PIP_SWITCHING__ = false;
      if (next.paused) { try { await next.play(); } catch (e5) {} }
      notifyHost(true);
      renderButton();
      console.log('[DouyinPip] switch ok ' + next.videoWidth + 'x' + next.videoHeight + ' liveSkips=' + liveSkips);
      return true;
    } catch (err) {
      state.switching = false;
      window.__DWD_PIP_SWITCHING__ = false;
      state.video = null;
      notifyHost(false);
      renderButton();
      console.log('[DouyinPip] switch fail ' + errorText(err));
      showToast('切换视频失败：' + errorText(err));
      return false;
    }
  }

  // Host calls this single command entry via CDP with userGesture. Keep it
  // non-writable/non-configurable so page scripts cannot replace it with
  // arbitrary code that would inherit the host-granted user activation.
  try {
    Object.defineProperty(window, '__DWD_PIP_CMD__', {
      value: function (direction) {
        return switchVideo(direction === 'prev' || direction === -1 ? -1 : 1);
      },
      writable: false,
      configurable: false,
      enumerable: false
    });
  } catch (e) {
    window.__DWD_PIP_CMD__ = function (direction) {
      return switchVideo(direction === 'prev' || direction === -1 ? -1 : 1);
    };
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
      notifyOrientation(video);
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
      if (!state.enabled) {
        try { var pe = document.exitPictureInPicture(); if (pe && pe.catch) pe.catch(function () {}); } catch (e) {}
        return;
      }
      state.video = v;
      notifyOrientation(v);
      notifyHost(true);
      renderButton();
    }, true);
    document.addEventListener('leavepictureinpicture', function () {
      if (document.pictureInPictureElement) return;
      if (state.switching) return;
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
