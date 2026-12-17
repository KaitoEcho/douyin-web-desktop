// SPDX-License-Identifier: MIT
// Run with: node --test scripts/rnd-tests/userscript.test.mjs
// All tested methods are extracted from the real, built userscript and executed
// in Node's built-in VM with minimal DOM/Storage/time mocks.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildClassFromMethods,
  createLiveSkipEnv,
  createMemoryStorage,
  createSandbox,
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

console.log(`[rnd-tests] target=${userscriptPath}`);
console.log(`[rnd-tests] sha256=${U.sha256} bytes=${U.size} mtime=${U.mtime}`);

const plain = (value) => JSON.parse(JSON.stringify(value));

function countNotifications(manager, fragment) {
  return manager.messages.filter((entry) => entry.message.includes(fragment)).length;
}

test('v2.2.7 liveSkip: single card confirms once and does not double count within 1s', () => {
  const env = createLiveSkipEnv(U, { mode: 'click' });
  const { obj, clock } = env;
  const cardA = makeElement({
    text: '直播甲 观众100',
    media: [{ src: 'https://example.invalid/a.jpg' }],
    links: [{ getAttribute: (name) => (name === 'href' ? '/live/a' : null) }],
  });
  objectAt(obj);
  clock.advance(100);
  obj.handleLiveSkip(cardA);
  assert.equal(env.skipLiveCalls.length, 1);
  assert.equal(env.skipLiveCalls[0].quiet, false);
  assert.equal(obj.liveSkip.attempts, 1);
  assert.equal(obj.liveSkip.pending, true);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);

  clock.advance(300);
  obj.handleLiveSkip(cardA);
  assert.equal(env.skipLiveCalls.length, 1, 'same DOM + same signature inside 1s must wait');
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);

  const cardB = makeElement({ text: '直播乙 观众200' });
  obj.handleLiveSkip(cardB);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 1, 'new card confirms previous success');
  assert.equal(obj.liveSkip.container, cardB);
  assert.equal(obj.liveSkip.attempts, 0, 'new card resets retry budget');
  assert.equal(obj.liveSkip.pending, false);
  assert.equal(env.skipLiveCalls.length, 1, 'confirmation tick waits for the next tick before acting');

  obj.handleLiveSkip(cardB);
  assert.equal(env.skipLiveCalls.length, 2);
  assert.equal(obj.liveSkip.attempts, 1);
  assert.equal(obj.liveSkip.pending, true);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 1);
});

function objectAt(value) {
  assert.ok(value && typeof value === 'object');
}

test('v2.2.7 liveSkip: same DOM element can represent consecutive cards by signature', () => {
  const env = createLiveSkipEnv(U, { mode: 'click' });
  const { obj } = env;
  const card = makeElement({ text: '直播甲卡' });
  obj.handleLiveSkip(card);
  assert.equal(env.skipLiveCalls.length, 1);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);

  const nextTitles = ['直播乙卡', '直播丙卡', '直播丁卡'];
  nextTitles.forEach((title, index) => {
    card.innerText = title;
    card.textContent = title;
    obj.handleLiveSkip(card);
    assert.equal(
      obj.statsTracker.count('skipLiveCount'),
      index + 1,
      'each signature change confirms exactly one previous card',
    );
    assert.equal(env.skipLiveCalls.length, index + 1, 'confirmation tick does not act on the new card yet');
    assert.equal(obj.liveSkip.container, card);
    assert.equal(obj.liveSkip.attempts, 0);
    assert.equal(obj.liveSkip.pending, false);
    assert.equal(obj.liveSkip.stalled, false);

    obj.handleLiveSkip(card);
    assert.equal(env.skipLiveCalls.length, index + 2, 'next tick starts the new card with a fresh budget');
    assert.equal(obj.liveSkip.attempts, 1);
    assert.equal(obj.liveSkip.pending, true);
  });
  assert.equal(obj.statsTracker.count('skipLiveCount'), 3);
  assert.equal(env.skipLiveCalls.length, 4);
});

