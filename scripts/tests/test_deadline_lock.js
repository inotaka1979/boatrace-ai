/**
 * 閉じていた間のレースも、締切の時点の予想（展示込み）で記録する（2026-12-08）
 *
 *   利用者の指摘「開けない時間も展示が出たら予想が更新され保持されないとおかしい」。予想を履歴に保存するのは
 *   アプリを開いている間だけだったので、閉じていた間のレースは、朝の予想（展示の前）のまま締切で固定されるか、
 *   結果が出た後に作る予想（そのレースの結果が端末の集計に入っている = backfilled）になっていた。
 *   _lockDeadlinePredictions は、締切を過ぎ、そのレースの結果をまだ端末の集計に入れていないレースを、展示が
 *   4 艇以上届いていれば予想し直して記録する（late: true）。結果を集計に入れる処理は、必ずこの後に動く。
 *   あわせて、途中の結果（着順が 3 艇未満）で actual を固めないこと（_resultReady）も確かめる。
 *
 *   node scripts/tests/test_deadline_lock.js
 */
'use strict';

const assert = require('assert');
const { makeCtx, emptyForm } = require('./_vm_harness');

let pass = 0,
  fail = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const QUIET = { log() {}, warn() {}, info() {}, error() {}, debug() {} };
const MARKS = ['◎', '○', '▲', '△', '×', '×'];
const SID = 3;

function predOf(order, combos, extra) {
  const pr = [0.4, 0.2, 0.15, 0.1, 0.1, 0.05];
  return Object.assign(
    {
      marks: order.map((b, i) => ({ boat: b, prob: pr[i], probRaw: pr[i], score: 60 - i, mark: MARKS[i] })),
      trifecta: combos.map((c) => ({ combo: c, prob: 0.05 })),
      exacta: combos.map((c) => ({ combo: c.split('-').slice(0, 2).join('-'), prob: 0.1 })),
      ana: [],
      raceType: 'middle',
      typeCls: 'type-middle',
      typeLabel: '混戦',
      confidence: 50,
      confStars: 3,
      formOk: true,
    },
    extra || {}
  );
}
// 締切: 1R = 3 時間前・2R = 2 時間前・3R = 1 時間前（展示なし）・4R = 1 時間後
const CLOSE_MIN = { 1: -180, 2: -120, 3: -60, 4: 60 };
const ACTUAL = { 1: [1, 3, 2, 4, 5, 6], 2: [2, 1, 3, 4, 5, 6], 3: [4, 5, 6, 1, 2, 3] };
// 展示の後の予想（作り直すと、これになる）と、朝の予想（展示の前）
const AFTER = { 1: ['1-3-2', '1-2-3'], 2: ['2-3-1', '1-2-3'], 3: ['1-2-3'], 4: ['1-2-3'] };
const MORNING = ['1-2-3', '1-2-4'];

