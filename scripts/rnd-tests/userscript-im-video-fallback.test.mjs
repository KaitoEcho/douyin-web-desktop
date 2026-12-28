// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.resolve(__dirname, '../../app/userscripts/28-im-video8-fallback.user.js');
const ATTR = 'data-dwd-video-fallback';

function matches(el, selector) {
  const cls = String(el.getAttribute('class') || '').split(/\s+/).filter(Boolean);
  const attr = (name, value) => el.getAttribute(name) === value;
  if (selector === '*') return true;
  if (selector === 'img') return el.tagName === 'IMG';
  if (selector === 'button, a') return el.tagName === 'BUTTON' || el.tagName === 'A';
  if (selector === '[data-message-server-id]') return el.getAttribute('data-message-server-id') !== null;
  if (selector === '.MessageItemShareAwemecontainer') return cls.includes('MessageItemShareAwemecontainer');
  if (selector === '.MessageItemShareAwemeawemeContainer') return cls.includes('MessageItemShareAwemeawemeContainer');
  if (selector === '[data-dwd-video-fallback="cover"]') return attr(ATTR, 'cover');
  if (selector === 'img[data-dwd-video-fallback="img"]') return el.tagName === 'IMG' && attr(ATTR, 'img');
  if (selector === '.MessageItemShareAwemeawemeContainer[data-dwd-video-fallback="cover"]') {
    return cls.includes('MessageItemShareAwemeawemeContainer') && attr(ATTR, 'cover');
  }
  return false;
}

class FakeElement {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this._doc = doc;
    this._attrs = new Map();
    this.children = [];
    this.parentNode = null;
    this.style = {};
  }
  getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }
  setAttribute(name, value) { this._attrs.set(name, String(value)); }
  removeAttribute(name) { this._attrs.delete(name); }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    this.children.push(child);
    child.parentNode = this;
    return child;
  }
  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    child.parentNode = null;
    return child;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matches(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  matches(selector) { return matches(this, selector); }
  closest(selector) {
    for (let n = this; n; n = n.parentNode) if (matches(n, selector)) return n;
    return null;
  }
}

class FakeImage extends FakeElement {
  constructor(doc) {
    super('img', doc);
    this._src = '';
    this._attempts = [];
    this.naturalWidth = 0;
    Object.defineProperty(this, 'src', {
      get: () => this._src,
      set: (value) => {
        this._src = String(value);
        this._attempts.push(this._src);
        this.setAttribute('src', this._src);
        const outcome = this._doc._onSrc(this._src);
        if (outcome === 'load') {
          this.naturalWidth = 1080;
          if (typeof this.onload === 'function') this.onload({ type: 'load', target: this });
        } else if (outcome === 'error') {
          if (typeof this.onerror === 'function') this.onerror({ type: 'error', target: this });
        }
      }
    });
  }
}

