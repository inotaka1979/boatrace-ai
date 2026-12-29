// 2026-12-15: 裏ページ（lab.html）で選んだ買い方を、レース詳細の買い目の下に出す。
//   裏ページが端末に保存した選び（localStorage の boatrace_lab_picks = {ids, budget}）を読み、
//   買い方ごとの組を、scripts/bet_compare.py の picks() と同じ決め方で選ぶ（test_lab_picks.js が突き合わせる）。
//   予算（1 レースの金額）があれば、100 円単位で割り振る（labAllocate）。無ければ 1 点 100 円。
//   アプリの賭け金の提案（ENABLE_STAKE_SUGGESTION。既定 OFF）とは別の表示で、そちらの値は変えない。
// 2026-12-15: 予想を履歴に残す時に、選んだ買い方の組と金額も残す（_labBetsFor → 履歴の lab_bets）。
//   結果が出たら critical の _labJudge が lab_res = {id: [投資, 払戻, 的中]} を付け、成績タブ（stats_page.js）が数える。
// 2026-12-15: 利用者の報告「本日裏ページで選んだ買い方が2レースしか反映されていない」。オッズを使う買い方は、締切の
//   10 分前より後に取ったオッズがある時だけ組が出る。オッズを取るのは詳細画面で開いたレースだけだったので、締切前の
//   自動保存が、締切 5 分前からのレースのオッズを取りに行く（_labNeedOdds）。組を出せなかった買い方は lab_skip に残し、
//   成績タブが数えなかった理由を出す。
// REST_ONLY（app-rest。予想を作る chunk と同じ）。呼出: html = _renderLabPicks(pred, raceOdds) / r = _labRecordFor(pred, sid, rn)

'use strict';

var LAB_PICKS_KEY = 'boatrace_lab_picks';
var LAB_ALLOC_BUDGET = 1000; // 「1000円を確率に比例」の買い方の金額（予算を決めていない時）

// [id, 券種, 名前, オッズを使うか]。scripts/bet_compare.py の STRATEGIES と同じ（test_lab_picks.js が見る）
var LAB_STRATEGIES = [
  ['W_top', 'win', '単勝 ◎ 1点', false],
  ['W_top2', 'win', '単勝 ◎○ 2点', false],
  ['W_b1', 'win', '単勝 1号艇 1点（比較用）', false],
  ['W_fav', 'win', '単勝 1番人気 1点（比較用）', true],
  ['W_ev12', 'win', '単勝 期待値1.2以上を全部', true],
  ['X_p1', 'ex', '2連単 確率順 1点', false],
  ['X_p3', 'ex', '2連単 確率順 3点', false],
  ['X_p5', 'ex', '2連単 確率順 5点（アプリの既定）', false],
  ['X_p8', 'ex', '2連単 確率順 8点', false],
  ['X_nag', 'ex', '2連単 ◎1着流し 5点', false],
  ['X_box3', 'ex', '2連単 上位3艇ボックス 6点', false],
  ['X_fav5', 'ex', '2連単 人気順 5点（比較用）', true],
  ['X_ev12', 'ex', '2連単 期待値1.2以上を全部', true],
  ['Q_p1', 'qu', '2連複 確率順 1点', false],
  ['Q_p3', 'qu', '2連複 確率順 3点', false],
  ['Q_p5', 'qu', '2連複 確率順 5点', false],
  ['Q_ev12', 'qu', '2連複 期待値1.2以上を全部', true],
  ['T_p1', 'tri', '3連単 確率順 1点', false],
  ['T_p5', 'tri', '3連単 確率順 5点', false],
  ['T_p10', 'tri', '3連単 確率順 10点（アプリの既定）', false],
  ['T_p20', 'tri', '3連単 確率順 20点', false],
  ['T_f4', 'tri', '3連単 ◎-○▲-○▲△ 4点', false],
  ['T_f6', 'tri', '3連単 ◎1着固定 2・3着○▲△ 6点', false],
  ['T_nag', 'tri', '3連単 ◎1着流し 20点', false],
  ['T_box3', 'tri', '3連単 上位3艇ボックス 6点', false],
  ['T_box4', 'tri', '3連単 上位4艇ボックス 24点', false],
  ['T_fav10', 'tri', '3連単 人気順 10点（比較用）', true],
  ['T_mix10', 'tri', '3連単 予想と人気を混ぜた順 10点', true],
  ['T_ev10', 'tri', '3連単 期待値1.0以上を全部', true],
  ['T_ev12', 'tri', '3連単 期待値1.2以上を全部', true],
  ['T_ev15', 'tri', '3連単 期待値1.5以上を全部', true],
  ['R_p1', 'trio', '3連複 確率順 1点', false],
  ['R_p3', 'trio', '3連複 確率順 3点', false],
  ['R_p5', 'trio', '3連複 確率順 5点', false],
  ['R_box4', 'trio', '3連複 上位4艇ボックス 4点', false],
  ['R_ev12', 'trio', '3連複 期待値1.2以上を全部', true],
];
// 「1000円を確率に比例」の買い方（id = 元の id + '_a'）。scripts/bet_compare.py の ALLOC_IDS と同じ
var LAB_ALLOC_IDS = [
  'W_top2',
  'X_p3',
  'X_p5',
  'X_p8',
  'X_box3',
  'Q_p3',
  'Q_p5',
  'T_p5',
  'T_f6',
  'T_box3',
  'R_p3',
  'R_p5',
];
var LAB_KIND_LABEL = { win: '単勝', ex: '2連単', qu: '2連複', tri: '3連単', trio: '3連複' };
var LAB_MIX_A = 0.4; // bet_compare.py の MIX_A と同じ

