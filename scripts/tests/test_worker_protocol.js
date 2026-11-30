/**
 * Web Worker プロトコル smoke test（2026-08-11 追加）
 *
 * 背景: assets/worker.js + assets/worker_predictor.js を読み込むテストが 1 本も
 * 無く、commit 1e25058c が worker のローカル state 宣言
 * (l2trainStep / l2learnedKeys / L2_LR0 / L2_LR_TAU / L2_LAMBDA / L2_KEY_LIMIT)
 * を巻き込み削除したことに気付けなかった。worker_predictor.js は 'use strict'
 * なので、worker.js の `l2trainStep = state.trainStep` が未宣言代入 →
 * ReferenceError となり、sync_state / batch_learn が全滅、predict は
 * programData 未設定のまま null を返す（実ブラウザ 100% で Worker 経路が沈黙）。
 *
 * 本テストは worker を実際の message protocol で 1 往復させ、
 *   - error 応答が返らないこと
 *   - predict が null ではなく実際の予想を返すこと
 * を検証する。
 *
 *   node scripts/tests/test_worker_protocol.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const PREDICTOR = fs.readFileSync(path.join(ROOT, 'assets', 'worker_predictor.js'), 'utf8');
const WORKER = fs.readFileSync(path.join(ROOT, 'assets', 'worker.js'), 'utf8');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', e.message); fail++; }
}

function boat(bn, cls, nat) {
  return {
    racer_boat_number: bn, racer_number: 4000 + bn, racer_class_number: cls,
    racer_national_top_1_percent: nat, racer_local_top_2_percent: 30 + nat * 3,
    racer_assigned_motor_top_2_percent: 35, racer_assigned_boat_top_2_percent: 34,
    racer_flying_count: 0, racer_late_start_count_in_current_term: 0,
  };
}

/** worker context を組み立て、送信したメッセージへの応答配列を返すハンドルを作る */
function makeWorker() {
  const posted = [];
  const listeners = [];
  const store = {};
  const self = {
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    // 実ブラウザの postMessage と同じく structured clone する（関数を含む結果は DataCloneError）
    postMessage: (m) => posted.push(structuredClone(m)),
    location: { href: 'https://example.test/assets/worker.js' },
    importScripts: () => { /* 下で明示的に評価済み */ },
    fetch: () => Promise.reject(new Error('no network in worker smoke test')),
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    Date, Math, JSON, Object, Array, Number, String, Boolean, Promise, Error, TypeError,
    Map, Set, isNaN, isFinite, parseInt, parseFloat, setTimeout, clearTimeout,
  };
  self.self = self;
  self.globalThis = self;
  const ctx = vm.createContext(self);
  // worker.js は importScripts('worker_predictor.js') で読むので、先に評価しておく
  vm.runInContext(PREDICTOR, ctx, { filename: 'worker_predictor.js' });
  vm.runInContext(WORKER, ctx, { filename: 'worker.js' });
  return {
    ctx,
    posted,
    send(msg) { listeners.forEach((fn) => fn({ data: msg })); return posted; },
  };
}

const RACE = {
  race_closed_at: '2026-08-11 15:30', race_grade_number: 1,
  boats: [boat(1, 1, 7), boat(2, 2, 5), boat(3, 2, 5), boat(4, 3, 4.5), boat(5, 3, 4), boat(6, 4, 3.5)],
};
const PREVIEW = {
  weather: { wind_speed: 2, wind_direction: 1, wave_height: 2, water_temperature: 24 },
  boats: {
    1: { racer_course_number: 1, racer_exhibition_time: 6.70, racer_start_timing: 0.13 },
    2: { racer_course_number: 2, racer_exhibition_time: 6.75, racer_start_timing: 0.15 },
    3: { racer_course_number: 3, racer_exhibition_time: 6.80, racer_start_timing: 0.16 },
    4: { racer_course_number: 4, racer_exhibition_time: 6.83, racer_start_timing: 0.17 },
    5: { racer_course_number: 5, racer_exhibition_time: 6.86, racer_start_timing: 0.18 },
    6: { racer_course_number: 6, racer_exhibition_time: 6.90, racer_start_timing: 0.20 },
  },
};

console.log('[worker: 必須ローカル state の宣言]');
t('l2trainStep / l2learnedKeys / L2_* が worker context に定義されている', () => {
  const w = makeWorker();
  ['l2trainStep', 'l2learnedKeys', 'L2_LR0', 'L2_LR_TAU', 'L2_LAMBDA', 'L2_KEY_LIMIT'].forEach((n) => {
    const v = vm.runInContext('typeof ' + n, w.ctx);
    assert.notStrictEqual(v, 'undefined', n + ' が未定義（1e25058c の退行）');
  });
});

