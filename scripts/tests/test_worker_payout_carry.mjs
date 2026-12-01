/**
 * Worker: 上流の行と KV の行を重ねる時に、払戻を消さない（2026-12-01）
 *
 * 実害: 2026-12-01、江戸川の 1〜9R の払戻が /api/results から消えた（利用者の報告「江戸川の結果一覧見ると
 *   5 から 8 の払い戻し金額が入っていない」。1〜4R は、アプリが別の取得元の分を持っていた）。
 *   上流 (openapi) はこの日、江戸川の 1〜9R を「着順あり・払戻がすべて空」で配っていた。mergeKVOverOpenapi は、
 *   KV も上流も確定済みなら上流の行をまるごと採るので、この Worker が公式ページから取った払戻が消える。
 *   結果の窓（締切 + 3 分〜6 時間）の間は、毎回の定期更新が「払戻が無い」と見て同じページを取り直して埋めるが、
 *   窓を過ぎると取り直さないので、空のまま残る（9R の払戻は、窓が終わった 20:32 の次の定期更新で消えた）。
 *
 * ここで固定すること:
 *   1. どちらも確定済みで、3 着までの着順が同じなら、上流に無い払戻（種別ごと）を KV から引き継ぐ
 *   2. 着順が違う時（上流が訂正した）・KV の行がおかしい時・日付が違う時は、引き継がない
 *   3. 引き継いだレースは、結果の窓の中でも公式ページを取り直さない。窓を過ぎても KV に払戻が残る
 *   4. /api/results が上流を取り直して返す経路でも、払戻を付けて返す
 *   5. KV が確定済みで上流が未確定の時（KV の行を採る）も、上流だけにある払戻は残す
 *      （その日の 10R の上流は「払戻あり・着順なし」だった）
 *
 * フィクスチャ: fixtures/results_payout_carry_20261201.json（その日の 20:27 JST に取った、上流の行と /api/results の行）
 *
 *   node scripts/tests/test_worker_payout_carry.mjs
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'cloudflare-worker', 'worker.js'), 'utf8');
const FX = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'tests', 'fixtures', 'results_payout_carry_20261201.json'), 'utf8'));
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', String(e && e.message ? e.message : e).split('\n')[0]); fail++; }
}
const clone = (o) => JSON.parse(JSON.stringify(o));
const rowOf = (rows, rno) => rows.find((r) => r.race_stadium_number === 3 && r.race_number === rno);
const up = (rno) => clone(rowOf(FX.upstream, rno));
const kv = (rno) => clone(rowOf(FX.worker, rno));
const TYPES = ['trifecta', 'trio', 'exacta', 'quinella', 'quinella_place', 'win', 'place'];

// ---------------------------------------------------------------------------------------------
// 1) 関数だけを取り出して確かめる（worker.js から、かっこの対応で切り出す）
function extractFn(name) {
  const i = SRC.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `function ${name} not found in worker.js`);
  let depth = 0;
  for (let k = SRC.indexOf('{', i); k < SRC.length; k++) {
    if (SRC[k] === '{') depth++;
    else if (SRC[k] === '}') { depth--; if (depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error(`unbalanced braces for ${name}`);
}
const ctx = vm.createContext({});
vm.runInContext(/^const PAYOUT_TYPES = .*$/m.exec(SRC)[0].replace(/^const /, 'var '), ctx);
for (const fn of ['_isValidResult', 'fillPayouts', '_top3Key', 'mergeKVOverOpenapi']) vm.runInContext(extractFn(fn), ctx);
// 別のレルムの Object を deepStrictEqual で比べないように、JSON にして戻す
const merge = (openapi, kvDoc, expectDate) => {
  ctx.A = openapi; ctx.B = kvDoc; ctx.C = expectDate == null ? null : expectDate;
  return clone(vm.runInContext('mergeKVOverOpenapi(A, B, C)', ctx));
};
const top3 = (r) => { ctx.R = r; return vm.runInContext('_top3Key(R)', ctx); };

console.log('[フィクスチャ: その日の上流と Worker の行]');
await t('上流は 8R・9R が「着順あり・払戻が空」、10R が「払戻あり・着順なし」。Worker は 9R・10R に払戻あり', () => {
  for (const n of [8, 9]) {
    assert.ok(up(n).race_technique_number != null, n + 'R');
    assert.ok(TYPES.every((k) => up(n).payouts[k].length === 0), n + 'R');
  }
  assert.strictEqual(up(10).race_technique_number, null);
  assert.deepStrictEqual(up(10).payouts.trifecta, [{ combination: '3-2-1', payout: 2390 }]);
  assert.deepStrictEqual(kv(9).payouts.trifecta, [{ combination: '1-2-3', amount: 1980 }]);
  assert.deepStrictEqual(kv(10).payouts.trifecta, [{ combination: '3-2-1', amount: 2390 }]);
  assert.ok(TYPES.every((k) => kv(8).payouts[k].length === 0), 'その時刻の 8R は、もう払戻が消えていた');
});

console.log('[mergeKVOverOpenapi: どちらも確定済みの時に、上流に無い払戻を引き継ぐ]');
await t('9R: 着順・決まり手・気象は上流の行のまま、払戻は 7 種別とも KV から引き継ぐ', () => {
  const kvDoc = { results: [kv(8), kv(9), kv(10)] };
  const out = merge({ results: [up(8), up(9), up(10)] }, kvDoc, '2026-12-01');
  assert.deepStrictEqual(kvDoc, { results: [kv(8), kv(9), kv(10)] }, 'KV の文書を書き換えた');
  const r9 = rowOf(out.results, 9);
  assert.deepStrictEqual(r9.payouts, kv(9).payouts);
  assert.deepStrictEqual(r9.boats, up(9).boats, '艇の行は上流のまま');
  assert.strictEqual(r9.race_technique_number, 1);
  // 8R: どちらにも払戻が無い → 空のまま。10R: 上流が未確定 → KV の行をまるごと採る（前からの動き）
  assert.ok(TYPES.every((k) => rowOf(out.results, 8).payouts[k].length === 0));
  assert.deepStrictEqual(rowOf(out.results, 10), kv(10));
  assert.deepStrictEqual(out._kv_merge, { preserved: 1, added: 0, rejected: 0, payouts: 1 });
  assert.strictEqual(out.results.length, 3);
});
await t('上流にある種別は上流のまま。上流に無い種別だけを KV から足す', () => {
  const u = up(9);
  u.payouts.trifecta = [{ combination: '1-2-3', payout: 2000 }]; // 上流の値（KV は 1980）
  u.payouts.win = [{ combination: '1', payout: 160 }];
  const out = merge({ results: [u] }, { results: [kv(9)] });
  const p = out.results[0].payouts;
  assert.deepStrictEqual(p.trifecta, [{ combination: '1-2-3', payout: 2000 }]);
  assert.deepStrictEqual(p.win, [{ combination: '1', payout: 160 }]);
  for (const k of ['trio', 'exacta', 'quinella', 'quinella_place', 'place']) assert.deepStrictEqual(p[k], kv(9).payouts[k], k);
  assert.strictEqual(out._kv_merge.payouts, 1);
});
await t('上流の払戻がそろっている時は、何も引き継がない（数にも入れない）', () => {
  const u = up(9);
  for (const k of TYPES) u.payouts[k] = [{ combination: 'x', payout: 100 }];
  const out = merge({ results: [u] }, { results: [kv(9)] });
  assert.deepStrictEqual(out.results[0].payouts, u.payouts);
  assert.strictEqual(out._kv_merge.payouts, 0);
});
await t('上流の行に payouts の欄が無い・配列でない時も、引き継ぐ', () => {
  for (const bad of [undefined, null, 'x', { trifecta: null }]) {
    const u = up(9);
    if (bad === undefined) delete u.payouts; else u.payouts = bad;
    const out = merge({ results: [u] }, { results: [kv(9)] });
    assert.deepStrictEqual(out.results[0].payouts, kv(9).payouts, JSON.stringify(bad));
    assert.strictEqual(out._kv_merge.payouts, 1, JSON.stringify(bad));
  }
});
await t('3 着までの着順が違う時（上流が訂正した）は、前の着順の払戻を引き継がない', () => {
  const u = up(9);
  // 2 着と 3 着を入れ替える
  u.boats.find((b) => b.racer_boat_number === 2).racer_place_number = 3;
  u.boats.find((b) => b.racer_boat_number === 3).racer_place_number = 2;
  const out = merge({ results: [u] }, { results: [kv(9)] });
  assert.ok(TYPES.every((k) => out.results[0].payouts[k].length === 0));
  assert.strictEqual(out._kv_merge.payouts, 0);
  // 3 着だけが違う時も引き継がない（3 連単・3 連複・拡連複が変わる）
  const w = up(9);
  w.boats.find((b) => b.racer_boat_number === 3).racer_place_number = 4;
  w.boats.find((b) => b.racer_boat_number === 6).racer_place_number = 3;
  assert.ok(TYPES.every((k) => merge({ results: [w] }, { results: [kv(9)] }).results[0].payouts[k].length === 0), '3 着が違う');
  // 4 着より下だけが違う時は、払戻に関係しないので引き継ぐ
  const v = up(9);
  v.boats.find((b) => b.racer_boat_number === 4).racer_place_number = 5;
  v.boats.find((b) => b.racer_boat_number === 5).racer_place_number = 6;
  assert.deepStrictEqual(merge({ results: [v] }, { results: [kv(9)] }).results[0].payouts, kv(9).payouts);
});
await t('着順のくらべ方 (_top3Key): 艇の並び順に依らない / 同着も比べられる / 4 着より下・艇番の無い行は見ない', () => {
  assert.strictEqual(top3(up(9)), '1|2|3');
  assert.strictEqual(top3(kv(9)), '1|2|3', 'Worker の行は着順の順に並んでいる（上流は艇番の順）');
  assert.strictEqual(top3(kv(10)), '3|2|1');
  assert.strictEqual(top3(up(10)), '||', '着順が無い');
  const tie = { boats: [{ racer_boat_number: 4, racer_place_number: 1 }, { racer_boat_number: 2, racer_place_number: 1 }, { racer_boat_number: 5, racer_place_number: 3 }] };
  assert.strictEqual(top3(tie), '2,4||5');
  assert.strictEqual(top3({ boats: [null, { racer_place_number: 1 }, { racer_boat_number: 6, racer_place_number: 4 }, { racer_boat_number: 1, racer_place_number: 2 }] }), '|1|');
  assert.strictEqual(top3({ boats: 'x' }), '||');
  assert.strictEqual(top3({}), '||');
  // 同着のレースも、同じ着順なら引き継ぐ
  const u = up(9), k = kv(9);
  for (const r of [u, k]) {
    r.boats.find((b) => b.racer_boat_number === 2).racer_place_number = 1; // 1 号艇と 2 号艇が同着
  }
  assert.deepStrictEqual(merge({ results: [u] }, { results: [k] }).results[0].payouts, k.payouts);
});
await t('KV の行がおかしい時（艇が重複・1 着が無い）・別の日の行・未確定の行からは、引き継がない', () => {
  // 艇の重複は、3 着までの着順が上流と同じ行（5 着・6 着が同じ艇番）で確かめる（着順のくらべでは落ちない行）
  const dup = kv(9);
  dup.boats[5].racer_boat_number = dup.boats[4].racer_boat_number;
  assert.strictEqual(top3(dup), top3(up(9)));
  const noFirst = kv(9);
  noFirst.boats.find((b) => b.racer_place_number === 1).racer_place_number = 7;
  const otherDay = Object.assign(kv(9), { race_date: '2026-11-30' });
  const unfinished = Object.assign(kv(9), { race_technique_number: null });
  for (const [name, k, rejected] of [['艇が重複', dup, 1], ['1 着が無い', noFirst, 1], ['別の日', otherDay, 1], ['未確定', unfinished, 0]]) {
    const out = merge({ results: [up(9)] }, { results: [k] }, '2026-12-01');
    assert.ok(TYPES.every((x) => out.results[0].payouts[x].length === 0), name);
    assert.deepStrictEqual(out._kv_merge, { preserved: 0, added: 0, rejected, payouts: 0 }, name);
  }
});
await t('KV の行に払戻が無い時・payouts の欄が無い時は、そのまま（例外にしない）', () => {
  const k = kv(9);
  delete k.payouts;
  const out = merge({ results: [up(9)] }, { results: [k] });
  assert.ok(TYPES.every((x) => out.results[0].payouts[x].length === 0));
  for (const bad of [null, 'x', { trifecta: 'x', exacta: [] }]) {
    const k2 = kv(9);
    k2.payouts = bad;
    const o2 = merge({ results: [up(9)] }, { results: [k2] });
    assert.strictEqual(o2._kv_merge.payouts, 0, JSON.stringify(bad));
    assert.ok(TYPES.every((x) => o2.results[0].payouts[x].length === 0), JSON.stringify(bad));
  }
});


console.log('[mergeKVOverOpenapi: KV が確定済み・上流が未確定の時に、上流だけにある払戻を残す]');
const emptyPayouts = () => Object.fromEntries(TYPES.map((k) => [k, []]));
await t('10R: KV の行に払戻が無い時、上流の行（払戻あり・着順なし）の払戻を残す。着順・決まり手は KV の行', () => {
  const k = Object.assign(kv(10), { payouts: emptyPayouts() });
  const kvDoc = { results: [k] };
  const out = merge({ results: [up(10)] }, kvDoc);
  const r = out.results[0];
  assert.deepStrictEqual(r.payouts, up(10).payouts);
  assert.deepStrictEqual(r.boats, kv(10).boats);
  assert.strictEqual(r.race_technique_number, 3);
  assert.deepStrictEqual(out._kv_merge, { preserved: 1, added: 0, rejected: 0, payouts: 1 });
  assert.deepStrictEqual(kvDoc, { results: [Object.assign(kv(10), { payouts: emptyPayouts() })] }, 'KV の文書の行を書き換えた');
});
await t('種別ごと: KV にある種別は KV のまま。KV に無い種別だけを上流から', () => {
  const k = kv(10);
  k.payouts.trio = [];
  delete k.payouts.place;
  const p = merge({ results: [up(10)] }, { results: [k] }).results[0].payouts;
  for (const x of ['trifecta', 'exacta', 'quinella', 'quinella_place', 'win']) assert.deepStrictEqual(p[x], kv(10).payouts[x], x);
  assert.deepStrictEqual(p.trio, up(10).payouts.trio);
  assert.deepStrictEqual(p.place, up(10).payouts.place);
  assert.deepStrictEqual(Object.keys(p).sort(), TYPES.slice().sort());
});
await t('KV の行に payouts の欄が無い・null の時も、上流の払戻が残る。どちらにも無ければ何も足さない', () => {
  const noKey = kv(10);
  delete noKey.payouts;
  const o1 = merge({ results: [up(10)] }, { results: [noKey] });
  assert.deepStrictEqual(o1.results[0].payouts, up(10).payouts);
  assert.strictEqual(o1._kv_merge.payouts, 0, '上流の payouts がそのまま残っただけ（足していない）');
  const o2 = merge({ results: [up(10)] }, { results: [Object.assign(kv(10), { payouts: null })] });
  assert.deepStrictEqual(o2.results[0].payouts, up(10).payouts);
  assert.strictEqual(o2._kv_merge.payouts, 1);
  const u = Object.assign(up(10), { payouts: emptyPayouts() });
  const o3 = merge({ results: [u] }, { results: [Object.assign(kv(10), { payouts: emptyPayouts() })] });
  assert.deepStrictEqual(o3.results[0].payouts, emptyPayouts());
  assert.deepStrictEqual(o3._kv_merge, { preserved: 1, added: 0, rejected: 0, payouts: 0 });
  // KV の払戻がそろっている時は、KV の行のまま（前からの動き）
  const o4 = merge({ results: [up(10)] }, { results: [kv(10)] });
  assert.deepStrictEqual(o4.results[0], kv(10));
  assert.strictEqual(o4._kv_merge.payouts, 0);
});

// ---------------------------------------------------------------------------------------------
// 2) 実物の Worker（時計・上流・公式ページ・KV を差し替える）
const RealDate = Date;
const DAY = '2026-12-01';
const at = (hhmm) => RealDate.parse(`${DAY}T${hhmm}:00+09:00`);
let clock = at('20:27');
class FakeDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(clock); else super(...a); }
  static now() { return clock; }
}
globalThis.Date = FakeDate;
const MIN = 60000;
const iso = (ms) => new RealDate(ms).toISOString();

let upstream;      // { previews, programs, results }
let officialHits;  // 公式ページへの取得（レースごと）
globalThis.fetch = async (input) => {
  const u = String(input && input.url ? input.url : input);
  if (u.includes('boatrace.jp')) {
    const m = /rno=(\d+)/.exec(u);
    officialHits.push((u.includes('raceresult') ? 'raceresult' : u.includes('beforeinfo') ? 'beforeinfo' : 'other') + (m ? ':' + m[1] : ''));
    return new Response('', { status: 404 }); // 取り直しても何も得られない（取りに行ったかどうかだけを見る）
  }
  const kind = u.includes('previews') ? 'previews' : u.includes('programs') ? 'programs' : u.includes('results') ? 'results' : null;
  if (!kind || upstream[kind] == null) return new Response('', { status: 404 });
  return new Response(JSON.stringify(upstream[kind]), { status: 200, headers: { 'content-type': 'application/json' } });
};
globalThis.caches = { default: { async match() { return undefined; }, async put() {} } };

function makeKV() {
  const store = new Map();
  return {
    puts: [],
    async get(k) { const e = store.get(k); return e ? e.value : null; },
    async getWithMetadata(k) { const e = store.get(k); return e ? { value: e.value, metadata: e.meta } : { value: null, metadata: null }; },
    async put(k, v, o) { store.set(k, { value: v, meta: (o && o.metadata) || null }); this.puts.push(k); },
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
  return (await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'worker.js')).href + '?payout_carry=' + (++seq))).default;
}
function makeCtx() {
  const waits = [];
  return { waitUntil(p) { waits.push(Promise.resolve(p).catch(() => {})); }, async settle() { while (waits.length) await waits.shift(); } };
}
async function cron(worker, store, c) {
  await worker.scheduled({ cron: '*/5 23,0-13 * * *', scheduledTime: clock }, { BOATRACE_KV: store }, c);
  await c.settle();
}
const quiet = (fn) => async () => {
  const log = console.log, warn = console.warn, err = console.error;
  console.log = console.warn = console.error = () => {};
  try { await fn(); } finally { console.log = log; console.warn = warn; console.error = err; }
};
// その日の江戸川 8R・9R・10R の締切（実際の時刻）
const CLOSE = { 8: '14:06', 9: '14:32', 10: '15:00' };
const progRow = (rno) => ({ race_date: DAY, race_stadium_number: 3, race_number: rno, race_closed_at: `${DAY} ${CLOSE[rno]}:00`, boats: [] });
const pvRow = (rno) => ({ race_date: DAY, race_stadium_number: 3, race_number: rno, boats: [] });
// 場面: 上流はフィクスチャのまま。KV は、9R・10R に払戻あり（窓の中で取った分）
function scene(hhmm) {
  clock = at(hhmm);
  upstream = {
    programs: { race_date: DAY, programs: [8, 9, 10].map(progRow) },
    previews: { previews: [8, 9, 10].map(pvRow) },
    results: { results: [up(8), up(9), up(10)] },
  };
  officialHits = [];
  const store = makeKV();
  seed(store, 'results:today', { results: [kv(8), kv(9), kv(10)] });
  return store;
}
const tri = (resultsDoc, rno) => rowOf(resultsDoc.results, rno).payouts.trifecta;