function _labStrategy(id) {
  var base = String(id || '');
  var alloc = /_a$/.test(base);
  if (alloc) base = base.slice(0, -2);
  if (alloc && LAB_ALLOC_IDS.indexOf(base) < 0) return null;
  for (var i = 0; i < LAB_STRATEGIES.length; i++) {
    var s = LAB_STRATEGIES[i];
    if (s[0] === base) {
      return {
        id: String(id),
        base: base,
        kind: s[1],
        label: s[2] + (alloc ? ' 1000円を確率に比例' : ''),
        odds: s[3],
        alloc: alloc,
      };
    }
  }
  return null;
}

// 組の並び（bet_compare.py の TRI / EX / QU / TRIO と同じ順）
function _labCombos() {
  var tri = [],
    ex = [],
    qu = [],
    trio = [];
  for (var a = 1; a <= 6; a++) {
    for (var b = 1; b <= 6; b++) {
      if (b === a) continue;
      ex.push([a, b]);
      if (b > a) qu.push([a, b]);
      for (var c = 1; c <= 6; c++) {
        if (c === a || c === b) continue;
        tri.push([a, b, c]);
        if (b > a && c > b) trio.push([a, b, c]);
      }
    }
  }
  return { tri: tri, ex: ex, qu: qu, trio: trio };
}

// 大きい順の番号（同じ値は元の順。numpy の argsort(-x, kind='stable') と同じ）
function _labOrder(arr, desc) {
  var ix = arr.map(function (_, i) {
    return i;
  });
  ix.sort(function (i, j) {
    var d = desc ? arr[j] - arr[i] : arr[i] - arr[j];
    return d !== 0 && !isNaN(d) ? d : i - j;
  });
  return ix;
}

/**
 * 1 レースぶんの、買い方ごとの組。
 * @param {Object<string, number>} triDist - 3 連単 120 組の確率（'1-2-3' → 確率）。合計 1 でなくてもよい
 * @param {{win?:Object, exacta?:Object, quinella?:Object, trifecta?:Object, trio?:Object}|null} odds - 使えるオッズ（無い券種は null）
 * @returns {Object<string, {kind:string, tickets:Array<{combo:string, prob:number}>, noOdds?:boolean}>} 元の id ごと
 */
