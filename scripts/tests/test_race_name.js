/**
 * レース名（予選 / 一般 / 準優勝戦 / 優勝戦 / ドリーム戦 …）の表示（2026-11-29）
 *
 * ユーザー報告「レースが一般戦なのか優勝戦なのかとかがわからない」。
 *   - 番組表の行のレース名 (race_subtitle) を、レース一覧（AI 予想・結果一覧）の各行とレース詳細に出す
 *   - 優勝戦・準優勝戦は色付き。「準優進出戦」は準優勝戦に数えない
 *   - レース一覧の見出しに、グレード・何日目・開催名（グレードの印はヘッダの裏に隠れていた）
 *   - レース名の無い行（修正前に取った番組表）は従来どおりの表示で、落ちない
 *   - 外から来た文字列は escape する
 *
 *   node scripts/tests/test_race_name.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
const GOLDEN = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'golden', 'race_honmei.json'), 'utf8'));
const OFFICIAL_ROW = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'program_row_official.json'), 'utf8'),
).row;
const REAL_NAMES = Object.keys(
  JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'race_names_real.json'), 'utf8')).names,
);
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };

let pass = 0,
  fail = 0;
const queue = [];
// 登録した順に 1 件ずつ実行する（一部は await を含む）。見出しは section() で同じ列に入れる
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

// 2026-12-24: 見出しの右の「場のサイト ↗」（中身は test_venue_site.mjs で見る）を除いた見出し
const noSite = (h) => h.replace(/<a class="rh-site"[^>]*>[^<]*<\/a>/, '');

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

// 番組表の行（予想が動く形）。extra でレース名などを足す。締切は今日の 23 時台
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

// rows: { sid: { rno: extra } }
function ctxWith(rows, opts) {
  const ctx = makeCtx();
  const pd = {};
  Object.keys(rows).forEach((sid) => {
    pd[sid] = {};
    Object.keys(rows[sid]).forEach((rno) => {
      pd[sid][rno] = makeRow(ctx, Number(sid), Number(rno), rows[sid][rno]);
    });
  });
  ctx.programData = pd;
  ctx.previewData = {};
  ctx.resultData = (opts && opts.results) || {};
  ctx.oddsData = { odds: [] };
  ctx.racerDB = {};
  ctx.stadiumDB = {};
  ctx.raceData = null;
  ctx.globalThis._dayLabels = undefined;
  ctx.globalThis._seriesData = undefined;
  const els = {};
  ctx.document.getElementById = (id) => els[id] || (els[id] = fakeEl(id));
  ctx.window.scrollTo = () => {};
  ctx._els = els;
  // 得点率（Worker から取る公式の値）は scripts/tests/test_series_points.js で見る。ここでは出さない
  ctx._seriesPointsHtml = () => '';
  return ctx;
}

function setDayLabel(ctx, sid, label, extra) {
  ctx.globalThis._dayLabels = {
    date: ctx.todayStr(),
    stadiums: { [sid]: Object.assign({ label, final: false, cancelled: false }, extra || {}) },
  };
}

// レース一覧の R の列（1 行 = 1 レース）
function numCells(html) {
  return html.match(/<td class="race-num-cell">.*?<\/td>/g) || [];
}

section('[レース名の整形と種類]');
t('幅をそろえる全角空白を落とす / 間の空白は 1 つに', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx._raceNameOf({ race_subtitle: '優勝戦　　　　' }), '優勝戦');
  assert.strictEqual(ctx._raceNameOf({ race_subtitle: '　レディース　 優勝戦\n' }), 'レディース 優勝戦');
  assert.strictEqual(ctx._raceNameOf({ race_subtitle: '8っぴータイム' }), '8っぴータイム');
});
t('全角の英数・記号は半角にそろえる（公式ページ由来は全角、上流由来は半角）', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx._raceNameOf({ race_subtitle: '８っぴータイム' }), '8っぴータイム');
  assert.strictEqual(ctx._raceNameOf({ race_subtitle: 'Ｇ２レディース優勝戦' }), 'G2レディース優勝戦');
  // 実ページ (2026-11-29 常滑) の開催名と、同じ開催の上流の表記
  const row = { race_title: '第２９回チャレンジカップ／Ｇ２レディースＣＣ', race_grade_number: 1, race_subtitle: '特別選抜戦' };
  const c = ctxWith({ 8: { 10: row } });
  c.openStadium('8');
  assert.ok(c._els.racesTitle.innerHTML.includes('<div class="rh-title">第29回チャレンジカップ/G2レディースCC</div>'), c._els.racesTitle.innerHTML);
  assert.ok(c._raceInfoLineHtml('8', '10').includes('<span class="ri-title">第29回チャレンジカップ/G2レディースCC</span>'));
  // かな・漢字・長音はそのまま
  assert.strictEqual(ctx._raceNameOf({ race_subtitle: 'ドリーム戦' }), 'ドリーム戦');
});
t('欄が無い・文字列でない・空なら 空文字（落ちない）', () => {
  const ctx = makeCtx();
  [undefined, null, {}, { race_subtitle: null }, { race_subtitle: 12 }, { race_subtitle: ['優勝戦'] }, { race_subtitle: '　　' }].forEach((r) =>
    assert.strictEqual(ctx._raceNameOf(r), ''),
  );
});
t('想定外に長い名前は 12 文字で切る（表を崩さない）', () => {
  const ctx = makeCtx();
  const n = ctx._raceNameOf({ race_subtitle: 'あ'.repeat(40) });
  assert.strictEqual(n, 'あ'.repeat(12) + '…');
  assert.strictEqual(ctx._raceNameOf({ race_subtitle: 'あ'.repeat(12) }), 'あ'.repeat(12), '上限ちょうどは切らない');
});
t('優勝戦 = final / 準優勝戦 = semi / それ以外は印なし', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx._raceKind('優勝戦'), 'final');
  assert.strictEqual(ctx._raceKind('シリーズ優勝戦'), 'final');
  assert.strictEqual(ctx._raceKind('準優勝戦'), 'semi');
  assert.strictEqual(ctx._raceKind('準優勝戦12R'), 'semi');
  ['予選', '一般', '一般戦', 'ドリーム戦', '選抜戦', '特選', '', null, undefined].forEach((n) =>
    assert.strictEqual(ctx._raceKind(n), '', String(n)),
  );
});
t('「準優進出戦」は準優勝戦に数えない（優勝戦にも数えない）', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx._raceKind('準優進出戦'), '');
});
t('実際にあったレース名 66 種: 印が付くのは「優勝戦」と「準優勝戦」だけ・すべて 7 文字以内でそのまま出る', () => {
  const ctx = makeCtx();
  assert.ok(REAL_NAMES.length >= 60);
  const byKind = { final: [], semi: [] };
  REAL_NAMES.forEach((n) => {
    assert.strictEqual(ctx._raceNameOf({ race_subtitle: n }), n, n);
    const k = ctx._raceKind(n);
    if (k) byKind[k].push(n);
  });
  assert.deepStrictEqual(byKind, { final: ['優勝戦'], semi: ['準優勝戦'] });
});

section('[部品]');
t('一覧の行に入れる名前: 種類ごとの class、名前が無ければ空', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx._raceNameCellHtml({ race_subtitle: '予選' }), '<span class="race-kind">予選</span>');
  assert.strictEqual(
    ctx._raceNameCellHtml({ race_subtitle: '優勝戦　　　　' }),
    '<span class="race-kind rk-final">優勝戦</span>',
  );
  assert.strictEqual(
    ctx._raceNameCellHtml({ race_subtitle: '準優勝戦' }),
    '<span class="race-kind rk-semi">準優勝戦</span>',
  );
  assert.strictEqual(ctx._raceNameCellHtml({}), '');
  assert.strictEqual(ctx._raceNameCellHtml(null), '');
});
t('外から来た名前は escape する', () => {
  const ctx = makeCtx();
  const h = ctx._raceNameCellHtml({ race_subtitle: '<img src=x>"' });
  assert.ok(!/<img/.test(h), h);
  assert.ok(h.includes('&lt;img'), h);
  assert.ok(!/"\s*<\/span>/.test(h), '引用符もそのまま出さない: ' + h);
});
t('幅の無い所の印: 優勝戦・準優勝戦の時だけ', () => {
  const ctx = makeCtx();
  assert.strictEqual(ctx._raceKindTagHtml({ race_subtitle: '優勝戦' }), ' <span class="rk-chip rk-final">優勝戦</span>');
  assert.strictEqual(ctx._raceKindTagHtml({ race_subtitle: '準優勝戦' }), ' <span class="rk-chip rk-semi">準優勝戦</span>');
  ['予選', '一般戦', 'ドリーム戦', '準優進出戦', ''].forEach((n) =>
    assert.strictEqual(ctx._raceKindTagHtml({ race_subtitle: n }), '', n),
  );
  assert.strictEqual(ctx._raceKindTagHtml(null), '');
  const h = ctx._raceKindTagHtml({ race_subtitle: '<b>優勝戦' });
  assert.ok(h.includes('&lt;b&gt;優勝戦') && !/<b>/.test(h), '印の中の名前も escape する: ' + h);
});

section('[レース一覧]');
t('各行の R の列にレース名が出る（優勝戦・準優勝戦は色付きの class）', () => {
  const ctx = ctxWith({ 8: { 1: { race_subtitle: '予選' }, 11: { race_subtitle: '準優勝戦' }, 12: { race_subtitle: '優勝戦　　　　' } } });
  ctx.openStadium('8');
  const cells = numCells(ctx._els.racesList.innerHTML);
  assert.strictEqual(cells.length, 3);
  assert.ok(cells[0].includes('<span class="race-kind">予選</span>'), cells[0]);
  assert.ok(cells[1].includes('<span class="race-kind rk-semi">準優勝戦</span>'), cells[1]);
  assert.ok(cells[2].includes('<span class="race-kind rk-final">優勝戦</span>'), cells[2]);
  // 名前は 予想の種類の印（⚡ など）の後・「番組 / 直前」の前
  cells.forEach((c) => assert.ok(/type-badge[^>]*>[^<]*<\/span><\/span><span class="race-kind/.test(c), c));
  cells.forEach((c) => assert.ok(/<\/span><span style="font-size:8px[^>]*>(番組|直前)<\/span>/.test(c), c));
});
t('取得側が実際に作る行（公式ページから読んだ行）でレース名が出る', () => {
  assert.strictEqual(OFFICIAL_ROW.race_subtitle, '予選', 'フィクスチャは取得側のテストと共有');
  const ctx = ctxWith({ 1: { 1: {} } });
  const today = ctx.programData[1][1].race_date;
  ctx.programData[1][1] = Object.assign({}, OFFICIAL_ROW, {
    race_date: today,
    race_closed_at: today + ' 23:30:00',
  });
  ctx.openStadium('1');
  const cells = numCells(ctx._els.racesList.innerHTML);
  assert.strictEqual(cells.length, 1);
  assert.ok(cells[0].includes('<span class="race-kind">予選</span>'), cells[0]);
  assert.ok(ctx._els.racesTitle.innerHTML.includes('サッポロビールカップ'), ctx._els.racesTitle.innerHTML);
  assert.ok(ctx._els.racesTitle.innerHTML.includes('grade-g3'), ctx._els.racesTitle.innerHTML);
});
t('レース名の無い行（修正前に取った番組表）は従来どおり空行で、ほかの行には名前が出る', () => {
  const ctx = ctxWith({ 8: { 1: {}, 2: { race_subtitle: '一般戦' }, 3: { race_subtitle: 7 } } });
  ctx.openStadium('8');
  const cells = numCells(ctx._els.racesList.innerHTML);
  assert.strictEqual(cells.length, 3);
  assert.ok(!cells[0].includes('race-kind') && /<\/span><\/span><br><span style="font-size:8px/.test(cells[0]), cells[0]);
  assert.ok(cells[1].includes('<span class="race-kind">一般戦</span>'), cells[1]);
  assert.ok(!cells[2].includes('race-kind'), cells[2]);
});
t('表示用のモジュールが届いていない間も、一覧は描ける（名前なし・グレードは出る）', () => {
  const ctx = ctxWith({ 8: { 1: { race_subtitle: '予選', race_grade_number: 1 } } });
  ctx._raceNameCellHtml = undefined;
  ctx._racesHead = undefined;
  ctx.openStadium('8');
  const cells = numCells(ctx._els.racesList.innerHTML);
  assert.strictEqual(cells.length, 1);
  assert.ok(!cells[0].includes('race-kind'));
  assert.strictEqual(ctx._els.racesTitle.innerHTML, '常滑 <span class="rh-grade grade-sg">SG</span>');
});

section('[レース一覧の見出し]');
t('場名・グレード・何日目・開催名', () => {
  const ctx = ctxWith({
    8: { 1: { race_subtitle: '予選', race_grade_number: 1, race_title: '第29回チャレンジカップ/G2レディースCC' } },
  });
  setDayLabel(ctx, 8, '5日目');
  ctx.openStadium('8');
  assert.strictEqual(
    noSite(ctx._els.racesTitle.innerHTML),
    '常滑 <span class="rh-grade grade-sg">SG</span><span class="rh-day">5日目</span>' +
      '<div class="rh-title">第29回チャレンジカップ/G2レディースCC</div>',
  );
});
t('グレードの印は、場カード用の class（画面の隅に固定される）を使わない', () => {
  const ctx = ctxWith({ 8: { 1: { race_grade_number: 2 } } });
  ctx.openStadium('8');
  assert.ok(!/stadium-grade/.test(ctx._els.racesTitle.innerHTML), ctx._els.racesTitle.innerHTML);
  // .stadium-grade は position:absolute（場カードの右上）。見出しの印は別の class で、位置を固定しない
  assert.ok(/\.stadium-grade\{[^}]*position:absolute/.test(INDEX_HTML));
  const rule = /\.rh-grade\{([^}]*)\}/.exec(INDEX_HTML);
  assert.ok(rule, '.rh-grade の定義がある');
  assert.ok(!/position/.test(rule[1]), rule[1]);
});
t('一般の開催は「一般」と文字で出す（場カードでは出さない印）', () => {
  const ctx = ctxWith({ 20: { 1: { race_grade_number: 5, race_title: '日総希カップ' } } });
  ctx.openStadium('20');
  const h = ctx._els.racesTitle.innerHTML;
  assert.ok(h.includes('<span class="rh-grade grade-general">一般</span>'), h);
  assert.ok(/\.rh-grade\.grade-general\{[^}]*color:#[0-9A-Fa-f]{6}/.test(INDEX_HTML), '一般の印に色がある（透明のままにしない）');
});
t('最終日・中止は場カードと同じ class', () => {
  const a = ctxWith({ 8: { 12: { race_subtitle: '優勝戦' } } });
  setDayLabel(a, 8, '最終日', { final: true });
  a.openStadium('8');
  assert.ok(a._els.racesTitle.innerHTML.includes('<span class="rh-day day-final">最終日</span>'), a._els.racesTitle.innerHTML);
  const b = ctxWith({ 9: { 1: {} } });
  setDayLabel(b, 9, '中止', { cancelled: true });
  b.openStadium('9');
  assert.ok(b._els.racesTitle.innerHTML.includes('<span class="rh-day day-cancel">中止</span>'), b._els.racesTitle.innerHTML);
});
t('何日目・開催名が分からなければ出さない / 開催名は escape する', () => {
  const a = ctxWith({ 8: { 1: {} } });
  a.openStadium('8');
  assert.strictEqual(noSite(a._els.racesTitle.innerHTML), '常滑 <span class="rh-grade grade-general">一般</span>');
  const b = ctxWith({ 8: { 1: { race_title: '<b>杯</b>' } } });
  b.openStadium('8');
  assert.ok(b._els.racesTitle.innerHTML.includes('<div class="rh-title">&lt;b&gt;杯&lt;/b&gt;</div>'), b._els.racesTitle.innerHTML);
});
t('開催名・グレードはいちばん若い R の行から', () => {
  const ctx = ctxWith({ 8: { 10: { race_title: '後ろ', race_grade_number: 5 }, 2: { race_title: '先頭', race_grade_number: 3 } } });
  ctx._racesHead('8');
  const h = ctx._els.racesTitle.innerHTML;
  assert.ok(h.includes('先頭') && !h.includes('後ろ'), h);
  assert.ok(h.includes('grade-g2'), h);
});
t('今日の racedata の日目も使う（開催日タブが無い時）', () => {
  const ctx = ctxWith({ 8: { 1: {} } });
  const today = ctx.todayStr();
  ctx.raceData = { race_date: today, racedata: [{ stadium: 9, day_label: '初日' }, { stadium: 8, day_label: '3日目' }, { stadium: 10, day: 2 }] };
  ctx._racesHead('8');
  assert.ok(ctx._els.racesTitle.innerHTML.includes('<span class="rh-day">3日目</span>'), ctx._els.racesTitle.innerHTML);
  ctx.raceData = { race_date: ctx.jstYmd(-1), racedata: [{ stadium: 8, day_label: '2日目' }] };
  ctx._racesHead('8');
  assert.ok(!/rh-day/.test(ctx._els.racesTitle.innerHTML), '前日の racedata は使わない');
});
t('先にレース一覧を開いていても、遅れて届く開催日タブで見出しの日目が入る', async () => {
  const ctx = ctxWith({ 8: { 1: { race_subtitle: '予選', race_title: 'テスト杯' } } });
  ctx.openStadium('8');
  assert.ok(!/rh-day/.test(ctx._els.racesTitle.innerHTML), '開いた時点では日目が分からない');
  const labels = { date: ctx.todayStr(), stadiums: { 8: { label: '4日目', final: false, cancelled: false } } };
  ctx.console = QUIET; // ほかのデータは取れない（網なし）ので、その警告は出さない
  const asked = [];
  ctx.fetch = (url) => {
    asked.push(String(url));
    return /data\/schedule\/day_labels\.json/.test(String(url))
      ? Promise.resolve({ ok: true, status: 200, json: async () => labels })
      : Promise.reject(new Error('no network'));
  };
  await ctx.loadDeferredData(null, null);
  assert.ok(asked.some((u) => /day_labels\.json/.test(u)), '開催日タブを取りに行っている');
  assert.ok(ctx._els.racesTitle.innerHTML.includes('<span class="rh-day">4日目</span>'), ctx._els.racesTitle.innerHTML);
  assert.ok(ctx._els.racesTitle.innerHTML.includes('テスト杯'));
});
t('レース一覧を開いていなければ、遅れて届くデータで見出しを書かない', async () => {
  const ctx = ctxWith({ 8: { 1: { race_title: 'テスト杯' } } });
  ctx.console = QUIET;
  ctx.fetch = () => Promise.reject(new Error('no network'));
  await ctx.loadDeferredData(null, null);
  assert.ok(!ctx._els.racesTitle || ctx._els.racesTitle.innerHTML === '', '場を開いていない');
});
t('番組表の無い場では何も書き換えない', () => {
  const ctx = ctxWith({ 8: { 1: {} } });
  ctx._els.racesTitle = fakeEl('racesTitle');
  ctx._els.racesTitle.innerHTML = 'そのまま';
  ctx._racesHead('24');
  assert.strictEqual(ctx._els.racesTitle.innerHTML, 'そのまま');
});

section('[結果一覧・まもなく締切]');
t('結果一覧の各行にもレース名', () => {
  const ctx = ctxWith({ 8: { 1: { race_subtitle: '予選' }, 12: { race_subtitle: '優勝戦' }, 5: {} } });
  const html = ctx._renderStadiumResultsHtml('8');
  const heads = html.match(/<div class="rl-head">.*?<\/div>/g) || [];
  assert.strictEqual(heads.length, 3);
  assert.ok(/<span class="rl-rn">1R<\/span><span class="rl-time">[^<]*<\/span><span class="race-kind">予選<\/span><\/div>/.test(heads[0]), heads[0]);
  assert.ok(!heads[1].includes('race-kind'), heads[1]);
  assert.ok(heads[2].includes('<span class="race-kind rk-final">優勝戦</span>'), heads[2]);
});
t('まもなく締切の帯: 優勝戦・準優勝戦の時だけ印', () => {
  const ctx = ctxWith({ 8: { 11: { race_subtitle: '準優勝戦' }, 12: { race_subtitle: '優勝戦' } }, 20: { 5: { race_subtitle: '一般戦' } } });
  // 3 レースとも締切まで 60 分以内にする
  const t0 = Date.now();
  const hm = (ms) => {
    const d = new Date(ms + 9 * 3600000);
    return (
      d.toISOString().slice(0, 10) + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ':00'
    );
  };
  ctx.programData[8][11].race_closed_at = hm(t0 + 10 * 60000);
  ctx.programData[8][12].race_closed_at = hm(t0 + 20 * 60000);
  ctx.programData[20][5].race_closed_at = hm(t0 + 30 * 60000);
  ctx._renderSoonStrip(t0);
  const rows = ctx._els.soonStrip.innerHTML.match(/<div class="soon-row".*?<\/div>/g) || [];
  assert.strictEqual(rows.length, 3, ctx._els.soonStrip.innerHTML);
  assert.ok(rows[0].includes('常滑 11R <span class="rk-chip rk-semi">準優勝戦</span>'), rows[0]);
  assert.ok(rows[1].includes('常滑 12R <span class="rk-chip rk-final">優勝戦</span>'), rows[1]);
  assert.ok(rows[2].includes('若松 5R</span>') && !rows[2].includes('rk-chip'), rows[2]);
});

section('[レース詳細]');
t('見出しの下に レース名・グレード・何日目・開催名', () => {
  const ctx = ctxWith({
    8: { 12: { race_subtitle: '準優勝戦', race_grade_number: 1, race_title: '第29回チャレンジカップ/G2レディースCC', race_distance: 1800 } },
  });
  setDayLabel(ctx, 8, '5日目');
  ctx.openRace('8', '12');
  assert.strictEqual(
    ctx._els.detailRaceInfo.innerHTML,
    '<span class="rk-chip rk-semi">準優勝戦</span><span class="rh-grade grade-sg">SG</span><span class="rh-day">5日目</span>' +
      '<span class="ri-title">第29回チャレンジカップ/G2レディースCC</span>',
  );
  assert.ok(ctx._els.detailTitle.innerHTML.startsWith('常滑 12R'), '見出しそのものは変えていない');
});
t('優勝戦は final、ほかの名前は plain の印', () => {
  const ctx = ctxWith({ 20: { 12: { race_subtitle: '優勝戦' }, 5: { race_subtitle: '進入固定戦隊' } } });
  assert.ok(ctx._raceInfoLineHtml('20', '12').startsWith('<span class="rk-chip rk-final">優勝戦</span>'));
  assert.ok(ctx._raceInfoLineHtml('20', '5').startsWith('<span class="rk-chip rk-plain">進入固定戦隊</span>'));
});
t('距離は 1800m 以外の時だけ出す', () => {
  const ctx = ctxWith({
    8: { 1: { race_subtitle: '予選', race_distance: 1800 }, 2: { race_subtitle: '予選', race_distance: 1200 }, 3: { race_subtitle: '予選', race_distance: null }, 4: { race_subtitle: '予選', race_distance: '1200' }, 5: { race_subtitle: '予選', race_distance: 'x' } },
  });
  assert.ok(!/ri-dist/.test(ctx._raceInfoLineHtml('8', '1')));
  assert.ok(ctx._raceInfoLineHtml('8', '2').includes('<span class="ri-dist">1200m</span>'));
  assert.ok(!/ri-dist/.test(ctx._raceInfoLineHtml('8', '3')), '距離なし');
  assert.ok(ctx._raceInfoLineHtml('8', '4').includes('<span class="ri-dist">1200m</span>'), '数字の文字列');
  assert.ok(!/ri-dist/.test(ctx._raceInfoLineHtml('8', '5')), '数字でない値は出さない');
});
t('レース名が無くても、開催名があればグレードと開催名は出す / どちらも無ければ空', () => {
  const ctx = ctxWith({ 8: { 1: { race_title: 'テスト杯', race_grade_number: 4 }, 2: {} } });
  assert.strictEqual(
    ctx._raceInfoLineHtml('8', '1'),
    '<span class="rh-grade grade-g3">G3</span><span class="ri-title">テスト杯</span>',
  );
  assert.strictEqual(ctx._raceInfoLineHtml('8', '2'), '');
  assert.strictEqual(ctx._raceInfoLineHtml('8', '9'), '', '番組表に無いレース');
  assert.strictEqual(ctx._raceInfoLineHtml('24', '1'), '', '番組表に無い場');
});
t('別のレースを開いたら書き直す（名前の無いレースでは前の内容を残さない）', () => {
  const ctx = ctxWith({ 8: { 11: { race_subtitle: '準優勝戦' }, 2: {} } });
  ctx.openRace('8', '11');
  assert.ok(ctx._els.detailRaceInfo.innerHTML.includes('準優勝戦'));
  ctx.openRace('8', '2');
  assert.strictEqual(ctx._els.detailRaceInfo.innerHTML, '');
});
t('名前・開催名は escape する', () => {
  const ctx = ctxWith({ 8: { 1: { race_subtitle: '<i>予選</i>', race_title: '"><script>' } } });
  const h = ctx._raceInfoLineHtml('8', '1');
  assert.ok(!/<i>|<script>/.test(h), h);
  assert.ok(h.includes('&lt;i&gt;予選&lt;/i&gt;') && h.includes('&lt;script&gt;'), h);
});

section('[index.html]');
t('レース詳細に置き場があり、空の間は出さない', () => {
  assert.ok(/<div id="detailRaceInfo"><\/div>/.test(INDEX_HTML));
  assert.ok(/#detailRaceInfo:empty\{display:none\}/.test(INDEX_HTML));
  // 見出し（タイトルと更新ボタンの行）の後・タブの前
  const i = INDEX_HTML.indexOf('id="detailRaceInfo"');
  assert.ok(INDEX_HTML.indexOf('id="oddsStaleMsg"') < i && i < INDEX_HTML.indexOf('class="detail-tabs"'));
});
t('レース名の行の高さは px で指定（単位なしだと高さが小数になり、下の部品がずれる）', () => {
  const kind = /\.race-kind\{([^}]*)\}/.exec(INDEX_HTML);
  assert.ok(kind && /line-height:\d+px/.test(kind[1]), kind && kind[1]);
  const info = /#detailRaceInfo\{([^}]*)\}/.exec(INDEX_HTML);
  assert.ok(info && /line-height:\d+px/.test(info[1]), info && info[1]);
  ['rk-chip', 'rh-grade', 'rh-day', 'rh-title'].forEach((c) => {
    const m = new RegExp('\\.' + c + '\\{([^}]*)\\}').exec(INDEX_HTML);
    assert.ok(m && /line-height:\d+px/.test(m[1]), c + ': ' + (m && m[1]));
  });
});
t('R の列は 4 文字のレース名（準優勝戦）が 1 行に入る幅', () => {
  const col = /\.race-table th\.race-col\{width:(\d+)px/.exec(INDEX_HTML);
  const kind = /\.race-kind\{[^}]*font-size:(\d+)px/.exec(INDEX_HTML);
  const pad = /\.race-table td\{padding:\d+px (\d+)px/.exec(INDEX_HTML);
  assert.ok(col && kind && pad);
  assert.ok(+col[1] - 2 * +pad[1] >= 4 * +kind[1], col[1] + 'px の列に ' + kind[1] + 'px × 4 文字');
  const rl = /\.result-row\{display:grid;grid-template-columns:(\d+)px/.exec(INDEX_HTML);
  assert.ok(rl && +rl[1] >= 4 * +kind[1], '結果一覧の 1 列目');
});
t('優勝戦・準優勝戦の色が定義されている', () => {
  assert.ok(/\.rk-final\{[^}]*background:#[0-9A-Fa-f]{6}[^}]*color:#[0-9A-Fa-f]{6}/.test(INDEX_HTML));
  assert.ok(/\.rk-semi\{[^}]*background:#[0-9A-Fa-f]{6}[^}]*color:#[0-9A-Fa-f]{6}/.test(INDEX_HTML));
});

runAll();
