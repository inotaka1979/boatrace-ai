/**
 * 風の採点（過去 3 年の集計の表）と、展示の順位（展示が届く前のレース）
 *
 * 2026-11-29:
 *   1. 風の採点を、過去 3 年の集計の表 (src/analysis/wind_table.js) に置き換えた。
 *      それまでの採点（向かい風で 1 コース −8・追い風で +4・波高・風と波の交差項）は、見ていない期間で確かめると、
 *      風を何も見ない場合より予想を悪くしていた（docs/BACKTEST.md「風の採点」）。
 *   2. 展示がまだ届いていないレース（previews の行はあるが、展示タイムは全艇 0・ST は全艇 null）で、
 *      1 号艇が毎回「展示タイム最速」「ST 1 位」になっていたのを直した（score_helpers.js の previewRanks）。
 *
 *   node scripts/tests/test_wind_score.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
const FIX = path.join(ROOT, 'scripts', 'tests', 'fixtures');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const TRAITS = readJson(path.join(ROOT, 'data', 'db', 'venue_traits.json'));
const BUCKET_CASES = readJson(path.join(FIX, 'wind_buckets.json')).cases;
const BEFORE = readJson(path.join(FIX, 'previews_before_exhibition.json'));
const KONSEN = readJson(path.join(ROOT, 'tests', 'fixtures', 'golden', 'race_konsen.json'));
const clone = (v) => JSON.parse(JSON.stringify(v));
const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
const SETTINGS = { betCount3: 10, betCount2: 5, betCountAna: 3, betMethod: 'prob', evMode: false, kpiMode: 'balanced' };

let pass = 0, fail = 0;
const queue = [];
function t(name, fn) { queue.push([name, fn]); }
function section(title) { queue.push([title, null]); }

const ctx = makeCtx();
const TABLE = ctx.WIND_SCORE_TABLE;
const BUCKETS = Array.from(ctx.WIND_SCORE_BUCKETS);
const TEMP = ctx.L1_TEMPERATURE;
// 区分ごとの代表の（風速, 風向の番号）
const WX = {
  calm: [1, 17], tail34: [3, 5], tail5: [6, 4], head34: [4, 13], head5: [5, 12],
  right34: [3, 1], right5: [7, 16], left34: [4, 9], left5: [8, 10],
};
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, (msg || '') + ' ' + a + ' ≠ ' + b);

// ------------------------------------------------------------------------------------------
section('[windBucketKey: 風速・風向の番号 → 風の区分（集計と同じ表）]');
t('対応表 200 行すべて（弱い風 / 向き 4 × 強さ 2 / 気象が無い / 向きが決まらない）', () => {
  assert.strictEqual(BUCKET_CASES.length, 200);
  for (const [w, wd, , app] of BUCKET_CASES) {
    assert.strictEqual(ctx.windBucketKey(w, wd), app, 'windBucketKey(' + w + ', ' + wd + ')');
  }
});
t('代表の 9 通りが、表の 9 区分に 1 つずつ当たる', () => {
  assert.deepStrictEqual(BUCKETS, ['calm', 'tail34', 'tail5', 'head34', 'head5', 'right34', 'right5', 'left34', 'left5']);
  for (const b of BUCKETS) assert.strictEqual(ctx.windBucketKey(WX[b][0], WX[b][1]), b);
});
t('文字列の値でも同じ / 風速が読めない・負なら null', () => {
  assert.strictEqual(ctx.windBucketKey('5', '13'), 'head5');
  assert.strictEqual(ctx.windBucketKey('4.0', '5'), 'tail34');
  for (const w of [null, undefined, '', 'abc', NaN, -1, Infinity]) assert.strictEqual(ctx.windBucketKey(w, 13), null, String(w));
});
t('windBucketLabel: 区分 → 向きの言葉（弱い風・不明は空）', () => {
  assert.strictEqual(ctx.windBucketLabel('tail34'), '追い風');
  assert.strictEqual(ctx.windBucketLabel('head5'), '向かい風');
  assert.strictEqual(ctx.windBucketLabel('right5'), '右横風');
  assert.strictEqual(ctx.windBucketLabel('left34'), '左横風');
  for (const k of ['calm', '', null, undefined, 'x', 'xhead5']) assert.strictEqual(ctx.windBucketLabel(k), '', String(k));
});

// ------------------------------------------------------------------------------------------
section('[windScoreDelta: 表の値 × 温度 ÷ 100]');
t('24 場 × 9 区分 × 6 コースのすべてで、表の値のとおり', () => {
  assert.strictEqual(TEMP, 25);
  let n = 0;
  for (let sid = 1; sid <= 24; sid++) {
    BUCKETS.forEach((b, bi) => {
      for (let c = 1; c <= 6; c++) {
        near(ctx.windScoreDelta(sid, WX[b][0], WX[b][1], c), (TEMP * TABLE[sid][bi][c - 1]) / 100, sid + '/' + b + '/' + c);
        n++;
      }
    });
  }
  assert.strictEqual(n, 24 * 9 * 6);
});
t('場の番号は文字列でもよい。1〜24 でなければ全国の行', () => {
  const bi = BUCKETS.indexOf('head5');
  near(ctx.windScoreDelta('12', 5, 13, 6), (TEMP * TABLE[12][bi][5]) / 100);
  for (const sid of [0, 25, -1, 'abc', null, undefined, 1.5 /* parseInt → 1 */]) {
    const row = sid === 1.5 ? TABLE[1] : TABLE[0];
    near(ctx.windScoreDelta(sid, 5, 13, 6), (TEMP * row[bi][5]) / 100, 'sid ' + sid);
  }
  assert.notStrictEqual(TABLE[0][bi][0], TABLE[12][bi][0], '全国と住之江の値が同じで、行の取り違えを見分けられない');
});
t('気象が無い（風向の番号 0）・コースが 1〜6 でない時は 0', () => {
  assert.strictEqual(ctx.windScoreDelta(12, 0, 0, 1), 0);
  assert.strictEqual(ctx.windScoreDelta(12, 6, 0, 1), 0);
  assert.strictEqual(ctx.windScoreDelta(12, 6, 17, 1), 0, '3m 以上なのに向きが「無風」');
  for (const c of [0, 7, null, undefined, NaN, '']) assert.strictEqual(ctx.windScoreDelta(12, 5, 13, c), 0, 'course ' + c);
});
t('温度に比例する（score ÷ 温度 が logit なので、1 着率の動く比は温度によらない）', () => {
  const c = makeCtx();
  const d25 = c.windScoreDelta(12, 5, 13, 1);
  c.L1_TEMPERATURE = 50;
  near(c.windScoreDelta(12, 5, 13, 1), d25 * 2);
  assert.ok(d25 !== 0);
});
t('温度が読めない時の既定値は 15（score を確率にする l1ProbsFromScores と同じ値）', () => {
  // 2026-11-30: score → 確率の式は score_helpers.js の l1ProbsFromScores に移った（予想と、番組表だけの予想が同じ関数を使う）。
  //   同じファイルの windScoreDelta と、同じ既定値の式が 2 か所にある。
  const src = fs.readFileSync(path.join(ROOT, 'src', 'analysis', 'score_helpers.js'), 'utf8');
  const expr = "typeof L1_TEMPERATURE === 'number' && L1_TEMPERATURE > 0 ? L1_TEMPERATURE : 15;";
  assert.strictEqual(src.split(expr).length - 1, 2, 'score_helpers.js の既定値の式（windScoreDelta と l1ProbsFromScores）が変わった');
  const v = TABLE[12][BUCKETS.indexOf('head5')][0];
  for (const bad of [0, -5, undefined, null, '25', NaN]) {
    const c = makeCtx();
    c.L1_TEMPERATURE = bad;
    near(c.windScoreDelta(12, 5, 13, 1), (15 * v) / 100, 'L1_TEMPERATURE = ' + bad);
  }
});
t('表の値が数値でない・表に行が無い時は 0（NaN を score に足さない）', () => {
  const bi = BUCKETS.indexOf('head5');
  let c = makeCtx();
  c.WIND_SCORE_TABLE[12][bi][0] = 'x';
  assert.strictEqual(c.windScoreDelta(12, 5, 13, 1), 0);
  c.WIND_SCORE_TABLE[12][bi][0] = Infinity;
  assert.strictEqual(c.windScoreDelta(12, 5, 13, 1), 0);
  c.WIND_SCORE_TABLE[12][bi] = null;
  assert.strictEqual(c.windScoreDelta(12, 5, 13, 1), 0);
  c = makeCtx();
  c.WIND_SCORE_TABLE[12] = undefined;
  assert.strictEqual(c.windScoreDelta(12, 5, 13, 1), 0, '場の行が無い');
  c = makeCtx();
  c.WIND_SCORE_BUCKETS[bi] = 'zzz';       // 表の区分の並びに、その風が無い
  assert.strictEqual(c.windScoreDelta(12, 5, 13, 1), 0, '区分が無い');
  assert.notStrictEqual(c.windScoreDelta(12, 5, 5, 1), 0, 'ほかの区分は引ける');
});