console.log('[worker protocol の 1 往復]');
t('sync_state が error を返さない（strict mode の未宣言代入で落ちない）', () => {
  const w = makeWorker();
  w.send({ type: 'sync_state', state: { l2weights: [], trainStep: 42, programData: {}, previewData: {} } });
  const errs = w.posted.filter((m) => m && m.type === 'error');
  assert.strictEqual(errs.length, 0, 'error: ' + JSON.stringify(errs[0] || {}));
  assert.ok(w.posted.some((m) => m.type === 'sync_done'), 'sync_done が返らない');
  assert.strictEqual(vm.runInContext('l2trainStep', w.ctx), 42, 'trainStep が反映されない');
});

t('predict がエラーを返さず、6 艇の正規化された予想を返す', () => {
  // 2026-11-19: 従来は「結果 or 明示エラー」を許容していたため、worker が毎回
  //   ReferenceError (CLASS_COURSE_MULT / DEFAULT_ENTRY_BY_STADIUM 未定義) で落ちて
  //   main thread fallback していたのを検出できなかった。エラーは不合格とする。
  for (const pv of [PREVIEW, undefined]) {
    const w = makeWorker();
    w.send({
      type: 'predict', reqId: 1,
      input: { sid: 7, raceNum: 3, state: { programData: { 7: { 3: RACE } }, previewData: pv ? { 7: { 3: pv } } : {} } },
    });
    const err = w.posted.find((m) => m && m.type === 'error');
    assert.ok(!err, (pv ? '展示あり' : '展示なし') + ' で worker error: ' + (err && err.error));
    const done = w.posted.find((m) => m && m.type === 'predict_done');
    assert.ok(done && done.result, 'predict_done / result が無い');
    assert.ok(Array.isArray(done.result.marks) && done.result.marks.length === 6, 'marks が 6 艇でない');
    const sum = done.result.marks.reduce((a, m) => a + m.prob, 0);
    assert.ok(Math.abs(sum - 1) < 1e-6, 'marks の確率和が 1 でない: ' + sum);
  }
});

t('batch_learn が state 未宣言で落ちない', () => {
  const w = makeWorker();
  w.send({ type: 'batch_learn', reqId: 2, input: { state: { l2weights: [], trainStep: 0, learnedKeys: {} } } });
  const errs = w.posted.filter((m) => m && m.type === 'error' && /is not defined/.test(String(m.error)));
  assert.strictEqual(errs.length, 0, '未宣言参照: ' + JSON.stringify(errs[0] || {}));
});

// =============================================================================
// main thread との等価性（2026-11-19 追加）
//   worker 経路が「動く」だけでなく「main と同じ予想・同じ学習結果を返す」ことを固定する。
//   従来は worker の定数が手作業コピーで、L2_INIT_WEIGHTS[3] / STADIUM_WIND_PROFILE が
//   main から乖離しており、動いたとしても main と違う予想を出す状態だった。
// =============================================================================
const { makeCtx } = require('./_vm_harness');
const FIX_DIR = path.join(ROOT, 'tests', 'fixtures', 'golden');
const GOLDEN = ['race_honmei', 'race_konsen', 'race_arare'];
const SETTINGS = { betCount3: 10, betCount2: 5, betCountAna: 3, betMethod: 'prob', evMode: false, kpiMode: 'balanced' };
// main の escText と同じ実装（2026-11-20 から main も DOM 非依存。旧: harness の document は innerHTML が
//   常に '' なので上書きしていた）
const domEscText = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/ /g, '&nbsp;');
const loadFx = (name) => JSON.parse(fs.readFileSync(path.join(FIX_DIR, name + '.json'), 'utf8'));

console.log('[worker ≡ main: predictRace]');
for (const name of GOLDEN) {
  for (const withPv of [true, false]) {
    t(name + (withPv ? ' 展示あり' : ' 展示なし') + ': worker の予想が main と完全一致', () => {
      const fx = loadFx(name);
      const programData = { [fx.sid]: { [fx.rno]: fx.program } };
      const previewData = withPv ? { [fx.sid]: { [fx.rno]: fx.preview } } : {};
      const oddsData = { odds: [fx.odds] };

      const m = makeCtx();
      Object.assign(m, { programData, previewData, oddsData, racerDB: {}, stadiumDB: {}, l2trainStep: 0, settings: SETTINGS });
      m.escText = domEscText;
      const expected = JSON.parse(JSON.stringify(m.predictRace(fx.sid, fx.rno)));

      const w = makeWorker();
      w.send({ type: 'sync_state', state: { programData, previewData, oddsData, racerDB: {}, stadiumDB: {}, trainStep: 0, settings: SETTINGS } });
      w.send({ type: 'predict', reqId: 1, input: { sid: fx.sid, raceNum: fx.rno } });
      const err = w.posted.find((p) => p && p.type === 'error');
      assert.ok(!err, 'worker error: ' + (err && err.error));
      const got = JSON.parse(JSON.stringify(w.posted.find((p) => p.type === 'predict_done').result));
      assert.deepStrictEqual(got, expected);
    });
  }
}

