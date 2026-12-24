// SPDX-License-Identifier: MIT
// ==UserScript==
// @name         Douyin IM Chat History Exporter
// @version      1.0.0
// @description  Lightweight local chat history exporter for Douyin Web IM via React Fiber + native scroll pagination (no fetch/XHR hooks)
// @match        *://*.douyin.com/*
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (window.__DWD_IM_EXPORT_LOADED__) return;
  window.__DWD_IM_EXPORT_LOADED__ = true;

  var STYLE_ID = 'dwd-imexp-style';
  var PANEL_ID = 'dwd-imexp-panel';
  var MIN_SCROLL_THROTTLE_MS = 80;
  var WAIT_GROW_TIMEOUT_MS = 950;
  var UI_THROTTLE_MS = 160;
  var MAX_NO_NEW = 5;
  var MAX_PAGES = 400;
  var LAST_EXPORT_PREFIX = 'dwd_imexp_last_';
  var PREFS_KEY = 'dwd_imexp_prefs_v1';

  var EXPORT_SVG = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h7A2.5 2.5 0 0 1 16 5.5v6A2.5 2.5 0 0 1 13.5 14H9l-3.5 3v-3H6.5A2.5 2.5 0 0 1 4 11.5v-6Z"/><path d="M10 6.2v4.3M8.2 8.8 10 10.6l1.8-1.8"/></svg>';
  var FLAG_START_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 2.5v11M3.5 3.5h8L9.6 6.2l1.9 2.8h-8"/></svg>';
  var FLAG_END_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2.5v11M12.5 3.5h-8L6.4 6.2 4.5 9h8"/></svg>';

  function safeGetItem(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function safeSetItem(key, val) {
    try { localStorage.setItem(key, String(val)); return true; } catch (e) { return false; }
  }

  function safeGetJson(key, fallback) {
    var raw = safeGetItem(key);
    if (!raw) return fallback;
    try {
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function safeSetJson(key, val) {
    try { return safeSetItem(key, JSON.stringify(val)); } catch (e) { return false; }
  }

  function loadPrefs() {
    var d = { mode: 'all', senderFilter: 'all', typeFilter: 'all', format: 'md', incremental: false, scrollThrottleMs: MIN_SCROLL_THROTTLE_MS };
    var p = safeGetJson(PREFS_KEY, null);
    if (!p) return d;
    if (p.mode === 'all' || p.mode === 'range' || p.mode === 'anchors') d.mode = p.mode;
    if (p.senderFilter === 'all' || p.senderFilter === 'self' || p.senderFilter === 'peer') d.senderFilter = p.senderFilter;
    if (p.typeFilter === 'all' || p.typeFilter === 'text' || p.typeFilter === 'share') d.typeFilter = p.typeFilter;
    if (p.format === 'md' || p.format === 'txt' || p.format === 'json' || p.format === 'html') d.format = p.format;
    var th = Number(p.scrollThrottleMs);
    if (Number.isFinite(th) && th >= 40 && th <= 300) d.scrollThrottleMs = Math.round(th);
    d.incremental = !!p.incremental;
    return d;
  }

  function savePrefs() {
    safeSetJson(PREFS_KEY, {
      mode: state.mode,
      senderFilter: state.senderFilter,
      typeFilter: state.typeFilter,
      format: state.format,
      incremental: !!state.incremental,
      scrollThrottleMs: state.scrollThrottleMs
    });
  }

  var _initPrefs = loadPrefs();
  var state = {
    open: false,
    running: false,
    cancel: false,
    mode: _initPrefs.mode,
    senderFilter: _initPrefs.senderFilter,
    typeFilter: _initPrefs.typeFilter,
    format: _initPrefs.format,
    scrollThrottleMs: _initPrefs.scrollThrottleMs,
    rangeStart: '',
    rangeEnd: '',
    anchorA: null,         // { id, ts, summary }
    anchorB: null,         // { id, ts, summary }
    incremental: _initPrefs.incremental,
    collected: [],         // normalized messages sorted asc
    filtered: [],
    myUserId: '',
    peerUid: '',
    peerName: '',
    convId: '',
    lastMsgCtx: null,      // transient { id, ts, summary } for inline menu buttons
    savedScrollEl: null,
    savedScrollTop: 0,
    savedScrollHeight: 0,
    statusText: '就绪',
    progressPct: 0
  };

  var panelEl = null;
  var activeAbortWait = null;
  var menuTimers = [];

  function clearMenuTimers() {
    while (menuTimers.length) clearTimeout(menuTimers.pop());
  }

  function scheduleMenuInject() {
    clearMenuTimers();
    menuTimers.push(setTimeout(injectMenuExt, 60));
    menuTimers.push(setTimeout(injectMenuExt, 200));
  }

  function cancelRun() {
    state.cancel = true;
    if (typeof activeAbortWait === 'function') {
      var fn = activeAbortWait;
      activeAbortWait = null;
      fn();
    }
  }

  function sanitizeFilename(name, fallback) {
    var s = String(name == null ? '' : name)
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/g, '');
    if (!s) s = fallback || 'douyin-chat';
    return s.length > 80 ? s.slice(0, 80).trim() : s;
  }

  function toTimestampMs(val) {
    if (val == null) return 0;
    if (typeof val === 'number' && Number.isFinite(val)) {
      if (val <= 0) return 0;
      return val < 1e11 ? Math.round(val * 1000) : Math.round(val);
    }
    if (typeof val === 'string') {
      var trimmed = val.trim();
      if (!trimmed) return 0;
      if (/^\d+$/.test(trimmed)) return toTimestampMs(Number(trimmed));
      var parsed = Date.parse(trimmed);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    if (val instanceof Date) {
      var t = val.getTime();
      return Number.isFinite(t) ? t : 0;
    }
    if (typeof val === 'object') {
      if (typeof val.toNumber === 'function') {
        try { return toTimestampMs(val.toNumber()); } catch (e) {}
      }
      if (typeof val.getTime === 'function') {
        try { return toTimestampMs(val.getTime()); } catch (e) {}
      }
      // Handle protobufjs Long { low, high }
      if (typeof val.low === 'number' && typeof val.high === 'number') {
        return toTimestampMs(val.high * 4294967296 + (val.low >>> 0));
      }
      if (val.seconds !== undefined) {
        return toTimestampMs(Number(val.seconds) * 1000 + Math.round(Number(val.nanos || 0) / 1e6));
      }
    }
    return 0;
  }

  function pad2(n) { return n < 10 ? ('0' + n) : String(n); }

  function formatDateKey(ts) {
    if (!ts) return '未知日期';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '未知日期';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function formatTimeOnly(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function formatDateTime(ts) {
    var t = formatTimeOnly(ts);
    return t ? (formatDateKey(ts) + ' ' + t) : '';
  }

  function parseDateInput(str) {
    if (!str || typeof str !== 'string') return 0;
    var s = str.trim();
    if (!s) return 0;
    var t = new Date(s.replace(' ', 'T')).getTime();
    return Number.isFinite(t) ? t : 0;
  }

  function getMsgId(m) {
    if (!m || typeof m !== 'object') return '';
    var raw = m.serverId || m.messageId || m.clientId || m.uuid || m.msgId || '';
    return raw ? String(raw) : '';
  }

  function normalizeReactionName(rawKey) {
    if (typeof rawKey !== 'string') return '';
    var s = rawKey.trim();
    if (s.indexOf('se:') === 0) s = s.slice(3).trim();
    else if (s.indexOf('e:') === 0) s = s.slice(2).trim();
    return s;
  }

  function extractReactions(msg) {
    var prop = msg && msg.property;
    if (!prop || typeof prop !== 'object') return [];
    var out = [];
    var keys;
    try { keys = Object.keys(prop); } catch (e) { return []; }
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var list = prop[k];
      if (!Array.isArray(list) || !list.length) continue;
      // Verified Douyin Web IM semantics (v2.9.3): deleted=1/true or status=0 means removed.
      var count = 0;
      for (var j = 0; j < list.length; j++) {
        var entry = list[j];
        if (!entry || typeof entry !== 'object') continue;
        if (entry.deleted === true || Number(entry.deleted) === 1) continue;
        if (entry.status !== undefined && Number(entry.status) === 0) continue;
        count++;
      }
      if (!count) continue;
      var name = normalizeReactionName(k);
      if (name) out.push({ name: name, count: count });
    }
    return out;
  }

  function safeParseJson(raw) {
    if (!raw) return null;
    if (typeof raw === 'object') return raw;
    if (typeof raw !== 'string') return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  function pickFirstUrl(val) {
    if (!val) return '';
    if (typeof val === 'string') return val.trim();
    if (typeof val === 'object' && Array.isArray(val.url_list)) {
      for (var i = 0; i < val.url_list.length; i++) {
        if (typeof val.url_list[i] === 'string' && val.url_list[i].trim()) {
          return val.url_list[i].trim();
        }
      }
    }
    return '';
  }

  function renderSystemTemplate(rawText, template, peerName) {
    var out = String(rawText || '');
    if (!out || !Array.isArray(template) || !template.length) return out;
    var map = {};
    for (var i = 0; i < template.length; i++) {
      var item = template[i];
      if (!item || item.key === undefined) continue;
      var usePeer = item.extra && String(item.extra.use_peer_user_name) === '1';
      map[String(item.key)] = (usePeer && peerName) ? String(peerName) : (item.name != null ? String(item.name) : '');
    }
    out = out.replace(/\{\{(\w+)\}\}/g, function (all, k) {
      return map[k] !== undefined ? map[k] : all;
    });
    return out.replace(/([\u4e00-\u9fa5])\s+([\u4e00-\u9fa5])/g, '$1$2').trim();
  }

  function normalizeMessage(rawMsg, myUserId, peerName) {
    if (!rawMsg || typeof rawMsg !== 'object') return null;
    var activePeer = peerName || state.peerName || '';
    var id = getMsgId(rawMsg);
    var ts = toTimestampMs(rawMsg.createdAt || rawMsg.createTime || rawMsg.sendTime || 0);
    var senderId = rawMsg.sender !== undefined ? String(rawMsg.sender) : (rawMsg.uid !== undefined ? String(rawMsg.uid) : '');
    var isSelf = false;
    if (myUserId && senderId) {
      isSelf = senderId === String(myUserId);
    } else if (typeof rawMsg.isFromMe === 'boolean') {
      isSelf = rawMsg.isFromMe;
    } else if (typeof rawMsg.isMyMessage === 'boolean') {
      isSelf = rawMsg.isMyMessage;
    }

    var contentObj = safeParseJson(rawMsg.content) || safeParseJson(rawMsg.parsedContent);
    var mType = Number(rawMsg.type);
    var isRecalled = !!(rawMsg.isRecalled || rawMsg.recalled || rawMsg.recallStatus === 1);
    var kind = 'other';
    var text = '';
    var share = null;
    var quote = null;

    if (isRecalled) {
      kind = 'recalled';
      text = isSelf ? '[你撤回了一条消息]' : '[对方撤回了一条消息]';
    } else if (mType === 1) {
      kind = 'system';
      var rawTips = (contentObj && (contentObj.tips || (typeof contentObj.template === 'string' ? contentObj.template : ''))) || (typeof rawMsg.content === 'string' ? rawMsg.content : '[系统消息]');
      text = renderSystemTemplate(rawTips, contentObj && contentObj.template, activePeer);
    } else if (mType === 7) {
      kind = 'text';
      text = (contentObj && contentObj.text != null) ? String(contentObj.text) : (typeof rawMsg.content === 'string' ? rawMsg.content : '');
    } else if (mType === 8 || mType === 77) {
      kind = 'share';
      var awemeId = (contentObj && (contentObj.itemId || contentObj.aweme_id || contentObj.awemeId || contentObj.group_id || '')) || '';
      awemeId = awemeId ? String(awemeId) : '';
      var authorUid = (contentObj && (contentObj.uid || contentObj.author_id || '')) || '';
      authorUid = authorUid ? String(authorUid) : '';
      var isImagePost = mType === 77 || (contentObj && Number(contentObj.image_count || 0) > 0);
      var url = awemeId ? ('https://www.douyin.com/' + (isImagePost ? 'note/' : 'video/') + awemeId) : '';
      share = {
        awemeId: awemeId,
        subType: isImagePost ? 'image' : 'video',
        title: String((contentObj && (contentObj.content_title || contentObj.title || contentObj.desc)) || '').trim(),
        author: String((contentObj && (contentObj.content_name || contentObj.author_name)) || '').trim(),
        authorUid: authorUid,
        cover: (contentObj && (pickFirstUrl(contentObj.cover_url_v2) || pickFirstUrl(contentObj.cover_url) || pickFirstUrl(contentObj.content_thumb))) || '',
        url: url
      };
      var parts = [isImagePost ? '[分享图文]' : '[分享视频]'];
      if (share.title) parts.push(share.title);
      if (share.author) parts.push('@' + share.author);
      if (share.url) parts.push(share.url);
      text = parts.join(' ');
    } else if (mType === 105) {
      kind = 'quote';
      quote = {
        comment: String((contentObj && contentObj.comment) || '').trim(),
        author: String((contentObj && contentObj.comment_user_name) || '').trim(),
        awemeTitle: String((contentObj && contentObj.aweme_title) || '').trim()
      };
      text = '[引用/评论分享] ' + [quote.author ? (quote.author + ': ') : '', quote.comment, quote.awemeTitle ? ('（原作品：' + quote.awemeTitle + '）') : ''].join('').trim();
    } else if (mType === 2 || mType === 5 || mType === 111) {
      kind = 'image';
      var lbl = contentObj && (contentObj.display_name || contentObj.name || contentObj.text);
      text = lbl ? ('[图片/表情] ' + String(lbl)) : '[图片/表情]';
    } else if (contentObj && typeof contentObj.text === 'string' && contentObj.text.trim()) {
      kind = 'text';
      text = contentObj.text.trim();
    } else if (contentObj && (contentObj.tips || contentObj.display_name)) {
      text = String(contentObj.tips || contentObj.display_name);
    } else if (typeof rawMsg.content === 'string' && rawMsg.content.length < 120 && rawMsg.content.charAt(0) !== '{') {
      text = rawMsg.content;
    } else {
      text = '[消息类型 ' + (Number.isFinite(mType) ? mType : '未知') + ']';
    }

    var reactions = extractReactions(rawMsg);
    if (!id) id = 'syn:' + ts + ':' + (isSelf ? '1' : '0') + ':' + String(text || '').slice(0, 24);

    return {
      id: id,
      ts: ts,
      timeText: formatDateTime(ts),
      type: Number.isFinite(mType) ? mType : -1,
      kind: kind,
      isSelf: isSelf,
      senderId: senderId,
      senderLabel: isSelf ? '我' : (activePeer || '对方'),
      text: text,
      share: share,
      quote: quote,
      reactions: reactions,
      rawContent: contentObj || (typeof rawMsg.content === 'string' ? rawMsg.content : null)
    };
  }

  function dedupeAndSort(messages) {
    var map = new Map();
    for (var i = 0; i < (messages || []).length; i++) {
      var m = messages[i];
      if (!m || !m.id) continue;
      if (!map.has(m.id)) {
        map.set(m.id, m);
      } else {
        var prev = map.get(m.id);
        if ((!prev.ts && m.ts) || ((m.reactions || []).length > (prev.reactions || []).length)) {
          map.set(m.id, m);
        }
      }
    }
    var arr = Array.from(map.values());
    arr.sort(function (a, b) {
      if (a.ts !== b.ts) return a.ts - b.ts;
      return String(a.id).localeCompare(String(b.id));
    });
    return arr;
  }

  function filterMessages(messages, opts) {
    opts = opts || {};
    var arr = dedupeAndSort(messages);
    var mode = opts.mode || 'all';
    var startMs = opts.startMs || 0;
    var endMs = opts.endMs || 0;

    if (mode === 'range') {
      if (startMs && endMs && startMs > endMs) {
        var tmp = startMs; startMs = endMs; endMs = tmp;
      }
      arr = arr.filter(function (m) {
        if (!m.ts) return false;
        if (startMs && m.ts < startMs) return false;
        if (endMs && m.ts > endMs) return false;
        return true;
      });
    } else if (mode === 'anchors' && opts.anchorA && opts.anchorB) {
      var idxA = -1, idxB = -1;
      for (var i = 0; i < arr.length; i++) {
        if (arr[i].id === opts.anchorA.id) idxA = i;
        if (arr[i].id === opts.anchorB.id) idxB = i;
      }
      if (idxA >= 0 && idxB >= 0) {
        arr = arr.slice(Math.min(idxA, idxB), Math.max(idxA, idxB) + 1);
      } else if (opts.anchorA.ts && opts.anchorB.ts) {
        var minTs = Math.min(opts.anchorA.ts, opts.anchorB.ts);
        var maxTs = Math.max(opts.anchorA.ts, opts.anchorB.ts);
        arr = arr.filter(function (m) { return m.ts >= minTs && m.ts <= maxTs; });
      } else {
        arr = [];
      }
    }

    if (opts.incremental && opts.lastExportedId) {
      var lastIdx = -1;
      for (var k = 0; k < arr.length; k++) {
        if (arr[k].id === opts.lastExportedId) lastIdx = k;
      }
      if (lastIdx >= 0) arr = arr.slice(lastIdx + 1);
    }

    if (opts.senderFilter === 'self') arr = arr.filter(function (m) { return m.isSelf; });
    else if (opts.senderFilter === 'peer') arr = arr.filter(function (m) { return !m.isSelf; });

    if (opts.typeFilter === 'text') arr = arr.filter(function (m) { return m.kind === 'text'; });
    else if (opts.typeFilter === 'share') arr = arr.filter(function (m) { return m.kind === 'share' || m.kind === 'quote'; });

    return arr;
  }

  function shouldEarlyStop(collectedMap, opts) {
    if (!opts) return false;
    var mode = opts.mode || 'all';
    if (opts.incremental && opts.lastExportedId && collectedMap.has(opts.lastExportedId)) return true;
    if (mode === 'all') return false;
    var oldestTs = Infinity;
    collectedMap.forEach(function (m) {
      if (m.ts && m.ts < oldestTs) oldestTs = m.ts;
    });
    if (mode === 'range' && opts.startMs > 0 && oldestTs < opts.startMs) return true;
    if (mode === 'anchors' && opts.anchorA && opts.anchorB) {
      if (collectedMap.has(opts.anchorA.id) && collectedMap.has(opts.anchorB.id)) return true;
      var minAnchorTs = Math.min(opts.anchorA.ts || Infinity, opts.anchorB.ts || Infinity);
      if (Number.isFinite(minAnchorTs) && oldestTs < minAnchorTs) return true;
    }
    return false;
  }

  function formatReactionsList(reactions) {
    if (!Array.isArray(reactions) || !reactions.length) return '';
    var parts = [];
    for (var i = 0; i < reactions.length; i++) {
      var r = reactions[i];
      parts.push(r.name + (r.count > 1 ? ('×' + r.count) : ''));
    }
    return parts.join(' ');
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function serializeMessages(messages, format, meta) {
    meta = meta || {};
    var arr = Array.isArray(messages) ? messages : [];
    var peer = meta.peerName || '联系人';
    if (format === 'json') {
      return JSON.stringify({
        exportedAt: new Date().toISOString(),
        peer: peer,
        conversationId: meta.convId || '',
        count: arr.length,
        messages: arr
      }, null, 2);
    }
    var out = [];
    if (format === 'txt') {
      out.push('=== 抖音私信导出：' + peer + '（' + arr.length + ' 条）===', '');
      for (var i = 0; i < arr.length; i++) {
        var m = arr[i];
        var rxTxt = formatReactionsList(m.reactions);
        out.push('[' + (m.timeText || '未知时间') + '] ' + (m.senderLabel || (m.isSelf ? '我' : peer)) + ': ' + m.text + (rxTxt ? (' 〔回应：' + rxTxt + '〕') : ''));
      }
      return out.join('\n');
    }
    if (format === 'html') {
      out.push(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
        '<title>' + escapeHtml('抖音私信 - ' + peer) + '</title>',
        '<style>body{margin:0;padding:24px;background:#161823;color:#f3f4f7;font:14px/1.55 "Segoe UI Variable","Microsoft YaHei UI",system-ui,sans-serif;}',
        '.wrap{max-width:760px;margin:0 auto;}h1{font-size:18px;margin:0 0 18px;}',
        '.msg{display:flex;flex-direction:column;margin-bottom:14px;}.msg.self{align-items:flex-end;}.msg.peer{align-items:flex-start;}',
        '.meta{font-size:12px;color:#8b92a6;margin-bottom:4px;}',
        '.bubble{max-width:78%;padding:10px 14px;border-radius:12px;background:#242736;white-space:pre-wrap;word-break:break-word;}',
        '.msg.self .bubble{background:#fe2c55;color:#fff;}',
        '.rx{font-size:11px;color:#a9b0c2;margin-top:4px;}</style></head><body><div class="wrap">',
        '<h1>' + escapeHtml('抖音私信：' + peer + '（' + arr.length + ' 条）') + '</h1>'
      );
      for (var h = 0; h < arr.length; h++) {
        var hm = arr[h];
        var rxH = formatReactionsList(hm.reactions);
        out.push(
          '<div class="msg ' + (hm.isSelf ? 'self' : 'peer') + '"><div class="meta">' +
          escapeHtml(hm.senderLabel || (hm.isSelf ? '我' : peer)) + ' · ' + escapeHtml(hm.timeText || '') +
          '</div><div class="bubble">' + escapeHtml(hm.text) + '</div>' +
          (rxH ? ('<div class="rx">' + escapeHtml(rxH) + '</div>') : '') + '</div>'
        );
      }
      out.push('</div></body></html>');
      return out.join('\n');
    }
    // Default: Markdown grouped by date
    out.push('# 抖音私信：' + peer, '', '> 共 ' + arr.length + ' 条消息', '');
    var curDate = '';
    for (var j = 0; j < arr.length; j++) {
      var item = arr[j];
      var dk = formatDateKey(item.ts);
      if (dk !== curDate) {
        curDate = dk;
        out.push('## ' + dk, '');
      }
      var who = item.isSelf ? '**我**' : ('**' + (item.senderLabel || peer) + '**');
      var rxMd = formatReactionsList(item.reactions);
      out.push('- `' + (formatTimeOnly(item.ts) || '--:--:--') + '` ' + who + '：' + String(item.text || '').replace(/\r?\n/g, '  \n  ') + (rxMd ? (' 〔回应：' + rxMd + '〕') : ''));
    }
    return out.join('\n');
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

  function findFiberMessage(el) {
    var f = getReactFiber(el);
    for (var i = 0; f && i < 24; f = f.return, i++) {
      var mp = f.memoizedProps;
      if (!mp || typeof mp !== 'object') continue;
      var cand = mp.message || mp.messageInfo || mp.msg;
      if (cand && typeof cand === 'object' && (cand.serverId || cand.clientId || cand.messageId || cand.type !== undefined)) {
        return cand;
      }
    }
    return null;
  }

  function resolveMyUserIdFromConv(convId, peerUid) {
    if (!convId || !peerUid) return '';
    var parts = String(convId).split(':');
    if (parts.length < 4) return '';
    var u1 = parts[parts.length - 2];
    var u2 = parts[parts.length - 1];
    var p = String(peerUid);
    if (!/^\d+$/.test(u1) || !/^\d+$/.test(u2)) return '';
    if (u1 === p && u2 !== p) return u2;
    if (u2 === p && u1 !== p) return u1;
    return '';
  }

  function readHeaderPeerName() {
    var headerEl = document.querySelector('.RightPanelHeadertitle, .StackLayoutStackChatHeadertitle');
    if (headerEl && headerEl.textContent && headerEl.textContent.trim()) return headerEl.textContent.trim();
    var activeConv = document.querySelector('.conversationConversationItemcurConversation, .conversationConversationItemactive');
    if (activeConv) {
      var nameEl = activeConv.querySelector('.conversationConversationItemtitle, [class*="title"], [class*="name"]');
      if (nameEl && nameEl.textContent && nameEl.textContent.trim()) return nameEl.textContent.trim();
    }
    return '';
  }

  function detectContext() {
    var prevConvId = state.convId;
    var peerUid = '';
    var detectedConvId = '';
    state.peerName = readHeaderPeerName();
    state.peerUid = '';
    state.myUserId = '';

    try {
      var u = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.user && window.__INITIAL_STATE__.user.userId;
      if (u) state.myUserId = String(u);
    } catch (e) {}

    var list = document.querySelector('.messageMessageListwrapper');
    if (list) {
      for (var lf = getReactFiber(list), lh = 0; lf && lh < 24; lf = lf.return, lh++) {
        var lmp = lf.memoizedProps;
        if (!lmp || typeof lmp !== 'object') continue;
        if (!detectedConvId && lmp.curConversation && lmp.curConversation.coreInfo && lmp.curConversation.coreInfo.conversationId) {
          detectedConvId = String(lmp.curConversation.coreInfo.conversationId);
        }
        if (lmp.opponentUserProfile) {
          var op = lmp.opponentUserProfile;
          if (!peerUid && (op.uid || op.userId || op.id)) peerUid = String(op.uid || op.userId || op.id);
          if (!state.peerName) {
            var opName = op.remarkName || op.remark || op.nickname || op.name || '';
            if (opName) state.peerName = String(opName).trim();
          }
        }
        if (detectedConvId && peerUid && state.peerName) break;
      }
      if (!detectedConvId) {
        var divs = list.querySelectorAll('div');
        for (var i = 0; i < divs.length && i < 160; i++) {
          var m = findFiberMessage(divs[i]);
          if (m && m.conversationId) { detectedConvId = String(m.conversationId); break; }
        }
      }
    }

    state.convId = detectedConvId;
    state.peerUid = peerUid;

    if (!state.myUserId && detectedConvId && peerUid) {
      state.myUserId = resolveMyUserIdFromConv(detectedConvId, peerUid);
    }
    if (!state.myUserId) {
      try {
        var lsCandidates = [];
        for (var li = 0; li < localStorage.length; li++) {
          var lk = localStorage.key(li);
          var lm = lk && lk.match(/^im_pref2:imsdk_preferences_(\d+):/);
          if (lm && lm[1] && lsCandidates.indexOf(lm[1]) < 0) lsCandidates.push(lm[1]);
        }
        if (detectedConvId) {
          var cParts = detectedConvId.split(':');
          for (var ci = 0; ci < lsCandidates.length; ci++) {
            if (cParts.indexOf(lsCandidates[ci]) >= 0 && lsCandidates[ci] !== peerUid) {
              state.myUserId = lsCandidates[ci];
              break;
            }
          }
        }
        if (!state.myUserId && lsCandidates.length) state.myUserId = lsCandidates[0];
      } catch (e) {}
    }

    if (prevConvId && detectedConvId && prevConvId !== detectedConvId) {
      cancelRun();
      clearMenuTimers();
      state.anchorA = null;
      state.anchorB = null;
      state.lastMsgCtx = null;
      state.collected = [];
      state.filtered = [];
    }
  }

  function findScrollContainer() {
    var inner = document.querySelector('.messageMessageListlist');
    if (inner && inner.clientHeight > 100) return inner;
    var list = document.querySelector('.messageMessageListwrapper');
    if (!list) return null;
    var children = list.querySelectorAll('div');
    for (var j = 0; j < children.length; j++) {
      if (children[j].clientHeight > 150 && children[j].scrollHeight > children[j].clientHeight + 24) return children[j];
    }
    for (var cur = list, i = 0; cur && cur !== document.body && i < 6; i++, cur = cur.parentElement) {
      if (cur.scrollHeight > cur.clientHeight + 24) return cur;
    }
    return list;
  }

  function isColumnReverse(el) {
    if (!el) return false;
    try { return getComputedStyle(el).flexDirection === 'column-reverse'; } catch (e) { return false; }
  }

  function scrollToOldest(el, isRev) {
    if (!el) return;
    el.scrollTop = isRev ? -(el.scrollHeight - el.clientHeight) : 0;
    try { el.dispatchEvent(new Event('scroll', { bubbles: false })); } catch (e) {}
  }

  function waitForScrollGrowth(scrollEl, prevH, timeoutMs) {
    return new Promise(function (resolve) {
      var t0 = Date.now();
      var done = false;
      var obs = null;
      var timer = 0;
      var throttleTimer = 0;
      function cleanup() {
        if (obs) { try { obs.disconnect(); } catch (e) {} obs = null; }
        if (timer) { clearInterval(timer); timer = 0; }
        if (throttleTimer) { clearTimeout(throttleTimer); throttleTimer = 0; }
        if (activeAbortWait === abortNow) activeAbortWait = null;
      }
      function abortNow() {
        if (done) return;
        done = true;
        cleanup();
        resolve(false);
      }
      function finish(grew) {
        if (done) return;
        done = true;
        cleanup();
        var remain = Math.max(0, (state.scrollThrottleMs || MIN_SCROLL_THROTTLE_MS) - (Date.now() - t0));
        if (remain > 0 && !state.cancel) {
          throttleTimer = setTimeout(function () { throttleTimer = 0; resolve(grew); }, remain);
        } else {
          resolve(grew);
        }
      }
      activeAbortWait = abortNow;
      if (window.MutationObserver && scrollEl) {
        try {
          obs = new MutationObserver(function () {
            if (state.cancel) { abortNow(); return; }
            if (scrollEl.scrollHeight > prevH + 4) finish(true);
          });
          obs.observe(scrollEl, { childList: true });
        } catch (e) {}
      }
      timer = setInterval(function () {
        if (state.cancel || !scrollEl || !scrollEl.isConnected) { abortNow(); return; }
        if (scrollEl.scrollHeight > prevH + 4) { finish(true); return; }
        if (Date.now() - t0 >= timeoutMs) finish(false);
      }, 30);
    });
  }

  function isLoadingHistory(scrollEl) {
    if (!scrollEl || !scrollEl.querySelector) return false;
    var spin = scrollEl.querySelector('[class*="loading"], [class*="Loading"], [role="progressbar"]');
    if (!spin) return false;
    try {
      var cs = getComputedStyle(spin);
      return cs.display !== 'none' && cs.visibility !== 'hidden';
    } catch (e) {
      return false;
    }
  }

  function collectVisibleMessages(map, seenIds, parsedNodes) {
    var root = document.querySelector('.messageMessageListlist') || document.querySelector('.messageMessageListwrapper');
    if (!root) return 0;
    var added = 0;
    var nodes = root.querySelectorAll('div');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (parsedNodes && parsedNodes.has(node)) continue;
      var raw = findFiberMessage(node);
      if (!raw) continue;
      if (parsedNodes) parsedNodes.add(node);
      var rawId = getMsgId(raw);
      if (rawId && seenIds && seenIds.has(rawId)) continue;
      var norm = null;
      try { norm = normalizeMessage(raw, state.myUserId, state.peerName); } catch (e) { continue; }
      if (!norm) continue;
      if (seenIds) seenIds.add(norm.id);
      if (!map.has(norm.id)) {
        map.set(norm.id, norm);
        added++;
      } else if ((norm.reactions || []).length > (map.get(norm.id).reactions || []).length) {
        map.set(norm.id, norm);
      }
    }
    return added;
  }

  function getLastExportedId() {
    return state.convId ? (safeGetItem(LAST_EXPORT_PREFIX + state.convId) || '') : '';
  }

  function setLastExportedId(id) {
    if (state.convId && id) safeSetItem(LAST_EXPORT_PREFIX + state.convId, id);
  }

  function getCurrentFilterOpts() {
    return {
      mode: state.mode,
      startMs: parseDateInput(state.rangeStart),
      endMs: parseDateInput(state.rangeEnd),
      anchorA: state.anchorA,
      anchorB: state.anchorB,
      senderFilter: state.senderFilter,
      typeFilter: state.typeFilter,
      incremental: state.incremental,
      lastExportedId: getLastExportedId()
    };
  }

  function refreshPreview() {
    state.filtered = filterMessages(state.collected, getCurrentFilterOpts());
    if (!panelEl) return;
    var pv = panelEl.querySelector('#dwd-imexp-preview');
    var dlBtn = panelEl.querySelector('#dwd-imexp-download');
    var cpBtn = panelEl.querySelector('#dwd-imexp-copy');
    var arr = state.filtered;
    if (pv) {
      if (!arr.length) {
        pv.textContent = state.collected.length
          ? '已采集 ' + state.collected.length + ' 条，当前筛选命中 0 条。'
          : '尚未采集消息。点击「开始采集」拉取当前会话。';
      } else {
        var first = arr[0];
        var last = arr[arr.length - 1];
        pv.textContent = '命中 ' + arr.length + ' 条（总采集 ' + state.collected.length + ' 条）\n' +
          '时间：' + (first.timeText || '-') + ' ~ ' + (last.timeText || '-') + '\n' +
          '首条：' + first.text.slice(0, 32) + '\n' +
          '末条：' + last.text.slice(0, 32);
      }
    }
    if (dlBtn) dlBtn.disabled = !arr.length || state.running;
    if (cpBtn) cpBtn.disabled = !arr.length || state.running;
    var anchorEl = panelEl.querySelector('#dwd-imexp-anchors-info');
    if (anchorEl) {
      var aTxt = state.anchorA ? (formatTimeOnly(state.anchorA.ts) + ' ' + state.anchorA.summary.slice(0, 14)) : '未设置（在消息上右键）';
      var bTxt = state.anchorB ? (formatTimeOnly(state.anchorB.ts) + ' ' + state.anchorB.summary.slice(0, 14)) : '未设置（在消息上右键）';
      anchorEl.textContent = '起点：' + aTxt + '\n终点：' + bTxt;
    }
  }

  function updateStatus(text, pct) {
    state.statusText = text;
    if (pct !== undefined) state.progressPct = pct;
    if (!panelEl) return;
    var st = panelEl.querySelector('#dwd-imexp-status');
    var bar = panelEl.querySelector('#dwd-imexp-bar');
    if (st) st.textContent = text;
    if (bar && pct !== undefined) bar.style.width = Math.max(0, Math.min(100, pct)).toFixed(0) + '%';
  }

  function restoreScrollPosition() {
    var el = state.savedScrollEl;
    state.savedScrollEl = null;
    if (!el || !el.isConnected) return;
    try {
      var deltaH = Math.max(0, el.scrollHeight - state.savedScrollHeight);
      el.scrollTop = state.savedScrollTop + deltaH;
    } catch (e) {}
  }

  async function runCollect() {
    if (state.running) return;
    detectContext();
    if (!document.querySelector('.messageMessageListwrapper')) {
      updateStatus('请先打开一个私信会话', 0);
      return;
    }
    var opts = getCurrentFilterOpts();
    if (opts.mode === 'range' && !opts.startMs && !opts.endMs) {
      updateStatus('请填写起点或终点时间', 0);
      return;
    }
    if (opts.mode === 'anchors' && (!opts.anchorA || !opts.anchorB)) {
      updateStatus('请在会话消息上右键设置起点和终点', 0);
      return;
    }

    var scrollEl = findScrollContainer();
    var isRev = isColumnReverse(scrollEl);
    state.savedScrollEl = scrollEl;
    state.savedScrollTop = scrollEl ? scrollEl.scrollTop : 0;
    state.savedScrollHeight = scrollEl ? scrollEl.scrollHeight : 0;

    state.running = true;
    state.cancel = false;
    var map = new Map();
    var seenIds = new Set();
    var parsedNodes = typeof WeakSet === 'function' ? new WeakSet() : null;
    var noNewCount = 0;
    var page = 0;
    var lastUiTs = 0;
    setRunningUi(true);

    try {
      collectVisibleMessages(map, seenIds, parsedNodes);
      updateStatus('已采集 ' + map.size + ' 条，正在检查历史记录…', 10);

      while (page < MAX_PAGES && !state.cancel) {
        if (shouldEarlyStop(map, opts)) {
          updateStatus('已命中止点条件，共采集 ' + map.size + ' 条（早停生效）', 100);
          break;
        }
        if (!scrollEl || !scrollEl.isConnected) break;
        var prevH = scrollEl.scrollHeight;
        scrollToOldest(scrollEl, isRev);
        var grew = await waitForScrollGrowth(scrollEl, prevH, WAIT_GROW_TIMEOUT_MS);
        if (state.cancel) break;
        if (isLoadingHistory(scrollEl)) {
          updateStatus('等待历史消息加载…（已采集 ' + map.size + ' 条）', Math.min(90, 15 + page * 2));
          await waitForScrollGrowth(scrollEl, scrollEl.scrollHeight, WAIT_GROW_TIMEOUT_MS);
          continue;
        }
        var added = collectVisibleMessages(map, seenIds, parsedNodes);
        page++;
        if (added === 0 && !grew) noNewCount++;
        else noNewCount = 0;
        var now = Date.now();
        if (now - lastUiTs >= UI_THROTTLE_MS || noNewCount >= MAX_NO_NEW) {
          lastUiTs = now;
          updateStatus('已采集 ' + map.size + ' 条（第 ' + page + ' 轮，无新增 ' + noNewCount + '/' + MAX_NO_NEW + '）', Math.min(95, 15 + page * 3));
        }
        if (noNewCount >= MAX_NO_NEW) break;
      }

      if (state.cancel) updateStatus('已取消，保留已采集 ' + map.size + ' 条', 100);
      else if (noNewCount >= MAX_NO_NEW) updateStatus('采集完成（已触顶），共 ' + map.size + ' 条', 100);
      state.collected = dedupeAndSort(Array.from(map.values()));
    } catch (err) {
      updateStatus('采集异常：' + (err && err.message ? err.message : '未知错误'), 100);
      state.collected = dedupeAndSort(Array.from(map.values()));
    } finally {
      activeAbortWait = null;
      state.running = false;
      setRunningUi(false);
      restoreScrollPosition();
      refreshPreview();
    }
  }

  function triggerDownload() {
    var arr = state.filtered;
    if (!arr.length) return;
    if (!state.peerName) detectContext();
    var ext = state.format === 'html' ? 'html' : (state.format === 'json' ? 'json' : (state.format === 'txt' ? 'txt' : 'md'));
    var mime = state.format === 'html' ? 'text/html;charset=utf-8'
      : (state.format === 'json' ? 'application/json;charset=utf-8'
        : (state.format === 'txt' ? 'text/plain;charset=utf-8' : 'text/markdown;charset=utf-8'));
    var text = serializeMessages(arr, state.format, { peerName: state.peerName, convId: state.convId });
    var startTag = arr[0].ts ? formatDateKey(arr[0].ts) : 'all';
    var endTag = arr[arr.length - 1].ts ? formatDateKey(arr[arr.length - 1].ts) : 'now';
    var base = sanitizeFilename('douyin-chat-' + (state.peerName || 'unknown') + '-' + startTag + '_' + endTag, 'douyin-chat');
    var url = '';
    try {
      url = URL.createObjectURL(new Blob([text], { type: mime }));
      var a = document.createElement('a');
      a.href = url;
      a.download = base + '.' + ext;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      updateStatus('下载失败，请尝试复制', 100);
      if (url) { try { URL.revokeObjectURL(url); } catch (er) {} }
      return;
    }
    setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 1500);
    setLastExportedId(arr[arr.length - 1].id);
    state.anchorA = null;
    state.anchorB = null;
    injectMenuExt();
    refreshPreview();
    updateStatus('已导出 ' + arr.length + ' 条 → ' + base + '.' + ext, 100);
  }

  function copyToClipboard() {
    var arr = state.filtered;
    if (!arr.length) return;
    if (!navigator.clipboard || !navigator.clipboard.writeText) {
      updateStatus('当前环境不支持剪贴板写入，请使用下载', 100);
      return;
    }
    var text = serializeMessages(arr, state.format, { peerName: state.peerName, convId: state.convId });
    navigator.clipboard.writeText(text).then(function () {
      updateStatus('已复制 ' + arr.length + ' 条到剪贴板', 100);
    }).catch(function () {
      updateStatus('复制失败，请使用下载按钮', 100);
    });
  }

  function setRunningUi(on) {
    if (!panelEl) return;
    var startBtn = panelEl.querySelector('#dwd-imexp-start');
    var stopBtn = panelEl.querySelector('#dwd-imexp-stop');
    if (startBtn) startBtn.disabled = !!on;
    if (stopBtn) stopBtn.disabled = !on;
  }

  function isImActive() {
    var p = '';
    try { p = String(window.location && window.location.pathname || ''); } catch (e) {}
    return /^\/chat(\/|$)/.test(p) || !!document.querySelector('.messageMessageListwrapper');
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = [
      '#' + PANEL_ID + ', #' + PANEL_ID + ' * { box-sizing: border-box; font-family: "Segoe UI Variable","Microsoft YaHei UI",system-ui,sans-serif; }',
      '#' + PANEL_ID + ' {',
      '  position: fixed; right: 18px; bottom: 86px; width: 356px; max-width: calc(100vw - 32px); max-height: calc(100vh - 120px);',
      '  display: none; flex-direction: column; overflow: hidden; z-index: 2147483647; color: #f3f4f7;',
      '  border-radius: 14px; background: var(--dwd-glass-panel, rgba(22,24,35,.96));',
      '  border: 1px solid var(--dwd-glass-border, rgba(255,255,255,.12));',
      '  box-shadow: 0 0 0 1px rgba(0,0,0,.3), 0 18px 44px -8px rgba(0,0,0,.58); backdrop-filter: blur(20px);',
      '}',
      '#' + PANEL_ID + '.is-open { display: flex; }',
      '.dwd-ie-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px 10px; border-bottom: 1px solid rgba(255,255,255,.07); }',
      '.dwd-ie-title { font-size: 14px; font-weight: 600; }',
      '.dwd-ie-close { appearance: none; border: 0; width: 28px; height: 28px; border-radius: 8px; background: transparent; color: #a9b0c2; cursor: pointer; font-size: 16px; }',
      '.dwd-ie-close:hover { background: rgba(255,255,255,.09); color: #fff; }',
      '.dwd-ie-body { padding: 12px 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; font-size: 12px; }',
      '.dwd-ie-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }',
      '.dwd-ie-label { color: #9aa1b3; min-width: 48px; }',
      '.dwd-ie-sel, .dwd-ie-inp { flex: 1 1 120px; min-height: 30px; padding: 4px 8px; border: 0; border-radius: 8px; background: rgba(255,255,255,.07); color: #f3f4f7; font-size: 12px; outline: none; }',
      '.dwd-ie-sel option { background: #181a26; color: #f3f4f7; }',
      '.dwd-ie-box { padding: 8px 10px; border-radius: 8px; background: rgba(255,255,255,.04); color: #c7cddc; white-space: pre-wrap; line-height: 1.5; font-size: 12px; }',
      '.dwd-ie-prog { width: 100%; height: 4px; border-radius: 999px; background: rgba(255,255,255,.10); overflow: hidden; }',
      '.dwd-ie-prog i { display: block; height: 100%; width: 0%; background: var(--dwd-accent, #fe2c55); transition: width 160ms ease; }',
      '.dwd-ie-foot { display: flex; gap: 6px; padding: 10px 14px; border-top: 1px solid rgba(255,255,255,.07); }',
      '.dwd-ie-btn { flex: 1; min-height: 32px; padding: 0 10px; border: 0; border-radius: 8px; background: rgba(255,255,255,.09); color: #eef0f6; font-size: 12px; font-weight: 600; cursor: pointer; }',
      '.dwd-ie-btn:hover:not(:disabled) { background: rgba(255,255,255,.16); color: #fff; }',
      '.dwd-ie-btn.is-primary { background: var(--dwd-accent, #fe2c55); color: #fff; }',
      '.dwd-ie-btn:disabled { opacity: .45; cursor: not-allowed; }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(s);
  }

  function syncModeFields() {
    if (!panelEl) return;
    var rangeBox = panelEl.querySelector('#dwd-imexp-range-box');
    var anchorBox = panelEl.querySelector('#dwd-imexp-anchor-box');
    if (rangeBox) rangeBox.style.display = state.mode === 'range' ? 'flex' : 'none';
    if (anchorBox) anchorBox.style.display = state.mode === 'anchors' ? 'block' : 'none';
  }

  function closePanel() {
    state.open = false;
    cancelRun();
    if (panelEl) panelEl.classList.remove('is-open');
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('im-export', false);
  }

  function ensurePanel() {
    if (panelEl && panelEl.isConnected) return panelEl;
    ensureStyles();
    panelEl = document.createElement('div');
    panelEl.id = PANEL_ID;
    panelEl.setAttribute('role', 'dialog');
    panelEl.setAttribute('aria-label', '私信聊天记录导出');
    panelEl.innerHTML = [
      '<div class="dwd-ie-head"><span class="dwd-ie-title">私信记录导出</span><button type="button" class="dwd-ie-close" id="dwd-imexp-close">×</button></div>',
      '<div class="dwd-ie-body">',
      '  <div class="dwd-ie-row"><span class="dwd-ie-label">模式</span><select class="dwd-ie-sel" id="dwd-imexp-mode"><option value="all">全量导出</option><option value="range">时间段导出</option><option value="anchors">消息区间（双选点）</option></select></div>',
      '  <div class="dwd-ie-row" id="dwd-imexp-range-box" style="display:none;"><input type="datetime-local" step="1" class="dwd-ie-inp" id="dwd-imexp-start-ts"><input type="datetime-local" step="1" class="dwd-ie-inp" id="dwd-imexp-end-ts"></div>',
      '  <div class="dwd-ie-box" id="dwd-imexp-anchor-box" style="display:none;"><div id="dwd-imexp-anchors-info">起点：未设置\n终点：未设置</div></div>',
      '  <div class="dwd-ie-row"><span class="dwd-ie-label">发送者</span><select class="dwd-ie-sel" id="dwd-imexp-sender"><option value="all">全部</option><option value="self">仅我</option><option value="peer">仅对方</option></select><select class="dwd-ie-sel" id="dwd-imexp-type"><option value="all">全部类型</option><option value="text">仅文本</option><option value="share">分享/引用</option></select></div>',
      '  <div class="dwd-ie-row"><span class="dwd-ie-label">格式</span><select class="dwd-ie-sel" id="dwd-imexp-fmt"><option value="md">Markdown（按日分组）</option><option value="txt">TXT（简洁可读）</option><option value="json">JSON（完整结构）</option><option value="html">HTML（对话气泡）</option></select><label style="display:inline-flex;align-items:center;gap:4px;color:#a9b0c2;cursor:pointer;"><input type="checkbox" id="dwd-imexp-inc">增量</label></div>',
      '  <div class="dwd-ie-prog"><i id="dwd-imexp-bar"></i></div>',
      '  <div id="dwd-imexp-status" style="color:#9aa1b3;">就绪</div>',
      '  <div class="dwd-ie-box" id="dwd-imexp-preview">尚未采集消息。点击「开始采集」拉取当前会话。</div>',
      '</div>',
      '<div class="dwd-ie-foot">',
      '  <button type="button" class="dwd-ie-btn" id="dwd-imexp-start">开始采集</button>',
      '  <button type="button" class="dwd-ie-btn" id="dwd-imexp-stop" disabled>停止</button>',
      '  <button type="button" class="dwd-ie-btn" id="dwd-imexp-copy" disabled>复制</button>',
      '  <button type="button" class="dwd-ie-btn is-primary" id="dwd-imexp-download" disabled>下载</button>',
      '</div>'
    ].join('');

    panelEl.querySelector('#dwd-imexp-mode').value = state.mode;
    panelEl.querySelector('#dwd-imexp-sender').value = state.senderFilter;
    panelEl.querySelector('#dwd-imexp-type').value = state.typeFilter;
    panelEl.querySelector('#dwd-imexp-fmt').value = state.format;
    panelEl.querySelector('#dwd-imexp-inc').checked = !!state.incremental;
    syncModeFields();

    panelEl.addEventListener('click', function (e) { e.stopPropagation(); });
    panelEl.querySelector('#dwd-imexp-close').addEventListener('click', closePanel);
    panelEl.querySelector('#dwd-imexp-mode').addEventListener('change', function (e) { state.mode = e.target.value; savePrefs(); syncModeFields(); refreshPreview(); });
    panelEl.querySelector('#dwd-imexp-start-ts').addEventListener('change', function (e) { state.rangeStart = e.target.value; refreshPreview(); });
    panelEl.querySelector('#dwd-imexp-end-ts').addEventListener('change', function (e) { state.rangeEnd = e.target.value; refreshPreview(); });
    panelEl.querySelector('#dwd-imexp-sender').addEventListener('change', function (e) { state.senderFilter = e.target.value; savePrefs(); refreshPreview(); });
    panelEl.querySelector('#dwd-imexp-type').addEventListener('change', function (e) { state.typeFilter = e.target.value; savePrefs(); refreshPreview(); });
    panelEl.querySelector('#dwd-imexp-fmt').addEventListener('change', function (e) { state.format = e.target.value; savePrefs(); });
    panelEl.querySelector('#dwd-imexp-inc').addEventListener('change', function (e) { state.incremental = !!(e.target && e.target.checked); savePrefs(); refreshPreview(); });
    panelEl.querySelector('#dwd-imexp-start').addEventListener('click', runCollect);
    panelEl.querySelector('#dwd-imexp-stop').addEventListener('click', cancelRun);
    panelEl.querySelector('#dwd-imexp-copy').addEventListener('click', copyToClipboard);
    panelEl.querySelector('#dwd-imexp-download').addEventListener('click', triggerDownload);

    document.body.appendChild(panelEl);
    return panelEl;
  }

  function togglePanel() {
    ensurePanel();
    if (state.open) {
      closePanel();
      return;
    }
    state.open = true;
    panelEl.classList.add('is-open');
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('im-export', true);
    detectContext();
    refreshPreview();
  }

  function syncDock(active) {
    if (!window.__DWD_DOCK__) return;
    window.__DWD_DOCK__.register({
      id: 'im-export',
      domId: 'dwd-imexp-btn',
      group: 'global',
      order: 65,
      tip: '导出私信',
      iconHtml: EXPORT_SVG,
      visible: active,
      onClick: togglePanel
    });
    window.__DWD_DOCK__.update('im-export', { visible: active });
  }

  function syncVisibility() {
    var active = isImActive();
    syncDock(active);
    if (!active) {
      clearMenuTimers();
      state.lastMsgCtx = null;
      if (state.running) cancelRun();
      if (state.open) closePanel();
    }
  }

  function toggleAnchor(slotKey) {
    if (state[slotKey]) {
      state[slotKey] = null;
    } else if (state.lastMsgCtx) {
      state[slotKey] = { id: state.lastMsgCtx.id, ts: state.lastMsgCtx.ts, summary: state.lastMsgCtx.summary };
      state.mode = 'anchors';
      savePrefs();
      if (panelEl) {
        var ms = panelEl.querySelector('#dwd-imexp-mode');
        if (ms) ms.value = 'anchors';
        syncModeFields();
      }
    }
    refreshPreview();
    injectMenuExt();
  }

  function injectMenuExt() {
    if (!window.__DWD_IM_MENU_EXT__) return;
    var pop = document.querySelector('.MessageOperatePopWindowwrapper');
    if (!pop) return;
    window.__DWD_IM_MENU_EXT__.registerItem(pop, {
      id: 'export-start',
      order: 20,
      iconHtml: FLAG_START_SVG,
      label: '设为起点',
      title: state.anchorA ? '已设起点，再次点击取消' : '将该消息设为导出起点',
      active: !!state.anchorA,
      onClick: function () { toggleAnchor('anchorA'); }
    });
    window.__DWD_IM_MENU_EXT__.registerItem(pop, {
      id: 'export-end',
      order: 30,
      iconHtml: FLAG_END_SVG,
      label: '设为终点',
      title: state.anchorB ? '已设终点，再次点击取消' : '将该消息设为导出终点',
      active: !!state.anchorB,
      onClick: function () { toggleAnchor('anchorB'); }
    });
  }

  function boot() {
    if (!document.body) return;
    ensureStyles();
    syncVisibility();
    document.addEventListener('contextmenu', function (ev) {
      if (!isImActive()) return;
      var t = ev.target;
      if (!t || !t.closest || !t.closest('.messageMessageListwrapper')) return;
      var raw = findFiberMessage(t);
      if (!raw) return;
      detectContext();
      var norm = null;
      try { norm = normalizeMessage(raw, state.myUserId, state.peerName); } catch (e) { return; }
      if (!norm) return;
      state.lastMsgCtx = { id: norm.id, ts: norm.ts, summary: norm.text.slice(0, 30) };
      scheduleMenuInject();
    }, false);
    setInterval(function () {
      if (document.hidden) return;
      syncVisibility();
      if (state.lastMsgCtx) injectMenuExt();
    }, 350);
  }

  window.__DWD_IM_EXPORT__ = {
    sanitizeFilename: sanitizeFilename,
    toTimestampMs: toTimestampMs,
    pickFirstUrl: pickFirstUrl,
    renderSystemTemplate: renderSystemTemplate,
    normalizeMessage: normalizeMessage,
    resolveMyUserIdFromConv: resolveMyUserIdFromConv,
    extractReactions: extractReactions,
    dedupeAndSort: dedupeAndSort,
    filterMessages: filterMessages,
    shouldEarlyStop: shouldEarlyStop,
    serializeMessages: serializeMessages,
    detectContext: function () { detectContext(); return { peerName: state.peerName, convId: state.convId, myUserId: state.myUserId }; },
    getConfig: function () { return { format: state.format, scrollThrottleMs: state.scrollThrottleMs }; },
    setConfig: function (patch) {
      if (!patch || typeof patch !== 'object') return;
      if (patch.format === 'md' || patch.format === 'txt' || patch.format === 'json' || patch.format === 'html') {
        state.format = patch.format;
        if (panelEl) {
          var sel = panelEl.querySelector('#dwd-imexp-fmt');
          if (sel) sel.value = state.format;
        }
      }
      if (patch.scrollThrottleMs !== undefined) {
        var n = Math.round(Number(patch.scrollThrottleMs));
        if (Number.isFinite(n)) state.scrollThrottleMs = Math.max(40, Math.min(300, n));
      }
      savePrefs();
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
