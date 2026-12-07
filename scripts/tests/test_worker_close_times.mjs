/**
 * Worker: 場が遅らせた・早めた締切を、番組表に入れる（2026-12-06。利用者の依頼「締切の件も直してください」）
 *
 * 実害: 2026-12-06 の唐津は朝 22 分遅れ、5R から間を詰めて 12R を元の 14:20 に戻した。番組表（自前の分は 8:45 に
 *   公式から取った時点の遅れ込み）は 12R 14:42 のままで、アプリの締切の表示・まもなく締切・通知と、この Worker の
 *   展示・結果を取りに行く時間帯が、最大 22 分ずれた。
 *
 * ここで固定すること:
 *   1. 公式のレースのページの「締切予定時刻」の行を読む（実ページ: 唐津 12/06 の直前情報・鳴門 11/29 の出走表・
 *      桐生 11/27 の展示前の直前情報）。別の場・別の日のページ、一覧のページの見出しは読まない。
 *   2. 展示を取ったページから読み、番組表と時刻が違う場だけを KV (closetimes:today) に置き、番組表の KV と
 *      通知 (Web Push) の索引に重ねる。同じ時刻をもう一度読んでも書かない。1 日 48 回まで。
 *   3. その回に展示を取らなかった場は、場の組ごとに 25 分に 1 回、出走表を 1 ページ取る（組の全部 = 多くて 5 場・
 *      次のレースの締切が近い場から・1 件ずつ・取り始めて 50 秒を過ぎたら止める・締切が全部過ぎた場は取らない）。
 *      展示・結果を KV に書いた後ろで取る。
 *   4. 自前の番組表を後から取り直していれば、番組表を使う。番組表と同じ時刻になった場は置き場から消す。
 *   5. 置き場を読めない回は重ねず、番組表と通知の索引を書かない。KV が古いと判定された時の経路・その場の展示と
 *      結果の補完も、置いてある時刻を使う。
 *
 *   node scripts/tests/test_worker_close_times.mjs
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIX = path.join(ROOT, 'scripts', 'tests', 'fixtures');
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', String(e && e.message ? e.message : e).split('\n')[0]); fail++; }
}

// --- 実ページ -----------------------------------------------------------------------------------
const PAGE_KARATSU = fs.readFileSync(path.join(FIX, 'beforeinfo_karatsu_R12_20261206.html'), 'utf8'); // 12/06 唐津 12R 直前情報
const PAGE_NARUTO_LIST = fs.readFileSync(path.join(FIX, 'racelist_naruto_R12_absent1.html'), 'utf8'); // 11/29 鳴門 12R 出走表
const PAGE_KIRYU_PRE = fs.readFileSync(path.join(FIX, 'beforeinfo_kiryu_R12_pre.html'), 'utf8'); // 11/27 桐生 12R 展示の前
const PAGE_RACEINDEX = fs.readFileSync(path.join(FIX, 'raceindex_tokoname.html'), 'utf8'); // 11/26 常滑 レース一覧
// ページに載っている締切予定時刻
const KARATSU_PAGE_T = ['09:05', '09:31', '09:57', '10:23', '10:50', '11:18', '11:46', '12:14', '12:42', '13:12', '13:42', '14:20'];
const NARUTO_PAGE_T = ['08:35', '09:01', '09:29', '09:55', '11:09', '11:36', '12:04', '12:30', '12:56', '13:22', '13:48', '14:15'];
const KIRYU_PAGE_T = ['15:25', '15:50', '16:18', '16:45', '17:11', '17:37', '18:04', '18:34', '19:04', '19:35', '20:07', '20:38'];
// 自前の番組表（12/06 8:45 に公式から取った分 = 朝の 22 分遅れのまま。本番の /api/programs 10:48 の値）
const KARATSU_OWN_T = ['09:05', '09:31', '09:57', '10:23', '10:54', '11:24', '11:54', '12:23', '12:52', '13:24', '14:02', '14:42'];
const addMin = (hm, n) => {
  const m = parseInt(hm.slice(0, 2), 10) * 60 + parseInt(hm.slice(3), 10) + n;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
};
// 締切予定時刻の行の 12 欄を書き換えたページ
function withTimes(html, times) {
  const i = html.indexOf('締切予定時刻');
  const end = html.indexOf('</tr>', i);
  let k = 0;
  const row = html.slice(i, end).replace(/(<td\b[^>]*>)([^<]*)(<\/td>)/g, (all, a, _v, c) => a + times[k++] + c);
  return html.slice(0, i) + row + html.slice(end);
}

// =============================================================================================
// 関数単位（worker.js から抜き出して vm で動かす）
// =============================================================================================
const SRC = fs.readFileSync(path.join(ROOT, 'cloudflare-worker', 'worker.js'), 'utf8');
function extractFn(name) {
  const i = SRC.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('関数が無い: ' + name);
  let depth = 0;
  for (let k = SRC.indexOf('{', i); k < SRC.length; k++) {
    if (SRC[k] === '{') depth++;
    else if (SRC[k] === '}' && --depth === 0) return SRC.slice(i, k + 1);
  }
  throw new Error(name);
}
const F = (() => {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(
    ['parseCloseTimesRow', '_ownProgramsAtMs', 'applyCloseTimes', 'updateCloseTimes'].map(extractFn).join('\n') +
      '\nthis.F = { parseCloseTimesRow, applyCloseTimes, updateCloseTimes };',
    ctx
  );
  return ctx.F;
})();
const plain = (v) => JSON.parse(JSON.stringify(v));
// 出走表を取り直す部分（refreshDueCloseTimes）を、取り直す回の判定と取得を差し替えて動かす。
//   時計は step ミリ秒ずつ進む（1 ページの取得にかかる時間）
const R = (() => {
  const constOf = (name) => {
    const m = new RegExp('const ' + name + ' = [^;]+;').exec(SRC);
    if (!m) throw new Error('定数が無い: ' + name);
    return m[0];
  };
  const clockBox = { now: 0, step: 0, calls: [] };
  class StubDate extends Date {
    static now() { return clockBox.now; }
  }
  const ctx = { Date: StubDate, box: clockBox };
  vm.createContext(ctx);
  vm.runInContext(
    [
      constOf('CLOSE_TIMES_MAX_FETCH_PER_RUN'), constOf('CLOSE_TIMES_FETCH_BUDGET_MS'), constOf('CLOSE_TIMES_HORIZON_MS'),
      extractFn('closeJstMsOf'), 'async ' + extractFn('refreshDueCloseTimes'),
      'function closeTimesDue() { return true; }',
      'async function scrapeCloseTimes(sid, rno, hd) { box.calls.push(sid + "-" + rno + "@" + hd); box.now += box.step; return ["09:00"]; }',
      'this.R = { refreshDueCloseTimes };',
    ].join('\n'),
    ctx
  );
  return Object.assign(ctx.R, { box: clockBox });
})();

console.log('[締切予定時刻の行（実ページ）]');
await t('直前情報（唐津 12/06 12R）: 12 レース分を読む（場が 5R から間を詰めた後の時刻）', () => {
  assert.deepStrictEqual(plain(F.parseCloseTimesRow(PAGE_KARATSU, '23', '20261206')), KARATSU_PAGE_T);
});
await t('出走表（鳴門 11/29 12R）・展示の前の直前情報（桐生 11/27 12R）にも同じ行がある', () => {
  assert.deepStrictEqual(plain(F.parseCloseTimesRow(PAGE_NARUTO_LIST, '14', '20261129')), NARUTO_PAGE_T);
  assert.deepStrictEqual(plain(F.parseCloseTimesRow(PAGE_KIRYU_PRE, '01', '20261127')), KIRYU_PAGE_T);
});
await t('別の場・別の日のページの行は読まない（行のすぐ上の見出しのリンクで確かめる）', () => {
  assert.strictEqual(F.parseCloseTimesRow(PAGE_KARATSU, '24', '20261206'), null);
  // ページの上のほうには、節のほかの日（12/03〜12/05）へのリンクもある。見るのは行のすぐ上の見出しだけ
  assert.strictEqual(F.parseCloseTimesRow(PAGE_KARATSU, '23', '20261205'), null);
  const oneOther = PAGE_KARATSU.replace('rno=7&amp;jcd=23&amp;hd=20261206', 'rno=7&amp;jcd=23&amp;hd=20261205');
  assert.strictEqual(F.parseCloseTimesRow(oneOther, '23', '20261206'), null, '見出しのリンクが 1 つでも別の日なら読まない');
});
await t('一覧のページ（raceindex）の「締切予定時刻/投票」の見出しは読まない', () => {
  assert.strictEqual(F.parseCloseTimesRow(PAGE_RACEINDEX, '08', '20261126'), null);
  assert.strictEqual(F.parseCloseTimesRow(PAGE_RACEINDEX), null);
});
await t('行の無いページ・時刻が 1 つも無い行は null', () => {
  assert.strictEqual(F.parseCloseTimesRow('<html><body>メンテナンス中</body></html>', '23', '20261206'), null);
  assert.strictEqual(F.parseCloseTimesRow(withTimes(PAGE_KARATSU, Array(12).fill('')), '23', '20261206'), null);
  assert.strictEqual(F.parseCloseTimesRow('', '23', '20261206'), null);
  assert.strictEqual(F.parseCloseTimesRow(null), null);
});
await t('読めない欄（中止の印など・25:00）は null、ほかの欄は読む。「9:05」は「09:05」にそろえる', () => {
  const t12 = KARATSU_PAGE_T.slice();
  t12[0] = '9:05';
  t12[6] = '中止';
  t12[11] = '25:00';
  const want = KARATSU_PAGE_T.slice();
  want[6] = null;
  want[11] = null;
  assert.deepStrictEqual(plain(F.parseCloseTimesRow(withTimes(PAGE_KARATSU, t12), '23', '20261206')), want);
});
await t('後のレースの時刻が前より早い（表の形が変わった）・欄が 12 より多い・見出しが遠い時は読まない', () => {
  const swapped = KARATSU_PAGE_T.slice();
  [swapped[3], swapped[4]] = [swapped[4], swapped[3]];
  assert.strictEqual(F.parseCloseTimesRow(withTimes(PAGE_KARATSU, swapped), '23', '20261206'), null);
  const i = PAGE_KARATSU.indexOf('締切予定時刻');
  const end = PAGE_KARATSU.indexOf('</tr>', i);
  const extra = PAGE_KARATSU.slice(0, end) + '<td>14:50</td>' + PAGE_KARATSU.slice(end);
  assert.strictEqual(F.parseCloseTimesRow(extra, '23', '20261206'), null);
  const th = PAGE_KARATSU.lastIndexOf('</thead>', i);
  const far = PAGE_KARATSU.slice(0, th) + 'x'.repeat(9000) + PAGE_KARATSU.slice(th);
  assert.strictEqual(F.parseCloseTimesRow(far, '23', '20261206'), null);
});

console.log('[番組表に重ねる・置き場を新しくする（関数単位）]');
const D = '2026-12-06';
const progs = (times, extra = {}) => Object.assign({
  programs: times.map((hm, i) => ({ race_date: D, race_stadium_number: 23, race_number: i + 1, race_closed_at: `${D} ${hm}:00` })),
}, extra);
const timesOf = (p, sid = 23) => p.programs.filter((r) => r.race_stadium_number === sid).map((r) => r.race_closed_at.slice(11, 16));
const baseOf = (times) => new Map(times.map((hm, i) => [`23-${i + 1}`, `${D} ${hm}:00`]));
await t('重ねる: 置いてある時刻を入れ、読めなかった欄は番組表のまま。返り値は時刻が変わったレースの数', () => {
  const p = progs(KARATSU_OWN_T);
  const t12 = KARATSU_PAGE_T.slice();
  t12[11] = null;
  const n = F.applyCloseTimes(p, { venues: { 23: { at: '2026-12-06T01:40:00.000Z', t: t12 } } }, D, new Map());
  assert.deepStrictEqual(timesOf(p), [...KARATSU_PAGE_T.slice(0, 11), '14:42']);
  assert.strictEqual(n, 7, '5R〜11R');
});
await t('重ねる: 別の日の行・置いていない場の行には触らない', () => {
  const p = progs(KARATSU_OWN_T);
  p.programs.push({ race_date: '2026-12-05', race_stadium_number: 23, race_number: 5, race_closed_at: '2026-12-05 10:54:00' });
  p.programs.push({ race_date: D, race_stadium_number: 14, race_number: 5, race_closed_at: `${D} 10:54:00` });
  F.applyCloseTimes(p, { venues: { 23: { at: '2026-12-06T01:40:00.000Z', t: KARATSU_PAGE_T } } }, D, new Map());
  assert.strictEqual(p.programs[12].race_closed_at, '2026-12-05 10:54:00');
  assert.strictEqual(p.programs[13].race_closed_at, `${D} 10:54:00`);
});
await t('重ねる: 置き場から消えた場は、番組表の元の時刻に戻る（重ねる前の時刻を base に残す）', () => {
  const p = progs(KARATSU_OWN_T);
  const base = new Map();
  F.applyCloseTimes(p, { venues: { 23: { at: '2026-12-06T01:40:00.000Z', t: KARATSU_PAGE_T } } }, D, base);
  assert.deepStrictEqual(timesOf(p), KARATSU_PAGE_T);
  assert.strictEqual(F.applyCloseTimes(p, { venues: {} }, D, base), 0);
  assert.deepStrictEqual(timesOf(p), KARATSU_OWN_T);
});
await t('重ねる: 自前の番組表（公式から取った分）が場の時刻を読んだ後に取られていれば、番組表のほうを使う', () => {
  const doc = (atIso) => ({ venues: { 23: { at: atIso, t: KARATSU_PAGE_T } } });
  const own = () => progs(KARATSU_OWN_T, { _source_base: 'official', updated_at: '2026-12-06T02:00:00Z' });
  const p = own();
  assert.strictEqual(F.applyCloseTimes(p, doc('2026-12-06T01:40:00.000Z'), D, new Map()), 0);
  assert.deepStrictEqual(timesOf(p), KARATSU_OWN_T);
  assert.strictEqual(F.applyCloseTimes(own(), doc('2026-12-06T02:05:00.000Z'), D, new Map()), 8, '番組表より後に読んだ分は使う');
  // 上流・前の晩の番組表（元の時刻）には、いつ読んだ分でも重ねる
  const eve = progs(KARATSU_OWN_T, { _source_base: 'official_eve', updated_at: '2026-12-06T02:00:00Z' });
  assert.strictEqual(F.applyCloseTimes(eve, doc('2026-12-06T01:40:00.000Z'), D, new Map()), 8);
});
await t('新しくする: 番組表と違う場だけ置く（読んだ時刻を付ける）。同じ時刻をもう一度読んでも変えない', () => {
  const doc = { venues: {} };
  const base = baseOf(KARATSU_OWN_T);
  assert.strictEqual(F.updateCloseTimes(doc, new Map([[23, KARATSU_PAGE_T]]), base, D, 'T1', { programs: [] }), 1);
  assert.deepStrictEqual(plain(doc.venues), { 23: { at: 'T1', t: KARATSU_PAGE_T } });
  assert.strictEqual(F.updateCloseTimes(doc, new Map([[23, KARATSU_PAGE_T.slice()]]), base, D, 'T2', { programs: [] }), 0);
  assert.strictEqual(doc.venues[23].at, 'T1');
  const later = KARATSU_PAGE_T.map((hm, i) => (i >= 9 ? addMin(hm, 5) : hm));
  assert.strictEqual(F.updateCloseTimes(doc, new Map([[23, later]]), base, D, 'T3', { programs: [] }), 1, '時刻が変われば置き直す');
  assert.deepStrictEqual(plain(doc.venues), { 23: { at: 'T3', t: later } });
});
await t('新しくする: 番組表と同じ時刻なら置かない。前に置いた分は消す', () => {
  const doc = { venues: { 23: { at: 'T1', t: KARATSU_PAGE_T } } };
  const base = baseOf(KARATSU_OWN_T);
  assert.strictEqual(F.updateCloseTimes(doc, new Map([[23, KARATSU_OWN_T]]), base, D, 'T2', { programs: [] }), 1);
  assert.deepStrictEqual(plain(doc.venues), {});
  assert.strictEqual(F.updateCloseTimes(doc, new Map([[23, KARATSU_OWN_T]]), base, D, 'T3', { programs: [] }), 0);
});
await t('新しくする: 読めなかった欄・番組表に無いレースは比べない', () => {
  const doc = { venues: {} };
  const base = baseOf(KARATSU_OWN_T.slice(0, 4)); // 番組表に 1〜4R しか無い
  assert.strictEqual(F.updateCloseTimes(doc, new Map([[23, KARATSU_PAGE_T]]), base, D, 'T1', { programs: [] }), 0, '5R 以降の違いで置いた');
  const t12 = KARATSU_OWN_T.slice(0, 4).concat(Array(8).fill(null));
  assert.strictEqual(F.updateCloseTimes(doc, new Map([[23, t12]]), baseOf(KARATSU_OWN_T), D, 'T1', { programs: [] }), 0, '読めなかった欄の違いで置いた');
});
await t('新しくする: 自前の番組表を後から取った場は、同じ時刻でも読んだ時刻を付け直す（番組表より新しい印）', () => {
  const doc = { venues: { 23: { at: '2026-12-06T01:40:00.000Z', t: KARATSU_PAGE_T } } };
  const own = { _source_base: 'official', updated_at: '2026-12-06T02:00:00Z', programs: [] };
  const later = KARATSU_PAGE_T.map((hm, i) => (i >= 9 ? addMin(hm, 5) : hm)); // 番組表を取った後に、また変えた
  assert.strictEqual(F.updateCloseTimes(doc, new Map([[23, later.slice()]]), baseOf(KARATSU_OWN_T), D, '2026-12-06T02:05:00.000Z', own), 1);
  assert.strictEqual(doc.venues[23].at, '2026-12-06T02:05:00.000Z');
  doc.venues[23].at = '2026-12-06T01:40:00.000Z';
  assert.strictEqual(F.updateCloseTimes(doc, new Map([[23, later.slice()]]), baseOf(KARATSU_OWN_T), D, '2026-12-06T02:10:00.000Z', own), 1, '同じ時刻でも付け直す');
  assert.strictEqual(F.updateCloseTimes(doc, new Map([[23, later.slice()]]), baseOf(KARATSU_OWN_T), D, '2026-12-06T02:15:00.000Z', own), 0, '付け直した後は変えない');
});

console.log('[出走表を取り直す数と時間（関数単位）]');
// 7 場すべてが取り直す回に当たった（実際の組は多くて 5 場。上限が効くことだけを見る）。場 s の次のレースは 10:00 + (8 - s) × 5 分
const dueRows = () => ({
  programs: [1, 2, 3, 4, 5, 6, 7].flatMap((s) => [
    { race_date: D, race_stadium_number: s, race_number: 1, race_closed_at: `${D} 09:${String(10 + s).padStart(2, '0')}:00` },
    { race_date: D, race_stadium_number: s, race_number: 2, race_closed_at: `${D} ${addMin('10:00', (8 - s) * 5)}:00` },
  ]).concat([{ race_date: D, race_stadium_number: 8, race_number: 1, race_closed_at: `${D} 09:30:00` }]), // 8 は締切が全部過ぎた
});
const TEN = Date.UTC(2026, 11, 6, 1, 0, 0); // 10:00 JST
await t('1 回 CLOSE_TIMES_MAX_FETCH_PER_RUN（5）場まで、次のレースの締切が近い場から、1 件ずつ', async () => {
  Object.assign(R.box, { now: 0, step: 0, calls: [] });
  const sink = new Map();
  const out = plain(await R.refreshDueCloseTimes(dueRows(), D, TEN, sink));
  assert.deepStrictEqual(R.box.calls, ['7-2@20261206', '6-2@20261206', '5-2@20261206', '4-2@20261206', '3-2@20261206']);
  assert.deepStrictEqual(out, { due: 7, fetched: 5, failed: 0 });
  assert.deepStrictEqual([...sink.keys()], [7, 6, 5, 4, 3]);
});
await t('取り始めて 50 秒を過ぎたら、残りは取らない（1 ページ 20 秒かかる時は 3 ページ）', async () => {
  Object.assign(R.box, { now: 0, step: 20000, calls: [] });
  const out = plain(await R.refreshDueCloseTimes(dueRows(), D, TEN, new Map()));
  assert.deepStrictEqual(R.box.calls, ['7-2@20261206', '6-2@20261206', '5-2@20261206']);
  assert.deepStrictEqual(out, { due: 7, fetched: 3, failed: 0 });
});
await t('この回に読めた場・別の日の行・締切が全部過ぎた場は取らない', async () => {
  Object.assign(R.box, { now: 0, step: 0, calls: [] });
  const out = plain(await R.refreshDueCloseTimes(dueRows(), D, TEN, new Map([[7, ['09:00']], [6, ['09:00']], [5, ['09:00']]])));
  assert.deepStrictEqual(R.box.calls, ['4-2@20261206', '3-2@20261206', '2-2@20261206', '1-2@20261206']);
  assert.deepStrictEqual(out, { due: 4, fetched: 4, failed: 0 });
  // 23:00 に、翌日の行（0:30。2 時間の内）があっても取らない
  R.box.calls = [];
  const tomorrow = { programs: [{ race_date: '2026-12-07', race_stadium_number: 9, race_number: 1, race_closed_at: '2026-12-07 00:30:00' }] };
  const out2 = plain(await R.refreshDueCloseTimes(tomorrow, D, Date.UTC(2026, 11, 6, 14, 0, 0), new Map()));
  assert.deepStrictEqual([R.box.calls, out2], [[], { due: 0, fetched: 0, failed: 0 }], '翌日の行を取った');
});
await t('次のレースが 2 時間より先の場は取らない（夜中・開催の前・ナイターの午前）。ちょうど 2 時間は取る', async () => {
  Object.assign(R.box, { now: 0, step: 0, calls: [] });
  const far = { programs: [
    { race_date: D, race_stadium_number: 9, race_number: 1, race_closed_at: `${D} 12:01:00` },
    { race_date: D, race_stadium_number: 10, race_number: 1, race_closed_at: `${D} 12:00:00` },
    { race_date: D, race_stadium_number: 11, race_number: 1, race_closed_at: `${D} 15:00:00` },
  ] };
  const out = plain(await R.refreshDueCloseTimes(far, D, TEN, new Map()));
  assert.deepStrictEqual(R.box.calls, ['10-1@20261206']);
  assert.deepStrictEqual(out, { due: 1, fetched: 1, failed: 0 });
});

// =============================================================================================
// Worker の実物（cron・/api/*）
// =============================================================================================
// --- 時計（その日の JST の時刻で動かす）-----------------------------------------------------------
const RealDate = Date;
const jstDay = (ms) => new RealDate(ms + 9 * 3600e3).toISOString().slice(0, 10);
const DAY = jstDay(RealDate.now());
const YDAY = jstDay(RealDate.parse(`${DAY}T12:00:00+09:00`) - 86400e3);
const HD = DAY.replace(/-/g, '');
const at = (hhmm, day = DAY) => RealDate.parse(`${day}T${hhmm}:00+09:00`);
let clock = at('10:40');
class FakeDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(clock); else super(...a); }
  static now() { return clock; }
}
globalThis.Date = FakeDate;
const MIN = 60000;
const iso = (ms) => new RealDate(ms).toISOString();
const hmOf = (ms) => new RealDate(ms + 9 * 3600e3).toISOString().slice(11, 16);
// その場が「取り直す回」に当たる時刻（hhmm 以降で最初の 5 分の区切り。closeTimesDue と同じ式）
const dueAt = (sid, hhmm) => {
  let c = at(hhmm);
  while ((Math.floor(c / 300000) + sid) % 5 !== 0) c += 300000;
  return c;
};

// --- 取得元の差し替え ---------------------------------------------------------------------------
// 今日のページにする（見出しのリンクの日付を今日に。場を変える時は jcd も）。行の時刻はそのまま
const asToday = (html, fromHd, fromJcd = null, toJcd = null) => {
  let s = html.split('hd=' + fromHd).join('hd=' + HD);
  if (fromJcd) s = s.split('jcd=' + fromJcd + '&').join('jcd=' + toJcd + '&');
  return s;
};
let src;      // { official: 自前の番組表, eve, programs, previews, results }（null = 404）
let pages;    // { beforeinfo, racelist, raceresult }: (jcd, rno, hd) => 本文 | null (= 404) | Error（取得の失敗）
let hits;     // 公式サイトへ取りに行った先（'種類:jcd-rno@hd'）
let inflight; // 種類ごとの同時の取得数と、その最大
let maxInflight;
const respond = (v) => {
  if (v == null) return new Response('', { status: 404 });
  if (typeof v === 'string') return new Response(v, { status: 200 });
  return new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
};
globalThis.fetch = async (input) => {
  const u = String(input && input.url ? input.url : input);
  if (u.includes('boatrace.jp')) {
    const kind = (/\/race\/(\w+)\?/.exec(u) || [])[1] || 'other';
    const q = (k) => (new RegExp('[?&]' + k + '=(\\d+)').exec(u) || [])[1];
    hits.push(`${kind}:${q('jcd')}-${q('rno')}@${q('hd')}`);
    inflight[kind] = (inflight[kind] || 0) + 1;
    maxInflight[kind] = Math.max(maxInflight[kind] || 0, inflight[kind]);
    try {
      await new Promise((r) => setTimeout(r, 2));
      const f = pages[kind];
      const page = typeof f === 'function' ? f(q('jcd'), Number(q('rno')), q('hd')) : f;
      if (page instanceof Error) throw page;
      return page ? new Response(page, { status: 200 }) : new Response('', { status: 404 });
    } finally {
      inflight[kind]--;
    }
  }
  if (u.includes('raw.githubusercontent.com')) {
    if (u.endsWith('/data/programs/today.json')) return respond(src.official);
    if (u.endsWith('/data/schedule/programs_tomorrow.json')) return respond(src.eve);
    return new Response('', { status: 404 });
  }
  const kind = u.includes('/previews/') ? 'previews' : u.includes('/programs/') ? 'programs' : u.includes('/results/') ? 'results' : null;
  if (!kind) return new Response('', { status: 404 });
  return respond(src[kind]);
};
globalThis.caches = { default: { async match() { return undefined; }, async put() {} } };
const fetched = (kind) => hits.filter((h) => h.startsWith(kind + ':')).map((h) => h.slice(kind.length + 1));

// --- KV（読取の失敗を起こせる）------------------------------------------------------------------
function makeKV() {
  const store = new Map();
  const kv = {
    failGet: new Set(),
    gets: [],
    puts: [],
    async get(k) {
      kv.gets.push(k);
      if (kv.failGet.has(k)) throw new Error('KV GET failed: 503 Service Unavailable');
      const e = store.get(k);
      return e ? e.value : null;
    },
    async getWithMetadata(k) {
      kv.gets.push(k);
      if (kv.failGet.has(k)) throw new Error('KV GET failed: 503 Service Unavailable');
      const e = store.get(k);
      return e ? { value: e.value, metadata: e.meta } : { value: null, metadata: null };
    },
    async put(k, v, o) {
      store.set(k, { value: v, meta: (o && o.metadata) || null });
      kv.puts.push({ k, at: clock });
    },
    _store: store,
  };
  return kv;
}
const seed = (kv, key, data, ageMin) => {
  const when = iso(clock - ageMin * MIN);
  kv._store.set(key, { value: JSON.stringify({ updated_at: when, data }), meta: { hash: 'seed', wrote_at: when, src: 'cron' } });
};
const putCloseDoc = (kv, venues, extra = {}) =>
  kv._store.set('closetimes:today', { value: JSON.stringify(Object.assign({ race_date: DAY, writes: 0, venues }, extra)), meta: null });
const closeDoc = (kv) => JSON.parse(kv._store.get('closetimes:today').value);
const doc = (kv, key) => JSON.parse(kv._store.get(key).value);
const putsOf = (kv, key) => kv.puts.filter((p) => p.k === key);
const counts = (kv) => ({
  closetimes: putsOf(kv, 'closetimes:today').length,
  programs: putsOf(kv, 'programs:today').length,
  index: putsOf(kv, 'push:index').length,
});

// --- データの形 ---------------------------------------------------------------------------------
const boatsOf = (sid) => [1, 2, 3, 4, 5, 6].map((n) => ({ racer_boat_number: n, racer_number: 4000 + sid * 10 + n }));
const progRow = (sid, rno, hm, day = DAY) => ({
  race_date: day, race_stadium_number: sid, race_number: rno, race_closed_at: `${day} ${hm}:00`, race_title: 'テスト', boats: boatsOf(sid),
});
const venueRows = (sid, times, day = DAY) => times.map((hm, i) => progRow(sid, i + 1, hm, day));
// 自前の番組表（data/programs/today.json = 公式から取った分。取った時刻は updated_at）
const ownDoc = (rows, atHm, day = DAY) => ({ updated_at: iso(at(atHm, day)), race_date: day, programs: rows });
const pvRow = (sid, rno, ex) => ({
  race_date: DAY, race_stadium_number: sid, race_number: rno, race_wind: 0, race_wind_direction_number: 17, race_wave: 0,
  race_weather_number: 1, race_temperature: 0, race_water_temperature: 0,
  boats: [1, 2, 3, 4, 5, 6].map((n) => ({
    racer_boat_number: n, racer_weight: 52, racer_exhibition_time: ex ? 6.7 + n / 100 : 0,
    racer_course_number: ex ? n : null, racer_start_timing: ex ? 0.1 : null, racer_tilt_adjustment: 0,
  })),
});
const finished = (sid, rno) => ({
  race_date: DAY, race_stadium_number: sid, race_number: rno, race_technique_number: 1,
  boats: [1, 2, 3, 4, 5, 6].map((n) => ({ racer_boat_number: n, racer_place_number: n })),
  payouts: { trifecta: [{ combination: '1-2-3', payout: 1230 }] },
});
const closeTimesOf = (programsDoc, sid) => programsDoc.programs
  .filter((p) => p.race_stadium_number === sid && p.race_date === DAY)
  .sort((a, b) => a.race_number - b.race_number)
  .map((p) => p.race_closed_at.slice(11, 16));
// 通知の索引（push:index）の、その場の締切（分）。1R から順
const indexMinutesOf = (kv, sid) => JSON.parse(kv._store.get('push:index').value).r
  .filter((r) => r[0] === sid).sort((a, b) => a[1] - b[1]).map((r) => r[2]);
const minutesOf = (times) => times.map((hm) => Math.round(at(hm) / MIN));

let seq = 0;
async function load() {
  const url = pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'worker.js')).href + '?close_times=' + (++seq);
  return (await import(url)).default;
}
function makeCtx() {
  const waits = [];
  return { waitUntil(p) { waits.push(Promise.resolve(p).catch(() => {})); }, async settle() { while (waits.length) await waits.shift(); } };
}
const CRON = '*/5 23,0-13 * * *';
async function cron(worker, kv, ctx) {
  await worker.scheduled({ cron: CRON, scheduledTime: clock }, { BOATRACE_KV: kv }, ctx);
  await ctx.settle();
}
const pause = () => new Promise((r) => setTimeout(r, 30));
async function get(worker, kv, ctx, pathname) {
  const res = await worker.fetch(new Request('https://worker.example' + pathname), { BOATRACE_KV: kv }, ctx);
  const body = await res.json();
  await ctx.settle();
  await pause(); // 応答の後ろで書く分（serveFromKV の番組表の書込）を待つ
  return { status: res.status, body };
}
let logs = [];
const quiet = (fn) => async () => {
  const log = console.log, warn = console.warn, err = console.error;
  logs = [];
  console.log = console.warn = console.error = (...a) => { logs.push(a.map(String).join(' ')); };
  try { await fn(); } finally { console.log = log; console.warn = warn; console.error = err; }
};
const lastRefresh = () => {
  const line = logs.filter((l) => l.startsWith('refresh: ')).pop();
  return line ? JSON.parse(line.slice('refresh: '.length)) : null;
};

