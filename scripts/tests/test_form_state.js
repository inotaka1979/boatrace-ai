/**
 * 選手・モーター・場の成績の集計 (form)（2026-12-01）
 *   読む側 src/analysis/form_state.js（アプリに載る）と、足す側 scripts/form_update.js（毎晩の集計・過去の再現）
 *
 *   - 1 日ぶんを足す: 数え方・薄め方（半減期）・節の区切り・モーターの入れ替え・評価・場のコース別
 *   - 着順の付かなかった艇・欠場: 上流の行（着順コード）と、自前の取得の行（その艇の行が無い）で、同じ集計になる
 *   - その日の結果を、その日の予想に混ぜない: 足す前の値 (p)・戻す・足し直す・formAsOf
 *   - 読む側は集計を書き換えない / 配る形（丸め・古い選手を落とす）
 *
 *   node scripts/tests/test_form_state.js
 */
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const FU = require('../form_update.js'); // src/analysis/form_state.js を読み込み、globalThis に置く
const F = globalThis.FORM;
const { formDayNum, formAsOf, formRacerView, formMotorView, formVenueView } = globalThis;

let pass = 0,
  fail = 0;
function t(name, fn) {
  try {
    fn();
    console.log('  PASS:', name);
    pass++;
  } catch (e) {
    console.log('  FAIL:', name, '\n    ', e && e.message);
    fail++;
  }
}
const near = (a, b, msg, eps) => assert.ok(Math.abs(a - b) < (eps || 1e-9), (msg || '') + ' got ' + a + ' / want ' + b);
const clone = (o) => JSON.parse(JSON.stringify(o));

// ---------- 作りもののレース ----------
// 選手 = 登録番号 6 つ（1 号艇から）。opt: title / motors（モーター番号）/ m2（モーター 2 連率）/ absent（欠場の艇番）/ closed（締切 'HH:MM'）
function prog(sid, rno, racers, opt) {
  const o = opt || {};
  return {
    race_stadium_number: sid,
    race_number: rno,
    race_closed_at: '2026-01-01 ' + (o.closed || '1' + (rno % 10) + ':00') + ':00',
    race_title: o.title || '開催',
    boats: racers.map((rid, i) => {
      const b = {
        racer_boat_number: i + 1,
        racer_number: rid,
        racer_assigned_motor_number: o.motors ? o.motors[i] : 11 + i,
        racer_assigned_motor_top_2_percent: o.m2 ? o.m2[i] : 35,
      };
      if (o.absent && o.absent.indexOf(i + 1) >= 0) b.racer_absent = true;
      return b;
    }),
  };
}
// places = 艇番の順の着順（null = 行を入れない）。opt: courses（艇番の順の進入）/ st（艇番の順の ST）
function res(sid, rno, places, opt) {
  const o = opt || {};
  const boats = [];
  places.forEach((pl, i) => {
    if (pl === null) return;
    boats.push({
      racer_boat_number: i + 1,
      racer_course_number: o.courses ? o.courses[i] : i + 1,
      racer_start_timing: o.st ? o.st[i] : 0.15,
      racer_place_number: pl,
    });
  });
  return { race_stadium_number: sid, race_number: rno, boats: boats };
}
// ex = 艇番の順の展示タイム（null = 値なし）。opt: entry（艇番の順の展示の進入）/ absent
function prev(sid, rno, ex, opt) {
  const o = opt || {};
  return {
    race_stadium_number: sid,
    race_number: rno,
    boats: ex.map((tm, i) => {
      const b = {
        racer_boat_number: i + 1,
        racer_exhibition_time: tm,
        racer_course_number: o.entry ? o.entry[i] : i + 1,
      };
      if (o.absent && o.absent.indexOf(i + 1) >= 0) b.racer_absent = true;
      return b;
    }),
  };
}
const R6 = [4001, 4002, 4003, 4004, 5005, 5006];
const EX6 = [6.7, 6.72, 6.74, 6.76, 6.78, 6.8]; // 平均 6.75
const IN_ORDER = [1, 2, 3, 4, 5, 6];
const S = F.R_S,
  L = F.R_L,
  SER = F.R_SER;
const cb = (c) => F.R_C + (c - 1) * F.R_CN; // コース別の先頭

console.log('[通日]');
t('formDayNum: 日の差だけを使う（月・年・うるう日をまたぐ）', () => {
  assert.strictEqual(formDayNum('20000101'), 2451545);
  assert.strictEqual(formDayNum('20260101') - formDayNum('20251231'), 1);
  assert.strictEqual(formDayNum('20240301') - formDayNum('20240228'), 2);
  assert.strictEqual(formDayNum('20250301') - formDayNum('20250228'), 1);
  assert.strictEqual(formDayNum('20261201') - formDayNum('20161001'), 3713);
  assert.strictEqual(formDayNum(20261201), formDayNum('20261201'));
});

console.log('[1 日ぶんを足す: 数え方]');
const D1 = '20260110',
  d1 = formDayNum(D1);
