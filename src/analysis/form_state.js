// 選手・モーター・場の「これまでの成績」の集計 (form)（2026-12-01）
//
// 利用者の依頼「今わかるデータは全て活用して分析しまずは的中率を上げてください」から。
// 過去のレース（上流の 2016-10〜）を 1 日ずつ足していき、予想の特徴量 (src/utils/features.js) が読む値を作る。
// 経過と検証は docs/history/2026-12.md「全データで的中率を上げる」・docs/BACKTEST.md「全データの集計 (form)」。
//
// 決まり:
//   - その日のレースの予想には、前の日までの結果だけを使う（読む側は formAsOf で、その日より前の値を選ぶ）。
//   - このファイルは「読む側」（アプリと Web Worker に載る）。結果を足す側は scripts/form_update.js
//     （毎晩の集計 scripts/build_form.mjs と、過去の再現 scripts/fit_l2_weights.mjs が使う。アプリには載せない）。
//     並び・半減期・縮め方を変えたら、集計を最初から作り直し (build_form.mjs --bootstrap)、重みも当てはめ直す。
//   - 集計は「半減期」で古い結果を薄める（毎日ではなく、読む時・足す時に、最後に触った日からの日数ぶん薄める）。
//   - 節（今節の成績）の区切りは「同じ場で、前の出走から 3 日以内」。開催名は見ない（取得元で全角・半角が違う）。
//
// 状態 (formDB) の形（data/db/form.json と同じ。JSON にそのまま書ける）:
//   { v, asof: 'YYYYMMDD', day: 通日,           // 最後に足した日
//     r:  { 登録番号: [数値 FORM_R_LEN 個] },   // 選手（並びは下の FORM_R_*）
//     m:  { 場: { e: モーターを入れ替えた日, t: { モーター番号: [数値 FORM_M_LEN 個] } } },
//     vc: { 場: [最後に触った日, (出走, 1 着, 2 連対, 3 連対) × 6 コース] },
//     p:  { asof, day, r, m, vc } }             // 最後に足した日の「前の値」（その日に動いた分だけ。無かったものは null）
//   最後に足した日 (asof) のレースの予想は p の値で、その次の日からは r / m / vc の値で行う。毎晩の集計は、当日ぶんを夜の
//   うちに足すので、その日のうちは p が要る（その日の結果を、その日の予想に混ぜない）。
//
// 依存: なし（Math だけ）。Public: 下の globalThis への代入。

'use strict';

var FORM_VERSION = 1;

// 半減期（日）
var FORM_HL_LONG = 720; // 選手のコース別・選手の全体（長い方）
var FORM_HL_SHORT = 180; // 選手の全体（短い方 = 最近の調子）
var FORM_HL_MOTOR = 60; // モーター
var FORM_HL_MOTOR_S = 20; // モーター（直近）
var FORM_HL_VENUE = 365; // 場のコース別

// コースごとの平均の着順（事故・F は 6 着あつかい）。着順の「残差」= 着順 − この値（小さいほど良い）。
var FORM_EXPFIN = [2.35, 3.2, 3.42, 3.62, 3.98, 4.43];
// 着のコースの効き（選手の評価を更新する時の、コースの有利不利の分）: 1 着・2 着・3 着以降
var FORM_G1 = [0.55, 0.145, 0.125, 0.11, 0.055, 0.02].map(Math.log);
var FORM_G2 = [0.175, 0.245, 0.22, 0.17, 0.125, 0.065].map(Math.log);
var FORM_G3 = [0.09, 0.18, 0.2, 0.2, 0.19, 0.14].map(Math.log);
// 評価の更新の速さ: 選手・コースの組ごとの上乗せ（内 / 中 / 外）・モーター
var FORM_KJ = 0.03;
var FORM_KD = 0.012;
var FORM_KM = 0.02;
var FORM_CG = [0, 1, 1, 1, 2, 2]; // コース → 組
// 縮める先（出走の少ない選手は、コースごとの全体の率に寄せる）と、その強さ（仮の出走数）
var FORM_PRIOR_WIN = [0.42, 0.14, 0.12, 0.1, 0.06, 0.03];
var FORM_PRIOR_TOP2 = [0.6, 0.36, 0.33, 0.29, 0.21, 0.13];
var FORM_PRIOR_TOP3 = [0.71, 0.53, 0.5, 0.46, 0.38, 0.28];
var FORM_SHR = 12;
var FORM_VC_PRIOR_WIN = [0.55, 0.145, 0.125, 0.11, 0.055, 0.02];
var FORM_VC_PRIOR_TOP2 = [0.72, 0.39, 0.345, 0.28, 0.18, 0.085];
var FORM_VC_PRIOR_TOP3 = [0.81, 0.57, 0.545, 0.48, 0.37, 0.225];
var FORM_VC_SHR = 50;

