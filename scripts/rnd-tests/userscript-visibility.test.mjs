// SPDX-License-Identifier: MIT
// Real-runtime regression: feed-live slides are tall cards. A few visible pixels
// during slide-in/out must not count as "ready" or the enhancer clicks too early
// and then mistakes the old card's remnant for a live card still on screen.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLiveSkipEnv, loadUserscript, makeElement } from './userscript-harness.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '..', '..');
const U = loadUserscript(path.join(repoRoot, 'app', 'userscripts', '10-frequenk-enhancer.user.js'));

// Observed in the real WebView2 feed: viewport 1707x996, live card 1479x929, left=160.
function setCardTop(card, top) {
  const width = 1479;
  const height = 929;
  const left = 160;
  card.getBoundingClientRect = () => ({
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  });
}

test('real geometry: slide-in sliver does not click; settled card clicks once; slide-out confirms and never clicks again', () => {
  const env = createLiveSkipEnv(U, { mode: 'click' });
  const { obj, liveCard, skipLiveCalls, clock } = env;
  setCardTop(liveCard, 917); // only 79px visible while entering, old predicate says visible

  obj.mainLoop();
  assert.equal(skipLiveCalls.length, 0, 'must not click during slide-in animation');
  assert.equal(obj.liveSkip.pending, false);

  clock.advance(300);
  setCardTop(liveCard, 552); // about 48% visible, still animating
  obj.mainLoop();
  assert.equal(skipLiveCalls.length, 0);

  clock.advance(300);
  setCardTop(liveCard, 56); // settled fully inside viewport, as observed in real runtime
  obj.mainLoop();
  assert.equal(skipLiveCalls.length, 1, 'settled card triggers exactly one native click');
  assert.equal(skipLiveCalls[0].quiet, false);
  assert.equal(obj.liveSkip.attempts, 1);
  assert.equal(obj.liveSkip.pending, true);
  assert.equal(obj.statsTracker.count('skipLiveCount'), 0, 'not counted until departure is observed');

  clock.advance(300);
  setCardTop(liveCard, -88); // leaving: 841/929 = 90.5% still visible
  obj.mainLoop();
  assert.equal(skipLiveCalls.length, 1, 'inside confirmation window no duplicate click');
  assert.equal(obj.liveSkip.pending, true);

  clock.advance(300);
  setCardTop(liveCard, -739); // mostly off-screen: 190/929 = 20.5%
  obj.mainLoop();
  assert.equal(obj.statsTracker.count('skipLiveCount'), 1, 'departure confirms the prior click once');
  assert.equal(obj.liveSkip.pending, false);
  assert.equal(obj.liveSkip.container, null);

  // The old buggy code still saw the remnant (top=-885,bottom=44) as visible,
  // waited 1s and clicked again, advancing a normal video. It must never happen.
  clock.advance(300);
  setCardTop(liveCard, -885);
  obj.mainLoop();
  clock.advance(1000);
  obj.mainLoop();
  assert.equal(skipLiveCalls.length, 1, 'no third click on the normal video after live left');
  assert.equal(obj.statsTracker.count('skipLiveCount'), 1, 'no duplicate success count');
});

test('real geometry: same DOM node reused for a consecutive live card is skipped again after content signature changes', () => {
  const env = createLiveSkipEnv(U, { mode: 'click' });
  const { obj, liveCard, skipLiveCalls, clock } = env;
  setCardTop(liveCard, 56);
  obj.mainLoop();
  assert.equal(skipLiveCalls.length, 1);
  assert.equal(obj.liveSkip.pending, true);

  clock.advance(300);
  liveCard.innerText = '主播B 进入直播间 直播中';
  liveCard.textContent = liveCard.innerText;
  obj.mainLoop();
  assert.equal(obj.statsTracker.count('skipLiveCount'), 1, 'new content confirms previous live');
  assert.equal(skipLiveCalls.length, 1, 'new live waits for next tick');
  assert.equal(obj.liveSkip.attempts, 0);

  clock.advance(300);
  obj.mainLoop();
  assert.equal(skipLiveCalls.length, 2, 'same DOM node with new signature gets a fresh click');
  assert.equal(skipLiveCalls[1].quiet, false);
  assert.equal(obj.liveSkip.attempts, 1);
  assert.equal(obj.liveSkip.pending, true);

  clock.advance(300);
  setCardTop(liveCard, -739);
  obj.mainLoop();
  assert.equal(obj.statsTracker.count('skipLiveCount'), 2);
  assert.equal(skipLiveCalls.length, 2, 'no extra clicks for the departed second live');
});

test('performance gate: ordinary video without a substantially visible live card skips the full div,span text scan', () => {
  const env = createLiveSkipEnv(U, { mode: 'click', liveCardElements: [] });
  const originalQuery = env.document.querySelectorAll;
  const selectors = [];
  env.document.querySelectorAll = (selector) => {
    selectors.push(selector);
    return originalQuery(selector);
  };
  env.obj.mainLoop();
  assert.ok(selectors.includes("[data-e2e='feed-live']"), 'cheap live-card gate is queried');
  assert.equal(selectors.includes('div,span'), false, 'full-page text scan is not executed');
  assert.equal(env.skipLiveCalls.length, 0);
});

test('DOM ancestry: nested wrappers that also contain the live call-to-action must not hide its innermost span', () => {
  const env = createLiveSkipEnv(U, { mode: 'click' });
  const { obj, liveSpan, liveCard, skipLiveCalls } = env;
  // Real Douyin DOM: the visible span is nested inside several div wrappers
  // whose textContent also includes "进入直播间". Keep only the innermost match.
  const outer = makeElement({ text: '推荐 直播中 进入直播间 主播', visible: true });
  const middle = makeElement({ text: '点击或按 进入直播间', visible: true });
  outer.contains = (el) => el === outer || el === middle || el === liveSpan;
  middle.contains = (el) => el === middle || el === liveSpan;
  liveSpan.contains = (el) => el === liveSpan;
  const originalQuery = env.document.querySelectorAll;
  env.document.querySelectorAll = (selector) => {
    if (selector === 'div,span') return [outer, middle, liveSpan];
    return originalQuery(selector);
  };

  obj.mainLoop();
  assert.equal(obj.currentLiveContainer, liveCard, 'visible innermost span must resolve to its feed-live card');
  assert.equal(obj.lastVideoUrl, '直播');
  assert.equal(skipLiveCalls.length, 1, 'settled live card behind nested wrappers must trigger one skip');
});
