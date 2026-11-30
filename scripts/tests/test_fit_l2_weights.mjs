/**
 * scripts/fit_l2_weights.mjs（学習の層 L2 の最初の重みを当てはめる道具。2026-11-30）
 *
 *   - 当てはめ（条件付きロジット）: 手で解ける例と一致する / 作ったデータから元の重みが戻る / 正則化 / レース内で差が付かない項目
 *   - 特徴量を作る時の入力が、本番と同じ作り方になっている（期別成績の写し方・場のコース別 1 着率・直近の着順）
 *   - その日の結果を、その日の特徴量に混ぜない / 期別成績は「使い始める日」から
 *   - 記録からの集計 (eval)
 *
 *   node scripts/tests/test_fit_l2_weights.mjs
 */

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', '..');
const require = createRequire(import.meta.url);
const { makeCtx } = require('./_vm_harness.js');
const tool = await import('../fit_l2_weights.mjs');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', e && e.message); fail++; }
}
const near = (a, b, msg, eps) => assert.ok(Math.abs(a - b) < (eps || 1e-9), (msg || '') + ' got ' + a + ' / want ' + b);
const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };

// 乱数（種を決める。テストのたびに同じ列）
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

console.log('[定数はアプリと同じ]');
const app = makeCtx();
t('コースの事前分布と、正則化の強さ（L2_LAMBDA × 6 艇）', () => {
  [1, 2, 3, 4, 5, 6].forEach((c, i) => assert.strictEqual(tool.COURSE_WIN_RATE[i], app.COURSE_WIN_RATE[c], 'コース ' + c));
  tool.COURSE_WIN_RATE.forEach((v, i) => near(Math.log(v), app.COURSE_LOG_PRIOR[i], 'log prior ' + i, 1e-12));
  near(tool.L2_REG, app.L2_LAMBDA * 6, 'L2_REG', 1e-15);
});

console.log('[連立方程式]');
t('solve: 3 元の例 / 行の入れ替えが要る例 / 特異なら例外', () => {
  const x = tool.solve([[2, 1, -1], [-3, -1, 2], [-2, 1, 2]], [8, -11, -3]);
  near(x[0], 2); near(x[1], 3); near(x[2], -1);
  const y = tool.solve([[0, 1], [1, 0]], [3, 5]);   // 対角が 0（ピボットの入れ替えが要る）
  near(y[0], 5); near(y[1], 3);
  assert.throws(() => tool.solve([[1, 2], [2, 4]], [1, 2]), /特異/);
  // 引数を書き換えない
  const A = [[4, 1], [1, 3]], b = [1, 2];
  tool.solve(A, b);
  assert.deepStrictEqual(A, [[4, 1], [1, 3]]); assert.deepStrictEqual(b, [1, 2]);
});

console.log('[当てはめ: 手で解ける例]');
// 2 艇・特徴量 1 つ（x = +1 / −1）・オフセット 0。A が n 回中 k 回勝つ → p = e^b / (e^b + e^-b) = k/n → b = ½ ln(k / (n − k))
function twoBoat(k, n, offA) {
  return Array.from({ length: n }, (_, i) => ({ x: [[1], [-1]], off: [offA || 0, 0], win: i < k ? 0 : 1 }));
}
t('正則化なし: b = ½ ln(k / (n − k))、標準誤差 = 1 / √(n × 4p(1 − p))', () => {
  for (const [k, n] of [[70, 100], [20, 80], [50, 100]]) {
    const r = tool.fitConditionalLogit(twoBoat(k, n), { l2: 0 });
    const want = 0.5 * Math.log(k / (n - k));
    near(r.beta[0], want, 'k=' + k, 1e-8);
    const p = k / n;
    near(r.se[0], 1 / Math.sqrt(n * 4 * p * (1 - p)), 'se k=' + k, 1e-6);
    near(r.logLoss, -(p * Math.log(p) + (1 - p) * Math.log(1 - p)), 'logLoss k=' + k, 1e-9);
  }
});
t('オフセットで説明が付く分は、重みに乗らない', () => {
  // A の対数オッズが ln(0.7/0.3) のオフセット。A が 70% 勝つ → 重みは 0
  const r = tool.fitConditionalLogit(twoBoat(70, 100, Math.log(0.7 / 0.3)), { l2: 0 });
  near(r.beta[0], 0, 'beta', 1e-8);
  // オフセットが無ければ、その分が重みに出る
  assert.ok(tool.fitConditionalLogit(twoBoat(70, 100), { l2: 0 }).beta[0] > 0.4);
});
t('正則化を強くすると、重みは 0 に寄る（既定の強さは 6e-4）', () => {
  const b0 = tool.fitConditionalLogit(twoBoat(90, 100), { l2: 0 }).beta[0];
  const bd = tool.fitConditionalLogit(twoBoat(90, 100)).beta[0];
  const b1 = tool.fitConditionalLogit(twoBoat(90, 100), { l2: 0.5 }).beta[0];
  assert.ok(b0 > bd && bd > b1 && b1 > 0, [b0, bd, b1].join(' '));
  assert.ok(b0 - bd < 0.01, '既定の正則化で動く量 ' + (b0 - bd));
  // 既定値は l2 = 6e-4 を渡した時と同じ
  near(bd, tool.fitConditionalLogit(twoBoat(90, 100), { l2: 6e-4 }).beta[0], '既定', 1e-12);
  // 正則化つきの最小の条件（勾配 = 0）: 2 × (σ(2b) − k/n) + λ b = 0
  for (const l2 of [6e-4, 0.05, 0.5]) {
    const b = tool.fitConditionalLogit(twoBoat(90, 100), { l2 }).beta[0];
    near(2 * (1 / (1 + Math.exp(-2 * b)) - 0.9) + l2 * b, 0, '勾配 λ=' + l2, 1e-9);
  }
});
t('logLoss: オフセットを足した確率で測る', () => {
  const races = twoBoat(70, 100, Math.log(0.7 / 0.3));
  near(tool.logLoss(races, [0]), -(0.7 * Math.log(0.7) + 0.3 * Math.log(0.3)), 'オフセットだけ', 1e-12);
  near(tool.logLoss(twoBoat(70, 100), [0]), Math.log(2), 'オフセットなし・重み 0 = 五分', 1e-12);
});
t('レースが無ければ例外', () => {
  assert.throws(() => tool.fitConditionalLogit([]), /レースが無い/);
});

console.log('[当てはめ: 作ったデータから元の重みが戻る]');
const TRUE = [1.2, -0.7, 0.4];
function synth(nRaces, seed) {
  const r = rng(seed);
  const out = [];
  for (let i = 0; i < nRaces; i++) {
    const x = [], off = [];
    for (let b = 0; b < 6; b++) {
      x.push([r() * 2 - 1, r() * 2 - 1, r() < 0.5 ? 1 : 0, 0.7]);   // 4 つ目は、レース内で全艇同じ値
      off.push(Math.log(tool.COURSE_WIN_RATE[b]));
    }
    const p = tool.softmax(x.map((xi, b) => off[b] + TRUE[0] * xi[0] + TRUE[1] * xi[1] + TRUE[2] * xi[2]));
    let u = r(), win = 5;
    for (let b = 0; b < 6; b++) { u -= p[b]; if (u <= 0) { win = b; break; } }
    out.push({ x, off, win });
  }
  return out;
}
const SYN = synth(4000, 20261130);
const FIT = tool.fitConditionalLogit(SYN);
t('元の重み [1.2, −0.7, 0.4] が、標準誤差の 4 倍以内に戻る', () => {
  TRUE.forEach((b, k) => {
    assert.ok(Math.abs(FIT.beta[k] - b) < 4 * FIT.se[k], k + ': ' + FIT.beta[k] + ' ± ' + FIT.se[k]);
    assert.ok(FIT.se[k] > 0.01 && FIT.se[k] < 0.1, 'se ' + FIT.se[k]);
  });
  assert.ok(FIT.iterations >= 2 && FIT.iterations < 30, '反復 ' + FIT.iterations);
});
t('当てはめた重みの logloss は、重みなし（オフセットだけ）より良く、元の重みと同じくらい', () => {
  const none = tool.logLoss(SYN, [0, 0, 0, 0]), truth = tool.logLoss(SYN, TRUE.concat([0]));
  assert.ok(FIT.logLoss < none - 0.05, FIT.logLoss + ' / ' + none);
  assert.ok(FIT.logLoss <= truth + 1e-9, '当てはめ ' + FIT.logLoss + ' / 元の重み ' + truth);
  near(tool.logLoss(SYN, FIT.beta), FIT.logLoss, 'logLoss', 1e-12);
});
t('レース内で差が付かない項目: 見つけて、重みは 0', () => {
  assert.deepStrictEqual(tool.constantWithinRace(SYN), [3]);
  near(FIT.beta[3], 0, '4 つ目の重み', 1e-9);
  assert.deepStrictEqual(tool.roundWeights([1.2345, -0.005, 0.449, 9.9], [3]), [1.23, 0, 0.45, 0]);
  // 1 レースでも差が付けば「差が付く項目」
  const one = JSON.parse(JSON.stringify(SYN.slice(0, 50)));
  one[7].x[2][3] = 0.9;
  assert.deepStrictEqual(tool.constantWithinRace(one), []);
});
t('検証用に別の種で作ったデータでも、当てはめた重みは重みなしより良い', () => {
  const other = synth(1500, 7);
  assert.ok(tool.logLoss(other, FIT.beta) < tool.logLoss(other, [0, 0, 0, 0]) - 0.05);
});

