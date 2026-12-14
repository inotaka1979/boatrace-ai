/**
 * scripts/fit_l2_weights.mjs（予想の重み src/analysis/l2_weights.js を、過去のレースで当てはめる道具。
 * 2026-11-30。2026-12-01 に「コースごと・展示あり / 朝 ごとの重み」へ作り直した）
 *
 *   - 特徴量を作る時の入力が、本番と同じ作り方になっている（期別成績の写し方・場のコース別 1 着率・直近の着順）
 *   - アプリの実物を過去日に流す (features): 記録の形 / その日の結果を、その日の特徴量に混ぜない / 集計 (form) の渡し方・遅らせ方 /
 *     朝（展示なし）/ 重みと表の差し替え / 特徴量のファイル (.f32)
 *   - 当てはめ (fit-model): 記録の読み方 / 1 着・2 着・3 着のデータの作り方 / 作ったデータから元の重みが戻る / アプリの並び /
 *     新しいレースを重く当てはめる（--half-life-years。2026-12-03）
 *   - アプリのソースにする (emit) / 記録からの集計 (eval) / 引数
 *
 * 解き方（L-BFGS・コースごとの重み・まれな印）は test_clogit_bc.mjs。
 *
 *   node scripts/tests/test_fit_l2_weights.mjs
 */

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', '..');
const require = createRequire(import.meta.url);
const { makeCtx, emptyForm } = require('./_vm_harness.js');
const FU = require('../form_update.js');
const tool = await import('../fit_l2_weights.mjs');
const { fitByCourse } = await import('../clogit_bc.mjs');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', e && e.message); fail++; }
}
const near = (a, b, msg, eps) => assert.ok(Math.abs(a - b) < (eps || 1e-9), (msg || '') + ' got ' + a + ' / want ' + b);
const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
const realConsole = globalThis.console;
// sink（配列）を渡すと、console.log の行をそこに集める
function quietly(fn, sink) {
  globalThis.console = sink ? Object.assign({}, QUIET, { log: (...a) => sink.push(a.join(' ')) }) : QUIET;
  try { return fn(); } finally { globalThis.console = realConsole; }
}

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
const softmax = (u) => { const m = Math.max(...u); const e = u.map((v) => Math.exp(v - m)); const s = e.reduce((a, b) => a + b, 0); return e.map((v) => v / s); };