function labPicks(triDist, odds) {
  var C = _labCombos();
  var P = C.tri.map(function (t) {
    var v = +triDist[t.join('-')];
    return v > 0 ? v : 0;
  });
  var tot = P.reduce(function (a, b) {
    return a + b;
  }, 0);
  if (!(tot > 0)) return {};
  P = P.map(function (v) {
    return v / tot;
  });
  var win = [0, 0, 0, 0, 0, 0],
    ex = C.ex.map(function () {
      return 0;
    }),
    qu = C.qu.map(function () {
      return 0;
    }),
    trio = C.trio.map(function () {
      return 0;
    });
  var exIx = {},
    quIx = {},
    trioIx = {};
  C.ex.forEach(function (t, i) {
    exIx[t.join('-')] = i;
  });
  C.qu.forEach(function (t, i) {
    quIx[t.join('-')] = i;
  });
  C.trio.forEach(function (t, i) {
    trioIx[t.join('-')] = i;
  });
  C.tri.forEach(function (t, i) {
    win[t[0] - 1] += P[i];
    ex[exIx[t[0] + '-' + t[1]]] += P[i];
    qu[quIx[Math.min(t[0], t[1]) + '-' + Math.max(t[0], t[1])]] += P[i];
    trio[trioIx[t.slice().sort().join('-')]] += P[i];
  });
  var probs = { win: win, ex: ex, qu: qu, tri: P, trio: trio };
  var names = {
    win: [1, 2, 3, 4, 5, 6].map(String),
    ex: C.ex.map(function (t) {
      return t.join('-');
    }),
    qu: C.qu.map(function (t) {
      return t.join('=');
    }),
    tri: C.tri.map(function (t) {
      return t.join('-');
    }),
    trio: C.trio.map(function (t) {
      return t.join('=');
    }),
  };
  var rank = _labOrder(win, true).map(function (i) {
    return i + 1;
  });
  var m1 = rank[0],
    m2 = rank[1],
    m3 = rank[2],
    m4 = rank[3];
  var top = function (arr, n) {
    return _labOrder(arr, true).slice(0, n);
  };
  var triIdx = function (a, b, c) {
    return names.tri.indexOf(a + '-' + b + '-' + c);
  };
  var o = {};
  o.W_top = [m1 - 1];
  o.W_top2 = [m1 - 1, m2 - 1];
  o.W_b1 = [0];
  [1, 3, 5, 8].forEach(function (n) {
    o['X_p' + n] = top(ex, n);
  });
  o.X_nag = [];
  for (var b = 1; b <= 6; b++) if (b !== m1) o.X_nag.push(exIx[m1 + '-' + b]);
  o.X_box3 = [];
  [m1, m2, m3].forEach(function (a) {
    [m1, m2, m3].forEach(function (b) {
      if (a !== b) o.X_box3.push(exIx[a + '-' + b]);
    });
  });
  [1, 3, 5].forEach(function (n) {
    o['Q_p' + n] = top(qu, n);
    o['R_p' + n] = top(trio, n);
  });
  [1, 5, 10, 20].forEach(function (n) {
    o['T_p' + n] = top(P, n);
  });
  o.T_f4 = [];
  [m2, m3].forEach(function (b) {
    [m2, m3, m4].forEach(function (c) {
      if (c !== b) o.T_f4.push(triIdx(m1, b, c));
    });
  });
  o.T_f6 = [];
  [m2, m3, m4].forEach(function (b) {
    [m2, m3, m4].forEach(function (c) {
      if (c !== b) o.T_f6.push(triIdx(m1, b, c));
    });
  });
  var in3 = [m1, m2, m3],
    in4 = [m1, m2, m3, m4];
  o.T_nag = [];
  o.T_box3 = [];
  o.T_box4 = [];
  C.tri.forEach(function (t, i) {
    if (t[0] === m1) o.T_nag.push(i);
    if (
      t.every(function (x) {
        return in3.indexOf(x) >= 0;
      })
    )
      o.T_box3.push(i);
    if (
      t.every(function (x) {
        return in4.indexOf(x) >= 0;
      })
    )
      o.T_box4.push(i);
  });
  o.R_box4 = [];
  C.trio.forEach(function (t, i) {
    if (
      t.every(function (x) {
        return in4.indexOf(x) >= 0;
      })
    )
      o.R_box4.push(i);
  });
  // オッズを使う買い方（無い組は買わない。その券種のオッズが無ければ出さない）
  var od = odds || {};
  var arr = function (src, list) {
    return list.map(function (nm) {
      var v = src ? +src[nm.replace(/=/g, '-')] || +src[nm] : NaN;
      return v > 0 && isFinite(v) ? v : NaN;
    });
  };
  var ow = od.win ? arr(od.win, names.win) : null,
    ox = od.exacta ? arr(od.exacta, names.ex) : null,
    oq = od.quinella ? arr(od.quinella, names.qu) : null,
    ot = od.trifecta ? arr(od.trifecta, names.tri) : null,
    oc = od.trio ? arr(od.trio, names.trio) : null;
  var finOrder = function (a, n) {
    var f = a.map(function (v) {
      return isNaN(v) ? Infinity : v;
    });
    return _labOrder(f, false)
      .filter(function (i) {
        return f[i] !== Infinity;
      })
      .slice(0, n);
  };
  var ev = function (p, a, th) {
    var out = [];
    for (var i = 0; i < p.length; i++) if (!isNaN(a[i]) && p[i] * a[i] >= th) out.push(i);
    return out;
  };
  if (ow) {
    o.W_fav = finOrder(ow, 1);
    o.W_ev12 = ev(win, ow, 1.2);
  }
  if (ox) {
    o.X_fav5 = finOrder(ox, 5);
    o.X_ev12 = ev(ex, ox, 1.2);
  }
  if (oq) o.Q_ev12 = ev(qu, oq, 1.2);
  if (ot) {
    o.T_fav10 = finOrder(ot, 10);
    var mix = P.map(function (p, i) {
      return !isNaN(ot[i]) && p > 0
        ? LAB_MIX_A * Math.log(Math.max(p, 1e-12)) - (1 - LAB_MIX_A) * Math.log(ot[i])
        : -Infinity;
    });
    o.T_mix10 = _labOrder(mix, true)
      .filter(function (i) {
        return mix[i] !== -Infinity;
      })
      .slice(0, 10);
    o.T_ev10 = ev(P, ot, 1.0);
    o.T_ev12 = ev(P, ot, 1.2);
    o.T_ev15 = ev(P, ot, 1.5);
  }
  if (oc) o.R_ev12 = ev(trio, oc, 1.2);
  var out = {};
  LAB_STRATEGIES.forEach(function (s) {
    var id = s[0],
      kind = s[1];
    if (!o[id]) {
      out[id] = { kind: kind, tickets: [], noOdds: true };
      return;
    }
    out[id] = {
      kind: kind,
      tickets: o[id].map(function (i) {
        return { combo: names[kind][i], prob: probs[kind][i] };
      }),
    };
  });
  return out;
}

