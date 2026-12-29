/**
 * 裏ページで選んだ買い方の成績（2026-12-15）
 *
 *   利用者の依頼「成績にも出せますか？」。予想を履歴に残す時に、選んだ買い方の組と金額 (lab_bets) も残し、
 *   結果が出たら判定して (lab_res = {id: [投資, 払戻, 的中]})、成績タブに買い方ごとの的中・投資・回収・回収率を出す。
 *   - 単勝・2連単・2連複・3連単・3連複の払戻で判定する（2連複・3連複は組の順に関係なく当たり）
 *   - 払戻は賭けた金額に比例（100 円あたり × 円 / 100）
 *   - 締切の後は lab_bets を変えない（裏ページで選び直しても、もう締め切ったレースは前の選びのまま）
 *   - 払戻がまだ無い券種の買い方は数えない。届いたら判定し直す
 *   - 成績タブ: 本日の表と、記録が残っている日すべての表。上の券種別・合計には入れない
 *   2026-12-15: 報告「本日裏ページで選んだ買い方が2レースしか反映されていない」
 *   - オッズを使う買い方は、締切の 10 分前より後に取ったオッズがある時だけ組が出る（締切の後に作り直しても残る）
 *   - 締切前の自動保存が、締切 5 分前からのレースのオッズを取りに行く（3連複の買い方なら 3連複も）
 *   - 組が無かった理由（選ぶ前・更新前の記録 / オッズが無い）を成績タブに出す
 *
 *   node scripts/tests/test_lab_results.js
 */
'use strict';

const assert = require('assert');
const { makeCtx } = require('./_vm_harness');

let pass = 0,
  fail = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const QUIET = { log() {}, warn() {}, info() {}, error() {}, debug() {} };
const SID = 3;
const PR = [0.4, 0.2, 0.15, 0.1, 0.1, 0.05];
const MARKS = ['◎', '○', '▲', '△', '×', '×'];

