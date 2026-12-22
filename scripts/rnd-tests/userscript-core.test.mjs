// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptsDir = path.resolve(__dirname, '../../app/userscripts');

function createBaseSandbox() {
  const listeners = new Map();
  const storage = new Map();
  const noop = () => {};
  const docEl = {
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    style: { setProperty: noop, removeProperty: noop },
    appendChild: noop
  };
  const body = {
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    appendChild: noop,
    addEventListener: noop
  };
  const document = {
    readyState: 'complete',
    documentElement: docEl,
    head: docEl,
    body,
    hidden: false,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => {
      const el = {
        tagName: String(tag || 'div').toUpperCase(),
        style: {},
        dataset: {},
        children: [],
        isConnected: true,
        classList: {
          _set: new Set(),
          add(c) { this._set.add(c); },
          remove(c) { this._set.delete(c); },
          toggle(c, force) {
            const on = force === undefined ? !this._set.has(c) : !!force;
            if (on) this._set.add(c); else this._set.delete(c);
            return on;
          },
          contains(c) { return this._set.has(c); }
        },
        setAttribute: noop,
        getAttribute: () => null,
        addEventListener: noop,
        appendChild(child) { this.children.push(child); return child; },
        insertBefore(child, ref) {
          const idx = this.children.indexOf(ref);
          if (idx >= 0) this.children.splice(idx, 0, child);
          else this.children.push(child);
          return child;
        },
        attachShadow: () => ({
          innerHTML: '',
          getElementById: () => ({
            addEventListener: noop,
            classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
            appendChild: noop,
            textContent: '',
            innerHTML: '',
            value: ''
          })
        }),
        remove: noop
      };
      return el;
    },
    createDocumentFragment: () => ({ appendChild: noop }),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    }
  };
  const window = {
    document,
    location: { href: 'https://www.douyin.com/?recommend=1', hostname: 'www.douyin.com' },
    innerWidth: 1920,
    innerHeight: 1080,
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
    cancelAnimationFrame: noop,
    setTimeout: () => 1,
    clearTimeout: noop,
    setInterval: () => 1,
    clearInterval: noop,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', right: '16px' }),
    fetch: () => Promise.resolve({ ok: false }),
    XMLHttpRequest: function XMLHttpRequest() {},
    console: { log: noop, warn: noop, error: noop }
  };
  window.XMLHttpRequest.prototype = { open: noop, send: noop, addEventListener: noop };
  window.top = window;
  window.self = window;
  window.window = window;
  return { window, document, listeners };
}

test('00-gm-shim passive aweme cache normalizes watermark-free highest bitrate video and photo posts', () => {
  const { window } = createBaseSandbox();
  const code = fs.readFileSync(path.join(scriptsDir, '00-gm-shim.js'), 'utf8');
  vm.runInNewContext(code, {
    ...window,
    window,
    document: window.document,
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
  });

  const cache = window.__DWD_AWEME_CACHE__;
  assert.ok(cache && typeof cache.ingest === 'function');

  cache.ingest('https://www.douyin.com/aweme/v1/web/tab/feed/', {
    aweme_list: [
      {
        aweme_id: '7441234567890123456',
        desc: 'test video',
        create_time: 1730000000,
        author: { nickname: 'Alice', uid: 'u1', avatar_larger: { url_list: ['https://cdn.example/av.jpg'] } },
        music: { title: 'BGM', play_url: { url_list: ['https://cdn.example/bgm.mp3'] }, cover_large: { url_list: ['https://cdn.example/mc.jpg'] } },
        video: {
          cover: { url_list: ['https://cdn.example/c.jpg'] },
          bit_rate: [
            { bit_rate: 500000, play_addr: { url_list: ['https://cdn.example/low.mp4'] } },
            { bit_rate: 2500000, play_addr: { url_list: ['https://cdn.example/playwm.mp4', 'https://cdn.example/hd.mp4'] } }
          ]
        }
      },
      {
        aweme_id: '7449876543210987654',
        aweme_type: 68,
        desc: 'photo post',
        images: [
          { url_list: ['https://cdn.example/p1.webp'] },
          { url_list: ['https://cdn.example/p2.webp'] }
        ]
      }
    ]
  });

  const v = cache.get('7441234567890123456');
  assert.equal(v.type, 'video');
  assert.equal(v.video, 'https://cdn.example/hd.mp4');
  assert.equal(v.music.url, 'https://cdn.example/bgm.mp3');
  assert.equal(v.author.nickname, 'Alice');

  const img = cache.get('7449876543210987654');
  assert.equal(img.type, 'image');
  assert.equal(img.medias.length, 2);
  assert.equal(img.medias[0].url, 'https://cdn.example/p1.webp');

  const dock = window.__DWD_DOCK__;
  assert.ok(dock && typeof dock.register === 'function');
  const dl = dock.register({ id: 'download', group: 'video', order: 40, tip: '保存' });
  const vf = dock.register({ id: 'filter', group: 'video', order: 10, tip: '调色' });
  assert.ok(dl && vf);
  dock.setPopupOpen('download', true);
  assert.equal(dock.getEl().classList.contains('has-popup'), true);
  dock.setPopupOpen('download', false);
  assert.equal(dock.getEl().classList.contains('has-popup'), false);
});

test('24-video-filter builds clean CSS filter/transform strings and defaults empty', () => {
  const { window } = createBaseSandbox();
  window.__DY_PREFS = { videoFilterEnabled: true };
  const code = fs.readFileSync(path.join(scriptsDir, '24-video-filter.user.js'), 'utf8');
  vm.runInNewContext(code, {
    ...window,
    window,
    document: window.document,
    localStorage: window.localStorage,
    performance: window.performance,
    CustomEvent: window.CustomEvent,
    console: window.console,
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout
  });
  const api = window.__DWD_VIDEO_FILTER__;
  assert.ok(api);
  assert.equal(api.isDefault(), true);
  assert.equal(api.buildFilterString(), '');
  assert.equal(api.buildTransformString(), '');
});

test('25-favorites-archive classifies endpoints and exports UTF-8 BOM CSV', () => {
  const { window } = createBaseSandbox();
  const code = fs.readFileSync(path.join(scriptsDir, '25-favorites-archive.user.js'), 'utf8');
  vm.runInNewContext(code, {
    ...window,
    window,
    document: window.document,
    localStorage: window.localStorage,
    performance: window.performance,
    CustomEvent: window.CustomEvent,
    console: window.console,
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout
  });
  const api = window.__DWD_FAV_ARCHIVE__;
  assert.ok(api);
  assert.equal(api.classifyEndpoint('https://www.douyin.com/aweme/v1/web/aweme/favorite/?count=18'), 'like');
  assert.equal(api.classifyEndpoint('https://www.douyin.com/aweme/v1/web/aweme/listcollection/?count=18'), 'collect');
  assert.equal(api.classifyEndpoint('https://www.douyin.com/aweme/v1/web/collects/video/list/?collects_id=1'), 'collect');
  assert.equal(api.classifyEndpoint('https://www.douyin.com/aweme/v1/web/tab/feed/'), '');

  const csv = api.toCsv([
    {
      id: '12345678',
      source: 'like',
      type: 'video',
      title: 'Hello, "World"',
      author: 'Bob',
      musicTitle: 'Song',
      url: 'https://www.douyin.com/video/12345678',
      createTime: 1700000000,
      capturedAt: 1700000100000
    }
  ]);
  assert.ok(csv.startsWith('\uFEFFid,source,type,title,author,musicTitle,url,createTime,capturedAt'));
  assert.ok(csv.includes('"Hello, ""World"""'));
});
