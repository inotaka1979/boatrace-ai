/**
 * 得点率（目安）の表示（2026-12-16）
 *
 * 利用者の依頼「各場の得点率を調べることできる？」→「アプリに入れる」。
 *   - data/racedata/points.json（scripts/build_points.py）を、レース一覧の見出しの下（場の特徴の下）に出す
 *   - 表示側の実物は、取得側のテストと同じフィクスチャ（2026-12-16 の江戸川 4 日目）から build_points.py で作る
 *   - たたんだ 1 行（予選の何日目まで・今日が予選の最終日・1 位）と、開いた時の表（順位・選手・走・得点・得点率・今日残り）
 *   - 準優の席の目安の順位の下に線。同じ順位が席をまたぐ時は、その順位の最後の人の下
 *   - 今日の分でないファイルは出さない。外から来る JSON なので、名前は escText を通し、数でない値は出さない
 *   - 取得は 5 分あけて取り直す（結果が確定するたびに変わる）。中身が変わった時だけ見出しを書き直す
 *   - 開閉の状態は、見出しの書き直し（定期更新）をまたいで保つ。名前を押すと選手の詳細（openRacer）
 *   - 部品は「必要な時だけ読む分」(app-rest-detail)。表示の部品は通信しない
 *
 *   node scripts/tests/test_series_points.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { makeCtx } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
const GOLDEN = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'golden', 'race_honmei.json'), 'utf8'));
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'points_edogawa_20261216.json'), 'utf8'));

// 取得側と同じフィクスチャから、build_points.py で実物の points.json を作る
function buildReal() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pts-'));
  const w = (rel, obj) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(obj));
  };
  const iso = (d) => d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6);
  w('schedule/day_labels.json', FIX.day_labels);
  w('schedule/programs_tomorrow.json', FIX.programs_tomorrow);
  Object.keys(FIX.programs).forEach((d) =>
    w('programs/' + d + '.json', { race_date: iso(d), programs: FIX.programs[d] })
  );
  Object.keys(FIX.results).forEach((d) => w('results/' + d + '.json', { results: FIX.results[d] }));
  execFileSync('python3', [path.join(ROOT, 'scripts', 'build_points.py'), '--data-dir', dir], {
    env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: '1' }),
  });
  const text = fs.readFileSync(path.join(dir, 'racedata', 'points.json'), 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  return text;
}
const REAL_TEXT = buildReal();
const REAL_DATE = JSON.parse(REAL_TEXT).date;
// 今日の日付に付け替えた実物（アプリは今日の分だけ出す）
const real = (ctx) => Object.assign(JSON.parse(REAL_TEXT), { date: ctx.todayStr() });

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

function makeRow(ctx, sid, rno) {
  const today = ctx.todayStr();
  const iso = today.slice(0, 4) + '-' + today.slice(4, 6) + '-' + today.slice(6, 8);
  return Object.assign({}, GOLDEN.program, {
    race_stadium_number: sid,
    race_number: rno,
    race_date: iso,
    race_closed_at: iso + ' 23:' + String(10 + rno).padStart(2, '0') + ':00',
    race_grade_number: 5,
    race_title: '',
  });
}

// sids: 今日開催している場。points: 読み込み済みにする得点率（関数なら ctx を受けて作る。undefined なら未取得）
function ctxWith(sids, points) {
  const ctx = makeCtx();
  const pd = {};
  sids.forEach((sid) => {
    pd[sid] = { 1: makeRow(ctx, Number(sid), 1) };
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
  ctx.fetch = (url, opts) => {
    ctx._fetches.push({ url, opts });
    return Promise.reject(new Error('no network'));
  };
  if (points !== undefined) ctx.globalThis._seriesPoints = typeof points === 'function' ? points(ctx) : points;
  return ctx;
}

function stubFetch(ctx, responder) {
  ctx.fetch = (url, opts) => {
    ctx._fetches.push({ url, opts });
    const r = responder(url);
    if (r instanceof Error) return Promise.reject(r);
    return Promise.resolve({
      ok: r.ok !== false,
      status: r.ok === false ? 404 : 200,
      json: () => Promise.resolve(r.body),
    });
  };
}
const ptFetches = (ctx) => ctx._fetches.filter((f) => f.url.startsWith('data/racedata/points.json'));

// 小さな作り物（江戸川 = 3）
function tiny(ctx, over, racers) {
  return {
    date: ctx.todayStr(),
    updated_at: '2026-12-16T10:00:00Z',
    stadiums: {
      3: Object.assign(
        {
          title: 'テスト杯',
          day_label: '3日目',
          phase: 'yosen',
          last: false,
          seats: null,
          days: ['20261214', '20261215', '20261216'],
          races: 30,
          racers: racers || [
            {
              no: 4001,
              name: '一郎 太',
              cls: 'A1',
              branch: '東京',
              n: 5,
              pts: 44,
              win: 2,
              acc: 0,
              left: 1,
              rate: 8.8,
              rank: 1,
            },
            {
              no: 4002,
              name: '二郎 太',
              cls: 'B1',
              branch: '東京',
              n: 5,
              pts: 30,
              win: 1,
              acc: 1,
              left: 0,
              rate: 6.0,
              rank: 2,
            },
            {
              no: 4003,
              name: '三郎 太',
              cls: 'B2',
              branch: '東京',
              n: 0,
              pts: 0,
              win: 0,
              acc: 0,
              left: 2,
              rate: null,
              rank: null,
            },
          ],
        },
        over || {}
      ),
    },
  };
}

// ---- 実物 ----
t('実物（江戸川 4 日目）: たたんだ 1 行は「予選4日目まで（今日が予選の最終日）・1位 片橋 幸貴 8.33」', () => {
  const ctx = ctxWith(['3'], real);
  const st = ctx._seriesPointsFor('3');
  assert.ok(st && st.racers.length === 47, 'racers ' + (st && st.racers.length));
  assert.strictEqual(ctx._spLead(st), '予選4日目まで（今日が予選の最終日）・1位 片橋 幸貴 8.33');
  const html = ctx._seriesPointsHtml('3');
  assert.ok(
    html.startsWith('<div class="vt"><button type="button" class="vt-head" id="spHead" data-action="spToggle"'),
    html.slice(0, 90)
  );
  assert.ok(html.includes('aria-label="江戸川の得点率"') && html.includes(' hidden>'), 'たたんだ状態');
});
t('実物: 表は全員ぶんの行。順位・得点・得点率は points.json のまま、2 桁で出る', () => {
  const ctx = ctxWith(['3'], real);
  const st = ctx._seriesPointsFor('3');
  const html = ctx._seriesPointsHtml('3');
  const rows = html.match(/<tr[^>]*><td>/g) || [];
  assert.strictEqual(rows.length, st.racers.length);
  st.racers.forEach((r) => {
    const cell = 'data-arg-id="' + r.no + '">';
    assert.ok(html.includes(cell), 'row ' + r.no);
    const after = html.slice(html.indexOf(cell));
    assert.ok(after.includes('<td>' + r.pts + '</td><td><b>' + r.rate.toFixed(2) + '</b></td>'), 'pts/rate ' + r.no);
  });
  assert.ok(!html.includes('今日残り'), '全部確定した日は「今日残り」の欄を出さない');
  (html.match(/<tr[^>]*><td>.*?<\/tr>/g) || []).forEach((row) =>
    assert.strictEqual((row.match(/<td>/g) || []).length, 4, row)
  );
});
t('実物: 準優 12 席（翌日の準優 2 本 × 6）の順位の下に 1 本だけ線を引く', () => {
  const ctx = ctxWith(['3'], real);
  const st = ctx._seriesPointsFor('3');
  assert.strictEqual(st.seats, 12);
  const html = ctx._seriesPointsHtml('3');
  assert.strictEqual((html.match(/sp-cut/g) || []).length, 1);
  const lastIn = st.racers.filter((r) => r.rank !== null && r.rank <= 12).pop();
  const cutRow = /<tr class="sp-cut">(.*?)<\/tr>/.exec(html)[1];
  assert.ok(cutRow.includes('data-arg-id="' + lastIn.no + '"'), cutRow);
  assert.ok(html.includes('線は準優の12席の目安です。') && html.includes('数えたレース: 48。'));
  assert.ok(
    html.includes(
      '自前の計算は、着順点 1着10・2着8・3着6・4着4・5着2・6着1、事故は0点です。事故の減点（節ごとに違う）は引いていません'
    )
  );
  assert.ok(!html.includes('公式'), 'たたんだ間は公式の得点率を取りに行かない・出さない');
  assert.strictEqual(ctx._fetches.filter((f) => f.url.includes('/api/pointrank')).length, 0);
});

// ---- たたんだ 1 行・表の形 ----
t('予選中・予選の最終・まだ 1 走も確定していない時の 1 行', () => {
  const ctx = ctxWith(['3']);
  assert.strictEqual(ctx._spLead(tiny(ctx).stadiums[3]), '予選3日目まで・1位 一郎 太 8.80');
  assert.strictEqual(ctx._spLead(tiny(ctx, { phase: 'done' }).stadiums[3]), '予選3日間の最終・1位 一郎 太 8.80');
  const none = tiny(ctx, { days: ['20261216'] }, [
    { no: 4001, name: 'a', n: 0, pts: 0, rate: null, rank: null, left: 2 },
  ]).stadiums[3];
  assert.strictEqual(ctx._spLead(none), '予選1日目まで・まだ確定したレースがありません');
});
t('今日残りの欄は、予選中で残りのある選手がいる時だけ。0 走の選手は順位・得点率が「−」', () => {
  const ctx = ctxWith(['3'], (c) => tiny(c));
  const html = ctx._seriesPointsHtml('3');
  assert.ok(html.includes('<th>今日残り</th>'));
  assert.ok(html.includes('<tr><td>−</td>'), '0 走の順位');
  assert.ok(html.includes('<td>0</td><td>0</td><td><b>−</b></td><td>2</td>'), html);
  assert.ok(html.includes('<span class="vt-up">事故1</span>') && html.includes('<span class="vt-sub">A1</span>'));
  ctx.globalThis._seriesPoints = tiny(ctx, { phase: 'done' });
  assert.ok(!ctx._seriesPointsHtml('3').includes('今日残り'), '予選が終わったら出さない');
});
t('席の線: 同じ順位が席をまたぐ時は、その順位の最後の人の下。席が分からなければ線なし', () => {
  const ctx = ctxWith(['3']);
  const r = (no, rank) => ({ no, name: 'x' + no, n: 6, pts: 30, rate: 5, rank });
  ctx.globalThis._seriesPoints = tiny(ctx, { seats: 2 }, [r(1, 1), r(2, 2), r(3, 2), r(4, 4)]);
  let html = ctx._seriesPointsHtml('3');
  assert.strictEqual((html.match(/sp-cut/g) || []).length, 1);
  assert.ok(html.split('<tr class="sp-cut">')[1].split('</tr>')[0].includes('data-arg-id="3"'));
  // 順位なし（0 走）の人は席に数えない
  ctx.globalThis._seriesPoints = tiny(ctx, { seats: 6 }, [
    r(1, 1),
    r(2, 2),
    { no: 9, name: 'z', n: 0, pts: 0, rate: null, rank: null },
  ]);
  html = ctx._seriesPointsHtml('3');
  assert.ok(html.split('<tr class="sp-cut">')[1].split('</tr>')[0].includes('data-arg-id="2"'), html);
  ctx.globalThis._seriesPoints = tiny(ctx, { seats: null });
  assert.ok(!ctx._seriesPointsHtml('3').includes('sp-cut'));
});
t('外から来る値: 名前は escText を通し、数でない値・知らない級は出さない。形の悪い行は飛ばす', () => {
  const ctx = ctxWith(['3']);
  ctx.globalThis._seriesPoints = tiny(ctx, {}, [
    { no: 4001, name: '<img src=x onerror=alert(1)>', cls: '<b>', n: 5, pts: 40, rate: 8, rank: 1, acc: 'x', left: -1 },
    { no: '4002"><script>', name: 'bad', n: 5, pts: 40, rate: 8, rank: 1 },
    { no: 4003, name: 'bad rate', n: 5, pts: 40, rate: '9.9', rank: 1 },
    null,
    { no: 4004, name: 'ok', n: 'x', pts: NaN, rate: null, rank: 'x' },
  ]);
  const html = ctx._seriesPointsHtml('3');
  assert.ok(!html.includes('<img') && html.includes('&lt;img'), 'escaped');
  assert.ok(!html.includes('<b>A') && !html.includes('&lt;b&gt;'), '級は決まった値だけ');
  assert.ok(!html.includes('script') && !html.includes('bad'), '形の悪い行は出さない');
  assert.ok(html.includes('data-arg-id="4004">ok</th><td>−</td><td>−</td><td><b>−</b></td>'), html);
  assert.ok(!html.includes('vt-up'), '数でない事故の数は出さない');
});
t('今日の分でないファイル・場が無い・行が無い時は何も出さない', () => {
  const ctx = ctxWith(['3']);
  ctx.globalThis._seriesPoints = Object.assign(tiny(ctx), { date: '20000101' });
  assert.strictEqual(ctx._seriesPointsHtml('3'), '');
  ctx.globalThis._seriesPoints = tiny(ctx);
  assert.strictEqual(ctx._seriesPointsHtml('5'), '');
  ctx.globalThis._seriesPoints = tiny(ctx, {}, []);
  assert.strictEqual(ctx._seriesPointsHtml('3'), '');
  ctx.globalThis._seriesPoints = { date: ctx.todayStr(), stadiums: [] };
  assert.strictEqual(ctx._seriesPointsHtml('3'), '');
  assert.strictEqual(ctx._seriesPointsFor('3', REAL_DATE), null);
});

// ---- 取得 ----
t('取得: 1 回目は取りに行き、届いたら見出しを書き直す。5 分たつまでは取りに行かない', async () => {
  const ctx = ctxWith(['3']);
  stubFetch(ctx, (url) => (url.startsWith('data/racedata/points.json') ? { body: real(ctx) } : new Error('x')));
  ctx.openStadium('3');
  assert.strictEqual(ptFetches(ctx).length, 1);
  assert.ok(/^data\/racedata\/points\.json\?t=\d+$/.test(ptFetches(ctx)[0].url));
  assert.strictEqual(ptFetches(ctx)[0].opts.cache, 'no-cache');
  await ticks();
  assert.ok(
    ctx._els.racesTitle.innerHTML.includes('aria-label="江戸川の得点率"'),
    ctx._els.racesTitle.innerHTML.slice(0, 200)
  );
  ctx.openStadium('3');
  ctx.openStadium('3');
  assert.strictEqual(ptFetches(ctx).length, 1, '5 分たつまでは取り直さない');
  const t0 = Date.now();
  assert.strictEqual(ctx._loadSeriesPoints(null, t0 + 4 * 60000), false);
  assert.strictEqual(ctx._loadSeriesPoints(null, t0 + 6 * 60000), true);
  assert.strictEqual(ptFetches(ctx).length, 2);
});
t('取得: 中身が同じなら書き直さない。変わったら書き直す。取れなかった時は前の分を残す', async () => {
  const ctx = ctxWith(['3']);
  let body = real(ctx);
  let fails = false;
  stubFetch(ctx, () => (fails ? new Error('x') : { body: body }));
  let refreshed = 0;
  const t0 = 1e13;
  ctx._loadSeriesPoints(() => refreshed++, t0);
  await ticks();
  assert.strictEqual(refreshed, 1);
  ctx._loadSeriesPoints(() => refreshed++, t0 + 6 * 60000);
  await ticks();
  assert.strictEqual(refreshed, 1, '同じ updated_at');
  body = Object.assign(real(ctx), { updated_at: '2099-01-01T00:00:00Z' });
  ctx._loadSeriesPoints(() => refreshed++, t0 + 12 * 60000);
  await ticks();
  assert.strictEqual(refreshed, 2);
  fails = true;
  ctx._loadSeriesPoints(() => refreshed++, t0 + 18 * 60000);
  await ticks();
  assert.strictEqual(ctx.globalThis._seriesPoints.updated_at, '2099-01-01T00:00:00Z', '前の分が残る');
  fails = false;
  body = { date: 'x', stadiums: {} };
  ctx._loadSeriesPoints(() => refreshed++, t0 + 24 * 60000);
  await ticks();
  assert.strictEqual(ctx.globalThis._seriesPoints.updated_at, '2099-01-01T00:00:00Z', '形の悪い応答は使わない');
  assert.strictEqual(ctx._loadSeriesPoints(null, t0 + 26 * 60000), false, '失敗の後も 5 分あける');
});
t('取得: 届いた時に別の画面にいたら書き直さない', async () => {
  const ctx = ctxWith(['3']);
  let release;
  ctx.fetch = (url, opts) => {
    ctx._fetches.push({ url, opts });
    if (!url.startsWith('data/racedata/points.json')) return Promise.reject(new Error('x'));
    return new Promise((res) => {
      release = () => res({ ok: true, json: () => Promise.resolve(real(ctx)) });
    });
  };
  ctx.openStadium('3');
  ctx._els.racesTitle.innerHTML = 'そのまま';
  ctx.showPage('top');
  release();
  await ticks();
  assert.strictEqual(ctx._els.racesTitle.innerHTML, 'そのまま');
});

// ---- 事故の印・ドリーム戦の印・公式の得点率（2026-12-16「減点等がわからない」「ドリーム戦等の特典も変わる」） ----
const offFetches = (ctx) => ctx._fetches.filter((f) => f.url.includes('/api/pointrank'));
function openHtml(ctx) {
  ctx.globalThis._spOpen = true;
  return ctx._seriesPointsHtml('3');
}
function rowOf(html, no) {
  const i = html.indexOf('data-arg-id="' + no + '"');
  return html.slice(html.lastIndexOf('<tr', i), html.indexOf('</tr>', i));
}
t('事故は印で出す（決まった印だけ）。印の無い古いファイルは「事故N」。ド・選の印も出す', () => {
  const ctx = ctxWith(['3']);
  const pts = tiny(ctx, { specials: [{ date: '20261214', rno: 12, name: 'ドリーム戦' }] });
  pts.stadiums[3].racers[0].accs = ['妨', '<b>', 'F'];
  pts.stadiums[3].racers[0].sps = ['ド1', '選F', 'ド<i>', 'ド7', 5];
  pts.stadiums[3].racers[1].accs = undefined;
  ctx.globalThis._seriesPoints = pts;
  const html = ctx._seriesPointsHtml('3');
  const r1 = rowOf(html, 4001);
  assert.ok(r1.includes('<span class="vt-up">妨・F</span>') && !r1.includes('&lt;b') && !r1.includes('<b>F'), r1);
  assert.ok(r1.includes('<span class="vt-sub">ド1・選F</span>') && !r1.includes('ド7') && !r1.includes('ド<i>'), r1);
  assert.ok(rowOf(html, 4002).includes('<span class="vt-up">事故1</span>'));
  assert.ok(!rowOf(html, 4003).includes('vt-up') && !rowOf(html, 4003).includes('vt-sub">ド'));
  assert.ok(html.includes('ドリーム戦・選抜戦（印 ド・選）も通常の点で数えています。'));
  ctx.globalThis._seriesPoints = tiny(ctx);
  assert.ok(!ctx._seriesPointsHtml('3').includes('ドリーム戦・選抜戦'), 'ドリーム戦の無い節は書かない');
});

function offCtx(respond, racers) {
  const ctx = ctxWith(['3']);
  ctx.globalThis._seriesPoints = tiny(ctx, {}, racers);
  ctx.WORKER_BASE = 'https://w.example';
  stubFetch(ctx, (url) => (url.includes('/api/pointrank') ? respond(url) : new Error('x')));
  return ctx;
}
const OFF_OK = (rows) => () => ({ body: { ok: true, rows: rows, fetched_at: '2026-12-16T02:05:00Z', diag: {} } });
t('公式: 開いた時だけ取りに行き（jcd は 2 桁・今日の日付）、取得中はそう書く。届いたら「公式」の列と差', async () => {
  const ctx = offCtx(
    OFF_OK([
      { no: 4001, rate: 8.8 },
      { no: 4002, rate: 5.0 },
      { no: 9999, rate: 1 },
    ])
  );
  assert.ok(!ctx._seriesPointsHtml('3').includes('公式'));
  assert.strictEqual(offFetches(ctx).length, 0, 'たたんでいる間は取りに行かない');
  const loading = openHtml(ctx);
  assert.strictEqual(offFetches(ctx).length, 1);
  assert.strictEqual(offFetches(ctx)[0].url, 'https://w.example/api/pointrank?jcd=03&hd=' + ctx.todayStr());
  assert.ok(loading.includes('公式の得点率を取りに行っています。') && !loading.includes('<th>公式</th>'));
  await ticks(4);
  const html = openHtml(ctx);
  assert.strictEqual(offFetches(ctx).length, 1, '10 分は取り直さない');
  assert.ok(html.includes('<th>得点率</th><th>公式</th>'), html.slice(0, 400));
  assert.ok(rowOf(html, 4001).includes('<td><b>8.80</b></td><td>8.80</td>'), rowOf(html, 4001));
  assert.ok(
    rowOf(html, 4002).includes('<td><b>6.00</b></td><td>5.00 <span class="vt-up">−1.00</span></td>'),
    rowOf(html, 4002)
  );
  assert.ok(rowOf(html, 4003).includes('<td><b>−</b></td><td>−</td>'), rowOf(html, 4003));
  assert.ok(html.includes('「公式」は公式サイトの得点率です（11:05 時点）'), html.slice(-300));
  (html.match(/<tr[^>]*><td>.*?<\/tr>/g) || []).forEach((row) =>
    assert.strictEqual((row.match(/<td>/g) || []).length, 6, row)
  );
});
t('公式: 一般戦でレース場のサイトから読めた時（source: venue）は、そう書く', async () => {
  const ctx = offCtx(() => ({
    body: {
      ok: true,
      source: 'venue',
      rows: [
        { no: 4001, rate: 8.8 },
        { no: 4002, rate: 6.0 },
      ],
      fetched_at: '2026-12-16T02:05:00Z',
      diag: {},
    },
  }));
  openHtml(ctx);
  await ticks(4);
  const html = openHtml(ctx);
  assert.ok(html.includes('<th>公式</th>'));
  assert.ok(html.includes('「公式」はレース場のサイトの得点率ランキングです（11:05 時点）'), html.slice(-300));
});
t('公式が高い時は青の +。公式の値を使う条件（7 割が見つかり、その 6 割が 1.0 以内）', async () => {
  const ctx = offCtx(
    OFF_OK([
      { no: 4001, rate: 9.3 },
      { no: 4002, rate: 6.0 },
    ])
  );
  openHtml(ctx);
  await ticks(4);
  assert.ok(rowOf(openHtml(ctx), 4001).includes('<td>9.30 <span class="vt-dn">+0.50</span></td>'));
  const st = tiny(ctx).stadiums[3];
  const chk = (rows) => ctx._spOfficialCheck(st, { ok: true, rows: rows });
  assert.strictEqual(
    chk([
      { no: 4001, rate: 8.8 },
      { no: 4002, rate: 7.0 },
    ]).ok,
    true,
    '差 1.0 ちょうどは近い'
  );
  assert.strictEqual(
    chk([
      { no: 4001, rate: 8.8 },
      { no: 4002, rate: 4.99 },
    ]).reason,
    'mismatch',
    '近いのが 2 人中 1 人'
  );
  assert.strictEqual(chk([{ no: 4001, rate: 8.8 }]).reason, 'mismatch', '見つかったのが 2 人中 1 人');
  assert.strictEqual(
    chk([
      { no: 4001, rate: 8.8 },
      { no: 4002, rate: 6 },
      { no: 'x', rate: 1 },
    ]).n,
    2
  );
  assert.strictEqual(ctx._spOfficialCheck(st, { ok: true, rows: 'x' }).reason, 'error');
  assert.strictEqual(ctx._spOfficialCheck(st, { loading: true }), null);
  assert.strictEqual(ctx._spOfficialCheck(st, null), null);
  // 7 割の線: 10 人中 7 人見つかれば使う、6 人なら使わない
  const many = [];
  for (let i = 0; i < 10; i++) many.push({ no: 5000 + i, name: 'x' + i, n: 3, pts: 18, rate: 6.0, rank: i + 1 });
  const st10 = tiny(ctx, {}, many).stadiums[3];
  const rows = (k) => many.slice(0, k).map((r) => ({ no: r.no, rate: 6.0 }));
  assert.strictEqual(ctx._spOfficialCheck(st10, { ok: true, rows: rows(7) }).ok, true);
  assert.strictEqual(ctx._spOfficialCheck(st10, { ok: true, rows: rows(6) }).ok, false);
  // 6 割の線: 見つかった 10 人中 6 人が近ければ使う、5 人なら使わない
  const near = (k) => many.map((r, i) => ({ no: r.no, rate: i < k ? 6.5 : 9.0 }));
  assert.strictEqual(ctx._spOfficialCheck(st10, { ok: true, rows: near(6) }).ok, true);
  assert.strictEqual(ctx._spOfficialCheck(st10, { ok: true, rows: near(5) }).ok, false);
});
t('公式: 使えない時は列を出さず、理由を表の下に（断られた・形が違う・大きく違う・通信できない）', async () => {
  const cases = [
    [() => ({ ok: false, body: { ok: false, reason: 'blocked' } }), '公式サイトに断られています'],
    [() => ({ body: { ok: false, reason: 'no_header', diag: {} } }), '公式のページの形が想定と違いました'],
    [
      OFF_OK([
        { no: 4001, rate: 2.0 },
        { no: 4002, rate: 1.0 },
      ]),
      '自前の計算と大きく違ったので使っていません',
    ],
    [() => new Error('offline'), '取得できませんでした'],
    [
      () => ({ body: { ok: false, reason: 'venue_no_page' } }),
      'レース場のサイトの得点率のページの場所が分かっていません',
    ],
    [() => ({ body: { ok: false, reason: 'venue_http_404' } }), 'レース場のサイトから読めませんでした'],
    [() => ({ body: { ok: false, reason: 'zzz' } }), '取得できませんでした'],
    [() => ({ body: 'html' }), '取得できませんでした'],
  ];
  for (const [respond, text] of cases) {
    const ctx = offCtx(respond);
    openHtml(ctx);
    await ticks(4);
    const html = openHtml(ctx);
    assert.ok(html.includes('公式の得点率は出せていません（' + text + '）。'), text + ' / ' + html.slice(-200));
    assert.ok(!html.includes('<th>公式</th>'), text);
  }
});
t('公式: 前に読めていれば、後で失敗しても前の値を出す。10 分たてば取り直す', async () => {
  let fail = false;
  const ctx = offCtx(() =>
    fail
      ? new Error('x')
      : OFF_OK([
          { no: 4001, rate: 8.8 },
          { no: 4002, rate: 6.0 },
        ])()
  );
  const t0 = Date.now();
  assert.strictEqual(ctx._loadSeriesOfficial('3', null, t0), true);
  await ticks(4);
  assert.strictEqual(ctx._loadSeriesOfficial('3', null, t0 + 9 * 60000), false);
  fail = true;
  let called = 0;
  assert.strictEqual(
    ctx._loadSeriesOfficial(3, () => called++, t0 + 10 * 60000 + 1),
    true
  );
  await ticks(4);
  assert.strictEqual(called, 1);
  assert.ok(openHtml(ctx).includes('<th>公式</th>'), '前の値のまま');
  assert.strictEqual(ctx._seriesOfficialFor('3').last_fail, 'network');
  assert.strictEqual(ctx._loadSeriesOfficial('25', null, t0), false, '場の番号の外');
  assert.strictEqual(ctx._seriesOfficialFor('3', '19990101'), null, '別の日の値は使わない');
});
t('開閉: 開いた時に書き直して公式を取りに行き、ボタンにいたらそこに戻す', () => {
  const ctx = offCtx(() => new Error('x'));
  ctx.openStadium('3');
  let focused = 0;
  ctx.document.getElementById('spHead');
  ctx._els.spHead.focus = () => focused++;
  ctx.document.activeElement = ctx._els.spHead;
  ctx._els.spHead.id = 'spHead';
  ctx.ACTION_HANDLERS.spToggle(ctx._els.spHead);
  assert.strictEqual(offFetches(ctx).length, 1);
  assert.ok(ctx._els.racesTitle.innerHTML.includes('公式の得点率を取りに行っています。'));
  assert.strictEqual(focused, 1);
  ctx.ACTION_HANDLERS.spToggle(ctx._els.spHead);
  assert.strictEqual(offFetches(ctx).length, 1, 'たたむ時は取りに行かない');
});

// ---- 見出し・開閉 ----
t('見出し: 場の特徴の後ろに出る。データが無ければ見出しは従来どおり', () => {
  const ctx = ctxWith(['3']);
  ctx.openStadium('3');
  assert.strictEqual(ctx._els.racesTitle.innerHTML, '江戸川 <span class="rh-grade grade-general">一般</span>');
  const ctx2 = ctxWith(['3'], real);
  ctx2.openStadium('3');
  const h = ctx2._els.racesTitle.innerHTML;
  assert.ok(h.startsWith('江戸川 <span class="rh-grade grade-general">一般</span><div class="vt">'), h.slice(0, 120));
});
t('開閉: 押すとその場で開き、見出しを書き直しても開いたまま。名前の欄は openRacer', () => {
  const ctx = ctxWith(['3'], real);
  ctx.openStadium('3');
  assert.strictEqual(typeof ctx.ACTION_HANDLERS.spToggle, 'function', 'data-action="spToggle" の受け口');
  ctx.ACTION_HANDLERS.spToggle(ctx._els.spHead);
  assert.strictEqual(ctx._els.spBody.hidden, false);
  assert.strictEqual(ctx._els.spHead.getAttribute('aria-expanded'), 'true');
  assert.strictEqual(ctx._els.spMore.textContent, '閉じる ▴');
  ctx.openStadium('3');
  const h = ctx._els.racesTitle.innerHTML;
  assert.ok(h.includes('aria-expanded="true"') && !h.includes('の得点率" hidden'), '開いたまま');
  assert.ok(h.includes('data-action="openRacer" data-arg-id="4677"'));
  assert.strictEqual(typeof ctx.ACTION_HANDLERS.openRacer, 'function');
  ctx._spToggle();
  assert.strictEqual(ctx._els.spBody.hidden, true);
  assert.strictEqual(ctx._els.spMore.textContent, 'くわしく ▾');
});
t('使っている class は index.html に定義がある', () => {
  const ctx = ctxWith(['3'], real);
  const html = ctx._seriesPointsHtml('3');
  const used = new Set();
  (html.match(/class="([^"]+)"/g) || []).forEach((m) =>
    m
      .slice(7, -1)
      .split(' ')
      .forEach((c) => used.add(c))
  );
  used.forEach((c) => assert.ok(new RegExp('\\.' + c + '[{,\\[ :]').test(INDEX_HTML), 'class ' + c + ' の定義が無い'));
  assert.ok(used.has('sp-cut') && used.has('sp-t') && used.has('racer-link'), Array.from(used).join(' '));
});
t('部品は「必要な時だけ読む分」にあり、起動時に読む分には入っていない。表示の部品は通信しない', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, 'assets', f), 'utf8');
  const detail = read('app-rest-detail.min.js');
  const rest = read('app-rest.min.js');
  const critical = read('app-critical.min.js');
  assert.ok(detail.includes('spToggle') && detail.includes('data/racedata/points.json'));
  [rest, critical].forEach((s, i) => {
    assert.ok(!s.includes('data/racedata/points.json') && !s.includes('spToggle'), i === 0 ? 'rest' : 'critical');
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
  assert.ok(/\bfetch\(SP_URL/.test(dis) && !/innerHTML/.test(dis));
});

runAll();
