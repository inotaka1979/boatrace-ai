// Analysis 層: scoreBoatV2 が使うスコア補正ヘルパ群 (A-05 / 2026-07-26)。
//
// selfStyleScore / seriesAdjustmentScore / stDivergenceScore / stormBonus（2026-11-29 に廃止）/
// tideScore は canonical assets/app.js に定義され、assets/worker_predictor.js に
// 手動コピーされていた (twin drift リスク)。PR-2 と同じく src 化し、build marker
// 経由で app.js に注入 + worker twin sources 登録で auto-gen 対象にする
// (手動コピー撲滅)。split_app.py の REST_ONLY_BUILD_MARKERS 登録 → critical 非搭載。
//
// 依存 (globalThis): racerDB / stadiumDB / tideData / getRacerCourseStyle /
//   getRacerCourseStats / COURSE_WIN_RATE 等 (score_boat.js と同じ globals)。
//
// Public: seriesAdjustmentScore / tideScore / windBucketKey / windScoreDelta / windBucketLabel /
//   previewRanks / exhibitionTimeOf / exhibitionStOf / stDivergenceScore / selfStyleScore

'use strict';

function seriesAdjustmentScore(rid, sid) {
  var rdb = racerDB[rid];
  if (!rdb || !rdb.seriesProgress) return { score: 0, slope: 0, samples: 0 };
  // 当該場の seriesProgress のみ
  var key = String(sid);
  var progress = rdb.seriesProgress[key];
  if (!progress || progress.length < 2) return { score: 0, slope: 0, samples: progress ? progress.length : 0 };
  var motorRates = progress
    .map(function (d) {
      return d.motorRate || 0;
    })
    .filter(function (v) {
      return v > 0;
    });
  if (motorRates.length < 2) return { score: 0, slope: 0, samples: motorRates.length };
  var slope = linearSlope(motorRates);
  var score = 0;
  if (slope >= +3) score = +3;
  else if (slope <= -3) score = -3;
  else if (slope >= +1.5) score = +1;
  else if (slope <= -1.5) score = -1;
  return { score: score, slope: slope, samples: motorRates.length };
}

function tideScore(sid, course, raceHour) {
  if (!tideData || !tideData.stadiums) return 0;
  var entry = tideData.stadiums[String(sid)];
  if (!entry || entry.type !== 'saltwater') return 0;
  var phase = classifyTidePhase(entry, raceHour);
  if (!phase) return 0;
  return (TIDE_COURSE_BIAS[phase] || {})[course] || 0;
}

// 2026-11-29: 風の採点を、過去 3 年の集計の表（wind_table.js = 自動生成）に置き換えた。
//   それまでの採点（向かい風で 1 コース −8・追い風で +4・波高で 1〜2 コース −4・風と波の交差項 stormBonus −8）は、
//   見ていない期間で確かめると、風を何も見ない場合より予想を悪くしていた（docs/BACKTEST.md「風の採点」）。
//   - 追い風も、向かい風と同じだけ 1 コースを弱くする（増えるのは、向かい風では 3〜6 コース、追い風では 2 コース）
//   - 風の弱い日（0〜2m）は、場の平均より 1 コースが少し強い（場の平均は、風の日も含めた値だから）
//   - 波高は足していない（風の区分を決めた後では、ほとんど情報が増えない）
//
// 風の区分: 'calm'（0〜2m）/ 向き（tail 追い風・head 向かい風・right 右横風・left 左横風）+ 強さ（34 = 3〜4m・5 = 5m 以上）。
//   風向の番号（公式ページの矢印。1〜17）が無い = 気象が届いていない → null（何も足さない。「風が弱い」とは扱わない）。
//   3m 以上なのに向きが「無風 (17)」の時も null。
function windBucketKey(ws, wd) {
  var d = typeof wd === 'number' ? wd : parseInt(wd, 10);
  if (!(d >= 1 && d <= 17)) return null;
  var s = typeof ws === 'number' ? ws : parseFloat(ws);
  if (!Number.isFinite(s) || s < 0) return null;
  if (s <= 2) return 'calm';
  var dir = isTailWind(d)
    ? 'tail'
    : isHeadWind(d)
      ? 'head'
      : d === 16 || d <= 2
        ? 'right'
        : d >= 8 && d <= 10
          ? 'left'
          : '';
  return dir ? dir + (s <= 4 ? '34' : '5') : null;
}