t('1 レース: 全体・コース別・今節に入る。戻り値は足したレースの数', () => {
  const st = FU.formNew();
  const n = FU.formApplyDay(
    st,
    D1,
    [prog(12, 1, R6)],
    [prev(12, 1, EX6)],
    [res(12, 1, IN_ORDER, { st: [0.11, 0.12, 0.13, 0.14, 0.15, 0.7] })]
  );
  assert.strictEqual(n, 1);
  assert.strictEqual(st.asof, D1);
  assert.strictEqual(st.day, d1);
  const a = st.r[4001],
    z = st.r[5006];
  assert.strictEqual(a.length, F.R_LEN);
  assert.strictEqual(a[F.R_LD], d1);
  // 1 号艇・1 コース・1 着・ST 0.11
  [S, L].forEach((o) => {
    assert.strictEqual(a[o], 1, '出走');
    near(a[o + 1], 1 - F.EXPFIN[0], '残差 = 着順 − コースの平均');
    near(a[o + 2], 0.11, 'ST の和');
    assert.strictEqual(a[o + 3], 1, 'ST の数');
    assert.strictEqual(a[o + 4], 0, 'F');
  });
  assert.deepStrictEqual(a.slice(cb(1), cb(1) + 7), [1, 1, 1, 1, 0.11, 1, 1]);
  assert.deepStrictEqual(a.slice(cb(2), cb(2) + 7), [0, 0, 0, 0, 0, 0, 0], 'ほかのコースには入らない');
  // 6 号艇・6 コース・6 着・ST 0.7（0.6 以上は ST の集計に入れない）
  near(z[S + 1], 6 - F.EXPFIN[5], '6 着の残差');
  assert.strictEqual(z[S + 2], 0);
  assert.strictEqual(z[S + 3], 0);
  assert.deepStrictEqual(z.slice(cb(6), cb(6) + 7), [1, 0, 0, 0, 0, 0, 6]);
  // 今節: 場・最後の日・出走・残差・ST・展示差（6.70 − 平均 6.75）・1 着の数
  assert.strictEqual(a[SER], 12);
  assert.strictEqual(a[SER + 1], d1);
  assert.strictEqual(a[SER + 2], 1);
  near(a[SER + 3], 1 - F.EXPFIN[0]);
  near(a[SER + 6], 6.7 - 6.75, '展示差', 1e-9);
  assert.strictEqual(a[SER + 7], 1);
  assert.strictEqual(a[SER + 8], 1);
  assert.strictEqual(z[SER + 8], 0);
  // 3 コースの艇は 3 着 = 3 連対まで
  assert.deepStrictEqual(st.r[4003].slice(cb(3), cb(3) + 4), [1, 0, 0, 1]);
  assert.deepStrictEqual(st.r[4002].slice(cb(2), cb(2) + 4), [1, 0, 1, 1]);
});
t('同じ日・前の日は 2 回足さない（−1。集計は変わらない）', () => {
  const st = FU.formNew();
  FU.formApplyDay(st, D1, [prog(12, 1, R6)], [], [res(12, 1, IN_ORDER)]);
  const before = clone(st);
  assert.strictEqual(FU.formApplyDay(st, D1, [prog(12, 2, R6)], [], [res(12, 2, IN_ORDER)]), -1);
  assert.strictEqual(FU.formApplyDay(st, '20260109', [prog(12, 2, R6)], [], [res(12, 2, IN_ORDER)]), -1);
  assert.deepStrictEqual(clone(st), before);
  assert.strictEqual(FU.formApplyDay(st, '20260111', [prog(12, 2, R6)], [], [res(12, 2, IN_ORDER)]), 1);
});
t('着順コード: 14 = F（F の数に入り、6 着あつかい）・7〜13 と 15 = 6 着あつかい・16 = 欠場（数えない）', () => {
  const st = FU.formNew();
  FU.formApplyDay(st, D1, [prog(12, 1, R6)], [], [res(12, 1, [1, 14, 9, 2, 16, 3])]);
  const f = st.r[4002],
    dq = st.r[4003];
  assert.strictEqual(f[S + 4], 1, 'F の数（短い方）');
  assert.strictEqual(f[L + 4], 1, 'F の数（長い方）');
  near(f[S + 1], 6 - F.EXPFIN[1], 'F は 6 着あつかい');
  assert.strictEqual(f[cb(2) + 6], 6);
  assert.strictEqual(dq[S + 4], 0, '失格は F に数えない');
  near(dq[S + 1], 6 - F.EXPFIN[2]);
  assert.strictEqual(dq[cb(3) + 3], 0, '3 連対に入らない');
  assert.strictEqual(st.r[5005], undefined, '欠場の艇は、選手の集計を作らない');
  assert.strictEqual(st.r[5006][cb(6) + 3], 1, '3 着');
});
t('欠場の印（番組表・展示）の艇も数えない', () => {
  const a = FU.formNew(),
    b = FU.formNew();
  FU.formApplyDay(a, D1, [prog(12, 1, R6, { absent: [2] })], [], [res(12, 1, IN_ORDER)]);
  FU.formApplyDay(b, D1, [prog(12, 1, R6)], [prev(12, 1, EX6, { absent: [3] })], [res(12, 1, IN_ORDER)]);
  assert.strictEqual(a.r[4002], undefined);
  assert.ok(a.r[4003]);
  assert.strictEqual(b.r[4003], undefined);
  assert.ok(b.r[4002]);
});
t('着順の入っていない行（まだ終わっていない・中止）は足さない', () => {
  const st = FU.formNew();
  const n = FU.formApplyDay(
    st,
    D1,
    [prog(12, 1, R6), prog(12, 2, R6)],
    [prev(12, 1, EX6), prev(12, 2, EX6)],
    [
      res(12, 1, [null, null, null, null, null, null]),
      {
        race_stadium_number: 12,
        race_number: 2,
        boats: IN_ORDER.map((b) => ({
          racer_boat_number: b,
          racer_course_number: null,
          racer_start_timing: null,
          racer_place_number: null,
        })),
      },
    ]
  );
  assert.strictEqual(n, 0);
  assert.deepStrictEqual(st.r, {});
  assert.strictEqual(st.asof, D1, '日付は進む');
});
t('boats が配列でもオブジェクト（キー "1"〜"6"）でも同じ集計', () => {
  const asObj = (row) => {
    const o = {};
    row.boats.forEach((b) => (o[String(b.racer_boat_number)] = b));
    return Object.assign({}, row, { boats: o });
  };
  const P = [prog(12, 1, R6)],
    V = [prev(12, 1, EX6)],
    R = [res(12, 1, [2, 1, 3, 4, 5, 6])];
  const a = FU.formNew(),
    b = FU.formNew();
  FU.formApplyDay(a, D1, P, V, R);
  FU.formApplyDay(b, D1, P.map(asObj), V.map(asObj), R.map(asObj));
  assert.deepStrictEqual(clone(b), clone(a));
  // 結果の行は着順の順に並んでいても（自前の取得）、艇番で読む
  const shuffled = [
    Object.assign({}, R[0], { boats: R[0].boats.slice().sort((x, y) => x.racer_place_number - y.racer_place_number) }),
  ];
  const c = FU.formNew();
  FU.formApplyDay(c, D1, P, V, shuffled);
  assert.deepStrictEqual(clone(c), clone(a));
});
t('レースは締切の順に足す（番組表の行の並びに依らない）', () => {
  const P = [
    prog(12, 1, R6, { closed: '10:00' }),
    prog(12, 2, R6, { closed: '11:00' }),
    prog(5, 1, [6001, 6002, 6003, 6004, 6005, 6006], { closed: '10:30' }),
  ];
  const R = [res(12, 1, IN_ORDER), res(12, 2, [6, 5, 4, 3, 2, 1]), res(5, 1, IN_ORDER)];
  const a = FU.formNew(),
    b = FU.formNew();
  FU.formApplyDay(a, D1, P, [], R);
  FU.formApplyDay(b, D1, P.slice().reverse(), [], R.slice().reverse());
  assert.deepStrictEqual(clone(b), clone(a));
  // 場の番号の順でなく、締切の順: 同じ 6 人が、12 場（10:00 締切）→ 5 場（15:00 締切）の順に走った形（作りもの）。
  //   あとに走った場（5 場）が「今の節」に残る
  const c = FU.formNew();
  FU.formApplyDay(
    c,
    D1,
    [prog(5, 1, R6, { closed: '15:00' }), prog(12, 1, R6, { closed: '10:00' })],
    [],
    [res(5, 1, IN_ORDER), res(12, 1, IN_ORDER)]
  );
  assert.strictEqual(c.r[4001][SER], 5, '今の節の場 = 締切があとの場');
  assert.strictEqual(c.r[4001][SER + 2], 1, 'その場での出走');
});