// 選手の配列の並び
var FORM_R_LD = 0; // 最後に薄めた日
var FORM_R_JR = 1; // 選手の評価
var FORM_R_JD = 2; // コースの組ごとの上乗せ（3 個）
var FORM_R_S = 5; // 全体・短い方: 出走, 残差の和, ST の和, ST の数, F の数
var FORM_R_L = 10; // 全体・長い方: 同じ 5 個
var FORM_R_C = 15; // コース別（6 コース × 7 個）: 出走, 1 着, 2 連対, 3 連対, ST の和, ST の数, 着順の和
var FORM_R_CN = 7;
var FORM_R_SER = 57; // 今の節: 場, 最後の日, 出走, 残差の和, ST の和, ST の数, 展示差の和, 展示の数, 1 着の数
var FORM_R_LEN = 66;
// モーターの配列の並び: 最後に触った日, 出走, 残差の和, 2 連対, 展示差の和, 展示の数, 出走（直近）, 残差の和（直近）, 評価
var FORM_M_LEN = 9;

// 'YYYYMMDD' → 通日（ユリウス通日。差だけを使う）
function formDayNum(ymd) {
  var s = String(ymd);
  var y = +s.slice(0, 4),
    m = +s.slice(4, 6),
    d = +s.slice(6, 8);
  var a = Math.floor((14 - m) / 12),
    yy = y + 4800 - a,
    mm = m + 12 * a - 3;
  return (
    d +
    Math.floor((153 * mm + 2) / 5) +
    365 * yy +
    Math.floor(yy / 4) -
    Math.floor(yy / 100) +
    Math.floor(yy / 400) -
    32045
  );
}

function _formNum(v) {
  if (v == null || typeof v === 'boolean') return NaN;
  var n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : NaN;
}

// モーターの配列（無ければ null）
function _formMotorOf(st, sid, mno) {
  var v = st && st.m ? st.m[sid] : null;
  return v && v.t && v.t[mno] ? v.t[mno] : null;
}

// ---------- 読む側 ----------

/**
 * 日 d のレースの予想に使える形の集計を返す（その日の結果が入っていない値）。使えなければ null。
 *   d が最後に足した日より後 → そのまま。d が最後に足した日 → 前の値 (p) を重ねた写し。それより前 → null。
 *   写しは 1 回だけ作る（同じ集計・同じ p には、同じものを返す）。写しは集計の配列をそのまま指すので、写しを使う側
 *   （アプリ）は、読み込んだ集計を書き換えない（足し直す側 = 毎晩の集計は、足し直すたびに p が新しくなり、写しも作り直される）。
 */
var _formPrevSrc = null,
  _formPrevP = null,
  _formPrevView = null;
function formAsOf(st, d) {
  if (!st || !st.r || st.day == null) return null;
  if (d > st.day) return st;
  var p = st.p;
  if (!p || p.day == null || !(d > p.day)) return null;
  if (_formPrevSrc === st && _formPrevP === p && _formPrevView) return _formPrevView;
  var v = { v: st.v, asof: p.asof, day: p.day, r: {}, m: {}, vc: {} };
  var keys = ['r', 'm', 'vc'];
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i],
      cur = st[k] || {},
      old = p[k] || {},
      out = v[k],
      id;
    for (id in cur) if (!(id in old)) out[id] = cur[id];
    for (id in old) if (old[id] != null) out[id] = old[id];
  }
  _formPrevSrc = st;
  _formPrevP = p;
  _formPrevView = v;
  return v;
}

/**
 * 選手の値（日 d の予想に使う形。集計は書き換えない）。course = 予想の時に分かるコース（1〜6）。
 *   無い選手（新人など）は、出走 0 の扱い（率は縮める先の値、評価は 0）。
 */