/**
 * 100 円の口数を、組に割り振る。1 組に最低 1 口、残りを確率に比例（端数は小数部の大きい順、同じなら前の組）。
 * 口数が組の数より少ない時は、確率の高い順に 1 口ずつ（残りの組は 0 口 = 買わない）。
 * scripts/bet_compare.py の allocate() と同じ。
 * @param {Array<number>} probs
 * @param {number} units - 100 円の口数
 * @returns {Array<number>} 組ごとの口数
 */
function labAllocate(probs, units) {
  var n = probs.length;
  var out = probs.map(function () {
    return 0;
  });
  units = Math.floor(units);
  if (!(n > 0) || !(units > 0)) return out;
  if (units <= n) {
    _labOrder(probs, true)
      .slice(0, units)
      .forEach(function (i) {
        out[i] = 1;
      });
    return out;
  }
  var rest = units - n;
  var sum = probs.reduce(function (a, b) {
    return a + (b > 0 ? b : 0);
  }, 0);
  var share = probs.map(function (p) {
    return sum > 0 ? (rest * (p > 0 ? p : 0)) / sum : rest / n;
  });
  var used = 0;
  share.forEach(function (s, i) {
    out[i] = 1 + Math.floor(s + 1e-9);
    used += Math.floor(s + 1e-9);
  });
  var frac = share.map(function (s) {
    return s - Math.floor(s + 1e-9);
  });
  _labOrder(frac, true)
    .slice(0, rest - used)
    .forEach(function (i) {
      out[i] += 1;
    });
  return out;
}

/** 端末に保存した選び。{ids:[…], budget: 円（0 = 決めていない）}。壊れていれば null。 */
function labLoadPicks() {
  try {
    var raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LAB_PICKS_KEY) : null;
    if (!raw) return null;
    var v = JSON.parse(raw);
    if (!v || !Array.isArray(v.ids)) return null;
    var ids = v.ids.filter(function (id) {
      return !!_labStrategy(id);
    });
    if (!ids.length) return null;
    var budget = Math.floor(+v.budget / 100) * 100;
    return { ids: ids.slice(0, 50), budget: budget > 0 ? Math.min(budget, 1000000) : 0 };
  } catch (_) {
    return null;
  }
}

/**
 * 選んだ買い方ごとの組と金額。
 *   予算あり: 100 円の口数を、組のある買い方で均等に分け（割り切れない分は先の買い方から 1 口ずつ）、
 *            買い方の中では labAllocate（最低 100 円 + 残りを確率に比例）。足りなければ確率の高い順に買える分だけ。
 *   予算なし: 1 点 100 円。「1000円を確率に比例」の買い方だけ 1000 円を割り振る。
 * @returns {{rows:Array<{s:Object, tickets:Array<{combo:string, prob:number, yen:number}>, note:string}>, total:number}}
 */
function labPlan(ids, picks, budget) {
  var rows = [];
  ids.forEach(function (id) {
    var s = _labStrategy(id);
    if (!s) return;
    var p = picks[s.base] || { tickets: [], noOdds: true };
    rows.push({ s: s, src: p, tickets: [], note: '' });
  });
  var active = rows.filter(function (r) {
    return r.src.tickets.length > 0;
  });
  var units = budget > 0 ? Math.floor(budget / 100) : 0;
  active.forEach(function (r, k) {
    var u;
    if (units > 0) u = Math.floor(units / active.length) + (k < units % active.length ? 1 : 0);
    else u = r.s.alloc ? LAB_ALLOC_BUDGET / 100 : r.src.tickets.length;
    var probs = r.src.tickets.map(function (t) {
      return t.prob;
    });
    var a =
      r.s.alloc || units > 0
        ? labAllocate(probs, u)
        : probs.map(function () {
            return 1;
          });
    r.src.tickets.forEach(function (t, i) {
      if (a[i] > 0) r.tickets.push({ combo: t.combo, prob: t.prob, yen: a[i] * 100 });
    });
    if (r.tickets.length < r.src.tickets.length)
      r.note =
        '予算が足りないので、確率の高い順に ' + r.tickets.length + ' 点（全部で ' + r.src.tickets.length + ' 点）';
  });
  rows.forEach(function (r) {
    if (r.src.tickets.length) return;
    r.note = r.src.noOdds ? 'この券種のオッズが無い（または古い）ので出せません' : 'このレースは該当なし';
  });
  var total = 0;
  rows.forEach(function (r) {
    r.tickets.forEach(function (t) {
      total += t.yen;
    });
  });
  return { rows: rows, total: total };
}