// ------------------------------------------------------------------------------------------
section('[表の中身: 形・大きさ・月に 1 回のデータとの差]');
t('25 行（全国 + 24 場）× 9 区分 × 6 コースの整数。大きさは ±60 以内', () => {
  assert.strictEqual(ctx.WIND_SCORE_UNIT, 100);
  assert.strictEqual(TABLE.length, 25);
  for (let sid = 0; sid <= 24; sid++) {
    assert.strictEqual(TABLE[sid].length, 9, 'sid ' + sid);
    for (const row of TABLE[sid]) {
      assert.strictEqual(row.length, 6, 'sid ' + sid);
      for (const v of row) assert.ok(Number.isInteger(v) && Math.abs(v) <= 60, 'sid ' + sid + ': ' + v);
    }
  }
});
t('全国の行は、3 年のデータの向きどおり（追い風も向かい風も 1 コースを弱くする。弱い風は 1 コースが少し強い）', () => {
  const row = (b) => TABLE[0][BUCKETS.indexOf(b)];
  assert.ok(row('calm')[0] > 0, '弱い風の 1 コース');
  for (const b of ['tail5', 'head5', 'right5']) assert.ok(row(b)[0] <= -5, b + ' の 1 コース: ' + row(b)[0]);
  assert.ok(row('tail5')[1] >= 10, '追い風 5m 以上の 2 コース: ' + row('tail5')[1]);
  for (const c of [3, 4, 5, 6]) assert.ok(row('head5')[c - 1] >= 10, '向かい風 5m 以上の ' + c + ' コース: ' + row('head5')[c - 1]);
  assert.ok(row('head5')[5] > row('head5')[2], '向かい風は外のコースほど大きい');
});
t('1 コース以外は全国共通に近い（場ごとの差は 1 コースの分だけ。合計を 1 にそろえる時に少しずれる）', () => {
  for (let sid = 1; sid <= 24; sid++) {
    BUCKETS.forEach((b, bi) => {
      for (let c = 2; c <= 6; c++) {
        assert.ok(Math.abs(TABLE[sid][bi][c - 1] - TABLE[0][bi][c - 1]) <= 12, sid + '/' + b + '/' + c);
      }
    });
  }
});
t('埋め込みの表とデータが同じ期間の集計なら、値は 1 つ残らず同じ（表を手で直していない）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'analysis', 'wind_table.js'), 'utf8');
  const m = /集計: (\d{4}-\d{2}-\d{2})〜(\d{4}-\d{2}-\d{2}) の (\d+) レース/.exec(src);
  assert.ok(m, '表の見出しに集計の期間が無い');
  const p = TRAITS.period;
  if (m[1] !== p.from || m[2] !== p.to || Number(m[3]) !== p.races) {
    console.log('    （データは ' + p.from + '〜' + p.to + '・表は ' + m[1] + '〜' + m[2] + '。期間が違うので、次のテストの「差」だけを見る）');
    return;
  }
  for (let sid = 0; sid <= 24; sid++) {
    assert.deepStrictEqual(clone(TABLE[sid]), TRAITS.score.table[String(sid)], 'sid ' + sid);
  }
});
t('埋め込みの表が、月に 1 回作り直すデータ (venue_traits.json の score) から離れていない', () => {
  const score = TRAITS.score;
  assert.ok(score && score.unit === ctx.WIND_SCORE_UNIT, 'データに score が無い');
  assert.deepStrictEqual(score.buckets, BUCKETS);
  let sum = 0, max = 0, n = 0;
  for (let sid = 0; sid <= 24; sid++) {
    BUCKETS.forEach((b, bi) => {
      for (let c = 0; c < 6; c++) {
        const d = Math.abs(TABLE[sid][bi][c] - score.table[String(sid)][bi][c]);
        sum += d; n++;
        if (d > max) max = d;
      }
    });
  }
  const hint = '（データが進んで表が古くなった。python3 scripts/build_venue_traits.py --emit-wind-table → ビルド で作り直す）';
  assert.strictEqual(n, 1350);
  assert.ok(sum / n <= 3, '平均の差 ' + (sum / n).toFixed(2) + hint);
  assert.ok(max <= 15, '最大の差 ' + max + hint);
});

