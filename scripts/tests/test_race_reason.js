/**
 * レース詳細の「予想の根拠」（2026-12-17。src/reporting/race_detail_reason.js）
 *
 *   ◎の艇がなぜ◎になったかを、予想の計算（L2 の重み × 特徴量）から出す。2026-12-19: その下に推奨買い目も出す（両方）。
 *     - 特徴量のどの項目も、読める単位（コース・選手の力・モーター・展示…）のどれかに入る
 *     - 単位ごとの寄与を足すと、予想の計算そのもの（l2Predict）と同じ確率になる（作り話の理由を出さない）
 *     - 画面は 予想の根拠 → 推奨買い目（3 連単・2 連単）→ 🔥穴予想 の順
 *     - 集計が無い時（L1 だけ）は L1 の採点の理由。締切後に◎が変わった時は「出せない」と書く
 *
 *   node scripts/tests/test_race_reason.js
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
const load = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'golden', n + '.json'), 'utf8'));
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

function setup(name, opts) {
  const fx = load(name);
  const c = makeCtx(opts && opts.noForm ? { form: null } : undefined);
  if (!(opts && opts.noForm)) c.formDB = formByClass(c, '20260725', fx.program.boats);
  Object.assign(c, {
    programData: { [fx.sid]: { [fx.rno]: fx.program } },
    previewData: { [fx.sid]: { [fx.rno]: fx.preview } },
    oddsData: { odds: [] },
    settings: { betCount3: '10', betCount2: '5', betCountAna: '3', betMethod: 'prob' },
  });
  return { c, fx };
}

console.log('[単位の割り当て]');
t('特徴量のどの項目も、読める単位に入る', () => {
  const { c } = setup('race_konsen');
  const miss = c.FEATURE_PIPELINE.map((f) => f.name).filter((n) => !c._reasonGroupOf(n));
  assert.strictEqual(miss.length, 0, '単位の無い項目: ' + miss.join(', '));
  assert.strictEqual(c.FEATURE_PIPELINE.length, c.L2_NB);
});

console.log('[寄与の合計 = 予想の計算]');
for (const name of ['race_konsen', 'race_honmei', 'race_arare']) {
  t(name + ': 単位ごとの寄与の合計から作った確率が l2Predict と同じ', () => {
    const { c, fx } = setup(name);
    const b = c.predictRace(fx.sid, fx.rno);
    assert.ok(b.formOk && b.l2base && b.l2boats && b.l2base.length === b.l2boats.length);
    const logits = b.l2base.map((base) => {
      const ct = c._reasonContrib(base);
      return c.L2_BIAS + Object.keys(ct).reduce((s, g) => s + ct[g], 0);
    });
    const mx = Math.max(...logits);
    const ex = logits.map((z) => Math.exp(z - mx));
    const sum = ex.reduce((a, x) => a + x, 0);
    const want = c.l2Predict(b.l2base.map((x) => c.l2Expand(x)));
    ex.forEach((e, i) => assert.ok(Math.abs(e / sum - want[i]) < 1e-9, '艇 ' + b.l2boats[i] + ' の確率が合わない'));
  });
}

console.log('[画面]');
t('直前予想: 予想の根拠の下に推奨買い目が出る（🔥穴予想も残る）', () => {
  const { c, fx } = setup('race_konsen');
  const b = c.predictRace(fx.sid, fx.rno);
  const d = c._raceReasonData(b);
  assert.strictEqual(d.kind, 'l2');
  assert.strictEqual(d.top.boat, b.marks[0].boat);
  assert.ok(d.top.plus.length >= 1, '◎の強みが 1 つも無い');
  const html = c._renderRaceDetailBets({ sid: fx.sid, rn: fx.rno, race: fx.program, pred: b, progPred: null, hasRealPreview: true, preview: fx.preview, raceOdds: null });
  const s = text(html);
  assert.ok(s.includes('予想の根拠') && s.includes('直前予想ベース'), s);
  assert.ok(s.includes('強み:'), s);
  // 2026-12-19: 推奨買い目も出す（利用者の依頼「両方出す」）。順は 根拠 → 推奨買い目 → 🔥穴予想
  assert.ok(s.includes('推奨買い目') && s.includes('過去 2 年の検証') && s.includes('長期的には損失'), '推奨買い目の欄が無い');
  assert.ok(s.includes('3連単推奨') && s.includes('2連単推奨'), '3 連単・2 連単の組が無い');
  assert.ok(s.includes(b.trifecta[0].combo), '予想の 3 連単の組が出ていない');
  assert.ok(s.indexOf('予想の根拠') < s.indexOf('推奨買い目'), '推奨買い目が根拠より上にある');
  assert.ok(s.includes('穴予想'), '🔥穴予想が消えた');
  assert.ok(s.indexOf('推奨買い目') < s.indexOf('穴予想'), '🔥穴予想が推奨買い目より上にある');
  // 買い目は記録・的中判定のために作り続ける
  assert.ok(Array.isArray(b.trifecta) && b.trifecta.length > 0, '3 連単の買い目を作らなくなった');
});
t('番組予想（展示前）: 番組予想の根拠と、番組予想の推奨買い目が出る', () => {
  const { c, fx } = setup('race_konsen');
  const pp = c.predictRaceProgram(fx.sid, fx.rno);
  const html = c._renderRaceDetailBets({ sid: fx.sid, rn: fx.rno, race: fx.program, pred: null, progPred: pp, hasRealPreview: false, raceOdds: null });
  const s = text(html);
  assert.ok(s.includes('予想の根拠') && s.includes('番組予想ベース'), s);
  assert.ok(s.includes('推奨買い目') && s.includes('3連単推奨') && s.includes('展示航走後に最終版の買い目に更新されます'), s);
  assert.ok(s.indexOf('予想の根拠') < s.indexOf('推奨買い目'), '推奨買い目が根拠より上にある');
});
t('集計が無い時（L1 だけ）: 簡易な採点の理由を出す', () => {
  const { c, fx } = setup('race_konsen', { noForm: true });
  const b = c.predictRace(fx.sid, fx.rno);
  assert.ok(!b.formOk);
  const d = c._raceReasonData(b);
  assert.strictEqual(d && d.kind, 'l1');
  const s = text(c._renderRaceReason({ pred: b, livePred: b, race: fx.program, preview: fx.preview, label: '直前予想' }));
  assert.ok(s.includes('簡易な採点'), s);
});
t('締切後に◎が変わった時: 根拠は出せないと書く', () => {
  const { c, fx } = setup('race_konsen');
  const live = c.predictRace(fx.sid, fx.rno);
  const locked = { marks: live.marks.slice().reverse(), formOk: true };
  const d = c._raceReasonData(locked, live);
  assert.strictEqual(d.kind, 'changed');
  const s = text(c._renderRaceReason({ pred: locked, livePred: live, race: fx.program, preview: fx.preview, label: '直前予想' }));
  assert.ok(s.includes('根拠は出せません'), s);
});
t('外から来た文字（選手名）はエスケープする', () => {
  const { c, fx } = setup('race_konsen');
  const race = JSON.parse(JSON.stringify(fx.program));
  const b = c.predictRace(fx.sid, fx.rno);
  race.boats.forEach((x) => { x.racer_name = '<img src=x onerror=alert(1)>'; });
  const html = c._renderRaceReason({ pred: b, livePred: b, race, preview: fx.preview, label: '直前予想' });
  assert.ok(!html.includes('<img'), 'エスケープされていない');
});

console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