// 2026-12-15: オッズを使えるか。10 分以内に取ったものだけ（古いと期待値が大きく出る。race_detail_bets の EV と同じ線）。
//   sid・rn が分かる時は、締切を過ぎたレースは「締切の 10 分前より後に取ったオッズ」なら使う（締切の後に予想を
//   作り直す時 = _lockDeadlinePredictions に、締切の前に取れていたオッズの組が消えないように。締切の後に取ったオッズは
//   確定のオッズ）。
function _labOddsFresh(raceOdds, sid, rn) {
  if (!raceOdds || typeof _raceOddsAgeMin !== 'function') return null;
  var limit = typeof ODDS_STALE_EV_MIN !== 'undefined' ? ODDS_STALE_EV_MIN : 10;
  var now = Date.now(),
    ref = now;
  if (sid != null && rn != null && typeof _closedAtMs === 'function' && typeof programData !== 'undefined') {
    var pg = programData && programData[sid] && programData[sid][rn];
    var close = pg ? _closedAtMs(pg.race_closed_at) : null;
    if (close != null && close < now) ref = close;
  }
  var age = _raceOddsAgeMin(raceOdds, now);
  if (age == null) return null;
  // 取った時刻 = now - age 分。ref（締切か今）の limit 分前より後なら使う
  return now - age * 60000 >= ref - limit * 60000 ? raceOdds : null;
}

// 予想 + オッズ → 選んだ買い方の組と金額（labPlan の形）。選びが無い・予想が使えない時は null。
function _labPlanFor(pred, raceOdds, sid, rn) {
  var sel = labLoadPicks();
  if (!sel || !pred || !Array.isArray(pred.marks) || typeof buildTrifectaProbDist !== 'function') return null;
  var dist;
  try {
    dist = buildTrifectaProbDist(pred.marks);
  } catch (_) {
    return null;
  }
  var plan = labPlan(sel.ids, labPicks(dist, _labOddsFresh(raceOdds, sid, rn)), sel.budget);
  plan.sel = sel;
  return plan;
}

/**
 * 選んだ買い方に、オッズを使う買い方があるか（期待値・人気順・混ぜた順）。{any, full}。full = 3連複のオッズも要る。
 * 締切前の自動保存（_autoSavePreClosePredictions）が、締切の近いレースのオッズを取りに行くかの判断に使う。
 */
function _labNeedOdds() {
  var sel = labLoadPicks(),
    out = { any: false, full: false };
  if (!sel) return out;
  sel.ids.forEach(function (id) {
    var s = _labStrategy(id);
    if (!s || !s.odds) return;
    out.any = true;
    if (s.kind === 'trio') out.full = true;
  });
  return out;
}

// 組の書き方を払戻の書き方にそろえる（単勝 '1'、2連単・3連単 '1-2-3'、2連複・3連複は小さい順に '1=2=3'）。
//   critical の _raceOutcome が払戻をこの形で持つ（_labJudge が突き合わせる）
function _labNormCombo(kind, combo) {
  var d = String(combo).match(/[1-6]/g) || [];
  if (kind === 'qu' || kind === 'trio') return d.sort().join('=');
  return d.join('-');
}

/**
 * 履歴に残す、選んだ買い方の組と金額と、オッズが無くて組を出せなかった買い方。
 *   {bets: {id: {k: 券種, t: [[組, 円], …]}} か null, skip: [id, …] か null}
 * savePrediction（_predFields）が予想を残す時に呼ぶ。締切までは予想と一緒に書き換わり、締切の後は変わらない。
 */
function _labRecordFor(pred, sid, rn) {
  var odds = typeof getOddsForRace === 'function' ? getOddsForRace(sid, rn) : null;
  var plan = _labPlanFor(pred, odds, sid, rn);
  if (!plan) return { bets: null, skip: null, m: null, cm: null };
  var out = {},
    skip = [],
    n = 0;
  plan.rows.forEach(function (r) {
    if (!r.tickets.length) {
      if (r.src.noOdds) skip.push(r.s.id);
      return;
    }
    out[r.s.id] = {
      k: r.s.kind,
      t: r.tickets.map(function (t) {
        return [_labNormCombo(r.s.kind, t.combo), t.yen];
      }),
    };
    n++;
  });
  return {
    bets: n ? out : null,
    skip: skip.length ? skip : null,
    m: _labMarks(pred, plan.sel),
    cm: _labCloseMin(sid, rn),
  };
}
/** 履歴に残す、選んだ買い方の組と金額。{id: {k: 券種, t: [[組, 円], …]}}。組の無い買い方は入れない。無ければ null。 */
function _labBetsFor(pred, sid, rn) {
  return _labRecordFor(pred, sid, rn).bets;
}

// ─── 2026-12-15: 全レースを同じ条件で比べる ──────────────────────────────────
//   利用者の依頼「それだといいのかの比較ができない」→「作って」。上の lab_bets は、アプリを開いている間に取れた
//   オッズで組を出すので、買い方ごとに数えるレースがばらばらだった。そこで:
//   - 予想を残す時に、組を作り直すのに要る印（確率・2着3着の強さ・コース）と、選んだ買い方・予算を lab_m に、
//     締切の分を lab_cm に残す（_labRecordFor → critical の _predFields）。
//   - サーバー（cloudflare-worker/lab_odds.js）が、締切 2〜6 分前の全レースのオッズを 5 分ごとに控えている。
//     締切の後に _labArchivePass がそれを読み（/api/lab-odds）、締切の時点の予想とそのオッズで、選んだ買い方を
//     全部同じレースで組にする（lab_bets2。組が無い買い方も「買わなかった」として入れる）。lab_m は消す。
//   - 結果が出たら critical の _labJudge2 が lab_res2 = {id: [投資, 払戻, 的中]} を付け、成績タブが数える。
//     サーバーにオッズが無かったレースは lab_na（どの買い方にも数えない）。

