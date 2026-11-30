/**
 * L2 のコース主効果 二重計上 回帰テスト（2026-08-11 追加）
 *
 * PB-11 で COURSE_LOG_PRIOR（全国コース別 1 着率の log）を logit に加算するように
 * したが、その前から存在した courseNorm（特徴量 index 3 = course/6）の手書き重み
 * -4.0 を残したため、コースの主効果が二重計上されていた。
 * 実測: prior 3.31 logit + courseNorm 3.33 logit = 6.64（オッズ比 765:1）に対し、
 * 実勢の 1 コース/6 コース勝率比は 0.55/0.02 = 27.5:1。約 28 倍の過信だった。
 *
 * 2026-11-30: 最初の重みは、過去のレースで当てはめた値になった（assets/app.js の L2_INIT_WEIGHTS）。
 * index 3 は 0 ではなく +0.35（選手・場のコース別 1 着率の特徴量と合わせて、コースの効果が実勢と合うように
 * 当てはまった値）。二重計上の見張りは「コースに由来する項目を全部足した時の比が、実勢から外れない」に変える。
 * 手で置いた以前の重み（選手のコース別 1 着率 4.0・場のコース別 1 着率 3.5）は、選手 DB が入るとここで外れていた。
 *
 *   node scripts/tests/test_course_prior.js
 */

'use strict';

const assert = require('assert');
const { makeCtx } = require('./_vm_harness');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', e.message); fail++; }
}

const ctx = makeCtx();

console.log('[コース主効果のスプレッド]');
t('COURSE_LOG_PRIOR が全国コース別勝率と整合する', () => {
  const p = ctx.COURSE_LOG_PRIOR;
  const cwr = ctx.COURSE_WIN_RATE;
  assert.strictEqual(p.length, 6);
  for (let c = 1; c <= 6; c++) {
    assert.ok(Math.abs(p[c - 1] - Math.log(cwr[c])) < 1e-9, 'course ' + c + ' の prior が勝率と不一致');
  }
});

// コースで値が決まる特徴量（その艇がどのコースから走るかで、ほぼ決まるもの）
const COURSE_FEATS = ['courseNorm', 'racerCWR', 'stadCWR'];
function courseSpread(w) {
  const p = ctx.COURSE_LOG_PRIOR, cwr = ctx.COURSE_WIN_RATE;
  const idx = (n) => Array.from(ctx.FEATURE_PIPELINE).findIndex((f) => f.name === n);
  // 1 コースの艇と 6 コースの艇で、全国の平均的な値を入れた時の logit の差
  //   courseNorm = コース / 6、選手・場のコース別 1 着率 = そのコースの全国の 1 着率
  return (p[0] - p[5])
    + w[idx('courseNorm')] * (1 / 6 - 6 / 6)
    + w[idx('racerCWR')] * (cwr[1] - cwr[6])
    + w[idx('stadCWR')] * (cwr[1] - cwr[6]);
}
t('コースに由来する項目を全部足した logit の差が、実勢の勝率比（27.5:1）から外れない', () => {
  COURSE_FEATS.forEach((n) => assert.ok(Array.from(ctx.FEATURE_PIPELINE).some((f) => f.name === n), n + ' が特徴量に無い'));
  const cwr = ctx.COURSE_WIN_RATE;
  const implied = Math.exp(courseSpread(ctx.L2_INIT_WEIGHTS)), actual = cwr[1] / cwr[6];
  assert.ok(implied > actual * 0.75 && implied < actual * 1.33,
    'コース由来のオッズ比 ' + implied.toFixed(1) + ':1 が実勢 ' + actual.toFixed(1) + ':1 と乖離');
});
t('この見張りは、以前の二重計上を見分ける（courseNorm −4.0 / 手で置いた racerCWR 4.0・stadCWR 3.5）', () => {
  const cwr = ctx.COURSE_WIN_RATE, actual = cwr[1] / cwr[6];
  const idx = (n) => Array.from(ctx.FEATURE_PIPELINE).findIndex((f) => f.name === n);
  const a = Array.from(ctx.L2_INIT_WEIGHTS); a[idx('courseNorm')] = -4.0;
  assert.ok(Math.exp(courseSpread(a)) > actual * 10, 'courseNorm −4.0: ' + Math.exp(courseSpread(a)).toFixed(0));
  const b = Array.from(ctx.L2_INIT_WEIGHTS); b[idx('courseNorm')] = 0; b[idx('racerCWR')] = 4.0; b[idx('stadCWR')] = 3.5;
  assert.ok(Math.exp(courseSpread(b)) > actual * 10, '手で置いた重み: ' + Math.exp(courseSpread(b)).toFixed(0));
});

console.log('[localStorage migration]');
t('CURRENT_SCHEMA が 4 以上（w[3] リセット migration を含む）', () => {
  assert.ok(ctx.CURRENT_SCHEMA >= 4, 'schema version が上がっていないと既存重みが直らない');
});

t('古い端末 (schema 3) の学習済みの重みは、移行の最後 (v7) で消える', () => {
  // v4 の移行（index 3 を 0 に戻す）は、その前に通る。2026-11-30 の v7 で、重みは配った値からやり直しになる
  //   （特徴量が 26 個になり、それまでの端末の学習は空の DB で動いていたため。test_l2_pretrained.js）。
  const c2 = makeCtx();
  const learned = new Array(24).fill(0.5);
  learned[3] = -4.0;
  c2.localStorage.setItem('boatrace_weights', JSON.stringify(learned));
  c2.localStorage.setItem('boatrace_schema_version', '3');
  c2._runMigrations();
  assert.strictEqual(c2.localStorage.getItem('boatrace_weights'), null, '古い重みが残っている');
  assert.strictEqual(c2.localStorage.getItem('boatrace_schema_version'), String(c2.CURRENT_SCHEMA));
});

console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail);
