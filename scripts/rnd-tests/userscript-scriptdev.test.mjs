// SPDX-License-Identifier: MIT
// Covers script-dev additions: live-ad priority/lease isolation, conservative
// live-container detection union, and confirmed quality switching with fallback.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildClassFromMethods,
  createLiveSkipEnv,
  createMemoryStorage,
  createNotificationManager,
  createSandbox,
  createStatsTracker,
  evalClass,
  evalFunction,
  evalVarDeclaration,
  loadUserscript,
  makeElement,
} from './userscript-harness.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '..', '..');
const userscriptPath = path.join(repoRoot, 'app', 'userscripts', '10-frequenk-enhancer.user.js');
const U = loadUserscript(userscriptPath);

const requireMethod = (className, methodName) => {
  assert.equal(U.hasMethod(className, methodName), true, `missing ${className}.${methodName}`);
};

test('script-dev: live ad takes priority, retries at most 3 times, and never pollutes liveSkip stats', () => {
  requireMethod('DouyinEnhancer', 'handleLiveAd');
  requireMethod('DouyinEnhancer', 'resetLiveAdSkip');
  const env = createLiveSkipEnv(U, { liveAd: true, mode: 'click', adMode: 'click' });
  const { obj, clock } = env;
  // A normal live-skip lease was pending just before the ad marker appeared.
  obj.liveSkip = {
    container: env.liveCard,
    signature: obj.liveSkipSignature(env.liveCard),
    attempts: 1,
    pending: true,
    actionAt: 10,
    stalled: false,
  };
  clock.advance(500);

  obj.mainLoop();
  assert.equal(env.skipAdCalls.length, 1);
  assert.equal(env.skipAdCalls[0].quiet, false);
  assert.equal(env.skipLiveCalls.length, 0, 'ad branch must run before handleLiveSkip');
  assert.equal(obj.statsTracker.count('skipAdCount'), 1);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0, 'pending live lease is discarded, not counted');
  assert.equal(obj.liveSkip.pending, false);
  assert.equal(obj.liveAdSkip.pending, true);
  assert.equal(obj.liveAdSkip.attempts, 1);
  assert.equal(obj.liveAdSkip.counted, true);
  assert.equal(obj.isCurrentlySkipping, true);

  clock.advance(300);
  obj.mainLoop();
  assert.equal(env.skipAdCalls.length, 1, 'same ad card inside 1s lease is not clicked again');
  assert.equal(obj.statsTracker.count('skipAdCount'), 1);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);

  clock.advance(800);
  obj.mainLoop();
  assert.equal(env.skipAdCalls.length, 2);
  assert.equal(env.skipAdCalls[1].quiet, true);
  assert.equal(obj.liveAdSkip.attempts, 2);
  assert.equal(obj.statsTracker.count('skipAdCount'), 1, 'retry does not double-count the same ad');

  clock.advance(1100);
  obj.mainLoop();
  assert.equal(env.skipAdCalls.length, 3);
  assert.equal(obj.liveAdSkip.attempts, 3);
  assert.equal(obj.liveAdSkip.pending, true);

  clock.advance(1100);
  obj.mainLoop();
  assert.equal(env.skipAdCalls.length, 3, 'bounded ad retry budget');
  assert.equal(obj.liveAdSkip.stalled, true);
  assert.equal(obj.liveAdSkip.pending, false);
  assert.equal(
    obj.notificationManager.messages.filter((entry) => entry.message.includes('跳过广告直播失败')).length,
    1,
  );
  assert.equal(obj.statsTracker.count('skipAdCount'), 1);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);
  assert.equal(env.skipLiveCalls.length, 0);

  clock.advance(10000);
  obj.mainLoop();
  assert.equal(env.skipAdCalls.length, 3);
  assert.equal(env.skipLiveCalls.length, 0);
});

test('script-dev: with skipAd disabled a live card still follows the normal liveSkip path', () => {
  requireMethod('DouyinEnhancer', 'handleLiveAd');
  const env = createLiveSkipEnv(U, { liveAd: true, skipAdEnabled: false, skipLiveEnabled: true, mode: 'click' });
  env.obj.mainLoop();
  assert.equal(env.skipAdCalls.length, 0);
  assert.equal(env.skipLiveCalls.length, 1);
  assert.equal(env.obj.statsTracker.count('skipAdCount'), 0);
  assert.equal(env.obj.statsTracker.count('skipLiveCount'), 0);
  assert.equal(env.obj.liveSkip.pending, true);
  assert.equal(env.obj.isCurrentlySkipping, false);
});

