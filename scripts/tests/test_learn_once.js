/**
 * 当日の結果・展示を、端末の集計に 1 レース 1 回だけ入れる（2026-12-08）
 *
 *   点検で、起動のたびに同じ結果・展示を足し直す学び方が 3 つ見つかった（入れ済みの印が無かった）:
 *   learnSeriesAndPairwiseFromResults（対戦成績・節間）/ learnEntryPatternFromResults（進入の傾向）/
 *   learnRacerStFromPreviews（選手 × コースの ST）。アプリを 10 回開けば、その日のレースが 10 回数えられていた。
 *   _learnOnce が「入れ済み」の印を端末に残す（boatrace_learn_applied）。あわせて:
 *   - 途中の結果（着順が 1〜2 艇）・展示の前の行は学ばず、印も付けない（後でそろった分を学べるように）
 *   - updateDBFromResults の印は、そのレースの日付で付ける（過去 14 日の結果を「今日」の印で覚えていた）
 *   - 「DB を再構築」は、印も消す
 *
 *   node scripts/tests/test_learn_once.js
 */
'use strict';

const assert = require('assert');
const { makeCtx } = require('./_vm_harness');

let pass = 0,
  fail = 0;
function t(name, fn) {
  try {
    fn();
    console.log('  PASS:', name);
    pass++;
  } catch (e) {
    console.log('  FAIL:', name, '\n    ', e.message);
    fail++;
  }
}
const QUIET = { log() {}, warn() {}, info() {}, error() {}, debug() {} };
const SID = 3;
const RID = (b) => 4000 + b;

function env(store) {
  const c = makeCtx();
  c.console = QUIET;
  if (store) for (const k of Object.keys(store)) c.localStorage.setItem(k, store[k]);
  const day = c.todayStr();
  c._iso = day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6, 8);
  c._day = day;
  // 選手 DB に 6 人（既存の選手だけを学ぶ）
  for (let b = 1; b <= 6; b++)
    if (!c.racerDB[RID(b)])
      c.racerDB[RID(b)] = { name: '選手' + b, courseStats: {}, courseStyle: {}, recentResults: [], lastUpdated: '' };
  return c;
}
function results(c, placesByBoat, date) {
  const r = {
    race_date: c._iso,
    race_stadium_number: SID,
    race_number: 1,
    race_technique_number: 1,
    boats: [1, 2, 3, 4, 5, 6].map((b) => ({
      racer_boat_number: b,
      racer_number: RID(b),
      racer_course_number: b,
      racer_place_number: placesByBoat[b] == null ? null : placesByBoat[b],
    })),
  };
  const idx = c.indexResults({ results: [r] });
  if (date) idx[String(SID)]['1'].race_date = date;
  return idx;
}
const FULL = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 };
const PART = { 1: 1, 2: 2 };
function previews(c, withExh) {
  return {
    previews: [
      {
        race_date: c._iso,
        race_stadium_number: SID,
        race_number: 1,
        boats: Object.fromEntries(
          [1, 2, 3, 4, 5, 6].map((b) => [
            String(b),
            {
              racer_boat_number: b,
              racer_course_number: b,
              racer_exhibition_time: withExh ? 6.7 : 0,
              racer_start_timing: withExh ? 0.1 + b / 100 : null,
            },
          ])
        ),
      },
    ],
  };
}
const programs = (c) => ({
  programs: [
    {
      race_date: c._iso,
      race_stadium_number: SID,
      race_number: 1,
      boats: [1, 2, 3, 4, 5, 6].map((b) => ({ racer_boat_number: b, racer_number: RID(b) })),
    },
  ],
});
const entrySamples = (c) => (c.racerDB[RID(1)].entryPattern || {}).samples || 0;
const pairRaces = (c) => (c.pairwiseDB[RID(1) + '-' + RID(2)] || {}).races || 0;
const stCount = (c) => ((c.racerDB[RID(1)].stStats || {})['1'] || {}).count || 0;

t('進入の傾向: 同じ結果を 2 回渡しても 1 回だけ数える', () => {
  const c = env();
  const r = results(c, FULL);
  c.learnEntryPatternFromResults(r);
  c.learnEntryPatternFromResults(r);
  assert.strictEqual(entrySamples(c), 1);
});

