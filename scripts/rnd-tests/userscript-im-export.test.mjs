// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.resolve(__dirname, '../../app/userscripts/27-im-chat-export.user.js');

function loadExportApi(overrides = {}) {
  const code = fs.readFileSync(scriptPath, 'utf8');
  const doc = Object.assign({
    readyState: 'loading',
    documentElement: { appendChild() {} },
    head: { appendChild() {} },
    body: null,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, appendChild() {}, querySelector: () => null, setAttribute() {} })
  }, overrides.document || {});
  const window = Object.assign({
    top: null,
    self: null,
    document: doc,
    location: { pathname: '/chat', href: 'https://www.douyin.com/chat' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {}
  }, overrides.window || {});
  window.top = window;
  window.self = window;
  const ctx = vm.createContext({
    window, document: doc, localStorage: window.localStorage, setTimeout, clearTimeout,
    setInterval: window.setInterval, clearInterval: window.clearInterval, console, Date, Map, Set, Array, Object, Number, String, JSON, Math,
    ...(overrides.globals || {})
  });
  vm.runInContext(code, ctx);
  return window.__DWD_IM_EXPORT__;
}

test('27-im-chat-export: sanitizeFilename strips Windows illegal chars and trailing dots/spaces', () => {
  const api = loadExportApi();
  assert.equal(api.sanitizeFilename('a\\b/c:d*e?f"g<h>i|j. '), 'a_b_c_d_e_f_g_h_i_j');
  assert.equal(api.sanitizeFilename('   ...  ', 'fallback'), 'fallback');
  assert.ok(api.sanitizeFilename('x'.repeat(120)).length <= 80);
});

test('27-im-chat-export: toTimestampMs normalizes seconds, ms, Date, string, and Long', () => {
  const api = loadExportApi();
  const ms = 1766620800000;
  assert.equal(api.toTimestampMs(ms), ms);
  assert.equal(api.toTimestampMs(ms / 1000), ms);
  assert.equal(api.toTimestampMs(new Date(ms)), ms);
  assert.equal(api.toTimestampMs(String(ms)), ms);
  // protobufjs Long representation of 1766620800000
  const hi = Math.floor(ms / 4294967296);
  const lo = ms - hi * 4294967296;
  assert.equal(api.toTimestampMs({ low: lo, high: hi }), ms);
  assert.equal(api.toTimestampMs(null), 0);
});

test('27-im-chat-export: normalizeMessage handles all key types, isSelf, and status=2 reactions', () => {
  const api = loadExportApi();
  const sys = api.normalizeMessage({
    serverId: 'm1',
    type: 1,
    createdAt: 1766620800000,
    content: JSON.stringify({
      tips: '{{1}}赞了你分享的 {{2}}',
      template: [
        { key: 1, name: '对方', extra: { use_peer_user_name: '1' } },
        { key: 2, name: '视频' }
      ]
    })
  }, 'me', '小明');
  assert.equal(sys.kind, 'system');
  assert.equal(sys.text, '小明赞了你分享的视频');

  // Even if rawMsg.isMyMessage is erroneously true, real sender UID comparison wins.
  const peerMsg = api.normalizeMessage({
    serverId: 'm1b',
    type: 7,
    sender: 'peer_uid',
    isMyMessage: true,
    createdAt: 1766620830000,
    content: JSON.stringify({ text: '对方发言' })
  }, 'me_uid', '小明');
  assert.equal(peerMsg.isSelf, false);
  assert.equal(peerMsg.senderLabel, '小明');

  const txt = api.normalizeMessage({
    serverId: 'm2',
    type: 7,
    sender: 'me',
    createdAt: 1766620860000,
    content: JSON.stringify({ text: '你好' }),
    property: {
      'se:[比心]': [{ status: 2, deleted: 0, userId: 'me' }],
      'e:angry': [{ status: 1, deleted: 0, userId: 'peer' }],
      'se:[已删]': [{ status: 2, deleted: 1, userId: 'me' }],
      'se:[停用]': [{ status: 0, deleted: 0, userId: 'me' }]
    }
  }, 'me');
  assert.equal(txt.kind, 'text');
  assert.equal(txt.isSelf, true);
  assert.equal(txt.reactions.length, 2);

  const share = api.normalizeMessage({
    serverId: 'm3',
    type: 8,
    sender: 'peer',
    createdAt: 1766620920000,
    content: JSON.stringify({
      itemId: '7450000000000000001',
      uid: '7658515951755674661',
      content_title: '风景测试',
      content_name: '作者A',
      cover_url: { url_list: ['https://p26-sign.douyinpic.com/cover.jpg'] }
    })
  }, 'me', '小明');
  assert.equal(share.kind, 'share');
  assert.equal(share.isSelf, false);
  assert.equal(share.share.authorUid, '7658515951755674661');
  assert.equal(share.share.cover, 'https://p26-sign.douyinpic.com/cover.jpg');
  assert.ok(share.share.url.includes('7450000000000000001'));
  assert.ok(share.text.includes('风景测试'));

  const quote = api.normalizeMessage({
    serverId: 'm4',
    type: 105,
    createdAt: 1766620980000,
    content: JSON.stringify({ comment: '赞同', comment_user_name: 'Bob', aweme_title: '原视频' })
  }, 'me');
  assert.equal(quote.kind, 'quote');
  assert.ok(quote.text.includes('赞同'));

  const rec = api.normalizeMessage({ serverId: 'm5', type: 7, isMyMessage: false, isRecalled: true, createdAt: 1766621000000, content: '{}' }, 'me');
  assert.equal(rec.kind, 'recalled');
  assert.equal(rec.text, '[对方撤回了一条消息]');
});

