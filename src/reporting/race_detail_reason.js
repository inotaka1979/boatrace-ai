// 2026-12-17: レース詳細の「予想の根拠」。「推奨買い目」の欄の代わりに出す（利用者の依頼）。
//   REST_DETAIL（詳細を開いた時だけ読む）。通信しない。
//
// 何を根拠とするか（予想の作り方そのものから出す。作り話をしない）:
//   1 着の確率は、集計 (formDB) がある時、95% が学習の層 L2（艇ごとに「重み × 項目」の和 = ロジット → softmax）で決まる
//   （predict_race.js の blendL1L2。L1 = ルールの採点は 5%）。ロジットの差がそのまま確率の差になるので、
//   各艇の「重み × 項目」を、読める単位（コース・選手の力・モーター・展示タイム…）にまとめて足し、
//   ◎の艇と、ほかの艇の平均との差が大きい順に出す（正 = 強み、負 = 不安）。○の艇は、◎より上の単位を出す。
//   重みは l2weights（端末で使っている重み）、コースの事前分布は COURSE_LOG_PRIOR（l2Predict と同じ）。
//   集計が無い（L2 を使わない）時は、L1 の採点の理由（score_boat.js の reasons / risks）を出す。
//
// 呼出: html = _renderRaceReason({ pred, livePred, race, preview, label, locked })
//   pred = 画面に出している予想（締切の時点の予想・直前予想・番組予想）。livePred = 今の予想（l2base を持つもの）。

'use strict';

// 項目（src/utils/features.js の FEATURE_PIPELINE の name）→ 読める単位。venue01〜24 は「コース」（場 × コースの定数）
var REASON_GROUP_OF = {
  // コース（そのコースの定数・場のコースの強さ）
  one: 'course',
  courseNorm: 'course',
  stadCWR: 'course',
  vcWin: 'course',
  vcTop2: 'course',
  vcTop3: 'course',
  // 選手の力（全体）
  natWinPct: 'racer',
  classNorm: 'racer',
  localWinPct: 'racer',
  localTop2Pct: 'racer',
  natTop2: 'racer',
  natTop3: 'racer',
  localTop3: 'racer',
  localNone: 'racer',
  ageNorm: 'racer',
  formScore: 'racer',
  recentWinRate: 'racer',
  classFieldSpread: 'racer',
  pairwiseH2H: 'racer',
  rsN: 'racer',
  rsRes: 'racer',
  rlN: 'racer',
  rlRes: 'racer',
  racerRating: 'racer',
  racerNone: 'racer',
  // その選手の、そのコースでの成績
  racerCWR: 'racerCourse',
  rcN: 'racerCourse',
  rcWin: 'racerCourse',
  rcTop2: 'racerCourse',
  rcTop3: 'racerCourse',
  rcFin: 'racerCourse',
  racerRatingCourse: 'racerCourse',
  // 今節
  serN: 'series',
  serRes: 'series',
  serEx: 'series',
  serWin: 'series',
  serNone: 'series',
  // モーター・ボート
  motorRate: 'motor',
  motorNone: 'motor',
  boatRate: 'motor',
  mtN: 'motor',
  mtRes: 'motor',
  mtTop2: 'motor',
  mtEx: 'motor',
  mtN30: 'motor',
  mtRes30: 'motor',
  mtNone: 'motor',
  motorRating: 'motor',
  motorFieldRank: 'motor',
  // 展示タイム
  etRankNorm: 'exhibit',
  etComp: 'exhibit',
  exDiff: 'exhibit',
  exNone: 'exhibit',
  // スタート
  stRankNorm: 'start',
  avgStAdv: 'start',
  exSt: 'start',
  exStF: 'start',
  exStNone: 'start',
  rcSt: 'start',
  rcStNone: 'start',
  rsSt: 'start',
  rlSt: 'start',
  rlStNone: 'start',
  serSt: 'start',
  // フライング・出遅れ
  fCount: 'flying',
  lCount: 'flying',
  rsF: 'flying',
  rlF: 'flying',
  // 隣の艇との比べ
  stAdvIn: 'neighbors',
  stAdvOut: 'neighbors',
  stAdvC1: 'neighbors',
  inRating: 'neighbors',
  outSt: 'neighbors',
  exStAdvIn: 'neighbors',
  exStAdvOut: 'neighbors',
  c1St: 'neighbors',
  c1Rating: 'neighbors',
  nInSlow: 'neighbors',
  // 風・波・水面
  windCourse: 'weather',
  wind: 'weather',
  windTail: 'weather',
  windCross: 'weather',
  wave: 'weather',
  temp: 'weather',
  waterTemp: 'weather',
  weatherNo: 'weather',
  wxNone: 'weather',
  windTable: 'weather',
  waveCourse: 'weather',
  tidePhaseCourse: 'weather',
  // 進入の動き
  courseMoved: 'entry',
  mvAny: 'entry',
  mvN: 'entry',
  mvDir: 'entry',
  // 体重・チルト
  weightZ: 'body',
  weightAdjust: 'body',
  tiltAlign: 'body',
  tiltRaw: 'body',
};
// 強み・不安として出す差の下限（ロジット。0.2 ≒ 1 着のオッズ比 1.22 倍）
var REASON_MIN_DIFF = 0.2;