// 12/06 の唐津: 自前の番組表は 8:45 に取った分（朝の 22 分遅れのまま）。公式のページは 5R から間を詰めた後の時刻
function karatsu(hhmm = '10:40', ownAt = '08:45') {
  clock = at(hhmm);
  src = {
    official: ownDoc(venueRows(23, KARATSU_OWN_T), ownAt),
    eve: null,
    programs: { programs: [] },
    previews: { previews: [] },
    results: { results: [] },
  };
  const page = (jcd) => (jcd === '23' ? asToday(PAGE_KARATSU, '20261206') : null);
  pages = { beforeinfo: page, racelist: page, raceresult: null };
  hits = [];
  inflight = {};
  maxInflight = {};
  return makeKV();
}

// =============================================================================================
console.log('[cron: 展示を取ったページから読んで、番組表と通知の索引に重ねる（12/06 の唐津）]');
await t('10:40: 唐津の締切予定時刻を置き、番組表・通知の索引・アプリに届く番組表に重ねる', quiet(async () => {
  const kv = karatsu('10:40');
  const worker = await load();
  const ctx = makeCtx();
  await cron(worker, kv, ctx);
  assert.ok(fetched('beforeinfo').includes(`23-5@${HD}`), '5R（10:54）の展示を取りに行っていない');
  assert.deepStrictEqual(fetched('racelist'), [], '展示を取った場の出走表は取らない');
  const ct = closeDoc(kv);
  assert.strictEqual(ct.race_date, DAY);
  assert.strictEqual(ct.writes, 1);
  assert.deepStrictEqual(ct.venues, { 23: { at: iso(clock), t: KARATSU_PAGE_T } });
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 23), KARATSU_PAGE_T, '番組表の KV');
  assert.deepStrictEqual(indexMinutesOf(kv, 23), minutesOf(KARATSU_PAGE_T), '通知の索引');
  const r = await get(worker, kv, ctx, '/api/programs');
  assert.deepStrictEqual(closeTimesOf(r.body, 23), KARATSU_PAGE_T, 'アプリに届く番組表');
  const out = lastRefresh().close_times;
  assert.deepStrictEqual([out.read, out.pages, out.changed, out.wrote, out.applied, out.venues, out.writes], [true, 1, 1, true, 8, 1, 1]);
}));
await t('10:50: 同じ時刻をもう一度読んでも、置き場・番組表・通知の索引を書き直さない（展示の窓は置いた時刻で見る）', quiet(async () => {
  const kv = karatsu('10:40');
  const worker = await load();
  const ctx = makeCtx();
  await cron(worker, kv, ctx);
  const before = counts(kv);
  clock = at('10:50');
  hits = [];
  await cron(worker, kv, ctx);
  assert.ok(fetched('beforeinfo').includes(`23-6@${HD}`), '6R（番組表 11:24 → 11:18）の展示の窓は 10:48 から');
  const out = lastRefresh().close_times;
  assert.deepStrictEqual([out.pages, out.changed, out.applied], [1, 0, 8]);
  assert.deepStrictEqual(counts(kv), before, '同じ中身を書いた');
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 23), KARATSU_PAGE_T);
}));
await t('場が番組表の時刻に戻した: 置き場から消し、番組表と通知の索引も元の時刻に戻す', quiet(async () => {
  const kv = karatsu('10:40');
  const worker = await load();
  const ctx = makeCtx();
  await cron(worker, kv, ctx);
  clock = at('10:50');
  hits = [];
  const back = (jcd) => (jcd === '23' ? asToday(withTimes(PAGE_KARATSU, KARATSU_OWN_T), '20261206') : null);
  pages = { beforeinfo: back, racelist: back, raceresult: null };
  await cron(worker, kv, ctx);
  assert.deepStrictEqual(closeDoc(kv).venues, {});
  assert.strictEqual(closeDoc(kv).writes, 2);
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 23), KARATSU_OWN_T);
  assert.deepStrictEqual(indexMinutesOf(kv, 23), minutesOf(KARATSU_OWN_T));
}));

