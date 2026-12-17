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

  function readDisabled() {
    var p = window.__DY_PREFS;
    return (p && Array.isArray(p.disabled_scripts)) ? p.disabled_scripts.slice() : [];
  }

  function renderPanel() {
    if (!panel) {
      panel = document.createElement('div');
      panel.style.cssText = 'position:fixed;right:56px;bottom:102px;width:232px;max-height:74vh;overflow-y:auto;padding:10px 12px;' +
        'background:rgba(20,20,22,.95);color:#f2f2f3;border-radius:12px;font:12px/1.55 system-ui,sans-serif;' +
        'z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,.5);display:none';
      panel.addEventListener('click', function (ev) { ev.stopPropagation(); });
      document.documentElement.appendChild(panel);
    }
    panel.textContent = '';
    var head = document.createElement('div');
    head.textContent = '功能开关';
    head.style.cssText = 'font-size:12px;font-weight:600;margin-bottom:4px;opacity:.92';
    panel.appendChild(head);
    var dis = readDisabled();
    SCRIPT_OPTS.forEach(function (o) {
      var lr = document.createElement('label');
      lr.style.cssText = 'display:flex;align-items:center;gap:7px;padding:4px 2px;cursor:pointer';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('data-script', o.f);
      cb.checked = dis.indexOf(o.f) < 0;
      cb.style.cssText = 'accent-color:#fe2c55;width:14px;height:14px;cursor:pointer;margin:0';
      var tx = document.createElement('span');
      tx.textContent = o.label;
      lr.appendChild(cb);
      lr.appendChild(tx);
      panel.appendChild(lr);
    });
    var note = document.createElement('div');
    note.textContent = '更改后重启程序生效；启用即表示你自行遵守平台协议与法律，并自行承担相关风险。';
    note.style.cssText = 'font-size:10px;opacity:.5;line-height:1.4;margin:5px 0 7px';
    panel.appendChild(note);
    var save = document.createElement('button');
    save.textContent = '保存';
    save.style.cssText = 'width:100%;padding:5px 0;border:none;border-radius:7px;cursor:pointer;font:12px system-ui;background:#fe2c55;color:#fff';
    save.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var list = [];
      [].slice.call(panel.querySelectorAll('input[data-script]')).forEach(function (b) {
        if (!b.checked) list.push(b.getAttribute('data-script'));
      });
      if (typeof window.__dySetPrefs !== 'function') {
        note.textContent = '当前环境无法保存设置';
        note.style.color = '#fe2c55';
        return;
      }
      var base = Object.assign({}, window.__DY_PREFS || {});
      base.disabled_scripts = list;
      Promise.resolve().then(function () {
        return window.__dySetPrefs(JSON.stringify(base));
      }).then(function (ok) {
        if (ok === false) {
          note.textContent = '保存失败';
          note.style.color = '#fe2c55';
          return;
        }
        window.__DY_PREFS = base;
        note.textContent = '已保存，重启程序后生效';
        note.style.color = '#7bd88f';
      }).catch(function (e) {
        note.textContent = '保存失败：' + ((e && e.message) || '未知错误');
        note.style.color = '#fe2c55';
      });
    });
    panel.appendChild(save);

    var divider = document.createElement('div');
    divider.style.cssText = 'height:1px;background:rgba(255,255,255,.12);margin:10px 0 8px';
    panel.appendChild(divider);
    var enhHead = document.createElement('div');
    enhHead.textContent = '网页体验增强（立即生效）';
    enhHead.style.cssText = 'font-size:12px;font-weight:600;margin-bottom:4px;opacity:.92';
    panel.appendChild(enhHead);
    var enhNote = document.createElement('div');
    enhNote.style.cssText = 'font-size:10px;opacity:.55;line-height:1.4;margin-bottom:4px';
    panel.appendChild(enhNote);
    var enh = window.__DY_ENHANCER__;
    var enhState = (enh && typeof enh.available === 'function' && enh.available() && typeof enh.getState === 'function')
      ? enh.getState() : null;
    if (!enhState) {
      enhNote.textContent = '当前页面未加载增强脚本（脚本未开启、未重启或本页不适用）。';
    } else {
      enhNote.textContent = '以下开关点击即生效，并保存为默认值。';
      function addEnhRow(key, label, dialog, dialogLabel) {
        var r = document.createElement('div');
        r.style.cssText = 'display:flex;align-items:center;gap:6px;padding:3px 2px';
        var lr = document.createElement('label');
        lr.style.cssText = 'display:flex;align-items:center;gap:7px;flex:1;cursor:pointer';
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.setAttribute('data-enh', key);
        cb.checked = !!enhState[key];
        cb.style.cssText = 'accent-color:#fe2c55;width:14px;height:14px;cursor:pointer;margin:0';
        cb.addEventListener('change', function () {
          var ok = key === 'autoCleanScreen' ? enh.setAutoClean(cb.checked) : enh.setToggle(key, cb.checked);
          if (!ok) {
            cb.checked = !cb.checked;
            enhNote.textContent = '应用失败';
            enhNote.style.color = '#fe2c55';
          }
        });
        var tx = document.createElement('span');
        tx.textContent = label;
        lr.appendChild(cb);
        lr.appendChild(tx);
        r.appendChild(lr);
        if (dialog) {
          var db = document.createElement('button');
          db.textContent = dialogLabel || '设置…';
          db.style.cssText = 'border:none;background:rgba(255,255,255,.1);color:#ddd;border-radius:5px;font:10px system-ui;padding:2px 6px;cursor:pointer';
          db.addEventListener('click', function (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            enh.openDialog(dialog);
          });
          r.appendChild(db);
        }
        panel.appendChild(r);
        return cb;
      }
      ENH_ROWS.forEach(function (o) { addEnhRow(o.k, o.label, o.dialog, o.dialogLabel); });
      addEnhRow('autoCleanScreen', '自动清屏（等同按 J）', null, null);
      var tools = document.createElement('div');
      tools.style.cssText = 'display:flex;gap:6px;margin-top:6px';
      var b1 = document.createElement('button');
      b1.textContent = '按钮设置 / 目录…';
      b1.style.cssText = 'flex:1;border:none;background:rgba(255,255,255,.1);color:#ddd;border-radius:6px;font:10px system-ui;padding:4px 0;cursor:pointer';
      b1.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); enh.openDialog('default'); });
      var b2 = document.createElement('button');
      b2.textContent = '统计';
      b2.style.cssText = 'border:none;background:rgba(255,255,255,.1);color:#ddd;border-radius:6px;font:10px system-ui;padding:4px 10px;cursor:pointer';
      b2.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); enh.openDialog('stats'); });
      tools.appendChild(b1);
      tools.appendChild(b2);
      panel.appendChild(tools);
    }

    var upDivider = document.createElement('div');
    upDivider.style.cssText = 'height:1px;background:rgba(255,255,255,.12);margin:10px 0 8px';
    panel.appendChild(upDivider);
    var upHead = document.createElement('div');
    upHead.textContent = '版本更新';
    upHead.style.cssText = 'font-size:12px;font-weight:600;margin-bottom:4px;opacity:.92';
    panel.appendChild(upHead);
    var upNote = document.createElement('div');
    upNote.style.cssText = 'font-size:10px;opacity:.55;line-height:1.4;margin-bottom:5px';
    if (window.__DY_UPDATE_ERROR) {
      upNote.textContent = '上次更新失败：' + window.__DY_UPDATE_ERROR;
      upNote.style.color = '#fe2c55';
    } else {
      upNote.textContent = '当前版本 v' + (window.__DY_APP_VERSION || '?');
    }
    panel.appendChild(upNote);
    var upNotes = document.createElement('div');
    upNotes.style.cssText = 'display:none;font-size:10px;opacity:.55;line-height:1.4;margin-bottom:5px;max-height:84px;overflow:auto;white-space:pre-wrap;word-break:break-word';
    panel.appendChild(upNotes);
    var upBtn = document.createElement('button');
    upBtn.textContent = '检查更新';
    upBtn.style.cssText = 'width:100%;padding:5px 0;border:none;border-radius:7px;cursor:pointer;font:12px system-ui;background:rgba(255,255,255,.12);color:#eee';
    var upRepo = document.createElement('button');
    upRepo.textContent = 'GitHub 项目仓库';
    upRepo.style.cssText = 'display:block;width:100%;margin-top:5px;padding:4px 0;border:none;border-radius:7px;cursor:pointer;font:11px system-ui;background:rgba(255,255,255,.07);color:#bbb';
    upRepo.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof window.__dyOpenRepo !== 'function') {
        setUpNote('当前环境不支持打开系统浏览器', '#fe2c55');
        return;
      }
      window.__dyOpenRepo().then(function (res) {
        if (!res || !res.ok) setUpNote('打开浏览器失败：' + ((res && res.error) || '未知错误'), '#fe2c55');
      }).catch(function (e) {
        setUpNote('打开浏览器失败：' + ((e && e.message) || '未知错误'), '#fe2c55');
      });
    });
    var upSkip = document.createElement('button');
    upSkip.textContent = '跳过此版本';
    upSkip.style.cssText = 'display:none;width:100%;margin-top:5px;padding:4px 0;border:none;border-radius:7px;cursor:pointer;font:11px system-ui;background:rgba(255,255,255,.07);color:#bbb';
    var upMode = 'check';
    var upBusy = false;
    var upLatest = '';
    function setUpNote(txt, color) {
      upNote.textContent = txt;
      upNote.style.color = color || '';
    }
    function setNotes(txt) {
      var t = String(txt || '').trim();
      if (!t) { upNotes.style.display = 'none'; upNotes.textContent = ''; return; }
      upNotes.style.display = 'block';
      upNotes.textContent = t.length > 600 ? t.slice(0, 600) + '…' : t;
    }
    upSkip.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (!upLatest || typeof window.__dySetPrefs !== 'function') return;
      var base = Object.assign({}, window.__DY_PREFS || {});
      base.skippedVersion = upLatest;
      window.__dySetPrefs(JSON.stringify(base)).then(function (ok) {
        if (ok === false) { setUpNote('保存跳过版本失败', '#fe2c55'); return; }
        window.__DY_PREFS = base;
        upMode = 'check';
        upLatest = '';
        upBtn.textContent = '检查更新';
        upSkip.style.display = 'none';
        setNotes('');
        setUpNote('已跳过 v' + base.skippedVersion);
      }).catch(function (e) {
        setUpNote('保存跳过版本失败：' + ((e && e.message) || '未知错误'), '#fe2c55');
      });
    });
    upBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (upBusy) return;
      if (upMode === 'update') {
        if (typeof window.__dyStartUpdate !== 'function') { setUpNote('当前环境不支持自动更新', '#fe2c55'); return; }
        upBusy = true;
        upBtn.disabled = true;
        upBtn.textContent = '正在下载并校验…';
        setUpNote('下载更新包并校验 SHA256，完成后会自动替换并重启…');
        window.__dyStartUpdate().then(function (res) {
          if (!res || !res.ok) {
            upBusy = false;
            upBtn.disabled = false;
            upBtn.textContent = '重试更新';
            setUpNote('更新失败：' + ((res && res.error) || '未知错误'), '#fe2c55');
            return;
          }
          upBtn.textContent = '正在替换并重启…';
          setUpNote('校验通过，正在替换并重启程序…', '#7bd88f');
        }).catch(function (e) {
          upBusy = false;
          upBtn.disabled = false;
          upBtn.textContent = '重试更新';
          setUpNote('更新失败：' + ((e && e.message) || '未知错误'), '#fe2c55');
        });
        return;
      }
      if (typeof window.__dyCheckUpdate !== 'function') { setUpNote('当前环境不支持检查更新', '#fe2c55'); return; }
      upBusy = true;
      upBtn.disabled = true;
      upBtn.textContent = '检查中…';
      setUpNote('正在检查 GitHub 最新版本…');
      upSkip.style.display = 'none';
      setNotes('');
      window.__dyCheckUpdate().then(function (res) {
        upBusy = false;
        upBtn.disabled = false;
        if (!res || !res.ok) {
          upBtn.textContent = '检查更新';
          setUpNote('检查失败：' + ((res && res.error) || '网络错误'), '#fe2c55');
          return;
        }
        if (res.skipped) {
          upMode = 'update';
          upLatest = res.latest || '';
          upBtn.textContent = '仍要更新到 v' + res.latest;
          setUpNote('已跳过 v' + res.latest + '（当前 v' + res.current + '）');
          setNotes(res.notes);
          upSkip.style.display = 'none';
          return;
        }
        if (!res.hasUpdate) {
          upBtn.textContent = '检查更新';
          setUpNote('已是最新版本 v' + (res.current || window.__DY_APP_VERSION || '?'));
          return;
        }
        upMode = 'update';
        upLatest = res.latest || '';
        upBtn.textContent = '立即更新到 v' + res.latest;
        setUpNote('发现新版本 v' + res.latest + '（当前 v' + res.current + '）' + (res.signed === false ? ' · 未签名' : ''), '#7bd88f');
        setNotes(res.notes);
        upSkip.style.display = res.signed === false ? 'none' : 'block';
      }).catch(function (e) {
        upBusy = false;
        upBtn.disabled = false;
        upBtn.textContent = '检查更新';
        setUpNote('检查失败：' + ((e && e.message) || '网络错误'), '#fe2c55');
      });
    });
    panel.appendChild(upBtn);
    panel.appendChild(upRepo);
    panel.appendChild(upSkip);
    var pendingUp = window.__DY_PENDING_UPDATE;
    if (pendingUp && pendingUp.latest && !(window.__DY_PREFS && window.__DY_PREFS.skippedVersion === pendingUp.latest)) {
      upMode = 'update';
      upLatest = pendingUp.latest;
      upBtn.textContent = '立即更新到 v' + pendingUp.latest;
      setUpNote('发现新版本 v' + pendingUp.latest + (pendingUp.prefetched ? '（已在后台下载完成）' : '') + '，当前 v' + (window.__DY_APP_VERSION || '?'), '#7bd88f');
      setNotes(pendingUp.notes);
      upSkip.style.display = pendingUp.signed === false ? 'none' : 'block';
    }

    var cookieDivider = document.createElement('div');
    cookieDivider.style.cssText = 'height:1px;background:rgba(255,255,255,.12);margin:10px 0 8px';
    panel.appendChild(cookieDivider);
    var cookieHead = document.createElement('div');
    cookieHead.textContent = '账号登录 Cookie（高敏感）';
    cookieHead.style.cssText = 'font-size:12px;font-weight:600;margin-bottom:5px;color:#ff9aa9';
    panel.appendChild(cookieHead);
    var cookieWarn = document.createElement('div');
    cookieWarn.textContent = '⚠ 警示：Cookie 等同当前抖音账号的登录凭据，可绕过密码直接访问账号。仅限你本人登录的账号使用；切勿发给任何人、粘贴到不可信网站或脚本、截屏或留存在共享电脑上。复制后请尽快清除剪贴板，用毕关闭面板。';
    cookieWarn.style.cssText = 'font-size:10px;line-height:1.5;color:#ffd0d7;background:rgba(254,44,85,.16);border:1px solid rgba(254,44,85,.55);border-radius:7px;padding:6px 7px;margin-bottom:6px';
    panel.appendChild(cookieWarn);
    var cookieBtn = document.createElement('button');
    cookieBtn.textContent = '导出并复制登录 Cookie JSON';
    cookieBtn.style.cssText = 'width:100%;padding:6px 0;border:none;border-radius:7px;cursor:pointer;font:12px system-ui;background:#b4233e;color:#fff;font-weight:600';
    var cookieCopy = document.createElement('button');
    cookieCopy.textContent = '再次复制到剪贴板';
    cookieCopy.style.cssText = 'display:none;width:100%;margin-top:5px;padding:4px 0;border:none;border-radius:7px;cursor:pointer;font:11px system-ui;background:rgba(255,255,255,.12);color:#eee';
    var cookieStatus = document.createElement('div');
    cookieStatus.style.cssText = 'font-size:10px;opacity:.68;line-height:1.45;margin-top:5px;word-break:break-word';
    function setCookieStatus(txt, color) { cookieStatus.textContent = txt; cookieStatus.style.color = color || ''; }
    var cookieArmed = false, cookieBusy = false;
    function nativeCopy() {
      if (cookieBusy || typeof window.__dyCopyLoginCookies !== 'function') return;
      cookieBusy = true;
      cookieBtn.disabled = true;
      cookieCopy.disabled = true;
      setCookieStatus('正在读取当前会话并生成 Cookie-Editor 兼容 JSON，直接写入系统剪贴板（不明文回传页面、不上传、不写日志）…');
      Promise.resolve().then(function () { return window.__dyCopyLoginCookies(); }).then(function (res) {
        cookieBusy = false;
        cookieCopy.disabled = false;
        if (res && res.ok && res.copiedToClipboard) {
          cookieArmed = true;
          cookieBtn.textContent = '已导出 ' + (res.count || 0) + ' 条 Cookie JSON 并已复制';
          cookieBtn.disabled = true;
          cookieCopy.style.display = 'block';
          setCookieStatus('✓ 已导出 ' + (res.count || 0) + ' 条 Cookie 的完整属性 JSON 到系统剪贴板，可在 Cookie-Editor 用 Import → JSON（粘贴）导入。页面不显示明文；仅限本人账号使用，导入后请尽快清除剪贴板，用毕关闭面板。', '#7bd88f');
          return;
        }
        cookieArmed = false;
        cookieBtn.disabled = false;
        cookieBtn.textContent = '导出并复制登录 Cookie JSON';
        setCookieStatus((res && res.error) || '读取失败，请确认已在当前封装包内登录抖音账号后重试。', '#fe2c55');
      }).catch(function () {
        cookieBusy = false; cookieArmed = false;
        cookieBtn.disabled = false;
        cookieCopy.disabled = false;
        cookieBtn.textContent = '导出并复制登录 Cookie JSON';
        setCookieStatus('读取失败，请确认已在当前封装包内登录抖音账号后重试。', '#fe2c55');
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
        setCookieStatus('当前版本或环境不支持读取本机登录 Cookie。', '#fe2c55');
        return;
      }
      if (!cookieArmed) {
        cookieArmed = true;
        cookieBtn.textContent = '再次点击确认：导出 JSON 并复制';
        setCookieStatus('请确认这是你本人的账号，并已阅读上方警示。此操作会把含完整 Cookie 值与属性的 JSON 写入系统剪贴板。', '#ffd166');
        return;
      }
      nativeCopy();
    });
    panel.appendChild(cookieBtn);
    panel.appendChild(cookieCopy);
    panel.appendChild(cookieStatus);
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
      renderPanel();
      panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
    });
    btn.addEventListener('mouseenter', function () { lastInside = true; showBtn(true); });
    document.documentElement.appendChild(btn);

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