test('v2.2.7 liveSkip: digit-only viewer-count drift on the same DOM is not a card change', () => {
  const env = createLiveSkipEnv(U, { mode: 'click' });
  const { obj, clock } = env;
  const card = makeElement({ text: '直播中 观众 123 人' });
  obj.handleLiveSkip(card);
  assert.equal(env.skipLiveCalls.length, 1);
  clock.advance(200);
  card.innerText = '直播中 观众 999 人';
  card.textContent = card.innerText;
  obj.handleLiveSkip(card);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);
  assert.equal(env.skipLiveCalls.length, 1);
  assert.equal(obj.liveSkip.pending, true);
});

test('v2.2.7 liveSkip: three failed attempts become stalled and stop retrying', () => {
  const env = createLiveSkipEnv(U, { mode: 'click' });
  const { obj, clock } = env;
  const card = makeElement({ text: '卡住的直播卡' });
  obj.handleLiveSkip(card);
  assert.equal(obj.liveSkip.attempts, 1);
  assert.equal(obj.liveSkip.pending, true);

  clock.advance(1001);
  obj.handleLiveSkip(card);
  assert.equal(obj.liveSkip.attempts, 2);
  assert.equal(env.skipLiveCalls.length, 2);

  clock.advance(1001);
  obj.handleLiveSkip(card);
  assert.equal(obj.liveSkip.attempts, 3);
  assert.equal(env.skipLiveCalls.length, 3);
  assert.equal(obj.liveSkip.pending, true);
  assert.equal(obj.liveSkip.stalled, false, 'third attempt is still awaited before declaring failure');
  assert.equal(countNotifications(obj.notificationManager, '跳过直播失败'), 0);

  clock.advance(1001);
  obj.handleLiveSkip(card);
  assert.equal(env.skipLiveCalls.length, 3, 'never sends a fourth attempt');
  assert.equal(obj.liveSkip.attempts, 3);
  assert.equal(obj.liveSkip.pending, false);
  assert.equal(obj.liveSkip.stalled, true);
  assert.equal(countNotifications(obj.notificationManager, '跳过直播失败'), 1);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);
  assert.deepEqual(
    env.skipLiveCalls.map((call) => call.quiet),
    [false, true, true],
  );

  clock.advance(60000);
  obj.handleLiveSkip(card);
  assert.equal(env.skipLiveCalls.length, 3, 'stalled card stays silent forever');
  assert.equal(countNotifications(obj.notificationManager, '跳过直播失败'), 1);
});

test('v2.2.7 liveSkip: repeated no-mode failures are also bounded at three', () => {
  const env = createLiveSkipEnv(U, { mode: '' });
  const { obj } = env;
  const card = makeElement({ text: '无可用切换方式的直播卡' });
  obj.handleLiveSkip(card);
  obj.handleLiveSkip(card);
  obj.handleLiveSkip(card);
  assert.equal(env.skipLiveCalls.length, 3);
  assert.equal(obj.liveSkip.attempts, 3);
  assert.equal(obj.liveSkip.pending, false);
  assert.equal(obj.liveSkip.stalled, true);
  assert.equal(countNotifications(obj.notificationManager, '跳过直播失败'), 1);
  obj.handleLiveSkip(card);
  assert.equal(env.skipLiveCalls.length, 3);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);
});

