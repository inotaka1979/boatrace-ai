/**
 * L1 確率変換の当てはめと評価基盤（2026-11-20）の回帰テスト
 *
 *   - predictRace の L1 確率は exp(score / L1_TEMPERATURE + 重み × COURSE_LOG_PRIOR[コース]) に従う
 *     （従来は exp(score/15) 固定で、外枠を ~4 倍過大評価し固定のコース勝率表に負けていた）
 *   - L1_TEMPERATURE / L1_COURSE_PRIOR_WEIGHT / MODEL_VERSION は worker にも同じ値で転記される
 *   - l2Predict のコース事前分布は配列順ではなく進入コースで引く
 *   - 校正の当てはめは backfilled と旧モデル (model_v 不一致) の予想を使わない
 *   - 履歴に model_v が記録される / schema v5 で旧校正をリセット
 *   - backtest: 確率ベースライン・paired 差・艇別信頼性・多クラス ECE
 *
 *   node scripts/tests/test_l1_calibration_fit.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
let pass = 0, fail = 0;
const pending = [];
function t(name, fn) {
  pending.push(async () => {
    try { await fn(); console.log('  PASS:', name); pass++; }
    catch (e) { console.log('  FAIL:', name, '\n    ', e.message); fail++; }
  });
}

const fx = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'golden', 'race_konsen.json'), 'utf8'));
function l1Probs(ctx) {
  Object.assign(ctx, {
    programData: { [fx.sid]: { [fx.rno]: fx.program } },
    previewData: { [fx.sid]: { [fx.rno]: fx.preview } },
    oddsData: { odds: [] }, racerDB: {}, stadiumDB: {}, l2trainStep: 0,
    settings: { betCount3: '10', betCount2: '5', betMethod: 'prob' },
  });
  // L1 だけを見る。2026-11-30 から L1 と L2 の割合は定数（0.05 : 0.95。score_helpers.js の blendL1L2）なので、
  //   混ぜる関数を「L1 をそのまま返す」に差し替える（それまでは l2trainStep = 0 で α = 1 だった）。
  ctx.blendL1L2 = (l1) => l1.slice();
  let captured = null;
  const origSoft = ctx.l2Predict;
  ctx.l2Predict = (f) => origSoft(f);
  const origScore = ctx.scoreBoatV2;
  const scores = [];
  ctx.scoreBoatV2 = function () { const s = origScore.apply(null, arguments); scores.push(s); return s; };
  const b = ctx.predictRace(fx.sid, fx.rno);
  captured = { scores, marks: b.marks };
  ctx.scoreBoatV2 = origScore;
  return captured;
}

console.log('[L1 確率変換]');
// 2026-11-30: 重みは 0.6 → 0.3。0.6 は選手のコース別成績が空の状態での当てはめで、本番（期別成績が入る）では
//   1 コースの艇を 0.69 と見ていた（実際 0.55）。本番と同じ DB で当てはめ直した値（docs/BACKTEST.md）。
t('既定値は当てはめ結果 (T=25, 重み 0.3)', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx.L1_TEMPERATURE, 25);
  assert.strictEqual(ctx.L1_COURSE_PRIOR_WEIGHT, 0.3);
});
t('温度・重みを変えると L1 の確率が式どおりに変わる（重み 0・T=15 で従来の exp(score/15)）', () => {
  const ctx = makeCtx();
  ctx.L1_TEMPERATURE = 15;
  ctx.L1_COURSE_PRIOR_WEIGHT = 0;
  const a = l1Probs(ctx);
  const z = a.scores.map((s) => Math.exp(s.score / 15));
  const tot = z.reduce((x, y) => x + y, 0);
  // L1 だけの確率（F/L 持ちのいないレース・校正なし）が、従来の式 exp(score/15) と一致する
  assert.ok(tot > 0 && a.scores.length === 6);
  a.scores.forEach((sc, i) => {
    const m = a.marks.find((x) => x.boat === sc.boat);
    assert.ok(Math.abs(m.prob - z[i] / tot) < 1e-9, sc.boat + ' 号艇: ' + m.prob + ' / ' + z[i] / tot);
  });
  // 式は score_helpers.js の l1ProbsFromScores の 1 か所（予想と、番組表だけの予想が同じ関数を使う）
  const src = fs.readFileSync(path.join(ROOT, 'src', 'analysis', 'score_helpers.js'), 'utf8');
  assert.ok(/s\.score \/ temp \+ \(w \? w \* \(COURSE_LOG_PRIOR\[c - 1\]/.test(src), '式が変わっている');
  for (const f of ['predict_race.js', 'predict_program.js']) {
    const ps = fs.readFileSync(path.join(ROOT, 'src', 'analysis', f), 'utf8');
    assert.ok(ps.includes('var l1probs = l1ProbsFromScores(l1scores);'), f + ' が l1ProbsFromScores を使っていない');
    assert.ok(!/Math\.exp\(s\.score \/ 15\)/.test(ps), f + ' に以前の式が残っている');
  }
});
t('コース事前分布の重みを上げると 1 コースの確率が上がる', () => {
  const lo = makeCtx(); lo.L1_COURSE_PRIOR_WEIGHT = 0;
  const hi = makeCtx(); hi.L1_COURSE_PRIOR_WEIGHT = 1.0;
  const p1 = (c) => l1Probs(c).marks.find((m) => m.boat === 1).prob;
  assert.ok(p1(hi) > p1(lo) + 0.05, 'lo ' + p1(lo) + ' / hi ' + p1(hi));
});
t('worker にも同じ値が転記される', () => {
  const w = fs.readFileSync(path.join(ROOT, 'assets', 'worker_predictor.js'), 'utf8');
  assert.ok(/^var L1_TEMPERATURE = 25;/m.test(w));
  assert.ok(/^var L1_COURSE_PRIOR_WEIGHT = 0\.3;/m.test(w));
  assert.ok(/^var MODEL_VERSION = 7;/m.test(w));
});

console.log('[l2Predict のコース事前分布]');
t('進入が枠番と違うとき、事前分布はコースで引く', () => {
  const ctx = makeCtx();
  const DIM = ctx.FEATURE_DIM;
  ctx.l2weights = new Array(DIM).fill(0);
  ctx._featureStats = { n: 0, mean: new Array(DIM).fill(0), m2: new Array(DIM).fill(1) };
  // 枠番 1..6 の艇が、2 号艇 = 1 コース / 1 号艇 = 2 コースに入れ替わった
  const f = (course) => { const v = new Array(DIM).fill(0); v[3] = course / 6; return v; };
  const p = ctx.l2Predict([f(2), f(1), f(3), f(4), f(5), f(6)]);
  assert.ok(p[1] > p[0] * 2, '1 コース (2 号艇) が最上位になっていない: ' + p.map((x) => x.toFixed(3)).join(','));
});

console.log('[校正の当てはめ対象]');
t('backfilled と旧モデルの予想は校正に使わない', () => {
  const ctx = makeCtx();
  const mk = (extra) => Object.assign({ actual: [1, 2, 3], raw_probs: [1, 2, 3, 4, 5, 6].map((b) => ({ boat: b, prob: b === 1 ? 0.5 : 0.1 })) }, extra);
  const n = Math.max(ctx.TUNING.PREDICTION.PLATT_MIN_SAMPLES, 50);
  const cur = Array.from({ length: n }, () => mk({ model_v: 7 }));
  assert.ok(ctx._extractPlattPairs(cur).length > 0, '現行モデルの予想が使われない');
  assert.strictEqual(ctx._extractPlattPairs(cur.map((h) => Object.assign({}, h, { backfilled: true }))).length, 0, 'backfilled を使った');
  assert.strictEqual(ctx._extractPlattPairs(cur.map((h) => Object.assign({}, h, { model_v: undefined }))).length, 0, '旧モデルを使った');
  // 2026-11-29: 風の採点と、展示が届く前の加点を直す前の予想 (model_v = 2) も使わない
  assert.strictEqual(ctx._extractPlattPairs(cur.map((h) => Object.assign({}, h, { model_v: 2 }))).length, 0, 'model_v = 2 を使った');
  // 2026-11-30: L2 の重み・混ぜ方を直す前の予想 (model_v = 3) も使わない
  assert.strictEqual(ctx._extractPlattPairs(cur.map((h) => Object.assign({}, h, { model_v: 3 }))).length, 0, 'model_v = 3 を使った');
  // 2026-12-01: 全データの集計を特徴量に足す前の予想 (model_v = 4) も使わない
  assert.strictEqual(ctx._extractPlattPairs(cur.map((h) => Object.assign({}, h, { model_v: 4 }))).length, 0, 'model_v = 4 を使った');
  // 2026-12-03: 最後の段の「F / L の掛け算」を外す前の予想 (model_v = 5) も使わない
  assert.strictEqual(ctx._extractPlattPairs(cur.map((h) => Object.assign({}, h, { model_v: 5 }))).length, 0, 'model_v = 5 を使った');
  // 2026-12-03: 進入の動き・場の印を足す前の予想 (model_v = 6) も使わない
  assert.strictEqual(ctx._extractPlattPairs(cur.map((h) => Object.assign({}, h, { model_v: 6 }))).length, 0, 'model_v = 6 を使った');
  // 2026-12-01: 集計を使えなかった予想（L1 だけ。履歴の noform）も使わない。印が false・印の無い予想（前の版の保存）は使う
  assert.strictEqual(ctx._extractPlattPairs(cur.map((h) => Object.assign({}, h, { noform: true }))).length, 0, 'noform を使った');
  assert.strictEqual(ctx._extractPlattPairs(cur.map((h) => Object.assign({}, h, { noform: false }))).length, ctx._extractPlattPairs(cur).length);
  // 印の付いた半分だけを外す（残りが、当てはめに要る件数を下回らないように 2 倍の件数で）
  const mixed = cur.concat(cur).map((h, i) => Object.assign({}, h, { noform: i % 2 === 0 }));
  assert.strictEqual(ctx._extractPlattPairs(mixed).length, ctx._extractPlattPairs(cur).length, '印の付いた半分だけを外す');
});
t('履歴の予想に model_v が記録される', () => {
  const ctx = makeCtx();
  const f = ctx._predFields({ marks: [{ boat: 1, prob: 0.5, probRaw: 0.5 }], trifecta: [], exacta: [] });
  assert.strictEqual(f.model_v, 7);
  assert.strictEqual(ctx.MODEL_VERSION, 7);
});
const CALIB_KEYS = ['boatrace_platt', 'boatrace_platt_perstadium', 'boatrace_isotonic', 'boatrace_calib_method'];
t('schema v5 migration で旧校正をリセット（v4 の端末は v10 まで進む）', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx.CURRENT_SCHEMA, 10);
  CALIB_KEYS.forEach((k) => ctx.localStorage.setItem(k, '{"a":1}'));
  ctx.localStorage.setItem('boatrace_schema_version', '4');
  ctx._runMigrations();
  CALIB_KEYS.forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), null, k));
  assert.strictEqual(ctx.localStorage.getItem('boatrace_schema_version'), '10');
});
// 2026-11-29 (MODEL_VERSION 3): 保存済みの校正は、直す前の確率（展示が届く前のレースで 1 号艇が高く出ていた）に
//   当てはめたものなので、v5 の端末でも消す。履歴・設定は消さない。
// 2026-11-30 (MODEL_VERSION 4): v7 で、学習済みの重みも消す（test_l2_pretrained.js）。校正も、もう一度消す。
// 2026-12-01 (MODEL_VERSION 5): v8 でも同じ（特徴量と重みの形を変えた。確率の出方が変わるので、校正は当てはめ直す）。
// 2026-12-03 (MODEL_VERSION 6): v9 でも同じ（最後の段の「F / L の掛け算」を外した。F・L を持つ艇のいるレースで確率が変わる）。
// 2026-12-03 (MODEL_VERSION 7): v10 でも同じ（進入の動き・場の印を足した。重みも入れ替わる）。
t('schema v6〜v10 migration: v5・v7・v8・v9 の端末の校正を消す。履歴・設定・お気に入りは残す', () => {
  for (const from of ['5', '7', '8', '9']) {
    const ctx = makeCtx();
    const keep = { boatrace_history: '[{"a":1}]', boatrace_settings: '{"betCount3":4}', boatrace_fav_racers: '[4444]' };
    CALIB_KEYS.forEach((k) => ctx.localStorage.setItem(k, '{"a":1}'));
    Object.keys(keep).forEach((k) => ctx.localStorage.setItem(k, keep[k]));
    ctx.localStorage.setItem('boatrace_schema_version', from);
    ctx._runMigrations();
    CALIB_KEYS.forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), null, 'v' + from + ' ' + k));
    Object.keys(keep).forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), keep[k], k));
    assert.strictEqual(ctx.localStorage.getItem('boatrace_schema_version'), '10');
  }
});
t('schema v10 の端末では、もう消さない（当てはめ直した校正を起動のたびに消さない）', () => {
  const ctx = makeCtx();
  CALIB_KEYS.forEach((k) => ctx.localStorage.setItem(k, '{"a":1}'));
  ctx.localStorage.setItem('boatrace_schema_version', '10');
  ctx._runMigrations();
  CALIB_KEYS.forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), '{"a":1}', k));
});

console.log('[backtest の評価指標]');
t('確率ベースライン・paired 差・信頼性・多クラス ECE', async () => {
  const bt = await import(path.join(ROOT, 'scripts', 'backtest_offline.mjs'));
  const cwr = { 1: 0.55, 2: 0.14, 3: 0.12, 4: 0.11, 5: 0.06, 6: 0.02 };
  const courses = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 };
  const p = bt.courseTableProbs(cwr, courses);
  assert.ok(Math.abs(Object.values(p).reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.ok(Math.abs(p[1] - 0.55) < 1e-9);
  // 進入が入れ替わるとコースで引く
  const sw = bt.courseTableProbs(cwr, Object.assign({}, courses, { 1: 2, 2: 1 }));
  assert.ok(Math.abs(sw[2] - 0.55) < 1e-9);
  // 単勝オッズ: 6 艇揃わなければ null
  assert.strictEqual(bt.marketProbs({ 1: 1.5 }), null);
  const m = bt.marketProbs({ 1: 2, 2: 4, 3: 4, 4: 8, 5: 8, 6: 8 });
  assert.ok(Math.abs(m[1] - 0.5 / (0.5 + 0.25 * 2 + 0.125 * 3)) < 1e-9);
  // paired 差: model が常に 0.1 悪い → mean 0.1、CI も 0.1
  const rows = Array.from({ length: 50 }, () => ({ model: { logLoss: 1.1 }, course: { logLoss: 1.0 } }));
  const d = bt.pairedDiff(rows, 'course', 200);
  assert.strictEqual(d.mean, 0.1);
  assert.strictEqual(d.lo, 0.1);
  // 信頼性: 予測の平均と実際の 1 着率
  const rr = [{ modelP: { 1: 0.6, 2: 0.1, 3: 0.1, 4: 0.1, 5: 0.05, 6: 0.05 }, winner: 1 }, { modelP: { 1: 0.4, 2: 0.2, 3: 0.1, 4: 0.1, 5: 0.1, 6: 0.1 }, winner: 2 }];
  const rel = bt.reliabilityByBoat(rr);
  assert.strictEqual(rel[1].predicted, 0.5);
  assert.strictEqual(rel[1].actual, 0.5);
  // 多クラス ECE: 完全校正（一様 1/6 で 6 艇が均等に勝つ）なら 0
  const uni = { 1: 1 / 6, 2: 1 / 6, 3: 1 / 6, 4: 1 / 6, 5: 1 / 6, 6: 1 / 6 };
  assert.ok(bt.multiclassECE([1, 2, 3, 4, 5, 6].map((w) => ({ modelP: uni, winner: w }))) < 1e-9);
});
t('backtest --l2: 学習入力は app と同じ形（race_date 付き programData、確定のみ）', async () => {
  const bt = await import(path.join(ROOT, 'scripts', 'backtest_offline.mjs'));
  const day = {
    date: '20261105',
    results: [
      { race_stadium_number: 1, race_number: 1, boats: [1, 2, 3, 4, 5, 6].map((b) => ({ racer_boat_number: b, racer_place_number: b })) },
      { race_stadium_number: 1, race_number: 2, boats: [] },
    ],
  };
  const state = { programData: { 1: { 1: { boats: [] }, 2: { boats: [] } } }, previewData: {} };
  const li = bt.learnInputs(day, state);
  assert.deepStrictEqual(Object.keys(li.resultData[1]), ['1']);
  assert.strictEqual(li.programData[1][1].race_date, '2026-11-05');
  assert.strictEqual(li.resultData[1][1].results[0].place, 1);
});

(async () => {
  for (const run of pending) await run();
  console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
  process.exit(fail);
})();