console.log('[worker ≡ main: main の _syncWorkerState 経由（DB・校正が効いている状態）]');
// golden は DB 空・校正 identity なので、それらを worker に送らなくても一致してしまう。
//   選手 / 場 DB に中身を入れた状態と、場別 Platt / isotonic を効かせた状態で、
//   main が実際に送る sync_state を受けた worker が main と一致することを確認する。
// 2026-11-19: worker は DB を自前 fetch していたが /assets/data/db/ を取りに行き 404 で常に空、
//   実データで 30/30 レース main と食い違っていた。main から送る方式に変えたのを固定する。
const RACER_DB = {};
[4101, 4102, 4103, 4104, 4105, 4106].forEach((rn, i) => {
  RACER_DB[rn] = {
    name: 'R' + rn, classNum: 1 + (i % 4),
    courseStats: { [String(i + 1)]: { races: 40, win: 18 - i * 3, top2: 26 - i * 3, top3: 30 - i * 2, avgST: 0.14 + i * 0.01 } },
    courseStyle: {},
    recentResults: [1, 2, 3, 4, 5].map((k) => ({ date: '2026111' + k, place: ((i + k) % 6) + 1, course: i + 1 })),
    lastUpdated: '20261118',
  };
});
const STADIUM_DB = { 12: { courseWinRate: { 1: { races: 500, win: 220 }, 2: { races: 500, win: 80 }, 3: { races: 500, win: 70 },
  4: { races: 500, win: 60 }, 5: { races: 500, win: 40 }, 6: { races: 500, win: 30 } }, techniqueRate: {}, courseTechnique: {} } };
const CALIB_CASES = {
  '選手 / 場 DB あり': () => ({ racerDB: RACER_DB, stadiumDB: STADIUM_DB }),
  '場別 Platt': (sid) => ({ calibrationMethod: 'platt', plattCoeffsByStadium: { [String(sid)]: { a: 1.6, b: 0.3, n: 150, fittedAt: 1 } } }),
  // 2026-11-20: オリジナル展示（一周・まわり足）。従来 worker には同期されず、対応 5 場で予想が食い違っていた
  'オリジナル展示': (sid, rno) => ({
    origExhibIndex: { [sid]: { [rno]: { 1: { turn_time: 5.9, lap_time: 37.9 }, 2: { turn_time: 5.4, lap_time: 37.1 },
      3: { turn_time: 6.0, lap_time: 38.2 }, 4: { turn_time: 6.1, lap_time: 38.0 }, 5: { turn_time: 5.8, lap_time: 37.6 },
      6: { turn_time: 6.3, lap_time: 38.5 } } } },
  }),
  isotonic: () => ({
    calibrationMethod: 'isotonic',
    isotonicCoeffs: { points: [{ x: 0, y: 0.02 }, { x: 0.2, y: 0.15 }, { x: 0.5, y: 0.55 }, { x: 1, y: 0.95 }], fittedAt: 1, n: 300 },
  }),
};
// main ctx に case の state を反映（DB は main が読み書きするので複製して渡す）
function applyCase(m, c) {
  if (c.calibrationMethod) m._calibrationMethod = c.calibrationMethod;
  if (c.plattCoeffsByStadium) m._plattCoeffsByStadium = c.plattCoeffsByStadium;
  if (c.isotonicCoeffs) m._isotonicCoeffs = c.isotonicCoeffs;
  if (c.racerDB) m.racerDB = structuredClone(c.racerDB);
  if (c.stadiumDB) m.stadiumDB = structuredClone(c.stadiumDB);
  if (c.origExhibIndex) m._origExhibIndex = structuredClone(c.origExhibIndex);
}
for (const label of Object.keys(CALIB_CASES)) {
  t(label + ' の予想が main と完全一致（かつ既定状態とは異なる）', () => {
    const fx = loadFx('race_konsen');
    const programData = { [fx.sid]: { [fx.rno]: fx.program } };
    const previewData = { [fx.sid]: { [fx.rno]: fx.preview } };
    const oddsData = { odds: [fx.odds] };
    const calib = CALIB_CASES[label](fx.sid, fx.rno);
    const mainPredict = (withCalib) => {
      const m = makeCtx();
      Object.assign(m, { programData, previewData, oddsData, racerDB: {}, stadiumDB: {}, l2trainStep: 0, settings: SETTINGS });
      m.escText = domEscText;
      if (withCalib) applyCase(m, calib);
      return JSON.parse(JSON.stringify(m.predictRace(fx.sid, fx.rno)));
    };
    const expected = mainPredict(true);
    assert.notDeepStrictEqual(expected.marks, mainPredict(false).marks, '既定状態と同じ予想になった（テストの前提が崩れている）');

    // worker へ渡す state は手作りせず、main の _syncWorkerState が実際に送るものを使う
    //   （main 側の送り忘れも検出するため）
    const m = makeCtx();
    Object.assign(m, { programData, previewData, oddsData, racerDB: {}, stadiumDB: {}, l2trainStep: 0, settings: SETTINGS });
    applyCase(m, calib);
    const sent = [];
    m._getAppWorker = () => ({ postMessage: (msg) => sent.push(structuredClone(msg)) });
    m._syncWorkerState();
    const syncMsg = sent.find((x) => x.type === 'sync_state');
    assert.ok(syncMsg, 'main の _syncWorkerState が sync_state を送らない');

    const w = makeWorker();
    w.send(syncMsg);
    w.send({ type: 'predict', reqId: 1, input: { sid: fx.sid, raceNum: fx.rno } });
    const err = w.posted.find((p) => p && p.type === 'error');
    assert.ok(!err, 'worker error: ' + (err && err.error));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.posted.find((p) => p.type === 'predict_done').result)), expected);
  });
}

