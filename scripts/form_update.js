// 選手・モーター・場の成績の集計 (form) に、1 日ぶんの結果を足す側（2026-12-01）
//
// 読む側・並び・半減期は src/analysis/form_state.js（アプリに載る）。このファイルはアプリには載せない。
// 使うのは: 毎晩の集計 scripts/build_form.mjs / 過去の再現 scripts/fit_l2_weights.mjs / 検査。
//
// 決まり:
//   - その日のレースの予想には、前の日までの結果だけを使う。同じ日は 2 回足さない（asof で守る）。
//   - formApplyDay = 1 日ぶんを足す（過去の再現が使う）。
//   - formApplyDayOpen = 足す前の値を p に控えてから足す（毎晩の集計が使う）。当日ぶんを夜のうちに足しても、その日のレースの
//     予想は p の値で行える（src/analysis/form_state.js の formAsOf）。結果があとから届いたら、formRevertDay で足す前に戻して
//     足し直す（次の日を足すまで）。
//   - 取得元の違いを吸収する: 上流は着順の付かなかった艇にもコード（7〜15）を入れる。自前の取得（Worker・リポジトリ）は
//     その艇を行に入れない → 展示に出ていた艇は「出走して着順なし」とみなす（下の formApplyDay）。

'use strict';

const path = require('path');
require(path.join(__dirname, '..', 'src', 'analysis', 'form_state.js'));
const F = globalThis.FORM;
const formDayNum = globalThis.formDayNum;

function _formNum(v) {
  if (v == null || typeof v === 'boolean') return NaN;
  var n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : NaN;
}

// 着順の付かなかった艇（失格・転覆・F など）の着順コード。行が無くて推定した時に使う（F の数には入れない = 14 ではない）
const FORM_DNF = 9;

function formNew() {
  return { v: F.VERSION, asof: null, day: null, r: {}, m: {}, vc: {} };
}

// boats（配列でもオブジェクトでも）→ { 艇番: 行 }
function _formBoats(row) {
  var out = {};
  var b = row && row.boats;
  if (!b) return out;
  if (Array.isArray(b)) {
    for (var i = 0; i < b.length; i++) {
      var v = b[i];
      if (!v || typeof v !== 'object') continue;
      var n = v.racer_boat_number;
      out[n >= 1 && n <= 6 ? n : i + 1] = v;
    }
  } else {
    for (var k in b) if (b[k] && typeof b[k] === 'object') out[+k] = b[k];
  }
  return out;
}

// 1〜6 がちょうど 1 つずつあるか
function _formFullCourses(cs) {
  var seen = 0;
  for (var i = 0; i < 6; i++) {
    var c = cs[i];
    if (!(c >= 1 && c <= 6) || c !== Math.floor(c)) return false;
    seen |= 1 << c;
  }
  return seen === 126;
}

// 展示タイムの「レースの平均との差」（艇番 → 差。4 艇以上に値がある時だけ。無い艇は NaN）
function formExDiff(previewBoats) {
  var out = {},
    sum = 0,
    n = 0,
    b,
    t;
  for (b = 1; b <= 6; b++) {
    t = _formNum(previewBoats[b] && previewBoats[b].racer_exhibition_time);
    if (t > 5.5 && t < 8.5) {
      out[b] = t;
      sum += t;
      n++;
    } else out[b] = NaN;
  }
  for (b = 1; b <= 6; b++) out[b] = n >= 4 ? out[b] - sum / n : NaN;
  return out;
}

// 予想の時に分かるコース: 展示の進入が 1〜6 そろっていれば展示の進入、無ければ枠（艇番）
function formEntryCourses(previewBoats) {
  var cs = [],
    b;
  for (b = 1; b <= 6; b++) cs.push(_formNum(previewBoats[b] && previewBoats[b].racer_course_number));
  var full = _formFullCourses(cs);
  var out = {};
  for (b = 1; b <= 6; b++) out[b] = full ? cs[b - 1] : b;
  return out;
}

function _formRacer(st, rid) {
  var a = st.r[rid];
  if (!a) {
    a = new Array(F.R_LEN);
    for (var i = 0; i < F.R_LEN; i++) a[i] = 0;
    a[F.R_LD] = -1;
    a[F.R_SER] = -1;
    st.r[rid] = a;
  }
  return a;
}

