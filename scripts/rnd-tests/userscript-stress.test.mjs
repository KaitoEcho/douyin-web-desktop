// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptsDir = path.resolve(__dirname, '../../app/userscripts');

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cs) => cs.forEach((c) => set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      const on = force === undefined ? !set.has(c) : !!force;
      if (on) set.add(c); else set.delete(c);
      return on;
    },
    contains: (c) => set.has(c)
  };
}

function makeEl(opts = {}) {
  const el = {
    tagName: String(opts.tagName || 'DIV').toUpperCase(),
    id: opts.id || '',
    style: Object.assign({
      _props: new Map(),
      setProperty(k, v) { this._props.set(k, String(v)); },
      getPropertyValue(k) { return this._props.get(k) || ''; },
      removeProperty(k) { this._props.delete(k); }
    }, opts.style || {}),
    dataset: Object.assign({}, opts.dataset || {}),
    children: [],
    parentElement: opts.parentElement || null,
    isConnected: opts.isConnected !== false,
    classList: makeClassList(opts.classes || []),
    _rect: opts.rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    _computed: opts.computed || { display: 'block', visibility: 'visible', opacity: '1', position: 'static', zIndex: 'auto', right: 'auto' },
    getBoundingClientRect() { return this._rect; },
    setAttribute(k, v) { this._attrs = this._attrs || {}; this._attrs[k] = String(v); },
    getAttribute(k) { return (this._attrs && this._attrs[k]) || null; },
    addEventListener() {},
    appendChild(child) { child.parentElement = this; this.children.push(child); return child; },
    insertBefore(child, ref) {
      child.parentElement = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel.includes('.modalPlayer') && cur.classList && cur.classList.contains('modalPlayer')) return cur;
        if (sel.includes('.xgplayer-controls') && cur.classList && cur.classList.contains('xgplayer-controls')) return cur;
        if (sel.includes('.xgplayer') && cur.classList && cur.classList.contains('xgplayer')) return cur;
        if (sel.includes('#dwd-dock') && cur.id === 'dwd-dock') return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(sel) {
      if (opts.queryMap && opts.queryMap[sel]) return opts.queryMap[sel];
      return null;
    },
    querySelectorAll(sel) {
      if (opts.queryAllMap && opts.queryAllMap[sel]) return opts.queryAllMap[sel];
      return [];
    },
    attachShadow: () => ({
      innerHTML: '',
      getElementById: () => makeEl()
    }),
    remove() { this.isConnected = false; }
  };
  return el;
}

function createStressEnv(initial = {}) {
  const listeners = new Map();
  const storage = new Map(Object.entries(initial.storage || {}));
  const docEl = makeEl({ tagName: 'HTML' });
  const body = makeEl({ tagName: 'BODY', parentElement: docEl });
  const state = {
    vw: initial.vw || 1920,
    vh: initial.vh || 1080,
    queryAll: initial.queryAll || {},
    queryOne: initial.queryOne || {},
    pointStack: initial.pointStack || []
  };
  const document = {
    readyState: 'complete',
    documentElement: docEl,
    head: docEl,
    body,
    hidden: false,
    fullscreenElement: null,
    getElementById: (id) => state.queryOne['#' + id] || null,
    querySelector: (sel) => state.queryOne[sel] || null,
    querySelectorAll: (sel) => state.queryAll[sel] || [],
    elementsFromPoint: () => state.pointStack,
    createElement: (tag) => makeEl({ tagName: tag }),
    createDocumentFragment: () => makeEl({ tagName: 'FRAGMENT' }),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    }
  };
  const window = {
    document,
    location: { href: 'https://www.douyin.com' + (initial.pathname || '/?recommend=1'), hostname: 'www.douyin.com', pathname: initial.pathname || '/' },
    get innerWidth() { return state.vw; },
    get innerHeight() { return state.vh; },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatchEvent: (ev) => {
      const list = listeners.get(ev && ev.type) || [];
      for (const fn of list) fn(ev);
      return true;
    },
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init ? init.detail : undefined;
      }
    },
    performance: { now: () => Date.now() },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    getComputedStyle: (el) => (el && el._computed) || { display: 'block', visibility: 'visible', opacity: '1', position: 'static', zIndex: 'auto', right: '16px' },
    fetch: () => Promise.resolve({ ok: false }),
    XMLHttpRequest: function XMLHttpRequest() {},
    console: { log: () => {}, warn: () => {}, error: () => {} }
  };
  window.XMLHttpRequest.prototype = { open() {}, send() {}, addEventListener() {} };
  window.top = window;
  window.self = window;
  window.window = window;

  const ctx = {
    ...window,
    window,
    document,
    localStorage: window.localStorage,
    location: window.location,
    performance: window.performance,
    CustomEvent: window.CustomEvent,
    XMLHttpRequest: window.XMLHttpRequest,
    fetch: window.fetch,
    console: window.console,
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout,
    setInterval: window.setInterval,
    clearInterval: window.clearInterval,
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame,
    getComputedStyle: window.getComputedStyle
  };
  return { window, document, docEl, body, state, ctx };
}