test('27-im-chat-export: dedupeAndSort, range/anchor/incremental filters, and early stop', () => {
  const api = loadExportApi();
  const base = Date.parse('2026-12-23T23:55:00Z');
  const msgs = [
    { id: '1', ts: base, isSelf: true, kind: 'text', text: 'd1', reactions: [] },
    { id: '2', ts: base + 10 * 60000, isSelf: false, kind: 'share', text: '[分享视频] v', reactions: [] },
    { id: '2', ts: base + 10 * 60000, isSelf: false, kind: 'share', text: '[分享视频] v', reactions: [{ name: '[比心]', count: 1 }] },
    { id: '3', ts: base + 20 * 60000, isSelf: true, kind: 'text', text: 'd2', reactions: [] },
    { id: '4', ts: base + 30 * 60000, isSelf: false, kind: 'text', text: 'd3', reactions: [] }
  ];
  const deduped = api.dedupeAndSort(msgs);
  assert.equal(deduped.length, 4);
  assert.equal(deduped[1].reactions.length, 1);

  // Cross-day time range (reversed input auto-corrected)
  const r = api.filterMessages(deduped, { mode: 'range', startMs: base + 25 * 60000, endMs: base + 5 * 60000 });
  assert.deepEqual(Array.from(r.map((m) => m.id)), ['2', '3']);

  // Out-of-order anchors auto-corrected & inclusive
  const a = api.filterMessages(deduped, { mode: 'anchors', anchorA: { id: '4', ts: base + 30 * 60000 }, anchorB: { id: '2', ts: base + 10 * 60000 } });
  assert.deepEqual(Array.from(a.map((m) => m.id)), ['2', '3', '4']);

  // Sender + type + incremental filters
  assert.deepEqual(Array.from(api.filterMessages(deduped, { senderFilter: 'self' }).map((m) => m.id)), ['1', '3']);
  assert.deepEqual(Array.from(api.filterMessages(deduped, { typeFilter: 'share' }).map((m) => m.id)), ['2']);
  assert.deepEqual(Array.from(api.filterMessages(deduped, { incremental: true, lastExportedId: '2' }).map((m) => m.id)), ['3', '4']);

  // Early stop checks
  const map = new Map(deduped.map((m) => [m.id, m]));
  assert.equal(api.shouldEarlyStop(map, { mode: 'all' }), false);
  assert.equal(api.shouldEarlyStop(map, { mode: 'range', startMs: base + 5 * 60000 }), true);
  assert.equal(api.shouldEarlyStop(map, { mode: 'anchors', anchorA: { id: '4', ts: 0 }, anchorB: { id: '2', ts: 0 } }), true);
  assert.equal(api.shouldEarlyStop(map, { mode: 'all', incremental: true, lastExportedId: '3' }), true);
});

