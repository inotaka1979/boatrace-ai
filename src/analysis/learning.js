// Phase 2 完遂続編 (Clearwing patterns): src/analysis/learning.js
//
// Analysis 層: results 受信時の L2 学習バッチ処理 (main thread + Web Worker
// オフロード)。learnFromResults は Worker が利用可能なら learnFromResultsViaWorker
// に委譲、失敗時は main thread でフォールバック学習を実行する。
//
// build/build.mjs が IIFE bundle して assets/app.js の
//   /* BUILD:ANALYSIS_LEARNING:START */ ... /* BUILD:ANALYSIS_LEARNING:END */
// に注入する。split_app.py の REST_ONLY_BUILD_MARKERS に登録 — 学習は
// loadDeferredData の中で実行されるため critical 起動には不要。
//
// ⚠️ Twin maintenance 注意:
//   worker_predictor.js の batchLearnFromResults() (~130 行) と
//   ロジック等価。Worker context は postMessage 経由で input を受け取り
//   ローカル l2weights / _featureStats / l2learnedKeys を更新する。
//   本ファイルの learnFromResults を編集する場合、worker 側も同期する。
//   抜本対策 (共有 ESM import 化) は次次 PR の課題 (docs/architecture.md § 9)。
//
// 依存 (canonical / 他 bundle の globals):
//   _getAppWorker / _appWorkerReqId / _appWorkerCallbacks / _syncWorkerState (worker registration)
//   resultData / programData / previewData / l2weights / _featureStats /
//     l2trainStep / l2learnedKeys (state)
//   L2_KEY_LIMIT (定数)
//   getL2Features / l2Update / _yieldToMain (analysis bundle / 既存)
//   pf / jstYmd / safeSet (util)
//
// Public (globalThis に export):
//   learnFromResults / learnFromResultsViaWorker

'use strict';

// 学習のキー（日付_場_R）に使う日付。programData の race_date、無ければ今日 (JST)。
//   worker_predictor.js の batchLearnFromResults も同じ決め方（手書きの写し）。
function _learnDateKey() {
  try {
    for (var s in programData) {
      var stadiums = programData[s];
      for (var r in stadiums) {
        var pgm = stadiums[r];
        if (pgm && pgm.race_date) return String(pgm.race_date).replace(/-/g, '');
      }
    }
  } catch (_) {}
  return jstYmd(0);
}

// まだ学習していない確定レースがあるか（下の学習のループと同じ条件で、最初の 1 件を探す）。
function _hasUnlearnedResult(dateKey) {
  for (var sid in resultData) {
    var races = resultData[sid];
    for (var rn in races) {
      var race = races[rn];
      if (!race || !race.isFinished || !race.results || !race.results.length) continue;
      var prog = programData[sid] && programData[sid][rn];
      if (!prog || !prog.boats || !Array.isArray(prog.boats)) continue;
      var key = dateKey + '_' + sid + '_' + rn;
      if (l2learnedKeys[key]) continue;
      if (globalThis._dbAppliedKeys && globalThis._dbAppliedKeys[key]) continue;
      return true;
    }
  }
  return false;
}

