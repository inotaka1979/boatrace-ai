// PG-2: Worker 用予測モジュール
// 自動生成される領域（build/build.mjs）:
//   BUILD:CAPABILITIES_WORKER     … src/capabilities-worker.js
//   BUILD:WORKER_SHARED_CONSTANTS … assets/app.js のトップレベル定数を転記
//   BUILD:WORKER_TWIN_SYNCED      … src/utils + src/analysis の予測ロジック
//   それ以外（worker の state 宣言と worker 専用 helper）は手動メンテ。

'use strict';

/* BUILD:CAPABILITIES_WORKER:START */
"use strict";
(() => {
  // ../src/capabilities-worker.js
  var WorkerCapabilities = class {
    constructor() {
      this._sync = /* @__PURE__ */ new Map();
      this._async = /* @__PURE__ */ new Map();
    }
    detectSync() {
      this._set("abort_timeout", typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function");
      this._set("fetch", typeof fetch === "function");
      this._set("indexed_db", typeof indexedDB !== "undefined");
      this._set("cache_api", typeof caches !== "undefined");
      this._set("local_storage", false);
      this._set("scheduler_post_task", typeof scheduler !== "undefined" && typeof scheduler.postTask === "function");
      this._set("scheduler_yield", typeof scheduler !== "undefined" && typeof scheduler.yield === "function");
      this._set("worker", typeof Worker !== "undefined");
    }
    _set(name, value) {
      this._sync.set(name, value === true);
    }
    has(name) {
      if (this._sync.has(name)) return this._sync.get(name) === true;
      if (this._async.has(name)) return this._async.get(name) === true;
      return false;
    }
    refresh(_name) {
      this.detectSync();
    }
    list() {
      return Array.from(this._sync.keys()).concat(Array.from(this._async.keys()));
    }
    makeTimeoutSignal(ms) {
      if (this.has("abort_timeout")) {
        return AbortSignal.timeout(ms);
      }
      const c = new AbortController();
      setTimeout(() => {
        try {
          c.abort();
        } catch (_) {
        }
      }, ms);
      return c.signal;
    }
    runIdle(fn, opts) {
      if (this.has("scheduler_post_task")) {
        return scheduler.postTask(fn, { priority: "background", ...opts || {} });
      }
      return setTimeout(fn, opts && opts.delay || 0);
    }
  };
  var workerCaps = new WorkerCapabilities();
  workerCaps.detectSync();
  var _g = (
    /** @type {any} */
    globalThis
  );
  _g.capabilities = workerCaps;
  _g.WorkerCapabilities = WorkerCapabilities;
})();

/* BUILD:CAPABILITIES_WORKER:END */

/* BUILD:WORKER_SHARED_CONSTANTS:START */
// 自動生成: assets/app.js から転記（build/build.mjs の WORKER_SHARED_CONSTANTS）。手で編集しない。
var COURSE_WIN_RATE={1:0.55,2:0.14,3:0.12,4:0.11,5:0.06,6:0.02};
var COURSE_MULTIPLIER=35;
var ET_COURSE_DECAY={1:1.0,2:1.0,3:0.9,4:0.8,5:0.6,6:0.5};
var DEFAULT_COURSE_TECHNIQUE={
  1:{nige:0.88,sashi:0.02,makuri:0,makuriSashi:0,nuki:0.08,megumare:0.02},
  2:{nige:0,sashi:0.60,makuri:0.25,makuriSashi:0,nuki:0.10,megumare:0.05},
  3:{nige:0,sashi:0.15,makuri:0.40,makuriSashi:0.35,nuki:0.07,megumare:0.03},
  4:{nige:0,sashi:0.20,makuri:0.30,makuriSashi:0.35,nuki:0.10,megumare:0.05},
  5:{nige:0,sashi:0.10,makuri:0.45,makuriSashi:0.30,nuki:0.10,megumare:0.05},
  6:{nige:0,sashi:0.15,makuri:0.35,makuriSashi:0.30,nuki:0.10,megumare:0.10}
};
var L2_INIT_WEIGHTS=[];
var L2_BIAS=0;
var L2_LR0       = 0;
var L2_LR_TAU    = 100000;
var L2_LAMBDA    = 1e-4;
var L2_KEY_LIMIT = 10000;
var COURSE_LOG_PRIOR = [
  Math.log(COURSE_WIN_RATE[1]||0.55),
  Math.log(COURSE_WIN_RATE[2]||0.14),
  Math.log(COURSE_WIN_RATE[3]||0.12),
  Math.log(COURSE_WIN_RATE[4]||0.11),
  Math.log(COURSE_WIN_RATE[5]||0.06),
  Math.log(COURSE_WIN_RATE[6]||0.02)
];
var L1_TEMPERATURE = 25;
var L1_COURSE_PRIOR_WEIGHT = 0.3;
var MODEL_VERSION = 7;
var FEATURE_DIM = 1468;
var TUNING = Object.freeze({
  // レースタイプ判定（top1 確率 / top2 累積 / 環境ペナルティ）
  // FIX: 旧しきい値 (top1>0.40, top2>0.55, top1<0.25) ではボートレース 1コース
  //   優位性により大半が本命判定 → 穴/混戦が極端に少なくユーザに偏り。
  //   30/49/21 程度の分布になるように再調整。
  RACE_TYPE: Object.freeze({
    HONMEI_TOP1_MIN: 0.50,        // top1 これ以上で本命候補（旧 0.40）
    HONMEI_TOP2_MIN: 0.65,        // 本命は top1+top2 ≥ 0.65 を満たす必要（旧 0.55）
    ANA_TOP1_MAX: 0.32,           // top1 これ未満は穴候補（旧 0.25）
    ANA_WAVE_HEIGHT_CM: 7,        // 波高 cm 以上で穴判定
    ANA_WIND_SPEED_MS: 5,         // 風速 m/s 以上で穴判定
  }),
  // EV / Kelly（X1 設計 / S-04 2026-07-26 安全化）
  //   MIN_STAKE_RATIO(=0.005) と ENABLE_STAKE_SUGGESTION(=false) は
  //   src/analysis/bet_generation.js / predict_race.js 側の既定にフォールバックする
  //   （critical bundle 予算を守るため TUNING には持たない。有効化時はそちらを編集）。
  KELLY: Object.freeze({
    DEFAULT_FRAC: 0.25,          // quarter-Kelly（確率推定に誤差がある前提の現実解）
    MIN_FRAC: 0.0,               // 最低 fraction（負ベット禁止）
    MAX_STAKE_RATIO: 0.05,       // 1 レースあたり bankroll の 5% を上限（旧 1.0 は破産リスク）
  }),
  // L2 ロジ回帰（PB で改善予定: LR decay / L2 正則化）
  L2: Object.freeze({
    LR: 0.01,
    BIAS_INIT: 0,
  }),
  // PB-5/6/7: 予測パイプライン拡張（既定値で互換性維持）
  PREDICTION: Object.freeze({
    ENABLE_ZSCORE: false,        // PB-7: z-score 正規化（既存重みと整合しないため既定 OFF）
    ENABLE_PLATT: true,          // PB-6: Platt scaling（identity 初期値で常時 ON 安全）
    STACKING_MODE: 'shrinkage',  // PB-5: 'shrinkage' | 'residual'（既定は線形融合）
    PLATT_MIN_SAMPLES: 200,      // Platt fit に必要な履歴最低件数
    ZSCORE_WARMUP_N: 100,        // z-score 適用開始までの観測数
    // Tier 3 (2026-05-24): GBDT 第 3 層
    //   gbdt_model.json (n_train >= GBDT_MIN_TRAIN) があれば _blendGBDTPrediction
    //   が L1+L2 logit に blend する。placeholder 中は何もしない (safety)。
    ENABLE_GBDT: true,           // 既定 ON: model 側 n_train で gating されるため安全
    GBDT_BLEND_WEIGHT: 0.3,      // GBDT 寄与の割合 (1-w)*L1L2 + w*GBDT
    GBDT_MIN_TRAIN: 5000,        // model.n_train がこの未満なら blend を見送り
  }),
});
var SCENARIO_PRIORS_BY_GRADE = {
  0:  { nige: 0.55, sashi: 0.15, makuri: 0.15, makuriSashi: 0.10, other: 0.05 },  // 一般
  1:  { nige: 0.55, sashi: 0.18, makuri: 0.13, makuriSashi: 0.10, other: 0.04 },
  2:  { nige: 0.50, sashi: 0.18, makuri: 0.17, makuriSashi: 0.10, other: 0.05 },
  3:  { nige: 0.48, sashi: 0.20, makuri: 0.17, makuriSashi: 0.10, other: 0.05 },
  4:  { nige: 0.45, sashi: 0.22, makuri: 0.18, makuriSashi: 0.10, other: 0.05 },  // SG はトップ選手で逃げ崩れも多い
  5:  { nige: 0.65, sashi: 0.13, makuri: 0.10, makuriSashi: 0.07, other: 0.05 },  // 女子戦は逃げ率高
};
var SCENARIO_DIST = {
  nige: {       // 1コース逃げ
    '1-2-3': 0.20, '1-3-2': 0.15, '1-2-4': 0.10, '1-4-2': 0.08,
    '1-3-4': 0.08, '1-4-3': 0.06, '1-2-5': 0.05, '1-5-2': 0.04,
    '1-3-5': 0.04, '1-5-3': 0.03, '1-2-6': 0.03, '1-6-2': 0.02,
    '1-3-6': 0.02, '1-4-5': 0.02, '1-5-4': 0.02, '1-4-6': 0.02,
    '1-6-3': 0.02, '1-6-4': 0.02,
  },
  sashi: {      // 2コース差し
    '2-1-3': 0.18, '2-1-4': 0.12, '2-3-1': 0.10, '2-1-5': 0.08,
    '2-4-1': 0.08, '2-3-4': 0.06, '2-1-6': 0.05, '2-4-3': 0.05,
    '2-5-1': 0.05, '2-3-5': 0.04, '2-4-5': 0.04, '2-5-3': 0.03,
    '2-6-1': 0.03, '2-5-4': 0.03, '2-6-3': 0.03, '2-6-4': 0.03,
  },
  makuri: {     // 3-4 コースまくり (主に4コース)
    '4-2-3': 0.10, '4-1-2': 0.10, '4-2-1': 0.08, '4-3-2': 0.08,
    '4-1-3': 0.07, '4-3-1': 0.06, '3-1-2': 0.08, '3-2-1': 0.07,
    '3-2-4': 0.05, '3-1-4': 0.05, '4-2-5': 0.04, '4-5-2': 0.04,
    '3-4-2': 0.03, '3-1-5': 0.03, '4-1-5': 0.03, '4-5-1': 0.03,
    '3-5-1': 0.03, '3-2-5': 0.03,
  },
  makuriSashi: {  // 3-4 コースまくり差し
    '3-1-2': 0.12, '3-2-1': 0.10, '4-1-2': 0.10, '4-2-1': 0.08,
    '3-1-4': 0.08, '3-2-4': 0.06, '4-1-3': 0.07, '4-3-1': 0.06,
    '3-4-1': 0.05, '4-2-3': 0.05, '3-2-5': 0.04, '4-1-5': 0.04,
    '3-1-5': 0.03, '4-2-5': 0.03, '3-5-1': 0.03, '4-3-2': 0.03,
  },
  other: {      // 5/6 コース穴含む
    '5-1-2': 0.08, '5-2-1': 0.07, '6-1-2': 0.07, '6-2-1': 0.06,
    '5-1-3': 0.05, '5-3-1': 0.05, '6-1-3': 0.05, '6-3-1': 0.04,
    '5-2-3': 0.04, '5-4-1': 0.04, '6-2-4': 0.04, '6-4-1': 0.03,
    '5-3-2': 0.03, '5-4-2': 0.03, '6-1-4': 0.03, '6-4-2': 0.03,
    '5-2-4': 0.03, '5-1-4': 0.03, '6-3-2': 0.03,
  },
};
var HEAD_WIND_DIRS = [11,12,13,14,15];
var TAIL_WIND_DIRS = [3,4,5,6,7];
var TIDE_COURSE_BIAS = {
  rising:  {1:-3, 2:-2, 3:0, 4:+2, 5:+3, 6:+2},   // 上げ潮: センター/アウト有利
  falling: {1:+4, 2:+2, 3:0, 4:-2, 5:-3, 6:-2},   // 下げ潮: イン残り
  high:    {1:-5, 2:-3, 3:0, 4:+3, 5:+4, 6:+3},
  low:     {1:+5, 2:+3, 3:0, 4:-3, 5:-4, 6:-3},
};
var DEFAULT_ENTRY_BY_STADIUM = {
  // 桐生 / 平和島 / 江戸川 / 戸田: 前付け少なめ
  '01': {1:{1:0.99,2:0.01},2:{2:0.97,1:0.02,3:0.01},3:{3:0.95,2:0.03,4:0.02},4:{4:0.94,3:0.04,5:0.02},5:{5:0.92,4:0.05,6:0.03},6:{6:0.95,5:0.04,4:0.01}},
  // 平和島 / 多摩川 / 浜名湖 / 蒲郡: 中程度
  '02': {1:{1:0.85,2:0.10,3:0.05},2:{2:0.80,1:0.10,3:0.10},3:{3:0.75,2:0.15,4:0.10},4:{4:0.70,3:0.15,2:0.10,5:0.05},5:{5:0.70,4:0.20,6:0.10},6:{6:0.75,5:0.20,4:0.05}},
  // 住之江 / 尼崎 / 鳴門 / 丸亀: 前付け多い
  '12': {1:{1:0.75,2:0.15,3:0.10},2:{2:0.70,1:0.15,3:0.15},3:{3:0.65,2:0.20,4:0.15},4:{4:0.60,3:0.20,2:0.15,5:0.05},5:{5:0.60,4:0.25,6:0.10,3:0.05},6:{6:0.65,5:0.25,4:0.10}},
};
var GLOBAL_DEFAULT_ENTRY = {1:{1:0.92,2:0.05,3:0.03},2:{2:0.88,1:0.08,3:0.04},3:{3:0.85,2:0.08,4:0.05,1:0.02},4:{4:0.82,3:0.10,5:0.05,2:0.03},5:{5:0.78,4:0.13,6:0.07,3:0.02},6:{6:0.85,5:0.10,4:0.05}};
var ST_CLASS_BASELINE = { 1: 0.13, 2: 0.15, 3: 0.16, 4: 0.17 };
var CLASS_COURSE_MULT = [
  [1.10, 1.02, 1.00, 0.85],
  [1.08, 1.02, 1.00, 0.88],
  [1.06, 1.02, 1.00, 0.92],
  [1.05, 1.02, 1.00, 0.94],
  [1.03, 1.01, 1.00, 0.97],
  [1.02, 1.01, 1.00, 0.98]
];
/* BUILD:WORKER_SHARED_CONSTANTS:END */

// PG-3: Worker state (init/sync メッセージで main thread から受信)
var racerDB = {};
var stadiumDB = {};
var pairwiseDB = {};
var stadiumMotorStats = {};
var stadiumExhibitionStats = {};
var formDB = null; // 2026-12-01: 選手・モーター・場の成績の集計（main から sync_state で届く。特徴量が読む）
var l2weights = L2_INIT_WEIGHTS; // 2026-12-01: 配った重みの配列そのもの（値は下の l2_weights.js が入れる。main から sync_state で届けば、それに替わる）
var _featureStats = { mean: new Array(FEATURE_DIM).fill(0), m2: new Array(FEATURE_DIM).fill(0), n: 0 };
var _plattCoeffs = { a: 1.0, b: 0.0, fittedAt: 0, n: 0 };
var _stackingGamma = 0.0;
var tideData = null;
// 2026-11-19: predictRace / 校正が参照するのに宣言・同期されておらず、worker 経路で
//   ReferenceError になっていた state。既定値は app.js の未保存時と同じ。
var settings = { betCount3: 10, betCount2: 5, betCountAna: 3, betMethod: 'auto' };
var _plattCoeffsByStadium = {};
var _isotonicCoeffs = null;
var _origExhibIndex = {};   // 2026-11-20: main から sync_state で受ける（オリジナル展示）
var _calibrationMethod = 'platt';

// ダミー data accessors (worker は programData / previewData を main から受取)
var programData = null;
var previewData = null;
var oddsData = null;

// safeSet shim — Worker は localStorage 非対応 (DedicatedWorker spec)。
//   src/analysis/* と等価な l2Update 等を sync するため、本シムを no-op として定義。
//   永続化は batchLearnFromResults が postMessage で main に state を返す経路で行う。
//   (Phase 2 完遂続編: scripts/tests/test_worker_twin_sync.js で main / worker 関数等価性を保証)
function safeSet(_k, _v) { /* no-op in worker; main thread persists via batchLearnFromResults */ }

/* BUILD:WORKER_TWIN_SYNCED:START */
"use strict";
(() => {
  function softmax(logits) {
    if (!Array.isArray(logits) || logits.length === 0) return [];
    const clean = logits.map((v) => Number.isFinite(v) ? v : 0);
    let max = clean.reduce((a, b) => b > a ? b : a, -Infinity);
    if (!Number.isFinite(max)) max = 0;
    const exps = clean.map((v) => Math.exp(Math.min(v - max, 50)));
    const sum = exps.reduce((a, b) => a + b, 0);
    if (sum === 0 || !Number.isFinite(sum)) return clean.map(() => 1 / clean.length);
    return exps.map((x) => x / sum);
  }
  function sigmoid(z) {
    if (z > 30) return 1;
    if (z < -30) return 0;
    return 1 / (1 + Math.exp(-z));
  }
  function safeDiv(num, den, fallback) {
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) {
      return fallback == null ? 0 : fallback;
    }
    return num / den;
  }
  function _plackettLuceTrifectaProb(p, i, j, k) {
    const pi = p[i] || 0, pj = p[j] || 0, pk = p[k] || 0;
    if (pi <= 0 || pj <= 0 || pk <= 0) return 0;
    const denom1 = 1 - pi;
    if (denom1 <= 1e-9) return 0;
    const denom2 = 1 - pi - pj;
    if (denom2 <= 1e-9) return 0;
    const prob = pi * (pj / denom1) * (pk / denom2);
    return Number.isFinite(prob) ? Math.max(0, Math.min(1, prob)) : 0;
  }
  function _plackettLuceExactaProb(p, i, j) {
    const pi = p[i] || 0, pj = p[j] || 0;
    if (pi <= 0 || pj <= 0) return 0;
    const denom = 1 - pi;
    if (denom <= 1e-9) return 0;
    const prob = pi * (pj / denom);
    return Number.isFinite(prob) ? Math.max(0, Math.min(1, prob)) : 0;
  }
  function _parseBetCount(v, def) {
    var n = parseInt(v, 10);
    return Number.isFinite(n) && n >= 0 ? n : def;
  }
  globalThis.softmax = softmax;
  globalThis._parseBetCount = _parseBetCount;
  globalThis.sigmoid = sigmoid;
  globalThis.safeDiv = safeDiv;
  globalThis._plackettLuceTrifectaProb = _plackettLuceTrifectaProb;
  globalThis._plackettLuceExactaProb = _plackettLuceExactaProb;
  function _initFeatureStats() {
    return { mean: new Array(FEATURE_DIM).fill(0), m2: new Array(FEATURE_DIM).fill(0), n: 0 };
  }
  function _updateFeatureStats(featRow) {
    if (!Array.isArray(featRow)) return;
    _featureStats.n += 1;
    var n = _featureStats.n;
    for (var i = 0; i < FEATURE_DIM; i++) {
      var x = Number.isFinite(featRow[i]) ? featRow[i] : 0;
      var delta = x - _featureStats.mean[i];
      _featureStats.mean[i] += delta / n;
      var delta2 = x - _featureStats.mean[i];
      _featureStats.m2[i] += delta * delta2;
    }
  }
  function _normalizeFeatures(featRow) {
    if (!TUNING.PREDICTION.ENABLE_ZSCORE) return featRow;
    var n = _featureStats.n;
    if (n < TUNING.PREDICTION.ZSCORE_WARMUP_N) return featRow;
    var means = _featureStats.mean;
    var m2s = _featureStats.m2;
    var divisor = n > 1 ? n - 1 : 1;
    var out = new Array(FEATURE_DIM);
    for (var i = 0; i < FEATURE_DIM; i++) {
      var variance = m2s[i] / divisor;
      var std = Math.sqrt(variance + 1e-6);
      var x = featRow[i] || 0;
      out[i] = (x - means[i]) / std;
    }
    return out;
  }
  function _applyPlattCalibration(p, sid) {
    if (!TUNING.PREDICTION.ENABLE_PLATT) return p;
    var a = _plattCoeffs.a, b = _plattCoeffs.b;
    if (sid != null && typeof _plattCoeffsByStadium === "object" && _plattCoeffsByStadium) {
      var ps = _plattCoeffsByStadium[String(sid)];
      if (ps && Number.isFinite(ps.a) && Number.isFinite(ps.b) && ps.n >= 100) {
        a = ps.a;
        b = ps.b;
      }
    }
    if (a === 1 && b === 0) return p;
    var clipped = Math.min(0.9999, Math.max(1e-4, p));
    var logit = Math.log(clipped / (1 - clipped));
    var z = a * logit + b;
    if (z > 30) return 1;
    if (z < -30) return 0;
    return 1 / (1 + Math.exp(-z));
  }
  function _applyIsotonicCalibration(p) {
    if (!_isotonicCoeffs || !Array.isArray(_isotonicCoeffs.points)) return p;
    var pts = _isotonicCoeffs.points;
    if (pts.length < 2) return p;
    if (p <= pts[0].x) return pts[0].y;
    if (p >= pts[pts.length - 1].x) return pts[pts.length - 1].y;
    var lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) {
      var mid = lo + hi >> 1;
      if (pts[mid].x <= p) lo = mid;
      else hi = mid;
    }
    var dx = pts[hi].x - pts[lo].x;
    if (dx <= 0) return pts[lo].y;
    var t = (p - pts[lo].x) / dx;
    return pts[lo].y + t * (pts[hi].y - pts[lo].y);
  }
  function _applyCalibration(p, sid) {
    var method = typeof _calibrationMethod === "string" ? _calibrationMethod : "platt";
    if (method === "isotonic") return _applyIsotonicCalibration(p);
    if (method === "none") return p;
    return _applyPlattCalibration(p, sid);
  }
  function _stackedPredict(features6, l1probs) {
    if (TUNING.PREDICTION.STACKING_MODE !== "residual") return l1probs;
    var feats = features6.map(_normalizeFeatures);
    var l2Logits = feats.map(function(feat, b) {
      var z = L2_BIAS + (COURSE_LOG_PRIOR[b] || 0);
      for (var i = 0; i < feat.length; i++) z += feat[i] * (l2weights[i] || 0);
      return z;
    });
    var combinedLogits = l1probs.map(function(p, b) {
      var clipped = Math.min(0.9999, Math.max(1e-4, p));
      var l1Logit = Math.log(clipped / (1 - clipped));
      return l1Logit + _stackingGamma * l2Logits[b];
    });
    return softmax(combinedLogits);
  }
  function _calibrationIsIdentity() {
    try {
      var method = typeof _calibrationMethod === "string" ? _calibrationMethod : "platt";
      var iso = typeof _isotonicCoeffs !== "undefined" ? _isotonicCoeffs : null;
      var perSid = typeof _plattCoeffsByStadium !== "undefined" ? _plattCoeffsByStadium : null;
      var g = typeof _plattCoeffs !== "undefined" ? _plattCoeffs : null;
      if (iso && method !== "platt") return false;
      if (perSid && Object.keys(perSid).length > 0) return false;
      if (!g) return true;
      return Math.abs(g.a - 1) < 1e-9 && Math.abs(g.b) < 1e-9;
    } catch (_) {
      return false;
    }
  }
  function _extractPlattPairs(history, allowLegacyOverride) {
    if (!Array.isArray(history)) return [];
    var allowLegacy = typeof allowLegacyOverride === "boolean" ? allowLegacyOverride : _calibrationIsIdentity();
    var samples = history.filter(function(h) {
      if (!h.actual || h.actual.length === 0) return false;
      if (h.backfilled) return false;
      if (typeof MODEL_VERSION === "number" && (h.model_v || 1) !== MODEL_VERSION) return false;
      if (h.noform) return false;
      if (Array.isArray(h.raw_probs)) return true;
      return allowLegacy && Array.isArray(h.mark_probs);
    });
    if (samples.length < TUNING.PREDICTION.PLATT_MIN_SAMPLES) return [];
    var pairs = [];
    samples.forEach(function(h) {
      var winner = h.actual[0];
      var probs = {};
      var src = Array.isArray(h.raw_probs) ? h.raw_probs : h.mark_probs;
      src.forEach(function(mp) {
        probs[mp.boat] = mp.prob;
      });
      var pWin = probs[winner];
      if (!Number.isFinite(pWin) || pWin <= 0 || pWin >= 1) return;
      pairs.push({ p: pWin, y: 1 });
      for (var b = 1; b <= 6; b++) {
        if (b === winner) continue;
        var pb = probs[b];
        if (Number.isFinite(pb) && pb > 0 && pb < 1) pairs.push({ p: pb, y: 0 });
      }
    });
    return pairs;
  }
  async function _refitPlattCoeffs(history) {
    var allowLegacy = _calibrationIsIdentity();
    var pairs = _extractPlattPairs(history, allowLegacy);
    if (pairs.length < 100) return null;
    var w = typeof _getPlattWorker === "function" ? _getPlattWorker() : null;
    var globalResult;
    if (w) {
      globalResult = await new Promise(function(resolve) {
        var onMsg = function(e) {
          if (!e.data || e.data.type !== "platt_refit_done") return;
          w.removeEventListener("message", onMsg);
          resolve(e.data.result);
        };
        w.addEventListener("message", onMsg);
        w.postMessage({ type: "platt_refit", samples: pairs });
      });
    }
    if (!globalResult) {
      var bestA = 1, bestB = 0, bestLoss = Infinity;
      for (var a = 0.5; a <= 2; a += 0.1) {
        for (var b = -1; b <= 1; b += 0.1) {
          var loss = 0;
          for (var i = 0; i < pairs.length; i++) {
            var pi = pairs[i];
            var clipped = Math.min(0.9999, Math.max(1e-4, pi.p));
            var logit = Math.log(clipped / (1 - clipped));
            var z = a * logit + b;
            var pp = z > 30 ? 1 : z < -30 ? 0 : 1 / (1 + Math.exp(-z));
            pp = Math.min(0.9999, Math.max(1e-4, pp));
            loss += pi.y ? -Math.log(pp) : -Math.log(1 - pp);
          }
          if (loss < bestLoss) {
            bestLoss = loss;
            bestA = a;
            bestB = b;
          }
        }
      }
      globalResult = { a: bestA, b: bestB, n: pairs.length };
    }
    _plattCoeffs = { a: globalResult.a, b: globalResult.b, fittedAt: Date.now(), n: globalResult.n };
    safeSet("boatrace_platt", _plattCoeffs);
    try {
      _plattCoeffsByStadium = _refitPerStadiumPlatt(history, allowLegacy);
      safeSet("boatrace_platt_perstadium", _plattCoeffsByStadium);
    } catch (_) {
    }
    try {
      var iso = _refitIsotonicCalibration(history, allowLegacy);
      if (iso) {
        _isotonicCoeffs = iso;
        safeSet("boatrace_isotonic", _isotonicCoeffs);
      }
    } catch (_) {
    }
    try {
      var chosen = _chooseCalibrationMethod(history, allowLegacy);
      _calibrationMethod = chosen;
      try {
        localStorage.setItem("boatrace_calib_method", chosen);
      } catch (_) {
      }
    } catch (_) {
    }
    return _plattCoeffs;
  }
  function _refitIsotonicCalibration(history, allowLegacy) {
    var pairs = _extractPlattPairs(history, allowLegacy);
    if (pairs.length < 200) return null;
    pairs.sort(function(a, b) {
      return a.p - b.p;
    });
    var blocks = pairs.map(function(pi) {
      return { x: pi.p, sumY: pi.y, sumX: pi.p, count: 1 };
    });
    var changed = true;
    while (changed) {
      changed = false;
      for (var i = 0; i < blocks.length - 1; i++) {
        var meanI = blocks[i].sumY / blocks[i].count;
        var meanJ = blocks[i + 1].sumY / blocks[i + 1].count;
        if (meanI > meanJ) {
          blocks[i].sumY += blocks[i + 1].sumY;
          blocks[i].sumX += blocks[i + 1].sumX;
          blocks[i].count += blocks[i + 1].count;
          blocks.splice(i + 1, 1);
          changed = true;
          if (i > 0) i--;
        }
      }
    }
    var points = blocks.map(function(b) {
      return { x: b.sumX / b.count, y: b.sumY / b.count };
    });
    var compressed = [];
    for (var k = 0; k < points.length; k++) {
      if (k > 0 && k < points.length - 1 && Math.abs(points[k].y - points[k - 1].y) < 1e-9 && Math.abs(points[k].y - points[k + 1].y) < 1e-9) {
        continue;
      }
      compressed.push(points[k]);
    }
    return { points: compressed, fittedAt: Date.now(), n: pairs.length };
  }
  function _refitPerStadiumPlatt(history, allowLegacy) {
    if (!Array.isArray(history)) return {};
    var bySid = {};
    history.forEach(function(h) {
      if (!h || !h.stadium) return;
      var sid2 = String(h.stadium);
      if (!bySid[sid2]) bySid[sid2] = [];
      bySid[sid2].push(h);
    });
    var out = {};
    for (var sid in bySid) {
      var subPairs = _extractPlattPairs(bySid[sid], allowLegacy);
      if (subPairs.length < 100) continue;
      var bestA = 1, bestB = 0, bestLoss = Infinity;
      for (var a = 0.5; a <= 2; a += 0.1) {
        for (var b = -1; b <= 1; b += 0.1) {
          var loss = 0;
          for (var i = 0; i < subPairs.length; i++) {
            var pi = subPairs[i];
            var clipped = Math.min(0.9999, Math.max(1e-4, pi.p));
            var logit = Math.log(clipped / (1 - clipped));
            var z = a * logit + b;
            var pp = z > 30 ? 1 : z < -30 ? 0 : 1 / (1 + Math.exp(-z));
            pp = Math.min(0.9999, Math.max(1e-4, pp));
            loss += pi.y ? -Math.log(pp) : -Math.log(1 - pp);
          }
          if (loss < bestLoss) {
            bestLoss = loss;
            bestA = a;
            bestB = b;
          }
        }
      }
      out[sid] = { a: bestA, b: bestB, n: subPairs.length, fittedAt: Date.now() };
    }
    return out;
  }
  function _chooseCalibrationMethod(history, allowLegacy) {
    var pairs = _extractPlattPairs(history, allowLegacy);
    if (pairs.length < 300) return "platt";
    var split = Math.floor(pairs.length * 0.8);
    var heldOut = pairs.slice(split);
    if (heldOut.length < 50) return "platt";
    var plattLoss = 0, isoLoss = 0;
    var iso = _isotonicCoeffs;
    for (var i = 0; i < heldOut.length; i++) {
      var pi = heldOut[i];
      var pPlatt = _applyPlattCalibration(pi.p);
      var pIso = iso ? _applyIsotonicCalibration(pi.p) : pi.p;
      pPlatt = Math.min(0.9999, Math.max(1e-4, pPlatt));
      pIso = Math.min(0.9999, Math.max(1e-4, pIso));
      plattLoss += pi.y ? -Math.log(pPlatt) : -Math.log(1 - pPlatt);
      isoLoss += pi.y ? -Math.log(pIso) : -Math.log(1 - pIso);
    }
    return isoLoss < plattLoss ? "isotonic" : "platt";
  }
  globalThis._initFeatureStats = _initFeatureStats;
  globalThis._updateFeatureStats = _updateFeatureStats;
  globalThis._normalizeFeatures = _normalizeFeatures;
  globalThis._applyPlattCalibration = _applyPlattCalibration;
  globalThis._applyIsotonicCalibration = _applyIsotonicCalibration;
  globalThis._applyCalibration = _applyCalibration;
  globalThis._stackedPredict = _stackedPredict;
  globalThis._extractPlattPairs = _extractPlattPairs;
  globalThis._refitPlattCoeffs = _refitPlattCoeffs;
  globalThis._refitIsotonicCalibration = _refitIsotonicCalibration;
  globalThis._refitPerStadiumPlatt = _refitPerStadiumPlatt;
  globalThis._chooseCalibrationMethod = _chooseCalibrationMethod;
  const _g = (
    /** @type {any} */
    globalThis
  );
  function _traverseTree(tree, features) {
    if (!tree || !Array.isArray(tree.nodes) || tree.nodes.length === 0) return 0;
    let idx = 0;
    for (let depth = 0; depth < 64; depth++) {
      const node = tree.nodes[idx];
      if (!node) return 0;
      if (typeof node.value === "number" && Number.isFinite(node.value)) {
        return node.value;
      }
      if (typeof node.feat !== "number" || typeof node.thr !== "number") return 0;
      const fv = features[node.feat];
      const fvNum = Number.isFinite(fv) ? fv : 0;
      idx = fvNum <= node.thr ? node.left || 0 : node.right || 0;
      if (idx <= 0 || idx >= tree.nodes.length) return 0;
    }
    return 0;
  }
  function gbdtPredictLogits(model, features) {
    if (!model || !Array.isArray(model.trees)) return [0, 0, 0, 0, 0, 0];
    const lr = Number.isFinite(model.learning_rate) ? model.learning_rate : 0.1;
    const nClasses = model.n_classes || 6;
    const logits = new Array(nClasses).fill(0);
    for (let t = 0; t < model.trees.length; t++) {
      const tree = model.trees[t];
      if (!tree || typeof tree.class !== "number") continue;
      if (tree.class < 0 || tree.class >= nClasses) continue;
      logits[tree.class] += lr * _traverseTree(tree, features);
    }
    return logits;
  }
  function _blendGBDTPrediction(currentLogits, features6, weight) {
    const enabled = _g.TUNING && _g.TUNING.PREDICTION && _g.TUNING.PREDICTION.ENABLE_GBDT;
    if (!enabled) return null;
    const model = _g._gbdtModel;
    if (!model || !Array.isArray(model.trees) || model.trees.length === 0) return null;
    if (typeof model.n_train === "number" && model.n_train < 5e3) return null;
    const w = Number.isFinite(weight) ? weight : 0.3;
    const out = currentLogits.slice();
    for (let b = 0; b < out.length && b < 6; b++) {
      const gbdtLogits = gbdtPredictLogits(model, features6[b] || []);
      const gbdtSelf = gbdtLogits[b] || 0;
      out[b] = (1 - w) * out[b] + w * gbdtSelf;
    }
    return out;
  }
  _g._traverseTree = _traverseTree;
  _g.gbdtPredictLogits = gbdtPredictLogits;
  _g._blendGBDTPrediction = _blendGBDTPrediction;
  function _computeClassAttenuation(allBoats) {
    if (!Array.isArray(allBoats) || !allBoats.length) return 1;
    var avgClass = 0;
    allBoats.forEach(function(b) {
      avgClass += b && b.racer_class_number || 3;
    });
    avgClass /= allBoats.length;
    if (avgClass >= 3.5) return 0.55;
    if (avgClass >= 3) return 0.7;
    if (avgClass >= 2.5) return 0.85;
    return 1;
  }
  function _classCourseMult(classNum, course) {
    var c = classNum || 3, k = course || 3;
    if (c < 1) c = 1;
    if (c > 4) c = 4;
    if (k < 1) k = 1;
    if (k > 6) k = 6;
    return CLASS_COURSE_MULT[k - 1][c - 1];
  }
  function _computeRaceScenario(allBoats, allPreviews, sid, raceHour) {
    if (!Array.isArray(allBoats)) return null;
    var attackProbs = [0, 0, 0, 0, 0, 0, 0];
    var byFrame = {};
    var frames = raceFrames(allBoats);
    allBoats.forEach(function(b) {
      if (b && frames[b.racer_boat_number] != null && !byFrame[frames[b.racer_boat_number]])
        byFrame[frames[b.racer_boat_number]] = b;
    });
    for (var c = 2; c <= 6; c++) {
      var bt = byFrame[c];
      if (!bt) continue;
      var rid = bt.racer_number || 0;
      var style = getRacerCourseStyle(rid, c) || DEFAULT_COURSE_TECHNIQUE[c];
      if (!style) {
        attackProbs[c] = 0.08;
        continue;
      }
      var total = (style.nige || 0) + (style.sashi || 0) + (style.makuri || 0) + (style.makuriSashi || 0) + (style.nuki || 0) + (style.megumare || 0);
      if (total < 3) {
        attackProbs[c] = 0.08;
        continue;
      }
      var sashiRate = (style.sashi || 0) / total;
      var makuriComboRate = ((style.makuri || 0) + (style.makuriSashi || 0)) / total;
      var threat = c === 2 ? sashiRate * 0.7 + makuriComboRate * 0.4 : c === 3 ? makuriComboRate * 0.6 + sashiRate * 0.3 : makuriComboRate * 0.5;
      if (threat < 0.02) threat = 0.02;
      if (threat > 0.55) threat = 0.55;
      attackProbs[c] = threat;
    }
    if (sid != null && raceHour != null && typeof tideData !== "undefined" && tideData && tideData.stadiums) {
      var tideEntry = tideData.stadiums[String(sid)];
      if (tideEntry && typeof classifyTidePhase === "function") {
        var phase = classifyTidePhase(tideEntry, raceHour);
        var outsideMakuriFactor = phase === "high" ? 0.85 : phase === "low" ? 1.15 : 1;
        if (outsideMakuriFactor !== 1) {
          for (var k = 4; k <= 6; k++) {
            if (!byFrame[k]) continue;
            attackProbs[k] *= outsideMakuriFactor;
            if (attackProbs[k] < 0.02) attackProbs[k] = 0.02;
            if (attackProbs[k] > 0.55) attackProbs[k] = 0.55;
          }
        }
      }
    }
    var nigeSuccess = 1;
    for (var i = 2; i <= 6; i++) nigeSuccess *= 1 - attackProbs[i];
    if (nigeSuccess < 0.02) nigeSuccess = 0.02;
    if (nigeSuccess > 0.95) nigeSuccess = 0.95;
    return { nigeSuccess, attackProbs };
  }
  function _resolveCourse(boat, preview, predictedEntries, frame) {
    var bn = boat.racer_boat_number;
    if (preview && preview.racer_course_number != null) {
      return { course: preview.racer_course_number, entryConf: 1, source: "preview" };
    }
    if (predictedEntries && predictedEntries.byBoat && predictedEntries.byBoat[bn]) {
      return {
        course: predictedEntries.byBoat[bn],
        entryConf: predictedEntries.conf[bn] || 0.5,
        source: "predicted"
      };
    }
    if (frame != null) return { course: frame, entryConf: 1, source: "frame" };
    return { course: preview ? preview.racer_boat_number : bn, entryConf: 1, source: "frame" };
  }
  function getL2FeaturesV1(boat, preview, weather, etRank, stRank, sid) {
    var course = preview && preview.racer_course_number != null ? preview.racer_course_number : preview ? preview.racer_boat_number : boat.racer_boat_number;
    var rid = boat.racer_number || 0;
    var racerCWR = getRacerCourseWinRate(rid, course);
    var stadCWR = getStadiumCourseWinRate(String(sid), course);
    var myPv = preview || {};
    var st = myPv.racer_start_timing != null ? pf(myPv.racer_start_timing) : 99;
    var tilt = pf(myPv.racer_tilt_adjustment);
    var windCourse = 0;
    if (weather) {
      var ws = weather.wind_speed || weather.race_wind || 0;
      var wd = weather.wind_direction || weather.race_wind_direction_number || 0;
      var isHead = wd >= 11 && wd <= 15;
      if (isHead && course === 1) windCourse = -ws / 10;
      else if (isHead && course >= 4) windCourse = ws / 20;
    }
    var etComp = 0;
    if (etRank <= 1 && st > 0 && st <= 0.1) etComp = 1;
    else if (etRank >= 4 && st >= 0.15) etComp = -1;
    var formScore = 0;
    var form = getRacerForm(rid);
    if (form) formScore = form.score / 10;
    var tiltAlign = 0;
    if (course <= 2 && tilt <= -0.5) tiltAlign = 1;
    else if (course >= 4 && tilt >= 0.5) tiltAlign = 1;
    else if (course <= 2 && tilt >= 0.5 || course >= 4 && tilt <= -0.5) tiltAlign = -1;
    return [
      pf(boat.racer_national_top_1_percent) / 10,
      pf(boat.racer_assigned_motor_top_2_percent) / 100,
      (etRank + 1) / 6,
      course / 6,
      (boat.racer_class_number || 3) / 4,
      windCourse,
      racerCWR || pf(boat.racer_national_top_1_percent) / 100,
      (stRank + 1) / 6,
      etComp,
      formScore,
      tiltAlign,
      stadCWR
    ];
  }
  function l2Predict(features6) {
    var enableZ = TUNING.PREDICTION.ENABLE_ZSCORE;
    var warmupOk = enableZ && _featureStats.n >= TUNING.PREDICTION.ZSCORE_WARMUP_N;
    var w = l2weights;
    var wlen = w.length;
    var prior = COURSE_LOG_PRIOR;
    var bias = L2_BIAS;
    var n = features6.length;
    var logits = new Array(n);
    for (var b = 0; b < n; b++) {
      var feat = features6[b];
      var c = Math.round((feat[3] || 0) * 6);
      if (!(c >= 1 && c <= 6)) c = b + 1;
      if (warmupOk) feat = _normalizeFeatures(feat);
      var z = bias + (prior[c - 1] || 0);
      for (var i = 0; i < wlen; i++) {
        var fi = feat[i];
        if (fi) z += fi * (w[i] || 0);
      }
      logits[b] = z;
    }
    return softmax(logits);
  }
  function l2Update(features6, winnerIdx) {
    var probs = l2Predict(features6);
    var lr = L2_LR0 / (1 + l2trainStep / L2_LR_TAU);
    for (var b = 0; b < features6.length; b++) {
      var target = b === winnerIdx ? 1 : 0;
      var err = probs[b] - target;
      for (var i = 0; i < l2weights.length; i++) {
        var grad = err * (features6[b][i] || 0) + L2_LAMBDA * l2weights[i];
        l2weights[i] -= lr * grad;
      }
      _updateFeatureStats(features6[b]);
    }
    l2trainStep += 1;
    safeSet("boatrace_weights", l2weights);
    safeSet("boatrace_trainstep", l2trainStep);
    if (l2trainStep % 50 === 0) safeSet("boatrace_featurestats", _featureStats);
  }
  globalThis._computeClassAttenuation = _computeClassAttenuation;
  globalThis._classCourseMult = _classCourseMult;
  globalThis._computeRaceScenario = _computeRaceScenario;
  globalThis._resolveCourse = _resolveCourse;
  globalThis.getL2FeaturesV1 = getL2FeaturesV1;
  globalThis.l2Predict = l2Predict;
  globalThis.l2Update = l2Update;
  var WIND_SCORE_UNIT = 100;
  var WIND_SCORE_BUCKETS = ["calm", "tail34", "tail5", "head34", "head5", "right34", "right5", "left34", "left5"];
  var WIND_SCORE_TABLE = [
    [[3, -1, -5, -7, -7, -10], [-3, 10, 4, 1, -2, -10], [-8, 17, 8, 9, -4, 0], [-2, -11, 5, 8, 12, 18], [-10, -4, 13, 14, 22, 35], [-2, 2, -2, 2, 13, 6], [-8, 15, 9, -3, 15, 6], [6, -14, -14, -1, -2, 2], [1, -15, 6, 8, -9, -1]],
    // 0 全国
    [[2, 0, -1, -3, -3, -5], [-7, 12, 8, 5, 2, -5], [-10, 17, 11, 12, -2, 4], [-6, -11, 8, 11, 14, 22], [-14, -4, 16, 16, 23, 39], [-5, 3, 1, 5, 15, 10], [-9, 15, 10, -2, 16, 9], [4, -14, -10, 2, 1, 6], [-1, -15, 9, 11, -6, 4]],
    // 1 桐生
    [[4, -1, -3, -4, -4, -6], [-6, 8, 4, 3, -1, -8], [-13, 14, 8, 10, -3, 2], [-5, -11, 6, 10, 13, 21], [-16, -6, 13, 14, 22, 37], [-4, 0, -2, 3, 13, 7], [-13, 13, 8, -3, 16, 8], [8, -13, -11, 2, 1, 6], [0, -14, 7, 10, -7, 2]],
    // 2 戸田
    [[7, -1, -7, -10, -8, -15], [-1, 8, 0, -4, -5, -17], [-6, 12, 2, 3, -9, -8], [1, -11, 1, 3, 8, 11], [-3, -10, 5, 5, 13, 24], [0, 1, -5, -2, 10, 0], [-9, 13, 5, -8, 12, 0], [11, -13, -15, -4, -3, -3], [4, -13, 4, 6, -10, -5]],
    // 3 江戸川
    [[4, -1, -3, -4, -3, -6], [-2, 6, 2, 0, -2, -9], [-5, 9, 2, 5, -7, -2], [-5, -13, 5, 9, 14, 20], [-11, -9, 9, 11, 20, 34], [-4, 1, -2, 3, 15, 9], [-12, 13, 8, -3, 17, 9], [8, -14, -12, 1, 1, 6], [1, -16, 6, 9, -6, 3]],
    // 4 平和島
    [[2, 0, -2, -4, -3, -4], [-5, 9, 6, 3, 1, -6], [-12, 18, 11, 13, 0, 6], [-5, -11, 7, 11, 15, 23], [-11, -6, 13, 15, 23, 39], [-4, 2, 0, 5, 16, 11], [-10, 15, 10, -1, 18, 11], [5, -14, -11, 2, 2, 7], [-1, -14, 8, 11, -5, 5]],
    // 5 多摩川
    [[6, 0, -7, -10, -11, -17], [0, 9, 0, -3, -8, -18], [-6, 17, 5, 6, -9, -7], [0, -11, 2, 4, 6, 11], [-12, 0, 14, 15, 20, 32], [-1, 3, -5, 0, 8, -1], [-7, 16, 6, -6, 11, 0], [9, -14, -16, -4, -7, -5], [3, -14, 4, 5, -14, -7]],
    // 6 浜名湖
    [[2, 1, -2, -5, -7, -9], [-4, 12, 6, 3, -3, -10], [-10, 22, 12, 13, -3, 2], [-3, -10, 6, 9, 10, 17], [-8, -6, 12, 12, 18, 32], [-3, 5, 0, 4, 12, 6], [-9, 20, 12, 0, 16, 8], [4, -13, -12, 0, -3, 2], [-1, -14, 8, 10, -10, -1]],
    // 7 蒲郡
    [[3, 1, -6, -8, -9, -14], [-2, 12, 4, 1, -4, -14], [-7, 19, 8, 8, -6, -4], [-1, -10, 4, 6, 9, 13], [-13, 3, 18, 19, 25, 37], [-2, 4, -3, 1, 10, 1], [-7, 19, 9, -3, 14, 3], [6, -13, -15, -2, -5, -3], [1, -13, 6, 7, -11, -5]],
    // 8 常滑
    [[4, -1, -7, -8, -8, -12], [-2, 9, 2, 0, -4, -13], [-6, 15, 5, 7, -7, -4], [-1, -12, 3, 6, 10, 15], [-8, -5, 11, 13, 20, 33], [-1, 2, -4, 1, 11, 3], [-6, 15, 7, -5, 14, 4], [7, -15, -16, -3, -4, -1], [2, -15, 4, 7, -11, -3]],
    // 9 津
    [[4, -2, -5, -7, -7, -10], [-2, 7, 2, 0, -4, -12], [-5, 11, 4, 5, -8, -4], [-1, -13, 4, 7, 11, 17], [-11, -4, 14, 15, 23, 37], [-1, 0, -4, 1, 12, 5], [-6, 11, 5, -6, 13, 4], [8, -15, -14, -1, -2, 2], [2, -16, 5, 8, -9, -1]],
    // 10 三国
    [[4, -3, -6, -7, -7, -9], [-4, 10, 5, 3, 0, -7], [-7, 15, 7, 9, -4, 1], [-2, -12, 4, 9, 12, 20], [-12, -4, 14, 17, 24, 39], [-1, 0, -3, 2, 13, 7], [-7, 13, 7, -4, 15, 7], [7, -16, -15, -2, -2, 3], [2, -17, 5, 8, -9, 0]],
    // 11 びわこ
    [[2, -2, -3, -3, -2, -2], [-5, 10, 7, 6, 3, -2], [-7, 14, 8, 11, -2, 5], [-4, -12, 7, 12, 17, 25], [-11, -4, 17, 19, 27, 44], [-3, 1, 0, 6, 17, 13], [-9, 14, 11, 1, 20, 14], [4, -15, -12, 3, 2, 9], [0, -16, 8, 12, -4, 7]],
    // 12 住之江
    [[4, 2, -7, -9, -11, -18], [-2, 13, 2, -2, -7, -19], [-7, 21, 7, 7, -8, -8], [0, -9, 2, 4, 6, 9], [-7, -3, 10, 10, 15, 26], [0, 4, -5, -1, 7, -3], [-6, 18, 6, -7, 10, -2], [7, -11, -16, -4, -7, -6], [2, -11, 4, 6, -14, -9]],
    // 13 尼崎
    [[5, -4, -5, -7, -5, -7], [-4, 7, 3, 2, 0, -7], [-11, 15, 8, 10, -1, 4], [-1, -15, 3, 7, 12, 19], [-13, -6, 13, 15, 24, 39], [-2, -1, -4, 2, 14, 8], [-9, 11, 7, -4, 16, 8], [9, -17, -14, -1, 0, 4], [3, -17, 5, 8, -7, 2]],
    // 14 鳴門
    [[3, 2, -4, -7, -8, -12], [-5, 14, 6, 3, -2, -12], [-8, 20, 9, 10, -5, -2], [-3, -8, 6, 9, 11, 16], [-9, -2, 14, 15, 20, 33], [-3, 5, -1, 3, 12, 4], [-8, 18, 9, -3, 14, 4], [5, -11, -13, -1, -3, -1], [1, -12, 7, 9, -10, -3]],
    // 15 丸亀
    [[4, 0, -6, -8, -8, -12], [-3, 11, 3, 0, -3, -12], [-8, 19, 8, 9, -5, -2], [-2, -9, 4, 8, 11, 16], [-11, 0, 15, 17, 24, 36], [-1, 3, -4, 1, 11, 3], [-7, 16, 8, -4, 14, 4], [6, -13, -15, -2, -4, -1], [2, -13, 5, 8, -10, -3]],
    // 16 児島
    [[3, 0, -5, -7, -8, -12], [-4, 13, 5, 2, -2, -11], [-9, 20, 9, 10, -4, 0], [-2, -10, 5, 8, 11, 16], [-10, -2, 14, 15, 22, 35], [-2, 3, -3, 2, 12, 4], [-7, 17, 8, -4, 14, 4], [6, -13, -15, -2, -3, 0], [1, -14, 5, 8, -10, -2]],
    // 17 宮島
    [[2, -1, -3, -6, -4, -6], [-3, 9, 5, 2, 0, -7], [-7, 17, 10, 11, -2, 4], [-2, -10, 8, 11, 15, 23], [-9, -1, 19, 19, 27, 43], [-2, 2, 0, 4, 16, 10], [-8, 17, 12, -1, 20, 12], [4, -14, -12, 0, 0, 6], [0, -14, 9, 11, -6, 4]],
    // 18 徳山
    [[3, -3, -5, -6, -7, -8], [-4, 11, 6, 4, 1, -6], [-7, 18, 10, 12, -1, 4], [-2, -13, 5, 9, 12, 20], [-8, -6, 14, 16, 23, 38], [-1, 0, -3, 3, 13, 8], [-6, 14, 9, -3, 16, 9], [5, -17, -15, -1, -2, 3], [1, -18, 6, 9, -9, 1]],
    // 19 下関
    [[4, -5, -6, -7, -7, -8], [-2, 8, 4, 2, -1, -7], [-7, 16, 10, 12, -2, 4], [-1, -16, 3, 7, 11, 19], [-9, -7, 14, 16, 23, 38], [-1, -2, -4, 2, 12, 7], [-7, 15, 10, -1, 18, 10], [6, -19, -16, -2, -3, 3], [2, -19, 5, 8, -10, 1]],
    // 20 若松
    [[4, -2, -6, -8, -7, -10], [-2, 10, 4, 1, -1, -10], [-6, 18, 9, 10, -2, 1], [-2, -13, 4, 7, 11, 17], [-9, -5, 13, 14, 22, 35], [-1, 1, -4, 1, 12, 5], [-5, 15, 8, -4, 16, 6], [5, -17, -16, -3, -3, 0], [1, -17, 5, 7, -10, -2]],
    // 21 芦屋
    [[0, 4, 0, -6, -6, -10], [-6, 15, 8, 2, -1, -11], [-10, 21, 12, 10, -4, -1], [-5, -5, 11, 10, 14, 19], [-11, 1, 18, 16, 23, 36], [-4, 7, 2, 3, 14, 6], [-10, 21, 13, -2, 17, 7], [4, -9, -8, 0, -1, 2], [-2, -9, 11, 10, -8, 0]],
    // 22 福岡
    [[5, -5, -8, -10, -9, -12], [-2, 8, 2, 0, -3, -11], [-8, 16, 8, 10, -3, 1], [1, -16, 1, 5, 9, 15], [-5, -9, 10, 11, 19, 33], [0, -2, -5, 0, 11, 4], [-4, 10, 4, -8, 12, 3], [8, -19, -17, -5, -5, -1], [3, -19, 3, 5, -11, -3]],
    // 23 唐津
    [[1, 2, -2, -4, -4, -7], [-4, 12, 6, 4, 0, -8], [-9, 21, 12, 13, 0, 4], [-3, -9, 7, 11, 14, 20], [-6, -6, 12, 13, 21, 35], [-4, 5, 0, 5, 16, 9], [-9, 18, 12, 0, 19, 10], [4, -12, -11, 1, 1, 5], [-1, -12, 9, 12, -6, 3]]
    // 24 大村
  ];
  globalThis.WIND_SCORE_UNIT = WIND_SCORE_UNIT;
  globalThis.WIND_SCORE_BUCKETS = WIND_SCORE_BUCKETS;
  globalThis.WIND_SCORE_TABLE = WIND_SCORE_TABLE;
  var FORM_VERSION = 1;
  var FORM_HL_LONG = 720;
  var FORM_HL_SHORT = 180;
  var FORM_HL_MOTOR = 60;
  var FORM_HL_MOTOR_S = 20;
  var FORM_HL_VENUE = 365;
  var FORM_EXPFIN = [2.35, 3.2, 3.42, 3.62, 3.98, 4.43];
  var FORM_G1 = [0.55, 0.145, 0.125, 0.11, 0.055, 0.02].map(Math.log);
  var FORM_G2 = [0.175, 0.245, 0.22, 0.17, 0.125, 0.065].map(Math.log);
  var FORM_G3 = [0.09, 0.18, 0.2, 0.2, 0.19, 0.14].map(Math.log);
  var FORM_KJ = 0.03;
  var FORM_KD = 0.012;
  var FORM_KM = 0.02;
  var FORM_CG = [0, 1, 1, 1, 2, 2];
  var FORM_PRIOR_WIN = [0.42, 0.14, 0.12, 0.1, 0.06, 0.03];
  var FORM_PRIOR_TOP2 = [0.6, 0.36, 0.33, 0.29, 0.21, 0.13];
  var FORM_PRIOR_TOP3 = [0.71, 0.53, 0.5, 0.46, 0.38, 0.28];
  var FORM_SHR = 12;
  var FORM_VC_PRIOR_WIN = [0.55, 0.145, 0.125, 0.11, 0.055, 0.02];
  var FORM_VC_PRIOR_TOP2 = [0.72, 0.39, 0.345, 0.28, 0.18, 0.085];
  var FORM_VC_PRIOR_TOP3 = [0.81, 0.57, 0.545, 0.48, 0.37, 0.225];
  var FORM_VC_SHR = 50;
  var FORM_R_LD = 0;
  var FORM_R_JR = 1;
  var FORM_R_JD = 2;
  var FORM_R_S = 5;
  var FORM_R_L = 10;
  var FORM_R_C = 15;
  var FORM_R_CN = 7;
  var FORM_R_SER = 57;
  var FORM_R_LEN = 66;
  var FORM_M_LEN = 9;
  function formDayNum(ymd) {
    var s = String(ymd);
    var y = +s.slice(0, 4), m = +s.slice(4, 6), d = +s.slice(6, 8);
    var a = Math.floor((14 - m) / 12), yy = y + 4800 - a, mm = m + 12 * a - 3;
    return d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
  }
  function _formMotorOf(st, sid, mno) {
    var v = st && st.m ? st.m[sid] : null;
    return v && v.t && v.t[mno] ? v.t[mno] : null;
  }
  var _formPrevSrc = null;
  var _formPrevP = null;
  var _formPrevView = null;
  function formAsOf(st, d) {
    if (!st || !st.r || st.day == null) return null;
    if (d > st.day) return st;
    var p = st.p;
    if (!p || p.day == null || !(d > p.day)) return null;
    if (_formPrevSrc === st && _formPrevP === p && _formPrevView) return _formPrevView;
    var v = { v: st.v, asof: p.asof, day: p.day, r: {}, m: {}, vc: {} };
    var keys = ["r", "m", "vc"];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], cur = st[k] || {}, old = p[k] || {}, out = v[k], id;
      for (id in cur) if (!(id in old)) out[id] = cur[id];
      for (id in old) if (old[id] != null) out[id] = old[id];
    }
    _formPrevSrc = st;
    _formPrevP = p;
    _formPrevView = v;
    return v;
  }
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
      serWin: 0
    };
    if (!a) return out;
    var ld = a[FORM_R_LD];
    var dt = ld >= 0 && d > ld ? d - ld : 0;
    var fl = Math.pow(0.5, dt / FORM_HL_LONG), fs = Math.pow(0.5, dt / FORM_HL_SHORT);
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
    var S = FORM_R_S, L = FORM_R_L;
    out.sN = a[S] * fs;
    out.sRes = a[S + 1] * fs / (out.sN + 8);
    if (a[S + 3] * fs > 3) out.sSt = a[S + 2] / a[S + 3];
    out.sF = a[S + 4] * fs / (out.sN + 20);
    out.lN = a[L] * fl;
    out.lRes = a[L + 1] * fl / (out.lN + 8);
    if (a[L + 3] * fl > 3) out.lSt = a[L + 2] / a[L + 3];
    out.lF = a[L + 4] * fl / (out.lN + 20);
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
  function formMotorView(st, sid, mno, d) {
    var a = _formMotorOf(st, sid, mno);
    if (!a || !(a[0] >= 0)) return null;
    var dt = d > a[0] ? d - a[0] : 0;
    var f1 = Math.pow(0.5, dt / FORM_HL_MOTOR), f2 = Math.pow(0.5, dt / FORM_HL_MOTOR_S);
    var n = a[1] * f1, n30 = a[6] * f2;
    return {
      n,
      res: a[2] * f1 / (n + 6),
      top2: (a[3] * f1 + 6 * 0.33) / (n + 6),
      ex: a[5] > 0 ? a[4] * f1 / (a[5] * f1 + 4) : NaN,
      n30,
      res30: a[7] * f2 / (n30 + 4),
      jm: a[8]
    };
  }
  function formVenueView(st, sid, course, d) {
    var c = course >= 1 && course <= 6 ? course - 1 : 0;
    var a = st && st.vc ? st.vc[sid] : null;
    var n = 0, w = 0, t2 = 0, t3 = 0;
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
      top3: (t3 + FORM_VC_SHR * FORM_VC_PRIOR_TOP3[c]) / (n + FORM_VC_SHR)
    };
  }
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
    M_LEN: FORM_M_LEN
  });
  globalThis.FORM_VERSION = FORM_VERSION;
  globalThis.formDayNum = formDayNum;
  globalThis.formAsOf = formAsOf;
  globalThis.formRacerView = formRacerView;
  globalThis.formMotorView = formMotorView;
  globalThis.formVenueView = formVenueView;
  function seriesAdjustmentScore(rid, sid) {
    var rdb = racerDB[rid];
    if (!rdb || !rdb.seriesProgress) return { score: 0, slope: 0, samples: 0 };
    var key = String(sid);
    var progress = rdb.seriesProgress[key];
    if (!progress || progress.length < 2) return { score: 0, slope: 0, samples: progress ? progress.length : 0 };
    var motorRates = progress.map(function(d) {
      return d.motorRate || 0;
    }).filter(function(v) {
      return v > 0;
    });
    if (motorRates.length < 2) return { score: 0, slope: 0, samples: motorRates.length };
    var slope = linearSlope(motorRates);
    var score = 0;
    if (slope >= 3) score = 3;
    else if (slope <= -3) score = -3;
    else if (slope >= 1.5) score = 1;
    else if (slope <= -1.5) score = -1;
    return { score, slope, samples: motorRates.length };
  }
  function tideScore(sid, course, raceHour) {
    if (!tideData || !tideData.stadiums) return 0;
    var entry = tideData.stadiums[String(sid)];
    if (!entry || entry.type !== "saltwater") return 0;
    var phase = classifyTidePhase(entry, raceHour);
    if (!phase) return 0;
    return (TIDE_COURSE_BIAS[phase] || {})[course] || 0;
  }
  function windBucketKey(ws, wd) {
    var d = typeof wd === "number" ? wd : parseInt(wd, 10);
    if (!(d >= 1 && d <= 17)) return null;
    var s = typeof ws === "number" ? ws : parseFloat(ws);
    if (!Number.isFinite(s) || s < 0) return null;
    if (s <= 2) return "calm";
    var dir = isTailWind(d) ? "tail" : isHeadWind(d) ? "head" : d === 16 || d <= 2 ? "right" : d >= 8 && d <= 10 ? "left" : "";
    return dir ? dir + (s <= 4 ? "34" : "5") : null;
  }
  function _windTableValue(sid, ws, wd, course) {
    var bi = WIND_SCORE_BUCKETS.indexOf(windBucketKey(ws, wd));
    var id = parseInt(sid, 10);
    var rows = WIND_SCORE_TABLE[id >= 1 && id <= 24 ? id : 0];
    var v = rows && rows[bi] ? rows[bi][course - 1] : 0;
    return typeof v === "number" && Number.isFinite(v) ? v : 0;
  }
  function windScoreDelta(sid, ws, wd, course) {
    var v = _windTableValue(sid, ws, wd, course);
    var temp = typeof L1_TEMPERATURE === "number" && L1_TEMPERATURE > 0 ? L1_TEMPERATURE : 15;
    return temp * v / WIND_SCORE_UNIT;
  }
  function windLogRatio(sid, ws, wd, course) {
    return _windTableValue(sid, ws, wd, course) / WIND_SCORE_UNIT;
  }
  function l1ProbsFromScores(l1scores) {
    var temp = typeof L1_TEMPERATURE === "number" && L1_TEMPERATURE > 0 ? L1_TEMPERATURE : 15;
    var w = typeof L1_COURSE_PRIOR_WEIGHT === "number" ? L1_COURSE_PRIOR_WEIGHT : 0;
    var logits = l1scores.map(function(s) {
      var c = s.course >= 1 && s.course <= 6 ? s.course : s.boat;
      return s.score / temp + (w ? w * (COURSE_LOG_PRIOR[c - 1] || 0) : 0);
    });
    var mx = Math.max.apply(null, logits);
    var total = logits.reduce(function(a, z) {
      return a + Math.exp(z - mx);
    }, 0);
    return logits.map(function(z) {
      return Math.exp(z - mx) / total;
    });
  }
  var L1_BLEND_WEIGHT = 0.05;
  function blendL1L2(l1probs, l2probs) {
    return l1probs.map(function(p, i) {
      return L1_BLEND_WEIGHT * p + (1 - L1_BLEND_WEIGHT) * l2probs[i];
    });
  }
  function windBucketLabel(key) {
    var m = /^(tail|head|right|left)/.exec(String(key || ""));
    return m ? { tail: "\u8FFD\u3044\u98A8", head: "\u5411\u304B\u3044\u98A8", right: "\u53F3\u6A2A\u98A8", left: "\u5DE6\u6A2A\u98A8" }[m[1]] : "";
  }
  var PREVIEW_RANK_MIN_BOATS = 4;
  var PREVIEW_VALUE_MISSING = 99;
  function exhibitionTimeOf(pv) {
    return pv && pv.racer_exhibition_time > 0 ? pf(pv.racer_exhibition_time) : PREVIEW_VALUE_MISSING;
  }
  function exhibitionStOf(pv) {
    return pv && pv.racer_start_timing != null ? pf(pv.racer_start_timing) : PREVIEW_VALUE_MISSING;
  }
  function previewRanks(pvBoats, valueOf) {
    if (!pvBoats) return null;
    var list = [];
    var have = 0;
    for (var bn = 1; bn <= 6; bn++) {
      var v = valueOf(pvBoats[String(bn)]);
      if (v < PREVIEW_VALUE_MISSING) have++;
      list.push({ boat: bn, v });
    }
    if (have < PREVIEW_RANK_MIN_BOATS) return null;
    list.sort(function(a, b) {
      return a.v - b.v;
    });
    var rank = {};
    for (var i = 0; i < list.length; i++) rank[list[i].boat] = i;
    return { rank, best: list[0].v };
  }
  function stDivergenceScore(thisSt, rid, course) {
    if (thisSt < 0) return -6;
    var rdb = racerDB[rid];
    var key = String(course);
    if (rdb && rdb.stStats && rdb.stStats[key] && rdb.stStats[key].count >= 5) {
      var personalAvg = rdb.stStats[key].mean;
      var z = (thisSt - personalAvg) / 0.04;
      if (z <= -1) return 5;
      if (z <= -0.5) return 3;
      if (z <= 0.5) return 0;
      if (z <= 1) return -2;
      return -4;
    }
    var classNum = rdb && rdb.classNum || 3;
    var classAvg = ST_CLASS_BASELINE[classNum] || 0.16;
    var zc = (thisSt - classAvg) / 0.03;
    if (zc <= -1) return 4;
    if (zc <= -0.5) return 2;
    if (zc <= 0.5) return 0;
    if (zc <= 1) return -2;
    return -3;
  }
  function selfStyleScore(rid, course, _courseStats) {
    var style = getRacerCourseStyle(rid, course);
    if (!style) return { score: 0 };
    var total = (style.nige || 0) + (style.sashi || 0) + (style.makuri || 0) + (style.makuriSashi || 0) + (style.nuki || 0) + (style.megumare || 0);
    if (total < 8) return { score: 0 };
    var nige = (style.nige || 0) / total;
    var sashi = (style.sashi || 0) / total;
    var makuri = (style.makuri || 0) / total;
    var makuriSashi = (style.makuriSashi || 0) / total;
    var aggressive = makuri + makuriSashi;
    var conf = Math.min(1, total / 30);
    if (course === 1) {
      if (nige >= 0.85) return { score: 5 * conf, reason: "\u81EA\u5DF1\u9003\u3052\u7387 " + (nige * 100).toFixed(0) + "%(\u8D85\u9244\u677F)" };
      if (nige >= 0.7) return { score: 3 * conf, reason: "\u81EA\u5DF1\u9003\u3052\u7387 " + (nige * 100).toFixed(0) + "%(\u5F37)" };
      if (nige <= 0.4) return { score: -5 * conf, risk: "\u81EA\u5DF1\u9003\u3052\u7387 " + (nige * 100).toFixed(0) + "%(\u30A4\u30F3\u5F31\u3044)" };
      if (nige <= 0.55) return { score: -2 * conf, risk: "\u81EA\u5DF1\u9003\u3052\u7387 " + (nige * 100).toFixed(0) + "%(\u3084\u3084\u5F31)" };
      return { score: 0 };
    }
    if (course === 2) {
      if (sashi >= 0.5) return { score: 3 * conf, reason: "\u81EA\u5DF1\u5DEE\u3057\u7387 " + (sashi * 100).toFixed(0) + "%(\u5DEE\u3057\u5DE7\u8005)" };
      if (makuri >= 0.3)
        return { score: 3 * conf, reason: "\u81EA\u5DF1\u307E\u304F\u308A\u7387 " + (makuri * 100).toFixed(0) + "%(2\u30B3\u30FC\u30B9\u6372\u308A)" };
      if (sashi + makuri <= 0.25) return { score: -2 * conf, risk: "2\u30B3\u30FC\u30B9\u3067\u306E\u6C7A\u3081\u624B\u4E4F\u3057\u3044" };
      return { score: 0 };
    }
    if (course === 3) {
      if (aggressive >= 0.45)
        return { score: 4 * conf, reason: "\u81EA\u5DF1\u653B\u6483\u7387 " + (aggressive * 100).toFixed(0) + "%(\u30BB\u30F3\u30BF\u30FC\u5F37)" };
      if (makuri >= 0.3)
        return { score: 3 * conf, reason: "\u81EA\u5DF1\u307E\u304F\u308A\u7387 " + (makuri * 100).toFixed(0) + "%(3\u30B3\u30FC\u30B9\u6372\u308A)" };
      if (sashi >= 0.3) return { score: 1 * conf, reason: "\u81EA\u5DF1\u5DEE\u3057\u7387 " + (sashi * 100).toFixed(0) + "%(3\u30B3\u30FC\u30B9\u5DEE\u3057)" };
      if (aggressive <= 0.15) return { score: -2 * conf, risk: "3\u30B3\u30FC\u30B9\u3067\u653B\u3081\u306E\u6C7A\u3081\u624B\u4E4F\u3057\u3044" };
      return { score: 0 };
    }
    if (course === 4) {
      if (aggressive >= 0.4)
        return { score: 4 * conf, reason: "\u81EA\u5DF1\u653B\u6483\u7387 " + (aggressive * 100).toFixed(0) + "%(\u30AB\u30C9\u5F37)" };
      if (makuri >= 0.3) return { score: 3 * conf, reason: "\u81EA\u5DF1\u307E\u304F\u308A\u7387 " + (makuri * 100).toFixed(0) + "%(\u30AB\u30C9\u6372\u308A)" };
      if (aggressive <= 0.15) return { score: -3 * conf, risk: "\u30AB\u30C9\u3067\u653B\u3081\u308C\u306A\u3044" };
      return { score: 0 };
    }
    if (course === 5 || course === 6) {
      if (aggressive >= 0.3)
        return { score: 3 * conf, reason: "\u30A2\u30A6\u30C8\u3067\u653B\u6483\u7387 " + (aggressive * 100).toFixed(0) + "%(\u7A74\u958B\u3051)" };
      if (aggressive <= 0.1) return { score: -1 * conf };
      return { score: 0 };
    }
    return { score: 0 };
  }
  var RESULT_PLACE_ABSENT = 16;
  function raceAbsentBoats(prog, prev, res) {
    var out = {};
    var i, bn, b;
    var pb = prog && Array.isArray(prog.boats) ? prog.boats : [];
    for (i = 0; i < pb.length; i++) {
      if (pb[i] && pb[i].racer_absent) out[pb[i].racer_boat_number] = true;
    }
    var vb = prev && prev.boats && !Array.isArray(prev.boats) ? prev.boats : null;
    if (vb) {
      var have = 0;
      for (bn = 1; bn <= 6; bn++) {
        if (exhibitionTimeOf(vb[String(bn)]) < PREVIEW_VALUE_MISSING) have++;
      }
      for (bn = 1; bn <= 6; bn++) {
        b = vb[String(bn)];
        if (b && b.racer_absent) out[bn] = true;
        else if (have >= PREVIEW_RANK_MIN_BOATS && exhibitionTimeOf(b) >= PREVIEW_VALUE_MISSING) out[bn] = true;
      }
    }
    var rb = res && Array.isArray(res.boats) ? res.boats : [];
    for (i = 0; i < rb.length; i++) {
      if (rb[i] && rb[i].racer_place_number === RESULT_PLACE_ABSENT) out[rb[i].racer_boat_number] = true;
    }
    return out;
  }
  function absentBoatList(absent) {
    var out = [];
    for (var bn = 1; bn <= 6; bn++) {
      if (absent && absent[bn]) out.push(bn);
    }
    return out;
  }
  function raceRunners(boats, absent) {
    if (!Array.isArray(boats)) return [];
    return boats.filter(function(b) {
      return b && !absent[b.racer_boat_number];
    });
  }
  function raceFrames(boats) {
    var nums = [];
    (Array.isArray(boats) ? boats : []).forEach(function(b) {
      if (b && b.racer_boat_number >= 1) nums.push(b.racer_boat_number);
    });
    nums.sort(function(a, b) {
      return a - b;
    });
    var out = {};
    for (var i = 0; i < nums.length; i++) {
      if (out[nums[i]] == null) out[nums[i]] = i + 1;
    }
    return out;
  }
  function frameOfBoat(boats, bn) {
    if (!Array.isArray(boats)) return bn;
    var f = 1;
    for (var i = 0; i < boats.length; i++) {
      if (boats[i] && boats[i].racer_boat_number < bn) f++;
    }
    return f;
  }
  function previewBoatWithFrame(pv, bn, frame) {
    if (pv && pv.racer_course_number != null) return pv;
    var out = { racer_boat_number: bn };
    if (pv) {
      for (var k in pv) out[k] = pv[k];
    }
    out.racer_course_number = frame;
    return out;
  }
  function previewWithoutBoats(prev, absent) {
    if (!prev || !prev.boats || Array.isArray(prev.boats)) return prev;
    var nb = {};
    for (var k in prev.boats) {
      if (!absent[k]) nb[k] = prev.boats[k];
    }
    var out = {};
    for (var f in prev) out[f] = prev[f];
    out.boats = nb;
    return out;
  }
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
  globalThis._renormalizeProbs = _renormalizeProbs;
  globalThis.seriesAdjustmentScore = seriesAdjustmentScore;
  globalThis.tideScore = tideScore;
  globalThis.windBucketKey = windBucketKey;
  globalThis.windScoreDelta = windScoreDelta;
  globalThis.windLogRatio = windLogRatio;
  globalThis.windBucketLabel = windBucketLabel;
  globalThis.previewRanks = previewRanks;
  globalThis.exhibitionTimeOf = exhibitionTimeOf;
  globalThis.exhibitionStOf = exhibitionStOf;
  globalThis.stDivergenceScore = stDivergenceScore;
  globalThis.selfStyleScore = selfStyleScore;
  globalThis.raceAbsentBoats = raceAbsentBoats;
  globalThis.absentBoatList = absentBoatList;
  globalThis.previewBoatWithFrame = previewBoatWithFrame;
  globalThis.raceRunners = raceRunners;
  globalThis.raceFrames = raceFrames;
  globalThis.frameOfBoat = frameOfBoat;
  globalThis.previewWithoutBoats = previewWithoutBoats;
  globalThis.l1ProbsFromScores = l1ProbsFromScores;
  globalThis.blendL1L2 = blendL1L2;
  globalThis.L1_BLEND_WEIGHT = L1_BLEND_WEIGHT;
  var WIND_NOTE_RISK = -2;
  var WIND_NOTE_REASON = 3;
  function scoreBoatV2(boat, preview, weather, allBoats, allPreviews, sid, predictedEntries, rno) {
    var score = 0;
    var reasons = [];
    var risks = [];
    var bn = boat.racer_boat_number;
    var frame = frameOfBoat(allBoats, bn);
    var resolved = _resolveCourse(boat, preview, predictedEntries, frame);
    var course = resolved.course;
    var entryConf = resolved.entryConf;
    if (resolved.source === "predicted" && course !== frame && entryConf >= 0.6) {
      reasons.push("\u9032\u5165\u4E88\u60F3: " + bn + "\u67A0\u2192" + course + "\u30B3\u30FC\u30B9(" + (entryConf * 100).toFixed(0) + "%)");
    }
    var rid = boat.racer_number || 0;
    var scwr = getStadiumCourseWinRate(String(sid), course);
    var baseCoursePt = scwr * COURSE_MULTIPLIER;
    var attn = _computeClassAttenuation(allBoats);
    var classCM = _classCourseMult(boat.racer_class_number, course);
    var coursePt;
    if (resolved.source === "predicted" && course !== frame && entryConf > 0 && entryConf < 1) {
      var scwrFrame = getStadiumCourseWinRate(String(sid), frame);
      var classCMFrame = _classCourseMult(boat.racer_class_number, frame);
      var ptPred = scwr * COURSE_MULTIPLIER * attn * classCM;
      var ptFrame = scwrFrame * COURSE_MULTIPLIER * attn * classCMFrame;
      coursePt = ptPred * entryConf + ptFrame * (1 - entryConf);
    } else {
      coursePt = baseCoursePt * attn * classCM;
    }
    score += coursePt;
    if (course === 1 && allBoats) {
      var _rh = null;
      try {
        if (typeof programData !== "undefined" && programData && programData[String(sid)]) {
          var _races = programData[String(sid)];
          var _firstKey = Object.keys(_races)[0];
          var _ca = _firstKey ? _races[_firstKey].race_closed_at || "" : "";
          if (_ca) {
            var _hh = _ca.split(" ")[1] || "";
            if (_hh) _rh = parseInt(_hh.split(":")[0], 10);
          }
        }
      } catch (_) {
      }
      var sc = _computeRaceScenario(allBoats, allPreviews, sid, _rh);
      if (sc && Number.isFinite(sc.nigeSuccess)) {
        var lodd = Math.log(sc.nigeSuccess / (1 - sc.nigeSuccess));
        score += lodd * 4;
        if (sc.nigeSuccess >= 0.65) reasons.push("\u9003\u3052\u6210\u529F\u7387\u63A8\u5B9A " + Math.round(sc.nigeSuccess * 100) + "%");
        else if (sc.nigeSuccess <= 0.35) risks.push("\u9003\u3052\u963B\u6B62\u30EA\u30B9\u30AF(" + Math.round((1 - sc.nigeSuccess) * 100) + "%)");
      }
    }
    if (preview && preview.racer_course_number != null) {
      if (frame > course) {
        score += 3;
        reasons.push("\u524D\u4ED8\u3051\u6210\u529F(" + bn + "\u2192" + course + "\u30B3\u30FC\u30B9)");
      } else if (frame < course) {
        score -= 2;
        risks.push("\u62BC\u3057\u51FA\u3055\u308C(" + bn + "\u2192" + course + "\u30B3\u30FC\u30B9)");
      }
    }
    if (course === 1) reasons.push(course + "\u30B3\u30FC\u30B9(\u5834\u52DD\u7387" + Math.round(scwr * 100) + "%)");
    var racerCWR = getRacerCourseWinRate(rid, course);
    if (racerCWR !== null) {
      score += racerCWR * 25;
      var rdb = racerDB[rid];
      if (rdb && rdb.courseStats && rdb.courseStats[course]) {
        var cs = rdb.courseStats[course];
        score += cs.top3 / cs.races * 0.08 * 100;
        if (racerCWR > 0.5 && course <= 2) reasons.push("\u30B3\u30FC\u30B9\u52251\u7740\u7387" + Math.round(racerCWR * 100) + "%");
      }
    } else {
      var wr = pf(boat.racer_national_top_1_percent);
      score += wr * 2.5;
      var lr = pf(boat.racer_local_top_2_percent);
      score += lr * 0.15;
    }
    var selfStyle = selfStyleScore(rid, course);
    if (selfStyle.score !== 0) {
      score += selfStyle.score;
      if (selfStyle.reason) reasons.push(selfStyle.reason);
      if (selfStyle.risk) risks.push(selfStyle.risk);
    }
    var classBonus = { 1: 6, 2: 3, 3: 0, 4: -3 };
    score += classBonus[boat.racer_class_number] || 0;
    if (allPreviews && allPreviews.boats) {
      for (var ci = 1; ci <= 6; ci++) {
        if (ci === bn) continue;
        var cpv = allPreviews.boats[String(ci)];
        var cBoat = allBoats.find(function(b) {
          return b.racer_boat_number === ci;
        });
        if (!cBoat) continue;
        var cCourse = cpv && cpv.racer_course_number != null ? cpv.racer_course_number : frameOfBoat(allBoats, ci);
        var cRid = cBoat.racer_number || 0;
        var style = getRacerCourseStyle(cRid, cCourse);
        if (!style) {
          style = DEFAULT_COURSE_TECHNIQUE[cCourse];
        }
        if (!style) continue;
        var total = style.nige + style.sashi + style.makuri + style.makuriSashi + style.nuki + (style.megumare || 0);
        if (total < 3) continue;
        var sashiRate = style.sashi / total;
        var makuriRate = style.makuri / total;
        var makuriSashiRate = style.makuriSashi / total;
        if (cCourse === 2 && course === 1) {
          if (sashiRate > 0.5) {
            score += 3;
            reasons.push("2\u30B3\u30FC\u30B9\u5DEE\u3057\u4E3B\u4F53\u2192\u9003\u3052\u6B8B\u308A\u3084\u3059\u3044");
          } else if (makuriRate > 0.3) {
            score -= 5;
            risks.push("2\u30B3\u30FC\u30B9\u307E\u304F\u308A\u50BE\u5411(\u8105\u5A01)");
          }
        }
        if (cCourse === 3) {
          if (course === 1 && makuriRate > 0.3) {
            score -= 3;
            risks.push("3\u30B3\u30FC\u30B9\u307E\u304F\u308A\u50BE\u5411");
          }
          if (course === 2 && makuriSashiRate > 0.3) {
            score -= 4;
          }
          if (course === 1 && sashiRate > 0.4) score += 2;
        }
        if (cCourse === 4 && makuriRate > 0.3) {
          if (course <= 3) score -= 3;
        }
        if (cCourse >= 5 && makuriRate > 0.4) {
          if (course <= 2) score -= 2;
        }
      }
    }
    var motorRate = pf(boat.racer_assigned_motor_top_2_percent);
    var motorEval = motorScoreNormalized(motorRate, sid);
    score += motorEval.score;
    var motorLabel = motorEval.label;
    var motorEmoji = motorEval.emoji;
    if (motorEval.label === "\u8D85\u629C")
      reasons.push("\u8D85\u629C\u30E2\u30FC\u30BF\u30FC(" + motorRate + "%" + (motorEval.z != null ? " z=" + motorEval.z.toFixed(1) : "") + ")");
    else if (motorEval.label === "\u6574\u5099\u8981") risks.push("\u30E2\u30FC\u30BF\u30FC\u4E0D\u8ABF(" + motorRate + "%)");
    var boatRate = pf(boat.racer_assigned_boat_top_2_percent);
    score += boatRate * 0.08;
    var etRank = 5, etTime = 99;
    if (allPreviews && allPreviews.boats) {
      var etRanks = previewRanks(allPreviews.boats, exhibitionTimeOf);
      var etKnown = !!etRanks;
      var myPv = allPreviews.boats[String(bn)];
      var decay = ET_COURSE_DECAY[course] || 1;
      var etBonus = 0;
      if (etRanks) {
        etRank = etRanks.rank[bn];
        etTime = myPv ? pf(myPv.racer_exhibition_time) : 99;
        var bestTime = etRanks.best;
        if (etRank === 0) etBonus = 6;
        else if (etRank === 1) etBonus = 4;
        else if (etRank === 2) etBonus = 2;
        else if (etRank >= 4) {
          var diff = etTime - bestTime;
          if (diff >= 0.08) etBonus = -5;
          else if (diff >= 0.03) etBonus = -Math.round(diff * 60);
        }
        score += etBonus * decay;
        if (etRank === 0) reasons.push("\u5C55\u793A\u30BF\u30A4\u30E0\u6700\u901F(" + etTime + "s)");
        var ezAux = exhibitionZScore(etTime, sid);
        if (ezAux !== 0) score += -ezAux * 2 * decay;
        if (ezAux <= -1) reasons.push("\u5C55\u793A\u30BF\u30A4\u30E0\u5834\u76F8\u5BFE\u7684\u306B\u8D85\u901F(z=" + ezAux.toFixed(1) + ")");
      }
      var oeRace = ((typeof globalThis !== "undefined" && globalThis._origExhibIndex || {})[sid] || {})[rno] || null;
      if (oeRace) {
        var _oeRank = function(field) {
          var arr = [];
          for (var w in oeRace) {
            var v = oeRace[w] && oeRace[w][field];
            if (v > 0) arr.push({ w: parseInt(w, 10), v });
          }
          arr.sort(function(a, b) {
            return a.v - b.v;
          });
          var rk = -1;
          for (var i = 0; i < arr.length; i++) {
            if (arr[i].w === bn) {
              rk = i;
              break;
            }
          }
          return { rank: rk, n: arr.length };
        };
        var turnR = _oeRank("turn_time");
        var lapR = _oeRank("lap_time");
        if (turnR.n >= 4 && turnR.rank >= 0) {
          var tb = turnR.rank === 0 ? 2.5 : turnR.rank === 1 ? 1.2 : turnR.rank >= turnR.n - 1 ? -1.5 : 0;
          score += tb * decay;
          if (turnR.rank === 0) reasons.push("\u307E\u308F\u308A\u8DB3\u6700\u901F(\u30AA\u30EA\u30B8\u30CA\u30EB\u5C55\u793A)");
          else if (turnR.rank >= turnR.n - 1) risks.push("\u307E\u308F\u308A\u8DB3\u6700\u9045(\u30AA\u30EA\u30B8\u30CA\u30EB\u5C55\u793A)");
        }
        if (lapR.n >= 4 && lapR.rank >= 0) {
          var lb = lapR.rank === 0 ? 1.5 : lapR.rank === 1 ? 0.8 : 0;
          score += lb * decay;
          if (lapR.rank === 0) reasons.push("\u4E00\u5468\u6700\u901F(\u30AA\u30EA\u30B8\u30CA\u30EB\u5C55\u793A)");
        }
      }
      if (myPv && myPv.racer_start_timing != null) {
        var st = pf(myPv.racer_start_timing);
        var absScore = st < 0 ? -6 : st <= 0.05 ? 4 : st <= 0.1 ? 2 : st >= 0.2 ? -2 : 0;
        var perScore = stDivergenceScore(st, rid, course);
        var stScore = Math.max(absScore, perScore);
        score += stScore;
        if (stScore >= 4) reasons.push("ST\u92ED\u3044(" + st + "s)");
        else if (stScore <= -2 && st > 0) risks.push("ST\u51FA\u9045\u308C(" + st + "s)");
        else if (st < 0) risks.push("F\u30B9\u30BF\u30FC\u30C8\u6C17\u5473(" + st + "s)");
        if (!etKnown) {
        } else if (etRank <= 1 && st > 0 && st <= 0.1) score += 3;
        else if (etRank <= 1 && st > 0.15) score += 1;
        else if (etRank >= 4 && st > 0 && st <= 0.1) score += 1;
        else if (etRank >= 4 && st >= 0.15) score -= 3;
        var tilt = pf(myPv.racer_tilt_adjustment);
        if (course <= 2 && tilt <= -0.5) score += 2;
        else if (course >= 4 && tilt >= 0.5) score += 2;
        else if (course <= 2 && tilt >= 0.5) score -= 1;
        else if (course >= 4 && tilt <= -0.5) score -= 1;
        var adjW = pf(myPv.racer_adjust_weight != null ? myPv.racer_adjust_weight : myPv.racer_weight_adjustment);
        if (adjW >= 1) {
          if (course >= 4) {
            score -= 3;
            risks.push("\u8ABF\u6574\u91CD\u91CF+" + adjW.toFixed(1) + "kg(\u30A2\u30A6\u30C8\u4E0D\u5229)");
          } else {
            score -= 1;
            risks.push("\u8ABF\u6574\u91CD\u91CF+" + adjW.toFixed(1) + "kg");
          }
        } else if (adjW >= 0.5) {
          if (course >= 4) score -= 1;
        }
        var partsTxt = String(myPv.racer_parts_replaced || "");
        if (partsTxt.indexOf("\u30DA\u30E9") >= 0) {
          score -= 1;
          risks.push("\u30EC\u30FC\u30B9\u76F4\u524D\u30DA\u30E9\u4EA4\u63DB(" + escText(partsTxt) + ")");
        } else if (partsTxt) {
          reasons.push("\u6574\u5099\u5B9F\u65BD: " + escText(partsTxt));
        }
      }
      if (etKnown && boat.racer_class_number === 1 && etRank >= 4) {
        score -= 4;
        risks.push("A1\u3060\u304C\u5C55\u793A\u4E0B\u4F4D(\u30E2\u30FC\u30BF\u30FC\u4E0D\u5B89)");
      }
      if ((boat.racer_class_number === 3 || boat.racer_class_number === 4) && etRank === 0) {
        score += 3;
        reasons.push("\u597D\u30E2\u30FC\u30BF\u30FC\u767A\u898B(\u5C55\u793A1\u4F4D)");
      }
      if (weather) {
        var wt = weather.water_temperature || weather.race_water_temperature || 20;
        if (wt <= 15) score += etBonus * 0.2 * decay;
        else if (wt >= 25) score -= etBonus * 0.2 * decay;
      }
    }
    if (weather) {
      var ws = weather.wind_speed || weather.race_wind || 0;
      var wd = weather.wind_direction || weather.race_wind_direction_number || 0;
      var windDelta = windScoreDelta(sid, ws, wd, course);
      if (windDelta !== 0) {
        score += windDelta;
        var windName = windBucketLabel(windBucketKey(ws, wd));
        if (windName && course === 1 && windDelta <= WIND_NOTE_RISK) risks.push(windName + ws + "m(\u30A4\u30F3\u4E0D\u5229)");
        else if (windName && course > 1 && windDelta >= WIND_NOTE_REASON)
          reasons.push(windName + ws + "m(" + course + "\u30B3\u30FC\u30B9\u6709\u5229)");
      }
    }
    if (preview && preview.race_closed_at) {
      try {
        var hour = parseInt(String(preview.race_closed_at).split(" ")[1].split(":")[0], 10);
        var tideDelta = tideScore(sid, course, hour);
        if (tideDelta !== 0) {
          score += tideDelta;
          if (tideDelta >= 4) reasons.push("\u6F6E\u4F4D\u304C\u30B3\u30FC\u30B9\u6709\u5229(+" + tideDelta + ")");
          else if (tideDelta <= -4) risks.push("\u6F6E\u4F4D\u4E0D\u5229(" + tideDelta + ")");
        }
      } catch (_) {
      }
    }
    var seriesAdj = seriesAdjustmentScore(rid, sid);
    if (seriesAdj.score !== 0) {
      score += seriesAdj.score;
      if (seriesAdj.score >= 3) reasons.push("\u7BC0\u9593\u30E2\u30FC\u30BF\u30FC\u4E0A\u6607\u4E2D(slope+" + seriesAdj.slope.toFixed(1) + ")");
      else if (seriesAdj.score <= -3) risks.push("\u7BC0\u9593\u30E2\u30FC\u30BF\u30FC\u4E0B\u964D\u4E2D(slope" + seriesAdj.slope.toFixed(1) + ")");
    }
    if (allBoats && allBoats.length > 0) {
      var oppRids = allBoats.map(function(b) {
        return b.racer_number;
      }).filter(function(o) {
        return o && o !== rid;
      });
      var pair = pairwiseScore(rid, sid, oppRids);
      if (Math.abs(pair.score) >= 0.5) {
        score += pair.score;
        if (pair.score >= 1) reasons.push("\u5BFE\u6226\u76F8\u6027\u25CE(+" + pair.score.toFixed(1) + ", " + pair.hits + "\u4EF6)");
        else if (pair.score <= -1) risks.push("\u5BFE\u6226\u76F8\u6027\xD7(" + pair.score.toFixed(1) + ", " + pair.hits + "\u4EF6)");
      }
    }
    var fc = boat.racer_flying_count || 0;
    var lc = boat.racer_late_start_count_in_current_term || boat.racer_late_count || 0;
    if (fc >= 2) {
      score -= 25;
      risks.push("F2\u6301\u3061");
    } else if (fc >= 1) {
      score -= 15;
      risks.push("F1\u6301\u3061");
    }
    if (lc >= 1) score -= 5;
    var form = getRacerForm(rid);
    if (form) {
      score += form.score;
      if (form.avg <= 2.5) reasons.push("\u597D\u8ABF(\u76F4\u8FD15R\u5E73\u5747" + form.avg.toFixed(1) + "\u7740)");
      if (form.avg >= 4) risks.push("\u4E0D\u8ABF(\u76F4\u8FD15R\u5E73\u5747" + form.avg.toFixed(1) + "\u7740)");
      if (form.trend > 0.5) reasons.push("\u4E0A\u308A\u8ABF\u5B50");
      if (form.trend < -0.5) risks.push("\u4E0B\u308A\u8ABF\u5B50");
    }
    return {
      boat: bn,
      score: Math.max(0, score),
      course,
      etRank,
      etTime,
      reasons,
      risks,
      motorLabel,
      motorEmoji,
      motorRate,
      boatRate,
      form,
      classNum: boat.racer_class_number
    };
  }
  globalThis.scoreBoatV2 = scoreBoatV2;
  function predictScenarios(boats, preview, weather, sid, grade) {
    var prior = SCENARIO_PRIORS_BY_GRADE[grade || 0] || SCENARIO_PRIORS_BY_GRADE[0];
    var scen = Object.assign({}, prior);
    var sdb = stadiumDB[String(sid)];
    if (sdb && sdb.courseWinRate && sdb.courseWinRate[1]) {
      var cwr = sdb.courseWinRate[1];
      if (cwr.races >= 30) {
        var rate = cwr.win / cwr.races;
        var delta = (rate - 0.55) * 0.5;
        scen.nige = Math.max(0.2, Math.min(0.8, scen.nige + delta));
      }
    }
    if (weather) {
      var ws = weather.wind_speed || weather.race_wind || 0;
      var wh = weather.wave_height || weather.race_wave || 0;
      if (ws >= 5 || wh >= 7) {
        scen.nige *= 0.7;
        scen.makuri *= 1.3;
        scen.other *= 1.5;
      }
    }
    var sum = 0;
    for (var k in scen) sum += scen[k];
    if (sum > 0) {
      for (var k2 in scen) scen[k2] = scen[k2] / sum;
    }
    return scen;
  }
  function predictWithScenarios(boats, preview, weather, sid, grade) {
    var sc = predictScenarios(boats, preview, weather, sid, grade);
    var dist = {};
    Object.keys(SCENARIO_DIST).forEach(function(scKey) {
      var w = sc[scKey] || 0;
      var template = SCENARIO_DIST[scKey];
      Object.keys(template).forEach(function(combo) {
        dist[combo] = (dist[combo] || 0) + w * template[combo];
      });
    });
    var allCombos = [];
    for (var i = 1; i <= 6; i++)
      for (var j = 1; j <= 6; j++)
        for (var k = 1; k <= 6; k++) {
          if (i !== j && j !== k && i !== k) allCombos.push(i + "-" + j + "-" + k);
        }
    var residual = 0.05 / allCombos.length;
    allCombos.forEach(function(c3) {
      if (dist[c3] == null) dist[c3] = residual;
    });
    var s = 0;
    for (var c in dist) s += dist[c];
    if (s > 0) for (var c2 in dist) dist[c2] = dist[c2] / s;
    return { dist, scenarios: sc };
  }
  function predictEntryCourses(boats, sid) {
    var frames = raceFrames(boats);
    var dists = boats.map(function(b) {
      return {
        boat: b.racer_boat_number,
        rid: b.racer_number,
        dist: getEntryDist(b.racer_number, frames[b.racer_boat_number] || b.racer_boat_number, sid)
      };
    });
    var permutations = [];
    function perm(arr, current) {
      if (arr.length === 0) {
        permutations.push(current);
        return;
      }
      for (var i2 = 0; i2 < arr.length; i2++) {
        var rest = arr.slice(0, i2).concat(arr.slice(i2 + 1));
        perm(rest, current.concat([arr[i2]]));
      }
    }
    var courses = [];
    for (var ci = 1; ci <= dists.length; ci++) courses.push(ci);
    perm(courses, []);
    var best = null, bestScore = -Infinity;
    permutations.forEach(function(p) {
      var s = 0;
      var valid = true;
      for (var i2 = 0; i2 < dists.length; i2++) {
        var pr = dists[i2].dist[String(p[i2])] || 0;
        if (pr <= 0) {
          valid = false;
          break;
        }
        s += Math.log(pr);
      }
      if (valid && s > bestScore) {
        bestScore = s;
        best = p;
      }
    });
    if (!best) {
      var by = {};
      var c = {};
      boats.forEach(function(b) {
        by[b.racer_boat_number] = frames[b.racer_boat_number] || b.racer_boat_number;
        c[b.racer_boat_number] = 0.5;
      });
      return { byBoat: by, conf: c };
    }
    var byBoat = {}, conf = {};
    for (var i = 0; i < dists.length; i++) {
      byBoat[dists[i].boat] = best[i];
      conf[dists[i].boat] = dists[i].dist[String(best[i])] || 0;
    }
    return { byBoat, conf };
  }
  globalThis.predictScenarios = predictScenarios;
  globalThis.predictWithScenarios = predictWithScenarios;
  globalThis.predictEntryCourses = predictEntryCourses;
  function selectBetsByEV(probs, odds, opt) {
    opt = opt || {};
    var K = typeof TUNING !== "undefined" && TUNING.KELLY ? TUNING.KELLY : {};
    var evMin = opt.evMin != null ? opt.evMin : 1.15;
    var maxBets = opt.maxBets != null ? opt.maxBets : 8;
    var kellyFrac = opt.kellyFrac != null ? opt.kellyFrac : K.DEFAULT_FRAC != null ? K.DEFAULT_FRAC : 0.25;
    var bankroll = opt.bankroll != null ? opt.bankroll : 1e4;
    if (!probs || !odds) return [];
    var rankedAll = Object.keys(probs).filter(function(k) {
      return odds[k] && probs[k] > 0;
    }).map(function(k) {
      return { combo: k, prob: probs[k], odds: odds[k], ev: probs[k] * odds[k] };
    }).filter(function(b) {
      return b.ev >= evMin;
    }).sort(function(a, b) {
      return b.ev - a.ev;
    });
    var avgEv = rankedAll.length ? rankedAll.reduce(function(s, b) {
      return s + b.ev;
    }, 0) / rankedAll.length : 0;
    var dynMaxBets = avgEv >= 1.35 ? 3 : avgEv >= 1.25 ? 5 : avgEv >= 1.2 ? 7 : maxBets;
    var ranked = rankedAll.slice(0, Math.min(maxBets, dynMaxBets));
    ranked.forEach(function(b) {
      var bn = b.odds - 1;
      if (bn <= 0) {
        b.stakeRatio = 0;
        return;
      }
      var f = (bn * b.prob - (1 - b.prob)) / bn;
      b.stakeRatio = Math.max(0, f * kellyFrac);
    });
    var sumRatio = ranked.reduce(function(s, b) {
      return s + (b.stakeRatio || 0);
    }, 0);
    var maxRatio = K.MAX_STAKE_RATIO != null ? K.MAX_STAKE_RATIO : 0.05;
    if (sumRatio > maxRatio && sumRatio > 0) {
      var scale = maxRatio / sumRatio;
      ranked.forEach(function(b) {
        b.stakeRatio *= scale;
      });
    }
    var minRatio = K.MIN_STAKE_RATIO != null ? K.MIN_STAKE_RATIO : 5e-3;
    ranked = ranked.filter(function(b) {
      return (b.stakeRatio || 0) >= minRatio;
    });
    var suppressed = K.ENABLE_STAKE_SUGGESTION !== true;
    ranked.forEach(function(b) {
      b.stakeYen = Math.round(bankroll * b.stakeRatio / 100) * 100;
      b.stakeSuppressed = suppressed;
    });
    return ranked;
  }
  function calcOddsDivergence(aiProbsByBoat, oddsWin, absentList) {
    if (!oddsWin) return null;
    var skip = {};
    (absentList || []).forEach(function(n) {
      skip[n] = true;
    });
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
        ev: oddsWin[String(b2)] ? ai * oddsWin[String(b2)] : null
      };
    }
    return result;
  }
  function placeScores(features6) {
    var m = globalThis.ORDER_MODEL;
    if (!m || !Array.isArray(features6) || !features6.length) return null;
    var n = m.w2.length;
    if (m.w3.length !== n) return null;
    var s2 = [], s3 = [];
    for (var b = 0; b < features6.length; b++) {
      var f = features6[b];
      if (!f || f.length !== n) return null;
      var a2 = 0, a3 = 0;
      for (var i = 0; i < n; i++) {
        a2 += f[i] * m.w2[i];
        a3 += f[i] * m.w3[i];
      }
      s2.push(a2);
      s3.push(a3);
    }
    return { s2, s3 };
  }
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
    var g = marks[0].fm === 1 ? 1 : 0;
    if (!m.t2 || !m.t2[g] || !m.t3a || !m.t3a[g] || !m.t3b || !m.t3b[g]) return null;
    return { t2: m.t2[g], t3a: m.t3a[g], t3b: m.t3b[g] };
  }
  function _softmaxOpen(z) {
    var mx = -Infinity;
    for (var a = 0; a < z.length; a++) if (z[a] != null && z[a] > mx) mx = z[a];
    var out = new Array(z.length), sum = 0;
    for (var b = 0; b < z.length; b++) {
      out[b] = z[b] == null ? 0 : Math.exp(z[b] - mx);
      sum += out[b];
    }
    if (!(sum > 0)) sum = 1;
    for (var c = 0; c < z.length; c++) out[c] /= sum;
    return out;
  }
  function _secondProbs(marks, p, m, i) {
    var row = m.t2[_orderCourse(marks[i]) - 1];
    var z = new Array(marks.length);
    for (var j = 0; j < marks.length; j++) {
      z[j] = j === i || !(p[j] > 0) ? null : row[_orderCourse(marks[j]) - 1] + marks[j].s2;
    }
    return _softmaxOpen(z);
  }
  function _thirdProbs(marks, p, m, i, j) {
    var ra = m.t3a[_orderCourse(marks[i]) - 1], rb = m.t3b[_orderCourse(marks[j]) - 1];
    var z = new Array(marks.length);
    for (var k = 0; k < marks.length; k++) {
      var ck = _orderCourse(marks[k]) - 1;
      z[k] = k === i || k === j || !(p[k] > 0) ? null : ra[ck] + rb[ck] + marks[k].s3;
    }
    return _softmaxOpen(z);
  }
  function buildTrifectaProbDist(marks) {
    var p = marks.map(function(m) {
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
          var key = marks[i].boat + "-" + marks[j].boat + "-" + marks[k].boat;
          dist[key] = om ? p3 ? p[i] * p2[j] * p3[k] : 0 : _plackettLuceTrifectaProb(p, i, j, k);
        }
      }
    }
    return dist;
  }
  function buildExactaProbDist(marks) {
    var p = marks.map(function(m) {
      return m.prob || 0;
    });
    var om = _orderModelFor(marks);
    var dist = {};
    for (var i = 0; i < marks.length; i++) {
      var p2 = om && p[i] > 0 ? _secondProbs(marks, p, om, i) : null;
      for (var j = 0; j < marks.length; j++) {
        if (j === i) continue;
        var key = marks[i].boat + "-" + marks[j].boat;
        dist[key] = om ? p2 ? p[i] * p2[j] : 0 : _plackettLuceExactaProb(p, i, j);
      }
    }
    return dist;
  }
  function _pickAnaCandidates(marks, oddsMap, opts) {
    if (!Array.isArray(marks) || marks.length < 3 || !oddsMap || typeof oddsMap !== "object") {
      return { primary: [], fallback: [] };
    }
    var o = opts || {};
    var minOdds = o.minOdds != null ? o.minOdds : 30;
    var minEV = o.minEV != null ? o.minEV : 1;
    var minOddsLoose = o.minOddsLoose != null ? o.minOddsLoose : 15;
    var topN = o.topN != null ? o.topN : 3;
    var excludeSet = {};
    if (Array.isArray(o.excludeCombos)) {
      o.excludeCombos.forEach(function(c) {
        if (c) excludeSet[String(c)] = true;
      });
    }
    var dist = buildTrifectaProbDist(marks);
    var primary = [], loose = [];
    for (var combo in dist) {
      if (!Object.prototype.hasOwnProperty.call(dist, combo)) continue;
      if (excludeSet[combo]) continue;
      var odds = oddsMap[combo];
      if (odds == null) continue;
      var prob = dist[combo];
      if (prob <= 0) continue;
      var ev = prob * odds;
      var pick = { combo, prob, odds, ev };
      if (odds >= minOdds && ev >= minEV) primary.push(pick);
      if (odds >= minOddsLoose) loose.push(pick);
    }
    primary.sort(function(a, b) {
      return b.ev - a.ev;
    });
    loose.sort(function(a, b) {
      return b.ev - a.ev;
    });
    return {
      primary: primary.slice(0, topN),
      fallback: loose.slice(0, topN)
    };
  }
  function resolveBetMethod(method, evUsable) {
    if (method && method !== "auto") return method;
    return evUsable ? "ev" : "prob";
  }
  function generateBetsV2(marks, method, count3, count2) {
    var triDist = buildTrifectaProbDist(marks);
    var exaDist = buildExactaProbDist(marks);
    var trifecta = Object.keys(triDist).map(function(c) {
      return { combo: c, prob: triDist[c] };
    });
    var exacta = Object.keys(exaDist).map(function(c) {
      return { combo: c, prob: exaDist[c] };
    });
    var quinella = [];
    for (var qi = 0; qi < marks.length; qi++) {
      for (var qj = qi + 1; qj < marks.length; qj++) {
        var qa = marks[qi].boat, qb = marks[qj].boat;
        quinella.push({
          combo: Math.min(qa, qb) + "=" + Math.max(qa, qb),
          prob: (exaDist[qa + "-" + qb] || 0) + (exaDist[qb + "-" + qa] || 0)
        });
      }
    }
    trifecta.sort(function(a, b) {
      return b.prob - a.prob;
    });
    exacta.sort(function(a, b) {
      return b.prob - a.prob;
    });
    quinella.sort(function(a, b) {
      return b.prob - a.prob;
    });
    var selTri, methodLabel;
    if (method === "ev" && arguments.length >= 5) {
      var raceOdds = arguments[4];
      var evOpt = arguments[5] || {};
      if (raceOdds && raceOdds.trifecta) {
        selTri = selectBetsByEV(triDist, raceOdds.trifecta, evOpt);
      } else {
        selTri = trifecta.slice(0, count3);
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
        methodLabel: "EV(\u2265" + (evOpt.evMin || 1.15) + ")"
      };
    } else if (method === "formation") {
      var top2 = marks.slice(0, 2).map(function(m) {
        return m.boat;
      });
      var top4 = marks.slice(0, 4).map(function(m) {
        return m.boat;
      });
      var top5 = marks.slice(0, 5).map(function(m) {
        return m.boat;
      });
      var formBets = {};
      top2.forEach(function(a) {
        top4.forEach(function(b) {
          if (b === a) return;
          top5.forEach(function(c) {
            if (c === a || c === b) return;
            var key2 = a + "-" + b + "-" + c;
            var tp2 = trifecta.find(function(t) {
              return t.combo === key2;
            });
            formBets[key2] = tp2 ? tp2.prob : 0;
          });
        });
      });
      selTri = Object.keys(formBets).map(function(k) {
        return { combo: k, prob: formBets[k] };
      }).sort(function(a, b) {
        return b.prob - a.prob;
      }).slice(0, count3);
      methodLabel = "\u30D5\u30A9\u30FC\u30E1\u30FC\u30B7\u30E7\u30F3";
    } else if (method === "box") {
      var topN = count3 <= 6 ? 3 : 4;
      var boxBoats = marks.slice(0, topN).map(function(m) {
        return m.boat;
      });
      var boxBets = [];
      for (var bi = 0; bi < boxBoats.length; bi++) {
        for (var bj = 0; bj < boxBoats.length; bj++) {
          if (bj === bi) continue;
          for (var bk = 0; bk < boxBoats.length; bk++) {
            if (bk === bi || bk === bj) continue;
            var key = boxBoats[bi] + "-" + boxBoats[bj] + "-" + boxBoats[bk];
            var tp = trifecta.find(function(t) {
              return t.combo === key;
            });
            boxBets.push({ combo: key, prob: tp ? tp.prob : 0 });
          }
        }
      }
      selTri = boxBets.sort(function(a, b) {
        return b.prob - a.prob;
      }).slice(0, count3);
      methodLabel = selTri.length < boxBets.length ? "BOX(" + topN + "\u8247)\u304B\u3089\u4E0A\u4F4D" + selTri.length + "\u70B9" : "BOX(" + topN + "\u8247)";
    } else {
      selTri = trifecta.slice(0, count3);
      methodLabel = "\u78BA\u7387\u9806";
    }
    return {
      trifecta: selTri,
      exacta: exacta.slice(0, count2),
      quinella: quinella.slice(0, count2),
      methodLabel
    };
  }
  globalThis.selectBetsByEV = selectBetsByEV;
  globalThis.calcOddsDivergence = calcOddsDivergence;
  globalThis.placeScores = placeScores;
  globalThis.buildTrifectaProbDist = buildTrifectaProbDist;
  globalThis.buildExactaProbDist = buildExactaProbDist;
  globalThis._pickAnaCandidates = _pickAnaCandidates;
  globalThis.resolveBetMethod = resolveBetMethod;
  globalThis.generateBetsV2 = generateBetsV2;
  var L2_WEIGHTS = [
    0,
    0,
    0,
    0,
    0.559,
    -0.32,
    -0.072,
    0,
    -0.067,
    0.028,
    -0.018,
    0.034,
    3e-3,
    0.016,
    -0.017,
    0.857,
    0.426,
    -0.034,
    -0.022,
    -0.615,
    -0.215,
    -0.077,
    0.074,
    0,
    0,
    -0.206,
    -0.04,
    0.01,
    -0.021,
    0.998,
    -4.8,
    -0.127,
    0,
    0.076,
    -0.055,
    -0.023,
    0.159,
    -0.112,
    0.021,
    -0.153,
    0,
    0.032,
    -0.046,
    0,
    -0.566,
    -0.03,
    0,
    0.069,
    -0.037,
    0.019,
    -0.052,
    -0.072,
    0,
    -3e-3,
    3.594,
    1.22,
    1.434,
    0.136,
    -0.404,
    0.89,
    0.235,
    0.412,
    0.395,
    -1.929,
    -0.013,
    -0.103,
    0.081,
    0,
    2.174,
    0.091,
    -0.087,
    0.064,
    -0.09,
    0.104,
    -0.093,
    -0.071,
    -6e-3,
    0.496,
    -0.351,
    0.1,
    -0.22,
    -0.328,
    0.106,
    -1.664,
    2.735,
    -0.714,
    0.301,
    -0.299,
    0,
    0,
    -0.243,
    0,
    0,
    0.357,
    0,
    0.056,
    0.081,
    0.196,
    0,
    0,
    -0.464,
    -5e-3,
    -0.147,
    -0.286,
    0.062,
    -0.16,
    0.109,
    -0.012,
    3e-3,
    0.068,
    0.048,
    -0.049,
    -0.032,
    0.036,
    0.101,
    -0.16,
    -0.058,
    -0.048,
    2e-3,
    0.182,
    0.051,
    -0.011,
    -0.012,
    0.107,
    6e-3,
    0.178,
    0.838,
    -0.165,
    -0.195,
    0,
    0.037,
    0,
    -0.078,
    -0.064,
    -0.012,
    -0.013,
    -0.023,
    0.428,
    0.121,
    0.255,
    -0.052,
    -0.407,
    -0.234,
    -9e-3,
    0,
    0,
    0,
    -0.045,
    0.011,
    -3e-3,
    0.022,
    0.138,
    -2.956,
    -0.101,
    0,
    0.044,
    -0.06,
    -0.024,
    0.105,
    -0.143,
    0.037,
    -0.163,
    0,
    -0.043,
    0.028,
    0,
    0.605,
    -0.053,
    0.14,
    2e-3,
    0,
    -3e-3,
    -6e-3,
    0.089,
    0,
    -0.125,
    2.764,
    2.226,
    1.357,
    0.237,
    -0.341,
    1.081,
    0.186,
    0.447,
    0.341,
    -1.163,
    0.224,
    -0.641,
    -0.019,
    0,
    2.097,
    0.014,
    -0.072,
    0.063,
    -0.141,
    0.069,
    -0.087,
    -0.06,
    0.22,
    0.464,
    -0.534,
    0.064,
    -0.431,
    -0.252,
    0.579,
    -2.049,
    1.212,
    0.431,
    0.616,
    0.286,
    0,
    0.041,
    -0.016,
    0.041,
    -0.149,
    0.164,
    0.061,
    0.026,
    0.1,
    -0.149,
    -0.04,
    -0.112,
    2e-3,
    -0.489,
    -0.192,
    -0.024,
    0.137,
    0.025,
    0.016,
    8e-3,
    -0.093,
    -0.054,
    0.042,
    0.051,
    0.05,
    0.029,
    -6e-3,
    0.011,
    0.044,
    -0.061,
    -0.116,
    0.104,
    -0.078,
    -0.02,
    -0.105,
    0.186,
    0.019,
    0.043,
    0.766,
    -0.2,
    -0.119,
    0,
    0.113,
    0,
    -0.118,
    -0.142,
    -7e-3,
    0.012,
    0,
    0.061,
    0.092,
    0.199,
    -9e-3,
    -0.485,
    -0.054,
    0.059,
    0,
    0,
    0,
    -0.077,
    7e-3,
    -0.023,
    -0.108,
    0.208,
    -2.674,
    -0.128,
    0,
    0.076,
    -0.084,
    -0.029,
    0.08,
    -0.093,
    0.021,
    -0.202,
    0,
    -0.065,
    -0.015,
    0,
    0.21,
    0.028,
    9e-3,
    -0.033,
    0,
    -0.023,
    0.025,
    -0.03,
    0,
    -0.125,
    3.753,
    2.063,
    1.387,
    0.16,
    -0.16,
    0.859,
    0.226,
    0.17,
    0.471,
    -1.016,
    0.323,
    -0.343,
    0.107,
    0,
    2.148,
    -0.049,
    -0.054,
    0.052,
    -0.167,
    0.129,
    -0.092,
    -0.029,
    0.093,
    0.348,
    -0.47,
    0.055,
    -0.31,
    -0.314,
    0.633,
    -2.007,
    3.137,
    -0.889,
    0.536,
    -0.051,
    0,
    -0.265,
    -0.047,
    9e-3,
    -0.138,
    0.182,
    0.082,
    0.018,
    0.122,
    -0.109,
    -0.048,
    -0.154,
    0.142,
    -0.436,
    -0.082,
    0.077,
    -0.025,
    0.052,
    0.015,
    0.06,
    -0.082,
    -0.19,
    -5e-3,
    0.105,
    0.09,
    -0.041,
    -0.063,
    0.132,
    -0.019,
    0.046,
    -9e-3,
    -0.019,
    -0.101,
    -0.016,
    -0.084,
    0.249,
    -0.049,
    -0.022,
    0.712,
    0.064,
    -0.281,
    0,
    0.096,
    -0.017,
    -0.254,
    -0.104,
    4e-3,
    0.013,
    -0.06,
    0.414,
    0.126,
    0.15,
    1e-3,
    -0.281,
    -0.083,
    0.274,
    0.034,
    0,
    0,
    0.036,
    -6e-3,
    -0.031,
    -0.085,
    0.196,
    -2.664,
    -0.221,
    0,
    0.024,
    -0.086,
    -0.028,
    0.061,
    -0.034,
    0.028,
    -0.193,
    0,
    -0.038,
    -0.019,
    0,
    0.069,
    0.014,
    1e-3,
    0.023,
    8e-3,
    -4e-3,
    0.021,
    0.063,
    0,
    0.066,
    4.582,
    1.828,
    0.975,
    0.561,
    -0.257,
    0.847,
    0.279,
    -0.228,
    0.869,
    -2.345,
    0.06,
    -0.134,
    -0.586,
    0,
    3.276,
    3e-3,
    -0.052,
    0.072,
    -0.215,
    0.021,
    -0.08,
    -0.022,
    0.374,
    0.212,
    -0.75,
    0.1,
    -0.462,
    -0.249,
    0.682,
    -1.058,
    1.459,
    -0.103,
    0.436,
    0.094,
    0,
    0.521,
    -0.284,
    -0.273,
    -0.112,
    -0.112,
    -8e-3,
    0.117,
    -0.227,
    -6e-3,
    -0.027,
    -0.15,
    0.276,
    -0.814,
    0.126,
    0.124,
    -0.04,
    -0.019,
    0.034,
    -0.052,
    0.037,
    0.043,
    -0.049,
    -0.017,
    6e-3,
    0.012,
    0,
    0.023,
    -0.028,
    -0.021,
    -1e-3,
    -0.03,
    -0.036,
    -0.05,
    0.055,
    -0.056,
    -0.048,
    -0.022,
    1.196,
    0.073,
    -0.235,
    0,
    0.13,
    -0.126,
    -0.134,
    -0.072,
    -0.064,
    0.026,
    -0.06,
    0.77,
    0.369,
    0.034,
    0.041,
    -0.568,
    0.122,
    0.195,
    0.083,
    0,
    0,
    0.042,
    -0.032,
    -0.083,
    -0.116,
    0.177,
    -3.514,
    -0.152,
    0,
    0.056,
    -0.173,
    -0.036,
    0.145,
    -0.122,
    0.02,
    -0.197,
    0,
    -0.111,
    -0.016,
    0,
    -0.037,
    -3e-3,
    -0.056,
    -0.036,
    0.021,
    -0.017,
    0.034,
    -0.044,
    0,
    0.061,
    4.139,
    2.465,
    2.055,
    0.544,
    -0.147,
    1.218,
    0.424,
    -0.025,
    0.686,
    -0.95,
    -0.043,
    -0.512,
    -0.223,
    0,
    2.397,
    -0.017,
    -0.013,
    0.072,
    -0.196,
    0.122,
    -0.052,
    -0.046,
    0.415,
    0.021,
    -0.529,
    0.097,
    -0.578,
    -0.118,
    0.719,
    0.889,
    -0.969,
    2.624,
    0.446,
    0.32,
    0,
    -0.267,
    -0.233,
    -0.145,
    -0.177,
    -0.109,
    0.086,
    0.079,
    0.06,
    0.062,
    0.135,
    0.21,
    -0.071,
    -0.85,
    0.036,
    -7e-3,
    -0.117,
    1e-3,
    -0.05,
    -0.011,
    5e-3,
    8e-3,
    0,
    -0.073,
    0.018,
    0.036,
    0.037,
    0.068,
    0.037,
    0.061,
    0.068,
    -0.032,
    0.031,
    0.026,
    0.054,
    -0.201,
    -0.037,
    0.032,
    2.802,
    -0.275,
    -0.189,
    0,
    0.119,
    0.101,
    0.178,
    -0.123,
    -0.057,
    0.061,
    -0.013,
    2.468,
    0.361,
    0.174,
    0.032,
    -0.452,
    0.052,
    0.148,
    0.032,
    0,
    0,
    0.25,
    0.013,
    0.237,
    -0.345,
    0.11,
    -3.185,
    -0.186,
    0,
    0.107,
    -0.227,
    -0.095,
    0.122,
    -0.273,
    0.041,
    -0.289,
    0,
    -0.095,
    0.02,
    0,
    0.137,
    0.045,
    -0.095,
    -0.025,
    8e-3,
    0.027,
    -0.022,
    -5e-3,
    0,
    -0.067,
    4.295,
    2.601,
    1.672,
    0.622,
    0.601,
    1.251,
    0.302,
    0.502,
    1.316,
    -4.267,
    0.124,
    -1.254,
    -0.653,
    -1.823,
    6.401,
    0.011,
    -0.097,
    0.066,
    -0.228,
    -0.051,
    -0.027,
    -0.093,
    0.315,
    0.444,
    -0.794,
    0.151,
    -0.375,
    -0.08,
    0.731,
    -14.697,
    1.308,
    3.183,
    0.265,
    0.8,
    0,
    -0.115,
    0,
    -0.461,
    -0.214,
    0,
    0.206,
    0,
    -0.137,
    7e-3,
    0.127,
    0.205,
    0.116,
    -0.74,
    0.258,
    0.117,
    -0.017,
    0.1,
    -0.125,
    8e-3,
    0.13,
    0.125,
    -0.036,
    -0.018,
    -0.133,
    -0.072,
    -0.069,
    -0.074,
    0.024,
    0.023,
    0.056,
    -0.205,
    0.133,
    0.071,
    0.091,
    -0.285,
    0.109,
    -0.209,
    0.695,
    -0.308,
    0,
    0,
    -0.095,
    0,
    -0.026,
    0,
    0,
    0.019,
    0,
    1.023,
    0.478,
    -0.051,
    -0.019,
    -0.659,
    0,
    0,
    0,
    0,
    0,
    -0.289,
    -0.026,
    0.013,
    2e-3,
    0,
    -4.501,
    -0.14,
    0,
    0.066,
    -0.068,
    -0.024,
    0.177,
    -0.112,
    0.023,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0.01,
    3.586,
    1.332,
    1.315,
    0.132,
    -0.452,
    0.881,
    0.225,
    0.377,
    0.386,
    -1.753,
    -0.025,
    -0.091,
    0.11,
    0,
    2.066,
    0.106,
    -0.089,
    0.066,
    -0.213,
    0.096,
    -0.094,
    -0.059,
    0.031,
    0.519,
    -0.422,
    0.09,
    -0.262,
    -0.376,
    0.143,
    -1.415,
    2.126,
    -1.011,
    0.295,
    -0.249,
    0,
    0,
    -0.275,
    0,
    0,
    0.324,
    0,
    0,
    0.11,
    0.196,
    0,
    0,
    0,
    0,
    -0.125,
    -0.201,
    -0.053,
    -0.155,
    0.133,
    -0.06,
    0.026,
    0.067,
    0.046,
    -0.077,
    -0.019,
    0.09,
    0.131,
    -0.141,
    -0.019,
    -0.043,
    -0.012,
    0.188,
    0.036,
    -0.06,
    -8e-3,
    0.089,
    -0.039,
    0.178,
    0.779,
    -0.125,
    0,
    0,
    0.025,
    0,
    -0.083,
    0,
    0,
    -0.014,
    0,
    0.429,
    0.114,
    0.28,
    -0.047,
    -0.494,
    0,
    0,
    0,
    0,
    0,
    -0.119,
    8e-3,
    7e-3,
    0.05,
    0,
    -2.898,
    -0.113,
    0,
    0.056,
    -0.077,
    -0.029,
    0.094,
    -0.106,
    0.032,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    -0.107,
    2.627,
    2.15,
    1.077,
    0.232,
    -0.298,
    0.976,
    0.183,
    0.355,
    0.333,
    -1.266,
    0.255,
    -0.617,
    -0.116,
    0,
    2.262,
    0.014,
    -0.074,
    0.078,
    -0.319,
    0.078,
    -0.08,
    -0.066,
    0.222,
    0.367,
    -0.64,
    0.087,
    -0.458,
    -0.305,
    0.597,
    -0.903,
    0.492,
    0.585,
    0.617,
    0.328,
    0,
    0.018,
    0.096,
    0.018,
    -0.143,
    0.265,
    0,
    0,
    0.133,
    -0.143,
    -0.032,
    0,
    0,
    0,
    -0.152,
    0.045,
    0.122,
    0.04,
    0.042,
    -0.024,
    -0.114,
    -0.066,
    0.035,
    0.038,
    0.086,
    0.039,
    -0.066,
    0.034,
    0.019,
    -0.067,
    -0.117,
    0.108,
    -0.061,
    -0.026,
    -0.08,
    0.138,
    0.033,
    0.017,
    0.78,
    -0.202,
    0,
    0,
    0.076,
    0,
    -0.131,
    0,
    0,
    0.025,
    0,
    0.086,
    0.217,
    0.197,
    -0.011,
    -0.529,
    0,
    0,
    0,
    0,
    0,
    -0.108,
    0.018,
    -0.029,
    -0.108,
    0,
    -2.892,
    -0.125,
    0,
    0.108,
    -0.086,
    -0.038,
    0.134,
    -0.107,
    0.027,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    -0.23,
    3.796,
    1.988,
    1.269,
    0.066,
    -0.292,
    0.864,
    0.217,
    0.253,
    0.453,
    -1.389,
    0.496,
    -0.399,
    -0.136,
    0,
    2.595,
    -0.046,
    -0.058,
    0.055,
    -0.331,
    0.117,
    -0.094,
    -0.046,
    0.067,
    0.403,
    -0.561,
    0.081,
    -0.315,
    -0.364,
    0.656,
    -1.344,
    2.794,
    -0.749,
    0.55,
    0.028,
    0,
    -0.216,
    0.381,
    -0.083,
    -0.138,
    0.587,
    0,
    0,
    0.079,
    -0.096,
    -0.072,
    0,
    0,
    0,
    -0.046,
    0.104,
    0.019,
    0.064,
    0.013,
    0.049,
    -0.091,
    -0.158,
    -0.022,
    0.085,
    0.084,
    -0.047,
    -0.057,
    0.129,
    -0.019,
    0.049,
    -0.022,
    -0.036,
    -0.079,
    -7e-3,
    -0.088,
    0.196,
    -0.058,
    -0.044,
    1.087,
    2e-3,
    0,
    0,
    0.09,
    0,
    -0.236,
    0,
    0,
    0.012,
    0,
    0.405,
    0.231,
    0.18,
    -3e-3,
    -0.248,
    0,
    0,
    0,
    0,
    0,
    0.039,
    -0.023,
    -0.02,
    -0.137,
    0,
    -3.121,
    -0.221,
    0,
    0.054,
    -0.066,
    -0.042,
    0.12,
    -4e-3,
    0.03,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    -0.301,
    5.109,
    1.794,
    0.784,
    0.472,
    -0.719,
    0.921,
    0.302,
    -0.024,
    1.014,
    -2.199,
    0.668,
    -0.243,
    -0.838,
    0,
    3.607,
    0.035,
    -0.044,
    0.073,
    -0.469,
    0.023,
    -0.036,
    -0.033,
    0.52,
    0.189,
    -0.873,
    0.111,
    -0.568,
    -0.315,
    0.798,
    0.491,
    2.809,
    -1.681,
    0.457,
    0.183,
    0,
    0.486,
    0.183,
    -0.432,
    -0.122,
    0.285,
    0,
    0,
    -0.333,
    1e-3,
    -0.045,
    0,
    0,
    0,
    0.105,
    0.063,
    0.066,
    -0.056,
    0.01,
    -0.084,
    -5e-3,
    0.014,
    -0.03,
    -0.03,
    -2e-3,
    0.01,
    7e-3,
    0.05,
    -0.021,
    0,
    1e-3,
    -0.017,
    -0.015,
    -0.033,
    0.035,
    -0.034,
    -0.021,
    -9e-3,
    2.506,
    -0.053,
    0,
    0,
    0.07,
    0,
    0.091,
    0,
    0,
    0.044,
    0,
    0.719,
    0.213,
    0.146,
    0.025,
    -0.527,
    0,
    0,
    0,
    0,
    0,
    0.062,
    -0.049,
    0.012,
    -0.185,
    0,
    -4.859,
    -0.186,
    0,
    0.141,
    -0.152,
    -0.025,
    0.088,
    -0.177,
    0.022,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    -0.413,
    4.371,
    2.194,
    2.144,
    0.135,
    -0.315,
    1.386,
    0.583,
    0.617,
    0.843,
    -0.287,
    0.526,
    -0.672,
    -0.178,
    0,
    2.798,
    -0.018,
    -0.039,
    0.077,
    -0.416,
    0.108,
    -0.053,
    -0.093,
    0.457,
    0.239,
    -0.677,
    0.154,
    -0.587,
    -0.132,
    0.727,
    -0.115,
    -0.18,
    3.491,
    0.417,
    0.595,
    0,
    -0.258,
    0.073,
    -0.17,
    -0.192,
    0.141,
    0,
    0,
    0.095,
    0.059,
    0.134,
    0,
    0,
    0,
    0.058,
    -0.046,
    -0.018,
    0.047,
    -0.069,
    -0.018,
    -1e-3,
    0.016,
    9e-3,
    -0.046,
    0.079,
    0.021,
    0.032,
    0.01,
    0.049,
    0.08,
    0.057,
    -0.077,
    -9e-3,
    0.024,
    0.036,
    -0.218,
    7e-3,
    -0.018,
    2.689,
    -0.241,
    0,
    0,
    -0.082,
    0,
    0.121,
    0,
    0,
    0.014,
    0,
    2.778,
    0.482,
    0.209,
    0.027,
    0.051,
    0,
    0,
    0,
    0,
    0,
    0.416,
    6e-3,
    0.255,
    -0.377,
    0,
    -3.04,
    -0.149,
    0,
    0.073,
    -0.322,
    -0.067,
    0.213,
    -0.359,
    0.037,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    -0.66,
    7.442,
    2.316,
    1.864,
    0.485,
    0.057,
    1.716,
    0.548,
    0.385,
    1.035,
    -3.887,
    0.303,
    -1.078,
    -0.643,
    -3.537,
    7.425,
    -6e-3,
    -0.054,
    0.093,
    -0.497,
    0.021,
    -0.021,
    -0.069,
    0.269,
    0.31,
    -0.831,
    0.11,
    -0.446,
    -0.097,
    0.68,
    -12.402,
    1.261,
    2.645,
    0.588,
    0.921,
    0,
    0.155,
    0,
    -0.421,
    -0.234,
    0,
    0,
    0,
    -0.083,
    -0.017,
    0.145,
    0,
    0,
    0,
    0.16,
    0.036,
    -0.136,
    0.061,
    -0.129,
    0.138,
    0.186,
    0.127,
    -0.038,
    0.029,
    -0.229,
    -0.111,
    -0.047,
    -0.083,
    -9e-3,
    -0.019,
    0.093,
    -0.167,
    0.128,
    0.101,
    0.105,
    -0.171,
    0.078,
    -0.124
  ];
  var ORDER_MODEL = {
    t2: [
      [
        [0, 0.371, 0.335, -0.061, -0.258, -0.388],
        [0.339, 0, 0.191, -0.069, -0.231, -0.23],
        [0.115, -0.018, 0, 0.068, -0.045, -0.121],
        [-0.277, -0.191, -0.217, 0, 0.423, 0.262],
        [-0.086, -0.175, -0.218, 0.039, 0, 0.44],
        [-0.053, 0.019, -0.089, 0.023, 0.1, 0]
      ],
      [
        [0, 0.361, 0.316, -0.067, -0.255, -0.354],
        [0.318, 0, 0.183, -0.065, -0.22, -0.217],
        [0.113, -0.017, 0, 0.065, -0.038, -0.122],
        [-0.253, -0.178, -0.225, 0, 0.42, 0.235],
        [-0.08, -0.162, -0.194, 0.048, 0, 0.388],
        [-0.026, 0.015, -0.074, 0.019, 0.065, 0]
      ]
    ],
    t3a: [
      [
        [0, 0.246, 0.221, 0.022, -0.169, -0.32],
        [0.089, 0, 0.201, 0.034, -0.122, -0.203],
        [-0.091, -0.079, 0, 0.134, 0.084, -0.048],
        [-0.087, -0.162, -0.232, 0, 0.251, 0.231],
        [0.026, -0.092, -0.122, -0.147, 0, 0.335],
        [0.072, 0.086, -0.069, -0.044, -0.046, 0]
      ],
      [
        [0, 0.245, 0.213, 8e-3, -0.171, -0.296],
        [0.081, 0, 0.187, 0.034, -0.115, -0.187],
        [-0.076, -0.092, 0, 0.124, 0.081, -0.037],
        [-0.062, -0.15, -0.248, 0, 0.248, 0.212],
        [0.029, -0.084, -0.117, -0.14, 0, 0.311],
        [0.03, 0.078, -0.036, -0.029, -0.043, 0]
      ]
    ],
    t3b: [
      [
        [0, 0.086, 0.073, 0.027, -0.037, -0.149],
        [0.045, 0, 0.137, -8e-3, -0.063, -0.111],
        [-0.034, -0.025, 0, 0.075, 0.029, -0.045],
        [-0.017, -0.048, -0.112, 0, 0.056, 0.12],
        [3e-3, -0.04, -0.045, -0.097, 0, 0.179],
        [0.013, 0.026, -0.053, 2e-3, 0.013, 0]
      ],
      [
        [0, 0.079, 0.075, 0.022, -0.041, -0.135],
        [0.031, 0, 0.133, 1e-3, -0.061, -0.105],
        [-0.034, -0.031, 0, 0.074, 0.024, -0.033],
        [-0.019, -0.041, -0.115, 0, 0.066, 0.109],
        [3e-3, -0.031, -0.036, -0.103, 0, 0.166],
        [0.022, 0.021, -0.058, 3e-3, 0.013, 0]
      ]
    ],
    w2: [
      0,
      0,
      0,
      0,
      0.295,
      0.25,
      -0.094,
      0,
      -0.023,
      -0.314,
      0.024,
      0.049,
      0.014,
      0.026,
      0.046,
      0.288,
      0.283,
      0.029,
      6e-3,
      0.135,
      -0.083,
      0.088,
      0.056,
      0,
      0,
      -0.053,
      0.07,
      -0.081,
      -0.036,
      0.388,
      -0.236,
      -0.063,
      0,
      -0.039,
      0.011,
      -0.016,
      0.115,
      0.078,
      0.015,
      -0.032,
      0,
      0.031,
      -0.026,
      0,
      -0.175,
      -0.027,
      0.129,
      -0.015,
      -0.028,
      0.023,
      -0.044,
      0.026,
      0,
      -0.059,
      -0.368,
      1.729,
      1.442,
      0.302,
      -0.429,
      0.607,
      0.328,
      0.477,
      0.189,
      -1.484,
      -0.091,
      -0.66,
      0.019,
      0,
      0.877,
      0.038,
      -0.057,
      0.068,
      -0.072,
      -0.037,
      -0.144,
      -0.094,
      -0.036,
      0.059,
      -0.253,
      0.092,
      -0.189,
      -0.127,
      -0.019,
      2.531,
      -2.455,
      -1.896,
      0.281,
      0.119,
      0,
      0,
      -0.228,
      0,
      0,
      0.087,
      0,
      0.056,
      0.019,
      0.199,
      0,
      0.04,
      -0.421,
      -0.142,
      -8e-3,
      -0.274,
      0.031,
      -0.13,
      -0.052,
      -0.026,
      -0.049,
      -0.053,
      0.071,
      0.053,
      0.047,
      -0.03,
      0.029,
      -0.127,
      0.092,
      0.034,
      -0.048,
      0.2,
      0.092,
      0.023,
      -0.02,
      0.075,
      0.086,
      0.154,
      0.497,
      0.034,
      -0.108,
      0,
      -0.038,
      0,
      -0.023,
      8e-3,
      8e-3,
      0.031,
      -8e-3,
      -0.077,
      0.238,
      -0.022,
      -0.018,
      -0.124,
      -0.159,
      -0.015,
      0,
      0,
      0,
      -0.026,
      0.031,
      -0.059,
      -0.051,
      0.144,
      -1.774,
      -0.087,
      0,
      -0.043,
      0.016,
      -6e-3,
      0.077,
      -0.044,
      0.016,
      -0.12,
      0,
      -8e-3,
      4e-3,
      0,
      0.021,
      -0.011,
      0.05,
      0.021,
      0.012,
      -4e-3,
      -0.022,
      0.014,
      0,
      0.016,
      -0.036,
      1.485,
      1.211,
      0.113,
      -0.166,
      0.472,
      0.254,
      0.269,
      0.156,
      -0.483,
      -0.022,
      -0.479,
      -0.12,
      0,
      1.103,
      0.057,
      -0.067,
      0.036,
      -0.102,
      -3e-3,
      -0.127,
      -0.115,
      0.107,
      0.209,
      -0.297,
      0.095,
      -0.282,
      -0.114,
      0.456,
      2.898,
      -2.081,
      1.043,
      0.516,
      0.165,
      0,
      0.041,
      -0.064,
      0.041,
      -0.024,
      0.123,
      0.03,
      0.041,
      0.029,
      -0.024,
      -0.032,
      -0.066,
      0.038,
      -0.034,
      -0.017,
      4e-3,
      -0.111,
      -0.037,
      -0.013,
      0.026,
      -0.038,
      0.012,
      0.06,
      0.037,
      0.036,
      -0.039,
      -0.016,
      -0.014,
      -0.029,
      -0.04,
      0.015,
      0.089,
      -0.016,
      -0.052,
      -0.026,
      0.114,
      4e-3,
      0.036,
      0.304,
      0.058,
      -0.119,
      0,
      0.179,
      0,
      -0.014,
      -0.072,
      0.011,
      6e-3,
      0,
      -0.219,
      0.214,
      0.039,
      -0.011,
      -0.256,
      -0.095,
      -0.045,
      0,
      0,
      0,
      0.027,
      3e-3,
      -0.089,
      7e-3,
      -0.053,
      -1.965,
      -0.092,
      0,
      -3e-3,
      0.023,
      -0.014,
      0.116,
      1e-3,
      0.01,
      -0.102,
      0,
      -0.063,
      5e-3,
      0,
      5e-3,
      0.022,
      -5e-3,
      0.043,
      -3e-3,
      -0.015,
      0.014,
      -0.055,
      0,
      0,
      0.3,
      1.832,
      1.781,
      0.196,
      -0.213,
      0.656,
      0.22,
      0.415,
      0.053,
      -0.49,
      0.078,
      -0.537,
      9e-3,
      0,
      0.836,
      -0.013,
      -0.069,
      0.034,
      -0.129,
      0.085,
      -0.106,
      -0.076,
      0.265,
      0.218,
      -0.331,
      0.067,
      -0.311,
      -0.136,
      0.562,
      2.685,
      -1.304,
      0.114,
      0.614,
      -0.013,
      0,
      -0.171,
      0.03,
      0.035,
      -0.049,
      0.127,
      0.063,
      4e-3,
      0.08,
      -0.055,
      -0.05,
      -0.094,
      0.145,
      -0.224,
      -0.012,
      2e-3,
      -0.05,
      -0.026,
      -0.011,
      5e-3,
      0.01,
      -2e-3,
      -0.07,
      -0.014,
      6e-3,
      0.055,
      -0.058,
      1e-3,
      -0.07,
      -0.12,
      0.063,
      -0.013,
      0.051,
      0.066,
      0.014,
      0.104,
      -0.014,
      0.07,
      0.509,
      -0.118,
      -0.172,
      0,
      -0.051,
      0.29,
      0.071,
      -0.118,
      6e-3,
      0.03,
      0.05,
      -0.242,
      0.191,
      0.04,
      -0.011,
      -0.172,
      -0.08,
      -0.099,
      7e-3,
      0,
      0,
      -0.028,
      0.032,
      -0.066,
      -0.093,
      0.021,
      -1.27,
      -0.093,
      0,
      -0.049,
      4e-3,
      -0.019,
      0.068,
      -0.085,
      0.014,
      -0.106,
      0,
      -0.053,
      0,
      0,
      0.044,
      -0.015,
      0.029,
      -8e-3,
      2e-3,
      -0.031,
      0.039,
      0.022,
      0,
      0.168,
      -0.906,
      1.509,
      0.724,
      0.286,
      -0.441,
      0.255,
      0.214,
      0.259,
      0.339,
      -1.273,
      -0.22,
      -0.466,
      -0.105,
      0,
      1.665,
      0.048,
      -0.052,
      0.036,
      -0.103,
      0.03,
      -0.105,
      -0.083,
      0.05,
      0.45,
      -0.354,
      0.076,
      -0.261,
      -0.165,
      0.359,
      3.124,
      -1.363,
      0.789,
      0.615,
      0.09,
      0,
      -0.027,
      -0.051,
      -0.071,
      -0.036,
      -0.044,
      8e-3,
      0.05,
      -0.118,
      -0.033,
      -0.043,
      -0.049,
      0.08,
      -0.361,
      -0.067,
      0.031,
      -0.054,
      0.034,
      5e-3,
      -0.015,
      0.018,
      5e-3,
      0.032,
      0.023,
      -0.021,
      0.058,
      0.02,
      0.057,
      0.018,
      0.058,
      -0.028,
      -3e-3,
      -0.085,
      -0.024,
      0.033,
      0.028,
      -0.059,
      -0.064,
      0.642,
      -0.037,
      -0.147,
      0,
      -0.031,
      0.068,
      -0.053,
      -0.043,
      3e-3,
      1e-3,
      0.028,
      0.686,
      0.217,
      0.07,
      4e-3,
      -0.395,
      -0.132,
      -0.058,
      -0.02,
      0,
      0,
      -0.017,
      0.062,
      -0.074,
      -0.037,
      -0.137,
      -1.904,
      -0.076,
      0,
      0.04,
      -0.038,
      -0.042,
      0.062,
      -0.104,
      0.013,
      -0.089,
      0,
      -0.065,
      -5e-3,
      0,
      8e-3,
      8e-3,
      -0.106,
      -1e-3,
      -5e-3,
      0.021,
      -1e-3,
      -0.02,
      0,
      0.152,
      -5e-3,
      1.217,
      1.367,
      0.102,
      -0.734,
      0.475,
      0.166,
      0.086,
      0.043,
      -0.85,
      -0.127,
      -0.455,
      -0.116,
      0,
      1.831,
      0.011,
      -0.086,
      0.022,
      -0.102,
      -8e-3,
      -0.104,
      -0.063,
      0.254,
      0.345,
      -0.472,
      0.118,
      -0.341,
      -0.034,
      0.498,
      2.23,
      -1.527,
      1.677,
      0.52,
      0.445,
      0,
      -0.104,
      0.234,
      0.035,
      -0.094,
      0.277,
      0.057,
      0.065,
      0.047,
      -8e-3,
      -5e-3,
      0.085,
      -0.047,
      -0.463,
      0.027,
      0.083,
      0.023,
      0.016,
      0.016,
      -0.033,
      0.08,
      -0.058,
      -0.046,
      -0.071,
      0.032,
      1e-3,
      0.012,
      0.021,
      -0.036,
      -0.019,
      -0.012,
      -0.089,
      -4e-3,
      7e-3,
      0.056,
      -9e-3,
      0.043,
      -0.025,
      3.057,
      0.169,
      -0.209,
      0,
      -0.047,
      -0.218,
      0.129,
      -0.115,
      0.039,
      0.056,
      0.071,
      -0.755,
      0.476,
      -0.058,
      0.01,
      -0.268,
      -0.087,
      -0.131,
      0.086,
      0,
      0,
      0.078,
      0.033,
      0.132,
      -0.324,
      0.146,
      -3.674,
      -0.136,
      0,
      -0.231,
      -0.085,
      -0.076,
      0.122,
      -0.091,
      0.032,
      -0.084,
      0,
      -0.089,
      0.071,
      0,
      -0.016,
      0.019,
      -0.107,
      -0.036,
      0.021,
      6e-3,
      0.014,
      0.013,
      0,
      0.062,
      -0.267,
      1.322,
      1.301,
      0.177,
      -1.471,
      0.563,
      0.416,
      0.206,
      0.531,
      0.051,
      0.014,
      -0.802,
      -0.092,
      0.399,
      1.432,
      0.049,
      -0.081,
      0.054,
      -0.177,
      -0.07,
      -0.077,
      -0.074,
      0.219,
      0.135,
      -0.428,
      0.089,
      -0.286,
      0.017,
      0.615,
      7.278,
      -4.063,
      2.238,
      0.348,
      0.81,
      0,
      -0.112,
      0,
      0.01,
      -0.136,
      0,
      0.081,
      0,
      -8e-3,
      -0.056,
      0.026,
      0.069,
      0.287,
      -0.455,
      0.074,
      0.217,
      0.143,
      0.163,
      0.056,
      0.041,
      -0.021,
      0.095,
      -0.04,
      -0.031,
      -0.102,
      -0.045,
      0.02,
      0.073,
      0.027,
      0.088,
      9e-3,
      -0.142,
      -0.023,
      -0.016,
      -0.053,
      -0.301,
      -0.061,
      -0.137,
      0.346,
      0.234,
      0,
      0,
      -0.034,
      0,
      -7e-3,
      0,
      0,
      0.026,
      0,
      0.401,
      0.284,
      0.023,
      4e-3,
      0.122,
      0,
      0,
      0,
      0,
      0,
      -0.098,
      0.076,
      -0.091,
      -0.015,
      0,
      -0.329,
      -0.073,
      0,
      -0.044,
      0,
      -0.014,
      0.112,
      0.092,
      0.016,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      -0.034,
      -0.321,
      1.725,
      1.416,
      0.309,
      -0.451,
      0.584,
      0.327,
      0.436,
      0.202,
      -1.432,
      -0.116,
      -0.618,
      7e-3,
      0,
      0.902,
      0.055,
      -0.057,
      0.068,
      -0.127,
      -0.031,
      -0.137,
      -0.088,
      -0.032,
      0.107,
      -0.285,
      0.085,
      -0.203,
      -0.198,
      -1e-3,
      2.623,
      -3.002,
      -1.506,
      0.278,
      0.126,
      0,
      0,
      -0.19,
      0,
      0,
      0.131,
      0,
      0,
      7e-3,
      0.198,
      0,
      0,
      0,
      0,
      -0.03,
      -0.241,
      0.02,
      -0.113,
      -0.044,
      -0.038,
      -0.049,
      -0.064,
      0.093,
      0.06,
      0.062,
      -6e-3,
      0.04,
      -0.089,
      0.096,
      0.034,
      -0.061,
      0.198,
      0.072,
      2e-3,
      -0.042,
      0.029,
      0.081,
      0.142,
      0.552,
      0.01,
      0,
      0,
      -0.017,
      0,
      -0.047,
      0,
      0,
      0.029,
      0,
      -0.045,
      0.233,
      -6e-3,
      -0.017,
      -0.155,
      0,
      0,
      0,
      0,
      0,
      -0.082,
      0.039,
      -0.05,
      -0.031,
      0,
      -1.749,
      -0.107,
      0,
      -0.054,
      2e-3,
      -0.011,
      0.087,
      -0.05,
      0.018,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0.032,
      0.041,
      1.505,
      1.214,
      0.157,
      -0.223,
      0.502,
      0.262,
      0.202,
      0.131,
      -0.379,
      -0.03,
      -0.493,
      -0.088,
      0,
      1.047,
      0.07,
      -0.074,
      0.036,
      -0.216,
      -5e-3,
      -0.125,
      -0.113,
      0.108,
      0.218,
      -0.38,
      0.101,
      -0.284,
      -0.163,
      0.492,
      3.255,
      -1.847,
      0.507,
      0.508,
      0.175,
      0,
      0.014,
      -0.072,
      0.014,
      -0.021,
      0.103,
      0,
      0,
      0.026,
      -0.021,
      -0.035,
      0,
      0,
      0,
      0.015,
      0.02,
      -0.091,
      -0.04,
      -0.011,
      -0.014,
      -0.032,
      -0.011,
      0.047,
      0.055,
      0.037,
      -0.027,
      -0.046,
      -5e-3,
      -0.036,
      -0.052,
      5e-3,
      0.101,
      1e-3,
      -0.046,
      -0.023,
      0.113,
      -0.01,
      0.039,
      0.323,
      0.041,
      0,
      0,
      0.174,
      0,
      -0.029,
      0,
      0,
      -1e-3,
      0,
      -0.163,
      0.267,
      0.046,
      -0.013,
      -0.278,
      0,
      0,
      0,
      0,
      0,
      0.012,
      -3e-3,
      -0.053,
      -8e-3,
      0,
      -1.94,
      -0.081,
      0,
      9e-3,
      0.023,
      -0.015,
      0.137,
      0.015,
      0.01,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      -0.046,
      0.258,
      1.728,
      1.677,
      0.179,
      -0.347,
      0.639,
      0.204,
      0.412,
      0.094,
      -0.662,
      0.152,
      -0.551,
      0.04,
      0,
      0.911,
      0.01,
      -0.074,
      0.033,
      -0.238,
      0.071,
      -0.098,
      -0.091,
      0.298,
      0.241,
      -0.43,
      0.09,
      -0.341,
      -0.202,
      0.548,
      2.993,
      -1.462,
      -0.034,
      0.613,
      0.047,
      0,
      -0.16,
      -0.032,
      0.042,
      -0.049,
      0.068,
      0,
      0,
      0.131,
      -0.045,
      -0.049,
      0,
      0,
      0,
      -4e-3,
      0.019,
      -0.059,
      -0.044,
      -1e-3,
      -7e-3,
      -4e-3,
      8e-3,
      -0.069,
      -0.022,
      8e-3,
      0.064,
      -0.054,
      -8e-3,
      -0.075,
      -0.105,
      0.061,
      -5e-3,
      0.04,
      0.059,
      0.036,
      0.104,
      -0.014,
      0.061,
      0.775,
      -0.227,
      0,
      0,
      -0.107,
      0,
      0.122,
      0,
      0,
      0.04,
      0,
      -0.1,
      0.308,
      0.038,
      -0.015,
      -0.178,
      0,
      0,
      0,
      0,
      0,
      -0.026,
      0.015,
      -0.076,
      -0.128,
      0,
      -1.435,
      -0.093,
      0,
      -0.053,
      0.048,
      -0.033,
      0.114,
      -0.139,
      0.013,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      -0.155,
      -0.864,
      1.449,
      0.483,
      0.266,
      -0.772,
      0.307,
      0.205,
      0.396,
      0.302,
      -1.338,
      0.275,
      -0.623,
      0.123,
      0,
      1.957,
      0.051,
      -0.057,
      0.044,
      -0.225,
      0.038,
      -0.104,
      -0.091,
      0.074,
      0.535,
      -0.438,
      0.085,
      -0.288,
      -0.213,
      0.412,
      2.822,
      -0.038,
      -0.037,
      0.589,
      0.091,
      0,
      2e-3,
      -0.199,
      -0.059,
      -0.039,
      -0.218,
      0,
      0,
      -0.038,
      -0.034,
      -0.052,
      0,
      0,
      0,
      -0.083,
      1e-3,
      -0.039,
      0.021,
      3e-3,
      -0.016,
      0.016,
      -5e-3,
      0.034,
      0.067,
      -0.015,
      0.058,
      8e-3,
      0.055,
      6e-3,
      0.062,
      -0.027,
      0.021,
      -0.078,
      -0.04,
      0.042,
      0.035,
      -0.06,
      -0.066,
      2.437,
      -3e-3,
      0,
      0,
      -0.111,
      0,
      0.14,
      0,
      0,
      0.049,
      0,
      0.49,
      0.171,
      0.088,
      5e-3,
      -0.329,
      0,
      0,
      0,
      0,
      0,
      0.01,
      0.071,
      -0.104,
      -0.142,
      0,
      -3.313,
      -0.093,
      0,
      0.014,
      -0.06,
      -0.038,
      0.033,
      -0.102,
      0.017,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      -0.254,
      -0.417,
      1.333,
      1.487,
      -0.075,
      -0.508,
      0.718,
      0.275,
      0.464,
      0.228,
      -0.46,
      0.402,
      -0.584,
      -0.18,
      0,
      2.092,
      0.023,
      -0.087,
      0.028,
      -0.229,
      0.014,
      -0.097,
      -0.08,
      0.244,
      0.332,
      -0.515,
      0.13,
      -0.338,
      -0.112,
      0.512,
      2.822,
      -0.91,
      1.951,
      0.441,
      0.641,
      0,
      -0.044,
      0.432,
      -0.031,
      -0.097,
      0.481,
      0,
      0,
      0.028,
      -6e-3,
      -0.01,
      0,
      0,
      0,
      6e-3,
      0.058,
      0,
      -0.021,
      0.01,
      -0.02,
      0.071,
      -0.026,
      -0.021,
      -0.063,
      0.045,
      8e-3,
      0.044,
      -0.013,
      -0.043,
      -6e-3,
      -9e-3,
      -0.087,
      -6e-3,
      9e-3,
      0.06,
      0.012,
      7e-3,
      -0.01,
      2.649,
      0.328,
      0,
      0,
      -0.167,
      0,
      0.025,
      0,
      0,
      0.038,
      0,
      -0.113,
      0.338,
      8e-3,
      0.015,
      -0.23,
      0,
      0,
      0,
      0,
      0,
      0.145,
      0.036,
      0.109,
      -0.309,
      0,
      -2.871,
      -0.146,
      0,
      -0.176,
      -0.079,
      -0.039,
      0.054,
      -0.031,
      0.034,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      -0.435,
      0.881,
      1.435,
      1.252,
      0.177,
      0.152,
      0.722,
      0.533,
      0.485,
      0.592,
      -0.353,
      0.202,
      -0.874,
      -0.322,
      -1.499,
      2.62,
      0.022,
      -0.078,
      0.054,
      -0.265,
      -0.061,
      -0.106,
      -0.109,
      0.266,
      -0.11,
      -0.459,
      0.149,
      -0.371,
      8e-3,
      0.654,
      2.374,
      -1.595,
      0.546,
      0.548,
      0.764,
      0,
      0.051,
      0,
      -0.077,
      -0.175,
      0,
      0,
      0,
      -0.06,
      -0.052,
      0.035,
      0,
      0,
      0,
      0.088,
      0.186,
      0.147,
      0.204,
      0.042,
      0.092,
      -1e-3,
      0.097,
      -0.074,
      -0.103,
      -0.137,
      -0.092,
      0.02,
      0.063,
      0.055,
      0.07,
      0.031,
      -0.179,
      -0.012,
      0.02,
      -0.069,
      -0.282,
      -6e-3,
      -0.128
    ],
    w3: [
      0,
      0,
      0,
      0,
      0.209,
      0.229,
      -0.087,
      0,
      -3e-3,
      0.075,
      0.051,
      0.01,
      4e-3,
      -0.017,
      -0.027,
      0.302,
      0.218,
      -0.176,
      -0.013,
      -0.116,
      -0.034,
      -0.077,
      -0.036,
      0,
      0,
      -0.104,
      0.021,
      8e-3,
      0.057,
      0.406,
      0.608,
      -0.058,
      0,
      -0.192,
      0.126,
      0.011,
      0.069,
      0.018,
      5e-3,
      -0.048,
      0,
      0.055,
      -0.013,
      0,
      0.143,
      0.026,
      0.04,
      0.02,
      0.018,
      0.019,
      -0.032,
      0.093,
      0,
      0.033,
      -1.108,
      0.135,
      0.876,
      0.206,
      -0.401,
      3e-3,
      0.106,
      0.474,
      0.069,
      -0.542,
      -0.108,
      -0.547,
      -0.027,
      0,
      -0.218,
      0.071,
      -0.091,
      0.039,
      -0.024,
      -0.051,
      -0.133,
      -0.017,
      0.084,
      -0.099,
      -0.213,
      0.066,
      -0.167,
      -0.146,
      -0.022,
      0.116,
      4.964,
      -5.793,
      0.361,
      -0.085,
      0,
      0,
      -0.201,
      0,
      0,
      -0.133,
      0,
      0.024,
      -0.027,
      0.248,
      0,
      5e-3,
      -0.252,
      -0.048,
      2e-3,
      -0.062,
      0.071,
      0.095,
      0.014,
      -0.059,
      0.021,
      0.053,
      0.016,
      -0.087,
      -0.036,
      0.02,
      0.069,
      -0.07,
      -0.046,
      -0.02,
      -0.064,
      0.035,
      0.012,
      0.03,
      -0.062,
      0.037,
      0.019,
      0.043,
      1.007,
      0.168,
      -0.117,
      0,
      -0.071,
      0,
      -0.02,
      -0.034,
      -0.036,
      -3e-3,
      -0.051,
      0.24,
      0.304,
      -0.059,
      -0.031,
      -0.093,
      -0.203,
      -0.092,
      0,
      0,
      0,
      0.051,
      0.052,
      -0.127,
      7e-3,
      0.013,
      0.306,
      -0.032,
      0,
      -0.225,
      0.014,
      -8e-3,
      0.132,
      2e-3,
      0.013,
      -0.085,
      0,
      0.03,
      -0.03,
      0,
      0.041,
      2e-3,
      0.048,
      0.01,
      0.014,
      -4e-3,
      2e-3,
      0.025,
      0,
      0.088,
      -1.574,
      0.18,
      0.386,
      0.19,
      -0.219,
      -0.2,
      0.145,
      0.217,
      0.087,
      -0.906,
      -0.093,
      -0.412,
      -0.026,
      0,
      0.913,
      0.011,
      -0.069,
      0.028,
      -0.049,
      8e-3,
      -0.187,
      -0.032,
      0.209,
      0.185,
      -0.323,
      0.054,
      -0.292,
      -0.142,
      0.39,
      -1.028,
      5.693,
      -5.354,
      0.589,
      0.148,
      0,
      -0.124,
      -0.034,
      -0.124,
      -0.049,
      0.034,
      5e-3,
      0.013,
      -0.159,
      -0.049,
      -0.049,
      0.049,
      -0.146,
      -0.017,
      -0.078,
      0.018,
      -6e-3,
      0.034,
      -0.04,
      -0.061,
      -0.039,
      0.027,
      8e-3,
      0.037,
      -0.013,
      5e-3,
      -0.066,
      -0.014,
      -0.016,
      -0.033,
      0.082,
      0.023,
      0.036,
      0.017,
      -0.014,
      0.107,
      -0.04,
      0.034,
      -0.043,
      0.25,
      -0.053,
      0,
      -0.071,
      0,
      0.06,
      -0.048,
      0.029,
      0.037,
      0,
      0.02,
      0.33,
      -0.116,
      -5e-3,
      -0.343,
      -0.049,
      -0.02,
      0,
      0,
      0,
      0.05,
      0.02,
      -0.058,
      -0.038,
      -0.152,
      0.305,
      -0.059,
      0,
      -0.102,
      0.083,
      -6e-3,
      0.123,
      0.09,
      0.012,
      -0.102,
      0,
      -0.031,
      0.01,
      0,
      2e-3,
      0.01,
      -1e-3,
      0.02,
      -0.036,
      -0.032,
      0.026,
      -0.074,
      0,
      -0.045,
      -1.928,
      -0.075,
      0.401,
      0.264,
      -0.285,
      -0.181,
      0.162,
      0.241,
      0.076,
      -0.358,
      0.077,
      -0.525,
      0.024,
      0,
      0.793,
      0.011,
      -0.059,
      0.022,
      -0.06,
      0.029,
      -0.163,
      -0.046,
      0.203,
      -0.072,
      -0.347,
      0.122,
      -0.26,
      -0.173,
      0.409,
      -0.935,
      -0.728,
      -0.062,
      0.621,
      0.048,
      0,
      -0.142,
      -0.171,
      1e-3,
      -3e-3,
      -0.136,
      0.023,
      0.01,
      0.032,
      -0.046,
      -0.065,
      3e-3,
      -0.059,
      -0.018,
      -1e-3,
      -3e-3,
      9e-3,
      -0.029,
      0.013,
      0.067,
      -8e-3,
      -0.06,
      -0.02,
      1e-3,
      9e-3,
      0.046,
      4e-3,
      0.019,
      -0.045,
      -0.074,
      0.056,
      -0.064,
      0.016,
      0.049,
      -0.033,
      0.016,
      0.032,
      0.015,
      0.741,
      0.227,
      -0.125,
      0,
      -0.078,
      0.04,
      0.066,
      -0.091,
      7e-3,
      0.019,
      0.031,
      -0.4,
      0.312,
      -0.089,
      -3e-3,
      -0.29,
      -0.081,
      -0.084,
      6e-3,
      0,
      0,
      0.066,
      6e-3,
      -0.081,
      -0.1,
      0.061,
      0.264,
      -0.06,
      0,
      -0.156,
      0.013,
      2e-3,
      0.102,
      -0.033,
      0.011,
      -0.097,
      0,
      -0.033,
      0,
      0,
      -0.066,
      -0.045,
      -0.021,
      -0.019,
      1e-3,
      -9e-3,
      7e-3,
      -0.051,
      0,
      0.042,
      -1.787,
      -0.447,
      0.558,
      0.198,
      -0.449,
      -0.25,
      0.187,
      0.098,
      -0.128,
      -0.288,
      -0.024,
      -0.367,
      0.058,
      0,
      0.704,
      0.013,
      -0.061,
      0.041,
      -0.093,
      -0.026,
      -0.174,
      -0.073,
      0.172,
      -0.046,
      -0.277,
      0.117,
      -0.278,
      -0.109,
      0.409,
      -1.53,
      4.1,
      -3.224,
      0.606,
      0.129,
      0,
      -0.053,
      0.091,
      0.025,
      -0.02,
      0.08,
      3e-3,
      0.044,
      0.019,
      -0.039,
      -0.1,
      -0.049,
      0.183,
      -0.146,
      0.045,
      -7e-3,
      -0.132,
      -0.067,
      -0.045,
      -0.021,
      0.061,
      -0.029,
      0.023,
      0.074,
      0.035,
      -0.036,
      0.048,
      -7e-3,
      0.041,
      0.084,
      -0.084,
      0.058,
      -0.014,
      -0.067,
      -0.025,
      0.066,
      -9e-3,
      -8e-3,
      0.236,
      -1e-3,
      -0.115,
      0,
      -0.05,
      -0.173,
      -0.068,
      -0.051,
      6e-3,
      0.029,
      0.094,
      0.146,
      0.233,
      -0.08,
      -5e-3,
      -0.434,
      -0.055,
      -0.205,
      0.015,
      0,
      0,
      -5e-3,
      -0.017,
      -0.088,
      -0.044,
      -0.203,
      -0.216,
      -0.04,
      0,
      -0.126,
      0.082,
      -6e-3,
      0.05,
      -0.157,
      9e-3,
      -0.098,
      0,
      -0.044,
      0.012,
      0,
      -0.023,
      0.03,
      -0.077,
      -5e-3,
      4e-3,
      0.019,
      -1e-3,
      0.025,
      0,
      0.113,
      -1.289,
      0.144,
      0.26,
      0.095,
      -0.594,
      -0.052,
      0.208,
      0.272,
      0.085,
      -0.382,
      -0.069,
      -0.576,
      -0.258,
      0,
      1.321,
      -0.028,
      -0.074,
      0.044,
      -0.084,
      0.019,
      -0.18,
      6e-3,
      0.242,
      0.155,
      -0.326,
      0.029,
      -0.304,
      -0.042,
      0.494,
      1.599,
      2.406,
      -1.51,
      0.628,
      0.43,
      0,
      -0.085,
      0.057,
      0.114,
      -0.069,
      0.031,
      1e-3,
      0.044,
      0.166,
      -0.046,
      -0.02,
      -0.043,
      0.183,
      -0.081,
      0.034,
      0.037,
      1e-3,
      -0.128,
      -2e-3,
      0.063,
      0.01,
      5e-3,
      -7e-3,
      -0.037,
      0.037,
      -0.019,
      -0.018,
      6e-3,
      -0.028,
      -4e-3,
      0.023,
      3e-3,
      -0.032,
      -0.056,
      0.083,
      -0.029,
      0.036,
      0.01,
      3.675,
      -0.087,
      -0.27,
      0,
      -0.037,
      0.269,
      -0.191,
      -0.078,
      -0.016,
      0.052,
      0.073,
      -0.312,
      0.042,
      0.185,
      9e-3,
      -0.393,
      -0.048,
      -0.163,
      -0.013,
      0,
      0,
      -0.071,
      2e-3,
      -0.066,
      -0.376,
      5e-3,
      -2.267,
      -0.089,
      0,
      -0.355,
      -0.062,
      -0.043,
      -0.018,
      -0.152,
      0.015,
      -0.03,
      0,
      -0.028,
      -0.015,
      0,
      0.012,
      -0.027,
      7e-3,
      -0.026,
      -3e-3,
      8e-3,
      -1e-3,
      -0.018,
      0,
      0.196,
      -2.509,
      -0.56,
      0.408,
      0.036,
      0.3,
      -0.226,
      0.277,
      -0.042,
      0.217,
      0.255,
      -1e-3,
      -0.351,
      0.279,
      -1.017,
      0.534,
      0.01,
      -0.079,
      0.05,
      -0.108,
      -0.011,
      -0.191,
      -0.053,
      0.024,
      -3e-3,
      -0.337,
      0.102,
      -0.238,
      -0.135,
      0.456,
      -6.762,
      4.97,
      -0.718,
      0.369,
      0.672,
      0,
      -0.161,
      0,
      -0.065,
      -0.106,
      0,
      0.078,
      0,
      -0.015,
      -0.062,
      0.036,
      0.029,
      0.183,
      -0.037,
      -2e-3,
      0.039,
      0.042,
      0.06,
      0.058,
      0.017,
      -0.042,
      6e-3,
      -0.018,
      0.016,
      -0.032,
      -0.013,
      -0.027,
      0.078,
      0.092,
      0.051,
      -0.014,
      -0.043,
      -0.014,
      0.031,
      0.044,
      -0.181,
      -0.039,
      -0.08,
      0.248,
      0.256,
      0,
      0,
      -0.011,
      0,
      0.039,
      0,
      0,
      -0.013,
      0,
      0.353,
      0.221,
      -0.193,
      -0.015,
      -0.12,
      0,
      0,
      0,
      0,
      0,
      -0.156,
      0.036,
      6e-3,
      0.077,
      0,
      0.716,
      -0.06,
      0,
      -0.201,
      0.129,
      0.013,
      0.071,
      0.031,
      8e-3,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0.044,
      -1.08,
      0.112,
      0.837,
      0.193,
      -0.388,
      5e-3,
      0.111,
      0.444,
      0.134,
      -0.52,
      -0.127,
      -0.554,
      -0.042,
      0,
      -0.242,
      0.083,
      -0.093,
      0.032,
      -0.084,
      -0.05,
      -0.135,
      -0.023,
      0.11,
      -0.089,
      -0.24,
      0.074,
      -0.201,
      -0.169,
      4e-3,
      0.233,
      4.461,
      -5.569,
      0.339,
      -0.011,
      0,
      0,
      -0.176,
      0,
      0,
      -0.107,
      0,
      0,
      -0.042,
      0.237,
      0,
      0,
      0,
      0,
      -2e-3,
      -0.05,
      0.102,
      0.102,
      0.025,
      -0.086,
      0.02,
      0.017,
      0.012,
      -0.082,
      -0.029,
      0.017,
      0.042,
      -0.036,
      -0.031,
      -0.024,
      -0.085,
      0.056,
      0.017,
      0.024,
      -0.064,
      0.031,
      0.019,
      0.028,
      0.99,
      0.207,
      0,
      0,
      -0.058,
      0,
      2e-3,
      0,
      0,
      -2e-3,
      0,
      0.454,
      0.335,
      -0.052,
      -0.029,
      -0.111,
      0,
      0,
      0,
      0,
      0,
      0.031,
      0.061,
      -0.13,
      3e-3,
      0,
      0.452,
      -0.04,
      0,
      -0.22,
      0.017,
      -0.014,
      0.149,
      0.017,
      0.013,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0.092,
      -1.627,
      0.148,
      0.315,
      0.209,
      -0.254,
      -0.226,
      0.169,
      0.217,
      0.076,
      -0.859,
      -0.115,
      -0.414,
      -0.056,
      0,
      1.031,
      0.014,
      -0.079,
      0.036,
      -0.129,
      0.011,
      -0.187,
      -0.034,
      0.231,
      0.187,
      -0.371,
      0.057,
      -0.312,
      -0.181,
      0.406,
      -0.72,
      5.631,
      -5.814,
      0.597,
      0.139,
      0,
      -0.133,
      0.018,
      -0.133,
      -0.049,
      0.092,
      0,
      0,
      -0.108,
      -0.049,
      -0.054,
      0,
      0,
      0,
      -0.076,
      0.012,
      0.013,
      0.038,
      -0.039,
      -0.081,
      -0.047,
      0.018,
      6e-3,
      0.046,
      -4e-3,
      0.016,
      -0.089,
      -0.018,
      -0.018,
      -0.047,
      0.076,
      0.033,
      0.035,
      0.033,
      -2e-3,
      0.111,
      -0.031,
      0.03,
      0.012,
      0.206,
      0,
      0,
      -0.081,
      0,
      0.038,
      0,
      0,
      0.039,
      0,
      0.068,
      0.362,
      -0.151,
      -9e-3,
      -0.377,
      0,
      0,
      0,
      0,
      0,
      0.053,
      0.017,
      -0.08,
      -0.029,
      0,
      0.236,
      -0.072,
      0,
      -0.09,
      0.078,
      -5e-3,
      0.125,
      0.075,
      0.011,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      -0.046,
      -1.792,
      -0.263,
      0.406,
      0.209,
      -0.299,
      -0.198,
      0.17,
      0.28,
      0.054,
      -0.255,
      0.096,
      -0.547,
      -0.1,
      0,
      0.807,
      0.021,
      -0.064,
      0.022,
      -0.147,
      0.038,
      -0.161,
      -0.05,
      0.181,
      -0.07,
      -0.423,
      0.124,
      -0.257,
      -0.201,
      0.432,
      -1.029,
      -0.458,
      -0.228,
      0.622,
      0.071,
      0,
      -0.144,
      0.065,
      -0.043,
      -6e-3,
      0.104,
      0,
      0,
      0.028,
      -0.041,
      -0.073,
      0,
      0,
      0,
      5e-3,
      0.01,
      -0.023,
      -0.029,
      0.014,
      0.065,
      -5e-3,
      -0.048,
      -0.019,
      0,
      0.026,
      0.047,
      0.016,
      0.029,
      -0.045,
      -0.067,
      0.041,
      -0.053,
      0.01,
      0.062,
      -0.032,
      -3e-3,
      3e-3,
      4e-3,
      1.158,
      0.249,
      0,
      0,
      -0.114,
      0,
      0.079,
      0,
      0,
      0.019,
      0,
      -0.401,
      0.335,
      -0.13,
      -4e-3,
      -0.3,
      0,
      0,
      0,
      0,
      0,
      0.049,
      -2e-3,
      -0.052,
      -0.124,
      0,
      -0.509,
      -0.075,
      0,
      -0.191,
      0.031,
      0,
      0.096,
      -0.037,
      0.011,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      -0.062,
      -1.635,
      -0.448,
      0.438,
      0.137,
      -0.726,
      -0.224,
      0.208,
      0.126,
      -0.026,
      -0.284,
      0.164,
      -0.426,
      0.108,
      0,
      0.952,
      0.032,
      -0.079,
      0.041,
      -0.187,
      -0.038,
      -0.164,
      -0.084,
      0.24,
      -0.096,
      -0.371,
      0.134,
      -0.32,
      -0.103,
      0.474,
      -2.289,
      4.729,
      -2.707,
      0.545,
      0.141,
      0,
      -0.044,
      0.117,
      -0.08,
      -0.025,
      0.11,
      0,
      0,
      -4e-3,
      -0.037,
      -0.086,
      0,
      0,
      0,
      0.064,
      -4e-3,
      -0.097,
      -0.066,
      -0.027,
      0,
      0.035,
      -0.036,
      0.018,
      0.061,
      0.038,
      -0.029,
      0.04,
      -0.013,
      0.027,
      0.076,
      -0.059,
      0.036,
      -9e-3,
      -0.086,
      -0.034,
      0.057,
      -5e-3,
      2e-3,
      1.389,
      -0.032,
      0,
      0,
      -0.056,
      0,
      0.03,
      0,
      0,
      0.032,
      0,
      0.236,
      0.149,
      0,
      -3e-3,
      -0.416,
      0,
      0,
      0,
      0,
      0,
      -0.012,
      0.016,
      -0.09,
      -0.172,
      0,
      -1.362,
      -0.066,
      0,
      -0.183,
      0.055,
      -6e-3,
      0.019,
      -0.105,
      0.015,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      -3e-3,
      -1.162,
      0.25,
      0.505,
      -0.041,
      -0.671,
      0.206,
      0.288,
      0.296,
      0.149,
      -7e-3,
      0.078,
      -0.63,
      0.076,
      0,
      1.211,
      -0.025,
      -0.082,
      0.047,
      -0.193,
      0.023,
      -0.179,
      -2e-3,
      0.263,
      0.276,
      -0.381,
      0.041,
      -0.312,
      -0.125,
      0.514,
      1.795,
      1.712,
      -0.408,
      0.522,
      0.599,
      0,
      -0.072,
      0.078,
      8e-3,
      -0.07,
      0.036,
      0,
      0,
      0.128,
      -0.05,
      -0.035,
      0,
      0,
      0,
      0.026,
      0.02,
      -7e-3,
      -0.145,
      -0.01,
      0.056,
      5e-3,
      0.02,
      -1e-3,
      -9e-3,
      0.012,
      -0.027,
      0.011,
      -0.018,
      -9e-3,
      3e-3,
      0.013,
      0.014,
      -0.031,
      -0.047,
      0.084,
      -0.017,
      0.025,
      0.015,
      3.42,
      -0.079,
      0,
      0,
      -0.098,
      0,
      -0.405,
      0,
      0,
      0.067,
      0,
      -0.048,
      0.026,
      0.175,
      3e-3,
      -0.383,
      0,
      0,
      0,
      0,
      0,
      0.021,
      -0.031,
      -0.056,
      -0.347,
      0,
      -2.124,
      -0.068,
      0,
      -0.335,
      -0.061,
      -0.03,
      -0.032,
      -0.18,
      0.016,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      -0.099,
      -2.128,
      -0.352,
      0.636,
      0.021,
      0.109,
      -0.071,
      0.339,
      0.093,
      0.28,
      -0.05,
      0.123,
      -0.411,
      0.143,
      -1.206,
      1.048,
      0.017,
      -0.068,
      0.049,
      -0.194,
      -0.033,
      -0.19,
      -0.059,
      0.044,
      -0.095,
      -0.381,
      0.102,
      -0.279,
      -0.138,
      0.469,
      -8.398,
      4.516,
      -0.352,
      0.45,
      0.631,
      0,
      -0.048,
      0,
      -0.103,
      -0.116,
      0,
      0,
      0,
      3e-3,
      -0.058,
      0.025,
      0,
      0,
      0,
      -0.015,
      0.031,
      -0.01,
      0.065,
      0.034,
      0.057,
      -5e-3,
      0.032,
      -0.014,
      -0.013,
      -0.043,
      -0.021,
      -0.013,
      0.063,
      0.077,
      0.063,
      0.011,
      -0.07,
      -0.019,
      0.017,
      0.04,
      -0.166,
      -0.012,
      -0.072
    ]
  };
  (function() {
    var t = globalThis.L2_INIT_WEIGHTS;
    if (Array.isArray(t)) {
      t.length = 0;
      for (var i = 0; i < L2_WEIGHTS.length; i++) t.push(L2_WEIGHTS[i]);
    } else {
      globalThis.L2_INIT_WEIGHTS = L2_WEIGHTS;
    }
    globalThis.ORDER_MODEL = ORDER_MODEL;
  })();
  var WORKER_PREDICT_MAX_FAILS = 3;
  var _workerPredictFails = 0;
  var _workerPredictOff = false;
  function predictRaceAsync(sid, raceNum) {
    var w = _workerPredictOff ? null : _getAppWorker();
    if (!w) {
      return Promise.resolve(predictRace(sid, raceNum));
    }
    var reqId = ++_appWorkerReqId;
    return new Promise(function(resolve, reject) {
      var _settled = false;
      var _fallback = function(why) {
        if (_settled) return;
        _settled = true;
        _appWorkerCallbacks.delete(reqId);
        if (!_workerPredictOff && (why === "timeout" || ++_workerPredictFails >= WORKER_PREDICT_MAX_FAILS)) {
          _workerPredictOff = true;
          console.warn("[worker] predict \u3092\u7121\u52B9\u5316\u3057\u307E\u3057\u305F (\u4EE5\u5F8C main thread \u3067\u8A08\u7B97):", why);
        }
        console.warn("[worker] falling back to main thread:", why);
        try {
          resolve(predictRace(sid, raceNum));
        } catch (e) {
          reject(e);
        }
      };
      var _to = setTimeout(function() {
        _fallback("timeout");
      }, 8e3);
      _appWorkerCallbacks.set(reqId, function(msg) {
        clearTimeout(_to);
        if (_settled) return;
        if (msg.type === "predict_done") {
          if (!msg.result) {
            _fallback("worker returned null result");
            return;
          }
          _settled = true;
          _workerPredictFails = 0;
          resolve(msg.result);
        } else if (msg.type === "error") {
          console.warn("[PG-4] worker predict error:", msg.error, msg.stack);
          _fallback("worker error: " + msg.error);
        } else {
          _fallback("unexpected worker message: " + JSON.stringify(msg).slice(0, 120));
        }
      });
      w.postMessage({
        type: "predict",
        reqId,
        input: {
          sid,
          raceNum
          // state を毎回送るのは重いので省略、init/sync_state で同期済み前提
        }
      });
    });
  }
  function predictRace(sid, raceNum) {
    if (!programData) return null;
    var stadiumProg = programData[String(sid)];
    if (!stadiumProg) return null;
    var race = stadiumProg[String(raceNum)];
    if (!race || !race.boats) return null;
    var preview = null, weather = null;
    if (previewData && previewData[String(sid)] && previewData[String(sid)][String(raceNum)]) {
      preview = previewData[String(sid)][String(raceNum)];
      weather = preview.weather || preview;
    }
    var boats = race.boats;
    if (!Array.isArray(boats)) return null;
    var absentList = absentBoatList(raceAbsentBoats(race, preview));
    var frames = null;
    if (absentList.length) {
      var _absent = {};
      absentList.forEach(function(n) {
        _absent[n] = true;
      });
      boats = raceRunners(boats, _absent);
      preview = previewWithoutBoats(preview, _absent);
      frames = raceFrames(boats);
    }
    if (boats.length < 2) return null;
    var predictedEntries = null;
    if (!preview || !preview.boats || Object.keys(preview.boats).every(function(k) {
      return preview.boats[k].racer_course_number == null;
    })) {
      predictedEntries = predictEntryCourses(boats, sid);
    }
    var l1scores = [];
    boats.forEach(function(b) {
      var pv = preview && preview.boats ? preview.boats[String(b.racer_boat_number)] : null;
      var s = scoreBoatV2(b, pv, weather, boats, preview, sid, predictedEntries, raceNum);
      l1scores.push(s);
    });
    var l1probs = l1ProbsFromScores(l1scores);
    var _stRk = preview && preview.boats ? previewRanks(preview.boats, exhibitionStOf) : null;
    var stRanks = _stRk ? _stRk.rank : {};
    var l2x = {
      allBoats: boats,
      previewBoats: preview && preview.boats ? preview.boats : null,
      frames,
      raceDate: race.race_date
    };
    var features6 = boats.map(function(b) {
      var pv = preview && preview.boats ? preview.boats[String(b.racer_boat_number)] : null;
      var l1s = l1scores.find(function(s) {
        return s.boat === b.racer_boat_number;
      });
      var _stR = stRanks[b.racer_boat_number];
      if (frames) pv = previewBoatWithFrame(pv, b.racer_boat_number, frames[b.racer_boat_number]);
      return getL2Features(b, pv, weather, l1s ? l1s.etRank : 5, _stR != null ? _stR : 5, sid, l2x);
    });
    var l2probs = l2Predict(features6);
    if (typeof _blendGBDTPrediction === "function" && typeof TUNING !== "undefined" && TUNING.PREDICTION && TUNING.PREDICTION.ENABLE_GBDT) {
      try {
        var l2logits = l2probs.map(function(p) {
          var clipped = Math.min(0.9999, Math.max(1e-4, p));
          return Math.log(clipped / (1 - clipped));
        });
        var blended = _blendGBDTPrediction(l2logits, features6, TUNING.PREDICTION.GBDT_BLEND_WEIGHT);
        if (Array.isArray(blended) && blended.length === l2probs.length) {
          var maxL = -Infinity;
          for (var bi = 0; bi < blended.length; bi++) if (blended[bi] > maxL) maxL = blended[bi];
          var sumE = 0;
          var expL = blended.map(function(l) {
            var e = Math.exp(l - maxL);
            sumE += e;
            return e;
          });
          if (sumE > 0)
            l2probs = expL.map(function(e) {
              return e / sumE;
            });
        }
      } catch (_e) {
      }
    }
    var formOk = !!(l2x._l2race && l2x._l2race.ok);
    var formMode = l2x._l2race ? l2x._l2race.mode : 0;
    var mixed = formOk ? blendL1L2(l1probs, l2probs) : l1probs.slice();
    var placeSc = formOk ? placeScores(features6) : null;
    var finalProbs = boats.map(function(b) {
      var l1s = l1scores.find(function(s) {
        return s.boat === b.racer_boat_number;
      });
      var bIdx = boats.indexOf(b);
      return {
        boat: b.racer_boat_number,
        prob: mixed[bIdx],
        s2: placeSc ? placeSc.s2[bIdx] : null,
        s3: placeSc ? placeSc.s3[bIdx] : null,
        fm: formMode,
        // 特徴量の組: 0 = 展示あり・1 = 朝（2 着・3 着の表を選ぶ）
        fc: Math.round((features6[bIdx][3] || 0) * 6) || null,
        // 特徴量のコース（展示ありは展示の進入、朝は枠）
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
        classNum: l1s.classNum
      };
    });
    finalProbs.forEach(function(p) {
      p.probRaw = p.prob;
    });
    finalProbs.forEach(function(p) {
      p.prob = typeof _applyCalibration === "function" ? _applyCalibration(p.prob, sid) : _applyPlattCalibration(p.prob, sid);
    });
    _renormalizeProbs(finalProbs);
    finalProbs.sort(function(a, b) {
      return b.prob - a.prob;
    });
    var marks = finalProbs.map(function(p, i) {
      p.mark = i === 0 ? "\u25CE" : i === 1 ? "\u25CB" : i === 2 ? "\u25B2" : i === 3 ? "\u25B3" : "\xD7";
      return p;
    });
    var topProb = marks[0].prob;
    var top2Prob = marks[0].prob + marks[1].prob;
    var raceType, typeLabel, typeCls;
    var wh = weather ? weather.wave_height || weather.race_wave || 0 : 0;
    var ws2 = weather ? weather.wind_speed || weather.race_wind || 0 : 0;
    var windAna = ws2 >= TUNING.RACE_TYPE.ANA_WIND_SPEED_MS;
    var RT = TUNING.RACE_TYPE;
    if (topProb > RT.HONMEI_TOP1_MIN && top2Prob > RT.HONMEI_TOP2_MIN) {
      raceType = "honmei";
      typeLabel = "\u672C\u547D";
      typeCls = "type-honmei";
    } else if (topProb < RT.ANA_TOP1_MAX || wh >= RT.ANA_WAVE_HEIGHT_CM || windAna) {
      raceType = "ana";
      typeLabel = "\u7A74";
      typeCls = "type-ana";
    } else {
      raceType = "middle";
      typeLabel = "\u6DF7\u6226";
      typeCls = "type-middle";
    }
    var betCount3 = _parseBetCount(settings.betCount3, 10);
    var betCount2 = _parseBetCount(settings.betCount2, 5);
    var method = settings.betMethod || "auto";
    var evMode = settings.evMode === true || settings.evMode === "true";
    var kpiMode = settings.kpiMode || "balanced";
    var TYPE_EVMIN = {
      roi: { honmei: 1.2, middle: 1.25, ana: 1.35 },
      balanced: { honmei: 1.1, middle: 1.15, ana: 1.25 },
      hit: { honmei: 1, middle: 1.05, ana: 1.1 }
    };
    var TYPE_MAXBETS = {
      roi: { honmei: 4, middle: 5, ana: 3 },
      balanced: { honmei: 6, middle: 8, ana: 5 },
      hit: { honmei: 10, middle: 12, ana: 8 }
    };
    var userEvMin = parseFloat(settings.evMin);
    var defEvMin = userEvMin || 1.15;
    var modeEvMin = kpiMode !== "off" && TYPE_EVMIN[kpiMode] ? TYPE_EVMIN[kpiMode][raceType] : null;
    var modeMaxBets = kpiMode !== "off" && TYPE_MAXBETS[kpiMode] ? TYPE_MAXBETS[kpiMode][raceType] : null;
    var evOpt = {
      evMin: modeEvMin != null ? Math.max(modeEvMin, Number.isFinite(userEvMin) ? userEvMin : 0) : defEvMin,
      maxBets: modeMaxBets != null ? Math.min(modeMaxBets, betCount3) : betCount3,
      // S-04: 既定は quarter-Kelly (TUNING.KELLY.DEFAULT_FRAC=0.25)。確率推定に
      //   誤差がある前提では full/half より現実的。
      // 2026-11-20: 「0（均等配分）」が `|| 既定` で 0.25 に化けていたため、有限値ならそのまま使う。
      kellyFrac: Number.isFinite(parseFloat(settings.kellyFrac)) ? parseFloat(settings.kellyFrac) : typeof TUNING !== "undefined" && TUNING.KELLY && TUNING.KELLY.DEFAULT_FRAC != null ? TUNING.KELLY.DEFAULT_FRAC : 0.25,
      bankroll: parseInt(settings.bankroll) || 1e4
    };
    var raceOddsForEV = null;
    if (oddsData && oddsData.odds) {
      var found = oddsData.odds.find(function(o) {
        return o.stadium === parseInt(sid) && o.race === parseInt(raceNum);
      });
      if (found) raceOddsForEV = found;
    }
    var oddsAge = _raceOddsAgeMin(raceOddsForEV);
    var oddsFreshForEV = oddsAge != null && oddsAge <= ODDS_STALE_EV_MIN;
    method = resolveBetMethod(method, !!(evMode && raceOddsForEV && raceOddsForEV.trifecta && oddsFreshForEV));
    var grade = race.race_grade_number || 0;
    var scenarioRes = predictWithScenarios(boats, preview, weather, sid, grade);
    var bets = generateBetsV2(marks, method, betCount3, betCount2, raceOddsForEV, evOpt);
    bets.marks = marks;
    bets.evApplied = method === "ev";
    bets.oddsAgeMin = oddsAge;
    bets.evSkippedStale = evMode && !!(raceOddsForEV && raceOddsForEV.trifecta) && !oddsFreshForEV;
    bets.scenarios = scenarioRes.scenarios;
    bets.scenarioDist = scenarioRes.dist;
    bets.grade = grade;
    if (raceOddsForEV && raceOddsForEV.win) {
      var aiByBoat = [];
      for (var bi = 1; bi <= 6; bi++) {
        var fp = finalProbs.find(function(p) {
          return p.boat === bi;
        });
        aiByBoat.push(fp ? fp.prob : 0);
      }
      bets.divergence = calcOddsDivergence(aiByBoat, raceOddsForEV.win, absentList);
    }
    if (absentList.length) bets.absent = absentList;
    bets.raceType = raceType;
    bets.typeLabel = typeLabel;
    bets.typeCls = typeCls;
    bets.weather = weather;
    bets.method = method;
    bets.l2base = features6.map(function(f) {
      return l2BaseOf(f);
    });
    bets.formOk = formOk;
    var conf = Math.round(topProb * 100);
    bets.confidence = conf;
    var _baseline = typeof COURSE_WIN_RATE !== "undefined" && COURSE_WIN_RATE[marks[0].course] ? COURSE_WIN_RATE[marks[0].course] : 0.16;
    var _lift = _baseline > 0 ? topProb / _baseline : 1;
    bets.confLift = Math.round(_lift * 100) / 100;
    bets.confStars = _lift >= 1.35 ? 5 : _lift >= 1.2 ? 4 : _lift >= 1.08 ? 3 : _lift >= 0.95 ? 2 : 1;
    bets.ana = function() {
      var anaTopN = Math.min(6, _parseBetCount(settings.betCountAna, 3));
      if (anaTopN === 0) return [];
      var excludeCombos = (bets.trifecta || []).map(function(t) {
        return t.combo;
      });
      if (raceOddsForEV && raceOddsForEV.trifecta && Object.keys(raceOddsForEV.trifecta).length > 0) {
        var anaRes = _pickAnaCandidates(marks, raceOddsForEV.trifecta, {
          minOdds: 30,
          minEV: 1,
          minOddsLoose: 15,
          topN: anaTopN,
          excludeCombos
        });
        return anaRes.primary.map(function(p) {
          return p.combo;
        });
      }
      if (marks && marks.length >= 3) {
        var dist = buildTrifectaProbDist(marks);
        var top1Boat = marks[0].boat;
        var excludeSet = {};
        excludeCombos.forEach(function(c) {
          if (c) excludeSet[String(c)] = true;
        });
        var cands = [];
        for (var k in dist) {
          if (!Object.prototype.hasOwnProperty.call(dist, k)) continue;
          if (k.split("-")[0] === String(top1Boat)) continue;
          if (excludeSet[k]) continue;
          cands.push({ combo: k, prob: dist[k] });
        }
        cands.sort(function(a, b) {
          return b.prob - a.prob;
        });
        return cands.slice(0, anaTopN).map(function(c) {
          return c.combo;
        });
      }
      return [];
    }();
    return bets;
  }
  var ODDS_STALE_EV_MIN = 10;
  function _raceOddsAgeMin(raceOdds, now) {
    var t = 0;
    if (raceOdds && Number.isFinite(raceOdds._live_at)) t = raceOdds._live_at;
    if (typeof oddsData !== "undefined" && oddsData && oddsData.updated_at) {
      var b = Date.parse(oddsData.updated_at);
      if (Number.isFinite(b) && b > t) t = b;
    }
    if (!t) return null;
    return Math.max(0, Math.round(((now || Date.now()) - t) / 6e4));
  }
  globalThis._raceOddsAgeMin = _raceOddsAgeMin;
  globalThis.ODDS_STALE_EV_MIN = ODDS_STALE_EV_MIN;
  globalThis.predictRace = predictRace;

  const FEATURE_VERSION = 5;
  const L2_HEAD = 4;
  function _windCourse(ctx) {
    if (!ctx.weather) return 0;
    const ws = ctx.weather.wind_speed || ctx.weather.race_wind || 0;
    const wd = ctx.weather.wind_direction || ctx.weather.race_wind_direction_number || 0;
    const isHead = wd >= 11 && wd <= 15;
    if (isHead && ctx.course === 1) return -ws / 10;
    if (isHead && ctx.course >= 4) return ws / 20;
    return 0;
  }
  function _etComp(ctx) {
    if (ctx.etRank <= 1 && ctx.st > 0 && ctx.st <= 0.1) return 1;
    if (ctx.etRank >= 4 && ctx.st >= 0.15) return -1;
    return 0;
  }
  function _formScore(ctx) {
    return ctx.form ? ctx.form.score / 10 : 0;
  }
  function _tiltAlign(ctx) {
    const c = ctx.course, t = ctx.tilt;
    if (c <= 2 && t <= -0.5) return 1;
    if (c >= 4 && t >= 0.5) return 1;
    if (c <= 2 && t >= 0.5 || c >= 4 && t <= -0.5) return -1;
    return 0;
  }
  function _waveCourse(ctx) {
    if (!ctx.weather) return 0;
    const wh = ctx.weather.wave_height || ctx.weather.race_wave || 0;
    if (ctx.course === 1) return -wh / 10;
    if (ctx.course >= 4) return wh / 20;
    return 0;
  }
  const TIDE_PHASE_COURSE_BIAS = Object.freeze({
    high: [0, 0.1, 0.05, 0, -0.05, -0.1, -0.1],
    low: [0, -0.1, -0.05, 0, 0.05, 0.1, 0.1],
    rising: [0, 0.05, 0, 0, 0, -0.05, -0.05],
    falling: [0, -0.05, 0, 0, 0, 0.05, 0.05]
  });
  function _tidePhaseCourse(ctx) {
    const extras = ctx.extras;
    if (!extras) return 0;
    const helpers = ctx.helpers || {};
    const classify = helpers.classifyTidePhase || globalThis.classifyTidePhase;
    const tideData2 = helpers.tideData || globalThis.tideData;
    if (typeof classify !== "function" || !tideData2 || !tideData2.stadiums) return 0;
    const entry = tideData2.stadiums[String(ctx.sid)];
    if (!entry || entry.type !== "saltwater") return 0;
    const hour = extras.raceHour;
    if (hour == null) return 0;
    const phase = classify(entry, hour);
    if (!phase) return 0;
    const row = TIDE_PHASE_COURSE_BIAS[phase];
    return row && row[ctx.course] || 0;
  }
  function _pairwiseH2H(ctx) {
    const extras = ctx.extras;
    if (!extras || !Array.isArray(extras.allBoats)) return 0;
    const helpers = ctx.helpers || {};
    const pwScore = helpers.pairwiseScore || globalThis.pairwiseScore;
    if (typeof pwScore !== "function") return 0;
    const oppRids = [];
    for (let i = 0; i < extras.allBoats.length; i++) {
      const ob = extras.allBoats[i];
      const orid = ob && ob.racer_number;
      if (orid && orid !== ctx.rid) oppRids.push(orid);
    }
    if (oppRids.length === 0) return 0;
    const r = pwScore(ctx.rid, ctx.sid, oppRids);
    return r && Number.isFinite(r.score) ? r.score / 2 : 0;
  }
  function _classFieldSpread(ctx) {
    const extras = ctx.extras;
    if (!extras || !Array.isArray(extras.allBoats) || extras.allBoats.length < 2) return 0;
    const classes = [];
    for (let i = 0; i < extras.allBoats.length; i++) {
      const cn = extras.allBoats[i] && extras.allBoats[i].racer_class_number;
      if (cn != null) classes.push(cn);
    }
    if (classes.length < 2) return 0;
    let sum = 0;
    for (let i = 0; i < classes.length; i++) sum += classes[i];
    const mean = sum / classes.length;
    let varSum = 0;
    for (let i = 0; i < classes.length; i++) varSum += (classes[i] - mean) ** 2;
    return Math.sqrt(varSum / classes.length) / 2;
  }
  function _motorFieldRank(ctx) {
    const extras = ctx.extras;
    if (!extras || !Array.isArray(extras.allBoats) || extras.allBoats.length < 2) return 0.5;
    const myMotor = ctx.pf(ctx.boat.racer_assigned_motor_top_2_percent);
    if (!Number.isFinite(myMotor) || myMotor === 0) return 0.5;
    let rank = 1;
    for (let i = 0; i < extras.allBoats.length; i++) {
      const om = ctx.pf(extras.allBoats[i].racer_assigned_motor_top_2_percent);
      if (Number.isFinite(om) && om > myMotor) rank++;
    }
    return rank / 6;
  }
  function _recentWinRate(ctx) {
    const helpers = ctx.helpers || {};
    const racerDB2 = helpers.racerDB || globalThis.racerDB;
    if (!racerDB2 || !racerDB2[ctx.rid]) return 0;
    const recent = racerDB2[ctx.rid].recentResults;
    if (!Array.isArray(recent) || recent.length < 5) return 0;
    const slice = recent.slice(-10);
    let wins = 0;
    for (let i = 0; i < slice.length; i++) {
      if (slice[i] === 1) wins++;
    }
    return wins / slice.length;
  }
  const AVG_ST_CENTER = 0.17;
  function _avgStAdv(ctx) {
    const st = ctx.pf(ctx.boat.racer_average_start_timing);
    if (!(st > 0)) return 0;
    return Math.max(-1, Math.min(1, (AVG_ST_CENTER - st) * 10));
  }
  function _windTable(ctx) {
    if (!ctx.weather) return 0;
    const helpers = ctx.helpers || {};
    const ratio = helpers.windLogRatio || globalThis.windLogRatio;
    if (typeof ratio !== "function") return 0;
    const ws = ctx.weather.wind_speed || ctx.weather.race_wind || 0;
    const wd = ctx.weather.wind_direction || ctx.weather.race_wind_direction_number || 0;
    return ratio(ctx.sid, ws, wd, ctx.course);
  }
  const ST_CENTER = 0.17;
  const _stc = (st) => st > 0 || st === 0 ? (ST_CENTER - st) * 10 : 0;
  const _nz = (v) => Number.isFinite(v) ? v : 0;
  const _me = (ctx) => ctx.me || {};
  const _rv = (ctx) => _me(ctx).rv || {};
  const _mv = (ctx) => _me(ctx).mv || null;
  const _full = (ctx) => _me(ctx).mode === 0;
  function _windComp(ctx, sin) {
    const w = ctx.weather;
    if (!w) return 0;
    const ws = w.wind_speed || w.race_wind || 0;
    const wd = w.wind_direction || w.race_wind_direction_number || 0;
    if (!(wd >= 1 && wd <= 16)) return 0;
    const ang = (wd - 5) * Math.PI / 8;
    return (sin ? Math.sin(ang) : Math.cos(ang)) * ws / 5;
  }
  const _wx = (ctx, k1, k2) => ctx.weather ? +ctx.weather[k1] || +ctx.weather[k2] || 0 : 0;
  const _wxHave = (ctx) => {
    const w = ctx.weather;
    return !!w && !!(w.temperature || w.water_temperature || w.wind_speed || w.wave_height || w.wind_direction || w.race_wind || w.race_temperature);
  };
  const _nbSt = (ctx, who) => {
    const o = _me(ctx)[who];
    const a = o && o.rv ? o.rv.lSt : NaN, b = _rv(ctx).lSt;
    return Number.isFinite(a) && Number.isFinite(b) ? (a - b) * 10 : 0;
  };
  const _nbExSt = (ctx, who) => {
    const o = _me(ctx)[who];
    const a = o ? o.exSt : NaN, b = _me(ctx).exSt;
    return _full(ctx) && Number.isFinite(a) && Number.isFinite(b) ? Math.max(-2, Math.min(2, (a - b) * 5)) : 0;
  };
  const FORM_FEATURES = [
    { name: "one", fn: () => 1 },
    // 番組表（v3 までに無かった分）
    { name: "fCount", fn: (ctx) => Math.min(3, ctx.pf(ctx.boat.racer_flying_count)) },
    { name: "lCount", fn: (ctx) => Math.min(2, ctx.pf(ctx.boat.racer_late_count)) },
    { name: "natTop2", fn: (ctx) => (ctx.pf(ctx.boat.racer_national_top_2_percent) - 30) / 20 },
    { name: "natTop3", fn: (ctx) => (ctx.pf(ctx.boat.racer_national_top_3_percent) - 45) / 20 },
    {
      name: "localTop3",
      fn: (ctx) => ctx.pf(ctx.boat.racer_local_top_3_percent) > 0 ? (ctx.pf(ctx.boat.racer_local_top_3_percent) - 45) / 20 : 0
    },
    {
      name: "localNone",
      fn: (ctx) => ctx.pf(ctx.boat.racer_local_top_1_percent) > 0 || ctx.pf(ctx.boat.racer_local_top_2_percent) > 0 ? 0 : 1
    },
    { name: "motorNone", fn: (ctx) => ctx.pf(ctx.boat.racer_assigned_motor_top_2_percent) > 0 ? 0 : 1 },
    {
      name: "boatRate",
      fn: (ctx) => ctx.pf(ctx.boat.racer_assigned_boat_top_2_percent) > 0 ? (ctx.pf(ctx.boat.racer_assigned_boat_top_2_percent) - 33) / 10 : 0
    },
    // 展示（展示ありの時だけ）
    { name: "exDiff", fn: (ctx) => _full(ctx) ? Math.max(-3, Math.min(3, _nz(_me(ctx).exd) * 10)) : 0 },
    { name: "exNone", fn: (ctx) => _full(ctx) && !Number.isFinite(_me(ctx).exd) ? 1 : 0 },
    {
      name: "exSt",
      fn: (ctx) => _full(ctx) && Number.isFinite(_me(ctx).exSt) ? (0.15 - Math.max(-0.3, Math.min(0.5, _me(ctx).exSt))) * 5 : 0
    },
    { name: "exStF", fn: (ctx) => _full(ctx) && _me(ctx).exSt < 0 ? 1 : 0 },
    { name: "exStNone", fn: (ctx) => _full(ctx) && !Number.isFinite(_me(ctx).exSt) ? 1 : 0 },
    { name: "courseMoved", fn: (ctx) => _full(ctx) && ctx.course !== _me(ctx).frame ? 1 : 0 },
    // 気象（展示ありの時だけ）
    { name: "wind", fn: (ctx) => _wx(ctx, "wind_speed", "race_wind") / 5 },
    { name: "windTail", fn: (ctx) => _windComp(ctx, false) },
    { name: "windCross", fn: (ctx) => _windComp(ctx, true) },
    { name: "wave", fn: (ctx) => _wx(ctx, "wave_height", "race_wave") / 5 },
    { name: "temp", fn: (ctx) => _wxHave(ctx) ? (_wx(ctx, "temperature", "race_temperature") - 20) / 10 : 0 },
    {
      name: "waterTemp",
      fn: (ctx) => _wxHave(ctx) ? (_wx(ctx, "water_temperature", "race_water_temperature") - 20) / 10 : 0
    },
    { name: "weatherNo", fn: (ctx) => _wx(ctx, "weather_number", "race_weather_number") / 5 },
    { name: "wxNone", fn: (ctx) => _full(ctx) && !_wxHave(ctx) ? 1 : 0 },
    // 選手 × そのコース（半減期 720 日）
    { name: "rcN", fn: (ctx) => Math.min(60, _nz(_rv(ctx).cN)) / 30 },
    { name: "rcWin", fn: (ctx) => _nz(_rv(ctx).cWin) },
    { name: "rcTop2", fn: (ctx) => _nz(_rv(ctx).cTop2) },
    { name: "rcTop3", fn: (ctx) => _nz(_rv(ctx).cTop3) },
    { name: "rcSt", fn: (ctx) => _stc(_rv(ctx).cSt) },
    { name: "rcStNone", fn: (ctx) => Number.isFinite(_rv(ctx).cSt) ? 0 : 1 },
    { name: "rcFin", fn: (ctx) => _nz(_rv(ctx).cFin) },
    // 選手の全体（半減期 180 日 / 720 日）
    { name: "rsN", fn: (ctx) => Math.min(150, _nz(_rv(ctx).sN)) / 100 },
    { name: "rsRes", fn: (ctx) => _nz(_rv(ctx).sRes) },
    { name: "rsSt", fn: (ctx) => _stc(_rv(ctx).sSt) },
    { name: "rsF", fn: (ctx) => _nz(_rv(ctx).sF) * 10 },
    { name: "rlN", fn: (ctx) => Math.min(400, _nz(_rv(ctx).lN)) / 300 },
    { name: "rlRes", fn: (ctx) => _nz(_rv(ctx).lRes) },
    { name: "rlSt", fn: (ctx) => _stc(_rv(ctx).lSt) },
    { name: "rlStNone", fn: (ctx) => Number.isFinite(_rv(ctx).lSt) ? 0 : 1 },
    { name: "rlF", fn: (ctx) => _nz(_rv(ctx).lF) * 10 },
    // 今節（前の日まで）
    { name: "serN", fn: (ctx) => Math.min(12, _nz(_rv(ctx).serN)) / 6 },
    { name: "serRes", fn: (ctx) => _nz(_rv(ctx).serRes) },
    { name: "serSt", fn: (ctx) => _stc(_rv(ctx).serSt) },
    { name: "serEx", fn: (ctx) => Math.max(-3, Math.min(3, _nz(_rv(ctx).serEx) * 10)) },
    { name: "serWin", fn: (ctx) => Math.min(5, _nz(_rv(ctx).serWin)) / 3 },
    { name: "serNone", fn: (ctx) => _rv(ctx).serN > 0 ? 0 : 1 },
    // モーター（その場・入れ替えてから）
    { name: "mtN", fn: (ctx) => _mv(ctx) ? Math.min(60, _mv(ctx).n) / 30 : 0 },
    { name: "mtRes", fn: (ctx) => _mv(ctx) ? _nz(_mv(ctx).res) : 0 },
    { name: "mtTop2", fn: (ctx) => _mv(ctx) ? _nz(_mv(ctx).top2) - 0.33 : 0 },
    { name: "mtEx", fn: (ctx) => _mv(ctx) ? Math.max(-3, Math.min(3, _nz(_mv(ctx).ex) * 10)) : 0 },
    { name: "mtN30", fn: (ctx) => _mv(ctx) ? Math.min(30, _mv(ctx).n30) / 15 : 0 },
    { name: "mtRes30", fn: (ctx) => _mv(ctx) ? _nz(_mv(ctx).res30) : 0 },
    { name: "mtNone", fn: (ctx) => _mv(ctx) ? 0 : 1 },
    { name: "motorRating", fn: (ctx) => _mv(ctx) ? _nz(_mv(ctx).jm) : 0 },
    // 場のそのコース（半減期 365 日）
    { name: "vcWin", fn: (ctx) => _nz((_me(ctx).vv || {}).win) },
    { name: "vcTop2", fn: (ctx) => _nz((_me(ctx).vv || {}).top2) },
    { name: "vcTop3", fn: (ctx) => _nz((_me(ctx).vv || {}).top3) },
    // 選手の評価（全レースを 1 つずつ足して更新した強さ。相手の強さ・コース・モーターを考えた値）
    { name: "racerRating", fn: (ctx) => _nz(_rv(ctx).jr) },
    { name: "racerRatingCourse", fn: (ctx) => _nz(_rv(ctx).jd) },
    { name: "racerNone", fn: (ctx) => _rv(ctx).has ? 0 : 1 },
    // 隣の艇との比べ
    { name: "stAdvIn", fn: (ctx) => _nbSt(ctx, "inn") },
    { name: "stAdvOut", fn: (ctx) => _nbSt(ctx, "outn") },
    { name: "stAdvC1", fn: (ctx) => _nbSt(ctx, "c1") },
    { name: "inRating", fn: (ctx) => _me(ctx).inn ? _nz(_me(ctx).inn.jsum) : 0 },
    { name: "outSt", fn: (ctx) => _me(ctx).outn && _me(ctx).outn.rv ? _stc(_me(ctx).outn.rv.lSt) : 0 },
    { name: "exStAdvIn", fn: (ctx) => _nbExSt(ctx, "inn") },
    { name: "exStAdvOut", fn: (ctx) => _nbExSt(ctx, "outn") },
    { name: "c1St", fn: (ctx) => _me(ctx).c1 && _me(ctx).c1.rv ? _stc(_me(ctx).c1.rv.lSt) : 0 },
    { name: "c1Rating", fn: (ctx) => _me(ctx).c1 ? _nz(_me(ctx).c1.jsum) : 0 },
    { name: "nInSlow", fn: (ctx) => _nz(_me(ctx).nInSlow) / 3 },
    // v5: 進入の動き（展示の進入が枠と違う時。朝は、コース = 枠として下ごしらえするので、いつも 0）。
    //   mvAny = このレースに、枠と違うコースに入った艇がいる / mvN = その艇の数 ÷ 6 /
    //   mvDir = この艇が何コース内へ動いたか ÷ 3（内へ = 正・外へ押し出された = 負）。この艇が動いたかは courseMoved（上）。
    { name: "mvAny", fn: (ctx) => _me(ctx).mvN > 0 ? 1 : 0 },
    { name: "mvN", fn: (ctx) => _nz(_me(ctx).mvN) / 6 },
    { name: "mvDir", fn: (ctx) => _nz(_me(ctx).frame - ctx.course) / 3 }
  ];
  const VENUE_COUNT = 24;
  for (let v = 1; v <= VENUE_COUNT; v++) {
    FORM_FEATURES.push({ name: "venue" + (v < 10 ? "0" : "") + v, fn: (ctx) => +ctx.sid === v ? 1 : 0 });
  }
  const FEATURE_PIPELINE = Object.freeze(
    [
      // v1 (index 0..11) — 既存重み互換のため順序維持
      { name: "natWinPct", fn: (ctx) => ctx.pf(ctx.boat.racer_national_top_1_percent) / 10 },
      { name: "motorRate", fn: (ctx) => ctx.pf(ctx.boat.racer_assigned_motor_top_2_percent) / 100 },
      { name: "etRankNorm", fn: (ctx) => (ctx.etRank + 1) / 6 },
      { name: "courseNorm", fn: (ctx) => ctx.course / 6 },
      { name: "classNorm", fn: (ctx) => (ctx.boat.racer_class_number || 3) / 4 },
      { name: "windCourse", fn: _windCourse },
      { name: "racerCWR", fn: (ctx) => ctx.racerCWR || ctx.pf(ctx.boat.racer_national_top_1_percent) / 100 },
      { name: "stRankNorm", fn: (ctx) => (ctx.stRank + 1) / 6 },
      { name: "etComp", fn: _etComp },
      { name: "formScore", fn: _formScore },
      { name: "tiltAlign", fn: _tiltAlign },
      { name: "stadCWR", fn: (ctx) => ctx.stadCWR },
      // v2 (index 12..23) — 当初 weights=0 から学習開始
      { name: "localWinPct", fn: (ctx) => ctx.pf(ctx.boat.racer_local_top_1_percent) / 10 },
      { name: "localTop2Pct", fn: (ctx) => ctx.pf(ctx.boat.racer_local_top_2_percent) / 100 },
      {
        name: "weightZ",
        fn: (ctx) => {
          const w = ctx.pf(ctx.boat.racer_weight);
          if (!w) return 0;
          return Math.max(-3, Math.min(3, (w - 52) / 2));
        }
      },
      {
        name: "ageNorm",
        fn: (ctx) => {
          const a = ctx.pf(ctx.boat.racer_age);
          if (!a) return 0.5;
          return Math.max(0, Math.min(1, a / 60));
        }
      },
      {
        name: "weightAdjust",
        fn: (ctx) => {
          const myPv = ctx.myPv || {};
          return ctx.pf(myPv.racer_adjust_weight != null ? myPv.racer_adjust_weight : myPv.racer_weight_adjustment) / 5;
        }
      },
      { name: "tiltRaw", fn: (ctx) => ctx.tilt },
      // ctx.tilt は既に pf 済
      { name: "waveCourse", fn: _waveCourse },
      { name: "tidePhaseCourse", fn: _tidePhaseCourse },
      { name: "pairwiseH2H", fn: _pairwiseH2H },
      { name: "classFieldSpread", fn: _classFieldSpread },
      { name: "motorFieldRank", fn: _motorFieldRank },
      { name: "recentWinRate", fn: _recentWinRate },
      // v3 (index 24, 25)
      { name: "avgStAdv", fn: _avgStAdv },
      { name: "windTable", fn: _windTable }
      // v4 (index 26〜94): 全データの集計と、隣の艇との比べ / v5 (index 95〜121): 進入の動き 3 + 場の印 24
    ].concat(FORM_FEATURES)
  );
  const L2_NB = FEATURE_PIPELINE.length;
  const L2_DIM = L2_HEAD + 12 * L2_NB;
  const FEATURE_DIM_FEATURES = L2_DIM;
  function _l2RaceCtx(extras, helpers, sid) {
    if (extras._l2race) return extras._l2race;
    const h = helpers || {};
    const pf2 = h.pf || ((v) => parseFloat(v) || 0);
    const boats = Array.isArray(extras.allBoats) ? extras.allBoats : [];
    const pvb = extras.previewBoats || {};
    const frames = extras.frames || null;
    const raw = h.formDB !== void 0 ? h.formDB : globalThis.formDB;
    const dayNum = h.formDayNum || globalThis.formDayNum;
    const asOf = h.formAsOf || globalThis.formAsOf;
    const racerView = h.formRacerView || globalThis.formRacerView;
    const motorView = h.formMotorView || globalThis.formMotorView;
    const venueView = h.formVenueView || globalThis.formVenueView;
    const ymd = extras.raceDate ? String(extras.raceDate).replace(/-/g, "") : "";
    const hasDb = !!raw && raw.day != null && typeof asOf === "function" && typeof racerView === "function";
    const d = hasDb ? /^\d{8}$/.test(ymd) && typeof dayNum === "function" ? dayNum(ymd) : raw.day + 1 : 0;
    const db = hasDb ? asOf(raw, d) : null;
    const ok = !!db;
    const ex = {};
    let exSum = 0, exN = 0;
    boats.forEach((b) => {
      const pv = pvb[String(b.racer_boat_number)];
      const t = pv ? pf2(pv.racer_exhibition_time) : 0;
      if (t > 5.5 && t < 8.5) {
        ex[b.racer_boat_number] = t;
        exSum += t;
        exN++;
      }
    });
    const mode = exN >= 4 ? 0 : 1;
    let zeroMotor = 0;
    boats.forEach((b) => {
      if (!(pf2(b.racer_assigned_motor_top_2_percent) > 0)) zeroMotor++;
    });
    const newMotors = zeroMotor >= 4;
    const rows = boats.map((b) => {
      const bn = b.racer_boat_number;
      const pv = pvb[String(bn)] || null;
      const frame = frames && frames[bn] != null ? frames[bn] : bn;
      const course = mode === 0 && pv && pv.racer_course_number != null ? pv.racer_course_number : frame;
      const rv = ok ? racerView(db, b.racer_number || 0, course, sid, d) : null;
      const mno = pf2(b.racer_assigned_motor_number);
      const mv = ok && !newMotors && typeof motorView === "function" ? motorView(db, sid, mno, d) : null;
      const vv = ok && typeof venueView === "function" ? venueView(db, sid, course, d) : null;
      const st = mode === 0 && pv && pv.racer_start_timing != null ? pf2(pv.racer_start_timing) : NaN;
      return {
        bn,
        frame,
        course,
        mode,
        rv,
        mv,
        vv,
        exd: mode === 0 && ex[bn] != null ? ex[bn] - exSum / exN : NaN,
        exSt: st,
        jsum: (rv ? rv.jr + rv.jd : 0) + (mv ? mv.jm : 0),
        inn: null,
        outn: null,
        c1: null,
        nInSlow: 0,
        mvN: 0
      };
    });
    let moved = 0;
    rows.forEach((r) => {
      if (r.course !== r.frame) moved++;
    });
    rows.forEach((r) => {
      r.mvN = moved;
    });
    const byCourse = rows.slice().sort((a, b) => a.course - b.course || a.bn - b.bn);
    for (let q = 0; q < byCourse.length; q++) {
      const r = byCourse[q];
      r.inn = q > 0 ? byCourse[q - 1] : null;
      r.outn = q < byCourse.length - 1 ? byCourse[q + 1] : null;
      r.c1 = byCourse[0];
      let n = 0;
      const mine = r.rv ? r.rv.lSt : NaN;
      for (let k = 0; k < q; k++) {
        const o = byCourse[k].rv ? byCourse[k].rv.lSt : NaN;
        if (o > mine + 0.01) n++;
      }
      r.nInSlow = n;
    }
    const map = {};
    rows.forEach((r) => {
      map[r.bn] = r;
    });
    extras._l2race = { mode, ok, rows: map };
    return extras._l2race;
  }
  function buildL2Base(boat, preview, weather, etRank, stRank, sid, helpers, extras) {
    const h = helpers || {};
    const pf2 = h.pf || ((v) => parseFloat(v) || 0);
    const bn = boat.racer_boat_number;
    const ex = extras || { allBoats: [boat], previewBoats: preview ? { [String(bn)]: preview } : {} };
    const race = _l2RaceCtx(ex, h, sid);
    const me = race.rows[bn] || { bn, frame: bn, course: bn, mode: race.mode, exd: NaN, exSt: NaN };
    const morning = race.mode === 1;
    const myPv = morning ? {} : preview || {};
    const course = morning ? me.frame : preview && preview.racer_course_number != null ? preview.racer_course_number : me.course;
    const rid = boat.racer_number || 0;
    const racerCWR = h.getRacerCourseWinRate ? h.getRacerCourseWinRate(rid, course) : null;
    const stadCWR = h.getStadiumCourseWinRate ? h.getStadiumCourseWinRate(String(sid), course) : 0;
    const st = myPv.racer_start_timing != null ? pf2(myPv.racer_start_timing) : 99;
    const tilt = myPv.racer_tilt_adjustment != null ? pf2(myPv.racer_tilt_adjustment) : pf2(myPv.racer_tilt);
    const form = h.getRacerForm ? h.getRacerForm(rid) : null;
    const ctx = {
      boat,
      preview: morning ? null : preview,
      weather: morning ? null : weather,
      etRank: morning ? 5 : etRank,
      stRank: morning ? 5 : stRank,
      sid,
      course,
      rid,
      racerCWR,
      stadCWR,
      myPv,
      st,
      tilt,
      form,
      pf: pf2,
      helpers: h,
      extras: ex,
      me
    };
    const x = new Array(FEATURE_PIPELINE.length);
    for (let i = 0; i < FEATURE_PIPELINE.length; i++) {
      const v = FEATURE_PIPELINE[i].fn(ctx);
      x[i] = Number.isFinite(v) ? v : 0;
    }
    return { mode: race.mode, course, x };
  }
  function l2Expand(base) {
    const out = new Array(L2_DIM).fill(0);
    const c = base.course >= 1 && base.course <= 6 ? base.course : 1;
    out[0] = 1;
    out[1] = base.mode === 1 ? 1 : 0;
    out[3] = c / 6;
    const off = L2_HEAD + ((base.mode === 1 ? 6 : 0) + (c - 1)) * L2_NB;
    for (let i = 0; i < L2_NB; i++) out[off + i] = base.x[i];
    return out;
  }
  function l2BaseOf(feat) {
    const c = Math.round((feat[3] || 0) * 6);
    const mode = feat[1] ? 1 : 0;
    const off = L2_HEAD + (mode * 6 + (c - 1)) * L2_NB;
    return { mode, course: c, x: Array.prototype.slice.call(feat, off, off + L2_NB) };
  }
  function buildL2Features(boat, preview, weather, etRank, stRank, sid, helpers, extras) {
    return l2Expand(buildL2Base(boat, preview, weather, etRank, stRank, sid, helpers, extras));
  }
  globalThis.FEATURE_VERSION = FEATURE_VERSION;
  globalThis.FEATURE_DIM_FEATURES = FEATURE_DIM_FEATURES;
  globalThis.FEATURE_PIPELINE = FEATURE_PIPELINE;
  globalThis.L2_HEAD = L2_HEAD;
  globalThis.L2_NB = L2_NB;
  globalThis.L2_DIM = L2_DIM;
  globalThis.buildL2Base = buildL2Base;
  globalThis.buildL2Features = buildL2Features;
  globalThis.l2Expand = l2Expand;
  globalThis.l2BaseOf = l2BaseOf;
  function _l2Helpers() {
    return {
      pf: typeof globalThis.pf === "function" ? globalThis.pf : null,
      getRacerCourseWinRate: globalThis.getRacerCourseWinRate,
      getStadiumCourseWinRate: globalThis.getStadiumCourseWinRate,
      getRacerForm: globalThis.getRacerForm,
      pairwiseScore: globalThis.pairwiseScore,
      classifyTidePhase: globalThis.classifyTidePhase,
      tideData: globalThis.tideData,
      racerDB: globalThis.racerDB,
      windLogRatio: globalThis.windLogRatio
    };
  }
  globalThis.getL2Features = function(boat, preview, weather, etRank, stRank, sid, extras) {
    return buildL2Features(boat, preview, weather, etRank, stRank, sid, _l2Helpers(), extras);
  };
  globalThis.getL2Base = function(boat, preview, weather, etRank, stRank, sid, extras) {
    return buildL2Base(boat, preview, weather, etRank, stRank, sid, _l2Helpers(), extras);
  };
})();

