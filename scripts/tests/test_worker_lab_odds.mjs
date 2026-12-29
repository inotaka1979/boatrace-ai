/**
 * 裏ページの比べ用に、締切直前のオッズを Worker が控える（2026-12-15。cloudflare-worker/lab_odds.js）
 *
 *   利用者の依頼「それだといいのかの比較ができない」→「作って」。アプリを開いていない間のレースも、同じ条件で
 *   選んだ買い方を数えられるように、毎分の cron のうち 5 分に 1 回、締切まで 1〜5 分のレースのオッズを取って KV に置く。
 *   - 表の読み方はアプリ（assets/app.js）と同じ。2連複・3連複は、アプリの _oddsQuinellaFromRows / _oddsTrioFromRows と
 *     同じ表から同じ答えを出す（両方に同じ HTML を読ませて突き合わせる）
 *   - 取るのは 5 分に 1 回（分 % 5 = 2 の回）、締切まで 2〜6 分のレースだけ（2026-12-27 まで 1〜5 分）、1 回 8 レースまで
 *   - KV の書込はその回に 1 件まで。14 日で消える
 *   - 2026-12-25: 時間切れは送った時から 25 秒、取れなかったページだけ 1 回取り直す、締切より前に終える、
 *     取れなかった理由を同じ文書に残す（直前のレースが全部取れなかった回も、理由だけ書く）
 *   - アプリが探す回（_labTickFor と、その前後 2 回）に、Worker が取った回が入っている
 *   - /api/lab-odds で配る（日付と回の分を 40 個まで）
 *
 *   公式ページの実物は、この開発環境から取れなかった（boatrace.jp への接続が許されていない）。
 *   下の HTML は、アプリの読み方（2連単・3連単は実物で動いている）と同じ「番号の欄 + オッズの欄」の作りで組んだ。
 *
 *   node scripts/tests/test_worker_lab_odds.mjs
 */

import assert from 'node:assert';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const { makeCtx } = require('./_vm_harness');
const quietCtx = () => {
  const c = makeCtx();
  c.console = { log() {}, warn() {}, info() {}, error() {}, debug() {} };
  return c;
};

// ─── 外向きの通信の代役 ──────────────────────────────────────
globalThis.caches = {
  default: {
    async match() {
      return undefined;
    },
    async put() {},
  },
};
let pages = {}; // 'oddstf' などのページ名 → HTML（無ければ 404）
let calls = [];
let netFn = null; // 時間の動きを確かめる時の代役（async (url, init, 種類) => Response）
globalThis.fetch = async (input, init) => {
  const u = String(input && input.url ? input.url : input);
  calls.push(u);
  const m = /\/owpc\/pc\/race\/([a-z0-9]+)\?/.exec(u);
  if (m) {
    if (netFn) return netFn(u, init || {}, m[1]);
    const h = typeof pages[m[1]] === 'function' ? pages[m[1]](u) : pages[m[1]];
    return h == null ? new Response('no', { status: 404 }) : new Response(h, { status: 200 });
  }
  return new Response(JSON.stringify({ programs: [], previews: [], results: [] }), { status: 200 });
};

const L = await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'lab_odds.js')).href);
const worker = (await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'worker.js')).href)).default;
const P = await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'push.js')).href);

let pass = 0,
  fail = 0;
// 時計。at(ms) で止め、virtual(ms) で setTimeout ごと早送りする
const real = { now: Date.now, set: globalThis.setTimeout, clear: globalThis.clearTimeout };
const at = (ms) => {
  Date.now = () => ms;
};
function clockBack() {
  Date.now = real.now;
  globalThis.setTimeout = real.set;
  globalThis.clearTimeout = real.clear;
}
// fn が終わるまで、待ち時間を早送りする
async function virtual(ms, fn) {
  let now = ms,
    seq = 0;
  const timers = new Map();
  Date.now = () => now;
  globalThis.setTimeout = (cb, d) => (timers.set(++seq, { cb, due: now + Math.max(0, d || 0), id: seq }), seq);
  globalThis.clearTimeout = (id) => timers.delete(id);
  let over = false,
    err = null,
    val;
  fn().then(
    (v) => ((over = true), (val = v)),
    (e) => ((over = true), (err = e))
  );
  for (let i = 0; i < 5000 && !over; i++) {
    await new Promise((r) => setImmediate(r));
    if (over) break;
    const next = [...timers.values()].sort((a, b) => a.due - b.due || a.id - b.id)[0];
    if (!next) continue;
    timers.delete(next.id);
    now = Math.max(now, next.due);
    next.cb();
  }
  assert.ok(over, '終わらない');
  assert.strictEqual(timers.size, 0, 'タイマーが残っている');
  if (err) throw err;
  return { val, ms: now - ms };
}
async function t(name, fn) {
  pages = {};
  calls = [];
  netFn = null;
  clockBack();
  try {
    await fn();
    console.log('  PASS:', name);
    pass++;
  } catch (e) {
    console.log('  FAIL:', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e);
    fail++;
  }
}

// ─── 表の HTML ──────────────────────────────────────────────
const cell = (t, p, f) => ({ t: String(t), p: !!p, f: !!f });
const blank = () => cell('', false, false);
const td = (c) => {
  const cls = [c.p ? 'oddsPoint' : '', c.f ? 'is-fs14' : ''].filter(Boolean).join(' ');
  return `<td${cls ? ` class="${cls}"` : ''}>${c.t}</td>`;
};
const table = (rows, cls) =>
  `<div class="table1"><table${cls ? ` class="${cls}"` : ''}><thead><tr><th>見出し</th></tr></thead><tbody>` +
  rows.map((r) => '<tr>' + r.map(td).join('\n') + '</tr>').join('') +
  '</tbody></table></div>';