// 予想の印を小さく残す。{fm, m: [[艇, 確率, s2, s3, コース], …], ids, b}
function _labMarks(pred, sel) {
  if (!pred || !Array.isArray(pred.marks) || !pred.marks.length || !sel) return null;
  var r = function (v, d) {
    return Number.isFinite(v) ? +(+v).toFixed(d) : null;
  };
  var m = pred.marks.map(function (k) {
    var c = k.fc != null ? k.fc : k.course;
    return [k.boat, r(k.prob, 6), r(k.s2, 4), r(k.s3, 4), Number.isFinite(+c) ? +c : null];
  });
  return { fm: pred.marks[0].fm === 1 ? 1 : 0, m: m, ids: sel.ids.slice(), b: sel.budget || 0 };
}
// 残した印 → buildTrifectaProbDist に渡せる印
function _labMarksBack(lm) {
  return (lm && Array.isArray(lm.m) ? lm.m : []).map(function (a, i) {
    var k = { boat: a[0], prob: a[1] || 0 };
    if (a[2] != null) k.s2 = a[2];
    if (a[3] != null) k.s3 = a[3];
    if (a[4] != null) k.course = a[4];
    if (i === 0) k.fm = lm.fm;
    return k;
  });
}
// 締切の分（epoch 分）。番組表に締切が無ければ null
function _labCloseMin(sid, rn) {
  if (typeof programData === 'undefined' || !programData || typeof _closedAtMs !== 'function') return null;
  var pg = programData[sid] && programData[sid][rn];
  var ms = pg ? _closedAtMs(pg.race_closed_at) : null;
  return ms == null ? null : Math.round(ms / 60000);
}
// サーバーがそのレースのオッズを取った回の分（cloudflare-worker/lab_odds.js の labTickFor と同じ。5 分ごと、分 % 5 = 2）
function _labTickFor(cm) {
  var e = cm - 1;
  return e - ((((e - 2) % 5) + 5) % 5);
}
// 控えのオッズ → labPicks のオッズの形
function _labServerOdds(r) {
  return { win: r.w || null, exacta: r.x || null, quinella: r.q || null, trifecta: r.t || null, trio: r.r || null };
}
var LAB_ODDS_KEY_OF = { win: 'w', ex: 'x', qu: 'q', tri: 't', trio: 'r' };
/**
 * 締切の時点の予想（lab_m）と控えのオッズで、選んだ買い方の組と金額。{id: {k: 券種, t: [[組, 円], …]}}。
 * 組の無い買い方も t = [] で入れる（そのレースは「買わなかった」として数える）。オッズを使う買い方の券種の
 * オッズが控えに無ければ null（そのレースは数えない）。
 */
function _labFairBets(lm, r) {
  if (!lm || !Array.isArray(lm.ids) || !lm.ids.length || !r || typeof buildTrifectaProbDist !== 'function') return null;
  var need = false;
  lm.ids.forEach(function (id) {
    var s = _labStrategy(id);
    if (s && s.odds && !r[LAB_ODDS_KEY_OF[s.kind]]) need = true;
  });
  if (need) return null;
  var dist;
  try {
    dist = buildTrifectaProbDist(_labMarksBack(lm));
  } catch (_) {
    return null;
  }
  var plan = labPlan(lm.ids, labPicks(dist, _labServerOdds(r)), lm.b || 0);
  var out = {};
  plan.rows.forEach(function (row) {
    out[row.s.id] = {
      k: row.s.kind,
      t: row.tickets.map(function (t) {
        return [_labNormCombo(row.s.kind, t.combo), t.yen];
      }),
    };
  });
  return out;
}

var _labArchiveBusy = false,
  _labArchiveAt = 0;
var LAB_ARCHIVE_DAYS = 14; // サーバーの控えが残る日数（lab_odds.js の LAB_ODDS_TTL_SEC。2026-12-20 に 3 → 14 日）

/**
 * 締切を過ぎて lab_m が残っているレースを、サーバーの控えのオッズで組にする（lab_bets2）。
 * 結果がもう付いていれば、その払戻（lab_pay）で判定する（lab_res2）。変えた件数を返す。1 分に 1 回まで。
 * @param {{force?: boolean, fetch?: Function, now?: number}=} opt
 */
