/* SPDX-License-Identifier: MIT - Copyright (c) 2026 YG */
// ==UserScript==
// @name         抖音表情包管理
// @name:en      Douyin Emoji Manager
// @namespace    local.douyin.emoji.manager
// @version      2.2.2
// @description  批量读取、预览、勾选、拖选、全选、指定与批量删除抖音网页版收藏表情包；支持下载到本地（自动转 PNG/GIF）、长按拖出到其他应用；v2.2.2 入口移至右下角并渐入渐出；v2.2.1 分页并发预取 + 首屏渐进渲染 + 缓存
// @match        https://www.douyin.com/*
// @match        https://douyin.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  if (window.top !== window.self) return;
  if (window.__DQ_EMOJI_MANAGER__) return;
  window.__DQ_EMOJI_MANAGER__ = '2.2.2';

  // ---------------------------------------------------------------------------
  // API layer (mirrors www.douyin.com web bundle requests)
  // ---------------------------------------------------------------------------

  var API = {
    list: '/aweme/v1/web/im/resource/list/aggregation',
    collect: '/aweme/v1/web/im/resource/sticker/collect'
  };
  var STICKER_TYPE_CUSTOM = 2;
  var PAGE_SIZE = 200;
  var MAX_PAGES = 500;
  var PARALLEL_PAGES = 4;
  var REFRESH_AFTER_MS = 15000;

  function getWebId() {
    try {
      return localStorage.getItem('user_unique_id') || '';
    } catch (e) {
      return '';
    }
  }

  function getUifid() {
    try {
      var m = document.cookie.match(/(?:^|;\s*)UIFID=([^;]+)/);
      if (m) return decodeURIComponent(m[1]);
      var t = document.cookie.match(/(?:^|;\s*)UIFID_TEMP=([^;]+)/);
      if (t) return decodeURIComponent(t[1]);
    } catch (e) {}
    return '';
  }

  function deviceParams() {
    var nav = navigator || {};
    var scr = window.screen || {};
    var ua = nav.userAgent || '';
    var browserName = 'Chrome';
    var browserVersion = '';
    var m = ua.match(/(Edg|Chrome|Firefox)\/([\d.]+)/);
    if (m) {
      browserName = m[1] === 'Edg' ? 'Edge' : m[1];
      browserVersion = m[2];
    }
    var osName = 'Windows';
    var osVersion = '10';
    if (/Mac OS X/i.test(ua)) {
      osName = 'Mac OS';
      osVersion = '10.15.7';
    } else if (/Linux/i.test(ua) && !/Android/i.test(ua)) {
      osName = 'Linux';
      osVersion = '';
    }
    return {
      cookie_enabled: String(nav.cookieEnabled !== false),
      screen_width: scr.width || 0,
      screen_height: scr.height || 0,
      browser_language: nav.language || 'zh-CN',
      browser_platform: nav.platform || 'Win32',
      browser_name: browserName,
      browser_version: browserVersion,
      browser_online: String(nav.onLine !== false),
      engine_name: 'Blink',
      engine_version: browserVersion,
      os_name: osName,
      os_version: osVersion,
      cpu_core_num: nav.hardwareConcurrency || 0,
      device_memory: nav.deviceMemory || 0,
      platform: 'PC'
    };
  }

  function baseParams(endpoint) {
    var isCollect = endpoint === API.collect;
    var out = {
      device_platform: 'webapp',
      aid: 1128,
      app_id: 1128,
      channel: 'channel_pc_web',
      publish_video_strategy_type: 2,
      pc_client_type: 1,
      pc_libra_divert: 'Windows',
      version_code: isCollect ? '290100' : '170400',
      version_name: isCollect ? '29.1.0' : '17.4.0',
      update_version_code: '170400',
      support_h265: 0,
      support_dash: 0
    };
    var dev = deviceParams();
    for (var k in dev) {
      if (Object.prototype.hasOwnProperty.call(dev, k)) out[k] = dev[k];
    }
    var webid = getWebId();
    if (webid) out.webid = webid;
    var uifid = getUifid();
    if (uifid) out.uifid = uifid;
    return out;
  }

  // Uses XMLHttpRequest on purpose: the page's own security SDK hooks XHR and
  // signs /aweme/v1/web/* requests automatically, same as the official axios client.
  // If the script runs in an isolated world where the page SDK cannot see our XHR
  // (some userscript manager sandboxes), fall back to a page-world bridge via a
  // script element + CustomEvent round trip.
  function buildRequestUrl(endpoint, params) {
    var merged = baseParams(endpoint);
    if (params) {
      for (var k in params) {
        if (Object.prototype.hasOwnProperty.call(params, k)) merged[k] = params[k];
      }
    }
    var qs = new URLSearchParams();
    for (var key in merged) {
      if (!Object.prototype.hasOwnProperty.call(merged, key)) continue;
      var val = merged[key];
      if (val === undefined || val === null) continue;
      qs.append(key, String(val));
    }
    return endpoint + '?' + qs.toString();
  }

  var pageBridgeSeq = 0;

  function ensurePageBridge() {
    if (window.__DQ_EMOJI_PAGE_BRIDGE_READY__) return;
    try {
      var s = document.createElement('script');
      s.textContent = "(function(){if(window.__DQ_EMOJI_PAGE_BRIDGE_READY__)return;window.__DQ_EMOJI_PAGE_BRIDGE_READY__=true;document.addEventListener('dq-emoji-req',function(ev){var d;try{d=JSON.parse(ev.detail);}catch(e){return;}var xhr=new XMLHttpRequest();try{xhr.open(d.method,d.url,true);xhr.withCredentials=true;xhr.timeout=d.timeout||30000;if(d.headers){Object.keys(d.headers).forEach(function(k){try{xhr.setRequestHeader(k,d.headers[k]);}catch(e){}});}xhr.onload=function(){document.dispatchEvent(new CustomEvent('dq-emoji-res',{detail:JSON.stringify({id:d.id,status:xhr.status,text:xhr.responseText})}));};xhr.onerror=function(){document.dispatchEvent(new CustomEvent('dq-emoji-res',{detail:JSON.stringify({id:d.id,error:'network'})}));};xhr.ontimeout=function(){document.dispatchEvent(new CustomEvent('dq-emoji-res',{detail:JSON.stringify({id:d.id,error:'timeout'})}));};xhr.send(d.body===undefined?null:d.body);}catch(e){document.dispatchEvent(new CustomEvent('dq-emoji-res',{detail:JSON.stringify({id:d.id,error:String(e&&e.message||e)})}));}});})();";
      (document.head || document.documentElement).appendChild(s);
      s.remove();
    } catch (e) {}
  }

  function bridgeRequest(method, endpoint, params) {
    return new Promise(function (resolve, reject) {
      ensurePageBridge();
      var id = 'r' + (++pageBridgeSeq) + '_' + Date.now();
      var url = buildRequestUrl(endpoint, params);
      var headers = { 'Accept': 'application/json, text/plain, */*' };
      if (method === 'GET') {
        headers['Cache-Control'] = 'no-cache';
        headers['Pragma'] = 'no-cache';
      } else {
        headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      }
      var uifid = getUifid();
      if (uifid) headers['uifid'] = uifid;
      var timer = setTimeout(function () {
        document.removeEventListener('dq-emoji-res', onRes, true);
        reject(new Error('请求超时，请重试'));
      }, 31000);
      function onRes(ev) {
        var d;
        try { d = JSON.parse(ev.detail); } catch (e) { return; }
        if (!d || d.id !== id) return;
        clearTimeout(timer);
        document.removeEventListener('dq-emoji-res', onRes, true);
        if (d.error) {
          if (d.error === 'network') return reject(new Error('网络错误，无法连接抖音接口'));
          if (d.error === 'timeout') return reject(new Error('请求超时，请重试'));
          return reject(new Error('请求失败：' + d.error));
        }
        if (d.status < 200 || d.status >= 300) return reject(new Error('接口返回 HTTP ' + d.status));
        var data;
        try { data = JSON.parse(d.text); } catch (e) {
          return reject(new Error('返回内容无法解析，可能被风控拦截（请刷新页面后重试）'));
        }
        if (!data || typeof data !== 'object') return reject(new Error('返回数据格式异常'));
        resolve(data);
      }
      document.addEventListener('dq-emoji-res', onRes, true);
      document.dispatchEvent(new CustomEvent('dq-emoji-req', {
        detail: JSON.stringify({ id: id, method: method, url: url, headers: headers, body: method === 'POST' ? '' : undefined, timeout: 30000 })
      }));
    });
  }

  function apiRequest(method, endpoint, params) {
    return new Promise(function (resolve, reject) {
      var url = buildRequestUrl(endpoint, params);
      var xhr = new XMLHttpRequest();
      xhr.open(method, url, true);
      xhr.withCredentials = true;
      xhr.timeout = 30000;
      xhr.setRequestHeader('Accept', 'application/json, text/plain, */*');
      if (method === 'GET') {
        xhr.setRequestHeader('Cache-Control', 'no-cache');
        xhr.setRequestHeader('Pragma', 'no-cache');
      } else {
        xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8');
      }
      var uifid = getUifid();
      if (uifid) {
        try { xhr.setRequestHeader('uifid', uifid); } catch (e) {}
      }
      xhr.onload = function () {
        if (xhr.status < 200 || xhr.status >= 300) {
          return reject(new Error('接口返回 HTTP ' + xhr.status));
        }
        var text = xhr.responseText || '';
        var data;
        try {
          data = JSON.parse(text);
        } catch (e) {
          // Unsigned / blocked responses come back as plain text ("blocked").
          // Retry through the page-world bridge so the page's security SDK signs it.
          return bridgeRequest(method, endpoint, params).then(resolve, function (err2) {
            reject(new Error((err2 && err2.message) || '返回内容无法解析，可能被登录态或风控拦截'));
          });
        }
        if (!data || typeof data !== 'object') {
          return reject(new Error('返回数据格式异常'));
        }
        resolve(data);
      };
      xhr.onerror = function () { reject(new Error('网络错误，无法连接抖音接口')); };
      xhr.ontimeout = function () { reject(new Error('请求超时，请重试')); };
      xhr.onabort = function () { reject(new Error('请求已取消')); };
      xhr.send(method === 'POST' ? '' : null);
    });
  }

  function normalizeSticker(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var idStr = raw.id_str !== undefined && raw.id_str !== null
      ? String(raw.id_str)
      : (raw.id !== undefined && raw.id !== null ? String(raw.id) : '');
    var animate = raw.animate_url || raw.animateUrl || raw.url || {};
    var staticU = raw.static_url || raw.staticUrl || {};
    var urls = [];
    function pushList(obj) {
      if (obj && Array.isArray(obj.url_list)) {
        obj.url_list.forEach(function (u) {
          if (typeof u === 'string' && u && urls.indexOf(u) === -1) urls.push(u);
        });
      }
    }
    pushList(animate);
    pushList(staticU);
    if (Array.isArray(raw.url_list)) {
      raw.url_list.forEach(function (u) {
        if (typeof u === 'string' && u && urls.indexOf(u) === -1) urls.push(u);
      });
    }
    if (!urls.length) return null;
    return {
      idStr: idStr,
      id: raw.id !== undefined && raw.id !== null ? String(raw.id) : idStr,
      urls: urls,
      primaryUrl: urls[0],
      animateUrl: animate,
      staticUrl: staticU,
      width: raw.width || 0,
      height: raw.height || 0,
      raw: raw
    };
  }

  async function requestStickerPage(cursor) {
    var res = await apiRequest('GET', API.list, {
      scenes: 'CUSTOM_STICKER_PAGE',
      custom_cursor: cursor,
      custom_limit: PAGE_SIZE
    });
    if (res.status_code !== 0) {
      if (res.status_code === 8 || /登录/.test(String(res.status_msg || ''))) {
        throw new Error('未登录或登录已失效，请先在抖音网页版登录后再试');
      }
      throw new Error('读取表情失败：' + (res.status_msg || ('status_code=' + res.status_code)));
    }
    var pageInfo = res.custom_sticker_page_list || {};
    var resources = Array.isArray(pageInfo.resources) ? pageInfo.resources : [];
    var stickers = [];
    resources.forEach(function (r) {
      if (r && Array.isArray(r.stickers)) {
        r.stickers.forEach(function (s) { stickers.push(s); });
      }
    });
    var total = Number(pageInfo.total_counts);
    return {
      stickers: stickers,
      next: pageInfo.next_cursor,
      completed: !!pageInfo.is_completed,
      totalCounts: isFinite(total) && total >= 0 ? total : null
    };
  }

  async function fetchAllStickers(onPage) {
    var all = [];
    var seen = new Set();
    var skipped = 0;
    var pageNo = 0;

    function absorb(page) {
      page.stickers.forEach(function (s) {
        var item = normalizeSticker(s);
        if (!item) { skipped++; return; }
        var key = item.idStr || item.primaryUrl;
        if (seen.has(key)) return;
        seen.add(key);
        all.push(item);
      });
      pageNo++;
      if (typeof onPage === 'function') onPage(all.slice(), skipped, pageNo);
      return page.stickers.length;
    }

    async function continueSequential(cur, firstPage) {
      var page = firstPage;
      for (;;) {
        var len = absorb(page);
        if (page.completed || len === 0) return;
        var n = page.next;
        if (n === undefined || n === null || Number(n) === Number(cur)) return;
        cur = n;
        if (pageNo >= MAX_PAGES) return;
        page = await requestStickerPage(cur);
      }
    }

    var cursor = 0;
    var first = await requestStickerPage(cursor);
    var firstLen = absorb(first);
    if (first.completed || firstLen === 0) return all;
    var next = first.next;
    if (next === undefined || next === null || Number(next) === Number(cursor)) return all;

    // 服务端忽略 custom_page_size（实测固定 79 条/页）；custom_limit 有效且上限 200（传 500 仍返回 200）。
    // next_cursor 是固定步长偏移：先用首页确认步长，再按 total_counts 推导剩余页游标，最多 4 页并发预取。
    var step = Number(next) - Number(cursor);
    var total = first.totalCounts;
    var expectedPages = (total !== null && step > 0 && Math.floor(step) === step)
      ? Math.min(MAX_PAGES, Math.ceil(total / step))
      : 0;
    if (expectedPages <= 1) {
      await continueSequential(next, await requestStickerPage(next));
      return all;
    }

    var nextPageIdx = 1;
    var fallbackCursor = null;
    while (nextPageIdx < expectedPages && pageNo < MAX_PAGES && fallbackCursor === null) {
      var wave = [];
      for (var k = 0; k < PARALLEL_PAGES && nextPageIdx < expectedPages && pageNo + wave.length < MAX_PAGES; k++) {
        wave.push({ idx: nextPageIdx, cursor: Number(cursor) + nextPageIdx * step });
        nextPageIdx++;
      }
      if (!wave.length) break;
      var results = await Promise.all(wave.map(function (w) { return requestStickerPage(w.cursor); }));
      for (var j = 0; j < results.length; j++) {
        var page = results[j];
        var expectCursor = wave[j].cursor;
        var len = absorb(page);
        if (page.completed || len === 0) return all;
        var pageNext = page.next;
        if (pageNext === undefined || pageNext === null || Number(pageNext) === Number(expectCursor)) return all;
        if (Number(pageNext) !== expectCursor + step) {
          fallbackCursor = pageNext;
          break;
        }
      }
    }
    if (fallbackCursor !== null && pageNo < MAX_PAGES) {
      await continueSequential(fallbackCursor, await requestStickerPage(fallbackCursor));
    }
    return all;
  }

  async function deleteOne(item) {
    if (!item || !item.idStr) throw new Error('缺少表情 ID');
    var params = {
      sticker_type: STICKER_TYPE_CUSTOM,
      action: '0',
      sticker_ids: '[' + item.idStr + ']'
    };
    var a = item.animateUrl || {};
    var s = item.staticUrl || {};
    var uri = a.uri || s.uri;
    var url = (Array.isArray(a.url_list) && a.url_list[0]) || (Array.isArray(s.url_list) && s.url_list[0]);
    if (uri) params.sticker_uri = uri;
    if (url) params.sticker_url = url;
    var res = await apiRequest('POST', API.collect, params);
    if (res.status_code === 0 && res.success_items) return res;
    var msg = res.status_msg || ('删除失败（status_code=' + res.status_code + '）');
    throw new Error(msg);
  }

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  var state = {
    open: false,
    loading: false,
    loadingCount: 0,
    loadError: '',
    items: [],
    visible: [],
    selected: new Set(),
    filter: '',
    deleting: false,
    downloading: false,
    lightboxId: null,
    lastLoadedAt: 0,
    layout: null
  };

  // Virtual grid config (DOM recycling: only visible rows + overscan exist)
  var GRID = { padX: 26, padY: 20, padBottom: 34, gap: 14, minCard: 118, overscan: 1, maxPool: 90 };

  var host = null;
  var shadow = null;
  var els = {};
  var mounted = new Map(); // visible-array index -> card object
  var pool = [];
  var marqueeEl = null;
  var drag = null;
  var suppressClickUntil = 0;
  var fabBtnTimer = 0;
  var fabLastInside = false;
  var fabLastMoveTs = 0;
  var fabWinW = window.innerWidth;
  var fabWinH = window.innerHeight;
  var FAB_ZONE_R = 110;
  var FAB_ZONE_B = 352;
  var currentDelete = null;
  var dialogConfirmAction = null;
  var searchTimer = 0;
  var scrollRaf = 0;
  var relayoutRaf = 0;
  var resizeObs = null;
  var isScrolling = false;
  var scrollIdleTimer = 0;
  var imgActive = 0;
  var IMG_CONCURRENCY = 8;
  var imgQueueVisible = [];
  var imgQueuePrefetch = [];
  var imgToCard = new WeakMap();
  var fileCache = new Map();          // idStr -> File (LRU-ish by Map order)
  var filePromiseCache = new Map();   // idStr -> Promise<File>
  var FILE_CACHE_MAX = 160;
  var currentDownload = null;
  var prefetchTimer = 0;
  var longPress = null;
  var dragGhost = null;
  var LONG_PRESS_MS = 320;
  var MAX_DRAG_FILES = 50;
  var DRAG_HINT_ID = 'dq-drag-hint';
  var DL_FORMAT_KEY = 'dq_emoji_dl_format_v1';
  var DL_FORMATS = ['auto', 'webp', 'png', 'jpg', 'gif'];
  var dlFormat = 'auto';
  var GIF_MAX_SIDE = 960;
  var GIF_MAX_FRAMES = 1000;

  // ---------------------------------------------------------------------------
  // Shadow DOM UI (clean dark design: zinc surfaces, micro borders, one accent)
  // ---------------------------------------------------------------------------

  var CSS = `
:host { all: initial; }
*, *::before, *::after { box-sizing: border-box; }
.hidden { display: none !important; }
button, input { font-family: inherit; }
button { -webkit-tap-highlight-color: transparent; }

.fab {
  position: fixed; right: calc(var(--dwd-float-right, 16px) + 1px); bottom: 54px; z-index: 2147483647;
  display: flex; align-items: center; justify-content: center;
  width: 32px; height: 32px; padding: 0;
  border: none; border-radius: 50%;
  background: rgba(20,20,20,.72); color: #fff;
  cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.35);
  opacity: 0; pointer-events: none;
  transition: opacity .18s, right var(--dwd-float-duration, 200ms) var(--dwd-float-ease, ease);
  font-family: system-ui, sans-serif;
  touch-action: none; user-select: none; -webkit-user-select: none;
}
.fab.show { opacity: .9; pointer-events: auto; }
:host-context(html.dwd-placement-modal) .fab, :host(.dwd-modal-hidden) .fab, :host(.dwd-opening-hidden) .fab { display: none !important; }
.fab:hover { background: rgba(20,20,20,.88); }
.fab:focus-visible { outline: 2px solid rgba(255,255,255,.35); outline-offset: 2px; }
.fab .ico { width: 17px; height: 17px; display: inline-flex; align-items: center; justify-content: center; color: #fff; }
.fab .ico svg { width: 17px; height: 17px; display: block; }

.overlay {
  position: fixed; inset: 0; z-index: 10;
  display: flex; flex-direction: column;
  background: radial-gradient(1000px 460px at 50% -12%, rgba(255,59,92,.07), transparent 62%), #0a0b0f;
  color: #f3f4f6; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif;
  font-size: 14px; line-height: 1.45;
  animation: dqFadeIn .18s ease;
}
@keyframes dqFadeIn { from { opacity: 0; } to { opacity: 1; } }

.hdr {
  flex: 0 0 auto; height: 60px; display: grid; grid-template-columns: 1fr minmax(160px, 440px) 1fr; align-items: center; gap: 14px;
  padding: 0 24px; border-bottom: 1px solid rgba(255,255,255,.07); background: #0b0c11;
}
.brand { display: flex; align-items: center; gap: 10px; min-width: 0; justify-self: start; }
.logo {
  width: 30px; height: 30px; border-radius: 9px; display: inline-flex; align-items: center; justify-content: center;
  color: #ff3b5c; background: rgba(255,59,92,.1); border: 1px solid rgba(255,59,92,.22);
}
.title { font-size: 15.5px; font-weight: 600; letter-spacing: .1px; white-space: nowrap; }
.chip {
  font-size: 11.5px; padding: 3px 8px; border-radius: 999px; white-space: nowrap;
  background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.07);
  color: rgba(243,244,246,.55); font-variant-numeric: tabular-nums;
}
.search-wrap { position: relative; width: 100%; max-width: 440px; min-width: 0; margin: 0 auto; }
.search-wrap .s-ico { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); width: 15px; height: 15px; color: rgba(255,255,255,.35); pointer-events: none; }
.search-wrap input {
  width: 100%; height: 38px; padding: 0 32px 0 36px; border-radius: 11px;
  border: 1px solid rgba(255,255,255,.08); background: rgba(255,255,255,.04);
  color: #fff; font-size: 13px; outline: none; transition: border-color .15s, background .15s;
}
.search-wrap input::placeholder { color: rgba(255,255,255,.32); }
.search-wrap input:focus { border-color: rgba(255,59,92,.55); background: rgba(255,255,255,.06); }
.search-clear {
  position: absolute; right: 8px; top: 50%; transform: translateY(-50%);
  width: 20px; height: 20px; border-radius: 50%; border: none; cursor: pointer; padding: 0;
  background: rgba(255,255,255,.1); color: rgba(255,255,255,.75); font-size: 14px; line-height: 1;
}
.search-clear:hover { background: rgba(255,255,255,.2); }
.hdr-actions { display: flex; align-items: center; gap: 4px; justify-self: end; }
.icon-btn {
  width: 34px; height: 34px; border-radius: 9px; cursor: pointer; border: none; background: transparent;
  color: rgba(255,255,255,.62); display: inline-flex; align-items: center; justify-content: center;
  transition: background .15s, color .15s;
}
.icon-btn:hover { background: rgba(255,255,255,.07); color: #fff; }
.icon-btn:disabled { opacity: .35; cursor: default; }
.icon-btn.spinning svg { animation: dqSpin 1s linear infinite; }
@keyframes dqSpin { to { transform: rotate(360deg); } }

.toolbar {
  flex: 0 0 auto; display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
  padding: 10px 24px; border-bottom: 1px solid rgba(255,255,255,.06);
  background: rgba(255,255,255,.015);
}
.stats { font-size: 12.5px; color: rgba(243,244,246,.55); font-variant-numeric: tabular-nums; white-space: nowrap; margin-right: 4px; }
.actions { display: flex; align-items: center; gap: 2px; }
.tbtn {
  height: 30px; padding: 0 10px; border-radius: 8px; border: none; background: transparent;
  color: rgba(243,244,246,.68); font-size: 12.5px; cursor: pointer; white-space: nowrap;
  display: inline-flex; align-items: center; justify-content: center;
  transition: background .14s, color .14s, opacity .14s;
}
.tbtn:hover { background: rgba(255,255,255,.07); color: #fff; }
.tbtn:disabled { opacity: .32; cursor: default; background: transparent; }
.pick { display: flex; align-items: center; gap: 6px; }
.pick input {
  width: 196px; height: 30px; padding: 0 10px; border-radius: 8px;
  border: 1px solid rgba(255,255,255,.08); background: rgba(255,255,255,.035);
  color: #fff; font-size: 12px; outline: none; transition: border-color .15s;
}
.pick input::placeholder { color: rgba(255,255,255,.3); }
.pick input:focus { border-color: rgba(255,59,92,.55); }
.pick .tbtn { border: 1px solid rgba(255,255,255,.08); }
.spacer { flex: 1 1 0; }
.delete-area { display: flex; align-items: center; gap: 8px; }
.prog { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: rgba(243,244,246,.7); font-variant-numeric: tabular-nums; }
.prog-bar { width: 96px; height: 4px; border-radius: 999px; background: rgba(255,255,255,.12); overflow: hidden; }
.prog-bar i { display: block; height: 100%; width: 0%; background: #ff3b5c; border-radius: 999px; transition: width .18s ease; }

.btn {
  height: 32px; padding: 0 13px; border-radius: 9px; cursor: pointer; white-space: nowrap;
  border: 1px solid rgba(255,255,255,.1); background: rgba(255,255,255,.05); color: #f3f4f6;
  font-size: 13px; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  transition: background .15s, border-color .15s, transform .1s, opacity .15s;
}
.btn:hover { background: rgba(255,255,255,.09); border-color: rgba(255,255,255,.16); }
.btn:active { transform: scale(.97); }
.btn:disabled { opacity: .32; cursor: not-allowed; transform: none; }
.btn.small { height: 28px; padding: 0 10px; font-size: 12px; border-radius: 8px; }
.btn.ghost { background: transparent; border-color: transparent; color: rgba(243,244,246,.66); }
.btn.ghost:hover { background: rgba(255,255,255,.06); color: #fff; }
.btn.primary { background: #ff3b5c; border-color: transparent; color: #fff; font-weight: 600; box-shadow: 0 4px 16px rgba(255,59,92,.22); }
.btn.primary:hover { background: #ff4b69; }
.btn.primary:disabled { box-shadow: none; background: #3a2a31; color: rgba(255,255,255,.55); }
.btn.danger-outline { color: #ff8094; border-color: rgba(255,59,92,.35); background: rgba(255,59,92,.08); }
.btn.danger-outline:hover { background: rgba(255,59,92,.16); border-color: rgba(255,59,92,.55); }
.fmt {
  height: 32px; padding: 0 8px; border-radius: 9px; cursor: pointer;
  border: 1px solid rgba(255,255,255,.1); background: rgba(255,255,255,.05); color: #f3f4f6;
  font-size: 12.5px; outline: none; transition: border-color .15s, background .15s, opacity .15s;
}
.fmt:hover { background: rgba(255,255,255,.09); border-color: rgba(255,255,255,.16); }
.fmt:focus { border-color: rgba(255,59,92,.55); }
.fmt:disabled { opacity: .32; cursor: not-allowed; }
.fmt option { background: #14161e; color: #f3f4f6; }
.lb-actions .fmt { height: 36px; padding: 0 10px; border-radius: 10px; font-size: 13px; }

.body {
  flex: 1 1 auto; overflow-y: auto; overflow-x: hidden; position: relative;
  overscroll-behavior: contain; overflow-anchor: none;
  scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.16) transparent;
}
.body::-webkit-scrollbar { width: 10px; }
.body::-webkit-scrollbar-track { background: transparent; }
.body::-webkit-scrollbar-thumb { background: rgba(255,255,255,.14); border-radius: 999px; border: 3px solid #0a0b0f; }
.body::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,.24); }
.vcanvas { position: relative; width: 100%; contain: layout style; }

.card {
  position: absolute; left: 0; top: 0; border-radius: 16px;
  background: #11131a; border: 1px solid rgba(255,255,255,.055); overflow: hidden;
  cursor: pointer; contain: layout style paint; user-select: none; -webkit-user-select: none;
  transition: transform .16s cubic-bezier(.2,.8,.2,1), border-color .16s, box-shadow .16s, background .16s, opacity .15s;
}
.card:hover { transform: translateY(-2px); background: #141722; border-color: rgba(255,255,255,.17); box-shadow: 0 12px 28px rgba(0,0,0,.42); }
.card.sel { border-color: #ff3b5c; background: #15131b; box-shadow: 0 0 0 1.5px #ff3b5c, 0 10px 26px rgba(255,59,92,.16); }
.card.removing { opacity: 0; transform: scale(.94); pointer-events: none; }
.card.broken { background: #171219; }
.card-img {
  display: block; width: 100%; height: 100%; object-fit: contain; padding: 12px;
  pointer-events: none; -webkit-user-drag: none; opacity: 0;
  transition: opacity .18s ease, transform .16s cubic-bezier(.2,.8,.2,1);
}
.card-img.ok { opacity: 1; }
.card.sel .card-img { transform: scale(.955); }
.body.is-scrolling .card,
.body.is-scrolling .card-img,
.body.is-scrolling .card .circle,
.body.is-scrolling .card .circle::after,
.body.is-scrolling .card::before { transition: none !important; }
.body.is-scrolling .card:hover { transform: none; box-shadow: none; }
.card.lifting {
  transform: scale(.955); border-color: #ff3b5c;
  box-shadow: 0 16px 36px rgba(0,0,0,.5), 0 0 0 1.5px #ff3b5c;
  z-index: 3;
}
.card.lifting .card-img { transform: scale(.94); }

.drag-hint {
  position: fixed; z-index: 35; pointer-events: none; display: none;
  padding: 6px 11px; border-radius: 999px; font-size: 12px; font-weight: 500; white-space: nowrap;
  color: #fff; background: rgba(17,19,26,.94); border: 1px solid rgba(255,255,255,.14);
  box-shadow: 0 10px 28px rgba(0,0,0,.5);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif;
}
.card::before {
  content: attr(data-idx); position: absolute; top: 9px; left: 9px; padding: 2px 6px; border-radius: 6px;
  font-size: 10px; line-height: 1.25; color: rgba(255,255,255,.5); background: rgba(8,9,13,.55);
  font-variant-numeric: tabular-nums; pointer-events: none; transition: color .15s;
}
.card:hover::before, .card.sel::before { color: rgba(255,255,255,.82); }
.card .circle {
  position: absolute; top: 9px; right: 9px; z-index: 2;
  width: 26px; height: 26px; padding: 0; border-radius: 50%;
  border: 1.5px solid rgba(255,255,255,.5); background: rgba(10,11,16,.5);
  color: transparent; cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
  transition: transform .14s cubic-bezier(.2,.8,.2,1), background .15s, border-color .15s, color .15s, box-shadow .15s;
}
.card:hover .circle { border-color: rgba(255,255,255,.85); background: rgba(10,11,16,.62); }
.card .circle:hover { transform: scale(1.1); background: rgba(255,255,255,.18); }
.card .circle:active { transform: scale(.94); }
.card .circle::after {
  content: ''; display: block; width: 6px; height: 10px; margin-top: -2px;
  border-right: 2px solid currentColor; border-bottom: 2px solid currentColor;
  transform: rotate(42deg) scale(.55); opacity: 0;
  transition: opacity .12s, transform .16s cubic-bezier(.2,.9,.3,1.5);
}
.card.sel .circle { background: #ff3b5c; border-color: #ff3b5c; color: #fff; box-shadow: 0 2px 10px rgba(255,59,92,.45); }
.card.sel .circle::after { opacity: 1; transform: rotate(42deg) scale(1); }

.state {
  position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 10px; text-align: center; color: rgba(243,244,246,.7); padding: 30px 20px;
}
.state-title { font-size: 15px; font-weight: 600; color: #f3f4f6; }
.state-sub { font-size: 12.5px; color: rgba(243,244,246,.45); max-width: 520px; word-break: break-word; }
.state-ico {
  width: 44px; height: 44px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center;
  background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.08); font-size: 18px; font-weight: 600;
}
.state-ico.err { background: rgba(255,59,92,.12); border-color: rgba(255,59,92,.25); color: #ff6b81; }
.spinner { width: 28px; height: 28px; border-radius: 50%; border: 2.5px solid rgba(255,255,255,.12); border-top-color: #ff3b5c; animation: dqSpin .8s linear infinite; }

.marquee {
  position: fixed; z-index: 20; pointer-events: none;
  border: 1px solid rgba(255,59,92,.9); background: rgba(255,59,92,.1);
  border-radius: 8px; box-shadow: 0 0 0 1px rgba(255,255,255,.08) inset; display: none;
}

.hintbar {
  flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 14px;
  padding: 9px 24px; font-size: 11.5px; color: rgba(243,244,246,.34);
  border-top: 1px solid rgba(255,255,255,.055); background: #090a0e; white-space: nowrap; overflow: hidden;
}
.hintbar span { overflow: hidden; text-overflow: ellipsis; }

.lightbox {
  position: fixed; inset: 0; z-index: 25;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px;
  padding: 28px; background: rgba(5,6,9,.88);
  backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif;
  animation: dqFadeIn .15s ease;
}
.lb-stage {
  display: flex; align-items: center; justify-content: center;
  width: min(72vw, 440px); height: min(62vh, 440px); max-height: 62vh; padding: 24px;
  border-radius: 22px; border: 1px solid rgba(255,255,255,.09); background: #10121a;
  box-shadow: 0 28px 80px rgba(0,0,0,.6);
}
.lb-stage img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
.lb-info { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; justify-content: center; color: rgba(243,244,246,.55); font-size: 12px; }
.lb-idwrap { display: inline-flex; align-items: center; gap: 6px; }
.lb-info code {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11.5px; color: rgba(255,255,255,.78);
  background: rgba(255,255,255,.06); border: 1px solid rgba(255,255,255,.07); padding: 3px 8px; border-radius: 7px;
}
.lb-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: center; }
.lb-actions .btn { height: 36px; padding: 0 16px; border-radius: 10px; font-size: 13px; }
.lb-arrow {
  position: fixed; top: 50%; transform: translateY(-50%); width: 44px; height: 44px; border-radius: 50%;
  border: 1px solid rgba(255,255,255,.1); background: rgba(20,22,30,.72); color: rgba(255,255,255,.8);
  cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
  transition: background .15s, color .15s, opacity .15s; z-index: 26; padding: 0;
}
.lb-arrow:hover { background: rgba(255,255,255,.13); color: #fff; }
.lb-arrow:active { transform: translateY(-50%) scale(.95); }
.lb-arrow:disabled { opacity: .2; cursor: default; background: rgba(20,22,30,.5); }
.lb-prev { left: 28px; }
.lb-next { right: 28px; }

.dialog-mask {
  position: fixed; inset: 0; z-index: 40; display: flex; align-items: center; justify-content: center;
  background: rgba(3,4,7,.68);
  backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif;
  animation: dqFadeIn .12s ease;
}
.dialog {
  width: min(520px, 92vw); max-height: 86vh; overflow: auto; padding: 22px;
  border-radius: 18px; background: #12141c; border: 1px solid rgba(255,255,255,.09);
  color: #f3f4f6; box-shadow: 0 30px 90px rgba(0,0,0,.65);
}
.dialog-title { font-size: 16px; font-weight: 600; margin-bottom: 8px; letter-spacing: .1px; }
.dialog-desc { font-size: 13px; color: rgba(243,244,246,.58); line-height: 1.6; }
.dialog-desc b { color: #ff5c77; font-weight: 600; }
.dialog-thumbs { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0 4px; }
.dialog-thumbs .thumb {
  width: 50px; height: 50px; border-radius: 10px; overflow: hidden; padding: 4px;
  background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.07);
  display: inline-flex; align-items: center; justify-content: center;
}
.dialog-thumbs .thumb img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
.dialog-thumbs .more { width: auto; padding: 0 10px; font-size: 12px; color: rgba(243,244,246,.5); }
.dialog-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 18px; }
.dialog-actions .btn { height: 36px; padding: 0 16px; border-radius: 10px; font-size: 13px; }

.toasts {
  position: fixed; left: 50%; bottom: 52px; transform: translateX(-50%); z-index: 60;
  display: flex; flex-direction: column; align-items: center; gap: 8px; pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif;
}
.toast {
  background: #171a23; color: #f3f4f6; font-size: 12.5px; padding: 9px 15px; border-radius: 11px;
  border: 1px solid rgba(255,255,255,.1); box-shadow: 0 14px 40px rgba(0,0,0,.55);
  max-width: min(76vw, 560px); animation: dqToastIn .2s cubic-bezier(.2,.8,.2,1); word-break: break-word;
}
.toast.success { border-color: rgba(52,199,123,.35); }
.toast.error { border-color: rgba(255,59,92,.5); color: #ffd7dd; }
@keyframes dqToastIn { from { opacity: 0; transform: translateY(8px) scale(.97); } to { opacity: 1; transform: translateY(0) scale(1); } }
`;

  var HTML = `
<button class="fab" id="dq-fab" type="button" title="表情管理" aria-label="表情管理">
  <span class="ico"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.2"/><path d="M8.2 14.2c.9 1.4 2.2 2.1 3.8 2.1s2.9-.7 3.8-2.1"/><circle cx="9" cy="9.6" r="1.15" fill="currentColor" stroke="none"/><circle cx="15" cy="9.6" r="1.15" fill="currentColor" stroke="none"/></svg></span>
</button>

<div class="overlay hidden" id="dq-overlay" role="dialog" aria-modal="true" aria-label="抖音表情包管理">
  <header class="hdr">
    <div class="brand">
      <span class="logo"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8.3 14.1c.9 1.4 2.2 2.1 3.7 2.1s2.8-.7 3.7-2.1"/><circle cx="9" cy="9.7" r="1.05" fill="currentColor" stroke="none"/><circle cx="15" cy="9.7" r="1.05" fill="currentColor" stroke="none"/></svg></span>
      <span class="title">收藏表情</span>
      <span class="chip" id="dq-chip">—</span>
    </div>
    <div class="search-wrap">
      <svg class="s-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg>
      <input id="dq-search" type="text" placeholder="搜索 ID 或序号" autocomplete="off" spellcheck="false">
      <button class="search-clear hidden" id="dq-search-clear" type="button" title="清空搜索">×</button>
    </div>
    <div class="hdr-actions">
      <button class="icon-btn" id="dq-refresh" type="button" title="重新读取收藏表情">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.2 6.1"/><path d="M20 4.5V11h-6.2"/></svg>
      </button>
      <button class="icon-btn" id="dq-close" type="button" title="关闭 (Esc)">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
    </div>
  </header>

  <div class="toolbar">
    <div class="stats" id="dq-stats">准备中…</div>
    <div class="actions">
      <button class="tbtn" id="dq-select-all" type="button">全选</button>
      <button class="tbtn" id="dq-invert" type="button">反选</button>
      <button class="tbtn" id="dq-clear" type="button">清空</button>
    </div>
    <div class="pick">
      <input id="dq-pick-input" type="text" placeholder="指定序号 / ID：1,3,5-10" autocomplete="off" spellcheck="false" title="按当前列表序号或表情 ID 选中；支持逗号、空格和范围，如 1,3,5-10">
      <button class="tbtn" id="dq-pick-apply" type="button">选中指定</button>
    </div>
    <div class="spacer"></div>
    <div class="delete-area">
      <div class="prog hidden" id="dq-prog">
        <span id="dq-prog-text"></span>
        <div class="prog-bar"><i id="dq-prog-fill"></i></div>
        <button class="btn small ghost" id="dq-stop" type="button">停止</button>
      </div>
      <select class="fmt" id="dq-format" title="下载格式（仅影响下载，长按拖出保持原文件）：自动 = 静图转 PNG、动图转 GIF">
        <option value="auto">自动 (PNG/GIF)</option>
        <option value="webp">WebP 原图</option>
        <option value="png">PNG</option>
        <option value="jpg">JPG</option>
        <option value="gif">GIF</option>
      </select>
      <button class="btn" id="dq-download" type="button" disabled title="下载选中的表情 (Ctrl+S)">下载选中</button>
      <button class="btn primary" id="dq-delete" type="button" disabled>删除选中</button>
    </div>
  </div>

  <div class="body" id="dq-body"></div>

  <div class="hintbar">
    <span>点右上角圆圈勾选 · 按住左键拖动框选 · 长按卡片可拖出到其他应用</span>
    <span>Ctrl+S 下载 · 删除后自动核对服务端 · 面板旧表情请刷新页面</span>
  </div>
</div>

<div class="lightbox hidden" id="dq-lightbox">
  <button class="lb-arrow lb-prev" id="dq-lb-prev" type="button" title="上一张 (←)">
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>
  </button>
  <button class="lb-arrow lb-next" id="dq-lb-next" type="button" title="下一张 (→)">
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>
  </button>
  <div class="lb-stage"><img id="dq-lb-img" alt="表情预览"></div>
  <div class="lb-info">
    <span id="dq-lb-meta"></span>
    <span class="lb-idwrap"><code id="dq-lb-id"></code><button class="btn small" id="dq-lb-copy" type="button">复制 ID</button></span>
  </div>
  <div class="lb-actions">
    <button class="btn" id="dq-lb-toggle" type="button">选择</button>
    <select class="fmt" id="dq-lb-format" title="下载格式（仅影响下载）：自动 = 静图转 PNG、动图转 GIF">
      <option value="auto">自动 (PNG/GIF)</option>
      <option value="webp">WebP 原图</option>
      <option value="png">PNG</option>
      <option value="jpg">JPG</option>
      <option value="gif">GIF</option>
    </select>
    <button class="btn" id="dq-lb-download" type="button">下载</button>
    <button class="btn danger-outline" id="dq-lb-delete" type="button">删除这一张</button>
    <button class="btn" id="dq-lb-close" type="button">关闭</button>
  </div>
</div>

<div class="dialog-mask hidden" id="dq-dialog">
  <div class="dialog" role="alertdialog" aria-modal="true">
    <div class="dialog-title" id="dq-dialog-title">确认删除</div>
    <div class="dialog-desc" id="dq-dialog-desc"></div>
    <div class="dialog-thumbs" id="dq-dialog-thumbs"></div>
    <div class="dialog-actions">
      <button class="btn" id="dq-dialog-cancel" type="button">取消</button>
      <button class="btn primary" id="dq-dialog-ok" type="button">确认删除</button>
    </div>
  </div>
</div>

<div class="toasts" id="dq-toasts"></div>
`;

  function $(id) { return shadow.querySelector('#' + id); }

  var HOST_Z_FAB = '2147483645';
  var HOST_Z_OPEN = '2147483647';
  var globalListenersBound = false;

  function ensureUI() {
    if (host && document.documentElement.contains(host)) return;
    host = document.createElement('div');
    host.id = 'dq-emoji-manager-host';
    host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:' + HOST_Z_FAB + ';';
    (document.body || document.documentElement).appendChild(host);
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<style>' + CSS + '</style>' + HTML;

    els = {
      fab: $('dq-fab'),
      overlay: $('dq-overlay'),
      chip: $('dq-chip'),
      search: $('dq-search'),
      searchClear: $('dq-search-clear'),
      refresh: $('dq-refresh'),
      close: $('dq-close'),
      stats: $('dq-stats'),
      selectAll: $('dq-select-all'),
      invert: $('dq-invert'),
      clear: $('dq-clear'),
      pickInput: $('dq-pick-input'),
      pickApply: $('dq-pick-apply'),
      formatSel: $('dq-format'),
      downloadBtn: $('dq-download'),
      deleteBtn: $('dq-delete'),
      prog: $('dq-prog'),
      progText: $('dq-prog-text'),
      progFill: $('dq-prog-fill'),
      stopBtn: $('dq-stop'),
      body: $('dq-body'),
      lightbox: $('dq-lightbox'),
      lbImg: $('dq-lb-img'),
      lbMeta: $('dq-lb-meta'),
      lbId: $('dq-lb-id'),
      lbCopy: $('dq-lb-copy'),
      lbToggle: $('dq-lb-toggle'),
      lbFormat: $('dq-lb-format'),
      lbDownload: $('dq-lb-download'),
      lbDelete: $('dq-lb-delete'),
      lbClose: $('dq-lb-close'),
      lbPrev: $('dq-lb-prev'),
      lbNext: $('dq-lb-next'),
      dialog: $('dq-dialog'),
      dialogTitle: $('dq-dialog-title'),
      dialogDesc: $('dq-dialog-desc'),
      dialogThumbs: $('dq-dialog-thumbs'),
      dialogCancel: $('dq-dialog-cancel'),
      dialogOk: $('dq-dialog-ok'),
      toasts: $('dq-toasts'),
      canvas: null
    };

    marqueeEl = document.createElement('div');
    marqueeEl.className = 'marquee';
    shadow.appendChild(marqueeEl);
    var dragHintEl = document.createElement('div');
    dragHintEl.className = 'drag-hint';
    dragHintEl.id = DRAG_HINT_ID;
    shadow.appendChild(dragHintEl);
    els.dragHint = dragHintEl;

    if (window.__DWD_DOCK__) {
      els.fab.style.display = 'none';
      var smileSvg = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7.2"/><path d="M7.2 12.2c.8 1.2 1.8 1.8 2.8 1.8s2-.6 2.8-1.8"/><circle cx="7.4" cy="8.2" r="0.8" fill="currentColor" stroke="none"/><circle cx="12.6" cy="8.2" r="0.8" fill="currentColor" stroke="none"/></svg>';
      window.__DWD_DOCK__.register({
        id: 'emoji',
        domId: 'dwd-emoji-btn',
        group: 'global',
        order: 70,
        tip: '收藏表情包管理',
        iconHtml: smileSvg,
        onClick: function () { openManager(); }
      });
    } else {
      els.fab.addEventListener('click', function () {
        openManager();
      });
    }
    fabWinW = window.innerWidth;
    fabWinH = window.innerHeight;
    if (!globalListenersBound) {
      globalListenersBound = true;
      window.addEventListener('resize', onFabResize, { passive: true });
      document.addEventListener('mousemove', onFabMouseMove, { capture: true, passive: true });
      window.addEventListener('dragend', onGridDragEnd, true);
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('blur', onWindowBlur, false);
      window.addEventListener('dwd-popup-open', function (ev) {
        if (state.open && (!ev.detail || ev.detail !== 'emoji')) closeManager();
      });
    }

    els.close.addEventListener('click', closeManager);
    els.refresh.addEventListener('click', function () { loadItems(); });
    els.search.addEventListener('input', onSearchInput);
    els.searchClear.addEventListener('click', function () {
      els.search.value = '';
      els.search.dispatchEvent(new Event('input'));
      els.search.focus();
    });
    els.selectAll.addEventListener('click', selectAllVisible);
    els.invert.addEventListener('click', invertVisible);
    els.clear.addEventListener('click', clearSelection);
    els.pickApply.addEventListener('click', applyPickInput);
    els.pickInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); applyPickInput(); }
    });
    els.deleteBtn.addEventListener('click', showDeleteSelectedDialog);
    dlFormat = loadDlFormat();
    syncFormatUI();
    if (els.formatSel) els.formatSel.addEventListener('change', onFormatChange);
    if (els.lbFormat) els.lbFormat.addEventListener('change', onFormatChange);
    els.downloadBtn.addEventListener('click', function () { downloadSelected(); });
    els.stopBtn.addEventListener('click', function () {
      var task = currentDelete || currentDownload;
      if (task) {
        task.stop = true;
        els.stopBtn.disabled = true;
        els.stopBtn.textContent = '停止中…';
      }
    });
    els.lbCopy.addEventListener('click', copyLightboxId);
    els.lbToggle.addEventListener('click', toggleLightboxSelection);
    els.lbDownload.addEventListener('click', function () {
      var item = findItem(state.lightboxId);
      if (item) downloadOne(item);
    });
    els.lbDelete.addEventListener('click', function () {
      var item = findItem(state.lightboxId);
      if (item) showDeleteDialog([item], true);
    });
    els.lbClose.addEventListener('click', closeLightbox);
    els.lbPrev.addEventListener('click', function () { stepLightbox(-1); });
    els.lbNext.addEventListener('click', function () { stepLightbox(1); });
    els.lightbox.addEventListener('click', function (e) {
      if (e.target === els.lightbox) closeLightbox();
    });
    els.dialogCancel.addEventListener('click', closeDialog);
    els.dialogOk.addEventListener('click', function () {
      if (els.dialogOk.disabled) return;
      var fn = dialogConfirmAction;
      els.dialogOk.disabled = true;
      els.dialogCancel.disabled = true;
      if (typeof fn === 'function') fn();
    });
    els.dialog.addEventListener('click', function (e) {
      if (e.target === els.dialog) closeDialog();
    });
    els.body.addEventListener('click', onBodyClick);
    els.body.addEventListener('scroll', onBodyScroll, { passive: true });
    els.body.addEventListener('pointerdown', onGridPointerDown);
    els.body.addEventListener('dragstart', onGridDragStart);
    els.body.addEventListener('dragend', onGridDragEnd);

    if (resizeObs) {
      try { resizeObs.disconnect(); } catch (e) {}
      resizeObs = null;
    }
    if (window.ResizeObserver) {
      resizeObs = new ResizeObserver(function () {
        if (!state.open) return;
        scheduleRelayout();
      });
      resizeObs.observe(els.body);
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function findItem(id) {
    if (!id) return null;
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].idStr === id) return state.items[i];
    }
    return null;
  }

  function indexOfItem(id) {
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].idStr === id) return i + 1;
    }
    return -1;
  }

  function recomputeVisible() {
    var q = state.filter.trim().toLowerCase();
    var out = [];
    for (var i = 0; i < state.items.length; i++) {
      var it = state.items[i];
      var idx = i + 1;
      if (!q || String(idx) === q || it.idStr.toLowerCase().indexOf(q) !== -1 || it.id.toLowerCase().indexOf(q) !== -1) {
        out.push({ it: it, idx: idx });
      }
    }
    state.visible = out;
  }

  function toast(msg, type, duration) {
    ensureUI();
    var el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    el.textContent = String(msg);
    els.toasts.appendChild(el);
    setTimeout(function () {
      el.style.transition = 'opacity .2s ease, transform .2s ease';
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 220);
    }, duration || 3600);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Download format preference
  // ---------------------------------------------------------------------------

  function loadDlFormat() {
    try {
      var v = localStorage.getItem(DL_FORMAT_KEY);
      if (v && DL_FORMATS.indexOf(v) !== -1) return v;
    } catch (e) {}
    return 'auto';
  }

  function saveDlFormat(v) {
    try { localStorage.setItem(DL_FORMAT_KEY, v); } catch (e) {}
  }

  function formatLabel(v) {
    if (v === 'auto') return '自动 PNG/GIF';
    if (v === 'webp') return 'WebP 原图';
    return String(v || '').toUpperCase();
  }

  function syncFormatUI() {
    if (els.formatSel) els.formatSel.value = dlFormat;
    if (els.lbFormat) els.lbFormat.value = dlFormat;
  }

  function onFormatChange(e) {
    var v = e && e.target ? e.target.value : '';
    if (DL_FORMATS.indexOf(v) === -1) v = 'auto';
    if (v === dlFormat) return;
    dlFormat = v;
    saveDlFormat(v);
    syncFormatUI();
    toast('下载格式：' + formatLabel(v), null, 1800);
  }

  // ---------------------------------------------------------------------------
  // Floating entry button: below gear, fades in/out near bottom-right
  // ---------------------------------------------------------------------------

  function showFabBtn(on) {
    if (!els.fab) return;
    if (on) {
      if (fabBtnTimer) { clearTimeout(fabBtnTimer); fabBtnTimer = 0; }
      if (!state.open) els.fab.classList.add('show');
    } else if (!fabBtnTimer && !state.open) {
      fabBtnTimer = setTimeout(function () {
        fabBtnTimer = 0;
        if (!fabLastInside && !state.open) els.fab.classList.remove('show');
      }, 1200);
    }
  }

  function onFabResize() {
    fabWinW = window.innerWidth;
    fabWinH = window.innerHeight;
  }

  function onFabMouseMove(e) {
    var now = performance.now();
    if (now - fabLastMoveTs < 50) return;
    fabLastMoveTs = now;
    var layout = window.__DWD_FLOAT_LAYOUT__;
    var inside = (layout && typeof layout.isInZone === 'function')
      ? layout.isInZone(e.clientX, e.clientY)
      : (e.clientX > fabWinW - FAB_ZONE_R && e.clientY > fabWinH - FAB_ZONE_B);
    if (inside !== fabLastInside) {
      fabLastInside = inside;
      showFabBtn(inside);
    }
  }

  // ---------------------------------------------------------------------------
  // Open / close
  // ---------------------------------------------------------------------------

  function openManager() {
    ensureUI();
    window.dispatchEvent(new CustomEvent('dwd-popup-open', { detail: 'emoji' }));
    state.open = true;
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('emoji', true);
    if (host) host.style.zIndex = HOST_Z_OPEN;
    els.overlay.classList.remove('hidden');
    if (fabBtnTimer) { clearTimeout(fabBtnTimer); fabBtnTimer = 0; }
    els.fab.classList.remove('show');
    els.fab.classList.add('hidden');
    if (state.deleting || state.loading) {
      renderBody();
      updateSelectionUI();
    } else if (!state.items.length) {
      loadItems();
    } else {
      renderBody({ resetScroll: false });
      updateSelectionUI();
      if (Date.now() - state.lastLoadedAt > REFRESH_AFTER_MS) loadItems({ background: true });
    }
  }

  function closeManager() {
    cancelDrag();
    cleanupLongPress();
    removeDragGhost();
    closeLightbox();
    closeDialog();
    state.open = false;
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('emoji', false);
    if (host) host.style.zIndex = HOST_Z_FAB;
    if (els.overlay) els.overlay.classList.add('hidden');
    clearMounted();
    if (els.fab) {
      els.fab.classList.remove('hidden');
      if (fabLastInside) els.fab.classList.add('show');
      else els.fab.classList.remove('show');
    }
  }

  function onKeyDown(e) {
    if (!state.open) return;
    var tag = (e.target && e.target.tagName ? e.target.tagName : '').toUpperCase();
    var typing = tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!els.dialog.classList.contains('hidden')) { closeDialog(); return; }
      if (!els.lightbox.classList.contains('hidden')) { closeLightbox(); return; }
      closeManager();
      return;
    }
    if (!els.dialog.classList.contains('hidden')) return;
    if (!els.lightbox.classList.contains('hidden')) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); stepLightbox(-1); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); stepLightbox(1); return; }
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      e.stopPropagation();
      if (!els.lightbox.classList.contains('hidden') && state.lightboxId) {
        var curItem = findItem(state.lightboxId);
        if (curItem) downloadOne(curItem);
      } else {
        downloadSelected();
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A') && !typing && els.lightbox.classList.contains('hidden')) {
      e.preventDefault();
      e.stopPropagation();
      selectAllVisible();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && els.lightbox.classList.contains('hidden')) {
      if (state.selected.size > 0 && !state.deleting && !state.downloading && !state.loading) {
        e.preventDefault();
        e.stopPropagation();
        showDeleteSelectedDialog();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Loading & state views
  // ---------------------------------------------------------------------------

  function updateRefreshSpin() {
    if (!els.refresh) return;
    els.refresh.classList.toggle('spinning', !!state.loading);
    els.refresh.disabled = !!state.loading || !!state.deleting;
  }

  async function loadItems(opts) {
    ensureUI();
    opts = opts || {};
    if (state.loading || state.deleting || state.downloading) return;
    var background = !!opts.background && state.items.length > 0;
    state.loading = true;
    state.loadingCount = 0;
    state.loadError = '';
    state.lightboxId = null;
    closeLightbox();
    updateRefreshSpin();
    if (!background) {
      state.items = [];
      state.visible = [];
      renderBody({ resetScroll: true });
    }
    updateSelectionUI();
    try {
      var partialShown = false;
      var partialPending = false;
      var partialTimer = 0;
      var list = await fetchAllStickers(function (items) {
        state.loadingCount = items.length;
        if (background) return;
        if (!partialShown && !partialPending && items.length && state.open) {
          partialPending = true;
          partialTimer = setTimeout(function () {
            partialTimer = 0;
            if (!partialPending) return;
            partialPending = false;
            if (!state.open || !state.loading) return;
            partialShown = true;
            state.items = items;
            renderBody({ resetScroll: false });
            updateSelectionUI();
          }, 0);
        } else {
          var sub = shadow.querySelector('#dq-load-sub');
          if (sub) sub.textContent = '已读取 ' + items.length + ' 张…';
        }
      });
      if (partialTimer) { clearTimeout(partialTimer); partialTimer = 0; }
      partialPending = false;
      var alive = new Set(list.map(function (x) { return x.idStr; }));
      var nextSel = new Set();
      state.selected.forEach(function (id) { if (alive.has(id)) nextSel.add(id); });
      state.items = list;
      state.selected = nextSel;
      state.loadingCount = list.length;
      state.loading = false;
      state.lastLoadedAt = Date.now();
      recomputeVisible();
      updateRefreshSpin();
      renderBody({ resetScroll: false });
      updateSelectionUI();
    } catch (err) {
      if (partialTimer) { clearTimeout(partialTimer); partialTimer = 0; }
      partialPending = false;
      state.loading = false;
      if (background) {
        updateRefreshSpin();
        updateSelectionUI();
        var bgMsg = (err && err.message) ? err.message : String(err);
        console.error('[DouyinEmojiManager] background refresh failed:', bgMsg);
        toast('刷新失败：' + bgMsg, 'error', 3200);
      } else {
        state.loadError = (err && err.message) ? err.message : String(err);
        state.lastLoadedAt = Date.now();
        console.error('[DouyinEmojiManager] load failed:', state.loadError);
        updateRefreshSpin();
        renderBody({ resetScroll: true });
        updateSelectionUI();
      }
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function renderBody(opts) {
    opts = opts || {};
    if (!els.body) return;
    var prevScroll = opts.resetScroll ? 0 : els.body.scrollTop;
    clearMounted();
    els.canvas = null;

    if (state.loading && !state.items.length) {
      els.body.innerHTML = '';
      var wrap = document.createElement('div');
      wrap.className = 'state';
      wrap.innerHTML = '<div class="spinner"></div><div class="state-title">正在读取收藏表情…</div><div class="state-sub" id="dq-load-sub">已读取 ' + state.loadingCount + ' 张…</div>';
      els.body.appendChild(wrap);
      return;
    }
    if (state.loadError) {
      els.body.innerHTML = '';
      var errWrap = document.createElement('div');
      errWrap.className = 'state';
      errWrap.innerHTML = '<div class="state-ico err">!</div><div class="state-title">读取失败</div><div class="state-sub" id="dq-err-sub"></div>';
      errWrap.querySelector('#dq-err-sub').textContent = state.loadError;
      var retry = document.createElement('button');
      retry.type = 'button'; retry.className = 'btn primary'; retry.textContent = '重试';
      retry.addEventListener('click', function () { loadItems(); });
      errWrap.appendChild(retry);
      els.body.appendChild(errWrap);
      return;
    }
    if (!state.items.length) {
      els.body.innerHTML = '';
      var empty = document.createElement('div');
      empty.className = 'state';
      empty.innerHTML = '<div class="state-ico">✦</div><div class="state-title">没有找到收藏表情</div><div class="state-sub">在抖音私信的表情面板里收藏表情后，点这里重新读取。</div>';
      var rb = document.createElement('button');
      rb.type = 'button'; rb.className = 'btn primary'; rb.textContent = '重新读取';
      rb.addEventListener('click', function () { loadItems(); });
      empty.appendChild(rb);
      els.body.appendChild(empty);
      return;
    }

    recomputeVisible();
    if (!state.visible.length) {
      els.body.innerHTML = '';
      var fEmpty = document.createElement('div');
      fEmpty.className = 'state';
      fEmpty.innerHTML = '<div class="state-ico">?</div><div class="state-title">没有匹配的表情</div><div class="state-sub">当前搜索：' + escapeHtml(state.filter.trim()) + '</div>';
      var cb = document.createElement('button');
      cb.type = 'button'; cb.className = 'btn primary'; cb.textContent = '清空搜索';
      cb.addEventListener('click', function () {
        els.search.value = '';
        state.filter = '';
        els.searchClear.classList.add('hidden');
        renderBody({ resetScroll: true });
        updateSelectionUI();
      });
      fEmpty.appendChild(cb);
      els.body.appendChild(fEmpty);
      return;
    }

    els.body.innerHTML = '';
    var canvas = document.createElement('div');
    canvas.className = 'vcanvas';
    els.body.appendChild(canvas);
    els.canvas = canvas;
    computeGridLayout();
    var targetScroll = prevScroll;
    if (opts.anchor) {
      var resolvedScroll = resolveScrollAnchor(opts.anchor);
      if (resolvedScroll !== null) targetScroll = resolvedScroll;
    }
    els.body.scrollTop = Math.max(0, targetScroll);
    renderVirtual();
    if (drag && drag.active) updateDragSelection();
  }

  // ---------------------------------------------------------------------------
  // Virtual grid (DOM recycling, fixed-stride math)
  // ---------------------------------------------------------------------------

  function releaseCardMedia(co) {
    if (!co) return;
    cancelCardLoad(co);
    co.src = '';
    co.wantUrl = '';
    co.id = null;
    if (co.img) {
      try { co.img.removeAttribute('src'); } catch (e) {}
    }
    co.el.classList.remove('sel', 'removing', 'broken', 'lifting');
    if (co.el.parentNode) co.el.parentNode.removeChild(co.el);
    if (pool.length < GRID.maxPool) pool.push(co);
  }

  function clearMounted() {
    mounted.forEach(function (co) {
      releaseCardMedia(co);
    });
    mounted.clear();
    imgQueueVisible = [];
    imgQueuePrefetch = [];
    if (els.canvas) els.canvas.innerHTML = '';
  }

  function createCardObj() {
    var el = document.createElement('div');
    el.className = 'card';
    el.draggable = true;
    var circle = document.createElement('button');
    circle.type = 'button';
    circle.className = 'circle';
    circle.setAttribute('aria-label', '选择表情');
    circle.title = '点击勾选 / 取消';
    var img = document.createElement('img');
    img.className = 'card-img';
    img.draggable = false;
    img.decoding = 'async';
    img.alt = '';
    el.appendChild(circle);
    el.appendChild(img);
    var co = { el: el, circle: circle, img: img, id: null, src: '', idx: -1, wantUrl: '', loading: false, queued: false, queuedToken: 0, loadToken: 0 };
    imgToCard.set(img, co);
    return co;
  }

  function acquireCard() {
    if (pool.length) return pool.pop();
    return createCardObj();
  }

  function cancelCardLoad(co) {
    co.loadToken = (co.loadToken || 0) + 1;
    co.queued = false;
    co.queuedHigh = false;
    co.wantUrl = '';
    if (co.loading) {
      if (typeof co.activeCancel === 'function') {
        var fn = co.activeCancel;
        co.activeCancel = null;
        fn();
      }
      co.loading = false;
    }
    co.img.classList.remove('ok');
  }

  function isJobValid(job) {
    var co = job.co;
    return mounted.get(co.idx) === co && co.wantUrl === job.url && co.loadToken === job.token;
  }

  function startImageJob(job) {
    var co = job.co;
    var img = co.img;
    var token = job.token;
    co.queued = false;
    co.queuedHigh = false;
    co.loading = true;
    imgActive++;
    var done = false;
    function finish(ok) {
      if (done) return;
      done = true;
      img.removeEventListener('load', onLoad);
      img.removeEventListener('error', onError);
      co.loading = false;
      co.activeCancel = null;
      imgActive = Math.max(0, imgActive - 1);
      if (co.loadToken !== token || mounted.get(co.idx) !== co) {
        pumpImages();
        return;
      }
      if (ok) {
        img.classList.add('ok');
        co.el.classList.remove('broken');
        pumpImages();
        return;
      }
      var item = findItem(co.el.dataset.id);
      if (item && co.id === item.idStr) {
        var step = parseInt(img.dataset.step || '0', 10) + 1;
        if (step < item.urls.length) {
          img.dataset.step = String(step);
          co.wantUrl = item.urls[step];
          enqueueImage(co, true);
        } else {
          co.el.classList.add('broken');
        }
      }
      pumpImages();
    }
    function onLoad() { finish(true); }
    function onError() { finish(false); }
    img.addEventListener('load', onLoad);
    img.addEventListener('error', onError);
    co.activeCancel = function () {
      if (done) return;
      done = true;
      img.removeEventListener('load', onLoad);
      img.removeEventListener('error', onError);
      co.loading = false;
      imgActive = Math.max(0, imgActive - 1);
      try { img.removeAttribute('src'); } catch (e) {}
    };
    try { img.fetchPriority = job.high ? 'high' : 'low'; } catch (e) {}
    img.src = job.url;
  }

  function pumpImages() {
    while (imgActive < IMG_CONCURRENCY) {
      var job = null;
      while (imgQueueVisible.length) {
        var j = imgQueueVisible.shift();
        if (isJobValid(j)) { job = j; break; }
      }
      if (!job && !isScrolling && imgQueuePrefetch.length) {
        while (imgQueuePrefetch.length) {
          var j2 = imgQueuePrefetch.shift();
          if (isJobValid(j2)) { job = j2; break; }
        }
      }
      if (!job) return;
      startImageJob(job);
    }
  }

  function enqueueImage(co, highPriority) {
    if (!co || !co.wantUrl) return;
    co.loadToken++;
    co.queued = true;
    co.queuedHigh = !!highPriority;
    co.queuedToken = co.loadToken;
    var job = { co: co, url: co.wantUrl, token: co.loadToken, high: !!highPriority };
    if (highPriority) imgQueueVisible.push(job);
    else imgQueuePrefetch.push(job);
    pumpImages();
  }

  function unmountCard(idx) {
    var co = mounted.get(idx);
    if (!co) return;
    mounted.delete(idx);
    releaseCardMedia(co);
  }

  function assignCard(co, idx, highPriority) {
    var entry = state.visible[idx];
    var it = entry.it;
    co.id = it.idStr;
    co.idx = idx;
    co.el.dataset.id = it.idStr;
    co.el.dataset.idx = String(entry.idx);
    co.el.title = '#' + entry.idx + ' · ' + it.idStr;
    co.img.alt = '表情 #' + entry.idx;
    if (co.src !== it.primaryUrl) {
      cancelCardLoad(co);
      co.src = it.primaryUrl;
      co.wantUrl = it.primaryUrl;
      co.img.dataset.step = '0';
      co.el.classList.remove('broken');
      enqueueImage(co, !!highPriority);
    }
    co.el.classList.toggle('sel', state.selected.has(it.idStr));
    co.el.classList.remove('removing', 'lifting');
  }

  function computeGridLayout() {
    var cw = els.body ? (els.body.clientWidth || 1000) : 1000;
    var avail = Math.max(180, cw - GRID.padX * 2);
    var cols = Math.max(1, Math.floor((avail + GRID.gap) / (GRID.minCard + GRID.gap)));
    var cardW = Math.floor((avail - GRID.gap * (cols - 1)) / cols);
    if (cardW < 72) cardW = 72;
    var rowH = cardW + GRID.gap;
    var count = state.visible.length;
    var rows = Math.ceil(count / cols);
    var total = GRID.padY + (rows ? rows * rowH - GRID.gap : 0) + GRID.padBottom;
    var L = {
      cw: cw, cols: cols, cardW: cardW, rowH: rowH, rows: rows,
      padX: GRID.padX, padY: GRID.padY, gap: GRID.gap,
      overscan: GRID.overscan, totalHeight: Math.max(1, total)
    };
    state.layout = L;
    if (els.canvas) els.canvas.style.height = L.totalHeight + 'px';
    return L;
  }

  function renderVirtual() {
    if (!els.canvas) return;
    var L = state.layout || computeGridLayout();
    var count = state.visible.length;
    if (!count) return;
    var st = els.body.scrollTop;
    var vh = els.body.clientHeight || 600;
    var visFirstRow = Math.max(0, Math.floor((st - L.padY) / L.rowH));
    var visLastRow = Math.min(L.rows - 1, Math.floor((st + vh - L.padY) / L.rowH));
    var visStart = visFirstRow * L.cols;
    var visEnd = Math.min(count - 1, (visLastRow + 1) * L.cols - 1);
    var firstRow = Math.max(0, visFirstRow - L.overscan);
    var lastRow = Math.min(L.rows - 1, visLastRow + L.overscan);
    var start = firstRow * L.cols;
    var end = Math.min(count - 1, (lastRow + 1) * L.cols - 1);

    var toRemove = [];
    mounted.forEach(function (co, idx) {
      if (idx < start || idx > end) toRemove.push(idx);
    });
    for (var r = 0; r < toRemove.length; r++) unmountCard(toRemove[r]);

    for (var idx = start; idx <= end; idx++) {
      var co = mounted.get(idx);
      if (!co) {
        co = acquireCard();
        mounted.set(idx, co);
        els.canvas.appendChild(co.el);
        var row = Math.floor(idx / L.cols);
        var col = idx - row * L.cols;
        co.el.style.left = (L.padX + col * (L.cardW + L.gap)) + 'px';
        co.el.style.top = (L.padY + row * L.rowH) + 'px';
        co.el.style.width = L.cardW + 'px';
        co.el.style.height = L.cardW + 'px';
        assignCard(co, idx, idx >= visStart && idx <= visEnd);
      }
    }

    // Promote mounted overscan cards that scrolled into the visible window
    // (their prefetch job is deferred while scrolling, so enqueue high priority).
    var pEnd = Math.min(visEnd, count - 1);
    for (var vi = visStart; vi <= pEnd; vi++) {
      var c2 = mounted.get(vi);
      if (c2 && !c2.loading && !c2.queuedHigh && c2.wantUrl && !c2.img.classList.contains('ok') && !c2.el.classList.contains('broken')) {
        enqueueImage(c2, true);
      }
    }
  }

  function syncMountedSelection() {
    mounted.forEach(function (co) {
      co.el.classList.toggle('sel', state.selected.has(co.id));
    });
  }

  function scheduleRelayout() {
    if (relayoutRaf) return;
    relayoutRaf = requestAnimationFrame(function () {
      relayoutRaf = 0;
      if (!state.open || !els.canvas) return;
      clearMounted();
      computeGridLayout();
      renderVirtual();
      if (drag && drag.active) updateDragSelection();
    });
  }

  function markScrolling() {
    if (!isScrolling) {
      isScrolling = true;
      if (els.body) els.body.classList.add('is-scrolling');
    }
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(function () {
      isScrolling = false;
      if (els.body) els.body.classList.remove('is-scrolling');
      pumpImages();
    }, 150);
  }

  function onBodyScroll() {
    markScrolling();
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(function () {
      scrollRaf = 0;
      renderVirtual();
      if (drag && drag.active) drag.dirty = true;
    });
  }

  function captureScrollAnchor() {
    if (!els.body || !state.layout || !state.visible.length) return null;
    var L = state.layout;
    var st = els.body.scrollTop;
    var row = Math.max(0, Math.min(L.rows - 1, Math.floor((st - L.padY) / L.rowH)));
    var vi = row * L.cols;
    if (vi >= state.visible.length) return null;
    return { id: state.visible[vi].it.idStr, offset: (L.padY + row * L.rowH) - st };
  }

  function resolveScrollAnchor(anchor) {
    if (!anchor || !state.layout) return null;
    var L = state.layout;
    var vi = -1;
    for (var i = 0; i < state.visible.length; i++) {
      if (state.visible[i].it.idStr === anchor.id) { vi = i; break; }
    }
    if (vi === -1) return null;
    var row = Math.floor(vi / L.cols);
    return (L.padY + row * L.rowH) - anchor.offset;
  }

  function updateStats() {
    if (!els.stats) return;
    var total = state.items.length;
    var visible = state.visible.length;
    var sel = state.selected.size;
    var text = '共 ' + total + ' 张';
    if (state.loading && total) text += ' · 读取中…';
    if (state.filter.trim()) text += ' · 显示 ' + visible + ' 张';
    text += ' · 已选 ' + sel + ' 张';
    els.stats.textContent = text;
    els.chip.textContent = total + ' 张';
  }

  function updateSelectionUI() {
    if (!els.deleteBtn) return;
    var sel = state.selected.size;
    var busy = state.deleting || state.loading || state.downloading;
    var bulkDown = !!(state.downloading && currentDownload && currentDownload.total > 1);
    var hideMain = !!(state.deleting || bulkDown);
    els.deleteBtn.disabled = sel === 0 || busy;
    els.deleteBtn.textContent = sel ? '删除选中 ' + sel : '删除选中';
    els.deleteBtn.classList.toggle('hidden', hideMain);
    if (els.downloadBtn) {
      els.downloadBtn.disabled = sel === 0 || busy;
      els.downloadBtn.textContent = sel ? '下载选中 ' + sel : '下载选中';
      els.downloadBtn.classList.toggle('hidden', hideMain);
    }
    if (els.formatSel) {
      els.formatSel.disabled = busy;
      els.formatSel.classList.toggle('hidden', hideMain);
    }
    if (els.lbFormat) els.lbFormat.disabled = busy;
    els.prog.classList.toggle('hidden', !(state.deleting || bulkDown));
    els.selectAll.disabled = state.items.length === 0 || busy;
    els.invert.disabled = state.items.length === 0 || busy;
    els.clear.disabled = sel === 0 || busy;
    els.pickApply.disabled = state.items.length === 0 || busy;
    els.pickInput.disabled = busy;
    els.lbDownload.disabled = busy;
    if (els.lbDelete) els.lbDelete.disabled = busy;
    updateStats();
    updateRefreshSpin();
  }

  // ---------------------------------------------------------------------------
  // Selection actions
  // ---------------------------------------------------------------------------

  function setSelected(id, on) {
    if (on) state.selected.add(id);
    else state.selected.delete(id);
    mounted.forEach(function (co) {
      if (co.id === id) co.el.classList.toggle('sel', on);
    });
    if (state.lightboxId === id) syncLightboxToggle();
  }

  function toggleSelected(id) {
    setSelected(id, !state.selected.has(id));
    updateSelectionUI();
    schedulePrefetchSelected();
  }

  function selectAllVisible() {
    if (state.deleting || state.loading || state.downloading) return;
    if (!state.visible.length) return;
    state.visible.forEach(function (e) { state.selected.add(e.it.idStr); });
    syncMountedSelection();
    if (state.lightboxId) syncLightboxToggle();
    updateSelectionUI();
    schedulePrefetchSelected();
  }

  function invertVisible() {
    if (state.deleting || state.loading || state.downloading) return;
    if (!state.visible.length) return;
    state.visible.forEach(function (e) {
      var id = e.it.idStr;
      if (state.selected.has(id)) state.selected.delete(id);
      else state.selected.add(id);
    });
    syncMountedSelection();
    if (state.lightboxId) syncLightboxToggle();
    updateSelectionUI();
    schedulePrefetchSelected();
  }

  function clearSelection() {
    if (state.deleting || state.loading || state.downloading) return;
    state.selected.clear();
    syncMountedSelection();
    if (state.lightboxId) syncLightboxToggle();
    updateSelectionUI();
  }

  function onSearchInput() {
    if (!els.search) return;
    var val = els.search.value || '';
    els.searchClear.classList.toggle('hidden', !val);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      state.filter = val;
      renderBody({ resetScroll: true });
      updateSelectionUI();
    }, 110);
  }

  function scrollToVisibleIndex(vIdx) {
    if (!els.body || !state.layout || vIdx < 0) return;
    var L = state.layout;
    var row = Math.floor(vIdx / L.cols);
    var y = L.padY + row * L.rowH;
    if (y < els.body.scrollTop + 20 || y + L.cardW > els.body.scrollTop + els.body.clientHeight - 20) {
      els.body.scrollTop = Math.max(0, y - 80);
      renderVirtual();
      syncMountedSelection();
    }
  }

  function applyPickInput() {
    if (state.deleting || state.loading || !els.pickInput) return;
    var raw = (els.pickInput.value || '').trim();
    if (!raw) {
      toast('请先输入序号或表情 ID，例如 1,3,5-10', 'error');
      els.pickInput.focus();
      return;
    }
    var tokens = raw.split(/[\s,，;；、]+/).filter(Boolean);
    var idxSet = new Set();
    var idSet = new Set();
    var bad = [];
    var total = state.items.length;
    tokens.forEach(function (tok) {
      var rm = tok.match(/^(\d+)\s*[-~～]\s*(\d+)$/);
      if (rm) {
        var a = parseInt(rm[1], 10);
        var b = parseInt(rm[2], 10);
        if (a > b) { var tmp = a; a = b; b = tmp; }
        if (a < 1) a = 1;
        if (b > total) b = total;
        if (a > b || a > total) { bad.push(tok); return; }
        for (var i = a; i <= b; i++) idxSet.add(i);
        return;
      }
      if (/^\d+$/.test(tok)) {
        if (tok.length >= 8) { idSet.add(tok); return; }
        var n = parseInt(tok, 10);
        if (n >= 1 && n <= total) idxSet.add(n);
        else bad.push(tok);
        return;
      }
      bad.push(tok);
    });

    var matched = [];
    state.items.forEach(function (it, i) {
      if (idxSet.has(i + 1)) matched.push(it);
      else if (idSet.size && (idSet.has(it.idStr) || idSet.has(it.id))) matched.push(it);
    });
    var unknownIds = [];
    idSet.forEach(function (id) {
      var ok = false;
      for (var i = 0; i < state.items.length; i++) {
        if (state.items[i].idStr === id || state.items[i].id === id) { ok = true; break; }
      }
      if (!ok) unknownIds.push(id);
    });

    if (!matched.length) {
      var msg = '没有匹配到表情';
      if (bad.length) msg += '；无法识别：' + bad.slice(0, 5).join(' ');
      if (unknownIds.length) msg += '；未找到 ID：' + unknownIds.slice(0, 3).join(' ');
      toast(msg, 'error');
      return;
    }
    var before = state.selected.size;
    matched.forEach(function (it) { state.selected.add(it.idStr); });
    syncMountedSelection();
    if (state.lightboxId) syncLightboxToggle();
    updateSelectionUI();
    var added = state.selected.size - before;
    var parts = ['已匹配 ' + matched.length + ' 张'];
    if (added > 0) parts.push('新增选中 ' + added + ' 张');
    else parts.push('均已在选中列表');
    if (bad.length) parts.push('忽略：' + bad.slice(0, 4).join(' '));
    if (unknownIds.length) parts.push('未找到 ID：' + unknownIds.slice(0, 2).join(' '));
    toast(parts.join('，'), bad.length || unknownIds.length ? 'error' : 'success');
    var firstId = matched[0].idStr;
    for (var vi = 0; vi < state.visible.length; vi++) {
      if (state.visible[vi].it.idStr === firstId) { scrollToVisibleIndex(vi); break; }
    }
    if (!bad.length && !unknownIds.length) els.pickInput.value = '';
    schedulePrefetchSelected();
  }

  // ---------------------------------------------------------------------------
  // Grid interactions: click, preview, math-based marquee drag-select
  // ---------------------------------------------------------------------------

  function onBodyClick(e) {
    if (state.downloading) return;
    if (performance.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickUntil = 0;
      return;
    }
    var circle = e.target.closest ? e.target.closest('.circle') : null;
    if (circle) {
      var card = circle.closest('.card');
      if (!card) return;
      e.preventDefault();
      e.stopPropagation();
      toggleSelected(card.dataset.id);
      return;
    }
    var card2 = e.target.closest ? e.target.closest('.card') : null;
    if (card2) {
      e.preventDefault();
      openLightbox(card2.dataset.id);
    }
  }

  function onGridPointerDown(e) {
    if (e.button !== 0 || state.deleting || state.loading || state.downloading) return;
    if (e.target.closest && e.target.closest('.circle')) return;
    var card = e.target.closest ? e.target.closest('.card') : null;
    if (!card) return;
    cancelDrag();
    cleanupLongPress();
    var startId = card.dataset.id;
    drag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      startCardId: startId,
      startSelected: state.selected.has(startId),
      mode: state.selected.has(startId) ? 'remove' : 'add',
      active: false,
      blocked: false,
      baseline: new Set(state.selected),
      prevHit: new Set(),
      startCX: null,
      startCY: null,
      dirty: false,
      raf: 0
    };
    // Long-press -> native drag-out (single card, or all selected if pressed card is selected)
    var pressItem = findItem(startId);
    var items = state.selected.has(startId) ? getSelectedItemsOrdered() : (pressItem ? [pressItem] : []);
    if (!items.length && pressItem) items = [pressItem];
    if (items.length) {
      var idSet = new Set();
      items.forEach(function (it) { idSet.add(it.idStr); });
      longPress = {
        pointerId: e.pointerId,
        cardId: startId,
        items: items,
        idSet: idSet,
        x: e.clientX,
        y: e.clientY,
        timer: 0,
        cancelTimer: 0,
        ready: false,
        nativeStarted: false,
        errors: {}
      };
      prepareDragFiles(items);
      var lpRef = longPress;
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        lpRef.ready = true;
        showLift(lpRef);
      } else {
        lpRef.timer = setTimeout(function () {
          if (!longPress || longPress !== lpRef) return;
          if (drag && drag.active) return;
          if (drag && drag.blocked) return;
          lpRef.ready = true;
          showLift(lpRef);
        }, LONG_PRESS_MS);
      }
    }
    window.addEventListener('pointermove', onGridPointerMove, true);
    window.addEventListener('pointerup', onGridPointerUp, true);
    window.addEventListener('pointercancel', onGridPointerUp, true);
  }

  function onGridPointerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    if (drag.blocked) return;
    if (longPress && longPress.ready) {
      longPress.x = e.clientX;
      longPress.y = e.clientY;
      updateLiftHint();
      return;
    }
    if (!drag.active) {
      var dx = e.clientX - drag.startX;
      var dy = e.clientY - drag.startY;
      if (dx * dx + dy * dy < 16) return;
      if (longPress && !longPress.ready) {
        if (longPress.timer) clearTimeout(longPress.timer);
        longPress = null;
      }
      drag.active = true;
      var br0 = els.body.getBoundingClientRect();
      drag.startCX = drag.startX - br0.left;
      drag.startCY = drag.startY - br0.top + els.body.scrollTop;
      marqueeEl.style.display = 'block';
      els.body.style.userSelect = 'none';
      drag.raf = requestAnimationFrame(dragTick);
    }
    drag.dirty = true;
    if (e.cancelable) e.preventDefault();
  }

  function dragTick() {
    if (!drag || !drag.active) return;
    var body = els.body;
    var br = body.getBoundingClientRect();
    var scrolled = false;
    var edge = 56;
    var dy = 0;
    if (drag.lastY < br.top + edge) {
      dy = -Math.min(28, Math.ceil((br.top + edge - drag.lastY) / 2));
    } else if (drag.lastY > br.bottom - edge) {
      dy = Math.min(28, Math.ceil((drag.lastY - (br.bottom - edge)) / 2));
    }
    if (dy) {
      var before = body.scrollTop;
      body.scrollTop += dy;
      if (body.scrollTop !== before) {
        scrolled = true;
        drag.dirty = true;
        markScrolling();
        renderVirtual();
      }
    }
    if (drag.dirty) {
      drag.dirty = false;
      updateDragSelection(br);
    }
    drag.raf = requestAnimationFrame(dragTick);
  }

  function computeMarqueeHitIds(Lc, Rc, Tc, Bc) {
    var ids = new Set();
    var L = state.layout;
    if (!L || !state.visible.length) return ids;
    var stride = L.cardW + L.gap;
    var c0 = Math.max(0, Math.floor((Lc - L.padX) / stride));
    var c1 = Math.min(L.cols - 1, Math.floor((Rc - L.padX) / stride));
    var r0 = Math.max(0, Math.floor((Tc - L.padY) / L.rowH));
    var r1 = Math.min(L.rows - 1, Math.floor((Bc - L.padY) / L.rowH));
    if (c1 < c0 || r1 < r0) return ids;
    for (var r = r0; r <= r1; r++) {
      var y = L.padY + r * L.rowH;
      if (y + L.cardW <= Tc || y >= Bc) continue;
      var base = r * L.cols;
      for (var c = c0; c <= c1; c++) {
        var idx = base + c;
        if (idx >= state.visible.length) break;
        var x = L.padX + c * stride;
        if (x + L.cardW > Lc && x < Rc) ids.add(state.visible[idx].it.idStr);
      }
    }
    return ids;
  }

  function updateDragSelection(cachedRect) {
    if (!drag || !drag.active) return;
    var br = cachedRect || els.body.getBoundingClientRect();
    var sc = els.body.scrollTop;
    if (drag.startCX === null || drag.startCX === undefined) {
      drag.startCX = drag.startX - br.left;
      drag.startCY = drag.startY - br.top + sc;
    }
    var curCX = drag.lastX - br.left;
    var curCY = drag.lastY - br.top + sc;
    var Lc = Math.min(drag.startCX, curCX);
    var Rc = Math.max(drag.startCX, curCX);
    var Tc = Math.min(drag.startCY, curCY);
    var Bc = Math.max(drag.startCY, curCY);

    marqueeEl.style.left = (br.left + Lc) + 'px';
    marqueeEl.style.top = (br.top + Tc - sc) + 'px';
    marqueeEl.style.width = (Rc - Lc) + 'px';
    marqueeEl.style.height = (Bc - Tc) + 'px';

    var hit = computeMarqueeHitIds(Lc, Rc, Tc, Bc);
    var changed = false;
    function applyId(id) {
      var want;
      if (hit.has(id)) want = drag.mode === 'add';
      else want = drag.baseline.has(id);
      var cur = state.selected.has(id);
      if (want !== cur) {
        if (want) state.selected.add(id);
        else state.selected.delete(id);
        changed = true;
      }
    }
    drag.prevHit.forEach(function (id) { if (!hit.has(id)) applyId(id); });
    hit.forEach(function (id) { applyId(id); });
    drag.prevHit = hit;
    if (changed) {
      syncMountedSelection();
      if (state.lightboxId) syncLightboxToggle();
      updateSelectionUI();
    }
  }

  function onGridPointerUp(e) {
    if (!drag) return;
    if (e.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
    if (e.type === 'pointercancel') {
      // A native drag-out fires pointercancel; keep the lift state until dragend.
      if (longPress && longPress.ready) {
        if (longPress.timer) clearTimeout(longPress.timer);
        var lpCancel = longPress;
        if (!lpCancel.nativeStarted) {
          if (lpCancel.cancelTimer) clearTimeout(lpCancel.cancelTimer);
          lpCancel.cancelTimer = setTimeout(function () {
            if (longPress === lpCancel && !lpCancel.nativeStarted) {
              removeDragGhost();
              cleanupLongPress();
            }
          }, 1500);
        }
      } else {
        cleanupLongPress();
      }
      cleanupDrag();
      return;
    }
    var wasActive = drag.active;
    var lpReady = !!(longPress && longPress.ready);
    var lpNative = !!(longPress && longPress.nativeStarted);
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    if (wasActive) {
      try { updateDragSelection(); } catch (err) {}
      suppressClickUntil = performance.now() + 80;
      if (e.cancelable) e.preventDefault();
    } else if (lpReady && !lpNative) {
      suppressClickUntil = performance.now() + 180;
    }
    cleanupDrag();
    cleanupLongPress();
    if (wasActive) updateSelectionUI();
  }

  function cancelDrag() {
    if (!drag) return;
    cleanupDrag();
  }

  function cleanupDrag() {
    if (!drag) return;
    if (drag.raf) cancelAnimationFrame(drag.raf);
    window.removeEventListener('pointermove', onGridPointerMove, true);
    window.removeEventListener('pointerup', onGridPointerUp, true);
    window.removeEventListener('pointercancel', onGridPointerUp, true);
    drag = null;
    if (marqueeEl) {
      marqueeEl.style.display = 'none';
      marqueeEl.style.width = '0px';
      marqueeEl.style.height = '0px';
    }
    if (els.body) els.body.style.userSelect = '';
  }

  function onWindowBlur() {
    cancelDrag();
    if (longPress && !longPress.nativeStarted) cleanupLongPress();
    if (!longPress) removeDragGhost();
  }

  // ---------------------------------------------------------------------------
  // Download format conversion (static -> PNG/JPG, animated WebP -> GIF)
  // ---------------------------------------------------------------------------

  // gifenc v1.0.3 | MIT License | Copyright (c) 2017 Matt DesLauriers
  // Embedded minified build of https://github.com/mattdesl/gifenc used for WebP -> GIF encoding.
  var GifEnc = (function () {
    var X={signature:"GIF",version:"89a",trailer:59,extensionIntroducer:33,applicationExtensionLabel:255,graphicControlExtensionLabel:249,imageSeparator:44,signatureSize:3,versionSize:3,globalColorTableFlagMask:128,colorResolutionMask:112,sortFlagMask:8,globalColorTableSizeMask:7,applicationIdentifierSize:8,applicationAuthCodeSize:3,disposalMethodMask:28,userInputFlagMask:2,transparentColorFlagMask:1,localColorTableFlagMask:128,interlaceFlagMask:64,idSortFlagMask:32,localColorTableSizeMask:7};function F(t=256){let e=0,s=new Uint8Array(t);return{get buffer(){return s.buffer},reset(){e=0},bytesView(){return s.subarray(0,e)},bytes(){return s.slice(0,e)},writeByte(r){n(e+1),s[e]=r,e++},writeBytes(r,o=0,i=r.length){n(e+i);for(let c=0;c<i;c++)s[e++]=r[c+o]},writeBytesView(r,o=0,i=r.byteLength){n(e+i),s.set(r.subarray(o,o+i),e),e+=i}};function n(r){var o=s.length;if(o>=r)return;var i=1024*1024;r=Math.max(r,o*(o<i?2:1.125)>>>0),o!=0&&(r=Math.max(r,256));let c=s;s=new Uint8Array(r),e>0&&s.set(c.subarray(0,e),0)}}var O=12,J=5003,lt=[0,1,3,7,15,31,63,127,255,511,1023,2047,4095,8191,16383,32767,65535];function at(t,e,s,n,r=F(512),o=new Uint8Array(256),i=new Int32Array(J),c=new Int32Array(J)){let x=i.length,a=Math.max(2,n);o.fill(0),c.fill(0),i.fill(-1);let l=0,f=0,g=a+1,h=g,b=!1,w=h,_=(1<<w)-1,u=1<<g-1,k=u+1,B=u+2,p=0,A=s[0],z=0;for(let y=x;y<65536;y*=2)++z;z=8-z,r.writeByte(a),I(u);let d=s.length;for(let y=1;y<d;y++){t:{let m=s[y],v=(m<<O)+A,M=m<<z^A;if(i[M]===v){A=c[M];break t}let V=M===0?1:x-M;for(;i[M]>=0;)if(M-=V,M<0&&(M+=x),i[M]===v){A=c[M];break t}I(A),A=m,B<1<<O?(c[M]=B++,i[M]=v):(i.fill(-1),B=u+2,b=!0,I(u))}}return I(A),I(k),r.writeByte(0),r.bytesView();function I(y){for(l&=lt[f],f>0?l|=y<<f:l=y,f+=w;f>=8;)o[p++]=l&255,p>=254&&(r.writeByte(p),r.writeBytesView(o,0,p),p=0),l>>=8,f-=8;if((B>_||b)&&(b?(w=h,_=(1<<w)-1,b=!1):(++w,_=w===O?1<<w:(1<<w)-1)),y==k){for(;f>0;)o[p++]=l&255,p>=254&&(r.writeByte(p),r.writeBytesView(o,0,p),p=0),l>>=8,f-=8;p>0&&(r.writeByte(p),r.writeBytesView(o,0,p),p=0)}}}var $=at;function D(t,e,s){return t<<8&63488|e<<2&992|s>>3}function G(t,e,s,n){return t>>4|e&240|(s&240)<<4|(n&240)<<8}function j(t,e,s){return t>>4<<8|e&240|s>>4}function R(t,e,s){return t<e?e:t>s?s:t}function T(t){return t*t}function tt(t,e,s){var n=0,r=1e100;let o=t[e],i=o.cnt,c=o.ac,x=o.rc,a=o.gc,l=o.bc;for(var f=o.fw;f!=0;f=t[f].fw){let h=t[f],b=h.cnt,w=i*b/(i+b);if(!(w>=r)){var g=0;s&&(g+=w*T(h.ac-c),g>=r)||(g+=w*T(h.rc-x),!(g>=r)&&(g+=w*T(h.gc-a),!(g>=r)&&(g+=w*T(h.bc-l),!(g>=r)&&(r=g,n=f))))}}o.err=r,o.nn=n}function Q(){return{ac:0,rc:0,gc:0,bc:0,cnt:0,nn:0,fw:0,bk:0,tm:0,mtm:0,err:0}}function ut(t,e){let s=e==="rgb444"?4096:65536,n=new Array(s),r=t.length;if(e==="rgba4444")for(let o=0;o<r;++o){let i=t[o],c=i>>24&255,x=i>>16&255,a=i>>8&255,l=i&255,f=G(l,a,x,c),g=f in n?n[f]:n[f]=Q();g.rc+=l,g.gc+=a,g.bc+=x,g.ac+=c,g.cnt++}else if(e==="rgb444")for(let o=0;o<r;++o){let i=t[o],c=i>>16&255,x=i>>8&255,a=i&255,l=j(a,x,c),f=l in n?n[l]:n[l]=Q();f.rc+=a,f.gc+=x,f.bc+=c,f.cnt++}else for(let o=0;o<r;++o){let i=t[o],c=i>>16&255,x=i>>8&255,a=i&255,l=D(a,x,c),f=l in n?n[l]:n[l]=Q();f.rc+=a,f.gc+=x,f.bc+=c,f.cnt++}return n}function H(t,e,s={}){let{format:n="rgb565",clearAlpha:r=!0,clearAlphaColor:o=0,clearAlphaThreshold:i=0,oneBitAlpha:c=!1}=s;if(!t||!t.buffer)throw new Error("quantize() expected RGBA Uint8Array data");if(!(t instanceof Uint8Array)&&!(t instanceof Uint8ClampedArray))throw new Error("quantize() expected RGBA Uint8Array data");let x=new Uint32Array(t.buffer),a=s.useSqrt!==!1,l=n==="rgba4444",f=ut(x,n),g=f.length,h=g-1,b=new Uint32Array(g+1);for(var w=0,u=0;u<g;++u){let C=f[u];if(C!=null){var _=1/C.cnt;l&&(C.ac*=_),C.rc*=_,C.gc*=_,C.bc*=_,f[w++]=C}}T(e)/w<.022&&(a=!1);for(var u=0;u<w-1;++u)f[u].fw=u+1,f[u+1].bk=u,a&&(f[u].cnt=Math.sqrt(f[u].cnt));a&&(f[u].cnt=Math.sqrt(f[u].cnt));var k,B,p;for(u=0;u<w;++u){tt(f,u,!1);var A=f[u].err;for(B=++b[0];B>1&&(p=B>>1,!(f[k=b[p]].err<=A));B=p)b[B]=k;b[B]=u}var z=w-e;for(u=0;u<z;){for(var d;;){var I=b[1];if(d=f[I],d.tm>=d.mtm&&f[d.nn].mtm<=d.tm)break;d.mtm==h?I=b[1]=b[b[0]--]:(tt(f,I,!1),d.tm=u);var A=f[I].err;for(B=1;(p=B+B)<=b[0]&&(p<b[0]&&f[b[p]].err>f[b[p+1]].err&&p++,!(A<=f[k=b[p]].err));B=p)b[B]=k;b[B]=I}var y=f[d.nn],m=d.cnt,v=y.cnt,_=1/(m+v);l&&(d.ac=_*(m*d.ac+v*y.ac)),d.rc=_*(m*d.rc+v*y.rc),d.gc=_*(m*d.gc+v*y.gc),d.bc=_*(m*d.bc+v*y.bc),d.cnt+=y.cnt,d.mtm=++u,f[y.bk].fw=y.fw,f[y.fw].bk=y.bk,y.mtm=h}let M=[];var V=0;for(u=0;;++V){let L=R(Math.round(f[u].rc),0,255),C=R(Math.round(f[u].gc),0,255),Y=R(Math.round(f[u].bc),0,255),E=255;if(l){if(E=R(Math.round(f[u].ac),0,255),c){let st=typeof c=="number"?c:127;E=E<=st?0:255}r&&E<=i&&(L=C=Y=o,E=0)}let K=l?[L,C,Y,E]:[L,C,Y];if(xt(M,K)||M.push(K),(u=f[u].fw)==0)break}return M}function xt(t,e){for(let s=0;s<t.length;s++){let n=t[s],r=n[0]===e[0]&&n[1]===e[1]&&n[2]===e[2],o=n.length>=4&&e.length>=4?n[3]===e[3]:!0;if(r&&o)return!0}return!1}function U(t,e){var s=0,n;for(n=0;n<t.length;n++){let r=t[n]-e[n];s+=r*r}return s}function P(t,e){return e>1?Math.round(t/e)*e:t}function et(t,{roundRGB:e=5,roundAlpha:s=10,oneBitAlpha:n=null}={}){let r=new Uint32Array(t.buffer);for(let o=0;o<r.length;o++){let i=r[o],c=i>>24&255,x=i>>16&255,a=i>>8&255,l=i&255;if(c=P(c,s),n){let f=typeof n=="number"?n:127;c=c<=f?0:255}l=P(l,e),a=P(a,e),x=P(x,e),r[o]=c<<24|x<<16|a<<8|l<<0}}function nt(t,e,s="rgb565"){if(!t||!t.buffer)throw new Error("quantize() expected RGBA Uint8Array data");if(!(t instanceof Uint8Array)&&!(t instanceof Uint8ClampedArray))throw new Error("quantize() expected RGBA Uint8Array data");if(e.length>256)throw new Error("applyPalette() only works with 256 colors or less");let n=new Uint32Array(t.buffer),r=n.length,o=s==="rgb444"?4096:65536,i=new Uint8Array(r),c=new Array(o),x=s==="rgba4444";if(s==="rgba4444")for(let a=0;a<r;a++){let l=n[a],f=l>>24&255,g=l>>16&255,h=l>>8&255,b=l&255,w=G(b,h,g,f),_=w in c?c[w]:c[w]=gt(b,h,g,f,e);i[a]=_}else{let a=s==="rgb444"?j:D;for(let l=0;l<r;l++){let f=n[l],g=f>>16&255,h=f>>8&255,b=f&255,w=a(b,h,g),_=w in c?c[w]:c[w]=bt(b,h,g,e);i[l]=_}}return i}function gt(t,e,s,n,r){let o=0,i=1e100;for(let c=0;c<r.length;c++){let x=r[c],a=x[3],l=q(a-n);if(l>i)continue;let f=x[0];if(l+=q(f-t),l>i)continue;let g=x[1];if(l+=q(g-e),l>i)continue;let h=x[2];l+=q(h-s),!(l>i)&&(i=l,o=c)}return o}function bt(t,e,s,n){let r=0,o=1e100;for(let i=0;i<n.length;i++){let c=n[i],x=c[0],a=q(x-t);if(a>o)continue;let l=c[1];if(a+=q(l-e),a>o)continue;let f=c[2];a+=q(f-s),!(a>o)&&(o=a,r=i)}return r}function rt(t,e,s=5){if(!t.length||!e.length)return;let n=t.map(i=>i.slice(0,3)),r=s*s,o=t[0].length;for(let i=0;i<e.length;i++){let c=e[i];c.length<o?c=[c[0],c[1],c[2],255]:c.length>o?c=c.slice(0,3):c=c.slice();let x=N(n,c.slice(0,3),U),a=x[0],l=x[1];l>0&&l<=r&&(t[a]=c)}}function q(t){return t*t}function W(t,e,s=U){let n=Infinity,r=-1;for(let o=0;o<t.length;o++){let i=t[o],c=s(e,i);c<n&&(n=c,r=o)}return r}function N(t,e,s=U){let n=Infinity,r=-1;for(let o=0;o<t.length;o++){let i=t[o],c=s(e,i);c<n&&(n=c,r=o)}return[r,n]}function ot(t,e,s=U){return t[W(t,e,s)]}function ct(t={}){let{initialCapacity:e=4096,auto:s=!0}=t,n=F(e),r=5003,o=new Uint8Array(256),i=new Int32Array(r),c=new Int32Array(r),x=!1;return{reset(){n.reset(),x=!1},finish(){n.writeByte(X.trailer)},bytes(){return n.bytes()},bytesView(){return n.bytesView()},get buffer(){return n.buffer},get stream(){return n},writeHeader:a,writeFrame(l,f,g,h={}){let{transparent:b=!1,transparentIndex:w=0,delay:_=0,palette:u=null,repeat:k=0,colorDepth:B=8,dispose:p=-1}=h,A=!1;if(s?x||(A=!0,a(),x=!0):A=Boolean(h.first),f=Math.max(0,Math.floor(f)),g=Math.max(0,Math.floor(g)),A){if(!u)throw new Error("First frame must include a { palette } option");pt(n,f,g,u,B),it(n,u),k>=0&&dt(n,k)}let z=Math.round(_/10);wt(n,p,z,b,w);let d=Boolean(u)&&!A;ht(n,f,g,d?u:null),d&&it(n,u),yt(n,l,f,g,B,o,i,c)}};function a(){ft(n,"GIF89a")}}function wt(t,e,s,n,r){t.writeByte(33),t.writeByte(249),t.writeByte(4),r<0&&(r=0,n=!1);var o,i;n?(o=1,i=2):(o=0,i=0),e>=0&&(i=e&7),i<<=2;let c=0;t.writeByte(0|i|c|o),S(t,s),t.writeByte(r||0),t.writeByte(0)}function pt(t,e,s,n,r=8){let o=1,i=0,c=Z(n.length)-1,x=o<<7|r-1<<4|i<<3|c,a=0,l=0;S(t,e),S(t,s),t.writeBytes([x,a,l])}function dt(t,e){t.writeByte(33),t.writeByte(255),t.writeByte(11),ft(t,"NETSCAPE2.0"),t.writeByte(3),t.writeByte(1),S(t,e),t.writeByte(0)}function it(t,e){let s=1<<Z(e.length);for(let n=0;n<s;n++){let r=[0,0,0];n<e.length&&(r=e[n]),t.writeByte(r[0]),t.writeByte(r[1]),t.writeByte(r[2])}}function ht(t,e,s,n){if(t.writeByte(44),S(t,0),S(t,0),S(t,e),S(t,s),n){let r=0,o=0,i=Z(n.length)-1;t.writeByte(128|r|o|0|i)}else t.writeByte(0)}function yt(t,e,s,n,r=8,o,i,c){$(s,n,e,r,t,o,i,c)}function S(t,e){t.writeByte(e&255),t.writeByte(e>>8&255)}function ft(t,e){for(var s=0;s<e.length;s++)t.writeByte(e.charCodeAt(s))}function Z(t){return Math.max(Math.ceil(Math.log2(t)),1)}var Bt=ct;
    return { GIFEncoder: ct, quantize: H, applyPalette: nt };
  })();

  function canvasToBlob(canvas, mime, quality) {
    return new Promise(function (resolve, reject) {
      try {
        canvas.toBlob(function (blob) {
          if (blob && blob.size) resolve(blob);
          else reject(new Error('生成 ' + mime + ' 失败'));
        }, mime, quality);
      } catch (e) { reject(e); }
    });
  }

  function isAnimatedWebpBytes(buf) {
    try {
      var u8 = new Uint8Array(buf);
      if (u8.length < 16) return false;
      function tag(off) {
        return String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
      }
      if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return false;
      var off = 12;
      while (off + 8 <= u8.length) {
        var four = tag(off);
        var size = (u8[off + 4] | (u8[off + 5] << 8) | (u8[off + 6] << 16) | (u8[off + 7] << 24)) >>> 0;
        if (four === 'ANIM' || four === 'ANMF') return true;
        if (four === 'VP8X' && off + 9 <= u8.length && (u8[off + 8] & 0x02)) return true;
        off += 8 + size + (size & 1);
      }
    } catch (e) {}
    return false;
  }

  async function openImageDecoder(blob) {
    if (typeof ImageDecoder !== 'function') throw new Error('当前环境不支持 ImageDecoder');
    var mime = ((blob && blob.type) || 'image/webp').split(';')[0].trim().toLowerCase() || 'image/webp';
    if (typeof ImageDecoder.isTypeSupported === 'function') {
      var supported = await ImageDecoder.isTypeSupported(mime);
      if (!supported) throw new Error('当前环境无法解码 ' + mime);
    }
    var data = await blob.arrayBuffer();
    var decoder = new ImageDecoder({ data: data, type: mime, preferAnimation: true });
    try {
      await decoder.tracks.ready;
      var track = decoder.tracks.selectedTrack;
      if (!track) throw new Error('没有可解码的图像轨道');
      var frameCount = Math.max(1, Number(track.frameCount) || 1);
      return {
        decoder: decoder,
        track: track,
        frameCount: frameCount,
        animated: !!(track.animated && frameCount > 1),
        mime: mime
      };
    } catch (err) {
      try { decoder.close(); } catch (e) {}
      throw err;
    }
  }

  function writeGifFrameFromCanvas(gif, ctx, w, h, delayMs) {
    var rgba = ctx.getImageData(0, 0, w, h).data;
    var hasAlpha = false;
    for (var a = 3; a < rgba.length; a += 4) {
      if (rgba[a] < 255) { hasAlpha = true; break; }
    }
    var palette;
    var index;
    var tIdx = -1;
    if (hasAlpha) {
      palette = GifEnc.quantize(rgba, 256, { format: 'rgba4444', oneBitAlpha: true, clearAlpha: true, clearAlphaThreshold: 0 });
      index = GifEnc.applyPalette(rgba, palette, 'rgba4444');
      for (var p = 0; p < palette.length; p++) {
        if (palette[p].length > 3 && palette[p][3] === 0) { tIdx = p; break; }
      }
    } else {
      palette = GifEnc.quantize(rgba, 256, { format: 'rgb565' });
      index = GifEnc.applyPalette(rgba, palette, 'rgb565');
    }
    var delay = Math.max(20, Math.round((delayMs || 100) / 10) * 10);
    gif.writeFrame(index, w, h, {
      palette: palette,
      delay: delay,
      repeat: 0,
      transparent: tIdx >= 0,
      transparentIndex: tIdx >= 0 ? tIdx : 0,
      dispose: tIdx >= 0 ? 2 : -1
    });
  }

  function encodeGifFromCanvas(canvas) {
    var gif = GifEnc.GIFEncoder();
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    writeGifFrameFromCanvas(gif, ctx, canvas.width, canvas.height, 100);
    gif.finish();
    return new Blob([typeof gif.bytesView === 'function' ? gif.bytesView() : gif.bytes()], { type: 'image/gif' });
  }

  async function encodeGifFromDecoder(dec) {
    var total = dec.animated ? dec.frameCount : 1;
    if (!total || total < 1) throw new Error('没有可编码的帧');
    if (total > GIF_MAX_FRAMES) total = GIF_MAX_FRAMES;
    var gif = GifEnc.GIFEncoder();
    var canvas = null;
    var ctx = null;
    var w = 0;
    var h = 0;
    for (var i = 0; i < total; i++) {
      var res = await dec.decoder.decode({ frameIndex: i });
      var frame = res.image;
      try {
        var fw = frame.displayWidth || frame.codedWidth || 0;
        var fh = frame.displayHeight || frame.codedHeight || 0;
        var durUs = frame.duration || 0;
        if (!canvas) {
          w = fw;
          h = fh;
          if (!w || !h) throw new Error('图片尺寸异常');
          if (Math.max(w, h) > GIF_MAX_SIDE) {
            var sc = GIF_MAX_SIDE / Math.max(w, h);
            w = Math.max(1, Math.round(w * sc));
            h = Math.max(1, Math.round(h * sc));
          }
          if (w * h > 4096 * 4096) throw new Error('图片尺寸过大');
          canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          ctx = canvas.getContext('2d', { willReadFrequently: true });
        }
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(frame, 0, 0, w, h);
        var delayMs = durUs > 0 ? durUs / 1000 : 100;
        writeGifFrameFromCanvas(gif, ctx, w, h, delayMs);
      } finally {
        try { frame.close(); } catch (e) {}
      }
      if (i > 0 && i % 6 === 0) await sleep(0);
    }
    gif.finish();
    return new Blob([typeof gif.bytesView === 'function' ? gif.bytesView() : gif.bytes()], { type: 'image/gif' });
  }

  async function encodeStillFromDecoder(dec, target) {
    var res = await dec.decoder.decode({ frameIndex: 0 });
    var frame = res.image;
    var canvas;
    try {
      var w = frame.displayWidth || frame.codedWidth || 0;
      var h = frame.displayHeight || frame.codedHeight || 0;
      if (!w || !h) throw new Error('图片尺寸异常');
      canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      var ctx = canvas.getContext('2d');
      if (target === 'jpg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
      }
      ctx.drawImage(frame, 0, 0, w, h);
    } finally {
      try { frame.close(); } catch (e) {}
    }
    var mime = target === 'jpg' ? 'image/jpeg' : 'image/png';
    return canvasToBlob(canvas, mime, target === 'jpg' ? 0.92 : undefined);
  }

  function loadImageCanvas(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth || img.width;
        var h = img.naturalHeight || img.height;
        if (!w || !h) {
          try { URL.revokeObjectURL(url); } catch (e) {}
          reject(new Error('图片尺寸异常'));
          return;
        }
        try {
          var canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          var ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          try { URL.revokeObjectURL(url); } catch (e) {}
          resolve({ canvas: canvas, width: w, height: h });
        } catch (err) {
          try { URL.revokeObjectURL(url); } catch (e) {}
          reject(err);
        }
      };
      img.onerror = function () {
        try { URL.revokeObjectURL(url); } catch (e) {}
        reject(new Error('图片解码失败'));
      };
      img.src = url;
    });
  }

  async function convertWithoutDecoder(sourceBlob, fmt, id, srcMime) {
    var animated = false;
    if (srcMime === 'image/webp') {
      try { animated = isAnimatedWebpBytes(await sourceBlob.arrayBuffer()); } catch (e) {}
    }
    var target = fmt === 'auto' ? (animated ? 'gif' : 'png') : fmt;
    if (target === 'gif' && animated) throw new Error('当前环境不支持动图转 GIF');
    var loaded = await loadImageCanvas(sourceBlob);
    var outCanvas = loaded.canvas;
    if (target === 'jpg') {
      var flat = document.createElement('canvas');
      flat.width = loaded.width;
      flat.height = loaded.height;
      var fx = flat.getContext('2d');
      fx.fillStyle = '#ffffff';
      fx.fillRect(0, 0, flat.width, flat.height);
      fx.drawImage(outCanvas, 0, 0);
      outCanvas = flat;
    }
    var blob;
    var ext;
    var type;
    if (target === 'png' || target === 'jpg') {
      ext = target;
      type = target === 'jpg' ? 'image/jpeg' : 'image/png';
      blob = await canvasToBlob(outCanvas, type, target === 'jpg' ? 0.92 : undefined);
    } else if (target === 'gif') {
      ext = 'gif';
      type = 'image/gif';
      blob = encodeGifFromCanvas(outCanvas);
    } else {
      throw new Error('不支持的格式 ' + target);
    }
    return { blob: blob, name: 'douyin_emoji_' + id + '.' + ext, type: type, format: target, animated: false };
  }

  async function convertBlobForDownload(sourceBlob, fmt, id) {
    var srcMime = (((sourceBlob && sourceBlob.type) || 'image/webp').split(';')[0].trim().toLowerCase()) || 'image/webp';
    if (srcMime === 'image/png' && (fmt === 'auto' || fmt === 'png')) {
      return { blob: sourceBlob, name: 'douyin_emoji_' + id + '.png', type: 'image/png', format: 'png', animated: false };
    }
    if ((srcMime === 'image/jpeg' || srcMime === 'image/jpg') && (fmt === 'auto' || fmt === 'jpg')) {
      return { blob: sourceBlob, name: 'douyin_emoji_' + id + '.jpg', type: 'image/jpeg', format: 'jpg', animated: false };
    }
    if (srcMime === 'image/gif' && (fmt === 'auto' || fmt === 'gif')) {
      return { blob: sourceBlob, name: 'douyin_emoji_' + id + '.gif', type: 'image/gif', format: 'gif', animated: true };
    }
    var dec;
    try {
      dec = await openImageDecoder(sourceBlob);
    } catch (errOpen) {
      return await convertWithoutDecoder(sourceBlob, fmt, id, srcMime);
    }
    try {
      var animated = dec.animated;
      var target = fmt === 'auto' ? (animated ? 'gif' : 'png') : fmt;
      if (target === 'png' || target === 'jpg') {
        var stillBlob = await encodeStillFromDecoder(dec, target);
        return {
          blob: stillBlob,
          name: 'douyin_emoji_' + id + '.' + target,
          type: target === 'jpg' ? 'image/jpeg' : 'image/png',
          format: target,
          animated: false
        };
      }
      if (target === 'gif') {
        var gifBlob = await encodeGifFromDecoder(dec);
        return { blob: gifBlob, name: 'douyin_emoji_' + id + '.gif', type: 'image/gif', format: 'gif', animated: animated };
      }
      throw new Error('不支持的格式 ' + target);
    } finally {
      try { dec.decoder.close(); } catch (e) {}
    }
  }

  async function prepareDownloadFile(item, fmt) {
    var original = await getItemFile(item);
    if (fmt === 'webp') return { file: original, fallback: false, format: 'webp', animated: false };
    var id = String(item.idStr || 'emoji').replace(/[^0-9A-Za-z_.-]/g, '_');
    try {
      var conv = await convertBlobForDownload(original, fmt, id);
      if (!conv || !conv.blob || !conv.blob.size) throw new Error('转换结果为空');
      var mime = conv.type || conv.blob.type || mimeFromExt(fileExtFromUrl(conv.name));
      var out = new File([conv.blob], conv.name, { type: mime });
      return { file: out, fallback: false, format: conv.format, animated: !!conv.animated };
    } catch (err) {
      return {
        file: original,
        fallback: true,
        format: 'webp',
        error: (err && err.message) ? err.message : String(err)
      };
    }
  }

  function tryShowSavePicker(suggestedName) {
    if (typeof window.showSaveFilePicker !== 'function') return null;
    try {
      return window.showSaveFilePicker({ suggestedName: suggestedName, types: pickerFileTypes() });
    } catch (e) {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // File cache, local download & long-press drag-out
  // ---------------------------------------------------------------------------

  function fileExtFromUrl(url) {
    try {
      var s = String(url || '').split('?')[0].split('#')[0].toLowerCase();
      var m = s.match(/\.(webp|gif|png|jpe?g|avif|svg)$/);
      if (m) return m[1] === 'jpeg' ? 'jpg' : m[1];
    } catch (e) {}
    return '';
  }

  function mimeFromExt(ext) {
    switch (String(ext || '').toLowerCase()) {
      case 'webp': return 'image/webp';
      case 'gif': return 'image/gif';
      case 'png': return 'image/png';
      case 'jpg': case 'jpeg': return 'image/jpeg';
      case 'avif': return 'image/avif';
      case 'svg': return 'image/svg+xml';
      default: return 'image/webp';
    }
  }

  function extFromMime(type) {
    var t = String(type || '').toLowerCase().split(';')[0].trim();
    if (t === 'image/webp') return 'webp';
    if (t === 'image/gif') return 'gif';
    if (t === 'image/png') return 'png';
    if (t === 'image/jpeg' || t === 'image/jpg') return 'jpg';
    if (t === 'image/avif') return 'avif';
    if (t === 'image/svg+xml') return 'svg';
    return '';
  }

  function fileNameForItem(item, blob) {
    var ext = extFromMime(blob && blob.type) || fileExtFromUrl(item && item.primaryUrl) || 'webp';
    var id = String((item && item.idStr) || 'emoji').replace(/[^0-9A-Za-z_.-]/g, '_');
    return 'douyin_emoji_' + id + '.' + ext;
  }

  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }

  function normalizeBlobType(blob, url) {
    if (blob && blob.type && blob.type !== 'application/octet-stream') return blob;
    var ext = fileExtFromUrl(url);
    var type = ext ? mimeFromExt(ext) : 'image/webp';
    try { return new Blob([blob], { type: type }); } catch (e) { return blob; }
  }

  function fetchBlobDirect(url) {
    return fetch(url, { mode: 'cors', credentials: 'omit', cache: 'force-cache' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.blob();
    }).then(function (blob) {
      if (!blob || !blob.size) throw new Error('空文件');
      return blob;
    });
  }

  function fetchBlobXhr(url) {
    return new Promise(function (resolve, reject) {
      try {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.responseType = 'blob';
        xhr.timeout = 30000;
        xhr.onload = function () {
          if (xhr.status >= 200 && xhr.status < 300 && xhr.response && xhr.response.size) resolve(xhr.response);
          else reject(new Error('HTTP ' + xhr.status));
        };
        xhr.onerror = function () { reject(new Error('网络错误')); };
        xhr.ontimeout = function () { reject(new Error('请求超时')); };
        xhr.send();
      } catch (e) { reject(e); }
    });
  }

  function gmFetchBlob(url) {
    return new Promise(function (resolve, reject) {
      if (typeof GM_xmlhttpRequest !== 'function') return reject(new Error('无 GM_xmlhttpRequest'));
      try {
        GM_xmlhttpRequest({
          method: 'GET',
          url: url,
          responseType: 'blob',
          timeout: 30000,
          onload: function (res) {
            if (res && res.status >= 200 && res.status < 300 && res.response && res.response.size) resolve(res.response);
            else reject(new Error('HTTP ' + (res && res.status)));
          },
          onerror: function () { reject(new Error('网络错误')); },
          ontimeout: function () { reject(new Error('请求超时')); }
        });
      } catch (e) { reject(e); }
    });
  }

  function dyHttpBlob(url) {
    if (typeof window.__dyHttp !== 'function') return Promise.reject(new Error('无 __dyHttp'));
    return window.__dyHttp({ method: 'GET', url: url, headers: {}, body: '', responseType: 'blob', timeout: 30000 }).then(function (res) {
      if (!res || res.status < 200 || res.status >= 300) throw new Error('HTTP ' + (res && res.status));
      var bin = atob(res.base64 || '');
      if (!bin.length) throw new Error('空文件');
      var u8 = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return new Blob([u8], { type: mimeFromExt(fileExtFromUrl(url)) });
    });
  }

  async function fetchItemBlob(item) {
    var urls = [];
    (item.urls || []).forEach(function (u) {
      if (typeof u === 'string' && u && urls.indexOf(u) === -1) urls.push(u);
    });
    if (item.primaryUrl && urls.indexOf(item.primaryUrl) === -1) urls.unshift(item.primaryUrl);
    if (!urls.length) throw new Error('缺少表情图片地址');
    var attempts = [fetchBlobDirect, fetchBlobXhr, typeof window.__dyHttp === 'function' ? dyHttpBlob : gmFetchBlob];
    var lastErr = null;
    for (var a = 0; a < attempts.length; a++) {
      for (var u = 0; u < urls.length; u++) {
        try {
          var blob = await attempts[a](urls[u]);
          if (blob && blob.size) return normalizeBlobType(blob, urls[u]);
        } catch (err) {
          lastErr = err;
        }
      }
    }
    throw new Error((lastErr && lastErr.message) ? lastErr.message : '无法获取图片文件');
  }

  function getItemFile(item) {
    if (!item || !item.idStr) return Promise.reject(new Error('缺少表情 ID'));
    var id = item.idStr;
    if (fileCache.has(id)) {
      var hit = fileCache.get(id);
      fileCache.delete(id);
      fileCache.set(id, hit);
      return Promise.resolve(hit);
    }
    if (filePromiseCache.has(id)) return filePromiseCache.get(id);
    var p = fetchItemBlob(item).then(function (blob) {
      var name = fileNameForItem(item, blob);
      var type = blob.type || mimeFromExt(fileExtFromUrl(item.primaryUrl) || fileExtFromUrl(name));
      var file;
      try { file = new File([blob], name, { type: type }); }
      catch (e) { file = blob; }
      fileCache.set(id, file);
      while (fileCache.size > FILE_CACHE_MAX) {
        var oldest = fileCache.keys().next().value;
        fileCache.delete(oldest);
      }
      return file;
    });
    filePromiseCache.set(id, p);
    function settle() { if (filePromiseCache.get(id) === p) filePromiseCache.delete(id); }
    p.then(settle, settle);
    return p;
  }

  function getSelectedItemsOrdered() {
    var out = [];
    for (var i = 0; i < state.items.length; i++) {
      if (state.selected.has(state.items[i].idStr)) out.push(state.items[i]);
    }
    return out;
  }

  function findMountedById(id) {
    var found = null;
    mounted.forEach(function (co) {
      if (!found && co.id === id) found = co;
    });
    return found;
  }

  function cachedFilesFor(items) {
    var files = [];
    for (var i = 0; i < items.length; i++) {
      var f = fileCache.get(items[i].idStr);
      if (!f) return null;
      files.push(f);
    }
    return files;
  }

  function showLift(lp) {
    if (!lp || longPress !== lp) return;
    if (lp.cardId) {
      var co = findMountedById(lp.cardId);
      if (co && co.el) co.el.classList.add('lifting');
    }
    mounted.forEach(function (c) {
      if (c.el && c.id && lp.idSet.has(c.id)) c.el.classList.add('lifting');
    });
    if (els.dragHint) {
      els.dragHint.style.display = 'block';
      updateLiftHint();
    }
  }

  function updateLiftHint() {
    if (!longPress || !els.dragHint) return;
    var lp = longPress;
    var total = lp.items.length;
    var ready = 0;
    var failedCount = 0;
    for (var i = 0; i < total; i++) {
      var id = lp.items[i].idStr;
      if (fileCache.has(id)) ready++;
      else if (lp.errors && lp.errors[id]) failedCount++;
    }
    var text;
    if (total > MAX_DRAG_FILES) {
      text = '选中 ' + total + ' 张，超过拖出上限 ' + MAX_DRAG_FILES + ' 张 · 请用「下载选中」';
    } else if (ready >= total) {
      text = total > 1 ? ('按住拖动到其他应用 · ' + total + ' 张') : '按住拖动到其他应用或桌面';
    } else if (failedCount) {
      text = '文件准备中 ' + ready + '/' + total + ' · ' + failedCount + ' 张失败，可松开重试';
    } else {
      text = '正在准备文件 ' + ready + '/' + total + '…';
    }
    els.dragHint.textContent = text;
    els.dragHint.style.display = 'block';
    var x = lp.x + 16;
    var y = lp.y + 18;
    var vw = window.innerWidth || document.documentElement.clientWidth || 1024;
    var vh = window.innerHeight || document.documentElement.clientHeight || 768;
    var w = els.dragHint.offsetWidth || 160;
    var h = els.dragHint.offsetHeight || 30;
    if (x + w > vw - 8) x = vw - w - 8;
    if (x < 8) x = 8;
    if (y + h > vh - 8) y = lp.y - h - 14;
    if (y < 8) y = 8;
    els.dragHint.style.left = Math.round(x) + 'px';
    els.dragHint.style.top = Math.round(y) + 'px';
  }

  function cleanupLongPress() {
    if (!longPress) return;
    var lp = longPress;
    if (lp.timer) clearTimeout(lp.timer);
    if (lp.cancelTimer) clearTimeout(lp.cancelTimer);
    mounted.forEach(function (co) {
      if (co.el) co.el.classList.remove('lifting');
    });
    if (els.dragHint) els.dragHint.style.display = 'none';
    longPress = null;
  }

  function prepareDragFiles(items) {
    var lp = longPress;
    if (!lp) return;
    if (!lp.errors) lp.errors = {};
    if (items.length > MAX_DRAG_FILES) {
      if (lp.ready) updateLiftHint();
      return;
    }
    for (var i = 0; i < items.length; i++) {
      (function (item) {
        if (fileCache.has(item.idStr)) return;
        getItemFile(item).then(function () {
          if (longPress === lp && lp.ready) updateLiftHint();
        }, function (err) {
          lp.errors[item.idStr] = (err && err.message) ? err.message : String(err);
          if (longPress === lp && lp.ready) updateLiftHint();
        });
      })(items[i]);
    }
    if (longPress === lp && lp.ready) updateLiftHint();
  }

  function schedulePrefetchSelected() {
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(function () {
      prefetchTimer = 0;
      if (!state.open || state.deleting || state.loading || state.downloading) return;
      if (state.selected.size < 1 || state.selected.size > 24) return;
      getSelectedItemsOrdered().forEach(function (it) {
        if (fileCache.has(it.idStr) || filePromiseCache.has(it.idStr)) return;
        getItemFile(it).catch(function () {});
      });
    }, 350);
  }

  function removeDragGhost() {
    if (!dragGhost) return;
    if (dragGhost.timer) clearTimeout(dragGhost.timer);
    if (dragGhost.el && dragGhost.el.parentNode) dragGhost.el.parentNode.removeChild(dragGhost.el);
    dragGhost = null;
  }

  function buildDragGhost(items) {
    removeDragGhost();
    try {
      var wrap = document.createElement('div');
      wrap.setAttribute('data-dq-drag-ghost', '1');
      wrap.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:104px;height:104px;pointer-events:none;z-index:2147483646;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;';
      var card = document.createElement('div');
      card.style.cssText = 'position:relative;width:96px;height:96px;border-radius:18px;background:#11131a;border:1px solid rgba(255,255,255,.22);box-shadow:0 18px 44px rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;overflow:hidden;';
      var img = document.createElement('img');
      img.src = (items[0] && items[0].primaryUrl) || '';
      img.draggable = false;
      img.style.cssText = 'max-width:82px;max-height:82px;object-fit:contain;display:block;pointer-events:none;';
      img.onerror = function () { img.style.display = 'none'; };
      card.appendChild(img);
      wrap.appendChild(card);
      if (items.length > 1) {
        var badge = document.createElement('div');
        badge.textContent = items.length + ' 张';
        badge.style.cssText = 'position:absolute;right:-6px;top:-6px;padding:3px 8px;border-radius:999px;background:#ff3b5c;color:#fff;font-size:12px;font-weight:700;line-height:1.35;box-shadow:0 4px 12px rgba(0,0,0,.4);white-space:nowrap;';
        wrap.appendChild(badge);
      }
      (document.body || document.documentElement).appendChild(wrap);
      dragGhost = { el: wrap, timer: setTimeout(function () { removeDragGhost(); }, 15000) };
      return wrap;
    } catch (e) {
      return null;
    }
  }

  function onGridDragStart(e) {
    var card = e.target && e.target.closest ? e.target.closest('.card') : null;
    if (!card) return;
    if (state.deleting || state.loading || state.downloading) {
      e.preventDefault();
      cleanupLongPress();
      return;
    }
    var lp = longPress;
    if (!lp || !lp.ready) {
      e.preventDefault();
      cleanupLongPress();
      return;
    }
    if (lp.items.length > MAX_DRAG_FILES) {
      e.preventDefault();
      toast('一次最多拖出 ' + MAX_DRAG_FILES + ' 张，已选 ' + lp.items.length + ' 张，请改用「下载选中」', 'error', 4200);
      suppressClickUntil = performance.now() + 180;
      if (drag && !drag.active) drag.blocked = true;
      cleanupLongPress();
      return;
    }
    var files = cachedFilesFor(lp.items);
    if (!files) {
      e.preventDefault();
      var cached = 0;
      var failCount = 0;
      var firstErr = '';
      lp.items.forEach(function (it) {
        if (fileCache.has(it.idStr)) cached++;
        else if (lp.errors && lp.errors[it.idStr]) {
          failCount++;
          if (!firstErr) firstErr = lp.errors[it.idStr];
        }
      });
      if (failCount) toast('有 ' + failCount + ' 张文件获取失败' + (firstErr ? '：' + firstErr : '') + '，请松开后再试', 'error', 4200);
      else toast('文件准备中 ' + cached + '/' + lp.items.length + '，请稍候再按住拖动', null, 2600);
      suppressClickUntil = performance.now() + 180;
      if (drag && !drag.active) drag.blocked = true;
      cleanupLongPress();
      return;
    }
    try {
      var dt = e.dataTransfer;
      if (!dt || !dt.items || !dt.items.add) throw new Error('当前环境不支持文件拖拽');
      dt.effectAllowed = 'copy';
      for (var i = 0; i < files.length; i++) dt.items.add(files[i]);
      var ghostEl = buildDragGhost(lp.items);
      if (ghostEl && dt.setDragImage) {
        try { dt.setDragImage(ghostEl, 48, 48); } catch (errGhost) {}
      }
      lp.nativeStarted = true;
      if (lp.cancelTimer) clearTimeout(lp.cancelTimer);
      var lpDone = lp;
      lp.cancelTimer = setTimeout(function () {
        if (longPress === lpDone && lpDone.nativeStarted) {
          removeDragGhost();
          cleanupLongPress();
          if (drag) cleanupDrag();
        }
      }, 20000);
    } catch (err) {
      e.preventDefault();
      removeDragGhost();
      toast('无法开始拖拽：' + ((err && err.message) ? err.message : String(err)), 'error');
      suppressClickUntil = performance.now() + 180;
      if (drag && !drag.active) drag.blocked = true;
      cleanupLongPress();
    }
  }

  function onGridDragEnd(e) {
    if (!longPress && !dragGhost) return;
    var lp = longPress;
    var wasNative = !!(lp && lp.nativeStarted);
    removeDragGhost();
    cleanupLongPress();
    if (wasNative) {
      suppressClickUntil = performance.now() + 200;
      cleanupDrag();
    }
  }

  function isAbortError(err) {
    if (!err) return false;
    return err.name === 'AbortError' || /abort/i.test(String(err.message || ''));
  }

  function pickerFileTypes() {
    return [{
      description: '表情图片',
      accept: {
        'image/webp': ['.webp'],
        'image/gif': ['.gif'],
        'image/png': ['.png'],
        'image/jpeg': ['.jpg', '.jpeg'],
        'image/avif': ['.avif'],
        'image/svg+xml': ['.svg']
      }
    }];
  }

  function triggerAnchorDownload(blob, fileName) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName || 'emoji';
    a.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
    (document.body || document.documentElement).appendChild(a);
    try { a.click(); } catch (e) {}
    setTimeout(function () {
      try { if (a.parentNode) a.parentNode.removeChild(a); } catch (e) {}
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, 5000);
  }

  function beginDownload(d) {
    state.downloading = true;
    currentDownload = d;
    if (els.stopBtn) {
      els.stopBtn.disabled = false;
      els.stopBtn.textContent = '停止';
    }
    updateProgressUI(d, d.label);
    updateSelectionUI();
  }

  function endDownload(d) {
    if (currentDownload === d) {
      state.downloading = false;
      currentDownload = null;
    }
    updateSelectionUI();
  }

  async function downloadOne(item) {
    if (!item) return;
    if (state.deleting || state.loading || state.downloading) {
      toast('当前有任务进行中，请稍候', 'error');
      return;
    }
    var fmt = dlFormat;
    var d = { stop: false, total: 1, done: 0, ok: 0, fail: 0, failed: [], label: fmt === 'webp' ? '正在下载' : '正在转换并下载' };
    beginDownload(d);
    try {
      var pickerPromise = null;
      if (fmt === 'webp') pickerPromise = tryShowSavePicker(fileNameForItem(item, null));
      var prepared = await prepareDownloadFile(item, fmt);
      if (d.stop) return;
      var file = prepared.file;
      if (!pickerPromise) {
        pickerPromise = tryShowSavePicker(file.name || fileNameForItem(item, null));
      }
      var handle = null;
      if (pickerPromise) {
        try {
          handle = await pickerPromise;
        } catch (err) {
          if (isAbortError(err)) return;
          handle = null;
        }
      }
      if (d.stop) return;
      if (handle) {
        var w = await handle.createWritable();
        await w.write(file);
        await w.close();
        d.done = 1;
        d.ok = 1;
        updateProgressUI(d, d.label);
        var note = prepared.fallback ? '，转换失败，已保存原 WebP' : '';
        toast('已保存：' + (handle.name || file.name) + '（' + formatBytes(file.size) + note + '）', prepared.fallback ? 'error' : 'success', prepared.fallback ? 4200 : 3600);
      } else {
        var name = file.name || fileNameForItem(item, null);
        triggerAnchorDownload(file, name);
        d.done = 1;
        d.ok = 1;
        updateProgressUI(d, d.label);
        toast('已交给浏览器下载：' + name + (prepared.fallback ? '（转换失败，已保存原 WebP）' : ''), prepared.fallback ? 'error' : 'success', 4000);
      }
    } catch (err) {
      d.fail = 1;
      toast('下载失败：' + ((err && err.message) ? err.message : String(err)), 'error', 4200);
    } finally {
      endDownload(d);
    }
  }

  async function downloadSelected() {
    if (state.deleting || state.loading || state.downloading) {
      toast('当前有任务进行中，请稍候', 'error');
      return;
    }
    var list = getSelectedItemsOrdered();
    if (!list.length) {
      toast('请先勾选要下载的表情', 'error');
      return;
    }
    if (list.length === 1) return downloadOne(list[0]);
    var fmt = dlFormat;
    var fmtNote = fmt === 'webp' ? '' : '（' + formatLabel(fmt) + '）';
    var dirPromise = null;
    if (typeof window.showDirectoryPicker === 'function') {
      try {
        dirPromise = window.showDirectoryPicker({ mode: 'readwrite' });
      } catch (e) { dirPromise = null; }
    }
    var d = { stop: false, total: list.length, done: 0, ok: 0, fail: 0, failed: [], label: fmt === 'webp' ? '正在下载' : '正在转换并下载' };
    beginDownload(d);
    var fallbackCount = 0;
    try {
      var dirHandle = null;
      if (dirPromise) {
        try {
          dirHandle = await dirPromise;
        } catch (err) {
          if (isAbortError(err)) return;
          dirHandle = null;
        }
      }
      if (dirHandle) {
        for (var i = 0; i < list.length; i++) {
          if (d.stop) break;
          var it = list[i];
          try {
            var prepared = await prepareDownloadFile(it, fmt);
            if (d.stop) break;
            if (prepared.fallback) fallbackCount++;
            var file = prepared.file;
            var fh = await dirHandle.getFileHandle(file.name, { create: true });
            var w = await fh.createWritable();
            await w.write(file);
            await w.close();
            d.ok++;
          } catch (err) {
            d.fail++;
            var msg = (err && err.message) ? err.message : String(err);
            d.failed.push({ id: it.idStr, msg: msg });
            console.error('[DouyinEmojiManager] download failed:', it.idStr, msg);
          }
          d.done++;
          updateProgressUI(d, d.label);
          await sleep(0);
        }
        var dirName = dirHandle.name ? '「' + dirHandle.name + '」' : '';
        var fbNote = fallbackCount ? '，其中 ' + fallbackCount + ' 张转换失败已保存原 WebP' : '';
        if (d.stop && d.done < d.total) {
          toast('已停止：保存 ' + d.ok + ' 张' + fmtNote + '，失败 ' + d.fail + ' 张，未处理 ' + (d.total - d.done) + ' 张' + fbNote, 'error', 5200);
        } else if (d.fail) {
          toast('已保存 ' + d.ok + ' 张' + fmtNote + '，失败 ' + d.fail + ' 张：' + d.failed[0].msg + fbNote, 'error', 5600);
        } else {
          toast('已保存 ' + d.ok + ' 张' + fmtNote + '到文件夹' + dirName + fbNote, fallbackCount ? null : 'success', 4200);
        }
      } else {
        for (var j = 0; j < list.length; j++) {
          if (d.stop) break;
          try {
            var prepared2 = await prepareDownloadFile(list[j], fmt);
            if (d.stop) break;
            if (prepared2.fallback) fallbackCount++;
            var file2 = prepared2.file;
            triggerAnchorDownload(file2, file2.name || fileNameForItem(list[j], file2));
            d.ok++;
          } catch (err2) {
            d.fail++;
            var msg2 = (err2 && err2.message) ? err2.message : String(err2);
            d.failed.push({ id: list[j].idStr, msg: msg2 });
          }
          d.done++;
          updateProgressUI(d, d.label);
          if (j < list.length - 1 && !d.stop) await sleep(160);
        }
        var fbNote2 = fallbackCount ? '，其中 ' + fallbackCount + ' 张转换失败已保存原 WebP' : '';
        if (d.stop && d.done < d.total) {
          toast('已停止：交给浏览器下载 ' + d.ok + ' 张' + fmtNote + '，未处理 ' + (d.total - d.done) + ' 张' + fbNote2, 'error', 5200);
        } else if (d.fail) {
          toast('已交给浏览器下载 ' + d.ok + ' 张' + fmtNote + '，失败 ' + d.fail + ' 张：' + d.failed[0].msg + fbNote2, 'error', 5600);
        } else {
          toast('已交给浏览器下载 ' + d.ok + ' 张' + fmtNote + fbNote2 + '（如被拦截请允许多文件下载）', 'success', 4600);
        }
      }
    } finally {
      endDownload(d);
    }
  }

  // ---------------------------------------------------------------------------
  // Lightbox
  // ---------------------------------------------------------------------------

  function openLightbox(id) {
    var item = findItem(id);
    if (!item) return;
    state.lightboxId = id;
    els.lbImg.dataset.step = '0';
    els.lbImg.src = item.primaryUrl;
    els.lbImg.onerror = function () {
      var step = parseInt(els.lbImg.dataset.step || '0', 10) + 1;
      if (step < item.urls.length) {
        els.lbImg.dataset.step = String(step);
        els.lbImg.src = item.urls[step];
      }
    };
    var idx = indexOfItem(id);
    var meta = '#' + idx;
    if (item.width && item.height) meta += ' · ' + item.width + ' × ' + item.height;
    els.lbMeta.textContent = meta;
    els.lbId.textContent = item.idStr;
    syncLightboxToggle();
    syncLightboxArrows();
    els.lightbox.classList.remove('hidden');
  }

  function getLightboxOrder() {
    if (state.visible.length) return state.visible.map(function (e) { return e.it; });
    return state.items;
  }

  function syncLightboxArrows() {
    if (!els.lbPrev || !state.lightboxId) return;
    var arr = getLightboxOrder();
    var pos = -1;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].idStr === state.lightboxId) { pos = i; break; }
    }
    if (pos === -1) {
      arr = state.items;
      for (var j = 0; j < arr.length; j++) {
        if (arr[j].idStr === state.lightboxId) { pos = j; break; }
      }
    }
    els.lbPrev.disabled = pos <= 0;
    els.lbNext.disabled = pos === -1 || pos >= arr.length - 1;
  }

  function stepLightbox(dir) {
    if (!state.lightboxId || !els.lightbox || els.lightbox.classList.contains('hidden')) return;
    var arr = getLightboxOrder();
    var pos = -1;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].idStr === state.lightboxId) { pos = i; break; }
    }
    if (pos === -1) {
      arr = state.items;
      for (var j = 0; j < arr.length; j++) {
        if (arr[j].idStr === state.lightboxId) { pos = j; break; }
      }
    }
    var next = pos + dir;
    if (pos === -1 || next < 0 || next >= arr.length) return;
    openLightbox(arr[next].idStr);
  }

  function closeLightbox() {
    state.lightboxId = null;
    if (els.lightbox) els.lightbox.classList.add('hidden');
    if (els.lbImg) els.lbImg.removeAttribute('src');
  }

  function syncLightboxToggle() {
    if (!state.lightboxId) return;
    var isSel = state.selected.has(state.lightboxId);
    els.lbToggle.textContent = isSel ? '取消选择' : '选择';
    els.lbToggle.classList.toggle('primary', !isSel);
  }

  function toggleLightboxSelection() {
    if (!state.lightboxId) return;
    setSelected(state.lightboxId, !state.selected.has(state.lightboxId));
    updateSelectionUI();
    schedulePrefetchSelected();
  }

  function copyLightboxId() {
    if (!state.lightboxId) return;
    var id = state.lightboxId;
    copyText(id).then(function (ok) {
      toast(ok ? '已复制 ID：' + id : '复制失败，请手动选择复制', ok ? 'success' : 'error');
    });
  }

  // ---------------------------------------------------------------------------
  // Delete flow (ack + server list verification)
  // ---------------------------------------------------------------------------

  function showDeleteSelectedDialog() {
    if (state.deleting || state.downloading || state.loading) return;
    var list = state.items.filter(function (it) { return state.selected.has(it.idStr); });
    if (!list.length) {
      toast('请先勾选要删除的表情', 'error');
      return;
    }
    showDeleteDialog(list, false);
  }

  function showDeleteDialog(list, single) {
    if (!list.length) return;
    dialogConfirmAction = function () {
      closeDialog();
      if (single) closeLightbox();
      runDelete(list);
    };
    els.dialogTitle.textContent = single ? '删除这个表情？' : '删除选中的 ' + list.length + ' 个表情？';
    els.dialogDesc.innerHTML = '删除后会从你的抖音收藏表情中移除' +
      (single ? '这张表情' : '这 <b>' + list.length + '</b> 张表情') +
      '，并立即生效，删除后无法恢复。删除完成后会自动重新拉取列表核对结果。';
    els.dialogThumbs.innerHTML = '';
    var maxThumbs = 16;
    list.slice(0, maxThumbs).forEach(function (it) {
      var d = document.createElement('div');
      d.className = 'thumb';
      var img = document.createElement('img');
      img.src = it.primaryUrl;
      img.alt = '';
      img.loading = 'lazy';
      d.appendChild(img);
      els.dialogThumbs.appendChild(d);
    });
    if (list.length > maxThumbs) {
      var more = document.createElement('div');
      more.className = 'thumb more';
      more.textContent = '+' + (list.length - maxThumbs);
      els.dialogThumbs.appendChild(more);
    }
    els.dialogOk.textContent = single ? '确认删除' : '确认删除 ' + list.length + ' 个';
    els.dialogOk.disabled = false;
    els.dialogCancel.disabled = false;
    els.dialog.classList.remove('hidden');
  }

  function closeDialog() {
    if (!els.dialog) return;
    els.dialog.classList.add('hidden');
    dialogConfirmAction = null;
  }

  function updateProgressUI(d, label) {
    if (!els.prog) return;
    var pct = d.total ? Math.round((d.done / d.total) * 100) : 0;
    els.progText.textContent = (label || '正在删除') + ' ' + d.done + ' / ' + d.total + (d.fail ? '（失败 ' + d.fail + '）' : '');
    els.progFill.style.width = pct + '%';
  }

  function markMountedRemoving(id) {
    mounted.forEach(function (co) {
      if (co.id === id) co.el.classList.add('removing');
    });
  }

  async function runDelete(list) {
    if (state.deleting || state.downloading || state.loading || !list.length) return;
    state.deleting = true;
    var d = { stop: false, total: list.length, done: 0, ok: 0, fail: 0, failed: [], verified: false };
    currentDelete = d;
    els.stopBtn.disabled = false;
    els.stopBtn.textContent = '停止';
    updateProgressUI(d);
    updateSelectionUI();

    var failMap = {};
    for (var i = 0; i < list.length; i++) {
      if (d.stop) break;
      var item = list[i];
      try {
        await deleteOne(item);
        d.ok++;
        markMountedRemoving(item.idStr);
      } catch (err) {
        d.fail++;
        var msg = (err && err.message) ? err.message : String(err);
        failMap[item.idStr] = msg;
        d.failed.push({ id: item.idStr, msg: msg });
        console.error('[DouyinEmojiManager] delete failed:', item.idStr, msg);
        if (/登录|未登录|登录已失效|风控|blocked/i.test(msg)) d.stop = true;
      }
      d.done++;
      updateProgressUI(d);
      if (d.done < list.length && !d.stop) await sleep(70);
    }

    els.progText.textContent = '正在核对删除结果…';
    els.progFill.style.width = '100%';
    var scrollAnchor = captureScrollAnchor();
    var processed = list.slice(0, d.done);
    try {
      var fresh = await fetchAllStickers();
      d.verified = true;
      var freshSet = new Set(fresh.map(function (x) { return x.idStr; }));
      var okCount = 0;
      var finalFailed = [];
      processed.forEach(function (it) {
        var id = it.idStr;
        if (failMap[id]) finalFailed.push({ id: id, msg: failMap[id] });
        else if (freshSet.has(id)) finalFailed.push({ id: id, msg: '服务器未确认删除（刷新后仍存在）' });
        else okCount++;
      });
      d.ok = okCount;
      d.fail = finalFailed.length;
      d.failed = finalFailed;
      state.items = fresh;
      state.lastLoadedAt = Date.now();
      var keepSel = new Set();
      state.selected.forEach(function (id) { if (freshSet.has(id)) keepSel.add(id); });
      state.selected = keepSel;
      if (typeof fileCache !== 'undefined' && fileCache && typeof fileCache.forEach === 'function') {
        fileCache.forEach(function (_, id) { if (!freshSet.has(id)) fileCache.delete(id); });
      }
    } catch (verifyErr) {
      d.verified = false;
      console.error('[DouyinEmojiManager] verify failed:', verifyErr && verifyErr.message);
    }

    state.deleting = false;
    currentDelete = null;
    renderBody({ resetScroll: false, anchor: scrollAnchor });
    updateSelectionUI();

    var msg;
    var isErr = false;
    if (!d.verified) {
      isErr = true;
      msg = '删除请求已发送（返回成功 ' + d.ok + ' 个，失败 ' + d.fail + ' 个），但核对列表失败，请点刷新确认结果' +
        (d.failed.length ? '：' + d.failed[0].msg : '');
    } else if (d.stop && d.done < d.total) {
      isErr = true;
      msg = '已停止：确认删除 ' + d.ok + ' 个，失败 ' + d.fail + ' 个，未处理 ' + (d.total - d.done) + ' 个';
    } else if (d.fail) {
      isErr = true;
      msg = '确认删除 ' + d.ok + ' 个，失败 ' + d.fail + ' 个：' + d.failed[0].msg;
    } else {
      msg = '已删除 ' + d.ok + ' 个表情（已核对生效）';
    }
    toast(msg, isErr ? 'error' : 'success', isErr ? 6000 : 3200);
  }

  // ---------------------------------------------------------------------------
  // Debug / test hook
  // ---------------------------------------------------------------------------

  window.__dqEmojiManager = {
    open: openManager,
    close: closeManager,
    refresh: loadItems,
    getState: function () {
      return {
        open: state.open,
        loading: state.loading,
        loadError: state.loadError,
        total: state.items.length,
        visible: state.visible.length,
        selected: state.selected.size,
        filter: state.filter,
        deleting: state.deleting,
        downloading: state.downloading,
        mounted: mounted.size,
        pool: pool.length
      };
    },
    _metrics: function () {
      var L = state.layout || {};
      return {
        domCards: els.canvas ? els.canvas.querySelectorAll('.card').length : 0,
        mounted: mounted.size,
        pool: pool.length,
        cols: L.cols || 0,
        cardW: L.cardW || 0,
        rows: L.rows || 0,
        totalHeight: L.totalHeight || 0,
        scrollTop: els.body ? els.body.scrollTop : 0,
        scrollHeight: els.body ? els.body.scrollHeight : 0,
        visible: state.visible.length
      };
    },
    _apiRequest: apiRequest,
    _bridgeRequest: bridgeRequest,
    _fetchAllStickers: fetchAllStickers,
    _deleteOne: deleteOne,
    _getItemFile: getItemFile,
    _prepareDownloadFile: prepareDownloadFile,
    _filesCached: function () { return fileCache.size; },
    _fabInfo: function () {
      if (!els.fab) return null;
      var r = els.fab.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), shown: els.fab.classList.contains('show') };
    },
    _debugLoadDemo: function () {
      var demo = [];
      for (var i = 0; i < 12; i++) {
        var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="hsl(' + (i * 30) + ',70%,55%)"/><text x="60" y="72" font-size="38" text-anchor="middle" fill="#fff">' + (i + 1) + '</text></svg>';
        demo.push({
          id_str: '74123456789012345' + String(10 + i),
          animate_url: { uri: 'demo-uri-' + i, url_list: ['data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)] },
          width: 120,
          height: 120
        });
      }
      state.items = [];
      demo.forEach(function (raw) { var it = normalizeSticker(raw); if (it) state.items.push(it); });
      state.selected = new Set();
      state.filter = '';
      state.loading = false;
      state.loadError = '';
      state.lastLoadedAt = Date.now();
      recomputeVisible();
      renderBody({ resetScroll: true });
      updateSelectionUI();
      return state.items.length;
    }
  };

  // Boot: mount entry button once DOM is ready
  function boot() {
    ensureUI();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