const page = (...tables) =>
  `<html><body><div class="header">ヘッダ</div>${tables.join('')}<table><tr><td>脚</td></tr></table></body></html>`;

const others = (a) => [1, 2, 3, 4, 5, 6].filter((x) => x !== a);
// 単勝・複勝（oddstf）: is-w495 の表が 2 つ（単勝・複勝）。行 = (艇, 名前, オッズ)
const winVal = (b) => b * 1.5 + 0.1;
function winPage() {
  const w = [1, 2, 3, 4, 5, 6].map((b) => [cell(b), cell('選手' + b), cell(winVal(b).toFixed(1), true)]);
  const pl = [1, 2, 3, 4, 5, 6].map((b) => [cell(b), cell('選手' + b), cell('1.0-1.' + b, true)]);
  return page(table(w, 'is-w495'), table(pl, 'is-w495'));
}
// 2連単: 行 k = 各列 a の k 番目の 2着。列ごとに (2着, オッズ)
const exVal = (a, b) => a * 10 + b + 0.3;
function exactaRows() {
  const rows = [];
  for (let k = 0; k < 5; k++) {
    const cells = [];
    for (let a = 1; a <= 6; a++) {
      const b = others(a)[k];
      cells.push(cell(b), cell(exVal(a, b).toFixed(1), true));
    }
    rows.push(cells);
  }
  return rows;
}
// 2連複: 行 = 大きい方の艇 b（2〜6）、列 = 小さい方 a。a >= b は空
const quVal = (a, b) => (a * 10 + b) / 10 + 0.05;
function quinellaRows() {
  const rows = [];
  for (let b = 2; b <= 6; b++) {
    const cells = [];
    for (let a = 1; a <= 6; a++) {
      if (a < b) cells.push(cell(b), cell(quVal(a, b).toFixed(2), true));
      else cells.push(blank(), blank());
    }
    rows.push(cells);
  }
  return rows;
}
// 3連単: 各列 a、2着のグループ（5 つ）ごとに 3着 4 行。先頭行 = (2着, 3着, オッズ) × 6、続く行 = (3着, オッズ) × 6
const triVal = (a, b, c) => a * 100 + b * 10 + c + 0.7;
function trifectaRows() {
  const rows = [];
  for (let g = 0; g < 5; g++) {
    for (let k = 0; k < 4; k++) {
      const cells = [];
      for (let a = 1; a <= 6; a++) {
        const b = others(a)[g];
        const c = others(a).filter((x) => x !== b)[k];
        if (k === 0) cells.push(cell(b));
        cells.push(cell(c), cell(triVal(a, b, c).toFixed(1), true));
      }
      rows.push(cells);
    }
  }
  return rows;
}
// 3連複: グループ = 2番目の艇 b、行 = 3番目の艇 c、列 = 1番目の艇 a（a < b）
const trioVal = (a, b, c) => a * 100 + b * 10 + c + 0.2;
function trioRows() {
  const rows = [];
  for (let b = 2; b <= 5; b++) {
    for (let c = b + 1; c <= 6; c++) {
      const first = c === b + 1;
      const cells = [];
      for (let a = 1; a <= 6; a++) {
        const ok = a < b;
        if (first) cells.push(ok ? cell(b, false, true) : cell('', false, true));
        cells.push(ok ? cell(c) : blank(), ok ? cell(trioVal(a, b, c).toFixed(1), true) : blank());
      }
      rows.push(cells);
    }
  }
  return rows;
}
const ex2Page = () => page(table(exactaRows()), table(quinellaRows()));
const triPage = () => page(table(trifectaRows()));
const trioPage = () => page(table(trioRows()));
const allPages = () => ({ oddstf: winPage(), odds2tf: ex2Page(), odds3t: triPage(), odds3f: trioPage() });

// KV の代役（書いた回と、そのときの設定を残す）
function makeKV() {
  const store = new Map();
  const puts = [];
  return {
    async get(k) {
      return store.has(k) ? store.get(k) : null;
    },
    async put(k, v, opts) {
      puts.push({ key: k, opts: opts || null });
      store.set(k, v);
    },
    puts,
  };
}

console.log('[表を読む]');

await t('単勝: is-w495 の 1 つ目の表（複勝ではない）', async () => {
  const w = L.parseWin(winPage());
  assert.deepStrictEqual(Object.keys(w).sort(), ['1', '2', '3', '4', '5', '6']);
  for (let b = 1; b <= 6; b++) assert.strictEqual(w[b], +winVal(b).toFixed(1));
});

await t('2連単: 30 通り（列 = 1着）', async () => {
  const x = L.parseExacta(ex2Page());
  assert.strictEqual(Object.keys(x).length, 30);
  for (let a = 1; a <= 6; a++)
    for (const b of others(a)) assert.strictEqual(x[a + '-' + b], +exVal(a, b).toFixed(1), a + '-' + b);
});

await t('2連複: 15 通り、小さい順のキー。アプリの _oddsQuinellaFromRows と同じ答え', async () => {
  const q = L.parseQuinella(ex2Page());
  assert.strictEqual(Object.keys(q).length, 15);
  for (let a = 1; a <= 6; a++)
    for (let b = a + 1; b <= 6; b++) assert.strictEqual(q[a + '-' + b], +quVal(a, b).toFixed(2));
  const c = quietCtx();
  const app = c._oddsQuinellaFromRows(quinellaRows(), false);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(app)), q);
  // 表が 1 つ（2連単だけ）のページからは読まない
  assert.strictEqual(L.parseQuinella(page(table(exactaRows()))), null);
});

