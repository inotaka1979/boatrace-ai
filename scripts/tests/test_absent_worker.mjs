/**
 * 欠場の印（Worker 側）
 *
 * 2026-11-29 の利用者の報告「選手が欠場となった場合でも予想に欠場になった選手が入っている」。
 *   欠場の艇は、公式の直前情報ページで tbody の class に is-miss が付く（展示タイムなどの欄は空白で、スタート展示の
 *   表にも出ない）。Worker の読み取りはこれを見ておらず、欠場の艇にも進入 = 枠番を入れていた
 *   （1 号艇が欠場だと、1 号艇と 2 号艇の両方が「進入 1」になる）。
 *
 *   - parseBeforeinfoHTML: 欠場の艇に absent、進入は null
 *   - parseBeforeinfoAbsent: 欠場の艇番（展示の前のページでも読める）
 *   - cron の補完 / /beforeinfo-proxy: previews の艇に racer_absent を付ける。展示の前でも付ける
 *   - 上流の行に置き換わっても印を引き継ぐ
 *   - 締切前通知の索引に、欠場の艇（番組表の racer_absent）を入れない
 *
 * フィクスチャは実ページ（2026-11-29。3 レースとも公式で欠場を確認済み）:
 *   beforeinfo_naruto_R12_absent1.html / beforeinfo_miyajima_R08_absent2.html / beforeinfo_wakamatsu_R08_absent6.html
 *   absent_races.json（同じ 3 レースの本番の応答。アプリ側の test_absent_boats.js と共通）
 * 展示の前で is-miss の付いたページは、実物を取れていない（欠場は 1 日に 2〜3 レース）。出走表ページには
 * 展示と無関係に is-miss が付いているので、同じ形で付くものとして、展示前の実ページに is-miss を足して作る。
 *
 *   node scripts/tests/test_absent_worker.mjs
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 時刻に依存しないよう、テスト全体を「その日の 10:00 (JST)」に固定する（test_preview_weather.mjs と同じ）
const RealDate = Date;
const FIXED_NOW = RealDate.parse(new RealDate(RealDate.now() + 9 * 3600e3).toISOString().slice(0, 10) + 'T10:00:00+09:00');
class FixedDate extends RealDate {
  constructor(...a) {
    if (a.length === 0) super(FIXED_NOW);
    else super(...a);
  }
  static now() {
    return FIXED_NOW;
  }
}
globalThis.Date = FixedDate;

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIX = path.join(ROOT, 'scripts', 'tests', 'fixtures');
const read = (f) => fs.readFileSync(path.join(FIX, f), 'utf8');
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', e.message); fail++; }
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const clone = plain;

const PAGES = {
  '14-12': read('beforeinfo_naruto_R12_absent1.html'),
  '17-8': read('beforeinfo_miyajima_R08_absent2.html'),
  '20-8': read('beforeinfo_wakamatsu_R08_absent6.html'),
};
const PAGE_NORMAL = read('beforeinfo_naruto_R01.html'); // 6 艇そろい（2026-11-27 鳴門 1R）
const PAGE_PRE = read('beforeinfo_kiryu_R12_pre.html'); // 展示の前（2026-11-27 桐生 12R）
const AB = JSON.parse(read('absent_races.json'));
// 公式ページに載っている値（展示タイム・進入・ST。F は負の値）
const OFFICIAL = {
  '14-12': { absent: 1, boats: { 2: [6.89, 1, 0.07], 3: [6.99, 2, 0.09], 4: [6.91, 3, 0.04], 5: [7.02, 4, -0.03], 6: [6.87, 5, -0.08] } },
  '17-8': { absent: 2, boats: { 1: [6.84, 1, 0], 3: [6.78, 2, 0.19], 4: [6.76, 3, 0.06], 5: [6.7, 4, 0.13], 6: [6.83, 5, -0.08] } },
  '20-8': { absent: 6, boats: { 1: [6.81, 1, -0.01], 2: [6.84, 2, 0.04], 3: [6.8, 3, -0.03], 4: [6.8, 4, 0.01], 5: [6.86, 5, -0.01] } },
};
// 展示の前のページに is-miss を足す（n 番目の艇の tbody）
function withMiss(html, boatNumbers) {
  let i = 0;
  const out = html.replace(/<tbody class="is-fs12 ?">/g, (m) => {
    i++;
    return boatNumbers.indexOf(i) >= 0 ? '<tbody class="is-fs12 is-miss">' : m;
  });
  assert.strictEqual(i, 6, 'フィクスチャの tbody が 6 つでない');
  return out;
}
const PAGE_PRE_MISS3 = withMiss(PAGE_PRE, [3]);

// --- 関数単位: worker.js から関数を抜き出して vm で動かす ---------------------------------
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
function extractConst(name) {
  const m = new RegExp('const ' + name + ' = [\\s\\S]*?;\\n').exec(SRC);
  if (!m) throw new Error('定数が無い: ' + name);
  return m[0];
}
const ctx = {};
vm.createContext(ctx);
vm.runInContext(
  [
    extractConst('PREVIEW_BOAT_MERGED_MARK'), extractConst('PREVIEW_WEATHER_FIELDS'),
    extractFn('stripTags'), extractFn('parseBeforeinfoHTML'), extractFn('parseBeforeinfoAbsent'),
    extractFn('applyBeforeinfoAbsent'), extractFn('normalizePreviewBoats'), extractFn('isValidPreviewsShape'),
    extractFn('normalizePreviewsDoc'), extractFn('hasPreviewWeather'), extractFn('exhibitionCount'),
    extractConst('PREVIEW_BOAT_WORKER_FIELDS'), extractFn('carryWorkerBoatFields'),
    extractFn('carryRicherExhibitions'), extractFn('mergePreviewsBoatsFrom'),
  ].join('\n') +
    '\nthis.F = { parseBeforeinfoHTML, parseBeforeinfoAbsent, applyBeforeinfoAbsent, normalizePreviewBoats,' +
    ' normalizePreviewsDoc, carryRicherExhibitions, carryWorkerBoatFields, mergePreviewsBoatsFrom, PREVIEW_BOAT_WORKER_FIELDS };',
  ctx
);
const F = ctx.F;

console.log('[parseBeforeinfoHTML: 実ページ 3 枚（1 号艇・2 号艇・6 号艇が欠場）]');
for (const key of Object.keys(PAGES)) {
  await t(key + ': 欠場の艇は absent・進入 null。ほかの 5 艇は公式ページの値（展示タイム・進入・ST）', () => {
    const got = plain(F.parseBeforeinfoHTML(PAGES[key]));
    const want = OFFICIAL[key];
    assert.deepStrictEqual(Object.keys(got), ['1', '2', '3', '4', '5', '6']);
    const ab = got[want.absent];
    assert.strictEqual(ab.absent, true);
    assert.deepStrictEqual([ab.exhibition_time, ab.course, ab.start_timing], [0, null, null]);
    for (const bn of Object.keys(want.boats)) {
      const b = got[bn];
      assert.deepStrictEqual([b.exhibition_time, b.course, b.start_timing], want.boats[bn], bn + ' 号艇');
      assert.ok(!('absent' in b), bn + ' 号艇に absent');
    }
    // 同じ進入の艇が 2 つ無い（直す前は、欠場の艇にも枠番が入って重なっていた）
    const courses = Object.values(got).map((b) => b.course).filter((c) => c != null);
    assert.deepStrictEqual(courses.slice().sort(), [1, 2, 3, 4, 5]);
  });
}
await t('上流 (openapi) の行と、出走する 5 艇の値が一致する（別々に読んだ 2 つの取得元。フィクスチャは本番の応答）', () => {
  for (const key of ['14-12', '17-8']) {
    const [sid, rno] = key.split('-').map(Number);
    const up = AB.previews_upstream.find((r) => r.race_stadium_number === sid && r.race_number === rno);
    const got = plain(F.parseBeforeinfoHTML(PAGES[key]));
    for (const ub of up.boats) {
      const b = got[ub.racer_boat_number];
      assert.deepStrictEqual(
        [b.exhibition_time, b.course, b.start_timing],
        [ub.racer_exhibition_time, ub.racer_course_number, ub.racer_start_timing],
        key + ' ' + ub.racer_boat_number + ' 号艇'
      );
    }
  }
});
await t('6 艇そろったページは、これまでと同じ（absent の欄は無い・進入は 1〜6）/ 展示の前は null', () => {
  const got = plain(F.parseBeforeinfoHTML(PAGE_NORMAL));
  assert.deepStrictEqual(Object.values(got).map((b) => b.course), [1, 2, 3, 4, 5, 6]);
  Object.values(got).forEach((b) => assert.ok(!('absent' in b)));
  assert.strictEqual(F.parseBeforeinfoHTML(PAGE_PRE), null);
  assert.strictEqual(F.parseBeforeinfoHTML(PAGE_PRE_MISS3), null, '展示の前は、欠場の艇がいても展示は「まだ」');
});
await t('スタート展示の表にいない艇（欠場ではない）は、従来どおり進入 = 枠番 / 似た名前の class は欠場にしない', () => {
  // 鳴門 12R のページから is-miss を外す = 「展示タイムもスタート展示も無いが、欠場の印は無い艇」
  for (const cls of ['is-fs12 ', 'is-fs12 is-missing', 'is-fs12 xis-miss', 'is-fs12 is-miss2']) {
    const html = PAGES['14-12'].replace('is-fs12 is-miss', cls);
    const got = plain(F.parseBeforeinfoHTML(html));
    assert.strictEqual(got[1].course, 1, cls);
    assert.ok(!('absent' in got[1]), cls);
  }
  // class の並びが逆（出走表ページの並び）でも欠場と読む
  const rev = plain(F.parseBeforeinfoHTML(PAGES['14-12'].replace('is-fs12 is-miss', 'is-miss is-fs12')));
  assert.deepStrictEqual([rev[1].absent, rev[1].course], [true, null]);
});

console.log('[parseBeforeinfoAbsent: 欠場の艇番]');
await t('実ページ: [1] / [2] / [6]。そろったページ・展示の前のページは []', () => {
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(PAGES['14-12'])), [1]);
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(PAGES['17-8'])), [2]);
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(PAGES['20-8'])), [6]);
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(PAGE_NORMAL)), []);
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(PAGE_PRE)), []);
});
await t('展示の前のページでも読める（展示前の実ページに is-miss を足した形）/ 2 艇欠場は小さい順', () => {
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(PAGE_PRE_MISS3)), [3]);
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(withMiss(PAGE_PRE, [6, 2]))), [2, 6]);
});
await t('class の並び・似た名前・壊れた入力', () => {
  const body = (n) => '<tr><td class="is-boatColor' + n + '">' + n + '</td><td>x</td></tr>';
  const tb = (cls, n) => '<tbody class="' + cls + '">' + body(n) + '</tbody>';
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(tb('is-miss is-fs12', 4))), [4], '出走表ページの並び');
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(tb('is-fs12 is-miss', 5) + tb('is-fs12 is-miss', 5))), [5], '同じ艇は 1 回');
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(tb('is-fs12 is-miss', 5) + tb('is-fs12', 3) + tb('is-fs12 is-miss', 2))), [2, 5], 'ページの並びによらず小さい順');
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(tb('is-fs12 is-missing', 1) + tb('is-fs12 xis-miss', 2) + tb('is-fs12 is-miss2', 3))), [], '似た名前の class');
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(tb('is-miss', 1))), [], 'is-fs12 の無い tbody は艇の行ではない');
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(tb('is-fs12 is-miss', 7) + tb('is-fs12 is-miss', 0) + '<tbody class="is-fs12 is-miss"></tbody>')), [], '艇番が 1〜6 でない・td が無い');
  assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(tb('is-fs12 is-miss', '３'))), [], '全角の数字は読まない（公式の直前情報は半角）');
  for (const bad of [null, undefined, '', 12, {}, []]) assert.deepStrictEqual(plain(F.parseBeforeinfoAbsent(bad)), [], String(bad));
});

console.log('[applyBeforeinfoAbsent: previews の行に印を書く]');
const upRow = (sid, rno) => ({
  race_date: TODAY(), race_stadium_number: sid, race_number: rno,
  race_wind: 0, race_wind_direction_number: null, race_wave: 0, race_weather_number: null, race_temperature: 0, race_water_temperature: 0,
  boats: [1, 2, 3, 4, 5, 6].map((n) => ({ racer_boat_number: n, racer_course_number: null, racer_start_timing: null, racer_weight: 0, racer_weight_adjustment: 0, racer_exhibition_time: 0, racer_tilt_adjustment: 0 })),
});
function TODAY() {
  return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
}
await t('艇番をキーにした行: その艇だけに racer_absent。新しく付いた数を返す（2 回目は 0）', () => {
  const row = F.normalizePreviewsDoc({ previews: [upRow(14, 12)] }).previews[0];
  assert.strictEqual(F.applyBeforeinfoAbsent(row, [1]), 1);
  assert.strictEqual(row.boats[1].racer_absent, true);
  for (let n = 2; n <= 6; n++) assert.ok(!('racer_absent' in row.boats[n]));
  assert.strictEqual(row.boats[1].racer_course_number, null, 'ほかの欄は変えない');
  assert.strictEqual(F.applyBeforeinfoAbsent(row, [1]), 0);
  assert.strictEqual(F.applyBeforeinfoAbsent(row, [1, 4]), 1);
  assert.strictEqual(row.boats[4].racer_absent, true);
});
await t('配列のままの行・boats の無い行でも、艇番どおりに書ける / 範囲外・空の指定は何もしない', () => {
  const raw = upRow(17, 8);
  assert.strictEqual(F.applyBeforeinfoAbsent(raw, [2]), 1);
  assert.ok(!Array.isArray(raw.boats));
  assert.strictEqual(raw.boats[2].racer_absent, true);
  assert.strictEqual(raw.boats[2].racer_boat_number, 2);
  const empty = { race_stadium_number: 1, race_number: 1, boats: {} };
  assert.strictEqual(F.applyBeforeinfoAbsent(empty, [6]), 1);
  assert.deepStrictEqual(plain(empty.boats), { 6: { racer_boat_number: 6, racer_absent: true } });
  const none = { race_stadium_number: 1, race_number: 1 };
  assert.strictEqual(F.applyBeforeinfoAbsent(none, [3]), 1);
  assert.strictEqual(none.boats[3].racer_absent, true);
  for (const bad of [[], null, undefined, 'x', [0], [7], ['a']]) {
    const r = F.normalizePreviewsDoc({ previews: [upRow(1, 1)] }).previews[0];
    assert.strictEqual(F.applyBeforeinfoAbsent(r, bad), 0, JSON.stringify(bad));
    assert.ok(!Object.values(r.boats).some((b) => 'racer_absent' in b));
  }
  assert.strictEqual(F.applyBeforeinfoAbsent(null, [1]), 0);
});

console.log('[引き継ぎ: 上流の行に置き換わっても印を残す]');
await t('上流の行のほうが展示が多い / 同じ時: 艇ごとに racer_absent を引き継ぐ', () => {
  assert.ok(Array.from(F.PREVIEW_BOAT_WORKER_FIELDS).includes('racer_absent'));
  // 前回の KV: 展示の前に欠場の印だけ付いた行。今回: 上流の行（5 艇に展示）
  const old = F.normalizePreviewsDoc({ previews: [upRow(14, 12)] });
  F.applyBeforeinfoAbsent(old.previews[0], [1]);
  const up = clone(AB.previews_upstream[0]);
  up.race_date = TODAY();
  const target = F.normalizePreviewsDoc({ previews: [up] });
  assert.strictEqual(F.carryRicherExhibitions(target, old), 0);
  const r = target.previews[0];
  assert.strictEqual(r.boats[1].racer_absent, true);
  assert.strictEqual(r.boats[2].racer_exhibition_time, 6.89, '上流の展示はそのまま');
  for (let n = 2; n <= 6; n++) assert.ok(!('racer_absent' in r.boats[n]));
});
await t('前回の行のほうが展示が多い時は、前回の艇データごと使う（印も残る）', () => {
  const old = F.normalizePreviewsDoc({ previews: [Object.assign(clone(AB.previews_upstream[0]), { race_date: TODAY() })] });
  F.applyBeforeinfoAbsent(old.previews[0], [1]);
  const target = F.normalizePreviewsDoc({ previews: [upRow(14, 12)] });
  assert.strictEqual(F.carryRicherExhibitions(target, old), 1);
  assert.strictEqual(target.previews[0].boats[1].racer_absent, true);
  assert.strictEqual(target.previews[0].boats[6].racer_exhibition_time, 6.87);
});
await t('別の日の行からは引き継がない / 上流が壊れている時（番組表から作り直す経路）も印を残す', () => {
  const old = F.normalizePreviewsDoc({ previews: [Object.assign(upRow(14, 12), { race_date: '2000-01-01' })] });
  F.applyBeforeinfoAbsent(old.previews[0], [1]);
  const target = F.normalizePreviewsDoc({ previews: [upRow(14, 12)] });
  F.carryRicherExhibitions(target, old);
  assert.ok(!('racer_absent' in target.previews[0].boats[1]), '前日の印を持ち越した');
  const old2 = F.normalizePreviewsDoc({ previews: [upRow(14, 12)] });
  F.applyBeforeinfoAbsent(old2.previews[0], [1]);
  const synth = { previews: [{ race_date: TODAY(), race_stadium_number: 14, race_number: 12, boats: {} }] };
  F.mergePreviewsBoatsFrom(synth, old2);
  assert.strictEqual(synth.previews[0].boats[1].racer_absent, true);
});

// --- 通し: 実モジュールを import し、cron / HTTP を KV 付きで回す ------------------------------
globalThis.caches = { default: { async match() { return undefined; }, async put() {} } };
const jstClose = (minFromNow) => {
  const d = new Date(Date.now() + 9 * 3600e3 + minFromNow * 60e3);
  return d.toISOString().slice(0, 10) + ' ' + d.toISOString().slice(11, 19);
};
let upstreamPreviews = { previews: [] };
let officialPage = { status: 200, body: PAGE_PRE };
let officialHits = [];
let programBoats = [];
const PROGRAMS = () => ({
  programs: [
    { race_stadium_number: 14, race_number: 12, race_date: TODAY(), race_closed_at: jstClose(10), boats: programBoats },
    { race_stadium_number: 14, race_number: 11, race_date: TODAY(), race_closed_at: jstClose(300), boats: [] },
  ],
});
globalThis.fetch = async (input) => {
  const u = String(input && input.url ? input.url : input);
  if (u.includes('boatrace.jp')) {
    officialHits.push(u);
    if (u.includes('/beforeinfo')) return new Response(officialPage.body, { status: officialPage.status });
    return new Response('', { status: 404 });
  }
  let body;
  if (u.includes('previews')) body = upstreamPreviews;
  else if (u.includes('programs')) body = PROGRAMS();
  else if (u.includes('results')) body = { results: [] };
  else return new Response('', { status: 404 });
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
};
function makeKV(init) {
  const store = new Map(Object.entries(init || {}).map(([k, v]) => [k, { value: v, meta: null }]));
  const puts = [];
  return {
    async get(k) { const e = store.get(k); return e ? e.value : null; },
    async getWithMetadata(k) { const e = store.get(k); return e ? { value: e.value, metadata: e.meta } : { value: null, metadata: null }; },
    async put(k, v, o) { puts.push(k); store.set(k, { value: v, meta: (o && o.metadata) || null }); },
    async delete(k) { store.delete(k); },
    _store: store,
    _puts: puts,
  };
}
const worker = (await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'worker.js')).href)).default;
const { buildPushIndex } = await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'push.js')).href);
const kvRow = (kv, sid, rno) =>
  JSON.parse(kv._store.get('previews:today').value).data.previews.find((r) => r.race_stadium_number === sid && r.race_number === rno);
const cron = (kv) => worker.scheduled({ cron: '*/5 23,0-13 * * *' }, { BOATRACE_KV: kv }, { waitUntil() {} });
const refresh = async (kv) => {
  const res = await worker.fetch(
    new Request('https://w.example/api/refresh-now', { headers: { 'x-trigger-secret': 'test-secret-for-absent' } }),
    { BOATRACE_KV: kv, TRIGGER_SECRET: 'test-secret-for-absent' },
    { waitUntil() {} }
  );
  assert.strictEqual(res.status, 200);
  return (await res.json()).refreshed;
};
const get = (pathAndQuery, kv) =>
  worker.fetch(new Request('https://w.example' + pathAndQuery, { headers: { origin: 'https://inotaka1979.github.io' } }), { BOATRACE_KV: kv }, { waitUntil() {} });
