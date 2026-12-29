/**
 * 画面の直し（2026-12-29 の点検の 3 組目）
 *
 *   - 起動直後: 場の一覧に月初の開催表が 2〜3 秒出ていた → 日付に関わらない空の枠
 *   - レース詳細: 描き直し（オッズ更新・結果や展示が届いた時）と、上の「更新」で出走表のタブに戻っていた → タブと位置を保つ
 *   - オッズのタブ: 開いた直後の 10 秒ほど何も出なかった → 「取りに行っています」、取れなければその旨
 *   - 成績のタブ: グラフが 90 秒ごとの取得まで空白だった → 開いた時に描く
 *   - 検証の画面: 結果に効かない欄（EV 最低閾値・Kelly 比率・資金）を外す / 「締切 1〜5 分前」の文を 2〜6 分前に
 *
 *   node scripts/tests/test_screen_fixes.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const HTML = read('index.html');
const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
let pass = 0,
  fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log('  PASS:', name);
    pass++;
  } catch (e) {
    console.log('  FAIL:', name, '\n    ', e.message);
    fail++;
  }
}

// タブと画面だけの小さな DOM
function env() {
  const c = makeCtx();
  c.console = QUIET;
  const els = {};
  const mk = (id, attrs) => {
    const cls = new Set();
    return {
      id, innerHTML: '', textContent: '', style: {}, value: '', attrs: attrs || {},
      classList: { add: (x) => cls.add(x), remove: (x) => cls.delete(x), contains: (x) => cls.has(x), toggle: (x, on) => (on ? cls.add(x) : cls.delete(x)) },
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k] == null ? null : this.attrs[k]; },
      removeAttribute() {}, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, insertBefore() {}, appendChild() {}, remove() {},
    };
  };
  const NAMES = ['lineup', 'ai', 'odds'];
  const btns = NAMES.map((n) => mk('b-' + n, { 'data-detail-tab': n }));
  const secs = NAMES.map((n) => mk('s-' + n, { 'data-detail-section': n }));
  const PAGES = ['pageTop', 'pageRaces', 'pageDetail', 'pageStats', 'pageDaily', 'pageBacktest', 'pageSettings', 'pageRacer'];
  c.document.getElementById = (id) => {
    if (id === 'oddsWaiting' && !String((els.detailOdds || {}).innerHTML).includes('id="oddsWaiting"')) return null;
    return els[id] || (els[id] = mk(id));
  };
  c.document.querySelectorAll = (q) =>
    q === '.detail-tab-btn' ? btns : q === '.detail-tab-section' ? secs : q === '.page' ? PAGES.map((p) => c.document.getElementById(p)) : [];
  c.window.scrollY = 0;
  c.window.scrollTo = (x, y) => { c.window.scrollY = typeof x === 'object' ? x.top : y; };
  const ss = {};
  c.sessionStorage.setItem = (k, v) => { ss[k] = String(v); };
  c.sessionStorage.getItem = (k) => (k in ss ? ss[k] : null);
  const d = c.todayStr(), iso = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6);
  const boats = [1, 2, 3, 4, 5, 6].map((b) => ({ racer_boat_number: b, racer_name: '選手' + b, racer_number: 4000 + b, racer_class_number: 2, racer_national_top_1_percent: 5, racer_local_top_1_percent: 5, racer_assigned_motor_top_2_percent: 33, racer_assigned_boat_top_2_percent: 33, racer_average_start_timing: 0.16 }));
  c.programData = { 7: { 1: { race_stadium_number: 7, race_number: 1, race_date: iso, race_closed_at: iso + ' 23:59:00', boats }, 2: { race_stadium_number: 7, race_number: 2, race_date: iso, race_closed_at: iso + ' 23:59:00', boats } } };
  c.previewData = {};
  c.resultData = {};
  c.oddsData = null;
  const active = () => secs.filter((s) => s.classList.contains('active')).map((s) => s.attrs['data-detail-section']).join();
  return { c, els, active, ss, live: null };
}

(async () => {
  console.log('[起動直後の枠]');
  await t('24 場の名前が順に並ぶ空の枠で、開催中・レース番号・日付を書かない', () => {
    const m = /<div id="stadiumList"[^>]*>([\s\S]*?)<\/div>\s*<!-- 2026-11-25/.exec(HTML);
    assert.ok(m, 'stadiumList');
    const names = [...m[1].matchAll(/<span class="stadium-name">([^<]+)<\/span>/g)].map((x) => x[1]);
    const c = makeCtx();
    assert.deepStrictEqual(names, Array.from({ length: 24 }, (_, i) => c.STADIUMS[i + 1]));
    assert.ok(!/active-stadium|openStadium|\d+R|次節|prerendered at/.test(m[1]));
  });
  await t('月初の開催表を index.html に書き込む処理が残っていない', () => {
    for (const p of ['.github/workflows/scrape-racedata.yml', 'scripts/cron_scrape.sh', 'scripts/scrape_all.py']) assert.ok(!/python3? scripts\/prerender_top|"prerender_top\.py"|git add data\/ index\.html/.test(read(p)), p);
    assert.ok(!fs.existsSync(path.join(ROOT, 'scripts/prerender_top.py')));
  });

  console.log('[レース詳細のタブ]');
  await t('はじめて開くレースは出走表。同じレースの描き直しでは、タブと位置を変えない', () => {
    const e = env();
    e.c.openRace('7', 1);
    assert.strictEqual(e.active(), 'lineup');
    e.c._showDetailTab('odds');
    e.c.window.scrollY = 320;
    e.c.openRace(7, '1');
    assert.strictEqual(e.active(), 'odds');
    assert.strictEqual(e.c.window.scrollY, 320);
  });
  await t('別のレース・一覧から開き直した時は出走表に戻し、上から見せる', () => {
    const e = env();
    e.c.openRace(7, 1);
    e.c._showDetailTab('odds');
    e.c.window.scrollY = 320;
    e.c.openRace(7, 2);
    assert.strictEqual(e.active(), 'lineup');
    assert.strictEqual(e.c.window.scrollY, 0);
    e.c._showDetailTab('ai');
    e.c.showPage('races');
    e.c.openRace(7, 2);
    assert.strictEqual(e.active(), 'lineup');
  });
  await t('読み込み直した後（上の「更新」）も、見ていたタブに戻す', () => {
    const e = env();
    e.c.openRace(7, 1);
    e.c._showDetailTab('odds');
    const saved = e.ss.boatrace_nav;
    assert.strictEqual(JSON.parse(saved).tab, 'odds');
    const f = env();
    f.ss.boatrace_nav = saved;
    f.c._restoreNavState();
    assert.strictEqual(f.active(), 'odds');
    const g = env();
    g.ss.boatrace_nav = JSON.stringify(Object.assign(JSON.parse(saved), { tab: 'zzz' }));
    g.c._restoreNavState();
    assert.strictEqual(g.active(), 'lineup', '知らない名前なら出走表');
  });

  console.log('[オッズのタブ]');
  const settle = () => new Promise((r) => setTimeout(r, 30));
  await t('まだ無い時は「取りに行っています」、取れなければその旨と更新ボタン', async () => {
    const e = env();
    let done;
    e.c._fetchLiveOddsForRace = () => new Promise((r) => (done = r));
    e.c.openRace(7, 1);
    assert.ok(e.els.detailOdds.innerHTML.includes('取りに行っています'));
    done(null);
    await settle();
    const w = e.els.oddsWaiting.innerHTML;
    assert.ok(w.includes('まだ取れていません') && w.includes('data-action="refreshOdds"'), w);
  });
  await t('届いたら、オッズの表に替わる', async () => {
    const e = env();
    e.c._fetchLiveOddsForRace = async () => ({ stadium: 7, race: 1, win: { 1: 1.5, 2: 3, 3: 5, 4: 9, 5: 20, 6: 40 }, trifecta: { '1-2-3': 7.7 } });
    e.c.openRace(7, 1);
    await settle();
    assert.ok(!e.els.detailOdds.innerHTML.includes('取りに行っています'));
    assert.ok(e.els.detailOdds.innerHTML.includes('7.7'));
  });
  await t('取っている間に別のレースへ移ったら、そのレースの表示は触らない', async () => {
    const e = env();
    const wait = [];
    e.c._fetchLiveOddsForRace = () => new Promise((r) => wait.push(r));
    e.c.openRace(7, 1);
    e.c.openRace(7, 2);
    wait[0](null);
    await settle();
    assert.ok(!e.els.oddsWaiting || !e.els.oddsWaiting.innerHTML.includes('まだ取れていません'));
  });

  console.log('[成績・検証]');
  await t('成績のタブを開いた時に、グラフも描く', async () => {
    const e = env();
    const calls = [];
    e.c.renderStats = () => calls.push('stats');
    e.c.renderStatsChart = () => calls.push('chart');
    e.c.document.head.appendChild = (s) => setTimeout(() => s.onload && s.onload(), 0);
    e.c.showPage('stats');
    await settle();
    assert.deepStrictEqual(calls, ['stats', 'chart']);
  });
  await t('検証の画面に、結果に効かない欄を出さない', () => {
    const m = /<div class="page" id="pageBacktest">([\s\S]*?)<div id="btDetails">/.exec(HTML)[1];
    assert.ok(m.includes('id="btPeriod"'));
    assert.ok(!/EV|Kelly|資金/.test(m), m);
  });
  await t('締切前オッズの取る時刻の文は、サーバーの今の決まり（2〜6 分前）と同じ', () => {
    const w = read('cloudflare-worker/lab_odds.js');
    assert.ok(/2〜6 分/.test(w));
    for (const p of ['src/reporting/stats_page.js', 'src/reporting/lab_picks.js']) assert.ok(/締切 2〜6 分前/.test(read(p)) && !/締切 1〜5 分前/.test(read(p)), p);
    assert.ok(/締切の 2〜6 分前/.test(read('lab.html')));
  });

  console.log(`\n合計: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail === 0 ? 0 : 1);
})();
