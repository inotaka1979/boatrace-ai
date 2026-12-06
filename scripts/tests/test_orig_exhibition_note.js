/**
 * レース詳細の「展示情報」: オリジナル展示（一周・まわり足・直線）の注記（2026-12-06）
 *
 * 利用者の報告「唐津の展示の詳細が表示していない」。唐津のサイトが 11/30 ごろに作りを変え、Worker が取りに行く
 *   ページが「404 NOT FOUND」のページ（HTTP は 200）になって、唐津のオリジナル展示が取れなかった。その間、レース詳細の
 *   展示情報の下には「※ この場は一周・まわり足・直線のオリジナル展示に未対応」と出ていた（唐津は対応している場）。
 *   取得先は Worker と scraper で直した（test_orig_exhibition_proxy.mjs / test_orig_exhibition_parse.py）。ここは注記:
 *     - 対応している場で、まだ取れていない → 「まだ届いていません（展示の後に取ります）」（一周などの列は無い）
 *     - 取れた → 一周・まわり足・直線の列と「当該場オフィシャルサイトのオリジナル展示（実測）」（今までどおり）
 *     - 対応していない場（江戸川）→ 「この場は…未対応」（今までどおり）
 *     - 桐生は「半周」と書く
 *
 * 入力: 本番の Worker の応答（12/06 10:48 の /api/programs・/api/previews）から抜いた唐津 5R・江戸川 5R の行
 *   （fixtures/karatsu_20261206_r05_worker.json）。オリジナル展示の値は唐津 5R の実ページ
 *   （fixtures/karatsu_yosou_tenjitime_R05.html）の値。取得側の test_orig_exhibition_parse.py と、アプリの
 *   _parseKiryu を実ブラウザで読む tests/e2e/critical_flow.smoke.spec.mjs も、同じページを読む。
 *
 *   node scripts/tests/test_orig_exhibition_note.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx } = require('./_vm_harness');

const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'karatsu_20261206_r05_worker.json'), 'utf8'));
const clone = (v) => JSON.parse(JSON.stringify(v));
const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
const SETTINGS = { betCount3: 10, betCount2: 5, betCountAna: 3, betMethod: 'auto', evMode: false, kpiMode: 'balanced' };
// 唐津 5R の実ページ（展示タイムのページ）の値。取得側のテスト（TestKaratsuTenjitime）と同じ
const OE_R05 = {
  1: { racer_boat_number: 1, ex_time: 6.75, lap_time: 37.46, turn_time: 5.3, straight_time: 7.89 },
  2: { racer_boat_number: 2, ex_time: 6.76, lap_time: 36.8, turn_time: 5.33, straight_time: 7.83 },
  3: { racer_boat_number: 3, ex_time: 6.76, lap_time: 37.03, turn_time: 5.51, straight_time: 7.89 },
  4: { racer_boat_number: 4, ex_time: 6.86, lap_time: 37.77, turn_time: 5.57, straight_time: 7.81 },
  5: { racer_boat_number: 5, ex_time: 6.8, lap_time: 37.59, turn_time: 5.4, straight_time: 7.73 },
  6: { racer_boat_number: 6, ex_time: 6.84, lap_time: 37.93, turn_time: 5.68, straight_time: 7.8 },
};

let pass = 0,
  fail = 0;
function t(name, fn) {
  try {
    fn();
    console.log('  PASS:', name);
    pass++;
  } catch (e) {
    console.log('  FAIL:', name, '\n    ', e.message);
    fail++;
  }
}

function fakeEl(id) {
  return {
    id,
    innerHTML: '',
    textContent: '',
    style: {},
    classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    getAttribute() {
      return null;
    },
    querySelectorAll: () => [],
    addEventListener() {},
  };
}
// sid の場の 5R として開く（番組表・展示は本番の行。sid を変える時は行の場番号も変える）
function openAs(sid, prog, prev, oe) {
  const c = makeCtx();
  c.console = QUIET;
  const els = {};
  c.document.getElementById = (id) => els[id] || (els[id] = fakeEl(id));
  c.window.scrollTo = () => {};
  c.globalThis._dayLabels = undefined;
  c.globalThis._seriesData = undefined;
  const d = c.todayStr();
  const iso = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8);
  const p = clone(prog);
  p.race_stadium_number = sid;
  p.race_date = iso;
  p.race_closed_at = iso + ' 23:50:00';
  c.programData = c.indexByStadiumRace({ programs: [p] }, 'programs');
  if (prev) {
    const v = clone(prev);
    v.race_stadium_number = sid;
    v.race_date = iso;
    c.previewData = c.indexPreviews({ previews: [v] });
  } else {
    c.previewData = {};
  }
  c.resultData = {};
  c.oddsData = { odds: [] };
  c.racerDB = {};
  c.stadiumDB = {};
  c.settings = Object.assign({}, SETTINGS);
  // オンデマンドの取得はしない（ここは描画だけを見る。取得は Worker と E2E のテスト）
  c._oeLiveTried[sid + '-5'] = true;
  if (oe) c._origExhibIndex[sid] = { 5: clone(oe) };
  c.openRace(String(sid), '5');
  return els.detailExhibition.innerHTML;
}
const NOT_YET = /まだ届いていません（展示の後に取ります）/;
const UNSUPPORTED = /この場は一周・まわり足・直線のオリジナル展示に未対応/;
const MEASURED = /当該場オフィシャルサイトのオリジナル展示（実測）/;

console.log('[前提: 本番の行]');
t('唐津 5R: 番組表と展示（6 艇の展示タイム・ST）がある / 江戸川 5R も', () => {
  assert.strictEqual(FX.program.race_stadium_number, 23);
  assert.strictEqual(FX.preview.race_stadium_number, 23);
  const bs = Array.isArray(FX.preview.boats) ? FX.preview.boats : Object.values(FX.preview.boats);
  assert.strictEqual(bs.filter((b) => b.racer_exhibition_time > 0).length, 6);
  assert.strictEqual(FX.program_unsupported.race_stadium_number, 3);
});

console.log('[レース詳細の展示情報: オリジナル展示の注記]');
t('唐津（対応している場）でまだ取れていない → 「まだ届いていません」・「未対応」とは書かない・一周などの列は無い', () => {
  const html = openAs(23, FX.program, FX.preview, null);
  assert.ok(/展示情報/.test(html), html.slice(0, 200));
  assert.ok(NOT_YET.test(html), html.slice(-400));
  assert.ok(/※ 一周・まわり足・直線（場のサイトのオリジナル展示）は、まだ届いていません/.test(html), html.slice(-400));
  assert.ok(!UNSUPPORTED.test(html));
  assert.ok(!/<th>まわり足<\/th>/.test(html));
});
t('唐津: 取れた → 一周・まわり足・直線の列（実ページの値）と「実測」の注記', () => {
  const html = openAs(23, FX.program, FX.preview, OE_R05);
  assert.ok(/<th>一周<\/th><th>まわり足<\/th><th>直線<\/th>/.test(html), html.slice(0, 600));
  assert.ok(/>37\.46</.test(html) && />5\.30</.test(html) && />7\.89</.test(html), '1 号艇の値');
  assert.ok(/>36\.80</.test(html), '2 号艇の一周（最速）');
  assert.ok(MEASURED.test(html));
  assert.ok(!NOT_YET.test(html) && !UNSUPPORTED.test(html));
});
t('時刻が 0 だけの表（展示前に取った形）が残っていても「まだ届いていません」', () => {
  const zero = {};
  for (let b = 1; b <= 6; b++) zero[b] = { racer_boat_number: b, ex_time: 0, lap_time: 0, turn_time: 0, straight_time: 0 };
  const html = openAs(23, FX.program, FX.preview, zero);
  assert.ok(NOT_YET.test(html));
  assert.ok(!/<th>まわり足<\/th>/.test(html));
});
t('ほかの対応している場（鳴門 = ajax_yosou 型）も「まだ届いていません」', () => {
  const html = openAs(14, FX.program, FX.preview, null);
  assert.ok(NOT_YET.test(html) && !UNSUPPORTED.test(html));
});
t('桐生は「半周」と書く', () => {
  const html = openAs(1, FX.program, FX.preview, null);
  assert.ok(/※ 半周・まわり足・直線（場のサイトのオリジナル展示）は、まだ届いていません/.test(html), html.slice(-300));
});
t('対応していない場（江戸川）は「この場は…未対応」のまま', () => {
  const html = openAs(3, FX.program_unsupported, FX.preview_unsupported || FX.preview, null);
  assert.ok(/展示情報/.test(html));
  assert.ok(UNSUPPORTED.test(html), html.slice(-300));
  assert.ok(!NOT_YET.test(html));
});
t('展示がまだ無く、オリジナル展示も無い → 展示情報の欄そのものを出さない（今までどおり）', () => {
  const html = openAs(23, FX.program, null, null);
  assert.strictEqual(html, '');
});

console.log('\n合計: ' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
