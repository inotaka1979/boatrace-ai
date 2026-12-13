/**
 * 共通 vm ハーネス: assets/app.js を sandbox に読み込み、top-level 関数を
 * ctx.<name> として公開したコンテキストを返す。
 *
 * 各テストで localStorage / document / MessageChannel 等のスタブを重複定義
 * していたのを一本化する（PR-1 / PR-2）。予測パス (predictRace 等) を実データ
 * 形状で叩くテストはこのハーネスを使う。
 *
 *   const { makeCtx } = require('./_vm_harness');
 *   const ctx = makeCtx();
 *   ctx.programData = ...; const bets = ctx.predictRace(7, 3);
 *
 * 2026-12-01: 選手・モーター・場の成績の集計 (formDB = data/db/form.json)。アプリは、起動して読み込むまで null で、
 *   null の間の予想は L1 だけになる（src/analysis/predict_race.js）。ハーネスは「読み込んだ後」を既定にする:
 *   中身が空の集計（どの選手も「集計なし」= 縮める先の値）を入れておく。
 *     makeCtx()                 … 空の集計あり（ふだんの予想 = L1 と L2 を混ぜる）
 *     makeCtx({ form: null })   … 集計なし（読めなかった時 = L1 だけ。読み込む前を見る時は ctx._formTried = false）
 *     makeCtx({ form: 集計 })   … その集計
 *   空の集計では、どの選手も「集計に居ない選手」（新人の扱い）になる。本番では、ほぼ全員が集計に居る。
 *   選手の強さを見るテストは formWith / formByClass で集計を作る。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_CODE = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'app.js'), 'utf8');

// 中身が空の集計（2000-01-01 まで足した形。どの日のレースにも「前の日までの集計」として使える）
function emptyForm() {
  return { v: 1, asof: '20000101', day: 2451545, r: {}, m: {}, vc: {} };
}

/**
 * テスト用の集計を作る: 選手ごとに「ふつうの成績」（どのコースでも全体の平均どおり・評価 0・ST 0.16）を持たせ、
 * 指定した分だけ変える。予想の重みは、選手の強さの多くを集計から読むので、「強い選手・弱い選手」を作るテストは
 * 番組表の値（全国勝率など）だけでなく、集計もそろえて動かす。
 *   ctx    … makeCtx() の戻り値（並び FORM と formDayNum を使う）
 *   asof   … 最後に足した日 'YYYYMMDD'（その次の日からのレースの予想に使える）
 *   racers … [登録番号] か [{ rid, jr（評価）, st（ST）, res（着順の残差。負 = 良い）, mult（コース別の 1 着・連対の率の倍率）}]
 */
const FORM_PW = [0.42, 0.14, 0.12, 0.1, 0.06, 0.03], FORM_P2 = [0.6, 0.36, 0.33, 0.29, 0.21, 0.13], FORM_P3 = [0.71, 0.53, 0.5, 0.46, 0.38, 0.28];
function formWith(ctx, asof, racers) {
  const F = ctx.FORM;
  const day = ctx.formDayNum(asof);
  const st = { v: 1, asof: String(asof), day: day, r: {}, m: {}, vc: {} };
  (racers || []).forEach((x) => {
    const o = typeof x === 'object' ? x : { rid: x };
    const a = new Array(F.R_LEN).fill(0);
    const stv = o.st == null ? 0.16 : o.st, res = o.res || 0, m = o.mult == null ? 1 : o.mult;
    a[F.R_LD] = day; a[F.R_SER] = -1; a[F.R_JR] = o.jr || 0;
    [[F.R_S, 60], [F.R_L, 200]].forEach(([q, k]) => { a[q] = k; a[q + 1] = res * k; a[q + 2] = stv * k; a[q + 3] = k; });
    for (let c = 0; c < 6; c++) {
      const q = F.R_C + c * F.R_CN, k = 35;
      a[q] = k; a[q + 1] = Math.min(k, k * FORM_PW[c] * m); a[q + 2] = Math.min(k, k * FORM_P2[c] * m); a[q + 3] = Math.min(k, k * FORM_P3[c] * m);
      a[q + 4] = stv * k; a[q + 5] = k; a[q + 6] = k * (F.EXPFIN[c] + res);
    }
    st.r[o.rid] = a;
  });
  return st;
}

/**
 * 番組表の艇から、級に見合った集計を作る（合成のレースを「ふつうの選手たち」にするため）。
 *   値は、実物の集計 (data/db/form.json・2026-11-30) の級ごとの平均: 評価・着順の残差・ST・コース別の率の倍率
 *   （A1 は 1 コース 1 着率 0.71・B1 は 0.42）。
 */