test('v2.2.7 liveSkip: reset clears old pending state/timer and never counts twice', () => {
  const env = createLiveSkipEnv(U, { mode: 'click' });
  const { obj, clock } = env;
  const card = makeElement({ text: '旧直播状态清理卡' });
  obj.handleLiveSkip(card);
  assert.equal(obj.liveSkip.pending, true);
  assert.equal(clock.pendingCount(), 0, 'current implementation is timestamp-based and schedules no timer');

  obj.resetLiveSkip(false);
  assert.deepEqual(plain(obj.liveSkip), {
    container: null,
    signature: '',
    attempts: 0,
    pending: false,
    actionAt: 0,
    stalled: false,
  });
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);
  assert.equal(clock.pendingCount(), 0, 'reset leaves no old timer behind');

  clock.advance(5000);
  obj.handleLiveSkip(card);
  assert.equal(env.skipLiveCalls.length, 2, 'old pending state cannot throttle or retry-chain a fresh card');
  assert.equal(obj.liveSkip.attempts, 1);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);

  obj.resetLiveSkip();
  assert.equal(obj.statsTracker.count('skipLiveCount'), 1);
  assert.equal(obj.liveSkip.pending, false);
  obj.resetLiveSkip();
  assert.equal(obj.statsTracker.count('skipLiveCount'), 1, 'second reset cannot double-count');
  assert.equal(clock.pendingCount(), 0);
});

test('v2.2.7 liveSkip: disabling skipLive through mainLoop clears pending work without counting', () => {
  const env = createLiveSkipEnv(U, { mode: 'click', skipLiveEnabled: true });
  const { obj, clock } = env;
  obj.mainLoop();
  assert.equal(env.skipLiveCalls.length, 1);
  assert.equal(obj.liveSkip.pending, true);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);

  env.keyState.skipLive = false;
  clock.advance(250);
  obj.mainLoop();
  assert.equal(obj.liveSkip.pending, false);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0, 'off switch must not confirm a pending skip');
  assert.equal(env.skipLiveCalls.length, 1);

  clock.advance(5000);
  obj.mainLoop();
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0);
  assert.equal(env.skipLiveCalls.length, 1);
  assert.equal(obj.liveSkip.pending, false);
});

function createConfigEnv(seed = {}) {
  const { sandbox, storage, logs } = createSandbox({ storageSeed: seed });
  evalVarDeclaration(U, sandbox, 'AI_PRESETS');
  sandbox.settingsStorage = storage;
  const ConfigManager = evalClass(U, sandbox, 'ConfigManager');
  const cm = new ConfigManager();
  return { sandbox, storage, logs, cm };
}

test('upstream 6.2: shopping-label block defaults off, loads explicitly and persists', () => {
  const defaults = createConfigEnv();
  assert.equal(defaults.cm.config.blockKeywords.blockShopping, false);
  assert.equal(defaults.storage.getItem('douyin_block_shopping_enabled'), null);

  defaults.cm.saveBlockShoppingSetting(true);
  assert.equal(defaults.cm.config.blockKeywords.blockShopping, true);
  assert.equal(defaults.storage.getItem('douyin_block_shopping_enabled'), 'true');
  defaults.cm.saveBlockShoppingSetting(false);
  assert.equal(defaults.cm.config.blockKeywords.blockShopping, false);
  assert.equal(defaults.storage.getItem('douyin_block_shopping_enabled'), 'false');

  const persistedOn = createConfigEnv({ douyin_block_shopping_enabled: 'true' });
  assert.equal(persistedOn.cm.config.blockKeywords.blockShopping, true);
});