async function learnFromResultsViaWorker() {
  var w = _getAppWorker();
  if (!w || !resultData || !programData || !previewData) return null;
  // 2026-11-30: 学習の前に、main の今の状態（選手 DB・場 DB・対戦成績など）を worker に送る。
  //   worker が特徴量を作る時に使う DB は、sync_state で届いた分だけ。その回の最初の学習は、どの sync_state よりも
  //   先に走るので（同期は、予想の保存・後追いの直前だけだった）、worker の DB は空のままで、選手のコース別成績・
  //   直近の着順・場のコース別成績が「無い」特徴量で重みを動かしていた。予想の時は DB があるので、学習と予想で
  //   特徴量の意味が食い違い、1 コースの艇を高く見すぎる重みになる（再生: 検証期間の logloss 1.21 → 1.37、
  //   1 コースの確率 0.56 → 0.72。docs/history/2026-11-5.md）。
  _syncWorkerState();
  return new Promise(function (resolve) {
    var reqId = ++_appWorkerReqId;
    _appWorkerCallbacks.set(reqId, function (msg) {
      if (msg.type !== 'batch_learn_done' || !msg.result) {
        resolve(null);
        return;
      }
      var r = msg.result;
      // worker からの更新を main state に反映
      if (Array.isArray(r.l2weights)) l2weights = r.l2weights;
      if (r.featureStats) _featureStats = r.featureStats;
      if (typeof r.trainStep === 'number') l2trainStep = r.trainStep;
      if (r.learnedKeys) l2learnedKeys = r.learnedKeys;
      // 永続化
      try {
        safeSet('boatrace_weights', l2weights);
      } catch (_) {}
      try {
        safeSet('boatrace_trainstep', l2trainStep);
      } catch (_) {}
      try {
        safeSet('boatrace_featurestats', _featureStats);
      } catch (_) {}
      try {
        safeSet('boatrace_learned', l2learnedKeys);
      } catch (_) {}
      console.log('[PG-9] worker learned ' + r.learnedThisCall + ' new races');
      resolve(r);
    });
    w.postMessage({
      type: 'batch_learn',
      reqId: reqId,
      input: {
        resultData: resultData,
        programData: programData,
        previewData: previewData,
        state: {
          l2weights: l2weights,
          featureStats: _featureStats,
          trainStep: l2trainStep,
          learnedKeys: l2learnedKeys,
          dbAppliedKeys: globalThis._dbAppliedKeys || null,
        },
      },
    });
  });
}

