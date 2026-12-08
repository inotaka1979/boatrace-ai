/**
 * アプリが、選手・モーター・場の成績の集計 (data/db/form.json = formDB) を読み込む所（2026-12-01）
 *
 *   assets/app.js の _loadFormDB / _formIsStale / _refreshFormDBIfStale / _rerenderAfterForm。
 *     - 読み込めた時だけ置き換える（版の違うファイル・壊れたファイル・手元より古いファイルでは置き換えない）
 *     - 集計が届く前の予想は L1 だけ → 届いたら、開いている画面を描き直す
 *     - 開いたままの端末: 集計に昨日までの分が入っていない時だけ、60 分に 1 回まで取り直す
 *     - 集計がまだ無い（起動の時に読めなかった）時は、5 分後から取り直す。続けて読めない時は 2 倍ずつ延ばす
 *     - 最初の読み込みが終わるまでの予想（L1 だけ）は、履歴に入れない。読めなかった時の予想は、印 (noform) を付けて入れる
 *   Web Worker への同期（替わった時だけ送る）は test_worker_protocol.js、集計の読み方は test_form_state.js。
 *
 *   node scripts/tests/test_form_loader.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeCtx, formWith } = require('./_vm_harness');

const ROOT = path.join(__dirname, '..', '..');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'assets', 'app.js'), 'utf8');
let pass = 0,
  fail = 0;
const pending = [];
function t(name, fn) {
  pending.push(async () => {
    try {
      await fn();
      console.log('  PASS:', name);
      pass++;
    } catch (e) {
      console.log('  FAIL:', name, '\n    ', e && e.message);
      fail++;
    }
  });
}
const section = (s) => pending.push(async () => console.log(s));
const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };

// 時計を固定したアプリ（JST の日付と時刻で指定）
function appAt(ymd, hh, mm, form) {
  const ctx = makeCtx({ form: form === undefined ? null : form });
  ctx.console = QUIET;
  setClock(ctx, ymd, hh, mm);
  return ctx;
}
function setClock(ctx, ymd, hh, mm) {
  const ms = Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8), hh - 9, mm || 0);
  const Real = Date;
  ctx.Date = class extends Real {
    constructor(...a) {
      if (a.length === 0) super(ms);
      else super(...a);
    }
    static now() {
      return ms;
    }
  };
  return ms;
}
// 集計のファイル（6 人の選手が入ったもの）。asof = 最後に足した日
function stateOf(ctx, asof, updatedAt, over) {
  const st = formWith(ctx, asof, [4001, 4002, 4003, 4004, 4005, 4006]);
  st.updated_at = updatedAt || asof.slice(0, 4) + '-' + asof.slice(4, 6) + '-' + asof.slice(6, 8) + 'T13:00:00.000Z';
  return Object.assign(st, over || {});
}
// fetch の差し替え: 応答（関数でもよい）を返し、呼ばれた URL を記録する
function fakeFetch(ctx, respond) {
  const calls = [];
  ctx.fetch = async (url) => {
    calls.push(String(url));
    const r = typeof respond === 'function' ? respond(url) : respond;
    if (r instanceof Error) throw r;
    return r;
  };
  return calls;
}
const ok = (obj) => ({ ok: true, status: 200, json: async () => obj });
// 開いている画面と、描き直しの呼び出しを記録する
function watchPages(ctx, pageId) {
  const calls = [];
  ctx.document.querySelector = (sel) => (sel === '.page.active' && pageId.id ? { id: pageId.id } : null);
  ctx.renderStadiums = () => calls.push('top');
  ctx.openStadium = (sid) => calls.push('races:' + sid);
  ctx.openRace = (sid, rno) => calls.push('detail:' + sid + ':' + rno);
  ctx.window.scrollY = 0;
  ctx.window.scrollTo = (x, y) => calls.push('scroll:' + x + ',' + y);
  return calls;
}

section('[読み込む _loadFormDB]');
t('読み込めたら formDB に置く（URL は data/db/form.json に時刻を付けたもの）', async () => {
  const ctx = appAt('20261201', 9, 0);
  const st = stateOf(ctx, '20261130');
  const calls = fakeFetch(ctx, ok(st));
  assert.strictEqual(ctx.formDB, null, '起動した時は無い');
  assert.strictEqual(await ctx._loadFormDB(), true);
  assert.strictEqual(ctx.formDB, st);
  assert.strictEqual(calls.length, 1);
  assert.ok(/^data\/db\/form\.json\?t=\d+$/.test(calls[0]), calls[0]);
});
t(
  '同じファイル（同じ日・同じ書いた時刻）では置き換えない（Web Worker に送り直さないため、同じものを指したまま）',
  async () => {
    const ctx = appAt('20261201', 9, 0);
    const st = stateOf(ctx, '20261130');
    fakeFetch(ctx, () => ok(JSON.parse(JSON.stringify(st))));
    ctx.formDB = st;
    assert.strictEqual(await ctx._loadFormDB(), false);
    assert.strictEqual(ctx.formDB, st, '同じものを指したまま');
  }
);
t('同じ日でも、書いた時刻が新しければ置き換える（夜に足した日を、結果がそろってから足し直した分）', async () => {
  const ctx = appAt('20261201', 9, 0);
  const st = stateOf(ctx, '20261130', '2026-11-30T12:40:00.000Z');
  const newer = stateOf(ctx, '20261130', '2026-11-30T18:05:00.000Z');
  ctx.formDB = st;
  fakeFetch(ctx, ok(newer));
  assert.strictEqual(await ctx._loadFormDB(), true);
  assert.strictEqual(ctx.formDB, newer);
});
t('手元より古いファイルでは置き換えない（前の日のもの・同じ日で書いた時刻が古いもの = 控えから返った分）', async () => {
  const ctx = appAt('20261201', 9, 0);
  const st = stateOf(ctx, '20261130', '2026-11-30T18:05:00.000Z');
  ctx.formDB = st;
  fakeFetch(ctx, ok(stateOf(ctx, '20261129', '2026-11-30T23:00:00.000Z')));
  assert.strictEqual(await ctx._loadFormDB(), false, '前の日まで');
  assert.strictEqual(ctx.formDB, st);
  fakeFetch(ctx, ok(stateOf(ctx, '20261130', '2026-11-30T12:40:00.000Z')));
  assert.strictEqual(await ctx._loadFormDB(), false, '同じ日・古い時刻');
  assert.strictEqual(ctx.formDB, st);
  // 新しい日のファイルなら置き換える
  const next = stateOf(ctx, '20261201', '2026-12-01T12:40:00.000Z');
  fakeFetch(ctx, ok(next));
  assert.strictEqual(await ctx._loadFormDB(), true);
  assert.strictEqual(ctx.formDB, next);
});
t('版 (v) の違うファイル・形の違うファイルは読まない（前の集計をそのまま使う）', async () => {
  const ctx = appAt('20261201', 9, 0);
  const st = stateOf(ctx, '20261129');
  for (const bad of [
    stateOf(ctx, '20261130', null, { v: ctx.FORM_VERSION + 1 }),
    stateOf(ctx, '20261130', null, { v: undefined }),
    stateOf(ctx, '20261130', null, { r: null }),
    stateOf(ctx, '20261130', null, { day: null }),
    stateOf(ctx, '20261130', null, { day: '2461375' }),
    null,
    [],
    'x',
    {},
  ]) {
    ctx.formDB = st;
    fakeFetch(ctx, ok(bad));
    assert.strictEqual(await ctx._loadFormDB(), false, JSON.stringify(bad).slice(0, 60));
    assert.strictEqual(ctx.formDB, st);
  }
  // 無い所からでも同じ（null のまま = 予想は L1 だけ）
  ctx.formDB = null;
  fakeFetch(ctx, ok(stateOf(ctx, '20261130', null, { v: 99 })));
  assert.strictEqual(await ctx._loadFormDB(), false);
  assert.strictEqual(ctx.formDB, null);
});
t('取れなかった時（404・通信の失敗・壊れた JSON）は false。例外を外に出さない', async () => {
  const ctx = appAt('20261201', 9, 0);
  const st = stateOf(ctx, '20261129');
  ctx.formDB = st;
  fakeFetch(ctx, { ok: false, status: 404, json: async () => ({}) });
  assert.strictEqual(await ctx._loadFormDB(), false);
  // 失敗の応答 (5xx) は、中身が新しい集計の形をしていても読まない
  const newer = stateOf(ctx, '20261130');
  fakeFetch(ctx, { ok: false, status: 503, json: async () => newer });
  assert.strictEqual(await ctx._loadFormDB(), false, '失敗の応答の中身は読まない');
  assert.strictEqual(ctx.formDB, st);
  fakeFetch(ctx, new Error('offline'));
  assert.strictEqual(await ctx._loadFormDB(), false);
  fakeFetch(ctx, {
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError('Unexpected token');
    },
  });
  assert.strictEqual(await ctx._loadFormDB(), false);
  assert.strictEqual(ctx.formDB, st);
});

section('[古いかどうか _formIsStale]');
t('昨日までの分が入っていれば新しい。入っていない・無い時は古い', () => {
  const ctx = appAt('20261201', 9, 0);
  assert.strictEqual(ctx._formIsStale('20261201'), true, '無い');
  ctx.formDB = stateOf(ctx, '20261130');
  assert.strictEqual(ctx._formIsStale('20261201'), false, '昨日まで');
  assert.strictEqual(ctx._formIsStale('20261202'), true, '一昨日まで');
  assert.strictEqual(ctx._formIsStale('20261130'), false, '今日まで（夜に足した後）');
  assert.strictEqual(ctx._formIsStale('20270101'), true);
  ctx.formDB = stateOf(ctx, '20261231');
  assert.strictEqual(ctx._formIsStale('20270101'), false, '年をまたぐ');
  ctx.formDB = { v: 1, r: {}, day: null };
  assert.strictEqual(ctx._formIsStale('20261201'), true, '日付の無い集計');
});
t('日付を渡さなければ、今日（JST）で見る', () => {
  const ctx = appAt('20261201', 0, 5, null);
  ctx.formDB = stateOf(ctx, '20261130');
  assert.strictEqual(ctx._formIsStale(), false);
  // 日付が変わった直後（JST 0:05）: 前の日の朝に読んだ集計（一昨日まで）は古い
  ctx.formDB = stateOf(ctx, '20261129');
  assert.strictEqual(ctx._formIsStale(), true);
  // UTC ではまだ前の日の時刻（JST 8:00 = UTC 前日 23:00）でも、JST の日付で見る
  setClock(ctx, '20261202', 8, 0);
  ctx.formDB = stateOf(ctx, '20261130');
  assert.strictEqual(ctx._formIsStale(), true);
  ctx.formDB = stateOf(ctx, '20261201');
  assert.strictEqual(ctx._formIsStale(), false);
});

section('[開いたままの端末の取り直し _refreshFormDBIfStale]');
t('新しい集計を持っている間は、取りに行かない', async () => {
  const ctx = appAt('20261201', 9, 0);
  ctx.formDB = stateOf(ctx, '20261130');
  const calls = fakeFetch(ctx, ok(stateOf(ctx, '20261201')));
  assert.strictEqual(await ctx._refreshFormDBIfStale(), false);
  setClock(ctx, '20261201', 23, 59);
  assert.strictEqual(await ctx._refreshFormDBIfStale(), false);
  assert.deepStrictEqual(calls, []);
});
t('古い時は取り直す。ただし 60 分に 1 回まで（取れなかった時も数える）', async () => {
  const ctx = appAt('20261201', 9, 0);
  const pages = watchPages(ctx, { id: 'pageTop' });
  ctx.formDB = stateOf(ctx, '20261129');
  const calls = fakeFetch(ctx, { ok: false, status: 404, json: async () => ({}) });
  assert.strictEqual(ctx.FORM_REFRESH_MIN, 60);
  assert.strictEqual(await ctx._refreshFormDBIfStale(), false, '取れなかった');
  assert.strictEqual(calls.length, 1);
  // 59 分後: まだ取りに行かない
  setClock(ctx, '20261201', 9, 59);
  assert.strictEqual(await ctx._refreshFormDBIfStale(), false);
  assert.strictEqual(calls.length, 1);
  // 60 分後: 取りに行く。新しい集計が届いたら置き換えて、画面を描き直す
  setClock(ctx, '20261201', 10, 0);
  const next = stateOf(ctx, '20261130');
  fakeFetch(ctx, (u) => {
    calls.push(u);
    return ok(next);
  });
  assert.strictEqual(await ctx._refreshFormDBIfStale(), true);
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(ctx.formDB, next);
  assert.deepStrictEqual(pages, ['top']);
  // もう新しいので、取りに行かない
  setClock(ctx, '20261201', 12, 0);
  assert.strictEqual(await ctx._refreshFormDBIfStale(), false);
  assert.strictEqual(calls.length, 2);
});
t('取り直しても同じ集計だった時は、描き直さない', async () => {
  const ctx = appAt('20261201', 9, 0);
  const pages = watchPages(ctx, { id: 'pageTop' });
  const st = stateOf(ctx, '20261129');
  ctx.formDB = st;
  const calls = fakeFetch(ctx, () => ok(JSON.parse(JSON.stringify(st))));
  assert.strictEqual(await ctx._refreshFormDBIfStale(), false);
  assert.strictEqual(calls.length, 1, '取りには行く');
  assert.deepStrictEqual(pages, []);
  assert.strictEqual(ctx.formDB, st);
});
t('集計がまだ無い端末（起動の時に読めなかった）は、5 分たてば取り直す。届いたら描き直し、帯も描き直す', async () => {
  const ctx = appAt('20261201', 9, 0);
  const pages = watchPages(ctx, { id: 'pageRaces' });
  let banner = 0;
  ctx._renderDegradedBanner = () => {
    banner++;
  };
  ctx.currentStadium = 12;
  fakeFetch(ctx, new Error('offline'));
  assert.strictEqual(await ctx._loadFormDB(), false, '起動の時');
  assert.strictEqual(ctx.FORM_RETRY_MIN, 5);
  const st = stateOf(ctx, '20261130');
  const calls = fakeFetch(ctx, ok(st));
  setClock(ctx, '20261201', 9, 4);
  assert.strictEqual(await ctx._refreshFormDBIfStale(), false);
  assert.strictEqual(calls.length, 0, '4 分後はまだ');
  setClock(ctx, '20261201', 9, 5);
  assert.strictEqual(await ctx._refreshFormDBIfStale(), true);
  assert.strictEqual(ctx.formDB, st);
  assert.deepStrictEqual(pages, ['races:12', 'scroll:0,0']);
  assert.strictEqual(banner, 1, '「成績の集計が読めていない」の帯を描き直す');
  // 集計を持った後は、60 分の間隔に戻る（古くなった時だけ）
  assert.strictEqual(ctx._formRetryMin(), 60);
});
t('読めないことが続いたら、間隔を 2 倍ずつ延ばす（5・10・20・40・60・60 分）。読めたら数え直す', async () => {
  const ctx = appAt('20261201', 9, 0);
  watchPages(ctx, { id: 'pageTop' });
  // 版の違うファイル（取れるが読めない）: 毎回 1.3MB を取ることになるので、間隔を延ばす
  const bad = stateOf(ctx, '20261130', null, { v: 999 });
  const calls = fakeFetch(ctx, ok(bad));
  assert.strictEqual(ctx._formFails, 0);
  assert.strictEqual(ctx._formRetryMin(), 5, 'まだ 1 回も試していない');
  let now = setClock(ctx, '20261201', 9, 0);
  const at = (min) => {
    now += min * 60000;
    const d = new Date(now + 9 * 3600000);
    setClock(ctx, '20261201', d.getUTCHours(), d.getUTCMinutes());
  };
  assert.strictEqual(await ctx._loadFormDB(), false, '起動の時');
  const waits = [];
  for (let i = 0; i < 6; i++) {
    const want = ctx._formRetryMin();
    waits.push(want);
    at(want - 1);
    const n0 = calls.length;
    assert.strictEqual(await ctx._refreshFormDBIfStale(), false);
    assert.strictEqual(calls.length, n0, want - 1 + ' 分後はまだ取りに行かない');
    at(1);
    assert.strictEqual(await ctx._refreshFormDBIfStale(), false);
    assert.strictEqual(calls.length, n0 + 1, want + ' 分後に取りに行く');
  }
  assert.deepStrictEqual(waits, [5, 10, 20, 40, 60, 60]);
  assert.strictEqual(ctx._formFails, 7);
  // 読めたら 0 に戻る
  fakeFetch(ctx, ok(stateOf(ctx, '20261130')));
  assert.strictEqual(await ctx._loadFormDB(), true);
  assert.strictEqual(ctx._formFails, 0);
  // 集計を持っている時の「読めなかった」（通信の失敗・同じファイル）は数えない
  fakeFetch(ctx, new Error('offline'));
  assert.strictEqual(await ctx._loadFormDB(), false);
  assert.strictEqual(ctx._formFails, 0);
});

section('[届いたら描き直す _rerenderAfterForm]');
t(
  'TOP → 場の一覧 / レース一覧 → その場を開き直して、スクロールの位置を戻す / レース詳細 → そのレースを開き直す',
  () => {
    const ctx = appAt('20261201', 9, 0);
    const page = { id: 'pageTop' };
    const calls = watchPages(ctx, page);
    ctx.currentStadium = 7;
    ctx.currentRace = 3;
    ctx._rerenderAfterForm();
    assert.deepStrictEqual(calls.splice(0), ['top']);
    page.id = 'pageRaces';
    ctx.window.scrollY = 420;
    ctx._rerenderAfterForm();
    assert.deepStrictEqual(calls.splice(0), ['races:7', 'scroll:0,420']);
    page.id = 'pageDetail';
    ctx._rerenderAfterForm();
    assert.deepStrictEqual(calls.splice(0), ['detail:7:3']);
  }
);
t('ほかの画面（成績・設定など）・画面が無い時・場やレースを開いていない時は、何もしない。例外を外に出さない', () => {
  const ctx = appAt('20261201', 9, 0);
  const page = { id: 'pageStats' };
  const calls = watchPages(ctx, page);
  ctx.currentStadium = 7;
  ctx.currentRace = 3;
  for (const id of ['pageStats', 'pageSettings', 'pageRacer', null]) {
    page.id = id;
    ctx._rerenderAfterForm();
  }
  assert.deepStrictEqual(calls, []);
  ctx.currentStadium = null;
  page.id = 'pageRaces';
  ctx._rerenderAfterForm();
  page.id = 'pageDetail';
  ctx._rerenderAfterForm();
  ctx.currentStadium = 7;
  ctx.currentRace = null;
  ctx._rerenderAfterForm();
  assert.deepStrictEqual(calls, []);
  // 描き直しの中で例外が出ても、呼んだ側（90 秒ごとの更新）を止めない
  page.id = 'pageTop';
  ctx.renderStadiums = () => {
    throw new Error('boom');
  };
  assert.doesNotThrow(() => ctx._rerenderAfterForm());
  ctx.document.querySelector = () => {
    throw new Error('no dom');
  };
  assert.doesNotThrow(() => ctx._rerenderAfterForm());
});

section('[予想とのつながり]');
function boat(n) {
  return {
    racer_boat_number: n,
    racer_number: 4000 + n,
    racer_class_number: [1, 2, 2, 3, 3, 4][n - 1],
    racer_national_top_1_percent: [7.1, 6.2, 5.8, 5.1, 4.6, 3.9][n - 1],
    racer_local_top_1_percent: 5.5,
    racer_local_top_2_percent: 35,
    racer_assigned_motor_top_2_percent: [41, 33, 36, 30, 38, 28][n - 1],
    racer_assigned_boat_top_2_percent: 33,
    racer_average_start_timing: [0.14, 0.16, 0.15, 0.17, 0.18, 0.19][n - 1],
    racer_flying_count: 0,
    racer_late_count: 0,
    racer_weight: 52,
    racer_age: 35,
  };
}
function seed(ctx) {
  ctx.programData = {
    12: {
      5: {
        race_closed_at: '2026-12-01 13:05',
        race_date: '2026-12-01',
        race_grade_number: 0,
        boats: [1, 2, 3, 4, 5, 6].map(boat),
      },
    },
  };
  ctx.previewData = {};
  ctx.resultData = {};
  ctx.oddsData = { odds: [] };
  ctx.racerDB = {};
  ctx.stadiumDB = {};
  ctx.pairwiseDB = {};
  ctx.settings = { betCount3: 10, betCount2: 5, betCountAna: 3, betMethod: 'prob', evMode: false, kpiMode: 'off' };
}
t('集計が届く前の予想は L1 だけ。届いた後の予想は、集計を使った値に変わる（だから描き直す）', async () => {
  const ctx = appAt('20261201', 9, 0);
  seed(ctx);
  const before = ctx.predictRace(12, 5);
  assert.strictEqual(!!before.formOk, false, '届く前');
  // 4006（6 号艇）がとても強い集計
  const st = formWith(ctx, '20261130', [4001, 4002, 4003, 4004, 4005, { rid: 4006, jr: 1.2, res: -1.5, mult: 2.5 }]);
  st.updated_at = '2026-11-30T13:00:00.000Z';
  fakeFetch(ctx, ok(st));
  assert.strictEqual(await ctx._loadFormDB(), true);
  const after = ctx.predictRace(12, 5);
  assert.strictEqual(!!after.formOk, true, '届いた後');
  const p = (bets, bn) => bets.marks.find((m) => m.boat === bn).prob;
  assert.ok(p(after, 6) > p(before, 6) + 0.03, '6 号艇の確率 ' + p(before, 6) + ' → ' + p(after, 6));
  // 今日のレースには、今日より前の日までの集計を使う。今日まで足した集計（控えなし）は、今日のレースには使えない → L1 だけ
  const today = formWith(ctx, '20261201', [4001, 4002, 4003, 4004, 4005, 4006]);
  today.updated_at = '2026-12-01T13:00:00.000Z';
  fakeFetch(ctx, ok(today));
  assert.strictEqual(await ctx._loadFormDB(), true);
  assert.strictEqual(!!ctx.predictRace(12, 5).formOk, false, '今日の結果が入った集計は、今日の予想に使わない');
  // 控え（足す前の値）があれば、それで予想する（アプリが持っている集計とは別のものとして作る）
  const evening = JSON.parse(JSON.stringify(today));
  evening.p = { asof: '20261130', day: st.day, r: {}, m: {}, vc: {} };
  for (const k of Object.keys(evening.r)) evening.p.r[k] = st.r[k];
  evening.updated_at = '2026-12-01T14:00:00.000Z';
  fakeFetch(ctx, ok(evening));
  assert.strictEqual(await ctx._loadFormDB(), true);
  const late = ctx.predictRace(12, 5);
  assert.strictEqual(!!late.formOk, true);
  assert.ok(Math.abs(p(late, 6) - p(after, 6)) < 1e-9, '控えの値 = 前の日までの集計での予想と同じ');
});

section('[履歴: 集計の最初の読み込みが終わるまでの予想は入れない]');
const hist = (ctx) => JSON.parse(ctx.localStorage.getItem('boatrace_history') || '[]');
const RES = {
  isFinished: true,
  race_date: '2026-12-01',
  results: [2, 1, 3, 4, 5, 6].map((b, i) => ({ racer_boat_number: b, place: i + 1 })),
};
const strong6 = (ctx) => {
  const st = formWith(ctx, '20261130', [4001, 4002, 4003, 4004, 4005, { rid: 4006, jr: 1.2, res: -1.5, mult: 2.5 }]);
  st.updated_at = '2026-11-30T13:00:00.000Z';
  return st;
};
t('最初の読み込みが終わった印 (_formTried): 読めても読めなくても立つ。読み込みの途中は立たない', async () => {
  const ctx = appAt('20261201', 9, 0);
  ctx._formTried = false; // 起動した直後
  let release;
  ctx.fetch = () =>
    new Promise((res) => {
      release = () => res(ok(stateOf(ctx, '20261130')));
    });
  const pr = ctx._loadFormDB();
  assert.strictEqual(ctx._formTried, false, '読み込みの途中');
  release();
  assert.strictEqual(await pr, true);
  assert.strictEqual(ctx._formTried, true);
  assert.strictEqual(ctx._formFails, 0);
  // 読めなかった時（404・通信の失敗・版の違うファイル）
  for (const bad of [{ ok: false, status: 404, json: async () => ({}) }, new Error('offline'), ok({ v: 999 })]) {
    const c = appAt('20261201', 9, 0);
    c._formTried = false;
    fakeFetch(c, bad);
    assert.strictEqual(await c._loadFormDB(), false);
    assert.strictEqual(c._formTried, true);
    assert.strictEqual(c._formFails, 1);
  }
});
t('読み込みが終わる前の予想（L1 だけ）は、履歴に入れない（締切前・結果つき・締切後・まとめて保存 のどれも）', () => {
  const ctx = appAt('20261201', 9, 0); // 締切 13:05 の前
  seed(ctx);
  ctx._formTried = false;
  ctx.localStorage.setItem('boatrace_history', '[]');
  const pred = ctx.predictRace(12, 5);
  assert.strictEqual(pred.formOk, false);
  ctx.savePrediction('20261201', 12, 5, pred, null);
  assert.deepStrictEqual(hist(ctx), [], '締切前');
  ctx.savePrediction('20261201', 12, 5, pred, RES);
  assert.deepStrictEqual(hist(ctx), [], '結果つき');
  setClock(ctx, '20261201', 13, 30);
  ctx.savePrediction('20261201', 12, 5, pred, null);
  assert.deepStrictEqual(hist(ctx), [], '締切後');
  const batch = { history: [], dirty: false };
  ctx.savePrediction('20261201', 12, 5, pred, RES, batch);
  assert.deepStrictEqual(batch, { history: [], dirty: false }, 'まとめて保存');
});
t('集計が届いた後の予想は入る（印 noform は false）。集計を使った予想は、読み込みの印に関係なく入る', async () => {
  const ctx = appAt('20261201', 9, 0);
  seed(ctx);
  ctx._formTried = false;
  ctx.localStorage.setItem('boatrace_history', '[]');
  fakeFetch(ctx, ok(stateOf(ctx, '20261130')));
  assert.strictEqual(await ctx._loadFormDB(), true);
  const pred = ctx.predictRace(12, 5);
  assert.strictEqual(pred.formOk, true);
  ctx.savePrediction('20261201', 12, 5, pred, null);
  const h = hist(ctx);
  assert.strictEqual(h.length, 1);
  assert.strictEqual(h[0].noform, false);
  assert.strictEqual(h[0].model_v, ctx.MODEL_VERSION);
  // 止めるのは「L1 だけの仮の予想」だけ: formOk が true の予想・formOk の欄が無い予想は、印が立っていなくても入る
  const c2 = appAt('20261201', 9, 0, stateOf(ctx, '20261130'));
  seed(c2);
  c2._formTried = false;
  c2.localStorage.setItem('boatrace_history', '[]');
  const full = c2.predictRace(12, 5);
  assert.strictEqual(full.formOk, true);
  c2.savePrediction('20261201', 12, 5, full, null);
  assert.strictEqual(hist(c2).length, 1);
  const plain = Object.assign({}, full);
  delete plain.formOk;
  c2.savePrediction('20261201', 12, 6, plain, null);
  assert.strictEqual(hist(c2).length, 2);
  assert.strictEqual(hist(c2)[1].noform, false);
});
t(
  '読めなかった時（読み込みは終わったが集計が無い）の予想は、印 (noform) を付けて入れる。集計が届いたら、締切前の予想は書き換わって印が消える',
  async () => {
    const ctx = appAt('20261201', 9, 0);
    seed(ctx);
    ctx._formTried = false;
    ctx.localStorage.setItem('boatrace_history', '[]');
    fakeFetch(ctx, new Error('offline'));
    assert.strictEqual(await ctx._loadFormDB(), false);
    ctx.savePrediction('20261201', 12, 5, ctx.predictRace(12, 5), null);
    let h = hist(ctx);
    assert.strictEqual(h.length, 1);
    assert.strictEqual(h[0].noform, true);
    assert.strictEqual(h[0].backfilled, false);
    const p6 = h[0].mark_probs.find((m) => m.boat === 6).prob;
    // 5 分後に届いた（6 号艇がとても強い集計）
    fakeFetch(ctx, ok(strong6(ctx)));
    setClock(ctx, '20261201', 9, 5);
    assert.strictEqual(await ctx._refreshFormDBIfStale(), true);
    ctx.savePrediction('20261201', 12, 5, ctx.predictRace(12, 5), null);
    h = hist(ctx);
    assert.strictEqual(h.length, 1);
    assert.strictEqual(h[0].noform, false, '印が消える');
    assert.ok(h[0].mark_probs.find((m) => m.boat === 6).prob > p6 + 0.03, '予想も書き換わる');
  }
);
t(
  '結果の付いた予想は書き換えない: 読めなかった時に入れた L1 だけの予想は、集計が届いた後も、印つきのまま残る',
  async () => {
    const ctx = appAt('20261201', 14, 0); // 締切 13:05 の後・結果あり
    seed(ctx);
    ctx._formTried = false;
    ctx.localStorage.setItem('boatrace_history', '[]');
    fakeFetch(ctx, new Error('offline'));
    assert.strictEqual(await ctx._loadFormDB(), false);
    ctx.savePrediction('20261201', 12, 5, ctx.predictRace(12, 5), RES);
    const first = hist(ctx);
    assert.strictEqual(first.length, 1);
    assert.strictEqual(first[0].noform, true);
    assert.strictEqual(first[0].backfilled, true, '結果が出た後に作った予想');
    assert.deepStrictEqual(first[0].actual, [2, 1, 3, 4, 5, 6]);
    fakeFetch(ctx, ok(strong6(ctx)));
    setClock(ctx, '20261201', 14, 5);
    assert.strictEqual(await ctx._refreshFormDBIfStale(), true);
    ctx.savePrediction('20261201', 12, 5, ctx.predictRace(12, 5), RES);
    assert.deepStrictEqual(hist(ctx), first);
  }
);
t(
  '起動の直後にレース一覧を開いても、集計が届く前は何も入らない。届いて描き直した時に、集計を使った予想が入る（結果つきのレースも）',
  async () => {
    const ctx = appAt('20261201', 14, 0);
    seed(ctx);
    // 5R は確定済み。6R はこれから（締切 15:05）
    ctx.programData[12][6] = Object.assign({}, ctx.programData[12][5], { race_closed_at: '2026-12-01 15:05' });
    ctx.resultData = { 12: { 5: RES } };
    ctx._formTried = false;
    ctx.localStorage.setItem('boatrace_history', '[]');
    // レース一覧 (openStadium) と同じ呼び方: 全レースの predictRace → savePrediction
    const saveAll = () => {
      for (const rn of [5, 6]) {
        const pred = ctx.predictRace(12, rn);
        const res = ctx.resultData[12][rn];
        ctx.savePrediction('20261201', 12, rn, pred, res && res.isFinished ? res : null);
      }
    };
    saveAll();
    assert.deepStrictEqual(hist(ctx), [], '集計が届く前');
    fakeFetch(ctx, ok(strong6(ctx)));
    assert.strictEqual(await ctx._loadFormDB(), true);
    saveAll();
    const h = hist(ctx);
    assert.deepStrictEqual(
      h.map((e) => [e.race, e.noform, e.backfilled]),
      [
        [5, false, true],
        [6, false, false],
      ]
    );
    // 6 号艇が強い集計を使った予想になっている（L1 だけなら、1 号艇が◎）
    assert.strictEqual(ctx.predictRace(12, 5).marks[0].boat, h[0].predicted[0]);
    const l1 = (() => {
      const c = appAt('20261201', 14, 0);
      seed(c);
      return c.predictRace(12, 5);
    })();
    assert.notDeepStrictEqual(
      h[0].mark_probs.map((m) => m.prob),
      [1, 2, 3, 4, 5, 6].map((b) => l1.marks.find((m) => m.boat === b).prob)
    );
  }
);
t(
  'アプリのレース一覧 (openStadium)・レース詳細・締切前の保存・確定レースの保存は、どれも savePrediction を通る（止める所は 1 か所）',
  () => {
    const calls = APP_SRC.match(/savePrediction\(/g) || [];
    // 定義 1 + 呼び出し 4（レース一覧・レース詳細（2026-12-08: 結果を記録に付ける）・締切前の保存・確定レースの保存）
    //   + コメントの中の名前
    const code = APP_SRC.split('\n').filter(
      (l) => /savePrediction\(/.test(l) && !/^\s*\/\//.test(l) && !/^\s*\*/.test(l)
    );
    assert.strictEqual(code.length, 5, code.map((l) => l.trim().slice(0, 80)).join(' | ') + ' / ' + calls.length);
    const a = APP_SRC.indexOf('function savePrediction(');
    const head = APP_SRC.slice(a, a + 1500);
    const gate = head.indexOf('if(pred && pred.formOk === false && !_formTried) return;');
    assert.ok(gate > 0, '止める行が無い');
    assert.ok(gate < head.indexOf('safeParse(key, [])'), '履歴を読む前に止める');
  }
);