console.log('[薄め方（半減期）と、節の区切り]');
t('足す時に、最後に触った日からの日数ぶん薄める（長い方 720 日・短い方 180 日）', () => {
  const st = FU.formNew();
  FU.formApplyDay(st, D1, [prog(12, 1, R6)], [], [res(12, 1, IN_ORDER)]);
  const later = '20280101'; // 721 日後
  const gap = formDayNum(later) - d1;
  FU.formApplyDay(st, later, [prog(3, 1, R6)], [], [res(3, 1, IN_ORDER)]);
  const a = st.r[4001];
  near(a[L], 1 + Math.pow(0.5, gap / F.HL_LONG), '長い方の出走');
  near(a[S], 1 + Math.pow(0.5, gap / F.HL_SHORT), '短い方の出走');
  near(a[cb(1)], 1 + Math.pow(0.5, gap / F.HL_LONG), 'コース別も長い方');
  assert.strictEqual(a[F.R_LD], formDayNum(later));
  assert.strictEqual(F.HL_LONG, 720);
  assert.strictEqual(F.HL_SHORT, 180);
});
t('節の区切り: 同じ場で 3 日以内は続き・4 日あいたら新しい節・場が変われば新しい節。開催名は見ない', () => {
  const run = (days) => {
    const st = FU.formNew();
    days.forEach(([ymd, sid, title]) =>
      FU.formApplyDay(st, ymd, [prog(sid, 1, R6, { title: title })], [], [res(sid, 1, IN_ORDER)])
    );
    return st.r[4001].slice(SER, SER + 9);
  };
  assert.strictEqual(
    run([
      ['20260110', 12, 'A'],
      ['20260111', 12, 'A'],
    ])[2],
    2,
    '次の日'
  );
  assert.strictEqual(
    run([
      ['20260110', 12, 'A'],
      ['20260113', 12, 'A'],
    ])[2],
    2,
    '3 日後は続き'
  );
  assert.strictEqual(
    run([
      ['20260110', 12, 'A'],
      ['20260114', 12, 'A'],
    ])[2],
    1,
    '4 日後は新しい節'
  );
  assert.strictEqual(
    run([
      ['20260110', 12, 'A'],
      ['20260111', 5, 'A'],
    ])[2],
    1,
    '場が変わった'
  );
  assert.strictEqual(
    run([
      ['20260110', 12, 'A'],
      ['20260111', 5, 'A'],
    ])[0],
    5
  );
  // 取得元で開催名の全角・半角が違っても、同じ節
  assert.strictEqual(
    run([
      ['20260110', 12, 'にっぽん未来プロジェクト競走in住之江'],
      ['20260111', 12, 'にっぽん未来プロジェクト競走ｉｎ住之江'],
    ])[2],
    2
  );
  assert.strictEqual(
    run([
      ['20260110', 12, 'A'],
      ['20260111', 12, 'A'],
    ])[8],
    2,
    '1 着の数'
  );
});

console.log('[モーター]');
t('モーター: 場 × モーター番号ごと。番号が無い・200 以上は数えない', () => {
  const st = FU.formNew();
  FU.formApplyDay(
    st,
    D1,
    [prog(12, 1, R6, { motors: [11, 12, null, 250, 15, 16] })],
    [prev(12, 1, EX6)],
    [res(12, 1, IN_ORDER)]
  );
  assert.deepStrictEqual(Object.keys(st.m[12].t).sort(), ['11', '12', '15', '16']);
  const m = st.m[12].t[11];
  assert.strictEqual(m.length, F.M_LEN);
  assert.strictEqual(m[0], d1);
  assert.strictEqual(m[1], 1);
  assert.strictEqual(m[3], 1, '2 連対');
  near(m[4], 6.7 - 6.75, '展示差', 1e-9);
  assert.strictEqual(m[5], 1);
  assert.strictEqual(m[6], 1);
  assert.strictEqual(st.m[12].t[15][3], 0);
});
t('モーターの残差は、選手の強さを足して戻す（強い選手が乗った分を、モーターの手柄にしない）', () => {
  const st = FU.formNew();
  FU.formApplyDay(st, D1, [prog(12, 1, R6)], [], [res(12, 1, IN_ORDER)]);
  const jr = st.r[4001][F.R_JR];
  assert.ok(jr > 0);
  near(st.m[12].t[11][2], 1 - F.EXPFIN[0] + 0.9 * jr, 'モーターの残差の和');
});
t(
  'モーターの入れ替え: 2 連率 0 の艇が半分以上（12 艇以上）で、前の入れ替えから 60 日 → その場のモーターの集計を消す',
  () => {
    const zero = [0, 0, 0, 0, 0, 0],
      some = [0, 0, 35, 35, 35, 35];
    const base = () => {
      const st = FU.formNew();
      FU.formApplyDay(
        st,
        '20260101',
        [prog(12, 1, R6), prog(5, 1, R6)],
        [],
        [res(12, 1, IN_ORDER), res(5, 1, IN_ORDER)]
      );
      return st;
    };
    // 12 艇とも 0 → 消える（その日の結果から積み直す）。ほかの場は残る
    let st = base();
    FU.formApplyDay(
      st,
      '20260401',
      [prog(12, 1, R6, { m2: zero }), prog(12, 2, R6, { m2: zero })],
      [],
      [res(12, 1, IN_ORDER)]
    );
    assert.strictEqual(st.m[12].e, formDayNum('20260401'));
    assert.strictEqual(st.m[12].t[11][1], 1, '入れ替えた日の 1 走だけ');
    assert.strictEqual(st.m[5].t[11][1], 1);
    assert.strictEqual(st.m[5].e, -999);
    // 0 の艇が半分未満 → 消えない
    st = base();
    FU.formApplyDay(
      st,
      '20260401',
      [prog(12, 1, R6, { m2: some }), prog(12, 2, R6, { m2: some })],
      [],
      [res(12, 1, IN_ORDER)]
    );
    assert.ok(st.m[12].t[11][1] > 1);
    // 12 艇に満たない → 消えない
    st = base();
    FU.formApplyDay(st, '20260401', [prog(12, 1, R6, { m2: zero })], [], [res(12, 1, IN_ORDER)]);
    assert.ok(st.m[12].t[11][1] > 1);
    // 前の入れ替えから 60 日たっていない → 消えない（入れ替えの直後は、何日か 0 が続く）
    st = base();
    FU.formApplyDay(
      st,
      '20260401',
      [prog(12, 1, R6, { m2: zero }), prog(12, 2, R6, { m2: zero })],
      [],
      [res(12, 1, IN_ORDER)]
    );
    FU.formApplyDay(
      st,
      '20260402',
      [prog(12, 1, R6, { m2: zero }), prog(12, 2, R6, { m2: zero })],
      [],
      [res(12, 1, IN_ORDER)]
    );
    assert.strictEqual(st.m[12].e, formDayNum('20260401'));
    assert.strictEqual(st.m[12].t[11][1] > 1, true, '2 日目に消していない');
  }
);