// vm の中の時計は、今日（実時計 / FAKE_NOW の日付、JST）の 15:00 に固定する（0 時台・23 時台でも締切が今日の中に収まる）
function pinnedDate() {
  const Real = Date;
  const day = new Real(Real.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  const base = Real.parse(day + 'T15:00:00+09:00');
  const t0 = Real.now();
  const now = () => base + (Real.now() - t0);
  class D extends Real {
    constructor(...a) {
      if (a.length === 0) super(now());
      else super(...a);
    }
    static now() {
      return now();
    }
  }
  return D;
}
function jst(ms) {
  return new Date(ms + 9 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
}
function setup(opt) {
  const o = opt || {};
  const c = makeCtx();
  c.console = QUIET;
  c.Date = pinnedDate();
  const day = c.todayStr();
  const iso = day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6, 8);
  const now = c.Date.now();
  const programs = [1, 2, 3, 4].map((rno) => {
    const at = jst(now + CLOSE_MIN[rno] * 60000);
    assert.strictEqual(at.slice(0, 10), iso);
    return {
      race_date: iso,
      race_stadium_number: SID,
      race_number: rno,
      race_closed_at: at,
      race_grade_number: 5,
      boats: [1, 2, 3, 4, 5, 6].map((b) => ({ racer_boat_number: b, racer_number: 4000 + b, racer_name: '選手' + b })),
    };
  });
  c.programData = c.indexByStadiumRace({ programs }, 'programs');
  c._rawPrograms = { programs };
  const exh = { 1: true, 2: true, 3: false, 4: true };
  const previews = [1, 2, 3, 4].map((rno) => ({
    race_date: iso,
    race_stadium_number: SID,
    race_number: rno,
    boats: [1, 2, 3, 4, 5, 6].map((b) => ({
      racer_boat_number: b,
      racer_exhibition_time: exh[rno] ? 6.7 + b / 100 : 0,
      racer_start_timing: exh[rno] ? 0.1 + b / 100 : null,
      racer_course_number: b,
    })),
  }));
  c.previewData = c.indexPreviews({ previews });
  c._rawPreviews = { previews };
  const results = (o.results || [1, 2, 3]).map((rno) => ({
    race_date: iso,
    race_stadium_number: SID,
    race_number: rno,
    race_technique_number: 1,
    boats: ACTUAL[rno].map((b, i) => ({
      racer_boat_number: b,
      racer_place_number: i + 1,
      racer_course_number: b,
      racer_number: 4000 + b,
    })),
    payouts: {
      trifecta: [{ combination: ACTUAL[rno].slice(0, 3).join('-'), payout: 1000 + rno }],
      exacta: [{ combination: ACTUAL[rno].slice(0, 2).join('-'), payout: 300 }],
    },
  }));
  c._rawResults = { results };
  c.resultData = o.noResults ? {} : c.indexResults({ results });
  c.oddsData = { odds: [] };
  c.localStorage.setItem('boatrace_history_migrated_v21', '1');
  if (o.history) c.localStorage.setItem('boatrace_history', JSON.stringify(o.history(day)));
  if (o.applied) c.localStorage.setItem('boatrace_db_applied', JSON.stringify(o.applied(day)));
  c._formTried = o.formTried === false ? false : true;
  c._calls = [];
  c.predictRace = (sid, rno) => {
    c._calls.push({
      sid: Number(sid),
      rno: Number(rno),
      applied: Object.keys(c._dbAppliedKeys || {}).slice(),
      pv: c._pvExhibitionCount(sid, rno),
    });
    if (o.pred) return o.pred(Number(rno));
    return predOf([1, 2, 3, 4, 5, 6], AFTER[Number(rno)] || ['1-2-3']);
  };
  c.predictRaceProgram = () => null;
  c._yieldToMain = () => Promise.resolve(); // harness の MessageChannel は発火しない
  c._day = day;
  return c;
}
const hist = (c) => JSON.parse(c.localStorage.getItem('boatrace_history') || '[]').filter((e) => e.date === c._day);
const entryOf = (c, rno) => hist(c).find((e) => Number(e.stadium) === SID && Number(e.race) === rno);
function morningEntry(day, rno, extra) {
  return Object.assign(
    {
      date: day,
      stadium: SID,
      race: rno,
      predicted: [1, 2, 3, 4, 5, 6],
      trifecta_bets: MORNING.slice(),
      exacta_bets: ['1-2'],
      ana_bets: [],
      raceType: 'middle',
      pv: 0,
      actual: null,
      trifecta_hit: false,
      exacta_hit: false,
      ana_hit: false,
      backfilled: false,
    },
    extra || {}
  );
}

t(
  '締切を過ぎて展示が届いたレース: 朝の予想を、展示込みの予想に作り直して記録する（late・backfilled ではない）',
  async () => {
    const c = setup({ history: (d) => [morningEntry(d, 1)] });
    const n = await c._lockDeadlinePredictions();
    assert.strictEqual(n, 3, '1R（朝の予想あり）・2R（記録なし）・3R（記録なし・展示なし）');
    const e1 = entryOf(c, 1);
    assert.deepStrictEqual(e1.trifecta_bets, AFTER[1]);
    assert.strictEqual(e1.late, true);
    assert.strictEqual(e1.backfilled, false);
    assert.strictEqual(e1.pv, 6);
    const e2 = entryOf(c, 2);
    assert.ok(e2, '記録の無かった 2R も記録する');
    assert.strictEqual(e2.late, true);
    assert.strictEqual(e2.backfilled, false);
  }
);

t('作り直した予想で、的中と払戻を決め直す（結果がそろっていれば）', async () => {
  const c = setup({ history: (d) => [morningEntry(d, 1, { actual: [1, 3, 2, 4, 5, 6], trifecta_hit: false })] });
  await c._lockDeadlinePredictions();
  const e1 = entryOf(c, 1);
  assert.deepStrictEqual(e1.actual.slice(0, 3), [1, 3, 2]);
  assert.strictEqual(e1.trifecta_hit, true, '展示込みの予想は 1-3-2 を買っている');
  assert.strictEqual(e1.payout3, 1001);
  const e2 = entryOf(c, 2);
  assert.strictEqual(e2.trifecta_hit, false, '2R は 2-1-3 で、買い目は 2-3-1 / 1-2-3');
  assert.strictEqual(e2.payout3, undefined);
});

t('記録の無い締切後のレースは、展示が届いていなくても、締切の時点の予想（番組表だけ）として記録する', async () => {
  const c = setup();
  await c._lockDeadlinePredictions();
  const e3 = entryOf(c, 3);
  assert.ok(e3, '3R も記録する（結果の後に作る予想 = backfilled にしない）');
  assert.strictEqual(e3.pv, 0);
  assert.strictEqual(e3.late, true);
  assert.strictEqual(e3.backfilled, false);
  assert.ok(!entryOf(c, 4), '締切の前の 4R は記録しない');
});

t('展示の届いていないレース・締切の前のレースは作り直さない', async () => {
  const c = setup({ history: (d) => [morningEntry(d, 3), morningEntry(d, 4)] });
  await c._lockDeadlinePredictions();
  assert.deepStrictEqual(entryOf(c, 3).trifecta_bets, MORNING, '3R: 展示なし');
  assert.deepStrictEqual(entryOf(c, 4).trifecta_bets, MORNING, '4R: 締切の前');
  assert.ok(c._calls.every((x) => x.rno === 1 || x.rno === 2));
});

t('そのレースの結果がもう端末の集計に入っていたら、作り直さない（作り直すと結果が混ざる）', async () => {
  const c = setup({ history: (d) => [morningEntry(d, 1)], applied: (d) => ({ [d + '_' + SID + '_1']: 1 }) });
  await c._lockDeadlinePredictions();
  assert.deepStrictEqual(entryOf(c, 1).trifecta_bets, MORNING);
  assert.ok(!c._calls.some((x) => x.rno === 1));
});

t('同じだけの展示で作った予想が記録にあれば、作り直さない（開いている間に保存した締切前の予想を残す）', async () => {
  const c = setup({ history: (d) => [morningEntry(d, 1, { pv: 6, trifecta_bets: ['6-5-4'] })] });
  await c._lockDeadlinePredictions();
  assert.deepStrictEqual(entryOf(c, 1).trifecta_bets, ['6-5-4']);
  assert.ok(!c._calls.some((x) => x.rno === 1));
});

t('展示が 4 艇に満たない（途中まで）なら、記録のあるレースは作り直さない', async () => {
  const c = setup({ history: (d) => [morningEntry(d, 3, { pv: 1, trifecta_bets: ['6-5-4'] })] });
  const bs = c.previewData[SID]['3'].boats;
  ['1', '2', '3'].forEach((k) => {
    bs[k].racer_exhibition_time = 6.71;
  });
  assert.strictEqual(c._pvExhibitionCount(SID, 3), 3);
  await c._lockDeadlinePredictions();
  assert.deepStrictEqual(entryOf(c, 3).trifecta_bets, ['6-5-4']);
  assert.ok(!c._calls.some((x) => x.rno === 3));
});

t('展示の途中（4 艇）で作った予想は、全艇の展示で作り直す', async () => {
  const c = setup({ history: (d) => [morningEntry(d, 1, { pv: 4, trifecta_bets: ['6-5-4'] })] });
  await c._lockDeadlinePredictions();
  assert.deepStrictEqual(entryOf(c, 1).trifecta_bets, AFTER[1]);
});

t('結果の後に作った予想 (backfilled) も、結果がまだ集計に入っていなければ作り直す（backfilled を外す）', async () => {
  const c = setup({ history: (d) => [morningEntry(d, 1, { pv: 6, backfilled: true, trifecta_bets: ['6-5-4'] })] });
  await c._lockDeadlinePredictions();
  const e1 = entryOf(c, 1);
  assert.deepStrictEqual(e1.trifecta_bets, AFTER[1]);
  assert.strictEqual(e1.backfilled, false);
  assert.strictEqual(e1.late, true);
});

t(
  '集計の読み込みが終わる前に呼ばれたら、終わるのを待ってから確定する（起動の直後に「更新」が押された時など）',
  async () => {
    const a = setup({ formTried: false });
    const p = a._lockDeadlinePredictions();
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(a._calls.length, 0, '読み込みが終わる前には予想しない');
    await a._loadFormDB(); // 読めなくても（harness は通信できない）、読み込みは「終わった」
    assert.strictEqual(await p, 3);
  }
);

t('集計の読み込みがいつまでも終わらない時（30 秒）・集計が無い仮の予想では、確定しない（「まだ」を返す）', async () => {
  const a = setup({ formTried: false });
  a.setTimeout = (fn) => {
    fn(); // 30 秒の待ちを、すぐ過ぎたことにする
    return 0;
  };
  assert.strictEqual(a.LOCK_NOT_READY, -1);
  assert.strictEqual(await a._lockDeadlinePredictions(), a.LOCK_NOT_READY);
  assert.strictEqual(a._calls.length, 0);
  const b = setup({ pred: (rno) => predOf([1, 2, 3, 4, 5, 6], AFTER[rno], { formOk: false }) });
  assert.strictEqual(await b._lockDeadlinePredictions(), b.LOCK_NOT_READY);
  assert.strictEqual(hist(b).length, 0);
});

// 2026-12-09: 確定できなかった回に、結果を端末の集計に入れてしまうと、そのレースは二度と確定できない
const appliedKey = (c, rno) => Object.keys(c._dbAppliedKeys || {}).some((k) => k.endsWith('_' + SID + '_' + rno));

t('集計を待てなかった回は、結果を端末の集計に入れない。次の回（集計が届いた後）に確定してから入れる (_applyResultsRaw)', async () => {
  const c = setup({ formTried: false, noResults: true });
  const realTimeout = c.setTimeout;
  c.setTimeout = (fn) => {
    fn(); // 30 秒の待ちを、すぐ過ぎたことにする
    return 0;
  };
  await c._applyResultsRaw(c._rawResults);
  assert.strictEqual(hist(c).length, 0, 'この回は記録できない');
  [1, 2, 3].forEach((rno) => assert.ok(!appliedKey(c, rno), rno + 'R の結果を、確定の前に集計に入れた'));
  c.setTimeout = realTimeout;
  c._formTried = true; // 集計が届いた
  await c._applyResultsRaw(c._rawResults);
  [1, 2, 3].forEach((rno) => {
    const e = entryOf(c, rno);
    assert.ok(e, rno + 'R を記録する');
    assert.strictEqual(e.late, true);
    assert.strictEqual(e.backfilled, false);
    assert.ok(appliedKey(c, rno), rno + 'R の結果は、確定の後に集計に入る');
  });
  const calls = c._calls.filter((x) => x.rno <= 3);
  assert.ok(calls.length >= 3);
  calls.forEach((x) => assert.ok(!x.applied.some((k) => k.endsWith('_' + SID + '_' + x.rno)), '予想の時に結果が集計に入っていた'));
});

t('集計が読めなかった（無い）回も同じ。読めたら確定してから入れる', async () => {
  const c = setup({ noResults: true });
  c.formDB = null;
  await c._applyResultsRaw(c._rawResults);
  assert.strictEqual(hist(c).length, 0);
  [1, 2, 3].forEach((rno) => assert.ok(!appliedKey(c, rno)));
  assert.strictEqual(c._calls.length, 0, '集計の無い仮の予想は作らない');
  c.formDB = emptyForm();
  await c._applyResultsRaw(c._rawResults);
  [1, 2, 3].forEach((rno) => {
    assert.strictEqual(entryOf(c, rno).late, true);
    assert.ok(appliedKey(c, rno));
  });
});

t('集計が読めない間に作った「結果の後の予想」(backfilled・集計なし) も、集計が届いた後の回に、締切の時点の予想で作り直す', async () => {
  let ref = null;
  const c = setup({ noResults: true, pred: (rno) => predOf([1, 2, 3, 4, 5, 6], AFTER[rno], { formOk: !!(ref && ref.formDB) }) });
  ref = c;
  c.formDB = null;
  await c._applyResultsRaw(c._rawResults); // 確定できない回: 結果は集計に入れない
  await c._backfillTodayPredictions(); // 結果のあるレースに、結果の後の予想（集計なし）を作る
  [1, 2, 3].forEach((rno) => {
    const e = entryOf(c, rno);
    assert.ok(e && e.backfilled === true && e.noform === true, rno + 'R: 集計なしの「結果の後の予想」がある');
    assert.ok(!appliedKey(c, rno));
  });
  c.formDB = emptyForm(); // 取り直した集計が届いた
  await c._applyResultsRaw(c._rawResults);
  [1, 2, 3].forEach((rno) => {
    const e = entryOf(c, rno);
    assert.strictEqual(e.late, true, rno + 'R を締切の時点の予想で作り直す');
    assert.strictEqual(e.backfilled, false);
    assert.strictEqual(e.noform, false, '集計なしの印も外れる');
    assert.ok(appliedKey(c, rno), rno + 'R の結果は、作り直した後に集計に入る');
  });
  assert.strictEqual(hist(c).length, 3, '行は増えない（同じ行を作り直す）');
});

t('確定するレースが無ければ、集計を待たない（結果はそのまま集計に入れる）', async () => {
  const c = setup({
    formTried: false,
    noResults: true,
    history: (d) => [morningEntry(d, 1, { pv: 6 }), morningEntry(d, 2, { pv: 6 }), morningEntry(d, 3, { pv: 0 })],
  });
  c._waitFormTried = () => new Promise(() => {}); // 集計の読み込みが終わらない（待てば、ここで止まる）
  const r = await Promise.race([c._lockDeadlinePredictions(), new Promise((res) => setTimeout(() => res('waited'), 300))]);
  assert.strictEqual(r, 0, '集計の読み込みを待たずに 0');
  await Promise.race([c._applyResultsRaw(c._rawResults), new Promise((res) => setTimeout(res, 300))]);
  [1, 2, 3].forEach((rno) => assert.ok(appliedKey(c, rno), rno + 'R の結果を集計に入れる'));
  assert.strictEqual(c._calls.length, 0);
});

t('レースごとの結果の取得 (_loadResultLive) も、確定できなかった回は結果を集計に入れない', async () => {
  const c = setup({ noResults: true });
  c.formDB = null;
  const obj = c._rawResults.results[0];
  c.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve(obj) });
  c._loadResultLive(SID, 1);
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  assert.ok(c.resultData[SID] && c.resultData[SID][1] && c.resultData[SID][1].isFinished, '結果は届いている');
  assert.ok(!appliedKey(c, 1), '確定できない回は、結果を集計に入れない');
  assert.ok(!entryOf(c, 1));
  // 集計が届いた後の取得で、確定してから入れる
  c.formDB = emptyForm();
  await c._applyResultsRaw({ results: [obj] });
  assert.strictEqual(entryOf(c, 1).late, true);
  assert.ok(appliedKey(c, 1));
});