async function _labArchivePass(opt) {
  opt = opt || {};
  var now = opt.now || Date.now();
  if (_labArchiveBusy || (!opt.force && now - _labArchiveAt < 60000)) return 0;
  var base = typeof WORKER_BASE !== 'undefined' && WORKER_BASE ? WORKER_BASE : '';
  var f = opt.fetch || (typeof fetch === 'function' ? fetch : null);
  if (!base || !f || typeof safeParse !== 'function') return 0;
  _labArchiveBusy = true;
  _labArchiveAt = now;
  try {
    var nowMin = Math.floor(now / 60000);
    var keyOf = function (/** @type {any} */ h) {
      return h.date + '_' + parseInt(h.stadium) + '_' + parseInt(h.race);
    };
    // 締切から 2 分（サーバーが書き終える）より後で、控えが残っているもの
    var todo = safeParse('boatrace_history', []).filter(function (/** @type {any} */ h) {
      return (
        h &&
        h.lab_m &&
        h.lab_cm &&
        /^\d{8}$/.test(String(h.date)) &&
        nowMin >= h.lab_cm + 2 &&
        nowMin - h.lab_cm < LAB_ARCHIVE_DAYS * 1440 - 60
      );
    });
    if (!todo.length) return 0;
    // 日ごとに、要る回の分をまとめて読む（締切の時刻が後から動いた時のため、前後 2 回も）
    var byDay = {};
    todo.forEach(function (/** @type {any} */ h) {
      var t = _labTickFor(h.lab_cm);
      var d = byDay[h.date] || (byDay[h.date] = {});
      [0, -5, 5, -10, 10].forEach(function (o) {
        d[t + o] = 1;
      });
    });
    var docs = {},
      okDay = {};
    for (var day in byDay) {
      var ticks = Object.keys(byDay[day]);
      docs[day] = {};
      okDay[day] = true;
      for (var i = 0; i < ticks.length; i += 40) {
        try {
          var res = await f(base + '/api/lab-odds?hd=' + day + '&t=' + ticks.slice(i, i + 40).join(','));
          if (!res || !res.ok) {
            okDay[day] = false;
            continue;
          }
          var j = await res.json();
          Object.assign(docs[day], (j && j.docs) || {});
        } catch (_) {
          okDay[day] = false;
        }
      }
    }
    var findRace = function (/** @type {any} */ h) {
      var t = _labTickFor(h.lab_cm),
        k = parseInt(h.stadium) + '-' + parseInt(h.race),
        alt = null;
      var list = [0, -5, 5, -10, 10];
      for (var x = 0; x < list.length; x++) {
        var doc = docs[h.date] && docs[h.date][t + list[x]];
        var r = doc && doc.r && doc.r[k];
        if (!r) continue;
        if (r.c === h.lab_cm) return r;
        if (!alt) alt = r;
      }
      return alt;
    };
    var plans = {};
    todo.forEach(function (/** @type {any} */ h) {
      var r = findRace(h);
      if (!r) {
        // 読めた日で、締切から 15 分たっても無い = サーバーが取れなかった
        if (okDay[h.date] && nowMin >= h.lab_cm + 15) plans[keyOf(h)] = { na: 1, m: h.lab_m };
        return;
      }
      var b2 = _labFairBets(h.lab_m, r);
      plans[keyOf(h)] = b2 ? { b2: b2, m: h.lab_m } : { na: 2, m: h.lab_m };
    });
    if (!Object.keys(plans).length) return 0;
    // 読み書きは最後に 1 回（読んでから書くまで await を挟まない）。待つ間に印が作り直された行は触らない
    var history = safeParse('boatrace_history', []),
      n = 0;
    history.forEach(function (/** @type {any} */ h) {
      var p = h && h.lab_m && plans[keyOf(h)];
      if (!p || JSON.stringify(p.m) !== JSON.stringify(h.lab_m)) return;
      delete h.lab_m;
      delete h.lab_cm;
      if (p.na) {
        h.lab_na = p.na;
        delete h.lab_bets2;
        delete h.lab_res2;
      } else {
        delete h.lab_na;
        h.lab_bets2 = p.b2;
        var r2 = h.lab_pay && typeof _labJudge2 === 'function' ? _labJudge2(p.b2, h.lab_pay) : null;
        if (r2) h.lab_res2 = r2;
        else delete h.lab_res2;
      }
      delete h.lab_pay;
      n++;
    });
    if (n && typeof safeSet === 'function') safeSet('boatrace_history', history);
    return n;
  } finally {
    _labArchiveBusy = false;
  }
}

/** 買い方の名前（成績タブが使う）。知らない id はそのまま。 */
function labStrategyLabel(id) {
  var s = _labStrategy(id);
  return s ? s.label : String(id);
}

