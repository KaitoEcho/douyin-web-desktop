// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shimPath = path.resolve(__dirname, '../../app/userscripts/00-gm-shim.js');
const savePath = path.resolve(__dirname, '../../app/userscripts/16-save-video.js');

function createMiniDom() {
  class MiniClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...names) { names.forEach((n) => n && this._set.add(n)); }
    remove(...names) { names.forEach((n) => this._set.delete(n)); }
    contains(name) { return this._set.has(name); }
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) { this._set.delete(name); return false; }
        this._set.add(name); return true;
      }
      if (force) { this._set.add(name); return true; }
      this._set.delete(name); return false;
    }
    toString() { return Array.from(this._set).join(' '); }
  }

  class MiniElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.id = '';
      this.dataset = {};
      this.style = {
        setProperty(k, v) { this[k] = String(v); },
        removeProperty(k) { delete this[k]; }
      };
      this.attributes = new Map();
      this.children = [];
      this.parentElement = null;
      this.classList = new MiniClassList(this);
      this.listeners = new Map();
      this.textContent = '';
      this._innerHTML = '';
      this._rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      this.paused = false;
      this.ended = false;
      this.currentTime = 0;
      this.readyState = 4;
      this.videoWidth = 1920;
      this.videoHeight = 1080;
    }
    get className() { return this.classList.toString(); }
    set className(val) { this.classList._syncFromString(val); }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(val) { this._innerHTML = String(val || ''); }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    get previousSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
    }
    get nextSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentElement.children.length ? this.parentElement.children[idx + 1] : null;
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentElement) child.parentElement.removeChild(child);
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentElement = null;
      }
      return child;
    }
    remove() {
      if (this.parentElement) this.parentElement.removeChild(this);
    }
    insertBefore(newNode, refNode) {
      if (!newNode) return newNode;
      if (newNode.parentElement) newNode.parentElement.removeChild(newNode);
      if (!refNode) return this.appendChild(newNode);
      const idx = this.children.indexOf(refNode);
      if (idx < 0) return this.appendChild(newNode);
      newNode.parentElement = this;
      this.children.splice(idx, 0, newNode);
      return newNode;
    }
    setAttribute(k, v) {
      const val = String(v);
      this.attributes.set(k, val);
      if (k === 'id') this.id = val;
      if (k === 'class') this.className = val;
    }
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className || null;
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(k) { return this.getAttribute(k) !== null; }
    removeAttribute(k) { this.attributes.delete(k); }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push({ fn, capture: opts === true || !!(opts && opts.capture) });
    }
    dispatchEvent(ev) {
      const event = Object.assign({
        target: this,
        defaultPrevented: false,
        _stopped: false,
        isTrusted: true,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this._stopped = true; }
      }, ev);
      const chain = [];
      let cur = this;
      while (cur) { chain.push(cur); cur = cur.parentElement; }
      for (const node of chain) {
        event.currentTarget = node;
        const list = node.listeners.get(event.type) || [];
        for (const h of list) {
          if (!h.capture) h.fn.call(node, event);
        }
        if (event._stopped) break;
      }
      return !event.defaultPrevented;
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    getBoundingClientRect() { return this._rect; }
    matches(sel) {
      return sel.split(',').some((part) => matchSimpleSelector(this, part.trim()));
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch.matches(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  function matchSingleToken(el, token) {
    if (!token) return false;
    let rest = token;
    const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    while (rest.length) {
      let m;
      if ((m = rest.match(/^#([a-zA-Z0-9_-]+)/))) {
        if (el.id !== m[1]) return false;
        rest = rest.slice(m[0].length);
      } else if ((m = rest.match(/^\.([a-zA-Z0-9_-]+)/))) {
        if (!el.classList.contains(m[1])) return false;
        rest = rest.slice(m[0].length);
      } else if ((m = rest.match(/^\[([a-zA-Z0-9_-]+)(?:(\*?=)"([^"]*)")?\]/))) {
        const attrVal = el.getAttribute(m[1]);
        if (attrVal === null) return false;
        if (m[2] === '=' && attrVal !== m[3]) return false;
        if (m[2] === '*=' && !attrVal.includes(m[3])) return false;
        rest = rest.slice(m[0].length);
      } else if ((m = rest.match(/^:not\(([^)]+)\)/))) {
        if (matchSingleToken(el, m[1].trim())) return false;
        rest = rest.slice(m[0].length);
      } else {
        return false;
      }
    }
    return true;
  }

  function matchSimpleSelector(el, sel) {
    const parts = sel.split(/\s+/).filter(Boolean);
    if (!parts.length) return false;
    if (!matchSingleToken(el, parts[parts.length - 1])) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      let found = false;
      while (cur) {
        if (matchSingleToken(cur, parts[i])) { found = true; cur = cur.parentElement; break; }
        cur = cur.parentElement;
      }
      if (!found) return false;
    }
    return true;
  }

  const docListeners = new Map();
  const doc = {
    readyState: 'complete',
    hidden: false,
    fullscreenElement: null,
    documentElement: new MiniElement('html'),
    head: new MiniElement('head'),
    body: new MiniElement('body'),
    createElement: (tag) => new MiniElement(tag),
    getElementById(id) {
      let hit = null;
      const walk = (n) => {
        if (hit) return;
        if (n.id === id) { hit = n; return; }
        for (const c of n.children) walk(c);
      };
      walk(this.documentElement);
      return hit;
    },
    querySelector(sel) { return this.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); },
    addEventListener(type, fn, opts) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push({ fn, capture: opts === true || !!(opts && opts.capture) });
    },
    dispatchEvent(ev) {
      const list = docListeners.get(ev.type) || [];
      for (const h of list) h.fn(ev);
    }
  };
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  return { doc, MiniElement };
}

function createSandbox(dom, opts = {}) {
  const { doc } = dom;
  const winListeners = new Map();
  const sandbox = {
    console,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    WeakSet,
    Promise,
    JSON,
    URL,
    CustomEvent: function CustomEvent(type, init) {
      this.type = type;
      this.detail = init && init.detail;
    },
    setTimeout: (fn) => { return 1; },
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    performance: { now: () => 1000 },
    innerWidth: 1280,
    innerHeight: 720,
    location: Object.assign({
      hostname: 'www.douyin.com',
      pathname: '/',
      search: '',
      href: 'https://www.douyin.com/'
    }, opts.location || {}),
    localStorage: {
      _m: new Map(),
      getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
      setItem(k, v) { this._m.set(k, String(v)); },
      removeItem(k) { this._m.delete(k); },
      key() { return null; },
      get length() { return this._m.size; }
    },
    getComputedStyle: () => ({
      display: 'flex',
      visibility: 'visible',
      opacity: '1',
      position: 'static',
      zIndex: 'auto',
      pointerEvents: 'auto',
      transitionDuration: '0s',
      transitionTimingFunction: 'ease'
    }),
    document: doc,
    window: null
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox;
  sandbox.window.self = sandbox;
  sandbox.window.__DY_PREFS = Object.assign({ pipEnabled: true }, opts.prefs || {});
  sandbox.window.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, []);
    winListeners.get(type).push(fn);
  };
  sandbox.window.dispatchEvent = (ev) => {
    const list = winListeners.get(ev.type) || [];
    for (const fn of list) fn(ev);
  };
  return sandbox;
}

