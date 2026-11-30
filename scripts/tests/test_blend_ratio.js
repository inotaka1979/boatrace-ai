/**
 * S-01 / PR-4: L1/L2 融合比のテスト。
 *
 * 経過:
 *   - 最初の実装は α = N0 / (N0 + racerDB のキー数) で、L2 の学習量と無関係な定数 (≈0.156) に固定されていた。
 *   - 2026-07-26: α = N0 / (N0 + l2trainStep)（下限 0.05）。入れたばかりの端末は L1 だけ、学習が進むと L2 が主。
 *   - 2026-11-30: L2 の最初の重みを過去のレースで当てはめた値にしたので、α は定数 L1_BLEND_WEIGHT = 0.05
 *     （score_helpers.js の blendL1L2）。端末の学習回数にも、選手 DB の大きさにも依らない。
 *
 * ここでは predictRace を実際に走らせ、観測可能な性質で検証する:
 *   1. racerDB のサイズを変えても予測が変わらない (= 分母から racerDB が消えた)
 *   2. l2trainStep を変えても予測が変わらない (= 割合は定数)
 *   3. 割合の定数を変えると予測が変わる (= 定数が実際に使われている)
 *   4. _syncWorkerState の payload に trainStep が含まれる (学習率に使う。worker と main で同じ値)
 *
 *   node scripts/tests/test_blend_ratio.js
 */

'use strict';

const assert = require('assert');
const { makeCtx } = require('./_vm_harness');

function boat(n, cls) {
  return {
    racer_boat_number: n, racer_number: 4000 + n, racer_class_number: cls,
    racer_national_top_1_percent: 6, racer_local_top_2_percent: 40,
    racer_assigned_motor_top_2_percent: 35, racer_assigned_boat_top_2_percent: 35,
    racer_flying_count: 0, racer_late_start_count_in_current_term: 0,
  };
}

function seedRace(ctx) {
  ctx.programData = { '7': { '3': {
    race_closed_at: '2026-07-26 15:30', race_grade_number: 1,
    boats: [boat(1, 1), boat(2, 2), boat(3, 3), boat(4, 3), boat(5, 4), boat(6, 4)],
  } } };
  ctx.previewData = { '7': { '3': {
    weather: { wind_speed: 2, wind_direction: 1, wave_height: 2, water_temperature: 22 },
    boats: {
      '1': { racer_course_number: 1, racer_exhibition_time: 6.70, racer_start_timing: 0.13, racer_tilt_adjustment: -0.5 },
      '2': { racer_course_number: 2, racer_exhibition_time: 6.75, racer_start_timing: 0.15 },
      '3': { racer_course_number: 3, racer_exhibition_time: 6.80, racer_start_timing: 0.16 },
      '4': { racer_course_number: 4, racer_exhibition_time: 6.82, racer_start_timing: 0.17 },
      '5': { racer_course_number: 5, racer_exhibition_time: 6.85, racer_start_timing: 0.18 },
      '6': { racer_course_number: 6, racer_exhibition_time: 6.90, racer_start_timing: 0.20 },
    },
  } } };
  ctx.oddsData = null;
  ctx.stadiumDB = {};
  ctx.settings = { betCount3: 10, betCount2: 5, betCountAna: 3, betMethod: 'prob', evMode: false, kpiMode: 'balanced' };
}

function probsOf(ctx) {
  const bets = ctx.predictRace(7, 3);
  // boat 番号順で確率を返す (marks は確率降順なので並べ替え)
  const byBoat = {};
  bets.marks.forEach((m) => { byBoat[m.boat] = m.prob; });
  return [1, 2, 3, 4, 5, 6].map((b) => byBoat[b]);
}

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', e.message); fail++; }
}

