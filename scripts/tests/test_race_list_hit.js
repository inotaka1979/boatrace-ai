/**
 * レース一覧の「的中 / ×」と成績の 3 連単の的中数をそろえる（2026-12-08）
 *
 *   利用者の報告「複数の場で的中の数と成績で表示されている3連単の的中数が違う」。
 *   成績 (calcTodayStats) は履歴の trifecta_hit（締切前に固定した買い目 trifecta_bets で判定）を数える。
 *   レース一覧は、保存した履歴を探して買い目で判定するはずが、履歴の stadium / race は数（2026-06-29 から）で、
 *   一覧は場を文字列（data-arg-sid）・レース番号を文字列（Object.keys）で === 比較していたため、一度も見つからず、
 *   今の予想（締切の後に計算し直したもの）で判定していた。締切時点の予想を戻す _findLockedPred は
 *   レース詳細の chunk (app-rest-detail) にあり、レース詳細を開くまで読まれない。
 *
 *   node scripts/tests/test_race_list_hit.js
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
const MARKS = ['◎', '○', '▲', '△', '×', '×'];

// 予想（predictRace の形）: 印の順番と 3 連単の買い目
function predOf(order, combos) {
  return {
    marks: order.map((b, i) => ({
      boat: b,
      prob: [0.4, 0.2, 0.15, 0.1, 0.1, 0.05][i],
      probRaw: [0.4, 0.2, 0.15, 0.1, 0.1, 0.05][i],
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
  };
}

// 場 3 の 1R〜3R（締切は過ぎている）。結果: 1R 1-3-2 / 2R 2-1-3 / 3R 4-5-6
//   保存した買い目（締切前）: 1R は 1-3-2 を含まない（外れ）・2R は 2-1-3 を含む（的中）・3R は外れ
//   今の予想（締切の後に計算し直した）: 1R は 1-3-2 を含む・2R は含まない・3R は外れ
const SAVED = { 1: ['1-2-3', '1-2-4'], 2: ['2-1-3', '2-1-4'], 3: ['1-2-3'] };
const LIVE = { 1: ['1-3-2', '1-2-3'], 2: ['2-3-1', '1-2-3'], 3: ['1-2-3'] };
const ACTUAL = { 1: [1, 3, 2, 4, 5, 6], 2: [2, 1, 3, 4, 5, 6], 3: [4, 5, 6, 1, 2, 3] };

function fakeEl(id) {
  return {
    id,
    innerHTML: '',
    textContent: '',
    style: {},
    dataset: {},
    hidden: false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {},
    getAttribute: () => null,
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild() {},
  };
}

function setup(opt) {
  const o = opt || {};
  const c = makeCtx();
  c.console = QUIET;
  const els = {};
  c.document.getElementById = (id) => els[id] || (els[id] = fakeEl(id));
  c.window.scrollTo = () => {};
  c._els = els;
  const day = c.todayStr();
  const iso = day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6, 8);
  const past = new Date(Date.now() - 3 * 3600 * 1000 + 9 * 3600 * 1000).toISOString().slice(11, 19);
  const programs = [1, 2, 3].map((rno) => ({
    race_date: iso,
    race_stadium_number: 3,
    race_number: rno,
    race_closed_at: iso + ' ' + past,
    race_grade_number: 5,
    boats: [1, 2, 3, 4, 5, 6].map((b) => ({ racer_boat_number: b, racer_number: 4000 + b, racer_name: '選手' + b })),
  }));
  c.programData = c.indexByStadiumRace({ programs }, 'programs');
  const results = [1, 2, 3].map((rno) => ({
    race_date: iso,
    race_stadium_number: 3,
    race_number: rno,
    race_technique_number: 1,
    boats: ACTUAL[rno].map((b, i) => ({ racer_boat_number: b, racer_place_number: i + 1, racer_course_number: b })),
  }));
  c.resultData = c.indexResults({ results });
  c.previewData = {};
  c.oddsData = { odds: [] };
  // 締切前に保存した予想（stadium / race は数。savePrediction の形）
  const history = [1, 2, 3].map((rno) => {
    const p = predOf([1, 2, 3, 4, 5, 6], SAVED[rno]);
    const e = {
      date: day,
      stadium: 3,
      race: rno,
      predicted: [1, 2, 3, 4, 5, 6],
      trifecta_bets: SAVED[rno].slice(),
      exacta_bets: SAVED[rno].map((x) => x.split('-').slice(0, 2).join('-')),
      ana_bets: [],
      raceType: 'middle',
      pred_snapshot: {
        marks: p.marks.map((m) => ({ boat: m.boat, prob: m.prob, score: m.score, mark: m.mark })),
        trifecta: p.trifecta,
        exacta: p.exacta,
        raceType: 'middle',
        typeCls: 'type-middle',
        typeLabel: '混戦',
        confidence: 50,
        confStars: 3,
      },
      actual: ACTUAL[rno].slice(),
      backfilled: false,
    };
    const a3 = e.actual.slice(0, 3).join('-');
    e.trifecta_hit = e.trifecta_bets.indexOf(a3) >= 0;
    e.exacta_hit = e.exacta_bets.indexOf(e.actual.slice(0, 2).join('-')) >= 0;
    e.payout3 = e.trifecta_hit ? 1230 : 0;
    return e;
  });
  // 古い一度きりの掃除（v21: 今日の結果付きの履歴を消す）は、本物の端末では済んでいる
  c.localStorage.setItem('boatrace_history_migrated_v21', '1');
  if (o.history !== false) c.localStorage.setItem('boatrace_history', JSON.stringify(o.history || history));
  // 今の予想（締切の後に計算し直した分）
  c.predictRace = (sid, rno) => predOf([1, 2, 3, 4, 5, 6], LIVE[Number(rno)] || ['1-2-3']);
  c.predictRaceProgram = () => null;
  if (o.noLocked) c._findLockedPred = undefined; // レース詳細の chunk がまだ読まれていない
  return c;
}

// 結果の行（的中 / × の行は背景色あり。記録の無い行は背景色なし）
const listRow = (c, rno) => {
  const m = new RegExp(
    '<tr data-action="openRace" data-arg-sid="\\d+" data-arg-rn="' +
      rno +
      '"(?: style="background:[^"]*")?>(<td class="race-result-cell[^"]*">.*?)</tr>'
  ).exec(c._els.racesList.innerHTML);
  return m ? m[1] : null;
};
const hitOf = (c, rno) => {
  const row = listRow(c, rno);
  assert.ok(row, rno + 'R の結果の行が無い');
  return /class="race-result-cell hit">的中</.test(row)
    ? '的中'
    : /class="race-result-cell miss">×</.test(row)
      ? '×'
      : /class="race-result-cell">参考</.test(row)
        ? '参考'
        : /class="race-result-cell">確定</.test(row)
          ? '確定'
          : '?';
};

t('前提: 履歴の stadium / race は数で、成績の 3 連単の的中は 2R だけ', () => {
  const c = setup();
  const s = c.calcTodayStats();
  assert.strictEqual(s.total, 3);
  assert.strictEqual(s.tri.hits, 1);
  assert.strictEqual(s.stadiumStats[3].hit3, 1);
});

t('レース一覧の的中は、保存した買い目で判定する（レース詳細の chunk が読まれる前・場は文字列で開く）', () => {
  const c = setup({ noLocked: true });
  c.openStadium('3');
  assert.deepStrictEqual([hitOf(c, 1), hitOf(c, 2), hitOf(c, 3)], ['×', '的中', '×']);
});

t('レース詳細の chunk が読まれた後・場を数で開いても同じ', () => {
  const c = setup();
  assert.strictEqual(typeof c._findLockedPred, 'function');
  c.openStadium(3);
  assert.deepStrictEqual([hitOf(c, 1), hitOf(c, 2), hitOf(c, 3)], ['×', '的中', '×']);
});

// 一覧の 的中 / × と、成績が数える履歴の trifecta_hit を、レースごとに比べる
function assertListMatchesStats(c, label) {
  const s = c.calcTodayStats();
  const hist = JSON.parse(c.localStorage.getItem('boatrace_history'));
  const byRace = {};
  hist.forEach((e) => {
    if (e.date === c.todayStr() && Number(e.stadium) === 3 && e.actual && e.actual.length) byRace[Number(e.race)] = e;
  });
  [1, 2, 3].forEach((r) => {
    assert.ok(byRace[r], label + ': ' + r + 'R の履歴に結果が無い');
    assert.strictEqual(hitOf(c, r) === '的中', !!byRace[r].trifecta_hit, label + ': ' + r + 'R');
  });
  const n = [1, 2, 3].filter((r) => hitOf(c, r) === '的中').length;
  assert.strictEqual(n, s.stadiumStats[3].hit3, label + ': 場別の的中数');
  assert.strictEqual(n, s.tri.hits, label + ': 全体の的中数');
}

t('一覧の「的中」と、成績の 3 連単の的中が、レースごとに一致する', () => {
  for (const noLocked of [true, false]) {
    const c = setup({ noLocked });
    c.openStadium('3');
    assertListMatchesStats(c, 'noLocked=' + noLocked);
  }
});

t('締切前に保存した予想に、一覧を開いた時に結果が付く場合も、一覧と成績が一致する', () => {
  for (const noLocked of [true, false]) {
    const c = setup({ noLocked });
    // 結果が付く前の履歴（締切前に保存したまま）
    const h = JSON.parse(c.localStorage.getItem('boatrace_history')).map((e) =>
      Object.assign({}, e, { actual: null, trifecta_hit: false, exacta_hit: false, payout3: 0 })
    );
    c.localStorage.setItem('boatrace_history', JSON.stringify(h));
    c.openStadium('3');
    assert.deepStrictEqual([hitOf(c, 1), hitOf(c, 2), hitOf(c, 3)], ['×', '的中', '×'], 'noLocked=' + noLocked);
    assertListMatchesStats(c, 'noLocked=' + noLocked);
  }
});

t('履歴の stadium / race が文字列の古い形でも、保存した買い目で判定する', () => {
  const c = setup({ noLocked: true });
  const h = JSON.parse(c.localStorage.getItem('boatrace_history')).map((e) =>
    Object.assign({}, e, { stadium: String(e.stadium), race: String(e.race) })
  );
  c.localStorage.setItem('boatrace_history', JSON.stringify(h));
  c.openStadium('3');
  assert.deepStrictEqual([hitOf(c, 1), hitOf(c, 2), hitOf(c, 3)], ['×', '的中', '×']);
});

t('履歴に壊れた行 (null) があっても、一覧は出て、保存した買い目で判定する', () => {
  const c = setup({ noLocked: true });
  const h = JSON.parse(c.localStorage.getItem('boatrace_history'));
  c.localStorage.setItem('boatrace_history', JSON.stringify([null].concat(h)));
  c.openStadium('3');
  assert.deepStrictEqual([hitOf(c, 1), hitOf(c, 2), hitOf(c, 3)], ['×', '的中', '×']);
});

t('別の日・別の場の履歴は使わない（今日のその場のその R だけ）', () => {
  const c = setup({ noLocked: true });
  const h = JSON.parse(c.localStorage.getItem('boatrace_history'));
  // 1R: 昨日の同じ場・同じ R に 1-3-2 を含む履歴、今日の別の場の 1R にも 1-3-2 → どちらも使わない
  const y = Object.assign({}, h[0], { date: '20000101', trifecta_bets: ['1-3-2'] });
  const other = Object.assign({}, h[0], { stadium: 4, trifecta_bets: ['1-3-2'] });
  c.localStorage.setItem('boatrace_history', JSON.stringify([y, other].concat(h)));
  c.openStadium('3');
  assert.strictEqual(hitOf(c, 1), '×');
});

t(
  '記録の無いレース（結果の後に初めて開いた）は、結果の後に作った予想として保存し、一覧も成績も 的中 / × で数える（2026-12-10）',
  () => {
    const c = setup({ noLocked: true, history: false });
    c.openStadium('3');
    // 一覧を開いた時に、確定後の予想（backfilled）として保存される。成績の数字にも入れ、その件数を内訳として出す
    const h = JSON.parse(c.localStorage.getItem('boatrace_history') || '[]').filter((e) => e && e.date === c.todayStr());
    assert.strictEqual(h.length, 3);
    assert.ok(h.every((e) => e.backfilled === true));
    const want = [1, 2, 3].map((rno) => (h.find((e) => Number(e.race) === rno).trifecta_hit ? '的中' : '×'));
    assert.deepStrictEqual([hitOf(c, 1), hitOf(c, 2), hitOf(c, 3)], want, '一覧と記録の判定が違う');
    assert.ok(!c._els.racesList.innerHTML.includes('参考'), '「参考」が残っている');
    const hits = want.filter((x) => x === '的中').length;
    const s = c.calcTodayStats();
    assert.strictEqual(s.total, 3);
    assert.strictEqual(s.tri.hits, hits);
    assert.strictEqual(s.stadiumStats[3].hit3, hits, '一覧の的中と成績の 3 連単的中がずれた');
    assert.strictEqual(s.backfilled, 3);
    const a = c.getAccuracy();
    assert.strictEqual(a.total, 3);
    assert.strictEqual(a.trifectaHit, hits);
    assert.strictEqual(a.backfilled, 3);
  }
);

t('集計の読み込みが終わる前（予想を保存しない間）は、一覧に 的中 / × を出さない（成績に数えていない）', () => {
  const c = setup({ noLocked: true, history: false });
  c._formTried = false;
  c.predictRace = (sid, rno) =>
    Object.assign(predOf([1, 2, 3, 4, 5, 6], LIVE[Number(rno)] || ['1-2-3']), { formOk: false });
  c.openStadium('3');
  assert.deepStrictEqual([hitOf(c, 1), hitOf(c, 2), hitOf(c, 3)], ['確定', '確定', '確定']);
  assert.strictEqual(JSON.parse(c.localStorage.getItem('boatrace_history') || '[]').length, 0);
});

console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail);
