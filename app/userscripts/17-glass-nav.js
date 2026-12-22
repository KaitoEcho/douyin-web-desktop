/* SPDX-License-Identifier: MIT - Copyright (c) 2026 YG */
/* 左侧导航：原生样式 + 只隐藏四个入口（v2.1）
 *
 * 与 v1.3 的区别：不注入任何 CSS、不加悬浮定位、不改宽度/内边距/圆角/背景/
 * 阴影/backdrop-filter、不改图标与文字、不动 title/aria-label、不跟随 video 定位、
 * 不压缩左侧布局列。只做一件事：把 AI抖音 / 放映厅 / 短剧 / 小游戏 隐藏。
 *
 * v2.1 性能优化：找到导航容器后，MutationObserver 收缩到仅监听该容器的直接子节点，
 * 避免抖音推荐流持续更新时对整页 body 反复执行 querySelectorAll + getBoundingClientRect 强制回流。
 */
(function () {
  'use strict';
  if (window.top !== window.self) return;

  var DROP = { 'AI抖音': 1, '放映厅': 1, '短剧': 1, '小游戏': 1 };
  var ALL = ['精选', '推荐', 'AI抖音', '关注', '朋友', '我的', '直播', '放映厅', '短剧', '小游戏'];
  var MARK = 'data-dy-hidden';

  function hide(it) {
    if (it.getAttribute(MARK) === '1') return;
    it.setAttribute(MARK, '1');
    try { it.style.setProperty('display', 'none', 'important'); } catch (e) {}
  }

  function findContainers() {
    var links = document.querySelectorAll('a[href]');
    var out = [];
    for (var k = 0; k < links.length; k++) {
      var a = links[k];
      if ((a.textContent || '').trim() !== '精选') continue;
      if (a.getBoundingClientRect().width <= 0) continue;
      var n = a;
      for (var i = 0; i < 8 && n; i++) {
        if (n.children.length >= 8) {
          var txt = n.textContent || '';
          var hit = 0;
          for (var j = 0; j < ALL.length; j++) {
            if (txt.indexOf(ALL[j]) >= 0) hit++;
          }
          if (hit >= 8) {
            if (out.indexOf(n) < 0) out.push(n);
            break;
          }
        }
        n = n.parentElement;
      }
    }
    return out;
  }

  function apply(container) {
    if (!container) return 0;
    var n = 0;
    var kids = container.children;
    for (var i = 0; i < kids.length; i++) {
      var it = kids[i];
      var t = (it.textContent || '').trim();
      if (DROP[t]) { hide(it); n++; }
    }
    return n;
  }

  var pending = null;
  var bodyObs = null;
  var navObs = null;
  var container0 = null;

  function watchBody() {
    if (bodyObs) return;
    bodyObs = new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        if (muts[i].addedNodes && muts[i].addedNodes.length) { scan(); return; }
      }
    });
    bodyObs.observe(document.body || document.documentElement, { childList: true, subtree: true });
  }

  function watchContainer(c) {
    if (bodyObs) { bodyObs.disconnect(); bodyObs = null; }
    if (navObs) { navObs.disconnect(); navObs = null; }
    navObs = new MutationObserver(function () {
      if (!c.isConnected) {
        container0 = null;
        if (navObs) { navObs.disconnect(); navObs = null; }
        watchBody();
        scan();
        return;
      }
      apply(c);
    });
    navObs.observe(c, { childList: true });
  }

  function scan() {
    if (pending) return;
    pending = setTimeout(function () {
      pending = null;
      try {
        if (container0 && container0.isConnected) {
          apply(container0);
          return;
        }
        var cs = findContainers();
        var total = 0;
        for (var i = 0; i < cs.length; i++) total += apply(cs[i]);
        if (cs.length) {
          container0 = cs[0];
          watchContainer(container0);
          console.log('[DouyinSave] nativenav ready containers=' + cs.length +
            ' hidden=' + total + ' drop=' + Object.keys(DROP).join(','));
        }
      } catch (e) { console.log('[DouyinSave] nativenav err ' + e.message); }
    }, 220);
  }

  function onRouteChange() {
    if (!container0 || !container0.isConnected) {
      watchBody();
      scan();
    }
  }

  function boot() {
    if (location.hostname === 'live.douyin.com') return;
    watchBody();
    scan();
    // Stop permanent body subtree observation after 15s on routes without a left nav (e.g. /video/ detail).
    setTimeout(function () {
      if (!container0 && bodyObs) {
        bodyObs.disconnect();
        bodyObs = null;
      }
    }, 15000);
    window.addEventListener('popstate', onRouteChange);
    try {
      var origPush = history.pushState;
      var origReplace = history.replaceState;
      history.pushState = function () {
        var r = origPush.apply(this, arguments);
        setTimeout(onRouteChange, 120);
        return r;
      };
      history.replaceState = function () {
        var r = origReplace.apply(this, arguments);
        setTimeout(onRouteChange, 120);
        return r;
      };
    } catch (e) {}
    console.log('[DouyinSave] nativenav v2.2 boot (scoped observer + SPA hook, only 4 hidden)');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