console.log('[評価（選手 + コースの組 + モーター）]');
t('勝った艇は上がり、負けた艇は下がる。配った合計は 0（選手・組・モーターそれぞれ）', () => {
  const st = FU.formNew();
  FU.formApplyDay(st, D1, [prog(12, 1, R6)], [], [res(12, 1, [6, 5, 4, 3, 2, 1])]); // 6 号艇が 1 着
  const jr = R6.map((r) => st.r[r][F.R_JR]);
  assert.ok(jr[5] > 0 && jr[0] < 0, jr.join(' '));
  assert.ok(jr[5] > jr[4] && jr[4] > jr[1], '外から勝った艇ほど大きく上がる');
  near(
    jr.reduce((a, v) => a + v, 0),
    0,
    '選手の合計',
    1e-12
  );
  let jd = 0,
    jm = 0;
  R6.forEach((r, i) => {
    jd += st.r[r][F.R_JD] + st.r[r][F.R_JD + 1] + st.r[r][F.R_JD + 2];
    jm += st.m[12].t[11 + i][8];
    // コースの組: 1 コース = 内 / 2〜4 = 中 / 5・6 = 外。走った組だけが動く
    const g = F.CG[i];
    [0, 1, 2].forEach((k) => assert.strictEqual(st.r[r][F.R_JD + k] !== 0, k === g, '組 ' + k + ' / 艇 ' + (i + 1)));
  });
  near(jd, 0, '組の合計', 1e-12);
  near(jm, 0, 'モーターの合計', 1e-12);
  // 速さ: 選手 0.03・組 0.012・モーター 0.02
  near(st.r[5006][F.R_JD + 2] / jr[5], F.KD / F.KJ, '組 / 選手');
  near(st.m[12].t[16][8] / jr[5], F.KM / F.KJ, 'モーター / 選手');
});
t('評価の動かし方: 着順の順に 1 艇ずつ選んでいく形の勾配（1 着・2 着・3 着以降で、コースの定数が違う）', () => {
  // 全員が初めて（評価 0）のレース。着順 = 艇番の逆（6 号艇が 1 着）。別の書き方で計算して比べる
  const st = FU.formNew();
  FU.formApplyDay(st, D1, [prog(12, 1, R6)], [], [res(12, 1, [6, 5, 4, 3, 2, 1])]);
  const order = [5, 4, 3, 2, 1, 0]; // 着順の順の、コース（0 始まり）
  const g = new Array(6).fill(0);
  for (let sg = 0; sg < 5; sg++) {
    const gam = sg === 0 ? F.G1 : sg === 1 ? F.G2 : F.G3;
    const rest = order.slice(sg);
    const u = rest.map((cc) => Math.exp(gam[cc]));
    const sum = u.reduce((a, v) => a + v, 0);
    rest.forEach((cc, k) => (g[cc] -= u[k] / sum));
    g[order[sg]] += 1;
  }
  R6.forEach((rid, cc) => near(st.r[rid][F.R_JR], F.KJ * g[cc], (cc + 1) + ' 号艇', 1e-12));
  // 定数は 3 つとも違う（1 着は 1 コースが強く、2 着・3 着はそれほどでもない）
  assert.ok(F.G1[0] - F.G1[5] > F.G2[0] - F.G2[5] && F.G2[0] - F.G2[5] > F.G3[0] - F.G3[5], '1 コースと 6 コースの差');
  assert.deepStrictEqual(Array.from(F.CG), [0, 1, 1, 1, 2, 2], 'コースの組（内・中・外）');
});
t('場の値・モーターの展示の数も、足す時に薄める', () => {
  const st = FU.formNew();
  FU.formApplyDay(st, D1, [prog(12, 1, R6)], [prev(12, 1, EX6)], [res(12, 1, IN_ORDER)]);
  const m0 = st.m[12].t[11].slice();
  assert.strictEqual(m0[5], 1, '展示の数');
  const later = '20260311'; // 60 日後
  const gap = formDayNum(later) - d1;
  assert.strictEqual(gap, 60);
  FU.formApplyDay(st, later, [prog(12, 1, R6)], [prev(12, 1, EX6)], [res(12, 1, IN_ORDER)]);
  const fm = Math.pow(0.5, gap / F.HL_MOTOR);
  const m = st.m[12].t[11];
  near(m[1], 1 + fm, 'モーターの出走', 1e-12);
  near(m[5], 1 + fm, 'モーターの展示の数', 1e-12);
  near(m[4], m0[4] * (1 + fm), 'モーターの展示差の和', 1e-12);
  near(m[6], 1 + Math.pow(0.5, gap / F.HL_MOTOR_S), 'モーターの直近の出走', 1e-12);
  const fv = Math.pow(0.5, gap / F.HL_VENUE);
  near(st.vc[12][1], 1 + fv, '場の 1 コースの出走', 1e-12);
  near(st.vc[12][2], 1 + fv, '場の 1 コースの 1 着', 1e-12);
  assert.strictEqual(F.HL_MOTOR, 60); assert.strictEqual(F.HL_MOTOR_S, 20); assert.strictEqual(F.HL_VENUE, 365);
});
t('着順の付いた艇が 3 艇に満たないレースでは、評価を動かさない', () => {
  const st = FU.formNew();
  FU.formApplyDay(st, D1, [prog(12, 1, R6)], [], [res(12, 1, [1, 2, 9, 10, 14, 13])]);
  R6.forEach((r) => assert.strictEqual(st.r[r][F.R_JR], 0));
  assert.strictEqual(st.r[4001][S], 1, '出走は数える');
});

console.log('[場のコース別]');
t('6 艇が出走して進入が 1〜6 そろい、5 艇以上に着順が付いたレースだけ', () => {
  const st = FU.formNew();
  FU.formApplyDay(
    st,
    D1,
    [prog(12, 1, R6), prog(12, 2, R6), prog(12, 3, R6)],
    [],
    [
      res(12, 1, [2, 1, 3, 4, 5, 6], { courses: [2, 1, 3, 4, 5, 6] }), // 2 号艇が 2 コースから… ではなく、1 号艇が 2 コース・2 号艇が 1 コース
      res(12, 2, [1, 2, 9, 10, 3, 4]), // 着順 4 艇 → 数えない
      res(12, 3, [1, 2, 3, 4, 5, 16]), // 欠場 → 5 艇 → 数えない
    ]
  );
  const vc = st.vc[12];
  assert.strictEqual(vc.length, 25);
  assert.strictEqual(vc[0], d1);
  assert.deepStrictEqual(vc.slice(1, 5), [1, 1, 1, 1], '1 コース（2 号艇が 1 着）');
  assert.deepStrictEqual(vc.slice(5, 9), [1, 0, 1, 1], '2 コース（1 号艇が 2 着）');
  assert.deepStrictEqual(vc.slice(9, 13), [1, 0, 0, 1], '3 コース（3 着 = 3 連対だけ。2 連対には数えない）');
  assert.deepStrictEqual(vc.slice(13, 17), [1, 0, 0, 0], '4 コース（4 着）');
  assert.deepStrictEqual(vc.slice(21, 25), [1, 0, 0, 0], '6 コース');
  // 選手のコース別は、実際の進入（結果のコース）で数える
  assert.strictEqual(st.r[4001][cb(2)], 1);
  assert.strictEqual(st.r[4001][cb(1)], 2, '2R・3R は 1 コース');
});