console.log('[定数はアプリと同じ]');
const app = makeCtx();
const NB = app.L2_NB, HEAD = app.L2_HEAD, DIM = app.L2_DIM;
t('コースの事前分布・重みの数・正則化の強さ', () => {
  [1, 2, 3, 4, 5, 6].forEach((c, i) => assert.strictEqual(tool.COURSE_WIN_RATE[i], app.COURSE_WIN_RATE[c], 'コース ' + c));
  tool.COURSE_WIN_RATE.forEach((v, i) => near(Math.log(v), app.COURSE_LOG_PRIOR[i], 'log prior ' + i, 1e-12));
  assert.strictEqual(tool.FIT_L2, 3e-5);
  assert.strictEqual(DIM, HEAD + 12 * NB, 'アプリの重みの並び = 先頭 + 12 組 × 項目');
  assert.strictEqual(app.L2_INIT_WEIGHTS.length, DIM);
  assert.strictEqual(Array.from(app.FEATURE_PIPELINE).length, NB);
  assert.deepStrictEqual(tool.BET_METHODS, ['prob', 'formation', 'box', 'auto']);
  assert.strictEqual(tool.STADIUM_WINDOW_DAYS, 45);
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
    racer_assigned_motor_number: 20 + n, racer_assigned_motor_top_2_percent: [41, 33, 36, 30, 38, 28][n - 1], racer_assigned_boat_top_2_percent: 33,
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
      // 4R は、1 着が居ないレース（記録に入れない。集計には、ほかの着順が入る）
      results.push({ race_stadium_number: 12, race_number: rno, race_technique_number: 1,
        boats: order.map((b, i) => ({ racer_boat_number: b, racer_number: 4000 + b, racer_course_number: b, racer_start_timing: 0.1 + b / 100, racer_place_number: rno === 4 ? i + 2 : i + 1 })),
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
// 既定: 中身が空の集計から始める（1 日目から「集計あり」= L2 と 2 着・3 着の計算が働く）
function features(over) {
  return quietly(() => tool.runFeatures(Object.assign({ up: UP, handbooks: [['20260101', HB_A], ['20260803', HB_B]], from: '20260801', to: '20260804', form: emptyForm() }, over || {})));
}
const RUN = features();
const IDX = Object.fromEntries(RUN.features.map((n, i) => [n, i]));
t('記録の形: 1 着が 1 艇のレースだけ・項目はアプリの 1 組ぶん・確率の合計は 1', () => {
  assert.strictEqual(RUN.days, 4);
  assert.strictEqual(RUN.races, 12, '4 日 × 3 レース（4R は 1 着なし）');
  assert.strictEqual(RUN.rows.length, 12);
  assert.strictEqual(RUN.features.length, NB);
  assert.deepStrictEqual(RUN.features, Array.from(app.FEATURE_PIPELINE).map((f) => f.name));
  assert.deepStrictEqual(RUN.courseWinRate, tool.COURSE_WIN_RATE);
  for (const r of RUN.rows) {
    assert.deepStrictEqual(r.b, [1, 2, 3, 4, 5, 6]);
    assert.strictEqual(r.f.length, 6); r.f.forEach((f) => assert.strictEqual(f.length, NB));
    near(r.p.reduce((a, v) => a + v, 0), 1, '確率の合計', 1e-4);
    assert.deepStrictEqual(r.c, [1, 2, 3, 4, 5, 6]);
    assert.strictEqual(r.m, 0, '展示あり');
    assert.deepStrictEqual(r.fc, [1, 2, 3, 4, 5, 6], '予想に使ったコース');
    assert.strictEqual(r.fo, 1, '集計あり');
    assert.ok(r.b.includes(r.win));
    assert.strictEqual(r.ntri, 10); assert.strictEqual(r.tp, 1230);
    assert.strictEqual(r.top, r.b[r.p.indexOf(Math.max(...r.p))]);
    r.f.forEach((f) => assert.strictEqual(f[IDX.one], 1, "いつも 1 の項目 'one'"));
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
t('集計 (form) の項目も、前の日までの結果から（その日の中では変わらない・次の日に増える）', () => {
  const day = (i) => RUN.rows.slice(i * 3, i * 3 + 3);
  const v = (row, boatIdx, name) => row.f[boatIdx][IDX[name]];
  // 1 日目: どの選手も集計に居ない
  day(0).forEach((r) => r.f.forEach((f) => { assert.strictEqual(f[IDX.racerNone], 1); assert.strictEqual(f[IDX.rcN], 0); assert.strictEqual(f[IDX.serNone], 1); }));
  // 2 日目から: 居る。その日の 3 レースは同じ値（その日の 1R・2R の結果が、2R・3R に入らない）
  for (let i = 1; i < 4; i++) {
    const rows = day(i);
    rows.forEach((r) => {
      r.f.forEach((f) => { assert.strictEqual(f[IDX.racerNone], 0); assert.strictEqual(f[IDX.serNone], 0); });
      assert.deepStrictEqual(r.f, rows[0].f, DAYS[i] + ' ' + r.r + 'R');
    });
  }
  // 走った数（そのコース・今節）は、日ごとに増える
  for (const name of ['rcN', 'serN', 'rlN', 'mtN']) {
    const xs = [0, 1, 2, 3].map((i) => v(day(i)[0], 0, name));
    assert.ok(xs[0] === 0 && xs[1] > 0 && xs[2] > xs[1] && xs[3] > xs[2], name + ' ' + xs.join(' '));
  }
  // 1 号艇の 1 コース 1 着率: 2 日目（3/4 勝）で上がり、3 日目（6/8 勝）も上がる。3 日目に負けた分は、4 日目に下がって出る
  const w = [0, 1, 2, 3].map((i) => v(day(i)[0], 0, 'rcWin'));
  assert.ok(w[1] > w[0] && w[2] > w[1] && w[3] < w[2], '1 号艇 ' + w.join(' '));
  // 2 号艇（2 コース）: 3 日目に 3 勝 → 4 日目に上がる（3 日目の特徴量には入らない）
  const w2 = [0, 1, 2, 3].map((i) => v(day(i)[0], 1, 'rcWin'));
  assert.ok(w2[2] <= w2[1] + 1e-9 && w2[3] > w2[2] + 0.02, '2 号艇 ' + w2.join(' '));
  // 場の 1 コース 1 着率（集計）も同じ向き
  const vc = [0, 1, 2, 3].map((i) => v(day(i)[0], 0, 'vcWin'));
  assert.ok(vc[1] > vc[0] && vc[2] > vc[1] && vc[3] < vc[2], '場 ' + vc.join(' '));
});
t('集計なしで始めると、1 日目は「集計なし」(fo = 0)。前の日の結果を足した 2 日目からは同じ記録', () => {
  const r0 = features({ form: null });
  assert.deepStrictEqual(r0.rows.map((r) => r.fo), [0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepStrictEqual(r0.rows.slice(3).map((r) => [r.f, r.p, r.tri, r.ex]), RUN.rows.slice(3).map((r) => [r.f, r.p, r.tri, r.ex]));
  // 集計なしの日は、L1 だけの予想（集計ありの日とは確率が違う）
  assert.ok(r0.rows[0].p.some((p, k) => Math.abs(p - RUN.rows[0].p[k]) > 1e-3), '1 日目の確率が同じ');
  // 渡した集計は書き換えない（写しを使う）
  const st = emptyForm();
  features({ form: st });
  assert.deepStrictEqual(st, emptyForm());
});
t('集計を渡すと、1 日目からその値を使う（--form）', () => {
  // 前の日（7/31）までに 4001 が 1 コースで 20 戦 20 勝した集計
  const st = FU.formNew();
  const iso = '2026-07-3';
  for (const [k, ymd] of [['0', '20260730'], ['1', '20260731']]) {
    const programs = [], results = [];
    for (let rno = 1; rno <= 10; rno++) {
      programs.push({ race_date: iso + k, race_stadium_number: 12, race_number: rno, race_closed_at: iso + k + ' 1' + (rno % 10) + ':00:00', boats: [1, 2, 3, 4, 5, 6].map(boat) });
      results.push({ race_stadium_number: 12, race_number: rno, boats: [1, 2, 3, 4, 5, 6].map((b) => ({ racer_boat_number: b, racer_course_number: b, racer_start_timing: 0.12, racer_place_number: b })) });
    }
    FU.formApplyDay(st, ymd, programs, [], results);
  }
  const r = features({ form: st });
  const f0 = r.rows[0].f[0];
  assert.strictEqual(f0[IDX.racerNone], 0);
  assert.ok(f0[IDX.rcWin] > RUN.rows[0].f[0][IDX.rcWin] + 0.2, '1 コース 1 着率 ' + f0[IDX.rcWin]);
  assert.ok(f0[IDX.rcN] > 0.4, 'そのコースで走った数 ' + f0[IDX.rcN]);
  assert.ok(r.rows[0].p[0] > RUN.rows[0].p[0] + 0.05, '1 号艇の確率 ' + r.rows[0].p[0] + ' / ' + RUN.rows[0].p[0]);
});
t('--form-lag: 集計を 1 日遅らせる（2 日目はまだ空・3 日目は 1 日目までの分）', () => {
  const lag = features({ formLag: 1 });
  const day = (R, i) => R.rows[i * 3];
  // 2 日目: 1 日目の結果が、まだ入っていない
  assert.strictEqual(day(lag, 1).f[0][IDX.racerNone], 1);
  assert.strictEqual(day(RUN, 1).f[0][IDX.racerNone], 0);
  // 3 日目: 1 日目までの分 = 遅らせない時の 2 日目とほぼ同じ（1 日ぶん薄まるだけ）。遅らせない 3 日目とは違う
  for (const name of ['rcN', 'rcWin', 'serN']) {
    near(day(lag, 2).f[0][IDX[name]], day(RUN, 1).f[0][IDX[name]], name, 2e-3);
    assert.ok(Math.abs(day(lag, 2).f[0][IDX[name]] - day(RUN, 2).f[0][IDX[name]]) > 0.02, name + ' が遅れていない');
  }
  // 集計に依らない項目（直近の着順・期別成績）は、遅らせても同じ
  for (const name of ['recentWinRate', 'racerCWR', 'stadCWR', 'natWinPct']) lag.rows.forEach((r, i) => assert.deepStrictEqual(r.f.map((f) => f[IDX[name]]), RUN.rows[i].f.map((f) => f[IDX[name]]), name));
  // --form-out: 終わりの集計を書く（遅らせた分は、最後の日が入らない）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-l2-form-'));
  features({ formOut: path.join(dir, 'a.json') });
  features({ formOut: path.join(dir, 'b.json'), formLag: 1 });
  const a = JSON.parse(fs.readFileSync(path.join(dir, 'a.json'), 'utf8')), b = JSON.parse(fs.readFileSync(path.join(dir, 'b.json'), 'utf8'));
  assert.strictEqual(a.asof, '20260804'); assert.strictEqual(b.asof, '20260803');
  assert.deepStrictEqual(Object.keys(a.r).sort(), ['4001', '4002', '4003', '4004', '4005', '4006']);
  // 書いた集計は、同じ日々を順に足した集計と同じ
  const want = FU.formNew();
  Object.assign(want, emptyForm());
  for (const ymd of DAYS) {
    const rd = (k) => JSON.parse(fs.readFileSync(path.join(UP, k, ymd + '.json'), 'utf8'))[k];
    FU.formApplyDay(want, ymd, rd('programs'), rd('previews'), rd('results'));
  }
  assert.deepStrictEqual(a, JSON.parse(JSON.stringify(FU.formSerialize(want))));
});
t('場のコース別 1 着率（番組表の側の項目）も、前の日までの結果から（1 日目は表の値のまま）', () => {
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
t('展示・気象は上流の過去日の previews から（風の表・展示タイムの順位と差・平均 ST）', () => {
  const f = RUN.rows[0].f;
  near(f[0][IDX.etRankNorm], 1 / 6, '展示タイム 1 位', 1e-4); near(f[5][IDX.etRankNorm], 1, '6 位', 1e-4);
  near(f[0][IDX.windTable], Math.round(app.windLogRatio(12, 5, 13, 1) * 1e4) / 1e4, '風の表', 1e-9);
  assert.ok(f[0][IDX.windTable] < 0);
  near(f[0][IDX.avgStAdv], 0.3, '平均 ST 0.14', 1e-4);
  near(f[0][IDX.waveCourse], -0.3, '波 3cm × 1 コース', 1e-4);
  assert.ok(f[0][IDX.exDiff] < 0 && f[5][IDX.exDiff] > 0, '展示タイムの差（速い艇は負）' + f[0][IDX.exDiff] + ' ' + f[5][IDX.exDiff]);
  f.forEach((x) => { assert.strictEqual(x[IDX.exNone], 0); assert.strictEqual(x[IDX.wxNone], 0); });
});
t('--no-previews: 朝の予想（展示・気象を渡さない。組は 1・コースは枠・展示と気象の項目は入らない）', () => {
  const m = features({ noPreviews: true });
  assert.strictEqual(m.rows.length, RUN.rows.length);
  for (const r of m.rows) {
    assert.strictEqual(r.m, 1, '朝');
    assert.deepStrictEqual(r.fc, [1, 2, 3, 4, 5, 6]);
    assert.ok(r.f.every((f) => f[IDX.etRankNorm] === r.f[0][IDX.etRankNorm]), '展示タイムの順位');
    for (const name of ['windTable', 'exDiff', 'exSt', 'wind', 'wave', 'windCourse', 'waveCourse']) assert.ok(r.f.every((f) => f[IDX[name]] === 0), name);
  }
  assert.ok(RUN.rows.some((r) => r.f.some((f) => f[IDX.windTable] !== 0)), '展示ありの記録には風の表が入っている');
  assert.ok(m.rows.some((r, i) => r.p.some((v, k) => Math.abs(v - RUN.rows[i].p[k]) > 1e-3)), '確率が変わらない');
  // 集計の項目は、朝でも同じ
  for (const name of ['rcN', 'rcWin', 'serN', 'racerNone', 'vcWin']) m.rows.forEach((r, i) => assert.deepStrictEqual(r.f.map((f) => f[IDX[name]]), RUN.rows[i].f.map((f) => f[IDX[name]]), name));
});
t('記録のコース fc は、特徴量を作った時のコース（朝は枠）。印のコース c（展示の進入）とは別に残す', () => {
  // 展示の進入は 1 号艇と 2 号艇が入れ替わり、展示タイムは 3 艇だけ → 朝の組。特徴量のコースは枠、印のコースは展示の進入
  const up = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-l2-c-'));
  for (const k of ['programs', 'previews', 'results']) fs.mkdirSync(path.join(up, k));
  const ymd = '20260820', iso = '2026-08-20';
  const course = { 1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6 };
  const programs = [{ race_date: iso, race_stadium_number: 12, race_number: 1, race_closed_at: iso + ' 11:00:00', race_grade_number: 0, boats: [1, 2, 3, 4, 5, 6].map(boat) }];
  const previews = [{ race_date: iso, race_stadium_number: 12, race_number: 1,
    boats: [1, 2, 3, 4, 5, 6].map((n) => ({ racer_boat_number: n, racer_course_number: course[n], racer_start_timing: 0.1 + n / 100, racer_exhibition_time: n <= 3 ? 6.7 + n / 100 : 0 })) }];
  const results = [{ race_stadium_number: 12, race_number: 1, boats: [1, 2, 3, 4, 5, 6].map((n) => ({ racer_boat_number: n, racer_number: 4000 + n, racer_course_number: course[n], racer_place_number: n })) }];
  fs.writeFileSync(path.join(up, 'programs', ymd + '.json'), JSON.stringify({ programs }));
  fs.writeFileSync(path.join(up, 'previews', ymd + '.json'), JSON.stringify({ previews }));
  fs.writeFileSync(path.join(up, 'results', ymd + '.json'), JSON.stringify({ results }));
  const r = quietly(() => tool.runFeatures({ up, handbooks: [['20260101', HB_A]], from: ymd, to: ymd, form: emptyForm() }));
  assert.strictEqual(r.rows.length, 1);
  const row = r.rows[0];
  assert.strictEqual(row.m, 1, '展示タイムが 3 艇 = 朝');
  assert.deepStrictEqual(row.fc, [1, 2, 3, 4, 5, 6], '特徴量のコース = 枠');
  assert.deepStrictEqual(row.c, [2, 1, 3, 4, 5, 6], '印のコース = 展示の進入');
  // 当てはめは fc を読む（重みの組を選ぶコース）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-l2-c2-'));
  const file = path.join(dir, 'm.jsonl');
  quietly(() => tool.runFeatures({ up, handbooks: [['20260101', HB_A]], from: ymd, to: ymd, form: emptyForm(), out: file, bin: file.replace(/\.jsonl$/, '.f32') }));
  fs.writeFileSync(file + '.names.json', JSON.stringify(r.features));
  const rows = tool.readModelRows([file], 1, ymd, ymd);
  assert.strictEqual(rows.n, 1);
  assert.deepStrictEqual(Array.from(rows.c), [0, 1, 2, 3, 4, 5]);
});
t('--bin: 特徴量を Float32 のファイルに書く（記録と同じ順・1 レース 6 艇 × 項目）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-l2-bin-'));
  const bin = path.join(dir, 'x.f32');
  const r = features({ bin });
  assert.strictEqual(r.rows.length, 12);
  r.rows.forEach((row) => assert.strictEqual(row.f, undefined, 'ファイルに書く時は、記録に特徴量を入れない'));
  const buf = fs.readFileSync(bin);
  assert.strictEqual(buf.length, 12 * 6 * NB * 4);
  const x = new Float32Array(buf.buffer, buf.byteOffset, 12 * 6 * NB);
  let worst = 0;
  RUN.rows.forEach((row, i) => row.f.forEach((f, b) => f.forEach((v, k) => { worst = Math.max(worst, Math.abs(x[(i * 6 + b) * NB + k] - v)); })));
  assert.ok(worst < 1e-4, '記録の特徴量との差 ' + worst);
  assert.deepStrictEqual(r.rows.map((row) => [row.d, row.r, row.p]), RUN.rows.map((row) => [row.d, row.r, row.p]));
});
t('--dist: 3 連単 120 組の確率を書く（記録と同じ順・合計 1・1 着の確率と一致・アプリの買い目は上位の組）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-l2-dist-'));
  const file = path.join(dir, 'x.dist.f32');
  const r = features({ dist: file });
  assert.strictEqual(tool.TRIFECTA_ORDER.length, 120);
  assert.strictEqual(tool.TRIFECTA_ORDER[0], '1-2-3');
  assert.strictEqual(new Set(tool.TRIFECTA_ORDER).size, 120);
  const buf = fs.readFileSync(file);
  assert.strictEqual(buf.length, r.rows.length * 120 * 4);
  const x = new Float32Array(buf.buffer, buf.byteOffset, r.rows.length * 120);
  r.rows.forEach((row, i) => {
    const P = Array.from(x.subarray(i * 120, (i + 1) * 120));
    near(P.reduce((a, v) => a + v, 0), 1, 'レース ' + i + ' の合計', 1e-4);
    row.b.forEach((bn, k) => {
      const w = tool.TRIFECTA_ORDER.reduce((a, key, q) => a + (key.split('-')[0] === String(bn) ? P[q] : 0), 0);
      near(w, row.p[k], 'レース ' + i + ' の ' + bn + ' 号艇の 1 着', 2e-4);
    });
    // アプリの 3 連単の買い目（確率順）に結果がある時、その組は確率の上位 ntri 組の中にある
    if (row.tri >= 0) {
      const key = row.o3.join('-');
      const rank = P.filter((v) => v > P[tool.TRIFECTA_ORDER.indexOf(key)] + 1e-6).length;
      assert.ok(rank < row.ntri, 'レース ' + i + ' の ' + key + ' が上位 ' + row.ntri + ' 組に無い（' + rank + ' 位）');
    }
  });
  assert.strictEqual(tool.parseArgs(['features', '--dist', 'd.f32']).dist, 'd.f32');
});
t('重みを差し替えると、確率は変わるが特徴量は変わらない', () => {
  const alt = features({ weights: new Array(DIM).fill(0) });
  assert.deepStrictEqual(alt.rows.map((r) => r.f), RUN.rows.map((r) => r.f));
  assert.ok(alt.rows.some((r, i) => r.p.some((v, k) => Math.abs(v - RUN.rows[i].p[k]) > 1e-3)), '確率が変わらない');
  assert.throws(() => features({ weights: [1, 2, 3] }), new RegExp('重みは ' + DIM + ' 個'));
});
t('3 連単: アプリの買い目に実際の結果があれば、その位置', () => {
  for (const r of RUN.rows) {
    assert.ok(r.tri >= -1 && r.tri < 10);
    if (r.win === 1) assert.ok(r.tri >= 0, '1-2-3 が買い目に無い（1 号艇が本命のレース）');
    assert.deepStrictEqual(r.o3, r.win === 1 ? [1, 2, 3] : [2, 1, 3]);
    assert.strictEqual(r.nex, 5); assert.ok(r.ex >= -1 && r.ex < 5);
    assert.strictEqual(r.xp, null, '合成の結果に 2 連単の払戻は無い');
  }
});

console.log('[2 着・3 着の表を差し替えて流す]');
const zero6 = () => [0, 1, 2, 3, 4, 5].map(() => [0, 0, 0, 0, 0, 0]);
// 表は [組（0 = 展示あり・1 = 朝）][前の着のコース][自分のコース]
const baseOrder = () => ({ t2: [zero6(), zero6()], t3a: [zero6(), zero6()], t3b: [zero6(), zero6()], w2: new Array(DIM).fill(0), w3: new Array(DIM).fill(0) });
t('表の形の確認 (isOrderModel): 表は 2 組 × 6 × 6 が 3 つ、重みは 2 本', () => {
  const m = baseOrder();
  assert.ok(tool.isOrderModel(m, DIM));
  assert.ok(tool.isOrderModel(app.ORDER_MODEL, DIM), 'アプリに入っている表');
  assert.ok(!tool.isOrderModel(m, DIM + 1), '重みの数が違う');
  assert.ok(!tool.isOrderModel(null, DIM)); assert.ok(!tool.isOrderModel({}, DIM));
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { t3b: undefined }), DIM), '表が足りない');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { t2: zero6() }), DIM), '組に分かれていない表（前の形）');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { t2: [zero6()] }), DIM), '1 組だけ');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { t2: [zero6(), zero6().slice(0, 5)] }), DIM), '5 行');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { t3a: [zero6(), zero6().map((r, i) => (i === 2 ? r.slice(0, 5) : r))] }), DIM), '5 列の行');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { w3: m.w3.map((v, i) => (i === 7 ? NaN : v)) }), DIM), 'NaN');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { w2: [1, 2] }), DIM), '重みの長さが違う');
  assert.ok(!tool.isOrderModel(Object.assign({}, m, { t2: [zero6().map((r, i) => (i === 0 ? ['x', 0, 0, 0, 0, 0] : r)), zero6()] }), DIM), '数でない');
});
t('--order: 2 着・3 着の表を差し替えると、アプリの買い目が変わる。--no-order は Plackett–Luce', () => {
  // 「1 コースが 1 着なら 2 着は 2 コース・3 着は 3 コース」に決め打ち → 1-2-3 が買い目の先頭
  const hot = baseOrder(); hot.t2[0][0][1] = 30; hot.t3b[0][1][2] = 30;
  const a = features({ order: hot });
  a.rows.forEach((r) => { if (r.win === 1) assert.strictEqual(r.tri, 0, r.d + ' ' + r.r + 'R'); });
  // 「1 コースが 1 着なら 2 着に 2 コースは来ない」→ 1-2-3 は買い目に入らない
  const cold = baseOrder(); cold.t2[0][0][1] = -60;
  const b = features({ order: cold });
  b.rows.forEach((r) => { if (r.win === 1) assert.strictEqual(r.tri, -1, r.d + ' ' + r.r + 'R'); });
  // 朝の組の表だけを変えても、展示ありの買い目は変わらない（組を取り違えていない）
  const coldMorning = baseOrder(); coldMorning.t2[1][0][1] = -60;
  const zero = features({ order: baseOrder() });
  assert.deepStrictEqual(features({ order: coldMorning }).rows.map((r) => [r.tri, r.ex]), zero.rows.map((r) => [r.tri, r.ex]));
  // 朝の予想では、朝の組の表が効く
  features({ order: coldMorning, noPreviews: true }).rows.forEach((r) => { if (r.win === 1) assert.strictEqual(r.tri, -1, '朝 ' + r.d + ' ' + r.r + 'R'); });
  features({ order: cold, noPreviews: true }).rows.forEach((r) => { if (r.win === 1) assert.ok(r.tri >= 0, '朝に、展示ありの表が効いている'); });
  // 差し替えても、特徴量と 1 着の確率は変わらない
  assert.deepStrictEqual(a.rows.map((r) => [r.f, r.p]), RUN.rows.map((r) => [r.f, r.p]));
  // --no-order: 2 着・3 着の計算を使わない。差し替えた 2 つとは違う並びになる
  const n = features({ noOrder: true });
  assert.deepStrictEqual(n.rows.map((r) => r.p), RUN.rows.map((r) => r.p));
  assert.ok(n.rows.some((r, i) => r.tri !== a.rows[i].tri) && n.rows.some((r, i) => r.tri !== b.rows[i].tri));
  n.rows.forEach((r) => { if (r.win === 1) assert.ok(r.tri >= 0); });
  assert.throws(() => features({ order: hot, noOrder: true }), /一緒に使えない/);
  assert.throws(() => features({ order: Object.assign(baseOrder(), { w2: [1, 2, 3] }) }), /ORDER_MODEL の形/);
  assert.throws(() => features({ order: { t2: [zero6(), zero6()] } }), /ORDER_MODEL の形/);
});
t('集計なしの日は、2 着・3 着の表を使わない（Plackett–Luce）', () => {
  const cold = baseOrder(); cold.t2[0][0][1] = -60;
  const r = features({ form: null, order: cold });
  // 1 日目（集計なし）: 表が効かないので、1-2-3 は買い目に入る。2 日目からは入らない
  r.rows.slice(0, 3).forEach((row) => assert.ok(row.tri >= 0, '1 日目 ' + row.r + 'R'));
  r.rows.slice(3, 6).forEach((row) => assert.strictEqual(row.tri, -1, '2 日目 ' + row.r + 'R'));
});
// 外の艇が 2・3 着に来る結果を入れた 1 日（Plackett–Luce と表の計算で、買い目の並びが違ってくる）。2 連単の払戻つき
function buildUp2() {
  const up = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-l2-b-'));
  for (const k of ['programs', 'previews', 'results']) fs.mkdirSync(path.join(up, k));
  const ymd = '20260810', iso = '2026-08-10';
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
  return quietly(() => tool.runFeatures(Object.assign({ up: UP2, handbooks: [['20260101', HB_A]], from: '20260810', to: '20260810', form: emptyForm() }, over || {})));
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
  const hot6 = baseOrder();
  hot6.t2[0][0][1] = 30; hot6.t3b[0][1][5] = 30;      // 「1 コース → 2 コース → 6 コース」を先頭にする表
  const r1 = (run) => run.rows.find((r) => r.r === 1);      // 1R の結果は 1-2-6（6 号艇は確率がいちばん低い）
  const base = r1(features2());
  assert.strictEqual(base.p.indexOf(Math.min(...base.p)), 5, '6 号艇の確率がいちばん低い');
  assert.strictEqual(r1(features2({ order: hot6 })).tri, 0, '既定は確率順');
  assert.strictEqual(r1(features2({ order: hot6, betMethod: 'prob' })).tri, 0);
  assert.strictEqual(r1(features2({ order: hot6, betMethod: 'box' })).tri, -1, 'BOX は上位 4 艇だけ');
  assert.strictEqual(r1(features2({ order: hot6, betMethod: 'formation' })).tri, -1, 'フォーメーションの 3 着は上位 5 艇だけ');
  assert.strictEqual(r1(features2({ order: hot6, betMethod: 'auto' })).tri, 0, '自動は確率順');
  assert.throws(() => features2({ betMethod: 'ev' }), /--bet-method/);
  assert.strictEqual(tool.parseArgs(['features', '--bet-method', 'box']).betMethod, 'box');
});

