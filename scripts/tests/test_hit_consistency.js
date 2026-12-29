/**
 * 的中の判定を、全画面で同じにする（2026-12-08）
 *
 *   利用者の報告「複数の場で的中の数と成績で表示されている3連単の的中数が違う」「修正後も変わっていない」。
 *   点検で、一覧・レース詳細・成績・TOP・日別・検証が、それぞれ別の行・別の結果・別の買い目で判定していた所が
 *   9 つ見つかった（docs/history/2026-12-4.md）。判定を 1 か所 (_raceOutcome / _betsHit / _judgeEntry) にまとめ、
 *   行の選び方も 1 か所 (_pickHistoryEntry) にした。ここでは、その決まりを確かめる。
 *   - 着順は 1〜6 着だけ（上流の 7 以上は失格・欠場などの印）。完走 2 艇なら 3 連単の当たりは無い
 *   - 同着は、入れ替えた組もすべて当たり。払戻は組ごとに combination で引く（[0] ではない）
 *   - 結果が訂正された・払戻が後から届いた時は、記録の判定をやり直す（買い目は変えない）
 *   - 日付の変わり目に残った前の日の結果を、今日の行に混ぜない
 *   - 同じレースの行が 2 つある古いデータでも、全画面で同じ行を使う。壊れた行 (null) で TOP が止まらない
 *   - 結果の後に作った予想 (backfilled) も、成績・TOP・日別・検証の数字に入れる（2026-12-10 の利用者の依頼。件数は内訳で出す）
 *   - 締切の後の🔥穴は、記録した組（今のオッズで選び直さない）
 *
 *   node scripts/tests/test_hit_consistency.js
 */
'use strict';

const assert = require('assert');
const { makeCtx } = require('./_vm_harness');

let pass = 0,
  fail = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const QUIET = { log() {}, warn() {}, info() {}, error() {}, debug() {} };
const MARKS = ['◎', '○', '▲', '△', '×', '×'];
const SID = 3;

