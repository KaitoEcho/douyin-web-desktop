/* SPDX-License-Identifier: MIT - Copyright (c) 2026 YG */
/* GM_* 兼容层：让 Tampermonkey 用户脚本能直接在启动器里注入运行（无需安装扩展） */
(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (window.__GM_SHIM__) return;
  window.__GM_SHIM__ = '1.2';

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
  function GM_setClipboard(t) { try { navigator.clipboard.writeText(String(t)); } catch (e) {} }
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
          var bin = atob(res.base64 || '');
          var u8 = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
          var out = rt === 'blob'
            ? new Blob([u8], res.contentType ? { type: res.contentType } : undefined)
            : u8.buffer;
          if (o.onload) o.onload({ status: res.status || 200, statusText: res.statusText || '', response: out, responseText: '', finalUrl: res.finalUrl || o.url });
        } else {
          if (o.onload) o.onload({ status: res.status || 200, statusText: res.statusText || '', responseText: res.responseText || '', response: res.responseText || '', finalUrl: res.finalUrl || o.url });
        }
      }).catch(function (e) { if (!aborted && o.onerror) o.onerror(e); });
      return ctl;
    }
    var opts = { method: o.method || 'GET', headers: o.headers || {} };
    if (o.data) opts.body = o.data;
    if (o.responseType === 'blob') {
      fetch(o.url, opts).then(function (r) {
        return r.blob().then(function (b) { return { r: r, b: b }; });
      }).then(function (x) {
        if (!aborted && o.onload) o.onload({ status: x.r.status, statusText: x.r.statusText, response: x.b, responseText: '', finalUrl: x.r.url || o.url });
      }).catch(function (e) { if (!aborted && o.onerror) o.onerror(e); });
    } else {
      fetch(o.url, opts)
        .then(function (r) { return r.text().then(function (t) { return { r: r, t: t }; }); })
        .then(function (x) {
          if (aborted) return;
          if (o.onload) o.onload({ status: x.r.status, statusText: x.r.statusText, responseText: x.t, response: x.t, finalUrl: x.r.url });
        })
        .catch(function (e) { if (!aborted && o.onerror) o.onerror(e); });
    }
    return ctl;
  }

  var menu = [];
  window.__GM_MENU__ = menu;
  var btn = null, panel = null, btnTimer = null;

  // 右下角悬浮菜单键（位于下载按钮正下方）：鼠标靠近右下角时才淡入，
  // 平时完全隐藏，避免遮挡抖音的左侧导航和顶部功能。
  var ZONE_R = 110, ZONE_B = 200;
  var winW = window.innerWidth, winH = window.innerHeight;
  var lastInside = false, lastMoveTs = 0;

  function showBtn(on) {
    if (!btn) return;
    if (on) {
      if (btn.style.opacity !== '.9') btn.style.opacity = '.9';
      if (btnTimer) { clearTimeout(btnTimer); btnTimer = null; }
    } else if (!btnTimer && (!panel || panel.style.display !== 'block')) {
      btnTimer = setTimeout(function () { btn.style.opacity = '0'; btnTimer = null; }, 1200);
    }
  }

  function closePanel() {
    if (panel && panel.style.display === 'block') {
      panel.style.display = 'none';
      if (!lastInside) showBtn(false);
    }
  }

  function renderPanel() {
    if (!panel) {
      panel = document.createElement('div');
      panel.style.cssText = 'position:fixed;right:56px;bottom:102px;min-width:180px;max-width:320px;padding:6px;' +
        'background:rgba(20,20,20,.92);color:#fff;border-radius:10px;font:13px/1.6 system-ui,sans-serif;' +
        'z-index:2147483647;box-shadow:0 4px 16px rgba(0,0,0,.45);display:none';
      panel.addEventListener('click', function (ev) { ev.stopPropagation(); });
      (document.documentElement).appendChild(panel);
    }
    panel.textContent = '';
    if (!menu.length) {
      var e = document.createElement('div');
      e.textContent = '（无脚本菜单）';
      e.style.cssText = 'padding:4px 8px;opacity:.6';
      panel.appendChild(e);
    }
    menu.forEach(function (m) {
      var it = document.createElement('div');
      it.textContent = m.name;
      it.style.cssText = 'padding:5px 8px;border-radius:6px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      it.addEventListener('mouseenter', function () { it.style.background = 'rgba(255,255,255,.14)'; });
      it.addEventListener('mouseleave', function () { it.style.background = 'transparent'; });
      it.addEventListener('click', function (ev) {
        ev.stopPropagation();
        closePanel();
        try { m.fn(); } catch (err) { console.warn('[gm-shim] menu error', err); }
      });
      panel.appendChild(it);
    });
  }

  function ensureButton() {
    if (btn) return;
    btn = document.createElement('div');
    btn.textContent = '\u2699';
    btn.title = '脚本菜单';
    btn.style.cssText = 'position:fixed;right:17px;bottom:102px;width:32px;height:32px;line-height:30px;text-align:center;' +
      'font-size:17px;color:#fff;background:rgba(20,20,20,.72);border-radius:50%;cursor:pointer;' +
      'z-index:2147483647;user-select:none;font-family:system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.35);' +
      'opacity:0;transition:opacity .18s';
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      renderPanel();
      panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
    });
    btn.addEventListener('mouseenter', function () { lastInside = true; showBtn(true); });
    (document.documentElement).appendChild(btn);

    window.addEventListener('resize', function () {
      winW = window.innerWidth;
      winH = window.innerHeight;
    }, { passive: true });

    document.addEventListener('mousemove', function (e) {
      var now = performance.now();
      if (now - lastMoveTs < 50) return;
      lastMoveTs = now;
      var inside = e.clientX > winW - ZONE_R && e.clientY > winH - ZONE_B;
      if (inside !== lastInside) {
        lastInside = inside;
        showBtn(inside);
      }
    }, { capture: true, passive: true });

    document.addEventListener('click', function () { closePanel(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closePanel();
    });
  }

  function renderMenu() {
    if (!menu.length) return;
    if (document.documentElement) ensureButton(); else document.addEventListener('DOMContentLoaded', ensureButton, { once: true });
    if (panel && panel.style.display === 'block') renderPanel();
  }

  function GM_registerMenuCommand(name, fn) { menu.push({ id: name, name: name, fn: fn }); renderMenu(); return name; }
  function GM_unregisterMenuCommand(id) {
    for (var i = menu.length - 1; i >= 0; i--) if (menu[i].id === id) menu.splice(i, 1);
    if (panel && panel.style.display === 'block') renderPanel();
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
})();
