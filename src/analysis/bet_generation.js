// Analysis 層: 確率分布 → 買い目の変換。EV/Kelly 選択、Plackett–Luce 分布構築、
// オッズ乖離、穴候補抽出、method 別 (ev/prob/box/formation) 買い目生成。
//
// PR-2 (2026-07-26): assets/app.js / assets/worker_predictor.js に二重に存在して
// いた手動コピーを撲滅するため src 化。build/build.mjs が IIFE bundle して
//   /* BUILD:ANALYSIS_BET_GENERATION:START */ ... :END */
// に注入し、worker twin sources にも登録されるため worker_predictor.js の
// WORKER_TWIN_SYNCED 領域へ自動同期される（手動コピー禁止）。
// split_app.py の REST_ONLY_BUILD_MARKERS 登録済 → critical bundle には載せない。
//
// 依存 (globalThis 経由): TUNING / _plackettLuceTrifectaProb / _plackettLuceExactaProb
//
// Public: selectBetsByEV / calcOddsDivergence / ORDER_MODEL / placeScores / buildTrifectaProbDist /
//         buildExactaProbDist / _pickAnaCandidates / resolveBetMethod / generateBetsV2

'use strict';

/**
 * EV ベースで買い目を選定。
 * @param probs   {Object<combo, prob>}
 * @param odds    {Object<combo, odds>}
 * @param opt     {evMin, maxBets, kellyFrac, bankroll}
 * @returns       Array<{combo, ev, prob, odds, stakeRatio, stakeYen}>
 */
function selectBetsByEV(probs, odds, opt) {
  opt = opt || {};
  var K = typeof TUNING !== 'undefined' && TUNING.KELLY ? TUNING.KELLY : {};
  var evMin = opt.evMin != null ? opt.evMin : 1.15;
  var maxBets = opt.maxBets != null ? opt.maxBets : 8;
  var kellyFrac = opt.kellyFrac != null ? opt.kellyFrac : K.DEFAULT_FRAC != null ? K.DEFAULT_FRAC : 0.25;
  var bankroll = opt.bankroll != null ? opt.bankroll : 10000;
  if (!probs || !odds) return [];
  var rankedAll = Object.keys(probs)
    .filter(function (k) {
      return odds[k] && probs[k] > 0;
    })
    .map(function (k) {
      return { combo: k, prob: probs[k], odds: odds[k], ev: probs[k] * odds[k] };
    })
    .filter(function (b) {
      return b.ev >= evMin;
    })
    .sort(function (a, b) {
      return b.ev - a.ev;
    });
  // P1-A6: 高EV案件は厳選するほど ROI が安定する（プロの定石）。
  //   平均 EV が高いほど maxBets を圧縮（既存 maxBets を上限としつつ更に絞る）
  var avgEv = rankedAll.length
    ? rankedAll.reduce(function (s, b) {
        return s + b.ev;
      }, 0) / rankedAll.length
    : 0;
  var dynMaxBets = avgEv >= 1.35 ? 3 : avgEv >= 1.25 ? 5 : avgEv >= 1.2 ? 7 : maxBets;
  var ranked = rankedAll.slice(0, Math.min(maxBets, dynMaxBets));
  // Kelly: f* = (b·p - q) / b, ただし b = odds-1, q = 1-p
  ranked.forEach(function (b) {
    var bn = b.odds - 1;
    if (bn <= 0) {
      b.stakeRatio = 0;
      return;
    }
    var f = (bn * b.prob - (1 - b.prob)) / bn;
    b.stakeRatio = Math.max(0, f * kellyFrac);
  });
  // PB-9: 排他事象 Kelly — 同一レース内 3連単 N 点は最大 1 点しか当たらない。
  //       単純合計 ∑f_i は資金全投入を超えうるため、上限 MAX_STAKE_RATIO（=0.05）
  //       を超えたら比例縮小。
  var sumRatio = ranked.reduce(function (s, b) {
    return s + (b.stakeRatio || 0);
  }, 0);
  var maxRatio = K.MAX_STAKE_RATIO != null ? K.MAX_STAKE_RATIO : 0.05;
  if (sumRatio > maxRatio && sumRatio > 0) {
    var scale = maxRatio / sumRatio;
    ranked.forEach(function (b) {
      b.stakeRatio *= scale;
    });
  }
  // S-04 FIX (2026-07-26): 「賭けない」を出力できるようにする。旧 Math.max(100,...)
  //   は f*≈0 の買い目にも ¥100 を強制していた。Kelly の「賭けない」結論を尊重し、
  //   MIN_STAKE_RATIO 未満は候補から除外（¥100 床を撤去）。stakeSuppressed は
  //   ENABLE_STAKE_SUGGESTION が false の間 UI に賭け金を出さないためのフラグ。
  var minRatio = K.MIN_STAKE_RATIO != null ? K.MIN_STAKE_RATIO : 0.005;
  ranked = ranked.filter(function (b) {
    return (b.stakeRatio || 0) >= minRatio;
  });
  var suppressed = K.ENABLE_STAKE_SUGGESTION !== true;
  ranked.forEach(function (b) {
    b.stakeYen = Math.round((bankroll * b.stakeRatio) / 100) * 100; // 床なし
    b.stakeSuppressed = suppressed;
  });
  return ranked;
}