function predOf(combos, extra) {
  const pr = [0.4, 0.2, 0.15, 0.1, 0.1, 0.05];
  return Object.assign(
    {
      marks: [1, 2, 3, 4, 5, 6].map((b, i) => ({
        boat: b,
        prob: pr[i],
        probRaw: pr[i],
        score: 60 - i,
        mark: MARKS[i],
      })),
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
function env() {
  const c = makeCtx();
  c.console = QUIET;
  const day = c.todayStr();
  const iso = day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6, 8);
  // 3 時間前に締め切ったレース。0〜3 時に走らせた時に「今日の 21 時台 = これから」にならないよう、今日の 0 時で止める
  const ago = new Date(Date.now() - 3 * 3600 * 1000 + 9 * 3600 * 1000).toISOString();
  const past = ago.slice(0, 10) === iso ? ago.slice(11, 19) : '00:00:00';
  c.programData = c.indexByStadiumRace(
    {
      programs: [1, 2].map((rno) => ({
        race_date: iso,
        race_stadium_number: SID,
        race_number: rno,
        race_closed_at: iso + ' ' + past,
        boats: [1, 2, 3, 4, 5, 6].map((b) => ({ racer_boat_number: b, racer_number: 4000 + b })),
      })),
    },
    'programs'
  );
  c.previewData = {};
  c.resultData = {};
  c.oddsData = { odds: [] };
  c._formTried = true;
  c.localStorage.setItem('boatrace_history_migrated_v21', '1');
  c._day = day;
  c._iso = iso;
  return c;
}
// places: 艇番 → 着順コード（1〜6 は着順、7 以上は失格・欠場などの印、null は無し）
function result(c, rno, places, refund, date) {
  const r = {
    race_date: c._iso,
    race_stadium_number: SID,
    race_number: rno,
    race_technique_number: 1,
    boats: [1, 2, 3, 4, 5, 6].map((b) => ({
      racer_boat_number: b,
      racer_place_number: places[b] == null ? null : places[b],
    })),
  };
  if (refund) r.payouts = refund;
  const out = c.indexResults({ results: [r] })[String(SID)][String(rno)];
  // 取り込みは今日の行だけを通すので、前の日の行（日付が変わった後に残っている分）は、取り込んだ後で日付を変えて作る
  if (date) out.race_date = date;
  return out;
}
const order = (...boats) => {
  const p = {};
  boats.forEach((b, i) => (p[b] = i + 1));
  return p;
};
const hist = (c) => JSON.parse(c.localStorage.getItem('boatrace_history') || '[]');
const plain = (x) => JSON.parse(JSON.stringify(x)); // vm の中で作った物は prototype が違う
const rowOf = (c, rno) => c._pickHistoryEntry(hist(c), c._day, SID, rno);

// ─── 結果から当たりの組を作る
t('当たりの組: 1〜3 着の組。払戻は組ごと', () => {
  const c = env();
  const o = c._raceOutcome(
    result(c, 1, order(1, 3, 2, 4, 5, 6), {
      trifecta: [{ combination: '1-3-2', amount: 2780 }],
      exacta: [{ combination: '1-3', amount: 640 }],
    })
  );
  assert.deepStrictEqual(plain(o.actual), [1, 3, 2, 4, 5, 6]);
  assert.deepStrictEqual(plain(o.tri), { '1-3-2': 2780 });
  assert.deepStrictEqual(plain(o.exa), { '1-3': 640 });
});

t('失格・欠場などの印（7 以上）は着順に入れない（上流の 14・16 の行）', () => {
  const c = env();
  // 上流の実データの形（scripts/tests/fixtures/results_upstream_day.json の 3 場 8R）: 1 号艇 14・6 号艇 16
  const o = c._raceOutcome(result(c, 1, { 1: 14, 2: 2, 3: 3, 4: 4, 5: 1, 6: 16 }));
  assert.deepStrictEqual(plain(o.actual), [5, 2, 3, 4]);
  assert.deepStrictEqual(Object.keys(o.tri), ['5-2-3']);
});

t('完走が 2 艇（3 連単は返還）: 3 連単の当たりは無く、2 連単だけ当たる', () => {
  const c = env();
  const r = result(c, 1, { 1: 1, 3: 2, 2: 7, 4: 14, 5: 15, 6: 16 }, { exacta: [{ combination: '1-3', amount: 500 }] });
  assert.strictEqual(c._resultReady(r), true);
  const o = c._raceOutcome(r);
  assert.deepStrictEqual(plain(o.tri), {});
  assert.deepStrictEqual(plain(o.exa), { '1-3': 500 });
  const e = { trifecta_bets: ['1-3-2'], exacta_bets: ['1-3'], ana_bets: [] };
  c._judgeEntry(e, o);
  assert.strictEqual(e.trifecta_hit, false, '失格の艇（印 7）を 3 着に数えない');
  assert.strictEqual(e.exacta_hit, true);
  assert.strictEqual(e.payout2, 500);
});

t('同着（2 着が 2 艇）: 入れ替えた組もすべて当たり。払戻は当たった組の分（両方買えば和）', () => {
  const c = env();
  const o = c._raceOutcome(
    result(
      c,
      1,
      { 1: 1, 2: 2, 3: 2, 4: 4, 5: 5, 6: 6 },
      {
        trifecta: [
          { combination: '1-2-3', amount: 1200 },
          { combination: '1-3-2', amount: 1500 },
        ],
        exacta: [
          { combination: '1-2', amount: 300 },
          { combination: '1-3', amount: 400 },
        ],
      }
    )
  );
  assert.deepStrictEqual(Object.keys(o.tri).sort(), ['1-2-3', '1-3-2']);
  assert.deepStrictEqual(Object.keys(o.exa).sort(), ['1-2', '1-3']);
  const a = { trifecta_bets: ['1-3-2', '4-5-6'], exacta_bets: ['1-3'], ana_bets: ['1-3-2'] };
  c._judgeEntry(a, o);
  assert.strictEqual(a.trifecta_hit, true, '2 つ目の組だけを買っていても当たり');
  assert.strictEqual(a.payout3, 1500, '払戻は [0] ではなく、当たった組の分');
  assert.strictEqual(a.payout2, 400);
  assert.strictEqual(a.ana_payout, 1500);
  const b = { trifecta_bets: ['1-2-3', '1-3-2'], exacta_bets: [], ana_bets: [] };
  c._judgeEntry(b, o);
  assert.strictEqual(b.payout3, 2700, '両方買えば、両方の払戻');
});

t('払戻が後から届くと、判定の印 (sig) が変わる（判定をやり直す合図）', () => {
  const c = env();
  const a = c._raceOutcome(result(c, 1, order(1, 2, 3, 4, 5, 6)));
  const b = c._raceOutcome(
    result(c, 1, order(1, 2, 3, 4, 5, 6), { trifecta: [{ combination: '1-2-3', amount: 990 }] })
  );
  assert.notStrictEqual(a.sig, b.sig);
  assert.strictEqual(a.tri['1-2-3'], 0);
  assert.strictEqual(b.tri['1-2-3'], 990);
});

// ─── 記録の判定を、今の結果でやり直す（買い目は変えない）
t('結果が訂正されたら、記録の判定をやり直す（savePrediction / updateHistoryWithResults）。買い目は変えない', () => {
  const c = env();
  c.savePrediction(c._day, SID, 1, predOf(['1-3-2', '1-2-4']), null);
  c.savePrediction(c._day, SID, 1, predOf(['9-9-9']), result(c, 1, order(1, 2, 3, 4, 5, 6)));
  let e = rowOf(c, 1);
  assert.deepStrictEqual(e.trifecta_bets, ['1-3-2', '1-2-4'], '結果の後の予想で買い目を変えない');
  assert.strictEqual(e.trifecta_hit, false);
  // 訂正: 1-3-2 → 一覧・詳細と同じく、成績も的中になる
  c.resultData = {
    [SID]: { 1: result(c, 1, order(1, 3, 2, 4, 5, 6), { trifecta: [{ combination: '1-3-2', amount: 2200 }] }) },
  };
  c.updateHistoryWithResults();
  e = rowOf(c, 1);
  assert.strictEqual(e.trifecta_hit, true);
  assert.strictEqual(e.payout3, 2200);
  assert.deepStrictEqual(e.trifecta_bets, ['1-3-2', '1-2-4']);
  // もう一度訂正されて外れになったら、前の払戻を残さない
  c.resultData = {
    [SID]: { 1: result(c, 1, order(2, 1, 3, 4, 5, 6), { trifecta: [{ combination: '2-1-3', amount: 900 }] }) },
  };
  c.updateHistoryWithResults();
  e = rowOf(c, 1);
  assert.strictEqual(e.trifecta_hit, false);
  assert.strictEqual(e.payout3, undefined, '前の払戻が残った');
});

t('判定に使った中身が同じなら、書き直さない', () => {
  const c = env();
  const r = result(c, 1, order(1, 3, 2, 4, 5, 6));
  c.savePrediction(c._day, SID, 1, predOf(['1-3-2']), null);
  c.savePrediction(c._day, SID, 1, predOf(['1-3-2']), r);
  let writes = 0;
  const set = c.localStorage.setItem;
  c.localStorage.setItem = (k, v) => {
    if (k === 'boatrace_history') writes++;
    set(k, v);
  };
  c.savePrediction(c._day, SID, 1, predOf(['1-3-2']), r);
  c.resultData = { [SID]: { 1: r } };
  c.updateHistoryWithResults();
  assert.strictEqual(writes, 0);
});

t('前の日の行は、今日の結果で判定し直さない（結果に日付が無くても）', () => {
  const c = env();
  const y = {
    date: '20000101',
    stadium: SID,
    race: 1,
    trifecta_bets: ['1-2-3'],
    exacta_bets: ['1-2'],
    ana_bets: [],
    actual: [4, 5, 6],
    trifecta_hit: false,
  };
  c.localStorage.setItem('boatrace_history', JSON.stringify([y]));
  const r = result(c, 1, order(1, 2, 3, 4, 5, 6));
  r.race_date = '';
  c.resultData = { [SID]: { 1: r } };
  c.updateHistoryWithResults();
  assert.deepStrictEqual(hist(c)[0], y);
});

t('締切の前は、🔥穴の組だけが変わった時も保存する（締切の時に出ていた組を記録する）', () => {
  const c = env();
  c.programData[SID][1].race_closed_at = c._iso + ' 23:59:59';
  c.savePrediction(c._day, SID, 1, predOf(['1-2-3'], { ana: ['2-1-3'] }), null);
  c.savePrediction(c._day, SID, 1, predOf(['1-2-3'], { ana: ['1-5-6'] }), null);
  assert.deepStrictEqual(rowOf(c, 1).ana_bets, ['1-5-6']);
});

t('日付の違う番組表（日付が変わった直後に残った前の日の分）のレースは、今日の記録にしない', () => {
  const c = env();
  c.programData[SID][1].race_date = '2000-01-01';
  c.savePrediction(c._day, SID, 1, predOf(['1-2-3']), null);
  assert.strictEqual(hist(c).length, 0);
});

t('日付の違う結果（前の日の結果）は、結果が無いのと同じに扱う（結果の後に作った予想の印も付けない）', () => {
  const c = env();
  c.savePrediction(c._day, SID, 1, predOf(['1-2-3']), result(c, 1, order(1, 2, 3, 4, 5, 6), null, '2000-01-01'));
  const e = rowOf(c, 1);
  assert.strictEqual(e.actual, null);
  assert.strictEqual(e.backfilled, false);
});

t('日付が変わった後、前の日の確定・払戻を、今日のまだ走っていないレースに引き継がない (_mergeResultIndex)', () => {
  const c = env();
  const y = result(c, 1, order(1, 2, 3, 4, 5, 6), { trifecta: [{ combination: '1-2-3', amount: 990 }] }, '2000-01-01');
  const todayPending = { race_date: c._iso, race_stadium_number: SID, race_number: 1, isFinished: false };
  const merged = c._mergeResultIndex({ [SID]: { 1: y } }, { [SID]: { 1: todayPending } });
  assert.strictEqual(merged[SID][1].isFinished, false);
  const todayDone = result(c, 1, order(4, 5, 6, 1, 2, 3));
  const m2 = c._mergeResultIndex({ [SID]: { 1: y } }, { [SID]: { 1: todayDone } });
  assert.ok(!((m2[SID][1].refund || {}).trifecta || []).length, '前の日の払戻を混ぜない');
  assert.deepStrictEqual(plain(c._raceOutcome(m2[SID][1]).actual.slice(0, 3)), [4, 5, 6], '今日の結果');
});

t('日付が変わった後、レースごとに取り直した結果に、前の日の払戻を混ぜない (_loadResultLive)', async () => {
  const c = env();
  c.resultData = {
    [SID]: {
      1: result(c, 1, order(1, 2, 3, 4, 5, 6), { trifecta: [{ combination: '1-2-3', amount: 990 }] }, '2000-01-01'),
    },
  };
  const obj = {
    race_date: c._iso,
    race_stadium_number: SID,
    race_number: 1,
    race_technique_number: 1,
    boats: [4, 5, 6, 1, 2, 3].map((b, i) => ({ racer_boat_number: b, racer_place_number: i + 1 })),
  };
  c.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve(obj) });
  c._loadResultLive(SID, 1);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  const r = c.resultData[SID][1];
  assert.strictEqual(r.race_date, c._iso);
  assert.ok(!((r.refund || {}).trifecta || []).length, '前の日の払戻を混ぜない');
});