console.log('[着順の付かなかった艇・欠場: 行が無い時（自前の取得）]');
t('結果に行が無い艇: 展示に出ていれば「出走して着順なし」（6 着あつかい・F には数えない）。コースは残りの 1 つ', () => {
  const st = FU.formNew();
  FU.formApplyDay(
    st,
    D1,
    [prog(12, 1, R6)],
    [prev(12, 1, EX6)],
    [res(12, 1, [1, 2, null, 3, 4, 5], { courses: [1, 2, 3, 4, 5, 6] })]
  );
  const a = st.r[4003];
  assert.ok(a, '3 号艇を数えていない');
  assert.strictEqual(a[S], 1);
  near(a[S + 1], 6 - F.EXPFIN[2], '6 着あつかい・3 コース');
  assert.strictEqual(a[S + 4], 0, 'F には数えない');
  assert.strictEqual(a[S + 3], 0, 'ST は無い');
  assert.deepStrictEqual(a.slice(cb(3), cb(3) + 7), [1, 0, 0, 0, 0, 0, 6]);
  assert.ok(st.vc[12], '6 艇そろったレースとして、場のコース別に入る');
  assert.strictEqual(FU.FORM_DNF, 9);
  // 上流の行（着順コード 9・コースと ST あり）と、コース別の数は同じ
  const up = FU.formNew();
  FU.formApplyDay(up, D1, [prog(12, 1, R6)], [prev(12, 1, EX6)], [res(12, 1, [1, 2, 9, 3, 4, 5])]);
  assert.deepStrictEqual(up.r[4003].slice(cb(3), cb(3) + 4), a.slice(cb(3), cb(3) + 4));
  assert.deepStrictEqual(clone(up.vc), clone(st.vc));
  near(up.r[4001][F.R_JR], st.r[4001][F.R_JR], '評価も同じ', 1e-15);
});
t('結果に行が無く、展示にも出ていない艇（ほかの 4 艇以上は出ている）= 欠場 → 数えない。5 艇は結果のコース', () => {
  const st = FU.formNew();
  FU.formApplyDay(
    st,
    D1,
    [prog(12, 1, R6)],
    [prev(12, 1, [6.7, null, 6.74, 6.76, 6.78, 6.8])],
    [res(12, 1, [1, null, 2, 3, 4, 5], { courses: [1, null, 2, 3, 4, 5] })]
  );
  assert.strictEqual(st.r[4002], undefined);
  assert.strictEqual(st.r[4003][cb(2)], 1, '3 号艇は 2 コース（結果のコース）');
  assert.strictEqual(st.r[5006][cb(5)], 1);
  assert.strictEqual(st.vc[12], undefined, '5 艇のレースは、場のコース別に入れない');
});
t('展示の値が無いレース（4 艇未満）で行が無い艇は、どちらか分からないので数えない', () => {
  const st = FU.formNew();
  FU.formApplyDay(
    st,
    D1,
    [prog(12, 1, R6)],
    [prev(12, 1, [6.7, 6.72, 6.74, null, null, null])],
    [res(12, 1, [1, 2, null, 3, 4, 5])]
  );
  assert.strictEqual(st.r[4003], undefined);
  const none = FU.formNew();
  FU.formApplyDay(none, D1, [prog(12, 1, R6)], [], [res(12, 1, [1, 2, null, 3, 4, 5])]);
  assert.strictEqual(none.r[4003], undefined);
  assert.strictEqual(none.r[4001][S], 1);
});
t('2 艇以上の行が無い時は、予想の時に分かるコース（展示の進入。無ければ枠）にする', () => {
  // 展示の進入は 2 号艇と 3 号艇が入れ替わり。結果では 1・4 号艇の行が無い（着順なし）
  const entry = [1, 3, 2, 4, 5, 6];
  const st = FU.formNew();
  FU.formApplyDay(
    st,
    D1,
    [prog(12, 1, R6)],
    [prev(12, 1, EX6, { entry: entry })],
    [res(12, 1, [null, 1, 2, null, 3, 4], { courses: [null, 3, 2, null, 5, 6] })]
  );
  assert.strictEqual(st.r[4002][cb(3)], 1, '2 号艇は展示の進入 3');
  assert.strictEqual(st.r[4003][cb(2)], 1);
  assert.strictEqual(st.r[4001][cb(1)], 1, '着順なしの 1 号艇');
  near(st.r[4001][S + 1], 6 - F.EXPFIN[0]);
  assert.strictEqual(st.r[4004][cb(4)], 1);
  assert.strictEqual(st.vc[12], undefined, 'コースが結果からそろわないレースは、場のコース別に入れない');
  // 展示の進入もそろっていなければ枠
  const st2 = FU.formNew();
  FU.formApplyDay(
    st2,
    D1,
    [prog(12, 1, R6)],
    [prev(12, 1, EX6, { entry: [1, 1, 2, 4, 5, 6] })],
    [res(12, 1, [null, 1, 2, null, 3, 4], { courses: [null, 3, 2, null, 5, 6] })]
  );
  assert.strictEqual(st2.r[4002][cb(2)], 1);
});

console.log('[実データ: 上流の行と、自前の取得の行で、同じ集計になる]');
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'form_day_20261129.json'), 'utf8'));
t('フィクスチャの前提: 開催名は全角・半角が違う / 自前の結果には、着順の付かなかった艇・欠場の艇の行が無い', () => {
  assert.strictEqual(FX.upstream.programs.length, 24);
  assert.strictEqual(FX.repo.programs.length, 24);
  assert.ok(
    FX.upstream.programs.every((p, i) => p.race_title !== FX.repo.programs[i].race_title),
    '開催名が同じ'
  );
  const codes = (rows) =>
    rows.reduce(
      (n, r) => n + r.boats.filter((b) => !(b.racer_place_number >= 1 && b.racer_place_number <= 6)).length,
      0
    );
  const boats = (rows) => rows.reduce((n, r) => n + r.boats.length, 0);
  assert.strictEqual(codes(FX.upstream.results), 6, '上流: コード 7・9・14・10・7・16');
  assert.strictEqual(boats(FX.upstream.results), 144);
  assert.strictEqual(codes(FX.repo.results), 0);
  assert.strictEqual(boats(FX.repo.results), 138);
});
t('どちらから作っても同じ（違いは、F の数・着順なしの艇の ST・2 艇が着順なしのレースのコースだけ）', () => {
  const up = FU.formNew(),
    own = FU.formNew();
  const nu = FU.formApplyDay(up, FX.ymd, FX.upstream.programs, FX.upstream.previews, FX.upstream.results);
  const no = FU.formApplyDay(own, FX.ymd, FX.repo.programs, FX.upstream.previews, FX.repo.results);
  assert.strictEqual(nu, 24);
  assert.strictEqual(no, 24);
  assert.deepStrictEqual(
    Object.keys(own.r).sort(),
    Object.keys(up.r).sort(),
    '数えた選手が違う（欠場の 1 艇は、どちらも数えない）'
  );
  // 着順なしの艇が出たレース: 丸亀 2R（3・5 号艇）・3R（5 号艇が F）、宮島 4R（5・6 号艇）
  const touched = new Set();
  [
    [15, 2],
    [15, 3],
    [17, 4],
  ].forEach(([sid, rno]) => {
    FX.upstream.programs
      .find((p) => p.race_stadium_number === sid && p.race_number === rno)
      .boats.forEach((b) => touched.add(String(b.racer_number)));
  });
  let same = 0;
  for (const rid in up.r) {
    if (touched.has(rid)) continue;
    assert.deepStrictEqual(own.r[rid], up.r[rid], '選手 ' + rid);
    same++;
  }
  assert.ok(same > 60, 'そのまま一致する選手 ' + same);
  // 出走と着順の数え方は、着順なしの艇でも同じ（全体の出走・残差）。1 艇だけ行が無いレース（丸亀 3R）は、コースも同じ
  const r3 = FX.upstream.programs.find((p) => p.race_stadium_number === 15 && p.race_number === 3).boats;
  const f5 = String(r3[4].racer_number);
  assert.strictEqual(up.r[f5][S + 4], 1, '上流: F');
  assert.strictEqual(own.r[f5][S + 4], 0, '自前: F かどうかは分からない');
  assert.strictEqual(own.r[f5][S], up.r[f5][S]);
  near(own.r[f5][S + 1], up.r[f5][S + 1], '残差', 1e-12);
  r3.forEach((b) => {
    const rid = String(b.racer_number);
    for (let c = 1; c <= 6; c++)
      assert.deepStrictEqual(
        own.r[rid].slice(cb(c), cb(c) + 4),
        up.r[rid].slice(cb(c), cb(c) + 4),
        '丸亀 3R 選手 ' + rid + ' コース ' + c
      );
  });
  // 場のコース別: 2 艇が着順なしのレース（丸亀 2R・宮島 4R）は、自前では数えない（上流は 4 艇に着順 = どちらも 5 艇に満たず数えない）
  assert.deepStrictEqual(clone(own.vc), clone(up.vc));
  // モーターは、選手と同じだけ一致する
  assert.deepStrictEqual(Object.keys(own.m).sort(), Object.keys(up.m).sort());
});