/**
 * 各艇の AI 確率 vs 市場確率（人気）の乖離を計算。
 * delta > 0 → AI が高評価（過小評価＝妙味）
 * delta < 0 → AI が低評価（過大評価＝危険）
 */
// absentList（任意）= 欠場の艇番。欠場の艇には単勝オッズが出ないので、そろっているかの確認と結果から外す。
function calcOddsDivergence(aiProbsByBoat, oddsWin, absentList) {
  if (!oddsWin) return null;
  var skip = {};
  (absentList || []).forEach(function (n) {
    skip[n] = true;
  });
  // FIX (2026-08-11): 単勝オッズからの implied probability は「全 6 艇のオッズが
  //   揃っている」ことが前提。欠落艇を確率 0 として扱うと、存在する艇の市場確率が
  //   水増しされ、判定が反転する。実例: win={'1':1.0} のみのとき sumInv=1.0 →
  //   1 号艇 market=1.00 / 他 0.00 となり、本命に「⚠過大評価」、他全艇に
  //   「🎯妙味」が付く。本日データでは 288 レース中 177 レースが部分取得だった。
  //   欠落は「市場の主張」ではなく単なる未取得なので、揃うまで判定しない。
  var have = 0;
  var need = 0;
  for (var bc = 1; bc <= 6; bc++) {
    if (skip[bc]) continue;
    need++;
    if (oddsWin[String(bc)] > 0) have++;
  }
  if (have < need || !need) return null;
  var sumInv = 0;
  for (var b = 1; b <= 6; b++) {
    if (!skip[b] && oddsWin[String(b)]) sumInv += 1 / oddsWin[String(b)];
  }
  if (sumInv === 0) return null;
  var result = {};
  for (var b2 = 1; b2 <= 6; b2++) {
    if (skip[b2]) continue;
    var ai = aiProbsByBoat[b2 - 1] || 0;
    var market = oddsWin[String(b2)] ? 1 / oddsWin[String(b2)] / sumInv : 0;
    result[b2] = {
      ai_prob: ai,
      market_prob: market,
      delta: ai - market,
      ev: oddsWin[String(b2)] ? ai * oddsWin[String(b2)] : null,
    };
  }
  return result;
}

/**
 * PB-4: Plackett–Luce モデルで 3連単 / 2連単確率を計算
 *   旧: p_i * p_j * p_k * 6 （簡易補正） → 順序付き選択時の系統バイアス
 *   新: p_i * p_j/(1-p_i) * p_k/(1-p_i-p_j)
 *       1 着が決まった後の残り 5 艇に確率を再分配する正攻法
 *   これにより EV/Kelly が「美味しく見える組合せ」を選ぶバイアスを除去
 */
