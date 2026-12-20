// SPDX-License-Identifier: MIT
// Regression for unauthenticated feed quality: login-gated options must never be
// clicked, and each video gets at most one automatic attempt/notification.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildClassFromMethods,
  createSandbox,
  evalVarDeclaration,
  loadUserscript,
} from './userscript-harness.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const U = loadUserscript(path.resolve(testDir, '..', '..', 'app', 'userscripts', '10-frequenk-enhancer.user.js'));

function createEnv({ auto = true, only = false, target = '4K' } = {}) {
  const { sandbox } = createSandbox();
  evalVarDeclaration(U, sandbox, 'SELECTORS');
  sandbox.UIManager = { toggleUpdates: [], updateToggleButtons(cls, value) { this.toggleUpdates.push({ cls, value }); } };
  const methods = ['isResolutionLocked', 'checkResolution', 'reset']
    .filter((name) => U.hasMethod('VideoDetectionStrategies', name))
    .map((name) => U.extractMethod('VideoDetectionStrategies', name));
  const Cls = buildClassFromMethods(sandbox, methods, 'ResolutionFixture');
  const obj = new Cls();
  const state = { autoHighRes: auto, onlyResolution: only };
  obj.config = {
    state,
    isEnabled(key) { return !!state[key]; },
    get(key) { return key === 'onlyResolution' ? { resolution: target } : {}; },
    setEnabled(key, value) { state[key] = value; },
  };
  obj.notificationManager = { messages: [], showMessage(message) { this.messages.push(message); } };
  obj.videoController = { skips: [], skip(reason) { this.skips.push(reason); } };
  obj.resolutionSkipped = false;
  obj.resolutionAttempted = false;
  return { obj, state, ui: sandbox.UIManager };
}

function makeOptions(specs) {
  const opts = specs.map(([text, { selected = false, gated = false, effective = true, ariaDisabled = null, disabled = false } = {}]) => {
    const classes = new Set(selected ? ['selected'] : []);
    const o = {
      textContent: text,
      disabled,
      clicks: 0,
      attrs: ariaDisabled == null ? {} : { 'aria-disabled': ariaDisabled },
      classes,
      getAttribute(name) { return this.attrs[name] ?? null; },
      classList: { contains(name) { return classes.has(name); } },
      click() {
        o.clicks++;
        if (effective) {
          for (const other of opts) other.classes.delete('selected');
          classes.add('selected');
        }
      },
    };
    o.gated = gated;
    return o;
  });
  let queries = 0;
  return {
    opts,
    get queries() { return queries; },
    container: { querySelectorAll() { queries++; return opts; } },
  };
}

test('autoHighRes unlogged: highest option marked 登录即享 is never clicked, best free selected option causes zero actions', () => {
  const env = createEnv();
  const dom = makeOptions([
    ['高清 1080P 登录即享', { gated: true }],
    ['高清 720P', { selected: true }],
    ['标清 540P', { selected: false }],
  ]);
  for (let i = 0; i < 100; i++) assert.equal(env.obj.checkResolution(dom.container), false);
  assert.equal(dom.opts[0].clicks, 0, 'login-gated tier must not open the login dialog');
  assert.equal(dom.opts[1].clicks, 0, 'already selected best free tier needs no click');
  assert.equal(env.obj.notificationManager.messages.length, 0);
  assert.equal(env.obj.resolutionAttempted, true);
  assert.equal(dom.queries, 1, 'later 300ms ticks return before scanning options');
});

test('autoHighRes unlogged: picks highest free tier once, confirms by selected state, no repeats or login popup', () => {
  const env = createEnv();
  const dom = makeOptions([
    ['高清 1080P 登录即享', { gated: true }],
    ['高清 720P', { selected: false }],
    ['标清 540P', { selected: true }],
  ]);
  assert.equal(env.obj.checkResolution(dom.container), true);
  assert.equal(dom.opts[0].clicks, 0);
  assert.equal(dom.opts[1].clicks, 1);
  assert.equal(dom.opts[1].classes.has('selected'), true);
  assert.equal(env.obj.notificationManager.messages.length, 1);
  assert.match(env.obj.notificationManager.messages[0], /正在切换至最高档/);
  for (let i = 0; i < 100; i++) assert.equal(env.obj.checkResolution(dom.container), false);
  assert.equal(dom.opts[1].clicks, 1);
  assert.equal(env.obj.notificationManager.messages.length, 1);
  assert.equal(dom.queries, 1);
});