function createStrategyEnv({ blockShopping, blockEnabled = true, pressR = false, safetyLabels = [], shopAnchor = null }) {
  const { sandbox } = createSandbox();
  evalVarDeclaration(U, sandbox, 'SELECTORS');
  evalVarDeclaration(U, sandbox, 'OFFICIAL_CONTENT_RULES');
  const VideoDetectionStrategies = evalClass(U, sandbox, 'VideoDetectionStrategies');
  const actions = [];
  const videoController = {
    skip(reason) {
      actions.push({ type: 'skip', reason });
    },
    pressR(reason) {
      actions.push({ type: 'pressR', reason });
    },
  };
  const notificationManager = { showMessage() {} };
  const blockKeywords = {
    blockShopping,
    pressR,
    blockName: false,
    blockDesc: false,
    blockTags: false,
    blockPersonalOpinion: false,
    blockFictional: false,
    blockAIGenerated: false,
    blockAIContained: false,
    blockAIDeclared: false,
  };
  const config = {
    isEnabled(key) {
      return key === 'blockKeywords' ? blockEnabled : false;
    },
    get(key) {
      return key === 'blockKeywords' ? blockKeywords : {};
    },
  };
  const container = {
    selectorQueries: [],
    querySelectorAll(selector) {
      if (selector === '.safetyBar') return safetyLabels.map((text) => ({ textContent: text }));
      return [];
    },
    querySelector(selector) {
      this.selectorQueries.push(selector);
      if (selector === '.xgplayer-shop-anchor') return shopAnchor;
      return null;
    },
  };
  const strategies = new VideoDetectionStrategies(config, videoController, notificationManager, null);
  return { strategies, container, actions, blockKeywords, config };
}

test('upstream 6.2: shopping tag rule only fires when enabled and respects skip/pressR mode', () => {
  const anchor = makeElement({ text: '购物' });

  const off = createStrategyEnv({ blockShopping: false, shopAnchor: anchor });
  assert.equal(off.strategies.checkOfficialContent(off.container), false);
  assert.deepEqual(off.actions, []);
  assert.equal(off.strategies.officialContentHandled, false);

  const excluded = createStrategyEnv({ blockShopping: true, blockEnabled: false, shopAnchor: anchor });
  assert.equal(excluded.strategies.checkOfficialContent(excluded.container), false);
  assert.deepEqual(excluded.actions, []);

  const on = createStrategyEnv({ blockShopping: true, shopAnchor: anchor });
  assert.equal(on.strategies.checkOfficialContent(on.container), true);
  assert.equal(on.actions.length, 1);
  assert.equal(on.actions[0].type, 'skip');
  assert.match(on.actions[0].reason, /购物标签/);
  assert.equal(on.strategies.officialContentHandled, true);
  assert.equal(on.strategies.checkOfficialContent(on.container), true, 'handled flag stops re-action');
  assert.equal(on.actions.length, 1);

  const noAnchor = createStrategyEnv({ blockShopping: true, shopAnchor: null });
  assert.equal(noAnchor.strategies.checkOfficialContent(noAnchor.container), false);
  assert.deepEqual(noAnchor.actions, []);

  const pressR = createStrategyEnv({ blockShopping: true, pressR: true, shopAnchor: anchor });
  assert.equal(pressR.strategies.checkOfficialContent(pressR.container), true);
  assert.equal(pressR.actions.length, 1);
  assert.equal(pressR.actions[0].type, 'pressR');
  assert.match(pressR.actions[0].reason, /购物标签/);
});

function keywordOfItem(itemHtml) {
  const span = itemHtml.match(/<span[^>]*>([^<]+)<\/span>/);
  return span ? span[1] : null;
}

function inputTagForScope(itemHtml, scope) {
  const re = new RegExp(`<input[^>]*data-scope="${scope}"[^>]*>`, 'g');
  const matches = [...itemHtml.matchAll(re)].map((match) => match[0]);
  assert.equal(matches.length, 1, `expected exactly one ${scope} checkbox per keyword item`);
  return matches[0];
}

