/**
 * Worker: 確定済みなのに払戻が 1 種別も無いレースを、結果の窓を過ぎた後も取り直す（遅れての補完。2026-12-01）
 *
 * 実害: 2026-12-01、江戸川の 1〜9R の払戻が Worker の KV から消えた（test_worker_payout_carry.mjs の件）。
 *   消えないように直した後も、すでに消えた分は戻らなかった: 結果の窓（締切 + 3 分〜6 時間）を過ぎたレースは、
 *   公式ページを取り直さない。アプリを開き直すと、また払戻が空に見えた（利用者の報告「江戸川また消えています」）。
 *
 * ここで固定すること:
 *   1. 窓を過ぎた・確定済み（決まり手あり）・払戻が 1 種別も無い・中止でないレースは、取り直しの対象になる
 *      （締切から 24 時間まで）。払戻が 1 種別でもある行（3 連単が不成立のレースなど）・未確定の行は対象にしない
 *   2. 取り直すのは 15 分に 1 回（5 分の区切り 3 つに 1 つ）。夜間の 30 分おきの定期更新は毎回当たる
 *   3. 1 回の上限は増やさない: 窓の中の取り直しで余った枠の中で、古い順に 6 ページまで
 *   4. 取れた払戻は KV に入り、次の回からは引き継がれて、取り直さない
 *   5. 窓の中の取り直しは、前と変わらない
 *
 * フィクスチャ: 公式の結果のページ fixtures/raceresult_start_info.html（1-2-3・3 連単 6,120 円）
 *
 *   node scripts/tests/test_worker_late_payouts.mjs
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'cloudflare-worker', 'worker.js'), 'utf8');
const PAGE = fs.readFileSync(path.join(ROOT, 'scripts', 'tests', 'fixtures', 'raceresult_start_info.html'), 'utf8');
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', String(e && e.message ? e.message : e).split('\n')[0]); fail++; }
}
const clone = (o) => JSON.parse(JSON.stringify(o));
const TYPES = ['trifecta', 'trio', 'exacta', 'quinella', 'quinella_place', 'win', 'place'];
const emptyPayouts = () => Object.fromEntries(TYPES.map((k) => [k, []]));
const DAY = '2026-12-01';
const SID = 3;
const RealDate = Date;
const at = (hhmm, day = DAY) => RealDate.parse(`${day}T${hhmm.length === 5 ? hhmm + ':00' : hhmm}+09:00`);
const MIN = 60000;
// その日の江戸川の締切（実際の時刻）
const CLOSE = { 1: '11:00', 2: '11:30', 3: '11:55', 4: '12:20', 5: '12:51', 6: '13:16', 7: '13:41', 8: '14:06', 9: '14:32', 10: '15:00', 11: '15:30', 12: '16:00' };
const progRow = (rno, close = CLOSE[rno]) => ({ race_date: DAY, race_stadium_number: SID, race_number: rno, race_closed_at: `${DAY} ${close}:00`, boats: [] });

// ---------------------------------------------------------------------------------------------
// 1) 関数だけを取り出して確かめる（公式ページの取得 scrapeRaceresult は差し替える）
function extractFn(name, isAsync = false) {
  const head = `${isAsync ? 'async ' : ''}function ${name}(`;
  const i = SRC.indexOf(head);
  assert.ok(i >= 0, `${head} not found in worker.js`);
  let depth = 0;
  for (let k = SRC.indexOf('{', i); k < SRC.length; k++) {
    if (SRC[k] === '{') depth++;
    else if (SRC[k] === '}') { depth--; if (depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error(`unbalanced braces for ${name}`);
}
const constLine = (name) => {
  const m = new RegExp(`^const ${name}\\s*=.*$`, 'm').exec(SRC);
  assert.ok(m, `const ${name} not found in worker.js`);
  return m[0].replace(/^const /, 'var ');
};
const ctx = vm.createContext({ console });
for (const c of ['PAYOUT_TYPES', 'MAX_HTML_SCRAPES_PER_RUN', 'LATE_PAYOUT_MAX_PER_RUN', 'LATE_PAYOUT_EVERY', 'LATE_PAYOUT_MAX_MS', 'TECHNIQUE_NUM']) vm.runInContext(constLine(c), ctx);
for (const fn of ['stripTags', 'toHalfWidthInt', 'parseStTiming', 'applyStartInfoAndTechnique', 'parseRaceresultHTML', 'isInResultWindow', 'isAfterResultWindow', 'hasAnyPayout']) vm.runInContext(extractFn(fn), ctx);
vm.runInContext(extractFn('mergeBoatraceJpResults', true), ctx);
// 公式ページを読んだ行（実物の解析）。払戻を消した行 = 「確定済みなのに払戻が無い」行
const parsedRow = (rno) => { ctx.H = PAGE; ctx.N = rno; return clone(vm.runInContext(`parseRaceresultHTML(H, ${SID}, N, "${DAY}")`, ctx)); };
const lostRow = (rno) => Object.assign(parsedRow(rno), { payouts: emptyPayouts() });
const pendingRow = (rno) => ({ race_date: DAY, race_stadium_number: SID, race_number: rno, race_technique_number: null, boats: [], payouts: emptyPayouts() });
// 差し替えた公式ページの取得: 取りに行ったレースを覚える。答えは reply(rno)
let calls, reply;
ctx.scrapeRaceresult = async (sid, rno) => { calls.push(rno); return reply(rno); };
async function run(rows, now, { max, programs } = {}) {
  calls = [];
  ctx.P = { programs: programs || Object.keys(CLOSE).map((n) => progRow(+n)) };
  ctx.R = { results: rows };
  ctx.NOW = now;
  ctx.MAX = max;
  const stats = clone(await vm.runInContext(max == null ? 'mergeBoatraceJpResults(P, R, NOW)' : 'mergeBoatraceJpResults(P, R, NOW, MAX)', ctx));
  return { stats, rows: clone(ctx.R.results), calls: calls.slice() };
}
const tri = (rows, rno) => rows.find((r) => r.race_number === rno).payouts.trifecta;
const PAID = [{ combination: '1-2-3', amount: 6120 }];

console.log('[フィクスチャ: 公式の結果のページ]');
await t('実物の解析: 1-2-3・決まり手 1・払戻 7 種別。払戻を消した行は「確定済みなのに払戻が無い」', () => {
  const r = parsedRow(5);
  assert.strictEqual(r.race_technique_number, 1);
  assert.deepStrictEqual(r.payouts.trifecta, PAID);
  assert.ok(TYPES.every((k) => r.payouts[k].length > 0));
  assert.strictEqual(lostRow(5).race_technique_number, 1);
  assert.ok(TYPES.every((k) => lostRow(5).payouts[k].length === 0));
});

console.log('[遅れての補完: どのレースを取り直すか]');
reply = (rno) => parsedRow(rno);
await t('窓を過ぎた・確定済み・払戻が 1 種別も無いレースを取り直して、払戻が入る（22:15 = 取り直す回）', async () => {
  // 1〜3R = 払戻が消えた行、4R = 払戻あり、5R〜 = 行が無い（窓を過ぎて、結果も無い）
  const { stats, rows, calls: c } = await run([lostRow(1), lostRow(2), lostRow(3), parsedRow(4)], at('22:15'));
  assert.deepStrictEqual(c, [1, 2, 3]);
  for (const n of [1, 2, 3]) assert.deepStrictEqual(rows.find((r) => r.race_number === n).payouts, parsedRow(n).payouts, n + 'R');
  assert.deepStrictEqual(stats, { targets: 0, scraped: 3, merged: 3, late: 3, late_scraped: 3 });
  assert.strictEqual(rows.length, 4, '行は増えない');
});
await t('対象にしない: 払戻が 1 種別でもある行 / 未確定の行 / 中止の行 / 行が無いレース', async () => {
  const onlyWin = Object.assign(lostRow(1), { payouts: Object.assign(emptyPayouts(), { win: [{ combination: '1', amount: 190 }] }) });
  const noTrifecta = parsedRow(2); // 3 連単だけが無い（不成立のレースの形）
  noTrifecta.payouts.trifecta = [];
  const cancelled = Object.assign(lostRow(4), { race_cancelled: true });
  const { stats, calls: c } = await run([onlyWin, noTrifecta, pendingRow(3), cancelled], at('22:15'));
  assert.deepStrictEqual(c, []);
  assert.deepStrictEqual(stats, { targets: 0, scraped: 0, merged: 0, late: 0, late_scraped: 0 });
});
await t('payouts の欄が無い・null・配列でない行も「払戻が無い」とみなす', async () => {
  const a = lostRow(1); delete a.payouts;
  const b = Object.assign(lostRow(2), { payouts: null });
  const c2 = Object.assign(lostRow(3), { payouts: { trifecta: 'x', win: null } });
  const { calls: c, rows } = await run([a, b, c2], at('22:15'));
  assert.deepStrictEqual(c, [1, 2, 3]);
  assert.deepStrictEqual(tri(rows, 1), PAID);
  assert.deepStrictEqual(tri(rows, 3), PAID);
});
await t('窓の境目: 締切 + 6 時間ちょうどは窓の中（毎回取り直す）。1 ミリ秒過ぎたら遅れての補完', async () => {
  // 5R の締切は 12:51 → 窓は 18:51:00 まで。18:51:00 は「取り直す回」ではない（5 分の区切り 226 番目 → 3 で割って 1 余る）
  const end = at('18:51');
  assert.notStrictEqual(Math.floor(end / 300000) % 3, 0);
  const programs = [progRow(5)];
  let r = await run([lostRow(5)], end, { programs });
  assert.deepStrictEqual(r.calls, [5], '窓の中は、回を選ばない');
  assert.deepStrictEqual(r.stats, { targets: 1, scraped: 1, merged: 1, late: 0, late_scraped: 0 });
  r = await run([lostRow(5)], end + 1, { programs });
  assert.deepStrictEqual(r.calls, [], '窓を過ぎたら、取り直す回だけ');
  assert.deepStrictEqual(r.stats, { targets: 0, scraped: 0, merged: 0, late: 1, late_scraped: 0 });
});
await t('窓を過ぎた後かどうか (isAfterResultWindow): 締切 + 6 時間を 1 ミリ秒でも過ぎてから、+ 24 時間ちょうどまで', () => {
  const after = (closed, now) => { ctx.C = closed; ctx.NOW = now; return vm.runInContext('isAfterResultWindow(C, NOW)', ctx); };
  const closed = `${DAY} 12:51:00`;
  const close = at('12:51');
  const cases = [[close, false], [close + 300 * MIN, false], [close + 360 * MIN, false], [close + 360 * MIN + 1, true], [close + 12 * 60 * MIN, true],
    [close + 24 * 60 * MIN, true], [close + 24 * 60 * MIN + 1, false], [close - 1, false]];
  for (const [now, want] of cases) assert.strictEqual(after(closed, now), want, String((now - close) / MIN) + ' 分後');
  // 窓の中かどうか (isInResultWindow) と重ならない
  const inWin = (now) => { ctx.C = closed; ctx.NOW = now; return vm.runInContext('isInResultWindow(C, NOW)', ctx); };
  assert.deepStrictEqual([inWin(close + 360 * MIN), inWin(close + 360 * MIN + 1)], [true, false]);
  for (const bad of ['', undefined, null, '2026-12-01', '2026-12-01T12:51:00']) assert.strictEqual(after(bad, close + 400 * MIN), false, String(bad));
});
await t('締切から 24 時間まで（ちょうどは対象。1 ミリ秒過ぎたら対象にしない）', async () => {
  // 3R の締切は 11:55。翌日の 11:55:00 は「取り直す回」ではないので、取り直す回になる締切を使う: 11:30（2R）→ 翌日 11:30
  const next = at('11:30', '2026-12-02');
  assert.strictEqual(Math.floor(next / 300000) % 3, 0);
  let r = await run([lostRow(2)], next);
  assert.deepStrictEqual(r.calls, [2]);
  r = await run([lostRow(2)], next + 1);
  assert.deepStrictEqual(r.calls, []);
  assert.strictEqual(r.stats.late, 0);
});

console.log('[遅れての補完: いつ・何ページ]');
await t('15 分に 1 回: :00・:15・:30・:45 から 5 分の間の回だけ。夜間の 30 分おきの回（23:00・23:30）は毎回', async () => {
  const want = { '22:00': true, '22:04:59': true, '22:05': false, '22:10': false, '22:14:59': false, '22:15': true, '22:20': false, '22:25': false, '22:30': true, '22:45': true, '23:00': true, '23:30': true, '00:00': true };
  for (const [hm, yes] of Object.entries(want)) {
    const now = hm === '00:00' ? at('00:00', '2026-12-02') : at(hm);
    const r = await run([lostRow(12)], now); // 12R の締切は 16:00 → 窓は 22:00:00 まで
    if (hm === '22:00') { assert.deepStrictEqual(r.stats.targets, 1, '22:00:00 は、まだ窓の中'); continue; }
    assert.deepStrictEqual(r.calls, yes ? [12] : [], hm);
    assert.strictEqual(r.stats.late, 1, hm);
  }
});
await t('1 回 6 ページまで・古い順。残りは次の「取り直す回」に', async () => {
  // 番組表の行も結果の行も、並びはばらばら（締切の古い順に取ることを確かめる）
  const programs = [9, 3, 7, 12, 1, 8, 2, 11, 6, 4, 10, 5].map((n) => progRow(n));
  const lost = [9, 3, 7, 1, 8, 2, 6, 4, 5].map(lostRow);
  let r = await run(lost, at('22:15'), { programs });
  assert.deepStrictEqual(r.calls, [1, 2, 3, 4, 5, 6]);
  assert.deepStrictEqual(r.stats, { targets: 0, scraped: 6, merged: 6, late: 9, late_scraped: 6 });
  // 取れた 6 レースは、次の回には対象でなくなる
  r = await run(r.rows, at('22:30'), { programs });
  assert.deepStrictEqual(r.calls, [7, 8, 9]);
  assert.deepStrictEqual(r.stats, { targets: 0, scraped: 3, merged: 3, late: 3, late_scraped: 3 });
  r = await run(r.rows, at('22:45'), { programs });
  assert.deepStrictEqual(r.calls, []);
  assert.strictEqual(r.stats.late, 0);
});
await t('1 回の上限は増やさない: 窓の中の取り直しで余った枠の中だけ', async () => {
  // 窓の中のレースを 14 個（締切 21:00〜21:13。22:15 は窓の中）+ 遅れての補完の対象 3 個
  //   番組表の行の並びはばらばら（窓の中も、締切の古い順に取る）
  const order = [7, 2, 13, 0, 9, 4, 11, 6, 1, 12, 3, 8, 5, 10];
  const inWin = order.map((i) => progRow(20 + i, `21:${String(i).padStart(2, '0')}`));
  const programs = [progRow(3), progRow(1), progRow(2)].concat(inWin);
  const lost = [lostRow(1), lostRow(2), lostRow(3)];
  // 上限 12（定期更新）: 窓の中だけで 12（古い方から。締切 21:12・21:13 の 2 つは次の回）→ 遅れての補完は 0
  let r = await run(clone(lost), at('22:15'), { programs });
  assert.deepStrictEqual(r.calls, Array.from({ length: 12 }, (_, i) => 20 + i));
  assert.deepStrictEqual([r.stats.targets, r.stats.scraped, r.stats.late, r.stats.late_scraped], [14, 12, 3, 0]);
  // 窓の中が 10 個なら、余りは 2
  const ten = [progRow(3), progRow(1), progRow(2)].concat(order.filter((i) => i < 10).map((i) => progRow(20 + i, `21:${String(i).padStart(2, '0')}`)));
  r = await run(clone(lost), at('22:15'), { programs: ten });
  assert.deepStrictEqual(r.calls, Array.from({ length: 10 }, (_, i) => 20 + i).concat([1, 2]));
  assert.deepStrictEqual([r.stats.targets, r.stats.scraped, r.stats.late, r.stats.late_scraped], [10, 12, 3, 2]);
  // 上限 3（/api/results の後ろの補完）: 窓の中が無ければ 3 まで
  const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(lostRow);
  r = await run(nine, at('22:15'), { max: 3 });
  assert.deepStrictEqual(r.calls, [1, 2, 3]);
  r = await run([lostRow(1)], at('22:15'), { max: 0 });
  assert.deepStrictEqual(r.calls, []);
});

console.log('[遅れての補完: 取れなかった時]');
await t('結果のページが無い（決まり手が読めない）・取得に失敗した時は、行をそのままにする', async () => {
  reply = (rno) => (rno === 1 ? pendingRow(1) : rno === 2 ? null : Promise.reject(new Error('raceresult 404')));
  const before = [lostRow(1), lostRow(2), lostRow(3)];
  const r = await run(clone(before), at('22:15'));
  assert.deepStrictEqual(r.calls, [1, 2, 3]);
  assert.deepStrictEqual(r.rows, before);
  assert.deepStrictEqual(r.stats, { targets: 0, scraped: 3, merged: 0, late: 3, late_scraped: 3 });
  reply = (rno) => parsedRow(rno);
});
await t('ページは読めたが払戻が読めなかった時は、次の「取り直す回」にもう一度（同じ回には繰り返さない）', async () => {
  reply = (rno) => lostRow(rno);
  let r = await run([lostRow(1)], at('22:15'));
  assert.deepStrictEqual(r.calls, [1]);
  assert.deepStrictEqual(tri(r.rows, 1), []);
  r = await run(r.rows, at('22:20'));
  assert.deepStrictEqual(r.calls, []);
  r = await run(r.rows, at('22:30'));
  assert.deepStrictEqual(r.calls, [1]);
  reply = (rno) => parsedRow(rno);
});

console.log('[窓の中の取り直しは、前と変わらない]');
await t('窓の中: 決まり手が無い・3 連単の払戻が無いレースを、回を選ばずに取り直す。中止・そろった行は取らない', async () => {
  // 20:00（取り直す回）と 20:05（そうでない回）。窓の中は 8R（締切 14:06 → 20:06 まで）から後。
  //   8R = 行なし、9R = 未確定、10R = 3 連単なし、11R = そろっている、12R = 中止
  assert.strictEqual(Math.floor(at('20:00') / 300000) % 3, 0);
  assert.notStrictEqual(Math.floor(at('20:05') / 300000) % 3, 0);
  const noTri = parsedRow(10); noTri.payouts.trifecta = [];
  const cancelled = Object.assign(pendingRow(12), { race_cancelled: true });
  for (const hm of ['20:00', '20:05']) {
    const r = await run([pendingRow(9), clone(noTri), parsedRow(11), cancelled], at(hm));
    assert.deepStrictEqual(r.calls, [8, 9, 10], hm);
    assert.deepStrictEqual(r.stats, { targets: 3, scraped: 3, merged: 3, late: 0, late_scraped: 0 }, hm);
    assert.strictEqual(r.rows.length, 5, '行の無かった 8R は足される');
    assert.deepStrictEqual(tri(r.rows, 8), PAID);
    assert.deepStrictEqual(tri(r.rows, 10), PAID);
  }
});
await t('窓の前（締切 + 3 分より前）・締切の読めないレースは取らない', async () => {
  const programs = [progRow(1, '22:14'), { race_date: DAY, race_stadium_number: SID, race_number: 2, race_closed_at: '', boats: [] }, { race_date: DAY, race_stadium_number: SID, race_number: 3, boats: [] }];
  const r = await run([lostRow(1), lostRow(2), lostRow(3)], at('22:15'), { programs });
  assert.deepStrictEqual(r.calls, []);
  assert.deepStrictEqual(r.stats, { targets: 0, scraped: 0, merged: 0, late: 0, late_scraped: 0 });
});

// ---------------------------------------------------------------------------------------------
// 2) 実物の Worker（時計・上流・公式ページ・KV を差し替える）
let clock = at('22:15');
class FakeDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(clock); else super(...a); }
  static now() { return clock; }
}
globalThis.Date = FakeDate;
const iso = (ms) => new RealDate(ms).toISOString();

let upstream;       // { previews, programs, results }
let officialHits;   // 公式の結果のページへの取得（レース番号）
let officialStatus; // 公式ページの応答（200 = 実ページ / 404）
globalThis.fetch = async (input) => {
  const u = String(input && input.url ? input.url : input);
  if (u.includes('boatrace.jp')) {
    const m = /rno=(\d+)/.exec(u);
    if (u.includes('raceresult')) {
      officialHits.push(m ? +m[1] : -1);
      return officialStatus === 200 ? new Response(PAGE, { status: 200, headers: { 'content-type': 'text/html' } }) : new Response('', { status: officialStatus });
    }
    return new Response('', { status: 404 });
  }
  const kind = u.includes('previews') ? 'previews' : u.includes('programs') ? 'programs' : u.includes('results') ? 'results' : null;
  if (!kind || upstream[kind] == null) return new Response('', { status: 404 });
  return new Response(JSON.stringify(upstream[kind]), { status: 200, headers: { 'content-type': 'application/json' } });
};
globalThis.caches = { default: { async match() { return undefined; }, async put() {} } };

function makeKV() {
  const store = new Map();
  return {
    async get(k) { const e = store.get(k); return e ? e.value : null; },
    async getWithMetadata(k) { const e = store.get(k); return e ? { value: e.value, metadata: e.meta } : { value: null, metadata: null }; },
    async put(k, v, o) { store.set(k, { value: v, meta: (o && o.metadata) || null }); },
    _store: store,
  };
}
function seed(store, key, data, ageMin = 0) {
  const when = iso(clock - ageMin * MIN);
  store._store.set(key, { value: JSON.stringify({ updated_at: when, data }), meta: { hash: 'seed', wrote_at: when, src: 'cron' } });
}
const doc = (store, key) => JSON.parse(store._store.get(key).value);
let seq = 0;
async function load() {
  return (await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'worker.js')).href + '?late_payouts=' + (++seq))).default;
}
function makeCtx() {
  const waits = [];
  return { waitUntil(p) { waits.push(Promise.resolve(p).catch(() => {})); }, async settle() { while (waits.length) await waits.shift(); } };
}
async function cron(worker, store) {
  const c = makeCtx();
  await worker.scheduled({ cron: '*/5 23,0-13 * * *', scheduledTime: clock }, { BOATRACE_KV: store }, c);
  await c.settle();
}
const quiet = (fn) => async () => {
  const log = console.log, warn = console.warn, err = console.error;
  console.log = console.warn = console.error = () => {};
  try { await fn(); } finally { console.log = log; console.warn = warn; console.error = err; }
};
// 上流の行（艇番の順・払戻が空 = その日の江戸川 1〜9R の形）
const upstreamLost = (rno) => { const r = lostRow(rno); r.boats.sort((a, b) => a.racer_boat_number - b.racer_boat_number); delete r.race_technique_name; return r; };
// 場面: その日の夜。1〜9R は、上流も KV も「着順あり・払戻なし」。10〜12R は KV に払戻あり（上流は未確定）
function scene(hhmm) {
  clock = at(hhmm);
  const all = Object.keys(CLOSE).map(Number);
  upstream = {
    programs: { race_date: DAY, programs: all.map((n) => progRow(n)) },
    previews: { previews: all.map((n) => ({ race_date: DAY, race_stadium_number: SID, race_number: n, boats: [] })) },
    results: { results: all.map((n) => (n <= 9 ? upstreamLost(n) : pendingRow(n))) },
  };
  officialHits = [];
  officialStatus = 200;
  const store = makeKV();
  seed(store, 'results:today', { results: all.map((n) => (n <= 9 ? lostRow(n) : parsedRow(n))) });
  return store;
}
const paidRaces = (store) => doc(store, 'results:today').data.results.filter((r) => r.payouts && r.payouts.trifecta && r.payouts.trifecta.length > 0).map((r) => r.race_number).sort((a, b) => a - b);