test('script-dev: skipAdCard prefers a visible enabled native next button and falls back to ArrowDown', () => {
  requireMethod('VideoController', 'skipAdCard');
  const { sandbox, document } = createSandbox();
  evalVarDeclaration(U, sandbox, 'SELECTORS');
  sandbox.isElementInViewport = evalFunction(U, sandbox, 'isElementInViewport');
  const notifications = [];
  const keys = [];
  class FakeKeyboardEvent {
    constructor(type, init) {
      this.type = type;
      Object.assign(this, init);
    }
  }
  sandbox.KeyboardEvent = FakeKeyboardEvent;
  document.body = {
    dispatchEvent(event) {
      keys.push(event);
      return true;
    },
  };
  const methods = ['skipAdCard', 'sendKeyEvent', 'clearSkipCheck'].map((name) =>
    U.extractMethod('VideoController', name),
  );
  const Controller = buildClassFromMethods(sandbox, methods, 'ExtractedAdController');
  const controller = new Controller();
  controller.notificationManager = { showMessage: (message) => notifications.push(message) };
  let clicked = 0;
  let buttons = [];
  document.querySelectorAll = (selector) => (selector === "[data-e2e='video-switch-next-arrow']" ? buttons : []);
  const visibleButton = (overrides = {}) => ({
    disabled: false,
    _attrs: { 'aria-disabled': 'false' },
    click() {
      clicked += 1;
    },
    getAttribute(name) {
      return this._attrs[name] ?? null;
    },
    getBoundingClientRect() {
      return { width: 40, height: 40, top: 10, left: 10, bottom: 50, right: 50 };
    },
    ...overrides,
  });

  buttons = [visibleButton()];
  assert.equal(controller.skipAdCard('⏭️ 自动跳过: 广告直播间', false), 'click');
  assert.equal(clicked, 1);
  assert.equal(keys.length, 0);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0], /广告直播间/);
  assert.equal(controller.skipAdCard('⏭️ 自动跳过: 广告直播间', true), 'click');
  assert.equal(notifications.length, 1, 'quiet retries do not toast again');
  assert.equal(clicked, 2);

  buttons = [visibleButton({ disabled: true })];
  assert.equal(controller.skipAdCard('广告', true), 'keydown');
  assert.equal(clicked, 2);
  assert.equal(keys.at(-1).key, 'ArrowDown');
  assert.equal(keys.at(-1).keyCode, 40);

  buttons = [visibleButton({ _attrs: { 'aria-disabled': 'true' } })];
  assert.equal(controller.skipAdCard('广告', true), 'keydown');
  assert.equal(clicked, 2);

  const hidden = visibleButton();
  hidden.getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 });
  buttons = [hidden, visibleButton()];
  assert.equal(controller.skipAdCard('广告', true), 'click');
  assert.equal(clicked, 3);
});

function createDetectionEnv() {
  const { sandbox, document } = createSandbox();
  evalVarDeclaration(U, sandbox, 'SELECTORS');
  for (const helper of ['isElementInViewport', 'isElementSubstantiallyInViewport', 'getBestVisibleElement']) {
    sandbox[helper] = evalFunction(U, sandbox, helper);
  }
  const ExtractedEnhancer = buildClassFromMethods(
    sandbox,
    [U.extractMethod('DouyinEnhancer', 'findVisibleLiveContainer')],
    'ExtractedLiveDetection',
  );
  const enhancer = new ExtractedEnhancer();
  return { enhancer, document };
}