console.log('[記録 1 行 → 当てはめの入力]');
t('toRace: オフセットは特徴量 index 3（コース / 6）から。範囲の外は並び順。勝った艇が居なければ null', () => {
  // 記録の特徴量は小数 4 桁に丸めてある（5/6 = 0.8333 → × 6 = 4.9998。切り捨てでなく四捨五入で戻す）
  const f = (c) => { const v = new Array(26).fill(0); v[3] = Math.round((c / 6) * 1e4) / 1e4; return v; };
  const row = { d: '20261001', b: [1, 2, 3, 4, 5, 6], win: 3, f: [f(2), f(1), f(3), f(0), f(5), f(9)] };
  const r = tool.toRace(row);
  assert.strictEqual(r.win, 2);
  [2, 1, 3, 4, 5, 6].forEach((c, i) => near(r.off[i], Math.log(tool.COURSE_WIN_RATE[c - 1]), '艇 ' + (i + 1), 1e-12));
  const all6 = tool.toRace({ d: '20261001', b: [1, 2, 3, 4, 5, 6], win: 1, f: [1, 2, 3, 4, 5, 6].map(f) });
  [1, 2, 3, 4, 5, 6].forEach((c, i) => near(all6.off[i], Math.log(tool.COURSE_WIN_RATE[c - 1]), 'コース ' + c, 1e-12));
  assert.strictEqual(tool.toRace(Object.assign({}, row, { win: 7 })), null);
  // アプリの l2Predict と同じ確率になる（同じオフセットの決め方）
  const w = new Array(26).fill(0);
  app.l2weights = w;
  const want = Array.from(app.l2Predict(row.f));
  tool.softmax(r.off).forEach((p, i) => near(p, want[i], 'l2Predict と同じ ' + i, 1e-12));
});

console.log('[特徴量を作る時の入力: 本番と同じ作り方]');
t('期別成績の写し方は、アプリの起動時の読み込みと同じ', () => {
  const db = {};
  tool.mergeHandbook(db, { 4444: { name: 'A', classNum: 2, courseStats: { 1: { entries: 19, wins: 5, top2Rate: 57.8, avgST: 0.15 }, 6: { entries: 0 } } }, 5555: { name: 'B', classNum: 4 } }, '20260716');
  assert.deepStrictEqual(db[4444].courseStats[1], { races: 19, win: 5, top2: 11, top3: 14, avgST: 0.15 });
  assert.deepStrictEqual(db[4444].courseStats[6], { races: 0, win: 0, top2: 0, top3: 0, avgST: 0 });
  assert.strictEqual(db[4444].classNum, 2); assert.strictEqual(db[4444].lastUpdated, '20260716');
  assert.deepStrictEqual(db[5555].recentResults, []);
  // 積んであった直近の着順は消さない / コース別成績は上書きする
  db[4444].recentResults = [1, 2, 3];
  tool.mergeHandbook(db, { 4444: { name: 'A', classNum: 1, courseStats: { 1: { entries: 30, wins: 15, top2Rate: 70 } } } }, '20261101');
  assert.deepStrictEqual(db[4444].recentResults, [1, 2, 3]);
  assert.deepStrictEqual(db[4444].courseStats[1], { races: 30, win: 15, top2: 21, top3: 27, avgST: 0 });
  // アプリが読む時の値（選手のコース別 1 着率）
  app.racerDB = db;
  near(app.getRacerCourseWinRate(4444, 1), 0.5, 'getRacerCourseWinRate');
  // アプリの読み込みの式が変わったら、ここも直す
  const src = fs.readFileSync(path.join(ROOT, 'assets', 'app.js'), 'utf8');
  assert.ok(src.includes('top2:Math.round((cs.entries||0)*(cs.top2Rate||0)/100),'), 'アプリの top2 の式が変わった');
  assert.ok(src.includes('top3:Math.round((cs.entries||0)*(cs.top2Rate||0)/100*1.3),'), 'アプリの top3 の式が変わった');
});
t('場のコース別 1 着率: 直前の日々の合計（aggregate_form.py・アプリの読み込みと同じ形）', () => {
  const day = (wins1) => ({ 12: { 1: [12, wins1], 2: [12, 12 - wins1], 3: [12, 0], 4: [12, 0], 5: [12, 0], 6: [12, 0] } });
  const db = {};
  tool.stadiumDbFromWindow(db, [day(7), day(5)]);
  // 出走 144 艇 ÷ 6 = 24 レース。1 コース 12/24 = 0.5
  assert.deepStrictEqual(db[12].courseWinRate[1], { races: 24, win: 12 });
  assert.deepStrictEqual(db[12].courseWinRate[3], { races: 24, win: 0 });
  app.stadiumDB = db;
  near(app.getStadiumCourseWinRate('12', 1), 0.5, 'getStadiumCourseWinRate');
  // 結果からの数え方: 進入コースが 1〜6 の艇だけ。1 着 = racer_place_number 1
  const by = tool.stadiumCountsOfDay([{ race_stadium_number: 3, boats: [
    { racer_course_number: 1, racer_place_number: 2 }, { racer_course_number: 2, racer_place_number: 1 }, { racer_course_number: null, racer_place_number: 16 },
    { racer_course_number: 0, racer_place_number: 1 }, { racer_course_number: 7, racer_place_number: 1 } ] }]);
  assert.deepStrictEqual(by, { 3: { 1: [1, 0], 2: [1, 1] } });
  // 何も無い日は、何も書かない
  const empty = {};
  tool.stadiumDbFromWindow(empty, []);
  assert.deepStrictEqual(empty, {});
});
t('直近の着順: 1〜6 着だけ・新しい 20 走', () => {
  const db = {};
  const res = (p) => [{ boats: [{ racer_number: 4444, racer_place_number: p }, { racer_number: 0, racer_place_number: 1 }, { racer_number: 5555, racer_place_number: 16 }] }];
  for (let i = 0; i < 25; i++) tool.pushRecentResults(db, res((i % 6) + 1));
  assert.strictEqual(db[4444].recentResults.length, tool.RECENT_KEEP);
  assert.strictEqual(tool.RECENT_KEEP, 20);
  assert.deepStrictEqual(db[4444].recentResults.slice(-3), [5, 6, 1]);   // i = 22, 23, 24
  assert.strictEqual(db[4444].recentResults[0], (5 % 6) + 1);            // i = 5 から残る
  assert.ok(!db[5555] || db[5555].recentResults.length === 0, '欠場 (16) を数えた');
  assert.ok(!db[0]);
  tool.pushRecentResults(db, [{ boats: [{ racer_number: 4444, racer_place_number: 7 }, { racer_number: 4444, racer_place_number: 0 }, { racer_number: 4444, racer_place_number: null }] }]);
  assert.strictEqual(db[4444].recentResults.length, 20);
  assert.deepStrictEqual(db[4444].recentResults.slice(-3), [5, 6, 1]);
});
t('日付の列: 月をまたぐ', () => {
  assert.deepStrictEqual(tool.datesInRange('20260929', '20261002'), ['20260929', '20260930', '20261001', '20261002']);
  assert.deepStrictEqual(tool.datesInRange('20261001', '20260930'), []);
});

