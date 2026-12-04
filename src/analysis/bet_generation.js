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
// Public: selectBetsByEV / calcOddsDivergence / placeScores / buildTrifectaProbDist /
//         buildExactaProbDist / pickAnaBets・ANA_MIN_ODDS / resolveBetMethod / generateBetsV2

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
// 式（1 着の確率 p は変えない。c = その艇の進入コース、x = L2 の特徴量 = src/utils/features.js。重みは組ごと）:
//   P(2 着 = j | 1 着 = i)           ∝ exp( t2[ci][cj] + w2・x_j )
//   P(3 着 = k | 1 着 = i・2 着 = j) ∝ exp( t3a[ci][ck] + t3b[cj][ck] + w3・x_k )
//
// ORDER_MODEL = コースの表 (t2・t3a・t3b。[組][前の着のコース − 1][自分のコース − 1]。組 0 = 展示あり・1 = 朝) と、
//   2 着用・3 着用の重み (w2・w3。並びは L2 の特徴量と同じ = 1,468 個)。値は src/analysis/l2_weights.js（自動生成。
//   scripts/fit_l2_weights.mjs fit-model の出力。手で直さない）が globalThis.ORDER_MODEL に入れる。
//   2026-12-01: それまでは、この場所に 26 個の重みと表 1 組を書いていた（2026-07-16〜11-28 の 20,664 レースで当てはめ）。
//   今は、上流の 2018-01〜 の全レースで当てはめた値で、1 着の重みと同じく「展示あり / 朝」×「コース」の組ごとに持つ
//   （docs/BACKTEST.md「全データの集計 (form)」）。
//   L2 の特徴量の数や並びを変えたら、w2・w3 も当てはめ直す（数が合わない間は Plackett–Luce に戻る）。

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
// 2 着・3 着の表を引く時のコース: 特徴量と同じコース（印の fc。展示ありは展示の進入、朝は枠）。無ければ印の course。
function _orderCourse(k) {
  return k.fc != null ? k.fc : k.course;
}
function _orderModelFor(marks) {
  var m = globalThis.ORDER_MODEL;
  if (!m || !Array.isArray(marks) || !marks.length) return null;
  for (var i = 0; i < marks.length; i++) {
    var k = marks[i];
    if (!k || !Number.isFinite(k.s2) || !Number.isFinite(k.s3)) return null;
    var c = _orderCourse(k);
    if (!(c === 1 || c === 2 || c === 3 || c === 4 || c === 5 || c === 6)) return null;
  }
  // 表は、そのレースの組（印の fm。0 = 展示あり・1 = 朝）のものを使う
  var g = marks[0].fm === 1 ? 1 : 0;
  if (!m.t2 || !m.t2[g] || !m.t3a || !m.t3a[g] || !m.t3b || !m.t3b[g]) return null;
  return { t2: m.t2[g], t3a: m.t3a[g], t3b: m.t3b[g] };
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
  var row = m.t2[_orderCourse(marks[i]) - 1];
  var z = new Array(marks.length);
  for (var j = 0; j < marks.length; j++) {
    z[j] = j === i || !(p[j] > 0) ? null : row[_orderCourse(marks[j]) - 1] + marks[j].s2;
  }
  return _softmaxOpen(z);
}

// 1 着が i・2 着が j の時の、各艇の 3 着の確率。
function _thirdProbs(marks, p, m, i, j) {
  var ra = m.t3a[_orderCourse(marks[i]) - 1],
    rb = m.t3b[_orderCourse(marks[j]) - 1];
  var z = new Array(marks.length);
  for (var k = 0; k < marks.length; k++) {
    var ck = _orderCourse(marks[k]) - 1;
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

// 🔥穴予想に使う組のオッズの下限（倍）。
var ANA_MIN_ODDS = 15;

/**
 * 🔥穴予想の組を選ぶ（2026-12-04）。predictRace の bets.ana（履歴・成績に入る）と、レース詳細の 🔥 の欄で同じ選び方にする。
 * 推奨の 3 連単（opts.excludeCombos）を除いた組から:
 *   - オッズがある時（oddsMap。呼ぶ側が 10 分以内のものだけ渡す）: オッズ ANA_MIN_ODDS 倍以上の組を、AI の確率の高い順に topN 点
 *   - 無い時: 1 着が◎（marks[0]）でない組を、AI の確率の高い順に topN 点
 * 2026-12-04 までは、オッズがある時は「30 倍以上かつ 確率 × オッズ（EV）≥ 1.0」を EV の高い順に選んでいた。当てはめに使っていない
 *   1,574 レース（保存した締切前のオッズ）で、EV ≥ 1.0 の組はほぼ全レースにあり（1 レースに中央値 15 組）、選んだ組の EV
 *   （中央値 1.75）は実際の回収率（約 0.8）より大きく出ていた（AI の確率が市場より高い組だけを選ぶので、AI が高く見すぎた組が
 *   集まる）。同じレースで、15 倍以上を確率順に選ぶと 的中 2.4% → 7.1%・回収率 0.81 のまま（docs/history/2026-12-2.md）。
 * B13 (2026-05-16): 推奨の買い目と同じ組は穴に入れない（「推奨と穴予想が同じになる」の報告）。
 * @param {Array} marks - 確率の高い順の印（{boat, prob, …}。buildTrifectaProbDist に渡す）
 * @param {Object|null} oddsMap - 3 連単のオッズ { "1-2-3": 倍, … }。古い・無い時は null
 * @param {Object} opts - { topN:3, minOdds:ANA_MIN_ODDS, excludeCombos:[…] }
 * @returns {{mode:string, picks:Array<{combo:string, prob:number, odds:(number|null)}>}} mode = 'odds' | 'ai'
 */
function pickAnaBets(marks, oddsMap, opts) {
  var o = opts || {};
  var topN = o.topN != null ? o.topN : 3;
  var minOdds = o.minOdds != null ? o.minOdds : ANA_MIN_ODDS;
  var hasOdds = !!(oddsMap && typeof oddsMap === 'object' && Object.keys(oddsMap).length > 0);
  var res = { mode: hasOdds ? 'odds' : 'ai', picks: [] };
  if (!Array.isArray(marks) || marks.length < 3 || !(topN > 0)) return res;
  var excludeSet = {};
  if (Array.isArray(o.excludeCombos)) {
    o.excludeCombos.forEach(function (c) {
      if (c) excludeSet[String(c)] = true;
    });
  }
  var dist = buildTrifectaProbDist(marks);
  var top1 = String(marks[0].boat);
  var cands = [];
  for (var combo in dist) {
    if (!Object.prototype.hasOwnProperty.call(dist, combo)) continue;
    if (excludeSet[combo]) continue;
    var prob = dist[combo];
    if (!(prob > 0)) continue;
    if (hasOdds) {
      var odds = Number(oddsMap[combo]);
      if (!(odds >= minOdds)) continue;
      cands.push({ combo: combo, prob: prob, odds: odds });
    } else {
      if (combo.split('-')[0] === top1) continue;
      cands.push({ combo: combo, prob: prob, odds: null });
    }
  }
  cands.sort(function (a, b) {
    return b.prob - a.prob;
  });
  res.picks = cands.slice(0, topN);
  return res;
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
globalThis.placeScores = placeScores;
globalThis.buildTrifectaProbDist = buildTrifectaProbDist;
globalThis.buildExactaProbDist = buildExactaProbDist;
globalThis.pickAnaBets = pickAnaBets;
globalThis.ANA_MIN_ODDS = ANA_MIN_ODDS;
globalThis.resolveBetMethod = resolveBetMethod;
globalThis.generateBetsV2 = generateBetsV2;