// 2026-11-29: 欠場の艇を外した予想（出走する 5 艇だけで採点）。本番の応答 3 レース（absent_races.json）。
//   欠場の見分け・枠（内から何番目か）・5 艇の特徴量は score_helpers.js / l2_features.js にあり、worker には
//   同じソースが入る。worker に結果は送っていないので、予想は結果（着順コード 16）を見ない。
console.log('[worker ≡ main: 欠場のあるレース（出走する艇だけの予想）]');
const ABSENT_FX = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'tests', 'fixtures', 'absent_races.json'), 'utf8'));
const TODAY_ISO = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
function absentInputs(kind, flagProgram) {
  const today = TODAY_ISO();
  const re = (r) => Object.assign(JSON.parse(JSON.stringify(r)), { race_date: today });
  const idx = makeCtx();
  const programs = ABSENT_FX.programs.map(re);
  if (flagProgram) {
    ABSENT_FX.races.forEach((r, i) => {
      programs[i].boats.find((b) => b.racer_boat_number === r.absent[0]).racer_absent = true;
    });
  }
  const programData = JSON.parse(JSON.stringify(idx.indexByStadiumRace({ programs }, 'programs')));
  const previewData = kind ? JSON.parse(JSON.stringify(idx.indexPreviews({ previews: ABSENT_FX[kind].map(re) }))) : {};
  return { programData, previewData };
}
for (const [label, kind, flag] of [['修正前の Worker の行', 'previews_worker_old', false], ['上流の行', 'previews_upstream', false], ['番組表の印だけ（展示なし）', null, true]]) {
  for (const step of [0, 4000]) {
    t(label + (step ? '・端末の学習あり' : '') + ': worker の予想が main と完全一致し、欠場の艇が入っていない', () => {
      const { programData, previewData } = absentInputs(kind, flag);
      const oddsData = { odds: [] };
      const m = makeCtx();
      Object.assign(m, { programData, previewData, oddsData, racerDB: {}, stadiumDB: {}, l2trainStep: step, settings: SETTINGS });
      m.escText = domEscText;
      const w = makeWorker();
      w.send({ type: 'sync_state', state: { programData, previewData, oddsData, racerDB: {}, stadiumDB: {}, trainStep: step, settings: SETTINGS } });
      let n = 0;
      ABSENT_FX.races.forEach((r, i) => {
        if (kind && !previewData[r.sid]) return; // 上流に行の無い場（若松）
        const expected = JSON.parse(JSON.stringify(m.predictRace(r.sid, r.rno)));
        assert.deepStrictEqual(expected.absent, r.absent, r.name + ': main が欠場を外していない');
        assert.deepStrictEqual(expected.marks.map((x) => x.boat).sort(), [1, 2, 3, 4, 5, 6].filter((b) => r.absent.indexOf(b) < 0));
        w.send({ type: 'predict', reqId: 10 + i, input: { sid: r.sid, raceNum: r.rno } });
        const err = w.posted.find((p) => p && p.type === 'error');
        assert.ok(!err, 'worker error: ' + (err && err.error));
        const got = JSON.parse(JSON.stringify(w.posted.find((p) => p.type === 'predict_done' && p.reqId === 10 + i).result));
        assert.deepStrictEqual(got, expected, r.name);
        n++;
      });
      assert.ok(n >= 2, '比べたレースが少ない: ' + n);
    });
  }
}