// その場・その風で、そのコースの score に足す値。
//   表の値は 100 × ln(その風の時の 1 着率 ÷ その場の平均の 1 着率)。score/温度 が logit なので、温度を掛けて足すと
//   1 着率がちょうどその比で動く。場の番号が 1〜24 でなければ全国の行。
function windScoreDelta(sid, ws, wd, course) {
  var bi = WIND_SCORE_BUCKETS.indexOf(windBucketKey(ws, wd));
  var id = parseInt(sid, 10);
  var rows = WIND_SCORE_TABLE[id >= 1 && id <= 24 ? id : 0];
  // 区分なし（気象が届いていない。bi = −1）・表に無い場・コース（1〜6 以外）は undefined になり、下の「数値でなければ 0」に落ちる
  var v = rows && rows[bi] ? rows[bi][course - 1] : 0;
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  // 温度の既定値は predict_race.js と同じ（score を確率にする所と、同じ温度でなければ比がずれる）
  var temp = typeof L1_TEMPERATURE === 'number' && L1_TEMPERATURE > 0 ? L1_TEMPERATURE : 15;
  return (temp * v) / WIND_SCORE_UNIT;
}

// 風の区分 → 「向かい風」などの言葉（calm・不明は ''）
function windBucketLabel(key) {
  var m = /^(tail|head|right|left)/.exec(String(key || ''));
  return m ? { tail: '追い風', head: '向かい風', right: '右横風', left: '左横風' }[m[1]] : '';
}

// 2026-11-29: 展示の値（展示タイム・展示 ST）のレース内の順位を、1 か所で決める
//   （採点 score_boat.js・予想 predict_race.js・学習 learning.js が同じ関数を使う）。
//
//   値の届いている艇が PREVIEW_RANK_MIN_BOATS 艇に満たない時は null（順位を付けない = 番組表だけの予想と同じ扱い）。
//   それまでは、届いていない艇を 99 として 6 艇を並べていたので、**展示がまだ届いていないレース**（previews の行は
//   あるが、展示タイムは全艇 0・ST は全艇 null）では、並びが艇番の順のまま残り、1 号艇が毎回「展示タイム最速」(+6)・
//   「ST 1 位」になっていた（2 号艇 +4・3 号艇 +2、A1 の 5・6 号艇は「展示下位」−4）。本番の応答で、1 号艇の
//   1 着確率が平均 5 ポイント高く出ていた（docs/BACKTEST.md「展示が届く前の加点」）。
//
//   4 艇以上に届いている時は、これまでどおり 6 艇を並べる（届いていない艇 = 欠場など = は最下位）。
var PREVIEW_RANK_MIN_BOATS = 4;
var PREVIEW_VALUE_MISSING = 99;

// 展示タイム（秒）。届いていない（null・0 以下）時は PREVIEW_VALUE_MISSING
function exhibitionTimeOf(pv) {
  return pv && pv.racer_exhibition_time > 0 ? pf(pv.racer_exhibition_time) : PREVIEW_VALUE_MISSING;
}

// 展示 ST（秒。0 も負 = フライングも値）。届いていない (null) 時は PREVIEW_VALUE_MISSING
function exhibitionStOf(pv) {
  return pv && pv.racer_start_timing != null ? pf(pv.racer_start_timing) : PREVIEW_VALUE_MISSING;
}

