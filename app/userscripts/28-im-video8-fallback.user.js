// SPDX-License-Identifier: MIT
// ==UserScript==
// @name         Douyin IM Type-8 Video Card Fallback
// @version      1.0.0
// @description  Render message-embedded covers and standard video links for type-8 IM video cards whose native detail hydration returns an empty body. No fetch/XHR hooks, no new floating buttons.
// @match        *://*.douyin.com/*
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (window.__DWD_IM_VIDEO8_FALLBACK_LOADED__) return;
  window.__DWD_IM_VIDEO8_FALLBACK_LOADED__ = true;

  var ATTR = 'data-dwd-video-fallback';
  var ATTR_COVER = 'cover';
  var ATTR_IMG = 'img';
  var SCAN_DELAY_MS = 120;
  var CARD_SEL = '.MessageItemShareAwemecontainer';
  var COVER_SEL = '.MessageItemShareAwemeawemeContainer';
  var ROW_SEL = '[data-message-server-id]';

  var started = false;
  var scheduleTimer = 0;
  var docObserver = null;
  var clickBound = false;
  var containerStates = typeof WeakMap === 'function' ? new WeakMap() : null;
  var failedContainers = typeof WeakMap === 'function' ? new WeakMap() : null;

  function styleOf(el) {
    if (!el) return null;
    try {
      if (typeof getComputedStyle === 'function') return getComputedStyle(el);
      if (window.getComputedStyle) return window.getComputedStyle(el);
    } catch (e) {}
    return null;
  }

  function isHttpsUrl(value) {
    if (typeof value !== 'string') return false;
    var s = value.trim();
    if (!s) return false;
    try {
      var u = new URL(s);
      return u.protocol === 'https:' && !!u.hostname;
    } catch (e) {
      return false;
    }
  }

  // Only message-embedded cover fields are legal here. Author avatars (content_thumb) are never used.
  function collectCoverUrls(content) {
    if (!content || typeof content !== 'object') return [];
    var out = [];
    var seen = {};
    function add(val) {
      if (typeof val === 'string') {
        var s = val.trim();
        if (isHttpsUrl(s) && !seen[s]) { seen[s] = true; out.push(s); }
        return;
      }
      var list = null;
      if (Array.isArray(val)) list = val;
      else if (val && typeof val === 'object' && Array.isArray(val.url_list)) list = val.url_list;
      if (!list) return;
      for (var i = 0; i < list.length; i++) add(list[i]);
    }
    add(content.cover_url_v2);
    add(content.cover_url);
    return out;
  }

  function parseContent(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var candidates = [raw.content, raw.parsedContent];
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (typeof c === 'string') {
        try { c = JSON.parse(c); } catch (e) { c = null; }
      }
      if (c && typeof c === 'object' && !Array.isArray(c)) return c;
    }
    return null;
  }

  function validItemId(value) {
    var s = '';
    if (typeof value === 'string') s = value.trim();
    else if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) s = String(value);
    if (!/^\d{1,32}$/.test(s) || /^0+$/.test(s)) return '';
    return s;
  }

  function parseType8Fallback(raw) {
    if (!raw || typeof raw !== 'object' || Number(raw.type) !== 8) return null;
    var content = parseContent(raw);
    if (!content) return null;
    var itemId = validItemId(content.itemId);
    if (!itemId) return null;
    var urls = collectCoverUrls(content);
    if (!urls.length) return null;
    return {
      itemId: itemId,
      videoUrl: 'https://www.douyin.com/video/' + itemId,
      coverUrls: urls
    };
  }

  function getReactFiber(el) {
    if (!el || typeof el !== 'object') return null;
    try {
      var keys = Object.keys(el);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i].indexOf('__reactFiber$') === 0) return el[keys[i]];
      }
    } catch (e) {}
    return null;
  }

  function readFiberMessage(el) {
    var f = getReactFiber(el);
    for (var i = 0; f && i < 28; f = f.return, i++) {
      var mp = f.memoizedProps;
      if (!mp || typeof mp !== 'object') continue;
      var cand = mp.message || mp.messageInfo || mp.msg;
      if (cand && typeof cand === 'object' && (cand.serverId || cand.clientId || cand.messageId || cand.type !== undefined)) return cand;
    }
    return null;
  }

  function rawMessageId(raw) {
    if (!raw || typeof raw !== 'object') return '';
    var id = raw.serverId || raw.messageId || raw.clientId || raw.uuid || raw.msgId || '';
    return id === '' || id == null ? '' : String(id);
  }

  function findCardRaw(container, row) {
    var raw = readFiberMessage(container);
    if (!raw && row) raw = readFiberMessage(row);
    if (!raw && row && row.querySelectorAll) {
      var divs = row.querySelectorAll('div');
      for (var i = 0; i < divs.length && i < 80; i++) {
        raw = readFiberMessage(divs[i]);
        if (raw) break;
      }
    }
    var wantId = row && row.getAttribute ? String(row.getAttribute('data-message-server-id') || '') : '';
    var gotId = rawMessageId(raw);
    if (wantId && gotId && wantId !== gotId) return null;
    return raw;
  }

  // Native covers can be an <img>/<video>/<canvas>/<picture> or a CSS background-image url().
  // Our own marked fallback <img> never counts as native.
  function hasNativeCover(container, ownImg) {
    if (!container) return false;
    function isOwn(el) { return el === ownImg || (el.getAttribute && el.getAttribute(ATTR) === ATTR_IMG); }
    function hasBg(el) {
      if (!el || isOwn(el)) return false;
      var cs = styleOf(el);
      var bg = cs && cs.backgroundImage ? String(cs.backgroundImage) : '';
      return /url\(/i.test(bg);
    }
    if (hasBg(container)) return true;
    var nodes = container.querySelectorAll ? container.querySelectorAll('*') : [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (isOwn(el)) continue;
      var tag = String(el.tagName || '').toUpperCase();
      if (tag === 'IMG' || tag === 'VIDEO' || tag === 'CANVAS' || tag === 'PICTURE') return true;
      if (hasBg(el)) return true;
    }
    return false;
  }

  function disconnectState(st) {
    if (!st) return;
    st.active = false;
    if (st.nativeObserver) {
      try { st.nativeObserver.disconnect(); } catch (e) {}
      st.nativeObserver = null;
    }
    var img = st.img;
    st.img = null;
    if (img) {
      img.onload = null;
      img.onerror = null;
      if (img.parentNode) {
        try { img.parentNode.removeChild(img); } catch (e) {}
      }
    }
  }

  // Remove only nodes/attrs owned by this fallback. Native children are never touched.
  function cleanupFallback(container) {
    if (!container) return;
    var st = containerStates ? containerStates.get(container) : null;
    if (st) disconnectState(st);
    if (containerStates) containerStates.delete(container);
    if (container.querySelectorAll) {
      var ours = container.querySelectorAll('img[' + ATTR + '="' + ATTR_IMG + '"]');
      for (var i = 0; i < ours.length; i++) {
        var img = ours[i];
        img.onload = null;
        img.onerror = null;
        if (img.parentNode) {
          try { img.parentNode.removeChild(img); } catch (e) {}
        }
      }
    }
    if (container.getAttribute && container.getAttribute(ATTR) === ATTR_COVER) {
      try { container.removeAttribute(ATTR); } catch (e) {}
    }
  }

  function failFallback(st) {
    if (!st || !st.active) return;
    var container = st.container;
    var itemId = st.itemId;
    cleanupFallback(container);
    if (failedContainers) failedContainers.set(container, itemId);
  }

  function tryNextCandidate(st) {
    if (!st || !st.active || !st.img) return;
    if (st.nextIndex >= st.coverUrls.length) {
      failFallback(st);
      return;
    }
    var url = st.coverUrls[st.nextIndex++];
    st.lastTriedUrl = url;
    try {
      st.img.src = url;
    } catch (e) {
      tryNextCandidate(st);
    }
  }

  function watchContainer(st) {
    if (!window.MutationObserver) return;
    try {
      var obs = new MutationObserver(function () { scheduleScan(); });
      obs.observe(st.container, { childList: true, attributes: true, attributeFilter: ['class', 'style'] });
      st.nativeObserver = obs;
    } catch (e) {}
  }

  function processContainer(container, rawOverride, hasOverride) {
    if (!container || !containerStates) return false;
    var row = container.closest ? container.closest(ROW_SEL) : null;
    if (!row) {
      if (container.getAttribute && container.getAttribute(ATTR) === ATTR_COVER) cleanupFallback(container);
      if (failedContainers) failedContainers.delete(container);
      return false;
    }
    var st = containerStates.get(container);
    if (hasNativeCover(container, st && st.img)) {
      if (st || container.getAttribute(ATTR) === ATTR_COVER) cleanupFallback(container);
      if (failedContainers) failedContainers.delete(container);
      return false;
    }

    var raw = hasOverride ? rawOverride : findCardRaw(container, row);
    var parsed = parseType8Fallback(raw);
    if (!parsed) {
      if (st || container.getAttribute(ATTR) === ATTR_COVER) cleanupFallback(container);
      if (failedContainers) failedContainers.delete(container);
      return false;
    }

    var failedId = failedContainers ? failedContainers.get(container) : '';
    if (failedId && failedId === parsed.itemId) {
      if (st || container.getAttribute(ATTR) === ATTR_COVER) cleanupFallback(container);
      return false;
    }
    if (failedContainers && failedId) failedContainers.delete(container);

    if (st && st.active && st.itemId === parsed.itemId && st.img && st.img.parentNode === container) {
      if (container.getAttribute(ATTR) !== ATTR_COVER) container.setAttribute(ATTR, ATTR_COVER);
      return false;
    }
    if (st || container.getAttribute(ATTR) === ATTR_COVER) cleanupFallback(container);

    st = {
      container: container,
      itemId: parsed.itemId,
      videoUrl: parsed.videoUrl,
      coverUrls: parsed.coverUrls,
      nextIndex: 0,
      lastTriedUrl: '',
      img: null,
      active: true,
      nativeObserver: null
    };
    containerStates.set(container, st);
    container.setAttribute(ATTR, ATTR_COVER);

    var img = document.createElement('img');
    st.img = img;
    img.setAttribute(ATTR, ATTR_IMG);
    img.setAttribute('draggable', 'false');
    img.draggable = false;
    img.alt = '';
    img.style.width = '100%';
    img.style.height = '100%';
    img.style.objectFit = 'cover';
    img.style.objectPosition = 'center';
    img.style.display = 'block';
    img.style.pointerEvents = 'none';
    img.onload = function () {
      if (st.active && st.img === img) st.loaded = true;
    };
    img.onerror = function () {
      if (!st.active || st.img !== img) return;
      tryNextCandidate(st);
    };
    try {
      container.appendChild(img);
    } catch (e) {
      failFallback(st);
      return false;
    }
    watchContainer(st);
    tryNextCandidate(st);
    return st.active && containerStates.has(container);
  }

  function scanCards() {
    if (!document.querySelectorAll || !containerStates) return 0;
    var applied = 0;
    var cards = document.querySelectorAll(ROW_SEL + ' ' + COVER_SEL);
    for (var i = 0; i < cards.length; i++) {
      try {
        if (processContainer(cards[i])) applied++;
      } catch (e) {}
    }
    var marked = document.querySelectorAll('[' + ATTR + '="' + ATTR_COVER + '"]');
    for (var j = 0; j < marked.length; j++) {
      var el = marked[j];
      var inRow = !!(el.closest && el.closest(ROW_SEL));
      var stillCover = false;
      try { stillCover = el.matches && el.matches(COVER_SEL); } catch (e) {}
      if (!inRow || !stillCover) cleanupFallback(el);
    }
    return applied;
  }

  function onClickCapture(ev) {
    if (!ev || (ev.button !== undefined && ev.button !== 0)) return;
    var target = ev.target;
    if (!target || !target.closest) return;
    var card = target.closest(CARD_SEL);
    if (!card || !card.querySelector) return;
    var cover = card.querySelector(COVER_SEL + '[' + ATTR + '="' + ATTR_COVER + '"]');
    if (!cover) return;
    // Do not hijack inner interactive controls (<button>, <a>) inside the card;
    // keep cover and play-icon clicks (which are <div>s) handled by the fallback.
    var innerCtrl = target.closest('button, a');
    if (innerCtrl && innerCtrl !== card && innerCtrl !== cover && innerCtrl.closest && innerCtrl.closest(CARD_SEL) === card) return;
    var st = containerStates ? containerStates.get(cover) : null;
    if (!st || !st.active) return;
    if (hasNativeCover(cover, st.img)) {
      cleanupFallback(cover);
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    try { window.open(st.videoUrl, '_blank', 'noopener'); } catch (e) {}
  }

  function scheduleScan(delay) {
    if (!started || scheduleTimer) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (document.querySelector && !document.querySelector(COVER_SEL) && !document.querySelector('[' + ATTR + '="' + ATTR_COVER + '"]')) return;
    var wait = typeof delay === 'number' ? delay : SCAN_DELAY_MS;
    scheduleTimer = setTimeout(function () {
      scheduleTimer = 0;
      if (!started) return;
      try { scanCards(); } catch (e) {}
    }, wait);
  }

  function start() {
    if (started) return;
    started = true;
    if (!clickBound && document.addEventListener) {
      document.addEventListener('click', onClickCapture, true);
      clickBound = true;
    }
    scheduleScan(0);
    if (window.MutationObserver && document.documentElement) {
      try {
        docObserver = new MutationObserver(function () { scheduleScan(); });
        docObserver.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['data-message-server-id']
        });
      } catch (e) { docObserver = null; }
    }
  }

  function stop() {
    started = false;
    if (scheduleTimer) { clearTimeout(scheduleTimer); scheduleTimer = 0; }
    if (docObserver) { try { docObserver.disconnect(); } catch (e) {} docObserver = null; }
    if (clickBound && document.removeEventListener) {
      document.removeEventListener('click', onClickCapture, true);
      clickBound = false;
    }
    var marked = document.querySelectorAll ? document.querySelectorAll('[' + ATTR + '="' + ATTR_COVER + '"]') : [];
    for (var i = 0; i < marked.length; i++) cleanupFallback(marked[i]);
    containerStates = typeof WeakMap === 'function' ? new WeakMap() : null;
    failedContainers = typeof WeakMap === 'function' ? new WeakMap() : null;
  }

  window.__DWD_IM_VIDEO8_FALLBACK__ = {
    collectCoverUrls: collectCoverUrls,
    parseType8Fallback: parseType8Fallback,
    hasNativeCover: hasNativeCover,
    processContainer: processContainer,
    cleanupFallback: cleanupFallback,
    scanCards: scanCards,
    onClickCapture: onClickCapture,
    start: start,
    stop: stop,
    getConfig: function () { return { scanDelayMs: SCAN_DELAY_MS, attr: ATTR }; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
