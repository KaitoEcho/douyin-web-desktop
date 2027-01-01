/* SPDX-License-Identifier: MIT - Copyright (c) 2026 YG */
/* GM_* 兼容层：让 Tampermonkey 用户脚本能直接在启动器里注入运行（无需安装扩展）
 * 右下角齿轮（位于下载按钮正下方）承载「功能开关」：控制增强脚本是否注入，保存后重启程序生效。
 */
(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (window.__GM_SHIM__) return;
  window.__GM_SHIM__ = '1.3';

  var P = 'gmshim:';

  function GM_getValue(k, d) {
    try { var v = localStorage.getItem(P + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; }
  }
  function GM_setValue(k, v) { try { localStorage.setItem(P + k, JSON.stringify(v)); } catch (e) {} }
  function GM_deleteValue(k) { try { localStorage.removeItem(P + k); } catch (e) {} }
  function GM_listValues() {
    var r = [];
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(P) === 0) r.push(k.slice(P.length));
      }
    } catch (e) {}
    return r;
  }
  function GM_addStyle(css) {
    var s = document.createElement('style');
    s.textContent = String(css);
    (document.head || document.documentElement).appendChild(s);
    return s;
  }
  function GM_setClipboard(t) {
    try {
      var p = navigator.clipboard && navigator.clipboard.writeText(String(t));
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {}
  }
  function GM_xmlhttpRequest(o) {
    var aborted = false;
    var ctl = { abort: function () { aborted = true; } };
    if (typeof window.__dyHttp === 'function') {
      var rt = o.responseType === 'blob' || o.responseType === 'arraybuffer' ? o.responseType : 'text';
      window.__dyHttp({
        method: o.method || 'GET',
        url: o.url,
        headers: o.headers || {},
        body: o.data ? String(o.data) : '',
        responseType: rt,
        timeout: o.timeout || 60000
      }).then(function (res) {
        if (aborted) return;
        if (rt === 'blob' || rt === 'arraybuffer') {
          var u8;
          try {
            var bin = atob(res.base64 || '');
            u8 = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
          } catch (decodeErr) {
            if (o.onerror) o.onerror(decodeErr);
            return;
          }
          var out = rt === 'blob'
            ? new Blob([u8], res.contentType ? { type: res.contentType } : undefined)
            : u8.buffer;
          if (o.onload) o.onload({ status: res.status || 200, statusText: res.statusText || '', response: out, responseText: '', finalUrl: res.finalUrl || o.url });
        } else {
          if (o.onload) o.onload({ status: res.status || 200, statusText: res.statusText || '', responseText: res.responseText || '', response: res.responseText || '', finalUrl: res.finalUrl || o.url });
        }
      }).catch(function (e) {
        if (aborted) return;
        var msg = String((e && e.message) || e || '');
        if (/timed?\s*out/i.test(msg) && typeof o.ontimeout === 'function') o.ontimeout(e);
        else if (o.onerror) o.onerror(e);
      });
      return ctl;
    }
    var opts = { method: o.method || 'GET', headers: o.headers || {} };
    if (o.data) opts.body = o.data;
    var ac = typeof AbortController === 'function' ? new AbortController() : null;
    if (ac) {
      opts.signal = ac.signal;
      var origAbort = ctl.abort;
      ctl.abort = function () { origAbort(); try { ac.abort(); } catch (e) {} };
    }
    var timedOut = false;
    var timeoutId = 0;
    if (o.timeout > 0 && ac) {
      timeoutId = setTimeout(function () {
        timedOut = true;
        try { ac.abort(); } catch (e) {}
      }, o.timeout);
    }
    function clearReqTimeout() { if (timeoutId) { clearTimeout(timeoutId); timeoutId = 0; } }
    function handleFetchErr(e) {
      clearReqTimeout();
      if (aborted) return;
      if (timedOut && typeof o.ontimeout === 'function') o.ontimeout(e);
      else if (o.onerror) o.onerror(e);
    }
    function headersToRaw(h) {
      var lines = [];
      try { if (h && h.forEach) h.forEach(function (v, k) { lines.push(k + ': ' + v); }); } catch (e) {}
      return lines.join('\r\n');
    }
    if (o.responseType === 'blob') {
      fetch(o.url, opts).then(function (r) {
        return r.blob().then(function (b) { return { r: r, b: b }; });
      }).then(function (x) {
        clearReqTimeout();
        if (!aborted && o.onload) o.onload({ status: x.r.status, statusText: x.r.statusText, response: x.b, responseText: '', responseHeaders: headersToRaw(x.r.headers), finalUrl: x.r.url || o.url });
      }).catch(handleFetchErr);
    } else if (o.responseType === 'arraybuffer') {
      fetch(o.url, opts).then(function (r) {
        return r.arrayBuffer().then(function (ab) { return { r: r, ab: ab }; });
      }).then(function (x) {
        clearReqTimeout();
        if (!aborted && o.onload) o.onload({ status: x.r.status, statusText: x.r.statusText, response: x.ab, responseText: '', responseHeaders: headersToRaw(x.r.headers), finalUrl: x.r.url || o.url });
      }).catch(handleFetchErr);
    } else {
      fetch(o.url, opts)
        .then(function (r) { return r.text().then(function (t) { return { r: r, t: t }; }); })
        .then(function (x) {
          clearReqTimeout();
          if (aborted) return;
          if (o.onload) o.onload({ status: x.r.status, statusText: x.r.statusText, responseText: x.t, response: x.t, responseHeaders: headersToRaw(x.r.headers), finalUrl: x.r.url });
        })
        .catch(handleFetchErr);
    }
    return ctl;
  }

  var menu = [];
  window.__GM_MENU__ = menu;
  var btn = null, panel = null;

  var SCRIPT_OPTS = [
    { f: '10-frequenk-enhancer.user.js', label: '网页体验增强' },
    { f: '17-glass-nav.js', label: '隐藏左侧入口' },
    { f: '21-emoji-manager.js', label: '表情包管理' },
    { f: '25-favorites-archive.user.js', label: '喜欢/收藏归档' },
    { f: '26-im-batch-react.user.js', label: '私信批量表情回应' },
    { f: '27-im-chat-export.user.js', label: '私信聊天记录导出' },
    { f: '28-im-video8-fallback.user.js', label: '私信视频卡片兜底' },
    { f: '29-live-record.user.js', label: '直播录制' }
  ];

  // Passive in-page Douyin /aweme/v1/web/ JSON capture (bounded LRU, zero active requests).
  // Powers direct watermark-free download resolution and read-only favorites archiving.
  (function installAwemeCache() {
    if (window.__DWD_AWEME_CACHE__) return;
    var MAX_CACHE = 300;
    var cache = new Map();

    function pickBestUrl(urlObj) {
      if (!urlObj) return '';
      var list = Array.isArray(urlObj.url_list) ? urlObj.url_list : (Array.isArray(urlObj) ? urlObj : []);
      for (var i = 0; i < list.length; i++) {
        var u = list[i];
        if (typeof u === 'string' && /^https?:\/\//i.test(u) && u.indexOf('playwm') < 0) return u;
      }
      for (var j = 0; j < list.length; j++) {
        if (typeof list[j] === 'string' && /^https?:\/\//i.test(list[j])) return list[j];
      }
      return '';
    }

    function pickBestVideoUrl(video) {
      if (!video) return '';
      if (Array.isArray(video.bit_rate) && video.bit_rate.length) {
        var sorted = video.bit_rate.slice().sort(function (a, b) {
          return (Number(b && b.bit_rate) || 0) - (Number(a && a.bit_rate) || 0);
        });
        for (var i = 0; i < sorted.length; i++) {
          var u = pickBestUrl(sorted[i] && sorted[i].play_addr);
          if (u) return u;
        }
      }
      return pickBestUrl(video.play_addr) || pickBestUrl(video.download_addr) || '';
    }

    function normalizeAweme(item) {
      if (!item || typeof item !== 'object') return null;
      var id = String(item.aweme_id || item.awemeId || '').trim();
      if (!/^\d{8,}$/.test(id)) return null;
      var images = Array.isArray(item.images) ? item.images : [];
      var medias = [];
      for (var i = 0; i < images.length; i++) {
        var iu = pickBestUrl(images[i]);
        if (iu) medias.push({ type: 'image', index: i, url: iu });
      }
      var isImagePost = medias.length > 0 && (!item.video || item.aweme_type === 68 || item.aweme_type === 2);
      var videoUrl = isImagePost ? '' : pickBestVideoUrl(item.video);
      var coverUrl = pickBestUrl(item.video && (item.video.origin_cover || item.video.cover)) || (medias[0] ? medias[0].url : '');
      var musicUrl = pickBestUrl(item.music && item.music.play_url);
      var musicCover = pickBestUrl(item.music && (item.music.cover_large || item.music.cover_medium || item.music.cover_thumb));
      var author = item.author || {};
      var avatarUrl = pickBestUrl(author.avatar_larger || author.avatar_medium || author.avatar_thumb);
      return {
        id: id,
        type: isImagePost ? 'image' : 'video',
        title: String(item.desc || '').trim(),
        video: videoUrl,
        medias: medias,
        cover: coverUrl,
        music: {
          url: musicUrl,
          cover: musicCover,
          title: String((item.music && item.music.title) || '').trim()
        },
        author: {
          nickname: String(author.nickname || '').trim(),
          uid: String(author.uid || author.sec_uid || '').trim(),
          avatar: avatarUrl
        },
        createTime: Number(item.create_time || 0) || 0,
        capturedAt: Date.now()
      };
    }

    function putNormalized(norm) {
      if (!norm || !norm.id) return;
      if (cache.has(norm.id)) cache.delete(norm.id);
      cache.set(norm.id, norm);
      if (cache.size > MAX_CACHE) {
        var firstKey = cache.keys().next().value;
        if (firstKey !== undefined) cache.delete(firstKey);
      }
    }

    function ingestPayload(url, data) {
      if (!data || typeof data !== 'object') return;
      var rawItems = [];
      if (Array.isArray(data.aweme_list)) rawItems = rawItems.concat(data.aweme_list);
      if (data.aweme_detail && typeof data.aweme_detail === 'object') rawItems.push(data.aweme_detail);
      if (Array.isArray(data.data)) {
        for (var i = 0; i < data.data.length; i++) {
          var row = data.data[i];
          if (row && row.aweme_info) rawItems.push(row.aweme_info);
          else if (row && row.aweme_id) rawItems.push(row);
        }
      }
      if (!rawItems.length) return;
      var normalized = [];
      for (var k = 0; k < rawItems.length; k++) {
        var n = normalizeAweme(rawItems[k]);
        if (n) {
          putNormalized(n);
          normalized.push(n);
        }
      }
      if (normalized.length) {
        try {
          window.dispatchEvent(new CustomEvent('dwd-aweme-feed', { detail: { url: String(url || ''), items: normalized } }));
        } catch (e) {}
      }
    }

    function resolveFromFiber(el) {
      var cur = el;
      for (var depth = 0; cur && depth < 12; depth++, cur = cur.parentElement) {
        var keys;
        try { keys = Object.keys(cur); } catch (e) { break; }
        for (var i = 0; i < keys.length; i++) {
          if (keys[i].indexOf('__reactFiber$') !== 0 && keys[i].indexOf('__reactProps$') !== 0) continue;
          var fiber = cur[keys[i]];
          for (var hop = 0; fiber && hop < 20; hop++, fiber = fiber.return) {
            var props = fiber.memoizedProps || fiber;
            var cand = (props && (props.awemeInfo || props.aweme || props.item || props.data)) || null;
            if (cand && cand.aweme_id) {
              var norm = normalizeAweme(cand);
              if (norm) {
                putNormalized(norm);
                return norm;
              }
            }
          }
        }
      }
      return null;
    }

    window.__DWD_AWEME_CACHE__ = {
      get: function (id) { return cache.get(String(id || '').trim()) || null; },
      size: function () { return cache.size; },
      ingest: ingestPayload,
      normalize: normalizeAweme,
      resolveFromFiber: resolveFromFiber
    };
  })();
  var ENH_ROWS = [
    { k: 'skipLive', label: '跳直播' },
    { k: 'skipAd', label: '跳广告' },
    { k: 'blockKeywords', label: '内容屏蔽', dialog: 'blockKeywords', dialogLabel: '关键词…' },
    { k: 'autoHighRes', label: '最高清' },
    { k: 'onlyResolution', label: '分辨率筛选', dialog: 'onlyResolution', dialogLabel: '目标…' },
    { k: 'aiPreference', label: 'AI 喜好', dialog: 'aiPreference', dialogLabel: '配置…' },
    { k: 'speedMode', label: '定时切换', dialog: 'speedMode', dialogLabel: '时长…' }
  ];

  // 让右侧悬浮按钮整列跟随抖音原生的上一个/下一个切换按钮。
  var sharedModalBtns = {};
  var sharedModalGroup = null;
  var requestedScriptGroups = Object.create(null);
  function requestScriptGroup(group) {
    var key = String(group || '').trim();
    if (!key || requestedScriptGroups[key]) return false;
    requestedScriptGroups[key] = true;
    try {
      if (typeof window.__dyRequestScripts === 'function') window.__dyRequestScripts(key);
    } catch (e) {}
    return true;
  }
  window.__DWD_SCRIPT_LOADER__ = {
    request: requestScriptGroup,
    hasRequested: function (group) { return !!requestedScriptGroups[String(group || '').trim()]; }
  };
  (function scheduleT1ScriptLoad() {
    if (typeof window.__dyRequestScripts !== 'function') return;
    var fired = false;
    function fire() {
      if (fired) return;
      fired = true;
      requestScriptGroup('t1');
    }
    document.addEventListener('loadeddata', function (ev) {
      if (fired) return;
      if (ev && ev.target && ev.target.tagName === 'VIDEO') fire();
    }, { capture: true, passive: true });
    setTimeout(fire, 500);
  })();
  (function installFloatLayout() {
    if (window.__DWD_FLOAT_LAYOUT__) return;
    var api = { right: 16, panelRight: 58, panelAbRight: 58, panelDlRight: 16, hasNative: false };
    window.__DWD_FLOAT_LAYOUT__ = api;
    var lastW = -1, lastH = -1;
    var nativeMovingUntil = 0, motionTimer = 0, syncFrame = 0;
    var observedNodes = typeof WeakSet === 'function' ? new WeakSet() : [];
    var observedAsides = typeof WeakSet === 'function' ? new WeakSet() : null;
    var lastModalBar = null;
    var openingTimer = 0;

    function hasVisibleImContainer() {
      if (!document.querySelectorAll) return false;
      var nodes = document.querySelectorAll('[data-e2e="im-dialog"], .chatDark, .chatLight, .messageMessageListwrapper');
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!el || !el.getBoundingClientRect) continue;
        var cs = null;
        try { cs = getComputedStyle(el); } catch (e) {}
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) continue;
        var r = el.getBoundingClientRect();
        if (r && r.width > 0 && r.height > 0) return true;
      }
      return false;
    }

    function styleVisible(el) {
      try {
        var cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.visibility !== 'collapse' && Number(cs.opacity) !== 0;
      } catch (e) { return false; }
    }
    function clippedRatio(r, vw, vh) {
      if (!(r.width > 0 && r.height > 0)) return 0;
      var w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      var h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      return (w * h) / (r.width * r.height);
    }
    function visibleVideoRect(vw, vh) {
      var vids = document.querySelectorAll('video');
      var best = null, bestScore = -Infinity;
      for (var i = 0; i < vids.length; i++) {
        var v = vids[i];
        if (!styleVisible(v) || v.readyState < 1) continue;
        var r = v.getBoundingClientRect();
        if (clippedRatio(r, vw, vh) < 0.5) continue;
        var score = r.width * r.height;
        if (!v.paused && !v.ended) score += 1e9;
        if (v.closest && v.closest("[data-e2e='feed-active-video']")) score += 1e8;
        if (score > bestScore) { bestScore = score; best = r; }
      }
      return best;
    }
    function mountModalButtonsInline(grid) {
      var dlEl = document.getElementById('dwd-modal-dl-btn') || sharedModalBtns.download || null;
      var fsEl = document.getElementById('dwd-modal-fs-btn') || sharedModalBtns.fullscreen || null;
      var pipEl = document.getElementById('dwd-modal-pip-btn') || sharedModalBtns.pip || null;
      var btns = [dlEl, fsEl, pipEl].filter(Boolean);
      var group = document.getElementById('dwd-modal-btn-group') || sharedModalGroup;
      if (!btns.length) {
        if (group && group.parentElement && group.parentElement !== document.documentElement) {
          group.classList.remove('is-inline');
          document.documentElement.appendChild(group);
        }
        return;
      }
      if (!group && document.documentElement) {
        group = document.createElement('div');
        group.id = 'dwd-modal-btn-group';
        group.className = 'dwd-modal-btn-group';
        document.documentElement.appendChild(group);
      }
      if (!group) return;
      sharedModalGroup = group;
      if (!grid || !grid.insertBefore) {
        group.classList.remove('is-inline');
        btns.forEach(function (el) { el.classList.remove('is-inline'); });
        if (group.parentElement !== document.documentElement && document.documentElement) {
          document.documentElement.appendChild(group);
        }
        return;
      }
      // Inside #dwd-modal-btn-group (flex-direction: row), DOM order is visual left-to-right:
      // [下载] [切换全屏] [画中画].
      // .xg-right-grid uses flex-direction: row-reverse, so appending the group at the end
      // places it visually at the far LEFT (to the left of 连播), avoiding negative-margin drift.
      group.classList.add('is-inline');
      for (var bi = 0; bi < btns.length; bi++) {
        var el = btns[bi];
        el.classList.add('is-inline');
        if (el.parentElement !== group || group.children[bi] !== el) {
          group.insertBefore(el, group.children[bi] || null);
        }
      }
      if (group.parentElement !== grid || group.nextSibling !== null) {
        grid.appendChild(group);
      }
    }
    function visibleGridRect(grid, vw, vh) {
      if (!grid || grid.isConnected === false || !styleVisible(grid)) return null;
      var r = grid.getBoundingClientRect();
      return (r.width >= 100 && r.height >= 22 && r.height <= 68 &&
        r.left >= vw * 0.15 && r.right <= vw + 24 &&
        r.top >= 0 && r.bottom <= vh + 24) ? r : null;
    }
    function pickActiveModalGrid(players, vw, vh) {
      var seen = [];
      var best = null, bestScore = -Infinity;
      for (var pi = 0; pi < players.length; pi++) {
        var p = players[pi];
        if (!p || !styleVisible(p)) continue;
        var pr = p.getBoundingClientRect();
        if (pr.width < 200 || pr.height < 150) continue;
        var pRatio = clippedRatio(pr, vw, vh);
        if (pRatio < 0.25) continue;
        var grids = p.querySelectorAll ? [].slice.call(p.querySelectorAll('.xg-right-grid')) : [];
        if (!grids.length && p.querySelector) {
          var singleGrid = p.querySelector('.xg-right-grid');
          if (singleGrid) grids = [singleGrid];
        }
        for (var gi = 0; gi < grids.length; gi++) {
          var g = grids[gi];
          if (seen.indexOf(g) >= 0) continue;
          seen.push(g);
          var gr = visibleGridRect(g, vw, vh);
          if (!gr) continue;
          var owner = (g.closest && g.closest('.xgplayer, [data-e2e="feed-active-video"], .modalPlayer, .isCssFullScreen, .xgplayer-is-cssfullscreen')) || p;
          var or = owner.getBoundingClientRect();
          if (Math.abs(gr.bottom - or.bottom) > 40 && Math.abs(gr.bottom - pr.bottom) > 40) continue;
          var ownerRatio = clippedRatio(or, vw, vh);
          var score = ownerRatio * 1e6 - Math.abs((or.top + or.height / 2) - vh / 2) - Math.abs((or.left + or.width / 2) - vw / 2);
          if (g.closest && g.closest('[data-e2e="feed-active-video"]')) score += 2e6;
          if (g.closest && g.closest('.swiper-slide-active, [class*="swiper-slide-active"]')) score += 1e6;
          var vid = owner.querySelector ? owner.querySelector('video') : null;
          if (vid && !vid.paused && !vid.ended) score += 5e5;
          if (score > bestScore) {
            bestScore = score;
            best = { grid: g, player: owner, rect: gr, settledRect: or };
          }
        }
      }
      return best;
    }
    function findModalBar(vw, vh) {
      var players = [].slice.call(document.querySelectorAll('.modalPlayer, .isCssFullScreen [data-e2e="feed-active-video"], .isCssFullScreen .xgplayer, .xgplayer-is-cssfullscreen'));
      var fsNode = document.fullscreenElement;
      if (fsNode && players.indexOf(fsNode) < 0 && fsNode.querySelector && fsNode.querySelector('.xg-right-grid')) {
        players.unshift(fsNode);
      }
      var picked = pickActiveModalGrid(players, vw, vh);
      if (!picked) {
        if (players.length > 0 && lastModalBar && visibleGridRect(lastModalBar.grid, vw, vh)) return lastModalBar;
        lastModalBar = null;
        return null;
      }
      var best = picked.player;
      var settledRect = picked.settledRect;
      var grid = picked.grid;
      var rect = picked.rect;
      // Detect genuine horizontal squeeze only (fallback flag for extreme narrow viewports).
      var leftGrid = best.querySelector('.xg-left-grid');
      var contentRight = leftGrid ? leftGrid.getBoundingClientRect().left : 0;
      if (leftGrid) {
        var rowTop = rect.top - 16;
        var rowBottom = rect.bottom + 16;
        var dm = leftGrid.querySelector('.danmakuContainer');
        var candidates = dm ? [dm] : [];
        for (var ci = 0; ci < leftGrid.children.length; ci++) candidates.push(leftGrid.children[ci]);
        for (var n = 0; n < candidates.length; n++) {
          var el = candidates[n];
          if (!styleVisible(el)) continue;
          var er = el.getBoundingClientRect();
          if (er.width > 4 && er.height > 4 && er.top >= rowTop && er.bottom <= rowBottom && er.right < rect.left + 1) {
            if (er.right > contentRight) contentRight = er.right;
          }
        }
      }
      var gap = (rect.left - 14) - Math.max(8, contentRight + 10);
      var raised = gap < 72;
      var edge = Math.min(vw, settledRect.right);
      var actionLeft = Infinity;
      var actionEls = best.querySelectorAll('[data-e2e="video-player-digg"], [data-e2e="feed-comment-icon"], [data-e2e="video-player-collect"], [data-e2e="video-player-share"], [data-e2e="video-avatar"]');
      for (var ai = 0; ai < actionEls.length; ai++) {
        var ar = actionEls[ai].getBoundingClientRect();
        if (ar.width > 0 && ar.height > 0 && ar.left > 0 && ar.right <= vw + 1 && ar.top < vh && ar.bottom > 0) actionLeft = Math.min(actionLeft, ar.left);
      }
      if (!isFinite(actionLeft)) actionLeft = Math.max(8, edge - 77);
      lastModalBar = {
        raised: raised,
        grid: grid,
        player: best,
        actionLeft: actionLeft
      };
      return lastModalBar;
    }
    function isOwnNode(node) {
      if (!node || !node.closest) return false;
      if (node.closest('#dwd-dock, #dwd-modal-btn-group, #dwd-modal-fs-btn, #dwd-modal-dl-btn, #dwd-modal-pip-btn, #dwd-ab-btn, #dwd-pip-btn, #dwd-fullscreen-btn, #dwd-settings-panel, #dwd-ab-panel, #dwd-vf-panel, #dwd-dl-panel, #dwd-live-rec-panel, #dwd-live-rec-toast, #dq-emoji-manager-host, #dwd-fav-archive-host, #dwd-im-react-panel, #dwd-im-react-progress, #dwd-imexp-panel, #dwd-im-menu-ext')) return true;
      if (node.closest('[title="保存当前作品（可选择内容）"], [title="功能开关"]')) return true;
      return false;
    }
    function isOccluded(el, rect) {
      if (!document.elementsFromPoint) return false;
      var stack = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height * 0.25);
      if (!stack || !stack.length) return false;
      for (var i = 0; i < stack.length; i++) {
        var node = stack[i];
        if (node === el || el.contains(node)) return false;
        if (isOwnNode(node)) continue;
        return true;
      }
      return false;
    }
    function findNativeSwitchRect(vw, vh) {
      var candidates = [];
      var nodes = document.querySelectorAll('.xgplayer-playswitch');
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (el.classList && el.classList.contains('filter-bg')) continue;
        if (!el.querySelector || !el.querySelector('[data-e2e="video-switch-prev-arrow"], [data-e2e="video-switch-next-arrow"]')) continue;
        if (!styleVisible(el)) continue;
        var r = el.getBoundingClientRect();
        if (r.width < 20 || r.height < 30 || clippedRatio(r, vw, vh) < 0.6) continue;
        candidates.push({ el: el, rect: r });
      }
      if (!candidates.length) {
        var arrows = document.querySelectorAll('[data-e2e="video-switch-prev-arrow"], [data-e2e="video-switch-next-arrow"]');
        var groups = new Map();
        for (var j = 0; j < arrows.length; j++) {
          var a = arrows[j];
          if (!styleVisible(a)) continue;
          var p = a.parentElement || a;
          if (!groups.has(p)) groups.set(p, []);
          groups.get(p).push(a);
        }
        groups.forEach(function (list) {
          var left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
          list.forEach(function (a) {
            var ar = a.getBoundingClientRect();
            left = Math.min(left, ar.left); top = Math.min(top, ar.top);
            right = Math.max(right, ar.right); bottom = Math.max(bottom, ar.bottom);
          });
          var rect = { left: left, top: top, right: right, bottom: bottom, width: right - left, height: bottom - top };
          if (rect.width >= 20 && rect.height >= 30 && clippedRatio(rect, vw, vh) >= 0.6) candidates.push({ el: null, rect: rect });
        });
      }
      candidates = candidates.filter(function (c) { return !c.el || !isOccluded(c.el, c.rect); });
      if (!candidates.length) return null;
      if (candidates.length === 1) return candidates[0];
      var vr = visibleVideoRect(vw, vh);
      var best = candidates[0], bestScore = Infinity;
      for (var k = 0; k < candidates.length; k++) {
        var c = candidates[k].rect;
        var score;
        if (vr) {
          var dx = Math.abs(c.left - vr.right);
          var dy = Math.abs((c.top + c.height / 2) - (vr.top + vr.height / 2));
          score = dx + dy * 0.25;
        } else {
          score = Math.abs((c.left + c.width / 2) - vw / 2) + Math.abs((c.top + c.height / 2) - vh / 2);
        }
        if (score < bestScore) { bestScore = score; best = candidates[k]; }
      }
      return best;
    }
    function placePanel(width, gap) {
      var vw = window.innerWidth || 0;
      if (vw <= 0) return 58;
      var colLeft = vw - api.right - 40;
      var colRight = vw - api.right;
      var maxRight = Math.max(12, vw - width - 12);
      if (colLeft - gap - width >= 12) return Math.min(maxRight, vw - (colLeft - gap));
      if (colRight + gap + width <= vw - 12) return Math.max(12, vw - (colRight + gap + width));
      return Math.max(12, Math.min(maxRight, 12));
    }
    function setVar(name, px) {
      if (document.documentElement) document.documentElement.style.setProperty(name, px.toFixed(1) + 'px');
    }
    function hasBlockingOverlay(vw, vh) {
      var p = '';
      try { p = String(window.location && window.location.pathname || ''); } catch (e) {}
      if (document.fullscreenElement) {
        var fsEl = document.fullscreenElement;
        var isPlayerFs = (fsEl.closest && fsEl.closest('.modalPlayer')) || (fsEl.querySelector && fsEl.querySelector('.xg-right-grid'));
        if (!isPlayerFs) return true;
      }
      if (typeof document.elementsFromPoint !== 'function') return false;
      var probes = [
        [Math.floor(vw * 0.5), Math.floor(vh * 0.5)],
        [Math.floor(vw * 0.15), Math.floor(vh * 0.5)]
      ];
      for (var pi = 0; pi < probes.length; pi++) {
        var stack;
        try { stack = document.elementsFromPoint(probes[pi][0], probes[pi][1]); } catch (e) { continue; }
        if (!stack || !stack.length) continue;
        for (var si = 0; si < stack.length; si++) {
          var node = stack[si];
          if (!node || node === document.body || node === document.documentElement) break;
          if (isOwnNode(node)) continue;
          var cur = node;
          for (var depth = 0; cur && cur !== document.body && cur !== document.documentElement && depth < 14; depth++, cur = cur.parentElement) {
            if (cur.classList && (cur.classList.contains('modalPlayer') || cur.classList.contains('isCssFullScreen') || cur.classList.contains('xgplayer-is-cssfullscreen'))) return false;
            if (/^\/chat(\/|$)/.test(p) && cur.classList && (cur.classList.contains('chatDark') || cur.classList.contains('chatLight'))) return false;
            if (cur.id === 'root' || cur.id === 'douyin-right-container' || cur.id === 'douyin-header') break;
            var cs;
            try { cs = getComputedStyle(cur); } catch (e) { continue; }
            if (cs.position !== 'fixed' || cs.pointerEvents === 'none') continue;
            var z = parseInt(cs.zIndex, 10);
            if (!Number.isFinite(z) || z < 50) continue;
            var r = cur.getBoundingClientRect();
            if (r.width >= vw * 0.85 && r.height >= vh * 0.85) {
              if (cur.querySelector && cur.querySelector('#douyin-right-container, .modalPlayer, .isCssFullScreen, .xgplayer-is-cssfullscreen')) return false;
              return true;
            }
          }
          break;
        }
      }
      return false;
    }
    function findRightDrawerOffset(vw, vh) {
      var p = '';
      try { p = String(window.location && window.location.pathname || ''); } catch (e) {}
      // On /video/ and /note/ detail pages, the static related-video column is an <aside>;
      // only shift the dock for an actual pop-out IM drawer ([data-e2e="im-dialog"]).
      var sel = /^\/(video|note)(\/|$)/.test(p) ? '[data-e2e="im-dialog"]' : 'aside, [data-e2e="im-dialog"]';
      var nodes = document.querySelectorAll(sel);
      var maxOffset = 0;
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!styleVisible(el)) continue;
        var r = el.getBoundingClientRect();
        if (r.width < 220 || r.width > vw * 0.65 || r.height < vh * 0.4) continue;
        if (r.right >= vw - 28 && r.left > vw * 0.3) {
          var off = vw - r.left;
          if (off > maxOffset) maxOffset = off;
        }
      }
      return maxOffset;
    }
    function isBrowseRoute() {
      var p = '';
      try { p = String(window.location && window.location.pathname || ''); } catch (e) {}
      return /^\/(jingxuan|search|user|chat)(\/|$)/.test(p);
    }
    function isLiveRouteNow() {
      var h = '', p = '', s = '';
      try {
        h = String(window.location && window.location.hostname || '');
        p = String(window.location && window.location.pathname || '');
        s = String(window.location && window.location.search || '');
      } catch (e) {}
      if (h === 'live.douyin.com') {
        if (/^\/\d{4,}/.test(p)) return true;
        return !!document.querySelector('[data-e2e="living-container"], #BottomLayout, .OperatingBarPluginContainer');
      }
      if (h === 'www.douyin.com') {
        if (/[?&]live_web_rid=\d+/.test(s) || /^\/live(\/|$)/.test(p)) return true;
        if (document.querySelector('[data-e2e="living-container"], .LivePlayer_LivingPlayer video, .xgplayer-live video')) return true;
        var aw = document.querySelector('[data-e2e="feed-active-video"]');
        if (aw && aw.querySelector && aw.querySelector("[data-e2e='feed-live'], .xgplayer-live, .LivePlayer_LivingPlayer")) return true;
      }
      return false;
    }
    function hasActiveVideo(vw, vh) {
      if (isBrowseRoute()) return false;
      var p = '';
      try { p = String(window.location && window.location.pathname || ''); } catch (e) {}
      var h = '';
      try { h = String(window.location && window.location.hostname || ''); } catch (e) {}
      if (/^\/note(\/|$)/.test(p)) return true;
      if (h === 'live.douyin.com' && /^\/\d{4,}/.test(p)) return true;
      var minArea = vw * vh * 0.16;
      var activeWrap = document.querySelector('[data-e2e="feed-active-video"]');
      if (activeWrap && styleVisible(activeWrap)) {
        var av = activeWrap.querySelector('video');
        if (av && av.isConnected) {
          var ar = av.getBoundingClientRect();
          if (ar.width >= 460 && ar.height >= 280 && (ar.width * ar.height) >= minArea && clippedRatio(ar, vw, vh) >= 0.3) return true;
        }
      }
      var vids = document.querySelectorAll('.xgplayer video, .douyin-player video');
      for (var i = 0; i < vids.length; i++) {
        var v = vids[i];
        if (!v.isConnected || !styleVisible(v)) continue;
        var r = v.getBoundingClientRect();
        if (r.width >= 480 && r.height >= 300 && (r.width * r.height) >= minArea && clippedRatio(r, vw, vh) >= 0.3) return true;
      }
      return false;
    }
    function ensureFloatStyle() {
      if (document.getElementById('dwd-float-layout-style')) return;
      var style = document.createElement('style');
      style.id = 'dwd-float-layout-style';
      style.textContent = [
        ':root {',
        '  --dwd-glass-bg: rgba(22, 24, 35, 0.78);',
        '  --dwd-glass-panel: rgba(22, 24, 35, 0.94);',
        '  --dwd-glass-border: rgba(255, 255, 255, 0.10);',
        '  --dwd-glass-border-hi: rgba(255, 255, 255, 0.16);',
        '  --dwd-item-hover: rgba(255, 255, 255, 0.11);',
        '  --dwd-accent: #fe2c55;',
        '  --dwd-accent-soft: rgba(254, 44, 85, 0.20);',
        '}',
        '#dwd-dock {',
        '  position: fixed; right: var(--dwd-float-right, 16px); bottom: var(--dwd-dock-bottom, 56px);',
        '  display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 4px;',
        '  border-radius: 13px; background: var(--dwd-glass-bg);',
        '  border: 1px solid var(--dwd-glass-border);',
        '  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.08);',
        '  backdrop-filter: blur(18px) saturate(160%); -webkit-backdrop-filter: blur(18px) saturate(160%);',
        '  z-index: 2147483645; opacity: 0.56;',
        '  transition: opacity 200ms ease, right var(--dwd-float-duration, 200ms) var(--dwd-float-ease, ease), bottom 180ms ease, padding 160ms ease, gap 160ms ease;',
        '}',
        '#dwd-dock.is-compact { gap: 1px; padding: 3px; border-radius: 11px; }',
        '#dwd-dock.is-compact #dwd-dock-video, #dwd-dock.is-compact #dwd-dock-global { gap: 1px; }',
        '#dwd-dock.is-compact #dwd-dock-sep { margin: 2px 0; width: 16px; }',
        '#dwd-dock.is-compact .dwd-dock-item { width: 26px; height: 26px; border-radius: 7px; }',
        '#dwd-dock.is-compact .dwd-dock-item svg { width: 15px; height: 15px; }',
        '#dwd-dock.is-compact .dwd-dock-badge { top: -4px; right: -6px; height: 12px; min-width: 12px; font-size: 8px; line-height: 12px; padding: 0 3px; }',
        '#dwd-dock:hover, #dwd-dock:focus-within, #dwd-dock.has-popup { opacity: 1; }',
        '#dwd-dock-video, #dwd-dock-global { display: flex; flex-direction: column; align-items: center; gap: 2px; }',
        '#dwd-dock-sep { width: 20px; height: 1px; margin: 3px 0; background: rgba(255, 255, 255, 0.12); flex: none; }',
        '#dwd-dock-sep.is-hidden { display: none; }',
        'html.dwd-mode-browse #dwd-dock-video, html.dwd-mode-browse #dwd-dock-sep { display: none !important; }',
        'html.dwd-mode-browse #dwd-dock { bottom: var(--dwd-dock-browse-bottom, 148px); }',
        'html.dwd-route-chat #dwd-dock { opacity: 0.30; }',
        'html.dwd-route-chat #dwd-dock:hover, html.dwd-route-chat #dwd-dock:focus-within, html.dwd-route-chat #dwd-dock.has-popup { opacity: 1; }',
        'html.dwd-route-live #dwd-ab-btn, html.dwd-route-live #dwd-dl-btn, html.dwd-route-live #dwd-fav-btn, html.dwd-route-live #dwd-emoji-btn { display: none !important; }',
        'html.dwd-hide-live-gift #BottomLayout, html.dwd-hide-live-gift [id*="BottomLayout"], html.dwd-hide-live-gift .OperatingBarPluginContainer, html.dwd-hide-live-gift #PlayerLayout + div:not(#BottomLayout):not(#RightPanelLayout) { display: none !important; height: 0 !important; min-height: 0 !important; max-height: 0 !important; padding: 0 !important; margin: 0 !important; overflow: hidden !important; }',
        'html.dwd-hide-live-gift #LeftBackgroundLayout { padding-bottom: 0 !important; margin-bottom: 0 !important; }',
        'html.dwd-hide-live-gift #LeftBackgroundLayout > #PlayerLayout { flex: 1 1 auto !important; min-height: 0 !important; }',
        'html.dwd-placement-modal #dwd-dock, html.dwd-opening-modal #dwd-dock, html.dwd-overlay-active #dwd-dock { display: none !important; }',
        'html.dwd-overlay-active .dwd-modal-btn-group, html.dwd-overlay-active .dwd-modal-bar-btn, html.dwd-overlay-active #dwd-ab-panel, html.dwd-overlay-active #dwd-vf-panel, html.dwd-overlay-active #dwd-settings-panel, html.dwd-overlay-active #dwd-dl-panel, html.dwd-overlay-active #dwd-dl-settings, html.dwd-overlay-active #dwd-fav-archive-host { display: none !important; }',
        '.dwd-dock-item {',
        '  position: relative; width: 32px; height: 32px; padding: 0; margin: 0; border: 0; border-radius: 9px;',
        '  display: inline-flex; align-items: center; justify-content: center; cursor: pointer;',
        '  background: transparent; color: rgba(255, 255, 255, 0.80); outline: none; user-select: none;',
        '  transition: background-color 150ms ease, color 150ms ease, transform 120ms cubic-bezier(0.2, 0.8, 0.2, 1), width 160ms ease, height 160ms ease;',
        '}',
        '.dwd-dock-item:hover, .dwd-dock-item:focus-visible { background: var(--dwd-item-hover); color: #ffffff; }',
        '.dwd-dock-item:active { transform: scale(0.91); }',
        '.dwd-dock-item:focus-visible { box-shadow: inset 0 0 0 1.5px rgba(254, 44, 85, 0.85); }',
        '.dwd-dock-item.is-active, .dwd-dock-item.is-open { background: var(--dwd-accent-soft); color: #ff5c7c; }',
        '.dwd-dock-item.is-hidden { display: none !important; }',
        '.dwd-dock-item svg { width: 17px; height: 17px; display: block; pointer-events: none; }',
        '.dwd-dock-badge {',
        '  position: absolute; top: -4px; right: -7px; min-width: 14px; height: 14px; padding: 0 3.5px;',
        '  border-radius: 999px; background: var(--dwd-accent); color: #fff; font: 700 8.5px/14px system-ui, sans-serif;',
        '  text-align: center; pointer-events: none; display: none; white-space: nowrap; font-variant-numeric: tabular-nums;',
        '  box-shadow: 0 0 0 1.5px rgba(22, 24, 35, 0.92), 0 1px 3px rgba(0, 0, 0, 0.45);',
        '}',
        '.dwd-dock-badge.is-show { display: block; }',
        '@media (prefers-reduced-motion: reduce) { #dwd-dock, .dwd-dock-item, .dwd-dock-item[data-tip]::after, .dwd-modal-bar-btn { transition: none !important; } }',
        '.dwd-dock-item[data-tip]::after {',
        '  content: attr(data-tip); position: absolute; right: calc(100% + 10px); top: 50%; transform: translateY(-50%) translateX(4px);',
        '  padding: 5px 9px; border-radius: 8px; white-space: nowrap; pointer-events: none; opacity: 0;',
        '  background: rgba(18, 20, 30, 0.94); color: rgba(255, 255, 255, 0.94);',
        '  border: 1px solid rgba(255, 255, 255, 0.12); box-shadow: 0 8px 22px rgba(0, 0, 0, 0.45);',
        '  font: 500 12px/1.2 "Segoe UI Variable", "Microsoft YaHei UI", system-ui, sans-serif;',
        '  transition: opacity 140ms ease, transform 140ms ease; transition-delay: 0ms;',
        '}',
        '.dwd-dock-item[data-tip]:hover::after, .dwd-dock-item[data-tip]:focus-visible::after {',
        '  opacity: 1; transform: translateY(-50%) translateX(0); transition-delay: 180ms;',
        '}',
        '.dwd-modal-btn-group {',
        '  display: none; align-items: center; justify-content: center; align-self: center;',
        '  flex: 0 0 auto; gap: 4px; height: 28px; margin: 0 6px; padding: 0;',
        '  vertical-align: middle; box-sizing: border-box;',
        '}',
        'html.dwd-placement-modal .dwd-modal-btn-group.is-inline { display: inline-flex; }',
        'html.dwd-placement-modal.dwd-modal-btn-raised .dwd-modal-btn-group.is-inline { gap: 2px; height: 24px; margin: 0 4px; }',
        '.dwd-modal-bar-btn {',
        '  display: none; align-items: center; justify-content: center; align-self: center; flex: 0 0 28px;',
        '  width: 28px; height: 28px; padding: 0; margin: 0; border: 0; line-height: 1;',
        '  border-radius: 6px; background: transparent; color: rgba(255, 255, 255, 0.9);',
        '  cursor: pointer; outline: none; vertical-align: middle; user-select: none; box-sizing: border-box;',
        '  transition: background-color 140ms ease, color 140ms ease, transform 120ms cubic-bezier(0.2, 0.8, 0.2, 1);',
        '}',
        '.dwd-modal-bar-btn:active { transform: scale(0.91); }',
        '.dwd-modal-bar-btn:hover { background: rgba(255, 255, 255, .14); color: #fff; }',
        '.dwd-modal-bar-btn.is-active { background: var(--dwd-accent-soft, rgba(254, 44, 85, 0.22)); color: #ff5c7c; }',
        '.dwd-modal-bar-btn.is-hidden { display: none !important; }',
        '.dwd-modal-bar-btn:focus-visible { box-shadow: inset 0 0 0 1.5px rgba(254, 44, 85, .85); }',
        '.dwd-modal-bar-btn svg { width: 16px; height: 16px; display: block; flex: none; pointer-events: none; }',
        'html.dwd-placement-modal .dwd-modal-btn-group.is-inline .dwd-modal-bar-btn:not(.is-hidden),',
        'html.dwd-placement-modal .dwd-modal-bar-btn.is-inline:not(.is-hidden) { display: inline-flex; }',
        'html.dwd-placement-modal.dwd-modal-btn-raised .dwd-modal-bar-btn.is-inline { width: 24px; height: 24px; flex: 0 0 24px; }',
        'html.dwd-placement-modal.dwd-modal-btn-raised .dwd-modal-bar-btn.is-inline svg { width: 15px; height: 15px; }',
        'html.dwd-placement-modal .xg-right-grid { align-items: center; }',
        'html.dwd-placement-modal .xg-right-grid .xgplayer-immersive-switch-setting,',
        'html.dwd-placement-modal .xg-right-grid .immersive-switch { margin-left: 2px !important; align-self: center !important; }',
        '.xgplayer-fullscreen { display: none !important; }',
        'html.dwd-placement-modal .xg-right-grid .automatic-continuous { margin-left: 2px !important; align-self: center !important; }',
        'html.dwd-placement-modal #dwd-ab-panel, html.dwd-placement-modal #dwd-vf-panel, html.dwd-placement-modal #dwd-settings-panel, html.dwd-placement-modal #dwd-fav-archive-host { display: none !important; }',
        'html.dwd-opening-modal .dwd-modal-btn-group, html.dwd-opening-modal .dwd-modal-bar-btn, html.dwd-opening-modal #dwd-ab-panel, html.dwd-opening-modal #dwd-vf-panel, html.dwd-opening-modal #dwd-settings-panel, html.dwd-opening-modal #dwd-fav-archive-host { display: none !important; }',
        '.dwd-im-ext-bar {',
        '  display: flex; align-items: center; gap: 2px; padding: 6px 8px; margin-top: 2px;',
        '  border-top: 1px solid rgba(255, 255, 255, 0.08); background: transparent;',
        '}',
        '.dwd-im-ext-btn {',
        '  appearance: none; border: 0; flex: 1 1 auto; height: 28px; padding: 0 8px; border-radius: 7px;',
        '  display: inline-flex; align-items: center; justify-content: center; gap: 4px; cursor: pointer;',
        '  background: transparent; color: rgba(255, 255, 255, 0.84); white-space: nowrap;',
        '  font: 500 12px/1 "Segoe UI Variable", "Microsoft YaHei UI", system-ui, sans-serif;',
        '  transition: background-color 140ms ease, color 140ms ease;',
        '}',
        '.dwd-im-ext-btn:hover { background: rgba(255, 255, 255, 0.10); color: #ffffff; }',
        '.dwd-im-ext-btn.is-active { background: var(--dwd-accent-soft, rgba(254, 44, 85, 0.22)); color: #ff5c7c; }',
        '.dwd-im-ext-btn svg { width: 13px; height: 13px; display: block; flex: none; pointer-events: none; }'
      ].join('\n');
      (document.head || document.documentElement).appendChild(style);
    }
    function readMotion() {
      var duration = '200ms', easing = 'ease';
      var rc = document.getElementById('douyin-right-container');
      if (rc) {
        try {
          var cs = getComputedStyle(rc);
          var ds = String(cs.transitionDuration || '').split(',')[0].trim();
          if (/^\d*\.?\d+m?s$/.test(ds) && parseFloat(ds) > 0) duration = ds;
          var tf = String(cs.transitionTimingFunction || '').split(',')[0].trim();
          if (tf) easing = tf;
        } catch (e) {}
      }
      return { duration: duration, easing: easing };
    }
    function durationMs(value) {
      var s = String(value || '').trim();
      var n = parseFloat(s);
      if (!Number.isFinite(n)) return 200;
      return s.indexOf('ms') >= 0 ? n : n * 1000;
    }
    function sync(force, immediate) {
      var vw = window.innerWidth || 0, vh = window.innerHeight || 0;
      if (!vw || !vh) return;
      var target = 16;
      var modalBar = findModalBar(vw, vh);
      var placement = 'default';
      var hit = null;
      var drawerOffset = 0;
      var overlayBlocked = !modalBar && hasBlockingOverlay(vw, vh);
      if (overlayBlocked) {
        placement = 'overlay';
      } else if (modalBar) {
        placement = 'modal';
      } else {
        var detailPath = '';
        try { detailPath = String(window.location && window.location.pathname || ''); } catch (e) {}
        var isDetailRoute = /^\/(video|note)(\/|$)/.test(detailPath);
        hit = isDetailRoute ? null : findNativeSwitchRect(vw, vh);
        if (hit) {
          placement = 'switch';
          var nativeRight = null;
          if (hit.el) {
            try {
              var cssRight = getComputedStyle(hit.el).right;
              var parsedRight = parseFloat(cssRight);
              if (/px$/.test(cssRight) && Number.isFinite(parsedRight)) nativeRight = parsedRight;
            } catch (e) {}
          }
          if (nativeRight !== null) target = nativeRight + 1;
          else target = vw - (hit.rect.left + hit.rect.width / 2) - 17;
          target = Math.max(6, Math.min(vw - 34 - 6, target));
        } else {
          drawerOffset = findRightDrawerOffset(vw, vh);
          if (drawerOffset > 0) {
            placement = 'drawer';
            target = Math.max(16, Math.min(vw - 56, drawerOffset + 16));
          }
        }
      }
      var hasNative = !!hit;
      var activeVideoPresent = placement === 'modal' || hasNative || hasActiveVideo(vw, vh);
      var mode = placement === 'overlay' ? 'overlay' : (placement === 'modal' ? 'modal' : (activeVideoPresent ? 'feed' : 'browse'));
      var prevPlacement = api.placement;
      var prevMode = api.mode;
      api.placement = placement;
      api.mode = mode;
      var root = document.documentElement;
      if (root) {
        var isModal = placement === 'modal';
        var isOverlay = placement === 'overlay';
        root.classList.toggle('dwd-placement-modal', isModal);
        root.classList.toggle('dwd-overlay-active', isOverlay);
        root.classList.toggle('dwd-mode-feed', mode === 'feed');
        root.classList.toggle('dwd-mode-browse', mode === 'browse');
        var dockNode = document.getElementById('dwd-dock');
        if (placement === 'switch' && hit && hit.rect) {
          var availBelow = vh - hit.rect.bottom - 12;
          var visCount = 8;
          if (dockNode && dockNode.querySelectorAll) {
            var visItems = dockNode.querySelectorAll('.dwd-dock-item:not(.is-hidden)');
            if (visItems && visItems.length > 0) visCount = visItems.length;
          }
          var normalH = visCount * 32 + Math.max(0, visCount - 1) * 2 + 18;
          var compactH = visCount * 26 + Math.max(0, visCount - 1) * 1 + 12;
          var useCompact = availBelow < normalH + 12;
          if (dockNode) dockNode.classList.toggle('is-compact', useCompact);
          var estH = useCompact ? compactH : normalH;
          var targetBottom = Math.max(8, Math.min(56, Math.floor(vh - hit.rect.bottom - estH - 12)));
          setVar('--dwd-dock-bottom', targetBottom);
        } else {
          if (dockNode) dockNode.classList.remove('is-compact');
          setVar('--dwd-dock-bottom', 56);
        }
        var pNow = '';
        try { pNow = String(window.location && window.location.pathname || ''); } catch (e) {}
        var isChatRoute = /^\/chat(\/|$)/.test(pNow);
        var isLiveRoute = isLiveRouteNow();
        root.classList.toggle('dwd-route-chat', isChatRoute);
        root.classList.toggle('dwd-route-live', isLiveRoute);
        if (isLiveRoute) requestScriptGroup('live');
        if (isChatRoute || hasVisibleImContainer()) {
          requestScriptGroup('im');
        }
        var hideGiftOn = !!(window.__DY_PREFS && window.__DY_PREFS.hideLiveGiftBar === true);
        root.classList.toggle('dwd-hide-live-gift', hideGiftOn);
        if (isChatRoute && dockNode) dockNode.classList.add('is-compact');
        setVar('--dwd-dock-browse-bottom', isChatRoute ? 92 : 148);
        root.classList.toggle('dwd-modal-btn-raised', !!(isModal && modalBar && modalBar.raised));
        if (isModal) {
          if (openingTimer) { clearTimeout(openingTimer); openingTimer = 0; }
          root.classList.remove('dwd-opening-modal');
          bindMutationTargets();
        }
        var emojiHost = document.getElementById('dq-emoji-manager-host');
        if (emojiHost) emojiHost.classList.toggle('dwd-modal-hidden', isModal || isOverlay);
        if (isModal && emojiHost) emojiHost.classList.remove('dwd-opening-hidden');
        if (isModal && modalBar) {
          mountModalButtonsInline(modalBar.grid);
          var clampedModalDl = Math.max(12, Math.min(vw - 266, vw - (modalBar.actionLeft - 12)));
          api.panelDlRight = clampedModalDl;
          setVar('--dwd-panel-dl-right', api.panelDlRight);
        } else {
          mountModalButtonsInline(null);
        }
      }
      if (placement !== prevPlacement || mode !== prevMode) {
        window.dispatchEvent(new CustomEvent('dwd-float-placement', { detail: { placement: placement, mode: mode } }));
      }
      var motion = readMotion();
      var targetChanged = Math.abs(target - api.right) > 0.2;
      if (!force && !targetChanged && vw === lastW && vh === lastH && placement === prevPlacement) return;
      var animate = !immediate && placement !== 'modal' && prevPlacement !== 'modal' && targetChanged && vw === lastW && vh === lastH;
      lastW = vw; lastH = vh;
      api.hasNative = hasNative;
      api.right = target;
      api.panelRight = placePanel(360, 12);
      api.panelAbRight = placePanel(276, 12);
      api.panelDlRight = placement === 'modal' && modalBar ? Math.max(12, Math.min(vw - 266, vw - (modalBar.actionLeft - 12))) : placePanel(254, 12);
      if (document.documentElement) {
        document.documentElement.style.setProperty('--dwd-float-duration', animate ? motion.duration : '0s');
        document.documentElement.style.setProperty('--dwd-float-ease', motion.easing);
      }
      setVar('--dwd-float-right', api.right);
      setVar('--dwd-panel-right', api.panelRight);
      setVar('--dwd-panel-ab-right', api.panelAbRight);
      setVar('--dwd-panel-dl-right', api.panelDlRight);
      if (placement === 'modal') {
        nativeMovingUntil = 0;
        clearTimeout(motionTimer);
      }
      if (animate) {
        clearTimeout(motionTimer);
        nativeMovingUntil = performance.now() + durationMs(motion.duration) + 80;
        motionTimer = setTimeout(function () {
          nativeMovingUntil = 0;
          sync(true, false);
        }, durationMs(motion.duration) + 90);
      }
    }
    api.isInZone = function (x, y) {
      var vw = window.innerWidth || 0, vh = window.innerHeight || 0;
      var colLeft = vw - api.right - 40;
      var colRight = vw - api.right;
      return x >= colLeft - 56 && x <= colRight + 56 && y > vh - 400;
    };
    function scheduleSync() {
      if (syncFrame) return;
      syncFrame = requestAnimationFrame(function () {
        syncFrame = 0;
        if (performance.now() >= nativeMovingUntil) sync(false, false);
      });
    }
    function bindMutationTargets() {
      if (!window.MutationObserver) return;
      var nodes = [
        document.getElementById('douyin-right-container'),
        document.querySelector('.parent-route-container'),
        document.getElementById('im-entry-vmok-popup-portal'),
        document.querySelector('[data-e2e="im-dialog"]'),
        document.fullscreenElement
      ].concat([].slice.call(document.querySelectorAll('.xgplayer-playswitch, .xgplayer-controls, .xgplayer, [data-e2e="feed-active-video"]')));
      nodes.forEach(function (node) {
        if (!node) return;
        if (observedNodes instanceof WeakSet) {
          if (observedNodes.has(node)) return;
          observedNodes.add(node);
        } else {
          if (observedNodes.indexOf(node) >= 0) return;
          observedNodes.push(node);
        }
        if (!window.__DWD_FLOAT_OBSERVER__) {
          window.__DWD_FLOAT_OBSERVER__ = new MutationObserver(scheduleSync);
        }
        window.__DWD_FLOAT_OBSERVER__.observe(node, { attributes: true, attributeFilter: ['style', 'class', 'data-e2e'] });
      });
      if (window.__DWD_FLOAT_RO__) {
        [].slice.call(document.querySelectorAll('aside, [data-e2e="im-dialog"]')).forEach(function (aside) {
          if (observedAsides) {
            if (observedAsides.has(aside)) return;
            observedAsides.add(aside);
          }
          window.__DWD_FLOAT_RO__.observe(aside);
        });
      }
    }
    api.refresh = function () { sync(true, true); };
    function onTransition(ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      var drawer = t.tagName === 'ASIDE' || !!t.closest('aside');
      if (t.id === 'douyin-right-container' || drawer || t.closest('.xgplayer-playswitch')) {
        if (ev.type === 'transitionend' || ev.type === 'transitioncancel') {
          nativeMovingUntil = 0;
          sync(false, false);
        } else {
          sync(false, false);
        }
      }
    }
    function boot() {
      ensureFloatStyle();
      bindMutationTargets();
      sync(true, true);
      if (window.MutationObserver && document.body && !window.__DWD_BODY_PORTAL_OBS__) {
        // Watch only direct children of body so React portal lightboxes/dialogs trigger instant sync.
        window.__DWD_BODY_PORTAL_OBS__ = new MutationObserver(scheduleSync);
        window.__DWD_BODY_PORTAL_OBS__.observe(document.body, { childList: true });
      }
      if (window.ResizeObserver && document.body) {
        if (!window.__DWD_FLOAT_RO__) {
          window.__DWD_FLOAT_RO__ = new ResizeObserver(function () {
            bindMutationTargets();
            if (performance.now() >= nativeMovingUntil) scheduleSync();
          });
        }
        window.__DWD_FLOAT_RO__.observe(document.body);
        var rc = document.getElementById('douyin-right-container');
        if (rc) window.__DWD_FLOAT_RO__.observe(rc);
        [].slice.call(document.querySelectorAll('aside')).forEach(function (aside) {
          window.__DWD_FLOAT_RO__.observe(aside);
        });
      }
    }
    if (document.documentElement) ensureFloatStyle();
    sync(true, true);
    document.addEventListener('transitionrun', onTransition, true);
    document.addEventListener('transitionstart', onTransition, true);
    document.addEventListener('transitionend', onTransition, true);
    document.addEventListener('transitioncancel', onTransition, true);
    ['play', 'playing', 'pause', 'loadedmetadata', 'loadeddata'].forEach(function (type) {
      document.addEventListener(type, function () {
        if (api.placement === 'modal') bindMutationTargets();
        scheduleSync();
      }, true);
    });
    var wheelTimer1 = 0, wheelTimer2 = 0;
    document.addEventListener('wheel', function () {
      if (api.placement !== 'modal') return;
      if (wheelTimer1) clearTimeout(wheelTimer1);
      if (wheelTimer2) clearTimeout(wheelTimer2);
      wheelTimer1 = setTimeout(function () { wheelTimer1 = 0; bindMutationTargets(); scheduleSync(); }, 120);
      wheelTimer2 = setTimeout(function () { wheelTimer2 = 0; bindMutationTargets(); scheduleSync(); }, 340);
    }, { capture: true, passive: true });
    document.addEventListener('pointerdown', function (ev) {
      var t = ev.target;
      if (t && t.closest && api.placement !== 'modal' && t.closest('aside, [data-e2e="im-dialog"]')) {
        var root = document.documentElement;
        if (root) root.classList.add('dwd-opening-modal');
        var host = document.getElementById('dq-emoji-manager-host');
        if (host) host.classList.add('dwd-opening-hidden');
        if (openingTimer) clearTimeout(openingTimer);
        openingTimer = setTimeout(function () {
          openingTimer = 0;
          var r = document.documentElement;
          if (r) r.classList.remove('dwd-opening-modal');
          var h = document.getElementById('dq-emoji-manager-host');
          if (h) h.classList.remove('dwd-opening-hidden');
          scheduleSync();
        }, 500);
        scheduleSync();
      }
      setTimeout(scheduleSync, 40);
      setTimeout(scheduleSync, 180);
    }, true);
    var lastPointerSync = 0;
    document.addEventListener('pointermove', function () {
      if (api.placement !== 'modal') return;
      var now = performance.now();
      if (now - lastPointerSync < 90) return;
      lastPointerSync = now;
      scheduleSync();
    }, { capture: true, passive: true });
    document.addEventListener('keydown', function (ev) {
      if (ev && !ev.isComposing && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey && String(ev.key || '').toLowerCase() === 'h') {
        var target = ev.target;
        var tag = target && target.tagName ? String(target.tagName).toUpperCase() : '';
        var editable = !!(target && (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable || (target.closest && target.closest('input, textarea, [contenteditable="true"]'))));
        if (!editable) {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
          return;
        }
      }
      if (api.placement === 'modal') {
        setTimeout(scheduleSync, 80);
        setTimeout(scheduleSync, 260);
      }
    }, true);
    document.addEventListener('fullscreenchange', function () {
      nativeMovingUntil = 0;
      sync(true, true);
    });
    window.addEventListener('resize', function () { nativeMovingUntil = 0; sync(true, true); }, { passive: true });
    window.addEventListener('popstate', function () { setTimeout(function () { sync(true, true); bindMutationTargets(); }, 300); });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
    window.addEventListener('load', function () { bindMutationTargets(); sync(true, true); }, { once: true });
    setInterval(function () {
      if (document.hidden) return;
      bindMutationTargets();
      if (performance.now() >= nativeMovingUntil) sync(false, false);
    }, 800);
  })();

  // Unified dark-glass companion dock shared by all non-official tools.
  (function installCompanionDock() {
    if (window.__DWD_DOCK__) return;
    var dockEl = null, videoGroup = null, sepEl = null, globalGroup = null;
    var items = new Map();
    var openPopups = new Set();
    var modalBtns = sharedModalBtns;

    function ensureDock() {
      if (dockEl && dockEl.isConnected) return dockEl;
      if (!document.documentElement) return null;
      dockEl = document.createElement('div');
      dockEl.id = 'dwd-dock';
      dockEl.setAttribute('role', 'toolbar');
      dockEl.setAttribute('aria-label', '抖音桌面辅助工具栏');
      videoGroup = document.createElement('div');
      videoGroup.id = 'dwd-dock-video';
      sepEl = document.createElement('div');
      sepEl.id = 'dwd-dock-sep';
      sepEl.className = 'is-hidden';
      globalGroup = document.createElement('div');
      globalGroup.id = 'dwd-dock-global';
      dockEl.appendChild(videoGroup);
      dockEl.appendChild(sepEl);
      dockEl.appendChild(globalGroup);
      document.documentElement.appendChild(dockEl);
      return dockEl;
    }

    function syncSeparator() {
      if (!sepEl || !videoGroup || !globalGroup) return;
      var hasVideo = false, hasGlobal = false;
      items.forEach(function (entry) {
        if (!entry.el || entry.el.classList.contains('is-hidden')) return;
        if (entry.group === 'video') hasVideo = true;
        else hasGlobal = true;
      });
      sepEl.classList.toggle('is-hidden', !(hasVideo && hasGlobal));
    }

    function insertSorted(parent, entry) {
      var children = parent.children;
      for (var i = 0; i < children.length; i++) {
        var o = Number(children[i].dataset.dwdOrder || 0);
        if (entry.order < o) {
          parent.insertBefore(entry.el, children[i]);
          return;
        }
      }
      parent.appendChild(entry.el);
    }

    function applyPatch(entry, patch) {
      if (!entry || !entry.el || !patch) return;
      var el = entry.el;
      var mb = modalBtns[entry.id] || null;
      if (typeof patch.visible === 'boolean') {
        el.classList.toggle('is-hidden', !patch.visible);
        if (mb) mb.classList.toggle('is-hidden', !patch.visible);
      }
      if (typeof patch.active === 'boolean') {
        el.classList.toggle('is-active', patch.active);
        if (mb) mb.classList.toggle('is-active', patch.active);
      }
      if (typeof patch.open === 'boolean') el.classList.toggle('is-open', patch.open);
      if (typeof patch.tip === 'string') {
        el.setAttribute('data-tip', patch.tip);
        el.setAttribute('aria-label', patch.ariaLabel || patch.tip);
      }
      if (typeof patch.ariaLabel === 'string') el.setAttribute('aria-label', patch.ariaLabel);
      if (typeof patch.ariaPressed === 'string') {
        el.setAttribute('aria-pressed', patch.ariaPressed);
        if (mb) mb.setAttribute('aria-pressed', patch.ariaPressed);
      }
      if (typeof patch.ariaExpanded === 'string') el.setAttribute('aria-expanded', patch.ariaExpanded);
      if (typeof patch.iconHtml === 'string') {
        entry.iconWrap.innerHTML = patch.iconHtml;
        if (mb) mb.innerHTML = patch.iconHtml;
      }
      if (patch.badge !== undefined) {
        var text = String(patch.badge || '').trim();
        entry.badgeEl.textContent = text;
        entry.badgeEl.classList.toggle('is-show', !!text);
      }
      if (mb && typeof patch.tip === 'string') {
        mb.title = patch.tip;
        mb.setAttribute('aria-label', patch.ariaLabel || patch.tip);
      }
      syncSeparator();
    }

    function ensureModalButton(id, iconHtml, tip, onClick) {
      var domId = id === 'fullscreen' ? 'dwd-modal-fs-btn' : (id === 'download' ? 'dwd-modal-dl-btn' : (id === 'pip' ? 'dwd-modal-pip-btn' : ''));
      if (!domId || !document.documentElement) return null;
      if (modalBtns[id] && modalBtns[id].isConnected) return modalBtns[id];
      var mb = document.createElement('button');
      mb.type = 'button';
      mb.id = domId;
      mb.className = 'dwd-modal-bar-btn';
      mb.title = tip || '';
      mb.setAttribute('aria-label', tip || id);
      mb.innerHTML = iconHtml || '';
      ['pointerdown', 'mousedown'].forEach(function (evName) {
        mb.addEventListener(evName, function (ev) { ev.stopPropagation(); }, false);
      });
      mb.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof onClick === 'function') onClick(ev);
      });
      document.documentElement.appendChild(mb);
      modalBtns[id] = mb;
      return mb;
    }

    window.__DWD_DOCK__ = {
      register: function (spec) {
        if (!spec || !spec.id) return null;
        ensureDock();
        if (items.has(spec.id)) {
          var existing = items.get(spec.id);
          if (typeof spec.onClick === 'function') existing.onClick = spec.onClick;
          applyPatch(existing, spec);
          return existing.el;
        }
        var btnEl = document.createElement('button');
        btnEl.type = 'button';
        btnEl.id = spec.domId || ('dwd-dock-' + spec.id);
        btnEl.className = 'dwd-dock-item';
        btnEl.dataset.dwdOrder = String(spec.order || 50);
        var iconWrap = document.createElement('span');
        iconWrap.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;pointer-events:none;';
        var badgeEl = document.createElement('span');
        badgeEl.className = 'dwd-dock-badge';
        btnEl.appendChild(iconWrap);
        btnEl.appendChild(badgeEl);
        var entry = {
          id: spec.id,
          group: spec.group === 'video' ? 'video' : 'global',
          order: Number(spec.order || 50),
          el: btnEl,
          iconWrap: iconWrap,
          badgeEl: badgeEl,
          onClick: typeof spec.onClick === 'function' ? spec.onClick : null
        };
        btnEl.addEventListener('click', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          if (typeof entry.onClick === 'function') entry.onClick(ev);
        });
        items.set(spec.id, entry);
        insertSorted(entry.group === 'video' ? videoGroup : globalGroup, entry);
        if (spec.id === 'fullscreen' || spec.id === 'download' || spec.id === 'pip') {
          ensureModalButton(spec.id, spec.iconHtml, spec.tip, spec.onClick);
          if (window.__DWD_FLOAT_LAYOUT__ && window.__DWD_FLOAT_LAYOUT__.placement === 'modal' && typeof window.__DWD_FLOAT_LAYOUT__.refresh === 'function') {
            window.__DWD_FLOAT_LAYOUT__.refresh();
          }
        }
        applyPatch(entry, spec);
        return btnEl;
      },
      update: function (id, patch) {
        if (items.has(id)) applyPatch(items.get(id), patch);
      },
      setPopupOpen: function (id, isOpen) {
        if (isOpen) openPopups.add(id);
        else openPopups.delete(id);
        if (dockEl) dockEl.classList.toggle('has-popup', openPopups.size > 0);
        if (items.has(id)) applyPatch(items.get(id), { open: !!isOpen });
      },
      getEl: function () { return ensureDock(); }
    };

    // Shared inline extension bar mounted inside Douyin's native IM context menu card (.MessageOperatePopBodycontainer).
    if (!window.__DWD_IM_MENU_EXT__) {
      window.__DWD_IM_MENU_EXT__ = {
        ensureBar: function (popEl) {
          if (!popEl || !popEl.querySelector) return null;
          var host = popEl.querySelector('.MessageOperatePopBodycontainer') || popEl;
          var bar = host.querySelector('#dwd-im-menu-ext');
          if (!bar) {
            bar = document.createElement('div');
            bar.id = 'dwd-im-menu-ext';
            bar.className = 'dwd-im-ext-bar';
            ['pointerdown', 'mousedown'].forEach(function (evName) {
              bar.addEventListener(evName, function (ev) {
                ev.stopPropagation();
              }, false);
            });
            host.appendChild(bar);
          }
          return bar;
        },
        registerItem: function (popEl, spec) {
          if (!spec || !spec.id) return null;
          var bar = this.ensureBar(popEl);
          if (!bar) return null;
          var btn = bar.querySelector('[data-dwd-ext-id="' + spec.id + '"]');
          var order = Number(spec.order || 50);
          if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'dwd-im-ext-btn';
            btn.setAttribute('data-dwd-ext-id', spec.id);
            btn.dataset.dwdOrder = String(order);
            var inserted = false;
            var children = bar.children;
            for (var i = 0; i < children.length; i++) {
              if (order < Number(children[i].dataset.dwdOrder || 0)) {
                bar.insertBefore(btn, children[i]);
                inserted = true;
                break;
              }
            }
            if (!inserted) bar.appendChild(btn);
          }
          btn.title = spec.title || spec.label || '';
          btn.classList.toggle('is-active', !!spec.active);
          var icon = spec.iconHtml || '';
          var html = icon + '<span>' + String(spec.label || '') + '</span>';
          if (btn.getAttribute('data-dwd-html') !== html) {
            btn.innerHTML = html;
            btn.setAttribute('data-dwd-html', html);
          }
          btn._dwdExtClick = spec.onClick || null;
          if (!btn._dwdExtBound) {
            btn._dwdExtBound = true;
            btn.addEventListener('click', function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              ev.stopImmediatePropagation();
              if (typeof btn._dwdExtClick === 'function') btn._dwdExtClick(ev);
            });
          }
          return btn;
        }
      };
    }
  })();

  function closePanel() {
    if (panel && panel.style.display === 'flex') {
      cancelShortcutRecording();
      panel.style.display = 'none';
      if (window.__DWD_DOCK__) window.__DWD_DOCK__.setPopupOpen('settings', false);
    }
  }

  function readDisabled() {
    var p = window.__DY_PREFS;
    return (p && Array.isArray(p.disabled_scripts)) ? p.disabled_scripts.slice() : [];
  }

  var activeTab = 'general', shortcutRecording = false, fsBtn = null;
  var shortcutKeyBtn = null, shortcutResetBtn = null, shortcutHintEl = null;

  var PANEL_CSS = `
    #dwd-settings-panel, #dwd-settings-panel * { box-sizing: border-box; }
    #dwd-settings-panel {
      position: fixed; right: var(--dwd-panel-right, 58px); bottom: 102px; width: 360px; height: 500px;
      max-width: calc(100vw - 84px); max-height: calc(100vh - 120px);
      display: none; flex-direction: column; overflow: hidden;
      padding: 0; color: #f3f4f7; text-align: left; letter-spacing: normal;
      background: var(--dwd-glass-panel, rgba(22, 24, 35, .95));
      backdrop-filter: blur(20px) saturate(160%); -webkit-backdrop-filter: blur(20px) saturate(160%);
      border: 1px solid var(--dwd-glass-border, rgba(255, 255, 255, .10)); border-radius: 14px;
      box-shadow: 0 0 0 1px rgba(0, 0, 0, .28), 0 16px 40px -8px rgba(0, 0, 0, .52);
      font: 13px/1.5 "Segoe UI Variable", "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif;
      -webkit-font-smoothing: antialiased; z-index: 2147483647;
      transition: right var(--dwd-float-duration, 200ms) var(--dwd-float-ease, ease);
    }
    #dwd-settings-panel button { font-family: inherit; }
    #dwd-settings-panel button:focus-visible { outline: 2px solid rgba(254, 44, 85, .8); outline-offset: 2px; }
    .dwd-set-head { display: flex; align-items: center; justify-content: space-between; padding: 14px 14px 10px 18px; }
    .dwd-set-title { margin: 0; color: #f8f9fc; font-size: 16px; line-height: 1.25; font-weight: 600; letter-spacing: .01em; }
    .dwd-set-close {
      appearance: none; border: 0; width: 32px; height: 32px; padding: 0; display: inline-flex;
      align-items: center; justify-content: center; border-radius: 8px; cursor: pointer;
      color: #a9b0c2; background: transparent; transition: color .15s, background-color .15s;
    }
    .dwd-set-close:hover { color: #fff; background: rgba(255, 255, 255, .08); }
    .dwd-set-close svg { width: 15px; height: 15px; display: block; }
    .dwd-set-tabs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 2px; padding: 0 10px; border-bottom: 1px solid rgba(255, 255, 255, .08); }
    .dwd-set-tab {
      appearance: none; border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px; padding: 8px 0 10px;
      color: #9296a4; background: transparent; cursor: pointer; font-size: 13px; line-height: 1.2; font-weight: 500;
      transition: color .15s, border-color .15s;
    }
    .dwd-set-tab:hover { color: #dcdee6; }
    .dwd-set-tab[aria-selected="true"] { color: #fff; border-bottom-color: #fe2c55; font-weight: 600; }
    .dwd-set-body { flex: 1 1 auto; min-height: 0; padding: 14px 16px 16px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, .18) transparent; }
    .dwd-set-body::-webkit-scrollbar { width: 6px; }
    .dwd-set-body::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, .16); border-radius: 6px; }
    .dwd-set-page { display: none; }
    .dwd-set-page[data-active="true"] { display: block; }
    .dwd-set-section + .dwd-set-section { margin-top: 16px; padding-top: 14px; border-top: 1px solid rgba(255, 255, 255, .075); }
    .dwd-set-section-title { margin: 0 0 6px; color: #f4f5f8; font-size: 14px; line-height: 1.35; font-weight: 650; }
    .dwd-set-lead, .dwd-set-note, .dwd-set-status, .dwd-set-hint { margin: 0; color: #979ba9; font-size: 13px; line-height: 1.5; }
    .dwd-set-lead { margin-bottom: 8px; }
    .dwd-set-note { margin-top: 8px; }
    .dwd-set-status { margin-top: 8px; word-break: break-word; }
    .dwd-set-hint { margin-top: 8px; min-height: 20px; }
    .is-success { color: #a7f3c3 !important; }
    .is-error { color: #ff8ca4 !important; }
    .is-warning { color: #fde68a !important; }
    .dwd-set-status.is-success::before, .dwd-set-status.is-error::before, .dwd-set-status.is-warning::before {
      content: ""; display: inline-block; width: 6px; height: 6px; border-radius: 999px; margin-right: 6px; vertical-align: middle;
    }
    .dwd-set-status.is-success::before { background: #4ade80; }
    .dwd-set-status.is-error::before { background: #ff6b81; }
    .dwd-set-status.is-warning::before { background: #fbbf24; }
    .dwd-set-check { display: flex; align-items: center; gap: 10px; min-height: 32px; padding: 5px 4px; border-radius: 8px; cursor: pointer; user-select: none; transition: background-color .12s; }
    .dwd-set-check:hover, .dwd-set-enh-row:hover { background: rgba(255, 255, 255, .055); }
    .dwd-set-check input[type="checkbox"] { accent-color: #fe2c55; width: 16px; height: 16px; margin: 0; flex: none; cursor: pointer; }
    .dwd-set-enh-row input[type="checkbox"] {
      appearance: none; -webkit-appearance: none; position: relative; width: 32px; height: 18px; margin: 0; flex: none; cursor: pointer;
      border-radius: 9px; background: rgba(255, 255, 255, .16); border: 1px solid rgba(255, 255, 255, .1);
      transition: background-color .15s, border-color .15s;
    }
    .dwd-set-enh-row input[type="checkbox"]::after {
      content: ""; position: absolute; left: 2px; top: 2px; width: 12px; height: 12px; border-radius: 50%;
      background: #c7cad4; box-shadow: 0 1px 2px rgba(0, 0, 0, .3); transition: transform .15s ease, background-color .15s;
    }
    .dwd-set-enh-row input[type="checkbox"]:checked { background: #fe2c55; border-color: #fe2c55; }
    .dwd-set-enh-row input[type="checkbox"]:checked::after { transform: translateX(14px); background: #fff; }
    .dwd-set-enh-row input[type="checkbox"]:focus-visible { outline: 2px solid rgba(254, 44, 85, .8); outline-offset: 2px; }
    .dwd-set-enh-row.is-disabled { background: rgba(255, 255, 255, .02); pointer-events: none; }
    .dwd-set-enh-row.is-disabled label span { color: #7e8494; }
    .dwd-set-enh-row.is-disabled label, .dwd-set-enh-row.is-disabled input, .dwd-set-enh-row.is-disabled button { cursor: not-allowed !important; }
    .dwd-set-enh-row.is-disabled:hover { background: transparent; }
    .dwd-set-check span { color: #e9eaf0; font-size: 13px; }
    .dwd-set-shortcut { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 3px 2px 0; }
    .dwd-set-shortcut-label { color: #eceef3; font-size: 13px; font-weight: 500; }
    .dwd-set-shortcut-desc { color: #8f94a3; font-size: 13px; margin-top: 2px; }
    .dwd-set-shortcut-actions { display: flex; align-items: center; gap: 4px; flex: none; }
    .dwd-set-page[data-page="general"] .dwd-set-section + .dwd-set-section { margin-top: 11px; padding-top: 10px; }
    .dwd-set-page[data-page="general"] .dwd-set-section-title { margin: 0 0 6px; font-size: 12.5px; color: #b7bcc9; font-weight: 600; letter-spacing: .02em; }
    .dwd-set-card { display: flex; flex-direction: column; gap: 8px; padding: 8px 10px; border-radius: 10px; background: rgba(255, 255, 255, .035); border: 1px solid rgba(255, 255, 255, .06); }
    .dwd-set-card-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 30px; }
    .dwd-set-card-row + .dwd-set-card-row { padding-top: 8px; border-top: 1px solid rgba(255, 255, 255, .06); }
    .dwd-set-card-copy { min-width: 0; }
    .dwd-set-card-label { color: #eceef3; font-size: 12.5px; font-weight: 500; line-height: 1.3; }
    .dwd-set-card-sub { color: #8b909f; font-size: 11.5px; line-height: 1.3; margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dwd-set-hint-compact { margin: 4px 2px 0; color: #8f94a3; font-size: 11.5px; line-height: 1.35; }
    .dwd-set-hint-compact:empty { display: none; margin: 0; }
    .dwd-set-check-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2px 6px; }
    .dwd-set-check-grid .dwd-set-check { min-height: 26px; padding: 3px 4px; gap: 7px; border-radius: 6px; }
    .dwd-set-check-grid .dwd-set-check input[type="checkbox"] { width: 14px; height: 14px; }
    .dwd-set-check-grid .dwd-set-check span { font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dwd-set-page[data-page="general"] .dwd-set-btn { min-height: 32px; padding: 6px 10px; font-size: 12.5px; border-radius: 8px; }
    .dwd-set-page[data-page="general"] .dwd-set-key { min-width: 64px; padding: 5px 9px; font-size: 12.5px; }
    .dwd-set-page[data-page="general"] select.dwd-set-input { min-height: 30px; padding: 4px 8px; font-size: 12.5px; }
    .dwd-set-foot-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; }
    .dwd-set-foot-row .dwd-set-note { margin: 0; font-size: 11.5px; flex: 1; min-width: 0; }
    .dwd-acct-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 32px; }
    .dwd-acct-row + .dwd-acct-row { padding-top: 7px; border-top: 1px solid rgba(255, 255, 255, .06); }
    .dwd-acct-info { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
    .dwd-acct-name { color: #f0f2f7; font-size: 12.5px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .dwd-acct-badge { flex: none; padding: 1px 6px; border-radius: 999px; font-size: 10.5px; font-weight: 600; background: rgba(254, 44, 85, .20); color: #ff6b88; }
    .dwd-acct-ops { display: flex; align-items: center; gap: 4px; flex: none; }
    .dwd-acct-op { appearance: none; border: 0; padding: 4px 7px; border-radius: 6px; cursor: pointer; font-size: 11.5px; line-height: 1.2; background: rgba(255, 255, 255, .08); color: #d9dce6; transition: background-color .12s, color .12s; }
    .dwd-acct-op:hover { background: rgba(255, 255, 255, .15); color: #fff; }
    .dwd-acct-op.is-primary { background: rgba(254, 44, 85, .22); color: #ff7a95; }
    .dwd-acct-op.is-primary:hover { background: #fe2c55; color: #fff; }
    .dwd-acct-op.is-danger { background: rgba(180, 35, 62, .25); color: #ff94a8; }
    .dwd-acct-op.is-danger:hover { background: #b4233e; color: #fff; }
    .dwd-acct-inline { display: flex; align-items: center; gap: 6px; width: 100%; }
    .dwd-acct-inline .dwd-set-input { flex: 1; min-width: 0; min-height: 28px; padding: 4px 8px; font-size: 12px; }
    .dwd-set-key {
      appearance: none; min-width: 76px; max-width: 168px; padding: 7px 10px; border-radius: 8px; cursor: pointer;
      border: 1px solid rgba(255, 255, 255, .16); background: rgba(255, 255, 255, .055); color: #fff;
      font-size: 13px; line-height: 1.15; font-weight: 600; white-space: nowrap; transition: border-color .15s, background-color .15s, color .15s;
    }
    .dwd-set-key:hover { border-color: rgba(254, 44, 85, .62); background: rgba(254, 44, 85, .08); }
    .dwd-set-key.is-recording { border-color: #fe2c55; color: #ff91a5; background: rgba(254, 44, 85, .10); box-shadow: 0 0 0 3px rgba(254, 44, 85, .12); }
    .dwd-set-key:disabled { opacity: .6; cursor: default; }
    .dwd-set-link { appearance: none; border: 0; background: transparent; color: #a7abb8; padding: 6px; border-radius: 6px; cursor: pointer; font-size: 13px; line-height: 1.2; }
    .dwd-set-link:hover { color: #fff; background: rgba(255, 255, 255, .07); }
    .dwd-set-link:disabled { opacity: .38; cursor: default; background: transparent; color: #a7abb8; }
    .dwd-set-btn {
      appearance: none; border: 0; border-radius: 9px; min-height: 36px; padding: 9px 12px; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center; font-size: 13px; line-height: 1.2; font-weight: 600;
      transition: background-color .15s, color .15s, opacity .15s;
    }
    .dwd-set-btn:disabled { background: rgba(255, 255, 255, .05); color: #7e8494; cursor: not-allowed; }
    .dwd-set-btn-primary { background: #fe2c55; color: #fff; }
    .dwd-set-btn-primary:hover { background: #ff4468; }
    .dwd-set-btn-secondary { background: rgba(255, 255, 255, .085); color: #e7e8ed; }
    .dwd-set-btn-secondary:hover { background: rgba(255, 255, 255, .135); color: #fff; }
    .dwd-set-btn-ghost { background: transparent; color: #989caa; font-weight: 500; min-height: 32px; padding: 7px 10px; }
    .dwd-set-btn-ghost:hover { color: #fff; background: rgba(255, 255, 255, .065); }
    .dwd-set-btn-danger { background: #b4233e; color: #fff; }
    .dwd-set-btn-danger:hover { background: #ca2a48; }
    .dwd-set-block { width: 100%; }
    .dwd-set-actions { margin-top: 10px; }
    .dwd-set-tools { display: flex; gap: 8px; margin-top: 10px; }
    .dwd-set-tools .dwd-set-grow { flex: 1; }
    .dwd-set-enh-row { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 3px 4px; border-radius: 8px; transition: background-color .12s; }
    .dwd-set-enh-row label { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; cursor: pointer; }
    .dwd-set-enh-row label span { color: #e9eaf0; font-size: 13px; }
    .dwd-set-config { appearance: none; border: 0; border-radius: 7px; padding: 5px 9px; background: rgba(255, 255, 255, .075); color: #b9bdc9; font-size: 13px; line-height: 1.2; cursor: pointer; flex: none; }
    .dwd-set-config:hover { background: rgba(255, 255, 255, .13); color: #fff; }
    .dwd-set-config[aria-expanded="true"] { background: rgba(254, 44, 85, .18); color: #ffb3c2; }
    .dwd-set-ab-options { display: none; margin: -2px 4px 6px 42px; padding: 0 0 2px; }
    .dwd-set-ab-options.is-open { display: block; }
    .dwd-set-ab-options .dwd-set-check { min-height: 28px; padding: 2px 0; gap: 8px; }
    .dwd-set-ab-options .dwd-set-check span { color: #aeb2bf; font-size: 12px; }
    .dwd-set-ab-msg { display: none; margin: -2px 4px 6px 42px; color: #ff8ca4; font-size: 12px; line-height: 1.4; }
    .dwd-set-ab-msg.is-show { display: block; }
    .dwd-set-notes { display: none; margin-top: 8px; padding: 10px 11px; border-radius: 8px; background: rgba(0, 0, 0, .2); color: #a3a7b5; font-size: 13px; line-height: 1.55; white-space: pre-wrap; overflow: auto; word-break: break-word; max-height: 132px; }
    .dwd-set-update-actions { display: flex; flex-direction: column; gap: 7px; margin-top: 10px; }
    .dwd-set-warning { margin: 0 0 10px; padding: 10px 11px; border-radius: 10px; border: 1px solid rgba(254, 44, 85, .3); background: rgba(254, 44, 85, .085); color: #ffc0cb; font-size: 13px; line-height: 1.55; }
    .dwd-set-subpage { display: none; flex: 1 1 auto; min-height: 0; flex-direction: column; }
    .dwd-set-subpage.is-open { display: flex; }
    .dwd-set-subhead { display: flex; align-items: center; gap: 8px; flex: none; padding: 1px 14px 12px 12px; border-bottom: 1px solid rgba(255, 255, 255, .08); }
    .dwd-set-back { appearance: none; border: 0; border-radius: 7px; padding: 5px 8px 5px 5px; background: transparent; color: #9da1b0; cursor: pointer; font: 600 13px/1.2 inherit; }
    .dwd-set-back:hover { color: #fff; background: rgba(255, 255, 255, .065); }
    .dwd-set-subtitle { color: #f8f8fb; font-size: 15px; line-height: 1.2; font-weight: 650; }
    .dwd-set-subcontent { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 14px 16px 16px; scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, .18) transparent; }
    .dwd-set-subcontent::-webkit-scrollbar { width: 6px; }
    .dwd-set-subcontent::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, .16); border-radius: 6px; }
    .dwd-set-subfoot { flex: none; display: flex; flex-direction: column; gap: 8px; padding: 10px 16px 14px; border-top: 1px solid rgba(255, 255, 255, .075); background: rgba(18, 19, 25, .55); }
    .dwd-set-submsg { color: #a8adbb; font-size: 12px; line-height: 1.4; }
    .dwd-set-submsg:empty { display: none; }
    .dwd-set-subactions { display: flex; gap: 8px; }
    .dwd-set-subactions .dwd-set-btn { flex: 1; }
    .dwd-set-field { margin-bottom: 12px; }
    .dwd-set-field:last-child { margin-bottom: 0; }
    .dwd-set-label { display: block; color: #d6d8e2; font-size: 12px; line-height: 1.4; margin-bottom: 5px; }
    .dwd-set-help { color: #888d9d; font-size: 11px; line-height: 1.5; margin-top: 5px; }
    .dwd-set-input { width: 100%; min-height: 34px; padding: 7px 9px; border-radius: 8px; border: 1px solid rgba(255, 255, 255, .14); background: rgba(255, 255, 255, .06); color: #f4f5f8; font: 13px/1.4 "Segoe UI Variable", "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif; outline: none; }
    .dwd-set-input:focus { border-color: #fe2c55; box-shadow: 0 0 0 2px rgba(254, 44, 85, .16); }
    .dwd-set-input:disabled { opacity: .5; }
    textarea.dwd-set-input { min-height: 86px; resize: vertical; }
    select.dwd-set-input { cursor: pointer; }
    select.dwd-set-input option { background: #1d1e27; color: #f4f5f8; }
    .dwd-set-row { display: flex; align-items: center; gap: 8px; }
    .dwd-set-row > .dwd-set-input { flex: 1; min-width: 0; }
    .dwd-set-btn-sm { min-height: 32px; padding: 7px 11px; }
    .dwd-set-group { margin: 0 0 12px; padding: 12px; border-radius: 8px; background: rgba(255, 255, 255, .04); }
    .dwd-set-group-title { color: #a9b0c2; font-size: 12px; font-weight: 600; letter-spacing: .02em; margin-bottom: 6px; }
    .dwd-set-option { display: flex; align-items: flex-start; gap: 8px; padding: 4px 0; color: #d9dbe4; font-size: 12px; line-height: 1.45; cursor: pointer; }
    .dwd-set-option input[type="checkbox"], .dwd-set-option input[type="radio"] { accent-color: #fe2c55; width: 15px; height: 15px; margin: 1px 0 0; flex: none; cursor: pointer; }
    .dwd-set-option.is-disabled { color: #7e8494; cursor: not-allowed; }
    .dwd-set-kw-list { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
    .dwd-set-kw-item { padding: 10px; border-radius: 8px; background: rgba(255, 255, 255, .045); }
    .dwd-set-kw-top { display: flex; align-items: center; gap: 8px; }
    .dwd-set-kw-name { flex: 1; min-width: 0; color: #f1f2f6; font-size: 13px; overflow-wrap: anywhere; }
    .dwd-set-kw-remove { appearance: none; border: 0; background: transparent; color: #ff8ca4; padding: 4px 6px; border-radius: 6px; cursor: pointer; font-size: 12px; }
    .dwd-set-kw-remove:hover { background: rgba(254, 44, 85, .14); color: #fff; }
    .dwd-set-kw-scopes { display: flex; flex-wrap: wrap; gap: 2px 12px; margin-top: 4px; }
    .dwd-set-kw-scopes .dwd-set-option { padding: 1px 0; font-size: 12px; color: #a9b0c2; }
    .dwd-set-empty { padding: 16px 8px; color: #8b92a6; font-size: 13px; text-align: center; }
    .dwd-set-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .dwd-set-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 10px; }
    .dwd-set-stat { padding: 10px 12px; border-radius: 8px; background: rgba(255, 255, 255, .045); }
    .dwd-set-stat-label { color: #a9b0c2; font-size: 12px; line-height: 1.3; margin-bottom: 4px; }
    .dwd-set-stat-value { color: #f7f7fb; font-size: 17px; font-weight: 600; line-height: 1.2; font-variant-numeric: tabular-nums; }
    .dwd-set-provider { display: flex; align-items: center; gap: 8px; padding: 10px; border-radius: 8px; background: rgba(255, 255, 255, .045); margin-bottom: 8px; }
    .dwd-set-provider-main { display: flex; align-items: flex-start; gap: 8px; flex: 1; min-width: 0; cursor: pointer; }
    .dwd-set-provider-main input { accent-color: #fe2c55; width: 15px; height: 15px; margin: 2px 0 0; flex: none; }
    .dwd-set-provider-name { display: block; color: #f1f2f6; font-size: 13px; line-height: 1.3; overflow-wrap: anywhere; }
    .dwd-set-provider-sub { display: block; color: #8b92a6; font-size: 12px; line-height: 1.4; margin-top: 2px; overflow-wrap: anywhere; }
    .dwd-set-mini { appearance: none; border: 0; background: rgba(255, 255, 255, .08); color: #d6dae6; border-radius: 6px; padding: 5px 8px; cursor: pointer; font-size: 12px; line-height: 1.2; flex: none; }
    .dwd-set-mini:hover { background: rgba(255, 255, 255, .14); color: #fff; }
    .dwd-set-mini:disabled { background: rgba(255, 255, 255, .04); color: #7e8494; cursor: not-allowed; }
    .dwd-set-ai-editor { margin-top: 10px; padding: 12px; border-radius: 8px; background: rgba(254, 44, 85, .07); }
    .dwd-set-presets { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
    .dwd-set-presets .dwd-set-mini { font-size: 11px; }
    @media (prefers-reduced-motion: reduce) { #dwd-settings-panel * { transition: none !important; } }
  `;

  function ensurePanelStyles() {
    if (document.getElementById('dwd-settings-style')) return;
    var st = document.createElement('style');
    st.id = 'dwd-settings-style';
    st.textContent = PANEL_CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function setTone(el, tone) {
    if (!el) return;
    el.classList.remove('is-success', 'is-error', 'is-warning');
    if (tone) el.classList.add('is-' + tone);
  }
  function button(text, cls, fn) {
    var b = mk('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      fn(ev);
    });
    return b;
  }
  function currentShortcut() {
    if (window.__dyShortcut && typeof window.__dyShortcut.current === 'function') return window.__dyShortcut.current();
    return 'F11';
  }

  function readAbPrefs() {
    var p = window.__DY_PREFS || {};
    return { enabled: p.abLoopEnabled !== false, autoJump: p.abLoopAutoJump !== false };
  }

  function saveAbPrefs(patch) {
    if (typeof window.__dySetPrefs !== 'function') return Promise.reject(new Error('当前环境无法保存设置'));
    var base = Object.assign({}, window.__DY_PREFS || {}, patch);
    return Promise.resolve().then(function () {
      return window.__dySetPrefs(JSON.stringify(base));
    }).then(function (ok) {
      if (ok === false) throw new Error('保存失败');
      window.__DY_PREFS = base;
      var info = readAbPrefs();
      window.dispatchEvent(new CustomEvent('dwd-ab-settings', { detail: info }));
      return base;
    });
  }
  function readPipPref() {
    var p = window.__DY_PREFS || {};
    return p.pipEnabled === true;
  }
  function savePipPref(enabled) {
    if (typeof window.__dySetPrefs !== 'function') return Promise.reject(new Error('当前环境无法保存设置'));
    var base = Object.assign({}, window.__DY_PREFS || {}, { pipEnabled: !!enabled });
    return Promise.resolve().then(function () {
      return window.__dySetPrefs(JSON.stringify(base));
    }).then(function (ok) {
      if (ok === false) throw new Error('保存失败');
      window.__DY_PREFS = base;
      window.dispatchEvent(new CustomEvent('dwd-pip-settings', { detail: { enabled: !!enabled } }));
      return base;
    });
  }
  function readVideoFilterPref() {
    var p = window.__DY_PREFS || {};
    return p.videoFilterEnabled === true;
  }
  function saveVideoFilterPref(enabled) {
    if (typeof window.__dySetPrefs !== 'function') return Promise.reject(new Error('当前环境无法保存设置'));
    var base = Object.assign({}, window.__DY_PREFS || {});
    base.videoFilterEnabled = !!enabled;
    return Promise.resolve().then(function () {
      return window.__dySetPrefs(JSON.stringify(base));
    }).then(function (ok) {
      if (ok === false) throw new Error('保存失败');
      window.__DY_PREFS = base;
      window.dispatchEvent(new CustomEvent('dwd-video-filter-settings', { detail: { enabled: !!enabled } }));
      return base;
    });
  }
  function setShortcutHint(text, tone) {
    if (!shortcutHintEl) return;
    shortcutHintEl.textContent = text;
    setTone(shortcutHintEl, tone);
  }
  function cancelShortcutRecording() {
    shortcutRecording = false;
    window.__DWD_SHORTCUT_RECORDING__ = false;
    if (shortcutKeyBtn) {
      shortcutKeyBtn.classList.remove('is-recording');
      shortcutKeyBtn.disabled = false;
    }
  }
  function paintShortcut() {
    if (!shortcutKeyBtn) return;
    cancelShortcutRecording();
    shortcutKeyBtn.textContent = currentShortcut();
    if (shortcutResetBtn) shortcutResetBtn.disabled = currentShortcut() === 'F11';
    refreshFsBtn();
  }
  function saveShortcut(next) {
    cancelShortcutRecording();
    if (typeof window.__dySetPrefs !== 'function') {
      setShortcutHint('当前环境无法保存快捷键。', 'error');
      return;
    }
    var base = Object.assign({}, window.__DY_PREFS || {});
    base.fullscreenShortcut = next;
    shortcutKeyBtn.disabled = true;
    setShortcutHint('正在保存快捷键…', '');
    Promise.resolve().then(function () {
      return window.__dySetPrefs(JSON.stringify(base));
    }).then(function (ok) {
      shortcutKeyBtn.disabled = false;
      if (ok === false) throw new Error('保存失败');
      window.__DY_PREFS = base;
      paintShortcut();
      setShortcutHint('已生效并保存：' + next + '。按一次进入全屏，再按一次退出。', 'success');
      console.log('[DouyinSave] fullscreen shortcut saved ' + next);
    }).catch(function (err) {
      paintShortcut();
      setShortcutHint('快捷键保存失败：' + ((err && err.message) || '未知错误'), 'error');
    });
  }
  function startShortcutRecording() {
    if (!shortcutKeyBtn) return;
    shortcutRecording = true;
    window.__DWD_SHORTCUT_RECORDING__ = true;
    shortcutKeyBtn.disabled = false;
    shortcutKeyBtn.classList.add('is-recording');
    shortcutKeyBtn.textContent = '请按快捷键…';
    setShortcutHint('请直接按下新的快捷键，Esc 取消。可单用 F1–F24，或搭配 Ctrl / Alt 使用字母、数字、Enter、空格。', '');
  }
  window.addEventListener('keydown', function (ev) {
    if (!shortcutRecording) return;
    if (ev.key === 'Tab') {
      paintShortcut();
      setShortcutHint('已取消，保留 ' + currentShortcut() + '。', '');
      return;
    }
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (ev.repeat) return;
    if (ev.key === 'Escape') {
      paintShortcut();
      setShortcutHint('已取消，保留 ' + currentShortcut() + '。', '');
      return;
    }
    var next = (window.__dyShortcut && typeof window.__dyShortcut.fromEvent === 'function') ? window.__dyShortcut.fromEvent(ev) : '';
    if (!next) {
      setShortcutHint('这个按键不能用作全局快捷键。请按 F1–F24，或用 Ctrl / Alt 搭配字母、数字、Enter、空格（Alt+F4 除外）。', 'error');
      return;
    }
    saveShortcut(next);
  }, true);

  function renderPanel() {
    ensurePanelStyles();
    cancelShortcutRecording();
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'dwd-settings-panel';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', '抖音桌面设置');
      panel.addEventListener('click', function (ev) { ev.stopPropagation(); });
      document.documentElement.appendChild(panel);
    }
    panel.textContent = '';

    var head = mk('div', 'dwd-set-head');
    head.appendChild(mk('div', 'dwd-set-title', '设置'));
    var closeX = button('', 'dwd-set-close', function () { closePanel(); });
    closeX.title = '关闭设置';
    closeX.setAttribute('aria-label', '关闭设置');
    closeX.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
    head.appendChild(closeX);
    panel.appendChild(head);

    var TABS = [
      { id: 'general', label: '常规' },
      { id: 'enhance', label: '增强' },
      { id: 'update', label: '更新' },
      { id: 'account', label: '账号' }
    ];
    if (!TABS.some(function (t) { return t.id === activeTab; })) activeTab = 'general';
    var tabsBar = mk('div', 'dwd-set-tabs');
    tabsBar.setAttribute('role', 'tablist');
    tabsBar.setAttribute('aria-label', '设置分类');
    var body = mk('div', 'dwd-set-body');
    var pages = {};
    TABS.forEach(function (t) {
      var tb = button(t.label, 'dwd-set-tab', function () {
        activeTab = t.id;
        [].slice.call(tabsBar.children).forEach(function (x) {
          var on = x.getAttribute('data-tab') === t.id;
          x.setAttribute('aria-selected', on ? 'true' : 'false');
          x.tabIndex = on ? 0 : -1;
        });
        Object.keys(pages).forEach(function (id) { pages[id].setAttribute('data-active', id === t.id ? 'true' : 'false'); });
        body.scrollTop = 0;
      });
      tb.setAttribute('role', 'tab');
      tb.setAttribute('data-tab', t.id);
      tb.setAttribute('aria-selected', t.id === activeTab ? 'true' : 'false');
      tb.tabIndex = t.id === activeTab ? 0 : -1;
      tabsBar.appendChild(tb);
      var pg = mk('div', 'dwd-set-page');
      pg.id = 'dwd-set-page-' + t.id;
      pg.setAttribute('data-page', t.id);
      pg.setAttribute('role', 'tabpanel');
      pg.setAttribute('data-active', t.id === activeTab ? 'true' : 'false');
      tb.setAttribute('aria-controls', pg.id);
      pages[t.id] = pg;
      body.appendChild(pg);
    });
    tabsBar.addEventListener('keydown', function (ev) {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      var list = [].slice.call(tabsBar.children);
      var i = list.indexOf(document.activeElement);
      if (i < 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      var next = list[(i + (ev.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length];
      next.click();
      next.focus();
    });
    panel.appendChild(tabsBar);
    panel.appendChild(body);

    var subpage = null;
    function closeSubpage() {
      if (!subpage) return;
      subpage.classList.remove('is-open');
      subpage.remove();
      subpage = null;
      tabsBar.style.display = '';
      body.style.display = '';
    }
    function openSubpage(title, builder) {
      if (subpage) {
        subpage.remove();
        subpage = null;
      }
      tabsBar.style.display = 'none';
      body.style.display = 'none';
      subpage = mk('div', 'dwd-set-subpage is-open');
      var head = mk('div', 'dwd-set-subhead');
      var back = mk('button', 'dwd-set-back', '‹ 返回');
      back.type = 'button';
      back.setAttribute('aria-label', '返回设置列表');
      back.addEventListener('click', closeSubpage);
      head.appendChild(back);
      head.appendChild(mk('div', 'dwd-set-subtitle', title));
      var content = mk('div', 'dwd-set-subcontent');
      var footer = mk('div', 'dwd-set-subfoot');
      var msg = mk('div', 'dwd-set-submsg');
      var actions = mk('div', 'dwd-set-subactions');
      footer.appendChild(msg);
      footer.appendChild(actions);
      subpage.appendChild(head);
      subpage.appendChild(content);
      var ctx = {
        content: content,
        msg: msg,
        actions: actions,
        close: closeSubpage,
        setMsg: function (text, tone) {
          msg.textContent = text || '';
          msg.className = 'dwd-set-submsg' + (tone ? ' is-' + tone : '');
        }
      };
      builder(ctx);
      if (actions.children.length) subpage.appendChild(footer);
      panel.appendChild(subpage);
    }
    function addSubField(parent, labelText, control, helpText) {
      var wrap = mk('div', 'dwd-set-field');
      if (labelText) wrap.appendChild(mk('div', 'dwd-set-label', labelText));
      wrap.appendChild(control);
      if (helpText) wrap.appendChild(mk('div', 'dwd-set-help', helpText));
      parent.appendChild(wrap);
      return wrap;
    }
    function addSubGroup(parent, title) {
      var group = mk('div', 'dwd-set-group');
      if (title) group.appendChild(mk('div', 'dwd-set-group-title', title));
      parent.appendChild(group);
      return group;
    }
    function addOption(parent, labelText, checked, disabled, type) {
      var lab = mk('label', 'dwd-set-option' + (disabled ? ' is-disabled' : ''));
      var input = document.createElement('input');
      input.type = type === 'radio' ? 'radio' : 'checkbox';
      input.checked = !!checked;
      input.disabled = !!disabled;
      lab.appendChild(input);
      lab.appendChild(mk('span', '', labelText));
      parent.appendChild(lab);
      return { root: lab, input: input };
    }
    function makeSubInput(type, cls, value, placeholder) {
      var input = document.createElement('input');
      input.type = type || 'text';
      input.className = 'dwd-set-input' + (cls ? ' ' + cls : '');
      if (value !== undefined && value !== null) input.value = String(value);
      if (placeholder) input.placeholder = placeholder;
      return input;
    }
    function makeSubButton(text, cls, onClick) {
      var btn = button(text, 'dwd-set-btn dwd-set-btn-sm ' + (cls || 'dwd-set-btn-secondary'), onClick);
      btn.type = 'button';
      return btn;
    }

    /* ---- 常规：紧凑卡片排版（基础设置 + 启动脚本 + 缓存管理） ---- */
    var general = pages.general;
    var secBasic = mk('section', 'dwd-set-section');
    secBasic.appendChild(mk('div', 'dwd-set-section-title', '基础设置'));
    var basicCard = mk('div', 'dwd-set-card');

    var shortcutRow = mk('div', 'dwd-set-card-row');
    var shortcutCopy = mk('div', 'dwd-set-card-copy');
    shortcutCopy.appendChild(mk('div', 'dwd-set-card-label', '无边框全屏'));
    shortcutCopy.appendChild(mk('div', 'dwd-set-card-sub', '点击键位录制，按一次切换'));
    var shortcutActions = mk('div', 'dwd-set-shortcut-actions');
    shortcutKeyBtn = button(currentShortcut(), 'dwd-set-key', function () {
      if (shortcutRecording) { paintShortcut(); setShortcutHint('已取消，保留 ' + currentShortcut() + '。', ''); }
      else startShortcutRecording();
    });
    shortcutKeyBtn.title = '点击后按下新快捷键（F1–F24 可单用，字母/数字/Enter/空格需搭配 Ctrl 或 Alt）';
    shortcutResetBtn = button('默认', 'dwd-set-link', function () {
      if (currentShortcut() === 'F11') { paintShortcut(); setShortcutHint('当前已是默认 F11。', ''); return; }
      saveShortcut('F11');
    });
    shortcutResetBtn.title = '恢复默认快捷键 F11';
    shortcutActions.appendChild(shortcutKeyBtn);
    shortcutActions.appendChild(shortcutResetBtn);
    shortcutRow.appendChild(shortcutCopy);
    shortcutRow.appendChild(shortcutActions);
    basicCard.appendChild(shortcutRow);

    var liveQualRow = mk('div', 'dwd-set-card-row');
    var liveQualCopy = mk('div', 'dwd-set-card-copy');
    liveQualCopy.appendChild(mk('div', 'dwd-set-card-label', '直播默认画质'));
    liveQualCopy.appendChild(mk('div', 'dwd-set-card-sub', '一键开录自动选用，缺档顺延降级'));
    var liveQualSel = document.createElement('select');
    liveQualSel.className = 'dwd-set-input';
    liveQualSel.style.cssText = 'width:auto;min-width:108px;flex:none;';
    liveQualSel.title = '录制文件自动保存至下载目录的 DouyinLive 子文件夹';
    [
      { v: 'origin', t: '原画（默认）' },
      { v: 'uhd', t: '蓝光' },
      { v: 'hd', t: '超清' },
      { v: 'sd', t: '高清' },
      { v: 'ld', t: '标清' }
    ].forEach(function (opt) {
      var o = document.createElement('option');
      o.value = opt.v;
      o.textContent = opt.t;
      liveQualSel.appendChild(o);
    });
    function readLiveQuality() {
      var q = String((window.__DY_PREFS && window.__DY_PREFS.liveRecordQuality) || 'origin').trim().toLowerCase();
      return /^(origin|uhd|hd|sd|ld)$/.test(q) ? q : 'origin';
    }
    liveQualSel.value = readLiveQuality();
    var liveQualNote = mk('div', 'dwd-set-hint-compact', '');
    liveQualSel.addEventListener('change', function () {
      var nextQ = liveQualSel.value || 'origin';
      if (typeof window.__dySetPrefs !== 'function') {
        liveQualNote.textContent = '当前环境无法保存设置';
        setTone(liveQualNote, 'error');
        return;
      }
      var base = Object.assign({}, window.__DY_PREFS || {}, { liveRecordQuality: nextQ });
      liveQualSel.disabled = true;
      Promise.resolve().then(function () { return window.__dySetPrefs(JSON.stringify(base)); }).then(function (ok) {
        liveQualSel.disabled = false;
        if (ok === false) {
          liveQualSel.value = readLiveQuality();
          liveQualNote.textContent = '保存失败';
          setTone(liveQualNote, 'error');
          return;
        }
        window.__DY_PREFS = base;
        try { window.dispatchEvent(new CustomEvent('dwd-live-quality-change', { detail: { quality: nextQ } })); } catch (e) {}
        liveQualNote.textContent = '已保存默认画质，后续一键录制立即生效。';
        setTone(liveQualNote, 'success');
      }).catch(function (e) {
        liveQualSel.disabled = false;
        liveQualSel.value = readLiveQuality();
        liveQualNote.textContent = '保存失败：' + ((e && e.message) || '未知错误');
        setTone(liveQualNote, 'error');
      });
    });
    liveQualRow.appendChild(liveQualCopy);
    liveQualRow.appendChild(liveQualSel);
    basicCard.appendChild(liveQualRow);

    secBasic.appendChild(basicCard);
    shortcutHintEl = mk('div', 'dwd-set-hint-compact', '');
    secBasic.appendChild(shortcutHintEl);
    secBasic.appendChild(liveQualNote);
    paintShortcut();
    general.appendChild(secBasic);

    var secScripts = mk('section', 'dwd-set-section');
    secScripts.appendChild(mk('div', 'dwd-set-section-title', '启动脚本'));
    var scriptGrid = mk('div', 'dwd-set-check-grid');
    var scriptDis = readDisabled();
    SCRIPT_OPTS.forEach(function (o) {
      var lr = mk('label', 'dwd-set-check');
      lr.title = o.label;
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('data-script', o.f);
      cb.checked = scriptDis.indexOf(o.f) < 0;
      lr.appendChild(cb);
      lr.appendChild(mk('span', '', o.label));
      scriptGrid.appendChild(lr);
    });
    secScripts.appendChild(scriptGrid);
    var scriptFoot = mk('div', 'dwd-set-foot-row');
    var saveNote = mk('div', 'dwd-set-note', '保存后重启程序生效');
    saveNote.title = '启用即表示你自行遵守平台协议与法律，并自行承担相关风险。';
    var saveBtn = button('保存开关', 'dwd-set-btn dwd-set-btn-primary', function () {
      var list = [];
      [].slice.call(secScripts.querySelectorAll('input[data-script]')).forEach(function (b) { if (!b.checked) list.push(b.getAttribute('data-script')); });
      if (typeof window.__dySetPrefs !== 'function') {
        saveNote.textContent = '当前环境无法保存设置';
        setTone(saveNote, 'error');
        return;
      }
      var base = Object.assign({}, window.__DY_PREFS || {});
      base.disabled_scripts = list;
      Promise.resolve().then(function () { return window.__dySetPrefs(JSON.stringify(base)); }).then(function (ok) {
        if (ok === false) {
          saveNote.textContent = '保存失败';
          setTone(saveNote, 'error');
          return;
        }
        window.__DY_PREFS = base;
        saveNote.textContent = '已保存，重启后生效。';
        setTone(saveNote, 'success');
      }).catch(function (e) {
        saveNote.textContent = '保存失败：' + ((e && e.message) || '未知错误');
        setTone(saveNote, 'error');
      });
    });
    scriptFoot.appendChild(saveNote);
    scriptFoot.appendChild(saveBtn);
    secScripts.appendChild(scriptFoot);
    general.appendChild(secScripts);

    /* ---- 常规：缓存管理（安全清理可再生缓存） ---- */
    var secCache = mk('section', 'dwd-set-section');
    secCache.appendChild(mk('div', 'dwd-set-section-title', '缓存管理'));
    var cacheInfoEl = mk('div', 'dwd-set-note', '正在统计缓存大小…');
    cacheInfoEl.style.cssText = 'margin-top:0;font-size:12px;';
    cacheInfoEl.title = '仅清理可再生网页/代码/GPU 缓存与旧日志，不会清除登录状态、Cookie、收藏归档或脚本设置。';
    secCache.appendChild(cacheInfoEl);
    var cacheActions = mk('div', 'dwd-set-row');
    cacheActions.style.marginTop = '8px';
    var cacheConfirm = false;
    function fmtMb(bytes) {
      var b = Math.max(0, Number(bytes) || 0);
      return (b / (1024 * 1024)).toFixed(b >= 10 * 1024 * 1024 ? 1 : 2) + ' MB';
    }
    function refreshCacheInfo() {
      if (typeof window.__dyGetCacheInfo !== 'function') {
        cacheInfoEl.textContent = '当前环境不支持缓存统计。';
        return;
      }
      window.__dyGetCacheInfo().then(function (res) {
        if (!res || !res.ok) { cacheInfoEl.textContent = '读取缓存大小失败。'; return; }
        var msg = '可清理：' + fmtMb(res.cleanableBytes) + ' ｜ data：' + fmtMb(res.dataBytes);
        if (typeof res.lastCleanedBytes === 'number' && res.lastCleanedBytes > 0) {
          msg += '（上次释放 ' + fmtMb(res.lastCleanedBytes) + '）';
        }
        if (res.exceedsThreshold) {
          msg += '（Cache+Code Cache 已超 500 MB，建议清理）';
        }
        cacheInfoEl.textContent = msg;
        applyCacheAlertBadge(res);
      }).catch(function () {
        cacheInfoEl.textContent = '读取缓存大小失败。';
      });
    }
    var autoCleanRow = mk('label', 'dwd-set-check');
    autoCleanRow.style.marginTop = '8px';
    var autoCleanCb = document.createElement('input');
    autoCleanCb.type = 'checkbox';
    autoCleanCb.checked = !!(window.__DY_PREFS && window.__DY_PREFS.autoCleanCacheOver500MB === true);
    autoCleanCb.addEventListener('change', function () {
      var nextVal = !!autoCleanCb.checked;
      if (window.__DY_PREFS && typeof window.__DY_PREFS === 'object') {
        window.__DY_PREFS.autoCleanCacheOver500MB = nextVal;
      }
      if (typeof window.__dySetPrefs === 'function') {
        window.__dySetPrefs(JSON.stringify({ autoCleanCacheOver500MB: nextVal })).catch(function () {});
      }
    });
    autoCleanRow.appendChild(autoCleanCb);
    autoCleanRow.appendChild(mk('span', '', '缓存超过 500 MB 时下次启动自动清理'));
    secCache.appendChild(autoCleanRow);
    var cacheCleanBtn = button('重启并清理缓存', 'dwd-set-btn dwd-set-btn-secondary dwd-set-grow', function () {
      if (typeof window.__dyRestartAndCleanCache !== 'function') {
        cacheInfoEl.textContent = '当前环境不支持自动清理重启。';
        setTone(cacheInfoEl, 'error');
        return;
      }
      if (!cacheConfirm) {
        cacheConfirm = true;
        cacheCleanBtn.textContent = '确认重启并清理？';
        cacheCleanBtn.classList.remove('dwd-set-btn-secondary');
        cacheCleanBtn.classList.add('dwd-set-btn-primary');
        cacheCancelBtn.style.display = '';
        return;
      }
      cacheCleanBtn.disabled = true;
      cacheCancelBtn.style.display = 'none';
      cacheCleanBtn.textContent = '正在重启并清理…';
      window.__dyRestartAndCleanCache().then(function (res) {
        if (!res || !res.ok) {
          cacheConfirm = false;
          cacheCleanBtn.disabled = false;
          cacheCleanBtn.textContent = '重启并清理缓存';
          cacheCleanBtn.classList.remove('dwd-set-btn-primary');
          cacheCleanBtn.classList.add('dwd-set-btn-secondary');
          cacheInfoEl.textContent = '操作失败：' + ((res && res.error) || '未知错误');
          setTone(cacheInfoEl, 'error');
        }
      }).catch(function (e) {
        cacheConfirm = false;
        cacheCleanBtn.disabled = false;
        cacheCleanBtn.textContent = '重启并清理缓存';
        cacheInfoEl.textContent = '操作失败：' + ((e && e.message) || '未知错误');
        setTone(cacheInfoEl, 'error');
      });
    });
    cacheCleanBtn.title = '仅清理可再生网页/代码/GPU 缓存与旧日志，保留登录态、Cookie 与设置';
    var cacheCancelBtn = button('取消', 'dwd-set-btn dwd-set-btn-ghost', function () {
      cacheConfirm = false;
      cacheCleanBtn.textContent = '重启并清理缓存';
      cacheCleanBtn.classList.remove('dwd-set-btn-primary');
      cacheCleanBtn.classList.add('dwd-set-btn-secondary');
      cacheCancelBtn.style.display = 'none';
    });
    cacheCancelBtn.style.display = 'none';
    cacheActions.appendChild(cacheCleanBtn);
    cacheActions.appendChild(cacheCancelBtn);
    secCache.appendChild(cacheActions);
    general.appendChild(secCache);
    refreshCacheInfo();

    /* ---- 增强：原有即时开关与配置入口 ---- */
    var enhance = pages.enhance;
    var enhNote = mk('div', 'dwd-set-lead', '点击开关即时生效，并保存为默认值。');
    enhance.appendChild(enhNote);
    var enh = window.__DY_ENHANCER__;
    var enhState = (enh && typeof enh.available === 'function' && enh.available() && typeof enh.getState === 'function') ? enh.getState() : null;
    var enhReady = !!enhState;

    function openKeywordSubpage() {
      var settings = enh.getSettings();
      if (!settings || !settings.blockKeywords) return;
      var src = settings.blockKeywords;
      var keywords = src.keywords.slice();
      var scopes = {};
      keywords.forEach(function (k) {
        var s = (src.keywordScopes && src.keywordScopes[k]) || {};
        scopes[k] = { name: s.name !== false, desc: s.desc !== false, tags: s.tags !== false };
      });
      var globalScopes = { name: src.blockName !== false, desc: src.blockDesc !== false, tags: src.blockTags !== false };
      var flags = {
        pressR: !!src.pressR,
        blockAIGenerated: !!src.blockAIGenerated,
        blockAIContained: !!src.blockAIContained,
        blockShopping: !!src.blockShopping,
        blockAIDeclared: !!src.blockAIDeclared,
        blockPersonalOpinion: !!src.blockPersonalOpinion,
        blockFictional: !!src.blockFictional
      };
      openSubpage('内容屏蔽', function (ctx) {
        ctx.content.appendChild(mk('div', 'dwd-set-lead', '命中关键词或已启用的官方标识规则时，按下方设置标记“不感兴趣”或跳过。'));

        var gR = addSubGroup(ctx.content, '');
        var rOpt = addOption(gR, '跳过时自动按 R（不感兴趣）', flags.pressR, false);
        rOpt.input.addEventListener('change', function () { flags.pressR = rOpt.input.checked; });
        gR.appendChild(mk('div', 'dwd-set-help', '开启：告诉抖音你不喜欢，优化推荐；关闭：仅跳到下一条。'));

        var gAuthor = addSubGroup(ctx.content, '作者声明');
        [
          ['blockPersonalOpinion', '个人观点，仅供参考'],
          ['blockFictional', '虚构演绎，仅供娱乐'],
          ['blockAIDeclared', '内容由 AI 生成']
        ].forEach(function (item) {
          var opt = addOption(gAuthor, item[1], flags[item[0]], false);
          opt.input.addEventListener('change', function () { flags[item[0]] = opt.input.checked; });
        });

        var gPlatform = addSubGroup(ctx.content, '平台提示');
        [
          ['blockAIGenerated', '疑似使用了 AI 生成技术，请谨慎甄别'],
          ['blockAIContained', '作品含 AI 生成内容'],
          ['blockShopping', '购物标签']
        ].forEach(function (item) {
          var opt = addOption(gPlatform, item[1], flags[item[0]], false);
          opt.input.addEventListener('change', function () { flags[item[0]] = opt.input.checked; });
        });

        var gScope = addSubGroup(ctx.content, '全局关键词检测范围');
        [['name', '名称'], ['desc', '简介'], ['tags', '标签']].forEach(function (pair) {
          var opt = addOption(gScope, pair[1], globalScopes[pair[0]], false);
          opt.input.addEventListener('change', function () {
            globalScopes[pair[0]] = opt.input.checked;
            renderList();
          });
        });
        gScope.appendChild(mk('div', 'dwd-set-help', '关闭某个范围后，所有关键词在该范围内暂停检测，原有勾选会保留。'));

        var addField = mk('div', 'dwd-set-field');
        addField.appendChild(mk('div', 'dwd-set-label', '关键词'));
        var row = mk('div', 'dwd-set-row');
        var keywordInput = makeSubInput('text', '', '', '输入新关键词');
        var addBtn = makeSubButton('添加', 'dwd-set-btn-primary', addKeyword);
        row.appendChild(keywordInput);
        row.appendChild(addBtn);
        addField.appendChild(row);
        var list = mk('div', 'dwd-set-kw-list');
        addField.appendChild(list);
        ctx.content.appendChild(addField);

        function addKeyword() {
          var keyword = keywordInput.value.trim();
          if (!keyword) { ctx.setMsg('请输入关键词。', 'error'); return; }
          if (keywords.indexOf(keyword) >= 0) { ctx.setMsg('关键词已存在。', 'warning'); return; }
          keywords.push(keyword);
          scopes[keyword] = { name: true, desc: true, tags: true };
          keywordInput.value = '';
          ctx.setMsg('');
          renderList();
          keywordInput.focus();
        }
        keywordInput.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); addKeyword(); }
        });
        function renderList() {
          list.textContent = '';
          if (!keywords.length) {
            list.appendChild(mk('div', 'dwd-set-empty', '暂无关键词'));
            return;
          }
          keywords.forEach(function (keyword, index) {
            var item = mk('div', 'dwd-set-kw-item');
            var top = mk('div', 'dwd-set-kw-top');
            top.appendChild(mk('div', 'dwd-set-kw-name', keyword));
            var remove = mk('button', 'dwd-set-kw-remove', '移除');
            remove.type = 'button';
            remove.addEventListener('click', function () {
              keywords.splice(index, 1);
              delete scopes[keyword];
              renderList();
            });
            top.appendChild(remove);
            item.appendChild(top);
            var scopeRow = mk('div', 'dwd-set-kw-scopes');
            [['name', '名称'], ['desc', '简介'], ['tags', '标签']].forEach(function (pair) {
              var allowed = !!globalScopes[pair[0]];
              var opt = addOption(scopeRow, pair[1] + (allowed ? '' : '（全局已关闭）'), allowed && scopes[keyword][pair[0]] !== false, !allowed);
              opt.input.addEventListener('change', function () {
                if (scopes[keyword]) scopes[keyword][pair[0]] = opt.input.checked;
              });
            });
            item.appendChild(scopeRow);
            list.appendChild(item);
          });
        }
        renderList();

        ctx.actions.appendChild(makeSubButton('取消', 'dwd-set-btn-secondary', ctx.close));
        ctx.actions.appendChild(makeSubButton('保存', 'dwd-set-btn-primary', function () {
          var payload = {
            keywords: keywords.slice(),
            keywordScopes: scopes,
            pressR: flags.pressR,
            blockName: globalScopes.name,
            blockDesc: globalScopes.desc,
            blockTags: globalScopes.tags,
            blockAIGenerated: flags.blockAIGenerated,
            blockAIContained: flags.blockAIContained,
            blockShopping: flags.blockShopping,
            blockAIDeclared: flags.blockAIDeclared,
            blockPersonalOpinion: flags.blockPersonalOpinion,
            blockFictional: flags.blockFictional
          };
          if (!enh.saveBlockKeywords(payload)) { ctx.setMsg('保存失败，请稍后重试。', 'error'); return; }
          ctx.close();
        }));
      });
    }

    function openResolutionSubpage() {
      var settings = enh.getSettings();
      if (!settings || !settings.onlyResolution) return;
      var src = settings.onlyResolution;
      openSubpage('分辨率筛选', function (ctx) {
        var field = mk('div', 'dwd-set-field');
        field.appendChild(mk('div', 'dwd-set-label', '选择要筛选的分辨率'));
        var select = document.createElement('select');
        select.className = 'dwd-set-input';
        (src.options || ['4K', '2K', '1080P', '720P', '540P']).forEach(function (res) {
          var opt = document.createElement('option');
          opt.value = res;
          opt.textContent = res;
          if (res === src.resolution) opt.selected = true;
          select.appendChild(opt);
        });
        field.appendChild(select);
        field.appendChild(mk('div', 'dwd-set-help', '只播放包含所选分辨率关键字的视频；没有找到时自动跳过。'));
        ctx.content.appendChild(field);
        ctx.actions.appendChild(makeSubButton('取消', 'dwd-set-btn-secondary', ctx.close));
        ctx.actions.appendChild(makeSubButton('保存', 'dwd-set-btn-primary', function () {
          if (!enh.saveTargetResolution(select.value)) { ctx.setMsg('保存失败，请稍后重试。', 'error'); return; }
          ctx.close();
        }));
      });
    }

    function openSpeedSubpage() {
      var settings = enh.getSettings();
      if (!settings || !settings.speedMode) return;
      var src = settings.speedMode;
      var mode = src.mode === 'random' ? 'random' : 'fixed';
      openSubpage('定时切换', function (ctx) {
        var gMode = addSubGroup(ctx.content, '切换模式');
        var fixedOpt = addOption(gMode, '固定时间', mode === 'fixed', false, 'radio');
        fixedOpt.input.name = 'dwd-speed-mode';
        var randomOpt = addOption(gMode, '随机时间', mode === 'random', false, 'radio');
        randomOpt.input.name = 'dwd-speed-mode';

        var gFixed = addSubGroup(ctx.content, '固定间隔');
        var secondsInput = makeSubInput('number', '', src.seconds, '6');
        secondsInput.min = '1'; secondsInput.max = '3600'; secondsInput.step = '1';
        gFixed.appendChild(secondsInput);
        gFixed.appendChild(mk('div', 'dwd-set-help', '每条视频播放到指定秒数后自动切到下一条（1–3600 秒）。'));

        var gRandom = addSubGroup(ctx.content, '随机区间');
        var grid = mk('div', 'dwd-set-grid2');
        var minWrap = mk('div');
        minWrap.appendChild(mk('div', 'dwd-set-label', '最短（秒）'));
        var minInput = makeSubInput('number', '', src.minSeconds, '5');
        minInput.min = '1'; minInput.max = '3600'; minInput.step = '1';
        minWrap.appendChild(minInput);
        var maxWrap = mk('div');
        maxWrap.appendChild(mk('div', 'dwd-set-label', '最长（秒）'));
        var maxInput = makeSubInput('number', '', src.maxSeconds, '8');
        maxInput.min = '1'; maxInput.max = '3600'; maxInput.step = '1';
        maxWrap.appendChild(maxInput);
        grid.appendChild(minWrap); grid.appendChild(maxWrap);
        gRandom.appendChild(grid);
        gRandom.appendChild(mk('div', 'dwd-set-help', '每条视频会从区间内随机抽一个切换时间（1–3600 秒）。'));

        function syncMode() {
          var current = randomOpt.input.checked ? 'random' : 'fixed';
          gFixed.style.display = current === 'fixed' ? '' : 'none';
          gRandom.style.display = current === 'random' ? '' : 'none';
        }
        fixedOpt.input.addEventListener('change', syncMode);
        randomOpt.input.addEventListener('change', syncMode);
        syncMode();

        function readInt(input) {
          var n = parseInt(input.value, 10);
          return Number.isFinite(n) ? n : NaN;
        }
        ctx.actions.appendChild(makeSubButton('取消', 'dwd-set-btn-secondary', ctx.close));
        ctx.actions.appendChild(makeSubButton('保存', 'dwd-set-btn-primary', function () {
          var current = randomOpt.input.checked ? 'random' : 'fixed';
          var payload = { mode: current, seconds: src.seconds, minSeconds: src.minSeconds, maxSeconds: src.maxSeconds };
          if (current === 'fixed') {
            var sec = readInt(secondsInput);
            if (!(sec >= 1 && sec <= 3600)) { ctx.setMsg('固定间隔请输入 1–3600 之间的整数秒。', 'error'); return; }
            payload.seconds = sec;
          } else {
            var min = readInt(minInput);
            var max = readInt(maxInput);
            if (!(min >= 1 && min <= 3600) || !(max >= 1 && max <= 3600)) { ctx.setMsg('随机区间请输入 1–3600 之间的整数秒。', 'error'); return; }
            if (min > max) { ctx.setMsg('最短时间不能大于最长时间。', 'error'); return; }
            payload.minSeconds = min;
            payload.maxSeconds = max;
          }
          if (!enh.saveSpeedMode(payload)) { ctx.setMsg('保存失败，请稍后重试。', 'error'); return; }
          ctx.close();
        }));
      });
    }

    function openAiSubpage() {
      var settings = enh.getSettings();
      if (!settings || !settings.aiPreference) return;
      var src = settings.aiPreference;
      var providers = [];
      (src.providers || []).forEach(function (p) {
        if (p && p.id) providers.push({ id: String(p.id), name: String(p.name || ''), baseUrl: String(p.baseUrl || ''), model: String(p.model || ''), apiKey: String(p.apiKey || '') });
      });
      if (!providers.length) {
        providers.push({ id: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen3-vl:4b', apiKey: '' });
      }
      var activeId = src.activeProviderId && providers.some(function (p) { return p.id === src.activeProviderId; }) ? src.activeProviderId : providers[0].id;
      var content = String(src.content || '');
      var autoLike = src.autoLike !== false;
      var presets = {
        'Ollama': { name: 'Ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen3-vl:4b', apiKey: '' },
        '智谱': { name: '智谱', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6v-flash', apiKey: '' },
        'BASALT': { name: 'BASALT', baseUrl: 'http://127.0.0.1:8081/v1', model: 'qwen4-35b-a3b', apiKey: '' }
      };
      var editingId = null;
      openSubpage('AI 喜好', function (ctx) {
        ctx.content.appendChild(mk('div', 'dwd-set-warning', '自动判断当前仍为关闭状态；此页只保存配置，不启用自动分析/点赞，也不在此处发起连接测试。'));

        var contentField = mk('div', 'dwd-set-field');
        contentField.appendChild(mk('div', 'dwd-set-label', '想看什么内容？'));
        var contentInput = document.createElement('textarea');
        contentInput.className = 'dwd-set-input';
        contentInput.value = content;
        contentInput.placeholder = '例如：风景、猫咪';
        contentInput.addEventListener('input', function () { content = contentInput.value; });
        contentField.appendChild(contentInput);
        contentField.appendChild(mk('div', 'dwd-set-help', '当前自动判断关闭，此项仅保存供以后启用时使用。'));
        ctx.content.appendChild(contentField);

        var gAuto = addSubGroup(ctx.content, '');
        var autoOpt = addOption(gAuto, '判定为喜欢时自动点赞（Z 键）', autoLike, false);
        autoOpt.input.addEventListener('change', function () { autoLike = autoOpt.input.checked; });

        var pTitle = mk('div', 'dwd-set-label', 'AI 提供商');
        ctx.content.appendChild(pTitle);
        var list = mk('div');
        list.style.marginBottom = '8px';
        ctx.content.appendChild(list);
        var addBtn = makeSubButton('＋ 添加提供商', 'dwd-set-btn-secondary', function () { openEditor(null); });
        ctx.content.appendChild(addBtn);

        var editorBox = mk('div', 'dwd-set-ai-editor');
        editorBox.style.display = 'none';
        var presetRow = mk('div', 'dwd-set-presets');
        Object.keys(presets).forEach(function (name) {
          var b = mk('button', 'dwd-set-mini', name);
          b.type = 'button';
          b.addEventListener('click', function () {
            var p = presets[name];
            nameInput.value = p.name;
            baseUrlInput.value = p.baseUrl;
            modelInput.value = p.model;
            apiKeyInput.value = p.apiKey;
            ctx.setMsg('');
          });
          presetRow.appendChild(b);
        });
        editorBox.appendChild(presetRow);
        function editorField(labelText, input, helpText) {
          var f = mk('div', 'dwd-set-field');
          f.appendChild(mk('div', 'dwd-set-label', labelText));
          f.appendChild(input);
          if (helpText) f.appendChild(mk('div', 'dwd-set-help', helpText));
          editorBox.appendChild(f);
          return input;
        }
        var nameInput = makeSubInput('text', '', '', '名称');
        editorField('名称', nameInput, '');
        var baseUrlInput = makeSubInput('text', '', '', 'https://example.com/v1');
        editorField('Base URL', baseUrlInput, '会自动追加 /chat/completions，请只使用可信地址。');
        var apiKeyInput = makeSubInput('password', '', '', 'API Key');
        apiKeyInput.autocomplete = 'off';
        editorField('API Key', apiKeyInput, '按服务要求填写；会按原脚本方式保存在本机。');
        var modelInput = makeSubInput('text', '', '', '视觉模型');
        editorField('视觉模型', modelInput, '');
        var editorActions = mk('div', 'dwd-set-subactions');
        var applyBtn = makeSubButton('应用到列表', 'dwd-set-btn-primary', applyEditor);
        var cancelEdit = makeSubButton('取消编辑', 'dwd-set-btn-secondary', function () { closeEditor(); ctx.setMsg(''); });
        editorActions.appendChild(cancelEdit); editorActions.appendChild(applyBtn);
        editorBox.appendChild(editorActions);
        ctx.content.appendChild(editorBox);

        function miniBtn(text, onClick) {
          var b = mk('button', 'dwd-set-mini', text);
          b.type = 'button';
          b.addEventListener('click', onClick);
          return b;
        }
        function renderProviders() {
          list.textContent = '';
          providers.forEach(function (p) {
            var row = mk('div', 'dwd-set-provider');
            var main = mk('label', 'dwd-set-provider-main');
            var radio = document.createElement('input');
            radio.type = 'radio';
            radio.name = 'dwd-ai-provider';
            radio.checked = p.id === activeId;
            radio.addEventListener('change', function () { if (radio.checked) { activeId = p.id; ctx.setMsg(''); } });
            var text = mk('span');
            text.appendChild(mk('span', 'dwd-set-provider-name', p.name));
            text.appendChild(mk('span', 'dwd-set-provider-sub', p.model + ' · ' + p.baseUrl));
            main.appendChild(radio); main.appendChild(text);
            row.appendChild(main);
            row.appendChild(miniBtn('编辑', function () { openEditor(p); }));
            var rm = miniBtn('删除', function () {
              if (providers.length <= 1) return;
              var index = providers.indexOf(p);
              if (index >= 0) providers.splice(index, 1);
              if (activeId === p.id) activeId = providers[0].id;
              if (editingId === p.id) closeEditor();
              renderProviders();
              ctx.setMsg('');
            });
            rm.disabled = providers.length <= 1;
            if (rm.disabled) rm.title = '请至少保留一个提供商';
            row.appendChild(rm);
            list.appendChild(row);
          });
        }
        function openEditor(provider) {
          editingId = provider ? provider.id : null;
          var p = provider || { name: '', baseUrl: '', model: '', apiKey: '' };
          nameInput.value = p.name;
          baseUrlInput.value = p.baseUrl;
          modelInput.value = p.model;
          apiKeyInput.value = p.apiKey;
          editorBox.style.display = '';
          ctx.setMsg('');
          try { editorBox.scrollIntoView({ block: 'nearest' }); } catch (e) {}
        }
        function closeEditor() {
          editingId = null;
          editorBox.style.display = 'none';
        }
        function applyEditor() {
          var p = {
            name: nameInput.value.trim(),
            baseUrl: baseUrlInput.value.trim().replace(/\/+$/, ''),
            model: modelInput.value.trim(),
            apiKey: apiKeyInput.value
          };
          if (!p.name || !p.model) { ctx.setMsg('请填写名称和视觉模型。', 'error'); return; }
          if (!/^https?:\/\//i.test(p.baseUrl) || !URL.canParse(p.baseUrl)) { ctx.setMsg('请输入完整的 HTTP 或 HTTPS 地址。', 'error'); return; }
          if ((p.baseUrl === 'https://open.bigmodel.cn/api/paas/v4' || p.baseUrl === 'http://127.0.0.1:8081/v1') && !p.apiKey) { ctx.setMsg('请填写 API Key。', 'error'); return; }
          if (editingId) {
            var old = providers.find(function (x) { return x.id === editingId; });
            if (old) { p.id = old.id; providers[providers.indexOf(old)] = p; }
          } else {
            p.id = (window.crypto && typeof window.crypto.randomUUID === 'function') ? window.crypto.randomUUID() : 'p-' + Date.now() + '-' + Math.random().toString(16).slice(2);
            providers.push(p);
            activeId = p.id;
          }
          closeEditor();
          renderProviders();
          ctx.setMsg('已更新列表，点击“保存”写入设置。', '');
        }
        renderProviders();

        ctx.actions.appendChild(makeSubButton('取消', 'dwd-set-btn-secondary', ctx.close));
        ctx.actions.appendChild(makeSubButton('保存', 'dwd-set-btn-primary', function () {
          if (!providers.length) { ctx.setMsg('请至少保留一个提供商。', 'error'); return; }
          if (!providers.some(function (p) { return p.id === activeId; })) activeId = providers[0].id;
          var payload = { content: content.trim(), autoLike: autoLike, providers: providers, activeProviderId: activeId };
          if (!enh.saveAiPreference(payload)) { ctx.setMsg('保存失败，请检查提供商信息或稍后重试。', 'error'); return; }
          ctx.close();
        }));
      });
    }

    function openStatsSubpage() {
      if (!enh || typeof enh.getStatsData !== 'function') return;
      openSubpage('统计', function (ctx) {
        ctx.content.appendChild(mk('div', 'dwd-set-lead', '来自增强脚本的本地每日统计，不会上传。'));
        var rangeField = mk('div', 'dwd-set-field');
        rangeField.appendChild(mk('div', 'dwd-set-label', '时间范围'));
        var rangeSelect = document.createElement('select');
        rangeSelect.className = 'dwd-set-input';
        [['day', '今日'], ['month', '本月'], ['year', '今年'], ['all', '全部']].forEach(function (pair) {
          var opt = document.createElement('option');
          opt.value = pair[0]; opt.textContent = pair[1];
          rangeSelect.appendChild(opt);
        });
        rangeField.appendChild(rangeSelect);
        ctx.content.appendChild(rangeField);
        var grid = mk('div', 'dwd-set-stats');
        ctx.content.appendChild(grid);
        var data = null;

        function pad2(n) { return (n < 10 ? '0' : '') + n; }
        function fmtDuration(seconds) {
          var s = Math.max(0, Math.floor(Number(seconds) || 0));
          return pad2(Math.floor(s / 3600)) + ':' + pad2(Math.floor((s % 3600) / 60)) + ':' + pad2(s % 60);
        }
        function addStat(label, value) {
          var card = mk('div', 'dwd-set-stat');
          card.appendChild(mk('div', 'dwd-set-stat-label', label));
          card.appendChild(mk('div', 'dwd-set-stat-value', String(value)));
          grid.appendChild(card);
        }
        function render() {
          grid.textContent = '';
          if (!data) return;
          var now = new Date();
          var today = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
          var byDate = {};
          (data.records || []).forEach(function (r) { if (r && r.date) byDate[r.date] = r; });
          if (data.today) byDate[today] = Object.assign({ date: today }, data.today);
          var range = rangeSelect.value;
          var prefix = range === 'day' ? today : range === 'month' ? today.slice(0, 7) : range === 'year' ? today.slice(0, 4) : '';
          var picked = Object.keys(byDate).filter(function (date) { return !prefix || date.indexOf(prefix) === 0; }).map(function (date) { return byDate[date]; });
          var totals = {};
          ['videoCount', 'watchTimeSec', 'skipLiveCount', 'skipAdCount', 'blockKeywordCount', 'aiLikeCount', 'speedSkipCount'].forEach(function (field) {
            totals[field] = picked.reduce(function (sum, r) { return sum + (Number(r[field]) || 0); }, 0);
          });
          var avg = totals.videoCount > 0 ? Math.round(totals.watchTimeSec / totals.videoCount) : 0;
          addStat('刷视频数', totals.videoCount);
          addStat('刷视频时长', fmtDuration(totals.watchTimeSec));
          addStat('平均每条', fmtDuration(avg));
          addStat('跳过直播', totals.skipLiveCount);
          addStat('跳过广告', totals.skipAdCount);
          addStat('关键词屏蔽', totals.blockKeywordCount);
          addStat('AI 点赞', totals.aiLikeCount);
          addStat('极速跳过', totals.speedSkipCount);
        }
        async function load() {
          ctx.setMsg('正在读取统计…', '');
          grid.textContent = '';
          try {
            var result = await enh.getStatsData();
            if (!ctx.content.isConnected) return;
            if (!result) { ctx.setMsg('当前页面未加载增强脚本或不支持统计。', 'error'); return; }
            data = result;
            render();
            ctx.setMsg('');
          } catch (e) {
            if (!ctx.content.isConnected) return;
            ctx.setMsg('读取统计失败，请稍后重试。', 'error');
          }
        }
        rangeSelect.addEventListener('change', render);
        ctx.actions.appendChild(makeSubButton('刷新', 'dwd-set-btn-secondary', load));
        load();
      });
    }

    function openEnhSubpage(name) {
      if (name === 'blockKeywords') return openKeywordSubpage();
      if (name === 'onlyResolution') return openResolutionSubpage();
      if (name === 'speedMode') return openSpeedSubpage();
      if (name === 'aiPreference') return openAiSubpage();
      if (name === 'stats') return openStatsSubpage();
    }

    if (!enhReady) {
      enhNote.textContent = '未启用「网页体验增强」。以下增强项暂不可用；请先在「常规」中启用并重启。A-B 循环、画中画可独立使用。';
      setTone(enhNote, 'warning');
    }
    function addEnhRow(key, label, dialog, dialogLabel) {
      var r = mk('div', 'dwd-set-enh-row' + (enhReady ? '' : ' is-disabled'));
      if (!enhReady) r.setAttribute('aria-disabled', 'true');
      var lr = document.createElement('label');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('data-enh', key);
      cb.checked = enhReady ? !!enhState[key] : false;
      cb.disabled = !enhReady;
      if (!enhReady) {
        cb.tabIndex = -1;
        cb.title = '启用「网页体验增强」并重启程序后可使用';
      }
      cb.addEventListener('change', function () {
        if (!enhReady) return;
        setTone(enhNote, '');
        enhNote.textContent = '点击开关即时生效，并保存为默认值。';
        var ok = key === 'autoCleanScreen' ? enh.setAutoClean(cb.checked) : enh.setToggle(key, cb.checked);
        if (!ok) {
          cb.checked = !cb.checked;
          enhNote.textContent = '应用失败，请稍后重试。';
          setTone(enhNote, 'error');
        }
      });
      lr.appendChild(cb);
      lr.appendChild(mk('span', '', label));
      r.appendChild(lr);
      if (dialog) {
        var db = button(dialogLabel || '设置…', 'dwd-set-config', function () { if (enhReady) openEnhSubpage(dialog); });
        db.disabled = !enhReady;
        if (!enhReady) db.tabIndex = -1;
        db.title = enhReady ? label + '设置' : '启用「网页体验增强」并重启程序后可使用';
        r.appendChild(db);
      }
      enhance.appendChild(r);
      return cb;
    }
    var abPrefs = readAbPrefs();
    var abRow = mk('div', 'dwd-set-enh-row');
    var abLabel = document.createElement('label');
    var abCb = document.createElement('input');
    abCb.type = 'checkbox';
    abCb.setAttribute('data-ab-enabled', '1');
    abCb.checked = abPrefs.enabled;
    abCb.title = '开启或关闭 A-B 循环播放工具';
    abLabel.appendChild(abCb);
    abLabel.appendChild(mk('span', '', 'A-B 循环'));
    abRow.appendChild(abLabel);
    var abOptions = mk('div', 'dwd-set-ab-options');
    var abAutoLabel = document.createElement('label');
    abAutoLabel.className = 'dwd-set-check';
    var abAutoCb = document.createElement('input');
    abAutoCb.type = 'checkbox';
    abAutoCb.setAttribute('data-ab-auto-jump', '1');
    abAutoCb.checked = abPrefs.autoJump;
    abAutoLabel.appendChild(abAutoCb);
    abAutoLabel.appendChild(mk('span', '', '设置好循环后自动跳到 A 点'));
    abOptions.appendChild(abAutoLabel);
    var abMsg = mk('div', 'dwd-set-ab-msg');
    var abConfigBtn = button('设置…', 'dwd-set-config', function () {
      var next = !abOptions.classList.contains('is-open');
      abOptions.classList.toggle('is-open', next);
      abConfigBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
    });
    abConfigBtn.setAttribute('aria-expanded', 'false');
    abConfigBtn.title = 'A-B 循环自定义设置';
    abRow.appendChild(abConfigBtn);
    enhance.appendChild(abRow);
    enhance.appendChild(abOptions);
    enhance.appendChild(abMsg);
    abCb.addEventListener('change', function () {
      var want = abCb.checked;
      abCb.disabled = true;
      abMsg.classList.remove('is-show');
      saveAbPrefs({ abLoopEnabled: want }).then(function () {
        abCb.disabled = false;
      }).catch(function (e) {
        abCb.checked = !want;
        abCb.disabled = false;
        abMsg.textContent = '保存失败：' + ((e && e.message) || '未知错误');
        abMsg.classList.add('is-show');
      });
    });
    abAutoCb.addEventListener('change', function () {
      var want = abAutoCb.checked;
      abAutoCb.disabled = true;
      abMsg.classList.remove('is-show');
      saveAbPrefs({ abLoopAutoJump: want }).then(function () {
        abAutoCb.disabled = false;
      }).catch(function (e) {
        abAutoCb.checked = !want;
        abAutoCb.disabled = false;
        abMsg.textContent = '保存失败：' + ((e && e.message) || '未知错误');
        abMsg.classList.add('is-show');
      });
    });
    var pipRow = mk('div', 'dwd-set-enh-row');
    var pipLabel = document.createElement('label');
    var pipCb = document.createElement('input');
    pipCb.type = 'checkbox';
    pipCb.setAttribute('data-pip-enabled', '1');
    pipCb.checked = readPipPref();
    pipCb.title = '开启或关闭原生画中画按钮（实验性）';
    pipLabel.appendChild(pipCb);
    pipLabel.appendChild(mk('span', '', '画中画（实验性）'));
    pipRow.appendChild(pipLabel);
    var pipMsg = mk('div', 'dwd-set-ab-msg');
    enhance.appendChild(pipRow);
    enhance.appendChild(pipMsg);
    pipCb.addEventListener('change', function () {
      var want = pipCb.checked;
      pipCb.disabled = true;
      pipMsg.classList.remove('is-show');
      savePipPref(want).then(function () {
        pipCb.disabled = false;
      }).catch(function (e) {
        pipCb.checked = !want;
        pipCb.disabled = false;
        pipMsg.textContent = '保存失败：' + ((e && e.message) || '未知错误');
        pipMsg.classList.add('is-show');
      });
    });
    var vfRow = mk('div', 'dwd-set-enh-row');
    var vfLabel = document.createElement('label');
    var vfCb = document.createElement('input');
    vfCb.type = 'checkbox';
    vfCb.setAttribute('data-vf-enabled', '1');
    vfCb.checked = readVideoFilterPref();
    vfCb.title = '开启或关闭视频画面调色与变换按钮（亮度/对比度/饱和度/旋转/镜像）';
    vfLabel.appendChild(vfCb);
    vfLabel.appendChild(mk('span', '', '画面调色与变换'));
    vfRow.appendChild(vfLabel);
    var vfMsg = mk('div', 'dwd-set-ab-msg');
    enhance.appendChild(vfRow);
    enhance.appendChild(vfMsg);
    vfCb.addEventListener('change', function () {
      var want = vfCb.checked;
      vfCb.disabled = true;
      vfMsg.classList.remove('is-show');
      saveVideoFilterPref(want).then(function () {
        vfCb.disabled = false;
      }).catch(function (e) {
        vfCb.checked = !want;
        vfCb.disabled = false;
        vfMsg.textContent = '保存失败：' + ((e && e.message) || '未知错误');
        vfMsg.classList.add('is-show');
      });
    });

    var giftRow = mk('div', 'dwd-set-enh-row');
    var giftLabel = document.createElement('label');
    var giftCb = document.createElement('input');
    giftCb.type = 'checkbox';
    giftCb.setAttribute('data-hide-live-gift', '1');
    giftCb.checked = !!(window.__DY_PREFS && window.__DY_PREFS.hideLiveGiftBar === true);
    giftCb.title = '纯 CSS 隐藏直播间底部礼物栏，上方视频自动扩展填充，不影响右侧评论输入框';
    giftLabel.appendChild(giftCb);
    giftLabel.appendChild(mk('span', '', '隐藏直播间礼物栏'));
    giftRow.appendChild(giftLabel);
    var giftMsg = mk('div', 'dwd-set-ab-msg');
    enhance.appendChild(giftRow);
    enhance.appendChild(giftMsg);
    giftCb.addEventListener('change', function () {
      var want = giftCb.checked;
      giftCb.disabled = true;
      giftMsg.classList.remove('is-show');
      if (document.documentElement) {
        document.documentElement.classList.toggle('dwd-hide-live-gift', want);
      }
      if (typeof window.__dySetPrefs !== 'function') {
        giftCb.disabled = false;
        return;
      }
      var base = Object.assign({}, window.__DY_PREFS || {}, { hideLiveGiftBar: want });
      Promise.resolve().then(function () { return window.__dySetPrefs(JSON.stringify(base)); }).then(function (ok) {
        giftCb.disabled = false;
        if (ok === false) {
          giftCb.checked = !want;
          if (document.documentElement) document.documentElement.classList.toggle('dwd-hide-live-gift', !want);
          giftMsg.textContent = '保存失败';
          giftMsg.classList.add('is-show');
          return;
        }
        window.__DY_PREFS = base;
        if (window.__DWD_FLOAT_LAYOUT__ && typeof window.__DWD_FLOAT_LAYOUT__.sync === 'function') {
          window.__DWD_FLOAT_LAYOUT__.sync(true);
        }
      }).catch(function (e) {
        giftCb.checked = !want;
        giftCb.disabled = false;
        if (document.documentElement) document.documentElement.classList.toggle('dwd-hide-live-gift', !want);
        giftMsg.textContent = '保存失败：' + ((e && e.message) || '未知错误');
        giftMsg.classList.add('is-show');
      });
    });

    /* ---- 私信工具（批量表情回应 / 聊天记录导出）常用设置子页 ---- */
    function openImToolsSubpage() {
      var brApi = window.__DWD_IM_BATCH_REACT__;
      var expApi = window.__DWD_IM_EXPORT__;
      var brCfg = (brApi && typeof brApi.getConfig === 'function') ? brApi.getConfig() : null;
      var expCfg = (expApi && typeof expApi.getConfig === 'function') ? expApi.getConfig() : null;
      openSubpage('私信工具', function (ctx) {
        ctx.content.appendChild(mk('div', 'dwd-set-lead', '调整私信批量表情回应与聊天记录导出的默认参数，保存后即时生效。'));
        var delayInput = null, remOpt = null, fmtSelect = null, throttleInput = null;
        if (brCfg) {
          var gBr = addSubGroup(ctx.content, '私信批量表情回应');
          var delayField = mk('div', 'dwd-set-field');
          delayField.appendChild(mk('div', 'dwd-set-label', '表情点击间隔（ms）'));
          delayInput = makeSubInput('number', '', brCfg.delayMs, '100');
          delayInput.min = '40'; delayInput.max = '800'; delayInput.step = '10';
          delayField.appendChild(delayInput);
          delayField.appendChild(mk('div', 'dwd-set-help', '范围 40–800 ms，过快可能漏点，默认 100 ms。'));
          gBr.appendChild(delayField);
          remOpt = addOption(gBr, '记住上次勾选的表情顺序', !!brCfg.remember, false);
        }
        if (expCfg) {
          var gExp = addSubGroup(ctx.content, '私信聊天记录导出');
          var fmtField = mk('div', 'dwd-set-field');
          fmtField.appendChild(mk('div', 'dwd-set-label', '默认导出格式'));
          fmtSelect = document.createElement('select');
          fmtSelect.className = 'dwd-set-input';
          [['md', 'Markdown（按日分组）'], ['txt', 'TXT（简洁可读）'], ['json', 'JSON（完整结构）'], ['html', 'HTML（对话气泡）']].forEach(function (pair) {
            var opt = document.createElement('option');
            opt.value = pair[0]; opt.textContent = pair[1];
            if (pair[0] === expCfg.format) opt.selected = true;
            fmtSelect.appendChild(opt);
          });
          fmtField.appendChild(fmtSelect);
          gExp.appendChild(fmtField);
          var thField = mk('div', 'dwd-set-field');
          thField.appendChild(mk('div', 'dwd-set-label', '翻页节流间隔（ms）'));
          throttleInput = makeSubInput('number', '', expCfg.scrollThrottleMs, '80');
          throttleInput.min = '40'; throttleInput.max = '300'; throttleInput.step = '10';
          thField.appendChild(throttleInput);
          thField.appendChild(mk('div', 'dwd-set-help', '范围 40–300 ms，默认 80 ms；弱网可适当调大。'));
          gExp.appendChild(thField);
        }
        if (!brCfg && !expCfg) {
          ctx.content.appendChild(mk('div', 'dwd-set-empty', '请先在「常规 → 启动脚本」中启用对应私信脚本并重启。'));
        }
        ctx.actions.appendChild(makeSubButton('取消', 'dwd-set-btn-secondary', ctx.close));
        ctx.actions.appendChild(makeSubButton('保存', 'dwd-set-btn-primary', function () {
          if (brCfg && delayInput) {
            var d = parseInt(delayInput.value, 10);
            if (!(d >= 40 && d <= 800)) { ctx.setMsg('表情点击间隔请输入 40–800 之间的整数。', 'error'); return; }
            brApi.setConfig({ delayMs: d, remember: !!(remOpt && remOpt.input.checked) });
          }
          if (expCfg && throttleInput) {
            var th = parseInt(throttleInput.value, 10);
            if (!(th >= 40 && th <= 300)) { ctx.setMsg('翻页节流间隔请输入 40–300 之间的整数。', 'error'); return; }
            expApi.setConfig({ format: fmtSelect ? fmtSelect.value : expCfg.format, scrollThrottleMs: th });
          }
          ctx.close();
        }));
      });
    }
    var imReady = !!(
      (window.__DWD_IM_BATCH_REACT__ && typeof window.__DWD_IM_BATCH_REACT__.getConfig === 'function') ||
      (window.__DWD_IM_EXPORT__ && typeof window.__DWD_IM_EXPORT__.getConfig === 'function')
    );
    var imRow = mk('div', 'dwd-set-enh-row' + (imReady ? '' : ' is-disabled'));
    if (!imReady) imRow.setAttribute('aria-disabled', 'true');
    var imLabel = document.createElement('label');
    imLabel.appendChild(mk('span', '', '私信工具（表情回应 / 记录导出）'));
    imRow.appendChild(imLabel);
    var imCfgBtn = button('设置…', 'dwd-set-config', function () { if (imReady) openImToolsSubpage(); });
    imCfgBtn.disabled = !imReady;
    if (!imReady) imCfgBtn.tabIndex = -1;
    imCfgBtn.title = imReady ? '私信批量表情与记录导出参数设置' : '请在「常规 → 启动脚本」启用对应私信脚本并重启';
    imRow.appendChild(imCfgBtn);
    enhance.appendChild(imRow);

    ENH_ROWS.forEach(function (o) { addEnhRow(o.k, o.label, o.dialog, o.dialogLabel); });
    addEnhRow('autoCleanScreen', '自动清屏（等同按 J）', null, null);
    var tools = mk('div', 'dwd-set-tools');
    var statsBtn = button('统计', 'dwd-set-btn dwd-set-btn-secondary dwd-set-grow', function () { if (enhReady) openStatsSubpage(); });
    statsBtn.disabled = !enhReady;
    statsBtn.title = enhReady ? '查看本地统计' : '启用「网页体验增强」并重启程序后可使用';
    tools.appendChild(statsBtn);
    enhance.appendChild(tools);

    /* ---- 更新 ---- */
    var update = pages.update;
    var upSection = mk('section', 'dwd-set-section');
    var upNote = mk('div', 'dwd-set-status');
    upNote.style.marginTop = '0';
    if (window.__DY_UPDATE_ERROR) {
      upNote.textContent = '上次更新失败：' + window.__DY_UPDATE_ERROR;
      setTone(upNote, 'error');
    } else {
      upNote.textContent = '当前版本 v' + (window.__DY_APP_VERSION || '?');
    }
    upSection.appendChild(upNote);
    var upNotes = mk('div', 'dwd-set-notes');
    upSection.appendChild(upNotes);
    function setNotes(txt) {
      var t = String(txt || '').trim();
      if (!t) { upNotes.style.display = 'none'; upNotes.textContent = ''; return; }
      upNotes.style.display = 'block';
      upNotes.textContent = t.length > 600 ? t.slice(0, 600) + '…' : t;
    }
    var upActions = mk('div', 'dwd-set-update-actions');
    var upBtn = button('检查更新', 'dwd-set-btn dwd-set-btn-secondary dwd-set-block', function () {});
    var upRepo = button('GitHub 项目仓库', 'dwd-set-btn dwd-set-btn-ghost dwd-set-block', function () {});
    var upSkip = button('跳过此版本', 'dwd-set-btn dwd-set-btn-secondary dwd-set-block', function () {});
    upSkip.style.display = 'none';
    upActions.appendChild(upBtn);
    upActions.appendChild(upSkip);
    upActions.appendChild(upRepo);
    upSection.appendChild(upActions);
    update.appendChild(upSection);
    var upMode = 'check';
    var upBusy = false;
    var upLatest = '';
    function setUpNote(txt, tone) {
      upNote.textContent = txt;
      setTone(upNote, tone || '');
    }
    upRepo.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof window.__dyOpenRepo !== 'function') { setUpNote('当前环境不支持打开系统浏览器', 'error'); return; }
      window.__dyOpenRepo().then(function (res) {
        if (!res || !res.ok) setUpNote('打开浏览器失败：' + ((res && res.error) || '未知错误'), 'error');
      }).catch(function (e) {
        setUpNote('打开浏览器失败：' + ((e && e.message) || '未知错误'), 'error');
      });
    });
    upSkip.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (!upLatest || typeof window.__dySetPrefs !== 'function') return;
      var base = Object.assign({}, window.__DY_PREFS || {});
      base.skippedVersion = upLatest;
      window.__dySetPrefs(JSON.stringify(base)).then(function (ok) {
        if (ok === false) { setUpNote('保存跳过版本失败', 'error'); return; }
        window.__DY_PREFS = base;
        upMode = 'check';
        upLatest = '';
        upBtn.textContent = '检查更新';
        upSkip.style.display = 'none';
        setNotes('');
        setUpNote('已跳过 v' + base.skippedVersion + '，当前 v' + (window.__DY_APP_VERSION || '?'));
      }).catch(function (e) {
        setUpNote('保存跳过版本失败：' + ((e && e.message) || '未知错误'), 'error');
      });
    });
    upBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (upBusy) return;
      if (upMode === 'update') {
        if (typeof window.__dyStartUpdate !== 'function') { setUpNote('当前环境不支持自动更新', 'error'); return; }
        upBusy = true;
        upBtn.disabled = true;
        upBtn.textContent = '正在下载并校验…';
        setUpNote('下载更新包并校验 SHA256，完成后会自动替换并重启…', '');
        window.__dyStartUpdate().then(function (res) {
          if (!res || !res.ok) {
            upBusy = false;
            upBtn.disabled = false;
            upBtn.textContent = '重试更新';
            setUpNote('更新失败：' + ((res && res.error) || '未知错误'), 'error');
            return;
          }
          upBtn.textContent = '正在替换并重启…';
          setUpNote('校验通过，正在替换并重启程序…', 'success');
        }).catch(function (e) {
          upBusy = false;
          upBtn.disabled = false;
          upBtn.textContent = '重试更新';
          setUpNote('更新失败：' + ((e && e.message) || '未知错误'), 'error');
        });
        return;
      }
      if (typeof window.__dyCheckUpdate !== 'function') { setUpNote('当前环境不支持检查更新', 'error'); return; }
      upBusy = true;
      upBtn.disabled = true;
      upBtn.textContent = '检查中…';
      setUpNote('正在检查 GitHub 最新版本…', '');
      upSkip.style.display = 'none';
      setNotes('');
      window.__dyCheckUpdate().then(function (res) {
        upBusy = false;
        upBtn.disabled = false;
        if (!res || !res.ok) {
          upBtn.textContent = '检查更新';
          setUpNote('检查失败：' + ((res && res.error) || '网络错误'), 'error');
          return;
        }
        if (res.skipped) {
          upMode = 'update';
          upLatest = res.latest || '';
          upBtn.textContent = '仍要更新到 v' + res.latest;
          setUpNote('已跳过 v' + res.latest + '（当前 v' + res.current + '）');
          setNotes(res.notes);
          return;
        }
        if (!res.hasUpdate) {
          upBtn.textContent = '检查更新';
          setUpNote('已是最新版本 v' + (res.current || window.__DY_APP_VERSION || '?'), 'success');
          return;
        }
        upMode = 'update';
        upLatest = res.latest || '';
        upBtn.textContent = '立即更新到 v' + res.latest;
        setUpNote('发现新版本 v' + res.latest + '（当前 v' + res.current + '）' + (res.signed === false ? ' · 未签名' : ''), 'success');
        setNotes(res.notes);
        upSkip.style.display = res.signed === false ? 'none' : '';
      }).catch(function (e) {
        upBusy = false;
        upBtn.disabled = false;
        upBtn.textContent = '检查更新';
        setUpNote('检查失败：' + ((e && e.message) || '网络错误'), 'error');
      });
    });
    var pendingUp = window.__DY_PENDING_UPDATE;
    if (pendingUp && pendingUp.latest && !(window.__DY_PREFS && window.__DY_PREFS.skippedVersion === pendingUp.latest)) {
      upMode = 'update';
      upLatest = pendingUp.latest;
      upBtn.textContent = '立即更新到 v' + pendingUp.latest;
      setUpNote('发现新版本 v' + pendingUp.latest + (pendingUp.prefetched ? '（已在后台下载完成）' : '') + '，当前 v' + (window.__DY_APP_VERSION || '?'), 'success');
      setNotes(pendingUp.notes);
      upSkip.style.display = pendingUp.signed === false ? 'none' : '';
    }

    /* ---- 账号：多账号管理（独立 Profile） + 高敏感 Cookie 导出 ---- */
    var account = pages.account;
    var acctSection = mk('section', 'dwd-set-section');
    acctSection.appendChild(mk('div', 'dwd-set-section-title', '多账号管理'));
    var acctCard = mk('div', 'dwd-set-card');
    var acctMsg = mk('div', 'dwd-set-hint-compact', '');
    var acctAddWrap = mk('div', 'dwd-acct-inline');
    acctAddWrap.style.cssText = 'display:none;margin-top:8px;';
    var acctAddInput = makeSubInput('text', '', '', '输入账号备注名（如：小号）');
    acctAddInput.maxLength = 32;
    var acctAddOk = button('添加', 'dwd-acct-op is-primary', function () {});
    var acctAddCancel = button('取消', 'dwd-acct-op', function () {
      acctAddWrap.style.display = 'none';
      acctAddInput.value = '';
      acctAddBtn.style.display = '';
    });
    acctAddWrap.appendChild(acctAddInput);
    acctAddWrap.appendChild(acctAddOk);
    acctAddWrap.appendChild(acctAddCancel);

    var acctAddBtn = button('+ 添加账号', 'dwd-set-btn dwd-set-btn-secondary dwd-set-block', function () {
      acctAddBtn.style.display = 'none';
      acctAddWrap.style.display = 'flex';
      acctAddInput.focus();
    });
    acctAddBtn.style.cssText = 'margin-top:8px;min-height:32px;padding:6px 10px;font-size:12.5px;';

    var acctListState = (window.__DY_PREFS && Array.isArray(window.__DY_PREFS.accounts) && window.__DY_PREFS.accounts.length)
      ? window.__DY_PREFS.accounts.slice()
      : [{ id: 'default', name: '默认账号', profileName: '' }];
    var acctActiveId = (window.__DY_PREFS && window.__DY_PREFS.activeAccountId) || 'default';
    var acctBusy = false;

    function setAcctMsg(txt, tone) {
      acctMsg.textContent = txt || '';
      setTone(acctMsg, tone || '');
    }

    function syncAcctState(res) {
      if (!res) return;
      if (Array.isArray(res.accounts) && res.accounts.length) acctListState = res.accounts.slice();
      if (typeof res.activeAccountId === 'string' && res.activeAccountId) acctActiveId = res.activeAccountId;
      if (window.__DY_PREFS) {
        window.__DY_PREFS.accounts = acctListState.slice();
        window.__DY_PREFS.activeAccountId = acctActiveId;
      }
    }

    function renderAccountList() {
      acctCard.textContent = '';
      acctListState.forEach(function (item) {
        var isActive = item.id === acctActiveId;
        var isDefault = item.id === 'default';
        var row = mk('div', 'dwd-acct-row');
        var info = mk('div', 'dwd-acct-info');
        var nameEl = mk('span', 'dwd-acct-name', item.name || item.id);
        nameEl.title = item.name || item.id;
        info.appendChild(nameEl);
        if (isActive) info.appendChild(mk('span', 'dwd-acct-badge', '当前'));
        var ops = mk('div', 'dwd-acct-ops');

        if (!isActive) {
          var swBtn = button('切换', 'dwd-acct-op is-primary', function () {
            if (acctBusy || typeof window.__dyAccount !== 'function') return;
            acctBusy = true;
            setAcctMsg('正在切换到「' + (item.name || item.id) + '」…', '');
            window.__dyAccount('switch', { id: item.id }).then(function (res) {
              acctBusy = false;
              syncAcctState(res);
              renderAccountList();
            }).catch(function (e) {
              acctBusy = false;
              setAcctMsg('切换失败：' + ((e && e.message) || '未知错误'), 'error');
            });
          });
          ops.appendChild(swBtn);
        }

        var renBtn = button('改名', 'dwd-acct-op', function () {
          if (acctBusy) return;
          row.textContent = '';
          var ed = mk('div', 'dwd-acct-inline');
          var inp = makeSubInput('text', '', item.name || '', '新备注名');
          inp.maxLength = 32;
          var saveR = button('保存', 'dwd-acct-op is-primary', function () {
            var nextName = String(inp.value || '').trim();
            if (!nextName) { setAcctMsg('备注名不能为空', 'error'); return; }
            if (typeof window.__dyAccount !== 'function') return;
            acctBusy = true;
            window.__dyAccount('rename', { id: item.id, name: nextName }).then(function (res) {
              acctBusy = false;
              syncAcctState(res);
              setAcctMsg('已重命名为「' + nextName + '」', 'success');
              renderAccountList();
            }).catch(function (e) {
              acctBusy = false;
              setAcctMsg('重命名失败：' + ((e && e.message) || '未知错误'), 'error');
            });
          });
          var cancelR = button('取消', 'dwd-acct-op', function () { renderAccountList(); });
          inp.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') saveR.click();
            else if (ev.key === 'Escape') cancelR.click();
          });
          ed.appendChild(inp);
          ed.appendChild(saveR);
          ed.appendChild(cancelR);
          row.appendChild(ed);
          inp.focus();
          inp.select();
        });
        ops.appendChild(renBtn);

        if (!isDefault) {
          var delArmed = false;
          var delBtn = button('删除', 'dwd-acct-op', function () {
            if (acctBusy || typeof window.__dyAccount !== 'function') return;
            if (!delArmed) {
              delArmed = true;
              delBtn.textContent = '确认删除?';
              delBtn.classList.add('is-danger');
              return;
            }
            acctBusy = true;
            setAcctMsg('正在删除「' + (item.name || item.id) + '」…', '');
            window.__dyAccount('delete', { id: item.id }).then(function (res) {
              acctBusy = false;
              syncAcctState(res);
              setAcctMsg(res && res.switchedToDefault ? '已删除并切回默认账号' : '已删除账号', 'success');
              renderAccountList();
            }).catch(function (e) {
              acctBusy = false;
              setAcctMsg('删除失败：' + ((e && e.message) || '未知错误'), 'error');
              renderAccountList();
            });
          });
          ops.appendChild(delBtn);
        }

        row.appendChild(info);
        row.appendChild(ops);
        acctCard.appendChild(row);
      });
    }

    acctAddOk.addEventListener('click', function () {
      var name = String(acctAddInput.value || '').trim();
      if (!name) { setAcctMsg('请输入账号备注名', 'error'); return; }
      if (acctBusy || typeof window.__dyAccount !== 'function') return;
      acctBusy = true;
      window.__dyAccount('add', { name: name }).then(function (res) {
        acctBusy = false;
        syncAcctState(res);
        acctAddInput.value = '';
        acctAddWrap.style.display = 'none';
        acctAddBtn.style.display = '';
        setAcctMsg('已添加「' + name + '」，点击「切换」即可扫码登录。', 'success');
        renderAccountList();
      }).catch(function (e) {
        acctBusy = false;
        setAcctMsg('添加失败：' + ((e && e.message) || '未知错误'), 'error');
      });
    });
    acctAddInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') acctAddOk.click();
      else if (ev.key === 'Escape') acctAddCancel.click();
    });

    renderAccountList();
    if (typeof window.__dyAccount === 'function') {
      window.__dyAccount('list', {}).then(function (res) {
        syncAcctState(res);
        renderAccountList();
      }).catch(function () {});
    }

    acctSection.appendChild(acctCard);
    acctSection.appendChild(acctAddBtn);
    acctSection.appendChild(acctAddWrap);
    acctSection.appendChild(acctMsg);
    account.appendChild(acctSection);

    var cookieSection = mk('section', 'dwd-set-section');
    cookieSection.appendChild(mk('div', 'dwd-set-section-title', '账号登录 Cookie'));
    var cookieWarn = mk('div', 'dwd-set-warning', '⚠ 警示：Cookie 等同当前抖音账号的登录凭据，可绕过密码直接访问账号。仅限你本人登录的账号使用；切勿发给任何人、粘贴到不可信网站或脚本、截屏或留存在共享电脑上。复制后请尽快清除剪贴板，用毕关闭面板。');
    cookieSection.appendChild(cookieWarn);
    var cookieBtn = button('导出并复制登录 Cookie JSON', 'dwd-set-btn dwd-set-btn-danger dwd-set-block', function () {});
    var cookieCopy = button('再次复制到剪贴板', 'dwd-set-btn dwd-set-btn-secondary dwd-set-block', function () {});
    cookieCopy.style.display = 'none';
    cookieCopy.style.marginTop = '7px';
    var cookieStatus = mk('div', 'dwd-set-status');
    function setCookieStatus(txt, tone) { cookieStatus.textContent = txt; setTone(cookieStatus, tone || ''); }
    var cookieArmed = false, cookieBusy = false;
    function nativeCopy() {
      if (cookieBusy || typeof window.__dyCopyLoginCookies !== 'function') return;
      cookieBusy = true;
      cookieBtn.disabled = true;
      cookieCopy.disabled = true;
      setCookieStatus('正在读取当前会话并生成 Cookie-Editor 兼容 JSON，直接写入系统剪贴板（不明文回传页面、不上传、不写日志）…', '');
      Promise.resolve().then(function () { return window.__dyCopyLoginCookies(); }).then(function (res) {
        cookieBusy = false;
        cookieCopy.disabled = false;
        if (res && res.ok && res.copiedToClipboard) {
          cookieArmed = true;
          cookieBtn.textContent = '已导出 ' + (res.count || 0) + ' 条 Cookie JSON 并已复制';
          cookieBtn.disabled = true;
          cookieCopy.style.display = '';
          setCookieStatus('✓ 已导出 ' + (res.count || 0) + ' 条 Cookie 的完整属性 JSON 到系统剪贴板，可在 Cookie-Editor 用 Import → JSON（粘贴）导入。页面不显示明文；仅限本人账号使用，导入后请尽快清除剪贴板，用毕关闭面板。', 'success');
          return;
        }
        cookieArmed = false;
        cookieBtn.disabled = false;
        cookieBtn.textContent = '导出并复制登录 Cookie JSON';
        setCookieStatus((res && res.error) || '读取失败，请确认已在当前封装包内登录抖音账号后重试。', 'error');
      }).catch(function () {
        cookieBusy = false; cookieArmed = false;
        cookieBtn.disabled = false;
        cookieCopy.disabled = false;
        cookieBtn.textContent = '导出并复制登录 Cookie JSON';
        setCookieStatus('读取失败，请确认已在当前封装包内登录抖音账号后重试。', 'error');
      });
    }
    cookieCopy.addEventListener('click', function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      if (!ev.isTrusted) return;
      nativeCopy();
    });
    cookieBtn.addEventListener('click', function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      if (!ev.isTrusted || cookieBusy) return;
      if (typeof window.__dyCopyLoginCookies !== 'function') {
        setCookieStatus('当前版本或环境不支持读取本机登录 Cookie。', 'error');
        return;
      }
      if (!cookieArmed) {
        cookieArmed = true;
        cookieBtn.textContent = '再次点击确认：导出 JSON 并复制';
        setCookieStatus('请确认这是你本人的账号，并已阅读上方警示。此操作会把含完整 Cookie 值与属性的 JSON 写入系统剪贴板。', 'warning');
        return;
      }
      nativeCopy();
    });
    cookieSection.appendChild(cookieBtn);
    cookieSection.appendChild(cookieCopy);
    cookieSection.appendChild(cookieStatus);
    account.appendChild(cookieSection);
  }

  function ensureButton() {
    if (btn) return;
    var gearSvg = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="2.7"/><path d="M16.2 10a6.2 6.2 0 0 0-.1-1.1l1.6-1.2-1.5-2.6-1.9.7a6.3 6.3 0 0 0-1.9-1.1L12.1 2.7H8l-.3 2a6.3 6.3 0 0 0-1.9 1.1l-1.9-.7-1.5 2.6L4 8.9a6.2 6.2 0 0 0 0 2.2l-1.6 1.2 1.5 2.6 1.9-.7a6.3 6.3 0 0 0 1.9 1.1l.3 2h4.1l.3-2a6.3 6.3 0 0 0 1.9-1.1l1.9.7 1.5-2.6-1.6-1.2c.1-.4.1-.7.1-1.1Z"/></svg>';
    btn = window.__DWD_DOCK__.register({
      id: 'settings',
      domId: 'dwd-settings-btn',
      group: 'global',
      order: 80,
      tip: '桌面版设置',
      iconHtml: gearSvg,
      onClick: function () {
        if (panel && panel.style.display === 'flex') {
          closePanel();
          return;
        }
        renderPanel();
        if (panel && !panel.dataset.dwdWheelGuard) {
          panel.dataset.dwdWheelGuard = '1';
          panel.addEventListener('wheel', function (e) { e.stopPropagation(); }, { passive: true });
        }
        panel.style.display = 'flex';
        window.__DWD_DOCK__.setPopupOpen('settings', true);
        window.dispatchEvent(new CustomEvent('dwd-popup-open', { detail: 'settings' }));
      }
    });

    fsBtn = window.__DWD_DOCK__.register({
      id: 'fullscreen',
      domId: 'dwd-fullscreen-btn',
      group: 'global',
      order: 50,
      tip: '无边框全屏（F11）',
      iconHtml: '',
      onClick: function () {
        if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
          try {
            var p = document.exitFullscreen();
            if (p && typeof p.catch === 'function') p.catch(function () {});
          } catch (e) {}
          return;
        }
        if (typeof window.__dyFullscreen === 'function') window.__dyFullscreen('toggle').catch(function () {});
      }
    });
    window.addEventListener('dwd-fullscreen-change', refreshFsBtn);
    refreshFsBtn();

    // T2 Emoji manager lightweight placeholder: loads 21-emoji-manager.js on first click.
    var disList = (window.__DY_PREFS && Array.isArray(window.__DY_PREFS.disabled_scripts))
      ? window.__DY_PREFS.disabled_scripts
      : [];
    if (typeof window.__dyRequestScripts === 'function' && disList.indexOf('21-emoji-manager.js') < 0) {
      var smileSvg = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7.2"/><path d="M7.2 12.2c.8 1.2 1.8 1.8 2.8 1.8s2-.6 2.8-1.8"/><circle cx="7.4" cy="8.2" r="0.8" fill="currentColor" stroke="none"/><circle cx="12.6" cy="8.2" r="0.8" fill="currentColor" stroke="none"/></svg>';
      window.__DWD_DOCK__.register({
        id: 'emoji',
        domId: 'dwd-emoji-btn',
        group: 'global',
        order: 70,
        tip: '收藏表情包管理',
        iconHtml: smileSvg,
        onClick: function () {
          window.__DWD_PENDING_EMOJI_OPEN__ = true;
          requestScriptGroup('emoji');
        }
      });
    }

    window.addEventListener('dwd-cache-alert', function (ev) {
      applyCacheAlertBadge(ev && ev.detail);
    });
    if (window.__DWD_CACHE_ALERT__) applyCacheAlertBadge(window.__DWD_CACHE_ALERT__);

    document.addEventListener('click', function () { closePanel(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closePanel();
    });
    window.addEventListener('dwd-popup-open', function (ev) {
      var id = (ev && ev.detail && typeof ev.detail === 'object') ? ev.detail.id : (ev && ev.detail);
      if (id && id !== 'settings') closePanel();
    });
    window.addEventListener('dwd-float-placement', function (ev) {
      var pl = ev && ev.detail && ev.detail.placement;
      if (pl === 'modal' || pl === 'overlay') closePanel();
    });
  }

  function applyCacheAlertBadge(info) {
    if (!window.__DWD_DOCK__) return;
    var warn = !!(info && info.exceedsThreshold);
    window.__DWD_DOCK__.update('settings', {
      badge: warn ? '!' : '',
      tip: warn ? '桌面版设置（缓存已超 500 MB，建议清理）' : '桌面版设置'
    });
  }

  function refreshFsBtn() {
    if (!fsBtn || !window.__DWD_DOCK__) return;
    var on = !!window.__DY_FULLSCREEN__;
    var enter = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8V3.5H8M12 3.5h4.5V8M16.5 12v4.5H12M8 16.5H3.5V12"/></svg>';
    var exit = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3.5V8H3.5M12 3.5V8h4.5M16.5 12H12v4.5M3.5 12H8v4.5"/></svg>';
    window.__DWD_DOCK__.update('fullscreen', {
      iconHtml: on ? exit : enter,
      tip: (on ? '退出' : '进入') + '无边框全屏（' + currentShortcut() + '）',
      active: on,
      ariaPressed: on ? 'true' : 'false'
    });
  }

  function GM_registerMenuCommand(name, fn) { menu.push({ id: name, name: name, fn: fn }); return name; }
  function GM_unregisterMenuCommand(id) {
    for (var i = menu.length - 1; i >= 0; i--) if (menu[i].id === id) menu.splice(i, 1);
  }

  function GM_notification(o) { try { console.log('[gm-shim] notify:', typeof o === 'string' ? o : (o && o.text)); } catch (e) {} }
  function GM_openInTab(u) { return window.open(u, '_blank'); }
  function GM_log() { try { console.log.apply(console, ['[GM]'].concat([].slice.call(arguments))); } catch (e) {} }

  Object.assign(window, {
    GM_getValue: GM_getValue,
    GM_setValue: GM_setValue,
    GM_deleteValue: GM_deleteValue,
    GM_listValues: GM_listValues,
    GM_addStyle: GM_addStyle,
    GM_setClipboard: GM_setClipboard,
    GM_xmlhttpRequest: GM_xmlhttpRequest,
    GM_registerMenuCommand: GM_registerMenuCommand,
    GM_unregisterMenuCommand: GM_unregisterMenuCommand,
    GM_notification: GM_notification,
    GM_openInTab: GM_openInTab,
    GM_log: GM_log,
    GM_info: { script: { name: 'injected', version: '1.0' }, scriptHandler: 'launcher', version: '1.0' },
    unsafeWindow: window
  });

  // Launch-time injected prefs are a snapshot; refresh from the host so F5/new documents
  // see settings just saved in this process (e.g. PiP enabled/disabled).
  (function refreshLivePrefs() {
    if (typeof window.__dyGetPrefs !== 'function') return;
    Promise.resolve().then(function () { return window.__dyGetPrefs(); }).then(function (server) {
      if (!server || typeof server !== 'object') return;
      var merged = Object.assign({}, window.__DY_PREFS || {}, server);
      window.__DY_PREFS = merged;
      if (document.documentElement) {
        document.documentElement.classList.toggle('dwd-hide-live-gift', merged.hideLiveGiftBar === true);
      }
      window.dispatchEvent(new CustomEvent('dwd-prefs-refreshed', { detail: merged }));
    }).catch(function () {});
  })();

  if (document.documentElement) ensureButton();
  else document.addEventListener('DOMContentLoaded', ensureButton, { once: true });
})();