// _plackettLuceTrifectaProb / _plackettLuceExactaProb は src/analysis/backtest.js に移動 (Phase 2c)
// → BUILD:ANALYSIS_BACKTEST bundle 経由で globalThis に export 済

// ===============================================
// 2 着・3 着の計算（2026-11-30）
// ===============================================
// それまでは Plackett–Luce だけ: 1 着が決まったら、残りの艇の「1 着の確率」の比で 2 着・3 着を決めていた。
// 競艇では、1 着の確率はコースで大きく違う（1 コース 55%・6 コース 2%）が、2 着・3 着はそれほど違わない
// （実際の 2 着: 1 コース 17%・2 コース 25%・6 コース 6% / 3 着: 9%・18%・14%）。Plackett–Luce は 1 コースの艇の
// 2 着を 26%、6 コースの艇の 3 着を 7% と見ていて、3 連単の買い目が内の艇に寄りすぎていた。
//
// 式（1 着の確率 p は変えない。c = その艇の進入コース、x = L2 の特徴量 = src/utils/features.js の 26 個）:
//   P(2 着 = j | 1 着 = i)           ∝ exp( t2[ci][cj] + w2・x_j )
//   P(3 着 = k | 1 着 = i・2 着 = j) ∝ exp( t3a[ci][ck] + t3b[cj][ck] + w3・x_k )
//
// ORDER_MODEL = コースの表 (t2・t3a・t3b。[前の着のコース − 1][自分のコース − 1]) と、2 着用・3 着用の重み (w2・w3)。
//   過去のレースで当てはめた値（scripts/fit_l2_weights.mjs fit-order の出力。手で直さない）。
//   2026-07-16〜11-28 の 6 艇そろった 20,664 レース。条件付きロジット・正則化 1e-3。
//   検証（2026-10-01〜11-28 の 8,734 レース。値は 07-16〜09-30 だけで当てはめたもの）は docs/BACKTEST.md「2 着・3 着の計算」。
//   L2 の特徴量の数や並びを変えたら、w2・w3 も当てはめ直す（数が合わない間は Plackett–Luce に戻る）。
var ORDER_MODEL = {
  t2: [
    [0, 0.38, 0.37, 0.09, -0.16, -0.68],
    [0.44, 0, 0.2, 0.1, -0.14, -0.6],
    [0.21, -0.03, 0, 0.23, -0.01, -0.39],
    [-0.17, -0.28, -0.14, 0, 0.54, 0.04],
    [0.01, -0.14, -0.24, 0.26, 0, 0.12],
    [0.16, -0.03, -0.28, 0.17, -0.01, 0],
  ],
  t3a: [
    [0, 0.24, 0.18, 0.1, -0.17, -0.34],
    [0.1, 0, 0.18, 0.03, -0.06, -0.26],
    [0.02, -0.09, 0, 0.17, 0.07, -0.17],
    [0.04, -0.19, -0.31, 0, 0.24, 0.22],
    [0.08, -0.03, -0.07, -0.14, 0, 0.17],
    [0, -0.05, 0.07, -0.01, -0.01, 0],
  ],
  t3b: [
    [0, 0.05, 0.11, 0.1, -0.04, -0.23],
    [0.01, 0, 0.2, -0.01, -0.05, -0.16],
    [0.04, -0.02, 0, 0.03, 0.06, -0.11],
    [0.06, -0.08, -0.13, 0, 0.06, 0.09],
    [0.08, -0.11, 0.01, -0.01, 0, 0.03],
    [0.04, 0.03, -0.13, 0.02, 0.04, 0],
  ],
  w2: [
    2.71, 0.41, -0.4, -0.74, -0.37, 0.14, 0.28, -0.15, 0.01, 0.22, -0.01, 0.5, 0.25, 0.09, 0.01, -0.04, -0.12, 0.02,
    -0.05, 0, 0, 0, -0.13, 0.28, 0.15, 0.19,
  ],
  w3: [
    2.67, 0.26, -0.34, -0.2, -0.42, 0.15, -0.27, -0.06, -0.01, 0.28, 0.01, 0.25, 0.5, -0.12, 0.02, 0.06, -0.06, 0,
    -0.08, 0, 0, 0, -0.13, -0.04, 0.16, -0.05,
  ],
};

