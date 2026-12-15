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

t('成績タブ: 買い方ごとの的中・投資・回収・回収率。選びも記録も無ければ出さない', () => {
  const c = env(-30);
  assert.strictEqual(c._labStatsHtml([], c._day), '', '選びも記録も無い');
  pick(c, ['W_top', 'R_p1']);
  const empty = c._labStatsHtml([], c._day);
  assert.ok(/本日はまだ数えたレースがありません/.test(empty), empty);
  const H = [
    { date: c._day, actual: [1, 3, 2], lab_res: { W_top: [100, 150, 1], R_p1: [100, 590, 1] } },
    { date: c._day, actual: [2, 1, 3], lab_res: { W_top: [100, 0, 0], R_p1: [100, 0, 0] } },
    { date: '20000101', actual: [1, 2, 3], lab_res: { W_top: [100, 120, 1] } },
    { date: c._day, actual: null, lab_res: { W_top: [100, 0, 0] } }, // 結果の無い行は数えない
  ];
  const html = c._labStatsHtml(H, c._day);
  assert.ok(/単勝 ◎ 1点/.test(html) && /3連複 確率順 1点/.test(html), '名前で出す');
  // 本日: 単勝 2R 1 的中 ¥200 → ¥150 = 75%、3連複 ¥200 → ¥590 = 295%、合計 ¥400 → ¥740 = 185%
  assert.ok(/1 \(50%\)<\/td><td>¥200<\/td><td>¥150<\/td><td class="[^"]*">75%/.test(html), html);
  assert.ok(/¥590<\/td><td class="[^"]*">295%/.test(html));
  assert.ok(/合計<\/td><td>2<\/td><td>¥400<\/td><td>¥740<\/td><td class="[^"]*">185%/.test(html));
  // 記録が残っている 2 日分: 単勝 3R ¥300 → ¥270 = 90%
  assert.ok(/記録が残っている 2 日分/.test(html));
  assert.ok(/3R<\/span><\/td><td>2 \(67%\)<\/td><td>¥300<\/td><td>¥270<\/td><td class="[^"]*">90%/.test(html));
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

t('成績タブ: 本日、組が無かったレースの理由を出す', () => {
  const c = env(-30);
  pick(c, ['W_top', 'W_ev12']);
  const H = [
    { date: c._day, actual: [1, 2, 3] }, // 更新前の記録（lab_bets が無い）
    { date: c._day, actual: [1, 2, 3], lab_bets: null, lab_skip: null }, // 選ぶ前
    {
      date: c._day,
      actual: [1, 2, 3],
      lab_bets: { W_top: { k: 'win', t: [['1', 100]] } },
      lab_skip: ['W_ev12'],
      lab_res: { W_top: [100, 150, 1] },
    },
    { date: c._day, actual: null }, // 結果の無いレースは数えない
  ];
  const html = c._labStatsHtml(H, c._day);
  assert.ok(/本日結果の出た 3 レースのうち/.test(html), html);
  assert.ok(/選ぶ前（またはアプリの更新前）に予想を残したレース 2/.test(html));
  assert.ok(/期待値・人気の買い方の組を出せなかったレース 1/.test(html));
  const none = c._labStatsHtml([H[2]], c._day).replace(/<[^>]+>/g, '');
  assert.ok(/本日結果の出た 1 レースのうち/.test(none));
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
