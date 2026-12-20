// SPDX-License-Identifier: MIT
// Read-only VM harness for the built userscript. It extracts real methods/classes
// from app/userscripts/10-frequenk-enhancer.user.js and runs them with Node's
// built-in vm module. No npm packages and no network access are required.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function createFakeClock(start = 0) {
  let now = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    advance(ms) {
      now += ms;
    },
    setTimeout(fn, delay = 0, ...args) {
      const id = nextId++;
      timers.set(id, { fn, args, due: now + Number(delay || 0), interval: 0 });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setInterval(fn, delay = 0, ...args) {
      const id = nextId++;
      timers.set(id, { fn, args, due: now + Number(delay || 0), interval: Number(delay || 0) });
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
    pendingCount() {
      return timers.size;
    },
    pendingIds() {
      return [...timers.keys()];
    },
  };
}

export function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial).map(([key, value]) => [key, String(value)]));
  return {
    get length() {
      return data.size;
    },
    key(index) {
      return [...data.keys()][index] ?? null;
    },
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(String(key), String(value));
    },
    removeItem(key) {
      data.delete(String(key));
    },
    clear() {
      data.clear();
    },
    dump() {
      return Object.fromEntries(data.entries());
    },
  };
}

export function createSandbox(extra = {}) {
  const clock = extra.clock || createFakeClock();
  const storage = extra.storage || createMemoryStorage(extra.storageSeed || {});
  const logs = [];
  const document = extra.document || {
    visibilityState: 'visible',
    hidden: false,
    body: null,
    head: { appendChild() {} },
    createElement() {
      return {
        style: {},
        textContent: '',
        innerHTML: '',
        appendChild() {},
        remove() {},
        addEventListener() {},
      };
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
  };
  const sandbox = {
    console: {
      log(...args) {
        logs.push(['log', args.map(String).join(' ')]);
      },
      error(...args) {
        logs.push(['error', args.map(String).join(' ')]);
      },
      warn(...args) {
        logs.push(['warn', args.map(String).join(' ')]);
      },
    },
    window: {
      innerWidth: 1280,
      innerHeight: 900,
      location: { hostname: 'www.douyin.com', pathname: '/', href: 'https://www.douyin.com/' },
      addEventListener() {},
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    },
    document,
    localStorage: storage,
    performance: { now: clock.now },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Response,
    Request,
    Headers,
    AbortController,
    AbortSignal,
    crypto,
    ...extra.globals,
  };
  sandbox.window.localStorage = storage;
  sandbox.window.performance = sandbox.performance;
  sandbox.window.document = document;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  return { sandbox, clock, storage, logs, document };
}

export function loadUserscript(userscriptPath) {
  const source = fs.readFileSync(userscriptPath, 'utf8');
  const stat = fs.statSync(userscriptPath);
  const sha256 = crypto.createHash('sha256').update(source, 'utf8').digest('hex');
  const lines = source.split(/\r?\n/);

  function findLineIndex(pattern, from = 0, to = lines.length) {
    const regex = pattern instanceof RegExp ? pattern : new RegExp(pattern);
    for (let i = from; i < to; i += 1) {
      if (regex.test(lines[i])) return i;
    }
    return -1;
  }

  function sliceWithRange(start, end) {
    return {
      code: lines.slice(start, end + 1).join('\n'),
      startLine: start + 1,
      endLine: end + 1,
    };
  }

  function extractClassBlock(className) {
    const start = findLineIndex(new RegExp(`^  var ${escapeRegExp(className)} = class \\{$`));
    if (start < 0) throw new Error(`Class not found: ${className}`);
    const end = findLineIndex(/^  \};\s*$/, start + 1);
    if (end < 0) throw new Error(`Class end not found: ${className}`);
    return sliceWithRange(start, end);
  }

  function extractMethod(className, methodName) {
    const cls = extractClassBlock(className);
    const startAbs = findLineIndex(
      new RegExp(`^    (?:async\\s+)?${escapeRegExp(methodName)}\\s*\\(`),
      cls.startLine - 1,
      cls.endLine,
    );
    if (startAbs < 0) throw new Error(`Method not found: ${className}.${methodName}`);
    const endAbs = findLineIndex(/^    \}\s*;?\s*$/, startAbs + 1, cls.endLine);
    if (endAbs < 0) throw new Error(`Method end not found: ${className}.${methodName}`);
    return sliceWithRange(startAbs, endAbs);
  }

  function extractFunction(functionName) {
    const start = findLineIndex(
      new RegExp(`^  (?:async\\s+)?function\\s+${escapeRegExp(functionName)}\\s*\\(`),
    );
    if (start < 0) throw new Error(`Function not found: ${functionName}`);
    const end = findLineIndex(/^  \}\s*$/, start + 1);
    if (end < 0) throw new Error(`Function end not found: ${functionName}`);
    return sliceWithRange(start, end);
  }

  function extractVar(varName) {
    const start = findLineIndex(new RegExp(`^  var ${escapeRegExp(varName)} = `));
    if (start < 0) throw new Error(`Top-level variable not found: ${varName}`);
    if (/;\s*$/.test(lines[start])) return sliceWithRange(start, start);
    const end = findLineIndex(/^  (?:\};|\];|\}\);)\s*$/, start + 1);
    if (end < 0) throw new Error(`Top-level variable end not found: ${varName}`);
    return sliceWithRange(start, end);
  }

  function hasMethod(className, methodName) {
    try {
      extractMethod(className, methodName);
      return true;
    } catch {
      return false;
    }
  }

  function hasFunction(functionName) {
    try {
      extractFunction(functionName);
      return true;
    } catch {
      return false;
    }
  }

  return {
    path: userscriptPath,
    source,
    lines,
    sha256,
    size: Buffer.byteLength(source, 'utf8'),
    mtime: stat.mtime.toISOString(),
    extractClassBlock,
    extractMethod,
    extractFunction,
    extractVar,
    hasMethod,
    hasFunction,
  };
}

