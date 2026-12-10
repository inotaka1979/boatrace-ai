/**
 * 2連単を買っていない時は、成績・日別・検証に 2連単の数を出さない（2026-12-10）
 *
 *   利用者の成績の画面（12/10 12:11）で、券種別の「2連単」の行が「0 (0%)・¥0・¥0・0%」と赤く出ていた。
 *   投資が ¥0 = 設定で 2連単を 0 点（買わない）にしている。買っていない券種の行は、🔥穴と同じく出さない。
 *   - 成績タブの券種別: 2連単を買ったレースが無ければ行を出さない。的中率の分母は 2連単を買ったレースの数。
 *     一部のレースだけ買った日（途中で設定を変えた日）は「対象 N R」を添える
 *   - 日別: 30 日のどの日にも 2連単を買ったレースが無ければ列を出さない。買わなかった日は「—」
 *   - 検証: 2連単を買ったレースが無ければ「2連単的中率」を出さない
 *   - 3連単・合計・TOP は変えない
 *
 *   node scripts/tests/test_exacta_hidden.js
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

function env() {
  const c = makeCtx();
  c.console = QUIET;
  c.localStorage.setItem('boatrace_history_migrated_v21', '1');
  c._formTried = true;
  c.programData = {};
  c.previewData = {};
  c.resultData = {};
  c.oddsData = { odds: [] };
  const els = {};
  c.document.getElementById = (id) =>
    els[id] ||
    (els[id] = {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      style: {},
      parentNode: null,
      classList: { add() {}, remove() {} },
    });
  c._runLazyBackfillOnce = () => {};
  c.renderStatsChart = () => {};
  c._sweepMissingResults = () => {};
  c._els = els;
  return c;
}
// 1 レース分の履歴。ex = 2連単の買い目（[] = 買っていない）
function row(c, rno, ex, o) {
  return Object.assign(
    {
      date: c.todayStr(),
      stadium: SID,
      race: rno,
      trifecta_bets: ['1-2-3', '1-3-2'],
      exacta_bets: ex,
      ana_bets: [],
      raceType: 'middle',
      actual: [1, 2, 3, 4, 5, 6],
      trifecta_hit: true,
      payout3: 1500,
      exacta_hit: ex.indexOf('1-2') >= 0,
      payout2: ex.indexOf('1-2') >= 0 ? 400 : undefined,
    },
    o || {}
  );
}
// 前の日（YYYYMMDD）。日付を固定しない（run_all の「other dates」でも、今日と前の日の 2 日になる）
function dayBefore(c) {
  const d = c.todayStr();
  const ms = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) - 86400000;
  return new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');
}
const label = (d) => d.slice(4, 6) + '/' + d.slice(6);
function save(c, rows) {
  c.localStorage.setItem('boatrace_history', JSON.stringify(rows));
}
// 成績タブの券種別の表の行（券種の名前 → その行の HTML）
function recRows(c) {
  c.renderStats();
  const html = c._els.statRecovery.innerHTML;
  const table = html.split('本日 券種別')[1].split('</table>')[0];
  const out = {};
  for (const m of table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const name = m[1].replace(/<[^>]+>/g, '|').split('|').filter(Boolean)[0];
    out[name] = m[1];
  }
  return out;
}

// ─── 成績タブ
t('成績: 2連単を買っていない日（全レースの 2連単の買い目が空）は、2連単の行を出さない', () => {
  const c = env();
  save(c, [row(c, 1, []), row(c, 2, [], { trifecta_hit: false, payout3: undefined })]);
  const s = c.calcTodayStats();
  assert.strictEqual(s.exa.races, 0);
  assert.strictEqual(s.exa.invest, 0);
  const r = recRows(c);
  assert.ok(!('2連単' in r), '2連単の行が出ている: ' + Object.keys(r));
  assert.ok('3連単' in r && '合計' in r, '3連単・合計の行が無い: ' + Object.keys(r));
  assert.ok(r['3連単'].includes('1 (50%)'), r['3連単']);
  // 合計は 3連単（と🔥穴）だけ: 投資 2R × 2 点 × ¥100 = ¥400、回収 ¥1,500
  assert.ok(r['合計'].includes('¥400') && r['合計'].includes('¥1,500'), r['合計']);
});

t('成績: 全レースで 2連単を買った日は、これまでどおり 2連単の行を出す（「対象 N R」は付けない）', () => {
  const c = env();
  save(c, [row(c, 1, ['1-2', '1-3']), row(c, 2, ['2-1', '2-3'], { trifecta_hit: false, payout3: undefined })]);
  const s = c.calcTodayStats();
  assert.strictEqual(s.exa.races, 2);
  const r = recRows(c);
  assert.ok('2連単' in r, '2連単の行が無い');
  assert.ok(r['2連単'].includes('1 (50%)'), r['2連単']);
  assert.ok(r['2連単'].includes('¥400'), '投資 2R × 2 点 × ¥100: ' + r['2連単']);
  assert.ok(!r['2連単'].includes('対象'), r['2連単']);
});

t('成績: 一部のレースだけ 2連単を買った日は、買ったレースで的中率を出し「対象 N R」を添える', () => {
  const c = env();
  save(c, [row(c, 1, ['1-2']), row(c, 2, []), row(c, 3, []), row(c, 4, ['2-1'])]);
  const s = c.calcTodayStats();
  assert.strictEqual(s.total, 4);
  assert.strictEqual(s.exa.races, 2);
  assert.strictEqual(s.exa.hits, 1);
  const r = recRows(c);
  assert.ok(r['2連単'].includes('1 (50%)'), '分母が買ったレース (2) でない: ' + r['2連単']);
  assert.ok(r['2連単'].includes('対象 2R'), r['2連単']);
});

// ─── 日別
function dailyHtml(c, settings) {
  c.settings = Object.assign({ betCount3: 2 }, settings || {});
  c.renderDailyStats();
  return c._els.dailyTable.innerHTML;
}
const cols = (html) => (html.match(/<th>/g) || []).length;

t('日別: 30 日のどの日も 2連単を買っていなければ、2連単の列を出さない', () => {
  const c = env();
  save(c, [row(c, 1, []), row(c, 2, [], { date: dayBefore(c) })]);
  const d = c.calcDailyStats(JSON.parse(c.localStorage.getItem('boatrace_history')), 2, 0, 30);
  assert.ok(
    d.every((x) => x.races2 === 0 && x.rate2 === 0),
    JSON.stringify(d.map((x) => [x.races2, x.rate2]))
  );
  const html = dailyHtml(c, { betCount2: 0 });
  assert.ok(!html.includes('2連単'), '2連単の列・注記が出ている');
  assert.strictEqual(cols(html), 5, '列の数');
  const trs = html.split('<tbody>')[1].split('</tbody>')[0].split('</tr>').filter((x) => x.includes('<td'));
  assert.strictEqual(trs.length, 2);
  trs.forEach((x) => assert.strictEqual((x.match(/<td/g) || []).length, 5, '行のセルの数が見出しと合わない: ' + x));
  assert.ok(html.includes('記録した買い目の点数'), '投資額の注記');
});

t('日別: 2連単を買った日がある時は列を出し、買わなかった日は「—」', () => {
  const c = env();
  save(c, [row(c, 1, ['1-2']), row(c, 2, [], { date: dayBefore(c) })]);
  const html = dailyHtml(c, { betCount2: 1 });
  assert.strictEqual(cols(html), 6, '列の数');
  assert.ok(html.includes('<th>2連単</th>'));
  const rowsHtml = html.split('<tbody>')[1].split('</tbody>')[0].split('</tr>').filter((x) => x.includes('<td'));
  assert.strictEqual(rowsHtml.length, 2);
  const bought = rowsHtml.find((x) => x.includes('<b>' + label(c.todayStr()) + '</b>'));
  const notBought = rowsHtml.find((x) => x.includes('<b>' + label(dayBefore(c)) + '</b>'));
  assert.ok(bought && bought.includes('<td>1 (100%)</td>'), bought);
  assert.ok(notBought && notBought.includes('<td>—</td>'), notBought);
  assert.ok(!html.includes('2連単を買ったレースの数で割った'), '全レースで買った日だけなら分母の注記は要らない');
});

t('日別: 一部のレースだけ 2連単を買った日は、買ったレースで割り、その旨を注記する', () => {
  const c = env();
  save(c, [row(c, 1, ['1-2']), row(c, 2, []), row(c, 3, ['2-1']), row(c, 4, [])]);
  const d = c.calcDailyStats(JSON.parse(c.localStorage.getItem('boatrace_history')), 2, 1, 30);
  assert.strictEqual(d[0].total, 4);
  assert.strictEqual(d[0].races2, 2);
  assert.strictEqual(d[0].rate2, 50);
  const html = dailyHtml(c, { betCount2: 1 });
  assert.ok(html.includes('<td>1 (50%)</td>'), html);
  assert.ok(html.includes('2連単を買ったレースの数で割った'), '分母の注記が無い');
});

// ─── 検証
async function btHtml(c) {
  for (const [id, v] of [
    ['btPeriod', '0'],
    ['btEvMin', '1.0'],
    ['btKellyFrac', '0.25'],
    ['btBankroll', '10000'],
  ])
    c.document.getElementById(id).value = v;
  c.runBacktest();
  // runBacktest は setTimeout の後で書く（起動時のタイマーが先に動くので、書かれるまで待つ。最大 5 秒）
  for (let i = 0; i < 100 && c._els.btResult.innerHTML.includes('計算中'); i++) await new Promise((r) => setTimeout(r, 50));
  return c._els.btResult.innerHTML;
}

t('検証: 2連単を買ったレースが無ければ「2連単的中率」を出さない', async () => {
  const c = env();
  save(c, [row(c, 1, []), row(c, 2, [])]);
  const r = c.runBacktestEngine(JSON.parse(c.localStorage.getItem('boatrace_history')), { periodDays: 0 });
  assert.strictEqual(r.races2, 0);
  assert.strictEqual(r.hitRate2, 0);
  const html = await btHtml(c);
  assert.ok(html.includes('3連単的中率'), '検証の結果が出ていない');
  assert.ok(!html.includes('2連単的中率'), '2連単的中率が出ている');
});

t('検証: 2連単を買ったレースがあれば、買ったレースで割った的中率を出す（一部だけなら「対象 N R」）', async () => {
  const c = env();
  save(c, [row(c, 1, ['1-2']), row(c, 2, []), row(c, 3, ['2-1'])]);
  const r = c.runBacktestEngine(JSON.parse(c.localStorage.getItem('boatrace_history')), { periodDays: 0 });
  assert.strictEqual(r.samples, 3);
  assert.strictEqual(r.races2, 2);
  assert.strictEqual(r.hitRate2, 0.5);
  let html = await btHtml(c);
  assert.ok(/2連単的中率[\s\S]*?対象 2 R[\s\S]*?50\.0%/.test(html), html);
  save(c, [row(c, 1, ['1-2']), row(c, 2, ['2-1'])]);
  html = await btHtml(c);
  assert.ok(/2連単的中率<\/td><td class="ta-r">50\.0%/.test(html), '全レースで買った時は対象を添えない: ' + html);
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