test('autoHighRes click that does not stick: one attempt, one notice per video; new video resets once', () => {
  const env = createEnv();
  const dom = makeOptions([['高清 1080P', { effective: false }], ['高清 720P', { selected: true }]]);
  assert.equal(env.obj.checkResolution(dom.container), true);
  assert.equal(dom.opts[0].clicks, 1);
  assert.equal(env.obj.notificationManager.messages.length, 1);
  for (let i = 0; i < 100; i++) assert.equal(env.obj.checkResolution(dom.container), false);
  assert.equal(dom.opts[0].clicks, 1, 'ineffective click must not loop every 300ms');
  assert.equal(env.obj.notificationManager.messages.length, 1);
  assert.equal(dom.queries, 1);

  env.obj.reset();
  assert.equal(env.obj.checkResolution(dom.container), true);
  assert.equal(dom.opts[0].clicks, 2, 'a genuinely new video may try once again');
  assert.equal(env.obj.notificationManager.messages.length, 2);
});

test('autoHighRes all tiers login-gated: no click and no UI spam', () => {
  const env = createEnv();
  const dom = makeOptions([
    ['超清 4K 登录即享', { gated: true }],
    ['高清 1080P 登录即享', { gated: true }],
  ]);
  for (let i = 0; i < 50; i++) assert.equal(env.obj.checkResolution(dom.container), false);
  assert.equal(dom.opts.reduce((sum, o) => sum + o.clicks, 0), 0);
  assert.equal(env.obj.notificationManager.messages.length, 0);
  assert.equal(env.obj.resolutionAttempted, true);
  assert.equal(env.obj.config.isEnabled('autoHighRes'), true, 'do not silently turn off the user setting');
});

test('autoHighRes free 4K: one click and request-based notice, auto toggled off once without claiming confirmed lock', () => {
  const env = createEnv();
  const dom = makeOptions([['超清 4K', { effective: false }], ['高清 1080P', { selected: true }]]);
  assert.equal(env.obj.checkResolution(dom.container), true);
  assert.equal(dom.opts[0].clicks, 1);
  assert.equal(env.state.autoHighRes, false);
  assert.equal(env.ui.toggleUpdates.length, 1);
  assert.equal(env.obj.notificationManager.messages.length, 2);
  assert.match(env.obj.notificationManager.messages[1], /已请求 4K/);
  assert.equal(env.obj.checkResolution(dom.container), false);
  assert.equal(dom.opts[0].clicks, 1);
});

test('onlyResolution: login-gated target is skipped once, never clicked; free target is attempted once', () => {
  const env = createEnv({ auto: false, only: true, target: '4K' });
  const gated = makeOptions([['超清 4K 登录即享', { gated: true }], ['高清 1080P', { selected: true }]]);
  assert.equal(env.obj.checkResolution(gated.container), true);
  for (let i = 0; i < 50; i++) assert.equal(env.obj.checkResolution(gated.container), false);
  assert.equal(gated.opts[0].clicks, 0);
  assert.equal(env.obj.videoController.skips.length, 1, 'cannot obtain target: skip the video once');
  assert.equal(gated.queries, 1);

  env.obj.reset();
  const free = makeOptions([['超清 4K', { effective: false }], ['高清 1080P', { selected: true }]]);
  assert.equal(env.obj.checkResolution(free.container), true);
  assert.equal(free.opts[0].clicks, 1);
  assert.equal(env.obj.notificationManager.messages.length, 1);
  for (let i = 0; i < 50; i++) assert.equal(env.obj.checkResolution(free.container), false);
  assert.equal(free.opts[0].clicks, 1);
  assert.equal(env.obj.notificationManager.messages.length, 1);
  assert.equal(free.queries, 1);
});

test('onlyResolution: target absent from mounted options skips once and never clicks lower tiers', () => {
  const env = createEnv({ auto: false, only: true, target: '4K' });
  const dom = makeOptions([['高清 1080P', { selected: true }], ['高清 720P']]);
  assert.equal(env.obj.checkResolution(dom.container), true);
  assert.equal(dom.opts[0].clicks, 0);
  assert.equal(dom.opts[1].clicks, 0);
  assert.equal(env.obj.videoController.skips.length, 1, 'mounted menu without target must skip the video');
  assert.equal(env.obj.resolutionAttempted, true);
  for (let i = 0; i < 50; i++) assert.equal(env.obj.checkResolution(dom.container), false);
  assert.equal(env.obj.videoController.skips.length, 1, 'terminal state must not skip twice');
  assert.equal(dom.queries, 1);
});