// ------------------------------------------------------------------------------------------
section('[採点: 風の加減点は表の値だけ（波高・風と波の交差項は無い）]');
// 住之江 7R（合成の混戦レース。全艇 B1・展示あり・枠なり）。weather を差し替えて予想する
function predictKonsen(weather, setup) {
  const c = makeCtx();
  c.console = QUIET;
  const pv = clone(KONSEN.preview);
  if (weather === null) delete pv.weather;
  else if (weather) pv.weather = Object.assign({}, pv.weather, weather);
  c.programData = { [KONSEN.sid]: { [KONSEN.rno]: clone(KONSEN.program) } };
  c.previewData = { [KONSEN.sid]: { [KONSEN.rno]: pv } };
  c.oddsData = { odds: [KONSEN.odds] };
  c.racerDB = {};
  c.stadiumDB = {};
  c.l2trainStep = 0;
  c.settings = SETTINGS;
  if (setup) setup(c);
  const r = c.predictRace(KONSEN.sid, KONSEN.rno);
  const by = {};
  r.marks.forEach((m) => { by[m.boat] = m; });
  return { res: r, by };
}
// vm の中で作られた配列は、こちらの配列と deepStrictEqual できないので Array.from で作り直す
const notesOf = (m) => Array.from(m.reasons).concat(Array.from(m.risks)).filter((x) => /風|波|荒/.test(x));
const NO_WX = predictKonsen({ wind_speed: 0, wind_direction: 0, wave_height: 0 });
t('前提: 6 艇が枠なり（艇番 = コース）で、score は 0 に張り付いていない', () => {
  assert.strictEqual(KONSEN.sid, 12);
  for (let b = 1; b <= 6; b++) {
    assert.strictEqual(NO_WX.by[b].course, b);
    assert.ok(NO_WX.by[b].score > 10, b + ' 号艇の score ' + NO_WX.by[b].score);
  }
});
t('9 区分すべてで、score の増減 = windScoreDelta（6 艇とも）', () => {
  BUCKETS.forEach((b, bi) => {
    const r = predictKonsen({ wind_speed: WX[b][0], wind_direction: WX[b][1], wave_height: 0 });
    for (let boat = 1; boat <= 6; boat++) {
      near(r.by[boat].score - NO_WX.by[boat].score, (TEMP * TABLE[12][bi][boat - 1]) / 100, b + ' / ' + boat + ' 号艇');
    }
  });
});
t('艇番ではなく、進入コースで表を引く（1 号艇が 2 コース・2 号艇が 1 コースに入った時）', () => {
  const swap = (c) => {
    const pv = c.previewData[KONSEN.sid][KONSEN.rno];
    pv.boats['1'].racer_course_number = 2;
    pv.boats['2'].racer_course_number = 1;
  };
  const none = predictKonsen({ wind_speed: 0, wind_direction: 0, wave_height: 0 }, swap);
  const head = predictKonsen({ wind_speed: 6, wind_direction: 13, wave_height: 0 }, swap);
  assert.deepStrictEqual([none.by[1].course, none.by[2].course, none.by[3].course], [2, 1, 3]);
  const row = TABLE[12][BUCKETS.indexOf('head5')];
  assert.notStrictEqual(row[0], row[1], '1 コースと 2 コースの値が同じで、取り違えを見分けられない');
  near(head.by[1].score - none.by[1].score, (TEMP * row[1]) / 100, '1 号艇（2 コース）');
  near(head.by[2].score - none.by[2].score, (TEMP * row[0]) / 100, '2 号艇（1 コース）');
  near(head.by[3].score - none.by[3].score, (TEMP * row[2]) / 100, '3 号艇');
  // 文も進入コースで決まる: 「イン不利」は 1 コースに入った 2 号艇に出る
  assert.deepStrictEqual(notesOf(head.by[2]), (TEMP * row[0]) / 100 <= -2 ? ['向かい風6m(イン不利)'] : []);
  assert.ok(!notesOf(head.by[1]).some((x) => /イン不利/.test(x)));
});
t('波高だけでは score が変わらない（波 9cm でも、弱い風の分だけ）', () => {
  const calm = predictKonsen({ wind_speed: 1, wind_direction: 17, wave_height: 0 });
  const wave = predictKonsen({ wind_speed: 1, wind_direction: 17, wave_height: 9 });
  for (let b = 1; b <= 6; b++) near(wave.by[b].score, calm.by[b].score, b + ' 号艇');
  assert.deepStrictEqual(Array.from(wave.by[1].risks).filter((x) => /波|荒/.test(x)), []);
});
t('向かい風 6m + 波 8cm（従来は 1 コースに −8 −4 −8 = −20）: 表の値だけ。「荒天交差項」は出ない', () => {
  const bi = BUCKETS.indexOf('head5');
  const r = predictKonsen({ wind_speed: 6, wind_direction: 13, wave_height: 8 });
  for (let b = 1; b <= 6; b++) near(r.by[b].score - NO_WX.by[b].score, (TEMP * TABLE[12][bi][b - 1]) / 100, b + ' 号艇');
  assert.ok(r.by[1].score - NO_WX.by[1].score > -6, '1 コースの減点が大きすぎる: ' + (r.by[1].score - NO_WX.by[1].score));
  for (let b = 1; b <= 6; b++) assert.ok(!notesOf(r.by[b]).some((x) => /荒天|荒れ|波高/.test(x)), JSON.stringify(notesOf(r.by[b])));
});
t('気象が届いていない（weather が無い / 風向の番号 0）: 風の加減点も文も無い', () => {
  const none = predictKonsen(null);
  for (let b = 1; b <= 6; b++) {
    near(none.by[b].score, NO_WX.by[b].score, b + ' 号艇');
    assert.deepStrictEqual(notesOf(NO_WX.by[b]), []);
  }
});
t('1 着確率: 向かい風 5m・追い風 5m のどちらでも 1 号艇は下がる。追い風は 2 号艇、向かい風は 4〜6 号艇が上がる', () => {
  // 波高は NO_WX と同じ 0 にそろえる（2026-11-30 から最終の確率は L2 が主で、L2 には波 × コースの特徴量がある。
  //   波高が違うと、風だけの比べ方にならない）。
  const head = predictKonsen({ wind_speed: 5, wind_direction: 13, wave_height: 0 });
  const tail = predictKonsen({ wind_speed: 5, wind_direction: 5, wave_height: 0 });
  const p = (r, b) => r.by[b].prob;
  assert.ok(p(head, 1) < p(NO_WX, 1) - 0.005, 'head ' + p(head, 1) + ' / none ' + p(NO_WX, 1));
  assert.ok(p(tail, 1) < p(NO_WX, 1) - 0.005, 'tail ' + p(tail, 1) + ' / none ' + p(NO_WX, 1));
  assert.ok(p(tail, 2) > p(NO_WX, 2), '追い風の 2 号艇');
  for (const b of [4, 5, 6]) assert.ok(p(head, b) > p(NO_WX, b), '向かい風の ' + b + ' 号艇');
  // 風の弱い日は、気象が届く前（場の平均）より 1 号艇が少し上がる
  const calm = predictKonsen({ wind_speed: 1, wind_direction: 17, wave_height: 0 });
  assert.ok(p(calm, 1) > p(NO_WX, 1) && p(calm, 1) < p(NO_WX, 1) + 0.03, 'calm ' + p(calm, 1) + ' / none ' + p(NO_WX, 1));
});
// 2026-11-30: 最終の確率は L2 が 95%。風の表は L2 の特徴量 windTable にも入っているので、風の向きで確率が動く。
//   L1 の採点だけに入っていた時は、L2 が主になると風の表がほとんど効かなくなる（L1 の 5% 分だけ）。
t('風の表は L2 にも入っている: 表の値を 0 にした L2 では、風での確率の動きが小さくなる', () => {
  const p = (r, b) => r.by[b].prob;
  const noTable = (c) => { c.windLogRatio = () => 0; };
  const head = predictKonsen({ wind_speed: 5, wind_direction: 13, wave_height: 0 });
  const headL1only = predictKonsen({ wind_speed: 5, wind_direction: 13, wave_height: 0 }, noTable);
  const drop = p(NO_WX, 1) - p(head, 1), dropL1only = p(NO_WX, 1) - p(headL1only, 1);
  assert.ok(drop > 0.005, '向かい風 5m で 1 号艇が下がらない: ' + drop);
  // L2 の風の表を外すと、残るのは L1 の 5% 分と、風の強さ・向きの項目（wind・windCourse など。重みは小さい）の分
  assert.ok(dropL1only < drop * 0.7, 'L2 の風の表を外しても同じだけ下がる: ' + dropL1only + ' / ' + drop);
  const tail = predictKonsen({ wind_speed: 5, wind_direction: 5, wave_height: 0 });
  const tailL1only = predictKonsen({ wind_speed: 5, wind_direction: 5, wave_height: 0 }, noTable);
  const dT = p(NO_WX, 1) - p(tail, 1), dT0 = p(NO_WX, 1) - p(tailL1only, 1);
  assert.ok(dT > 0.005 && dT0 < dT * 0.7, '追い風: ' + dT + ' / 表なし ' + dT0);
  // 配った重み: 風の表 (windTable) は、展示ありの 6 コースとも正（表の値 = 1 着率の比の対数を、そのままの向きで使う）。
  //   1 コースがいちばん大きい。朝（気象が届く前）の組では使わない
  const c = makeCtx();
  const k = Array.from(c.FEATURE_PIPELINE).map((f) => f.name).indexOf('windTable');
  const w = (mode, cc) => c.L2_INIT_WEIGHTS[c.L2_HEAD + (mode * 6 + cc) * c.L2_NB + k];
  for (let cc = 0; cc < 6; cc++) {
    assert.ok(w(0, cc) > 0.05, '展示あり・コース ' + (cc + 1) + ' の重み ' + w(0, cc));
    assert.strictEqual(w(1, cc), 0, '朝・コース ' + (cc + 1));
  }
  assert.ok(w(0, 0) > 0.5 && w(0, 0) === Math.max(...[0, 1, 2, 3, 4, 5].map((cc) => w(0, cc))), '1 コース ' + w(0, 0));
});

