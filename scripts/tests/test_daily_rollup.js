/**
 * 日別成績を 30 日分ためる（2026-12-13）
 *
 *   利用者の質問「日別成績が30日となっているのにたまらないのはなぜ？」。予想の記録 (boatrace_history) は、容量のために
 *   古い分を消す（起動時に保存データが 2.5MB を超えたら新しい 500 件・保存の時に 2,000 件・容量があふれたら 1,000 件）。
 *   1 日 150 レースほど記録するので、記録だけでは 4 日ほどしか残らなかった。消す前に、日ごとの合計を
 *   boatrace_daily に足し込み（_rollupDaily）、日別成績は記録と合計を合わせて出す（calcDailyStats）。
 *   - 消す 3 か所（起動時の 500 件・保存の 2,000 件・容量あふれの 1,000 件）で、消す前の全件から足し込む
 *   - 一部がもう消えた日（記録のレース数の方が少ない日）は、前に足し込んだ合計を残す・使う
 *   - 新しい 60 日分を残す。壊れた合計は捨てて作り直す。成績履歴のリセットで合計も消す
 *
 *   node scripts/tests/test_daily_rollup.js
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
const TRI = ['1-2-3', '1-3-2', '1-2-4', '1-4-2', '1-3-4', '1-4-3', '2-1-3', '1-2-5', '1-5-2', '2-1-4'];

// 前の日（YYYYMMDD）。日付を固定しない（run_all の「other dates」でも、今日より前の日になる）
function ymdBefore(c, n) {
  const d = c.todayStr();
  const ms = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) - n * 86400000;
  return new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');
}
// 1 レース分の記録（本物と同じ欄・桁。起動時の容量の判定に効くように大きさも本物に近づける）
function row(date, i, o) {
  const p = [0.5, 0.18, 0.11, 0.09, 0.07, 0.05].map((x, k) => x + ((i * 7 + k) % 10) * 1e-4 + 0.0000123456789);
  const marks = [1, 2, 3, 4, 5, 6].map((b, k) => ({ boat: b, prob: p[k], score: 60.123456789 - k * 3, mark: MARKS[k] }));
  const hit = i % 2 === 0;
  return Object.assign(
    {
      predicted: [1, 2, 3, 4, 5, 6],
      mark_probs: marks.map((m) => ({ boat: m.boat, prob: m.prob })),
      model_v: 7,
      noform: false,
      raw_probs: marks.map((m) => ({ boat: m.boat, prob: m.prob * 0.987654321 })),
      trifecta_bets: TRI.slice(),
      exacta_bets: [],
      ana_bets: [],
      raceType: 'middle',
      pred_snapshot: {
        marks,
        trifecta: TRI.map((cb, k) => ({ combo: cb, prob: 0.0912345678901 - k * 0.003 })),
        exacta: [],
        raceType: 'middle',
        typeCls: 'type-middle',
        typeLabel: '混戦',
        confidence: 57.123456789,
        confStars: 3,
      },
      date,
      stadium: (i % 24) + 1,
      race: (Math.floor(i / 24) % 12) + 1,
      pv: 6,
      backfilled: false,
      late: true,
      actual: [1, 2, 3, 4, 5, 6],
      trifecta_hit: hit,
      exacta_hit: false,
      quinella_hit: false,
      ana_hit: false,
      payout3: hit ? 1230 : undefined,
      res_sig: '1-2-3|1230',
    },
    o || {}
  );
}
// days 日 × perDay レース（古い日から順。どの日も (場, R) は重ならない）
function rowsFor(c, days, perDay) {
  const out = [];
  for (let d = days; d >= 1; d--) {
    const date = ymdBefore(c, d);
    for (let i = 0; i < perDay; i++) out.push(row(date, i));
  }
  return out;
}
const histOf = (c) => JSON.parse(c.localStorage.getItem('boatrace_history') || '[]');
const dailyOf = (c) => (JSON.parse(c.localStorage.getItem('boatrace_daily') || 'null') || {}).days || {};
const countBy = (rows) => rows.reduce((m, r) => ((m[r.date] = (m[r.date] || 0) + 1), m), {});
function ctx(opts) {
  const c = makeCtx(opts);
  c.console = QUIET;
  return c;
}

// ─── 起動時の 500 件への切り詰め
t('起動時: 保存データが 2.5MB を超えて記録を 500 件に減らす時、8 日分の合計を残し、日別は 8 日分出る', () => {
  const probe = ctx();
  const rows = rowsFor(probe, 8, 150);
  const c = ctx({
    localStorage: { boatrace_history: JSON.stringify(rows), boatrace_history_migrated_v21: '1' },
  });
  const h = histOf(c);
  assert.strictEqual(h.length, 500, '記録は 500 件に減る（前からの動き）');
  const days = dailyOf(c);
  assert.strictEqual(Object.keys(days).length, 8, '8 日分の合計: ' + Object.keys(days));
  Object.keys(days).forEach((d) => {
    assert.strictEqual(days[d].total, 150, d);
    assert.strictEqual(days[d].hit3, 75, d);
    assert.strictEqual(days[d].invest, 150 * 10 * 100, d);
    assert.strictEqual(days[d].payout, 75 * 1230, d);
  });
  // 記録に残った日のうち、いちばん古い日は一部だけ（500 = 150 × 3 + 50）
  const left = countBy(h);
  const oldest = Object.keys(left).sort()[0];
  assert.strictEqual(left[oldest], 50);
  const daily = c.calcDailyStats(h, 10, 5, 30, days);
  assert.strictEqual(daily.length, 8, '日別は 8 日分');
  assert.ok(
    daily.every((d) => d.total === 150),
    '一部だけ残った日も、合計の 150 で出す: ' + JSON.stringify(daily.map((d) => [d.date, d.total]))
  );
});

t('起動時: 記録が 2.5MB 以下なら、何も消さず、合計も作らない', () => {
  const probe = ctx();
  const rows = rowsFor(probe, 3, 150);
  const c = ctx({
    localStorage: { boatrace_history: JSON.stringify(rows), boatrace_history_migrated_v21: '1' },
  });
  assert.strictEqual(histOf(c).length, 450);
  assert.strictEqual(c.localStorage.getItem('boatrace_daily'), null);
});

// ─── 保存の時の 2,000 件
t('保存の時: 記録が 2,000 件を超えたら、消す前の全件で合計を残す（一部が消えた日も合計のレース数で出す）', () => {
  const c = ctx();
  c.previewData = {};
  c.programData = {};
  // 7 日 × 288 レース（24 場 × 12 R）の後ろを削って 2,000 件
  const rows = rowsFor(c, 7, 288).slice(0, 2000);
  c.localStorage.setItem('boatrace_history', JSON.stringify(rows));
  const first = rows[0].date;
  const pred = {
    marks: [1, 2, 3, 4, 5, 6].map((b, i) => ({ boat: b, prob: 0.3 - i * 0.04, probRaw: 0.3 - i * 0.04, score: 60 - i, mark: MARKS[i] })),
    trifecta: [{ combo: '1-2-3', prob: 0.1 }],
    exacta: [],
    ana: [],
    raceType: 'middle',
    formOk: true,
  };
  c.savePrediction(c.todayStr(), 5, 7, pred, null);
  const h = histOf(c);
  assert.strictEqual(h.length, 2000, '記録は 2,000 件のまま（いちばん古い 1 件が消える）');
  assert.strictEqual(countBy(h)[first], 287);
  const days = dailyOf(c);
  assert.strictEqual(days[first].total, 288, '消える前の 288 レースで合計を残す');
  const daily = c.calcDailyStats(h, 10, 5, 30, days);
  assert.strictEqual(daily.find((d) => d.date === first).total, 288);
});

// ─── 容量があふれた時の 1,000 件（safeSet）
t('容量があふれた時: 記録を 1,000 件に減らす前の全件で、10 日分の合計を残す', () => {
  const c = ctx();
  const rows = rowsFor(c, 10, 150);
  c.localStorage.setItem('boatrace_history', JSON.stringify(rows));
  const orig = c.localStorage.setItem;
  let thrown = false;
  c.localStorage.setItem = (k, v) => {
    if (k === 'boatrace_test_big' && !thrown) {
      thrown = true;
      const e = new Error('quota');
      e.name = 'QuotaExceededError';
      throw e;
    }
    return orig(k, v);
  };
  assert.strictEqual(c.safeSet('boatrace_test_big', 'x'), true);
  assert.ok(thrown);
  assert.strictEqual(histOf(c).length, 1000);
  const days = dailyOf(c);
  assert.strictEqual(Object.keys(days).length, 10);
  assert.ok(Object.values(days).every((d) => d.total === 150));
});

// ─── 足し込みの決まり
t('足し込み: 一部がもう消えた日は前の合計を残し、レース数が同じか多い日は新しい数で書き直す', () => {
  const c = ctx();
  const d1 = ymdBefore(c, 3),
    d2 = ymdBefore(c, 2);
  c._rollupDaily(rowsFor(c, 3, 150).filter((r) => r.date !== ymdBefore(c, 1)));
  assert.strictEqual(dailyOf(c)[d1].total, 150);
  // d1 は 50 件だけ（一部が消えた）、d2 は全件で的中が 1 つ増えた（結果の訂正）
  const later = rowsFor(c, 3, 150).filter((r) => r.date === d2 || r.date === d1);
  const partial = later.filter((r, i) => r.date !== d1 || i < 50);
  partial.find((r) => r.date === d2 && !r.trifecta_hit).trifecta_hit = true;
  c._rollupDaily(partial);
  const days = dailyOf(c);
  assert.strictEqual(days[d1].total, 150, '一部が消えた日は前の合計のまま');
  assert.strictEqual(days[d2].total, 150);
  assert.strictEqual(days[d2].hit3, 76, 'レース数が同じなら新しい数で書き直す');
});

t('足し込み: 新しい 60 日分だけを残す', () => {
  const c = ctx();
  c._rollupDaily(rowsFor(c, 70, 2));
  const keys = Object.keys(dailyOf(c)).sort();
  assert.strictEqual(keys.length, 60);
  assert.strictEqual(keys[0], ymdBefore(c, 60));
  assert.strictEqual(keys[59], ymdBefore(c, 1));
});

t('足し込み: 壊れた合計は捨てて作り直す（例外で記録を消す処理を止めない）', () => {
  const c = ctx();
  c.localStorage.setItem('boatrace_daily', '{bad json');
  c._rollupDaily(rowsFor(c, 2, 3));
  assert.strictEqual(Object.keys(dailyOf(c)).length, 2);
  c.localStorage.setItem('boatrace_daily', JSON.stringify({ v: 1, days: { x: { total: 'a' } } }));
  c._rollupDaily(rowsFor(c, 1, 3));
  assert.deepStrictEqual(Object.keys(dailyOf(c)), [ymdBefore(c, 1)]);
  assert.doesNotThrow(() => c._rollupDaily(null));
});

t('足し込み: 結果の付いていない行は数えない（日別成績と同じ数え方）', () => {
  const c = ctx();
  const d = ymdBefore(c, 1);
  c._rollupDaily([row(d, 0), row(d, 1, { actual: null }), row(d, 2, { actual: [] })]);
  assert.strictEqual(dailyOf(c)[d].total, 1);
});

// ─── 日別の画面
t('日別の画面: 記録に残る日と、記録が消えた日の合計を合わせて出す（30 日まで）', () => {
  const c = ctx();
  c.settings = { betCount3: 10, betCount2: 0 };
  const els = {};
  c.document.getElementById = (id) =>
    els[id] || (els[id] = { id, innerHTML: '', textContent: '', style: {}, parentNode: null });
  c._loadChartLib = () => new Promise(() => {});
  // 合計だけが残る古い 5 日 + 記録の残る 2 日（うち古い方は一部だけ）
  const stored = {};
  for (let n = 7; n >= 3; n--) stored[ymdBefore(c, n)] = { total: 140, hit3: 70, hit2: 0, races2: 0, anaRaces: 0, anaHits: 0, invest: 140000, payout: 98000 };
  stored[ymdBefore(c, 2)] = { total: 150, hit3: 75, hit2: 0, races2: 0, anaRaces: 0, anaHits: 0, invest: 150000, payout: 92250 };
  c.localStorage.setItem('boatrace_daily', JSON.stringify({ v: 1, days: stored }));
  const rows = rowsFor(c, 2, 150).filter((r, i) => r.date !== ymdBefore(c, 2) || i >= 100);
  c.localStorage.setItem('boatrace_history', JSON.stringify(rows));
  c.renderDailyStats();
  const trs = els.dailyTable.innerHTML.split('<tbody>')[1].split('</tbody>')[0].split('</tr>').filter((x) => x.includes('<td'));
  assert.strictEqual(trs.length, 7, '7 日分: ' + trs.length);
  const lbl = (n) => {
    const d = ymdBefore(c, n);
    return '<b>' + d.slice(4, 6) + '/' + d.slice(6) + '</b>';
  };
  assert.ok(trs.find((x) => x.includes(lbl(2))).includes('<td>150</td>'), '一部だけ残った日は合計の 150');
  assert.ok(trs.find((x) => x.includes(lbl(5))).includes('<td>140</td>'), '記録が消えた日は合計で出す');
  // 140 × 5 日（合計だけの日）+ 150（一部だけ残った日は合計）+ 150（記録の日）= 1,000
  assert.ok(els.dailySummary.innerHTML.includes('>1000<'), '直近 7 日の判定 R に、合計の日も入る: ' + els.dailySummary.innerHTML);
});

// ─── 成績履歴のリセット
t('成績履歴のリセットで、日ごとの合計も消す', () => {
  const c = ctx();
  c.localStorage.setItem('boatrace_history', JSON.stringify(rowsFor(c, 1, 2)));
  c._rollupDaily(rowsFor(c, 1, 2));
  assert.ok(c.localStorage.getItem('boatrace_daily'));
  c.prompt = () => 'DELETE'; // 確認の入力（_confirmDestructive）
  c.clearHistory();
  assert.strictEqual(c.localStorage.getItem('boatrace_daily'), null);
  assert.strictEqual(c.localStorage.getItem('boatrace_history'), null);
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