console.log('[worker ≡ main: 共有定数]');
t('WORKER_SHARED_CONSTANTS の全定数が worker と main で同じ値', () => {
  // 名前の一覧は build/build.mjs から読む（二重管理しない）
  const buildSrc = fs.readFileSync(path.join(ROOT, 'build', 'build.mjs'), 'utf8');
  const mm = /const WORKER_SHARED_CONSTANTS = \[([\s\S]*?)\];/.exec(buildSrc);
  assert.ok(mm, 'build.mjs に WORKER_SHARED_CONSTANTS が無い');
  const names = mm[1].match(/'([A-Z0-9_]+)'/g).map((q) => q.slice(1, -1));
  assert.ok(names.length >= 20, '定数リストが短すぎる: ' + names.length);
  const m = makeCtx();
  const w = makeWorker();
  for (const n of names) {
    const mv = JSON.stringify(vm.runInContext(n, m));
    const wv = JSON.stringify(vm.runInContext(n, w.ctx));
    assert.strictEqual(wv, mv, n + ' が main と異なる');
  }
});

console.log('[worker: DOM 非依存]');
t('escText が document 無しで実 DOM と同じ結果を返す', () => {
  const w = makeWorker();
  const esc = (v) => vm.runInContext('escText(' + JSON.stringify(v) + ')', w.ctx);
  // 期待値は Chromium の textContent → innerHTML で採取
  assert.strictEqual(esc('a&b'), 'a&amp;b');
  assert.strictEqual(esc('<script>x</script>'), '&lt;script&gt;x&lt;/script&gt;');
  // 2026-11-20: 引用符も変換する（属性値で安全に使えるよう main と揃えて強化）
  assert.strictEqual(esc('"q" \'s\''), '&quot;q&quot; &#39;s&#39;');
  assert.strictEqual(esc('a b'), 'a&nbsp;b');
  assert.strictEqual(esc(null), '');
  assert.strictEqual(esc(''), '');
});

// learnFromResults は async なので最後にまとめて await する
// 特徴量の統計の初期値（次元は FEATURE_DIM。2026-11-30 に 24 → 26）
const FEATURE_DIM_NOW = makeCtx().FEATURE_DIM;
const freshStats = () => ({ mean: new Array(FEATURE_DIM_NOW).fill(0), m2: new Array(FEATURE_DIM_NOW).fill(0), n: 0 });
console.log('[worker ≡ main: 学習 (batch_learn ≡ learnFromResults)]');
async function learnEquivalence() {
  const programData = {}, previewData = {}, resultData = {};
  const winners = { race_honmei: 1, race_konsen: 3, race_arare: 5 };
  for (const name of GOLDEN) {
    const fx = loadFx(name);
    (programData[fx.sid] = programData[fx.sid] || {})[fx.rno] = fx.program;
    (previewData[fx.sid] = previewData[fx.sid] || {})[fx.rno] = fx.preview;
    const order = [winners[name]].concat([1, 2, 3, 4, 5, 6].filter((b) => b !== winners[name]));
    (resultData[fx.sid] = resultData[fx.sid] || {})[fx.rno] = {
      isFinished: true, results: order.map((b, i) => ({ place: i + 1, racer_boat_number: b })),
    };
  }

  const m = makeCtx();
  const init = vm.runInContext('L2_INIT_WEIGHTS.slice()', m);
  Object.assign(m, { programData, previewData, resultData, l2weights: init.slice(), l2trainStep: 0, l2learnedKeys: {}, _featureStats: freshStats() });
  await m.learnFromResults();

  const w = makeWorker();
  w.send({ type: 'batch_learn', reqId: 1, input: { resultData, programData, previewData,
    state: { l2weights: init.slice(), featureStats: freshStats(), trainStep: 0, learnedKeys: {} } } });
  const done = w.posted.find((p) => p.type === 'batch_learn_done');
  assert.ok(done && done.result, 'batch_learn_done が無い: ' + JSON.stringify(w.posted.find((p) => p.type === 'error') || {}));
  const r = done.result;
  assert.strictEqual(r.trainStep, 3, '3 レース学習していない: ' + r.trainStep);
  assert.strictEqual(r.trainStep, m.l2trainStep, 'trainStep 不一致');
  assert.deepStrictEqual(Object.keys(r.learnedKeys).sort(), Object.keys(m.l2learnedKeys).sort(), '学習済みキー不一致');
  assert.deepStrictEqual(r.l2weights, Array.from(m.l2weights), '学習後の重み不一致');
  assert.deepStrictEqual(r.featureStats, JSON.parse(JSON.stringify(m._featureStats)), 'featureStats 不一致');
}