/* BUILD:WORKER_TWIN_SYNCED:END */

// =============================================================================
// Worker ローカル state（手動保守領域）
//
// REGRESSION FIX (2026-08-11): commit 1e25058c (A-05 helper 抽出) の範囲削除が
//   この宣言ブロックごと巻き込んで消していた。auto-gen される src/analysis/* は
//   これらを free identifier として参照するだけで宣言しないため、worker.js:84 の
//   `l2trainStep = state.trainStep` が strict mode の未宣言代入 → ReferenceError
//   となり、sync_state / batch_learn が全滅、predict は programData 未設定のまま
//   null を返していた（= Web Worker 経路が実ブラウザ 100% で沈黙）。
//   下の worker smoke test (scripts/tests/test_worker_protocol.js) が恒久ガード。
// =============================================================================

// 学習用ハイパパラメータ L2_LR0 / L2_LR_TAU / L2_LAMBDA / L2_KEY_LIMIT は
//   BUILD:WORKER_SHARED_CONSTANTS で app.js から自動転記される。

var l2trainStep = 0;
var l2learnedKeys = {};

// =============================================================================
// REGRESSION FIX (2026-08-11): worker ローカル helper（手動保守領域）
//   commit f7f1bb05 (PR-2 買い目生成の src 抽出) の範囲削除が、買い目関数と一緒に
//   これらの helper まで巻き込んで消していた。auto-gen される twin 領域は
//   src/analysis/* のみを供給するため、scoreBoatV2 / predictEntryCourses が
//   参照する getStadiumCourseWinRate 等が worker context に存在せず、predict が
//   ReferenceError になっていた（worker.js は error を返すが result:null 経路も
//   あり main の fallback が効かない）。恒久ガードは test_worker_protocol.js。
// =============================================================================

