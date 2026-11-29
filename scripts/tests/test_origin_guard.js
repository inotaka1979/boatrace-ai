#!/usr/bin/env node
/**
 * 配信元が応答しない時に、端末の控えを消さない（2026-11-29）
 *
 * 2026-11-29 の朝、配信元 (GitHub Pages) が 404 を返している間に「更新」/「再試行」(hardReload) を押すと、
 * 控え (caches) と service worker を消してから読み込み直すので 404 の画面になり、以後は圏外にしても
 * 開けなくなった。下メニューの「更新」(forceRefresh) も控えを全部消していた。
 * 同じ朝、Worker が読めない状態では、同じサイトに置いてある前日の番組表を採用して上流に進まなかった。
 *
 *   node scripts/tests/test_origin_guard.js
 */
'use strict';

const { makeCtx } = require('./_vm_harness');

const WORKER = 'https://boatrace-scrape-trigger.inotaka1979.workers.dev';
const OPENAPI = 'https://boatraceopenapi.github.io';

function jsonResp(obj, status) {
  const s = status || 200;
  return { ok: s >= 200 && s < 300, status: s, json: async () => obj, text: async () => JSON.stringify(obj) };
}

// アプリを読み込み、通信・caches・service worker・location を差し替える
function setup(net) {
  const ctx = makeCtx();
  ctx.console = { log() {}, info() {}, warn() {}, error() {}, debug() {} }; // 取得失敗の警告などは、このテストでは出さない
  const log = { fetch: [], cacheKeys: 0, cacheDeletes: [], unregister: 0, purge: 0, assign: [], banner: 0 };
  const els = {
    apiHealthBanner: { style: {} },
    apiHealthMsg: { textContent: '' },
    navRefresh: { disabled: false, innerHTML: '更新' },
  };
  const baseGet = ctx.document.getElementById;
  ctx.document.getElementById = (id) => els[id] || baseGet(id);
  ctx.caches = {
    keys: async () => {
      log.cacheKeys++;
      return ['br-oracle-abc', 'br-oracle-cdn-v1'];
    },
    delete: async (k) => {
      log.cacheDeletes.push(k);
      return true;
    },
  };
  let onMsg = null;
  ctx.navigator.serviceWorker = {
    controller: {
      postMessage: (m) => {
        if (m === 'PURGE_ALL') {
          log.purge++;
          if (onMsg) onMsg({ data: { type: 'PURGED' } });
        }
      },
    },
    addEventListener: (type, fn) => {
      if (type === 'message') onMsg = fn;
    },
    removeEventListener: () => {},
    getRegistrations: async () => [
      {
        unregister: async () => {
          log.unregister++;
          return true;
        },
      },
    ],
  };
  ctx.location = {
    href: 'https://app.example/boatrace-ai/',
    hostname: 'app.example',
    search: '',
    pathname: '/boatrace-ai/',
    hash: '',
    assign: (u) => log.assign.push(u),
    reload: () => log.assign.push('reload'),
    replace: (u) => log.assign.push(u),
  };
  ctx.capabilities.refresh();
  ctx.fetch = (url, init) => {
    const u = String(url);
    const rec = { url: u, method: (init && init.method) || 'GET', cache: init && init.cache, signal: !!(init && init.signal) };
    log.fetch.push(rec);
    try {
      const r = net(u, rec);
      return r && typeof r.then === 'function' ? r : Promise.resolve(r);
    } catch (e) {
      return Promise.reject(e);
    }
  };
  const realBanner = ctx._renderApiHealthBanner;
  ctx._renderApiHealthBanner = function () {
    log.banner++;
    return realBanner.apply(this, arguments);
  };
  return { ctx, log, els };
}

const isProbe = (rec) => /^manifest\.json\?_=\d+$/.test(rec.url) && rec.method === 'HEAD';
// 配信元の応答を決める通信の差し替え（probe: 'ok' | 404 | 'offline'）。ほかの取得は失敗させる
function originNet(probe) {
  return (u, rec) => {
    if (isProbe(rec)) {
      if (probe === 'offline') throw new TypeError('Failed to fetch');
      return jsonResp({}, probe === 'ok' ? 200 : probe);
    }
    throw new TypeError('no network');
  };
}

let pass = 0;
let fail = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
function eq(a, b, msg) {
  if (a !== b) throw new Error((msg || 'eq') + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a));
}
function truthy(v, msg) {
  if (!v) throw new Error(msg || 'expected truthy');
}