await t('3連単: 120 通り', async () => {
  const x = L.parseTrifecta(triPage());
  assert.strictEqual(Object.keys(x).length, 120);
  for (let a = 1; a <= 6; a++)
    for (const b of others(a))
      for (const c of others(a).filter((y) => y !== b))
        assert.strictEqual(x[`${a}-${b}-${c}`], +triVal(a, b, c).toFixed(1));
});

await t('3連複: 20 通り、小さい順のキー。アプリの _oddsTrioFromRows と同じ答え', async () => {
  const r = L.parseTrio(trioPage());
  assert.strictEqual(Object.keys(r).length, 20);
  for (let a = 1; a <= 4; a++)
    for (let b = a + 1; b <= 5; b++)
      for (let c = b + 1; c <= 6; c++) assert.strictEqual(r[`${a}-${b}-${c}`], +trioVal(a, b, c).toFixed(1));
  const ctx = quietCtx();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx._oddsTrioFromRows(trioRows()))), r);
});

await t('読めないページ（表が無い・オッズが無い）は null', async () => {
  for (const f of [L.parseWin, L.parseExacta, L.parseQuinella, L.parseTrifecta, L.parseTrio]) {
    assert.strictEqual(f('<html><body>締切</body></html>'), null);
    assert.strictEqual(f(''), null);
  }
});

console.log('[5 分に 1 回、締切まで 2〜6 分のレース]');

const T0 = Date.UTC(2026, 11, 15, 3, 0, 0); // 12:00 JST。分 % 5 = 0
const M0 = Math.floor(T0 / 60000);
const HD = '20261215';
const indexWith = (rows) => JSON.stringify({ v: 1, r: rows.map(([s, r, c]) => [s, r, c, [1, 1, 1, 1, 1, 1]]) });

await t('取る回: 分 % 5 = 2 の回だけ。ほかの回は何も読まない', async () => {
  const kv = makeKV();
  for (let k = 0; k < 5; k++) {
    const r = await L.labOddsTick({ BOATRACE_KV: kv }, T0 + k * 60000, P.PUSH_KEYS.index);
    if (k === 2) assert.ok(r, '分 % 5 = 2');
    else assert.strictEqual(r, null, '分 % 5 = ' + k);
  }
});

await t('締切まで 2〜6 分のレースだけ、締切の近い順に 8 レースまで', async () => {
  const tick = M0 + 2;
  at(tick * 60000 + 500);
  const rows = [];
  for (let lead = -1; lead <= 7; lead++) rows.push([1, 10 + lead, tick + lead]);
  for (let s = 2; s <= 9; s++) rows.push([s, 1, tick + 5]);
  const due = L.labOddsDue(JSON.parse(indexWith(rows)), tick);
  assert.strictEqual(due.length, 8);
  assert.deepStrictEqual(
    due.slice(0, 5).map((d) => d.closeMin - tick),
    [2, 3, 4, 5, 5]
  );
  assert.ok(due.every((d) => d.closeMin - tick >= 2 && d.closeMin - tick <= 6));
  assert.deepStrictEqual(
    L.labOddsDue(JSON.parse(indexWith(rows.slice(0, 9))), tick).map((d) => d.closeMin - tick),
    [2, 3, 4, 5, 6]
  );
});

await t('取ったオッズを 1 件にまとめて書く（14 日で消える）。取れたレースが無ければ書かない', async () => {
  const tick = M0 + 2;
  at(tick * 60000 + 500);
  const kv = makeKV();
  await kv.put(
    P.PUSH_KEYS.index,
    indexWith([
      [3, 5, tick + 3],
      [12, 1, tick + 4],
      [7, 9, tick + 20],
    ])
  );
  pages = allPages();
  const before = kv.puts.length;
  const r = await L.labOddsTick({ BOATRACE_KV: kv }, tick * 60000, P.PUSH_KEYS.index);
  assert.deepStrictEqual(r, { races: 2, got: 2, early: 0, early_got: 0, wrote: true });
  assert.strictEqual(kv.puts.length - before, 1, '書込は 1 回');
  const put = kv.puts[kv.puts.length - 1];
  assert.strictEqual(put.key, `labodds:${HD}:${tick}`);
  assert.strictEqual(put.opts && put.opts.expirationTtl, 14 * 86400);
  const doc = JSON.parse(await kv.get(`labodds:${HD}:${tick}`));
  assert.deepStrictEqual(Object.keys(doc.r).sort(), ['12-1', '3-5']);
  assert.ok(!('m' in doc), '全部取れた回に理由は無い');
  assert.deepStrictEqual(doc.s, [8, 0]);
  const r35 = doc.r['3-5'];
  assert.strictEqual(r35.c, tick + 3);
  assert.strictEqual(Object.keys(r35.w).length, 6);
  assert.strictEqual(Object.keys(r35.x).length, 30);
  assert.strictEqual(Object.keys(r35.q).length, 15);
  assert.strictEqual(Object.keys(r35.t).length, 120);
  assert.strictEqual(Object.keys(r35.r).length, 20);
  // 公式ページの URL（場は 2 桁、その日の日付）
  assert.ok(
    calls.some((u) => u === `https://www.boatrace.jp/owpc/pc/race/odds3t?rno=5&jcd=03&hd=${HD}`),
    calls.join('\n')
  );
  assert.strictEqual(calls.filter((u) => u.includes('boatrace.jp')).length, 8, '2 レース × 4 ページ');
  // どのページも取れない回は、理由だけを 1 件書く
  pages = {};
  const kv2 = makeKV();
  await kv2.put(P.PUSH_KEYS.index, indexWith([[3, 5, tick + 3]]));
  const n2 = kv2.puts.length;
  const r2 = await L.labOddsTick({ BOATRACE_KV: kv2 }, tick * 60000, P.PUSH_KEYS.index);
  assert.deepStrictEqual(r2, { races: 1, got: 0, early: 0, early_got: 0, wrote: true });
  assert.strictEqual(kv2.puts.length - n2, 1);
  const doc2 = JSON.parse(await kv2.get(`labodds:${HD}:${tick}`));
  assert.deepStrictEqual(doc2.r, {});
  assert.deepStrictEqual(doc2.m, { '3-5': { w: 'h404', x: 'h404', q: 'h404', t: 'h404', r: 'h404' } });
  assert.deepStrictEqual(doc2.s, [4, 0], '404 は取り直さない');
  // 締切の近いレースが無い回は、ページを読まない・書かない
  calls = [];
  const kv3 = makeKV();
  await kv3.put(P.PUSH_KEYS.index, indexWith([[3, 5, tick + 30]]));
  const r3 = await L.labOddsTick({ BOATRACE_KV: kv3 }, tick * 60000, P.PUSH_KEYS.index);
  assert.deepStrictEqual(r3, { races: 0, got: 0, early: 0, early_got: 0, wrote: false });
  assert.strictEqual(calls.length, 0);
});