console.log('[その日の結果を、その日の予想に混ぜない: 足す前の値 (p)]');
const DAYS = [
  [
    '20260110',
    [prog(12, 1, R6), prog(12, 2, [4011, 4012, 4013, 4014, 4015, 4016])],
    [prev(12, 1, EX6), prev(12, 2, EX6)],
    [res(12, 1, IN_ORDER), res(12, 2, [3, 1, 2, 6, 5, 4])],
  ],
  [
    '20260111',
    [prog(12, 1, R6), prog(5, 1, [4011, 4012, 4013, 4014, 4015, 7777])],
    [prev(12, 1, EX6), prev(5, 1, EX6)],
    [res(12, 1, [2, 1, 4, 3, 6, 5]), res(5, 1, IN_ORDER)],
  ],
];
const plainAfter = (n) => {
  const st = FU.formNew();
  DAYS.slice(0, n).forEach((d) => FU.formApplyDay(st, d[0], d[1], d[2], d[3]));
  return st;
};
const strip = (st) => {
  const c = clone(st);
  delete c.p;
  delete c.cov;
  return c;
};
t('formApplyDayOpen: 集計は formApplyDay と同じ。p に、その日に動いた分の「足す前の値」が入る', () => {
  const st = FU.formNew();
  DAYS.forEach((d) => assert.strictEqual(FU.formApplyDayOpen(st, d[0], d[1], d[2], d[3]), 2));
  assert.deepStrictEqual(strip(st), strip(plainAfter(2)));
  const before = plainAfter(1);
  assert.strictEqual(st.p.asof, '20260110');
  assert.strictEqual(st.p.day, formDayNum('20260110'));
  // 2 日目に走った 12 人: 前の値。7777 は 2 日目が初めて → null
  assert.deepStrictEqual(
    Object.keys(st.p.r).sort(),
    R6.concat([4011, 4012, 4013, 4014, 4015, 7777]).map(String).sort()
  );
  assert.strictEqual(st.p.r[7777], null);
  assert.deepStrictEqual(st.p.r[4001], before.r[4001]);
  assert.strictEqual(st.p.r[4016], undefined, '2 日目に走っていない選手は控えない');
  // 場: 住之江 (12) は前の値、多摩川 (5) は 2 日目が初めて → null
  assert.deepStrictEqual(clone(st.p.m[12]), clone(before.m[12]));
  assert.strictEqual(st.p.m[5], null);
  assert.deepStrictEqual(st.p.vc[12], before.vc[12]);
  assert.strictEqual(st.p.vc[5], null);
  // 同じ日は 2 回足せない
  assert.strictEqual(FU.formApplyDayOpen(st, DAYS[1][0], DAYS[1][1], DAYS[1][2], DAYS[1][3]), -1);
});
t('番組表にあっても、その日に結果の無かった選手・場は p に入れない', () => {
  const st = plainAfter(1);
  FU.formApplyDayOpen(st, '20260111', DAYS[1][1], DAYS[1][2], [DAYS[1][3][0]]); // 多摩川 1R の結果がまだ無い
  assert.deepStrictEqual(Object.keys(st.p.r).sort(), R6.map(String).sort());
  assert.deepStrictEqual(Object.keys(st.p.m), ['12']);
  assert.deepStrictEqual(Object.keys(st.p.vc), ['12']);
});
t('formRevertDay: 足す前に戻る（選手・モーター・場・日付）。p が無ければ何もしない', () => {
  const st = FU.formNew();
  DAYS.forEach((d) => FU.formApplyDayOpen(st, d[0], d[1], d[2], d[3]));
  st.cov = { np: 2, res: 2, ex: 2 };
  assert.strictEqual(FU.formRevertDay(st), true);
  assert.deepStrictEqual(clone(st), strip(plainAfter(1)), '1 日目だけ足した集計と同じ（p・cov は無い）');
  assert.strictEqual(st.r[7777], undefined, '2 日目が初めての選手は消える');
  assert.strictEqual(st.m[5], undefined);
  assert.strictEqual(FU.formRevertDay(st), false, '2 回は戻せない');
  assert.deepStrictEqual(clone(st), strip(plainAfter(1)));
});
t('足し直し: 途中までの結果で足す → 戻す → 全部の結果で足す = 最初から全部で足したのと同じ', () => {
  const st = plainAfter(1);
  FU.formApplyDayOpen(st, '20260111', DAYS[1][1], DAYS[1][2], [DAYS[1][3][0]]);
  assert.notDeepStrictEqual(strip(st), strip(plainAfter(2)));
  FU.formRevertDay(st);
  FU.formApplyDayOpen(st, '20260111', DAYS[1][1], DAYS[1][2], DAYS[1][3]);
  const direct = plainAfter(1);
  FU.formApplyDayOpen(direct, '20260111', DAYS[1][1], DAYS[1][2], DAYS[1][3]);
  assert.deepStrictEqual(clone(st), clone(direct));
  assert.deepStrictEqual(strip(st), strip(plainAfter(2)));
});
t('次の日を足すと、前の日の p は捨てる（formApplyDay でも）', () => {
  const st = FU.formNew();
  FU.formApplyDayOpen(st, DAYS[0][0], DAYS[0][1], DAYS[0][2], DAYS[0][3]);
  st.cov = { np: 2, res: 2, ex: 2 };
  assert.strictEqual(st.p.asof, null, '最初の日の前は、何も無い');
  FU.formApplyDay(st, DAYS[1][0], DAYS[1][1], DAYS[1][2], DAYS[1][3]);
  assert.strictEqual(st.p, undefined);
  assert.strictEqual(st.cov, undefined);
});