const beforeinfoHits = () => officialHits.filter((u) => u.includes('/beforeinfo'));

console.log('[通し: cron]');
await t('展示の前に欠場の印の付いたページ: その艇に racer_absent だけを書く（進入・展示タイムには触らない）', async () => {
  upstreamPreviews = { previews: [upRow(14, 12), upRow(14, 11)] };
  officialPage = { status: 200, body: PAGE_PRE_MISS3 };
  officialHits = [];
  const kv = makeKV();
  const out = await refresh(kv);
  assert.deepStrictEqual(out.exhibition_scrape, { targets: 1, scraped: 1, merged: 0, weather: 0, absent: 1, late: 0, late_scraped: 0 });
  assert.strictEqual(out.previews.kv_ok, true, '印が付いた回は previews を書き直す');
  const r = kvRow(kv, 14, 12);
  assert.strictEqual(r.boats[3].racer_absent, true);
  for (let n = 1; n <= 6; n++) {
    assert.deepStrictEqual([r.boats[n].racer_course_number, r.boats[n].racer_start_timing, r.boats[n].racer_exhibition_time], [null, null, 0], n + ' 号艇');
    if (n !== 3) assert.ok(!('racer_absent' in r.boats[n]));
    assert.ok(!('racer_propeller' in r.boats[n]), '展示の項目を書いていない');
  }
  assert.strictEqual(r.race_temperature, 0, '展示の前の気象は入れない');
  // 窓の外のレースには何もしない
  assert.ok(!Object.values(kvRow(kv, 14, 11).boats).some((b) => 'racer_absent' in b));
  assert.strictEqual(beforeinfoHits().length, 1);
});
await t('次の回（展示はまだ）: 印は残り、新しく付いた数は 0（書き直さない）', async () => {
  upstreamPreviews = { previews: [upRow(14, 12), upRow(14, 11)] };
  officialPage = { status: 200, body: PAGE_PRE_MISS3 };
  const kv = makeKV();
  await refresh(kv);
  const out = await refresh(kv);
  assert.strictEqual(out.exhibition_scrape.absent, 0);
  assert.ok(!out.previews.kv_ok, '変化が無いのに書き直した');
  assert.strictEqual(kvRow(kv, 14, 12).boats[3].racer_absent, true);
});
await t('欠場の無い展示前のページ: 何も書かない（absent 0・印なし）', async () => {
  upstreamPreviews = { previews: [upRow(14, 12)] };
  officialPage = { status: 200, body: PAGE_PRE };
  const kv = makeKV();
  const out = await refresh(kv);
  assert.deepStrictEqual(out.exhibition_scrape, { targets: 1, scraped: 1, merged: 0, weather: 0, absent: 0, late: 0, late_scraped: 0 });
  assert.ok(!Object.values(kvRow(kv, 14, 12).boats).some((b) => 'racer_absent' in b));
});
await t('展示が出たページ（鳴門 12R の実ページ）: 5 艇の展示 + 1 号艇に racer_absent・進入 null', async () => {
  upstreamPreviews = { previews: [upRow(14, 12)] };
  officialPage = { status: 200, body: PAGES['14-12'] };
  const kv = makeKV();
  const out = await refresh(kv);
  assert.strictEqual(out.exhibition_scrape.merged, 1);
  const r = kvRow(kv, 14, 12);
  assert.strictEqual(r.boats[1].racer_absent, true);
  assert.deepStrictEqual([r.boats[1].racer_course_number, r.boats[1].racer_start_timing, r.boats[1].racer_exhibition_time], [null, null, 0]);
  for (const bn of Object.keys(OFFICIAL['14-12'].boats)) {
    const b = r.boats[bn];
    assert.deepStrictEqual([b.racer_exhibition_time, b.racer_course_number, b.racer_start_timing], OFFICIAL['14-12'].boats[bn], bn + ' 号艇');
    assert.ok(!('racer_absent' in b));
  }
  assert.strictEqual(r.boats[5].racer_parts_replaced, '電気');
});
await t('展示の前に付いた印は、展示が出た後も、上流の行に置き換わった後も残る', async () => {
  const kv = makeKV();
  // 1 回目: 展示の前のページ（1 号艇に is-miss）
  upstreamPreviews = { previews: [upRow(14, 12)] };
  officialPage = { status: 200, body: withMiss(PAGE_PRE, [1]) };
  await refresh(kv);
  assert.strictEqual(kvRow(kv, 14, 12).boats[1].racer_absent, true);
  // 2 回目: 上流の行に展示が入った（5 艇。印は無い）。公式ページは取れない
  const up = clone(AB.previews_upstream[0]);
  up.race_date = TODAY();
  upstreamPreviews = { previews: [up] };
  officialPage = { status: 500, body: '' };
  officialHits = [];
  await refresh(kv);
  const r = kvRow(kv, 14, 12);
  assert.strictEqual(r.boats[1].racer_absent, true, '上流の行に置き換わって印が消えた');
  assert.strictEqual(r.boats[2].racer_exhibition_time, 6.89);
  assert.strictEqual(beforeinfoHits().length, 0, '展示のある行は取り直さない');
});

