// SPDX-License-Identifier: MIT
// ==UserScript==
// @name         Douyin Likes & Favorites Local Archive (Read-Only)
// @version      1.1.0
// @description  Passively captures Douyin likes and collections into local IndexedDB with offline search, filter, sort, and JSON/CSV export (strictly read-only, unified dock integration)
// @match        *://*.douyin.com/*
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (window.__DWD_FAV_ARCHIVE_LOADED__) return;
  window.__DWD_FAV_ARCHIVE_LOADED__ = true;

  var DB_NAME = 'dwd_favorites_archive_v1';
  var STORE_NAME = 'items';
  var dbPromise = null;
  var host = null;
  var shadow = null;
  var panelOpen = false;
  var cachedItems = [];
  var filterSource = 'all';
  var sortMode = 'capturedAt';
  var searchQuery = '';

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!window.indexedDB) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          var store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('source', 'source', { unique: false });
          store.createIndex('capturedAt', 'capturedAt', { unique: false });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB open failed')); };
    });
    return dbPromise;
  }

  function classifyEndpoint(url) {
    if (typeof url !== 'string') return '';
    if (url.indexOf('/aweme/v1/web/aweme/favorite/') >= 0) return 'like';
    if (
      url.indexOf('/aweme/v1/web/aweme/listcollection/') >= 0 ||
      url.indexOf('/aweme/v1/web/aweme/collect/') >= 0 ||
      url.indexOf('/aweme/v1/web/collects/video/list/') >= 0
    ) return 'collect';
    return '';
  }

  function upsertItems(source, items) {
    if (!source || !Array.isArray(items) || !items.length) return Promise.resolve(0);
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_NAME, 'readwrite');
        var store = tx.objectStore(STORE_NAME);
        var saved = 0;
        items.forEach(function (it) {
          if (!it || !it.id) return;
          var rec = {
            id: String(it.id),
            source: source,
            type: it.type || 'video',
            title: String(it.title || ''),
            author: String((it.author && it.author.nickname) || ''),
            authorUid: String((it.author && it.author.uid) || ''),
            cover: String(it.cover || ''),
            musicTitle: String((it.music && it.music.title) || ''),
            url: 'https://www.douyin.com/video/' + String(it.id),
            createTime: Number(it.createTime || 0) || 0,
            capturedAt: Number(it.capturedAt || Date.now()) || Date.now()
          };
          store.put(rec);
          saved++;
        });
        tx.oncomplete = function () { resolve(saved); };
        tx.onerror = function () { reject(tx.error || new Error('IndexedDB write failed')); };
      });
    }).catch(function () { return 0; });
  }

  function loadAllItems() {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_NAME, 'readonly');
        var req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = function () { resolve(Array.isArray(req.result) ? req.result : []); };
        req.onerror = function () { reject(req.error || new Error('IndexedDB read failed')); };
      });
    }).catch(function () { return []; });
  }

  function clearAllItems() {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error('IndexedDB clear failed')); };
      });
    });
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v).replace(/\r?\n/g, ' ');
    if (/[",]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCsv(rows) {
    var head = ['id', 'source', 'type', 'title', 'author', 'musicTitle', 'url', 'createTime', 'capturedAt'].join(',');
    var lines = rows.map(function (r) {
      return [
        csvCell(r.id),
        csvCell(r.source),
        csvCell(r.type),
        csvCell(r.title),
        csvCell(r.author),
        csvCell(r.musicTitle),
        csvCell(r.url),
        csvCell(r.createTime),
        csvCell(r.capturedAt)
      ].join(',');
    });
    return '\uFEFF' + [head].concat(lines).join('\r\n');
  }

  function triggerDownload(content, filename, mime) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function filterAndSort(items) {
    var q = searchQuery.trim().toLowerCase();
    var out = items.filter(function (it) {
      if (filterSource !== 'all' && it.source !== filterSource) return false;
      if (!q) return true;
      return (it.title && it.title.toLowerCase().indexOf(q) >= 0) ||
        (it.author && it.author.toLowerCase().indexOf(q) >= 0) ||
        (it.id && it.id.indexOf(q) >= 0);
    });
    out.sort(function (a, b) {
      if (sortMode === 'createTime') return (b.createTime || 0) - (a.createTime || 0);
      return (b.capturedAt || 0) - (a.capturedAt || 0);
    });
    return out;
  }

  function formatDate(tsSecOrMs) {
    if (!tsSecOrMs) return '-';
    var ms = tsSecOrMs > 1e12 ? tsSecOrMs : tsSecOrMs * 1000;
    try {
      var d = new Date(ms);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    } catch (e) { return '-'; }
  }

  function renderList() {
    if (!shadow) return;
    var listEl = shadow.getElementById('dwd-fav-list');
    var countEl = shadow.getElementById('dwd-fav-count');
    if (!listEl || !countEl) return;
    var filtered = filterAndSort(cachedItems);
    countEl.textContent = '已归档 ' + cachedItems.length + ' 条（当前显示 ' + filtered.length + ' 条）';
    listEl.innerHTML = '';
    if (!filtered.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = cachedItems.length
        ? '没有匹配的归档记录。'
        : '暂无归档记录。请打开「我的 → 喜欢 / 收藏」页面并滚动浏览，脚本将自动被动采集（只读，不主动发请求）。';
      listEl.appendChild(empty);
      return;
    }
    var frag = document.createDocumentFragment();
    var cap = Math.min(filtered.length, 300);
    for (var i = 0; i < cap; i++) {
      var it = filtered[i];
      var row = document.createElement('a');
      row.className = 'item';
      row.href = it.url;
      row.target = '_self';
      var meta = document.createElement('div');
      meta.className = 'item-title';
      meta.textContent = it.title || ('作品 ' + it.id);
      var sub = document.createElement('div');
      sub.className = 'item-sub';
      sub.textContent = (it.source === 'like' ? '[喜欢] ' : '[收藏] ') +
        (it.author || '未知作者') + ' · 发布 ' + formatDate(it.createTime);
      row.appendChild(meta);
      row.appendChild(sub);
      frag.appendChild(row);
    }
    if (filtered.length > cap) {
      var more = document.createElement('div');
      more.className = 'empty';
      more.textContent = '仅展示前 ' + cap + ' 条，可使用搜索筛选或导出完整 JSON/CSV。';
      frag.appendChild(more);
    }
    listEl.appendChild(frag);
  }

  function refreshView() {
    loadAllItems().then(function (rows) {
      cachedItems = rows;
      renderList();
      if (window.__DWD_DOCK__) {
        var badge = rows.length > 99 ? '99+' : (rows.length ? String(rows.length) : '');
        window.__DWD_DOCK__.update('archive', {
          badge: badge,
          tip: rows.length ? ('喜欢/收藏归档库（已存 ' + rows.length + ' 条）') : '喜欢/收藏本地归档库（只读）'
        });
      }
    });
  }

  function closeDrawer() {
    panelOpen = false;
    if (shadow) {
      var drawer = shadow.getElementById('dwd-fav-drawer');
      if (drawer) drawer.classList.remove('open');
    }
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('archive', false);
  }

  function toggleDrawer() {
    if (!shadow) return;
    var drawer = shadow.getElementById('dwd-fav-drawer');
    if (!drawer) return;
    if (panelOpen) {
      closeDrawer();
      return;
    }
    try { window.dispatchEvent(new CustomEvent('dwd-popup-open', { detail: { id: 'favorites-archive' } })); } catch (err) {}
    panelOpen = true;
    drawer.classList.add('open');
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('archive', true);
    refreshView();
  }

  function mountUi() {
    if (host || !document.body) return;
    host = document.createElement('div');
    host.id = 'dwd-fav-archive-host';
    host.style.cssText = 'position:fixed;right:var(--dwd-panel-right,58px);bottom:76px;z-index:2147483647;pointer-events:none;transition:right var(--dwd-float-duration,200ms) var(--dwd-float-ease,ease);';
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = [
      '<style>',
      '*{box-sizing:border-box;font-family:"Segoe UI Variable","Microsoft YaHei UI",system-ui,-apple-system,sans-serif;}',
      '.drawer{width:380px;max-width:calc(100vw - 84px);height:500px;max-height:calc(100vh - 136px);',
      'display:none;flex-direction:column;background:rgba(22,24,35,.95);color:#f2f4fb;border:1px solid rgba(255,255,255,.12);',
      'border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.58),inset 0 1px 0 rgba(255,255,255,.08);overflow:hidden;',
      'backdrop-filter:blur(20px) saturate(160%);-webkit-backdrop-filter:blur(20px) saturate(160%);pointer-events:auto;}',
      '.drawer.open{display:flex;}',
      '.head{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid rgba(255,255,255,.09);}',
      '.title{font-size:14px;font-weight:600;}',
      '.close{background:none;border:none;color:#aeb4c9;font-size:18px;cursor:pointer;padding:2px 6px;border-radius:6px;}',
      '.close:hover{background:rgba(255,255,255,.08);color:#fff;}',
      '.bar{display:flex;gap:6px;padding:10px 14px;border-bottom:1px solid rgba(255,255,255,.08);flex-wrap:wrap;}',
      'input.search,select{background:rgba(255,255,255,.07);color:#f2f4fb;border:1px solid rgba(255,255,255,.13);border-radius:8px;padding:5px 8px;font-size:12px;outline:none;}',
      'input.search:focus,select:focus{border-color:#fe2c55;}',
      'select option{background:#181a26;color:#f2f4fb;}',
      'input.search{flex:1 1 150px;min-width:110px;}',
      '.meta{display:flex;align-items:center;justify-content:space-between;padding:6px 14px;font-size:11px;color:#9ea5bd;}',
      '.list{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:6px 14px 12px;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.18) transparent;}',
      '.item{display:block;padding:8px 10px;border-radius:9px;text-decoration:none;color:inherit;border:1px solid transparent;margin-bottom:6px;background:rgba(255,255,255,.04);transition:background-color .14s,border-color .14s;}',
      '.item:hover{background:rgba(255,255,255,.09);border-color:rgba(254,44,85,.42);}',
      '.item-title{font-size:12px;color:#f3f5fc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.item-sub{font-size:11px;color:#9aa1b8;margin-top:3px;}',
      '.empty{padding:24px 12px;text-align:center;color:#98a0b8;font-size:12px;line-height:1.6;}',
      '.foot{display:flex;gap:8px;padding:10px 14px;border-top:1px solid rgba(255,255,255,.09);}',
      '.btn{flex:1;padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.13);background:rgba(255,255,255,.07);color:#eef0f8;font-size:12px;cursor:pointer;transition:background-color .14s,border-color .14s;}',
      '.btn:hover{background:rgba(254,44,85,.22);border-color:#fe2c55;}',
      '.btn-danger{flex:0 0 auto;color:#ff9ba8;}',
      '</style>',
      '<div id="dwd-fav-drawer" class="drawer" role="dialog" aria-label="喜欢与收藏本地归档">',
      '  <div class="head"><span class="title">喜欢 / 收藏本地归档（只读）</span><button id="dwd-fav-close" class="close" type="button">×</button></div>',
      '  <div class="bar">',
      '    <input id="dwd-fav-q" class="search" type="search" placeholder="搜索文案 / 作者 / 作品 ID…">',
      '    <select id="dwd-fav-src"><option value="all">全部</option><option value="like">喜欢</option><option value="collect">收藏</option></select>',
      '    <select id="dwd-fav-sort"><option value="capturedAt">按采集时间</option><option value="createTime">按发布时间</option></select>',
      '  </div>',
      '  <div class="meta"><span id="dwd-fav-count">加载中…</span><span>仅本地只读，不修改账号</span></div>',
      '  <div id="dwd-fav-list" class="list"></div>',
      '  <div class="foot">',
      '    <button id="dwd-fav-json" class="btn" type="button">导出 JSON</button>',
      '    <button id="dwd-fav-csv" class="btn" type="button">导出 CSV</button>',
      '    <button id="dwd-fav-clear" class="btn btn-danger" type="button">清空本地</button>',
      '  </div>',
      '</div>'
    ].join('\n');
    document.body.appendChild(host);

    var drawer = shadow.getElementById('dwd-fav-drawer');
    var closeBtn = shadow.getElementById('dwd-fav-close');
    var qEl = shadow.getElementById('dwd-fav-q');
    var srcEl = shadow.getElementById('dwd-fav-src');
    var sortEl = shadow.getElementById('dwd-fav-sort');
    var jsonBtn = shadow.getElementById('dwd-fav-json');
    var csvBtn = shadow.getElementById('dwd-fav-csv');
    var clearBtn = shadow.getElementById('dwd-fav-clear');

    drawer.addEventListener('click', function (e) { e.stopPropagation(); });
    drawer.addEventListener('wheel', function (e) { e.stopPropagation(); }, { passive: true });
    qEl.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') e.stopPropagation();
    });

    if (window.__DWD_DOCK__) {
      var archiveSvg = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 3.5h9a1 1 0 0 1 1 1v12L10 13.2 4.5 16.5v-12a1 1 0 0 1 1-1Z"/></svg>';
      window.__DWD_DOCK__.register({
        id: 'archive',
        domId: 'dwd-fav-btn',
        group: 'global',
        order: 60,
        tip: '喜欢/收藏本地归档库（只读）',
        iconHtml: archiveSvg,
        onClick: toggleDrawer
      });
    }

    closeBtn.addEventListener('click', closeDrawer);
    qEl.addEventListener('input', function () { searchQuery = qEl.value || ''; renderList(); });
    srcEl.addEventListener('change', function () { filterSource = srcEl.value || 'all'; renderList(); });
    sortEl.addEventListener('change', function () { sortMode = sortEl.value || 'capturedAt'; renderList(); });
    jsonBtn.addEventListener('click', function () {
      var rows = filterAndSort(cachedItems);
      triggerDownload(JSON.stringify(rows, null, 2), 'douyin-archive-' + Date.now() + '.json', 'application/json;charset=utf-8');
    });
    csvBtn.addEventListener('click', function () {
      var rows = filterAndSort(cachedItems);
      triggerDownload(toCsv(rows), 'douyin-archive-' + Date.now() + '.csv', 'text/csv;charset=utf-8');
    });
    clearBtn.addEventListener('click', function () {
      if (!confirm('确认清空本地归档库？（仅清除本机 IndexedDB，不会取消任何抖音点赞或收藏）')) return;
      clearAllItems().then(refreshView);
    });

    document.addEventListener('click', function () {
      if (panelOpen) closeDrawer();
    });
    window.addEventListener('dwd-popup-open', function (ev) {
      var id = (ev && ev.detail && typeof ev.detail === 'object') ? ev.detail.id : (ev && ev.detail);
      if (id === 'favorites-archive') return;
      if (panelOpen) closeDrawer();
    });
    window.addEventListener('dwd-float-placement', function (ev) {
      var pl = ev && ev.detail && ev.detail.placement;
      if ((pl === 'modal' || pl === 'overlay') && panelOpen) closeDrawer();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && panelOpen) closeDrawer();
    });
    refreshView();
  }

  window.addEventListener('dwd-aweme-feed', function (ev) {
    if (!ev || !ev.detail) return;
    var src = classifyEndpoint(ev.detail.url);
    if (!src) return;
    upsertItems(src, ev.detail.items).then(function (n) {
      if (n > 0) refreshView();
    });
  });

  window.__DWD_FAV_ARCHIVE__ = {
    classifyEndpoint: classifyEndpoint,
    toCsv: toCsv,
    filterAndSort: filterAndSort
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountUi, { once: true });
  else mountUi();
})();