test('upstream 6.2: keyword list is newest-first and disabled global scopes retain local checks', () => {
  assert.equal(U.hasMethod('UIManager', 'showKeywordDialog'), true);
  const { sandbox, storage } = createSandbox({
    storageSeed: {
      douyin_blocked_keywords: JSON.stringify(['甲', '乙', '丙']),
      douyin_blocked_keyword_scopes: JSON.stringify({
        甲: { name: true, desc: true, tags: true },
        乙: { name: true, desc: false, tags: false },
        丙: { name: false, desc: true, tags: true },
      }),
      douyin_block_name_enabled: 'true',
      douyin_block_desc_enabled: 'true',
      douyin_block_tags_enabled: 'false',
      douyin_block_shopping_enabled: 'true',
    },
  });
  evalVarDeclaration(U, sandbox, 'AI_PRESETS');
  sandbox.settingsStorage = storage;
  const ConfigManager = evalClass(U, sandbox, 'ConfigManager');
  const UIManager = evalClass(U, sandbox, 'UIManager');
  const cm = new ConfigManager();

  const list = { innerHTML: '', scrollTop: 0 };
  sandbox.document.querySelector = (selector) => (selector === '.keyword-list' ? list : null);
  let createdDialog = null;
  let createdContent = '';
  const globalBoxes = ['name', 'desc', 'tags'].map((scope) => ({
    dataset: { scope },
    checked: scope !== 'tags',
    handlers: {},
    addEventListener(type, handler) {
      this.handlers[type] = handler;
    },
  }));
  const dummy = () => ({
    checked: false,
    value: '',
    handlers: {},
    addEventListener(type, handler) {
      this.handlers[type] = handler;
    },
  });
  const controls = new Map();
  const dialog = {
    style: {},
    querySelector(selector) {
      if (selector === '.keyword-list') return list;
      if (!controls.has(selector)) controls.set(selector, dummy());
      return controls.get(selector);
    },
    querySelectorAll(selector) {
      if (selector === '.global-keyword-scope-checkbox') return globalBoxes;
      return [];
    },
  };
  sandbox.UIFactory = {
    escapeHtml(value) {
      return String(value);
    },
    createDialog(id, title, content) {
      createdDialog = { id, title };
      createdContent = content;
      return dialog;
    },
  };

  // Avoid UIManager's constructor (it mounts buttons); call the real extracted method.
  const ui = Object.create(UIManager.prototype);
  ui.config = cm;
  ui.notificationManager = { showMessage() {} };
  ui.showKeywordDialog();
  assert.equal(createdDialog.id, 'keyword-setting-dialog');
  assert.match(createdContent, /购物标签/);
  assert.match(createdContent, /block-shopping-checkbox[^>]*checked/);

  const visibleItems = list.innerHTML.split('<div class="keyword-item"').slice(1);
  assert.deepEqual(visibleItems.map(keywordOfItem), ['丙', '乙', '甲'], 'newest keyword renders first');
  assert.equal(visibleItems.length, 3);

  const tagsInput = (item) => inputTagForScope(item, 'tags');
  assert.match(tagsInput(visibleItems[0]), /\bchecked\b/, '丙 retains its checked local tags scope');
  assert.match(tagsInput(visibleItems[0]), /\bdisabled\b/, 'global tags off disables 丙 local tags');
  assert.doesNotMatch(tagsInput(visibleItems[1]), /\bchecked\b/, '乙 retains its unchecked local tags scope');
  assert.match(tagsInput(visibleItems[1]), /\bdisabled\b/);
  assert.match(tagsInput(visibleItems[2]), /\bchecked\b/, '甲 retains its checked local tags scope');
  assert.match(tagsInput(visibleItems[2]), /\bdisabled\b/);
  assert.doesNotMatch(tagsInput(visibleItems[2]), /data-scope="name"[^>]*disabled/);
  const tagsLabel = visibleItems[0].match(/<label[^>]*>[\s\S]*?<\/label>/g)?.at(-1) || '';
  assert.match(tagsLabel, /全局已关闭/);

  // Toggle global tags on and off through the real change handler. Local checks
  // must survive both transitions instead of being cleared when disabled.
  const tagsGlobal = globalBoxes.find((box) => box.dataset.scope === 'tags');
  tagsGlobal.checked = true;
  tagsGlobal.handlers.change();
  let items = list.innerHTML.split('<div class="keyword-item"').slice(1);
  assert.match(tagsInput(items[0]), /\bchecked\b/);
  assert.doesNotMatch(tagsInput(items[0]), /\bdisabled\b/);
  assert.doesNotMatch(tagsInput(items[1]), /\bchecked\b/);

  tagsGlobal.checked = false;
  tagsGlobal.handlers.change();
  items = list.innerHTML.split('<div class="keyword-item"').slice(1);
  assert.match(tagsInput(items[0]), /\bchecked\b/);
  assert.match(tagsInput(items[0]), /\bdisabled\b/);
  assert.doesNotMatch(tagsInput(items[1]), /\bchecked\b/);
  assert.match(tagsInput(items[1]), /\bdisabled\b/);
});