section('[理由・リスクの文: 動きの大きい所だけ]');
// 表の値を差し替えて、境目（1 コース −2 点以下 = リスク / ほかのコース +3 点以上 = 理由）を確かめる。
//   表の 8 = 2 点、12 = 3 点（温度 25）。
function notesWith(rowValues, ws, wd) {
  const key = makeCtx().windBucketKey(ws, wd);
  const r = predictKonsen({ wind_speed: ws, wind_direction: wd }, (c) => {
    c.WIND_SCORE_TABLE[12][BUCKETS.indexOf(key)] = rowValues;
  });
  return [1, 2, 3, 4, 5, 6].map((b) => notesOf(r.by[b]));
}
t('1 コース: −2 点（表の −8）以下でリスク「〜(イン不利)」。−1.75 点では出さない。加点の時も出さない', () => {
  assert.deepStrictEqual(notesWith([-8, 0, 0, 0, 0, 0], 5, 13)[0], ['向かい風5m(イン不利)']);
  assert.deepStrictEqual(notesWith([-7, 0, 0, 0, 0, 0], 5, 13)[0], []);
  assert.deepStrictEqual(notesWith([20, 0, 0, 0, 0, 0], 5, 13)[0], []);
  assert.deepStrictEqual(notesWith([-8, 0, 0, 0, 0, 0], 6, 5)[0], ['追い風6m(イン不利)']);
  assert.deepStrictEqual(notesWith([-30, 0, 0, 0, 0, 0], 4, 1)[0], ['右横風4m(イン不利)']);
  assert.deepStrictEqual(notesWith([-30, 0, 0, 0, 0, 0], 3, 9)[0], ['左横風3m(イン不利)']);
});
t('2〜6 コース: +3 点（表の +12）以上で理由「〜(N コース有利)」。+2.75 点では出さない。減点の時も出さない', () => {
  const n = notesWith([0, 12, 11, 12, -40, 30], 5, 13);
  assert.deepStrictEqual(n, [[], ['向かい風5m(2コース有利)'], [], ['向かい風5m(4コース有利)'], [], ['向かい風5m(6コース有利)']]);
});
t('弱い風（0〜2m）は、値が大きくても文を出さない（「1m(2コース有利)」のような向きの無い文も出さない）', () => {
  const r = predictKonsen({ wind_speed: 1, wind_direction: 17 }, (c) => {
    c.WIND_SCORE_TABLE[12][0] = [-40, 40, 40, 40, 40, 40];
  });
  for (let b = 1; b <= 6; b++) {
    const all = Array.from(r.by[b].reasons).concat(Array.from(r.by[b].risks));
    assert.deepStrictEqual(all.filter((x) => /風|コース有利|イン不利/.test(x)), [], b + ' 号艇');
  }
  near(r.by[1].score - NO_WX.by[1].score, -10, '差し替えた値は score に効いている');
});
t('実物の表（住之江・向かい風 5m）: 1 号艇にリスク、外の艇に理由が出る', () => {
  const r = predictKonsen({ wind_speed: 5, wind_direction: 13 });
  const row = TABLE[12][BUCKETS.indexOf('head5')];
  for (let b = 1; b <= 6; b++) {
    const d = (TEMP * row[b - 1]) / 100;
    const want = b === 1 ? (d <= -2 ? ['向かい風5m(イン不利)'] : []) : d >= 3 ? ['向かい風5m(' + b + 'コース有利)'] : [];
    assert.deepStrictEqual(notesOf(r.by[b]), want, b + ' 号艇');
  }
  assert.ok(notesOf(r.by[1]).length === 1 && notesOf(r.by[6]).length === 1, '実物の表で文が 1 つも出ない');
});