function _reasonGroupOf(name) {
  if (/^venue\d\d$/.test(name)) return 'course';
  return REASON_GROUP_OF[name] || null;
}

// 1 艇ぶんの「単位ごとのロジットへの寄与」。base = l2BaseOf の形 { mode, course, x }
function _reasonContrib(base) {
  if (!base || !Array.isArray(base.x) || typeof FEATURE_PIPELINE === 'undefined') return null;
  var w = typeof l2weights !== 'undefined' && l2weights && l2weights.length ? l2weights : null;
  if (!w) return null;
  var c = base.course >= 1 && base.course <= 6 ? base.course : 1;
  var off = L2_HEAD + ((base.mode === 1 ? 6 : 0) + (c - 1)) * L2_NB;
  var out = { course: typeof COURSE_LOG_PRIOR !== 'undefined' ? COURSE_LOG_PRIOR[c - 1] || 0 : 0 };
  // 先頭の 4 個（1・朝・0・コース ÷ 6。l2Expand）もコースの定数
  var head = [1, base.mode === 1 ? 1 : 0, 0, c / 6];
  for (var h = 0; h < head.length; h++) out.course += head[h] * (w[h] || 0);
  for (var i = 0; i < base.x.length && i < FEATURE_PIPELINE.length; i++) {
    var v = base.x[i];
    if (!v) continue;
    var g = _reasonGroupOf(FEATURE_PIPELINE[i].name) || 'other';
    out[g] = (out[g] || 0) + v * (w[off + i] || 0);
  }
  return out;
}