function cacheKey(url){var cleanUrl=url.split('?')[0];var h=0;for(var i=0;i<cleanUrl.length;i++){h=((h<<5)-h)+cleanUrl.charCodeAt(i);h|=0}return'bc_'+Math.abs(h)}
// F10: ヘッダー右「更新」ボタン用フルリロード
//   旧バグ: SW がページを制御し続けていたため、unregister 直後の location.replace でも
//          古いキャッシュが intercept されていた。
//   解決: 1) SW に PURGE_ALL を送信し全 cache 削除を SW 側で待機
//        2) クライアント側でも cache + bc_* localStorage を削除
//        3) すべての SW を unregister
//        4) cache:'reload' を使って index.html を一度 fetch し HTTP キャッシュも無効化
//        5) location.assign で再ナビゲート（履歴に残してデバッグ容易に）
async function hardReload(){
  var btn = event && event.target;
  if(btn){ btn.disabled=true; btn.textContent='⏳ 削除中...'; }
  try{
    // 1) アクティブな SW に purge を依頼（cache を SW が握っている場合の救済）
    if('serviceWorker' in navigator && navigator.serviceWorker.controller){
      try{
        var purged = new Promise(function(resolve){
          var to = setTimeout(resolve, 1500);  // タイムアウト 1.5s
          navigator.serviceWorker.addEventListener('message', function _h(e){
            if(e.data && e.data.type==='PURGED'){
              clearTimeout(to);
              navigator.serviceWorker.removeEventListener('message', _h);
              resolve();
            }
          });
          navigator.serviceWorker.controller.postMessage('PURGE_ALL');
        });
        await purged;
      }catch(_){}
    }
    // 2) クライアント側でも全 cache を削除（念のため重複実行）
    if('caches' in window){
      var keys = await caches.keys();
      await Promise.all(keys.map(function(k){ return caches.delete(k); }));
    }
    // 3) 全 SW を unregister
    if('serviceWorker' in navigator){
      var regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(function(r){ return r.unregister(); }));
    }
    // 4) bc_* localStorage を削除
    var bcKeys=[];
    for(var i=0;i<localStorage.length;i++){
      var k = localStorage.key(i);
      if(k && k.indexOf('bc_')===0) bcKeys.push(k);
    }
    bcKeys.forEach(function(k){ try{ localStorage.removeItem(k); }catch(_){} });
    // 5) HTTP キャッシュも no-store で叩いて無効化（SW 解除後の素の fetch）
    try{
      var burst = new URL(location.href);
      burst.searchParams.set('_warm', Date.now());
      await fetch(burst.toString(), {cache:'reload', mode:'same-origin'});
    }catch(_){}
  }catch(e){ console.warn('hardReload prep error:', e); }
  // 6) cache-busting query で再ナビゲート
  var url = new URL(location.href);
  url.searchParams.set('_r', Date.now());
  location.assign(url.toString());
}