// ─── 読み込み
t('origin_health を読み込んでも、その後ろの部品の読み込みが止まらない（分割前の app.js）', async () => {
  // この部品は app.js の途中に入る。読み込みの時に例外を出すと、後ろの部品（レース詳細など）がすべて未定義になる。
  //   setManagedInterval が使う配列は app.js の後ろのほうで用意されるので、読み込みの時に呼んではいけない。
  const { ctx } = setup(originNet('ok'));
  eq(typeof ctx._probeOriginHealth, 'function');
  eq(typeof ctx._renderRaceDetailPrediction, 'function', 'origin_health より後ろの部品');
  eq(Array.isArray(ctx._managedDefs), true, 'app.js の終わり近くまで実行されている');
});

// ─── _originOk: 配信元そのものの応答を見る
t('_originOk: manifest.json への HEAD（service worker を通らない）・no-store・時間切れつき', async () => {
  const { ctx, log } = setup(originNet('ok'));
  eq(await ctx._originOk(), true);
  const rec = log.fetch[log.fetch.length - 1];
  truthy(isProbe(rec), 'HEAD manifest.json?_=<時刻>: ' + JSON.stringify(rec));
  eq(rec.cache, 'no-store');
  eq(rec.signal, true, '時間切れの signal');
});

for (const status of [403, 404, 500, 503]) {
  t('_originOk: 配信元が ' + status + ' → false', async () => {
    const { ctx } = setup(originNet(status));
    eq(await ctx._originOk(), false);
  });
}

t('_originOk: 通信できない → false', async () => {
  const { ctx } = setup(originNet('offline'));
  eq(await ctx._originOk(), false);
});

// ─── hardReload（ヘッダの「更新」・黄色い帯の「再試行」）
async function pressHardReload(probe) {
  const s = setup(originNet(probe));
  s.forceRefreshCalls = 0;
  s.ctx.forceRefresh = async () => {
    s.forceRefreshCalls++;
  };
  s.btn = { disabled: false, textContent: '再試行' };
  s.ctx.event = { target: s.btn };
  await s.ctx.hardReload();
  return s;
}

for (const probe of [404, 503, 'offline']) {
  t('hardReload: 配信元が応答しない (' + probe + ') → 控えも service worker も消さず、読み込み直さない', async () => {
    const s = await pressHardReload(probe);
    eq(s.log.cacheKeys, 0, 'caches.keys を呼ばない');
    eq(s.log.cacheDeletes.length, 0, '控えを消さない');
    eq(s.log.purge, 0, 'service worker に PURGE_ALL を送らない');
    eq(s.log.unregister, 0, 'service worker を解除しない');
    eq(s.log.assign.length, 0, '読み込み直さない');
  });
}

t('hardReload: 配信元が応答しない → データだけ取り直し、帯で知らせ、ボタンを元に戻す', async () => {
  const s = await pressHardReload(404);
  eq(s.forceRefreshCalls, 1, 'forceRefresh を 1 回');
  eq(s.ctx._originDown, true);
  truthy(s.log.banner >= 1, '帯を描き直す');
  eq(s.els.apiHealthBanner.style.display, 'block');
  truthy(/配信元につながりません/.test(s.els.apiHealthMsg.textContent), s.els.apiHealthMsg.textContent);
  eq(s.btn.disabled, false);
  eq(s.btn.textContent, '再試行');
});

t('hardReload: 配信元が応答している → 従来どおり控えと service worker を消して読み込み直す', async () => {
  const s = await pressHardReload('ok');
  eq(s.log.purge, 1, 'PURGE_ALL');
  eq(s.log.cacheDeletes.join(','), 'br-oracle-abc,br-oracle-cdn-v1');
  eq(s.log.unregister, 1);
  eq(s.log.assign.length, 1);
  truthy(/[?&]_r=\d+/.test(s.log.assign[0]), s.log.assign[0]);
  eq(s.forceRefreshCalls, 0);
  truthy(s.ctx._originDown !== true, '帯の印は立てない');
});