// ------------------------------------------------------------------------------------------
section('[previewRanks: 展示の値の順位（4 艇分そろっていなければ付けない）]');
const pvb = (vals, field) => {
  const o = {};
  vals.forEach((v, i) => { o[String(i + 1)] = v === undefined ? {} : { [field]: v }; });
  return o;
};
const ET = (vals) => ctx.previewRanks(pvb(vals, 'racer_exhibition_time'), ctx.exhibitionTimeOf);
const ST = (vals) => ctx.previewRanks(pvb(vals, 'racer_start_timing'), ctx.exhibitionStOf);
t('6 艇そろい: 小さい順に 0〜5。best = いちばん小さい値', () => {
  const r = ET([6.86, 6.74, 6.94, 6.9, 6.83, 6.85]);
  assert.deepStrictEqual(clone(r.rank), { 1: 3, 2: 0, 3: 5, 4: 4, 5: 1, 6: 2 });
  assert.strictEqual(r.best, 6.74);
});
t('同じ値は艇番の順', () => {
  assert.deepStrictEqual(clone(ET([6.8, 6.8, 6.7, 6.8, 6.7, 6.9]).rank), { 1: 2, 2: 3, 3: 0, 4: 4, 5: 1, 6: 5 });
});
t('展示がまだ届いていない行（展示タイムは全艇 0・ST は全艇 null）: 順位を付けない', () => {
  assert.strictEqual(ET([0, 0, 0, 0, 0, 0]), null);
  assert.strictEqual(ST([null, null, null, null, null, null]), null);
  assert.strictEqual(ET([undefined, undefined, undefined, undefined, undefined, undefined]), null);
  assert.strictEqual(ctx.previewRanks(null, ctx.exhibitionTimeOf), null);
  assert.strictEqual(ctx.previewRanks(undefined, ctx.exhibitionStOf), null);
  assert.strictEqual(ctx.previewRanks({}, ctx.exhibitionTimeOf), null);
});
t('3 艇分では付けない。4 艇分からは付ける（届いていない艇は最下位・艇番の順）', () => {
  assert.strictEqual(ET([6.8, 6.7, 6.9, 0, 0, 0]), null);
  assert.strictEqual(ST([0.1, 0.2, 0.15, null, null, null]), null);
  const r = ET([0, 6.7, 6.9, 0, 6.8, 6.75]);
  assert.deepStrictEqual(clone(r.rank), { 1: 4, 2: 0, 3: 3, 4: 5, 5: 2, 6: 1 });
  assert.strictEqual(r.best, 6.7);
  assert.deepStrictEqual(clone(ST([0.1, 0.2, 0.15, 0.05, null, null]).rank), { 1: 1, 2: 3, 3: 2, 4: 0, 5: 4, 6: 5 });
});
t('展示タイム: null・0・負は「無い」。文字列の数値は読む', () => {
  for (const v of [null, undefined, 0, -1, '0', '']) assert.strictEqual(ctx.exhibitionTimeOf({ racer_exhibition_time: v }), 99, String(v));
  assert.strictEqual(ctx.exhibitionTimeOf(null), 99);
  assert.strictEqual(ctx.exhibitionTimeOf({ racer_exhibition_time: '6.80' }), 6.8);
  assert.strictEqual(ctx.exhibitionTimeOf({ racer_exhibition_time: 6.75 }), 6.75);
});
t('展示 ST: 0 も負（フライング）も値。null・欄なしだけが「無い」', () => {
  assert.strictEqual(ctx.exhibitionStOf({ racer_start_timing: 0 }), 0);
  assert.strictEqual(ctx.exhibitionStOf({ racer_start_timing: -0.03 }), -0.03);
  assert.strictEqual(ctx.exhibitionStOf({ racer_start_timing: '0.12' }), 0.12);
  for (const pv of [null, undefined, {}, { racer_start_timing: null }]) assert.strictEqual(ctx.exhibitionStOf(pv), 99);
  // ST 0.00 が 6 艇でも「届いている」（展示タイムの 0 とは扱いが違う）
  assert.deepStrictEqual(clone(ST([0, 0, 0, 0, 0, 0]).rank), { 1: 0, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5 });
});