console.log('[アプリの実物を過去日に流す (features)]');
// 4 日 × 4 レース（同じ 6 人が毎レース走る）。1〜3R の 1 着は、1・2・4 日目が 1 号艇、3 日目が 2 号艇。4R は 1 着が居ない
const DAYS = ['20260801', '20260802', '20260803', '20260804'];
function boat(n) {
  return {
    racer_boat_number: n, racer_number: 4000 + n, racer_class_number: [1, 2, 2, 3, 3, 4][n - 1],
    racer_national_top_1_percent: [7.1, 6.2, 5.8, 5.1, 4.6, 3.9][n - 1], racer_local_top_1_percent: 5.5, racer_local_top_2_percent: 35,
    racer_assigned_motor_top_2_percent: [41, 33, 36, 30, 38, 28][n - 1], racer_assigned_boat_top_2_percent: 33,
    racer_average_start_timing: [0.14, 0.16, 0.15, 0.17, 0.18, 0.19][n - 1], racer_flying_count: 0, racer_late_count: 0, racer_weight: 52, racer_age: 35,
  };
}
function buildUp() {
  const up = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-l2-'));
  for (const k of ['programs', 'previews', 'results']) fs.mkdirSync(path.join(up, k));
  DAYS.forEach((ymd, di) => {
    const iso = ymd.slice(0, 4) + '-' + ymd.slice(4, 6) + '-' + ymd.slice(6, 8);
    const programs = [], previews = [], results = [];
    for (let rno = 1; rno <= 4; rno++) {
      programs.push({ race_date: iso, race_stadium_number: 12, race_number: rno, race_closed_at: iso + ' 1' + rno + ':00:00', race_grade_number: 0, boats: [1, 2, 3, 4, 5, 6].map(boat) });
      previews.push({ race_date: iso, race_stadium_number: 12, race_number: rno, race_wind: 5, race_wind_direction_number: 13, race_wave: 3,
        boats: [1, 2, 3, 4, 5, 6].map((n) => ({ racer_boat_number: n, racer_course_number: n, racer_start_timing: 0.1 + n / 100, racer_exhibition_time: 6.7 + n / 100, racer_tilt_adjustment: 0 })) });
      const winner = di === 2 ? 2 : 1;
      const order = [winner].concat([1, 2, 3, 4, 5, 6].filter((b) => b !== winner));
      // 4R は、1 着が居ないレース（記録に入れない）
      results.push({ race_stadium_number: 12, race_number: rno, race_technique_number: 1,
        boats: order.map((b, i) => ({ racer_boat_number: b, racer_number: 4000 + b, racer_course_number: b, racer_place_number: rno === 4 ? i + 2 : i + 1 })),
        payouts: { trifecta: [{ combination: order.slice(0, 3).join('-'), payout: 1230 }] } });
    }
    fs.writeFileSync(path.join(up, 'programs', ymd + '.json'), JSON.stringify({ programs }));
    fs.writeFileSync(path.join(up, 'previews', ymd + '.json'), JSON.stringify({ previews }));
    fs.writeFileSync(path.join(up, 'results', ymd + '.json'), JSON.stringify({ results }));
  });
  return up;
}
const UP = buildUp();
const HB_A = { 4001: { name: 'A', classNum: 1, courseStats: { 1: { entries: 40, wins: 20, top2Rate: 70 } } } };   // 1 コース 50%
const HB_B = { 4001: { name: 'A', classNum: 1, courseStats: { 1: { entries: 40, wins: 32, top2Rate: 90 } } } };   // 1 コース 80%
const realConsole = globalThis.console;
function features(over) {
  globalThis.console = QUIET;
  try {
    return tool.runFeatures(Object.assign({ up: UP, handbooks: [['20260101', HB_A], ['20260803', HB_B]], from: '20260801', to: '20260804' }, over || {}));
  } finally {
    globalThis.console = realConsole;
  }
}
const RUN = features();
const IDX = Object.fromEntries(RUN.features.map((n, i) => [n, i]));
t('記録の形: 1 着が 1 艇のレースだけ・特徴量はアプリの次元・確率の合計は 1', () => {
  assert.strictEqual(RUN.days, 4);
  assert.strictEqual(RUN.races, 12, '4 日 × 3 レース（4R は 1 着なし）');
  assert.strictEqual(RUN.rows.length, 12);
  assert.strictEqual(RUN.features.length, app.FEATURE_DIM);
  assert.deepStrictEqual(RUN.features, Array.from(app.FEATURE_PIPELINE).map((f) => f.name));
  for (const r of RUN.rows) {
    assert.deepStrictEqual(r.b, [1, 2, 3, 4, 5, 6]);
    assert.strictEqual(r.f.length, 6); r.f.forEach((f) => assert.strictEqual(f.length, app.FEATURE_DIM));
    near(r.p.reduce((a, v) => a + v, 0), 1, '確率の合計', 1e-4);
    assert.deepStrictEqual(r.c, [1, 2, 3, 4, 5, 6]);
    assert.ok(r.b.includes(r.win));
    assert.strictEqual(r.ntri, 10); assert.strictEqual(r.tp, 1230);
    assert.strictEqual(r.top, r.b[r.p.indexOf(Math.max(...r.p))]);
  }
  assert.deepStrictEqual(RUN.rows.map((r) => r.win), [1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1]);
  assert.deepStrictEqual(RUN.rows.map((r) => r.d + '-' + r.r).slice(0, 4), ['20260801-1', '20260801-2', '20260801-3', '20260802-1']);
});
t('その日の結果を、その日の特徴量に混ぜない（直近の着順は、前の日までの分）', () => {
  const rw = (row, boatIdx) => row.f[boatIdx][IDX.recentWinRate];
  // 1 日目・2 日目: 直近の着順は 0〜3 走（5 走に満たない）→ 0
  RUN.rows.slice(0, 6).forEach((r) => assert.strictEqual(rw(r, 0), 0, r.d + '-' + r.r));
  // 3 日目: 前の 2 日の 8 走（4001 は 1〜3R が 1 着・4R が 2 着 → 6/8 = 0.75、4002 は 2 着と 3 着 → 0）。
  //   3 日目の中では変わらない（3 日目は 4002 が勝つが、その着順は 3 日目の特徴量に入らない）
  RUN.rows.slice(6, 9).forEach((r) => { assert.strictEqual(rw(r, 0), 0.75, r.d + '-' + r.r); assert.strictEqual(rw(r, 1), 0, r.d + '-' + r.r + ' 2 号艇'); });
  // 4 日目: 新しい 10 走（1 日目の後ろ 2 走 [1, 2]・2 日目 [1, 1, 1, 2]・3 日目 [2, 2, 2, 3]）→ 4001 は 4/10。
  //   4002 は 3 日目に 3 勝 → 3/10。4 日目の着順（4001 が 3 勝）は入らない
  RUN.rows.slice(9).forEach((r) => { assert.strictEqual(rw(r, 0), 0.4, r.d + '-' + r.r); assert.strictEqual(rw(r, 1), 0.3, r.d + '-' + r.r + ' 2 号艇'); });
});
t('場のコース別 1 着率も、前の日までの結果から（1 日目は表の値のまま）', () => {
  const sc = (row) => row.f[0][IDX.stadCWR];
  near(sc(RUN.rows[0]), 0.55, '1 日目（結果なし = 全国の表）', 1e-4);
  // 2・3 日目: 前の日までが 4・8 レース。アプリは 10 レース以上で使うので、まだ表の値
  near(sc(RUN.rows[3]), 0.55, '2 日目（まだ 10 レース未満）', 1e-4);
  near(sc(RUN.rows[6]), 0.55, '3 日目（まだ 10 レース未満）', 1e-4);
  // 4 日目: 前の 3 日の 12 レース。1 コース（1 号艇）の 1 着は 1・2 日目の 3 回ずつ = 6/12。4 日目の結果（1 号艇が 3 勝）は入らない
  RUN.rows.slice(9).forEach((r) => {
    near(sc(r), 0.5, '4 日目の 1 コース', 1e-4);
    near(r.f[1][IDX.stadCWR], 3 / 12, '4 日目の 2 コース（3 日目の 3 勝）', 1e-4);
  });
});
t('期別成績は「使い始める日」から（3 日目に切り替わる）', () => {
  const cwr = (row) => row.f[0][IDX.racerCWR];
  RUN.rows.slice(0, 6).forEach((r) => near(cwr(r), 0.5, r.d, 1e-4));
  RUN.rows.slice(6).forEach((r) => near(cwr(r), 0.8, r.d, 1e-4));
  // 渡す順が逆でも、日付で選ぶ
  const rev = features({ handbooks: [['20260803', HB_B], ['20260101', HB_A]] });
  assert.deepStrictEqual(rev.rows.map((r) => r.f), RUN.rows.map((r) => r.f));
  // 使い始める日より前は、期別成績なし（全国勝率 / 100 に落ちる）
  const late = features({ handbooks: [['20260802', HB_A]] });
  near(late.rows[0].f[0][IDX.racerCWR], 7.1 / 100, '1 日目は期別成績なし', 1e-4);
  near(late.rows[3].f[0][IDX.racerCWR], 0.5, '2 日目から', 1e-4);
});
t('展示・気象は上流の過去日の previews から（風の表・展示タイムの順位・平均 ST）', () => {
  const f = RUN.rows[0].f;
  near(f[0][IDX.etRankNorm], 1 / 6, '展示タイム 1 位', 1e-4); near(f[5][IDX.etRankNorm], 1, '6 位', 1e-4);
  near(f[0][IDX.windTable], Math.round(app.windLogRatio(12, 5, 13, 1) * 1e4) / 1e4, '風の表', 1e-9);
  assert.ok(f[0][IDX.windTable] < 0);
  near(f[0][IDX.avgStAdv], 0.3, '平均 ST 0.14', 1e-4);
  near(f[0][IDX.waveCourse], -0.3, '波 3cm × 1 コース', 1e-4);
});
t('重みを差し替えると、確率は変わるが特徴量は変わらない', () => {
  const w = new Array(app.FEATURE_DIM).fill(0);
  const alt = features({ weights: w });
  assert.deepStrictEqual(alt.rows.map((r) => r.f), RUN.rows.map((r) => r.f));
  assert.ok(alt.rows.some((r, i) => r.p.some((v, k) => Math.abs(v - RUN.rows[i].p[k]) > 1e-3)), '確率が変わらない');
  assert.throws(() => features({ weights: [1, 2, 3] }), /重みは \d+ 個/);
});
t('3 連単: アプリの買い目に実際の結果があれば、その位置', () => {
  for (const r of RUN.rows) {
    const o3 = r.win === 1 ? '1-2-3' : '2-1-3';
    assert.ok(r.tri >= -1 && r.tri < 10);
    if (r.win === 1) assert.ok(r.tri >= 0, o3 + ' が買い目に無い（1 号艇が本命のレース）');
  }
});