t('hardReload: 確かめ終わるまで、控えには触らない（先に消してから確かめる形にしない）', async () => {
  const order = [];
  const s = setup((u, rec) => {
    if (isProbe(rec)) {
      order.push('probe');
      return jsonResp({}, 200);
    }
    throw new TypeError('no network');
  });
  const realKeys = s.ctx.caches.keys;
  s.ctx.caches.keys = async () => {
    order.push('caches');
    return realKeys();
  };
  s.ctx.event = { target: { disabled: false, textContent: '更新' } };
  await s.ctx.hardReload();
  eq(order[0], 'probe');
  truthy(order.indexOf('caches') > 0, order.join(','));
});

// ─── forceRefresh（下メニューの「更新」）
t('forceRefresh: 控え (caches) を消さない', async () => {
  const s = setup(() => {
    throw new TypeError('no network');
  });
  await s.ctx.forceRefresh();
  eq(s.log.cacheKeys, 0, 'caches.keys を呼ばない');
  eq(s.log.cacheDeletes.length, 0);
  eq(s.log.unregister, 0);
  truthy(s.log.fetch.some((r) => r.url.indexOf(WORKER + '/api/programs') === 0), 'データは取りに行く');
});

t('forceRefresh: bc_* の一時保存は消す（従来どおり）。ほかの保存は残す', async () => {
  const s = setup(() => {
    throw new TypeError('no network');
  });
  s.ctx.localStorage.setItem('bc_123', '{"data":1}');
  s.ctx.localStorage.setItem('boatrace_fav_racers', '[{"id":4320}]');
  await s.ctx.forceRefresh();
  eq(s.ctx.localStorage.getItem('bc_123'), null);
  eq(s.ctx.localStorage.getItem('boatrace_fav_racers'), '[{"id":4320}]');
});

// ─── 帯
t('帯: 配信元が応答していれば出さない / 応答しなければ出す', async () => {
  const s = setup(originNet('ok'));
  delete s.ctx._originDown; // まだ 1 回も確かめていない（起動の直後）
  s.ctx._renderApiHealthBanner();
  eq(s.els.apiHealthBanner.style.display, 'none', '確かめる前は出さない');
  s.ctx._originDown = false;
  s.ctx._renderApiHealthBanner();
  eq(s.els.apiHealthBanner.style.display, 'none');
  s.ctx._originDown = true;
  s.ctx._renderApiHealthBanner();
  eq(s.els.apiHealthBanner.style.display, 'block');
  truthy(/配信元につながりません/.test(s.els.apiHealthMsg.textContent));
  truthy(/控え/.test(s.els.apiHealthMsg.textContent));
});

// ─── _probeOriginHealth（5 分おきの確認。rest bundle）
t('_probeOriginHealth: 応答しない → 印を立てて帯を出す。同じ状態が続く間は描き直さない', async () => {
  const s = setup(originNet(404));
  s.ctx._originDown = false;
  s.log.banner = 0;
  eq(await s.ctx._probeOriginHealth(), false);
  eq(s.ctx._originDown, true);
  eq(s.log.banner, 1);
  await s.ctx._probeOriginHealth();
  eq(s.log.banner, 1, '2 回目は描き直さない');
});

t('_probeOriginHealth: 応答が戻った → 印を下ろして帯を消す', async () => {
  let probe = 404;
  const s = setup((u, rec) => originNet(probe)(u, rec));
  await s.ctx._probeOriginHealth();
  eq(s.ctx._originDown, true);
  probe = 'ok';
  s.log.banner = 0;
  eq(await s.ctx._probeOriginHealth(), true);
  eq(s.ctx._originDown, false);
  eq(s.log.banner, 1);
  eq(s.els.apiHealthBanner.style.display, 'none');
});

t('_probeOriginHealth: 圏外の時は確かめない（配信元の障害とは言わない）', async () => {
  const s = setup(originNet('offline'));
  s.ctx._originDown = false;
  s.ctx.navigator.onLine = false;
  s.log.fetch.length = 0;
  eq(await s.ctx._probeOriginHealth(), null);
  eq(s.log.fetch.length, 0, '通信しない');
  eq(s.ctx._originDown, false);
});