console.log('[自前の番組表を後から取り直した時]');
const OWN_1100 = KARATSU_PAGE_T.map((hm, i) => (i >= 8 ? addMin(hm, 10) : hm)); // 11:00 に取った番組表（9R から 10 分遅れ）
await t('番組表のほうが新しい間は番組表を使う。場のページを読んで同じ時刻なら、置き場から消す', quiet(async () => {
  const kv = karatsu('10:40');
  const worker = await load();
  const ctx = makeCtx();
  await cron(worker, kv, ctx);
  src.official = ownDoc(venueRows(23, OWN_1100), '11:00');
  clock = at('11:05');
  pages = { beforeinfo: null, racelist: null, raceresult: null }; // この回は場のページを読めない
  await cron(worker, kv, ctx);
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 23), OWN_1100, '10:40 に読んだ時刻で、11:00 の番組表を上書きした');
  assert.deepStrictEqual(Object.keys(closeDoc(kv).venues), ['23'], '読めていないのに消した');
  clock = at('11:10');
  const same = (jcd) => (jcd === '23' ? asToday(withTimes(PAGE_KARATSU, OWN_1100), '20261206') : null);
  pages = { beforeinfo: same, racelist: same, raceresult: null };
  await cron(worker, kv, ctx);
  assert.deepStrictEqual(closeDoc(kv).venues, {});
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 23), OWN_1100);
}));
await t('番組表を取った後に場がまた変えた時は、読んだ時刻を付け直して重ねる', quiet(async () => {
  const kv = karatsu('10:40');
  const worker = await load();
  const ctx = makeCtx();
  await cron(worker, kv, ctx);
  src.official = ownDoc(venueRows(23, OWN_1100), '11:00');
  clock = at('11:10');
  const later = OWN_1100.map((hm, i) => (i >= 10 ? addMin(hm, 5) : hm));
  const page = (jcd) => (jcd === '23' ? asToday(withTimes(PAGE_KARATSU, later), '20261206') : null);
  pages = { beforeinfo: page, racelist: page, raceresult: null };
  await cron(worker, kv, ctx);
  assert.deepStrictEqual(closeDoc(kv).venues, { 23: { at: iso(at('11:10')), t: later } });
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 23), later);
  assert.deepStrictEqual(indexMinutesOf(kv, 23), minutesOf(later));
}));