// ------------------------------------------------------------------------------------------
section('[展示が届く前のレース（本番の応答 4 行）: 1 号艇に展示の加点を付けない]');
// 行は 2026-11-29 の本番の応答。race_date を「今日」にして、アプリの取り込み口 (indexPreviews) を通す。
const todayIso = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const liveRows = (key) => BEFORE[key].map((r) => Object.assign(clone(r), { race_date: todayIso() }));
function predictLive(withPreviews, l2step, spy) {
  const c = makeCtx();
  c.console = QUIET;
  c.programData = c.indexByStadiumRace({ programs: liveRows('programs') }, 'programs');
  c.previewData = withPreviews ? c.indexPreviews({ previews: liveRows('previews') }) : {};
  c.oddsData = { odds: [] };
  c.racerDB = {};
  c.stadiumDB = {};
  c.l2trainStep = l2step || 0;
  c.settings = SETTINGS;
  if (spy) {
    const orig = c.getL2Features;
    c.getL2Features = function (b, pv, w, et, st, sid, ex) {
      spy.push([Number(sid), b.racer_boat_number, et, st]);
      return orig(b, pv, w, et, st, sid, ex);
    };
  }
  const out = {};
  for (const [sid, rn] of [[1, 2], [6, 12], [14, 12], [1, 1]]) {
    const r = c.predictRace(sid, rn);
    const by = {};
    r.marks.forEach((m) => { by[m.boat] = m; });
    out[sid + '-' + rn] = { res: r, by };
  }
  return out;
}
const exNotes = (m) => Array.from(m.reasons).concat(Array.from(m.risks)).filter((x) => /展示|ST|モーター発見/.test(x));
t('前提: フィクスチャの 4 行の形（届いていない / 気象だけ / 5 艇分 / そろい）', () => {
  const idx = makeCtx().indexPreviews({ previews: liveRows('previews') });
  const et = (sid, rn) => [1, 2, 3, 4, 5, 6].map((b) => idx[sid][rn].boats[String(b)].racer_exhibition_time);
  const st = (sid, rn) => [1, 2, 3, 4, 5, 6].map((b) => idx[sid][rn].boats[String(b)].racer_start_timing);
  assert.deepStrictEqual(et(1, 2), [0, 0, 0, 0, 0, 0]);
  assert.deepStrictEqual(st(1, 2), [null, null, null, null, null, null]);
  assert.strictEqual(idx[1][2].weather.wind_direction, 0);
  assert.deepStrictEqual(et(6, 12), [0, 0, 0, 0, 0, 0]);
  assert.deepStrictEqual([idx[6][12].weather.wind_speed, idx[6][12].weather.wind_direction], [7, 3]);
  assert.deepStrictEqual(et(14, 12), [0, 6.89, 6.99, 6.91, 7.02, 6.87]);
  assert.deepStrictEqual(et(1, 1), [6.86, 6.74, 6.94, 6.94, 6.83, 6.85]);
});
for (const step of [0, 5000]) {
  const label = step ? '端末の学習の層が効いている時も' : '';
  t(label + '展示も気象も届いていない行（桐生 2R）: previews が無い時と、1 着確率・印・レースの判定がまったく同じ', () => {
    const a = predictLive(false, step)['1-2'], b = predictLive(true, step)['1-2'];
    for (let n = 1; n <= 6; n++) {
      assert.strictEqual(b.by[n].prob, a.by[n].prob, n + ' 号艇の確率');
      assert.strictEqual(b.by[n].score, a.by[n].score, n + ' 号艇の score');
      assert.strictEqual(b.by[n].etRank, 5, n + ' 号艇の etRank');
      assert.deepStrictEqual(exNotes(b.by[n]), [], n + ' 号艇の理由');
    }
    assert.strictEqual(b.res.raceType, a.res.raceType);
    assert.deepStrictEqual(Array.from(b.res.marks).map((m) => m.boat), Array.from(a.res.marks).map((m) => m.boat));
  });
}
t('気象だけ届いた行（浜名湖 12R・追い風 7m）: score の差は風の表の分だけ。展示の理由は出ない', () => {
  const a = predictLive(false)['6-12'], b = predictLive(true)['6-12'];
  const bi = BUCKETS.indexOf('tail5');
  for (let n = 1; n <= 6; n++) {
    assert.strictEqual(a.by[n].course, n);
    near(b.by[n].score - a.by[n].score, (TEMP * TABLE[6][bi][n - 1]) / 100, n + ' 号艇');
    assert.strictEqual(b.by[n].etRank, 5);
    assert.deepStrictEqual(exNotes(b.by[n]), [], n + ' 号艇の理由');
  }
  assert.ok(b.by[1].prob < a.by[1].prob, '追い風 7m で 1 号艇が下がらない');
});
t('L2 の特徴量に渡す順位: 届いていない行は全艇 5 / 5、そろった行は実際の順位', () => {
  const calls = [];
  predictLive(true, 5000, calls);
  const of = (sid) => calls.filter((x) => x[0] === sid).map((x) => x.slice(1).join(':'));
  assert.deepStrictEqual(of(6), ['1:5:5', '2:5:5', '3:5:5', '4:5:5', '5:5:5', '6:5:5']);
  // 桐生は 2R（届いていない）→ 1R（そろい）の順に予想している
  assert.deepStrictEqual(of(1), ['1:5:5', '2:5:5', '3:5:5', '4:5:5', '5:5:5', '6:5:5',
    '1:3:0', '2:0:1', '3:4:3', '4:5:4', '5:1:5', '6:2:2']);
});
// 2026-11-29（同じ日の後の修正）: 展示タイムがその艇だけ無い = 欠場（鳴門 12R の 1 号艇は実際に欠場だった）。
//   欠場の艇は予想から外す（test_absent_boats.js）。順位は出走する 5 艇の中で付く。
t('5 艇分届いた行（鳴門 12R・1 号艇だけ無い）: 1 号艇は欠場として外す。順位は 5 艇の中で、6 号艇が「展示タイム最速」', () => {
  const calls = [];
  const r = predictLive(true, 5000, calls)['14-12'];
  assert.deepStrictEqual(calls.filter((x) => x[0] === 14).map((x) => x.slice(1).join(':')),
    ['2:1:3', '3:3:4', '4:2:2', '5:4:1', '6:0:0']);
  assert.ok(r.by[6].reasons.some((x) => /展示タイム最速\(6\.87s\)/.test(x)), JSON.stringify(r.by[6].reasons));
  assert.strictEqual(r.by[1], undefined, '欠場の 1 号艇に印は無い');
  assert.deepStrictEqual(Array.from(r.res.absent), [1]);
});
t('そろった行（桐生 1R）: 展示タイム最速は 2 号艇 (6.74)。1 号艇ではない', () => {
  const r = predictLive(true)['1-1'];
  assert.ok(r.by[2].reasons.some((x) => /展示タイム最速\(6\.74s\)/.test(x)), JSON.stringify(r.by[2].reasons));
  assert.strictEqual(r.by[2].etRank, 0);
  assert.strictEqual(r.by[1].etRank, 3);
  assert.ok(!r.by[1].reasons.some((x) => /展示タイム最速/.test(x)));
});
t('4 行のどこにも「展示タイム最速(0s)」が出ない（直す前は、届いていない行の 1 号艇に毎回出ていた）', () => {
  const all = predictLive(true);
  for (const k of Object.keys(all)) {
    for (let n = 1; n <= 6; n++) {
      if (!all[k].by[n]) continue; // 欠場の艇（鳴門 12R の 1 号艇）は予想に無い
      assert.ok(!all[k].by[n].reasons.some((x) => /\(0s\)/.test(x)), k + ' ' + n + ' 号艇: ' + JSON.stringify(all[k].by[n].reasons));
    }
  }
});