console.log('[formAsOf: その日の予想に使える集計を選ぶ]');
t('最後に足した日より後 → そのまま / 最後に足した日 → 前の値 / それより前・p が無い → 使えない', () => {
  const st = FU.formNew();
  DAYS.forEach((d) => FU.formApplyDayOpen(st, d[0], d[1], d[2], d[3]));
  const d2 = formDayNum('20260111');
  assert.strictEqual(formAsOf(st, d2 + 1), st);
  assert.strictEqual(formAsOf(st, d2 + 30), st);
  const v = formAsOf(st, d2);
  assert.notStrictEqual(v, st);
  const want = strip(plainAfter(1));
  assert.deepStrictEqual(
    clone({ v: v.v, asof: v.asof, day: v.day, r: v.r, m: v.m, vc: v.vc }),
    want,
    '前の日だけ足した集計と同じ'
  );
  assert.strictEqual(v.r[7777], undefined);
  assert.strictEqual(formAsOf(st, d2), v, '同じ集計には、同じ写しを返す');
  assert.strictEqual(formAsOf(st, d2 - 1), null, '前の日のレースには、前の値も使えない（その日の結果が入っている）');
  assert.strictEqual(formAsOf(plainAfter(2), d2), null, 'p が無い');
  assert.strictEqual(formAsOf(null, d2), null);
  assert.strictEqual(formAsOf({}, d2), null);
  assert.strictEqual(formAsOf({ r: {}, day: null }, d2), null);
  // 最初の日（前の値の日付が無い）は、その日のレースに使えない
  const first = FU.formNew();
  FU.formApplyDayOpen(first, DAYS[0][0], DAYS[0][1], DAYS[0][2], DAYS[0][3]);
  assert.strictEqual(formAsOf(first, formDayNum(DAYS[0][0])), null);
  assert.strictEqual(formAsOf(first, formDayNum(DAYS[0][0]) + 1), first);
});
t('足し直したら、写しも作り直す（前の写しを使い回さない）', () => {
  const st = plainAfter(1);
  FU.formApplyDayOpen(st, '20260111', DAYS[1][1], DAYS[1][2], [DAYS[1][3][0]]);
  const d2 = formDayNum('20260111');
  const v1 = formAsOf(st, d2);
  FU.formRevertDay(st);
  FU.formApplyDayOpen(st, '20260111', DAYS[1][1], DAYS[1][2], DAYS[1][3]);
  const v2 = formAsOf(st, d2);
  assert.notStrictEqual(v2, v1);
  // 作り直した写しは、前の日だけ足した集計と同じ（途中で足した時に動いていなかった選手も、前の値に戻っている）
  assert.deepStrictEqual(
    clone({ v: v2.v, asof: v2.asof, day: v2.day, r: v2.r, m: v2.m, vc: v2.vc }),
    strip(plainAfter(1))
  );
});
t('その日の予想に使う値は、その日の結果で変わらない（選手・モーター・場の値）', () => {
  const st = FU.formNew();
  DAYS.forEach((d) => FU.formApplyDayOpen(st, d[0], d[1], d[2], d[3]));
  const d2 = formDayNum('20260111');
  const before = plainAfter(1);
  const v = formAsOf(st, d2);
  assert.deepStrictEqual(formRacerView(v, 4001, 1, 12, d2), formRacerView(before, 4001, 1, 12, d2));
  assert.deepStrictEqual(formMotorView(v, 12, 11, d2), formMotorView(before, 12, 11, d2));
  assert.deepStrictEqual(formVenueView(v, 12, 1, d2), formVenueView(before, 12, 1, d2));
  // 次の日のレースには、その日の結果が入った値
  assert.notDeepStrictEqual(
    formRacerView(formAsOf(st, d2 + 1), 4001, 1, 12, d2 + 1),
    formRacerView(before, 4001, 1, 12, d2 + 1)
  );
});

console.log('[読む側]');
t('集計に無い選手・モーター・場: 縮める先の値（選手とモーターは「無い」と分かる）', () => {
  const st = FU.formNew();
  const v = formRacerView(st, 9999, 3, 12, d1);
  assert.strictEqual(v.has, false);
  assert.strictEqual(v.cWin, 0.12);
  assert.strictEqual(v.cTop2, 0.33);
  assert.strictEqual(v.cTop3, 0.5);
  assert.strictEqual(v.jr, 0);
  assert.strictEqual(v.serN, 0);
  assert.ok(Number.isNaN(v.cSt) && Number.isNaN(v.sSt) && Number.isNaN(v.serSt) && Number.isNaN(v.serEx));
  assert.strictEqual(formMotorView(st, 12, 11, d1), null);
  assert.deepStrictEqual(formVenueView(st, 12, 1, d1), { win: 0.55, top2: 0.72, top3: 0.81 });
  assert.deepStrictEqual(formVenueView(st, 12, 6, d1), { win: 0.02, top2: 0.085, top3: 0.225 });
  // コースが 1〜6 でなければ 1 コースの扱い
  assert.strictEqual(formRacerView(st, 9999, 0, 12, d1).cWin, 0.42);
});
t('選手の値: コース別は仮の 12 走ぶん全体の率に寄せる。読む日まで薄める', () => {
  const st = FU.formNew();
  // 1 コースで 3 走 3 勝（1 日 1 走）
  ['20260110', '20260111', '20260112'].forEach((ymd) =>
    FU.formApplyDay(st, ymd, [prog(12, 1, R6)], [prev(12, 1, EX6)], [res(12, 1, IN_ORDER)])
  );
  const d = formDayNum('20260113');
  const v = formRacerView(st, 4001, 1, 12, d);
  assert.strictEqual(v.has, true);
  const f = (k) => Math.pow(0.5, k / 720);
  const n = f(3) + f(2) + f(1); // 読む日 (1/13) から見た 3 走
  near(v.cN, n, 'コース別の出走', 1e-9);
  near(v.cWin, (n + 12 * 0.42) / (n + 12), '1 着率', 1e-9);
  near(v.cTop3, (n + 12 * 0.71) / (n + 12), '3 連対率', 1e-9);
  near(v.cFin, (n * 1 + 12 * F.EXPFIN[0]) / (n + 12) - F.EXPFIN[0], '着順（コースの平均との差）', 1e-9);
  near(v.cSt, 0.15, 'ST の数（薄めた後）が 2 より多い → 平均', 1e-9);
  // 2 コースは走っていない → 縮める先の値
  near(formRacerView(st, 4001, 2, 12, d).cWin, 0.14, '', 1e-12);
  // 全体: 残差の和 / (出走 + 8)
  const g = (k) => Math.pow(0.5, k / 180);
  const sn = g(3) + g(2) + g(1);
  near(v.sN, sn, '', 1e-9);
  near(v.sRes, (sn * (1 - F.EXPFIN[0])) / (sn + 8), '', 1e-9);
  near(v.lRes, (n * (1 - F.EXPFIN[0])) / (n + 8), '', 1e-9);
  assert.ok(Number.isNaN(v.sSt), 'ST の数（薄めた後）が 3 以下');
  // 今節（同じ場・3 日以内）: 3 走・1 着 3 回・展示差の平均
  assert.strictEqual(v.serN, 3);
  assert.strictEqual(v.serWin, 3);
  near(v.serRes, (3 * (1 - F.EXPFIN[0])) / 4, '', 1e-9);
  near(v.serSt, 0.15, '', 1e-9);
  near(v.serEx, 6.7 - 6.75, '', 1e-9);
  // 別の場・4 日あいた後は、今節の値を出さない
  assert.strictEqual(formRacerView(st, 4001, 1, 5, d).serN, 0);
  assert.strictEqual(formRacerView(st, 4001, 1, 12, formDayNum('20260115')).serN, 3, '3 日後');
  assert.strictEqual(formRacerView(st, 4001, 1, 12, formDayNum('20260116')).serN, 0, '4 日後');
  // ずっと後に読むと、出走は薄まり、率は縮める先に寄る
  const far = formRacerView(st, 4001, 1, 12, d + 720);
  near(far.cN, n / 2, '', 1e-9);
  assert.ok(far.cWin < v.cWin && far.cWin > 0.42);
});
t('モーターの値・場の値', () => {
  const st = FU.formNew();
  FU.formApplyDay(st, D1, [prog(12, 1, R6)], [prev(12, 1, EX6)], [res(12, 1, IN_ORDER)]);
  const m = st.m[12].t[11];
  const v = formMotorView(st, 12, 11, d1 + 60);
  near(v.n, 0.5, '60 日で半分', 1e-12);
  near(v.res, (m[2] * 0.5) / (0.5 + 6), '', 1e-12);
  near(v.top2, (0.5 + 6 * 0.33) / (0.5 + 6), '', 1e-12);
  near(v.ex, ((6.7 - 6.75) * 0.5) / (0.5 + 4), '', 1e-9);
  near(v.n30, Math.pow(0.5, 3), '直近は 20 日で半分', 1e-12);
  assert.strictEqual(v.jm, m[8]);
  assert.strictEqual(formMotorView(st, 12, 99, d1), null);
  assert.strictEqual(formMotorView(st, 5, 11, d1), null);
  const vv = formVenueView(st, 12, 1, d1 + 365);
  near(vv.win, (0.5 + 50 * 0.55) / (0.5 + 50), '365 日で半分・仮の 50 走', 1e-12);
  near(formVenueView(st, 12, 2, d1).win, (0 + 50 * 0.145) / (1 + 50), '', 1e-12);
});
t('読む側: 欄を取り違えない（手で作った配列。評価の上乗せ・ST・F・モーターの直近・場の 2 連対と 3 連対）', () => {
  const st = FU.formNew();
  const a = new Array(F.R_LEN).fill(0);
  a[F.R_LD] = d1;
  a[F.R_JR] = 0.4;
  a[F.R_JD] = 0.1; a[F.R_JD + 1] = 0.2; a[F.R_JD + 2] = 0.3;
  // 全体: 短い方 30 走・F 1 本、長い方 100 走・F 4 本
  a[S] = 30; a[S + 4] = 1;
  a[L] = 100; a[L + 4] = 4;
  // 1 コース: 10 走・ST は 5 走ぶんの和 1.5（ST の無い走りが 5 つ）
  a[cb(1)] = 10; a[cb(1) + 4] = 1.5; a[cb(1) + 5] = 5;
  st.r[7001] = a;
  st.day = d1; st.asof = D1;
  const v = (course) => formRacerView(st, 7001, course, 12, d1);
  assert.deepStrictEqual([1, 2, 3, 4, 5, 6].map((c) => v(c).jd), [0.1, 0.2, 0.2, 0.2, 0.3, 0.3], '評価の上乗せは、コースの組（内・中・外）で引く');
  assert.strictEqual(v(1).jr, 0.4);
  near(v(1).cSt, 0.3, 'コース別の ST = ST の和 ÷ ST の数（出走の数ではない）', 1e-12);
  near(v(1).sF, 1 / (30 + 20), '最近の F', 1e-12);
  near(v(1).lF, 4 / (100 + 20), '長い方の F', 1e-12);
  // モーター: [最後に触った日, 出走, 残差の和, 2 連対, 展示差の和, 展示の数, 出走（直近）, 残差の和（直近）, 評価]
  st.m[12] = { e: -999, t: { 33: [d1, 10, 2.0, 3, 0.1, 5, 4, -1.2, 0.05] } };
  const mv = formMotorView(st, 12, 33, d1);
  near(mv.res, 2.0 / (10 + 6), 'モーターの残差（長い方）', 1e-12);
  near(mv.res30, -1.2 / (4 + 4), 'モーターの残差（直近）', 1e-12);
  near(mv.top2, (3 + 6 * 0.33) / (10 + 6), 'モーターの 2 連対', 1e-12);
  near(mv.ex, 0.1 / (5 + 4), 'モーターの展示差', 1e-12);
  assert.strictEqual(mv.n30, 4); assert.strictEqual(mv.jm, 0.05);
  // 作っただけで 1 度も走っていないモーター（最後に触った日が −1）は、値なし
  st.m[12].t[34] = [-1, 0, 0, 0, 0, 0, 0, 0, 0.3];
  assert.strictEqual(formMotorView(st, 12, 34, d1), null, '触った日の無いモーターは値なし');
  // 場: 1 コース 100 走・1 着 50・2 連対 70・3 連対 80
  const vc = [d1];
  for (let k = 0; k < 24; k++) vc.push(0);
  vc[1] = 100; vc[2] = 50; vc[3] = 70; vc[4] = 80;
  // 2 コース: 100 走・1 着 10・2 連対 30・3 連対 55
  vc[5] = 100; vc[6] = 10; vc[7] = 30; vc[8] = 55;
  st.vc[12] = vc;
  const vv = formVenueView(st, 12, 1, d1);
  near(vv.win, (50 + 50 * 0.55) / 150, '', 1e-12);
  near(vv.top2, (70 + 50 * 0.72) / 150, '2 連対', 1e-12);
  near(vv.top3, (80 + 50 * 0.81) / 150, '3 連対', 1e-12);
  const v2 = formVenueView(st, 12, 2, d1);
  near(v2.win, (10 + 50 * 0.145) / 150, '2 コースの 1 着', 1e-12);
  near(v2.top2, (30 + 50 * 0.39) / 150, '2 コースの 2 連対', 1e-12);
});
t('読む側は集計を書き換えない', () => {
  const st = FU.formNew();
  DAYS.forEach((d) => FU.formApplyDayOpen(st, d[0], d[1], d[2], d[3]));
  const before = JSON.stringify(st);
  const d = formDayNum('20270101');
  formRacerView(st, 4001, 1, 12, d);
  formMotorView(st, 12, 11, d);
  formVenueView(st, 12, 1, d);
  formAsOf(st, formDayNum('20260111'));
  formAsOf(st, d);
  assert.strictEqual(JSON.stringify(st), before);
});