test('stress: private-message image lightbox hides dock via dwd-overlay-active and restores cleanly', () => {
  const { window, docEl, state, ctx } = createStressEnv();
  const code = fs.readFileSync(path.join(scriptsDir, '00-gm-shim.js'), 'utf8');
  vm.runInNewContext(code, ctx);

  const lightbox = makeEl({
    tagName: 'DIV',
    rect: { left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080 },
    computed: { display: 'flex', visibility: 'visible', opacity: '1', position: 'fixed', zIndex: '1000' }
  });
  const img = makeEl({ tagName: 'IMG', parentElement: lightbox });
  state.pointStack = [img, lightbox];

  window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(window.__DWD_FLOAT_LAYOUT__.placement, 'overlay');
  assert.equal(docEl.classList.contains('dwd-overlay-active'), true);

  // Close image lightbox -> overlay class clears immediately.
  state.pointStack = [];
  window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(docEl.classList.contains('dwd-overlay-active'), false);
  assert.notEqual(window.__DWD_FLOAT_LAYOUT__.placement, 'overlay');
});

test('stress: browse page with thumbnail preview video + open right drawer avoids drawer and stays browse mode', () => {
  const { window, docEl, state, ctx } = createStressEnv({ vw: 1600, vh: 900 });
  const code = fs.readFileSync(path.join(scriptsDir, '00-gm-shim.js'), 'utf8');
  vm.runInNewContext(code, ctx);

  // Small 350x200 card preview video on 精选 page must NOT trigger feed mode.
  const thumbVideo = makeEl({
    tagName: 'VIDEO',
    rect: { left: 100, top: 100, right: 450, bottom: 300, width: 350, height: 200 },
    computed: { display: 'block', visibility: 'visible', opacity: '1' }
  });
  // Open 380px right private-message drawer.
  const drawer = makeEl({
    tagName: 'ASIDE',
    rect: { left: 1220, top: 60, right: 1600, bottom: 900, width: 380, height: 840 },
    computed: { display: 'block', visibility: 'visible', opacity: '1' }
  });
  state.queryAll['.xgplayer video'] = [thumbVideo];
  state.queryAll['aside, [data-e2e="im-dialog"]'] = [drawer];

  window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(docEl.classList.contains('dwd-mode-browse'), true);
  assert.equal(window.__DWD_FLOAT_LAYOUT__.placement, 'drawer');
  assert.equal(window.__DWD_FLOAT_LAYOUT__.right, 396);
});