t('展示タイムの順位 × ST の加減点（上位 + ST 0.10 以内 +3 / 下位 + ST 0.15 以上 −3 …）は、順位が分かる時だけ', () => {
  // 住之江 7R の展示を作り替える: ST は 6 艇とも届いている。展示タイムは (a) 6 艇とも同じ値 = 艇番の順に 1〜6 位 / (b) 届いていない
  const stOf = { 1: 0.2, 2: 0.2, 3: 0.2, 4: 0.2, 5: 0.08, 6: 0.2 };
  const run = (et) => {
    const c = makeCtx();
    c.console = QUIET;
    const pv = clone(KONSEN.preview);
    for (const n of Object.keys(pv.boats)) {
      pv.boats[n].racer_exhibition_time = et;
      pv.boats[n].racer_start_timing = stOf[n];
    }
    c.programData = { [KONSEN.sid]: { [KONSEN.rno]: clone(KONSEN.program) } };
    c.previewData = { [KONSEN.sid]: { [KONSEN.rno]: pv } };
    c.oddsData = { odds: [] };
    c.racerDB = {};
    c.stadiumDB = {};
    c.l2trainStep = 0;
    c.settings = SETTINGS;
    const by = {};
    c.predictRace(KONSEN.sid, KONSEN.rno).marks.forEach((m) => { by[m.boat] = m; });
    return by;
  };
  const known = run(6.8), unknown = run(0);
  assert.deepStrictEqual([1, 2, 3, 4, 5, 6].map((b) => known[b].etRank), [0, 1, 2, 3, 4, 5]);
  assert.deepStrictEqual([1, 2, 3, 4, 5, 6].map((b) => unknown[b].etRank), [5, 5, 5, 5, 5, 5]);
  // 6 号艇（6 位・ST 0.20）: 分かる時だけ −3。5 号艇（5 位・ST 0.08）: 分かる時だけ +1。4 号艇（4 位）: どちらも加減点なし
  near(known[6].score - unknown[6].score, -3, '6 号艇');
  near(known[5].score - unknown[5].score, 1, '5 号艇');
  near(known[4].score - unknown[4].score, 0, '4 号艇');
});

