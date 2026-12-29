/**
 * 前の日までの行に結果を付ける (_judgePastResults、2026-12-29)
 *
 * resultData は今日の分だけなので、夜の最後のレースの結果が出る前にアプリを閉じると、翌日に開いても判定されず、成績から
 *   抜けたままだった。起動の後と 90 秒ごとの取得で、結果の無い行（7 日前まで）に、保存してある結果
 *   (data/results/日付.json) か Worker の 1 レースずつの結果を付ける。予想・買い目は変えない。
 *
 *   node scripts/tests/test_past_results.js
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
const ymd = (off, dash) => {
  const s = new Date(Date.now() + 9 * 3600000 + off * 86400000).toISOString().slice(0, 10);
  return dash ? s : s.replace(/-/g, '');
};
// data/results の 1 行。order = 着順の艇番
const row = (off, sid, rno, order, extra) =>
  Object.assign(
    {
      race_stadium_number: sid,
      race_number: rno,
      race_date: ymd(off, true),
      race_technique_number: 1,
      boats: order.map((b, i) => ({ racer_boat_number: b, racer_place_number: i + 1, racer_course_number: b })),
      payouts: { trifecta: [{ combination: order.slice(0, 3).join('-'), amount: 1230 }], exacta: [{ combination: order.slice(0, 2).join('-'), amount: 450 }], win: [{ combination: String(order[0]), amount: 120 }] },
    },
    extra
  );
const entry = (off, sid, rno, extra) =>
  Object.assign({ date: ymd(off), stadium: sid, race: rno, predicted: [1, 2, 3, 4, 5, 6], trifecta_bets: ['1-2-3'], exacta_bets: ['1-2'], ana_bets: [] }, extra);

function open(history, files, live) {
  const c = makeCtx();
  c.console = QUIET;
  c._histReady = true;
  c.safeSet('boatrace_history', history);
  const urls = [];
  c.fetch = async (u) => {
    u = String(u);
    urls.push(u);
    const m = /data\/results\/(\d{8})\.json/.exec(u);
    if (m) return files && files[m[1]] ? { ok: true, json: async () => ({ results: files[m[1]] }) } : { ok: false, json: async () => ({}) };
    const q = /\/result-proxy\?jcd=(\d+)&race=(\d+)&hd=(\d{8})$/.exec(u);
    if (q) return { ok: true, json: async () => (live && live[q[3] + '_' + q[1] + '-' + q[2]]) || { pending: true } };
    throw new Error('unexpected ' + u);
  };
  const get = (off, sid, rno) => JSON.parse(JSON.stringify(c.safeParse('boatrace_history', []).find((h) => h.date === ymd(off) && h.stadium === sid && h.race === rno)));
  return { c, urls, get, live: () => urls.filter((u) => u.includes('/result-proxy')), files: () => urls.filter((u) => u.includes('data/results/')) };
}

(async () => {
  await t('昨日の未判定の行に、保存してある結果を付ける（的中と払戻。買い目は変えない）', async () => {
    const a = open([entry(-1, 7, 12), entry(-1, 7, 11)], { [ymd(-1)]: [row(-1, 7, 12, [1, 2, 3, 4, 5, 6]), row(-1, 7, 11, [6, 5, 4, 3, 2, 1])] });
    assert.strictEqual(await a.c._judgePastResults(), 2);
    const h = a.get(-1, 7, 12);
    assert.deepStrictEqual(h.actual, [1, 2, 3, 4, 5, 6]);
    assert.strictEqual(h.trifecta_hit, true);
    assert.strictEqual(h.payout3, 1230);
    assert.strictEqual(h.payout2, 450);
    assert.deepStrictEqual(h.trifecta_bets, ['1-2-3']);
    assert.strictEqual(a.get(-1, 7, 11).trifecta_hit, false);
    assert.strictEqual(a.live().length, 0, 'ファイルにあれば 1 レースずつは取らない');
  });
  await t('ファイルに無い・途中のレースは、Worker からその日の分を取る', async () => {
    const partial = row(-1, 20, 11, [1, 2, 3, 4, 5, 6], { race_technique_number: null, boats: [], payouts: {} });
    const a = open([entry(-1, 20, 11), entry(-1, 20, 12)], { [ymd(-1)]: [partial] }, { [ymd(-1) + '_20-11']: row(-1, 20, 11, [1, 2, 3, 4, 5, 6]), [ymd(-1) + '_20-12']: row(-1, 20, 12, [2, 1, 3, 4, 5, 6]) });
    assert.strictEqual(await a.c._judgePastResults(), 2);
    assert.strictEqual(a.get(-1, 20, 11).trifecta_hit, true);
    assert.deepStrictEqual(a.get(-1, 20, 12).actual, [2, 1, 3, 4, 5, 6]);
    assert.ok(a.live().every((u) => u.endsWith('hd=' + ymd(-1))));
  });
  await t('日付の違う結果は付けない', async () => {
    const a = open([entry(-1, 7, 12)], { [ymd(-1)]: [row(0, 7, 12, [1, 2, 3, 4, 5, 6])] }, { [ymd(-1) + '_7-12']: row(-2, 7, 12, [1, 2, 3, 4, 5, 6]) });
    assert.strictEqual(await a.c._judgePastResults(), 0);
    assert.strictEqual(a.get(-1, 7, 12).actual, undefined);
  });
  await t('今日の行・8 日前の行・判定済みの行は触らない（何も取りに行かない）', async () => {
    const done = entry(-1, 7, 12, { actual: [6, 5, 4, 3, 2, 1], trifecta_hit: false, res_sig: 'x' });
    const a = open([entry(0, 7, 1), entry(-8, 7, 1), done], { [ymd(-1)]: [row(-1, 7, 12, [1, 2, 3, 4, 5, 6])] });
    assert.strictEqual(await a.c._judgePastResults(), 0);
    assert.strictEqual(a.urls.length, 0);
    assert.deepStrictEqual(a.get(-1, 7, 12).actual, [6, 5, 4, 3, 2, 1]);
  });
  await t('7 日前の行には付ける', async () => {
    const a = open([entry(-7, 7, 1)], { [ymd(-7)]: [row(-7, 7, 1, [1, 2, 3, 4, 5, 6])] });
    assert.strictEqual(await a.c._judgePastResults(), 1);
  });
  await t('的中しているのに払戻がまだの行は、払戻を足す', async () => {
    const a = open([entry(-1, 7, 12, { actual: [1, 2, 3, 4, 5, 6], trifecta_hit: true, exacta_hit: true, res_sig: 'x' })], { [ymd(-1)]: [row(-1, 7, 12, [1, 2, 3, 4, 5, 6])] });
    assert.strictEqual(await a.c._judgePastResults(), 1);
    assert.strictEqual(a.get(-1, 7, 12).payout3, 1230);
  });
  await t('中止のレースは、1 レースずつ取りに行かない', async () => {
    const a = open([entry(-1, 7, 12)], { [ymd(-1)]: [row(-1, 7, 12, [], { race_cancelled: true, race_technique_number: null, boats: [], payouts: {} })] });
    assert.strictEqual(await a.c._judgePastResults(), 0);
    assert.strictEqual(a.live().length, 0);
  });
  await t('取りに行くのは 1 回 12 レース・1 日 3 回まで。日付が変わればまた取りに行く', async () => {
    const hist = [];
    for (let r = 1; r <= 12; r++) hist.push(entry(-1, 7, r), entry(-1, 20, r));
    const a = open(hist, {}, {});
    await a.c._judgePastResults();
    assert.strictEqual(a.live().length, 12);
    for (let i = 0; i < 4; i++) await a.c._judgePastResults();
    assert.strictEqual(a.live().length, 36);
    a.c._pastDay = ymd(-1);
    await a.c._judgePastResults();
    assert.strictEqual(a.live().length, 48);
  });
  await t('取っている間に保存された行を消さない', async () => {
    const a = open([entry(-1, 7, 12)], { [ymd(-1)]: [row(-1, 7, 12, [1, 2, 3, 4, 5, 6])] });
    const p = a.c._judgePastResults();
    a.c.safeSet('boatrace_history', a.c.safeParse('boatrace_history', []).concat([entry(0, 9, 1)]));
    await p;
    assert.ok(a.get(0, 9, 1));
    assert.strictEqual(a.get(-1, 7, 12).trifecta_hit, true);
  });
  await t('起動の後の処理から呼ばれる', async () => {
    const a = open([entry(-1, 7, 12)], { [ymd(-1)]: [row(-1, 7, 12, [1, 2, 3, 4, 5, 6])] });
    a.c._backfillDone = false;
    a.c.programData = {};
    a.c.resultData = {};
    await a.c._runLazyBackfillOnce('test');
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(a.get(-1, 7, 12).trifecta_hit, true);
  });

  console.log(`\n合計: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail === 0 ? 0 : 1);
})();