console.log('[実物の Worker: 定期更新]');
await t('22:15・22:30 の定期更新で、消えていた 1〜9R の払戻が KV に戻る（1 回 6 ページ・古い順）。その後は取り直さない', quiet(async () => {
  const store = scene('22:15');
  const worker = await load();
  assert.deepStrictEqual(paidRaces(store), [10, 11, 12]);
  await cron(worker, store);
  assert.deepStrictEqual(officialHits.slice().sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  assert.deepStrictEqual(paidRaces(store), [1, 2, 3, 4, 5, 6, 10, 11, 12]);
  // 22:20・22:25 は「取り直す回」ではない
  for (const hm of ['22:20', '22:25']) {
    clock = at(hm); officialHits = [];
    await cron(worker, store);
    assert.deepStrictEqual(officialHits, [], hm);
  }
  clock = at('22:30'); officialHits = [];
  await cron(worker, store);
  assert.deepStrictEqual(officialHits.slice().sort((a, b) => a - b), [7, 8, 9]);
  assert.deepStrictEqual(paidRaces(store), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  // 上流は払戻なしの行を配り続けるが、KV の払戻が引き継がれるので、もう取り直さない
  for (const hm of ['22:45', '23:00']) {
    clock = at(hm); officialHits = [];
    await cron(worker, store);
    assert.deepStrictEqual(officialHits, [], hm);
    assert.deepStrictEqual(paidRaces(store), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], hm);
  }
  const r5 = doc(store, 'results:today').data.results.find((r) => r.race_number === 5);
  assert.deepStrictEqual(r5.payouts, parsedRow(5).payouts);
}));
await t('公式ページが取れない時（404）: KV はそのまま。次の「取り直す回」にまた 6 ページ', quiet(async () => {
  const store = scene('22:15');
  officialStatus = 404;
  const worker = await load();
  const before = doc(store, 'results:today').data.results.map((r) => JSON.stringify(r.payouts));
  await cron(worker, store);
  assert.deepStrictEqual(officialHits.slice().sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  assert.deepStrictEqual(paidRaces(store), [10, 11, 12]);
  assert.deepStrictEqual(doc(store, 'results:today').data.results.map((r) => JSON.stringify(r.payouts)), before);
  clock = at('22:20'); officialHits = [];
  await cron(worker, store);
  assert.deepStrictEqual(officialHits, []);
  clock = at('22:30'); officialHits = [];
  await cron(worker, store);
  assert.deepStrictEqual(officialHits.slice().sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
}));
await t('日中（14:45）: 窓を過ぎたレースはまだ無い → 窓の中の取り直しだけ（前と同じ）', quiet(async () => {
  // 14:45。1〜9R は締切 + 3 分を過ぎている（9R は 14:32）。10R〜 は締切前。1〜9R は「着順あり・払戻なし」→ 窓の中の対象
  const store = scene('14:45');
  const worker = await load();
  await cron(worker, store);
  assert.deepStrictEqual(officialHits.slice().sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepStrictEqual(paidRaces(store), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
}));

console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
