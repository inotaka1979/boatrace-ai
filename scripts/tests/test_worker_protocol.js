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

// 中身が空の集計（_vm_harness.js の emptyForm と同じ形。main のハーネスは、これを既定で持つ）
const EMPTY_FORM = () => ({ v: 1, asof: '20000101', day: 2451545, r: {}, m: {}, vc: {} });
// 端末の学習は止めてある（L2_LR0 = 0）。学習のコードを確かめるテストでは、この学習率に戻して動かす
const LEARN_LR = 0.0024;

/**
 * worker context を組み立て、送信したメッセージへの応答配列を返すハンドルを作る。
 *   opts.form  … 集計 (formDB)。既定は空の集計（main のハーネスと同じ）。null = 集計なし（sync_state で届く前）
 *   opts.learn … true で学習率を LEARN_LR にする（既定は配った値 = 0 = 学習しない）
 */
function makeWorker(opts) {
  const o = opts || {};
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
  vm.runInContext('formDB = ' + JSON.stringify('form' in o ? o.form : EMPTY_FORM()) + ';', ctx);
  if (o.learn) vm.runInContext('L2_LR0 = ' + LEARN_LR + ';', ctx);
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

// 2026-12-04: 🔥穴予想は、10 分以内のオッズがある時だけオッズを使う（15 倍以上を確率順）。上の golden は取得時刻の無い
//   オッズ（= 使わない）なので、新しいオッズでも worker が main と同じ買い目を返すことを確かめる。
t('race_konsen 展示あり・10 分以内のオッズ（120 通り）: worker の予想（🔥穴予想を含む）が main と完全一致', () => {
  const fx = loadFx('race_konsen');
  const programData = { [fx.sid]: { [fx.rno]: fx.program } };
  const previewData = { [fx.sid]: { [fx.rno]: fx.preview } };
  const m0 = makeCtx();
  Object.assign(m0, { programData, previewData, oddsData: { odds: [] }, racerDB: {}, stadiumDB: {}, l2trainStep: 0, settings: SETTINGS });
  const dist = m0.buildTrifectaProbDist(m0.predictRace(fx.sid, fx.rno).marks);
  const tri = {};
  Object.keys(dist).forEach((c) => { tri[c] = Math.round((0.75 / dist[c]) * 10) / 10; });
  const oddsData = { odds: [Object.assign({}, fx.odds, { trifecta: tri })], updated_at: new Date().toISOString() };

  const m = makeCtx();
  Object.assign(m, { programData, previewData, oddsData, racerDB: {}, stadiumDB: {}, l2trainStep: 0, settings: SETTINGS });
  m.escText = domEscText;
  const expected = JSON.parse(JSON.stringify(m.predictRace(fx.sid, fx.rno)));
  assert.ok(expected.ana.length === 3 && expected.ana.every((c) => tri[c] >= m.ANA_MIN_ODDS), '新しいオッズで選んだ穴: ' + expected.ana);

  const w = makeWorker();
  w.send({ type: 'sync_state', state: { programData, previewData, oddsData, racerDB: {}, stadiumDB: {}, trainStep: 0, settings: SETTINGS } });
  w.send({ type: 'predict', reqId: 1, input: { sid: fx.sid, raceNum: fx.rno } });
  const err = w.posted.find((p) => p && p.type === 'error');
  assert.ok(!err, 'worker error: ' + (err && err.error));
  const got = JSON.parse(JSON.stringify(w.posted.find((p) => p.type === 'predict_done').result));
  assert.deepStrictEqual(got, expected);
});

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

// 2026-12-01: 選手・モーター・場の成績の集計 (formDB = data/db/form.json)。特徴量の半分は、この集計から作る。
//   main は読み込んだ集計を sync_state で worker に渡す（約 1.5MB なので、替わった時だけ）。届く前の worker は、
//   main の「集計なし」と同じく L1 だけで予想する。
console.log('[worker ≡ main: 集計 (formDB) は sync_state で届く]');
// race_konsen の 6 人 (4101〜4106) に、違う成績を持たせた集計。day = 最後に足した日（通日）
function formFor(day, shift) {
  const F = makeCtx().FORM;
  const PW = [0.42, 0.14, 0.12, 0.1, 0.06, 0.03];
  const st = { v: 1, asof: 'x', day: day, r: {}, m: { 12: { e: day - 200, t: {} } }, vc: { 12: [day - 1].concat(new Array(24).fill(0)) } };
  [4101, 4102, 4103, 4104, 4105, 4106].forEach((rid, i) => {
    const a = new Array(F.R_LEN).fill(0);
    a[F.R_LD] = day - 1; a[F.R_SER] = 12; a[F.R_SER + 1] = day - 1; a[F.R_SER + 2] = 3; a[F.R_SER + 3] = (i - 2) * 0.4 + (shift || 0);
    a[F.R_JR] = (2.5 - i) * 0.3 + (shift || 0);
    [[F.R_S, 50], [F.R_L, 180]].forEach(([q, k]) => { a[q] = k; a[q + 1] = (i - 2.5) * 0.2 * k; a[q + 2] = (0.14 + i * 0.01) * k; a[q + 3] = k; });
    for (let c = 0; c < 6; c++) {
      const q = F.R_C + c * F.R_CN, k = 30;
      a[q] = k; a[q + 1] = k * PW[c] * (1.5 - i * 0.2); a[q + 2] = a[q + 1] * 1.5; a[q + 3] = a[q + 1] * 1.9; a[q + 4] = (0.14 + i * 0.01) * k; a[q + 5] = k; a[q + 6] = k * F.EXPFIN[c];
    }
    st.r[rid] = a;
  });
  return st;
}
function konsenInputs() {
  const fx = loadFx('race_konsen');
  const program = Object.assign(JSON.parse(JSON.stringify(fx.program)), { race_date: '2026-11-30' });
  return { fx, programData: { [fx.sid]: { [fx.rno]: program } }, previewData: { [fx.sid]: { [fx.rno]: fx.preview } }, oddsData: { odds: [fx.odds] } };
}
const RACE_DAY = makeCtx().formDayNum('20261130');
function mainWith(form, inputs) {
  const m = makeCtx({ form: form });
  Object.assign(m, { programData: inputs.programData, previewData: inputs.previewData, oddsData: inputs.oddsData, racerDB: {}, stadiumDB: {}, l2trainStep: 0, settings: SETTINGS });
  m.escText = domEscText;
  return m;
}
const predictOf = (m, fx) => JSON.parse(JSON.stringify(m.predictRace(fx.sid, fx.rno)));
function workerPredict(w, fx, reqId) {
  w.send({ type: 'predict', reqId: reqId, input: { sid: fx.sid, raceNum: fx.rno } });
  const err = w.posted.find((p) => p && p.type === 'error');
  assert.ok(!err, 'worker error: ' + (err && err.error));
  return JSON.parse(JSON.stringify(w.posted.find((p) => p.type === 'predict_done' && p.reqId === reqId).result));
}
t('集計のある main が送る sync_state を受けた worker の予想が、main と完全一致（集計が空の時とは違う予想）', () => {
  const inputs = konsenInputs();
  const form = formFor(RACE_DAY - 1);
  const expected = predictOf(mainWith(form, inputs), inputs.fx);
  assert.strictEqual(expected.formOk, true);
  assert.notDeepStrictEqual(expected.marks, predictOf(mainWith(EMPTY_FORM(), inputs), inputs.fx).marks, '集計が効いていない（テストの前提が崩れている）');
  const m = mainWith(form, inputs);
  const sent = [];
  m._getAppWorker = () => ({ postMessage: (msg) => sent.push(structuredClone(msg)) });
  m._syncWorkerState();
  assert.deepStrictEqual(sent[0].state.formDB, form, 'sync_state に集計が入っていない');
  const w = makeWorker({ form: null });
  w.send(sent[0]);
  assert.deepStrictEqual(workerPredict(w, inputs.fx, 1), expected);
});
t('集計が届く前の worker は、main の「集計なし」と同じ予想（L1 だけ）。届いたら main と同じ', () => {
  const inputs = konsenInputs();
  const none = predictOf(mainWith(null, inputs), inputs.fx);
  assert.strictEqual(none.formOk, false);
  const w = makeWorker({ form: null });
  w.send({ type: 'sync_state', state: { programData: inputs.programData, previewData: inputs.previewData, oddsData: inputs.oddsData, racerDB: {}, stadiumDB: {}, trainStep: 0, settings: SETTINGS } });
  assert.deepStrictEqual(workerPredict(w, inputs.fx, 1), none);
  const form = formFor(RACE_DAY - 1);
  w.send({ type: 'sync_state', state: { formDB: form } });
  assert.deepStrictEqual(workerPredict(w, inputs.fx, 2), predictOf(mainWith(form, inputs), inputs.fx));
});
t('その日の結果がもう入っている集計（当日ぶんを夜に足した後）: 前の値 (p) で予想し、worker も同じ', () => {
  const inputs = konsenInputs();
  // 当日 (11/30) まで足した集計。前の値 = 前の日までの集計（shift = 0）、今の値 = 当日の結果で動いた後（shift = 0.5）
  const prev = formFor(RACE_DAY - 1);
  const form = formFor(RACE_DAY, 0.5);
  form.p = { asof: '20261129', day: RACE_DAY - 1, r: prev.r, m: {}, vc: {} };
  const expected = predictOf(mainWith(form, inputs), inputs.fx);
  assert.strictEqual(expected.formOk, true);
  // 前の日までの集計での予想と同じ（当日の結果は混ざらない）
  const prevDay = Object.assign(formFor(RACE_DAY - 1), { m: form.m, vc: form.vc });
  assert.deepStrictEqual(expected.marks.map((x) => [x.boat, x.prob]), predictOf(mainWith(prevDay, inputs), inputs.fx).marks.map((x) => [x.boat, x.prob]));
  const w = makeWorker({ form: null });
  w.send({ type: 'sync_state', state: { programData: inputs.programData, previewData: inputs.previewData, oddsData: inputs.oddsData, racerDB: {}, stadiumDB: {}, trainStep: 0, settings: SETTINGS, formDB: form } });
  assert.deepStrictEqual(workerPredict(w, inputs.fx, 1), expected);
});
t('集計は、替わった時だけ送る（同じ集計は送り直さない・別の worker には送る・worker は届いた集計を持ち続ける）', () => {
  const inputs = konsenInputs();
  const form = formFor(RACE_DAY - 1);
  const m = mainWith(form, inputs);
  const sentA = [];
  const workerA = { postMessage: (msg) => sentA.push(msg) };
  m._getAppWorker = () => workerA;
  m._syncWorkerState();
  m._syncWorkerState();
  assert.strictEqual(sentA[0].state.formDB, form, '1 回目');
  assert.ok('formDB' in sentA[1].state && sentA[1].state.formDB === undefined, '2 回目は送らない（欄は undefined）');
  // 集計が新しいものに替わったら送る
  const form2 = formFor(RACE_DAY - 1, 0.3);
  m.formDB = form2;
  m._syncWorkerState();
  assert.strictEqual(sentA[2].state.formDB, form2);
  // 別の worker（作り直した時）には、同じ集計でも送る
  const sentB = [];
  const workerB = { postMessage: (msg) => sentB.push(msg) };
  m._getAppWorker = () => workerB;
  m._syncWorkerState();
  assert.strictEqual(sentB[0].state.formDB, form2);
  // 集計がまだ無い時（null）も、そのまま送る（worker は「集計なし」になる）
  const m0 = mainWith(null, inputs);
  const sent0 = [];
  m0._getAppWorker = () => ({ postMessage: (msg) => sent0.push(msg) });
  m0._syncWorkerState();
  assert.strictEqual(sent0[0].state.formDB, null);
  // worker: formDB の欄が undefined の sync_state では、前の集計を持ち続ける（structuredClone でも undefined のまま届く）
  const w = makeWorker({ form: null });
  w.send(structuredClone({ type: 'sync_state', state: { programData: inputs.programData, previewData: inputs.previewData, oddsData: inputs.oddsData, racerDB: {}, stadiumDB: {}, trainStep: 0, settings: SETTINGS, formDB: form } }));
  const first = workerPredict(w, inputs.fx, 1);
  w.send(structuredClone({ type: 'sync_state', state: { settings: SETTINGS, formDB: undefined } }));
  assert.deepStrictEqual(workerPredict(w, inputs.fx, 2), first);
  assert.strictEqual(first.formOk, true);
});

// 2026-12-03 (MODEL_VERSION 7): 進入の動き（展示の進入が枠と違う）と場の印を特徴量に足した。golden の 3 レースは
//   どれも枠なりなので、進入を入れ替えたレースで worker と main を比べる（集計あり = L2 が効く状態で）。
console.log('[worker ≡ main: 展示の進入が動いたレース・場の違い（集計あり）]');
function movedInputs(courses, sid) {
  const inputs = konsenInputs();
  const fx = inputs.fx;
  const pv = JSON.parse(JSON.stringify(fx.preview));
  courses.forEach((c, i) => { pv.boats[String(i + 1)].racer_course_number = c; });
  inputs.previewData = { [fx.sid]: { [fx.rno]: pv } };
  if (sid != null) {
    // 同じ 6 艇・同じ展示を、別の場のレースとして流す
    const prog = Object.assign(JSON.parse(JSON.stringify(inputs.programData[fx.sid][fx.rno])), { race_stadium_number: sid });
    inputs.programData = { [sid]: { [fx.rno]: prog } };
    inputs.previewData = { [sid]: { [fx.rno]: Object.assign(pv, { race_stadium_number: sid }) } };
    inputs.fx = Object.assign({}, fx, { sid: sid });
  }
  return inputs;
}
const probsOf = (bets) => bets.marks.slice().sort((a, b) => a.boat - b.boat).map((x) => x.prob);
for (const [label, courses] of [['2・3 号艇が入れ替わる', [1, 3, 2, 4, 5, 6]], ['6 号艇が 2 コースへ（前付け）', [1, 3, 4, 5, 6, 2]], ['1 号艇が 3 コースへ', [3, 1, 2, 4, 5, 6]]]) {
  t(label + ': worker の予想が main と完全一致。枠なりの時とは違う予想', () => {
    const inputs = movedInputs(courses);
    const form = formFor(RACE_DAY - 1);
    const expected = predictOf(mainWith(form, inputs), inputs.fx);
    assert.strictEqual(expected.formOk, true);
    assert.deepStrictEqual(expected.marks.map((x) => [x.boat, x.course]).sort((a, b) => a[0] - b[0]), courses.map((c, i) => [i + 1, c]), '展示の進入がコースになっていない');
    const still = predictOf(mainWith(form, konsenInputs()), inputs.fx);
    assert.ok(probsOf(expected).some((v, i) => Math.abs(v - probsOf(still)[i]) > 1e-3), '枠なりの時と同じ予想（進入が効いていない）');
    const w = makeWorker({ form: null });
    w.send({ type: 'sync_state', state: { programData: inputs.programData, previewData: inputs.previewData, oddsData: inputs.oddsData, racerDB: {}, stadiumDB: {}, trainStep: 0, settings: SETTINGS, formDB: form } });
    assert.deepStrictEqual(workerPredict(w, inputs.fx, 1), expected);
  });
}
t('進入が動いたレースの特徴量: 進入の動きの 3 項目が、worker でも main と同じ値（2・3 号艇の入れ替え → 6 艇とも mvAny = 1・mvN = 2/6）', () => {
  const inputs = movedInputs([1, 3, 2, 4, 5, 6]);
  const form = formFor(RACE_DAY - 1);
  const m = mainWith(form, inputs);
  const names = Array.from(m.FEATURE_PIPELINE).map((f) => f.name);
  const iAny = names.indexOf('mvAny'), iN = names.indexOf('mvN'), iDir = names.indexOf('mvDir');
  assert.ok(iAny >= 0 && iN === iAny + 1 && iDir === iAny + 2);
  const base = m.predictRace(inputs.fx.sid, inputs.fx.rno).l2base;
  assert.strictEqual(base.length, 6);
  const want = { 1: 0, 2: -1 / 3, 3: 1 / 3, 4: 0, 5: 0, 6: 0 };   // 2 号艇は 3 コースへ（外）・3 号艇は 2 コースへ（内）
  base.forEach((bs, i) => {
    assert.strictEqual(bs.x[iAny], 1, (i + 1) + ' 号艇の mvAny');
    assert.ok(Math.abs(bs.x[iN] - 2 / 6) < 1e-12, (i + 1) + ' 号艇の mvN');
    assert.ok(Math.abs(bs.x[iDir] - want[i + 1]) < 1e-12, (i + 1) + ' 号艇の mvDir ' + bs.x[iDir]);
  });
  const w = makeWorker({ form: null });
  w.send({ type: 'sync_state', state: { programData: inputs.programData, previewData: inputs.previewData, oddsData: inputs.oddsData, racerDB: {}, stadiumDB: {}, trainStep: 0, settings: SETTINGS, formDB: form } });
  const got = workerPredict(w, inputs.fx, 1);
  assert.deepStrictEqual(got.l2base, JSON.parse(JSON.stringify(base)));
});
t('場が違えば予想が違う（同じ 6 艇・同じ展示を、戸田 = 2 と大村 = 24 のレースとして流す）。worker も同じ', () => {
  const form = formFor(RACE_DAY - 1);
  const out = {};
  for (const sid of [2, 24]) {
    const inputs = movedInputs([1, 2, 3, 4, 5, 6], sid);
    const expected = predictOf(mainWith(form, inputs), inputs.fx);
    assert.strictEqual(expected.formOk, true);
    const w = makeWorker({ form: null });
    w.send({ type: 'sync_state', state: { programData: inputs.programData, previewData: inputs.previewData, oddsData: inputs.oddsData, racerDB: {}, stadiumDB: {}, trainStep: 0, settings: SETTINGS, formDB: form } });
    assert.deepStrictEqual(workerPredict(w, inputs.fx, 1), expected, '場 ' + sid);
    out[sid] = probsOf(expected);
  }
  assert.ok(out[2].some((v, i) => Math.abs(v - out[24][i]) > 1e-3), '場を変えても同じ予想');
});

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
// 2026-12-01: 端末の学習は止めてある（L2_LR0 = 0。main の learnFromResults も worker の batchLearnFromResults も何もしない）。
//   学習のコードは残してあるので、下の等価性のテストは、学習率を LEARN_LR に戻した main (learnCtx) と worker
//   (makeWorker({ learn: true })) で動かす（戻す時に、main と worker が食い違っていないことを確かめておく）。
// 特徴量の統計の初期値（次元は FEATURE_DIM。2026-12-01 に 26 → 1,144・2026-12-03 に 1,468）
const FEATURE_DIM_NOW = makeCtx().FEATURE_DIM;
const freshStats = () => ({ mean: new Array(FEATURE_DIM_NOW).fill(0), m2: new Array(FEATURE_DIM_NOW).fill(0), n: 0 });
function learnCtx() {
  const c = makeCtx();
  c.L2_LR0 = LEARN_LR;
  return c;
}
console.log('[端末の学習は止めてある: main も worker も、結果を渡しても何もしない]');
async function learningIsOff() {
  const programData = {}, previewData = {}, resultData = {};
  const fx = loadFx('race_honmei');
  programData[fx.sid] = { [fx.rno]: fx.program };
  previewData[fx.sid] = { [fx.rno]: fx.preview };
  resultData[fx.sid] = { [fx.rno]: { isFinished: true, results: [1, 2, 3, 4, 5, 6].map((b, i) => ({ place: i + 1, racer_boat_number: b })) } };
  // worker: batch_learn の答えは result なし（main は「worker では学習しなかった」と扱う）。重みも学習回数も変わらない
  const w = makeWorker();
  assert.strictEqual(vm.runInContext('L2_LR0', w.ctx), 0, 'worker の学習率');
  const before = JSON.stringify(vm.runInContext('l2weights', w.ctx));
  w.send({ type: 'batch_learn', reqId: 1, input: { resultData, programData, previewData,
    state: { l2weights: new Array(FEATURE_DIM_NOW).fill(0.5), featureStats: freshStats(), trainStep: 7, learnedKeys: {} } } });
  const done = w.posted.find((p) => p.type === 'batch_learn_done');
  assert.ok(done, 'batch_learn_done が無い: ' + JSON.stringify(w.posted.find((p) => p.type === 'error') || {}));
  assert.strictEqual(done.result, null, 'worker が学習した');
  assert.strictEqual(JSON.stringify(vm.runInContext('l2weights', w.ctx)), before, 'worker の重みが、渡された値に替わった');
  assert.strictEqual(vm.runInContext('l2trainStep', w.ctx), 0);
  // main: worker へ何も送らない
  const m = makeCtx();
  assert.strictEqual(m.L2_LR0, 0, 'main の学習率');
  Object.assign(m, { programData, previewData, resultData, l2trainStep: 0, l2learnedKeys: {} });
  const sent = [];
  m._getAppWorker = () => ({ postMessage: (msg) => sent.push(msg.type) });
  const w0 = Array.from(m.l2weights);
  await m.learnFromResults();
  assert.deepStrictEqual(sent, []);
  assert.deepStrictEqual(Array.from(m.l2weights), w0);
  assert.strictEqual(m.l2trainStep, 0);
}

console.log('[worker ≡ main: 学習 (batch_learn ≡ learnFromResults)。学習率を戻して確かめる]');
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

  const m = learnCtx();
  const init = vm.runInContext('L2_INIT_WEIGHTS.slice()', m);
  Object.assign(m, { programData, previewData, resultData, l2weights: init.slice(), l2trainStep: 0, l2learnedKeys: {}, _featureStats: freshStats() });
  await m.learnFromResults();

  const w = makeWorker({ learn: true });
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
  const m = learnCtx();
  const init = vm.runInContext('L2_INIT_WEIGHTS.slice()', m);
  Object.assign(m, { programData, previewData, resultData, l2weights: init.slice(), l2trainStep: 0, l2learnedKeys: {}, _featureStats: freshStats() });
  m._getAppWorker = () => null;
  await m.learnFromResults();
  assert.strictEqual(m.l2trainStep, 4, 'main が 4 レース学習していない: ' + m.l2trainStep);

  const w = makeWorker({ learn: true });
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
  const m = learnCtx();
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

  const w = makeWorker({ learn: true });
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
    const c = learnCtx();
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
  const w = makeWorker({ learn: true });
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
  const w2 = makeWorker({ learn: true });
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

learningIsOff().then(
  () => { console.log('  PASS: 配った学習率 (0) では、worker の batch_learn は result なし・main は何も送らない'); pass++; },
  (e) => { console.log('  FAIL: 端末の学習は止めてある\n    ', e.message); fail++; }
).then(learnEquivalence).then(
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