console.log('[書込の上限・日付・置き場を読めない時]');
await t('1 日 48 回まで（49 回目は書かず、番組表にも重ねない）', quiet(async () => {
  const kv = karatsu('10:40');
  putCloseDoc(kv, {}, { writes: 48 });
  const worker = await load();
  await cron(worker, kv, makeCtx());
  assert.strictEqual(putsOf(kv, 'closetimes:today').length, 0);
  const out = lastRefresh().close_times;
  assert.deepStrictEqual([out.changed, out.wrote, out.capped], [1, false, true]);
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 23), KARATSU_OWN_T);
}));
await t('前の日の置き場は使わず、今日の分として数え直す（壊れた中身も同じ）', quiet(async () => {
  const kv = karatsu('10:40');
  const other = KARATSU_OWN_T.map((hm) => addMin(hm, 30));
  putCloseDoc(kv, { 23: { at: iso(at('10:00', YDAY)), t: other } }, { race_date: YDAY, writes: 48 });
  pages = { beforeinfo: null, racelist: null, raceresult: null };
  const worker = await load();
  const ctx = makeCtx();
  await cron(worker, kv, ctx);
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 23), KARATSU_OWN_T, '前の日の時刻を重ねた');
  const page = (jcd) => (jcd === '23' ? asToday(PAGE_KARATSU, '20261206') : null);
  pages = { beforeinfo: page, racelist: page, raceresult: null };
  clock = at('10:45');
  await cron(worker, kv, ctx);
  assert.deepStrictEqual([closeDoc(kv).race_date, closeDoc(kv).writes], [DAY, 1]);
  assert.deepStrictEqual(closeDoc(kv).venues[23].t, KARATSU_PAGE_T);
  const kv2 = karatsu('10:40');
  kv2._store.set('closetimes:today', { value: '{"race_date":', meta: null });
  await cron(await load(), kv2, makeCtx());
  assert.strictEqual(lastRefresh().close_times.read, true);
  assert.deepStrictEqual([closeDoc(kv2).writes, Object.keys(closeDoc(kv2).venues)], [1, ['23']]);
}));
await t('置き場を読めない回は重ねず、番組表と通知の索引を書かない（重ねた時刻を元に戻さない）。次の回に元どおり', quiet(async () => {
  const kv = karatsu('10:40');
  const worker = await load();
  const ctx = makeCtx();
  await cron(worker, kv, ctx);
  const before = counts(kv);
  kv.failGet.add('closetimes:today');
  clock = at('10:50');
  await cron(worker, kv, ctx);
  const out = lastRefresh();
  assert.strictEqual(out.close_times.read, false);
  assert.strictEqual(out.programs.kv_write_skipped, true);
  assert.deepStrictEqual(counts(kv), before, '読めない回に書いた');
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 23), KARATSU_PAGE_T);
  assert.deepStrictEqual(indexMinutesOf(kv, 23), minutesOf(KARATSU_PAGE_T));
  assert.ok(putsOf(kv, 'health:heartbeat').length >= 2, 'cron の生存記録は書く');
  kv.failGet.clear();
  clock = at('10:55');
  await cron(worker, kv, ctx);
  assert.strictEqual(lastRefresh().close_times.read, true);
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 23), KARATSU_PAGE_T);
}));
await t('番組表が今日の分でない間（朝、上流が前日のまま）は、置き場を読まない', quiet(async () => {
  const kv = karatsu('07:00');
  src.official = ownDoc(venueRows(23, KARATSU_OWN_T, YDAY), '20:00', YDAY);
  src.programs = { programs: venueRows(23, KARATSU_OWN_T, YDAY) };
  putCloseDoc(kv, { 23: { at: iso(at('06:00')), t: KARATSU_PAGE_T } });
  await cron(await load(), kv, makeCtx());
  assert.ok(!kv.gets.includes('closetimes:today'));
  assert.strictEqual(lastRefresh().close_times, undefined);
  assert.deepStrictEqual(doc(kv, 'programs:today').data.programs.map((p) => p.race_closed_at.slice(11, 16)), KARATSU_OWN_T);
}));

