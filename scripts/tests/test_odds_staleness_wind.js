/**
 * オッズ鮮度と EV / 風向と穴判定 / 推奨買い目の過去成績（2026-11-20）
 *
 *   - _raceOddsAgeMin: このレースの live 取得 (_live_at) と bulk updated_at の新しい方で分を返す
 *   - EV モードは ODDS_STALE_EV_MIN (10) 分より古いオッズでは使わない（確率順に落とし、その旨を出す）
 *   - 詳細画面: オッズの取得からの経過、EV で選んだ買い目が最新オッズで EV<1 なら「妙味消失」
 *   - 穴判定: 風 5m 以上は、向きを問わず穴（2026-11-29。11-20 に追い風だけ外したが、3 年のデータでは追い風も
 *     向かい風と同じだけ 1 コースを弱くし、万舟率の上がり方も向きで変わらない）。本命の判定が先
 *
 *   node scripts/tests/test_odds_staleness_wind.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx, formWith, formByClass } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', e.message); fail++; }
}
const load = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'golden', n + '.json'), 'utf8'));

function setup(ctx, fx, oddsData, settings, preview) {
  Object.assign(ctx, {
    programData: { [fx.sid]: { [fx.rno]: fx.program } },
    previewData: { [fx.sid]: { [fx.rno]: preview || fx.preview } },
    oddsData, racerDB: {}, stadiumDB: {}, l2trainStep: 0,
    settings: Object.assign({ betCount3: '10', betCount2: '5', betMethod: 'auto', evMode: true, kpiMode: 'off', evMin: '0.5' }, settings),
  });
}

console.log('[オッズの鮮度]');
t('_raceOddsAgeMin: live と bulk の新しい方、どちらも無ければ null', () => {
  const ctx = makeCtx();
  const now = Date.parse('2026-11-20T12:00:00Z');
  ctx.oddsData = { updated_at: '2026-11-20T11:30:00Z' };
  assert.strictEqual(ctx._raceOddsAgeMin({}, now), 30);
  assert.strictEqual(ctx._raceOddsAgeMin({ _live_at: now - 3 * 60000 }, now), 3, 'live が新しい');
  assert.strictEqual(ctx._raceOddsAgeMin({ _live_at: now - 90 * 60000 }, now), 30, 'bulk が新しい');
  ctx.oddsData = {};
  assert.strictEqual(ctx._raceOddsAgeMin({}, now), null);
});
t('EV モード: 新しいオッズなら EV、10 分超・時刻不明なら確率順に落として明示', () => {
  const fx = load('race_konsen');
  const ctx = makeCtx();
  setup(ctx, fx, { odds: [fx.odds], updated_at: new Date().toISOString() });
  let b = ctx.predictRace(fx.sid, fx.rno);
  assert.strictEqual(b.evApplied, true);
  assert.strictEqual(b.evSkippedStale, false);
  setup(ctx, fx, { odds: [fx.odds], updated_at: new Date(Date.now() - 25 * 60000).toISOString() });
  b = ctx.predictRace(fx.sid, fx.rno);
  assert.strictEqual(b.evApplied, false, '25 分前のオッズで EV を使った');
  assert.strictEqual(b.evSkippedStale, true);
  assert.strictEqual(b.oddsAgeMin, 25);
  setup(ctx, fx, { odds: [fx.odds] });
  b = ctx.predictRace(fx.sid, fx.rno);
  assert.strictEqual(b.evApplied, false, '時刻不明のオッズで EV を使った');
});
t('live 取得 (_live_at) が新しければ bulk が古くても EV を使う', () => {
  const fx = load('race_konsen');
  const ctx = makeCtx();
  const live = Object.assign({}, fx.odds, { _live_at: Date.now() - 60000 });
  setup(ctx, fx, { odds: [live], updated_at: new Date(Date.now() - 3 * 3600000).toISOString() });
  assert.strictEqual(ctx.predictRace(fx.sid, fx.rno).evApplied, true);
});
// 2026-12-19: 推奨買い目の欄を、予想の根拠の下に戻した（利用者の依頼「両方出す」）。
t('詳細画面: 予想の根拠があり、取得からの経過と、古い時の警告・妙味消失の表示がある', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'reporting', 'race_detail_bets.js'), 'utf8');
  assert.ok(src.includes("' 分前に取得'"));
  assert.ok(src.includes('古いオッズの EV は過大に出ます'));
  assert.ok(src.includes('妙味消失'));
  assert.ok(src.includes('確率順で選んでいます'));
  // 2026-12-01: 全データの集計を予想に入れた後の検証の値（docs/BACKTEST.md「全データの集計 (form)」結果 3。
  //   当てはめに使っていない 2 年・110,072 レース: 的中 53.25%・回収率 0.809・1 号艇の単勝 0.905）
  assert.ok(/回収率 '\s*\+\s*'<b style="color:var\(--danger\)">81%<\/b>/.test(src), '推奨買い目に過去の回収率が無い');
  assert.ok(src.includes('過去 2 年の検証: 三連単 確率順 10 点の的中率 53%・回収率 '), '検証の期間と的中率が無い');
  assert.ok(src.includes('（単勝 1 号艇ベタ買い 90%）'), '比べる相手（1 号艇の単勝）が無い');
  // 文書の数字と同じ（数字を変えたら、文書も画面も直す）
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'BACKTEST.md'), 'utf8');
  assert.ok(doc.includes('3 連単 10 点 53.25%・回収率 0.809') && doc.includes('回収率 0.905（111,284 レース）'), 'docs/BACKTEST.md の数字と合わない');
  // 2026-12-03: 進入の動きと場の印を足した後に測り直した値（同じ 2 年・110,066 レース）。四捨五入した画面の数字は同じ
  assert.ok(doc.includes('53.22% → 53.29%（+0.07 [−0.02, +0.16]）') && doc.includes('3 連単 0.809 → 0.809'), 'docs/BACKTEST.md の、測り直した数字と合わない');
  assert.ok(src.includes('的中 53.29%・回収率 0.809'), '測り直した数字の覚え書きが無い');
  assert.ok(src.includes('_renderRaceReason('), '予想の根拠を出していない');
  assert.ok(src.includes('長期的には損失になる前提で、参考情報としてお使いください。'), '損失の前提の注記が無い');
});

console.log('[風と穴判定]');
function withWind(fx, ws, wd) {
  const pv = JSON.parse(JSON.stringify(fx.preview));
  pv.weather = Object.assign({}, pv.weather || {}, { wind_speed: ws, wind_direction: wd, wave_height: 1 });
  return pv;
}
// 選手の成績の集計は、番組表の級に見合った値で作る（_vm_harness の formByClass。空のままだと 6 艇とも「集計に居ない選手」に
//   なり、1 着確率がどの艇も 32% に届かず、風が無くても穴の判定になる）
const typeWith = (name, ws, wd) => {
  const fx = load(name);
  const ctx = makeCtx();
  ctx.formDB = formByClass(ctx, '20260725', fx.program.boats);
  setup(ctx, fx, { odds: [] }, { evMode: false, betMethod: 'prob' }, withWind(fx, ws, wd));
  return ctx.predictRace(fx.sid, fx.rno).raceType;
};
t('風 6m は、追い風・向かい風・横風のどれでも穴（混戦レース）', () => {
  // 風向の番号は公式ページの矢印: 5 = 右向き = 追い風、13 = 左向き = 向かい風、1 = 上向き・9 = 下向き = 横風
  const ctx = makeCtx();
  assert.ok(ctx.TAIL_WIND_DIRS.indexOf(5) >= 0 && ctx.HEAD_WIND_DIRS.indexOf(13) >= 0);
  assert.strictEqual(typeWith('race_konsen', 0, 0), 'middle', 'フィクスチャが混戦でない');
  for (const wd of [5, 13, 1, 9]) assert.strictEqual(typeWith('race_konsen', 6, wd), 'ana', '風向 ' + wd + ' の 6m で穴にならない');
  // 2026-11-20〜11-28 は、追い風だけ「イン有利」として穴にしていなかった
  assert.strictEqual(typeWith('race_konsen', 5, 5), 'ana', '追い風 5m');
});
t('風 4m では、向きを問わず穴にしない（境目は 5m）', () => {
  assert.strictEqual(makeCtx().TUNING.RACE_TYPE.ANA_WIND_SPEED_MS, 5);
  for (const wd of [5, 13, 1, 9]) assert.strictEqual(typeWith('race_konsen', 4, wd), 'middle', '風向 ' + wd);
});
t('本命の判定が先（1 着確率 50% 超・上位 2 艇で 65% 超なら、風 6m でも本命）', () => {
  // 1 号艇が飛び抜けて強い出走表（番組表の値も、集計の値も。ほかの 5 艇は弱い）。強い風は 1 コースの確率を下げるが、
  //   それでも本命の条件を満たす
  const fx = load('race_honmei');
  fx.program.race_date = '2026-11-30';
  fx.program.boats.forEach((b) => {
    const top = b.racer_boat_number === 1;
    Object.assign(b, { racer_class_number: top ? 1 : 4, racer_national_top_1_percent: top ? 8.6 : 3.2, racer_national_top_2_percent: top ? 62 : 14, racer_national_top_3_percent: top ? 76 : 26 });
  });
  const form = formWith(makeCtx(), '20261129', fx.program.boats.map((b) => (b.racer_boat_number === 1
    ? { rid: b.racer_number, jr: 1.0, mult: 1.7, res: -0.8 } : { rid: b.racer_number, jr: -0.6, mult: 0.5, res: 0.5 })));
  for (const wd of [5, 13]) {
    const ctx = makeCtx({ form });
    setup(ctx, fx, { odds: [] }, { evMode: false, betMethod: 'prob' }, withWind(fx, 6, wd));
    const bets = ctx.predictRace(fx.sid, fx.rno);
    const p = bets.marks.map((m) => m.prob).sort((a, b) => b - a);
    assert.ok(p[0] > 0.5 && p[0] + p[1] > 0.65, '風向 ' + wd + ': このフィクスチャは本命の条件を満たす前提（1 着確率 ' + p[0] + '）');
    assert.strictEqual(bets.raceType, 'honmei', '風向 ' + wd);
  }
  // 本命の条件を満たさないレースは、風 6m なら穴（判定は確率から。風で確率が下がって条件を外れることはある）
  for (const name of ['race_honmei', 'race_konsen']) {
    for (const wd of [5, 13]) {
      const f2 = load(name);
      const ctx = makeCtx();
      ctx.formDB = formByClass(ctx, '20260725', f2.program.boats);
      setup(ctx, f2, { odds: [] }, { evMode: false, betMethod: 'prob' }, withWind(f2, 6, wd));
      const bets = ctx.predictRace(f2.sid, f2.rno);
      const p = bets.marks.map((m) => m.prob).sort((a, b) => b - a);
      const honmei = p[0] > 0.5 && p[0] + p[1] > 0.65;
      assert.strictEqual(bets.raceType, honmei ? 'honmei' : 'ana', name + ' 風向 ' + wd + '（1 着確率 ' + p[0].toFixed(3) + '）');
    }
  }
});

console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail);
