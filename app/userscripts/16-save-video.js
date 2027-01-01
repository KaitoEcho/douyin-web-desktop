/* SPDX-License-Identifier: MIT - Copyright (c) 2026 YG */
/* 保存当前作品 v3.6：内容选择面板 + 默认选项设置（齿轮）+ 六项资源 + 真实下载反馈 + 解析接口设置 */
(function () {
  'use strict';
  if (window.top !== window.self) return;
  var VERSION = '3.6';
  var btn = null, panel = null, settings = null, settingsHint = null, snap = null, activeAnchor = null;
  var activeDownloads = 0, flashTimer = null;

  var DEFAULTS = { media: true, music: false, cover: false, music_cover: false, avatar: false, text: false };
  var KEYS = ['media', 'music', 'cover', 'music_cover', 'avatar', 'text'];
  var DEFAULT_PARSE_API = 'https://parse.rcuts.com:8443/v1/parse';

  function normalize(o) {
    var out = {};
    KEYS.forEach(function (k) {
      out[k] = (o && typeof o[k] === 'boolean') ? o[k] : DEFAULTS[k];
    });
    var dis = (o && Array.isArray(o.disabled_scripts)) ? o.disabled_scripts : [];
    out.disabled_scripts = dis.filter(function (x) { return typeof x === 'string'; });
    out.parseApi = (o && typeof o.parseApi === 'string') ? o.parseApi : '';
    return out;
  }
  var prefs = normalize(window.__DY_PREFS || null);
  function syncFromLivePrefs() {
    var live = normalize(window.__DY_PREFS || null);
    prefs = live;
    if (settings && settings.style.display !== 'none') {
      applyChecked(settings, prefs);
      var apiEl = settings.querySelector('input[data-parse-api]');
      if (apiEl && document.activeElement !== apiEl) apiEl.value = prefs.parseApi || '';
    }
    if (panel && panel.style.display !== 'none') applyChecked(panel, prefs);
  }
  window.addEventListener('dwd-prefs-refreshed', syncFromLivePrefs);

  function area(el) {
    var r = el.getBoundingClientRect();
    var w = Math.max(0, Math.min(r.right, window.innerWidth) - Math.max(r.left, 0));
    var h = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
    return w * h;
  }
  function descOf(el) {
    var scope = (el && el.closest && el.closest('[data-e2e="feed-item"]')) || document;
    var d = scope.querySelector('[data-e2e="video-desc"], [data-e2e="browse-video-desc"]');
    if (!d) d = document.querySelector('[data-e2e="video-desc"], [data-e2e="browse-video-desc"]');
    return d ? d.textContent.trim() : '';
  }

  /* ---- 作品上下文（v3.4）----
   * 规则：
   *  1) 候选必须属于当前路由：lastClick 带 pathname，切路由即失效。
   *  2) 播放器宿主 ID 优先取 <a href="/video/…">（渲染态），其次属性（可能被 React 复用后滞留）。
   *  3) 无 URL 作品标识、无作品浮层时，只接受"正在播放"的可见播放器 —— 隐藏/暂停的残留不算。
   *  4) 多源冲突又无权威来源 → 拒绝，绝不回退到旧上下文。
   */
  var lastClick = null;     // { id, ts, path }
  var lastPath = location.pathname;

  function idLike(s) { return /^\d{8,}$/.test(String(s || '')); }

  function attrsOf(el) {
    if (!el || !el.getAttribute) return '';
    var v = el.getAttribute('data-e2e-vid') || el.getAttribute('data-aweme-id') ||
            el.getAttribute('data-vid') || el.getAttribute('data-id');
    return idLike(v) ? String(v) : '';
  }

  function urlIds() {
    var out = [];
    var m = location.search.match(/[?&]modal_id=(\d{8,})/);
    if (m) out.push({ id: m[1], via: 'url:modal_id' });
    var p = location.pathname.match(/\/video\/(\d{8,})/) || location.pathname.match(/\/note\/(\d{8,})/);
    if (p) out.push({ id: p[1], via: 'url:path' });
    var v = location.search.match(/[?&]vid=(\d{8,})/);
    if (v) out.push({ id: v[1], via: 'url:vid' });
    return out;
  }

  /* 宿主：href 优先（渲染态更可信），attr 次之；两者不一致时用 href 并记录 */
  function hostOf(v) {
    var n = v, byHref = null, byAttr = null;
    for (var i = 0; i < 14 && n; i++) {
      if (!byAttr) { var a = attrsOf(n); if (a) byAttr = { id: a, el: n }; }
      if (!byHref && n.getAttribute) {
        var h = n.getAttribute('href');
        if (h) {
          var m = String(h).match(/\/video\/(\d{8,})/) || String(h).match(/[?&]modal_id=(\d{8,})/);
          if (m) byHref = { id: m[1], el: n };
        }
      }
      n = n.parentElement;
    }
    if (byHref) return { id: byHref.id, el: byHref.el, via: 'href', attrDisagree: (byAttr && byAttr.id !== byHref.id) ? byAttr.id : '' };
    return byAttr ? { id: byAttr.id, el: byAttr.el, via: 'attr', attrDisagree: '' } : null;
  }

  function onScreen(v) {
    var r = v.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) return false;
    var w = Math.max(0, Math.min(r.right, window.innerWidth) - Math.max(r.left, 0));
    var h = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
    return (w * h) >= (r.width * r.height) * 0.3;
  }

  /* 只有"内部真的含播放器"的可见浮层或全屏容器才算作品浮层；登录弹窗等一律忽略 */
  function dialogScope() {
    var fs = document.fullscreenElement;
    if (fs && fs.querySelector && fs.querySelector('video')) return fs;
    var priority = document.querySelectorAll('.modalPlayer, .isCssFullScreen, .xgplayer-is-cssfullscreen');
    for (var pi = 0; pi < priority.length && pi < 12; pi++) {
      var pe = priority[pi];
      var pr = pe.getBoundingClientRect();
      if (pr.width <= 0 || pr.height <= 0) continue;
      if (!pe.querySelector('video')) continue;
      return pe;
    }
    var list = document.querySelectorAll('[role="dialog"], [data-e2e="video-detail"], [class*="modal"], [class*="Modal"]');
    for (var i = 0; i < list.length && i < 24; i++) {
      var d = list[i];
      var r = d.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (!d.querySelector('video')) continue;
      return d;
    }
    return null;
  }

  function overlayHost() {
    var fs = document.fullscreenElement;
    return (fs && fs.appendChild) ? fs : (document.body || document.documentElement);
  }

  function ensureMountedInHost(el) {
    if (!el) return;
    var host = overlayHost();
    if (host && el.parentElement !== host) host.appendChild(el);
  }

  function resolveCurrent() {
    var allVideos = document.querySelectorAll('video');
    var out = { videos: allVideos.length, candidates: [], chosen: null,
                conflict: false, note: '', page: location.pathname };

    if (location.pathname !== lastPath) {      // SPA 切路由：旧点击上下文立即作废
      lastPath = location.pathname;
      lastClick = null;
    }

    urlIds().forEach(function (c) { out.candidates.push({ id: c.id, via: c.via }); });
    var hasUrl = out.candidates.length > 0;

    var act = document.querySelector('[data-e2e="feed-active-video"][data-e2e-vid]');
    if (act) {
      var ar = act.getBoundingClientRect();
      if (ar.width > 0 && ar.height > 0) out.candidates.push({ id: act.getAttribute('data-e2e-vid'), via: 'feed-active-video' });
      else out.note = 'active-hidden';
    }

    var scope = dialogScope();
    var scopedVideos = scope ? scope.querySelectorAll('video') : allVideos;
    var best = null, skipped = 0;
    for (var i = 0; i < scopedVideos.length; i++) {
      var v = scopedVideos[i];
      if (!onScreen(v)) { skipped++; continue; }
      var h = hostOf(v);
      if (!h && window.__DWD_AWEME_CACHE__ && typeof window.__DWD_AWEME_CACHE__.resolveFromFiber === 'function') {
        try {
          var f = window.__DWD_AWEME_CACHE__.resolveFromFiber(v);
          if (f && idLike(f.id)) h = { id: String(f.id), el: v, via: 'fiber', attrDisagree: '' };
        } catch (e) {}
      }
      if (!h) { skipped++; continue; }
      var playing = !v.paused && !v.ended && v.currentTime > 0;
      /* 无 URL 标识、无浮层时：播放中的才算"当前作品"，否则视为残留播放器 */
      if (!hasUrl && !scope && !playing) { skipped++; continue; }
      var a = area(v);
      var score = a + (playing ? 5e5 : 0);
      if (!best || score > best.score) {
        best = { id: h.id, via: (scope ? 'dialog-video' : (h.via === 'href' ? 'video-href' : (h.via === 'fiber' ? 'video-fiber' : 'video-attr'))),
                 score: score, el: v, playing: playing, attrDisagree: h.attrDisagree };
      }
    }
    if (best) {
      out.candidates.push({ id: best.id, via: best.via });
      out.play = best.playing;
      if (best.attrDisagree) out.note = (out.note ? out.note + ';' : '') + 'attr-stale:' + best.attrDisagree;
    }
    out.bestEl = best ? best.el : null;
    out.scope = scope;
    out.skipped = skipped;

    if (lastClick && lastClick.path === location.pathname && Date.now() - lastClick.ts < 30000) {
      out.candidates.push({ id: lastClick.id, via: 'recent-click' });
    }

    var ids = [];
    out.candidates.forEach(function (c) { if (c.id && ids.indexOf(c.id) < 0) ids.push(c.id); });
    out.ids = ids;

    var PRI = { 'url:path': 100, 'url:modal_id': 96, 'url:vid': 94, 'dialog-video': 92,
                'feed-active-video': 85, 'video-href': 70, 'video-fiber': 68, 'video-attr': 65, 'recent-click': 30 };
    var ranked = out.candidates.filter(function (c) { return c.id; }).sort(function (a, b) {
      return (PRI[b.via] || 0) - (PRI[a.via] || 0);
    });

    if (ids.length === 1) {
      out.chosen = { id: ids[0], via: (ranked[0] && ranked[0].via) || 'single' };
    } else if (ids.length > 1) {
      var top = ranked[0];
      var authoritative = top && (top.via.indexOf('url:') === 0 || top.via === 'dialog-video');
      if (authoritative) {
        out.chosen = { id: top.id, via: top.via };
        out.note = (out.note ? out.note + ';' : '') + 'dom-disagrees:' + ids.filter(function (x) { return x !== top.id; }).join(',');
      } else {
        /* 无权威来源 + 候选互相矛盾（典型：跨页面残留 vs 当前播放）→ 拒绝，不猜 */
        out.conflict = true;
        out.note = (out.note ? out.note + ';' : '') + 'multi:' + ids.join(',');
      }
    }
    return out;
  }

  document.addEventListener('click', function (e) {
    var n = e.target;
    for (var i = 0; i < 14 && n; i++) {
      var id = attrsOf(n);
      if (id) { lastClick = { id: id, ts: Date.now(), path: location.pathname }; return; }
      var href = n.getAttribute && n.getAttribute('href');
      if (href) {
        var m = String(href).match(/\/video\/(\d{8,})/) || String(href).match(/[?&]modal_id=(\d{8,})/);
        if (m) { lastClick = { id: m[1], ts: Date.now(), path: location.pathname }; return; }
      }
      n = n.parentElement;
    }
  }, true);

  function toast(msg, ms) {
    var t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);padding:12px 18px;' +
      'background:rgba(20,20,20,.92);color:#fff;border-radius:10px;font:14px/1.5 system-ui;z-index:2147483647;' +
      'box-shadow:0 6px 24px rgba(0,0,0,.45);pointer-events:none';
    overlayHost().appendChild(t);
    setTimeout(function () { t.remove(); }, ms || 2400);
  }
  function flash(txt, sticky) {
    if (!btn) return;
    if (flashTimer) { clearTimeout(flashTimer); flashTimer = null; }
    if (window.__DWD_DOCK__) {
      window.__DWD_DOCK__.update('download', {
        badge: txt === '\u2B07' ? '' : txt,
        active: activeDownloads > 0 || txt === '\u2713'
      });
      if (!sticky) {
        flashTimer = setTimeout(function () {
          flashTimer = null;
          window.__DWD_DOCK__.update('download', {
            badge: activeDownloads > 0 ? '\u2026' : '',
            active: activeDownloads > 0
          });
        }, 1600);
      }
      return;
    }
    btn.textContent = txt;
    if (!sticky) {
      flashTimer = setTimeout(function () {
        flashTimer = null;
        if (btn) btn.textContent = activeDownloads > 0 ? '\u2026' : '\u2B07';
      }, 1600);
    }
  }

  var OPTS = [
    { k: 'media', label: '视频 / 图文', hint: '原片 · 全部原图' },
    { k: 'music', label: '背景音乐', hint: '.mp3' },
    { k: 'cover', label: '视频封面', hint: '作品封面图' },
    { k: 'music_cover', label: '音乐封面', hint: '音乐封面图' },
    { k: 'avatar', label: '作者头像', hint: '头像图' },
    { k: 'text', label: '视频文案', hint: '.txt' }
  ];

  function boxes(scope) {
    return scope ? [].slice.call(scope.querySelectorAll('input[type="checkbox"][data-k]')) : [];
  }
  function collectSettings() {
    var next = Object.assign({}, window.__DY_PREFS || {}, normalize(readChecked(settings)));
    var cur = (window.__DY_PREFS && Array.isArray(window.__DY_PREFS.disabled_scripts))
      ? window.__DY_PREFS.disabled_scripts
      : (prefs.disabled_scripts || []);
    next.disabled_scripts = cur.slice();
    var api = settings.querySelector('input[data-parse-api]');
    next.parseApi = api ? api.value.trim() : '';
    return next;
  }
  function setAll(scope, v) { boxes(scope).forEach(function (b) { b.checked = v; }); }
  function readChecked(scope) {
    var o = {};
    boxes(scope).forEach(function (b) { o[b.getAttribute('data-k')] = b.checked; });
    return o;
  }
  function applyChecked(scope, obj) {
    boxes(scope).forEach(function (b) {
      var k = b.getAttribute('data-k');
      b.checked = typeof obj[k] === 'boolean' ? obj[k] : DEFAULTS[k];
    });
  }
  function selected() {
    return boxes(panel).filter(function (b) { return b.checked; }).map(function (b) { return b.getAttribute('data-k'); });
  }
  function resetSettingsHint() {
    if (!settingsHint) return;
    settingsHint.textContent = '修改后需点「保存默认选项」才会生效';
    settingsHint.style.color = '';
  }
  function resolveAnchorEl(triggerEl) {
    if (triggerEl && triggerEl.id === 'dwd-modal-dl-btn' && triggerEl.isConnected) return triggerEl;
    var root = document.documentElement;
    if (root && root.classList && root.classList.contains('dwd-placement-modal')) {
      var mb = document.getElementById('dwd-modal-dl-btn');
      if (mb && mb.isConnected) return mb;
    }
    return null;
  }

  function clearPanelAnchorStyle(el) {
    if (!el || !el.style) return;
    el.style.left = '';
    el.style.right = '';
    el.style.bottom = '';
    el.style.top = '';
  }

  function positionAnchoredPanels() {
    if (!panel || panel.style.display !== 'block') return;
    var anchor = resolveAnchorEl(activeAnchor);
    if (!anchor || typeof anchor.getBoundingClientRect !== 'function') {
      clearPanelAnchorStyle(panel);
      if (settings) clearPanelAnchorStyle(settings);
      return;
    }
    var r = anchor.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) {
      clearPanelAnchorStyle(panel);
      if (settings) clearPanelAnchorStyle(settings);
      return;
    }
    var vw = window.innerWidth || 1280;
    var vh = window.innerHeight || 720;
    var margin = 12;
    var gap = 10;
    var panelW = panel.offsetWidth || 268;
    var panelLeft = Math.round(r.left + r.width / 2 - panelW / 2);
    panelLeft = Math.max(margin, Math.min(Math.max(margin, vw - panelW - margin), panelLeft));
    var panelBottom = Math.max(margin, Math.min(Math.max(margin, vh - 120), Math.round(vh - r.top + gap)));

    panel.style.left = panelLeft + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = panelBottom + 'px';
    panel.style.top = 'auto';

    if (settings && settings.style.display === 'block') {
      var setW = settings.offsetWidth || 260;
      var setLeft = panelLeft - setW - gap;
      if (setLeft < margin) {
        var rightSide = panelLeft + panelW + gap;
        setLeft = (rightSide + setW <= vw - margin) ? rightSide : Math.max(margin, Math.min(Math.max(margin, vw - setW - margin), panelLeft));
      }
      settings.style.left = Math.round(setLeft) + 'px';
      settings.style.right = 'auto';
      settings.style.bottom = panelBottom + 'px';
      settings.style.top = 'auto';
    }
  }

  function closeSettings() {
    if (settings) {
      settings.style.display = 'none';
      clearPanelAnchorStyle(settings);
    }
    resetSettingsHint();
  }
  function close() {
    closeSettings();
    if (panel) {
      panel.style.display = 'none';
      clearPanelAnchorStyle(panel);
    }
    snap = null;
    activeAnchor = null;
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('download', false);
  }

  function ensureDlStyles() {
    if (document.getElementById('dwd-dl-style')) return;
    var s = document.createElement('style');
    s.id = 'dwd-dl-style';
    s.textContent = [
      '#dwd-dl-panel, #dwd-dl-settings, #dwd-dl-panel *, #dwd-dl-settings * { box-sizing: border-box; }',
      '#dwd-dl-panel, #dwd-dl-settings {',
      '  position: fixed; bottom: 76px; max-height: calc(100vh - 136px); max-width: calc(100vw - 84px);',
      '  overflow-y: auto; overscroll-behavior: contain; padding: 16px;',
      '  background: var(--dwd-glass-panel, rgba(22,24,35,.95));',
      '  backdrop-filter: blur(20px) saturate(160%); -webkit-backdrop-filter: blur(20px) saturate(160%);',
      '  border: 1px solid var(--dwd-glass-border, rgba(255,255,255,.10)); border-radius: 14px;',
      '  color: #f3f4f7; font: 13px/1.5 "Segoe UI Variable","Microsoft YaHei UI",system-ui,sans-serif;',
      '  z-index: 2147483647; box-shadow: 0 0 0 1px rgba(0,0,0,.28), 0 16px 40px -8px rgba(0,0,0,.52);',
      '  display: none; transition: right var(--dwd-float-duration, 200ms) var(--dwd-float-ease, ease);',
      '}',
      '#dwd-dl-panel { right: var(--dwd-panel-dl-right, 58px); width: 268px; }',
      '#dwd-dl-settings { right: calc(var(--dwd-panel-dl-right, 58px) + 278px); width: 260px; }',
      '.dwd-dl-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }',
      '.dwd-dl-title { font-size: 15px; font-weight: 600; color: #f8f9fc; line-height: 1.3; }',
      '.dwd-dl-gear {',
      '  appearance: none; border: 0; width: 32px; height: 32px; padding: 0; border-radius: 8px;',
      '  display: inline-flex; align-items: center; justify-content: center; cursor: pointer;',
      '  background: transparent; color: #a9b0c2; transition: background-color 140ms ease, color 140ms ease;',
      '}',
      '.dwd-dl-gear:hover, .dwd-dl-gear:focus-visible { background: rgba(255,255,255,.09); color: #fff; outline: none; }',
      '.dwd-dl-gear svg { width: 16px; height: 16px; display: block; }',
      '.dwd-dl-row {',
      '  display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 6px 8px;',
      '  border-radius: 8px; cursor: pointer; transition: background-color 120ms ease;',
      '}',
      '.dwd-dl-row:hover { background: rgba(255,255,255,.06); }',
      '.dwd-dl-row input[type="checkbox"] { accent-color: var(--dwd-accent, #fe2c55); width: 15px; height: 15px; margin: 0; flex: none; cursor: pointer; }',
      '.dwd-dl-row-label { color: #eef0f6; font-size: 13px; font-weight: 500; }',
      '.dwd-dl-row-hint { color: #8b92a6; font-size: 12px; margin-left: 6px; }',
      '.dwd-dl-btn {',
      '  appearance: none; border: 0; min-height: 34px; padding: 7px 10px; border-radius: 8px;',
      '  cursor: pointer; font: 600 13px/1.2 inherit; transition: background-color 140ms ease, color 140ms ease;',
      '  background: rgba(255,255,255,.09); color: #eef0f6;',
      '}',
      '.dwd-dl-btn:hover { background: rgba(255,255,255,.15); color: #fff; }',
      '.dwd-dl-btn.is-primary { background: var(--dwd-accent, #fe2c55); color: #fff; }',
      '.dwd-dl-btn.is-primary:hover { background: #ff4468; }',
      '.dwd-dl-btn:disabled { background: rgba(255,255,255,.05); color: #7e8494; cursor: not-allowed; }',
      '.dwd-dl-actions { display: flex; gap: 8px; margin-top: 8px; }',
      '.dwd-dl-actions-top { margin-top: 14px; }',
      '.dwd-dl-group { margin-top: 12px; padding: 10px; border-radius: 8px; background: rgba(255,255,255,.04); }',
      '.dwd-dl-group-title { font-size: 12px; font-weight: 500; color: #a9b0c2; margin-bottom: 6px; }',
      '.dwd-dl-input {',
      '  width: 100%; min-height: 34px; padding: 6px 9px; border-radius: 8px;',
      '  border: 1px solid rgba(255,255,255,.12); background: rgba(0,0,0,.22); color: #f3f4f7;',
      '  font: 12px/1.4 inherit; outline: none; transition: border-color 140ms ease, box-shadow 140ms ease;',
      '}',
      '.dwd-dl-input:focus { border-color: var(--dwd-accent, #fe2c55); box-shadow: 0 0 0 2px rgba(254,44,85,.18); }',
      '.dwd-dl-input.is-invalid { border-color: #ff6b81; box-shadow: 0 0 0 2px rgba(255,107,129,.2); }',
      '.dwd-dl-field-err { margin-top: 5px; color: #ff8ca4; font-size: 12px; line-height: 1.4; display: none; }',
      '.dwd-dl-field-err.is-show { display: block; }',
      '.dwd-dl-note { font-size: 12px; color: #8b92a6; line-height: 1.45; margin-top: 6px; }',
      '.dwd-dl-path { font-size: 12px; color: #d7dbee; word-break: break-all; line-height: 1.45; margin-bottom: 8px; }',
      '.dwd-dl-hint { font-size: 12px; color: #8b92a6; margin-top: 8px; line-height: 1.45; }',
      '@media (max-width: 640px) { #dwd-dl-settings { right: var(--dwd-panel-dl-right, 58px); bottom: 112px; } }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(s);
  }

  function mkBtn(text, primary, fn, parent, flex) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'dwd-dl-btn' + (primary ? ' is-primary' : '');
    b.textContent = text;
    b.style.flex = String(flex === undefined ? 1 : flex);
    b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); fn(); });
    parent.appendChild(b);
    return b;
  }

  function row(o, scope) {
    var r = document.createElement('label');
    r.className = 'dwd-dl-row';
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.setAttribute('data-k', o.k);
    var t = document.createElement('span');
    var lbl = document.createElement('span');
    lbl.className = 'dwd-dl-row-label';
    lbl.textContent = o.label;
    var hnt = document.createElement('span');
    hnt.className = 'dwd-dl-row-hint';
    hnt.textContent = o.hint;
    t.appendChild(lbl);
    t.appendChild(hnt);
    r.appendChild(cb); r.appendChild(t);
    scope.appendChild(r);
    return cb;
  }

  function buildSettings() {
    if (settings) return settings;
    ensureDlStyles();
    settings = document.createElement('div');
    settings.id = 'dwd-dl-settings';
    settings.setAttribute('role', 'dialog');
    settings.setAttribute('aria-label', '默认下载选项');
    settings.addEventListener('click', function (e) { e.stopPropagation(); });
    ['pointerdown', 'mousedown'].forEach(function (evName) {
      settings.addEventListener(evName, function (e) { e.stopPropagation(); });
    });
    settings.addEventListener('wheel', function (e) { e.stopPropagation(); }, { passive: true });

    var head = document.createElement('div');
    head.className = 'dwd-dl-head';
    var headTitle = document.createElement('div');
    headTitle.className = 'dwd-dl-title';
    headTitle.textContent = '默认下载选项';
    head.appendChild(headTitle);
    settings.appendChild(head);

    OPTS.forEach(function (o) { row(o, settings); });

    settingsHint = document.createElement('div');
    settingsHint.className = 'dwd-dl-hint';
    resetSettingsHint();
    settings.appendChild(settingsHint);

    // 下载解析接口（无边框微底色分组 + blur 就地校验）
    var parseWrap = document.createElement('div');
    parseWrap.className = 'dwd-dl-group';
    var apiTitle = document.createElement('div');
    apiTitle.className = 'dwd-dl-group-title';
    apiTitle.textContent = '下载解析接口（留空使用默认）';
    parseWrap.appendChild(apiTitle);
    var apiInput = document.createElement('input');
    apiInput.type = 'text';
    apiInput.className = 'dwd-dl-input';
    apiInput.setAttribute('data-parse-api', '1');
    apiInput.placeholder = DEFAULT_PARSE_API;
    apiInput.spellcheck = false;
    parseWrap.appendChild(apiInput);
    var apiErr = document.createElement('div');
    apiErr.className = 'dwd-dl-field-err';
    apiErr.textContent = '地址格式无效：请以 http:// 或 https:// 开头';
    parseWrap.appendChild(apiErr);
    var validateApi = function () {
      var val = apiInput.value.trim();
      var bad = !!(val && !/^https?:\/\//i.test(val));
      apiInput.classList.toggle('is-invalid', bad);
      apiErr.classList.toggle('is-show', bad);
      return !bad;
    };
    apiInput.addEventListener('blur', validateApi);
    apiInput.addEventListener('input', function () { if (apiInput.classList.contains('is-invalid')) validateApi(); });
    var apiNote = document.createElement('div');
    apiNote.className = 'dwd-dl-note';
    apiNote.textContent = '仅支持 http(s) 地址；使用下载时会把作品链接发送给该接口。';
    parseWrap.appendChild(apiNote);
    settings.appendChild(parseWrap);

    // 保存位置（无边框微底色分组）
    var dirWrap = document.createElement('div');
    dirWrap.className = 'dwd-dl-group';
    var dirTitle = document.createElement('div');
    dirTitle.className = 'dwd-dl-group-title';
    dirTitle.textContent = '保存位置';
    var dirPath = document.createElement('div');
    dirPath.className = 'dwd-dl-path';
    dirPath.textContent = window.__DVD_SAVE_DIR || '(默认)';
    dirWrap.appendChild(dirTitle);
    dirWrap.appendChild(dirPath);
    mkBtn('更改文件夹', false, function () {
      if (typeof window.__dyPickDir !== 'function') { toast('当前宿主不支持更改目录'); return; }
      toast('请在弹出的窗口中选择文件夹');
      window.__dyPickDir().then(function (p) {
        if (!p) { toast('已取消，未修改'); return; }
        return window.__dySetDir(p).then(function (r) {
          if (r && r.ok) {
            dirPath.textContent = r.dir;
            window.__DVD_SAVE_DIR = r.dir;
            if (window.__DY_PREFS && typeof window.__DY_PREFS === 'object') window.__DY_PREFS.saveDir = r.dir;
            toast('已保存到 ' + r.dir);
          } else { toast('无法使用该文件夹：' + ((r && r.err) || '未知错误')); }
        });
      }).catch(function (e) { toast('选择失败：' + e.message); });
    }, dirWrap);
    settings.appendChild(dirWrap);

    var r1 = document.createElement('div');
    r1.className = 'dwd-dl-actions dwd-dl-actions-top';
    mkBtn('保存默认选项', true, function () {
      if (!validateApi()) {
        apiInput.focus();
        toast('请先修正解析接口地址');
        return;
      }
      var next = collectSettings();
      Promise.resolve().then(function () {
        return window.__dySetPrefs(JSON.stringify(next));
      }).then(function (ok) {
        if (ok === false) {
          toast('保存失败');
          return;
        }
        prefs = next;
        window.__DY_PREFS = Object.assign({}, window.__DY_PREFS || {}, next);
        toast('默认选项已保存');
        console.log('[DouyinSave] prefs saved ' + JSON.stringify(next));
      }).catch(function (e) {
        console.log('[DouyinSave] prefs save fail ' + (e && e.message ? e.message : String(e)));
        toast('保存失败');
      });
      closeSettings();
    }, r1, 1.4);
    settings.appendChild(r1);

    var r2 = document.createElement('div');
    r2.className = 'dwd-dl-actions';
    mkBtn('恢复默认', false, function () {
      applyChecked(settings, DEFAULTS);
      var apiEl = settings.querySelector('input[data-parse-api]');
      if (apiEl) { apiEl.value = ''; validateApi(); }
      settingsHint.textContent = '已填入默认值，点「保存默认选项」后生效';
      settingsHint.style.color = '#ff8ca4';
    }, r2);
    mkBtn('取消', false, function () { closeSettings(); }, r2);
    settings.appendChild(r2);

    overlayHost().appendChild(settings);
    return settings;
  }

  function buildPanel() {
    if (panel) return panel;
    ensureDlStyles();
    panel = document.createElement('div');
    panel.id = 'dwd-dl-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '选择下载内容');
    panel.addEventListener('click', function (e) { e.stopPropagation(); });
    ['pointerdown', 'mousedown'].forEach(function (evName) {
      panel.addEventListener(evName, function (e) { e.stopPropagation(); });
    });
    panel.addEventListener('wheel', function (e) { e.stopPropagation(); }, { passive: true });

    var head = document.createElement('div');
    head.className = 'dwd-dl-head';
    var h = document.createElement('div');
    h.className = 'dwd-dl-title';
    h.textContent = '选择下载内容';
    var gear = document.createElement('button');
    gear.type = 'button';
    gear.className = 'dwd-dl-gear';
    gear.title = '默认下载选项';
    gear.setAttribute('aria-label', '默认下载选项');
    gear.innerHTML = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="2.6"/><path d="M16.2 12.1a1.2 1.2 0 0 0 .24 1.32l.05.05a1.5 1.5 0 1 1-2.12 2.12l-.05-.05a1.2 1.2 0 0 0-1.32-.24 1.2 1.2 0 0 0-.72 1.1v.14a1.5 1.5 0 0 1-3 0v-.07a1.2 1.2 0 0 0-.78-1.1 1.2 1.2 0 0 0-1.32.24l-.05.05a1.5 1.5 0 1 1-2.12-2.12l.05-.05a1.2 1.2 0 0 0 .24-1.32 1.2 1.2 0 0 0-1.1-.72H3.8a1.5 1.5 0 0 1 0-3h.07a1.2 1.2 0 0 0 1.1-.78 1.2 1.2 0 0 0-.24-1.32l-.05-.05A1.5 1.5 0 1 1 6.8 4.46l.05.05a1.2 1.2 0 0 0 1.32.24h.06a1.2 1.2 0 0 0 .72-1.1V3.8a1.5 1.5 0 0 1 3 0v.07a1.2 1.2 0 0 0 .72 1.1 1.2 1.2 0 0 0 1.32-.24l.05-.05a1.5 1.5 0 1 1 2.12 2.12l-.05.05a1.2 1.2 0 0 0-.24 1.32v.06a1.2 1.2 0 0 0 1.1.72h.14a1.5 1.5 0 0 1 0 3h-.07a1.2 1.2 0 0 0-1.1.72Z"/></svg>';
    gear.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      var s = buildSettings();
      ensureMountedInHost(s);
      if (s.style.display === 'block') { closeSettings(); return; }
      resetSettingsHint();
      applyChecked(s, prefs);
      var apiEl = s.querySelector('input[data-parse-api]');
      if (apiEl) {
        apiEl.value = prefs.parseApi || '';
        apiEl.classList.remove('is-invalid');
        var errEl = s.querySelector('.dwd-dl-field-err');
        if (errEl) errEl.classList.remove('is-show');
      }
      s.style.display = 'block';
      positionAnchoredPanels();
    });
    head.appendChild(h); head.appendChild(gear);
    panel.appendChild(head);

    OPTS.forEach(function (o) { row(o, panel); });

    var r1 = document.createElement('div');
    r1.className = 'dwd-dl-actions dwd-dl-actions-top';
    mkBtn('全选', false, function () { setAll(panel, true); }, r1);
    mkBtn('全不选', false, function () { setAll(panel, false); }, r1);
    panel.appendChild(r1);

    var r2 = document.createElement('div');
    r2.className = 'dwd-dl-actions';
    mkBtn('取消', false, function () { close(); }, r2);
    mkBtn('开始下载', true, function () {
      if (!snap) { close(); return; }
      var sel = selected();
      if (!sel.length) { toast('至少选择一项'); return; }
      var directData = null;
      try {
        if (window.__DWD_AWEME_CACHE__) {
          directData = window.__DWD_AWEME_CACHE__.get(snap.aweme_id);
          if (!directData && snap.bestEl && typeof window.__DWD_AWEME_CACHE__.resolveFromFiber === 'function') {
            var fiberNorm = window.__DWD_AWEME_CACHE__.resolveFromFiber(snap.bestEl);
            if (fiberNorm && String(fiberNorm.id) === String(snap.aweme_id)) directData = fiberNorm;
          }
        }
      } catch (e) {}
      var payloadObj = {
        task_id: snap.task_id,
        aweme_id: snap.aweme_id,
        via: snap.via,
        title: snap.title,
        captured_at: snap.captured_at,
        page_url: snap.page_url,
        selected: sel
      };
      if (directData && String(directData.id) === String(snap.aweme_id)) {
        payloadObj.directData = directData;
      }
      var payload = JSON.stringify(payloadObj);
      console.log('[DouyinSave] submit task=' + snap.task_id + ' id=' + snap.aweme_id + ' direct=' + (directData ? 'yes' : 'no') + ' selected=' + sel.join(','));
      close();
      activeDownloads++;
      flash('\u2026', true);
      Promise.resolve().then(function () {
        return window.__dySave(payload);
      }).then(function (res) {
        activeDownloads = Math.max(0, activeDownloads - 1);
        var count = (res && Array.isArray(res.files)) ? res.files.length : 0;
        if (res && res.ok) {
          flash('\u2713');
          toast('已保存 ' + count + ' 个文件');
        } else {
          flash('\u2715');
          toast('下载失败：' + ((res && res.error) || '未知错误'), 3200);
        }
      }).catch(function (e) {
        activeDownloads = Math.max(0, activeDownloads - 1);
        console.log('[DouyinSave] binding fail ' + (e && e.message ? e.message : String(e)));
        flash('\u2715');
        toast('下载失败：' + ((e && e.message) || '未知错误'), 3200);
      });
    }, r2);
    panel.appendChild(r2);

    var r3 = document.createElement('div');
    r3.style.cssText = 'display:flex;gap:6px;margin-top:6px';
    mkBtn('截取当前画面（复制 PNG）', false, function () { captureCurrentFrame(); }, r3);
    panel.appendChild(r3);

    overlayHost().appendChild(panel);
    return panel;
  }

  function findCaptureVideo() {
    if (snap && snap.bestEl && snap.bestEl.isConnected) return snap.bestEl;
    var r = resolveCurrent();
    if (r.bestEl && r.bestEl.isConnected) return r.bestEl;
    var vids = document.querySelectorAll('video');
    var best = null, bestScore = -1;
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (!v.isConnected || v.readyState < 2 || !(v.videoWidth > 0 && v.videoHeight > 0)) continue;
      var score = area(v) + (!v.paused && !v.ended ? 5e5 : 0);
      if (score > bestScore) { bestScore = score; best = v; }
    }
    return best;
  }

  function downloadBlobFallback(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function captureCurrentFrame() {
    var v = findCaptureVideo();
    if (!v || v.readyState < 2 || !(v.videoWidth > 0 && v.videoHeight > 0)) {
      toast('当前视频画面未就绪');
      return;
    }
    var canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    var ctx = canvas.getContext('2d');
    if (!ctx) { toast('无法创建画布上下文'); return; }
    try {
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    } catch (e) {
      toast('截图失败：' + (e && e.name === 'SecurityError' ? '视频跨域受限（CORS）' : (e && e.message) || '未知错误'), 3200);
      return;
    }
    var awemeId = (snap && snap.aweme_id) || 'frame';
    var filename = 'douyin_' + awemeId + '_' + Math.floor(v.currentTime || 0) + 's.png';
    try {
      canvas.toBlob(function (blob) {
        if (!blob) { toast('生成 PNG 失败'); return; }
        close();
        if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof window.ClipboardItem === 'function') {
          navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]).then(function () {
            toast('已复制当前画面 PNG 到剪贴板（' + canvas.width + 'x' + canvas.height + '）');
          }).catch(function () {
            downloadBlobFallback(blob, filename);
            toast('剪贴板写入受限，已下载 PNG：' + filename, 3000);
          });
        } else {
          downloadBlobFallback(blob, filename);
          toast('已下载 PNG：' + filename, 3000);
        }
      }, 'image/png');
    } catch (err) {
      toast('截图失败：' + (err && err.name === 'SecurityError' ? '视频跨域或 DRM 受限' : (err && err.message) || '未知错误'), 3200);
    }
  }

  var retryTimer = null;
  function openPanel(retrying, triggerEl) {
    if (!retrying) activeAnchor = triggerEl || null;
    var r = resolveCurrent();
    var log = '[DouyinSave] resolve page=' + r.page + ' videos=' + r.videos + ' ids=' + JSON.stringify(r.ids) + ' conflict=' + r.conflict + (r.note ? ' note=' + r.note : '') + ' scope=' + (r.scope ? 'dialog' : (r.bestEl ? 'player' : 'none')) + ' play=' + r.play + ' skipped=' + r.skipped;
    if (!r.chosen) {
      console.log(log + ' -> refused (cannot determine current aweme)');
      if (!retrying) {
        toast('视频切换中，请稍候…');
        clearTimeout(retryTimer);
        retryTimer = setTimeout(function () { openPanel(true, activeAnchor); }, 400);
      } else {
        toast('暂时无法识别，请稍后再试');
        flash('\u2715');
      }
      return;
    }
    snap = Object.freeze({
      task_id: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      aweme_id: String(r.chosen.id),
      via: r.chosen.via,
      title: descOf(r.bestEl),
      bestEl: r.bestEl || null,
      captured_at: Date.now(),
      page_url: location.href
    });
    console.log(log + ' -> locked ' + snap.aweme_id + ' via ' + snap.via + ' task ' + snap.task_id);
    try { window.dispatchEvent(new CustomEvent('dwd-popup-open', { detail: { id: 'save-video' } })); } catch (e) {}
    var p = buildPanel();
    ensureMountedInHost(p);
    prefs = normalize(window.__DY_PREFS || null);
    applyChecked(p, prefs);
    closeSettings();
    p.style.display = 'block';
    positionAnchoredPanels();
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('download', true);
    console.log('[DouyinSave] panel open prefs=' + JSON.stringify(prefs));
  }

  function mount() {
    if (btn || !document.body) return;
    var dlSvg = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5v9M6.5 9.5L10 13l3.5-3.5M4 15.5h12"/></svg>';
    if (window.__DWD_DOCK__) {
      btn = window.__DWD_DOCK__.register({
        id: 'download',
        domId: 'dwd-dl-btn',
        group: 'video',
        order: 40,
        tip: '保存当前作品 / 截图',
        iconHtml: dlSvg,
        onClick: function (ev) {
          if (panel && panel.style.display === 'block') { close(); return; }
          openPanel(false, ev && ev.currentTarget);
        }
      });
    } else {
      btn = document.createElement('div');
      btn.textContent = '\u2B07';
      btn.title = '保存当前作品（可选择内容）';
      btn.setAttribute('role', 'button');
      btn.setAttribute('aria-label', '保存当前作品或截取画面');
      btn.tabIndex = 0;
      btn.style.cssText = 'position:fixed;right:var(--dwd-float-right, 16px);bottom:150px;width:34px;height:34px;line-height:32px;text-align:center;' +
        'font-size:18px;color:#fff;background:rgba(30,30,30,.75);border-radius:50%;cursor:pointer;' +
        'z-index:2147483646;user-select:none;font-family:system-ui;box-shadow:0 2px 10px rgba(0,0,0,.4);';
      btn.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        if (panel && panel.style.display === 'block') { close(); return; }
        openPanel();
      });
      document.body.appendChild(btn);
    }

    document.addEventListener('click', function () {
      if (panel && panel.style.display === 'block') close();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && panel && panel.style.display === 'block') close();
    });
    window.addEventListener('dwd-popup-open', function (ev) {
      var id = (ev && ev.detail && typeof ev.detail === 'object') ? ev.detail.id : (ev && ev.detail);
      if (id === 'save-video') return;
      if (panel && panel.style.display === 'block') close();
    });
    document.addEventListener('fullscreenchange', function () {
      if (panel && panel.style.display === 'block') ensureMountedInHost(panel);
      if (settings && settings.style.display === 'block') ensureMountedInHost(settings);
      positionAnchoredPanels();
    });
    window.addEventListener('resize', function () {
      positionAnchoredPanels();
    }, { passive: true });
    window.addEventListener('dwd-float-placement', function (ev) {
      var pl = ev && ev.detail && ev.detail.placement;
      if (pl === 'overlay' && panel && panel.style.display === 'block') close();
    });

    console.log('[DouyinSave] v' + VERSION + ' button mounted prefs=' + JSON.stringify(prefs));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
})();
