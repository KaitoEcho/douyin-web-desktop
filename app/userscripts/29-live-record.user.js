// SPDX-License-Identifier: MIT
// ==UserScript==
// @name         Douyin Live Recorder
// @namespace    douyin-web-desktop
// @version      1.0.0
// @description  抖音直播间一键录制原画 FLV 流（只读提取，不篡改 fetch/XHR，复用 #dwd-dock）
// @match        https://live.douyin.com/*
// @match        https://www.douyin.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (window.__DWD_LIVE_REC_INIT__) return;
  window.__DWD_LIVE_REC_INIT__ = true;

  var QUALITY_ORDER = ['origin', 'uhd', 'hd', 'sd', 'ld'];
  var QUALITY_LABELS = {
    origin: '原画',
    uhd: '蓝光',
    hd: '超清',
    sd: '高清',
    ld: '标清'
  };

  var ICON_REC = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><circle cx="10" cy="10" r="2.8" fill="currentColor" stroke="none"/></svg>';
  var ICON_STOP = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><rect x="7.3" y="7.3" width="5.4" height="5.4" rx="1" fill="currentColor" stroke="none"/></svg>';

  var dockBtn = null;
  var panel = null;
  var toastEl = null;
  var toastTimer = 0;
  var tasksByRoom = Object.create(null);
  var lastHref = '';
  var starting = false;

  function getPreferredQuality() {
    var q = String((window.__DY_PREFS && window.__DY_PREFS.liveRecordQuality) || 'origin').trim().toLowerCase();
    return QUALITY_ORDER.indexOf(q) >= 0 ? q : 'origin';
  }

  function qualityLabel(q) {
    return QUALITY_LABELS[q] || q || '原画';
  }

  function normalizeTierKey(rawKey) {
    var k = String(rawKey || '').trim().toLowerCase();
    if (!k) return '';
    if (k === 'origin' || k === 'origion' || k === 'raw') return 'origin';
    if (k === 'uhd' || k === 'uhd5' || k === 'full_hd1' || k === 'blueray' || k === 'bd') return 'uhd';
    if (k === 'hd' || k === 'hd1' || k === 'super') return 'hd';
    if (k === 'sd' || k === 'sd1' || k === 'sd2' || k === 'high') return 'sd';
    if (k === 'ld' || k === 'ld1' || k === 'ao' || k === 'md') return 'ld';
    return '';
  }

  function isFlvUrl(u) {
    if (typeof u !== 'string') return false;
    var s = u.trim();
    if (!/^https?:\/\//i.test(s)) return false;
    var pathPart = s.split('?')[0].toLowerCase();
    return /\.flv$/i.test(pathPart) || /[?&]biz_protocol=flv(&|$)/i.test(s);
  }

  function parseFlvMetaFromUrl(url) {
    var res = { quality: '', resolution: '', vbitrate: 0 };
    try {
      var u = new URL(url);
      var bq = u.searchParams.get('biz_quality');
      if (bq) res.quality = normalizeTierKey(bq);
      var br = u.searchParams.get('biz_resolution');
      if (br) res.resolution = br;
      var vb = Number(u.searchParams.get('biz_vbitrate') || 0);
      if (Number.isFinite(vb) && vb > 0) res.vbitrate = vb;
    } catch (e) {}
    return res;
  }

  function mergeTier(tiers, tierKey, url, resolution, vbitrate) {
    if (!tierKey || !isFlvUrl(url)) return;
    var prev = tiers[tierKey];
    var score = Number(vbitrate) || 0;
    if (!prev || score > (prev.vbitrate || 0)) {
      tiers[tierKey] = {
        tier: tierKey,
        url: url,
        resolution: resolution || (prev && prev.resolution) || '',
        vbitrate: score || (prev && prev.vbitrate) || 0
      };
    }
  }

  function extractFromStreamUrlObj(streamUrl, tiers) {
    if (!streamUrl || typeof streamUrl !== 'object') return;
    var sdkData = streamUrl.live_core_sdk_data && streamUrl.live_core_sdk_data.pull_data && streamUrl.live_core_sdk_data.pull_data.stream_data;
    if (typeof sdkData === 'string' && sdkData.length > 2) {
      try {
        var parsed = JSON.parse(sdkData);
        var dataMap = parsed && parsed.data;
        if (dataMap && typeof dataMap === 'object') {
          Object.keys(dataMap).forEach(function (k) {
            var tier = normalizeTierKey(k);
            if (!tier) return;
            var main = dataMap[k] && dataMap[k].main;
            if (!main || !isFlvUrl(main.flv)) return;
            var res = '';
            var vbr = 0;
            if (typeof main.sdk_params === 'string') {
              try {
                var sp = JSON.parse(main.sdk_params);
                if (sp.resolution) res = String(sp.resolution);
                if (sp.vbitrate) vbr = Number(sp.vbitrate) || 0;
              } catch (e) {}
            }
            var urlMeta = parseFlvMetaFromUrl(main.flv);
            mergeTier(tiers, tier, main.flv, res || urlMeta.resolution, vbr || urlMeta.vbitrate);
          });
        }
      } catch (e) {}
    }
    var flvMap = streamUrl.flv_pull_url;
    if (flvMap && typeof flvMap === 'object') {
      Object.keys(flvMap).forEach(function (k) {
        var u = flvMap[k];
        if (!isFlvUrl(u)) return;
        var urlMeta = parseFlvMetaFromUrl(u);
        var tier = urlMeta.quality || normalizeTierKey(k);
        mergeTier(tiers, tier, u, urlMeta.resolution, urlMeta.vbitrate);
      });
    }
  }

  function extractFromStreamData(rawJsonText, tiers) {
    if (typeof rawJsonText !== 'string' || !rawJsonText) return;
    // Direct JSON parse if caller passes stream_data JSON
    try {
      var obj = JSON.parse(rawJsonText);
      if (obj && obj.data && typeof obj.data === 'object') {
        extractFromStreamUrlObj({ live_core_sdk_data: { pull_data: { stream_data: rawJsonText } } }, tiers);
        return;
      }
      if (obj && (obj.flv_pull_url || obj.live_core_sdk_data)) {
        extractFromStreamUrlObj(obj, tiers);
        return;
      }
    } catch (e) {}

    // Fallback regex scan for escaped or unescaped FLV URLs in inline RSC payloads (bounded)
    if (rawJsonText.length > 600000) return;
    var re = /https?:\\?\/\\?\/[^"'\s\\<>]+?\.flv(?:\?[^"'\s\\<>]*)?/gi;
    var m;
    var hits = 0;
    while ((m = re.exec(rawJsonText)) !== null && hits < 40) {
      hits++;
      var clean = m[0].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
      if (!isFlvUrl(clean)) continue;
      var meta = parseFlvMetaFromUrl(clean);
      var tier = meta.quality;
      if (!tier) {
        if (/_uhd5\.flv|_or4\.flv|origin/i.test(clean)) tier = 'origin';
        else if (/_uhd\.flv|_full_hd/i.test(clean)) tier = 'uhd';
        else if (/_hd\.flv/i.test(clean)) tier = 'hd';
        else if (/_sd\.flv/i.test(clean)) tier = 'sd';
        else if (/_ld\.flv/i.test(clean)) tier = 'ld';
        else tier = 'origin';
      }
      mergeTier(tiers, tier, clean, meta.resolution, meta.vbitrate);
    }
  }

  function selectFlvStream(tiers, preferredQuality) {
    var pref = QUALITY_ORDER.indexOf(preferredQuality) >= 0 ? preferredQuality : 'origin';
    var startIdx = QUALITY_ORDER.indexOf(pref);
    for (var i = startIdx; i < QUALITY_ORDER.length; i++) {
      var k = QUALITY_ORDER[i];
      if (tiers[k] && isFlvUrl(tiers[k].url)) {
        return {
          url: tiers[k].url,
          quality: k,
          preferred: pref,
          degraded: k !== pref,
          resolution: tiers[k].resolution || '',
          vbitrate: tiers[k].vbitrate || 0
        };
      }
    }
    for (var j = startIdx - 1; j >= 0; j--) {
      var ku = QUALITY_ORDER[j];
      if (tiers[ku] && isFlvUrl(tiers[ku].url)) {
        return {
          url: tiers[ku].url,
          quality: ku,
          preferred: pref,
          degraded: ku !== pref,
          resolution: tiers[ku].resolution || '',
          vbitrate: tiers[ku].vbitrate || 0
        };
      }
    }
    return null;
  }

  function isLiveRoomRoute() {
    var h = '', p = '', s = '';
    try {
      h = String(location.hostname || '');
      p = String(location.pathname || '');
      s = String(location.search || '');
    } catch (e) {}
    if (h === 'live.douyin.com') {
      return /^\/\d{4,}/.test(p) || !!document.querySelector('[data-e2e="living-container"], #BottomLayout');
    }
    if (h === 'www.douyin.com') {
      if (/[?&]live_web_rid=\d+/.test(s) || /^\/live(\/|$)/.test(p)) return true;
      if (document.querySelector('[data-e2e="living-container"], .LivePlayer_LivingPlayer video, .xgplayer-live video')) return true;
      var activeWrap = document.querySelector('[data-e2e="feed-active-video"]');
      if (activeWrap && activeWrap.querySelector("[data-e2e='feed-live'], .xgplayer-live, .LivePlayer_LivingPlayer")) {
        return true;
      }
    }
    return false;
  }

  function getActiveRoomIdFromUrl() {
    try {
      var m = String(location.pathname || '').match(/^\/(\d{4,})/);
      if (m) return m[1];
    } catch (e) {}
    return '';
  }

  function probeFiberLiveInfo() {
    var out = { roomId: '', webRid: '', anchorName: '', tiers: Object.create(null) };
    var candidates = [];
    var activeWrap = document.querySelector('[data-e2e="feed-active-video"]');
    if (activeWrap) {
      var av = activeWrap.querySelector('video');
      if (av) candidates.push(av, av.parentElement);
    }
    var vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length && candidates.length < 8; i++) {
      candidates.push(vids[i], vids[i].parentElement);
    }
    var dp = document.querySelector('.douyin-player, .LivePlayer_LivingPlayer, .xgplayer-live');
    if (dp) candidates.push(dp);

    for (var c = 0; c < candidates.length; c++) {
      var el = candidates[c];
      if (!el) continue;
      var keys;
      try { keys = Object.keys(el); } catch (e) { continue; }
      for (var ki = 0; ki < keys.length; ki++) {
        if (keys[ki].indexOf('__reactFiber$') !== 0 && keys[ki].indexOf('__reactProps$') !== 0) continue;
        var fiber = el[keys[ki]];
        for (var hop = 0; fiber && hop < 35; hop++, fiber = fiber.return) {
          var mp = fiber.memoizedProps;
          if (!mp || typeof mp !== 'object') continue;
          var pa = mp.playerAction;
          var ri = (pa && pa.roomInfo) || mp.roomInfo || mp.room || (mp.data && mp.data.roomInfo) || null;
          var ai = (pa && pa.anchorInfo) || mp.anchorInfo || (ri && ri.owner) || null;
          if (ai && typeof ai === 'object' && !out.anchorName && ai.nickname) {
            out.anchorName = String(ai.nickname).trim();
          }
          if (ri && typeof ri === 'object') {
            if (!out.roomId && (ri.id_str || ri.id)) out.roomId = String(ri.id_str || ri.id).trim();
            if (!out.webRid && (ri.web_rid || (ri.owner && ri.owner.web_rid))) {
              out.webRid = String(ri.web_rid || (ri.owner && ri.owner.web_rid)).trim();
            }
            if (!out.anchorName && ri.owner && ri.owner.nickname) {
              out.anchorName = String(ri.owner.nickname).trim();
            }
            if (ri.stream_url) {
              extractFromStreamUrlObj(ri.stream_url, out.tiers);
            }
          }
          var pi = mp.playerInstance;
          if (pi && typeof pi === 'object') {
            var pUrl = (typeof pi.src === 'string' && pi.src) || (pi.config && typeof pi.config.url === 'string' && pi.config.url) || '';
            if (isFlvUrl(pUrl)) {
              var pm = parseFlvMetaFromUrl(pUrl);
              mergeTier(out.tiers, pm.quality || 'origin', pUrl, pm.resolution, pm.vbitrate);
            }
          }
        }
      }
    }
    return out;
  }

  function probeInlineScripts(tiers) {
    if (Array.isArray(window.__pace_f)) {
      for (var i = 0; i < window.__pace_f.length; i++) {
        var entry = window.__pace_f[i];
        var str = typeof entry === 'string' ? entry : (Array.isArray(entry) && typeof entry[1] === 'string' ? entry[1] : '');
        if (str && (str.indexOf('flv_pull_url') >= 0 || str.indexOf('.flv') >= 0)) {
          extractFromStreamData(str, tiers);
        }
      }
    }
    var scripts = document.querySelectorAll('script');
    for (var j = 0; j < scripts.length; j++) {
      var txt = scripts[j].textContent || '';
      if (txt.length > 100 && (txt.indexOf('flv_pull_url') >= 0 || txt.indexOf('stream_data') >= 0)) {
        extractFromStreamData(txt, tiers);
      }
    }
  }

  function probePerformanceEntries(tiers) {
    if (!window.performance || typeof performance.getEntriesByType !== 'function') return;
    var entries = performance.getEntriesByType('resource') || [];
    for (var i = entries.length - 1; i >= 0; i--) {
      var name = entries[i] && entries[i].name;
      if (!isFlvUrl(name)) continue;
      var meta = parseFlvMetaFromUrl(name);
      var tier = meta.quality || 'origin';
      mergeTier(tiers, tier, name, meta.resolution, meta.vbitrate);
    }
  }

  function readAnchorNameDom() {
    var el = document.querySelector('[data-e2e="live-room-nickname"]');
    if (el && el.textContent && el.textContent.trim()) return el.textContent.trim();
    try {
      var t = String(document.title || '').trim();
      var m = t.match(/^(.+?)的抖音直播间/);
      if (m && m[1]) return m[1].trim();
    } catch (e) {}
    return '';
  }

  function resolveLiveContext() {
    var tiers = Object.create(null);
    var fiber = probeFiberLiveInfo();
    Object.keys(fiber.tiers).forEach(function (k) { tiers[k] = fiber.tiers[k]; });

    // Tier 2: inline RSC / <script>
    if (Object.keys(tiers).length === 0 || !tiers.origin) {
      probeInlineScripts(tiers);
    }
    // Tier 3: performance resource entries (read-only)
    if (Object.keys(tiers).length === 0 || !tiers.origin) {
      probePerformanceEntries(tiers);
    }

    var roomId = getActiveRoomIdFromUrl() || fiber.webRid || fiber.roomId || 'live_current';
    var anchorName = readAnchorNameDom() || fiber.anchorName || ('room_' + roomId);
    return {
      roomId: roomId,
      anchorName: anchorName,
      tiers: tiers
    };
  }

  function formatBytes(n) {
    var b = Math.max(0, Number(n) || 0);
    if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
    if (b >= 1024) return (b / 1024).toFixed(0) + ' KB';
    return b + ' B';
  }

  function formatBps(bps) {
    var b = Math.max(0, Number(bps) || 0);
    if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(2) + ' MB/s';
    if (b >= 1024) return (b / 1024).toFixed(0) + ' KB/s';
    return b + ' B/s';
  }

  function formatDuration(ms) {
    var totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    var h = Math.floor(totalSec / 3600);
    var m = Math.floor((totalSec % 3600) / 60);
    var s = totalSec % 60;
    function pad(v) { return v < 10 ? '0' + v : String(v); }
    return h > 0 ? (pad(h) + ':' + pad(m) + ':' + pad(s)) : (pad(m) + ':' + pad(s));
  }

  function formatLocalTimestamp(d) {
    var dt = d instanceof Date ? d : new Date();
    function p(v) { return v < 10 ? '0' + v : String(v); }
    return '' + dt.getFullYear() + p(dt.getMonth() + 1) + p(dt.getDate()) + '_' + p(dt.getHours()) + p(dt.getMinutes()) + p(dt.getSeconds());
  }

  function getActiveRecordingTasks() {
    var list = [];
    Object.keys(tasksByRoom).forEach(function (k) {
      if (tasksByRoom[k] && tasksByRoom[k].status === 'recording') list.push(tasksByRoom[k]);
    });
    return list;
  }

  function getCurrentRoomTask() {
    var rid = getActiveRoomIdFromUrl();
    if (rid && tasksByRoom[rid]) return tasksByRoom[rid];
    var active = getActiveRecordingTasks();
    if (active.length > 0) return active[0];
    var keys = Object.keys(tasksByRoom);
    return keys.length ? tasksByRoom[keys[keys.length - 1]] : null;
  }

  function ensureStyle() {
    if (document.getElementById('dwd-live-rec-style')) return;
    var s = document.createElement('style');
    s.id = 'dwd-live-rec-style';
    s.textContent = [
      '#dwd-live-rec-panel {',
      '  position: fixed; right: var(--dwd-panel-right, 58px); bottom: 56px; width: 292px;',
      '  padding: 12px 14px; border-radius: 13px; z-index: 2147483646; display: none;',
      '  background: var(--dwd-glass-panel, rgba(22, 24, 35, 0.94)); color: #f3f4f7;',
      '  border: 1px solid var(--dwd-glass-border, rgba(255, 255, 255, 0.10));',
      '  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.52);',
      '  backdrop-filter: blur(18px) saturate(160%); -webkit-backdrop-filter: blur(18px) saturate(160%);',
      '  font: 400 12.5px/1.45 "Segoe UI Variable", "Microsoft YaHei UI", system-ui, sans-serif;',
      '}',
      '.dwd-lr-hd { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }',
      '.dwd-lr-title { font-size: 13px; font-weight: 600; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.dwd-lr-close { appearance: none; border: 0; width: 26px; height: 26px; border-radius: 7px; background: transparent; color: rgba(255,255,255,.72); cursor: pointer; font-size: 16px; line-height: 1; }',
      '.dwd-lr-close:hover { background: rgba(255,255,255,.10); color: #fff; }',
      '.dwd-lr-meta { display: flex; align-items: center; gap: 6px; margin-bottom: 10px; flex-wrap: wrap; }',
      '.dwd-lr-pill { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; background: rgba(255,255,255,.09); color: rgba(255,255,255,.9); }',
      '.dwd-lr-pill.is-rec { background: rgba(254, 44, 85, 0.22); color: #ff6b88; }',
      '.dwd-lr-pill.is-done { background: rgba(46, 204, 113, 0.18); color: #6ee7a8; }',
      '.dwd-lr-pill.is-err { background: rgba(245, 158, 11, 0.20); color: #fbbf24; }',
      '.dwd-lr-dot { width: 6px; height: 6px; border-radius: 50%; background: #fe2c55; }',
      '.dwd-lr-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 10px; }',
      '.dwd-lr-stat { padding: 7px 8px; border-radius: 8px; background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.06); }',
      '.dwd-lr-stat-k { font-size: 10.5px; color: rgba(255,255,255,.55); margin-bottom: 2px; }',
      '.dwd-lr-stat-v { font-size: 12.5px; font-weight: 600; color: #fff; font-variant-numeric: tabular-nums; }',
      '.dwd-lr-file { font-size: 11.5px; color: rgba(255,255,255,.68); word-break: break-all; margin-bottom: 10px; padding: 6px 8px; border-radius: 8px; background: rgba(255,255,255,.04); }',
      '.dwd-lr-err { font-size: 11.5px; color: #fbbf24; margin-bottom: 8px; }',
      '.dwd-lr-actions { display: flex; gap: 8px; }',
      '.dwd-lr-btn { appearance: none; border: 0; flex: 1; min-height: 32px; padding: 0 10px; border-radius: 8px; cursor: pointer; font-size: 12.5px; font-weight: 600; transition: background-color 140ms ease; }',
      '.dwd-lr-btn-danger { background: var(--dwd-accent, #fe2c55); color: #fff; }',
      '.dwd-lr-btn-danger:hover { background: #ff4267; }',
      '.dwd-lr-btn-secondary { background: rgba(255,255,255,.10); color: #f3f4f7; }',
      '.dwd-lr-btn-secondary:hover { background: rgba(255,255,255,.16); }',
      '#dwd-live-rec-toast {',
      '  position: fixed; right: var(--dwd-panel-right, 58px); bottom: 56px; z-index: 2147483647;',
      '  padding: 8px 12px; border-radius: 10px; pointer-events: none; opacity: 0;',
      '  background: var(--dwd-glass-panel, rgba(22, 24, 35, 0.94)); color: #fff;',
      '  border: 1px solid var(--dwd-glass-border, rgba(255, 255, 255, 0.12));',
      '  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.45);',
      '  font: 500 12.5px/1.35 "Segoe UI Variable", "Microsoft YaHei UI", system-ui, sans-serif;',
      '  transition: opacity 180ms ease, transform 180ms ease; transform: translateY(4px);',
      '}',
      '#dwd-live-rec-toast.is-show { opacity: 1; transform: translateY(0); }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(s);
  }

  function showToast(msg) {
    ensureStyle();
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'dwd-live-rec-toast';
      (document.body || document.documentElement).appendChild(toastEl);
    }
    toastEl.textContent = String(msg || '');
    toastEl.classList.add('is-show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (toastEl) toastEl.classList.remove('is-show');
    }, 3200);
  }

  function closePanel() {
    if (panel) panel.style.display = 'none';
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('live-record', false);
  }

  function renderPanel() {
    if (!panel || panel.style.display !== 'block') return;
    var task = getCurrentRoomTask();
    if (!task) {
      closePanel();
      return;
    }
    var curRoomId = getActiveRoomIdFromUrl();
    var isOtherRoom = !!(curRoomId && task.room_id && curRoomId !== task.room_id);
    var isRec = task.status === 'recording';
    var statusText = isRec ? '录制中' : (task.status === 'ended' ? '主播已下播' : (task.status === 'error' ? '异常中断' : '已保存'));
    var pillCls = isRec ? 'is-rec' : (task.status === 'error' ? 'is-err' : 'is-done');
    var fileName = String(task.file_path || '').split(/[\\/]/).pop() || '';

    panel.innerHTML = '';
    var hd = document.createElement('div');
    hd.className = 'dwd-lr-hd';
    var title = document.createElement('div');
    title.className = 'dwd-lr-title';
    title.textContent = (task.anchor_name || '直播录制') + (isOtherRoom ? '（后台）' : '');
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dwd-lr-close';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', closePanel);
    hd.appendChild(title);
    hd.appendChild(closeBtn);
    panel.appendChild(hd);

    var meta = document.createElement('div');
    meta.className = 'dwd-lr-meta';
    var statusPill = document.createElement('span');
    statusPill.className = 'dwd-lr-pill ' + pillCls;
    if (isRec) {
      var dot = document.createElement('span');
      dot.className = 'dwd-lr-dot';
      statusPill.appendChild(dot);
    }
    statusPill.appendChild(document.createTextNode(statusText));
    var qPill = document.createElement('span');
    qPill.className = 'dwd-lr-pill';
    qPill.textContent = qualityLabel(task.quality);
    meta.appendChild(statusPill);
    meta.appendChild(qPill);
    panel.appendChild(meta);

    var grid = document.createElement('div');
    grid.className = 'dwd-lr-grid';
    [
      ['时长', formatDuration(task.elapsed_ms)],
      ['体积', formatBytes(task.bytes)],
      ['速率', isRec ? formatBps(task.bps) : '-']
    ].forEach(function (pair) {
      var box = document.createElement('div');
      box.className = 'dwd-lr-stat';
      var k = document.createElement('div');
      k.className = 'dwd-lr-stat-k';
      k.textContent = pair[0];
      var v = document.createElement('div');
      v.className = 'dwd-lr-stat-v';
      v.textContent = pair[1];
      box.appendChild(k);
      box.appendChild(v);
      grid.appendChild(box);
    });
    panel.appendChild(grid);

    if (!isRec && fileName) {
      var fEl = document.createElement('div');
      fEl.className = 'dwd-lr-file';
      fEl.textContent = fileName;
      panel.appendChild(fEl);
    }

    if (task.error) {
      var errEl = document.createElement('div');
      errEl.className = 'dwd-lr-err';
      errEl.textContent = task.error + (task.bytes > 0 ? '（已保留已录部分）' : '');
      panel.appendChild(errEl);
    }

    var actions = document.createElement('div');
    actions.className = 'dwd-lr-actions';
    if (isRec) {
      var stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'dwd-lr-btn dwd-lr-btn-danger';
      stopBtn.textContent = '停止并保存';
      stopBtn.addEventListener('click', function () {
        stopBtn.disabled = true;
        stopBtn.textContent = '正在刷盘…';
        stopRecording(task.room_id);
      });
      actions.appendChild(stopBtn);
    } else {
      var openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'dwd-lr-btn dwd-lr-btn-secondary';
      openBtn.textContent = '打开文件夹';
      openBtn.addEventListener('click', function () {
        if (typeof window.__dyLiveRec === 'function') {
          window.__dyLiveRec('openDir', { file_path: task.file_path || '' }).catch(function () {});
        }
      });
      actions.appendChild(openBtn);

      if (isLiveRoomRoute()) {
        var restartBtn = document.createElement('button');
        restartBtn.type = 'button';
        restartBtn.className = 'dwd-lr-btn dwd-lr-btn-danger';
        restartBtn.textContent = '重新录制';
        restartBtn.addEventListener('click', function () {
          closePanel();
          startOneClickRecording();
        });
        actions.appendChild(restartBtn);
      }
    }
    panel.appendChild(actions);
  }

  function openPanel() {
    ensureStyle();
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'dwd-live-rec-panel';
      panel.addEventListener('click', function (e) { e.stopPropagation(); });
      (document.body || document.documentElement).appendChild(panel);
    }
    try { window.dispatchEvent(new CustomEvent('dwd-popup-open', { detail: { id: 'live-record' } })); } catch (e) {}
    panel.style.display = 'block';
    renderPanel();
    if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('live-record', true);
  }

  function syncDockState() {
    if (!window.__DWD_DOCK__ || !dockBtn) return;
    var activeList = getActiveRecordingTasks();
    var isRec = activeList.length > 0;
    var visible = isLiveRoomRoute() || isRec;
    var badge = '';
    var tip = '录制直播（默认：' + qualityLabel(getPreferredQuality()) + '）';
    if (isRec) {
      badge = formatDuration(activeList[0].elapsed_ms);
      tip = '正在录制 · ' + (activeList[0].anchor_name || '') + '（点击查看/停止）';
    }
    window.__DWD_DOCK__.update('live-record', {
      visible: visible,
      active: isRec,
      iconHtml: isRec ? ICON_STOP : ICON_REC,
      badge: badge,
      tip: tip
    });
  }

  function startOneClickRecording() {
    if (starting) return;
    if (typeof window.__dyLiveRec !== 'function') {
      showToast('当前环境不支持原生直播录制');
      return;
    }
    var ctx = resolveLiveContext();
    var preferred = getPreferredQuality();
    var picked = selectFlvStream(ctx.tiers, preferred);
    if (!picked) {
      showToast('未检测到可用 FLV 直播流，请稍候重试');
      return;
    }
    starting = true;
    var payload = {
      url: picked.url,
      room_id: ctx.roomId,
      anchor_name: ctx.anchorName,
      quality: picked.quality,
      ext: 'flv',
      timestamp: formatLocalTimestamp(new Date())
    };
    window.__dyLiveRec('start', payload).then(function (res) {
      starting = false;
      tasksByRoom[ctx.roomId] = {
        room_id: ctx.roomId,
        anchor_name: ctx.anchorName,
        quality: picked.quality,
        status: 'recording',
        bytes: 0,
        elapsed_ms: 0,
        bps: 0,
        file_path: (res && res.file_path) || '',
        error: null
      };
      var resTag = picked.resolution ? (' ' + picked.resolution) : '';
      if (picked.degraded) {
        showToast(qualityLabel(picked.preferred) + '不可用，已自动选用' + qualityLabel(picked.quality) + resTag);
      } else {
        showToast('开始录制 · ' + qualityLabel(picked.quality) + resTag);
      }
      syncDockState();
    }).catch(function (err) {
      starting = false;
      showToast('开录失败：' + ((err && err.message) || '未知错误'));
    });
  }

  function stopRecording(roomId) {
    if (typeof window.__dyLiveRec !== 'function') return;
    window.__dyLiveRec('stop', { room_id: roomId || '' }).then(function (res) {
      if (res && res.room_id) {
        var prev = tasksByRoom[res.room_id] || {};
        tasksByRoom[res.room_id] = Object.assign({}, prev, res);
      }
      syncDockState();
      renderPanel();
      if (res && res.bytes > 0) {
        showToast('录制已保存（' + formatBytes(res.bytes) + '）');
      }
    }).catch(function (err) {
      showToast('停止失败：' + ((err && err.message) || '未知错误'));
      renderPanel();
    });
  }

  function syncStatusFromHost() {
    if (typeof window.__dyLiveRec !== 'function') return;
    window.__dyLiveRec('status', {}).then(function (res) {
      if (!res || !Array.isArray(res.tasks)) return;
      res.tasks.forEach(function (t) {
        if (t && t.room_id) tasksByRoom[t.room_id] = t;
      });
      syncDockState();
      renderPanel();
    }).catch(function () {});
  }

  function onDockClick() {
    if (panel && panel.style.display === 'block') {
      closePanel();
      return;
    }
    var curRoomId = getActiveRoomIdFromUrl();
    var activeList = getActiveRecordingTasks();
    var curTask = curRoomId ? tasksByRoom[curRoomId] : null;
    if (activeList.length > 0 || (curTask && curTask.status && curTask.status !== 'idle')) {
      openPanel();
      return;
    }
    startOneClickRecording();
  }

  function mount() {
    if (dockBtn || !document.body || !window.__DWD_DOCK__) return;
    ensureStyle();
    dockBtn = window.__DWD_DOCK__.register({
      id: 'live-record',
      domId: 'dwd-live-rec-btn',
      group: 'video',
      order: 45,
      visible: isLiveRoomRoute(),
      tip: '录制直播（默认：' + qualityLabel(getPreferredQuality()) + '）',
      iconHtml: ICON_REC,
      onClick: onDockClick
    });

    window.addEventListener('dwd-live-rec-progress', function (ev) {
      var d = ev && ev.detail;
      if (!d || !d.room_id) return;
      var prev = tasksByRoom[d.room_id];
      tasksByRoom[d.room_id] = Object.assign({}, prev || {}, d);
      syncDockState();
      renderPanel();
      if (prev && prev.status === 'recording' && d.status !== 'recording') {
        if (d.status === 'ended') showToast('主播已下播，录制已自动保存（' + formatBytes(d.bytes) + '）');
        else if (d.status === 'error') showToast('录制中断：' + (d.error || '网络异常'));
      }
    });

    window.addEventListener('dwd-live-quality-change', syncDockState);
    window.addEventListener('dwd-popup-open', function (ev) {
      var id = (ev && ev.detail && typeof ev.detail === 'object') ? ev.detail.id : (ev && ev.detail);
      if (id !== 'live-record' && panel && panel.style.display === 'block') closePanel();
    });
    document.addEventListener('click', function () {
      if (panel && panel.style.display === 'block') closePanel();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && panel && panel.style.display === 'block') closePanel();
    });

    if (isLiveRoomRoute()) {
      syncStatusFromHost();
    } else {
      setTimeout(syncStatusFromHost, 1200);
    }
    syncDockState();
    lastHref = location.href;
    window.addEventListener('dwd-float-placement', syncDockState);
    setInterval(function () {
      if (document.hidden) return;
      var hrefChanged = location.href !== lastHref;
      if (hrefChanged) lastHref = location.href;
      if (hrefChanged || getActiveRecordingTasks().length > 0 || location.hostname === 'live.douyin.com') {
        syncDockState();
        if (hrefChanged) renderPanel();
      }
    }, 2500);
  }

  window.__DWD_LIVE_REC__ = {
    QUALITY_ORDER: QUALITY_ORDER,
    getPreferredQuality: getPreferredQuality,
    normalizeTierKey: normalizeTierKey,
    isFlvUrl: isFlvUrl,
    extractFromStreamUrlObj: extractFromStreamUrlObj,
    extractFromStreamData: extractFromStreamData,
    selectFlvStream: selectFlvStream,
    formatBytes: formatBytes,
    formatBps: formatBps,
    formatDuration: formatDuration,
    formatLocalTimestamp: formatLocalTimestamp
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
})();