// pvBoats = previews の boats（キーは "1"〜"6"）、valueOf = 上の 2 つのどちらか。
//   返り値: { rank: { 艇番: 0 始まりの順位（小さい値ほど上。同じ値は艇番の順）}, best: いちばん小さい値 } / null
function previewRanks(pvBoats, valueOf) {
  if (!pvBoats) return null;
  var list = [];
  var have = 0;
  for (var bn = 1; bn <= 6; bn++) {
    var v = valueOf(pvBoats[String(bn)]);
    if (v < PREVIEW_VALUE_MISSING) have++;
    list.push({ boat: bn, v: v });
  }
  if (have < PREVIEW_RANK_MIN_BOATS) return null;
  list.sort(function (a, b) {
    return a.v - b.v;
  });
  var rank = {};
  for (var i = 0; i < list.length; i++) rank[list[i].boat] = i;
  return { rank: rank, best: list[0].v };
}

function stDivergenceScore(thisSt, rid, course) {
  if (thisSt < 0) return -6; // フライング
  var rdb = racerDB[rid];
  var key = String(course);
  if (rdb && rdb.stStats && rdb.stStats[key] && rdb.stStats[key].count >= 5) {
    var personalAvg = rdb.stStats[key].mean;
    var z = (thisSt - personalAvg) / 0.04;
    if (z <= -1.0) return +5; // 自己平均より +1σ 以上鋭い → 神スタ
    if (z <= -0.5) return +3;
    if (z <= +0.5) return 0;
    if (z <= +1.0) return -2;
    return -4;
  }
  // P1-A3: サンプル不足時は級別 baseline で z 評価（旧: 絶対値判定だけでは新人で常に同じ）
  var classNum = (rdb && rdb.classNum) || 3;
  var classAvg = ST_CLASS_BASELINE[classNum] || 0.16;
  var zc = (thisSt - classAvg) / 0.03; // class baseline は分散小さめなので std=0.03
  if (zc <= -1.0) return +4;
  if (zc <= -0.5) return +2;
  if (zc <= +0.5) return 0;
  if (zc <= +1.0) return -2;
  return -3;
}

