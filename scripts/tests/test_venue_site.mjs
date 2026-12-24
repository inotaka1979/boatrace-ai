/**
 * 各場（レース場）のサイトへのリンク（2026-12-24。src/reporting/venue_site.js）
 *
 * 利用者の依頼「各場のサイトのリンクをつけて」。
 *   - 24 場すべてにアドレスがあり、Worker の VENUE_BASE（得点率を読む場のサイト）と同じ場を指す
 *   - レース一覧の見出し（AI 予想・結果一覧で共通）に、その場のリンク
 *   - TOP の、今日レースの無い場・番組表待ちの場のカードに、その場のリンク。開催中のカードには付けない
 *     （押すとレース一覧が開くカードなので）
 *   - 別の画面で開く（target="_blank"。アプリに戻れる）
 *   - venue_site.js が届いていない間も、カードと見出しは描ける
 *
 *   node scripts/tests/test_venue_site.mjs
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { makeCtx } = createRequire(import.meta.url)('./_vm_harness');
const PO = await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker', 'points_official.js')).href);
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  PASS:', name); pass++; }
  catch (e) { console.log('  FAIL:', name, '\n    ', e.message); fail++; }
}

function ctxWith(programs, labels) {
  const ctx = makeCtx();
  const els = {};
  ctx.document.getElementById = (id) => (els[id] = els[id] || {
    innerHTML: '', style: {}, textContent: '',
    classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
    setAttribute() {}, getAttribute: () => null, querySelectorAll: () => [], addEventListener() {},
  });
  ctx._els = els;
  ctx.window.scrollTo = () => {};
  ctx._nextOpenMap = {};
  ctx.programData = programs;
  ctx.resultData = {};
  ctx.globalThis._dayLabels = labels ? { date: ctx.todayStr(), stadiums: labels } : undefined;
  return ctx;
}
const ROW = { race_grade_number: 5, race_closed_at: '2999-01-01 10:00:00', race_title: 'テスト杯' };
function cards(ctx) {
  ctx.renderStadiums();
  const list = ctx._els.stadiumList.innerHTML.split('<div class="stadium-card').slice(1);
  assert.strictEqual(list.length, 24);
  return (sid) => list[sid - 1];
}
// 見出しか カードの中のリンク（1 つだけ）の属性
function linkOf(html) {
  const all = html.match(/<a [^>]*>[^<]*<\/a>/g) || [];
  assert.strictEqual(all.length, 1, 'リンクは 1 つ: ' + all.length);
  const attr = (n) => (new RegExp(' ' + n + '="([^"]*)"').exec(all[0]) || [])[1];
  return { cls: attr('class'), href: attr('href'), target: attr('target'), rel: attr('rel'), label: attr('aria-label') };
}

console.log('[アドレス]');
t('24 場すべてにあり、重複が無く、https で、Worker の VENUE_BASE と同じ', () => {
  const ctx = makeCtx();
  const urls = [];
  for (let sid = 1; sid <= 24; sid++) {
    const u = ctx._venueSiteUrl(String(sid));
    assert.strictEqual(u, PO.VENUE_BASE[String(sid).padStart(2, '0')] + '/', ctx.STADIUMS[sid]);
    assert.ok(/^https:\/\/[a-z0-9.-]+\/$/.test(u), u);
    urls.push(u);
  }
  assert.strictEqual(new Set(urls).size, 24);
});
t('場の番号でない値は空（リンクを出さない）', () => {
  const ctx = makeCtx();
  for (const x of [0, 25, '', null, undefined, 'x', 1.5]) {
    assert.strictEqual(ctx._venueSiteUrl(x), '', String(x));
    assert.strictEqual(ctx._venueSiteHeadHtml(x), '', String(x));
    assert.strictEqual(ctx._venueSiteCardHtml(x), '', String(x));
  }
});

console.log('[レース一覧の見出し]');
t('その場のサイトへのリンクが、開催名の前に 1 つ。別の画面で開く', () => {
  const ctx = ctxWith({ 1: { 1: ROW }, 24: { 1: ROW } });
  ctx.openStadium('1');
  const h = ctx._els.racesTitle.innerHTML;
  assert.deepStrictEqual(linkOf(h), {
    cls: 'rh-site', href: 'https://www.kiryu-kyotei.com/', target: '_blank', rel: 'noopener noreferrer', label: '桐生のサイトを開く',
  });
  assert.ok(h.indexOf('rh-site') < h.indexOf('rh-title'), h);
  ctx.openStadium('24');
  const o = linkOf(ctx._els.racesTitle.innerHTML);
  assert.strictEqual(o.href, 'https://omurakyotei.jp/');
  assert.strictEqual(o.label, '大村のサイトを開く');
});
t('venue_site.js が届いていない間も、見出しは描ける', () => {
  const ctx = ctxWith({ 1: { 1: ROW } });
  ctx.globalThis._venueSiteHeadHtml = undefined;
  ctx.openStadium('1');
  assert.ok(ctx._els.racesTitle.innerHTML.startsWith('桐生 '));
  assert.ok(!/<a /.test(ctx._els.racesTitle.innerHTML));
});

console.log('[TOP の場カード]');
t('今日レースの無い場・番組表待ちの場は、その場のリンク。開催中のカードには無い', () => {
  const ctx = ctxWith({ 1: { 1: ROW } }, { 14: { label: '2日目' } });
  const card = cards(ctx);
  assert.ok(/active-stadium/.test(card(1)) && !/<a /.test(card(1)), '開催中');
  assert.ok(/data-waiting="1"/.test(card(14)), '番組表待ち');
  for (let sid = 2; sid <= 24; sid++) {
    const l = linkOf(card(sid));
    assert.strictEqual(l.cls, 'stadium-site');
    assert.strictEqual(l.href, ctx._venueSiteUrl(sid), ctx.STADIUMS[sid]);
    assert.strictEqual(l.target, '_blank');
    assert.strictEqual(l.rel, 'noopener noreferrer');
    assert.strictEqual(l.label, ctx.STADIUMS[sid] + 'のサイトを開く');
  }
});
t('venue_site.js が届いていない間も、カードは描ける', () => {
  const ctx = ctxWith({}, { 14: { label: '2日目' } });
  ctx._venueSiteCardHtml = ctx.globalThis._venueSiteCardHtml = undefined;
  const card = cards(ctx);
  assert.ok(!/<a /.test(card(2)) && !/<a /.test(card(14)));
});
t('リンクはカード全体に広がる（カードが位置の基準）', () => {
  assert.ok(/\.stadium-site::after\{[^}]*position:absolute;inset:0/.test(INDEX_HTML));
  assert.ok(/\.stadium-card\{[^}]*position:relative/.test(INDEX_HTML));
});

console.log('[読み込みの順]');
t('rest の中で stadium_day.js（読み込みの最後に場カードを描き直す）より前に並ぶ', () => {
  const rest = fs.readFileSync(path.join(ROOT, 'assets', 'app-rest.min.js'), 'utf8');
  const site = rest.indexOf('omurakyotei.jp');
  const day = rest.indexOf('番組表待ち') >= 0 ? rest.indexOf('番組表待ち') : rest.indexOf('\\u756A\\u7D44\\u8868\\u5F85\\u3061');
  assert.ok(site > 0 && day > 0, site + ' / ' + day);
  assert.ok(site < day, site + ' < ' + day);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
