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

  var SCRIPT_OPTS = [
    { f: '10-frequenk-enhancer.user.js', label: '网页体验增强' },
    { f: '17-glass-nav.js', label: '隐藏左侧入口' },
    { f: '18-hide-assistant.js', label: '隐藏智能助手' },
    { f: '21-emoji-manager.js', label: '表情包管理' }
  ];
  var ENH_ROWS = [
    { k: 'skipLive', label: '跳直播' },
    { k: 'skipAd', label: '跳广告' },
    { k: 'blockKeywords', label: '内容屏蔽', dialog: 'blockKeywords', dialogLabel: '关键词…' },
    { k: 'autoHighRes', label: '最高清' },
    { k: 'onlyResolution', label: '分辨率筛选', dialog: 'onlyResolution', dialogLabel: '目标…' },
    { k: 'aiPreference', label: 'AI 喜好', dialog: 'aiPreference', dialogLabel: '配置…' },
    { k: 'speedMode', label: '定时切换', dialog: 'speedMode', dialogLabel: '时长…' }
  ];

  // 右下角齿轮（位于下载按钮正下方）：鼠标靠近右下角时才淡入，平时完全隐藏。
  var ZONE_R = 110, ZONE_B = 200;
  var winW = window.innerWidth, winH = window.innerHeight;
  var lastInside = false, lastMoveTs = 0;

  function showBtn(on) {
    if (!btn) return;
    if (on) {
      if (btn.style.opacity !== '.9') btn.style.opacity = '.9';
      if (btnTimer) { clearTimeout(btnTimer); btnTimer = null; }
    } else if (!btnTimer && (!panel || panel.style.display !== 'flex')) {
      btnTimer = setTimeout(function () { btn.style.opacity = '0'; btnTimer = null; }, 1200);
    }
  }

  function closePanel() {
    if (panel && panel.style.display === 'flex') {
      cancelShortcutRecording();
      panel.style.display = 'none';
      if (!lastInside) showBtn(false);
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
      position: fixed; right: 58px; bottom: 102px; width: 340px; max-width: calc(100vw - 96px);
      max-height: min(78vh, 720px); display: none; flex-direction: column; overflow: hidden;
      padding: 0; color: #f3f4f7; text-align: left; letter-spacing: normal;
      background: linear-gradient(180deg, rgba(30, 31, 41, .985), rgba(21, 22, 29, .985));
      border: 1px solid rgba(255, 255, 255, .10); border-radius: 16px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, .55), 0 4px 16px rgba(0, 0, 0, .32);
      font: 13px/1.5 "Segoe UI Variable", "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif;
      -webkit-font-smoothing: antialiased; z-index: 2147483647;
    }
    #dwd-settings-panel button { font-family: inherit; }
    #dwd-settings-panel button:focus-visible { outline: 2px solid rgba(254, 44, 85, .8); outline-offset: 2px; }
    .dwd-set-head { display: flex; align-items: center; justify-content: space-between; padding: 16px 16px 10px 18px; }
    .dwd-set-title { margin: 0; color: #f8f8fb; font-size: 17px; line-height: 1.2; font-weight: 650; letter-spacing: .01em; }
    .dwd-set-close {
      appearance: none; border: 0; width: 28px; height: 28px; padding: 0; display: inline-flex;
      align-items: center; justify-content: center; border-radius: 8px; cursor: pointer;
      color: #8e93a2; background: transparent; transition: color .15s, background-color .15s;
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
    .dwd-set-body { padding: 14px 16px 16px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, .18) transparent; }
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
    .is-success { color: #72d795 !important; }
    .is-error { color: #ff8ca4 !important; }
    .is-warning { color: #ffd166 !important; }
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
    .dwd-set-check span { color: #e9eaf0; font-size: 13px; }
    .dwd-set-shortcut { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 3px 2px 0; }
    .dwd-set-shortcut-label { color: #eceef3; font-size: 13px; font-weight: 500; }
    .dwd-set-shortcut-desc { color: #8f94a3; font-size: 13px; margin-top: 2px; }
    .dwd-set-shortcut-actions { display: flex; align-items: center; gap: 4px; flex: none; }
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
    .dwd-set-btn:disabled { opacity: .55; cursor: default; }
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
    .dwd-set-notes { display: none; margin-top: 8px; padding: 10px 11px; border-radius: 8px; background: rgba(0, 0, 0, .2); color: #a3a7b5; font-size: 13px; line-height: 1.55; white-space: pre-wrap; overflow: auto; word-break: break-word; max-height: 132px; }
    .dwd-set-update-actions { display: flex; flex-direction: column; gap: 7px; margin-top: 10px; }
    .dwd-set-warning { margin: 0 0 10px; padding: 10px 11px; border-radius: 10px; border: 1px solid rgba(254, 44, 85, .3); background: rgba(254, 44, 85, .085); color: #ffc0cb; font-size: 13px; line-height: 1.55; }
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

    /* ---- 常规：原生全屏快捷键 + 启动脚本 ---- */
    var general = pages.general;
    var secShortcut = mk('section', 'dwd-set-section');
    secShortcut.appendChild(mk('div', 'dwd-set-section-title', '无边框全屏'));
    var shortcutRow = mk('div', 'dwd-set-shortcut');
    var shortcutCopy = mk('div');
    shortcutCopy.appendChild(mk('div', 'dwd-set-shortcut-label', '全屏快捷键'));
    shortcutCopy.appendChild(mk('div', 'dwd-set-shortcut-desc', '按一次进入，再按一次退出'));
    var shortcutActions = mk('div', 'dwd-set-shortcut-actions');
    shortcutKeyBtn = button(currentShortcut(), 'dwd-set-key', function () {
      if (shortcutRecording) { paintShortcut(); setShortcutHint('已取消，保留 ' + currentShortcut() + '。', ''); }
      else startShortcutRecording();
    });
    shortcutKeyBtn.title = '点击后按下新的全屏快捷键';
    shortcutResetBtn = button('默认', 'dwd-set-link', function () {
      if (currentShortcut() === 'F11') { paintShortcut(); setShortcutHint('当前已经是默认快捷键 F11。', ''); return; }
      saveShortcut('F11');
    });
    shortcutResetBtn.title = '恢复默认快捷键 F11';
    shortcutActions.appendChild(shortcutKeyBtn);
    shortcutActions.appendChild(shortcutResetBtn);
    shortcutRow.appendChild(shortcutCopy);
    shortcutRow.appendChild(shortcutActions);
    secShortcut.appendChild(shortcutRow);
    shortcutHintEl = mk('div', 'dwd-set-hint', '点击键位直接录制；F1–F24 可单用，字母、数字、Enter、空格需搭配 Ctrl 或 Alt。');
    secShortcut.appendChild(shortcutHintEl);
    paintShortcut();
    general.appendChild(secShortcut);

    var secScripts = mk('section', 'dwd-set-section');
    secScripts.appendChild(mk('div', 'dwd-set-section-title', '启动脚本'));
    var scriptDis = readDisabled();
    SCRIPT_OPTS.forEach(function (o) {
      var lr = mk('label', 'dwd-set-check');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('data-script', o.f);
      cb.checked = scriptDis.indexOf(o.f) < 0;
      lr.appendChild(cb);
      lr.appendChild(mk('span', '', o.label));
      secScripts.appendChild(lr);
    });
    var saveNote = mk('div', 'dwd-set-note', '保存后重启程序生效；启用即表示你自行遵守平台协议与法律，并自行承担相关风险。');
    secScripts.appendChild(saveNote);
    var saveBtn = button('保存脚本开关', 'dwd-set-btn dwd-set-btn-primary dwd-set-block dwd-set-actions', function () {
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
        saveNote.textContent = '已保存，重启程序后生效。';
        setTone(saveNote, 'success');
      }).catch(function (e) {
        saveNote.textContent = '保存失败：' + ((e && e.message) || '未知错误');
        setTone(saveNote, 'error');
      });
    });
    secScripts.appendChild(saveBtn);
    general.appendChild(secScripts);

    /* ---- 增强：原有即时开关与配置入口 ---- */
    var enhance = pages.enhance;
    var enhNote = mk('div', 'dwd-set-lead', '点击开关即时生效，并保存为默认值。');
    enhance.appendChild(enhNote);
    var enh = window.__DY_ENHANCER__;
    var enhState = (enh && typeof enh.available === 'function' && enh.available() && typeof enh.getState === 'function') ? enh.getState() : null;
    if (!enhState) {
      enhNote.textContent = '当前页面未加载增强脚本（脚本未开启、未重启或本页不适用）。';
    } else {
      function addEnhRow(key, label, dialog, dialogLabel) {
        var r = mk('div', 'dwd-set-enh-row');
        var lr = document.createElement('label');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.setAttribute('data-enh', key);
        cb.checked = !!enhState[key];
        cb.addEventListener('change', function () {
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
          var db = button(dialogLabel || '设置…', 'dwd-set-config', function () { enh.openDialog(dialog); });
          db.title = label + '设置';
          r.appendChild(db);
        }
        enhance.appendChild(r);
        return cb;
      }
      ENH_ROWS.forEach(function (o) { addEnhRow(o.k, o.label, o.dialog, o.dialogLabel); });
      addEnhRow('autoCleanScreen', '自动清屏（等同按 J）', null, null);
      var tools = mk('div', 'dwd-set-tools');
      var toolsDialog = button('按钮与目录', 'dwd-set-btn dwd-set-btn-secondary dwd-set-grow', function () { enh.openDialog('default'); });
      toolsDialog.title = '按钮设置 / 目录';
      tools.appendChild(toolsDialog);
      tools.appendChild(button('统计', 'dwd-set-btn dwd-set-btn-secondary', function () { enh.openDialog('stats'); }));
      enhance.appendChild(tools);
    }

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

    /* ---- 账号：高敏感 Cookie 导出 ---- */
    var account = pages.account;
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
    btn = document.createElement('div');
    btn.textContent = '\u2699';
    btn.title = '功能开关';
    btn.style.cssText = 'position:fixed;right:17px;bottom:102px;width:32px;height:32px;line-height:30px;text-align:center;' +
      'font-size:17px;color:#fff;background:rgba(20,20,20,.72);border-radius:50%;cursor:pointer;' +
      'z-index:2147483647;user-select:none;font-family:system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.35);' +
      'opacity:0;transition:opacity .18s';
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (panel && panel.style.display === 'flex') {
        closePanel();
        return;
      }
      renderPanel();
      panel.style.display = 'flex';
    });
    btn.addEventListener('mouseenter', function () { lastInside = true; showBtn(true); });
    document.documentElement.appendChild(btn);

    fsBtn = document.createElement('button');
    fsBtn.type = 'button';
    fsBtn.id = 'dwd-fullscreen-btn';
    fsBtn.style.cssText = 'position:fixed;right:16px;bottom:198px;width:34px;height:34px;padding:0;margin:0;border:0;' +
      'display:flex;align-items:center;justify-content:center;color:#fff;background:rgba(30,30,30,.78);' +
      'border-radius:50%;cursor:pointer;z-index:2147483646;user-select:none;box-shadow:0 2px 10px rgba(0,0,0,.4);' +
      'opacity:.82;transition:background-color .16s,opacity .16s,color .16s';
    fsBtn.addEventListener('mouseenter', function () { fsBtn.style.backgroundColor = 'rgba(254,44,85,.92)'; fsBtn.style.opacity = '1'; });
    fsBtn.addEventListener('mouseleave', function () { fsBtn.style.backgroundColor = 'rgba(30,30,30,.78)'; fsBtn.style.opacity = '.82'; });
    fsBtn.addEventListener('focus', function () { fsBtn.style.opacity = '1'; });
    fsBtn.addEventListener('blur', function () { fsBtn.style.opacity = '.82'; });
    fsBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof window.__dyFullscreen === 'function') window.__dyFullscreen('toggle').catch(function () {});
    });
    document.documentElement.appendChild(fsBtn);
    window.addEventListener('dwd-fullscreen-change', refreshFsBtn);
    refreshFsBtn();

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

  function refreshFsBtn() {
    if (!fsBtn) return;
    var on = !!window.__DY_FULLSCREEN__;
    var enter = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" style="display:block"><path d="M3 8V3h5M12 3h5v5M17 12v5h-5M8 17H3v-5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    var exit = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" style="display:block"><path d="M8 3v5H3M12 3v5h5M17 12h-5v5M3 12h5v5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    fsBtn.innerHTML = on ? exit : enter;
    fsBtn.title = (on ? '退出' : '进入') + '无边框全屏（' + currentShortcut() + '）';
    fsBtn.setAttribute('aria-label', fsBtn.title);
    fsBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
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

  if (document.documentElement) ensureButton();
  else document.addEventListener('DOMContentLoaded', ensureButton, { once: true });
})();