console.log('[当てはめ (fit-model): 記録の読み方]');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-l2-io-'));
// 記録 (.jsonl) と特徴量 (.f32) を書く。rows = [{ 行, x: 6 艇 × 項目 }]
function writeModelFiles(file, names, rows) {
  const K = names.length;
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r.row)).join('\n') + '\n');
  const x = new Float32Array(rows.length * 6 * K);
  rows.forEach((r, i) => r.x.forEach((bx, b) => bx.forEach((v, k) => { x[(i * 6 + b) * K + k] = v; })));
  fs.writeFileSync(file.replace(/\.jsonl$/, '.f32'), Buffer.from(x.buffer));
  fs.writeFileSync(file + '.names.json', JSON.stringify(names));
}
t('readModelRows: 期間・6 艇・組・集計あり・コースがそろう行だけ。特徴量は、行の位置で読む', () => {
  const names = ['a', 'one'];
  // 特徴量の値 = 行の番号 × 100 + 艇 × 10 + 項目（読む位置を取り違えると値が合わない）
  const mk = (i, over) => ({
    row: Object.assign({ d: '20260815', s: 1, r: i + 1, b: [1, 2, 3, 4, 5, 6], win: 3, m: 0, fc: [1, 2, 3, 4, 5, 6], fo: 1, o3: [3, 1, 5] }, over || {}),
    x: [0, 1, 2, 3, 4, 5].map((b) => [i * 100 + b * 10, i * 100 + b * 10 + 1]),
  });
  const A = [
    mk(0),                                            // ○
    mk(1, { b: [1, 2, 3, 4, 5], fc: [1, 2, 3, 4, 5] }), // 5 艇
    mk(2, { m: 1 }),                                  // 朝の行
    mk(3, { fo: 0 }),                                 // 集計なし
    mk(4, { fc: [1, 2, 2, 4, 5, 6] }),                // コースが重なる
    mk(5, { d: '20250101' }),                         // 期間の外（前）
    mk(6, { fc: [2, 1, 3, 4, 6, 5], win: 1, o3: [1, 2] }), // ○（進入が入れ替わる・3 着なし）
    mk(7, { win: 9 }),                                // 1 着の艇が居ない
    mk(8, { o3: undefined, win: 6 }),                 // ○（着順の控えなし）
    mk(9, { d: '20270101' }),                         // 期間の外（後）
    mk(10, { fc: undefined }),                        // コースなし（前の形の記録）
    mk(11, { fc: [1, 2, 3, 4, 5, 7] }),               // コースが 7
  ];
  const B = [
    Object.assign(mk(0), { x: [0, 1, 2, 3, 4, 5].map(() => [-1, -1]) }),   // 同じレース（先のファイルの行を使う）
    mk(20, { r: 99, win: 2, o3: [2, 6, 4] }),                              // ○
  ];
  const fa = path.join(TMP, 'ra.jsonl'), fb = path.join(TMP, 'rb.jsonl');
  writeModelFiles(fa, names, A); writeModelFiles(fb, names, B);
  const got = tool.readModelRows([fa, fb], 0, '20260101', '20261231');
  assert.strictEqual(got.n, 4);
  assert.strictEqual(got.NB, 2); assert.deepStrictEqual(got.names, names);
  assert.deepStrictEqual(got.d, ['20260815', '20260815', '20260815', '20260815']);
  assert.deepStrictEqual(Array.from(got.win), [2, 0, 5, 1], '1 着の艇の位置');
  assert.deepStrictEqual(Array.from(got.sec), [0, 1, -1, 5], '2 着');
  assert.deepStrictEqual(Array.from(got.thi), [4, -1, -1, 3], '3 着');
  assert.deepStrictEqual(Array.from(got.c.subarray(0, 6)), [0, 1, 2, 3, 4, 5]);
  assert.deepStrictEqual(Array.from(got.c.subarray(6, 12)), [1, 0, 2, 3, 5, 4], 'コースは 0〜5');
  const xOf = (q) => Array.from(got.X.subarray(q * 12, q * 12 + 12));
  assert.deepStrictEqual(xOf(0), A[0].x.flat(), '先のファイルの行');
  assert.deepStrictEqual(xOf(1), A[6].x.flat(), '飛ばした行の分だけ、読む位置を進める');
  assert.deepStrictEqual(xOf(2), A[8].x.flat());
  assert.deepStrictEqual(xOf(3), B[1].x.flat(), '2 つ目のファイルは、そのファイルの中の位置');
  // 朝の組
  const morning = tool.readModelRows([fa, fb], 1, '20260101', '20261231');
  assert.strictEqual(morning.n, 1);
  assert.deepStrictEqual(Array.from(morning.X), A[2].x.flat());
  // 期間を広げると、外の行が入る
  assert.strictEqual(tool.readModelRows([fa, fb], 0, '20250101', '20261231').n, 5);
  assert.strictEqual(tool.readModelRows([fa, fb], 0, '20260101', '20271231').n, 5);
  assert.strictEqual(tool.readModelRows([fa], 0, '20280101', '20281231').n, 0);
});
t('eachLine: 大きなファイルを 1 行ずつ（最後の改行が無くても・空の行は飛ばす）', () => {
  const file = path.join(TMP, 'lines.txt');
  const big = 'x'.repeat(700000);
  fs.writeFileSync(file, 'a\n\n' + big + '\n' + big + 'y\nlast');
  const got = [];
  tool.eachLine(file, (l) => got.push(l.length > 10 ? l.length : l));
  assert.deepStrictEqual(got, ['a', 700000, 700001, 'last']);
});
t('stageData: 1 着は 6 艇から・2 着は 1 着の艇を除いた 5 艇から・3 着は 4 艇から（表の位置はコースで引く）', () => {
  // 2 レース・項目 2 つ。レース 0: 進入 2-1-3-4-5-6（1 号艇が 2 コース）、着順 3-1-5。レース 1: 枠なり、着順 2-6（3 着なし）
  const rows = {
    n: 2, NB: 2,
    X: Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]),
    c: Uint8Array.from([1, 0, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5]),
    win: Int32Array.from([2, 1]), sec: Int32Array.from([0, 5]), thi: Int32Array.from([4, -1]),
  };
  const s1 = tool.stageData(rows, 1);
  assert.strictEqual(s1.n, 2); assert.strictEqual(s1.A, 6); assert.strictEqual(s1.K, 2); assert.strictEqual(s1.tabSize, 36);
  assert.deepStrictEqual(Array.from(s1.y), [2, 1]);
  assert.deepStrictEqual(Array.from(s1.X), Array.from(rows.X));
  assert.deepStrictEqual(Array.from(s1.c), Array.from(rows.c));
  Array.from(s1.off).forEach((v, i) => near(v, Math.log(tool.COURSE_WIN_RATE[rows.c[i]]), 'オフセット ' + i, 1e-6));
  assert.deepStrictEqual(s1.tabs, []);
  const s2 = tool.stageData(rows, 2);
  assert.strictEqual(s2.n, 2); assert.strictEqual(s2.A, 5); assert.strictEqual(s2.off, null);
  // レース 0: 3 号艇（位置 2）を除く → 位置 0・1・3・4・5。2 着は位置 0 → 先頭
  assert.deepStrictEqual(Array.from(s2.y), [0, 4]);
  assert.deepStrictEqual(Array.from(s2.X.subarray(0, 10)), [0, 1, 2, 3, 6, 7, 8, 9, 10, 11]);
  assert.deepStrictEqual(Array.from(s2.c.subarray(0, 5)), [1, 0, 3, 4, 5]);
  // 表 = 1 着のコース（2 = 3 コース）× 6 + 自分のコース
  assert.deepStrictEqual(Array.from(s2.tabs[0].subarray(0, 5)), [2 * 6 + 1, 2 * 6 + 0, 2 * 6 + 3, 2 * 6 + 4, 2 * 6 + 5]);
  // レース 1: 2 号艇（位置 1・2 コース）を除く。2 着は位置 5 → 5 艇の中の 4 番目
  assert.deepStrictEqual(Array.from(s2.tabs[0].subarray(5, 10)), [1 * 6 + 0, 1 * 6 + 2, 1 * 6 + 3, 1 * 6 + 4, 1 * 6 + 5]);
  const s3 = tool.stageData(rows, 3);
  assert.strictEqual(s3.n, 1, '3 着の無いレースは使わない'); assert.strictEqual(s3.A, 4);
  // レース 0: 位置 2・0 を除く → 位置 1・3・4・5。3 着は位置 4 → 3 番目
  assert.deepStrictEqual(Array.from(s3.y), [2]);
  assert.deepStrictEqual(Array.from(s3.X), [2, 3, 6, 7, 8, 9, 10, 11]);
  assert.deepStrictEqual(Array.from(s3.c), [0, 3, 4, 5]);
  assert.deepStrictEqual(Array.from(s3.tabs[0]), [2 * 6 + 0, 2 * 6 + 3, 2 * 6 + 4, 2 * 6 + 5], '1 着のコース');
  assert.deepStrictEqual(Array.from(s3.tabs[1]), [1 * 6 + 0, 1 * 6 + 3, 1 * 6 + 4, 1 * 6 + 5], '2 着のコース（1 号艇 = 2 コース）');
  // keep で、使うレースを絞る
  assert.strictEqual(tool.stageData(rows, 1, (i) => i === 1).n, 1);
  assert.deepStrictEqual(Array.from(tool.stageData(rows, 1, (i) => i === 1).y), [1]);
  // 2 着が 1 着と同じ艇・3 着が重なる行は使わない
  const bad = Object.assign({}, rows, { sec: Int32Array.from([2, 5]), thi: Int32Array.from([4, 5]) });
  assert.strictEqual(tool.stageData(bad, 2).n, 1);
  assert.strictEqual(tool.stageData(bad, 3).n, 0);
  // レースごとの重み (rows.w): 使うレースの分だけ、同じ順で渡す。無ければ null（= どのレースも同じ重み）
  assert.strictEqual(s1.w, null); assert.strictEqual(s3.w, null);
  const wrows = Object.assign({}, rows, { w: Float64Array.from([0.3, 0.7]) });
  assert.deepStrictEqual(Array.from(tool.stageData(wrows, 1).w), [0.3, 0.7]);
  assert.deepStrictEqual(Array.from(tool.stageData(wrows, 2).w), [0.3, 0.7]);
  assert.deepStrictEqual(Array.from(tool.stageData(wrows, 3).w), [0.3], '3 着の無いレースの重みは入れない');
  assert.deepStrictEqual(Array.from(tool.stageData(wrows, 1, (i) => i === 1).w), [0.7], 'keep で絞ったレースの重み');
  // idx = 使うレースの、rows の中の番号（同じ順）。2 着の表の当てはめ直しで、レースの重みを引くのに使う
  assert.deepStrictEqual(Array.from(s1.idx), [0, 1]); assert.deepStrictEqual(Array.from(s2.idx), [0, 1]);
  assert.deepStrictEqual(Array.from(s3.idx), [0], '3 着の無いレースは入れない');
  assert.deepStrictEqual(Array.from(tool.stageData(rows, 2, (i) => i === 1).idx), [1], 'keep で絞ったレース');
  assert.deepStrictEqual(Array.from(tool.stageData(bad, 2).idx), [1], '2 着が 1 着と同じ艇のレース（0）は入れない');
});
t('新しいレースを重くする重み (recencyWeights): いちばん新しい日が 1・半減期ごとに半分。並びに依らない', () => {
  assert.strictEqual(tool.dayNumber('19700101'), 0);
  assert.strictEqual(tool.dayNumber('19700102'), 1);
  assert.strictEqual(tool.dayNumber('20240301') - tool.dayNumber('20240228'), 2, 'うるう年');
  assert.strictEqual(tool.dayNumber(20261129), tool.dayNumber('20261129'));
  assert.throws(() => tool.dayNumber('2026-11-29'), /YYYYMMDD/);
  // 半減期 3 年（365 × 3 = 1,095 日）: 1,095 日前 = 0.5、2,190 日前 = 0.25
  const d0 = tool.dayNumber('20261129');
  const back = (days) => new Date((d0 - days) * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
  const w = tool.recencyWeights([back(2190), '20261129', back(1095), back(365), '20261129'], 3);
  assert.ok(w instanceof Float64Array && w.length === 5);
  near(w[1], 1); near(w[4], 1); near(w[2], 0.5, '1,095 日前', 1e-12); near(w[0], 0.25, '2,190 日前', 1e-12);
  near(w[3], Math.pow(0.5, 1 / 3), '365 日前', 1e-12);
  // 半減期 1 年なら、365 日前が 0.5
  near(tool.recencyWeights(['20261129', back(365)], 1)[1], 0.5, '半減期 1 年', 1e-12);
  // いちばん新しい日は、渡したレースの中で決める（今日の日付ではない）
  near(tool.recencyWeights([back(1095), back(2190)], 3)[0], 1);
  near(tool.recencyWeights([back(1095), back(2190)], 3)[1], 0.5, '', 1e-12);
  for (const bad of [0, -1, NaN, Infinity, undefined, null]) assert.throws(() => tool.recencyWeights(['20261129'], bad), /半減期/);
});
t("blockWeights: 定数項は、いつも 1 の項目 'one' の重みに入れる", () => {
  const fit = { W: [[0.5, 0.1, -0.2], [1, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 3]], bias: [0.7, -0.3, 0, 0, 0, 1] };
  const got = tool.blockWeights(fit, ['a', 'one', 'b']);
  near(got[0][0], 0.5); near(got[0][1], 0.8); near(got[0][2], -0.2);
  near(got[1][1], -0.3); near(got[5][1], 1); near(got[5][2], 3);
  assert.deepStrictEqual(fit.W[0], [0.5, 0.1, -0.2], '当てはめの結果は書き換えない');
  assert.throws(() => tool.blockWeights(fit, ['a', 'b', 'c']), /'one'/);
});

console.log('[当てはめ (fit-model): 作ったデータから元の重みが戻る]');
// 1 着・2 着・3 着が「コースごとの重み + 表」の式どおりに決まるデータ。項目 = a・b（レース内で差が付く）・one・rare（まれな印）
const M_NAMES = ['a', 'one', 'b', 'rare'];
const tabOf = (seed, amp) => [0, 1, 2, 3, 4, 5].map((i) => [0, 1, 2, 3, 4, 5].map((j) => (i === j ? 0 : amp * Math.sin(seed + i * 1.7 + j * 2.3))));
const TRUTH = [
  // 展示あり: a の重みはコースで変わる（1 コース 1.4 … 6 コース 0.4）
  { w1: (c) => [1.4 - 0.2 * c, -0.6], w2: () => [-0.9, 0.5], w3: () => [0.5, 1.0], t2: tabOf(1, 0.8), t3a: tabOf(2, 0.6), t3b: tabOf(3, 0.6) },
  // 朝: 向きも大きさも違う値（組を取り違えると合わない）
  { w1: () => [-0.7, 0.9], w2: () => [0.6, -0.5], w3: () => [-1.0, -0.4], t2: tabOf(4, 0.8), t3a: tabOf(5, 0.6), t3b: tabOf(6, 0.6) },
];
// opt.date(n) = そのレースの日付、opt.truth(n) = そのレースの元の重み（どちらも無ければ、2 日に分けた同じ重みのデータ）
function synthModel(file, mode, nRaces, seed, opt) {
  const r = rng(seed), rows = [], o = opt || {};
  const pick = (w) => { const tot = w.reduce((a, v) => a + v, 0); let u = r() * tot; for (let i = 0; i < w.length; i++) { u -= w[i]; if (u <= 0) return i; } return w.length - 1; };
  for (let n = 0; n < nRaces; n++) {
    const T = o.truth ? o.truth(n) : TRUTH[mode];
    const c = [0, 1, 2, 3, 4, 5];
    if (r() < 0.3) { const a = Math.floor(r() * 5); [c[a], c[a + 1]] = [c[a + 1], c[a]]; }      // 3 割のレースは隣どうしが入れ替わる
    const x = c.map(() => [r() * 2 - 1, 1, r() * 2 - 1, 0]);
    if (n === 7 || n === 8) x[0][3] = 1;                                                        // まれな印: 2 艇だけ
    const u1 = c.map((ci, i) => Math.log(tool.COURSE_WIN_RATE[ci]) + T.w1(ci)[0] * x[i][0] + T.w1(ci)[1] * x[i][2]);
    const i1 = pick(softmax(u1));
    const i2 = pick(c.map((cj, j) => (j === i1 ? 0 : Math.exp(T.t2[c[i1]][cj] + T.w2(cj)[0] * x[j][0] + T.w2(cj)[1] * x[j][2]))));
    const i3 = pick(c.map((ck, k) => (k === i1 || k === i2 ? 0 : Math.exp(T.t3a[c[i1]][ck] + T.t3b[c[i2]][ck] + T.w3(ck)[0] * x[k][0] + T.w3(ck)[1] * x[k][2]))));
    rows.push({
      row: { d: o.date ? o.date(n) : n % 2 ? '20260816' : '20260815', s: (n % 24) + 1, r: Math.floor(n / 24) + 1, b: [1, 2, 3, 4, 5, 6], win: i1 + 1, m: mode, fc: c.map((v) => v + 1), fo: 1, o3: [i1 + 1, i2 + 1, i3 + 1] },
      x,
    });
  }
  writeModelFiles(file, M_NAMES, rows);
}
const MF = path.join(TMP, 'full.jsonl'), MM = path.join(TMP, 'morning.jsonl');
synthModel(MF, 0, 5000, 11);
synthModel(MM, 1, 5000, 12);
const M_LOG = [];
const MODEL = tool.runFitModel({ files: [MF], filesMorning: [MM], from: '20260101', to: '20261231', log: (s) => M_LOG.push(s) });
// アプリの並びでの位置: 先頭 + (組 × 6 + コース) × 項目の数 + 項目
const at = (w, mode, cc, k) => w[4 + (mode * 6 + cc) * 4 + k];
t('重みの並び: 先頭 4 個 + 12 組（展示あり × コース 1〜6、朝 × コース 1〜6）× 項目', () => {
  assert.strictEqual(MODEL.head, 4); assert.strictEqual(MODEL.nb, 4); assert.strictEqual(MODEL.dim, 4 + 12 * 4);
  assert.deepStrictEqual(MODEL.names, M_NAMES);
  for (const w of [MODEL.weights, MODEL.order.w2, MODEL.order.w3]) {
    assert.strictEqual(w.length, MODEL.dim);
    assert.deepStrictEqual(w.slice(0, 4), [0, 0, 0, 0], '先頭の 4 個は 0');
    assert.ok(w.every((v) => typeof v === 'number' && Number.isFinite(v)));
  }
  assert.ok(tool.isOrderModel(MODEL.order, MODEL.dim));
  assert.deepStrictEqual(MODEL.info.races, [5000, 5000]);
  assert.strictEqual(MODEL.info.period, '20260101〜20261231');
  assert.strictEqual(MODEL.info.loss.length, 2); assert.strictEqual(MODEL.info.loss[0].length, 3);
  // head を変えると、その分だけずれる
  const m0 = tool.runFitModel({ files: [MF], filesMorning: [MM], from: '20260101', to: '20261231', head: 0, maxIter: 5 });
  assert.strictEqual(m0.dim, 48); assert.strictEqual(m0.weights.length, 48);
});
t('1 着: 元の重みが戻る（コースごと・組ごと）', () => {
  for (const mode of [0, 1]) {
    for (let cc = 0; cc < 6; cc++) {
      const want = TRUTH[mode].w1(cc);
      // 6 コースは 1 着が少ないので粗い
      const tol = cc >= 4 ? 0.45 : 0.25;
      near(at(MODEL.weights, mode, cc, 0), want[0], '組 ' + mode + ' コース ' + (cc + 1) + ' の a', tol);
      near(at(MODEL.weights, mode, cc, 2), want[1], '組 ' + mode + ' コース ' + (cc + 1) + ' の b', tol);
    }
  }
  // コースで変わる重みを、コースごとに当てはめている（1 コース 1.4・4 コース 0.8）
  assert.ok(at(MODEL.weights, 0, 0, 0) - at(MODEL.weights, 0, 3, 0) > 0.25, [at(MODEL.weights, 0, 0, 0), at(MODEL.weights, 0, 3, 0)].join(' '));
  // 組を取り違えていない（a の向きが逆）
  assert.ok(at(MODEL.weights, 0, 1, 0) > 0.5 && at(MODEL.weights, 1, 1, 0) < -0.3);
});
t('2 着・3 着: 重みが戻る（1 着・2 着・3 着を取り違えていない）', () => {
  for (const mode of [0, 1]) {
    for (let cc = 0; cc < 4; cc++) {
      const w2 = TRUTH[mode].w2(cc), w3 = TRUTH[mode].w3(cc);
      near(at(MODEL.order.w2, mode, cc, 0), w2[0], '2 着・組 ' + mode + ' コース ' + (cc + 1) + ' の a', 0.3);
      near(at(MODEL.order.w2, mode, cc, 2), w2[1], '2 着・組 ' + mode + ' コース ' + (cc + 1) + ' の b', 0.3);
      near(at(MODEL.order.w3, mode, cc, 0), w3[0], '3 着・組 ' + mode + ' コース ' + (cc + 1) + ' の a', 0.35);
      near(at(MODEL.order.w3, mode, cc, 2), w3[1], '3 着・組 ' + mode + ' コース ' + (cc + 1) + ' の b', 0.35);
    }
  }
  // 展示あり・2 コース: a の向きは 1 着 +・2 着 −・3 着 +
  assert.ok(at(MODEL.weights, 0, 1, 0) > 0.5 && at(MODEL.order.w2, 0, 1, 0) < -0.5 && at(MODEL.order.w3, 0, 1, 0) > 0.2);
});
t('2 着・3 着の表: [組][前の着のコース][自分のコース]。元の表と向きが合う', () => {
  // 表は「自分のコースごとの定数項（重みの one）」と合わせて決まるので、列ごと・行ごとの差で比べる
  const dd = (t) => { const out = []; for (let a = 0; a < 3; a++) for (let b = 3; b < 6; b++) for (let a2 = a + 1; a2 < 3; a2++) for (let b2 = b + 1; b2 < 6; b2++) out.push(t[a][b] - t[a][b2] - t[a2][b] + t[a2][b2]); return out; };
  const corr = (x, y) => { const n = x.length, mx = x.reduce((s, v) => s + v, 0) / n, my = y.reduce((s, v) => s + v, 0) / n; let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; } return sxy / Math.sqrt(sxx * syy); };
  for (const mode of [0, 1]) {
    for (const k of ['t2', 't3a', 't3b']) {
      const got = MODEL.order[k][mode], want = TRUTH[mode][k];
      assert.strictEqual(got.length, 6); got.forEach((row) => assert.strictEqual(row.length, 6));
      const c = corr(dd(got), dd(want));
      assert.ok(c > 0.7, k + ' 組 ' + mode + ' の相関 ' + c.toFixed(2));
    }
    // 組を取り違えていない: もう一方の組の表とは合わない
    assert.ok(corr(dd(MODEL.order.t2[mode]), dd(TRUTH[1 - mode].t2)) < 0.6, 't2 組 ' + mode + ' が、もう一方の組の表と合う');
  }
});
t('まれな印（動く行が 0.2% に満たない項目）は、重み 0。記録に残す', () => {
  for (const mode of [0, 1]) for (let cc = 0; cc < 6; cc++) for (const w of [MODEL.weights, MODEL.order.w2, MODEL.order.w3]) assert.strictEqual(at(w, mode, cc, 3), 0, 'rare の重み');
  // 展示あり・1 着: 印の立った艇は 2 艇（どちらも位置 0）。そのコースで「まれな印」として記録される
  const rare = MODEL.info.rare[0][0];
  assert.ok(rare.length >= 1 && rare.every(([cc, name]) => name === 'rare' && cc >= 0 && cc <= 5), JSON.stringify(rare));
  assert.ok(M_LOG.some((s) => /まれな印（重み 0）: rare（コース /.test(s)), M_LOG.join('\n'));
  assert.ok(M_LOG.some((s) => /^展示あり: 5000 レース \/ 項目 4$/.test(s)) && M_LOG.some((s) => /^朝（展示なし）: 5000 レース \/ 項目 4$/.test(s)));
  assert.strictEqual(M_LOG.filter((s) => /着: 損失 /.test(s)).length, 6);
  assert.ok(!M_LOG.some((s) => /収束していない/.test(s)), '収束していない当てはめがある');
});
t('当てはめた重みで、作ったデータの 1 着をよく当てる（重みなしより良い）', () => {
  for (const [mode, file] of [[0, MF], [1, MM]]) {
    const rows = tool.readModelRows([file], mode, '20260101', '20261231');
    let ll = 0, ll0 = 0;
    for (let i = 0; i < rows.n; i++) {
      const u = [], u0 = [];
      for (let b = 0; b < 6; b++) {
        const cc = rows.c[i * 6 + b];
        let s = Math.log(tool.COURSE_WIN_RATE[cc]);
        u0.push(s);
        for (let k = 0; k < 4; k++) s += at(MODEL.weights, mode, cc, k) * rows.X[(i * 6 + b) * 4 + k];
        u.push(s);
      }
      ll -= Math.log(softmax(u)[rows.win[i]]); ll0 -= Math.log(softmax(u0)[rows.win[i]]);
    }
    near(ll / rows.n, MODEL.info.loss[mode][0], '記録した損失は、アプリの式（重み × 項目の和）で測った値', 2e-3);
    assert.ok(ll / rows.n < ll0 / rows.n - 0.05, '組 ' + mode + ': ' + ll / rows.n + ' / 重みなし ' + ll0 / rows.n);
  }
});
t('期間で絞る / レースの無い組・項目の数が違う組は例外', () => {
  const half = tool.runFitModel({ files: [MF], filesMorning: [MM], from: '20260815', to: '20260815', maxIter: 3 });
  assert.deepStrictEqual(half.info.races, [2500, 2500]);
  assert.throws(() => tool.runFitModel({ files: [MF], filesMorning: [MM], from: '20280101', to: '20281231' }), /展示ありのレースが無い/);
  assert.throws(() => tool.runFitModel({ files: [MF], filesMorning: [MF], from: '20260101', to: '20261231' }), /朝のレースが無い/);
  const other = path.join(TMP, 'other.jsonl');
  writeModelFiles(other, ['a', 'one'], [{ row: { d: '20260815', s: 1, r: 1, b: [1, 2, 3, 4, 5, 6], win: 1, m: 1, fc: [1, 2, 3, 4, 5, 6], fo: 1, o3: [1, 2, 3] }, x: [0, 1, 2, 3, 4, 5].map((b) => [b, 1]) }]);
  assert.throws(() => tool.runFitModel({ files: [MF], filesMorning: [other], from: '20260101', to: '20261231', maxIter: 3 }), /項目の数が違う/);
});