// 艇ごとの「2 着の強さ」「3 着の強さ」（w2・x と w3・x）。features6 = 艇 × 特徴量（l2Predict に渡すのと同じもの）。
//   特徴量の数が重みと合わない時は null（呼ぶ側は印に付けない → Plackett–Luce のまま）。
//   表は呼ぶたびに globalThis から読む（検証の道具 scripts/fit_l2_weights.mjs が、当てはめた値に差し替えて流すため）。
function placeScores(features6) {
  var m = globalThis.ORDER_MODEL;
  if (!m || !Array.isArray(features6) || !features6.length) return null;
  var n = m.w2.length;
  if (m.w3.length !== n) return null;
  var s2 = [],
    s3 = [];
  for (var b = 0; b < features6.length; b++) {
    var f = features6[b];
    if (!f || f.length !== n) return null;
    var a2 = 0,
      a3 = 0;
    for (var i = 0; i < n; i++) {
      a2 += f[i] * m.w2[i];
      a3 += f[i] * m.w3[i];
    }
    s2.push(a2);
    s3.push(a3);
  }
  return { s2: s2, s3: s3 };
}

// 印の全部に、2 着・3 着の強さ (s2・s3) と進入コース (1〜6) がそろっていれば、計算に使う表を返す。
//   1 艇でも欠けていれば null（履歴から復元した印など）→ 呼ぶ側は Plackett–Luce。
function _orderModelFor(marks) {
  var m = globalThis.ORDER_MODEL;
  if (!m || !Array.isArray(marks)) return null;
  for (var i = 0; i < marks.length; i++) {
    var k = marks[i];
    if (!k || !Number.isFinite(k.s2) || !Number.isFinite(k.s3)) return null;
    if (!(k.course === 1 || k.course === 2 || k.course === 3 || k.course === 4 || k.course === 5 || k.course === 6))
      return null;
  }
  return m;
}

// logit の並び（null = 選べない艇）→ 確率。選べる艇が無ければ全部 0。
function _softmaxOpen(z) {
  var mx = -Infinity;
  for (var a = 0; a < z.length; a++) if (z[a] != null && z[a] > mx) mx = z[a];
  var out = new Array(z.length),
    sum = 0;
  for (var b = 0; b < z.length; b++) {
    out[b] = z[b] == null ? 0 : Math.exp(z[b] - mx);
    sum += out[b];
  }
  if (!(sum > 0)) sum = 1;
  for (var c = 0; c < z.length; c++) out[c] /= sum;
  return out;
}

// 1 着が i の時の、各艇の 2 着の確率。i 自身と、1 着の確率が 0 の艇（出ない艇）は 0。
function _secondProbs(marks, p, m, i) {
  var row = m.t2[marks[i].course - 1];
  var z = new Array(marks.length);
  for (var j = 0; j < marks.length; j++) {
    z[j] = j === i || !(p[j] > 0) ? null : row[marks[j].course - 1] + marks[j].s2;
  }
  return _softmaxOpen(z);
}

// 1 着が i・2 着が j の時の、各艇の 3 着の確率。
function _thirdProbs(marks, p, m, i, j) {
  var ra = m.t3a[marks[i].course - 1],
    rb = m.t3b[marks[j].course - 1];
  var z = new Array(marks.length);
  for (var k = 0; k < marks.length; k++) {
    var ck = marks[k].course - 1;
    z[k] = k === i || k === j || !(p[k] > 0) ? null : ra[ck] + rb[ck] + marks[k].s3;
  }
  return _softmaxOpen(z);
}