class FakeDocument {
  constructor(onSrc) {
    this.readyState = 'loading';
    this._onSrc = onSrc || (() => 'load');
    this._elements = [];
    this.created = [];
    this.listeners = [];
    this.documentElement = new FakeElement('html', this);
  }
  register(...els) { this._elements.push(...els); }
  addEventListener(type, fn, capture) { this.listeners.push({ type, fn, capture }); }
  removeEventListener(type, fn, capture) {
    this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
  }
  createElement(tag) {
    if (String(tag).toLowerCase() === 'img') {
      const img = new FakeImage(this);
      this.created.push(img);
      return img;
    }
    return new FakeElement(tag, this);
  }
  querySelectorAll(selector) {
    if (selector === '[data-message-server-id] .MessageItemShareAwemeawemeContainer') {
      return this._elements.filter((el) => matches(el, '.MessageItemShareAwemeawemeContainer') && el.closest('[data-message-server-id]'));
    }
    if (selector === '[data-dwd-video-fallback="cover"]') {
      return this._elements.filter((el) => matches(el, selector));
    }
    return [];
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function loadFallback(onSrc) {
  const doc = new FakeDocument(onSrc);
  const opened = [];
  const getComputedStyle = (el) => el.style || {};
  const window = {
    top: null, self: null, document: doc, getComputedStyle,
    open: (...args) => { opened.push(args); return null; }
  };
  window.top = window;
  window.self = window;
  const ctx = vm.createContext({
    window, document: doc, console, setTimeout, clearTimeout, URL, WeakMap, Map, Set,
    Array, Object, Number, String, JSON, Math, RegExp, getComputedStyle
  });
  vm.runInContext(fs.readFileSync(scriptPath, 'utf8'), ctx);
  return { api: window.__DWD_IM_VIDEO8_FALLBACK__, doc, window, opened };
}

function type8(overrides = {}) {
  const content = Object.assign({
    itemId: '7723903637449215282',
    content_name: '央视新闻',
    cover_url: { url_list: ['https://p5-ex-gddgtc-sign.douyinpic.com/obj/tos-cn-i-dy/good-cover.jpg?x-signature=abc'] },
    content_thumb: { url_list: ['https://p3.douyinpic.com/aweme/100x100/aweme-avatar/avatar-only.jpeg'] }
  }, overrides.content || {});
  return Object.assign({
    serverId: '7723954679222863417',
    type: 8,
    content: JSON.stringify(content)
  }, overrides.raw || {});
}

function makeCard(doc, raw, opts = {}) {
  const row = new FakeElement('div', doc);
  row.setAttribute('data-message-server-id', String(raw.serverId));
  row.setAttribute('class', 'messageMessageBoxmessageBox');
  const card = new FakeElement('div', doc);
  card.setAttribute('class', 'MessageItemShareAwemecontainer');
  const cover = new FakeElement('div', doc);
  cover.setAttribute('class', 'commonMyImageimgReal MessageItemShareAwemeawemeContainer');
  const play = new FakeElement('div', doc);
  play.setAttribute('class', 'MessageItemShareAwemeplayIcon');
  card.appendChild(cover);
  card.appendChild(play);
  row.appendChild(card);
  doc.documentElement.appendChild(row);
  cover['__reactFiber$dwdtest'] = { memoizedProps: { message: raw }, return: { memoizedProps: null, return: null } };
  if (opts.nativeImg) {
    const native = doc.createElement('img');
    native.setAttribute('data-native-cover', '1');
    cover.appendChild(native);
  }
  if (opts.nativeBg) cover.style.backgroundImage = 'url("https://p3-sign.douyinpic.com/obj/native-cover.jpg")';
  doc.register(row, card, cover, play);
  return { row, card, cover, play };
}

test('28-im-video8-fallback: cover candidates come only from cover_url_v2/cover_url, are https-only, ordered and deduplicated', () => {
  const { api } = loadFallback();
  const content = {
    content_thumb: { url_list: ['https://p3.douyinpic.com/aweme/100x100/aweme-avatar/never-use-avatar.jpeg'] },
    cover_url_v2: { url_list: ['http://insecure.example/cover.jpg', 'javascript:alert(1)', 'not a url', 'https://p9-sign.douyinpic.com/obj/v2-a.jpg', 'https://p9-sign.douyinpic.com/obj/v2-a.jpg'] },
    cover_url: { url_list: ['https://p26-sign.douyinpic.com/obj/v1-a.jpg', 'https://p9-sign.douyinpic.com/obj/v2-a.jpg', 'https://p5-ex-gddgtc-sign.douyinpic.com/obj/v1-b.jpg'] }
  };
  const urls = Array.from(api.collectCoverUrls(content));
  assert.deepEqual(urls, [
    'https://p9-sign.douyinpic.com/obj/v2-a.jpg',
    'https://p26-sign.douyinpic.com/obj/v1-a.jpg',
    'https://p5-ex-gddgtc-sign.douyinpic.com/obj/v1-b.jpg'
  ]);
  assert.ok(!urls.some((u) => u.includes('avatar')));

  const parsed = api.parseType8Fallback({ type: 8, content: JSON.stringify({ itemId: '7723903637449215282', cover_url: content.cover_url }) });
  assert.equal(parsed.itemId, '7723903637449215282');
  assert.equal(parsed.videoUrl, 'https://www.douyin.com/video/7723903637449215282');
  assert.deepEqual(Array.from(parsed.coverUrls), [
    'https://p26-sign.douyinpic.com/obj/v1-a.jpg',
    'https://p9-sign.douyinpic.com/obj/v2-a.jpg',
    'https://p5-ex-gddgtc-sign.douyinpic.com/obj/v1-b.jpg'
  ]);
  // content already parsed as an object is accepted as well
  assert.equal(api.parseType8Fallback({ type: 8, content: { itemId: '123456789', cover_url: 'https://p26-sign.douyinpic.com/obj/string-form.jpg' } }).coverUrls.length, 1);

  // Only type 8; valid digits-only itemId; must have a real embedded cover field (never the avatar thumb).
  assert.equal(api.parseType8Fallback({ type: 7, content: JSON.stringify(content) }), null);
  assert.equal(api.parseType8Fallback({ type: 168, content: JSON.stringify(content) }), null);
  assert.equal(api.parseType8Fallback({ type: 8, content: JSON.stringify({ itemId: '7723903637449215282', content_thumb: content.content_thumb }) }), null);
  assert.equal(api.parseType8Fallback({ type: 8, content: JSON.stringify({ itemId: '123abc', cover_url: content.cover_url }) }), null);
  assert.equal(api.parseType8Fallback({ type: 8, content: JSON.stringify({ itemId: '0', cover_url: content.cover_url }) }), null);
  assert.equal(api.parseType8Fallback(null), null);
});

test('28-im-video8-fallback: inserts one cover img, falls back on error in order, and retries only until the first successful candidate', () => {
  const { api, doc } = loadFallback((url) => url.includes('bad') ? 'error' : 'load');
  const raw = type8({
    content: {
      cover_url_v2: { url_list: ['https://p9-sign.douyinpic.com/obj/bad-1.jpg'] },
      cover_url: { url_list: ['https://p26-sign.douyinpic.com/obj/bad-2.jpg', 'https://p5-ex-gddgtc-sign.douyinpic.com/obj/good-1.jpg', 'https://p5-ex-gddgtc-sign.douyinpic.com/obj/good-2.jpg'] }
    }
  });
  const { cover } = makeCard(doc, raw);
  assert.equal(api.processContainer(cover, raw, true), true);
  const imgs = cover.querySelectorAll('img');
  assert.equal(imgs.length, 1);
  const img = imgs[0];
  assert.equal(img.src, 'https://p5-ex-gddgtc-sign.douyinpic.com/obj/good-1.jpg');
  assert.equal(img.parentNode, cover);
  assert.equal(img.getAttribute(ATTR), 'img');
  assert.equal(cover.getAttribute(ATTR), 'cover');
  assert.equal(img.style.width, '100%');
  assert.equal(img.style.height, '100%');
  assert.equal(img.style.objectFit, 'cover');
  assert.equal(img.style.display, 'block');
  assert.deepEqual(Array.from(img._attempts), [
    'https://p9-sign.douyinpic.com/obj/bad-1.jpg',
    'https://p26-sign.douyinpic.com/obj/bad-2.jpg',
    'https://p5-ex-gddgtc-sign.douyinpic.com/obj/good-1.jpg'
  ]);

  // Idempotent: re-scanning / React notifications never append a second fallback node.
  const createdBefore = doc.created.length;
  assert.equal(api.processContainer(cover, raw, true), false);
  assert.equal(api.processContainer(cover, raw, true), false);
  assert.equal(doc.created.length, createdBefore);
  assert.equal(cover.querySelectorAll('img').length, 1);
  assert.equal(cover.querySelectorAll('img')[0], img);

  // Virtualized node reuse for another type-8 message replaces our own img only.
  const rawB = type8({ raw: { serverId: '7723954679222863999' }, content: { itemId: '7723903637449215000', cover_url: { url_list: ['https://p9-sign.douyinpic.com/obj/good-b.jpg'] }, cover_url_v2: null } });
  cover['__reactFiber$dwdtest'] = { memoizedProps: { message: rawB }, return: null };
  assert.equal(api.processContainer(cover, rawB, true), true);
  assert.equal(cover.querySelectorAll('img').length, 1);
  assert.equal(cover.querySelectorAll('img')[0].src, 'https://p9-sign.douyinpic.com/obj/good-b.jpg');
  assert.equal(cover.querySelectorAll('img')[0].parentNode, cover);
});

test('28-im-video8-fallback: all candidate errors remove img and marker, and the same failed node is not retried in a loop', () => {
  const { api, doc } = loadFallback(() => 'error');
  const raw = type8({ content: { cover_url: { url_list: ['https://p9-sign.douyinpic.com/obj/bad-1.jpg', 'https://p26-sign.douyinpic.com/obj/bad-2.jpg'] }, cover_url_v2: null } });
  const { cover } = makeCard(doc, raw);
  assert.equal(api.processContainer(cover, raw, true), false);
  assert.equal(doc.created.length, 1);
  assert.equal(doc.created[0]._attempts.length, 2);
  assert.equal(cover.children.length, 0);
  assert.equal(cover.getAttribute(ATTR), null);
  assert.equal(doc.created[0].parentNode, null);
  assert.equal(doc.created[0].onerror, null);
  // Negative cache is keyed by WeakMap only: a mutation storm must not keep creating doomed <img> nodes.
  assert.equal(api.processContainer(cover, raw, true), false);
  assert.equal(api.processContainer(cover, raw, true), false);
  assert.equal(doc.created.length, 1);
  assert.equal(cover.children.length, 0);
  assert.equal(cover.getAttribute(ATTR), null);
});

test('28-im-video8-fallback: scanCards reads React Fiber, handles type 7/168 and native covers without touching them, and yields when native cover returns', () => {
  const { api, doc } = loadFallback(() => 'load');
  const raw8 = type8();
  const good = makeCard(doc, raw8);
  const raw7 = type8({ raw: { serverId: '7723928803577022011', type: 7 } });
  const textCard = makeCard(doc, raw7);
  const raw168 = type8({ raw: { serverId: '7723928803577029999', type: 168 } });
  const card168 = makeCard(doc, raw168);
  const rawNativeImg = type8({ raw: { serverId: '7723928803577028888' }, content: { itemId: '7723903637449215888' } });
  const nativeImgCard = makeCard(doc, rawNativeImg, { nativeImg: true });
  const rawNativeBg = type8({ raw: { serverId: '7723928803577027777' }, content: { itemId: '7723903637449215777' } });
  const nativeBgCard = makeCard(doc, rawNativeBg, { nativeBg: true });

  assert.equal(api.scanCards(), 1);
  assert.equal(good.cover.querySelectorAll('img').length, 1);
  assert.equal(good.cover.querySelectorAll('img')[0].src, 'https://p5-ex-gddgtc-sign.douyinpic.com/obj/tos-cn-i-dy/good-cover.jpg?x-signature=abc');
  for (const card of [textCard, card168]) {
    assert.equal(card.cover.children.length, 0);
    assert.equal(card.cover.getAttribute(ATTR), null);
  }
  assert.equal(textCard.cover.querySelectorAll('img').length, 0);
  for (const card of [nativeImgCard, nativeBgCard]) {
    assert.equal(card.cover.getAttribute(ATTR), null);
    assert.equal(card.cover.querySelectorAll('img[data-dwd-video-fallback="img"]').length, 0);
  }
  const nativeImg = nativeImgCard.cover.children[0];
  assert.equal(nativeImg.getAttribute('data-native-cover'), '1');
  assert.equal(nativeBgCard.cover.children.length, 0);

  // Native hydration recovers: a real (unmarked) img appears next to our fallback. Next scan must remove only ours and yield.
  const fallbackImg = good.cover.querySelectorAll('img')[0];
  const native = doc.createElement('img');
  native.setAttribute('data-native-cover', '1');
  good.cover.appendChild(native);
  assert.equal(api.scanCards(), 0);
  const remaining = good.cover.querySelectorAll('img');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0], native);
  assert.equal(good.cover.getAttribute(ATTR), null);
  assert.equal(fallbackImg.parentNode, null);
  assert.equal(doc.created.filter((i) => i.getAttribute(ATTR) === 'img' && i.parentNode === good.cover).length, 0);
});