// 2026-11-29: 展示が届いていない行・5 艇分だけ届いた行でも、main と worker の学習が同じ順位を使う。
//   それまでは、展示タイム 0 の艇を main は「最速」、worker は「最下位」として学習していた（previewRanks に一本化）。
//   行は本番の応答（scripts/tests/fixtures/previews_before_exhibition.json）。
async function learnEquivalenceWithoutExhibition() {
  const FX = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'tests', 'fixtures', 'previews_before_exhibition.json'), 'utf8'));
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const rows = (k) => FX[k].map((r) => Object.assign(JSON.parse(JSON.stringify(r)), { race_date: today }));
  const idx = makeCtx();
  const programData = JSON.parse(JSON.stringify(idx.indexByStadiumRace({ programs: rows('programs') }, 'programs')));
  const previewData = JSON.parse(JSON.stringify(idx.indexPreviews({ previews: rows('previews') })));
  const resultData = {};
  for (const [sid, rn, win] of [[1, 2, 1], [6, 12, 2], [14, 12, 6], [1, 1, 3]]) {
    const order = [win].concat([1, 2, 3, 4, 5, 6].filter((b) => b !== win));
    (resultData[sid] = resultData[sid] || {})[rn] = { isFinished: true, results: order.map((b, i) => ({ place: i + 1, racer_boat_number: b })) };
  }
  const m = makeCtx();
  const init = vm.runInContext('L2_INIT_WEIGHTS.slice()', m);
  Object.assign(m, { programData, previewData, resultData, l2weights: init.slice(), l2trainStep: 0, l2learnedKeys: {}, _featureStats: freshStats() });
  m._getAppWorker = () => null;
  await m.learnFromResults();
  assert.strictEqual(m.l2trainStep, 4, 'main が 4 レース学習していない: ' + m.l2trainStep);

  const w = makeWorker();
  w.send({ type: 'batch_learn', reqId: 1, input: { resultData, programData, previewData,
    state: { l2weights: init.slice(), featureStats: freshStats(), trainStep: 0, learnedKeys: {} } } });
  const done = w.posted.find((p) => p.type === 'batch_learn_done');
  assert.ok(done && done.result, 'batch_learn_done が無い: ' + JSON.stringify(w.posted.find((p) => p.type === 'error') || {}));
  assert.strictEqual(done.result.trainStep, 4);
  assert.deepStrictEqual(done.result.l2weights, Array.from(m.l2weights), '学習後の重み不一致');
  assert.deepStrictEqual(done.result.featureStats, JSON.parse(JSON.stringify(m._featureStats)), 'featureStats 不一致');
  assert.notDeepStrictEqual(done.result.l2weights, init, '重みが動いていない（学習していない）');
}