console.log('[fit / eval（ファイル経由）]');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-l2-io-'));
function writeRows(file, rows) { fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); }
t('fit: 前半で当てはめて後半で確かめる / 全期間の重み / 6 艇でないレースは使わない / --save', () => {
  const f = (c, v) => { const a = new Array(5).fill(0); a[0] = v; a[3] = c / 6; return a; };
  const r = rng(3);
  const rows = [];
  for (let i = 0; i < 600; i++) {
    const x = [1, 2, 3, 4, 5, 6].map((c) => f(c, r() * 2 - 1));
    const p = tool.softmax(x.map((xi, b) => Math.log(tool.COURSE_WIN_RATE[b]) + 1.5 * xi[0]));
    let u = r(), win = 5;
    for (let b = 0; b < 6; b++) { u -= p[b]; if (u <= 0) { win = b; break; } }
    rows.push({ d: i < 400 ? '20260801' : '20261002', s: 1, r: 1, b: [1, 2, 3, 4, 5, 6], win: win + 1, f: x });
  }
  rows.push({ d: '20260801', s: 1, r: 2, b: [1, 2, 3, 4, 5], win: 1, f: [1, 2, 3, 4, 5].map((c) => f(c, 0)) });   // 5 艇
  rows.push({ d: '20250101', s: 1, r: 2, b: [1, 2, 3, 4, 5, 6], win: 1, f: [1, 2, 3, 4, 5, 6].map((c) => f(c, 0)) });   // 期間の外（前）
  rows.push({ d: '20270101', s: 1, r: 2, b: [1, 2, 3, 4, 5, 6], win: 1, f: [1, 2, 3, 4, 5, 6].map((c) => f(c, 0)) });   // 期間の外（後）
  const file = path.join(TMP, 'rows.jsonl');
  writeRows(file, rows);
  const save = path.join(TMP, 'w.json');
  const out = tool.runFit({ in: file, from: '20260101', to: '20261231', split: '20261001', save });
  assert.strictEqual(out.races, 600);
  assert.strictEqual(out.holdout.trainRaces, 400); assert.strictEqual(out.holdout.testRaces, 200);
  assert.ok(Math.abs(out.full.beta[0] - 1.5) < 4 * out.full.se[0], '全期間 ' + out.full.beta[0]);
  assert.ok(out.holdout.testLogLoss < out.holdout.testLogLossPriorOnly - 0.05);
  // 後半の logloss は、前半だけで当てはめた重みを、後半のレースで測った値
  const tr = tool.readRows(file, '20260101', '20260930'), te = tool.readRows(file, '20261001', '20261231');
  assert.strictEqual(tr.length, 400); assert.strictEqual(te.length, 200);
  const ft = tool.fitConditionalLogit(tr);
  near(out.holdout.trainLogLoss, ft.logLoss, '前半', 1e-12);
  near(out.holdout.testLogLoss, tool.logLoss(te, ft.beta), '後半', 1e-12);
  assert.ok(Math.abs(out.holdout.testLogLoss - out.holdout.trainLogLoss) > 1e-4, '前半と後半が同じ値（見分けられない）');
  near(out.holdout.testLogLossPriorOnly, tool.logLoss(te, new Array(5).fill(0)), '重みなし', 1e-12);
  assert.deepStrictEqual(out.dead, [1, 2, 4], 'index 3（コース）はレース内で差が付く');
  assert.strictEqual(out.full.weights[1], 0);
  assert.strictEqual(out.full.weights[0], Math.round(out.full.beta[0] * 100) / 100);
  // --save は、--split がある時は前半だけの重み
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(save, 'utf8')).weights, out.holdout.weights);
  // --split なし: 全期間だけ
  const all = tool.runFit({ in: file, from: '20260101', to: '20261231', split: null, save });
  assert.strictEqual(all.holdout, undefined);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(save, 'utf8')).weights, all.full.weights);
  assert.throws(() => tool.runFit({ in: file, from: '20280101', to: '20281231' }), /レースが無い/);
  assert.throws(() => tool.runFit({ in: file, from: '20260101', to: '20261231', split: '20250101' }), /片方が空/);
});
t('eval: logloss・◎ の 1 着率・1 コースの確率・3 連単の的中と回収', () => {
  const rows = [
    { d: '20261001', b: [1, 2, 3, 4, 5, 6], win: 1, p: [0.5, 0.2, 0.1, 0.1, 0.05, 0.05], c: [1, 2, 3, 4, 5, 6], t: 'honmei', tri: 0, ntri: 10, tp: 1500 },
    { d: '20261002', b: [1, 2, 3, 4, 5, 6], win: 3, p: [0.4, 0.2, 0.25, 0.05, 0.05, 0.05], c: [2, 1, 3, 4, 5, 6], t: 'middle', tri: -1, ntri: 10, tp: 9000 },
    { d: '20261003', b: [1, 2, 3, 4, 5, 6], win: 2, p: [2, 6, 1, 0.5, 0.25, 0.25], c: [1, 2, 3, 4, 5, 6], t: 'honmei', tri: 3, ntri: 5, tp: null },   // 合計 10（割り直す）・払戻なし
    { d: '20261004', b: [1, 2, 3, 4, 5], win: 1, p: [0.5, 0.2, 0.1, 0.1, 0.1], c: [1, 2, 3, 4, 5], t: 'ana', tri: 0, ntri: 10, tp: 100 },            // 5 艇は数えない
    { d: '20250101', b: [1, 2, 3, 4, 5, 6], win: 1, p: [1, 0, 0, 0, 0, 0], c: [1, 2, 3, 4, 5, 6], t: 'ana', tri: 0, ntri: 10, tp: 100 },              // 期間の外
  ];
  const file = path.join(TMP, 'eval.jsonl');
  writeRows(file, rows);
  const r = tool.evalRows(file, '20261001', '20261231');
  assert.strictEqual(r.races, 3);
  near(r.logLoss, -(Math.log(0.5) + Math.log(0.25) + Math.log(0.6)) / 3, 'logLoss', 1e-12);
  near(r.topHit, 2 / 3, '◎');
  // 1 コースの艇: 1 号艇 (0.5・勝ち) / 2 号艇 (0.2・負け) / 1 号艇 (0.2・負け)
  near(r.course1.predicted, (0.5 + 0.2 + 0.2) / 3, '1 コースの予想', 1e-12); near(r.course1.actual, 1 / 3, '1 コースの実際');
  assert.deepStrictEqual(r.trifecta, { races: 2, pointsPerRace: 10, hitRate: 0.5, roi: 1500 / 2000 });
  near(r.raceTypes.honmei, 2 / 3, '判定');
  assert.throws(() => tool.evalRows(file, '20270101', '20271231'), /レースが無い/);
});
t('引数: --handbook は <YYYYMMDD>:<json>。知らない引数は例外', () => {
  const a = tool.parseArgs(['features', '--up', 'u', '--out', 'o', '--handbook', '20260501:a/b:c.json', '--handbook', '20261101:d.json', '--from', '20260601', '--to', '20261128', '--weights', 'w.json']);
  assert.deepStrictEqual(a.handbooks, [['20260501', 'a/b:c.json'], ['20261101', 'd.json']]);
  assert.strictEqual(a.cmd, 'features'); assert.strictEqual(a.up, 'u'); assert.strictEqual(a.out, 'o'); assert.strictEqual(a.weightsFile, 'w.json');
  assert.strictEqual(a.from, '20260601'); assert.strictEqual(a.to, '20261128');
  const b = tool.parseArgs(['fit', '--in', 'x', '--split', '20261001', '--save', 's.json']);
  assert.strictEqual(b.in, 'x'); assert.strictEqual(b.split, '20261001'); assert.strictEqual(b.save, 's.json');
  assert.throws(() => tool.parseArgs(['features', '--handbook', 'a.json']), /--handbook/);
  assert.throws(() => tool.parseArgs(['fit', '--nope']), /知らない引数/);
  assert.throws(() => tool.main(['what']), /usage/);
  assert.throws(() => tool.main(['features', '--up', 'u']), /--up と --out/);
  assert.throws(() => tool.main(['fit']), /--in/);
  assert.throws(() => tool.main(['eval']), /--in/);
});
t('CLI: features → eval が通る（合成の 4 日）', () => {
  const out = path.join(TMP, 'f.jsonl');
  const hb = path.join(TMP, 'hb.json');
  fs.writeFileSync(hb, JSON.stringify({ racers: HB_A }));
  globalThis.console = QUIET;
  let r1, r3;
  try {
    r1 = tool.main(['features', '--up', UP, '--handbook', '20260101:' + hb, '--from', '20260801', '--to', '20260803', '--out', out]);
    r3 = tool.main(['eval', '--in', out, '--from', '20260802', '--to', '20260803']);
  } finally {
    globalThis.console = realConsole;
  }
  assert.strictEqual(r1.races, 9);
  assert.strictEqual(fs.readFileSync(out, 'utf8').trim().split('\n').length, 9);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(out + '.names.json', 'utf8')), RUN.features);
  assert.strictEqual(r3.races, 6);
  // --weights <json>: 重みを差し替えて流す（ファイルの {"weights":[…]} を読む）
  const wf = path.join(TMP, 'zero.json');
  fs.writeFileSync(wf, JSON.stringify({ weights: new Array(app.FEATURE_DIM).fill(0) }));
  globalThis.console = QUIET;
  let r4;
  try {
    r4 = tool.main(['features', '--up', UP, '--handbook', '20260101:' + hb, '--from', '20260801', '--to', '20260801', '--weights', wf, '--out', path.join(TMP, 'f0.jsonl')]);
  } finally {
    globalThis.console = realConsole;
  }
  const row0 = JSON.parse(fs.readFileSync(path.join(TMP, 'f0.jsonl'), 'utf8').split('\n')[0]);
  const rowS = JSON.parse(fs.readFileSync(out, 'utf8').split('\n')[0]);
  assert.strictEqual(r4.races, 3);
  assert.deepStrictEqual(row0.f, rowS.f);
  assert.ok(row0.p.some((v, k) => Math.abs(v - rowS.p[k]) > 1e-3), '--weights が効いていない');
  assert.throws(() => tool.main(['features', '--up', UP, '--handbook', '20260101:' + out + '.names.json', '--out', out]), /racers が無い/);
});

