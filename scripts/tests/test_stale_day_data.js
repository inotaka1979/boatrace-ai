/**
 * 前の日の結果・展示・オッズを、今日の分として使わない（2026-12-29）
 *
 * 朝の自動取得は、その日の番組表がまだ無いと、前の日の中身（race_date は前の日のまま）に新しい updated_at を付けて
 *   data/previews/today.json・data/odds/today.json を書く（止まっていないことの監視のため）。アプリは updated_at の日付しか
 *   見ていなかったので、12/29 の朝、12/28 の結果と展示が今日の分として出て、予想・成績が狂った。前の日のオッズは穴予想の
 *   組を変えた。また、開いたまま日付が変わると、前の日のオリジナル展示が同じ場・同じ番号のレースに残った。
 *
 *   node scripts/tests/test_stale_day_data.js
 */

'use strict';

const assert = require('assert');
const { makeCtx } = require('./_vm_harness');

const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
let pass = 0,
  fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log('  PASS:', name);
    pass++;
  } catch (e) {
    console.log('  FAIL:', name, '\n    ', e.message);
    fail++;
  }
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const DAY = 86400000;
// JST の日付（off 日ずらす）。dash = true で "YYYY-MM-DD"
const jst = (off, dash) => {
  const s = new Date(Date.now() + 9 * 3600000 + (off || 0) * DAY).toISOString().slice(0, 10);
  return dash ? s : s.replace(/-/g, '');
};
const nowIso = () => new Date().toISOString();
const ctx = () => {
  const c = makeCtx();
  c.console = QUIET;
  return c;
};

// data/previews/today.json の 1 レース（確定済み・展示あり）
const pvRow = (sid, rno) => ({
  stadium: sid,
  race: rno,
  boats: { 1: { racer_boat_number: 1, racer_exhibition_time: 6.71, racer_start_timing: 0.11, racer_tilt_adjustment: -0.5, racer_course_number: 1 } },
  finished: true,
  result: { technique: 1, places: [1, 2, 3, 4, 5, 6].map((b) => ({ place: b, boat: b })), payouts: {} },
});
const pvDoc = (raceDate, updatedAt) => Object.assign({ updated_at: updatedAt || nowIso(), races: [pvRow(7, 1)] }, raceDate ? { race_date: raceDate } : {});
const oddsDoc = (raceDate, updatedAt) =>
  Object.assign({ updated_at: updatedAt || nowIso(), odds: [{ stadium: 7, race: 1, win: { 1: 1.5 }, trifecta: { '1-2-3': 9.9 } }] }, raceDate ? { race_date: raceDate } : {});
const respond = (c, map) => {
  c.fetch = (url) => {
    const k = Object.keys(map).find((p) => String(url).includes(p));
    return k ? Promise.resolve({ ok: true, json: async () => plain(map[k]), text: async () => JSON.stringify(map[k]) }) : Promise.reject(new Error('no network'));
  };
};

