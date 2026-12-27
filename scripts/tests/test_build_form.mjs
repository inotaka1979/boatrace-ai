/**
 * scripts/build_form.mjs（選手・モーター・場の成績の集計 data/db/form.json を作る・進める。2026-12-01）
 *
 *   - 日付と時刻（JST）/ 取得元を合わせる (mergeDay) / そろい具合 (coverage) / 足し直しの判定 (isBetter)
 *   - 取得元: 上流の日別ファイル・Worker の今の配信・リポジトリ（1 件ずつ取る・その日の行だけ・取れない時は無いものとする）
 *   - 進め方 (update): 当日ぶんは 21 時から / 結果が少ない日は待つ / 番組表の無い日は待ってから飛ばす /
 *     最後に足した日は、結果が増えたら足し直す / 次の日を足したら足し直さない / 1 回の上限
 *   - 毎晩の進め方で作った集計は、最初から作った集計と同じ
 *   - 最初から作る (bootstrap) / 書き出し (writeState) / コマンド
 *
 *   node scripts/tests/test_build_form.mjs
 */
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as BF from '../build_form.mjs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FU = require('../form_update.js');
const SCRIPT = path.join(__dirname, '..', 'build_form.mjs');
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'form_day_20261129.json'), 'utf8'));

let pass = 0,
  fail = 0;
const queue = [];
function t(name, fn) {
  queue.push([name, fn]);
}
async function runAll() {
  for (const [name, fn] of queue) {
    if (fn === null) {
      console.log(name);
      continue;
    }
    try {
      await fn();
      console.log('  PASS:', name);
      pass++;
    } catch (e) {
      console.log('  FAIL:', name, '\n    ', e && e.message);
      fail++;
    }
  }
}
const section = (s) => queue.push([s, null]);

// ---------- 作ったデータ ----------

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const dash = (ymd) => ymd.slice(0, 4) + '-' + ymd.slice(4, 6) + '-' + ymd.slice(6, 8);

/**
 * 1 日ぶんの行を作る（上流の日別ファイルと同じ形）。
 *   venues = 場の番号 / races = 1 場のレース数 / resRaces = 結果のあるレース数（締切の早い順。既定は全部）/
 *   exRaces = 展示のあるレース数（既定は全部）
 */
function mkDay(ymd, { venues = [3, 12], races = 12, resRaces, exRaces } = {}) {
  const rnd = rng(+ymd);
  const programs = [],
    previews = [],
    results = [];
  const all = [];
  for (const v of venues) for (let r = 1; r <= races; r++) all.push([v, r]);
  // 締切の順: レース番号 → 場
  all.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const nRes = resRaces == null ? all.length : resRaces,
    nEx = exRaces == null ? all.length : exRaces;
  all.forEach(([v, r], idx) => {
    const base = { race_date: dash(ymd), race_stadium_number: v, race_number: r };
    const hh = String(10 + Math.floor(idx / 6)).padStart(2, '0'),
      mm = String((idx % 6) * 10).padStart(2, '0');
    programs.push({
      ...base,
      race_closed_at: `${dash(ymd)} ${hh}:${mm}:00`,
      race_title: '作った開催',
      boats: [1, 2, 3, 4, 5, 6].map((b) => ({
        racer_boat_number: b,
        racer_number: 3000 + v * 100 + (((r - 1) * 6 + b - 1) % 30),
        racer_assigned_motor_number: 10 + (((r - 1) * 6 + b - 1) % 30),
        racer_assigned_motor_top_2_percent: 30 + b,
      })),
    });
    if (idx < nEx) {
      previews.push({
        ...base,
        boats: [1, 2, 3, 4, 5, 6].map((b) => ({
          racer_boat_number: b,
          racer_course_number: b,
          racer_start_timing: Math.round((0.05 + rnd() * 0.2) * 100) / 100,
          racer_exhibition_time: Math.round((6.6 + rnd() * 0.4) * 100) / 100,
        })),
      });
    }
    if (idx < nRes) {
      const order = [1, 2, 3, 4, 5, 6].sort(() => rnd() - 0.5);
      results.push({
        ...base,
        boats: [1, 2, 3, 4, 5, 6].map((b) => ({
          racer_boat_number: b,
          racer_course_number: b,
          racer_start_timing: Math.round((0.08 + rnd() * 0.15) * 100) / 100,
          racer_place_number: order.indexOf(b) + 1,
        })),
      });
    }
  });
  return { programs, previews, results };
}
// 結果・展示の一部だけ（取得の途中の姿）
const partial = (day, nRes, nEx) => ({
  programs: day.programs,
  previews: nEx == null ? day.previews : day.previews.slice(0, nEx),
  results: day.results.slice(0, nRes),
});
const clone = (o) => JSON.parse(JSON.stringify(o));
// JST の時刻 → ミリ秒
const jst = (ymd, hh, mm = 0) =>
  Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8), hh, mm) - 9 * 3600 * 1000;

// 3 日ぶん足した集計（最後の日は「足し直せる」形）と、その日のデータ
const D0 = '20261127',
  D1 = '20261128',
  D2 = '20261129',
  D3 = '20261130',
  D4 = '20261201';
const DAYS = {};
for (const d of [D0, D1, D2, D3, D4, '20261202', '20261203', '20261204', '20261205', '20261206', '20261207', '20261208'])
  DAYS[d] = mkDay(d);
function baseState(upto = D1) {
  const st = FU.formNew();
  for (const d of Object.keys(DAYS).sort()) {
    if (d > upto) break;
    FU.formApplyDayOpen(st, d, DAYS[d].programs, DAYS[d].previews, DAYS[d].results);
    st.cov = BF.coverage(DAYS[d]);
  }
  return st;
}
// 集計の中身（控え p・そろい具合を除く）が同じか
const core = (st) => ({ asof: st.asof, day: st.day, r: st.r, m: st.m, vc: st.vc });
const sameCore = (a, b, msg) => assert.deepStrictEqual(clone(core(a)), clone(core(b)), msg);
const getDayFrom = (map, calls) => async (ymd) => {
  if (calls) calls.push(ymd);
  return map[ymd] || null;
};

// ---------- 日付と時刻 ----------

section('[日付と時刻]');
t('ymdAdd: 月末・年末・うるう日をまたぐ', () => {
  assert.strictEqual(BF.ymdAdd('20261130', 1), '20261201');
  assert.strictEqual(BF.ymdAdd('20261231', 1), '20270101');
  assert.strictEqual(BF.ymdAdd('20280228', 1), '20280229');
  assert.strictEqual(BF.ymdAdd('20280301', -1), '20280229');
  assert.strictEqual(BF.ymdAdd('20270301', -1), '20270228');
  assert.strictEqual(BF.ymdAdd('20261130', 0), '20261130');
  assert.strictEqual(BF.ymdAdd('20261130', 40), '20270109');
});
t('todayJst / hourJst: 日本時間（UTC 15 時で日付が変わる）', () => {
  const a = Date.UTC(2026, 10, 30, 14, 59); // 23:59 JST
  const b = Date.UTC(2026, 10, 30, 15, 0); // 翌 0:00 JST
  assert.strictEqual(BF.todayJst(a), '20261130');
  assert.strictEqual(BF.hourJst(a), 23);
  assert.strictEqual(BF.todayJst(b), '20261201');
  assert.strictEqual(BF.hourJst(b), 0);
  assert.strictEqual(BF.hourJst(Date.UTC(2026, 10, 30, 12, 0)), 21);
  assert.strictEqual(jst('20261130', 21), Date.UTC(2026, 10, 30, 12, 0), 'テストの時刻の作り方');
  // 時刻を渡さなければ今
  assert.ok(/^\d{8}$/.test(BF.todayJst()));
  assert.ok(BF.hourJst() >= 0 && BF.hourJst() <= 23);
});
t('決めた値: 当日ぶんは 21 時から・翌日 6 時・結果は半分・番組表は 7 日待つ', () => {
  assert.strictEqual(BF.EVENING_HOUR, 21);
  assert.strictEqual(BF.LATE_HOUR, 6);
  assert.strictEqual(BF.MIN_RES_FRACTION, 0.5);
  assert.strictEqual(BF.GIVE_UP_DAYS, 7);
  assert.strictEqual(BF.FIRST_DAY, '20161001');
  assert.deepStrictEqual(BF.KINDS, ['programs', 'previews', 'results']);
});

