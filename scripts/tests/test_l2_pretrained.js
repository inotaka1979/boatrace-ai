/**
 * 学習の層 (L2) の最初の重み・平均 ST・L1 との混ぜ方・端末の学習（2026-11-30。MODEL_VERSION 4）
 *
 *   それまで:
 *     - L2 の最初の重みは手で置いた値で、単独では「コース別 1 着率の表」より悪かった（検証期間の logloss 2.01）。
 *       端末が数千レース学習するまで、予想は L1（ルールの採点）だけに近かった。
 *     - L1 の確率は、本番の選手 DB（期別成績）が入ると、1 コースの艇を 0.69 と見ていた（実際の 1 着率 0.55）。
 *     - 端末の学習は、Web Worker に選手 DB が届く前に走り、空の DB で作った特徴量で重みを動かしていた。
 *     - 選手の平均 ST は、予想のどこにも入っていなかった。
 *   このテストが固定すること:
 *     1. 特徴量は 26 個（25 番目 = 平均 ST、26 番目 = 風の表）。重みは 26 個とも当てはめた値
 *     2. 最終の確率 = 0.05 × L1 + 0.95 × L2（端末の学習回数に依らない）。予想も、番組表だけの予想も同じ式
 *     3. L1 の確率 = exp(点数 / 25 + 0.3 × log(コースの事前分布))。番組表だけの予想も同じ式
 *     4. 学習率 = 0.0024 / (1 + 学習回数 / 100000)
 *     5. 保存の移行 v7: 重み・学習回数・特徴量の統計・校正を消す（履歴・設定・お気に入りは残す）
 *     6. 学習の前に worker へ状態を送る / 新しく学習するレースが無ければ何も送らない
 *     7. 対戦成績の学習は、L2 の学習の後（そのレース自身の着順を、学習の特徴量に入れない）
 *
 *   node scripts/tests/test_l2_pretrained.js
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
    catch (e) { console.log('  FAIL:', name, '\n    ', e && e.message); fail++; }
  });
}
const near = (a, b, msg, eps) => assert.ok(Math.abs(a - b) < (eps || 1e-9), (msg || '') + ' got ' + a + ' / want ' + b);
const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };

// 配った重み（assets/app.js の L2_INIT_WEIGHTS）。並びは FEATURE_PIPELINE。
const SHIPPED = [2.69, 0.55, -0.59, 0.35, -0.46, 0.03, 0.64, -0.09, 0.01, 0.25, 0.04, -0.22, -0.08, 0.54, 0.01, -0.51, 0.04, 0.24, 0.32, 0, 0, 0, -0.17, 0.38, 0.59, 0.48];
const NAMES = ['natWinPct', 'motorRate', 'etRankNorm', 'courseNorm', 'classNorm', 'windCourse', 'racerCWR', 'stRankNorm', 'etComp', 'formScore',
  'tiltAlign', 'stadCWR', 'localWinPct', 'localTop2Pct', 'weightZ', 'ageNorm', 'weightAdjust', 'tiltRaw', 'waveCourse', 'tidePhaseCourse',
  'pairwiseH2H', 'classFieldSpread', 'motorFieldRank', 'recentWinRate', 'avgStAdv', 'windTable'];
const DIM = NAMES.length; // 26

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
const flMult = (s) => (s.fc >= 2 ? 0.75 : s.fc >= 1 ? 0.85 : s.lc >= 1 ? 0.95 : 1.0);
function expectedFinal(ctx, r, alpha) {
  const prior = ctx.COURSE_LOG_PRIOR, T = ctx.L1_TEMPERATURE, B = ctx.L1_COURSE_PRIOR_WEIGHT;
  const z = r.scores.map((s) => s.score / T + B * prior[s.course - 1]);
  const mx = Math.max.apply(null, z); const e = z.map((x) => Math.exp(x - mx)); const tot = e.reduce((a, b) => a + b, 0);
  const l1 = e.map((x) => x / tot);
  const raw = r.scores.map((s, i) => (alpha * l1[i] + (1 - alpha) * r.l2[i]) * flMult(s));
  const sum = raw.reduce((a, b) => a + b, 0);
  const by = {};
  r.scores.forEach((s, i) => { by[s.boat] = raw[i] / sum; });
  return { by, l1 };
}

console.log('[特徴量は 26 個・25 番目は平均 ST・26 番目は風の表]');
t('FEATURE_DIM / FEATURE_PIPELINE / 重みの数がそろって 26。並びは変えていない', () => {
  const ctx = makeCtx();
  assert.strictEqual(DIM, 26);
  assert.strictEqual(ctx.FEATURE_DIM, 26);
  assert.strictEqual(ctx.FEATURE_DIM_FEATURES, 26);
  assert.strictEqual(ctx.FEATURE_VERSION, 3);
  assert.deepStrictEqual(Array.from(ctx.FEATURE_PIPELINE).map((f) => f.name), NAMES);
  assert.strictEqual(ctx.L2_INIT_WEIGHTS.length, 26);
  const f = ctx.getL2Features(boat(1), null, null, 5, 5, 12, { allBoats: [1, 2, 3, 4, 5, 6].map((n) => boat(n)) });
  assert.strictEqual(f.length, 26);
  // 特徴量の統計（保存する形）も同じ次元
  assert.strictEqual(ctx._featureStats.mean.length, 26);
});
t('平均 ST: 0.17 が 0、0.1 秒で 1、±1 で打ち切り。値が無い・0 以下は 0', () => {
  const ctx = makeCtx();
  const v = (st) => ctx.getL2Features(boat(1, { racer_average_start_timing: st }), null, null, 5, 5, 12)[24];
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
});
t('平均 ST はほかの 25 個を動かさない', () => {
  const ctx = makeCtx();
  const all = [1, 2, 3, 4, 5, 6].map((n) => boat(n));
  const a = Array.from(ctx.getL2Features(boat(3, { racer_average_start_timing: 0.12 }), PREVIEW().boats[3], PREVIEW().weather, 0, 0, 12, { allBoats: all }));
  const b = Array.from(ctx.getL2Features(boat(3, { racer_average_start_timing: 0.21 }), PREVIEW().boats[3], PREVIEW().weather, 0, 0, 12, { allBoats: all }));
  assert.notStrictEqual(a[24], b[24]);
  a[24] = b[24] = 0;
  assert.deepStrictEqual(a, b);
});
t('風の表: 採点 (L1) と同じ表・同じ読み方。ln(その風の時の 1 着率 ÷ 場の平均) をそのまま入れる', () => {
  const ctx = makeCtx();
  const T = ctx.L1_TEMPERATURE;
  const v = (sid, weather, course) => ctx.getL2Features(boat(course), { racer_boat_number: course, racer_course_number: course }, weather, 5, 5, sid)[25];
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
  const f = ctx.getL2Features(boat(1), { racer_boat_number: 1, racer_course_number: 4 }, { wind_speed: 5, wind_direction: 13 }, 5, 5, 12);
  assert.strictEqual(f[25], ctx.WIND_SCORE_TABLE[12][bi][3] / 100);
});
t('風の表が読めない時（関数が無い）は 0（例外にしない）', () => {
  const ctx = makeCtx();
  const save = ctx.windLogRatio;
  ctx.windLogRatio = undefined;
  assert.strictEqual(ctx.getL2Features(boat(1), null, { wind_speed: 5, wind_direction: 13 }, 5, 5, 12)[25], 0);
  ctx.windLogRatio = save;
});

console.log('[最初の重み = 当てはめた値]');
t('配った重み（26 個）', () => {
  const ctx = makeCtx();
  assert.deepStrictEqual(Array.from(ctx.L2_INIT_WEIGHTS), SHIPPED);
  // 入れたばかりの端末（保存なし）は、この重みで始まる
  assert.deepStrictEqual(Array.from(ctx.l2weights), SHIPPED);
  assert.strictEqual(ctx.l2trainStep, 0);
});
t('向きの確かめ: 勝率・モーター・選手のコース別 1 着率・平均 ST は正、展示タイムの順位・級・年齢は負', () => {
  const w = makeCtx().L2_INIT_WEIGHTS;
  const at = (n) => w[NAMES.indexOf(n)];
  ['natWinPct', 'motorRate', 'racerCWR', 'formScore', 'recentWinRate', 'avgStAdv', 'localTop2Pct', 'windTable'].forEach((n) => assert.ok(at(n) > 0, n + ' ' + at(n)));
  // 風の表の重みは 1 未満（表の比のおよそ半分。展示や波の特徴量と重なる分がある）
  assert.ok(at('windTable') < 1);
  ['etRankNorm', 'classNorm', 'ageNorm', 'stRankNorm', 'motorFieldRank'].forEach((n) => assert.ok(at(n) < 0, n + ' ' + at(n)));
  // 値が届かない・レース内で同じ・端末ごとの値の 3 つは 0
  ['tidePhaseCourse', 'pairwiseH2H', 'classFieldSpread'].forEach((n) => assert.strictEqual(at(n), 0, n));
});
t('この重みだけの L2 は、1 コースを見すぎない（同じ力の 6 艇で、コースの事前分布に近い）', () => {
  // 手で置いた以前の重み（racerCWR 4.0・stadCWR 3.5）は、選手 DB が入ると 1 コースに 0.87 を付けていた
  const ctx = makeCtx();
  ctx.console = QUIET;
  const rate = { 1: 0.55, 2: 0.14, 3: 0.12, 4: 0.11, 5: 0.06, 6: 0.02 };
  const f6 = [1, 2, 3, 4, 5, 6].map((c) => {
    const v = new Array(DIM).fill(0);
    v[0] = 0.55; v[1] = 0.33; v[2] = 1; v[3] = c / 6; v[4] = 0.5; v[6] = rate[c]; v[7] = 1; v[11] = rate[c]; v[13] = 0.33; v[15] = 0.6; v[22] = 0.5;
    return v;
  });
  const p = Array.from(ctx.l2Predict(f6));
  near(p.reduce((a, b) => a + b, 0), 1, '合計', 1e-9);
  assert.ok(p[0] > 0.5 && p[0] < 0.62, '1 コース ' + p[0]);
  for (let i = 1; i < 6; i++) assert.ok(p[i] < p[i - 1], 'コース順 ' + p.map((x) => x.toFixed(3)).join(' '));
});
t('worker の写しも同じ重み・同じ混ぜ方の割合', () => {
  const w = fs.readFileSync(path.join(ROOT, 'assets', 'worker_predictor.js'), 'utf8');
  assert.ok(w.includes('var L2_INIT_WEIGHTS=[' + SHIPPED.join(',') + '];'), 'worker の L2_INIT_WEIGHTS');
  assert.ok(/^var FEATURE_DIM = 26;/m.test(w));
  assert.ok(/^var MODEL_VERSION = 4;/m.test(w));
  assert.ok(/var L1_BLEND_WEIGHT = 0\.05;/.test(w), 'worker の L1_BLEND_WEIGHT');
  assert.strictEqual(makeCtx().L1_BLEND_WEIGHT, 0.05);
});

console.log('[L1 と L2 の混ぜ方]');
t('blendL1L2 = 0.05 × L1 + 0.95 × L2', () => {
  const ctx = makeCtx();
  const out = Array.from(ctx.blendL1L2([0.6, 0.3, 0.1], [0.2, 0.3, 0.5]));
  near(out[0], 0.05 * 0.6 + 0.95 * 0.2); near(out[1], 0.3); near(out[2], 0.05 * 0.1 + 0.95 * 0.5);
});
for (const fn of ['predictRace', 'predictRaceProgram']) {
  t(fn + ': 最終の確率 = 正規化((0.05 × L1 + 0.95 × L2) × F/L の乗数)', () => {
    const ctx = makeCtx();
    seed(ctx, { 2: { racer_flying_count: 1 }, 5: { racer_late_count: 1 } }, fn === 'predictRace');
    const r = spy(ctx, fn);
    assert.strictEqual(r.scores.length, 6); assert.strictEqual(r.l2.length, 6);
    const want = expectedFinal(ctx, r, 0.05);
    r.out.marks.forEach((m) => near(m.prob, want.by[m.boat], fn + ' ' + m.boat + ' 号艇', 1e-9));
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
t('predictRaceProgram: L2 の特徴量に、レース内の相対の値（モーターの順位）が入る', () => {
  const ctx = makeCtx();
  const boats = seed(ctx, null, false);
  const r = spy(ctx, 'predictRaceProgram');
  assert.strictEqual(r.feats.length, 6);
  r.feats.forEach((a) => { assert.ok(a[6] && Array.isArray(a[6].allBoats) && a[6].allBoats.length === 6, 'extras が無い'); });
  // motorFieldRank（index 22）: モーター 2 連率の順位 / 6。1 号艇 41% = 1 位、6 号艇 28% = 6 位
  const f = boats.map((b) => ctx.getL2Features(b, null, null, 5, 5, 12, { allBoats: boats }));
  near(f[0][22], 1 / 6); near(f[5][22], 1);
  // 予想 (predictRace) を展示なしで出した時と、L2 に渡す特徴量が同じ
  const r2 = spy(ctx, 'predictRace');
  const feat = (rr) => rr.feats.map((a) => Array.from(ctx.getL2Features.apply(null, a)));
  assert.deepStrictEqual(feat(r), feat(r2));
});
t('平均 ST を速くした艇の確率が上がる（予想・番組表だけの予想）', () => {
  for (const fn of ['predictRace', 'predictRaceProgram']) {
    const p4 = (st) => {
      const ctx = makeCtx();
      seed(ctx, { 4: { racer_average_start_timing: st } }, fn === 'predictRace');
      return ctx[fn](12, 5).marks.find((m) => m.boat === 4).prob;
    };
    const slow = p4(0.22), mid = p4(0.17), fast = p4(0.12), none = p4(null);
    assert.ok(fast > mid && mid > slow, fn + ' ' + [slow, mid, fast].join(' '));
    near(none, mid, fn + ': 値が無い時は平均 (0.17) と同じ', 1e-12);
    // 大きさ: 0.1 秒の差 = logit 0.59 × 0.95 に近い（L1 は平均 ST を見ないので、L2 の分だけ動く）
    assert.ok(fast / slow > 1.5 && fast / slow < 2.0, fn + ' 比 ' + fast / slow);
  }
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

console.log('[端末の学習の速さ]');
t('学習率 = 0.0024 / (1 + 学習回数 / 100000)。1 回の学習で動く量が式どおり', () => {
  for (const step of [0, 100000, 400000]) {
    const ctx = makeCtx();
    ctx.console = QUIET;
    assert.strictEqual(ctx.L2_LR0, 0.0024); assert.strictEqual(ctx.L2_LR_TAU, 100000);
    const w0 = SHIPPED.slice();
    ctx.l2weights = w0.slice(); ctx.l2trainStep = step;
    const boats = [1, 2, 3, 4, 5, 6].map((n) => boat(n));
    const f6 = boats.map((b, i) => Array.from(ctx.getL2Features(b, PREVIEW().boats[i + 1], PREVIEW().weather, i, i, 12, { allBoats: boats })));
    const p = Array.from(ctx.l2Predict(f6));
    const lr = 0.0024 / (1 + step / 100000);
    const want = w0.slice();
    for (let b = 0; b < 6; b++) for (let i = 0; i < DIM; i++) want[i] -= lr * ((p[b] - (b === 2 ? 1 : 0)) * f6[b][i] + 1e-4 * want[i]);
    ctx.l2Update(f6, 2);
    Array.from(ctx.l2weights).forEach((v, i) => near(v, want[i], 'step ' + step + ' 重み ' + NAMES[i], 1e-12));
    assert.strictEqual(ctx.l2trainStep, step + 1);
    // 動く量は小さい（1 レースで 0.003 未満）。以前の学習率 0.05 なら 0.02 を超える
    const moved = Math.max.apply(null, Array.from(ctx.l2weights).map((v, i) => Math.abs(v - w0[i])));
    assert.ok(moved > 0 && moved < 0.003, 'step ' + step + ' 最大の動き ' + moved);
  }
});

console.log('[保存の移行 v7]');
const CALIB_KEYS = ['boatrace_platt', 'boatrace_platt_perstadium', 'boatrace_isotonic', 'boatrace_calib_method'];
const MODEL_KEYS = ['boatrace_weights', 'boatrace_trainstep', 'boatrace_featurestats'];
const KEEP = {
  boatrace_history: '[{"date":"20261129","stadium":12,"race":5}]', boatrace_settings: '{"betCount3":4,"kpiMode":"off"}', boatrace_fav_racers: '[4444]',
  boatrace_learned: '{"20261129_12_5":1}', boatrace_pairwiseDB: '{"4001-4002":{"races":6,"head2head":{"4001":4}}}', boatrace_push: '{"on":true}',
};
t('v6 の端末: 重み・学習回数・特徴量の統計・校正を消す。履歴・設定・お気に入り・学習済みの控えは残す', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx.CURRENT_SCHEMA, 7);
  CALIB_KEYS.concat(MODEL_KEYS).forEach((k) => ctx.localStorage.setItem(k, '[1,2,3]'));
  Object.keys(KEEP).forEach((k) => ctx.localStorage.setItem(k, KEEP[k]));
  ctx.localStorage.setItem('boatrace_schema_version', '6');
  ctx._runMigrations();
  CALIB_KEYS.concat(MODEL_KEYS).forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), null, k));
  Object.keys(KEEP).forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), KEEP[k], k));
  assert.strictEqual(ctx.localStorage.getItem('boatrace_schema_version'), '7');
});
t('もっと古い端末 (v3) も v7 まで進み、同じく消える', () => {
  const ctx = makeCtx();
  MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => ctx.localStorage.setItem(k, '[1,2,3]'));
  ctx.localStorage.setItem('boatrace_schema_version', '3');
  ctx._runMigrations();
  MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), null, k));
  assert.strictEqual(ctx.localStorage.getItem('boatrace_schema_version'), '7');
});
t('v7 の端末では、もう消さない（端末で学習した重みを、起動のたびに消さない）', () => {
  const ctx = makeCtx();
  MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => ctx.localStorage.setItem(k, '[1,2,3]'));
  ctx.localStorage.setItem('boatrace_schema_version', '7');
  ctx._runMigrations();
  MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), '[1,2,3]', k));
});
t('1 つ消せなくても、残りは消す', () => {
  const ctx = makeCtx();
  MODEL_KEYS.concat(CALIB_KEYS).forEach((k) => ctx.localStorage.setItem(k, '[1,2,3]'));
  ctx.localStorage.setItem('boatrace_schema_version', '6');
  const orig = ctx.localStorage.removeItem;
  ctx.localStorage.removeItem = (k) => { if (k === 'boatrace_weights' || k === 'boatrace_platt') throw new Error('quota'); orig(k); };
  ctx._runMigrations();
  ctx.localStorage.removeItem = orig;
  ['boatrace_trainstep', 'boatrace_featurestats', 'boatrace_isotonic', 'boatrace_calib_method', 'boatrace_platt_perstadium'].forEach((k) => assert.strictEqual(ctx.localStorage.getItem(k), null, k));
});
t('保存の検査: 24 個の重み・24 個の統計は読まない（26 個は読む）', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx._validateLS('boatrace_weights', new Array(24).fill(0.1)), null);
  assert.strictEqual(ctx._validateLS('boatrace_weights', new Array(25).fill(0.1)), null);
  assert.ok(Array.isArray(ctx._validateLS('boatrace_weights', new Array(26).fill(0.1))));
  const st = (n) => ({ mean: new Array(n).fill(0), m2: new Array(n).fill(1), n: 10 });
  assert.strictEqual(ctx._validateLS('boatrace_featurestats', st(24)), null);
  assert.ok(ctx._validateLS('boatrace_featurestats', st(26)));
});
t('校正の当てはめには、直す前の予想 (model_v 3 以下) を使わない', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx.MODEL_VERSION, 4);
  const mk = (v) => ({ model_v: v, actual: [1, 2, 3], raw_probs: [1, 2, 3, 4, 5, 6].map((b) => ({ boat: b, prob: b === 1 ? 0.5 : 0.1 })) });
  const n = Math.max(ctx.TUNING.PREDICTION.PLATT_MIN_SAMPLES, 50);
  assert.ok(ctx._extractPlattPairs(Array.from({ length: n }, () => mk(4))).length > 0, '今の版の予想が使われない');
  assert.strictEqual(ctx._extractPlattPairs(Array.from({ length: n }, () => mk(3))).length, 0, 'model_v = 3 を使った');
  assert.strictEqual(ctx._predFields({ marks: [{ boat: 1, prob: 0.5, probRaw: 0.5 }], trifecta: [], exacta: [] }).model_v, 4);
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
  r = await run({ schema: 'br_gbdt_v1', feature_dim: 26 });
  assert.strictEqual(r.out, null); assert.deepStrictEqual(r.warns, []);
  // 木があって、特徴量の数が違う → 警告して使わない
  r = await run({ schema: 'br_gbdt_v1', feature_dim: 24, trees: [{}], n_train: 5000 });
  assert.strictEqual(r.out, null); assert.strictEqual(r.model, null);
  assert.strictEqual(r.warns.length, 1); assert.ok(/feature_dim mismatch/.test(r.warns[0]), r.warns[0]);
  // 木があって、特徴量の数が合う → 使う
  const good = { schema: 'br_gbdt_v1', feature_dim: 26, trees: [{}], n_train: 5000 };
  r = await run(good);
  assert.strictEqual(r.out, good); assert.strictEqual(r.model, good); assert.deepStrictEqual(r.warns, []);
  // 形式が違う・取れない
  assert.strictEqual((await run({ schema: 'x', feature_dim: 26, trees: [{}] })).out, null);
  assert.strictEqual((await run(good, false)).out, null);
});

console.log('[学習の前に worker へ状態を送る]');
function learnInputs(ctx) {
  const boats = seed(ctx);
  ctx.resultData = { 12: { 5: { isFinished: true, race_date: '2026-11-30', results: [3, 1, 2, 4, 5, 6].map((b, i) => ({ place: i + 1, racer_boat_number: b, racer_number: 4000 + b })) } } };
  ctx.l2learnedKeys = {};
  ctx.globalThis._dbAppliedKeys = {};
  ctx._yieldToMain = async () => {};
  return boats;
}
function fakeWorker(ctx, reply) {
  const posted = [];
  ctx._getAppWorker = () => ({
    postMessage(msg) {
      posted.push(msg);
      if (msg.type === 'batch_learn' && reply !== false) {
        const cb = ctx._appWorkerCallbacks.get(msg.reqId);
        ctx._appWorkerCallbacks.delete(msg.reqId);
        cb({ type: 'batch_learn_done', reqId: msg.reqId, result: reply || { l2weights: msg.input.state.l2weights, featureStats: msg.input.state.featureStats, trainStep: msg.input.state.trainStep + 1, learnedKeys: { '20261130_12_5': 1 }, learnedThisCall: 1 } });
      }
    },
  });
  return posted;
}
t('worker で学習する時は、先に sync_state（選手 DB・場 DB・対戦成績）を送ってから batch_learn', async () => {
  const ctx = makeCtx();
  learnInputs(ctx);
  ctx.racerDB = { 4001: { courseStats: { 1: { races: 40, win: 22, top2: 30, top3: 34 } }, recentResults: [1, 2, 1, 3, 1] } };
  ctx.stadiumDB = { 12: { courseWinRate: { 1: { races: 500, win: 300 } } } };
  ctx.pairwiseDB = { '4001-4002': { races: 6, head2head: { 4001: 5 } } };
  const posted = fakeWorker(ctx);
  await ctx.learnFromResults();
  assert.deepStrictEqual(posted.map((m) => m.type), ['sync_state', 'batch_learn']);
  const st = posted[0].state;
  assert.strictEqual(st.racerDB, ctx.racerDB, 'racerDB');
  assert.strictEqual(st.stadiumDB, ctx.stadiumDB, 'stadiumDB');
  assert.strictEqual(st.pairwiseDB, ctx.pairwiseDB, 'pairwiseDB');
  assert.strictEqual(ctx.l2trainStep, 1, 'worker の結果が main に入っていない');
  assert.deepStrictEqual(Object.keys(ctx.l2learnedKeys), ['20261130_12_5']);
});
t('新しく学習するレースが無ければ、worker に何も送らない', async () => {
  for (const why of ['結果なし', '学習済み', 'DB に反映済み', '未確定', '着順が空', '着順の欄なし', '番組表なし']) {
    const ctx = makeCtx();
    learnInputs(ctx);
    if (why === '結果なし') ctx.resultData = {};
    if (why === '学習済み') ctx.l2learnedKeys = { '20261130_12_5': 1 };
    if (why === 'DB に反映済み') ctx.globalThis._dbAppliedKeys = { '20261130_12_5': 1 };
    if (why === '未確定') ctx.resultData[12][5].isFinished = false;
    if (why === '着順が空') ctx.resultData[12][5].results = [];
    if (why === '着順の欄なし') delete ctx.resultData[12][5].results;
    if (why === '番組表なし') ctx.programData = { 12: {} };
    const posted = fakeWorker(ctx);
    const before = Array.from(ctx.l2weights);
    await ctx.learnFromResults();
    assert.strictEqual(posted.length, 0, why + ': ' + posted.map((m) => m.type).join(','));
    assert.deepStrictEqual(Array.from(ctx.l2weights), before, why);
    assert.strictEqual(ctx.l2trainStep, 0, why);
  }
});
t('worker が無い時（main で学習）も、新しいレースが無ければ何もしない / あれば 1 回学習する', async () => {
  const ctx = makeCtx();
  learnInputs(ctx);
  ctx._getAppWorker = () => null;
  let n = 0; const o = ctx.l2Update; ctx.l2Update = function () { n++; return o.apply(null, arguments); };
  await ctx.learnFromResults();
  assert.strictEqual(n, 1); assert.strictEqual(ctx.l2trainStep, 1);
  await ctx.learnFromResults();
  assert.strictEqual(n, 1, '同じレースを 2 回学習した');
});
t('worker が答えを返さない（失敗）時は、main で学習する', async () => {
  const ctx = makeCtx();
  learnInputs(ctx);
  const posted = fakeWorker(ctx, false);
  const p = ctx.learnFromResults();
  // 失敗の返事（result なし）
  const msg = posted.find((m) => m.type === 'batch_learn');
  const cb = ctx._appWorkerCallbacks.get(msg.reqId); ctx._appWorkerCallbacks.delete(msg.reqId);
  cb({ type: 'error', reqId: msg.reqId, error: 'x' });
  await p;
  assert.strictEqual(ctx.l2trainStep, 1, 'main で学習していない');
});
t('学習のキーの日付は、番組表の race_date（無ければ今日）', async () => {
  const ctx = makeCtx();
  learnInputs(ctx);
  ctx._getAppWorker = () => null;
  ctx.programData[12][5].race_date = '2026-11-28';
  await ctx.learnFromResults();
  assert.deepStrictEqual(Object.keys(ctx.l2learnedKeys), ['20261128_12_5']);
  const c2 = makeCtx();
  learnInputs(c2);
  c2._getAppWorker = () => null;
  delete c2.programData[12][5].race_date;
  await c2.learnFromResults();
  assert.deepStrictEqual(Object.keys(c2.l2learnedKeys), [c2.jstYmd(0) + '_12_5']);
});

console.log('[対戦成績の学習は、L2 の学習の後]');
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
t('対戦成績を先に学習すると、L2 の学習の特徴量にそのレースの着順が入る（順番を守る理由）', async () => {
  // 同じ 6 人が 5 回対戦した記録がある状態から、今日のレースを学習する
  const run = async (pairwiseFirst) => {
    const ctx = makeCtx();
    const boats = learnInputs(ctx);
    ctx._getAppWorker = () => null;
    ctx.saveDB = () => {};
    const ids = boats.map((b) => b.racer_number);
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) ctx.pairwiseDB[ids[i] + '-' + ids[j]] = { races: 4, head2head: { [ids[i]]: 2, [ids[j]]: 2 } };
    const seen = [];
    const o = ctx.l2Update; ctx.l2Update = function (f6, w) { seen.push(f6.map((f) => f[20])); return o(f6, w); };
    if (pairwiseFirst) ctx.learnSeriesAndPairwiseFromResults(ctx.resultData);
    await ctx.learnFromResults();
    if (!pairwiseFirst) ctx.learnSeriesAndPairwiseFromResults(ctx.resultData);
    return seen[0];
  };
  const after = await run(false), before = await run(true);
  assert.deepStrictEqual(after, [0, 0, 0, 0, 0, 0], '正しい順番: 五分の対戦成績 = 0');
  // 先に数えると、勝った 3 号艇（配列の 3 番目）が正、最下位の 6 号艇が負になる
  assert.ok(before[2] > 0 && before[5] < 0, '先に数えた時 ' + before.join(' '));
});

(async () => {
  for (const fn of pending) await fn();
  console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
  process.exit(fail ? 1 : 0);
})();
