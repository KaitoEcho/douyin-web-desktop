/* SPDX-License-Identifier: MIT - Copyright (c) 2026 YG */
/* A-B loop: set two points on the active video and repeat that segment.
 * This is an original implementation; no chimo-chimo-loop code was copied.
 * Only requests one animation frame at a time while the panel is open or a loop is active.
 */
(function () {
  'use strict';
  if (window.top !== window.self || window.__DWD_AB_LOOP__) return;
  window.__DWD_AB_LOOP__ = true;

  var MIN_GAP = 0.12;
  var state = {
    video: null,
    key: '',
    a: null,
    b: null,
    active: false,
    panelOpen: false,
    raf: 0,
    notice: '',
    noticeTone: '',
    noticeUntil: 0,
    insideZone: false
  };
  var settings = { enabled: true, autoJump: true };
  var btnHideTimer = null;
  var lastMoveTs = 0;
  var ui = {};
  var CSS_ID = 'dwd-ab-style';

  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function addStyle() {
    if (document.getElementById(CSS_ID)) return;
    var st = document.createElement('style');
    st.id = CSS_ID;
    st.textContent = [
      '#dwd-ab-btn, #dwd-ab-panel, #dwd-ab-panel * { box-sizing: border-box; }',
      '#dwd-ab-btn:not(.dwd-dock-item) {',
      '  position: fixed; right: var(--dwd-float-right, 16px); bottom: 246px; width: 34px; height: 34px; padding: 0; margin: 0;',
      '  border: 0; border-radius: 50%; display: flex; align-items: center; justify-content: center;',
      '  color: #fff; background: rgba(30,30,30,.78); cursor: pointer; z-index: 2147483646;',
      '  user-select: none; box-shadow: 0 2px 10px rgba(0,0,0,.4); opacity: 0; pointer-events: none; font: 700 10px/1 "Segoe UI",system-ui,sans-serif;',
      '  letter-spacing: .02em; transition: background-color .16s, opacity .18s, color .16s, right var(--dwd-float-duration, 200ms) var(--dwd-float-ease, ease);',
      '}',
      '#dwd-ab-btn:not(.dwd-dock-item).is-visible, #dwd-ab-btn:not(.dwd-dock-item).is-open { opacity: .9; pointer-events: auto; }',
      '#dwd-ab-btn:not(.dwd-dock-item):hover, #dwd-ab-btn:not(.dwd-dock-item):focus-visible, #dwd-ab-btn:not(.dwd-dock-item).is-open { background: rgba(254,44,85,.94); opacity: 1; outline: none; }',
      '#dwd-ab-btn:not(.dwd-dock-item).is-active { background: #fe2c55; box-shadow: 0 0 0 3px rgba(254,44,85,.22), 0 2px 10px rgba(0,0,0,.4); }',
      '#dwd-ab-btn:not(.dwd-dock-item).is-active.is-visible, #dwd-ab-btn:not(.dwd-dock-item).is-active.is-open { opacity: 1; }',
      '#dwd-ab-panel {',
      '  position: fixed; right: var(--dwd-panel-ab-right, 58px); bottom: 76px; width: 276px; max-width: calc(100vw - 84px); max-height: calc(100vh - 136px); padding: 0; display: none; flex-direction: column;',
      '  color: #f3f4f7; background: var(--dwd-glass-panel, rgba(22,24,35,.95)); backdrop-filter: blur(20px) saturate(160%); -webkit-backdrop-filter: blur(20px) saturate(160%);',
      '  border: 1px solid var(--dwd-glass-border, rgba(255,255,255,.10)); border-radius: 14px; overflow: hidden; z-index: 2147483647;',
      '  box-shadow: 0 0 0 1px rgba(0,0,0,.28), 0 16px 40px -8px rgba(0,0,0,.52);',
      '  font: 13px/1.5 "Segoe UI Variable", "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif;',
      '  text-align: left; -webkit-font-smoothing: antialiased; transition: right var(--dwd-float-duration, 200ms) var(--dwd-float-ease, ease);',
      '}',
      '#dwd-ab-panel.is-open { display: flex; }',
      '.dwd-ab-head { display: flex; align-items: center; justify-content: space-between; padding: 14px 12px 10px 16px; }',
      '.dwd-ab-title { font-size: 15px; line-height: 1.2; font-weight: 600; color: #f8f9fc; }',
      '.dwd-ab-close { appearance: none; border: 0; width: 32px; height: 32px; padding: 0; border-radius: 8px; background: transparent; color: #a9b0c2; cursor: pointer; font-size: 18px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; transition: background-color 140ms ease, color 140ms ease; }',
      '.dwd-ab-close:hover { color: #fff; background: rgba(255,255,255,.09); }',
      '.dwd-ab-body { padding: 0 16px 16px; }',
      '.dwd-ab-now { color: #8b92a6; font-size: 12px; line-height: 1.4; margin-bottom: 12px; font-variant-numeric: tabular-nums; }',
      '.dwd-ab-now b { color: #f3f4f7; font-weight: 600; }',
      '.dwd-ab-points { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px; }',
      '.dwd-ab-point { padding: 8px 10px; border-radius: 8px; background: rgba(255,255,255,.05); }',
      '.dwd-ab-point span { display: block; color: #8b92a6; font-size: 12px; line-height: 1.2; margin-bottom: 4px; }',
      '.dwd-ab-point input { display: block; width: 100%; min-width: 0; padding: 0 0 2px; margin: 0; border: 0; border-bottom: 1px dashed rgba(255,255,255,.22); border-radius: 0; outline: 0; background: transparent; color: #f5f6fa; font: 600 13px/1.3 "Segoe UI Variable", "Microsoft YaHei UI", system-ui, sans-serif; font-variant-numeric: tabular-nums; cursor: text; }',
      '.dwd-ab-point input::placeholder { color: #7e8494; opacity: 1; }',
      '.dwd-ab-point input:hover { border-bottom-color: rgba(255,255,255,.4); }',
      '.dwd-ab-point input:focus { border-bottom-color: var(--dwd-accent, #fe2c55); color: #fff; }',
      '.dwd-ab-point input:disabled { color: #7e8494; cursor: not-allowed; border-bottom-color: transparent; }',
      '.dwd-ab-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }',
      '.dwd-ab-btn { appearance: none; border: 0; border-radius: 8px; min-height: 34px; padding: 8px 10px; cursor: pointer; font: 600 13px/1.2 "Segoe UI Variable", "Microsoft YaHei UI", system-ui, sans-serif; transition: background-color 140ms ease, color 140ms ease; }',
      '.dwd-ab-btn-primary { background: var(--dwd-accent, #fe2c55); color: #fff; }',
      '.dwd-ab-btn-primary:hover { background: #ff4468; }',
      '.dwd-ab-btn-secondary { background: rgba(255,255,255,.09); color: #f1f2f6; }',
      '.dwd-ab-btn-secondary:hover { background: rgba(255,255,255,.15); }',
      '.dwd-ab-btn:disabled { background: rgba(255,255,255,.05); color: #7e8494; cursor: not-allowed; }',
      '.dwd-ab-status { margin: 10px 0 0; color: #a9b0c2; font-size: 12px; line-height: 1.5; display: flex; align-items: flex-start; gap: 6px; }',
      '.dwd-ab-status:empty { display: none; }',
      '.dwd-ab-status.is-error::before, .dwd-ab-status.is-active::before { content: ""; width: 6px; height: 6px; border-radius: 999px; flex: none; margin-top: 6px; }',
      '.dwd-ab-status.is-error { color: #ff8ca4; }',
      '.dwd-ab-status.is-error::before { background: #ff6b81; }',
      '.dwd-ab-status.is-active { color: #a7f3c3; }',
      '.dwd-ab-status.is-active::before { background: #4ade80; }',
      '.dwd-ab-clear { appearance: none; border: 0; background: transparent; color: #a9b0c2; padding: 8px 0 0; cursor: pointer; font: 12px/1.3 "Segoe UI Variable", "Microsoft YaHei UI", system-ui, sans-serif; }',
      '.dwd-ab-clear:hover { color: #fff; }',
      'html.dwd-placement-modal #dwd-ab-btn, html.dwd-placement-modal #dwd-ab-panel { display: none !important; }',
      '@media (prefers-reduced-motion: reduce) { #dwd-ab-btn { transition: none; } }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  }

  function readSettings() {
    var p = window.__DY_PREFS || {};
    return { enabled: p.abLoopEnabled !== false, autoJump: p.abLoopAutoJump !== false };
  }

  function showAbButton(on) {
    if (!ui.btn) return;
    if (!settings.enabled) {
      ui.btn.classList.remove('is-visible');
      if (btnHideTimer) { clearTimeout(btnHideTimer); btnHideTimer = null; }
      return;
    }
    if (on) {
      ui.btn.classList.add('is-visible');
      if (btnHideTimer) { clearTimeout(btnHideTimer); btnHideTimer = null; }
    } else if (!btnHideTimer && !state.panelOpen) {
      btnHideTimer = setTimeout(function () {
        btnHideTimer = null;
        if (!state.panelOpen && settings.enabled && !state.insideZone) ui.btn.classList.remove('is-visible');
      }, 1200);
    }
  }

  function jumpToA(v) {
    if (!v || state.a === null || !settings.enabled) return;
    try { v.currentTime = state.a; } catch (e) {}
  }

  function applySettings(next) {
    var wasEnabled = settings.enabled;
    var wasAutoJump = settings.autoJump;
    settings.enabled = next.enabled !== false;
    settings.autoJump = next.autoJump !== false;
    if (!ui.btn) return;
    if (!settings.enabled) {
      state.a = null;
      state.b = null;
      state.active = false;
      state.notice = '';
      state.noticeTone = '';
      state.panelOpen = false;
      if (ui.panel) ui.panel.classList.remove('is-open');
      if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('ab', false);
      if (!window.__DWD_DOCK__) {
        ui.btn.classList.remove('is-active', 'is-open', 'is-visible');
        ui.btn.style.display = 'none';
        ui.btn.tabIndex = -1;
      }
      if (btnHideTimer) { clearTimeout(btnHideTimer); btnHideTimer = null; }
      stopWatch();
      renderAll();
      return;
    }
    if (!window.__DWD_DOCK__) {
      ui.btn.style.display = 'flex';
      ui.btn.tabIndex = 0;
    }
    renderAll();
    if (!wasEnabled) {
      showAbButton(true);
      if (!state.insideZone && !state.panelOpen) showAbButton(false);
    }
    if (settings.autoJump && !wasAutoJump && state.active && state.video) jumpToA(state.video);
  }

  function visibleBox(el) {
    var r = el.getBoundingClientRect();
    var w = Math.max(0, Math.min(r.right, window.innerWidth) - Math.max(r.left, 0));
    var h = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
    return { area: w * h, width: r.width, height: r.height };
  }

  function activeVideo() {
    var vids = document.querySelectorAll('video');
    var best = null;
    var scoreBest = -Infinity;
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      var b = visibleBox(v);
      if (b.width < 40 || b.height < 40 || b.area < 1600) continue;
      var score = b.area;
      if (v.closest && v.closest("[data-e2e='feed-active-video']")) score += 2e6;
      if (!v.paused && !v.ended) score += 5e6;
      if (v.readyState >= 2) score += 1e5;
      if (score > scoreBest) { scoreBest = score; best = v; }
    }
    return best;
  }

  function videoKey(v) {
    if (!v) return '';
    var container = v.closest && v.closest("[data-e2e='feed-active-video'], [data-e2e='video-detail'], [role='dialog']");
    var id = '';
    if (container) {
      id = container.getAttribute('data-e2e-vid') || container.getAttribute('data-e2e-aweme-id') || '';
      if (!id && container.querySelector) {
        var info = container.querySelector('[data-e2e="video-info"]');
        if (info) id = info.getAttribute('data-e2e-aweme-id') || '';
      }
    }
    return id + '|' + (v.currentSrc || v.src || '');
  }

  function loopable(v) {
    return !!(v && Number.isFinite(v.duration) && v.duration > 0.2);
  }

  function usesHours(v) {
    v = v || state.video;
    return !!(v && Number.isFinite(v.duration) && v.duration >= 3600);
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function formatTime(t, useHours) {
    if (useHours === undefined) useHours = usesHours();
    if (t === null || t === undefined || !Number.isFinite(Number(t))) return useHours ? '--:--:--' : '--:--';
    var total = Math.max(0, Math.floor(Number(t)));
    if (useHours) {
      var h = Math.floor(total / 3600);
      var m = Math.floor((total % 3600) / 60);
      var s = total % 60;
      return pad2(h) + ':' + pad2(m) + ':' + pad2(s);
    }
    return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
  }

  function formatDigits(raw, useHours) {
    if (!raw) return '';
    var maxDigits = useHours ? 6 : 4;
    var padded = ('000000' + String(raw).replace(/\D/g, '').slice(0, maxDigits)).slice(-maxDigits);
    if (useHours) return padded.slice(0, 2) + ':' + padded.slice(2, 4) + ':' + padded.slice(4, 6);
    return padded.slice(0, 2) + ':' + padded.slice(2, 4);
  }

  function parseDigits(raw, useHours) {
    var digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return null;
    var maxDigits = useHours ? 6 : 4;
    if (digits.length > maxDigits) digits = digits.slice(-maxDigits);
    var seconds = parseInt(digits.slice(-2), 10) || 0;
    var rest = digits.slice(0, -2);
    if (useHours) {
      var minutes = rest ? parseInt(rest.slice(-2), 10) || 0 : 0;
      var hours = rest.length > 2 ? parseInt(rest.slice(0, -2), 10) || 0 : 0;
      return hours * 3600 + minutes * 60 + seconds;
    }
    var mins = rest ? parseInt(rest, 10) || 0 : 0;
    return mins * 60 + seconds;
  }

  function notice(text, tone) {
    state.notice = text || '';
    state.noticeTone = tone || '';
    state.noticeUntil = performance.now() + 4200;
    renderStatus();
  }

  function defaultStatus() {
    var v = state.video;
    if (!v || !v.isConnected) return '当前没有可用的视频。';
    if (!loopable(v)) return '直播或无限时长视频不支持 A-B 循环。';
    if (state.active) return '循环中：播放到 B 点会自动回到 A 点。';
    if (state.a === null && state.b !== null) return 'B 点已设，请设置 A 点。';
    if (state.a === null) return '';
    if (state.b === null) return 'A 点已设，播放到终点后点「设 B」。';
    return '播放到 B 点会自动回到 A 点。';
  }

  function renderStatus() {
    if (!ui.status) return;
    var text;
    var tone = '';
    if (state.notice && performance.now() < state.noticeUntil) {
      text = state.notice;
      tone = state.noticeTone;
    } else {
      text = defaultStatus();
      tone = state.active ? 'active' : '';
      if (state.notice && performance.now() >= state.noticeUntil) {
        state.notice = '';
        state.noticeTone = '';
      }
    }
    if (ui.status.textContent !== text) ui.status.textContent = text;
    ui.status.className = 'dwd-ab-status' + (tone ? ' is-' + tone : '');
  }

  function renderValues() {
    if (!ui.now) return;
    var v = state.video;
    var useHours = usesHours(v);
    var cur = v ? v.currentTime : null;
    var dur = v && loopable(v) ? v.duration : null;
    var nowText = formatTime(cur, useHours);
    var durText = dur === null ? formatTime(null, useHours) : formatTime(dur, useHours);
    var line = '当前 ' + nowText + ' / ' + durText;
    if (ui.now.textContent !== line) ui.now.textContent = line;
    var placeholder = useHours ? '--:--:--' : '--:--';
    var aText = state.a === null ? '' : formatTime(state.a, useHours);
    var bText = state.b === null ? '' : formatTime(state.b, useHours);
    var unavailable = !settings.enabled || !v || !loopable(v);
    if (ui.aValue && ui.aValue.dataset.editing !== '1') {
      if (ui.aValue.value !== aText) ui.aValue.value = aText;
      if (ui.aValue.placeholder !== placeholder) ui.aValue.placeholder = placeholder;
      ui.aValue.disabled = unavailable;
    }
    if (ui.bValue && ui.bValue.dataset.editing !== '1') {
      if (ui.bValue.value !== bText) ui.bValue.value = bText;
      if (ui.bValue.placeholder !== placeholder) ui.bValue.placeholder = placeholder;
      ui.bValue.disabled = unavailable;
    }
    if (ui.btn) {
      if (window.__DWD_DOCK__) {
        window.__DWD_DOCK__.update('ab', {
          visible: !!settings.enabled,
          active: !!state.active,
          open: !!state.panelOpen,
          ariaExpanded: state.panelOpen ? 'true' : 'false',
          tip: state.active ? 'A-B 循环中（点击设置）' : 'A-B 片段循环'
        });
      } else {
        ui.btn.classList.toggle('is-active', !!state.active);
        ui.btn.classList.toggle('is-open', !!state.panelOpen);
        ui.btn.setAttribute('aria-expanded', state.panelOpen ? 'true' : 'false');
        ui.btn.title = state.active ? 'A-B 循环中（点击打开设置）' : 'A-B 循环';
      }
    }
    if (ui.setA) ui.setA.disabled = unavailable;
    if (ui.setB) ui.setB.disabled = unavailable;
  }

  function renderAll() {
    renderValues();
    renderStatus();
  }

  function stopWatch() {
    if (state.raf) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
    }
  }

  function bindVideo(v) {
    if (state.video === v) return;
    cancelEditing('a');
    cancelEditing('b');
    state.video = v;
    state.key = v ? videoKey(v) : '';
    state.a = null;
    state.b = null;
    state.active = false;
    state.notice = '';
  }

  var editRaw = { a: '', b: '' };
  var editDirty = { a: false, b: false };

  function getInput(field) {
    return field === 'a' ? ui.aValue : ui.bValue;
  }

  function cancelEditing(field) {
    var input = field ? getInput(field) : null;
    if (field) {
      editRaw[field] = '';
      editDirty[field] = false;
      if (input) {
        input.dataset.editing = '0';
        if (document.activeElement === input) input.blur();
      }
    } else {
      editRaw.a = '';
      editRaw.b = '';
      editDirty.a = false;
      editDirty.b = false;
      ['a', 'b'].forEach(function (f) {
        var inp = getInput(f);
        if (inp) {
          inp.dataset.editing = '0';
          if (document.activeElement === inp) inp.blur();
        }
      });
    }
  }

  function applyTyped(field, total) {
    if (!settings.enabled) return false;
    var v = ensureVideo();
    var useHours = usesHours(v);
    if (total === null) {
      if (field === 'a') state.a = null;
      else state.b = null;
      state.active = false;
      state.notice = '已清除 ' + (field === 'a' ? 'A' : 'B') + ' 点。';
      state.noticeTone = '';
      state.noticeUntil = performance.now() + 2600;
      renderAll();
      return false;
    }
    if (!v) { notice('当前没有可用的视频。', 'error'); renderAll(); return false; }
    if (!loopable(v)) { notice('直播或无限时长视频不支持 A-B 循环。', 'error'); renderAll(); return false; }
    var duration = Number(v.duration);
    if (!Number.isFinite(total) || total < 0 || total > duration + 0.01) {
      notice('时间超出视频时长（最大 ' + formatTime(duration, useHours) + '）。', 'error');
      renderAll();
      return false;
    }
    if (field === 'a') {
      if (state.b !== null && total + MIN_GAP >= state.b) {
        notice('A 点必须早于 B 点，请重新输入。', 'error');
        renderAll();
        return false;
      }
      state.a = total;
      state.active = state.b !== null && state.b > state.a + MIN_GAP;
      state.notice = state.active
        ? '循环已开始：' + formatTime(state.a, useHours) + ' → ' + formatTime(state.b, useHours)
        : '已设置 A 点：' + formatTime(total, useHours) + '。';
      state.noticeTone = state.active ? 'active' : '';
    } else {
      if (state.a !== null && total <= state.a + MIN_GAP) {
        notice('B 点必须明显晚于 A 点（至少间隔 ' + MIN_GAP.toFixed(2) + ' 秒），请重新输入。', 'error');
        renderAll();
        return false;
      }
      state.b = total;
      state.active = state.a !== null && state.b > state.a + MIN_GAP;
      state.notice = state.active
        ? '循环已开始：' + formatTime(state.a, useHours) + ' → ' + formatTime(state.b, useHours)
        : '已设置 B 点：' + formatTime(total, useHours) + '。请设置 A 点。';
      state.noticeTone = state.active ? 'active' : '';
    }
    state.noticeUntil = performance.now() + 4200;
    renderAll();
    if (state.active && settings.autoJump) jumpToA(v);
    startWatch();
    return true;
  }

  function commitEditing(field) {
    var input = getInput(field);
    if (!input || input.dataset.editing !== '1') return;
    input.dataset.editing = '0';
    if (!editDirty[field]) {
      editRaw[field] = '';
      renderValues();
      return;
    }
    var raw = editRaw[field];
    editRaw[field] = '';
    editDirty[field] = false;
    var total = raw === '' ? null : parseDigits(raw, usesHours());
    applyTyped(field, total);
  }

  function bindEditingInput(field, input) {
    input.addEventListener('focus', function () {
      editRaw[field] = '';
      editDirty[field] = false;
      input.dataset.editing = '1';
      try { input.select(); } catch (e) {}
    });
    input.addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        commitEditing(field);
        input.blur();
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        input.dataset.editing = '0';
        editRaw[field] = '';
        editDirty[field] = false;
        renderValues();
        input.blur();
        return;
      }
      if (ev.key === 'Tab') {
        commitEditing(field);
        return;
      }
      if (ev.key === 'Backspace' || ev.key === 'Delete') {
        ev.preventDefault();
        editRaw[field] = editRaw[field].slice(0, -1);
        editDirty[field] = true;
        input.value = formatDigits(editRaw[field], usesHours());
        return;
      }
      if (/^[0-9]$/.test(ev.key)) {
        ev.preventDefault();
        var maxDigits = usesHours() ? 6 : 4;
        if (editRaw[field].length < maxDigits) editRaw[field] += ev.key;
        editDirty[field] = true;
        input.value = formatDigits(editRaw[field], usesHours());
        return;
      }
      if (ev.key.length === 1) ev.preventDefault();
    });
    input.addEventListener('paste', function (ev) {
      ev.preventDefault();
      var text = '';
      try { text = (ev.clipboardData || window.clipboardData).getData('text') || ''; } catch (e) {}
      var digits = String(text).replace(/\D/g, '');
      var maxDigits = usesHours() ? 6 : 4;
      editRaw[field] = digits.slice(-maxDigits);
      editDirty[field] = true;
      input.dataset.editing = '1';
      input.value = formatDigits(editRaw[field], usesHours());
    });
    input.addEventListener('blur', function () { commitEditing(field); });
  }

  function seekToA(v) {
    if (!v || state.a === null || v.seeking) return;
    try {
      var ended = v.ended;
      v.currentTime = state.a;
      if (ended) {
        var p = v.play();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    } catch (e) {
      state.active = false;
      notice('无法跳转到 A 点，请重试或清除标记。', 'error');
    }
  }

  function enforceLoop(v) {
    if (!state.active || !v || state.a === null || state.b === null) return;
    if (v.seeking) return;
    if (v.ended || (!v.paused && v.currentTime >= state.b - 0.004)) seekToA(v);
  }

  var lastVideoProbeAt = 0;

  function watch() {
    state.raf = 0;
    if (!settings.enabled) return;
    if (!state.panelOpen && !state.active) return;
    var now = performance.now();
    var needProbe = !state.video || !state.video.isConnected || state.video.ended || (now - lastVideoProbeAt >= 250);
    if (needProbe) {
      lastVideoProbeAt = now;
      var current = activeVideo();
      if (current !== state.video) bindVideo(current);
      else if (current && videoKey(current) !== state.key) { bindVideo(null); bindVideo(current); }
    }
    if (state.active) enforceLoop(state.video);
    if (state.panelOpen) {
      renderValues();
      renderStatus();
    }
    if (state.panelOpen || (state.active && state.video && !state.video.paused && !state.video.ended)) {
      state.raf = requestAnimationFrame(watch);
    }
  }

  function startWatch() {
    if (!settings.enabled) return;
    if (!state.raf) state.raf = requestAnimationFrame(watch);
  }

  function ensureVideo() {
    var v = activeVideo();
    if (state.video !== v) bindVideo(v);
    return v;
  }

  function setA() {
    if (!settings.enabled) return;
    var v = ensureVideo();
    if (!v) { notice('当前没有可用的视频。', 'error'); renderAll(); return; }
    if (!loopable(v)) { notice('直播或无限时长视频不支持 A-B 循环。', 'error'); renderAll(); return; }
    var t = Number(v.currentTime);
    if (!Number.isFinite(t)) { notice('暂时读不到播放时间，请稍后重试。', 'error'); renderAll(); return; }
    state.a = t;
    state.b = null;
    state.active = false;
    state.notice = '已设 A 点：' + formatTime(t) + '。播放到终点后点「设 B」。';
    state.noticeTone = '';
    state.noticeUntil = performance.now() + 4200;
    renderAll();
    startWatch();
  }

  function setB() {
    if (!settings.enabled) return;
    var v = ensureVideo();
    if (!v) { notice('当前没有可用的视频。', 'error'); renderAll(); return; }
    if (!loopable(v)) { notice('直播或无限时长视频不支持 A-B 循环。', 'error'); renderAll(); return; }
    if (state.a === null) { notice('请先设置 A 点，再设置 B 点。', 'error'); renderAll(); return; }
    var t = Number(v.currentTime);
    if (!Number.isFinite(t)) { notice('暂时读不到播放时间，请稍后重试。', 'error'); renderAll(); return; }
    if (t <= state.a + MIN_GAP) { notice('B 点必须明显晚于 A 点（至少间隔 ' + MIN_GAP.toFixed(2) + ' 秒）。', 'error'); renderAll(); return; }
    if (Number.isFinite(v.duration) && t > v.duration - 0.02) t = Math.max(state.a + MIN_GAP, v.duration - 0.02);
    state.b = t;
    state.active = true;
    state.notice = '循环已开始：' + formatTime(state.a) + ' → ' + formatTime(t);
    state.noticeTone = 'active';
    state.noticeUntil = performance.now() + 3600;
    renderAll();
    if (settings.autoJump) jumpToA(v);
    startWatch();
  }

  function clearPoints() {
    state.a = null;
    state.b = null;
    state.active = false;
    state.notice = '';
    state.noticeTone = '';
    renderAll();
    if (!state.panelOpen) stopWatch();
  }

  function openPanel() {
    if (!settings.enabled) return;
    state.panelOpen = true;
    ui.panel.classList.add('is-open');
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('ab', true);
    else showAbButton(true);
    ensureVideo();
    renderAll();
    startWatch();
  }

  function closePanel() {
    state.panelOpen = false;
    ui.panel.classList.remove('is-open');
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('ab', false);
    renderValues();
    if (!state.active) stopWatch();
    if (!window.__DWD_DOCK__ && !state.insideZone) showAbButton(false);
  }

  function togglePanel() {
    if (!settings.enabled) return;
    if (state.panelOpen) closePanel();
    else {
      window.dispatchEvent(new CustomEvent('dwd-popup-open', { detail: 'ab' }));
      openPanel();
    }
  }

  function buildUi() {
    addStyle();
    var abSvg = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8.5V7a2.5 2.5 0 0 1 2.5-2.5h9L13 2M16 11.5V13a2.5 2.5 0 0 1-2.5 2.5h-9L7 18"/></svg>';
    if (window.__DWD_DOCK__) {
      ui.btn = window.__DWD_DOCK__.register({
        id: 'ab',
        domId: 'dwd-ab-btn',
        group: 'video',
        order: 30,
        tip: 'A-B 片段循环',
        iconHtml: abSvg,
        visible: !!settings.enabled,
        onClick: function () { togglePanel(); }
      });
    } else {
      ui.btn = mk('button', '', 'AB');
      ui.btn.type = 'button';
      ui.btn.id = 'dwd-ab-btn';
      ui.btn.title = 'A-B 循环';
      ui.btn.setAttribute('aria-label', 'A-B 循环');
      ui.btn.setAttribute('aria-expanded', 'false');
      ui.btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        togglePanel();
      });
      document.documentElement.appendChild(ui.btn);
    }

    ui.panel = mk('div');
    ui.panel.id = 'dwd-ab-panel';
    ui.panel.setAttribute('role', 'dialog');
    ui.panel.setAttribute('aria-label', 'A-B 循环');
    ui.panel.addEventListener('click', function (ev) { ev.stopPropagation(); });
    ui.panel.addEventListener('wheel', function (ev) { ev.stopPropagation(); }, { passive: true });

    var head = mk('div', 'dwd-ab-head');
    head.appendChild(mk('div', 'dwd-ab-title', 'A-B 循环'));
    ui.close = mk('button', 'dwd-ab-close', '×');
    ui.close.type = 'button';
    ui.close.setAttribute('aria-label', '关闭 A-B 循环设置');
    ui.close.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); closePanel(); });
    head.appendChild(ui.close);
    ui.panel.appendChild(head);

    var body = mk('div', 'dwd-ab-body');
    ui.now = mk('div', 'dwd-ab-now', '当前 --:-- / --:--');
    ui.now.setAttribute('aria-live', 'polite');
    body.appendChild(ui.now);

    var points = mk('div', 'dwd-ab-points');
    var pa = mk('div', 'dwd-ab-point');
    pa.appendChild(mk('span', '', 'A 点（起点）'));
    ui.aValue = mk('input', 'dwd-ab-time-input');
    ui.aValue.type = 'text';
    ui.aValue.inputMode = 'numeric';
    ui.aValue.autocomplete = 'off';
    ui.aValue.spellcheck = false;
    ui.aValue.setAttribute('aria-label', 'A 点时间，点击后直接输入数字，从秒位开始填入');
    ui.aValue.title = '点击后直接输入数字，从秒位开始填入；如 130 表示 01:30';
    bindEditingInput('a', ui.aValue);
    pa.appendChild(ui.aValue);
    points.appendChild(pa);
    var pb = mk('div', 'dwd-ab-point');
    pb.appendChild(mk('span', '', 'B 点（回跳点）'));
    ui.bValue = mk('input', 'dwd-ab-time-input');
    ui.bValue.type = 'text';
    ui.bValue.inputMode = 'numeric';
    ui.bValue.autocomplete = 'off';
    ui.bValue.spellcheck = false;
    ui.bValue.setAttribute('aria-label', 'B 点时间，点击后直接输入数字，从秒位开始填入');
    ui.bValue.title = '点击后直接输入数字，从秒位开始填入；如 130 表示 01:30';
    bindEditingInput('b', ui.bValue);
    pb.appendChild(ui.bValue);
    points.appendChild(pb);
    body.appendChild(points);

    var actions = mk('div', 'dwd-ab-actions');
    ui.setA = mk('button', 'dwd-ab-btn dwd-ab-btn-secondary', '设 A');
    ui.setA.type = 'button';
    ui.setA.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); setA(); });
    ui.setB = mk('button', 'dwd-ab-btn dwd-ab-btn-primary', '设 B');
    ui.setB.type = 'button';
    ui.setB.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); setB(); });
    actions.appendChild(ui.setA);
    actions.appendChild(ui.setB);
    body.appendChild(actions);

    ui.status = mk('div', 'dwd-ab-status');
    ui.status.setAttribute('aria-live', 'polite');
    body.appendChild(ui.status);

    var clear = mk('button', 'dwd-ab-clear', '清除标记');
    clear.type = 'button';
    clear.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); clearPoints(); });
    body.appendChild(clear);

    ui.panel.appendChild(body);
    document.documentElement.appendChild(ui.panel);

    document.addEventListener('click', function () { if (state.panelOpen) closePanel(); });
    document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && state.panelOpen) closePanel(); });
    document.addEventListener('play', function () {
      if (!settings.enabled || (!state.panelOpen && !state.active)) return;
      ensureVideo();
      startWatch();
    }, true);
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
        showAbButton(inside);
      }
    }, { capture: true, passive: true });
    window.addEventListener('dwd-popup-open', function (ev) {
      var id = (ev && ev.detail && typeof ev.detail === 'object') ? ev.detail.id : (ev && ev.detail);
      if (state.panelOpen && id !== 'ab') closePanel();
    });
    window.addEventListener('dwd-ab-settings', function (ev) {
      applySettings(ev.detail || readSettings());
    });
    window.addEventListener('dwd-prefs-refreshed', function () {
      applySettings(readSettings());
    });
    window.addEventListener('dwd-float-placement', function (ev) {
      var pl = ev && ev.detail && ev.detail.placement;
      if (pl !== 'modal' && pl !== 'overlay') return;
      if (state.panelOpen) closePanel();
      if (pl === 'modal' && (state.active || state.a !== null || state.b !== null)) {
        state.a = null;
        state.b = null;
        state.active = false;
        state.notice = '';
        renderAll();
        stopWatch();
      }
    });
    window.addEventListener('resize', renderValues, { passive: true });
  }

  function boot() {
    if (!document.documentElement) return;
    settings = readSettings();
    buildUi();
    applySettings(settings);
    ensureVideo();
    renderAll();
    console.log('[DouyinABLoop] mounted');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