test('stress: narrow viewport clamps panelRight safely within viewport bounds', () => {
  const { window, state, ctx } = createStressEnv({ vw: 800, vh: 700 });
  const code = fs.readFileSync(path.join(scriptsDir, '00-gm-shim.js'), 'utf8');
  vm.runInNewContext(code, ctx);

  const drawer = makeEl({
    tagName: 'ASIDE',
    rect: { left: 420, top: 60, right: 800, bottom: 700, width: 380, height: 640 },
    computed: { display: 'block', visibility: 'visible', opacity: '1' }
  });
  state.queryAll['aside, [data-e2e="im-dialog"]'] = [drawer];
  window.__DWD_FLOAT_LAYOUT__.refresh();

  assert.ok(window.__DWD_FLOAT_LAYOUT__.panelRight >= 12);
  assert.ok(window.__DWD_FLOAT_LAYOUT__.panelRight <= 800 - 360 - 12);
});

test('stress: passive aweme cache survives 1000 items and malformed inputs while staying bounded at 300', () => {
  const { window, ctx } = createStressEnv();
  const code = fs.readFileSync(path.join(scriptsDir, '00-gm-shim.js'), 'utf8');
  vm.runInNewContext(code, ctx);
  const cache = window.__DWD_AWEME_CACHE__;

  for (const bad of [null, undefined, 123, 'str', {}, { aweme_list: [null, { aweme_id: 'bad' }] }]) {
    assert.doesNotThrow(() => cache.ingest('/aweme/v1/web/tab/feed/', bad));
  }
  const batch = [];
  for (let i = 0; i < 1000; i++) {
    batch.push({
      aweme_id: String(7400000000000000000n + BigInt(i)),
      desc: 'video #' + i,
      video: { play_addr: { url_list: ['https://cdn.example/v' + i + '.mp4'] } }
    });
  }
  cache.ingest('/aweme/v1/web/tab/feed/', { aweme_list: batch });
  assert.equal(cache.size(), 300);
  assert.equal(cache.get('7400000000000000000'), null);
  assert.equal(cache.get('7400000000000000999').title, 'video #999');
});

test('stress: 24-video-filter safely recovers from corrupted and out-of-range localStorage', () => {
  const { window, ctx } = createStressEnv({
    storage: {
      dwd_video_filter_v1: '{"brightness":99999,"contrast":-50,"saturate":"bad","blur":99,"rotate":123,"scale":999}'
    }
  });
  window.__DY_PREFS = { videoFilterEnabled: true };
  const code = fs.readFileSync(path.join(scriptsDir, '24-video-filter.user.js'), 'utf8');
  vm.runInNewContext(code, ctx);
  const cfg = window.__DWD_VIDEO_FILTER__.getConfig();
  assert.equal(cfg.brightness, 200);
  assert.equal(cfg.contrast, 50);
  assert.equal(cfg.saturate, 100);
  assert.equal(cfg.blur, 10);
  assert.equal(cfg.rotate, 0);
  assert.equal(cfg.scale, 250);
});

test('stress: 25-favorites-archive handles 3000 records filter/sort and RFC-4180 CSV escaping quickly', () => {
  const { window, ctx } = createStressEnv();
  const code = fs.readFileSync(path.join(scriptsDir, '25-favorites-archive.user.js'), 'utf8');
  vm.runInNewContext(code, ctx);
  const api = window.__DWD_FAV_ARCHIVE__;

  const rows = [];
  for (let i = 0; i < 3000; i++) {
    rows.push({
      id: String(10000000 + i),
      source: i % 2 === 0 ? 'like' : 'collect',
      type: 'video',
      title: `Line1\nLine2, "quote" #${i}`,
      author: 'Author_' + (i % 50),
      musicTitle: 'BGM',
      url: 'https://www.douyin.com/video/' + (10000000 + i),
      createTime: 1700000000 + i,
      capturedAt: 1700000000000 + i
    });
  }
  const t0 = Date.now();
  const sorted = api.filterAndSort(rows);
  const csv = api.toCsv(sorted);
  const elapsed = Date.now() - t0;
  assert.equal(sorted.length, 3000);
  assert.equal(sorted[0].id, '10002999');
  assert.ok(csv.startsWith('\uFEFFid,source,type,title,author,musicTitle,url,createTime,capturedAt'));
  assert.ok(csv.includes('"Line1 Line2, ""quote"" #2999"'));
  assert.ok(elapsed < 1000, `expected <1000ms, got ${elapsed}ms`);
});

