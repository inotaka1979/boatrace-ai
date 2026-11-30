// Phase 2 完遂続き (Clearwing patterns): src/analysis/predict_program.js
//
// Analysis 層: 番組予想 (展示走行前) のロジック。出走表データだけで予想する
// 朝段階の予想。直前予想 (src/analysis/predict_race.js の predictRace) と
// 分離されている理由:
//   - 番組予想は preview / weather / 展示タイム / ST を持たない
//   - 採点 (L1) に展示・気象を渡さない。L2 は、展示の無い特徴量（順位なし）で同じ重みを使う
//   - 2026-11-30: 点数 → 確率の式と、L1・L2 の混ぜ方は predict_race.js と同じ（score_helpers.js の
//     l1ProbsFromScores / blendL1L2）。それまでは exp(score / 15)（コースの事前分布なし）と、別の混ぜ方だった。
//   - レース時刻が近づくと predictRace が上書きする
//
// build/build.mjs が IIFE bundle して assets/app.js の
//   /* BUILD:ANALYSIS_PREDICT_PROGRAM:START */ ... /* BUILD:ANALYSIS_PREDICT_PROGRAM:END */
// に注入する。split_app.py の REST_ONLY_BUILD_MARKERS に登録。
//
// 依存 (canonical assets/app.js / src/analysis/score_boat.js):
//   programData / scoreBoatV2 / predictEntryCourses /
//   TUNING / _applyPlattCalibration / 等
//
// Public (globalThis に export):
//   predictRaceProgram

'use strict';

function predictRaceProgram(sid, raceNum) {
  if (!programData) return null;
  var stadiumProg = programData[String(sid)];
  if (!stadiumProg) return null;
  var race = stadiumProg[String(raceNum)];
  if (!race || !race.boats) return null;
  var boats = race.boats;
  if (!Array.isArray(boats)) return null;

  // 2026-11-29: 欠場の艇を外す（predict_race.js と同じ。番組表だけの予想でも、出走しない艇には印を付けない）。
  //   previews は、欠場を見分けるためだけに読む（展示・気象は、これまでどおり採点に使わない）。
  var _pvRow = null;
  if (typeof previewData !== 'undefined' && previewData && previewData[String(sid)]) {
    _pvRow = previewData[String(sid)][String(raceNum)] || null;
  }
  var absentList = absentBoatList(raceAbsentBoats(race, _pvRow));
  var frames = null;
  if (absentList.length) {
    var _absent = {};
    absentList.forEach(function (n) {
      _absent[n] = true;
    });
    boats = raceRunners(boats, _absent);
    frames = raceFrames(boats);
  }
  if (boats.length < 2) return null;

  // preview=null, weather=null で scoreBoatV2 を呼ぶ → E(展示)とF(風)がスキップ
  // X3: 出走表段階でも進入予測を効かせる
  var predictedEntries = predictEntryCourses(boats, sid);
  var l1scores = [];
  boats.forEach(function (b) {
    var s = scoreBoatV2(b, null, null, boats, null, sid, predictedEntries, raceNum);
    l1scores.push(s);
  });

  var l1probs = l1ProbsFromScores(l1scores);

  // Layer2（展示なしの特徴量）
  // 2026-12-01: レースの下ごしらえ（predict_race.js と同じ形。展示は渡さない = 朝の重みの組になる）
  var l2x = {
    allBoats: boats,
    previewBoats: null,
    frames: frames,
    raceDate: race.race_date,
  };
  var features6 = boats.map(function (b) {
    var l1s = l1scores.find(function (s) {
      return s.boat === b.racer_boat_number;
    });
    // 欠場のあるレースは、枠を進入として渡す（predict_race.js と同じ）
    var pvL2 = frames ? previewBoatWithFrame(null, b.racer_boat_number, frames[b.racer_boat_number]) : null;
    // 2026-11-30: extras（レース内の相対の特徴量 = モーターの順位など）を、予想 predict_race.js・学習 learning.js と
    //   同じく渡す。渡さないと、その項目が定数になり、当てはめた重みと合わない。
    return getL2Features(b, pvL2, null, l1s ? l1s.etRank : 5, 5, sid, l2x);
  });
  var l2probs = l2Predict(features6);

  // 2026-11-30: L1 と L2 の混ぜ方は predict_race.js と同じ（score_helpers.js の blendL1L2）。
  //   それまでは α = 600 / (600 + l2trainStep)（下限 0.05）。
  // 2026-12-01: 全データの集計が届いていない時は、L1 だけで出す（predict_race.js と同じ）
  var formOk = !!(l2x._l2race && l2x._l2race.ok);
  var formMode = l2x._l2race ? l2x._l2race.mode : 1;
  var mixed = formOk ? blendL1L2(l1probs, l2probs) : l1probs.slice();
  // 2026-11-30: 2 着・3 着の強さ（predict_race.js と同じ。bet_generation.js の placeScores）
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
      fm: formMode,
      fc: Math.round((features6[bIdx][3] || 0) * 6) || null,
      score: l1s.score,
      course: l1s.course,
      reasons: l1s.reasons,
      risks: l1s.risks,
      motorLabel: l1s.motorLabel,
      motorEmoji: l1s.motorEmoji,
      motorRate: l1s.motorRate,
      classNum: l1s.classNum,
    };
  });
  // P1-A4: F/L 1着確率乗数（番組予想にも適用）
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
  // FA-7: 校正前の確率を保持（再校正はこの raw で fit する。詳細は predict_race.js）
  finalProbs.forEach(function (p) {
    p.probRaw = p.prob;
  });
  // PB-6 + Tier 2: 統一 calibration (Platt/Isotonic auto-select、場別あり)
  finalProbs.forEach(function (p) {
    p.prob =
      typeof _applyCalibration === 'function' ? _applyCalibration(p.prob, sid) : _applyPlattCalibration(p.prob, sid);
  });
  _renormalizeProbs(finalProbs);
  finalProbs.sort(function (a, b) {
    return b.prob - a.prob;
  });
  finalProbs.forEach(function (p, i) {
    p.mark = i === 0 ? '◎' : i === 1 ? '○' : i === 2 ? '▲' : i === 3 ? '△' : '×';
  });

  var topProb = finalProbs[0].prob;
  var top2Prob = finalProbs[0].prob + finalProbs[1].prob;
  var raceType, typeLabel;
  // PC-3: TUNING.RACE_TYPE 集約定数を使用（環境補正は呼出側で済んでいる前提）
  var RT2 = TUNING.RACE_TYPE;
  if (topProb > RT2.HONMEI_TOP1_MIN && top2Prob > RT2.HONMEI_TOP2_MIN) {
    raceType = 'honmei';
    typeLabel = '本命';
  } else if (topProb < RT2.ANA_TOP1_MAX) {
    raceType = 'ana';
    typeLabel = '穴';
  } else {
    raceType = 'middle';
    typeLabel = '混戦';
  }

  var out = { marks: finalProbs, raceType: raceType, typeLabel: typeLabel, confidence: Math.round(topProb * 100) };
  if (absentList.length) out.absent = absentList; // 欠場の艇番（いる時だけ）
  return out;
}

// globalThis export (REST_ONLY)

globalThis.predictRaceProgram = predictRaceProgram;
