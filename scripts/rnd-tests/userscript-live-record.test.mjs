// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.resolve(__dirname, '../../app/userscripts/29-live-record.user.js');

function loadLiveRecApi(prefs = {}) {
  const source = fs.readFileSync(scriptPath, 'utf8');
  const noop = () => {};
  const sandbox = {
    console,
    URL,
    Date,
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    CustomEvent: function CustomEvent(type, init) {
      this.type = type;
      this.detail = init && init.detail;
    },
    location: {
      hostname: 'live.douyin.com',
      pathname: '/97085749',
      href: 'https://live.douyin.com/97085749'
    },
    performance: {
      getEntriesByType: () => []
    },
    document: {
      readyState: 'complete',
      title: '测试主播的抖音直播间 - 抖音直播',
      head: { appendChild: noop },
      documentElement: { appendChild: noop },
      body: { appendChild: noop },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({
        style: {},
        classList: { add: noop, remove: noop, toggle: noop },
        setAttribute: noop,
        addEventListener: noop,
        appendChild: noop
      }),
      addEventListener: noop
    },
    window: null
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox.window;
  sandbox.window.self = sandbox.window;
  sandbox.window.__DY_PREFS = prefs;
  sandbox.window.__DWD_DOCK__ = {
    register: () => ({}),
    update: noop,
    setPopupOpen: noop
  };
  sandbox.window.addEventListener = noop;
  sandbox.window.dispatchEvent = noop;

  vm.runInNewContext(source, sandbox, { filename: '29-live-record.user.js' });
  return sandbox.window.__DWD_LIVE_REC__;
}

test('29-live-record: selects preferred quality and auto-degrades when missing', () => {
  const api = loadLiveRecApi({ liveRecordQuality: 'origin' });
  const tiers = Object.create(null);
  api.extractFromStreamUrlObj({
    flv_pull_url: {
      FULL_HD1: 'https://pull-flv.douyinliving.com/stage/s_uhd.flv?biz_vbitrate=6000000',
      HD1: 'https://pull-flv.douyinliving.com/stage/s_hd.flv?biz_vbitrate=3000000',
      SD1: 'https://pull-flv.douyinliving.com/stage/s_sd.flv?biz_vbitrate=1500000'
    },
    hls_pull_url_map: {
      ORIGIN: 'https://pull-hls.douyinliving.com/stage/s_origin.m3u8'
    }
  }, tiers);

  assert.equal(api.getPreferredQuality(), 'origin');
  const picked = api.selectFlvStream(tiers, 'origin');
  assert.ok(picked);
  assert.equal(picked.quality, 'uhd');
  assert.equal(picked.degraded, true);
  assert.match(picked.url, /s_uhd\.flv/);

  const pickedHd = api.selectFlvStream(tiers, 'hd');
  assert.equal(pickedHd.quality, 'hd');
  assert.equal(pickedHd.degraded, false);
});

test('29-live-record: extracts origin FLV from live_core_sdk_data stream_data and ignores HLS', () => {
  const api = loadLiveRecApi({ liveRecordQuality: 'origin' });
  const tiers = Object.create(null);
  const streamData = JSON.stringify({
    data: {
      origin: {
        main: {
          flv: 'https://pull-flv.douyinliving.com/fantasy/s_or.flv?biz_quality=origin&biz_resolution=3840x2160',
          hls: 'https://pull-hls.douyinliving.com/fantasy/s_or.m3u8',
          sdk_params: JSON.stringify({ resolution: '3840x2160', vbitrate: 12000000 })
        }
      },
      hd: {
        main: {
          flv: '',
          hls: 'https://pull-hls.douyinliving.com/fantasy/s_hd.m3u8'
        }
      }
    }
  });
  api.extractFromStreamData(streamData, tiers);
  assert.ok(tiers.origin);
  assert.equal(tiers.hd, undefined, 'HLS-only tier must be ignored');
  const picked = api.selectFlvStream(tiers, 'origin');
  assert.equal(picked.quality, 'origin');
  assert.equal(picked.degraded, false);
  assert.equal(picked.resolution, '3840x2160');
});

test('29-live-record: formatters produce clean human-readable output', () => {
  const api = loadLiveRecApi();
  assert.equal(api.formatBytes(1536), '2 KB');
  assert.equal(api.formatBytes(10 * 1024 * 1024), '10.0 MB');
  assert.equal(api.formatDuration(65000), '01:05');
  assert.equal(api.formatDuration(3661000), '01:01:01');
  assert.match(api.formatLocalTimestamp(new Date(2026, 11, 31, 19, 30, 5)), /^20261231_193005$/);
});
