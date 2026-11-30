// Phase 2 完遂続き (Clearwing patterns): src/analysis/predict_race.js
//
// Analysis 層: BoatRace Oracle の予想エンジン本体。番組予想 (predictRaceProgram)
// と直前予想 (predictRace) の二段、および Web Worker 経由の非同期版 (predictRaceAsync)。
//
// build/build.mjs が IIFE bundle して assets/app.js の
//   /* BUILD:ANALYSIS_PREDICT_RACE:START */ ... /* BUILD:ANALYSIS_PREDICT_RACE:END */
// に注入する。split_app.py の REST_ONLY_BUILD_MARKERS に登録 (レース詳細を開いた
// 時のみ呼ばれるため critical 入りを避ける)。
//
// 依存 (canonical assets/app.js の top-level state / 定数 / 関数):
//   programData / previewData / resultData / racerDB / stadiumDB / TUNING /
//   scoreBoatV2 (REST_ONLY src/analysis/score_boat.js) /
//   predictWithScenarios / predictEntryCourses (src/analysis/predict_scenarios.js) /
//   _applyPlattCalibration / _stackedPredict (src/analysis/calibration.js) /
//   l2Predict / _featureKeysFor / softmax / safeDiv (utils + app.js) /
//   Plackett-Luce / _runIdleTask / _getAppWorker / _syncWorkerState (worker 連携)
//
// Public (globalThis に export):
//   predictRace / predictRaceAsync / predictRaceProgram

'use strict';

// 2026-11-14: Worker 経路の遮断器。
//   worker が予想に失敗し続ける間、1 レース毎に往復と警告を払ったうえで結局 main で計算
//   していた。無応答なら 1 レース 8 秒待ちになり、全確定レースを順に回す backfill が
//   数十分終わらない (= その間 TOP の的中数が出ない)。連続 3 回失敗するか 1 回でも
//   timeout したら、以後このページでは worker を使わず main で計算する。
var WORKER_PREDICT_MAX_FAILS = 3;
var _workerPredictFails = 0;
var _workerPredictOff = false;

function predictRaceAsync(sid, raceNum) {
  var w = _workerPredictOff ? null : _getAppWorker();
  if (!w) {
    // Worker 不可時は main thread fallback
    return Promise.resolve(predictRace(sid, raceNum));
  }
  var reqId = ++_appWorkerReqId;
  return new Promise(function (resolve, reject) {
    var _settled = false;
    var _fallback = function (why) {
      if (_settled) return;
      _settled = true;
      _appWorkerCallbacks.delete(reqId);
      if (!_workerPredictOff && (why === 'timeout' || ++_workerPredictFails >= WORKER_PREDICT_MAX_FAILS)) {
        _workerPredictOff = true;
        console.warn('[worker] predict を無効化しました (以後 main thread で計算):', why);
      }
      console.warn('[worker] falling back to main thread:', why);
      try {
        resolve(predictRace(sid, raceNum));
      } catch (e) {
        reject(e);
      }
    };
    // FIX (2026-08-11): worker が沈黙した場合に await が永久ハングし、
    //   _backfillTodayPredictions がループ内で二度と返らなくなるため timeout を設ける。
    var _to = setTimeout(function () {
      _fallback('timeout');
    }, 8000);
    _appWorkerCallbacks.set(reqId, function (msg) {
      clearTimeout(_to);
      if (_settled) return;
      if (msg.type === 'predict_done') {
        // FIX (2026-08-11): worker が state 未同期などで null を返すケースがあり、
        //   「エラーではない」ため従来は null がそのまま resolve され、呼出側
        //   (_backfillTodayPredictions の `if(pred)`) が黙って skip していた。
        //   結果として予想が 1 件も履歴に保存されない状態になり得た。null は失敗と
        //   みなして main thread にフォールバックする。
        if (!msg.result) {
          _fallback('worker returned null result');
          return;
        }
        _settled = true;
        _workerPredictFails = 0;
        resolve(msg.result);
      } else if (msg.type === 'error') {
        console.warn('[PG-4] worker predict error:', msg.error, msg.stack);
        _fallback('worker error: ' + msg.error);
      } else {
        _fallback('unexpected worker message: ' + JSON.stringify(msg).slice(0, 120));
      }
    });
    w.postMessage({
      type: 'predict',
      reqId: reqId,
      input: {
        sid: sid,
        raceNum: raceNum,
        // state を毎回送るのは重いので省略、init/sync_state で同期済み前提
      },
    });
  });
}