// ---------- 取得元を合わせる ----------

section('[取得元を合わせる mergeDay]');
t('hasFinisher: 着順 1〜6 の艇がいる行だけ（コードだけ・空・boats がオブジェクトでも）', () => {
  assert.strictEqual(BF.hasFinisher({ boats: [{ racer_place_number: 1 }] }), true);
  assert.strictEqual(BF.hasFinisher({ boats: { 3: { racer_place_number: 6 } } }), true);
  assert.strictEqual(BF.hasFinisher({ boats: [{ racer_place_number: 9 }, { racer_place_number: 16 }] }), false);
  assert.strictEqual(BF.hasFinisher({ boats: [{ racer_place_number: null }, null] }), false);
  assert.strictEqual(BF.hasFinisher({ boats: [{ racer_place_number: '1' }] }), false, '文字は数に数えない');
  assert.strictEqual(BF.hasFinisher({}), false);
  assert.strictEqual(BF.hasFinisher(null), false);
});
t('番組表: 先の取得元の行。先に無いレースは、後の取得元から', () => {
  const a = { programs: [{ race_stadium_number: 1, race_number: 1, race_title: '先' }] };
  const b = {
    programs: [
      { race_stadium_number: 1, race_number: 1, race_title: '後' },
      { race_stadium_number: 1, race_number: 2, race_title: '後だけ' },
    ],
  };
  const m = BF.mergeDay([a, b]);
  assert.strictEqual(m.programs.length, 2);
  assert.strictEqual(m.programs.find((r) => r.race_number === 1).race_title, '先');
  assert.strictEqual(m.programs.find((r) => r.race_number === 2).race_title, '後だけ');
  assert.deepStrictEqual(m.results, []);
  assert.deepStrictEqual(m.previews, []);
});
t('結果: 着順の付いた行を採る（先の取得元が、まだ空の行でも）', () => {
  const empty = { race_stadium_number: 1, race_number: 1, boats: [1, 2, 3, 4, 5, 6].map(() => ({ racer_place_number: null })) };
  const done = {
    race_stadium_number: 1,
    race_number: 1,
    boats: [1, 2, 3, 4, 5, 6].map((b) => ({ racer_boat_number: b, racer_place_number: b })),
  };
  assert.strictEqual(BF.mergeDay([{ results: [empty] }, { results: [done] }]).results[0], done);
  assert.strictEqual(BF.mergeDay([{ results: [done] }, { results: [empty] }]).results[0], done);
  // コードだけの行（全艇が着順なし）より、着順の付いた行
  const codes = { race_stadium_number: 1, race_number: 1, boats: [1, 2, 3, 4, 5, 6].map(() => ({ racer_place_number: 9 })) };
  const one = { race_stadium_number: 1, race_number: 1, boats: [{ racer_boat_number: 1, racer_place_number: 1 }] };
  assert.strictEqual(BF.mergeDay([{ results: [codes] }, { results: [one] }]).results[0], one);
});
t('結果: 着順の付いた行どうしなら、着順の欄が多い方（上流は着順なしの艇にもコードを入れる）', () => {
  // 実データ: 自前の取得は、着順の付かなかった艇の行が無い。上流は 6 艇ぶんある
  const cnt = (row) => (row.boats || []).filter((b) => b && typeof b.racer_place_number === 'number').length;
  const upBy = new Map(FX.upstream.results.map((r) => [r.race_stadium_number + '_' + r.race_number, r]));
  const fewer = FX.repo.results.filter((r) => cnt(r) < cnt(upBy.get(r.race_stadium_number + '_' + r.race_number)));
  assert.ok(fewer.length >= 1, '実データに、自前の行の方が少ないレースがある（' + fewer.length + '）');
  for (const order of [
    [FX.upstream, FX.repo],
    [FX.repo, FX.upstream],
  ]) {
    const m = BF.mergeDay(order);
    assert.strictEqual(m.results.length, 24);
    for (const r of fewer) {
      const got = m.results.find((x) => x.race_stadium_number === r.race_stadium_number && x.race_number === r.race_number);
      assert.strictEqual(got, upBy.get(r.race_stadium_number + '_' + r.race_number), '上流の行を採る');
    }
  }
  // 同じ数なら、先の取得元
  const a = { race_stadium_number: 1, race_number: 1, boats: [{ racer_place_number: 1 }], src: 'a' };
  const b = { race_stadium_number: 1, race_number: 1, boats: [{ racer_place_number: 1 }], src: 'b' };
  assert.strictEqual(BF.mergeDay([{ results: [a] }, { results: [b] }]).results[0].src, 'a');
});
t('中止: どれかの取得元に「レース中止」の印があり、どこにも着順が無い時だけ、採った行に印が付く', () => {
  const row = (n, o) => ({ race_stadium_number: 1, race_number: n, ...o });
  const blank = { boats: [1, 2, 3, 4, 5, 6].map(() => ({ racer_place_number: null })) };
  const done = { boats: [{ racer_boat_number: 1, racer_place_number: 1 }] };
  const up = { results: [row(1, blank), row(2, blank), row(3, done), row(4, blank)] };
  const repo = {
    results: [row(1, { boats: [], race_cancelled: true }), row(3, { boats: [], race_cancelled: true }), row(5, { boats: [], race_cancelled: true })],
  };
  for (const order of [[up, repo], [repo, up]]) {
    const m = BF.mergeDay(order).results;
    const flag = (n) => BF.isCancelled(m.find((r) => r.race_number === n));
    assert.deepStrictEqual([1, 2, 3, 4, 5].map(flag), [true, false, false, false, true]);
    assert.ok(!m.find((r) => r.race_number === 3).race_cancelled, '着順のある行に印を移さない');
  }
  assert.ok(!('race_cancelled' in up.results[0]), '元の行は書き換えない');
  assert.strictEqual(BF.isCancelled({ race_cancelled: true, ...done }), false, '着順があれば中止ではない');
  assert.strictEqual(BF.isCancelled(row(1, blank)), false, '印が無ければ、まだ取れていないと見る');
  assert.strictEqual(BF.isCancelled(null), false);
});
t('withoutCancelled: 中止のレースだけを番組表から除く（番組表に無い中止は数えない）', () => {
  const p = (n) => ({ race_stadium_number: 1, race_number: n });
  const day = {
    programs: [p(1), p(2), p(2), p(3)],
    results: [{ ...p(2), race_cancelled: true }, { ...p(3), boats: [] }, { ...p(9), race_cancelled: true }],
    previews: [],
  };
  const h = BF.withoutCancelled(day);
  assert.deepStrictEqual([h.day.programs.map((x) => x.race_number), h.cancelled], [[1, 3], 1]);
  assert.strictEqual(day.programs.length, 4);
  assert.deepStrictEqual(BF.coverage(BF.withoutCancelled(null).day), { np: 0, res: 0, ex: 0 });
});
t('展示: 展示タイムの多い行。同じ数なら先の取得元。boats がオブジェクト（アプリ・Worker の形）でも数える', () => {
  const none = { race_stadium_number: 1, race_number: 1, boats: [1, 2, 3, 4, 5, 6].map(() => ({ racer_exhibition_time: 0 })), src: 'none' };
  const obj = {
    race_stadium_number: 1,
    race_number: 1,
    boats: { 1: { racer_exhibition_time: 6.7 }, 2: { racer_exhibition_time: 6.8 }, 3: null },
    src: 'obj',
  };
  const arr = {
    race_stadium_number: 1,
    race_number: 1,
    boats: [1, 2, 3, 4, 5, 6].map(() => ({ racer_exhibition_time: 6.75 })),
    src: 'arr',
  };
  assert.strictEqual(BF.mergeDay([{ previews: [none] }, { previews: [obj] }]).previews[0].src, 'obj');
  assert.strictEqual(BF.mergeDay([{ previews: [obj] }, { previews: [arr] }]).previews[0].src, 'arr');
  assert.strictEqual(BF.mergeDay([{ previews: [arr] }, { previews: [{ ...arr, src: 'arr2' }] }]).previews[0].src, 'arr');
});
t('壊れた行・無い取得元は読み飛ばす', () => {
  const ok = { race_stadium_number: 2, race_number: 5 };
  const m = BF.mergeDay([
    null,
    undefined,
    {},
    { programs: [null, { race_number: 1 }, { race_stadium_number: 1 }, ok], results: null, previews: undefined },
  ]);
  assert.deepStrictEqual(m.programs, [ok]);
  assert.deepStrictEqual(m.results, []);
  assert.deepStrictEqual(BF.mergeDay([]), { programs: [], results: [], previews: [] });
});

