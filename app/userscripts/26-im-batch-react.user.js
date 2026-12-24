// SPDX-License-Identifier: MIT
// ==UserScript==
// @name         Douyin IM Batch Emoji Reactions
// @version      1.0.0
// @description  Multi-select and batch-add native emoji reactions to a private message bubble in Douyin Web IM
// @match        *://*.douyin.com/*
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (window.__DWD_IM_BATCH_REACT_LOADED__) return;
  window.__DWD_IM_BATCH_REACT_LOADED__ = true;

  var STYLE_ID = 'dwd-im-react-style';
  var PILL_ID = 'dwd-im-react-pill';
  var PANEL_ID = 'dwd-im-react-panel';
  var PROG_ID = 'dwd-im-react-progress';
  var DEFAULT_DELAY_MS = 100;
  var MIN_DELAY_MS = 40;
  var MAX_DELAY_MS = 800;
  var PICKER_WAIT_MS = 1200;
  var MAX_REACTIONS_PER_MSG = 100; // Soft guard to avoid spinning beyond observed ~97/msg real count.
  var REMEMBER_KEY = 'dwd_im_react_remember';
  var SAVED_KEYS_KEY = 'dwd_im_react_saved_keys';

  var state = {
    targetEl: null,
    targetPoint: null,
    targetMsg: null,
    pickerEl: null,
    items: [],
    addedKeys: new Set(),
    addedCount: 0,
    selectedKeys: [],
    searchQuery: '',
    remember: loadRemember(),
    delayMs: loadDelay(),
    panelOpen: false,
    running: false,
    cancelRequested: false,
    progressText: '',
    progressPct: 0
  };
  var cachedMyUserId = '';

  var pillEl = null;
  var panelEl = null;
  var progEl = null;
  var scanTimer = 0;
  var dragActive = false;
  var dragPaintAdd = true;

  function loadDelay() {
    try {
      var v = Number(localStorage.getItem('dwd_im_react_delay_ms'));
      if (Number.isFinite(v) && v >= MIN_DELAY_MS && v <= MAX_DELAY_MS) return Math.round(v);
    } catch (e) {}
    return DEFAULT_DELAY_MS;
  }

  function saveDelay(ms) {
    var clamped = Math.max(MIN_DELAY_MS, Math.min(MAX_DELAY_MS, Math.round(Number(ms) || DEFAULT_DELAY_MS)));
    state.delayMs = clamped;
    try { localStorage.setItem('dwd_im_react_delay_ms', String(clamped)); } catch (e) {}
    return clamped;
  }

  function loadRemember() {
    try { return localStorage.getItem(REMEMBER_KEY) === '1'; } catch (e) { return false; }
  }

  function saveRemember(on) {
    state.remember = !!on;
    try { localStorage.setItem(REMEMBER_KEY, state.remember ? '1' : '0'); } catch (e) {}
    if (!state.remember) {
      try { localStorage.removeItem(SAVED_KEYS_KEY); } catch (e) {}
    } else {
      saveSelectedKeys(state.selectedKeys);
    }
  }

  function normalizeSavedKeys(arr) {
    if (!Array.isArray(arr)) return [];
    var seen = new Set();
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var k = arr[i];
      if (typeof k !== 'string' || !k || seen.has(k)) continue;
      seen.add(k);
      out.push(k);
    }
    return out;
  }

  function loadSavedKeys() {
    try {
      var raw = localStorage.getItem(SAVED_KEYS_KEY);
      if (!raw) return [];
      return normalizeSavedKeys(JSON.parse(raw));
    } catch (e) { return []; }
  }

  function saveSelectedKeys(keys) {
    if (!state.remember) return;
    try { localStorage.setItem(SAVED_KEYS_KEY, JSON.stringify(normalizeSavedKeys(keys))); } catch (e) {}
  }

  function findFiberMessage(el) {
    if (!el || typeof el !== 'object') return null;
    try {
      var fk = Object.keys(el).find(function (k) { return k.indexOf('__reactFiber$') === 0; });
      if (!fk) return null;
      for (var f = el[fk], i = 0; f && i < 24; f = f.return, i++) {
        var mp = f.memoizedProps;
        if (!mp || typeof mp !== 'object') continue;
        var cand = mp.message || mp.messageInfo || mp.msg;
        if (cand && typeof cand === 'object' && (cand.property || cand.serverId || cand.messageId)) {
          return cand;
        }
      }
    } catch (e) {}
    return null;
  }

  function normalizeReactionName(rawKey) {
    if (typeof rawKey !== 'string') return '';
    var s = rawKey.trim();
    if (!s) return '';
    // Real Douyin Web IM SDK prefixes reaction keys with "se:" (e.g. "se:[流泪]") or "e:" (e.g. "e:angry").
    if (s.indexOf('se:') === 0) s = s.slice(3).trim();
    else if (s.indexOf('e:') === 0) s = s.slice(2).trim();
    return s;
  }

  function detectMyUserId() {
    if (cachedMyUserId) return cachedMyUserId;
    try {
      var u = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.user && window.__INITIAL_STATE__.user.userId;
      if (u) { cachedMyUserId = String(u); return cachedMyUserId; }
    } catch (e) {}
    // Reliable fallback: inspect messages in the active IM list for any isMyMessage === true.
    try {
      var list = document.querySelector('.messageMessageListwrapper');
      if (list) {
        var nodes = list.querySelectorAll('div');
        for (var i = 0; i < nodes.length && i < 120; i++) {
          var m = findFiberMessage(nodes[i]);
          if (m && m.isMyMessage === true && m.sender) {
            cachedMyUserId = String(m.sender);
            return cachedMyUserId;
          }
        }
      }
    } catch (e) {}
    return '';
  }

  function extractAddedReactionsInfo(msg, myUserId) {
    var out = new Set();
    var count = 0;
    if (!msg || typeof msg !== 'object') return { keys: out, count: 0 };
    var prop = msg.property;
    if (!prop || typeof prop !== 'object') return { keys: out, count: 0 };
    var keys;
    try { keys = Object.keys(prop); } catch (e) { return { keys: out, count: 0 }; }

    // Only enforce userId filter when myUserId actually shares the same ID space as entries in msg.property.
    var uidFilter = '';
    if (myUserId) {
      var want = String(myUserId);
      for (var u = 0; u < keys.length && !uidFilter; u++) {
        var ul = prop[keys[u]];
        if (!Array.isArray(ul)) continue;
        for (var j = 0; j < ul.length; j++) {
          if (ul[j] && ul[j].userId !== undefined && String(ul[j].userId) === want) {
            uidFilter = want;
            break;
          }
        }
      }
    }

    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var list = prop[k];
      if (!Array.isArray(list) || list.length === 0) continue;
      // Douyin Web IM uses deleted=1 for removed reactions and status=1/2 for active reactions (status=0 is inactive/deleted).
      var active = list.filter(function (entry) {
        if (!entry || typeof entry !== 'object') return false;
        if (entry.deleted === true || Number(entry.deleted) === 1) return false;
        if (entry.status !== undefined && Number(entry.status) === 0) return false;
        if (uidFilter && entry.userId !== undefined && String(entry.userId) !== uidFilter) return false;
        return true;
      });
      if (!active.length) continue;
      var name = normalizeReactionName(k);
      if (!name) continue;
      count++;
      out.add('title:' + name);
      if (name.charAt(0) !== '[') out.add('title:[' + name + ']');
    }
    return { keys: out, count: count };
  }

  function extractAddedReactions(msg, myUserId) {
    return extractAddedReactionsInfo(msg, myUserId).keys;
  }

  function extractDomReactionKeys(el) {
    var out = new Set();
    var count = 0;
    if (!el || !el.closest) return { keys: out, count: 0 };
    var wrap = el.closest('.ContentBottomEmojiReplyemojiReplyPanel') || (el.querySelector && el.querySelector('.ContentBottomEmojiReplyemojiReplyPanel'));
    if (!wrap || !wrap.querySelectorAll) return { keys: out, count: 0 };
    var imgs = wrap.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) {
      var im = imgs[i];
      var name = (im.getAttribute('title') || im.getAttribute('alt') || '').trim();
      if (!name) continue;
      var key = 'title:' + name;
      if (out.has(key)) continue;
      out.add(key);
      count++;
    }
    return { keys: out, count: count };
  }

  function syncAddedReactions(popEl) {
    var msg = findFiberMessage(popEl) || findFiberMessage(state.targetEl);
    var myUid = detectMyUserId();
    if (msg) {
      state.targetMsg = msg;
      var info = extractAddedReactionsInfo(msg, myUid);
      state.addedKeys = info.keys;
      state.addedCount = info.count;
      return;
    }
    var domInfo = extractDomReactionKeys(state.targetEl);
    state.addedKeys = domInfo.keys;
    state.addedCount = domInfo.count;
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function isOwn(node) {
    return !!(node && node.closest && node.closest('#' + PILL_ID + ', #' + PANEL_ID + ', #' + PROG_ID));
  }

  function styleVisible(el) {
    if (!el || !el.isConnected) return false;
    var cs;
    try { cs = getComputedStyle(el); } catch (e) { return false; }
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) <= 0.05) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function isInImDrawer(el) {
    if (!el || !el.closest) return false;
    return !!el.closest('aside, [data-e2e="im-dialog"]');
  }

  function isEmojiText(str) {
    if (!str) return false;
    var t = String(str).trim();
    if (!t || t.length > 10) return false;
    // Reject plain ASCII letters/digits/punctuation.
    if (/^[a-zA-Z0-9\s.,:;!?'"()\[\]{}\-+=/*_<>|\\/]+$/.test(t)) return false;
    try {
      return /^[\p{Extended_Pictographic}\uFE0F\u200D\u{1F3FB}-\u{1F3FF}]+$/u.test(t);
    } catch (e) {
      return t.length <= 4 && /[\uD83C-\uDBFF\u2600-\u27BF]/.test(t);
    }
  }

  function getReactProps(el) {
    if (!el || typeof el !== 'object') return null;
    try {
      var keys = Object.keys(el);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i].indexOf('__reactProps$') === 0) return el[keys[i]];
      }
    } catch (e) {}
    return null;
  }

  function invokeReactClick(el) {
    if (!el) return false;
    var p = getReactProps(el);
    if (p && typeof p.onClick === 'function') {
      try {
        p.onClick({
          preventDefault: function () {},
          stopPropagation: function () {},
          isPropagationStopped: function () { return false; },
          isDefaultPrevented: function () { return false; },
          persist: function () {},
          target: el,
          currentTarget: el,
          nativeEvent: new MouseEvent('click', { bubbles: true, cancelable: true })
        });
        return true;
      } catch (e) {}
    }
    return false;
  }

  function extractEmojiItems(rootEl) {
    if (!rootEl || !rootEl.querySelectorAll) return [];
    var out = [];
    var seen = new Set();

    // 1. Image-based emoji icons (Douyin Web IM: .PopBodyEmojiQuickReplyemojiCell > img.PopBodyEmojiQuickReplyemojiImg).
    var imgs = rootEl.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (!styleVisible(img)) continue;
      var r = img.getBoundingClientRect();
      if (r.width < 16 || r.width > 56 || r.height < 16 || r.height > 56) continue;
      var ratio = r.width / Math.max(1, r.height);
      if (ratio < 0.7 || ratio > 1.4) continue;
      var src = img.currentSrc || img.getAttribute('src') || '';
      if (!src) continue;
      var clickTarget = img.closest('.PopBodyEmojiQuickReplyemojiCell, button, [role="button"], li, span') || img;
      var alt = (img.getAttribute('alt') || img.getAttribute('title') || clickTarget.getAttribute('title') || clickTarget.getAttribute('aria-label') || '').trim();
      var key = alt ? ('title:' + alt) : ('img:' + src.split('?')[0]);
      if (seen.has(key)) continue;
      seen.add(key);
      var rp = getReactProps(clickTarget);
      out.push({
        kind: 'img',
        key: key,
        src: src,
        label: alt || ('表情 ' + (out.length + 1)),
        el: clickTarget,
        onClick: (rp && typeof rp.onClick === 'function') ? rp.onClick : null,
        index: out.length
      });
    }

    // 2. Fallback: native Unicode emoji buttons/spans when no image grid was found.
    if (out.length < 6) {
      var candidates = rootEl.querySelectorAll('button, [role="button"], span, div');
      for (var j = 0; j < candidates.length; j++) {
        var el = candidates[j];
        if (!el || el.children.length > 0) continue;
        if (!styleVisible(el)) continue;
        var txt = (el.textContent || '').trim();
        if (!isEmojiText(txt)) continue;
        var er = el.getBoundingClientRect();
        if (er.width < 16 || er.width > 64 || er.height < 16 || er.height > 64) continue;
        var tKey = 'txt:' + txt;
        if (seen.has(tKey)) continue;
        seen.add(tKey);
        out.push({
          kind: 'text',
          key: tKey,
          text: txt,
          label: txt,
          el: el.closest('button, [role="button"]') || el,
          index: out.length
        });
      }
    }

    return out;
  }

  function matchEmojiItem(liveItems, target) {
    if (!Array.isArray(liveItems) || !target) return null;
    for (var i = 0; i < liveItems.length; i++) {
      if (liveItems[i].key === target.key) return liveItems[i];
    }
    if (target.label) {
      for (var j = 0; j < liveItems.length; j++) {
        if (liveItems[j].label && liveItems[j].label === target.label) return liveItems[j];
      }
    }
    // Never fall back to unstable DOM index because "recently used" shifts order.
    return null;
  }

  function triggerExpandClick(btn) {
    if (!btn || !btn.isConnected) return false;
    // Fast exact React Fiber invocation (expands all 214 emojis instantly).
    if (invokeReactClick(btn)) return true;
    var r = btn.getBoundingClientRect();
    var x = Math.round(r.left + r.width / 2);
    var y = Math.round(r.top + r.height / 2);
    var opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: 1 };
    try { btn.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch (e) {}
    try { btn.dispatchEvent(new MouseEvent('mousedown', opts)); } catch (e) {}
    try { btn.dispatchEvent(new PointerEvent('pointerup', opts)); } catch (e) {}
    try { btn.dispatchEvent(new MouseEvent('mouseup', opts)); } catch (e) {}
    try { btn.dispatchEvent(new MouseEvent('click', opts)); } catch (e) {}
    return true;
  }

  function getExpandChevron(popEl) {
    if (!popEl) return null;
    var exact = popEl.querySelector('.PopBodyEmojiQuickReplytoggleButton');
    if (exact) return exact;
    var pr = popEl.getBoundingClientRect();
    var svgs = popEl.querySelectorAll('svg');
    var best = null;
    var bestX = -1;
    for (var i = 0; i < svgs.length; i++) {
      var sv = svgs[i];
      var r = sv.getBoundingClientRect();
      if (r.width < 12 || r.width > 36 || r.height < 12 || r.height > 36) continue;
      if (r.top < pr.top + pr.height * 0.45) continue;
      if (r.left > bestX) {
        bestX = r.left;
        best = sv.closest('button, [role="button"]') || sv.parentElement || sv;
      }
    }
    return best;
  }

  function findMenuWindow() {
    var pop = document.querySelector('.MessageOperatePopWindowwrapper');
    if (pop && styleVisible(pop)) {
      return { el: pop, rect: pop.getBoundingClientRect() };
    }
    return null;
  }

  function findActiveReactionPicker() {
    // 1. Exact Douyin Web IM expanded reaction grid.
    var grid = document.querySelector('.PopBodyEmojiQuickReplyemojiGrid, .PopBodyEmojiQuickReplyexpandedWrapper');
    if (grid && styleVisible(grid)) {
      var gItems = extractEmojiItems(grid);
      if (gItems.length >= 6) {
        var popWrap = grid.closest('.MessageOperatePopWindowwrapper') || grid;
        return { el: grid, popEl: popWrap, rect: popWrap.getBoundingClientRect(), items: gItems, expanded: true };
      }
    }

    // 2. Exact Douyin Web IM collapsed right-click menu (5 quick emojis + expand chevron).
    var menu = findMenuWindow();
    if (menu) {
      var mItems = extractEmojiItems(menu.el);
      if (mItems.length >= 3) {
        return { el: menu.el, popEl: menu.el, rect: menu.rect, items: mItems, expanded: false, expandBtn: getExpandChevron(menu.el) };
      }
    }

    // 3. Structural fallback if class names ever change (no strict zIndex floor since Douyin uses z-index: 6).
    var vw = window.innerWidth || 0;
    var vh = window.innerHeight || 0;
    if (!vw || !vh) return null;

    var aside = document.querySelector('aside, [data-e2e="im-dialog"]');
    var minLeft = aside ? Math.max(0, aside.getBoundingClientRect().left - 120) : vw * 0.45;

    var best = null;
    var bestScore = 0;
    var containers = document.querySelectorAll('div, ul, section');
    for (var i = 0; i < containers.length; i++) {
      var el = containers[i];
      if (!el || isOwn(el)) continue;
      if (el.id === 'root' || el.id === 'douyin-right-container') continue;
      var cs;
      try { cs = getComputedStyle(el); } catch (e) { continue; }
      if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) <= 0.1) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 180 || r.width > 520 || r.height < 90 || r.height > 480) continue;
      if (r.right < minLeft || r.height > vh * 0.72) continue;
      var items = extractEmojiItems(el);
      if (items.length < 8) continue;
      var area = Math.max(1, r.width * r.height);
      var score = items.length * 10000 / area;
      if (r.left >= minLeft) score += 0.2;
      if (score > bestScore) {
        bestScore = score;
        best = { el: el, popEl: el, rect: r, items: items, expanded: true };
      }
    }
    return best;
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = [
      '#' + PILL_ID + ', #' + PANEL_ID + ', #' + PROG_ID + ', #' + PANEL_ID + ' * { box-sizing: border-box; font-family: "Segoe UI Variable","Microsoft YaHei UI",system-ui,sans-serif; }',
      '#' + PILL_ID + ' {',
      '  position: fixed; z-index: 2147483646; display: none; align-items: center; gap: 6px;',
      '  height: 30px; padding: 0 11px; border: 1px solid var(--dwd-glass-border, rgba(255,255,255,.12));',
      '  border-radius: 999px; background: var(--dwd-glass-panel, rgba(22,24,35,.95)); color: #f3f4f7;',
      '  font-size: 12px; font-weight: 600; cursor: pointer;',
      '  box-shadow: 0 0 0 1px rgba(0,0,0,.28), 0 8px 20px -4px rgba(0,0,0,.5);',
      '  backdrop-filter: blur(18px) saturate(160%); -webkit-backdrop-filter: blur(18px) saturate(160%);',
      '  transition: background-color 140ms ease, color 140ms ease;',
      '}',
      '#' + PILL_ID + '.is-show { display: inline-flex; }',
      '#' + PILL_ID + ':hover { background: var(--dwd-accent, #fe2c55); color: #fff; border-color: transparent; }',
      '#' + PANEL_ID + ' {',
      '  position: fixed; right: 20px; bottom: 82px; width: 328px; max-width: calc(100vw - 32px);',
      '  max-height: calc(100vh - 120px); display: none; flex-direction: column; overflow: hidden;',
      '  z-index: 2147483647; color: #f3f4f7; border-radius: 14px;',
      '  background: var(--dwd-glass-panel, rgba(22,24,35,.96));',
      '  border: 1px solid var(--dwd-glass-border, rgba(255,255,255,.12));',
      '  box-shadow: 0 0 0 1px rgba(0,0,0,.3), 0 18px 44px -8px rgba(0,0,0,.58);',
      '  backdrop-filter: blur(20px) saturate(160%); -webkit-backdrop-filter: blur(20px) saturate(160%);',
      '}',
      '#' + PANEL_ID + '.is-open { display: flex; }',
      '.dwd-ir-head { display: flex; align-items: center; justify-content: space-between; padding: 14px 12px 10px 16px; }',
      '.dwd-ir-title { font-size: 15px; font-weight: 600; color: #f8f9fc; }',
      '.dwd-ir-close {',
      '  appearance: none; border: 0; width: 32px; height: 32px; padding: 0; border-radius: 8px;',
      '  display: inline-flex; align-items: center; justify-content: center; cursor: pointer;',
      '  background: transparent; color: #a9b0c2; transition: background-color 140ms ease, color 140ms ease;',
      '}',
      '.dwd-ir-close:hover { background: rgba(255,255,255,.09); color: #fff; }',
      '.dwd-ir-close svg { width: 15px; height: 15px; display: block; }',
      '.dwd-ir-tools { display: flex; align-items: center; gap: 6px; padding: 0 16px 10px; flex-wrap: wrap; }',
      '.dwd-ir-chip {',
      '  appearance: none; border: 0; min-height: 28px; padding: 4px 10px; border-radius: 8px;',
      '  background: rgba(255,255,255,.07); color: #e6e9f5; font-size: 12px; font-weight: 500; cursor: pointer;',
      '  transition: background-color 140ms ease, color 140ms ease;',
      '}',
      '.dwd-ir-chip:hover { background: rgba(255,255,255,.14); color: #fff; }',
      '.dwd-ir-delay { margin-left: auto; display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: #a9b0c2; font-variant-numeric: tabular-nums; }',
      '.dwd-ir-delay input {',
      '  width: 58px; height: 28px; padding: 0 6px; border: 0; border-radius: 8px;',
      '  background: rgba(255,255,255,.07); color: #f3f4f7; font-size: 12px; text-align: right; outline: none;',
      '  font-variant-numeric: tabular-nums;',
      '}',
      '.dwd-ir-delay input:focus { box-shadow: 0 0 0 1.5px var(--dwd-accent, #fe2c55); }',
      '.dwd-ir-search-wrap { padding: 0 16px 8px; }',
      '.dwd-ir-search { width: 100%; height: 32px; padding: 0 10px; border: 0; border-radius: 8px; background: rgba(255,255,255,.06); color: #f3f4f7; font-size: 12px; outline: none; transition: background-color 140ms ease, box-shadow 140ms ease; }',
      '.dwd-ir-search::placeholder { color: #8b92a6; }',
      '.dwd-ir-search:focus { background: rgba(255,255,255,.09); box-shadow: 0 0 0 1.5px var(--dwd-accent, #fe2c55); }',
      '.dwd-ir-grid {',
      '  flex: 1 1 auto; min-height: 120px; max-height: 260px; overflow-y: auto; overscroll-behavior: contain;',
      '  padding: 4px 16px 12px; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); grid-auto-rows: 42px; gap: 6px;',
      '  align-content: start; user-select: none; -webkit-user-select: none; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.16) transparent;',
      '}',
      '.dwd-ir-cell {',
      '  position: relative; width: 100%; height: 42px; min-width: 0; padding: 0; border: 0; border-radius: 8px;',
      '  background: rgba(255,255,255,.04); color: #fff; cursor: pointer;',
      '  display: flex; align-items: center; justify-content: center; font-size: 22px; line-height: 1;',
      '  transition: background-color 120ms ease, box-shadow 120ms ease;',
      '}',
      '.dwd-ir-cell:hover { background: rgba(255,255,255,.11); }',
      '.dwd-ir-cell.is-sel { background: var(--dwd-accent-soft, rgba(254,44,85,.22)); box-shadow: inset 0 0 0 1.5px var(--dwd-accent, #fe2c55); }',
      '.dwd-ir-cell.is-added::after { content: ""; position: absolute; left: 3px; top: 3px; width: 6px; height: 6px; border-radius: 999px; background: #4ade80; box-shadow: 0 0 0 1.5px rgba(22,24,35,.95); }',
      '.dwd-ir-remember { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: #a9b0c2; cursor: pointer; user-select: none; }',
      '.dwd-ir-remember input { accent-color: var(--dwd-accent, #fe2c55); width: 14px; height: 14px; margin: 0; cursor: pointer; }',
      '.dwd-ir-subfoot { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 16px 10px; }',
      '.dwd-ir-rm-btn { appearance: none; border: 0; min-height: 28px; padding: 4px 10px; border-radius: 8px; background: rgba(74,222,128,.12); color: #a7f3c3; font-size: 12px; font-weight: 500; cursor: pointer; transition: background-color 140ms ease; }',
      '.dwd-ir-rm-btn:hover { background: rgba(74,222,128,.22); color: #fff; }',
      '.dwd-ir-rm-btn:disabled { background: rgba(255,255,255,.04); color: #7e8494; cursor: not-allowed; }',
      '.dwd-ir-cell img { width: 26px; height: 26px; object-fit: contain; pointer-events: none; }',
      '.dwd-ir-ord {',
      '  position: absolute; top: -3px; right: -3px; min-width: 16px; height: 16px; padding: 0 4px;',
      '  border-radius: 999px; background: var(--dwd-accent, #fe2c55); color: #fff;',
      '  font: 600 10px/16px system-ui, sans-serif; font-variant-numeric: tabular-nums; display: none;',
      '}',
      '.dwd-ir-cell.is-sel .dwd-ir-ord { display: inline-block; }',
      '.dwd-ir-empty { grid-column: 1 / -1; padding: 24px 8px; text-align: center; color: #8b92a6; font-size: 13px; }',
      '.dwd-ir-foot { display: flex; align-items: center; gap: 8px; padding: 12px 16px; border-top: 1px solid rgba(255,255,255,.07); }',
      '.dwd-ir-count { font-size: 12px; color: #a9b0c2; font-variant-numeric: tabular-nums; margin-right: auto; }',
      '.dwd-ir-btn {',
      '  appearance: none; border: 0; min-height: 34px; padding: 0 14px; border-radius: 8px;',
      '  font-size: 13px; font-weight: 600; cursor: pointer; background: rgba(255,255,255,.09); color: #eef0f6;',
      '  transition: background-color 140ms ease, color 140ms ease;',
      '}',
      '.dwd-ir-btn:hover { background: rgba(255,255,255,.15); color: #fff; }',
      '.dwd-ir-btn.is-primary { background: var(--dwd-accent, #fe2c55); color: #fff; }',
      '.dwd-ir-btn.is-primary:hover { background: #ff4468; }',
      '.dwd-ir-btn:disabled { background: rgba(255,255,255,.05); color: #7e8494; cursor: not-allowed; }',
      '#' + PROG_ID + ' {',
      '  position: fixed; right: 20px; bottom: 82px; width: 268px; padding: 12px 14px; z-index: 2147483647;',
      '  display: none; flex-direction: column; gap: 8px; border-radius: 14px; color: #f3f4f7;',
      '  background: var(--dwd-glass-panel, rgba(22,24,35,.96));',
      '  border: 1px solid var(--dwd-glass-border, rgba(255,255,255,.12));',
      '  box-shadow: 0 0 0 1px rgba(0,0,0,.3), 0 16px 36px -8px rgba(0,0,0,.55);',
      '  backdrop-filter: blur(18px) saturate(160%); -webkit-backdrop-filter: blur(18px) saturate(160%);',
      '}',
      '#' + PROG_ID + '.is-show { display: flex; }',
      '.dwd-ir-prog-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: #e6e9f5; font-variant-numeric: tabular-nums; }',
      '.dwd-ir-bar { width: 100%; height: 4px; border-radius: 999px; background: rgba(255,255,255,.12); overflow: hidden; }',
      '.dwd-ir-bar i { display: block; height: 100%; width: 0%; background: var(--dwd-accent, #fe2c55); border-radius: 999px; transition: width 160ms ease; }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(s);
  }

  function handlePillTrigger(ev) {
    if (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
    }
    var found = findActiveReactionPicker();
    if (found && !found.expanded && found.expandBtn) {
      triggerExpandClick(found.expandBtn);
      waitForExpandedPicker(900, true).then(function (expanded) {
        if (expanded) {
          state.pickerEl = expanded.el;
          state.items = expanded.items;
        } else if (found) {
          state.pickerEl = found.el;
          state.items = found.items;
        }
        openPanel();
      });
      return;
    }
    if (found) {
      state.pickerEl = found.el;
      state.items = found.items;
    }
    openPanel();
  }

  function ensurePill() {
    if (pillEl && pillEl.isConnected) return pillEl;
    ensureStyles();
    pillEl = document.createElement('button');
    pillEl.type = 'button';
    pillEl.id = PILL_ID;
    pillEl.textContent = '批量多选';
    pillEl.title = '打开多选表情面板，一次为该消息添加多个表情';
    document.body.appendChild(pillEl);
    return pillEl;
  }

  function positionPill(rect) {
    var p = ensurePill();
    var vw = window.innerWidth || 0;
    var left = Math.max(8, Math.min(vw - 92, Math.round(rect.right - 84)));
    var top = Math.max(8, Math.round(rect.top - 36));
    p.style.left = left + 'px';
    p.style.top = top + 'px';
    p.classList.add('is-show');
  }

  function hidePill() {
    if (pillEl) pillEl.classList.remove('is-show');
  }

  function ensureProgress() {
    if (progEl && progEl.isConnected) return progEl;
    ensureStyles();
    progEl = document.createElement('div');
    progEl.id = PROG_ID;
    progEl.innerHTML = [
      '<div class="dwd-ir-prog-row"><span id="dwd-ir-prog-text">准备添加…</span><button type="button" class="dwd-ir-chip" id="dwd-ir-stop">停止</button></div>',
      '<div class="dwd-ir-bar"><i id="dwd-ir-bar-fill"></i></div>'
    ].join('');
    progEl.addEventListener('click', function (e) { e.stopPropagation(); });
    progEl.querySelector('#dwd-ir-stop').addEventListener('click', function () {
      state.cancelRequested = true;
    });
    document.body.appendChild(progEl);
    return progEl;
  }

  function setProgress(show, text, pct) {
    var p = ensureProgress();
    var t = p.querySelector('#dwd-ir-prog-text');
    var f = p.querySelector('#dwd-ir-bar-fill');
    if (t && text !== undefined) t.textContent = text;
    if (f && pct !== undefined) f.style.width = Math.max(0, Math.min(100, pct)).toFixed(0) + '%';
    p.classList.toggle('is-show', !!show);
  }

  function closePanel() {
    state.panelOpen = false;
    if (panelEl) panelEl.classList.remove('is-open');
  }

  function getVisibleItems() {
    var q = String(state.searchQuery || '').trim().toLowerCase();
    if (!q) return state.items;
    return state.items.filter(function (it) {
      return String(it.label || '').toLowerCase().indexOf(q) >= 0;
    });
  }

  function updatePanelSummary() {
    if (!panelEl) return;
    var countEl = panelEl.querySelector('#dwd-ir-count');
    var goBtn = panelEl.querySelector('#dwd-ir-go');
    var rmBtn = panelEl.querySelector('#dwd-ir-rm');
    var addedPresent = state.items.filter(function (it) { return state.addedKeys.has(it.key); });
    var selectedAdded = state.selectedKeys.filter(function (k) { return state.addedKeys.has(k); });
    if (rmBtn) {
      if (selectedAdded.length > 0) {
        rmBtn.textContent = '取消选中 (' + selectedAdded.length + ')';
        rmBtn.disabled = state.running;
      } else {
        rmBtn.textContent = addedPresent.length ? ('取消全部已添加 (' + addedPresent.length + ')') : '无已添加表情';
        rmBtn.disabled = addedPresent.length === 0 || state.running;
      }
    }
    var n = state.selectedKeys.length;
    var toAddCount = state.selectedKeys.filter(function (k) { return !state.addedKeys.has(k); }).length;
    var remainCap = Math.max(0, MAX_REACTIONS_PER_MSG - state.addedCount);
    if (countEl) {
      countEl.textContent = '已选 ' + n + ' · 已有 ' + state.addedCount + '/' + MAX_REACTIONS_PER_MSG;
    }
    if (goBtn) {
      if (n === 0) goBtn.textContent = '请选择表情';
      else if (remainCap === 0) goBtn.textContent = '已达上限 ' + MAX_REACTIONS_PER_MSG;
      else if (toAddCount > remainCap) goBtn.textContent = '添加新增 (' + remainCap + ')';
      else goBtn.textContent = toAddCount < n ? ('添加新增 (' + toAddCount + ')') : ('添加选中 (' + n + ')');
      goBtn.disabled = toAddCount === 0 || remainCap === 0 || state.running;
    }
  }

  function applyCellSelectionDom(btn, key) {
    var pos = state.selectedKeys.indexOf(key);
    btn.classList.toggle('is-sel', pos >= 0);
    var ord = btn.querySelector('.dwd-ir-ord');
    if (ord) ord.textContent = pos >= 0 ? String(pos + 1) : '';
  }

  function refreshAllOrderBadges() {
    if (!panelEl) return;
    var cells = panelEl.querySelectorAll('.dwd-ir-cell[data-key]');
    for (var i = 0; i < cells.length; i++) {
      applyCellSelectionDom(cells[i], cells[i].getAttribute('data-key'));
    }
  }

  function renderPanelGrid() {
    if (!panelEl) return;
    var grid = panelEl.querySelector('#dwd-ir-grid');
    var remChk = panelEl.querySelector('#dwd-ir-remember');
    if (!grid) return;

    if (remChk) remChk.checked = !!state.remember;
    grid.innerHTML = '';
    var visible = getVisibleItems();
    if (!visible.length) {
      var empty = document.createElement('div');
      empty.className = 'dwd-ir-empty';
      empty.textContent = state.items.length
        ? '没有匹配的表情，请更换关键词。'
        : '未检测到表情列表，请先在私信消息上右键打开原生表情栏。';
      grid.appendChild(empty);
    } else {
      visible.forEach(function (item) {
        var idx = state.selectedKeys.indexOf(item.key);
        var isAdded = state.addedKeys.has(item.key);
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-key', item.key);
        btn.className = 'dwd-ir-cell' + (idx >= 0 ? ' is-sel' : '') + (isAdded ? ' is-added' : '');
        btn.title = item.label + (isAdded ? '（已添加）' : '');
        if (item.kind === 'img') {
          var img = document.createElement('img');
          img.src = item.src;
          img.alt = item.label;
          img.draggable = false;
          btn.appendChild(img);
        } else {
          btn.textContent = item.text;
        }
        var ord = document.createElement('span');
        ord.className = 'dwd-ir-ord';
        ord.textContent = idx >= 0 ? String(idx + 1) : '';
        btn.appendChild(ord);
        // Press-and-hold left mouse button drag-to-select (also handles single clicks cleanly).
        btn.addEventListener('pointerdown', function (ev) {
          if (ev.button !== 0) return;
          ev.preventDefault();
          dragActive = true;
          var pos = state.selectedKeys.indexOf(item.key);
          dragPaintAdd = pos < 0;
          if (dragPaintAdd) state.selectedKeys.push(item.key);
          else state.selectedKeys.splice(pos, 1);
          refreshAllOrderBadges();
          updatePanelSummary();
        });
        btn.addEventListener('pointerenter', function () {
          if (!dragActive) return;
          var pos = state.selectedKeys.indexOf(item.key);
          if (dragPaintAdd && pos < 0) {
            state.selectedKeys.push(item.key);
            applyCellSelectionDom(btn, item.key);
            updatePanelSummary();
          } else if (!dragPaintAdd && pos >= 0) {
            state.selectedKeys.splice(pos, 1);
            refreshAllOrderBadges();
            updatePanelSummary();
          }
        });
        grid.appendChild(btn);
      });
    }
    updatePanelSummary();
  }

  function ensurePanel() {
    if (panelEl && panelEl.isConnected) return panelEl;
    ensureStyles();
    panelEl = document.createElement('div');
    panelEl.id = PANEL_ID;
    panelEl.setAttribute('role', 'dialog');
    panelEl.setAttribute('aria-label', '批量添加消息表情');
    panelEl.innerHTML = [
      '<div class="dwd-ir-head">',
      '  <span class="dwd-ir-title">批量添加消息表情</span>',
      '  <button type="button" class="dwd-ir-close" id="dwd-ir-close" aria-label="关闭"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>',
      '</div>',
      '<div class="dwd-ir-tools">',
      '  <button type="button" class="dwd-ir-chip" id="dwd-ir-all">全选</button>',
      '  <button type="button" class="dwd-ir-chip" id="dwd-ir-clear">清空</button>',
      '  <button type="button" class="dwd-ir-chip" id="dwd-ir-rand">随机 10</button>',
      '  <label class="dwd-ir-delay">间隔<input type="number" id="dwd-ir-delay" min="' + MIN_DELAY_MS + '" max="' + MAX_DELAY_MS + '" step="20">ms</label>',
      '</div>',
      '<div class="dwd-ir-search-wrap"><input type="search" class="dwd-ir-search" id="dwd-ir-search" placeholder="搜索表情名（如 666 / 玫瑰），长按左键可拖选…"></div>',
      '<div class="dwd-ir-grid" id="dwd-ir-grid"></div>',
      '<div class="dwd-ir-subfoot">',
      '  <label class="dwd-ir-remember"><input type="checkbox" id="dwd-ir-remember">记住本次选择</label>',
      '  <button type="button" class="dwd-ir-rm-btn" id="dwd-ir-rm" disabled>无已添加表情</button>',
      '</div>',
      '<div class="dwd-ir-foot">',
      '  <span class="dwd-ir-count" id="dwd-ir-count">已选 0</span>',
      '  <button type="button" class="dwd-ir-btn" id="dwd-ir-cancel">取消</button>',
      '  <button type="button" class="dwd-ir-btn is-primary" id="dwd-ir-go" disabled>请选择表情</button>',
      '</div>'
    ].join('');

    panelEl.addEventListener('click', function (e) { e.stopPropagation(); });
    panelEl.addEventListener('wheel', function (e) { e.stopPropagation(); }, { passive: true });
    panelEl.querySelector('#dwd-ir-close').addEventListener('click', closePanel);
    panelEl.querySelector('#dwd-ir-cancel').addEventListener('click', closePanel);

    var delayInp = panelEl.querySelector('#dwd-ir-delay');
    delayInp.value = String(state.delayMs);
    delayInp.addEventListener('change', function () {
      delayInp.value = String(saveDelay(delayInp.value));
    });

    var searchInp = panelEl.querySelector('#dwd-ir-search');
    searchInp.addEventListener('keydown', function (e) { if (e.key !== 'Escape') e.stopPropagation(); });
    searchInp.addEventListener('input', function () {
      state.searchQuery = searchInp.value || '';
      renderPanelGrid();
    });

    panelEl.querySelector('#dwd-ir-all').addEventListener('click', function () {
      var vis = getVisibleItems();
      var set = new Set(state.selectedKeys);
      vis.forEach(function (it) { set.add(it.key); });
      state.selectedKeys = Array.from(set);
      saveSelectedKeys(state.selectedKeys);
      renderPanelGrid();
    });
    panelEl.querySelector('#dwd-ir-clear').addEventListener('click', function () {
      state.selectedKeys = [];
      saveSelectedKeys(state.selectedKeys);
      renderPanelGrid();
    });
    panelEl.querySelector('#dwd-ir-rand').addEventListener('click', function () {
      var pool = getVisibleItems().filter(function (it) { return !state.addedKeys.has(it.key); });
      for (var i = pool.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
      }
      state.selectedKeys = pool.slice(0, Math.min(10, pool.length)).map(function (it) { return it.key; });
      saveSelectedKeys(state.selectedKeys);
      renderPanelGrid();
    });
    panelEl.querySelector('#dwd-ir-remember').addEventListener('change', function (e) {
      saveRemember(!!(e.target && e.target.checked));
    });
    panelEl.querySelector('#dwd-ir-rm').addEventListener('click', function () {
      var selectedAdded = state.selectedKeys.filter(function (k) { return state.addedKeys.has(k); });
      var targetList = selectedAdded.length > 0
        ? selectedAdded
        : state.items.filter(function (it) { return state.addedKeys.has(it.key); }).map(function (it) { return it.key; });
      if (!targetList.length) return;
      startBatch(targetList, 'remove');
    });
    panelEl.querySelector('#dwd-ir-go').addEventListener('click', function () {
      var remainCap = Math.max(0, MAX_REACTIONS_PER_MSG - state.addedCount);
      var addList = state.selectedKeys.filter(function (k) { return !state.addedKeys.has(k); }).slice(0, remainCap);
      if (!addList.length) return;
      startBatch(addList, 'add');
    });

    document.body.appendChild(panelEl);
    return panelEl;
  }

  function openPanel() {
    ensurePanel();
    state.searchQuery = '';
    var searchInp = panelEl.querySelector('#dwd-ir-search');
    if (searchInp) searchInp.value = '';
    syncAddedReactions(state.pickerEl);
    if (state.remember) {
      // Preserve full immutable saved order even if the picker is temporarily collapsed/partial.
      state.selectedKeys = loadSavedKeys().slice();
    } else {
      // Default OFF: always start clean at 0 when reopening the panel.
      state.selectedKeys = [];
    }
    renderPanelGrid();
    panelEl.classList.add('is-open');
    state.panelOpen = true;
    hidePill();
  }

  function dispatchContextMenu(el, pt) {
    if (!el || !el.isConnected) return false;
    var r = el.getBoundingClientRect();
    var x = (pt && Number.isFinite(pt.x)) ? pt.x : Math.round(r.left + Math.min(24, r.width / 2));
    var y = (pt && Number.isFinite(pt.y)) ? pt.y : Math.round(r.top + r.height / 2);
    try {
      el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: x, clientY: y }));
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 2, buttons: 2 }));
      return true;
    } catch (e) {
      return false;
    }
  }

  async function waitForExpandedPicker(timeoutMs, alreadyClicked) {
    var deadline = Date.now() + timeoutMs;
    var clickedExpand = !!alreadyClicked;
    while (Date.now() < deadline) {
      if (state.cancelRequested) return null;
      var found = findActiveReactionPicker();
      if (found && found.expanded && found.items.length >= 6) return found;
      if (found && !found.expanded && found.expandBtn && !clickedExpand) {
        clickedExpand = true;
        triggerExpandClick(found.expandBtn);
      }
      await sleep(35);
    }
    return null;
  }

  async function waitForPicker(timeoutMs) {
    return waitForExpandedPicker(timeoutMs);
  }

  async function startBatch(explicitKeys, mode) {
    if (state.running) return;
    var actionLabel = mode === 'remove' ? '取消' : '添加';
    var keyList = (Array.isArray(explicitKeys) ? explicitKeys : state.selectedKeys).slice();
    // Snapshot chosen items (including their live React onClick closures) before any menu dismissal.
    var chosen = keyList
      .map(function (k) { return state.items.find(function (it) { return it.key === k; }); })
      .filter(Boolean)
      .map(function (it) {
        return { key: it.key, label: it.label, index: it.index, el: it.el, onClick: it.onClick };
      });
    if (!chosen.length) return;

    saveDelay((panelEl && panelEl.querySelector('#dwd-ir-delay') && panelEl.querySelector('#dwd-ir-delay').value) || state.delayMs);
    closePanel();
    hidePill();

    state.running = true;
    state.cancelRequested = false;
    var okCount = 0;
    var failStreak = 0;
    var total = chosen.length;
    var hasDirectReact = chosen.every(function (c) { return typeof c.onClick === 'function'; });

    setProgress(true, (hasDirectReact ? ('高速' + actionLabel + ' 0 / ') : ('正在' + actionLabel + ' 0 / ')) + total, 0);

    for (var i = 0; i < total; i++) {
      if (state.cancelRequested) break;
      var target = chosen[i];
      var dispatched = false;

      // Fast path: invoke captured React onClick closure directly (no menu reopen/close overhead).
      if (typeof target.onClick === 'function') {
        try {
          target.onClick({
            preventDefault: function () {},
            stopPropagation: function () {},
            isPropagationStopped: function () { return false; },
            isDefaultPrevented: function () { return false; },
            persist: function () {},
            target: target.el,
            currentTarget: target.el,
            nativeEvent: new MouseEvent('click', { bubbles: true, cancelable: true })
          });
          dispatched = true;
          okCount++;
        } catch (e) {}
      }

      // Fallback path: reopen native menu/grid and click matching DOM item.
      if (!dispatched) {
        var found = findActiveReactionPicker();
        if (found && !found.expanded && found.expandBtn) {
          triggerExpandClick(found.expandBtn);
          found = await waitForExpandedPicker(800, true);
        }
        if (!found || !found.expanded) {
          if (!state.targetEl || !state.targetEl.isConnected || !dispatchContextMenu(state.targetEl, state.targetPoint)) {
            setProgress(true, '目标消息已离开当前视图，已停止（成功 ' + okCount + '/' + total + '）', Math.round((i / total) * 100));
            break;
          }
          found = await waitForPicker(PICKER_WAIT_MS);
        }
        if (!found) {
          failStreak++;
          if (failStreak >= 2) {
            setProgress(true, '无法重新打开原生表情栏（已成功 ' + okCount + '/' + total + '）', Math.round((i / total) * 100));
            break;
          }
          await sleep(state.delayMs);
          i--;
          continue;
        }
        failStreak = 0;
        var hit = matchEmojiItem(found.items, target);
        if (hit && hit.el) {
          try {
            if (!invokeReactClick(hit.el)) hit.el.click();
            okCount++;
          } catch (e) {}
        }
      }

      setProgress(true, (hasDirectReact ? ('高速' + actionLabel + ' ') : ('正在' + actionLabel + ' ')) + (i + 1) + ' / ' + total + '（成功 ' + okCount + '）', Math.round(((i + 1) / total) * 100));
      if (i < total - 1) {
        await sleep(state.delayMs);
      }
    }

    var finalMsg = state.cancelRequested
      ? ('已停止（完成 ' + okCount + ' / ' + total + '）')
      : ('已完成：成功触发 ' + okCount + ' / ' + total);
    state.running = false;
    setProgress(true, finalMsg, Math.round((okCount / total) * 100));
    setTimeout(function () { if (!state.running) setProgress(false); }, 2400);
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(function () {
      scanTimer = 0;
      if (state.running || state.panelOpen) return;
      var found = findActiveReactionPicker();
      if (found) {
        state.pickerEl = found.el;
        state.items = found.items;
        positionPill(found.rect);
      } else {
        hidePill();
      }
    }, 90);
  }

  function boot() {
    if (!document.body) return;
    ensureStyles();
    document.addEventListener('contextmenu', function (ev) {
      if (isOwn(ev.target)) return;
      if (isInImDrawer(ev.target)) {
        state.targetEl = ev.target;
        state.targetPoint = { x: ev.clientX, y: ev.clientY };
      }
      scheduleScan();
      setTimeout(scheduleScan, 260);
    }, true);

    // Intercept pointer/mouse/click on window capture phase so Douyin's document listener cannot close the menu first.
    window.addEventListener('pointerdown', function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest('#' + PILL_ID)) {
        ev.stopPropagation();
        ev.stopImmediatePropagation();
      }
    }, true);
    window.addEventListener('mousedown', function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest('#' + PILL_ID)) {
        ev.stopPropagation();
        ev.stopImmediatePropagation();
      }
    }, true);
    window.addEventListener('pointerup', function () {
      if (!dragActive) return;
      dragActive = false;
      saveSelectedKeys(state.selectedKeys);
    }, true);
    window.addEventListener('click', function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest('#' + PILL_ID)) {
        handlePillTrigger(ev);
        return;
      }
      if (isOwn(ev.target)) return;
      if (state.panelOpen) closePanel();
      scheduleScan();
    }, true);

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        if (state.running) state.cancelRequested = true;
        if (state.panelOpen) closePanel();
        hidePill();
      }
    }, true);

    if (window.MutationObserver) {
      var obs = new MutationObserver(function () {
        if (!state.running && !state.panelOpen) scheduleScan();
      });
      obs.observe(document.body, { childList: true });
    }
    // Lightweight heartbeat handles IM drawer close/reopen inside #root subtree without heavy subtree observation.
    setInterval(function () {
      if (document.hidden || state.running) return;
      var hasDrawer = !!document.querySelector('aside, [data-e2e="im-dialog"]');
      if (!hasDrawer) {
        if (pillEl && pillEl.classList.contains('is-show')) hidePill();
        if (state.pickerEl && !state.pickerEl.isConnected) state.pickerEl = null;
        if (state.targetEl && !state.targetEl.isConnected) state.targetEl = null;
        return;
      }
      if (!state.panelOpen) scheduleScan();
    }, 350);
  }

  window.__DWD_IM_BATCH_REACT__ = {
    extractEmojiItems: extractEmojiItems,
    matchEmojiItem: matchEmojiItem,
    extractAddedReactions: extractAddedReactions,
    extractAddedReactionsInfo: extractAddedReactionsInfo,
    normalizeSavedKeys: normalizeSavedKeys,
    loadSavedKeys: loadSavedKeys,
    saveSelectedKeys: saveSelectedKeys,
    normalizeReactionName: normalizeReactionName,
    isEmojiText: isEmojiText,
    openPanel: openPanel,
    closePanel: closePanel
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
