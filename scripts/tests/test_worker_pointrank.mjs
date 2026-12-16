/**
 * 公式の得点率を Worker が読んで配る（2026-12-16。cloudflare-worker/points_official.js の GET /api/pointrank）
 *
 *   利用者の指摘「それだと減点等がわからない」「ドリーム戦等の特典も変わるはず」。自前の計算では事故の減点も
 *   ドリーム戦などの点も入らないので、公式サイトの得点率の一覧ページ（race/pointrank）を Worker が 1 場ずつ読む。
 *   - 表の読み方: 「得点率」の文字のある表の、「得点率」の見出しの位置（colspan を広げた位置）の数を読む。
 *     登録番号は行のどこかの 4 桁の数（選手名のセルに一緒に入っていても読む）。6 人に満たなければ使わない
 *   - 今日と昨日の分だけ・場の番号は 01〜24。edge に 10 分（失敗は 2 分）。1 分に 20 回まで。403/429 の後は 10 分休む
 *   - 応答に diag（表の数・見出し・読めた行・HTTP の状態・バイト数・かかった時間）を入れ、デプロイ後に確かめられるようにする
 *
 *   公式ページの実物は、この開発環境から取れなかった（boatrace.jp への接続が許されていない）。
 *   下の HTML は、よくある作り（見出し 2 段・colspan・選手名と登録番号が同じセル）を手で組んだもの。
 *
 *   node scripts/tests/test_worker_pointrank.mjs
 */

import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// ─── 外向きの通信と edge cache の代役 ───────────────────────────
const store = new Map();
globalThis.caches = {
  default: {
    async match(req) {
      const r = store.get(String(req.url || req));
      return r ? r.clone() : undefined;
    },
    async put(req, res) {
      store.set(String(req.url || req), res.clone());
    },
  },
};
let page = null; // HTML か { status } か Error
let calls = [];
globalThis.fetch = async (input, opt) => {
  const u = String(input && input.url ? input.url : input);
  calls.push({ url: u, opt });
  if (page instanceof Error) throw page;
  if (page && typeof page === 'object') return new Response('no', { status: page.status });
  return new Response(page == null ? 'no' : page, { status: page == null ? 404 : 200 });
};

const PO = await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'points_official.js')).href);
const worker = (await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'worker.js')).href)).default;

let pass = 0,
  fail = 0;
async function t(name, fn) {
  page = null;
  calls = [];
  store.clear();
  PO._resetPointRankState();
  try {
    await fn();
    console.log('  PASS:', name);
    pass++;
  } catch (e) {
    console.log('  FAIL:', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e);
    fail++;
  }
}

function jst(ms) {
  const d = new Date(ms + 9 * 3600000);
  return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
}
const TODAY = jst(Date.now());
const YDAY = jst(Date.now() - 86400000);

const RACERS = [
  [1, 4677, '片橋　幸貴', '８．３３', 50, 6],
  [2, 4320, '峰　竜太', '8.00', 48, 6],
  [3, 3941, '池田　浩二', '7.67', 46, 6],
  [4, 5121, '定松　勇樹', '7.00', 42, 6],
  [5, 4444, '桐生　順平', '6.50', 39, 6],
  [6, 4024, '井口　佳典', '6.20', 31, 5],
  [7, 3897, '白井　英治', '-1.40', -7, 5],
];
// 見出し 2 段（日ごとの colspan）・選手名のセルに登録番号・全角の数・<br>
function pageHtml(racers = RACERS) {
  const head =
    '<table class="is-w495"><thead><tr><th rowspan="2">順位</th><th rowspan="2">ボートレーサー</th>' +
    '<th rowspan="2">得点率</th><th colspan="2">1日目</th><th colspan="2">2日目</th><th rowspan="2">得点</th>' +
    '<th rowspan="2">出走回数</th></tr><tr><th>前半</th><th>後半</th><th>前半</th><th>後半</th></tr></thead><tbody>';
  const rows = racers
    .map(
      ([rk, no, name, rate, pts, n]) =>
        `<tr><td>${rk}</td><td><a href="/owpc/pc/data/racersearch/profile?toban=${no}">${no}<br>${name}</a></td>` +
        `<td class="is-fBold">${rate}</td><td>1</td><td>3</td><td>2</td><td>Ｆ</td><td>${pts}</td><td>${n}</td></tr>`
    )
    .join('');
  return '<html><body><table><tr><td>開催</td></tr></table>' + head + rows + '</tbody></table></body></html>';
}

const APP = 'https://inotaka1979.github.io';
const get = (q) =>
  worker.fetch(
    new Request('https://w.example/api/pointrank' + q, { headers: { origin: APP } }),
    {},
    { waitUntil() {} }
  );