section('[そろい具合 coverage・足し直しの判定 isBetter]');
t('coverage: 番組表のレース数・結果のあるレース・展示（4 艇以上）のあるレース', () => {
  assert.deepStrictEqual(BF.coverage(DAYS[D0]), { np: 24, res: 24, ex: 24 });
  assert.deepStrictEqual(BF.coverage(partial(DAYS[D0], 10, 7)), { np: 24, res: 10, ex: 7 });
  assert.deepStrictEqual(BF.coverage({ programs: [], previews: [], results: [] }), { np: 0, res: 0, ex: 0 });
  assert.deepStrictEqual(BF.coverage(null), { np: 0, res: 0, ex: 0 });
  // 実データ（丸亀・宮島の 24 レース）
  assert.deepStrictEqual(BF.coverage(FX.upstream), { np: 24, res: 24, ex: 24 });
});
t('coverage: 番組表に無いレースの結果・着順の無い行・展示が 3 艇以下の行は数えない', () => {
  const day = clone(DAYS[D0]);
  day.results.push({ race_stadium_number: 24, race_number: 1, boats: [{ racer_place_number: 1 }] }); // 番組表に無い
  day.results[0].boats.forEach((b) => (b.racer_place_number = null)); // まだ終わっていない
  day.results[1].boats.forEach((b) => (b.racer_place_number = 9)); // 全艇が着順なし
  day.previews[0].boats.forEach((b, i) => (b.racer_exhibition_time = i < 3 ? 6.7 : 0)); // 3 艇だけ
  day.previews[1].boats.forEach((b, i) => (b.racer_exhibition_time = i < 4 ? 6.7 : null)); // 4 艇 = 数える
  assert.deepStrictEqual(BF.coverage(day), { np: 24, res: 22, ex: 23 });
});
t('coverage: 同じレースの行が重なっていても 1 つに数える（日別ファイルと today.json の両方にある行）。壊れた行は読み飛ばす', () => {
  const day = clone(DAYS[D0]);
  const dup = { programs: day.programs.concat(day.programs.slice(0, 5), [null]), previews: day.previews.concat(day.previews, [null]), results: day.results.concat(day.results.slice(0, 9), [null]) };
  assert.deepStrictEqual(BF.coverage(dup), { np: 24, res: 24, ex: 24 });
  // 実データ: リポジトリの形（日別ファイルと today.json を続けて読んだもの）
  const repo = { programs: FX.repo.programs.concat(FX.repo.programs), previews: [], results: FX.repo.results.concat(FX.repo.results) };
  assert.deepStrictEqual(BF.coverage(repo), { np: 24, res: 24, ex: 0 });
});
t('isBetter: 結果が増えた時・展示がまとまって増えた時だけ。どちらかが減る足し直しはしない', () => {
  const c = (res, ex) => ({ np: 100, res, ex });
  assert.strictEqual(BF.isBetter(c(10, 10), null), true, '前のそろい具合が無い');
  assert.strictEqual(BF.isBetter(c(10, 10), undefined), true);
  assert.strictEqual(BF.isBetter(c(51, 50), c(50, 50)), true, '結果が 1 つ増えた');
  assert.strictEqual(BF.isBetter(c(50, 50), c(50, 50)), false, '同じ');
  assert.strictEqual(BF.isBetter(c(49, 100), c(50, 50)), false, '結果が減る');
  assert.strictEqual(BF.isBetter(c(50, 55), c(50, 50)), false, '展示の増え方が幅（5%）の内');
  assert.strictEqual(BF.isBetter(c(50, 56), c(50, 50)), true, '展示が幅を超えて増えた');
  assert.strictEqual(BF.isBetter(c(60, 44), c(50, 50)), false, '結果は増えたが、展示が幅を超えて減る');
  assert.strictEqual(BF.isBetter(c(60, 45), c(50, 50)), true, '展示の減り方が幅の内なら、結果が増えた方を採る');
  assert.strictEqual(BF.isBetter(c(1, 0), {}), true, '欄の無い控えは 0 とみなす');
  assert.strictEqual(BF.EX_MARGIN, 0.05);
});

// ---------- 取得元 ----------

section('[取得元: 上流・Worker・リポジトリ]');
// 取得の差し替え: url → 応答（関数でもよい）。呼ばれた url と、同時に走った数を記録する
function fakeFetch(table) {
  const calls = [];
  let running = 0,
    maxRunning = 0;
  const fn = async (url) => {
    calls.push(url);
    running++;
    maxRunning = Math.max(maxRunning, running);
    await new Promise((r) => setTimeout(r, 1));
    running--;
    const v = typeof table === 'function' ? table(url) : table[url];
    return v === undefined ? null : v;
  };
  fn.calls = calls;
  fn.maxRunning = () => maxRunning;
  return fn;
}
const upUrl = (kind, ymd) => `https://boatraceopenapi.github.io/${kind}/v2/${ymd.slice(0, 4)}/${ymd}.json`;
const wkUrl = (kind) => `https://boatrace-scrape-trigger.inotaka1979.workers.dev/api/${kind}`;
const upTable = (ymd, day) => ({
  [upUrl('programs', ymd)]: { programs: day.programs },
  [upUrl('previews', ymd)]: { previews: day.previews },
  [upUrl('results', ymd)]: { results: day.results },
});
const wkTable = (day) => ({
  [wkUrl('programs')]: { programs: day.programs },
  [wkUrl('previews')]: { previews: day.previews },
  [wkUrl('results')]: { results: day.results },
});