t('起動の後の学習 (loadDeferredData) も、確定できなかった回は、当日の展示・結果を学ばず、集計に入れない', async () => {
  const c = setup();
  c.formDB = null;
  await c.loadDeferredData(c._rawPrograms, c._rawPreviews);
  [1, 2, 3].forEach((rno) => assert.ok(!appliedKey(c, rno), rno + 'R の結果を、確定の前に集計に入れた'));
  const la = c._learnApplied || {};
  ['st', 'entry', 'pair'].forEach((k) => assert.ok(!la[k] || !Object.keys(la[k]).length, k + ' を確定の前に学んだ'));
  assert.strictEqual(hist(c).filter((e) => e.late).length, 0);
  // 集計が届いた後の起動: 確定してから、学ぶ・集計に入れる
  c.formDB = emptyForm();
  await c.loadDeferredData(c._rawPrograms, c._rawPreviews);
  [1, 2, 3].forEach((rno) => {
    assert.strictEqual(entryOf(c, rno).late, true);
    assert.ok(appliedKey(c, rno));
  });
});

t('レース詳細の「更新」 (refreshThisRace) も、確定できなかった回は、結果を集計に入れない', async () => {
  const c = setup({ noResults: true });
  c.formDB = null;
  c.currentStadium = SID;
  c.currentRace = 1;
  c.fetchWithFallback = (u) =>
    Promise.resolve(/programs/.test(u) ? c._rawPrograms : /previews/.test(u) ? c._rawPreviews : /results/.test(u) ? c._rawResults : null);
  await c.refreshThisRace();
  assert.ok(c.resultData[SID] && c.resultData[SID][1] && c.resultData[SID][1].isFinished, '結果は届いた');
  [1, 2, 3].forEach((rno) => assert.ok(!appliedKey(c, rno), rno + 'R の結果を、確定の前に集計に入れた'));
  c.formDB = emptyForm();
  await c.refreshThisRace();
  [1, 2, 3].forEach((rno) => assert.ok(appliedKey(c, rno)));
  assert.strictEqual(entryOf(c, 1).late, true);
});