console.log('[2 着・3 着の計算の当てはめ (fit-order)]');
t('正則化の強さは 1e-3。記録 1 行 → 2 着・3 着の「選ぶ問題」（表の列はコースで引く・1 着と 2 着の艇は除く）', () => {
  assert.strictEqual(tool.ORDER_REG, 1e-3);
  const f = [1, 2, 3, 4, 5, 6].map((n) => [n / 10, -n, 7]);
  // 進入: 2 号艇が 3 コース・3 号艇が 2 コース。着順 3-1-5
  const row = { d: '20261005', b: [1, 2, 3, 4, 5, 6], c: [1, 3, 2, 4, 5, 6], o3: [3, 1, 5], f, p: [0.4, 0.1, 0.25, 0.1, 0.1, 0.05] };
  const o = tool.toOrderRaces(row);
  assert.strictEqual(o.K, 3); assert.strictEqual(o.d, '20261005');
  // 2 着: 3 号艇（2 コース）を除いた 5 艇 = 1・2・4・5・6 号艇。実際の 2 着は 1 号艇 = 先頭
  assert.strictEqual(o.second.x.length, 5); assert.strictEqual(o.second.win, 0);
  const alt2 = [1, 2, 4, 5, 6];
  alt2.forEach((bn, a) => {
    const x = o.second.x[a], cj = row.c[bn - 1];
    assert.strictEqual(x.length, 36 + 3);
    const hot = x.slice(0, 36).map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
    assert.deepStrictEqual(hot, [(2 - 1) * 6 + (cj - 1)], bn + ' 号艇（' + cj + ' コース）');     // 1 着は 2 コース
    assert.deepStrictEqual(x.slice(36), f[bn - 1]);
  });
  assert.deepStrictEqual(o.second.off, [0, 0, 0, 0, 0]);
  near(o.second.pl, 0.4 / (1 - 0.25), '2 着の PL');
  // 3 着: 3・1 号艇を除いた 4 艇 = 2・4・5・6 号艇。実際の 3 着は 5 号艇 = 3 番目
  assert.strictEqual(o.third.x.length, 4); assert.strictEqual(o.third.win, 2);
  [2, 4, 5, 6].forEach((bn, a) => {
    const x = o.third.x[a], ck = row.c[bn - 1];
    assert.strictEqual(x.length, 72 + 3);
    const hot = x.slice(0, 72).map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
    assert.deepStrictEqual(hot, [(2 - 1) * 6 + (ck - 1), 36 + (1 - 1) * 6 + (ck - 1)], bn + ' 号艇');   // 1 着 2 コース・2 着 1 コース
    assert.deepStrictEqual(x.slice(72), f[bn - 1]);
  });
  near(o.third.pl, 0.1 / (1 - 0.25 - 0.4), '3 着の PL');
  // 確率が無い記録は PL なし
  assert.strictEqual(tool.toOrderRaces(Object.assign({}, row, { p: undefined })).second.pl, null);
  // 使わない行
  const bad = (over) => tool.toOrderRaces(Object.assign({}, row, over));
  assert.strictEqual(bad({ o3: undefined }), null, '着順なし');
  assert.strictEqual(bad({ o3: [3, 1] }), null, '2 着まで');
  assert.strictEqual(bad({ o3: [3, 1, 9] }), null, '居ない艇');
  assert.strictEqual(bad({ o3: [3, 3, 5] }), null, '同じ艇');
  assert.strictEqual(bad({ b: [1, 2, 3, 4, 5], c: [1, 3, 2, 4, 5], f: f.slice(0, 5) }), null, '5 艇');
  assert.strictEqual(bad({ c: [1, 1, 2, 4, 5, 6] }), null, 'コースが重なる');
  assert.strictEqual(bad({ c: [1, 3, 2, 4, 5, 7] }), null, 'コースが 7');
  assert.strictEqual(bad({ c: undefined }), null, 'コースなし');
});

t('係数 → アプリの表の形: 位置・丸め・対角は 0。逆向き (orderBetas) で元の並びに戻る', () => {
  const K = 2;
  const b2 = Array.from({ length: 36 + K }, (_, i) => i * 0.011 + 0.004);
  const b3 = Array.from({ length: 72 + K }, (_, i) => -i * 0.013 - 0.006);
  const m = tool.orderModelFrom(b2, b3, K);
  for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) {
    const r2 = (v) => Math.round(v * 100) / 100 + 0;
    assert.strictEqual(m.t2[a][b], a === b ? 0 : r2(b2[a * 6 + b]), 't2[' + a + '][' + b + ']');
    assert.strictEqual(m.t3a[a][b], a === b ? 0 : r2(b3[a * 6 + b]), 't3a');
    assert.strictEqual(m.t3b[a][b], a === b ? 0 : r2(b3[36 + a * 6 + b]), 't3b');
  }
  assert.deepStrictEqual(m.w2, [Math.round(b2[36] * 100) / 100, Math.round(b2[37] * 100) / 100]);
  assert.deepStrictEqual(m.w3, [Math.round(b3[72] * 100) / 100, Math.round(b3[73] * 100) / 100]);
  assert.ok(tool.isOrderModel(m, K));
  const back = tool.orderBetas(m);
  assert.strictEqual(back.beta2.length, 36 + K); assert.strictEqual(back.beta3.length, 72 + K);
  assert.strictEqual(back.beta2[1 * 6 + 4], m.t2[1][4]); assert.strictEqual(back.beta3[36 + 5 * 6 + 2], m.t3b[5][2]);
  assert.strictEqual(back.beta3[3 * 6 + 0], m.t3a[3][0]); assert.strictEqual(back.beta2[37], m.w2[1]); assert.strictEqual(back.beta3[72], m.w3[0]);
});