t('上流: 日別ファイル 3 件を、1 件ずつ、決まった URL から取る', async () => {
  const f = fakeFetch(upTable(D2, DAYS[D2]));
  const day = await BF.fetchDayUpstream(D2, f);
  assert.deepStrictEqual(f.calls, [upUrl('programs', D2), upUrl('previews', D2), upUrl('results', D2)]);
  assert.strictEqual(f.maxRunning(), 1, '同時に何本も送らない');
  assert.strictEqual(day.programs.length, 24);
  assert.strictEqual(day.previews.length, 24);
  assert.strictEqual(day.results.length, 24);
  assert.strictEqual(BF.UPSTREAM, 'https://boatraceopenapi.github.io/{kind}/v2/{yyyy}/{ymd}.json');
});
t('上流: 番組表が取れなければ null。結果・展示だけ取れない時は、空として返す', async () => {
  assert.strictEqual(await BF.fetchDayUpstream(D2, fakeFetch({})), null);
  const tbl = upTable(D2, DAYS[D2]);
  delete tbl[upUrl('results', D2)];
  tbl[upUrl('previews', D2)] = { previews: 'こわれた' };
  const day = await BF.fetchDayUpstream(D2, fakeFetch(tbl));
  assert.strictEqual(day.programs.length, 24);
  assert.deepStrictEqual(day.results, []);
  assert.deepStrictEqual(day.previews, []);
  // 形の違う応答（配列・文字）も、空
  assert.strictEqual(await BF.fetchDayUpstream(D2, fakeFetch(() => [1, 2])), null);
  assert.strictEqual(await BF.fetchDayUpstream(D2, fakeFetch(() => 'x')), null);
});
t('上流: 別の日の行は採らない（日付の無い行は、その日の行とみなす）', async () => {
  const day = clone(DAYS[D2]);
  day.programs[0].race_date = dash(D1); // 別の日
  delete day.programs[1].race_date; // 日付なし
  day.programs[2].race_date = D2; // ハイフンなし
  const got = await BF.fetchDayUpstream(D2, fakeFetch(upTable(D2, day)));
  assert.strictEqual(got.programs.length, 23);
  assert.ok(!got.programs.includes(day.programs[0]));
});
t('Worker: 今の配信 3 件を 1 件ずつ。その日 (race_date) の行だけ。日付が違えば null', async () => {
  const f = fakeFetch(wkTable(DAYS[D2]));
  const day = await BF.fetchDayWorker(D2, f);
  assert.deepStrictEqual(f.calls, [wkUrl('programs'), wkUrl('previews'), wkUrl('results')]);
  assert.strictEqual(f.maxRunning(), 1);
  assert.strictEqual(day.programs.length, 24);
  assert.strictEqual(day.results.length, 24);
  // Worker が次の日に切り替わった後
  assert.strictEqual(await BF.fetchDayWorker(D1, fakeFetch(wkTable(DAYS[D2]))), null);
  // 日付の無い行は採らない（どの日の行か分からない）
  const nodate = clone(DAYS[D2]);
  nodate.programs.forEach((r) => delete r.race_date);
  assert.strictEqual(await BF.fetchDayWorker(D2, fakeFetch(wkTable(nodate))), null);
  // 番組表は今日・結果は前の日の行が残っている時: 結果は採らない
  const mixed = { programs: DAYS[D2].programs, previews: DAYS[D2].previews, results: DAYS[D1].results };
  const got = await BF.fetchDayWorker(D2, fakeFetch(wkTable(mixed)));
  assert.strictEqual(got.programs.length, 24);
  assert.deepStrictEqual(got.results, []);
  assert.strictEqual(BF.WORKER_API, 'https://boatrace-scrape-trigger.inotaka1979.workers.dev/api/{kind}');
});

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'build-form-'));
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof obj === 'string' ? obj : JSON.stringify(obj));
}
// リポジトリの data/ の形で置く（番組表と結果。展示は置かない）
function putRepoDay(dataDir, ymd, day, { today = false } = {}) {
  writeJson(path.join(dataDir, 'programs', ymd + '.json'), { programs: day.programs });
  writeJson(path.join(dataDir, 'results', ymd + '.json'), { results: day.results });
  if (today) {
    writeJson(path.join(dataDir, 'programs', 'today.json'), { programs: day.programs });
    writeJson(path.join(dataDir, 'results', 'today.json'), { results: day.results });
  }
}
t('リポジトリ: data/{programs,results}/<日>.json と today.json から、その日の行だけ。展示は読まない', () => {
  const dir = tmpDir();
  putRepoDay(dir, D1, DAYS[D1]);
  // today.json は次の日に切り替わっている
  writeJson(path.join(dir, 'programs', 'today.json'), { programs: DAYS[D2].programs });
  writeJson(path.join(dir, 'results', 'today.json'), { results: partial(DAYS[D2], 5).results });
  writeJson(path.join(dir, 'previews', D1 + '.json'), { previews: DAYS[D1].previews });
  const d1 = BF.readDayRepo(D1, dir);
  assert.strictEqual(d1.programs.length, 24);
  assert.strictEqual(d1.results.length, 24);
  assert.deepStrictEqual(d1.previews, [], '展示は読まない（形が違う）');
  assert.ok(d1.programs.every((r) => r.race_date === dash(D1)));
  const d2 = BF.readDayRepo(D2, dir);
  assert.strictEqual(d2.programs.length, 24, 'today.json の分');
  assert.strictEqual(d2.results.length, 5);
  assert.strictEqual(BF.readDayRepo(D3, dir), null, 'その日の番組表が無い');
  assert.strictEqual(BF.readDayRepo(D1, path.join(dir, 'nothing')), null, '置き場が無い');
});
t('リポジトリ: 日付の無い行は、日別ファイルならその日・today.json ならファイルの日付で決める。壊れたファイルは読み飛ばす', () => {
  const dir = tmpDir();
  const nodate = clone(DAYS[D1]);
  nodate.programs.forEach((r) => delete r.race_date);
  nodate.results.forEach((r) => delete r.race_date);
  writeJson(path.join(dir, 'programs', D1 + '.json'), { programs: nodate.programs });
  writeJson(path.join(dir, 'results', D1 + '.json'), '{ こわれた');
  // today.json: 行にもファイルにも日付が無ければ採らない
  writeJson(path.join(dir, 'results', 'today.json'), { results: nodate.results });
  let got = BF.readDayRepo(D1, dir);
  assert.strictEqual(got.programs.length, 24);
  assert.deepStrictEqual(got.results, []);
  // today.json: ファイルに日付があれば、その日の行
  writeJson(path.join(dir, 'results', 'today.json'), { race_date: dash(D1), results: nodate.results });
  got = BF.readDayRepo(D1, dir);
  assert.strictEqual(got.results.length, 24);
  assert.strictEqual(BF.readDayRepo(D2, dir), null);
});
t('gatherDay: 上流 → Worker（その日が今日の時だけ）→ リポジトリ の順に集めて合わせる', async () => {
  const dir = tmpDir();
  putRepoDay(dir, D2, partial(DAYS[D2], 20));
  // 上流は当日ぶんがまだ少ない（結果 6）。Worker は全部ある
  const tbl = { ...upTable(D2, partial(DAYS[D2], 6, 6)), ...wkTable(DAYS[D2]) };
  const f = fakeFetch(tbl);
  const day = await BF.gatherDay(D2, { today: D2, fetchJson: f, dataDir: dir });
  assert.deepStrictEqual(day.from, ['上流', 'Worker', 'リポジトリ']);
  assert.deepStrictEqual(BF.coverage(day), { np: 24, res: 24, ex: 24 });
  assert.strictEqual(f.calls.length, 6, '上流 3 件 + Worker 3 件');
  assert.strictEqual(f.maxRunning(), 1);
  // 前の日のぶんでは、Worker を見ない（Worker は当日ぶんだけを持つ）
  const f2 = fakeFetch(tbl);
  const past = await BF.gatherDay(D2, { today: D3, fetchJson: f2, dataDir: dir });
  assert.deepStrictEqual(past.from, ['上流', 'リポジトリ']);
  assert.strictEqual(f2.calls.length, 3);
  assert.deepStrictEqual(BF.coverage(past), { np: 24, res: 20, ex: 6 });
});
t('gatherDay: 取得元を止められる。どこにも番組表が無ければ null', async () => {
  const dir = tmpDir();
  putRepoDay(dir, D2, partial(DAYS[D2], 20));
  const f = fakeFetch({ ...upTable(D2, DAYS[D2]), ...wkTable(DAYS[D2]) });
  const day = await BF.gatherDay(D2, { today: D2, fetchJson: f, dataDir: dir, worker: false, upstream: false });
  assert.deepStrictEqual(day.from, ['リポジトリ']);
  assert.strictEqual(f.calls.length, 0, '取得しない');
  assert.deepStrictEqual(BF.coverage(day), { np: 24, res: 20, ex: 0 });
  const f3 = fakeFetch({});
  assert.strictEqual(await BF.gatherDay(D3, { today: D3, fetchJson: f3, dataDir: dir }), null);
  assert.strictEqual(f3.calls.length, 6, '取れなくても、1 回ずつ試すだけ（やり直さない）');
  // 上流が落ちていても、Worker とリポジトリで作れる
  const f4 = fakeFetch(wkTable(DAYS[D2]));
  const day4 = await BF.gatherDay(D2, { today: D2, fetchJson: f4, dataDir: dir });
  assert.deepStrictEqual(day4.from, ['Worker', 'リポジトリ']);
  assert.deepStrictEqual(BF.coverage(day4), { np: 24, res: 24, ex: 24 });
});

