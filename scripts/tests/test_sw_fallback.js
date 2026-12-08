#!/usr/bin/env node
/**
 * sw.js: 配信元がエラーを返す時の控え（2026-11-29）
 *
 * 2026-11-29 の朝、配信元 (GitHub Pages) が 2 時間半ほど 404 を返した。従来の netFirst は
 * 「通信できない時」だけ控えに落ち、404 はそのまま返していたので、控えがあってもアプリを開けなかった。
 *
 * 本物の sw.js を vm で動かし、通信と caches を差し替えて fetch イベントを 1 件ずつ通す。
 *   node scripts/tests/test_sw_fallback.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SW_SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'sw.js'), 'utf8');
// 2026-12-08: この sw.js の版（index.html の ?v= と同じ）。静的ファイルの控えは、この版の ?v= にだけ使う
const VER = (/const VERSION\s*=\s*'br-oracle-([0-9a-f]+)'/.exec(SW_SRC) || [])[1];
const ORIGIN = 'https://app.example';
const BASE = ORIGIN + '/boatrace-ai/';

function makeSw() {
  const handlers = {};
  const stores = new Map(); // cache 名 → Map(URL → Response)
  const netLog = [];
  const netReqs = [];
  const state = { net: () => new Response('nf', { status: 404 }), putFails: false };

  const abs = (req) => new URL(typeof req === 'string' ? req : req.url, BASE).toString();
  const strip = (u) => {
    const x = new URL(u);
    x.search = '';
    return x.toString();
  };
  function cacheObj(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      async put(req, resp) {
        if (state.putFails) throw new Error('QuotaExceededError');
        m.set(abs(req), resp);
      },
      async match(req, opts) {
        const want = abs(req);
        for (const [k, v] of m) {
          if (k === want || (opts && opts.ignoreSearch && strip(k) === strip(want))) return v.clone();
        }
        return undefined;
      },
      async add(url) {
        // 本物の cache.add と同じく、Request はそのまま取りに行く（cache: 'reload' などを保つ）
        const r = await ctx.fetch(typeof url === 'string' ? new Request(abs(url)) : url);
        if (!r.ok) throw new TypeError('bad response');
        m.set(abs(url), r);
      },
      async addAll(urls) {
        for (const u of urls) await this.add(u);
      },
      async keys() {
        return Array.from(m.keys()).map((u) => new Request(u));
      },
    };
  }
  const caches = {
    async open(name) {
      return cacheObj(name);
    },
    async match(req, opts) {
      for (const name of stores.keys()) {
        const r = await cacheObj(name).match(req, opts);
        if (r) return r;
      }
      return undefined;
    },
    async keys() {
      return Array.from(stores.keys());
    },
    async delete(name) {
      return stores.delete(name);
    },
  };
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    URL,
    Request,
    Response,
    Headers,
    Promise,
    JSON,
    Set,
    caches,
    fetch: async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      netLog.push(url);
      netReqs.push(typeof req === 'string' ? null : req);
      return state.net(url, req);
    },
  };
  ctx.self = {
    location: new URL(BASE + 'sw.js'),
    addEventListener: (type, fn) => {
      handlers[type] = fn;
    },
    skipWaiting: () => {},
    clients: { claim: async () => {}, matchAll: async () => [] },
    registration: { showNotification: async () => {} },
  };
  vm.createContext(ctx);
  vm.runInContext(SW_SRC, ctx);

  // fetch イベントを 1 件通す。service worker が扱わなければ null
  async function request(url, init) {
    const req = new Request(new URL(url, BASE).toString(), init);
    let answered = null;
    handlers.fetch({
      request: req,
      respondWith(p) {
        answered = Promise.resolve(p);
      },
    });
    return answered ? await answered : null;
  }
  async function install() {
    let p = Promise.resolve();
    handlers.install({
      waitUntil(x) {
        p = Promise.resolve(x);
      },
    });
    await p;
  }
  const versionCache = () => {
    for (const [name, m] of stores) if (/^br-oracle-(?!cdn)/.test(name)) return m;
    return new Map();
  };
  async function message(data, withPort) {
    const got = [];
    let p = Promise.resolve();
    const ports = withPort ? [{ postMessage: (m) => got.push(m) }] : [];
    handlers.message({
      data,
      ports,
      source: { postMessage: (m) => got.push({ viaSource: m }) },
      waitUntil(x) {
        p = Promise.resolve(x);
      },
    });
    await p;
    return got;
  }
  // 画面の読み込み（mode: navigate）。JS からは navigate の Request を作れないので、形だけ同じ物を渡す
  async function navigate(url) {
    const u = new URL(url, BASE).toString();
    const req = { url: u, method: 'GET', mode: 'navigate', headers: new Headers(), credentials: 'include' };
    let answered = null;
    handlers.fetch({
      request: req,
      respondWith(p) {
        answered = Promise.resolve(p);
      },
    });
    return answered ? await answered : null;
  }
  return { request, navigate, install, message, netLog, netReqs, state, stores, versionCache };
}

const ok = (body, type) => new Response(body, { status: 200, headers: { 'content-type': type || 'text/html' } });
const err = (status) => new Response('error ' + status, { status });

let pass = 0;
let fail = 0;
const tests = [];
function t(name, fn) {
  tests.push([name, fn]);
}
function eq(a, b, msg) {
  if (a !== b) throw new Error((msg || 'eq') + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a));
}

// ─── 画面（index.html）
t('画面: 配信元が 200 → その応答を返し、控えに入れる', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('<html>v2</html>');
  const r = await sw.request('./');
  eq(await r.text(), '<html>v2</html>');
  eq(sw.versionCache().has(BASE), true, '控えに入っている');
});

t('画面: 配信元が 404 → 控えの画面を返す（2026-11-29 の状態）', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('<html>app</html>');
  await sw.request('./');
  sw.state.net = () => err(404);
  const r = await sw.request('./');
  eq(r.status, 200);
  eq(await r.text(), '<html>app</html>');
});

t('画面: 404 の応答で控えを上書きしない', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('<html>app</html>');
  await sw.request('./');
  sw.state.net = () => err(404);
  await sw.request('./');
  await sw.request('./');
  eq(await sw.versionCache().get(BASE).clone().text(), '<html>app</html>');
});

for (const status of [403, 404, 410, 429, 500, 502, 503]) {
  t('画面: 配信元が ' + status + ' → 控えの画面を返す', async () => {
    const sw = makeSw();
    sw.state.net = () => ok('<html>app</html>');
    await sw.request('./index.html');
    sw.state.net = () => err(status);
    const r = await sw.request('./index.html');
    eq(r.status, 200);
    eq(await r.text(), '<html>app</html>');
  });
}

t('画面: 配信元が 404 で控えが無い → 404 をそのまま返す', async () => {
  const sw = makeSw();
  sw.state.net = () => err(404);
  const r = await sw.request('./');
  eq(r.status, 404);
});

t('画面: 通信できない → 控えの画面を返す（従来どおり）', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('<html>app</html>');
  await sw.request('./');
  sw.state.net = () => {
    throw new TypeError('network');
  };
  const r = await sw.request('./');
  eq(await r.text(), '<html>app</html>');
});

t('画面: 通信できず控えも無い → 503（従来どおり）', async () => {
  const sw = makeSw();
  sw.state.net = () => {
    throw new TypeError('network');
  };
  const r = await sw.request('./');
  eq(r.status, 503);
  eq(JSON.parse(await r.text()).error, 'offline');
});

t('画面: 起動時の URL（?utm_source=pwa / ?race=8-6）でも同じ控えを返す', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('<html>app</html>');
  await sw.request('./');
  sw.state.net = () => err(404);
  eq(await (await sw.request('./?utm_source=pwa')).text(), '<html>app</html>');
  eq(await (await sw.request('./?race=8-6')).text(), '<html>app</html>');
});

t('画面: 転送の応答 (3xx) は、控えがあってもそのまま返す', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('<html>app</html>');
  await sw.request('./index.html');
  sw.state.net = () => new Response(null, { status: 302, headers: { location: BASE } });
  const r = await sw.request('./index.html');
  eq(r.status, 302);
});

t('画面: opaqueredirect (status 0) は、控えがあってもそのまま返す', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('<html>app</html>');
  await sw.request('./index.html');
  const opaque = {
    ok: false,
    status: 0,
    type: 'opaqueredirect',
    clone() {
      return this;
    },
  };
  sw.state.net = () => opaque;
  const r = await sw.request('./index.html');
  eq(r, opaque);
});

t('画面: 配信元が戻ったら、新しい応答を返して控えも新しくする', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('<html>old</html>');
  await sw.request('./');
  sw.state.net = () => err(404);
  await sw.request('./');
  sw.state.net = () => ok('<html>new</html>');
  eq(await (await sw.request('./')).text(), '<html>new</html>');
  sw.state.net = () => err(503);
  eq(await (await sw.request('./')).text(), '<html>new</html>');
});

t('画面・data/: 控えに入れられなくても（容量の上限など）、取れた応答を返す', async () => {
  const sw = makeSw();
  sw.state.putFails = true;
  sw.state.net = () => ok('<html>fresh</html>');
  const r = await sw.request('./');
  eq(r.status, 200);
  eq(await r.text(), '<html>fresh</html>');
  sw.state.net = () => ok('{"n":9}', 'application/json');
  eq(await (await sw.request('./data/db/racerDB.json')).text(), '{"n":9}');
});

t('静的: 控えに入れられなくても、取れた応答を返す', async () => {
  const sw = makeSw();
  sw.state.putFails = true;
  sw.state.net = () => ok('js', 'application/javascript');
  eq(await (await sw.request('./assets/app-rest.min.js?v=abc')).text(), 'js');
});

// ─── 同じサイトのデータ (data/)
t('data/: 配信元が 404 / 500 → 控えのデータを返す', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('{"n":1}', 'application/json');
  await sw.request('./data/db/racerDB.json?t=1');
  for (const status of [404, 500]) {
    sw.state.net = () => err(status);
    const r = await sw.request('./data/db/racerDB.json?t=2');
    eq(r.status, 200);
    eq(await r.text(), '{"n":1}');
  }
});

t('data/: 控えの無いファイルの 404 は、そのまま返す（写真の無い選手など）', async () => {
  const sw = makeSw();
  sw.state.net = () => err(404);
  const r = await sw.request('./data/photos/9999.jpg');
  eq(r.status, 404);
  eq(sw.versionCache().size, 0, '404 は控えに入れない');
});

t('data/: 配信元が 200 → 新しい応答を返す（控えより通信が先）', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('{"n":1}', 'application/json');
  await sw.request('./data/racedata/today.json');
  sw.state.net = () => ok('{"n":2}', 'application/json');
  eq(await (await sw.request('./data/racedata/today.json')).text(), '{"n":2}');
});

// ─── 上流 (openapi)
t('上流: 5xx → 控えがあれば控えを返す', async () => {
  const sw = makeSw();
  const u = 'https://boatraceopenapi.github.io/programs/v2/today.json';
  sw.state.net = () => ok('{"programs":[1]}', 'application/json');
  await sw.request(u + '?_=1');
  sw.state.net = () => err(502);
  eq(await (await sw.request(u + '?_=2')).text(), '{"programs":[1]}');
});

// ─── 静的ファイル
t('静的: install の後は、控えから返す（通信しない）', async () => {
  const sw = makeSw();
  sw.state.net = (url) => ok('body of ' + new URL(url).pathname, 'application/javascript');
  await sw.install();
  sw.netLog.length = 0;
  const r = await sw.request('./assets/app-critical.min.js?v=' + VER);
  eq(await r.text(), 'body of /boatrace-ai/assets/app-critical.min.js');
  eq(sw.netLog.length, 0);
});

t('静的: 控えに無ければ取りに行き、控えに入れ直す（控えを消した後も圏外で開ける）', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('js-1', 'application/javascript');
  const r1 = await sw.request('./assets/app-rest.min.js?v=' + VER);
  eq(await r1.text(), 'js-1');
  sw.netLog.length = 0;
  sw.state.net = () => {
    throw new TypeError('network');
  };
  const r2 = await sw.request('./assets/app-rest.min.js?v=' + VER);
  eq(await r2.text(), 'js-1');
  eq(sw.netLog.length, 0, '2 回目は通信しない');
});

t('静的: 入れ直す時のキーは ?v= を除いた URL（控えを増やさない）', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('js', 'application/javascript');
  await sw.request('./assets/app-rest.min.js?v=' + VER);
  await sw.request('./assets/app-rest.min.js?v=' + VER);
  await sw.request('./assets/app-rest.min.js'); // ?v= の無い要求（予想の Web Worker の古い呼び方など）も同じキー
  const keys = Array.from(sw.versionCache().keys());
  eq(keys.length, 1);
  eq(keys[0], BASE + 'assets/app-rest.min.js');
});

// ─── 2026-12-08: 版の違う ?v=（新しい版を公開した後の 1 回目の起動）
t(
  '静的: 別の版の ?v= は、控えを使わずに取りに行く（新しい版の index.html を、前の版の service worker が受けた時）',
  async () => {
    const sw = makeSw();
    sw.state.net = () => ok('old-js', 'application/javascript');
    await sw.install(); // この版の控え
    sw.netLog.length = 0;
    sw.state.net = () => ok('new-js', 'application/javascript');
    const r = await sw.request('./assets/app-critical.min.js?v=ffffffff');
    eq(await r.text(), 'new-js');
    eq(sw.netLog.length, 1);
    eq(sw.netReqs[sw.netReqs.length - 1].cache, 'reload', 'HTTP キャッシュも通さない');
  }
);

t('静的: 別の版の ?v= の応答は、この版の控えに入れない', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('new-js', 'application/javascript');
  await sw.request('./assets/app-rest.min.js?v=ffffffff');
  eq(sw.versionCache().size, 0);
});

t('静的: 別の版の ?v= で通信できない時は、この版の控えで代える（圏外でも開ける）', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('mine', 'application/javascript');
  await sw.install();
  sw.state.net = () => {
    throw new TypeError('network');
  };
  const r = await sw.request('./assets/app-critical.min.js?v=ffffffff');
  eq(await r.text(), 'mine');
});

t('静的: 別の版の控え (br-oracle-<古い版>) からは返さない', async () => {
  const sw = makeSw();
  sw.stores.set(
    'br-oracle-00000000',
    new Map([[BASE + 'assets/app-critical.min.js', ok('old', 'application/javascript')]])
  );
  sw.state.net = () => ok('fresh', 'application/javascript');
  const r = await sw.request('./assets/app-critical.min.js?v=' + VER);
  eq(await r.text(), 'fresh');
});

t(
  '静的: 別の版の ?v= で配信元がエラー (404 / 5xx) の時も、この版の控えで代える（配信元の障害でも開ける）',
  async () => {
    for (const status of [404, 500, 503]) {
      const sw = makeSw();
      sw.state.net = () => ok('mine', 'application/javascript');
      await sw.install();
      sw.state.net = () => err(status);
      const r = await sw.request('./assets/app-critical.min.js?v=ffffffff');
      eq(r.status, 200, String(status));
      eq(await r.text(), 'mine', String(status));
    }
  }
);

t('静的: この版のファイルが控えに無く、配信元もエラーの時は、配信元の応答をそのまま返す', async () => {
  const sw = makeSw();
  sw.state.net = () => err(503);
  const r = await sw.request('./assets/app-rest-racer.min.js?v=' + VER);
  eq(r.status, 503);
});

t(
  '画面: 読み込み (navigate) は、端末の HTTP キャッシュを確かめ直して取る (no-cache。前の版の HTML を 10 分使わない)',
  async () => {
    const sw = makeSw();
    sw.state.net = () => ok('<html>new</html>');
    const r = await sw.navigate('./?utm_source=pwa');
    eq(await r.text(), '<html>new</html>');
    const last = sw.netReqs[sw.netReqs.length - 1];
    eq(last.cache, 'no-cache');
    eq(last.redirect, 'manual', '転送は、ブラウザに任せる');
    eq(last.url, BASE + '?utm_source=pwa');
  }
);

t('画面: 読み込み (navigate) で配信元が 404 の時は、控えの画面を返す（no-cache にしても変わらない）', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('<html>cached</html>');
  await sw.navigate('./');
  sw.state.net = () => err(404);
  const r = await sw.navigate('./?utm_source=pwa');
  eq(await r.text(), '<html>cached</html>');
});

t('install: HTTP キャッシュを通さずに取る（10 分以内に取った前の版の中身を控えに入れない）', async () => {
  const sw = makeSw();
  sw.state.net = (url) => ok('x', /\.js$/.test(url) ? 'application/javascript' : 'text/html');
  await sw.install();
  eq(sw.netReqs.length > 0, true);
  eq(
    sw.netReqs.every((r) => r && r.cache === 'reload'),
    true
  );
});

t('install: 見張り役 (app-guard.min.js) も控えに入る', async () => {
  const sw = makeSw();
  sw.state.net = (url) => ok('x', /\.js$/.test(url) ? 'application/javascript' : 'text/html');
  await sw.install();
  eq(sw.versionCache().has(BASE + 'assets/app-guard.min.js'), true);
});

t('message: GET_VERSION に、この service worker の版を答える', async () => {
  const sw = makeSw();
  const viaPort = await sw.message({ type: 'GET_VERSION' }, true);
  eq(viaPort.length, 1);
  eq(viaPort[0].type, 'VERSION');
  eq(viaPort[0].version, 'br-oracle-' + VER);
  const viaSource = await sw.message({ type: 'GET_VERSION' }, false);
  eq(viaSource[0].viaSource.version, 'br-oracle-' + VER);
});

t('静的: エラーの応答は控えに入れない', async () => {
  const sw = makeSw();
  sw.state.net = () => err(404);
  const r = await sw.request('./assets/app-rest.min.js?v=abc');
  eq(r.status, 404);
  eq(sw.versionCache().size, 0);
});

// ─── service worker が扱わないもの
t('GET 以外は扱わない（HEAD = 配信元の応答を確かめる _originOk が控えに邪魔されない）', async () => {
  const sw = makeSw();
  sw.state.net = () => ok('{}', 'application/json');
  await sw.install();
  eq(await sw.request('./manifest.json?_=1', { method: 'HEAD' }), null);
  eq(await sw.request('./data/x.json', { method: 'POST', body: 'x' }), null);
});

t('Worker など、許可していない origin は扱わない', async () => {
  const sw = makeSw();
  eq(await sw.request('https://boatrace-scrape-trigger.inotaka1979.workers.dev/api/programs'), null);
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
