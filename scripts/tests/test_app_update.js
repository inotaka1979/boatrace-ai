/**
 * 新しい版が 1 回目の起動から動くこと（2026-12-08）
 *
 *   実ブラウザで再現: 前の版の service worker が入った端末に新しい版を公開すると、1 回目の起動は
 *   「新しい index.html + 前の版の JS」で動き、2 回目の起動か右上の「更新」まで入れ替わらなかった
 *   （sw.js の cacheFirstStatic が全部の版の控えから ?v= を見ずに返していた。sw.js 側は test_sw_fallback.js）。
 *   ここでは、アプリ側を確かめる。
 *   1) 見張り役 assets/app-guard.min.js: 前の版の JS（版の入れ替えを扱えない JS）で動いていたら、新しい版の
 *      service worker に替わるのを待って（替わっていなければ更新を頼んで）1 回だけ読み直す。控えは消さない
 *      （圏外・配信元の障害の時に開けなくなるのを防ぐ）
 *   2) app.js の controllerchange: 版の入れ替え（開いた時に service worker が付いていた）で、動いている版と違う版に
 *      替わった時だけ 1 回読み直す。同じ版なら読み直さない。初めて開いた時は読み直さない
 *   3) 更新の知らせ（同じ版なら出さない・押したら読み直す）と、画面に戻った時の更新確認（5 分に 1 回まで）
 *
 *   node scripts/tests/test_app_update.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeCtx } = require('./_vm_harness');

const GUARD = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'app-guard.min.js'), 'utf8');

let pass = 0,
  fail = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const tick = () => new Promise((r) => setTimeout(r, 0));

function memStore(throws) {
  const m = new Map();
  return {
    getItem(k) {
      if (throws) throw new Error('SecurityError');
      return m.has(k) ? m.get(k) : null;
    },
    setItem(k, v) {
      if (throws) throw new Error('SecurityError');
      m.set(k, String(v));
    },
    removeItem(k) {
      m.delete(k);
    },
    _m: m,
  };
}

// ─── 1) 見張り役
function runGuard(o) {
  const log = { deleted: [], reloads: 0, updates: 0, listeners: 0, nudges: 0, timers: [] };
  const keys = o.keys || [];
  const listeners = [];
  const ctx = {
    document: {
      querySelector: (sel) =>
        sel.indexOf('app-critical') >= 0 && o.src !== null
          ? { src: o.src || 'https://a.example/boatrace-ai/assets/app-critical.min.js?v=abcd1234' }
          : null,
    },
    caches:
      o.noCaches === true
        ? undefined
        : {
            keys: async () => keys.slice(),
            delete: async (k) => {
              log.deleted.push(k);
              return true;
            },
          },
    navigator: o.noSw
      ? {}
      : {
          serviceWorker: {
            controller: o.noController ? null : { postMessage() {} },
            addEventListener: (type, fn) => {
              if (type === 'controllerchange') {
                log.listeners++;
                listeners.push(fn);
              }
            },
            getRegistration: async () => ({
              update: async () => {
                log.updates++;
                if (o.updateFails) throw new Error('offline');
              },
              waiting: o.waiting
                ? {
                    postMessage: (m) => {
                      if (m && m.type === 'SKIP_WAITING') log.nudges++;
                    },
                  }
                : null,
            }),
          },
        },
    sessionStorage: o.session || memStore(false),
    location: {
      reload: () => {
        log.reloads++;
      },
    },
    setTimeout: (fn) => {
      log.timers.push(fn); // 2 秒おきの頼み直しは、テストが 1 つずつ進める
      return log.timers.length;
    },
    Promise,
  };
  ctx.self = ctx;
  if (o.aware) ctx.__BR_UPDATE_AWARE = 1;
  vm.createContext(ctx);
  vm.runInContext(GUARD, ctx);
  return { log, ctx, fire: () => listeners.forEach((f) => f()) };
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await tick();
};
const OLD = 'br-oracle-0000aaaa';
const NEW = 'br-oracle-abcd1234';

t(
  '見張り役: 前の版の JS で、まだ前の版の service worker の時は、更新を頼み、替わったら 1 回だけ読み直す（控えは消さない）',
  async () => {
    const session = memStore(false);
    const g = runGuard({ keys: [OLD, 'br-oracle-cdn-v1'], session });
    await settle();
    assert.strictEqual(g.log.updates, 1);
    assert.strictEqual(g.log.reloads, 0, '替わる前は読み直さない');
    g.fire();
    assert.strictEqual(g.log.reloads, 1);
    g.fire();
    assert.strictEqual(g.log.reloads, 1, '同じ版で 2 回は読み直さない');
    assert.deepStrictEqual(g.log.deleted, [], '控えは消さない');
  }
);

t('見張り役: 新しい service worker が待っている間は、2 秒おきに切り替えを頼み直す（20 回まで）', async () => {
  const g = runGuard({ keys: [OLD, NEW], waiting: true });
  await settle();
  for (let i = 0; i < 30 && g.log.timers.length; i++) {
    g.log.timers.shift()();
    await settle();
  }
  assert.strictEqual(g.log.nudges, 20);
  assert.strictEqual(g.log.reloads, 0, '頼むだけ（読み直しは、替わった時）');
});

t(
  '見張り役: 新しい版の service worker が入ったが、まだ前の版の控えも残る（入れ替えの途中）時も、替わってから読み直す',
  async () => {
    const g = runGuard({ keys: [OLD, NEW] });
    await settle();
    assert.strictEqual(g.log.reloads, 0);
    assert.strictEqual(g.log.listeners, 1);
    g.fire();
    assert.strictEqual(g.log.reloads, 1);
    assert.deepStrictEqual(g.log.deleted, []);
  }
);

t(
  '見張り役: 前の版の JS だが、もう新しい版の service worker に替わっている（その控えだけ）時は、すぐ 1 回読み直す',
  async () => {
    const session = memStore(false);
    const g = runGuard({ keys: [NEW, 'br-oracle-cdn-v1'], session });
    await settle();
    assert.strictEqual(g.log.reloads, 1);
    assert.strictEqual(g.log.updates, 0);
    const again = runGuard({ keys: [NEW], session });
    await settle();
    assert.strictEqual(again.log.reloads, 0, '読み直した後の画面では、もう読み直さない');
  }
);

t('見張り役: 版の入れ替えを扱える JS（__BR_UPDATE_AWARE）で動いている時は、何もしない', async () => {
  const g = runGuard({ keys: [OLD, NEW], aware: true });
  await settle();
  g.fire();
  assert.strictEqual(g.log.reloads, 0);
  assert.strictEqual(g.log.updates, 0);
  assert.strictEqual(g.log.listeners, 0);
});

t('見張り役: 更新が頼めない時（圏外など）は、読み直さず、控えも消さない（前の版のまま開ける）', async () => {
  const g = runGuard({ keys: [OLD], updateFails: true });
  await settle();
  assert.strictEqual(g.log.reloads, 0);
  assert.deepStrictEqual(g.log.deleted, []);
});

t('見張り役: 印を残せない時（sessionStorage が使えない）は読み直さない（繰り返しを防ぐ）', async () => {
  const g = runGuard({ keys: [NEW], session: memStore(true) });
  await settle();
  g.fire();
  assert.strictEqual(g.log.reloads, 0);
});

t(
  '見張り役: 初めて開いた時（service worker が付いていない）・版の分からない時・控えや service worker が使えない時は、何もしない',
  async () => {
    for (const o of [
      { noController: true },
      { src: 'https://a.example/assets/app-critical.min.js' },
      { src: null },
      { noCaches: true },
      { noSw: true },
    ]) {
      const g = runGuard(Object.assign({ keys: [OLD] }, o));
      await settle();
      g.fire();
      assert.strictEqual(g.log.reloads, 0, JSON.stringify(o));
      assert.strictEqual(g.log.updates, 0, JSON.stringify(o));
      assert.deepStrictEqual(g.log.deleted, [], JSON.stringify(o));
    }
  }
);

t('版の入れ替えを扱える印: app.js（起動に要る分 = critical）が立てる', () => {
  const c = makeCtx();
  assert.strictEqual(c.__BR_UPDATE_AWARE, 1);
  const crit = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'app-critical.min.js'), 'utf8');
  assert.ok(/__BR_UPDATE_AWARE\s*=\s*1/.test(crit), 'app-critical.min.js に印が無い');
});

t('見張り役: index.html が読み込む（app-rest の後・defer）', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  const iRest = html.indexOf('<script src="assets/app-rest.min.js?v=');
  const m = /<script src="assets\/app-guard\.min\.js\?v=([0-9a-f]+)" defer><\/script>/.exec(html);
  assert.ok(m, 'app-guard の script が無い');
  assert.ok(m.index > iRest, 'app-rest の後に読む');
  const v = /app-critical\.min\.js\?v=([0-9a-f]+)/.exec(html)[1];
  assert.strictEqual(m[1], v, '?v= がアプリの版と同じ');
});

// ─── 2) controllerchange・更新の知らせ・画面に戻った時の確認
// answer: service worker が GET_VERSION に答える版（null = 答えない）
function setupSw(o) {
  const c = makeCtx();
  c.console = { log() {}, warn() {}, info() {}, error() {}, debug() {} };
  const listeners = {};
  const regListeners = {};
  const docListeners = {};
  let updates = 0;
  const reg = {
    scope: '/',
    update: () => {
      updates++;
      return Promise.resolve();
    },
    addEventListener: (type, fn) => {
      regListeners[type] = fn;
    },
    installing: null,
  };
  // 返事を port1.onmessage に届ける MessageChannel（harness の物は届けない）
  c.MessageChannel = class {
    constructor() {
      const p1 = { onmessage: null };
      this.port1 = p1;
      this.port2 = {
        postMessage: (data) => {
          if (p1.onmessage) p1.onmessage({ data });
        },
      };
    }
  };
  const worker = (ver) => ({
    postMessage: (msg, ports) => {
      if (msg && msg.type === 'GET_VERSION' && ver != null && ports && ports[0])
        ports[0].postMessage({ type: 'VERSION', version: 'br-oracle-' + ver });
    },
  });
  c.navigator.serviceWorker = {
    controller: o.hadController ? worker(o.answer === undefined ? 'ffff0000' : o.answer) : null,
    register: () => Promise.resolve(reg),
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
  };
  c.document.querySelector = (sel) =>
    sel.indexOf('app-critical') >= 0 ? { src: 'https://a.example/assets/app-critical.min.js?v=abcd1234' } : null;
  c.document.addEventListener = (type, fn) => {
    docListeners[type] = fn;
  };
  c.sessionStorage = o.session || memStore(false);
  let reloads = 0;
  c.location.reload = () => {
    reloads++;
  };
  c.setInterval = () => 0; // 30 分ごとの更新確認は動かさない
  c.setTimeout = (fn) => {
    fn(); // 返事を待つ時間切れ（3 秒）は、すぐ来たことにする
    return 0;
  };
  const toasts = [];
  c.showUpdateToast = (cb) => toasts.push(cb);
  let now = Date.parse('2026-12-08T12:00:00+09:00');
  const Real = Date;
  c.Date = class extends Real {
    constructor(...a) {
      if (a.length === 0) super(now);
      else super(...a);
    }
    static now() {
      return now;
    }
  };
  c._setupServiceWorker();
  return {
    c,
    reg,
    worker,
    fire: () => listeners.controllerchange && listeners.controllerchange(),
    reloads: () => reloads,
    updates: () => updates,
    toasts,
    regListeners,
    docListeners,
    advance: (ms) => {
      now += ms;
    },
    setController: (w) => {
      c.navigator.serviceWorker.controller = w;
    },
  };
}
const settleReg = async () => {
  for (let i = 0; i < 10; i++) await tick();
};

t('controllerchange: 版の入れ替えで、動いている版と違う版に替わった時は、1 回だけ読み直す', async () => {
  const s = setupSw({ hadController: true, answer: 'ffff0000' });
  s.fire();
  assert.strictEqual(s.reloads(), 1);
  s.fire();
  assert.strictEqual(s.reloads(), 1, '同じ画面で 2 回は読み直さない');
});

t(
  'controllerchange: 動いている版と同じ版に替わっただけなら、読み直さない（公開後の 1 回目の起動はもう新しい版）',
  async () => {
    const s = setupSw({ hadController: true, answer: 'abcd1234' });
    s.fire();
    assert.strictEqual(s.reloads(), 0);
  }
);

t('controllerchange: 版が分からない時（返事が無い）は、読み直す', async () => {
  const s = setupSw({ hadController: true, answer: null });
  s.fire();
  assert.strictEqual(s.reloads(), 1);
});

t('controllerchange: 読み直した直後（1 分以内）の画面では、もう読み直さない（繰り返しを防ぐ）', async () => {
  const session = memStore(false);
  const a = setupSw({ hadController: true, session });
  a.fire();
  assert.strictEqual(a.reloads(), 1);
  const b = setupSw({ hadController: true, session });
  b.fire();
  assert.strictEqual(b.reloads(), 0);
});

t('controllerchange: 初めて開いた時（service worker が付いていなかった）は読み直さない', async () => {
  const s = setupSw({ hadController: false });
  s.setController(s.worker('ffff0000'));
  s.fire();
  assert.strictEqual(s.reloads(), 0);
});

t('controllerchange: 更新の知らせを押した時は、初めての時・同じ版でも読み直す', async () => {
  const s = setupSw({ hadController: false });
  s.setController(s.worker('abcd1234'));
  s.c.window._markSwUpdateRequested();
  s.fire();
  assert.strictEqual(s.reloads(), 1);
});

t('controllerchange: 印を残せない時は、押した時だけ読み直す', async () => {
  const s = setupSw({ hadController: true, session: memStore(true) });
  s.fire();
  assert.strictEqual(s.reloads(), 0);
  const u = setupSw({ hadController: true, session: memStore(true) });
  u.c.window._markSwUpdateRequested();
  u.fire();
  assert.strictEqual(u.reloads(), 1);
});

t('更新の知らせ: 新しい service worker が動いている版と同じなら出さない。違えば出し、押したら読み直す', async () => {
  for (const [ver, shown] of [
    ['abcd1234', false],
    ['ffff0000', true],
  ]) {
    const s = setupSw({ hadController: true });
    await settleReg();
    const stateListeners = {};
    const nw = Object.assign(s.worker(ver), {
      state: 'installed',
      addEventListener: (type, fn) => {
        stateListeners[type] = fn;
      },
    });
    s.reg.installing = nw;
    s.regListeners.updatefound();
    stateListeners.statechange();
    assert.strictEqual(s.toasts.length, shown ? 1 : 0, ver);
    if (shown) {
      s.toasts[0]();
      assert.strictEqual(s.reloads(), 1, '知らせの「更新」を押したら読み直す');
    }
  }
});

t('画面に戻った時: 5 分に 1 回まで、新しい版が出ていないか確かめる', async () => {
  const s = setupSw({ hadController: true });
  await settleReg();
  const before = s.updates();
  s.c.document.visibilityState = 'visible';
  s.advance(60000);
  s.docListeners.visibilitychange();
  assert.strictEqual(s.updates(), before, '1 分後は確かめない');
  s.advance(300000);
  s.docListeners.visibilitychange();
  assert.strictEqual(s.updates(), before + 1);
  s.c.document.visibilityState = 'hidden';
  s.advance(600000);
  s.docListeners.visibilitychange();
  assert.strictEqual(s.updates(), before + 1, '隠れた時は確かめない');
});

t('アプリの版: 予想の Web Worker（worker.js / worker_predictor.js）と見張り役も、版の計算に入っている', () => {
  const crypto = require('crypto');
  const root = path.join(__dirname, '..', '..');
  const files = [
    'assets/app-critical.min.js',
    'assets/app-rest.min.js',
    'assets/app-rest-stats.min.js',
    'assets/app-rest-detail.min.js',
    'assets/app-rest-racer.min.js',
    'assets/worker.js',
    'assets/worker_predictor.js',
    'assets/app-guard.min.js',
  ];
  const buf = Buffer.concat(files.map((f) => fs.readFileSync(path.join(root, f))));
  const ver = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  assert.strictEqual(
    /const VERSION = 'br-oracle-([0-9a-f]+)'/.exec(sw)[1],
    ver,
    'sw.js の版（ビルドし直していない？）'
  );
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.ok(html.indexOf('app-critical.min.js?v=' + ver) >= 0, 'index.html の ?v=');
});

// ─── 3) 予想の Web Worker にも版の印
t(
  '予想の Web Worker: assets/worker.js に ?v=（アプリの版）を付けて作り、worker_predictor.js にも同じ ?v= を付けて読む',
  () => {
    const c = makeCtx();
    c.console = { log() {}, warn() {}, info() {}, error() {}, debug() {} };
    const made = [];
    c.document.querySelector = (sel) =>
      sel.indexOf('app-rest.min.js') >= 0 ? { src: 'https://a.example/assets/app-rest.min.js?v=abcd1234' } : null;
    c.Worker = function (url) {
      made.push(url);
      this.addEventListener = () => {};
      this.postMessage = () => {};
    };
    c.capabilities.has = (k) => k === 'worker' || k === 'service_worker';
    c._appWorker = null;
    c._getAppWorker();
    assert.deepStrictEqual(made, ['assets/worker.js?v=abcd1234']);
    const w = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'worker.js'), 'utf8');
    assert.ok(
      /importScripts\('worker_predictor\.js' \+ \(self\.location && self\.location\.search \? self\.location\.search : ''\)\)/.test(
        w
      )
    );
  }
);

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('  PASS:', name);
      pass++;
    } catch (e) {
      console.log('  FAIL:', name, '\n    ', e.message);
      fail++;
    }
  }
  console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
  process.exit(fail);
})();