t('--half-life-years: 新しいレースを重く当てはめる（古いレースと新しいレースで逆の重みのデータ → 新しい方に寄る）', () => {
  // 前半 = 6 年前の日付・元の重みのまま / 後半 = 今年の日付・a と b の向きを逆にした重み
  const flip = (T) => ({ w1: (c) => T.w1(c).map((v) => -v), w2: (c) => T.w2(c).map((v) => -v), w3: (c) => T.w3(c).map((v) => -v), t2: T.t2, t3a: T.t3a, t3b: T.t3b });
  const N = 4000;
  const of = path.join(TMP, 'drift.jsonl'), om = path.join(TMP, 'drift_m.jsonl');
  const opt = (mode) => ({ date: (n) => (n < N / 2 ? '20200815' : '20260815'), truth: (n) => (n < N / 2 ? TRUTH[mode] : flip(TRUTH[mode])) });
  synthModel(of, 0, N, 21, opt(0));
  synthModel(om, 1, N, 22, opt(1));
  const args = { files: [of], filesMorning: [om], from: '20200101', to: '20261231' };
  const logs = [];
  const even = tool.runFitModel(args);
  const late = tool.runFitModel(Object.assign({ halfLifeYears: 0.5, log: (s) => logs.push(s) }, args));
  // 同じ重み: 打ち消し合って 0 に近い。新しい方を重く（6 年前の重みは 0.5^12 = 0.0002）: 後半の重み（向きが逆）が戻る
  for (const cc of [0, 1, 2]) {
    const want = TRUTH[0].w1(cc);
    assert.ok(Math.abs(at(even.weights, 0, cc, 0)) < 0.35, '同じ重み・コース ' + (cc + 1) + ': ' + at(even.weights, 0, cc, 0));
    // 後半は 2,000 レースなので粗い（±0.5）。向きが逆になっていることを見る
    near(at(late.weights, 0, cc, 0), -want[0], '新しい方を重く・コース ' + (cc + 1) + ' の a', 0.5);
    near(at(late.weights, 0, cc, 2), -want[1], '新しい方を重く・コース ' + (cc + 1) + ' の b', 0.5);
    assert.ok(at(late.weights, 0, cc, 0) < -0.5 && at(late.weights, 0, cc, 2) > 0.2, '向き');
    // 2 着・3 着にも同じ重みが掛かる（元の重みは 2 着 a = −0.9・3 着 a = +0.5 → 逆向き）
    near(at(late.order.w2, 0, cc, 0), -TRUTH[0].w2(cc)[0], '2 着・コース ' + (cc + 1), 0.5);
    near(at(late.order.w3, 0, cc, 0), -TRUTH[0].w3(cc)[0], '3 着・コース ' + (cc + 1), 0.5);
    // 朝の組にも掛かる
    near(at(late.weights, 1, cc, 0), -TRUTH[1].w1(cc)[0], '朝・コース ' + (cc + 1), 0.5);
  }
  // 後半だけで当てはめたものと、ほぼ同じ
  const only = tool.runFitModel(Object.assign({}, args, { from: '20260101' }));
  for (const cc of [0, 1, 2, 3]) near(at(late.weights, 0, cc, 0), at(only.weights, 0, cc, 0), '後半だけの当てはめと同じ・コース ' + (cc + 1), 0.02);
  // 記録: 半減期と、古いレースの重み・同じ重みに直した時のレース数（後半の 2,000 レース分とほぼ同じ）
  assert.strictEqual(late.info.halfLifeYears, 0.5);
  assert.strictEqual(even.info.halfLifeYears, null);
  assert.strictEqual(MODEL.info.halfLifeYears, null, '付けなければ、どのレースも同じ重み');
  const line = logs.filter((s) => /新しいレースを重く（半減期 0\.5 年）/.test(s));
  assert.strictEqual(line.length, 2, logs.join('\n'));
  assert.ok(/いちばん古いレースの重み 0\.000・同じ重みに直すと 200\d レース分/.test(line[0]), line[0]);
  // 半減期が長ければ、同じ重みの当てはめに近づく
  const slow = tool.runFitModel(Object.assign({ halfLifeYears: 1000 }, args));
  for (const cc of [0, 1, 2]) near(at(slow.weights, 0, cc, 0), at(even.weights, 0, cc, 0), '半減期 1,000 年・コース ' + (cc + 1), 0.01);
  assert.throws(() => tool.runFitModel(Object.assign({ halfLifeYears: 0 }, args)), /半減期/);
});

