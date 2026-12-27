/**
 * 裏ページの「最近」の表を 1 日ずつ足す道具（scripts/lab_recent.mjs。2026-12-24）
 *
 *   - 足した日は計算し直さない / 重みの当てはめに使った日は数えない / 結果がそろわない日は待つ・理由を残す
 *   - オッズの控え: 締切より後に取ったものは使わない・5 券種そろったレースだけ・読めない日はやり直す・一部だけで数えない
 *   - 表の数: 1 レースずつ数えた答えと同じ（買い目はアプリの labPicks。bet_compare.py との一致は test_lab_picks.js）
 *   - 集計 (form) は、その日の前の日までのもの
 *   - workflow: 1 日 1 回の行・先頭から始める・裏ページのデータだけを commit
 *
 *   node scripts/tests/test_lab_recent.mjs
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const FU = require('../form_update.js');
const { makeCtx, formByClass } = require('./_vm_harness.js');
const L = await import('../lab_recent.mjs');
const worker = await import('../../cloudflare-worker/lab_odds.js');

let pass = 0,
  fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log('  PASS:', name);
    pass++;
  } catch (e) {
    console.log('  FAIL:', name, '\n    ', e && e.stack);
    fail++;
  }
}

const ctx = L.loadLabPicks();
const S = L.strategiesOf(ctx);
const NOW = Date.parse('2026-12-10T03:00:00Z'); // JST 12/10 12:00

// 作り物の 1 レース。強い順に 1・2・3・4・5・6 号艇
const COMBOS = [];
for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) for (let c = 1; c <= 6; c++) if (a !== b && b !== c && a !== c) COMBOS.push([a, b, c]);
const W = [0, 8, 4, 2, 1, 0.6, 0.4];
const dist = Object.fromEntries(
  COMBOS.map(([a, b, c]) => {
    const T = W.reduce((x, y) => x + y, 0);
    return [a + '-' + b + '-' + c, (W[a] / T) * (W[b] / (T - W[a])) * (W[c] / (T - W[a] - W[b]))];
  })
);
const PAY = {
  win: [{ combination: '1', payout: 150 }],
  exacta: [{ combination: '1-2', payout: 400 }],
  quinella: [{ combination: '1=2', payout: 300 }],
  trifecta: [{ combination: '1-2-3', payout: 900 }],
  trio: [{ combination: '1=2=3', payout: 250 }],
};
const raceRow = (d, s, r) => ({ d, s, r, t: 'honmei', dist, win: L.winnersOf({ payouts: PAY }) });
const kvRace = (c) => {
  const o = { c, w: {}, x: {}, q: {}, t: {}, r: {} };
  for (const [a, b, d] of COMBOS) {
    o.t[a + '-' + b + '-' + d] = 50;
    o.x[a + '-' + b] = 20;
    if (a < b) o.q[a + '-' + b] = 10;
    if (a < b && b < d) o.r[a + '-' + b + '-' + d] = 10;
    o.w[a] = 3;
  }
  return o;
};
const fullDay = (n = 10, res = n) => ({
  programs: Array.from({ length: n }, (_, i) => ({ race_stadium_number: 1, race_number: i + 1 })),
  results: Array.from({ length: res }, (_, i) => ({ race_stadium_number: 1, race_number: i + 1, boats: [{ racer_place_number: 1 }] })),
  previews: Array.from({ length: n }, (_, i) => ({
    race_stadium_number: 1, race_number: i + 1, boats: [1, 2, 3, 4, 5, 6].map(() => ({ racer_exhibition_time: 6.8 })),
  })),
});
const deps = (o) => ({
  ctx, now: NOW, trained: '20261129',
  getDay: () => fullDay(), getForm: () => ({}), warmOf: () => [],
  getOdds: () => ({ os: 'none', races: {} }),
  predict: ({ ymd }) => [raceRow(ymd, 1, 1), raceRow(ymd, 1, 2)],
  ...o,
});
const sum = (tb, id) => {
  const j = tb.strategies.findIndex((s) => s.id === id);
  return tb.rows.reduce((a, r) => a.map((v, i) => v + r[3][j][i]), tb.rows[0][3][j].map(() => 0));
};

console.log('[読み方]');
await t('trainedTo: 配っている重みの先頭から、当てはめの終わりの日を読む。読めなければ止まる', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/analysis/l2_weights.js'), 'utf8');
  assert.ok(/^20\d{6}$/.test(L.trainedTo(src)));
  assert.strictEqual(L.trainedTo('// 当てはめ: 20180101〜20270131（展示あり'), '20270131');
  assert.throws(() => L.trainedTo("'use strict'"));
});
await t('winnersOf: 同着は全部、2連複・3連複は小さい順、壊れた行は飛ばす', () => {
  const w = L.winnersOf({ payouts: {
    win: [{ combination: '1', amount: 120 }], exacta: [{ combination: '2-1', payout: 500 }, { combination: '3-1', payout: 700 }],
    quinella: [{ combination: '2=1', payout: 300 }], trifecta: [{ combination: 'x', payout: 1 }], trio: [{ combination: '3=1=2', payout: 400 }] } });
  assert.deepStrictEqual(w, { win: { 1: 120 }, ex: { '2-1': 500, '3-1': 700 }, qu: { '1-2': 300 }, tri: {}, trio: { '1-2-3': 400 } });
});
await t('ticksOfDay: Worker が控えを取る回と同じ分で、朝 8 時台〜夜の締切を全部含む', () => {
  const ticks = new Set(L.ticksOfDay('20261223'));
  for (let h = 8 * 60 + 10; h <= 21 * 60 + 30; h++) {
    const close = Date.UTC(2026, 11, 23) / 60000 - 540 + h;
    assert.ok(ticks.has(worker.labTickFor(close)), h);
    assert.strictEqual(L.tickFor(close), worker.labTickFor(close));
  }
  assert.strictEqual(L.ODDS_KEEP_DAYS, worker.LAB_ODDS_TTL_SEC / 86400);
});
await t('控え: 締切の後に取り終えた分は使わない。5 券種そろわなければ null', () => {
  const r = L.racesOfDocs({ 102: { at: 104 * 60000, r: { '1-1': kvRace(105), '1-2': kvRace(103), '1-3': kvRace(101) } } });
  assert.deepStrictEqual(Object.keys(r), ['1-1']);
  assert.ok(L.oddsOf(kvRace(1)));
  for (const k of ['w', 'x', 'q', 't', 'r']) {
    const x = kvRace(1);
    delete x[k];
    assert.strictEqual(L.oddsOf(x), null, k);
  }
  const five = kvRace(1);
  delete five.w[6]; // 単勝が 1 艇でも無ければ使わない
  assert.strictEqual(L.oddsOf(five), null);
  assert.strictEqual(L.oddsOf(undefined), null);
});
await t('missReason: 数えられなかったレースの理由（Worker が残した理由 / 文書が無い / 行が無い / 締切の後 / 数が足りない / 前の形）', () => {
  const s = [4, 0];
  const few = { ...kvRace(105), t: { '1-2-3': 5 } };
  const docs = {
    102: {
      at: 104 * 60000, s,
      r: { '1-1': few, '1-3': kvRace(103), '1-5': { c: 105, w: {} } },
      m: { '1-2': { w: 'to', x: 'to', q: 'to', t: 'h403', r: 'to' }, '1-5': { t: 'none' } },
    },
    112: { at: 113 * 60000, r: { '2-1': { ...few, c: 115 } } }, // 理由を残す前の文書
  };
  assert.strictEqual(L.missReason(docs, '1-2', 105), 'h403+to');
  assert.strictEqual(L.missReason(docs, '1-5', 105), 'none');
  assert.strictEqual(L.missReason(docs, '1-1', 105), 'few');
  assert.strictEqual(L.missReason(docs, '1-3', 103), 'after');
  assert.strictEqual(L.missReason(docs, '1-9', 105), 'norow');
  assert.strictEqual(L.missReason(docs, '1-9', 110), 'nodoc');
  assert.strictEqual(L.missReason(docs, '1-9', NaN), 'nodoc');
  assert.strictEqual(L.missReason(docs, '2-1', 115), 'old');
  assert.strictEqual(L.missReason(docs, '2-2', 115), 'old');
  assert.strictEqual(L.closeMinOf({ race_closed_at: '2026-12-24 15:21:00' }), Date.UTC(2026, 11, 24, 6, 21) / 60000);
  assert.ok(Number.isNaN(L.closeMinOf({})));
});
await t('fetchOdds: 1 回でも読めなければ error（一部だけで数えない）。空なら none', async () => {
  let n = 0;
  const some = async () => (++n <= 2 ? { ok: true, json: async () => ({ docs: { 102: { r: { '1-1': kvRace(105) } } } }) } : { ok: false });
  assert.deepStrictEqual(await L.fetchOdds('20261223', some), { os: 'error', races: {} });
  assert.strictEqual((await L.fetchOdds('20261223', async () => ({ ok: true, json: async () => ({ docs: {} }) }))).os, 'none');
  const urls = [];
  const ok = await L.fetchOdds('20261223', async (u) => (urls.push(u), { ok: true, json: async () => ({ docs: { 102: { r: { '1-1': kvRace(105) } } } }) }));
  assert.strictEqual(ok.os, 'ok');
  urls.forEach((u) => assert.ok(u.split('t=')[1].split(',').length <= worker.LAB_ODDS_MAX_KEYS));
});

console.log('[1 日ずつ足す]');
await t('全部のレースを足す。最近の表にオッズを使う買い方は無い。2 度流しても増えない', async () => {
  const st = L.newState(S);
  const r = await L.update(st, deps());
  assert.strictEqual(r.added.length, 9); // 12/1〜12/9（今日 12/10 は足さない）
  assert.strictEqual(st.all.races, 18);
  assert.strictEqual(st.pre.races, 0);
  assert.ok(st.all.strategies.every((s) => !s.odds) && st.all.strategies.length === S.filter((s) => !s.odds).length);
  assert.deepStrictEqual(sum(st.all, 'W_top'), [18, 18, 18, 2700, 40.5]);
  assert.deepStrictEqual(sum(st.all, 'X_p5'), [18, 90, 18, 7200, 288]);
  assert.strictEqual(sum(st.all, 'W_top2_a')[1], 180); // 1000 円 = 10 口
  const before = JSON.stringify(st);
  const again = await L.update(st, deps({ predict: () => assert.fail('計算し直した') }));
  assert.strictEqual(again.added.length, 0);
  assert.strictEqual(JSON.stringify(st), before);
});
await t('重みの当てはめに使った日は数えない。先に足した日は残る', async () => {
  const st = L.newState(S);
  await L.update(st, deps({ now: Date.parse('2026-12-04T03:00:00Z') })); // 12/1〜3
  await L.update(st, deps({ trained: '20261205' })); // 新しい重みは 12/5 まで使っている
  assert.deepStrictEqual(st.days.map((x) => x.skip || 'ok'), ['ok', 'ok', 'ok', 'fit', 'fit', 'ok', 'ok', 'ok', 'ok']);
  assert.strictEqual(st.all.races, 14);
});
await t('結果がそろわない日は待って理由を残し、そろったら足す。5 日目には、ある分で足す。後ろの日は止めない', async () => {
  const st = L.newState(S);
  const half = (d) => (d === '20261208' || d === '20261203' ? fullDay(10, 5) : fullDay());
  await L.update(st, deps({ getDay: half }));
  assert.deepStrictEqual(st.pending, [{ d: '20261208', why: 'results' }]);
  assert.ok(st.days.some((x) => x.d === '20261209') && st.days.some((x) => x.d === '20261203' && x.n === 2));
  await L.update(st, deps());
  assert.deepStrictEqual(st.pending, []);
  assert.deepStrictEqual(st.days.map((x) => x.d), [...st.days.map((x) => x.d)].sort());
});
await t('中止のレースは、そろったかの判定から外す。印の無い、着順の無いレースは「まだ」と見て待つ', async () => {
  const next = (o) => deps({ now: Date.parse('2026-12-02T03:00:00Z'), ...o }); // 12/1 の翌日
  const cancel = (day, from) => {
    day.results = day.results.slice(0, from);
    for (let r = from + 1; r <= day.programs.length; r++) day.results.push({ race_stadium_number: 1, race_number: r, boats: [], race_cancelled: true });
    day.previews = day.previews.slice(0, from);
    return day;
  };
  const run = async (day) => {
    const st = L.newState(S);
    await L.update(st, next({ getDay: () => day }));
    return st;
  };
  let st = await run(cancel(fullDay(12), 4)); // 5R から打ち切り
  assert.deepStrictEqual([st.days[0].np, st.days[0].nc, st.pending], [4, 8, []]);
  st = await run(cancel(fullDay(12), 11)); // 1 レースだけ
  assert.deepStrictEqual([st.days[0].np, st.days[0].nc], [11, 1]);
  st = await run(cancel(fullDay(12), 0)); // 全部中止: 待たずに「数えない」
  assert.deepStrictEqual([st.days[0].skip, st.pending], ['nodata', []]);
  st = await run(fullDay(12, 4)); // 結果の行が無いだけ
  assert.deepStrictEqual([st.days, st.pending], [[], [{ d: '20261201', why: 'results' }]]);
  const half = cancel(fullDay(12), 8); // 中止 4・まだ 4
  half.results = half.results.filter((r) => r.race_number <= 4 || r.race_cancelled);
  st = await run(half);
  assert.deepStrictEqual(st.pending, [{ d: '20261201', why: 'results' }]);
  st = await run(fullDay(12));
  assert.ok(!('nc' in st.days[0]), '中止の無い日には付けない');
});
await t('出走表・集計が無い日: 待って、過ぎたら「数えない」と残す（落ちない）', async () => {
  const st = L.newState(S);
  await L.update(st, deps({ getDay: (d) => (d === '20261202' ? null : fullDay()), getForm: (d) => (d === '20261203' || d === '20261209' ? null : {}) }));
  assert.strictEqual(st.days.find((x) => x.d === '20261202').skip, 'nodata');
  assert.strictEqual(st.days.find((x) => x.d === '20261203').skip, 'form');
  assert.deepStrictEqual(st.pending, [{ d: '20261209', why: 'form' }]);
});
await t('締切前オッズ: 控えのあるレースだけ、全部の買い方を同じレースで。読めない日は後でやり直し、最近の表は増やさない', async () => {
  const st = L.newState(S);
  const races = { '1-1': kvRace(1) }; // 2 レースのうち 1 レースだけ
  await L.update(st, deps({ getOdds: (d) => (d === '20261209' ? { os: 'error', races: {} } : { os: 'ok', races }) }));
  assert.strictEqual(st.pre.races, 8);
  assert.strictEqual(st.pre.strategies.length, S.length);
  assert.strictEqual(sum(st.pre, 'W_top')[0], 8);
  assert.strictEqual(sum(st.pre, 'W_fav')[0], 8);
  assert.strictEqual(sum(st.pre, 'T_ev12').length, 7);
  assert.strictEqual(st.days[8].os, 'error');
  const r = await L.update(st, deps({ getOdds: () => ({ os: 'ok', races }) }));
  assert.deepStrictEqual(r.odds, ['20261209']);
  assert.strictEqual(st.pre.races, 9);
  assert.strictEqual(st.all.races, 18);
  assert.deepStrictEqual([st.days[8].os, st.days[8].o], ['ok', 1]);
});
await t('締切前オッズを数えられなかったレースの、理由ごとの数を残す（全部数えられた日・読めない日には無い）', async () => {
  const st = L.newState(S);
  const day = fullDay();
  day.programs.forEach((p) => (p.race_closed_at = '2026-12-09 12:05:00'));
  const c = L.closeMinOf(day.programs[0]);
  const doc = { at: 1, s: [8, 0], r: { '1-1': kvRace(c) }, m: { '1-2': { t: 'to' } } };
  const odds = {
    20261207: { os: 'ok', races: { '1-1': kvRace(1), '1-2': kvRace(1) }, docs: {} },
    20261208: { os: 'ok', races: { '1-1': kvRace(1) }, docs: {} },
    20261209: { os: 'ok', races: { '1-1': kvRace(1) }, docs: { [L.tickFor(c)]: doc } },
  };
  await L.update(st, deps({ getDay: () => day, getOdds: (d) => odds[d] || { os: 'error', races: {} } }));
  const mi = Object.fromEntries(st.days.map((x) => [x.d, x.mi]));
  assert.strictEqual(mi['20261206'], undefined);
  assert.strictEqual(mi['20261207'], undefined);
  assert.deepStrictEqual(mi['20261208'], { nodoc: 1 });
  assert.deepStrictEqual(mi['20261209'], { to: 1 });
});
await t('控えの消えた日は取りに行かない（old）', async () => {
  const st = L.newState(S);
  const asked = [];
  await L.update(st, deps({ now: Date.parse('2026-12-20T03:00:00Z'), getOdds: (d) => (asked.push(d), { os: 'none', races: {} }) }));
  assert.strictEqual(asked[0], '20261207');
  assert.strictEqual(st.days[0].os, 'old');
});
await t('月が増えても、行の月の番号がずれない', () => {
  const tb = { strategies: S.filter((s) => !s.odds), races: 0, months: [], rows: [] };
  const bets = L.betsOf(ctx, tb.strategies, dist, null);
  ['20270105', '20261231', '20270106'].forEach((d) => L.addRace(tb, raceRow(d, 3, 1), bets, L.winnersOf({ payouts: PAY })));
  assert.deepStrictEqual(tb.months, ['202612', '202701']);
  assert.deepStrictEqual(tb.rows.map((r) => [r[1], r[3][0][0]]).sort(), [[0, 1], [1, 2]]);
});
await t('買い方の一覧が変わったら、混ぜずに止まる', async () => {
  const st = L.newState(S);
  st.pre.strategies = st.pre.strategies.slice(1);
  await assert.rejects(() => L.update(st, deps()));
});

console.log('[集計と予想]');
await t('formFor: 前の日までの集計だけを返す。1 日先まで進んでいれば戻す', () => {
  const st = FU.formNew();
  const day = (n) => [1, 2, 3, 4, 5, 6].map((b) => ({ racer_boat_number: b, racer_number: 4000 + b, racer_course_number: b, racer_place_number: ((b + n) % 6) + 1, racer_start_timing: 0.15 }));
  const add = (ymd, n) => FU.formApplyDayOpen(st, ymd, [{ race_stadium_number: 1, race_number: 1, boats: day(n) }], [], [{ race_stadium_number: 1, race_number: 1, boats: day(n) }]);
  add('20261201', 0);
  const one = JSON.stringify(st.r);
  assert.strictEqual(L.formFor('20261202', JSON.parse(JSON.stringify(st))).asof, '20261201');
  add('20261202', 2);
  const back = L.formFor('20261202', JSON.parse(JSON.stringify(st)));
  assert.strictEqual(back.asof, '20261201');
  assert.strictEqual(JSON.stringify(back.r), one);
  assert.strictEqual(L.formFor('20261205', JSON.parse(JSON.stringify(st))), null);
  assert.strictEqual(L.formFor('20261205', null), null);
});
await t('predictDay: アプリの実物で予想し、6 艇・払戻のそろったレースだけを返す', () => {
  const app = makeCtx();
  const boats = [1, 2, 3, 4, 5, 6].map((b) => ({
    racer_boat_number: b, racer_number: 4000 + b, racer_class_number: 1 + (b % 4), racer_national_top_1_percent: 5,
    racer_local_top_1_percent: 5, racer_average_start_timing: 0.16, racer_assigned_motor_number: b, racer_assigned_motor_top_2_percent: 33,
  }));
  const row = (r, extra) => ({ race_stadium_number: 1, race_number: r, race_date: '2026-12-05', race_closed_at: '2026-12-05 10:00:00', ...extra });
  const fin = boats.map((b) => ({ racer_boat_number: b.racer_boat_number, racer_number: b.racer_number, racer_course_number: b.racer_boat_number, racer_place_number: b.racer_boat_number, racer_start_timing: 0.15 }));
  const day = {
    programs: [row(1, { boats }), row(2, { boats })], previews: [],
    results: [row(1, { boats: fin, payouts: PAY }), row(2, { boats: fin, payouts: { ...PAY, trio: [] } })],
  };
  const out = L.predictDay({ ymd: '20261205', day, form: formByClass(app, '20261204', boats), warm: [] });
  assert.strictEqual(out.length, 1);
  assert.ok(Math.abs(Object.values(out[0].dist).reduce((a, b) => a + b, 0) - 1) < 1e-4);
  assert.strictEqual(L.betsOf(ctx, S, out[0].dist, null).T_p10.length, 10);
});

console.log('[ファイルと workflow]');
await t('data/lab/recent.json: 表・日・月の数がつじつまの合う形', () => {
  const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/lab/recent.json'), 'utf8'));
  assert.strictEqual(d.version, L.VERSION);
  assert.strictEqual(d.all.races, d.days.reduce((a, x) => a + x.n, 0));
  assert.strictEqual(d.pre.races, d.days.reduce((a, x) => a + x.o, 0));
  assert.strictEqual(new Set(d.days.map((x) => x.d)).size, d.days.length);
  assert.ok(d.days.every((x) => x.skip || x.d > x.w), '重みの当てはめに使った日が入っている');
  assert.strictEqual(sum(d.all, 'W_top')[0], d.all.races);
});
await t('workflow: 1 日 1 回の行だけ・ブランチの先頭から・裏ページのデータだけを commit', () => {
  const y = fs.readFileSync(path.join(ROOT, '.github/workflows/update-lab-recent.yml'), 'utf8').replace(/^\s*#.*$/gm, '');
  const crons = [...y.matchAll(/cron: '([^']+)'/g)].map((m) => m[1]);
  assert.ok(crons.length >= 1 && crons.every((c) => /^\d+ \d+ \* \* \*$/.test(c)), String(crons));
  assert.ok(/ref: \$\{\{ github\.ref \}\}/.test(y) && /persist-credentials: false/.test(y));
  assert.deepStrictEqual([...y.matchAll(/git add (.+)/g)].map((m) => m[1].trim()), ['data/lab/recent.json']);
  assert.ok(!/reset --hard/.test(y));
});

console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