test('27-im-chat-export: serializeMessages supports md, txt, json, and escaped html', () => {
  const api = loadExportApi();
  const sample = [
    { id: '1', ts: Date.parse('2026-12-23T10:00:00Z'), timeText: '2026-12-23 18:00:00', isSelf: true, senderLabel: '我', kind: 'text', text: '<script>x</script>', reactions: [{ name: '[比心]', count: 2 }] }
  ];
  const md = api.serializeMessages(sample, 'md', { peerName: '张三' });
  assert.ok(md.includes('## 2026-12-23'));
  assert.ok(md.includes('[比心]×2'));
  const txt = api.serializeMessages(sample, 'txt', { peerName: '张三' });
  assert.ok(txt.includes('我: <script>x</script>'));
  const j = JSON.parse(api.serializeMessages(sample, 'json', { peerName: '张三', convId: 'c1' }));
  assert.equal(j.count, 1);
  assert.equal(j.conversationId, 'c1');
  const html = api.serializeMessages(sample, 'html', { peerName: '张三' });
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'));
  assert.ok(html.includes('msg self'));
});

test('27-im-chat-export: resolveMyUserIdFromConv works regardless of UID numeric ordering', () => {
  const api = loadExportApi();
  // Peer UID smaller than self UID (张习雯 case)
  assert.equal(api.resolveMyUserIdFromConv('0:1:2056523129300091:3224185758296365', '2056523129300091'), '3224185758296365');
  // Peer UID larger than self UID (撲街仔黃博文 case)
  assert.equal(api.resolveMyUserIdFromConv('0:1:3224185758296365:4459214847358471', '4459214847358471'), '3224185758296365');
  // Invalid or unmatched
  assert.equal(api.resolveMyUserIdFromConv('0:1:111:222', '999'), '');
  assert.equal(api.resolveMyUserIdFromConv('', '222'), '');
});

test('27-im-chat-export: history stepping advances 0.75 * clientHeight and keeps 25% overlap', () => {
  const api = loadExportApi();
  // column-reverse: scrollTop goes negative; 800px viewport, 10px overlap budget checks
  const rev = { clientHeight: 800, scrollHeight: 10000, scrollTop: 0, dispatchEvent() {} };
  const first = api.scrollTowardHistory(rev, true);
  assert.equal(first.step, 600);
  assert.equal(first.before, 0);
  assert.equal(first.after, -600);
  assert.equal(first.moved, 600);
  assert.equal(rev.clientHeight - first.moved, 200); // 25% of viewport still overlaps previous screen
  assert.equal(api.atHistoryBoundary(rev, true), false);

  const second = api.scrollTowardHistory(rev, true);
  assert.equal(second.before, -600);
  assert.equal(second.after, -1200);
  assert.equal(second.moved, 600);
  assert.equal(rev.scrollTop, -1200);

  // Near the oldest end the step clamps to the real boundary and reports the actual movement.
  const revNearEnd = { clientHeight: 800, scrollHeight: 1000, scrollTop: 0, dispatchEvent() {} };
  const clamp = api.scrollTowardHistory(revNearEnd, true);
  assert.equal(clamp.after, -200);
  assert.equal(clamp.moved, 200);
  assert.equal(api.atHistoryBoundary(revNearEnd, true), true);
  const stuck = api.scrollTowardHistory(revNearEnd, true);
  assert.equal(stuck.moved, 0);
  assert.equal(stuck.after, -200);

  // normal flow: scrollTop decreases toward 0; boundary tolerance is +/-2px.
  const normal = { clientHeight: 800, scrollHeight: 10000, scrollTop: 5000, dispatchEvent() {} };
  const fwd = api.scrollTowardHistory(normal, false);
  assert.equal(fwd.step, 600);
  assert.equal(fwd.after, 4400);
  assert.equal(fwd.moved, 600);
  normal.scrollTop = 100;
  const fwdClamp = api.scrollTowardHistory(normal, false);
  assert.equal(fwdClamp.after, 0);
  assert.equal(fwdClamp.moved, 100);
  assert.equal(api.atHistoryBoundary(normal, false), true);
  normal.scrollTop = 1.5;
  assert.equal(api.atHistoryBoundary(normal, false), true);
  normal.scrollTop = 3;
  assert.equal(api.atHistoryBoundary(normal, false), false);
});