console.log('[2 着の表と定数項だけを当てはめ直す (refitTables・--t2-half-life-years。2026-12-04)]');
// 前半（6 年前の日付）と後半（今年）で、2 着の表だけが違うデータ。重みは同じ。
//   後半の表 = 乱数で作った別の表（tabOf は種を変えても似た形になる）+ 「1 コースの艇は 2 着に来にくい」
//   （列 0 を −0.6。2025 年からの本物の傾向に似せた）
const randTab = (seed) => { const r = rng(seed); return [0, 1, 2, 3, 4, 5].map((i) => [0, 1, 2, 3, 4, 5].map((j) => (i === j ? 0 : 1.6 * (r() - 0.5) - (j === 0 ? 0.6 : 0)))); };
const NEW_T2 = [randTab(71), randTab(72)];
const T2N = 6000, T2_OLD = '20200815', T2_NEW = '20260815';
const T2F = path.join(TMP, 'drift_t2.jsonl'), T2M = path.join(TMP, 'drift_t2_m.jsonl');
const t2opt = (mode) => ({ date: (n) => (n < T2N / 2 ? T2_OLD : T2_NEW), truth: (n) => (n < T2N / 2 ? TRUTH[mode] : Object.assign({}, TRUTH[mode], { t2: NEW_T2[mode] })) });
synthModel(T2F, 0, T2N, 31, t2opt(0));
synthModel(T2M, 1, T2N, 32, t2opt(1));
// 表の比べ方: 4 つの升がどれも対角でない「2 重の差」（行ごとの定数と、自分のコースの定数項で決まらない分を除く）
const ddAll = (t) => {
  const out = [];
  for (let a = 0; a < 6; a++) for (let a2 = a + 1; a2 < 6; a2++) for (let b = 0; b < 6; b++) for (let b2 = b + 1; b2 < 6; b2++) {
    if (a === b || a === b2 || a2 === b || a2 === b2) continue;
    out.push(t[a][b] - t[a][b2] - t[a2][b] + t[a2][b2]);
  }
  return out;
};
const corrOf = (x, y) => { const n = x.length, mx = x.reduce((s, v) => s + v, 0) / n, my = y.reduce((s, v) => s + v, 0) / n; let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; } return sxy / Math.sqrt(sxx * syy); };
const as6 = (T) => [0, 1, 2, 3, 4, 5].map((i) => T.slice(i * 6, i * 6 + 6));
// 当てはめの形（定数項 bias + 重み W・x + 表 T）で、2 着の確率を出す（data = stageData の戻り値）
function stageProbs(data, W, bias, T) {
  const P = new Float64Array(data.n * data.A);
  for (let q = 0; q < data.n; q++) {
    const u = [];
    for (let a = 0; a < data.A; a++) {
      const r = q * data.A + a, cc = data.c[r];
      let s = bias[cc] + (data.off ? data.off[r] : 0);
      for (let k = 0; k < data.K; k++) s += W[cc][k] * data.X[r * data.K + k];
      data.tabs.forEach((col, ti) => { s += T[ti][col[r]]; });
      u.push(s);
    }
    softmax(u).forEach((p, a) => { P[q * data.A + a] = p; });
  }
  return P;
}
const meanNll = (data, P, pick) => { let s = 0, n = 0; for (let q = 0; q < data.n; q++) { if (!pick(q)) continue; s -= Math.log(P[q * data.A + data.y[q]]); n++; } return s / n; };
t('refitTables: 重みは固めたまま、表と定数項だけを当てはめ直す（同じ重みなら元と同じ所・後半だけなら後半の表）', () => {
  const rows = tool.readModelRows([T2F], 0, '20200101', '20261231');
  const data = tool.stageData(rows, 2);
  const fit = fitByCourse(data, { l2: tool.FIT_L2, maxIter: 1500 });
  const keep = JSON.stringify({ W: fit.W, bias: fit.bias, T: fit.T });
  const late = (q) => rows.d[data.idx[q]] === T2_NEW, early = (q) => !late(q);
  const P0 = stageProbs(data, fit.W, fit.bias, fit.T);
  // 同じ重み → 元の当てはめと同じ所（重みを固めた時の、表と定数項のいちばん良い所 = 元の答え）
  const same = tool.refitTables(fit, data, new Float64Array(data.n).fill(1));
  assert.deepStrictEqual(same.W, fit.W, '重みは変えない');
  assert.ok(same.refit.converged, '当てはめ直しが収束していない');
  near(same.refit.loss, fit.loss, '同じ重みの損失', 1e-5);
  const Ps = stageProbs(data, same.W, same.bias, same.T);
  let dmax = 0;
  for (let i = 0; i < Ps.length; i++) dmax = Math.max(dmax, Math.abs(Ps[i] - P0[i]));
  assert.ok(dmax < 2e-3, '同じ重みで確率が変わった: ' + dmax);
  assert.strictEqual(JSON.stringify({ W: fit.W, bias: fit.bias, T: fit.T }), keep, '渡した fit を書き換えない');
  // 後半だけ（前半の重み 0）→ 後半の表に寄る。損失 = 後半のレースを、返した形（bias + W・x + T）で測った値
  const r = tool.refitTables(fit, data, Float64Array.from(data.idx, (i) => (rows.d[i] === T2_NEW ? 1 : 0)));
  assert.deepStrictEqual(r.W, fit.W, '重みは変えない');
  assert.strictEqual(r.T.length, 1); assert.strictEqual(r.T[0].length, 36);
  const Pr = stageProbs(data, r.W, r.bias, r.T);
  near(meanNll(data, Pr, late), r.refit.loss, '後半の損失', 1e-8);
  assert.ok(meanNll(data, Pr, late) < meanNll(data, P0, late) - 0.02, '後半: ' + meanNll(data, Pr, late) + ' / 元 ' + meanNll(data, P0, late));
  assert.ok(meanNll(data, Pr, early) > meanNll(data, P0, early) + 0.05, '前半は悪くなる（前半の表から離れた）');
  const cNew = corrOf(ddAll(as6(r.T[0])), ddAll(NEW_T2[0])), cOld = corrOf(ddAll(as6(r.T[0])), ddAll(TRUTH[0].t2));
  const cBase = corrOf(ddAll(as6(fit.T[0])), ddAll(NEW_T2[0]));
  assert.ok(cNew > 0.9 && cNew > cOld + 0.3 && cNew > cBase + 0.1, '後半の表 ' + cNew.toFixed(2) + ' / 前半の表 ' + cOld.toFixed(2) + ' / 元の当てはめ ' + cBase.toFixed(2));
  // 1 着（表なし・オフセット = コースの事前分布）にも使える。同じ重みなら定数項は変わらない（オフセットを入れ忘れると、事前分布の分だけずれる）
  const d1 = tool.stageData(rows, 1);
  const f1 = fitByCourse(d1, { l2: tool.FIT_L2, maxIter: 1500 });
  const r1 = tool.refitTables(f1, d1, new Float64Array(d1.n).fill(1));
  assert.deepStrictEqual(r1.T, []);
  r1.bias.forEach((b, cc) => near(b, f1.bias[cc], '1 着・定数項 ' + cc, 2e-3));
});
// アプリの式（表 + 2 着の重み × 項目。定数項は one の重み）で、後半のレースの 2 着の −log p の平均。pick(i) = 数えるレース
function lateNll2(order, mode, rows, pick) {
  let s = 0, n = 0;
  for (let i = 0; i < rows.n; i++) {
    if (rows.d[i] !== T2_NEW || rows.sec[i] < 0 || rows.sec[i] === rows.win[i] || (pick && !pick(i))) continue;
    const ci = rows.c[i * 6 + rows.win[i]], alt = [], u = [];
    for (let b = 0; b < 6; b++) {
      if (b === rows.win[i]) continue;
      const cb = rows.c[i * 6 + b];
      let v = order.t2[mode][ci][cb];
      for (let k = 0; k < 4; k++) v += at(order.w2, mode, cb, k) * rows.X[(i * 6 + b) * 4 + k];
      alt.push(b); u.push(v);
    }
    s -= Math.log(softmax(u)[alt.indexOf(rows.sec[i])]); n++;
  }
  return s / n;
}
t('--t2-half-life-years: 2 着の表と定数項だけを、新しいレースに寄せる（1 着・3 着と、2 着の重みは同じ）', () => {
  const args = { files: [T2F], filesMorning: [T2M], from: '20200101', to: '20261231' };
  const base = tool.runFitModel(args);
  const logs = [];
  const rt = tool.runFitModel(Object.assign({ t2HalfLifeYears: 0.5, log: (s) => logs.push(s) }, args));
  assert.deepStrictEqual(rt.weights, base.weights, '1 着の重みは同じ');
  for (const k of ['w3', 't3a', 't3b']) assert.deepStrictEqual(rt.order[k], base.order[k], k + ' は同じ');
  // 2 着の重み: 変わるのは定数項（いつも 1 の項目 one の重み）だけ
  const ONE = M_NAMES.indexOf('one');
  let moved = 0;
  for (const mode of [0, 1]) for (let cc = 0; cc < 6; cc++) for (let k = 0; k < 4; k++) {
    if (k === ONE) moved = Math.max(moved, Math.abs(at(rt.order.w2, mode, cc, k) - at(base.order.w2, mode, cc, k)));
    else assert.strictEqual(at(rt.order.w2, mode, cc, k), at(base.order.w2, mode, cc, k), '2 着の重み 組 ' + mode + ' コース ' + (cc + 1) + ' 項目 ' + k);
  }
  assert.ok(moved > 0.05, '定数項が動いていない: ' + moved);
  assert.ok(tool.isOrderModel(rt.order, rt.dim));
  // アプリの式（表 + 2 着の重み × 項目。定数項は one の重み）で、後半のレースの 2 着の損失を測る:
  //   当てはめ直した方が良い / ログの損失（重み 0.5^12 の前半を含む）とほぼ同じ / 表は後半の表に寄る
  const losses = logs.map((s) => /^ {5}表と定数項を当てはめ直した（半減期 0\.5 年）: 損失 (\d+\.\d{4})（\d+ 回）$/.exec(s)).filter(Boolean).map((m) => +m[1]);
  assert.strictEqual(losses.length, 2, logs.join('\n'));
  for (const [mode, file] of [[0, T2F], [1, T2M]]) {
    const rows = tool.readModelRows([file], mode, '20200101', '20261231');
    const nll = (order) => lateNll2(order, mode, rows);
    const lr = nll(rt.order), lb = nll(base.order);
    assert.ok(lr < lb - 0.02, '組 ' + mode + ': 当てはめ直し ' + lr + ' / 元 ' + lb);
    near(lr, losses[mode], '組 ' + mode + ' のログの損失', 3e-4);
    const c = corrOf(ddAll(rt.order.t2[mode]), ddAll(NEW_T2[mode]));
    assert.ok(c > 0.85 && c > corrOf(ddAll(base.order.t2[mode]), ddAll(NEW_T2[mode])) + 0.1, '組 ' + mode + ' の表 ' + c.toFixed(2));
  }
  // 記録
  assert.strictEqual(rt.info.t2HalfLifeYears, 0.5);
  assert.strictEqual(base.info.t2HalfLifeYears, null); assert.strictEqual(MODEL.info.t2HalfLifeYears, null, '付けなければ当てはめ直さない');
  assert.strictEqual(rt.info.halfLifeYears, null, '重み全体の半減期とは別');
  // 使うレースを絞った時（keep = 偶数番目だけ）も、レースの重みは、そのレースの日付で引く（絞った後の並びの番号で引くと、
  //   前半の重みが後半のレースに付いて、表が後半に寄らない）
  const keep = (i) => i % 2 === 0;
  const baseK = tool.runFitModel(Object.assign({ keep }, args)), rtK = tool.runFitModel(Object.assign({ keep, t2HalfLifeYears: 0.5 }, args));
  for (const [mode, file] of [[0, T2F], [1, T2M]]) {
    const rows = tool.readModelRows([file], mode, '20200101', '20261231');
    const lr = lateNll2(rtK.order, mode, rows, keep), lb = lateNll2(baseK.order, mode, rows, keep);
    assert.ok(lr < lb - 0.02, '絞った時・組 ' + mode + ': 当てはめ直し ' + lr + ' / 元 ' + lb);
  }
  // 半減期が長ければ、当てはめ直さない時とほぼ同じ（確率で比べる。表は行ごとの定数が決まらない）
  const slow = tool.runFitModel(Object.assign({ t2HalfLifeYears: 1000 }, args));
  for (const mode of [0, 1]) {
    const dSlow = ddAll(slow.order.t2[mode]), dBase = ddAll(base.order.t2[mode]);
    dSlow.forEach((v, i) => near(v, dBase[i], '半減期 1,000 年・組 ' + mode, 0.02));
  }
  assert.throws(() => tool.runFitModel(Object.assign({ t2HalfLifeYears: 0, maxIter: 3 }, args)), /半減期/);
});

