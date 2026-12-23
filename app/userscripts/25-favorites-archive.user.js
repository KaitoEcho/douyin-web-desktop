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
      var ico = document.createElement('div');
      ico.className = 'empty-ico';
      ico.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 4h11a1.5 1.5 0 0 1 1.5 1.5V20l-7-4.2L5 20V5.5A1.5 1.5 0 0 1 6.5 4Z"/></svg>';
      var et = document.createElement('div');
      et.className = 'empty-title';
      var es = document.createElement('div');
      es.className = 'empty-desc';
      var cta = document.createElement('button');
      cta.type = 'button';
      cta.className = 'btn is-primary empty-cta';
      if (cachedItems.length) {
        et.textContent = '没有匹配的记录';
        es.textContent = '当前筛选条件未命中任何本地归档作品。';
        cta.textContent = '重置筛选';
        cta.addEventListener('click', function () {
          searchQuery = '';
          filterSource = 'all';
          var qInput = shadow.getElementById('dwd-fav-q');
          var sSel = shadow.getElementById('dwd-fav-src');
          if (qInput) qInput.value = '';
          if (sSel) sSel.value = 'all';
          renderList();
        });
      } else {
        et.textContent = '暂无本地归档';
        es.textContent = '前往「我的 → 喜欢 / 收藏」滚动浏览后将自动只读采集。';
        cta.textContent = '前往个人主页';
        cta.addEventListener('click', function () {
          closeDrawer();
          window.location.href = 'https://www.douyin.com/user/self';
        });
      }
      empty.appendChild(ico);
      empty.appendChild(et);
      empty.appendChild(es);
      empty.appendChild(cta);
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
      meta.title = meta.textContent;
      var sub = document.createElement('div');
      sub.className = 'item-sub';
      sub.textContent = (it.source === 'like' ? '喜欢' : '收藏') + ' · ' +
        (it.author || '未知作者') + ' · ' + formatDate(it.createTime);
      row.appendChild(meta);
      row.appendChild(sub);
      frag.appendChild(row);
    }
    if (filtered.length > cap) {
      var more = document.createElement('div');
      more.className = 'more-hint';
      more.textContent = '仅展示前 ' + cap + ' 条，可通过搜索筛选或导出完整文件。';
      frag.appendChild(more);
    }
    listEl.appendChild(frag);
  }

  function refreshView() {
    if (shadow) {
      var listEl = shadow.getElementById('dwd-fav-list');
      if (listEl && !cachedItems.length) {
        listEl.innerHTML = '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
      }
    }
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
      'display:none;flex-direction:column;background:var(--dwd-glass-panel,rgba(22,24,35,.95));color:#f3f4f7;border:1px solid var(--dwd-glass-border,rgba(255,255,255,.10));',
      'border-radius:14px;box-shadow:0 0 0 1px rgba(0,0,0,.28),0 16px 40px -8px rgba(0,0,0,.52);overflow:hidden;',
      'backdrop-filter:blur(20px) saturate(160%);-webkit-backdrop-filter:blur(20px) saturate(160%);pointer-events:auto;}',
      '.drawer.open{display:flex;}',
      '.head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px 10px;}',
      '.title{font-size:15px;font-weight:600;color:#f8f9fc;}',
      '.close{appearance:none;background:none;border:0;width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;color:#a9b0c2;cursor:pointer;padding:0;border-radius:8px;transition:background-color 140ms ease,color 140ms ease;}',
      '.close:hover{background:rgba(255,255,255,.09);color:#fff;}',
      '.close svg{width:15px;height:15px;display:block;}',
      '.bar{display:flex;gap:8px;padding:0 16px 10px;flex-wrap:wrap;}',
      'input.search,select{background:rgba(255,255,255,.06);color:#f3f4f7;border:0;border-radius:8px;min-height:34px;padding:6px 10px;font-size:13px;outline:none;transition:background-color 140ms ease,box-shadow 140ms ease;}',
      'input.search::placeholder{color:#8b92a6;}',
      'input.search:focus,select:focus{background:rgba(255,255,255,.09);box-shadow:0 0 0 1.5px var(--dwd-accent,#fe2c55);}',
      'select option{background:#181a26;color:#f3f4f7;}',
      'input.search{flex:1 1 150px;min-width:110px;}',
      '.meta{display:flex;align-items:center;justify-content:space-between;padding:0 16px 10px;font-size:12px;color:#8b92a6;font-variant-numeric:tabular-nums;}',
      '.list{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:4px 16px 14px;display:flex;flex-direction:column;gap:8px;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.16) transparent;}',
      '.item{display:block;padding:10px 12px;border-radius:8px;text-decoration:none;color:inherit;background:rgba(255,255,255,.04);transition:background-color 140ms ease;}',
      '.item:hover{background:rgba(255,255,255,.09);}',
      '.item-title{font-size:13px;line-height:1.45;color:#f3f4f7;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}',
      '.item-sub{font-size:12px;color:#8b92a6;margin-top:4px;font-variant-numeric:tabular-nums;}',
      '.empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px 16px;text-align:center;}',
      '.empty-ico{width:44px;height:44px;border-radius:999px;background:rgba(255,255,255,.06);color:#a9b0c2;display:inline-flex;align-items:center;justify-content:center;}',
      '.empty-ico svg{width:22px;height:22px;display:block;}',
      '.empty-title{font-size:15px;font-weight:600;color:#f3f4f7;}',
      '.empty-desc{font-size:13px;line-height:1.5;color:#a9b0c2;max-width:260px;}',
      '.empty-cta{flex:0 0 auto;min-width:128px;margin-top:4px;}',
      '.more-hint{padding:10px 0 2px;text-align:center;color:#8b92a6;font-size:12px;}',
      '.skel{height:58px;border-radius:8px;background:rgba(255,255,255,.05);animation:dwdFavPulse 1.2s ease-in-out infinite;}',
      '@keyframes dwdFavPulse{0%,100%{opacity:.45;}50%{opacity:.85;}}',
      '.foot{display:flex;gap:8px;padding:12px 16px;border-top:1px solid rgba(255,255,255,.07);}',
      '.btn{flex:1;min-height:34px;padding:7px 12px;border-radius:8px;border:0;background:rgba(255,255,255,.09);color:#eef0f6;font-size:13px;font-weight:600;cursor:pointer;transition:background-color 140ms ease,color 140ms ease;}',
      '.btn:hover{background:rgba(255,255,255,.15);color:#fff;}',
      '.btn.is-primary{background:var(--dwd-accent,#fe2c55);color:#fff;}',
      '.btn.is-primary:hover{background:#ff4468;}',
      '.btn-danger{flex:0 0 auto;background:transparent;color:#ff8ca4;}',
      '.btn-danger:hover{background:rgba(254,44,85,.14);color:#ffb3c2;}',
      '@media (prefers-reduced-motion:reduce){.skel{animation:none;}}',
      '</style>',
      '<div id="dwd-fav-drawer" class="drawer" role="dialog" aria-label="喜欢与收藏本地归档">',
      '  <div class="head"><span class="title">喜欢 / 收藏归档库</span><button id="dwd-fav-close" class="close" type="button" aria-label="关闭"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></div>',
      '  <div class="bar">',
      '    <input id="dwd-fav-q" class="search" type="search" placeholder="搜索文案 / 作者 / 作品 ID">',
      '    <select id="dwd-fav-src" aria-label="来源筛选"><option value="all">全部</option><option value="like">喜欢</option><option value="collect">收藏</option></select>',
      '    <select id="dwd-fav-sort" aria-label="排序方式"><option value="capturedAt">按采集时间</option><option value="createTime">按发布时间</option></select>',
      '  </div>',
      '  <div class="meta"><span id="dwd-fav-count">加载中…</span><span>仅本地只读</span></div>',
      '  <div id="dwd-fav-list" class="list"></div>',
      '  <div class="foot">',
      '    <button id="dwd-fav-json" class="btn" type="button">导出 JSON</button>',
      '    <button id="dwd-fav-csv" class="btn" type="button">导出 CSV</button>',
      '    <button id="dwd-fav-clear" class="btn btn-danger" type="button">清空</button>',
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