// 予想の根拠（データ）。表示しない時は null。
//   { kind: 'l2', top: { boat, prob, plus: [{g, d}], minus: [{g, d}] }, second: { boat, prob, over: [{g, d}] } | null }
//   { kind: 'l1', top: { boat, prob, reasons, risks } }
//   { kind: 'changed' } … 締切の時点の◎と、今のデータでの◎が違う（根拠を出せない）
function _raceReasonData(pred, livePred) {
  if (!pred || !Array.isArray(pred.marks) || !pred.marks.length) return null;
  var top = pred.marks[0];
  var second = pred.marks[1] || null;
  var src = livePred || pred;
  var zOn = typeof TUNING !== 'undefined' && TUNING.PREDICTION && TUNING.PREDICTION.ENABLE_ZSCORE;
  var canL2 =
    src.formOk && Array.isArray(src.l2base) && Array.isArray(src.l2boats) && src.l2base.length === src.l2boats.length;
  if (canL2 && !zOn) {
    var srcTop = src.marks && src.marks[0] ? src.marks[0].boat : null;
    if (srcTop !== top.boat) return { kind: 'changed' };
    var byBoat = {};
    for (var i = 0; i < src.l2boats.length; i++) byBoat[src.l2boats[i]] = _reasonContrib(src.l2base[i]);
    var me = byBoat[top.boat];
    if (!me) return null;
    var groups = {};
    Object.keys(byBoat).forEach(function (b) {
      Object.keys(byBoat[b] || {}).forEach(function (g) {
        groups[g] = true;
      });
    });
    var others = Object.keys(byBoat).filter(function (b) {
      return +b !== top.boat && byBoat[b];
    });
    var diffs = Object.keys(groups)
      .filter(function (g) {
        return g !== 'other';
      })
      .map(function (g) {
        var avg = 0;
        others.forEach(function (b) {
          avg += byBoat[b][g] || 0;
        });
        avg = others.length ? avg / others.length : 0;
        return { g: g, d: (me[g] || 0) - avg };
      });
    var plus = diffs
      .filter(function (x) {
        return x.d >= REASON_MIN_DIFF;
      })
      .sort(function (a, b) {
        return b.d - a.d;
      })
      .slice(0, 3);
    // 差がみな小さい時は、いちばん大きい単位だけ出す（◎になった理由が 1 つも出ないことを避ける）
    if (!plus.length) {
      var best = diffs.slice().sort(function (a, b) {
        return b.d - a.d;
      })[0];
      if (best && best.d > 0) plus = [best];
    }
    var minus = diffs
      .filter(function (x) {
        return x.d <= -REASON_MIN_DIFF;
      })
      .sort(function (a, b) {
        return a.d - b.d;
      })
      .slice(0, 2);
    var sec = null;
    if (second && byBoat[second.boat]) {
      var you = byBoat[second.boat];
      var over = Object.keys(groups)
        .filter(function (g) {
          return g !== 'other';
        })
        .map(function (g) {
          return { g: g, d: (you[g] || 0) - (me[g] || 0) };
        })
        .filter(function (x) {
          return x.d >= REASON_MIN_DIFF;
        })
        .sort(function (a, b) {
          return b.d - a.d;
        })
        .slice(0, 2);
      if (over.length) sec = { boat: second.boat, prob: second.prob, over: over };
    }
    return { kind: 'l2', top: { boat: top.boat, prob: top.prob, plus: plus, minus: minus }, second: sec };
  }
  // 集計が無い（L1 だけの予想）: L1 の採点の理由
  var l1 = (src.marks || []).find(function (m) {
    return m && m.boat === top.boat;
  });
  var reasons = l1 && Array.isArray(l1.reasons) ? l1.reasons.slice(0, 3) : [];
  var risks = l1 && Array.isArray(l1.risks) ? l1.risks.slice(0, 2) : [];
  if (!reasons.length && !risks.length) return null;
  return { kind: 'l1', top: { boat: top.boat, prob: top.prob, reasons: reasons, risks: risks } };
}

function _reasonStStr(st) {
  var v = parseFloat(st);
  if (!Number.isFinite(v)) return '';
  var s = '.' + String(Math.round(Math.abs(v) * 100)).padStart(2, '0');
  return v < 0 ? 'F' + s : s;
}