console.log('[配る形 (formSerialize)]');
t('小数 4 桁に丸める / 1,100 日より前から出ていない選手を落とす / p と cov を含む / 元は書き換えない', () => {
  const st = FU.formNew();
  FU.formApplyDay(st, '20220101', [prog(12, 1, [8001, 8002, 8003, 8004, 8005, 8006])], [], [res(12, 1, IN_ORDER)]);
  DAYS.forEach((d) => FU.formApplyDayOpen(st, d[0], d[1], d[2], d[3]));
  st.cov = { np: 2, res: 2, ex: 2 };
  const before = JSON.stringify(st);
  const out = FU.formSerialize(st);
  assert.strictEqual(JSON.stringify(st), before);
  assert.deepStrictEqual(Object.keys(out), ['v', 'asof', 'day', 'cov', 'r', 'm', 'vc', 'p']);
  assert.strictEqual(out.v, F.VERSION);
  assert.strictEqual(out.asof, '20260111');
  assert.deepStrictEqual(out.cov, { np: 2, res: 2, ex: 2 });
  assert.strictEqual(out.r[8001], undefined, '4 年前に走ったきりの選手');
  assert.ok(out.r[4001]);
  const all = [];
  for (const k in out.r) all.push(...out.r[k]);
  for (const k in out.p.r) if (out.p.r[k]) all.push(...out.p.r[k]);
  for (const s in out.m) for (const k in out.m[s].t) all.push(...out.m[s].t[k]);
  assert.ok(
    all.every((x) => Math.abs(x * 1e4 - Math.round(x * 1e4)) < 1e-6),
    '小数 4 桁を超える値がある'
  );
  assert.ok(
    all.some((x) => x !== Math.round(x)),
    '小数の値が無い'
  );
  assert.strictEqual(out.p.r[7777], null, '無かった選手は null のまま');
  assert.strictEqual(out.p.m[5], null);
  assert.strictEqual(out.p.asof, '20260110');
  // JSON にして読み直しても、読む側の値は（丸めの分を除いて）同じ
  const back = JSON.parse(JSON.stringify(out));
  const d = formDayNum('20260112');
  const a = formRacerView(st, 4001, 1, 12, d),
    b = formRacerView(back, 4001, 1, 12, d);
  for (const k in a) if (typeof a[k] === 'number' && !Number.isNaN(a[k])) near(b[k], a[k], k, 1e-3);
  // p が無ければ、p の欄も無い
  assert.strictEqual(FU.formSerialize(plainAfter(2)).p, undefined);
  assert.strictEqual(FU.formSerialize(plainAfter(2)).cov, undefined);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