function classifyTidePhase(tideEntry, raceTimeJst){
  if(!tideEntry || tideEntry.type !== 'saltwater' || !Array.isArray(tideEntry.today)) return null;
  // raceTimeJst: 'HH:MM' or hour as int
  var hour;
  if(typeof raceTimeJst === 'string'){
    hour = parseInt(raceTimeJst.split(':')[0], 10);
  } else if(typeof raceTimeJst === 'number'){
    hour = raceTimeJst;
  } else {
    return null;
  }
  if(!isFinite(hour)) return null;
  // 当該時刻と前後 1h の潮位
  var nowLv = (tideEntry.today.find(function(x){return x.hour===hour}) || {}).level_cm;
  var prevLv = (tideEntry.today.find(function(x){return x.hour===hour-1}) || {}).level_cm;
  var nextLv = (tideEntry.today.find(function(x){return x.hour===hour+1}) || {}).level_cm;
  if(nowLv == null) return null;
  // 単純分類: 潮位の変化方向 + 絶対位置
  var rising = (nextLv != null && nextLv > nowLv) || (prevLv != null && nowLv > prevLv);
  var falling = (nextLv != null && nextLv < nowLv) || (prevLv != null && nowLv < prevLv);
  // 高潮位 / 低潮位の閾値（cm 単位、日中の最大値の上位 20% を high とみなす簡易判定）
  var levels = tideEntry.today.map(function(x){return x.level_cm}).filter(function(v){return v!=null});
  if(levels.length === 0) return null;
  var sortedLv = levels.slice().sort(function(a,b){return a-b});
  var p80 = sortedLv[Math.floor(levels.length * 0.8)];
  var p20 = sortedLv[Math.floor(levels.length * 0.2)];
  if(nowLv >= p80) return 'high';
  if(nowLv <= p20) return 'low';
  if(rising) return 'rising';
  if(falling) return 'falling';
  return null;
}