await t(
  '2026-12-20: 締切まで 11〜15 分のレースの単勝も、同じ文書に入れる（e）。単勝のページだけ・8 レースまで',
  async () => {
    const tick = M0 + 2;
    at(tick * 60000 + 500);
    const kv = makeKV();
    const rows = [[3, 5, tick + 3]];
    for (let lead = 9; lead <= 17; lead++) rows.push([4, lead, tick + lead]);
    for (let s = 10; s <= 17; s++) rows.push([s, 1, tick + 13]);
    await kv.put(P.PUSH_KEYS.index, indexWith(rows));
    pages = allPages();
    const before = kv.puts.length;
    const r = await L.labOddsTick({ BOATRACE_KV: kv }, tick * 60000, P.PUSH_KEYS.index);
    assert.deepStrictEqual(r, { races: 1, got: 1, early: 8, early_got: 8, wrote: true });
    assert.strictEqual(kv.puts.length - before, 1, '書込は回ごとに 1 回のまま');
    const doc = JSON.parse(await kv.get(`labodds:${HD}:${tick}`));
    assert.deepStrictEqual(Object.keys(doc.r), ['3-5']);
    const keys = Object.keys(doc.e);
    assert.strictEqual(keys.length, 8);
    for (const k of keys) {
      const e = doc.e[k];
      assert.deepStrictEqual(Object.keys(e).sort(), ['c', 'w']);
      assert.ok(e.c - tick >= 11 && e.c - tick <= 15, k);
      assert.strictEqual(Object.keys(e.w).length, 6);
    }
    assert.ok(!keys.includes('4-9') && !keys.includes('4-10') && !keys.includes('4-16'), '11〜15 分だけ');
    const bj = calls.filter((u) => u.includes('boatrace.jp'));
    assert.strictEqual(bj.length, 4 + 8, '直前 1 レース × 4 ページ + 少し前 8 レース × 単勝 1 ページ');
    assert.strictEqual(bj.filter((u) => /\/oddstf\?/.test(u)).length, 1 + 8);
  }
);

await t('2026-12-20: 1 回に読むページは 32 枚まで（直前のレースが多い回は、少し前の分を減らす）', async () => {
  const tick = M0 + 2;
  at(tick * 60000 + 500);
  for (const [nDue, nEarly] of [
    [0, 8],
    [6, 8],
    [7, 4],
    [8, 0],
  ]) {
    const kv = makeKV();
    const rows = [];
    for (let i = 0; i < nDue; i++) rows.push([1 + i, 1, tick + 2 + (i % 5)]);
    for (let i = 0; i < 10; i++) rows.push([1 + i, 2, tick + 11 + (i % 5)]);
    await kv.put(P.PUSH_KEYS.index, indexWith(rows));
    pages = allPages();
    calls = [];
    const r = await L.labOddsTick({ BOATRACE_KV: kv }, tick * 60000, P.PUSH_KEYS.index);
    assert.deepStrictEqual([r.races, r.early], [nDue, nEarly], '直前 ' + nDue);
    const n = calls.filter((u) => u.includes('boatrace.jp')).length;
    assert.ok(n <= L.LAB_ODDS_MAX_PAGES, n + ' 枚');
    // subrequest: 32 件 + 毎分の通知 6 件で 50 件の内
    assert.ok(n + 6 <= 50);
  }
});