test('stress: /jingxuan large hero video stays in browse mode instead of flipping to feed mode', () => {
  const { window, docEl, state, ctx } = createStressEnv({ vw: 1707, vh: 996 });
  window.location.pathname = '/jingxuan';
  const code = fs.readFileSync(path.join(scriptsDir, '00-gm-shim.js'), 'utf8');
  vm.runInNewContext(code, ctx);

  const heroVideo = makeEl({
    tagName: 'VIDEO',
    rect: { left: 168, top: 108, right: 1120, bottom: 644, width: 952, height: 536 },
    computed: { display: 'block', visibility: 'visible', opacity: '1' }
  });
  state.queryAll['.xgplayer video'] = [heroVideo];

  window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(window.__DWD_FLOAT_LAYOUT__.mode, 'browse');
  assert.equal(docEl.classList.contains('dwd-mode-browse'), true);
  assert.equal(docEl.classList.contains('dwd-mode-feed'), false);
});

test('stress: Douyin Web Fullscreen (.isCssFullScreen + toast overlay) enters modal placement instead of overlay', () => {
  const { window, docEl, state, ctx } = createStressEnv({ vw: 1707, vh: 996 });
  const code = fs.readFileSync(path.join(scriptsDir, '00-gm-shim.js'), 'utf8');
  vm.runInNewContext(code, ctx);

  const rightGrid = makeEl({
    tagName: 'DIV',
    rect: { left: 1249, top: 954, right: 1691, bottom: 994, width: 442, height: 40 },
    computed: { display: 'flex', visibility: 'visible', opacity: '1' }
  });
  const dm = makeEl({
    tagName: 'DIV',
    rect: { left: 220, top: 958, right: 820, bottom: 990, width: 600, height: 32 },
    computed: { display: 'flex', visibility: 'visible', opacity: '1' }
  });
  const leftGrid = makeEl({
    tagName: 'DIV',
    rect: { left: 16, top: 954, right: 830, bottom: 994, width: 814, height: 40 },
    computed: { display: 'flex', visibility: 'visible', opacity: '1' }
  });
  leftGrid.children = [dm];
  leftGrid.querySelector = (sel) => (sel === '.danmakuContainer' ? dm : null);

  const activePlayer = makeEl({
    tagName: 'DIV',
    rect: { left: 0, top: 0, right: 1707, bottom: 996, width: 1707, height: 996 },
    computed: { display: 'block', visibility: 'visible', opacity: '1' }
  });
  activePlayer.classList.add('xgplayer');
  activePlayer.querySelector = (sel) => {
    if (sel === '.xg-right-grid') return rightGrid;
    if (sel === '.xg-left-grid') return leftGrid;
    return null;
  };
  state.queryAll['.modalPlayer, .isCssFullScreen [data-e2e="feed-active-video"], .isCssFullScreen .xgplayer, .xgplayer-is-cssfullscreen'] = [activePlayer];

  // Transparent pointer-events:none toast wrapper at z-index 10000 ("ESC或Y可退出网页全屏").
  const toastWrap = makeEl({
    tagName: 'DIV',
    rect: { left: 0, top: 0, right: 1707, bottom: 996, width: 1707, height: 996 },
    computed: { display: 'block', visibility: 'visible', opacity: '1', position: 'fixed', zIndex: '10000', pointerEvents: 'none' }
  });
  const toastText = makeEl({ tagName: 'DIV', parentElement: toastWrap });
  state.pointStack = [toastText, toastWrap];

  window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(window.__DWD_FLOAT_LAYOUT__.placement, 'modal');
  assert.equal(docEl.classList.contains('dwd-placement-modal'), true);
  assert.equal(docEl.classList.contains('dwd-overlay-active'), false);
});