console.log('[アプリのソースにする (emit)]');
t('emitWeightsModule: 読み込むと、アプリの L2_INIT_WEIGHTS（同じ配列）に値が入り、ORDER_MODEL が置かれる', () => {
  const src = tool.emitWeightsModule(MODEL);
  assert.ok(/^\/\/ 自動生成: scripts\/fit_l2_weights\.mjs emit。手で直さない/.test(src));
  assert.ok(src.includes('先頭 4 個 + 12 組（展示あり × コース 1〜6、朝 × コース 1〜6）× 4 項目 = 52 個'));
  assert.ok(src.includes('当てはめ: 20260101〜20261231（展示あり 5000・朝 5000 レース）。\n'), '同じ重みの当てはめには、半減期を書かない');
  assert.ok(!src.includes('半減期'));
  const srcHl = tool.emitWeightsModule(Object.assign({}, MODEL, { info: Object.assign({}, MODEL.info, { halfLifeYears: 3 }) }));
  assert.ok(srcHl.includes('当てはめ: 20260101〜20261231（展示あり 5000・朝 5000 レース）。新しいレースを重く（半減期 3 年）。\n'));
  const srcT2 = tool.emitWeightsModule(Object.assign({}, MODEL, { info: Object.assign({}, MODEL.info, { halfLifeYears: 3, t2HalfLifeYears: 1 }) }));
  assert.ok(srcT2.includes('新しいレースを重く（半減期 3 年）。2 着の表と定数項は、重みを固めて、もっと新しいレースに寄せて当てはめ直した（半減期 1 年）。\n'));
  assert.ok(!srcHl.includes('2 着の表と定数項は'));
  const r3 = (v) => { const x = Math.round(v * 1000) / 1000; return Object.is(x, -0) ? 0 : x; };
  // アプリと同じ順: 先に空の配列があり（assets/app.js）、あとからこのファイルが値を入れる。
  //   アプリでは、このファイルは関数の中に包まれて読み込まれる（build が IIFE にする）ので、ここでも包む
  //   （包まないと、var の ORDER_MODEL がそのままグローバルになり、置き忘れを見つけられない）
  const wrap = (code) => '(function () {' + code + '\n})();';
  const init = [];
  const ctx = vm.createContext({ L2_INIT_WEIGHTS: init });
  ctx.globalThis = ctx;
  vm.runInContext(wrap(src), ctx);
  assert.strictEqual(ctx.L2_INIT_WEIGHTS, init, '同じ配列に入れる（l2weights が指している配列）');
  assert.ok(ctx.ORDER_MODEL && Array.isArray(ctx.ORDER_MODEL.w2), 'ORDER_MODEL を globalThis に置く');
  assert.deepStrictEqual(init, MODEL.weights.map(r3));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.ORDER_MODEL)), {
    t2: MODEL.order.t2.map((g) => g.map((row) => row.map(r3))), t3a: MODEL.order.t3a.map((g) => g.map((row) => row.map(r3))),
    t3b: MODEL.order.t3b.map((g) => g.map((row) => row.map(r3))), w2: MODEL.order.w2.map(r3), w3: MODEL.order.w3.map(r3),
  });
  assert.ok(tool.isOrderModel(ctx.ORDER_MODEL, 52));
  // 前の値が入っていても、入れ替える
  const again = [9, 9, 9];
  const ctx2 = vm.createContext({ L2_INIT_WEIGHTS: again });
  ctx2.globalThis = ctx2;
  vm.runInContext(wrap(src), ctx2);
  assert.strictEqual(again.length, 52);
  // 配列が無ければ、置く
  const ctx3 = vm.createContext({});
  ctx3.globalThis = ctx3;
  vm.runInContext(wrap(src), ctx3);
  assert.deepStrictEqual(Array.from(ctx3.L2_INIT_WEIGHTS), MODEL.weights.map(r3));
  assert.ok(tool.isOrderModel(ctx3.ORDER_MODEL, 52));
  // −0 を書かない・小数 3 桁
  assert.ok(!/-0[,\]]/.test(src), '-0 が出ている');
  const m = { head: 1, nb: 0, weights: [-0.0001, 1.23456, -2.5], order: { t2: [zero6(), zero6()], t3a: [zero6(), zero6()], t3b: [zero6(), zero6()], w2: [0, 0, 0], w3: [0, 0, 0] } };
  assert.ok(tool.emitWeightsModule(m).includes('var L2_WEIGHTS = [0, 1.235, -2.5];'));
});
t('アプリに入っている重み (src/analysis/l2_weights.js) は、この道具の出力の形', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'analysis', 'l2_weights.js'), 'utf8');
  assert.ok(/^\/\/ 自動生成: scripts\/fit_l2_weights\.mjs emit。手で直さない/.test(src));
  assert.ok(src.includes('先頭 ' + HEAD + ' 個 + 12 組（展示あり × コース 1〜6、朝 × コース 1〜6）× ' + NB + ' 項目 = ' + DIM + ' 個'), '重みの数の説明');
  assert.ok(/当てはめ: \d{8}〜\d{8}（展示あり \d+・朝 \d+ レース）。新しいレースを重く（半減期 3 年）。/.test(src), '当てはめの期間とレース数・半減期');
  // 2 着の表は、直近に寄せて当てはめ直したもの（2026-12-04。--t2-half-life-years 1。付け忘れると 2 着の見すぎが戻る）
  assert.ok(src.includes('2 着の表と定数項は、重みを固めて、もっと新しいレースに寄せて当てはめ直した（半減期 1 年）。'), '2 着の表の当てはめ直し');
  const ctx = vm.createContext({ L2_INIT_WEIGHTS: [] });
  ctx.globalThis = ctx;
  vm.runInContext('(function () {' + src + '\n})();', ctx);
  assert.strictEqual(ctx.L2_INIT_WEIGHTS.length, DIM);
  assert.ok(tool.isOrderModel(ctx.ORDER_MODEL, DIM));
  // ビルドしたアプリの値と同じ（src を直してビルドし忘れていない）
  assert.deepStrictEqual(Array.from(ctx.L2_INIT_WEIGHTS), Array.from(app.L2_INIT_WEIGHTS));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.ORDER_MODEL)), JSON.parse(JSON.stringify(app.ORDER_MODEL)));
  // 先頭の 4 個は 0（組とコースの印の分。重みは組の中に入れる）
  assert.deepStrictEqual(Array.from(ctx.L2_INIT_WEIGHTS).slice(0, HEAD), new Array(HEAD).fill(0));
});