function attachFullscreenPlayer(doc, { nativeFullscreen = false } = {}) {
  const player = doc.createElement('div');
  player.className = 'xgplayer xgplayer-is-cssfullscreen';
  player._rect = { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };

  const video = doc.createElement('video');
  video._rect = { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
  video.paused = true;
  player.appendChild(video);

  const grid = doc.createElement('div');
  grid.className = 'xg-right-grid';
  grid._rect = { left: 680, top: 676, right: 1264, bottom: 712, width: 584, height: 36 };

  const cleanBtn = doc.createElement('div');
  cleanBtn.className = 'xgplayer-immersive-switch-setting';
  const contBtn = doc.createElement('div');
  contBtn.className = 'automatic-continuous';
  grid.appendChild(cleanBtn);
  grid.appendChild(contBtn);
  player.appendChild(grid);
  doc.body.appendChild(player);

  if (nativeFullscreen) doc.fullscreenElement = player;
  return { player, video, grid, cleanBtn, contBtn };
}

test('00-gm-shim: mounts download, fullscreen, and pip inside #dwd-modal-btn-group in order and syncs state', () => {
  const dom = createMiniDom();
  const sandbox = createSandbox(dom);
  vm.runInNewContext(fs.readFileSync(shimPath, 'utf8'), sandbox, { filename: '00-gm-shim.js' });

  let dlClicks = 0;
  let pipClicks = 0;
  sandbox.window.__DWD_DOCK__.register({
    id: 'download',
    domId: 'dwd-dl-btn',
    group: 'video',
    order: 40,
    tip: '保存当前作品 / 截图',
    iconHtml: '<svg></svg>',
    onClick: () => { dlClicks++; }
  });
  sandbox.window.__DWD_DOCK__.register({
    id: 'pip',
    domId: 'dwd-pip-btn',
    group: 'video',
    order: 20,
    tip: '画中画（原生置顶小窗）',
    iconHtml: '<svg></svg>',
    visible: true,
    onClick: () => { pipClicks++; }
  });

  const { grid, contBtn } = attachFullscreenPlayer(dom.doc, { nativeFullscreen: true });
  sandbox.window.__DWD_FLOAT_LAYOUT__.refresh();

  assert.equal(sandbox.window.__DWD_FLOAT_LAYOUT__.placement, 'modal');
  const group = dom.doc.getElementById('dwd-modal-btn-group');
  assert.ok(group, 'modal button group should exist');
  assert.equal(group.parentElement, grid);
  assert.equal(group.previousSibling, contBtn, 'group should be appended at end of row-reverse grid (visually left of 连播)');
  assert.equal(group.nextSibling, null);
  assert.deepEqual(
    group.children.map((c) => c.id),
    ['dwd-modal-dl-btn', 'dwd-modal-fs-btn', 'dwd-modal-pip-btn']
  );

  // Sync PiP active and visibility state to modal bar button.
  const pipModalBtn = dom.doc.getElementById('dwd-modal-pip-btn');
  sandbox.window.__DWD_DOCK__.update('pip', {
    visible: true,
    active: true,
    ariaPressed: 'true',
    tip: '退出画中画'
  });
  assert.equal(pipModalBtn.classList.contains('is-active'), true);
  assert.equal(pipModalBtn.classList.contains('is-hidden'), false);
  assert.equal(pipModalBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(pipModalBtn.title, '退出画中画');

  // Verify pointerdown does not bubble to .xg-right-grid while click fires handlers.
  let gridPointerDown = 0;
  grid.addEventListener('pointerdown', () => { gridPointerDown++; });
  const dlModalBtn = dom.doc.getElementById('dwd-modal-dl-btn');
  dlModalBtn.dispatchEvent({ type: 'pointerdown' });
  dlModalBtn.dispatchEvent({ type: 'click' });
  pipModalBtn.dispatchEvent({ type: 'click' });

  assert.equal(gridPointerDown, 0);
  assert.equal(dlClicks, 1);
  assert.equal(pipClicks, 1);
});

test('16-save-video: clicking modal download in paused native fullscreen resolves via fiber and mounts panel in fullscreenElement', () => {
  const dom = createMiniDom();
  const sandbox = createSandbox(dom);
  vm.runInNewContext(fs.readFileSync(shimPath, 'utf8'), sandbox, { filename: '00-gm-shim.js' });
  vm.runInNewContext(fs.readFileSync(savePath, 'utf8'), sandbox, { filename: '16-save-video.js' });

  const { player, video } = attachFullscreenPlayer(dom.doc, { nativeFullscreen: true });
  // Attach a React Fiber payload directly on video (no data-e2e-vid attribute, no URL id, video paused).
  video.__reactFiber$test = {
    memoizedProps: {
      awemeInfo: {
        aweme_id: '7499123456789012345',
        desc: '全屏测试作品'
      }
    },
    return: null
  };

  sandbox.window.__DWD_FLOAT_LAYOUT__.refresh();
  const dlModalBtn = dom.doc.getElementById('dwd-modal-dl-btn');
  assert.ok(dlModalBtn, 'modal download button should exist');
  dlModalBtn._rect = { left: 820, top: 680, right: 848, bottom: 708, width: 28, height: 28 };
  dlModalBtn.dispatchEvent({ type: 'click' });

  const panel = dom.doc.getElementById('dwd-dl-panel');
  assert.ok(panel, 'download panel should be created');
  assert.equal(panel.style.display, 'block');
  assert.equal(panel.parentElement, player, 'panel must mount inside document.fullscreenElement to stay above top-layer');
  // Anchored above #dwd-modal-dl-btn (center x=834, width=268 -> left=700; bottom=720-680+10=50).
  assert.equal(panel.style.right, 'auto');
  assert.equal(panel.style.left, '700px');
  assert.equal(panel.style.bottom, '50px');

  // Exiting native fullscreen moves visible panel back to document.body.
  dom.doc.fullscreenElement = null;
  dom.doc.dispatchEvent({ type: 'fullscreenchange' });
  assert.equal(panel.parentElement, dom.doc.body);
});

test('00-gm-shim: migrates #dwd-modal-btn-group to active slide .xg-right-grid on fullscreen video switch without duplicates', () => {
  const dom = createMiniDom();
  const sandbox = createSandbox(dom);
  vm.runInNewContext(fs.readFileSync(shimPath, 'utf8'), sandbox, { filename: '00-gm-shim.js' });

  sandbox.window.__DWD_DOCK__.register({
    id: 'download',
    domId: 'dwd-dl-btn',
    group: 'video',
    order: 40,
    tip: '保存当前作品 / 截图',
    iconHtml: '<svg></svg>',
    onClick: () => {}
  });
  sandbox.window.__DWD_DOCK__.register({
    id: 'pip',
    domId: 'dwd-pip-btn',
    group: 'video',
    order: 20,
    tip: '画中画',
    iconHtml: '<svg></svg>',
    visible: true,
    onClick: () => {}
  });

  // Outer fullscreen container holding two slides (slide1 initially active, slide2 offscreen).
  const fsContainer = dom.doc.createElement('div');
  fsContainer.className = 'isCssFullScreen';
  fsContainer._rect = { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };

  function makeSlide(active, topOffset) {
    const slide = dom.doc.createElement('div');
    slide.className = active ? 'xgplayer swiper-slide-active' : 'xgplayer';
    if (active) slide.setAttribute('data-e2e', 'feed-active-video');
    slide._rect = { left: 0, top: topOffset, right: 1280, bottom: topOffset + 720, width: 1280, height: 720 };

    const video = dom.doc.createElement('video');
    video._rect = slide._rect;
    video.paused = !active;
    slide.appendChild(video);

    const grid = dom.doc.createElement('div');
    grid.className = 'xg-right-grid';
    grid._rect = { left: 680, top: topOffset + 676, right: 1264, bottom: topOffset + 712, width: 584, height: 36 };
    const cleanBtn = dom.doc.createElement('div');
    cleanBtn.className = 'xgplayer-immersive-switch-setting';
    grid.appendChild(cleanBtn);
    slide.appendChild(grid);
    fsContainer.appendChild(slide);
    return { slide, video, grid, cleanBtn };
  }

  const s1 = makeSlide(true, 0);
  const s2 = makeSlide(false, 720);
  dom.doc.body.appendChild(fsContainer);
  dom.doc.fullscreenElement = fsContainer;

  sandbox.window.__DWD_FLOAT_LAYOUT__.refresh();
  const group1 = dom.doc.getElementById('dwd-modal-btn-group');
  assert.ok(group1);
  assert.equal(group1.parentElement, s1.grid);

  // Simulate sliding to video 2: slide1 moves above viewport & pauses, slide2 enters viewport & becomes active.
  s1.slide.className = 'xgplayer';
  s1.slide.removeAttribute('data-e2e');
  s1.slide._rect = { left: 0, top: -720, right: 1280, bottom: 0, width: 1280, height: 720 };
  s1.grid._rect = { left: 680, top: -44, right: 1264, bottom: -8, width: 584, height: 36 };
  s1.video.paused = true;

  s2.slide.className = 'xgplayer swiper-slide-active';
  s2.slide.setAttribute('data-e2e', 'feed-active-video');
  s2.slide._rect = { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
  s2.grid._rect = { left: 680, top: 676, right: 1264, bottom: 712, width: 584, height: 36 };
  s2.video.paused = false;

  // Triggered by playing event on video 2.
  dom.doc.dispatchEvent({ type: 'playing', target: s2.video });

  const groups = dom.doc.querySelectorAll('#dwd-modal-btn-group');
  assert.equal(groups.length, 1, 'should never duplicate #dwd-modal-btn-group');
  assert.equal(groups[0], group1, 'should migrate the exact same group node');
  assert.equal(group1.parentElement, s2.grid, 'group should now be mounted in slide2 active .xg-right-grid');
  assert.equal(group1.nextSibling, null, 'group should be appended at end of active .xg-right-grid');
});

test('00-gm-shim: hides .xgplayer-fullscreen without dead dwd-native-fullscreen, #layoutSideCard, or data-dwd-fs-* overrides', () => {
  const dom = createMiniDom();
  const sandbox = createSandbox(dom);
  vm.runInNewContext(fs.readFileSync(shimPath, 'utf8'), sandbox, { filename: '00-gm-shim.js' });

  const splitWrapper = dom.doc.createElement('div');
  splitWrapper._rect = { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };

  const modalPlayer = dom.doc.createElement('div');
  modalPlayer.className = 'modalPlayer';
  modalPlayer._rect = { left: 0, top: 0, right: 860, bottom: 720, width: 860, height: 720 };

  const xgplayer = dom.doc.createElement('div');
  xgplayer.className = 'xgplayer';
  xgplayer._rect = { left: 0, top: 0, right: 860, bottom: 720, width: 860, height: 720 };

  const video = dom.doc.createElement('video');
  video._rect = { left: 0, top: 0, right: 860, bottom: 720, width: 860, height: 720 };
  xgplayer.appendChild(video);

  const grid = dom.doc.createElement('div');
  grid.className = 'xg-right-grid';
  grid._rect = { left: 320, top: 676, right: 844, bottom: 712, width: 524, height: 36 };
  const cleanBtn = dom.doc.createElement('div');
  cleanBtn.className = 'xgplayer-immersive-switch-setting';
  grid.appendChild(cleanBtn);
  xgplayer.appendChild(grid);
  modalPlayer.appendChild(xgplayer);

  const imDialog = dom.doc.createElement('aside');
  imDialog.setAttribute('data-e2e', 'im-dialog');
  imDialog._rect = { left: 860, top: 0, right: 1280, bottom: 720, width: 420, height: 720 };

  splitWrapper.appendChild(modalPlayer);
  splitWrapper.appendChild(imDialog);
  dom.doc.body.appendChild(splitWrapper);

  // Verify style hides .xgplayer-fullscreen and has no #layoutSideCard hide rule, slideList stretch rule, or data-dwd-fs-* overrides.
  const floatStyle = dom.doc.getElementById('dwd-float-layout-style');
  assert.ok(floatStyle && floatStyle.textContent.includes('.xgplayer-fullscreen { display: none !important; }'));
  assert.equal(floatStyle.textContent.includes('#layoutSideCard'), false);
  assert.equal(floatStyle.textContent.includes('slideList'), false);
  assert.equal(floatStyle.textContent.includes('fullscreen_capture'), false);
  assert.equal(floatStyle.textContent.includes('data-dwd-fs-ancestor'), false);
  assert.equal(floatStyle.textContent.includes('data-dwd-fs-player'), false);

  // 1) Normal split-pane & borderless window fullscreen & CSS fullscreen classes do NOT set dwd-native-fullscreen.
  sandbox.window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(dom.doc.documentElement.classList.contains('dwd-native-fullscreen'), false);

  sandbox.window.__DY_FULLSCREEN__ = true;
  sandbox.window.dispatchEvent(new sandbox.CustomEvent('dwd-fullscreen-change', { detail: { fullscreen: true } }));
  assert.equal(dom.doc.documentElement.classList.contains('dwd-native-fullscreen'), false);

  modalPlayer.classList.add('isCssFullScreen');
  xgplayer.classList.add('xgplayer-is-cssfullscreen');
  sandbox.window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(dom.doc.documentElement.classList.contains('dwd-native-fullscreen'), false);

  // Native fullscreen no longer toggles dead dwd-native-fullscreen or adds data-dwd-fs-* overrides.
  dom.doc.fullscreenElement = splitWrapper;
  dom.doc.dispatchEvent({ type: 'fullscreenchange' });
  assert.equal(dom.doc.documentElement.classList.contains('dwd-native-fullscreen'), false);
  assert.equal(xgplayer.getAttribute('data-dwd-fs-player'), null);
  assert.equal(modalPlayer.getAttribute('data-dwd-fs-ancestor'), null);

  dom.doc.fullscreenElement = null;
  dom.doc.dispatchEvent({ type: 'fullscreenchange' });
  assert.equal(dom.doc.documentElement.classList.contains('dwd-native-fullscreen'), false);
});

test('00-gm-shim: blocks bare H key outside editable inputs and keeps #dwd-modal-fs-btn exitFullscreen fallback', () => {
  const dom = createMiniDom();
  let exitCalls = 0;
  dom.doc.exitFullscreen = () => {
    exitCalls++;
    dom.doc.fullscreenElement = null;
    return Promise.resolve();
  };
  const sandbox = createSandbox(dom);
  vm.runInNewContext(fs.readFileSync(shimPath, 'utf8'), sandbox, { filename: '00-gm-shim.js' });

  const { player } = attachFullscreenPlayer(dom.doc, { nativeFullscreen: true });

  // Bare H outside input must be prevented and stopped.
  const makeKeyEv = (key, target) => ({
    type: 'keydown',
    key,
    target,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; }
  });
  const bodyKey = makeKeyEv('h', dom.doc.body);
  dom.doc.dispatchEvent(bodyKey);
  assert.equal(bodyKey.prevented, true);
  assert.equal(bodyKey.stopped, true);

  // Typing H inside input/textarea/contenteditable must NOT be blocked.
  const input = dom.doc.createElement('input');
  const inputKey = makeKeyEv('h', input);
  dom.doc.dispatchEvent(inputKey);
  assert.equal(inputKey.prevented, false);

  const editable = dom.doc.createElement('div');
  editable.isContentEditable = true;
  const editKey = makeKeyEv('H', editable);
  dom.doc.dispatchEvent(editKey);
  assert.equal(editKey.prevented, false);

  // Y key (webpage fullscreen) and IME composing H must NOT be blocked.
  const yKey = makeKeyEv('y', dom.doc.body);
  dom.doc.dispatchEvent(yKey);
  assert.equal(yKey.prevented, false);

  const compKey = Object.assign(makeKeyEv('h', dom.doc.body), { isComposing: true });
  dom.doc.dispatchEvent(compKey);
  assert.equal(compKey.prevented, false);

  // Fallback: clicking #dwd-modal-fs-btn while document.fullscreenElement is active exits native fullscreen.
  dom.doc.fullscreenElement = player;
  sandbox.window.__DWD_FLOAT_LAYOUT__.refresh();
  const modalFsBtn = dom.doc.getElementById('dwd-modal-fs-btn');
  assert.ok(modalFsBtn, '#dwd-modal-fs-btn should exist');
  modalFsBtn.dispatchEvent({ type: 'click' });
  assert.equal(exitCalls, 1, 'clicking #dwd-modal-fs-btn in native fullscreen must exit fullscreen first');
});

test('00-gm-shim: IM note modal with narrow 94px .xg-right-grid enters modal placement, hides dock, and mounts #dwd-modal-btn-group', () => {
  const dom = createMiniDom();
  const sandbox = createSandbox(dom);
  sandbox.innerWidth = 1707;
  sandbox.innerHeight = 996;
  vm.runInNewContext(fs.readFileSync(shimPath, 'utf8'), sandbox, { filename: '00-gm-shim.js' });

  sandbox.window.__DWD_DOCK__.register({
    id: 'download',
    domId: 'dwd-dl-btn',
    group: 'video',
    order: 40,
    tip: '保存当前作品 / 截图',
    iconHtml: '<svg></svg>',
    onClick: () => {}
  });

  // Simulate IM photo/note modalPlayer: only volume (32px) + 清屏 (68px) visible -> grid width 94px (< 100px).
  const modalPlayer = dom.doc.createElement('div');
  modalPlayer.className = 'basePlayerContainer modalPlayer xgplayer xgplayer-pc';
  modalPlayer._rect = { left: 0, top: 0, right: 1371, bottom: 997, width: 1371, height: 997 };

  const grid = dom.doc.createElement('xg-right-grid');
  grid.className = 'xg-right-grid';
  grid._rect = { left: 1261, top: 954, right: 1355, bottom: 994, width: 94, height: 40 };

  const volBtn = dom.doc.createElement('xg-icon');
  volBtn.className = 'xgplayer-volume';
  const cleanBtn = dom.doc.createElement('xg-icon');
  cleanBtn.className = 'xgplayer-immersive-switch-setting immersive-switch';
  grid.appendChild(volBtn);
  grid.appendChild(cleanBtn);
  modalPlayer.appendChild(grid);
  dom.doc.body.appendChild(modalPlayer);

  sandbox.window.__DWD_FLOAT_LAYOUT__.refresh();

  assert.equal(sandbox.window.__DWD_FLOAT_LAYOUT__.placement, 'modal');
  assert.equal(dom.doc.documentElement.classList.contains('dwd-placement-modal'), true, 'must hide #dwd-dock via dwd-placement-modal');
  const group = dom.doc.getElementById('dwd-modal-btn-group');
  assert.ok(group, '#dwd-modal-btn-group should exist');
  assert.equal(group.parentElement, grid, '#dwd-modal-btn-group must mount inside narrow IM note .xg-right-grid');
  assert.equal(group.previousSibling, cleanBtn, 'group should be appended after 清屏 (visually far left in row-reverse)');
  assert.equal(group.classList.contains('is-inline'), true);
});