t('表の形の確認 (isOrderModel) と、ソースに貼る形 (formatOrderModel)', () => {
  const K = 3;
  const tab = (v) => [0, 1, 2, 3, 4, 5].map((a) => [0, 1, 2, 3, 4, 5].map((b) => (a === b ? 0 : v + a / 10 - b / 100)));
  const m = { t2: tab(0.1), t3a: tab(-0.2), t3b: tab(0.3), w2: [1, -2, 0.5], w3: [0, 0.25, -1] };
  assert.ok(tool.isOrderModel(m, K));
  assert.ok(!tool.isOrderModel(m, 4), '重みの数が違う');
  assert.ok(!tool.isOrderModel(null, K)); assert.ok(!tool.isOrderModel({}, K));
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { t3b: undefined }), K), '表が足りない');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { t2: m.t2.slice(0, 5) }), K), '5 行');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { t3a: m.t3a.map((r, i) => (i === 2 ? r.slice(0, 5) : r)) }), K), '5 列の行');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { w3: [0, NaN, 1] }), K), 'NaN');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { w2: [1, 2] }), K), '重みが 2 本で長さが違う');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { t2: m.t2.map((r, i) => (i === 0 ? ['x', 0, 0, 0, 0, 0] : r)) }), K), '数でない');
  const src = tool.formatOrderModel(m);
  assert.ok(/^var ORDER_MODEL = \{/.test(src));
  assert.deepStrictEqual(new Function(src + '; return ORDER_MODEL;')(), m);
});

// 2 着・3 着が「表 + 重み」の式どおりに決まるデータを作る（1 着は p から）。K = 3
const O_TRUE = (() => {
  const tab = (seed, amp) => [0, 1, 2, 3, 4, 5].map((a) => [0, 1, 2, 3, 4, 5].map((b) => (a === b ? 0 : amp * Math.sin(seed + a * 1.7 + b * 2.3))));
  return { t2: tab(1, 0.9), t3a: tab(2, 0.7), t3b: tab(3, 0.6), w2: [1.1, -0.6, 0], w3: [-0.8, 0.9, 0] };
})();
function synthOrder(nRaces, seed, dateOf) {
  const r = rng(seed), rows = [];
  const pick = (w) => { const tot = w.reduce((a, v) => a + v, 0); let u = r() * tot; for (let i = 0; i < w.length; i++) { u -= w[i]; if (u <= 0) return i; } return w.length - 1; };
  for (let n = 0; n < nRaces; n++) {
    const c = [1, 2, 3, 4, 5, 6];
    if (r() < 0.3) { const a = Math.floor(r() * 5); [c[a], c[a + 1]] = [c[a + 1], c[a]]; }      // 3 割のレースは隣どうしが入れ替わる
    const f = c.map(() => [r() * 2 - 1, r() * 2 - 1, 0.5]);                                      // 3 つ目はレース内で同じ値
    const p = tool.softmax(c.map((ci) => Math.log(tool.COURSE_WIN_RATE[ci - 1])));
    const i1 = pick(p);
    const w2 = c.map((cj, j) => (j === i1 ? 0 : Math.exp(O_TRUE.t2[c[i1] - 1][cj - 1] + f[j][0] * O_TRUE.w2[0] + f[j][1] * O_TRUE.w2[1])));
    const i2 = pick(w2);
    const w3 = c.map((ck, k) => (k === i1 || k === i2 ? 0 : Math.exp(O_TRUE.t3a[c[i1] - 1][ck - 1] + O_TRUE.t3b[c[i2] - 1][ck - 1] + f[k][0] * O_TRUE.w3[0] + f[k][1] * O_TRUE.w3[1])));
    const i3 = pick(w3);
    rows.push({ d: dateOf(n), s: 1, r: 1, b: [1, 2, 3, 4, 5, 6], c, f, p: p.map((v) => Math.round(v * 1e5) / 1e5), win: i1 + 1, o3: [i1 + 1, i2 + 1, i3 + 1] });
  }
  return rows;
}
const O_ROWS = synthOrder(9000, 77, (n) => (n < 6000 ? '20260801' : '20261002'));
const O_FILE = path.join(TMP, 'order_rows.jsonl');
writeRows(O_FILE, O_ROWS.concat([
  { d: '20260801', s: 1, r: 2, b: [1, 2, 3, 4, 5], c: [1, 2, 3, 4, 5], f: [1, 2, 3, 4, 5].map(() => [0, 0, 0.5]), p: [0.5, 0.2, 0.1, 0.1, 0.1], win: 1, o3: [1, 2, 3] },   // 5 艇
  { d: '20260801', s: 1, r: 3, b: [1, 2, 3, 4, 5, 6], c: [1, 2, 3, 4, 5, 6], f: [1, 2, 3, 4, 5, 6].map(() => [0, 0, 0.5]), p: [0.5, 0.1, 0.1, 0.1, 0.1, 0.1], win: 1 },   // 着順なし（古い記録）
  { d: '20250101', s: 1, r: 4, b: [1, 2, 3, 4, 5, 6], c: [1, 2, 3, 4, 5, 6], f: [1, 2, 3, 4, 5, 6].map(() => [0, 0, 0.5]), p: [0.5, 0.1, 0.1, 0.1, 0.1, 0.1], win: 1, o3: [1, 2, 3] },   // 期間の外（前）
  { d: '20270101', s: 1, r: 5, b: [1, 2, 3, 4, 5, 6], c: [1, 2, 3, 4, 5, 6], f: [1, 2, 3, 4, 5, 6].map(() => [0, 0, 0.5]), p: [0.5, 0.1, 0.1, 0.1, 0.1, 0.1], win: 1, o3: [1, 2, 3] },   // 期間の外（後）
]));
const O_SAVE = path.join(TMP, 'order.json');
const O_FIT = tool.runFitOrder({ in: O_FILE, from: '20260101', to: '20261231', split: '20261001', save: O_SAVE });
// 表は「1 着（2 着）のコースごとに、定数を足しても同じ」なので、行ごとに平均を引いて比べる（対角は除く）
const centered = (t) => t.map((row, a) => { const v = row.filter((_, b) => b !== a); const mu = v.reduce((x, y) => x + y, 0) / v.length; return row.map((x, b) => (b === a ? 0 : x - mu)); });
t('作ったデータから、元の表と重みが戻る（表は行ごとの差で比べる）', () => {
  assert.strictEqual(O_FIT.races, 9000, '5 艇・着順なし・期間の外（前も後も）は使わない');
  assert.strictEqual(tool.readOrderRows(O_FILE, '20260101', '20271231').length, 9001, '期間を広げれば、後の 1 行が入る');
  assert.strictEqual(tool.readOrderRows(O_FILE, '20250101', '20261231').length, 9001, '期間を広げれば、前の 1 行が入る');
  assert.strictEqual(O_FIT.features, 3); assert.strictEqual(O_FIT.l2, 1e-3);
  const m = O_FIT.full.model;
  assert.ok(tool.isOrderModel(m, 3));
  for (const k of ['t2', 't3a', 't3b']) {
    const got = centered(m[k]), want = centered(O_TRUE[k]);
    let worst = 0, n = 0, dot = 0;
    for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) { if (a === b) continue; worst = Math.max(worst, Math.abs(got[a][b] - want[a][b])); dot += got[a][b] * want[a][b]; n++; }
    // 1 着が 5・6 コースのレースは少ない（6% と 2%）ので、その行は粗い。全体の向きが合っていることと、1〜3 コースの行の値を見る
    assert.ok(dot > 0, k + ' の向きが逆');
    for (let a = 0; a < 3; a++) for (let b = 0; b < 6; b++) if (a !== b && k !== 't3b') assert.ok(Math.abs(got[a][b] - want[a][b]) < 0.25, k + '[' + a + '][' + b + '] ' + got[a][b] + ' / ' + want[a][b]);
    assert.ok(worst < 1.2, k + ' の最大のずれ ' + worst);
  }
  // 重み（レース内で差が付く 2 つ）は標準誤差の 4 倍以内。差が付かない 3 つ目は 0
  for (const [k, se] of [['w2', O_FIT.full.se2], ['w3', O_FIT.full.se3]]) {
    for (let i = 0; i < 2; i++) assert.ok(Math.abs(m[k][i] - O_TRUE[k][i]) < 4 * se[i] + 0.02, k + '[' + i + '] ' + m[k][i] + ' / ' + O_TRUE[k][i] + ' ± ' + se[i]);
    assert.strictEqual(m[k][2], 0, k + ' の 3 つ目');
  }
  // 2 着と 3 着の重みを取り違えていない（符号が逆の値を置いてある）
  assert.ok(m.w2[0] > 0.5 && m.w3[0] < -0.4 && m.w2[1] < -0.3 && m.w3[1] > 0.5, JSON.stringify([m.w2, m.w3]));
});