await t('2026-12-20: 少し前のレースだけの回も書く。どれも取れなければ書かない', async () => {
  const tick = M0 + 2;
  at(tick * 60000 + 500);
  const kv = makeKV();
  await kv.put(P.PUSH_KEYS.index, indexWith([[6, 2, tick + 12]]));
  pages = allPages();
  const before = kv.puts.length;
  const r = await L.labOddsTick({ BOATRACE_KV: kv }, tick * 60000, P.PUSH_KEYS.index);
  assert.deepStrictEqual(r, { races: 0, got: 0, early: 1, early_got: 1, wrote: true });
  assert.strictEqual(kv.puts.length - before, 1);
  const doc = JSON.parse(await kv.get(`labodds:${HD}:${tick}`));
  assert.deepStrictEqual([Object.keys(doc.r).length, Object.keys(doc.e)], [0, ['6-2']]);
  pages = {};
  const kv2 = makeKV();
  await kv2.put(P.PUSH_KEYS.index, indexWith([[6, 2, tick + 12]]));
  const n2 = kv2.puts.length;
  const r2 = await L.labOddsTick({ BOATRACE_KV: kv2 }, tick * 60000, P.PUSH_KEYS.index);
  assert.deepStrictEqual(r2, { races: 0, got: 0, early: 1, early_got: 0, wrote: false });
  assert.strictEqual(kv2.puts.length, n2);
});

await t('2026-12-20: 少し前の単勝は、レースごとに 1 回だけ当たる（5 分ごとの回で、締切まで 11〜15 分）', async () => {
  for (let cm = M0 + 20; cm < M0 + 30; cm++) {
    let hit = 0;
    for (let w = M0; w < M0 + 30; w++) {
      if (((w % 5) + 5) % 5 !== L.LAB_ODDS_PHASE) continue;
      if (L.labOddsEarlyDue({ r: [[1, 1, cm]] }, w).length) hit++;
    }
    assert.strictEqual(hit, 1, '締切 ' + cm);
  }
});

await t('一部のページだけ取れたレースは、取れた券種だけ入れる', async () => {
  const tick = M0 + 2;
  at(tick * 60000 + 500);
  const kv = makeKV();
  await kv.put(P.PUSH_KEYS.index, indexWith([[3, 5, tick + 3]]));
  pages = { oddstf: winPage(), odds3t: triPage() };
  await L.labOddsTick({ BOATRACE_KV: kv }, tick * 60000, P.PUSH_KEYS.index);
  const doc = JSON.parse(await kv.get(`labodds:${HD}:${tick}`));
  assert.deepStrictEqual(Object.keys(doc.r['3-5']).sort(), ['c', 't', 'w']);
  assert.deepStrictEqual(doc.m, { '3-5': { x: 'h404', q: 'h404', r: 'h404' } });
});

await t('書込は 5 分に 1 回まで。レースのある時間（8:30〜21:00）だけなら 1 日 150 回ほど', async () => {
  const kv = makeKV();
  const day0 = Date.UTC(2026, 11, 14, 15, 0, 0); // 00:00 JST
  const m0 = Math.floor(day0 / 60000);
  const rows = [];
  // 8:30〜21:00 JST に 2 分おきに締切（全場の合計より多め）
  for (let m = 8 * 60 + 30; m <= 21 * 60; m += 2) rows.push([1 + (m % 24), 1 + (m % 12), m0 + m]);
  await kv.put(P.PUSH_KEYS.index, indexWith(rows));
  pages = allPages();
  const n0 = kv.puts.length;
  for (let m = 0; m < 1440; m++) {
    at((m0 + m) * 60000);
    await L.labOddsTick({ BOATRACE_KV: kv }, (m0 + m) * 60000, P.PUSH_KEYS.index);
  }
  const n = kv.puts.length - n0;
  // 2026-12-20: 少し前（11〜15 分）の単勝だけがある回（朝の最初のレースの前）の分、数回増える
  assert.ok(n >= 140 && n <= 155, '書込 ' + n + ' 回');
  const perTick = {};
  kv.puts.slice(n0).forEach((p) => (perTick[p.key] = (perTick[p.key] || 0) + 1));
  assert.ok(
    Object.values(perTick).every((v) => v === 1),
    '同じ回に 2 回書かない'
  );
});

await t('どのレースも 1 回だけ取る（締切まで 2〜6 分の回）。アプリが探す回（_labTickFor と前後 2 回）に入っている', async () => {
  const c = quietCtx();
  for (let cm = M0; cm < M0 + 30; cm++) {
    const w = L.labTickFor(cm);
    assert.strictEqual(((w % 5) + 5) % 5, 2);
    assert.ok(cm - w >= 2 && cm - w <= 6, 'lead ' + (cm - w));
    // その回に、そのレースを取る。ほかの回では取らない
    for (let k = -3; k <= 3; k++)
      assert.strictEqual(L.labOddsDue({ r: [[1, 1, cm]] }, w + 5 * k).length, k === 0 ? 1 : 0, cm + ' ' + k);
    assert.ok([0, -5, 5, -10, 10].some((o) => c._labTickFor(cm) + o === w), 'cm ' + cm);
  }
});

console.log('[2026-12-25: 時間切れ・取り直し・理由]');

