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
let page = null; // boatrace.jp の応答: HTML か { status } か Error
let venue = {}; // 場のサイトの応答: URL → HTML か { status } か Error か { body: Uint8Array, ct }（無い URL は 404）
let calls = [];
function answer(p) {
  if (p instanceof Error) throw p;
  if (p && p.body instanceof Uint8Array)
    return new Response(p.body, { status: 200, headers: { 'content-type': p.ct || 'text/html' } });
  if (p && typeof p === 'object') return new Response('no', { status: p.status });
  return new Response(p == null ? 'no' : p, { status: p == null ? 404 : 200 });
}
globalThis.fetch = async (input, opt) => {
  const u = String(input && input.url ? input.url : input);
  calls.push({ url: u, opt });
  if (u.startsWith('https://www.boatrace.jp/')) return answer(page);
  return answer(venue[u]);
};

const PO = await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'points_official.js')).href);
const worker = (await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'worker.js')).href)).default;

let pass = 0,
  fail = 0;
async function t(name, fn) {
  page = null;
  venue = {};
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
  assert.deepStrictEqual(p.rows[0], { no: 4677, name: '片橋 幸貴', rank: 1, rate: 8.33, pts: 50, n: 6 });
  assert.deepStrictEqual(
    p.rows[6],
    { no: 3897, name: '白井 英治', rank: 7, rate: -1.4, pts: -7, n: 5 },
    '減点でマイナスの得点率も読む'
  );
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
// 公式の得点率一覧の実物の形（2026-12-16 グランプリ 2 日目を Worker の diag で見た）:
//   1 段目 [順位]|r2 [登録番号]|r2 [ボートレーサー]|r2 [級別]|r2 [節間成績]|c4 [早見(2日目)]|c2 [備考]|r2
//   2 段目 [得点率] [着順] [得点] [減点] [1走目] [2走目]
//   行     1 / 4166 / 吉田 拡郎 / A1 / 14.00 / 1 1 / 28 / 0 / 11R / / （表は 2 つ: グランプリとシリーズ）
function officialHtml(tables) {
  const head =
    '<tr><th rowspan="2">順位</th><th rowspan="2">登録番号</th><th rowspan="2">ボートレーサー</th>' +
    '<th rowspan="2">級別</th><th colspan="4">節間成績</th><th colspan="2">早見(2日目)</th><th rowspan="2">備考</th></tr>' +
    '<tr><th>得点率</th><th>着順</th><th>得点</th><th>減点</th><th>1走目</th><th>2走目</th></tr>';
  return (
    '<html><head><title>得点率一覧|BOAT RACE オフィシャルウェブサイト</title></head><body>' +
    tables
      .map(
        (rows) =>
          '<table><thead>' +
          head +
          '</thead><tbody>' +
          rows
            .map(
              (r) =>
                `<tr><td>${r[0]}</td><td>${r[1]}</td><td>名 ${r[1]}</td><td>A1</td><td>${r[2]}</td>` +
                `<td>${r[3]}</td><td>${r[4]}</td><td>${r[5]}</td><td>11R</td><td></td><td></td></tr>`
            )
            .join('') +
          '</tbody></table>'
      )
      .join('') +
    '</body></html>'
  );
}
await t('読む: 公式の実物の形（見出し 2 段で 得点率 が 5 列目、表が 2 つ）。順位を得点率と読み違えない', () => {
  const gp = [
    [1, 4166, '14.00', '1 1', 28, 0],
    [1, 4939, '14.00', '1', 14, 0],
    [3, 4418, '12.00', '2', 12, 0],
    [4, 4238, '11.50', '3 2', 23, 0],
    [5, 4445, '11.00', '3', 11, 0],
    [6, 4371, '10.50', '2 4', 21, 0],
  ];
  const series = [
    [1, 4685, '8.67', '2 21', 26, 0],
    [2, 4760, '8.00', '411', 24, 0],
    [3, 4604, '5.33', 'F 31', 16, 7],
    [4, 4188, '-1.00', '6', 1, 2],
  ];
  const p = PO.parsePointRank(officialHtml([gp, series]));
  assert.strictEqual(p.ok, true, JSON.stringify(p.diag));
  assert.strictEqual(p.rows.length, 10);
  assert.deepStrictEqual(p.rows[0], { no: 4166, name: '名', rank: 1, rate: 14, pts: 28, n: 2, g: 0 });
  assert.deepStrictEqual(p.rows[1], { no: 4939, name: '名', rank: 1, rate: 14, pts: 14, n: 1, g: 0 }, '同順位も読む');
  assert.deepStrictEqual(
    p.rows[6],
    { no: 4685, name: '名', rank: 1, rate: 8.67, pts: 26, n: 3, g: 1 },
    '2 つ目の表も読む（表の番号 g は 1）'
  );
  assert.deepStrictEqual(
    p.rows[7],
    { no: 4760, name: '名', rank: 2, rate: 8, pts: 24, n: 3, g: 1 },
    '着順が「411」と続けて書かれていても 3 走'
  );
  assert.deepStrictEqual(
    p.rows[8],
    { no: 4604, name: '名', rank: 3, rate: 5.33, pts: 16, n: null, g: 1 },
    'F が混じる着順は出走回数を数えない'
  );
  assert.deepStrictEqual(
    p.rows[9],
    { no: 4188, name: '名', rank: 4, rate: -1, pts: 1, n: 1, g: 1 },
    '減点でマイナスの得点率も読む'
  );
  assert.deepStrictEqual(p.diag.header.slice(0, 8), [
    '順位',
    '登録番号',
    'ボートレーサー',
    '級別',
    '得点率',
    '着順',
    '得点',
    '減点',
  ]);
  assert.deepStrictEqual([p.diag.tables, p.diag.with_rate, p.diag.rows, p.diag.read, p.diag.groups], [2, 2, 10, 10, 2]);
  assert.deepStrictEqual(
    p.rows.map((r) => r.g),
    [0, 0, 0, 0, 0, 0, 1, 1, 1, 1],
    '大村の 12/16（グランプリとシリーズ）: 表ごとに分ける'
  );
});
await t('読む: 同じ選手が両方の表に載る時（大村 12/17）は両方に残す。同じ選手だけの表は数えない', () => {
  const gp = [
    [1, 4166, '14.00', '1 1', 28, 0],
    [2, 4418, '10.00', '2 5', 20, 0],
    [3, 4238, '9.50', '3 4', 19, 0],
    [4, 4445, '9.00', '4 3', 18, 0],
  ];
  const series = [
    [1, 4418, '10.00', '2 5', 20, 0],
    [2, 4685, '8.67', '2 21', 26, 0],
    [3, 4760, '8.00', '411', 24, 0],
    [4, 4604, '7.00', '3 3', 14, 0],
  ];
  const p = PO.parsePointRank(officialHtml([gp, series]));
  assert.strictEqual(p.ok, true, JSON.stringify(p.diag));
  assert.deepStrictEqual(
    p.rows.map((r) => [r.no, r.rank, r.g]),
    [
      [4166, 1, 0],
      [4418, 2, 0],
      [4238, 3, 0],
      [4445, 4, 0],
      [4418, 1, 1],
      [4685, 2, 1],
      [4760, 3, 1],
      [4604, 4, 1],
    ],
    'シリーズの 1 位 4418 も残る'
  );
  assert.deepStrictEqual([p.diag.rows, p.diag.read, p.diag.groups], [8, 8, 2]);
  const dup = PO.parsePointRank(officialHtml([gp.concat(series.slice(1)), gp]));
  assert.strictEqual(dup.rows.length, 7, '同じ選手だけの表をもう一度載せたページは 1 つ分');
  assert.strictEqual(dup.diag.groups, 1);
  assert.strictEqual(dup.diag.dup_tables, 1);
  assert.ok(dup.rows.every((r) => r.g === undefined));
});
await t('升目: 本文の行の rowspan も下の行へ広げる（同順位を 1 つのセルにまとめた表）', () => {
  let h = '<table><tr><th>順位</th><th>登録番号</th><th>得点率</th></tr>';
  h += '<tr><td rowspan="2">1</td><td>5001</td><td>9.00</td></tr><tr><td>5002</td><td>9.00</td></tr>';
  for (let i = 3; i <= 6; i++) h += `<tr><td>${i}</td><td>${5000 + i}</td><td>${10 - i}.00</td></tr>`;
  const p = PO.parsePointRank(h + '</table>');
  assert.strictEqual(p.ok, true, JSON.stringify(p.diag));
  assert.deepStrictEqual(
    p.rows.slice(0, 3).map((r) => [r.no, r.rank, r.rate]),
    [
      [5001, 1, 9],
      [5002, 1, 9],
      [5003, 3, 7],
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
  // boatrace.jp に表が無い → 場のサイトも読めない（トップが 404）
  assert.deepStrictEqual([r.status, j.ok, j.reason, j.rows], [200, false, 'venue_http_404', undefined]);
  assert.strictEqual(j.diag.official.reason, 'no_table');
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
await t('口: 403 の後は 10 分、公式に行かない（blocked）。場のサイトがあればそこを読む', async () => {
  page = { status: 403 };
  const j = await (await get('?jcd=03&hd=' + TODAY)).json();
  assert.strictEqual(j.reason, 'http_403');
  assert.strictEqual(j.diag.venue_reason, 'venue_http_404', '江戸川のサイトも読めない（この試験では 404）');
  page = pageHtml();
  calls = [];
  const r = await get('?jcd=04&hd=' + TODAY);
  const j2 = await r.json();
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([j2.ok, j2.reason, j2.diag.venue_reason], [false, 'blocked', 'venue_http_404']);
  assert.ok(
    calls.every((c) => !c.url.includes('boatrace.jp')),
    'boatrace.jp には行かない'
  );
  calls = [];
  const j3 = await (await get('?jcd=24&hd=' + TODAY)).json();
  assert.deepStrictEqual(
    [j3.reason, j3.diag.venue_reason],
    ['blocked', 'venue_http_404'],
    '大村も場のサイトを読みに行く（この試験では 404）'
  );
  assert.deepStrictEqual(
    calls.map((c) => c.url),
    ['https://omurakyotei.jp/yosou/point.php?day=' + TODAY]
  );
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

// ─── 各場のサイト（一般戦） ───────────────────────────────────
// 江戸川のサイトの「得点率ランキング」の形（2026-12-16 に読んだ、9 月の節の保存された写し）:
//   順位 / 登番 / 選手名 / 得点率 / 得点 / 減点 / 出走回数 / 節間成績（減点は空欄、節間成績は全角）
function edogawaHtml() {
  let h =
    '<html><head><title>得点率ランキング</title></head><body><p>第９回ういちの江戸川ナイスぅ～っ！カップ</p>' +
    '<table><tr><th>順位</th><th>登番</th><th>選手名</th><th>得点率</th><th>得点</th><th>減点</th><th>出走回数</th><th>節間成績</th></tr>';
  const rows = [
    [1, 5073, '上原 健次郎', '11.00', 11, '', 1, '１'],
    [2, 3911, '鈴木 猛', '10.50', 21, '', 2, '１ １'],
    [3, 4748, '渡邉 雄朗', '10.00', 20, '', 2, '２ １'],
    [3, 4364, '池永 太', '10.00', 20, '', 2, '２１'],
    [3, 3907, '村越 篤', '10.00', 10, '', 1, '１'],
    [6, 4875, '大塚 康雅', '9.50', 19, '', 2, '１２'],
    [7, 4000, '減点 例', '-1.00', 3, '-5', 2, '５ Ｆ'],
  ];
  for (const r of rows) h += '<tr>' + r.map((c) => `<td>${c}</td>`).join('') + '</tr>';
  return h + '</table></body></html>';
}
const EDO = 'https://www.boatrace-edogawa.com/modules/kouryaku/tokutenritsu.php';
await t(
  '場のサイト: boatrace.jp に表が無い一般戦は、江戸川のサイトの得点率ランキングを読む（source: venue）',
  async () => {
    page = '<html><title>得点率一覧</title><body>※ データはありません。</body></html>';
    venue[EDO] = edogawaHtml();
    const r = await get('?jcd=03&hd=' + TODAY);
    const j = await r.json();
    assert.strictEqual(j.ok, true, JSON.stringify(j));
    assert.strictEqual(j.source, 'venue');
    assert.strictEqual(j.reason, undefined);
    assert.deepStrictEqual(j.rows[0], { no: 5073, name: '上原 健次郎', rank: 1, rate: 11, pts: 11, n: 1 });
    assert.deepStrictEqual(j.rows[3], { no: 4364, name: '池永 太', rank: 3, rate: 10, pts: 20, n: 2 }, '同順位');
    assert.deepStrictEqual(j.rows[6], { no: 4000, name: '減点 例', rank: 7, rate: -1, pts: 3, n: 2 }, '減点でマイナス');
    assert.deepStrictEqual(j.diag.official, { reason: 'no_table', title: '得点率一覧' });
    assert.strictEqual(j.diag.venue.url, EDO);
    assert.deepStrictEqual(
      calls.map((c) => c.url),
      [`https://www.boatrace.jp/owpc/pc/race/pointrank?jcd=03&hd=${TODAY}`, EDO]
    );
    assert.ok(
      calls.every((c) => /boatrace-scrape-worker/.test(c.opt.headers['User-Agent'])),
      '正直な UA'
    );
    assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=600');
  }
);
// 尼崎などのサイトの形（2026-12-16 に読んだ写し）: 順位 / 級別 / 登録番号 / 選手名 / 支部 / 得点率 / 得点 / 減点 /
//   出走回数 / 節間成績 / 早見 / 備考。下の表は、それに近い形を Shift_JIS で書いたもの。
await t(
  '場のサイト: ページの場所は場ごとに決め打ち（尼崎は raceinfo の得点率ランキング）。Shift_JIS も読む',
  async () => {
    page = '<html>表なし</html>';
    const url = 'https://www.boatrace-amagasaki.jp/modules/raceinfo/?page=index_tokutenrank';
    const sjis =
      '3c68746d6c3e3c686561643e3c6d65746120687474702d65717569763d22436f6e74656e742d547970652220636f6e74656e743d22746578742f68746d6c3b20636861727365743d53686966745f4a4953223e3c7469746c653e93be935f97a683898393834c8393834f3c2f7469746c653e3c2f686561643e3c626f64793e3c703e91e6825089f183658358836794742032303236944e31328c8e313493fa816032303236944e31328c8e313993fa3c2f703e3c7461626c653e3c74723e3c74683e8f8788ca3c2f74683e3c74683e936f94d43c2f74683e3c74683e91498ee896bc3c2f74683e3c74683e93be935f97a63c2f74683e3c74683e93be935f3c2f74683e3c74683e8cb8935f3c2f74683e3c74683e8f6f919689f190943c2f74683e3c74683e90df8ad490ac90d13c2f74683e3c2f74723e3c74723e3c74643e313c2f74643e3c74643e343130303c2f74643e3c74643e91498ee820303c2f74643e3c74643e392e30303c2f74643e3c74643e31383c2f74643e3c74643e3c2f74643e3c74643e323c2f74643e3c74643e82502082513c2f74643e3c2f74723e3c74723e3c74643e323c2f74643e3c74643e343130313c2f74643e3c74643e91498ee820313c2f74643e3c74643e382e35303c2f74643e3c74643e31373c2f74643e3c74643e3c2f74643e3c74643e323c2f74643e3c74643e82502082513c2f74643e3c2f74723e3c74723e3c74643e333c2f74643e3c74643e343130323c2f74643e3c74643e91498ee820323c2f74643e3c74643e382e30303c2f74643e3c74643e31363c2f74643e3c74643e3c2f74643e3c74643e323c2f74643e3c74643e82502082513c2f74643e3c2f74723e3c74723e3c74643e343c2f74643e3c74643e343130333c2f74643e3c74643e91498ee820333c2f74643e3c74643e372e35303c2f74643e3c74643e31353c2f74643e3c74643e3c2f74643e3c74643e323c2f74643e3c74643e82502082513c2f74643e3c2f74723e3c74723e3c74643e353c2f74643e3c74643e343130343c2f74643e3c74643e91498ee820343c2f74643e3c74643e372e30303c2f74643e3c74643e31343c2f74643e3c74643e3c2f74643e3c74643e323c2f74643e3c74643e82502082513c2f74643e3c2f74723e3c74723e3c74643e363c2f74643e3c74643e343130353c2f74643e3c74643e91498ee820353c2f74643e3c74643e362e35303c2f74643e3c74643e31333c2f74643e3c74643e3c2f74643e3c74643e323c2f74643e3c74643e82502082513c2f74643e3c2f74723e3c2f7461626c653e3c2f626f64793e3c2f68746d6c3e';
    venue[url] = { body: new Uint8Array(sjis.match(/../g).map((x) => parseInt(x, 16))) };
    const j = await (await get('?jcd=13&hd=' + TODAY)).json();
    assert.strictEqual(j.ok, true, JSON.stringify(j));
    assert.deepStrictEqual([j.source, j.diag.venue.url, j.diag.venue.charset], ['venue', url, 'shift_jis']);
    assert.strictEqual(j.rows.length, 6);
    assert.deepStrictEqual(j.rows[0], { no: 4100, name: '選手 0', rank: 1, rate: 9, pts: 18, n: 2 });
    assert.deepStrictEqual(
      calls.map((c) => c.url),
      [`https://www.boatrace.jp/owpc/pc/race/pointrank?jcd=13&hd=${TODAY}`, url],
      'トップページには行かない'
    );
  }
);
// 大村のサイトの「得点率ランキング」の形（2026-12-28 に cloud browser で見た 4 日目の表を、行を減らして手で組んだもの）:
//   見出し 2 段。1 段目 順位 / 登録番号 / 選手 / 得点率 / 出走回数 / 得減点(3) / 日別成績(5) / 備考、
//   2 段目 得点 / 減点 / 得点計 / 1日目〜5日目。賞典除外・途中帰郷の人は得点率の欄が「賞除」「帰郷」。
function omuraHtml() {
  let h =
    '<html><head><title>ボートレース大村> 得点率ランキング</title></head><body><h3>4日目11レースまで</h3><table>' +
    '<tr><th rowspan="2">順位</th><th rowspan="2">登録<br>番号</th><th rowspan="2">選手</th><th rowspan="2">得点率</th>' +
    '<th rowspan="2">出走<br>回数</th><th colspan="3">得減点</th><th colspan="5">日別成績</th><th rowspan="2">備考</th></tr>' +
    '<tr><th>得点</th><th>減点</th><th>得点<br>計</th><th>1日目</th><th>2日目</th><th>3日目</th><th>4日目</th><th>5日目</th></tr>';
  const rows = [
    [1, 5216, '長谷川晴哉', '8.83', 6, 53, 0, 53, '3 1', '2', '1 1', '3', '', '無事故完走'],
    [2, 3557, '太田和美', '8.83', 6, 53, 0, 53, '2 2', '-', '2 2', '2 1', '', '無事故完走'],
    [3, 3621, '天野晶夫', '8.60', 5, 43, 0, 43, '1', '2 -', '3 2', '1', '', '無事故完走'],
    [4, 4305, '金子拓矢', '8.00', 6, 48, 0, 48, '2 1', '1 -', '1 5', '3', '', '無事故完走'],
    [37, 5384, '八戸琉楓', '1.80', 5, 14, 5, 9, '6', '6 -', '1', '5 失', '', '圏外'],
    [43, 5496, '山口橙真', '-0.20', 5, 9, 10, -1, '6 6', '-', '6 5', '4', '', '圏外'],
    ['--', 3257, '田頭実', '賞除', 6, 31, 99, -68, '4 5', '4 -', '5 4', '2', '', '賞典除外'],
    ['--', 4669, '井上茂', '帰郷', 2, 4, 0, 4, '4', '(失) -', '', '', '', '途中帰郷'],
  ];
  for (const r of rows) h += '<tr>' + r.map((c) => `<td>${c}</td>`).join('') + '</tr>';
  return h + '</table><div>※得点率は予選最終日までの更新となります。</div></body></html>';
}
await t(
  '場のサイト: 大村は一般戦の時、場のサイトの /yosou/point.php?day=日付 を読む（得点は「得点計」、賞除・帰郷は読まない）',
  async () => {
    page = '<html><title>得点率一覧|BOAT RACE オフィシャルウェブサイト</title><body>※ データはありません。</body></html>';
    const url = 'https://omurakyotei.jp/yosou/point.php?day=' + TODAY;
    venue[url] = omuraHtml();
    calls = [];
    const j = await (await get('?jcd=24&hd=' + TODAY)).json();
    assert.strictEqual(j.ok, true, JSON.stringify(j));
    assert.deepStrictEqual([j.source, j.diag.venue.url], ['venue', url]);
    assert.strictEqual(j.rows.length, 6, '賞除・帰郷の 2 人は数に入れない');
    assert.deepStrictEqual(j.rows[0], { no: 5216, name: '長谷川晴哉', rank: 1, rate: 8.83, pts: 53, n: 6 });
    assert.deepStrictEqual(j.rows[4], { no: 5384, name: '八戸琉楓', rank: 37, rate: 1.8, pts: 9, n: 5 }, '減点を引いた得点');
    assert.deepStrictEqual(j.rows[5], { no: 5496, name: '山口橙真', rank: 43, rate: -0.2, pts: -1, n: 5 });
    assert.deepStrictEqual(
      calls.map((c) => c.url),
      [`https://www.boatrace.jp/owpc/pc/race/pointrank?jcd=24&hd=${TODAY}`, url]
    );
  }
);
// 戸田の得点率の XML の形（2026-12-28 に cloud browser で見た /xml/kaisai/20261228/point_ranking.xml を、人を減らして手で組んだもの）。
//   トップの「得点率」ボタンを押すと、assets/js/point_ranking.js がこれを読んで表を書く。
function todaXml(recs, kbn = '0', recs2 = []) {
  const one = (tag, r) =>
    `<${tag}><rank>${r[0]}</rank><toban>${r[1]}</toban><name>${r[2]}</name><kyu>A1</kyu><syussoukai>${r[3]}</syussoukai>` +
    `<tokutenritsu>${r[4]}</tokutenritsu><chaku>12</chaku><tokuten>${r[5]}</tokuten><genten>${r[6]}</genten><age>40</age><sex>0</sex></${tag}>`;
  return (
    '<?xml version="1.0" encoding="UTF-8"?><table><yosen_last/><kbn>' +
    kbn +
    '</kbn><kousin>2026/12/28</kousin>' +
    recs.map((r) => one('record', r)).join('') +
    recs2.map((r) => one('record2', r)).join('') +
    '</table>'
  );
}
const TODA_RECS = [
  [1, 3737, '上平　真二', 2, '10.00', 20, 0],
  [2, 5297, '南　　彩寧', 1, '10.00', 10, 0],
  [3, 5191, '飛田　江己', 2, '9.50', 19, 0],
  [4, 4295, '小坂　尚哉', 2, '9.00', 18, 0],
  [5, 4702, '三浦　敬太', 2, '9.00', 18, 0],
  [6, 3995, '重野　哲之', 1, '9.00', 9, 0],
  [7, 4000, '減点　例', 2, '-1.50', 7, 10],
];
await t(
  '場のサイト: 戸田は日付のフォルダーの point_ranking.xml を読む（得点は 得点 − 減点）。レース前の全員 0 は venue_no_data',
  async () => {
    page = '<html><title>得点率一覧</title><body>※ データはありません。</body></html>';
    const url = 'https://www.boatrace-toda.jp/xml/kaisai/' + TODAY + '/point_ranking.xml';
    venue[url] = todaXml(TODA_RECS);
    calls = [];
    const j = await (await get('?jcd=02&hd=' + TODAY)).json();
    assert.strictEqual(j.ok, true, JSON.stringify(j));
    assert.deepStrictEqual([j.source, j.diag.venue.url, j.diag.xml, j.diag.kousin], ['venue', url, true, '2026/12/28']);
    assert.strictEqual(j.rows.length, 7);
    assert.deepStrictEqual(j.rows[0], { no: 3737, name: '上平 真二', rank: 1, rate: 10, pts: 20, n: 2 });
    assert.deepStrictEqual(j.rows[6], { no: 4000, name: '減点 例', rank: 7, rate: -1.5, pts: -3, n: 2 });
    assert.deepStrictEqual(
      calls.map((c) => c.url),
      [`https://www.boatrace.jp/owpc/pc/race/pointrank?jcd=02&hd=${TODAY}`, url]
    );
    // 節の初日のレース前（12/27 の朝）: 名前は並ぶが、全員 出走 0・得点率 0.00
    store.clear();
    venue[url] = todaXml(TODA_RECS.map((r) => [r[0], r[1], r[2], 0, '0.00', 0, 0]));
    const j2 = await (await get('?jcd=02&hd=' + TODAY)).json();
    assert.deepStrictEqual([j2.ok, j2.reason], [false, 'venue_no_data']);
    // 開催の無い日はファイルが無い（404）
    store.clear();
    delete venue[url];
    const j3 = await (await get('?jcd=02&hd=' + TODAY)).json();
    assert.deepStrictEqual([j3.ok, j3.reason], [false, 'venue_http_404']);
  }
);
await t('読む: 戸田の XML で kbn が 1・2 の時（男子・女子など）は、record と record2 を別の表（g）にする', () => {
  const two = TODA_RECS.slice(0, 6).map((r) => [r[0], r[1] + 1000, r[2], r[3], r[4], r[5], r[6]]);
  const p = PO.parsePointRankXml(todaXml(TODA_RECS.slice(0, 6), '1', two));
  assert.strictEqual(p.ok, true);
  assert.deepStrictEqual([p.rows.length, p.diag.groups, p.diag.kbn], [12, 2, '1']);
  assert.deepStrictEqual([p.rows[0].g, p.rows[6].g, p.rows[6].no], [0, 1, 4737]);
  const one = PO.parsePointRankXml(todaXml(TODA_RECS));
  assert.strictEqual(one.rows[0].g, undefined, '組が 1 つなら g を付けない');
  assert.strictEqual(PO.parsePointRankXml('<table><kbn>0</kbn></table>').reason, 'no_table');
});
await t(
  '場のサイト: 24 場とも場所が決まっている。場のサイトの 403 では boatrace.jp を休まない',
  async () => {
    page = '<html>表なし</html>';
    assert.strictEqual(Object.keys(PO.VENUE_PATH).length, 24);
    assert.strictEqual(PO.VENUE_PATH['24'](TODAY), '/yosou/point.php?day=' + TODAY);
    for (const k of Object.keys(PO.VENUE_PATH)) {
      const p = PO.VENUE_PATH[k];
      assert.ok(PO.VENUE_BASE[k] && (typeof p === 'function' ? p(TODAY) : p).startsWith('/'), k);
    }
    venue[EDO] = { status: 403 };
    const j2 = await (await get('?jcd=03&hd=' + TODAY)).json();
    assert.deepStrictEqual([j2.reason, j2.diag.venue.status], ['venue_http_403', 403]);
    page = pageHtml();
    const j3 = await (await get('?jcd=04&hd=' + TODAY)).json();
    assert.strictEqual(j3.ok, true, '場のサイトの 403 の後も boatrace.jp は読む');
    assert.strictEqual(j3.source, 'official');
  }
);
// 蒲郡の「予選得点率ランキング」（2026-12-17 に読んだ 2025-02 の写しの形）: 見出し 2 段。順位 / 登番 / 選手名 / 級別 /
//   得点率 / 出走<br>回数 / 得減点（得点・減点・計） / 3周最高ﾀｲﾑ / 日別成績。ファイル名に日付が入る
function gamagoriHtml() {
  let h =
    '<html><head><title>予選得点率ランキング</title></head><body><h1>予選得点率ランキング</h1><table>' +
    '<tr><th rowspan="2">順位</th><th rowspan="2">登番</th><th rowspan="2">選手名</th><th rowspan="2">級別</th>' +
    '<th rowspan="2">得点率</th><th rowspan="2">出走<br>回数</th><th colspan="3">得減点</th>' +
    '<th rowspan="2">3周<br>最高ﾀｲﾑ</th><th colspan="2">日別成績</th></tr>' +
    '<tr><th>得点</th><th>減点</th><th>計</th><th>初日</th><th>2日目</th></tr>';
  const rows = [
    [1, 3590, '濱野谷 憲吾', 'A2', '9.40', 5, 47, '', 47, '1.47.2', '1 1', '3 2'],
    [2, 4237, '大峯 豊', 'A1', '9.20', 5, 46, '', 46, '1.48.5', '1 4', '1 2'],
    [3, 3614, '谷 勝幸', 'B1', '8.50', 4, 34, '', 34, '1.48.6', '3', '1 2'],
    [4, 4072, '森永 淳', 'A1', '7.80', 5, 39, '', 39, '1.48.4', '1 5', '4 1'],
    [5, 3933, '山地 正樹', 'B1', '7.75', 4, 31, '', 31, '1.50.1', '3', '2 2'],
    [6, 4000, '減点 例', 'B1', '5.00', 4, 30, '-10', 20, '1.50.9', '2 3', 'F'],
  ];
  for (const r of rows) h += '<tr>' + r.map((c) => `<td>${c}</td>`).join('') + '</tr>';
  return h + '</table></body></html>';
}
await t(
  '場のサイト: 蒲郡はその日のファイルを読む。レース前の「ただいまデータはございません」は venue_no_data',
  async () => {
    page = '<html>表なし</html>';
    const url = `https://www.gamagori-kyotei.com/asp/gamagori/kyogi/kyogihtml/tokuten_yosen/tokuten_yosen${TODAY}07.htm`;
    venue[url] =
      '<html><head><title>予選得点率ランキング</title></head><body><h1>予選得点率ランキング</h1><p>ただいまデータはございません</p></body></html>';
    const j = await (await get('?jcd=07&hd=' + TODAY + '&src=venue')).json();
    assert.deepStrictEqual([j.ok, j.reason, j.diag.venue.url], [false, 'venue_no_data', url]);
    venue[url] = gamagoriHtml();
    const j2 = await (await get('?jcd=07&hd=' + TODAY)).json();
    assert.strictEqual(j2.ok, true, JSON.stringify(j2));
    assert.strictEqual(j2.source, 'venue');
    assert.strictEqual(j2.rows.length, 6);
    assert.deepStrictEqual(j2.rows[0], { no: 3590, name: '濱野谷 憲吾', rank: 1, rate: 9.4, pts: 47, n: 5 });
    assert.deepStrictEqual(j2.rows[5], { no: 4000, name: '減点 例', rank: 6, rate: 5, pts: 20, n: 4 }, '減点の後の計');
    assert.strictEqual(PO.VENUE_PATH['07'](TODAY), url.replace('https://www.gamagori-kyotei.com', ''));
  }
);
await t(
  '場のサイト: &src=venue は boatrace.jp に行かず場のサイトだけ。boatrace.jp が 403 で休んでいる間も読める',
  async () => {
    page = { status: 403 };
    await get('?jcd=04&hd=' + TODAY);
    venue[EDO] = edogawaHtml();
    calls = [];
    const r = await get('?jcd=03&hd=' + TODAY + '&src=venue');
    const j = await r.json();
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual([j.ok, j.source, j.diag.official], [true, 'venue', undefined]);
    assert.deepStrictEqual(
      calls.map((c) => c.url),
      [EDO]
    );
    calls = [];
    const plain = await (await get('?jcd=03&hd=' + TODAY)).json();
    assert.deepStrictEqual(
      [plain.ok, plain.official_refused],
      [true, 'blocked'],
      'src の無い口は boatrace.jp を休み、場のサイトを読む'
    );
    assert.deepStrictEqual(
      calls.map((c) => c.url),
      [EDO]
    );
  }
);

// ─── 2026-12-16 本番で読んで分かった形 ───────────────────────────
await t(
  '場のサイト: boatrace.jp に断られた（403）・つながらない時は、場のサイトから取り直す（official_refused）',
  async () => {
    page = { status: 403 };
    venue[EDO] = edogawaHtml();
    const j = await (await get('?jcd=03&hd=' + TODAY)).json();
    assert.deepStrictEqual([j.ok, j.source, j.official_refused], [true, 'venue', 'http_403'], JSON.stringify(j));
    assert.strictEqual(j.reason, undefined);
    assert.strictEqual(j.rows.length, 7);
    assert.deepStrictEqual(j.diag.official, { reason: 'http_403' });
    assert.deepStrictEqual(
      calls.map((c) => c.url),
      [`https://www.boatrace.jp/owpc/pc/race/pointrank?jcd=03&hd=${TODAY}`, EDO]
    );
    PO._resetPointRankState();
    store.clear();
    page = new Error('timeout');
    const j2 = await (await get('?jcd=03&hd=' + TODAY)).json();
    assert.deepStrictEqual(
      [j2.ok, j2.official_refused],
      [true, 'fetch_error'],
      'つながらない時も ' + JSON.stringify(j2)
    );
  }
);
await t('読む: 見出しが全部 rowspan=2 で 2 段目が無い表（浜名湖）でも 1 位の行を落とさない', () => {
  let h =
    '<table><tr><th rowspan="2">順位</th><th rowspan="2">登番</th><th rowspan="2">選手名</th>' +
    '<th rowspan="2">得点率</th><th rowspan="2">得点</th><th rowspan="2">出走</th></tr>';
  for (let i = 0; i < 7; i++)
    h += `<tr><td>${i + 1}</td><td>${4786 + i}</td><td>選手 ${i}</td><td>${(9.63 - i).toFixed(2)}</td><td>${50 - i}</td><td>6</td></tr>`;
  const p = PO.parsePointRank(h + '</table>');
  assert.strictEqual(p.ok, true, JSON.stringify(p.diag));
  assert.strictEqual(p.rows.length, 7);
  assert.deepStrictEqual(p.rows[0], { no: 4786, name: '選手 0', rank: 1, rate: 9.63, pts: 50, n: 6 });
});
await t('読む: 「計」（得点 − 減点）の列があれば、それを得点にする（丸亀）', () => {
  let h =
    '<table><tr><th>順位</th><th>登番</th><th>氏名</th><th>得点率</th><th>得点</th><th>減点</th><th>計</th><th>出走回数</th></tr>';
  for (let i = 0; i < 6; i++)
    h += `<tr><td>${i + 1}</td><td>${5000 + i}</td><td>名 ${i}</td><td>${8 - i}.00</td><td>${40 - i}</td><td>-5</td><td>${35 - i}</td><td>5</td></tr>`;
  const p = PO.parsePointRank(h + '</table>');
  assert.strictEqual(p.ok, true, JSON.stringify(p.diag));
  assert.deepStrictEqual(p.rows[0], { no: 5000, name: '名 0', rank: 1, rate: 8, pts: 35, n: 5 });
});
await t('読む: 見出しだけが表で、選手は表の外に並ぶページ（常滑）は、文字の並びから読む', () => {
  const head =
    '<table><tr><th>順位</th><th>級別</th><th>登録番号</th><th>選手名</th><th>支部</th><th>得点率</th><th>得点</th><th>出走回数</th></tr></table>';
  const people = [
    '1 A1 3908 重成 一人 香 川 8.25 66 8 ２ ２ １',
    '2 A1 4024 井口 佳典 三 重 8.00 64 8',
    '3 A2 4444 桐生 順平 埼 玉 7.50 45 6',
    '4 B1 5121 定松 勇樹 佐 賀 7.00 42 6',
    '5 A1 4320 峰 竜太 佐 賀 6.50 39 6',
    '6 A1 3941 池田 浩二 愛 知 6.00 36 6',
    '7 B1 4000 減点 例 東 京 -1.00 8 -10 2',
  ];
  const html = '<html><body>' + head + people.map((x) => '<div>' + x + '</div>').join('') + '</body></html>';
  const p = PO.parsePointRank(html);
  assert.strictEqual(p.ok, true, JSON.stringify(p.diag));
  assert.strictEqual(p.diag.from_text, true);
  assert.strictEqual(p.rows.length, 7);
  assert.deepStrictEqual(p.rows[0], { no: 3908, name: null, rank: 1, rate: 8.25, pts: 66, n: 8 });
  assert.deepStrictEqual(
    p.rows[6],
    { no: 4000, name: null, rank: 7, rate: -1, pts: -2, n: 2 },
    '得点 減点 走（得点は減点を引いた値）'
  );
});

// ─── 2026-12-20: 最後に取れた表を KV に控え、断られた時に返す ─────────────
console.log('[最後に取れた表の控え（KV）]');
function makeKV({ failGet } = {}) {
  const m = new Map();
  const puts = [];
  return {
    async get(k) {
      if (failGet) throw new Error('kv down');
      return m.has(k) ? m.get(k) : null;
    },
    async put(k, v, opts) {
      puts.push({ k, opts });
      m.set(k, v);
    },
    m,
    puts,
  };
}
async function call(env, q) {
  const waits = [];
  const r = await PO.handlePointRank(new URL('https://w.example/api/pointrank' + q), { waitUntil: (p) => waits.push(p) }, {}, env);
  await Promise.all(waits);
  return r;
}
const lastOf = (kv, jcd) => JSON.parse(kv.m.get(PO.POINTRANK_LAST_PREFIX + jcd));

await t('控え: 読めた表を場ごとに KV に書く。同じ中身・3 時間たたない変化は書かない。場ごとに 1 日 4 回まで', async () => {
  const kv = makeKV();
  const env = { BOATRACE_KV: kv };
  page = pageHtml();
  const r = await call(env, '?jcd=03&hd=' + TODAY);
  assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=600');
  assert.strictEqual(kv.puts.length, 1);
  assert.strictEqual(kv.puts[0].k, 'pointrank:last:03');
  assert.strictEqual(kv.puts[0].opts.expirationTtl, 3 * 86400);
  const d = lastOf(kv, '03');
  assert.deepStrictEqual([d.d, d.n, d.hd, d.out.ok, d.out.rows.length], [TODAY, 1, TODAY, true, 7]);
  // 同じ中身は書かない
  store.clear();
  await call(env, '?jcd=03&hd=' + TODAY);
  assert.strictEqual(kv.puts.length, 1, '同じ中身');
  // 変わっても 3 時間たたなければ書かない
  page = pageHtml(RACERS.slice(0, 6));
  store.clear();
  await call(env, '?jcd=03&hd=' + TODAY);
  assert.strictEqual(kv.puts.length, 1, '3 時間たたない');
  // 3 時間たてば書く
  const old = lastOf(kv, '03');
  old.saved_at = new Date(Date.now() - 3.1 * 3600000).toISOString();
  kv.m.set('pointrank:last:03', JSON.stringify(old));
  store.clear();
  await call(env, '?jcd=03&hd=' + TODAY);
  assert.strictEqual(kv.puts.length, 2, '3 時間たった');
  assert.deepStrictEqual([lastOf(kv, '03').n, lastOf(kv, '03').out.rows.length], [2, 6]);
  // その日 4 回書いた場は書かない
  const four = lastOf(kv, '03');
  four.n = PO.POINTRANK_SAVE_MAX_PER_DAY;
  four.saved_at = new Date(Date.now() - 5 * 3600000).toISOString();
  kv.m.set('pointrank:last:03', JSON.stringify(four));
  page = pageHtml();
  store.clear();
  await call(env, '?jcd=03&hd=' + TODAY);
  assert.strictEqual(kv.puts.length, 2, '1 日 4 回まで');
  // 前の日の回数は数えない（日付が変わった最初の表は書く）
  four.d = YDAY;
  kv.m.set('pointrank:last:03', JSON.stringify(four));
  store.clear();
  await call(env, '?jcd=03&hd=' + TODAY);
  assert.strictEqual(kv.puts.length, 3, '日が替わった');
  assert.strictEqual(lastOf(kv, '03').n, 1);
});

await t('控え: KV を読めない時・&src=venue・読めなかった表は書かない', async () => {
  const bad = makeKV({ failGet: true });
  page = pageHtml();
  const j = await (await call({ BOATRACE_KV: bad }, '?jcd=03&hd=' + TODAY)).json();
  assert.strictEqual(j.ok, true, '応答はそのまま');
  assert.strictEqual(bad.puts.length, 0);
  const kv = makeKV();
  page = '<html>no</html>';
  store.clear();
  await call({ BOATRACE_KV: kv }, '?jcd=05&hd=' + TODAY);
  assert.strictEqual(kv.puts.length, 0, '読めなかった表');
  venue = {};
  store.clear();
  page = pageHtml();
  await call({ BOATRACE_KV: kv }, '?jcd=02&hd=' + TODAY + '&src=venue');
  assert.strictEqual(kv.puts.length, 0, '&src=venue');
});

await t('控え: 公式に断られ、場のサイトからも取れない時は、控えた表を stale を付けて返す（edge に 2 分）', async () => {
  const kv = makeKV();
  const env = { BOATRACE_KV: kv };
  page = pageHtml();
  await call(env, '?jcd=24&hd=' + TODAY);
  const saved = lastOf(kv, '24');
  page = { status: 403 };
  store.clear();
  const r = await call(env, '?jcd=24&hd=' + TODAY);
  const j = await r.json();
  assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=120');
  assert.deepStrictEqual([j.ok, j.rows.length, j.jcd, j.hd], [true, 7, '24', TODAY]);
  assert.deepStrictEqual(j.stale, { hd: TODAY, saved_at: saved.saved_at, reason: 'http_403' });
  assert.strictEqual(j.fetched_at, saved.out.fetched_at, '時刻は表を取った時のまま');
  assert.strictEqual(kv.puts.length, 1, '控えを返した時は書かない');
  // 休んでいる間（blocked）・つながらない（fetch_error）も同じ
  store.clear();
  const j2 = await (await call(env, '?jcd=24&hd=' + TODAY)).json();
  assert.strictEqual(j2.stale.reason, 'blocked');
  PO._resetPointRankState();
  page = new Error('timeout');
  store.clear();
  const j3 = await (await call(env, '?jcd=24&hd=' + TODAY)).json();
  assert.strictEqual(j3.stale.reason, 'fetch_error');
});

await t('控え: 前の日の表は使う・2 日前は使わない。表がまだ無い（no_table など）時は使わない', async () => {
  const kv = makeKV();
  const env = { BOATRACE_KV: kv };
  page = pageHtml();
  await call(env, '?jcd=24&hd=' + TODAY);
  const d = lastOf(kv, '24');
  d.hd = YDAY;
  kv.m.set('pointrank:last:24', JSON.stringify(d));
  page = { status: 403 };
  store.clear();
  const j = await (await call(env, '?jcd=24&hd=' + TODAY)).json();
  assert.deepStrictEqual([j.ok, j.stale && j.stale.hd], [true, YDAY], '前の日');
  d.hd = jst(Date.now() - 2 * 86400000);
  kv.m.set('pointrank:last:24', JSON.stringify(d));
  store.clear();
  const j2 = await (await call(env, '?jcd=24&hd=' + TODAY)).json();
  assert.deepStrictEqual([j2.ok, j2.reason, j2.stale], [false, 'blocked', undefined], '2 日前');
  // 表がまだ無い（公式に表が無く、場のサイトも「データはありません」）
  PO._resetPointRankState();
  const k2 = makeKV();
  page = pageHtml();
  await call({ BOATRACE_KV: k2 }, '?jcd=07&hd=' + TODAY);
  page = '<html>no</html>';
  venue = new Proxy({}, { get: () => '<html><body>ただいまデータはございません</body></html>' });
  store.clear();
  const j3 = await (await call({ BOATRACE_KV: k2 }, '?jcd=07&hd=' + TODAY)).json();
  assert.strictEqual(j3.reason, 'venue_no_data');
  assert.strictEqual(j3.ok, false);
  assert.ok(!PO.staleUsable(j3.reason), j3.reason);
  assert.strictEqual(j3.stale, undefined);
  // 理由の分け方
  for (const x of ['http_403', 'http_429', 'blocked', 'fetch_error', 'venue_http_403', 'venue_http_500', 'venue_fetch_error'])
    assert.ok(PO.staleUsable(x), x);
  for (const x of ['no_table', 'venue_no_data', 'venue_no_page', 'venue_no_table', 'venue_same_as_official', 'busy', 'no_header'])
    assert.ok(!PO.staleUsable(x), x);
});

await t('控え: 本体の口 (/api/pointrank) から KV に届く', async () => {
  const kv = makeKV();
  page = pageHtml();
  const waits = [];
  await worker.fetch(
    new Request('https://w.example/api/pointrank?jcd=03&hd=' + TODAY, { headers: { origin: APP } }),
    { BOATRACE_KV: kv },
    { waitUntil: (p) => waits.push(p) }
  );
  await Promise.all(waits);
  assert.strictEqual(kv.puts.length, 1);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