// 2026-11-29: 欠場のあるレース（本番の応答 3 レース）の学習。出走した 5 艇だけで学習し、main と worker で同じ。
//   結果は本番の形のまま（鳴門・宮島 = 上流の行 = 欠場の艇は着順コード 16 / 若松 = Worker が読んだ行 = 5 艇だけ）。
//   withPreviews = false は、展示が無く結果のコード 16 だけで欠場が分かる場合（若松は分からないので 6 艇で学習する）。
async function learnEquivalenceAbsent(withPreviews) {
  const { programData, previewData } = absentInputs(withPreviews ? 'previews_worker_old' : null, false);
  const today = TODAY_ISO();
  const idx = makeCtx();
  const resultData = JSON.parse(JSON.stringify(idx.indexResults({ results: ABSENT_FX.results.map((r) => Object.assign(JSON.parse(JSON.stringify(r)), { race_date: today })) })));
  const m = makeCtx();
  const init = vm.runInContext('L2_INIT_WEIGHTS.slice()', m);
  Object.assign(m, { programData, previewData, resultData, l2weights: init.slice(), l2trainStep: 0, l2learnedKeys: {}, _featureStats: freshStats() });
  m._getAppWorker = () => null;
  const sizes = [];
  const origUpdate = m.l2Update;
  m.l2Update = function (f6, win) {
    sizes.push(f6.length);
    return origUpdate(f6, win);
  };
  await m.learnFromResults();
  assert.strictEqual(m.l2trainStep, 3, 'main が 3 レース学習していない: ' + m.l2trainStep);
  assert.deepStrictEqual(sizes.slice().sort(), withPreviews ? [5, 5, 5] : [5, 5, 6], '学習した艇の数');

  const w = makeWorker();
  w.send({ type: 'batch_learn', reqId: 1, input: { resultData, programData, previewData,
    state: { l2weights: init.slice(), featureStats: freshStats(), trainStep: 0, learnedKeys: {} } } });
  const done = w.posted.find((p) => p.type === 'batch_learn_done');
  assert.ok(done && done.result, 'batch_learn_done が無い: ' + JSON.stringify(w.posted.find((p) => p.type === 'error') || {}));
  assert.strictEqual(done.result.trainStep, 3);
  assert.deepStrictEqual(done.result.l2weights, Array.from(m.l2weights), '学習後の重み不一致');
  assert.deepStrictEqual(done.result.featureStats, JSON.parse(JSON.stringify(m._featureStats)), 'featureStats 不一致');
  assert.strictEqual(done.result.featureStats.n, sizes.reduce((a, b) => a + b, 0), '特徴量の統計に入れた艇の数');
  assert.notDeepStrictEqual(done.result.l2weights, init, '重みが動いていない（学習していない）');
}

// 2026-11-30: アプリの実物の流れ（main の learnFromResults → worker の batch_learn）で、選手 DB・場 DB が入っている時の学習。
//   main は、batch_learn の前に sync_state を送る。worker が特徴量を作る時の DB は、それで届いた分だけだから。
//   それまでは、その回の最初の学習がどの sync_state よりも先に走り、worker の DB は空のままだった
//   （選手のコース別成績・直近の着順・場のコース別成績が「無い」特徴量で重みを動かしていた）。
//   上の 4 つの等価性のテストは、main も worker も DB が空なので、この食い違いを踏めなかった。
async function learnViaWorkerWithDb() {
  const programData = {}, previewData = {}, resultData = {};
  const winners = { race_honmei: 1, race_konsen: 3, race_arare: 5 };
  for (const name of GOLDEN) {
    const fx = loadFx(name);
    (programData[fx.sid] = programData[fx.sid] || {})[fx.rno] = fx.program;
    (previewData[fx.sid] = previewData[fx.sid] || {})[fx.rno] = fx.preview;
    const order = [winners[name]].concat([1, 2, 3, 4, 5, 6].filter((b) => b !== winners[name]));
    (resultData[fx.sid] = resultData[fx.sid] || {})[fx.rno] = {
      isFinished: true, results: order.map((b, i) => ({ place: i + 1, racer_boat_number: b })),
    };
  }
  // 出走する全選手にコース別成績と直近の着順、開催場にコース別成績を入れる（本番の起動時の読み込みと同じ形）
  const seedDb = (c) => {
    c.racerDB = {}; c.stadiumDB = {}; c.pairwiseDB = {};
    for (const sid in programData) {
      c.stadiumDB[sid] = { courseWinRate: {}, techniqueRate: {}, courseTechnique: {} };
      [0.62, 0.13, 0.11, 0.09, 0.04, 0.01].forEach((r, i) => { c.stadiumDB[sid].courseWinRate[i + 1] = { races: 400, win: Math.round(400 * r) }; });
      for (const rn in programData[sid]) programData[sid][rn].boats.forEach((b, k) => {
        const cs = {};
        [0.5, 0.2, 0.15, 0.12, 0.06, 0.03].forEach((r, i) => { const n = 30 + k; cs[i + 1] = { races: n, win: Math.round(n * r), top2: Math.round(n * r * 1.6), top3: Math.round(n * r * 2) }; });
        c.racerDB[b.racer_number] = { courseStats: cs, courseStyle: {}, recentResults: [1, 2, 3, 1, 4, 2, 1, 5, 3, 1].map((p) => ((p + k - 1) % 6) + 1), lastUpdated: '' };
      });
    }
  };
  const fresh = () => {
    const c = makeCtx();
    const init = vm.runInContext('L2_INIT_WEIGHTS.slice()', c);
    Object.assign(c, { programData, previewData, resultData, l2weights: init.slice(), l2trainStep: 0, l2learnedKeys: {}, _featureStats: freshStats() });
    seedDb(c);
    return c;
  };
  // (1) main で学習（DB あり）
  const a = fresh();
  a._getAppWorker = () => null;
  await a.learnFromResults();
  assert.strictEqual(a.l2trainStep, 3, 'main が 3 レース学習していない: ' + a.l2trainStep);

  // (2) アプリの流れのまま worker で学習（postMessage は構造化複製の代わりに JSON で複製して worker.js へ渡す）
  const b = fresh();
  const w = makeWorker();
  const types = [];
  b._getAppWorker = () => ({
    postMessage(msg) {
      types.push(msg.type);
      const before = w.posted.length;
      w.send(JSON.parse(JSON.stringify(msg)));
      w.posted.slice(before).forEach((res) => {
        if (res && res.reqId != null && b._appWorkerCallbacks.has(res.reqId)) {
          const cb = b._appWorkerCallbacks.get(res.reqId);
          b._appWorkerCallbacks.delete(res.reqId);
          cb(res);
        }
      });
    },
  });
  await b.learnFromResults();
  assert.deepStrictEqual(types, ['sync_state', 'batch_learn'], 'worker へ送った順');
  assert.ok(!w.posted.some((p) => p.type === 'error'), 'worker error: ' + JSON.stringify(w.posted.find((p) => p.type === 'error') || {}));
  assert.strictEqual(b.l2trainStep, 3, 'worker 経由で 3 レース学習していない: ' + b.l2trainStep);
  assert.deepStrictEqual(Array.from(b.l2weights), Array.from(a.l2weights), 'worker 経由の学習後の重みが、main の学習と違う');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(b._featureStats)), JSON.parse(JSON.stringify(a._featureStats)), 'featureStats 不一致');
  assert.deepStrictEqual(Object.keys(b.l2learnedKeys).sort(), Object.keys(a.l2learnedKeys).sort(), '学習済みキー不一致');

  // (3) このテストが DB の有無を見分けること: DB が届いていない worker（直す前の状態）だと、重みが違う
  const w2 = makeWorker();
  const init = vm.runInContext('L2_INIT_WEIGHTS.slice()', a);
  w2.send({ type: 'batch_learn', reqId: 1, input: { resultData, programData, previewData,
    state: { l2weights: init.slice(), featureStats: freshStats(), trainStep: 0, learnedKeys: {} } } });
  const bare = w2.posted.find((p) => p.type === 'batch_learn_done');
  assert.ok(bare && bare.result && bare.result.trainStep === 3);
  assert.notDeepStrictEqual(bare.result.l2weights, Array.from(a.l2weights), 'DB が空でも同じ重みになる（このテストでは食い違いを見分けられない）');

  // (4) 同じ結果をもう一度渡しても、何も送らない（学習するレースが無い）
  types.length = 0;
  await b.learnFromResults();
  assert.deepStrictEqual(types, [], '学習済みなのに worker へ送った: ' + types.join(','));
}