t('予想を作っている間に、そのレースの結果が集計に入ったら、記録しない（書く前に確かめ直す）', async () => {
  const c = setup({
    pred: (rno) => {
      if (rno === 2) c._dbAppliedKeys = Object.assign({}, c._dbAppliedKeys || {}, { [c._day + '_' + SID + '_1']: 1 });
      return predOf([1, 2, 3, 4, 5, 6], AFTER[rno] || ['1-2-3']);
    },
  });
  await c._lockDeadlinePredictions();
  assert.ok(!entryOf(c, 1), '1R は予想の途中で結果が集計に入った');
  assert.ok(entryOf(c, 2));
});

t(
  '結果を集計に入れる処理 (_applyResultsRaw) は、確定の後に動く（予想を作る時、そのレースの結果は集計に無い）',
  async () => {
    const c = setup({ noResults: true });
    await c._applyResultsRaw(c._rawResults);
    const calls = c._calls.filter((x) => x.rno === 1 || x.rno === 2);
    assert.strictEqual(calls.length, 2);
    for (const x of calls)
      assert.ok(
        !x.applied.some((k) => k.endsWith('_' + SID + '_' + x.rno)),
        x.rno + 'R の結果が、予想の時に集計に入っていた'
      );
    const applied = Object.keys(c._dbAppliedKeys || {});
    assert.ok(
      applied.some((k) => k.endsWith('_' + SID + '_1')),
      '確定の後に、結果は集計に入る'
    );
    assert.strictEqual(entryOf(c, 1).late, true);
    // 2 回目: もう集計に入っているので、作り直さない
    c._calls.length = 0;
    await c._lockDeadlinePredictions();
    assert.strictEqual(c._calls.length, 0);
  }
);