console.log('[展示を取らなかった場: 出走表を取り直す]');
// 11 時台、鳴門 (14) と同じ組（番号を 5 で割った余りが 4）の場: 4・9・19・24。別の組の場: 10。締切が全部過ぎた場: 3。
//   展示はどの場も取ってある（上流の previews）。ただし 4 の 2R（20 分後）だけ展示がまだ無く、直前情報を取る。
function quietDay() {
  clock = dueAt(14, '11:00');
  const hm = (d) => hmOf(clock + d * MIN);
  const rows = [
    progRow(4, 1, hm(-50)), progRow(4, 2, hm(20)),
    progRow(9, 1, hm(-60)), progRow(9, 2, hm(35)), progRow(9, 3, hm(65)),
    progRow(14, 2, hm(50)), progRow(19, 2, hm(45)), progRow(24, 2, hm(60)),
    progRow(10, 2, hm(38)),
    progRow(3, 1, hm(-40)), progRow(3, 2, hm(-10)),
  ];
  src = {
    official: ownDoc(rows, '08:45'),
    eve: null,
    programs: { programs: [] },
    previews: { previews: rows.map((p) => pvRow(p.race_stadium_number, p.race_number, !(p.race_stadium_number === 4 && p.race_number === 2))) },
    results: { results: [] },
  };
  const page = (jcd) => asToday(PAGE_NARUTO_LIST, '20261129', '14', jcd);
  pages = { beforeinfo: page, racelist: page, raceresult: null };
  hits = [];
  inflight = {};
  maxInflight = {};
  return makeKV();
}
await t('場の組ごとに 25 分に 1 回、組の全部を、次のレースの締切が近い場から 1 件ずつ取る（展示を取った場・締切が過ぎた場・別の組の場は取らない）', quiet(async () => {
  const kv = quietDay();
  // 4 の 2R の直前情報には展示がある（唐津のページを 4 の場のページにしたもの）。展示を書いた後で出走表を取ること
  pages.beforeinfo = (jcd) => asToday(PAGE_KARATSU, '20261206', '23', jcd);
  const list = pages.racelist;
  let previewPutsAtFirstList = null;
  pages.racelist = (jcd) => {
    if (previewPutsAtFirstList == null) previewPutsAtFirstList = putsOf(kv, 'previews:today').length;
    return list(jcd);
  };
  await cron(await load(), kv, makeCtx());
  assert.deepStrictEqual(fetched('beforeinfo'), [`04-2@${HD}`], '展示を取るのは 4 の 2R だけ');
  assert.strictEqual(lastRefresh().previews.kv_ok, true);
  assert.strictEqual(previewPutsAtFirstList, 2, '取った展示を書く前に、出走表を取りに行った（最初の書込 + 展示を足した書込）');
  assert.deepStrictEqual(fetched('racelist'), [`09-2@${HD}`, `19-2@${HD}`, `14-2@${HD}`, `24-2@${HD}`],
    '9（35 分後）→ 19（45 分後）→ 14（50 分後）→ 24（60 分後）');
  assert.strictEqual(maxInflight.racelist, 1, '出走表を同時に取った');
  const out = lastRefresh().close_times;
  assert.deepStrictEqual([out.pages, out.due, out.fetched, out.failed], [1, 4, 4, 0]);
  assert.deepStrictEqual(Object.keys(closeDoc(kv).venues).sort(), ['14', '19', '24', '4', '9']);
  assert.deepStrictEqual(closeDoc(kv).venues[9].t, NARUTO_PAGE_T);
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 9), NARUTO_PAGE_T.slice(0, 3));
}));
await t('同じ組の場は 25 分に 1 回（5 分後の回は別の組。10 の組は 20 分後の回）', quiet(async () => {
  const kv = quietDay();
  const worker = await load();
  const ctx = makeCtx();
  await cron(worker, kv, ctx);
  clock += 5 * MIN;
  hits = [];
  await cron(worker, kv, ctx);
  assert.deepStrictEqual(fetched('racelist'), [], '5 分後の回は、番号を 5 で割った余りが 3 の組（この日は締切が全部過ぎた 3 だけ）');
  clock += 15 * MIN;
  hits = [];
  await cron(worker, kv, ctx);
  assert.deepStrictEqual(fetched('racelist'), [`10-2@${HD}`]);
}));
await t('取れなかった・別の日のページは置き場を変えない（取れなかった数を残す）', quiet(async () => {
  const kv = quietDay();
  pages.racelist = (jcd) => {
    if (jcd === '09') return null; // 404
    if (jcd === '19') return new Error('network'); // 取得の失敗
    return PAGE_NARUTO_LIST.split('jcd=14&').join(`jcd=${jcd}&`); // 11/29 のページのまま
  };
  pages.beforeinfo = null;
  await cron(await load(), kv, makeCtx());
  const out = lastRefresh().close_times;
  assert.deepStrictEqual([out.pages, out.due, out.fetched, out.failed, out.changed], [0, 5, 3, 2, 0]);
  assert.strictEqual(putsOf(kv, 'closetimes:today').length, 0);
}));