console.log('[通し: /beforeinfo-proxy と /api/previews]');
await t('/beforeinfo-proxy: 展示の前でも、欠場の艇番を返す { pending, absent }。欠場が無ければ { pending } だけ', async () => {
  officialPage = { status: 200, body: PAGE_PRE_MISS3 };
  let j = await (await get('/beforeinfo-proxy?jcd=1&race=12&hd=20261127', makeKV())).json();
  assert.deepStrictEqual(j, { pending: true, absent: [3] });
  officialPage = { status: 200, body: PAGE_PRE };
  j = await (await get('/beforeinfo-proxy?jcd=1&race=12&hd=20261127', makeKV())).json();
  assert.deepStrictEqual(j, { pending: true });
});
await t('/beforeinfo-proxy: 展示が出たページは、欠場の艇に racer_absent・進入 null（ほかの艇には付けない）', async () => {
  for (const key of Object.keys(PAGES)) {
    const [sid, rno] = key.split('-');
    officialPage = { status: 200, body: PAGES[key] };
    const j = await (await get('/beforeinfo-proxy?jcd=' + sid + '&race=' + rno + '&hd=20261129', makeKV())).json();
    const ab = OFFICIAL[key].absent;
    assert.strictEqual(j.boats[ab].racer_absent, true, key);
    assert.strictEqual(j.boats[ab].racer_course_number, null);
    for (const bn of Object.keys(OFFICIAL[key].boats)) {
      assert.ok(!('racer_absent' in j.boats[bn]), key + ' ' + bn);
      assert.strictEqual(j.boats[bn].racer_course_number, OFFICIAL[key].boats[bn][1]);
    }
  }
  officialPage = { status: 200, body: PAGE_NORMAL };
  const n = await (await get('/beforeinfo-proxy?jcd=14&race=1&hd=20261127', makeKV())).json();
  assert.ok(!Object.values(n.boats).some((b) => 'racer_absent' in b));
});
await t('/api/previews は印の付いた行をそのまま返す', async () => {
  upstreamPreviews = { previews: [upRow(14, 12), upRow(14, 11)] };
  officialPage = { status: 200, body: PAGE_PRE_MISS3 };
  const kv = makeKV();
  await cron(kv);
  const j = await (await get('/api/previews', kv)).json();
  const r = j.previews.find((x) => x.race_stadium_number === 14 && x.race_number === 12);
  assert.strictEqual(r.boats[3].racer_absent, true);
  assert.ok(!Array.isArray(r.boats));
});

console.log('[締切前通知の索引]');
await t('buildPushIndex: 番組表で欠場 (racer_absent) の艇は入れない（その選手の「まもなく締切」を送らない）', () => {
  const prog = clone(AB.programs[0]);
  prog.race_date = TODAY();
  prog.race_closed_at = jstClose(10);
  const before = buildPushIndex({ programs: [prog] });
  assert.deepStrictEqual(before.r[0][3], [4960, 4950, 4593, 4494, 4435, 5199]);
  prog.boats[0].racer_absent = true;
  const after = buildPushIndex({ programs: [prog] });
  assert.deepStrictEqual(after.r[0][3], [0, 4950, 4593, 4494, 4435, 5199]);
  assert.deepStrictEqual(after.r[0].slice(0, 3), before.r[0].slice(0, 3), '場・R・締切は同じ');
  prog.boats[0].racer_absent = false;
  assert.deepStrictEqual(buildPushIndex({ programs: [prog] }).r[0][3], [4960, 4950, 4593, 4494, 4435, 5199], 'false は欠場ではない');
});

console.log(`\n合計: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