t('同時に呼ばれても、1 回分だけ作る', async () => {
  const c = setup();
  const [a, b] = await Promise.all([c._lockDeadlinePredictions(), c._lockDeadlinePredictions()]);
  assert.strictEqual(a, 3);
  assert.strictEqual(b, 3);
  assert.strictEqual(c._calls.length, 3);
  assert.strictEqual(hist(c).length, 3);
});

t('開いている間の保存 (savePrediction) は、予想に使った展示の艇数を記録する', () => {
  const c = setup({ noResults: true });
  c.savePrediction(c._day, String(SID), '4', predOf([1, 2, 3, 4, 5, 6], ['1-2-3']), null);
  assert.strictEqual(entryOf(c, 4).pv, 6);
  c.savePrediction(c._day, String(SID), '3', predOf([1, 2, 3, 4, 5, 6], ['1-2-3']), null);
  assert.strictEqual(entryOf(c, 3).pv, 0);
});

// ─── 途中の結果で actual を固めない
function partialResult(c, places) {
  const iso = c._day.slice(0, 4) + '-' + c._day.slice(4, 6) + '-' + c._day.slice(6, 8);
  return c.indexResults({
    results: [
      {
        race_date: iso,
        race_stadium_number: SID,
        race_number: 1,
        race_technique_number: 1,
        boats: [1, 3, 2, 4, 5, 6].map((b, i) => ({
          racer_boat_number: b,
          racer_place_number: i < places ? i + 1 : null,
        })),
      },
    ],
  })[String(SID)]['1'];
}
t('途中の結果（着順が 2 艇だけ・払戻なし）では actual を固めない。そろった結果で付ける', () => {
  const c = setup({ noResults: true, history: (d) => [morningEntry(d, 1, { pv: 6, trifecta_bets: ['1-3-2'] })] });
  const part = partialResult(c, 2);
  assert.strictEqual(c._resultReady(part), false);
  c.savePrediction(c._day, String(SID), '1', predOf([1, 2, 3, 4, 5, 6], ['1-3-2']), part);
  assert.strictEqual(entryOf(c, 1).actual, null);
  const full = partialResult(c, 6);
  assert.strictEqual(c._resultReady(full), true);
  c.savePrediction(c._day, String(SID), '1', predOf([1, 2, 3, 4, 5, 6], ['1-3-2']), full);
  assert.deepStrictEqual(entryOf(c, 1).actual.slice(0, 3), [1, 3, 2]);
  assert.strictEqual(entryOf(c, 1).trifecta_hit, true);
});