t('前半で当てはめて後半で確かめる: 後半の −log の平均は、Plackett–Luce より小さい。--save は前半だけの値', () => {
  const h = O_FIT.holdout;
  assert.strictEqual(h.trainRaces, 6000); assert.strictEqual(h.testRaces, 3000); assert.strictEqual(h.split, '20261001');
  assert.ok(h.second.model < h.second.pl - 0.05, '2 着 ' + h.second.model + ' / PL ' + h.second.pl);
  assert.ok(h.third.model < h.third.pl - 0.05, '3 着 ' + h.third.model + ' / PL ' + h.third.pl);
  assert.ok(Math.abs(h.second.rounded - h.second.model) < 0.002 && Math.abs(h.third.rounded - h.third.model) < 0.002, '丸めても変わらない');
  // 後半の値は、前半だけで当てはめた係数を、後半のレースで測ったもの
  const all = tool.readOrderRows(O_FILE, '20260101', '20261231');
  const tr = all.filter((r) => r.d < '20261001'), te = all.filter((r) => r.d >= '20261001');
  assert.strictEqual(tr.length, 6000); assert.strictEqual(te.length, 3000);
  const f2 = tool.fitConditionalLogit(tr.map((r) => r.second), { l2: 1e-3 }), f3 = tool.fitConditionalLogit(tr.map((r) => r.third), { l2: 1e-3 });
  near(h.second.model, tool.logLoss(te.map((r) => r.second), f2.beta), '2 着・後半', 1e-12);
  near(h.third.model, tool.logLoss(te.map((r) => r.third), f3.beta), '3 着・後半', 1e-12);
  assert.ok(Math.abs(h.second.model - f2.logLoss) > 1e-4, '前半と後半が同じ値（見分けられない）');
  assert.deepStrictEqual(h.model, tool.orderModelFrom(f2.beta, f3.beta, 3));
  // PL の値は、記録の確率から（実際の 2 着の確率 ÷ (1 − 1 着の確率)）
  near(h.second.pl, te.reduce((a, r) => a - Math.log(r.second.pl), 0) / te.length, 'PL', 1e-12);
  // 全期間の当てはめは、前半だけとは別の値
  assert.notDeepStrictEqual(O_FIT.full.model, h.model);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(O_SAVE, 'utf8')).order, h.model);
  // --split なし: 全期間の値を書く
  const one = tool.runFitOrder({ in: O_FILE, from: '20260101', to: '20261231', split: null, save: O_SAVE });
  assert.strictEqual(one.holdout, undefined);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(O_SAVE, 'utf8')).order, one.full.model);
  assert.deepStrictEqual(one.full.model, O_FIT.full.model);
  assert.throws(() => tool.runFitOrder({ in: O_FILE, from: '20280101', to: '20281231' }), /レースが無い/);
  assert.throws(() => tool.runFitOrder({ in: O_FILE, from: '20260101', to: '20261231', split: '20250101' }), /片方が空/);
});