learnEquivalence().then(
  () => { console.log('  PASS: 3 レース分の学習で重み・学習回数・学習済みキー・featureStats が main と完全一致'); pass++; },
  (e) => { console.log('  FAIL: 学習の等価性\n    ', e.message); fail++; }
).then(learnEquivalenceWithoutExhibition).then(
  () => { console.log('  PASS: 展示が届いていない行・5 艇分の行（本番の応答）でも、学習後の重みが main と完全一致'); pass++; },
  (e) => { console.log('  FAIL: 学習の等価性（展示が届いていない行）\n    ', e.message); fail++; }
).then(() => learnEquivalenceAbsent(true)).then(
  () => { console.log('  PASS: 欠場のある 3 レース（本番の応答）: 出走した 5 艇だけで学習し、重みが main と完全一致'); pass++; },
  (e) => { console.log('  FAIL: 学習の等価性（欠場のあるレース）\n    ', e.message); fail++; }
).then(() => learnEquivalenceAbsent(false)).then(
  () => { console.log('  PASS: 展示が無く、結果の着順コード 16 だけで欠場が分かる場合も、重みが main と完全一致'); pass++; },
  (e) => { console.log('  FAIL: 学習の等価性（結果のコードだけ）\n    ', e.message); fail++; }
).then(learnViaWorkerWithDb).then(
  () => { console.log('  PASS: 選手 DB・場 DB が入っている時、アプリの流れ（sync_state → batch_learn）で学習した重みが main と完全一致'); pass++; },
  (e) => { console.log('  FAIL: worker 経由の学習（DB あり）\n    ', e.message); fail++; }
).then(() => {
  console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
  process.exit(fail);
});