test('stress: 26-im-batch-react recognizes image and Unicode emoji items and matches stably', () => {
  const { window, ctx } = createStressEnv({ vw: 1600, vh: 900 });
  const code = fs.readFileSync(path.join(scriptsDir, '26-im-batch-react.user.js'), 'utf8');
  vm.runInNewContext(code, ctx);
  const api = window.__DWD_IM_BATCH_REACT__;

  assert.equal(api.isEmojiText('😀'), true);
  assert.equal(api.isEmojiText('❤️'), true);
  assert.equal(api.isEmojiText('abc'), false);
  assert.equal(api.isEmojiText('123'), false);

  const mkImg = (src, alt) => ({
    isConnected: true,
    currentSrc: src,
    getAttribute: (k) => (k === 'src' ? src : (k === 'alt' ? alt : '')),
    getBoundingClientRect: () => ({ width: 28, height: 28, left: 0, top: 0, right: 28, bottom: 28 }),
    closest: () => null,
    _computed: { display: 'block', visibility: 'visible', opacity: '1' }
  });
  const root = {
    querySelectorAll: (sel) => (sel === 'img'
      ? [mkImg('https://cdn.example/e1.png?sig=1', '[流泪]'), mkImg('https://cdn.example/e2.png?sig=2', '[微笑]'), mkImg('https://cdn.example/e1.png?sig=3', '[流泪]')]
      : [])
  };
  const items = api.extractEmojiItems(root);
  assert.equal(items.length, 2);
  assert.equal(items[0].key, 'title:[流泪]');
  assert.equal(api.matchEmojiItem(items, { key: 'title:[微笑]', label: '[微笑]', index: 1 }).label, '[微笑]');
  // Missing key must NOT fall back to unstable DOM index.
  assert.equal(api.matchEmojiItem(items, { key: 'img:missing', label: '', index: 0 }), null);

  const addedInfo = api.extractAddedReactionsInfo({
    property: {
      'se:[流泪]': [{ userId: '100', status: 1, deleted: 0 }],
      'e:[微笑]': [{ userId: '100', status: 2, deleted: 0 }],
      'se:[别人点的]': [{ userId: '200', status: 2, deleted: 0 }],
      'se:[已删status0]': [{ userId: '100', status: 0, deleted: 0 }],
      'se:[已删flag]': [{ userId: '100', status: 2, deleted: 1 }],
      'e:angry': [{ userId: '100', status: 2, deleted: 0 }],
      'e:[空]': []
    }
  }, '100');
  assert.equal(addedInfo.count, 3);
  assert.equal(addedInfo.keys.has('title:[流泪]'), true);
  assert.equal(addedInfo.keys.has('title:[微笑]'), true);
  assert.equal(addedInfo.keys.has('title:[angry]'), true);
  assert.equal(addedInfo.keys.has('title:[别人点的]'), false);
  assert.equal(addedInfo.keys.has('title:[已删status0]'), false);
  assert.equal(addedInfo.keys.has('title:[已删flag]'), false);
  assert.equal(addedInfo.keys.has('title:[空]'), false);

  assert.deepEqual(
    Array.from(api.normalizeSavedKeys(['title:[A]', 'title:[B]', 'title:[A]', '', 123, 'title:[C]'])),
    ['title:[A]', 'title:[B]', 'title:[C]']
  );
});

test('stress: /chat shell stays visible in browse+compact mode while chat lightbox still triggers overlay', () => {
  const { window, docEl, state, ctx } = createStressEnv({ vw: 1707, vh: 996, pathname: '/chat' });
  const code = fs.readFileSync(path.join(scriptsDir, '00-gm-shim.js'), 'utf8');
  vm.runInNewContext(code, ctx);

  const chatShell = makeEl({
    tagName: 'DIV',
    rect: { left: 0, top: 0, right: 1707, bottom: 996, width: 1707, height: 996 },
    computed: { display: 'flex', visibility: 'visible', opacity: '1', position: 'fixed', zIndex: '503' }
  });
  chatShell.classList.add('chatDark');
  state.pointStack = [chatShell];

  window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(window.__DWD_FLOAT_LAYOUT__.placement, 'default');
  assert.equal(window.__DWD_FLOAT_LAYOUT__.mode, 'browse');
  assert.equal(docEl.classList.contains('dwd-route-chat'), true);
  assert.equal(docEl.classList.contains('dwd-overlay-active'), false);

  const lightbox = makeEl({
    tagName: 'DIV',
    rect: { left: 0, top: 0, right: 1707, bottom: 996, width: 1707, height: 996 },
    computed: { display: 'flex', visibility: 'visible', opacity: '1', position: 'fixed', zIndex: '1000' }
  });
  state.pointStack = [lightbox, chatShell];
  window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(window.__DWD_FLOAT_LAYOUT__.placement, 'overlay');
  assert.equal(docEl.classList.contains('dwd-overlay-active'), true);
});