function selfStyleScore(rid, course, _courseStats) {
  var style = getRacerCourseStyle(rid, course);
  if (!style) return { score: 0 };
  var total =
    (style.nige || 0) +
    (style.sashi || 0) +
    (style.makuri || 0) +
    (style.makuriSashi || 0) +
    (style.nuki || 0) +
    (style.megumare || 0);
  if (total < 8) return { score: 0 };

  // 1着の母数（コース別出走数）が多いほど信頼度高い → 重み線形補間
  // total / cs.races が「1着率」と一致するため、ここでは比率だけ見る
  var nige = (style.nige || 0) / total;
  var sashi = (style.sashi || 0) / total;
  var makuri = (style.makuri || 0) / total;
  var makuriSashi = (style.makuriSashi || 0) / total;
  var aggressive = makuri + makuriSashi; // 攻撃的決まり手の合計

  // サンプル数の信頼度（8〜30 で線形補間、30 以上で 100%）
  var conf = Math.min(1.0, total / 30);

  if (course === 1) {
    // 1コース: 逃げ率がすべて
    if (nige >= 0.85) return { score: +5 * conf, reason: '自己逃げ率 ' + (nige * 100).toFixed(0) + '%(超鉄板)' };
    if (nige >= 0.7) return { score: +3 * conf, reason: '自己逃げ率 ' + (nige * 100).toFixed(0) + '%(強)' };
    if (nige <= 0.4) return { score: -5 * conf, risk: '自己逃げ率 ' + (nige * 100).toFixed(0) + '%(イン弱い)' };
    if (nige <= 0.55) return { score: -2 * conf, risk: '自己逃げ率 ' + (nige * 100).toFixed(0) + '%(やや弱)' };
    return { score: 0 };
  }
  if (course === 2) {
    // 2コース: 差し主体は 2-3着、まくりは 1着
    if (sashi >= 0.5) return { score: +3 * conf, reason: '自己差し率 ' + (sashi * 100).toFixed(0) + '%(差し巧者)' };
    if (makuri >= 0.3)
      return { score: +3 * conf, reason: '自己まくり率 ' + (makuri * 100).toFixed(0) + '%(2コース捲り)' };
    if (sashi + makuri <= 0.25) return { score: -2 * conf, risk: '2コースでの決め手乏しい' };
    return { score: 0 };
  }
  if (course === 3) {
    // 3コース: 攻撃多彩
    if (aggressive >= 0.45)
      return { score: +4 * conf, reason: '自己攻撃率 ' + (aggressive * 100).toFixed(0) + '%(センター強)' };
    if (makuri >= 0.3)
      return { score: +3 * conf, reason: '自己まくり率 ' + (makuri * 100).toFixed(0) + '%(3コース捲り)' };
    if (sashi >= 0.3) return { score: +1 * conf, reason: '自己差し率 ' + (sashi * 100).toFixed(0) + '%(3コース差し)' };
    if (aggressive <= 0.15) return { score: -2 * conf, risk: '3コースで攻めの決め手乏しい' };
    return { score: 0 };
  }
  if (course === 4) {
    // 4コース: カド受けの典型、まくり/まくり差しが命
    if (aggressive >= 0.4)
      return { score: +4 * conf, reason: '自己攻撃率 ' + (aggressive * 100).toFixed(0) + '%(カド強)' };
    if (makuri >= 0.3) return { score: +3 * conf, reason: '自己まくり率 ' + (makuri * 100).toFixed(0) + '%(カド捲り)' };
    if (aggressive <= 0.15) return { score: -3 * conf, risk: 'カドで攻めれない' };
    return { score: 0 };
  }
  if (course === 5 || course === 6) {
    // 5-6コース: 穴を空けるのは攻撃的決まり手のみ
    if (aggressive >= 0.3)
      return { score: +3 * conf, reason: 'アウトで攻撃率 ' + (aggressive * 100).toFixed(0) + '%(穴開け)' };
    if (aggressive <= 0.1) return { score: -1 * conf }; // 期待度低めで risks には載せない
    return { score: 0 };
  }
  return { score: 0 };
}
/**
 * FA-7: `{prob:number}` の配列を Σprob=1 に再正規化する（in-place）。
 *
 * 予想パイプラインは F/L 乗算・calibration など確率の総和を崩す後処理を複数持ち、
 * 同じ再正規化コードがコピペされていた。1 箇所に集約する。
 * （critical 予算を守るため utils/math ではなく REST_ONLY の本ファイルに置く）
 *
 * @param {Array<{prob:number}>} list 再正規化対象（in-place で書き換える）
 * @returns {Array<{prob:number}>} 引数と同じ配列
 */
function _renormalizeProbs(list) {
  if (!Array.isArray(list) || !list.length) return list;
  var s = 0;
  for (var i = 0; i < list.length; i++) {
    var v = list[i] && list[i].prob;
    if (Number.isFinite(v) && v > 0) s += v;
    else if (list[i]) list[i].prob = 0;
  }
  if (s > 0 && Math.abs(s - 1) > 1e-6) {
    for (var j = 0; j < list.length; j++) list[j].prob /= s;
  }
  return list;
}

// globalThis export (REST_ONLY)
globalThis._renormalizeProbs = _renormalizeProbs;
globalThis.seriesAdjustmentScore = seriesAdjustmentScore;
globalThis.tideScore = tideScore;
globalThis.windBucketKey = windBucketKey;
globalThis.windScoreDelta = windScoreDelta;
globalThis.windBucketLabel = windBucketLabel;
globalThis.previewRanks = previewRanks;
globalThis.exhibitionTimeOf = exhibitionTimeOf;
globalThis.exhibitionStOf = exhibitionStOf;
globalThis.stDivergenceScore = stDivergenceScore;
globalThis.selfStyleScore = selfStyleScore;