// 単位の名前（その艇の値を添える）。数は番組表・展示の値から作る（外から来た文字列は escText を通す）
function _reasonLabel(g, boat, ctx) {
  var b =
    (ctx.race && Array.isArray(ctx.race.boats) ? ctx.race.boats : []).find(function (x) {
      return x && x.racer_boat_number === boat;
    }) || {};
  var pv = ctx.preview && ctx.preview.boats ? ctx.preview.boats[String(boat)] || null : null;
  var m =
    (ctx.src && Array.isArray(ctx.src.marks) ? ctx.src.marks : []).find(function (x) {
      return x && x.boat === boat;
    }) || {};
  var base = ctx.baseOf ? ctx.baseOf(boat) : null;
  var c = base ? base.course : m.course || boat;
  var num = function (v) {
    var n = parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  };
  var xv = function (name) {
    if (!base || typeof FEATURE_PIPELINE === 'undefined') return NaN;
    for (var i = 0; i < FEATURE_PIPELINE.length; i++) if (FEATURE_PIPELINE[i].name === name) return base.x[i];
    return NaN;
  };
  switch (g) {
    case 'course': {
      var vw = xv('vcWin');
      return (
        (c === 1 ? '1コース（イン）' : c + 'コース') +
        (vw > 0 ? '<span class="c-dim">（この場の1着率 ' + Math.round(vw * 100) + '%）</span>' : '')
      );
    }
    case 'racer': {
      var nw = num(b.racer_national_top_1_percent);
      var cls = typeof CLASS_NAME !== 'undefined' ? CLASS_NAME[b.racer_class_number] : '';
      return (
        '選手の力' +
        (nw > 0 ? '<span class="c-dim">（全国勝率 ' + nw.toFixed(2) + (cls ? '・' + cls : '') + '）</span>' : '')
      );
    }
    case 'racerCourse': {
      var rw = xv('rcWin');
      return (
        c + 'コースでの成績' + (rw > 0 ? '<span class="c-dim">（1着率 ' + Math.round(rw * 100) + '%）</span>' : '')
      );
    }
    case 'series':
      return '今節の成績';
    case 'motor': {
      var mr = num(b.racer_assigned_motor_top_2_percent);
      return 'モーター' + (mr > 0 ? '<span class="c-dim">（2連率 ' + mr.toFixed(1) + '%）</span>' : '');
    }
    case 'exhibit': {
      var et = pv ? num(pv.racer_exhibition_time) : 0;
      return (
        '展示タイム' +
        (et > 0
          ? '<span class="c-dim">（' +
            et.toFixed(2) +
            (m.etRank != null && m.etRank < 5 ? '・' + (m.etRank + 1) + '位' : '') +
            '）</span>'
          : '')
      );
    }
    case 'start': {
      var st = pv && pv.racer_start_timing != null ? _reasonStStr(pv.racer_start_timing) : '';
      if (st) return 'スタート<span class="c-dim">（展示ST ' + st + '）</span>';
      var avg = num(b.racer_average_start_timing);
      return 'スタート' + (avg > 0 ? '<span class="c-dim">（平均ST ' + avg.toFixed(2) + '）</span>' : '');
    }
    case 'flying': {
      var f = num(b.racer_flying_count),
        l = num(b.racer_late_count != null ? b.racer_late_count : b.racer_late_start_count_in_current_term);
      return f > 0 || l > 0
        ? 'フライング・出遅れ<span class="c-dim">（F' + f + '・L' + l + '）</span>'
        : 'フライングなし';
    }
    case 'neighbors':
      return '隣の艇との比べ<span class="c-dim">（スタートや強さ）</span>';
    case 'weather': {
      var wx = ctx.preview ? ctx.preview.weather || ctx.preview : null;
      var ws = wx ? num(wx.wind_speed != null ? wx.wind_speed : wx.race_wind) : 0;
      var wh = wx ? num(wx.wave_height != null ? wx.wave_height : wx.race_wave) : 0;
      return '風・波' + (ws > 0 || wh > 0 ? '<span class="c-dim">（風' + ws + 'm・波' + wh + 'cm）</span>' : '');
    }
    case 'entry': {
      // その艇が枠と違うコースに入った時（courseMoved）は、枠 → コースを添える（枠 = コース + mvDir × 3）
      var fr = xv('courseMoved') === 1 ? c + Math.round((xv('mvDir') || 0) * 3) : 0;
      return fr && fr !== c ? '進入<span class="c-dim">（' + fr + '枠→' + c + 'コース）</span>' : '進入の動き';
    }
    case 'body':
      return '体重・チルト';
  }
  return escText(g);
}