// 2026-11-19: main の escText は DOM (document.createElement) を使うが worker には DOM が無く、
//   部品交換情報 (partsTxt) のあるレースで scoreBoatV2 → escText が ReferenceError になっていた。
//   DOM 非依存の置換にした。2026-11-20 から main の escText も同じ実装（引用符も変換）。
function escText(s){
  return String(s == null ? '' : s).replace(/[&<>\u0022\u0027\u00A0]/g, function(c){ var k = c.charCodeAt(0); return k===38?'&amp;':k===60?'&lt;':k===62?'&gt;':k===34?'&quot;':k===39?'&#39;':'&nbsp;'; });
}

// P3 L-11: JST日付計算を 1 関数に集約（旧 todayStr/formatDate のロジックを内部利用）
function getJSTDate(offsetDays){
  var t = Date.now() + 9*3600000 + (offsetDays||0)*86400000;
  return new Date(t);
}

function exhibitionZScore(etTime, sid){
  var s = stadiumExhibitionStats[String(sid)];
  if(!s || s.count < 50 || !etTime || etTime > 8) return 0;
  return (etTime - s.mean) / s.std;   // 速いほど負（良い）
}

function fetchWithFallback(url){
  // キャッシュキーはクエリパラメータを除いたベースURL
  var baseUrl=url.split('?')[0];
  // Clearwing Phase 2: capabilities (worker) で AbortSignal.timeout 互換性を吸収
  var signal=capabilities.makeTimeoutSignal(15000);
  return fetch(url,{signal:signal,cache:'no-store'})
    .then(function(r){if(!r.ok)throw new Error(r.status);return r.json()})
    .then(function(d){try{localStorage.setItem(cacheKey(baseUrl),JSON.stringify({data:d,time:Date.now()}))}catch(e){}return d})
    .catch(function(e){
      console.warn('API error:',baseUrl,e.message);
      try{var c=localStorage.getItem(cacheKey(baseUrl));if(c){var o=JSON.parse(c);if(Date.now()-o.time<600000)return o.data}}catch(ex){}
      return null;
    });
}