// 選手の集計を、日 d まで薄める
function _formDecayRacer(a, d) {
  var ld = a[F.R_LD];
  if (ld >= 0 && d > ld) {
    var fl = Math.pow(0.5, (d - ld) / F.HL_LONG),
      fs = Math.pow(0.5, (d - ld) / F.HL_SHORT),
      i;
    for (i = F.R_S; i < F.R_S + 5; i++) a[i] *= fs;
    for (i = F.R_L; i < F.R_SER; i++) a[i] *= fl;
  }
  if (!(ld >= d)) a[F.R_LD] = d;
}

function _formMotor(st, sid, mno, create) {
  var v = st.m[sid];
  if (!v) {
    if (!create) return null;
    v = st.m[sid] = { e: -999, t: {} };
  }
  var a = v.t[mno];
  if (!a && create) {
    a = v.t[mno] = [-1, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  return a || null;
}

// その日の番組表で、その場のモーター 2 連率が 0 の艇が半分以上 = モーターを入れ替えた（新しいモーターは実績が無い）。
//   前の入れ替えから 60 日たっていれば、その場のモーターの集計を消す。
function _formMotorEpochs(st, d, programs) {
  var bySid = {};
  for (var i = 0; i < programs.length; i++) {
    var p = programs[i];
    if (!p) continue;
    var sid = p.race_stadium_number,
      bs = _formBoats(p);
    var e = bySid[sid] || (bySid[sid] = [0, 0]);
    for (var b = 1; b <= 6; b++) {
      var m2 = _formNum(bs[b] && bs[b].racer_assigned_motor_top_2_percent);
      if (Number.isNaN(m2)) continue;
      e[0]++;
      if (m2 === 0) e[1]++;
    }
  }
  for (var s in bySid) {
    var c = bySid[s];
    var cur = st.m[s];
    if (c[0] >= 12 && c[1] / c[0] >= 0.5 && d - (cur ? cur.e : -999) >= 60) st.m[s] = { e: d, t: {} };
  }
}

// 1 レースぶんの結果を足す。race = { sid, full, boats: [{ rid, course(実際), place, st, motor, exd }] }（出走した艇だけ）
function _formApplyRace(st, d, race) {
  var sid = race.sid,
    bs = race.boats,
    i,
    k;
  var racers = [];
  for (i = 0; i < bs.length; i++) {
    var a = _formRacer(st, bs[i].rid);
    _formDecayRacer(a, d);
    racers.push(a);
  }
  // 1) 選手の全体・コース別
  for (i = 0; i < bs.length; i++) {
    var b = bs[i],
      r = racers[i],
      c = b.course - 1;
    var fx = b.place >= 1 && b.place <= 6 ? b.place : 6;
    var res = fx - F.EXPFIN[c];
    var stOk = b.st >= 0 && b.st < 0.6;
    b._fx = fx;
    b._res = res;
    b._stOk = stOk;
    var o = [F.R_S, F.R_L];
    for (k = 0; k < 2; k++) {
      r[o[k]] += 1;
      r[o[k] + 1] += res;
      if (stOk) {
        r[o[k] + 2] += b.st;
        r[o[k] + 3] += 1;
      }
      if (b.place === 14) r[o[k] + 4] += 1;
    }
    var q = F.R_C + c * F.R_CN;
    r[q] += 1;
    if (fx === 1) r[q + 1] += 1;
    if (fx <= 2) r[q + 2] += 1;
    if (fx <= 3) r[q + 3] += 1;
    if (stOk) {
      r[q + 4] += b.st;
      r[q + 5] += 1;
    }
    r[q + 6] += fx;
  }
  // 2) 評価（選手 + コースの組ごとの上乗せ + モーター）: 着順の付いた艇を、着順の順に 1 艇ずつ選んでいく形
  //    （Plackett–Luce）の勾配を、3 つに配る。3 艇以上に着順が付いたレースだけ。
  var fin = [];
  for (i = 0; i < bs.length; i++) if (bs[i].place >= 1 && bs[i].place <= 6) fin.push(i);
  fin.sort(function (x, y) {
    return bs[x].place - bs[y].place;
  });
  if (fin.length >= 3) {
    var n = fin.length,
      th = new Array(n),
      g = new Array(n),
      mot = new Array(n);
    for (i = 0; i < n; i++) {
      var bi = bs[fin[i]],
        ri = racers[fin[i]];
      mot[i] = bi.motor >= 0 ? _formMotor(st, sid, bi.motor, true) : null;
      th[i] = ri[F.R_JR] + ri[F.R_JD + F.CG[bi.course - 1]] + (mot[i] ? mot[i][8] : 0);
      g[i] = 0;
    }
    var stages = Math.min(n - 1, 5);
    for (var sg = 0; sg < stages; sg++) {
      var gam = sg === 0 ? F.G1 : sg === 1 ? F.G2 : F.G3;
      var mx = -Infinity,
        u = [],
        sum = 0;
      for (i = sg; i < n; i++) {
        u[i] = th[i] + gam[bs[fin[i]].course - 1];
        if (u[i] > mx) mx = u[i];
      }
      for (i = sg; i < n; i++) {
        u[i] = Math.exp(u[i] - mx);
        sum += u[i];
      }
      for (i = sg; i < n; i++) g[i] -= u[i] / sum;
      g[sg] += 1;
    }
    for (i = 0; i < n; i++) {
      var rr = racers[fin[i]];
      rr[F.R_JR] += F.KJ * g[i];
      rr[F.R_JD + F.CG[bs[fin[i]].course - 1]] += F.KD * g[i];
      if (mot[i]) mot[i][8] += F.KM * g[i];
    }
  }
  // 3) 今の節・モーター
  for (i = 0; i < bs.length; i++) {
    var bb = bs[i],
      ra = racers[i],
      S = F.R_SER;
    // 節の区切り: 場が変わった・前の出走から 4 日以上あいた（開催名は見ない: 取得元で全角・半角が違う）
    if (ra[S] !== sid || d - ra[S + 1] > 3) {
      ra[S] = sid;
      for (k = 2; k < 9; k++) ra[S + k] = 0;
    }
    ra[S + 1] = d;
    ra[S + 2] += 1;
    ra[S + 3] += bb._res;
    if (bb._stOk) {
      ra[S + 4] += bb.st;
      ra[S + 5] += 1;
    }
    if (!Number.isNaN(bb.exd)) {
      ra[S + 6] += bb.exd;
      ra[S + 7] += 1;
    }
    if (bb._fx === 1) ra[S + 8] += 1;
    if (bb.motor >= 0) {
      var m = _formMotor(st, sid, bb.motor, true);
      if (m[0] >= 0 && d > m[0]) {
        var f1 = Math.pow(0.5, (d - m[0]) / F.HL_MOTOR),
          f2 = Math.pow(0.5, (d - m[0]) / F.HL_MOTOR_S);
        for (k = 1; k <= 5; k++) m[k] *= f1;
        m[6] *= f2;
        m[7] *= f2;
      }
      m[0] = d;
      // モーターの残差は、選手の強さを足して戻す（強い選手が乗った分を、モーターの手柄にしない）
      var adj = bb._res + 0.9 * ra[F.R_JR];
      m[1] += 1;
      m[2] += adj;
      if (bb._fx <= 2) m[3] += 1;
      if (!Number.isNaN(bb.exd)) {
        m[4] += bb.exd;
        m[5] += 1;
      }
      m[6] += 1;
      m[7] += adj;
    }
  }
  // 4) 場のコース別（進入が 1〜6 そろい、5 艇以上に着順が付いたレース）
  if (race.full && fin.length >= 5) {
    var vc = st.vc[sid];
    if (!vc) {
      vc = st.vc[sid] = [-1];
      for (k = 0; k < 24; k++) vc.push(0);
    }
    if (vc[0] >= 0 && d > vc[0]) {
      var fv = Math.pow(0.5, (d - vc[0]) / F.HL_VENUE);
      for (k = 1; k < 25; k++) vc[k] *= fv;
    }
    vc[0] = d;
    for (i = 0; i < bs.length; i++) {
      var p = 1 + (bs[i].course - 1) * 4;
      vc[p] += 1;
      var pl = bs[i].place;
      if (pl === 1) vc[p + 1] += 1;
      if (pl >= 1 && pl <= 2) vc[p + 2] += 1;
      if (pl >= 1 && pl <= 3) vc[p + 3] += 1;
    }
  }
}

// 'YYYY-MM-DD HH:MM:SS' → 分（並べ替え用。読めなければ −1）
function _formClosedMin(s) {
  var m = /(\d{1,2}):(\d{2})/.exec(String(s || ''));
  return m ? +m[1] * 60 + +m[2] : -1;
}

/**
 * その日の結果を集計に足す（同じ日を 2 回足さない = asof で守る）。
 *   programs / previews / results は、上流の日別ファイルと同じ形の行の配列（previews は無くてもよい。boats は配列でも
 *   オブジェクトでもよい）。着順の入っていないレース（まだ終わっていない・中止）は足さない。
 *   戻り値: 足したレースの数（その日がもう足してあれば −1）。
 */
function formApplyDay(st, ymd, programs, previews, results) {
  var d = formDayNum(ymd);
  if (st.day != null && d <= st.day) return -1;
  // 前の日の「足す前の値」は、もう合わない（formApplyDayOpen は、足したあとで、この日の分を入れ直す）
  delete st.p;
  delete st.cov;
  programs = programs || [];
  previews = previews || [];
  results = results || [];
  _formMotorEpochs(st, d, programs);
  var pv = {},
    rs = {},
    i;
  for (i = 0; i < previews.length; i++)
    if (previews[i]) pv[previews[i].race_stadium_number + '_' + previews[i].race_number] = previews[i];
  for (i = 0; i < results.length; i++)
    if (results[i]) rs[results[i].race_stadium_number + '_' + results[i].race_number] = results[i];
  var order = programs
    .filter(function (p) {
      return p && rs[p.race_stadium_number + '_' + p.race_number];
    })
    .sort(function (a, b) {
      return (
        _formClosedMin(a.race_closed_at) - _formClosedMin(b.race_closed_at) ||
        a.race_stadium_number - b.race_stadium_number ||
        a.race_number - b.race_number
      );
    });
  var n = 0;
  for (i = 0; i < order.length; i++) {
    var p = order[i],
      key = p.race_stadium_number + '_' + p.race_number;
    var pb = _formBoats(p),
      vb = _formBoats(pv[key]),
      rb = _formBoats(rs[key]);
    var exd = formExDiff(vb),
      entry = formEntryCourses(vb);
    var b, c;
    // 着順（1〜6）の付いた艇がいるか
    var anyFin = false;
    for (b = 1; b <= 6; b++) {
      var pl = _formNum(rb[b] && rb[b].racer_place_number);
      if (pl >= 1 && pl <= 6) anyFin = true;
    }
    // 結果のコース: 6 艇そろっていればそのまま。1 艇だけ無い時（着順なしで行が無い艇・欠場の艇）は、残りの 1 つがその艇のコース。
    //   2 艇以上無い時は、予想の時に分かるコース（展示の進入。無ければ枠）にする。
    var rc = {},
      used = 0,
      miss = [];
    for (b = 1; b <= 6; b++) {
      c = _formNum(rb[b] && rb[b].racer_course_number);
      if (c >= 1 && c <= 6 && c === Math.floor(c) && !(used & (1 << c))) {
        rc[b] = c;
        used |= 1 << c;
      } else {
        rc[b] = NaN;
        miss.push(b);
      }
    }
    var useRes = miss.length <= 1;
    if (miss.length === 1) for (c = 1; c <= 6; c++) if (!(used & (1 << c))) rc[miss[0]] = c;
    var boats = [];
    for (b = 1; b <= 6; b++) {
      var prog = pb[b],
        res = rb[b];
      if (!prog) continue;
      var rid = prog.racer_number;
      if (!(rid > 0)) continue;
      // 欠場（番組表・展示の印、着順コード 16）は数えない
      if (prog.racer_absent || (vb[b] && vb[b].racer_absent)) continue;
      var place = _formNum(res && res.racer_place_number);
      if (place === 16) continue;
      if (Number.isNaN(place)) {
        // 着順の欄が無い艇: 自前の取得（Worker・リポジトリ）は、着順の付かなかった艇（失格・転覆・F など）を行に入れない。
        //   ほかの艇に着順が付いていて、この艇が展示に出ていれば「出走して着順なし」。展示に出ていなければ欠場。
        //   展示の値が無いレース（4 艇未満）は、どちらか分からないので数えない。
        if (!(anyFin && !Number.isNaN(exd[b]))) continue;
        place = FORM_DNF;
      }
      var mno = _formNum(prog.racer_assigned_motor_number);
      boats.push({
        rid: rid,
        course: useRes ? rc[b] : entry[b],
        place: place,
        st: _formNum(res && res.racer_start_timing),
        motor: mno >= 0 && mno < 200 ? mno : -1,
        exd: exd[b],
      });
    }
    if (!boats.length) continue;
    // full = 6 艇が出走して、結果のコースが 1〜6 そろっている（場のコース別の集計に使うレース）
    _formApplyRace(st, d, { sid: p.race_stadium_number, boats: boats, full: useRes && boats.length === 6 });
    n++;
  }
  st.asof = String(ymd);
  st.day = d;
  return n;
}

function _formSame(a, b) {
  if (a == null || b == null) return a == null && b == null;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 足す前の値を st.p に控えてから、その日を足す（毎晩の集計）。戻り値は formApplyDay と同じ。
 *   st.p = { asof, day, r, m, vc } = その日に動いた選手・場の、足す前の値（無かったものは null）。前の日の p は捨てる
 *   （= 前の日は、もう足し直せない）。
 */
function formApplyDayOpen(st, ymd, programs, previews, results) {
  var d = formDayNum(ymd);
  if (st.day != null && d <= st.day) return -1;
  var prev = { asof: st.asof, day: st.day, r: {}, m: {}, vc: {} };
  var i, k;
  programs = programs || [];
  for (i = 0; i < programs.length; i++) {
    var p = programs[i];
    if (!p) continue;
    var sid = p.race_stadium_number;
    if (!(sid in prev.m)) {
      prev.m[sid] = st.m[sid] ? JSON.parse(JSON.stringify(st.m[sid])) : null;
      prev.vc[sid] = st.vc[sid] ? st.vc[sid].slice() : null;
    }
    var pb = _formBoats(p);
    for (var b = 1; b <= 6; b++) {
      var rid = pb[b] && pb[b].racer_number;
      if (rid > 0 && !(rid in prev.r)) prev.r[rid] = st.r[rid] ? st.r[rid].slice() : null;
    }
  }
  var n = formApplyDay(st, ymd, programs, previews, results);
  // 動かなかった分は控えから外す
  for (k in prev.r) if (_formSame(prev.r[k], st.r[k])) delete prev.r[k];
  for (k in prev.m) if (_formSame(prev.m[k], st.m[k])) delete prev.m[k];
  for (k in prev.vc) if (_formSame(prev.vc[k], st.vc[k])) delete prev.vc[k];
  st.p = prev;
  return n;
}

/** 最後に足した日を、足す前に戻す（st.p がある時だけ）。戻せたら true。 */
function formRevertDay(st) {
  var p = st.p;
  if (!p) return false;
  var keys = ['r', 'm', 'vc'];
  for (var i = 0; i < keys.length; i++) {
    var cur = st[keys[i]],
      old = p[keys[i]] || {};
    for (var k in old) {
      if (old[k] == null) delete cur[k];
      else cur[k] = old[k];
    }
  }
  st.asof = p.asof;
  st.day = p.day;
  delete st.p;
  delete st.cov;
  return true;
}

/**
 * 配る形にする（data/db/form.json）: 数値を丸め、3 年出ていない選手を落とす。
 *   丸めは小数 4 桁（日は整数）。集計は書き換えない（写しを返す）。
 */
function formSerialize(st) {
  var out = { v: st.v, asof: st.asof, day: st.day };
  if (st.cov) out.cov = st.cov;
  var rd = function (x) {
    return Math.round(x * 1e4) / 1e4;
  };
  var motors = function (mv) {
    var t = {};
    for (var mk in mv.t) t[mk] = mv.t[mk].map(rd);
    return { e: mv.e, t: t };
  };
  var k;
  out.r = {};
  out.m = {};
  out.vc = {};
  for (k in st.r) {
    var a = st.r[k];
    if (!(a[F.R_LD] >= 0) || st.day - a[F.R_LD] > 1100) continue;
    out.r[k] = a.map(rd);
  }
  for (k in st.m) out.m[k] = motors(st.m[k]);
  for (k in st.vc) out.vc[k] = st.vc[k].map(rd);
  if (st.p) {
    var p = st.p,
      q = { asof: p.asof, day: p.day, r: {}, m: {}, vc: {} };
    for (k in p.r) q.r[k] = p.r[k] ? p.r[k].map(rd) : null;
    for (k in p.m) q.m[k] = p.m[k] ? motors(p.m[k]) : null;
    for (k in p.vc) q.vc[k] = p.vc[k] ? p.vc[k].map(rd) : null;
    out.p = q;
  }
  return out;
}

module.exports = {
  FORM_DNF,
  formNew,
  formApplyDay,
  formApplyDayOpen,
  formRevertDay,
  formSerialize,
  formExDiff,
  formEntryCourses,
};