function formRacerView(st, rid, course, sid, d) {
  var a = st && st.r ? st.r[rid] : null;
  var c = course >= 1 && course <= 6 ? course - 1 : 0;
  var out = {
    has: !!a,
    jr: 0,
    jd: 0,
    cN: 0,
    cWin: FORM_PRIOR_WIN[c],
    cTop2: FORM_PRIOR_TOP2[c],
    cTop3: FORM_PRIOR_TOP3[c],
    cSt: NaN,
    cFin: 0,
    sN: 0,
    sRes: 0,
    sSt: NaN,
    sF: 0,
    lN: 0,
    lRes: 0,
    lSt: NaN,
    lF: 0,
    serN: 0,
    serRes: 0,
    serSt: NaN,
    serEx: NaN,
    serWin: 0,
  };
  if (!a) return out;
  var ld = a[FORM_R_LD];
  var dt = ld >= 0 && d > ld ? d - ld : 0;
  var fl = Math.pow(0.5, dt / FORM_HL_LONG),
    fs = Math.pow(0.5, dt / FORM_HL_SHORT);
  out.jr = a[FORM_R_JR];
  out.jd = a[FORM_R_JD + FORM_CG[c]];
  var q = FORM_R_C + c * FORM_R_CN;
  var n = a[q] * fl;
  out.cN = n;
  out.cWin = (a[q + 1] * fl + FORM_SHR * FORM_PRIOR_WIN[c]) / (n + FORM_SHR);
  out.cTop2 = (a[q + 2] * fl + FORM_SHR * FORM_PRIOR_TOP2[c]) / (n + FORM_SHR);
  out.cTop3 = (a[q + 3] * fl + FORM_SHR * FORM_PRIOR_TOP3[c]) / (n + FORM_SHR);
  if (a[q + 5] * fl > 2) out.cSt = a[q + 4] / a[q + 5];
  out.cFin = (a[q + 6] * fl + FORM_SHR * FORM_EXPFIN[c]) / (n + FORM_SHR) - FORM_EXPFIN[c];
  var S = FORM_R_S,
    L = FORM_R_L;
  out.sN = a[S] * fs;
  out.sRes = (a[S + 1] * fs) / (out.sN + 8);
  if (a[S + 3] * fs > 3) out.sSt = a[S + 2] / a[S + 3];
  out.sF = (a[S + 4] * fs) / (out.sN + 20);
  out.lN = a[L] * fl;
  out.lRes = (a[L + 1] * fl) / (out.lN + 8);
  if (a[L + 3] * fl > 3) out.lSt = a[L + 2] / a[L + 3];
  out.lF = (a[L + 4] * fl) / (out.lN + 20);
  var R = FORM_R_SER;
  if (a[R] === sid && d - a[R + 1] <= 3 && a[R + 2] > 0) {
    out.serN = a[R + 2];
    out.serRes = a[R + 3] / (a[R + 2] + 1);
    if (a[R + 5] > 0) out.serSt = a[R + 4] / a[R + 5];
    if (a[R + 7] > 0) out.serEx = a[R + 6] / a[R + 7];
    out.serWin = a[R + 8];
  }
  return out;
}

/** モーターの値（日 d の予想に使う形）。無ければ null。 */
function formMotorView(st, sid, mno, d) {
  var a = _formMotorOf(st, sid, mno);
  if (!a || !(a[0] >= 0)) return null;
  var dt = d > a[0] ? d - a[0] : 0;
  var f1 = Math.pow(0.5, dt / FORM_HL_MOTOR),
    f2 = Math.pow(0.5, dt / FORM_HL_MOTOR_S);
  var n = a[1] * f1,
    n30 = a[6] * f2;
  return {
    n: n,
    res: (a[2] * f1) / (n + 6),
    top2: (a[3] * f1 + 6 * 0.33) / (n + 6),
    ex: a[5] > 0 ? (a[4] * f1) / (a[5] * f1 + 4) : NaN,
    n30: n30,
    res30: (a[7] * f2) / (n30 + 4),
    jm: a[8],
  };
}

/** 場のそのコースの率（縮めた値）: { win, top2, top3 } */
function formVenueView(st, sid, course, d) {
  var c = course >= 1 && course <= 6 ? course - 1 : 0;
  var a = st && st.vc ? st.vc[sid] : null;
  var n = 0,
    w = 0,
    t2 = 0,
    t3 = 0;
  if (a) {
    var f = a[0] >= 0 && d > a[0] ? Math.pow(0.5, (d - a[0]) / FORM_HL_VENUE) : 1;
    var p = 1 + c * 4;
    n = a[p] * f;
    w = a[p + 1] * f;
    t2 = a[p + 2] * f;
    t3 = a[p + 3] * f;
  }
  return {
    win: (w + FORM_VC_SHR * FORM_VC_PRIOR_WIN[c]) / (n + FORM_VC_SHR),
    top2: (t2 + FORM_VC_SHR * FORM_VC_PRIOR_TOP2[c]) / (n + FORM_VC_SHR),
    top3: (t3 + FORM_VC_SHR * FORM_VC_PRIOR_TOP3[c]) / (n + FORM_VC_SHR),
  };
}

// 定数（足す側 scripts/form_update.js と検査が読む）
globalThis.FORM = Object.freeze({
  VERSION: FORM_VERSION,
  HL_LONG: FORM_HL_LONG,
  HL_SHORT: FORM_HL_SHORT,
  HL_MOTOR: FORM_HL_MOTOR,
  HL_MOTOR_S: FORM_HL_MOTOR_S,
  HL_VENUE: FORM_HL_VENUE,
  EXPFIN: FORM_EXPFIN,
  G1: FORM_G1,
  G2: FORM_G2,
  G3: FORM_G3,
  KJ: FORM_KJ,
  KD: FORM_KD,
  KM: FORM_KM,
  CG: FORM_CG,
  R_LD: FORM_R_LD,
  R_JR: FORM_R_JR,
  R_JD: FORM_R_JD,
  R_S: FORM_R_S,
  R_L: FORM_R_L,
  R_C: FORM_R_C,
  R_CN: FORM_R_CN,
  R_SER: FORM_R_SER,
  R_LEN: FORM_R_LEN,
  M_LEN: FORM_M_LEN,
});
globalThis.FORM_VERSION = FORM_VERSION;
globalThis.formDayNum = formDayNum;
globalThis.formAsOf = formAsOf;
globalThis.formRacerView = formRacerView;
globalThis.formMotorView = formMotorView;
globalThis.formVenueView = formVenueView;