test('27-im-chat-export: scroll wait is compressed by real scrollTop movement and boundary growth', async () => {
  // The default sandbox stubs setInterval so boot() cannot leak timers; this test needs real timers for the async wait.
  const api = loadExportApi({ globals: { setInterval, clearInterval } });
  api.setConfig({ scrollThrottleMs: 40 });

  // No movement + not at boundary => no fixed timeout burn.
  const idle = { clientHeight: 800, scrollHeight: 10000, scrollTop: -600, isConnected: true };
  let t = Date.now();
  const idleRes = await api.waitForScrollGrowth(idle, 10000, 300, -600, false, 0);
  let elapsed = Date.now() - t;
  assert.equal(idleRes.moved, 0);
  assert.ok(elapsed < 35, `idle wait took ${elapsed}ms`);

  // Real movement => settles after the configured quiet window, far below the 300ms cap.
  const moving = { clientHeight: 800, scrollHeight: 10000, scrollTop: -600, isConnected: true };
  t = Date.now();
  const moveRes = await api.waitForScrollGrowth(moving, 10000, 300, 0, false, 600);
  elapsed = Date.now() - t;
  assert.equal(moveRes.moved, 600);
  assert.ok(elapsed >= 35 && elapsed < 280, `moving wait took ${elapsed}ms`);

  // At the boundary with no growth the lazy-load timeout is still honoured.
  const boundary = { clientHeight: 800, scrollHeight: 1000, scrollTop: -200, isConnected: true };
  t = Date.now();
  const noGrow = await api.waitForScrollGrowth(boundary, 1000, 120, -200, true, 0);
  elapsed = Date.now() - t;
  assert.equal(noGrow.heightGrew, false);
  assert.ok(elapsed >= 110, `boundary wait returned too early: ${elapsed}ms`);

  // History arrives mid-wait: height growth (>4px) + scroll anchor movement finishes early.
  const growing = { clientHeight: 800, scrollHeight: 1000, scrollTop: -200, isConnected: true };
  const growthTimer = setTimeout(() => {
    growing.scrollHeight = 1400;
    growing.scrollTop = -600;
  }, 30);
  t = Date.now();
  const grew = await api.waitForScrollGrowth(growing, 1000, 600, -200, true, 0);
  elapsed = Date.now() - t;
  clearTimeout(growthTimer);
  assert.equal(grew.heightChanged, true);
  assert.equal(grew.heightGrew, true);
  assert.equal(grew.moved, 400);
  assert.ok(elapsed < 450, `growth wait did not compress: ${elapsed}ms`);

  // A shrink caused by row recycling is not treated as history growth.
  const shrinking = { clientHeight: 800, scrollHeight: 1000, scrollTop: -200, isConnected: true };
  const shrinkTimer = setTimeout(() => { shrinking.scrollHeight = 900; shrinking.scrollTop = -100; }, 20);
  const shrank = await api.waitForScrollGrowth(shrinking, 1000, 200, -200, true, 0);
  clearTimeout(shrinkTimer);
  assert.equal(shrank.heightChanged, true);
  assert.equal(shrank.heightGrew, false);
});