test('upstream 6.3: first run seeds Ollama + Zhipu presets and persists douyin_ai_providers', () => {
  const { cm, storage } = createConfigEnv();
  const ai = cm.config.aiPreference;
  assert.equal(ai.activeProviderId, 'ollama');
  assert.equal(ai.providers.length, 2);
  assert.deepEqual(plain(ai.providers.map((provider) => provider.id)), ['ollama', 'zhipu']);
  const [ollama, zhipu] = ai.providers;
  assert.equal(ollama.baseUrl, 'http://localhost:11434/v1');
  assert.equal(ollama.model, 'qwen3-vl:4b');
  assert.equal(ollama.apiKey, '');
  assert.equal(zhipu.baseUrl, 'https://open.bigmodel.cn/api/paas/v4');
  assert.equal(zhipu.model, 'glm-4.6v-flash');
  assert.equal(zhipu.apiKey, '');
  const persisted = JSON.parse(storage.getItem('douyin_ai_providers'));
  assert.equal(persisted.activeProviderId, 'ollama');
  assert.deepEqual(persisted.providers, plain(ai.providers));
  assert.equal(cm.getAiProvider().id, 'ollama');
});

test('upstream 6.3: legacy Ollama/Zhipu selection, models and key survive migration', () => {
  const legacy = {
    douyin_ai_content: '猫咪',
    douyin_ai_provider: 'zhipu',
    douyin_ai_model: 'qwen3-vl:8b',
    douyin_zhipu_model: 'glm-4.6v',
    douyin_zhipu_api_key: 'legacy-test-key',
  };
  const { cm, storage } = createConfigEnv(legacy);
  const ai = cm.config.aiPreference;
  assert.equal(ai.content, '猫咪');
  assert.equal(ai.activeProviderId, 'zhipu');
  assert.equal(ai.providers.length, 2);
  const ollama = ai.providers.find((provider) => provider.id === 'ollama');
  const zhipu = ai.providers.find((provider) => provider.id === 'zhipu');
  assert.equal(ollama.model, 'qwen3-vl:8b');
  assert.equal(zhipu.model, 'glm-4.6v');
  assert.equal(zhipu.apiKey, 'legacy-test-key');
  assert.equal(cm.getAiProvider().id, 'zhipu');
  assert.equal(storage.getItem('douyin_ai_provider'), 'zhipu', 'legacy keys are preserved');
  assert.equal(storage.getItem('douyin_ai_model'), 'qwen3-vl:8b');
  assert.equal(storage.getItem('douyin_zhipu_model'), 'glm-4.6v');
  assert.equal(storage.getItem('douyin_zhipu_api_key'), 'legacy-test-key');
  const migrated = JSON.parse(storage.getItem('douyin_ai_providers'));
  assert.equal(migrated.activeProviderId, 'zhipu');

  const second = createConfigEnv(storage.dump());
  assert.equal(second.cm.config.aiPreference.activeProviderId, 'zhipu');
  assert.equal(second.cm.getAiProvider().apiKey, 'legacy-test-key');
  assert.equal(second.cm.config.aiPreference.providers.length, 2, 'reload does not append duplicates');
});

