// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shimPath = path.resolve(__dirname, '../../app/userscripts/00-gm-shim.js');

function createHarness(opts = {}) {
  class MiniClassList {
    constructor() { this._set = new Set(); }
    add(...ns) { ns.forEach((n) => n && this._set.add(n)); }
    remove(...ns) { ns.forEach((n) => this._set.delete(n)); }
    contains(n) { return this._set.has(n); }
    toggle(n, force) {
      if (force === undefined) {
        if (this._set.has(n)) { this._set.delete(n); return false; }
        this._set.add(n); return true;
      }
      if (force) { this._set.add(n); return true; }
      this._set.delete(n); return false;
    }
    toString() { return Array.from(this._set).join(' '); }
  }
  class MiniEl {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.id = '';
      this.dataset = {};
      this.style = { setProperty() {}, removeProperty() {} };
      this.attributes = new Map();
      this.children = [];
      this.parentElement = null;
      this.classList = new MiniClassList();
      this.listeners = new Map();
      this.textContent = '';
      this.innerHTML = '';
    }
    get className() { return this.classList.toString(); }
    set className(v) { this.classList._set = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get isConnected() {
      let cur = this;
      while (cur) { if (cur === doc.documentElement) return true; cur = cur.parentElement; }
      return false;
    }
    appendChild(c) {
      if (c.parentElement) c.parentElement.removeChild(c);
      c.parentElement = this;
      this.children.push(c);
      return c;
    }
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) { this.children.splice(i, 1); c.parentElement = null; }
      return c;
    }
    insertBefore(n, ref) {
      if (n.parentElement) n.parentElement.removeChild(n);
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i < 0) return this.appendChild(n);
      n.parentElement = this;
      this.children.splice(i, 0, n);
      return n;
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'class') this.className = String(v);
    }
    getAttribute(k) { return k === 'id' ? (this.id || null) : (this.attributes.get(k) ?? null); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(ev) {
      const e = Object.assign({ target: this, preventDefault() {}, stopPropagation() {} }, ev);
      for (const fn of (this.listeners.get(e.type) || [])) fn.call(this, e);
    }
    getBoundingClientRect() { return this._rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    closest() { return null; }
    querySelectorAll(sel) {
      const out = [];
      const parts = sel.split(',').map((s) => s.trim());
      const walk = (node) => {
        for (const ch of node.children) {
          for (const p of parts) {
            if (p.startsWith('.') && ch.classList.contains(p.slice(1))) { out.push(ch); break; }
            if (p === '[data-e2e="im-dialog"]' && ch.getAttribute('data-e2e') === 'im-dialog') { out.push(ch); break; }
          }
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const docListeners = new Map();
  const doc = {
    readyState: 'complete',
    hidden: false,
    fullscreenElement: null,
    documentElement: new MiniEl('html'),
    head: new MiniEl('head'),
    body: new MiniEl('body'),
    createElement: (t) => new MiniEl(t),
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
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of (docListeners.get(ev.type) || [])) fn(ev);
    }
  };
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const winListeners = new Map();
  const requested = [];
  const timers = [];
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
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    performance: { now: () => 1000 },
    innerWidth: 1280,
    innerHeight: 720,
    location: Object.assign({ hostname: 'www.douyin.com', pathname: '/', search: '', href: 'https://www.douyin.com/' }, opts.location || {}),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', position: 'static', zIndex: 'auto', pointerEvents: 'auto', transitionDuration: '0s', transitionTimingFunction: 'ease' }),
    document: doc,
    window: null
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox;
  sandbox.window.self = sandbox;
  sandbox.window.__DY_PREFS = Object.assign({ disabled_scripts: [] }, opts.prefs || {});
  sandbox.window.__dyRequestScripts = (group) => { requested.push(group); };
  sandbox.window.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, []);
    winListeners.get(type).push(fn);
  };
  sandbox.window.dispatchEvent = (ev) => {
    for (const fn of (winListeners.get(ev.type) || [])) fn(ev);
  };

  vm.runInNewContext(fs.readFileSync(shimPath, 'utf8'), sandbox, { filename: '00-gm-shim.js' });
  return { doc, sandbox, requested, timers };
}