console.log('[ほかの経路も、置いてある時刻を使う]');
// 注: この経路の KV への書込は、応答の後ろで待たずに行う（以前から。ctx.waitUntil を使っていない）。実際の実行環境
//   (workerd / miniflare) では書かれずに終わる（2026-12-08 に確かめた。直す前の Worker も同じ）。ここで見ているのは、
//   書くなら重ねた番組表を書くこと・置き場を読めない時は書かないこと。番組表の KV は定期更新が書く。
await t('/api/programs: KV が古いと判定された時の経路も重ねて返し、重ねた番組表を書く。置き場を読めない時は書かない', quiet(async () => {
  const kv = karatsu('10:40');
  seed(kv, 'programs:today', src.official, 20);
  putCloseDoc(kv, { 23: { at: iso(at('10:30')), t: KARATSU_PAGE_T } });
  const r = await get(await load(), kv, makeCtx(), '/api/programs');
  assert.strictEqual(r.body._source, 'live');
  assert.deepStrictEqual(closeTimesOf(r.body, 23), KARATSU_PAGE_T);
  assert.deepStrictEqual(closeTimesOf(doc(kv, 'programs:today').data, 23), KARATSU_PAGE_T, '重ねた番組表を書いていない');
  const kv2 = karatsu('10:40');
  seed(kv2, 'programs:today', src.official, 20);
  kv2.failGet.add('closetimes:today');
  const r2 = await get(await load(), kv2, makeCtx(), '/api/programs');
  assert.deepStrictEqual(closeTimesOf(r2.body, 23), KARATSU_OWN_T);
  assert.deepStrictEqual(putsOf(kv2, 'programs:today'), [], '重ねていない番組表を書いた');
}));
// 13:55: 唐津 12R は番組表 14:42 → 置いた時刻 14:20。展示の窓は 13:50 から（番組表のままなら 14:12 から）
const previewsTo11 = () => ({ previews: [...Array(12)].map((_, i) => pvRow(23, i + 1, i < 11)) });
await t('cron: 展示を取りに行く時間帯も、置いてある時刻で見る（13:55 に唐津 12R）', quiet(async () => {
  const kv = karatsu('13:55');
  src.previews = previewsTo11();
  putCloseDoc(kv, { 23: { at: iso(at('13:30')), t: KARATSU_PAGE_T } });
  await cron(await load(), kv, makeCtx());
  assert.deepStrictEqual(fetched('beforeinfo'), [`23-12@${HD}`]);
  const kv2 = karatsu('13:55');
  src.previews = previewsTo11();
  pages.racelist = null;
  await cron(await load(), kv2, makeCtx());
  assert.deepStrictEqual(fetched('beforeinfo'), [], '置き場が無いのに 12R を取った');
}));
await t('/api/previews: KV が古い時のその場の展示の補完も、置いてある時刻で見る', quiet(async () => {
  const kv = karatsu('13:55');
  src.previews = previewsTo11();
  seed(kv, 'previews:today', previewsTo11(), 20);
  putCloseDoc(kv, { 23: { at: iso(at('13:30')), t: KARATSU_PAGE_T } });
  await get(await load(), kv, makeCtx(), '/api/previews');
  assert.deepStrictEqual(fetched('beforeinfo'), [`23-12@${HD}`]);
  const kv2 = karatsu('13:55');
  src.previews = previewsTo11();
  seed(kv2, 'previews:today', previewsTo11(), 20);
  await get(await load(), kv2, makeCtx(), '/api/previews');
  assert.deepStrictEqual(fetched('beforeinfo'), []);
}));
await t('/api/results: KV が古い時のその場の結果の補完も、置いてある時刻で見る（14:25 に唐津 12R）', quiet(async () => {
  const fin11 = () => ({ results: [...Array(11)].map((_, i) => finished(23, i + 1)) });
  const kv = karatsu('14:25');
  src.results = fin11();
  seed(kv, 'results:today', fin11(), 20);
  putCloseDoc(kv, { 23: { at: iso(at('14:00')), t: KARATSU_PAGE_T } });
  await get(await load(), kv, makeCtx(), '/api/results');
  assert.deepStrictEqual(fetched('raceresult'), [`23-12@${HD}`], '12R（14:20 締切）の結果を取りに行っていない');
  const kv2 = karatsu('14:25');
  src.results = fin11();
  seed(kv2, 'results:today', fin11(), 20);
  await get(await load(), kv2, makeCtx(), '/api/results');
  assert.deepStrictEqual(fetched('raceresult'), [], '番組表のまま（14:42）なら、結果の時間帯は 14:45 から');
}));

globalThis.Date = RealDate;
console.log(`\n合計: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
