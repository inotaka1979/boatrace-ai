/**
 * 2 着・3 着の計算（2026-11-30。src/analysis/bet_generation.js の ORDER_MODEL）
 *
 *   それまで: 3 連単・2 連単の確率は Plackett–Luce（1 着が決まったら、残りの艇の「1 着の確率」の比で 2 着・3 着を決める）。
 *     競艇では 1 着の確率はコースで大きく違うが、2 着・3 着はそれほど違わないので、1 コースの艇の 2 着を多く、
 *     外の艇の 2・3 着を少なく見ていた（検証期間: 1 コースの 2 着は実際 17%・Plackett–Luce 26% / 6 コースの 3 着は 14%・7%）。
 *   このテストが固定すること:
 *     1. 式: P(2 着 = j | 1 着 = i) ∝ exp(t2[ci][cj] + s2_j)、P(3 着 = k | i, j) ∝ exp(t3a[ci][ck] + t3b[cj][ck] + s3_k)
 *        （c = 進入コース。艇番ではない）。合計は 1。2 連単 = 3 連単を 3 着で足したもの
 *     2. 表が 0 で s2 = s3 = log(1 着の確率) なら、Plackett–Luce と同じ（それまでの計算を含む形）
 *     3. 印に s2・s3・コースがそろっていない時（履歴から復元した印など）は Plackett–Luce
 *     4. 1 着の確率が 0 の艇は、2 着・3 着にも入らない。5 艇（欠場あり）でも合計 1
 *     5. s2・s3 = L2 の特徴量に 2 着用・3 着用の重みを掛けたもの（placeScores）。予想 (predictRace) も
 *        番組表だけの予想 (predictRaceProgram) も印に付ける。履歴には保存しない
 *     6. 配った表と重み（scripts/fit_l2_weights.mjs fit-model → emit の出力。src/analysis/l2_weights.js）
 *     7. 設定の「自動」は確率順（それまでは 混戦 = フォーメーション・穴 = BOX）。選んだ方式はそのまま
 *   2026-12-01: 表は「展示あり / 朝」の 2 組（印の fm で選ぶ）。表を引くコースは、特徴量と同じコース（印の fc。
 *     展示ありは展示の進入、朝は枠。無ければ印の course）。重みは特徴量と同じ 1,468 個（src/utils/features.js）。
 *
 *   node scripts/tests/test_order_model.js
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
const near = (a, b, msg, eps) => assert.ok(Math.abs(a - b) < (eps || 1e-12), (msg || '') + ' got ' + a + ' / want ' + b);
const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
const plain = (v) => JSON.parse(JSON.stringify(v));

// 配った値（src/analysis/l2_weights.js が置く ORDER_MODEL。自動生成なので、値そのものは固定しない）
const SHIPPED = JSON.parse(JSON.stringify(makeCtx().ORDER_MODEL));

// どのマスも違う値の表（添字の取り違えを見つけるため）。表は「展示あり / 朝」の 2 組で、組ごとに違う値
function distinctModel(K) {
  const tab = (base, step) => [0, 1, 2, 3, 4, 5].map((a) => [0, 1, 2, 3, 4, 5].map((b) => base + step * (a * 6 + b) + 0.013 * a * a - 0.007 * b * b * b));
  return {
    t2: [tab(-0.9, 0.05), tab(0.6, -0.043)], t3a: [tab(0.4, -0.031), tab(-0.5, 0.027)], t3b: [tab(-0.2, 0.017), tab(0.3, -0.011)],
    w2: Array.from({ length: K }, (_, i) => 0.3 - 0.00021 * i), w3: Array.from({ length: K }, (_, i) => -0.25 + 0.00033 * i),
  };
}
const crs = (mk) => (mk.fc != null ? mk.fc : mk.course);

// テストの中の、別に書いた計算（式のとおり）。表は、印の組（fm。0 = 展示あり・1 = 朝）のもの。コースは crs
function refDist(marks, model) {
  const g = marks[0].fm === 1 ? 1 : 0;
  const m = { t2: model.t2[g], t3a: model.t3a[g], t3b: model.t3b[g] };
  const n = marks.length, p = marks.map((x) => x.prob || 0);
  const sm = (z) => {
    const live = z.filter((v) => v != null);
    if (!live.length) return z.map(() => 0);
    const mx = Math.max.apply(null, live);
    const e = z.map((v) => (v == null ? 0 : Math.exp(v - mx)));
    const s = e.reduce((a, b) => a + b, 0);
    return e.map((v) => v / s);
  };
  const tri = {}, exa = {};
  for (let i = 0; i < n; i++) {
    const ci = crs(marks[i]) - 1;
    const p2 = p[i] > 0 ? sm(marks.map((mk, j) => (j === i || !(p[j] > 0) ? null : m.t2[ci][crs(mk) - 1] + mk.s2))) : marks.map(() => 0);
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const cj = crs(marks[j]) - 1;
      exa[marks[i].boat + '-' + marks[j].boat] = p[i] * p2[j];
      const p3 = p2[j] > 0 ? sm(marks.map((mk, k) => (k === i || k === j || !(p[k] > 0) ? null : m.t3a[ci][crs(mk) - 1] + m.t3b[cj][crs(mk) - 1] + mk.s3))) : marks.map(() => 0);
      for (let k = 0; k < n; k++) {
        if (k === i || k === j) continue;
        tri[marks[i].boat + '-' + marks[j].boat + '-' + marks[k].boat] = p[i] * p2[j] * p3[k];
      }
    }
  }
  return { tri, exa };
}
function pl(marks) {
  const p = marks.map((x) => x.prob || 0), tri = {}, exa = {};
  for (let i = 0; i < marks.length; i++) for (let j = 0; j < marks.length; j++) {
    if (j === i) continue;
    const ok2 = p[i] > 0 && p[j] > 0 && 1 - p[i] > 1e-9;
    exa[marks[i].boat + '-' + marks[j].boat] = ok2 ? (p[i] * p[j]) / (1 - p[i]) : 0;
    for (let k = 0; k < marks.length; k++) {
      if (k === i || k === j) continue;
      const ok3 = ok2 && p[k] > 0 && 1 - p[i] - p[j] > 1e-9;
      tri[marks[i].boat + '-' + marks[j].boat + '-' + marks[k].boat] = ok3 ? ((p[i] * p[j]) / (1 - p[i])) * (p[k] / (1 - p[i] - p[j])) : 0;
    }
  }
  return { tri, exa };
}
const DIM = makeCtx().FEATURE_DIM; // 1,468
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
function sameDist(got, want, label, eps) {
  assert.deepStrictEqual(Object.keys(got).sort(), Object.keys(want).sort(), label + ': 組の一覧が違う');
  for (const k of Object.keys(want)) near(got[k], want[k], label + ' ' + k, eps || 1e-12);
}

// 印（確率の高い順）。進入は艇番と違う（4 号艇が 2 コースへ前付け）。s2・s3 は艇ごとに違う値
function marks6() {
  return [
    { boat: 1, prob: 0.46, course: 1, s2: 0.31, s3: -0.12, fm: 0 },
    { boat: 4, prob: 0.21, course: 2, s2: 0.85, s3: 0.44, fm: 0 },
    { boat: 3, prob: 0.14, course: 4, s2: -0.2, s3: 0.61, fm: 0 },
    { boat: 2, prob: 0.1, course: 3, s2: 0.05, s3: -0.33, fm: 0 },
    { boat: 6, prob: 0.06, course: 6, s2: -0.71, s3: 0.27, fm: 0 },
    { boat: 5, prob: 0.03, course: 5, s2: 0.4, s3: -0.05, fm: 0 },
  ];
}

console.log('[式: コースの表 + 2 着用・3 着用の強さ]');
t('3 連単・2 連単の確率は、式どおり（コースで表を引く・2 着は s2・3 着は s3・3 着の表は 1 着と 2 着の両方）', () => {
  const ctx = makeCtx();
  const m = distinctModel(DIM);
  ctx.ORDER_MODEL = m;
  const marks = marks6();
  const want = refDist(marks, m);
  sameDist(plain(ctx.buildTrifectaProbDist(marks)), want.tri, '3 連単');
  sameDist(plain(ctx.buildExactaProbDist(marks)), want.exa, '2 連単');
  // Plackett–Luce とは違う値になっている（表と強さが効いている）
  const old = pl(marks);
  assert.ok(Math.abs(want.tri['1-4-3'] - old.tri['1-4-3']) > 1e-3);
  assert.ok(Math.abs(want.exa['1-4'] - old.exa['1-4']) > 1e-3);
});

t('表は、印の組 (fm) で選ぶ: 朝 (fm = 1) は 2 組目の表。組が無い印は 1 組目（展示あり）', () => {
  const ctx = makeCtx();
  const m = distinctModel(DIM);
  ctx.ORDER_MODEL = m;
  const full = marks6(), morning = marks6().map((mk) => Object.assign(mk, { fm: 1 })), none = marks6().map((mk) => { delete mk.fm; return mk; });
  sameDist(plain(ctx.buildTrifectaProbDist(morning)), refDist(morning, m).tri, '朝');
  sameDist(plain(ctx.buildTrifectaProbDist(none)), refDist(full, m).tri, '組なし = 展示あり');
  const a = plain(ctx.buildTrifectaProbDist(full)), b = plain(ctx.buildTrifectaProbDist(morning));
  assert.ok(Math.abs(a['1-4-3'] - b['1-4-3']) > 1e-3, '組で表が変わっていない');
  // 片方の組の表が無ければ、それまでの計算 (Plackett–Luce)
  ctx.ORDER_MODEL = Object.assign({}, m, { t2: [m.t2[0]] });
  sameDist(plain(ctx.buildTrifectaProbDist(morning)), pl(morning).tri, '朝の表なし');
  sameDist(plain(ctx.buildTrifectaProbDist(full)), refDist(full, m).tri, '展示ありの表はある');
});

t('表を引くコースは、特徴量のコース (fc)。無ければ印のコース (course)', () => {
  const ctx = makeCtx();
  const m = distinctModel(DIM);
  ctx.ORDER_MODEL = m;
  // 朝の予想: 印の course は番組表のまま（枠）だが、fc が付いていればそちら。ここでは fc を入れ替えて確かめる
  const marks = marks6().map((mk) => Object.assign(mk, { fc: 7 - mk.course }));
  const got = plain(ctx.buildTrifectaProbDist(marks));
  sameDist(got, refDist(marks, m).tri, 'fc で引く');
  const byCourse = refDist(marks6(), m).tri;
  assert.ok(Math.abs(got['1-4-3'] - byCourse['1-4-3']) > 1e-3, 'course で引いている');
  // fc が 1〜6 でなければ、それまでの計算
  const bad = marks6().map((mk) => Object.assign(mk, { fc: 0 }));
  sameDist(plain(ctx.buildTrifectaProbDist(bad)), pl(bad).tri, 'fc が 0');
});

t('合計は 1（3 連単 120 通り・2 連単 30 通り）。2 連単 = 3 連単を 3 着で足したもの。1 着の確率は変わらない', () => {
  const ctx = makeCtx();
  for (const m of [distinctModel(DIM), SHIPPED]) {
    ctx.ORDER_MODEL = m;
    const marks = marks6();
    const tri = plain(ctx.buildTrifectaProbDist(marks)), exa = plain(ctx.buildExactaProbDist(marks));
    assert.strictEqual(Object.keys(tri).length, 120); assert.strictEqual(Object.keys(exa).length, 30);
    near(sum(tri), 1, '3 連単の合計', 1e-12); near(sum(exa), 1, '2 連単の合計', 1e-12);
    for (const ek of Object.keys(exa)) {
      const s = Object.keys(tri).filter((k) => k.indexOf(ek + '-') === 0).reduce((a, k) => a + tri[k], 0);
      near(s, exa[ek], '2 連単 ' + ek, 1e-12);
    }
    for (const mk of marks) {
      const s = Object.keys(exa).filter((k) => k.split('-')[0] === String(mk.boat)).reduce((a, k) => a + exa[k], 0);
      near(s, mk.prob, mk.boat + ' 号艇の 1 着の確率', 1e-12);
    }
  }
});

t('表が 0 で、強さが log(1 着の確率) なら Plackett–Luce と同じ', () => {
  const ctx = makeCtx();
  const zero = () => [0, 1].map(() => [0, 1, 2, 3, 4, 5].map(() => [0, 0, 0, 0, 0, 0]));
  ctx.ORDER_MODEL = { t2: zero(), t3a: zero(), t3b: zero(), w2: new Array(DIM).fill(0), w3: new Array(DIM).fill(0) };
  const marks = marks6().map((mk) => Object.assign(mk, { s2: Math.log(mk.prob), s3: Math.log(mk.prob) }));
  const old = pl(marks);
  sameDist(plain(ctx.buildTrifectaProbDist(marks)), old.tri, '3 連単', 1e-12);
  sameDist(plain(ctx.buildExactaProbDist(marks)), old.exa, '2 連単', 1e-12);
});

t('強さの値が大きくても（±800）、確率は有限で合計 1', () => {
  const ctx = makeCtx();
  const m = distinctModel(DIM); ctx.ORDER_MODEL = m;
  const marks = marks6();
  marks.forEach((mk, i) => { mk.s2 = (i % 2 ? -1 : 1) * 800 + i; mk.s3 = (i % 2 ? 1 : -1) * 800 - i; });
  const tri = plain(ctx.buildTrifectaProbDist(marks)), exa = plain(ctx.buildExactaProbDist(marks));
  for (const k of Object.keys(tri)) assert.ok(Number.isFinite(tri[k]) && tri[k] >= 0, k + ' ' + tri[k]);
  near(sum(tri), 1, '3 連単の合計', 1e-9); near(sum(exa), 1, '2 連単の合計', 1e-9);
  sameDist(tri, refDist(marks, m).tri, '3 連単', 1e-12);
});

console.log('[印に値がそろっていない時は Plackett–Luce]');
t('s2・s3・コースのどれかが 1 艇でも欠けていれば、それまでの計算', () => {
  const ctx = makeCtx();
  ctx.ORDER_MODEL = distinctModel(DIM);
  const old = pl(marks6());
  const cases = {
    's2 なし': (ms) => { delete ms[3].s2; },
    's3 が null': (ms) => { ms[0].s3 = null; },
    's2 が NaN': (ms) => { ms[5].s2 = NaN; },
    's3 が無限大': (ms) => { ms[2].s3 = Infinity; },
    'コースなし': (ms) => { delete ms[1].course; },
    'コースが 0': (ms) => { ms[4].course = 0; },
    'コースが 7': (ms) => { ms[4].course = 7; },
    'コースが小数': (ms) => { ms[2].course = 2.5; },
    'コースが文字列': (ms) => { ms[2].course = '4'; },
    '履歴から復元した印（boat・prob・score・mark だけ）': (ms) => { ms.forEach((mk) => { delete mk.s2; delete mk.s3; delete mk.course; mk.score = 50; mk.mark = '◎'; }); },
  };
  for (const name of Object.keys(cases)) {
    const marks = marks6(); cases[name](marks);
    sameDist(plain(ctx.buildTrifectaProbDist(marks)), old.tri, name + ' 3 連単');
    sameDist(plain(ctx.buildExactaProbDist(marks)), old.exa, name + ' 2 連単');
  }
  // 表そのものが無い時も
  ctx.ORDER_MODEL = null;
  sameDist(plain(ctx.buildTrifectaProbDist(marks6())), old.tri, '表なし 3 連単');
  sameDist(plain(ctx.buildExactaProbDist(marks6())), old.exa, '表なし 2 連単');
});

console.log('[出ない艇・5 艇のレース]');
t('1 着の確率が 0 の艇は、2 着・3 着にも入らない（残りの艇で合計 1）', () => {
  const ctx = makeCtx();
  const m = distinctModel(DIM); ctx.ORDER_MODEL = m;
  const marks = marks6(); marks[5].prob = 0; marks[0].prob = 0.49;      // 5 号艇が出ない
  const tri = plain(ctx.buildTrifectaProbDist(marks)), exa = plain(ctx.buildExactaProbDist(marks));
  for (const k of Object.keys(tri)) if (k.split('-').indexOf('5') >= 0) assert.strictEqual(tri[k], 0, k);
  for (const k of Object.keys(exa)) if (k.split('-').indexOf('5') >= 0) assert.strictEqual(exa[k], 0, k);
  near(sum(tri), 1, '合計', 1e-12); near(sum(exa), 1, '合計', 1e-12);
  sameDist(tri, refDist(marks, m).tri, '3 連単');
  // 5 艇の印だけを渡した時と同じ確率
  const five = marks.slice(0, 5), tri5 = plain(ctx.buildTrifectaProbDist(five));
  assert.strictEqual(Object.keys(tri5).length, 60);
  for (const k of Object.keys(tri5)) near(tri5[k], tri[k], k);
});

t('3 艇に満たない時・出る艇が 2 艇の時も落ちない', () => {
  const ctx = makeCtx();
  ctx.ORDER_MODEL = distinctModel(DIM);
  assert.deepStrictEqual(plain(ctx.buildTrifectaProbDist(marks6().slice(0, 2))), {});
  const two = marks6(); two.forEach((mk, i) => { mk.prob = i === 0 ? 0.7 : i === 1 ? 0.3 : 0; });
  const tri = plain(ctx.buildTrifectaProbDist(two)), exa = plain(ctx.buildExactaProbDist(two));
  for (const k of Object.keys(tri)) assert.strictEqual(tri[k], 0, k);          // 3 着に入る艇がいない
  near(exa['1-4'], 0.7, '2 連単 1-4'); near(exa['4-1'], 0.3, '2 連単 4-1');
});

console.log('[2 着・3 着の強さ = 特徴量 × 2 着用・3 着用の重み]');
t('placeScores は、艇ごとに w2・x と w3・x を返す。特徴量の数が合わなければ null', () => {
  const ctx = makeCtx();
  const K = ctx.FEATURE_DIM;
  const m = distinctModel(K); ctx.ORDER_MODEL = m;
  const f = [0, 1, 2].map((b) => Array.from({ length: K }, (_, i) => Math.sin(b * 7 + i) + (i === 3 ? 0.5 : 0)));
  const r = plain(ctx.placeScores(f));
  assert.strictEqual(r.s2.length, 3); assert.strictEqual(r.s3.length, 3);
  f.forEach((row, b) => {
    near(r.s2[b], row.reduce((a, v, i) => a + v * m.w2[i], 0), 's2[' + b + ']');
    near(r.s3[b], row.reduce((a, v, i) => a + v * m.w3[i], 0), 's3[' + b + ']');
  });
  assert.ok(Math.abs(r.s2[0] - r.s3[0]) > 1e-6, '2 着用と 3 着用が同じ値');
  assert.strictEqual(ctx.placeScores(f.map((row) => row.slice(0, K - 1))), null, '特徴量が 1 個少ない');
  assert.strictEqual(ctx.placeScores([f[0], f[1].concat([1])]), null, '1 艇だけ多い');
  assert.strictEqual(ctx.placeScores([]), null); assert.strictEqual(ctx.placeScores(null), null);
  ctx.ORDER_MODEL = Object.assign({}, m, { w3: m.w3.slice(0, K - 1) });
  assert.strictEqual(ctx.placeScores(f), null, '重みの長さが 2 本で違う');
  ctx.ORDER_MODEL = null;
  assert.strictEqual(ctx.placeScores(f), null, '表なし');
});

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
    2: { racer_boat_number: 2, racer_course_number: 3, racer_exhibition_time: 6.78, racer_start_timing: 0.14, racer_tilt_adjustment: -0.5 },
    3: { racer_boat_number: 3, racer_course_number: 2, racer_exhibition_time: 6.70, racer_start_timing: 0.09, racer_tilt_adjustment: 0 },
    4: { racer_boat_number: 4, racer_course_number: 4, racer_exhibition_time: 6.81, racer_start_timing: 0.17, racer_tilt_adjustment: 0 },
    5: { racer_boat_number: 5, racer_course_number: 5, racer_exhibition_time: 6.84, racer_start_timing: 0.15, racer_tilt_adjustment: 0.5 },
    6: { racer_boat_number: 6, racer_course_number: 6, racer_exhibition_time: 6.90, racer_start_timing: 0.21, racer_tilt_adjustment: 0.5 },
  },
});
function seed(ctx, over, withPreview, settings) {
  const boats = [1, 2, 3, 4, 5, 6].map((n) => boat(n, over && over[n]));
  ctx.console = QUIET;
  ctx.programData = { 12: { 5: { race_closed_at: '2026-11-30 13:05', race_date: '2026-11-30', race_grade_number: 0, boats } } };
  ctx.previewData = withPreview === false ? {} : { 12: { 5: PREVIEW() } };
  ctx.resultData = {};
  ctx.oddsData = { odds: [] };
  ctx.racerDB = {}; ctx.stadiumDB = {}; ctx.pairwiseDB = {};
  ctx.settings = Object.assign({ betCount3: 10, betCount2: 5, betCountAna: 3, betMethod: 'auto', evMode: false, kpiMode: 'off' }, settings || {});
  return boats;
}
function featuresOf(ctx, fnName) {
  const rows = []; const oF = ctx.getL2Features;
  ctx.getL2Features = function () { const f = oF.apply(null, arguments); rows.push({ boat: arguments[0].racer_boat_number, f: Array.from(f) }); return f; };
  const out = ctx[fnName](12, 5);
  ctx.getL2Features = oF;
  return { out, rows };
}

t('予想 (predictRace) の印に、s2・s3 が付く（その艇の特徴量 × 配った重み）。買い目は新しい確率の高い順', () => {
  const ctx = makeCtx();
  seed(ctx);
  const { out: bets, rows } = featuresOf(ctx, 'predictRace');
  assert.strictEqual(bets.marks.length, 6); assert.strictEqual(rows.length, 6);
  for (const mk of bets.marks) {
    const f = rows.find((r) => r.boat === mk.boat).f;
    near(mk.s2, f.reduce((a, v, i) => a + v * SHIPPED.w2[i], 0), mk.boat + ' 号艇の s2', 1e-9);
    near(mk.s3, f.reduce((a, v, i) => a + v * SHIPPED.w3[i], 0), mk.boat + ' 号艇の s3', 1e-9);
  }
  // 前付けのある進入（2 号艇が 3 コース・3 号艇が 2 コース）が、印のコース (course) と、特徴量のコース (fc) に入っている。組は展示あり
  assert.strictEqual(bets.marks.find((mk) => mk.boat === 2).course, 3); assert.strictEqual(bets.marks.find((mk) => mk.boat === 3).course, 2);
  bets.marks.forEach((mk) => { assert.strictEqual(mk.fc, mk.course, mk.boat + ' 号艇の fc'); assert.strictEqual(mk.fm, 0); });
  const want = refDist(plain(bets.marks), SHIPPED);
  const top = Object.keys(want.tri).sort((a, b) => want.tri[b] - want.tri[a]).slice(0, 10);
  assert.deepStrictEqual(plain(bets.trifecta).map((x) => x.combo), top, '3 連単 10 点');
  plain(bets.trifecta).forEach((x) => near(x.prob, want.tri[x.combo], x.combo, 1e-12));
  const top2 = Object.keys(want.exa).sort((a, b) => want.exa[b] - want.exa[a]).slice(0, 5);
  assert.deepStrictEqual(plain(bets.exacta).map((x) => x.combo), top2, '2 連単 5 点');
  // 2 連複 = 2 連単の両方の向きの和
  plain(bets.quinella).forEach((q) => { const [a, b] = q.combo.split('='); near(q.prob, want.exa[a + '-' + b] + want.exa[b + '-' + a], q.combo, 1e-12); });
});

t('番組表だけの予想 (predictRaceProgram) の印にも付く（展示なしの特徴量から）', () => {
  const ctx = makeCtx();
  seed(ctx, null, false);
  const { out: pred, rows } = featuresOf(ctx, 'predictRaceProgram');
  assert.strictEqual(pred.marks.length, 6); assert.strictEqual(rows.length, 6);
  for (const mk of pred.marks) {
    const f = rows.find((r) => r.boat === mk.boat).f;
    near(mk.s2, f.reduce((a, v, i) => a + v * SHIPPED.w2[i], 0), mk.boat + ' 号艇の s2', 1e-9);
    near(mk.s3, f.reduce((a, v, i) => a + v * SHIPPED.w3[i], 0), mk.boat + ' 号艇の s3', 1e-9);
  }
  // 朝の組・コースは枠
  pred.marks.forEach((mk) => { assert.strictEqual(mk.fm, 1, mk.boat + ' 号艇の組'); assert.strictEqual(mk.fc, mk.boat, mk.boat + ' 号艇の fc'); });
  const want = refDist(plain(pred.marks), SHIPPED);
  const b = plain(ctx.generateBetsV2(pred.marks, 'prob', 10, 5));
  assert.deepStrictEqual(b.trifecta.map((x) => x.combo), Object.keys(want.tri).sort((x, y) => want.tri[y] - want.tri[x]).slice(0, 10));
});

t('欠場のあるレース（5 艇）: 60 通りで合計 1。欠場の艇は買い目に入らない', () => {
  const ctx = makeCtx();
  seed(ctx, { 6: { racer_absent: true } });
  const bets = ctx.predictRace(12, 5);
  assert.strictEqual(bets.marks.length, 5);
  bets.marks.forEach((mk) => { assert.ok(Number.isFinite(mk.s2) && Number.isFinite(mk.s3), mk.boat + ' 号艇'); assert.ok(mk.course >= 1 && mk.course <= 5); });
  const tri = plain(ctx.buildTrifectaProbDist(bets.marks));
  assert.strictEqual(Object.keys(tri).length, 60); near(sum(tri), 1, '合計', 1e-12);
  sameDist(tri, refDist(plain(bets.marks), SHIPPED).tri, '3 連単');
  plain(bets.trifecta).forEach((x) => assert.ok(x.combo.split('-').indexOf('6') < 0, x.combo));
});

t('履歴に残す形（_predFields）に s2・s3 は入らない。復元した印からの買い目は Plackett–Luce', () => {
  const ctx = makeCtx();
  seed(ctx);
  const bets = ctx.predictRace(12, 5);
  const saved = plain(ctx._predFields(bets));
  assert.ok(JSON.stringify(saved).indexOf('"s2"') < 0 && JSON.stringify(saved).indexOf('"s3"') < 0, JSON.stringify(saved).slice(0, 200));
  const restored = saved.pred_snapshot.marks;
  sameDist(plain(ctx.buildTrifectaProbDist(restored)), pl(restored).tri, '復元した印');
});

console.log('[配った表と重み]');
t('ORDER_MODEL の形: 表 6 × 6 が「展示あり / 朝」の 2 組 × 3 つ・重みは特徴量と同じ数が 2 本・対角は 0', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx.ORDER_MODEL.w2.length, ctx.FEATURE_DIM); assert.strictEqual(ctx.ORDER_MODEL.w3.length, ctx.FEATURE_DIM);
  assert.strictEqual(ctx.L2_DIM, ctx.ORDER_MODEL.w2.length);
  for (const k of ['t2', 't3a', 't3b']) {
    assert.strictEqual(SHIPPED[k].length, 2, k);
    for (const g of [0, 1]) {
      assert.strictEqual(SHIPPED[k][g].length, 6);
      for (let c = 0; c < 6; c++) {
        assert.strictEqual(SHIPPED[k][g][c].length, 6);
        // 対角（前の着の艇と同じコース）は、起きない組み合わせ = 0 のまま
        assert.strictEqual(SHIPPED[k][g][c][c], 0, k + ' の対角');
      }
      assert.ok(SHIPPED[k][g].some((row) => row.some((v) => v !== 0)), k + ' の表が空');
    }
  }
  // 展示ありと朝で、表は別の値
  assert.notDeepStrictEqual(SHIPPED.t2[0], SHIPPED.t2[1]);
  // 当てはめの記録でいつも 0 だった特徴量（潮・対戦成績 = 端末で積む値）の重みは、どの組でも 0
  //   （レース内で全艇が同じ値の項目 = 級のばらつき・気象は、コースごとの重みなので 0 とは限らない）
  const names = Array.from(ctx.FEATURE_PIPELINE).map((f) => f.name);
  for (const nm of ['tidePhaseCourse', 'pairwiseH2H']) {
    for (let g = 0; g < 12; g++) {
      const i = ctx.L2_HEAD + g * ctx.L2_NB + names.indexOf(nm);
      assert.strictEqual(SHIPPED.w2[i], 0, nm); assert.strictEqual(SHIPPED.w3[i], 0, nm);
    }
  }
});

t('配った値では、Plackett–Luce より 1 コースの艇の 2 着が減り、6 コースの艇の 3 着が増える', () => {
  const ctx = makeCtx();
  seed(ctx);
  const marks = plain(ctx.predictRace(12, 5).marks);
  const c1 = marks.find((mk) => mk.course === 1).boat, c6 = marks.find((mk) => mk.course === 6).boat;
  const second = (d, b) => Object.keys(d).filter((k) => k.split('-')[1] === String(b)).reduce((a, k) => a + d[k], 0);
  const third = (d, b) => Object.keys(d).filter((k) => k.split('-')[2] === String(b)).reduce((a, k) => a + d[k], 0);
  const neu = plain(ctx.buildTrifectaProbDist(marks)), old = pl(marks).tri;
  assert.ok(second(neu, c1) < second(old, c1) - 0.01, '1 コースの 2 着: 新 ' + second(neu, c1) + ' / 前 ' + second(old, c1));
  assert.ok(third(neu, c6) > third(old, c6) + 0.01, '6 コースの 3 着: 新 ' + third(neu, c6) + ' / 前 ' + third(old, c6));
});

console.log('[設定の「自動」は確率順]');
t('resolveBetMethod: 自動 → 確率順（EV を使える時は EV）。選んだ方式はそのまま', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx.resolveBetMethod('auto', false), 'prob');
  assert.strictEqual(ctx.resolveBetMethod('auto', true), 'ev');
  assert.strictEqual(ctx.resolveBetMethod(undefined, false), 'prob');
  assert.strictEqual(ctx.resolveBetMethod('', true), 'ev');
  for (const mth of ['prob', 'formation', 'box', 'ev']) {
    assert.strictEqual(ctx.resolveBetMethod(mth, false), mth); assert.strictEqual(ctx.resolveBetMethod(mth, true), mth);
  }
});

// 混戦・穴になる出走表（1 号艇を弱く、外を強く）
const KONSEN = { 1: { racer_class_number: 3, racer_national_top_1_percent: 4.2 }, 2: { racer_class_number: 1, racer_national_top_1_percent: 7.0 }, 4: { racer_class_number: 1, racer_national_top_1_percent: 7.2 } };
t('混戦・穴のレースでも、自動は確率順の 10 点（フォーメーション・BOX にしない）。方式を選べば今までどおり', () => {
  const seen = {};
  for (const over of [KONSEN, Object.assign({}, KONSEN, { 3: { racer_class_number: 1, racer_national_top_1_percent: 7.4 }, 5: { racer_class_number: 1, racer_national_top_1_percent: 7.3 } })]) {
    const ctx = makeCtx();
    seed(ctx, over);
    const bets = ctx.predictRace(12, 5);
    seen[bets.raceType] = true;
    assert.notStrictEqual(bets.raceType, 'honmei', 'この出走表は本命ではない前提');
    assert.strictEqual(bets.method, 'prob'); assert.strictEqual(bets.methodLabel, '確率順');
    const want = refDist(plain(bets.marks), SHIPPED).tri;
    assert.deepStrictEqual(plain(bets.trifecta).map((x) => x.combo), Object.keys(want).sort((a, b) => want[b] - want[a]).slice(0, 10));
    for (const [mth, label] of [['formation', /^フォーメーション$/], ['box', /^BOX/]]) {
      const c2 = makeCtx(); seed(c2, over, true, { betMethod: mth });
      const b2 = c2.predictRace(12, 5);
      assert.strictEqual(b2.method, mth); assert.ok(label.test(b2.methodLabel), b2.methodLabel);
    }
  }
  assert.ok(seen.middle || seen.ana, JSON.stringify(seen));
});

t('自動の決め方は 1 か所（予想も、番組表だけの予想の買い目も resolveBetMethod を呼ぶ）', () => {
  const a = fs.readFileSync(path.join(ROOT, 'src', 'analysis', 'predict_race.js'), 'utf8');
  const b = fs.readFileSync(path.join(ROOT, 'src', 'reporting', 'race_detail_bets.js'), 'utf8');
  assert.ok(/method = resolveBetMethod\(method, /.test(a), 'predict_race.js');
  assert.ok(/resolveBetMethod\(settings\.betMethod \|\| 'auto', false\)/.test(b), 'race_detail_bets.js');
  for (const [name, src] of [['predict_race.js', a], ['race_detail_bets.js', b]]) {
    assert.ok(!/method = 'formation'/.test(src) && !/method = 'box'/.test(src), name + ' に、判定ごとの方式の決め打ちが残っている');
  }
});

(async () => {
  for (const f of pending) await f();
  console.log('\n=== Result: ' + pass + ' passed, ' + fail + ' failed ===');
  process.exit(fail ? 1 : 0);
})();
