/**
 * Cloudflare Worker /orig-exhibition-proxy の取りに行く先（2026-12-06）
 *   実際の worker モジュールを読み込み、fetch を差し替えて 1 リクエストずつ通す。
 *   唐津のサイトが 11/30 ごろに作りを変え、前のページ (page=yosou-cyokuzen&race=N) は
 *   「404 NOT FOUND」のページ（HTTP は 200）になった。オリジナル展示（一周/まわり足/直線）の表は
 *   「展示タイム」のタブ page=yosou-tenjitime&nthday=YYYYMMDD&race=N にある。
 *     - 唐津は日付付きの「展示タイム」のページを、正直な UA と Referer で取り、そのまま返す
 *     - 桐生・福岡（同じ作りの別サイト）は ajax_cyokuzen.php?race=N のまま
 *     - 日付・レース番号の形が違えば 400（取りに行かない）
 *     - 取得元が 404 なら 502
 *   読み取り（表の解析）は test_orig_exhibition_parse.py（取得側）と
 *   tests/e2e/critical_flow.smoke.spec.mjs（アプリの _parseKiryu）。同じ実ページのフィクスチャを使う。
 *
 *   node scripts/tests/test_orig_exhibition_proxy.mjs
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const fx = (n) => fs.readFileSync(path.join(HERE, 'fixtures', n), 'utf8');
const KARATSU_R05 = fx('karatsu_yosou_tenjitime_R05.html');

let upstream = [];
let respond = null;
globalThis.fetch = async (input, opt) => {
  const u = String(input && input.url ? input.url : input);
  upstream.push({ url: u, headers: (opt && opt.headers) || {} });
  return respond(u);
};
const page = (body, status) => new Response(body, { status: status || 200, headers: { 'content-type': 'text/html' } });

const worker = (await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'worker.js')).href)).default;
const CTX = { waitUntil() {} };
async function get(q) {
  return worker.fetch(
    new Request('https://w.example.dev/orig-exhibition-proxy?' + q, { headers: { origin: 'https://inotaka1979.github.io' } }),
    {},
    CTX
  );
}

let pass = 0, fail = 0;
async function t(name, fn) {
  upstream = [];
  respond = () => page(KARATSU_R05);
  try { await fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', e.message); fail++; }
}

console.log('[/orig-exhibition-proxy: 取りに行く先]');

await t('唐津: 日付付きの「展示タイム」のページを取り、そのまま返す', async () => {
  const res = await get('jcd=23&race=5&hd=20261206');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(upstream.length, 1);
  assert.strictEqual(upstream[0].url, 'https://www.boatrace-karatsu.jp/sp/index.php?page=yosou-tenjitime&nthday=20261206&race=5');
  assert.strictEqual(upstream[0].headers.Referer, 'https://www.boatrace-karatsu.jp/sp/');
  assert.match(upstream[0].headers['User-Agent'], /boatrace-scrape-trigger/);
  assert.strictEqual(await res.text(), KARATSU_R05);
  assert.match(res.headers.get('content-type') || '', /text\/html/);
  assert.match(res.headers.get('cache-control') || '', /max-age=20/);
});

await t('唐津: レース番号は数にしてから入れる（"05" → race=5）・日付はそのまま', async () => {
  await get('jcd=23&race=05&hd=20261207');
  assert.strictEqual(upstream[0].url, 'https://www.boatrace-karatsu.jp/sp/index.php?page=yosou-tenjitime&nthday=20261207&race=5');
});

await t('唐津: 前のページ (yosou-cyokuzen) は取りに行かない', async () => {
  for (let r = 1; r <= 12; r++) await get(`jcd=23&race=${r}&hd=20261206`);
  assert.strictEqual(upstream.length, 12);
  for (const u of upstream) {
    assert.ok(!/yosou-cyokuzen/.test(u.url), u.url);
    assert.ok(/page=yosou-tenjitime&nthday=20261206&race=\d+$/.test(u.url), u.url);
  }
});

await t('桐生・福岡は ajax_cyokuzen.php?race=N のまま', async () => {
  await get('jcd=1&race=8&hd=20261206');
  await get('jcd=22&race=8&hd=20261206');
  assert.deepStrictEqual(upstream.map((u) => u.url), [
    'https://www.kiryu-kyotei.com/sp/ajax/ajax_cyokuzen.php?race=8',
    'https://www.boatrace-fukuoka.com/sp/ajax/ajax_cyokuzen.php?race=8',
  ]);
});

await t('日付・レース番号の形が違えば 400（取りに行かない）', async () => {
  for (const q of ['jcd=23&race=5&hd=2026126', 'jcd=23&race=5&hd=2026-12-06', 'jcd=23&race=x&hd=20261206', 'jcd=23&hd=20261206']) {
    const res = await get(q);
    assert.strictEqual(res.status, 400, q);
  }
  assert.strictEqual(upstream.length, 0);
});

await t('取得元が 404 なら 502', async () => {
  respond = () => page('not found', 404);
  const res = await get('jcd=23&race=5&hd=20261206');
  assert.strictEqual(res.status, 502);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