// ─── 表を読む ───────────────────────────────────────────────
await t('読む: 見出し 2 段・colspan・登録番号が選手名のセルにある表から、順位・得点率・得点・出走回数', () => {
  const p = PO.parsePointRank(pageHtml());
  assert.strictEqual(p.ok, true, JSON.stringify(p.diag));
  assert.strictEqual(p.rows.length, 7);
  assert.deepStrictEqual(p.rows[0], { no: 4677, rank: 1, rate: 8.33, pts: 50, n: 6 });
  assert.deepStrictEqual(p.rows[6], { no: 3897, rank: 7, rate: -1.4, pts: -7, n: 5 }, '減点でマイナスの得点率も読む');
  assert.deepStrictEqual(
    [p.diag.tables, p.diag.with_rate, p.diag.rows, p.diag.read],
    [2, 1, 7, 7],
    JSON.stringify(p.diag)
  );
  assert.ok(p.diag.header.includes('得点率'));
});
await t('読む: 登録番号が別の欄・見出しが td・同じ選手が 2 回あれば最初だけ・数でない得点率は飛ばす', () => {
  let h = '<table><tr><td>順</td><td>登番</td><td>選手</td><td>得点</td><td>得点率</td></tr>';
  for (let i = 0; i < 6; i++)
    h += `<tr><td>${i + 1}</td><td>${5000 + i}</td><td>名${i}</td><td>${40 - i}</td><td>${7 - i * 0.5}</td></tr>`;
  h += '<tr><td>7</td><td>5000</td><td>名</td><td>1</td><td>1.00</td></tr>';
  h += '<tr><td>8</td><td>5099</td><td>名</td><td>1</td><td>-</td></tr></table>';
  const p = PO.parsePointRank(h);
  assert.strictEqual(p.ok, true);
  assert.deepStrictEqual(
    p.rows.map((r) => [r.no, r.rate, r.pts, r.rank]),
    [
      [5000, 7, 40, 1],
      [5001, 6.5, 39, 2],
      [5002, 6, 38, 3],
      [5003, 5.5, 37, 4],
      [5004, 5, 36, 5],
      [5005, 4.5, 35, 6],
    ]
  );
});
await t('読めない時: 表が無い / 見出しが無い / 6 人に満たない（理由と diag を返す）', () => {
  assert.strictEqual(PO.parsePointRank('<html>メンテナンス中</html>').reason, 'no_table');
  assert.strictEqual(PO.parsePointRank('<table><tr><td>得点率は後で</td></tr></table>').reason, 'no_header');
  const few = PO.parsePointRank(pageHtml(RACERS.slice(0, 5)));
  assert.deepStrictEqual([few.ok, few.reason, few.rows.length], [false, 'few_rows', 5]);
  assert.strictEqual(PO.parsePointRank(null).reason, 'no_table');
});

await t('diag: 表の最初の行（[見出し]・|c 横の結合・|r 縦の結合）・題名・「得点率」の前後の本文', () => {
  const p = PO.parsePointRank(
    '<head><title>得点率順位｜BOAT RACE</title></head><script>var x="得点率";</script>' + pageHtml()
  );
  assert.strictEqual(p.diag.title, '得点率順位|BOAT RACE');
  assert.strictEqual(p.diag.sample.length, 1);
  assert.deepStrictEqual(p.diag.sample[0][0], [
    '[順位]|r2',
    '[ボートレーサー]|r2',
    '[得点率]|r2',
    '[1日目]|c2',
    '[2日目]|c2',
    '[得点]|r2',
    '[出走回数]|r2',
  ]);
  assert.deepStrictEqual(p.diag.sample[0][1], ['[前半]', '[後半]', '[前半]', '[後半]']);
  assert.deepStrictEqual(p.diag.sample[0][2].slice(0, 3), ['1', '4677 片橋 幸貴', '8.33']);
  assert.strictEqual(p.diag.sample[0].length, 8, '8 行まで');
  assert.ok(p.diag.text.startsWith('開催 順位') && !p.diag.text.includes('var x'), p.diag.text.slice(0, 40));
  const long =
    '<table><tr>' + '<td>得点率' + 'あ'.repeat(40) + '</td>'.repeat(1) + '<td>x</td>'.repeat(30) + '</tr></table>';
  const s = PO.parsePointRank(long).diag.sample[0][0];
  assert.strictEqual(s.length, 16, '16 セルまで');
  assert.strictEqual(s[0].length, 24, '1 セル 24 文字まで');
  const none = PO.parsePointRank(
    '<html><title>t</title><body><nav>メニュー</nav><p>データがありません</p></body></html>'
  );
  assert.deepStrictEqual([none.reason, none.diag.text, none.diag.sample], ['no_table', 'データがありません', []]);
  const tables = '<table><tr><td>得点率</td></tr></table>'.repeat(3);
  assert.strictEqual(PO.parsePointRank(tables).diag.sample.length, 2, '表は 2 つまで');
});

