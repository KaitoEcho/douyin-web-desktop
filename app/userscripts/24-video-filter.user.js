// SPDX-License-Identifier: MIT
// ==UserScript==
// @name         Douyin Video Filter & Transform
// @version      1.1.0
// @description  Non-invasive CSS color filter and geometric transform controls for the active video, integrated into the unified companion dock
// @match        *://*.douyin.com/*
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (window.__DWD_VIDEO_FILTER_LOADED__) return;
  window.__DWD_VIDEO_FILTER_LOADED__ = true;

  var STORAGE_KEY = 'dwd_video_filter_v1';
  var DEFAULTS = {
    brightness: 100,
    contrast: 100,
    saturate: 100,
    hue: 0,
    blur: 0,
    scale: 100,
    rotate: 0,
    mirrorX: false,
    mirrorY: false
  };

  var enabled = !!(window.__DY_PREFS && window.__DY_PREFS.videoFilterEnabled === true);
  var cfg = loadConfig();
  var btn = null;
  var panel = null;
  var panelOpen = false;
  var styledVideo = null;

  function clamp(v, lo, hi, fallback) {
    var n = Number(v);
    if (!isFinite(n)) return fallback;
    return Math.max(lo, Math.min(hi, n));
  }

  function loadConfig() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return Object.assign({}, DEFAULTS);
      var parsed = JSON.parse(raw);
      return {
        brightness: clamp(parsed.brightness, 50, 200, 100),
        contrast: clamp(parsed.contrast, 50, 200, 100),
        saturate: clamp(parsed.saturate, 0, 200, 100),
        hue: clamp(parsed.hue, 0, 360, 0),
        blur: clamp(parsed.blur, 0, 10, 0),
        scale: clamp(parsed.scale, 50, 250, 100),
        rotate: ([0, 90, 180, 270].indexOf(Number(parsed.rotate)) >= 0) ? Number(parsed.rotate) : 0,
        mirrorX: !!parsed.mirrorX,
        mirrorY: !!parsed.mirrorY
      };
    } catch (e) {
      return Object.assign({}, DEFAULTS);
    }
  }

  function saveConfig() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  function isDefault() {
    return cfg.brightness === 100 && cfg.contrast === 100 && cfg.saturate === 100 &&
      cfg.hue === 0 && cfg.blur === 0 && cfg.scale === 100 &&
      cfg.rotate === 0 && !cfg.mirrorX && !cfg.mirrorY;
  }

  function buildFilterString() {
    var parts = [];
    if (cfg.brightness !== 100) parts.push('brightness(' + (cfg.brightness / 100).toFixed(2) + ')');
    if (cfg.contrast !== 100) parts.push('contrast(' + (cfg.contrast / 100).toFixed(2) + ')');
    if (cfg.saturate !== 100) parts.push('saturate(' + (cfg.saturate / 100).toFixed(2) + ')');
    if (cfg.hue !== 0) parts.push('hue-rotate(' + cfg.hue + 'deg)');
    if (cfg.blur > 0) parts.push('blur(' + cfg.blur.toFixed(1) + 'px)');
    return parts.join(' ');
  }

  function buildTransformString() {
    var parts = [];
    if (cfg.scale !== 100) parts.push('scale(' + (cfg.scale / 100).toFixed(2) + ')');
    if (cfg.rotate !== 0) parts.push('rotate(' + cfg.rotate + 'deg)');
    if (cfg.mirrorX) parts.push('scaleX(-1)');
    if (cfg.mirrorY) parts.push('scaleY(-1)');
    return parts.join(' ');
  }

  function findActiveVideo() {
    var activeContainer = document.querySelector('[data-e2e="feed-active-video"]');
    if (activeContainer) {
      var av = activeContainer.querySelector('video');
      if (av && av.isConnected) return av;
    }
    var vids = document.querySelectorAll('video');
    var best = null, bestScore = -1;
    var vw = window.innerWidth || 0, vh = window.innerHeight || 0;
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (!v.isConnected) continue;
      var r = v.getBoundingClientRect();
      var w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      var h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      var score = w * h + (!v.paused && !v.ended ? 2e5 : 0);
      if (score > bestScore) { bestScore = score; best = v; }
    }
    return best;
  }

  function clearVideoStyle(v) {
    if (!v) return;
    try {
      v.style.filter = '';
      v.style.transform = '';
      v.style.transformOrigin = '';
    } catch (e) {}
  }

  function updateButtonState() {
    if (window.__DWD_DOCK__) {
      window.__DWD_DOCK__.update('filter', {
        visible: !!enabled,
        active: enabled && !isDefault(),
        open: !!panelOpen,
        tip: (enabled && !isDefault()) ? '画面调色与变换（已生效）' : '画面调色与变换'
      });
    }
  }

  function applyToActiveVideo() {
    if (!enabled) {
      if (styledVideo) { clearVideoStyle(styledVideo); styledVideo = null; }
      updateButtonState();
      return;
    }
    var v = findActiveVideo();
    if (styledVideo && styledVideo !== v) clearVideoStyle(styledVideo);
    styledVideo = v;
    if (v) {
      if (isDefault()) {
        clearVideoStyle(v);
      } else {
        v.style.filter = buildFilterString();
        v.style.transform = buildTransformString();
        v.style.transformOrigin = 'center center';
      }
    }
    updateButtonState();
  }

  function ensureStyles() {
    if (document.getElementById('dwd-vf-style')) return;
    var s = document.createElement('style');
    s.id = 'dwd-vf-style';
    s.textContent = [
      '#dwd-vf-panel, #dwd-vf-panel *{box-sizing:border-box;}',
      '#dwd-vf-panel{position:fixed;right:var(--dwd-panel-ab-right,58px);bottom:76px;width:276px;max-width:calc(100vw - 84px);max-height:calc(100vh - 136px);overflow-y:auto;overscroll-behavior:contain;padding:16px;border-radius:14px;',
      'background:var(--dwd-glass-panel,rgba(22,24,35,.95));color:#f3f4f7;border:1px solid var(--dwd-glass-border,rgba(255,255,255,.10));box-shadow:0 0 0 1px rgba(0,0,0,.28),0 16px 40px -8px rgba(0,0,0,.52);',
      'z-index:2147483647;font:13px/1.45 "Segoe UI Variable","Microsoft YaHei UI",system-ui,sans-serif;display:none;backdrop-filter:blur(20px) saturate(160%);-webkit-backdrop-filter:blur(20px) saturate(160%);',
      'transition:right var(--dwd-float-duration,200ms) var(--dwd-float-ease,ease);}',
      '#dwd-vf-panel.is-open{display:block;}',
      '.dwd-vf-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;font-weight:600;font-size:15px;color:#f8f9fc;}',
      '.dwd-vf-reset{background:rgba(255,255,255,.08);color:#d7dbee;border:0;border-radius:8px;min-height:30px;padding:4px 10px;cursor:pointer;font-size:12px;font-weight:500;transition:background-color 140ms ease,color 140ms ease;}',
      '.dwd-vf-reset:hover{background:rgba(254,44,85,.22);color:#fff;}',
      '.dwd-vf-row{display:grid;grid-template-columns:56px 1fr 48px;align-items:center;gap:10px;margin-bottom:10px;}',
      '.dwd-vf-row label{color:#c9cee0;font-size:13px;}',
      '.dwd-vf-row input[type=range]{width:100%;accent-color:var(--dwd-accent,#fe2c55);cursor:pointer;}',
      '.dwd-vf-val{text-align:right;color:#8b92a6;font-size:12px;font-variant-numeric:tabular-nums;}',
      '.dwd-vf-actions{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap;}',
      '.dwd-vf-chip{flex:1 1 auto;min-height:32px;padding:6px 10px;border-radius:8px;border:0;background:rgba(255,255,255,.06);color:#e6e9f5;cursor:pointer;font-size:12px;font-weight:500;text-align:center;transition:background-color 140ms ease,color 140ms ease;}',
      '.dwd-vf-chip:hover{background:rgba(255,255,255,.12);}',
      '.dwd-vf-chip.is-on{background:var(--dwd-accent-soft,rgba(254,44,85,.20));color:#ff8ca4;}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(s);
  }

  function closePanel() {
    panelOpen = false;
    if (panel) panel.classList.remove('is-open');
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('filter', false);
    updateButtonState();
  }

  function renderPanel() {
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'dwd-vf-panel';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', '画面调色与变换');
      panel.addEventListener('click', function (e) { e.stopPropagation(); });
      panel.addEventListener('wheel', function (e) { e.stopPropagation(); }, { passive: true });
      document.body.appendChild(panel);
    }
    panel.innerHTML = '';
    var head = document.createElement('div');
    head.className = 'dwd-vf-head';
    var title = document.createElement('span');
    title.textContent = '画面调色与变换';
    var resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'dwd-vf-reset';
    resetBtn.textContent = '一键恢复';
    resetBtn.addEventListener('click', function () {
      cfg = Object.assign({}, DEFAULTS);
      saveConfig();
      applyToActiveVideo();
      renderPanel();
    });
    head.appendChild(title);
    head.appendChild(resetBtn);
    panel.appendChild(head);

    var sliders = [
      { key: 'brightness', label: '亮度', min: 50, max: 200, step: 5, unit: '%' },
      { key: 'contrast', label: '对比度', min: 50, max: 200, step: 5, unit: '%' },
      { key: 'saturate', label: '饱和度', min: 0, max: 200, step: 5, unit: '%' },
      { key: 'hue', label: '色相', min: 0, max: 360, step: 5, unit: '°' },
      { key: 'blur', label: '模糊', min: 0, max: 10, step: 0.5, unit: 'px' },
      { key: 'scale', label: '缩放', min: 50, max: 250, step: 5, unit: '%' }
    ];
    sliders.forEach(function (item) {
      var row = document.createElement('div');
      row.className = 'dwd-vf-row';
      var lab = document.createElement('label');
      lab.textContent = item.label;
      var inp = document.createElement('input');
      inp.type = 'range';
      inp.min = String(item.min);
      inp.max = String(item.max);
      inp.step = String(item.step);
      inp.value = String(cfg[item.key]);
      var val = document.createElement('span');
      val.className = 'dwd-vf-val';
      val.textContent = cfg[item.key] + item.unit;
      inp.addEventListener('input', function () {
        cfg[item.key] = Number(inp.value);
        val.textContent = cfg[item.key] + item.unit;
        saveConfig();
        applyToActiveVideo();
      });
      row.appendChild(lab);
      row.appendChild(inp);
      row.appendChild(val);
      panel.appendChild(row);
    });

    var actions = document.createElement('div');
    actions.className = 'dwd-vf-actions';

    var rotBtn = document.createElement('button');
    rotBtn.type = 'button';
    rotBtn.className = 'dwd-vf-chip' + (cfg.rotate ? ' is-on' : '');
    rotBtn.textContent = '旋转 ' + cfg.rotate + '°';
    rotBtn.addEventListener('click', function () {
      cfg.rotate = (cfg.rotate + 90) % 360;
      saveConfig();
      applyToActiveVideo();
      renderPanel();
    });

    var mxBtn = document.createElement('button');
    mxBtn.type = 'button';
    mxBtn.className = 'dwd-vf-chip' + (cfg.mirrorX ? ' is-on' : '');
    mxBtn.textContent = '水平镜像';
    mxBtn.addEventListener('click', function () {
      cfg.mirrorX = !cfg.mirrorX;
      saveConfig();
      applyToActiveVideo();
      renderPanel();
    });

    var myBtn = document.createElement('button');
    myBtn.type = 'button';
    myBtn.className = 'dwd-vf-chip' + (cfg.mirrorY ? ' is-on' : '');
    myBtn.textContent = '垂直镜像';
    myBtn.addEventListener('click', function () {
      cfg.mirrorY = !cfg.mirrorY;
      saveConfig();
      applyToActiveVideo();
      renderPanel();
    });

    actions.appendChild(rotBtn);
    actions.appendChild(mxBtn);
    actions.appendChild(myBtn);
    panel.appendChild(actions);
  }

  function applyEnabled(next) {
    enabled = !!next;
    if (!enabled) {
      closePanel();
      if (styledVideo) { clearVideoStyle(styledVideo); styledVideo = null; }
    } else {
      applyToActiveVideo();
    }
    updateButtonState();
  }

  function mount() {
    if (btn || !document.body) return;
    ensureStyles();
    var filterSvg = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6h3.5m4 0h5.5M3.5 10h8m4 0h1M3.5 14h2.5m4 0h6.5"/><circle cx="9" cy="6" r="1.8"/><circle cx="13.5" cy="10" r="1.8"/><circle cx="8" cy="14" r="1.8"/></svg>';
    if (window.__DWD_DOCK__) {
      btn = window.__DWD_DOCK__.register({
        id: 'filter',
        domId: 'dwd-vf-btn',
        group: 'video',
        order: 10,
        tip: '画面调色与变换',
        iconHtml: filterSvg,
        visible: !!enabled,
        onClick: function () {
          if (panelOpen) {
            closePanel();
            return;
          }
          try { window.dispatchEvent(new CustomEvent('dwd-popup-open', { detail: { id: 'video-filter' } })); } catch (err) {}
          renderPanel();
          panel.classList.add('is-open');
          panelOpen = true;
          window.__DWD_DOCK__.setPopupOpen('filter', true);
          updateButtonState();
        }
      });
    }
    updateButtonState();

    document.addEventListener('click', function () {
      if (panelOpen) closePanel();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && panelOpen) closePanel();
    });
    document.addEventListener('play', function () {
      if (enabled) applyToActiveVideo();
    }, true);
    document.addEventListener('loadedmetadata', function () {
      if (enabled) applyToActiveVideo();
    }, true);
    window.addEventListener('dwd-popup-open', function (ev) {
      var id = (ev && ev.detail && typeof ev.detail === 'object') ? ev.detail.id : (ev && ev.detail);
      if (id === 'video-filter') return;
      if (panelOpen) closePanel();
    });
    window.addEventListener('dwd-float-placement', function (ev) {
      var pl = ev && ev.detail && ev.detail.placement;
      if ((pl === 'modal' || pl === 'overlay') && panelOpen) closePanel();
    });
    window.addEventListener('dwd-video-filter-settings', function (ev) {
      if (ev && ev.detail && typeof ev.detail.enabled === 'boolean') applyEnabled(ev.detail.enabled);
    });
    window.addEventListener('dwd-prefs-refreshed', function (ev) {
      var p = (ev && ev.detail) || window.__DY_PREFS || {};
      applyEnabled(p.videoFilterEnabled === true);
    });
    if (enabled) applyToActiveVideo();
  }

  window.__DWD_VIDEO_FILTER__ = {
    getConfig: function () { return Object.assign({}, cfg); },
    buildFilterString: buildFilterString,
    buildTransformString: buildTransformString,
    isDefault: isDefault
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
})();