// ---------- 進める ----------

section('[進める update: いつ足すか]');
t('集計が無い・作りかけ（asof なし）の時は、何もしないで理由を返す', async () => {
  const calls = [];
  for (const st of [null, undefined, {}, FU.formNew()]) {
    const r = await BF.update({ state: st, now: jst(D2, 22), getDay: getDayFrom(DAYS, calls) });
    assert.deepStrictEqual(r.applied, []);
    assert.strictEqual(r.reapplied, null);
    assert.ok(/集計のファイルが無い/.test(r.stopped), r.stopped);
  }
  assert.deepStrictEqual(calls, [], 'データも取りに行かない');
});
t('当日ぶんは 21 時（JST）から足す。それより前の run では足さない', async () => {
  const st = baseState(D1);
  const before = clone(st);
  let r = await BF.update({ state: st, now: jst(D2, 20, 59), getDay: getDayFrom(DAYS) });
  assert.deepStrictEqual(r.applied, []);
  assert.strictEqual(r.stopped, null, '待つ理由は無い（まだ時刻でないだけ）');
  assert.deepStrictEqual(clone(st), before, '集計は変わらない');
  r = await BF.update({ state: st, now: jst(D2, 21, 0), getDay: getDayFrom(DAYS) });
  assert.deepStrictEqual(r.applied, [D2]);
  assert.strictEqual(st.asof, D2);
  assert.deepStrictEqual(st.cov, { np: 24, res: 24, ex: 24 });
  assert.ok(st.p && st.p.asof === D1, '足す前の値を控える（その日のレースの予想は、控えの値で行う）');
  assert.ok(Object.keys(st.p.r).length > 0);
});
t('前の日までの分は、時刻に関わらず足す（朝の run でも）', async () => {
  const st = baseState(D0);
  const r = await BF.update({ state: st, now: jst(D3, 3), getDay: getDayFrom(DAYS) });
  assert.deepStrictEqual(r.applied, [D1, D2], '今日 (D3) は夜まで足さない');
  assert.strictEqual(st.asof, D2);
  assert.ok(st.p && st.p.asof === D1, '控えは、最後に足した日のもの');
});
t('今日より先の日付の集計（時計のずれ）: 何もしない', async () => {
  // D2 を、結果が一部だけの状態で足してある集計（ふつうなら、結果が増えたら足し直す形）
  const st = baseState(D1);
  await BF.update({ state: st, now: jst(D2, 21, 30), getDay: getDayFrom({ [D2]: partial(DAYS[D2], 14) }) });
  assert.strictEqual(st.asof, D2);
  const before = clone(st);
  const calls = [];
  // 時計が D1 を指している（集計の方が先の日付）: 足し直しもしない・取りにも行かない
  const r = await BF.update({ state: st, now: jst(D1, 23), getDay: getDayFrom(DAYS, calls) });
  assert.deepStrictEqual(r, { applied: [], reapplied: null, stopped: null });
  assert.deepStrictEqual(clone(st), before);
  assert.deepStrictEqual(calls, [], '足し直しもしない');
  // 時計が合っていれば、足し直す
  const r2 = await BF.update({ state: st, now: jst(D2, 23), getDay: getDayFrom(DAYS, calls) });
  assert.strictEqual(r2.reapplied, D2);
});

section('[進める update: 結果が少ない日・番組表の無い日]');
t('結果が半分に満たない当日ぶん: 待つ（集計は変わらない）', async () => {
  const st = baseState(D1);
  const before = clone(st);
  const r = await BF.update({ state: st, now: jst(D2, 22), getDay: getDayFrom({ [D2]: partial(DAYS[D2], 11) }) });
  assert.deepStrictEqual(r.applied, []);
  assert.ok(/まだ結果が少ない（11 \/ 24）/.test(r.stopped), r.stopped);
  assert.deepStrictEqual(clone(st), before);
  // ちょうど半分なら足す
  const r2 = await BF.update({ state: st, now: jst(D2, 22), getDay: getDayFrom({ [D2]: partial(DAYS[D2], 12) }) });
  assert.deepStrictEqual(r2.applied, [D2]);
  assert.deepStrictEqual(st.cov, { np: 24, res: 12, ex: 24 });
});
t('結果が少ない前の日: 翌日の 6 時までは待ち、6 時を過ぎたら、ある分で足して進む', async () => {
  const few = { [D2]: partial(DAYS[D2], 5), [D3]: DAYS[D3] };
  let st = baseState(D1);
  let r = await BF.update({ state: st, now: jst(D3, 5, 59), getDay: getDayFrom(few) });
  assert.deepStrictEqual(r.applied, []);
  assert.ok(/まだ結果が少ない（5 \/ 24）/.test(r.stopped));
  r = await BF.update({ state: st, now: jst(D3, 6, 0), getDay: getDayFrom(few) });
  assert.deepStrictEqual(r.applied, [D2]);
  assert.deepStrictEqual(st.cov, { np: 24, res: 5, ex: 24 });
  // 2 日以上前なら、時刻に関わらず足す
  st = baseState(D1);
  r = await BF.update({ state: st, now: jst(D4, 0, 5), getDay: getDayFrom(few) });
  assert.deepStrictEqual(r.applied, [D2, D3]);
});
t('結果が 1 つも無い日: 翌々日になるまで待つ（取得元が遅れているだけかもしれない）。その後は、足して進む', async () => {
  const none = { [D2]: partial(DAYS[D2], 0), [D3]: DAYS[D3] };
  const st = baseState(D1);
  let r = await BF.update({ state: st, now: jst(D3, 23, 59), getDay: getDayFrom(none) });
  assert.deepStrictEqual(r.applied, [], '翌日のうちは待つ（6 時を過ぎていても）');
  assert.ok(/まだ結果が少ない（0 \/ 24）/.test(r.stopped));
  const racers = clone(st.r);
  r = await BF.update({ state: st, now: jst(D4, 0, 1), getDay: getDayFrom(none) });
  assert.deepStrictEqual(r.applied, [D2, D3], '翌々日: その日は結果なしで進み、次の日も足す');
  assert.strictEqual(st.asof, D3);
  // 結果なしの日は、選手の集計を動かさない: D2 を飛ばして D3 を足した集計と同じ
  const want = baseState(D1);
  FU.formApplyDayOpen(want, D2, DAYS[D2].programs, DAYS[D2].previews, []);
  assert.deepStrictEqual(clone(want.r), racers);
  FU.formApplyDayOpen(want, D3, DAYS[D3].programs, DAYS[D3].previews, DAYS[D3].results);
  sameCore(st, want);
});
t('番組表がどこからも取れない日: 7 日は待つ。後ろの日を先に足さない', async () => {
  const gap = { ...DAYS };
  delete gap[D2];
  const st = baseState(D1);
  const before = clone(st);
  for (const [day, hh] of [
    [D3, 12],
    [D4, 12],
    ['20261205', 23],
  ]) {
    const calls = [];
    const r = await BF.update({ state: st, now: jst(day, hh), getDay: getDayFrom(gap, calls) });
    assert.deepStrictEqual(r.applied, [], day);
    assert.ok(/20261129 の番組表がまだ取れない/.test(r.stopped), r.stopped);
    assert.ok(!calls.includes(D3), '後ろの日は見に行かない');
    assert.deepStrictEqual(clone(st), before);
  }
});
t('番組表が 7 日たっても取れない日: 飛ばして、次の日から足す', async () => {
  const gap = { ...DAYS };
  delete gap[D2];
  const st = baseState(D1);
  const logs = [];
  // D2 = 11/29。7 日後 = 12/06
  const r = await BF.update({ state: st, now: jst('20261206', 9), getDay: getDayFrom(gap), log: (s) => logs.push(s) });
  assert.deepStrictEqual(r.applied, [D2, D3, D4, '20261202', '20261203', '20261204', '20261205']);
  assert.strictEqual(st.asof, '20261205');
  assert.ok(logs.some((s) => /20261129: 7 日待っても番組表が取れないので飛ばした/.test(s)), logs.join('\n'));
  // D2 を足さずに、後ろの日を足した集計と同じ
  const want = baseState(D1);
  for (const d of [D3, D4, '20261202', '20261203', '20261204', '20261205'])
    FU.formApplyDayOpen(want, d, DAYS[d].programs, DAYS[d].previews, DAYS[d].results);
  sameCore(st, want);
});
t('飛ばした日も「足した日」として進める（次の run で、同じ日をもう一度見に行かない）', async () => {
  // D2 の番組表が無いまま 7 日。その後ろの日も、まだ取れない
  const st = baseState(D1);
  const racers = clone(st.r);
  const calls = [];
  const r = await BF.update({ state: st, now: jst('20261206', 9), getDay: getDayFrom({}, calls) });
  assert.deepStrictEqual(r.applied, [D2]);
  assert.ok(/20261130 の番組表がまだ取れない/.test(r.stopped), r.stopped);
  assert.strictEqual(st.asof, D2, '集計の日付は、飛ばした日まで進む');
  assert.strictEqual(st.day, st.p.day + 1);
  assert.strictEqual(st.p.asof, D1);
  assert.deepStrictEqual(clone(st.p.r), {}, '何も動いていない');
  assert.deepStrictEqual(clone(st.r), racers);
  assert.deepStrictEqual(st.cov, { np: 0, res: 0, ex: 0 });
  // 次の run: D2 は「足し直せるか」を 1 回見るだけ。進むのは D3 から
  const calls2 = [];
  const r2 = await BF.update({ state: st, now: jst('20261206', 15), getDay: getDayFrom({}, calls2) });
  assert.deepStrictEqual(calls2, [D2, D3]);
  assert.deepStrictEqual(r2.applied, []);
  assert.strictEqual(st.asof, D2);
  // 飛ばした日のデータが、次の日を足す前に出てきたら、足し直す（飛ばした分を取り戻す）
  const r3 = await BF.update({ state: st, now: jst('20261206', 18), getDay: getDayFrom({ [D2]: DAYS[D2] }) });
  assert.strictEqual(r3.reapplied, D2);
  sameCore(st, baseState(D2));
});
t('getDay が空の日（番組表 0 行）を返しても、番組表の無い日として待つ', async () => {
  const st = baseState(D1);
  const r = await BF.update({
    state: st,
    now: jst(D3, 12),
    getDay: getDayFrom({ [D2]: { programs: [], previews: [], results: DAYS[D2].results } }),
  });
  assert.deepStrictEqual(r.applied, []);
  assert.ok(/番組表がまだ取れない/.test(r.stopped));
});
t('1 回の上限: 遅れを取り戻す時は上限の日数で止まり、次の run で続きを足す', async () => {
  const st = baseState(D0);
  let r = await BF.update({ state: st, now: jst('20261208', 12), getDay: getDayFrom(DAYS), maxDays: 3 });
  assert.deepStrictEqual(r.applied, [D1, D2, D3]);
  assert.ok(/1 回の上限 3 日/.test(r.stopped));
  r = await BF.update({ state: st, now: jst('20261208', 12), getDay: getDayFrom(DAYS), maxDays: 3 });
  assert.deepStrictEqual(r.applied, [D4, '20261202', '20261203']);
  // 既定は 40 日
  const st2 = baseState(D0);
  r = await BF.update({ state: st2, now: jst('20261208', 12), getDay: getDayFrom(DAYS) });
  assert.strictEqual(r.applied.length, 10, '11/28〜12/07');
  assert.strictEqual(r.stopped, null);
  assert.strictEqual(st2.asof, '20261207');
});