const HTML = { oddstf: winPage(), odds2tf: ex2Page(), odds3t: triPage(), odds3f: trioPage() };
// 応答に sec(url, 何回目) 秒かかる公式サイト。同時に待っている数と、送った時刻を記録する
function slowSite(sec, status) {
  const seen = new Map();
  const log = { max: 0, sent: [] };
  let open = 0;
  netFn = (u, init, kind) => {
    const n = (seen.get(u) || 0) + 1;
    seen.set(u, n);
    log.sent.push({ u, n, at: Date.now(), kind });
    open++;
    log.max = Math.max(log.max, open);
    return new Promise((resolve, reject) => {
      const s = sec(u, n, kind);
      const tm = setTimeout(() => {
        open--;
        const st = status ? status(u, n, kind) : 200;
        resolve(new Response(st === 200 ? HTML[kind] : 'x', { status: st }));
      }, s * 1000);
      init.signal.addEventListener('abort', () => {
        clearTimeout(tm);
        open--;
        reject(new Error('aborted'));
      });
    });
  };
  return log;
}
async function slowTick(rows, sec, status, delay) {
  const tick = M0 + 2;
  const kv = makeKV();
  await kv.put(P.PUSH_KEYS.index, indexWith(rows.map(([s, r, lead]) => [s, r, tick + lead])));
  const n0 = kv.puts.length;
  const log = slowSite(sec, status);
  const start = tick * 60000 + (delay == null ? 1000 : delay);
  const v = await virtual(start, () => L.labOddsTick({ BOATRACE_KV: kv }, tick * 60000, P.PUSH_KEYS.index));
  const raw = await kv.get(`labodds:${HD}:${tick}`);
  return { ...v, log, doc: raw && JSON.parse(raw), puts: kv.puts.length - n0, start, tick };
}
const FULL = ['c', 'q', 'r', 't', 'w', 'x'];

await t(
  '公式が 1 枚 10 秒かかっても、同じ回の 3 レースが全部そろう（同時に待つのは 6 枚まで。少し前の単勝は後）',
  async () => {
    const r = await slowTick(
      [
        [1, 1, 2],
        [2, 1, 3],
        [3, 1, 5],
        [4, 1, 12],
        [5, 1, 14],
      ],
      () => 10
    );
    for (const k of ['1-1', '2-1', '3-1']) assert.deepStrictEqual(Object.keys(r.doc.r[k]).sort(), FULL, k);
    assert.ok(!r.doc.m);
    assert.deepStrictEqual(r.doc.s, [14, 0]);
    assert.strictEqual(r.log.max, 6);
    assert.deepStrictEqual(
      r.log.sent.slice(0, 12).map((x) => +/jcd=(\d+)/.exec(x.u)[1]),
      [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3],
      '締切の近いレースから、レースごとに'
    );
    assert.strictEqual(r.ms, 30000);
    assert.strictEqual(r.puts, 1);
  }
);

await t('時間切れ・5xx のページだけ、1 回だけ取り直す。取れれば理由は残らない', async () => {
  const r = await slowTick(
    [[1, 1, 3]],
    (u, n, k) => (k === 'odds3t' && n === 1 ? 99 : 9),
    (u, n, k) => (k === 'odds3f' && n === 1 ? 503 : 200)
  );
  assert.deepStrictEqual(Object.keys(r.doc.r['1-1']).sort(), FULL);
  assert.ok(!r.doc.m);
  assert.deepStrictEqual(r.doc.s, [6, 2]);
  const tri = r.log.sent.filter((x) => x.kind === 'odds3t');
  assert.deepStrictEqual(
    tri.map((x) => x.at - r.start),
    [0, L.LAB_ODDS_FETCH_TIMEOUT_MS],
    '時間切れは 25 秒'
  );
  assert.strictEqual(L.LAB_ODDS_FETCH_TIMEOUT_MS, 25000, '公式の 8〜10 秒より十分長い');
  assert.ok(L.LAB_ODDS_BUDGET_MS < 60000, '次の分の cron までに終える');
  // つながらない時も取り直す
  let n = 0;
  pages = allPages();
  const kv = makeKV();
  await kv.put(P.PUSH_KEYS.index, indexWith([[1, 1, M0 + 5]]));
  at((M0 + 2) * 60000);
  netFn = async (u, init, kind) => {
    if (n++ === 0) throw new Error('reset');
    return new Response(HTML[kind]);
  };
  await L.labOddsTick({ BOATRACE_KV: kv }, (M0 + 2) * 60000, P.PUSH_KEYS.index);
  const d0 = JSON.parse(await kv.get(`labodds:${HD}:${M0 + 2}`));
  assert.deepStrictEqual([d0.s, d0.m], [[5, 1], undefined]);
  // 取り直しを送る時間が無いまま終わったページには、1 回目の理由を残す
  const slow = await slowTick(
    [
      [1, 1, 3],
      [2, 1, 3],
    ],
    () => 99
  );
  assert.deepStrictEqual(new Set(Object.values(slow.doc.m).flatMap((x) => Object.values(x))), new Set(['to']));
  assert.ok(slow.doc.s[0] < 16, '最後の分は送っていない');
  // 2 回とも取れなければ、そこで止める
  const r2 = await slowTick(
    [[1, 1, 3]],
    () => 9,
    (u, n, k) => (k === 'odds3t' ? 500 : 200)
  );
  assert.deepStrictEqual(r2.doc.m, { '1-1': { t: 'h500' } });
  assert.deepStrictEqual(r2.doc.s, [5, 1]);
});

await t('断られたページ（403 / 429）は取り直さない。2 枚断られたら、その回の残りは送らない', async () => {
  const one = await slowTick(
    [[1, 1, 3]],
    () => 9,
    (u, n, k) => (k === 'odds3t' ? 403 : 200)
  );
  assert.deepStrictEqual(one.doc.m, { '1-1': { t: 'h403' } });
  assert.deepStrictEqual(one.doc.s, [4, 0]);
  const all = await slowTick(
    [
      [1, 1, 3],
      [2, 1, 4],
      [3, 1, 5],
      [4, 1, 12],
    ],
    () => 9,
    () => 429
  );
  assert.ok(all.doc.s[0] <= 7, '送ったのは ' + all.doc.s[0]);
  assert.strictEqual(all.doc.m['3-1'].t, 'stop');
  assert.strictEqual(all.doc.m['1-1'].t, 'h429');
  assert.strictEqual(all.puts, 1);
});

