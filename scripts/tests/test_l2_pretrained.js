/**
 * 学習の層 (L2) の重み・特徴量・L1 との混ぜ方・集計が無い時・端末の学習（2026-11-30。2026-12-01 に MODEL_VERSION 5。
 *   2026-12-03 に MODEL_VERSION 6 = 最後の段の「F / L の掛け算」を外した / MODEL_VERSION 7 = 進入の動きと場の印を足した）
 *
 *   2026-11-30 (MODEL_VERSION 4): L2 の最初の重みを、過去のレースで当てはめた値にした（26 個）。平均 ST と風の表を特徴量に。
 *   2026-12-01 (MODEL_VERSION 5): 全データ（10 年ぶん）の集計を特徴量に足し、重みを「展示あり / 朝」×「コース 1〜6」の
 *     12 組に分けた（1 組 95 項目 → 重みは 先頭 4 + 12 × 95 = 1,144 個。src/analysis/l2_weights.js = 自動生成）。
 *   2026-12-03 (MODEL_VERSION 7): 進入の動き 3 項目と場の印 24 項目を足した（1 組 122 項目 → 重みは 先頭 4 + 12 × 122 = 1,468 個）。
 *     重みは、新しいレースを重く当てはめた値（半減期 3 年）。
 *   このテストが固定すること:
 *     1. 特徴量: 1 組 122 項目（先頭の 26 個は並びを変えない。25 番目 = 平均 ST、26 番目 = 風の表。後ろの 27 個 = 進入の動き・場の印）
 *     2. 重みの置き場（l2_weights.js）と、重みの向き（強い艇の確率が上がる）
 *     3. 最終の確率 = 0.05 × L1 + 0.95 × L2（端末の学習回数に依らない）。予想も、番組表だけの予想も同じ式
 *     4. 集計 (formDB) が無い・使えない時は L1 だけ（2 着・3 着の計算も使わない）
 *     5. L1 の確率 = exp(点数 / 25 + 0.3 × log(コースの事前分布))
 *     6. 端末の学習は止めてある（学習率 0。何も送らない・何も変えない）
 *     7. 保存の移行 v8・v10: 重み・学習回数・特徴量の統計・校正を消す（履歴・設定・お気に入りは残す）
 *
 *   node scripts/tests/test_l2_pretrained.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx, formWith } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
let pass = 0, fail = 0;
const pending = [];
function t(name, fn) {
  pending.push(async () => {
    try { await fn(); console.log('  PASS:', name); pass++; }
    catch (e) { console.log('  FAIL:', name, '\n    ', e && e.message); fail++; }
  });
}
const near = (a, b, msg, eps) => assert.ok(Math.abs(a - b) < (eps || 1e-9), (msg || '') + ' got ' + a + ' / want ' + b);
const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };

// 先頭の 26 個の名前（v3 までの特徴量。並びを変えない）
const NAMES = ['natWinPct', 'motorRate', 'etRankNorm', 'courseNorm', 'classNorm', 'windCourse', 'racerCWR', 'stRankNorm', 'etComp', 'formScore',
  'tiltAlign', 'stadCWR', 'localWinPct', 'localTop2Pct', 'weightZ', 'ageNorm', 'weightAdjust', 'tiltRaw', 'waveCourse', 'tidePhaseCourse',
  'pairwiseH2H', 'classFieldSpread', 'motorFieldRank', 'recentWinRate', 'avgStAdv', 'windTable'];
const NB = 122, HEAD = 4, DIM = HEAD + 12 * NB; // 1,468

function boat(n, over) {
  return Object.assign({
    racer_boat_number: n, racer_number: 4000 + n, racer_class_number: [1, 2, 2, 3, 3, 4][n - 1],
    racer_national_top_1_percent: [7.1, 6.2, 5.8, 5.1, 4.6, 3.9][n - 1], racer_local_top_1_percent: 5.5, racer_local_top_2_percent: 35,
    racer_assigned_motor_top_2_percent: [41, 33, 36, 30, 38, 28][n - 1], racer_assigned_boat_top_2_percent: 33,
    racer_average_start_timing: [0.14, 0.16, 0.15, 0.17, 0.18, 0.19][n - 1],
    racer_flying_count: 0, racer_late_count: 0, racer_weight: 52, racer_age: 35,
  }, over || {});
}
const PREVIEW = () => ({
  weather: { wind_speed: 3, wind_direction: 13, wave_height: 2, water_temperature: 18 },
  boats: {
    1: { racer_boat_number: 1, racer_course_number: 1, racer_exhibition_time: 6.72, racer_start_timing: 0.11, racer_tilt_adjustment: -0.5 },
    2: { racer_boat_number: 2, racer_course_number: 2, racer_exhibition_time: 6.78, racer_start_timing: 0.14, racer_tilt_adjustment: -0.5 },
    3: { racer_boat_number: 3, racer_course_number: 3, racer_exhibition_time: 6.70, racer_start_timing: 0.09, racer_tilt_adjustment: 0 },
    4: { racer_boat_number: 4, racer_course_number: 4, racer_exhibition_time: 6.81, racer_start_timing: 0.17, racer_tilt_adjustment: 0 },
    5: { racer_boat_number: 5, racer_course_number: 5, racer_exhibition_time: 6.84, racer_start_timing: 0.15, racer_tilt_adjustment: 0.5 },
    6: { racer_boat_number: 6, racer_course_number: 6, racer_exhibition_time: 6.90, racer_start_timing: 0.21, racer_tilt_adjustment: 0.5 },
  },
});
function seed(ctx, over, withPreview) {
  const boats = [1, 2, 3, 4, 5, 6].map((n) => boat(n, over && over[n]));
  ctx.console = QUIET;
  ctx.programData = { 12: { 5: { race_closed_at: '2026-11-30 13:05', race_date: '2026-11-30', race_grade_number: 0, boats } } };
  ctx.previewData = withPreview === false ? {} : { 12: { 5: PREVIEW() } };
  ctx.resultData = {};
  ctx.oddsData = { odds: [] };
  ctx.racerDB = {}; ctx.stadiumDB = {}; ctx.pairwiseDB = {};
  ctx.settings = { betCount3: 10, betCount2: 5, betCountAna: 3, betMethod: 'prob', evMode: false, kpiMode: 'off' };
  return boats;
}
// 予想の中間の値を取る（採点・L2 の確率・特徴量）
function spy(ctx, fnName) {
  const scores = []; let l2 = null; const feats = [];
  const oScore = ctx.scoreBoatV2, oL2 = ctx.l2Predict, oF = ctx.getL2Features;
  ctx.scoreBoatV2 = function () { const s = oScore.apply(null, arguments); scores.push(s); return s; };
  ctx.l2Predict = function (f) { l2 = Array.from(oL2(f)); return l2; };
  ctx.getL2Features = function () { feats.push(Array.from(arguments)); return oF.apply(null, arguments); };
  const out = ctx[fnName](12, 5);
  ctx.scoreBoatV2 = oScore; ctx.l2Predict = oL2; ctx.getL2Features = oF;
  return { out, scores, l2, feats };
}
// F・L を持つ艇（2 号艇 = F 1 本・4 号艇 = F 2 本・5 号艇 = L 1 本）。2026-12-03 までは、最後の段でこの艇の確率に
//   0.85・0.75・0.95 を掛けていた（OLD_MULT）。今は掛けない。
const FL = { 2: { racer_flying_count: 1 }, 4: { racer_flying_count: 2 }, 5: { racer_late_count: 1 } };
const OLD_MULT = { 2: 0.85, 4: 0.75, 5: 0.95 };
// 最終の確率 = alpha × L1 + (1 − alpha) × L2（mult を渡した時だけ、艇ごとの倍率を掛けて正規化し直す = 前の式）
function expectedFinal(ctx, r, alpha, mult) {
  const prior = ctx.COURSE_LOG_PRIOR, T = ctx.L1_TEMPERATURE, B = ctx.L1_COURSE_PRIOR_WEIGHT;
  const z = r.scores.map((s) => s.score / T + B * prior[s.course - 1]);
  const mx = Math.max.apply(null, z); const e = z.map((x) => Math.exp(x - mx)); const tot = e.reduce((a, b) => a + b, 0);
  const l1 = e.map((x) => x / tot);
  const raw = r.scores.map((s, i) => (alpha * l1[i] + (1 - alpha) * r.l2[i]) * (mult ? mult[s.boat] || 1 : 1));
  const sum = raw.reduce((a, b) => a + b, 0);
  const by = {};
  r.scores.forEach((s, i) => { by[s.boat] = raw[i] / sum; });
  return { by, l1 };
}
// 前の式（掛け算あり）の値とは、F・L を持つ艇でも持たない艇でも、はっきり違う
function notOldFormula(ctx, r, alpha, label) {
  const old = expectedFinal(ctx, r, alpha, OLD_MULT).by;
  r.out.marks.forEach((m) => assert.ok(Math.abs(m.prob - old[m.boat]) > 1e-4, label + ' ' + m.boat + ' 号艇: 前の式（F / L の掛け算あり）と同じ値 ' + m.prob));
}

// 1 組ぶんの項目（122 個）。withEx = 展示あり（6 艇ぶんの展示タイムを付ける）。pv / weather を渡した艇は、その値で
function race6(over) {
  return [1, 2, 3, 4, 5, 6].map((n) => boat(n, over && over[n]));
}
function baseOf(ctx, b, pv, weather, opt) {
  const o = opt || {};
  const all = o.all || race6({ [b.racer_boat_number]: b });
  const pvb = {};
  if (o.withEx !== false) {
    const P = PREVIEW().boats;
    all.forEach((x) => { pvb[String(x.racer_boat_number)] = Object.assign({}, P[x.racer_boat_number]); });
    if (pv) pvb[String(b.racer_boat_number)] = Object.assign({ racer_exhibition_time: 6.75 }, pv);
  }
  const me = pvb[String(b.racer_boat_number)] || pv || null;
  const extras = { allBoats: all, previewBoats: o.withEx === false ? null : pvb, raceDate: '2026-11-30' };
  return ctx.getL2Base(b, me, weather, o.et == null ? 5 : o.et, o.st == null ? 5 : o.st, o.sid == null ? 12 : o.sid, extras);
}

console.log('[特徴量: 1 組 122 項目（25 番目は平均 ST・26 番目は風の表）。1 艇ぶんは 先頭 4 + 12 組 × 122 = 1,468 個]');
t('FEATURE_DIM / L2_DIM / 重みの数がそろって 1,468。先頭の 26 個の並びは変えていない', () => {
  const ctx = makeCtx();
  assert.strictEqual(DIM, 1468);
  assert.strictEqual(ctx.FEATURE_DIM, DIM);
  assert.strictEqual(ctx.FEATURE_DIM_FEATURES, DIM);
  assert.strictEqual(ctx.L2_DIM, DIM);
  assert.strictEqual(ctx.L2_NB, NB);
  assert.strictEqual(ctx.L2_HEAD, HEAD);
  assert.strictEqual(ctx.FEATURE_VERSION, 5);
  const names = Array.from(ctx.FEATURE_PIPELINE).map((f) => f.name);
  assert.strictEqual(names.length, NB);
  assert.deepStrictEqual(names.slice(0, 26), NAMES);
  assert.strictEqual(names[26], 'one');
  assert.strictEqual(ctx.L2_INIT_WEIGHTS.length, DIM);
  const f = ctx.getL2Features(boat(1), null, null, 5, 5, 12, { allBoats: race6() });
  assert.strictEqual(f.length, DIM);
  // 特徴量の統計（保存する形）も同じ次元
  assert.strictEqual(ctx._featureStats.mean.length, DIM);
});
t('平均 ST: 0.17 が 0、0.1 秒で 1、±1 で打ち切り。値が無い・0 以下は 0（展示あり・朝とも）', () => {
  const ctx = makeCtx();
  for (const withEx of [true, false]) {
    const v = (st) => baseOf(ctx, boat(1, { racer_average_start_timing: st }), null, null, { withEx }).x[24];
    near(v(0.17), 0, '0.17');
    near(v(0.12), 0.5, '0.12');
    near(v(0.22), -0.5, '0.22');
    near(v(0.16), 0.1, '0.16');
    near(v('0.15'), 0.2, '文字列の 0.15');
    near(v(0.03), 1, '速すぎる値は +1 で打ち切り');
    near(v(0.31), -1, '遅すぎる値は −1 で打ち切り');
    [null, undefined, 0, '', -0.05, 'abc'].forEach((x) => near(v(x), 0, '値なし ' + String(x)));
    // 速い（小さい）ほど大きい
    assert.ok(v(0.13) > v(0.14) && v(0.14) > v(0.18));
  }
});
t('平均 ST は、先頭の 26 個のうちほかの 25 個を動かさない', () => {
  const ctx = makeCtx();
  const P = PREVIEW();
  const a = Array.from(baseOf(ctx, boat(3, { racer_average_start_timing: 0.12 }), P.boats[3], P.weather, { et: 0, st: 0 }).x.slice(0, 26));
  const b = Array.from(baseOf(ctx, boat(3, { racer_average_start_timing: 0.21 }), P.boats[3], P.weather, { et: 0, st: 0 }).x.slice(0, 26));
  assert.notStrictEqual(a[24], b[24]);
  a[24] = b[24] = 0;
  assert.deepStrictEqual(a, b);
});
t('風の表: 採点 (L1) と同じ表・同じ読み方。ln(その風の時の 1 着率 ÷ 場の平均) をそのまま入れる', () => {
  const ctx = makeCtx();
  const T = ctx.L1_TEMPERATURE;
  const v = (sid, weather, course) => baseOf(ctx, boat(course), { racer_boat_number: course, racer_course_number: course }, weather, { sid }).x[25];
  for (const [ws, wd] of [[5, 13], [6, 5], [3, 13], [4, 1], [3, 9], [1, 17], [0, 5]]) {
    for (const sid of [12, 4, '01', 24]) for (const c of [1, 2, 4, 6]) {
      const want = ctx.windScoreDelta(sid, ws, wd, c) / T;   // 採点が足す点数 ÷ 温度 = logit
      near(v(sid, { wind_speed: ws, wind_direction: wd }, c), want, '場 ' + sid + ' 風 ' + ws + 'm 向き ' + wd + ' コース ' + c, 1e-12);
      near(ctx.windLogRatio(sid, ws, wd, c), want, 'windLogRatio', 1e-12);
    }
  }
  // 表の値そのもの（常滑・向かい風 5m 以上・1 コース）: 100 で割った値
  const bi = ctx.WIND_SCORE_BUCKETS.indexOf('head5');
  assert.strictEqual(v(12, { wind_speed: 5, wind_direction: 13 }, 1), ctx.WIND_SCORE_TABLE[12][bi][0] / 100);
  assert.ok(v(12, { wind_speed: 5, wind_direction: 13 }, 1) < 0, '向かい風 5m の 1 コースは下がる');
  // 上流の欄名（race_wind / race_wind_direction_number）でも同じ
  assert.strictEqual(v(12, { race_wind: 5, race_wind_direction_number: 13 }, 1), v(12, { wind_speed: 5, wind_direction: 13 }, 1));
  // 気象が届いていない（weather なし・風向の番号なし）は 0。場の番号が 1〜24 でなければ全国の行
  assert.strictEqual(v(12, null, 1), 0);
  assert.strictEqual(v(12, { wind_speed: 5 }, 1), 0);
  assert.strictEqual(v(12, { wind_speed: 5, wind_direction: 0 }, 1), 0);
  assert.strictEqual(v(99, { wind_speed: 5, wind_direction: 13 }, 1), ctx.WIND_SCORE_TABLE[0][bi][0] / 100);
  // 進入コースで引く（艇番ではない）
  const f = baseOf(ctx, boat(1), { racer_boat_number: 1, racer_course_number: 4 }, { wind_speed: 5, wind_direction: 13 }).x;
  assert.strictEqual(f[25], ctx.WIND_SCORE_TABLE[12][bi][3] / 100);
});
t('朝（展示が届く前）は、気象の値があっても風の表を見ない（分析の朝の版と同じ入力）', () => {
  const ctx = makeCtx();
  const b = baseOf(ctx, boat(1), null, { wind_speed: 5, wind_direction: 13 }, { withEx: false });
  assert.strictEqual(b.mode, 1);
  assert.strictEqual(b.x[25], 0);
  assert.strictEqual(baseOf(ctx, boat(1), null, { wind_speed: 5, wind_direction: 13 }).mode, 0);
});
t('風の表が読めない時（関数が無い）は 0（例外にしない）', () => {
  const ctx = makeCtx();
  const save = ctx.windLogRatio;
  ctx.windLogRatio = undefined;
  assert.strictEqual(baseOf(ctx, boat(1), null, { wind_speed: 5, wind_direction: 13 }).x[25], 0);
  ctx.windLogRatio = save;
});

// ふつうの成績を持つ 6 人（4001〜4006）の集計（_vm_harness.js の formWith）。前の日 (2026-11-29) まで足した形。
//   over[艇番] = { jr（評価）, st（ST）, res（着順の残差。負 = 良い）, mult（コース別の 1 着・連対の率に掛ける倍率）}
function neutralForm(ctx, over) {
  return formWith(ctx, '20261129', [1, 2, 3, 4, 5, 6].map((n) => Object.assign({ rid: 4000 + n }, (over && over[n]) || {})));
}

console.log('[重みの置き場 (src/analysis/l2_weights.js = 自動生成)]');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'assets', 'app.js'), 'utf8');
const WORKER_SRC = fs.readFileSync(path.join(ROOT, 'assets', 'worker_predictor.js'), 'utf8');
const W_SRC = fs.readFileSync(path.join(ROOT, 'src', 'analysis', 'l2_weights.js'), 'utf8');
t('自動生成の印があり、重み 1,468 個と、2 着・3 着の表（組ごと）と重みが入っている', () => {
  assert.ok(/^\/\/ 自動生成: scripts\/fit_l2_weights\.mjs emit。手で直さない/.test(W_SRC), '自動生成の印');
  const ctx = makeCtx();
  assert.strictEqual(ctx.L2_INIT_WEIGHTS.length, DIM);
  assert.ok(Array.from(ctx.L2_INIT_WEIGHTS).every((v) => typeof v === 'number' && Number.isFinite(v)));
  // 入れたばかりの端末は、この重みで始まる（保存した重みは読まない = 同じ配列を指す）
  assert.strictEqual(ctx.l2weights, ctx.L2_INIT_WEIGHTS);
  assert.strictEqual(ctx.l2trainStep, 0);
  const m = ctx.ORDER_MODEL;
  for (const k of ['t2', 't3a', 't3b']) {
    assert.strictEqual(m[k].length, 2, k + ' は 展示あり / 朝 の 2 組');
    m[k].forEach((tab) => { assert.strictEqual(tab.length, 6); tab.forEach((row) => { assert.strictEqual(row.length, 6); row.forEach((v) => assert.ok(Number.isFinite(v))); }); });
  }
  assert.strictEqual(m.w2.length, DIM);
  assert.strictEqual(m.w3.length, DIM);
  // 先頭 4 個（1・組・0・コース）には重みを置かない。どの組にも 0 でない重みがある
  for (const w of [ctx.L2_INIT_WEIGHTS, m.w2, m.w3]) {
    assert.deepStrictEqual(Array.from(w.slice(0, HEAD)), [0, 0, 0, 0]);
    for (let g = 0; g < 12; g++) assert.ok(Array.from(w.slice(HEAD + g * NB, HEAD + (g + 1) * NB)).filter((v) => v !== 0).length >= 20, '組 ' + g);
  }
});
t('朝の組では、展示・気象の項目の重みは 0（朝は値が入らない項目）', () => {
  const ctx = makeCtx();
  const names = Array.from(ctx.FEATURE_PIPELINE).map((f) => f.name);
  const exOnly = ['exDiff', 'exSt', 'exStF', 'courseMoved', 'wind', 'windTail', 'windCross', 'wave', 'temp', 'waterTemp', 'weatherNo', 'windTable', 'windCourse', 'waveCourse', 'exStAdvIn', 'exStAdvOut',
    'mvAny', 'mvN', 'mvDir'];
  exOnly.forEach((n) => assert.ok(names.indexOf(n) >= 0, '項目 ' + n + ' が無い'));
  for (const w of [ctx.L2_INIT_WEIGHTS, ctx.ORDER_MODEL.w2, ctx.ORDER_MODEL.w3]) {
    for (let c = 0; c < 6; c++) exOnly.forEach((n) => assert.strictEqual(w[HEAD + (6 + c) * NB + names.indexOf(n)], 0, '朝・コース ' + (c + 1) + ' の ' + n));
    // 展示ありの組では、展示タイムの差に重みがある
    assert.ok([0, 1, 2, 3, 4, 5].some((c) => w[HEAD + c * NB + names.indexOf('exDiff')] !== 0));
  }
});
t('worker の写しも同じ重み（同じ部品）・同じ版・同じ混ぜ方の割合', () => {
  // 部品は ビルドで app.js と worker_predictor.js の両方に入る（字下げ・改行・数字の書き方 0.008 → 8e-3 は変わるので、数値で比べる）
  const nums = (src) => {
    const i = src.indexOf('var L2_WEIGHTS = [');
    assert.ok(i >= 0, 'L2_WEIGHTS が無い');
    const body = src.slice(src.indexOf('[', i) + 1, src.indexOf(']', i));
    return body.split(',').map((x) => x.trim()).filter((x) => x !== '').map(Number);
  };
  const want = nums(W_SRC);
  assert.strictEqual(want.length, DIM);
  assert.ok(want.every((v) => Number.isFinite(v)));
  assert.deepStrictEqual(nums(APP_SRC), want, 'app.js の重み');
  assert.deepStrictEqual(nums(WORKER_SRC), want, 'worker_predictor.js の重み');
  assert.deepStrictEqual(Array.from(makeCtx().L2_INIT_WEIGHTS), want, '読み込んだ後の重み');
  assert.ok(/^var FEATURE_DIM = 1468;/m.test(WORKER_SRC));
  assert.ok(/^var MODEL_VERSION = 7;/m.test(WORKER_SRC));
  assert.ok(/var L1_BLEND_WEIGHT = 0\.05;/.test(WORKER_SRC), 'worker の L1_BLEND_WEIGHT');
  const ctx = makeCtx();
  assert.strictEqual(ctx.L1_BLEND_WEIGHT, 0.05);
  assert.strictEqual(ctx.MODEL_VERSION, 7);
});
const SAME = {};
[1, 2, 3, 4, 5, 6].forEach((n) => { SAME[n] = { racer_class_number: 2, racer_national_top_1_percent: 5.5, racer_assigned_motor_top_2_percent: 33, racer_average_start_timing: 0.16 }; });
function seedSame(ctx, withPreview) {
  seed(ctx, SAME, withPreview);
  if (withPreview) {
    // 展示も同じ値にする
    [1, 2, 3, 4, 5, 6].forEach((n) => { Object.assign(ctx.previewData[12][5].boats[n], { racer_exhibition_time: 6.78, racer_start_timing: 0.15, racer_tilt_adjustment: 0 }); });
    ctx.previewData[12][5].weather = { wind_speed: 0, wind_direction: 1, wave_height: 0 };
  }
}
t('同じ力の 6 艇（ふつうの成績の選手どうし）では、L2 の確率はコース順で、1 コースを見すぎない', () => {
  for (const withPreview of [true, false]) {
    const ctx = makeCtx({ form: neutralForm(makeCtx()) });
    seedSame(ctx, withPreview);
    const r = spy(ctx, 'predictRace');
    const tag = (withPreview ? '展示あり' : '朝') + ' ' + r.l2.map((x) => x.toFixed(3)).join(' ');
    near(r.l2.reduce((a, b) => a + b, 0), 1, '合計', 1e-9);
    assert.ok(r.l2[0] > 0.35 && r.l2[0] < 0.65, '1 コース ' + tag);
    assert.ok(r.l2[0] > r.l2[1] && r.l2[0] > r.l2[2], '1 コースがいちばん高い ' + tag);
    assert.ok(r.l2[5] < r.l2[1] && r.l2[5] < 0.1, '6 コースは低い ' + tag);
    assert.ok(Math.min.apply(null, r.l2) > 0.005, 'どの艇も 0.5% より高い ' + tag);
  }
});
t('集計に無い選手がいても、予想は崩れない（その艇の確率が 0 に張り付いたり、飛び抜けたりしない）', () => {
  // まれな印（集計に無い選手・ST の集計が無い）には重みを付けない決まり（scripts/clogit_bc.mjs の RARE_FRAC）。
  //   決まりの前は、同じ力の 6 艇・集計なしで、確率が [0.68, 0.007, 0.006, 0.28, 0.004, 0.02] になっていた。
  for (const withPreview of [true, false]) {
    // 全員が集計に無い
    const c0 = makeCtx();
    seedSame(c0, withPreview);
    const all = spy(c0, 'predictRace').l2;
    assert.ok(all[0] > 0.3 && all[0] < 0.7, '全員が集計なし: 1 コース ' + all.map((x) => x.toFixed(3)).join(' '));
    assert.ok(all.slice(1).every((p) => p < all[0]), '全員が集計なし: 1 コースがいちばん高い ' + all.map((x) => x.toFixed(3)).join(' '));
    // 1 人だけ集計に無い（3 号艇）: ふつうの成績の時と比べて、その艇の確率は 1/4〜2 倍の間
    const full = neutralForm(makeCtx());
    const part = neutralForm(makeCtx());
    delete part.r[4003];
    const p = (form) => { const ctx = makeCtx({ form }); seedSame(ctx, withPreview); return spy(ctx, 'predictRace').l2; };
    const a = p(full), b = p(part);
    assert.ok(b[2] > a[2] / 4 && b[2] < a[2] * 2, (withPreview ? '展示あり' : '朝') + ' 3 号艇 ' + a[2] + ' → ' + b[2]);
  }
});
t('重みの向き: 展示タイム・集計の評価・集計のコース別成績・強い選手（番組表も集計も良い）の確率が上がる', () => {
  // 項目どうしは重なっている（全国勝率と、集計の評価・成績など）。1 つだけを動かした時の向きは決まらないので、
  //   ほかと重ならない値（展示タイム）と、そろえて動かした時（強い選手 = 番組表の勝率も集計も良い）で確かめる。
  const p4 = (over, pvOver, formOver) => {
    const ctx = makeCtx({ form: neutralForm(makeCtx(), formOver) });
    seed(ctx, { 4: over || {} }, true);
    if (pvOver) Object.assign(ctx.previewData[12][5].boats[4], pvOver);
    return ctx.predictRace(12, 5).marks.find((m) => m.boat === 4).prob;
  };
  const base = p4();
  assert.ok(p4(null, { racer_exhibition_time: 6.6 }) > base, '展示タイム（速い）');
  assert.ok(p4(null, { racer_exhibition_time: 6.99 }) < base, '展示タイム（遅い）');
  const strong = p4({ racer_national_top_1_percent: 7.5, racer_national_top_2_percent: 55, racer_national_top_3_percent: 70, racer_class_number: 1 }, null, { 4: { jr: 0.6, mult: 1.6, res: -0.5 } });
  const weak = p4({ racer_national_top_1_percent: 3.0, racer_national_top_2_percent: 12, racer_national_top_3_percent: 25, racer_class_number: 4 }, null, { 4: { jr: -0.6, mult: 0.4, res: 0.5 } });
  assert.ok(strong > base * 1.5 && weak < base / 1.5, '強い選手・弱い選手 ' + [weak, base, strong].join(' '));
  // 集計: 4 号艇の選手の評価
  const up = p4(null, null, { 4: { jr: 0.8 } }), down = p4(null, null, { 4: { jr: -0.8 } });
  assert.ok(up > base && base > down, '評価 ' + [down, base, up].join(' '));
  assert.ok(up > down * 1.5, '評価の効き ' + down + ' → ' + up);
  // 集計: コース別の成績と着順（良い = 残差が負・率が高い）
  const good = p4(null, null, { 4: { mult: 1.8, res: -0.6 } }), bad = p4(null, null, { 4: { mult: 0.4, res: 0.6 } });
  assert.ok(good > base && base > bad, 'コース別の成績 ' + [bad, base, good].join(' '));
});

// 2026-12-03 (MODEL_VERSION 7): 外したレースを条件ごとに数えて見つけた、1 コースの艇を高く見すぎる所（進入が動いた
//   レース・一部の場）のための項目。値の作り方は test_features_pipeline.js、ここでは配る重みでの効き方を見る。
console.log('[進入の動きと場の印: 配る重みでの効き方]');
t('重みに、進入の動きの 3 項目（展示ありの組だけ）と、場の印（どの組にも）が入っている', () => {
  const ctx = makeCtx();
  const names = Array.from(ctx.FEATURE_PIPELINE).map((f) => f.name);
  const at = (w, g, n) => w[HEAD + g * NB + names.indexOf(n)];
  const venues = Array.from({ length: 24 }, (_, i) => 'venue' + String(i + 1).padStart(2, '0'));
  venues.concat(['mvAny', 'mvN', 'mvDir']).forEach((n) => assert.ok(names.indexOf(n) >= 95, '項目 ' + n + ' が無い'));
  for (const [label, w] of [['1 着', ctx.L2_INIT_WEIGHTS], ['2 着', ctx.ORDER_MODEL.w2], ['3 着', ctx.ORDER_MODEL.w3]]) {
    // レースの印 (mvAny) と動いた艇の数 (mvN): 展示ありのどのコースにも、どちらかの重みがある（片方が小数 3 桁で 0 に
    //   丸まることはある。配った重みでは、1 コースの mvAny が 0.000）。朝の組は 0（朝は値が入らない）
    for (let c = 0; c < 6; c++) assert.ok(at(w, c, 'mvAny') !== 0 || at(w, c, 'mvN') !== 0, label + '・展示あり・コース ' + (c + 1) + ' の mvAny / mvN');
    // この艇の動き (mvDir): 1 コースへ動いて入る艇はまれなので、1 コースの組は 0 のことがある（まれな印）。2〜6 コースには重みがある
    assert.ok([1, 2, 3, 4, 5].filter((c) => at(w, c, 'mvDir') !== 0).length >= 4, label + ' の mvDir');
    ['mvAny', 'mvN', 'mvDir'].forEach((n) => { for (let c = 0; c < 6; c++) assert.strictEqual(at(w, 6 + c, n), 0, label + '・朝・コース ' + (c + 1) + ' の ' + n); });
    // 場の印: どの組でも、24 場のほとんどに重みがある（小数 3 桁に丸めて 0 になる場が少しあってもよい）
    for (let g = 0; g < 12; g++) assert.ok(venues.filter((n) => at(w, g, n) !== 0).length >= 20, label + '・組 ' + g + ' の場の印');
  }
  // 1 着・1 コースの艇: ほかの艇が動くほど、点（確率の対数）が下がる。2 艇の入れ替えで 0.05 以上、5 艇が動く前付けではもっと
  const w1 = ctx.L2_INIT_WEIGHTS;
  const drop = (moved) => at(w1, 0, 'mvAny') + at(w1, 0, 'mvN') * (moved / 6);
  assert.ok(drop(2) < -0.05, '2 艇の入れ替え: ' + drop(2));
  assert.ok(drop(5) < drop(2), '前付け: ' + drop(5) + ' / ' + drop(2));
  // 内へ動いて入った艇（mvDir > 0）は、そのコースのふつうの艇より低く見る（起こしが深くなる）: 2〜6 コースとも負
  for (let c = 1; c < 6; c++) assert.ok(at(w1, c, 'mvDir') < 0, 'コース ' + (c + 1) + ' の mvDir ' + at(w1, c, 'mvDir'));
});
// 同じ力の 6 艇・同じ展示で、展示の進入だけを変えた時の L2 の確率（艇番の順）
function l2WithCourses(courses) {
  const ctx = makeCtx({ form: neutralForm(makeCtx()) });
  seedSame(ctx, true);
  courses.forEach((c, i) => { ctx.previewData[12][5].boats[i + 1].racer_course_number = c; });
  return spy(ctx, 'predictRace').l2;
}
t('進入が動いたレースでは、1 コースの艇の確率が下がる（1 号艇は 1 コースのまま。ほかの艇の進入だけ変える）', () => {
  const still = l2WithCourses([1, 2, 3, 4, 5, 6])[0];
  const swap = l2WithCourses([1, 3, 2, 4, 5, 6])[0];    // 2・3 号艇が入れ替わる（動いた艇 2）
  const front = l2WithCourses([1, 3, 4, 5, 6, 2])[0];   // 6 号艇が 2 コースへ（前付け。動いた艇 5）
  const tag = [still, swap, front].map((x) => x.toFixed(4)).join(' / ');
  // 過去のレース: 進入が動いたレースの 1 コースの 1 着率は 47%（枠なりは 56%）。直す前は、この差を見ていなかった
  assert.ok(swap < still - 0.01, '2 艇が入れ替わる: ' + tag);
  assert.ok(front < still - 0.01, '前付け: ' + tag);
  assert.ok(still > 0.35 && front > 0.15, '下がりすぎない: ' + tag);
});
t('進入の動きの項目を 0 にすると、ほかの艇の進入を変えても 1 コースの艇の特徴量は変わらない（= 直す前の見え方）', () => {
  // 1 号艇（1 コースのまま）の 1 組ぶんの項目は、ほかの艇が動いても、進入の動きの 2 項目（mvAny・mvN）と、隣の艇との比べだけが変わる
  const base = (courses) => {
    const ctx = makeCtx({ form: neutralForm(makeCtx()) });
    seedSame(ctx, true);
    courses.forEach((c, i) => { ctx.previewData[12][5].boats[i + 1].racer_course_number = c; });
    return { x: ctx.predictRace(12, 5).l2base[0].x, names: Array.from(ctx.FEATURE_PIPELINE).map((f) => f.name) };
  };
  const a = base([1, 2, 3, 4, 5, 6]), b = base([1, 3, 2, 4, 5, 6]);
  const diff = a.names.filter((n, i) => Math.abs(a.x[i] - b.x[i]) > 1e-12);
  assert.deepStrictEqual(diff.filter((n) => n === 'mvAny' || n === 'mvN'), ['mvAny', 'mvN']);
  assert.strictEqual(b.x[a.names.indexOf('mvDir')], 0, '1 号艇は動いていない');
  assert.strictEqual(b.x[a.names.indexOf('courseMoved')], 0);
  // 同じ力の 6 艇なので、隣の艇との比べ（外隣の艇が入れ替わる）も同じ値 → 変わるのは進入の動きの 2 項目だけ
  assert.deepStrictEqual(diff, ['mvAny', 'mvN']);
});
t('場の印: 同じ 6 艇でも、場によって L2 の確率が違う。場の印の重みを 0 にすると、同じになる（朝 = 風の表が入らない）', () => {
  const l2At = (sid, zeroVenue) => {
    const ctx = makeCtx({ form: neutralForm(makeCtx()) });
    seedSame(ctx, false);
    ctx.programData = { [sid]: ctx.programData[12] };
    if (zeroVenue) {
      const names = Array.from(ctx.FEATURE_PIPELINE).map((f) => f.name);
      const w = Array.from(ctx.l2weights);
      for (let g = 0; g < 12; g++) for (let v = 0; v < 24; v++) w[HEAD + g * NB + names.indexOf('venue01') + v] = 0;
      ctx.l2weights = w;
    }
    let l2 = null;
    const o = ctx.l2Predict;
    ctx.l2Predict = function (f) { l2 = Array.from(o(f)); return l2; };
    const out = ctx.predictRaceProgram(sid, 5);
    ctx.l2Predict = o;
    assert.ok(out && l2 && l2.length === 6, '場 ' + sid + ' の予想が出ない');
    return l2;
  };
  const toda = l2At(2), omura = l2At(24), suminoe = l2At(12);
  const far = (a, b) => Math.max.apply(null, a.map((v, i) => Math.abs(v - b[i])));
  assert.ok(far(toda, omura) > 0.005, '戸田と大村が同じ: ' + toda[0] + ' / ' + omura[0]);
  assert.ok(far(toda, suminoe) > 1e-4 && far(omura, suminoe) > 1e-4);
  // 場の印の重みを 0 にすると、場による差は無くなる（集計の「場 × コース」は、このテストの集計では空 = どの場も平均）
  assert.ok(far(l2At(2, true), l2At(24, true)) < 1e-12, '場の印の他に、場で変わる項目がある');
  [toda, omura, suminoe].forEach((p) => { near(p.reduce((a, b) => a + b, 0), 1, '合計', 1e-9); assert.ok(p[0] > 0.3 && p[0] < 0.7, '1 コース ' + p[0]); });
});

console.log('[L1 と L2 の混ぜ方]');
t('blendL1L2 = 0.05 × L1 + 0.95 × L2', () => {
  const ctx = makeCtx();
  const out = Array.from(ctx.blendL1L2([0.6, 0.3, 0.1], [0.2, 0.3, 0.5]));
  near(out[0], 0.05 * 0.6 + 0.95 * 0.2); near(out[1], 0.3); near(out[2], 0.05 * 0.1 + 0.95 * 0.5);
});
for (const fn of ['predictRace', 'predictRaceProgram']) {
  t(fn + ': 最終の確率 = 0.05 × L1 + 0.95 × L2。F・L を持つ艇にも、後から何も掛けない', () => {
    const ctx = makeCtx();
    seed(ctx, FL, fn === 'predictRace');
    const r = spy(ctx, fn);
    assert.strictEqual(r.scores.length, 6); assert.strictEqual(r.l2.length, 6);
    const want = expectedFinal(ctx, r, 0.05);
    r.out.marks.forEach((m) => near(m.prob, want.by[m.boat], fn + ' ' + m.boat + ' 号艇', 1e-9));
    // 校正の前の値 (probRaw) も同じ（校正は、当てはめる前は何もしない）。合計は 1
    r.out.marks.forEach((m) => near(m.probRaw, want.by[m.boat], fn + ' probRaw ' + m.boat + ' 号艇', 1e-9));
    near(r.out.marks.reduce((a, m) => a + m.prob, 0), 1, fn + ' 合計', 1e-9);
    notOldFormula(ctx, r, 0.05, fn);
    // F・L は、L1 の採点と L2 の特徴量には入っている（F を持たせると、その艇の確率は下がる）
    const c0 = makeCtx();
    seed(c0, null, fn === 'predictRace');
    const p0 = {}; c0[fn](12, 5).marks.forEach((m) => { p0[m.boat] = m.prob; });
    const p1 = {}; r.out.marks.forEach((m) => { p1[m.boat] = m.prob; });
    assert.ok(p1[2] < p0[2] && p1[4] < p0[4], fn + ': F を持つ艇の確率が下がらない ' + [p0[2], p1[2], p0[4], p1[4]].join(' '));
    // L1 だけ・L2 だけとは違う（混ぜている）
    const l1only = expectedFinal(ctx, r, 1).by, l2only = expectedFinal(ctx, r, 0).by;
    assert.ok(r.out.marks.some((m) => Math.abs(m.prob - l1only[m.boat]) > 1e-3), 'L1 だけと同じ');
    assert.ok(r.out.marks.some((m) => Math.abs(m.prob - l2only[m.boat]) > 1e-5), 'L2 だけと同じ');
  });
  t(fn + ': 端末の学習回数を変えても、確率は変わらない', () => {
    const ctx = makeCtx();
    seed(ctx, null, fn === 'predictRace');
    const probs = (n) => { ctx.l2trainStep = n; const by = {}; ctx[fn](12, 5).marks.forEach((m) => { by[m.boat] = m.prob; }); return by; };
    const a = probs(0);
    [1, 300, 600, 5000, 1e6].forEach((n) => { const b = probs(n); for (const k in a) near(b[k], a[k], fn + ' n=' + n + ' 艇 ' + k, 1e-12); });
  });
}
t('predictRaceProgram: L2 の特徴量に、レースの下ごしらえ（出走する艇・枠・日付）を渡す。展示なしの predictRace と同じ特徴量', () => {
  const ctx = makeCtx();
  const boats = seed(ctx, null, false);
  const r = spy(ctx, 'predictRaceProgram');
  assert.strictEqual(r.feats.length, 6);
  r.feats.forEach((a) => {
    assert.ok(a[6] && Array.isArray(a[6].allBoats) && a[6].allBoats.length === 6, 'extras が無い');
    assert.strictEqual(a[6].raceDate, '2026-11-30');
    assert.strictEqual(a[6].previewBoats, null);
  });
  // motorFieldRank（1 組の中の index 22）: モーター 2 連率の順位 / 6。1 号艇 41% = 1 位、6 号艇 28% = 6 位
  const x = boats.map((b) => ctx.getL2Base(b, null, null, 5, 5, 12, { allBoats: boats }).x);
  near(x[0][22], 1 / 6); near(x[5][22], 1);
  // 予想 (predictRace) を展示なしで出した時と、L2 に渡す特徴量が同じ
  const r2 = spy(ctx, 'predictRace');
  const feat = (rr) => rr.feats.map((a) => Array.from(ctx.getL2Features.apply(null, a.slice(0, 6).concat([{ allBoats: a[6].allBoats, previewBoats: a[6].previewBoats, frames: a[6].frames, raceDate: a[6].raceDate }]))));
  assert.deepStrictEqual(feat(r), feat(r2));
  // 朝の組に入っている
  feat(r).forEach((f, i) => { assert.strictEqual(f[1], 1); near(f[3], (i + 1) / 6); });
});
t('ST の速い選手（番組表の平均 ST も、集計の ST も速い）の確率が上がる（予想・番組表だけの予想）', () => {
  // ST の項目は、番組表の平均 ST・集計の ST（全体・コース別）と重なっている。1 つだけ動かすのではなく、そろえて動かす
  for (const fn of ['predictRace', 'predictRaceProgram']) {
    const p4 = (st) => {
      const ctx = makeCtx({ form: neutralForm(makeCtx(), { 4: { st: st } }) });
      seed(ctx, { 4: { racer_average_start_timing: st } }, fn === 'predictRace');
      return ctx[fn](12, 5).marks.find((m) => m.boat === 4).prob;
    };
    const slow = p4(0.21), mid = p4(0.16), fast = p4(0.11);
    assert.ok(fast > mid && mid > slow, fn + ' ' + [slow, mid, fast].join(' '));
  }
});

console.log('[集計 (formDB) が無い・使えない時は L1 だけ]');
function l1Only(ctx, r) {
  const want = expectedFinal(ctx, r, 1);
  r.out.marks.forEach((m) => near(m.prob, want.by[m.boat], m.boat + ' 号艇', 1e-9));
}
for (const fn of ['predictRace', 'predictRaceProgram']) {
  t(fn + ': 集計がまだ届いていない（null）→ 最終の確率は L1 だけ。2 着・3 着の強さも付けない', () => {
    const ctx = makeCtx({ form: null });
    seed(ctx, FL, fn === 'predictRace');
    const r = spy(ctx, fn);
    l1Only(ctx, r);
    notOldFormula(ctx, r, 1, fn + '（集計なし）'); // 集計が無い時も、F・L の艇に後から掛けない
    r.out.marks.forEach((m) => { assert.ok(m.s2 == null && m.s3 == null, '2 着・3 着の強さ'); });
    if (fn === 'predictRace') {
      assert.strictEqual(r.out.formOk, false);
      // 買い目は出る（Plackett–Luce）
      assert.ok(r.out.trifecta.length > 0 && r.out.exacta.length > 0);
    }
    // 集計があれば、L1 だけとは違う
    const c2 = makeCtx();
    seed(c2, FL, fn === 'predictRace');
    const r2 = spy(c2, fn);
    const w1 = expectedFinal(c2, r2, 1).by;
    assert.ok(r2.out.marks.some((m) => Math.abs(m.prob - w1[m.boat]) > 1e-3), '集計があるのに L1 だけ');
    if (fn === 'predictRace') {
      assert.strictEqual(r2.out.formOk, true);
      r2.out.marks.forEach((m) => assert.ok(Number.isFinite(m.s2) && Number.isFinite(m.s3)));
    }
  });
}
t('集計に、そのレースの日の結果がもう入っている（前の値も無い）→ 使わない = L1 だけ', () => {
  // レースは 2026-11-30。集計が 11/30 まで足してあって、前の値 (p) が無い
  const day = makeCtx().formDayNum('20261130');
  const st = { v: 1, asof: '20261130', day: day, r: {}, m: {}, vc: {} };
  const ctx = makeCtx({ form: st });
  seed(ctx, null, true);
  const r = spy(ctx, 'predictRace');
  assert.strictEqual(r.out.formOk, false);
  l1Only(ctx, r);
  // 前の値 (p) があれば使う（その日の予想は、前の日までの値で）
  const st2 = { v: 1, asof: '20261130', day: day, r: {}, m: {}, vc: {}, p: { asof: '20261129', day: day - 1, r: {}, m: {}, vc: {} } };
  const c2 = makeCtx({ form: st2 });
  seed(c2, null, true);
  assert.strictEqual(c2.predictRace(12, 5).formOk, true);
  // 次の日のレースには、そのまま使う
  const c3 = makeCtx({ form: st });
  seed(c3, null, true);
  c3.programData[12][5].race_date = '2026-12-01';
  assert.strictEqual(c3.predictRace(12, 5).formOk, true);
  // 番組表に日付が無い時は、集計の次の日とみなして使う
  const c4 = makeCtx({ form: st });
  seed(c4, null, true);
  delete c4.programData[12][5].race_date;
  assert.strictEqual(c4.predictRace(12, 5).formOk, true);
});
t('その日の結果で、その日の予想は変わらない: 前の値 (p) を持つ集計と、前の日の集計で、同じ予想', () => {
  const ctx0 = makeCtx();
  const day = ctx0.formDayNum('20261130');
  const F = ctx0.FORM;
  const arr = (jr) => { const a = new Array(F.R_LEN).fill(0); a[F.R_LD] = day - 1; a[F.R_JR] = jr; a[F.R_SER] = -1; return a; };
  // 前の日 (11/29) までの集計: 4001 の評価 0.5
  const prevDay = { v: 1, asof: '20261129', day: day - 1, r: { 4001: arr(0.5) }, m: {}, vc: {} };
  // 当日 (11/30) を足した集計: 4001 の評価が 0.9 に上がり、4002 が増えた。p に前の値
  const after = { v: 1, asof: '20261130', day: day, r: { 4001: arr(0.9), 4002: arr(0.3) }, m: {}, vc: {}, p: { asof: '20261129', day: day - 1, r: { 4001: arr(0.5), 4002: null }, m: {}, vc: {} } };
  const probs = (form, date) => {
    const ctx = makeCtx({ form });
    seed(ctx, null, true);
    ctx.programData[12][5].race_date = date;
    return ctx.predictRace(12, 5).marks.slice().sort((a, b) => a.boat - b.boat).map((m) => m.prob);
  };
  const a = probs(prevDay, '2026-11-30'), b = probs(after, '2026-11-30');
  b.forEach((v, i) => near(v, a[i], (i + 1) + ' 号艇', 1e-12));
  // 次の日のレースは、当日を足した値で変わる
  const c = probs(after, '2026-12-01');
  assert.ok(c.some((v, i) => Math.abs(v - a[i]) > 1e-4), '次の日の予想が変わらない');
});

console.log('[L1 の確率]');
t('定数: 温度 25・コースの事前分布の重み 0.3', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx.L1_TEMPERATURE, 25);
  assert.strictEqual(ctx.L1_COURSE_PRIOR_WEIGHT, 0.3);
});
t('l1ProbsFromScores = softmax(点数 / 温度 + 重み × log(コースの事前分布))。コースが無ければ艇番で引く', () => {
  const ctx = makeCtx();
  const prior = ctx.COURSE_LOG_PRIOR;
  const s = [{ boat: 1, course: 2, score: 30 }, { boat: 2, course: 1, score: 18 }, { boat: 3, course: 3, score: 0 }, { boat: 4, course: 0, score: 12 }, { boat: 5, score: 7 }];
  const got = Array.from(ctx.l1ProbsFromScores(s));
  const crs = [2, 1, 3, 4, 5];
  const z = s.map((x, i) => Math.exp(x.score / 25 + 0.3 * prior[crs[i] - 1]));
  const tot = z.reduce((a, b) => a + b, 0);
  z.forEach((v, i) => near(got[i], v / tot, '艇 ' + s[i].boat, 1e-12));
  near(got.reduce((a, b) => a + b, 0), 1, '合計', 1e-12);
  // 点数が大きくても、あふれない
  const big = Array.from(ctx.l1ProbsFromScores([{ boat: 1, course: 1, score: 40000 }, { boat: 2, course: 2, score: 0 }]));
  near(big[0], 1, '大きい点数', 1e-12); assert.ok(Number.isFinite(big[1]));
});
t('l1ProbsFromScores: 重み 0 = 点数だけ / 温度がおかしければ 15', () => {
  const ctx = makeCtx();
  const s = [{ boat: 1, course: 1, score: 30 }, { boat: 2, course: 2, score: 15 }];
  ctx.L1_COURSE_PRIOR_WEIGHT = 0;
  let g = Array.from(ctx.l1ProbsFromScores(s));
  near(g[0], Math.exp(30 / 25) / (Math.exp(30 / 25) + Math.exp(15 / 25)), '重み 0', 1e-12);
  ctx.L1_COURSE_PRIOR_WEIGHT = undefined;
  g = Array.from(ctx.l1ProbsFromScores(s));
  near(g[0], Math.exp(30 / 25) / (Math.exp(30 / 25) + Math.exp(15 / 25)), '重みが無い', 1e-12);
  for (const bad of [0, -3, undefined, '25']) {
    ctx.L1_TEMPERATURE = bad;
    g = Array.from(ctx.l1ProbsFromScores(s));
    near(g[0], Math.exp(30 / 15) / (Math.exp(30 / 15) + Math.exp(15 / 15)), '温度 ' + bad, 1e-12);
  }
});
t('重みを上げると、1 コースの L1 の確率が上がる（0.3 は 0.6 より低い）', () => {
  const ctx = makeCtx();
  const s = [1, 2, 3, 4, 5, 6].map((c) => ({ boat: c, course: c, score: 20 }));
  const p1 = (w) => { ctx.L1_COURSE_PRIOR_WEIGHT = w; return ctx.l1ProbsFromScores(s)[0]; };
  assert.ok(p1(0.6) > p1(0.3) && p1(0.3) > p1(0), [p1(0), p1(0.3), p1(0.6)].join(' '));
  near(p1(0), 1 / 6, '点数が同じ・重み 0 なら 6 等分', 1e-12);
});
t('番組表だけの予想の L1 も、コースの事前分布を使う（以前は exp(点数 / 15) だけ）', () => {
  const ctx = makeCtx();
  seed(ctx, null, false);
  const r = spy(ctx, 'predictRaceProgram');
  const want = expectedFinal(ctx, r, 0.05);
  // 以前の式での L1
  const old = r.scores.map((s) => Math.exp(s.score / 15)); const tot = old.reduce((a, b) => a + b, 0);
  assert.ok(r.scores.some((s, i) => Math.abs(want.l1[i] - old[i] / tot) > 1e-3), '以前の式と同じ');
  r.out.marks.forEach((m) => near(m.prob, want.by[m.boat], '艇 ' + m.boat, 1e-9));
});

console.log('[端末の学習は止めてある]');
function learnInputs(ctx) {
  const boats = seed(ctx);
  ctx.resultData = { 12: { 5: { isFinished: true, race_date: '2026-11-30', results: [3, 1, 2, 4, 5, 6].map((b, i) => ({ place: i + 1, racer_boat_number: b, racer_number: 4000 + b })) } } };
  ctx.l2learnedKeys = {};
  ctx.globalThis._dbAppliedKeys = {};
  ctx._yieldToMain = async () => {};
  return boats;
}
t('学習率は 0。learnFromResults は、結果があっても何もしない（worker に送らない・重みも学習回数も学習済みの控えも変えない）', async () => {
  // worker なしを先に見る（学習が動いた時に、答えの来ない worker を待たずに、すぐ落ちるように）
  for (const withWorker of [false, true]) {
    const ctx = makeCtx();
    assert.strictEqual(ctx.L2_LR0, 0);
    learnInputs(ctx);
    const posted = [];
    ctx._getAppWorker = () => (withWorker ? { postMessage: (m) => posted.push(m) } : null);
    let updates = 0;
    const o = ctx.l2Update;
    ctx.l2Update = function () { updates++; return o.apply(null, arguments); };
    const before = Array.from(ctx.l2weights);
    await ctx.learnFromResults();
    assert.strictEqual(posted.length, 0, 'worker に送った: ' + posted.map((m) => m.type).join(','));
    assert.strictEqual(updates, 0, 'l2Update を呼んだ');
    assert.deepStrictEqual(Array.from(ctx.l2weights), before);
    assert.strictEqual(ctx.l2trainStep, 0);
    assert.deepStrictEqual(Object.keys(ctx.l2learnedKeys), []);
    assert.strictEqual(ctx.localStorage.getItem('boatrace_weights'), null, '重みを保存した');
  }
});
t('worker の学習（手書きの batchLearnFromResults）も、学習率 0 の時は何もしない', () => {
  const i = WORKER_SRC.indexOf('function batchLearnFromResults(input){');
  assert.ok(i > 0);
  const head = WORKER_SRC.slice(i, i + 600);
  assert.ok(/if\(!\(L2_LR0 > 0\)\) return null;/.test(head), '学習率 0 の時に戻る行が無い');
  assert.ok(head.indexOf('if(!(L2_LR0 > 0)) return null;') < head.indexOf('if(input.state){'), '状態を書き換える前に戻る');
  assert.ok(/^var L2_LR0\s*=\s*0;/m.test(WORKER_SRC), 'worker の L2_LR0');
});
t('保存してある重み（以前の版で端末が学習した値）は読まない', () => {
  // 起動時に boatrace_weights があっても、配った重みで始まる
  const src = APP_SRC;
  assert.ok(/var l2weights=L2_INIT_WEIGHTS;/.test(src), 'l2weights の初めの値');
  assert.ok(!/l2weights\s*=\s*safeParse\('boatrace_weights'/.test(src), '保存した重みを読んでいる');
});

console.log('[保存の移行 v8・v9・v10]');
const CALIB_KEYS = ['boatrace_platt', 'boatrace_platt_perstadium', 'boatrace_isotonic', 'boatrace_calib_method'];
const MODEL_KEYS = ['boatrace_weights', 'boatrace_trainstep', 'boatrace_featurestats'];
const KEEP = {
  boatrace_history: '[{"date":"20261129","stadium":12,"race":5}]', boatrace_settings: '{"betCount3":4,"kpiMode":"off"}', boatrace_fav_racers: '[4444]',
  boatrace_learned: '{"20261129_12_5":1}', boatrace_pairwiseDB: '{"4001-4002":{"races":6,"head2head":{"4001":4}}}', boatrace_push: '{"on":true}',
};
t('v7 の端末: 重み・学習回数・特徴量の統計・校正を消す。履歴・設定・お気に入り・学習済みの控えは残す', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx.CURRENT_SCHEMA, 10);
  CALIB_KEYS.concat(MODEL_KEYS).forEach((k) => ctx.localStorage.setItem(k, '[1,2,3]'));
  Object.keys(KEEP).forEach((k) => ctx.localStorage.setItem(k, KEEP[k]));
  ctx.localStorage.setItem('boatrace_schema_version', '7');
  ctx._runMigrations();
  CALIB_KEYS.concat(MODEL_KEYS).forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), null, k));
  Object.keys(KEEP).forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), KEEP[k], k));
  assert.strictEqual(ctx.localStorage.getItem('boatrace_schema_version'), '10');
});
t('もっと古い端末 (v3・v6) も v10 まで進み、同じく消える', () => {
  for (const from of ['3', '6']) {
    const ctx = makeCtx();
    MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => ctx.localStorage.setItem(k, '[1,2,3]'));
    ctx.localStorage.setItem('boatrace_schema_version', from);
    ctx._runMigrations();
    MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), null, k));
    assert.strictEqual(ctx.localStorage.getItem('boatrace_schema_version'), '10');
  }
});
// v9 の段（校正だけを消す）は、v10 の段（重み・統計・校正を消す）に含まれるので、v8・v9 の端末は同じ結果になる
t('v8・v9 の端末 (MODEL_VERSION 5・6 = 重み 1,144 個): v10 で重み・学習回数・特徴量の統計・校正を消す。ほかは残す', () => {
  for (const from of ['8', '9']) {
    const ctx = makeCtx();
    MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => ctx.localStorage.setItem(k, '[1,2,3]'));
    Object.keys(KEEP).forEach((k) => ctx.localStorage.setItem(k, KEEP[k]));
    ctx.localStorage.setItem('boatrace_schema_version', from);
    ctx._runMigrations();
    MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), null, 'v' + from + ' ' + k));
    Object.keys(KEEP).forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), KEEP[k], 'v' + from + ' ' + k));
    assert.strictEqual(ctx.localStorage.getItem('boatrace_schema_version'), '10');
  }
});
t('v10 の端末では、もう消さない（当てはめ直した校正を、起動のたびに消さない）', () => {
  const ctx = makeCtx();
  MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => ctx.localStorage.setItem(k, '[1,2,3]'));
  ctx.localStorage.setItem('boatrace_schema_version', '10');
  ctx._runMigrations();
  MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), '[1,2,3]', k));
});
t('1 つ消せなくても、残りは消す', () => {
  const ctx = makeCtx();
  MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => ctx.localStorage.setItem(k, '[1,2,3]'));
  ctx.localStorage.setItem('boatrace_schema_version', '7');
  const orig = ctx.localStorage.removeItem;
  ctx.localStorage.removeItem = (k) => { if (k === 'boatrace_weights' || k === 'boatrace_platt') throw new Error('quota'); orig(k); };
  ctx._runMigrations();
  ctx.localStorage.removeItem = orig;
  ['boatrace_trainstep', 'boatrace_featurestats', 'boatrace_isotonic', 'boatrace_calib_method', 'boatrace_platt_perstadium'].forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), null, k));
});
t('保存の検査: 26 個・1,144 個の重みと統計（前の版）は読まない（1,468 個は読む）', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx._validateLS('boatrace_weights', new Array(24).fill(0.1)), null);
  assert.strictEqual(ctx._validateLS('boatrace_weights', new Array(26).fill(0.1)), null);
  assert.strictEqual(ctx._validateLS('boatrace_weights', new Array(1144).fill(0.1)), null, '前の版（1 組 95 項目）の重み');
  assert.ok(Array.isArray(ctx._validateLS('boatrace_weights', new Array(DIM).fill(0.1))));
  const st = (n) => ({ mean: new Array(n).fill(0), m2: new Array(n).fill(1), n: 10 });
  assert.strictEqual(ctx._validateLS('boatrace_featurestats', st(26)), null);
  assert.strictEqual(ctx._validateLS('boatrace_featurestats', st(1144)), null, '前の版の統計');
  assert.ok(ctx._validateLS('boatrace_featurestats', st(DIM)));
});
t('校正の当てはめには、直す前の予想 (model_v 6 以下) を使わない', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx.MODEL_VERSION, 7);
  const mk = (v) => ({ model_v: v, actual: [1, 2, 3], raw_probs: [1, 2, 3, 4, 5, 6].map((b) => ({ boat: b, prob: b === 1 ? 0.5 : 0.1 })) });
  const n = Math.max(ctx.TUNING.PREDICTION.PLATT_MIN_SAMPLES, 50);
  assert.ok(ctx._extractPlattPairs(Array.from({ length: n }, () => mk(7))).length > 0, '今の版の予想が使われない');
  assert.strictEqual(ctx._extractPlattPairs(Array.from({ length: n }, () => mk(6))).length, 0, 'model_v = 6（進入の動き・場の印なし）を使った');
  assert.strictEqual(ctx._extractPlattPairs(Array.from({ length: n }, () => mk(5))).length, 0, 'model_v = 5（F / L の掛け算あり）を使った');
  assert.strictEqual(ctx._extractPlattPairs(Array.from({ length: n }, () => mk(4))).length, 0, 'model_v = 4 を使った');
  assert.strictEqual(ctx._predFields({ marks: [{ boat: 1, prob: 0.5, probRaw: 0.5 }], trifecta: [], exacta: [] }).model_v, 7);
});

console.log('[木のモデル (GBDT) の置き場]');
t('木が無いモデル（今の置き場）は、警告なしで使わない。木があって特徴量の数が合わないモデルは、警告して使わない', async () => {
  const placeholder = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'db', 'gbdt_model.json'), 'utf8'));
  assert.strictEqual(placeholder.n_trees, 0, '置き場に木が入った（このテストの前提が変わった）');
  const run = async (model, ok) => {
    const ctx = makeCtx();
    const warns = [];
    ctx.console = Object.assign({}, QUIET, { warn: (...a) => warns.push(a.join(' ')) });
    ctx.fetch = async () => ({ ok: ok !== false, json: async () => model });
    ctx._gbdtModel = null;
    const out = await ctx.loadGBDTModel();
    return { out, warns, model: ctx._gbdtModel };
  };
  // 今の置き場（feature_dim 24・木なし）
  let r = await run(placeholder);
  assert.strictEqual(r.out, null); assert.deepStrictEqual(r.warns, []); assert.strictEqual(r.model, null);
  // 木の欄が無い・配列でない
  r = await run({ schema: 'br_gbdt_v1', feature_dim: DIM });
  assert.strictEqual(r.out, null); assert.deepStrictEqual(r.warns, []);
  // 木があって、特徴量の数が違う → 警告して使わない
  r = await run({ schema: 'br_gbdt_v1', feature_dim: 24, trees: [{}], n_train: 5000 });
  assert.strictEqual(r.out, null); assert.strictEqual(r.model, null);
  assert.strictEqual(r.warns.length, 1); assert.ok(/feature_dim mismatch/.test(r.warns[0]), r.warns[0]);
  // 木があって、特徴量の数が合う → 使う
  const good = { schema: 'br_gbdt_v1', feature_dim: DIM, trees: [{}], n_train: 5000 };
  r = await run(good);
  assert.strictEqual(r.out, good); assert.strictEqual(r.model, good); assert.deepStrictEqual(r.warns, []);
  // 形式が違う・取れない
  assert.strictEqual((await run({ schema: 'x', feature_dim: DIM, trees: [{}] })).out, null);
  assert.strictEqual((await run(good, false)).out, null);
});

console.log('[起動後の学習の並び（対戦成績は L2 の学習の後。端末の学習を戻す時のために残す）]');
t('起動後の学習の並び: learnFromResults → learnSeriesAndPairwiseFromResults → updateDBFromResults', () => {
  const src = fs.readFileSync(path.join(ROOT, 'assets', 'app.js'), 'utf8');
  const i = src.indexOf('if(resultData) learnEntryPatternFromResults(resultData);');
  assert.ok(i > 0);
  const blk = src.slice(i, i + 900);
  const a = blk.indexOf('await learnFromResults();'), b = blk.indexOf('learnSeriesAndPairwiseFromResults(resultData);'), c = blk.indexOf('updateDBFromResults(resultData, programData);');
  assert.ok(a > 0 && b > a && c > b, '並び: L2 ' + a + ' / 対戦成績 ' + b + ' / DB ' + c);
  // 呼び出しは、この 1 か所だけ
  assert.strictEqual(src.split('learnSeriesAndPairwiseFromResults(resultData)').length - 1, 1);
});
(async () => {
  for (const fn of pending) await fn();
  console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
  process.exit(fail ? 1 : 0);
})();