section('[進める update: 最後に足した日の足し直し]');
t('結果があとから増えたら、足す前に戻して足し直す（最初から全部で足したのと同じ集計になる）', async () => {
  const st = baseState(D1);
  // 夜: 結果 14 レースで足す
  let r = await BF.update({ state: st, now: jst(D2, 21, 30), getDay: getDayFrom({ [D2]: partial(DAYS[D2], 14) }) });
  assert.deepStrictEqual(r.applied, [D2]);
  assert.deepStrictEqual(st.cov, { np: 24, res: 14, ex: 24 });
  const half = clone(core(st));
  // 深夜: 全部そろった
  const logs = [];
  r = await BF.update({ state: st, now: jst(D3, 2), getDay: getDayFrom({ [D2]: DAYS[D2] }), log: (s) => logs.push(s) });
  assert.strictEqual(r.reapplied, D2);
  assert.deepStrictEqual(r.applied, []);
  assert.deepStrictEqual(st.cov, { np: 24, res: 24, ex: 24 });
  assert.ok(logs.some((s) => /20261129: 足し直し 24 レース（結果 14 → 24 \/ 24/.test(s)), logs.join('\n'));
  assert.notDeepStrictEqual(clone(core(st)), half, '集計が変わる');
  const want = baseState(D1);
  FU.formApplyDayOpen(want, D2, DAYS[D2].programs, DAYS[D2].previews, DAYS[D2].results);
  sameCore(st, want);
  assert.deepStrictEqual(clone(st.p), clone(want.p), '控え（足す前の値）も同じ');
});
t('そろい具合が同じ・減る時は、足し直さない', async () => {
  const st = baseState(D1);
  await BF.update({ state: st, now: jst(D2, 21, 30), getDay: getDayFrom({ [D2]: partial(DAYS[D2], 20) }) });
  const before = clone(st);
  for (const day of [partial(DAYS[D2], 20), partial(DAYS[D2], 15), partial(DAYS[D2], 24, 10), null]) {
    const r = await BF.update({ state: st, now: jst(D3, 2), getDay: getDayFrom({ [D2]: day }) });
    assert.strictEqual(r.reapplied, null);
    assert.deepStrictEqual(clone(st), before);
  }
});
t('結果も展示も全部そろっている日は、足し直しのために取りに行かない（取得元への問い合わせを減らす）', async () => {
  const st = baseState(D1);
  await BF.update({ state: st, now: jst(D2, 21, 30), getDay: getDayFrom({ [D2]: DAYS[D2] }) });
  assert.deepStrictEqual(st.cov, { np: 24, res: 24, ex: 24 });
  const before = clone(st);
  const calls = [];
  // 翌日の朝・昼: 何も取りに行かない
  for (const hh of [3, 14]) {
    const r = await BF.update({ state: st, now: jst(D3, hh), getDay: getDayFrom(DAYS, calls) });
    assert.deepStrictEqual(r, { applied: [], reapplied: null, stopped: null });
  }
  assert.deepStrictEqual(calls, []);
  assert.deepStrictEqual(clone(st), before);
  // 翌日の夜: 次の日のぶんだけを取りに行く
  const r = await BF.update({ state: st, now: jst(D3, 22), getDay: getDayFrom(DAYS, calls) });
  assert.deepStrictEqual(calls, [D3]);
  assert.deepStrictEqual(r.applied, [D3]);
  // 中止のレースがある日（結果が番組表より少ない）・展示が少ない日は、次の日を足すまで見に行く
  for (const day of [partial(DAYS[D2], 20), partial(DAYS[D2], 24, 20)]) {
    const st2 = baseState(D1);
    await BF.update({ state: st2, now: jst(D2, 21, 30), getDay: getDayFrom({ [D2]: day }) });
    const calls2 = [];
    await BF.update({ state: st2, now: jst(D3, 3), getDay: getDayFrom({ [D2]: day }, calls2) });
    assert.deepStrictEqual(calls2, [D2]);
  }
});
t('展示がまとまって増えた時も、足し直す（結果は同じでも）', async () => {
  const st = baseState(D1);
  await BF.update({ state: st, now: jst(D2, 21, 30), getDay: getDayFrom({ [D2]: partial(DAYS[D2], 24, 10) }) });
  assert.deepStrictEqual(st.cov, { np: 24, res: 24, ex: 10 });
  const r = await BF.update({ state: st, now: jst(D3, 2), getDay: getDayFrom({ [D2]: DAYS[D2] }) });
  assert.strictEqual(r.reapplied, D2);
  assert.deepStrictEqual(st.cov, { np: 24, res: 24, ex: 24 });
});
t('足し直しと、次の日を足すのを、同じ run で行える。次の日を足したら、前の日はもう足し直さない', async () => {
  const st = baseState(D1);
  await BF.update({ state: st, now: jst(D2, 21, 30), getDay: getDayFrom({ [D2]: partial(DAYS[D2], 14) }) });
  // 次の日の夜: D2 が全部そろい、D3 も足せる
  let r = await BF.update({ state: st, now: jst(D3, 21, 30), getDay: getDayFrom({ [D2]: DAYS[D2], [D3]: partial(DAYS[D3], 18) }) });
  assert.strictEqual(r.reapplied, D2);
  assert.deepStrictEqual(r.applied, [D3]);
  assert.strictEqual(st.p.asof, D2, '控えは D3 を足す前 = D2 まで');
  const want = baseState(D2);
  const d3 = partial(DAYS[D3], 18);
  FU.formApplyDayOpen(want, D3, d3.programs, d3.previews, d3.results);
  sameCore(st, want);
  // D2 のデータがさらに変わっても、もう見に行かない（足し直すのは最後に足した日だけ）
  const calls = [];
  const changed = clone(DAYS[D2]);
  changed.results.forEach((row) => row.boats.reverse());
  r = await BF.update({ state: st, now: jst(D3, 23), getDay: getDayFrom({ [D2]: changed, [D3]: partial(DAYS[D3], 18) }, calls) });
  assert.deepStrictEqual(calls, [D3], 'D3 だけを見る');
  assert.strictEqual(r.reapplied, null);
  sameCore(st, want);
});
t('控え (p) の無い集計（過去の再現で作った形）は、足し直さずに次の日から進める', async () => {
  const st = baseState(D1);
  delete st.p;
  delete st.cov;
  const calls = [];
  const r = await BF.update({ state: st, now: jst(D2, 22), getDay: getDayFrom(DAYS, calls) });
  assert.strictEqual(r.reapplied, null);
  assert.deepStrictEqual(calls, [D2]);
  assert.deepStrictEqual(r.applied, [D2]);
});
t('毎晩の進め方（夜に一部 → 深夜に足し直し → 翌晩に次の日）を 6 日続けた集計は、全部そろったデータで順に足した集計と同じ', async () => {
  const st = baseState(D0);
  const days = [D1, D2, D3, D4, '20261202', '20261203'];
  for (const d of days) {
    const next = BF.ymdAdd(d, 1);
    // 21:30 当日ぶんは結果 16 レース・展示は全部（Worker）
    await BF.update({ state: st, now: jst(d, 21, 30), getDay: getDayFrom({ ...DAYS, [d]: partial(DAYS[d], 16) }) });
    assert.strictEqual(st.asof, d);
    // 22:40 結果 22 レース
    await BF.update({ state: st, now: jst(d, 22, 40), getDay: getDayFrom({ ...DAYS, [d]: partial(DAYS[d], 22) }) });
    // 翌 3 時 全部
    const r = await BF.update({ state: st, now: jst(next, 3), getDay: getDayFrom(DAYS) });
    assert.strictEqual(r.reapplied, d);
    assert.deepStrictEqual(r.applied, []);
    // 翌 14 時: 変わらない
    const r2 = await BF.update({ state: st, now: jst(next, 14), getDay: getDayFrom(DAYS) });
    assert.deepStrictEqual(r2, { applied: [], reapplied: null, stopped: null });
  }
  const want = baseState(D0);
  for (const d of days) FU.formApplyDayOpen(want, d, DAYS[d].programs, DAYS[d].previews, DAYS[d].results);
  sameCore(st, want);
  assert.deepStrictEqual(clone(st.p), clone(want.p));
});

