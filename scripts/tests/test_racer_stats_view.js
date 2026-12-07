/**
 * レース詳細の長期集計 4 行（2026-11-20）
 *
 *   - data/db/racer_stats_view.json を初回だけ取得し、届くまでは何も足さない（描画を待たせない）
 *   - コース成績は展示の進入コースで引く（無ければ枠番）
 *   - 1 コースは逃げ率と負け方（差され / 捲られ…）、他コースは勝ち決まり手の内訳
 *   - 平均 ST と展示とのズレ（3 件以上）、F 回数、モーター 2 連対率（場 × 番号）
 *   - 2026-12-08: 日和式の評価（SS〜C）。集計の作り直しが済んだ時 (window.ranked) だけ、出走表の上に評価の表
 *     （選手を縦・評価を横。日和の画面と同じ形）を出す。枠 = このレースのコース（展示の進入、無ければ枠番）。
 *     印は SS / S / A / B / C だけ。出走表の中には印を付けない（読みにくい）
 *
 *   node scripts/tests/test_racer_stats_view.js
 */

'use strict';

const assert = require('assert');
const { makeCtx } = require('./_vm_harness');

let pass = 0, fail = 0;
const pending = [];
function t(name, fn) {
  pending.push(async () => {
    try { await fn(); console.log('  PASS:', name); pass++; }
    catch (e) { console.log('  FAIL:', name, '\n    ', e.message); fail++; }
  });
}

const VIEW = {
  window: { racer_months: 12, motor_months: 6 },
  racers: {
    4001: { c: { 1: [20, 12, 15, 17], 2: [5, 1, 2, 3] }, kw: { 1: { 1: 11, 5: 1 } }, l1: { 2: 4, 3: 2 }, st: [0.14, 40, 1, 0], sz: [0.03, 0.05, 10] },
    4002: { c: { 2: [10, 2, 4, 6] }, kw: { 2: { 2: 2 } }, st: [0.16, 30, 0, 0], sz: [-0.01, 0.04, 2] },
    4003: { c: { 3: [8, 0, 1, 3] }, st: [0.18, 8, 0, 0] },
    4004: { c: { 4: [6, 4, 4, 5] }, kw: { 4: { 3: 1, 4: 3 } } },
  },
  motors: { 15: { 33: [50, 10, 22, 30] } },
};

// 2026-12-08: 評価つきの集計（scripts/aggregate_racer_stats.py の build_view が ranked の時に出す形）
const RANKED = {
  window: { racer_months: 12, motor_months: 6, ranked: true, rank_days: 333 },
  racers: {
    4001: {
      c: { 1: [20, 12, 15, 17], 2: [5, 1, 2, 3] }, kw: { 1: { 1: 11 } }, st: [0.14, 40, 1, 0], sz: [0.03, 0.05, 10],
      w: [6.12, 'A'], cw: { 1: [7.05, 'S'], 2: [5.4, null] }, cst: { 1: [0.13, 'SS'], 2: [0.16, 'B'] },
      sr: 'S', zr: 'C', ex: [12, 7, 'A'],
    },
    4002: { c: { 2: [10, 2, 4, 6] }, st: [0.16, 30, 0, 0], w: [4.5, null], cw: { 2: [4.5, null] }, ex: [3, 0, null], sr: ['S'] },
    4003: { c: { 3: [8, 0, 1, 3] }, st: [0.18, 8, 0, 0], w: [3.3, '<img src=x>'], cw: { 3: [3.3, 'X'] }, sr: 'toString' },
    4004: { c: { 4: [9, 0, 1, 2] }, w: ['6.1', 'A'], ex: ['3', 1, 'A'] },
  },
  motors: { 15: { 33: [50, 10, 22, 30, 'SS'], 12: [9, 1, 2, 3] } },
};