/**
 * 印の並びから { "1-2-3": prob, ... } 形式の 3 連単の確率を作る（合計 1）。
 *   印に s2・s3・course がそろっていれば上の式、無ければ Plackett–Luce。
 */
function buildTrifectaProbDist(marks) {
  var p = marks.map(function (m) {
    return m.prob || 0;
  });
  var om = _orderModelFor(marks);
  var dist = {};
  for (var i = 0; i < marks.length; i++) {
    var p2 = om && p[i] > 0 ? _secondProbs(marks, p, om, i) : null;
    for (var j = 0; j < marks.length; j++) {
      if (j === i) continue;
      var p3 = p2 && p2[j] > 0 ? _thirdProbs(marks, p, om, i, j) : null;
      for (var k = 0; k < marks.length; k++) {
        if (k === i || k === j) continue;
        var key = marks[i].boat + '-' + marks[j].boat + '-' + marks[k].boat;
        dist[key] = om ? (p3 ? p[i] * p2[j] * p3[k] : 0) : _plackettLuceTrifectaProb(p, i, j, k);
      }
    }
  }
  return dist;
}
// 2 連単の確率（合計 1）。3 連単と同じ「1 着 × 2 着」。
function buildExactaProbDist(marks) {
  var p = marks.map(function (m) {
    return m.prob || 0;
  });
  var om = _orderModelFor(marks);
  var dist = {};
  for (var i = 0; i < marks.length; i++) {
    var p2 = om && p[i] > 0 ? _secondProbs(marks, p, om, i) : null;
    for (var j = 0; j < marks.length; j++) {
      if (j === i) continue;
      var key = marks[i].boat + '-' + marks[j].boat;
      dist[key] = om ? (p2 ? p[i] * p2[j] : 0) : _plackettLuceExactaProb(p, i, j);
    }
  }
  return dist;
}

/**
 * 高 EV 穴買い目を抽出（レースタイプ非依存、全レースで詳細画面に表示）
 * 主候補: オッズ ≥ minOdds かつ EV ≥ minEV
 * フォールバック: 主候補が無いときは オッズ ≥ minOddsLoose の中から EV 降順で topN
 *                （EV<1 でも候補を出して「穴予想0件」を回避）
 * @param {Array} marks - sorted marks (each {boat, prob})
 * @param {Object} oddsMap - { "1-2-3": odds, ... }
 * @param {Object} opts - { minOdds:30, minEV:1.0, minOddsLoose:15, topN:3 }
 * @returns {{primary:Array, fallback:Array}} EV 降順
 */
function _pickAnaCandidates(marks, oddsMap, opts) {
  if (!Array.isArray(marks) || marks.length < 3 || !oddsMap || typeof oddsMap !== 'object') {
    return { primary: [], fallback: [] };
  }
  var o = opts || {};
  var minOdds = o.minOdds != null ? o.minOdds : 30;
  var minEV = o.minEV != null ? o.minEV : 1.0;
  var minOddsLoose = o.minOddsLoose != null ? o.minOddsLoose : 15;
  var topN = o.topN != null ? o.topN : 3;
  // B13 (2026-05-16): 推奨買い目との重複を排除するための除外 set。
  //   ユーザ報告「推奨と穴予想が同じになる」現象は、prob×odds が両方とも高い
  //   combo (例 1-2-3 odds=35) が両方のリストに出ることが原因。
  //   exclude に含まれる combo は primary/fallback どちらにも入れない。
  var excludeSet = {};
  if (Array.isArray(o.excludeCombos)) {
    o.excludeCombos.forEach(function (c) {
      if (c) excludeSet[String(c)] = true;
    });
  }
  var dist = buildTrifectaProbDist(marks);
  var primary = [],
    loose = [];
  for (var combo in dist) {
    if (!Object.prototype.hasOwnProperty.call(dist, combo)) continue;
    if (excludeSet[combo]) continue; // B13: 推奨と重複したら穴からは除外
    var odds = oddsMap[combo];
    if (odds == null) continue;
    var prob = dist[combo];
    if (prob <= 0) continue;
    var ev = prob * odds;
    var pick = { combo: combo, prob: prob, odds: odds, ev: ev };
    if (odds >= minOdds && ev >= minEV) primary.push(pick);
    if (odds >= minOddsLoose) loose.push(pick);
  }
  primary.sort(function (a, b) {
    return b.ev - a.ev;
  });
  loose.sort(function (a, b) {
    return b.ev - a.ev;
  });
  return {
    primary: primary.slice(0, topN),
    fallback: loose.slice(0, topN),
  };
}