// ---------- 最初から作る・書き出す ----------

section('[最初から作る bootstrap・書き出し writeState]');
function putUpstreamDay(up, ymd, day) {
  for (const k of BF.KINDS) writeJson(path.join(up, k, ymd + '.json'), { [k]: day[k] });
}
t('bootstrap: 置いてあるファイルを日付の順に足す。最後の日は足し直せる形（控えつき）', () => {
  const up = tmpDir();
  for (const d of [D0, D1, D2]) putUpstreamDay(up, d, DAYS[d]);
  const logs = [];
  const r = BF.bootstrap({ up, from: D0, to: D2, log: (s) => logs.push(s) });
  assert.strictEqual(r.days, 3);
  assert.strictEqual(r.races, 72);
  assert.strictEqual(r.state.asof, D2);
  assert.deepStrictEqual(r.state.cov, { np: 24, res: 24, ex: 24 });
  assert.ok(r.state.p && r.state.p.asof === D1);
  sameCore(r.state, baseState(D2));
  // 範囲: from より前・to より後は足さない
  const r2 = BF.bootstrap({ up, from: D1, to: D1 });
  assert.strictEqual(r2.days, 1);
  assert.strictEqual(r2.state.asof, D1);
});
t('bootstrap: 番組表か結果の無い日・壊れたファイルの日は飛ばす', () => {
  const up = tmpDir();
  putUpstreamDay(up, D0, DAYS[D0]);
  putUpstreamDay(up, D1, { programs: DAYS[D1].programs, previews: DAYS[D1].previews, results: [] }); // 結果なし
  putUpstreamDay(up, D2, DAYS[D2]);
  writeJson(path.join(up, 'programs', D2 + '.json'), '{ こわれた'); // 番組表が読めない
  putUpstreamDay(up, D3, DAYS[D3]);
  fs.unlinkSync(path.join(up, 'previews', D3 + '.json')); // 展示は無くても足す
  const r = BF.bootstrap({ up, from: D0, to: D4 });
  assert.strictEqual(r.days, 2);
  assert.strictEqual(r.state.asof, D3);
  assert.deepStrictEqual(r.state.cov, { np: 24, res: 24, ex: 0 });
  const want = FU.formNew();
  FU.formApplyDayOpen(want, D0, DAYS[D0].programs, DAYS[D0].previews, DAYS[D0].results);
  FU.formApplyDayOpen(want, D3, DAYS[D3].programs, [], DAYS[D3].results);
  sameCore(r.state, want);
  // 何も無い置き場: 空の集計
  const empty = BF.bootstrap({ up: tmpDir(), from: D0, to: D2 });
  assert.strictEqual(empty.days, 0);
  assert.strictEqual(empty.state.asof, null);
});
t('writeState: 配る形（丸めた値・そろい具合・控え・書いた時刻）を書く。作業用のファイルを残さない', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'form.json');
  const st = baseState(D2);
  const size = BF.writeState(file, st);
  assert.strictEqual(size, fs.statSync(file).size);
  assert.deepStrictEqual(fs.readdirSync(dir), ['form.json'], '.tmp を残さない');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(Object.keys(j), ['v', 'asof', 'day', 'cov', 'r', 'm', 'vc', 'p', 'updated_at']);
  assert.strictEqual(j.v, 1);
  assert.strictEqual(j.asof, D2);
  assert.deepStrictEqual(j.cov, { np: 24, res: 24, ex: 24 });
  assert.strictEqual(j.p.asof, D1);
  assert.ok(!Number.isNaN(Date.parse(j.updated_at)) && /^\d{4}-\d{2}-\d{2}T/.test(j.updated_at));
  assert.deepStrictEqual(j, { ...clone(FU.formSerialize(st)), updated_at: j.updated_at });
  // 上書き: 前のファイルを置き換える
  const st2 = baseState(D1);
  BF.writeState(file, st2);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).asof, D1);
  assert.deepStrictEqual(fs.readdirSync(dir), ['form.json']);
});
t('書き出しの途中のファイル (form.json.tmp) は、git に入れない（途中で止められた時に、workflow が commit しないように）', () => {
  const ROOT = path.join(__dirname, '..', '..');
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n');
  assert.ok(ignore.includes('data/db/*.tmp'), '.gitignore に data/db/*.tmp が無い');
  // writeState の作業用のファイルは、書き先と同じ場所の「<名前>.tmp」（上の行に合う名前）
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'build_form.mjs'), 'utf8');
  assert.ok(/const tmp = file \+ '\.tmp';/.test(src), 'writeState の作業用のファイルの名前が変わった（.gitignore も直す）');
  assert.strictEqual(path.relative(ROOT, BF.DEFAULT_FILE).split(path.sep).join('/'), 'data/db/form.json');
});
t('書いたファイルを読み直して進めても、メモリの上で進めたのと同じ（丸めの分だけの差）', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'form.json');
  const mem = baseState(D0);
  BF.writeState(file, mem);
  for (const d of [D1, D2, D3]) {
    const st = JSON.parse(fs.readFileSync(file, 'utf8'));
    const r = await BF.update({ state: st, now: jst(d, 22), getDay: getDayFrom(DAYS) });
    assert.deepStrictEqual(r.applied, [d]);
    BF.writeState(file, st);
    FU.formApplyDayOpen(mem, d, DAYS[d].programs, DAYS[d].previews, DAYS[d].results);
  }
  const got = JSON.parse(fs.readFileSync(file, 'utf8'));
  const want = FU.formSerialize(mem);
  assert.strictEqual(got.asof, D3);
  assert.deepStrictEqual(Object.keys(got.r).sort(), Object.keys(want.r).sort());
  let worst = 0;
  for (const k of Object.keys(want.r)) for (let i = 0; i < want.r[k].length; i++) worst = Math.max(worst, Math.abs(got.r[k][i] - want.r[k][i]));
  for (const k of Object.keys(want.vc)) for (let i = 0; i < want.vc[k].length; i++) worst = Math.max(worst, Math.abs(got.vc[k][i] - want.vc[k][i]));
  assert.ok(worst < 5e-4, '丸めの差 ' + worst);
});