export function evalVarDeclaration(userscript, sandbox, varName, filename = 'userscript-var.js') {
  const block = userscript.extractVar(varName);
  const value = vm.runInContext(`(function(){\n${block.code}\nreturn ${varName};\n})()`, sandbox, {
    filename: `${filename}:${varName}@${block.startLine}`,
  });
  sandbox[varName] = value;
  return value;
}

export function evalFunction(userscript, sandbox, functionName, filename = 'userscript-function.js') {
  const block = userscript.extractFunction(functionName);
  return vm.runInContext(`(function(){\n${block.code}\nreturn ${functionName};\n})()`, sandbox, {
    filename: `${filename}:${functionName}@${block.startLine}`,
  });
}

export function evalClass(userscript, sandbox, className, filename = 'userscript-class.js') {
  const block = userscript.extractClassBlock(className);
  return vm.runInContext(`(function(){\n${block.code}\nreturn ${className};\n})()`, sandbox, {
    filename: `${filename}:${className}@${block.startLine}`,
  });
}

export function buildClassFromMethods(sandbox, methods, className = 'ExtractedMethods') {
  const code = `(function(){\nreturn class ${className} {\n${methods.map((m) => m.code).join('\n')}\n};\n})()`;
  return vm.runInContext(code, sandbox, {
    filename: `extracted-methods-${methods.map((m) => m.startLine).join('-')}.js`,
  });
}

export function makeElement({ text = '', media = [], links = [], visible = true, attrs = {} } = {}) {
  const element = {
    innerText: text,
    textContent: text,
    currentSrc: '',
    src: '',
    _media: media,
    _links: links,
    _attrs: attrs,
    disabled: false,
    querySelectorAll(selector) {
      if (selector === 'img,video') return this._media;
      if (selector === 'a[href]') return this._links;
      return [];
    },
    querySelector() {
      return null;
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
    },
    closest() {
      return null;
    },
    contains() {
      return false;
    },
    getBoundingClientRect() {
      if (!this.visible) return { width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 };
      return { width: 320, height: 480, top: 10, left: 10, bottom: 490, right: 330 };
    },
    visible,
  };
  return element;
}

export function createStatsTracker() {
  const increments = [];
  return {
    increments,
    inc(field, delta = 1) {
      increments.push({ field, delta });
    },
    count(field) {
      return increments
        .filter((entry) => entry.field === field)
        .reduce((sum, entry) => sum + entry.delta, 0);
    },
    maybeRollOver() {
      return Promise.resolve();
    },
  };
}

export function createNotificationManager() {
  const messages = [];
  return {
    messages,
    showMessage(message, duration = 2000) {
      messages.push({ message, duration });
    },
  };
}