test('00-gm-shim P1: video loadeddata triggers t1 once idempotently and emoji placeholder hands off on click', () => {
  const { doc, sandbox, requested } = createHarness();
  assert.deepEqual(requested, []);

  // First video frame loadeddata fires t1 exactly once.
  const v = doc.createElement('video');
  doc.dispatchEvent({ type: 'loadeddata', target: v });
  doc.dispatchEvent({ type: 'loadeddata', target: v });
  assert.deepEqual(requested, ['t1']);

  // Clicking emoji placeholder requests emoji group once and marks pending open.
  const emojiBtn = doc.getElementById('dwd-emoji-btn');
  assert.ok(emojiBtn, 'lightweight emoji placeholder should be registered in dock');
  emojiBtn.dispatchEvent({ type: 'click' });
  emojiBtn.dispatchEvent({ type: 'click' });
  assert.equal(sandbox.window.__DWD_PENDING_EMOJI_OPEN__, true);
  assert.deepEqual(requested, ['t1', 'emoji']);

  // When 21-emoji-manager.js loads and re-registers id="emoji", onClick is seamlessly replaced.
  let realOpened = 0;
  sandbox.window.__DWD_DOCK__.register({
    id: 'emoji',
    domId: 'dwd-emoji-btn',
    group: 'global',
    order: 70,
    onClick: () => { realOpened++; }
  });
  emojiBtn.dispatchEvent({ type: 'click' });
  assert.equal(realOpened, 1);
});

test('00-gm-shim P1: IM drawer, /chat route, and live.douyin.com trigger T2 groups idempotently', () => {
  const { doc, sandbox, requested } = createHarness();
  const imDialog = doc.createElement('aside');
  imDialog.setAttribute('data-e2e', 'im-dialog');
  // 0x0 placeholder (as on Douyin recommend page) must NOT trigger im group injection.
  imDialog._rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  doc.body.appendChild(imDialog);

  sandbox.window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(requested.filter((g) => g === 'im').length, 0, '0x0 im-dialog placeholder must not trigger im group');

  // Once IM drawer becomes visible with non-zero dimensions, im group triggers once idempotently.
  imDialog._rect = { left: 860, top: 0, right: 1280, bottom: 720, width: 420, height: 720 };
  sandbox.window.__DWD_FLOAT_LAYOUT__.refresh();
  sandbox.window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(requested.filter((g) => g === 'im').length, 1, 'visible im-dialog should trigger im group once even across repeated syncs');

  const chatHarness = createHarness({ location: { hostname: 'www.douyin.com', pathname: '/chat', href: 'https://www.douyin.com/chat' } });
  assert.equal(chatHarness.requested.filter((g) => g === 'im').length, 1, '/chat route should trigger im group');

  const liveHarness = createHarness({ location: { hostname: 'live.douyin.com', pathname: '/12345', href: 'https://live.douyin.com/12345' } });
  assert.equal(liveHarness.requested.filter((g) => g === 'live').length, 1);
  liveHarness.sandbox.window.__DWD_FLOAT_LAYOUT__.refresh();
  assert.equal(liveHarness.requested.filter((g) => g === 'live').length, 1);
});

test('00-gm-shim P2: cacheAlert exceeding 500MB displays settings badge and clears when below threshold', () => {
  const { doc, sandbox } = createHarness();
  const settingsBtn = doc.getElementById('dwd-settings-btn');
  assert.ok(settingsBtn);
  const badge = settingsBtn.children[1];

  sandbox.window.dispatchEvent(new sandbox.CustomEvent('dwd-cache-alert', {
    detail: { exceedsThreshold: true, cacheAndCodeCacheBytes: 600 * 1024 * 1024 }
  }));
  assert.equal(badge.textContent, '!');
  assert.equal(badge.classList.contains('is-show'), true);

  sandbox.window.dispatchEvent(new sandbox.CustomEvent('dwd-cache-alert', {
    detail: { exceedsThreshold: false, cacheAndCodeCacheBytes: 100 * 1024 * 1024 }
  }));
  assert.equal(badge.textContent, '');
  assert.equal(badge.classList.contains('is-show'), false);
});