test('27-im-chat-export: classifyRunTermination reports all four normal stop reasons', () => {
  const api = loadExportApi();
  assert.equal(api.classifyRunTermination({ cancel: true, earlyStop: true, noNewCount: 5, page: 2000 }), 'cancelled');
  assert.equal(api.classifyRunTermination({ earlyStop: true }), 'anchors_found');
  assert.equal(api.classifyRunTermination({ earlyStop: true, earlyStopReason: 'range_reached' }), 'range_reached');
  assert.equal(api.classifyRunTermination({ earlyStop: true, earlyStopReason: 'incremental_reached' }), 'incremental_reached');
  assert.equal(api.classifyRunTermination({ noNewCount: 5, page: 10 }), 'reached_boundary');
  assert.equal(api.classifyRunTermination({ zeroAddedStreak: 15, page: 10 }), 'reached_boundary');
  assert.equal(api.classifyRunTermination({ noNewCount: 5, page: 2000 }), 'reached_boundary');
  assert.equal(api.classifyRunTermination({ noNewCount: 2, page: 2000 }), 'hit_max_pages');
  assert.equal(api.classifyRunTermination({ noNewCount: 0, page: 3 }), 'error');
});

test('27-im-chat-export: exported summaries include termination reason when available', () => {
  const api = loadExportApi();
  const sample = [
    { id: '1', ts: Date.parse('2026-12-23T10:00:00Z'), timeText: '2026-12-23 18:00:00', isSelf: true, senderLabel: '我', kind: 'text', text: 'hi', reactions: [] }
  ];
  const meta = { peerName: '张三', convId: 'c1', termination: 'reached_boundary' };
  assert.ok(api.serializeMessages(sample, 'md', meta).includes('终止原因：reached_boundary'));
  assert.ok(api.serializeMessages(sample, 'txt', meta).includes('[终止原因：reached_boundary]'));
  assert.ok(api.serializeMessages(sample, 'html', meta).includes('终止原因：reached_boundary'));
  assert.equal(JSON.parse(api.serializeMessages(sample, 'json', meta)).termination, 'reached_boundary');
  // Without meta.termination the output remains backward compatible (empty field / no line).
  assert.equal(JSON.parse(api.serializeMessages(sample, 'json', { peerName: '张三' })).termination, '');
  assert.ok(!api.serializeMessages(sample, 'md', { peerName: '张三' }).includes('终止原因'));
});

test('27-im-chat-export: runCollect stops at reached_boundary, logs reason, and exposes lastRun summary', async () => {
  const scrollEl = {
    clientHeight: 800, scrollHeight: 4000, scrollTop: 0, isConnected: true,
    querySelectorAll: () => [], querySelector: () => null, dispatchEvent() {}
  };
  const wrapper = { querySelectorAll: () => [], querySelector: () => null };
  const logs = [];
  const api = loadExportApi({
    document: {
      querySelector(sel) {
        if (sel === '.messageMessageListlist') return scrollEl;
        if (sel === '.messageMessageListwrapper') return wrapper;
        return null;
      }
    },
    globals: {
      setInterval, clearInterval,
      getComputedStyle: () => ({ flexDirection: 'column-reverse' }),
      console: { info: (...args) => logs.push(args.join(' ')), error() {}, warn() {}, log() {} }
    }
  });
  api.setConfig({ scrollThrottleMs: 40 });
  assert.equal(api.getLastRun(), null);
  await api.runCollect();
  const run = api.getLastRun();
  assert.ok(run);
  assert.equal(run.termination, 'reached_boundary');
  assert.equal(run.pages, 10); // 5 full 600px steps + 200px clamp + 5 quiet boundary rounds
  assert.equal(run.collected, 0);
  assert.equal(run.stepRatio, 0.75);
  assert.equal(run.boundaryRounds, 5);
  assert.ok(run.boundaryWaitMs >= 900 * 5);
  assert.ok(run.elapsedMs >= run.boundaryWaitMs);
  assert.ok(run.avgMsPerPage > 0);
  assert.equal(run.oldestTs, 0);
  assert.equal(run.newestTs, 0);
  assert.ok(Array.isArray(run.samples));
  assert.equal(typeof run.zeroAddedStreak, 'number');
  assert.ok(logs.some((l) => l.includes('[DWD-IMEXP]') && l.includes('reached_boundary')));
  // Scroll position is restored after the run.
  assert.equal(scrollEl.scrollTop, 0);
});
