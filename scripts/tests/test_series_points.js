/**
 * 得点率の表示（2026-12-16）
 *
 * 利用者の依頼「各場の得点率を調べることできる？」→「アプリに入れる」→（3 つ目）「自前はやめる」。
 *   - 公式の得点率（Worker /api/pointrank: boatrace.jp の得点率一覧、一般戦はレース場のサイトの得点率ランキング）だけを、
 *     レース一覧の見出しの下（場の特徴の下）に出す。手元の結果から数えた値（points.json）は出さない・取らない
 *   - 実物は 2026-12-16 の本番の応答（江戸川のサイトの得点率ランキング、45 人）
 *   - たたんだ 1 行（1 位と得点率・何時の時点か）と、開いた時の表（順位・選手・走・得点・得点率）
 *   - 取れない時は数を出さず、理由を一言。取得中はそう書く
 *   - 名前は公式の表の名前 → 今日の番組表の名前 → 登録番号
 *   - 取得は場ごとに 10 分あける（読めなかった時は 1 分）。前に読めていて今回だけ読めない時は前の値を残す
 *   - 開閉の状態は、見出しの書き直し（定期更新）をまたいで保つ。名前を押すと選手の詳細（openRacer）
 *   - 部品は「必要な時だけ読む分」(app-rest-detail)。表示の部品は通信しない
 *
 *   node scripts/tests/test_series_points.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
const GOLDEN = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'golden', 'race_honmei.json'), 'utf8'));
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const EDO = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'pointrank_edogawa_20261216.json'), 'utf8'));
const W = 'https://boatrace-scrape-trigger.inotaka1979.workers.dev'; // 本番の WORKER_BASE（openapi_client.js の定数）

// 2026-12-24: 見出しの右の「場のサイト ↗」（中身は test_venue_site.mjs で見る）を除いた見出し
const noSite = (h) => h.replace(/<a class="rh-site"[^>]*>[^<]*<\/a>/, '');
let pass = 0,
  fail = 0;
const queue = [];
function t(name, fn) {
  queue.push({ name, fn });
}
async function runAll() {
  for (const q of queue) {
    try {
      await q.fn();
      console.log('  PASS:', q.name);
      pass++;
    } catch (e) {
      console.log('  FAIL:', q.name, '\n    ', e.message);
      fail++;
    }
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const ticks = async (n) => {
  for (let i = 0; i < (n || 4); i++) await tick();
};

function fakeEl(id) {
  const cls = new Set();
  const attrs = {};
  return {
    id,
    innerHTML: '',
    textContent: '',
    hidden: false,
    style: {},
    classList: {
      contains: (c) => cls.has(c),
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
      toggle: (c, on) =>
        on === undefined ? (cls.has(c) ? cls.delete(c) : cls.add(c)) : on ? cls.add(c) : cls.delete(c),
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
    },
    getAttribute(k) {
      return k in attrs ? attrs[k] : null;
    },
    querySelectorAll: () => [],
    addEventListener() {},
  };
}

function makeRow(ctx, sid, rno, boats) {
  const today = ctx.todayStr();
  const iso = today.slice(0, 4) + '-' + today.slice(4, 6) + '-' + today.slice(6, 8);
  const row = Object.assign({}, GOLDEN.program, {
    race_stadium_number: sid,
    race_number: rno,
    race_date: iso,
    race_closed_at: iso + ' 23:' + String(10 + rno).padStart(2, '0') + ':00',
    race_grade_number: 5,
    race_title: '',
  });
  if (boats) row.boats = boats;
  return row;
}

// sids: 今日開催している場。opts.boats: 番組表の艇
function ctxWith(sids, opts) {
  const o = opts || {};
  const ctx = makeCtx();
  const pd = {};
  sids.forEach((sid) => {
    pd[sid] = { 1: makeRow(ctx, Number(sid), 1, o.boats) };
  });
  ctx.programData = pd;
  ctx.previewData = {};
  ctx.resultData = {};
  ctx.oddsData = { odds: [] };
  ctx.racerDB = {};
  ctx.stadiumDB = {};
  ctx.raceData = null;
  ctx.globalThis._dayLabels = undefined;
  ctx.globalThis._seriesData = undefined;
  ctx.globalThis._venueTraits = undefined;
  ctx.globalThis._spOpen = undefined;
  const els = {};
  ctx.document.getElementById = (id) => els[id] || (els[id] = fakeEl(id));
  const PAGES = [
    'pageTop',
    'pageRaces',
    'pageDetail',
    'pageStats',
    'pageDaily',
    'pageBacktest',
    'pageSettings',
    'pageRacer',
  ];
  ctx.document.querySelectorAll = (sel) => (sel === '.page' ? PAGES.map((id) => ctx.document.getElementById(id)) : []);
  ctx.window.scrollTo = () => {};
  ctx._els = els;
  ctx._fetches = [];
  ctx.fetch = (url, opts2) => {
    ctx._fetches.push({ url, opts: opts2 });
    return Promise.reject(new Error('no network'));
  };
  return ctx;
}

// Worker の応答を返す fetch（respond(url) が Error なら失敗、{status, body} なら応答）
function stubFetch(ctx, respond) {
  ctx.fetch = (url, opts) => {
    ctx._fetches.push({ url, opts });
    if (!url.includes('/api/pointrank')) return Promise.reject(new Error('other'));
    const r = respond(url);
    if (r instanceof Error) return Promise.reject(r);
    const status = r.status || 200;
    return Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(r.body) });
  };
}
const offFetches = (ctx) => ctx._fetches.filter((f) => f.url.includes('/api/pointrank'));
const edo = (over) => () => ({ body: Object.assign(JSON.parse(JSON.stringify(EDO)), over || {}) });

// 取りに行き、届くまで待つ
async function loaded(ctx, sid) {
  ctx._loadSeriesOfficial(sid || '3', null);
  await ticks();
}
function openHtml(ctx, sid) {
  ctx.globalThis._spOpen = true;
  return ctx._seriesPointsHtml(sid || '3');
}
function rowOf(html, no) {
  const i = html.indexOf('data-arg-id="' + no + '"');
  return html.slice(html.lastIndexOf('<tr', i), html.indexOf('</tr>', i));
}

// ---- 実物 ----
t('実物（江戸川のサイト、45 人）: たたんだ 1 行は「1位 4677 9.00（21:36 時点）」、表は全員・5 列', async () => {
  const ctx = ctxWith(['3']);
  stubFetch(ctx, edo());
  await loaded(ctx);
  const off = ctx._seriesOfficialFor('3');
  assert.strictEqual(off.ok, true);
  assert.strictEqual(ctx._spLead(off, {}), '1位 4677 9.00（21:36 時点）');
  const html = ctx._seriesPointsHtml('3');
  assert.ok(
    html.startsWith('<div class="vt"><button type="button" class="vt-head" id="spHead" data-action="spToggle"'),
    html.slice(0, 90)
  );
  assert.ok(html.includes('aria-label="江戸川の得点率"') && html.includes(' hidden>'), 'たたんだ状態');
  const rows = html.match(/<tr><td>/g) || [];
  assert.strictEqual(rows.length, 45);
  EDO.rows.forEach((r) => {
    const row = rowOf(html, r.no);
    assert.ok(row.includes('<td>' + r.n + '</td><td>' + r.pts + '</td><td><b>' + r.rate.toFixed(2) + '</b></td>'), row);
    assert.ok(row.startsWith('<tr><td>' + r.rank + '</td>'), row);
  });
  (html.match(/<tr><td>.*?<\/tr>/g) || []).forEach((row) => assert.strictEqual((row.match(/<td>/g) || []).length, 4));
  assert.ok(
    html.includes('レース場のサイトの得点率ランキングの値です（事故の減点やドリーム戦・選抜戦の点が入っています）。')
  );
  assert.ok(!html.includes('自前') && !html.includes('公式</th>') && !html.includes('目安'), '自前の計算は出さない');
});
t('公式サイトに断られて場のサイトから取り直した時は、そう書く（official_refused）', async () => {
  for (const [why, lead] of [
    ['http_403', '公式サイトに断られたので、'],
    ['blocked', '公式サイトに断られたので、'],
    ['fetch_error', '公式サイトにつながらなかったので、'],
  ]) {
    const ctx = ctxWith(['3']);
    stubFetch(ctx, edo({ official_refused: why }));
    await loaded(ctx);
    const html = ctx._seriesPointsHtml('3');
    assert.ok(html.includes(lead + 'レース場のサイトの得点率ランキングの値です'), why);
    assert.strictEqual(ctx._seriesOfficialFor('3').rows.length, 45);
  }
});
t('取得先: jcd は 2 桁・今日の日付。no-cache。自前のファイルは取らない', async () => {
  const ctx = ctxWith(['3']);
  stubFetch(ctx, edo());
  await loaded(ctx);
  assert.strictEqual(offFetches(ctx).length, 1);
  assert.strictEqual(offFetches(ctx)[0].url, W + '/api/pointrank?jcd=03&hd=' + ctx.todayStr());
  assert.strictEqual(offFetches(ctx)[0].opts.cache, 'no-cache');
  ctx.openStadium('3');
  assert.strictEqual(ctx._fetches.filter((f) => f.url.includes('points.json')).length, 0);
});
t('公式サイトの値（グランプリなど）は、そう書く', async () => {
  const ctx = ctxWith(['24']);
  stubFetch(ctx, edo({ source: 'official' }));
  await loaded(ctx, '24');
  assert.ok(openHtml(ctx, '24').includes('公式サイトの得点率一覧の値です'));
});

// ---- 名前 ----
t('名前: 公式の表の名前 → 今日の番組表の名前 → 登録番号。名前は escText を通す', async () => {
  const boats = [{ racer_boat_number: 1, racer_number: 4161, racer_name: '黒柳 浩孝' }];
  const ctx = ctxWith(['3'], { boats });
  const body = JSON.parse(JSON.stringify(EDO));
  body.rows[0].name = '片橋 <b>幸貴</b>';
  stubFetch(ctx, () => ({ body }));
  await loaded(ctx);
  const html = openHtml(ctx);
  assert.ok(rowOf(html, 4677).includes('>片橋 &lt;b&gt;幸貴&lt;/b&gt;</th>'), rowOf(html, 4677));
  assert.ok(rowOf(html, 4161).includes('>黒柳 浩孝</th>'), '番組表の名前');
  assert.ok(rowOf(html, 4917).includes('data-arg-id="4917">4917</th>'), '名前が無ければ登録番号');
  assert.ok(html.includes('1位 片橋 &lt;b&gt;幸貴&lt;/b&gt; 9.00'));
});

// ---- 表が分かれている場（大村の 12/16: グランプリとグランプリシリーズ） ----
// 12/16 の番組表の形: 1R〜10R は「予選」（シリーズ）、11R・12R は「トライアル１」（グランプリ）
function omuraCtx() {
  const ctx = ctxWith(['24']);
  const races = {};
  for (let rno = 1; rno <= 12; rno++) {
    const gp = rno >= 11;
    const boats = [];
    for (let b = 1; b <= 6; b++) {
      const no = gp ? 4100 + (rno - 11) * 6 + b : 5000 + (((rno - 1) * 6 + b) % 30);
      boats.push({ racer_boat_number: b, racer_number: no, racer_name: '選手' + no });
    }
    races[rno] = Object.assign(makeRow(ctx, 24, rno, boats), { race_subtitle: gp ? 'トライアル１' : '予選' });
  }
  ctx.programData = { 24: races };
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push({ no: 4101 + i, rank: i + 1, rate: 14 - i * 0.5, pts: 28 - i, n: 2, g: 0 });
  for (let i = 0; i < 30; i++) rows.push({ no: 5000 + i, rank: i + 1, rate: 9 - i * 0.2, pts: 18 - i, n: 2, g: 1 });
  stubFetch(ctx, () => ({ body: { ok: true, source: 'official', rows, fetched_at: '2026-12-16T12:36:00Z' } }));
  return ctx;
}
t('表が 2 つ（大村）: 表ごとに分け、名前は今日走るレースとレースの名前。1 行には表ごとの 1 位', async () => {
  const ctx = omuraCtx();
  await loaded(ctx, '24');
  const off = ctx._seriesOfficialFor('24');
  assert.strictEqual(ctx._spGroups(ctx._spRowsOf(off)).length, 2);
  assert.strictEqual(
    ctx._spLead(off, {}, '24'),
    '11R・12R（トライアル１） 1位 4101 14.00、1R〜10R（予選） 1位 5000 9.00（21:36 時点）'
  );
  const html = openHtml(ctx, '24');
  const a = html.indexOf('<div class="vt-note"><b>11R・12R（トライアル１）</b></div>');
  const b = html.indexOf('<div class="vt-note"><b>1R〜10R（予選）</b></div>');
  assert.ok(a > 0 && b > a, html.slice(0, 400));
  assert.strictEqual((html.match(/<table /g) || []).length, 2, '表は 2 つ');
  const gp = html.slice(a, b);
  assert.strictEqual((gp.match(/<tr><td>/g) || []).length, 12, 'グランプリの表は 12 人');
  assert.ok(!gp.includes('data-arg-id="5000"'), 'シリーズの選手は混ざらない');
  assert.strictEqual((html.slice(b).match(/<tr><td>/g) || []).length, 30);
  assert.ok(html.includes('別々の開催の表なので、順位と得点率は表ごとです。'));
  assert.ok(!html.includes('同じ選手が両方'), '重なりが無ければ出さない');
  assert.ok(html.includes('>選手4101</th>'), '名前は番組表から');
});
t(
  '同じ選手が両方の表に載る（大村 12/17: トライアル1st 敗退の選手がシリーズにも）: 両方に出し、見出しのレースは重ならない',
  async () => {
    const ctx = omuraCtx();
    const off0 = ctx.programData;
    // 3R と 10R にグランプリの選手 4101・4102 が 1 人ずつ混じる
    off0[24][3].boats[0].racer_number = 4101;
    off0[24][10].boats[0].racer_number = 4102;
    const rows = [];
    for (let i = 0; i < 12; i++) rows.push({ no: 4101 + i, rank: i + 1, rate: 14 - i * 0.5, pts: 28 - i, n: 2, g: 0 });
    rows.push({ no: 4101, rank: 1, rate: 10, pts: 20, n: 2, g: 1 });
    rows.push({ no: 4102, rank: 2, rate: 9.5, pts: 19, n: 2, g: 1 });
    for (let i = 0; i < 28; i++) rows.push({ no: 5000 + i, rank: i + 3, rate: 9 - i * 0.2, pts: 18 - i, n: 2, g: 1 });
    stubFetch(ctx, () => ({ body: { ok: true, source: 'official', rows, fetched_at: '2026-12-16T12:36:00Z' } }));
    await loaded(ctx, '24');
    const off = ctx._seriesOfficialFor('24');
    assert.strictEqual(
      ctx._spLead(off, {}, '24'),
      '11R・12R（トライアル１） 1位 4101 14.00、1R〜10R（予選） 1位 4101 10.00（21:36 時点）',
      '3R・10R はシリーズの選手が多いのでシリーズの表のレース'
    );
    const html = openHtml(ctx, '24');
    const b = html.indexOf('<div class="vt-note"><b>1R〜10R（予選）</b></div>');
    assert.ok(b > 0, html.slice(0, 400));
    assert.strictEqual(
      (html.slice(b).match(/<tr><td>/g) || []).length,
      30,
      'シリーズの表は 30 人（2 人はグランプリにも）'
    );
    assert.ok(html.slice(b).includes('data-arg-id="4101"'));
    assert.ok(html.includes('同じ選手が両方の表に載っていることがあります'));
  }
);
t('表が 2 つでも、番組表に選手がいない表は「表 N」。表が 1 つ（g が無い）なら今までどおり', async () => {
  const ctx = omuraCtx();
  ctx.programData = { 24: { 1: makeRow(ctx, 24, 1) } };
  await loaded(ctx, '24');
  assert.ok(ctx._spLead(ctx._seriesOfficialFor('24'), {}, '24').startsWith('表 1 1位 4101 14.00、表 2 1位 5000 9.00'));
  const one = ctxWith(['3']);
  stubFetch(one, edo());
  await loaded(one);
  const html = openHtml(one);
  assert.strictEqual((html.match(/<table /g) || []).length, 1);
  assert.ok(!html.includes('別々の開催'));
});

// ---- 外から来る値 ----
t('外から来る値: 得点率が数でない行・登録番号が整数でない行は飛ばす。順位・走・得点が変なら「−」', async () => {
  const ctx = ctxWith(['3']);
  const rows = [
    { no: 4001, rank: 1, rate: 8.8, pts: 44, n: 5 },
    { no: 4002, rank: 1.5, rate: 5, pts: 'x', n: -1 },
    { no: '4003', rank: 3, rate: 5 },
    { no: 4004, rank: 4, rate: '5' },
    null,
    { no: 4005, rank: 5, rate: -1, pts: -3, n: 3 },
  ];
  stubFetch(ctx, () => ({ body: { ok: true, rows, fetched_at: 'x' } }));
  await loaded(ctx);
  const html = openHtml(ctx);
  assert.strictEqual((html.match(/<tr><td>/g) || []).length, 3);
  assert.ok(
    rowOf(html, 4002).startsWith('<tr><td>−</td>') && rowOf(html, 4002).includes('<td>−</td><td>−</td><td><b>5.00'),
    rowOf(html, 4002)
  );
  assert.ok(rowOf(html, 4005).includes('<td>3</td><td>-3</td><td><b>-1.00</b>'), '減点で負の得点もそのまま');
  assert.strictEqual(ctx._spLead(ctx._seriesOfficialFor('3'), {}), '1位 4001 8.80', '時刻が読めなければ時刻なし');
});
t('1 位の行が無い（順位が読めない場）ときは人数', async () => {
  const ctx = ctxWith(['3']);
  stubFetch(ctx, () => ({
    body: {
      ok: true,
      rows: [
        { no: 4001, rank: null, rate: 8 },
        { no: 4002, rate: 7 },
      ],
    },
  }));
  await loaded(ctx);
  assert.strictEqual(ctx._spLead(ctx._seriesOfficialFor('3'), {}), '2人');
});

// ---- 取れない時 ----
t('取れない時: 数は出さず、理由を一言。開くものは無いのでボタンにしない', async () => {
  const cases = [
    ['venue_no_page', 'レース場のサイトに得点率のページが見つかっていません'],
    ['venue_no_data', 'レース場のサイトにまだ得点率が出ていません（レースが終わると出ます）'],
    ['venue_no_table', 'レース場のサイトに得点率の表がありません（予選が終わると出さない場もあります）'],
    ['venue_same_as_official', 'レース場のサイトの得点率ランキングは公式サイトの一覧で、そこに表がありません'],
    ['venue_few_rows', 'レース場のサイトのページの形が想定と違いました'],
    ['venue_http_404', 'レース場のサイトから読めませんでした'],
    ['busy', '混み合っています'],
    ['what', '取得できませんでした'],
  ];
  for (const [reason, why] of cases) {
    const ctx = ctxWith(['3']);
    stubFetch(ctx, () => ({ body: { ok: false, reason } }));
    await loaded(ctx);
    const html = ctx._seriesPointsHtml('3');
    assert.strictEqual(
      html,
      '<div class="vt"><div class="vt-head"><span class="vt-lead"><span class="vt-tag">得点率</span>出せません（' +
        why +
        '）</span></div></div>',
      reason
    );
  }
  // 通信の失敗・形の悪い応答
  const ctx = ctxWith(['3']);
  stubFetch(ctx, () => new Error('down'));
  await loaded(ctx);
  assert.ok(ctx._seriesPointsHtml('3').includes('出せません（取得できませんでした）'));
  const ctx2 = ctxWith(['3']);
  stubFetch(ctx2, () => ({ status: 503, body: { ok: false, reason: 'blocked' } }));
  await loaded(ctx2);
  assert.ok(ctx2._seriesPointsHtml('3').includes('出せません（公式サイトに断られています）'), '5xx でも理由は読む');
  const ctx3 = ctxWith(['3']);
  stubFetch(ctx3, () => ({ body: 'x' }));
  await loaded(ctx3);
  assert.ok(ctx3._seriesPointsHtml('3').includes('出せません（取得できませんでした）'));
  const ctx4 = ctxWith(['3']);
  stubFetch(ctx4, () => ({ body: { ok: true, rows: [{ no: 1, rate: 'x' }] } }));
  await loaded(ctx4);
  assert.ok(ctx4._seriesPointsHtml('3').includes('出せません（取得できませんでした）'), '使える行が無い');
});

// ---- 取得の間隔 ----
t('取得: 読めた時は 10 分あける。読めなかった時は 1 分で取り直す', async () => {
  const ctx = ctxWith(['3']);
  let ok = false;
  stubFetch(ctx, () => (ok ? edo()() : { body: { ok: false, reason: 'venue_fetch_error' } }));
  const t0 = 1e13;
  assert.strictEqual(ctx._loadSeriesOfficial('3', null, t0), true);
  assert.strictEqual(ctx._loadSeriesOfficial('3', null, t0 + 1000), false, '取得中は取りに行かない');
  await ticks();
  assert.strictEqual(ctx._loadSeriesOfficial('3', null, t0 + 50000), false);
  ok = true;
  assert.strictEqual(ctx._loadSeriesOfficial('3', null, t0 + 61000), true, '失敗の後は 1 分');
  await ticks();
  assert.strictEqual(ctx._seriesOfficialFor('3').ok, true);
  assert.strictEqual(ctx._loadSeriesOfficial('3', null, t0 + 61000 + 9 * 60000), false);
  assert.strictEqual(ctx._loadSeriesOfficial('3', null, t0 + 61000 + 10 * 60000 + 1), true, '読めた後は 10 分');
});
t('取得: 前に読めていて今回だけ読めない時は前の値を残し、そう書く', async () => {
  const ctx = ctxWith(['3']);
  let down = false;
  stubFetch(ctx, () => (down ? new Error('x') : edo()()));
  const t0 = 1e13;
  ctx._loadSeriesOfficial('3', null, t0);
  await ticks();
  down = true;
  let called = 0;
  ctx._loadSeriesOfficial(3, () => called++, t0 + 11 * 60000);
  await ticks();
  assert.strictEqual(called, 1);
  const off = ctx._seriesOfficialFor('3');
  assert.strictEqual(off.ok, true);
  assert.strictEqual(off.last_fail, 'network');
  assert.ok(openHtml(ctx).includes('最新の取得に失敗したので、前に取った値です。'));
  assert.strictEqual(ctx._loadSeriesOfficial('25', null, t0), false, '場の番号の外');
  assert.strictEqual(ctx._seriesOfficialFor('3', '19990101'), null, '別の日の値は使わない');
});
// ---- 2026-12-20: 公式に断られた時、Worker が返す「前に取った表」(stale) ----
const EDO_NOS = EDO.rows.slice(0, 6).map((r) => r.no);
const staleBody = (fetchedAt) =>
  Object.assign(JSON.parse(JSON.stringify(EDO)), {
    fetched_at: fetchedAt,
    stale: { hd: '20261219', saved_at: fetchedAt, reason: 'http_403' },
  });
t('前に取った表 (stale): 「前に取った表です（日付 時刻 時点）」と書いて出す。1 行の時刻にも日付', async () => {
  const boats = EDO_NOS.map((no, i) => ({ racer_boat_number: i + 1, racer_number: no, racer_name: '選手' + no }));
  const ctx = ctxWith(['3'], { boats });
  // 前の日の 20:40 JST
  const today = ctx.todayStr();
  const y = new Date(Date.UTC(+today.slice(0, 4), +today.slice(4, 6) - 1, +today.slice(6, 8)) - 86400000);
  const md = y.getUTCMonth() + 1 + '/' + y.getUTCDate();
  const iso = new Date(y.getTime() + 11 * 3600000 + 40 * 60000).toISOString(); // 11:40Z = 20:40 JST
  stubFetch(ctx, () => ({ body: staleBody(iso) }));
  await loaded(ctx);
  const html = openHtml(ctx);
  assert.ok(html.includes('公式サイトから今は取れないので、前に取った表です（' + md + ' 20:40 時点）。'), html);
  assert.ok(html.includes('（' + md + ' 20:40 時点）</span>') || html.includes(md + ' 20:40 時点）'), '1 行');
  assert.ok(!html.includes('最新の取得に失敗したので'));
  assert.ok(rowOf(html, 4677).includes('4677'), '表を出す');
  // 今日の分なら時刻だけ
  const ctx2 = ctxWith(['3'], { boats });
  const isoToday = new Date(
    Date.UTC(+today.slice(0, 4), +today.slice(4, 6) - 1, +today.slice(6, 8)) - 9 * 3600000 + 8 * 3600000
  ).toISOString(); // 08:00 JST
  stubFetch(ctx2, () => ({ body: staleBody(isoToday) }));
  await loaded(ctx2);
  assert.ok(openHtml(ctx2).includes('前に取った表です（08:00 時点）。'));
});
t('前に取った表 (stale): 今日走る選手の半分も表に載っていなければ（節が替わった）出さず、断られた理由', async () => {
  const boats = [1, 2, 3, 4, 5, 6].map((b) => ({ racer_boat_number: b, racer_number: 9000 + b, racer_name: '新' + b }));
  const ctx = ctxWith(['3'], { boats });
  stubFetch(ctx, () => ({ body: staleBody('2026-12-19T11:40:00Z') }));
  await loaded(ctx);
  const html = ctx._seriesPointsHtml('3');
  assert.ok(html.includes('出せません（公式サイトに断られました）'), html);
  assert.ok(!html.includes('<table'));
});
t('前に取った表 (stale): 1 分で取り直す。手元にもっと新しい表がある時は手元の表を残す', async () => {
  const ctx = ctxWith(['3']);
  let stale = false;
  stubFetch(ctx, () => (stale ? { body: staleBody('2026-12-19T11:40:00Z') } : edo()()));
  const t0 = 1e13;
  ctx._loadSeriesOfficial('3', null, t0);
  await ticks();
  stale = true;
  ctx._loadSeriesOfficial('3', null, t0 + 11 * 60000);
  await ticks();
  const off = ctx._seriesOfficialFor('3');
  assert.strictEqual(off.stale, undefined, '手元の新しい表');
  assert.strictEqual(off.last_fail, 'http_403');
  // 手元に何も無ければ stale を使い、1 分で取り直す
  const ctx2 = ctxWith(['3']);
  stubFetch(ctx2, () => ({ body: staleBody('2026-12-19T11:40:00Z') }));
  ctx2._loadSeriesOfficial('3', null, t0);
  await ticks();
  assert.ok(ctx2._seriesOfficialFor('3').stale);
  assert.strictEqual(ctx2._loadSeriesOfficial('3', null, t0 + 50000), false);
  assert.strictEqual(ctx2._loadSeriesOfficial('3', null, t0 + 61000), true, 'stale の後は 1 分');
  await ticks();
  // 取れるようになったら替える
  stubFetch(ctx2, edo());
  ctx2._loadSeriesOfficial('3', null, t0 + 3 * 61000);
  await ticks();
  assert.strictEqual(ctx2._seriesOfficialFor('3').stale, undefined);
});
t('取得: 通信できない環境（fetch が無い）では取りに行かず、見出しは従来どおり', () => {
  const ctx = ctxWith(['3']);
  ctx.fetch = undefined;
  ctx.openStadium('3');
  assert.strictEqual(offFetches(ctx).length, 0);
  assert.strictEqual(noSite(ctx._els.racesTitle.innerHTML), '江戸川 <span class="rh-grade grade-general">一般</span>');
});

// ---- 見出し・開閉 ----
function slowCtx() {
  const ctx = ctxWith(['3']);
  ctx.fetch = (url, opts) => {
    ctx._fetches.push({ url, opts });
    if (!url.includes('/api/pointrank')) return Promise.reject(new Error('other'));
    return new Promise((res) => {
      ctx._release = () => res({ ok: true, status: 200, json: () => Promise.resolve(edo()().body) });
    });
  };
  return ctx;
}
t('見出し: 場を開くと取りに行き、取得中はそう書く。届いたら書き直す。場の特徴の後ろに出る', async () => {
  const ctx = slowCtx();
  ctx.openStadium('3');
  ctx.openStadium('3'); // 定期更新での書き直し
  assert.strictEqual(offFetches(ctx).length, 1, '取得中は 1 回だけ');
  assert.ok(ctx._els.racesTitle.innerHTML.includes('<span class="vt-tag">得点率</span>取りに行っています'));
  ctx._release();
  await ticks();
  const h = ctx._els.racesTitle.innerHTML;
  // 2026-12-24: 場名の行には「場のサイト ↗」も入る（test_venue_site.mjs）
  assert.ok(/^江戸川 <span class="rh-grade grade-general">一般<\/span>(<a class="rh-site"[^>]*>[^<]*<\/a>)?<div class="vt">/.test(h), h.slice(0, 300));
  assert.ok(h.includes('1位 4677 9.00'), h.slice(0, 300));
});
t('見出し: 届いた時に別の画面にいたら書き直さない', async () => {
  const ctx = slowCtx();
  ctx.openStadium('3');
  ctx._els.racesTitle.innerHTML = 'そのまま';
  ctx.showPage('top');
  ctx._release();
  await ticks();
  assert.strictEqual(ctx._els.racesTitle.innerHTML, 'そのまま');
});
t('開閉: 押すとその場で開き、書き直しても開いたまま。名前の欄は openRacer。ボタンにいたらそこに戻す', async () => {
  const ctx = ctxWith(['3']);
  stubFetch(ctx, edo());
  await loaded(ctx);
  ctx.openStadium('3');
  assert.strictEqual(typeof ctx.ACTION_HANDLERS.spToggle, 'function', 'data-action="spToggle" の受け口');
  ctx.ACTION_HANDLERS.spToggle(ctx._els.spHead);
  assert.strictEqual(ctx._els.spBody.hidden, false);
  assert.strictEqual(ctx._els.spHead.getAttribute('aria-expanded'), 'true');
  assert.strictEqual(ctx._els.spMore.textContent, '閉じる ▴');
  let focused = 0;
  ctx._els.spHead.focus = () => focused++;
  ctx.document.activeElement = ctx._els.spHead;
  ctx._spRefresh();
  assert.strictEqual(focused, 1);
  const h = ctx._els.racesTitle.innerHTML;
  assert.ok(h.includes('aria-expanded="true"') && !h.includes('の得点率" hidden'), '開いたまま');
  assert.ok(h.includes('data-action="openRacer" data-arg-id="4677"'));
  assert.strictEqual(typeof ctx.ACTION_HANDLERS.openRacer, 'function');
  ctx._spToggle();
  assert.strictEqual(ctx._els.spBody.hidden, true);
  assert.strictEqual(ctx._els.spMore.textContent, 'くわしく ▾');
  assert.strictEqual(offFetches(ctx).length, 1, '開閉では取りに行かない');
});
t('使っている class は index.html に定義がある', async () => {
  const ctx = ctxWith(['3']);
  stubFetch(ctx, edo());
  await loaded(ctx);
  const used = new Set();
  (openHtml(ctx).match(/class="([^"]+)"/g) || []).forEach((m) =>
    m
      .slice(7, -1)
      .split(' ')
      .forEach((c) => used.add(c))
  );
  used.forEach((c) => assert.ok(new RegExp('\\.' + c + '[{,\\[ :]').test(INDEX_HTML), 'class ' + c + ' の定義が無い'));
  assert.ok(used.has('sp-t') && used.has('racer-link') && used.has('vt-head'), Array.from(used).join(' '));
});
t('部品は「必要な時だけ読む分」にあり、起動時に読む分には入っていない。表示の部品は通信しない', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, 'assets', f), 'utf8');
  const detail = read('app-rest-detail.min.js');
  const rest = read('app-rest.min.js');
  const critical = read('app-critical.min.js');
  assert.ok(detail.includes('spToggle') && detail.includes('/api/pointrank'));
  [detail, rest, critical].forEach((s) => assert.ok(!s.includes('data/racedata/points.json'), '自前のファイルは無い'));
  [rest, critical].forEach((s, i) => {
    assert.ok(!s.includes('/api/pointrank') && !s.includes('spToggle'), i === 0 ? 'rest' : 'critical');
  });
  assert.ok(rest.includes('_seriesPointsHtml'), 'rest には、見出しからの呼び出しだけ');
  assert.ok(!critical.includes('_seriesPointsHtml'));
  const split = fs.readFileSync(path.join(ROOT, 'scripts', 'split_app.py'), 'utf8');
  const detailSet = /REST_DETAIL_BUILD_MARKERS = \{([^}]*)\}/.exec(split)[1];
  const restOnly = /REST_ONLY_BUILD_MARKERS = \{([^}]*)\}/.exec(split)[1];
  ['DISCOVERY_SERIES_POINTS', 'REPORTING_SERIES_POINTS'].forEach((m) => {
    assert.ok(detailSet.includes("'" + m + "'"), m + ' in REST_DETAIL');
    assert.ok(restOnly.includes("'" + m + "'"), m + ' in REST_ONLY');
  });
  const rep = fs.readFileSync(path.join(ROOT, 'src', 'reporting', 'series_points.js'), 'utf8');
  assert.ok(!/\bfetch\s*\(/.test(rep) && !/XMLHttpRequest/.test(rep));
  const dis = fs.readFileSync(path.join(ROOT, 'src', 'discovery', 'series_points_loader.js'), 'utf8');
  assert.ok(/\bfetch\(base \+ '\/api\/pointrank/.test(dis) && !/innerHTML/.test(dis));
  assert.ok(!fs.existsSync(path.join(ROOT, 'scripts', 'build_points.py')), '自前の計算は消した');
});

runAll();