console.log('[blend ratio — racerDB independence (S-01 retrogression)]');
t('racerDB size does NOT change predictions (denominator no longer racerDB)', () => {
  const ctx = makeCtx();
  seedRace(ctx);
  ctx.l2trainStep = 0;
  ctx.racerDB = {};
  const p0 = probsOf(ctx);
  // 5000 個のダミー選手を注入 (旧実装ならここで α が 300/5300≈0.057 に激変した)
  const big = {};
  for (let i = 0; i < 5000; i++) big[String(10000 + i)] = { classNum: 4, courseStats: {}, recentResults: [] };
  ctx.racerDB = big;
  const p1 = probsOf(ctx);
  for (let i = 0; i < 6; i++) {
    assert.ok(Math.abs(p0[i] - p1[i]) < 1e-9, `boat ${i + 1}: ${p0[i]} vs ${p1[i]}`);
  }
});

console.log('[blend ratio — a constant, not driven by l2trainStep]');
t('changing l2trainStep does NOT change predictions (the blend weight is a constant)', () => {
  const ctx = makeCtx();
  seedRace(ctx);
  ctx.racerDB = {};
  ctx.l2trainStep = 0;
  const p0 = probsOf(ctx);
  for (const n of [1, 300, 5700, 1000000]) {
    ctx.l2trainStep = n;
    const p1 = probsOf(ctx);
    for (let i = 0; i < 6; i++) assert.ok(Math.abs(p0[i] - p1[i]) < 1e-12, `n=${n} boat ${i + 1}: ${p0[i]} vs ${p1[i]}`);
  }
});

t('the blend weight constant is what drives the blend (0 = L2 only, 1 = L1 only)', () => {
  const ctx = makeCtx();
  seedRace(ctx);
  ctx.racerDB = {};
  assert.strictEqual(ctx.L1_BLEND_WEIGHT, 0.05);
  const base = probsOf(ctx);
  // blendL1L2 は、モジュールの中の定数を読む。別の割合の時の確率は、blendL1L2 を差し替えて作る
  const withAlpha = (a) => {
    const orig = ctx.blendL1L2;
    ctx.blendL1L2 = (l1, l2) => l1.map((p, i) => a * p + (1 - a) * l2[i]);
    const p = probsOf(ctx);
    ctx.blendL1L2 = orig;
    return p;
  };
  const l2only = withAlpha(0), l1only = withAlpha(1), same = withAlpha(0.05);
  for (let i = 0; i < 6; i++) assert.ok(Math.abs(base[i] - same[i]) < 1e-12, `boat ${i + 1}: 0.05 で作り直した確率と違う`);
  assert.ok(l1only.some((v, i) => Math.abs(v - l2only[i]) > 1e-3), 'L1 だけと L2 だけが同じ確率（比べる意味が無い）');
  // 0.05 の予想は、L2 だけの予想に近く、L1 だけの予想から遠い
  const dist = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0);
  assert.ok(dist(base, l2only) < dist(base, l1only) / 5, `L2 までの距離 ${dist(base, l2only)} / L1 までの距離 ${dist(base, l1only)}`);
});

t('probabilities stay a valid distribution across l2trainStep', () => {
  const ctx = makeCtx();
  seedRace(ctx);
  ctx.racerDB = {};
  [0, 300, 3000, 1000000].forEach((n) => {
    ctx.l2trainStep = n;
    const p = probsOf(ctx);
    const s = p.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(s - 1) < 1e-6, `n=${n}: sum=${s}`);
    p.forEach((v) => assert.ok(v >= 0 && v <= 1 && Number.isFinite(v), `n=${n}: prob ${v}`));
  });
});

console.log('[worker integrity — _syncWorkerState sends trainStep]');
t('_syncWorkerState payload includes trainStep', () => {
  const ctx = makeCtx();
  const seen = [];
  // _getAppWorker を差し替えて postMessage を捕捉
  ctx._getAppWorker = () => ({ postMessage: (m) => seen.push(m) });
  ctx.l2trainStep = 500;
  ctx._syncWorkerState();
  const sync = seen.find((m) => m && m.type === 'sync_state');
  assert.ok(sync, 'sync_state message not sent');
  assert.strictEqual(sync.state.trainStep, 500);
});

console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail);