// ------------------------------------------------------------------------------------------
section('[詳細画面の展示の表: 値の無い艇に上位の色を付けない]');
// 表の色付け（1〜3 位）は _renderRaceDetailBoats が決める順位を使う。フライング（負の ST）は順位なし（従来どおり）。
function detailRanks(sid, rn) {
  const c = makeCtx();
  c.console = QUIET;
  c.programData = c.indexByStadiumRace({ programs: liveRows('programs') }, 'programs');
  c.previewData = c.indexPreviews({ previews: liveRows('previews') });
  c.racerDB = {};
  c.stadiumDB = {};
  const x = { race: c.programData[sid][rn], preview: c.previewData[sid][rn], pred: null, rdForRace: null };
  c._renderRaceDetailBoats(x);
  return { et: clone(x.etRankMap), st: clone(x.stRankMap) };
}
t('展示が届く前の行（桐生 2R）・気象だけの行（浜名湖 12R）: どの艇にも順位が無い（直す前は 1〜3 号艇の空欄に色）', () => {
  assert.deepStrictEqual(detailRanks(1, 2), { et: {}, st: {} });
  assert.deepStrictEqual(detailRanks(6, 12), { et: {}, st: {} });
});
t('そろった行（桐生 1R）: 展示タイムは 6 艇に順位。ST はフライングの 4 艇を除いた 2 艇だけ', () => {
  const r = detailRanks(1, 1);
  assert.deepStrictEqual(r.et, { 1: 3, 2: 0, 3: 4, 4: 5, 5: 1, 6: 2 });
  // ST: -0.05, -0.02, 0.01, 0.07, 0.08, -0.01 → 3 号艇 1 位・4 号艇 2 位・5 号艇 3 位
  assert.deepStrictEqual(r.st, { 3: 0, 4: 1, 5: 2 });
});
t('5 艇分の行（鳴門 12R）: 展示の無い 1 号艇には順位が無い。ほかの 5 艇の順位は変わらない', () => {
  const r = detailRanks(14, 12);
  assert.deepStrictEqual(r.et, { 2: 1, 3: 3, 4: 2, 5: 4, 6: 0 });
  assert.strictEqual(r.et[1], undefined);
});

// ------------------------------------------------------------------------------------------
section('[学習 (learnFromResults): 予想と同じ順位を使う]');
async function learnRanks() {
  const c = makeCtx();
  c.console = QUIET;
  // 2026-12-01: 端末の学習は止めてある（L2_LR0 = 0）。学習のコードは残してあるので、学習率を戻して確かめる
  assert.strictEqual(c.L2_LR0, 0);
  c.L2_LR0 = 0.0024;
  c.programData = c.indexByStadiumRace({ programs: liveRows('programs') }, 'programs');
  c.previewData = c.indexPreviews({ previews: liveRows('previews') });
  const resultData = {};
  for (const [sid, rn] of [[1, 2], [6, 12], [14, 12], [1, 1]]) {
    (resultData[sid] = resultData[sid] || {})[rn] = {
      isFinished: true, results: [3, 1, 2, 4, 5, 6].map((b, i) => ({ place: i + 1, racer_boat_number: b })),
    };
  }
  c.resultData = resultData;
  c.l2weights = Array.from(c.L2_INIT_WEIGHTS);
  c.l2trainStep = 0;
  c.l2learnedKeys = {};
  c._featureStats = { mean: new Array(c.FEATURE_DIM).fill(0), m2: new Array(c.FEATURE_DIM).fill(0), n: 0 };
  c._getAppWorker = () => null;
  const calls = [];
  const orig = c.getL2Features;
  c.getL2Features = function (b, pv, w, et, st, sid, ex) {
    calls.push([Number(sid), b.racer_boat_number, et, st]);
    return orig(b, pv, w, et, st, sid, ex);
  };
  await c.learnFromResults();
  return { calls, steps: c.l2trainStep };
}
t('届いていない行は全艇 5 / 5、5 艇分の行は欠場の 1 号艇を外した 5 艇（展示タイム 0 を「最速」にしない）', async () => {
  const { calls, steps } = await learnRanks();
  assert.strictEqual(steps, 4, '4 レース学習していない');
  const of = (sid) => calls.filter((x) => x[0] === sid).map((x) => x.slice(1).join(':'));
  assert.deepStrictEqual(of(6), ['1:5:5', '2:5:5', '3:5:5', '4:5:5', '5:5:5', '6:5:5']);
  assert.deepStrictEqual(of(14), ['2:1:3', '3:3:4', '4:2:2', '5:4:1', '6:0:0']);
  // 桐生は 1R（そろい）と 2R（届いていない）。学習の順は resultData のキーの順
  assert.deepStrictEqual(of(1).sort(), ['1:3:0', '2:0:1', '3:4:3', '4:5:4', '5:1:5', '6:2:2',
    '1:5:5', '2:5:5', '3:5:5', '4:5:5', '5:5:5', '6:5:5'].sort());
});

// ------------------------------------------------------------------------------------------
(async () => {
  for (const [name, fn] of queue) {
    if (!fn) { console.log(name); continue; }
    try { await fn(); console.log('  PASS:', name); pass++; }
    catch (e) { console.log('  FAIL:', name, '\n    ', e && e.message); fail++; }
  }
  console.log('\n合計: ' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
})();