async function learnFromResults() {
  // 2026-12-01: 端末の学習は止めた（assets/app.js の L2_LR0 = 0 の説明を参照）。学習率が 0 の時は何もしない
  //   （Web Worker へ結果を送ることも、学習済みの控えを書くこともしない）。
  if (!(L2_LR0 > 0)) return;
  if (!resultData || !programData || !previewData) return;
  // PB-1: 当日（programData の race_date）を学習キーの一部に採用
  var dateKey = _learnDateKey();
  // 2026-11-30: 新しく学習するレースが無ければ、何もしない。それまでは、画面を更新するたびに結果・番組表・展示を
  //   まるごと worker へ送っていた（学習の前の状態の同期も足したので、要る時だけにする）。
  if (!_hasUnlearnedResult(dateKey)) return;
  // PG-9: Worker 利用可能なら Worker 経由
  if (_getAppWorker()) {
    var workerResult = await learnFromResultsViaWorker();
    if (workerResult) return;
    // Worker 失敗時は main thread fallback (下に続く)
  }
  var learnedThisCall = 0;
  var iterCount = 0; // PE-9: yield カウンタ
  for (var sid in resultData) {
    var races = resultData[sid];
    for (var rn in races) {
      var race = races[rn];
      if (!race || !race.isFinished || !race.results || !race.results.length) continue;
      var prog = programData[sid] && programData[sid][rn];
      var prev = previewData[sid] && previewData[sid][rn];
      if (!prog || !prog.boats || !Array.isArray(prog.boats)) continue;

      // PB-1: 同レースの二重学習を防ぐ
      var key = dateKey + '_' + sid + '_' + rn;
      if (l2learnedKeys[key]) continue;
      // 2026-11-20: このレースの結果が既に racerDB / stadiumDB に入っていれば学習しない
      //   （特徴量に当該レースの着順が混ざる = リーク）。通常経路は学習 → DB 更新の順なので該当しない。
      if (globalThis._dbAppliedKeys && globalThis._dbAppliedKeys[key]) continue;

      var sorted = race.results.slice().sort(function (a, b) {
        return a.place - b.place;
      });
      var winnerBoat = sorted[0].racer_boat_number;

      // 2026-11-29: 展示 ST・展示タイムの順位は、予想と同じ previewRanks（score_helpers.js）で決める。
      //   それまでは、届いていない艇を 99（展示タイムは 0 のまま = 最速）として並べていて、展示の無いレースでは
      //   1 号艇が「順位 1 位」の特徴量で学習されていた（予想の側も同じ並びだったので、同時に直す）。
      // 2026-11-29: 欠場の艇は学習に入れない（出走した艇だけで 1 着を当てる。予想 predict_race.js と同じ扱い）。
      //   学習は結果のあるレースだけなので、結果の着順コード（欠場 = 16）も見る。それまでは欠場の艇も、
      //   展示の値が無い艇（順位は最下位）として 6 艇で学習していた。
      var absent = raceAbsentBoats(prog, prev, race);
      var lBoats = prog.boats;
      var lPrev = prev;
      var lFrames = null;
      if (absentBoatList(absent).length) {
        lBoats = raceRunners(prog.boats, absent);
        lPrev = previewWithoutBoats(prev, absent);
        lFrames = raceFrames(lBoats);
      }
      if (lBoats.length < 2) continue;

      var _stRk = lPrev && lPrev.boats ? previewRanks(lPrev.boats, exhibitionStOf) : null;
      var _etRk = lPrev && lPrev.boats ? previewRanks(lPrev.boats, exhibitionTimeOf) : null;
      var stRanks = _stRk ? _stRk.rank : {};
      var etRanks = _etRk ? _etRk.rank : {};

      var weather = prev && prev.weather ? prev.weather : null;
      // 2026-12-01: レースの下ごしらえ（予想 predict_race.js と同じ形）
      var l2x = {
        allBoats: lBoats,
        previewBoats: lPrev && lPrev.boats ? lPrev.boats : null,
        frames: lFrames,
        raceDate: prog.race_date,
      };
      var features6 = lBoats.map(function (b) {
        var pv = lPrev && lPrev.boats ? lPrev.boats[String(b.racer_boat_number)] : null;
        if (lFrames) pv = previewBoatWithFrame(pv, b.racer_boat_number, lFrames[b.racer_boat_number]);
        return getL2Features(
          b,
          pv,
          weather,
          etRanks[b.racer_boat_number] != null ? etRanks[b.racer_boat_number] : 5,
          stRanks[b.racer_boat_number] != null ? stRanks[b.racer_boat_number] : 5,
          sid,
          l2x // 2026-11-20: 推論と同じく渡す（pairwiseH2H / motorFieldRank が定数だった）
        );
      });
      var winnerIdx = lBoats.findIndex(function (b) {
        return b.racer_boat_number === winnerBoat;
      });
      if (winnerIdx >= 0) {
        l2Update(features6, winnerIdx);
        l2learnedKeys[key] = 1;
        learnedThisCall++;
      }
      // PE-9: 6 レース毎にメインスレッドへ譲る (TBT/INP 改善)
      iterCount++;
      if (iterCount % 6 === 0) await _yieldToMain();
    }
  }
  if (learnedThisCall > 0) {
    // PB-1: 上限超過時は古いキーから切り捨て（FIFO 風: 単純に keys[].slice）
    var keys = Object.keys(l2learnedKeys);
    if (keys.length > L2_KEY_LIMIT) {
      var keep = keys.slice(-L2_KEY_LIMIT);
      var trimmed = {};
      for (var i = 0; i < keep.length; i++) trimmed[keep[i]] = 1;
      l2learnedKeys = trimmed;
    }
    safeSet('boatrace_learned', l2learnedKeys); // PB-1
    console.log(
      '[L2] learned ' +
        learnedThisCall +
        ' new races (total t=' +
        l2trainStep +
        ', tracked keys=' +
        Object.keys(l2learnedKeys).length +
        ')'
    );
  }
}

// globalThis export (REST_ONLY)
globalThis.learnFromResults = learnFromResults;
globalThis.learnFromResultsViaWorker = learnFromResultsViaWorker;
