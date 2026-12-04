/**
 * 🔥穴予想の選び方（2026-12-04。docs/history/2026-12-2.md「🔥穴予想を直す」）
 *
 *   pickAnaBets（src/analysis/bet_generation.js）と、それを使う 2 か所が同じ選び方になること:
 *     - predictRace の bets.ana（履歴・成績に入る買い目。src/analysis/predict_race.js）
 *     - レース詳細の 🔥 の欄（src/reporting/race_detail_bets.js）
 *   選び方: 推奨の 3 連単を除き、
 *     - 10 分以内のオッズがある時 = オッズ 15 倍以上の組を、AI の確率の高い順に N 点（EV = 確率 × オッズ では選ばない）
 *     - オッズが古い（10 分超）・無い時 = 1 着が◎以外の組を、AI の確率の高い順に N 点
 *
 *   node scripts/tests/test_ana_bets.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx, formByClass } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', e.message); fail++; }
}

// vm の中で作った配列は、外の配列と型が違うので、比べる前に外の値にする
const plain = (x) => JSON.parse(JSON.stringify(x));
const ctx = makeCtx();
const MIN = ctx.ANA_MIN_ODDS;
const fx = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'golden', 'race_konsen.json'), 'utf8'));

// 6 艇の印（確率の高い順）。ORDER_MODEL の値（s2・s3）が無いので、2 着・3 着は Plackett–Luce
const MARKS = [1, 2, 3, 4, 5, 6].map((boat, i) => ({ boat, prob: [0.42, 0.2, 0.15, 0.11, 0.08, 0.04][i] }));
const DIST = ctx.buildTrifectaProbDist(MARKS);
const byProb = (a, b) => DIST[b] - DIST[a];
// 市場のオッズの形（控除 25%）。確率が低い組ほど高い
function marketOdds(dist, k) {
  const o = {};
  Object.keys(dist).forEach((c) => { o[c] = Math.round((0.75 / dist[c]) * (k ? k(c) : 1) * 10) / 10; });
  return o;
}

console.log('[pickAnaBets]');
t('オッズがある時: 15 倍以上の組だけを、AI の確率の高い順に（1 着が◎の組も入る）', () => {
  const odds = marketOdds(DIST);
  const r = ctx.pickAnaBets(MARKS, odds, { topN: 3 });
  const want = Object.keys(odds).filter((c) => odds[c] >= MIN).sort(byProb).slice(0, 3);
  assert.strictEqual(r.mode, 'odds');
  assert.deepStrictEqual(plain(r.picks.map((p) => p.combo)), want);
  r.picks.forEach((p) => { assert.strictEqual(p.odds, odds[p.combo]); assert.strictEqual(p.prob, DIST[p.combo]); });
  assert.ok(want.some((c) => c[0] === '1'), '1 着が◎の組も候補に入る: ' + want);
  assert.ok(Object.keys(odds).some((c) => odds[c] < MIN && DIST[c] > DIST[want[0]]), '15 倍未満の、もっと確率の高い組がある（それは選ばない）');
});
t('境目: ちょうど 15 倍は入る・14.9 倍は入らない', () => {
  const odds = {};
  Object.keys(DIST).forEach((c) => { odds[c] = 100; });
  const top = Object.keys(DIST).sort(byProb);
  odds[top[0]] = 14.9;
  odds[top[1]] = MIN;
  const r = ctx.pickAnaBets(MARKS, odds, { topN: 2 });
  assert.deepStrictEqual(plain(r.picks.map((p) => p.combo)), [top[1], top[2]]);
});
t('EV（確率 × オッズ）では選ばない: EV がいちばん大きい組より、確率の高い組が先', () => {
  const odds = marketOdds(DIST);
  const low = Object.keys(DIST).sort(byProb).pop(); // いちばん確率の低い組
  odds[low] = 5000; // EV が飛び抜けて大きい
  const r = ctx.pickAnaBets(MARKS, odds, { topN: 3 });
  assert.ok(r.picks.every((p) => p.combo !== low), r.picks.map((p) => p.combo).join(','));
  assert.ok(r.picks.every((p, i) => i === 0 || r.picks[i - 1].prob >= p.prob), '確率の高い順');
});
t('推奨の買い目（excludeCombos）と同じ組は入れない（B13）', () => {
  const odds = marketOdds(DIST);
  const first = ctx.pickAnaBets(MARKS, odds, { topN: 3 }).picks.map((p) => p.combo);
  const r = ctx.pickAnaBets(MARKS, odds, { topN: 3, excludeCombos: [first[0], first[1]] });
  assert.ok(!r.picks.some((p) => p.combo === first[0] || p.combo === first[1]));
  assert.strictEqual(r.picks[0].combo, first[2]);
});
t('オッズが無い時（null・空）: 1 着が◎以外の組を確率の高い順（推奨は除く）', () => {
  [null, undefined, {}].forEach((odds) => {
    const r = ctx.pickAnaBets(MARKS, odds, { topN: 3, excludeCombos: ['2-1-3'] });
    const want = Object.keys(DIST).filter((c) => c[0] !== '1' && c !== '2-1-3').sort(byProb).slice(0, 3);
    assert.strictEqual(r.mode, 'ai');
    assert.deepStrictEqual(plain(r.picks.map((p) => p.combo)), want);
    r.picks.forEach((p) => assert.strictEqual(p.odds, null));
  });
});
t('点数: 0 点は空・6 点は 6 点・印が 3 艇未満は空', () => {
  const odds = marketOdds(DIST);
  assert.deepStrictEqual(plain(ctx.pickAnaBets(MARKS, odds, { topN: 0 }).picks), []);
  assert.strictEqual(ctx.pickAnaBets(MARKS, odds, { topN: 6 }).picks.length, 6);
  assert.strictEqual(ctx.pickAnaBets(MARKS, null, { topN: 6 }).picks.length, 6);
  assert.deepStrictEqual(plain(ctx.pickAnaBets(MARKS.slice(0, 2), odds, { topN: 3 }).picks), []);
  // 印が無い（予想が作れなかった）時も、落ちずに空を返す
  [[], null, undefined].forEach((m) => {
    [odds, null].forEach((o) => assert.deepStrictEqual(plain(ctx.pickAnaBets(m, o, { topN: 3 }).picks), [], String(m)));
  });
  assert.strictEqual(ctx.pickAnaBets(MARKS, odds).picks.length, 3, '既定は 3 点');
});
t('オッズの値: 文字列の数は数として読む・無い組や数でない値は選ばない', () => {
  const top = Object.keys(DIST).sort(byProb);
  const odds = {};
  odds[top[0]] = 'abc';
  odds[top[1]] = '20';
  odds[top[3]] = 30; // top[2] はオッズが無い
  const r = ctx.pickAnaBets(MARKS, odds, { topN: 3 });
  assert.deepStrictEqual(plain(r.picks.map((p) => p.combo)), [top[1], top[3]]);
  assert.strictEqual(r.picks[0].odds, 20);
});

// ---- predictRace の bets.ana ----
const SET = { betCount3: '10', betCount2: '5', betCountAna: '3', betMethod: 'prob', evMode: false, kpiMode: 'balanced' };
function predict(c, oddsData, settings) {
  Object.assign(c, {
    formDB: formByClass(c, '20260725', fx.program.boats),
    programData: { [fx.sid]: { [fx.rno]: fx.program } },
    previewData: { [fx.sid]: { [fx.rno]: fx.preview } },
    oddsData, racerDB: {}, stadiumDB: {}, l2trainStep: 0,
    settings: Object.assign({}, SET, settings || {}),
  });
  return c.predictRace(fx.sid, fx.rno);
}
const base = predict(makeCtx(), { odds: [] });
const TRI = marketOdds(ctx.buildTrifectaProbDist(base.marks));
// オッズを使わない時に選ばれる 3 点は、人気になっている（15 倍未満）ことにする → オッズを使う時は選ばれない
const AI3 = plain(base.ana);
AI3.forEach((c) => { TRI[c] = 12.0; });
const ODDS = Object.assign({}, fx.odds, { trifecta: TRI });
const nowIso = () => new Date().toISOString();
const agoIso = (min) => new Date(Date.now() - min * 60000).toISOString();
function wantAna(b, odds, n) {
  return plain(ctx.pickAnaBets(b.marks, odds, { topN: n || 3, excludeCombos: b.trifecta.map((x) => x.combo) }).picks.map((p) => p.combo));
}

console.log('[predictRace の bets.ana]');
t('10 分以内のオッズ: 推奨を除いた 15 倍以上の組を確率の高い順に 3 点', () => {
  const b = predict(makeCtx(), { odds: [ODDS], updated_at: nowIso() });
  const want = wantAna(b, ODDS.trifecta);
  assert.strictEqual(want.length, 3);
  assert.deepStrictEqual(plain(b.ana), want);
  b.ana.forEach((c) => assert.ok(ODDS.trifecta[c] >= MIN, c + ' ' + ODDS.trifecta[c]));
  assert.ok(!b.ana.some((c) => b.trifecta.some((x) => x.combo === c)), '推奨と重ならない');
  assert.strictEqual(AI3.length, 3);
  assert.ok(!b.ana.some((c) => AI3.includes(c)), '15 倍未満の組は選ばない（オッズを使わない時の 3 点 ' + AI3 + '）: ' + b.ana);
});
t('古いオッズ（10 分超）は使わない: 1 着が◎以外の組を確率の高い順', () => {
  const b = predict(makeCtx(), { odds: [ODDS], updated_at: agoIso(30) });
  assert.deepStrictEqual(plain(b.ana), wantAna(b, null));
  assert.ok(b.ana.every((c) => Number(c[0]) !== b.marks[0].boat));
});
t('取得時刻の無いオッズも使わない / そのレースだけ新しく取り直したオッズ（_live_at）は使う', () => {
  const b1 = predict(makeCtx(), { odds: [ODDS] });
  assert.deepStrictEqual(plain(b1.ana), wantAna(b1, null));
  const live = Object.assign({}, ODDS, { _live_at: Date.now() - 60000 });
  const b2 = predict(makeCtx(), { odds: [live], updated_at: agoIso(120) });
  assert.deepStrictEqual(plain(b2.ana), wantAna(b2, ODDS.trifecta));
});
t('オッズが無い時: 1 着が◎以外の組を確率の高い順', () => {
  const b = predict(makeCtx(), { odds: [] });
  assert.deepStrictEqual(plain(b.ana), wantAna(b, null));
});
t('EV モード（自動・新しいオッズ）でも、穴は EV ではなく確率の高い順', () => {
  const b = predict(makeCtx(), { odds: [ODDS], updated_at: nowIso() }, { evMode: true, betMethod: 'auto' });
  assert.strictEqual(b.evApplied, true);
  assert.deepStrictEqual(plain(b.ana), wantAna(b, ODDS.trifecta));
});
t('点数: 0 点は空・6 点は 6 点・上限 6 点', () => {
  const od = { odds: [ODDS], updated_at: nowIso() };
  assert.strictEqual(predict(makeCtx(), od, { betCountAna: '0' }).ana.length, 0);
  const b6 = predict(makeCtx(), od, { betCountAna: '6' });
  assert.deepStrictEqual(plain(b6.ana), wantAna(b6, ODDS.trifecta, 6));
  assert.strictEqual(predict(makeCtx(), od, { betCountAna: '9' }).ana.length, 6);
});

// ---- 画面: レース詳細の 🔥 の欄 ----
function anaBlock(html) {
  const i = html.indexOf('🔥 穴予想');
  assert.ok(i >= 0, '🔥 の欄が無い');
  return html.slice(i);
}
function render(c, b, raceOdds) {
  return c._renderRaceDetailBets({ sid: fx.sid, rn: fx.rno, race: fx.program, pred: b, progPred: null, hasRealPreview: true, raceOdds });
}
const chips = (block) => [...block.matchAll(/<span class="bet-chip">(\d-\d-\d)/g)].map((m) => m[1]);

console.log('[レース詳細の 🔥 の欄]');
t('10 分以内のオッズ: 保存される買い目と同じ組・オッズを出す・EV は出さない', () => {
  const c = makeCtx();
  const b = predict(c, { odds: [ODDS], updated_at: nowIso() });
  const block = anaBlock(render(c, b, ODDS));
  assert.deepStrictEqual(chips(block), plain(b.ana));
  assert.ok(block.includes('オッズ' + MIN + '倍以上の組を、AIの確率が高い順に'), block.slice(0, 300));
  b.ana.forEach((cb) => assert.ok(block.includes(cb + ' <span class="fs-9 c-dim">' + (b.marks && (100 * c.buildTrifectaProbDist(b.marks)[cb]).toFixed(2)) + '%</span><span class="odds-val"> ' + ODDS.trifecta[cb].toFixed(1) + '倍</span>'), cb));
  assert.ok(!/EV/.test(block), 'EV を出さない: ' + block);
  assert.ok(block.includes('過去の検証（3点）'), '過去の成績の注記');
});
t('古いオッズ: AI の確率だけで選んだ組（保存される買い目と同じ）・オッズは出さない', () => {
  const c = makeCtx();
  const b = predict(c, { odds: [ODDS], updated_at: agoIso(30) });
  const block = anaBlock(render(c, b, ODDS));
  assert.deepStrictEqual(chips(block), plain(b.ana));
  assert.ok(block.includes('オッズが' + c.ODDS_STALE_EV_MIN + '分より古いため、AIの確率だけで選択（1着は◎以外）'), block.slice(0, 300));
  assert.ok(!block.includes('倍</span>') && !/EV/.test(block));
});
t('オッズ未取得: AI の確率だけで選んだ組', () => {
  const c = makeCtx();
  const b = predict(c, { odds: [] });
  const block = anaBlock(render(c, b, null));
  assert.deepStrictEqual(chips(block), plain(b.ana));
  assert.ok(block.includes('オッズ未取得 — AIの確率だけで選択（1着は◎以外）'));
});
t('0 点の設定: 「買わない設定」とだけ出す', () => {
  const c = makeCtx();
  const b = predict(c, { odds: [ODDS], updated_at: nowIso() }, { betCountAna: '0' });
  const block = anaBlock(render(c, b, ODDS));
  assert.ok(block.includes('0点（買わない設定）') && chips(block).length === 0);
});

console.log('\n=== Result: ' + pass + ' passed, ' + fail + ' failed ===');
process.exit(fail ? 1 : 0);