function predictRace(sid, raceNum) {
  if (!programData) return null;
  var stadiumProg = programData[String(sid)];
  if (!stadiumProg) return null;
  var race = stadiumProg[String(raceNum)];
  if (!race || !race.boats) return null;

  var preview = null,
    weather = null;
  if (previewData && previewData[String(sid)] && previewData[String(sid)][String(raceNum)]) {
    preview = previewData[String(sid)][String(raceNum)];
    weather = preview.weather || preview;
  }

  var boats = race.boats;
  if (!Array.isArray(boats)) return null;

  // 2026-11-29: 欠場の艇を外す（見分け方は score_helpers.js の raceAbsentBoats。結果は使わない = Web Worker と
  //   同じ入力にする）。番組表には欠場の艇も 6 艇のまま載っているので、それまでは欠場の艇も採点して、印と
  //   買い目に入れていた。採点・確率・印・買い目は、出走する艇だけで作る（確率の合計は出走する艇で 1）。
  //   欠場があると外の艇は内へ詰めて進入するので、進入の予測と「枠なり」は枠（内から何番目か）で考える。
  var absentList = absentBoatList(raceAbsentBoats(race, preview));
  var frames = null;
  if (absentList.length) {
    var _absent = {};
    absentList.forEach(function (n) {
      _absent[n] = true;
    });
    boats = raceRunners(boats, _absent);
    preview = previewWithoutBoats(preview, _absent);
    frames = raceFrames(boats);
  }
  // 着順を並べられない（出走する艇が 2 艇に満たない）レースは予想しない
  if (boats.length < 2) return null;

  // X3: preview の進入が無ければ予測を使う
  var predictedEntries = null;
  if (
    !preview ||
    !preview.boats ||
    Object.keys(preview.boats).every(function (k) {
      return preview.boats[k].racer_course_number == null;
    })
  ) {
    predictedEntries = predictEntryCourses(boats, sid);
  }
  var l1scores = [];
  boats.forEach(function (b) {
    var pv = preview && preview.boats ? preview.boats[String(b.racer_boat_number)] : null;
    var s = scoreBoatV2(b, pv, weather, boats, preview, sid, predictedEntries, raceNum);
    l1scores.push(s);
  });

  // 2026-11-20: 温度とコース事前分布の重みを定数化（L1_TEMPERATURE の説明を参照）。
  // 2026-11-30: 式は score_helpers.js の l1ProbsFromScores（番組表だけの予想 predict_program.js と同じ関数）。
  var l1probs = l1ProbsFromScores(l1scores);

  // 2026-11-29: 展示 ST の順位は previewRanks（score_helpers.js）で決める。4 艇分そろっていない時は順位なし
  //   （全艇 5 = 番組表だけの予想と同じ扱い）。展示が届く前のレースで、1 号艇が毎回「ST 1 位」になっていた。
  var _stRk = preview && preview.boats ? previewRanks(preview.boats, exhibitionStOf) : null;
  var stRanks = _stRk ? _stRk.rank : {};

  // 2026-12-01: 特徴量に渡す「レースの下ごしらえ」（1 レースで 1 つ。全艇で同じものを渡す）: 出走する艇・展示・枠・
  //   日付。隣の艇との比べと、全データの集計 (formDB) を読むのに使う（src/utils/features.js の _l2RaceCtx）。
  var l2x = {
    allBoats: boats,
    previewBoats: preview && preview.boats ? preview.boats : null,
    frames: frames,
    raceDate: race.race_date,
  };
  var features6 = boats.map(function (b) {
    var pv = preview && preview.boats ? preview.boats[String(b.racer_boat_number)] : null;
    var l1s = l1scores.find(function (s) {
      return s.boat === b.racer_boat_number;
    });
    // FIX (2026-08-11): stRanks は 0 始まり（ST 最速 = 0）。`|| 5` だと最速艇だけ
    //   rank 5（最遅）に化け、特徴量 stRankNorm が 0.167 ではなく 1.0 になっていた。
    //   学習側 (src/analysis/learning.js:163) は `!= null` を使っており、推論と
    //   学習で特徴量の意味が食い違っていた。学習側の書き方に合わせる。
    var _stR = stRanks[b.racer_boat_number];
    // 2026-11-29: 欠場のあるレースは、進入の値が無い艇に枠を進入として渡す（特徴量は、進入が無いと艇番を
    //   コースとして使うため。学習側 learning.js も同じ）。6 艇そろっているレースは、これまでどおり pv をそのまま渡す。
    if (frames) pv = previewBoatWithFrame(pv, b.racer_boat_number, frames[b.racer_boat_number]);
    // 2026-11-20: extras を渡す。従来は未指定で pairwiseH2H / motorFieldRank（レース内の相対情報）が
    //   常に定数（0 / 0.5）になり、24 次元のうち 2 本が死んでいた。学習側 (learning.js) も同じ。
    return getL2Features(b, pv, weather, l1s ? l1s.etRank : 5, _stR != null ? _stR : 5, sid, l2x);
  });
  var l2probs = l2Predict(features6);

  // Tier 3 (2026-05-24): GBDT 第 3 層の blend (model が placeholder なら no-op)
  //   _blendGBDTPrediction は ENABLE_GBDT + n_train >= GBDT_MIN_TRAIN を内部で check
  //   結果は logit 空間で blend されるため、ここでは softmax 適用前の確率を一度
  //   logit 化してから blend → softmax で再正規化する。
  if (
    typeof _blendGBDTPrediction === 'function' &&
    typeof TUNING !== 'undefined' &&
    TUNING.PREDICTION &&
    TUNING.PREDICTION.ENABLE_GBDT
  ) {
    try {
      var l2logits = l2probs.map(function (p) {
        var clipped = Math.min(0.9999, Math.max(0.0001, p));
        return Math.log(clipped / (1 - clipped));
      });
      // FIX (2026-08-11): blend しなかった場合は null が返る。以前は入力配列が
      //   そのまま返り、下の再 softmax が softmax(logit(p)) を適用して確率を
      //   無条件に鋭化させていた（placeholder モデルのため全予測に発生）。
      var blended = _blendGBDTPrediction(l2logits, features6, TUNING.PREDICTION.GBDT_BLEND_WEIGHT);
      if (Array.isArray(blended) && blended.length === l2probs.length) {
        // softmax で再正規化 (Σ=1)
        var maxL = -Infinity;
        for (var bi = 0; bi < blended.length; bi++) if (blended[bi] > maxL) maxL = blended[bi];
        var sumE = 0;
        var expL = blended.map(function (l) {
          var e = Math.exp(l - maxL);
          sumE += e;
          return e;
        });
        if (sumE > 0)
          l2probs = expL.map(function (e) {
            return e / sumE;
          });
      }
    } catch (_e) {
      // GBDT 失敗は致命にしない (L1+L2 のみで続行)
    }
  }

  // 2026-11-30: L1 と L2 を混ぜる（score_helpers.js の blendL1L2。割合は定数 L1_BLEND_WEIGHT = 0.05）。
  //   それまでは α = 300 / (300 + l2trainStep)（下限 0.05）で、端末の学習回数が少ないうちは L1 が主だった
  //   （入れたばかり = L1 だけ）。L2 の最初の重みを当てはめた値にしたので、学習回数に依らず同じ割合にする。
  // 2026-12-01: 全データの集計 (formDB) が届いていない時は、L2 を使わない（L2 の重みは、集計の値がある前提で当てはめた
  //   もの。集計が無いまま使うと、選手の評価がみな 0 になって予想が崩れる）。その間は、ルールの採点 L1 だけで出す。
  var formOk = !!(l2x._l2race && l2x._l2race.ok);
  var formMode = l2x._l2race ? l2x._l2race.mode : 0;
  var mixed = formOk ? blendL1L2(l1probs, l2probs) : l1probs.slice();
  // 2026-11-30: 艇ごとの「2 着の強さ」「3 着の強さ」（bet_generation.js の placeScores。同じ特徴量に、2 着用・3 着用の
  //   重みを掛けたもの）。印に付けて、3 連単・2 連単の確率の計算 (buildTrifectaProbDist) が使う。1 着の確率には使わない。
  //   集計が無い時は付けない（買い目は Plackett–Luce になる）。
  var placeSc = formOk ? placeScores(features6) : null;

  var finalProbs = boats.map(function (b) {
    var l1s = l1scores.find(function (s) {
      return s.boat === b.racer_boat_number;
    });
    var bIdx = boats.indexOf(b);
    return {
      boat: b.racer_boat_number,
      prob: mixed[bIdx],
      s2: placeSc ? placeSc.s2[bIdx] : null,
      s3: placeSc ? placeSc.s3[bIdx] : null,
      fm: formMode, // 特徴量の組: 0 = 展示あり・1 = 朝（2 着・3 着の表を選ぶ）
      fc: Math.round((features6[bIdx][3] || 0) * 6) || null, // 特徴量のコース（展示ありは展示の進入、朝は枠）
      score: l1s.score,
      course: l1s.course,
      etRank: l1s.etRank,
      etTime: l1s.etTime,
      reasons: l1s.reasons,
      risks: l1s.risks,
      motorLabel: l1s.motorLabel,
      motorEmoji: l1s.motorEmoji,
      motorRate: l1s.motorRate,
      boatRate: l1s.boatRate,
      form: l1s.form,
      classNum: l1s.classNum,
    };
  });
  // P1-A4: F/L ペナルティを 1着確率乗数として post-hoc 適用
  //   既存の score 減点 (-25/-15/-5) は L1 段階の減衰、本層は確率の心理的補正:
  //   F2 持ちは斡旋停止リスクで 2 着狙いに走り、1 着確率は更に 0.75 倍程度になる経験則。
  //   l1scores から fc/lc を引き、p.prob に乗算（再正規化で Σp=1 を維持）
  finalProbs.forEach(function (p) {
    var l1 = l1scores.find(function (s) {
      return s.boat === p.boat;
    });
    var fc = l1 ? l1.fc || 0 : 0;
    var lc = l1 ? l1.lc || 0 : 0;
    var mult = fc >= 2 ? 0.75 : fc >= 1 ? 0.85 : lc >= 1 ? 0.95 : 1.0;
    p.prob *= mult;
  });
  _renormalizeProbs(finalProbs);
  // FA-7 (2026-08-11): 校正「前」の確率を probRaw として保持する。
  //   _refitPlattCoeffs は履歴の mark_probs（＝校正「後」）で再フィットしており、
  //   校正の上に校正を重ねるフィードバックループになっていた。実測では収束せず
  //   a=0.6/b=-0.5 と identity の間を毎回振動し、同じレースの表示確率が
  //   「設定画面を何回開いたか」で 0.50 ⇔ 0.38 と変わる状態だった。
  //   raw を保存し、raw で fit することで不動点になる（検証済み）。
  //
  //   FA-7 で calibration を F/L 乗算の「後」に移動した。校正器が学習する入力と
  //   実際に校正器へ入る値を一致させるため（既定 identity なので出力は不変）。
  finalProbs.forEach(function (p) {
    p.probRaw = p.prob;
  });
  // PB-6: Platt scaling で確率を post-hoc 校正（identity 初期では no-op）
  //       fitting 後は ECE が改善する想定。再正規化で Σp=1 を維持
  finalProbs.forEach(function (p) {
    // 2026-05-24 (Tier 2): _applyCalibration が method (Platt/Isotonic) を自動選択
    //   sid を渡すと場別 Platt が利用可能 (場内 100 サンプル以上ある場合のみ、無ければ global)
    p.prob =
      typeof _applyCalibration === 'function' ? _applyCalibration(p.prob, sid) : _applyPlattCalibration(p.prob, sid);
  });
  _renormalizeProbs(finalProbs);
  finalProbs.sort(function (a, b) {
    return b.prob - a.prob;
  });

  var marks = finalProbs.map(function (p, i) {
    p.mark = i === 0 ? '◎' : i === 1 ? '○' : i === 2 ? '▲' : i === 3 ? '△' : '×';
    return p;
  });

  var topProb = marks[0].prob;
  var top2Prob = marks[0].prob + marks[1].prob;
  var raceType, typeLabel, typeCls;
  var wh = weather ? weather.wave_height || weather.race_wave || 0 : 0;
  var ws2 = weather ? weather.wind_speed || weather.race_wind || 0 : 0;
  // 2026-11-29: 風 5m 以上は、向きを問わず「穴」にする（本命の判定が先）。
  //   2026-11-20 に「追い風はイン有利」として追い風だけ外したが、過去 3 年のデータでは追い風も向かい風と同じだけ
  //   1 コースを弱くし、万舟率の上がり方も向きで変わらない（追い風 +2.7・向かい風 +2.9 ポイント）。
  //   実物の予測での確認: 混戦のうち風 5m 以上のレースの万舟率は 20.5%（ほかの混戦 18.0%・確率で決まる穴 19.8%）。
  var windAna = ws2 >= TUNING.RACE_TYPE.ANA_WIND_SPEED_MS;
  // PC-3: TUNING.RACE_TYPE 集約定数を使用
  var RT = TUNING.RACE_TYPE;
  if (topProb > RT.HONMEI_TOP1_MIN && top2Prob > RT.HONMEI_TOP2_MIN) {
    raceType = 'honmei';
    typeLabel = '本命';
    typeCls = 'type-honmei';
  } else if (topProb < RT.ANA_TOP1_MAX || wh >= RT.ANA_WAVE_HEIGHT_CM || windAna) {
    raceType = 'ana';
    typeLabel = '穴';
    typeCls = 'type-ana';
  } else {
    raceType = 'middle';
    typeLabel = '混戦';
    typeCls = 'type-middle';
  }

  var betCount3 = _parseBetCount(settings.betCount3, 10);
  var betCount2 = _parseBetCount(settings.betCount2, 5);
  var method = settings.betMethod || 'auto';
  // X1: EV モード優先（オッズが揃っていれば）
  var evMode = settings.evMode === true || settings.evMode === 'true';
  // P0-3: KPI モードによる race_type 別 evMin/maxBets プリセット（off で従来挙動）
  var kpiMode = settings.kpiMode || 'balanced';
  var TYPE_EVMIN = {
    roi: { honmei: 1.2, middle: 1.25, ana: 1.35 },
    balanced: { honmei: 1.1, middle: 1.15, ana: 1.25 },
    hit: { honmei: 1.0, middle: 1.05, ana: 1.1 },
  };
  var TYPE_MAXBETS = {
    roi: { honmei: 4, middle: 5, ana: 3 },
    balanced: { honmei: 6, middle: 8, ana: 5 },
    hit: { honmei: 10, middle: 12, ana: 8 },
  };
  var userEvMin = parseFloat(settings.evMin);
  var defEvMin = userEvMin || 1.15;
  var modeEvMin = kpiMode !== 'off' && TYPE_EVMIN[kpiMode] ? TYPE_EVMIN[kpiMode][raceType] : null;
  var modeMaxBets = kpiMode !== 'off' && TYPE_MAXBETS[kpiMode] ? TYPE_MAXBETS[kpiMode][raceType] : null;
  // 2026-11-20: KPI モードは「上限・下限の目安」で、ユーザーの設定を緩めない。
  //   従来はプリセットが evMin / maxBets を上書きしており、3連単「0 点（買わない）」でも 1〜8 点、
  //   EV 閾値 1.50 でも EV 1.21 の買い目が出ていた。
  //   - 点数: プリセットと設定の小さい方（0 点は常に 0 点）
  //   - EV 閾値: プリセットと、ユーザーが明示した値の大きい方
  var evOpt = {
    evMin: modeEvMin != null ? Math.max(modeEvMin, Number.isFinite(userEvMin) ? userEvMin : 0) : defEvMin,
    maxBets: modeMaxBets != null ? Math.min(modeMaxBets, betCount3) : betCount3,
    // S-04: 既定は quarter-Kelly (TUNING.KELLY.DEFAULT_FRAC=0.25)。確率推定に
    //   誤差がある前提では full/half より現実的。
    // 2026-11-20: 「0（均等配分）」が `|| 既定` で 0.25 に化けていたため、有限値ならそのまま使う。
    kellyFrac: Number.isFinite(parseFloat(settings.kellyFrac))
      ? parseFloat(settings.kellyFrac)
      : typeof TUNING !== 'undefined' && TUNING.KELLY && TUNING.KELLY.DEFAULT_FRAC != null
        ? TUNING.KELLY.DEFAULT_FRAC
        : 0.25,
    bankroll: parseInt(settings.bankroll) || 10000,
  };
  // 当該レースのオッズを取得
  var raceOddsForEV = null;
  if (oddsData && oddsData.odds) {
    var found = oddsData.odds.find(function (o) {
      return o.stadium === parseInt(sid) && o.race === parseInt(raceNum);
    });
    if (found) raceOddsForEV = found;
  }
  // 2026-11-20: EV はオッズの取得時刻を見ずに計算していた。締切直前は人気の組ほどオッズが下がるため、
  //   古いオッズの EV は過大に出る。ODDS_STALE_EV_MIN 分より古ければ EV 選定に使わない。
  var oddsAge = _raceOddsAgeMin(raceOddsForEV);
  var oddsFreshForEV = oddsAge != null && oddsAge <= ODDS_STALE_EV_MIN;
  // 2026-11-30: 「自動」は、どの判定のレースも確率順（EV を使える時は EV）。bet_generation.js の resolveBetMethod。
  method = resolveBetMethod(method, !!(evMode && raceOddsForEV && raceOddsForEV.trifecta && oddsFreshForEV));

  // X5: シナリオ展開予測（局面別 1-2-3 着分布）
  var grade = race.race_grade_number || 0;
  var scenarioRes = predictWithScenarios(boats, preview, weather, sid, grade);

  var bets = generateBetsV2(marks, method, betCount3, betCount2, raceOddsForEV, evOpt);
  bets.marks = marks;
  bets.evApplied = method === 'ev';
  bets.oddsAgeMin = oddsAge;
  bets.evSkippedStale = evMode && !!(raceOddsForEV && raceOddsForEV.trifecta) && !oddsFreshForEV;
  bets.scenarios = scenarioRes.scenarios; // {nige:0.55, sashi:0.18, ...}
  bets.scenarioDist = scenarioRes.dist; // {"1-2-3": 0.18, ...}
  bets.grade = grade;
  // X1: 単勝オッズ乖離を計算
  if (raceOddsForEV && raceOddsForEV.win) {
    var aiByBoat = [];
    for (var bi = 1; bi <= 6; bi++) {
      var fp = finalProbs.find(function (p) {
        return p.boat === bi;
      });
      aiByBoat.push(fp ? fp.prob : 0);
    }
    bets.divergence = calcOddsDivergence(aiByBoat, raceOddsForEV.win, absentList);
  }
  // 欠場の艇番（小さい順）。いる時だけ付ける（表示と履歴の保存が使う）
  if (absentList.length) bets.absent = absentList;
  bets.raceType = raceType;
  bets.typeLabel = typeLabel;
  bets.typeCls = typeCls;
  bets.weather = weather;
  bets.method = method;
  // 2026-12-01: 特徴量は、1 艇ぶんが 1,144 個（その艇の組の所だけに値）なので、記録には「組・コース・その組の項目」
  //   (l2BaseOf) を付ける（Web Worker から main へ返す量を減らす。使うのは検証の道具と検査だけ）。
  bets.l2base = features6.map(function (f) {
    return l2BaseOf(f);
  });
  bets.formOk = formOk;

  // A-03 FIX (2026-07-26): 信頼度★は「絶対確率」ではなく「ベースライン超過分
  //   (lift)」で判定する。旧: topProb >= 0.40 で★5。しかし 1 コース勝率の
  //   ベースレートは 0.55 なので「1 号艇が普通に強いだけ」の情報量ゼロの
  //   レースが最高評価になり、逆に混戦で AI が有意な判断をしたレース (混戦の
  //   穴頭など) が低評価になっていた。lift = topProb / baseline(top 艇の進入
  //   コース) を指標にする。confidence (絶対%) は表示用に従来通り残す。
  //   しきい値は critical bundle 予算を守るため rest 側にローカル定義。
  var conf = Math.round(topProb * 100);
  bets.confidence = conf;
  var _baseline =
    typeof COURSE_WIN_RATE !== 'undefined' && COURSE_WIN_RATE[marks[0].course]
      ? COURSE_WIN_RATE[marks[0].course]
      : 0.16;
  var _lift = _baseline > 0 ? topProb / _baseline : 1.0;
  bets.confLift = Math.round(_lift * 100) / 100;
  bets.confStars = _lift >= 1.35 ? 5 : _lift >= 1.2 ? 4 : _lift >= 1.08 ? 3 : _lift >= 0.95 ? 2 : 1;

  // B14 (2026-05-17): 詳細画面で表示される 🔥穴予想 (高EV chip) を bets.ana に
  //   組込んで savePrediction で履歴追跡できるようにする。EV>=1.0 が無ければ
  //   AI 確率分布の top N (1コース絡み以外) を fallback で入れる。
  bets.ana = (function () {
    // 2026-11-20: 0 点（買わない）を選べるようにした。`|| 3` と下限 1 を撤去。
    var anaTopN = Math.min(6, _parseBetCount(settings.betCountAna, 3));
    if (anaTopN === 0) return [];
    var excludeCombos = (bets.trifecta || []).map(function (t) {
      return t.combo;
    });
    if (raceOddsForEV && raceOddsForEV.trifecta && Object.keys(raceOddsForEV.trifecta).length > 0) {
      var anaRes = _pickAnaCandidates(marks, raceOddsForEV.trifecta, {
        minOdds: 30,
        minEV: 1.0,
        minOddsLoose: 15,
        topN: anaTopN,
        excludeCombos: excludeCombos,
      });
      // 2026-11-20: 買い目（履歴・回収率の対象）にするのは EV≥1.0 の主候補だけ。
      //   従来は主候補が無いと EV<1 の高オッズ組を代わりに入れていた（期待値の低い券を推奨していた）。
      //   代わりの候補は詳細画面で「参考・非推奨」として見せるだけにする。
      return anaRes.primary.map(function (p) {
        return p.combo;
      });
    }
    // オッズ未取得: AI 確率分布の上位（1着が1番人気でないもの）を穴候補に
    if (marks && marks.length >= 3) {
      var dist = buildTrifectaProbDist(marks);
      var top1Boat = marks[0].boat;
      var excludeSet = {};
      excludeCombos.forEach(function (c) {
        if (c) excludeSet[String(c)] = true;
      });
      var cands = [];
      for (var k in dist) {
        if (!Object.prototype.hasOwnProperty.call(dist, k)) continue;
        if (k.split('-')[0] === String(top1Boat)) continue;
        if (excludeSet[k]) continue;
        cands.push({ combo: k, prob: dist[k] });
      }
      cands.sort(function (a, b) {
        return b.prob - a.prob;
      });
      return cands.slice(0, anaTopN).map(function (c) {
        return c.combo;
      });
    }
    return [];
  })();

  return bets;
}

// オッズの鮮度（分）。このレースの live 取得時刻 (_live_at, ms) と bulk の updated_at の新しい方。
//   どちらも無ければ null。
var ODDS_STALE_EV_MIN = 10;
function _raceOddsAgeMin(raceOdds, now) {
  var t = 0;
  if (raceOdds && Number.isFinite(raceOdds._live_at)) t = raceOdds._live_at;
  if (typeof oddsData !== 'undefined' && oddsData && oddsData.updated_at) {
    var b = Date.parse(oddsData.updated_at);
    if (Number.isFinite(b) && b > t) t = b;
  }
  if (!t) return null;
  return Math.max(0, Math.round(((now || Date.now()) - t) / 60000));
}
globalThis._raceOddsAgeMin = _raceOddsAgeMin;
globalThis.ODDS_STALE_EV_MIN = ODDS_STALE_EV_MIN;

// globalThis export (REST_ONLY)
globalThis.predictRace = predictRace;
globalThis.predictRaceAsync = predictRaceAsync;
