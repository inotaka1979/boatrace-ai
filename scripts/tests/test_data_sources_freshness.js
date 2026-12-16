/**
 * 設定の「データソース（各経路の鮮度を診断）」の色（2026-12-16）
 *
 *   利用者の画面（12/16 18:03 JST）: 「Worker /api/programs: 05:01（13時間前）」が赤。
 *   出走表は朝に 1 日 1 回取る日次データなので、「6 時間以内なら緑」の基準では夕方に必ず赤になっていた。
 *   直した後: 出走表は取得時刻の JST の日付で決める。今日 = 🟢 / 前日で今が JST 8 時前 = 🟠 / それ以外 = 🔴。
 *   previews / results は従来どおり「分」で決める（🟢≤10分 / 🟠≤30分 / 🔴>30分）。予備の経路の赤は ⚪。
 *
 *   node scripts/tests/test_data_sources_freshness.js
 */
'use strict';

const assert = require('assert');
const { makeCtx } = require('./_vm_harness');

let pass = 0;
let fail = 0;
const tests = [];
function t(name, fn) {
  tests.push([name, fn]);
}

const ctx = makeCtx();
const at = (s) => Date.parse(s);
const DAILY = { daily: true };
const LIVE = { warn: 10, bad: 30 };
const FALLBACK = { warn: 10, bad: 30, fallback: true };

t('出走表: 朝 5:01 に取った分は、同じ日の 18:03 に緑（利用者の画面の時刻）', () => {
  const st = ctx._dataSourceAgeState('2026-12-15T20:01:00Z', DAILY, at('2026-12-16T18:03:00+09:00'));
  assert.strictEqual(st.icon, '🟢');
  assert.strictEqual(st.color, '#2E7D32');
  assert.strictEqual(st.min, 13 * 60 + 2);
});

t('出走表: 同じ日の 23:59 まで緑、日付が変わったら色が変わる', () => {
  const ts = '2026-12-16T05:01:00+09:00';
  assert.strictEqual(ctx._dataSourceAgeState(ts, DAILY, at('2026-12-16T23:59:00+09:00')).icon, '🟢');
  assert.notStrictEqual(ctx._dataSourceAgeState(ts, DAILY, at('2026-12-17T00:01:00+09:00')).icon, '🟢');
});

t('出走表: 前日の分は、JST 8 時前なら橙（夜中・朝の切替待ち）、8 時からは赤', () => {
  const ts = '2026-12-15T21:30:00+09:00';
  assert.strictEqual(ctx._dataSourceAgeState(ts, DAILY, at('2026-12-16T00:30:00+09:00')).icon, '🟠');
  assert.strictEqual(ctx._dataSourceAgeState(ts, DAILY, at('2026-12-16T07:59:00+09:00')).icon, '🟠');
  assert.strictEqual(ctx._dataSourceAgeState(ts, DAILY, at('2026-12-16T08:00:00+09:00')).icon, '🔴');
  assert.strictEqual(ctx._dataSourceAgeState(ts, DAILY, at('2026-12-16T18:03:00+09:00')).color, '#C62828');
});

t('出走表: 2 日以上前の分は、朝でも赤', () => {
  assert.strictEqual(
    ctx._dataSourceAgeState('2026-12-14T21:30:00+09:00', DAILY, at('2026-12-16T03:00:00+09:00')).icon,
    '🔴'
  );
});

t('出走表: 日付は JST で比べる（UTC では前日でも JST で今日なら緑）', () => {
  // 2026-12-16 00:10 JST = 2026-12-15 15:10 UTC
  assert.strictEqual(
    ctx._dataSourceAgeState('2026-12-15T15:10:00Z', DAILY, at('2026-12-16T20:00:00+09:00')).icon,
    '🟢'
  );
  // 2026-12-15 23:50 JST = 2026-12-15 14:50 UTC（UTC では同じ日だが JST では前日）
  assert.strictEqual(
    ctx._dataSourceAgeState('2026-12-15T14:50:00Z', DAILY, at('2026-12-16T20:00:00+09:00')).icon,
    '🔴'
  );
});