t('対戦成績: 同じ結果を 2 回渡しても 1 回だけ数える', () => {
  const c = env();
  const r = results(c, FULL);
  c.learnSeriesAndPairwiseFromResults(r);
  c.learnSeriesAndPairwiseFromResults(r);
  assert.strictEqual(pairRaces(c), 1);
});

t('選手 × コースの ST: 同じ展示を 2 回渡しても 1 回だけ数える', () => {
  const c = env();
  const pv = previews(c, true);
  c.learnRacerStFromPreviews(pv, programs(c));
  c.learnRacerStFromPreviews(pv, programs(c));
  assert.strictEqual(stCount(c), 1);
});

t('アプリを開き直しても（入れ済みの印が端末に残る）、もう数えない', () => {
  const a = env();
  a.learnEntryPatternFromResults(results(a, FULL));
  a.learnSeriesAndPairwiseFromResults(results(a, FULL));
  a.learnRacerStFromPreviews(previews(a, true), programs(a));
  const saved = {};
  for (const k of ['boatrace_learn_applied']) saved[k] = a.localStorage.getItem(k);
  assert.ok(saved.boatrace_learn_applied, '印を端末に残す');
  const b = env(saved);
  b.learnEntryPatternFromResults(results(b, FULL));
  b.learnSeriesAndPairwiseFromResults(results(b, FULL));
  b.learnRacerStFromPreviews(previews(b, true), programs(b));
  assert.strictEqual(entrySamples(b), 0);
  assert.strictEqual(pairRaces(b), 0);
  assert.strictEqual(stCount(b), 0);
});

t('途中の結果（着順が 2 艇だけ）は学ばず、印も付けない。そろった結果は学ぶ', () => {
  const c = env();
  c.learnEntryPatternFromResults(results(c, PART));
  c.learnSeriesAndPairwiseFromResults(results(c, PART));
  assert.strictEqual(entrySamples(c), 0);
  assert.strictEqual(pairRaces(c), 0);
  c.learnEntryPatternFromResults(results(c, FULL));
  c.learnSeriesAndPairwiseFromResults(results(c, FULL));
  assert.strictEqual(entrySamples(c), 1, '1 号艇の選手に 1 レース分');
  assert.strictEqual(pairRaces(c), 1);
});

t('展示の前の行（展示タイムが全艇 0）は学ばず、印も付けない。後で届いた展示は学ぶ', () => {
  const c = env();
  c.learnRacerStFromPreviews(previews(c, false), programs(c));
  assert.strictEqual(stCount(c), 0);
  c.learnRacerStFromPreviews(previews(c, true), programs(c));
  assert.strictEqual(stCount(c), 1);
});

t('選手 DB にいない選手がいても、そのレースの残りの艇は学ぶ', () => {
  const c = env();
  delete c.racerDB[RID(1)];
  c.racerDB[RID(1)] = undefined;
  c.learnRacerStFromPreviews(previews(c, true), programs(c));
  assert.strictEqual(((c.racerDB[RID(2)].stStats || {})['2'] || {}).count || 0, 1);
});

t(
  'updateDBFromResults: 途中の結果では印を付けない。印はそのレースの日付で付ける（過去の日の結果が今日の分を塞がない）',
  () => {
    const c = env();
    c.updateDBFromResults(results(c, PART), null);
    assert.ok(
      !Object.keys(c._dbAppliedKeys || {}).some((k) => k.endsWith('_' + SID + '_1')),
      '途中の結果で印を付けない'
    );
    c.updateDBFromResults(results(c, FULL, '2000-01-01'), null);
    assert.ok(c._dbAppliedKeys['20000101_' + SID + '_1'], '過去の日の印');
    assert.ok(!c._dbAppliedKeys[c._day + '_' + SID + '_1'], '今日の印は付けない');
    c.updateDBFromResults(results(c, FULL), null);
    assert.ok(c._dbAppliedKeys[c._day + '_' + SID + '_1'], '今日の結果は入る');
  }
);

t('「DB を再構築」は、入れ済みの印も消す', () => {
  const c = env();
  c.localStorage.setItem('boatrace_db_applied', '{"x":1}');
  c.localStorage.setItem('boatrace_learn_applied', '{"pair":{"x":1}}');
  c.confirm = () => true;
  c.prompt = () => 'DELETE';
  c.rebuildDB();
  assert.strictEqual(c.localStorage.getItem('boatrace_db_applied'), null);
  assert.strictEqual(c.localStorage.getItem('boatrace_learn_applied'), null);
});

console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail);