function _reasonBoatHead(mark, boat, prob, ctx) {
  var b =
    (ctx.race && Array.isArray(ctx.race.boats) ? ctx.race.boats : []).find(function (x) {
      return x && x.racer_boat_number === boat;
    }) || {};
  var nm = (b.racer_name || '').split(/\s|\u3000/)[0];
  return (
    '<b>' +
    mark +
    '</b> ' +
    boatBadge(boat) +
    ' ' +
    escText(nm) +
    (Number.isFinite(prob) ? ' <span class="c-dim">1着 ' + Math.round(prob * 100) + '%</span>' : '')
  );
}

function _renderRaceReason(ctx) {
  var pred = ctx.pred;
  var src = ctx.livePred || pred;
  var data = _raceReasonData(pred, ctx.livePred);
  var html =
    '<div style="font-weight:700;font-size:14px;color:var(--accent);margin-bottom:8px">予想の根拠' +
    (ctx.label
      ? ' <span style="font-size:11px;color:var(--text-dim);font-weight:400">★' + escText(ctx.label) + 'ベース</span>'
      : '') +
    '</div>';
  var body = '<div class="reason-body" style="font-size:13px;line-height:20px">';
  if (!data) {
    return (
      html +
      body +
      '<div class="c-dim" style="font-size:12px">この予想の根拠は出せません（予想の材料が足りません）</div></div>'
    );
  }
  if (data.kind === 'changed') {
    return (
      html +
      body +
      '<div class="c-dim" style="font-size:12px">締切の後にデータが変わり、今の計算では◎が別の艇になるため、根拠は出せません</div></div>'
    );
  }
  var idx = {};
  if (Array.isArray(src.l2boats))
    src.l2boats.forEach(function (bn, i) {
      idx[bn] = i;
    });
  var lctx = {
    race: ctx.race,
    preview: ctx.preview,
    src: src,
    baseOf: function (bn) {
      return idx[bn] != null && Array.isArray(src.l2base) ? src.l2base[idx[bn]] : null;
    },
  };
  var t = data.top;
  body += '<div>' + _reasonBoatHead('◎', t.boat, t.prob, lctx) + '</div>';
  if (data.kind === 'l2') {
    var lab = function (list, bn) {
      return list
        .map(function (x) {
          return _reasonLabel(x.g, bn, lctx);
        })
        .join('、');
    };
    if (t.plus.length) body += '<div>・強み: ' + lab(t.plus, t.boat) + '</div>';
    if (t.minus.length) body += '<div>・不安: ' + lab(t.minus, t.boat) + '</div>';
    if (data.second) {
      var s = data.second;
      body +=
        '<div style="margin-top:4px">' +
        _reasonBoatHead('○', s.boat, s.prob, lctx) +
        '</div><div>・◎より上: ' +
        lab(s.over, s.boat) +
        '</div>';
    }
    body +=
      '<div class="c-dim" style="font-size:11px;margin-top:4px">AI の計算（学習した重み）で、ほかの艇との差が大きかった項目です</div>';
  } else {
    if (t.reasons.length)
      body +=
        '<div>・強み: ' +
        t.reasons
          .map(function (r) {
            return escText(r);
          })
          .join('、') +
        '</div>';
    if (t.risks.length)
      body +=
        '<div>・不安: ' +
        t.risks
          .map(function (r) {
            return escText(r);
          })
          .join('、') +
        '</div>';
    body += '<div class="c-dim" style="font-size:11px;margin-top:4px">選手の集計が届く前の、簡易な採点の理由です</div>';
  }
  return html + body + '</div>';
}

globalThis.REASON_GROUP_OF = REASON_GROUP_OF;
globalThis._reasonGroupOf = _reasonGroupOf;
globalThis._reasonContrib = _reasonContrib;
globalThis._raceReasonData = _raceReasonData;
globalThis._renderRaceReason = _renderRaceReason;