function cardWithRect({ visible = true, top = 20, marker = null, matchesMarker = false, hint = false } = {}) {
  const rect = visible
    ? { width: 320, height: 480, top, left: 10, right: 330, bottom: top + 480 }
    : { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
  return {
    textContent: hint ? '主播 进入直播间' : '普通直播预告卡',
    innerText: hint ? '主播 进入直播间' : '普通直播预告卡',
    getBoundingClientRect: () => rect,
    matches: (selector) => matchesMarker && selector.includes('live-icon'),
    querySelector: (selector) => (marker && selector.includes('live-icon') ? marker : null),
    querySelectorAll: () => [],
  };
}

test('script-dev: live-container detection keeps the legacy path and unions only visible marked feed-live cards', () => {
  requireMethod('DouyinEnhancer', 'findVisibleLiveContainer');
  const { enhancer, document } = createDetectionEnv();
  const mainCard = cardWithRect({ visible: true, top: 20, hint: false, marker: null });
  const mainSpan = makeElement({ text: '进入直播间', visible: true });
  mainSpan.closest = (selector) => (selector === "[data-e2e='feed-live']" ? mainCard : null);
  let spans = [mainSpan];
  let cards = [];
  document.querySelectorAll = (selector) => (selector === 'div,span' ? spans : cards);

  assert.strictEqual(enhancer.findVisibleLiveContainer(), mainCard, 'legacy text+closest path remains');

  // Fallback-only card with a live icon; visible unmarked card is excluded,
  // hidden marked card is excluded, and a visible card with entry hint is included.
  spans = [];
  const marker = makeElement({ text: 'live icon', visible: true });
  const unmarked = cardWithRect({ visible: true, top: 1, marker: null, hint: false });
  const hiddenMarked = cardWithRect({ visible: false, top: 0, marker, hint: true });
  const hintCard = cardWithRect({ visible: true, top: 25, hint: true });
  const iconCard = cardWithRect({ visible: true, top: 10, marker });
  cards = [unmarked, hiddenMarked, hintCard, iconCard];
  assert.strictEqual(
    enhancer.findVisibleLiveContainer(),
    iconCard,
    'marked visible card is found and closest to viewport top wins',
  );

  const matchSelfCard = cardWithRect({ visible: true, top: 30, marker: null, matchesMarker: true, hint: false });
  cards = [unmarked, matchSelfCard];
  assert.strictEqual(enhancer.findVisibleLiveContainer(), matchSelfCard, 'card.matches(marker) union branch');

  const hintOnlyCard = cardWithRect({ visible: true, top: 35, marker: null, hint: true });
  cards = [unmarked, hiddenMarked, hintOnlyCard];
  assert.strictEqual(enhancer.findVisibleLiveContainer(), hintOnlyCard, 'visible feed-live entry hint branch');

  cards = [unmarked, hiddenMarked];
  assert.equal(enhancer.findVisibleLiveContainer(), null, 'no arbitrary visible feed-live card without a marker/hint');
});

function createQualityScene(options = {}) {
  const {
    autoHighRes = true,
    onlyResolution = false,
    targetResolution = '4K',
    labels = ['4K', '2K', '1080P', '720P'],
    initialSelected = '1080P',
    initialVideoSrc = 'old-1080.mp4',
    videoKey = 'vid-1',
    effectiveClick = true,
  } = options;
  const { sandbox, clock, logs } = createSandbox();
  evalVarDeclaration(U, sandbox, 'SELECTORS');
  for (const helper of ['isElementInViewport', 'isElementSubstantiallyInViewport', 'getBestVisibleElement', 'getVideoIdentity']) {
    sandbox[helper] = evalFunction(U, sandbox, helper);
  }
  const qualityConstants = [
    ...new Set(
      [...U.source.matchAll(/^  var (QUALITY_[A-Z0-9_]+) = /gm)].map((match) => match[1]),
    ),
  ];
  for (const constant of qualityConstants) {
    evalVarDeclaration(U, sandbox, constant);
  }
  const SELECTORS = sandbox.SELECTORS;
  const VideoDetectionStrategies = evalClass(U, sandbox, 'VideoDetectionStrategies');
  const config = {
    state: { autoHighRes, onlyResolution, targetResolution },
    setEnabledCalls: [],
    isEnabled(key) {
      if (key === 'autoHighRes') return this.state.autoHighRes;
      if (key === 'onlyResolution') return this.state.onlyResolution;
      return false;
    },
    get(key) {
      if (key === 'onlyResolution') return { resolution: this.state.targetResolution };
      if (key === 'aiPreference') return {};
      if (key === 'speedMode') return {};
      return {};
    },
    setEnabled(key, value) {
      this.state[key] = value;
      this.setEnabledCalls.push({ key, value });
    },
  };
  const skipCalls = [];
  const videoController = {
    skip(reason) {
      skipCalls.push(reason);
    },
  };
  const notificationManager = createNotificationManager();
  const statsTracker = createStatsTracker();
  const uiUpdates = [];
  sandbox.UIManager = {
    updateToggleButtons(id, value) {
      uiUpdates.push({ id, value });
    },
  };

  function makeVideoElement(src) {
    const listeners = new Map();
    const video = {
      currentSrc: src,
      src,
      error: null,
      pauseCalls: 0,
      loadCalls: 0,
      pause() {
        this.pauseCalls += 1;
      },
      load() {
        this.loadCalls += 1;
      },
      removeAttribute(name) {
        if (name === 'src') {
          this.src = '';
          this.currentSrc = '';
        }
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      listenerCount(type) {
        return listeners.get(type)?.size || 0;
      },
      setSource(nextSrc) {
        this.currentSrc = nextSrc;
        this.src = nextSrc;
        this.error = null;
      },
      emitError(code) {
        this.error = { code };
        for (const fn of [...(listeners.get('error') || [])]) fn({ target: this });
      },
    };
    return video;
  }

  let generation = 0;
  let lastClicked = null;
  let videoEl = makeVideoElement(initialVideoSrc);
  const container = {
    attrs: { 'data-e2e-vid': videoKey },
    getAttribute(name) {
      return this.attrs[name] ?? null;
    },
    setVideoKey(nextKey) {
      this.attrs['data-e2e-vid'] = nextKey;
    },
    querySelector(selector) {
      if (selector === SELECTORS.videoElement) return videoEl;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === SELECTORS.resolutionOptions) return optionElements;
      return [];
    },
  };
  const clicks = [];
  const optionElements = labels.map((label) => {
    let selected = label === initialSelected;
    const option = {
      textContent: label,
      classList: {
        contains(token) {
          return token === 'selected' && selected;
        },
      },
      setSelected(value) {
        selected = value;
      },
      click() {
        clicks.push(label);
        lastClicked = label;
        if (options.effectiveClick === false) return;
        for (const other of optionElements) other.setSelected(other === option);
        const nextSource = `${label.toLowerCase().replace(/\s+/g, '-')}-gen${++generation}.mp4`;
        if (options.replaceOnClick) {
          videoEl = makeVideoElement(nextSource);
        } else {
          videoEl.setSource(nextSource);
        }
      },
    };
    return option;
  });
  const strategies = new VideoDetectionStrategies(config, videoController, notificationManager, statsTracker);
  const scene = {
    sandbox,
    clock,
    logs,
    SELECTORS,
    config,
    videoController,
    notificationManager,
    statsTracker,
    strategies,
    container,
    clicks,
    skipCalls,
    uiUpdates,
    get state() {
      return strategies.resolutionState;
    },
    get videoEl() {
      return videoEl;
    },
    get lastClicked() {
      return lastClicked;
    },
    currentOptions() {
      return optionElements;
    },
    select(label) {
      for (const other of optionElements) other.setSelected(other.textContent === label);
    },
    replaceVideo(nextSrc) {
      videoEl = makeVideoElement(nextSrc);
      return videoEl;
    },
    tick(advanceMs = 0) {
      if (advanceMs) clock.advance(advanceMs);
      return strategies.checkResolution(container);
    },
  };
  return scene;
}

test('script-dev quality: switch is confirmed only after a real media source appears and stays stable', () => {
  requireMethod('VideoDetectionStrategies', 'checkResolution');
  const scene = createQualityScene({ autoHighRes: true, initialSelected: '1080P', initialVideoSrc: 'old-1080.mp4' });
  assert.equal(scene.tick(0), true);
  assert.deepEqual(scene.clicks, ['4K']);
  assert.equal(scene.state.phase, 'probing');
  assert.equal(scene.state.targetLabel, '4K');
  assert.equal(scene.state.attempts, 1);
  assert.equal(scene.state.armed, false);
  assert.equal(scene.videoEl.currentSrc, '4k-gen1.mp4');
  assert.equal(scene.videoEl.pauseCalls, 1, 'old media released before native click');
  assert.equal(scene.videoEl.loadCalls, 1);
  assert.equal(scene.config.state.autoHighRes, true, 'click alone must not disable autoHighRes');
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已确认')), false);

  scene.tick(100);
  assert.equal(scene.state.phase, 'verifying', 'source baseline arms verification but does not lock yet');
  assert.equal(scene.state.armed, true);
  assert.equal(scene.state.lastSource, '4k-gen1.mp4');
  assert.equal(Number.isFinite(scene.state.verifyingAt) && scene.state.verifyingAt > 0, true);
  assert.equal(scene.config.state.autoHighRes, true);
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已确认')), false);
  assert.deepEqual(scene.clicks, ['4K']);

  scene.tick(100);
  assert.equal(scene.state.phase, 'verifying');
  assert.equal(scene.config.state.autoHighRes, true, '250ms confirm window has not elapsed yet');
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已确认')), false);

  scene.tick(200);
  assert.equal(scene.state.phase, 'locked');
  assert.equal(scene.state.targetLabel, '4K');
  assert.equal(scene.config.state.autoHighRes, false);
  assert.deepEqual(scene.config.setEnabledCalls, [{ key: 'autoHighRes', value: false }]);
  assert.equal(scene.uiUpdates.length, 1);
  assert.deepEqual(scene.uiUpdates[0], { id: 'auto-high-resolution-button', value: false });
  assert.equal(
    scene.notificationManager.messages.filter((entry) => entry.message.includes('已确认 4K 档位生效')).length,
    1,
  );
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已锁定4K')), true);
  assert.equal(scene.state.autoSessionActive, true);
  assert.deepEqual(scene.clicks, ['4K'], 'confirmation tick never re-clicks');

  scene.tick(5000);
  assert.equal(scene.state.phase, 'locked');
  assert.deepEqual(scene.clicks, ['4K']);
  assert.equal(scene.config.state.autoHighRes, false);
});

test('script-dev quality: an already-selected target also waits for stable source before 4K auto-off', () => {
  const scene = createQualityScene({ autoHighRes: true, initialSelected: '4K', initialVideoSrc: '4k-existing.mp4' });
  assert.equal(scene.tick(0), true);
  assert.deepEqual(scene.clicks, [], 'no click when target is already selected');
  assert.equal(scene.state.phase, 'verifying');
  assert.equal(scene.config.state.autoHighRes, true);
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已确认')), false);

  scene.tick(100);
  assert.equal(scene.state.phase, 'verifying');
  assert.equal(scene.config.state.autoHighRes, true);

  scene.tick(200);
  assert.equal(scene.state.phase, 'locked');
  assert.equal(scene.config.state.autoHighRes, false);
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已确认 4K 档位生效')), true);
  assert.deepEqual(scene.clicks, []);
});

test('script-dev quality: armed media error marks tier bad, remembers it per video, and falls back to 2K', () => {
  const scene = createQualityScene({ autoHighRes: true, initialSelected: '4K', initialVideoSrc: '4k-start.mp4' });
  scene.tick(0);
  scene.tick(300);
  assert.equal(scene.state.phase, 'locked');
  assert.equal(scene.state.armed, true);
  assert.equal(scene.config.state.autoHighRes, false);

  const videoKey = scene.state.videoKey;
  scene.videoEl.error = { code: 3 };
  assert.equal(scene.tick(100), true);
  const failed = scene.strategies.getFailedResolutionTiers(videoKey);
  assert.equal(failed.has('4K'), true);
  assert.equal(scene.state.lastFailureReason, 'decode-error');
  assert.equal(scene.lastClicked, '2K', 'next compatible tier is probed in the same tick');
  assert.deepEqual(scene.clicks, ['2K']);
  assert.equal(scene.state.phase, 'probing');
  assert.equal(scene.state.targetLabel, '2K');
  assert.equal(scene.state.attempts, 1);
  assert.equal(scene.videoEl.currentSrc, '2k-gen1.mp4');
  assert.equal(
    scene.logs.some(([level, line]) => level === 'warn' && line.includes('[enhancer][resolution]')),
    true,
    'failure diagnostic is logged',
  );
  assert.equal(scene.skipCalls.length, 0, 'autoHighRes never skips the video on failed 4K');

  scene.tick(100);
  assert.equal(scene.state.phase, 'verifying');
  scene.tick(300);
  assert.equal(scene.state.phase, 'locked');
  assert.equal(scene.state.targetLabel, '2K');
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已确认 2K 档位生效')), true);
  assert.deepEqual(scene.clicks, ['2K']);

  // Reopening autoHighRes on the same video must not try the remembered bad 4K again.
  scene.config.state.autoHighRes = true;
  scene.strategies.reset();
  assert.equal(scene.strategies.getFailedResolutionTiers(videoKey).has('4K'), true, 'reset keeps per-video failures');
  scene.tick(0);
  assert.equal(scene.state.targetLabel, '2K');
  assert.equal(scene.state.phase, 'verifying');
  assert.deepEqual(scene.clicks, ['2K'], 'already-selected 2K needs no new click');

  // A different video key has a clean failure set.
  scene.config.state.autoHighRes = true;
  scene.container.setVideoKey('vid-2');
  scene.select('1080P');
  scene.replaceVideo('other-video.mp4');
  scene.tick(0);
  assert.equal(scene.state.targetLabel, '4K');
  assert.equal(scene.state.phase, 'probing');
  assert.deepEqual(scene.clicks, ['2K', '4K'], 'new video gets its own 4K attempt');
});

test('script-dev quality: two post-arm media rebuilds exhaust 4K and fall back', () => {
  const scene = createQualityScene({ autoHighRes: true, initialSelected: '4K', initialVideoSrc: '4k-start.mp4' });
  scene.tick(0);
  scene.tick(300);
  assert.equal(scene.state.phase, 'locked');
  assert.equal(scene.state.autoSessionActive, true);
  const videoKey = scene.state.videoKey;

  scene.replaceVideo('4k-rebuild-1.mp4');
  scene.tick(100);
  assert.equal(scene.state.rebuilds, 1);
  assert.equal(scene.state.phase, 'locked');
  assert.equal(scene.state.lastFailureReason, '');
  assert.equal(scene.strategies.getFailedResolutionTiers(videoKey).has('4K'), false);
  assert.equal(scene.videoEl.listenerCount('error'), 1, 'new video element is bound, old one detached');

  scene.replaceVideo('4k-rebuild-2.mp4');
  scene.tick(100);
  const failed = scene.strategies.getFailedResolutionTiers(videoKey);
  assert.equal(failed.has('4K'), true);
  assert.equal(scene.state.lastFailureReason, 'rebuild-limit');
  assert.equal(scene.lastClicked, '2K');
  assert.equal(scene.state.phase, 'probing');
  assert.equal(scene.state.targetLabel, '2K');
  assert.equal(scene.videoEl.currentSrc, '2k-gen1.mp4');
});

test('script-dev quality: onlyResolution 4K failure skips once and enters exhausted state', () => {
  const scene = createQualityScene({
    autoHighRes: false,
    onlyResolution: true,
    targetResolution: '4K',
    initialSelected: '4K',
    initialVideoSrc: 'bad-4k.mp4',
  });
  scene.tick(0);
  scene.tick(300);
  assert.equal(scene.state.phase, 'locked');
  assert.equal(scene.state.mode, 'only');
  assert.equal(scene.state.configuredTarget, '4K');
  const videoKey = scene.state.videoKey;

  scene.videoEl.error = { code: 4 };
  assert.equal(scene.tick(100), true);
  assert.deepEqual(scene.skipCalls, ['📺 分辨率筛选：4K 无法播放']);
  assert.equal(scene.state.phase, 'exhausted');
  assert.equal(scene.state.lastFailureReason, 'src-error');
  assert.equal(scene.strategies.getFailedResolutionTiers(videoKey).has('4K'), true);

  scene.tick(1000);
  assert.deepEqual(scene.skipCalls, ['📺 分辨率筛选：4K 无法播放'], 'exhausted video is never skipped twice');
  assert.equal(scene.state.phase, 'exhausted');
});

test('script-dev quality: missing source backs off once, then cools down 30s, and still confirms late source', () => {
  const scene = createQualityScene({
    autoHighRes: true,
    initialSelected: '4K',
    initialVideoSrc: '',
  });
  assert.equal(scene.tick(0), true);
  assert.equal(scene.state.phase, 'verifying');
  assert.equal(scene.state.armed, false);
  assert.equal(scene.state.timeouts, 0);
  assert.equal(scene.config.state.autoHighRes, true);
  assert.deepEqual(scene.clicks, []);

  scene.tick(1600);
  assert.equal(scene.state.phase, 'idle');
  assert.equal(scene.state.timeouts, 1);
  assert.equal(scene.state.probeDispatched, false);
  assert.equal(scene.state.retryAt, 1600 + 1000);
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已冷却 30 秒')), false);
  assert.equal(scene.config.state.autoHighRes, true);

  scene.tick(500);
  assert.equal(scene.state.phase, 'idle');
  assert.equal(scene.state.timeouts, 1, 'short backoff suppresses immediate retries');
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已确认')), false);

  scene.tick(600);
  assert.equal(scene.state.phase, 'verifying');
  assert.equal(scene.state.attempts, 0);
  assert.equal(scene.state.armed, false);
  assert.deepEqual(scene.clicks, [], 'no extra click when the selected tier still has no source');

  scene.tick(1600);
  assert.equal(scene.state.phase, 'idle');
  assert.equal(scene.state.timeouts, 2);
  assert.equal(scene.state.retryAt, 1600 + 500 + 600 + 1600 + 30000);
  assert.equal(
    scene.notificationManager.messages.filter((entry) => entry.message.includes('已冷却 30 秒')).length,
    1,
  );
  assert.equal(scene.config.state.autoHighRes, true);

  scene.tick(10000);
  assert.equal(scene.state.phase, 'idle', 'still inside 30s cooldown');
  assert.equal(scene.state.timeouts, 2);

  scene.tick(21000);
  assert.equal(scene.state.phase, 'verifying', 'after cooldown the selected tier is observed again');
  assert.equal(scene.state.timeouts, 2);

  // The real media source arrives late: confirmation still needs the 250ms window.
  scene.videoEl.setSource('4k-late.mp4');
  scene.tick(100);
  assert.equal(scene.state.phase, 'verifying');
  assert.equal(scene.state.armed, true);
  assert.equal(scene.state.lastSource, '4k-late.mp4');
  assert.equal(scene.config.state.autoHighRes, true);

  scene.tick(300);
  assert.equal(scene.state.phase, 'locked');
  assert.equal(scene.config.state.autoHighRes, false);
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已确认 4K 档位生效')), true);
  assert.deepEqual(scene.clicks, []);
});

test('adversarial quality: emitted error code 1 after lock is ignored, while a later code 3 still downgrades', () => {
  const scene = createQualityScene({ autoHighRes: true, initialSelected: '4K', initialVideoSrc: '4k-start.mp4' });
  scene.tick(0);
  scene.tick(300);
  assert.equal(scene.state.phase, 'locked');
  assert.equal(scene.state.armed, true);
  const videoKey = scene.state.videoKey;
  const clicksBefore = scene.clicks.length;
  const pausesBefore = scene.videoEl.pauseCalls;
  const loadsBefore = scene.videoEl.loadCalls;

  scene.videoEl.emitError(1); // MEDIA_ERR_ABORTED must not look like a bad tier.
  scene.tick(100);
  assert.equal(scene.state.phase, 'locked');
  assert.equal(scene.state.targetLabel, '4K');
  assert.equal(scene.state.errorPending, false);
  assert.equal(scene.state.lastFailureReason, '');
  assert.equal(scene.strategies.getFailedResolutionTiers(videoKey).has('4K'), false);
  assert.equal(scene.clicks.length, clicksBefore);
  assert.equal(scene.videoEl.pauseCalls, pausesBefore);
  assert.equal(scene.videoEl.loadCalls, loadsBefore);
  assert.equal(scene.skipCalls.length, 0);
  assert.equal(scene.videoEl.listenerCount('error'), 1);

  scene.videoEl.error = { code: 3 };
  scene.tick(100);
  assert.equal(scene.lastClicked, '2K');
  assert.equal(scene.strategies.getFailedResolutionTiers(videoKey).has('4K'), true);
  assert.equal(scene.state.lastFailureReason, 'decode-error');
});

test('adversarial quality: onlyResolution empty menu waits briefly, skips once, and reaches terminal state', () => {
  const scene = createQualityScene({
    autoHighRes: false,
    onlyResolution: true,
    targetResolution: '4K',
    labels: [],
    initialVideoSrc: 'old.mp4',
  });
  assert.equal(scene.tick(0), true, 'empty menu enters bounded mount wait, not immediate skip/false');
  assert.equal(scene.skipCalls.length, 0);
  let elapsed = 0;
  while (elapsed < 65000 && scene.skipCalls.length === 0) {
    scene.tick(500);
    elapsed += 500;
  }
  assert.equal(scene.skipCalls.length, 1, 'empty onlyResolution menu must not wait forever');
  assert.equal(elapsed, 1500, 'empty menu waits QUALITY_TARGET_WAIT_MS=1500ms before skip');
  assert.match(scene.skipCalls[0], /4K|分辨率/);
  assert.equal(scene.state.phase, 'exhausted');

  const pausesAfterSkip = scene.videoEl.pauseCalls;
  const loadsAfterSkip = scene.videoEl.loadCalls;
  for (let i = 0; i < 60; i += 1) {
    scene.tick(1000);
    assert.equal(scene.skipCalls.length, 1, 'terminal onlyResolution failure is never skipped twice');
  }
  assert.equal(scene.state.phase, 'exhausted');
  assert.equal(scene.videoEl.pauseCalls, pausesAfterSkip);
  assert.equal(scene.videoEl.loadCalls, loadsAfterSkip);
});

test('adversarial quality: onlyResolution missing target waits briefly, skips once, and never touches a forbidden tier', () => {
  const scene = createQualityScene({
    autoHighRes: false,
    onlyResolution: true,
    targetResolution: '4K',
    labels: ['1080P', '720P'],
    initialSelected: '1080P',
    initialVideoSrc: 'old-1080.mp4',
  });
  assert.equal(scene.tick(0), true, 'missing target during mount grace is not an immediate skip');
  assert.equal(scene.skipCalls.length, 0);
  assert.equal(scene.state.phase, 'idle');
  let elapsed = 0;
  while (elapsed < 65000 && scene.skipCalls.length === 0) {
    scene.tick(500);
    elapsed += 500;
  }
  assert.equal(scene.skipCalls.length, 1, 'missing onlyResolution target must skip after bounded wait');
  assert.equal(elapsed, 1500);
  assert.match(scene.skipCalls[0], /4K|分辨率/);
  assert.equal(scene.state.phase, 'exhausted');
  assert.deepEqual(scene.clicks, [], 'never clicks a lower tier forbidden by onlyResolution');

  for (let i = 0; i < 60; i += 1) {
    scene.tick(1000);
    assert.equal(scene.skipCalls.length, 1);
    assert.deepEqual(scene.clicks, []);
  }
  assert.equal(scene.state.phase, 'exhausted');
});

test('adversarial quality: three ineffective probes reach observing terminal and never release media again', () => {
  const scene = createQualityScene({
    autoHighRes: true,
    initialSelected: '1080P',
    initialVideoSrc: 'old-1080.mp4',
    effectiveClick: false,
  });
  const videoKey = 'id:vid-1';

  // t=0: first and only native probe of this attempt.
  assert.equal(scene.tick(0), true);
  assert.deepEqual(scene.clicks, ['4K']);
  assert.equal(scene.videoEl.pauseCalls, 1);
  assert.equal(scene.videoEl.loadCalls, 1);
  assert.equal(scene.state.phase, 'probing');
  assert.equal(scene.state.attempts, 1);
  assert.equal(scene.state.timeouts, 0);

  // t=1.5s: first timeout -> 1s short backoff, no extra click/release.
  scene.tick(1500);
  assert.equal(scene.state.phase, 'idle');
  assert.equal(scene.state.timeouts, 1);
  assert.equal(scene.state.retryAt, 2500);
  assert.equal(scene.clicks.length, 1);
  assert.equal(scene.videoEl.pauseCalls, 1);
  assert.equal(scene.videoEl.loadCalls, 1);
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已冷却 30 秒')), false);

  // t=2.5s: second probe.
  scene.tick(1000);
  assert.equal(scene.state.phase, 'probing');
  assert.equal(scene.state.attempts, 2);
  assert.equal(scene.state.timeouts, 1);
  assert.deepEqual(scene.clicks, ['4K', '4K']);
  assert.equal(scene.videoEl.pauseCalls, 2);
  assert.equal(scene.videoEl.loadCalls, 2);

  // t=4s: second timeout -> 30s cooldown + one notice.
  scene.tick(1500);
  assert.equal(scene.state.phase, 'idle');
  assert.equal(scene.state.timeouts, 2);
  assert.equal(scene.state.retryAt, 34000);
  assert.equal(scene.clicks.length, 2);
  assert.equal(scene.videoEl.pauseCalls, 2);
  assert.equal(scene.videoEl.loadCalls, 2);
  assert.equal(
    scene.notificationManager.messages.filter((entry) => entry.message.includes('已冷却 30 秒')).length,
    1,
  );

  // t=34s: third probe.
  scene.tick(30000);
  assert.equal(scene.state.phase, 'probing');
  assert.equal(scene.state.attempts, 3);
  assert.equal(scene.state.timeouts, 2);
  assert.equal(scene.clicks.length, 3);
  assert.equal(scene.videoEl.pauseCalls, 3);
  assert.equal(scene.videoEl.loadCalls, 3);

  // t=35.5s: third timeout opens the circuit -> terminal observing state.
  scene.tick(1500);
  assert.equal(scene.state.phase, 'observing');
  assert.equal(scene.state.timeouts, 3);
  assert.equal(scene.state.attempts, 3);
  assert.equal(scene.state.lastFailureReason, 'confirmation-timeout');
  assert.equal(scene.state.retryAt, Infinity);
  assert.equal(scene.state.armed, false);
  assert.equal(scene.state.targetLabel, '4K');
  assert.equal(scene.state.probeDispatched, false);
  assert.deepEqual(scene.clicks, ['4K', '4K', '4K']);
  assert.equal(scene.videoEl.pauseCalls, 3);
  assert.equal(scene.videoEl.loadCalls, 3);
  assert.equal(scene.strategies.getFailedResolutionTiers(videoKey).has('4K'), false, 'timeout is not a hard-error blacklist');
  assert.equal(
    scene.notificationManager.messages.filter((entry) => entry.message.includes('多次未能确认 4K 生效')).length,
    1,
  );
  assert.equal(scene.notificationManager.messages.some((entry) => entry.message.includes('已确认')), false);
  assert.equal(scene.skipCalls.length, 0, 'autoHighRes timeout never skips the video');

  // t=65.5s and long after: no fourth probe and no more pause/load/click.
  scene.tick(30000);
  assert.equal(scene.state.phase, 'observing');
  assert.equal(scene.clicks.length, 3);
  assert.equal(scene.videoEl.pauseCalls, 3);
  assert.equal(scene.videoEl.loadCalls, 3);
  for (let i = 0; i < 60; i += 1) {
    scene.tick(1000);
    assert.equal(scene.state.phase, 'observing');
    assert.equal(scene.clicks.length, 3);
    assert.equal(scene.videoEl.pauseCalls, 3);
    assert.equal(scene.videoEl.loadCalls, 3);
  }
  assert.equal(scene.notificationManager.messages.filter((entry) => entry.message.includes('多次未能确认')).length, 1);
  assert.equal(scene.config.state.autoHighRes, true, 'timeout circuit-open does not falsely claim 4K confirmation');
});

test('adversarial quality: observing terminal with trusted armed media still downgrades on real code 3', () => {
  const scene = createQualityScene({
    autoHighRes: true,
    initialSelected: '1080P',
    initialVideoSrc: 'old-1080.mp4',
    effectiveClick: false,
  });
  scene.tick(0);
  scene.tick(1500);
  scene.tick(1000);
  scene.tick(1500);
  scene.tick(30000);
  assert.equal(scene.state.phase, 'probing');
  assert.equal(scene.state.attempts, 3);
  assert.equal(scene.state.armed, false);

  // Media exists on the same video element before the third timeout opens the circuit.
  scene.videoEl.setSource('late-4k-media.mp4');
  scene.tick(1000);
  assert.equal(scene.state.armed, true);
  assert.equal(scene.state.lastSource, 'late-4k-media.mp4');
  scene.tick(500);
  assert.equal(scene.state.phase, 'observing');
  assert.equal(scene.state.armed, true);
  assert.equal(scene.state.timeouts, 3);
  const clicksAtTerminal = scene.clicks.length;
  const pausesAtTerminal = scene.videoEl.pauseCalls;
  const loadsAtTerminal = scene.videoEl.loadCalls;

  scene.videoEl.emitError(3);
  scene.tick(100);
  assert.equal(scene.strategies.getFailedResolutionTiers('id:vid-1').has('4K'), true);
  assert.equal(scene.state.lastFailureReason, 'decode-error');
  assert.equal(scene.lastClicked, '2K');
  assert.equal(scene.state.phase, 'probing');
  assert.equal(scene.state.targetLabel, '2K');
  assert.equal(scene.clicks.length, clicksAtTerminal + 1);
  assert.equal(scene.videoEl.pauseCalls, pausesAtTerminal + 1);
  assert.equal(scene.videoEl.loadCalls, loadsAtTerminal + 1);
});