(async () => {
  console.log('[data/previews（展示・結果）]');
  for (const [label, rd] of [['YYYYMMDD', jst(-1)], ['YYYY-MM-DD', jst(-1, true)]]) {
    await t('中身が前の日（' + label + '）なら、更新時刻が今でも入れない', () => {
      const c = ctx();
      c.previewData = {};
      c.resultData = {};
      assert.strictEqual(c._applyLiveDataMerge(pvDoc(rd)), 0);
      assert.deepStrictEqual(plain(c.previewData), {});
      assert.deepStrictEqual(plain(c.resultData), {});
    });
  }
  for (const [label, rd] of [['YYYYMMDD', jst(0)], ['YYYY-MM-DD', jst(0, true)], ['日付なし（更新時刻で見る）', '']]) {
    await t('中身が今日（' + label + '）なら、今までどおり展示と結果を入れる', () => {
      const c = ctx();
      c.previewData = {};
      c.resultData = {};
      assert.strictEqual(c._applyLiveDataMerge(pvDoc(rd)), 1);
      assert.strictEqual(c.previewData[7][1].boats[1].racer_exhibition_time, 6.71);
      assert.strictEqual(c.previewData[7][1].race_date, jst(0, true), '行に日付が付く（日付が変わった時に捨てられる）');
      assert.strictEqual(c.resultData[7][1].isFinished, true);
      assert.strictEqual(c.resultData[7][1].race_date, jst(0, true));
    });
  }
  await t('日付が無く、更新時刻が前の日 → 入れない', () => {
    const c = ctx();
    c.previewData = {};
    c.resultData = {};
    assert.strictEqual(c._applyLiveDataMerge(pvDoc('', new Date(Date.now() - DAY).toISOString())), 0);
    assert.deepStrictEqual(plain(c.resultData), {});
  });

  console.log('[data/odds]');
  for (const [label, rd] of [['YYYYMMDD', jst(-1)], ['YYYY-MM-DD', jst(-1, true)]]) {
    await t('前の日のオッズ（' + label + '）は、更新時刻が今でも入れない', () => {
      const c = ctx();
      c.oddsData = null;
      c._mergeOddsSnapshot(oddsDoc(rd));
      assert.strictEqual(c.oddsData, null);
    });
  }
  await t('前の日のオッズは、もう入っている今日のオッズを置き換えない', () => {
    const c = ctx();
    const today = oddsDoc(jst(0), new Date(Date.now() - 600000).toISOString());
    today.odds[0].win = { 1: 2.2 };
    c.oddsData = null;
    c._mergeOddsSnapshot(today);
    c._mergeOddsSnapshot(oddsDoc(jst(-1)));
    assert.strictEqual(c.oddsData.odds[0].win[1], 2.2);
  });
  for (const [label, rd] of [['YYYYMMDD', jst(0)], ['日付なし', '']]) {
    await t('今日のオッズ（' + label + '）は、今までどおり入る', () => {
      const c = ctx();
      c.oddsData = null;
      c._mergeOddsSnapshot(oddsDoc(rd));
      assert.strictEqual(c.oddsData.odds[0].win[1], 1.5);
    });
  }

  console.log('[起動の後半の読み込み (loadDeferredData)]');
  const OE = (rd) => ({ updated_at: nowIso(), race_date: rd, exhibition: [{ race_stadium_number: 7, race_number: 1, boats: [{ racer_boat_number: 1, lap_time: 37.1 }] }] });
  await t('前の日のオッズとオリジナル展示のファイルは、入れない', async () => {
    const c = ctx();
    c.oddsData = null;
    c._origExhibIndex = {};
    respond(c, { 'data/odds/today.json': oddsDoc(jst(-1)), 'data/orig_exhibition/today.json': OE(jst(-1, true)) });
    await c.loadDeferredData(null, null).catch(() => {});
    assert.strictEqual(c.oddsData, null);
    assert.deepStrictEqual(plain(c._origExhibIndex), {});
  });
  await t('今日の分は、今までどおり入る', async () => {
    const c = ctx();
    c.oddsData = null;
    c._origExhibIndex = {};
    respond(c, { 'data/odds/today.json': oddsDoc(jst(0)), 'data/orig_exhibition/today.json': OE(jst(0, true)) });
    await c.loadDeferredData(null, null).catch(() => {});
    assert.strictEqual(c.oddsData.odds[0].win[1], 1.5);
    assert.strictEqual(c._origExhibIndex[7][1][1].lap_time, 37.1);
  });

  console.log('[開いたまま日付が変わる]');
  // 前の日に開いて、展示・オッズを取った状態
  const opened = () => {
    const c = ctx();
    const real = c.todayStr;
    c.todayStr = () => jst(-1);
    c._liveDay = '';
    c._dropOtherDay();
    c._origExhibIndex = { 7: { 1: { 1: { racer_boat_number: 1, lap_time: 37.1 } } } };
    ['_oeLiveTried', '_resLiveTried', '_pvLiveTried'].forEach((k) => (c[k] = { '7-1': true }));
    ['_resLiveAttempts', '_pvLiveAttempts'].forEach((k) => (c[k] = { '7-1': 99 }));
    ['_resLiveLastAt', '_pvLiveLastAt', '_liveOddsLastFetched'].forEach((k) => (c[k] = { '7-1': Date.now() }));
    c.oddsData = oddsDoc('', nowIso());
    c.oddsData.odds[0]._live_at = Date.now();
    c.previewData = { 7: { 1: { race_date: jst(-1, true), boats: { 1: { racer_boat_number: 1, racer_exhibition_time: 6.71 } } } } };
    c.next = () => (c.todayStr = real);
    return c;
  };
  await t('同じ日のうちは、何も捨てない', () => {
    const c = opened();
    c._dropOtherDay();
    assert.ok(c._origExhibIndex[7][1]);
    assert.strictEqual(c._oeLiveTried['7-1'], true);
    assert.ok(c.oddsData);
    assert.ok(c.previewData[7][1]);
  });
  await t('日付が変わったら、前の日の展示・オッズと「取得済み」の印を捨てる', () => {
    const c = opened();
    c.next();
    c.previewData[8] = { 1: { race_date: jst(0, true), boats: {} } };
    c._dropOtherDay();
    assert.deepStrictEqual(plain(c._origExhibIndex), {});
    ['_oeLiveTried', '_resLiveTried', '_pvLiveTried', '_resLiveAttempts', '_pvLiveAttempts', '_resLiveLastAt', '_pvLiveLastAt', '_liveOddsLastFetched'].forEach((k) =>
      assert.deepStrictEqual(plain(c[k]), {}, k)
    );
    assert.strictEqual(c.oddsData, null);
    assert.ok(!c.previewData[7][1], '前の日の展示');
    assert.ok(c.previewData[8][1], '今日の行は残す');
  });
  await t('日付が変わった後にレースを開くと、オリジナル展示・結果・展示・オッズを取り直す', () => {
    for (const [fn, part] of [['_loadOrigExhibitionLive', '/orig-exhibition-proxy'], ['_loadResultLive', '/result-proxy'], ['_loadPreviewLive', '/beforeinfo-proxy'], ['_kickOffLiveOddsRefresh', '/odds-proxy']]) {
      const c = opened();
      const urls = [];
      c.fetch = (u) => (urls.push(String(u)), Promise.reject(new Error('no network')));
      c[fn](7, 1);
      assert.deepStrictEqual(urls.filter((u) => u.includes(part)), [], fn + ': 同じ日のうちは取り直さない');
      c.next();
      c[fn](7, 1);
      assert.ok(urls.some((u) => u.includes(part)), fn + ': 日付が変わったら取り直す');
    }
  });
  await t('日付が変わった後のオッズの取り込みに、前の日の直接取得したオッズが混ざらない', () => {
    const c = opened();
    c.next();
    const d = oddsDoc(jst(0), new Date(Date.now() - 60000).toISOString());   // 前の日に取った分 (_live_at) より古い時刻
    d.odds[0] = { stadium: 9, race: 2, win: { 1: 3.3 } };
    c._mergeOddsSnapshot(d);
    assert.deepStrictEqual(plain(c.oddsData.odds), [{ stadium: 9, race: 2, win: { 1: 3.3 } }]);
  });
  await t('90 秒ごとの取得・起動・更新ボタンは、取り込みの前に日付を確かめる', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'assets', 'app.js'), 'utf8');
    const between = (a, b) => {
      const i = src.indexOf(a);
      assert.ok(i >= 0, a);
      const j = src.indexOf(b, i);
      assert.ok(j > i, a + ' → ' + b);
      return src.slice(i, j);
    };
    assert.match(between('var _settled=await Promise.allSettled', 'programData=indexByStadiumRace'), /_dropOtherDay\(\)/);
    assert.match(between('async function loadAllData', 'Promise.all('), /_dropOtherDay\(\)/);
    assert.match(between('async function forceRefresh', 'programData=indexByStadiumRace'), /_dropOtherDay\(\)/);
    assert.match(between('async function refreshThisRace', 'programData=indexByStadiumRace'), /_dropOtherDay\(\)/);
  });

  console.log('[前の日の結果で判定してしまった今日の行]');
  // 締切 = 今から min 分後
  const closeAt = (min) => new Date(Date.now() + 9 * 3600000 + min * 60000).toISOString().slice(0, 19).replace('T', ' ');
  const hist = (c) => c.safeParse('boatrace_history', []);
  const judged = (race, date) => ({ date: date || jst(0), stadium: 7, race, predicted: [1, 2, 3, 4, 5, 6], trifecta_bets: ['1-2-3'], exacta_bets: [], ana_bets: [], actual: [1, 2, 3, 4, 5, 6], trifecta_hit: true, res_sig: 'x', backfilled: true });
  const withHist = (rows, progs) => {
    const c = ctx();
    c.safeSet('boatrace_history', rows);
    c.programData = { 7: {} };
    progs.forEach(([rno, min, date]) => (c.programData[7][rno] = { race_stadium_number: 7, race_number: rno, race_date: date || jst(0, true), race_closed_at: closeAt(min) }));
    c.resultData = {};
    c._cleanStaleHistoryToday();
    return plain(hist(c)).map((h) => h.date + '-' + h.race);
  };
  await t('締切前のレースに結果が付いている行は捨てる。締切後・予想だけ・別の日の行は残す', () => {
    const plan = Object.assign(judged(3), { actual: undefined, res_sig: undefined });
    const got = withHist([judged(1), judged(2), plan, judged(1, jst(-1))], [[1, 30], [2, -30], [3, 30]]);
    assert.deepStrictEqual(got, [jst(0) + '-2', jst(0) + '-3', jst(-1) + '-1']);
  });
  await t('番組表が前の日のまま・締切が分からない時は、捨てない', () => {
    assert.deepStrictEqual(withHist([judged(1)], [[1, 30, jst(-1, true)]]), [jst(0) + '-1']);
    assert.deepStrictEqual(withHist([judged(1)], []), [jst(0) + '-1']);
  });
  await t('締切後の行は、本物の結果が届いたら判定し直す', () => {
    const c = ctx();
    c.safeSet('boatrace_history', [judged(2)]);
    c.resultData = c.indexResults({ results: [{ race_stadium_number: 7, race_number: 2, race_date: jst(0, true), race_technique_number: 1, boats: [6, 5, 4, 3, 2, 1].map((b, i) => ({ racer_boat_number: b, racer_place_number: i + 1 })), payouts: {} }] });
    c.updateHistoryWithResults();
    assert.deepStrictEqual(plain(hist(c)[0].actual), [6, 5, 4, 3, 2, 1]);
    assert.strictEqual(hist(c)[0].trifecta_hit, false);
  });

  console.log(`\n合計: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail === 0 ? 0 : 1);
})();