function pred() {
  return {
    marks: [1, 2, 3, 4, 5, 6].map((b, i) => ({ boat: b, prob: PR[i], probRaw: PR[i], score: 60 - i, mark: MARKS[i] })),
    trifecta: [{ combo: '1-2-3', prob: 0.05 }],
    exacta: [{ combo: '1-2', prob: 0.1 }],
    ana: [],
    raceType: 'middle',
    typeCls: 'type-middle',
    typeLabel: '混戦',
    confidence: 50,
    confStars: 3,
    formOk: true,
  };
}
// closedMin: 締切が何分前か（負 = これから）
function env(closedMin) {
  const c = makeCtx();
  c.console = QUIET;
  const day = c.todayStr();
  const iso = day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6, 8);
  const at = new Date(Date.now() - (closedMin == null ? 180 : closedMin) * 60000 + 9 * 3600 * 1000)
    .toISOString()
    .slice(11, 19);
  c.programData = c.indexByStadiumRace(
    {
      programs: [1, 2].map((rno) => ({
        race_date: iso,
        race_stadium_number: SID,
        race_number: rno,
        race_closed_at: iso + ' ' + at,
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
function result(c, rno, order, refund) {
  const places = {};
  order.forEach((b, i) => (places[b] = i + 1));
  const r = {
    race_date: c._iso,
    race_stadium_number: SID,
    race_number: rno,
    race_technique_number: 1,
    boats: [1, 2, 3, 4, 5, 6].map((b) => ({ racer_boat_number: b, racer_place_number: places[b] })),
  };
  if (refund) r.payouts = refund;
  return c.indexResults({ results: [r] })[String(SID)][String(rno)];
}
const FULL = {
  win: [{ combination: '1', amount: 150 }],
  exacta: [{ combination: '1-3', amount: 640 }],
  quinella: [{ combination: '1=3', amount: 420 }],
  trifecta: [{ combination: '1-3-2', amount: 2780 }],
  trio: [{ combination: '1=2=3', amount: 590 }],
};
const pick = (c, ids, budget) =>
  c.localStorage.setItem('boatrace_lab_picks', JSON.stringify({ ids: ids, budget: budget || 0 }));
const hist = (c) => JSON.parse(c.localStorage.getItem('boatrace_history') || '[]');
const plain = (x) => JSON.parse(JSON.stringify(x));
const rowOf = (c, rno) => c._pickHistoryEntry(hist(c), c._day, SID, rno);

t('予想を残す時に、選んだ買い方の組と金額も残す（選んでいなければ残さない）', () => {
  const c = env(-30);
  c.savePrediction(c._day, SID, 1, pred(), null);
  assert.strictEqual(rowOf(c, 1).lab_bets, null, '選んでいない');
  pick(c, ['W_top', 'X_p1', 'Q_p1', 'T_p1', 'R_p1']);
  c.savePrediction(c._day, SID, 1, pred(), null);
  assert.deepStrictEqual(plain(rowOf(c, 1).lab_bets), {
    W_top: { k: 'win', t: [['1', 100]] },
    X_p1: { k: 'ex', t: [['1-2', 100]] },
    Q_p1: { k: 'qu', t: [['1=2', 100]] },
    T_p1: { k: 'tri', t: [['1-2-3', 100]] },
    R_p1: { k: 'trio', t: [['1=2=3', 100]] },
  });
});

t('予算を決めていれば、その金額で残す', () => {
  const c = env(-30);
  pick(c, ['W_top', 'T_p5'], 1000);
  c.savePrediction(c._day, SID, 1, pred(), null);
  const lb = rowOf(c, 1).lab_bets;
  const sum = (b) => b.t.reduce((a, x) => a + x[1], 0);
  assert.strictEqual(sum(lb.W_top) + sum(lb.T_p5), 1000);
  assert.strictEqual(lb.T_p5.t.length, 5);
});

t('結果で判定する: 券種ごとの払戻・2連複と3連複は順に関係なく・払戻は金額に比例', () => {
  const c = env(-30);
  pick(c, ['W_top', 'X_p1', 'Q_p1', 'T_p1', 'R_p1', 'T_p5_a']);
  c.savePrediction(c._day, SID, 1, pred(), null);
  c.savePrediction(c._day, SID, 1, pred(), result(c, 1, [1, 3, 2, 4, 5, 6], FULL));
  const r = plain(rowOf(c, 1).lab_res);
  assert.deepStrictEqual(r.W_top, [100, 150, 1]);
  assert.deepStrictEqual(r.X_p1, [100, 0, 0], '1-2 は外れ');
  assert.deepStrictEqual(r.Q_p1, [100, 0, 0], '1=2 は外れ');
  assert.deepStrictEqual(r.T_p1, [100, 0, 0]);
  assert.deepStrictEqual(r.R_p1, [100, 590, 1], '3連複 1=2=3 は 1-3-2 で当たり');
  // 1000 円を 5 点に 200 円ずつ。1-3-2 に 200 円 → 2780 × 2
  assert.deepStrictEqual(r.T_p5_a, [1000, 5560, 1]);
});

t('払戻がまだ無い券種は数えない。届いたら判定し直す', () => {
  const c = env(-30);
  pick(c, ['W_top', 'R_p1']);
  c.savePrediction(c._day, SID, 1, pred(), null);
  const part = { trifecta: FULL.trifecta, exacta: FULL.exacta };
  c.savePrediction(c._day, SID, 1, pred(), result(c, 1, [1, 3, 2, 4, 5, 6], part));
  assert.deepStrictEqual(plain(rowOf(c, 1).lab_res), {});
  c.savePrediction(c._day, SID, 1, pred(), result(c, 1, [1, 3, 2, 4, 5, 6], FULL));
  assert.deepStrictEqual(Object.keys(plain(rowOf(c, 1).lab_res)).sort(), ['R_p1', 'W_top']);
});

t('締切の後は、選び直しても残した組を変えない', () => {
  const c = env(-30);
  pick(c, ['W_top']);
  c.savePrediction(c._day, SID, 1, pred(), null);
  const c2 = c; // 同じ端末で、締切を過ぎた後に選び直す
  c2.programData[String(SID)]['1'].race_closed_at = c._iso + ' 00:00:01';
  pick(c2, ['T_p1']);
  c2.savePrediction(c._day, SID, 1, pred(), null);
  assert.deepStrictEqual(Object.keys(rowOf(c2, 1).lab_bets), ['W_top']);
});

t('成績タブ: 同じレースで比べた成績（lab_res2）。選びも記録も無ければ出さない', () => {
  const c = env(-30);
  assert.strictEqual(c._labStatsHtml([], c._day), '', '選びも記録も無い');
  pick(c, ['W_top', 'R_p1']);
  const empty = c._labStatsHtml([], c._day);
  assert.ok(/本日はまだ数えたレースがありません/.test(empty), empty);
  const H = [
    { date: c._day, actual: [1, 3, 2], lab_res2: { W_top: [100, 150, 1], R_p1: [100, 590, 1] } },
    { date: c._day, actual: [2, 1, 3], lab_res2: { W_top: [100, 0, 0], R_p1: [0, 0, 0] } }, // 3連複は買わなかった
    { date: '20000101', actual: [1, 2, 3], lab_res2: { W_top: [100, 120, 1] } },
    { date: c._day, actual: null, lab_res2: { W_top: [100, 0, 0] } }, // 結果の無い行は数えない
    { date: c._day, actual: [1, 2, 3], lab_res: { W_top: [100, 9999, 1] } }, // 前の数え方（アプリで取れたオッズ）は数えない
  ];
  const html = c._labStatsHtml(H, c._day);
  assert.ok(/単勝 ◎ 1点/.test(html) && /3連複 確率順 1点/.test(html), '名前で出す');
  assert.ok(/同じレースで比べた成績/.test(html));
  // 本日: どちらも 2R。単勝 2R買い 1 的中 ¥200 → ¥150 = 75%、3連複 1R買い ¥100 → ¥590 = 590%
  assert.ok(
    /2R中 2R買い<\/span><\/td><td>1 \(50%\)<\/td><td>¥200<\/td><td>¥150<\/td><td class="[^"]*">75%/.test(html),
    html
  );
  assert.ok(
    /2R中 1R買い<\/span><\/td><td>1 \(100%\)<\/td><td>¥100<\/td><td>¥590<\/td><td class="[^"]*">590%/.test(html),
    html
  );
  // 回収率の高い順（3連複が先）
  assert.ok(html.indexOf('3連複 確率順 1点') < html.indexOf('単勝 ◎ 1点'));
  // 記録が残っている 2 日分: 単勝 3R ¥300 → ¥270 = 90%
  assert.ok(/記録が残っている 2 日分/.test(html));
  assert.ok(/3R中 3R買い<\/span><\/td><td>2 \(67%\)<\/td><td>¥300<\/td><td>¥270<\/td><td class="[^"]*">90%/.test(html));
});

t('オッズを使う買い方: 締切の 10 分前より後に取ったオッズなら、締切の後に作り直しても組が残る', () => {
  const c = env(20); // 20 分前に締め切った
  pick(c, ['W_fav']);
  const odds = (agoMin) => ({
    stadium: SID,
    race: 1,
    win: { 1: 3.0, 2: 6.0, 3: 8.0, 4: 12.0, 5: 15.0, 6: 30.0 },
    _live_at: Date.now() - agoMin * 60000,
  });
  c.oddsData = { odds: [odds(25)] }; // 締切の 5 分前に取った
  let r = c._labRecordFor(pred(), SID, 1);
  assert.deepStrictEqual(plain(r.bets), { W_fav: { k: 'win', t: [['1', 100]] } });
  assert.strictEqual(r.skip, null);
  c.oddsData = { odds: [odds(35)] }; // 締切の 15 分前 = 古い
  r = c._labRecordFor(pred(), SID, 1);
  assert.strictEqual(r.bets, null);
  assert.deepStrictEqual(plain(r.skip), ['W_fav'], '組を出せなかった買い方を残す');
  // 締切の前は、今から 10 分以内
  const d = env(-30);
  pick(d, ['W_fav']);
  d.oddsData = { odds: [odds(15)] };
  assert.strictEqual(d._labRecordFor(pred(), SID, 1).bets, null);
  d.oddsData = { odds: [odds(3)] };
  assert.ok(d._labRecordFor(pred(), SID, 1).bets.W_fav);
  // 履歴にも lab_skip が残る
  const e = env(-30);
  pick(e, ['W_top', 'W_ev12']);
  e.savePrediction(e._day, SID, 1, pred(), null);
  assert.deepStrictEqual(Object.keys(rowOf(e, 1).lab_bets), ['W_top']);
  assert.deepStrictEqual(plain(rowOf(e, 1).lab_skip), ['W_ev12']);
});

t('締切前の自動保存: オッズを使う買い方を選んでいれば、締切 5 分前からのレースのオッズを取りに行く', async () => {
  const run = async (ids, closeInMin) => {
    const c = env(-closeInMin);
    pick(c, ids);
    const calls = [];
    c._kickOffLiveOddsRefresh = (s, r, full) => calls.push([String(s), String(r), !!full]);
    c.predictRace = () => null;
    c._getAppWorker = () => null;
    c._yieldToMain = () => Promise.resolve();
    await c._autoSavePreClosePredictions();
    return calls;
  };
  assert.deepStrictEqual(await run(['R_ev12'], 3), [
    [String(SID), '1', true],
    [String(SID), '2', true],
  ]);
  assert.deepStrictEqual(await run(['W_ev12'], 3), [
    [String(SID), '1', false],
    [String(SID), '2', false],
  ]);
  assert.deepStrictEqual(await run(['W_top'], 3), [], 'オッズを使わない買い方だけ');
  assert.deepStrictEqual(await run(['W_ev12'], 10), [], '締切まで 5 分より前');
});

t('オッズの取得: 自動保存から頼まれた時は 3連複も取る', async () => {
  const c = env(-3);
  let got = null;
  c._fetchLiveOddsForRace = (s, r, full) => {
    got = full;
    return Promise.resolve(null);
  };
  c._kickOffLiveOddsRefresh(SID, 7, true);
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(got, true);
});

t('成績タブ: 本日、数えなかったレースの理由を出す', () => {
  const c = env(-30);
  pick(c, ['W_top', 'W_ev12']);
  const H = [
    { date: c._day, actual: [1, 2, 3] }, // 更新前の記録
    { date: c._day, actual: [1, 2, 3], lab_m: null }, // 選ぶ前
    { date: c._day, actual: [1, 2, 3], lab_na: 1 }, // サーバーにオッズが無かった
    { date: c._day, actual: [1, 2, 3], lab_m: { m: [] }, lab_cm: 1 }, // まだ組にしていない
    { date: c._day, actual: [1, 2, 3], lab_res2: { W_top: [100, 150, 1], W_ev12: [0, 0, 0] } },
    { date: c._day, actual: null }, // 結果の無いレースは数えない
  ];
  const html = c._labStatsHtml(H, c._day);
  assert.ok(/本日結果の出た 5 レースのうち 1 レースを数えました/.test(html), html);
  assert.ok(/選ぶ前（またはアプリの更新前）に予想を残したレース 2/.test(html));
  assert.ok(/サーバーが締切前のオッズを取れなかったレース 1/.test(html));
  assert.ok(/数える途中のレース 1/.test(html));
  const all = c._labStatsHtml([H[4]], c._day);
  assert.ok(!/数えていないのは/.test(all), '全部数えた時は理由を出さない');
});

// ─── 2026-12-15: 全レースを同じ条件で比べる（サーバーが締切前に控えたオッズで組にする）─────────
const WIN_ODDS = { 1: 3.0, 2: 6.0, 3: 8.0, 4: 12.0, 5: 15.0, 6: 30.0 };
// サーバーの /api/lab-odds の代役。races = {'場-R': 控え}（c は締切の分）。calls に URL を残す
function fakeServer(c, races, opt) {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    if (opt && opt.down) return { ok: false, json: async () => ({}) };
    const ts = new URL(url).searchParams.get('t').split(',').map(Number);
    const docs = {};
    Object.keys(races).forEach((k) => {
      const tk = c._labTickFor(races[k].c);
      if (ts.indexOf(tk) >= 0) (docs[tk] = docs[tk] || { v: 1, r: {} }).r[k] = races[k];
    });
    return { ok: true, json: async () => ({ docs }) };
  };
  return { f, calls };
}

t('同じ条件: 予想を残す時に、予想の印と選び（lab_m）と締切の分（lab_cm）を残す', () => {
  const c = env(-30);
  c.savePrediction(c._day, SID, 1, pred(), null);
  assert.strictEqual(rowOf(c, 1).lab_m, null, '選んでいない');
  pick(c, ['W_top', 'W_ev12'], 1000);
  c.savePrediction(c._day, SID, 1, pred(), null);
  const e = rowOf(c, 1);
  assert.deepStrictEqual(plain(e.lab_m.ids), ['W_top', 'W_ev12']);
  assert.strictEqual(e.lab_m.b, 1000);
  assert.deepStrictEqual(plain(e.lab_m.m[0]), [1, 0.4, null, null, null]);
  const close = c._closedAtMs(c.programData[SID][1].race_closed_at);
  assert.strictEqual(e.lab_cm, Math.round(close / 60000));
});

t('同じ条件: 締切の後、サーバーの控えのオッズで、選んだ買い方を全部組にする。結果で判定する', async () => {
  const c = env(10); // 10 分前に締め切った
  pick(c, ['W_top', 'W_ev12', 'R_p1']);
  c.savePrediction(c._day, SID, 1, pred(), null);
  // オッズはアプリで取れていない（lab_bets に期待値の買い方は無い）
  assert.deepStrictEqual(plain(rowOf(c, 1).lab_skip), ['W_ev12']);
  c.savePrediction(c._day, SID, 1, null, result(c, 1, [1, 3, 2, 4, 5, 6], FULL));
  const cm = rowOf(c, 1).lab_cm;
  assert.ok(rowOf(c, 1).lab_pay, '組にする前は払戻を控える');
  const srv = fakeServer(c, { [SID + '-1']: { c: cm, w: WIN_ODDS } });
  const n = await c._labArchivePass({ force: true, fetch: srv.f });
  assert.strictEqual(n, 1);
  assert.ok(/\/api\/lab-odds\?hd=\d{8}&t=/.test(srv.calls[0]), srv.calls[0]);
  const e = rowOf(c, 1);
  // 単勝◎ = 1 号艇、期待値 1.2 以上 = 確率 × オッズ（1: 0.4×3=1.2 / 2: 0.2×6=1.2 / 3: 0.15×8=1.2 / 4: 0.1×12=1.2 / 5: 0.1×15=1.5 / 6: 0.05×30=1.5）
  assert.deepStrictEqual(plain(e.lab_bets2.W_top), { k: 'win', t: [['1', 100]] });
  assert.ok(e.lab_bets2.W_ev12.t.length > 0, '期待値の買い方にも組がある');
  assert.ok(e.lab_bets2.R_p1, '3連複も（オッズを使わない買い方）');
  assert.strictEqual(e.lab_res2.W_top[1], 150, '単勝 1 の払戻');
  assert.strictEqual(e.lab_res2.R_p1[2], 1, '3連複 1=2=3 が当たり');
  assert.strictEqual(e.lab_m, undefined, '組にしたら印は消す');
  assert.strictEqual(e.lab_pay, undefined);
  // もう一度回しても何もしない
  assert.strictEqual(await c._labArchivePass({ force: true, fetch: srv.f }), 0);
});

t('同じ条件: 組が無い買い方は「買わなかった」（[0, 0, 0]）として、同じレースで数える', async () => {
  const c = env(10);
  pick(c, ['W_top', 'W_ev12']);
  c.savePrediction(c._day, SID, 1, pred(), null);
  const cm = rowOf(c, 1).lab_cm;
  // 期待値が 1.2 に届かないオッズ
  const low = { 1: 1.5, 2: 3.0, 3: 4.0, 4: 6.0, 5: 7.0, 6: 9.0 };
  await c._labArchivePass({ force: true, fetch: fakeServer(c, { [SID + '-1']: { c: cm, w: low } }).f });
  assert.deepStrictEqual(plain(rowOf(c, 1).lab_bets2.W_ev12), { k: 'win', t: [] });
  // 結果が後から来たら、その時に判定する
  c.savePrediction(c._day, SID, 1, null, result(c, 1, [1, 3, 2, 4, 5, 6], FULL));
  assert.deepStrictEqual(plain(rowOf(c, 1).lab_res2), { W_top: [100, 150, 1], W_ev12: [0, 0, 0] });
});

t('同じ条件: サーバーにオッズが無いレース・要る券種が無いレースは数えない（lab_na）', async () => {
  const c = env(20);
  pick(c, ['W_top', 'Q_ev12']);
  c.savePrediction(c._day, SID, 1, pred(), null);
  c.savePrediction(c._day, SID, 2, pred(), null);
  const cm = rowOf(c, 2).lab_cm;
  // 1R は控えに無い、2R は単勝だけ（2連複の期待値の買い方に要る 2連複が無い）
  await c._labArchivePass({ force: true, fetch: fakeServer(c, { [SID + '-2']: { c: cm, w: WIN_ODDS } }).f });
  assert.strictEqual(rowOf(c, 1).lab_na, 1);
  assert.strictEqual(rowOf(c, 2).lab_na, 2);
  assert.strictEqual(rowOf(c, 1).lab_bets2, undefined);
  // サーバーが読めない時は、まだ決めない
  const d = env(20);
  pick(d, ['W_top']);
  d.savePrediction(d._day, SID, 1, pred(), null);
  assert.strictEqual(await d._labArchivePass({ force: true, fetch: fakeServer(d, {}, { down: true }).f }), 0);
  assert.ok(rowOf(d, 1).lab_m, '残したまま');
  // 締切の直後（サーバーが書き終える前）は読みに行かない
  const e = env(1);
  pick(e, ['W_top']);
  e.savePrediction(e._day, SID, 1, pred(), null);
  const srv = fakeServer(e, {});
  assert.strictEqual(await e._labArchivePass({ force: true, fetch: srv.f }), 0);
  assert.strictEqual(srv.calls.length, 0);
});

t('2026-12-20: サーバーの控えは 14 日残る。5 日前のレースも組にする。14 日を過ぎたレースは読みに行かない', async () => {
  const c = env(10);
  pick(c, ['W_top']);
  c.savePrediction(c._day, SID, 1, pred(), null);
  c.savePrediction(c._day, SID, 2, pred(), null);
  const H = hist(c);
  const ymd = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
  const e1 = H.find((h) => String(h.race) === '1');
  const e2 = H.find((h) => String(h.race) === '2');
  e1.lab_cm -= 5 * 1440;
  e1.date = ymd(e1.lab_cm * 60000);
  e2.lab_cm -= 15 * 1440;
  e2.date = ymd(e2.lab_cm * 60000);
  c.safeSet('boatrace_history', H);
  const srv = fakeServer(c, { [SID + '-1']: { c: e1.lab_cm, w: WIN_ODDS }, [SID + '-2']: { c: e2.lab_cm, w: WIN_ODDS } });
  assert.strictEqual(await c._labArchivePass({ force: true, fetch: srv.f }), 1);
  assert.ok(srv.calls.every((u) => u.includes('hd=' + e1.date)), srv.calls.join('\n'));
  const after = hist(c);
  assert.ok(after.find((h) => String(h.race) === '1').lab_bets2, '5 日前');
  assert.ok(after.find((h) => String(h.race) === '2').lab_m, '15 日前は触らない');
});

t('同じ条件: 1 分に 1 回まで（force でなければ）', async () => {
  const c = env(10);
  pick(c, ['W_top']);
  c.savePrediction(c._day, SID, 1, pred(), null);
  const srv = fakeServer(c, {}, { down: true });
  await c._labArchivePass({ fetch: srv.f });
  await c._labArchivePass({ fetch: srv.f });
  assert.strictEqual(srv.calls.length, 1);
});

// 2026-12-29: 終わったレースの詳細は、記録した組（成績が数える組）を出す。前は今の設定とオッズで作り直していた
const chips = (html) => [...html.matchAll(/class="bet-chip">([^<]+)<span[^>]*>¥([\d,]+)</g)].map((m) => [m[1], +m[2].replace(/,/g, '')]);
t('終わったレースの詳細: 成績が数える組と同じ組を出す（選び直しても・オッズが変わっても変わらない）', async () => {
  const c = env(10);
  pick(c, ['W_top', 'W_ev12', 'X_p3', 'T_ev15']);
  c.savePrediction(c._day, SID, 1, pred(), null);
  c.savePrediction(c._day, SID, 1, null, result(c, 1, [1, 3, 2, 4, 5, 6], FULL));
  const cm = rowOf(c, 1).lab_cm;
  await c._labArchivePass({ force: true, fetch: fakeServer(c, { [SID + '-1']: { c: cm, w: WIN_ODDS, t: { '1-2-3': 1.1 } } }).f });
  const e = rowOf(c, 1);
  pick(c, ['R_box4']); // 後で選び直した
  c.oddsData = { updated_at: new Date().toISOString(), odds: [{ stadium: SID, race: 1, win: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 99 } }] };
  const lk = c._findLockedPred(SID, 1, pred());
  const html = c._renderLabPicks(lk, c.getOddsForRace(SID, 1));
  const want = Object.values(e.lab_bets2).flatMap((b) => b.t.map((x) => [b.k === 'win' ? x[0] + '号艇' : x[0], x[1]]));
  assert.ok(want.length > 3);
  assert.deepStrictEqual(chips(html), plain(want));
  assert.ok(html.includes('該当なし'), '組の無い買い方 (T_ev15)');
  const total = Object.values(e.lab_res2).reduce((a, r) => a + r[0], 0);
  assert.ok(html.includes('合計 ¥' + total.toLocaleString()), '成績の投資と同じ');
  assert.ok(!html.includes('4 点') && !html.includes(c.labStrategyLabel('R_box4')), '選び直した買い方は出さない');
});
t('終わったレースの詳細: 控えのオッズの読み込み待ち・取れなかった時は、その旨を出す。記録が無ければ何も出さない', async () => {
  const c = env(10);
  pick(c, ['W_top', 'W_ev12']);
  c.savePrediction(c._day, SID, 1, pred(), null);
  c.savePrediction(c._day, SID, 1, null, result(c, 1, [1, 3, 2, 4, 5, 6], FULL));
  let html = c._renderLabPicks(c._findLockedPred(SID, 1, pred()), null);
  assert.ok(html.includes('読み込むと') && !chips(html).length, html);
  const H = hist(c);
  const h = H.find((x) => String(x.race) === '1');
  delete h.lab_m;
  h.lab_na = 1;
  c.safeSet('boatrace_history', H);
  html = c._renderLabPicks(c._findLockedPred(SID, 1, pred()), null);
  assert.ok(html.includes('成績では数えません') && !chips(html).length, html);
  c.savePrediction(c._day, SID, 2, pred(), null);
  const H2 = hist(c);
  const h2 = H2.find((x) => String(x.race) === '2');
  ['lab_m', 'lab_bets', 'lab_na', 'lab_bets2'].forEach((k) => delete h2[k]);
  c.safeSet('boatrace_history', H2);
  assert.strictEqual(c._renderLabPicks(c._findLockedPred(SID, 2, pred()), null), '');
});
t('これからのレースの詳細は、今までどおり今の選びとオッズの組を出す', () => {
  const c = env(-30);
  pick(c, ['W_top', 'X_p1']);
  const html = c._renderLabPicks(pred(), null);
  assert.ok(html.includes('1号艇') && html.includes('1-2') && html.includes('40.0%'), html);
});

t('成績タブに組み込まれている（券種別の表の下）', () => {
  const fs = require('fs');
  const path = require('path');
  const sp = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'reporting', 'stats_page.js'), 'utf8');
  assert.ok(/recHtml \+= _labStatsHtml\(\);/.test(sp));
  const rest = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'app-rest.js'), 'utf8');
  assert.ok(rest.includes('function _labRecordFor(') && rest.includes('function _labJudge('), 'app-rest.js');
  const st = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'app-rest-stats.js'), 'utf8');
  assert.ok(st.includes('function _labStatsHtml('), 'app-rest-stats.js');
});

console.log('test_lab_results.js');
(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass++;
      console.log('  ✓ ' + name);
    } catch (e) {
      fail++;
      console.log('  ✗ ' + name + '\n    ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e));
    }
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