// ─── 番組表: Worker が読めない時の取り方
function programsNet(local, opts) {
  const o = opts || {};
  return (u) => {
    if (u.indexOf(WORKER) === 0) {
      if (o.worker) return jsonResp(o.worker);
      throw new TypeError('Failed to fetch');
    }
    if (u.indexOf('data/programs/today.json') === 0) {
      if (local === 404) return jsonResp({}, 404);
      return jsonResp(local);
    }
    if (u.indexOf(OPENAPI + '/programs/v2/today.json') === 0) {
      if (o.upstreamFail) throw new TypeError('Failed to fetch');
      return jsonResp(o.upstream);
    }
    throw new TypeError('unexpected ' + u);
  };
}
function isoOf(ctx, offsetDays) {
  const t0 = ctx.todayStr();
  const d = new Date(Date.UTC(+t0.slice(0, 4), +t0.slice(4, 6) - 1, +t0.slice(6, 8)) + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}
const row = (date, sid) => ({ race_date: date, race_stadium_number: sid, race_number: 1, boats: [] });
const PROG_URL = OPENAPI + '/programs/v2/today.json?_=1';
const called = (log, prefix) => log.fetch.filter((r) => r.url.indexOf(prefix) === 0).length;

t('番組表: 同じサイトの分が前日のまま → 上流の今日の分を使う（朝、Worker が落ちている時）', async () => {
  let s = setup(() => null);
  const today = isoOf(s.ctx, 0);
  const yesterday = isoOf(s.ctx, -1);
  s = setup(programsNet({ programs: [row(yesterday, 1), row(yesterday, 2)] }, { upstream: { src: 'upstream', programs: [row(today, 14)] } }));
  const d = await s.ctx.fetchWithFallback(PROG_URL);
  eq(d && d.src, 'upstream');
  eq(called(s.log, OPENAPI), 1);
  const idx = s.ctx.indexByStadiumRace(d, 'programs');
  eq(Object.keys(idx).join(','), '14', '今日の場が出る');
});

t('番組表: 同じサイトの分が今日の分 → それを使い、上流には取りに行かない', async () => {
  let s = setup(() => null);
  const today = isoOf(s.ctx, 0);
  s = setup(programsNet({ src: 'local', programs: [row(today, 1)] }, { upstream: { src: 'upstream', programs: [row(today, 14)] } }));
  const d = await s.ctx.fetchWithFallback(PROG_URL);
  eq(d && d.src, 'local');
  eq(called(s.log, OPENAPI), 0);
});

t('番組表: 同じサイトの分に今日の行が 1 つでもあれば使う', async () => {
  let s = setup(() => null);
  const today = isoOf(s.ctx, 0);
  const yesterday = isoOf(s.ctx, -1);
  s = setup(programsNet({ src: 'local', programs: [row(yesterday, 1), row(today, 2)] }, { upstream: { src: 'upstream', programs: [] } }));
  const d = await s.ctx.fetchWithFallback(PROG_URL);
  eq(d && d.src, 'local');
});

t('番組表: 同じサイトの分が空・404 → 上流（従来どおり）', async () => {
  let s = setup(() => null);
  const today = isoOf(s.ctx, 0);
  for (const local of [{ programs: [] }, 404]) {
    s = setup(programsNet(local, { upstream: { src: 'upstream', programs: [row(today, 14)] } }));
    const d = await s.ctx.fetchWithFallback(PROG_URL);
    eq(d && d.src, 'upstream');
  }
});

t('番組表: 同じサイトの分が前日のまま・上流も取れない → 取れなかったと扱う（前日の分を「取れた」としない）', async () => {
  let s = setup(() => null);
  const yesterday = isoOf(s.ctx, -1);
  s = setup(programsNet({ programs: [row(yesterday, 1)] }, { upstreamFail: true }));
  const d = await s.ctx.fetchWithFallback(PROG_URL);
  eq(d, null);
  const health = s.ctx._apiHealth || {};
  eq(Object.values(health).indexOf('fail') >= 0, true, 'API の状態は fail: ' + JSON.stringify(health));
});

t('番組表: Worker が応答していれば、Worker の分を使う（従来どおり）', async () => {
  let s = setup(() => null);
  const today = isoOf(s.ctx, 0);
  s = setup(programsNet({ src: 'local', programs: [row(today, 1)] }, { worker: { src: 'worker', programs: [row(today, 3)] } }));
  const d = await s.ctx.fetchWithFallback(PROG_URL);
  eq(d && d.src, 'worker');
  eq(called(s.log, 'data/programs/today.json'), 0);
  eq(called(s.log, OPENAPI), 0);
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass++;
      console.log('  ok  ' + name);
    } catch (e) {
      fail++;
      console.log('  NG  ' + name + '\n      ' + (e && e.message));
    }
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