// ─── /api/pointrank ─────────────────────────────────────────
await t('口: jcd は 01〜24・hd は今日か昨日だけ（ほかは 400 で公式に行かない）', async () => {
  for (const q of ['', '?jcd=3&hd=' + TODAY, '?jcd=25&hd=' + TODAY, '?jcd=03&hd=2026121', '?jcd=03&hd=20200101']) {
    const r = await get(q);
    assert.strictEqual(r.status, 400, q);
  }
  assert.strictEqual(calls.length, 0);
  page = pageHtml();
  assert.strictEqual((await get('?jcd=03&hd=' + YDAY)).status, 200, '昨日は読める');
});
await t('口: 読めたら行と diag。正直な UA で公式の 1 ページだけ。2 回目は edge から（公式に行かない）', async () => {
  page = pageHtml();
  const r = await get('?jcd=03&hd=' + TODAY);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('x-cache'), 'MISS');
  assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=600');
  assert.strictEqual(r.headers.get('access-control-allow-origin'), APP, 'アプリから読める');
  const j = await r.json();
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.rows.length, 7);
  assert.strictEqual(j.reason, undefined);
  assert.deepStrictEqual([j.jcd, j.hd], ['03', TODAY]);
  assert.ok(j.diag.status === 200 && j.diag.bytes > 0 && typeof j.diag.ms === 'number' && j.diag.read === 7);
  assert.ok(!Number.isNaN(Date.parse(j.fetched_at)));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, `https://www.boatrace.jp/owpc/pc/race/pointrank?jcd=03&hd=${TODAY}`);
  assert.ok(/boatrace-scrape-worker/.test(calls[0].opt.headers['User-Agent']));
  const r2 = await get('?jcd=03&hd=' + TODAY);
  assert.strictEqual(r2.headers.get('x-cache'), 'HIT');
  assert.strictEqual((await r2.json()).rows.length, 7);
  assert.strictEqual(calls.length, 1);
});
await t('口: 読めない時は ok:false と理由（行は付けない）。edge に 2 分', async () => {
  page = '<html>no</html>';
  const r = await get('?jcd=05&hd=' + TODAY);
  const j = await r.json();
  assert.deepStrictEqual([r.status, j.ok, j.reason, j.rows], [200, false, 'no_table', undefined]);
  assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=120');
  page = new Error('timeout');
  const j2 = await (await get('?jcd=06&hd=' + TODAY)).json();
  assert.deepStrictEqual([j2.ok, j2.reason, j2.diag.error], [false, 'fetch_error', 'Error']);
  page = { status: 500 };
  const j3 = await (await get('?jcd=07&hd=' + TODAY)).json();
  assert.deepStrictEqual([j3.reason, j3.diag.status], ['http_500', 500]);
  page = pageHtml();
  assert.strictEqual((await (await get('?jcd=08&hd=' + TODAY)).json()).ok, true, '500 では休まない');
});
await t('口: 403 の後は 10 分、公式に行かず 503（blocked）を返す', async () => {
  page = { status: 403 };
  const j = await (await get('?jcd=03&hd=' + TODAY)).json();
  assert.strictEqual(j.reason, 'http_403');
  page = pageHtml();
  const r = await get('?jcd=04&hd=' + TODAY);
  assert.strictEqual(r.status, 503);
  assert.strictEqual((await r.json()).reason, 'blocked');
  assert.ok(Number(r.headers.get('retry-after')) > 500);
  assert.strictEqual(calls.length, 1);
});
await t('口: 1 分に 20 回まで（21 回目は 429 busy で公式に行かない）', async () => {
  page = pageHtml();
  for (let i = 0; i < PO.POINTRANK_MAX_PER_MIN; i++) {
    store.clear();
    assert.strictEqual((await get('?jcd=03&hd=' + TODAY)).status, 200, 'call ' + i);
  }
  store.clear();
  const r = await get('?jcd=03&hd=' + TODAY);
  assert.strictEqual(r.status, 429);
  assert.strictEqual((await r.json()).reason, 'busy');
  assert.strictEqual(calls.length, PO.POINTRANK_MAX_PER_MIN);
});
await t('口: 取りに行く仕事は waitUntil に渡す（応答の後も edge に置き終える）', async () => {
  page = pageHtml();
  let waited = 0;
  await PO.handlePointRank(
    new URL('https://w.example/api/pointrank?jcd=03&hd=' + TODAY),
    { waitUntil: () => waited++ },
    {}
  );
  assert.strictEqual(waited, 1);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