test('stress: narrow web fullscreen sets dwd-modal-btn-raised when gap between left and right grids is tight', () => {
  const { window, docEl, state, ctx } = createStressEnv({ vw: 1280, vh: 720 });
  const code = fs.readFileSync(path.join(scriptsDir, '00-gm-shim.js'), 'utf8');
  vm.runInNewContext(code, ctx);

  const rightGrid = makeEl({
    tagName: 'DIV',
    rect: { left: 852, top: 678, right: 1264, bottom: 718, width: 412, height: 40 },
    computed: { display: 'flex', visibility: 'visible', opacity: '1' }
  });
  const dm = makeEl({
    tagName: 'DIV',
    rect: { left: 220, top: 682, right: 820, bottom: 714, width: 600, height: 32 },
    computed: { display: 'flex', visibility: 'visible', opacity: '1' }
  });
  const leftGrid = makeEl({
    tagName: 'DIV',
    rect: { left: 16, top: 678, right: 820, bottom: 718, width: 804, height: 40 },
    computed: { display: 'flex', visibility: 'visible', opacity: '1' }
  });
  leftGrid.children = [dm];
  leftGrid.querySelector = (sel) => (sel === '.danmakuContainer' ? dm : null);

  const activePlayer = makeEl({
    tagName: 'DIV',
    rect: { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 },
    computed: { display: 'block', visibility: 'visible', opacity: '1' }
  });
  activePlayer.classList.add('xgplayer');
  activePlayer.querySelector = (sel) => {
    if (sel === '.xg-right-grid') return rightGrid;
    if (sel === '.xg-left-grid') return leftGrid;
    return null;
  };
  state.queryAll['.modalPlayer, .isCssFullScreen [data-e2e="feed-active-video"], .isCssFullScreen .xgplayer, .xgplayer-is-cssfullscreen'] = [activePlayer];

  window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(window.__DWD_FLOAT_LAYOUT__.placement, 'modal');
  assert.equal(docEl.classList.contains('dwd-modal-btn-raised'), true);
});

test('stress: short viewport (1280x720) lowers dock bottom and avoids colliding with .xgplayer-playswitch', () => {
  const { window, docEl, state, ctx } = createStressEnv({ vw: 1280, vh: 720 });
  const code = fs.readFileSync(path.join(scriptsDir, '00-gm-shim.js'), 'utf8');
  vm.runInNewContext(code, ctx);

  const arrow = makeEl({ tagName: 'DIV' });
  const sw = makeEl({
    tagName: 'DIV',
    rect: { left: 1228, top: 350, right: 1264, bottom: 430, width: 36, height: 80 },
    computed: { display: 'flex', visibility: 'visible', opacity: '1', right: '16px' }
  });
  sw.querySelector = () => arrow;
  state.queryAll['.xgplayer-playswitch'] = [sw];

  window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(window.__DWD_FLOAT_LAYOUT__.placement, 'switch');
  const bottomVal = parseFloat(docEl.style.getPropertyValue('--dwd-dock-bottom'));
  assert.ok(bottomVal <= 56 && bottomVal >= 8, 'expected clamped bottom, got ' + bottomVal);
  // With 8 items in compact mode (~226px), dock top (720 - bottom - 226) must stay below playswitch bottom (430).
  assert.ok(720 - bottomVal - 226 >= 430, 'dock must not overlap playswitch');
});