const FORM_BY_CLASS = {
  1: { jr: 1.0, res: -0.5, st: 0.147, mult: 1.65 },
  2: { jr: 0.5, res: -0.2, st: 0.159, mult: 1.35 },
  3: { jr: -0.15, res: 0.35, st: 0.173, mult: 1.0 },
  4: { jr: -0.75, res: 0.8, st: 0.187, mult: 0.8 },
};
function formByClass(ctx, asof, boats) {
  return formWith(ctx, asof, (boats || []).map((b) => Object.assign({ rid: b.racer_number }, FORM_BY_CLASS[b.racer_class_number] || FORM_BY_CLASS[3])));
}

function makeCtx(opts) {
  // 2026-12-13: opts.localStorage = 起動の前に入れておく保存データ（{ key: 文字列 }。起動時の処理を見るテスト用）。
  //   渡した時は、本物と同じく `for (k in localStorage)` で保存したキーが並ぶ（起動時に保存量を数える処理が動く）。
  const localStore = Object.assign({}, (opts && opts.localStorage) || {});
  const lsApi = {
    getItem: (k) => (k in localStore ? localStore[k] : null),
    setItem: (k, v) => { localStore[k] = String(v); },
    removeItem: (k) => { delete localStore[k]; },
    key: (i) => Object.keys(localStore)[i] || null,
    get length() { return Object.keys(localStore).length; },
  };
  const ls = !(opts && opts.localStorage) ? lsApi : new Proxy({}, {
    get: (_, p) => (p in lsApi ? lsApi[p] : localStore[p]),
    set: (_, p, v) => {
      if (p in lsApi) Object.defineProperty(lsApi, p, { value: v, writable: true, configurable: true, enumerable: true });
      else localStore[p] = String(v);
      return true;
    },
    has: (_, p) => p in lsApi || p in localStore,
    ownKeys: () => Object.keys(localStore),
    getOwnPropertyDescriptor: (_, p) =>
      p in localStore ? { value: localStore[p], writable: true, enumerable: true, configurable: true } : undefined,
  });
  const stub = {
    console, Date, Math, Number, Array, Object, JSON, String, Boolean,
    Map, Set, WeakMap, WeakSet, Promise, Error, TypeError, RangeError,
    setTimeout, setInterval, clearInterval, clearTimeout,
    parseInt, parseFloat, isNaN, isFinite,
    URL, URLSearchParams, TextEncoder, TextDecoder,
    MessageChannel: class {
      constructor() { this.port1 = { onmessage: null }; this.port2 = { postMessage: () => {} }; }
    },
    fetch: () => Promise.reject(new Error('no network in vm harness')),
    localStorage: ls,
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} },
    window: { addEventListener: () => {}, removeEventListener: () => {} },
    document: {
      getElementById: () => ({ innerHTML: '', addEventListener: () => {}, value: '', style: {}, textContent: '' }),
      createElement: () => ({ textContent: '', innerHTML: '', addEventListener: () => {}, style: {} }),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
      head: { appendChild: () => {} },
    },
    navigator: { onLine: true, serviceWorker: undefined },
    location: { hostname: 'test', search: '', pathname: '/', hash: '', reload: () => {}, replace: () => {} },
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    alert: () => {}, confirm: () => true, prompt: () => '',
    caches: undefined, indexedDB: undefined, scheduler: undefined,
    requestIdleCallback: undefined, Notification: undefined, Chart: undefined, Worker: undefined,
    SharedArrayBuffer: undefined,
  };
  stub.globalThis = stub;
  stub.self = stub;
  const ctx = vm.createContext(stub);
  try {
    vm.runInContext(APP_CODE, ctx, { timeout: 8000 });
  } catch (_) {
    // 起動時 loadAllData 等が fetch reject / 未定義 browser API で例外になるが、
    // 関数定義は同期的に完了済み。予測パスの呼び出しには影響しない。
  }
  ctx.formDB = opts && 'form' in opts ? opts.form : emptyForm();
  // 集計の最初の読み込みは「終わった」を既定にする（終わる前の L1 だけの予想は、履歴に入れない。
  //   その動きを見るテストは ctx._formTried = false に戻す）
  ctx._formTried = true;
  return ctx;
}

module.exports = { makeCtx, emptyForm, formWith, formByClass, FORM_BY_CLASS };