test('upstream 6.3: saved provider list wins, supports add/edit/switch and BASALT/custom providers', () => {
  const saved = {
    activeProviderId: 'custom-1',
    providers: [
      { id: 'ollama', ...({ name: 'Ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen3-vl:4b', apiKey: '' }) },
      { id: 'basalt', name: 'BASALT', baseUrl: 'http://127.0.0.1:8081/v1', model: 'qwen4-35b-a3b', apiKey: 'basalt-test-key' },
      { id: 'custom-1', name: 'My Vision', baseUrl: 'https://vision.example.test/v1', model: 'vision-pro', apiKey: 'custom-test-key' },
    ],
  };
  const { cm, storage } = createConfigEnv({
    douyin_ai_providers: JSON.stringify(saved),
    douyin_ai_provider: 'ollama',
    douyin_ai_model: 'stale-model',
  });
  assert.equal(cm.config.aiPreference.activeProviderId, 'custom-1');
  assert.deepEqual(plain(cm.config.aiPreference.providers), saved.providers);
  assert.equal(cm.getAiProvider().name, 'My Vision');
  assert.equal(JSON.parse(storage.getItem('douyin_ai_providers')).providers[0].model, 'qwen3-vl:4b');

  // Edit an existing provider and switch selection, then verify persistence.
  const edited = cm.config.aiPreference.providers.map((provider) =>
    provider.id === 'custom-1' ? { ...provider, model: 'vision-pro-2', apiKey: 'rotated-key' } : provider,
  );
  cm.saveAiProviders(edited, 'basalt');
  assert.equal(cm.getAiProvider().id, 'basalt');
  assert.equal(JSON.parse(storage.getItem('douyin_ai_providers')).activeProviderId, 'basalt');
  const reloaded = createConfigEnv(storage.dump());
  assert.equal(reloaded.cm.getAiProvider().id, 'basalt');
  const custom = reloaded.cm.config.aiPreference.providers.find((provider) => provider.id === 'custom-1');
  assert.equal(custom.model, 'vision-pro-2');
  assert.equal(custom.apiKey, 'rotated-key');
});

function createProviderValidationEnv() {
  const { sandbox } = createSandbox();
  sandbox.AI_PRESETS = evalVarDeclaration(U, sandbox, 'AI_PRESETS');
  const validateProvider = evalFunction(U, sandbox, 'validateProvider');
  return { sandbox, AI_PRESETS: sandbox.AI_PRESETS, validateProvider };
}

test('upstream 6.3: BASALT preset and provider validation rules', () => {
  const { AI_PRESETS, validateProvider } = createProviderValidationEnv();
  assert.deepEqual(plain(AI_PRESETS.basalt), {
    name: 'BASALT',
    baseUrl: 'http://127.0.0.1:8081/v1',
    model: 'qwen4-35b-a3b',
    apiKey: '',
  });
  assert.doesNotThrow(() =>
    validateProvider({ name: 'Custom', baseUrl: 'https://example.test/v1', model: 'vision', apiKey: '' }),
  );
  assert.doesNotThrow(() =>
    validateProvider({ name: 'BASALT', baseUrl: AI_PRESETS.basalt.baseUrl, model: AI_PRESETS.basalt.model, apiKey: 'k' }),
  );
  assert.doesNotThrow(() =>
    validateProvider({ name: '智谱', baseUrl: AI_PRESETS.zhipu.baseUrl, model: 'glm-4.6v-flash', apiKey: 'k' }),
  );
  assert.throws(
    () => validateProvider({ name: '', baseUrl: 'https://example.test/v1', model: 'vision', apiKey: '' }),
    /名称和视觉模型/,
  );
  assert.throws(
    () => validateProvider({ name: 'Custom', baseUrl: 'https://example.test/v1', model: '', apiKey: '' }),
    /名称和视觉模型/,
  );
  assert.throws(
    () => validateProvider({ name: 'Custom', baseUrl: 'localhost:8081/v1', model: 'vision', apiKey: '' }),
    /HTTP 或 HTTPS/,
  );
  assert.throws(
    () => validateProvider({ name: 'Custom', baseUrl: 'ftp://example.test/v1', model: 'vision', apiKey: '' }),
    /HTTP 或 HTTPS/,
  );
  assert.throws(
    () => validateProvider({ name: 'BASALT', baseUrl: AI_PRESETS.basalt.baseUrl, model: 'qwen4-35b-a3b', apiKey: '' }),
    /API Key/,
  );
  assert.throws(
    () => validateProvider({ name: '智谱', baseUrl: AI_PRESETS.zhipu.baseUrl, model: 'glm-4.6v-flash', apiKey: '' }),
    /API Key/,
  );
});

