/**
 * 新しい版が 1 回目の起動から動くこと（2026-12-08）
 *
 *   実ブラウザで再現: 前の版の service worker が入った端末に新しい版を公開すると、1 回目の起動は
 *   「新しい index.html + 前の版の JS」で動き、2 回目の起動か右上の「更新」まで入れ替わらなかった
 *   （sw.js の cacheFirstStatic が全部の版の控えから ?v= を見ずに返していた。sw.js 側は test_sw_fallback.js）。
 *   ここでは、アプリ側の 2 つを確かめる。
 *   1) 見張り役 assets/app-guard.min.js: 別の版の控えが残っていたら消して、1 回だけ読み直す
 *   2) app.js の controllerchange: 版の入れ替え（開いた時に service worker が付いていた）では 1 回だけ読み直す。
 *      初めて開いた時（service worker が付いていなかった）は読み直さない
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
  const log = { deleted: [], reloads: 0, updates: 0 };
  const keys = o.keys || [];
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
            getRegistration: async () => ({
              update: async () => {
                log.updates++;
              },
            }),
          },
        },
    sessionStorage: o.session || memStore(false),
    location: {
      reload: () => {
        log.reloads++;
      },
    },
    Promise,
  };
  vm.createContext(ctx);
  vm.runInContext(GUARD, ctx);
  return { log, ctx };
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await tick();
};

t('見張り役: 別の版の控えが残っていたら、消して、service worker の更新を頼み、1 回だけ読み直す', async () => {
  const session = memStore(false);
  const { log } = runGuard({ keys: ['br-oracle-0000aaaa', 'br-oracle-abcd1234', 'br-oracle-cdn-v1'], session });
  await settle();
  assert.deepStrictEqual(log.deleted, ['br-oracle-0000aaaa']);
  assert.strictEqual(log.updates, 1);
  assert.strictEqual(log.reloads, 1);
  // 読み直した後（同じ版）に、まだ別の版の控えが見えても、もう読み直さない
  const again = runGuard({ keys: ['br-oracle-0000aaaa'], session });
  await settle();
  assert.strictEqual(again.log.reloads, 0);
});

t('見張り役: この版の控えだけなら、何もしない（ふだんの起動）', async () => {
  const { log } = runGuard({ keys: ['br-oracle-abcd1234', 'br-oracle-cdn-v1'] });
  await settle();
  assert.deepStrictEqual(log.deleted, []);
  assert.strictEqual(log.reloads, 0);
  assert.strictEqual(log.updates, 0);
});

t('見張り役: 初めて開いた時（控えが無い）は、何もしない', async () => {
  const { log } = runGuard({ keys: [] });
  await settle();
  assert.strictEqual(log.reloads, 0);
});

t('見張り役: 印を残せない時（sessionStorage が使えない）は、控えは消すが読み直さない（繰り返しを防ぐ）', async () => {
  const { log } = runGuard({ keys: ['br-oracle-0000aaaa'], session: memStore(true) });
  await settle();
  assert.deepStrictEqual(log.deleted, ['br-oracle-0000aaaa']);
  assert.strictEqual(log.reloads, 0);
});

t('見張り役: 版の分からない時・控えや service worker が使えない時は、何もしない', async () => {
  for (const o of [
    { src: 'https://a.example/assets/app-critical.min.js' },
    { src: null },
    { noCaches: true },
    { noSw: true },
  ]) {
    const { log } = runGuard(Object.assign({ keys: ['br-oracle-0000aaaa'] }, o));
    await settle();
    assert.strictEqual(log.reloads, 0, JSON.stringify(o));
    assert.deepStrictEqual(log.deleted, [], JSON.stringify(o));
  }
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

// ─── 2) controllerchange
function setupSw(o) {
  const c = makeCtx();
  c.console = { log() {}, warn() {}, info() {}, error() {}, debug() {} };
  const listeners = {};
  const reg = { scope: '/', update: () => Promise.resolve(), addEventListener() {}, installing: null };
  c.navigator.serviceWorker = {
    controller: o.hadController ? { scriptURL: 'https://a.example/sw.js', postMessage() {} } : null,
    register: () => Promise.resolve(reg),
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
  };
  c.sessionStorage = o.session || memStore(false);
  let reloads = 0;
  c.location.reload = () => {
    reloads++;
  };
  c.setInterval = () => 0; // 30 分ごとの更新確認は動かさない
  c._setupServiceWorker();
  return { c, fire: () => listeners.controllerchange && listeners.controllerchange(), reloads: () => reloads };
}

t('controllerchange: 版の入れ替え（開いた時に service worker が付いていた）では、1 回だけ読み直す', () => {
  const s = setupSw({ hadController: true });
  s.fire();
  assert.strictEqual(s.reloads(), 1);
  s.fire();
  assert.strictEqual(s.reloads(), 1, '同じ画面で 2 回は読み直さない');
});

t('controllerchange: 読み直した直後（1 分以内）の画面では、もう読み直さない（繰り返しを防ぐ）', () => {
  const session = memStore(false);
  const a = setupSw({ hadController: true, session });
  a.fire();
  assert.strictEqual(a.reloads(), 1);
  const b = setupSw({ hadController: true, session });
  b.fire();
  assert.strictEqual(b.reloads(), 0);
});

t('controllerchange: 初めて開いた時（service worker が付いていなかった）は読み直さない', () => {
  const s = setupSw({ hadController: false });
  s.fire();
  assert.strictEqual(s.reloads(), 0);
});

t('controllerchange: 更新の通知を押した時は、初めての時でも読み直す', () => {
  const s = setupSw({ hadController: false });
  s.c.window._markSwUpdateRequested();
  s.fire();
  assert.strictEqual(s.reloads(), 1);
});

t('controllerchange: 印を残せない時は、押した時だけ読み直す', () => {
  const s = setupSw({ hadController: true, session: memStore(true) });
  s.fire();
  assert.strictEqual(s.reloads(), 0);
  const u = setupSw({ hadController: true, session: memStore(true) });
  u.c.window._markSwUpdateRequested();
  u.fire();
  assert.strictEqual(u.reloads(), 1);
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