await t('いちばん早い締切より前に、全部終える。締切の後まで取り直さない', async () => {
  for (const lead of [2, 3, 4, 6]) {
    for (const s of [8, 10, 14, 24, 99]) {
      for (const delay of [0, 3000, 20000]) {
        const rows = [
          [1, 1, lead],
          [2, 1, 5],
          [3, 1, 5],
          [4, 1, 12],
        ];
        const r = await slowTick(rows, () => s, null, delay);
        const name = `締切まで ${lead} 分・応答 ${s} 秒・遅れ ${delay}`;
        const close = (r.tick + lead) * 60000;
        assert.ok(r.doc.at < close, name);
        assert.ok(r.ms <= L.LAB_ODDS_BUDGET_MS, name + ' ' + r.ms);
        assert.ok(
          r.log.sent.every((x) => x.at + L.LAB_ODDS_MIN_SEND_MS < close),
          name
        );
        assert.ok(r.log.sent.length <= L.LAB_ODDS_MAX_PAGES && r.puts === 1, name);
        // 取れたか、理由があるか
        for (const [st, rn] of rows.slice(0, 3)) {
          const k = st + '-' + rn;
          const have = Object.keys(r.doc.r[k] || {}).filter((x) => x !== 'c');
          const miss = Object.keys((r.doc.m || {})[k] || {});
          assert.deepStrictEqual([...have, ...miss].sort(), ['q', 'r', 't', 'w', 'x'], name + ' ' + k);
        }
      }
    }
  }
});

await t('cron が遅れて間に合わないレースは外し、ほかのレースは取る', async () => {
  const r = await slowTick(
    [
      [1, 1, 2],
      [2, 1, 5],
    ],
    () => 9,
    null,
    110000
  );
  assert.deepStrictEqual(Object.keys(r.doc.r), ['2-1']);
  assert.deepStrictEqual(Object.keys(r.doc.r['2-1']).sort(), FULL);
  assert.deepStrictEqual(r.doc.m, { '1-1': { w: 'late', x: 'late', q: 'late', t: 'late', r: 'late' } });
  assert.strictEqual(r.log.sent.length, 4);
});

await t('いちばん重い回でも、取り直しを入れて 32 枚まで', async () => {
  const rows = [];
  for (let i = 0; i < 7; i++) rows.push([1 + i, 1, 5]);
  for (let i = 0; i < 4; i++) rows.push([10 + i, 1, 12]);
  const r = await slowTick(
    rows,
    () => 1,
    () => 500
  );
  assert.strictEqual(r.log.sent.length, L.LAB_ODDS_MAX_PAGES);
  assert.deepStrictEqual(r.doc.s, [32, 0]);
  const r2 = await slowTick(
    rows.slice(0, 6),
    () => 1,
    () => 500
  );
  assert.deepStrictEqual(r2.doc.s, [32, 8]);
});

await t('ページは届いたがオッズが無い時は none（取り直さない）', async () => {
  const tick = M0 + 2;
  at(tick * 60000);
  const kv = makeKV();
  await kv.put(P.PUSH_KEYS.index, indexWith([[3, 5, tick + 3]]));
  pages = { ...allPages(), odds3t: '<html>お待ちください</html>', odds2tf: page(table(exactaRows())) };
  await L.labOddsTick({ BOATRACE_KV: kv }, tick * 60000, P.PUSH_KEYS.index);
  const doc = JSON.parse(await kv.get(`labodds:${HD}:${tick}`));
  assert.deepStrictEqual(doc.m, { '3-5': { q: 'none', t: 'none' } });
  assert.deepStrictEqual(doc.s, [4, 0]);
});

console.log('[配る・cron]');

await t('/api/lab-odds: 日付と回の分で読む。40 個まで。日付の形が違えば 400', async () => {
  const kv = makeKV();
  await kv.put(`labodds:${HD}:${M0 + 2}`, JSON.stringify({ v: 1, r: { '3-5': { c: M0 + 4 } } }));
  const env = { BOATRACE_KV: kv };
  let res = await worker.fetch(new Request(`https://w.example/api/lab-odds?hd=${HD}&t=${M0 + 2},${M0 + 7}`), env, {});
  assert.strictEqual(res.status, 200);
  const j = await res.json();
  assert.deepStrictEqual(Object.keys(j.docs), [String(M0 + 2)]);
  assert.strictEqual(j.docs[M0 + 2].r['3-5'].c, M0 + 4);
  res = await worker.fetch(new Request(`https://w.example/api/lab-odds?hd=2026-12-15&t=${M0}`), env, {});
  assert.strictEqual(res.status, 400);
  res = await worker.fetch(new Request(`https://w.example/api/lab-odds?hd=${HD}`), env, {});
  assert.strictEqual(res.status, 400);
  const many = Array.from({ length: 60 }, (_, i) => M0 + 2 - i * 5).join(',');
  L.resetLabOddsMemory(); // 上で読んだ分を覚えているので
  let gets = 0;
  const kv2 = { get: async () => (gets++, null) };
  res = await worker.fetch(new Request(`https://w.example/api/lab-odds?hd=${HD}&t=${many}`), { BOATRACE_KV: kv2 }, {});
  assert.strictEqual(res.status, 200);
  assert.strictEqual(gets, 40);
});