// ---------- コマンド ----------

section('[コマンド]');
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 60000 });
t('--bootstrap: 集計を作って書く', () => {
  const up = tmpDir(),
    dir = tmpDir();
  for (const d of [D0, D1]) putUpstreamDay(up, d, DAYS[d]);
  const out = path.join(dir, 'form.json');
  const r = run(['--bootstrap', '--up', up, '--from', D0, '--to', D1, '--out', out]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(/2 日 \/ 48 レース \/ 選手 60 人/.test(r.stdout), r.stdout);
  const j = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.strictEqual(j.asof, D1);
  assert.deepStrictEqual(clone(core(j)), clone(core(FU.formSerialize(baseState(D1)))));
});
t('--update: リポジトリのデータだけで進める（--no-worker --no-upstream は通信しない）。進んだ時だけ書く', () => {
  const dir = tmpDir(),
    data = path.join(dir, 'data');
  const file = path.join(dir, 'form.json');
  BF.writeState(file, baseState(D1));
  putRepoDay(data, D2, DAYS[D2]);
  const base = ['--update', '--file', file, '--data', data, '--no-worker', '--no-upstream'];
  // 20 時: 当日ぶんは足さない → ファイルは書き換えない
  const before = fs.readFileSync(file, 'utf8');
  let r = run([...base, '--now', '2026-11-29T11:00:00Z']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(/進めた日は無い（asof 20261128）/.test(r.stdout), r.stdout);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  // 22 時: 足す
  r = run([...base, '--now', '2026-11-29T13:00:00Z']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(/20261129: 24 レース（結果 24 \/ 24・展示 0・リポジトリ）/.test(r.stdout), r.stdout);
  assert.ok(/集計を進めた: 足した日 1・足し直し なし（〜20261129）/.test(r.stdout), r.stdout);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(j.asof, D2);
  assert.deepStrictEqual(j.cov, { np: 24, res: 24, ex: 0 });
  assert.strictEqual(j.p.asof, D1);
  // 次の日の昼: 次の日のデータがまだ無い → 止まった所を出して、正常に終わる
  r = run([...base, '--now', '2026-12-01T03:00:00Z']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(/止まった所: 20261130 の番組表がまだ取れない/.test(r.stdout), r.stdout);
});
t('--update: 取得元の指定どおりに取りに行く（上流 3 件 → 当日なら Worker 3 件。取得は差し替え）', () => {
  // node に読み込ませる差し替え: fetch を「呼ばれた URL を控えて 404 を返す」ものにする（通信しない）
  const dir = tmpDir(),
    data = path.join(dir, 'data');
  const log = path.join(dir, 'fetch.log'),
    pre = path.join(dir, 'pre.cjs');
  fs.writeFileSync(
    pre,
    "const fs = require('fs');\nglobalThis.fetch = async (url) => { fs.appendFileSync(" +
      JSON.stringify(log) +
      ", String(url) + '\\n'); return { ok: false, status: 404, json: async () => ({}) }; };\n"
  );
  putRepoDay(data, D2, DAYS[D2]);
  const runWith = (extra) => {
    const file = path.join(dir, 'form_' + extra.join('').replace(/-/g, '') + '.json');
    BF.writeState(file, baseState(D1));
    fs.writeFileSync(log, '');
    const r = spawnSync(
      process.execPath,
      ['--require', pre, SCRIPT, '--update', '--file', file, '--data', data, '--now', '2026-11-29T13:00:00Z', ...extra],
      { encoding: 'utf8', timeout: 60000 }
    );
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).asof, D2, 'リポジトリのデータで進む（' + extra.join(' ') + '）');
    return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  };
  const up = ['programs', 'previews', 'results'].map((k) => upUrl(k, D2));
  const wk = ['programs', 'previews', 'results'].map((k) => wkUrl(k));
  assert.deepStrictEqual(runWith(['--no-worker', '--no-upstream']), [], '両方止めたら、どこにも取りに行かない');
  assert.deepStrictEqual(runWith(['--no-worker']), up, '上流だけ');
  assert.deepStrictEqual(runWith(['--no-upstream']), wk, 'Worker だけ（その日が今日なので見る）');
  assert.deepStrictEqual(runWith([]), up.concat(wk), '上流 → Worker の順に、1 件ずつ');
});
t('--update: 集計のファイルが無い・壊れている時も、正常に終わる（取得の workflow を止めない）', () => {
  const dir = tmpDir();
  const base = ['--update', '--data', path.join(dir, 'data'), '--no-worker', '--no-upstream'];
  let r = run([...base, '--file', path.join(dir, 'none.json')]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(/進めた日は無い（asof -）/.test(r.stdout), r.stdout);
  assert.ok(/集計のファイルが無い/.test(r.stdout));
  assert.ok(!fs.existsSync(path.join(dir, 'none.json')), 'ファイルを作らない');
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{ こわれた');
  r = run([...base, '--file', broken]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(fs.readFileSync(broken, 'utf8'), '{ こわれた', '壊れたファイルを上書きしない');
});
t('引数の間違いは、終了コード 1', () => {
  let r = run([]);
  assert.strictEqual(r.status, 1);
  assert.ok(/--bootstrap か --update/.test(r.stderr), r.stderr);
  r = run(['--update', '--what']);
  assert.strictEqual(r.status, 1);
  assert.ok(/知らない引数: --what/.test(r.stderr));
  r = run(['--bootstrap', '--up', tmpDir()]);
  assert.strictEqual(r.status, 1);
  assert.ok(/--bootstrap には/.test(r.stderr));
  r = run(['--update', '--now', 'きのう']);
  assert.strictEqual(r.status, 1);
  assert.ok(/--now は ISO の時刻/.test(r.stderr));
});
t('既定の置き場: data/db/form.json と data/', () => {
  const root = path.join(__dirname, '..', '..');
  assert.strictEqual(path.resolve(BF.DEFAULT_FILE), path.join(root, 'data', 'db', 'form.json'));
  assert.strictEqual(path.resolve(BF.DEFAULT_DATA), path.join(root, 'data'));
});

await runAll();
console.log(`\n結果: ${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);