// 設定の「買い目方式」→ 実際に使う方式。「自動」(auto) は確率順（EV を使える時は EV）。
//   2026-11-30: それまでの自動は 本命 = 確率順 / 混戦 = フォーメーション（1 着は上位 2 艇・2 着は上位 4 艇・3 着は
//   上位 5 艇から）/ 穴 = BOX（上位 4 艇）で、1 着の確率が低い艇を 2 着・3 着にも入れなかった。2 着・3 着の計算を
//   直すと、その分の的中を取りこぼす（検証期間の 3 連単 10 点: 混戦 41.3% → 42.9%・穴 33.6% → 36.7%。回収率は
//   0.776 → 0.773 で変わらない。docs/BACKTEST.md「2 着・3 着の計算」結果 5）。
//   フォーメーション・BOX は、設定で選べば今までどおり。
function resolveBetMethod(method, evUsable) {
  if (method && method !== 'auto') return method;
  return evUsable ? 'ev' : 'prob';
}

// ===============================================
// BET GENERATION V2 (PRESERVED)
// ===============================================
function generateBetsV2(marks, method, count3, count2) {
  // S-02 FIX (2026-07-26): 1着/2着/3着を独立事象として積を取り任意定数 (×6/×2) を
  //   掛ける旧実装は Σp が race shape 依存で 0.82〜3.33 に振れていた（混戦で約 3 倍
  //   過大、超本命で約 0.8 倍過小）。さらに EV mode だけが Plackett–Luce を使い、
  //   同一 combo が mode 次第で違う確率を表示していた。両者を PL に一本化する（Σ=1）。
  var triDist = buildTrifectaProbDist(marks); // Σ=1 (排反かつ網羅)
  var exaDist = buildExactaProbDist(marks); // Σ=1
  var trifecta = Object.keys(triDist).map(function (c) {
    return { combo: c, prob: triDist[c] };
  });
  var exacta = Object.keys(exaDist).map(function (c) {
    return { combo: c, prob: exaDist[c] };
  });
  // 2連複: P(i=j) = P(i→j) + P(j→i)。旧 (p_i*p_j + p_j*p_i)*2 は同項を 2 回足した
  //   実質 4*p_i*p_j で、順序無関係という定義を満たしていなかった。
  var quinella = [];
  for (var qi = 0; qi < marks.length; qi++) {
    for (var qj = qi + 1; qj < marks.length; qj++) {
      var qa = marks[qi].boat,
        qb = marks[qj].boat;
      quinella.push({
        combo: Math.min(qa, qb) + '=' + Math.max(qa, qb),
        prob: (exaDist[qa + '-' + qb] || 0) + (exaDist[qb + '-' + qa] || 0),
      });
    }
  }
  trifecta.sort(function (a, b) {
    return b.prob - a.prob;
  });
  exacta.sort(function (a, b) {
    return b.prob - a.prob;
  });
  quinella.sort(function (a, b) {
    return b.prob - a.prob;
  });

  var selTri, methodLabel;

  // X1: EV モード（triDist/exaDist は上で構築済 → 再計算しない）
  if (method === 'ev' && arguments.length >= 5) {
    var raceOdds = arguments[4]; // { trifecta: {...}, exacta: {...}, win: {...} }
    var evOpt = arguments[5] || {};
    if (raceOdds && raceOdds.trifecta) {
      selTri = selectBetsByEV(triDist, raceOdds.trifecta, evOpt);
    } else {
      selTri = trifecta.slice(0, count3); // オッズ未取得時は確率順フォールバック
    }
    var selExa = [];
    if (raceOdds && raceOdds.exacta) {
      selExa = selectBetsByEV(exaDist, raceOdds.exacta, evOpt);
    } else {
      selExa = exacta.slice(0, count2);
    }
    return {
      trifecta: selTri,
      exacta: selExa.slice(0, count2),
      quinella: quinella.slice(0, count2),
      methodLabel: 'EV(≥' + (evOpt.evMin || 1.15) + ')',
    };
  } else if (method === 'formation') {
    var top2 = marks.slice(0, 2).map(function (m) {
      return m.boat;
    });
    var top4 = marks.slice(0, 4).map(function (m) {
      return m.boat;
    });
    var top5 = marks.slice(0, 5).map(function (m) {
      return m.boat;
    });
    var formBets = {};
    top2.forEach(function (a) {
      top4.forEach(function (b) {
        if (b === a) return;
        top5.forEach(function (c) {
          if (c === a || c === b) return;
          var key = a + '-' + b + '-' + c;
          var tp = trifecta.find(function (t) {
            return t.combo === key;
          });
          formBets[key] = tp ? tp.prob : 0;
        });
      });
    });
    selTri = Object.keys(formBets)
      .map(function (k) {
        return { combo: k, prob: formBets[k] };
      })
      .sort(function (a, b) {
        return b.prob - a.prob;
      })
      .slice(0, count3);
    methodLabel = 'フォーメーション';
  } else if (method === 'box') {
    var topN = count3 <= 6 ? 3 : 4;
    var boxBoats = marks.slice(0, topN).map(function (m) {
      return m.boat;
    });
    var boxBets = [];
    for (var bi = 0; bi < boxBoats.length; bi++) {
      for (var bj = 0; bj < boxBoats.length; bj++) {
        if (bj === bi) continue;
        for (var bk = 0; bk < boxBoats.length; bk++) {
          if (bk === bi || bk === bj) continue;
          var key = boxBoats[bi] + '-' + boxBoats[bj] + '-' + boxBoats[bk];
          var tp = trifecta.find(function (t) {
            return t.combo === key;
          });
          boxBets.push({ combo: key, prob: tp ? tp.prob : 0 });
        }
      }
    }
    selTri = boxBets
      .sort(function (a, b) {
        return b.prob - a.prob;
      })
      .slice(0, count3);
    // 2026-11-20: 点数が BOX の全組数（3艇=6 / 4艇=24）に満たないと、実際は BOX の一部（確率上位）。
    //   舟券の「ボックス買い」と誤解しないよう表示名に出す。
    methodLabel =
      selTri.length < boxBets.length ? 'BOX(' + topN + '艇)から上位' + selTri.length + '点' : 'BOX(' + topN + '艇)';
  } else {
    selTri = trifecta.slice(0, count3);
    methodLabel = '確率順';
  }

  return {
    trifecta: selTri,
    exacta: exacta.slice(0, count2),
    quinella: quinella.slice(0, count2),
    methodLabel: methodLabel,
  };
}
// globalThis export (REST_ONLY)
globalThis.selectBetsByEV = selectBetsByEV;
globalThis.calcOddsDivergence = calcOddsDivergence;
globalThis.ORDER_MODEL = ORDER_MODEL;
globalThis.placeScores = placeScores;
globalThis.buildTrifectaProbDist = buildTrifectaProbDist;
globalThis.buildExactaProbDist = buildExactaProbDist;
globalThis._pickAnaCandidates = _pickAnaCandidates;
globalThis.resolveBetMethod = resolveBetMethod;
globalThis.generateBetsV2 = generateBetsV2;
