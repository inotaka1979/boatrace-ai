/**
 * 欠場の艇を予想から外す（アプリ側）
 *
 * 2026-11-29 の利用者の報告「選手が欠場となった場合でも予想に欠場になった選手が入っている」。
 *   番組表には欠場の艇も 6 艇のまま載っている（上流の番組表に欠場の欄は無い）。それまでは欠場の艇も採点して、
 *   印と買い目に入れていた（鳴門 12R: 1 号艇が欠場。2 号艇が 1 コースに入ったのに、1 号艇も 1 コースとして採点）。
 *
 *   - 見分け方: 番組表・直前情報の欠場の印 (racer_absent) / 展示タイムが 4 艇以上に届いていてその艇だけ無い /
 *     結果の着順コード 16（表示と学習だけ）。src/analysis/score_helpers.js の raceAbsentBoats
 *   - 予想（predictRace / predictRaceProgram）は、出走する艇だけで採点・確率・印・買い目を作る
 *   - 欠場があると外の艇は内へ詰める（1 号艇が欠場なら 2 号艇が 1 コース）。進入の予測と「前付け」の判定は枠で考える
 *   - 履歴の確率は欠場の艇を 0 で残す / 学習は出走した艇だけ / 画面は「欠場」と出す
 *
 * フィクスチャ（本番の応答・公式ページで確認済み）: fixtures/absent_races.json
 *   鳴門 12R（1 号艇が欠場）/ 宮島 8R（2 号艇）/ 若松 8R（6 号艇。上流に展示も結果も無い場）
 *
 *   node scripts/tests/test_absent_boats.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
const FIX = path.join(__dirname, 'fixtures');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const AB = readJson(path.join(FIX, 'absent_races.json'));
const BEFORE = readJson(path.join(FIX, 'previews_before_exhibition.json'));
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const clone = (v) => JSON.parse(JSON.stringify(v));
const plain = clone;
const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
const SETTINGS = { betCount3: 10, betCount2: 5, betCountAna: 3, betMethod: 'auto', evMode: false, kpiMode: 'balanced' };
const MIN = 60000;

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
      console.log('  FAIL:', q.name, '\n    ', e && e.message);
      fail++;
    }
  }
  console.log('\n合計: ' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
}

// ---- 入力の組み立て ------------------------------------------------------------------------
const H = makeCtx(); // 関数を直接呼ぶ時の共通の ctx（状態を持たない関数だけ）
const todayIso = () => {
  const d = H.todayStr();
  return d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8);
};
// "YYYY-MM-DD HH:MM:SS"（JST）。ms は UTC の時刻
const jstStamp = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
const RACES = AB.races;
const rowOf = (list, sid, rno) => list.find((r) => r.race_stadium_number === sid && r.race_number === rno);
// フィクスチャの行を「今日」の行にする（アプリは今日以外の race_date の行を捨てる）。
//   closeInMin を渡すと、締切を「今から closeInMin 分後」にする（渡さなければ今日の 23:50 = まだ締切前）
function today(row, closeInMin) {
  const r = clone(row);
  r.race_date = todayIso();
  if ('race_closed_at' in r || closeInMin != null) {
    r.race_closed_at = closeInMin != null ? jstStamp(Date.now() + closeInMin * MIN) : todayIso() + ' 23:50:00';
  }
  return r;
}
// pv: 'upstream' / 'worker_old' / 'none' / 行そのもの。opt.flagProgram = 番組表の艇に racer_absent を付ける艇番
function mk(sid, rno, pv, opt) {
  const o = opt || {};
  const c = makeCtx();
  c.console = QUIET;
  const prog = today(rowOf(AB.programs, sid, rno), o.closeInMin);
  (o.flagProgram || []).forEach((bn) => {
    prog.boats.find((b) => b.racer_boat_number === bn).racer_absent = true;
  });
  c.programData = c.indexByStadiumRace({ programs: [prog] }, 'programs');
  let pvRow = null;
  if (pv === 'upstream') pvRow = rowOf(AB.previews_upstream, sid, rno);
  else if (pv === 'worker_old') pvRow = rowOf(AB.previews_worker_old, sid, rno);
  else if (pv && typeof pv === 'object') pvRow = pv;
  c.previewData = pvRow ? c.indexPreviews({ previews: [today(pvRow)] }) : {};
  c.resultData = o.result ? c.indexResults({ results: [today(rowOf(AB.results, sid, rno))] }) : {};
  c.oddsData = { odds: [] };
  c.racerDB = {};
  c.stadiumDB = {};
  c.l2trainStep = o.step || 0;
  c.settings = Object.assign({}, SETTINGS, o.settings || {});
  return c;
}
const marksBy = (pred) => {
  const by = {};
  pred.marks.forEach((m) => {
    by[m.boat] = m;
  });
  return by;
};
const boatsIn = (combos) => {
  const s = new Set();
  combos.forEach((c) => String(c.combo || c).split(/[-=]/).forEach((x) => s.add(Number(x))));
  return s;
};
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) < (eps || 1e-9), (msg || '') + ' ' + a + ' ≠ ' + b);
const sum = (arr) => arr.reduce((a, b) => a + b, 0);
// 展示の届く前の previews の行（上流の形: 展示タイム 0・ST と進入は null）
function emptyPreview(sid, rno, extra) {
  return Object.assign(
    {
      race_date: todayIso(),
      race_stadium_number: sid,
      race_number: rno,
      boats: [1, 2, 3, 4, 5, 6].map((bn) => ({
        racer_boat_number: bn,
        racer_course_number: null,
        racer_start_timing: null,
        racer_exhibition_time: 0,
        racer_tilt_adjustment: 0,
      })),
    },
    extra || {},
  );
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
function withDom(c) {
  const els = {};
  c.document.getElementById = (id) => els[id] || (els[id] = fakeEl(id));
  c.window.scrollTo = () => {};
  c.raceData = null;
  c.globalThis._dayLabels = undefined;
  c.globalThis._seriesData = undefined;
  c._els = els;
  return c;
}

// ------------------------------------------------------------------------------------------
section('[前提: フィクスチャは本番の応答の形]');
t('3 レース: 上流の行は欠場の艇だけ 展示タイム 0・ST と進入が null / 修正前の Worker の行は進入に枠番が入っている', () => {
  assert.deepStrictEqual(
    RACES.map((r) => [r.name, r.absent]),
    [['鳴門 12R', [1]], ['宮島 8R', [2]], ['若松 8R', [6]]],
  );
  for (const r of RACES.slice(0, 2)) {
    const up = rowOf(AB.previews_upstream, r.sid, r.rno);
    assert.ok(Array.isArray(up.boats), '上流は配列');
    const ab = up.boats.find((b) => b.racer_boat_number === r.absent[0]);
    assert.deepStrictEqual([ab.racer_exhibition_time, ab.racer_start_timing, ab.racer_course_number], [0, null, null]);
    assert.strictEqual(up.boats.filter((b) => b.racer_exhibition_time > 0).length, 5);
  }
  for (const r of RACES) {
    const old = rowOf(AB.previews_worker_old, r.sid, r.rno);
    const ab = old.boats[String(r.absent[0])];
    assert.deepStrictEqual([ab.racer_exhibition_time, ab.racer_start_timing, ab.racer_course_number], [0, null, r.absent[0]], r.name);
  }
  // 番組表の行に欠場の欄は無い（取ったのは欠場の印を読む前）
  AB.programs.forEach((p) => p.boats.forEach((b) => assert.ok(!('racer_absent' in b))));
  // 結果: 鳴門・宮島は上流の行（欠場 = 着順コード 16）、若松は Worker の行（着順の付いた 5 艇だけ）
  assert.strictEqual(rowOf(AB.results, 14, 12).boats.find((b) => b.racer_boat_number === 1).racer_place_number, 16);
  assert.strictEqual(rowOf(AB.results, 17, 8).boats.find((b) => b.racer_boat_number === 2).racer_place_number, 16);
  assert.deepStrictEqual(rowOf(AB.results, 20, 8).boats.map((b) => b.racer_boat_number).sort(), [1, 2, 3, 4, 5]);
});

// ------------------------------------------------------------------------------------------
section('[raceAbsentBoats: 欠場の見分け方]');
const absentOf = (prog, prev, res) => H.absentBoatList(H.raceAbsentBoats(prog, prev, res));
const idxPv = (row) => makeCtx().indexPreviews({ previews: [today(row)] })[String(row.race_stadium_number)][String(row.race_number)];
t('実データ 3 レース: 展示タイムがその艇だけ無い → 欠場（上流の行でも、修正前の Worker の行でも）', () => {
  for (const r of RACES) {
    const prog = rowOf(AB.programs, r.sid, r.rno);
    const old = idxPv(rowOf(AB.previews_worker_old, r.sid, r.rno));
    assert.deepStrictEqual(plain(absentOf(prog, old)), r.absent, r.name + ' worker_old');
    const upRow = rowOf(AB.previews_upstream, r.sid, r.rno);
    if (upRow) assert.deepStrictEqual(plain(absentOf(prog, idxPv(upRow))), r.absent, r.name + ' upstream');
  }
});
t('展示がそろったレース・展示の届く前のレース・previews の無いレースは、欠場なし', () => {
  const idx = makeCtx().indexPreviews({ previews: BEFORE.previews.map((r) => today(r)) });
  const progs = BEFORE.programs;
  assert.deepStrictEqual(plain(absentOf(progs[3], idx[1][1])), [], '桐生 1R（6 艇そろい）');
  assert.deepStrictEqual(plain(absentOf(progs[0], idx[1][2])), [], '桐生 2R（展示の前）');
  assert.deepStrictEqual(plain(absentOf(progs[1], idx[6][12])), [], '浜名湖 12R（気象だけ）');
  assert.deepStrictEqual(plain(absentOf(progs[3], null)), []);
  assert.deepStrictEqual(plain(absentOf(progs[3], undefined, undefined)), []);
  assert.deepStrictEqual(plain(absentOf(null, null, null)), []);
});
t('展示タイムからの推定は 4 艇以上に届いている時だけ（3 艇では推定しない。2 艇欠場 = 4 艇は推定する）', () => {
  const base = idxPv(rowOf(AB.previews_upstream, 14, 12)); // 2〜6 号艇に展示タイム
  const cut = (n) => {
    const p = clone(base);
    for (let bn = 2; bn < 2 + n; bn++) {
      p.boats[String(bn)].racer_exhibition_time = 0;
      p.boats[String(bn)].racer_start_timing = null;
      p.boats[String(bn)].racer_course_number = null;
    }
    return p;
  };
  assert.deepStrictEqual(plain(absentOf(null, cut(0))), [1]);
  assert.deepStrictEqual(plain(absentOf(null, cut(1))), [1, 2], '4 艇に届いている');
  assert.deepStrictEqual(plain(absentOf(null, cut(2))), [], '3 艇しか届いていない');
  assert.deepStrictEqual(plain(absentOf(null, cut(5))), []);
  // 展示の順位を付ける基準（previewRanks）と同じ艇数: 3 艇では順位も付かない
  assert.strictEqual(H.previewRanks(cut(2).boats, H.exhibitionTimeOf), null);
  assert.ok(H.previewRanks(cut(1).boats, H.exhibitionTimeOf));
});
t('ST と進入はあるのに展示タイムだけ無い艇も欠場（スタート展示の後に欠場。上流の半年分で 16 艇、すべて欠場）', () => {
  const p = idxPv(rowOf(AB.previews_upstream, 14, 12));
  p.boats['1'].racer_start_timing = 0.02;
  p.boats['1'].racer_course_number = 1;
  assert.deepStrictEqual(plain(absentOf(null, p)), [1]);
});
t('previews の行にその艇が丸ごと無い時も、ほかの 4 艇以上に展示タイムがあれば欠場', () => {
  const p = idxPv(rowOf(AB.previews_upstream, 17, 8));
  delete p.boats['2'];
  assert.deepStrictEqual(plain(absentOf(null, p)), [2]);
});
t('欠場の印 (racer_absent): 番組表の艇・previews の艇のどちらでも。展示の前でも効く', () => {
  const prog = clone(rowOf(AB.programs, 14, 12));
  prog.boats[0].racer_absent = true;
  assert.deepStrictEqual(plain(absentOf(prog, null)), [1], '番組表の印だけ');
  const pv = idxPv(emptyPreview(14, 12));
  assert.deepStrictEqual(plain(absentOf(rowOf(AB.programs, 14, 12), pv)), [], '印も展示も無い');
  pv.boats['3'].racer_absent = true;
  assert.deepStrictEqual(plain(absentOf(rowOf(AB.programs, 14, 12), pv)), [3], 'previews の印だけ（展示の前）');
  assert.deepStrictEqual(plain(absentOf(prog, pv)), [1, 3], '両方');
  // 印は true の時だけ（false・0・空文字は欠場にしない）
  const pv2 = idxPv(emptyPreview(14, 12));
  pv2.boats['4'].racer_absent = false;
  pv2.boats['5'].racer_absent = 0;
  assert.deepStrictEqual(plain(absentOf(rowOf(AB.programs, 14, 12), pv2)), []);
});
t('結果の着順コード 16（上流の結果）: res を渡した時だけ見る。F・転覆などの 7〜15 は欠場ではない', () => {
  const prog = rowOf(AB.programs, 14, 12);
  const res = rowOf(AB.results, 14, 12);
  assert.deepStrictEqual(plain(absentOf(prog, null, res)), [1]);
  assert.deepStrictEqual(plain(absentOf(prog, null)), [], 'res を渡さなければ見ない');
  for (const code of [7, 8, 9, 10, 11, 12, 13, 14, 15, 6, 1, null, '16']) {
    const r = clone(res);
    r.boats[0].racer_place_number = code;
    assert.deepStrictEqual(plain(absentOf(prog, null, r)), [], 'コード ' + code);
  }
  // Worker が公式ページから読んだ結果（着順の付いた艇だけ）からは分からない → 展示の側で見分ける
  assert.deepStrictEqual(plain(absentOf(rowOf(AB.programs, 20, 8), null, rowOf(AB.results, 20, 8))), []);
  assert.deepStrictEqual(plain(absentOf(rowOf(AB.programs, 20, 8), idxPv(rowOf(AB.previews_worker_old, 20, 8)), rowOf(AB.results, 20, 8))), [6]);
});
t('previews の boats が配列のまま（アプリ内の形でない）なら、展示からは見ない（落ちない）', () => {
  const raw = rowOf(AB.previews_upstream, 14, 12);
  assert.ok(Array.isArray(raw.boats));
  assert.deepStrictEqual(plain(absentOf(null, raw)), []);
  assert.deepStrictEqual(plain(absentOf({ boats: 'x' }, { boats: null }, { boats: {} })), []);
  assert.deepStrictEqual(plain(absentOf({ boats: [null, undefined, {}] }, { boats: { 1: null } }, { boats: [null] })), []);
});
t('absentBoatList: { 艇番: true } → 小さい順の配列（1〜6 以外・false は入れない）', () => {
  assert.deepStrictEqual(plain(H.absentBoatList({ 6: true, 2: true })), [2, 6]);
  assert.deepStrictEqual(plain(H.absentBoatList({ 3: false, 0: true, 7: true, x: true })), []);
  assert.deepStrictEqual(plain(H.absentBoatList(null)), []);
  assert.deepStrictEqual(plain(H.absentBoatList({})), []);
});

// ------------------------------------------------------------------------------------------
section('[枠（内から何番目か）と出走する艇]');
const B = (...nums) => nums.map((n) => ({ racer_boat_number: n, racer_number: 4000 + n }));
t('raceFrames / frameOfBoat: 6 艇そろっていれば艇番と同じ。欠場があれば内へ詰める', () => {
  assert.deepStrictEqual(plain(H.raceFrames(B(1, 2, 3, 4, 5, 6))), { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 });
  assert.deepStrictEqual(plain(H.raceFrames(B(2, 3, 4, 5, 6))), { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5 });
  assert.deepStrictEqual(plain(H.raceFrames(B(1, 3, 4, 5, 6))), { 1: 1, 3: 2, 4: 3, 5: 4, 6: 5 });
  assert.deepStrictEqual(plain(H.raceFrames(B(1, 2, 3, 4, 5))), { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 });
  assert.deepStrictEqual(plain(H.raceFrames(B(2, 3, 5, 6))), { 2: 1, 3: 2, 5: 3, 6: 4 }, '2 艇欠場');
  assert.deepStrictEqual(plain(H.raceFrames(B(6, 3, 2, 5, 4))), { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5 }, '並びが艇番の順でなくても');
  assert.deepStrictEqual(plain(H.raceFrames(null)), {});
  assert.deepStrictEqual(plain(H.raceFrames([null, {}, { racer_boat_number: 4 }])), { 4: 1 });
  for (const list of [B(1, 2, 3, 4, 5, 6), B(2, 3, 4, 5, 6), B(1, 3, 4, 5, 6), B(2, 3, 5, 6), B(6, 3, 2, 5, 4)]) {
    const f = H.raceFrames(list);
    list.forEach((b) => assert.strictEqual(H.frameOfBoat(list, b.racer_boat_number), f[b.racer_boat_number]));
  }
  assert.strictEqual(H.frameOfBoat(null, 4), 4, '艇の一覧が無ければ艇番');
  assert.strictEqual(H.frameOfBoat([null, { racer_boat_number: 1 }], 3), 2);
});
t('raceRunners: 欠場を除く（並びは番組表のまま）/ previewWithoutBoats: 欠場の艇を除いた写し（元は変えない）', () => {
  const list = B(1, 2, 3, 4, 5, 6);
  assert.deepStrictEqual(H.raceRunners(list, { 1: true }).map((b) => b.racer_boat_number), [2, 3, 4, 5, 6]);
  assert.deepStrictEqual(H.raceRunners(list, { 2: true, 6: true }).map((b) => b.racer_boat_number), [1, 3, 4, 5]);
  assert.deepStrictEqual(H.raceRunners(list, {}).map((b) => b.racer_boat_number), [1, 2, 3, 4, 5, 6]);
  assert.deepStrictEqual(plain(H.raceRunners(null, {})), []);
  assert.deepStrictEqual(H.raceRunners([null, list[0]], {}).length, 1, 'null の要素は落とす');
  const pv = idxPv(rowOf(AB.previews_upstream, 14, 12));
  const before = JSON.stringify(pv);
  const cut = H.previewWithoutBoats(pv, { 1: true });
  assert.deepStrictEqual(Object.keys(cut.boats).sort(), ['2', '3', '4', '5', '6']);
  assert.strictEqual(cut.boats['2'], pv.boats['2'], '艇の中身は同じもの');
  assert.strictEqual(cut.weather, pv.weather, '気象はそのまま');
  assert.strictEqual(cut.race_wind, pv.race_wind);
  assert.strictEqual(JSON.stringify(pv), before, '元の行は変えない');
  assert.strictEqual(H.previewWithoutBoats(null, { 1: true }), null);
});
t('previewBoatWithFrame: 進入の値が無い艇にだけ、枠を進入として持たせた写しを返す', () => {
  const has = { racer_boat_number: 3, racer_course_number: 2, racer_start_timing: 0.1 };
  assert.strictEqual(H.previewBoatWithFrame(has, 3, 9), has, '進入があればそのまま');
  const no = { racer_boat_number: 3, racer_course_number: null, racer_start_timing: null, racer_tilt_adjustment: -0.5 };
  const out = H.previewBoatWithFrame(no, 3, 2);
  assert.deepStrictEqual(plain(out), { racer_boat_number: 3, racer_course_number: 2, racer_start_timing: null, racer_tilt_adjustment: -0.5 });
  assert.strictEqual(no.racer_course_number, null, '元は変えない');
  assert.deepStrictEqual(plain(H.previewBoatWithFrame(null, 4, 3)), { racer_boat_number: 4, racer_course_number: 3 });
});

// ------------------------------------------------------------------------------------------
section('[predictRace: 欠場の艇を外す（本番の応答）]');
for (const kind of ['upstream', 'worker_old']) {
  for (const r of RACES) {
    if (kind === 'upstream' && !rowOf(AB.previews_upstream, r.sid, r.rno)) continue;
    t(r.name + '（' + (kind === 'upstream' ? '上流の行' : '修正前の Worker の行') + '）: 印・確率・買い目に欠場の艇が無い', () => {
      const c = mk(r.sid, r.rno, kind);
      const p = c.predictRace(r.sid, r.rno);
      assert.deepStrictEqual(plain(p.absent), r.absent);
      const boats = p.marks.map((m) => m.boat).sort();
      const runners = [1, 2, 3, 4, 5, 6].filter((n) => r.absent.indexOf(n) < 0);
      assert.deepStrictEqual(boats, runners, '印は出走する 5 艇だけ');
      near(sum(p.marks.map((m) => m.prob)), 1, 1e-9, '確率の合計');
      p.marks.forEach((m) => assert.ok(m.prob > 0 && m.prob < 1 && Number.isFinite(m.probRaw)));
      assert.deepStrictEqual(p.marks.map((m) => m.mark), ['◎', '○', '▲', '△', '×']);
      for (const key of ['trifecta', 'exacta', 'quinella']) {
        assert.ok(p[key].length > 0, key);
        r.absent.forEach((n) => assert.ok(!boatsIn(p[key]).has(n), key + ' に欠場の ' + n + ' 号艇'));
      }
      r.absent.forEach((n) => assert.ok(!boatsIn(Array.from(p.ana)).has(n), '穴に欠場の艇'));
      assert.strictEqual(p.l2base.length, 5, '特徴量も 5 艇分');
      // 進入は公式のスタート展示のとおり（欠場の艇より外は 1 つ内）
      const by = marksBy(p);
      Object.keys(r.courses).forEach((bn) => assert.strictEqual(by[bn].course, r.courses[bn], bn + ' 号艇の進入'));
      // 1 コースに入った艇が、1 コースとして採点されている
      const inner = Number(Object.keys(r.courses).find((bn) => r.courses[bn] === 1));
      assert.ok(Array.from(by[inner].reasons).some((x) => /^1コース\(場勝率/.test(x)), String(Array.from(by[inner].reasons)));
    });
  }
}
t('内へ詰めただけの艇に「前付け成功」を付けない（欠場の外の艇すべてに +3 が付いていた形）', () => {
  for (const r of RACES) {
    const c = mk(r.sid, r.rno, 'worker_old');
    const p = c.predictRace(r.sid, r.rno);
    p.marks.forEach((m) => {
      const notes = Array.from(m.reasons).concat(Array.from(m.risks));
      assert.ok(!notes.some((x) => /前付け|押し出され|進入予想/.test(x)), r.name + ' ' + m.boat + ' 号艇: ' + notes.join(' / '));
    });
  }
});
t('欠場があっても、枠より内に入った艇は「前付け成功」（宮島 8R で 6 号艇が 3 コースに入ったことにする）', () => {
  const row = clone(rowOf(AB.previews_upstream, 17, 8)); // 2 号艇が欠場。進入は 1,3,4,5,6 → 1,2,3,4,5
  const set = (bn, c) => {
    row.boats.find((b) => b.racer_boat_number === bn).racer_course_number = c;
  };
  set(6, 3);
  set(4, 4);
  set(5, 5);
  const c = mk(17, 8, row);
  const by = marksBy(c.predictRace(17, 8));
  assert.ok(Array.from(by[6].reasons).includes('前付け成功(6→3コース)'), String(Array.from(by[6].reasons)));
  assert.ok(Array.from(by[4].risks).includes('押し出され(4→4コース)'), String(Array.from(by[4].risks)));
  assert.ok(Array.from(by[5].risks).includes('押し出され(5→5コース)'));
  [1, 3].forEach((bn) => assert.ok(!Array.from(by[bn].reasons).concat(Array.from(by[bn].risks)).some((x) => /前付け|押し出され/.test(x))));
});
t('スタート展示の後に欠場になった艇（ST と進入が残る）: 展示の順位に入れない', () => {
  // 鳴門 12R の 1 号艇に ST 0.01・進入 1 を持たせる（ほかの艇の ST は 0.07, 0.09, 0.04, -0.03, -0.08）
  const row = clone(rowOf(AB.previews_upstream, 14, 12));
  Object.assign(row.boats[0], { racer_start_timing: 0.01, racer_course_number: 1 });
  const spy = [];
  const c = mk(14, 12, row);
  const orig = c.getL2Features;
  c.getL2Features = function (b, pv, w, et, st, sid, ex) {
    spy.push([b.racer_boat_number, et, st, pv && pv.racer_course_number, ex.allBoats.length]);
    return orig(b, pv, w, et, st, sid, ex);
  };
  const p = c.predictRace(14, 12);
  assert.deepStrictEqual(plain(p.absent), [1]);
  const ref = mk(14, 12, 'upstream').predictRace(14, 12);
  assert.deepStrictEqual(plain(p.marks.map((m) => [m.boat, m.prob, m.score])), plain(ref.marks.map((m) => [m.boat, m.prob, m.score])), '欠場の艇の ST は予想に効かない');
  // ST の順位は 5 艇の中で（-0.08 < -0.03 < 0.04 < 0.07 < 0.09）、展示タイムも 5 艇の中で
  assert.deepStrictEqual(spy.map((x) => [x[0], x[2]]), [[2, 3], [3, 4], [4, 2], [5, 1], [6, 0]]);
  assert.deepStrictEqual(spy.map((x) => [x[0], x[1]]), [[2, 1], [3, 3], [4, 2], [5, 4], [6, 0]]);
  spy.forEach((x) => assert.strictEqual(x[4], 5, 'allBoats は出走する 5 艇'));
});
t('進入の値が無い出走艇（スタート展示の表に出なかった艇）は、艇番ではなく枠のコースで採点する', () => {
  // 鳴門 12R: 1 号艇が欠場。4 号艇の進入だけ読めなかったことにする（展示タイムはある）
  const row = clone(rowOf(AB.previews_upstream, 14, 12));
  Object.assign(row.boats[3], { racer_course_number: null, racer_start_timing: null });
  const by = marksBy(mk(14, 12, row).predictRace(14, 12));
  assert.strictEqual(by[4].course, 3, '4 号艇は内から 3 番目');
  assert.deepStrictEqual([2, 3, 5, 6].map((bn) => by[bn].course), [1, 2, 4, 5]);
});
t('単勝オッズとの比較（妙味の印）: 欠場の艇のオッズが無くても、出走する 5 艇で判定する', () => {
  const c = mk(14, 12, 'upstream');
  c.oddsData = { updated_at: new Date().toISOString(), odds: [{ stadium: 14, race: 12, win: { 2: 1.4, 3: 6.5, 4: 5.0, 5: 18, 6: 30 } }] };
  const p = c.predictRace(14, 12);
  assert.ok(p.divergence, '欠場の艇のオッズが無いので判定していない');
  assert.deepStrictEqual(Object.keys(plain(p.divergence)).sort(), ['2', '3', '4', '5', '6']);
  const by = marksBy(p);
  near(p.divergence[2].ai_prob, by[2].prob, 1e-12);
});
t('展示の前に欠場の印だけが届いた行（進入は全艇 null）と、同じ進入を値で持つ行で、採点が同じ', () => {
  // どちらも「2 号艇が欠場・進入は 1,3,4,5,6 号艇が 1〜5 コース」。前者は進入の予測（枠なり）、後者は previews の値
  const flagOnly = emptyPreview(17, 8);
  flagOnly.boats[1].racer_absent = true;
  const withCourses = clone(flagOnly);
  [1, 3, 4, 5, 6].forEach((bn, i) => {
    withCourses.boats[bn - 1].racer_course_number = i + 1;
  });
  for (const step of [0, 3000]) {
    const a = mk(17, 8, flagOnly, { step }).predictRace(17, 8);
    const b = mk(17, 8, withCourses, { step }).predictRace(17, 8);
    assert.deepStrictEqual(plain(a.marks.map((m) => [m.boat, m.course, m.score, m.prob])), plain(b.marks.map((m) => [m.boat, m.course, m.score, m.prob])), 'step ' + step);
  }
});
t('展示の前（進入が null）の相手の決まり手は、艇番ではなく枠のコースで引く（1 号艇が欠場 → 3 号艇は 2 コース）', () => {
  // 3 号艇の選手は「2 コースからは差しが主体」。1 号艇が欠場なら 3 号艇は 2 コースなので、1 コース（2 号艇）に
  //   「逃げ残りやすい」の加点が付く。艇番（3 コース）で引くと、その選手の 3 コースの記録は無いので何も付かない
  const pv = emptyPreview(14, 12);
  pv.boats[0].racer_absent = true;
  const run = (seed) => {
    const c = mk(14, 12, pv);
    const b3 = c.programData['14']['12'].boats[2];
    if (seed) c.racerDB[b3.racer_number] = { courseStyle: { 2: { nige: 0, sashi: 10, makuri: 0, makuriSashi: 0, nuki: 0 } } };
    return marksBy(c.predictRace(14, 12));
  };
  const plainRun = run(false);
  const seeded = run(true);
  const note = '2コース差し主体→逃げ残りやすい';
  assert.ok(!Array.from(plainRun[2].reasons).includes(note));
  assert.ok(Array.from(seeded[2].reasons).includes(note), String(Array.from(seeded[2].reasons)));
  assert.deepStrictEqual([2, 3, 4, 5, 6].map((bn) => seeded[bn].course), [1, 2, 3, 4, 5]);
  // 6 艇そろった同じレースでは、3 号艇は 3 コース（その選手の 2 コースの記録は使わない）
  const c6 = mk(14, 12, emptyPreview(14, 12));
  c6.racerDB[c6.programData['14']['12'].boats[2].racer_number] = { courseStyle: { 2: { nige: 0, sashi: 10, makuri: 0, makuriSashi: 0, nuki: 0 } } };
  c6.predictRace(14, 12).marks.forEach((m) => assert.ok(!Array.from(m.reasons).includes(note), m.boat + ' 号艇'));
});
t('進入の予測が枠と違う時に混ぜる「枠どおりの分」は、艇番ではなく枠のコースの点', () => {
  // 2〜6 号艇の 5 艇（1 号艇が欠場）。2 号艇（枠 1）が 2 コースに入る予測で、確からしさ 0.5 と 1.0 を比べる
  const c = mk(14, 12, 'none');
  const boats = c.programData['14']['12'].boats.slice(1);
  const b2 = boats[0];
  const score = (conf) => c.scoreBoatV2(b2, null, null, boats, null, 14, { byBoat: { 2: 2, 3: 1, 4: 3, 5: 4, 6: 5 }, conf: { 2: conf, 3: 1, 4: 1, 5: 1, 6: 1 } }, 12).score;
  const attn = c._computeClassAttenuation(boats);
  const pt = (course) => c.getStadiumCourseWinRate('14', course) * c.COURSE_MULTIPLIER * attn * c._classCourseMult(b2.racer_class_number, course);
  // 0.5 の時は「2 コースの点 × 0.5 + 枠（1 コース）の点 × 0.5」、1.0 の時は 2 コースの点だけ
  near(score(0.5) - score(1), 0.5 * (pt(1) - pt(2)), 1e-9);
  assert.ok(pt(1) - pt(2) > 1, '1 コースと 2 コースの点に差が無い（テストの前提）');
});
t('展示の前でも、欠場の印があれば外す。進入は内へ詰めた枠なり（1 号艇が欠場 → 2 号艇が 1 コース）', () => {
  // (a) 番組表の印（公式の出走表の is-miss）だけ。previews は無い
  let c = mk(14, 12, 'none', { flagProgram: [1] });
  let p = c.predictRace(14, 12);
  assert.deepStrictEqual(plain(p.absent), [1]);
  assert.deepStrictEqual(p.marks.map((m) => m.boat).sort(), [2, 3, 4, 5, 6]);
  let by = marksBy(p);
  assert.deepStrictEqual([2, 3, 4, 5, 6].map((bn) => by[bn].course), [1, 2, 3, 4, 5]);
  assert.ok(Array.from(by[2].reasons).some((x) => /^1コース\(場勝率/.test(x)));
  p.marks.forEach((m) => assert.ok(!Array.from(m.reasons).some((x) => /進入予想|前付け/.test(x)), String(Array.from(m.reasons))));
  assert.deepStrictEqual(plain(p.l2base.map((b) => b.course)), [1, 2, 3, 4, 5], '学習の層の特徴量も枠のコース');
  // (b) previews の印（Worker が直前情報の is-miss を読んだ）だけ。展示・気象は届いていない
  const pv = emptyPreview(17, 8);
  pv.boats[1].racer_absent = true; // 2 号艇
  c = mk(17, 8, pv);
  p = c.predictRace(17, 8);
  assert.deepStrictEqual(plain(p.absent), [2]);
  by = marksBy(p);
  assert.deepStrictEqual([1, 3, 4, 5, 6].map((bn) => by[bn].course), [1, 2, 3, 4, 5]);
  assert.deepStrictEqual(plain(p.l2base.map((b) => b.course)), [1, 2, 3, 4, 5]);
  // (c) 6 号艇が欠場: ほかの艇の進入は変わらない
  c = mk(20, 8, 'none', { flagProgram: [6] });
  p = c.predictRace(20, 8);
  by = marksBy(p);
  assert.deepStrictEqual([1, 2, 3, 4, 5].map((bn) => by[bn].course), [1, 2, 3, 4, 5]);
});
t('欠場が分からない時（印も展示も無い）は、これまでどおり 6 艇で予想する', () => {
  const c = mk(14, 12, 'none');
  const p = c.predictRace(14, 12);
  assert.ok(!('absent' in p), '欠場がいない時は欄を付けない');
  assert.strictEqual(p.marks.length, 6);
  assert.strictEqual(p.l2base.length, 6);
});
t('学習の層が効いている時（端末の学習 5000 回）も、5 艇で確率の合計は 1', () => {
  for (const r of RACES) {
    const c = mk(r.sid, r.rno, 'worker_old', { step: 5000 });
    const p = c.predictRace(r.sid, r.rno);
    assert.strictEqual(p.marks.length, 5);
    near(sum(p.marks.map((m) => m.prob)), 1, 1e-9);
    p.marks.forEach((m) => assert.ok(Number.isFinite(m.prob) && m.prob > 0));
  }
});
t('買い方（確率順 / フォーメーション / BOX）のどれでも、欠場の艇を含む組が出ない', () => {
  for (const method of ['prob', 'formation', 'box', 'auto']) {
    for (const n3 of [12, 6, 1]) {
      const c = mk(14, 12, 'upstream', { settings: { betMethod: method, betCount3: n3, betCount2: 10, betCountAna: 6 } });
      const p = c.predictRace(14, 12);
      assert.ok(!boatsIn(p.trifecta).has(1), method + '/' + n3);
      assert.ok(!boatsIn(p.exacta).has(1) && !boatsIn(p.quinella).has(1));
      assert.ok(!boatsIn(Array.from(p.ana)).has(1));
      assert.ok(p.trifecta.length <= n3);
    }
  }
});

// ------------------------------------------------------------------------------------------
section('[predictRaceProgram: 番組表だけの予想でも外す]');
t('展示が届いたレース（3 レース）: 欠場の艇に印を付けない。進入は内へ詰めた枠なり', () => {
  for (const r of RACES) {
    const c = mk(r.sid, r.rno, 'worker_old');
    const p = c.predictRaceProgram(r.sid, r.rno);
    assert.deepStrictEqual(plain(p.absent), r.absent, r.name);
    assert.strictEqual(p.marks.length, 5);
    near(sum(p.marks.map((m) => m.prob)), 1, 1e-9);
    const by = marksBy(p);
    Object.keys(r.courses).forEach((bn) => assert.strictEqual(by[bn].course, r.courses[bn], r.name + ' ' + bn + ' 号艇'));
    p.marks.forEach((m) => assert.ok(!Array.from(m.reasons).some((x) => /進入予想/.test(x))));
  }
});
t('番組表の印だけ（previews なし）でも外す / 欠場が分からなければ 6 艇のまま（欄も付けない）', () => {
  let p = mk(17, 8, 'none', { flagProgram: [2] }).predictRaceProgram(17, 8);
  assert.deepStrictEqual(plain(p.absent), [2]);
  assert.deepStrictEqual(p.marks.map((m) => m.boat).sort(), [1, 3, 4, 5, 6]);
  p = mk(17, 8, 'none').predictRaceProgram(17, 8);
  assert.ok(!('absent' in p));
  assert.strictEqual(p.marks.length, 6);
});
t('番組表だけの予想の、学習の層の特徴量: 欠場のあるレースは枠のコース（6 艇のレースは従来どおり）', () => {
  const run = (flag) => {
    const c = mk(14, 12, 'none', { flagProgram: flag, step: 3000 });
    const seen = [];
    const orig = c.getL2Features;
    c.getL2Features = function (b, pv, w, et, st, sid, ex) {
      seen.push([b.racer_boat_number, pv ? pv.racer_course_number : null]);
      return orig(b, pv, w, et, st, sid, ex);
    };
    const p = c.predictRaceProgram(14, 12);
    near(sum(p.marks.map((m) => m.prob)), 1, 1e-9);
    return seen;
  };
  assert.deepStrictEqual(run([1]), [[2, 1], [3, 2], [4, 3], [5, 4], [6, 5]]);
  assert.deepStrictEqual(run([]), [[1, null], [2, null], [3, null], [4, null], [5, null], [6, null]]);
});
t('番組表だけの予想は、previews の展示・気象を採点に使わない（欠場を見分けるためだけに読む）', () => {
  const withPv = mk(14, 12, 'upstream').predictRaceProgram(14, 12);
  const flagOnly = mk(14, 12, 'none', { flagProgram: [1] }).predictRaceProgram(14, 12);
  assert.deepStrictEqual(plain(withPv.marks.map((m) => [m.boat, m.prob, m.score])), plain(flagOnly.marks.map((m) => [m.boat, m.prob, m.score])));
});

// ------------------------------------------------------------------------------------------
section('[6 艇そろったレースは、これまでと同じ]');
t('previewData に欠場の無い行だけがある時、予想に absent の欄は付かず、6 艇の印が出る', () => {
  const c = makeCtx();
  c.console = QUIET;
  c.programData = c.indexByStadiumRace({ programs: BEFORE.programs.map((r) => today(r)) }, 'programs');
  c.previewData = c.indexPreviews({ previews: BEFORE.previews.filter((r) => r.race_stadium_number !== 14).map((r) => today(r)) });
  c.oddsData = { odds: [] };
  c.racerDB = {};
  c.stadiumDB = {};
  c.l2trainStep = 0;
  c.settings = SETTINGS;
  for (const [sid, rn] of [[1, 2], [6, 12], [1, 1]]) {
    const p = c.predictRace(sid, rn);
    assert.ok(!('absent' in p), sid + '-' + rn);
    assert.strictEqual(p.marks.length, 6);
    const q = c.predictRaceProgram(sid, rn);
    assert.ok(!('absent' in q));
    assert.strictEqual(q.marks.length, 6);
  }
});
t('predictEntryCourses: 6 艇は 1〜6 コースの並べ替え（枠 = 艇番）/ 5 艇は 1〜5 コース', () => {
  const c = makeCtx();
  c.racerDB = {};
  const six = c.predictEntryCourses(B(1, 2, 3, 4, 5, 6), 14);
  assert.deepStrictEqual(plain(six.byBoat), { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 });
  const five = c.predictEntryCourses(B(2, 3, 4, 5, 6), 14);
  assert.deepStrictEqual(plain(five.byBoat), { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5 });
  assert.deepStrictEqual(Object.values(plain(five.byBoat)).sort(), [1, 2, 3, 4, 5], '6 コースに入る艇は無い');
  const mid = c.predictEntryCourses(B(1, 3, 4, 5, 6), 14);
  assert.deepStrictEqual(plain(mid.byBoat), { 1: 1, 3: 2, 4: 3, 5: 4, 6: 5 });
  const four = c.predictEntryCourses(B(2, 3, 5, 6), 14);
  assert.deepStrictEqual(plain(four.byBoat), { 2: 1, 3: 2, 5: 3, 6: 4 });
  // 進入の傾向は「枠」で引く: 2 号艇（枠 1）には、1 枠の時の傾向を使う
  const seen = [];
  const orig = c.getEntryDist;
  c.getEntryDist = function (rid, frame, sid) {
    seen.push([rid, frame]);
    return orig(rid, frame, sid);
  };
  c.predictEntryCourses(B(2, 3, 4, 5, 6), 14);
  assert.deepStrictEqual(seen, [[4002, 1], [4003, 2], [4004, 3], [4005, 4], [4006, 5]]);
});
t('predictEntryCourses: 5 艇のレースで 6 コースには割り当てない / 割り当てられない時は枠どおり', () => {
  const c = makeCtx();
  // 4006 番は、5 枠から 6 コースへ出ることの多い選手。5 艇のレースに 6 コースは無い
  c.racerDB = { 4006: { entryPattern: { samples: 20, byBoat: { 5: { 6: 0.9, 5: 0.1 } } } } };
  assert.deepStrictEqual(plain(c.predictEntryCourses(B(2, 3, 4, 5, 6), 14).byBoat), { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5 });
  // 5 枠の記録が「6 コースだけ」: 1〜5 コースのどれにも入れられない → 枠どおり（6 号艇は 5 コース）
  c.racerDB = { 4006: { entryPattern: { samples: 20, byBoat: { 5: { 6: 1 } } } } };
  const fb = c.predictEntryCourses(B(2, 3, 4, 5, 6), 14);
  assert.deepStrictEqual(plain(fb.byBoat), { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5 });
  assert.deepStrictEqual(plain(fb.conf), { 2: 0.5, 3: 0.5, 4: 0.5, 5: 0.5, 6: 0.5 });
});
t('選手の進入の癖（前付け）は、欠場のあるレースでも効く（枠で引いた傾向）', () => {
  const c = makeCtx();
  // 4003 番は、2 枠からほぼ必ず 1 コースへ入る選手（2 号艇の時の記録）
  c.racerDB = { 4003: { entryPattern: { samples: 20, byBoat: { 2: { 1: 0.99, 2: 0.01 } } } } };
  const five = c.predictEntryCourses(B(2, 3, 4, 5, 6), 14); // 1 号艇が欠場 → 3 号艇は枠 2
  assert.deepStrictEqual(plain(five.byBoat), { 2: 2, 3: 1, 4: 3, 5: 4, 6: 5 }, JSON.stringify(five.byBoat));
  // 6 艇そろっている時の 3 号艇（枠 3）には、2 枠の記録は使わない
  const six = c.predictEntryCourses(B(1, 2, 3, 4, 5, 6), 14);
  assert.deepStrictEqual(plain(six.byBoat), { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 });
  // 予想にも出る: 鳴門 12R（1 号艇が欠場・展示の前）で、3 号艇の選手が 2 枠からの前付けの選手だった場合
  const p = mk(14, 12, 'none', { flagProgram: [1] });
  const rid3 = p.programData['14']['12'].boats[2].racer_number;
  p.racerDB = { [rid3]: { entryPattern: { samples: 20, byBoat: { 2: { 1: 0.99, 2: 0.01 } } } } };
  const by = marksBy(p.predictRace(14, 12));
  assert.deepStrictEqual([2, 3, 4, 5, 6].map((bn) => by[bn].course), [2, 1, 3, 4, 5]);
  assert.ok(Array.from(by[3].reasons).includes('進入予想: 3枠→1コース(99%)'), String(Array.from(by[3].reasons)));
  // 枠どおりの艇（4〜6 号艇は 3〜5 コース）には「進入予想」を出さない
  [4, 5, 6].forEach((bn) => assert.ok(!Array.from(by[bn].reasons).some((x) => /進入予想/.test(x)), bn + ': ' + Array.from(by[bn].reasons)));
});
t('_resolveCourse: 進入の値 > 進入の予測 > 枠（枠を渡さない呼び方は従来どおり艇番）', () => {
  const boat = { racer_boat_number: 3 };
  assert.deepStrictEqual(plain(H._resolveCourse(boat, { racer_boat_number: 3, racer_course_number: 5 }, null, 2)), { course: 5, entryConf: 1, source: 'preview' });
  assert.deepStrictEqual(plain(H._resolveCourse(boat, null, { byBoat: { 3: 4 }, conf: { 3: 0.7 } }, 2)), { course: 4, entryConf: 0.7, source: 'predicted' });
  assert.deepStrictEqual(plain(H._resolveCourse(boat, { racer_boat_number: 3, racer_course_number: null }, null, 2)), { course: 2, entryConf: 1, source: 'frame' });
  assert.deepStrictEqual(plain(H._resolveCourse(boat, null, null, 2)), { course: 2, entryConf: 1, source: 'frame' });
  assert.deepStrictEqual(plain(H._resolveCourse(boat, null, null)), { course: 3, entryConf: 1, source: 'frame' });
  assert.deepStrictEqual(plain(H._resolveCourse(boat, { racer_boat_number: 3 }, null)), { course: 3, entryConf: 1, source: 'frame' });
});
t('_computeRaceScenario: 攻め手は内から 2 番目以降の艇（いない枠は 0。1 コースに入る艇自身は数えない）', () => {
  const c = makeCtx();
  c.racerDB = {};
  c.tideData = null;
  const six = c._computeRaceScenario(B(1, 2, 3, 4, 5, 6), null, 14, null);
  const five = c._computeRaceScenario(B(2, 3, 4, 5, 6), null, 14, null);
  assert.strictEqual(six.attackProbs.length, 7);
  for (let k = 2; k <= 6; k++) assert.ok(six.attackProbs[k] > 0, 'c' + k);
  for (let k = 2; k <= 5; k++) near(five.attackProbs[k], six.attackProbs[k], 1e-12, '同じ枠は同じ値');
  assert.strictEqual(five.attackProbs[6], 0, 'いない枠は 0');
  assert.ok(five.nigeSuccess > six.nigeSuccess, '攻め手が 1 艇減る分、逃げは少し決まりやすい');
  near(five.nigeSuccess, six.nigeSuccess / (1 - six.attackProbs[6]), 1e-12);
  const four = c._computeRaceScenario(B(2, 3, 5, 6), null, 14, null);
  assert.deepStrictEqual([four.attackProbs[5], four.attackProbs[6]], [0, 0]);
  // 潮の補正（外の 4〜6 コースに掛ける）が、いない枠を 0.02 に持ち上げない
  c.tideData = { stadiums: { 14: { type: 'saltwater' } } };
  c.classifyTidePhase = () => 'low';
  const tide5 = c._computeRaceScenario(B(2, 3, 4, 5, 6), null, 14, 12);
  assert.strictEqual(tide5.attackProbs[6], 0);
  assert.ok(tide5.attackProbs[4] > five.attackProbs[4], '干潮は外の攻めが少し増える');
});
t('l2Predict / l2Update: 艇の数は渡した分だけ（5 艇・4 艇でも例外にならず、確率の合計は 1）', () => {
  const c = makeCtx();
  const feats = (n) => Array.from({ length: n }, (_, i) => {
    const f = new Array(c.FEATURE_DIM).fill(0);
    f[3] = (i + 1) / 6;
    return f;
  });
  for (const n of [6, 5, 4, 3, 2]) {
    const p = Array.from(c.l2Predict(feats(n)));
    assert.strictEqual(p.length, n);
    near(sum(p), 1, 1e-9, n + ' 艇');
    for (let i = 1; i < n; i++) assert.ok(p[i - 1] > p[i], 'コースの事前分布の順');
  }
  const before = c.l2trainStep;
  c.l2Update(feats(5), 0);
  assert.strictEqual(c.l2trainStep, before + 1);
  assert.ok(Array.from(c.l2weights).every((w) => Number.isFinite(w)));
});
t('calcOddsDivergence: 欠場の艇の単勝オッズは要らない（ほかの 5 艇がそろえば判定する）。結果に欠場の艇は無い', () => {
  const ai = [0, 0.5, 0.2, 0.15, 0.1, 0.05];
  const win = { 2: 1.5, 3: 4, 4: 6, 5: 10, 6: 20 };
  assert.strictEqual(H.calcOddsDivergence(ai, win), null, '欠場を渡さなければ 6 艇そろうまで判定しない');
  const d = H.calcOddsDivergence(ai, win, [1]);
  assert.deepStrictEqual(Object.keys(d).sort(), ['2', '3', '4', '5', '6']);
  near(sum(Object.keys(d).map((k) => d[k].market_prob)), 1, 1e-9);
  assert.strictEqual(H.calcOddsDivergence(ai, { 2: 1.5, 3: 4, 4: 6, 5: 10 }, [1]), null, '出走する艇が 1 つ欠ければ判定しない');
  // 欠場の艇の古いオッズが残っていても、市場の確率は出走する 5 艇で作る
  const stale = H.calcOddsDivergence(ai, Object.assign({ 1: 1.2 }, win), [1]);
  assert.deepStrictEqual(Object.keys(stale).sort(), ['2', '3', '4', '5', '6']);
  near(sum(Object.keys(stale).map((k) => stale[k].market_prob)), 1, 1e-9);
  near(stale[2].market_prob, d[2].market_prob, 1e-12);
  // 欠場なしの呼び方は、これまでと同じ
  const full = H.calcOddsDivergence([0.4, 0.2, 0.15, 0.1, 0.1, 0.05], { 1: 2, 2: 4, 3: 6, 4: 8, 5: 10, 6: 20 });
  assert.deepStrictEqual(Object.keys(full).sort(), ['1', '2', '3', '4', '5', '6']);
  assert.strictEqual(H.calcOddsDivergence(ai, win, [1, 2, 3, 4, 5, 6]), null);
});

// ------------------------------------------------------------------------------------------
section('[出走する艇が少ないレース]');
t('2 艇欠場（4 艇）: 4 艇で印と買い目（3 連単は 24 通りまで）', () => {
  const row = clone(rowOf(AB.previews_upstream, 14, 12));
  Object.assign(row.boats[5], { racer_exhibition_time: 0, racer_start_timing: null, racer_course_number: null }); // 6 号艇も
  const c = mk(14, 12, row, { settings: { betCount3: 12, betCount2: 10 } });
  const p = c.predictRace(14, 12);
  assert.deepStrictEqual(plain(p.absent), [1, 6]);
  assert.deepStrictEqual(p.marks.map((m) => m.boat).sort(), [2, 3, 4, 5]);
  near(sum(p.marks.map((m) => m.prob)), 1, 1e-9);
  assert.ok(p.trifecta.length > 0 && p.trifecta.length <= 12);
  const set = boatsIn(p.trifecta);
  assert.ok(!set.has(1) && !set.has(6));
  const q = c.predictRaceProgram(14, 12);
  assert.strictEqual(q.marks.length, 4);
});
t('3 艇・2 艇でも落ちない / 1 艇以下は予想しない (null)', () => {
  const flag = (list) => mk(14, 12, 'none', { flagProgram: list });
  let c = flag([1, 2, 3]);
  let p = c.predictRace(14, 12);
  assert.strictEqual(p.marks.length, 3);
  near(sum(p.marks.map((m) => m.prob)), 1, 1e-9);
  assert.ok(p.trifecta.length <= 6);
  c = flag([1, 2, 3, 4]);
  p = c.predictRace(14, 12);
  assert.strictEqual(p.marks.length, 2);
  assert.deepStrictEqual(Array.from(p.trifecta), []);
  assert.strictEqual(c.predictRaceProgram(14, 12).marks.length, 2);
  c = flag([1, 2, 3, 4, 5]);
  assert.strictEqual(c.predictRace(14, 12), null);
  assert.strictEqual(c.predictRaceProgram(14, 12), null);
  c = flag([1, 2, 3, 4, 5, 6]);
  assert.strictEqual(c.predictRace(14, 12), null);
});

// ------------------------------------------------------------------------------------------
section('[履歴の保存: 欠場の艇の確率は 0]');
t('_predFields: mark_probs / raw_probs は 6 艇分。欠場の艇は 0（1/6 にしない・raw を捨てない）', () => {
  const c = mk(14, 12, 'upstream');
  const p = c.predictRace(14, 12);
  const f = c._predFields(p);
  assert.deepStrictEqual(plain(f.mark_probs).map((x) => x.boat), [1, 2, 3, 4, 5, 6]);
  assert.strictEqual(f.mark_probs[0].prob, 0);
  near(sum(plain(f.mark_probs).map((x) => x.prob)), 1, 1e-9);
  assert.ok(f.raw_probs && f.raw_probs.length === 6, 'raw_probs を残す');
  assert.strictEqual(f.raw_probs[0].prob, 0);
  near(sum(plain(f.raw_probs).map((x) => x.prob)), 1, 1e-9);
  assert.deepStrictEqual(Array.from(f.predicted).sort(), [2, 3, 4, 5, 6]);
  assert.ok(!Array.from(f.trifecta_bets).some((x) => x.split('-').includes('1')));
  // 欠場なしのレースは従来どおり（marks に無い艇があれば 1/6、raw は無し）
  const g = c._predFields({ marks: p.marks, trifecta: [], exacta: [], ana: [] });
  assert.ok(Math.abs(g.mark_probs[0].prob - 1 / 6) < 1e-12);
  assert.strictEqual(g.raw_probs, null);
});
t('savePrediction → 校正の入力: 欠場の艇（確率 0）は数えない。出走した 5 艇は raw_probs から入る', () => {
  const c = mk(14, 12, 'upstream', { closeInMin: 30 });
  const p = c.predictRace(14, 12);
  const d = c.todayStr();
  c.savePrediction(d, 14, 12, p, null);
  const h = JSON.parse(c.localStorage.getItem('boatrace_history'));
  assert.strictEqual(h.length, 1);
  assert.strictEqual(h[0].mark_probs[0].prob, 0);
  assert.strictEqual(h[0].raw_probs[0].prob, 0);
  // 校正の入力（確定して、結果が 2-4-3 だったとする）
  const entries = [];
  for (let i = 0; i < c.TUNING.PREDICTION.PLATT_MIN_SAMPLES; i++) entries.push(Object.assign({}, h[0], { actual: [2, 4, 3, 6, 5], backfilled: false }));
  const pairs = c._extractPlattPairs(entries, false);
  assert.strictEqual(pairs.length, entries.length * 5, '1 レース 5 艇分（欠場の艇は入らない）');
  assert.strictEqual(pairs.filter((x) => x.y === 1).length, entries.length);
  assert.ok(pairs.every((x) => x.p > 0 && x.p < 1));
});
t('締切前に欠場が分かったら、保存済みの予想は欠場の艇を外したものに置き換わる（締切後は置き換えない）', () => {
  const c = mk(14, 12, 'none', { closeInMin: 30 });
  const d = c.todayStr();
  c.savePrediction(d, 14, 12, c.predictRace(14, 12), null);
  let h = JSON.parse(c.localStorage.getItem('boatrace_history'));
  assert.strictEqual(h[0].predicted.length, 6, '欠場が分かる前は 6 艇');
  assert.ok(h[0].mark_probs[0].prob > 0);
  // 展示が届く（1 号艇だけ無い）
  c.previewData = c.indexPreviews({ previews: [today(rowOf(AB.previews_upstream, 14, 12))] });
  c.savePrediction(d, 14, 12, c.predictRace(14, 12), null);
  h = JSON.parse(c.localStorage.getItem('boatrace_history'));
  assert.strictEqual(h.length, 1);
  assert.deepStrictEqual(Array.from(h[0].predicted).sort(), [2, 3, 4, 5, 6]);
  assert.strictEqual(h[0].mark_probs[0].prob, 0);
  assert.ok(!h[0].trifecta_bets.some((x) => x.split('-').includes('1')));
  // 締切を過ぎたら、もう置き換えない（締切前の内容で固定）
  const late = mk(14, 12, 'none', { closeInMin: -5 });
  late.localStorage.setItem('boatrace_history', JSON.stringify([Object.assign({}, h[0], { predicted: [1, 2, 3, 4, 5, 6], marker: 'before' })]));
  late.previewData = late.indexPreviews({ previews: [today(rowOf(AB.previews_upstream, 14, 12))] });
  late.savePrediction(d, 14, 12, late.predictRace(14, 12), null);
  const h2 = JSON.parse(late.localStorage.getItem('boatrace_history'));
  assert.strictEqual(h2[0].marker, 'before');
  assert.strictEqual(h2[0].predicted.length, 6);
});

// ------------------------------------------------------------------------------------------
section('[学習: 出走した艇だけ]');
async function learnWith(sid, rno, pvKind) {
  const c = mk(sid, rno, pvKind, { result: true });
  // 2026-12-01: 端末の学習は止めてある（L2_LR0 = 0）。学習のコードは残してあるので、学習率を戻して確かめる
  assert.strictEqual(c.L2_LR0, 0);
  c.L2_LR0 = 0.0024;
  c.Worker = undefined;
  c.l2learnedKeys = {};
  c.globalThis._dbAppliedKeys = {};
  const calls = [];
  const feats = [];
  const origF = c.getL2Features;
  c.getL2Features = function (b, pv, w, et, st, s, ex) {
    feats.push([b.racer_boat_number, et, st, pv ? pv.racer_course_number : null, ex.allBoats.map((x) => x.racer_boat_number)]);
    return origF(b, pv, w, et, st, s, ex);
  };
  c.l2Update = function (f6, idx) {
    calls.push([f6.length, idx]);
  };
  await c.learnFromResults();
  return { calls, feats, c };
}
t('鳴門 12R（1 号艇が欠場・2 号艇が 1 着）: 5 艇の特徴量で学習し、1 着は 5 艇の中の 0 番目', async () => {
  const { calls, feats } = await learnWith(14, 12, 'upstream');
  assert.deepStrictEqual(calls, [[5, 0]]);
  assert.deepStrictEqual(feats.map((x) => x[0]), [2, 3, 4, 5, 6]);
  feats.forEach((x) => assert.deepStrictEqual(x[4], [2, 3, 4, 5, 6], 'allBoats も出走した 5 艇'));
  assert.deepStrictEqual(feats.map((x) => x[3]), [1, 2, 3, 4, 5], '進入はスタート展示のとおり');
});
t('宮島 8R（2 号艇が欠場・1 号艇が 1 着）/ 若松 8R（6 号艇が欠場・3 号艇が 1 着。結果は Worker の行）', async () => {
  let r = await learnWith(17, 8, 'worker_old');
  assert.deepStrictEqual(r.calls, [[5, 0]]);
  assert.deepStrictEqual(r.feats.map((x) => x[0]), [1, 3, 4, 5, 6]);
  r = await learnWith(20, 8, 'worker_old');
  assert.deepStrictEqual(r.calls, [[5, 2]], '3 号艇は 5 艇の中の 2 番目');
  assert.deepStrictEqual(r.feats.map((x) => x[0]), [1, 2, 3, 4, 5]);
});
t('展示が無くても、結果の着順コード 16 で外す。進入の無い艇には枠を渡す', async () => {
  const { calls, feats } = await learnWith(14, 12, emptyPreview(14, 12));
  assert.deepStrictEqual(calls, [[5, 0]]);
  assert.deepStrictEqual(feats.map((x) => [x[0], x[3]]), [[2, 1], [3, 2], [4, 3], [5, 4], [6, 5]]);
  feats.forEach((x) => assert.deepStrictEqual([x[1], x[2]], [5, 5], '展示の順位は無し'));
});
t('スタート展示の後に欠場になった艇（ST が残る）を、展示の順位に入れない / 出走が 1 艇以下なら学習しない', async () => {
  const row = clone(rowOf(AB.previews_upstream, 14, 12));
  Object.assign(row.boats[0], { racer_start_timing: 0.01, racer_course_number: 1 });
  const { calls, feats } = await learnWith(14, 12, row);
  assert.deepStrictEqual(calls, [[5, 0]]);
  // ST: 2〜6 号艇は 0.07, 0.09, 0.04, -0.03, -0.08 → 5 艇の中の順位
  assert.deepStrictEqual(feats.map((x) => [x[0], x[2]]), [[2, 3], [3, 4], [4, 2], [5, 1], [6, 0]]);
  // 番組表の印で 5 艇が欠場（出走 1 艇）→ 学習しない
  const c = mk(14, 12, 'none', { result: true, flagProgram: [1, 3, 4, 5, 6] });
  c.l2learnedKeys = {};
  c.globalThis._dbAppliedKeys = {};
  const n = [];
  c.l2Update = (f6) => n.push(f6.length);
  await c.learnFromResults();
  assert.deepStrictEqual(n, []);
});
t('欠場の無いレースは 6 艇で学習する（これまでどおり）', async () => {
  const c = makeCtx();
  c.console = QUIET;
  c.L2_LR0 = 0.0024; // 端末の学習は止めてあるので、学習率を戻して確かめる（上の learnWith と同じ）
  c.programData = c.indexByStadiumRace({ programs: [today(BEFORE.programs[3])] }, 'programs');
  c.previewData = c.indexPreviews({ previews: [today(BEFORE.previews[3])] });
  const res = { race_date: todayIso(), race_stadium_number: 1, race_number: 1, race_technique_number: 1, boats: [3, 1, 2, 4, 5, 6].map((bn, i) => ({ racer_boat_number: bn, racer_place_number: i + 1, racer_course_number: bn })) };
  c.resultData = c.indexResults({ results: [res] });
  c.l2learnedKeys = {};
  c.globalThis._dbAppliedKeys = {};
  const calls = [];
  c.l2Update = (f6, idx) => calls.push([f6.length, idx]);
  await c.learnFromResults();
  assert.deepStrictEqual(calls, [[6, 2]]);
});

// ------------------------------------------------------------------------------------------
section('[画面: レース一覧]');
const listRow = (c, rno) => {
  const m = new RegExp('<tr data-action="openRace" data-arg-sid="\\d+" data-arg-rn="' + rno + '">(.*?)</tr>').exec(c._els.racesList.innerHTML);
  return m ? m[1] : '';
};
const cellsOf = (row) => row.match(/<td(?: class="[^"]*")?>.*?<\/td>/g) || [];
t('欠場の艇のセルは「欠場」（名前に取り消し線・印なし）。◎ は出走する艇に付く', () => {
  for (const r of RACES) {
    const c = withDom(mk(r.sid, r.rno, 'worker_old'));
    c.openStadium(String(r.sid));
    const cells = cellsOf(listRow(c, r.rno));
    assert.strictEqual(cells.length, 7, r.name + ': R の列 + 6 艇');
    const bn = r.absent[0];
    const name = rowOf(AB.programs, r.sid, r.rno).boats.find((b) => b.racer_boat_number === bn).racer_name;
    assert.strictEqual(cells[bn], '<td class="racer-cell absent"><s>' + name + '</s><br>欠場</td>', cells[bn]);
    const top = c.predictRace(r.sid, r.rno).marks[0].boat;
    assert.notStrictEqual(top, bn);
    for (let k = 1; k <= 6; k++) {
      if (k === bn) continue;
      assert.ok(!/欠場|absent/.test(cells[k]), cells[k]);
      assert.strictEqual(/◎/.test(cells[k]), k === top, k + ' 号艇の ◎');
    }
  }
});
t('展示の前でも、欠場の印があれば「欠場」（番組表だけの予想の表示）/ 欠場が無ければ 6 艇とも名前', () => {
  let c = withDom(mk(17, 8, 'none', { flagProgram: [2] }));
  c.openStadium('17');
  let cells = cellsOf(listRow(c, 8));
  assert.ok(/class="racer-cell absent"/.test(cells[2]) && /欠場/.test(cells[2]));
  assert.strictEqual(cells.filter((x) => /◎/.test(x)).length, 1);
  assert.ok(!/◎/.test(cells[2]));
  c = withDom(mk(17, 8, 'none'));
  c.openStadium('17');
  cells = cellsOf(listRow(c, 8));
  assert.ok(!cells.some((x) => /欠場|absent/.test(x)));
  assert.strictEqual(cells.filter((x) => /class="racer-cell"/.test(x)).length, 6);
});
t('確定したレース: 締切時点の予想（欠場が分かる前に保存。1 号艇が ◎）を出していても、欠場の艇のセルは「欠場」', () => {
  const c = withDom(mk(14, 12, 'upstream', { result: true, closeInMin: -30 }));
  const snap = { marks: [1, 2, 3, 4, 5, 6].map((b, i) => ({ boat: b, prob: [0.5, 0.2, 0.1, 0.1, 0.05, 0.05][i], score: 50 - i, mark: ['◎', '○', '▲', '△', '×', '×'][i] })), trifecta: [{ combo: '1-2-3', prob: 0.1 }], exacta: [{ combo: '1-2', prob: 0.2 }], raceType: 'honmei', typeCls: 'type-honmei', typeLabel: '本命', confidence: 50, confStars: 3 };
  c.localStorage.setItem('boatrace_history', JSON.stringify([{ date: c.todayStr(), stadium: 14, race: 12, predicted: [1, 2, 3, 4, 5, 6], trifecta_bets: ['1-2-3'], exacta_bets: ['1-2'], ana_bets: [], pred_snapshot: snap, actual: [2, 4, 3, 6, 5], mark_probs: [], raceType: 'honmei' }]));
  c.openStadium('14');
  const cells = cellsOf(listRow(c, 12));
  assert.ok(/class="racer-cell absent"/.test(cells[1]), cells[1]);
  assert.ok(!cells.some((x) => /◎/.test(x)), '欠場の艇に ◎ を出さない（締切時点の本命が欠場だった）');
});

// ------------------------------------------------------------------------------------------
section('[画面: レース詳細]');
t('先頭に「N号艇 名前 は欠場です」/ 出走表の選手名に「欠場」の印（予想の印は付けない）', () => {
  for (const r of RACES) {
    const c = withDom(mk(r.sid, r.rno, 'worker_old'));
    c.openRace(String(r.sid), String(r.rno));
    const bn = r.absent[0];
    const name = rowOf(AB.programs, r.sid, r.rno).boats.find((b) => b.racer_boat_number === bn).racer_name;
    const wx = c._els.detailWeather.innerHTML;
    assert.ok(wx.startsWith('<div class="absent-note">' + bn + '号艇 ' + name + ' は欠場です<br><span>予想と買い目から外しています</span></div>'), wx.slice(0, 200));
    const boats = c._els.detailBoats.innerHTML;
    const tags = boats.match(/<span class="absent-tag">欠場<\/span>/g) || [];
    assert.strictEqual(tags.length, 1, r.name);
    const cell = new RegExp('<td[^>]*>(?:(?!</td>).)*' + name + '(?:(?!</td>).)*</td>').exec(boats)[0];
    assert.ok(/text-decoration:line-through/.test(cell) && /absent-tag/.test(cell), cell);
    assert.ok(!/[◎○▲△×]/.test(cell.replace(/<img[^>]*>/, '')), '欠場の艇に予想の印は無い: ' + cell);
  }
});
t('結果の後に作った予想も、レース詳細で 的中 / 不的中 を出し、その旨を小さく添える（2026-12-10。成績に数える）', () => {
  const snap = { marks: [2, 4, 3, 6, 5, 1].map((b, i) => ({ boat: b, prob: [0.5, 0.2, 0.1, 0.1, 0.05, 0.05][i], score: 50 - i, mark: ['◎', '○', '▲', '△', '×', '×'][i] })), trifecta: [{ combo: '2-4-3', prob: 0.1 }], exacta: [{ combo: '2-4', prob: 0.2 }], raceType: 'honmei', typeCls: 'type-honmei', typeLabel: '本命', confidence: 50, confStars: 3 };
  const entry = (bf, combo) => ({ date: null, stadium: 14, race: 12, predicted: [2, 4, 3, 6, 5, 1], trifecta_bets: [combo], exacta_bets: ['2-4'], ana_bets: [], pred_snapshot: Object.assign({}, snap, { trifecta: [{ combo, prob: 0.1 }] }), actual: [2, 4, 3, 6, 5], mark_probs: [], raceType: 'honmei', backfilled: bf });
  const run = (bf, combo) => {
    const c = withDom(mk(14, 12, 'upstream', { result: true, closeInMin: -30 }));
    const e = entry(bf, combo);
    e.date = c.todayStr();
    c.localStorage.setItem('boatrace_history', JSON.stringify([e]));
    c.openRace('14', '12');
    return c._els.detailResult.innerHTML;
  };
  let html = run(true, '2-4-3');
  assert.ok(/class="hit">3連単 的中!<\/div>/.test(html), html.slice(-400));
  assert.ok(html.includes('結果が出た後に作った予想です'), html.slice(-300));
  assert.ok(!/参考|成績に入れていません/.test(html), html.slice(-300));
  html = run(true, '1-2-3');
  assert.ok(/class="miss">不的中<\/div>/.test(html), html.slice(-400));
  assert.ok(html.includes('結果が出た後に作った予想です'));
  html = run(false, '2-4-3');
  assert.ok(/class="hit">3連単 的中!<\/div>/.test(html));
  assert.ok(!html.includes('結果が出た後に作った予想です'), '締切の前・締切の時点の予想に添えた');
});
t('欠場の帯は気象の欄の前に足す（気象の表示は残る）', () => {
  const c = withDom(mk(14, 12, 'upstream'));
  c.openRace('14', '12');
  const wx = c._els.detailWeather.innerHTML;
  const bar = c._weatherBarHtml(c.previewData['14']['12']);
  assert.ok(bar.length > 50 && /6m/.test(bar), '気象の欄が作れていない（テストの前提）: ' + bar.slice(0, 120));
  assert.ok(wx.startsWith('<div class="absent-note">'), wx.slice(0, 80));
  assert.ok(wx.endsWith(bar), '気象の欄が残っていない: ' + wx.slice(-160));
});
t('欠場が無ければ帯も印も出さない', () => {
  const c = withDom(mk(14, 12, 'none'));
  c.openRace('14', '12');
  assert.ok(!/absent-note/.test(c._els.detailWeather.innerHTML));
  assert.ok(!/absent-tag/.test(c._els.detailBoats.innerHTML));
});
t('2 艇欠場は「、」でつなぐ / 選手名は escape する', () => {
  const row = clone(rowOf(AB.previews_upstream, 14, 12));
  Object.assign(row.boats[5], { racer_exhibition_time: 0, racer_start_timing: null, racer_course_number: null });
  const c = withDom(mk(14, 12, row));
  c.programData['14']['12'].boats[5].racer_name = '<b>垂水</b>';
  c.openRace('14', '12');
  const wx = c._els.detailWeather.innerHTML;
  assert.ok(wx.includes('1号艇 黒野 元基、6号艇 &lt;b&gt;垂水&lt;/b&gt; は欠場です'), wx.slice(0, 200));
});
t('確定したレース: 結果の着順コード 16 でも出す。表示中の予想が欠場の艇を含む時は、そう書く', () => {
  // 展示は無く（previews なし）、結果（上流の行）だけがある
  let c = withDom(mk(14, 12, 'none', { result: true, closeInMin: -30 }));
  c.openRace('14', '12');
  let wx = c._els.detailWeather.innerHTML;
  assert.ok(wx.includes('1号艇 黒野 元基 は欠場です'), wx.slice(0, 200));
  // 予想は結果を見ない（Web Worker と同じ入力）ので、この場合の予想には 1 号艇が入っている
  assert.ok(wx.includes('<span>表示中の予想は、欠場が分かる前のものです</span>'), wx.slice(0, 260));
  // その予想は 1 号艇にも印を付けているが、出走表の 1 号艇は「欠場」だけ（予想の印は出さない）
  assert.ok(c.predictRace(14, 12).marks.some((m) => m.boat === 1 && m.mark), 'この場面の予想は 1 号艇に印がある（テストの前提）');
  const cell1 = /<td[^>]*>(?:(?!<\/td>).)*黒野 元基(?:(?!<\/td>).)*<\/td>/.exec(c._els.detailBoats.innerHTML)[0];
  assert.ok(/<span class="absent-tag">欠場<\/span>/.test(cell1), cell1);
  assert.ok(!/[◎○▲△×]/.test(cell1.replace(/<img[^>]*>/, '')), '欠場の艇に予想の印を出さない: ' + cell1);
  // 展示もある時は、予想から外れている
  c = withDom(mk(14, 12, 'upstream', { result: true, closeInMin: -30 }));
  c.openRace('14', '12');
  wx = c._els.detailWeather.innerHTML;
  assert.ok(wx.includes('<span>予想と買い目から外しています</span>'), wx.slice(0, 260));
});
t('index.html: 欠場の表示の class が定義されている（縦に積む部品の line-height は px）', () => {
  assert.ok(/\.racer-cell\.absent\{[^}]*color:/.test(INDEX_HTML));
  const note = /\.absent-note\{([^}]*)\}/.exec(INDEX_HTML);
  assert.ok(note && /line-height:\d+px/.test(note[1]), note && note[1]);
  const tag = /\.absent-tag\{([^}]*)\}/.exec(INDEX_HTML);
  assert.ok(tag && /line-height:\d+px/.test(tag[1]) && /background:#[0-9A-Fa-f]{6}/.test(tag[1]), tag && tag[1]);
});

// ------------------------------------------------------------------------------------------
section('[お気に入り選手・まもなく締切]');
function favCtx(sid, rno, pvKind, opt) {
  const c = mk(sid, rno, pvKind, opt);
  const prog = c.programData[String(sid)][String(rno)];
  const favs = prog.boats.map((b, i) => ({ id: String(b.racer_number), name: b.racer_name, ts: i }));
  c.localStorage.setItem('boatrace_fav_racers', JSON.stringify(favs));
  c.settings.favNotifyMin = 15;
  return c;
}
t('_racerEntryStatus: 欠場の選手は「欠場」（締切前でも。open ではないので印・通知・次の出走の対象外）', () => {
  const c = favCtx(14, 12, 'upstream', { closeInMin: 10 });
  const now = Date.now();
  const idx = c._racerTodayIndex();
  const e1 = idx['4960'][0]; // 1 号艇 黒野 元基
  const e2 = idx['4950'][0]; // 2 号艇
  assert.deepStrictEqual(plain(c._racerEntryStatus(e1, now)), { kind: 'absent', text: '欠場' });
  assert.strictEqual(c._racerEntryStatus(e2, now).kind, 'open');
  assert.strictEqual(c._entryAbsent(e1), true);
  assert.strictEqual(c._entryAbsent(e2), false);
  // 一覧の 1 行
  assert.strictEqual(c._racerTodayLine([e1], now, true), '12R（欠場）');
});
t('締切前の通知に、欠場の選手を入れない', () => {
  const c = favCtx(14, 12, 'upstream', { closeInMin: 10 });
  const due = plain(c._favNotifyDue(Date.now()));
  assert.strictEqual(due.length, 1);
  assert.deepStrictEqual(due[0].who.map((w) => w.boat).sort(), [2, 3, 4, 5, 6]);
  // お気に入りが欠場の選手だけなら、通知そのものが無い
  c.localStorage.setItem('boatrace_fav_racers', JSON.stringify([{ id: '4960', name: '黒野 元基', ts: 1 }]));
  assert.deepStrictEqual(plain(c._favNotifyDue(Date.now())), []);
  assert.strictEqual(c._favInRace(14, 12), false, 'まもなく締切の ★ も付けない');
  c.localStorage.setItem('boatrace_fav_racers', JSON.stringify([{ id: '4950', name: '高岡 竜也', ts: 1 }]));
  assert.strictEqual(c._favInRace(14, 12), true);
});
t('確定後は「着順なし」ではなく「欠場」（結果の着順コード 16）/ 中止のレースは「中止」が先', () => {
  const c = favCtx(14, 12, 'none', { result: true, closeInMin: -30 });
  const e1 = c._racerTodayIndex()['4960'][0];
  assert.deepStrictEqual(plain(c._racerEntryStatus(e1, Date.now())), { kind: 'absent', text: '欠場' });
  const e2 = c._racerTodayIndex()['4950'][0];
  assert.deepStrictEqual(plain(c._racerEntryStatus(e2, Date.now())), { kind: 'done', place: 1, text: '1着' });
  c.resultData['14']['12'].isCancelled = true;
  assert.strictEqual(c._racerEntryStatus(e1, Date.now()).kind, 'cancel');
});
t('TOP のお気に入りの帯: 欠場は下（確定と同じ並び）で、赤い字。AI の印は付けない', () => {
  const c = favCtx(14, 12, 'upstream', { closeInMin: 10 });
  const now = Date.now();
  const rows = c._favEntriesToday(now).rows;
  assert.strictEqual(rows.length, 6);
  assert.strictEqual(rows[rows.length - 1].st.kind, 'absent');
  assert.strictEqual(rows[rows.length - 1].e.boat, 1);
  const html = c._favStripHtml(now);
  const lines = html.match(/<div class="fav-row.*?<\/div>/g) || [];
  assert.strictEqual(lines.length, 6, html);
  const last = lines[lines.length - 1];
  assert.ok(/^<div class="fav-row done"/.test(last) && /class="fav-st c-danger">欠場</.test(last) && /黒野 元基/.test(last), last);
  assert.ok(!/fav-note/.test(last), 'AI の印を出さない: ' + last);
  // 出走する 5 人の行は締切前の行（印が付く）
  lines.slice(0, 5).forEach((x) => assert.ok(/^<div class="fav-row"/.test(x) && /fav-note/.test(x), x));
});
t('選手ページの「本日の出走」: 欠場は赤い字で「欠場」、AI の印は付けない', () => {
  const c = favCtx(14, 12, 'upstream', { closeInMin: 10 });
  const now = Date.now();
  const row = (id) => (c._racerDetailHtml(id, 'list', now).match(/<div class="fav-row.*?<\/div>/g) || [])[0] || '';
  const ab = row('4960');
  assert.ok(/^<div class="fav-row done"/.test(ab) && /<span class="fav-st c-danger">欠場</.test(ab), ab);
  assert.ok(!/fav-note/.test(ab), ab);
  const run = row('4950');
  assert.ok(/^<div class="fav-row"/.test(run) && /fav-note">AI ◎/.test(run) && !/c-danger/.test(run), run);
});
t('まもなく締切の ◎ は出走する艇', () => {
  for (const r of RACES) {
    const c = withDom(mk(r.sid, r.rno, 'worker_old', { closeInMin: 10 }));
    c._renderSoonStrip(Date.now());
    const m = /<span class="soon-mark">◎(\d)<\/span>/.exec(c._els.soonStrip.innerHTML);
    assert.ok(m, c._els.soonStrip.innerHTML);
    assert.ok(r.absent.indexOf(Number(m[1])) < 0, r.name + ': ◎' + m[1]);
    assert.strictEqual(Number(m[1]), c.predictRace(r.sid, r.rno).marks[0].boat);
  }
});

// ------------------------------------------------------------------------------------------
section('[previews の受け取り: 欠場の印を落とさない]');
t('_filterStalePreviews: 展示も気象も無いが欠場の印のある行は残す（印の無い空の行は従来どおり落とす）', () => {
  const a = emptyPreview(14, 12);
  a.boats[0].racer_absent = true;
  const b = emptyPreview(14, 11);
  const out = H._filterStalePreviews({ previews: [a, b], updated_at: 'x' });
  assert.deepStrictEqual(out.previews.map((r) => r.race_number), [12]);
  // boats が艇番をキーにした形でも
  const o = emptyPreview(17, 8);
  o.boats = { 2: { racer_boat_number: 2, racer_absent: true } };
  assert.strictEqual(H._filterStalePreviews({ previews: [o] }).previews.length, 1);
});
t('indexPreviews を通っても印は残る（Worker の応答の形 = 艇番をキーにしたオブジェクト）', () => {
  const o = emptyPreview(14, 12);
  o.boats = { 1: { racer_boat_number: 1, racer_absent: true }, 2: { racer_boat_number: 2, racer_exhibition_time: 0 } };
  const idx = makeCtx().indexPreviews({ previews: [o] });
  assert.strictEqual(idx['14']['12'].boats['1'].racer_absent, true);
});
t('_notePreviewAbsent: 行が無ければ作る / 新しく付いた時だけ true / 1〜6 以外は無視', () => {
  const c = mk(14, 12, 'none');
  assert.strictEqual(c._notePreviewAbsent(14, 12, [1]), true);
  const row = c.previewData[14][12];
  assert.strictEqual(row.boats[1].racer_absent, true);
  assert.strictEqual(row.race_date, todayIso(), '今日の行として作る');
  assert.strictEqual(c._notePreviewAbsent(14, 12, [1]), false, '2 回目は変化なし');
  assert.strictEqual(c._notePreviewAbsent(14, 12, [0, 7, 'x', null]), false);
  assert.strictEqual(c._notePreviewAbsent(14, 12, ['3']), true);
  assert.deepStrictEqual(plain(c.absentBoatList(c.raceAbsentBoats(c.programData['14']['12'], c.previewData[14][12]))), [1, 3]);
  // 既にある行（展示あり）には、印だけ足す
  const d = mk(17, 8, 'upstream');
  assert.strictEqual(d._notePreviewAbsent(17, 8, [2]), true);
  assert.strictEqual(d.previewData['17']['8'].boats['2'].racer_absent, true);
  assert.strictEqual(d.previewData['17']['8'].boats['1'].racer_exhibition_time, 6.84);
  // 予想から外れる
  assert.deepStrictEqual(c.predictRace(14, 12).marks.map((m) => m.boat).sort(), [2, 4, 5, 6]);
});
t('_mergePreviewIndex: 新しい応答に印が無くても、表示済みの今日の行の印は残す', () => {
  const c = mk(14, 12, 'none');
  c._notePreviewAbsent(14, 12, [1]);
  // (a) 新しい応答に同じレースの行がある（印なし・展示なし）
  let next = c.indexPreviews({ previews: [today(emptyPreview(14, 12, { race_wind: 3 }))] });
  let merged = c._mergePreviewIndex(next);
  assert.strictEqual(merged['14']['12'].boats['1'].racer_absent, true);
  assert.strictEqual(merged['14']['12'].weather.wind_speed, 3, '新しい行の中身はそのまま');
  // (b) 新しい応答にそのレースの行が無い（展示も気象も無い行は _filterStalePreviews が落とす）
  merged = c._mergePreviewIndex({});
  assert.strictEqual(merged['14']['12'].boats['1'].racer_absent, true);
  // (c) 番組表に無いレースの行は残さない
  const d = mk(14, 12, 'none');
  d._notePreviewAbsent(14, 11, [1]);
  assert.ok(!(d._mergePreviewIndex({})['14'] || {})['11']);
});
t('_mergePreviewIndex: 別の日の行の印は持ち越さない', () => {
  const c = mk(14, 12, 'none');
  c._notePreviewAbsent(14, 12, [1]);
  c.previewData[14][12].race_date = '2020-01-01';
  let merged = c._mergePreviewIndex(c.indexPreviews({ previews: [today(emptyPreview(14, 12, { race_wind: 3 }))] }));
  assert.ok(!merged['14']['12'].boats['1'].racer_absent);
  merged = c._mergePreviewIndex({});
  assert.ok(!(merged['14'] || {})['12']);
  // 新しい応答の行が今日のものでない時も、印を書かない（今日の行の印を、別の日の行へ移さない）
  const e = mk(14, 12, 'none');
  e._notePreviewAbsent(14, 12, [1]);
  const other = { 14: { 12: Object.assign(emptyPreview(14, 12), { race_date: '2020-01-01', boats: { 1: { racer_boat_number: 1 } } }) } };
  assert.ok(!e._mergePreviewIndex(other)['14']['12'].boats['1'].racer_absent);
  // race_date の無い行（data/previews から作った行）の印も持ち越さない
  delete c.previewData[14][12].race_date;
  merged = c._mergePreviewIndex(c.indexPreviews({ previews: [today(emptyPreview(14, 12, { race_wind: 3 }))] }));
  assert.ok(!merged['14']['12'].boats['1'].racer_absent);
});
t('_loadPreviewLive: 展示の前の応答 { pending, absent: [1] } から印を取り込む（展示は後で取り直す）', async () => {
  const c = mk(14, 12, 'none', { closeInMin: 20 });
  c.WORKER_BASE = 'https://worker.test';
  const urls = [];
  c.fetch = (u) => {
    urls.push(u);
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ pending: true, absent: [1] }) });
  };
  const rev = c._dRev;
  c._loadPreviewLive(14, 12);
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(urls.length, 1);
  assert.ok(/\/beforeinfo-proxy\?jcd=14&race=12&hd=\d{8}/.test(urls[0]), urls[0]);
  assert.strictEqual(c.previewData[14][12].boats[1].racer_absent, true);
  assert.ok(c._dRev > rev, '描き直しの合図');
  assert.deepStrictEqual(c.predictRace(14, 12).marks.map((m) => m.boat).sort(), [2, 3, 4, 5, 6]);
  // 印の無い pending は何も変えない
  const d = mk(14, 12, 'none', { closeInMin: 20 });
  d.WORKER_BASE = 'https://worker.test';
  d.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ pending: true }) });
  const rev2 = d._dRev;
  d._loadPreviewLive(14, 12);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(!(d.previewData[14] || {})[12]);
  assert.strictEqual(d._dRev, rev2);
});
t('_loadPreviewLive: 展示の応答の艇の racer_absent を、表示済みの行に取り込む', async () => {
  const c = mk(14, 12, emptyPreview(14, 12, { race_wind: 2 }), { closeInMin: 20 });
  c.WORKER_BASE = 'https://worker.test';
  const boats = {};
  rowOf(AB.previews_upstream, 14, 12).boats.forEach((b) => {
    boats[b.racer_boat_number] = Object.assign({}, b);
  });
  boats[1].racer_absent = true;
  c.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ race_stadium_number: 14, race_number: 12, race_date: todayIso(), boats }) });
  c._loadPreviewLive(14, 12);
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(c.previewData['14']['12'].boats['1'].racer_absent, true);
  assert.strictEqual(c.previewData['14']['12'].boats['2'].racer_exhibition_time, 6.89);
});

runAll();