function _labEsc(x) {
  return typeof escText === 'function' ? escText(x) : String(x).replace(/[&<>"']/g, '');
}

/**
 * 終わったレースの詳細に出す欄（2026-12-29）。記録した組だけを出す。
 *   前は表示のたびに今の設定とオッズで組を作り直していたので、成績が数えた組と違う組が出ていた（記録の印には 2 着・3 着の
 *   強さが無く、オッズも締切の後のものになる）。
 * @param {{b2?: Object, b1?: Object, wait?: boolean, na?: number}|null|undefined} rec - _findLockedPred の lab
 */
function _renderLabRecord(rec) {
  if (!rec) return '';
  var bets = rec.b2 || (rec.wait || rec.na ? null : rec.b1);
  var h =
    '<div style="margin-top:12px;padding:8px;background:rgba(25,118,210,0.06);border-left:3px solid var(--accent);border-radius:6px">' +
    '<div class="bet-label" style="color:var(--accent)">🧪 裏ページで選んだ買い方 <span style="font-size:11px;color:var(--text-dim);font-weight:400">締切の時点の記録</span></div>';
  var note = '';
  if (rec.wait) note = '締切前のオッズを読み込むと、成績で数える組が出ます（1〜2 分）。';
  else if (rec.na) note = '締切前のオッズが取れなかったので、成績では数えません。';
  else if (!bets) return '';
  var total = 0;
  Object.keys(bets || {}).forEach(function (id) {
    var b = bets[id];
    if (!b || !Array.isArray(b.t)) return;
    h += '<div style="font-size:12px;font-weight:700;margin-top:6px">' + _labEsc(labStrategyLabel(id)) + '</div>';
    if (!b.t.length) h += '<div style="font-size:11px;color:var(--text-dim)">このレースは該当なし</div>';
    else {
      h += '<div class="bet-combos">';
      b.t.forEach(function (/** @type {any} */ t) {
        total += +t[1] || 0;
        h +=
          '<span class="bet-chip">' +
          _labEsc(b.k === 'win' ? t[0] + '号艇' : t[0]) +
          '<span style="font-size:11px;color:var(--accent);font-weight:700;margin-left:4px">¥' +
          (+t[1] || 0).toLocaleString() +
          '</span></span>';
      });
      h += '</div>';
    }
  });
  if (bets) note = '合計 ¥' + total.toLocaleString() + (rec.b2 ? '。成績タブはこの組で数えます。' : '。');
  return h + '<div style="font-size:11px;color:var(--text-dim);margin-top:6px">' + note + '</div></div>';
}

/** レース詳細の買い目の下に出す欄。選びが無ければ ''。終わったレースは記録した組を出す（_renderLabRecord）。 */
function _renderLabPicks(pred, raceOdds) {
  if (pred && pred.locked) return _renderLabRecord(pred.lab);
  var plan = _labPlanFor(pred, raceOdds);
  if (!plan) return '';
  var sel = plan.sel;
  if (!plan.rows.length) return '';
  var esc = _labEsc;
  var h =
    '<div style="margin-top:12px;padding:8px;background:rgba(25,118,210,0.06);border-left:3px solid var(--accent);border-radius:6px">' +
    '<div class="bet-label" style="color:var(--accent)">🧪 裏ページで選んだ買い方 <span style="font-size:11px;color:var(--text-dim);font-weight:400">' +
    (sel.budget > 0 ? '予算 ¥' + sel.budget.toLocaleString() + ' を割り振り' : '予算なし（1点100円）') +
    '</span></div>';
  plan.rows.forEach(function (r) {
    h += '<div style="font-size:12px;font-weight:700;margin-top:6px">' + esc(r.s.label) + '</div>';
    if (r.tickets.length) {
      h += '<div class="bet-combos">';
      r.tickets.forEach(function (t) {
        h +=
          '<span class="bet-chip">' +
          esc(LAB_KIND_LABEL[r.s.kind] === '単勝' ? t.combo + '号艇' : t.combo) +
          ' <span class="fs-9 c-dim">' +
          (t.prob * 100).toFixed(1) +
          '%</span><span style="font-size:11px;color:var(--accent);font-weight:700;margin-left:4px">¥' +
          t.yen.toLocaleString() +
          '</span></span>';
      });
      h += '</div>';
    }
    if (r.note) h += '<div style="font-size:11px;color:var(--text-dim)">' + esc(r.note) + '</div>';
  });
  h +=
    '<div style="font-size:11px;color:var(--text-dim);margin-top:6px">合計 ¥' +
    plan.total.toLocaleString() +
    '。結果が出たら成績タブで数えます。どれも過去の検証で回収率は 1 未満です（裏ページの表）。参考としてお使いください。</div></div>';
  return h;
}

globalThis._renderLabPicks = _renderLabPicks;
globalThis.labPicks = labPicks;
globalThis.labAllocate = labAllocate;
globalThis.labPlan = labPlan;
globalThis._labBetsFor = _labBetsFor;
globalThis._labRecordFor = _labRecordFor;
globalThis._labNeedOdds = _labNeedOdds;
globalThis._labOddsFresh = _labOddsFresh;
globalThis._labNormCombo = _labNormCombo;
globalThis.labStrategyLabel = labStrategyLabel;
globalThis._labArchivePass = _labArchivePass;
globalThis._labFairBets = _labFairBets;
globalThis._labTickFor = _labTickFor;