export function createLiveSkipEnv(userscript, options = {}) {
  const { sandbox, clock, logs, document } = createSandbox({ clock: options.clock });
  evalVarDeclaration(userscript, sandbox, 'SELECTORS');
  for (const helper of ['isElementInViewport', 'isElementSubstantiallyInViewport', 'getBestVisibleElement', 'getVideoIdentity', 'hasPlayableVideoSignal', 'hasGalleryImages']) {
    if (userscript.hasFunction(helper)) {
      const fn = evalFunction(userscript, sandbox, helper);
      sandbox[helper] = fn;
    }
  }
  const methodNames = ['liveSkipSignature', 'resetLiveSkip', 'handleLiveSkip', 'mainLoop'];
  for (const optional of ['findVisibleLiveContainer', 'resetLiveAdSkip', 'handleLiveAd']) {
    if (userscript.hasMethod('DouyinEnhancer', optional)) methodNames.push(optional);
  }
  const methods = methodNames.map((name) => userscript.extractMethod('DouyinEnhancer', name));
  const ExtractedEnhancer = buildClassFromMethods(sandbox, methods, 'ExtractedDouyinEnhancer');
  const obj = new ExtractedEnhancer();
  obj.statsTracker = createStatsTracker();
  obj.notificationManager = createNotificationManager();
  obj.isCurrentlySkipping = false;
  obj.currentLiveContainer = null;
  obj.lastVideoUrl = '';
  obj.liveSkip = { container: null, signature: '', attempts: 0, pending: false, actionAt: 0, stalled: false };
  obj.liveAdSkip = { container: null, signature: '', attempts: 0, pending: false, actionAt: 0, stalled: false, counted: false };
  const skipLiveCalls = [];
  const skipAdCalls = [];
  let modeSource = options.mode ?? 'click';
  let adModeSource = options.adMode ?? 'click';
  obj.videoController = {
    skipLive(reason, quiet = false) {
      skipLiveCalls.push({ reason, quiet, at: clock.now() });
      return typeof modeSource === 'function' ? modeSource(skipLiveCalls.length, reason, quiet) : modeSource;
    },
    skipAdCard(reason, quiet = false) {
      skipAdCalls.push({ reason, quiet, at: clock.now() });
      return typeof adModeSource === 'function' ? adModeSource(skipAdCalls.length, reason, quiet) : adModeSource;
    },
  };
  const keyState = {
    skipLive: options.skipLiveEnabled ?? true,
    skipAd: options.skipAdEnabled ?? true,
  };
  obj.config = {
    isEnabled(key) {
      if (key in keyState) return !!keyState[key];
      return false;
    },
    get(key) {
      if (key === 'blockKeywords') return {};
      if (key === 'speedMode') return {};
      if (key === 'aiPreference') return {};
      return {};
    },
  };
  obj.strategies = {
    adChecks: 0,
    checkAd() {
      this.adChecks += 1;
      return false;
    },
  };
  obj.uiManager = { insertButtons() {} };
  obj.shouldSkipCurrentPage = () => false;
  obj.trackWatchTime = () => {};
  obj.seenVideoUrls = new Set();
  obj.videoStartTime = 0;
  obj.lastTickTime = 0;
  obj.currentSpeedMode = 'fixed';
  obj.currentSpeedDuration = 6;
  obj.aiDetector = { stopChecking: false, hasSkipped: false };

  // A live card with one visible "进入直播间" span. mainLoop finds the innermost
  // text element, walks to the card, and hands that card to handleLiveSkip.
  const liveSpan = makeElement({ text: '进入直播间', visible: true });
  const liveCard = makeElement({ text: '主播 进入直播间 123', visible: true });
  if (options.liveAd) {
    liveCard._adIndicator = options.adIndicator ?? makeElement({ text: 'ad' });
  }
  const originalCardQuerySelector = liveCard.querySelector.bind(liveCard);
  liveCard.querySelector = (selector) => {
    if (liveCard._adIndicator && selector.includes('30 16')) return liveCard._adIndicator;
    return originalCardQuerySelector(selector);
  };
  const liveElements = options.liveElements ?? [liveSpan];
  const originalCardQuerySelectorAll = liveCard.querySelectorAll.bind(liveCard);
  liveCard.querySelectorAll = (selector) => {
    if (selector === 'div,span') {
      return liveElements.filter((el) => el.closest && el.closest("[data-e2e='feed-live']") === liveCard);
    }
    return originalCardQuerySelectorAll(selector);
  };
  liveSpan.closest = (selector) => (selector === "[data-e2e='feed-live']" ? liveCard : null);
  const liveCardList = options.liveCardElements ?? [liveCard];
  document.querySelectorAll = (selector) => {
    if (selector === 'div,span') return liveElements;
    if (selector === "[data-e2e='feed-live']") return liveCardList;
    return [];
  };
  return {
    obj,
    liveSpan,
    liveCard,
    liveCardList,
    skipLiveCalls,
    skipAdCalls,
    sandbox,
    clock,
    logs,
    document,
    keyState,
    setMode(nextMode) {
      modeSource = nextMode;
    },
    setAdMode(nextMode) {
      adModeSource = nextMode;
    },
  };
}