function setup(view) {
  const ctx = makeCtx();
  let calls = 0;
  ctx.fetch = (url) => {
    // アプリの起動の取得（番組表など。時間が経つと timer で走る）は、届かなかったことにする
    if (!String(url).includes('data/db/racer_stats_view.json')) return Promise.resolve({ ok: false, status: 404 });
    calls++;
    return Promise.resolve({ ok: true, json: () => Promise.resolve(view || VIEW) });
  };
  const boatMap = {};
  [1, 2, 3, 4, 5, 6].forEach((b) => { boatMap[b] = { racer_boat_number: b, racer_number: 4000 + b, racer_assigned_motor_number: b === 1 ? 33 : 99 }; });
  return { ctx, boatMap, calls: () => calls };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
// 見出し (th) が label の行の <tr>…</tr>
function rowWith(html, label) {
  const end = html.indexOf('<th>' + label + '</th></tr>');
  assert.ok(end >= 0, '行が無い: ' + label);
  const start = html.lastIndexOf('<tr', end);
  return html.slice(start, end);
}
const GROUP = '<tr class="dt-group"><td colspan="7">直近 12 か月の成績（当アプリの集計）</td></tr>';

t('初回は空文字で取得を始め、届いた後は集計の行を返す（取得は 1 回だけ）', async () => {
  const s = setup();
  assert.strictEqual(s.ctx._racerStatsRows(s.boatMap, {}, 15), '');
  s.ctx._racerStatsRows(s.boatMap, {}, 15);
  await tick(); await tick(); await tick();
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.strictEqual(s.calls(), 1);
  assert.ok(html.startsWith(GROUP), '期間は見出しの行に 1 回だけ: ' + html.slice(0, 120));
  ['<th>コース<br>成績</th>', '<th>決まり手</th>', '<th>平均ST</th>', '<th>展示比</th>', 'モーター'].forEach((k) => assert.ok(html.includes(k), k));
  assert.ok(!html.includes('12か月</span></th>'), '行ごとの「12か月」は無くした');
});

t('1 コース: 1着率・逃げ率・負け方、モーター 2連率', async () => {
  const s = setup();
  s.ctx._racerStatsRows(s.boatMap, {}, 15);
  await tick(); await tick(); await tick();
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(html.includes('<td>60%<br><span class="fs-9">2連75% (20)</span></td>'), '1 号艇のコース成績');
  assert.ok(html.includes('逃げ 55%<br><span class="dt-s">差され 20%<br>捲られ 10%</span>'), '逃げ率と負け方（1 行に 1 つ。数の前の空白で折り返す）');
  assert.ok(html.includes('<td>44%<br><span class="fs-9">(50)</span></td>'), 'モーター 22/50');
  assert.ok(rowWith(html, '平均ST').startsWith('<tr><td>0.14<br><span style="color:var(--danger);font-size:11px">F1</span></td>'), '平均 ST と F 回数');
  assert.ok(rowWith(html, '展示比').startsWith('<tr><td>+0.03</td>'), '展示比は別の行');
  assert.ok(/F1<\/span>/.test(html), 'F 回数');
});

t('他コースは勝ち決まり手、展示ズレは 3 件未満なら出さない', async () => {
  const s = setup();
  s.ctx._racerStatsRows(s.boatMap, {}, 15);
  await tick(); await tick(); await tick();
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(html.includes('<td><span class="dt-s">差し 2</span></td>'), '2 号艇');
  assert.ok(!html.includes('-0.01'), 'n=2 のズレを出した');
  assert.strictEqual(rowWith(html, '展示比').split('<td>-</td>').length - 1, 5, '展示比は 1 号艇だけ');
  assert.ok(html.includes('<td>勝ちなし</td>'), '3 号艇');
  assert.ok(html.includes('<td><span class="dt-s">捲り差し 3<br>まくり 1</span></td>'), '4 号艇: 多い順・まくり差しは「捲り差し」');
});

t('進入コースは展示の値で引く（前付けで 2 号艇が 1 コース）', async () => {
  const s = setup();
  s.ctx._racerStatsRows(s.boatMap, {}, 15);
  await tick(); await tick(); await tick();
  // 1 号艇が 2 コースに出た: 4001 の 2 コース成績 (5 走 1 勝) を引く
  const html = s.ctx._racerStatsRows(s.boatMap, { 1: { racer_course_number: 2 }, 2: { racer_course_number: 1 } }, 15);
  assert.ok(html.includes('<td>20%<br><span class="fs-9">2連40% (5)</span></td>'), html.slice(0, 300));
});

async function loaded(view) {
  const s = setup(view);
  s.ctx._racerStatsRows(s.boatMap, {}, 15);
  await tick(); await tick(); await tick();
  return s;
}

t('評価なし (ranked でない) の集計: 評価の表も、出走表の中の印も出さない', async () => {
  const s = await loaded();
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(!html.includes('<th>勝率'), '勝率の行');
  assert.ok(!html.includes('展示<br>信頼'), '展示信頼の行');
  assert.ok(!html.includes('ev-pill') && !html.includes('class="rk'), '印');
  assert.strictEqual(s.ctx._racerRankTable(s.boatMap, {}, 15, [], {}), '');
});

t('作り直しの途中の印 (ranked: false) が付いた集計も、評価の表を出さない', async () => {
  const half = JSON.parse(JSON.stringify(RANKED));
  half.window.ranked = false;
  const s = await loaded(half);
  assert.strictEqual(s.ctx._racerRankTable(s.boatMap, {}, 15, [], {}), '');
  // 印は true だけ（"true" や 1 は、壊れた集計とみなす）
  s.ctx._racerStatsView.window.ranked = 'true';
  assert.strictEqual(s.ctx._racerRankTable(s.boatMap, {}, 15, [], {}), '');
  s.ctx._racerStatsView.window.ranked = 1;
  assert.strictEqual(s.ctx._racerRankTable(s.boatMap, {}, 15, [], {}), '');
  s.ctx._racerStatsView.window.ranked = false;
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(rowWith(html, '平均ST').startsWith('<tr><td>0.14<br><span style="color:var(--danger)'), '平均 ST の値は出す（印なし）');
  assert.ok(rowWith(html, '展示比').startsWith('<tr><td>+0.03</td>'), '展示比の値は出す（印なし）');
});

t('評価のある集計でも、出走表の行には印も勝率・展示信頼の行も足さない（評価は上の表）', async () => {
  const s = await loaded(RANKED);
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(html.startsWith(GROUP + '<tr><td>'), html.slice(0, 200));
  assert.ok(!html.includes('ev-pill') && !html.includes('class="rk'), '印');
  assert.ok(!html.includes('<th>勝率') && !html.includes('展示<br>信頼'), '勝率・展示信頼の行');
  assert.ok(!html.includes('枠0.'), '枠平 ST の値');
  assert.ok(rowWith(html, '平均ST').startsWith('<tr><td>0.14<br><span style="color:var(--danger);font-size:11px">F1</span></td><td>0.16</td>'), html);
  assert.ok(rowWith(html, '展示比').startsWith('<tr><td>+0.03</td><td>-</td>'), '展示比の行');
  assert.strictEqual(s.ctx._racerStatsRows.length, 3);
});

// 評価の表の行（艇番 bn の <tr>…</tr>）とセル
function evRow(html, bn) {
  const start = html.indexOf('<tr><td class="ev-waku ev-w' + bn + '">');
  assert.ok(start >= 0, '行が無い: ' + bn);
  return html.slice(start, html.indexOf('</tr>', start) + 5);
}
function evCells(row) {
  // 枠・選手の後の評価のセル（7 つ。欠場の艇はつないだ 1 つ）
  return row.split(/<td(?: [^>]*)?>/).slice(3).map((c) => c.replace(/<\/td>(<\/tr>)?$/, ''));
}
const EV_HEAD_OPEN = '<button type="button" class="ev-head" id="evHead" data-action="evToggle" aria-expanded="true" aria-controls="evBody">評価<span class="sec-hint">SS〜C・直近 12 か月の集計</span><span class="ev-fold" id="evFold">たたむ ▴</span></button><div class="ev-body" id="evBody"><div class="ev-wrap"><table class="ev-table">';
const pill = (x) => '<span class="ev-pill ev-' + x.toLowerCase() + '">' + x + '</span>';
const NONE = '<span class="ev-none">-</span>';
function richBoats() {
  const bm = {};
  [1, 2, 3, 4, 5, 6].forEach((b) => {
    bm[b] = {
      racer_boat_number: b, racer_number: 4000 + b, racer_name: '選手　' + b + '号', racer_branch_name: '福岡',
      racer_class_number: b, racer_age: 30 + b, racer_assigned_motor_number: b === 1 ? 33 : 99,
    };
  });
  return bm;
}

t('評価の表: 見出し（日和の画面と同じ並び）と、1 号艇の行（印 6 つと展示信頼の率）', async () => {
  const s = await loaded(RANKED);
  const html = s.ctx._racerRankTable(richBoats(), {}, 15, [], {});
  assert.ok(html.startsWith(EV_HEAD_OPEN), html.slice(0, 300));
  const heads = html.slice(html.indexOf('<thead>'), html.indexOf('</thead>')).match(/<th[^>]*>.*?<\/th>/g).map((h) => h.replace(/<[^>]+>/g, ''));
  assert.deepStrictEqual(heads, ['枠', '登番/支部/級/年齢選手名', '勝率', '平均ST', '枠勝率', '枠平ST', 'STズレ', '展示信頼', 'モーター']);
  const r1 = evRow(html, 1);
  assert.ok(r1.includes('<td class="ev-name racer-link" role="button" tabindex="0" data-action="openRacer" data-arg-id="4001">'), '選手を押すと選手ページ');
  assert.ok(r1.includes('<span class="ev-meta"><i>4001/</i><wbr><i>福岡/</i><wbr><i>A1/</i><wbr><i>31歳</i></span>'), r1);
  assert.ok(r1.includes('<i>選手</i> <i>1号</i></span>'), '名前は姓と名の間でだけ折り返す: ' + r1);
  assert.deepStrictEqual(evCells(r1), [
    pill('A'), // 勝率
    pill('S'), // 平均 ST
    pill('S'), // 枠勝率（1 コース）
    pill('SS'), // 枠平 ST（1 コース）
    pill('C'), // ST ズレ
    pill('A') + '<span class="ev-sub">58.3%</span>', // 展示信頼 7/12
    pill('SS'), // モーター（場 15 の 33 号機）
  ]);
});

t('評価の表: 評価の無い所は「-」、回数の少ない展示信頼は率と回数を薄く', async () => {
  const s = await loaded(RANKED);
  const html = s.ctx._racerRankTable(richBoats(), {}, 15, [], {});
  // 4002: 勝率・枠勝率の評価なし、ST・ズレの評価なし、展示 1 番 3 回で 1 着 0、モーター 99 は集計なし
  assert.deepStrictEqual(evCells(evRow(html, 2)), [NONE, NONE, NONE, NONE, NONE, '<span class="ev-sub ev-few">0%<br>3回</span>', NONE]);
  // 4005: 集計に居ない選手
  assert.deepStrictEqual(evCells(evRow(html, 5)), [NONE, NONE, NONE, NONE, NONE, NONE, NONE]);
});

t('評価の表: 枠は展示の進入コースで引く（前付けで 1 号艇が 2 コース）', async () => {
  const s = await loaded(RANKED);
  const html = s.ctx._racerRankTable(richBoats(), { 1: { racer_course_number: 2 }, 2: { racer_course_number: 1 } }, 15, [], {});
  const c = evCells(evRow(html, 1));
  assert.strictEqual(c[2], NONE, '枠勝率: 4001 の 2 コースは評価なし');
  assert.strictEqual(c[3], pill('B'), '枠平 ST: 4001 の 2 コース');
  const html2 = s.ctx._racerRankTable(richBoats(), { 1: { racer_course_number: 9 } }, 15, [], {});
  assert.strictEqual(evCells(evRow(html2, 1))[3], pill('SS'), '範囲外の進入は艇番');
});

t('評価の表: 印は SS / S / A / B / C だけ・外から来た文字は escape・数でない回数は出さない', async () => {
  const s = await loaded(RANKED);
  const bm = richBoats();
  bm[3].racer_name = '<img src=x onerror=1>';
  bm[3].racer_branch_name = '<b>x</b>';
  bm[3].racer_age = 'abc';
  bm[3].racer_class_number = 9;
  const html = s.ctx._racerRankTable(bm, {}, 15, [], {});
  assert.ok(!html.includes('<img') && !html.includes('<b>x') && !html.includes('toString'), html);
  const r3 = evRow(html, 3);
  assert.ok(r3.includes('<i>&lt;b&gt;x&lt;/b&gt;/</i>') && r3.includes('<i>-/</i><wbr><i>-</i></span>'), '支部は escape・級と年齢の無い時は「-」: ' + r3);
  assert.deepStrictEqual(evCells(r3).slice(0, 3), [NONE, NONE, NONE], '<img…> / toString / X は印にしない');
  const c4 = evCells(evRow(html, 4));
  assert.strictEqual(c4[0], pill('A'), '勝率の値が文字でも印は出す（印は集計が決めた文字）');
  assert.strictEqual(c4[5], NONE, '回数が文字の展示信頼は出さない');
});

t('評価の表: 欠場の艇は評価の欄をつないで「欠場」・名前に線、お気に入りは ★', async () => {
  const s = await loaded(RANKED);
  const html = s.ctx._racerRankTable(richBoats(), {}, 15, [2], { 4001: 1 });
  const r2 = evRow(html, 2);
  assert.ok(r2.endsWith('<td colspan="7" class="ev-out"><span class="absent-tag">欠場</span></td></tr>'), r2);
  assert.ok(r2.includes('<span class="ev-nm ev-absent">'), r2);
  assert.ok(!r2.includes('ev-pill'), '欠場の艇に印を出さない');
  assert.ok(evRow(html, 1).includes('<span class="fav-mark" data-fav-mark="4001">★</span>'), 'お気に入り');
  assert.ok(evRow(html, 3).includes('<span class="fav-mark" data-fav-mark="4003" hidden>★</span>'), 'お気に入りでない選手は隠す（★ を押すと出る）');
  const rows = html.match(/<tr><td class="ev-waku/g);
  assert.strictEqual(rows.length, 6);
});

t('評価の表: 展示信頼の率（100% / 0% / 数の食い違い）', async () => {
  const v = JSON.parse(JSON.stringify(RANKED));
  v.racers[4001].ex = [10, 10, 'SS'];
  v.racers[4002].ex = [3, 5, null];
  v.racers[4003] = { ex: [0, 0, null] };
  v.racers[4004] = { ex: [10, 0, 'C'] };
  v.racers[4005] = { ex: [3, 1, 'toString'] };
  v.racers[4006] = { ex: [3, '1', 'A'] };
  const s = await loaded(v);
  const html = s.ctx._racerRankTable(richBoats(), {}, 15, [], {});
  const ex = (bn) => evCells(evRow(html, bn))[5];
  assert.strictEqual(ex(1), pill('SS') + '<span class="ev-sub">100%</span>');
  assert.strictEqual(ex(2), NONE, '1 着が 1 番の回数より多い');
  assert.strictEqual(ex(3), NONE, '1 番になったことが無い');
  assert.strictEqual(ex(4), pill('C') + '<span class="ev-sub">0%</span>');
  assert.strictEqual(ex(5), '<span class="ev-sub ev-few">33.3%<br>3回</span>', '評価の文字が正しくない時は、評価なしと同じ');
  assert.strictEqual(ex(6), NONE, '1 着の数が文字');
});

t('評価の表: 期間は集計の値（見出しと注記）・racers の無い集計は表を出さない', async () => {
  const v = JSON.parse(JSON.stringify(RANKED));
  v.window.racer_months = 9;
  const s = await loaded(v);
  const html = s.ctx._racerRankTable(richBoats(), {}, 15, [], {});
  assert.ok(html.includes('SS〜C・直近 9 か月の集計') && html.includes('当アプリの集計（直近 9 か月の確定結果）'), html.slice(0, 120));
  s.ctx._racerStatsView = { window: { ranked: true }, motors: {} };
  assert.strictEqual(s.ctx._racerRankTable(richBoats(), {}, 15, [], {}), '');
});

t('評価の表: 見方（たたんだ注記）', async () => {
  const s = await loaded(RANKED);
  const html = s.ctx._racerRankTable(richBoats(), {}, 15, [], {});
  const note = html.slice(html.indexOf('<details class="ev-help">'));
  assert.ok(note.startsWith('<details class="ev-help"><summary>評価の見方</summary><div class="ev-note">'), note.slice(0, 80));
  ['SS 上位 3%', '「-」は出走が少なく評価なし', '着順点', '枠: このレースのコース', 'STズレ', '展示信頼', '初卸から', '予想の計算には使っていません'].forEach((k) => assert.ok(note.includes(k), k));
  assert.ok(note.endsWith('</div></details></div>'), '注記まで、たためる入れ物の中');
});

// たためる入れ物: 見出しのボタンで開閉し、開閉は端末に覚える（描き直しても・次に開いても同じ）
function fakeFoldDom(s) {
  const els = {
    evBody: { hidden: false },
    evHead: { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } },
    evFold: { textContent: '' },
  };
  s.ctx.document.getElementById = (id) => els[id] || null;
  return els;
}

t('評価の表: 見出しを押すと たたむ / ひらく（その場で切り替え、端末に覚える）', async () => {
  const s = await loaded(RANKED);
  assert.ok(s.ctx._racerRankTable(richBoats(), {}, 15, [], {}).startsWith(EV_HEAD_OPEN), '既定は開く');
  const els = fakeFoldDom(s);
  s.ctx.ACTION_HANDLERS.evToggle();
  assert.strictEqual(els.evBody.hidden, true);
  assert.strictEqual(els.evHead.attrs['aria-expanded'], 'false');
  assert.strictEqual(els.evFold.textContent, 'ひらく ▾');
  assert.strictEqual(s.ctx.localStorage.getItem('boatrace_ev_open'), 'false');
  // 描き直しても、たたんだまま（定期の更新・集計が届いた時）
  const folded = s.ctx._racerRankTable(richBoats(), {}, 15, [], {});
  assert.ok(folded.startsWith('<button type="button" class="ev-head" id="evHead" data-action="evToggle" aria-expanded="false" aria-controls="evBody">'), folded.slice(0, 160));
  assert.ok(folded.includes('<span class="ev-fold" id="evFold">ひらく ▾</span></button><div class="ev-body" id="evBody" hidden><div class="ev-wrap">'), folded.slice(0, 400));
  s.ctx._evToggle();
  assert.strictEqual(els.evBody.hidden, false);
  assert.strictEqual(els.evHead.attrs['aria-expanded'], 'true');
  assert.strictEqual(els.evFold.textContent, 'たたむ ▴');
  assert.strictEqual(s.ctx.localStorage.getItem('boatrace_ev_open'), 'true');
  assert.ok(s.ctx._racerRankTable(richBoats(), {}, 15, [], {}).startsWith(EV_HEAD_OPEN));
});

t('評価の表: 端末に書けない時（容量・プライベートモード）も、開いている間は開閉を保つ', async () => {
  const s = await loaded(RANKED);
  s.ctx.localStorage.setItem = () => { throw new Error('denied'); };
  fakeFoldDom(s);
  s.ctx._evToggle();
  const html = s.ctx._racerRankTable(richBoats(), {}, 15, [], {});
  assert.ok(html.includes('aria-expanded="false"') && html.includes('id="evBody" hidden>'), '描き直してもたたんだまま: ' + html.slice(0, 300));
});

t('評価の表: 次にアプリを開いた時も、覚えた開閉のまま（読めない値は開く）', async () => {
  const s = setup(RANKED);
  s.ctx.localStorage.setItem('boatrace_ev_open', 'false');
  s.ctx._racerStatsRows(s.boatMap, {}, 15);
  await tick(); await tick(); await tick();
  const html = s.ctx._racerRankTable(richBoats(), {}, 15, [], {});
  assert.ok(html.includes('aria-expanded="false"') && html.includes('<div class="ev-body" id="evBody" hidden>'), html.slice(0, 400));
  for (const raw of ['abc', '"x"', '0', 'null']) {
    const s2 = setup(RANKED);
    s2.ctx.localStorage.setItem('boatrace_ev_open', raw);
    s2.ctx._racerStatsRows(s2.boatMap, {}, 15);
    await tick(); await tick(); await tick();
    assert.ok(s2.ctx._racerRankTable(richBoats(), {}, 15, [], {}).startsWith(EV_HEAD_OPEN), '読めない値 ' + raw + ' は開く');
  }
});

function renderBoats(s, absent) {
  const els = {};
  s.ctx.document.getElementById = (id) => els[id] || (els[id] = { innerHTML: '', style: {} });
  const race = {
    boats: [1, 2, 3, 4, 5, 6].map((b) => ({
      racer_boat_number: b, racer_number: 4000 + b, racer_name: '選手' + b,
      racer_assigned_motor_number: b === 1 ? 33 : 12, racer_assigned_motor_top_2_percent: 45.2,
    })),
  };
  s.ctx._renderRaceDetailBoats({ race, preview: null, pred: null, rdForRace: null, absent: absent || [], sid: 15 });
  return els.detailBoats.innerHTML;
}

t('レース詳細: 評価の表は出走表の上（評価のある時だけ）、出走表のモーターには印を付けない', async () => {
  const html = renderBoats(await loaded(RANKED), [3]);
  const at = (k) => html.indexOf(k);
  assert.ok(html.startsWith('<button type="button" class="ev-head"'), html.slice(0, 80));
  assert.ok(at('</details>') < at('<div class="section-title">出走表'), '評価の表 → 出走表の順');
  assert.ok(html.includes('<b>33</b><br><span class="fs-9">45.2%</span></td>'), '出走表のモーターは印なし');
  assert.ok(evRow(html, 3).includes('class="ev-out"'), '欠場は ctx.absent');
  assert.ok(html.endsWith('</table></div>'), '出走表の下に注記を足さない');
  // 2026-12-08: 全国・当地の 2 連率は「2連:」を見出しへ（6 艇を 1 画面に入れる）
  assert.ok(html.includes('<th>全国勝率<br>2連率</th>') && html.includes('<th>当地勝率<br>2連率</th>'));
  assert.ok(!html.includes('2連:'), '「2連:」はセルに書かない');
  assert.ok(html.includes('<span class="dt-me">') && !html.includes('font-size:11px;color:var(--text-sub)'), 'モーター評価の言葉は class（幅 320 で小さくする）');
  const plain = renderBoats(await loaded());
  assert.ok(plain.startsWith('<div class="section-title">出走表'), '評価の無い集計: 評価の表なし');
  assert.ok(!plain.includes('ev-') && !plain.includes('class="rk'), plain.slice(0, 200));
});

t('index.html: 出走表は画面の幅に 6 艇を並べる（横に動かさない）・縦に積む部品の line-height は px', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  const rule = (sel) => {
    const m = new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}').exec(css);
    assert.ok(m, 'CSS が無い: ' + sel);
    return m[1];
  };
  const table = rule('.detail-table');
  assert.ok(/width:100%/.test(table) && /table-layout:fixed/.test(table), table);
  const td = rule('.detail-table td');
  assert.ok(!/min-width/.test(td) && !/white-space:nowrap/.test(td), '列の幅を押し広げない: ' + td);
  assert.ok(/word-break:keep-all/.test(td) && /line-height:\d+px/.test(td), td);
  const th = rule('.detail-table th');
  assert.ok(/width:44px/.test(th) && !/min-width/.test(th) && /line-height:\d+px/.test(th), th);
  assert.ok(/line-height:\d+px/.test(rule('.dt-s')));
  assert.ok(/\.dt-group td\{/.test(css), '見出しの行');
  assert.ok(/@media \(max-width:359px\)\{\.detail-table td\{font-size:10px;line-height:\d+px\}/.test(css), '幅 320 では少し小さい字');
});

t('index.html: 評価の表（画面の幅に収める・縦に積む部品の line-height は px・印の色・古い小さな印は無い）', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  const rule = (sel) => {
    const m = new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}').exec(css);
    assert.ok(m, 'CSS が無い: ' + sel);
    return m[1];
  };
  const table = rule('.ev-table');
  assert.ok(/width:100%/.test(table) && /table-layout:fixed/.test(table) && !/min-width/.test(table), table);
  assert.ok(/overflow-x:auto/.test(rule('.ev-wrap')), '収まらない時も画面を横に広げない');
  assert.ok(/width:auto/.test(rule('.ev-table .ev-name')), '選手の列が残りの幅');
  ['.ev-table th', '.ev-table td', '.ev-meta', '.ev-nm', '.ev-sub', '.ev-note'].forEach((sel) => assert.ok(/line-height:\d+px/.test(rule(sel)), sel));
  const p = rule('.ev-pill');
  assert.ok(/width:\d+px/.test(p) && /height:\d+px/.test(p) && /line-height:\d+px/.test(p) && /box-sizing:border-box/.test(p), p);
  // 印の色: 白い字は濃い地（SS・S）、A は濃い字、B・C は枠つき
  assert.ok(/color:#FFFFFF/.test(rule('.ev-ss')) && /color:#FFFFFF/.test(rule('.ev-s')) && /color:#3E2700/.test(rule('.ev-a')));
  assert.ok(/border:1px solid/.test(rule('.ev-b')) && /border:1px solid/.test(rule('.ev-c')));
  for (let b = 1; b <= 6; b++) assert.ok(/background:#[0-9A-F]{6}/.test(rule('.ev-w' + b)), '枠の色 ' + b);
  assert.ok(/white-space:nowrap/.test(rule('.ev-meta i,.ev-nm i')), '登番/支部/級/年齢と名前は区切りでだけ折り返す');
  assert.ok(/@media \(max-width:359px\)\{[^@]*\.ev-nm\{[^}]*white-space:normal[^}]*\}\.ev-meta\{white-space:normal\}/.test(css), '幅 320 では名前と登番などを折り返す（切らない）');
  assert.ok(!/\.rk\{/.test(css) && !/\.rk-ss\{/.test(css) && !/\.rk-note\{/.test(css), '出走表の中の小さな印の CSS は消した');
  const head = rule('.ev-head');
  assert.ok(/width:100%/.test(head) && /border:0/.test(head) && /border-bottom:2px solid/.test(head) && /background:none/.test(head), '見出しのボタンは、ほかの見出しと同じ見た目: ' + head);
  assert.ok(/min-height:\d+px/.test(head) && /line-height:\d+px/.test(head) && /cursor:pointer/.test(head), head);
  assert.ok(/margin-left:auto/.test(rule('.ev-fold')) && /white-space:nowrap/.test(rule('.ev-fold')), '「たたむ / ひらく」は右端');
  assert.ok(!/\.ev-body\{[^}]*display:/.test(css), 'hidden で隠せる（display を上書きしない）');
});

(async () => {
  for (const run of pending) await run();
  console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
  process.exit(fail);
})();