test('28-im-video8-fallback: capture click opens the standard video URL only for an actively marked degraded type-8 card', () => {
  const { api, doc, opened } = loadFallback(() => 'load');
  const raw = type8();
  const { cover, card, play } = makeCard(doc, raw);
  const ev = () => ({ button: 0, target: play, defaultPrevented: false, stopped: false, immediate: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.immediate = true; } });

  // Before fallback: not marked, so the handler does nothing.
  const untouched = ev();
  api.onClickCapture(untouched);
  assert.equal(opened.length, 0);
  assert.equal(untouched.defaultPrevented, false);

  assert.equal(api.processContainer(cover, raw, true), true);
  const blocked = ev();
  api.onClickCapture(blocked);
  assert.deepEqual(opened, [['https://www.douyin.com/video/7723903637449215282', '_blank', 'noopener']]);
  assert.equal(blocked.defaultPrevented, true);
  assert.equal(blocked.stopped, true);
  assert.equal(blocked.immediate, true);
  assert.equal(blocked.target, play);

  // After native cover recovers and cleanup has run, interception is off again.
  const native = doc.createElement('img');
  native.setAttribute('data-native-cover', '1');
  cover.appendChild(native);
  assert.equal(api.processContainer(cover, raw, true), false);
  assert.equal(cover.getAttribute(ATTR), null);
  const afterRecovery = ev();
  api.onClickCapture(afterRecovery);
  assert.equal(opened.length, 1);
  assert.equal(afterRecovery.defaultPrevented, false);
});

test('28-im-video8-fallback: capture click ignores inner <button>/<a> controls inside card', () => {
  const { api, doc, opened } = loadFallback(() => 'load');
  const raw = type8();
  const { cover, card } = makeCard(doc, raw);
  const innerBtn = doc.createElement('button');
  const innerLink = doc.createElement('a');
  card.appendChild(innerBtn);
  card.appendChild(innerLink);
  assert.equal(api.processContainer(cover, raw, true), true);

  for (const target of [innerBtn, innerLink]) {
    const e = { button: 0, target, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
    api.onClickCapture(e);
    assert.equal(e.defaultPrevented, false);
    assert.equal(opened.length, 0);
  }
});