// ─── 同じレースの行が 2 つ・壊れた行
t('同じレースの行が 2 つある古いデータ: 一覧・詳細・成績・TOP・日別が同じ行で数える', () => {
  const c = env();
  const base = { date: c._day, stadium: SID, race: 1, exacta_bets: ['1-3'], ana_bets: [], raceType: 'middle' };
  const a = Object.assign({}, base, { trifecta_bets: ['1-2-3'], actual: null, trifecta_hit: false });
  const b = Object.assign({}, base, {
    trifecta_bets: ['1-3-2'],
    actual: [1, 3, 2, 4, 5, 6],
    trifecta_hit: true,
    payout3: 2200,
    pred_snapshot: { marks: [{ boat: 1, prob: 0.4, mark: '◎' }], trifecta: [{ combo: '1-3-2', prob: 0.05 }] },
  });
  c.localStorage.setItem('boatrace_history', JSON.stringify([a, b]));
  c.resultData = { [SID]: { 1: result(c, 1, order(1, 3, 2, 4, 5, 6)) } };
  assert.deepStrictEqual(c._pickHistoryEntry(hist(c), c._day, SID, 1).trifecta_bets, ['1-3-2'], '結果の付いた行');
  const j = c._listResultJudge({ h: hist(c), d: c._day }, SID, '1', c.resultData[SID][1]);
  assert.strictEqual(j.hit, true, '一覧');
  assert.deepStrictEqual(
    c._findLockedPred(SID, 1, predOf(['9-9-9'])).trifecta.map((x) => x.combo),
    ['1-3-2'],
    'レース詳細'
  );
  const acc = c.getAccuracy();
  assert.strictEqual(acc.total, 1, 'TOP は重複を数えない');
  assert.strictEqual(acc.trifectaHit, 1);
  assert.strictEqual(c.calcTodayStats().tri.hits, 1, '成績');
  const d = c.calcDailyStats(hist(c), 10, 5, 30);
  assert.strictEqual(d[d.length - 1].total, 1, '日別');
});