test('upstream 6.3: classifyImage routes custom host via fetch and local host via GM_xmlhttpRequest', async () => {
  const { sandbox } = createSandbox();
  sandbox.AI_PRESETS = evalVarDeclaration(U, sandbox, 'AI_PRESETS');
  sandbox.validateProvider = evalFunction(U, sandbox, 'validateProvider');
  sandbox.postChat = evalFunction(U, sandbox, 'postChat');
  const classifyImage = evalFunction(U, sandbox, 'classifyImage');
  const fetchCalls = [];
  const gmCalls = [];
  sandbox.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    return new Response(JSON.stringify({ choices: [{ message: { content: '是' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  sandbox.GM_xmlhttpRequest = (options) => {
    gmCalls.push(options);
    options.onload({
      status: 200,
      responseText: JSON.stringify({ choices: [{ message: { content: '不是' } }] }),
    });
  };

  const custom = {
    id: 'custom-1',
    name: 'My Vision',
    baseUrl: 'https://vision.example.test/v1',
    model: 'vision-pro',
    apiKey: 'custom-test-key',
  };
  const customAnswer = await classifyImage(custom, '猫咪', 'data:image/jpeg;base64,AAAA');
  assert.equal(customAnswer, '是');
  assert.equal(fetchCalls.length, 1);
  assert.equal(gmCalls.length, 0);
  assert.equal(fetchCalls[0].url, 'https://vision.example.test/v1/chat/completions');
  assert.equal(fetchCalls[0].init.method, 'POST');
  assert.equal(fetchCalls[0].init.headers.Authorization, 'Bearer custom-test-key');
  const customBody = JSON.parse(fetchCalls[0].init.body);
  assert.equal(customBody.model, 'vision-pro');
  assert.equal(customBody.messages[0].content[0].type, 'text');
  assert.match(customBody.messages[0].content[0].text, /猫咪/);
  assert.deepEqual(customBody.messages[0].content[1], {
    type: 'image_url',
    image_url: { url: 'data:image/jpeg;base64,AAAA' },
  });

  const basalt = {
    id: 'basalt',
    name: 'BASALT',
    baseUrl: 'http://127.0.0.1:8081/v1',
    model: 'qwen4-35b-a3b',
    apiKey: 'basalt-test-key',
  };
  const basaltAnswer = await classifyImage(basalt, '红色图片', 'data:image/jpeg;base64,BBBB');
  assert.equal(basaltAnswer, '不是');
  assert.equal(fetchCalls.length, 1, 'localhost/127.0.0.1/open.bigmodel.cn must use GM_xmlhttpRequest');
  assert.equal(gmCalls.length, 1);
  assert.equal(gmCalls[0].url, 'http://127.0.0.1:8081/v1/chat/completions');
  assert.equal(gmCalls[0].method, 'POST');
  assert.equal(gmCalls[0].anonymous, true);
  assert.equal(gmCalls[0].headers.Authorization, 'Bearer basalt-test-key');
  const gmBody = JSON.parse(gmCalls[0].data);
  assert.equal(gmBody.model, 'qwen4-35b-a3b');
  assert.deepEqual(gmBody.messages[0].content[1], {
    type: 'image_url',
    image_url: { url: 'data:image/jpeg;base64,BBBB' },
  });
});
