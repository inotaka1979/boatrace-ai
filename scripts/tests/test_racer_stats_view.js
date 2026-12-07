/**
 * レース詳細の長期集計 4 行（2026-11-20）
 *
 *   - data/db/racer_stats_view.json を初回だけ取得し、届くまでは何も足さない（描画を待たせない）
 *   - コース成績は展示の進入コースで引く（無ければ枠番）
 *   - 1 コースは逃げ率と負け方（差され / 捲られ…）、他コースは勝ち決まり手の内訳
 *   - 平均 ST と展示とのズレ（3 件以上）、F 回数、モーター 2 連対率（場 × 番号）
 *   - 2026-12-08: 日和式の評価（SS〜C）。集計の作り直しが済んだ時 (window.ranked) だけ、勝率・展示信頼の行と
 *     評価の印を出す。枠 = このレースのコース（展示の進入、無ければ枠番）。印は SS / S / A / B / C だけ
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
    4002: { c: { 2: [10, 2, 4, 6] }, st: [0.16, 30, 0, 0], w: [4.5, null], cw: { 2: [4.5, null] }, ex: [3, 0, null] },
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

t('初回は空文字で取得を始め、届いた後は 4 行を返す（取得は 1 回だけ）', async () => {
  const s = setup();
  assert.strictEqual(s.ctx._racerStatsRows(s.boatMap, {}, 15), '');
  s.ctx._racerStatsRows(s.boatMap, {}, 15);
  await tick(); await tick(); await tick();
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.strictEqual(s.calls(), 1);
  ['コース<br>成績', '決まり手', 'ST傾向', 'モーター'].forEach((k) => assert.ok(html.includes(k), k));
});

t('1 コース: 1着率・逃げ率・負け方、モーター 2連率', async () => {
  const s = setup();
  s.ctx._racerStatsRows(s.boatMap, {}, 15);
  await tick(); await tick(); await tick();
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(html.includes('<td>60%<br><span class="fs-9">2連75% (20)</span></td>'), '1 号艇のコース成績');
  assert.ok(html.includes('逃げ55%<br><span class="fs-9">差され20%<br>捲られ10%</span>'), '逃げ率と負け方（1 行に 1 つ）');
  assert.ok(html.includes('<td>44%<br><span class="fs-9">(50)</span></td>'), 'モーター 22/50');
  assert.ok(html.includes('0.14<br><span class="fs-9">展示比+0.03</span>'), 'ST と展示比');
  assert.ok(/F1<\/span>/.test(html), 'F 回数');
});

t('他コースは勝ち決まり手、展示ズレは 3 件未満なら出さない', async () => {
  const s = setup();
  s.ctx._racerStatsRows(s.boatMap, {}, 15);
  await tick(); await tick(); await tick();
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(html.includes('<td>差し2</td>'), '2 号艇');
  assert.ok(!html.includes('展示比-0.01'), 'n=2 のズレを出した');
  assert.ok(html.includes('<td>勝ちなし</td>'), '3 号艇');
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

t('評価なし (ranked でない) の集計: 勝率・展示信頼の行も印も出さない、注記もモーターの印も出さない', async () => {
  const s = await loaded();
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(!html.includes('<th>勝率'), '勝率の行');
  assert.ok(!html.includes('展示<br>信頼'), '展示信頼の行');
  assert.ok(!html.includes('class="rk '), '印');
  assert.strictEqual(s.ctx._racerRankNote(), '');
  assert.strictEqual(s.ctx._motorRankBadge(15, 33), '');
});

t('作り直しの途中の印 (ranked: false) が付いた集計も、評価を出さない', async () => {
  const half = JSON.parse(JSON.stringify(RANKED));
  half.window.ranked = false;
  const s = await loaded(half);
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(!html.includes('<th>勝率') && !html.includes('class="rk '), html.slice(0, 200));
  assert.ok(!html.includes('枠0.') && !html.includes('展示<br>信頼'), '枠平 ST・展示信頼も出さない');
  assert.ok(html.includes('<td>0.14<br><span class="fs-9">展示比+0.03</span><br>'), '前からの ST の欄はそのまま');
  assert.strictEqual(s.ctx._motorRankBadge(15, 33), '');
});

t('勝率の行: 全コースの勝率と枠（このレースのコース）の勝率、それぞれの印', async () => {
  const s = await loaded(RANKED);
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(html.startsWith('<tr><td><b>6.12</b><span class="rk rk-a">A</span><br><span class="fs-9">枠7.05</span><span class="rk rk-s">S</span></td>'), html.slice(0, 220));
  assert.ok(html.includes('<td><b>4.50</b><br><span class="fs-9">枠4.50</span></td>'), '評価の無い選手は値だけ');
  assert.ok(html.includes('<th>勝率<br><span class="fs-9">12か月</span></th></tr><tr>'), '行の見出し');
  assert.ok(html.indexOf('<th>勝率') < html.indexOf('コース<br>成績'), '勝率はコース成績の上');
});

t('枠は展示の進入コースで引く（前付けで 1 号艇が 2 コース）', async () => {
  const s = await loaded(RANKED);
  const html = s.ctx._racerStatsRows(s.boatMap, { 1: { racer_course_number: 2 }, 2: { racer_course_number: 1 } }, 15);
  assert.ok(html.startsWith('<tr><td><b>6.12</b><span class="rk rk-a">A</span><br><span class="fs-9">枠5.40</span></td>'), html.slice(0, 200));
  assert.ok(html.includes('0.14<span class="rk rk-s">S</span><br><span class="fs-9">枠0.16</span><span class="rk rk-b">B</span>'), 'ST の枠も 2 コース');
  assert.ok(html.includes('<td><b>4.50</b></td>'), '2 号艇は 1 コース: 4002 の 1 コースの勝率は無い → 全体の勝率だけ');
});

t('ST の行: 平均 ST・枠平 ST・展示比のズレの印。F 回数はそのまま', async () => {
  const s = await loaded(RANKED);
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(html.includes('<td>0.14<span class="rk rk-s">S</span><br><span class="fs-9">枠0.13</span><span class="rk rk-ss">SS</span><br><span class="fs-9">展示比+0.03</span><span class="rk rk-c">C</span><br><span style="color:var(--danger);font-size:11px">F1</span></td>'), html);
  assert.ok(html.includes('<td>0.16</td>'), '2 号艇: 印も枠平 ST も無い');
});

t('展示信頼の行: 展示タイム 1 番の時の 1 着率と回数、印', async () => {
  const s = await loaded(RANKED);
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(html.includes('<tr><td>58%<span class="rk rk-a">A</span><br><span class="fs-9">1番12回</span></td><td>0%<br><span class="fs-9">1番3回</span></td><td>-</td>'), html);
  assert.ok(html.indexOf('ST傾向') < html.indexOf('展示<br>信頼') && html.indexOf('展示<br>信頼') < html.indexOf('モーター<br>2連率'));
});

t('印は SS / S / A / B / C だけ（ほかの文字列は出さない）', async () => {
  const s = await loaded(RANKED);
  const html = s.ctx._racerStatsRows(s.boatMap, {}, 15);
  assert.ok(!html.includes('<img') && !html.includes('rk-X') && !html.includes('toString'), html);
  assert.ok(html.includes('<td><b>3.30</b><br><span class="fs-9">枠3.30</span></td>'), '3 号艇は値だけ');
  const winCells = html.split('</tr>')[0].match(/<td>.*?<\/td>/g);
  assert.strictEqual(winCells.length, 6);
  assert.strictEqual(winCells[3], '<td>-</td>', '4 号艇: 数でない勝率は出さない');
  assert.strictEqual(s.ctx._racerStatsRows.length, 3);
});

t('モーターの印（番組表のモーター 2 連率の横）と注記', async () => {
  const s = await loaded(RANKED);
  assert.strictEqual(s.ctx._motorRankBadge(15, 33), '<span class="rk rk-ss">SS</span>');
  assert.strictEqual(s.ctx._motorRankBadge('15', '33'), '<span class="rk rk-ss">SS</span>');
  assert.strictEqual(s.ctx._motorRankBadge(15, 12), '', '出走が少なく評価の無いモーター');
  assert.strictEqual(s.ctx._motorRankBadge(15, 99), '');
  assert.strictEqual(s.ctx._motorRankBadge(3, 33), '', 'ほかの場');
  assert.strictEqual(s.ctx._motorRankBadge(15, null), '');
  const note = s.ctx._racerRankNote();
  ['SS 上位 3%', '着順点', '枠 = このレースのコース', '展示信頼', '初卸から'].forEach((k) => assert.ok(note.includes(k), k));
  assert.ok(note.startsWith('<div class="rk-note">'), note.slice(0, 40));
});

function renderBoats(s) {
  const els = {};
  s.ctx.document.getElementById = (id) => els[id] || (els[id] = { innerHTML: '', style: {} });
  const race = {
    boats: [1, 2, 3, 4, 5, 6].map((b) => ({
      racer_boat_number: b, racer_number: 4000 + b, racer_name: '選手' + b,
      racer_assigned_motor_number: b === 1 ? 33 : 12, racer_assigned_motor_top_2_percent: 45.2,
    })),
  };
  s.ctx._renderRaceDetailBoats({ race, preview: null, pred: null, rdForRace: null, absent: [], sid: 15 });
  return els.detailBoats.innerHTML;
}

t('出走表: モーターの印は番組表のモーター 2 連率（初卸から）の横、注記は表の下（評価のある時だけ）', async () => {
  const html = renderBoats(await loaded(RANKED));
  assert.ok(html.includes('<b>33</b><br><span class="fs-9">45.2%</span><span class="rk rk-ss">SS</span></td>'), 'モーター 33');
  assert.ok(html.includes('<b>12</b><br><span class="fs-9">45.2%</span></td>'), '評価の無いモーター');
  assert.ok(/<\/table><\/div><div class="rk-note">評価 SS〜C は/.test(html), '注記');
  assert.ok(html.includes('<th>勝率<br>') && html.includes('展示<br>信頼'));
  const plain = renderBoats(await loaded());
  assert.ok(!plain.includes('class="rk') && !plain.includes('rk-note'), '評価の無い集計');
  assert.ok(plain.includes('<b>33</b><br><span class="fs-9">45.2%</span></td>'));
});

(async () => {
  for (const run of pending) await run();
  console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
  process.exit(fail);
})();
