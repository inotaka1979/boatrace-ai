/**
 * 場の特徴の表示（2026-11-29）
 *
 * 利用者の依頼「各場の特徴の詳細を調べれますか？インが強いとかどんな風が吹くとアウトが強くなるとか」。
 *   - data/db/venue_traits.json（scripts/build_venue_traits.py が作る実物）を、レース一覧の見出しの下に出す
 *   - たたんだ 1〜2 行（インの強さ・1 コース 1 着率と順位・風の吹きやすさ）と、開いた時の表
 *   - 取得は 1 回だけ。取れない時は 5 分あける。届いたら、開いている場の見出しを書き直す
 *   - 表示の部品は「必要な時だけ読む分」(app-rest-detail)。読み込み前に場を開いても、届いてから出る
 *   - 外から来る JSON なので、数値でない値・知らないキー・文字列の細工を画面に出さない
 *   - 開閉の状態は、見出しの書き直し（定期更新）と場の切替をまたいで保つ
 *
 * 実物のデータは月に 1 回作り直されるので、期待値はファイルから読む（数字を書き写さない）。
 *
 * 2026-12-04: 「1 コースが負けた時」の欄（lose1。利用者の依頼「朝調べた情報も場ごとにして場の特徴に追加して」）。
 *   リポジトリの data/db/venue_traits.json には、マージの後の作り直しまで lose1 が無い。新しい集計で作った実物は
 *   tests/fixtures/venue_traits_lose1.json（集計側のテスト test_build_venue_traits.py も同じファイルを使う）。
 *
 *   node scripts/tests/test_venue_traits.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
const GOLDEN = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'golden', 'race_honmei.json'), 'utf8'));
const REAL_TEXT = fs.readFileSync(path.join(ROOT, 'data', 'db', 'venue_traits.json'), 'utf8');
const REAL = JSON.parse(REAL_TEXT);
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const real = () => JSON.parse(REAL_TEXT);
const L1_TEXT = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'venue_traits_lose1.json'), 'utf8');
const L1 = JSON.parse(L1_TEXT);
const l1 = () => JSON.parse(L1_TEXT);
// 「1 コースが負けた時」の欄の艇番の印の数（勝つコースの表 5 + 勝ち方の行ごとに、勝ったコース 1 + 2 着 1〜2）
const loseBadges = (v) => (v.lose1 ? 5 + v.lose1.pat.reduce((a, p) => a + 1 + p.s.length, 0) : 0);

// 2026-12-24: 見出しの右の「場のサイト ↗」（中身は test_venue_site.mjs で見る）を除いた見出し
const noSite = (h) => h.replace(/<a class="rh-site"[^>]*>[^<]*<\/a>/, '');
let pass = 0,
  fail = 0;
const queue = [];
function t(name, fn) {
  queue.push({ name, fn });
}
function section(title) {
  queue.push({ title });
}
async function runAll() {
  for (const q of queue) {
    if (q.title) {
      console.log(q.title);
      continue;
    }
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
      toggle: (c, on) => (on === undefined ? (cls.has(c) ? cls.delete(c) : cls.add(c)) : on ? cls.add(c) : cls.delete(c)),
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

function makeRow(ctx, sid, rno, extra) {
  const today = ctx.todayStr();
  const iso = today.slice(0, 4) + '-' + today.slice(4, 6) + '-' + today.slice(6, 8);
  return Object.assign(
    {},
    GOLDEN.program,
    {
      race_stadium_number: sid,
      race_number: rno,
      race_date: iso,
      race_closed_at: iso + ' 23:' + String(10 + rno).padStart(2, '0') + ':00',
      race_grade_number: 5,
      race_title: '',
    },
    extra || {},
  );
}

// sids: 今日開催している場。data: 読み込み済みにするデータ（undefined なら未取得）
function ctxWith(sids, data) {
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
  const els = {};
  ctx.document.getElementById = (id) => els[id] || (els[id] = fakeEl(id));
  // showPage は .page を全部たたんでから、開くページに active を付ける
  const PAGES = ['pageTop', 'pageRaces', 'pageDetail', 'pageStats', 'pageDaily', 'pageBacktest', 'pageSettings', 'pageRacer'];
  ctx.document.querySelectorAll = (sel) => (sel === '.page' ? PAGES.map((id) => ctx.document.getElementById(id)) : []);
  ctx.window.scrollTo = () => {};
  ctx._els = els;
  ctx._fetches = [];
  ctx.fetch = (url, opts) => {
    ctx._fetches.push({ url, opts });
    return Promise.reject(new Error('no network'));
  };
  if (data !== undefined) ctx.globalThis._venueTraits = data;
  // 得点率（Worker から取る公式の値）は scripts/tests/test_series_points.js で見る。ここでは出さない
  ctx._seriesPointsHtml = () => '';
  return ctx;
}

// fetch を「この応答を返す」に差し替える。応答は { ok, body }（body は JSON にする値）か、reject させる Error
function stubFetch(ctx, responder) {
  ctx.fetch = (url, opts) => {
    ctx._fetches.push({ url, opts });
    const r = responder(url);
    if (r instanceof Error) return Promise.reject(r);
    return Promise.resolve({ ok: r.ok !== false, status: r.ok === false ? 404 : 200, json: () => Promise.resolve(r.body) });
  };
}

const fix1 = (x) => x.toFixed(1);
const signed = (x) => {
  const r = Math.round(x * 10) / 10;
  return r === 0 ? '±0.0' : (r > 0 ? '+' : '−') + Math.abs(r).toFixed(1);
};
const DIR_JA = { tail: '追い風', head: '向かい風', right: '右横風', left: '左横風' };
const label = (key) => DIR_JA[key.replace(/(34|5)$/, '')] + ' ' + (key.endsWith('34') ? '3〜4m' : '5m以上');

// 小さな作り物のデータ（しきい値を確かめる用）
function tiny(over) {
  const nat = {
    n: 1000,
    win: [55, 13.5, 12.8, 10.6, 6.1, 2],
    top2: [72, 38, 35, 27, 19, 8],
    top3: [81, 57, 54, 48, 37, 22],
    kimarite: [52.5, 12.5, 15.6, 11.9, 6.6, 0.9],
    man: 16.8,
    wakunari: 81,
    season: [55.5, 54.1, 55.5, 55.2],
    wind: {
      share3: 50,
      share5: 15,
      dirs: [40, 40, 8, 12],
      season3: [55, 53, 44, 50],
      calm_n: 500,
      calm_c1: 57.3,
      eff: {
        tail34: { n: 200, c: [-3.7, 1.5, 1.1, 1.1] },
        tail5: { n: 100, c: [-6.6, 2.6, 1.8, 2.2] },
        head34: { n: 200, c: [-3.3, -1.2, 1.2, 3.3] },
        head5: { n: 100, c: [-7, -0.4, 2.4, 5] },
        right34: { n: 50, c: [-3, 0.2, 0.3, 2.5] },
        right5: { n: 20, c: [-6.4, 2, 1.6, 2.8] },
        left34: { n: 80, c: [1.6, -1.5, -1.2, 1.1] },
        left5: { n: 20, c: [0.04, -1.4, 0, 1.36] },
      },
    },
  };
  const venue = Object.assign(
    {
      name: 'テスト',
      n: 7000,
      win: [51, 12.4, 13.2, 12.9, 8.1, 2.4],
      top2: [69.6, 36.6, 34.7, 27.6, 22.4, 9.1],
      top3: [78.9, 54.5, 54.7, 47.5, 41.9, 22.5],
      kimarite: [48.8, 11.5, 18.8, 14.3, 5.7, 0.9],
      man: 18.7,
      wakunari: 74.4,
      season: [50.8, 50.9, 50.4, 52],
      rank: 20,
      water: '淡水',
      tide: false,
      wind: {
        share3: 41.3,
        share5: 14.6,
        dirs: [24, 4.6, 22.6, 48.8],
        season3: [51.3, 43.8, 23.5, 44.9],
        calm_n: 4021,
        calm_c1: 53.6,
        eff: { tail34: { n: 315, c1: -4.4 }, left34: { n: 1233, c1: 1.7 }, head5: { n: 90, c1: -9.3 } },
      },
    },
    over || {},
  );
  return { version: 1, period: { from: '2023-12-01', to: '2026-11-28', days: 1094, races: 164471 }, national: nat, venues: { 1: venue } };
}

// ───────────────────────── 取得 ─────────────────────────
section('[取得（discovery）]');
t('実物のファイルは使える形 / 形の違うものは使わない', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx._venueTraitsOk(real()), true);
  assert.strictEqual(ctx._venueTraitsOk(tiny()), true);
  const noNat = real();
  delete noNat.national;
  const noVenue = real();
  noVenue.venues = {};
  const shortWin = tiny();
  shortWin.venues[1].win = [51, 12];
  const natShort = tiny();
  natShort.national.win = [55];
  const arr = tiny();
  arr.venues = [null, arr.venues[1]]; // 配列（[1] に場の中身）。場の欄は「番号 → 中身」の object だけを受ける
  [null, undefined, [], 'x', 5, {}, { venues: {} }, noNat, noVenue, shortWin, natShort, arr].forEach((bad, i) =>
    assert.strictEqual(ctx._venueTraitsOk(bad), false, 'case ' + i),
  );
});
t('1 回だけ取りに行き、届いたら知らせる（data/db/venue_traits.json・no-cache）', async () => {
  const ctx = ctxWith([]);
  stubFetch(ctx, () => ({ body: real() }));
  let told = 0;
  assert.strictEqual(ctx._loadVenueTraits(() => told++), true);
  assert.strictEqual(ctx._loadVenueTraits(() => told++), false, '取得中は重ねない');
  await tick();
  await tick();
  assert.strictEqual(ctx._fetches.length, 1);
  assert.strictEqual(ctx._fetches[0].url, 'data/db/venue_traits.json');
  assert.strictEqual(ctx._fetches[0].opts.cache, 'no-cache');
  assert.strictEqual(told, 1);
  assert.strictEqual(ctx.globalThis._venueTraits.venues['1'].name, '桐生');
  assert.strictEqual(ctx._loadVenueTraits(() => told++), false, '取れた後は取り直さない');
  await tick();
  assert.strictEqual(ctx._fetches.length, 1);
  assert.strictEqual(told, 1);
});
t('取れなかった時は 5 分あける（時刻は引数）/ その後は取り直す', async () => {
  // 404（本文なし）/ 404 だが本文は JSON として読める / 通信の失敗 / 形の違う JSON
  const cases = [() => ({ ok: false, body: null }), () => ({ ok: false, body: real() }), () => new Error('offline'), () => ({ body: { venues: {} } })];
  for (const responder of cases) {
    const ctx = ctxWith([]);
    let mode = responder;
    stubFetch(ctx, (u) => mode(u));
    const T0 = 1800000000000;
    let told = 0;
    assert.strictEqual(ctx._loadVenueTraits(() => told++, T0), true);
    await tick();
    await tick();
    assert.strictEqual(ctx.globalThis._venueTraits, undefined);
    assert.strictEqual(told, 0);
    assert.strictEqual(ctx._loadVenueTraits(() => told++, T0 + 299999), false, '5 分たつまで取りに行かない');
    assert.strictEqual(ctx._fetches.length, 1);
    mode = () => ({ body: real() });
    assert.strictEqual(ctx._loadVenueTraits(() => told++, T0 + 300000), true);
    await tick();
    await tick();
    assert.strictEqual(ctx._fetches.length, 2);
    assert.strictEqual(told, 1);
    assert.ok(ctx.globalThis._venueTraits);
  }
});
t('知らせた先が例外を出しても、取れたデータは残る（取得の失敗にしない）', async () => {
  const ctx = ctxWith([]);
  stubFetch(ctx, () => ({ body: real() }));
  ctx._loadVenueTraits(() => {
    throw new Error('render failed');
  }, 1000);
  await tick();
  await tick();
  assert.ok(ctx.globalThis._venueTraits);
  assert.strictEqual(ctx._loadVenueTraits(() => {}, 1001), false);
  assert.strictEqual(ctx._fetches.length, 1);
});
t('fetch の無い環境では何もしない', () => {
  const ctx = ctxWith([]);
  ctx.fetch = undefined;
  assert.strictEqual(ctx._loadVenueTraits(() => {}), false);
});

// ───────────────────────── たたんだ行 ─────────────────────────
section('[たたんだ行]');
t('インの強さの言葉（全国との差。境目は 0.1 単位に丸めてから）', () => {
  const ctx = makeCtx();
  const f = ctx._vtInLabel;
  assert.strictEqual(f(7.3), 'インが強い');
  assert.strictEqual(f(4), 'インが強い');
  assert.strictEqual(f(3.96), 'インが強い');
  assert.strictEqual(f(3.9), 'インやや強い');
  assert.strictEqual(f(1.5), 'インやや強い');
  assert.strictEqual(f(1.44), 'インは全国並み');
  assert.strictEqual(f(0), 'インは全国並み');
  assert.strictEqual(f(-1.4), 'インは全国並み');
  assert.strictEqual(f(-1.5), 'インやや弱い');
  assert.strictEqual(f(53.5 - 55.0), 'インやや弱い', '浮動小数の誤差で境目がずれない');
  assert.strictEqual(f(-3.9), 'インやや弱い');
  assert.strictEqual(f(51.0 - 55.0), 'インが弱い');
  assert.strictEqual(f(-12.4), 'インが弱い');
});
t('1 コース 1 着率・順位・風の吹きやすさ', () => {
  const ctx = makeCtx();
  const d = tiny();
  assert.strictEqual(
    ctx._vtLead(d.venues[1], d.national),
    '<b>インが弱い</b>（1コース1着率 51.0%・24場中20位）・3m以上の風 41%',
  );
  const lead = (wind, extra) => ctx._vtLead(Object.assign({}, d.venues[1], { wind }, extra || {}), d.national);
  assert.ok(lead({ share3: 60 }).endsWith('・風の強い日が多い（3m以上 60%）'));
  assert.ok(lead({ share3: 59.9 }).endsWith('・3m以上の風 60%'));
  assert.ok(lead({ share3: 35 }).endsWith('・風の弱い日が多い（3m以上 35%）'));
  assert.ok(lead({ share3: 35.1 }).endsWith('・3m以上の風 35%'));
  assert.ok(lead(undefined).endsWith('24場中20位）'), '風の欄が無ければ風は書かない');
  assert.ok(lead({ share3: '60' }).endsWith('24場中20位）'), '数値でない値は使わない');
  assert.ok(!lead({ share3: 50 }, { rank: 0 }).includes('場中'), '順位が範囲外なら書かない');
  assert.ok(!lead({ share3: 50 }, { rank: '3' }).includes('場中'));
  assert.ok(!lead({ share3: 50 }, { rank: 25 }).includes('場中'));
});
t('実物の 24 場: たたんだ行に、その場の 1 着率と順位が出る', () => {
  const ctx = ctxWith([], real());
  for (let sid = 1; sid <= 24; sid++) {
    const v = REAL.venues[sid];
    const html = ctx._venueTraitsHtml(sid);
    assert.ok(html.startsWith('<div class="vt"><button type="button" class="vt-head" id="vtHead" data-action="vtToggle"'), sid + ': ' + html.slice(0, 90));
    assert.ok(html.includes('（1コース1着率 ' + fix1(v.win[0]) + '%・24場中' + v.rank + '位）'), sid + ' lead');
    assert.ok(html.includes('<b>' + ctx._vtInLabel(v.win[0] - REAL.national.win[0]) + '</b>'), sid + ' label');
    assert.ok(html.includes(Math.round(v.wind.share3) + '%'), sid + ' wind');
  }
  // いちばんインの強い場・弱い場で、言葉が逆になっている
  const top = Object.keys(REAL.venues).find((s) => REAL.venues[s].rank === 1);
  const last = Object.keys(REAL.venues).find((s) => REAL.venues[s].rank === 24);
  assert.ok(ctx._venueTraitsHtml(top).includes('インが強い'), 'rank 1');
  assert.ok(ctx._venueTraitsHtml(last).includes('インが弱い'), 'rank 24');
});

// ───────────────────────── 開いた中身 ─────────────────────────
section('[くわしく（開いた中身）]');
t('実物の 24 場: 数字の抜け・化けが無い / 表がそろっている', () => {
  const ctx = ctxWith([], real());
  for (let sid = 1; sid <= 24; sid++) {
    const v = REAL.venues[sid];
    const html = ctx._venueTraitsHtml(String(sid));
    ['NaN', 'undefined', 'null', 'Infinity', '[object'].forEach((bad) => assert.ok(!html.includes(bad), sid + ' has ' + bad));
    // コース別: 6 コースの 1 着率が、その順に並ぶ
    const row = '<tr><th>1着率</th>' + v.win.map((x) => '<td(?: class="vt-(?:up|dn)")?>' + fix1(x).replace('.', '\\.') + '</td>').join('') + '</tr>';
    assert.ok(new RegExp(row).test(html), sid + ' 1着率の行');
    assert.ok(html.includes('<tr class="vt-nat"><th>全国</th>' + REAL.national.win.map((x) => '<td>' + fix1(x) + '</td>').join('') + '</tr>'), sid + ' 全国の行');
    assert.ok(html.includes('<tr><th>2連対率</th>' + v.top2.map((x) => '<td>' + fix1(x) + '</td>').join('') + '</tr>'), sid);
    assert.ok(html.includes('<tr><th>3連対率</th>' + v.top3.map((x) => '<td>' + fix1(x) + '</td>').join('') + '</tr>'), sid);
    assert.strictEqual((html.match(/class="boat-badge"/g) || []).length, 6 + 3 + loseBadges(v), sid + ' 艇番の印（コース別 6 + 全国の風の表 3 + 1 コースが負けた時）');
    // 決まり手は先頭の 4 つ（逃げ・差し・まくり・まくり差し）
    v.kimarite.slice(0, 4).forEach((x) => assert.ok(html.includes('>' + fix1(x) + '</td>'), sid + ' 決まり手 ' + x));
    assert.ok(html.includes('万舟率 <b>' + fix1(v.man) + '%</b>（全国 ' + fix1(REAL.national.man) + '%）'), sid);
    assert.ok(html.includes('枠なり率 <b>' + fix1(v.wakunari) + '%</b>（全国 ' + fix1(REAL.national.wakunari) + '%）'), sid);
    // 風: 弱い風の行 + その場の区分の数だけ
    const keys = Object.keys(v.wind.eff);
    const venueTable = html.split('風ごとの1コース1着率（この場・推定）')[1].split('</table>')[0];
    assert.strictEqual((venueTable.match(/<tr>/g) || []).length, 2 + keys.length, sid + ' 風の行数');
    assert.ok(venueTable.includes('<th>弱い風（0〜2m）</th><td>' + v.wind.calm_n.toLocaleString('ja-JP') + '</td><td>' + fix1(v.wind.calm_c1) + '%</td>'), sid);
    keys.forEach((k) => {
      const e = v.wind.eff[k];
      assert.ok(venueTable.includes('<th>' + label(k) + '</th><td>' + e.n.toLocaleString('ja-JP') + '</td><td>' + fix1(v.wind.calm_c1 + e.c1) + '%</td>'), sid + ' ' + k);
      assert.ok(venueTable.includes('>' + signed(e.c1) + '</td><td class="vt-natc">' + signed(REAL.national.wind.eff[k].c[0]) + '</td></tr>'), sid + ' ' + k + ' の差と全国');
    });
    assert.ok(html.includes('水面: ' + v.water + (v.tide ? '・干満差あり' : '・干満差なし')), sid + ' 水面');
    assert.ok(html.includes('集計: ' + REAL.period.from.replace(/-/g, '/') + '〜' + REAL.period.to.replace(/-/g, '/') + '（' + v.n.toLocaleString('ja-JP') + 'レース）'), sid);
    assert.ok(html.length < (v.lose1 ? 16000 : 12000), sid + ' size ' + html.length);
  }
});
t('風の行はレースの多い順 / 1 着率 = 弱い風の時 + 差', () => {
  const ctx = makeCtx();
  const d = tiny();
  const rows = ctx._vtWindRows(d.venues[1]);
  assert.deepStrictEqual(
    Array.from(rows, (r) => [r.key, r.label, r.n, r.pp]),
    [
      ['left34', '左横風 3〜4m', 1233, 1.7],
      ['tail34', '追い風 3〜4m', 315, -4.4],
      ['head5', '向かい風 5m以上', 90, -9.3],
    ],
  );
  assert.ok(Math.abs(rows[1].rate - 49.2) < 1e-9);
  // 実物でも多い順
  for (let sid = 1; sid <= 24; sid++) {
    const ns = Array.from(ctx._vtWindRows(REAL.venues[sid]), (r) => r.n);
    assert.deepStrictEqual(ns, ns.slice().sort((a, b) => b - a), 'sid ' + sid);
    assert.strictEqual(ns.length, Object.keys(REAL.venues[sid].wind.eff).length);
  }
});
t('知らない区分・数値でない値・0 以下の行は出さない', () => {
  const ctx = makeCtx();
  const v = tiny().venues[1];
  v.wind.eff = {
    tail34: { n: 315, c1: -4.4 },
    x: { n: 999, c1: -1 },
    tail7: { n: 999, c1: -1 },
    'head5<b>': { n: 999, c1: -1 },
    head34: { n: '200', c1: -3 },
    head5: { n: 200, c1: '-3' },
    right34: { n: 0, c1: -3 },
    right5: null,
    left34: { n: 50, c1: NaN },
    left5: { n: 50, c1: Infinity },
  };
  assert.deepStrictEqual(Array.from(ctx._vtWindRows(v), (r) => r.key), ['tail34']);
  assert.strictEqual(ctx._vtWindRows(Object.assign({}, v, { wind: Object.assign({}, v.wind, { calm_c1: '53' }) })).length, 0);
  assert.strictEqual(ctx._vtWindRows({}).length, 0);
  assert.strictEqual(ctx._vtWindRows(null).length, 0);
});
t('全国の傾向の表: 8 行が決まった順 / 符号つき / 増減の色', () => {
  const ctx = ctxWith([], tiny());
  const html = ctx._venueTraitsHtml(1);
  const table = html.split('全国の傾向（弱い風の時と比べた1着率の変化・ポイント）')[1].split('</table>')[0];
  const labels = (table.match(/<tr><th>[^<]+<\/th>/g) || []).map((s) => s.replace(/<[^>]+>/g, '')).slice(1); // 先頭は見出しの行
  assert.deepStrictEqual(labels, ['追い風 3〜4m', '追い風 5m以上', '向かい風 3〜4m', '向かい風 5m以上', '右横風 3〜4m', '右横風 5m以上', '左横風 3〜4m', '左横風 5m以上']);
  assert.ok(table.includes('<tr><th>向かい風 5m以上</th><td class="vt-dn">−7.0</td><td>−0.4</td><td class="vt-up">+2.4</td><td class="vt-up">+5.0</td></tr>'), table);
  assert.ok(table.includes('<tr><th>左横風 5m以上</th><td>±0.0</td><td class="vt-dn">−1.4</td><td>±0.0</td><td class="vt-up">+1.4</td></tr>'), '0.04 → ±0.0 / 1.36 → +1.4');
  assert.ok(table.includes('<th>4〜6</th>'));
  // 実物でも 8 行
  const ctx2 = ctxWith([], real());
  const t2 = ctx2._venueTraitsHtml(1).split('全国の傾向（弱い風の時と比べた1着率の変化・ポイント）')[1].split('</table>')[0];
  assert.strictEqual((t2.match(/<tr><th>/g) || []).length, 1 + 8);
});
t('場の風の表: 差の色（±1 ポイント以上）と、全国の列', () => {
  const ctx = ctxWith([], tiny());
  const table = ctx._venueTraitsHtml(1).split('風ごとの1コース1着率（この場・推定）')[1].split('</table>')[0];
  assert.ok(table.includes('<tr><th>風</th><th>レース</th><th>1着率</th><th>差</th><th>全国</th></tr>'));
  assert.ok(table.includes('<tr><th>弱い風（0〜2m）</th><td>4,021</td><td>53.6%</td><td>—</td><td>—</td></tr>'));
  assert.ok(table.includes('<tr><th>左横風 3〜4m</th><td>1,233</td><td>55.3%</td><td class="vt-up">+1.7</td><td class="vt-natc">+1.6</td></tr>'), table);
  assert.ok(table.includes('<tr><th>追い風 3〜4m</th><td>315</td><td>49.2%</td><td class="vt-dn">−4.4</td><td class="vt-natc">−3.7</td></tr>'));
  assert.ok(table.includes('<tr><th>向かい風 5m以上</th><td>90</td><td>44.3%</td><td class="vt-dn">−9.3</td><td class="vt-natc">−7.0</td></tr>'), table);
});
t('コース別の色: 全国より 2 ポイント以上 高い / 低い', () => {
  const ctx = ctxWith([], tiny());
  const html = ctx._venueTraitsHtml(1);
  // 51.0 (全国 55.0) = 低い / 12.9 (10.6) = 高い / 8.1 (6.1) = ちょうど 2 = 高い / 13.2 (12.8) = 色なし
  assert.ok(html.includes('<tr><th>1着率</th><td class="vt-dn">51.0</td><td>12.4</td><td>13.2</td><td class="vt-up">12.9</td><td class="vt-up">8.1</td><td>2.4</td></tr>'), html.slice(0, 900));
  assert.ok(html.includes('<tr><th>この場</th><td class="vt-dn">48.8</td><td>11.5</td><td class="vt-up">18.8</td><td class="vt-up">14.3</td></tr>'), '決まり手');
  const d = tiny();
  d.venues[1].win = [53, 15.5, 12.8, 10.6, 7.3, 0.8];
  d.national.win = [55, 13.5, 12.8, 10.6, 5.3, 2.8];
  assert.ok(0.8 - 2.8 > -2, '前提: 0.8 − 2.8 は、そのまま引くと −2 に届かない（−1.9999999999999998）');
  const h2 = ctxWith([], d)._venueTraitsHtml(1);
  assert.ok(h2.includes('<tr><th>1着率</th><td class="vt-dn">53.0</td><td class="vt-up">15.5</td><td>12.8</td><td>10.6</td><td class="vt-up">7.3</td><td class="vt-dn">0.8</td></tr>'), h2.slice(300, 800));
});
t('吹く時の向きは多い順・1% 未満は書かない / 季節ごとの 3m 以上', () => {
  const ctx = ctxWith([], tiny({ wind: Object.assign({}, tiny().venues[1].wind, { dirs: [66.4, 33.2, 0.4, 0] }) }));
  const html = ctx._venueTraitsHtml(1);
  assert.ok(html.includes('3m以上の風が吹くレース <b>41%</b>（5m以上 15%）。吹く時の向き: 追い風 66%・向かい風 33%</div>'), html.split('<div class="vt-h">風</div>')[1].slice(0, 200));
  assert.ok(html.includes('<div class="vt-sub">季節ごとの「3m以上」: 春 51%・夏 44%・秋 24%・冬 45%</div>'));
  const ctx2 = ctxWith([], tiny());
  assert.ok(ctx2._venueTraitsHtml(1).includes('吹く時の向き: 左横風 49%・追い風 24%・右横風 23%・向かい風 5%'));
  // 季節の値が 1 つでも欠けていたら、その行は出さない（3 つだけ並べると、どの季節が無いのか分からない）
  const d3 = tiny();
  d3.venues[1].wind.season3 = [51.3, null, 23.5, 44.9];
  const h3 = ctxWith([], d3)._venueTraitsHtml(1);
  assert.ok(!h3.includes('季節ごとの「3m以上」') && h3.includes('吹く時の向き'), h3.split('<div class="vt-h">風</div>')[1].slice(0, 300));
});
// ───────────────────────── 1 コースが負けた時（2026-12-04） ─────────────────────────
// tiny() に、1 コースが負けた時の欄を足す（場 1 と全国）
function withLose1(d) {
  d.venues[1].lose1 = {
    n: 3430,
    win: [27.0, 31.0, 24.3, 13.2, 4.5],
    c1: [33.1, 19.4],
    pat: [
      { c: 2, k: 2, n: 600, p: 17.2, s: [[1, 58.3], [3, 16.0]] },
      { c: 3, k: 3, n: 500, p: 14.4, s: [[4, 29.6], [1, 27.9]] },
      { c: 4, k: 3, n: 420, p: 12.1, s: [[5, 33.5]] },
    ],
    tri: [['2-1-3', 4.2], ['3-1-4', 3.9], ['2-1-4', 3.8]],
    pay: [1610, 5420],
  };
  d.national.lose1 = {
    n: 450,
    win: [30.1, 28.4, 23.6, 13.6, 4.3],
    c1: [38.8, 19.8],
    pat: [{ c: 2, k: 2, n: 85, p: 18.8, s: [[1, 61.5], [3, 15.3]] }],
    tri: [['2-1-3', 4.9]],
    pay: [1470, 5820],
  };
  return d;
}
t('1 コースが負けた時: 勝つコース（全国と 2 ポイント以上の差に色）・1 コースの艇の着・多い勝ち方と 2 着・3 連単・配当', () => {
  const ctx = ctxWith([], withLose1(tiny()));
  const b = (n) => ctx.boatBadge(n);
  const html = ctx._venueTraitsHtml(1);
  const sec = html.split('<div class="vt-h">1コースが負けた時')[1].split('<div class="vt-h">季節ごとの')[0];
  assert.ok(sec.startsWith('（全レースの 49%）</div>'), sec.slice(0, 60));       // 100 − 51.0
  assert.ok(sec.includes('<div class="vt-h2">勝つコース（%）</div><div class="vt-scroll"><table class="vt-t"><tr><th></th><th>' + [2, 3, 4, 5, 6].map(b).join('</th><th>') + '</th></tr>'));
  // 27.0 (全国 30.1) = 低い / 31.0 (28.4) = 高い / 24.3 (23.6) = 色なし
  assert.ok(sec.includes('<tr><th>この場</th><td class="vt-dn">27.0</td><td class="vt-up">31.0</td><td>24.3</td><td>13.2</td><td>4.5</td></tr>'), sec);
  assert.ok(sec.includes('<tr class="vt-nat"><th>全国</th><td>30.1</td><td>28.4</td><td>23.6</td><td>13.6</td><td>4.3</td></tr>'));
  assert.ok(sec.includes('<div>1コースの艇は 2着 <b>33.1%</b>・3着 <b>19.4%</b>（全国 38.8%・19.8%）</div>'));
  assert.ok(sec.includes('<div class="vt-h2">多い勝ち方と、その時の2着</div><div class="vt-scroll"><table class="vt-t"><tr><th>勝ち方</th><th>割合</th><th>2着に多い</th></tr>'));
  assert.ok(sec.includes('<tr><th>' + b(2) + ' 差し</th><td>17.2%</td><td>' + b(1) + ' 58%・' + b(3) + ' 16%</td></tr>'), sec);
  assert.ok(sec.includes('<tr><th>' + b(3) + ' まくり</th><td>14.4%</td><td>' + b(4) + ' 30%・' + b(1) + ' 28%</td></tr>'));
  assert.ok(sec.includes('<tr><th>' + b(4) + ' まくり</th><td>12.1%</td><td>' + b(5) + ' 34%</td></tr>'));
  assert.ok(sec.includes('<div>多い3連単: <b>2-1-3</b> 4.2%・<b>3-1-4</b> 3.9%・<b>2-1-4</b> 3.8%</div>'));
  assert.ok(sec.includes('<div>3連単の配当（中央値）: 1コースが勝つと <b>1,610円</b>・負けると <b>5,420円</b></div>'));
  assert.ok(sec.includes('<div class="vt-note">コースは実際の進入で数えています（艇番ではありません）。'));
  // 並び: 決まり手 → 1 コースが負けた時 → 季節
  assert.ok(html.indexOf('決まり手（%）') < html.indexOf('1コースが負けた時') && html.indexOf('1コースが負けた時') < html.indexOf('季節ごとの1コース1着率'));
  assert.strictEqual(ctx._vtLoseHtml(withLose1(tiny()).venues[1], withLose1(tiny()).national), sec.replace(/^/, '<div class="vt-h">1コースが負けた時'));
});
t('1 コースが負けた時: 欄の無いデータ（作り直し前のファイル）では出さない / 全国の欄が無くても、この場の分は出す', () => {
  const html = ctxWith([], tiny())._venueTraitsHtml(1);
  assert.ok(!html.includes('1コースが負けた時') && html.includes('決まり手') && html.includes('季節ごとの1コース1着率'));
  const d = withLose1(tiny());
  delete d.national.lose1;
  const h2 = ctxWith([], d)._venueTraitsHtml(1);
  assert.ok(h2.includes('<tr><th>この場</th><td>27.0</td><td>31.0</td>'), '全国が無ければ色を付けない');
  assert.ok(!h2.includes('<tr class="vt-nat"><th>全国</th><td>30.1</td>'));
  assert.ok(h2.includes('<div>1コースの艇は 2着 <b>33.1%</b>・3着 <b>19.4%</b></div>'));
  // リポジトリの実物: 欄が無い間は出さない・ある時は 24 場とも出す
  const ctx = ctxWith([], real());
  for (let sid = 1; sid <= 24; sid++) assert.strictEqual(ctx._venueTraitsHtml(sid).includes('1コースが負けた時'), !!REAL.venues[sid].lose1, 'sid ' + sid);
});
t('1 コースが負けた時: 形の違う値・数値でない値・文字列の細工は出さない', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const d = withLose1(tiny());
  const L = d.venues[1].lose1;
  L.c1 = [33.1, '19.4'];
  L.pat = [
    { c: 1, k: 1, n: 999, p: 50, s: [[2, 50]] },                    // 1 コースの勝ち（負けた時の欄に出さない）
    { c: 7, k: 2, n: 999, p: 50, s: [[1, 50]] },                    // コースが範囲外
    { c: 2.5, k: 2, n: 999, p: 50, s: [[1, 50]] },
    { c: 2, k: 7, n: 999, p: 50, s: [[1, 50]] },                    // 決まり手が範囲外
    { c: 2, k: 2, n: 999, p: '50', s: [[1, 50]] },                  // 割合が文字列
    { c: 2, k: evil, n: 999, p: 50, s: [[1, 50]] },
    null,
    evil,
    { c: 3, k: 4, n: 300, p: 9.9, s: [[3, 40], [7, 30], [1, '20'], evil, [2, 10], [4, 5], [5, 3]] },   // 2 着: 勝ったコース・範囲外・文字列は飛ばし、2 つまで
    { c: 5, k: 4, n: 200, p: 6.6, s: evil },
  ];
  L.tri = [[evil, 5], ['2-1-7', 4], ['2-1-3', '3'], '2-1-3', ['3-1-4', 3.9], ['2-1-4', 3.8], ['4-1-5', 3.1], ['4-5-1', 2.9]];
  L.pay = [1610, 'many'];
  const ctx = ctxWith([], d);
  const b = (n) => ctx.boatBadge(n);
  const sec = ctx._venueTraitsHtml(1).split('<div class="vt-h">1コースが負けた時')[1].split('<div class="vt-h">季節ごとの')[0];
  assert.ok(!sec.includes('<img') && !sec.includes('onerror') && !sec.includes('alert'), sec);
  assert.ok(!sec.includes('1コースの艇は'), '2 着・3 着の片方が数値でなければ書かない');
  const rows = sec.split('<tr><th>勝ち方</th><th>割合</th><th>2着に多い</th></tr>')[1].split('</table>')[0];
  assert.strictEqual(rows, '<tr><th>' + b(3) + ' まくり差し</th><td>9.9%</td><td>' + b(2) + ' 10%・' + b(4) + ' 5%</td></tr><tr><th>' + b(5) + ' まくり差し</th><td>6.6%</td><td>—</td></tr>');
  assert.ok(sec.includes('<div>多い3連単: <b>3-1-4</b> 3.9%・<b>2-1-4</b> 3.8%・<b>4-1-5</b> 3.1%</div>'), '形の違う並びは飛ばし、3 つまで');
  assert.ok(!sec.includes('配当'), '片方が数値でなければ書かない');
  // 勝つコースの表が無い・数が足りない時は、欄ごと出さない
  const d2 = withLose1(tiny());
  d2.venues[1].lose1.win = [27, 31, 24.3, 13.2];
  assert.ok(!ctxWith([], d2)._venueTraitsHtml(1).includes('1コースが負けた時'));
  const d3 = withLose1(tiny());
  d3.venues[1].lose1 = evil;
  assert.ok(!ctxWith([], d3)._venueTraitsHtml(1).includes('1コースが負けた時'));
  // 勝ち方・3 連単・配当が無くても、勝つコースの表は出す
  const d4 = withLose1(tiny());
  delete d4.venues[1].lose1.pat;
  delete d4.venues[1].lose1.tri;
  delete d4.venues[1].lose1.pay;
  const h4 = ctxWith([], d4)._venueTraitsHtml(1);
  assert.ok(h4.includes('勝つコース（%）') && !h4.includes('多い勝ち方') && !h4.includes('多い3連単') && !h4.includes('配当（中央値）'));
  // 配当が 0 以下は書かない
  const d5 = withLose1(tiny());
  d5.venues[1].lose1.pay = [0, 5420];
  assert.ok(!ctxWith([], d5)._venueTraitsHtml(1).includes('配当（中央値）'));
});
t('1 コースが負けた時: 新しい集計の実物（フィクスチャ）の 24 場で、数字の抜け・化けが無い', () => {
  const ctx = ctxWith([], l1());
  for (let sid = 1; sid <= 24; sid++) {
    const v = L1.venues[sid];
    const L = v.lose1;
    const html = ctx._venueTraitsHtml(sid);
    ['NaN', 'undefined', 'null', 'Infinity', '[object'].forEach((bad) => assert.ok(!html.includes(bad), sid + ' has ' + bad));
    const sec = html.split('<div class="vt-h">1コースが負けた時')[1].split('<div class="vt-h">季節ごとの')[0];
    assert.ok(sec.startsWith('（全レースの ' + Math.round(100 - v.win[0]) + '%）'), sid);
    const row = '<tr><th>この場</th>' + L.win.map((x) => '<td(?: class="vt-(?:up|dn)")?>' + fix1(x).replace('.', '\\.') + '</td>').join('') + '</tr>';
    assert.ok(new RegExp(row).test(sec), sid + ' 勝つコースの行');
    assert.ok(sec.includes('<tr class="vt-nat"><th>全国</th>' + L1.national.lose1.win.map((x) => '<td>' + fix1(x) + '</td>').join('') + '</tr>'), sid);
    assert.ok(sec.includes('1コースの艇は 2着 <b>' + fix1(L.c1[0]) + '%</b>・3着 <b>' + fix1(L.c1[1]) + '%</b>'), sid);
    const rows = sec.split('<th>2着に多い</th></tr>')[1].split('</table>')[0];
    assert.strictEqual((rows.match(/<tr>/g) || []).length, L.pat.length, sid + ' 勝ち方の行数');
    L.pat.forEach((p) => assert.ok(rows.includes('<td>' + fix1(p.p) + '%</td>'), sid + ' 勝ち方 ' + p.c + '-' + p.k));
    L.tri.forEach(([combo, pct]) => assert.ok(sec.includes('<b>' + combo + '</b> ' + fix1(pct) + '%'), sid + ' ' + combo));
    assert.ok(sec.includes('1コースが勝つと <b>' + L.pay[0].toLocaleString('ja-JP') + '円</b>・負けると <b>' + L.pay[1].toLocaleString('ja-JP') + '円</b>'), sid);
    assert.strictEqual((html.match(/class="boat-badge"/g) || []).length, 6 + 3 + loseBadges(v), sid + ' 艇番の印');
    assert.ok(html.length < 16000, sid + ' size ' + html.length);
  }
  // 戸田（1 コースがいちばん弱い場）: 負ける割合は全国より高い
  assert.ok(Math.round(100 - L1.venues[2].win[0]) > Math.round(100 - L1.national.win[0]));
});

t('欄が欠けていても落ちず、ある分だけ出す', () => {
  const base = tiny().venues[1];
  const cut = (keys, natCut) => {
    const d = tiny();
    keys.forEach((k) => delete d.venues[1][k]);
    (natCut || []).forEach((k) => delete d.national[k]);
    return ctxWith([], d)._venueTraitsHtml(1);
  };
  let html = cut(['top2', 'top3']);
  assert.ok(html.includes('<th>1着率</th>') && !html.includes('2連対率') && !html.includes('3連対率'));
  html = cut(['kimarite']);
  assert.ok(!html.includes('決まり手') && html.includes('季節ごとの1コース1着率'));
  html = cut(['season']);
  assert.ok(!html.includes('季節ごとの1コース1着率') && html.includes('決まり手'));
  html = cut(['man', 'wakunari']);
  assert.ok(!html.includes('荒れやすさ'));
  html = cut(['man']);
  assert.ok(html.includes('枠なり率') && !html.includes('万舟率'));
  html = cut(['wind']);
  assert.ok(!html.includes('<div class="vt-h">風</div>') && html.includes('コース別'));
  html = cut(['water', 'tide']);
  assert.ok(!html.includes('水面') && html.includes('集計: 2023/12/01〜2026/11/28（7,000レース）。'));
  html = cut(['n']);
  assert.ok(html.includes('水面: 淡水・干満差なし。') && !html.includes('集計'));
  html = cut([], ['kimarite', 'season']);
  assert.ok(html.includes('決まり手') && html.includes('<th>この場</th>'), '全国の行が無くても、この場の行は出す');
  // 風の表の一部だけ無い
  const d = tiny();
  delete d.venues[1].wind.eff;
  html = ctxWith([], d)._venueTraitsHtml(1);
  assert.ok(!html.includes('この場・推定') && html.includes('全国の傾向（弱い風の時と比べた'));
  const d2 = tiny();
  delete d2.national.wind;
  html = ctxWith([], d2)._venueTraitsHtml(1);
  assert.ok(html.includes('この場・推定') && !html.includes('全国の傾向（弱い風の時と比べた'));
  assert.ok(html.includes('<td class="vt-natc">—</td>'), '全国の値が無ければ —');
  assert.ok(base.win.length === 6);
});
t('数値でない値は「—」。1 コース 1 着率が数値でない場は、何も出さない', () => {
  const d = tiny();
  d.venues[1].win[3] = '12.9';
  d.venues[1].top3[0] = null;
  d.venues[1].man = '18.7';
  d.venues[1].wind.calm_n = 'many';
  const html = ctxWith([], d)._venueTraitsHtml(1);
  assert.ok(html.includes('<td>13.2</td><td>—</td><td class="vt-up">8.1</td>'), '文字列の 12.9 は出さない');
  assert.ok(html.includes('<tr><th>3連対率</th><td>—</td>'));
  assert.ok(!html.includes('万舟率'));
  assert.ok(html.includes('<th>弱い風（0〜2m）</th><td>—</td>'));
  const d2 = tiny();
  d2.venues[1].win[0] = '51.0';
  assert.strictEqual(ctxWith([], d2)._venueTraitsHtml(1), '');
  const d3 = tiny();
  d3.national.win[0] = null;
  assert.strictEqual(ctxWith([], d3)._venueTraitsHtml(1), '');
});
t('文字列の細工を画面に出さない（水面は決まった 3 つだけ / 期間は日付の形だけ / 場名はアプリの定数）', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const d = tiny({ name: evil, water: evil, tide: evil });
  d.period.from = evil;
  d.venues[1].wind.eff[evil] = { n: 500, c1: -3 };
  d.venues[1].kimarite = [evil, 1, 2, 3];
  d.venues[1].rank = evil;
  const html = ctxWith([], d)._venueTraitsHtml(1);
  assert.ok(html.length > 500);
  assert.ok(!html.includes('<img') && !html.includes('onerror') && !html.includes('alert'), html);
  assert.ok(html.includes('aria-label="桐生の特徴"'), '場名は STADIUMS から');
  assert.ok(!html.includes('水面') && !html.includes('集計'));
  // 干満差だけ形が違う時は、水質だけ出す
  const d2 = tiny({ tide: 'あり' });
  assert.ok(ctxWith([], d2)._venueTraitsHtml(1).includes('水面: 淡水。'));
  const d3 = tiny({ water: '海水', tide: true });
  assert.ok(ctxWith([], d3)._venueTraitsHtml(1).includes('水面: 海水・干満差あり。'));
});
t('場の番号: 文字列・数値のどちらでも / 範囲外・データに無い場は何も出さない', () => {
  const ctx = ctxWith([], real());
  assert.strictEqual(ctx._venueTraitsHtml('7'), ctx._venueTraitsHtml(7));
  assert.strictEqual(ctx._venueTraitsHtml('07'), ctx._venueTraitsHtml(7));
  assert.ok(ctx._venueTraitsHtml(7).includes('aria-label="蒲郡の特徴"'));
  [0, 25, -1, 'abc', null, undefined, '__proto__', 'constructor'].forEach((bad) => assert.strictEqual(ctx._venueTraitsHtml(bad), '', String(bad)));
  const d = real();
  delete d.venues['8'];
  d.venues['0'] = d.venues['1']; // 1〜24 以外のキーがあっても、場として扱わない
  d.venues['25'] = d.venues['1'];
  const ctx2 = ctxWith([], d);
  assert.strictEqual(ctx2._venueTraitsHtml(0), '');
  assert.strictEqual(ctx2._venueTraitsHtml(25), '');
  assert.strictEqual(ctx2._venueTraitsHtml(8), '');
  assert.ok(ctx2._venueTraitsHtml(9).length > 500);
  assert.strictEqual(ctx2._fetches.length, 0, 'データがある時は取りに行かない');
});

// ───────────────────────── 見出しへの組み込み ─────────────────────────
section('[レース一覧の見出しへの組み込み]');
t('場を開くと、見出し（場名・グレード）の後ろに特徴が入る', () => {
  const ctx = ctxWith(['1', '24'], real());
  ctx.openStadium('1');
  const h = ctx._els.racesTitle.innerHTML;
  assert.ok(h.startsWith('桐生 <span class="rh-grade grade-general">一般</span>'), h.slice(0, 80));
  assert.ok(h.indexOf('<div class="vt">') > h.indexOf('rh-grade'), '特徴は見出しの後ろ');
  assert.ok(h.includes('aria-label="桐生の特徴"'));
  assert.ok(h.includes('aria-expanded="false"') && h.includes('<div class="vt-body" id="vtBody" role="region" aria-label="桐生の特徴" hidden>'), 'はじめは、たたんである');
  assert.ok(h.includes('くわしく ▾'));
  ctx.openStadium('24');
  const h2 = ctx._els.racesTitle.innerHTML;
  assert.ok(h2.startsWith('大村 ') && h2.includes('aria-label="大村の特徴"') && !h2.includes('桐生'), '別の場を開くと入れ替わる');
});
t('開催名がある時は、開催名の後ろ', () => {
  const ctx = ctxWith(['8'], real());
  ctx.programData['8']['1'].race_title = 'テスト杯';
  ctx.openStadium('8');
  const h = ctx._els.racesTitle.innerHTML;
  assert.ok(h.includes('<div class="rh-title">テスト杯</div><div class="vt">'), h.slice(0, 200));
});
t('データがまだ無い時: 見出しはそのまま出て 1 回だけ取りに行き、届いたら書き直す', async () => {
  const ctx = ctxWith(['1']);
  let release;
  ctx.fetch = (url, opts) => {
    ctx._fetches.push({ url, opts });
    // 得点率など、ほかの取得は待たせない（release を取り違えない）
    if (url !== 'data/db/venue_traits.json') return Promise.reject(new Error('other'));
    return new Promise((res) => {
      release = () => res({ ok: true, json: () => Promise.resolve(real()) });
    });
  };
  ctx.openStadium('1');
  assert.strictEqual(noSite(ctx._els.racesTitle.innerHTML), '桐生 <span class="rh-grade grade-general">一般</span>');
  ctx.openStadium('1'); // 定期更新での書き直し
  ctx.openStadium('1');
  const mine = () => ctx._fetches.filter((f) => f.url === 'data/db/venue_traits.json').length;
  assert.strictEqual(mine(), 1, '取得は 1 回');
  assert.ok(ctx._els.pageRaces.classList.contains('active'));
  release();
  await tick();
  await tick();
  await tick();
  assert.ok(ctx._els.racesTitle.innerHTML.includes('aria-label="桐生の特徴"'), ctx._els.racesTitle.innerHTML);
  assert.strictEqual(mine(), 1);
});
t('届いた時に別の画面にいたら、見出しを書き直さない（次に場を開いた時に出る）', async () => {
  const ctx = ctxWith(['1', '2']);
  let release;
  ctx.fetch = (url, opts) => {
    ctx._fetches.push({ url, opts });
    // 得点率など、ほかの取得は待たせない（release を取り違えない）
    if (url !== 'data/db/venue_traits.json') return Promise.reject(new Error('other'));
    return new Promise((res) => {
      release = () => res({ ok: true, json: () => Promise.resolve(real()) });
    });
  };
  ctx.openStadium('1');
  ctx._els.racesTitle.innerHTML = 'そのまま';
  ctx.showPage('top');
  assert.ok(!ctx._els.pageRaces.classList.contains('active'));
  release();
  await tick();
  await tick();
  await tick();
  assert.strictEqual(ctx._els.racesTitle.innerHTML, 'そのまま');
  ctx.openStadium('2');
  assert.ok(ctx._els.racesTitle.innerHTML.includes('aria-label="戸田の特徴"'));
});
t('届くまでに別の場へ移っていたら、今の場の特徴を出す', async () => {
  const ctx = ctxWith(['1', '2']);
  let release;
  ctx.fetch = (url, opts) => {
    ctx._fetches.push({ url, opts });
    // 得点率など、ほかの取得は待たせない（release を取り違えない）
    if (url !== 'data/db/venue_traits.json') return Promise.reject(new Error('other'));
    return new Promise((res) => {
      release = () => res({ ok: true, json: () => Promise.resolve(real()) });
    });
  };
  ctx.openStadium('1');
  ctx.openStadium('2');
  release();
  await tick();
  await tick();
  await tick();
  const h = ctx._els.racesTitle.innerHTML;
  assert.ok(h.startsWith('戸田 ') && h.includes('aria-label="戸田の特徴"') && !h.includes('桐生'), h.slice(0, 120));
});
t('取れなかった時・データに無い場は、見出しだけ（従来どおり）', async () => {
  const ctx = ctxWith(['1']);
  ctx.openStadium('1');
  await tick();
  await tick();
  assert.strictEqual(noSite(ctx._els.racesTitle.innerHTML), '桐生 <span class="rh-grade grade-general">一般</span>');
  const d = real();
  delete d.venues['1'];
  const ctx2 = ctxWith(['1'], d);
  ctx2.openStadium('1');
  assert.strictEqual(noSite(ctx2._els.racesTitle.innerHTML), '桐生 <span class="rh-grade grade-general">一般</span>');
});
t('表示の部品がまだ読み込まれていない時: 1 回だけ読み込みを頼み、届いたら書き直す', async () => {
  const ctx = ctxWith(['1'], real());
  const saved = ctx.globalThis._venueTraitsHtml;
  ctx.globalThis._venueTraitsHtml = undefined; // app-rest-detail がまだ届いていない状態
  let asked = 0;
  let resolve;
  ctx._ensureRaceDetailChunk = () => {
    asked++;
    return new Promise((res) => {
      resolve = res;
    });
  };
  ctx._racesHead('1');
  ctx.document.getElementById('pageRaces').classList.add('active');
  ctx.currentStadium = '1';
  assert.strictEqual(noSite(ctx._els.racesTitle.innerHTML), '桐生 <span class="rh-grade grade-general">一般</span>');
  ctx._racesHead('1');
  ctx._racesHead('1');
  assert.strictEqual(asked, 1, '待っている間は重ねて頼まない');
  ctx.globalThis._venueTraitsHtml = saved;
  resolve();
  await tick();
  await tick();
  assert.ok(ctx._els.racesTitle.innerHTML.includes('aria-label="桐生の特徴"'), ctx._els.racesTitle.innerHTML);
  ctx._racesHead('1');
  assert.strictEqual(asked, 1, '届いた後は頼まない');
});
t('部品の読み込みに失敗したら、次に見出しを書く時にもう一度頼む', async () => {
  const ctx = ctxWith(['1'], real());
  ctx.globalThis._venueTraitsHtml = undefined;
  let asked = 0;
  ctx._ensureRaceDetailChunk = () => {
    asked++;
    return Promise.reject(new Error('Failed to load app-rest-detail.min.js'));
  };
  ctx._racesHead('1');
  assert.strictEqual(asked, 1);
  await tick();
  await tick();
  assert.strictEqual(noSite(ctx._els.racesTitle.innerHTML), '桐生 <span class="rh-grade grade-general">一般</span>');
  ctx._racesHead('1');
  assert.strictEqual(asked, 2);
  await tick();
});

// ───────────────────────── 開閉 ─────────────────────────
section('[開く / たたむ]');
t('「くわしく」でその場で開く / 見出しが書き直されても（定期更新）開いたまま / 別の場でも', () => {
  const ctx = ctxWith(['1', '2'], real());
  ctx.openStadium('1');
  const body = ctx.document.getElementById('vtBody');
  const head = ctx.document.getElementById('vtHead');
  const more = ctx.document.getElementById('vtMore');
  body.hidden = true;
  assert.strictEqual(typeof ctx.ACTION_HANDLERS.vtToggle, 'function', 'data-action="vtToggle" の受け口');
  ctx.ACTION_HANDLERS.vtToggle(head);
  assert.strictEqual(ctx.globalThis._vtOpen, true);
  assert.strictEqual(body.hidden, false);
  assert.strictEqual(head.getAttribute('aria-expanded'), 'true');
  assert.strictEqual(more.textContent, '閉じる ▴');
  ctx.openStadium('1');
  let h = ctx._els.racesTitle.innerHTML;
  assert.ok(h.includes('aria-expanded="true"') && h.includes('aria-label="桐生の特徴">') && !h.includes(' hidden>') && h.includes('閉じる ▴'), '開いたまま');
  ctx.openStadium('2');
  h = ctx._els.racesTitle.innerHTML;
  assert.ok(h.includes('aria-expanded="true"') && h.includes('aria-label="戸田の特徴">'), '別の場でも開いたまま');
  ctx.ACTION_HANDLERS.vtToggle(head);
  assert.strictEqual(ctx.globalThis._vtOpen, false);
  assert.strictEqual(body.hidden, true);
  assert.strictEqual(head.getAttribute('aria-expanded'), 'false');
  assert.strictEqual(more.textContent, 'くわしく ▾');
  ctx.openStadium('2');
  h = ctx._els.racesTitle.innerHTML;
  assert.ok(h.includes('aria-expanded="false"') && h.includes(' hidden>') && h.includes('くわしく ▾'));
});
t('置き場が無くても落ちない', () => {
  const ctx = ctxWith([], real());
  ctx.document.getElementById = () => null;
  ctx._vtToggle();
  assert.strictEqual(ctx.globalThis._vtOpen, true);
  ctx._vtRefresh();
});

// ───────────────────────── 配置 ─────────────────────────
section('[見た目の定義と、置き場所]');
t('index.html に見た目の定義がある（hidden を打ち消さない / line-height は px）', () => {
  ['.vt{', '.vt-head{', '.vt-lead{', '.vt-tag{', '.vt-more{', '.vt-body{', '.vt-h{', '.vt-h2{', '.vt-note{', '.vt-scroll{overflow-x:auto}', '.vt-t{', '.vt-up{', '.vt-dn{'].forEach((sel) =>
    assert.ok(INDEX_HTML.includes(sel), sel),
  );
  assert.ok(INDEX_HTML.includes('.vt-body[hidden]{display:none}'), 'たたんだ中身を、ほかの display の指定で見せない');
  const vt = /\n\.vt\{([^}]*)\}/.exec(INDEX_HTML)[1];
  assert.ok(/line-height:\d+px/.test(vt) && /font-weight:400/.test(vt) && /font-size:12px/.test(vt), vt);
  // 表示側が使う class は、すべて定義がある
  const html = ctxWith([], tiny())._venueTraitsHtml(1);
  const used = new Set();
  (html.match(/class="([^"]+)"/g) || []).forEach((m) => m.slice(7, -1).split(' ').forEach((c) => used.add(c)));
  used.delete('boat-badge');
  used.forEach((c) => assert.ok(new RegExp('\\.' + c + '[{,\\[ ]').test(INDEX_HTML), 'class ' + c + ' の定義が無い'));
  assert.ok(used.has('vt-natc') && used.has('vt-sub') && used.has('vt-h2') && used.has('vt-note'), Array.from(used).join(' '));
});
t('表示と取得の部品は「必要な時だけ読む分」にあり、起動時に読む分には入っていない', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, 'assets', f), 'utf8');
  const detail = read('app-rest-detail.min.js');
  const rest = read('app-rest.min.js');
  const critical = read('app-critical.min.js');
  assert.ok(detail.includes('vtToggle') && detail.includes('data/db/venue_traits.json') && detail.includes('vt-head'));
  [rest, critical].forEach((s, i) => {
    assert.ok(!s.includes('vt-head') && !s.includes('data/db/venue_traits.json') && !s.includes('vtToggle'), i === 0 ? 'rest' : 'critical');
  });
  assert.ok(rest.includes('_venueTraitsHtml') && rest.includes('_ensureRaceDetailChunk'), 'rest には、見出しからの呼び出しだけ');
  assert.ok(!critical.includes('_venueTraitsHtml'), 'critical からは呼ばない');
  const split = fs.readFileSync(path.join(ROOT, 'scripts', 'split_app.py'), 'utf8');
  const detailSet = /REST_DETAIL_BUILD_MARKERS = \{([^}]*)\}/.exec(split)[1];
  const restOnly = /REST_ONLY_BUILD_MARKERS = \{([^}]*)\}/.exec(split)[1];
  ['DISCOVERY_VENUE_TRAITS', 'REPORTING_VENUE_TRAITS'].forEach((m) => {
    assert.ok(detailSet.includes("'" + m + "'"), m + ' in REST_DETAIL');
    assert.ok(restOnly.includes("'" + m + "'"), m + ' in REST_ONLY');
  });
});
t('表示の部品は通信しない（取得は discovery の部品だけ）', () => {
  const rep = fs.readFileSync(path.join(ROOT, 'src', 'reporting', 'venue_traits.js'), 'utf8');
  assert.ok(!/\bfetch\s*\(/.test(rep) && !/XMLHttpRequest/.test(rep));
  const dis = fs.readFileSync(path.join(ROOT, 'src', 'discovery', 'venue_traits_loader.js'), 'utf8');
  assert.ok(/\bfetch\(VT_URL/.test(dis));
  assert.ok(!/innerHTML/.test(dis));
});

runAll();