console.log('[アプリの実物に、当てはめた表を差し替えて流す]');
t('記録に 1〜3 着の艇 (o3) と 2 連単の買い目が入る', () => {
  for (const r of RUN.rows) {
    assert.deepStrictEqual(r.o3, r.win === 1 ? [1, 2, 3] : [2, 1, 3]);
    assert.strictEqual(r.nex, 5); assert.ok(r.ex >= -1 && r.ex < 5);
    assert.strictEqual(r.xp, null, '合成の結果に 2 連単の払戻は無い');
    assert.ok(tool.toOrderRaces(r), 'fit-order が使える形');
  }
});
t('--order: 2 着・3 着の表を差し替えると、アプリの買い目が変わる。--no-order は Plackett–Luce', () => {
  const zero = () => [0, 1, 2, 3, 4, 5].map(() => [0, 0, 0, 0, 0, 0]);
  const K = app.FEATURE_DIM;
  const base = () => ({ t2: zero(), t3a: zero(), t3b: zero(), w2: new Array(K).fill(0), w3: new Array(K).fill(0) });
  // 「1 コースが 1 着なら 2 着は 2 コース・3 着は 3 コース」に決め打ち → 1-2-3 が買い目の先頭
  const hot = base(); hot.t2[0][1] = 30; hot.t3b[1][2] = 30;
  const a = features({ order: hot });
  a.rows.forEach((r) => { if (r.win === 1) assert.strictEqual(r.tri, 0, r.d + ' ' + r.r + 'R'); });
  // 「1 コースが 1 着なら 2 着に 2 コースは来ない」→ 1-2-3 は買い目に入らない
  const cold = base(); cold.t2[0][1] = -60;
  const b = features({ order: cold });
  b.rows.forEach((r) => { if (r.win === 1) assert.strictEqual(r.tri, -1, r.d + ' ' + r.r + 'R'); });
  // 差し替えても、特徴量と 1 着の確率は変わらない
  assert.deepStrictEqual(a.rows.map((r) => [r.f, r.p]), RUN.rows.map((r) => [r.f, r.p]));
  // --no-order: それまでの計算。差し替えた 2 つとは違う並びになる
  const n = features({ noOrder: true });
  assert.deepStrictEqual(n.rows.map((r) => r.p), RUN.rows.map((r) => r.p));
  assert.ok(n.rows.some((r, i) => r.tri !== a.rows[i].tri) && n.rows.some((r, i) => r.tri !== b.rows[i].tri));
  n.rows.forEach((r) => { if (r.win === 1) assert.ok(r.tri >= 0); });
  assert.throws(() => features({ order: hot, noOrder: true }), /一緒に使えない/);
  assert.throws(() => features({ order: Object.assign(base(), { w2: [1, 2, 3] }) }), /ORDER_MODEL の形/);
  assert.throws(() => features({ order: { t2: zero() } }), /ORDER_MODEL の形/);
});
// 外の艇が 2・3 着に来る結果を入れた 1 日（それまでの計算と新しい計算で、買い目の並びが違ってくる）。2 連単の払戻つき
function buildUp2() {
  const up = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-l2-b-'));
  for (const k of ['programs', 'previews', 'results']) fs.mkdirSync(path.join(up, k));
  const ymd = '20260810', iso = '2026-08-10';
  // 1-2-5・1-4-2・1-4-3 は、それまでの計算と配った表で、買い目の中の位置が違う結果
  const ORDERS = [[1, 2, 6], [1, 2, 5], [1, 4, 2], [1, 4, 3], [2, 1, 3], [3, 1, 6]];
  const programs = [], previews = [], results = [];
  ORDERS.forEach((o, i) => {
    const rno = i + 1;
    programs.push({ race_date: iso, race_stadium_number: 12, race_number: rno, race_closed_at: iso + ' 1' + rno + ':00:00', race_grade_number: 0, boats: [1, 2, 3, 4, 5, 6].map(boat) });
    previews.push({ race_date: iso, race_stadium_number: 12, race_number: rno, race_wind: 5, race_wind_direction_number: 13, race_wave: 3,
      boats: [1, 2, 3, 4, 5, 6].map((n) => ({ racer_boat_number: n, racer_course_number: n, racer_start_timing: 0.1 + n / 100, racer_exhibition_time: 6.7 + n / 100, racer_tilt_adjustment: 0 })) });
    const order = o.concat([1, 2, 3, 4, 5, 6].filter((bn) => !o.includes(bn)));
    results.push({ race_stadium_number: 12, race_number: rno, race_technique_number: 1,
      boats: order.map((bn, k) => ({ racer_boat_number: bn, racer_number: 4000 + bn, racer_course_number: bn, racer_place_number: k + 1 })),
      payouts: { trifecta: [{ combination: o.join('-'), payout: 5000 + rno }], exacta: [{ combination: o[0] + '-' + o[1], payout: 700 + rno }] } });
  });
  fs.writeFileSync(path.join(up, 'programs', ymd + '.json'), JSON.stringify({ programs }));
  fs.writeFileSync(path.join(up, 'previews', ymd + '.json'), JSON.stringify({ previews }));
  fs.writeFileSync(path.join(up, 'results', ymd + '.json'), JSON.stringify({ results }));
  return up;
}
const UP2 = buildUp2();
function features2(over) {
  globalThis.console = QUIET;
  try {
    return tool.runFeatures(Object.assign({ up: UP2, handbooks: [['20260101', HB_A]], from: '20260810', to: '20260810' }, over || {}));
  } finally {
    globalThis.console = realConsole;
  }
}
// 記録の確率から、Plackett–Luce の確率順での「当たりの位置」を出す（3 連単 10 点・2 連単 5 点。無ければ −1）
function plIndex(r) {
  const p = r.p, bn = r.b, tri = [], exa = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
    if (j === i) continue;
    const pij = (p[i] * p[j]) / (1 - p[i]);
    exa.push([bn[i] + '-' + bn[j], pij]);
    for (let k = 0; k < 6; k++) if (k !== i && k !== j) tri.push([bn[i] + '-' + bn[j] + '-' + bn[k], (pij * p[k]) / (1 - p[i] - p[j])]);
  }
  tri.sort((x, y) => y[1] - x[1]); exa.sort((x, y) => y[1] - x[1]);
  const top3 = tri.slice(0, 10).map((x) => x[0]), top2 = exa.slice(0, 5).map((x) => x[0]);
  return { t: top3.indexOf(r.o3.join('-')), e: top2.indexOf(r.o3[0] + '-' + r.o3[1]), eRev: top2.indexOf(r.o3[1] + '-' + r.o3[0]) };
}
t('--no-order の買い目は Plackett–Luce の確率順。2 連単は 1 着 → 2 着の向きで、払戻も読む。配った表の買い目とは並びが違う', () => {
  const n = features2({ noOrder: true });
  assert.strictEqual(n.rows.length, 6);
  for (const r of n.rows) {
    const w = plIndex(r);
    assert.strictEqual(r.tri, w.t, r.r + 'R の 3 連単（' + r.o3.join('-') + '）');
    assert.strictEqual(r.ex, w.e, r.r + 'R の 2 連単');
    assert.strictEqual(r.tp, 5000 + r.r); assert.strictEqual(r.xp, 700 + r.r);
    assert.strictEqual(r.ntri, 10); assert.strictEqual(r.nex, 5);
  }
  assert.ok(n.rows.some((r) => { const w = plIndex(r); return w.e !== w.eRev; }), '向きを逆にしても同じ位置のレースしか無い（見分けられない）');
  assert.ok(n.rows.some((r) => r.tri >= 0) && n.rows.some((r) => r.tri < 0), '当たりと外れの両方がある');
  // 配った表（何も差し替えない）では、どこかのレースで当たりの位置が変わる
  const d = features2();
  assert.deepStrictEqual(d.rows.map((r) => r.p), n.rows.map((r) => r.p));
  assert.ok(d.rows.some((r, i) => r.tri !== n.rows[i].tri || r.ex !== n.rows[i].ex), '配った表でも Plackett–Luce と同じ並び（見分けられない）');
});
t('--bet-method: 買い目方式を変えて流せる（BOX・フォーメーションは、確率の低い艇を入れない。自動は確率順）', () => {
  const zero = () => [0, 1, 2, 3, 4, 5].map(() => [0, 0, 0, 0, 0, 0]);
  const K = app.FEATURE_DIM;
  const hot6 = { t2: zero(), t3a: zero(), t3b: zero(), w2: new Array(K).fill(0), w3: new Array(K).fill(0) };
  hot6.t2[0][1] = 30; hot6.t3b[1][5] = 30;      // 「1 コース → 2 コース → 6 コース」を先頭にする表
  const r1 = (run) => run.rows.find((r) => r.r === 1);      // 1R の結果は 1-2-6（6 号艇は確率がいちばん低い）
  assert.strictEqual(r1(features2({ order: hot6 })).tri, 0, '既定は確率順');
  assert.strictEqual(r1(features2({ order: hot6, betMethod: 'prob' })).tri, 0);
  assert.strictEqual(r1(features2({ order: hot6, betMethod: 'box' })).tri, -1, 'BOX は上位 4 艇だけ');
  assert.strictEqual(r1(features2({ order: hot6, betMethod: 'formation' })).tri, -1, 'フォーメーションの 3 着は上位 5 艇だけ');
  assert.strictEqual(r1(features2({ order: hot6, betMethod: 'auto' })).tri, 0, '自動は確率順');
  assert.deepStrictEqual(tool.BET_METHODS, ['prob', 'formation', 'box', 'auto']);
  assert.throws(() => features2({ betMethod: 'ev' }), /--bet-method/);
  assert.strictEqual(tool.parseArgs(['features', '--bet-method', 'box']).betMethod, 'box');
});
t('--no-previews: 展示・気象を渡さない（展示タイムの順位は全艇同じ・風の表は 0）', () => {
  const m = features({ noPreviews: true });
  assert.strictEqual(m.rows.length, RUN.rows.length);
  for (const r of m.rows) {
    assert.ok(r.f.every((f) => f[IDX.etRankNorm] === r.f[0][IDX.etRankNorm]), '展示タイムの順位');
    assert.ok(r.f.every((f) => f[IDX.windTable] === 0), '風の表');
  }
  assert.ok(RUN.rows.some((r) => r.f.some((f) => f[IDX.windTable] !== 0)), '展示ありの記録には風の表が入っている');
  assert.ok(m.rows.some((r, i) => r.p.some((v, k) => Math.abs(v - RUN.rows[i].p[k]) > 1e-3)), '確率が変わらない');
});
t('eval: 2 連単の的中と回収（買い目の点数と払戻がある記録だけ）', () => {
  const rows = [
    { d: '20261001', b: [1, 2, 3, 4, 5, 6], win: 1, p: [0.5, 0.2, 0.1, 0.1, 0.05, 0.05], c: [1, 2, 3, 4, 5, 6], t: 'honmei', tri: 0, ntri: 10, tp: 1500, ex: 1, nex: 5, xp: 700 },
    { d: '20261002', b: [1, 2, 3, 4, 5, 6], win: 3, p: [0.4, 0.2, 0.25, 0.05, 0.05, 0.05], c: [1, 2, 3, 4, 5, 6], t: 'middle', tri: -1, ntri: 10, tp: 9000, ex: -1, nex: 5, xp: 4000 },
    { d: '20261003', b: [1, 2, 3, 4, 5, 6], win: 2, p: [0.2, 0.6, 0.1, 0.05, 0.03, 0.02], c: [1, 2, 3, 4, 5, 6], t: 'honmei', tri: 3, ntri: 10, tp: 800, ex: 0, nex: 4, xp: null },   // 払戻なし → 数えない
    { d: '20261004', b: [1, 2, 3, 4, 5, 6], win: 2, p: [0.2, 0.6, 0.1, 0.05, 0.03, 0.02], c: [1, 2, 3, 4, 5, 6], t: 'honmei', tri: 3, ntri: 10, tp: 800, ex: 0, nex: 3, xp: 500 },
  ];
  const file = path.join(TMP, 'eval2.jsonl');
  writeRows(file, rows);
  const r = tool.evalRows(file, '20261001', '20261231');
  assert.deepStrictEqual(r.exacta, { races: 3, pointsPerRace: 13 / 3, hitRate: 2 / 3, roi: (700 + 500) / (13 * 100) });
  assert.strictEqual(r.trifecta.races, 4);
  // 2 連単の欄が無い古い記録は null
  assert.strictEqual(tool.evalRows(path.join(TMP, 'eval.jsonl'), '20261001', '20261231').exacta, null);
});
t('引数と CLI: --order・--no-order・--no-previews / fit-order は --in が要る / features --order <json> が効く', () => {
  const a = tool.parseArgs(['features', '--up', 'u', '--out', 'o', '--order', 'm.json', '--no-previews']);
  assert.strictEqual(a.orderFile, 'm.json'); assert.strictEqual(a.noPreviews, true); assert.strictEqual(a.noOrder, undefined);
  assert.strictEqual(tool.parseArgs(['features', '--no-order']).noOrder, true);
  assert.throws(() => tool.main(['fit-order']), /--in/);
  globalThis.console = QUIET;
  let r, rows;
  try {
    r = tool.main(['fit-order', '--in', O_FILE, '--from', '20260101', '--to', '20261231', '--split', '20261001', '--save', O_SAVE]);
    // 保存した表（前半だけの値・K = 3）は、アプリの特徴量の数 (26) と合わないので、features は受け付けない
    assert.throws(() => tool.main(['features', '--up', UP, '--handbook', '20260101:' + path.join(TMP, 'hb.json'), '--from', '20260801', '--to', '20260801', '--order', O_SAVE, '--out', path.join(TMP, 'fo.jsonl')]), /ORDER_MODEL の形/);
    // アプリの形の表を書いて渡す
    const K = app.FEATURE_DIM, zero = () => [0, 1, 2, 3, 4, 5].map(() => [0, 0, 0, 0, 0, 0]);
    const cold = { t2: zero(), t3a: zero(), t3b: zero(), w2: new Array(K).fill(0), w3: new Array(K).fill(0) }; cold.t2[0][1] = -60;
    const mf = path.join(TMP, 'cold.json'); fs.writeFileSync(mf, JSON.stringify({ order: cold }));
    tool.main(['features', '--up', UP, '--handbook', '20260101:' + path.join(TMP, 'hb.json'), '--from', '20260801', '--to', '20260801', '--order', mf, '--out', path.join(TMP, 'fo.jsonl')]);
    rows = fs.readFileSync(path.join(TMP, 'fo.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  } finally {
    globalThis.console = realConsole;
  }
  assert.deepStrictEqual(r.holdout.model, O_FIT.holdout.model);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(O_SAVE, 'utf8')).order, O_FIT.holdout.model);
  assert.strictEqual(rows.length, 3);
  rows.forEach((row) => assert.strictEqual(row.tri, -1, '--order が効いていない'));
});

console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