t('同じレースの行が 2 つとも判定済みの古いデータ: TOP も成績と同じく 1 行だけ数える（払戻の多い行）', () => {
  const c = env();
  const base = { date: c._day, stadium: SID, race: 1, exacta_bets: ['1-3'], ana_bets: [], raceType: 'middle' };
  const a = Object.assign({}, base, { trifecta_bets: ['1-2-3'], actual: [1, 3, 2, 4, 5, 6], trifecta_hit: false });
  const b = Object.assign({}, base, {
    trifecta_bets: ['1-3-2'],
    actual: [1, 3, 2, 4, 5, 6],
    trifecta_hit: true,
    payout3: 2200,
  });
  c.localStorage.setItem('boatrace_history', JSON.stringify([a, b]));
  const acc = c.getAccuracy();
  assert.strictEqual(acc.total, 1, 'TOP が重複を数えた');
  assert.strictEqual(acc.trifectaHit, 1);
  assert.deepStrictEqual(c._pickHistoryEntry(hist(c), c._day, SID, 1).trifecta_bets, ['1-3-2']);
});

t('壊れた行 (null) を、重複の片付けの前に見ても止まらない (_cleanStaleHistoryToday。backfill の最初に呼ぶ)', () => {
  const c = env();
  c.localStorage.setItem(
    'boatrace_history',
    JSON.stringify([null, { date: c._day, stadium: SID, race: 2, actual: [1, 2, 3] }])
  );
  c.resultData = { [SID]: { 1: result(c, 1, order(1, 2, 3, 4, 5, 6)) } };
  c._cleanStaleHistoryToday();
  assert.ok(hist(c).every((h) => h));
});