function getEntryDist(rid, boat, sid){
  // 1. 選手個人データ
  if(rid && racerDB[rid] && racerDB[rid].entryPattern && racerDB[rid].entryPattern.byBoat){
    var personal = racerDB[rid].entryPattern.byBoat[String(boat)];
    if(personal && Object.keys(personal).length > 0){
      var personalSamples = racerDB[rid].entryPattern.samples || 0;
      // 個人サンプル >= 8 で個人データのみ使用、それ未満は混合
      if(personalSamples >= 8) return personal;
      // 混合: w_personal = samples/8
      var defaultD = (DEFAULT_ENTRY_BY_STADIUM[String(sid).padStart(2,'0')] || GLOBAL_DEFAULT_ENTRY)[boat] || {};
      var w = Math.min(1, personalSamples / 8);
      var mixed = {};
      var allKeys = new Set(Object.keys(personal).concat(Object.keys(defaultD)));
      allKeys.forEach(function(k){
        mixed[k] = w * (personal[k]||0) + (1-w) * (defaultD[k]||0);
      });
      return mixed;
    }
  }
  // 2. 場別デフォルト
  var sidPad = String(sid).padStart(2,'0');
  if(DEFAULT_ENTRY_BY_STADIUM[sidPad] && DEFAULT_ENTRY_BY_STADIUM[sidPad][boat]){
    return DEFAULT_ENTRY_BY_STADIUM[sidPad][boat];
  }
  // 3. グローバルデフォルト
  return GLOBAL_DEFAULT_ENTRY[boat] || {};
}