section('[アプリの中での呼び方]');
t('起動の後の読み込み (loadDeferredData) が集計を読み、届いたら TOP 以外の画面も描き直す', () => {
  const a = APP_SRC.indexOf('async function loadDeferredData(');
  const b = APP_SRC.indexOf('\nasync function ', a + 10);
  const body = APP_SRC.slice(a, b > 0 ? b : a + 20000);
  assert.ok(
    /var _formTask=_loadFormDB\(\);\s*tasks\.push\(_formTask\);/.test(body),
    '集計の読み込みを、ほかの DB と並べて行う'
  );
  const after = body.slice(body.indexOf('await Promise.allSettled(tasks)'));
  assert.ok(after.indexOf("if(formDB && _fpg && _fpg.id!=='pageTop') _rerenderAfterForm();") > 0, '届いた後の描き直し');
  assert.ok(
    after.indexOf('renderStadiums()') > 0 && after.indexOf('renderStadiums()') < after.indexOf('_rerenderAfterForm()'),
    'TOP は、その前に描き直している'
  );
});
t('90 秒ごとの更新が、古い集計の取り直しを呼ぶ（rest の関数なので typeof で守る）', () => {
  assert.ok(
    APP_SRC.includes("try{ if(typeof _refreshFormDBIfStale==='function') _refreshFormDBIfStale(); }catch(e){}")
  );
});
t('集計の置き場: リポジトリに data/db/form.json があり、アプリの版と合っている', () => {
  const ctx = makeCtx({ form: null });
  const file = path.join(ROOT, 'data', 'db', 'form.json');
  assert.ok(fs.existsSync(file), 'data/db/form.json が無い');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(j.v, ctx.FORM_VERSION);
  assert.ok(/^\d{8}$/.test(j.asof));
  assert.strictEqual(j.day, ctx.formDayNum(j.asof));
  assert.ok(Object.keys(j.r).length > 1000, '選手 ' + Object.keys(j.r).length + ' 人');
  assert.strictEqual(Object.keys(j.vc).length, 24, '24 場');
  const F = ctx.FORM;
  for (const k of Object.keys(j.r).slice(0, 50)) assert.strictEqual(j.r[k].length, F.R_LEN, '選手 ' + k + ' の欄の数');
  // 最後に足した日は、足し直せる形（足す前の値の控えと、そろい具合つき）
  assert.ok(j.p && typeof j.p.day === 'number' && j.p.day < j.day, '控え p');
  assert.ok(
    j.cov && typeof j.cov.np === 'number' && typeof j.cov.res === 'number' && typeof j.cov.ex === 'number',
    'そろい具合 cov'
  );
  assert.ok(!Number.isNaN(Date.parse(j.updated_at)));
  // 大きさ: 2MB を超えたら、読み込みの重さを見直す
  assert.ok(fs.statSync(file).size < 2 * 1024 * 1024, 'data/db/form.json が ' + fs.statSync(file).size + ' バイト');
});

(async () => {
  for (const f of pending) await f();
  console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
  process.exit(fail ? 1 : 0);
})();