t('壊れた行 (null) があっても、TOP・成績・保存・判定が止まらない', () => {
  const c = env();
  c.localStorage.setItem(
    'boatrace_history',
    JSON.stringify([null, { date: c._day, stadium: SID, race: 2, trifecta_bets: [] }])
  );
  c.resultData = { [SID]: { 1: result(c, 1, order(1, 2, 3, 4, 5, 6)) } };
  c.getAccuracy();
  c.calcTodayStats();
  c.savePrediction(c._day, SID, 1, predOf(['1-2-3']), c.resultData[SID][1]);
  assert.strictEqual(rowOf(c, 1).trifecta_hit, true);
  assert.ok(
    hist(c).every((h) => h),
    '壊れた行は捨てる'
  );
});

// 成績タブ: 結果の後に作った予想も数え、その件数を内訳として出す（2026-12-10）
t('成績タブ: 結果の後に作った予想も判定済・的中に入り、「うち、結果が出た後に作った予想 N 件」を出す（無ければ出さない）', () => {
  const c = env();
  const row = (rno, bf, hit) => ({
    date: c._day,
    stadium: SID,
    race: rno,
    trifecta_bets: ['1-2-3'],
    exacta_bets: ['1-2'],
    ana_bets: [],
    raceType: 'middle',
    actual: [1, 2, 3, 4, 5, 6],
    trifecta_hit: hit,
    payout3: hit ? 1000 : 0,
    backfilled: bf,
  });
  const els = {};
  c.document.getElementById = (id) =>
    els[id] || (els[id] = { id, innerHTML: '', textContent: '', style: {}, classList: { add() {}, remove() {} } });
  c._runLazyBackfillOnce = () => {};
  c.renderStatsChart = () => {};
  c._sweepMissingResults = () => {};
  c.resultData = { [SID]: { 1: result(c, 1, { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 }) } };
  c.localStorage.setItem('boatrace_history', JSON.stringify([row(1, false, false), row(2, true, true)]));
  c.renderStats();
  const cards = Array.from(els.statSummary.innerHTML.matchAll(/<div class="stat-num"[^>]*>([^<]*)<\/div>/g)).map((m) => m[1]);
  assert.deepStrictEqual(cards.slice(0, 2), ['2', '1'], '判定済・3連単的中に、結果の後の予想が入っていない: ' + cards);
  assert.strictEqual(els.statLeakageNote.style.display, 'block');
  assert.ok(els.statLeakageNote.textContent.startsWith('うち、結果が出た後に作った予想 1 件'), els.statLeakageNote.textContent);
  assert.ok(!/入れていません|実際より良く/.test(els.statLeakageNote.textContent), els.statLeakageNote.textContent);
  c.localStorage.setItem('boatrace_history', JSON.stringify([row(1, false, false), row(2, false, true)]));
  c.renderStats();
  assert.strictEqual(els.statLeakageNote.style.display, 'none', '結果の後の予想が無い日は出さない');
});