console.log('[記録からの集計 (eval)]');
function writeRows(file, rows) { fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); }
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
  assert.strictEqual(r.exacta, null, '2 連単の欄が無い記録');
  assert.throws(() => tool.evalRows(file, '20270101', '20271231'), /レースが無い/);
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
});

console.log('[引数とコマンド]');
t('引数: --handbook は <YYYYMMDD>:<json>。集計・重み・朝・ファイルの指定。知らない引数は例外', () => {
  const a = tool.parseArgs(['features', '--up', 'u', '--out', 'o', '--bin', 'o.f32', '--handbook', '20260501:a/b:c.json', '--handbook', '20261101:d.json', '--from', '20260601', '--to', '20261128',
    '--weights', 'w.json', '--form', 's.json', '--form-out', 'e.json', '--form-lag', '2', '--model', 'm.json', '--no-previews']);
  assert.deepStrictEqual(a.handbooks, [['20260501', 'a/b:c.json'], ['20261101', 'd.json']]);
  assert.strictEqual(a.cmd, 'features'); assert.strictEqual(a.up, 'u'); assert.strictEqual(a.out, 'o'); assert.strictEqual(a.bin, 'o.f32'); assert.strictEqual(a.weightsFile, 'w.json');
  assert.strictEqual(a.from, '20260601'); assert.strictEqual(a.to, '20261128');
  assert.strictEqual(a.formFile, 's.json'); assert.strictEqual(a.formOut, 'e.json'); assert.strictEqual(a.formLag, 2); assert.strictEqual(a.modelFile, 'm.json');
  assert.strictEqual(a.noPreviews, true); assert.strictEqual(a.noOrder, undefined);
  const b = tool.parseArgs(['fit-model', '--in', 'x,y', '--in-morning', 'z', '--save', 's.json']);
  assert.strictEqual(b.in, 'x,y'); assert.strictEqual(b.inMorning, 'z'); assert.strictEqual(b.save, 's.json');
  assert.strictEqual(b.from, '20000101'); assert.strictEqual(b.to, '20991231');
  assert.strictEqual(b.halfLifeYears, undefined);
  assert.strictEqual(tool.parseArgs(['fit-model', '--half-life-years', '3']).halfLifeYears, 3);
  assert.strictEqual(tool.parseArgs(['fit-model', '--half-life-years', '1.5']).halfLifeYears, 1.5);
  for (const bad of ['0', '-2', 'x']) assert.throws(() => tool.parseArgs(['fit-model', '--half-life-years', bad]), /--half-life-years は正の数/);
  assert.throws(() => tool.parseArgs(['fit-model', '--half-life-years']), /--half-life-years は正の数/);
  assert.strictEqual(b.t2HalfLifeYears, undefined);
  assert.strictEqual(tool.parseArgs(['fit-model', '--t2-half-life-years', '1']).t2HalfLifeYears, 1);
  assert.strictEqual(tool.parseArgs(['fit-model', '--t2-half-life-years', '0.5']).t2HalfLifeYears, 0.5);
  for (const bad of ['0', '-1', 'x']) assert.throws(() => tool.parseArgs(['fit-model', '--t2-half-life-years', bad]), /--t2-half-life-years は正の数/);
  assert.throws(() => tool.parseArgs(['fit-model', '--t2-half-life-years']), /--t2-half-life-years は正の数/);
  const c = tool.parseArgs(['features', '--order', 'm.json', '--no-order']);
  assert.strictEqual(c.orderFile, 'm.json'); assert.strictEqual(c.noOrder, true);
  assert.throws(() => tool.parseArgs(['features', '--handbook', 'a.json']), /--handbook/);
  assert.throws(() => tool.parseArgs(['fit-model', '--nope']), /知らない引数/);
  assert.throws(() => tool.main(['what']), /usage/);
  assert.throws(() => tool.main(['fit']), /usage/, '前の当てはめ (fit) は無くなった');
  assert.throws(() => tool.main(['fit-order']), /usage/, '前の当てはめ (fit-order) は無くなった');
  assert.throws(() => tool.main(['features', '--up', 'u']), /--up と --out/);
  assert.throws(() => tool.main(['fit-model', '--in', 'x']), /--in-morning/);
  assert.throws(() => tool.main(['emit', '--model', 'm.json']), /--model <json> と --out/);
  assert.throws(() => tool.main(['eval']), /--in/);
});
t('コマンド: features（展示あり・朝）→ fit-model → emit → その重みで features。ひととおり通る', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-l2-cli-'));
  const hb = path.join(dir, 'hb.json'), st = path.join(dir, 'state.json');
  fs.writeFileSync(hb, JSON.stringify({ racers: HB_A }));
  fs.writeFileSync(st, JSON.stringify(emptyForm()));
  const full = path.join(dir, 'full.jsonl'), morning = path.join(dir, 'morning.jsonl'), model = path.join(dir, 'model.json'), js = path.join(dir, 'l2_weights.js');
  const common = ['--up', UP, '--handbook', '20260101:' + hb, '--form', st, '--from', '20260801', '--to', '20260804'];
  let r1, r2, m, e, r3, ev;
  quietly(() => {
    r1 = tool.main(['features', ...common, '--out', full, '--bin', full.replace(/\.jsonl$/, '.f32')]);
    r2 = tool.main(['features', ...common, '--no-previews', '--out', morning, '--bin', morning.replace(/\.jsonl$/, '.f32')]);
    m = tool.main(['fit-model', '--in', full, '--in-morning', morning, '--from', '20260801', '--to', '20260804', '--save', model]);
    e = tool.main(['emit', '--model', model, '--out', js]);
    r3 = tool.main(['features', ...common, '--model', model, '--out', path.join(dir, 'again.jsonl')]);
    ev = tool.main(['eval', '--in', full, '--from', '20260802', '--to', '20260803']);
  });
  assert.strictEqual(r1.races, 12); assert.strictEqual(r2.races, 12);
  const lines = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(lines(full).length, 12);
  assert.ok(lines(full).every((r) => r.m === 0 && r.fo === 1 && r.f === undefined) && lines(morning).every((r) => r.m === 1));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(full + '.names.json', 'utf8')), RUN.features);
  assert.strictEqual(fs.statSync(full.replace(/\.jsonl$/, '.f32')).size, 12 * 6 * NB * 4);
  // 当てはめ: アプリの並びの重み
  assert.strictEqual(m.dim, DIM); assert.strictEqual(m.head, HEAD); assert.strictEqual(m.nb, NB);
  assert.deepStrictEqual(m.info.races, [12, 12]);
  assert.strictEqual(m.info.halfLifeYears, null);
  // --half-life-years を付けると、記録に残り、emit の見出しに出る
  let mh;
  quietly(() => {
    mh = tool.main(['fit-model', '--in', full, '--in-morning', morning, '--from', '20260801', '--to', '20260804', '--half-life-years', '3', '--save', path.join(dir, 'model_hl.json')]);
    tool.main(['emit', '--model', path.join(dir, 'model_hl.json'), '--out', path.join(dir, 'hl.js')]);
  });
  assert.strictEqual(mh.info.halfLifeYears, 3);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'model_hl.json'), 'utf8')).info.halfLifeYears, 3);
  assert.ok(fs.readFileSync(path.join(dir, 'hl.js'), 'utf8').includes('新しいレースを重く（半減期 3 年）'));
  assert.ok(!fs.readFileSync(js, 'utf8').includes('半減期'));
  assert.strictEqual(m.info.t2HalfLifeYears, null); assert.strictEqual(mh.info.t2HalfLifeYears, null);
  // --t2-half-life-years: 2 着の表を当てはめ直す。記録に残り、emit の見出しに出る。1 着・3 着の重みは変わらない
  let mt;
  const tlog = [];
  quietly(() => {
    mt = tool.main(['fit-model', '--in', full, '--in-morning', morning, '--from', '20260801', '--to', '20260804', '--half-life-years', '3', '--t2-half-life-years', '0.01', '--save', path.join(dir, 'model_t2.json')]);
    tool.main(['emit', '--model', path.join(dir, 'model_t2.json'), '--out', path.join(dir, 't2.js')]);
  }, tlog);
  assert.strictEqual(mt.info.t2HalfLifeYears, 0.01);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'model_t2.json'), 'utf8')).info.t2HalfLifeYears, 0.01);
  assert.ok(fs.readFileSync(path.join(dir, 't2.js'), 'utf8').includes('新しいレースを重く（半減期 3 年）。2 着の表と定数項は、重みを固めて、もっと新しいレースに寄せて当てはめ直した（半減期 0.01 年）。'));
  assert.ok(!fs.readFileSync(path.join(dir, 'hl.js'), 'utf8').includes('2 着の表と定数項は'));
  assert.strictEqual(tlog.filter((s) => /表と定数項を当てはめ直した（半減期 0\.01 年）: 損失 /.test(s)).length, 2, tlog.join('\n'));
  assert.deepStrictEqual(mt.weights, mh.weights); assert.deepStrictEqual(mt.order.w3, mh.order.w3);
  assert.deepStrictEqual(mt.order.t3a, mh.order.t3a); assert.deepStrictEqual(mt.order.t3b, mh.order.t3b);
  assert.notDeepStrictEqual(mt.order.t2, mh.order.t2, '2 着の表が当てはめ直されていない');
  const saved = JSON.parse(fs.readFileSync(model, 'utf8'));
  assert.strictEqual(saved.weights.length, DIM); assert.ok(tool.isOrderModel(saved.order, DIM));
  assert.deepStrictEqual(saved.names, RUN.features);
  // emit: 読み込める形
  assert.strictEqual(e.weights.length, DIM);
  const ctx = vm.createContext({ L2_INIT_WEIGHTS: [] });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(js, 'utf8'), ctx);
  assert.strictEqual(ctx.L2_INIT_WEIGHTS.length, DIM);
  // --model: 重みと表を差し替えて流す（特徴量は同じ・確率は変わる）
  assert.strictEqual(r3.races, 12);
  const again = lines(path.join(dir, 'again.jsonl'));
  // 同じ入力（期別成績は HB_A だけ）を、配った重みで流したもの。ファイルを通すと −0 は 0 になるので、同じ形にして比べる
  const same = JSON.parse(JSON.stringify(features({ handbooks: [['20260101', HB_A]] }).rows));
  assert.deepStrictEqual(again.map((r) => r.f), same.map((r) => r.f));
  again.forEach((r) => near(r.p.reduce((a, v) => a + v, 0), 1, '確率の合計', 1e-4));
  assert.ok(again.some((r, i) => r.p.some((v, k) => Math.abs(v - same[i].p[k]) > 1e-3)), '--model が効いていない');
  assert.strictEqual(ev.races, 6);
  // --model は、2 着・3 着の表も差し替える: 「1 コースが 1 着なら 2 着に 2 コースは来ない」表 → 1-2-3 は買い目に入らない
  const cold = baseOrder(); cold.t2[0][0][1] = -60;
  fs.writeFileSync(path.join(dir, 'cold.json'), JSON.stringify({ weights: Array.from(app.L2_INIT_WEIGHTS), order: cold }));
  quietly(() => tool.main(['features', ...common, '--model', path.join(dir, 'cold.json'), '--out', path.join(dir, 'cold.jsonl')]));
  const coldRows = lines(path.join(dir, 'cold.jsonl'));
  assert.deepStrictEqual(coldRows.map((r) => r.p), same.map((r) => r.p), '重みは配った値のまま → 確率は同じ');
  coldRows.forEach((r) => { if (r.win === 1) assert.strictEqual(r.tri, -1, '--model の表が効いていない ' + r.d + ' ' + r.r + 'R'); });
  assert.ok(same.some((r) => r.win === 1 && r.tri >= 0), '配った表では 1-2-3 が買い目に入るレースがある');
  // 形の違うファイルは受け付けない
  fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify({ weights: [1, 2, 3], order: saved.order }));
  assert.throws(() => quietly(() => tool.main(['emit', '--model', path.join(dir, 'bad.json'), '--out', js])), /model の形が違う/);
  assert.throws(() => quietly(() => tool.main(['features', ...common, '--model', path.join(dir, 'bad.json'), '--out', path.join(dir, 'x.jsonl')])), /重みは \d+ 個/);
  assert.throws(() => quietly(() => tool.main(['features', '--up', UP, '--handbook', '20260101:' + full + '.names.json', '--out', path.join(dir, 'x.jsonl')])), /racers が無い/);
});

console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