// 2026-12-29: 読み出し口が KV の無料枠（読み取り 1 日 10 万回）を使い切らないようにする
const askLab = (kv, ts, hd) => worker.fetch(new Request(`https://w.example/api/lab-odds?hd=${hd || HD}&t=${ts.join(',')}`), { BOATRACE_KV: kv }, {});
await t('/api/lab-odds: 控えのありえない回（5 分の回でない・日付違い・古い・先）は KV を読まない', async () => {
  at((M0 + 60) * 60000);
  L.resetLabOddsMemory();
  let gets = 0;
  const kv = { get: async () => (gets++, null) };
  const res = await askLab(kv, [M0, M0 + 1, M0 + 2 - 1440, M0 + 2 - 20 * 1440, M0 + 2 + 200, '99999999']);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual((await res.json()).docs, {});
  assert.strictEqual(gets, 0);
  await askLab(kv, [M0 + 2, M0 + 2, M0 + 2]);
  assert.strictEqual(gets, 1, '同じ回は 1 度だけ');
});
await t('/api/lab-odds: 読んだ控えは覚えておく。無かった新しい回は 1 分後に読み直す', async () => {
  L.resetLabOddsMemory();
  const kv = makeKV();
  const real = kv.get.bind(kv);
  let gets = 0;
  kv.get = (k) => (gets++, real(k));
  await kv.put(`labodds:${HD}:${M0 + 2}`, JSON.stringify({ v: 1, r: { a: 1 } }));
  at((M0 + 8) * 60000);
  for (let i = 0; i < 50; i++) assert.deepStrictEqual(Object.keys((await (await askLab(kv, [M0 + 2, M0 + 7])).json()).docs), [String(M0 + 2)]);
  assert.strictEqual(gets, 2);
  await kv.put(`labodds:${HD}:${M0 + 7}`, JSON.stringify({ v: 1, r: {} }));
  at((M0 + 9) * 60000 + 1000);
  assert.strictEqual(Object.keys((await (await askLab(kv, [M0 + 2, M0 + 7])).json()).docs).length, 2, '後から書かれた分が読める');
  assert.strictEqual(gets, 3);
});
await t('/api/lab-odds: 1 時間に読む数を超えたら 429（KV を読まない）。次の時間には戻る', async () => {
  L.resetLabOddsMemory();
  let gets = 0;
  const kv = { get: async () => (gets++, null) };
  const day = (d) => {
    const ms = (M0 - d * 1440) * 60000;
    return new Date(ms + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
  };
  at((M0 + 60) * 60000);
  let last;
  for (let n = 0; n < 80; n++) {
    const d = n % 14, from = M0 - d * 1440 + 2 - Math.floor(n / 14) * 200;
    last = await askLab(kv, Array.from({ length: 40 }, (_, i) => from - i * 5).filter((x) => new Date((x + 540) * 60000).toISOString().slice(0, 10).replace(/-/g, '') === day(d)), day(d));
    if (last.status === 429) break;
  }
  assert.strictEqual(last.status, 429);
  assert.ok(gets <= L.LAB_ODDS_READS_PER_HOUR && gets > L.LAB_ODDS_READS_PER_HOUR - 41, String(gets));
  assert.strictEqual(last.headers.get('cache-control'), 'no-store');
  at((M0 + 60 + 61) * 60000);
  assert.strictEqual((await askLab(kv, [M0 + 2])).status, 200);
  L.resetLabOddsMemory();
});
await t('/api/lab-odds: 1 つでも読めなければ 503（一部だけを返さない）。次は読み直す', async () => {
  L.resetLabOddsMemory();
  at((M0 + 60) * 60000);
  let bad = true;
  const kv = { get: async (k) => { if (bad && k.endsWith(String(M0 + 7))) throw new Error('kv'); return JSON.stringify({ v: 1, r: {} }); } };
  const res = await askLab(kv, [M0 + 2, M0 + 7]);
  assert.strictEqual(res.status, 503);
  assert.strictEqual(res.headers.get('cache-control'), 'no-store');
  bad = false;
  assert.strictEqual(Object.keys((await (await askLab(kv, [M0 + 2, M0 + 7])).json()).docs).length, 2);
});
await t('/api/lab-odds: 裏ページの表の更新 (scripts/lab_recent.mjs) が読む回は、全部通る', async () => {
  const { ticksOfDay } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'lab_recent.mjs')).href);
  const now = (M0 + 1440) * 60000;
  for (const x of ticksOfDay(HD)) assert.ok(L.labTickValid(x, HD, now), String(x));
});

await t('毎分の cron から呼ばれる（分 % 5 = 2 の回に控えを書く）。データ更新の cron では動かない', async () => {
  const tick = M0 + 2;
  at(tick * 60000 + 500);
  const kv = makeKV();
  await kv.put(P.PUSH_KEYS.index, indexWith([[3, 5, tick + 3]]));
  pages = allPages();
  await worker.scheduled({ cron: P.PUSH_CRON, scheduledTime: tick * 60000 }, { BOATRACE_KV: kv }, { waitUntil() {} });
  assert.ok(await kv.get(`labodds:${HD}:${tick}`), '書いた');
  calls = [];
  const kv2 = makeKV();
  await kv2.put(P.PUSH_KEYS.index, indexWith([[3, 5, tick + 3]]));
  await worker.scheduled(
    { cron: P.MAIN_CRONS[0], scheduledTime: tick * 60000 },
    { BOATRACE_KV: kv2 },
    { waitUntil() {} }
  );
  assert.strictEqual(await kv2.get(`labodds:${HD}:${tick}`), null);
  assert.ok(!calls.some((u) => /odds3t|odds3f|oddstf|odds2tf/.test(u)), 'データ更新の cron はオッズのページを読まない');
});

clockBack();
console.log(`\n合計: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