// ─── 結果の後に作った予想 (backfilled) も数える（2026-12-10。利用者の依頼「結果後の予想も成績に反映して」）
t('結果の後に作った予想も、成績・TOP・日別・検証の数字に入れる（その件数は内訳として出す）', () => {
  const c = env();
  const row = (rno, bf, hit) => ({
    date: c._day,
    stadium: SID,
    race: rno,
    trifecta_bets: ['1-2-3'],
    exacta_bets: ['1-2'],
    ana_bets: [],
    raceType: 'middle',
    actual: [1, 2, 3, 4, 5, 6],
    trifecta_hit: hit,
    payout3: hit ? 1000 : 0,
    backfilled: bf,
  });
  c.localStorage.setItem('boatrace_history', JSON.stringify([row(1, false, false), row(2, true, true)]));
  const s = c.calcTodayStats();
  assert.strictEqual(s.total, 2);
  assert.strictEqual(s.tri.hits, 1);
  assert.strictEqual(s.tri.payout, 1000);
  assert.strictEqual(s.backfilled, 1, '内訳: うち結果の後の予想');
  const a = c.getAccuracy();
  assert.strictEqual(a.total, 2);
  assert.strictEqual(a.trifectaHit, 1);
  assert.strictEqual(a.backfilled, 1);
  const d = c.calcDailyStats(hist(c), 10, 5, 30);
  assert.strictEqual(d[d.length - 1].total, 2);
  assert.strictEqual(d[d.length - 1].hit3, 1);
  const bt = c.runBacktestEngine(hist(c), { periodDays: 0 });
  assert.strictEqual(bt.samples, 2, '検証');
  assert.strictEqual(bt.hitRate3, 0.5);
  // 確率の校正には今も使わない（結果が少し混ざるため）
  const forCalib = (bf) => [Object.assign(row(3, bf, false), { raw_probs: [], model_v: c.MODEL_VERSION })];
  assert.strictEqual(c._plattEligibleCount(forCalib(true)), 0, '結果の後の予想を校正に使った');
  assert.strictEqual(c._plattEligibleCount(forCalib(false)), 1);
});

// ─── レース詳細の🔥穴・買い目は、記録した組
t('レース詳細: 確定したレースの🔥穴は記録した組（今の予想の組ではない）。snapshot の無い旧い行も、記録の買い目', () => {
  const c = env();
  const e = {
    date: c._day,
    stadium: SID,
    race: 1,
    predicted: [1, 2, 3, 4, 5, 6],
    trifecta_bets: ['1-3-2'],
    exacta_bets: ['1-3'],
    ana_bets: ['4-5-6'],
    raceType: 'middle',
    actual: [4, 5, 6, 1, 2, 3],
  };
  c.localStorage.setItem('boatrace_history', JSON.stringify([e]));
  const lp = c._findLockedPred(SID, 1, predOf(['9-9-9'], { ana: ['6-5-4'] }));
  assert.deepStrictEqual(lp.ana, ['4-5-6']);
  assert.deepStrictEqual(
    lp.trifecta.map((x) => x.combo),
    ['1-3-2']
  );
  assert.strictEqual(lp.backfilled, false);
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