function getJSTDate(offsetDays){
  var t = Date.now() + 9*3600000 + (offsetDays||0)*86400000;
  return new Date(t);
}

function getRacerCourseStyle(rid,course){
  var rdb=racerDB[rid];
  if(!rdb||!rdb.courseStyle||!rdb.courseStyle[course]) return null;
  return rdb.courseStyle[course];
}

function getRacerCourseWinRate(rid,course){
  var rdb=racerDB[rid];
  if(!rdb||!rdb.courseStats||!rdb.courseStats[course]) return null;
  var cs=rdb.courseStats[course];
  if(cs.races<5) return null;
  return cs.win/cs.races;
}

function getRacerForm(rid){
  var rdb=racerDB[rid];
  if(!rdb||!rdb.recentResults||rdb.recentResults.length<5) return null;
  var recent5=rdb.recentResults.slice(-5);
  var avg=recent5.reduce(function(a,b){return a+b},0)/5;
  var top2=recent5.filter(function(r){return r<=2}).length/5;
  var result={avg:avg,top2Rate:top2,score:0,trend:0,label:''};
  if(avg<=2.0){result.score=6;result.label='絶好調'}
  else if(avg<=3.0){result.score=3;result.label='好調'}
  else if(avg<=4.0){result.score=0;result.label='普通'}
  else if(avg<=5.0){result.score=-3;result.label='不調'}
  else{result.score=-6;result.label='絶不調'}
  if(top2>=0.6) result.score+=2;
  else if(top2>=0.4) result.score+=1;
  else if(top2<=0.2) result.score-=2;
  if(rdb.recentResults.length>=10){
    var prev5=rdb.recentResults.slice(-10,-5);
    var prevAvg=prev5.reduce(function(a,b){return a+b},0)/5;
    result.trend=prevAvg-avg;
    if(result.trend>0.5) result.score+=1;
    else if(result.trend<-0.5) result.score-=1;
  }
  return result;
}