t('前に途中の結果で固まった actual（3 艇未満）は、そろった結果で付け直す (updateHistoryWithResults)', () => {
  const c = setup({ history: (d) => [morningEntry(d, 1, { pv: 6, trifecta_bets: ['1-3-2'], actual: [1, 3] })] });
  c.updateHistoryWithResults();
  const e1 = entryOf(c, 1);
  assert.deepStrictEqual(e1.actual.slice(0, 3), [1, 3, 2]);
  assert.strictEqual(e1.trifecta_hit, true);
  assert.strictEqual(e1.payout3, 1001);
});

t('完走が 2 艇のレース（3 連単は返還）は、払戻が出たら、そろったとする', () => {
  const c = setup({ noResults: true });
  const r = partialResult(c, 2);
  r.refund = { exacta: [{ combination: '1-3', payout: 500 }] };
  assert.strictEqual(c._resultReady(r), true);
  assert.strictEqual(c._resultReady(null), false);
});

// 2026-12-13: 記録が 2,000 件を超えて古い分を消す時、消す日の合計を boatrace_daily に残す（日別成績の 30 日分）
t('記録が 2,000 件を超えたら、消す前の全件で日ごとの合計を残してから古い分を消す（日別成績）', async () => {
  const OLD = '20251101';
  const old = () => {
    const rows = [];
    for (let i = 0; i < 2000; i++) {
      const date = String(Number(OLD) + Math.floor(i / 288)); // 20251101〜07（1 日 24 場 × 12 R）
      rows.push({
        date,
        stadium: (i % 24) + 1,
        race: (Math.floor(i / 24) % 12) + 1,
        actual: [1, 2, 3, 4, 5, 6],
        trifecta_bets: ['1-2-3'],
        exacta_bets: [],
        ana_bets: [],
        trifecta_hit: i % 4 === 0,
        payout3: i % 4 === 0 ? 1000 : undefined,
      });
    }
    return rows;
  };
  const c = setup({ history: () => old() });
  const n = await c._lockDeadlinePredictions();
  assert.strictEqual(n, 3);
  const all = JSON.parse(c.localStorage.getItem('boatrace_history'));
  assert.strictEqual(all.length, 2000);
  assert.strictEqual(all.filter((e) => e.date === OLD).length, 285, 'いちばん古い日の 3 件が消える');
  const days = JSON.parse(c.localStorage.getItem('boatrace_daily')).days;
  assert.strictEqual(days[OLD].total, 288, '消える前の 288 レースで合計を残す');
  assert.strictEqual(days[OLD].hit3, 72);
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('  PASS:', name);
      pass++;
    } catch (e) {
      console.log('  FAIL:', name, '\n    ', e.message);
      fail++;
    }
  }
  console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
  process.exit(fail);
})();