t('出走表: 年をまたぐ前日も前日として扱う', () => {
  assert.strictEqual(
    ctx._dataSourceAgeState('2026-12-31T22:00:00+09:00', DAILY, at('2027-01-01T01:00:00+09:00')).icon,
    '🟠'
  );
});

t('previews / results の基準は変えない（🟢≤10分 / 🟠≤30分 / 🔴>30分）', () => {
  const now = at('2026-12-16T18:03:00+09:00');
  const ago = (m) => new Date(now - m * 60000).toISOString();
  assert.strictEqual(ctx._dataSourceAgeState(ago(10), LIVE, now).icon, '🟢');
  assert.strictEqual(ctx._dataSourceAgeState(ago(11), LIVE, now).icon, '🟠');
  assert.strictEqual(ctx._dataSourceAgeState(ago(30), LIVE, now).icon, '🟠');
  assert.strictEqual(ctx._dataSourceAgeState(ago(31), LIVE, now).icon, '🔴');
  // 同じ日でも 30 分より古ければ赤（日付の基準は出走表だけ）
  assert.strictEqual(ctx._dataSourceAgeState('2026-12-16T05:01:00+09:00', LIVE, now).icon, '🔴');
});

t('予備の経路の赤は ⚪（従来どおり）', () => {
  const now = at('2026-12-16T18:03:00+09:00');
  const st = ctx._dataSourceAgeState(new Date(now - 120 * 60000).toISOString(), FALLBACK, now);
  assert.strictEqual(st.icon, '⚪');
  assert.strictEqual(st.color, '#9E9E9E');
  assert.strictEqual(ctx._dataSourceAgeState(new Date(now - 5 * 60000).toISOString(), FALLBACK, now).icon, '🟢');
});

t('読めない時刻は null（画面は「時刻不正」）', () => {
  assert.strictEqual(ctx._dataSourceAgeState('not a date', DAILY, Date.now()), null);
  assert.strictEqual(ctx._dataSourceAgeState('not a date', LIVE, Date.now()), null);
});

t('画面: 出走表の行は今日の取得なら緑、凡例は日付の基準を書く（実時計で、時刻に依らない形）', async () => {
  const c = makeCtx();
  const panel = { innerHTML: '' };
  c.document.getElementById = (id) => (id === 'dataSourcesPanel' ? panel : null);
  const now = Date.now();
  const stamp = {
    '/api/programs': new Date(now - 60000).toISOString(), // 今日（1 分前。JST の日付は今と同じか、0:00 直後なら前日）
    '/api/previews': new Date(now - 3 * 60000).toISOString(),
    '/api/results': new Date(now - 3 * 86400000).toISOString(),
  };
  c.fetch = (url) => {
    const key = Object.keys(stamp).find((k) => String(url).indexOf(k) >= 0);
    const body = key ? { updated_at: stamp[key] } : {};
    return Promise.resolve({ headers: { get: () => null }, json: () => Promise.resolve(body) });
  };
  c._renderDataSourcesPanel();
  for (let i = 0; i < 50 && !panel.innerHTML; i++) await new Promise((r) => setTimeout(r, 10));
  const html = panel.innerHTML;
  const row = (label) => {
    const i = html.indexOf(label);
    assert.ok(i >= 0, label + ' の行がある');
    return html.slice(i, html.indexOf('</div>', html.indexOf('<div>', i) + 5));
  };
  const sameDay = c._jstYmdOfMs(now - 60000) === c._jstYmdOfMs(now);
  assert.ok(
    row('Worker /api/programs').indexOf(sameDay ? '🟢' : '🟠') >= 0,
    '出走表の行: ' + row('Worker /api/programs')
  );
  assert.ok(row('Worker /api/previews').indexOf('🟢') >= 0);
  assert.ok(row('Worker /api/results').indexOf('🔴') >= 0);
  assert.ok(html.indexOf('今日取得なら🟢') >= 0, '凡例に日付の基準');
  assert.ok(html.indexOf('🟢≤6時間') < 0, '古い凡例は消えている');
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass++;
      console.log('  ✅ ' + name);
    } catch (e) {
      fail++;
      console.error('  ❌ ' + name + '\n     ' + (e && e.message));
    }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