console.log('[実物の Worker: 定期更新]');
await t('結果の窓の中（20:27。9R の窓は 20:32 まで）: 9R の払戻は KV に残り、公式ページを取り直さない', quiet(async () => {
  const store = scene('20:27');
  const worker = await load();
  const c = makeCtx();
  await cron(worker, store, c);
  const after = doc(store, 'results:today').data;
  assert.deepStrictEqual(tri(after, 9), [{ combination: '1-2-3', amount: 1980 }]);
  assert.deepStrictEqual(rowOf(after.results, 9).payouts, kv(9).payouts);
  assert.deepStrictEqual(tri(after, 10), [{ combination: '3-2-1', amount: 2390 }]);
  // 9R は「着順も払戻もある」ので取り直さない（直す前は、定期更新のたびに 9R の結果のページを取っていた）
  assert.deepStrictEqual(officialHits.filter((h) => h.startsWith('raceresult')), []);
}));
await t('結果の窓を過ぎた後（20:40）: 9R の払戻は KV に残る（直す前は、ここで消えて戻らなかった）', quiet(async () => {
  const store = scene('20:40');
  const worker = await load();
  const c = makeCtx();
  await cron(worker, store, c);
  await cron(worker, store, c); // 次の定期更新でも同じ
  const after = doc(store, 'results:today').data;
  assert.deepStrictEqual(rowOf(after.results, 9).payouts, kv(9).payouts);
  assert.deepStrictEqual(officialHits.filter((h) => h.startsWith('raceresult')), []);
}));
await t('払戻がどこにも無いレース（8R。窓は 20:06 まで）: 窓の中なら毎回取りに行く。窓を過ぎたら、15 分に 1 回の回だけ', quiet(async () => {
  // 20:00: 8R は窓の中 → 公式ページを取りに行く（前からの動き。ここでは 404 なので埋まらない）
  let store = scene('20:00');
  let worker = await load();
  await cron(worker, store, makeCtx());
  assert.deepStrictEqual(officialHits.filter((h) => h.startsWith('raceresult')), ['raceresult:8']);
  // 20:27: 8R は窓の外。20:25〜20:29 は「取り直す回」ではない → 取りに行かない
  store = scene('20:27');
  worker = await load();
  await cron(worker, store, makeCtx());
  assert.deepStrictEqual(officialHits.filter((h) => h.startsWith('raceresult')), []);
  assert.deepStrictEqual(tri(doc(store, 'results:today').data, 8), []);
  // 20:30: 「取り直す回」→ 8R だけを取りに行く（遅れての補完。test_worker_late_payouts.mjs）
  store = scene('20:30');
  worker = await load();
  await cron(worker, store, makeCtx());
  assert.deepStrictEqual(officialHits.filter((h) => h.startsWith('raceresult')), ['raceresult:8']);
}));
await t('KV の 10R に着順はあるが払戻が無い時: 上流の払戻が KV に入り、公式ページを取り直さない（窓の中 20:27・窓の後 21:10）', quiet(async () => {
  for (const hhmm of ['20:27', '21:10']) {
    const store = scene(hhmm);
    seed(store, 'results:today', { results: [kv(8), kv(9), Object.assign(kv(10), { payouts: emptyPayouts() })] });
    const worker = await load();
    const c = makeCtx();
    await cron(worker, store, c);
    const r10 = rowOf(doc(store, 'results:today').data.results, 10);
    assert.deepStrictEqual(r10.payouts, up(10).payouts, hhmm);
    assert.deepStrictEqual(r10.boats, kv(10).boats, hhmm);
    assert.deepStrictEqual(officialHits.filter((h) => h.startsWith('raceresult')), [], hhmm);
  }
}));

console.log('[実物の Worker: /api/results が上流を取り直して返す経路]');
await t('KV の文書が古い時（13 分前）: 上流を取り直して返すが、9R の払戻は付けて返す', quiet(async () => {
  const store = scene('20:40');
  seed(store, 'results:today', { results: [kv(8), kv(9), kv(10)] }, 13);
  const worker = await load();
  const c = makeCtx();
  const res = await worker.fetch(new Request('https://worker.example/api/results'), { BOATRACE_KV: store }, c);
  const body = await res.json();
  await c.settle();
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(rowOf(body.results, 9).payouts, kv(9).payouts);
  assert.deepStrictEqual(tri(body, 10), [{ combination: '3-2-1', amount: 2390 }]);
  assert.ok(!('_kv_merge' in body), '内部の印が応答に出ている');
}));

console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