function getStadiumCourseWinRate(sid,course){
  var sdb=stadiumDB[sid];
  if(!sdb||!sdb.courseWinRate||!sdb.courseWinRate[course]) return COURSE_WIN_RATE[course]||0;
  var cw=sdb.courseWinRate[course];
  if(cw.races<10) return COURSE_WIN_RATE[course]||0;
  return cw.win/cw.races;
}

// 2026-11-27: 風向の番号は公式ページのコース図の上の矢印（assets/app.js の同名関数と同じ。テストで一致を固定）
function isHeadWind(wd){
  return HEAD_WIND_DIRS.indexOf(wd) >= 0;
}

function isTailWind(wd){
  return TAIL_WIND_DIRS.indexOf(wd) >= 0;
}

function linearSlope(values){
  if(!Array.isArray(values) || values.length < 2) return 0;
  var n = values.length;
  var sumX = 0, sumY = 0, sumXY = 0, sumXX = 0;
  for(var i=0; i<n; i++){
    sumX += i;
    sumY += values[i];
    sumXY += i * values[i];
    sumXX += i * i;
  }
  var den = n * sumXX - sumX * sumX;
  if(den === 0) return 0;
  return (n * sumXY - sumX * sumY) / den;
}

function motorScoreNormalized(motorRate, sid){
  var s = stadiumMotorStats[String(sid)];
  if(!s || s.count < 50){
    // フォールバック: 旧 5 段階閾値
    if(motorRate>=50) return {score:12, label:'超抜', emoji:'A'};
    if(motorRate>=43) return {score: 8, label:'好機', emoji:'B'};
    if(motorRate>=36) return {score: 4, label:'並機', emoji:'C'};
    if(motorRate>=28) return {score: 0, label:'低調', emoji:'D'};
    return {score:-3, label:'整備要', emoji:'E'};
  }
  var z = (motorRate - s.mean) / s.std;
  if(z >= 1.5)  return {score:12, label:'超抜', emoji:'A', z:z};
  if(z >= 0.7)  return {score: 8, label:'好機', emoji:'B', z:z};
  if(z >= -0.7) return {score: 4, label:'並機', emoji:'C', z:z};
  if(z >= -1.5) return {score: 0, label:'低調', emoji:'D', z:z};
  return            {score:-3, label:'整備要', emoji:'E', z:z};
}

function pairwiseScore(rid, sid, opponentRids){
  if(!rid || !opponentRids || opponentRids.length === 0) return { score: 0, hits: 0 };
  if(!pairwiseDB) return { score: 0, hits: 0 };
  var totalScore = 0, hits = 0;
  opponentRids.forEach(function(oid){
    if(!oid || oid === rid) return;
    var key = (rid < oid) ? rid+'-'+oid : oid+'-'+rid;
    var rec = pairwiseDB[key];
    if(!rec || rec.races < 5) return;
    var myWins = rec.head2head[String(rid)] || 0;
    var oppWins = rec.head2head[String(oid)] || 0;
    var diff = (myWins - oppWins) / rec.races;
    // |diff| が大きい時のみ寄与（ノイズ回避）
    if(Math.abs(diff) >= 0.2){
      totalScore += diff * 1.0;   // ±1pt 程度
      hits++;
    }
  });
  return { score: Math.max(-2, Math.min(2, totalScore)), hits: hits };
}

function pf(v){return parseFloat(v)||0}

function fetchWithFallback(url){
  // キャッシュキーはクエリパラメータを除いたベースURL
  var baseUrl=url.split('?')[0];
  // Clearwing Phase 2: capabilities (worker) で AbortSignal.timeout 互換性を吸収
  var signal=capabilities.makeTimeoutSignal(15000);
  return fetch(url,{signal:signal,cache:'no-store'})
    .then(function(r){if(!r.ok)throw new Error(r.status);return r.json()})
    .then(function(d){try{localStorage.setItem(cacheKey(baseUrl),JSON.stringify({data:d,time:Date.now()}))}catch(e){}return d})
    .catch(function(e){
      console.warn('API error:',baseUrl,e.message);
      try{var c=localStorage.getItem(cacheKey(baseUrl));if(c){var o=JSON.parse(c);if(Date.now()-o.time<600000)return o.data}}catch(ex){}
      return null;
    });
}

function batchLearnFromResults(input){
  // 2026-12-01: 端末の学習は止めた（main の learning.js と同じ。assets/app.js の L2_LR0 = 0 の説明を参照）。
  //   学習率が 0 の時は何もしない（null を返す = main は「worker では学習しなかった」と扱う）。
  if(!(L2_LR0 > 0)) return null;
  // input.state で state を上書き
  if(input.state){
    if(Array.isArray(input.state.l2weights)) l2weights = input.state.l2weights.slice();
    if(input.state.featureStats) _featureStats = JSON.parse(JSON.stringify(input.state.featureStats));
    if(typeof input.state.trainStep === 'number') l2trainStep = input.state.trainStep;
    if(input.state.learnedKeys) l2learnedKeys = Object.assign({}, input.state.learnedKeys);
  }
  // 2026-11-20: main の learning.js と同じく、DB 適用済みのレースは学習しない（リーク防止）
  var dbApplied = (input.state && input.state.dbAppliedKeys) || {};
  // 入力データ
  var resultData = input.resultData;
  var programData = input.programData;
  var previewData = input.previewData;
  if(!resultData || !programData || !previewData) return null;

  // dateKey
  var dateKey = '';
  for(var s in programData){
    var stadiums = programData[s];
    for(var r in stadiums){
      var pgm = stadiums[r];
      if(pgm && pgm.race_date){ dateKey = String(pgm.race_date).replace(/-/g,''); break; }
    }
    if(dateKey) break;
  }
  // 2026-11-19: main (learning.js) と同じく race_date が無ければ今日 (JST) を使う。
  //   従来は空のまま "_sid_rno" で記録され、別の日の同じ場・R が「学習済み」扱いで飛ばされ得た。
  if(!dateKey){
    var _d = getJSTDate(0);
    dateKey = _d.getUTCFullYear() + ('0'+(_d.getUTCMonth()+1)).slice(-2) + ('0'+_d.getUTCDate()).slice(-2);
  }

  var learnedThisCall = 0;
  for(var sid in resultData){
    var races = resultData[sid];
    for(var rn in races){
      var race = races[rn];
      if(!race || !race.isFinished || !race.results || !race.results.length) continue;
      var prog = programData[sid] && programData[sid][rn];
      var prev = previewData[sid] && previewData[sid][rn];
      if(!prog || !prog.boats || !Array.isArray(prog.boats)) continue;

      var key = dateKey + '_' + sid + '_' + rn;
      if(l2learnedKeys[key]) continue;
      if(dbApplied[key]) continue;

      var sorted = race.results.slice().sort(function(a,b){return a.place-b.place});
      var winnerBoat = sorted[0].racer_boat_number;

      // 2026-11-29: main の learning.js と同じく、順位は previewRanks（score_helpers.js）で決める
      //   （展示が 4 艇分そろっていない時は順位なし = 全艇 5）。
      // 2026-11-29: main の learning.js と同じく、欠場の艇は学習に入れない（出走した艇だけで 1 着を当てる）。
      var absent = raceAbsentBoats(prog, prev, race);
      var lBoats = prog.boats, lPrev = prev, lFrames = null;
      if(absentBoatList(absent).length){
        lBoats = raceRunners(prog.boats, absent);
        lPrev = previewWithoutBoats(prev, absent);
        lFrames = raceFrames(lBoats);
      }
      if(lBoats.length < 2) continue;
      var _stRk = lPrev && lPrev.boats ? previewRanks(lPrev.boats, exhibitionStOf) : null;
      var _etRk = lPrev && lPrev.boats ? previewRanks(lPrev.boats, exhibitionTimeOf) : null;
      var stRanks = _stRk ? _stRk.rank : {};
      var etRanks = _etRk ? _etRk.rank : {};
      var weather = prev ? prev.weather || prev : null;
      // 2026-12-01: レースの下ごしらえ（main の learning.js・予想 predict_race.js と同じ形）
      var l2x = { allBoats: lBoats, previewBoats: lPrev && lPrev.boats ? lPrev.boats : null, frames: lFrames, raceDate: prog.race_date };
      var features6 = lBoats.map(function(b){
        var pv = lPrev && lPrev.boats ? lPrev.boats[String(b.racer_boat_number)] : null;
        if(lFrames) pv = previewBoatWithFrame(pv, b.racer_boat_number, lFrames[b.racer_boat_number]);
        // FIX (2026-08-11): etRanks/stRanks は 0 始まり。`||5` だと最速艇が最遅
        //   (rank 5) として学習されていた。main 側の learnFromResults
        //   (src/analysis/learning.js:162-163) と同じ `!= null` に揃える。
        var _etR = etRanks[b.racer_boat_number], _stR = stRanks[b.racer_boat_number];
        return getL2Features(b, pv, weather, _etR != null ? _etR : 5, _stR != null ? _stR : 5, sid, l2x);   // 2026-11-20: main の learning.js と同じ
      });
      var winnerIdx = lBoats.findIndex(function(b){return b.racer_boat_number === winnerBoat});
      if(winnerIdx >= 0){
        l2Update(features6, winnerIdx);
        l2learnedKeys[key] = 1;
        learnedThisCall++;
      }
    }
  }
  // 上限超過は trim
  var keys = Object.keys(l2learnedKeys);
  if(keys.length > L2_KEY_LIMIT){
    var keep = keys.slice(-L2_KEY_LIMIT);
    var trimmed = {};
    for(var i=0;i<keep.length;i++) trimmed[keep[i]] = 1;
    l2learnedKeys = trimmed;
  }
  return {
    l2weights: l2weights.slice(),
    featureStats: { mean: _featureStats.mean.slice(), m2: _featureStats.m2.slice(), n: _featureStats.n },
    trainStep: l2trainStep,
    learnedKeys: l2learnedKeys,
    learnedThisCall: learnedThisCall,
  };
}
