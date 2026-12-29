'use strict';   // PC-5: strict モードで暗黙のグローバル代入 / 8進リテラル / with 等を禁止

// Path B Kill Switch (2026-05-16): URL に ?reset=1 が付いていたら
//   SW unregister + caches.delete + localStorage clear (?reset=full) を実行し
//   クエリ無し URL に redirect する。これによりユーザが「アプリをリセット」
//   リンクを踏むだけで JS halt 状態からも自己復旧できる。
(function killSwitchBoot(){
  try {
    var p = (typeof location !== 'undefined') ? new URLSearchParams(location.search) : null;
    if (!p || !p.has('reset')) return;
    var fullReset = (p.get('reset') === 'full');
    var jobs = [];
    if (typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
      jobs.push(navigator.serviceWorker.getRegistrations().then(function(regs){
        return Promise.all(regs.map(function(r){ try { return r.unregister(); } catch(_){ return null; } }));
      }).catch(function(){}));
    }
    if (typeof caches !== 'undefined' && caches.keys) {
      jobs.push(caches.keys().then(function(keys){
        return Promise.all(keys.map(function(k){ try { return caches.delete(k); } catch(_){ return null; } }));
      }).catch(function(){}));
    }
    if (fullReset) {
      try { localStorage.clear(); } catch(_){}
      try { sessionStorage.clear(); } catch(_){}
    }
    Promise.all(jobs).finally(function(){
      // クエリ除去して再読込
      var clean = location.pathname + location.hash;
      location.replace(clean);
    });
  } catch(_){}
})();

/* BUILD:CAPABILITIES:START */
"use strict";
(() => {
  // ../src/capabilities.js
  var Capabilities = class {
    constructor() {
      this._sync = /* @__PURE__ */ new Map();
      this._async = /* @__PURE__ */ new Map();
    }
    // ─────────────────────────────────────────────
    // 同期検出（起動時 1 回）
    // ─────────────────────────────────────────────
    detectSync() {
      this._set("abort_timeout", typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function");
      this._set("service_worker", typeof navigator !== "undefined" && "serviceWorker" in navigator);
      this._set("indexed_db", typeof indexedDB !== "undefined");
      this._set("cache_api", typeof caches !== "undefined");
      this._set(
        "local_storage",
        (() => {
          try {
            if (typeof localStorage === "undefined") return false;
            const k = "__br_cap_probe__";
            localStorage.setItem(k, "1");
            localStorage.removeItem(k);
            return true;
          } catch (_) {
            return false;
          }
        })()
      );
      this._set("scheduler_post_task", typeof scheduler !== "undefined" && typeof scheduler.postTask === "function");
      this._set("scheduler_yield", typeof scheduler !== "undefined" && typeof scheduler.yield === "function");
      this._set("request_idle_callback", typeof requestIdleCallback === "function");
      this._set("document", typeof document !== "undefined" && typeof document.querySelectorAll === "function");
      this._set("notification", typeof Notification !== "undefined");
      this._set("chart", typeof Chart !== "undefined");
      this._set("worker", typeof Worker !== "undefined");
      this._set(
        "shared_array_buffer",
        typeof window !== "undefined" && window.crossOriginIsolated === true && typeof SharedArrayBuffer !== "undefined"
      );
      this._set("cross_origin_isolated", typeof window !== "undefined" && window.crossOriginIsolated === true);
      this._set("online", this._detectOnline());
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        try {
          window.addEventListener("online", () => this._set("online", true));
          window.addEventListener("offline", () => this._set("online", false));
        } catch (_) {
        }
      }
    }
    /**
     * @param {string} name
     * @param {boolean} value
     */
    _set(name, value) {
      this._sync.set(name, value === true);
    }
    /** @returns {boolean} */
    _detectOnline() {
      if (typeof navigator === "undefined") return true;
      if (typeof navigator.onLine !== "boolean") return true;
      return navigator.onLine;
    }
    // ─────────────────────────────────────────────
    // 公開 API
    // ─────────────────────────────────────────────
    /**
     * @param {string} name
     * @returns {boolean}
     */
    has(name) {
      if (this._sync.has(name)) return this._sync.get(name) === true;
      if (this._async.has(name)) return this._async.get(name) === true;
      return false;
    }
    /**
     * 動的に状態が変わる capability の再検出（chart 動的 import 後 等）
     * @param {string} [name]
     */
    refresh(name) {
      if (name === "chart") this._set("chart", typeof Chart !== "undefined");
      else if (name === "online") this._set("online", this._detectOnline());
      else this.detectSync();
    }
    /** @returns {string[]} */
    list() {
      return Array.from(this._sync.keys()).concat(Array.from(this._async.keys()));
    }
    // ─────────────────────────────────────────────
    // Async probes（on-demand、結果キャッシュ）
    // ─────────────────────────────────────────────
    //   - 'openapi_fresh': boatraceopenapi の HEAD レスポンスから更新時刻判定
    //   - 'exhibition_data': 個別レースの preview 取得試行（呼出側で sid/rno を渡す形に拡張可能）
    //
    // Phase 1 では openapi_fresh のみ実装、他は API としてのみ用意。
    /**
     * @param {string} name
     * @param {{ url?: string; ttlMs?: number }} [opts]
     * @returns {Promise<boolean>}
     */
    async probe(name, opts) {
      if (this._async.has(name)) return this._async.get(name) === true;
      let result = false;
      try {
        if (name === "openapi_fresh") result = await this._probeOpenapiFresh(opts);
      } catch (_) {
        result = false;
      }
      this._async.set(name, result === true);
      return this._async.get(name) === true;
    }
    /**
     * @param {{ url?: string; ttlMs?: number }} [opts]
     * @returns {Promise<boolean>}
     */
    async _probeOpenapiFresh(opts) {
      if (typeof fetch !== "function") return false;
      const url = opts && opts.url || "https://boatraceopenapi.github.io/programs/v2/today.json";
      const ttlMs = opts && opts.ttlMs || 30 * 60 * 1e3;
      const r = await fetch(url, {
        method: "HEAD",
        signal: this.makeTimeoutSignal(3e3),
        cache: "no-store"
      });
      if (!r.ok) return false;
      const lm = r.headers.get("last-modified");
      if (!lm) return false;
      const age = Date.now() - new Date(lm).getTime();
      return Number.isFinite(age) && age >= 0 && age < ttlMs;
    }
    // ─────────────────────────────────────────────
    // ヘルパ: 互換性のあるタイムアウト signal を返す
    //   has('abort_timeout') が true なら AbortSignal.timeout(ms)
    //   false なら AbortController + setTimeout の polyfill
    // 主に iOS Safari 旧版での fetch timeout 互換を確保するため。
    // ─────────────────────────────────────────────
    /**
     * @param {number} ms
     * @returns {AbortSignal}
     */
    makeTimeoutSignal(ms) {
      if (this.has("abort_timeout")) {
        return AbortSignal.timeout(ms);
      }
      const c = new AbortController();
      const ctxScheduler = typeof setTimeout === "function" ? setTimeout : null;
      if (ctxScheduler)
        ctxScheduler(() => {
          try {
            c.abort();
          } catch (_) {
          }
        }, ms);
      return c.signal;
    }
    // ─────────────────────────────────────────────
    // ヘルパ: 利用可能な「アイドル時実行」関数を返す
    //   scheduler.postTask({priority:'background'}) > requestIdleCallback > setTimeout
    // ─────────────────────────────────────────────
    /**
     * @param {() => void} fn
     * @param {{ delay?: number; timeout?: number; priority?: string }} [opts]
     * @returns {unknown}
     */
    runIdle(fn, opts) {
      const _gAny = (
        /** @type {any} */
        globalThis
      );
      if (this.has("scheduler_post_task")) {
        return _gAny.scheduler.postTask(fn, { priority: "background", ...opts || {} });
      }
      if (this.has("request_idle_callback")) {
        return _gAny.requestIdleCallback(fn, { timeout: opts && opts.timeout || 3e3 });
      }
      return setTimeout(fn, opts && opts.delay || 0);
    }
  };
  var capabilities = new Capabilities();
  capabilities.detectSync();
  var _g = (
    /** @type {any} */
    globalThis
  );
  _g.capabilities = capabilities;
  _g.Capabilities = Capabilities;
})();

/* BUILD:CAPABILITIES:END */

// ===============================================
// CONSTANTS (PRESERVED)
// ===============================================
// 競艇ドメインの静的データテーブル (STADIUMS / CLASS_NAME / BOAT_COLORS / BOAT_TEXT /
//   TECHNIQUE / WIND_DIR / GRADE_CLASS / CLASS_COLOR) は src/context/domain_constants.js
//   に移動 (Clearwing Phase 2e)。BUILD:CONTEXT_DOMAIN bundle 経由で globalThis に公開。
/* BUILD:CONTEXT_DOMAIN:START */
"use strict";
(() => {
  // ../src/context/domain_constants.js
  var STADIUMS = Object.freeze({
    1: "\u6850\u751F",
    2: "\u6238\u7530",
    3: "\u6C5F\u6238\u5DDD",
    4: "\u5E73\u548C\u5CF6",
    5: "\u591A\u6469\u5DDD",
    6: "\u6D5C\u540D\u6E56",
    7: "\u84B2\u90E1",
    8: "\u5E38\u6ED1",
    9: "\u6D25",
    10: "\u4E09\u56FD",
    11: "\u3073\u308F\u3053",
    12: "\u4F4F\u4E4B\u6C5F",
    13: "\u5C3C\u5D0E",
    14: "\u9CF4\u9580",
    15: "\u4E38\u4E80",
    16: "\u5150\u5CF6",
    17: "\u5BAE\u5CF6",
    18: "\u5FB3\u5C71",
    19: "\u4E0B\u95A2",
    20: "\u82E5\u677E",
    21: "\u82A6\u5C4B",
    22: "\u798F\u5CA1",
    23: "\u5510\u6D25",
    24: "\u5927\u6751"
  });
  var CLASS_NAME = Object.freeze({ 1: "A1", 2: "A2", 3: "B1", 4: "B2" });
  var CLASS_COLOR = Object.freeze({ 1: "#FF2244", 2: "#FF6644", 3: "#2288FF", 4: "#888888" });
  var BOAT_COLORS = Object.freeze({
    1: "#FFFFFF",
    2: "#000000",
    3: "#FF1122",
    4: "#2255FF",
    5: "#FFD700",
    6: "#22CC44"
  });
  var BOAT_TEXT = Object.freeze({
    1: "#000000",
    2: "#FFFFFF",
    3: "#FFFFFF",
    4: "#FFFFFF",
    5: "#000000",
    6: "#FFFFFF"
  });
  var TECHNIQUE = Object.freeze({
    1: "\u9003\u3052",
    2: "\u5DEE\u3057",
    3: "\u307E\u304F\u308A",
    4: "\u307E\u304F\u308A\u5DEE\u3057",
    5: "\u629C\u304D",
    6: "\u6075\u307E\u308C"
  });
  var GRADE_CLASS = Object.freeze({
    1: Object.freeze({ name: "SG", cls: "grade-sg" }),
    2: Object.freeze({ name: "G1", cls: "grade-g1" }),
    3: Object.freeze({ name: "G2", cls: "grade-g2" }),
    4: Object.freeze({ name: "G3", cls: "grade-g3" }),
    5: Object.freeze({ name: "\u4E00\u822C", cls: "grade-general" })
  });
  globalThis.STADIUMS = STADIUMS;
  globalThis.CLASS_NAME = CLASS_NAME;
  globalThis.CLASS_COLOR = CLASS_COLOR;
  globalThis.BOAT_COLORS = BOAT_COLORS;
  globalThis.BOAT_TEXT = BOAT_TEXT;
  globalThis.TECHNIQUE = TECHNIQUE;
  globalThis.GRADE_CLASS = GRADE_CLASS;
})();

/* BUILD:CONTEXT_DOMAIN:END */
var COURSE_WIN_RATE={1:0.55,2:0.14,3:0.12,4:0.11,5:0.06,6:0.02};
var API_BASE='https://boatraceopenapi.github.io';
// F19: RPi serve_data 機能撤去（GitHub Pages 配信のみで運用）
// var LOCAL_RPI_URL=...; は削除済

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

// v2 (2026-05-24): FEATURE_DIM 12 → 24 拡張。既存 12 (index 0..11) は値維持で完全後方互換。
// v2 追加 (index 12..23) は 0 init → warmup 中は影響ゼロ、学習で発見させる。
// 旧 12 要素 weights を持つ既存ユーザは MIGRATIONS[3] で自動 padding (safe_storage.js)。
// FIX (2026-08-11): index 3 (courseNorm = course/6) を -4.0 → 0 に。
//   PB-11 で COURSE_LOG_PRIOR（全国コース別 1 着率の log）を logit に加算するように
//   したが、その前から存在した courseNorm の手書き重み -4.0 を残したため、コースの
//   主効果が二重計上されていた。実測: prior のコース間スプレッド 3.31 logit に対し
//   courseNorm が更に 3.33 logit を上乗せし合計 6.64（= オッズ比で実勢 27.5:1 の
//   約 28 倍）。荒天レースで L1 が 1 号艇を最下位と評価しても L2 が 0.96 を返す主因。
//   コースの主効果は prior が担い、courseNorm は 0 から学習で偏差を拾う設計にする。
//   既存ユーザーの学習済み重みは migration 4 で index 3 を 0 に戻す。
// 2026-11-30: 26 個とも、過去のレースで当てはめた値に替えた（それまでは手で置いた値 + 0）。
//   当てはめ: 2026-07-16〜11-28 の 6 艇そろった 20,678 レース。本番と同じ入力（その時点の期別成績・直近 45 日の場の成績・
//   直近の着順・上流の展示と気象）をアプリの実物の getL2Features に通した特徴量に、条件付きロジット
//   （オフセット = コースの事前分布 = l2Predict と同じ式、正則化 = 端末の学習と同じ強さ）を当てはめた。
//   当てはめ直す時は scripts/fit_l2_weights.mjs（features → fit。最後の行が、この配列）。
//   手で置いた値は、単独では検証期間の logloss 2.01（コース別 1 着率の表 1.36 より悪い）で、端末が数千レース学習するまで
//   予想を悪くしていた。入れたばかりの端末と長く使った端末の差を無くすのが目的（docs/BACKTEST.md「学習の層の最初の重み」）。
//   並びは src/utils/features.js の FEATURE_PIPELINE（末尾の 2 つ = 平均 ST・風の表）。0 の 3 つ = 潮 × コース
//   （値が届いていない）・対戦成績（端末ごとの値）・級のばらつき（レース内で同じ値）。小数 2 桁（標準誤差は 0.02〜0.14）。
// 2026-12-01: 重みは 1,144 個（特徴量の並びは src/utils/features.js の L2_DIM = 先頭 4 個 + 12 組 × 95 項目）。
// 2026-12-03: 1,468 個（1 組 122 項目。進入の動き 3・場の印 24 を足した）。
//   値は src/analysis/l2_weights.js（自動生成。scripts/fit_l2_weights.mjs fit-model の出力）が、読み込まれた時にこの配列へ入れる
//   （起動時に要る分 (critical) を重くしないため。予想は rest が読まれてから走る）。それまでは空。
//   当てはめ: 上流の 2018-01〜2026-11 の全レース（docs/BACKTEST.md「全データの集計 (form)」）。
var L2_INIT_WEIGHTS=[];
var L2_BIAS=0;

// PB-2: 学習則ハイパーパラメータ（LR decay + L2 正則化）
// 2026-11-30: 学習率を 0.05 / (1 + t/5000) → 0.0024 / (1 + t/100000) に下げた。配った重みは約 2 万レースで当てはめた値で、
//   端末の学習（t = その端末が学習したレース数。0 から）はその続き。それまでの速さ（0.01 前後）で学習を続けると、
//   検証期間の logloss は学習しない時より 0.0007 悪く、この速さなら 0.0002 良い（どちらも誤差の範囲。docs/BACKTEST.md）。
// 2026-12-01: 端末の学習は止めた（L2_LR0 = 0。learnFromResults は何もしない）。理由:
//   - 配った重みは、上流の約 9 年分・約 48 万レースで当てはめた値で、端末が数百レース学習しても良くならない
//     （2026-11-30 の検証でも、端末で学習した重みは、配った重みより少し悪かった）。
//   - 特徴量の半分は、毎晩配る集計 (data/db/form.json) から作る。端末が昨日のレースを学習する時には、集計にもう
//     そのレースの結果が入っているので、学習の特徴量に結果が混ざる（予想の時とは違う値になる）。
var L2_LR0       = 0;        // 学習率の初めの値（0 = 学習しない）
var L2_LR_TAU    = 100000;   // lr = LR0 / (1 + t/TAU)
var L2_LAMBDA    = 1e-4;     // L2 正則化係数（重み暴走防止）
var L2_KEY_LIMIT = 10000;    // learnedKeys 保持上限（古いキー切り捨て）

/* BUILD:SAFE_STORAGE:START */
"use strict";
(() => {
  // ../src/utils/safe_storage.js
  var FEATURE_DIM = 1468;
  var ERROR_BUF_MAX = 100;
  var STORAGE_KEYS = Object.freeze({
    SCHEMA_VERSION: "boatrace_schema_version",
    // P0-6: 互換性管理
    SETTINGS: "boatrace_settings",
    RACER_DB: "boatrace_racerDB",
    STADIUM_DB: "boatrace_stadiumDB",
    MOTOR_STATS: "boatrace_motorStats",
    EXHIBITION_STATS: "boatrace_exhibitionStats",
    PAIRWISE_DB: "boatrace_pairwiseDB",
    WEIGHTS: "boatrace_weights",
    // PB-1: L2 学習重み
    LEARNED: "boatrace_learned",
    // PB-1: 学習ガード
    TRAINSTEP: "boatrace_trainstep",
    // PB-2: LR decay 用
    FEATURE_STATS: "boatrace_featurestats",
    // PB-7: rolling stats
    PLATT: "boatrace_platt",
    // PB-6: Platt 校正
    HISTORY: "boatrace_history",
    DAILY: "boatrace_daily",
    // 2026-12-13: 日ごとの合計（履歴を消す前に足し込む。_rollupDaily）
    ERRORS: "boatrace_errors",
    // PC-6: エラーログ
    DIAG: "boatrace_diag",
    // PI 診断オーバーレイ
    NAV: "boatrace_nav"
    // P0-5: PWA 状態復元（sessionStorage 側）
  });
  function _isFiniteNum(v) {
    return typeof v === "number" && Number.isFinite(v);
  }
  function _validateRacerDBSample(value) {
    var ids = Object.keys(value);
    var sample = ids.slice(0, 50);
    for (var i = 0; i < sample.length; i++) {
      var r = value[sample[i]];
      if (!r || typeof r !== "object" || Array.isArray(r)) return false;
      if (r.courseStats && typeof r.courseStats === "object") {
        for (var c in r.courseStats) {
          var cs = r.courseStats[c];
          if (!cs || typeof cs !== "object") return false;
          if (cs.races != null && !_isFiniteNum(cs.races)) return false;
          if (cs.win != null && !_isFiniteNum(cs.win)) return false;
        }
      }
      if (r.classNum != null && !_isFiniteNum(r.classNum)) return false;
    }
    return true;
  }
  function _validateStadiumDBSample(value) {
    var sids = Object.keys(value).slice(0, 30);
    for (var i = 0; i < sids.length; i++) {
      var s = value[sids[i]];
      if (!s || typeof s !== "object") return false;
      if (s.courseWinRate && typeof s.courseWinRate === "object") {
        for (var c in s.courseWinRate) {
          var cw = s.courseWinRate[c];
          if (cw && typeof cw === "object") {
            if (cw.races != null && !_isFiniteNum(cw.races)) return false;
            if (cw.win != null && !_isFiniteNum(cw.win)) return false;
          }
        }
      }
    }
    return true;
  }
  function _validateLS(key, value) {
    if (value === null || value === void 0) return null;
    switch (key) {
      case "boatrace_settings":
        return typeof value === "object" && !Array.isArray(value) ? value : null;
      case "boatrace_racerDB":
        if (typeof value !== "object" || Array.isArray(value)) return null;
        if (Object.keys(value).length > 1e4) return null;
        if (!_validateRacerDBSample(value)) return null;
        return value;
      case "boatrace_stadiumDB":
        if (typeof value !== "object" || Array.isArray(value)) return null;
        if (Object.keys(value).length > 1e4) return null;
        if (!_validateStadiumDBSample(value)) return null;
        return value;
      case "boatrace_motorStats":
      case "boatrace_exhibitionStats":
      case "boatrace_pairwiseDB":
        if (typeof value !== "object" || Array.isArray(value)) return null;
        if (Object.keys(value).length > 1e4) return null;
        return value;
      case "boatrace_weights":
        if (!Array.isArray(value)) return null;
        const expectedLen = typeof L2_INIT_WEIGHTS !== "undefined" ? L2_INIT_WEIGHTS.length : 12;
        if (value.length !== expectedLen) return null;
        for (let i2 = 0; i2 < value.length; i2++) {
          if (!Number.isFinite(value[i2]) || Math.abs(value[i2]) > 1e3) return null;
        }
        return value;
      case "boatrace_history":
        if (!Array.isArray(value)) return null;
        return value.length > 5e4 ? value.slice(-1e3) : value;
      case "boatrace_daily":
        if (typeof value !== "object" || Array.isArray(value)) return null;
        if (!value.days || typeof value.days !== "object" || Array.isArray(value.days)) return null;
        if (Object.keys(value.days).length > 400) return null;
        for (const d in value.days) {
          const t = value.days[d];
          if (!/^\d{8}$/.test(d) || !t || typeof t !== "object" || !_isFiniteNum(t.total)) return null;
        }
        return value;
      case "boatrace_learned":
        if (typeof value !== "object" || Array.isArray(value)) return null;
        if (Object.keys(value).length > 5e4) return null;
        return value;
      case "boatrace_trainstep":
        return typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 1e10 ? value : null;
      case "boatrace_featurestats":
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        if (!Array.isArray(value.mean) || value.mean.length !== FEATURE_DIM) return null;
        if (!Array.isArray(value.m2) || value.m2.length !== FEATURE_DIM) return null;
        if (typeof value.n !== "number" || !Number.isFinite(value.n) || value.n < 0) return null;
        for (let i2 = 0; i2 < FEATURE_DIM; i2++) {
          if (!Number.isFinite(value.mean[i2]) || !Number.isFinite(value.m2[i2])) return null;
        }
        return value;
      case "boatrace_platt":
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        if (!Number.isFinite(value.a) || !Number.isFinite(value.b)) return null;
        if (Math.abs(value.a) > 10 || Math.abs(value.b) > 10) return null;
        return value;
      case "boatrace_platt_perstadium":
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        if (Object.keys(value).length > 30) return null;
        for (var sid in value) {
          var ps = value[sid];
          if (!ps || typeof ps !== "object") return null;
          if (!Number.isFinite(ps.a) || !Number.isFinite(ps.b)) return null;
          if (Math.abs(ps.a) > 10 || Math.abs(ps.b) > 10) return null;
        }
        return value;
      case "boatrace_isotonic":
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        if (!Array.isArray(value.points)) return null;
        if (value.points.length > 100) return null;
        for (var i = 0; i < value.points.length; i++) {
          var pt = value.points[i];
          if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
          if (pt.x < 0 || pt.x > 1 || pt.y < 0 || pt.y > 1) return null;
        }
        return value;
      default:
        return value;
    }
  }
  function _bootParseLS(key, fallback) {
    let raw;
    try {
      raw = localStorage.getItem(key);
      if (raw == null) return fallback;
      const v = JSON.parse(raw);
      const validated = _validateLS(key, v);
      if (validated === null && v !== null) {
        try {
          localStorage.setItem(key + "__corrupt_" + Date.now(), raw);
        } catch (_) {
        }
        try {
          localStorage.removeItem(key);
        } catch (_) {
        }
        console.warn("[boot] schema invalid, restored fallback:", key);
        return fallback;
      }
      return validated !== null ? validated : fallback;
    } catch (e) {
      console.warn("[boot] parse failed", key, e);
      try {
        if (raw) localStorage.setItem(key + "__corrupt_" + Date.now(), raw);
      } catch (_) {
      }
      return fallback;
    }
  }
  function safeParse(key, fallback) {
    let raw;
    try {
      raw = localStorage.getItem(key);
      if (raw == null) return fallback;
      const v = JSON.parse(raw);
      if (v === null || v === void 0) return fallback;
      const validated = _validateLS(key, v);
      if (validated === null) {
        try {
          localStorage.setItem(key + "__corrupt_" + Date.now(), raw);
        } catch (_) {
        }
        try {
          localStorage.removeItem(key);
        } catch (_) {
        }
        console.warn("[storage] schema invalid, restored fallback:", key);
        return fallback;
      }
      return validated;
    } catch (e) {
      console.warn("[storage] parse failed", key, e);
      try {
        if (raw) localStorage.setItem(key + "__corrupt_" + Date.now(), raw);
      } catch (_) {
      }
      return fallback;
    }
  }
  var _IDB_KEYS_LARGE_SET = {
    boatrace_racerDB: 1,
    boatrace_stadiumDB: 1,
    boatrace_pairwiseDB: 1,
    boatrace_motorStats: 1,
    boatrace_exhibitionStats: 1
  };
  function safeSet(key, value) {
    if (_IDB_KEYS_LARGE_SET[key] && typeof globalThis.idbPut === "function") {
      try {
        globalThis.idbPut(key, value);
      } catch (_) {
      }
      try {
        localStorage.removeItem(key);
      } catch (_) {
      }
      return true;
    }
    const s = typeof value === "string" ? value : JSON.stringify(value);
    try {
      localStorage.setItem(key, s);
      return true;
    } catch (e) {
      if (e && (e.name === "QuotaExceededError" || e.code === 22)) {
        try {
          const hist = JSON.parse(localStorage.getItem("boatrace_history") || "[]");
          if (hist.length > 1e3) {
            localStorage.setItem("boatrace_history", JSON.stringify(hist.slice(-1e3)));
            _rollupDaily(hist);
          }
          const keys = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.indexOf("bc_") === 0) keys.push(k);
          }
          keys.forEach(function(k) {
            try {
              localStorage.removeItem(k);
            } catch (_) {
            }
          });
          localStorage.setItem(key, s);
          try {
            reportError({ type: "warn", msg: "storage quota recovered by history trim", key });
          } catch (_) {
          }
          return true;
        } catch (_) {
        }
      }
      console.warn("[storage] set failed", key, e);
      try {
        reportError({ type: "error", msg: "storage set failed: " + (e && e.message || "unknown"), key });
      } catch (_) {
      }
      return false;
    }
  }
  var DAILY_KEY = "boatrace_daily";
  var DAILY_KEEP_DAYS = 60;
  function _historyDayTotals(history, betCount3, betCount2) {
    const unitBet = 100;
    const byDate = {};
    (Array.isArray(history) ? history : []).forEach(function(h) {
      if (!h || !h.date || !h.actual || !h.actual.length) return;
      let d = byDate[h.date];
      if (!d) {
        d = byDate[h.date] = { total: 0, hit3: 0, hit2: 0, races2: 0, anaRaces: 0, anaHits: 0, invest: 0, payout: 0 };
      }
      d.total++;
      const n3 = Array.isArray(h.trifecta_bets) ? h.trifecta_bets.length : betCount3;
      const n2 = Array.isArray(h.exacta_bets) ? h.exacta_bets.length : betCount2;
      d.invest += (n3 + n2) * unitBet;
      if (n2 > 0) d.races2++;
      if (h.trifecta_hit) {
        d.hit3++;
        d.payout += h.payout3 || 0;
      }
      if (h.exacta_hit) {
        d.hit2++;
        d.payout += h.payout2 || 0;
      }
      if (Array.isArray(h.ana_bets) && h.ana_bets.length > 0) {
        d.anaRaces++;
        d.invest += h.ana_bets.length * unitBet;
        if (h.ana_hit) {
          d.anaHits++;
          d.payout += h.ana_payout || 0;
        }
      }
    });
    return byDate;
  }
  function _readDaily() {
    try {
      const ok = _validateLS(DAILY_KEY, JSON.parse(localStorage.getItem(DAILY_KEY) || "null"));
      return ok ? Object.assign({}, ok.days) : {};
    } catch (_) {
      return {};
    }
  }
  function _rollupDaily(history) {
    try {
      if (!Array.isArray(history) || !history.length) return;
      const g = (
        /** @type {any} */
        globalThis
      );
      const st = g.settings || {};
      const pb = typeof g._parseBetCount === "function" ? g._parseBetCount : null;
      const add = _historyDayTotals(history, pb ? pb(st.betCount3, 10) : 10, pb ? pb(st.betCount2, 5) : 5);
      const days = _readDaily();
      let changed = false;
      for (const d in add) {
        const cur = days[d];
        if (cur && cur.total > add[d].total) continue;
        if (!cur || JSON.stringify(cur) !== JSON.stringify(add[d])) {
          days[d] = add[d];
          changed = true;
        }
      }
      const keys = Object.keys(days).sort();
      for (let i = 0; i < keys.length - DAILY_KEEP_DAYS; i++) {
        delete days[keys[i]];
        changed = true;
      }
      if (changed) localStorage.setItem(DAILY_KEY, JSON.stringify({ v: 1, days }));
    } catch (_) {
    }
  }
  function reportError(payload) {
    try {
      const raw = localStorage.getItem("boatrace_errors");
      let buf = [];
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) buf = parsed;
        } catch (_) {
        }
      }
      const entry = { ts: Date.now(), iso: (/* @__PURE__ */ new Date()).toISOString() };
      for (const k in payload) {
        if (Object.prototype.hasOwnProperty.call(payload, k)) entry[k] = payload[k];
      }
      buf.push(entry);
      if (buf.length > ERROR_BUF_MAX) buf = buf.slice(-ERROR_BUF_MAX);
      try {
        localStorage.setItem("boatrace_errors", JSON.stringify(buf));
      } catch (_) {
      }
    } catch (_) {
    }
  }
  var SCHEMA_KEY = "boatrace_schema_version";
  function _lsRemoveAll(keys) {
    keys.forEach(function(k) {
      try {
        localStorage.removeItem(k);
      } catch (_) {
      }
    });
  }
  var CURRENT_SCHEMA = 10;
  var MIGRATIONS = {
    // v1→v2: P0-3 で追加した kpiMode のデフォルト値を settings に流し込む
    2: function() {
      try {
        const raw = localStorage.getItem("boatrace_settings");
        const s = raw ? JSON.parse(raw) : {};
        if (s && typeof s === "object" && s.kpiMode == null) {
          s.kpiMode = "balanced";
          localStorage.setItem("boatrace_settings", JSON.stringify(s));
        }
      } catch (_) {
      }
    },
    // v2→v3 (2026-05-24): FEATURE_DIM 12 → 24 拡張に伴う localStorage 移行
    //   - boatrace_weights: 12 要素 → 24 要素 (新 12 weights = 0 init)
    //   - boatrace_featurestats: mean[12] / m2[12] → mean[24] / m2[24]
    //     mean は 0 padding、m2 は **1.0 padding** (z-score の divide by zero 防止 —
    //     学習が進むまで identity transform 同等に動作)
    //   既存 weights/stats が壊れない後方互換が最重要 (致命: R1/R2 リスク回避)
    3: function() {
      try {
        const wRaw = localStorage.getItem("boatrace_weights");
        if (wRaw) {
          const w = JSON.parse(wRaw);
          if (Array.isArray(w) && w.length === 12) {
            const newW = w.slice();
            for (let i = 0; i < 12; i++) newW.push(0);
            localStorage.setItem("boatrace_weights", JSON.stringify(newW));
          }
        }
      } catch (_) {
      }
      try {
        const fRaw = localStorage.getItem("boatrace_featurestats");
        if (fRaw) {
          const f = JSON.parse(fRaw);
          if (f && Array.isArray(f.mean) && f.mean.length === 12 && Array.isArray(f.m2) && f.m2.length === 12) {
            const newMean = f.mean.slice();
            const newM2 = f.m2.slice();
            for (let i = 0; i < 12; i++) {
              newMean.push(0);
              newM2.push(1);
            }
            localStorage.setItem(
              "boatrace_featurestats",
              JSON.stringify({
                mean: newMean,
                m2: newM2,
                n: f.n
              })
            );
          }
        }
      } catch (_) {
      }
    },
    // v3→v4 (2026-08-11): コース主効果の二重計上を解消。
    //   PB-11 で COURSE_LOG_PRIOR（全国コース別 1 着率の log）を logit に加算する
    //   ようにしたのに、courseNorm(特徴量 index 3 = course/6) の手書き重み -4.0 を
    //   残したため、コースだけで実勢の約 28 倍の確信度を出していた。学習済みの重みも
    //   同じ偏りを引き継いでいるので index 3 を 0 に戻し、以後は prior からの偏差として
    //   学習し直させる。他の次元は学習成果なので保持する。
    4: function() {
      try {
        const w = JSON.parse(localStorage.getItem("boatrace_weights") || "null");
        if (Array.isArray(w) && w.length >= 4) {
          w[3] = 0;
          localStorage.setItem("boatrace_weights", JSON.stringify(w));
        }
      } catch (_) {
      }
    },
    // v4→v5 (2026-11-20): L1 の確率変換を変更（L1_TEMPERATURE 15→25、コース事前分布 0→0.6）。
    //   保存済みの校正 (Platt / 場別 Platt / isotonic) は旧 L1 の確率に当てはめたもので、新しい確率に
    //   掛けるとかえって歪む。identity に戻し、新モデルの予想 (model_v=2) が溜まってから当てはめ直す。
    5: function() {
      _lsRemoveAll(["boatrace_platt", "boatrace_platt_perstadium", "boatrace_isotonic", "boatrace_calib_method"]);
    },
    // v5→v6 (2026-11-29): 風の採点を表に置き換え、展示が届く前の 1 号艇への加点を直した (MODEL_VERSION 3)。
    //   保存済みの校正は、直す前の確率に当てはめたものなので、v5 と同じく消す（model_v=3 の予想が溜まってから当てはめ直す）。
    6: function() {
      MIGRATIONS[5]();
    },
    // v6→v7 (2026-11-30): 学習の層 (L2) の最初の重みを、過去のレースで当てはめた値に替えた (MODEL_VERSION 4)。
    //   端末に保存してある重みは消し、配った重みから学習をやり直す（学習回数・特徴量の統計も 0 から）。理由:
    //     - 特徴量が 24 → 26 個になった（平均 ST・風の表）。
    //     - それまでの端末の学習は、Web Worker に選手 DB が届く前に走ることがあり、その時は選手のコース別成績などが
    //       空のまま重みを動かしていた（1 コースの艇を高く見すぎる重みになる。docs/history/2026-11-5.md）。
    //   校正も、直す前の確率に当てはめたものなので消す（v5 と同じ）。学習済みのレースの控え (boatrace_learned) は残す。
    7: function() {
      MIGRATIONS[5]();
      _lsRemoveAll(["boatrace_weights", "boatrace_trainstep", "boatrace_featurestats"]);
    },
    // v7→v8 (2026-12-01): 特徴量と重みの形を変えた (MODEL_VERSION 5。重み 26 → 1,144 個)。端末の学習は止めたので、
    //   保存してある重み・学習回数・特徴量の統計は使わない（消す）。校正も、前の確率に当てはめたものなので消す。
    //   履歴・設定・お気に入り・学習済みのレースの控えは残す。
    8: function() {
      MIGRATIONS[7]();
    },
    // v8→v9 (2026-12-03): 最後の段の「F / L の掛け算」を外した (MODEL_VERSION 6)。保存済みの校正は、掛け算のある確率に
    //   当てはめたものなので消す（v5 と同じ。model_v=6 の予想が溜まってから当てはめ直す）。ほかは残す。
    9: function() {
      MIGRATIONS[5]();
    },
    // v9→v10 (2026-12-03): 特徴量を 1 組 95 → 122 項目にした (MODEL_VERSION 7。重み 1,144 → 1,468 個。進入の動き・場の印)。
    //   v8 と同じく、保存してある重み・学習回数・特徴量の統計（長さが合わない）と、前の確率に当てはめた校正を消す。
    //   履歴・設定・お気に入り・学習済みのレースの控えは残す。
    10: function() {
      MIGRATIONS[7]();
    }
  };
  function _runMigrations() {
    let cur = 1;
    try {
      const raw = localStorage.getItem(SCHEMA_KEY);
      const v = raw ? parseInt(raw, 10) : 1;
      if (Number.isFinite(v) && v >= 1 && v <= 1e3) cur = v;
    } catch (_) {
    }
    if (cur >= CURRENT_SCHEMA) return;
    for (let v = cur + 1; v <= CURRENT_SCHEMA; v++) {
      const fn = MIGRATIONS[v];
      if (typeof fn === "function") {
        try {
          fn();
        } catch (e) {
          console.warn("[migrate] v" + v + " failed", e);
        }
      }
      try {
        localStorage.setItem(SCHEMA_KEY, String(v));
      } catch (_) {
      }
    }
  }
  globalThis._validateLS = _validateLS;
  globalThis._bootParseLS = _bootParseLS;
  globalThis.safeParse = safeParse;
  globalThis.safeSet = safeSet;
  globalThis._historyDayTotals = _historyDayTotals;
  globalThis._rollupDaily = _rollupDaily;
  globalThis.reportError = reportError;
  globalThis.ERROR_BUF_MAX = ERROR_BUF_MAX;
  globalThis._runMigrations = _runMigrations;
  globalThis.SCHEMA_KEY = SCHEMA_KEY;
  globalThis.CURRENT_SCHEMA = CURRENT_SCHEMA;
  globalThis.STORAGE_KEYS = STORAGE_KEYS;
})();

/* BUILD:SAFE_STORAGE:END */

// P0-6: スキーマバージョン migration を最優先で実行（safeParse 利用前）
try { if(typeof _runMigrations === 'function') _runMigrations(); } catch(_){}

// Path B B11 (2026-05-16): ストレージ自動クリーンアップ強化。
//   旧 Epic 28 は bc_* / cache_* のみ削除し、boatrace_history や racerDB の
//   肥大は手動 (緊急クリーンアップボタン) でしか解消できず、ユーザが「いっぱい」
//   状態で放置するケースが多発。本ブロックでは:
//     1. >3MB で bc_* / cache_* / corrupt / diag 削除 (旧 Epic 28 範囲)
//     2. >3.5MB で history を直近 500 件に自動 trim (旧仕様 1000 から削減)
//     3. >4MB で racerDB を直近 30 日アクティブ選手のみに圧縮
//     4. >4.5MB で stadiumDB も同様
//   いずれも保持優先順位: 設定 > 学習重み > 履歴 > DB > キャッシュ
//   完了後 boatrace_errors に diag_storage_autoclean を残す。
// Epic 28: localStorage 緊急クリーンアップ — 起動時に容量超過チェック
//   2MB 超で全 bc_* を強制削除（時間 cutoff 無関係）
//   旧仕様 (Epic 28a 4MB + 10分 expire) は programs (~1MB) が新規 fetch 直後でも
//   削除対象になり結局効果薄。Epic 28b で BC_MAX_BYTES=100KB を導入したため、
//   今後は小さい cache のみが保存される。既存の巨大 bc_* は強制削除で一掃。
try {
  var _lsBytes = 0;
  for(var _k in localStorage) _lsBytes += ((localStorage.getItem(_k)||'').length * 2);
  if(_lsBytes > 2 * 1024 * 1024){   // 2MB 超 (Epic 28b: 閾値を下げ早期介入)
    // Epic 28f: 容量超過時にキー別バイト数 TOP10 を console + reportError 両方に出力
    //   (スマホで DevTools が見えないユーザでも、設定画面のエラーログから確認可能)
    var _topKeys = [];
    for(var _kx=0;_kx<localStorage.length;_kx++){
      var _kn = localStorage.key(_kx);
      if(!_kn) continue;
      _topKeys.push({ k:_kn, b:(localStorage.getItem(_kn)||'').length*2 });
    }
    var _top10 = _topKeys.sort(function(a,b){return b.b-a.b}).slice(0,10);
    _top10.forEach(function(it){
      console.warn('[storage]   ' + (it.b/1024).toFixed(0) + ' KB - ' + it.k);
    });
    // boatrace_errors にも保存して設定画面 → エラーログから確認可能に
    try {
      if(typeof reportError === 'function') reportError({
        type: 'diag_storage_top10',
        msg: 'localStorage usage ' + (_lsBytes/1024/1024).toFixed(2) + 'MB top10',
        usage_mb: parseFloat((_lsBytes/1024/1024).toFixed(2)),
        top10: _top10.map(function(it){ return { key: it.k, kb: parseFloat((it.b/1024).toFixed(1)) }; }),
      });
    } catch(_){}
    console.warn('[storage] usage='+(_lsBytes/1024/1024).toFixed(2)+'MB — force-clearing bc_* / cache_* / br_* / corrupt');
    // Epic 28g: bc_* に加え cache_* (boatrace 以外のアプリが書いた汎用 cache キー) も削除
    //   ユーザログで cache_915902876 (439KB) cache_593280445 (436KB) 等が判明
    // Epic 28i (PR #41 統合): br_prog/br_res/br_prev (~2.1MB 観測) も削除対象に追加。
    //   現コードベースには存在しないキー (git 全履歴 0 ヒット)、同一 origin 上の
    //   別プロジェクト由来の孤児データと推定。boatrace_* は保護。
    var _bcRm = 0, _cacheRm = 0, _brRm = 0;
    var _bcK = [], _cacheK = [], _brK = [];
    for(var _i=0;_i<localStorage.length;_i++){
      var _kk = localStorage.key(_i);
      if(!_kk) continue;
      if(_kk.indexOf('bc_')===0) _bcK.push(_kk);
      else if(_kk.indexOf('cache_')===0) _cacheK.push(_kk);
      // br_ で始まり boatrace_ ではないキー (= 旧版 / 別アプリ由来の孤児)
      else if(_kk.indexOf('br_')===0 && _kk.indexOf('boatrace_')!==0) _brK.push(_kk);
    }
    _bcK.forEach(function(_kk){ try { localStorage.removeItem(_kk); _bcRm++; } catch(_){} });
    _cacheK.forEach(function(_kk){ try { localStorage.removeItem(_kk); _cacheRm++; } catch(_){} });
    _brK.forEach(function(_kk){ try { localStorage.removeItem(_kk); _brRm++; } catch(_){} });
    // diag / 破損キー も一掃
    try { localStorage.removeItem('boatrace_diag'); }catch(_){}
    var _corrK = [];
    for(var _j=0;_j<localStorage.length;_j++){
      var _ck = localStorage.key(_j);
      if(_ck && _ck.indexOf('__corrupt_') > 0) _corrK.push(_ck);
    }
    _corrK.forEach(function(_kk){ try{ localStorage.removeItem(_kk); }catch(__){} });
    console.warn('[storage] force-clear done: bc_*='+_bcRm+' cache_*='+_cacheRm+' br_*='+_brRm+' corrupt='+_corrK.length);
    try { if(typeof reportError === 'function') reportError({
      type: 'diag_storage_cleanup',
      msg: 'cleanup: bc_*='+_bcRm+' cache_*='+_cacheRm+' br_*='+_brRm+' corrupt='+_corrK.length,
      bc: _bcRm, cache_: _cacheRm, br_: _brRm, corrupt: _corrK.length,
    }); } catch(_){}
  }

  // Path B B11: 階層的自動クリーンアップ (bc_*/cache_* 削除後にまだ大きい場合)
  // localStorage 再計測
  var _lsAfter = 0;
  for(var _k2 in localStorage) _lsAfter += ((localStorage.getItem(_k2)||'').length * 2);
  var _trimmed = { history: 0, racer: 0, stadium: 0 };

  // Tier 2: >2.5MB なら history を 500 件に trim (Epic 28i: 3.5MB → 2.5MB に閾値引下げ)
  //   旧 3.5MB だと br_* 等の外部キーが居れば history が 1.7MB に達しても発動しなかった。
  //   2.5MB に下げて history 単体で trigger できるように。
  //   PR #41 統合: trim skip 理由の可視化 (diag_trim_skipped)
  if(_lsAfter > 2.5 * 1024 * 1024){
    var _trimReason = 'unknown';
    var _histLen = -1;
    try {
      var _hraw = localStorage.getItem('boatrace_history');
      if(!_hraw){
        _trimReason = 'no_history_key';
      } else {
        var _h = JSON.parse(_hraw);
        if(!Array.isArray(_h)){
          _trimReason = 'not_array';
        } else {
          _histLen = _h.length;
          if(_h.length > 500){
            _trimmed.history = _h.length - 500;
            localStorage.setItem('boatrace_history', JSON.stringify(_h.slice(-500)));
            // 2026-12-13: 消した日の合計は残す（日別成績の 30 日分。消した後に、手元の全件 _h から足し込む）
            if(typeof _rollupDaily === 'function') _rollupDaily(_h);
            _trimReason = 'trimmed';
          } else {
            _trimReason = 'len_under_500';
          }
        }
      }
    } catch(e){
      _trimReason = 'parse_error: ' + ((e&&e.message)||'unknown');
    }
    // 閾値に達したのに trim されなかったケースを可視化
    if(_trimmed.history === 0){
      try { if(typeof reportError === 'function') reportError({
        type: 'diag_trim_skipped',
        msg: 'history trim skipped at '+(_lsAfter/1024/1024).toFixed(2)+'MB: '+_trimReason,
        ls_mb: parseFloat((_lsAfter/1024/1024).toFixed(2)),
        history_len: _histLen,
        reason: _trimReason,
      }); } catch(_){}
    }
    _lsAfter = 0;
    for(var _k3 in localStorage) _lsAfter += ((localStorage.getItem(_k3)||'').length * 2);
  }

  // Tier 3: >4MB なら racerDB を 30 日以内にアクティブな選手のみに圧縮
  if(_lsAfter > 4 * 1024 * 1024){
    try {
      var _rraw = localStorage.getItem('boatrace_racerDB');
      if(_rraw){
        var _rdb = JSON.parse(_rraw);
        var _cutoff = new Date(Date.now()-30*86400000);
        var _cutoffStr = _cutoff.getFullYear()+('0'+(_cutoff.getMonth()+1)).slice(-2)+('0'+_cutoff.getDate()).slice(-2);
        var _kept = {};
        for(var _rid in _rdb){
          if((_rdb[_rid].lastUpdated||'') >= _cutoffStr){ _kept[_rid] = _rdb[_rid]; }
          else { _trimmed.racer++; }
        }
        localStorage.setItem('boatrace_racerDB', JSON.stringify(_kept));
      }
    } catch(_){}
    _lsAfter = 0;
    for(var _k4 in localStorage) _lsAfter += ((localStorage.getItem(_k4)||'').length * 2);
  }

  // Tier 4: >4.5MB なら stadiumDB も同様に
  if(_lsAfter > 4.5 * 1024 * 1024){
    try {
      var _sraw = localStorage.getItem('boatrace_stadiumDB');
      if(_sraw){
        var _sdb = JSON.parse(_sraw);
        var _scutoff = new Date(Date.now()-30*86400000);
        var _scutoffStr = _scutoff.getFullYear()+('0'+(_scutoff.getMonth()+1)).slice(-2)+('0'+_scutoff.getDate()).slice(-2);
        var _skept = {};
        for(var _sid2 in _sdb){
          if((_sdb[_sid2].lastUpdated||'') >= _scutoffStr){ _skept[_sid2] = _sdb[_sid2]; }
          else { _trimmed.stadium++; }
        }
        localStorage.setItem('boatrace_stadiumDB', JSON.stringify(_skept));
      }
    } catch(_){}
  }

  if(_trimmed.history > 0 || _trimmed.racer > 0 || _trimmed.stadium > 0){
    console.warn('[storage] auto-trim done: history='+_trimmed.history+' racer='+_trimmed.racer+' stadium='+_trimmed.stadium);
    try { if(typeof reportError === 'function') reportError({
      type: 'diag_storage_autoclean',
      msg: 'auto-trim: history='+_trimmed.history+' racer='+_trimmed.racer+' stadium='+_trimmed.stadium,
      trimmed: _trimmed,
    }); } catch(_){}
    // ユーザに toast (loadSettings が後で実行されるので、保存時点で済)
    try {
      var _ts = document.createElement('div');
      _ts.id = 'storage_autoclean_toast';
      _ts.setAttribute('role', 'status');
      _ts.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:#1976D2;color:#fff;padding:10px 16px;border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,0.3);z-index:9999;font-size:12px;max-width:90%;text-align:center';
      var _msg = 'ストレージ自動クリーンアップ:';
      if(_trimmed.history > 0) _msg += ' 古い履歴 '+_trimmed.history+' 件';
      if(_trimmed.racer > 0) _msg += ' / 選手 '+_trimmed.racer+' 件';
      if(_trimmed.stadium > 0) _msg += ' / 場 '+_trimmed.stadium+' 件';
      _msg += ' を削除しました';
      _ts.textContent = _msg;
      // DOM 構築前に呼ばれるので、DOMContentLoaded を待ってから挿入
      var _show = function(){
        if(!document.body) return setTimeout(_show, 100);
        document.body.appendChild(_ts);
        setTimeout(function(){ try { _ts.remove(); } catch(_){} }, 6000);
      };
      if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _show, {once:true});
      else _show();
    } catch(_){}
  }
} catch(_){ /* localStorage 全体不可なら諦め */ }

// Epic 13 (P1-B2): IndexedDB migration — LS の大型キーを IDB に移し、
//   in-memory racerDB / stadiumDB を IDB から読み直す（async、fire-and-forget）
//   起動時の同期 _bootParseLS は LS から読むため、IDB に既に移ってる場合は
//   再代入が必要。完了後にイベント発火。
(function _bootIdbMigrate(){
  // Epic 28e: rest 側関数のため typeof guard 必須 + polling で必ず実行
  function tryRun(retry){
    if(typeof idbMigrateFromLS !== 'function'){
      if(retry > 50){ console.warn('[idb] idbMigrateFromLS not loaded after 5s — IDB unavailable'); return; }
      setTimeout(function(){ tryRun(retry+1); }, 100);
      return;
    }
    var _idbAvail = capabilities.has('indexed_db');
    console.log('[idb] migrate start (IDB available='+_idbAvail+')');
    idbMigrateFromLS().then(function(res){
      var migN = ((res && res.migrated)||[]).length;
      var errN = ((res && res.errors)||[]).length;
      var dedN = ((res && res.deduped)||[]).length;   // Epic 28g: LS 重複削除数
      console.log('[idb] migrate done: migrated=' + migN + ' errors=' + errN + ' deduped=' + dedN);
      if(res && res.migrated && res.migrated.length){
        console.log('[idb]   migrated keys:', res.migrated.join(', '));
      }
      if(res && res.deduped && res.deduped.length){
        console.log('[idb]   deduped (LS 重複削除):', res.deduped.join(', '));
      }
      // Epic 28f: 結果を reportError に保存 (スマホで DevTools 不可なユーザ向け)
      // FIX (2026-05-22): 全 0 件 (avail=true, migrated=0, errors=0, deduped=0) は
      //   「やることなし」の正常状態であり報告不要。errN/migN/dedN のいずれかが >0、
      //   または IDB 不可の時のみ reportError する (boatrace_errors のノイズ削減)。
      try {
        var _shouldReport = errN > 0 || migN > 0 || dedN > 0 || !_idbAvail;
        if(_shouldReport && typeof reportError === 'function') reportError({
          type: 'diag_idb_migrate',
          msg: 'idb migrate: migrated=' + migN + ' errors=' + errN + ' deduped=' + dedN + ' (avail=' + _idbAvail + ')',
          idb_available: _idbAvail,
          migrated: (res && res.migrated) || [],
          deduped: (res && res.deduped) || [],
          errors: (res && res.errors) || [],
        });
      } catch(_){}
      return Promise.all([
        idbGet('boatrace_racerDB'),
        idbGet('boatrace_stadiumDB'),
        idbGet('boatrace_pairwiseDB'),
        idbGet('boatrace_motorStats'),
        idbGet('boatrace_exhibitionStats'),
      ]);
    }).then(function(arr){
      if(arr[0] && typeof arr[0] === 'object' && Object.keys(arr[0]).length > 0){
        try { racerDB = arr[0]; console.log('[idb] reloaded racerDB ('+Object.keys(arr[0]).length+' racers)'); } catch(_){}
      }
      if(arr[1] && typeof arr[1] === 'object' && Object.keys(arr[1]).length > 0){
        try { stadiumDB = arr[1]; console.log('[idb] reloaded stadiumDB ('+Object.keys(arr[1]).length+' stadiums)'); } catch(_){}
      }
      // Epic 28h: 残り 3 キーも IDB からメモリへ再ロード。
      //   safeSet が IDB ルーティングに変わったため、_bootParseLS は空 {} を返し
      //   in-memory に蓄積データが反映されない (= 学習リセット) のを防ぐ。
      if(arr[2] && typeof arr[2] === 'object' && Object.keys(arr[2]).length > 0){
        try { pairwiseDB = arr[2]; console.log('[idb] reloaded pairwiseDB ('+Object.keys(arr[2]).length+' pairs)'); } catch(_){}
      }
      if(arr[3] && typeof arr[3] === 'object' && Object.keys(arr[3]).length > 0){
        try { stadiumMotorStats = arr[3]; console.log('[idb] reloaded motorStats ('+Object.keys(arr[3]).length+' stadiums)'); } catch(_){}
      }
      if(arr[4] && typeof arr[4] === 'object' && Object.keys(arr[4]).length > 0){
        try { stadiumExhibitionStats = arr[4]; console.log('[idb] reloaded exhibitionStats ('+Object.keys(arr[4]).length+' stadiums)'); } catch(_){}
      }
    }).catch(function(e){
      var msg = (e && e.message) || 'unknown';
      console.warn('[idb] boot migrate/load failed:', msg);
      try { if(typeof reportError === 'function') reportError({ type:'diag_idb_failed', msg: msg }); } catch(_){}
    });
  }
  tryRun(0);
})();

// =====================================================================
// PI-fix: 診断オーバーレイ（iOS standalone PWA タップ不能問題の調査用）
//   - capture-phase で touchstart/touchend/click/pointerdown を全て記録
//   - タイトル「BOATRACE AI」(.logo) を 5 連打で debug overlay 表示
//   - リング 100 件、stadium-card 関連は別セクションで強調表示
//   - 「クリア」ボタンでバッファ初期化 → ノイズ無しの再採取が可能
// =====================================================================
(function(){
  var DIAG_MAX = 100;
  // Epic 28h: byte cap — 旧仕様は entry 数 100 のみで bounded、touchstart 等の
  //   ペイロードが大きいイベントが連発すると 27KB まで膨張していた
  //   (boatrace_diag が LS 全体の 1% を浪費)。古い entry から捨てて 10KB 以下に保つ。
  var DIAG_BYTES_MAX = 10 * 1024;
  var ring = [];
  function pushDiag(o){
    o.t = Date.now();
    ring.push(o);
    if(ring.length > DIAG_MAX) ring.shift();
    try {
      var s = JSON.stringify(ring);
      while(ring.length > 1 && s.length > DIAG_BYTES_MAX){
        ring.shift();
        s = JSON.stringify(ring);
      }
      localStorage.setItem('boatrace_diag', s);
    } catch(_){}
  }
  function targetInfo(t){
    if(!t || !t.tagName) return '<none>';
    var s = t.tagName.toLowerCase();
    if(t.id) s += '#'+t.id;
    if(t.className && typeof t.className==='string') s += '.'+t.className.split(/\s+/).slice(0,2).join('.');
    var card = t.closest && t.closest('.stadium-card');
    if(card){
      s += ' [card sid='+(card.getAttribute('data-sid')||'none')
        + ' onclick='+(card.hasAttribute('onclick')?'YES':'NO')
        + ' pe='+getComputedStyle(card).pointerEvents+']';
    }
    return s;
  }
  ['touchstart','touchend','click','pointerdown'].forEach(function(ev){
    document.addEventListener(ev, function(e){
      var t = e.target;
      var x = (e.touches && e.touches[0] ? e.touches[0].clientX :
               (e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientX : e.clientX)) || 0;
      var y = (e.touches && e.touches[0] ? e.touches[0].clientY :
               (e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientY : e.clientY)) || 0;
      var top = '';
      try{
        var el = document.elementFromPoint(x,y);
        if(el) top = el.tagName.toLowerCase()+(el.className?'.'+String(el.className).split(/\s+/)[0]:'');
      }catch(_){}
      pushDiag({ev:ev, tg:targetInfo(t), x:x|0, y:y|0, top:top,
        ostype:typeof openStadium, hasCtrl:!!(navigator.serviceWorker && navigator.serviceWorker.controller)});
    }, true);
  });
  var headerTaps = [];
  document.addEventListener('click', function(e){
    var hd = e.target.closest && e.target.closest('.logo');
    if(!hd) return;
    var now = Date.now();
    headerTaps = headerTaps.filter(function(t){ return now-t < 2000; });
    headerTaps.push(now);
    if(headerTaps.length >= 5){
      headerTaps = [];
      showDiagOverlay();
    }
  }, true);
  function showDiagOverlay(){
    if(document.getElementById('diagOverlay')) return;
    var dm = matchMedia('(display-mode: standalone)').matches;
    var sw = navigator.serviceWorker;
    var ctrl = sw && sw.controller;
    function rectOf(sel){
      var el = document.querySelector(sel);
      if(!el) return '<no '+sel+'>';
      var r = el.getBoundingClientRect();
      var cs = getComputedStyle(el);
      return sel+' rect='+(r.left|0)+','+(r.top|0)+' '+(r.width|0)+'x'+(r.height|0)
        +' pos='+cs.position+' z='+cs.zIndex+' pe='+cs.pointerEvents;
    }
    function elAt(x,y){
      try {
        var el = document.elementFromPoint(x,y);
        if(!el) return '@'+x+','+y+'=null';
        var s = el.tagName.toLowerCase();
        if(el.id) s += '#'+el.id;
        if(el.className && typeof el.className==='string') s += '.'+el.className.split(/\s+/).slice(0,2).join('.');
        var card = el.closest && el.closest('.stadium-card');
        if(card) s += ' [card sid='+(card.getAttribute('data-sid')||'none')+']';
        return '@'+x+','+y+'='+s;
      } catch(e){ return '@'+x+','+y+'=ERR:'+e.message; }
    }
    var W = window.innerWidth, H = window.innerHeight;
    var staticProbes = [
      rectOf('.logo'),
      rectOf('.header'),
      rectOf('#stadiumList'),
      'window:'+W+'x'+H,
      'topAt(card area): ' + elAt((W/2)|0, 400),
      'topAt(card area2):' + elAt(80, 400),
      'topAt(card area3):' + elAt((W-80)|0, 600),
      'topAt(logo area): ' + elAt(80, 80)
    ].join('\n');
    var summary = [
      'standalone:'+dm,
      'sw.controller:'+(ctrl?ctrl.scriptURL.split('/').slice(-1)[0]+' state='+ctrl.state:'NONE'),
      'openStadium:'+typeof openStadium,
      'cards:'+document.querySelectorAll('.stadium-card[data-sid]').length,
      'cards.onclick:'+document.querySelectorAll('.stadium-card[onclick]').length,
      'delegation:'+(typeof _setupStadiumDelegation),
      'UA:'+navigator.userAgent.slice(0,80)
    ].join('\n');
    function fmt(d){
      return new Date(d.t).toISOString().slice(11,19)+' '+d.ev+' '+d.tg+' @'+d.x+','+d.y+' top='+d.top+' os='+d.ostype;
    }
    var cardEvents = ring.filter(function(d){ return d.tg && d.tg.indexOf('[card')>=0; });
    var cardLines = cardEvents.length === 0
      ? '(NO STADIUM-CARD EVENTS — タップしても記録されていません)'
      : cardEvents.map(fmt).join('\n');
    var otherLines = ring.slice(-25).map(fmt).join('\n');
    var ov = document.createElement('div');
    ov.id = 'diagOverlay';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.95);color:#0f0;font:11px monospace;padding:12px;overflow:auto;z-index:2147483647;white-space:pre-wrap;-webkit-user-select:text;user-select:text';
    ov.textContent = '=== DIAG ===\n'+summary
      +'\n\n=== STATIC PROBES ===\n'+staticProbes
      +'\n\n=== STADIUM-CARD EVENTS ('+cardEvents.length+') ===\n'+cardLines
      +'\n\n=== ALL EVENTS (last 25 of '+ring.length+') ===\n'+otherLines;
    var close = document.createElement('button');
    close.textContent = '× 閉じる';
    close.style.cssText = 'position:fixed;top:10px;right:10px;background:#f00;color:#fff;border:0;padding:8px 14px;font:14px sans-serif;border-radius:6px;z-index:2147483648';
    close.onclick = function(){ ov.remove(); close.remove(); clearBtn.remove(); };
    var clearBtn = document.createElement('button');
    clearBtn.textContent = '🗑 クリア';
    clearBtn.style.cssText = 'position:fixed;top:10px;right:100px;background:#f80;color:#fff;border:0;padding:8px 14px;font:14px sans-serif;border-radius:6px;z-index:2147483648';
    clearBtn.onclick = function(){
      ring.length = 0;
      try { localStorage.removeItem('boatrace_diag'); }catch(_){}
      ov.remove(); close.remove(); clearBtn.remove();
      shareBtn.remove();
    };
    // L3 (Epic 8): 診断テキストを共有可能な形式で書出。
    //   iOS standalone PWA は DevTools 不可かつ AirDrop / メール送信に頼ることが多い。
    //   1) clipboard 書込 (失敗時は textarea で選択状態にして手動コピー可能に)
    //   2) data URL を新規 window で開いて長押し→「リンクをコピー」「メールで送信」を可能に
    var shareBtn = document.createElement('button');
    shareBtn.textContent = '📤 共有';
    shareBtn.style.cssText = 'position:fixed;top:10px;right:200px;background:#28a;color:#fff;border:0;padding:8px 14px;font:14px sans-serif;border-radius:6px;z-index:2147483648';
    shareBtn.onclick = function(){
      var diagText = ov.textContent || '';
      // 1) Web Share API（iOS PWA でも対応）
      if(navigator.share){
        navigator.share({
          title: 'BoatRace Oracle 診断',
          text: diagText.length > 8000 ? diagText.slice(0, 8000) + '\n... (truncated)' : diagText
        }).catch(function(){
          // user キャンセル等は無視
        });
        return;
      }
      // 2) clipboard fallback
      if(navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(diagText).then(function(){
          shareBtn.textContent = '✓ コピー済';
          setTimeout(function(){ shareBtn.textContent = '📤 共有'; }, 2000);
        }).catch(function(){
          showShareFallback();
        });
        return;
      }
      showShareFallback();
      function showShareFallback(){
        // 3) textarea で選択状態にして手動コピーを促す（iOS 古バージョン向け）
        var ta = document.createElement('textarea');
        ta.value = diagText;
        ta.style.cssText = 'position:fixed;top:60px;left:10px;right:10px;height:200px;z-index:2147483647;font:11px monospace';
        document.body.appendChild(ta);
        ta.focus(); ta.select();
        setTimeout(function(){ ta.remove(); }, 30000);
      }
    };
    document.body.appendChild(ov);
    document.body.appendChild(close);
    document.body.appendChild(clearBtn);
    document.body.appendChild(shareBtn);
  }
  globalThis.showDiagOverlay = showDiagOverlay;
})();

// PB-11: クラス不均衡対策 — 全国コース別 1着率を log prior としてロジットに加算
//        softmax(log_prior + w·x) で base rate に揃える Bayesian 風の初期化
var COURSE_LOG_PRIOR = [
  Math.log(COURSE_WIN_RATE[1]||0.55),
  Math.log(COURSE_WIN_RATE[2]||0.14),
  Math.log(COURSE_WIN_RATE[3]||0.12),
  Math.log(COURSE_WIN_RATE[4]||0.11),
  Math.log(COURSE_WIN_RATE[5]||0.06),
  Math.log(COURSE_WIN_RATE[6]||0.02)
];
// 2026-11-20: L1（ルールベース点数）→ 確率の変換パラメータ。
//   p_i ∝ exp(score_i / L1_TEMPERATURE + L1_COURSE_PRIOR_WEIGHT × COURSE_LOG_PRIOR[コース])
//   従来は exp(score/15) 固定で、1 コースと 6 コースの差が点数上 ~18 点 = logit ~1.2（~3.4 倍）にしか
//   ならず、実勢（1 着率 0.55 / 0.02 ≈ 27 倍）より大幅に弱かった。外枠の過大評価・1 号艇の過小評価が
//   バックテスト（10/05〜11/10, 5,354 レース）で「コース勝率表」に logLoss で負ける原因だった。
//   値は scripts/backtest_offline.mjs --fit-l1 で前半期間に当てはめ、後半期間で検証して決める
//   （docs/BACKTEST.md「L1 確率変換の当てはめ」）。worker にも WORKER_SHARED_CONSTANTS で転記。
//   当てはめ結果 (2026-11-20, 学習 10/05〜10/22 18 日 / 検証 10/23〜11/10 19 日、検証は選択に不使用):
//     現行 T=15 / 重み 0   : 検証 logLoss 1.3613（コース勝率表 1.3563 に負け）、ROI(確率順 10 点) 0.695
//     採用 T=25 / 重み 0.6 : 検証 logLoss 1.2732（勝率表との差 -0.083, 95%CI [-0.096, -0.069]）、ROI 0.752
//   市場（単勝オッズ）1.134 にはまだ届かない。
//   2026-11-30: 重みを 0.6 → 0.3 に当てはめ直した。上の当てはめは、選手のコース別成績 (racerDB.courseStats) が空の状態で
//     行っていた。本番では data/db/racerDB.json（期別成績）が起動時に入り、採点が「選手のコース別 1 着率 × 25」の枝を通るので、
//     コースの効果が二重に数えられ、1 コースの艇の確率が平均 0.69（実際の 1 着率 0.55）になっていた。
//     本番と同じ DB で当てはめた結果（学習 07/16〜09/30・検証 10/01〜11/28 8,734 レース。L1 だけの logloss）:
//       0.6 → 1.3096（1 コース 0.690）/ 0.3 → 1.2722（1 コース 0.582）。展示なしの点数でも 1.3050 → 1.2776。
//     番組表だけの予想 (predict_program.js) も、同じ式にした（それまでは exp(score/15) で事前分布なし）。
var L1_TEMPERATURE = 25;
var L1_COURSE_PRIOR_WEIGHT = 0.3;
// 予想の生成モデルの版。履歴 (boatrace_history) の model_v に記録し、校正の当てはめは
//   現行版の予想だけを使う（旧版の確率で fit した校正を新しい確率に掛けない）。
//   1 = 2026-11-20 より前（記録なし）、2 = L1 確率変換の当てはめ後、
//   3 = 2026-11-29: 風の採点を過去 3 年の集計の表に置き換え（wind_table.js）、展示が届く前のレースで 1 号艇に
//       展示の加点が付いていたのを直した（score_helpers.js の previewRanks）。保存済みの校正は schema v6 で消す。
//   4 = 2026-11-30: 学習の層 (L2) の最初の重みを当てはめた値に替え、平均 ST と風の表を足し（26 次元）、L1 との混ぜ方を固定し、
//       コースの事前分布の重みを 0.3 にした。保存済みの重み・校正は schema v7 で消す。
//   5 = 2026-12-01: 全データの集計 (data/db/form.json) を特徴量に足し、重みを「展示あり / 朝」×「コース」の 12 組で持つ形にした
//       （重み 1,144 個。上流の約 9 年分で当てはめ）。2 着・3 着の計算も同じ形。端末の学習は止めた。
//       保存済みの重み・校正は schema v8 で消す。
//   6 = 2026-12-03: 最後の段の「F / L の掛け算」（F 1 本 = 0.85 倍・F 2 本以上 = 0.75 倍・L あり = 0.95 倍）を外した
//       （L2 と L1 がすでに F・L を引いていて、二重になっていた）。F・L を持つ艇のいるレース（約 57%）で確率が変わる。
//       保存済みの校正は schema v9 で消す。
//   7 = 2026-12-03: 特徴量に、進入の動き（展示で枠と違うコースに入った艇がいるか・何艇か・この艇がどちらへ動いたか）と
//       場の印（24 場）を足した（1 組 95 → 122 項目・重み 1,468 個）。1 コースの艇を高く見すぎていた所（進入が動いた
//       レース・一部の場）を直す。保存済みの重み・校正は schema v10 で消す。
var MODEL_VERSION = 7;

// PB-7: 特徴量 z-score 正規化用 rolling 統計（Welford's online algorithm）
//   既定: mean=0, var=1 → z(x) ≈ x（identity）。学習が進むと真の z-score へ収束。
//   ENABLE_ZSCORE が true で初めて適用される（既存重みとの整合性のため既定 OFF）
var FEATURE_DIM = 1468;   // = L2_DIM（src/utils/features.js。先頭 4 個 + 12 組 × 122 項目）。test_l2_pretrained.js が同じ値か確かめる
// PJ Phase 致命バグ修正 (commit 55a3046) と同等の対処を再適用 (Epic 12 で再発したため)。
//   _initFeatureStats() は split_app.py により rest bundle 側へ MOVE されるため、
//   critical bundle の boot 時点 (rest 未 load) では ReferenceError → silent halt する。
//   よって critical の IIFE 内ではインラインリテラルで初期化する。
var _featureStats = (function(){
  var raw = _bootParseLS('boatrace_featurestats', null);
  if(raw && Array.isArray(raw.mean) && raw.mean.length===FEATURE_DIM
        && Array.isArray(raw.m2) && typeof raw.n==='number'){ return raw; }
  return { mean: new Array(FEATURE_DIM).fill(0), m2: new Array(FEATURE_DIM).fill(0), n: 0 };
})();
// _initFeatureStats は rest 側 utility として後方互換のため残置（呼出元 0 件、安全）

// PB-6: Platt scaling 係数 — 既定は a=1, b=0（identity = no calibration）
//   将来 _refitPlattCoeffs(history) で auto-tune
var _plattCoeffs = (function(){
  var raw = _bootParseLS('boatrace_platt', null);
  if(raw && Number.isFinite(raw.a) && Number.isFinite(raw.b)
        && Number.isFinite(raw.fittedAt)){ return raw; }
  return { a: 1.0, b: 0.0, fittedAt: 0, n: 0 };
})();

// 2026-05-24 (Tier 2): 場別 Platt 係数 — 各場 100 サンプル以上で個別校正
//   構造: { sid: { a, b, n, fittedAt }, ... }
//   _applyPlattCalibration(p, sid) が場別 → global の順で参照
var _plattCoeffsByStadium = (function(){
  var raw = _bootParseLS('boatrace_platt_perstadium', null);
  if(raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  return {};
})();

// 2026-05-24 (Tier 2): Isotonic 校正 breakpoints
//   構造: { points: [{x, y}, ...], fittedAt, n } | null
//   PAV (pool adjacent violators) で fit、apply 時は線形補間
var _isotonicCoeffs = (function(){
  var raw = _bootParseLS('boatrace_isotonic', null);
  if(raw && Array.isArray(raw.points) && raw.points.length >= 2) return raw;
  return null;
})();

// 2026-05-24 (Tier 2): 採用する校正手法 — 'platt' | 'isotonic' | 'none'
//   _chooseCalibrationMethod が held-out log loss で auto-select
//   既定 'platt' (従来挙動を維持)
var _calibrationMethod = (function(){
  try {
    var raw = localStorage.getItem('boatrace_calib_method');
    if(raw === 'platt' || raw === 'isotonic' || raw === 'none') return raw;
  } catch(_){}
  return 'platt';
})();

// PB-5: Stacking 重み — L2 が L1 logit を補正する係数
//   既定 γ=0 で stacking 無効（線形融合のみ）
//   STACKING_MODE='residual' のとき active
var _stackingGamma = 0.0;

// PC-3: 主要しきい値の集約（マジックナンバー撲滅、変更履歴の追跡性向上）
//       根拠: CLAUDE.md 修正履歴の Review 系 / X1 EV/Kelly 改善設計を参照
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

// ===============================================
// STATE (PRESERVED)
// ===============================================
var programData=null,previewData=null,resultData=null;
var oddsData=null,raceData=null;   // P3 L-17: oddsHistory 死コード削除
var currentStadium=null,currentRace=null;
// PF-2: _validateLS は BUILD:SAFE_STORAGE / MATH bundle で提供（旧 inline 削除）

// PF-2: _bootParseLS は BUILD:SAFE_STORAGE / MATH bundle で提供（旧 inline 削除）
var settings=_bootParseLS('boatrace_settings', {betCount3:10, betCount2:5, betCountAna:3, betMethod:'auto'});
var racerDB=_bootParseLS('boatrace_racerDB', {});
var stadiumDB=_bootParseLS('boatrace_stadiumDB', {});
// 2026-12-01: 選手・モーター・場の成績の集計（data/db/form.json。毎晩 scripts/build_form.mjs が進める）。
//   特徴量 (src/utils/features.js) が読む。届くまでは null（その間の予想は、ルールの採点 L1 だけで出す）。
var formDB=null;
// X2: 場別正規化用統計（モーター / 展示タイム）
var stadiumMotorStats=_bootParseLS('boatrace_motorStats', {});
var stadiumExhibitionStats=_bootParseLS('boatrace_exhibitionStats', {});
// X4: 潮汐データ（cron で 1日1回更新）
var tideData=null;
// オリジナル展示(各場サイトの一周/まわり足/直線、対応場のみ)。sid -> rno -> {waku -> {lap,turn,straight,ex}}
var _origExhibIndex={};
// オンデマンド対応場(ヘッダ駆動の col クラス表で _parseOrigExhibitionHtml が解析可能な場)。
//   ajax_yosou 系 11 場 + びわこ(11: 独自CMS modules/yosou/cyokuzen.php?kind=2 だが
//   表構造は col5-8=展示/一周/まわり足/直線 で同形式)。URL差は Worker 側で吸収。
var _OE_VENUES={5:1,6:1,8:1,9:1,10:1,13:1,14:1,18:1,19:1,20:1,21:1,11:1};
// 静的形式(別パーサ)でオンデマンド対応する場: 戸田(XML)/蒲郡(recomend htm)。
//   GHA 定時スクレイプの遅延を埋めるため、閲覧時に Worker 経由で最新を取得する。
var _OE_FMT={2:'toda',7:'gama',12:'suminoe',17:'miyajima',24:'omura',1:'kiryu',22:'kiryu',23:'kiryu',16:'kojima',4:'kyogi'};
var _oeLiveTried={};

// Worker プロキシ応答(各場 cyokuzen HTML)を DOMParser で解析 → {waku -> {ex/lap/turn/straight}}。
//   ヘッダ駆動(展示/一周/まわり足/直線 のラベルから列特定)で場ごとの列構成差を吸収。
function _parseOrigExhibitionHtml(html){
  try{
    var doc=new DOMParser().parseFromString(html,'text/html');
    var tables=doc.querySelectorAll('table'), target=null;
    for(var i=0;i<tables.length;i++){
      var tx=tables[i].textContent||'';
      // 直線は任意(徳山は 展示/一周/まわり足 のみ)。一周&まわり足 で表を特定。
      if(tx.indexOf('一周')>=0&&tx.indexOf('まわり足')>=0){target=tables[i];break;}
    }
    if(!target) return null;
    var LABELS={'展示':'ex_time','展示タイム':'ex_time','一周':'lap_time','まわり足':'turn_time','直線':'straight_time'};
    var colmap={}, trs=target.querySelectorAll('tr');
    for(var r=0;r<trs.length;r++){
      var ths=trs[r].querySelectorAll('th');
      for(var t=0;t<ths.length;t++){
        var lab=(ths[t].textContent||'').replace(/\s+/g,''), f=LABELS[lab];
        if(!f||colmap[f]) continue;
        var cls=(ths[t].className||'').split(/\s+/).filter(function(c){return /^col\d+$/.test(c);});
        if(cls.length) colmap[f]=cls[0];
      }
    }
    if(!(colmap.lap_time&&colmap.turn_time)) return null;  // 直線は任意
    var bymap={};
    for(var r2=0;r2<trs.length;r2++){
      var wtd=trs[r2].querySelector('td.waku'); if(!wtd) continue;
      var waku=parseInt((wtd.textContent||'').trim(),10);
      if(!(waku>=1&&waku<=6)) continue;
      var rec={racer_boat_number:waku};
      for(var f2 in colmap){
        var td=trs[r2].querySelector('td.'+colmap[f2]);
        var v=td?parseFloat((td.textContent||'').trim()):0;
        rec[f2]=(v>0)?v:0;
      }
      bymap[waku]=rec;
    }
    return Object.keys(bymap).length?bymap:null;
  }catch(e){ return null; }
}

// 戸田XML(record: teiban/ttime/rnd/cnr/str) → {waku -> {ex/lap/turn/straight}}。
function _parseTodaXml(xml){
  try{
    var doc=new DOMParser().parseFromString(xml,'application/xml');
    var recs=doc.querySelectorAll('record'); if(!recs.length) return null;
    var bymap={};
    for(var i=0;i<recs.length;i++){
      var g=function(t){var e=recs[i].querySelector(t);var v=e?parseFloat((e.textContent||'').trim()):0;return (v>0)?v:0;};
      var tb=recs[i].querySelector('teiban');
      var waku=tb?parseInt((tb.textContent||'').trim(),10):0;
      if(!(waku>=1&&waku<=6)) continue;
      bymap[waku]={racer_boat_number:waku,ex_time:g('ttime'),lap_time:g('rnd'),turn_time:g('cnr'),straight_time:g('str')};
    }
    return Object.keys(bymap).length?bymap:null;
  }catch(e){ return null; }
}
// 蒲郡 recomend(table.ta_recomend: cho_waku + ori_time×4[展示/一周/まわり足/直線]) → bymap。
function _parseGamagoriRecomendHtml(html){
  try{
    var doc=new DOMParser().parseFromString(html,'text/html');
    var tables=doc.querySelectorAll('table'), target=null;
    for(var i=0;i<tables.length;i++){
      var tx=tables[i].textContent||'';
      if(tx.indexOf('一周')>=0&&tx.indexOf('まわり足')>=0&&tx.indexOf('直線')>=0){target=tables[i];break;}
    }
    if(!target) return null;
    var bymap={}, trs=target.querySelectorAll('tr');
    for(var r=0;r<trs.length;r++){
      var wtd=trs[r].querySelector('td.cho_waku'); if(!wtd) continue;
      var waku=parseInt((wtd.textContent||'').trim(),10);
      if(!(waku>=1&&waku<=6)) continue;
      var ots=trs[r].querySelectorAll('td.ori_time');
      var val=function(n){var t=ots[n]?parseFloat((ots[n].textContent||'').trim()):0; return (t>0)?t:0;};
      bymap[waku]={racer_boat_number:waku,ex_time:val(0),lap_time:val(1),turn_time:val(2),straight_time:val(3)};
    }
    return Object.keys(bymap).length?bymap:null;
  }catch(e){ return null; }
}
// 住之江 yoso05RR(直前情報予想)→ bymap。時刻列 th が全て col10・枠セルが waku01.. の
//   ため col 駆動が効かない。ヘッダ th の並び(枠/選手名/体重/チルト/展示/一周/まわり足)から
//   位置を取り td を位置で読む(直線列なし)。
function _parseSuminoeYoso(html){
  try{
    var doc=new DOMParser().parseFromString(html,'text/html');
    var tables=doc.querySelectorAll('table'), target=null;
    for(var i=0;i<tables.length;i++){
      var tx=tables[i].textContent||'';
      if(tx.indexOf('一周')>=0&&tx.indexOf('まわり')>=0){target=tables[i];break;}
    }
    if(!target) return null;
    var trs=target.querySelectorAll('tr'), head=null;
    for(var r=0;r<trs.length;r++){
      var ths=trs[r].querySelectorAll('th');
      if(!ths.length) continue;
      var labels=[]; for(var t=0;t<ths.length;t++) labels.push((ths[t].textContent||'').replace(/\s+/g,''));
      if(labels.indexOf('枠')>=0){ head=labels; break; }
    }
    if(!head) return null;
    var iEx=head.indexOf('展示'), iLap=head.indexOf('一周'), iTurn=head.indexOf('まわり足'), iStr=head.indexOf('直線');
    if(iLap<0||iTurn<0) return null;
    var bymap={};
    for(var r2=0;r2<trs.length;r2++){
      var first=trs[r2].querySelector('td'); if(!first) continue;
      var m=/waku0*(\d+)/.exec(first.className||'');
      if(!m) continue;
      var waku=parseInt(m[1],10); if(!(waku>=1&&waku<=6)) continue;
      var tds=trs[r2].querySelectorAll('td');
      var v=function(n){var x=(n>=0&&n<tds.length)?parseFloat((tds[n].textContent||'').trim()):0; return (x>0)?x:0;};
      bymap[waku]={racer_boat_number:waku,ex_time:v(iEx),lap_time:v(iLap),turn_time:v(iTurn),straight_time:v(iStr)};
    }
    // スタート展示 ST も抽出(dl: dt=ST文字列, dd.boatN=艇番)。".10"→0.10/"F.03"→負(フライング)。
    //   boatrace.jp 直前情報が未取得でも ST/展示タイムを補完できる。
    var dls=doc.querySelectorAll('dl');
    for(var d=0;d<dls.length;d++){
      var dt=dls[d].querySelector('dt'), dd=dls[d].querySelector('dd');
      if(!dt||!dd) continue;
      var mb=/boat([1-6])/.exec(dd.className||''); if(!mb) continue;
      var bn=parseInt(mb[1],10); if(!bymap[bn]) continue;
      var st=(dt.textContent||'').trim();
      var sv=parseFloat(st.replace(/[^0-9.]/g,''));
      if(!isNaN(sv)) bymap[bn].st_time=(/f/i.test(st)?-sv:sv);
    }
    return Object.keys(bymap).length?bymap:null;
  }catch(e){ return null; }
}
// 大村(omurakyotei.jp /yosou/sp/syussou) → bymap。位置ベース: 枠/ST/展示タイム/一周/
//   まわり足/直線/チルト、枠セル waku{N}。ST も同表にあるため st_time も取得。
function _parseOmura(html){
  try{
    var doc=new DOMParser().parseFromString(html,'text/html');
    var tables=doc.querySelectorAll('table'), target=null;
    for(var i=0;i<tables.length;i++){
      var tx=tables[i].textContent||'';
      if(tx.indexOf('一周')>=0&&tx.indexOf('まわり')>=0&&tx.indexOf('ST')>=0){target=tables[i];break;}
    }
    if(!target) return null;
    var trs=target.querySelectorAll('tr'), head=null;
    for(var r=0;r<trs.length;r++){
      var ths=trs[r].querySelectorAll('th');
      if(!ths.length) continue;
      head=[]; for(var t=0;t<ths.length;t++) head.push((ths[t].textContent||'').replace(/\s+/g,''));
      break;
    }
    if(!head) return null;
    var find=function(lab){for(var i2=0;i2<head.length;i2++){if(head[i2].indexOf(lab)>=0) return i2;} return -1;};
    var iSt=find('ST'), iEx=find('展示'), iLap=find('一周'), iTurn=find('まわり足'), iStr=find('直線');
    if(iLap<0||iTurn<0) return null;
    var bymap={};
    for(var r2=0;r2<trs.length;r2++){
      var first=trs[r2].querySelector('td'); if(!first) continue;
      var m=/waku(\d+)/.exec(first.className||''); if(!m) continue;
      var waku=parseInt(m[1],10); if(!(waku>=1&&waku<=6)) continue;
      var tds=trs[r2].querySelectorAll('td');
      var v=function(n){var x=(n>=0&&n<tds.length)?parseFloat((tds[n].textContent||'').trim()):0; return (x>0)?x:0;};
      var rec={racer_boat_number:waku,ex_time:v(iEx),lap_time:v(iLap),turn_time:v(iTurn),straight_time:v(iStr)};
      if(iSt>=0&&iSt<tds.length){
        var stx=(tds[iSt].textContent||'').trim(), sv=parseFloat(stx.replace(/[^0-9.]/g,''));
        if(!isNaN(sv)) rec.st_time=(/f/i.test(stx)?-sv:sv);
      }
      bymap[waku]=rec;
    }
    return Object.keys(bymap).length?bymap:null;
  }catch(e){ return null; }
}
// 宮島 kaisai_reload.php 応答全文(####区切り)→ bymap。位置ベース: 一周/まわり足/直線 を
//   含む表を探し、ヘッダのラベル位置で列特定、各行の先頭付近 1-6 を枠として読む。
function _parseMiyajimaReload(html){
  try{
    var doc=new DOMParser().parseFromString(html,'text/html');
    var tables=doc.querySelectorAll('table'), target=null;
    for(var i=0;i<tables.length;i++){
      var tx=tables[i].textContent||'';
      if(tx.indexOf('一周')>=0&&(tx.indexOf('まわり足')>=0||tx.indexOf('回り足')>=0)&&tx.indexOf('直線')>=0){target=tables[i];break;}
    }
    if(!target) return null;
    var LAB={'展示':'ex_time','展示タイム':'ex_time','一周':'lap_time','まわり足':'turn_time','回り足':'turn_time','直線':'straight_time'};
    var trs=target.querySelectorAll('tr'), colidx=null;
    for(var r=0;r<trs.length;r++){
      var cs=trs[r].querySelectorAll('th,td'), found={};
      for(var c=0;c<cs.length;c++){
        var f=LAB[(cs[c].textContent||'').replace(/\s+/g,'')];
        if(f&&!(f in found)) found[f]=c;
      }
      if(('lap_time' in found)&&('turn_time' in found)&&('straight_time' in found)){ colidx=found; break; }
    }
    if(!colidx) return null;
    var bymap={}, seen={};
    for(var r2=0;r2<trs.length;r2++){
      var cells=trs[r2].querySelectorAll('td');
      if(cells.length<=colidx.straight_time) continue;
      var waku=null;
      for(var k=0;k<3&&k<cells.length;k++){
        var t2=(cells[k].textContent||'').trim();
        if(/^[1-6]$/.test(t2)){ waku=parseInt(t2,10); break; }
      }
      if(waku===null||seen[waku]) continue; seen[waku]=1;
      var v=function(f){var ix=colidx[f]; if(ix==null||ix<0||ix>=cells.length) return 0; var x=parseFloat((cells[ix].textContent||'').trim()); return (x>0)?x:0;};
      bymap[waku]={racer_boat_number:waku,ex_time:v('ex_time'),lap_time:v('lap_time'),turn_time:v('turn_time'),straight_time:v('straight_time')};
    }
    return Object.keys(bymap).length?bymap:null;
  }catch(e){ return null; }
}
// 桐生/福岡 ajax_cyokuzen.php 応答 → bymap。thead に (半周|一周)&まわり足&直線 を含む表を探し、
//   td.col1=枠 / td.col4=展示 / col5-1=半(一)周 / col5-2=まわり足 / col5-3=直線。展示前は col5-7
//   (データ無し merge セル)があるため時刻 0 のまま。col5-N が無ければ col4 の後ろ3セルにフォールバック。
//   桐生は「半周」を独自計測するが順位ベース加点に使うので lap_time に格納(Python parse_kiryu_cyokuzen と一致)。
//   唐津は 2026-12-06 から「展示タイム」のページ（yosou-tenjitime。Worker が取る）。表は同じ形で、
//   本体セルは col5/col6/col7（col4 の後ろ 3 セル）。展示前は「表示するデータがありません」の merge セル。
//   2026-12-06: 一周・まわり足・直線が 1 つも無い（展示前）時は null を返す。時刻 0 の表を入れると
//   _oeLiveTried が残り、展示の後に開き直しても取り直さず、一周・まわり足・直線が出ないままだった。
function _parseKiryu(html){
  try{
    var doc=new DOMParser().parseFromString(html,'text/html');
    var tables=doc.querySelectorAll('table'), target=null;
    for(var i=0;i<tables.length;i++){
      var head=tables[i].querySelector('thead'); if(!head) continue;
      var t=head.textContent||'';
      if(((t.indexOf('半周')>=0)||(t.indexOf('一周')>=0))&&t.indexOf('まわり足')>=0&&t.indexOf('直線')>=0){target=tables[i];break;}
    }
    if(!target) return null;
    var body=target.querySelector('tbody')||target;
    var trs=body.querySelectorAll('tr'), bymap={};
    var f=function(td){if(!td) return 0; var x=parseFloat((td.textContent||'').trim()); return (x>0)?x:0;};
    for(var r=0;r<trs.length;r++){
      var c1=trs[r].querySelector('td.col1'); if(!c1) continue;
      var waku=parseInt((c1.textContent||'').trim(),10);
      if(!(waku>=1&&waku<=6)) continue;
      var rec={racer_boat_number:waku,ex_time:f(trs[r].querySelector('td.col4')),lap_time:0,turn_time:0,straight_time:0};
      if(!trs[r].querySelector('td.col5-7')){
        var cells=[trs[r].querySelector('td.col5-1'),trs[r].querySelector('td.col5-2'),trs[r].querySelector('td.col5-3')];
        if(!cells[0]&&!cells[1]&&!cells[2]){
          var tds=trs[r].querySelectorAll('td'), idx=-1;
          for(var k=0;k<tds.length;k++){ if((' '+(tds[k].className||'')+' ').indexOf(' col4 ')>=0){idx=k;break;} }
          if(idx>=0) cells=[tds[idx+1]||null,tds[idx+2]||null,tds[idx+3]||null];
        }
        rec.lap_time=f(cells[0]); rec.turn_time=f(cells[1]); rec.straight_time=f(cells[2]);
      }
      bymap[waku]=rec;
    }
    return _oeHasLapTimes(bymap)?bymap:null;
  }catch(e){ return null; }
}
// bymap に一周・まわり足・直線の正の時刻が 1 つでもあるか（展示タイムだけの表は、まだ届いていない扱い）。
function _oeHasLapTimes(bymap){
  for(var k in bymap){
    var b=bymap[k];
    if(b&&((b.lap_time||0)>0||(b.turn_time||0)>0||(b.straight_time||0)>0)) return true;
  }
  return false;
}
// 児島 kyogi yoso05RR.htm → bymap。住之江と同じ kyogi 配信だがヘッダが 2 行
//   (枠/体重/チルト/展示タイム/オリジナル展示データ + 調整/一周/まわり足/直線)の変種。
//   データ行は td.waku0N + クラス無し位置ベース 7 セル(枠/体重/チルト/展示/一周/まわり足/直線)。
//   Python parse_kojima_yoso と同一ロジック(probe 2026-07-03 で実データ解析を実証済)。
function _parseKojima(html){
  try{
    var doc=new DOMParser().parseFromString(html,'text/html');
    var tables=doc.querySelectorAll('table'), bymap={};
    for(var i=0;i<tables.length;i++){
      var tx=tables[i].textContent||'';
      if(!(tx.indexOf('一周')>=0&&tx.indexOf('まわり足')>=0&&tx.indexOf('直線')>=0&&tx.indexOf('展示')>=0)) continue;
      var trs=tables[i].querySelectorAll('tr');
      for(var r=0;r<trs.length;r++){
        var first=trs[r].querySelector('td'); if(!first) continue;
        var m=/(?:^|\s)waku0*([1-6])(?:\s|$)/.exec(first.className||''); if(!m) continue;
        var tds=trs[r].querySelectorAll('td');
        if(tds.length<7) continue;   // 調整行(1セル)/出走選手一覧(6セル)を除外
        var waku=parseInt(m[1],10); if(bymap[waku]) continue;
        var f=function(n){var x=parseFloat((tds[n].textContent||'').trim()); return (x>0)?x:0;};
        bymap[waku]={racer_boat_number:waku,ex_time:f(3),lap_time:f(4),turn_time:f(5),straight_time:f(6)};
      }
      if(Object.keys(bymap).length) break;
    }
    return _oeHasAnyTime(bymap)?bymap:null;
  }catch(e){ return null; }
}
// bymap に正の時刻が 1 つでもあるか(展示前の全 0 は null 扱いにして後で再取得させる)。
function _oeHasAnyTime(bymap){
  for(var k in bymap){
    var b=bymap[k];
    if(b&&((b.ex_time||0)>0||(b.lap_time||0)>0||(b.turn_time||0)>0||(b.straight_time||0)>0)) return true;
  }
  return false;
}
// 平和島 kyogi yoso05RR.htm → bymap。kyogi 第三の変種(probe 2026-07-03)。
//   ヘッダは 枠/選手名/(空)/「1周」/「周り足」/直線(一周/まわり足と表記が違う)。
//   データ行は td.waku0N + 選手名 td + th「タイム」+ 時刻3セル(2行目は th「時速」で waku 無し)。
//   末尾 3 td を 1周/周り足/直線 として読む。展示タイム列は無い(boatrace.jp 側で取得)。
function _parseHeiwajima(html){
  try{
    var doc=new DOMParser().parseFromString(html,'text/html');
    var tables=doc.querySelectorAll('table'), bymap={};
    for(var i=0;i<tables.length;i++){
      var tx=tables[i].textContent||'';
      var hasLap=tx.indexOf('1周')>=0||tx.indexOf('一周')>=0;
      var hasTurn=tx.indexOf('周り足')>=0||tx.indexOf('まわり足')>=0;
      if(!(hasLap&&hasTurn&&tx.indexOf('直線')>=0)) continue;
      var trs=tables[i].querySelectorAll('tr');
      for(var r=0;r<trs.length;r++){
        var first=trs[r].querySelector('td'); if(!first) continue;
        var m=/(?:^|\s)waku0*([1-6])(?:\s|$)/.exec(first.className||''); if(!m) continue;
        var tds=trs[r].querySelectorAll('td');
        if(tds.length<5) continue;   // 時速行(3セル)や別表を除外
        var waku=parseInt(m[1],10); if(bymap[waku]) continue;
        var f=function(td){var x=parseFloat((td&&td.textContent||'').trim()); return (x>0)?x:0;};
        var n=tds.length;
        bymap[waku]={racer_boat_number:waku,ex_time:0,lap_time:f(tds[n-3]),turn_time:f(tds[n-2]),straight_time:f(tds[n-1])};
      }
      if(Object.keys(bymap).length) break;
    }
    return _oeHasAnyTime(bymap)?bymap:null;
  }catch(e){ return null; }
}
// 閲覧中レースのオリジナル展示を Worker 経由でオンデマンド取得 → index 更新 → 同レース閲覧中なら再描画。
function _loadOrigExhibitionLive(sid,rno){
  try{
    sid=parseInt(sid); rno=parseInt(rno);
    var fmt=_OE_VENUES[sid]?'ajax':(_OE_FMT[sid]||null);
    if(!fmt) return;
    var key=sid+'-'+rno;
    _dropOtherDay();
    if(_oeLiveTried[key]) return; _oeLiveTried[key]=true;
    var hd=(typeof todayStr==='function')?todayStr():'';
    if(!/^\d{8}$/.test(hd)) return;
    var base=(typeof WORKER_BASE!=='undefined'&&WORKER_BASE)?WORKER_BASE:'';
    if(!base) return;
    // 空振り(展示前/失敗)はガードを解除し、後で再オープン時に再取得できるようにする。
    //   展示は締切30-40分前に出るため、展示前に開いた後でも取りに行ける必要がある。
    var _retry=function(){ _oeLiveTried[key]=false; };
    fetch(base+'/orig-exhibition-proxy?jcd='+sid+'&race='+rno+'&hd='+hd,{cache:'no-store'})
      .then(function(r){return r.ok?r.text():null;})
      .then(function(html){
        if(!html){ _retry(); return; }
        var bymap=(fmt==='toda')?_parseTodaXml(html):(fmt==='gama')?_parseGamagoriRecomendHtml(html):(fmt==='suminoe')?_parseSuminoeYoso(html):(fmt==='miyajima')?_parseMiyajimaReload(html):(fmt==='omura')?_parseOmura(html):(fmt==='kiryu')?_parseKiryu(html):(fmt==='kojima')?_parseKojima(html):(fmt==='kyogi')?(_parseSuminoeYoso(html)||_parseKojima(html)||_parseHeiwajima(html)):_parseOrigExhibitionHtml(html);
        if(!bymap){ _retry(); return; }
        if(!_origExhibIndex[sid]) _origExhibIndex[sid]={};
        _origExhibIndex[sid][rno]=bymap;
        if(String(currentStadium)===String(sid)&&String(currentRace)===String(rno)&&typeof openRace==='function'){
          openRace(sid,rno);  // 再描画(predictRace も最新展示で再計算)。
        }
      }).catch(function(){ _retry(); });
  }catch(e){}
}
// === レース結果のオンデマンド取得 (2026-06-29) ===
//   bulk /api/results (openapi ベース + cron 補完) は GHA schedule 間引き + 無料枠
//   (20件/run・締切+360分窓) で夜のナイター場が処理しきれず、結果/払戻が「途中で
//   止まる」(成績の「払戻未取得」大量発生)。Worker /result-proxy で 1 レース単位に補完する。
var _resLiveTried={};
// 2026-08-11 FIX: 自動更新が効かない不具合。90 秒 poll の再描画条件は bulk
//   (programs/previews/results/odds) の updated_at だけを見ており、
//   /result-proxy・/beforeinfo-proxy・/odds-proxy でオンデマンドに届いたデータでは
//   キーが変わらず**再描画されなかった**。bulk は 1 日数回しか更新されないため、
//   実際に新しくなった結果が画面に出ず「更新ボタンを押さないと変わらない」状態だった。
//   オンデマンドで state が実際に改善したときに増やし、poll の再描画キーに混ぜる。
var _dRev=0;
var _resLiveAttempts={};   // レース毎の補完試行回数(無限リトライ防止)
var _RES_MAX_ATTEMPTS=30;   // 2026-07-05: 6 だと締切後~9分で尽き、払戻掲出(5-15分後)に届かないことがあった
var _resLiveLastAt={};        // レース毎の最終試行時刻(150秒間隔で無駄打ち抑制)
// 結果が「未確定」または「確定済だが払戻(3連単/2連単)が欠ける」なら補完対象。
//   成績は 3連単 と 2連単 の回収率を出すため、両方の払戻が揃って初めて完了とみなす
//   (「結果は反映済なのに払戻未取得」= 着順だけ先に来て払戻が遅延しているケースを拾う)。
function _isResultIncomplete(res){
  if(!res || !res.isFinished || !res.results || !res.results.length) return true;
  var rf=res.refund||{};
  var hasTri=Array.isArray(rf.trifecta) && rf.trifecta.length>0;
  var hasExa=Array.isArray(rf.exacta) && rf.exacta.length>0;
  return !(hasTri && hasExa);
}
// 既存 entry を新 entry で更新。新が払戻を持たず既存が持つ種別は退行させない。
function _mergeResultEntry(oldR, newR){
  if(!oldR) return newR;
  if(!newR) return oldR;
  var orf=oldR.refund||{}, nrf=newR.refund||{};
  var types=['trifecta','trio','exacta','quinella','quinella_place','win','place'];
  var merged={};
  for(var i=0;i<types.length;i++){
    var k=types[i], na=nrf[k], oa=orf[k];
    if(Array.isArray(na)&&na.length>0) merged[k]=na;
    else if(Array.isArray(oa)&&oa.length>0) merged[k]=oa;
    else merged[k]=na||oa||[];
  }
  newR.refund=merged; newR.payouts=merged;
  return newR;
}
// resultData の単調マージ (2026-07-05)。旧実装は 90 秒 poll 毎に
//   resultData=indexResults(rawR) と全置換しており、bulk(openapi/Worker KV)が
//   遅れていると /result-proxy でオンデマンド取得済みの確定結果が消え、
//   _resLiveTried ガードで再取得もされない=「結果が更新されない/巻き戻る」の主因。
//   ルール: 確定→未確定の巻き戻り禁止 / 払戻は _mergeResultEntry で退行禁止 /
//   bulk に無い今日の確定済みは温存(別日の残骸は day rollover で捨てる)。
function _mergeResultIndex(oldIdx, newIdx){
  if(!oldIdx) return newIdx;
  if(!newIdx) return oldIdx;
  var today=(typeof todayStr==='function')?todayStr():'';
  for(var sid in oldIdx){
    var st=oldIdx[sid];
    for(var rn in st){
      var o=st[rn];
      if(!o) continue;
      var n=newIdx[sid]&&newIdx[sid][rn];
      // 2026-12-08: 日付の違う行（日付が変わった後に残っている前の日の確定・中止）は引き継がない。引き継ぐと、まだ走って
      //   いない今日のレースが「確定」に見え（一覧の 的中 / ×）、締切前の保存も止まり、前の日の払戻が今日の行に混ざる。
      var od=String(o.race_date||'').replace(/-/g,''), nd=n?String(n.race_date||'').replace(/-/g,''):'';
      if(n && (od && nd ? od!==nd : (od && today && od!==today))) continue;
      if(n){
        if(o.isCancelled && !n.isFinished && !n.isCancelled){
          newIdx[sid][rn]=o;   // 中止を未確定で上書きしない
        } else if(o.isFinished && !n.isFinished){
          newIdx[sid][rn]=o;   // 確定済みを未確定で上書きしない(openapi の揺らぎ対策)
        } else {
          newIdx[sid][rn]=_mergeResultEntry(o,n);
        }
      } else if(o.isFinished){
        var rdate=String(o.race_date||'').replace(/-/g,'');
        if(!today || !rdate || rdate===today){   // 今日の確定分のみ温存
          if(!newIdx[sid]) newIdx[sid]={};
          newIdx[sid][rn]=o;
        }
      }
    }
  }
  return newIdx;
}
// bulk results の適用処理を 1 関数に集約 (2026-07-05)。critical(初期ロード/90秒poll)
//   からは typeof ガード経由で呼び、critical bundle にロジックを増やさない。
async function _applyResultsRaw(rawR){
  resultData=_mergeResultIndex(resultData,indexResults(rawR));
  _noteUpdatedAt(rawR.updated_at);
  _noteTodayDataFromRaw(rawR,'results');
  // 2026-12-08: 結果を端末の集計に入れる前に、締切を過ぎたレースの予想を締切の時点の情報で確定させる
  //   2026-12-09: 確定できなかった回 (LOCK_NOT_READY) は、結果を端末の集計に入れない（次の取得でやり直す）
  var _lk = await _lockDeadlinePredictions();
  if(_lk !== LOCK_NOT_READY){
    // 2026-11-20: 学習を DB 更新より先に行う。逆順だと学習時の特徴量（コース別成績・直近フォーム等）に
    //   当該レース自身の着順が入る（リーク）。learnFromResults は DB 適用済みのレースを学習しない。
    await learnFromResults();
    if(programData) updateDBFromResults(resultData, programData);
  }
  updateHistoryWithResults();
}
function _loadResultLive(sid,rno){
  try{
    sid=parseInt(sid); rno=parseInt(rno);
    if(!(sid>=1&&rno>=1)) return;
    var key=sid+'-'+rno;
    _dropOtherDay();
    if(_resLiveTried[key]) return; _resLiveTried[key]=true;
    _resLiveAttempts[key]=(_resLiveAttempts[key]||0)+1;
    _resLiveLastAt[key]=Date.now();
    var hd=(typeof todayStr==='function')?todayStr():'';
    if(!/^\d{8}$/.test(hd)) return;
    var base=(typeof WORKER_BASE!=='undefined'&&WORKER_BASE)?WORKER_BASE:'';
    if(!base || typeof indexResults!=='function') return;
    // 試行上限に達するまではガードを解除して後続 sweep で再取得を許す(払戻遅延対策)。
    //   上限超過後は tried=true のまま据え置き、CF への無駄打ちを止める。
    var _retry=function(){ if((_resLiveAttempts[key]||0) < _RES_MAX_ATTEMPTS) _resLiveTried[key]=false; };
    fetch(base+'/result-proxy?jcd='+sid+'&race='+rno+'&hd='+hd,{cache:'no-store'})
      .then(function(r){return r.ok?r.json():null;})
      .then(function(obj){
        if(obj && obj.race_cancelled){   // 2026-11-20: レース中止（取り直さない）
          var ci=indexResults({results:[obj]});
          if(!resultData) resultData={};
          if(!resultData[sid]) resultData[sid]={};
          if(ci&&ci[sid]&&ci[sid][rno]) resultData[sid][rno]=ci[sid][rno];
          return;
        }
        if(!obj || obj.pending || obj.race_technique_number==null){ _retry(); return; }
        var idx=indexResults({results:[obj]});
        var rr=idx&&idx[sid]&&idx[sid][rno];
        if(!rr||!rr.isFinished){ _retry(); return; }
        if(!resultData) resultData={};
        if(!resultData[sid]) resultData[sid]={};
        var prev=resultData[sid][rno];
        // 2026-12-08: 前の日の行（日付が変わった後に残っている分）とは混ぜない（払戻が混ざる）
        var _pdt=prev?String(prev.race_date||'').replace(/-/g,''):'', _rdt=String(rr.race_date||'').replace(/-/g,'');
        if(_pdt && _rdt && _pdt!==_rdt) prev=null;
        var beforeFin=!!(prev&&prev.isFinished);
        var beforePay=!!(prev&&prev.refund&&Array.isArray(prev.refund.trifecta)&&prev.refund.trifecta.length>0);
        resultData[sid][rno]=_mergeResultEntry(prev, rr);
        var cur=resultData[sid][rno];
        var afterPay=!!(cur.refund&&Array.isArray(cur.refund.trifecta)&&cur.refund.trifecta.length>0);
        // 着順は出たが払戻(3連単/2連単)が未掲載 → ガード解除して後の sweep で取り直す
        if(_isResultIncomplete(cur)) _retry();
        var improved=(cur.isFinished&&!beforeFin)||(afterPay&&!beforePay);
        // 2026-12-08: 結果を端末の集計に入れる前に、締切を過ぎたレースの予想を確定させる（_lockDeadlinePredictions）
        var _lk = (typeof _lockDeadlinePredictions==='function') ? _lockDeadlinePredictions() : null;
        return Promise.resolve(_lk).then(function(lk){
          // 2026-12-09: 確定できなかった回 (LOCK_NOT_READY) は、結果を端末の集計に入れない（後の取得でやり直す）
          try{ if(lk !== LOCK_NOT_READY && programData && typeof updateDBFromResults==='function') updateDBFromResults(resultData, programData); }catch(e){}
          try{ if(typeof updateHistoryWithResults==='function') updateHistoryWithResults(); }catch(e){}
          // 実際に改善した時(新規確定 or 払戻新着)だけ閲覧中レースを再描画
          if(improved) _dRev++;   // 一覧/トップは 90 秒 poll 側で再描画される
          if(improved && String(currentStadium)===String(sid)&&String(currentRace)===String(rno)&&typeof openRace==='function'){
            openRace(sid,rno);
          }
        });
      }).catch(function(){ _retry(); });
  }catch(e){}
}
// 締切を過ぎたのに結果/払戻が欠けるレースを古い順に最大 N 件だけオンデマンド補完。
//   bulk が止まっても背景で backlog を drain する。1 回 N 件に絞り CF CPU/サブリクエストを抑える。
function _sweepMissingResults(maxN){
  try{
    if(!programData) return;
    maxN=maxN||6;
    var now=Date.now();
    var cands=[];
    for(var sid in programData){
      var st=programData[sid];
      for(var rn in st){
        var p=st[rn], closed=p&&p.race_closed_at;
        if(!closed) continue;
        var m=/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(closed);
        if(!m) continue;
        var closeMs=Date.UTC(+m[1],+m[2]-1,+m[3],+m[4]-9,+m[5],+m[6]);
        if(now < closeMs+3*60000 || now > closeMs+360*60000) continue;  // 結果窓外
        if(!_isResultIncomplete((resultData&&resultData[sid]&&resultData[sid][rn])||null)) continue;
        var _rk=parseInt(sid)+'-'+parseInt(rn);
        if(_resLiveTried[_rk]) continue;
        if(Date.now()-(_resLiveLastAt[_rk]||0) < 150000) continue;   // 150秒間隔で再試行
        cands.push({sid:parseInt(sid),rno:parseInt(rn),closeMs:closeMs});
      }
    }
    cands.sort(function(a,b){return a.closeMs-b.closeMs;});   // 古い順 = 確定済の確率が高い
    for(var i=0;i<cands.length && i<maxN;i++) _loadResultLive(cands[i].sid, cands[i].rno);
  }catch(e){}
}
// === 直前情報(展示情報テーブル)のオンデマンド取得 (2026-06-30) ===
//   bulk /api/previews は朝の一斉展示で Worker cron が全場を覆いきれず、一部の場
//   (三国/唐津/児島 等)の「展示情報」テーブルが丸ごと出ない(テーブルは preview が
//   無いと描画されない)。Worker /beforeinfo-proxy で 1 レース単位に補完する。
var _pvLiveTried={};
var _pvLiveAttempts={};
var _PV_MAX_ATTEMPTS=30;
var _pvLiveLastAt={};
// preview が無い / boats に展示タイムが1つも無ければ補完対象。
function _isPreviewIncomplete(pv){
  if(!pv || !pv.boats) return true;
  for(var k in pv.boats){ if((pv.boats[k]&&pv.boats[k].racer_exhibition_time||0)>0) return false; }
  return true;
}
function _loadPreviewLive(sid,rno){
  try{
    sid=parseInt(sid); rno=parseInt(rno);
    if(!(sid>=1&&rno>=1)) return;
    var key=sid+'-'+rno;
    _dropOtherDay();
    if(_pvLiveTried[key]) return; _pvLiveTried[key]=true;
    _pvLiveAttempts[key]=(_pvLiveAttempts[key]||0)+1;
    _pvLiveLastAt[key]=Date.now();
    var hd=(typeof todayStr==='function')?todayStr():'';
    if(!/^\d{8}$/.test(hd)) return;
    var base=(typeof WORKER_BASE!=='undefined'&&WORKER_BASE)?WORKER_BASE:'';
    if(!base) return;
    var _retry=function(){ if((_pvLiveAttempts[key]||0) < _PV_MAX_ATTEMPTS) _pvLiveTried[key]=false; };
    // 2026-11-27: 締切時刻 (close=HHMM) を付ける。Worker は気象の計測時刻が締切前のものかを、これで確かめる
    //   （後から開いた 1R のページは「現在」の値を出すので、締切時刻が無いと気象は返らない）。
    var _pg=programData&&programData[sid]&&programData[sid][rno];
    var _cm=/ (\d{2}):(\d{2}):/.exec(String(_pg&&_pg.race_closed_at||''));
    fetch(base+'/beforeinfo-proxy?jcd='+sid+'&race='+rno+'&hd='+hd+(_cm?'&close='+_cm[1]+_cm[2]:''),{cache:'no-store'})
      .then(function(r){return r.ok?r.json():null;})
      .then(function(obj){
        // 2026-11-29: 展示の前（pending）でも、欠場の艇番が付いていれば取り込む（absent: [1]）。
        //   予想はこの印を見て欠場の艇を外す（score_helpers.js の raceAbsentBoats）。展示は後で取り直す。
        if(obj && obj.pending && Array.isArray(obj.absent) && _notePreviewAbsent(sid, rno, obj.absent)){
          _dRev++;
          if(String(currentStadium)===String(sid)&&String(currentRace)===String(rno)&&typeof openRace==='function'){
            openRace(sid,rno);
          }
        }
        if(!obj || obj.pending || !obj.boats){ _retry(); return; }
        if(!previewData) previewData={};
        if(!previewData[sid]) previewData[sid]={};
        var prev=previewData[sid][rno];
        // 2026-11-27: 応答に気象（race_wind など）が付いていれば取り込む（無ければ全部 0）
        var _wx=_pvWeather(obj);
        if(prev && prev.boats){
          // 既存(天候など)を保持しつつ、展示/ST/チルト等を埋める(値ありのみ上書き=退行防止)
          for(var bn in obj.boats){
            var s=obj.boats[bn];
            if(!prev.boats[bn]){ prev.boats[bn]=s; continue; }
            var d=prev.boats[bn];
            if((s.racer_exhibition_time||0)>0) d.racer_exhibition_time=s.racer_exhibition_time;
            if(s.racer_start_timing!=null) d.racer_start_timing=s.racer_start_timing;
            if(s.racer_course_number!=null) d.racer_course_number=s.racer_course_number;
            if(s.racer_tilt_adjustment!=null) d.racer_tilt_adjustment=s.racer_tilt_adjustment;
            if(s.racer_propeller) d.racer_propeller=s.racer_propeller;
            if(s.racer_parts_replaced) d.racer_parts_replaced=s.racer_parts_replaced;
            if(s.racer_adjust_weight!=null) d.racer_adjust_weight=s.racer_adjust_weight;
            if(s.racer_absent) d.racer_absent=true;   // 2026-11-29: 欠場の印
          }
          if(_wxAny(_wx)) prev.weather=_wx;
        } else {
          // 新規エントリ。downstream(predictRace)が weather を参照するため、気象が無くても weather を付ける。
          obj.weather=_wx;
          previewData[sid][rno]=obj;
        }
        _dRev++;   // 展示が入った = 一覧/詳細を再描画すべき
        // 展示が埋まったら相性の良い場はオリジナル展示も取りに行く
        if(typeof _loadOrigExhibitionLive==='function') _loadOrigExhibitionLive(sid,rno);
        if(String(currentStadium)===String(sid)&&String(currentRace)===String(rno)&&typeof openRace==='function'){
          openRace(sid,rno);
        }
      }).catch(function(){ _retry(); });
  }catch(e){}
}
// 今日 (JST) の "YYYY-MM-DD"（previews の race_date と同じ形）
function _todayIsoDate(){
  var t=(typeof todayStr==='function')?todayStr():'';
  return /^\d{8}$/.test(t) ? t.slice(0,4)+'-'+t.slice(4,6)+'-'+t.slice(6,8) : '';
}
// 2026-12-29: 取得したファイル・行の「対象日」が今日 (JST) でないか。朝の自動取得は、その日の番組表がまだ無いと前の日の
//   中身のまま updated_at だけを今の時刻にする（止まっていないことの監視用）ので、updated_at では中身の日付が分からない。
//   race_date は "YYYYMMDD" と "YYYY-MM-DD" の両方がある。無い時は updated_at の日付で見る（どちらも無ければ通す）。
function _isOtherDay(doc){
  var d=String(doc&&doc.race_date||'').replace(/-/g,'');
  if(!d && doc && doc.updated_at){
    var t=Date.parse(doc.updated_at);
    if(!isNaN(t)) d=new Date(t+9*3600000).toISOString().slice(0,10).replace(/-/g,'');
  }
  return !!d && d!==todayStr();
}
// 2026-12-29: アプリを開いたまま日付が変わったら、前の日の展示・オッズと「取得済み」の印を捨てる。残っていると、同じ場・
//   同じレース番号の今日のレースに前の日の値が出て、「取得済み」なので取り直しもされない。
//   （結果は _mergeResultIndex が日付を見て引き継がないので、ここでは触らない。締切後の保存がまだ使うことがある）
var _liveDay='';
function _dropOtherDay(){
  var d=todayStr();
  if(d===_liveDay) return;
  var first=!_liveDay;
  _liveDay=d;
  if(first) return;
  _origExhibIndex={}; _oeLiveTried={};
  _resLiveTried={}; _resLiveAttempts={}; _resLiveLastAt={};
  _pvLiveTried={}; _pvLiveAttempts={}; _pvLiveLastAt={};
  _liveOddsLastFetched={}; _liveOddsLastFull={};
  oddsData=null;
  var iso=_todayIsoDate();
  for(var sid in previewData||{}){
    for(var rn in previewData[sid]){
      if((previewData[sid][rn]||{}).race_date!==iso) delete previewData[sid][rn];
    }
  }
}
// 2026-11-29: 欠場の艇番 (list) を previewData に書く。新しく印を付けた艇があれば true。
//   その行がまだ無ければ、欠場の艇だけの行を作る（展示・気象は後から届いた分が足される）。
function _notePreviewAbsent(sid, rno, list){
  var changed=false;
  (list||[]).forEach(function(bn){
    bn=parseInt(bn);
    if(!(bn>=1&&bn<=6)) return;
    if(!previewData) previewData={};
    if(!previewData[sid]) previewData[sid]={};
    var row=previewData[sid][rno];
    if(!row) row=previewData[sid][rno]={race_stadium_number:sid,race_number:rno,race_date:_todayIsoDate(),boats:{},weather:_pvWeather({})};
    if(!row.boats) row.boats={};
    if(!row.boats[bn]) row.boats[bn]={racer_boat_number:bn};
    if(row.boats[bn].racer_absent!==true){ row.boats[bn].racer_absent=true; changed=true; }
  });
  return changed;
}
// 展示窓(締切-45分〜+15分)で展示情報が欠けるレースを締切が近い順に最大 N 件補完。
function _sweepMissingPreviews(maxN){
  try{
    if(!programData) return;
    maxN=maxN||6;
    var now=Date.now();
    var cands=[];
    for(var sid in programData){
      var st=programData[sid];
      for(var rn in st){
        var p=st[rn], closed=p&&p.race_closed_at;
        if(!closed) continue;
        var m=/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(closed);
        if(!m) continue;
        var closeMs=Date.UTC(+m[1],+m[2]-1,+m[3],+m[4]-9,+m[5],+m[6]);
        if(now < closeMs-45*60000 || now > closeMs+15*60000) continue;  // 展示窓外
        if(!_isPreviewIncomplete((previewData&&previewData[sid]&&previewData[sid][rn])||null)) continue;
        var _pk=parseInt(sid)+'-'+parseInt(rn);
        if(_pvLiveTried[_pk]) continue;
        if(Date.now()-(_pvLiveLastAt[_pk]||0) < 150000) continue;   // 150秒間隔で再試行
        cands.push({sid:parseInt(sid),rno:parseInt(rn),closeMs:closeMs});
      }
    }
    cands.sort(function(a,b){return a.closeMs-b.closeMs;});   // 締切が近い順
    for(var i=0;i<cands.length && i<maxN;i++) _loadPreviewLive(cands[i].sid, cands[i].rno);
  }catch(e){}
}
// 結果と直前情報の取りこぼしをまとめて補完(critical 側の呼出を 1 本化して bundle 予算を維持)。
function _sweepMissing(maxN){
  if(typeof _sweepMissingResults==='function') _sweepMissingResults(maxN);
  if(typeof _sweepMissingPreviews==='function') _sweepMissingPreviews(maxN);
}
// X6: 対戦相性 DB
var pairwiseDB=_bootParseLS('boatrace_pairwiseDB', {});
var l2weights=L2_INIT_WEIGHTS;   // 2026-12-01: 配った重みをそのまま使う（端末の学習は止めた。保存してある重みは読まない）
// PB-1: 学習済レースキーセット（同レース二重学習を防ぐ）。Set ではなく
//       JSON 互換の object 形式 { "20260504_22_1": 1, ... } で永続化
var l2learnedKeys=_bootParseLS('boatrace_learned', {});
// PB-2: 学習更新カウンタ（LR decay 用）
var l2trainStep=(function(){ var v=_bootParseLS('boatrace_trainstep', 0); return (typeof v==='number'&&Number.isFinite(v))?v:0; })();

// Epic 19: data-action delegation — CSP 'unsafe-inline' 撤去のための inline onclick 代替
//   各 button/element に data-action="xxx" を付与。capture phase で document が
//   ハンドリングし、ACTION_HANDLERS テーブルから関数を引いて呼び出す。
//   引数は data-arg-* （camelCase 化された dataset.argXxx）から取得する。
//   既存 inline onclick と並存可能（先に inline が動けば preventDefault されない）。
var ACTION_HANDLERS = {
  hardReload:              function(){ if(typeof hardReload==='function') hardReload(); },
  forceRefresh:            function(){ if(typeof forceRefresh==='function') forceRefresh(); },
  refreshOdds:             function(){ if(typeof refreshOdds==='function') refreshOdds(); },
  refreshThisRace:         function(){ if(typeof refreshThisRace==='function') refreshThisRace(); },
  openStadium:             function(el){ if(typeof openStadium==='function') openStadium(el.dataset.argSid); },
  openRace:                function(el){
    var sid = el.dataset.argSid, rn = el.dataset.argRn;
    // Phase 2 完遂続編: openRace は app-rest-detail.min.js (lazy chunk) にあるため、
    //   未 load なら _ensureRaceDetailChunk で動的 load してから呼出
    if (typeof openRace === 'function') return openRace(sid, rn);
    if (typeof _ensureRaceDetailChunk === 'function') {
      _ensureRaceDetailChunk().then(function(){
        if (typeof openRace === 'function') openRace(sid, rn);
      }).catch(function(){ /* silent: 次の click で再試行 */ });
    }
  },
  showPage:                function(el){ if(typeof showPage==='function') showPage(el.dataset.argPage); },
  showDetailTab:           function(el){ if(typeof _showDetailTab==='function') _showDetailTab(el.dataset.argTab); },
  setRacesView:            function(el){ if(typeof _setRacesView==='function') _setRacesView(el.dataset.argView); },
  toggleRaceWatched:       function(el){ if(typeof _toggleRaceWatched==='function') _toggleRaceWatched(el.dataset.argSid, el.dataset.argRn); },
  enableNotifyPermission:  function(){ if(typeof _enableNotifyPermission==='function') _enableNotifyPermission(); },
  toggleCOI:               function(){ if(typeof _toggleCOI==='function') _toggleCOI(); },
  closeApiHealthBanner:    function(){ var b=document.getElementById('apiHealthBanner'); if(b) b.style.display='none'; },
  runBacktest:             function(){ if(typeof runBacktest==='function') runBacktest(); },
  clearCache:              function(){ if(typeof clearCache==='function') clearCache(); },
  clearHistory:            function(){ if(typeof clearHistory==='function') clearHistory(); },
  rebuildDB:               function(){ if(typeof rebuildDB==='function') rebuildDB(); },
  resetWeights:            function(){ if(typeof resetWeights==='function') resetWeights(); },
  showErrorLog:            function(){ if(typeof showErrorLog==='function') showErrorLog(); },
  copyErrorLog:            function(){ if(typeof copyErrorLog==='function') copyErrorLog(); },
  clearErrorLog:           function(){ if(typeof clearErrorLog==='function') clearErrorLog(); },
  refitPlattCoefficients:  function(){ if(typeof refitPlattCoefficients==='function') refitPlattCoefficients(); },
  exportHistoryCSV:        function(){ if(typeof exportHistoryCSV==='function') exportHistoryCSV(); },
  runForwardChainNow:      function(){ if(typeof runForwardChainNow==='function') runForwardChainNow(); },
  saveSetting:             function(el){
    if(typeof saveSetting !== 'function') return;
    var key = el.dataset.argKey;
    var v = el.value;
    if(key === 'evMode') v = (v === 'true');
    else if(key === 'bankroll') v = parseInt(v, 10) || 10000;
    saveSetting(key, v);
  },
  changeLocale:            function(el){
    // Epic 22: 言語切替 — applyLocale で再翻訳、setLocale fallback で reload
    if(typeof applyLocale === 'function'){ applyLocale(el.value); }
    else if(typeof setLocale === 'function'){ setLocale(el.value); try { location.reload(); }catch(_){} }
  },
  shareLearnedWeights:     function(){ if(typeof _shareLearnedWeights==='function') _shareLearnedWeights(); },
  emergencyStorageCleanup: function(){
    // Epic 28: 容量緊急解放 — bc_* / __corrupt_* / diag を全削除し、history も上限超なら trim
    if(!confirm('localStorage の bc_* (API キャッシュ) / 破損キー / 診断ログを全て削除します。\n履歴 / 学習データ / 設定は保持されます。よろしいですか？')) return;
    var bcN=0, coN=0;
    var ks=[];
    for(var i=0;i<localStorage.length;i++){
      var k=localStorage.key(i);
      if(k && (k.indexOf('bc_')===0 || k.indexOf('__corrupt_')>0)) ks.push(k);
    }
    ks.forEach(function(k){
      try{
        if(k.indexOf('bc_')===0) bcN++; else coN++;
        localStorage.removeItem(k);
      }catch(_){}
    });
    try { localStorage.removeItem('boatrace_diag'); }catch(_){}
    // history を 1000 件に強制 trim
    var hN=0;
    try {
      var raw = localStorage.getItem('boatrace_history');
      if(raw){
        var hist = JSON.parse(raw);
        if(Array.isArray(hist) && hist.length > 1000){
          var newHist = hist.slice(-1000);
          localStorage.setItem('boatrace_history', JSON.stringify(newHist));
          hN = hist.length - 1000;
        }
      }
    } catch(_){}
    var lsBytes=0; for(var kk in localStorage) lsBytes += ((localStorage.getItem(kk)||'').length*2);
    alert('解放完了: bc_*=' + bcN + ' / 破損=' + coN + ' / history trim=' + hN
          + '\n現在使用率: ' + (lsBytes/1024/1024).toFixed(2) + ' / 5 MB');
    if(typeof loadSettings==='function') loadSettings();
  },
};

// Epic 24: 真の FL endpoint via GitHub Issues opt-in upload
//   1. クライアント自身の L2 重みに DP noise を加算
//   2. payload を encode して新規 Issue 作成 URL を生成
//   3. ユーザが github.com で内容確認 → submit (opt-in)
//   4. .github/workflows/aggregate-fl-uploads.yml が parse → data/db/fl_uploads/ に保存
//   5. 週次 compute_community_weights.py が aggregate に取り込む
function _shareLearnedWeights(){
  if(!Array.isArray(l2weights) || l2weights.length === 0){
    alert('学習データが不足しています（まず予想を続けて学習を蓄積してください）');
    return;
  }
  if(typeof buildDPGradient !== 'function'){
    alert('DP gradient ヘルパが未ロードです（rest bundle 待ち）');
    return;
  }
  var T = Math.max(1, l2trainStep || 100);
  var dp = (typeof estimateDPParams === 'function') ? estimateDPParams(1.0, 1e-5, T) : { sigma: 0.1 };
  var dpWeights = buildDPGradient(l2weights, { maxNorm: 5.0, sigma: dp.sigma });
  var payload = {
    schema: 'br_fl_upload_v1',
    feature_dim: 12,
    feature_version: 1,
    weights: dpWeights.map(function(w){ return Math.round(w * 1000) / 1000; }),
    n_steps: T,
    dp: { epsilon: 1.0, delta: 1e-5, sigma: Math.round(dp.sigma * 1000) / 1000 },
    submitted_at: new Date().toISOString()
  };
  var body = '## FL Gradient Upload (DP-noised)\n\n'
    + '<!-- Do not edit. This issue is auto-parsed by .github/workflows/aggregate-fl-uploads.yml -->\n\n'
    + '```json\n' + JSON.stringify(payload, null, 2) + '\n```\n\n'
    + '_Submitted from BoatRace Oracle PWA. DP epsilon=' + payload.dp.epsilon + '._';
  var title = 'fl-gradient-upload: ' + payload.submitted_at.slice(0, 10);
  var url = 'https://github.com/inotaka1979/boatrace-ai/issues/new'
    + '?title=' + encodeURIComponent(title)
    + '&body=' + encodeURIComponent(body)
    + '&labels=' + encodeURIComponent('fl-gradient-upload');
  var preview = JSON.stringify(payload.weights.slice(0, 3)) + '... (12次元)';
  if(confirm('学習結果を匿名で共有しますか？\n\nDP noise 適用済 (sigma=' + payload.dp.sigma + ')、'
           + '個人特定不可な集約用途のみ使用されます。\n\n重み prefix: ' + preview)){
    try { window.open(url, '_blank'); }
    catch(e){ alert('Issue 作成 URL を開けませんでした: ' + e.message); }
  }
}

function _setupActionDelegation(){
  if(window._actionDelegationInstalled) return;
  window._actionDelegationInstalled = true;
  document.addEventListener('click', function(e){
    var el = e.target;
    var depth = 0;
    while(el && el !== document.documentElement && depth < 8){
      var act = el.dataset && el.dataset.action;
      if(act && ACTION_HANDLERS[act]){
        try { ACTION_HANDLERS[act](el, e); }
        catch(err){ console.error('[action]', act, err); }
        return;
      }
      el = el.parentElement;
      depth++;
    }
  }, true); // capture phase で確実に拾う（iOS standalone PWA で bubble が止まる事例対策）
  // change イベントも処理（select/input の data-action 用）
  document.addEventListener('change', function(e){
    var el = e.target;
    if(!el || !el.dataset) return;
    var act = el.dataset.action;
    if(act && ACTION_HANDLERS[act]){
      try { ACTION_HANDLERS[act](el, e); }
      catch(err){ console.error('[action change]', act, err); }
    }
  }, true);
}
// PJ Phase 致命バグ再発防止: split_app.py により _setupActionDelegation 等は rest bundle
//   側に MOVE される → critical の boot 時点では未定義 → ReferenceError → silent halt。
//   よって polling で typeof チェックしながら確実に rest load 完了後に呼ぶ。
(function _bootRetry(){
  var n = 0;
  function tick(){
    n++;
    var ok = (typeof _setupActionDelegation === 'function');
    if(ok){
      try { _setupActionDelegation(); } catch(_){}
      return;
    }
    if(n < 50) setTimeout(tick, 100); // 5 秒上限
  }
  tick();
})();

// Epic 19: font 等の async stylesheet の onload="this.media='all'" は CSP unsafe-inline
//   依存。代替として data-csp-onload-media を見て JS で listener を attach する。
//   既に load 済（link.sheet が truthy）なら即時適用 → race condition 回避。
//   try/catch で test VM 等の document.querySelectorAll 不在環境でも安全。
try {
  (function _setupCSPOnloadShim(){
    function applyAll(){
      if(typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
      var links = document.querySelectorAll('link[data-csp-onload-media]');
      for(var i=0;i<links.length;i++){
        (function(l){
          var target = l.getAttribute('data-csp-onload-media') || 'all';
          function flip(){ try { l.media = target; } catch(_){} }
          if(l.sheet){ flip(); return; }
          l.addEventListener('load', flip, { once: true });
          l.addEventListener('error', function(){ /* 失敗は無視、システムフォントが使われる */ }, { once: true });
        })(links[i]);
      }
    }
    if(typeof document !== 'undefined' && document.readyState === 'loading'){
      document.addEventListener('DOMContentLoaded', applyAll, { once: true });
    } else {
      applyAll();
    }
  })();
} catch(_){ /* test 環境等で document が不完全な場合は no-op */ }

// Epic 18 (P2-7): SharedArrayBuffer ヘルパ — crossOriginIsolated 環境でのみ動作
//   Worker への state 転送を構造化複製（〜50ms）から SAB（〜0ms）に置換するための土台。
//   COI は opt-in（URL ?coi=1 が付いた navigation のみ SW が COOP/COEP を inject）。
//   外部リソース (font/CDN) の CORP 対応を確認するため段階展開。
function _isSABAvailable(){
  return capabilities.has('shared_array_buffer');
}
function _toggleCOI(){
  // 現在 ?coi=1 が付いていなければ付けて reload、付いていれば削除して reload
  try {
    var u = new URL(location.href);
    if(u.searchParams.get('coi') === '1'){
      u.searchParams.delete('coi');
      sessionStorage.removeItem('_coi_reloaded');
      alert('SAB 実験モードを OFF にして再読込します');
    } else {
      u.searchParams.set('coi', '1');
      alert('SAB 実験モードを ON にして再読込します。フォントやアイコンが崩れる場合は OFF に戻してください。');
    }
    location.href = u.toString();
  } catch(e){
    alert('再読込に失敗: ' + e.message);
  }
}
function _refreshCOIStatus(){
  var el = document.getElementById('coiStatus');
  if(!el) return;
  var coi = capabilities.has('cross_origin_isolated');
  var sab = _isSABAvailable();
  var qsCoi = false;
  try { qsCoi = (new URLSearchParams(location.search)).get('coi') === '1'; } catch(_){}
  el.textContent = coi ? ('✓ 有効 (SAB ' + (sab ? '可' : '不可') + ')')
                   : qsCoi ? '読込中...'
                   : 'OFF';
  el.style.color = coi ? 'var(--success)' : 'var(--text-sub)';
}
function _packStringToSAB(str){
  if(!_isSABAvailable() || typeof str !== 'string') return null;
  try {
    var enc = new TextEncoder().encode(str);
    var sab = new SharedArrayBuffer(enc.byteLength);
    new Uint8Array(sab).set(enc);
    return { sab: sab, length: enc.byteLength };
  } catch(e){
    console.warn('[SAB] pack failed:', e);
    return null;
  }
}
// 起動ログで COI 状態を可視化
try {
  console.log('[Epic18] crossOriginIsolated=' + capabilities.has('cross_origin_isolated')
    + ' SABAvailable=' + capabilities.has('shared_array_buffer'));
} catch(_){}

// Tier 3 (2026-05-24): GBDT model loader — data/db/gbdt_model.json を取得
//   src/analysis/gbdt_runtime.js (analysis 層) は no-fetch-in-analysis 規約のため、
//   IO は app.js 側に置く (community_weights と同じパターン)。
//   結果は globalThis._gbdtModel に格納 → _blendGBDTPrediction が参照。
var _gbdtModel = null;
async function loadGBDTModel(){
  try {
    var resp = await fetch('data/db/gbdt_model.json?t=' + Date.now(), { cache: 'no-store' });
    if(!resp.ok) return null;
    var json = await resp.json();
    if(!json || json.schema !== 'br_gbdt_v1') return null;
    // 2026-11-30: 木が 1 本も無いモデル（学習 0 件の置き場。今の data/db/gbdt_model.json）は、何も言わずに使わない。
    //   特徴量が 26 個になり、置き場の feature_dim (24) と合わないので、そのままだと起動のたびに警告が出る。
    if(!Array.isArray(json.trees) || json.trees.length === 0) return null;
    if(json.feature_dim !== FEATURE_DIM){
      console.warn('[gbdt] feature_dim mismatch — ignoring model', json.feature_dim, '!=', FEATURE_DIM);
      return null;
    }
    _gbdtModel = json;
    return json;
  } catch(e) {
    console.warn('[gbdt] load failed:', e);
    return null;
  }
}

// Epic 17 (P2-6) + Epic 21: 階層的 federated learning — global + per-stadium 重みを blend
//   起動時に data/db/community_weights.json を取得し、in-memory に保持
//   predictRace 時に sid を見て stadium_weights が利用可能なら 3 段 blend（self/stadium/global）
var _communityWeightsCache = null;
function _blendCommunityWeights(){
  fetch('data/db/community_weights.json?_=' + Date.now(), { cache: 'no-store' })
    .then(function(r){ if(!r.ok) throw new Error('no community'); return r.json(); })
    .then(function(cw){
      if(!cw || !Array.isArray(cw.weights) || cw.weights.length !== L2_INIT_WEIGHTS.length) return;
      _communityWeightsCache = cw;
      // Epic 28d: placeholder (cw.n === 0 または _meta.placeholder=true) は blend skip。
      //   ユーザの local 学習結果 (n=390 等) を INIT_WEIGHTS と混ぜると劣化するため。
      //   compute_community_weights.py が cron で実重みを生成したら blend 開始。
      if((cw._meta && cw._meta.placeholder === true) || !cw.n || cw.n === 0){
        console.log('[community] placeholder detected (n='+cw.n+'), skip blend (cache only)');
        return;
      }
      var n = l2trainStep || 0;
      var alpha = (n < 100) ? 0.7 : 0.3;
      var blended = new Array(L2_INIT_WEIGHTS.length);
      for(var i = 0; i < blended.length; i++){
        var c = Number.isFinite(cw.weights[i]) ? cw.weights[i] : L2_INIT_WEIGHTS[i];
        var l = Number.isFinite(l2weights[i]) ? l2weights[i] : L2_INIT_WEIGHTS[i];
        blended[i] = alpha * c + (1 - alpha) * l;
      }
      l2weights = blended;
      var nStad = (cw.stadium_weights && typeof cw.stadium_weights === 'object')
        ? Object.keys(cw.stadium_weights).length : 0;
      console.log('[community] blended (alpha='+alpha+', n='+n+', cw.n='+cw.n+', stadiums='+nStad+')');
    })
    .catch(function(_){ /* community_weights 未配信は通常の状態 */ });
}
// Epic 21: predictRace 時に sid に応じた階層 blend 重みを返す
//   優先順: self (local) -> per-stadium -> global
//   weight 比率: stadium がある & local n>=100 なら (self 0.5, stadium 0.3, global 0.2)
//                stadium ある & local n<100 なら (stadium 0.5, global 0.3, self 0.2)
//                stadium 無し → 既存挙動（self / global blend）
function _hierarchicalWeights(sid){
  var cw = _communityWeightsCache;
  if(!cw || !Array.isArray(cw.weights)) return l2weights;
  // Epic 28d: placeholder は階層 blend からも除外
  if((cw._meta && cw._meta.placeholder === true) || !cw.n || cw.n === 0) return l2weights;
  var stad = (cw.stadium_weights || {})[String(sid)];
  if(!Array.isArray(stad) || stad.length !== L2_INIT_WEIGHTS.length){
    return l2weights;  // stadium 未学習 → 既存 blend を維持
  }
  var n = l2trainStep || 0;
  var ws, wt, wg;  // self / stadium / global の比率
  if(n >= 100){ ws = 0.5; wt = 0.3; wg = 0.2; }
  else        { ws = 0.2; wt = 0.5; wg = 0.3; }
  var out = new Array(L2_INIT_WEIGHTS.length);
  for(var i = 0; i < out.length; i++){
    var s = Number.isFinite(l2weights[i]) ? l2weights[i] : L2_INIT_WEIGHTS[i];
    var t = Number.isFinite(stad[i])      ? stad[i]      : L2_INIT_WEIGHTS[i];
    var g = Number.isFinite(cw.weights[i])? cw.weights[i]: L2_INIT_WEIGHTS[i];
    out[i] = ws * s + wt * t + wg * g;
  }
  return out;
}
// _blendCommunityWeights は rest bundle 側のため typeof guard 必須（さもなくば setTimeout(undefined) で silent fail）
setTimeout(function(){
  if(typeof _blendCommunityWeights === 'function'){ try { _blendCommunityWeights(); } catch(_){} }
}, 5000);
var statsChart=null;
var oddsAutoRefreshTimer=null;
var oddsLastFetched=null;

// PA-5 / PC-6: エラー観測用バッファ（最大 100 件、循環）
var ERROR_BUF_MAX = 100;
// PF-2: reportError は BUILD:SAFE_STORAGE / MATH bundle で提供（旧 inline 削除）
// PC-6: 未捕捉エラー / Promise reject の自動収集
window.addEventListener('error', function(e){
  reportError({type:'error', msg:String(e.message||''), src:String(e.filename||''), line:e.lineno|0, col:e.colno|0, stack:(e.error&&e.error.stack)?String(e.error.stack).slice(0,800):''});
});
window.addEventListener('unhandledrejection', function(e){
  var reason = e.reason; var msg=''; var stack='';
  try{ msg = (reason && reason.message) ? reason.message : String(reason); }catch(_){}
  try{ stack = (reason && reason.stack) ? String(reason.stack).slice(0,800) : ''; }catch(_){}
  // D6 (2026-05-17): SW update の transient エラーは無害なので filter。
  //   GitHub Pages のネットワーク blip / deploy 中の 5xx で発生し、次の自動 update
  //   で必ず回復する。エラーログを汚すだけなので報告しない。
  if(/ServiceWorker.*fetching the script|unknown error/i.test(msg)) {
    try { console.warn('[SW] transient update error filtered:', msg); } catch(_){}
    return;
  }
  reportError({type:'reject', msg:msg, stack:stack});
});

// ===============================================
// UTILITIES (P3 共通ヘルパ拡張版)
// ===============================================
function sleep(ms){return new Promise(function(r){setTimeout(r,ms)})}
function cacheKey(url){var cleanUrl=url.split('?')[0];var h=0;for(var i=0;i<cleanUrl.length;i++){h=((h<<5)-h)+cleanUrl.charCodeAt(i);h|=0}return'bc_'+Math.abs(h)}
// F10: ヘッダー右「更新」ボタン用フルリロード
//   旧バグ: SW がページを制御し続けていたため、unregister 直後の location.replace でも
//          古いキャッシュが intercept されていた。
//   解決: 1) SW に PURGE_ALL を送信し全 cache 削除を SW 側で待機
//        2) クライアント側でも cache + bc_* localStorage を削除
//        3) すべての SW を unregister
//        4) cache:'reload' を使って index.html を一度 fetch し HTTP キャッシュも無効化
//        5) location.assign で再ナビゲート（履歴に残してデバッグ容易に）
//   2026-11-29: 控えを消す前に、サイトから読み込めることを確かめる（_originOk）。
//     読み込めない時（圏外・配信元の障害で 404 / 5xx）に控えと SW を消すと、読み込み直しが失敗して
//     アプリを開けなくなり、控えから開く道も無くなる（2026-11-29 に実際に起きた）。
//     その時は控えを残し、データだけ取り直す（forceRefresh）。
// サイトそのものが応答しているか。HEAD は service worker を通らない（sw.js は GET だけを扱う）ので、
//   控えではなく配信元の応答が分かる。
async function _originOk(){
  try{
    var r = await fetch('manifest.json?_='+Date.now(), {method:'HEAD', cache:'no-store', signal:capabilities.makeTimeoutSignal(5000)});
    return !!r.ok;
  }catch(_){ return false; }
}
async function hardReload(){
  var btn = event && event.target;
  var label = btn && btn.textContent;
  if(btn){ btn.disabled=true; btn.textContent='⏳ 削除中...'; }
  if(!(await _originOk())){
    if(btn){ btn.disabled=false; btn.textContent=label; }
    globalThis._originDown = true;
    if(typeof _renderApiHealthBanner==='function') _renderApiHealthBanner();
    return forceRefresh();
  }
  try{
    // 1) アクティブな SW に purge を依頼（cache を SW が握っている場合の救済）
    if(capabilities.has('service_worker') && navigator.serviceWorker.controller){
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
    if(capabilities.has('cache_api')){
      var keys = await caches.keys();
      await Promise.all(keys.map(function(k){ return caches.delete(k); }));
    }
    // 3) 全 SW を unregister
    if(capabilities.has('service_worker')){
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

// F9: 強制更新を全面修正
//   - service worker の控え (caches) は消さない（2026-11-29。旧: 全 SW cache を削除していた）
//   - bc_* localStorage キャッシュも削除（最大 10分 stale 防止）
//   - 自前 data/previews/today.json を fetch & merge（finished/result の最新化）
//   - 鮮度バッジを再描画
//   - 視覚フィードバック（ボタン → ⏳更新中…）
async function forceRefresh(){
  var navBtn = document.getElementById('navRefresh');
  var origText = navBtn ? navBtn.innerHTML : '';
  if(navBtn){ navBtn.disabled=true; navBtn.innerHTML='<span class="nav-icon">⏳</span>更新中'; }
  try {
    // 1) 2026-11-29: service worker の控え (caches) は消さない。
    //    データは network-first なので、消さなくても最新が取れる。消すと、アプリ本体の控えまで無くなり、
    //    圏外・配信元の障害の時に開けなくなる（静的ファイルは install の時にしか入らなかった）。
    // 2) bc_* localStorage キャッシュを削除
    var bcKeys=[];
    for(var i=0;i<localStorage.length;i++){
      var k = localStorage.key(i);
      if(k && k.indexOf('bc_')===0) bcKeys.push(k);
    }
    bcKeys.forEach(function(k){ try{ localStorage.removeItem(k); }catch(_){} });
    // 2026-12-08: 新しい版のアプリが出ていないかも確かめる（出ていれば入れ替えて読み直す。controllerchange）
    try{ navigator.serviceWorker.getRegistration().then(function(r){ if(r) return r.update(); }).catch(function(){}); }catch(_){}

    // 3) Open API + 自前 data/* を再取得
    _dropOtherDay();
    var t = Date.now();
    var rawP  = await fetchWithFallback(API_BASE+'/programs/v2/today.json?_='+t);
    if(rawP){ programData=indexByStadiumRace(rawP,'programs'); _noteUpdatedAt(rawP.updated_at); _noteTodayDataFromRaw(rawP,'programs'); }
    var rawPv = _filterStalePreviews(await fetchWithFallback(API_BASE+'/previews/v2/today.json?_='+t));
    // FIX (2026-08-11): 全置換をやめ縮退防止マージを通す。rt-fix2 P0-D は 90 秒 poll
    //   経路だけを _mergePreviewIndex 化しており、forceRefresh と refreshThisRace が
    //   取り残されていた。live 側が展示を持たない縮退応答を返すと、表示済みの
    //   展示タイム/ST が「更新」で消える。
    if(rawPv){
      var _pvIdx=indexPreviews(rawPv);
      previewData=(typeof _mergePreviewIndex==='function')?_mergePreviewIndex(_pvIdx):_pvIdx;
      _noteUpdatedAt(rawPv.updated_at); _noteTodayDataFromRaw(rawPv,'previews');
    }
    // results: 自前 data/results/today.json を優先、fallback で Open API
    var rawR = null;
    try{
      var rR = await fetch('data/results/today.json?t='+t, {cache:'no-store'});
      if(rR.ok){
        var rd = await rR.json();
        var todayJst = new Date(Date.now()+9*3600000).toISOString().slice(0,10);
        // FIX: race_date は "YYYYMMDD" or "YYYY-MM-DD" の両形式があるため正規化して比較
        var todayJstNoDash = todayJst.replace(/-/g,'');
        // F4.1: スタブ (race_technique_number 全 null) の場合は OpenAPI にフォールバック
        if(rd && Array.isArray(rd.results) && rd.results.length > 0
           && rd.results.some(function(r){return String(r.race_date||'').replace(/-/g,'')===todayJstNoDash})
           && rd.results.some(function(r){return r.race_technique_number!=null})){
          rawR = rd;
        }
      }
    }catch(_){}
    if(!rawR) rawR = await fetchWithFallback(API_BASE+'/results/v2/today.json?_='+t);
    if(rawR){
      if(typeof _applyResultsRaw==='function') await _applyResultsRaw(rawR);
    }
    try{
      var o = await fetch('data/odds/today.json?t='+t, {cache:'no-store'});
      // rt-fix2 P0-A: 単調性ガード付きマージ (live 取得分の巻き戻り防止)
      if(o.ok){ var od=await o.json(); _mergeOddsSnapshot(od); _noteUpdatedAt(od.updated_at); }
    }catch(e){}
    // 自前 previews を merge（finished/result の最新化）
    // D4a: local が 20 分以上古い場合は skip (Worker の方が新しい)
    try{
      var p = await fetch('data/previews/today.json?t='+t, {cache:'no-store'});
      if(p.ok){
        var pd = await p.json();
        if(_shouldApplyLocalMerge(pd)) _applyLiveDataMerge(pd);
        _noteUpdatedAt(pd.updated_at);
      }
    }catch(e){}
    updateHistoryWithResults();   // 二回目: マージ後の最新 resultData で payout 補完
    // 2026-06-29/30: 起動時点で締切超過の結果/払戻 + 展示窓内の展示情報の取りこぼしを補完。
    if(typeof _sweepMissing === 'function') _sweepMissing(8);
    // F17: 全場の確定レースに対して予想 backfill
    if(typeof _backfillTodayPredictions === 'function') await _backfillTodayPredictions();   // PE-9
    // F18: backfill で新規追加された的中エントリの payout3/payout2 を再度補完
    updateHistoryWithResults();

    // 4) 鮮度表示と現在ページを再描画
    if(typeof _renderFreshness==='function') _renderFreshness();
    var currentPage = document.querySelector('.page.active');
    if(currentPage){
      var pid = currentPage.id;
      if(pid==='pageTop') renderStadiums();
      else if(pid==='pageRaces' && currentStadium) openStadium(currentStadium);
      else if(pid==='pageDetail' && currentStadium && currentRace) openRace(currentStadium, currentRace);
      else if(pid==='pageStats' && typeof renderStats==='function') renderStats();
    }
  } catch(e){
    console.warn('Refresh error:', e);
  } finally {
    if(navBtn){ navBtn.disabled=false; navBtn.innerHTML=origText; }
  }
}
// 2026-11-20: DOM 非依存にし、引用符も変換する（属性値に入れても安全）。従来の textContent → innerHTML は
//   " と ' を変換しないため、将来属性値に使われると穴になる。worker_predictor.js の escText と同一実装。
//   正規表現に引用符を直接書くと scripts/split_app.py の関数抽出が文字列と誤認するため文字コードで書く。
function escText(s){return String(s==null?'':s).replace(/[&<>\u0022\u0027\u00A0]/g,function(c){var k=c.charCodeAt(0);return k===38?'&amp;':k===60?'&lt;':k===62?'&gt;':k===34?'&quot;':k===39?'&#39;':'&nbsp;'})}

// P3 L-11: JST日付計算を 1 関数に集約（旧 todayStr/formatDate のロジックを内部利用）
function getJSTDate(offsetDays){
  var t = Date.now() + 9*3600000 + (offsetDays||0)*86400000;
  return new Date(t);
}
function jstYmd(offsetDays){
  var d=getJSTDate(offsetDays);
  return d.getUTCFullYear()+('0'+(d.getUTCMonth()+1)).slice(-2)+('0'+d.getUTCDate()).slice(-2);
}
function todayStr(){return jstYmd(0)}
function formatDate(){var d=getJSTDate(0);return(d.getUTCMonth()+1)+'/'+d.getUTCDate()+' ('+['日','月','火','水','木','金','土'][d.getUTCDay()]+')';}

// PF-2: safeParse は BUILD:SAFE_STORAGE / MATH bundle で提供（旧 inline 削除）

// PF-2: safeSet は BUILD:SAFE_STORAGE / MATH bundle で提供（旧 inline 削除）

// PE-10: softmax / safeDiv は src/utils/math.js から bundle 注入される
//        ↓ MARKER 領域で MATH bundle が globalThis に export
/* BUILD:MATH:START */
"use strict";
(() => {
  // ../src/utils/math.js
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
})();

/* BUILD:MATH:END */

/* BUILD:FEATURES:START */
"use strict";
(() => {
  // ../src/utils/features.js
  var FEATURE_VERSION = 5;
  var L2_HEAD = 4;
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
  var TIDE_PHASE_COURSE_BIAS = Object.freeze({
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
    const tideData = helpers.tideData || globalThis.tideData;
    if (typeof classify !== "function" || !tideData || !tideData.stadiums) return 0;
    const entry = tideData.stadiums[String(ctx.sid)];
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
    const racerDB = helpers.racerDB || globalThis.racerDB;
    if (!racerDB || !racerDB[ctx.rid]) return 0;
    const recent = racerDB[ctx.rid].recentResults;
    if (!Array.isArray(recent) || recent.length < 5) return 0;
    const slice = recent.slice(-10);
    let wins = 0;
    for (let i = 0; i < slice.length; i++) {
      if (slice[i] === 1) wins++;
    }
    return wins / slice.length;
  }
  var AVG_ST_CENTER = 0.17;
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
  var ST_CENTER = 0.17;
  var _stc = (st) => st > 0 || st === 0 ? (ST_CENTER - st) * 10 : 0;
  var _nz = (v) => Number.isFinite(v) ? v : 0;
  var _me = (ctx) => ctx.me || {};
  var _rv = (ctx) => _me(ctx).rv || {};
  var _mv = (ctx) => _me(ctx).mv || null;
  var _full = (ctx) => _me(ctx).mode === 0;
  function _windComp(ctx, sin) {
    const w = ctx.weather;
    if (!w) return 0;
    const ws = w.wind_speed || w.race_wind || 0;
    const wd = w.wind_direction || w.race_wind_direction_number || 0;
    if (!(wd >= 1 && wd <= 16)) return 0;
    const ang = (wd - 5) * Math.PI / 8;
    return (sin ? Math.sin(ang) : Math.cos(ang)) * ws / 5;
  }
  var _wx = (ctx, k1, k2) => ctx.weather ? +ctx.weather[k1] || +ctx.weather[k2] || 0 : 0;
  var _wxHave = (ctx) => {
    const w = ctx.weather;
    return !!w && !!(w.temperature || w.water_temperature || w.wind_speed || w.wave_height || w.wind_direction || w.race_wind || w.race_temperature);
  };
  var _nbSt = (ctx, who) => {
    const o = _me(ctx)[who];
    const a = o && o.rv ? o.rv.lSt : NaN, b = _rv(ctx).lSt;
    return Number.isFinite(a) && Number.isFinite(b) ? (a - b) * 10 : 0;
  };
  var _nbExSt = (ctx, who) => {
    const o = _me(ctx)[who];
    const a = o ? o.exSt : NaN, b = _me(ctx).exSt;
    return _full(ctx) && Number.isFinite(a) && Number.isFinite(b) ? Math.max(-2, Math.min(2, (a - b) * 5)) : 0;
  };
  var FORM_FEATURES = [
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
  var VENUE_COUNT = 24;
  for (let v = 1; v <= VENUE_COUNT; v++) {
    FORM_FEATURES.push({ name: "venue" + (v < 10 ? "0" : "") + v, fn: (ctx) => +ctx.sid === v ? 1 : 0 });
  }
  var FEATURE_PIPELINE = Object.freeze(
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
  var L2_NB = FEATURE_PIPELINE.length;
  var L2_DIM = L2_HEAD + 12 * L2_NB;
  var FEATURE_DIM_FEATURES = L2_DIM;
  function _l2RaceCtx(extras, helpers, sid) {
    if (extras._l2race) return extras._l2race;
    const h = helpers || {};
    const pf = h.pf || ((v) => parseFloat(v) || 0);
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
      const t = pv ? pf(pv.racer_exhibition_time) : 0;
      if (t > 5.5 && t < 8.5) {
        ex[b.racer_boat_number] = t;
        exSum += t;
        exN++;
      }
    });
    const mode = exN >= 4 ? 0 : 1;
    let zeroMotor = 0;
    boats.forEach((b) => {
      if (!(pf(b.racer_assigned_motor_top_2_percent) > 0)) zeroMotor++;
    });
    const newMotors = zeroMotor >= 4;
    const rows = boats.map((b) => {
      const bn = b.racer_boat_number;
      const pv = pvb[String(bn)] || null;
      const frame = frames && frames[bn] != null ? frames[bn] : bn;
      const course = mode === 0 && pv && pv.racer_course_number != null ? pv.racer_course_number : frame;
      const rv = ok ? racerView(db, b.racer_number || 0, course, sid, d) : null;
      const mno = pf(b.racer_assigned_motor_number);
      const mv = ok && !newMotors && typeof motorView === "function" ? motorView(db, sid, mno, d) : null;
      const vv = ok && typeof venueView === "function" ? venueView(db, sid, course, d) : null;
      const st = mode === 0 && pv && pv.racer_start_timing != null ? pf(pv.racer_start_timing) : NaN;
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
    const pf = h.pf || ((v) => parseFloat(v) || 0);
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
    const st = myPv.racer_start_timing != null ? pf(myPv.racer_start_timing) : 99;
    const tilt = myPv.racer_tilt_adjustment != null ? pf(myPv.racer_tilt_adjustment) : pf(myPv.racer_tilt);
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
      pf,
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

/* BUILD:FEATURES:END */

/* BUILD:IDB:START */
"use strict";
(() => {
  // ../src/utils/idb_store.js
  var IDB_NAME = "boatrace_idb";
  var IDB_STORE = "kv";
  var IDB_VERSION = 1;
  var IDB_KEYS_LARGE = [
    "boatrace_racerDB",
    "boatrace_stadiumDB",
    "boatrace_pairwiseDB",
    "boatrace_motorStats",
    "boatrace_exhibitionStats"
  ];
  var _idbInstance = null;
  var _idbAvailable = globalThis.capabilities && typeof globalThis.capabilities.has === "function" ? globalThis.capabilities.has("indexed_db") : typeof indexedDB !== "undefined";
  function _openIDB() {
    if (_idbInstance) return Promise.resolve(_idbInstance);
    if (!_idbAvailable) return Promise.reject(new Error("IDB unavailable"));
    return new Promise(function(resolve, reject) {
      let req;
      try {
        req = indexedDB.open(IDB_NAME, IDB_VERSION);
      } catch (e) {
        _idbAvailable = false;
        reject(e);
        return;
      }
      req.onupgradeneeded = function() {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = function() {
        _idbInstance = req.result;
        _idbInstance.onversionchange = function() {
          try {
            _idbInstance.close();
          } catch (_) {
          }
          _idbInstance = null;
        };
        resolve(_idbInstance);
      };
      req.onerror = function() {
        reject(req.error);
      };
      req.onblocked = function() {
        reject(new Error("IDB blocked"));
      };
    });
  }
  function idbGet(key) {
    return _openIDB().then(function(db) {
      return new Promise(function(resolve, reject) {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = function() {
          resolve(req.result === void 0 ? null : req.result);
        };
        req.onerror = function() {
          reject(req.error);
        };
      });
    }).catch(function() {
      return null;
    });
  }
  function idbPut(key, value) {
    return _openIDB().then(function(db) {
      return new Promise(function(resolve, reject) {
        const tx = db.transaction(IDB_STORE, "readwrite");
        const req = tx.objectStore(IDB_STORE).put(value, key);
        req.onsuccess = function() {
          resolve(true);
        };
        req.onerror = function() {
          reject(req.error);
        };
      });
    }).catch(function(e) {
      try {
        if (typeof reportError === "function")
          reportError({ type: "warn", msg: "idbPut failed: " + (e && e.message || "unknown"), key });
      } catch (_) {
      }
      return false;
    });
  }
  function idbDelete(key) {
    return _openIDB().then(function(db) {
      return new Promise(function(resolve) {
        const tx = db.transaction(IDB_STORE, "readwrite");
        const req = tx.objectStore(IDB_STORE).delete(key);
        req.onsuccess = function() {
          resolve(true);
        };
        req.onerror = function() {
          resolve(false);
        };
      });
    }).catch(function() {
      return false;
    });
  }
  function idbKeys() {
    return _openIDB().then(function(db) {
      return new Promise(function(resolve) {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).getAllKeys();
        req.onsuccess = function() {
          resolve(req.result || []);
        };
        req.onerror = function() {
          resolve([]);
        };
      });
    }).catch(function() {
      return [];
    });
  }
  function idbBytes() {
    if (navigator && navigator.storage && navigator.storage.estimate) {
      return navigator.storage.estimate().then(function(e) {
        return { usage: e.usage || 0, quota: e.quota || 0 };
      }).catch(function() {
        return { usage: 0, quota: 0 };
      });
    }
    return Promise.resolve({ usage: 0, quota: 0 });
  }
  function idbMigrateFromLS() {
    if (!_idbAvailable) return Promise.resolve({ migrated: [], skipped: ["idb_unavailable"], deduped: [] });
    const migrated = [];
    const errors = [];
    const deduped = [];
    const tasks = IDB_KEYS_LARGE.map(function(key) {
      return idbGet(key).then(function(existing) {
        if (existing != null) {
          let lsHas = false;
          try {
            lsHas = localStorage.getItem(key) != null;
          } catch (_) {
          }
          if (lsHas) {
            try {
              localStorage.removeItem(key);
              deduped.push(key);
            } catch (_) {
            }
          }
          return;
        }
        let lsRaw = null;
        try {
          lsRaw = localStorage.getItem(key);
        } catch (_) {
        }
        if (lsRaw == null) return;
        let parsed;
        try {
          parsed = JSON.parse(lsRaw);
        } catch (_) {
          return;
        }
        if (parsed == null) return;
        return idbPut(key, parsed).then(function(ok) {
          if (ok) {
            try {
              localStorage.removeItem(key);
            } catch (_) {
            }
            migrated.push(key);
          } else {
            errors.push(key);
          }
        });
      });
    });
    return Promise.all(tasks).then(function() {
      return { migrated, errors, deduped };
    });
  }
  globalThis.idbGet = idbGet;
  globalThis.idbPut = idbPut;
  globalThis.idbDelete = idbDelete;
  globalThis.idbKeys = idbKeys;
  globalThis.idbBytes = idbBytes;
  globalThis.idbMigrateFromLS = idbMigrateFromLS;
  globalThis.IDB_KEYS_LARGE = IDB_KEYS_LARGE;
  globalThis._idbAvailable = _idbAvailable;
})();

/* BUILD:IDB:END */

/* BUILD:BANDIT:START */
"use strict";
(() => {
  // ../src/utils/bandit.js
  var BANDIT_KEY = "boatrace_bandit";
  function _sampleGamma(shape) {
    if (shape < 1) {
      return _sampleGamma(shape + 1) * Math.pow(Math.random(), 1 / shape);
    }
    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    while (true) {
      let x, v;
      do {
        x = _sampleNormal();
        v = 1 + c * x;
      } while (v <= 0);
      v = v * v * v;
      const u = Math.random();
      if (u < 1 - 0.0331 * x * x * x * x) return d * v;
      if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
  }
  function _sampleNormal() {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function _sampleBeta(alpha, beta) {
    const x = _sampleGamma(alpha);
    const y = _sampleGamma(beta);
    return x / (x + y);
  }
  function banditSelect(variants) {
    if (!Array.isArray(variants) || variants.length === 0) return null;
    let best = variants[0];
    let bestSample = -Infinity;
    for (const v of variants) {
      const a = Math.max(1e-3, v.alpha || 1);
      const b = Math.max(1e-3, v.beta || 1);
      const s = _sampleBeta(a, b);
      if (s > bestSample) {
        bestSample = s;
        best = v;
      }
    }
    return best;
  }
  function banditUpdate(variants, variantId, reward) {
    const v = variants.find((x) => x.id === variantId);
    if (!v) return false;
    const r = Math.max(0, Math.min(1, +reward || 0));
    v.alpha = (v.alpha || 1) + r;
    v.beta = (v.beta || 1) + (1 - r);
    v.n = (v.n || 0) + 1;
    v.lastReward = r;
    v.lastUpdated = Date.now();
    return true;
  }
  function banditMeans(variants) {
    return variants.map((v) => ({
      id: v.id,
      mean: (v.alpha || 1) / ((v.alpha || 1) + (v.beta || 1)),
      n: v.n || 0
    })).sort((a, b) => b.mean - a.mean);
  }
  function banditLoad(defaults) {
    let parsed = null;
    try {
      const raw = localStorage.getItem(BANDIT_KEY);
      if (raw) parsed = JSON.parse(raw);
    } catch (_) {
    }
    if (!parsed || !Array.isArray(parsed.variants) || parsed.variants.length === 0) {
      return Array.isArray(defaults) ? defaults.slice() : [];
    }
    return parsed.variants;
  }
  function banditSave(variants) {
    try {
      localStorage.setItem(BANDIT_KEY, JSON.stringify({ variants, updated_at: Date.now() }));
      return true;
    } catch (_) {
      return false;
    }
  }
  globalThis.banditSelect = banditSelect;
  globalThis.banditUpdate = banditUpdate;
  globalThis.banditMeans = banditMeans;
  globalThis.banditLoad = banditLoad;
  globalThis.banditSave = banditSave;
  globalThis.BANDIT_KEY = BANDIT_KEY;
})();

/* BUILD:BANDIT:END */

/* BUILD:I18N:START */
"use strict";
(() => {
  // ../src/utils/i18n.js
  var I18N_KEY = "boatrace_locale";
  var DEFAULT_LOCALE = "ja";
  var I18N_TABLES = {
    ja: {
      // common
      "common.loading": "\u30C7\u30FC\u30BF\u53D6\u5F97\u4E2D...",
      "common.refresh": "\u66F4\u65B0",
      "common.close": "\u9589\u3058\u308B",
      "common.copy": "\u30B3\u30D4\u30FC",
      "common.share": "\u5171\u6709",
      "common.delete": "\u524A\u9664",
      "common.cancel": "\u30AD\u30E3\u30F3\u30BB\u30EB",
      "common.ok": "OK",
      "common.yes": "\u306F\u3044",
      "common.no": "\u3044\u3044\u3048",
      "common.reset": "\u30EA\u30BB\u30C3\u30C8",
      "common.show": "\u8868\u793A",
      "common.execute": "\u5B9F\u884C",
      // race
      "race.honmei": "\u672C\u547D",
      "race.middle": "\u6DF7\u6226",
      "race.ana": "\u7A74",
      "race.confidence": "\u4FE1\u983C\u5EA6",
      "race.lineup": "\u51FA\u8D70\u8868",
      "race.ai_reasoning": "AI\u4E88\u60F3\u30FB\u8CB7\u3044\u76EE",
      "race.odds_picks": "\u30AA\u30C3\u30BA",
      "race.back_to_list": "\u2190 \u30EC\u30FC\u30B9\u4E00\u89A7\u306B\u623B\u308B",
      "race.back_to_top": "\u2190 \u5834\u9078\u629E\u306B\u623B\u308B",
      "race.refresh_this": "\u{1F504} \u3053\u306E\u30EC\u30FC\u30B9\u3092\u66F4\u65B0",
      // page
      "page.top": "\u30C8\u30C3\u30D7",
      "page.stats": "\u6210\u7E3E",
      "page.daily": "\u65E5\u5225",
      "page.backtest": "\u691C\u8A3C",
      "page.racer": "\u9078\u624B",
      "page.settings": "\u8A2D\u5B9A",
      // settings
      "settings.bet_count_3": "3\u9023\u5358 \u8CB7\u3044\u76EE\u70B9\u6570",
      "settings.bet_count_2": "2\u9023\u5358 \u8CB7\u3044\u76EE\u70B9\u6570",
      "settings.bet_method": "\u8CB7\u3044\u76EE\u65B9\u5F0F",
      "settings.kpi_mode": "KPI \u30E2\u30FC\u30C9",
      "settings.ev_mode": "EV \u30E2\u30FC\u30C9",
      "settings.ev_min": "EV \u6700\u4F4E\u95BE\u5024",
      "settings.kelly_frac": "Kelly \u6BD4\u7387",
      "settings.bankroll": "\u8CC7\u91D1 (\u5186)",
      "settings.notify": "\u7684\u4E2D\u901A\u77E5",
      "settings.coi": "SAB\u9AD8\u901F\u5316(\u5B9F\u9A13)",
      "settings.cache": "\u30C7\u30FC\u30BF\u30AD\u30E3\u30C3\u30B7\u30E5",
      "settings.history": "\u6210\u7E3E\u5C65\u6B74",
      "settings.racer_db": "\u9078\u624B/\u5834DB",
      "settings.weights": "\u5B66\u7FD2\u91CD\u307F",
      "settings.errors": "\u30A8\u30E9\u30FC\u30ED\u30B0",
      "settings.platt": "\u78BA\u7387\u6821\u6B63 (Platt)",
      "settings.csv_export": "\u5C65\u6B74 CSV \u30A8\u30AF\u30B9\u30DD\u30FC\u30C8",
      "settings.forward_chain": "Forward-chain \u8A55\u4FA1",
      "settings.language": "\u8868\u793A\u8A00\u8A9E",
      // notify
      "notify.permission_request": "\u8A31\u53EF\u30EA\u30AF\u30A8\u30B9\u30C8",
      "notify.permission_granted": "\u2713 \u8A31\u53EF\u6E08",
      "notify.permission_denied": "\xD7 \u62D2\u5426\uFF08\u30D6\u30E9\u30A6\u30B6\u8A2D\u5B9A\u3067\u5909\u66F4\u53EF\uFF09",
      "notify.permission_default": "\u672A\u8A2D\u5B9A",
      "notify.title": "\u6CE8\u76EE\u30EC\u30FC\u30B9\u306E\u7D50\u679C\u304C\u78BA\u5B9A",
      // api
      "api.health.fail": "API \u53D6\u5F97\u5931\u6557",
      "api.health.cached": "\u30AD\u30E3\u30C3\u30B7\u30E5\u4F7F\u7528\u4E2D",
      "api.health.warning": "\u8868\u793A\u304C\u53E4\u3044\u53EF\u80FD\u6027\u304C\u3042\u308A\u307E\u3059",
      "api.health.retry": "\u518D\u8A66\u884C",
      // backtest
      "backtest.run": "\u25B6 \u30D0\u30C3\u30AF\u30C6\u30B9\u30C8\u5B9F\u884C",
      "backtest.period": "\u671F\u9593",
      "backtest.title": "\u30D0\u30C3\u30AF\u30C6\u30B9\u30C8",
      // stats
      "stats.today_total": "\u672C\u65E5 \u5224\u5B9A\u6E08",
      "stats.tri_hits": "3\u9023\u5358\u7684\u4E2D",
      "stats.tri_recovery": "3\u9023\u5358\u56DE\u53CE\u7387",
      "stats.loading": "\u8AAD\u8FBC\u4E2D...",
      // confidence stars
      "confidence.label": "\u4FE1\u983C\u5EA6",
      // motor evaluation labels
      "motor.\u8D85\u629C": "\u8D85\u629C",
      "motor.\u597D\u6A5F": "\u597D\u6A5F",
      "motor.\u4E26\u6A5F": "\u4E26\u6A5F",
      "motor.\u4F4E\u8ABF": "\u4F4E\u8ABF",
      "motor.\u6574\u5099\u8981": "\u6574\u5099\u8981",
      // form labels
      "form.\u7D76\u597D\u8ABF": "\u7D76\u597D\u8ABF",
      "form.\u597D\u8ABF": "\u597D\u8ABF",
      "form.\u666E\u901A": "\u666E\u901A",
      "form.\u4E0D\u8ABF": "\u4E0D\u8ABF",
      "form.\u7D76\u4E0D\u8ABF": "\u7D76\u4E0D\u8ABF",
      // misc
      "misc.no_data": "\u30C7\u30FC\u30BF\u306A\u3057"
    },
    en: {
      // common
      "common.loading": "Loading...",
      "common.refresh": "Refresh",
      "common.close": "Close",
      "common.copy": "Copy",
      "common.share": "Share",
      "common.delete": "Delete",
      "common.cancel": "Cancel",
      "common.ok": "OK",
      "common.yes": "Yes",
      "common.no": "No",
      "common.reset": "Reset",
      "common.show": "Show",
      "common.execute": "Run",
      // race
      "race.honmei": "Favorite",
      "race.middle": "Mixed",
      "race.ana": "Long shot",
      "race.confidence": "Confidence",
      "race.lineup": "Lineup",
      "race.ai_reasoning": "AI prediction & picks",
      "race.odds_picks": "Odds",
      "race.back_to_list": "\u2190 Back to race list",
      "race.back_to_top": "\u2190 Back to stadiums",
      "race.refresh_this": "\u{1F504} Refresh this race",
      // page
      "page.top": "Top",
      "page.stats": "Stats",
      "page.daily": "Daily",
      "page.backtest": "Backtest",
      "page.racer": "Racers",
      "page.settings": "Settings",
      // settings
      "settings.bet_count_3": "Trifecta # of bets",
      "settings.bet_count_2": "Exacta # of bets",
      "settings.bet_method": "Betting method",
      "settings.kpi_mode": "KPI mode",
      "settings.ev_mode": "EV mode",
      "settings.ev_min": "Min EV threshold",
      "settings.kelly_frac": "Kelly fraction",
      "settings.bankroll": "Bankroll (JPY)",
      "settings.notify": "Win notification",
      "settings.coi": "SAB acceleration (exp.)",
      "settings.cache": "Data cache",
      "settings.history": "Bet history",
      "settings.racer_db": "Racer / stadium DB",
      "settings.weights": "Learned weights",
      "settings.errors": "Error log",
      "settings.platt": "Probability calibration (Platt)",
      "settings.csv_export": "CSV export",
      "settings.forward_chain": "Forward-chain eval",
      "settings.language": "Display language",
      // notify
      "notify.permission_request": "Request permission",
      "notify.permission_granted": "\u2713 Granted",
      "notify.permission_denied": "\xD7 Denied (change in browser settings)",
      "notify.permission_default": "Not set",
      "notify.title": "Watched race result confirmed",
      // api
      "api.health.fail": "API fetch failed",
      "api.health.cached": "Using cached data",
      "api.health.warning": "Displayed data may be stale",
      "api.health.retry": "Retry",
      // backtest
      "backtest.run": "\u25B6 Run backtest",
      "backtest.period": "Period",
      "backtest.title": "Backtest",
      // stats
      "stats.today_total": "Today judged",
      "stats.tri_hits": "Trifecta hits",
      "stats.tri_recovery": "Trifecta ROI",
      "stats.loading": "Loading...",
      // confidence
      "confidence.label": "Confidence",
      // motor evaluation labels
      "motor.\u8D85\u629C": "Top-tier",
      "motor.\u597D\u6A5F": "Good",
      "motor.\u4E26\u6A5F": "Average",
      "motor.\u4F4E\u8ABF": "Poor",
      "motor.\u6574\u5099\u8981": "Maintenance",
      // form labels
      "form.\u7D76\u597D\u8ABF": "Excellent",
      "form.\u597D\u8ABF": "Good",
      "form.\u666E\u901A": "Average",
      "form.\u4E0D\u8ABF": "Poor",
      "form.\u7D76\u4E0D\u8ABF": "Terrible",
      // misc
      "misc.no_data": "No data"
    },
    // Epic 25: zh-CN (簡体中文) — UI 60キー完全翻訳
    "zh-CN": {
      // common
      "common.loading": "\u52A0\u8F7D\u4E2D...",
      "common.refresh": "\u5237\u65B0",
      "common.close": "\u5173\u95ED",
      "common.copy": "\u590D\u5236",
      "common.share": "\u5206\u4EAB",
      "common.delete": "\u5220\u9664",
      "common.cancel": "\u53D6\u6D88",
      "common.ok": "\u786E\u5B9A",
      "common.yes": "\u662F",
      "common.no": "\u5426",
      "common.reset": "\u91CD\u7F6E",
      "common.show": "\u663E\u793A",
      "common.execute": "\u6267\u884C",
      // race
      "race.honmei": "\u672C\u547D",
      "race.middle": "\u6DF7\u6218",
      "race.ana": "\u51B7\u95E8",
      "race.confidence": "\u53EF\u4FE1\u5EA6",
      "race.lineup": "\u51FA\u573A\u8868",
      "race.ai_reasoning": "AI \u63A8\u7406\u4E0E\u4E70\u70B9",
      "race.odds_picks": "\u8D54\u7387",
      "race.back_to_list": "\u2190 \u8FD4\u56DE\u6BD4\u8D5B\u5217\u8868",
      "race.back_to_top": "\u2190 \u8FD4\u56DE\u8D5B\u573A\u9009\u62E9",
      "race.refresh_this": "\u{1F504} \u5237\u65B0\u6B64\u573A\u6BD4\u8D5B",
      // page
      "page.top": "\u9996\u9875",
      "page.stats": "\u4E1A\u7EE9",
      "page.daily": "\u65E5\u62A5",
      "page.backtest": "\u56DE\u6D4B",
      "page.racer": "\u9009\u624B",
      "page.settings": "\u8BBE\u7F6E",
      // settings
      "settings.bet_count_3": "\u4E09\u8FDE\u5355\u6CE8\u6570",
      "settings.bet_count_2": "\u4E8C\u8FDE\u5355\u6CE8\u6570",
      "settings.bet_method": "\u6295\u6CE8\u65B9\u5F0F",
      "settings.kpi_mode": "KPI \u6A21\u5F0F",
      "settings.ev_mode": "EV \u6A21\u5F0F",
      "settings.ev_min": "EV \u6700\u4F4E\u9608\u503C",
      "settings.kelly_frac": "Kelly \u6BD4\u7387",
      "settings.bankroll": "\u8D44\u91D1 (\u65E5\u5143)",
      "settings.notify": "\u4E2D\u5956\u901A\u77E5",
      "settings.coi": "SAB \u52A0\u901F (\u5B9E\u9A8C)",
      "settings.cache": "\u6570\u636E\u7F13\u5B58",
      "settings.history": "\u6295\u6CE8\u5386\u53F2",
      "settings.racer_db": "\u9009\u624B / \u8D5B\u573A DB",
      "settings.weights": "\u5B66\u4E60\u6743\u91CD",
      "settings.errors": "\u9519\u8BEF\u65E5\u5FD7",
      "settings.platt": "\u6982\u7387\u6821\u51C6 (Platt)",
      "settings.csv_export": "CSV \u5BFC\u51FA",
      "settings.forward_chain": "Forward-chain \u8BC4\u4F30",
      "settings.language": "\u663E\u793A\u8BED\u8A00",
      // notify
      "notify.permission_request": "\u8BF7\u6C42\u6743\u9650",
      "notify.permission_granted": "\u2713 \u5DF2\u6388\u6743",
      "notify.permission_denied": "\xD7 \u5DF2\u62D2\u7EDD\uFF08\u5728\u6D4F\u89C8\u5668\u8BBE\u7F6E\u4E2D\u66F4\u6539\uFF09",
      "notify.permission_default": "\u672A\u8BBE\u7F6E",
      "notify.title": "\u5173\u6CE8\u6BD4\u8D5B\u7ED3\u679C\u5DF2\u786E\u8BA4",
      // api
      "api.health.fail": "API \u83B7\u53D6\u5931\u8D25",
      "api.health.cached": "\u4F7F\u7528\u7F13\u5B58\u6570\u636E",
      "api.health.warning": "\u663E\u793A\u6570\u636E\u53EF\u80FD\u8FC7\u65F6",
      "api.health.retry": "\u91CD\u8BD5",
      // backtest
      "backtest.run": "\u25B6 \u8FD0\u884C\u56DE\u6D4B",
      "backtest.period": "\u671F\u95F4",
      "backtest.title": "\u56DE\u6D4B",
      // stats
      "stats.today_total": "\u4ECA\u65E5\u5DF2\u5224\u5B9A",
      "stats.tri_hits": "\u4E09\u8FDE\u5355\u4E2D\u5956",
      "stats.tri_recovery": "\u4E09\u8FDE\u5355\u56DE\u6536\u7387",
      "stats.loading": "\u52A0\u8F7D\u4E2D...",
      // confidence
      "confidence.label": "\u53EF\u4FE1\u5EA6",
      // motor evaluation labels
      "motor.\u8D85\u629C": "\u6781\u4F73",
      "motor.\u597D\u6A5F": "\u826F\u597D",
      "motor.\u4E26\u6A5F": "\u4E00\u822C",
      "motor.\u4F4E\u8ABF": "\u8F83\u5DEE",
      "motor.\u6574\u5099\u8981": "\u9700\u68C0\u4FEE",
      // form labels
      "form.\u7D76\u597D\u8ABF": "\u6781\u4F73",
      "form.\u597D\u8ABF": "\u826F\u597D",
      "form.\u666E\u901A": "\u4E00\u822C",
      "form.\u4E0D\u8ABF": "\u8F83\u5DEE",
      "form.\u7D76\u4E0D\u8ABF": "\u6781\u5DEE",
      // misc
      "misc.no_data": "\u65E0\u6570\u636E"
    }
  };
  var _currentLocale = DEFAULT_LOCALE;
  function _detectLocale() {
    try {
      const qs = new URLSearchParams(location.search || "");
      const q = qs.get("lang");
      if (q && I18N_TABLES[q]) return q;
    } catch (_) {
    }
    try {
      const stored = localStorage.getItem(I18N_KEY);
      if (stored && I18N_TABLES[stored]) return stored;
    } catch (_) {
    }
    return DEFAULT_LOCALE;
  }
  function setLocale(locale) {
    if (!I18N_TABLES[locale]) return false;
    _currentLocale = locale;
    try {
      localStorage.setItem(I18N_KEY, locale);
    } catch (_) {
    }
    return true;
  }
  function getLocale() {
    return _currentLocale;
  }
  function t(key, params) {
    const table = I18N_TABLES[_currentLocale] || I18N_TABLES[DEFAULT_LOCALE];
    let text = table[key];
    if (text == null) {
      text = I18N_TABLES[DEFAULT_LOCALE] && I18N_TABLES[DEFAULT_LOCALE][key] || key;
    }
    if (params && typeof params === "object") {
      text = text.replace(/\{\{(\w+)\}\}/g, (_, k) => params[k] != null ? String(params[k]) : "{{" + k + "}}");
    }
    return text;
  }
  function availableLocales() {
    return Object.keys(I18N_TABLES);
  }
  function translatePage(root) {
    const r = root || (typeof document !== "undefined" ? document : null);
    if (!r || typeof r.querySelectorAll !== "function") return 0;
    let n = 0;
    r.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (!key) return;
      const text = t(key);
      if (text !== key) {
        el.textContent = text;
        n++;
      }
    });
    r.querySelectorAll("[data-i18n-attr]").forEach((el) => {
      const spec = el.getAttribute("data-i18n-attr") || "";
      spec.split(",").forEach((pair) => {
        const [attr, key] = pair.split(":").map((s) => s.trim());
        if (!attr || !key) return;
        const text = t(key);
        if (text !== key) {
          el.setAttribute(attr, text);
          n++;
        }
      });
    });
    return n;
  }
  function applyLocale(locale) {
    if (!setLocale(locale)) return false;
    translatePage();
    return true;
  }
  _currentLocale = _detectLocale();
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => translatePage(), { once: true });
    } else {
      setTimeout(() => translatePage(), 0);
    }
  }
  globalThis.t = t;
  globalThis.setLocale = setLocale;
  globalThis.getLocale = getLocale;
  globalThis.availableLocales = availableLocales;
  globalThis.I18N_TABLES = I18N_TABLES;
  globalThis.translatePage = translatePage;
  globalThis.applyLocale = applyLocale;
})();

/* BUILD:I18N:END */

/* BUILD:DP_GRADIENT:START */
"use strict";
(() => {
  // ../src/utils/dp_gradient.js
  function _sampleStdNormal() {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function _l2Norm(arr) {
    let s = 0;
    for (let i = 0; i < arr.length; i++) {
      if (Number.isFinite(arr[i])) s += arr[i] * arr[i];
    }
    return Math.sqrt(s);
  }
  function clipGradient(grad, maxNorm) {
    if (!Array.isArray(grad)) return grad;
    const m = Math.max(1e-3, maxNorm || 1);
    const n = _l2Norm(grad);
    if (n <= m || n === 0) return grad.map((g) => Number.isFinite(g) ? g : 0);
    const scale = m / n;
    return grad.map((g) => Number.isFinite(g) ? g * scale : 0);
  }
  function addGaussianNoise(grad, sigma) {
    if (!Array.isArray(grad)) return grad;
    const s = Math.max(0, sigma || 0);
    if (s === 0) return grad.slice();
    return grad.map((g) => Number.isFinite(g) ? g + _sampleStdNormal() * s : 0);
  }
  function buildDPGradient(grad, opts) {
    const o = opts || {};
    const clipped = clipGradient(grad, o.maxNorm != null ? o.maxNorm : 1);
    return addGaussianNoise(clipped, o.sigma != null ? o.sigma : 0.1);
  }
  function estimateDPParams(epsilon, delta, T) {
    const eps = Math.max(0.01, epsilon || 1);
    const dlt = Math.max(1e-9, delta || 1e-5);
    const t = Math.max(1, T || 100);
    const sensitivity = 1;
    const epsPerStep = eps / Math.sqrt(t);
    const sigma = Math.sqrt(2 * Math.log(1.25 / dlt)) * sensitivity / epsPerStep;
    return { sigma, epsPerStep, T: t, epsilon: eps, delta: dlt };
  }
  globalThis.clipGradient = clipGradient;
  globalThis.addGaussianNoise = addGaussianNoise;
  globalThis.buildDPGradient = buildDPGradient;
  globalThis.estimateDPParams = estimateDPParams;
})();

/* BUILD:DP_GRADIENT:END */

// PF-2: softmax は BUILD:SAFE_STORAGE / MATH bundle で提供（旧 inline 削除）

// PF-2: safeDiv は BUILD:SAFE_STORAGE / MATH bundle で提供（旧 inline 削除）

function boatBadge(num){return'<span class="boat-badge" style="background:'+BOAT_COLORS[num]+';color:'+BOAT_TEXT[num]+';border:1px solid '+(num===1?'#ccc':'transparent')+'">'+num+'</span>'}
// PF-6: boatBadgeLg は未使用（grep で 0 callsite）→ 削除
function starsHtml(n){var s='';for(var i=0;i<5;i++)s+=i<n?'★':'☆';return s}
function pf(v){return parseFloat(v)||0}

// P0-7: API health 状態 — 'ok' | 'cached' | 'fail'
/* BUILD:DISCOVERY_OPENAPI:START */
"use strict";
(() => {
  // ../src/discovery/openapi_client.js
  var _g = (
    /** @type {any} */
    globalThis
  );
  var BC_MAX_BYTES = 100 * 1024;
  var WORKER_BASE = "https://boatrace-scrape-trigger.inotaka1979.workers.dev";
  var _apiHealth = { programs: "ok", previews: "ok", results: "ok", odds: "ok" };
  function _setApiHealth(url, state) {
    const key = url.indexOf("/programs/") >= 0 ? "programs" : url.indexOf("/previews/") >= 0 ? "previews" : url.indexOf("/results/") >= 0 ? "results" : url.indexOf("/odds/") >= 0 ? "odds" : null;
    if (!key) return;
    _apiHealth[key] = state;
    if (typeof _g._renderApiHealthBanner === "function") {
      try {
        _g._renderApiHealthBanner();
      } catch (_) {
      }
    }
  }
  function _mapToWorkerUrl(openapiUrl) {
    if (openapiUrl.indexOf("/programs/v2/today.json") >= 0) return WORKER_BASE + "/api/programs";
    if (openapiUrl.indexOf("/previews/v2/today.json") >= 0) return WORKER_BASE + "/api/previews";
    if (openapiUrl.indexOf("/results/v2/today.json") >= 0) return WORKER_BASE + "/api/results";
    return null;
  }
  function _mapToOfficialUrl(openapiUrl) {
    if (openapiUrl.indexOf("/programs/v2/today.json") >= 0) return "data/programs/today.json";
    return null;
  }
  function _markFetchOk() {
    try {
      _g._lastFetchOkAt = Date.now();
    } catch (_) {
    }
  }
  function _fetchOne(url, timeoutMs) {
    const signal = _g.capabilities.makeTimeoutSignal(timeoutMs || 1e4);
    return fetch(url, { signal, cache: "no-store" }).then(function(r) {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    });
  }
  function fetchWithFallback(url) {
    const baseUrl = url.split("?")[0];
    const workerUrl = _mapToWorkerUrl(baseUrl);
    function _onOk(d) {
      _setApiHealth(baseUrl, "ok");
      _markFetchOk();
      try {
        const serialized = JSON.stringify({ data: d, time: Date.now() });
        if (serialized.length <= BC_MAX_BYTES) {
          localStorage.setItem(_g.cacheKey(baseUrl), serialized);
        }
      } catch (_) {
      }
      return d;
    }
    const primary = workerUrl ? _fetchOne(workerUrl + "?_=" + Date.now(), 4e3) : Promise.reject(new Error("no-worker-mapping"));
    function _openapiThenCache() {
      return _fetchOne(url, 8e3).then(_onOk).catch(function(e) {
        console.warn("API error:", baseUrl, e.message);
        try {
          const c = localStorage.getItem(_g.cacheKey(baseUrl));
          if (c) {
            const o = JSON.parse(c);
            if (Date.now() - o.time < 6e5) {
              _setApiHealth(baseUrl, "cached");
              return o.data;
            }
          }
        } catch (_) {
        }
        _setApiHealth(baseUrl, "fail");
        return null;
      });
    }
    return primary.then(_onOk).catch(function(workerErr) {
      if (workerErr && workerErr.message !== "no-worker-mapping") {
        console.warn("[fetch] worker miss:", workerErr.message);
      }
      const officialUrl = _mapToOfficialUrl(baseUrl);
      if (!officialUrl) return _openapiThenCache();
      return _fetchOne(officialUrl + "?_=" + Date.now(), 5e3).then(function(d) {
        if (!d || !Array.isArray(d.programs) || d.programs.length === 0) {
          throw new Error("official-empty");
        }
        const t = typeof _g.todayStr === "function" ? _g.todayStr() : "";
        const iso = t ? t.slice(0, 4) + "-" + t.slice(4, 6) + "-" + t.slice(6, 8) : "";
        if (iso && !d.programs.some(function(r) {
          return r && r.race_date === iso;
        })) {
          throw new Error("official-empty");
        }
        return _onOk(d);
      }).catch(function(offErr) {
        if (offErr && offErr.message !== "official-empty") {
          console.warn("[fetch] official miss, falling back to openapi:", offErr.message);
        }
        return _openapiThenCache();
      });
    });
  }
  function validateApiPayload(apiJson, key) {
    if (!apiJson || typeof apiJson !== "object") return false;
    if (!Array.isArray(apiJson[key])) return false;
    return true;
  }
  function indexByStadiumRace(apiJson, key) {
    if (!validateApiPayload(apiJson, key)) {
      if (apiJson) {
        console.warn("[schema] invalid payload for", key);
        try {
          _setApiHealth("/" + key + "/", "fail");
        } catch (_) {
        }
      }
      return null;
    }
    const arr = apiJson[key];
    const result = {};
    let todayIso = null;
    try {
      if (typeof _g.todayStr === "function") {
        const t = _g.todayStr();
        if (t && t.length === 8) {
          todayIso = t.slice(0, 4) + "-" + t.slice(4, 6) + "-" + t.slice(6, 8);
        }
      }
    } catch (_) {
    }
    arr.forEach(function(item) {
      if (todayIso && item.race_date && item.race_date !== todayIso) return;
      const sid = String(item.race_stadium_number);
      const rn = String(item.race_number);
      if (!result[sid]) result[sid] = {};
      result[sid][rn] = item;
    });
    return result;
  }
  function _pvWeather(p) {
    const n = function(a, b) {
      return +p[a] || +p[b] || 0;
    };
    return {
      wind_speed: n("race_wind", "wind_speed"),
      wind_direction: n("race_wind_direction_number", "wind_direction"),
      wave_height: n("race_wave", "wave_height"),
      temperature: n("race_temperature", "temperature"),
      water_temperature: n("race_water_temperature", "water_temperature"),
      weather_number: n("race_weather_number", "weather_number")
    };
  }
  function _wxAny(w) {
    return !!w && !!(w.temperature || w.water_temperature || w.wind_speed || w.wave_height || w.wind_direction);
  }
  function _pvBoats(bs) {
    if (!Array.isArray(bs)) return bs;
    const o = {};
    const byPos = bs.some(function(b) {
      return b && "racer_propeller" in b;
    });
    bs.forEach(function(b, i) {
      const n = b && (byPos ? i : b.racer_boat_number);
      if (n >= 1 && n <= 6 && !o[n]) {
        b.racer_boat_number = n;
        o[n] = b;
      }
    });
    return o;
  }
  function indexPreviews(apiJson) {
    const indexed = indexByStadiumRace(apiJson, "previews");
    if (!indexed) return null;
    for (const sid in indexed) {
      for (const rn in indexed[sid]) {
        const p = (
          /** @type {any} */
          indexed[sid][rn]
        );
        p.boats = _pvBoats(p.boats);
        p.weather = _pvWeather(p);
      }
    }
    return indexed;
  }
  function indexResults(apiJson) {
    const indexed = indexByStadiumRace(apiJson, "results");
    if (!indexed) return null;
    for (const sid in indexed) {
      for (const rn in indexed[sid]) {
        const r = (
          /** @type {any} */
          indexed[sid][rn]
        );
        const isFinished = r.race_technique_number != null;
        if (isFinished && r.boats && Array.isArray(r.boats)) {
          r.results = r.boats.filter(function(b) {
            return b.racer_place_number != null;
          }).map(function(b) {
            return {
              place: b.racer_place_number,
              racer_boat_number: b.racer_boat_number,
              racer_course_number: b.racer_course_number,
              racer_number: b.racer_number,
              racer_name: b.racer_name,
              racer_start_timing: b.racer_start_timing
            };
          });
        }
        if (r.payouts) r.refund = r.payouts;
        r.technique_number = r.race_technique_number;
        r.isFinished = isFinished;
        if (r.race_cancelled) r.isCancelled = true;
      }
    }
    return indexed;
  }
  function _filterStalePreviews(raw) {
    if (raw && !Array.isArray(raw.previews)) {
      console.warn("previews payload invalid shape \u2014 normalized to empty");
      return { previews: [], updated_at: raw.updated_at };
    }
    if (!raw || !raw.previews.length) return raw;
    const today = new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10);
    const firstDate = raw.previews[0].race_date || "";
    if (firstDate && firstDate !== today) {
      console.warn("\u516C\u5F0F API previews \u306F\u53E4\u3044(" + firstDate + " JST), \u5168\u4EF6 skip");
      return { previews: [], updated_at: raw.updated_at };
    }
    const filtered = raw.previews.filter(function(p) {
      const hasWeather = (p.race_wind || 0) > 0 || (p.race_water_temperature || 0) > 0 || (p.race_temperature || 0) > 0 || (p.race_wave || 0) > 0 || p.race_wind_direction_number != null;
      let bs = p.boats || [];
      if (!Array.isArray(bs))
        bs = Object.keys(bs).map(function(k) {
          return bs[k];
        });
      const hasExh = bs.some(function(b) {
        return b && ((b.racer_exhibition_time || 0) > 0 || b.racer_absent);
      });
      return hasWeather || hasExh;
    });
    if (filtered.length !== raw.previews.length) {
      console.info("previews: " + raw.previews.length + " \u2192 " + filtered.length + " (\u30C7\u30FC\u30BF\u672A\u53D6\u5F97\u306E\u30EC\u30FC\u30B9\u3092\u9664\u5916)");
    }
    return { previews: filtered, updated_at: raw.updated_at };
  }
  function _probeWorkerHealth() {
    try {
      if (typeof fetch !== "function") return;
      fetch(WORKER_BASE + "/health", { cache: "no-store" }).then(function(r) {
        return r.ok ? r.json() : null;
      }).then(function(j) {
        _g._workerHealthy = !!(j && j.ok);
      }).catch(function() {
        _g._workerHealthy = false;
      }).then(function() {
        if (typeof _g._renderApiHealthBanner === "function") _g._renderApiHealthBanner();
      });
    } catch (_) {
    }
  }
  _g.BC_MAX_BYTES = BC_MAX_BYTES;
  _g.WORKER_BASE = WORKER_BASE;
  _g._probeWorkerHealth = _probeWorkerHealth;
  _g._apiHealth = _apiHealth;
  if (typeof _g._lastFetchOkAt !== "number") _g._lastFetchOkAt = 0;
  _g._setApiHealth = _setApiHealth;
  _g._mapToWorkerUrl = _mapToWorkerUrl;
  _g._fetchOne = _fetchOne;
  _g.fetchWithFallback = fetchWithFallback;
  _g.validateApiPayload = validateApiPayload;
  _g.indexByStadiumRace = indexByStadiumRace;
  _g.indexPreviews = indexPreviews;
  _g._pvWeather = _pvWeather;
  _g._wxAny = _wxAny;
  _g.indexResults = indexResults;
  _g._filterStalePreviews = _filterStalePreviews;
})();

/* BUILD:DISCOVERY_OPENAPI:END */

/* BUILD:REPORTING_STATUS_BANNER:START */
"use strict";
(() => {
  // ../src/reporting/status_banner.js
  var _g = (
    /** @type {any} */
    globalThis
  );
  function _renderApiHealthBanner() {
    const banner = document.getElementById("apiHealthBanner");
    const msg = document.getElementById("apiHealthMsg");
    if (!banner || !msg) return;
    const health = _g._apiHealth || {};
    const fails = [];
    const cached = [];
    for (const k in health) {
      if (health[k] === "fail") fails.push(k);
      else if (health[k] === "cached") cached.push(k);
    }
    const workerDown = _g._workerHealthy === false;
    const originDown = _g._originDown === true;
    if (fails.length === 0 && cached.length === 0 && !workerDown && !originDown) {
      banner.style.display = "none";
      return;
    }
    const parts = [];
    if (originDown) parts.push("\u30A2\u30D7\u30EA\u306E\u914D\u4FE1\u5143\u306B\u3064\u306A\u304C\u308A\u307E\u305B\u3093 \u2014 \u7AEF\u672B\u5185\u306E\u63A7\u3048\u3067\u8868\u793A\u4E2D");
    if (workerDown) parts.push("\u30EA\u30A2\u30EB\u30BF\u30A4\u30E0\u914D\u4FE1\u304C\u505C\u6B62\u4E2D \u2014 \u76F4\u63A5\u53D6\u5F97\u306B\u5207\u66FF\u6E08\u307F");
    if (fails.length) parts.push("API\u53D6\u5F97\u5931\u6557: " + fails.join("/"));
    if (cached.length) parts.push("\u30AD\u30E3\u30C3\u30B7\u30E5\u4F7F\u7528\u4E2D: " + cached.join("/"));
    msg.textContent = parts.join(" / ") + " \u2014 \u8868\u793A\u304C\u53E4\u3044\u53EF\u80FD\u6027\u304C\u3042\u308A\u307E\u3059";
    banner.style.display = "block";
  }
  function _renderFreshness() {
    const el = document.getElementById("dataFreshness");
    if (!el) return;
    const now = Date.now();
    const fetchAt = _g._lastFetchOkAt || 0;
    const dataGen = _g._dataLatestUpdatedAt || 0;
    if (!fetchAt && !dataGen) {
      el.textContent = "";
      return;
    }
    function _ago(ms) {
      const sec = Math.max(0, Math.floor(ms / 1e3));
      if (sec < 60) return sec + "\u79D2\u524D";
      if (sec < 3600) return Math.floor(sec / 60) + "\u5206\u524D";
      return Math.floor(sec / 3600) + "\u6642\u9593\u524D";
    }
    const todayJst = new Date(now + 9 * 36e5).toISOString().slice(0, 10);
    if (dataGen) {
      const dataDate = new Date(dataGen + 9 * 36e5).toISOString().slice(0, 10);
      if (dataDate !== todayJst) {
        el.innerHTML = '<span style="color:#BDBDBD">\u{1F4A4} \u672C\u65E5\u30C7\u30FC\u30BF\u53D6\u5F97\u5F85\u3061</span>';
        return;
      }
    }
    let label;
    let color;
    if (dataGen) {
      const genMin = Math.floor((now - dataGen) / 6e4);
      label = "\u{1F552} " + _ago(now - dataGen);
      color = genMin < 15 ? "#A5D6A7" : genMin < 40 ? "#FFCC80" : "#FF8A80";
    } else {
      label = "\u{1F552} \u53D6\u5F97\u4E2D";
      color = "#BDBDBD";
    }
    let conn = "";
    const health = _g._apiHealth || {};
    const degraded = _g._workerHealthy === false || Object.keys(health).some((k) => health[k] === "fail");
    if (fetchAt) {
      const fsec = Math.floor((now - fetchAt) / 1e3);
      const fetchAgo = fsec < 5 ? "\u305F\u3063\u305F\u4ECA" : _ago(now - fetchAt);
      conn = fsec >= 300 ? '<span style="color:#FF8A80;font-size:0.85em"> \u30FB\u{1F4E1}\u63A5\u7D9A\u4E0D\u8ABF(' + _ago(now - fetchAt) + ")</span>" : degraded ? '<span style="color:#FFCC80;font-size:0.85em"> \u30FB\u{1F4E1}\u4E00\u90E8\u53D6\u5F97\u5931\u6557(\u53D6\u5F97 ' + fetchAgo + ")</span>" : '<span style="color:#81C784;font-size:0.85em"> \u30FB\u{1F4E1}\u63A5\u7D9AOK(\u53D6\u5F97 ' + fetchAgo + ")</span>";
    } else {
      conn = '<span style="color:#FFCC80;font-size:0.85em"> \u30FB\u{1F4E1}\u672A\u63A5\u7D9A</span>';
    }
    el.innerHTML = '<span style="color:' + color + '">' + label + "</span>" + conn;
  }
  _g._renderApiHealthBanner = _renderApiHealthBanner;
  _g._renderFreshness = _renderFreshness;
})();

/* BUILD:REPORTING_STATUS_BANNER:END */

/* BUILD:REPORTING_DEGRADED_BANNER:START */
"use strict";
(() => {
  // ../src/reporting/degraded_banner.js
  function _detectDegradedFeatures() {
    var out = [];
    var g = (
      /** @type {any} */
      globalThis
    );
    if (g._formTried && !g.formDB) out.push("\u9078\u624B\u30FB\u30E2\u30FC\u30BF\u30FC\u306E\u6210\u7E3E");
    var sdb = typeof stadiumDB !== "undefined" && stadiumDB ? stadiumDB : {};
    var sids = Object.keys(sdb);
    var withCwr = 0;
    for (var i = 0; i < sids.length; i++) {
      var cwr = sdb[sids[i]] && sdb[sids[i]].courseWinRate;
      if (cwr && Object.keys(cwr).length > 0) withCwr++;
    }
    if (withCwr < 20) out.push("\u5834\u5225\u30B3\u30FC\u30B9\u50BE\u5411");
    var rdb = typeof racerDB !== "undefined" && racerDB ? racerDB : {};
    var rids = Object.keys(rdb).slice(0, 200);
    if (rids.length >= 50) {
      var withForm = 0;
      for (var j = 0; j < rids.length; j++) {
        var rr = rdb[rids[j]] && rdb[rids[j]].recentResults;
        if (Array.isArray(rr) && rr.length >= 5) withForm++;
      }
      if (withForm / rids.length < 0.3) out.push("\u76F4\u8FD1\u30D5\u30A9\u30FC\u30E0");
    }
    return out;
  }
  function _renderDegradedBanner() {
    if (typeof document === "undefined") return;
    var el = document.getElementById("degradedBanner");
    if (!el) return;
    var missing = _detectDegradedFeatures();
    if (missing.length === 0) {
      el.style.display = "none";
      return;
    }
    el.textContent = "\u26A0 " + missing.join(" / ") + " \u306E\u30C7\u30FC\u30BF\u304C\u672A\u53D6\u5F97\u3067\u3059\u3002\u3053\u308C\u3089\u3092\u9664\u3044\u305F\u30B9\u30B3\u30A2\u3067\u4E88\u60F3\u3057\u3066\u3044\u307E\u3059\u3002";
    el.style.display = "block";
    try {
      console.error("[degraded] unavailable features: " + missing.join(","));
    } catch (_) {
    }
  }
  globalThis._detectDegradedFeatures = _detectDegradedFeatures;
  globalThis._renderDegradedBanner = _renderDegradedBanner;
})();

/* BUILD:REPORTING_DEGRADED_BANNER:END */

// ===============================================
// DB MANAGEMENT (PRESERVED)
// ===============================================
// ===============================================
// X7: バックテスト (R-16)
// ===============================================
//
// 保存履歴（boatrace_history）を「もし EV>=N かつ Kelly 比率 K で買っていたら」の前提で
// 後付け評価し、ROI / 的中率 / 投資総額 / 払戻総額 / 最大連敗 / シャープレシオ を算出。
//
// 制約: history に odds スナップショットが無いため、当時の EV は厳密再現できない。
// → 簡易シミュレーション: 推奨済の trifecta_bets / exacta_bets を「3連単 100円ずつ均等買い」
//   と仮定した参照値、および「現在保存されている payout3 / payout2」で集計。
//
// より精緻な EV 再現は odds アーカイブが揃ってから X7+α で実装。

/* BUILD:ANALYSIS_BACKTEST:START */
"use strict";
(() => {
  // ../src/analysis/backtest.js
  var _g = (
    /** @type {any} */
    globalThis
  );
  function _btParseDate(yyyymmdd) {
    if (!yyyymmdd || typeof yyyymmdd !== "string" || yyyymmdd.length !== 8) return null;
    return new Date(
      parseInt(yyyymmdd.slice(0, 4), 10),
      parseInt(yyyymmdd.slice(4, 6), 10) - 1,
      parseInt(yyyymmdd.slice(6, 8), 10)
    );
  }
  function runBacktestEngine(history, opt) {
    opt = opt || {};
    const periodDays = opt.periodDays != null ? opt.periodDays : 14;
    const stakePerBet = opt.stakePerBet || 100;
    const ledger = [];
    let cutoff = null;
    if (periodDays > 0) {
      const d = /* @__PURE__ */ new Date();
      d.setDate(d.getDate() - periodDays);
      cutoff = d;
    }
    history.forEach(function(h) {
      if (!h || !Array.isArray(h.actual) || !h.actual.length) return;
      if (cutoff) {
        const hd = _btParseDate(h.date);
        if (!hd || hd < cutoff) return;
      }
      ledger.push(h);
    });
    let totalBets = 0, totalStake = 0, totalPayout = 0;
    let hits3 = 0, hits2 = 0, races2 = 0;
    const dailyROI = {};
    let maxDD = 0, currentLoss = 0;
    const byType = {
      honmei: { n: 0, hits: 0, payout: 0 },
      middle: { n: 0, hits: 0, payout: 0 },
      ana: { n: 0, hits: 0, payout: 0 }
    };
    const byStadium = {};
    ledger.sort(function(a, b) {
      return (a.date || "").localeCompare(b.date || "");
    });
    ledger.forEach(function(h) {
      const bets3n = (h.trifecta_bets || []).length;
      const bets2n = (h.exacta_bets || []).length;
      const stake = (bets3n + bets2n) * stakePerBet;
      const payout = (h.payout3 || 0) + (h.payout2 || 0);
      totalBets += bets3n + bets2n;
      totalStake += stake;
      totalPayout += payout;
      if (h.trifecta_hit) hits3++;
      if (h.exacta_hit) hits2++;
      if (bets2n > 0) races2++;
      const rt = h.raceType || "middle";
      if (byType[rt]) {
        byType[rt].n++;
        if (h.trifecta_hit) byType[rt].hits++;
        byType[rt].payout += h.payout3 || 0;
      }
      const sid = parseInt(h.stadium);
      if (sid && sid >= 1 && sid <= 24) {
        if (!byStadium[sid])
          byStadium[sid] = {
            sid,
            name: typeof _g.STADIUMS === "object" && _g.STADIUMS[sid] || "\u5834" + sid,
            n: 0,
            hits3: 0,
            hits2: 0,
            stake: 0,
            payout: 0,
            payout3: 0,
            // Tier 2 (2026-05-24): Bootstrap CI 用に per-race (stake, payout) を保持
            races: []
          };
        const ss = byStadium[sid];
        ss.n++;
        ss.stake += stake;
        ss.payout += payout;
        ss.payout3 += h.payout3 || 0;
        if (ss.races) ss.races.push({ stake, payout });
        if (h.trifecta_hit) ss.hits3++;
        if (h.exacta_hit) ss.hits2++;
      }
      const net = payout - stake;
      if (net < 0) {
        currentLoss += -net;
        maxDD = Math.max(maxDD, currentLoss);
      } else {
        currentLoss = 0;
      }
      const d = h.date || "unknown";
      if (!dailyROI[d]) dailyROI[d] = { stake: 0, payout: 0, n: 0 };
      dailyROI[d].stake += stake;
      dailyROI[d].payout += payout;
      dailyROI[d].n++;
    });
    const roi = totalStake > 0 ? totalPayout / totalStake : 0;
    const hitRate3 = ledger.length > 0 ? hits3 / ledger.length : 0;
    const hitRate2 = races2 > 0 ? hits2 / races2 : 0;
    const dailyReturns = Object.keys(dailyROI).map(function(d) {
      const s = dailyROI[d].stake;
      return s > 0 ? (dailyROI[d].payout - s) / s : 0;
    });
    const meanR = dailyReturns.length > 0 ? dailyReturns.reduce(function(a, b) {
      return a + b;
    }, 0) / dailyReturns.length : 0;
    const varR = dailyReturns.length > 1 ? dailyReturns.reduce(function(a, r) {
      return a + (r - meanR) * (r - meanR);
    }, 0) / (dailyReturns.length - 1) : 0;
    const stdR = Math.sqrt(varR);
    const sharpe = stdR > 0 ? meanR / stdR : 0;
    const calibration = _computeCalibrationMetrics(ledger);
    for (const sid in byStadium) {
      const ss = byStadium[sid];
      ss.roi = ss.stake > 0 ? ss.payout / ss.stake : 0;
      ss.roiCI = _bootstrapROICI(ss.races || [], 1e3);
      delete ss.races;
    }
    return {
      samples: ledger.length,
      totalBets,
      totalStake,
      totalPayout,
      netProfit: totalPayout - totalStake,
      roi,
      hitRate3,
      hitRate2,
      races2,
      maxDrawdown: maxDD,
      sharpe,
      byType,
      byStadium,
      dailyROI,
      period: periodDays,
      logLoss: calibration.logLoss,
      brier: calibration.brier,
      ece: calibration.ece,
      calibratedSamples: calibration.n,
      leakageNote: "NOTE: \u65E2\u5B58\u5C65\u6B74\u306F\u4E88\u60F3\u6642\u70B9\u3067\u65E2\u306B L2 \u5B66\u7FD2\u304C\u53CD\u6620\u6E08\u307F\u306E\u305F\u3081 look-ahead leakage \u306E\u53EF\u80FD\u6027\u3042\u308A\u3002\u5B8C\u5168\u306A forward-chain \u8A55\u4FA1\u306B\u306F runForwardChainBacktest() \u3092\u4F7F\u7528"
    };
  }
  function runForwardChainBacktest(history, opt) {
    opt = opt || {};
    const warmup = opt.warmupRaces != null ? opt.warmupRaces : 30;
    const sorted = (history || []).slice().filter(function(h) {
      return h.actual && h.actual.length > 0 && Array.isArray(h.mark_probs);
    });
    sorted.sort(function(a, b) {
      const d = (a.date || "").localeCompare(b.date || "");
      if (d !== 0) return d;
      return (a.stadium || 0) - (b.stadium || 0) || (a.race || 0) - (b.race || 0);
    });
    const evalSet = sorted.slice(warmup);
    const cal = _computeCalibrationMetrics(evalSet);
    return {
      totalSamples: sorted.length,
      warmupSkipped: Math.min(warmup, sorted.length),
      evaluatedSamples: evalSet.length,
      logLoss: cal.logLoss,
      brier: cal.brier,
      ece: cal.ece,
      note: "\u6642\u7CFB\u5217\u9806\u3067 warmup \u5F8C\u306E\u30EC\u30FC\u30B9\u306E\u307F\u8A55\u4FA1\u3002\u5B8C\u5168\u306A forward-chain \u518D\u5B66\u7FD2\u306B\u306F\u30EC\u30FC\u30B9\u6642\u70B9\u306E features \u4FDD\u5B58\u304C\u5FC5\u8981"
    };
  }
  function _bootstrapROICI(races, nResamples) {
    nResamples = nResamples || 1e3;
    if (!Array.isArray(races) || races.length < 10) return null;
    const n = races.length;
    const rois = new Array(nResamples);
    let seed = Date.now() >>> 0 | 1;
    const _rand = function() {
      seed = seed * 1664525 + 1013904223 >>> 0;
      return seed / 4294967295;
    };
    for (let r = 0; r < nResamples; r++) {
      let sumStake = 0;
      let sumPayout = 0;
      for (let i = 0; i < n; i++) {
        const idx = Math.floor(_rand() * n);
        sumStake += races[idx].stake;
        sumPayout += races[idx].payout;
      }
      rois[r] = sumStake > 0 ? sumPayout / sumStake : 0;
    }
    rois.sort(function(a, b) {
      return a - b;
    });
    const loIdx = Math.floor(nResamples * 0.025);
    const hiIdx = Math.ceil(nResamples * 0.975) - 1;
    return { lo: rois[loIdx], hi: rois[hiIdx], n };
  }
  function _computeReliabilityBins(entries) {
    const bins = [];
    for (let i = 0; i < 10; i++) bins.push({ sum: 0, hit: 0, n: 0 });
    entries.forEach(function(h) {
      if (!h.actual || !h.actual.length || !Array.isArray(h.mark_probs)) return;
      const winner = h.actual[0];
      const probs = {};
      h.mark_probs.forEach(function(mp) {
        probs[mp.boat] = mp.prob;
      });
      for (let b = 1; b <= 6; b++) {
        const p = probs[b];
        if (!Number.isFinite(p) || p <= 0 || p >= 1) continue;
        const binIdx = Math.min(9, Math.floor(p * 10));
        bins[binIdx].sum += p;
        bins[binIdx].n += 1;
        if (b === winner) bins[binIdx].hit += 1;
      }
    });
    return bins.map(function(b, i) {
      return {
        binStart: i / 10,
        binEnd: (i + 1) / 10,
        avgP: b.n > 0 ? b.sum / b.n : 0,
        actRate: b.n > 0 ? b.hit / b.n : 0,
        n: b.n
      };
    });
  }
  function _computeCalibrationMetrics(entries) {
    let logLossSum = 0, brierSum = 0, n = 0, eceN = 0;
    const bins = [];
    for (let i = 0; i < 10; i++) bins.push({ sum: 0, hit: 0, n: 0 });
    entries.forEach(function(h) {
      if (!h.actual || !h.actual.length || !Array.isArray(h.mark_probs)) return;
      const winner = h.actual[0];
      const probs = {};
      h.mark_probs.forEach(function(mp) {
        probs[mp.boat] = mp.prob;
      });
      const pWin = probs[winner];
      if (!Number.isFinite(pWin) || pWin <= 0 || pWin >= 1) return;
      logLossSum += -Math.log(pWin);
      for (let b = 1; b <= 6; b++) {
        const p = probs[b] || 0;
        const y = b === winner ? 1 : 0;
        brierSum += (p - y) * (p - y);
      }
      for (let b2 = 1; b2 <= 6; b2++) {
        const pb = probs[b2];
        if (!Number.isFinite(pb) || pb <= 0 || pb >= 1) continue;
        const binIdx = Math.min(9, Math.floor(pb * 10));
        bins[binIdx].sum += pb;
        bins[binIdx].n += 1;
        if (b2 === winner) bins[binIdx].hit += 1;
        eceN++;
      }
      n++;
    });
    const logLoss = n > 0 ? logLossSum / n : 0;
    const brier = n > 0 ? brierSum / n : 0;
    let ece = 0;
    bins.forEach(function(b) {
      if (b.n === 0) return;
      const avgP = b.sum / b.n;
      const actRate = b.hit / b.n;
      ece += b.n / Math.max(1, eceN) * Math.abs(avgP - actRate);
    });
    return { logLoss, brier, ece, n };
  }
  _g._btParseDate = _btParseDate;
  _g.runBacktestEngine = runBacktestEngine;
  _g.runForwardChainBacktest = runForwardChainBacktest;
  _g._computeCalibrationMetrics = _computeCalibrationMetrics;
  _g._bootstrapROICI = _bootstrapROICI;
  _g._computeReliabilityBins = _computeReliabilityBins;
})();

/* BUILD:ANALYSIS_BACKTEST:END */

function runBacktest(){
  var resultDiv = document.getElementById('btResult');
  var detailsDiv = document.getElementById('btDetails');
  resultDiv.innerHTML = '<div class="card"><div style="padding:12px;text-align:center">⏳ 計算中...</div></div>';
  detailsDiv.innerHTML = '';

  var opt = {
    periodDays: parseInt(document.getElementById('btPeriod').value, 10),
    stakePerBet: 100,
  };
  // 2026-12-08: 成績と同じく、同じレースの行は 1 つにしてから数える
  if(typeof _dedupHistory==='function') _dedupHistory();
  var history = safeParse('boatrace_history', []);

  setTimeout(function(){
    var r = runBacktestEngine(history, opt);
    var roiPct = (r.roi * 100).toFixed(1);
    var roiColor = r.roi >= 1.0 ? 'var(--success)' : r.roi >= 0.85 ? 'var(--warn)' : 'var(--danger)';
    var html = '<div class="card"><div class="p-12">';
    html += '<div class="card-title">📈 バックテスト結果</div>';
    html += '<table class="text-w-full-12"><tbody>';
    html += '<tr><td>対象レース</td><td class="ta-r">'+r.samples+' R</td></tr>';
    html += '<tr><td>投資総額</td><td class="ta-r">¥'+r.totalStake.toLocaleString()+'</td></tr>';
    html += '<tr><td>払戻総額</td><td class="ta-r">¥'+r.totalPayout.toLocaleString()+'</td></tr>';
    html += '<tr><td>純損益</td><td style="text-align:right;color:'+(r.netProfit>=0?'var(--success)':'var(--danger)')+';font-weight:700">'
            +(r.netProfit>=0?'+':'')+'¥'+r.netProfit.toLocaleString()+'</td></tr>';
    html += '<tr><td><b>回収率</b></td><td style="text-align:right;color:'+roiColor+';font-weight:700;font-size:14px">'+roiPct+'%</td></tr>';
    html += '<tr><td>3連単的中率</td><td class="ta-r">'+(r.hitRate3*100).toFixed(1)+'%</td></tr>';
    // 2026-12-10: 2連単を買ったレースが無い時は出さない（成績タブ・日別と同じ）。分母は 2連単を買ったレースの数
    if(r.races2 > 0){
      html += '<tr><td>2連単的中率'+(r.races2 < r.samples ? '<br><span style="font-size:11px;color:var(--text-dim)">対象 '+r.races2+' R</span>' : '')+'</td><td class="ta-r">'+(r.hitRate2*100).toFixed(1)+'%</td></tr>';
    }
    html += '<tr><td>最大ドローダウン</td><td class="ta-r">¥'+r.maxDrawdown.toLocaleString()+'</td></tr>';
    html += '<tr><td>シャープレシオ</td><td class="ta-r">'+r.sharpe.toFixed(2)+'</td></tr>';
    html += '</tbody></table>';
    html += '</div></div>';
    resultDiv.innerHTML = html;

    // タイプ別内訳
    var dh = '<div class="card"><div class="p-12">';
    dh += '<div class="card-title">レースタイプ別</div>';
    dh += '<table class="text-w-full-12"><thead><tr><th>タイプ</th><th>R数</th><th>3連単的中</th><th>払戻合計</th></tr></thead><tbody>';
    ['honmei','middle','ana'].forEach(function(t){
      var tt = r.byType[t];
      var lbl = t==='honmei'?'⚡本命':t==='middle'?'📊混戦':'🔥穴';
      dh += '<tr><td>'+lbl+'</td><td class="ta-r">'+tt.n+'</td>'
         +'<td class="ta-r">'+tt.hits+' ('+(tt.n>0?(tt.hits/tt.n*100).toFixed(1):0)+'%)</td>'
         +'<td class="ta-r">¥'+tt.payout.toLocaleString()+'</td></tr>';
    });
    dh += '</tbody></table>';
    dh += '<div style="font-size:11px;color:var(--text-dim);margin-top:8px">'
       + '※ 簡易バックテスト: 各推奨買い目を ¥'+opt.stakePerBet+' ずつ均等購入したと仮定。'
       + '</div>';
    dh += '</div></div>';

    // B17 (2026-05-17): 場別集計テーブル
    // Tier 2 (2026-05-24): Bootstrap 95% CI を併記して「systematically losing 場」を判別可能に
    var stadArr = [];
    for(var ssid in r.byStadium) stadArr.push(r.byStadium[ssid]);
    if(stadArr.length > 0){
      stadArr.forEach(function(ss){
        ss.roi = ss.stake > 0 ? ss.payout / ss.stake : 0;
        ss.hitRate3 = ss.n > 0 ? ss.hits3 / ss.n : 0;
      });
      stadArr.sort(function(a,b){ return b.roi - a.roi; });
      dh += '<div class="card"><div class="p-12">';
      dh += '<div class="card-title">場別 (回収率順 + 95% CI)</div>';
      dh += '<table class="text-w-full-12"><thead><tr><th>場</th><th>R数</th><th>的中</th><th>回収率</th><th>95% CI</th><th>判定</th></tr></thead><tbody>';
      stadArr.forEach(function(ss){
        var roiPct = (ss.roi * 100).toFixed(0);
        var roiClass = ss.roi >= 1.0 ? 'recovery-positive' : (ss.roi >= 0.8 ? '' : 'recovery-negative');
        var ciStr = '—', verdict = '<span style="color:var(--text-dim)">N 不足</span>';
        if(ss.roiCI){
          var lo = (ss.roiCI.lo * 100).toFixed(0);
          var hi = (ss.roiCI.hi * 100).toFixed(0);
          ciStr = '['+lo+'%, '+hi+'%]';
          // CI が完全に 1.0 (100%) 未満なら統計的に「負け確実」 → avoid
          // CI が完全に 1.0 (100%) 超なら統計的に「勝ち確実」 → favor (現実的にはほぼ起きない)
          if(ss.roiCI.hi < 1.0)
            verdict = '<span style="color:var(--danger);font-weight:700">🚫 avoid</span>';
          else if(ss.roiCI.lo > 1.0)
            verdict = '<span style="color:var(--success);font-weight:700">⭐ favor</span>';
          else
            verdict = '<span style="color:var(--text-dim)">未確定</span>';
        }
        dh += '<tr><td><b>'+escText(ss.name)+'</b></td>'
            + '<td class="ta-r">'+ss.n+'</td>'
            + '<td class="ta-r">'+ss.hits3+' ('+(ss.hitRate3*100).toFixed(0)+'%)</td>'
            + '<td class="ta-r '+roiClass+'">'+roiPct+'%</td>'
            + '<td class="ta-r" style="font-size:11px">'+ciStr+'</td>'
            + '<td class="ta-r">'+verdict+'</td></tr>';
      });
      dh += '</tbody></table>';
      dh += '<div style="font-size:11px;color:var(--text-dim);margin-top:6px">'
         + '※ 95% CI は Bootstrap (1000 リサンプリング) で算出。<b>🚫 avoid</b>= CI 全域が 100% 未満 (統計的に負け)。<b>⭐ favor</b>= CI 全域が 100% 超 (公営競技の控除率 25% を超える勝ち、ほぼ起きない)。N&lt;10 件は CI 算出不能。</div>';
      dh += '</div></div>';
    }

    // Tier 2 (2026-05-24): Reliability diagram (calibration plot)
    // 予測確率 (X) vs 実際の的中率 (Y) を 10 bin で表示。対角線が完全校正。
    // 「70% 当たると言ったレースは本当に 70% 当たっているか」を可視化。
    try {
      var binsArr = _computeReliabilityBins(history);
      var binCount = 0;
      binsArr.forEach(function(b){ if(b.n > 0) binCount++; });
      if(binCount >= 3){
        dh += '<div class="card"><div class="p-12">';
        dh += '<div class="card-title">📊 Reliability Diagram (確率校正検証)</div>';
        dh += '<div style="font-size:11px;color:var(--text-sub);margin-bottom:8px">予測確率 (X) vs 実際の 1 着率 (Y)。対角線 (= 完全校正) に近いほど予測精度が高い。bars 上の点を結ぶ線が対角を <b>下回る</b>=過信 (overconfident)、<b>上回る</b>=過小評価。</div>';
        // 簡易 ASCII chart (Chart.js 動的 import より軽量)
        dh += '<table class="text-w-full-12" style="font-size:11px"><thead><tr><th>予測 bin</th><th>件数</th><th>平均予測%</th><th>実 1 着率%</th><th>差分</th><th>視覚</th></tr></thead><tbody>';
        binsArr.forEach(function(b){
          if(b.n === 0) return;
          var label = (b.binStart*100).toFixed(0)+'-'+(b.binEnd*100).toFixed(0)+'%';
          var predPct = (b.avgP*100).toFixed(1);
          var actPct = (b.actRate*100).toFixed(1);
          var diff = (b.actRate - b.avgP) * 100;
          var diffStr = (diff >= 0 ? '+' : '') + diff.toFixed(1) + '%';
          var diffColor = Math.abs(diff) < 5 ? 'var(--success)' : Math.abs(diff) < 15 ? 'var(--warn)' : 'var(--danger)';
          // 視覚: bar 風 (実 1 着率を bin の左端から伸ばす)
          var barWidth = Math.min(100, b.actRate * 100);
          var diagonal = (b.binStart + b.binEnd) * 50; // bin の中央が完全校正なら何 % か
          var bar = '<div style="position:relative;height:14px;background:#f5f5f5;border-radius:2px;overflow:hidden">'
            + '<div style="position:absolute;left:0;top:0;height:100%;width:'+barWidth+'%;background:linear-gradient(90deg,#2196F3,#4CAF50);opacity:.7"></div>'
            + '<div style="position:absolute;left:'+diagonal+'%;top:0;width:2px;height:100%;background:#000"></div>'
            + '</div>';
          dh += '<tr><td><b>'+label+'</b></td>'
              + '<td class="ta-r">'+b.n+'</td>'
              + '<td class="ta-r">'+predPct+'%</td>'
              + '<td class="ta-r">'+actPct+'%</td>'
              + '<td class="ta-r" style="color:'+diffColor+';font-weight:700">'+diffStr+'</td>'
              + '<td style="min-width:120px">'+bar+'</td></tr>';
        });
        dh += '</tbody></table>';
        dh += '<div style="font-size:11px;color:var(--text-dim);margin-top:6px">'
           + '※ 黒い縦線=完全校正点、青緑バー=実 1 着率。差分が ±5% 以内なら校正良好、±15% 超は要再校正。<br>'
           + '※ 「設定→確率校正 (Platt) 再校正」で改善可能。'
           + '</div>';
        dh += '</div></div>';
      }
    } catch(e){}

    detailsDiv.innerHTML = dh;
  }, 50);
}

// ===============================================
// X6: 節間調整 / モーター急変警告 / 対戦相性
// ===============================================

// 線形回帰の slope（最小二乗）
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

// 節間調整スコア (R-07): 同一節中のモーター 2連率 / 着順の推移
/* BUILD:ANALYSIS_WIND_TABLE:START */
"use strict";
(() => {
  // ../src/analysis/wind_table.js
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
})();

/* BUILD:ANALYSIS_WIND_TABLE:END */
/* BUILD:ANALYSIS_FORM_STATE:START */
"use strict";
(() => {
  // ../src/analysis/form_state.js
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
})();

/* BUILD:ANALYSIS_FORM_STATE:END */
/* BUILD:ANALYSIS_SCORE_HELPERS:START */
"use strict";
(() => {
  // ../src/analysis/score_helpers.js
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
})();

/* BUILD:ANALYSIS_SCORE_HELPERS:END */

// R-13: モーター急変警告 — 現在 UI 未使用だがテスト (test_series_pairwise.js) でカバー済
function motorTrendWarning(rid, sid){
  var r = seriesAdjustmentScore(rid, sid);
  if(r.samples < 3) return null;
  if(r.slope >= +3) return { kind: 'up', text: 'モーター上昇中(+'+r.slope.toFixed(1)+'/日)' };
  if(r.slope <= -3) return { kind: 'down', text: 'モーター下降中('+r.slope.toFixed(1)+'/日)' };
  return null;
}

// P2-3: pairwise matchup の人間可読サマリ（race detail で TOP3 表示）
//   既存 pairwiseDB を活用。サンプル 5件以上、勝率差 20%以上の対戦のみ抽出。
function _renderPairwiseSummary(boats){
  if(!Array.isArray(boats) || boats.length < 2) return '';
  if(typeof pairwiseDB === 'undefined' || !pairwiseDB) return '';
  var insights = [];
  for(var i=0;i<boats.length;i++){
    for(var j=i+1;j<boats.length;j++){
      var a = boats[i], b = boats[j];
      var ridA = a.racer_number||0, ridB = b.racer_number||0;
      if(!ridA || !ridB) continue;
      var key = (ridA < ridB) ? ridA+'-'+ridB : ridB+'-'+ridA;
      var rec = pairwiseDB[key];
      if(!rec || rec.races < 5) continue;
      var aWins = rec.head2head[String(ridA)] || 0;
      var bWins = rec.head2head[String(ridB)] || 0;
      var diff = (aWins - bWins) / rec.races;
      if(Math.abs(diff) >= 0.20){
        insights.push({
          aBoat: a.racer_boat_number, bBoat: b.racer_boat_number,
          aWins: aWins, bWins: bWins, races: rec.races,
          advantage: diff > 0 ? a.racer_boat_number : b.racer_boat_number,
          absDiff: Math.abs(diff)
        });
      }
    }
  }
  if(insights.length === 0) return '';
  insights.sort(function(x,y){ return y.absDiff - x.absDiff; });
  var top = insights.slice(0, 3);
  var html = '<div style="margin-top:10px;padding:8px;background:#F3F8FF;border-left:3px solid var(--accent);border-radius:4px;font-size:11px">'
    + '<div style="font-weight:700;margin-bottom:4px">🤝 過去対戦データ (TOP'+top.length+')</div>';
  top.forEach(function(it){
    html += '<div>'+it.aBoat+'号艇 vs '+it.bBoat+'号艇: '
      + it.aWins+'勝'+it.bWins+'敗 ('+it.races+'戦) '
      + '<span style="color:var(--success);font-weight:700">→ '+it.advantage+'号艇有利</span></div>';
  });
  html += '</div>';
  return html;
}

// R-09: 対戦相性スコア（他艇との pairwise 履歴）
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

// 節間調整 / 対戦相性データを results から学習
// 2026-12-08: 端末の学習を 1 レースにつき 1 回だけにする印。対戦成績・進入・ST の学習は、起動のたびに、その日の
//   結果・展示を全部足し直していた（同じレースを何度も数える。CLAUDE.md §7 の「画面を更新するたびに数え直す」）。
//   種類 (kind) ごとに「日付_場_R」を覚える。古い印から捨てる（L2_KEY_LIMIT）。
function _learnOnce(kind, date, sid, rn){
  var all = globalThis._learnApplied;
  if(!all) all = globalThis._learnApplied = _bootParseLS('boatrace_learn_applied', {});
  if(!all[kind] || typeof all[kind] !== 'object') all[kind] = {};
  var k = date + '_' + parseInt(sid) + '_' + parseInt(rn);
  if(all[kind][k]) return false;
  all[kind][k] = 1;
  globalThis._learnAppliedDirty = true;
  return true;
}
function _saveLearnOnce(){
  if(!globalThis._learnAppliedDirty) return;
  var all = globalThis._learnApplied || {};
  for(var kind in all){
    var ks = Object.keys(all[kind] || {});
    if(ks.length > L2_KEY_LIMIT) ks.slice(0, ks.length - L2_KEY_LIMIT).forEach(function(k){ delete all[kind][k]; });
  }
  safeSet('boatrace_learn_applied', all);
  globalThis._learnAppliedDirty = false;
}
function learnSeriesAndPairwiseFromResults(resultsJson){
  if(!resultsJson) return;
  var today = todayStr();
  for(var sid in resultsJson){
    var races = resultsJson[sid];
    for(var rn in races){
      var race = races[rn];
      if(!race || !race.results) continue;
      // 2026-12-08: そろった結果を 1 レース 1 回だけ（_learnOnce）
      if(!_resultReady(race)) continue;
      if(!_learnOnce('pair', String(race.race_date || '').replace(/-/g,'') || today, sid, rn)) continue;
      var sortedRes = race.results.slice().sort(function(a,b){return a.place-b.place});

      // 節間追跡（個人別 — racerDB 在籍者のみ）
      sortedRes.forEach(function(r){
        var rid = r.racer_number || 0;
        if(!rid || !racerDB[rid]) return;
        var rdb = racerDB[rid];
        if(!rdb.seriesProgress) rdb.seriesProgress = {};
        if(!rdb.seriesProgress[String(sid)]) rdb.seriesProgress[String(sid)] = [];
        var prog = rdb.seriesProgress[String(sid)];
        // 当日エントリが既にあれば motorRate 更新、なければ追加
        var existing = prog.find(function(p){return p.date===today;});
        var motorRate = pf(r.racer_assigned_motor_top_2_percent);
        if(existing){
          if(motorRate > 0) existing.motorRate = (existing.motorRate || 0) * 0.5 + motorRate * 0.5;
          existing.lastFinish = r.place;
        } else {
          prog.push({ date: today, motorRate: motorRate, finish: [r.place], lastFinish: r.place });
        }
        // 7 日以上前を削除
        if(prog.length > 7) rdb.seriesProgress[String(sid)] = prog.slice(-7);
      });

      // 対戦相性（pairwise: 場の同レース内、j>i ループで 1 ペア 1 回）
      // 旧版は外/内の両方向で同ペアを 2 回カウントしていた（races/head2head 共に倍化）。
      // 失格艇 (place が 1〜6 の整数でない) は除外して誤クレジット防止。
      for(var ii=0; ii<sortedRes.length; ii++){
        var rA = sortedRes[ii];
        var ridA = rA && rA.racer_number || 0;
        var pA = rA && rA.place;
        if(!ridA || !(pA >= 1 && pA <= 6)) continue;
        for(var jj=ii+1; jj<sortedRes.length; jj++){
          var rB = sortedRes[jj];
          var ridB = rB && rB.racer_number || 0;
          var pB = rB && rB.place;
          if(!ridB || ridB === ridA || !(pB >= 1 && pB <= 6)) continue;
          var key = (ridA < ridB) ? (ridA+'-'+ridB) : (ridB+'-'+ridA);
          if(!pairwiseDB[key]) pairwiseDB[key] = { races: 0, head2head: {} };
          var pr = pairwiseDB[key];
          pr.races++;
          if(pA !== pB){
            var winner = (pA < pB) ? ridA : ridB;
            pr.head2head[String(winner)] = (pr.head2head[String(winner)] || 0) + 1;
          }
        }
      }
    }
  }
  // 保存
  safeSet('boatrace_pairwiseDB', pairwiseDB);
  _saveLearnOnce();
  saveDB();
}

// ===============================================
// X5: 局面別予測（シナリオ展開モデル R-12 / グレード別補正 R-15）
// ===============================================
//
// 1着確率を直接出すのではなく、
//   1) 展開シナリオ（逃げ / 差し / まくり / まくり差し / その他）の確率分布を予測
//   2) 各シナリオ条件下の 2着 / 3着分布を加重平均
// で 1-2-3 着の同時分布を組み立てる。

// グレード別シナリオ事前分布
// グレード番号: 0=一般, 1=G3, 2=G2, 3=G1, 4=SG, 5=女子戦
var SCENARIO_PRIORS_BY_GRADE = {
  0:  { nige: 0.55, sashi: 0.15, makuri: 0.15, makuriSashi: 0.10, other: 0.05 },  // 一般
  1:  { nige: 0.55, sashi: 0.18, makuri: 0.13, makuriSashi: 0.10, other: 0.04 },
  2:  { nige: 0.50, sashi: 0.18, makuri: 0.17, makuriSashi: 0.10, other: 0.05 },
  3:  { nige: 0.48, sashi: 0.20, makuri: 0.17, makuriSashi: 0.10, other: 0.05 },
  4:  { nige: 0.45, sashi: 0.22, makuri: 0.18, makuriSashi: 0.10, other: 0.05 },  // SG はトップ選手で逃げ崩れも多い
  5:  { nige: 0.65, sashi: 0.13, makuri: 0.10, makuriSashi: 0.07, other: 0.05 },  // 女子戦は逃げ率高
};

// シナリオ × 1-2-3 着分布のテンプレート
// key: 1-2-3 形式の艇番号並び
// 6艇すべてが同等と仮定した時の代表例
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

/* BUILD:ANALYSIS_PREDICT_SCENARIOS:START */
"use strict";
(() => {
  // ../src/analysis/predict_scenarios.js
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
})();

/* BUILD:ANALYSIS_PREDICT_SCENARIOS:END */

// ===============================================
// X4: 環境データ（潮汐 R-02 / 場別風向 R-10 / 風×波交差項 R-14）
// ===============================================

// 風向の番号（公式の直前情報ページの is-windN）と、追い風 / 向かい風の判定。
// 2026-11-27: 番号は方位ではない。スタンドを下・1 マークを右に描いたコース図の上の矢印で、風の吹いていく向きを
//   表す。1 = 上向き（スタンド側 → バック側）から時計回りに 22.5° 刻み、17 = 無風。艇はホームストレッチを
//   左 → 右に走るので、右向き (5) が追い風、左向き (13) が向かい風。それぞれ ±45° までを追い風 / 向かい風と扱う。
//   従来は「1 = 北 … 16 = 北北西」の方位と仮定し、7 場だけ場別の表、残りは全場共通の表で判定していた。
//   どちらも公式の番号の意味と合わない。上流の気象が届いたレースでは、その読み方で判定していた（全場共通の表は
//   3〜5 と 11 が正しい番号と重なるだけ）。気象が届く前のレースは、風速 0 で判定そのものが働いていなかった。
//   確かめ方: 公式の矢印の画像 (icon_wind1_N.png) と、2026-11-19 桐生・11-20 宮島の実測
//   （方位の画像 is-directionN と合わせると、どちらも冬型の西風）。
var HEAD_WIND_DIRS = [11,12,13,14,15];
var TAIL_WIND_DIRS = [3,4,5,6,7];

function isHeadWind(wd){
  return HEAD_WIND_DIRS.indexOf(wd) >= 0;
}
function isTailWind(wd){
  return TAIL_WIND_DIRS.indexOf(wd) >= 0;
}

// 潮位×コース補正（mm の coarse 影響）
var TIDE_COURSE_BIAS = {
  rising:  {1:-3, 2:-2, 3:0, 4:+2, 5:+3, 6:+2},   // 上げ潮: センター/アウト有利
  falling: {1:+4, 2:+2, 3:0, 4:-2, 5:-3, 6:-2},   // 下げ潮: イン残り
  high:    {1:-5, 2:-3, 3:0, 4:+3, 5:+4, 6:+3},
  low:     {1:+5, 2:+3, 3:0, 4:-3, 5:-4, 6:-3},
};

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


// 風×波交差項（嵐スコア）

// ===============================================
// X3: 進入予想エンジン (R-01)
// ===============================================
//
// 選手別「枠 → 進入コース」の確率分布を学習し、出走表段階で進入を予測する。
// データソース: 結果ファイルの racer_boat_number (枠) と racer_course_number (進入)
// 個人データ不足時は場別デフォルト分布を使用
//
// 場別デフォルト進入分布: 過去データから推定（前付け頻度の高い場で枠と進入のズレが多い）
// 値は P(course=C | boat=B) で行方向に sum=1
var DEFAULT_ENTRY_BY_STADIUM = {
  // 桐生 / 平和島 / 江戸川 / 戸田: 前付け少なめ
  '01': {1:{1:0.99,2:0.01},2:{2:0.97,1:0.02,3:0.01},3:{3:0.95,2:0.03,4:0.02},4:{4:0.94,3:0.04,5:0.02},5:{5:0.92,4:0.05,6:0.03},6:{6:0.95,5:0.04,4:0.01}},
  // 平和島 / 多摩川 / 浜名湖 / 蒲郡: 中程度
  '02': {1:{1:0.85,2:0.10,3:0.05},2:{2:0.80,1:0.10,3:0.10},3:{3:0.75,2:0.15,4:0.10},4:{4:0.70,3:0.15,2:0.10,5:0.05},5:{5:0.70,4:0.20,6:0.10},6:{6:0.75,5:0.20,4:0.05}},
  // 住之江 / 尼崎 / 鳴門 / 丸亀: 前付け多い
  '12': {1:{1:0.75,2:0.15,3:0.10},2:{2:0.70,1:0.15,3:0.15},3:{3:0.65,2:0.20,4:0.15},4:{4:0.60,3:0.20,2:0.15,5:0.05},5:{5:0.60,4:0.25,6:0.10,3:0.05},6:{6:0.65,5:0.25,4:0.10}},
};
// それ以外の場のデフォルト
var GLOBAL_DEFAULT_ENTRY = {1:{1:0.92,2:0.05,3:0.03},2:{2:0.88,1:0.08,3:0.04},3:{3:0.85,2:0.08,4:0.05,1:0.02},4:{4:0.82,3:0.10,5:0.05,2:0.03},5:{5:0.78,4:0.13,6:0.07,3:0.02},6:{6:0.85,5:0.10,4:0.05}};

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

/**
 * 6艇の進入コースを予測（ハンガリアン式割当）
 * @param boats Array of {boat:1-6, racer_number, racer_class_number}
 * @param sid stadium id
 * @returns {byBoat: {1:course,2:course,...}, conf: {1:p,2:p,...}}
 */

// 進入パターンを results から学習
function learnEntryPatternFromResults(resultsJson){
  if(!resultsJson) return;
  var today = todayStr();
  for(var sid in resultsJson){
    var races = resultsJson[sid];
    for(var rn in races){
      var race = races[rn];
      if(!race || !race.results) continue;
      // 2026-12-08: そろった結果を 1 レース 1 回だけ（_learnOnce）
      if(!_resultReady(race)) continue;
      if(!_learnOnce('entry', String(race.race_date || '').replace(/-/g,'') || today, sid, rn)) continue;
      race.results.forEach(function(r){
        var rid = r.racer_number || 0;
        var boat = r.racer_boat_number || 0;
        var course = r.racer_course_number || boat;
        if(!rid || !boat || !course) return;
        if(!racerDB[rid]) return;
        if(!racerDB[rid].entryPattern) racerDB[rid].entryPattern = { byBoat: {}, samples: 0 };
        var ep = racerDB[rid].entryPattern;
        if(!ep.byBoat[String(boat)]) ep.byBoat[String(boat)] = {};
        var d = ep.byBoat[String(boat)];
        d[String(course)] = (d[String(course)] || 0) + 1;
        ep.samples = (ep.samples || 0) + 1;
      });
    }
  }
  // 確率に正規化（保存時のみ）
  for(var rid in racerDB){
    var ep = racerDB[rid].entryPattern;
    if(!ep || !ep.byBoat) continue;
    for(var b in ep.byBoat){
      var d = ep.byBoat[b];
      var sum = 0;
      for(var c in d) sum += d[c];
      if(sum > 0) for(var c2 in d) d[c2] = d[c2] / sum;
    }
  }
  _saveLearnOnce();
}

// ===============================================
// X2: 場別正規化用の統計学習
// ===============================================

// 場別モーター 2連率の mean/std を Welford 法で日次更新
function learnMotorStatsFromPrograms(programsJson){
  if(!programsJson || !Array.isArray(programsJson.programs)) return;
  var today = todayStr();
  var byStadium = {};
  programsJson.programs.forEach(function(p){
    var sid = String(p.race_stadium_number);
    if(!byStadium[sid]) byStadium[sid] = [];
    (p.boats || []).forEach(function(b){
      var r = pf(b.racer_assigned_motor_top_2_percent);
      if(r > 0) byStadium[sid].push(r);
    });
  });
  Object.keys(byStadium).forEach(function(sid){
    if(!stadiumMotorStats[sid]){
      stadiumMotorStats[sid] = { sum:0, sumSq:0, count:0, mean:0, std:0, lastDate:'' };
    }
    var s = stadiumMotorStats[sid];
    if(s.lastDate === today) return;   // 同日重複集計を防ぐ
    byStadium[sid].forEach(function(r){
      s.sum += r;
      s.sumSq += r * r;
      s.count++;
    });
    if(s.count > 0){
      s.mean = s.sum / s.count;
      var variance = (s.sumSq / s.count) - (s.mean * s.mean);
      s.std = Math.sqrt(Math.max(0.5, variance));   // std 最低 0.5（過剰な z-score 暴発防止）
    }
    s.lastDate = today;
  });
  safeSet('boatrace_motorStats', stadiumMotorStats);
}

// 場別展示タイムの mean/std を Welford 法で日次更新
function learnExhibitionStatsFromPreviews(previewsJson){
  if(!previewsJson || !previewsJson.previews) return;
  var today = todayStr();
  var byStadium = {};
  (previewsJson.previews || []).forEach(function(pv){
    var sid = String(pv.race_stadium_number);
    if(!byStadium[sid]) byStadium[sid] = [];
    var boats = pv.boats || {};
    for(var bn in boats){
      var et = pf(boats[bn].racer_exhibition_time);
      if(et > 6.0 && et < 8.0) byStadium[sid].push(et);
    }
  });
  Object.keys(byStadium).forEach(function(sid){
    if(!stadiumExhibitionStats[sid]){
      stadiumExhibitionStats[sid] = { sum:0, sumSq:0, count:0, mean:0, std:0, lastDate:'' };
    }
    var s = stadiumExhibitionStats[sid];
    if(s.lastDate === today) return;
    byStadium[sid].forEach(function(t){
      s.sum += t;
      s.sumSq += t * t;
      s.count++;
    });
    if(s.count > 0){
      s.mean = s.sum / s.count;
      var variance = (s.sumSq / s.count) - (s.mean * s.mean);
      s.std = Math.sqrt(Math.max(0.02, variance));   // 最低 0.02s で発散防止
    }
    s.lastDate = today;
  });
  safeSet('boatrace_exhibitionStats', stadiumExhibitionStats);
}

// 選手×コース別の平均 ST（Welford）— previews から学習
function learnRacerStFromPreviews(previewsJson, programsJson){
  if(!previewsJson || !previewsJson.previews || !programsJson) return;
  // 出走表から racer_number → boat マップ作成（コース番号取得用）
  (previewsJson.previews || []).forEach(function(pv){
    var sid = String(pv.race_stadium_number);
    var rno = String(pv.race_number);
    var prog = programsJson.programs && programsJson.programs.find(function(p){
      return String(p.race_stadium_number)===sid && String(p.race_number)===rno;
    });
    if(!prog) return;
    var boats = pv.boats || {};
    // 2026-12-08: 展示が 4 艇以上届いたレースを、1 レース 1 回だけ学ぶ（_learnOnce。起動のたびに足し直していた）。
    //   展示の前の行（展示タイムが全艇 0・ST が全艇 null）は学ばず、印も付けない（後で届いた展示を学べるように）。
    var nEx = 0;
    for(var bx in boats){ if(boats[bx] && pf(boats[bx].racer_exhibition_time) > 0) nEx++; }
    if(nEx < 4) return;
    if(!_learnOnce('st', String(pv.race_date || '').replace(/-/g,'') || todayStr(), sid, rno)) return;
    for(var bn in boats){
      var st = pf(boats[bn].racer_start_timing);
      var course = boats[bn].racer_course_number || parseInt(bn);
      // racer_number を出走表から特定
      var pBoat = (prog.boats || []).find(function(pb){return pb.racer_boat_number===parseInt(bn)});
      var rid = pBoat ? pBoat.racer_number : null;
      if(!rid || !course || st <= -0.5 || st >= 0.5) continue;
      if(!racerDB[rid]) continue;   // 既存選手のみ（2026-12-08: return だと、そのレースの残りの艇を飛ばしていた）
      if(!racerDB[rid].stStats) racerDB[rid].stStats = {};
      var key = String(course);
      if(!racerDB[rid].stStats[key]){
        racerDB[rid].stStats[key] = { sum:0, sumSq:0, count:0, mean:0.16 };
      }
      var s = racerDB[rid].stStats[key];
      s.sum += st;
      s.sumSq += st * st;
      s.count++;
      s.mean = s.sum / s.count;
    }
  });
  _saveLearnOnce();
}

// X2: モーター z-score スコア（場別正規化）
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

// X2: 展示タイム場別 z-score（補助スコア。順位ベースの etBonus と併用）
function exhibitionZScore(etTime, sid){
  var s = stadiumExhibitionStats[String(sid)];
  if(!s || s.count < 50 || !etTime || etTime > 8) return 0;
  return (etTime - s.mean) / s.std;   // 速いほど負（良い）
}

// X2: ST 個人乖離スコア（自分の平均 ST との比較）
// P1-A3: 級別×コースの ST 標本平均（プロ定石ベースの経験値）
//   新人/転勤直後で stStats 5件未満でも、級別での想定 ST に対する乖離で評価可能に
//   キー: classNum (1=A1, 2=A2, 3=B1=base, 4=B2)
var ST_CLASS_BASELINE = { 1: 0.13, 2: 0.15, 3: 0.16, 4: 0.17 };

function updateDBFromResults(resultsJson, programsJson){
  if(!resultsJson) return;
  // FIX (2026-08-11): 適用済みガードが無く、90 秒ポーリング (_applyResultsRaw) から
  //   呼ばれるたびに同じ確定レースを stadiumDB.courseWinRate に再加算していた。
  //   長時間開いたままだと当日 12 レースが数百回加算され、場別コース勝率の長期
  //   プライアが「本日の標本」に乗っ取られる（= 同じレースの予想が時間経過だけで
  //   漂流する）。L2 学習の l2learnedKeys (PB-1) と同型の date_sid_rno ガードを導入。
  // 適用済レースキー（l2learnedKeys と同型）。critical bundle を太らせないよう
  //   top-level ではなくここで遅延初期化する（本関数は rest bundle）。
  if(!globalThis._dbAppliedKeys) globalThis._dbAppliedKeys = _bootParseLS('boatrace_db_applied', {});
  var _applied = globalThis._dbAppliedKeys;
  var _dayKey = (typeof jstYmd === 'function') ? jstYmd(0) : '';
  var _appliedDirty = false;
  for(var sid in resultsJson){
    var races=resultsJson[sid];
    if(!stadiumDB[sid]) stadiumDB[sid]={courseWinRate:{},techniqueRate:{},courseTechnique:{}};
    var sdb=stadiumDB[sid];

    for(var rn in races){
      var race=races[rn];
      if(!race||!race.isFinished||!race.results||!race.results.length) continue;
      // 2026-12-08: そろった結果だけを入れる（途中の結果 = 着順が 1〜2 艇で印を付けると、そろった結果が入らず、
      //   そのレースの締切の予想の確定 (_lockDeadlinePredictions) も止まる）
      if(typeof _resultReady === 'function' && !_resultReady(race)) continue;
      // 2026-12-08: 印はそのレースの日付で付ける（buildInitialDB が過去 14 日の結果を「今日」の印で覚えると、
      //   同じ場・R の今日の結果が「適用済み」に見えて入らなかった）
      var _appKey = (String(race.race_date || '').replace(/-/g,'') || _dayKey) + '_' + sid + '_' + rn;
      if(_applied[_appKey]) continue;   // このレースは適用済み
      _applied[_appKey] = 1;
      _appliedDirty = true;
      var sortedRes=race.results.slice().sort(function(a,b){return a.place-b.place});
      var techNum=race.technique_number||0;
      var winner=sortedRes[0];

      sortedRes.forEach(function(r){
        var rid=r.racer_number||0;   // P3 L-01: 自己参照typo修正
        if(!rid) return;
        if(!racerDB[rid]) racerDB[rid]={courseStats:{},courseStyle:{},recentResults:[],lastUpdated:''};
        var rdb=racerDB[rid];
        if(r.racer_name) rdb.name=r.racer_name;

        var course=r.racer_course_number||r.racer_boat_number;
        if(!rdb.courseStats[course]) rdb.courseStats[course]={races:0,win:0,top2:0,top3:0};
        var cs=rdb.courseStats[course];
        cs.races++;
        if(r.place===1) cs.win++;
        if(r.place<=2) cs.top2++;
        if(r.place<=3) cs.top3++;

        if(r.place===1 && techNum){
          if(!rdb.courseStyle[course]) rdb.courseStyle[course]={nige:0,sashi:0,makuri:0,makuriSashi:0,nuki:0,megumare:0};
          var cst=rdb.courseStyle[course];
          if(techNum===1) cst.nige++;
          else if(techNum===2) cst.sashi++;
          else if(techNum===3) cst.makuri++;
          else if(techNum===4) cst.makuriSashi++;
          else if(techNum===5) cst.nuki++;
          else if(techNum===6) cst.megumare++;
        }

        rdb.recentResults.push(r.place);
        if(rdb.recentResults.length>30) rdb.recentResults.shift();
        rdb.lastUpdated=todayStr();
      });

      if(winner){
        var wCourse=winner.racer_course_number||winner.racer_boat_number;
        if(!sdb.courseWinRate[wCourse]) sdb.courseWinRate[wCourse]={races:0,win:0};
        sdb.courseWinRate[wCourse].win++;
      }
      sortedRes.forEach(function(r){
        var c=r.racer_course_number||r.racer_boat_number;
        if(!sdb.courseWinRate[c]) sdb.courseWinRate[c]={races:0,win:0};
        sdb.courseWinRate[c].races++;
      });

      if(techNum){
        if(!sdb.techniqueRate) sdb.techniqueRate={};
        sdb.techniqueRate[techNum]=(sdb.techniqueRate[techNum]||0)+1;
      }
    }
    sdb.lastUpdated=todayStr();
  }
  // 適用済みキーを永続化（上限を超えたら古い順に切り捨て — l2learnedKeys と同方針）
  if(_appliedDirty){
    var _ak = Object.keys(_applied);
    if(_ak.length > L2_KEY_LIMIT){
      _ak.slice(0, _ak.length - L2_KEY_LIMIT).forEach(function(k){ delete _applied[k]; });
    }
    safeSet('boatrace_db_applied', _applied);
  }
  saveDB();
}

function cleanOldData(){
  var cutoff=new Date(Date.now()-60*86400000);
  var cutoffStr=cutoff.getFullYear()+('0'+(cutoff.getMonth()+1)).slice(-2)+('0'+cutoff.getDate()).slice(-2);
  var delR=0,delS=0;
  for(var rid in racerDB){
    var lu=racerDB[rid].lastUpdated||'';
    if(!lu||lu<cutoffStr){delete racerDB[rid];delR++;}
  }
  for(var sid in stadiumDB){
    var lu=stadiumDB[sid].lastUpdated||'';
    if(!lu||lu<cutoffStr){delete stadiumDB[sid];delS++;}
  }
  if(delR>0||delS>0){
    saveDB();
    console.log('古いDBエントリを削除: 選手'+delR+'人, 場'+delS+'場');
  }
  // Epic 28: bc_* (fetch cache) の自動 expire — 10分以上経過したものを起動時に削除
  //   localStorage 5MB 超過 (ユーザ報告 5.34MB / 107%) の主因が bc_* 累積だったため
  //   既存の clearCache() は手動全削除のみ、自動 expire が無く累積していた
  var bcExpired = 0;
  var bcKept = 0;
  var bcCutoffMs = Date.now() - 10*60*1000; // 10 分
  var bcKeys = [];
  for(var i=0;i<localStorage.length;i++){
    var k = localStorage.key(i);
    if(k && k.indexOf('bc_')===0) bcKeys.push(k);
  }
  bcKeys.forEach(function(k){
    try {
      var raw = localStorage.getItem(k);
      if(!raw){ localStorage.removeItem(k); bcExpired++; return; }
      var obj = JSON.parse(raw);
      if(!obj || typeof obj.time !== 'number' || obj.time < bcCutoffMs){
        localStorage.removeItem(k);
        bcExpired++;
      } else {
        bcKept++;
      }
    } catch(_){
      // 破損 cache は削除
      try { localStorage.removeItem(k); bcExpired++; } catch(__){}
    }
  });
  if(bcExpired > 0) console.log('bc_* cache expire 削除: '+bcExpired+'件 (有効残'+bcKept+'件)');
}

// Epic 13: saveDB は IDB 優先、fallback で LS（既存呼出は同期 API のまま fire-and-forget）
function saveDB(){
  if(typeof idbPut === 'function'){
    // IDB 書込（失敗時は idbPut 内で reportError）
    idbPut('boatrace_racerDB', racerDB);
    idbPut('boatrace_stadiumDB', stadiumDB);
    return;
  }
  // IDB 不可環境（古い iOS Safari 等）は LS fallback
  safeSet('boatrace_racerDB', racerDB);
  safeSet('boatrace_stadiumDB', stadiumDB);
}

function getRacerCourseWinRate(rid,course){
  var rdb=racerDB[rid];
  if(!rdb||!rdb.courseStats||!rdb.courseStats[course]) return null;
  var cs=rdb.courseStats[course];
  if(cs.races<5) return null;
  return cs.win/cs.races;
}

function getRacerCourseStyle(rid,course){
  var rdb=racerDB[rid];
  if(!rdb||!rdb.courseStyle||!rdb.courseStyle[course]) return null;
  return rdb.courseStyle[course];
}

// F13: 自分のコース別決まり手プロファイルからスコア補正を返す
//   1着確率に直接効く（決まり手 = 1着取った時の手のため、count はそのコースでの 1着回数）
//   サンプル数 < 8 はスコアゼロ（信頼度不足）
//   返り値: {score, reason?, risk?}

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

// ===============================================
// PREDICTION ENGINE V2: Layer 1 (PRESERVED)
// ===============================================
// PC-2b: scoreBoatV2 から抽出した純粋計算ヘルパ + L2 features
//   Clearwing Phase 2 完遂続きで src/analysis/l2_features.js に移管。
//   note: worker_predictor.js にも twin が存在する (Web Worker 用)。

/* BUILD:ANALYSIS_L2_FEATURES:START */
"use strict";
(() => {
  // ../src/analysis/l2_features.js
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
})();

/* BUILD:ANALYSIS_L2_FEATURES:END */

// P0-1: 場別×級別×コースの相互作用係数。
//   常識: 「A1の1コース」と「B2の1コース」では同じ scwr でも実勝率は大きく違う。
//   1コースほど級の影響大、6コースほど小（外側はそもそも不利が支配的）。
//   row index = course-1, col index = classNum-1 (1=A1,2=A2,3=B1=base,4=B2)
var CLASS_COURSE_MULT = [
  [1.10, 1.02, 1.00, 0.85],
  [1.08, 1.02, 1.00, 0.88],
  [1.06, 1.02, 1.00, 0.92],
  [1.05, 1.02, 1.00, 0.94],
  [1.03, 1.01, 1.00, 0.97],
  [1.02, 1.01, 1.00, 0.98]
];

// P0-2: レース毎に1度だけ算出するシナリオ確率。
//   nige_success_prob(1コース) = ∏(1 - attack_prob_c) for c=2..6
//   attack_prob は隣接艇の決まり手主体率を簡略化（max(sashi, makuri+makuriSashi)）
//   1コース以外は対象外（影響度が小さく、既存 C カテゴリで十分カバー）。

// X3 進入予想 → 採用コースと信頼度を決定
//   preview.racer_course_number > predictedEntries > 枠番 の優先順

/* BUILD:ANALYSIS_SCORE_BOAT:START */
"use strict";
(() => {
  // ../src/analysis/score_boat.js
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
})();

/* BUILD:ANALYSIS_SCORE_BOAT:END */


// ===============================================
// PREDICTION ENGINE V2: Layer 2 (PRESERVED)
// ===============================================
// Epic 12 (P1-B1): 旧 inline 実装は src/utils/features.js (BUILD:FEATURES bundle) に移管。
//   bundle 注入が globalThis.getL2Features を上書きするため通常はそちらが使われる。
//   bundle 失敗時の fallback として旧本体を残置（数値出力は厳密に同一）。

// P3 L-06/L-10: 旧 softmax 実装は撤去、上部の共通実装（Number.isFinite ガード付き）を利用

/* BUILD:ANALYSIS_CALIBRATION:START */
"use strict";
(() => {
  // ../src/analysis/calibration.js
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
  function _plattSampleOk(h, allowLegacy) {
    if (!h || !h.actual || h.actual.length === 0) return false;
    if (h.backfilled) return false;
    if (typeof MODEL_VERSION === "number" && (h.model_v || 1) !== MODEL_VERSION) return false;
    if (h.noform) return false;
    if (Array.isArray(h.raw_probs)) return true;
    return !!allowLegacy && Array.isArray(h.mark_probs);
  }
  function _plattEligibleCount(history) {
    if (!Array.isArray(history)) return 0;
    var allowLegacy = _calibrationIsIdentity();
    var n = 0;
    for (var i = 0; i < history.length; i++) if (_plattSampleOk(history[i], allowLegacy)) n++;
    return n;
  }
  function _extractPlattPairs(history, allowLegacyOverride) {
    if (!Array.isArray(history)) return [];
    var allowLegacy = typeof allowLegacyOverride === "boolean" ? allowLegacyOverride : _calibrationIsIdentity();
    var samples = history.filter(function(h) {
      return _plattSampleOk(h, allowLegacy);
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
  globalThis._plattEligibleCount = _plattEligibleCount;
  globalThis._refitPlattCoeffs = _refitPlattCoeffs;
  globalThis._refitIsotonicCalibration = _refitIsotonicCalibration;
  globalThis._refitPerStadiumPlatt = _refitPerStadiumPlatt;
  globalThis._chooseCalibrationMethod = _chooseCalibrationMethod;
})();

/* BUILD:ANALYSIS_CALIBRATION:END */


/* BUILD:ANALYSIS_GBDT_RUNTIME:START */
"use strict";
(() => {
  // ../src/analysis/gbdt_runtime.js
  var _g = (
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
})();

/* BUILD:ANALYSIS_GBDT_RUNTIME:END */



// PB-6: Platt scaling — 確率の post-hoc 校正
//   p' = sigmoid(a * logit(p) + b)
//   既定 a=1, b=0 で identity（変化なし）。データ蓄積後 _refitPlattCoeffs で auto-tune

// PB-5: Stacking 予測 — L2 が L1 確率を補正する形式
//   p_stacked[b] = softmax( logit(L1[b]) + γ * residual_b ) where residual_b は L2 の輸出 logit
//   既定 γ=0 で stacking 無効（純粋に L1 を返す）。STACKING_MODE='residual' で active

// PB-6: Platt 係数を既存履歴から re-fit
//   2 パラメータ (a, b) のみなので grid search で十分
// PF-9 + PG-3: Web Worker への分離
//   _refitPlattCoeffs の grid search、PG では予測も Worker 経由
//   Worker は単一インスタンス、'sync_state' で main 状態を同期、
//   'predict' でレース予測を委譲、'platt_refit' で校正
var _appWorker = null;
var _appWorkerReqId = 0;
var _appWorkerCallbacks = new Map();
function _getAppWorker(){
  if(_appWorker) return _appWorker;
  if(!capabilities.has('worker')) return null;
  try {
    // 2026-12-08: 版の印 (?v=) を付ける。付けないと、service worker の控えや HTTP キャッシュに残った前の版の
    //   予想の計算 (worker_predictor.js) が使われ、画面 (main) と保存する予想 (worker) の版が食い違うことがある。
    var _wv = '';
    try {
      var _rs = document.querySelector('script[src*="app-rest.min.js"]');
      var _wm = _rs && _rs.src && _rs.src.match(/\?v=([\w]+)/);
      if(_wm) _wv = '?v=' + _wm[1];
    } catch(_) {}
    _appWorker = new Worker('assets/worker.js' + _wv);
    _appWorker.addEventListener('message', function(e){
      var msg = e.data || {};
      // FIX (2026-05-22): worker.js が self.onerror で詳細を post してくる場合、
      //   main の onerror では cross-origin で空になる詳細を補完して reportError する。
      if(msg.type === 'worker_self_error'){
        try { reportError({
          type: 'worker_error',
          msg: msg.msg || 'worker self-reported error',
          filename: msg.filename || '',
          line: msg.line || 0,
          col: msg.col || 0,
          stack: msg.stack || '',
          source: 'worker_self_error',
        }); } catch(_){}
        return;
      }
      if(msg.reqId != null && _appWorkerCallbacks.has(msg.reqId)){
        var cb = _appWorkerCallbacks.get(msg.reqId);
        _appWorkerCallbacks.delete(msg.reqId);
        cb(msg);
      }
    });
    // FIX (2026-05-22): worker.js が self.onerror で worker_self_error を
    //   post する仕組みを導入したため、main の Worker.onerror は重複情報のみ
    //   返してくる (cross-origin で詳細が空)。short window で self_error 到着を待ち、
    //   届かなかった場合のみ「unknown」を記録 (ノイズ削減)。
    var _lastWorkerSelfErrorAt = 0;
    var _origAddMessage = _appWorker.addEventListener.bind(_appWorker);
    _origAddMessage('message', function(ev){
      var d = ev && ev.data;
      if (d && d.type === 'worker_self_error') _lastWorkerSelfErrorAt = Date.now();
    });
    _appWorker.addEventListener('error', function(e){
      // Epic 28e + FIX: self_error が 500ms 以内に届いていれば main 側 onerror は無視
      setTimeout(function(){
        if (Date.now() - _lastWorkerSelfErrorAt < 1500) return; // self_error がカバー済
        var detail = {
          type: 'worker_error',
          msg: (e && e.message) || 'unknown (cross-origin or load fail)',
          filename: (e && e.filename) || '',
          line: (e && e.lineno) || 0,
          col: (e && e.colno) || 0,
          eventType: (e && e.type) || '',
          target: (e && e.target && (e.target.scriptURL || e.target.url)) || '',
          defaultPrevented: !!(e && e.defaultPrevented),
          timeStamp: (e && e.timeStamp) || 0,
        };
        console.warn('[PG-3] worker error', JSON.stringify(detail));
        try { reportError(detail); } catch(_){}
      }, 1000);
    });
    _appWorker.addEventListener('messageerror', function(e){
      console.warn('[PG-3] worker messageerror (structured-clone failed)', e);
      try { reportError({ type:'worker_messageerror', msg:'structured clone failed' }); } catch(_){}
    });
    return _appWorker;
  } catch(e) {
    console.warn('[PG-3] Worker init failed:', e);
    return null;
  }
}
// PF-9 互換 alias
function _getPlattWorker(){ return _getAppWorker(); }

// PG-3 + PG-7: state を Worker に同期
//   重量 DB (racerDB ~5MB, stadiumDB ~50KB) は Worker 自前 fetch、
//   軽量項目のみ postMessage で送信
//   呼出契機: l2Update / 学習完了 / DB 読込完了
// 集計 (formDB) を最後に送った Worker と、その時の集計（同じものは送り直さない）
var _formSyncedTo = null, _formSynced = null;
function _syncWorkerState(){
  var w = _getAppWorker();
  if(!w) return;
  w.postMessage({
    type: 'sync_state',
    state: {
      // 2026-11-19: racerDB / stadiumDB も main の実体を送る。
      //   PG-7 は「racerDB ~5MB」を理由に worker 自前 fetch としたが、worker は assets/ 基準で
      //   相対 URL を解決するため /assets/data/db/*.json を取りに行き 404 → worker の DB は常に空で、
      //   実データでは 30/30 レース main と予想が食い違っていた（1 コース場勝率が既定 55% になる等）。
      //   実サイズは racerDB ~800KB / stadiumDB ~6KB、structured clone は ~7ms（backfill 毎に 1 回）。
      //   main の DB は端末で積み上げた更新も含むため、worker が取り直しても一致しない点でも送るのが正。
      racerDB: racerDB,
      stadiumDB: stadiumDB,
      // 2026-12-01: 全データの集計（約 1.3MB。特徴量が読む）。替わった時だけ送る（undefined の時、Worker は前の値を使う）
      formDB: (_formSyncedTo === w && _formSynced === formDB) ? undefined : formDB,
      pairwiseDB: pairwiseDB,
      stadiumMotorStats: stadiumMotorStats,
      stadiumExhibitionStats: stadiumExhibitionStats,
      l2weights: l2weights,
      featureStats: _featureStats,
      trainStep: l2trainStep,   // S-01 (2026-07-26): 融合比 α の分母。未送だと worker が main と α 不一致
      plattCoeffs: _plattCoeffs,
      plattCoeffsByStadium: _plattCoeffsByStadium,   // 2026-11-19: 校正 3 種と settings も同期
      isotonicCoeffs: _isotonicCoeffs,               //   （未同期だと worker 経路だけ main と予想が食い違う）
      calibrationMethod: _calibrationMethod,
      settings: settings,
      stackingGamma: _stackingGamma,
      tideData: tideData,
      programData: programData,
      previewData: previewData,
      oddsData: oddsData,
      origExhibIndex: _origExhibIndex,   // 2026-11-20: オリジナル展示（5 場）。未同期だと worker の予想だけ加点が無かった
    }
  });
  _formSyncedTo = w;
  _formSynced = formDB;
}

// PG-4: 予測を Worker に委譲する async 版
//   既存 predictRace は同期維持（onclick ハンドラ互換）
//   呼出側で「await できる場面」では predictRaceAsync を使う

/* BUILD:ANALYSIS_PREDICT_RACE:START */
"use strict";
(() => {
  // ../src/analysis/predict_race.js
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
    bets.l2boats = boats.map(function(b) {
      return b.racer_boat_number;
    });
    var conf = Math.round(topProb * 100);
    bets.confidence = conf;
    var _baseline = typeof COURSE_WIN_RATE !== "undefined" && COURSE_WIN_RATE[marks[0].course] ? COURSE_WIN_RATE[marks[0].course] : 0.16;
    var _lift = _baseline > 0 ? topProb / _baseline : 1;
    bets.confLift = Math.round(_lift * 100) / 100;
    bets.confStars = _lift >= 1.35 ? 5 : _lift >= 1.2 ? 4 : _lift >= 1.08 ? 3 : _lift >= 0.95 ? 2 : 1;
    bets.ana = (function() {
      var anaTopN = Math.min(6, _parseBetCount(settings.betCountAna, 3));
      if (anaTopN === 0) return [];
      var excludeCombos = (bets.trifecta || []).map(function(t) {
        return t.combo;
      });
      var anaOdds = oddsFreshForEV && raceOddsForEV && raceOddsForEV.trifecta ? raceOddsForEV.trifecta : null;
      return pickAnaBets(marks, anaOdds, { topN: anaTopN, excludeCombos }).picks.map(function(p) {
        return p.combo;
      });
    })();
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
  globalThis.predictRaceAsync = predictRaceAsync;
})();

/* BUILD:ANALYSIS_PREDICT_RACE:END */

/* BUILD:ANALYSIS_PREDICT_PROGRAM:START */
"use strict";
(() => {
  // ../src/analysis/predict_program.js
  function predictRaceProgram(sid, raceNum) {
    if (!programData) return null;
    var stadiumProg = programData[String(sid)];
    if (!stadiumProg) return null;
    var race = stadiumProg[String(raceNum)];
    if (!race || !race.boats) return null;
    var boats = race.boats;
    if (!Array.isArray(boats)) return null;
    var _pvRow = null;
    if (typeof previewData !== "undefined" && previewData && previewData[String(sid)]) {
      _pvRow = previewData[String(sid)][String(raceNum)] || null;
    }
    var absentList = absentBoatList(raceAbsentBoats(race, _pvRow));
    var frames = null;
    if (absentList.length) {
      var _absent = {};
      absentList.forEach(function(n) {
        _absent[n] = true;
      });
      boats = raceRunners(boats, _absent);
      frames = raceFrames(boats);
    }
    if (boats.length < 2) return null;
    var predictedEntries = predictEntryCourses(boats, sid);
    var l1scores = [];
    boats.forEach(function(b) {
      var s = scoreBoatV2(b, null, null, boats, null, sid, predictedEntries, raceNum);
      l1scores.push(s);
    });
    var l1probs = l1ProbsFromScores(l1scores);
    var l2x = {
      allBoats: boats,
      previewBoats: null,
      frames,
      raceDate: race.race_date
    };
    var features6 = boats.map(function(b) {
      var l1s = l1scores.find(function(s) {
        return s.boat === b.racer_boat_number;
      });
      var pvL2 = frames ? previewBoatWithFrame(null, b.racer_boat_number, frames[b.racer_boat_number]) : null;
      return getL2Features(b, pvL2, null, l1s ? l1s.etRank : 5, 5, sid, l2x);
    });
    var l2probs = l2Predict(features6);
    var formOk = !!(l2x._l2race && l2x._l2race.ok);
    var formMode = l2x._l2race ? l2x._l2race.mode : 1;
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
        fc: Math.round((features6[bIdx][3] || 0) * 6) || null,
        score: l1s.score,
        course: l1s.course,
        reasons: l1s.reasons,
        risks: l1s.risks,
        motorLabel: l1s.motorLabel,
        motorEmoji: l1s.motorEmoji,
        motorRate: l1s.motorRate,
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
    finalProbs.forEach(function(p, i) {
      p.mark = i === 0 ? "\u25CE" : i === 1 ? "\u25CB" : i === 2 ? "\u25B2" : i === 3 ? "\u25B3" : "\xD7";
    });
    var topProb = finalProbs[0].prob;
    var top2Prob = finalProbs[0].prob + finalProbs[1].prob;
    var raceType, typeLabel;
    var RT2 = TUNING.RACE_TYPE;
    if (topProb > RT2.HONMEI_TOP1_MIN && top2Prob > RT2.HONMEI_TOP2_MIN) {
      raceType = "honmei";
      typeLabel = "\u672C\u547D";
    } else if (topProb < RT2.ANA_TOP1_MAX) {
      raceType = "ana";
      typeLabel = "\u7A74";
    } else {
      raceType = "middle";
      typeLabel = "\u6DF7\u6226";
    }
    var out = { marks: finalProbs, raceType, typeLabel, confidence: Math.round(topProb * 100) };
    if (absentList.length) out.absent = absentList;
    out.formOk = formOk;
    out.l2base = features6.map(function(f) {
      return l2BaseOf(f);
    });
    out.l2boats = boats.map(function(b) {
      return b.racer_boat_number;
    });
    return out;
  }
  globalThis.predictRaceProgram = predictRaceProgram;
})();

/* BUILD:ANALYSIS_PREDICT_PROGRAM:END */

// ===============================================
// PREDICTION ENGINE V2: INTEGRATION (PRESERVED)
// ===============================================

// ===============================================
// 番組予想（展示・風なし、出走表データのみ）
// ===============================================

// ===============================================
// 番組予想 vs 直前予想の差分分析
// ===============================================
function comparePredictions(progPred,livePred){
  if(!progPred||!livePred) return null;
  var changes=[];
  livePred.marks.forEach(function(live){
    var prog=progPred.marks.find(function(p){return p.boat===live.boat});
    if(!prog) return;
    var progRank=progPred.marks.indexOf(prog)+1;
    var liveRank=livePred.marks.indexOf(live)+1;
    var rankDiff=progRank-liveRank;
    var probDiff=live.prob-prog.prob;
    // 変化の要因推定
    var addedReasons=[],addedRisks=[];
    if(live.reasons){live.reasons.forEach(function(r){if(!prog.reasons||prog.reasons.indexOf(r)<0) addedReasons.push(r)})}
    if(live.risks){live.risks.forEach(function(r){if(!prog.risks||prog.risks.indexOf(r)<0) addedRisks.push(r)})}
    changes.push({boat:live.boat,progRank:progRank,liveRank:liveRank,rankDiff:rankDiff,
      progProb:prog.prob,liveProb:live.prob,probDiff:probDiff,progMark:prog.mark,liveMark:live.mark,
      addedReasons:addedReasons,addedRisks:addedRisks});
  });
  changes.sort(function(a,b){return Math.abs(b.rankDiff)-Math.abs(a.rankDiff)});
  return{
    changes:changes,
    biggestRiser:changes.find(function(c){return c.rankDiff>0}),
    biggestFaller:changes.find(function(c){return c.rankDiff<0}),
    typeChanged:progPred.raceType!==livePred.raceType,
    progType:progPred.typeLabel,
    liveType:livePred.typeLabel
  };
}

// ===============================================
// X1: EV / Kelly / オッズ乖離 ヘルパ
// ===============================================
/* BUILD:ANALYSIS_BET_GENERATION:START */
"use strict";
(() => {
  // ../src/analysis/bet_generation.js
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
  var ANA_MIN_ODDS = 15;
  function pickAnaBets(marks, oddsMap, opts) {
    var o = opts || {};
    var topN = o.topN != null ? o.topN : 3;
    var minOdds = o.minOdds != null ? o.minOdds : ANA_MIN_ODDS;
    var hasOdds = !!(oddsMap && typeof oddsMap === "object" && Object.keys(oddsMap).length > 0);
    var res = { mode: hasOdds ? "odds" : "ai", picks: [] };
    if (!Array.isArray(marks) || marks.length < 3 || !(topN > 0)) return res;
    var excludeSet = {};
    if (Array.isArray(o.excludeCombos)) {
      o.excludeCombos.forEach(function(c) {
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
        cands.push({ combo, prob, odds });
      } else {
        if (combo.split("-")[0] === top1) continue;
        cands.push({ combo, prob, odds: null });
      }
    }
    cands.sort(function(a, b) {
      return b.prob - a.prob;
    });
    res.picks = cands.slice(0, topN);
    return res;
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
  globalThis.pickAnaBets = pickAnaBets;
  globalThis.ANA_MIN_ODDS = ANA_MIN_ODDS;
  globalThis.resolveBetMethod = resolveBetMethod;
  globalThis.generateBetsV2 = generateBetsV2;
})();

/* BUILD:ANALYSIS_BET_GENERATION:END */
/* BUILD:ANALYSIS_L2_WEIGHTS:START */
"use strict";
(() => {
  // ../src/analysis/l2_weights.js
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
        [0, 0.369, 0.345, -0.077, -0.248, -0.39],
        [0.305, 0, 0.199, -0.061, -0.224, -0.219],
        [0.116, -0.023, 0, 0.069, -0.041, -0.121],
        [-0.298, -0.2, -0.219, 0, 0.447, 0.27],
        [-0.085, -0.175, -0.234, 0.04, 0, 0.454],
        [-0.036, 0.032, -0.096, 0.035, 0.064, 0]
      ],
      [
        [0, 0.359, 0.324, -0.08, -0.249, -0.353],
        [0.284, 0, 0.202, -0.06, -0.212, -0.213],
        [0.12, -0.024, 0, 0.063, -0.034, -0.126],
        [-0.285, -0.193, -0.231, 0, 0.439, 0.27],
        [-0.092, -0.158, -0.206, 0.045, 0, 0.411],
        [-0.021, 0.018, -0.092, 0.037, 0.058, 0]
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
      -0.234,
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
      -1.77,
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
      -1.969,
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
      -1.263,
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
      -1.907,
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
      -3.679,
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
      -0.323,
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
      -1.746,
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
      -1.943,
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
      -1.43,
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
      -3.312,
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
      -2.883,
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
})();

/* BUILD:ANALYSIS_L2_WEIGHTS:END */

// ===============================================
// HISTORY MANAGEMENT (PRESERVED)
// ===============================================
// F17: 全場の確定レースに対して predictRace + savePrediction を一括実行
// ユーザーが開いていない場の成績も「本日の場別」に反映されるようにする
// 一度だけ実行する migration: 過去の garbage を一括除去
// （前日の _backfillTodayPredictions バグで「entry.date=今日」と
// 書き込まれた entry を、resultData の有無に関係なく一律削除する）。
// 1 度実行したら localStorage キーで二度と走らない。
// 削除しても、修正後の _backfillTodayPredictions が今日の正規 entry を
// 再構築するので最終状態は正しい。
function _migrateDropStaleTodayHistory(){
  // 2026-05-07: v20→v21 — savePrediction の race_date 検証漏れで「entry.date=今日 /
  // actual=昨日の確定結果」の汚染が再発したため再度ワンショット掃除を走らせる
  var key = 'boatrace_history_migrated_v21';
  try { if(localStorage.getItem(key)) return; } catch(e){ return; }
  var today = todayStr();
  var hist = safeParse('boatrace_history', []);
  var before = hist.length;
  hist = hist.filter(function(h){
    if(!h) return false;
    if(h.date !== today) return true;
    if(!h.actual || h.actual.length === 0) return true;
    return false;   // entry.date=今日 かつ actual あり = 削除
  });
  if(hist.length !== before){
    safeSet('boatrace_history', hist);
    console.warn('[migration v21] dropped '+(before-hist.length)+' stale today entries');
  }
  try { localStorage.setItem(key, '1'); } catch(e){}
}

// 2026-06-29: savePrediction の型不一致重複バグ(string sid vs number sid)で
//   生じた boatrace_history の二重登録を一掃する。(date, stadium, race) を
//   数値正規化したキーで畳み込み、actual あり > なし、actual 同士なら払戻が
//   多い方を残す。型も number に正規化して以後の === 比較を安定させる。
//   毎回呼ばれるが冪等で、変化が無ければ書込まない（軽量）。
function _dedupHistory(){
  var hist = safeParse('boatrace_history', []);
  if(!Array.isArray(hist) || hist.length===0) return;
  var before = hist.length;
  var map = {};
  var order = [];
  hist.forEach(function(h){
    if(!h || h.date==null) return;
    var sid = parseInt(h.stadium), rn = parseInt(h.race);
    var k = h.date+'|'+sid+'|'+rn;
    h.stadium = sid; h.race = rn;   // 型正規化
    var ex = map[k];
    if(!ex){ map[k]=h; order.push(k); return; }
    var exA = !!(ex.actual && ex.actual.length>0);
    var hA  = !!(h.actual && h.actual.length>0);
    if(hA && !exA){ map[k]=h; return; }          // actual あり優先
    if(exA && !hA){ return; }
    if(hA && exA){                                // 両方 actual → 払戻多い方
      if(((h.payout3||0)+(h.payout2||0)) > ((ex.payout3||0)+(ex.payout2||0))) map[k]=h;
    }
    // 両方 actual 無し → 先勝ち
  });
  if(order.length === before) return;             // 重複なし → 何もしない
  var out = order.map(function(k){ return map[k]; });
  safeSet('boatrace_history', out);
  console.warn('[history] deduped '+before+' -> '+out.length+' entries (型不一致の二重登録を解消)');
}

// 起動時に呼ばれる: history 内の「entry.date=今日 だが内容は別日」の
// 不整合エントリを除去（昨日の _backfillTodayPredictions が「今日」として
// 保存してしまった garbage を一掃）。resultData ロード後のみ実行。
// 2026-12-29: 今日の番組表で、まだ締切前のレースか。番組表が今日のものでない・締切が分からない時は false
function _beforeCloseToday(sid, rn, today){
  var p = programData && programData[sid] && programData[sid][rn];
  if(!p || String(p.race_date||'').replace(/-/g,'') !== today) return false;
  var ms = typeof _closedAtMs === 'function' ? _closedAtMs(p.race_closed_at) : null;
  return ms != null && Date.now() < ms;
}
function _cleanStaleHistoryToday(){
  if((!resultData || Object.keys(resultData).length===0) && !programData) return;
  var today = todayStr();
  var hist = safeParse('boatrace_history', []);
  var before = hist.length;
  hist = hist.filter(function(h){
    if(!h) return false;                         // 2026-12-08: 壊れた行（null）は捨てる（残すと下で例外 → TOP が描けない）
    if(h.date !== today) return true;            // 今日扱い以外はそのまま
    if(!h.actual || h.actual.length === 0) return true; // 予想のみで結果未出は touch しない
    var res = resultData && resultData[h.stadium] && resultData[h.stadium][h.race];
    // 2026-12-29: 締切前で、今日の結果もまだ無いのに結果が付いている = 前の日の結果で判定した行。捨てれば、締切までに今の
    //   予想で作り直される（残すと「確定済み」なので予想も更新されず、今日の成績に前の日の結果で数えられたままになる）
    if(!(res && res.isFinished) && _beforeCloseToday(parseInt(h.stadium), parseInt(h.race), today)) return false;
    // rt-fix2-hotfix (2026-06-11): 旧版は「resultData にこのレースが居ない」だけで
    //   actual あり確定済み履歴を削除していた。Worker live 縮退や上流 openapi の
    //   揺らぎで一瞬 resultData から消えた瞬間に確定履歴を破壊するため、
    //   ユーザー報告「開き直したら結果が減る」が発生していた。
    //   localStorage の actual あり履歴を真の source として保護し、削除しない。
    //   下の race_date チェックは「API が前日結果を返した時の汚染防止」として維持。
    if(!res) return true;
    var rdate = (res.race_date||'').replace(/-/g,'');
    return !rdate || rdate === today;
  });
  if(hist.length !== before){
    safeSet('boatrace_history', hist);
    console.warn('[history] cleaned '+(before-hist.length)+' stale "today" entries');
  }
}

// TOP を表示中なら成績サマリー (判定済 / 的中 / 的中率) だけを描き直す (2026-11-14)。
//   他ページにいる間の変化は showPage('top') が戻った時に反映する。
function _refreshTopSummary(){
  try{
    var pg = document.querySelector('.page.active');
    if(pg && pg.id === 'pageTop' && typeof _renderTopSummary === 'function') _renderTopSummary();
  }catch(e){}
}

// 2026-11-20: 締切前予想の自動保存。予想が履歴に入るのは「その場の一覧を締切前に開いた時」だけで、
//   開かなかった場・夜に開いた日のレースは確定後に作る「事後生成」になっていた（成績が楽観的に見える）。
//   アプリを開いている間は 90 秒 poll ごとに、全場の締切 AUTO_SAVE_WINDOW_MIN 分以内・未確定のレースを
//   予想して保存する（締切まで上書き更新、締切後は savePrediction が固定する）。保存した件数を返す。
var AUTO_SAVE_WINDOW_MIN = 15;
var _autoSaveBusy = false;
function _closedAtMs(s){
  var m = s && /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  return m ? Date.UTC(+m[1],+m[2]-1,+m[3],+m[4]-9,+m[5],+(m[6]||0)) : null;
}
async function _autoSavePreClosePredictions(){
  if(_autoSaveBusy || !programData) return 0;
  _autoSaveBusy = true;
  try{
    var today = todayStr(), now = Date.now(), targets = [];
    var labOdds = typeof _labNeedOdds === 'function' ? _labNeedOdds() : null;
    for(var sid in programData){
      for(var rn in programData[sid]){
        var p = programData[sid][rn];
        var rd = String(p && p.race_date || '').replace(/-/g,'');
        if(rd && rd !== today) continue;
        var ms = _closedAtMs(p && p.race_closed_at);
        if(ms == null || ms <= now || ms - now > AUTO_SAVE_WINDOW_MIN * 60000) continue;
        var res = resultData && resultData[sid] && resultData[sid][rn];
        if(res && (res.isFinished || res.isCancelled)) continue;
        if(typeof _raceCancelled==='function' && _raceCancelled(sid, rn)) continue;   // 全日中止・順延
        targets.push([sid, rn]);
        // 2026-12-15: 裏ページでオッズを使う買い方（期待値など）を選んでいれば、締切 5 分前からのレースのオッズを取る
        //   （組はオッズが新しい時だけ出る。取ったオッズは次の poll の保存で使う）
        if(ms - now <= 5 * 60000 && labOdds && labOdds.any && typeof _kickOffLiveOddsRefresh === 'function'){
          try{ _kickOffLiveOddsRefresh(sid, rn, labOdds.full); }catch(e){}
        }
      }
    }
    if(!targets.length) return 0;
    var useWorker = !!_getAppWorker();
    if(useWorker) _syncWorkerState();
    var pending = [];
    for(var i = 0; i < targets.length; i++){
      try{
        var pred = useWorker ? await predictRaceAsync(targets[i][0], parseInt(targets[i][1]))
                             : predictRace(targets[i][0], parseInt(targets[i][1]));
        if(pred) pending.push([targets[i][0], targets[i][1], pred]);
      }catch(e){}
      if(i % 2 === 1) await _yieldToMain();
    }
    if(!pending.length) return 0;
    var batch = {history: safeParse('boatrace_history', []), dirty: false};
    pending.forEach(function(x){ savePrediction(today, x[0], x[1], x[2], null, batch); });
    if(batch.dirty) safeSet('boatrace_history', batch.history);
    return pending.length;
  }finally{
    _autoSaveBusy = false;
  }
}

// 2026-12-08: 締切を過ぎたレースの予想を、締切の時点で手に入る情報（番組表・展示・気象・前の日までの集計と、
//   その時点で端末の集計に入っていた結果）だけで確定させる。
//   利用者の指摘「開けない時間も展示が出たら予想が更新され保持されないとおかしい」。予想を履歴に保存するのはアプリを
//   開いている間だけなので、閉じていた間のレースは、朝の予想（展示の前）のまま締切で固定されるか、結果が出た後に作る
//   予想（そのレースの結果が端末の集計に入っている = backfilled）になっていた。
//   ここでは「締切を過ぎ、そのレースの結果をまだ端末の集計 (updateDBFromResults) に入れていない」レースだけを、
//   展示が 4 艇以上届いていて、記録の予想がそれより少ない展示で作られていれば（朝の予想・記録なし・展示の途中）、
//   予想し直して記録する（late: true。backfilled ではない）。予想は結果を入力にしない。
//   呼ぶ側の決まり: 当日の結果を端末の集計に入れる処理（learnFromResults・updateDBFromResults・
//   learnSeriesAndPairwiseFromResults・learnEntryPatternFromResults）と、展示を学ぶ処理（learnRacerStFromPreviews）の前に、
//   必ずこれを await する。そうすれば、作り直す予想に、締切の後に分かった結果が混ざらない。
//   戻り値が LOCK_NOT_READY（集計が読めず確定できなかった）の回は、当日の結果・展示を端末の集計に入れない（2026-12-09）。
var _lockPromise = null;
// 2026-12-09: 締切の確定ができなかった（集計の読み込みが終わらない・読めない・集計なしの予想しか作れない）時に返す値。
//   呼ぶ側は、この回は当日の結果・展示を端末の集計に入れない（入れると、そのレースは二度と確定できない）。
//   結果の取り込みは 90 秒ごとの取得 (_applyResultsRaw) でやり直す。起動の後の学習は、次の起動で行う
var LOCK_NOT_READY = -1;
function _lockDeadlinePredictions(){
  if(_lockPromise) return _lockPromise;
  _lockPromise = _lockDeadlinePredictionsImpl().catch(function(e){
    console.warn('[lock] error:', e);
    return 0;
  }).then(function(n){ _lockPromise = null; return n; });
  return _lockPromise;
}
function _lockCandidates(today, now, history){
  var applied = globalThis._dbAppliedKeys || _bootParseLS('boatrace_db_applied', {});
  var out = [];
  for(var sid in programData){
    for(var rn in programData[sid]){
      var p = programData[sid][rn];
      var rd = String(p && p.race_date || '').replace(/-/g,'');
      if(rd && rd !== today) continue;
      var ms = _closedAtMs(p && p.race_closed_at);
      if(ms == null || now < ms) continue;                       // 締切の前は、開いている間の保存に任せる
      if(typeof _raceCancelled === 'function' && _raceCancelled(sid, rn)) continue;
      var res = resultData && resultData[sid] && resultData[sid][rn];
      if(res && res.isCancelled) continue;
      if(applied[today + '_' + sid + '_' + rn]) continue;       // 結果がもう端末の集計に入っている（作り直すと混ざる）
      var pvN = _pvExhibitionCount(sid, rn);
      var e = _pickHistoryEntry(history, today, sid, rn);
      // 展示が届いていない（4 艇未満）レースは、記録が無い時だけ記録する（締切の時点の予想は、番組表と前の日までの集計で
      //   作った分。結果が集計に入った後に作る予想 = backfilled より正しい）。記録があれば、作り直しても良くならない
      if(pvN < 4 && e && !e.backfilled) continue;
      if(e && !e.backfilled && (e.pv || 0) >= pvN) continue;     // 同じだけの展示で作った予想が記録にある
      out.push({ sid: sid, rn: rn, pvN: pvN });
    }
  }
  return out;
}
async function _lockDeadlinePredictionsImpl(){
  if(!programData || typeof predictRace !== 'function') return 0;
  var today = todayStr();
  // 確定するレースが無ければ、集計を待たない（朝・前の回に確定済み）
  if(!_lockCandidates(today, Date.now(), safeParse('boatrace_history', [])).length) return 0;
  // 集計 (form) の読み込みが終わってから（終わる前の予想は L1 だけの仮のもの）。起動の直後に「更新」が押された時なども、
  //   ここで待つ。待てない（30 秒）・読めなかった時は LOCK_NOT_READY（2026-12-09: 従来は 0 を返し、呼ぶ側が結果を
  //   端末の集計に入れてしまい、そのレースは二度と確定できなかった。電波が弱く 1.3MB の集計が 30 秒で届かない時など）
  if(typeof _formTried !== 'undefined' && !_formTried){
    if(typeof _waitFormTried !== 'function' || !(await _waitFormTried(30000))) return LOCK_NOT_READY;
  }
  if(typeof formDB === 'undefined' || !formDB) return LOCK_NOT_READY;
  var now = Date.now();
  var cands = _lockCandidates(today, now, safeParse('boatrace_history', []));
  if(!cands.length) return 0;
  var preds = [], noForm = 0;
  // 予想は Web Worker で作る（夜に初めて開くと 100 レースを超える。画面を止めない）。Worker が無ければ main で作る
  var useWorker = typeof _getAppWorker === 'function' && !!_getAppWorker() && typeof predictRaceAsync === 'function';
  if(useWorker) _syncWorkerState();
  for(var i = 0; i < cands.length; i++){
    try{
      var pred = useWorker ? await predictRaceAsync(cands[i].sid, parseInt(cands[i].rn))
                           : predictRace(cands[i].sid, parseInt(cands[i].rn));
      if(pred && pred.formOk === false) noForm++;              // 集計を使えなかった仮の予想は記録しない
      else if(pred && Array.isArray(pred.trifecta)) preds.push({ c: cands[i], pred: pred });
    }catch(e){}
    if(i % 2 === 1) await _yieldToMain();
  }
  // 集計を使えず 1 件も記録できなかった → まだ（結果を集計に入れると、後から確定できない）
  if(!preds.length) return noForm ? LOCK_NOT_READY : 0;
  // 履歴の読み書きは最後に 1 回だけ（読んでから書くまで await を挟まない。他の保存と競合しない）
  var history = safeParse('boatrace_history', []);
  var still = {};
  _lockCandidates(today, Date.now(), history).forEach(function(c){ still[parseInt(c.sid) + '-' + parseInt(c.rn)] = c; });
  var n = 0;
  preds.forEach(function(x){
    var sid = parseInt(x.c.sid), rn = parseInt(x.c.rn), k = sid + '-' + rn;
    if(!still[k]) return;                                        // 待つ間に記録された・結果が集計に入った
    var e = _pickHistoryEntry(history, today, sid, rn);
    var nf = _predFields(x.pred, sid, rn);
    if(!e){
      e = { date: today, stadium: sid, race: rn, actual: null, trifecta_hit: false, exacta_hit: false, quinella_hit: false, ana_hit: false };
      history.push(e);
    }
    for(var f in nf) e[f] = nf[f];
    e.pv = x.c.pvN; e.late = true; e.backfilled = false;
    // 判定は作り直した買い目でやり直す（前の判定の印を消す。結果がまだ無ければ、届いた時に updateHistoryWithResults が付ける）
    delete e.res_sig;
    var res = resultData && resultData[sid] && resultData[sid][rn];
    var rdate = res ? String(res.race_date || '').replace(/-/g,'') : '';
    if(_resultReady(res) && (!rdate || rdate === today)){
      _attachActual(e, res);
    } else if(e.actual && e.actual.length >= 3){
      checkHit(e);
      delete e.payout3; delete e.payout2; delete e.ana_payout;
    }
    n++;
  });
  if(n){
    // 2026-12-13: 消す日の合計は残す（日別成績の 30 日分。_rollupDaily）
    if(history.length > 2000){ if(typeof _rollupDaily === 'function') _rollupDaily(history); history.splice(0, history.length - 2000); }
    safeSet('boatrace_history', history);
    console.log('[lock] ' + n + ' races: recorded the prediction made from information available at the deadline');
    if(typeof _refreshTopSummary === 'function') _refreshTopSummary();
  }
  return n;
}

// 全場の確定レースを予想 → 履歴へ。保存できた件数を返す。
//   2026-11-14: 終わったら (成否・早期 return を問わず) その日の集計が 1 回済んだ印
//   (_histReady) を立て、TOP のサマリーを描き直す。従来は履歴を埋めても TOP を誰も
//   描き直さず、起動後ずっと「0 判定済 / 0 的中」に見えていた。
async function _backfillTodayPredictions(){
  try{
    return await _backfillTodayPredictionsImpl();
  } finally {
    globalThis._histReady = true;
    _refreshTopSummary();
  }
}
async function _backfillTodayPredictionsImpl(){
  if(!programData || !resultData) return 0;
  _cleanStaleHistoryToday();   // 古いゴミを掃除してから backfill
  var today = todayStr();
  var iter = 0;
  // 2026-11-14: 既に結果付きで保存済みのレースは飛ばす。従来は 90 秒 poll のたびに全確定
  //   レースの予想を再計算し、savePrediction が毎回履歴全体 (数百 KB〜MB) を parse しては
  //   「確定済みなので何もしない」を繰り返していた。結果が付いたエントリは不変 (lock-in) なので、
  //   飛ばしても結果は同じ。払戻の遡及補完は updateHistoryWithResults が担う。
  var done = {};
  safeParse('boatrace_history', []).forEach(function(h){
    if(h && h.date === today && h.actual && h.actual.length > 0) done[parseInt(h.stadium)+'-'+parseInt(h.race)] = 1;
  });
  // PG-4: Worker 利用可能なら state を同期、predictRaceAsync で並列度を上げる
  var useWorker = !!_getAppWorker();
  var synced = false;
  var pending = [];

  for(var sid in programData){
    var stadium = programData[sid];
    for(var rn in stadium){
      var res = resultData[sid] && resultData[sid][rn];
      var hasResult = res && res.isFinished;
      if(!hasResult) continue;
      // race_date が今日 (JST) と一致しないレースは skip
      // （API が前日結果を返すケースで「entry.date=今日 / 中身=昨日」を防ぐ）
      var rdate = (res.race_date || '').replace(/-/g,'');
      if(rdate && rdate !== today) continue;
      if(done[parseInt(sid)+'-'+parseInt(rn)]) continue;
      // worker への state 同期 (構造化複製) は、計算するレースが 1 件でもある時だけ
      if(useWorker && !synced){ synced = true; _syncWorkerState(); }
      try {
        // PG-4: Worker 経由（並列で main thread 解放）or 同期 fallback
        var pred = useWorker
          ? await predictRaceAsync(sid, parseInt(rn))
          : predictRace(sid, parseInt(rn));
        if(pred) pending.push([sid, rn, pred, res]);
      } catch(e){
        // 予想計算エラーは黙殺（特定レースのデータ欠損で続行）
      }
      // PE-9: 2 反復毎に main thread を譲る。worker が使えず predictRaceAsync が main で
      //   計算している場合 (await が microtask でしか戻らない) も long task にしない。
      //   起動数秒後に走るようになったので、1 タスクを短く保つ (従来は 4 反復毎)。
      iter++;
      if(iter % 2 === 0) await _yieldToMain();
    }
  }
  if(!pending.length) return 0;
  // 履歴の読み書きは最後に 1 回だけ (従来は 1 レース毎に全体を parse + stringify)。
  //   読んでから書くまで await を挟まないので、他の savePrediction と競合しない。
  var batch = {history: safeParse('boatrace_history', []), dirty: false};
  pending.forEach(function(x){ savePrediction(today, x[0], x[1], x[2], x[3], batch); });
  if(batch.dirty) safeSet('boatrace_history', batch.history);
  console.log('[backfill] saved predictions for', pending.length, 'finished races (worker=' + useWorker + ')');
  return pending.length;
}

// 2026-09-06: 締切判定。programData の race_closed_at (JST 文字列) を使う。
//   不明なら「未締切」扱い（結果が無い段階では予想更新を許す = 実運用の締切前と同じ）。
function _isRaceClosedNow(sid, rn){
  try{
    var p = programData && programData[sid] && programData[sid][rn];
    var c = p && p.race_closed_at;
    var m = c && /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(c);
    if(!m) return false;
    return Date.now() >= Date.UTC(+m[1],+m[2]-1,+m[3],+m[4]-9,+m[5],+m[6]);
  }catch(_){ return false; }
}
// 2026-09-06: 表示用スナップショット（scenarios は大きく情報表示のみなので保存しない。
//   表示側は snapshot に無い項目を live 予想でフォールバックする）。
function _buildPredSnapshot(pred){
  return {
    marks: (pred.marks||[]).map(function(m){return {boat:m.boat, prob:m.prob, score:m.score, mark:m.mark}}),
    trifecta: (pred.trifecta||[]).map(function(t){return {combo:t.combo, prob:t.prob}}),
    exacta: (pred.exacta||[]).map(function(t){return {combo:t.combo, prob:t.prob}}),
    raceType: pred.raceType, typeCls: pred.typeCls, typeLabel: pred.typeLabel,
    confidence: pred.confidence, confStars: pred.confStars
  };
}
// 2026-09-06: snapshot を持たない旧エントリ (FA-1 以降〜本修正前に保存) から、
//   保存済みフィールドだけで表示用 snapshot を復元する（事後予想は一切使わない）。
//   買い目の確率は保存していないので trifecta/exacta は付けず、表示側の live フォールバックに任せる。
function _snapshotFromEntry(e){
  try{
    var MARKS=['◎','○','▲','△','×','×'];
    var probBy={}; (e.mark_probs||[]).forEach(function(mp){ probBy[mp.boat]=mp.prob; });
    var order = Array.isArray(e.predicted) && e.predicted.length ? e.predicted : [1,2,3,4,5,6];
    var marks = order.map(function(b,i){ return {boat:b, prob:probBy[b], score:null, mark:MARKS[i]||'×'}; });
    return { marks: marks, raceType: e.raceType, typeCls: e.raceType ? 'type-'+e.raceType : undefined,
             typeLabel: e.raceType==='honmei'?'本命':e.raceType==='ana'?'穴':e.raceType==='middle'?'混戦':undefined,
             restored: true };
  }catch(_){ return null; }
}
function _predFields(pred, sid, rn){
  // 2026-11-29: 欠場の艇（pred.absent）の確率は 0 で残す。予想は出走する艇だけで作るので marks に欠場の艇は無い。
  //   それまでの「marks に無い艇は 1/6」のままだと、出走しない艇に 17% の確率が付き、校正前の確率 (raw_probs) は
  //   「1 艇でも欠けたら無し」でレースごと捨てられる。0 の艇は、校正の当てはめも検証の集計も数えない（0 < p < 1 だけを使う）。
  var absent = {};
  (pred.absent||[]).forEach(function(b){ absent[b] = true; });
  var lab = typeof _labRecordFor === 'function' ? _labRecordFor(pred, sid, rn) : {bets: null, skip: null};
  return {
    predicted: pred.marks.map(function(m){return m.boat}),
    mark_probs: (function(){
      var byBoat = {};
      (pred.marks||[]).forEach(function(m){ if(m && m.boat) byBoat[m.boat] = m.prob; });
      var out = [];
      for(var b=1;b<=6;b++) out.push({boat:b, prob: absent[b] ? 0 : Number.isFinite(byBoat[b]) ? byBoat[b] : 1/6});
      return out;
    })(),
    model_v: MODEL_VERSION,
    // 2026-12-01: 集計 (formDB) を使えなかった予想（L1 だけ）の印。校正の当てはめには使わない（calibration.js）。
    //   いつも書く（締切前の予想を、集計が届いた後の予想で上書きした時に、印が消えるように）。
    noform: pred.formOk === false,
    // FA-7 (2026-08-11): 校正「前」の確率。_refitPlattCoeffs は raw で fit する。
    raw_probs: (function(){
      var byBoat = {};
      (pred.marks||[]).forEach(function(m){
        if(m && m.boat && Number.isFinite(m.probRaw)) byBoat[m.boat] = m.probRaw;
      });
      var out = [];
      for(var b=1;b<=6;b++){
        if(absent[b]){ out.push({boat:b, prob: 0}); continue; }   // 欠場
        if(!Number.isFinite(byBoat[b])) return null;   // 1 艇でも欠けたら raw 無し扱い
        out.push({boat:b, prob: byBoat[b]});
      }
      return out;
    })(),
    trifecta_bets: pred.trifecta.map(function(t){return t.combo}),
    exacta_bets: pred.exacta.map(function(t){return t.combo}),
    // B14 (2026-05-17): 🔥穴予想 (高EV chip) を履歴追跡。
    ana_bets: Array.isArray(pred.ana) ? pred.ana.slice() : [],
    raceType: pred.raceType,
    pred_snapshot: _buildPredSnapshot(pred),
    // 2026-12-15: 裏ページで選んだ買い方の組と金額（選びが無ければ null。lab_picks.js。結果で _labJudge が判定）
    lab_bets: lab.bets,
    // 2026-12-15: オッズが無くて組を出せなかった買い方（成績タブが、数えなかった理由を出す）
    lab_skip: lab.skip,
    // 2026-12-15: 全レースを同じ条件で比べるための、予想の印と選び（lab_m）と締切の分（lab_cm）。締切の後に
    //   _labArchivePass がサーバーの控えのオッズで組にして（lab_bets2）、消す。選びが無ければ null
    lab_m: lab.m || null,
    lab_cm: lab.cm || null
  };
}
// batch (任意): {history: 配列, dirty: bool}。渡すと localStorage を読み書きせず、その配列を
//   直接更新して dirty を立てる (呼出側がまとめて 1 回保存する。_backfillTodayPredictions 用)。
function savePrediction(date,sid,rn,pred,result,batch){
  try{
    // 2026-12-01: 集計 (formDB) の最初の読み込みが終わる前の予想（L1 だけの仮の予想）は、履歴に入れない。
    //   起動の直後にレース一覧を開くと、集計が届く前に、その場の全レースの予想を保存しに来る。結果の付いたレース・
    //   締切を過ぎたレースの予想は後から書き換えないので、入れてしまうと、L1 だけの予想がそのまま残る。
    //   読み込みが終われば、描き直し (_rerenderAfterForm)・backfill・締切前の保存が、もう一度保存に来る。
    //   読み込みが終わっても集計が無い時（読めなかった）は、L1 だけの予想を noform の印つきで入れる（_predFields）。
    if(pred && pred.formOk === false && !_formTried) return;
    // 2026-06-29 FIX: sid/rn を数値に正規化（型混在で二重登録されていた）。
    sid = parseInt(sid); rn = parseInt(rn);
    if(!(sid>=1) || !(rn>=1)) return;
    var key='boatrace_history';
    var history=batch ? batch.history : safeParse(key, []);   // PA-5: 検証付き parse
    var _commit=function(){ if(batch) batch.dirty=true; else safeSet(key, history); };
    // 2026-12-08: 番組表の日付が違うレース（日付が変わった直後に残っている前の日の番組表）は、この日の記録にしない
    var _pg = programData && programData[sid] && programData[sid][rn];
    var _pd = _pg ? String(_pg.race_date||'').replace(/-/g,'') : '';
    if(_pd && _pd !== date) return;
    var existing = _pickHistoryEntry(history, date, sid, rn);
    // 2026-12-08: 結果がそろった時だけ付ける（_resultReady）。途中の結果（着順が 1〜2 艇だけ）で actual を固めると、
    //   後でそろっても付け直されず、的中が数えられなかった。
    //   2026-05-07 fix: Open API が前日の確定結果を返すケースの汚染防止（日付の違う結果は、結果が無いのと同じに扱う。
    //   前は backfilled の印だけが付いていた）
    var _rdate = result ? String(result.race_date||'').replace(/-/g,'') : '';
    if(result && _rdate && _rdate !== date){
      console.warn('[savePrediction] race_date mismatch: entry='+date+' result='+_rdate+' ('+sid+'-'+rn+'R) → actual を保存しない');
    }
    var out = (!_rdate || _rdate === date) ? _raceOutcome(result) : null;
    var hasRes = !!out;
    // 既存エントリの更新ポリシー (FA-1 2026-08-11 → 2026-09-06 改訂):
    //   - 確定済 (actual あり): 不変 (lock-in)
    //   - 結果が来た: 予想は不変、結果だけ追記。snapshot が無い旧エントリは保存済み
    //     フィールドから復元する（★ user 報告「終了レースの予想が消える」の直接原因。
    //     FA-1 は結果追記時に snapshot を作らず、表示側は snapshot 無しの終了レースを
    //     事後再計算 or 非表示にしていた）
    //   - 結果なし & 締切前: 予想を最新に更新（展示/オッズ到着で直前予想は変わる。
    //     FA-1 は「最初の保存」で固定していたため 08:30 の番組予想が締切前予想として
    //     残っていた。leakage 対策として必要なのは「締切後に更新しない」こと）
    //   - 結果なし & 締切後: 不変
    //   2026-12-08: 結果が来たら、予想（買い目）は変えずに、判定だけを今の結果でやり直す（結果の訂正・同着・払戻が後から
    //   届いた時も、一覧・詳細と同じ判定になるように。判定に使った中身が同じなら何もしない = res_sig）
    if(existing){
      if(hasRes){
        if(existing.res_sig === out.sig) return;
        if(!existing.pred_snapshot) existing.pred_snapshot = _snapshotFromEntry(existing);
        _judgeEntry(existing, out);
        _commit();
        return;
      }
      if(existing.actual && existing.actual.length > 0) return;
      if(!pred || _isRaceClosedNow(sid, rn)) return;
      var nf = _predFields(pred, sid, rn);
      // 2026-12-08: 予想に使った展示の艇数（締切の後に展示込みで作り直すかの判断に使う。_lockDeadlinePredictions）
      var pvN = _pvExhibitionCount(sid, rn);
      // 無変化（🔥穴の組も比べる。穴だけが変わった時に保存しないと、締切の時に出ていた穴の組と記録がずれる）
      if(existing.pred_snapshot && JSON.stringify(existing.pred_snapshot)===JSON.stringify(nf.pred_snapshot) &&
         JSON.stringify(existing.ana_bets||[])===JSON.stringify(nf.ana_bets) &&
         JSON.stringify(existing.lab_bets||null)===JSON.stringify(nf.lab_bets||null) &&
         JSON.stringify(existing.lab_skip||null)===JSON.stringify(nf.lab_skip||null) &&
         JSON.stringify(existing.lab_m||null)===JSON.stringify(nf.lab_m||null)){
        if(existing.pv !== pvN){ existing.pv = pvN; _commit(); }
        return;
      }
      for(var k in nf) existing[k] = nf[k];
      existing.pv = pvN;
      _commit();
      return;
    }
    if(!pred) return;
    var entry = _predFields(pred, sid, rn);
    entry.date=date; entry.stadium=sid; entry.race=rn;
    entry.pv = _pvExhibitionCount(sid, rn);
    // FIX (2026-08-11): 結果が既に出ている時点で初めて生成された予想は「事後予想」。
    entry.backfilled = hasRes;
    entry.actual=null; entry.trifecta_hit=false; entry.exacta_hit=false; entry.quinella_hit=false; entry.ana_hit=false;
    if(out) _judgeEntry(entry, out);
    history.push(entry);
    // P3 L-15。2026-12-13: 消す日の合計は残す（日別成績の 30 日分。_rollupDaily）
    if(history.length>2000){ if(typeof _rollupDaily==='function') _rollupDaily(history); history.splice(0, history.length-2000); }
    _commit();   // P3 L-05
  }catch(e){console.warn('savePrediction error:',e)}
}

// 2026-12-08: 結果がそろったか。1〜3 着の 3 艇が分かれば、そろった。完走が 2 艇以下のレース（3 連単は返還）は、
//   払戻が出たら、そろったとする。途中の結果（着順が 1〜2 艇だけ・払戻なし）では、そろっていない。
function _resultReady(result){
  if(!result || !result.isFinished || !Array.isArray(result.results)) return false;
  var n = 0;
  result.results.forEach(function(r){
    if(r && r.racer_boat_number && Number.isFinite(r.place) && r.place >= 1 && r.place <= 6) n++;
  });
  if(n >= 3) return true;
  var rf = result.refund;
  return n >= 1 && !!(rf && ((Array.isArray(rf.trifecta) && rf.trifecta.length) || (Array.isArray(rf.exacta) && rf.exacta.length)));
}
// 2026-12-08: 的中の判定を 1 か所にまとめる（レース一覧・レース詳細・成績・TOP・日別が同じ答えを出すように）。
//   結果から「当たりの組」と、組ごとの払戻を作る。
//   - 着順は 1〜6 着だけを使う（上流の 7 以上は失格・欠場などの印で、着順ではない。完走が 2 艇なら 3 連単の当たりは無い）
//   - 同着は、同着の艇を入れ替えた組もすべて当たり（同着の組は、どちらも払い戻される）
//   - 払戻は、組ごとに refund の combination から引く（[0] ではない。同着で 2 つ目の組が当たった時も、その組の払戻）
//   - sig = 判定に使った中身の印。結果が訂正された・払戻が後から届いた時に、判定し直すかを、これで決める
function _raceOutcome(result){
  if(!_resultReady(result)) return null;
  var fin = result.results.filter(function(r){
    return r && r.racer_boat_number && Number.isFinite(r.place) && r.place >= 1 && r.place <= 6;
  }).sort(function(a,b){ return a.place - b.place; });
  var groups = [];
  fin.forEach(function(r){
    var g = groups.length ? groups[groups.length - 1] : null;
    if(g && g.place === r.place) g.boats.push(r.racer_boat_number);
    else groups.push({ place: r.place, boats: [r.racer_boat_number] });
  });
  var seqs = function(n){
    var out = [];
    var rec = function(gi, cur){
      if(cur.length === n){ out.push(cur.join('-')); return; }
      if(gi >= groups.length) return;
      var left = groups[gi].boats.filter(function(b){ return cur.indexOf(b) < 0; });
      if(!left.length){ rec(gi + 1, cur); return; }
      left.forEach(function(b){ rec(gi, cur.concat([b])); });
    };
    rec(0, []);
    return out;
  };
  var rf = result.refund || {};
  var payOf = function(list){
    var m = {};
    (Array.isArray(list) ? list : []).forEach(function(x){
      var c = x && x.combination != null ? String(x.combination).replace(/\s/g, '') : '';
      if(c) m[c] = Number(x.payout || x.amount || 0) || 0;
    });
    return m;
  };
  var p3 = payOf(rf.trifecta), p2 = payOf(rf.exacta), tri = {}, exa = {};
  seqs(3).forEach(function(c){ tri[c] = p3[c] || 0; });
  seqs(2).forEach(function(c){ exa[c] = p2[c] || 0; });
  var actual = fin.map(function(r){ return r.racer_boat_number; });
  // 2026-12-15: 単勝・2連複・3連複の払戻（裏ページで選んだ買い方の判定 _labJudge 用）。組は lab_picks.js の _labNormCombo と同じ形
  var nz = function(list, srt){
    var m = {};
    (Array.isArray(list) ? list : []).forEach(function(x){
      var d = String(x && x.combination != null ? x.combination : '').match(/[1-6]/g);
      if(!d) return;
      var c = srt ? d.sort().join('=') : d.join('-');
      m[c] = (m[c] || 0) + (Number(x.payout || x.amount || 0) || 0);
    });
    return m;
  };
  var oth = { win: nz(rf.win), qu: nz(rf.quinella, 1), trio: nz(rf.trio, 1) };
  return { actual: actual, tri: tri, exa: exa, oth: oth,
           sig: actual.join(',') + '|' + JSON.stringify(tri) + '|' + JSON.stringify(exa) + '|' + JSON.stringify(oth) };
}
// 2026-12-15: 裏ページで選んだ買い方 (e.lab_bets = {id: {k: 券種, t: [[組, 円], …]}}) の判定。{id: [投資, 払戻, 的中 1/0]}。
//   払戻はその組に賭けた額に比例（100 円あたりの払戻 × 円 / 100）。その券種の払戻がまだ無い買い方は入れない（届いたら sig が変わる）
function _labJudge(lb, out){
  var r = {};
  Object.keys(lb || {}).forEach(function(id){
    var b = lb[id], m = b && (b.k === 'tri' ? out.tri : b.k === 'ex' ? out.exa : out.oth && out.oth[b.k]);
    if(!m || !Object.keys(m).length || !Array.isArray(b.t)) return;
    var inv = 0, pay = 0, hit = 0;
    b.t.forEach(function(t){
      inv += t[1];
      if(Object.prototype.hasOwnProperty.call(m, t[0])){ hit = 1; pay += Math.round((m[t[0]] || 0) * t[1] / 100); }
    });
    r[id] = [inv, pay, hit];
  });
  return r;
}
// 2026-12-15: 全レースを同じ条件で比べた組 (e.lab_bets2) の判定。{id: [投資, 払戻, 的中 1/0]}。組の無い買い方は [0, 0, 0]。
//   組のある買い方の券種の払戻が 1 つでもまだ無ければ null（どの買い方もまだ数えない。届いたら sig が変わって判定し直す）
function _labJudge2(b2, out){
  var r = {}, ok = true;
  Object.keys(b2 || {}).forEach(function(id){
    var b = b2[id];
    if(!b || !Array.isArray(b.t)) return;
    if(!b.t.length){ r[id] = [0, 0, 0]; return; }
    var m = b.k === 'tri' ? out.tri : b.k === 'ex' ? out.exa : out.oth && out.oth[b.k];
    if(!m || !Object.keys(m).length){ ok = false; return; }
    var inv = 0, pay = 0, hit = 0;
    b.t.forEach(function(t){
      inv += t[1];
      if(Object.prototype.hasOwnProperty.call(m, t[0])){ hit = 1; pay += Math.round((m[t[0]] || 0) * t[1] / 100); }
    });
    r[id] = [inv, pay, hit];
  });
  return ok && Object.keys(r).length ? r : null;
}
// 買い目 (組の配列) が当たりか。同着で 2 つの組を買っていれば、払戻は両方の和
function _betsHit(bets, map){
  var r = { hit: false, pay: 0 };
  (Array.isArray(bets) ? bets : []).forEach(function(c){
    if(map && Object.prototype.hasOwnProperty.call(map, c)){ r.hit = true; r.pay += map[c] || 0; }
  });
  return r;
}
// 履歴の 1 件を、結果 (_raceOutcome) で判定する。予想（買い目）には触らない。払戻は前の値を消してから付ける
//   （締切の後に予想を作り直した時・結果が訂正された時に、前の判定の払戻を残さない）
function _judgeEntry(e, out){
  e.actual = out.actual.slice();
  var t = _betsHit(e.trifecta_bets, out.tri), x = _betsHit(e.exacta_bets, out.exa), a = _betsHit(e.ana_bets, out.tri);
  e.trifecta_hit = t.hit; e.exacta_hit = x.hit; e.ana_hit = a.hit;
  delete e.payout3; delete e.payout2; delete e.ana_payout;
  if(t.hit && t.pay) e.payout3 = t.pay;
  if(x.hit && x.pay) e.payout2 = x.pay;
  if(a.hit && a.pay) e.ana_payout = a.pay;
  if(e.lab_bets) e.lab_res = _labJudge(e.lab_bets, out); else delete e.lab_res;
  // 2026-12-15: 同じ条件で比べる組。まだ組にしていない（lab_m がある）間は払戻を控え、組にした時に判定する（_labArchivePass）
  if(e.lab_m) e.lab_pay = { tri: out.tri, exa: out.exa, oth: out.oth }; else delete e.lab_pay;
  var r2 = e.lab_bets2 ? _labJudge2(e.lab_bets2, out) : null;
  if(r2) e.lab_res2 = r2; else delete e.lab_res2;
  e.res_sig = out.sig;
}
function _attachActual(e, result){
  var out = _raceOutcome(result);
  if(out) _judgeEntry(e, out);
}
// 2026-12-08: レース一覧の結果の行の判定（critical の openStadium が typeof で呼ぶ）。hc = {h: 履歴, d: 今日}。
//   その行が履歴に無い時は読み直す（この描画の中で savePrediction が保存した分）。
//   返り値 {hit: true / false / null（記録が無い・結果がそろっていない）}
//   2026-12-10: 結果の後に作った予想 (backfilled) も、ほかの予想と同じに判定する（成績に数える。利用者の依頼）
function _listResultJudge(hc, sid, rn, res){
  var e = _pickHistoryEntry(hc.h, hc.d, sid, rn);
  if(!e){ hc.h = safeParse('boatrace_history', []); e = _pickHistoryEntry(hc.h, hc.d, sid, rn); }
  if(!e) return { hit: null };
  var out = _raceOutcome(res);
  if(!out || !Array.isArray(e.trifecta_bets)) return { hit: null };
  return { hit: _betsHit(e.trifecta_bets, out.tri).hit };
}
// 履歴から、そのレースの 1 件を選ぶ（同じレースの行が 2 つある古いデータでも、全画面で同じ行を使う。
//   選び方は _dedupHistory が残す行と同じ: 結果の付いた行 > 先の行、結果の付いた行どうしは払戻の多い方）
function _pickHistoryEntry(history, date, sid, rn){
  sid = parseInt(sid); rn = parseInt(rn);
  var best = null;
  for(var i = 0; i < (history ? history.length : 0); i++){
    var h = history[i];
    if(!h || h.date !== date || parseInt(h.stadium) !== sid || parseInt(h.race) !== rn) continue;
    if(!best){ best = h; continue; }
    var bA = !!(best.actual && best.actual.length > 0), hA = !!(h.actual && h.actual.length > 0);
    if(hA && !bA) best = h;
    else if(hA && bA && ((h.payout3||0) + (h.payout2||0)) > ((best.payout3||0) + (best.payout2||0))) best = h;
  }
  return best;
}
// 2026-12-08: 展示タイムが届いている艇の数（previews の行は展示の前からあり、その間は全艇 0）
function _pvExhibitionCount(sid, rn){
  try{
    var pv = previewData && previewData[sid] && previewData[sid][rn];
    if(!pv || !pv.boats) return 0;
    var n = 0;
    for(var k in pv.boats){
      var b = pv.boats[k];
      if(b && pf(b.racer_exhibition_time) > 0) n++;
    }
    return n;
  }catch(_){ return 0; }
}

function checkHit(entry){
  if(!entry.actual||entry.actual.length<3) return;
  var a3=entry.actual[0]+'-'+entry.actual[1]+'-'+entry.actual[2];
  entry.trifecta_hit=entry.trifecta_bets&&entry.trifecta_bets.indexOf(a3)>=0;
  var a2=entry.actual[0]+'-'+entry.actual[1];
  entry.exacta_hit=entry.exacta_bets&&entry.exacta_bets.indexOf(a2)>=0;
  // B14: 穴予想の的中判定（3連単 actual と ana_bets の一致）
  entry.ana_hit = !!(entry.ana_bets && entry.ana_bets.indexOf(a3)>=0);
}

function updateHistoryWithResults(){
  try{
    var history=safeParse('boatrace_history', []);   // PA-5
    var updated=false;
    // 2026-12-08: resultData は今日の結果だけを持つ。今日の行だけを見る（結果に日付が無い時に、前の日の行を今日の結果で
    //   判定し直さないように）。判定は _raceOutcome / _judgeEntry（一覧・詳細と同じ）。判定に使った中身 (res_sig) が
    //   変わった時だけやり直す: 途中の結果で付いた actual・結果の訂正・同着・後から届いた払戻を、ここで直す。
    var today=todayStr();
    history.forEach(function(h){
      if(!h || h.date !== today || !resultData) return;
      var res=resultData[String(parseInt(h.stadium))] && resultData[String(parseInt(h.stadium))][String(parseInt(h.race))];
      if(!res) return;
      // 2026-05-07 fix: race_date 不一致なら触らない（前日結果の汚染防止）
      var rdate = String(res.race_date||'').replace(/-/g,'');
      if(rdate && rdate !== h.date) return;
      var out=_raceOutcome(res);
      if(!out || h.res_sig === out.sig) return;
      _judgeEntry(h, out);
      updated=true;
    });
    if(updated){
      safeSet('boatrace_history', history);   // P3 L-05
      _refreshTopSummary();   // 2026-11-14: 結果が付いた = 判定済 / 的中が変わった
    }
  }catch(e){console.warn('history update error:', e)}   // R2-07: silent pass を解消
}

// 2026-12-29: 前の日までの行に、結果を付ける。resultData は今日の分だけなので、夜の最後のレースの結果が出る前にアプリを閉じると、
//   翌日に開いても判定されず、成績から抜けたままだった。結果の無い行がある日（7 日前まで）は、保存してある結果
//   (data/results/日付.json) を読み、そこにも無いレースは Worker から 1 レースずつ取る。予想・買い目は変えない。
//   1 日に 3 回まで（1 回に取りに行くのは PAST_MAX_FETCH レースまで。中止のレースは結果が無いので残る）。
var PAST_DAYS=7, PAST_MAX_FETCH=12;
var _pastDay='', _pastTries=0, _pastBusy=false;
function _needsResult(h){
  if(!h.actual || !h.actual.length) return true;
  return !!((h.trifecta_hit && !h.payout3) || (h.exacta_hit && !h.payout2) || (h.ana_hit && !h.ana_payout));   // 払戻がまだの的中
}
async function _judgePastResults(){
  var today=todayStr();
  if(_pastDay!==today){ _pastDay=today; _pastTries=0; }
  if(_pastBusy || _pastTries>=3) return 0;
  _pastBusy=true;
  var n=0;
  try{
    var from=jstYmd(-PAST_DAYS), days={};
    safeParse('boatrace_history', []).forEach(function(h){
      if(!h || !(h.date>=from && h.date<today) || !_needsResult(h)) return;
      (days[h.date]=days[h.date]||{})[parseInt(h.stadium)+'-'+parseInt(h.race)]=1;
    });
    var list=Object.keys(days).sort().reverse(), got={}, left=PAST_MAX_FETCH;
    if(!list.length){ _pastTries=3; return 0; }
    _pastTries++;
    // indexResults は今日の行だけを通すので、日付を確かめてから外して渡す
    var conv=function(row, d){
      if(!row || String(row.race_date||'').replace(/-/g,'')!==d) return null;
      var ix=indexResults({results:[Object.assign({}, row, {race_date:''})]});
      return _raceOutcome(ix && ix[row.race_stadium_number] && ix[row.race_stadium_number][row.race_number]);
    };
    for(var i=0;i<list.length;i++){
      var d=list[i], want=days[d];
      try{
        var r=await fetch('data/results/'+d+'.json');
        var doc=r.ok ? await r.json() : null;
        ((doc&&doc.results)||[]).forEach(function(row){
          var k=row.race_stadium_number+'-'+row.race_number;
          if(!want[k]) return;
          if(row.race_cancelled){ delete want[k]; return; }
          var out=conv(row, d);
          if(out){ got[d+'_'+k]=out; delete want[k]; }
        });
      }catch(_){}
      var ks=Object.keys(want);
      for(var j=0;j<ks.length && left>0;j++){
        left--;
        try{
          var a=ks[j].split('-');
          var q=await fetch(WORKER_BASE+'/result-proxy?jcd='+a[0]+'&race='+a[1]+'&hd='+d, {cache:'no-store'});
          var o=q.ok ? conv(await q.json(), d) : null;
          if(o) got[d+'_'+ks[j]]=o;
        }catch(_){}
      }
    }
    // 読んでから書くまで await を挟まない（ほかの保存と競合しない）
    var hist=safeParse('boatrace_history', []);
    hist.forEach(function(h){
      var out=h && got[h.date+'_'+parseInt(h.stadium)+'-'+parseInt(h.race)];
      if(!out || h.res_sig===out.sig || !_needsResult(h)) return;
      _judgeEntry(h, out);
      n++;
    });
    if(n){
      safeSet('boatrace_history', hist);
      _refreshTopSummary();
      var sp=document.getElementById('pageStats');
      if(sp && sp.classList && sp.classList.contains('active') && typeof renderStats==='function') renderStats();
    }
  }catch(e){ console.warn('past results error:', e); }
  finally{ _pastBusy=false; }
  return n;
}

function getAccuracy(){
  if(typeof _migrateDropStaleTodayHistory==='function') _migrateDropStaleTodayHistory();
  // 2026-12-08: 成績と同じく、同じレースの行は 1 つにしてから数える（_dedupHistory）
  if(typeof _dedupHistory==='function') _dedupHistory();
  if(typeof _cleanStaleHistoryToday==='function') _cleanStaleHistoryToday();
  var today=todayStr();
  var history=safeParse('boatrace_history', []);   // PA-5
  var verified=history.filter(function(h){return h&&h.date===today&&h.actual&&h.actual.length>0});
  // 2026-12-10: 結果の後に作った予想 (backfilled) も数える（成績タブと同じ。calcTodayStats）。その件数は内訳として出す
  var bf=verified.filter(function(h){return h.backfilled}).length;
  if(!verified.length) return{trifectaRate:'0.0',exactaRate:'0.0',total:0,trifectaHit:0,exactaHit:0,totalPayout3:0,totalPayout2:0,invest3:0,roi3:null,backfilled:bf};
  var th=0,eh=0,tp3=0,tp2=0,inv3=0;
  // 2026-11-20: TOP に回収率も出す。投資額は calcTodayStats (FA-8) と同じ「実際に推奨した点数 × 100 円」。
  var betCount3=_parseBetCount(settings.betCount3,10);
  verified.forEach(function(h){
    if(h.trifecta_hit){th++;tp3+=(h.payout3||0)}
    if(h.exacta_hit){eh++;tp2+=(h.payout2||0)}
    inv3+=(Array.isArray(h.trifecta_bets)?h.trifecta_bets.length:betCount3)*100;
  });
  return{
    trifectaRate:(th/verified.length*100).toFixed(1),
    exactaRate:(eh/verified.length*100).toFixed(1),
    total:verified.length,trifectaHit:th,exactaHit:eh,
    totalPayout3:tp3,totalPayout2:tp2,
    invest3:inv3,roi3:inv3>0?Math.round(tp3/inv3*1000)/10:null,backfilled:bf
  };
}

// ===============================================
// DB BUILD (PRESERVED)
// ===============================================
async function buildInitialDB(){
  if(Object.keys(racerDB).length>100) return;
  var days=14;
  for(var d=1;d<=days;d++){
    try{
      var date=new Date(Date.now()-d*86400000);
      var yyyymmdd=date.getFullYear()+('0'+(date.getMonth()+1)).slice(-2)+('0'+date.getDate()).slice(-2);
      var yyyy=yyyymmdd.slice(0,4);
      var rawRes=await fetchWithFallback(API_BASE+'/results/v2/'+yyyy+'/'+yyyymmdd+'.json');
      var resData=indexResults(rawRes);
      if(resData) updateDBFromResults(resData,null);
      await sleep(1500);
    }catch(e){
      continue;
    }
  }
  console.log('DB構築完了: 選手'+Object.keys(racerDB).length+'人');
}

// ===============================================
// L2 ONLINE LEARNING (PRESERVED)
// ===============================================
// PE-9 + PH-5: メインスレッドに譲る共通ヘルパ
//   long-running loop の途中で 1 tick browser に処理時間を返す → INP / TBT 改善
//   PH-5: scheduler.postTask が yield より「明確な task 境界」を作るため優先
async function _yieldToMain(){
  // postTask は新しい task として実行されるため、TBT 計上の long task を確実に分割
  if(capabilities.has('scheduler_post_task')){
    return scheduler.postTask(function(){}, {priority:'user-blocking'});
  }
  if(capabilities.has('scheduler_yield')){
    await scheduler.yield();
    return;
  }
  // フォールバック: MessageChannel は setTimeout(0) より高速で確実
  await new Promise(function(r){
    var mc = new MessageChannel();
    mc.port1.onmessage = function(){ r(); };
    mc.port2.postMessage(0);
  });
}

/* BUILD:ANALYSIS_LEARNING:START */
"use strict";
(() => {
  // ../src/analysis/learning.js
  function _learnDateKey() {
    try {
      for (var s in programData) {
        var stadiums = programData[s];
        for (var r in stadiums) {
          var pgm = stadiums[r];
          if (pgm && pgm.race_date) return String(pgm.race_date).replace(/-/g, "");
        }
      }
    } catch (_) {
    }
    return jstYmd(0);
  }
  function _hasUnlearnedResult(dateKey) {
    for (var sid in resultData) {
      var races = resultData[sid];
      for (var rn in races) {
        var race = races[rn];
        if (!race || !race.isFinished || !race.results || !race.results.length) continue;
        var prog = programData[sid] && programData[sid][rn];
        if (!prog || !prog.boats || !Array.isArray(prog.boats)) continue;
        var key = dateKey + "_" + sid + "_" + rn;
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
    _syncWorkerState();
    return new Promise(function(resolve) {
      var reqId = ++_appWorkerReqId;
      _appWorkerCallbacks.set(reqId, function(msg) {
        if (msg.type !== "batch_learn_done" || !msg.result) {
          resolve(null);
          return;
        }
        var r = msg.result;
        if (Array.isArray(r.l2weights)) l2weights = r.l2weights;
        if (r.featureStats) _featureStats = r.featureStats;
        if (typeof r.trainStep === "number") l2trainStep = r.trainStep;
        if (r.learnedKeys) l2learnedKeys = r.learnedKeys;
        try {
          safeSet("boatrace_weights", l2weights);
        } catch (_) {
        }
        try {
          safeSet("boatrace_trainstep", l2trainStep);
        } catch (_) {
        }
        try {
          safeSet("boatrace_featurestats", _featureStats);
        } catch (_) {
        }
        try {
          safeSet("boatrace_learned", l2learnedKeys);
        } catch (_) {
        }
        console.log("[PG-9] worker learned " + r.learnedThisCall + " new races");
        resolve(r);
      });
      w.postMessage({
        type: "batch_learn",
        reqId,
        input: {
          resultData,
          programData,
          previewData,
          state: {
            l2weights,
            featureStats: _featureStats,
            trainStep: l2trainStep,
            learnedKeys: l2learnedKeys,
            dbAppliedKeys: globalThis._dbAppliedKeys || null
          }
        }
      });
    });
  }
  async function learnFromResults() {
    if (!(L2_LR0 > 0)) return;
    if (!resultData || !programData || !previewData) return;
    var dateKey = _learnDateKey();
    if (!_hasUnlearnedResult(dateKey)) return;
    if (_getAppWorker()) {
      var workerResult = await learnFromResultsViaWorker();
      if (workerResult) return;
    }
    var learnedThisCall = 0;
    var iterCount = 0;
    for (var sid in resultData) {
      var races = resultData[sid];
      for (var rn in races) {
        var race = races[rn];
        if (!race || !race.isFinished || !race.results || !race.results.length) continue;
        var prog = programData[sid] && programData[sid][rn];
        var prev = previewData[sid] && previewData[sid][rn];
        if (!prog || !prog.boats || !Array.isArray(prog.boats)) continue;
        var key = dateKey + "_" + sid + "_" + rn;
        if (l2learnedKeys[key]) continue;
        if (globalThis._dbAppliedKeys && globalThis._dbAppliedKeys[key]) continue;
        var sorted = race.results.slice().sort(function(a, b) {
          return a.place - b.place;
        });
        var winnerBoat = sorted[0].racer_boat_number;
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
        var l2x = {
          allBoats: lBoats,
          previewBoats: lPrev && lPrev.boats ? lPrev.boats : null,
          frames: lFrames,
          raceDate: prog.race_date
        };
        var features6 = lBoats.map(function(b) {
          var pv = lPrev && lPrev.boats ? lPrev.boats[String(b.racer_boat_number)] : null;
          if (lFrames) pv = previewBoatWithFrame(pv, b.racer_boat_number, lFrames[b.racer_boat_number]);
          return getL2Features(
            b,
            pv,
            weather,
            etRanks[b.racer_boat_number] != null ? etRanks[b.racer_boat_number] : 5,
            stRanks[b.racer_boat_number] != null ? stRanks[b.racer_boat_number] : 5,
            sid,
            l2x
            // 2026-11-20: 推論と同じく渡す（pairwiseH2H / motorFieldRank が定数だった）
          );
        });
        var winnerIdx = lBoats.findIndex(function(b) {
          return b.racer_boat_number === winnerBoat;
        });
        if (winnerIdx >= 0) {
          l2Update(features6, winnerIdx);
          l2learnedKeys[key] = 1;
          learnedThisCall++;
        }
        iterCount++;
        if (iterCount % 6 === 0) await _yieldToMain();
      }
    }
    if (learnedThisCall > 0) {
      var keys = Object.keys(l2learnedKeys);
      if (keys.length > L2_KEY_LIMIT) {
        var keep = keys.slice(-L2_KEY_LIMIT);
        var trimmed = {};
        for (var i = 0; i < keep.length; i++) trimmed[keep[i]] = 1;
        l2learnedKeys = trimmed;
      }
      safeSet("boatrace_learned", l2learnedKeys);
      console.log(
        "[L2] learned " + learnedThisCall + " new races (total t=" + l2trainStep + ", tracked keys=" + Object.keys(l2learnedKeys).length + ")"
      );
    }
  }
  globalThis.learnFromResults = learnFromResults;
  globalThis.learnFromResultsViaWorker = learnFromResultsViaWorker;
})();

/* BUILD:ANALYSIS_LEARNING:END */

// ===============================================
// LIVE DATA MERGE HELPER
// ===============================================

// _filterStalePreviews は src/discovery/openapi_client.js に移動 (Clearwing Phase 2b)
// → BUILD:DISCOVERY_OPENAPI bundle 経由で globalThis._filterStalePreviews を提供

// D4a (2026-05-17): local data/previews/today.json の merge を条件付きに。
//   Path C で Worker /api/previews が 5 分鮮度になり、scrape_all は 30 分間隔
//   archive 役に格下げ (D3a)。local が 20 分以上古い場合 Worker の方が新しいので
//   merge を skip し、データ精度を保つ。merge 自体は非破壊だが余計な書込を回避。
function _shouldApplyLocalMerge(localData){
  if(!localData || !Array.isArray(localData.races)) return false;
  // rt-fix3 (2026-06-11): 旧 20 分しきい値を撤廃。
  //   旧版は「Worker が常に新しい」前提で 20 分超の local data を skip していたが、
  //   GHA cron 間引き (実測 4-6 回/日) で data/previews/today.json が日常的に
  //   30-60 分超 stale になる。一方で確定結果 (finished+result.places) は
  //   Worker /api/previews には乗らないため、skip した瞬間「全レース終了したのに
  //   画面が更新されない」体感が発生していた (ユーザー報告 2026-06-11)。
  //   _applyLiveDataMerge 内に十分な保護がある:
  //     (1) 対象日 (race_date) が今日かの日付ガード (_isOtherDay。前日データは弾く)
  //     (2) 展示タイム / ST / チルトは「>0 / 非 null の時だけ上書き」
  //         → Worker の richer data を local stale で退行させない (more-info-wins)
  //     (3) 既存 finished+today の result は _shouldOverwrite=false で上書きしない
  //         → 確定済み結果の巻き戻りも起きない
  //   よって age での skip は不要。Worker 主系が新しい時間帯は merge が no-op に
  //   近くなるだけで実害なし。
  return true;
}

function _applyLiveDataMerge(liveData){
  if(!liveData||!liveData.races||!liveData.races.length) return 0;
  var todayDate=_todayIsoDate();
  // 2026-12-29: 中身の日付 (race_date) で見る。updated_at だけで見ていたので、朝に前の日の展示・結果を今日の分として入れていた
  if(_isOtherDay(liveData)){console.warn('公式展示データは今日の分ではない('+(liveData.race_date||liveData.updated_at)+'), スキップ');return 0;}
  liveData.races.forEach(function(lr){
    var sid=String(lr.stadium);var rn=String(lr.race);
    // 2026-11-27: data/previews の気象（scrape_previews が直前情報ページから読んだもの）
    var lw=_pvWeather(lr.weather||{});
    if(lr.boats&&previewData&&previewData[sid]&&previewData[sid][rn]){
      var pv=previewData[sid][rn];
      if(_wxAny(lw)&&!_wxAny(pv.weather)) pv.weather=lw;   // まだ無い時だけ（Worker から届いた気象は上書きしない）
      for(var bn in lr.boats){
        var lb=lr.boats[bn];
        if(!pv.boats) pv.boats={};
        if(!pv.boats[bn]) pv.boats[bn]={racer_boat_number:parseInt(bn)};
        if(lb.racer_exhibition_time>0) pv.boats[bn].racer_exhibition_time=lb.racer_exhibition_time;
        if(lb.racer_start_timing!==null&&lb.racer_start_timing!==undefined) pv.boats[bn].racer_start_timing=lb.racer_start_timing;
        if(lb.racer_tilt_adjustment!==null&&lb.racer_tilt_adjustment!==undefined) pv.boats[bn].racer_tilt_adjustment=lb.racer_tilt_adjustment;
        if(lb.racer_course_number) pv.boats[bn].racer_course_number=lb.racer_course_number;
      }
    } else if(lr.boats&&previewData){
      if(!previewData[sid]) previewData[sid]={};
      previewData[sid][rn]={race_stadium_number:lr.stadium,race_number:lr.race,race_date:todayDate,boats:lr.boats,weather:lw};
    }
    if(lr.finished&&lr.result&&lr.result.places&&resultData){
      if(!resultData[sid]) resultData[sid]={};
      // 2026-05-16: 既存 resultData に「前日 race_date 付き finished entry」が
      //   居る場合 (Open API fallback が前日結果を返したケース) でも、本日の
      //   live previews 結果で **上書きする**。既存 race_date が今日でなければ
      //   stale と判定し overwrite。これが無いと _backfillTodayPredictions が
      //   `rdate !== today` で全 skip し、本日 history が 0 件のままになる。
      var _existing = resultData[sid][rn];
      var _existingDate = (_existing && _existing.race_date || '').replace(/-/g,'');
      var _todayNoDash = todayDate.replace(/-/g,'');
      var _shouldOverwrite = !_existing
        || !_existing.isFinished
        || (_existingDate && _existingDate !== _todayNoDash);
      if(_shouldOverwrite){
        resultData[sid][rn]={race_stadium_number:lr.stadium,race_number:lr.race,
          race_date:todayDate,  // ← backfill が rdate===today を確認できるよう明示
          race_technique_number:lr.result.technique||null,isFinished:true,
          results:lr.result.places.map(function(p){return{place:p.place,racer_boat_number:p.boat,racer_place_number:p.place}}),
          refund:lr.result.payouts||{}};
      }
    }
  });
  return liveData.races.length;
}

// ===============================================
// DATA LOADING (PRESERVED)
// ===============================================
// PE-8: loadAllData は Phase 1 (Critical) のみ、Phase 2 は loadDeferredData() に分離
//   - Phase 1: programs + previews を並列 fetch、results は最低限のみ
//   - 第 1 描画の TBT を最小化、LCP 改善
//   - racerDB / stadiumDB / odds / racedata / tide は requestIdleCallback で deferred
async function loadAllData(){
  var prog=document.getElementById('progressFill');
  var msg=document.getElementById('progressMsg');
  // PH-5f: topLoading 表示は撤去 (CLS 主原因)
  //   prerender HTML が既に stadium grid を表示しているため、
  //   loading spinner を出すと layout shift が発生
  // var topLoading=document.getElementById('topLoading');
  // if(topLoading) topLoading.style.display='block';

  try{
  _dropOtherDay();
  if(msg) msg.textContent='出走表・直前情報を取得中...';
  if(prog) prog.style.width='30%';

  // PE-8: Phase 1 — 起動 critical fetch を並列化（programs + previews）
  // PH-5: 各 fetch / 重い同期処理の前後で yield、long task 化を回避
  // Epic 28c: 初回 loadAllData では timestamp 不要 (fetchWithFallback が cache:no-store 指定済)。
  //   ?t= を付けると <link rel="preload"> の URL と乖離して preload が無駄になり警告発生。
  //   refresh 系 (hardReload / forceRefresh) では timestamp を付ける (CDN bust 確実化)。
  var ts='';
  var phase1 = await Promise.all([
    fetchWithFallback(API_BASE+'/programs/v2/today.json'+ts),
    fetchWithFallback(API_BASE+'/previews/v2/today.json'+ts),
  ]);
  var rawPrograms = phase1[0];
  var rawPreviews = _filterStalePreviews(phase1[1]);
  await _yieldToMain();   // PH-5
  programData = indexByStadiumRace(rawPrograms, 'programs');
  await _yieldToMain();   // PH-5
  // 注意: 起動時 1 回のみのため previewData は必ず null = 全置換で安全（上記コメント参照）。
  previewData = indexPreviews(rawPreviews);
  await _yieldToMain();   // PH-5
  if(rawPrograms && typeof _noteUpdatedAt==='function') _noteUpdatedAt(rawPrograms.updated_at);
  if(rawPrograms && typeof _noteTodayDataFromRaw==='function') _noteTodayDataFromRaw(rawPrograms,'programs');
  if(rawPreviews && typeof _noteUpdatedAt==='function') _noteUpdatedAt(rawPreviews.updated_at);
  if(rawPreviews && typeof _noteTodayDataFromRaw==='function') _noteTodayDataFromRaw(rawPreviews,'previews');
  if(prog) prog.style.width='70%';

  // PE-8: 結果 — 自前 → Open API fallback（Critical: ヘッダーバー的中表示用）
  // F4.1 で data/results/today.json はスタブ運用となり、確定結果は OpenAPI と
  // data/previews/today.json の merge から得る。ローカルが今日の日付でも
  // race_technique_number が全て null（スタブ）なら OpenAPI にフォールバックする。
  if(msg) msg.textContent='結果を取得中...';
  var rawResults=null;
  try{
    var resResp=await fetch('data/results/today.json?t='+Date.now());
    if(resResp.ok){
      var resData=await resResp.json();
      if(resData.results&&resData.results.length>0){
        var resDate=resData.results[0].race_date;
        var todayRes=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
        // FIX: race_date は "YYYYMMDD" or "YYYY-MM-DD" の両形式があるため正規化して比較
        var resDateNoDash=String(resDate||'').replace(/-/g,'');
        var todayResNoDash=todayRes.replace(/-/g,'');
        var hasRealFinish=resData.results.some(function(r){return r.race_technique_number!=null});
        if(resDateNoDash===todayResNoDash && hasRealFinish){rawResults=resData;}
      }
    }
  }catch(e){}
  if(!rawResults){rawResults=await fetchWithFallback(API_BASE+'/results/v2/today.json'+ts)}
  await _yieldToMain();   // PH-5
  // 注意: 本経路は起動時 1 回のみ (呼出は boot の loadAllData() だけ) で、この時点の
  //   resultData は必ず null のためマージ不要 = 全置換で安全。critical 予算を使わない。
  //   「更新」系 (forceRefresh / refreshThisRace / 90 秒 poll) は必ず単調マージを通すこと。
  resultData=indexResults(rawResults);
  await _yieldToMain();   // PH-5
  if(rawResults&&typeof _noteUpdatedAt==='function') _noteUpdatedAt(rawResults.updated_at);
  if(rawResults&&typeof _noteTodayDataFromRaw==='function') _noteTodayDataFromRaw(rawResults,'results');

  // F5: 自前スマートスケジューラ出力 (races 配列形式) を merge
  // D4a: local が 20 分以上古い場合は skip (Worker の方が新しい)
  try{
    var localPv=await fetch('data/previews/today.json?t='+Date.now());
    if(localPv.ok){
      var localData=await localPv.json();
      if(_shouldApplyLocalMerge(localData)){
        await _yieldToMain();   // PH-5
        _applyLiveDataMerge(localData);
        if(typeof _noteUpdatedAt==='function') _noteUpdatedAt(localData.updated_at);
      } else if(localData && localData.updated_at){
        if(typeof _noteUpdatedAt==='function') _noteUpdatedAt(localData.updated_at);
      }
    }
  }catch(e){console.warn('local previews merge failed:', e)}

  if(prog) prog.style.width='100%';
  if(msg) msg.textContent='完了';

  // PE-8: Phase 2 — 非クリティカル DB / 学習を idle time に deferred
  //   capabilities.runIdle = scheduler.postTask 'background' > requestIdleCallback > setTimeout
  var schedule = function(fn){ capabilities.runIdle(fn, {timeout: 3000, delay: 100}); };
  schedule(function(){ loadDeferredData(rawPrograms, rawPreviews).catch(function(e){
    console.warn('[PE-8] deferred load failed:', e);
  }); });
  // 次節カードに「次回開催日」を後付け表示（軽量 fetch、失敗無視）
  schedule(function(){ _loadNextOpen(); });

  }catch(e){
    console.error('loadAllData error:',e);
    if(msg) msg.textContent='一部データの取得に失敗しました';
  }

  // ★ エラーが起きても必ず画面を表示
  // PH-5: render 直前に yield、新しい task で render を実行（long task 化回避）
  await _yieldToMain();
  var activePage=document.querySelector('.page.active');
  var activeId=activePage?activePage.id:'';
  if(activeId==='pageDetail'&&currentStadium&&currentRace){
    openRace(currentStadium,currentRace);
  } else if(activeId==='pageRaces'&&currentStadium){
    openStadium(currentStadium);
  } else {
    renderStadiums();
  }

  // PE-8: buildInitialDB は loadDeferredData で扱うため、ここからは削除
}

// PE-8: 非クリティカル DB / 学習を idle time に逐次ロード
//   呼出: loadAllData() 内の Phase 2 から
//   引数: Phase 1 で取得済の raw データ（学習関数用）
// 2026-12-01: 選手・モーター・場の成績の集計 (data/db/form.json) を読む。新しい集計に替わったら true。
//   版 (v) が違うファイルは読まない（特徴量の式と合わない）。読めなかった時は、前の formDB をそのまま使う。
//   手元より古いファイル（通信できない時に service worker の控えから返った分など）・同じファイルでは、置き換えない。
//   _formTried = 最初の読み込みが（成否を問わず）終わったか。終わるまでの予想は仮のもの（L1 だけ）なので、履歴に入れない
//   （savePrediction）。_formFails = 集計が無いまま、続けて読めなかった回数（取り直しの間隔を延ばす。_formRetryMin）。
var _formLoadAt=0;
var _formTried=false;
var _formFails=0;
// 2026-12-08: 最初の読み込みが終わるのを待つ（_lockDeadlinePredictions。ms を過ぎたら false）
var _formTriedWaiters=[];
function _waitFormTried(ms){
  if(_formTried) return Promise.resolve(true);
  return new Promise(function(res){
    var done=false;
    var t=setTimeout(function(){ if(!done){ done=true; res(false); } }, ms);
    _formTriedWaiters.push(function(){ if(!done){ done=true; clearTimeout(t); res(true); } });
  });
}
async function _loadFormDB(){
  _formLoadAt=Date.now();
  try{
    var fResp=await fetch('data/db/form.json?t='+Date.now());
    if(!fResp.ok) return false;
    var fData=await fResp.json();
    if(!fData || fData.v !== FORM_VERSION || !fData.r || typeof fData.day !== 'number') return false;
    if(formDB && typeof formDB.day === 'number'){
      if(fData.day < formDB.day) return false;
      if(fData.day === formDB.day && !(String(fData.updated_at||'') > String(formDB.updated_at||''))) return false;
    }
    formDB=fData;
    return true;
  }catch(e){console.warn('[form] skip:', e.message); return false;}
  finally{
    _formTried=true;
    _formFails=formDB ? 0 : _formFails+1;
    var _w=_formTriedWaiters; _formTriedWaiters=[];
    _w.forEach(function(f){ try{ f(); }catch(e){} });
  }
}
// 集計が届く前に描いたレース一覧・レース詳細は、L1 だけの予想になっている → 届いたら描き直す（TOP は呼ぶ側が描き直す）
function _rerenderAfterForm(){
  try{
    var pg=document.querySelector('.page.active');
    if(!pg) return;
    if(pg.id==='pageTop' && typeof renderStadiums==='function'){
      renderStadiums();
    } else if(pg.id==='pageRaces' && currentStadium && typeof openStadium==='function'){
      var sy=window.scrollY;
      openStadium(currentStadium);
      window.scrollTo(0,sy);
    } else if(pg.id==='pageDetail' && currentStadium && currentRace && typeof openRace==='function'){
      openRace(currentStadium, currentRace);
    }
  }catch(e){}
}
// 開いたままの端末のため: 集計がまだ無い・昨日までの分が入っていない時は、取り直す（90 秒 poll から呼ぶ）。
//   ふだん（前の晩に更新された集計を朝に読んだ端末）は、その日のうちは取り直さない。
//   間隔: 集計がある時（古くなった分）は 60 分に 1 回まで。集計がまだ無い時（起動の時に読めなかった = 予想が L1 だけ）は
//   5 分後から。読めないことが続いたら 2 倍ずつ延ばす（5・10・20・40・60 分。版の合わないファイルを何度も取らないため）。
var FORM_REFRESH_MIN=60;
var FORM_RETRY_MIN=5;
function _formIsStale(nowYmd){
  if(!formDB || formDB.day == null) return true;
  return formDB.day < formDayNum(nowYmd || todayStr()) - 1;
}
function _formRetryMin(){
  if(formDB) return FORM_REFRESH_MIN;
  return Math.min(FORM_REFRESH_MIN, FORM_RETRY_MIN * Math.pow(2, Math.max(0, _formFails - 1)));
}
async function _refreshFormDBIfStale(){
  if(!_formIsStale() || Date.now() - _formLoadAt < _formRetryMin() * 60000) return false;
  var got=await _loadFormDB();
  if(got){
    _rerenderAfterForm();
    // 「成績の集計が読めていない」の帯を消す
    try{ if(typeof _renderDegradedBanner === 'function') _renderDegradedBanner(); }catch(e){}
  }
  return got;
}

async function loadDeferredData(rawPrograms, rawPreviews){
  console.log('[PE-8] loading deferred data...');

  // 非クリティカル fetch を並列化
  var tasks = [];

  // 2026-11-14: 最新の確定結果を取り込む。起動時 (loadAllData) の結果は同一 origin の
  //   data/results/today.json を優先するが、GitHub Actions の更新は 1 日数回のため数時間
  //   古いことがある (例: 16 時に開いても 12:29 時点の結果)。Worker の結果をここで単調マージし、
  //   下の学習と backfill (TOP の判定済 / 的中) を最新の確定レースまで進める。
  //   従来は 90 秒後の初回 poll まで古い結果のままだった。
  tasks.push((async function(){
    try{
      var rawR = await fetchWithFallback(API_BASE+'/results/v2/today.json');
      if(rawR){
        resultData = _mergeResultIndex(resultData, indexResults(rawR));
        _noteUpdatedAt(rawR.updated_at);
        _noteTodayDataFromRaw(rawR,'results');
      }
    }catch(e){ console.warn('[PE-8] latest results fetch failed:', e); }
  })());

  // Tier 3 (2026-05-24): GBDT model 読込 (n_trees=0 placeholder の間は no-op)
  //   _gbdtModel global を初期化。失敗しても予測は L1+L2 で続行 (safety)。
  tasks.push((async function(){
    try{
      if(typeof loadGBDTModel === 'function') await loadGBDTModel();
    } catch(e){ /* gbdt 失敗は致命にしない */ }
  })());

  // 選手 DB（推奨: 予測詳細時にだけ必要、最大 ~5MB）
  //   2026-11-25: 予測用の racerDB には予測に使う項目しか残さないので、選手ページ用に元の形
  //   （かな・支部・期別勝率・コース別の着順分布）を _racerProfiles に残す。取得中かどうかを
  //   選手ページ (discovery/racer_profiles_loader.js) が見られるよう promise も公開する。
  var _racerDbTask=(async function(){
    try{
      var dbResp=await fetch('data/db/racerDB.json?t='+Date.now());
      if(!dbResp.ok) return;
      var dbData=await dbResp.json();
      if(!dbData.racers) return;
      globalThis._racerProfiles=dbData.racers;
      globalThis._racerProfilesAt=dbData.updated_at||'';
      for(var rn in dbData.racers){
        var r=dbData.racers[rn];
        if(!racerDB[rn]) racerDB[rn]={courseStats:{},courseStyle:{},recentResults:[],lastUpdated:''};
        racerDB[rn].name=r.name;
        racerDB[rn].classNum=r.classNum;
        if(r.courseStats){
          if(!racerDB[rn].courseStats) racerDB[rn].courseStats={};
          for(var c in r.courseStats){
            var cs=r.courseStats[c];
            racerDB[rn].courseStats[c]={
              races:cs.entries||0,
              win:cs.wins||0,
              top2:Math.round((cs.entries||0)*(cs.top2Rate||0)/100),
              top3:Math.round((cs.entries||0)*(cs.top2Rate||0)/100*1.3),
              avgST:cs.avgST||0
            };
          }
        }
        if(r.recentResults&&r.recentResults.length>0){
          racerDB[rn].recentResults=r.recentResults;
        }
        racerDB[rn].lastUpdated=dbData.updated_at?dbData.updated_at.slice(0,10).replace(/-/g,''):'';
      }
      // Epic 28h: 直接 localStorage.setItem は IDB 移行を bypass し racerDB の LS 重複が
      //   膨張し続ける真因 (ユーザログで 2281→2406KB に 10 分で +125KB 確認)。
      //   saveDB() 経由に統一 → IDB 優先 / IDB 不可なら safeSet で LS fallback。
      try { saveDB(); } catch(e){ console.warn('[PE-8] saveDB failed:', e.message); }
    }catch(e){console.warn('[PE-8] racerDB skip:', e.message);}
  })();
  globalThis._racerProfilesReady=_racerDbTask;
  tasks.push(_racerDbTask);

  // 2026-12-01: 選手・モーター・場の成績の集計（全データ。scripts/build_form.mjs が毎晩進める。約 1.3MB）。
  //   読めなければ formDB は null のまま = 予想は L1 だけ（_loadFormDB）。
  var _formTask=_loadFormDB();
  tasks.push(_formTask);

  // 場別統計 DB
  tasks.push((async function(){
    try{
      var sdbResp=await fetch('data/db/stadiumDB.json?t='+Date.now());
      if(!sdbResp.ok) return;
      var sdbData=await sdbResp.json();
      if(!sdbData.stadiums) return;
      for(var sid in sdbData.stadiums){
        var s=sdbData.stadiums[sid];
        if(!stadiumDB[sid]) stadiumDB[sid]={courseWinRate:{},techniqueRate:{},courseTechnique:{}};
        if(s.courseWinRate){
          for(var c in s.courseWinRate){
            stadiumDB[sid].courseWinRate[c]={races:s.totalRaces||100,win:Math.round((s.totalRaces||100)*s.courseWinRate[c])};
          }
        }
      }
      // Epic 28h: 直接 setItem を saveDB() 経由に統一 (IDB 優先で LS 重複を防止)
      try { saveDB(); } catch(e){ console.warn('[PE-8] stadiumDB saveDB failed:', e.message); }
    }catch(e){}
  })());

  // オッズ
  tasks.push((async function(){
    try{
      var oddsResp=await fetch('data/odds/today.json?t='+Date.now());
      if(!oddsResp.ok) return;
      var od=await oddsResp.json();
      // rt-fix2 P0-A: openStadium の先回り live 取得が先に走るケースがあるためガード付きマージ（日付も _mergeOddsSnapshot が見る）
      _mergeOddsSnapshot(od);
    }catch(e){}
  })());

  // racedata（今節成績、部品交換、写真）
  tasks.push((async function(){
    try{
      var rdResp=await fetch('data/racedata/today.json?t='+Date.now());
      if(rdResp.ok) raceData=await rdResp.json();
    }catch(e){raceData=null}
  })());

  // 今節成績を選手番号で引ける形（scripts/build_series.py）。racedata が前日のままの朝や、
  //   racedata 取得後に確定したレースを今節成績に出すために使う。
  tasks.push((async function(){
    try{
      var srResp=await fetch('data/racedata/series.json?t='+Date.now());
      if(srResp.ok) globalThis._seriesData=await srResp.json();
    }catch(e){}
  })());

  // 開催日タブ（何日目 / 最終日 / 中止、scripts/scrape_day_labels.py）
  tasks.push((async function(){
    try{
      var dlResp=await fetch('data/schedule/day_labels.json?t='+Date.now());
      if(dlResp.ok) globalThis._dayLabels=await dlResp.json();
    }catch(e){}
  })());

  // 潮汐
  tasks.push((async function(){
    try{
      var tideResp=await fetch('data/tide/today.json?t='+Date.now());
      if(tideResp.ok) tideData=await tideResp.json();
    }catch(e){tideData=null}
  })());

  // オリジナル展示（各場サイトの一周/まわり足/直線、対応場のみ）→ sid->rno->{waku->boat} に index
  tasks.push((async function(){
    try{
      var oeResp=await fetch('data/orig_exhibition/today.json?t='+Date.now());
      if(oeResp.ok){
        var oe=await oeResp.json();
        if(_isOtherDay(oe)) oe=null;   // 2026-12-29: 前の日のファイルは入れない
        var idx={};
        (oe&&oe.exhibition||[]).forEach(function(r){
          var sid=r.race_stadium_number, rno=r.race_number;
          if(sid==null||rno==null) return;
          if(!idx[sid]) idx[sid]={};
          var bymap={};
          (r.boats||[]).forEach(function(b){ if(b&&b.racer_boat_number) bymap[b.racer_boat_number]=b; });
          idx[sid][rno]=bymap;
        });
        // 2026-07-19: 全置換 (_origExhibIndex=idx) を廃止。bulk は GHA 定時実行のため
        //   後半レースを含まず、「更新」のたびにライブ取得済みの一周/まわり足/直線が
        //   消える + _oeLiveTried ガードで再取得されない消失バグ (常滑で報告)。
        //   bulk に無いレースの既存 entry を温存するマージに変更。
        var _oldOe=_origExhibIndex||{};
        for(var _os in _oldOe){
          if(!idx[_os]) idx[_os]={};
          for(var _orn in _oldOe[_os]){
            if(!idx[_os][_orn]) idx[_os][_orn]=_oldOe[_os][_orn];
          }
        }
        _origExhibIndex=idx;
      }
    }catch(e){}
  })());

  await Promise.allSettled(tasks);
  console.log('[PE-8] deferred fetch complete');
  // 2026-11-20: 日目・中止・今節成績の元データが届いたので場カードを描き直す
  try{ if(typeof renderStadiums==='function') renderStadiums(); }catch(e){}
  // 2026-11-29: レース一覧を先に開いていた時は、見出しの「何日目」も描き直す（race_name.js）
  try{ if(currentStadium && typeof _racesHead==='function') _racesHead(currentStadium); }catch(e){}
  // 2026-12-01: 集計 (formDB) が届く前に開いていたレース一覧・レース詳細を描き直す（届く前の予想は L1 だけ）
  try{
    var _fpg=document.querySelector('.page.active');
    if(formDB && _fpg && _fpg.id!=='pageTop') _rerenderAfterForm();
  }catch(e){}

  // S-05 / PR-6: DB fetch 完了時点で場別統計 / 直近フォームの縮退を可視化
  if(typeof _renderDegradedBanner === 'function') _renderDegradedBanner();

  // PE-8 + PE-9: 軽量な学習を deferred で実行
  //   PF-3: _backfillTodayPredictions は起動 critical path に入れず、この後 lazy に実行する
  try {
    // 2026-12-08: 当日の結果・展示を端末の集計に入れる前に、締切を過ぎたレースの予想を確定させる（_lockDeadlinePredictions）
    var _lk = await _lockDeadlinePredictions();
    if(rawPrograms) learnMotorStatsFromPrograms(rawPrograms);
    // 2026-12-09: 確定できなかった回 (LOCK_NOT_READY) は、当日の展示・結果を学ばない・集計に入れない
    //   （結果の取り込みは 90 秒ごとの取得でやり直す。展示・進入・対戦成績の学習は次の起動で。1 レース 1 回の印があるので重ならない）
    if(_lk !== LOCK_NOT_READY){
      if(rawPreviews) learnExhibitionStatsFromPreviews(rawPreviews);
      if(rawPreviews && rawPrograms) learnRacerStFromPreviews(rawPreviews, rawPrograms);
      if(resultData) learnEntryPatternFromResults(resultData);
      await learnFromResults();              // PE-9: async + yield
      // 2026-11-30: 対戦成績の学習は L2 の学習の後。先に行うと、L2 が学習する時の特徴量 (pairwiseH2H) に、
      //   そのレース自身の着順が入る（リーク。再生では、この項目の重みが 0 → +0.7〜1.0 に育った）。
      if(resultData) learnSeriesAndPairwiseFromResults(resultData);
      // 2026-11-20: DB への結果反映は学習の後（_applyResultsRaw と同じ理由）
      if(resultData) updateDBFromResults(resultData, programData);
    }
    updateHistoryWithResults();
  } catch(e) {
    console.warn('[PE-8] learning step failed:', e);
  }

  // PF-3: backfill は起動 critical path から外し、DB と学習が揃ったこの時点から少し置いて実行
  //   (成績タブを開けば即時)。2026-11-14: 待ち時間を 60 秒 → BACKFILL_DELAY_MS に短縮。
  _scheduleLazyBackfill();
  // 2026-11-20: 締切間近のレースの予想を締切前に保存（以後は 90 秒 poll ごと）
  try{ if(typeof _autoSavePreClosePredictions==='function') _autoSavePreClosePredictions(); }catch(e){}

  // バックグラウンド DB 構築（公式 DB が薄い場合）
  if(Object.keys(racerDB).length < 50){
    setTimeout(function(){ if(typeof buildInitialDB === 'function') buildInitialDB(); }, 5000);
  }

  console.log('[PE-8] deferred all done (backfill scheduled for lazy run)');
}

// PF-3: backfill を lazy 起動（成績タブ open or 起動処理が落ち着いた直後）
// 2026-11-14: 60 秒 → 1.5 秒。60 秒待つと、その日最初に開いた時の TOP は 1 分以上
//   「0 判定済 / 0 的中」のままで、1 分以内に閉じる使い方では履歴が永久に埋まらなかった。
//   PF-3 が 60 秒にしたのは、当時の backfill が yield 無しの同期ループ (~1.5s の long task)
//   だったため。現在は 4 レース毎に yield し、履歴の読み書きも 1 回にまとめてある。
var BACKFILL_DELAY_MS = 1500;
var _backfillDone = false;
var _backfillTimer = null;
async function _runLazyBackfillOnce(reason){
  if(_backfillDone) return;
  _backfillDone = true;
  if(_backfillTimer){ clearTimeout(_backfillTimer); _backfillTimer = null; }
  console.log('[PF-3] lazy backfill triggered:', reason);
  try {
    await _backfillTodayPredictions();
    updateHistoryWithResults();
    _judgePastResults();   // 2026-12-29: 前の日までの、結果の付いていない行
  } catch(e) {
    console.warn('[PF-3] lazy backfill failed:', e);
    _backfillDone = false;   // 失敗時はリトライ可能化
  }
}
function _scheduleLazyBackfill(){
  if(_backfillDone || _backfillTimer) return;
  // 少し置いて自動実行（ユーザーがその間に成績タブを開けば早期実行）
  _backfillTimer = setTimeout(function(){
    _runLazyBackfillOnce('after deferred load');
  }, BACKFILL_DELAY_MS);
}

// ===============================================
// ODDS HELPERS (PRESERVED)
// ===============================================
function getOddsForRace(sid,rn){
  if(!oddsData||!oddsData.odds) return null;
  return oddsData.odds.find(function(o){return o.stadium===parseInt(sid)&&o.race===parseInt(rn)})||null;
}

function calcPopularity(raceOdds){
  if(!raceOdds) return null;
  if(raceOdds.win){
    var entries=[];
    for(var b in raceOdds.win){
      var ov = raceOdds.win[b];
      if(ov > 0) entries.push({boat:parseInt(b),odds:ov});
    }
    // FIX (2026-08-11): 一部の艇しかオッズが無い状態で「1番人気」を断定すると
    //   実際の人気順と乖離する（本日データで 288 中 177 レースが部分取得）。
    //   6 艇揃っている場合のみ人気順を返す。
    if(entries.length < 6) return null;
    entries.sort(function(a,b){return a.odds-b.odds});
    return entries.map(function(e,i){e.rank=i+1;return e});
  }
  return null;
}

// P3 L-17: getOddsTrend は未使用かつ oddsHistory 未初期化のため削除

function calcEV(aiProb,odds){
  if(!odds||odds<=0) return null;
  return aiProb*odds;
}

function evBadge(ev){
  if(ev===null) return'';
  if(ev>=1.2) return'<span class="ev-badge ev-strong">EV'+ev.toFixed(1)+'</span>';
  if(ev>=1.0) return'<span class="ev-badge ev-good">EV'+ev.toFixed(1)+'</span>';
  if(ev>=0.8) return'<span class="ev-badge ev-neutral">EV'+ev.toFixed(1)+'</span>';
  return'<span class="ev-badge ev-bad">EV'+ev.toFixed(1)+'</span>';
}

// ===============================================
// RACE DATA / PARTS HELPERS (PRESERVED)
// ===============================================
function getRaceDataForRace(sid,rn){
  if(!raceData||!raceData.racedata) return null;
  // 2026-11-20: racedata は艇番で並ぶため、前日の racedata を今日のレースに当てると別の選手の
  //   今節成績・部品交換になる（朝、scrape-all の racedata 更新前）。今日の分だけ使う。
  if(raceData.race_date && String(raceData.race_date).replace(/-/g,'')!==todayStr()) return null;
  return raceData.racedata.find(function(r){return r.stadium===parseInt(sid)&&r.race===parseInt(rn)})||null;
}

// F16: Macool 風セルレンダリング (背景=枠番色 / 上=着順 / 下=進入コース漢数字+ST)
function renderSeriesCell(entry){
  if(!entry) return '<td class="series-mc empty"></td>';
  var KANJI = ['','一','二','三','四','五','六'];
  var place, course, waku, st;
  if(typeof entry === 'object'){
    place = entry.place; course = entry.course; waku = entry.waku; st = entry.st || '';
  } else {
    place = entry; course = null; waku = null; st = '';
  }
  var bgWaku = waku || course;
  var courseKanji = (course && course >= 1 && course <= 6) ? KANJI[course] : '-';
  var bgCls = bgWaku ? 'wk'+bgWaku : 'wkNa';
  var placeStr = (place && place >= 1 && place <= 6) ? place : '-';
  var stHtml = st ? '<span class="series-st">'+st+'</span>' : '';
  return '<td class="series-mc '+bgCls+'">'
       + '<span class="series-top">'+placeStr+'</span>'
       + '<span class="series-bottom">'+courseKanji+stHtml+'</span>'
       + '</td>';
}

function renderSeriesNums(results){
  if(!results||!results.length) return'';
  return results.map(function(r){ return renderSeriesCell(r); }).join('');
}

// PF-6: partsHtml は未使用（旧 race detail の名残）→ 削除

// ===============================================
// HELPER: Motor evaluation A-E
// ===============================================
function motorEvalGrade(r){
  if(r>=50)return{grade:'A',label:'超抜',cls:'motor-a'};
  if(r>=43)return{grade:'B',label:'中堅上位',cls:'motor-b'};
  if(r>=36)return{grade:'B',label:'中堅上位',cls:'motor-b'};
  if(r>=28)return{grade:'C',label:'中堅',cls:'motor-c'};
  if(r>=20)return{grade:'D',label:'中堅下位',cls:'motor-d'};
  return{grade:'E',label:'ワースト',cls:'motor-e'};
}

// ===============================================
// HELPER: Get family name (max 3 chars)
// ===============================================
function familyName(n){return (n||'').split(/[\s\u3000]/)[0].slice(0,3)}

// ===============================================
// HELPER: Racer badges (form, class, F count)
// ===============================================
function racerBadges(boat,form,divergence){
  var badges=[];
  var fc=boat.racer_flying_count||0;
  // F14: A1勝負 / A2勝負 バッジは撤去（ユーザー要望: 意味が分かりにくい）
  if(form){
    if(form.label==='好調'||form.label==='絶好調') badges.push('<span class="racer-badge badge-hot">好調</span>');
    if(form.label==='不調'||form.label==='絶不調') badges.push('<span class="racer-badge badge-cold">不調</span>');
    if(form.trend>0.5) badges.push('<span class="racer-badge badge-rising">上昇</span>');
  }
  if(fc>=1) badges.push('<span class="racer-badge badge-f1">F'+fc+'</span>');
  // X1: 妙味 / 危険バッジ（AI vs 市場確率の乖離）
  if(divergence){
    if(divergence.delta >= 0.08) badges.push('<span class="racer-badge" style="background:#E8F5E9;color:#2E7D32;border:1px solid #2E7D32">🎯妙味+'+(divergence.delta*100).toFixed(0)+'pt</span>');
    else if(divergence.delta >= 0.04) badges.push('<span class="racer-badge" style="background:#E8F5E9;color:#2E7D32">🎯妙味</span>');
    else if(divergence.delta <= -0.08) badges.push('<span class="racer-badge" style="background:#FFEBEE;color:#C62828;border:1px solid #C62828">⚠過大評価</span>');
    if(divergence.ev != null && divergence.ev >= 1.20) badges.push('<span class="racer-badge" style="background:#FFF3E0;color:#E65100">EV'+divergence.ev.toFixed(2)+'</span>');
  }
  return badges.join('');
}

// ===============================================
// PAGE CONTROL (REWRITTEN)
// ===============================================

/* BUILD:REPORTING_PAGE_ROUTER:START */
"use strict";
(() => {
  // ../src/reporting/page_router.js
  var _chunkStates = {
    stats: { loaded: false, promise: null },
    detail: { loaded: false, promise: null },
    racer: { loaded: false, promise: null }
  };
  function _loadChunk(stateKey, filename) {
    var st = _chunkStates[stateKey];
    if (!st) {
      return Promise.reject(new Error("unknown chunk: " + stateKey));
    }
    if (st.loaded) return Promise.resolve();
    if (st.promise) return st.promise;
    st.promise = new Promise(function(resolve, reject) {
      var ver = "";
      try {
        var existing = document.querySelector('script[src*="app-rest.min.js"]');
        if (existing && existing.src) {
          var m = existing.src.match(/\?v=([\w]+)/);
          if (m) ver = "?v=" + m[1];
        }
      } catch (_) {
      }
      var s = document.createElement("script");
      s.src = "assets/" + filename + ver;
      s.defer = true;
      s.onload = function() {
        st.loaded = true;
        resolve();
      };
      s.onerror = function(e) {
        st.promise = null;
        reject(new Error("Failed to load " + filename + ": " + (e && e.message ? e.message : "unknown")));
      };
      document.head.appendChild(s);
    });
    return st.promise;
  }
  function _ensureStatsChunk() {
    return _loadChunk("stats", "app-rest-stats.min.js");
  }
  function _ensureRaceDetailChunk() {
    return _loadChunk("detail", "app-rest-detail.min.js");
  }
  function _ensureRacerChunk() {
    return Promise.all([_ensureRaceDetailChunk(), _loadChunk("racer", "app-rest-racer.min.js")]);
  }
  function _openStatsChunkPage(...renderNames) {
    _ensureStatsChunk().then(
      function() {
        renderNames.forEach(function(n) {
          var f = (
            /** @type {any} */
            globalThis[n]
          );
          if (typeof f === "function") f();
        });
      },
      function(err) {
        try {
          if (typeof reportError === "function") reportError({ type: "chunk-load", msg: String(err) });
        } catch (_) {
        }
      }
    );
  }
  function showPage(page) {
    document.querySelectorAll(".page").forEach(function(p) {
      p.classList.remove("active");
    });
    document.querySelectorAll(".nav-btn").forEach(function(b) {
      b.classList.remove("active");
      b.removeAttribute("aria-current");
    });
    if (page !== "detail") stopOddsAutoRefresh();
    function _setActive(navId) {
      var el = document.getElementById(navId);
      if (el) {
        el.classList.add("active");
        el.setAttribute("aria-current", "page");
      }
    }
    if (page === "top") {
      document.getElementById("pageTop").classList.add("active");
      _setActive("navTop");
      if (typeof _renderTopSummary === "function") _renderTopSummary();
    } else if (page === "races") {
      document.getElementById("pageRaces").classList.add("active");
      _setActive("navTop");
      _ensureRaceDetailChunk().catch(function() {
      });
    } else if (page === "detail") {
      document.getElementById("pageDetail").classList.add("active");
      _setActive("navTop");
      startOddsAutoRefresh();
    } else if (page === "stats") {
      document.getElementById("pageStats").classList.add("active");
      _setActive("navStats");
      _openStatsChunkPage("renderStats", "renderStatsChart");
    } else if (page === "daily") {
      document.getElementById("pageDaily").classList.add("active");
      _setActive("navDaily");
      _openStatsChunkPage("renderDailyStats");
    } else if (page === "backtest") {
      document.getElementById("pageBacktest").classList.add("active");
      _setActive("navBacktest");
      _ensureStatsChunk().catch(function() {
      });
    } else if (page === "settings") {
      document.getElementById("pageSettings").classList.add("active");
      _setActive("navSettings");
      loadSettings();
    } else if (page === "racer") {
      document.getElementById("pageRacer").classList.add("active");
      _setActive("navRacer");
      if (typeof _onShowRacerPage === "function") _onShowRacerPage();
    }
    window.scrollTo(0, 0);
    try {
      _persistNavState(page, currentStadium, currentRace);
    } catch (_) {
    }
  }
  globalThis.showPage = showPage;
  globalThis._ensureStatsChunk = _ensureStatsChunk;
  globalThis._ensureRaceDetailChunk = _ensureRaceDetailChunk;
  globalThis._ensureRacerChunk = _ensureRacerChunk;
})();

/* BUILD:REPORTING_PAGE_ROUTER:END */

/* BUILD:REPORTING_STADIUM_PAGES:START */
"use strict";
(() => {
  // ../src/reporting/stadium_pages.js
  function _renderTopSummary() {
    var sumDiv = document.getElementById("topSummary");
    if (!sumDiv) return;
    var acc = getAccuracy();
    var wait = !acc.total && !globalThis._histReady;
    sumDiv.innerHTML = '<div class="summary-bar"><div class="summary-item"><div class="s-num" style="color:var(--accent)">' + (wait ? "\u2026" : acc.total) + '</div><div class="s-label">\u5224\u5B9A\u6E08</div></div><div class="summary-item"><div class="s-num" style="color:var(--gold)">' + (wait ? "\u2026" : acc.trifectaHit) + '</div><div class="s-label">3\u9023\u5358\u7684\u4E2D</div></div><div class="summary-item"><div class="s-num" style="color:var(--text)">' + (wait ? "\u2026" : acc.trifectaRate + "%") + '</div><div class="s-label">\u7684\u4E2D\u7387</div></div><div class="summary-item"><div class="s-num" style="color:' + (acc.roi3 == null ? "var(--text)" : acc.roi3 >= 100 ? "var(--success)" : "var(--danger)") + '">' + (wait ? "\u2026" : acc.roi3 == null ? "-" : acc.roi3.toFixed(1) + "%") + '</div><div class="s-label">\u56DE\u53CE\u7387</div></div></div>' + // 2026-12-10: 結果の後に作った予想も数える（利用者の依頼）。その件数を内訳として出す
    (acc.backfilled > 0 ? '<div class="c-dim" style="font-size:12px;text-align:center;margin-top:2px">\u3046\u3061\u7D50\u679C\u306E\u5F8C\u306B\u4F5C\u3063\u305F\u4E88\u60F3 ' + acc.backfilled + " \u4EF6</div>" : "");
  }
  function renderStadiums() {
    document.getElementById("topLoading").style.display = "none";
    var list = document.getElementById("stadiumList");
    list.style.display = "grid";
    _renderTopSummary();
    if (typeof _renderSoonStrip === "function") _renderSoonStrip();
    var activeIds = {};
    if (programData) {
      for (var sid in programData) activeIds[sid] = true;
    }
    var html = "";
    var _nowMs = Date.now();
    function _closedMs(s) {
      var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(s || "");
      return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5]) : null;
    }
    var _rdToday = false;
    if (raceData && raceData.race_date) {
      var _rdDate = String(raceData.race_date).replace(/-/g, "");
      var _tday = typeof todayStr === "function" ? todayStr() : "";
      _rdToday = !!(_tday && _rdDate === _tday);
    }
    for (var id = 1; id <= 24; id++) {
      var sid = String(id);
      var name = STADIUMS[id];
      if (activeIds[sid] && programData[sid]) {
        var stadium = programData[sid];
        var raceNums = Object.keys(stadium).sort(function(a, b) {
          return parseInt(a) - parseInt(b);
        });
        var totalRaces = raceNums.length;
        var doneCount = 0;
        var nextRn = null;
        for (var rj = 0; rj < raceNums.length; rj++) {
          var rnc = raceNums[rj];
          var rsc = resultData && resultData[sid] && resultData[sid][rnc];
          var finC = !!(rsc && /** @type {any} */
          rsc.isFinished);
          var clMs = _closedMs(stadium[rnc] && stadium[rnc].race_closed_at);
          var doneC = finC || clMs != null && clMs <= _nowMs;
          if (doneC) doneCount++;
          else if (nextRn === null) nextRn = rnc;
        }
        var firstRace = stadium[raceNums[0]];
        var gradeNum = firstRace ? firstRace.race_grade_number || 5 : 5;
        var grade = GRADE_CLASS[gradeNum] || GRADE_CLASS[5];
        var dayInfo = "";
        if (_rdToday && raceData && raceData.racedata) {
          var rd = raceData.racedata.find(function(r) {
            return r.stadium === parseInt(sid);
          });
          if (rd && rd.day_label) dayInfo = rd.day_label;
          else if (rd && rd.day) dayInfo = rd.day + "\u65E5\u76EE";
        }
        var dayCls = "";
        var dayOff = false;
        if (typeof _stadiumDayInfo === "function") {
          var di = _stadiumDayInfo(sid, dayInfo, raceNums);
          dayInfo = di.text;
          dayCls = di.cls;
          dayOff = di.cancelled;
        }
        var nextRaceInfo;
        if (nextRn) {
          var _ncClosed = stadium[nextRn] && stadium[nextRn].race_closed_at;
          var _ncHm = _ncClosed ? (String(_ncClosed).split(" ")[1] || "").slice(0, 5) : "";
          nextRaceInfo = _ncHm ? nextRn + "R " + _ncHm : nextRn + "R";
        } else {
          nextRaceInfo = "\u767A\u58F2\u7D42\u4E86";
        }
        if (dayOff) nextRaceInfo = "\u767A\u58F2\u306A\u3057";
        html += '<div class="stadium-card active-stadium" data-sid="' + sid + '" role="button" tabindex="0" data-action="openStadium" data-arg-sid="' + sid + '"><span class="stadium-grade ' + grade.cls + '">' + grade.name + '</span><span class="stadium-name">' + name + '</span><span class="stadium-status">' + doneCount + "/" + totalRaces + 'R</span><span class="stadium-day' + (dayCls ? " " + dayCls : "") + '">' + (dayInfo || "&nbsp;") + '</span><span class="stadium-day">' + nextRaceInfo + "</span></div>";
      } else {
        var wait = typeof _stadiumWaitingCard === "function" ? _stadiumWaitingCard(sid, name) : "";
        if (wait) {
          html += wait;
          continue;
        }
        var iso = typeof _nextOpenMap === "object" && _nextOpenMap ? _nextOpenMap[sid] || "" : "";
        var dateLabel = _formatNextOpen(iso);
        var dateHtml = dateLabel ? '<span class="stadium-next-date">' + dateLabel + "</span>" : "";
        html += '<div class="stadium-card inactive-stadium"' + (iso ? ' data-next-open="' + iso + '"' : "") + '><span class="stadium-name">' + name + '</span><span class="stadium-status">\u6B21\u7BC0</span>' + dateHtml + // 2026-12-24: その場のサイトへのリンク（rest: venue_site.js）
        (typeof _venueSiteCardHtml === "function" ? _venueSiteCardHtml(sid) : "") + "</div>";
      }
    }
    list.innerHTML = html;
    if (typeof _renderFavTop === "function") _renderFavTop();
  }
  function openStadium(sid) {
    if (typeof predictRace !== "function" || typeof savePrediction !== "function") {
      try {
        reportError({ type: "info", msg: "openStadium deferred: rest not ready", sid });
      } catch (_) {
      }
      currentStadium = sid;
      var name0 = typeof STADIUMS !== "undefined" && STADIUMS[parseInt(sid)] || "\u5834" + sid;
      var t = document.getElementById("racesTitle");
      if (t) t.textContent = name0;
      var l = document.getElementById("racesList");
      if (l) l.innerHTML = '<div class="card">\u8AAD\u8FBC\u4E2D... (\u4E88\u6E2C\u30E2\u30B8\u30E5\u30FC\u30EB\u5F85\u6A5F)</div>';
      showPage("races");
      var _retry = 0;
      var _iv = setInterval(function() {
        _retry++;
        if (typeof predictRace === "function" && typeof savePrediction === "function") {
          clearInterval(_iv);
          try {
            openStadium(sid);
          } catch (e) {
            try {
              reportError({ type: "error", msg: "openStadium retry threw: " + e.message });
            } catch (_) {
            }
          }
        } else if (_retry > 30) {
          clearInterval(_iv);
          if (l)
            l.innerHTML = '<div class="card">\u4E88\u6E2C\u30E2\u30B8\u30E5\u30FC\u30EB\u306E\u8AAD\u8FBC\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002\u300C\u66F4\u65B0\u300D\u30DC\u30BF\u30F3\u3092\u62BC\u3057\u3066\u304F\u3060\u3055\u3044\u3002</div>';
        }
      }, 200);
      return;
    }
    currentStadium = sid;
    var name = STADIUMS[parseInt(sid)] || "\u5834" + sid;
    var stadium = programData[sid];
    if (!stadium) {
      document.getElementById("racesTitle").textContent = name;
      document.getElementById("racesList").innerHTML = '<div class="card">\u30C7\u30FC\u30BF\u304C\u3042\u308A\u307E\u305B\u3093</div>';
      showPage("races");
      return;
    }
    var firstRace = stadium[Object.keys(stadium)[0]];
    var gradeNum = firstRace ? firstRace.race_grade_number || 5 : 5;
    var grade = GRADE_CLASS[gradeNum] || GRADE_CLASS[5];
    document.getElementById("racesTitle").innerHTML = name + ' <span class="rh-grade ' + grade.cls + '">' + grade.name + "</span>";
    if (typeof _racesHead === "function") _racesHead(sid);
    var raceNums = Object.keys(stadium).sort(function(a, b2) {
      return parseInt(a) - parseInt(b2);
    });
    var _hctx = { h: typeof safeParse === "function" ? safeParse("boatrace_history", []) : [], d: todayStr() };
    var _sidNum = parseInt(sid);
    var html = '<table class="race-table">';
    html += "<thead><tr>";
    html += '<th class="race-col">R</th>';
    for (var b = 1; b <= 6; b++) {
      html += '<th class="boat-col boat-header-' + b + '">' + b + "</th>";
    }
    html += "</tr></thead><tbody>";
    raceNums.forEach(function(rn) {
      var race = stadium[rn];
      var pred = predictRace(sid, parseInt(rn));
      var progPred = predictRaceProgram(sid, parseInt(rn));
      var hasResult = resultData && resultData[sid] && resultData[sid][rn] && resultData[sid][rn].isFinished;
      if (pred) savePrediction(todayStr(), sid, rn, pred, hasResult ? resultData[sid][rn] : null);
      var _lockedPred = false;
      if (hasResult && typeof _findLockedPred === "function") {
        var _lk = _findLockedPred(sid, rn, pred);
        if (_lk) {
          pred = _lk;
          _lockedPred = true;
        }
      }
      var pvData = previewData && previewData[sid] && previewData[sid][rn] ? previewData[sid][rn] : null;
      var hasRealPv = false;
      if (pvData && pvData.boats) {
        for (var pk in pvData.boats) {
          if (pvData.boats[pk] && (pvData.boats[pk].racer_exhibition_time || 0) > 0) {
            hasRealPv = true;
            break;
          }
        }
      }
      var dispPred = (hasRealPv || _lockedPred) && pred ? pred : null;
      var typeSource = dispPred || progPred;
      var typeIcon = typeSource ? typeSource.raceType === "honmei" ? "\u26A1" : typeSource.raceType === "ana" ? "\u{1F525}" : "\u{1F4CA}" : "";
      var typeCls = dispPred ? dispPred.typeCls : progPred ? "type-" + (progPred.raceType || "middle") : "";
      var riserStr = "";
      if (dispPred && progPred) {
        var diff = comparePredictions(progPred, dispPred);
        if (diff && diff.biggestRiser)
          riserStr = ' <span style="color:#43A047;font-size:11px">\u2191' + diff.biggestRiser.boat + "</span>";
      }
      html += '<tr data-action="openRace" data-arg-sid="' + sid + '" data-arg-rn="' + rn + '">';
      var closedAt = race.race_closed_at || "";
      var closedTime = closedAt ? closedAt.split(" ")[1] || "" : "";
      if (closedTime) closedTime = closedTime.slice(0, 5);
      var stageLabel = hasRealPv ? '<span style="font-size:8px;color:#E65100">\u76F4\u524D</span>' : '<span style="font-size:8px;color:#1A237E">\u756A\u7D44</span>';
      var kindHtml = typeof _raceNameCellHtml === "function" ? _raceNameCellHtml(race) : "";
      html += '<td class="race-num-cell">' + rn + '<br><span style="font-size:11px;color:var(--text-dim);font-weight:400">' + closedTime + '</span><span class="race-type-icon"><span class="type-badge ' + typeCls + '">' + typeIcon + "</span></span>" + (kindHtml || "<br>") + stageLabel + riserStr + "</td>";
      if (race.boats && Array.isArray(race.boats)) {
        var boatMap = {};
        race.boats.forEach(function(bt2) {
          if (bt2 && bt2.racer_boat_number) boatMap[bt2.racer_boat_number] = bt2;
        });
        var activePredMarks = dispPred ? dispPred.marks : progPred ? progPred.marks : null;
        var absentBoats = progPred && progPred.absent || [];
        for (var bn = 1; bn <= 6; bn++) {
          var bt = boatMap[bn];
          if (!bt) {
            html += "<td>-</td>";
            continue;
          }
          var racerName = escText(bt.racer_name || "");
          if (absentBoats.indexOf(bn) >= 0) {
            html += '<td class="racer-cell absent"><s>' + racerName + "</s><br>\u6B20\u5834</td>";
            continue;
          }
          var isTop = activePredMarks && activePredMarks[0] && activePredMarks[0].boat === bn;
          var nameClass = isTop ? "name-bold" : "";
          var markStr = isTop ? "\u25CE " : "";
          html += '<td class="racer-cell"><span class="' + nameClass + '">' + markStr + escText(racerName) + "</span></td>";
        }
      } else {
        for (var x = 0; x < 6; x++) html += "<td>-</td>";
      }
      html += "</tr>";
      if (hasResult && pred) {
        var res = resultData[sid][rn];
        var _rawResults = res && Array.isArray(res.results) ? res.results : [];
        var places = _rawResults.filter(function(x2) {
          return x2 && Number.isFinite(x2.place) && x2.place >= 1 && x2.place <= 6 && x2.racer_boat_number;
        }).sort(function(a, b2) {
          return a.place - b2.place;
        }).slice(0, 3);
        if (places.length < 3 && !(typeof _resultReady === "function" && _resultReady(res))) return;
        var _j = typeof _listResultJudge === "function" ? _listResultJudge(_hctx, _sidNum, rn, res) : null;
        var hit = _j ? _j.hit : null;
        html += '<tr data-action="openRace" data-arg-sid="' + sid + '" data-arg-rn="' + rn + '"' + (hit == null ? "" : ' style="background:' + (hit ? "#E8F5E9" : "#FFEBEE") + '"') + ">";
        html += '<td class="race-result-cell' + (hit == null ? "" : hit ? " hit" : " miss") + '">' + (hit == null ? "\u78BA\u5B9A" : hit ? "\u7684\u4E2D" : "\xD7") + "</td>";
        for (var bn2 = 1; bn2 <= 6; bn2++) {
          var placeNum = null;
          places.forEach(function(p) {
            if (p && p.racer_boat_number === bn2) placeNum = p.place;
          });
          html += '<td class="race-result-cell">' + (placeNum ? placeNum + "\u7740" : "") + "</td>";
        }
        html += "</tr>";
      }
    });
    html += "</tbody></table>";
    if (typeof _applyRacesView === "function") {
      _applyRacesView(sid, html);
    } else {
      document.getElementById("racesList").innerHTML = html;
    }
    document.getElementById("raceSummary").innerHTML = "";
    _prefetchLiveOddsForUpcoming(sid);
    showPage("races");
  }
  function _prefetchLiveOddsForUpcoming(sid) {
    try {
      if (typeof _kickOffLiveOddsRefresh !== "function") return;
      var races = typeof programData !== "undefined" && programData ? programData[sid] : null;
      if (!races) return;
      var jst = new Date(Date.now() + 9 * 36e5);
      var nowMin = jst.getUTCHours() * 60 + jst.getUTCMinutes();
      var candidates = [];
      for (var rn in races) {
        var race = races[rn];
        if (!race || !race.race_closed_at) continue;
        var rs = typeof resultData !== "undefined" && resultData && resultData[sid] && resultData[sid][rn];
        if (rs && /** @type {any} */
        rs.isFinished) continue;
        var hm = String(race.race_closed_at).split(" ")[1];
        if (!hm) continue;
        var hp = hm.split(":");
        var closeMin = parseInt(hp[0], 10) * 60 + parseInt(hp[1], 10);
        if (!Number.isFinite(closeMin)) continue;
        var delta = closeMin - nowMin;
        if (delta >= -2 && delta <= 40) candidates.push({ rn, delta });
      }
      candidates.sort(function(a, b) {
        return a.delta - b.delta;
      });
      candidates.forEach(function(c, i) {
        setTimeout(function() {
          try {
            _kickOffLiveOddsRefresh(sid, c.rn);
          } catch (_) {
          }
        }, i * 400);
      });
    } catch (_) {
    }
  }
  globalThis.renderStadiums = renderStadiums;
  globalThis._renderTopSummary = _renderTopSummary;
  globalThis.openStadium = openStadium;
  globalThis._prefetchLiveOddsForUpcoming = _prefetchLiveOddsForUpcoming;
})();

/* BUILD:REPORTING_STADIUM_PAGES:END */

/* BUILD:REPORTING_SOON_STRIP:START */
"use strict";
(() => {
  // ../src/reporting/soon_strip.js
  var SOON_STRIP_MAX = 5;
  var SOON_STRIP_WINDOW_MIN = 120;
  function _soonClosedMs(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(s || "");
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5]) : null;
  }
  function _soonRaces(now) {
    var t = now || Date.now();
    var out = [];
    if (typeof programData === "undefined" || !programData) return out;
    for (var sid in programData) {
      var st = programData[sid];
      for (var rno in st) {
        var r = st[rno];
        var ms = _soonClosedMs(r && r.race_closed_at);
        if (ms == null) continue;
        var mins = Math.floor((ms - t) / 6e4);
        if (mins < 0 || mins > SOON_STRIP_WINDOW_MIN) continue;
        var res = typeof resultData !== "undefined" && resultData && resultData[sid] && resultData[sid][rno];
        if (res && res.isFinished) continue;
        var rc = globalThis._raceCancelled;
        if (typeof rc === "function" && rc(sid, rno)) continue;
        out.push({ sid: parseInt(sid, 10), rno: parseInt(rno, 10), mins, closedMs: ms });
      }
    }
    out.sort(function(a, b) {
      return a.closedMs - b.closedMs || a.sid - b.sid;
    });
    return out.slice(0, SOON_STRIP_MAX);
  }
  function _soonTopMark(sid, rno) {
    try {
      var p = typeof predictRace === "function" ? predictRace(sid, rno) : null;
      return p && p.marks && p.marks[0] ? p.marks[0].boat : null;
    } catch (_) {
      return null;
    }
  }
  function _renderSoonStrip(now) {
    var el = typeof document !== "undefined" && document.getElementById("soonStrip");
    if (!el) return;
    var list = _soonRaces(now);
    if (!list.length) {
      el.innerHTML = "";
      el.style.minHeight = "";
      return;
    }
    var html = '<div class="soon-strip" role="region" aria-label="\u307E\u3082\u306A\u304F\u7DE0\u5207"><div class="soon-title">\u23F1 \u307E\u3082\u306A\u304F\u7DE0\u5207</div>';
    list.forEach(function(r) {
      var name = typeof STADIUMS !== "undefined" && STADIUMS[r.sid] || "\u5834" + r.sid;
      var mark = _soonTopMark(r.sid, r.rno);
      var urgent = r.mins <= 5;
      var favIn = globalThis._favInRace;
      var fav = typeof favIn === "function" && favIn(r.sid, r.rno);
      var kindTag = globalThis._raceKindTagHtml;
      var race = programData[r.sid] && programData[r.sid][r.rno];
      html += '<div class="soon-row" role="button" tabindex="0" data-action="openRace" data-arg-sid="' + r.sid + '" data-arg-rn="' + r.rno + '"><span class="soon-name">' + escText(name) + " " + r.rno + "R" + (typeof kindTag === "function" ? kindTag(race) : "") + (fav ? ' <span class="fav-mark" title="\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u304C\u51FA\u8D70">\u2605</span>' : "") + '</span><span class="soon-mins' + (urgent ? " soon-urgent" : "") + '">\u3042\u3068 ' + r.mins + ' \u5206</span><span class="soon-mark">' + (mark ? "\u25CE" + mark : "") + "</span></div>";
    });
    html += "</div>";
    el.innerHTML = html;
  }
  if (typeof setInterval === "function" && typeof document !== "undefined") {
    setInterval(function() {
      try {
        var top = document.getElementById("pageTop");
        if (top && top.classList && top.classList.contains("active") && !document.hidden) _renderSoonStrip();
      } catch (_) {
      }
    }, 3e4);
  }
  globalThis._renderSoonStrip = _renderSoonStrip;
  try {
    if (typeof programData !== "undefined" && programData) _renderSoonStrip();
  } catch (_) {
  }
  globalThis._soonRaces = _soonRaces;
})();

/* BUILD:REPORTING_SOON_STRIP:END */
/* BUILD:REPORTING_SITE_LINKS:START */
"use strict";
(() => {
  // ../src/reporting/venue_site.js
  var VENUE_SITES = [
    "https://www.kiryu-kyotei.com/",
    // 1 桐生
    "https://www.boatrace-toda.jp/",
    "https://www.boatrace-edogawa.com/",
    "https://www.heiwajima.gr.jp/",
    "https://www.boatrace-tamagawa.com/",
    // 5 多摩川
    "https://www.boatrace-hamanako.jp/",
    "https://www.gamagori-kyotei.com/",
    "https://www.boatrace-tokoname.jp/",
    "https://www.boatrace-tsu.com/",
    "https://www.boatrace-mikuni.jp/",
    // 10 三国
    "https://www.boatrace-biwako.jp/",
    "https://www.boatrace-suminoe.jp/",
    "https://www.boatrace-amagasaki.jp/",
    "https://www.n14.jp/",
    // 14 鳴門
    "https://www.marugameboat.jp/",
    // 15 丸亀
    "https://www.kojimaboat.jp/",
    "https://www.boatrace-miyajima.com/",
    "https://www.boatrace-tokuyama.jp/",
    "https://www.boatrace-shimonoseki.jp/",
    "https://www.wmb.jp/",
    // 20 若松
    "https://www.boatrace-ashiya.com/",
    "https://www.boatrace-fukuoka.com/",
    "https://www.boatrace-karatsu.jp/",
    "https://omurakyotei.jp/"
    // 24 大村
  ];
  function _venueSiteUrl(sid) {
    return VENUE_SITES[Number(sid) - 1] || "";
  }
  function _venueSiteLink(sid, cls, label) {
    var url = _venueSiteUrl(sid);
    if (!url) return "";
    return '<a class="' + cls + '" href="' + url + '" target="_blank" rel="noopener noreferrer" aria-label="' + STADIUMS[Number(sid)] + '\u306E\u30B5\u30A4\u30C8\u3092\u958B\u304F">' + label + " \u2197</a>";
  }
  function _venueSiteHeadHtml(sid) {
    return _venueSiteLink(sid, "rh-site", "\u5834\u306E\u30B5\u30A4\u30C8");
  }
  function _venueSiteCardHtml(sid) {
    return _venueSiteLink(sid, "stadium-site", "\u30B5\u30A4\u30C8");
  }
  globalThis._venueSiteUrl = _venueSiteUrl;
  globalThis._venueSiteHeadHtml = _venueSiteHeadHtml;
  globalThis._venueSiteCardHtml = _venueSiteCardHtml;
})();

/* BUILD:REPORTING_SITE_LINKS:END */
/* BUILD:REPORTING_STADIUM_DAY:START */
"use strict";
(() => {
  // ../src/reporting/stadium_day.js
  function _stadiumDayInfo(sid, rdDay, races) {
    var key = String(sid);
    var today = typeof todayStr === "function" ? todayStr() : "";
    var text = "";
    var D = globalThis._dayLabels;
    var e = D && D.date === today && D.stadiums ? D.stadiums[key] : null;
    if (e && e.label) text = e.label;
    else if (rdDay) text = rdDay;
    else {
      var S = globalThis._seriesData;
      var s = S && S.stadiums ? S.stadiums[key] : null;
      if (s && s.day && !s.final && typeof jstYmd === "function" && S.date === jstYmd(-1)) {
        var n = s.held === false ? s.day : s.day + 1;
        text = n === 1 ? "\u521D\u65E5" : n + "\u65E5\u76EE";
      }
    }
    var res = typeof resultData !== "undefined" && resultData ? resultData[key] : null;
    var rns = races || [];
    var cancelled = [];
    var finished = 0;
    for (var i = 0; i < rns.length; i++) {
      var r = res && res[rns[i]];
      if (r && r.isCancelled) cancelled.push(parseInt(rns[i], 10));
      else if (r && r.isFinished) finished++;
    }
    var firstRn = rns.length ? Math.min.apply(null, rns.map(Number)) : null;
    var dayCancelled = !!(e && e.cancelled) || rns.length > 0 && cancelled.length === rns.length || finished === 0 && cancelled.indexOf(firstRn) >= 0;
    if (dayCancelled) text = e && e.cancelled && e.label ? e.label : "\u4E2D\u6B62";
    else if (cancelled.length) text = Math.min.apply(null, cancelled) + "R\u4EE5\u964D\u4E2D\u6B62";
    var cls = "";
    if (dayCancelled || cancelled.length) cls = "day-cancel";
    else if (e && e.final || /最終/.test(text)) cls = "day-final";
    return { text, cls, cancelled: dayCancelled, finished };
  }
  function _raceCancelled(sid, rno) {
    var res = typeof resultData !== "undefined" && resultData && resultData[String(sid)];
    var r = res && res[String(rno)];
    if (r && r.isCancelled) return true;
    if (r && r.isFinished) return false;
    var st = typeof programData !== "undefined" && programData ? programData[String(sid)] : null;
    if (!st) return false;
    var rns = Object.keys(st).sort(function(a, b) {
      return parseInt(a) - parseInt(b);
    });
    return _stadiumDayInfo(sid, "", rns).cancelled;
  }
  function _stadiumWaitingCard(sid, name) {
    var today = typeof todayStr === "function" ? todayStr() : "";
    if (!/^\d{8}$/.test(today)) return "";
    var key = String(sid);
    var known = false;
    var label = "";
    var D = globalThis._dayLabels;
    var e = D && D.stadiums ? D.stadiums[key] : null;
    if (e && D.date === today) {
      known = true;
      label = e.label || "";
    } else if (e && Array.isArray(e.tabs)) {
      for (var i = 0; i < e.tabs.length; i++) {
        var tab = e.tabs[i];
        if (tab && tab.date === today) {
          known = true;
          label = tab.label || "";
        }
      }
    }
    if (!known) {
      var any = typeof programData !== "undefined" && !!programData && Object.keys(programData).length > 0;
      var M = typeof _nextOpenMap === "object" && _nextOpenMap ? _nextOpenMap : null;
      var iso = today.slice(0, 4) + "-" + today.slice(4, 6) + "-" + today.slice(6, 8);
      known = !any && !!M && M[key] === iso;
    }
    if (!known) return "";
    label = String(label);
    var off = /中止|順延/.test(label);
    return '<div class="stadium-card inactive-stadium" data-waiting="1"><span class="stadium-name">' + name + '</span><span class="stadium-status">' + (off ? "\u672C\u65E5 " + escText(label) : "\u672C\u65E5\u958B\u50AC") + '</span><span class="stadium-next-date">' + (off ? "&nbsp;" : "\u756A\u7D44\u8868\u5F85\u3061") + "</span>" + (typeof globalThis._venueSiteCardHtml === "function" ? globalThis._venueSiteCardHtml(sid) : "") + "</div>";
  }
  globalThis._stadiumDayInfo = _stadiumDayInfo;
  globalThis._raceCancelled = _raceCancelled;
  globalThis._stadiumWaitingCard = _stadiumWaitingCard;
  try {
    if (typeof programData !== "undefined" && programData && typeof renderStadiums === "function") renderStadiums();
  } catch (_) {
  }
})();

/* BUILD:REPORTING_STADIUM_DAY:END */
/* BUILD:REPORTING_RACE_NAME:START */
"use strict";
(() => {
  // ../src/reporting/race_name.js
  var RACE_NAME_MAX = 12;
  var RACE_TITLE_MAX = 40;
  var RACE_STD_DISTANCE = 1800;
  function _raceText(v, max) {
    if (typeof v !== "string") return "";
    var s = typeof v.normalize === "function" ? v.normalize("NFKC") : v;
    s = s.replace(/\s+/g, " ").trim();
    return s.length > max ? s.slice(0, max) + "\u2026" : s;
  }
  function _raceNameOf(race) {
    return _raceText(race && race.race_subtitle, RACE_NAME_MAX);
  }
  function _raceTitleOf(race) {
    return _raceText(race && race.race_title, RACE_TITLE_MAX);
  }
  function _raceKind(name) {
    var s = String(name || "");
    if (s.indexOf("\u6E96\u512A") >= 0) return s.indexOf("\u9032\u51FA") >= 0 ? "" : "semi";
    if (s.indexOf("\u512A\u52DD\u6226") >= 0) return "final";
    return "";
  }
  function _raceNameCellHtml(race) {
    var n = _raceNameOf(race);
    if (!n) return "";
    var k = _raceKind(n);
    return '<span class="race-kind' + (k ? " rk-" + k : "") + '">' + escText(n) + "</span>";
  }
  function _raceKindTagHtml(race) {
    var n = _raceNameOf(race);
    var k = _raceKind(n);
    return k ? ' <span class="rk-chip rk-' + k + '">' + escText(n) + "</span>" : "";
  }
  function _raceOf(sid, rn) {
    var st = typeof programData !== "undefined" && programData ? programData[String(sid)] : null;
    return st ? st[String(rn)] || null : null;
  }
  function _raceDayInfo(sid) {
    var st = typeof programData !== "undefined" && programData ? programData[String(sid)] : null;
    var rd = "";
    try {
      if (typeof raceData !== "undefined" && raceData && raceData.race_date && Array.isArray(raceData.racedata)) {
        var today = typeof todayStr === "function" ? todayStr() : "";
        if (today && String(raceData.race_date).replace(/-/g, "") === today) {
          for (var i = 0; i < raceData.racedata.length; i++) {
            var r = raceData.racedata[i];
            if (r && r.stadium === parseInt(sid, 10)) {
              rd = r.day_label || (r.day ? r.day + "\u65E5\u76EE" : "");
              break;
            }
          }
        }
      }
    } catch (_) {
    }
    var fn = globalThis._stadiumDayInfo;
    if (typeof fn !== "function") return { text: rd, cls: "" };
    var d = fn(sid, rd, st ? Object.keys(st) : []);
    return { text: d.text || "", cls: d.cls || "" };
  }
  function _raceGradeHtml(race) {
    var g = typeof GRADE_CLASS !== "undefined" && GRADE_CLASS ? GRADE_CLASS[race && race.race_grade_number || 5] : null;
    if (!g) return "";
    return '<span class="rh-grade ' + g.cls + '">' + escText(g.name) + "</span>";
  }
  function _raceDayHtml(sid) {
    var d = _raceDayInfo(sid);
    return d.text ? '<span class="rh-day' + (d.cls ? " " + d.cls : "") + '">' + escText(d.text) + "</span>" : "";
  }
  var _rhTraitsWait = false;
  function _racesHeadTraits(sid) {
    var fn = globalThis._venueTraitsHtml;
    if (typeof fn === "function") return fn(sid);
    if (!_rhTraitsWait && typeof _ensureRaceDetailChunk === "function") {
      _rhTraitsWait = true;
      _ensureRaceDetailChunk().then(
        function() {
          _rhTraitsWait = false;
          var refresh = globalThis._vtRefresh;
          if (typeof refresh === "function") refresh();
        },
        function() {
          _rhTraitsWait = false;
        }
      );
    }
    return "";
  }
  function _racesHeadPoints(sid) {
    var fn = globalThis._seriesPointsHtml;
    return typeof fn === "function" ? fn(sid) : "";
  }
  function _racesHead(sid) {
    if (typeof document === "undefined") return;
    var el = document.getElementById("racesTitle");
    var st = typeof programData !== "undefined" && programData ? programData[String(sid)] : null;
    if (!el || !st) return;
    var first = st[Object.keys(st)[0]];
    if (!first) return;
    var name = typeof STADIUMS !== "undefined" && STADIUMS[parseInt(sid, 10)] || "\u5834" + sid;
    var title = _raceTitleOf(first);
    el.innerHTML = escText(name) + " " + _raceGradeHtml(first) + _raceDayHtml(sid) + (typeof globalThis._venueSiteHeadHtml === "function" ? globalThis._venueSiteHeadHtml(sid) : "") + (title ? '<div class="rh-title">' + escText(title) + "</div>" : "") + _racesHeadTraits(sid) + _racesHeadPoints(sid);
  }
  function _raceInfoLineHtml(sid, rn) {
    var race = _raceOf(sid, rn);
    if (!race) return "";
    var n = _raceNameOf(race);
    var k = _raceKind(n);
    var title = _raceTitleOf(race);
    var dist = Number(race.race_distance);
    var html = "";
    if (n) html += '<span class="rk-chip rk-' + (k || "plain") + '">' + escText(n) + "</span>";
    if (Number.isFinite(dist) && dist > 0 && dist !== RACE_STD_DISTANCE)
      html += '<span class="ri-dist">' + dist + "m</span>";
    if (!n && !title) return html;
    return html + _raceGradeHtml(race) + _raceDayHtml(sid) + (title ? '<span class="ri-title">' + escText(title) + "</span>" : "");
  }
  function _renderRaceInfoLine(sid, rn) {
    if (typeof document === "undefined") return;
    var el = document.getElementById("detailRaceInfo");
    if (el) el.innerHTML = _raceInfoLineHtml(sid, rn);
  }
  globalThis._raceNameOf = _raceNameOf;
  globalThis._raceKind = _raceKind;
  globalThis._raceNameCellHtml = _raceNameCellHtml;
  globalThis._raceKindTagHtml = _raceKindTagHtml;
  globalThis._racesHead = _racesHead;
  globalThis._raceInfoLineHtml = _raceInfoLineHtml;
  globalThis._renderRaceInfoLine = _renderRaceInfoLine;
})();

/* BUILD:REPORTING_RACE_NAME:END */
/* BUILD:REPORTING_STADIUM_RESULTS:START */
"use strict";
(() => {
  // ../src/reporting/stadium_results.js
  function _getRacesView() {
    return globalThis._racesView === "results" ? "results" : "predict";
  }
  function _syncRacesViewToggle() {
    var v = _getRacesView();
    var btns = document.querySelectorAll("#racesViewToggle .races-view-btn");
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute("data-races-view") === v;
      btns[i].classList.toggle("active", on);
      btns[i].setAttribute("aria-selected", on ? "true" : "false");
    }
  }
  function _setRacesView(view) {
    globalThis._racesView = view === "results" ? "results" : "predict";
    _syncRacesViewToggle();
    if (typeof currentStadium !== "undefined" && currentStadium != null && typeof openStadium === "function") {
      openStadium(currentStadium);
    }
  }
  function _rlBadge(num) {
    return '<span class="rl-badge" style="background:' + BOAT_COLORS[num] + ";color:" + BOAT_TEXT[num] + ";border:1px solid " + (num === 1 ? "#ccc" : "transparent") + '">' + num + "</span>";
  }
  function _rlCompactName(name) {
    if (!name) return "";
    var parts = String(name).split(/[　\s]+/).filter(Boolean);
    if (parts.length <= 1) return parts[0] || "";
    return parts[0] + " " + parts[parts.length - 1];
  }
  function _renderStadiumResultsHtml(sid) {
    var prog = typeof programData !== "undefined" && programData ? programData[sid] : null;
    var resAll = typeof resultData !== "undefined" && resultData ? resultData[sid] : null;
    var rnSet = {};
    if (prog) for (var k in prog) rnSet[k] = 1;
    if (resAll) for (var k2 in resAll) rnSet[k2] = 1;
    var rns = Object.keys(rnSet).sort(function(a, b) {
      return parseInt(a) - parseInt(b);
    });
    if (rns.length === 0) return '<div class="card">\u7D50\u679C\u30C7\u30FC\u30BF\u304C\u3042\u308A\u307E\u305B\u3093</div>';
    var jstNow = new Date(Date.now() + 9 * 36e5);
    var nowMin = jstNow.getUTCHours() * 60 + jstNow.getUTCMinutes();
    var finishedCount = 0;
    var rows = "";
    rns.forEach(function(rn) {
      var race = prog ? prog[rn] : null;
      var res = resAll ? resAll[rn] : null;
      var finished = !!(res && res.isFinished);
      var closedAt = race && race.race_closed_at ? String(race.race_closed_at) : "";
      var closedTime = closedAt ? (closedAt.split(" ")[1] || "").slice(0, 5) : "";
      rows += '<div class="result-row" data-action="openRace" data-arg-sid="' + sid + '" data-arg-rn="' + rn + '" role="button" tabindex="0">';
      var kindFn = globalThis._raceNameCellHtml;
      rows += '<div class="rl-head"><span class="rl-rn">' + rn + 'R</span><span class="rl-time">' + closedTime + "</span>" + (typeof kindFn === "function" ? kindFn(race) : "") + "</div>";
      if (finished) {
        finishedCount++;
        var places = (Array.isArray(res.results) ? res.results : []).filter(function(p) {
          return p && Number.isFinite(p.place) && p.racer_boat_number;
        }).sort(function(a, b) {
          return a.place - b.place;
        }).slice(0, 3);
        var fin = '<div class="rl-fin">';
        places.forEach(function(p, i) {
          if (i > 0) fin += '<span class="rl-sep">-</span>';
          fin += '<span class="rl-boat">' + _rlBadge(p.racer_boat_number) + '<span class="rl-name">' + escText(_rlCompactName(p.racer_name)) + "</span></span>";
        });
        fin += "</div>";
        rows += fin;
        var payout = null;
        if (res.refund && Array.isArray(res.refund.trifecta) && res.refund.trifecta[0]) {
          var tri = res.refund.trifecta[0];
          payout = tri.amount != null ? tri.amount : tri.payout;
        }
        rows += '<div class="rl-pay">' + (payout != null ? "\xA5" + Number(payout).toLocaleString() : "\u2014") + "</div>";
        var tech = res.technique_number ? TECHNIQUE[res.technique_number] || "" : "";
        rows += '<div class="rl-tech">' + escText(tech) + "</div>";
      } else {
        var onSale = false;
        if (closedTime) {
          var hp = closedTime.split(":");
          var cm = parseInt(hp[0], 10) * 60 + parseInt(hp[1], 10);
          onSale = Number.isFinite(cm) && cm > nowMin;
        }
        rows += '<div class="rl-fin rl-pending">' + (onSale ? "\u767A\u58F2\u4E2D" : "\u7DE0\u5207\u5F8C") + "</div>";
        rows += '<div class="rl-pay"></div>';
        rows += '<div class="rl-tech rl-unconf">\u672A\u78BA\u5B9A</div>';
      }
      rows += "</div>";
    });
    return '<div class="rl-summary">\u78BA\u5B9A ' + finishedCount + " / " + rns.length + ' R</div><div class="result-list">' + rows + "</div>";
  }
  function _applyRacesView(sid, predictHtml) {
    _syncRacesViewToggle();
    var el = document.getElementById("racesList");
    if (!el) return;
    el.innerHTML = _getRacesView() === "results" ? _renderStadiumResultsHtml(sid) : predictHtml;
    var markFav = globalThis._markFavRaceList;
    if (typeof markFav === "function") markFav(sid);
  }
  globalThis._applyRacesView = _applyRacesView;
  globalThis._getRacesView = _getRacesView;
  globalThis._setRacesView = _setRacesView;
  globalThis._syncRacesViewToggle = _syncRacesViewToggle;
  globalThis._renderStadiumResultsHtml = _renderStadiumResultsHtml;
})();

/* BUILD:REPORTING_STADIUM_RESULTS:END */

/* BUILD:REPORTING_RACER_FAV:START */
"use strict";
(() => {
  // ../src/reporting/racer_fav.js
  var FAV_RACER_KEY = "boatrace_fav_racers";
  var FAV_RACER_MAX = 100;
  var FAV_STRIP_MAX = 12;
  var FAV_STRIP_MARK_MAX = 6;
  var FAV_SOON_MIN = 60;
  function _favRacers() {
    var raw = typeof safeParse === "function" ? safeParse(FAV_RACER_KEY, []) : [];
    if (!Array.isArray(raw)) return [];
    var seen = {};
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var e = raw[i];
      var id = e && e.id != null ? String(e.id) : "";
      if (!/^\d{1,6}$/.test(id) || seen[id]) continue;
      seen[id] = 1;
      out.push({ id, name: typeof e.name === "string" ? e.name : "", ts: Number(e.ts) || 0 });
    }
    return out;
  }
  function _favIdSet() {
    var set = {};
    _favRacers().forEach(function(e) {
      set[e.id] = 1;
    });
    return set;
  }
  function _isFavRacer(id) {
    return !!_favIdSet()[String(id)];
  }
  function _toggleFavRacer(id, name) {
    id = String(id == null ? "" : id);
    if (!/^\d{1,6}$/.test(id)) return false;
    var arr = _favRacers();
    var idx = -1;
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) idx = i;
    var on;
    if (idx >= 0) {
      arr.splice(idx, 1);
      on = false;
    } else {
      if (arr.length >= FAV_RACER_MAX) {
        try {
          alert("\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u306F " + FAV_RACER_MAX + " \u4EBA\u307E\u3067\u3067\u3059\u3002\u4E0D\u8981\u306A\u9078\u624B\u3092\u5916\u3057\u3066\u304B\u3089\u767B\u9332\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
        } catch (_) {
        }
        return false;
      }
      arr.push({ id, name: _racerDispName(name), ts: Date.now() });
      on = true;
    }
    if (typeof safeSet === "function") safeSet(FAV_RACER_KEY, arr);
    _syncFavUi(id, on);
    if (typeof globalThis._pushSyncSoon === "function") globalThis._pushSyncSoon();
    return on;
  }
  function _racerDispName(n) {
    var s = String(n == null ? "" : n);
    if (s.length === 8 && s.indexOf("\u3000") >= 0) {
      var fam = s.slice(0, 4).replace(/[\s　]/g, "");
      var giv = s.slice(4).replace(/[\s　]/g, "");
      return giv ? fam + " " + giv : fam;
    }
    return s.replace(/[\s　]+/g, " ").trim();
  }
  function _favClosedMs(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(s || "");
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5]) : null;
  }
  function _racerTodayIndex() {
    var idx = {};
    if (typeof programData === "undefined" || !programData) return idx;
    for (var sid in programData) {
      var st = programData[sid];
      for (var rno in st) {
        var race = st[rno];
        if (!race || !Array.isArray(race.boats)) continue;
        var ms = _favClosedMs(race.race_closed_at);
        var hm = race.race_closed_at ? (String(race.race_closed_at).split(" ")[1] || "").slice(0, 5) : "";
        for (var i = 0; i < race.boats.length; i++) {
          var b = race.boats[i];
          if (!b || !b.racer_number || !b.racer_boat_number) continue;
          var id = String(b.racer_number);
          (idx[id] || (idx[id] = [])).push({
            id,
            sid: parseInt(sid, 10),
            rno: parseInt(rno, 10),
            boat: b.racer_boat_number,
            closedMs: ms,
            hm,
            name: b.racer_name || "",
            cls: b.racer_class_number || 0
          });
        }
      }
    }
    for (var k in idx)
      idx[k].sort(function(a, b2) {
        return a.rno - b2.rno;
      });
    return idx;
  }
  function _entryAbsent(e) {
    if (typeof raceAbsentBoats !== "function" || typeof programData === "undefined" || !programData) return false;
    var prog = programData[e.sid] ? programData[e.sid][e.rno] : null;
    var pv = typeof previewData !== "undefined" && previewData && previewData[e.sid] ? previewData[e.sid][e.rno] : null;
    var res = typeof resultData !== "undefined" && resultData && resultData[e.sid] ? resultData[e.sid][e.rno] : null;
    return !!raceAbsentBoats(prog, pv, res)[e.boat];
  }
  function _racerEntryStatus(e, now) {
    var t = now || Date.now();
    var res = typeof resultData !== "undefined" && resultData && resultData[e.sid] ? resultData[e.sid][e.rno] : null;
    if (res && res.isCancelled) return { kind: "cancel", text: "\u4E2D\u6B62" };
    if (_entryAbsent(e)) return { kind: "absent", text: "\u6B20\u5834" };
    if (res && res.isFinished) {
      var rr = (res.results || []).filter(function(x) {
        return x && x.racer_boat_number === e.boat;
      })[0];
      var p = rr && rr.place >= 1 && rr.place <= 6 ? rr.place : null;
      return { kind: "done", place: p, text: p ? p + "\u7740" : "\u7740\u9806\u306A\u3057" };
    }
    var rc = globalThis._raceCancelled;
    if (typeof rc === "function" && rc(e.sid, e.rno)) return { kind: "cancel", text: "\u4E2D\u6B62" };
    if (e.closedMs == null) return { kind: "open", mins: null, text: "" };
    var mins = Math.floor((e.closedMs - t) / 6e4);
    if (mins < 0) return { kind: "wait", text: "\u7D50\u679C\u5F85\u3061" };
    return { kind: "open", mins, text: mins <= FAV_SOON_MIN ? "\u3042\u3068 " + mins + " \u5206" : "" };
  }
  function _favInRace(sid, rno) {
    var race = typeof programData !== "undefined" && programData && programData[sid] ? programData[sid][rno] : null;
    if (!race || !Array.isArray(race.boats)) return false;
    var fav = _favIdSet();
    return race.boats.some(function(b) {
      return b && fav[String(b.racer_number)] && !_entryAbsent({ sid, rno, boat: b.racer_boat_number });
    });
  }
  var _favMarkMemo = {};
  function _racerAiMarkReset() {
    _favMarkMemo = {};
  }
  function _racerAiMark(sid, rno, boat) {
    var key = sid + "_" + rno;
    var marks = _favMarkMemo[key];
    if (marks === void 0) {
      marks = null;
      try {
        var p = typeof predictRace === "function" ? predictRace(sid, rno) : null;
        marks = p && Array.isArray(p.marks) ? p.marks : null;
      } catch (_) {
        marks = null;
      }
      _favMarkMemo[key] = marks;
    }
    if (!marks) return null;
    for (var i = 0; i < marks.length; i++) {
      if (marks[i] && marks[i].boat === boat) return { mark: marks[i].mark || "", prob: marks[i].prob };
    }
    return null;
  }
  var _FAV_KIND_ORDER = { open: 0, wait: 1, done: 2, cancel: 2, absent: 2 };
  function _favEntriesToday(now) {
    var idx = _racerTodayIndex();
    var rows = [];
    var racers = 0;
    _favRacers().forEach(function(f) {
      var es = idx[f.id];
      if (!es) return;
      racers++;
      es.forEach(function(e) {
        rows.push({ e, st: _racerEntryStatus(e, now) });
      });
    });
    rows.sort(function(a, b) {
      var ga = _FAV_KIND_ORDER[a.st.kind];
      var gb = _FAV_KIND_ORDER[b.st.kind];
      if (ga !== gb) return ga - gb;
      var d = (a.e.closedMs || 0) - (b.e.closedMs || 0);
      return (ga === 2 ? -d : d) || a.e.sid - b.e.sid || a.e.boat - b.e.boat;
    });
    return { rows, racers };
  }
  function _favRowHtml(r, withMark) {
    var e = r.e;
    var st = r.st;
    var name = typeof STADIUMS !== "undefined" && STADIUMS[e.sid] || "\u5834" + e.sid;
    var ai = "";
    if (withMark && st.kind === "open") {
      var mk = _racerAiMark(e.sid, e.rno, e.boat);
      if (mk && mk.mark)
        ai = ' <span class="fav-note">' + escText(mk.mark) + (typeof mk.prob === "number" ? " " + Math.round(mk.prob * 100) + "%" : "") + "</span>";
    }
    var cls = "fav-st";
    if (st.kind === "done" && st.place && st.place <= 3) cls += " res-" + st.place;
    else if (st.kind === "open" && st.mins != null && st.mins <= 5) cls += " soon-urgent";
    else if (st.kind === "cancel" || st.kind === "absent") cls += " c-danger";
    return '<div class="fav-row' + (st.kind === "open" ? "" : " done") + '" role="button" tabindex="0" data-action="openRace" data-arg-sid="' + e.sid + '" data-arg-rn="' + e.rno + '"><span class="fav-time">' + escText(e.hm) + "</span><span>" + escText(name) + " <b>" + e.rno + 'R</b></span><span class="fav-who">' + (typeof boatBadge === "function" ? boatBadge(e.boat) : e.boat) + ' <span class="fav-nm">' + escText(_racerDispName(e.name)) + "</span>" + ai + '</span><span class="' + cls + '">' + escText(st.text) + "</span></div>";
  }
  var FAV_TOMORROW_MAX = 8;
  var FAV_WD = ["\u65E5", "\u6708", "\u706B", "\u6C34", "\u6728", "\u91D1", "\u571F"];
  function _favMdw(ymd) {
    var m = /^(\d{4})(\d{2})(\d{2})$/.exec(ymd || "");
    if (!m) return "";
    var wd = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
    return parseInt(m[2], 10) + "/" + parseInt(m[3], 10) + "\uFF08" + FAV_WD[wd] + "\uFF09";
  }
  function _favEntriesTomorrow(now) {
    var rows = [];
    var racers = 0;
    if (typeof _tomorrowEntriesOf !== "function") return { rows, racers: 0 };
    _favRacers().forEach(function(f) {
      var es = _tomorrowEntriesOf(f.id, now) || [];
      if (es.length) racers++;
      es.forEach(function(e) {
        rows.push({ id: f.id, name: e.name || f.name, e });
      });
    });
    rows.sort(function(a, b) {
      return (a.e.hm || "99:99").localeCompare(b.e.hm || "99:99") || a.e.sid - b.e.sid || a.e.rno - b.e.rno || a.e.boat - b.e.boat;
    });
    return { rows, racers };
  }
  function _favTomorrowHtml(now) {
    var tm = _favEntriesTomorrow(now);
    if (!tm.rows.length) return "";
    var info = typeof _tomorrowInfo === "function" ? _tomorrowInfo(now) : null;
    var html = '<div class="fav-sub">\u660E\u65E5 ' + escText(_favMdw(info ? info.date : "")) + " " + tm.racers + " \u4EBA\u30FB" + tm.rows.length + " \u8D70" + (info && info.pending > 0 ? '<span class="fav-note">\uFF08' + info.pending + " \u5834\u306F\u51FA\u8D70\u8868\u304C\u672A\u516C\u958B\uFF09</span>" : "") + "</div>";
    tm.rows.slice(0, FAV_TOMORROW_MAX).forEach(function(r) {
      var e = r.e;
      html += '<div class="fav-row fav-tm" role="button" tabindex="0" data-action="openRacer" data-arg-id="' + escText(r.id) + '"><span class="fav-time">' + escText(e.hm) + "</span><span>" + escText(typeof STADIUMS !== "undefined" && STADIUMS[e.sid] || "\u5834" + e.sid) + " <b>" + e.rno + 'R</b></span><span class="fav-who">' + (typeof boatBadge === "function" ? boatBadge(e.boat) : e.boat) + ' <span class="fav-nm">' + escText(_racerDispName(r.name)) + '</span></span><span class="fav-st"></span></div>';
    });
    if (tm.rows.length > FAV_TOMORROW_MAX) {
      html += '<div class="fav-row fav-rest" role="button" tabindex="0" data-action="showPage" data-arg-page="racer"><span class="fav-note">\u660E\u65E5 \u307B\u304B ' + (tm.rows.length - FAV_TOMORROW_MAX) + " \u8D70\u3092\u898B\u308B \u203A</span></div>";
    }
    return html;
  }
  function _favStripHtml(now) {
    if (typeof programData === "undefined" || !programData) return null;
    var favs = _favRacers();
    var more = '<span class="fav-more" role="button" tabindex="0" data-action="showPage" data-arg-page="racer">';
    if (!favs.length) {
      return '<div class="fav-strip fav-empty" role="region" aria-label="\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u306E\u51FA\u8D70"><span><span class="fav-mark">\u2605</span> \u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u3092\u767B\u9332\u3059\u308B\u3068\u3001\u672C\u65E5\u306E\u51FA\u8D70\u304C\u3053\u3053\u306B\u51FA\u307E\u3059\u3002</span>' + more + "\u9078\u624B\u3092\u63A2\u3059 \u203A</span></div>";
    }
    var t = _favEntriesToday(now);
    var tomorrow = _favTomorrowHtml(now);
    _racerAiMarkReset();
    if (!t.rows.length && tomorrow) {
      return '<div class="fav-strip" role="region" aria-label="\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u306E\u51FA\u8D70"><div class="fav-title"><span><span class="fav-mark">\u2605</span> \u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u306E\u51FA\u8D70\uFF08\u672C\u65E5\u306F\u306A\u3057\uFF09</span>' + more + "\u9078\u624B\u4E00\u89A7 \u203A</span></div>" + tomorrow + "</div>";
    }
    if (!t.rows.length) {
      return '<div class="fav-strip fav-empty" role="region" aria-label="\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u306E\u51FA\u8D70"><span><span class="fav-mark">\u2605</span> \u304A\u6C17\u306B\u5165\u308A\u9078\u624B\uFF08' + favs.length + " \u4EBA\uFF09\u306E\u672C\u65E5\u306E\u51FA\u8D70\u306F\u3042\u308A\u307E\u305B\u3093\u3002</span>" + more + "\u9078\u624B\u4E00\u89A7 \u203A</span></div>";
    }
    var html = '<div class="fav-strip" role="region" aria-label="\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u306E\u51FA\u8D70"><div class="fav-title"><span><span class="fav-mark">\u2605</span> \u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u306E\u51FA\u8D70\uFF08\u672C\u65E5 ' + t.racers + " \u4EBA\u30FB" + t.rows.length + " \u8D70\uFF09</span>" + more + "\u9078\u624B\u4E00\u89A7 \u203A</span></div>";
    var shown = t.rows.slice(0, FAV_STRIP_MAX);
    var marks = 0;
    shown.forEach(function(r) {
      var withMark = r.st.kind === "open" && marks < FAV_STRIP_MARK_MAX;
      if (withMark) marks++;
      html += _favRowHtml(r, withMark);
    });
    if (t.rows.length > shown.length) {
      html += '<div class="fav-row fav-rest" role="button" tabindex="0" data-action="showPage" data-arg-page="racer"><span class="fav-note">\u307B\u304B ' + (t.rows.length - shown.length) + " \u8D70\u3092\u898B\u308B \u203A</span></div>";
    }
    return html + tomorrow + "</div>";
  }
  function _markFavStadiums() {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
    var idx = _racerTodayIndex();
    var sids = {};
    _favRacers().forEach(function(f) {
      (idx[f.id] || []).forEach(function(e) {
        sids[e.sid] = 1;
      });
    });
    var cards = document.querySelectorAll("#stadiumList .stadium-card");
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      var sid = c.getAttribute ? c.getAttribute("data-sid") : null;
      if (c.classList) c.classList.toggle("has-fav", !!(sid && sids[sid]));
    }
  }
  function _renderFavTop(now) {
    if (typeof document === "undefined") return;
    var el = document.getElementById("favStrip");
    if (el) {
      var html = _favStripHtml(now);
      if (html != null) el.innerHTML = html;
    }
    _markFavStadiums();
    if (typeof _loadTomorrow === "function" && _favRacers().length) {
      _loadTomorrow(function() {
        _renderFavTop();
      }, now);
    }
  }
  function _markFavRaceList(sid) {
    if (typeof document === "undefined") return;
    var list = document.getElementById("racesList");
    var st = typeof programData !== "undefined" && programData ? programData[sid] : null;
    if (!list || !st || typeof list.querySelectorAll !== "function") return;
    var fav = _favIdSet();
    var rows = list.querySelectorAll("tr[data-arg-rn]");
    for (var i = 0; i < rows.length; i++) {
      var race = st[rows[i].getAttribute("data-arg-rn")];
      var tds = rows[i].children || [];
      if (!race || !Array.isArray(race.boats)) continue;
      for (var j = 0; j < race.boats.length; j++) {
        var b = race.boats[j];
        var td = b ? tds[b.racer_boat_number] : null;
        if (td && td.classList && td.classList.contains("racer-cell")) {
          td.classList.toggle("fav-racer", !!fav[String(b.racer_number)]);
        }
      }
    }
  }
  function _syncFavUi(id, on) {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
    try {
      var btns = document.querySelectorAll('[data-fav-id="' + id + '"]');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.classList) b.classList.toggle("on", on);
        if (b.setAttribute) b.setAttribute("aria-pressed", on ? "true" : "false");
        b.textContent = b.getAttribute && b.getAttribute("data-fav-style") === "full" ? on ? "\u2605 \u767B\u9332\u6E08\u307F" : "\u2606 \u304A\u6C17\u306B\u5165\u308A\u306B\u767B\u9332" : on ? "\u2605" : "\u2606";
      }
      var marks = document.querySelectorAll('[data-fav-mark="' + id + '"]');
      for (var k = 0; k < marks.length; k++) marks[k].hidden = !on;
      _renderFavTop();
      if (typeof currentStadium !== "undefined" && currentStadium) _markFavRaceList(currentStadium);
      var hook = globalThis._onFavRacerChanged;
      if (typeof hook === "function") hook(id, on);
    } catch (_) {
    }
  }
  function _favBtnHtml(id, name, full, on) {
    if (on == null) on = _isFavRacer(id);
    return '<button type="button" class="fav-btn' + (on ? " on" : "") + (full ? "" : " fav-btn-s") + '" data-action="toggleFavRacer" data-arg-id="' + escText(id) + '" data-arg-name="' + escText(_racerDispName(name)) + '" data-fav-id="' + escText(id) + '"' + (full ? ' data-fav-style="full"' : "") + ' aria-pressed="' + (on ? "true" : "false") + '" aria-label="\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u306B\u767B\u9332\u30FB\u89E3\u9664">' + (full ? on ? "\u2605 \u767B\u9332\u6E08\u307F" : "\u2606 \u304A\u6C17\u306B\u5165\u308A\u306B\u767B\u9332" : on ? "\u2605" : "\u2606") + "</button>";
  }
  var _racerNext = null;
  function _activePageKey() {
    try {
      var p = document.querySelector(".page.active");
      var id = p && p.id ? String(p.id) : "";
      return id.indexOf("page") === 0 ? id.charAt(4).toLowerCase() + id.slice(5) : "top";
    } catch (_) {
      return "top";
    }
  }
  function openRacer(id, from) {
    if (id == null || id === "") return;
    _racerNext = { id: String(id), from: from || _activePageKey() };
    if (typeof showPage === "function") showPage("racer");
  }
  function _onShowRacerPage() {
    var next = _racerNext;
    _racerNext = null;
    var render = function() {
      var f = globalThis._renderRacerPage;
      if (typeof f === "function") f(next);
    };
    if (typeof globalThis._renderRacerPage === "function") return render();
    var view = typeof document !== "undefined" ? document.getElementById("racerView") : null;
    if (view && !view.innerHTML) view.innerHTML = '<div class="card">\u8AAD\u8FBC\u4E2D...</div>';
    if (typeof _ensureRacerChunk !== "function") return void 0;
    return _ensureRacerChunk().then(render, function(err) {
      if (view)
        view.innerHTML = '<div class="card">\u9078\u624B\u30DA\u30FC\u30B8\u306E\u8AAD\u8FBC\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002\u901A\u4FE1\u72B6\u6CC1\u3092\u78BA\u8A8D\u3057\u3066\u3001\u4E0B\u306E\u300C\u9078\u624B\u300D\u3092\u3082\u3046\u4E00\u5EA6\u62BC\u3057\u3066\u304F\u3060\u3055\u3044\u3002</div>';
      try {
        reportError({ type: "chunk-load", msg: String(err) });
      } catch (_) {
      }
    });
  }
  if (typeof ACTION_HANDLERS === "object" && ACTION_HANDLERS) {
    ACTION_HANDLERS.openRacer = function(el) {
      openRacer(el.dataset.argId, el.dataset.argFrom);
    };
    ACTION_HANDLERS.toggleFavRacer = function(el) {
      _toggleFavRacer(el.dataset.argId, el.dataset.argName);
    };
  }
  if (typeof setInterval === "function" && typeof document !== "undefined") {
    setInterval(function() {
      try {
        var top = document.getElementById("pageTop");
        if (top && top.classList && top.classList.contains("active") && !document.hidden) _renderFavTop();
      } catch (_) {
      }
    }, 3e4);
  }
  globalThis._favRacers = _favRacers;
  globalThis._favIdSet = _favIdSet;
  globalThis._isFavRacer = _isFavRacer;
  globalThis._toggleFavRacer = _toggleFavRacer;
  globalThis._racerTodayIndex = _racerTodayIndex;
  globalThis._racerEntryStatus = _racerEntryStatus;
  globalThis._entryAbsent = _entryAbsent;
  globalThis._favInRace = _favInRace;
  globalThis._favEntriesToday = _favEntriesToday;
  globalThis._favEntriesTomorrow = _favEntriesTomorrow;
  globalThis._favMdw = _favMdw;
  globalThis._favStripHtml = _favStripHtml;
  globalThis._renderFavTop = _renderFavTop;
  globalThis._markFavRaceList = _markFavRaceList;
  globalThis._racerDispName = _racerDispName;
  globalThis._racerAiMark = _racerAiMark;
  globalThis._racerAiMarkReset = _racerAiMarkReset;
  globalThis._favBtnHtml = _favBtnHtml;
  globalThis.openRacer = openRacer;
  globalThis._onShowRacerPage = _onShowRacerPage;
  try {
    if (typeof programData !== "undefined" && programData) _renderFavTop();
    _pr = typeof document !== "undefined" ? document.getElementById("pageRacer") : null;
    if (_pr && _pr.classList && _pr.classList.contains("active")) _onShowRacerPage();
  } catch (_) {
  }
  var _pr;
})();

/* BUILD:REPORTING_RACER_FAV:END */

/* BUILD:DISCOVERY_TOMORROW:START */
"use strict";
(() => {
  // ../src/discovery/tomorrow_loader.js
  var TOMORROW_FROM_HOUR = 15;
  var TOMORROW_TTL_MS = 10 * 6e4;
  var TOMORROW_RETRY_MS = 3 * 6e4;
  var TOMORROW_TIMEOUT_MS = 1e4;
  var _tomorrow = { at: 0, data: null, loading: false, failed: false, idx: null, idxOf: null };
  function _tmJst(now, addDays) {
    return new Date((now || Date.now()) + 9 * 36e5 + (addDays || 0) * 864e5);
  }
  function _tomorrowYmd(now) {
    var d = _tmJst(now, 1);
    var m = d.getUTCMonth() + 1;
    var day = d.getUTCDate();
    return String(d.getUTCFullYear()) + (m < 10 ? "0" : "") + m + (day < 10 ? "0" : "") + day;
  }
  function _tmInt(v, lo, hi) {
    return typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
  }
  function _tomorrowData(now) {
    var d = _tomorrow.data;
    return d && d.date === _tomorrowYmd(now) ? d : null;
  }
  function _tomorrowIndex(now) {
    var d = _tomorrowData(now);
    if (!d) return null;
    if (_tomorrow.idxOf === d) return _tomorrow.idx;
    var idx = {};
    var st = d.stadiums && typeof d.stadiums === "object" && !Array.isArray(d.stadiums) ? d.stadiums : {};
    Object.keys(st).forEach(function(k) {
      var sid = Number(k);
      var s = st[k];
      if (!_tmInt(sid, 1, 24) || !s || !Array.isArray(s.races)) return;
      var label = typeof s.label === "string" ? s.label.slice(0, 8) : "";
      s.races.forEach(function(r) {
        if (!r || !_tmInt(r.r, 1, 12) || !Array.isArray(r.b)) return;
        var hm = typeof r.t === "string" && /^\d{2}:\d{2}$/.test(r.t) ? r.t : "";
        r.b.forEach(function(b) {
          if (!Array.isArray(b) || !_tmInt(b[0], 1, 6) || !_tmInt(b[1], 1e3, 99999)) return;
          var key = String(b[1]);
          if (!Object.prototype.hasOwnProperty.call(idx, key)) idx[key] = [];
          idx[key].push({
            sid,
            rno: r.r,
            hm,
            boat: b[0],
            name: typeof b[2] === "string" ? b[2].slice(0, 20) : "",
            cls: _tmInt(b[3], 1, 4) ? b[3] : 0,
            label
          });
        });
      });
    });
    Object.keys(idx).forEach(function(k) {
      idx[k].sort(function(a, b) {
        return (a.hm || "99:99").localeCompare(b.hm || "99:99") || a.sid - b.sid || a.rno - b.rno;
      });
    });
    _tomorrow.idx = idx;
    _tomorrow.idxOf = d;
    return idx;
  }
  function _tomorrowEntriesOf(id, now) {
    var idx = _tomorrowIndex(now);
    if (!idx) return null;
    var key = String(id);
    return Object.prototype.hasOwnProperty.call(idx, key) ? idx[key] : [];
  }
  function _tomorrowInfo(now) {
    var d = _tomorrowData(now);
    if (!d) return null;
    var st = d.stadiums && typeof d.stadiums === "object" && !Array.isArray(d.stadiums) ? d.stadiums : {};
    return { date: d.date, stadiums: Object.keys(st).length, pending: Array.isArray(d.pending) ? d.pending.length : 0 };
  }
  function _loadTomorrow(onLoaded, now) {
    var t = now || Date.now();
    if (typeof fetch !== "function" || _tomorrow.loading) return false;
    if (_tmJst(t, 0).getUTCHours() < TOMORROW_FROM_HOUR) return false;
    if (_tomorrow.at) {
      var age = t - _tomorrow.at;
      if (age >= 0 && age < (_tomorrow.failed ? TOMORROW_RETRY_MS : TOMORROW_TTL_MS)) return false;
    }
    _tomorrow.loading = true;
    _tomorrow.at = t;
    var opt = { cache: "no-cache" };
    try {
      if (typeof capabilities !== "undefined" && capabilities && typeof capabilities.makeTimeoutSignal === "function") {
        opt.signal = capabilities.makeTimeoutSignal(TOMORROW_TIMEOUT_MS);
      }
    } catch (_) {
    }
    var done = function(j) {
      var ok = !!(j && typeof j === "object" && typeof j.date === "string" && /^\d{8}$/.test(j.date));
      _tomorrow.loading = false;
      _tomorrow.failed = !ok;
      _tomorrow.at = Date.now();
      if (ok) _tomorrow.data = j;
      if (typeof onLoaded === "function") onLoaded();
    };
    fetch("data/schedule/tomorrow.json", opt).then(function(r) {
      return r.ok ? r.json() : null;
    }).then(done, function() {
      done(null);
    });
    return true;
  }
  globalThis._loadTomorrow = _loadTomorrow;
  globalThis._tomorrowYmd = _tomorrowYmd;
  globalThis._tomorrowEntriesOf = _tomorrowEntriesOf;
  globalThis._tomorrowInfo = _tomorrowInfo;
  globalThis._tomorrow = _tomorrow;
})();

/* BUILD:DISCOVERY_TOMORROW:END */

/* BUILD:DISCOVERY_ORIGIN_HEALTH:START */
"use strict";
(() => {
  // ../src/discovery/origin_health.js
  var ORIGIN_PROBE_MS = 3e5;
  var ORIGIN_PROBE_FIRST_MS = 8e3;
  function _probeOriginHealth() {
    var g = globalThis;
    if (typeof g._originOk !== "function") return Promise.resolve(null);
    if (typeof navigator !== "undefined" && navigator.onLine === false) return Promise.resolve(null);
    return Promise.resolve().then(function() {
      return g._originOk();
    }).then(function(ok) {
      var down = ok === false;
      if (g._originDown === true !== down) {
        g._originDown = down;
        if (typeof g._renderApiHealthBanner === "function") g._renderApiHealthBanner();
      }
      return ok;
    }).catch(function() {
      return null;
    });
  }
  globalThis._probeOriginHealth = _probeOriginHealth;
  (function() {
    if (typeof setTimeout !== "function") return;
    setTimeout(function() {
      _probeOriginHealth();
      var every = globalThis.setManagedInterval;
      if (typeof every === "function") every(_probeOriginHealth, ORIGIN_PROBE_MS);
      else if (typeof setInterval === "function") setInterval(_probeOriginHealth, ORIGIN_PROBE_MS);
    }, ORIGIN_PROBE_FIRST_MS);
  })();
})();

/* BUILD:DISCOVERY_ORIGIN_HEALTH:END */

/* BUILD:REPORTING_FAV_NOTIFY:START */
"use strict";
(() => {
  // ../src/reporting/fav_notify.js
  var FAV_NOTIFY_CHOICES = [0, 3, 5, 10, 15];
  var FAV_NOTIFY_DEFAULT = 5;
  var FAV_NOTIFIED_KEY = "boatrace_fav_notified";
  var FAV_NOTIFY_TICK_MS = 2e4;
  var FAV_TOAST_MS = 15e3;
  var FAV_TOAST_ROWS = 3;
  var _favToastTimer = null;
  function _favNotifyMin() {
    var v = typeof settings !== "undefined" && settings ? settings.favNotifyMin : void 0;
    var n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? parseInt(v, 10) : NaN;
    return FAV_NOTIFY_CHOICES.indexOf(n) >= 0 ? n : FAV_NOTIFY_DEFAULT;
  }
  function _favNotifyYmd(now) {
    var d = new Date((now || Date.now()) + 9 * 36e5);
    var m = d.getUTCMonth() + 1;
    var day = d.getUTCDate();
    return String(d.getUTCFullYear()) + (m < 10 ? "0" : "") + m + (day < 10 ? "0" : "") + day;
  }
  function _favNotifiedSet(now) {
    var s = typeof safeParse === "function" ? safeParse(FAV_NOTIFIED_KEY, null) : null;
    var out = {};
    if (s && s.d === _favNotifyYmd(now) && Array.isArray(s.k)) {
      s.k.forEach(function(k) {
        if (typeof k === "string") out[k] = true;
      });
    }
    return out;
  }
  function _favNotifyDue(now) {
    var lead = _favNotifyMin();
    if (!lead || typeof _favEntriesToday !== "function") return [];
    if (typeof programData === "undefined" || !programData) return [];
    var done = _favNotifiedSet(now);
    var by = {};
    var order = [];
    _favEntriesToday(now).rows.forEach(function(r) {
      var st = r.st;
      var e = r.e;
      if (st.kind !== "open" || st.mins == null || st.mins < 0 || st.mins > lead) return;
      var key = e.sid + "_" + e.rno;
      if (done[key]) return;
      if (!by[key]) {
        by[key] = { sid: e.sid, rno: e.rno, mins: st.mins, hm: e.hm, closedMs: e.closedMs, who: [] };
        order.push(key);
      }
      by[key].who.push({ name: e.name, boat: e.boat });
    });
    return order.map(function(k) {
      return by[k];
    }).sort(function(a, b) {
      return (a.closedMs || 0) - (b.closedMs || 0) || a.sid - b.sid || a.rno - b.rno;
    });
  }
  function _favNotifyMark(list, now) {
    if (typeof safeSet !== "function") return;
    var done = _favNotifiedSet(now);
    list.forEach(function(x) {
      done[x.sid + "_" + x.rno] = true;
    });
    safeSet(FAV_NOTIFIED_KEY, { d: _favNotifyYmd(now), k: Object.keys(done) });
  }
  function _favStadiumName(sid) {
    return typeof STADIUMS !== "undefined" && STADIUMS[sid] || "\u5834" + sid;
  }
  function _favToastHtml(list) {
    var rows = "";
    list.slice(0, FAV_TOAST_ROWS).forEach(function(x) {
      rows += '<div class="fav-toast-row" role="button" tabindex="0" data-action="favToastOpen" data-arg-sid="' + x.sid + '" data-arg-rn="' + x.rno + '"><span class="fav-toast-when">\u3042\u3068 ' + x.mins + " \u5206</span><span><b>" + escText(_favStadiumName(x.sid)) + " " + x.rno + 'R</b></span><span class="fav-toast-who">' + x.who.map(function(w) {
        return (typeof boatBadge === "function" ? boatBadge(w.boat) : w.boat) + " " + escText(typeof _racerDispName === "function" ? _racerDispName(w.name) : w.name);
      }).join(" ") + "</span></div>";
    });
    if (list.length > FAV_TOAST_ROWS) {
      rows += '<div class="fav-toast-more">\u307B\u304B ' + (list.length - FAV_TOAST_ROWS) + " \u30EC\u30FC\u30B9\uFF08TOP \u306E\u304A\u6C17\u306B\u5165\u308A\u6B04\uFF09</div>";
    }
    return '<div class="fav-toast-h"><span>\u2605 \u304A\u6C17\u306B\u5165\u308A\u9078\u624B \u307E\u3082\u306A\u304F\u7DE0\u5207</span><button type="button" class="fav-toast-x" data-action="favToastClose" aria-label="\u9589\u3058\u308B">\xD7</button></div>' + rows;
  }
  function _hideFavToast() {
    if (_favToastTimer) {
      clearTimeout(_favToastTimer);
      _favToastTimer = null;
    }
    if (typeof document === "undefined") return;
    var el = document.getElementById("favToast");
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }
  function _showFavToast(list) {
    if (typeof document === "undefined" || !document.body || typeof document.createElement !== "function") return false;
    _hideFavToast();
    var el = document.createElement("div");
    el.id = "favToast";
    el.className = "fav-toast";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.innerHTML = _favToastHtml(list);
    document.body.appendChild(el);
    if (typeof setTimeout === "function") _favToastTimer = setTimeout(_hideFavToast, FAV_TOAST_MS);
    return true;
  }
  function _favCanSystemNotify() {
    try {
      return typeof Notification !== "undefined" && Notification.permission === "granted";
    } catch (_) {
      return false;
    }
  }
  function _favSystemNotify(list) {
    try {
      if (!_favCanSystemNotify()) return false;
      var x = list[0];
      var title = "\u307E\u3082\u306A\u304F\u7DE0\u5207 " + _favStadiumName(x.sid) + " " + x.rno + "R\uFF08\u3042\u3068 " + x.mins + " \u5206\uFF09";
      var body = x.who.map(function(w) {
        return w.boat + "\u53F7\u8247 " + (typeof _racerDispName === "function" ? _racerDispName(w.name) : w.name);
      }).join("\u3001") + (list.length > 1 ? " \u307B\u304B " + (list.length - 1) + " \u30EC\u30FC\u30B9" : "");
      var opt = {
        body,
        icon: "icon-192.png",
        badge: "icon-192.png",
        tag: "boatrace-fav-" + x.sid + "-" + x.rno,
        data: { sid: x.sid, rno: x.rno }
      };
      var sw = typeof navigator !== "undefined" ? navigator.serviceWorker : null;
      if (sw && sw.ready && typeof sw.ready.then === "function") {
        sw.ready.then(function(reg) {
          return reg.showNotification(title, opt);
        }).catch(function() {
        });
      } else {
        new Notification(title, opt);
      }
      return true;
    } catch (_) {
      return false;
    }
  }
  function _favPageHidden() {
    return typeof document !== "undefined" && !!document && document.visibilityState === "hidden";
  }
  function _favNotifyTick(now) {
    if (_favPageHidden() && !_favCanSystemNotify()) return 0;
    var due;
    try {
      due = _favNotifyDue(now);
    } catch (_) {
      return 0;
    }
    if (!due.length) return 0;
    _favNotifyMark(due, now);
    try {
      _showFavToast(due);
    } catch (_) {
    }
    if (!(typeof _pushIsOn === "function" && _pushIsOn())) _favSystemNotify(due);
    return due.length;
  }
  function _syncFavNotifyUi() {
    if (typeof document === "undefined") return;
    var el = document.getElementById("setFavNotify");
    if (el) el.value = String(_favNotifyMin());
  }
  if (typeof ACTION_HANDLERS === "object" && ACTION_HANDLERS) {
    ACTION_HANDLERS.favToastClose = function() {
      _hideFavToast();
    };
    ACTION_HANDLERS.favToastOpen = function(el) {
      _hideFavToast();
      if (typeof ACTION_HANDLERS.openRace === "function") ACTION_HANDLERS.openRace(el);
    };
  }
  if (typeof setInterval === "function" && typeof document !== "undefined") {
    setInterval(function() {
      _favNotifyTick();
    }, FAV_NOTIFY_TICK_MS);
    if (typeof setTimeout === "function") {
      setTimeout(function() {
        _favNotifyTick();
      }, 3e3);
    }
  }
  function _favOnVisibility() {
    return _favNotifyTick();
  }
  try {
    if (typeof document !== "undefined" && document && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", _favOnVisibility);
    }
  } catch (_) {
  }
  function _favOnSwMessage(ev) {
    var d = ev && ev.data;
    if (!d || d.type !== "OPEN_RACE") return false;
    var sid = Number(d.sid);
    var rno = Number(d.rno);
    if (!Number.isInteger(sid) || !Number.isInteger(rno) || sid < 1 || sid > 24 || rno < 1 || rno > 12) return false;
    _hideFavToast();
    if (typeof ACTION_HANDLERS !== "object" || !ACTION_HANDLERS || typeof ACTION_HANDLERS.openRace !== "function") {
      return false;
    }
    ACTION_HANDLERS.openRace({ dataset: { argSid: String(sid), argRn: String(rno) } });
    return true;
  }
  try {
    if (typeof navigator !== "undefined" && navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
      navigator.serviceWorker.addEventListener("message", _favOnSwMessage);
    }
  } catch (_) {
  }
  function _favRaceFromSearch(search) {
    var m = /[?&]race=(\d{1,2})-(\d{1,2})(?:&|$)/.exec(String(search || ""));
    if (!m) return null;
    var sid = parseInt(m[1], 10);
    var rno = parseInt(m[2], 10);
    return sid >= 1 && sid <= 24 && rno >= 1 && rno <= 12 ? { sid, rno } : null;
  }
  function _favRaceShown(t) {
    try {
      var pg = document.querySelector(".page.active");
      return !!pg && pg.id === "pageDetail" && typeof currentStadium !== "undefined" && typeof currentRace !== "undefined" && Number(currentStadium) === t.sid && Number(currentRace) === t.rno;
    } catch (_) {
      return false;
    }
  }
  function _favOpenFromUrl() {
    var t = null;
    try {
      t = _favRaceFromSearch(location.search);
    } catch (_) {
      t = null;
    }
    if (!t) return null;
    try {
      sessionStorage.setItem("boatrace_nav", JSON.stringify({ page: "detail", sid: t.sid, rn: t.rno, ts: Date.now() }));
    } catch (_) {
    }
    try {
      history.replaceState(null, "", location.pathname + location.hash);
    } catch (_) {
    }
    var tries = 0;
    var timer = setInterval(function() {
      tries++;
      var ready = typeof programData !== "undefined" && programData && programData[t.sid] && programData[t.sid][t.rno];
      if (!ready && tries < 60) return;
      clearInterval(timer);
      if (!ready) return;
      setTimeout(function() {
        if (_favRaceShown(t)) return;
        _favOnSwMessage({ data: { type: "OPEN_RACE", sid: t.sid, rno: t.rno } });
      }, 700);
    }, 500);
    return t;
  }
  try {
    if (typeof location !== "undefined" && typeof document !== "undefined" && typeof setInterval === "function")
      _favOpenFromUrl();
  } catch (_) {
  }
  globalThis._favRaceFromSearch = _favRaceFromSearch;
  globalThis._favOpenFromUrl = _favOpenFromUrl;
  globalThis._favNotifyMin = _favNotifyMin;
  globalThis._favNotifyDue = _favNotifyDue;
  globalThis._favNotifyTick = _favNotifyTick;
  globalThis._syncFavNotifyUi = _syncFavNotifyUi;
  globalThis._showFavToast = _showFavToast;
  globalThis._hideFavToast = _hideFavToast;
  globalThis._favSystemNotify = _favSystemNotify;
  globalThis._favOnSwMessage = _favOnSwMessage;
  globalThis._favOnVisibility = _favOnVisibility;
  globalThis._favToastHtml = _favToastHtml;
})();

/* BUILD:REPORTING_FAV_NOTIFY:END */

/* BUILD:DISCOVERY_PUSH_CLIENT:START */
"use strict";
(() => {
  // ../src/discovery/push_client.js
  var PUSH_API_TIMEOUT_MS = 12e3;
  function _pushApiBase() {
    return typeof WORKER_BASE !== "undefined" && WORKER_BASE ? WORKER_BASE : "";
  }
  function _pushApiOpt(opt, timeoutMs) {
    try {
      if (typeof capabilities !== "undefined" && capabilities && typeof capabilities.makeTimeoutSignal === "function") {
        opt.signal = capabilities.makeTimeoutSignal(timeoutMs || PUSH_API_TIMEOUT_MS);
      }
    } catch (_) {
    }
    return opt;
  }
  function _pushFetchKey() {
    var base = _pushApiBase();
    if (!base || typeof fetch !== "function") return Promise.resolve(null);
    return fetch(base + "/push/key", _pushApiOpt({ cache: "no-store" })).then(function(r) {
      return r && r.ok ? r.json() : null;
    }).then(
      function(j) {
        return j && typeof j.key === "string" && /^[A-Za-z0-9_-]{87}$/.test(j.key) ? j.key : null;
      },
      function() {
        return null;
      }
    );
  }
  function _pushPost(path, body, timeoutMs) {
    var base = _pushApiBase();
    if (!base || typeof fetch !== "function") return Promise.resolve({ status: 0, data: null });
    var opt = _pushApiOpt(
      {
        method: "POST",
        cache: "no-store",
        headers: { "content-type": "text/plain;charset=UTF-8" },
        body: JSON.stringify(body)
      },
      timeoutMs
    );
    return fetch(base + path, opt).then(function(r) {
      return r.json().then(
        function(j) {
          return { status: r.status, data: j && typeof j === "object" ? j : null };
        },
        function() {
          return { status: r.status, data: null };
        }
      );
    }).then(
      function(x) {
        return x;
      },
      function() {
        return { status: 0, data: null };
      }
    );
  }
  globalThis._pushFetchKey = _pushFetchKey;
  globalThis._pushPost = _pushPost;
})();

/* BUILD:DISCOVERY_PUSH_CLIENT:END */

/* BUILD:REPORTING_FAV_PUSH:START */
"use strict";
(() => {
  // ../src/reporting/fav_push.js
  var PUSH_STATE_KEY = "boatrace_push";
  var PUSH_RESYNC_MS = 24 * 36e5;
  var PUSH_SYNC_DEBOUNCE_MS = 2500;
  var PUSH_TEST_DELAY_SEC = 10;
  var PUSH_SW_WAIT_MS = 6e3;
  var PUSH_KEY_CACHE_MS = 10 * 6e4;
  var _pushBusy = false;
  var _pushMsg = "";
  var _pushSyncTimer = null;
  var _pushKeyCache = null;
  function _pushState() {
    var s = typeof safeParse === "function" ? safeParse(PUSH_STATE_KEY, null) : null;
    return s && typeof s === "object" && !Array.isArray(s) ? s : {};
  }
  function _pushSave(st) {
    if (typeof safeSet === "function") safeSet(PUSH_STATE_KEY, st);
  }
  function _pushIsOn() {
    return _pushState().on === true;
  }
  function _pushSupported() {
    return typeof navigator !== "undefined" && !!navigator && !!navigator.serviceWorker && typeof PushManager !== "undefined" && typeof Notification !== "undefined";
  }
  function _pushIosNeedsInstall() {
    try {
      var ua = String(navigator && navigator.userAgent || "");
      var ios = /iPhone|iPad|iPod/.test(ua) || /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
      if (!ios) return false;
      var standalone = navigator.standalone === true || typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches;
      return !standalone;
    } catch (_) {
      return false;
    }
  }
  function _pushB64uToBytes(s) {
    var b64 = String(s).replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function _pushBytesToB64u(buf) {
    var bytes = new Uint8Array(buf);
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function _pushPayload() {
    var favs = [];
    (typeof _favRacers === "function" ? _favRacers() : []).forEach(function(f) {
      var id = parseInt(f.id, 10);
      if (id > 0) favs.push([id, typeof _racerDispName === "function" ? _racerDispName(f.name) : String(f.name || "")]);
    });
    favs.sort(function(a, b) {
      return a[0] - b[0];
    });
    return { favs, lead: typeof _favNotifyMin === "function" ? _favNotifyMin() : 5 };
  }
  function _pushSigOf(endpoint, payload) {
    var s = endpoint + "|" + payload.lead + "|" + JSON.stringify(payload.favs);
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = (h << 5) + h + s.charCodeAt(i) | 0;
    return (h >>> 0).toString(36) + "." + s.length;
  }
  function _pushReg() {
    return new Promise(function(resolve) {
      var done = false;
      var finish = function(v) {
        if (done) return;
        done = true;
        resolve(v || null);
      };
      try {
        setTimeout(function() {
          finish(null);
        }, PUSH_SW_WAIT_MS);
        navigator.serviceWorker.ready.then(finish, function() {
          finish(null);
        });
      } catch (_) {
        finish(null);
      }
    });
  }
  function _pushKeyNow() {
    var c = _pushKeyCache;
    var now = Date.now();
    if (c && c.key && now - c.at >= 0 && now - c.at < PUSH_KEY_CACHE_MS) return Promise.resolve(c.key);
    if (c && c.pending) return c.pending;
    var pending = _pushFetchKey().then(function(k) {
      _pushKeyCache = k ? { key: k, at: Date.now(), pending: null } : null;
      return k;
    });
    _pushKeyCache = { key: null, at: 0, pending };
    return pending;
  }
  function _pushCurrentSub(reg) {
    if (!reg || !reg.pushManager) return Promise.resolve(null);
    return reg.pushManager.getSubscription().then(
      function(s) {
        return s || null;
      },
      function() {
        return null;
      }
    );
  }
  function _pushAskPermission() {
    return new Promise(function(resolve) {
      try {
        if (Notification.permission === "granted" || Notification.permission === "denied") {
          resolve(Notification.permission);
          return;
        }
        var r = Notification.requestPermission(function(p) {
          resolve(p);
        });
        if (r && typeof r.then === "function") {
          r.then(resolve, function() {
            resolve("denied");
          });
        }
      } catch (_) {
        resolve("denied");
      }
    });
  }
  function _pushSubUsesKey(sub, key) {
    try {
      var k = sub && sub.options && sub.options.applicationServerKey;
      if (k) return _pushBytesToB64u(k) === key;
    } catch (_) {
    }
    return _pushState().key === key;
  }
  function _pushSubJson(sub) {
    var j = typeof sub.toJSON === "function" ? sub.toJSON() : sub;
    return { endpoint: j.endpoint, keys: { p256dh: j.keys && j.keys.p256dh, auth: j.keys && j.keys.auth } };
  }
  function _pushFail(code) {
    var e = new Error(code);
    e.pushCode = code;
    return e;
  }
  var PUSH_MESSAGES = {
    denied: "\u901A\u77E5\u304C\u8A31\u53EF\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002\u7AEF\u672B\u306E\u8A2D\u5B9A\u3067\u3053\u306E\u30A2\u30D7\u30EA\u306E\u901A\u77E5\u3092\u8A31\u53EF\u3057\u3066\u304B\u3089\u3001\u3082\u3046\u4E00\u5EA6\u304A\u8A66\u3057\u304F\u3060\u3055\u3044\u3002",
    no_sw: "\u30A2\u30D7\u30EA\u306E\u6E96\u5099\u304C\u3067\u304D\u3066\u3044\u307E\u305B\u3093\u3002\u5C11\u3057\u5F85\u3063\u3066\u304B\u3089\u3001\u3082\u3046\u4E00\u5EA6\u304A\u8A66\u3057\u304F\u3060\u3055\u3044\u3002",
    server: "\u30B5\u30FC\u30D0\u306B\u63A5\u7D9A\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002\u6642\u9593\u3092\u304A\u3044\u3066\u3001\u3082\u3046\u4E00\u5EA6\u304A\u8A66\u3057\u304F\u3060\u3055\u3044\u3002",
    full: "\u30B5\u30FC\u30D0\u306B\u767B\u9332\u3067\u304D\u308B\u6570\u306E\u4E0A\u9650\u306B\u9054\u3057\u3066\u3044\u307E\u3059\u3002",
    busy: "\u6DF7\u307F\u5408\u3063\u3066\u3044\u307E\u3059\u3002\u5C11\u3057\u5F85\u3063\u3066\u304B\u3089\u3001\u3082\u3046\u4E00\u5EA6\u304A\u8A66\u3057\u304F\u3060\u3055\u3044\u3002",
    subscribe: "\u3053\u306E\u7AEF\u672B\u3067\u306F\u901A\u77E5\u306E\u5B9B\u5148\u3092\u4F5C\u308C\u307E\u305B\u3093\u3067\u3057\u305F\u3002",
    rejected: "\u30B5\u30FC\u30D0\u306B\u767B\u9332\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002"
  };
  function _pushUpload(sub, key) {
    var json = _pushSubJson(sub);
    var payload = _pushPayload();
    return _pushPost("/push/subscribe", { sub: json, favs: payload.favs, lead: payload.lead }).then(function(res) {
      if (res.status === 200 && res.data && res.data.ok) {
        var st = _pushState();
        _pushSave({
          on: true,
          key: key || st.key || "",
          ep: json.endpoint,
          sig: _pushSigOf(json.endpoint, payload),
          at: Date.now(),
          keyAt: key ? Date.now() : st.keyAt || 0
        });
        return true;
      }
      if (res.status === 0) throw _pushFail("server");
      if (res.status === 507) throw _pushFail("full");
      if (res.status === 429) throw _pushFail("busy");
      throw _pushFail("rejected");
    });
  }
  function _pushEnable() {
    if (_pushBusy) return Promise.resolve(false);
    if (!_pushSupported()) {
      _syncFavPushUi();
      return Promise.resolve(false);
    }
    _pushBusy = true;
    _pushMsg = "\u8A2D\u5B9A\u3057\u3066\u3044\u307E\u3059\u2026";
    _syncFavPushUi();
    var reg = null;
    var key = null;
    return _pushAskPermission().then(function(perm) {
      if (perm !== "granted") throw _pushFail("denied");
      return _pushReg();
    }).then(function(r) {
      if (!r || !r.pushManager) throw _pushFail("no_sw");
      reg = r;
      return _pushKeyNow();
    }).then(function(k) {
      if (!k) throw _pushFail("server");
      key = k;
      return _pushCurrentSub(reg);
    }).then(function(old) {
      if (old && !_pushSubUsesKey(old, key)) {
        return old.unsubscribe().then(
          function() {
            return null;
          },
          function() {
            return null;
          }
        );
      }
      return old;
    }).then(function(old) {
      if (old) return old;
      return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: _pushB64uToBytes(key) }).then(
        function(s) {
          return s;
        },
        function() {
          throw _pushFail("subscribe");
        }
      );
    }).then(function(sub) {
      return _pushUpload(sub, key);
    }).then(
      function() {
        _pushMsg = "\u6709\u52B9\u306B\u3057\u307E\u3057\u305F\u3002\u300C\u30C6\u30B9\u30C8\u901A\u77E5\u300D\u3067\u3001\u5C4A\u304F\u304B\u3069\u3046\u304B\u3092\u78BA\u304B\u3081\u3089\u308C\u307E\u3059\u3002";
        return true;
      },
      function(e) {
        _pushMsg = PUSH_MESSAGES[e && e.pushCode || ""] || PUSH_MESSAGES.rejected;
        return false;
      }
    ).then(function(ok) {
      _pushBusy = false;
      _syncFavPushUi();
      return ok;
    });
  }
  function _pushDisable() {
    if (_pushBusy) return Promise.resolve(false);
    _pushBusy = true;
    _pushMsg = "";
    _syncFavPushUi();
    var st = _pushState();
    return _pushReg().then(_pushCurrentSub).then(function(sub) {
      var ep = sub && sub.endpoint || st.ep;
      var gone = ep ? _pushPost("/push/unsubscribe", { endpoint: ep }) : Promise.resolve(null);
      return gone.then(function() {
        if (!sub) return null;
        return sub.unsubscribe().then(
          function() {
            return null;
          },
          function() {
            return null;
          }
        );
      });
    }).then(
      function() {
      },
      function() {
      }
    ).then(function() {
      _pushSave({ on: false });
      _pushMsg = "\u7121\u52B9\u306B\u3057\u307E\u3057\u305F\u3002";
      _pushBusy = false;
      _syncFavPushUi();
      return true;
    });
  }
  function _pushSync(force) {
    var st = _pushState();
    if (st.on !== true || _pushBusy || !_pushSupported()) return Promise.resolve(false);
    var reg = null;
    return _pushReg().then(function(r) {
      reg = r;
      return _pushCurrentSub(r);
    }).then(function(sub) {
      if (!reg) return false;
      var granted = false;
      try {
        granted = Notification.permission === "granted";
      } catch (_) {
      }
      if (!sub || !granted) {
        _pushSave({ on: false, lost: true });
        _pushMsg = "";
        _syncFavPushUi();
        return false;
      }
      var payload = _pushPayload();
      var now = Date.now();
      var fresh = st.at && now - st.at >= 0 && now - st.at < PUSH_RESYNC_MS;
      if (!force && fresh && st.sig === _pushSigOf(sub.endpoint, payload)) return false;
      var keyFresh = st.keyAt && now - st.keyAt >= 0 && now - st.keyAt < PUSH_RESYNC_MS;
      var keyCheck = keyFresh && !force ? Promise.resolve(st.key) : _pushFetchKey();
      return keyCheck.then(function(key) {
        if (key && st.key && key !== st.key) {
          _pushSave({ on: false, lost: true });
          _pushMsg = "";
          _syncFavPushUi();
          return false;
        }
        return _pushUpload(sub, key && !keyFresh ? key : null).then(
          function() {
            _syncFavPushUi();
            return true;
          },
          function() {
            return false;
          }
        );
      });
    }).then(
      function(v) {
        return v;
      },
      function() {
        return false;
      }
    );
  }
  function _pushSyncSoon() {
    if (!_pushIsOn()) return false;
    if (_pushSyncTimer) clearTimeout(_pushSyncTimer);
    _pushSyncTimer = setTimeout(function() {
      _pushSyncTimer = null;
      _pushSync(false);
    }, PUSH_SYNC_DEBOUNCE_MS);
    return true;
  }
  function _pushTest() {
    var st = _pushState();
    if (st.on !== true || _pushBusy) return Promise.resolve(false);
    _pushBusy = true;
    _pushMsg = PUSH_TEST_DELAY_SEC + " \u79D2\u5F8C\u306B\u30C6\u30B9\u30C8\u901A\u77E5\u3092\u9001\u308A\u307E\u3059\u3002\u30A2\u30D7\u30EA\u3092\u9589\u3058\u3066\uFF08\u30DB\u30FC\u30E0\u753B\u9762\u306B\u623B\u3063\u3066\uFF09\u304A\u5F85\u3061\u304F\u3060\u3055\u3044\u3002";
    _syncFavPushUi();
    return _pushReg().then(_pushCurrentSub).then(function(sub) {
      var ep = sub && sub.endpoint || st.ep;
      return _pushPost("/push/test", { endpoint: ep, delay: PUSH_TEST_DELAY_SEC }, 45e3);
    }).then(function(res) {
      var d = res.data || {};
      if (res.status === 200 && d.ok) {
        _pushMsg = "\u30C6\u30B9\u30C8\u901A\u77E5\u3092\u9001\u308A\u307E\u3057\u305F\u3002\u5C4A\u304B\u306A\u3044\u3068\u304D\u306F\u3001\u7AEF\u672B\u306E\u8A2D\u5B9A\u3067\u3053\u306E\u30A2\u30D7\u30EA\u306E\u901A\u77E5\u304C\u8A31\u53EF\u3055\u308C\u3066\u3044\u308B\u304B\u3092\u3054\u78BA\u8A8D\u304F\u3060\u3055\u3044\u3002";
        return true;
      }
      if (res.status === 404) {
        _pushBusy = false;
        return _pushSync(true).then(function(ok) {
          _pushMsg = ok ? "\u767B\u9332\u3057\u76F4\u3057\u307E\u3057\u305F\u3002\u3082\u3046\u4E00\u5EA6\u300C\u30C6\u30B9\u30C8\u901A\u77E5\u300D\u3092\u304A\u8A66\u3057\u304F\u3060\u3055\u3044\u3002" : PUSH_MESSAGES.server;
          return false;
        });
      }
      if (res.status === 429) _pushMsg = PUSH_MESSAGES.busy;
      else if (res.status === 200) {
        _pushMsg = "\u901A\u77E5\u3092\u9001\u308C\u307E\u305B\u3093\u3067\u3057\u305F\uFF08\u901A\u77E5\u30B5\u30FC\u30D3\u30B9\u306E\u5FDC\u7B54 " + (Number(d.status) || 0) + "\uFF09\u3002\u300C\u7121\u52B9\u306B\u3059\u308B\u300D\u2192\u300C\u6709\u52B9\u306B\u3059\u308B\u300D\u3067\u767B\u9332\u3057\u76F4\u3057\u3066\u304F\u3060\u3055\u3044\u3002";
      } else _pushMsg = PUSH_MESSAGES.server;
      return false;
    }).then(
      function(ok) {
        return ok;
      },
      function() {
        _pushMsg = PUSH_MESSAGES.server;
        return false;
      }
    ).then(function(ok) {
      _pushBusy = false;
      _syncFavPushUi();
      return ok;
    });
  }
  function _pushDefaultNote(st) {
    if (!_pushSupported()) {
      return _pushIosNeedsInstall() ? "iPhone \u3067\u306F\u3001\u5171\u6709\u30E1\u30CB\u30E5\u30FC\u306E\u300C\u30DB\u30FC\u30E0\u753B\u9762\u306B\u8FFD\u52A0\u300D\u3067\u5165\u308C\u305F\u30A2\u30D7\u30EA\u304B\u3089\u6709\u52B9\u306B\u3067\u304D\u307E\u3059\uFF08iOS 16.4 \u4EE5\u964D\uFF09\u3002" : "\u3053\u306E\u7AEF\u672B\u30FB\u30D6\u30E9\u30A6\u30B6\u306F\u3001\u9589\u3058\u3066\u3044\u308B\u9593\u306E\u901A\u77E5\uFF08\u30D7\u30C3\u30B7\u30E5\u901A\u77E5\uFF09\u306B\u5BFE\u5FDC\u3057\u3066\u3044\u307E\u305B\u3093\u3002";
    }
    if (st.on === true) {
      var p = _pushPayload();
      if (!p.lead) return "\u6709\u52B9\u3067\u3059\u304C\u3001\u4E0A\u306E\u300C\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u306E\u7DE0\u5207\u524D\u901A\u77E5\u300D\u304C\u300C\u901A\u77E5\u3057\u306A\u3044\u300D\u306E\u305F\u3081\u3001\u901A\u77E5\u306F\u5C4A\u304D\u307E\u305B\u3093\u3002";
      if (!p.favs.length)
        return "\u6709\u52B9\u3067\u3059\u3002\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\uFF08\u2605\uFF09\u3092\u767B\u9332\u3059\u308B\u3068\u3001\u305D\u306E\u9078\u624B\u306E\u51FA\u308B\u30EC\u30FC\u30B9\u306E\u7DE0\u5207 " + p.lead + " \u5206\u524D\u306B\u901A\u77E5\u304C\u5C4A\u304D\u307E\u3059\u3002";
      return "\u6709\u52B9\u3067\u3059\u3002\u30A2\u30D7\u30EA\u3092\u9589\u3058\u3066\u3044\u3066\u3082\u3001\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\uFF08" + p.favs.length + " \u4EBA\uFF09\u306E\u51FA\u308B\u30EC\u30FC\u30B9\u306E\u7DE0\u5207 " + p.lead + " \u5206\u524D\u306B\u901A\u77E5\u304C\u5C4A\u304D\u307E\u3059\u3002";
    }
    if (st.lost) return "\u901A\u77E5\u306E\u767B\u9332\u304C\u7121\u52B9\u306B\u306A\u3063\u3066\u3044\u307E\u3059\u3002\u3082\u3046\u4E00\u5EA6\u300C\u6709\u52B9\u306B\u3059\u308B\u300D\u3092\u62BC\u3057\u3066\u304F\u3060\u3055\u3044\u3002";
    return "\u6709\u52B9\u306B\u3059\u308B\u3068\u3001\u30A2\u30D7\u30EA\u3092\u9589\u3058\u3066\u3044\u3066\u3082\u7DE0\u5207\u524D\u306B\u901A\u77E5\u304C\u5C4A\u304D\u307E\u3059\u3002\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u306E\u4E00\u89A7\u3068\u901A\u77E5\u306E\u5B9B\u5148\u3092\u3001\u3053\u306E\u30A2\u30D7\u30EA\u306E\u30B5\u30FC\u30D0\uFF08Cloudflare\uFF09\u306B\u4FDD\u5B58\u3057\u307E\u3059\u3002";
  }
  function _syncFavPushUi(opened) {
    if (typeof document === "undefined") return;
    if (opened === true && _pushSupported() && !_pushIsOn() && !_pushBusy) _pushKeyNow();
    var btn = document.getElementById("btnFavPush");
    var tst = document.getElementById("btnFavPushTest");
    var note = document.getElementById("favPushNote");
    var st = _pushState();
    var on = st.on === true;
    if (btn) {
      btn.textContent = on ? "\u7121\u52B9\u306B\u3059\u308B" : "\u6709\u52B9\u306B\u3059\u308B";
      btn.disabled = _pushBusy || !on && !_pushSupported();
    }
    if (tst) {
      tst.style.display = on ? "" : "none";
      tst.disabled = _pushBusy;
    }
    if (note) note.textContent = _pushMsg || _pushDefaultNote(st);
  }
  if (typeof ACTION_HANDLERS === "object" && ACTION_HANDLERS) {
    ACTION_HANDLERS.favPushToggle = function() {
      return _pushIsOn() ? _pushDisable() : _pushEnable();
    };
    ACTION_HANDLERS.favPushTest = function() {
      return _pushTest();
    };
  }
  try {
    if (typeof document !== "undefined" && document && typeof document.addEventListener === "function") {
      document.addEventListener("change", function(ev) {
        var el = ev && ev.target;
        if (el && el.id === "setFavNotify") {
          _pushMsg = "";
          _pushSyncSoon();
          setTimeout(_syncFavPushUi, 0);
        }
      });
    }
    if (typeof setTimeout === "function" && typeof document !== "undefined") {
      setTimeout(function() {
        _pushSync(false);
      }, 5e3);
    }
  } catch (_) {
  }
  globalThis._pushIsOn = _pushIsOn;
  globalThis._pushSupported = _pushSupported;
  globalThis._pushSync = _pushSync;
  globalThis._pushSyncSoon = _pushSyncSoon;
  globalThis._pushEnable = _pushEnable;
  globalThis._pushDisable = _pushDisable;
  globalThis._pushTest = _pushTest;
  globalThis._syncFavPushUi = _syncFavPushUi;
  globalThis._pushPayload = _pushPayload;
  globalThis._pushState = _pushState;
})();

/* BUILD:REPORTING_FAV_PUSH:END */

// P2-1 (Epic 14): ローカル通知 — server push 不要、起動時の差分検知で notify
//   トリガ: loadAllData 完了後、注目レース（boatrace_watched）の確定レースを 1 通知に集約
//   許可: ユーザが明示的に「許可リクエスト」ボタンを押した時のみ requestPermission
function _enableNotifyPermission(){
  if(!capabilities.has('notification')){
    alert('このブラウザは通知に対応していません');
    return;
  }
  Notification.requestPermission().then(function(p){
    var el = document.getElementById('notifyStatus');
    if(el){
      el.textContent = (p === 'granted') ? '✓ 許可済'
                     : (p === 'denied')  ? '× 拒否（ブラウザ設定で変更可）'
                     : '保留';
      el.style.color = (p === 'granted') ? 'var(--success)' : 'var(--text-sub)';
    }
  });
}
function _refreshNotifyStatus(){
  var el = document.getElementById('notifyStatus');
  if(!el || !capabilities.has('notification')) return;
  var p = Notification.permission;
  el.textContent = (p === 'granted') ? '✓ 許可済'
                 : (p === 'denied')  ? '× 拒否'
                 : '未設定';
  el.style.color = (p === 'granted') ? 'var(--success)' : 'var(--text-sub)';
}
// 2026-12-01: 知らせた注目レースを、その日の分だけ覚える（1 レースにつき 1 日 1 回）。
//   前は覚えていなかった（最後に知らせた時刻を書くだけで、読んでいなかった）。起動のたび = 画面の上の「更新」
//   （読み込み直し）を押すたびに、確定している注目レースをすべて知らせていた
//   （利用者の報告「更新を押すたびに琵琶湖の12R確定通知が届く」）。
//   boatrace_notify_seen = { d: 'YYYYMMDD', k: ['11-12', …] }
//   （鍵の名前は関数の中に置く。トップレベルの var は、起動に要る分 (critical) に入る）
function _maybeNotifyNewResults(nowMs){
  var SEEN_KEY = 'boatrace_notify_seen';
  if(!capabilities.has('notification') || Notification.permission !== 'granted') return;
  if(!resultData || typeof resultData !== 'object') return;
  var now = nowMs == null ? Date.now() : nowMs;
  var today = _watchDay(now);
  var watched = _loadWatched(now);
  if(watched.length === 0) return;
  var seen = safeParse(SEEN_KEY, null);
  var known = (seen && seen.d === today && Array.isArray(seen.k)) ? seen.k : [];
  // 前の版が今日すでに知らせていた時（最後に知らせた時刻が今日）は、いま確定している分を「知らせ済み」として覚えるだけ
  //   （版が替わった最初の起動で、同じ通知をもう 1 度出さない）
  var legacy = !seen && _watchDay(Number(safeParse('boatrace_notify_last_seen', 0))) === today;
  var before = known.length;
  var newlyFinished = [];
  watched.forEach(function(w){
    var rd = resultData[w.sid] && resultData[w.sid][w.race];
    if(!rd || !rd.isFinished) return;
    var rdate = String(rd.race_date || '').replace(/-/g, '');
    if(rdate && rdate !== today) return;   // 前の日の結果（朝、今日の分に切り替わる前）
    var key = w.sid + '-' + w.race;
    if(known.indexOf(key) >= 0) return;
    known.push(key);
    if(!legacy) newlyFinished.push({sid:w.sid, race:w.race});
  });
  if(!seen || seen.d !== today || known.length > before) safeSet(SEEN_KEY, { d: today, k: known });
  if(newlyFinished.length === 0) return;
  var sample = newlyFinished.slice(0, 3).map(function(it){
    var name = (typeof STADIUMS !== 'undefined' && STADIUMS[parseInt(it.sid)]) || ('場'+it.sid);
    return name + ' ' + it.race + 'R';
  }).join(' / ');
  var more = newlyFinished.length > 3 ? ' 他' + (newlyFinished.length - 3) + '件' : '';
  try {
    var notif = new Notification('注目レースの結果が確定', {
      body: sample + more,
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      tag: 'boatrace-watched-results',
      renotify: false,
    });
    notif.onclick = function(){
      try { window.focus(); }catch(_){}
      try { showPage('stats'); }catch(_){}
      notif.close();
    };
  } catch(e){
    console.warn('[notify] failed:', e);
  }
}

// P2-2: 注目レースの管理（注目したいレースを localStorage に記録）。
//   2026-11-25: 呼び名を「お気に入りレース」→「注目レース」に（選手の ★ = お気に入り選手 と区別）
//   key: boatrace_watched = [{sid, race, ts}]、上限 100 件のリングバッファ
var _WATCHED_KEY = 'boatrace_watched';
var _WATCHED_MAX = 100;
// その時刻の日付（JST の 'YYYYMMDD'）。数でない時は ''
function _watchDay(ms){
  if(typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '';
  return new Date(ms + 9*3600000).toISOString().slice(0,10).replace(/-/g,'');
}
// 2026-12-01: 注目レースの印は、付けた日のレースのもの（別の日の、同じ場・同じ R には引き継がない）。
//   前は日付を見ていなかった: 前の日までに付けた印が残り、その場の同じ R が確定するたびに「注目レースの結果が確定」が出た。
function _loadWatched(nowMs){
  var all;
  try { all = safeParse(_WATCHED_KEY, []); } catch(_) { all = []; }
  if(!Array.isArray(all)) return [];
  var today = _watchDay(nowMs == null ? Date.now() : nowMs);
  return all.filter(function(w){ return !!w && _watchDay(w.ts) === today; });
}
function _isRaceWatched(sid, rn){
  var arr = _loadWatched();
  return arr.some(function(w){ return String(w.sid)===String(sid) && String(w.race)===String(rn); });
}
function _toggleRaceWatched(sid, rn){
  var arr = _loadWatched();
  var idx = arr.findIndex(function(w){ return String(w.sid)===String(sid) && String(w.race)===String(rn); });
  if(idx >= 0){
    arr.splice(idx, 1);
  } else {
    arr.push({ sid: String(sid), race: String(rn), ts: Date.now() });
    if(arr.length > _WATCHED_MAX) arr = arr.slice(-_WATCHED_MAX);
  }
  try { safeSet(_WATCHED_KEY, arr); } catch(_){}
  // ボタン表示更新
  var btn = document.getElementById('raceStarBtn');
  if(btn){
    var nowOn = !( idx >= 0 );
    btn.textContent = nowOn ? '⭐' : '☆';
  }
}

// P0-4: 詳細画面のタブ切替（lineup / ai / odds）
var _detailTab = 'lineup';   // 今出しているタブ
function _showDetailTab(name){
  if(['lineup','ai','odds'].indexOf(name) < 0) name = 'lineup';
  _detailTab = name;
  var btns = document.querySelectorAll('.detail-tab-btn');
  for(var i=0;i<btns.length;i++){
    var on = btns[i].getAttribute('data-detail-tab') === name;
    btns[i].classList.toggle('active', on);
    btns[i].setAttribute('aria-selected', on ? 'true' : 'false');
  }
  var secs = document.querySelectorAll('.detail-tab-section');
  for(var j=0;j<secs.length;j++){
    var on2 = secs[j].getAttribute('data-detail-section') === name;
    secs[j].classList.toggle('active', on2);
  }
  var dp = document.getElementById('pageDetail');
  if(dp && dp.classList && dp.classList.contains('active')) _persistNavState('detail', currentStadium, currentRace);
  // タブ切替で表示位置を上に戻す（長スクロール対策）
  try { window.scrollTo({ top: 0, behavior: 'auto' }); } catch(_) { window.scrollTo(0,0); }
}

// P0-5: ナビ状態の保存/復元（PWA 再起動時のページ位置保持）
//   sessionStorage は同一タブセッション内のみ保持されるため、
//   タブを閉じれば消える。安全 / シンプル / quota も別枠。
//   2026-12-29: 詳細はどのタブを見ていたかも残す（上の「更新」で読み込み直すと出走表に戻っていた）
function _persistNavState(page, sid, rn){
  try {
    var st = { page: page||'top', sid: sid||null, rn: rn||null, ts: Date.now() };
    if(page === 'detail') st.tab = _detailTab;
    sessionStorage.setItem('boatrace_nav', JSON.stringify(st));
  } catch(_){}
}
function _restoreNavState(){
  var raw = null;
  try { raw = sessionStorage.getItem('boatrace_nav'); }catch(_){ return; }
  if(!raw) return;
  var st = null;
  try { st = JSON.parse(raw); }catch(_){ return; }
  if(!st || !st.page || st.page === 'top') return;
  // 1時間以上前は古いとして無視（ユーザー意図ではない可能性）
  if(!st.ts || Date.now() - st.ts > 3600000) return;
  function ready(){
    if(typeof showPage !== 'function') return false;
    if(st.page === 'races' && typeof openStadium !== 'function') return false;
    if(st.page === 'detail' && typeof openRace !== 'function') return false;
    return true;
  }
  function doRestore(){
    try {
      if(st.page === 'races' && st.sid){ openStadium(st.sid); }
      else if(st.page === 'detail' && st.sid && st.rn){ openRace(st.sid, st.rn); if(st.tab) _showDetailTab(st.tab); }
      else if(st.page === 'stats' || st.page === 'settings' || st.page === 'backtest' || st.page === 'racer'){ showPage(st.page); }
    } catch(e) {
      try{ reportError({type:'warn', msg:'_restoreNavState failed: '+e.message}); }catch(_){}
    }
  }
  if(ready()){ doRestore(); return; }
  // rest 関数の lazy load を最大 6 秒待つ
  var retry = 0;
  var iv = setInterval(function(){
    retry++;
    if(ready()){ clearInterval(iv); doRestore(); }
    else if(retry > 30){ clearInterval(iv); }
  }, 200);
}

// ===============================================
// SCREEN 1: TOP - 4 column stadium grid (REWRITTEN)
// ===============================================

// 次回開催日表示: ISO 'YYYY-MM-DD' → '5/13(火)' or '本日開催'
//   不正値・空値は空文字を返す（呼び出し側で表示制御）
function _formatNextOpen(iso){
  if(!iso || typeof iso !== 'string') return '';
  var m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(!m) return '';
  var d = new Date(parseInt(m[1]), parseInt(m[2])-1, parseInt(m[3]));
  if(isNaN(d.getTime())) return '';
  // FIX: todayStr() は 'YYYYMMDD' 形式（dash 無し）を返すため、
  //   そのまま 'YYYY-MM-DD' な iso と lex 比較すると `-` (45) < `0` (48) で
  //   すべての iso が past 扱いになる。ここでは ISO 形式 (YYYY-MM-DD) に揃える。
  var t = (typeof todayStr === 'function') ? todayStr() : '';
  var todayIso = (t && /^\d{8}$/.test(t)) ? (t.slice(0,4)+'-'+t.slice(4,6)+'-'+t.slice(6,8)) : '';
  // rt-fix3 (2026-06-27): _formatNextOpen は「非開催(グレー)の場」専用に呼ばれる。
  //   非開催の場は定義上「本日開催」ではありえない（開催中ならプログラムに載りアクティブ=青）。
  //   スケジュールデータ(current.json→next_open.json)が古いと、本来終了済/非開催の場の
  //   next_open に今日や過去日付が残り、「次節なのに本日開催」という矛盾表示になっていた。
  //   → 今日・過去の next_open は stale とみなし日付ラベルを出さない（カードは「次節」のみ）。
  //     未来日付のみ「M/D(曜)」を表示する。
  if(todayIso && iso <= todayIso) return '';
  var wd = '日月火水木金土'[d.getDay()];
  return d.getMonth()+1 + '/' + d.getDate() + '(' + wd + ')';
}

// 次回開催日マップ (sid → 'YYYY-MM-DD')
var _nextOpenMap = {};
async function _loadNextOpen(){
  try {
    var r = await fetch('data/schedule/next_open.json', { cache:'no-cache' });
    if(!r.ok) return;
    var j = await r.json();
    _nextOpenMap = (j && j.next_open) ? j.next_open : {};
    // 既に renderStadiums 済みならカードを再描画
    if(typeof renderStadiums === 'function' && document.getElementById('stadiumList')){
      try { renderStadiums(); } catch(_){}
    }
  } catch(_){}
}

// ===============================================
// SCREEN 2: RACE LIST TABLE (REWRITTEN)
// ===============================================

// ===============================================
// SCREEN 3: RACE DETAIL - Macour style (REWRITTEN)
// ===============================================

/* BUILD:REPORTING_RACE_DETAIL:START */
"use strict";
(() => {
  // ../src/reporting/race_detail.js
  function _windDirLabel(wd) {
    wd = +wd;
    if (wd === 17) return "\u7121\u98A8";
    if (!(wd >= 1 && wd <= 16)) return "---";
    if (isTailWind(wd)) return "\u8FFD\u3044\u98A8";
    if (isHeadWind(wd)) return "\u5411\u304B\u3044\u98A8";
    return wd >= 8 && wd <= 10 ? "\u5DE6\u6A2A\u98A8" : "\u53F3\u6A2A\u98A8";
  }
  function _adjWeightOf(pv) {
    if (!pv) return 0;
    return +(pv.racer_adjust_weight != null ? pv.racer_adjust_weight : pv.racer_weight_adjustment) || 0;
  }
  function _weatherBarHtml(preview) {
    if (!preview) return "";
    var w = _pvWeather(preview.weather || preview);
    if (!_wxAny(w)) return '<div class="weather-bar"><span class="weather-item">\u6C17\u8C61: \u672A\u53D6\u5F97</span></div>';
    return '<div class="weather-bar"><span class="weather-item">\u98A8: ' + _windDirLabel(w.wind_direction) + " " + w.wind_speed + 'm</span><span class="weather-item">\u6CE2: ' + w.wave_height + 'cm</span><span class="weather-item">\u6C17\u6E29: ' + (w.temperature || "--") + '\u2103</span><span class="weather-item">\u6C34\u6E29: ' + (w.water_temperature || "--") + "\u2103</span></div>";
  }
  function openRace(sid, rn) {
    var _dpg = document.getElementById("pageDetail");
    var _again = !!(_dpg && _dpg.classList && _dpg.classList.contains("active")) && String(currentStadium) === String(sid) && String(currentRace) === String(rn);
    var _keepY = _again ? window.scrollY || 0 : 0;
    currentStadium = sid;
    currentRace = rn;
    if (typeof globalThis._loadPreviewLive === "function" && typeof globalThis._isPreviewIncomplete === "function") {
      var _pv = (globalThis.previewData || {})[sid] || {};
      var _pclosed = programData && programData[sid] && programData[sid][rn] && programData[sid][rn].race_closed_at;
      var _pcMs = 0;
      if (_pclosed) {
        var _pm = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(_pclosed);
        if (_pm) _pcMs = Date.UTC(+_pm[1], +_pm[2] - 1, +_pm[3], +_pm[4] - 9, +_pm[5], +_pm[6]);
      }
      if (_pcMs && Date.now() > _pcMs - 45 * 6e4 && Date.now() < _pcMs + 15 * 6e4 && globalThis._isPreviewIncomplete(_pv[rn] || null)) {
        globalThis._loadPreviewLive(sid, rn);
      }
    }
    if (typeof globalThis._loadOrigExhibitionLive === "function") globalThis._loadOrigExhibitionLive(sid, rn);
    if (typeof globalThis._loadResultLive === "function" && typeof globalThis._isResultIncomplete === "function") {
      var _rd = (globalThis.resultData || {})[sid] || {};
      var _closed = programData && programData[sid] && programData[sid][rn] && programData[sid][rn].race_closed_at;
      var _closedMs = 0;
      if (_closed) {
        var _m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(_closed);
        if (_m) _closedMs = Date.UTC(+_m[1], +_m[2] - 1, +_m[3], +_m[4] - 9, +_m[5], +_m[6]);
      }
      if (_closedMs && Date.now() > _closedMs + 3 * 6e4 && globalThis._isResultIncomplete(_rd[rn] || null)) {
        globalThis._loadResultLive(sid, rn);
      }
    }
    var name = STADIUMS[parseInt(sid)] || "\u5834" + sid;
    var race = programData[sid][rn];
    var closedAt = race ? race.race_closed_at || "" : "";
    var closedTime = closedAt ? closedAt.split(" ")[1] || "" : "";
    if (closedTime) closedTime = closedTime.slice(0, 5);
    var _watched = typeof _isRaceWatched === "function" ? _isRaceWatched(sid, rn) : false;
    var _starHtml = '<button id="raceStarBtn" aria-label="\u6CE8\u76EE\u30EC\u30FC\u30B9\u306B\u767B\u9332\u30FB\u89E3\u9664" title="\u6CE8\u76EE\u30EC\u30FC\u30B9\uFF08\u7D50\u679C\u306E\u78BA\u5B9A\u3092\u901A\u77E5\uFF09" style="margin-left:8px;background:transparent;border:0;font-size:18px;cursor:pointer;padding:0 4px" data-action="toggleRaceWatched" data-arg-sid="' + sid + '" data-arg-rn="' + rn + '">' + (_watched ? "\u2B50" : "\u2606") + "</button>";
    document.getElementById("detailTitle").innerHTML = name + " " + rn + "R" + (closedTime ? ' <span style="font-size:12px;color:var(--text-dim);font-weight:400">\u7DE0\u5207 ' + closedTime + "</span>" : "") + _starHtml;
    var _infoLine = globalThis._renderRaceInfoLine;
    if (typeof _infoLine === "function") _infoLine(sid, rn);
    document.getElementById("detailBack").onclick = function() {
      openStadium(sid);
    };
    if (!_again && typeof _showDetailTab === "function") _showDetailTab("lineup");
    var preview = previewData && previewData[sid] && previewData[sid][rn] ? previewData[sid][rn] : null;
    var result = resultData && resultData[sid] && resultData[sid][rn] ? resultData[sid][rn] : null;
    var pred = predictRace(sid, parseInt(rn));
    var livePred = pred;
    var _lockedPred = false;
    if (result && result.isFinished) {
      if (pred && typeof savePrediction === "function") savePrediction(todayStr(), sid, rn, pred, result);
      var _lk = _findLockedPred(sid, rn, pred);
      if (_lk) {
        pred = _lk;
        _lockedPred = true;
      }
    }
    var raceOdds = getOddsForRace(sid, rn);
    var popularity = calcPopularity(raceOdds);
    var rdForRace = getRaceDataForRace(sid, rn);
    document.getElementById("oddsRefreshBtn").style.display = "inline-block";
    updateOddsUI();
    var weatherHtml = _weatherBarHtml(preview);
    var _wxBar = weatherHtml;
    var _osmRace = typeof _raceOddsAgeMin === "function" && raceOdds ? _raceOddsAgeMin(raceOdds) : null;
    if (_osmRace != null || oddsData && oddsData.updated_at) {
      var _ot = _osmRace != null ? Date.now() - _osmRace * 6e4 : Date.parse(oddsData.updated_at);
      if (!isNaN(_ot)) {
        var _osm = Math.round((Date.now() - _ot) / 6e4);
        if (_osm >= 30) {
          var _hh = _osm >= 60 ? Math.floor(_osm / 60) + "\u6642\u9593" + _osm % 60 + "\u5206" : _osm + "\u5206";
          weatherHtml = '<div style="background:#FFEBEE;border:2px solid #D32F2F;border-radius:8px;padding:10px;margin:8px 0;color:#D32F2F;font-weight:700;font-size:13px;text-align:center">\u26A0 \u30AA\u30C3\u30BA\u304C ' + _hh + '\u524D\u306E\u30B9\u30CA\u30C3\u30D7\u30B7\u30E7\u30C3\u30C8\u3067\u3059<br><span style="font-size:11px;font-weight:400">\u30EC\u30FC\u30B9\u76F4\u524D\u306E\u5E02\u5834\u3068\u4E56\u96E2\u3057\u3066\u3044\u308B\u53EF\u80FD\u6027\u304C\u3042\u308A\u307E\u3059</span></div>' + weatherHtml;
        }
      }
    }
    if (typeof _raceCancelled === "function" && _raceCancelled(sid, rn)) {
      weatherHtml = '<div style="background:#FFEBEE;border:2px solid #C62828;border-radius:8px;padding:10px;margin:8px 0;color:#C62828;font-weight:700;font-size:14px;text-align:center">\u3053\u306E\u30EC\u30FC\u30B9\u306F\u4E2D\u6B62\u306B\u306A\u308A\u307E\u3057\u305F<br><span style="font-size:11px;font-weight:400">\u5C55\u793A\u30FB\u30AA\u30C3\u30BA\u30FB\u7D50\u679C\u306F\u51FA\u307E\u305B\u3093\uFF08\u4E88\u60F3\u306F\u53C2\u8003\u8868\u793A\uFF09</span></div>' + _wxBar;
    }
    var absentList = absentBoatList(raceAbsentBoats(race, preview, result));
    if (absentList.length) {
      var _abNames = absentList.map(function(n) {
        var b = (race && race.boats || []).filter(function(x) {
          return x && x.racer_boat_number === n;
        })[0];
        return n + "\u53F7\u8247" + (b && b.racer_name ? " " + escText(b.racer_name) : "");
      }).join("\u3001");
      var _abInPred = !!pred && Array.isArray(pred.marks) && pred.marks.some(function(m) {
        return m && absentList.indexOf(m.boat) >= 0;
      });
      weatherHtml = '<div class="absent-note">' + _abNames + " \u306F\u6B20\u5834\u3067\u3059<br><span>" + (_abInPred ? "\u8868\u793A\u4E2D\u306E\u4E88\u60F3\u306F\u3001\u6B20\u5834\u304C\u5206\u304B\u308B\u524D\u306E\u3082\u306E\u3067\u3059" : "\u4E88\u60F3\u3068\u8CB7\u3044\u76EE\u304B\u3089\u5916\u3057\u3066\u3044\u307E\u3059") + "</span></div>" + weatherHtml;
    }
    document.getElementById("detailWeather").innerHTML = weatherHtml;
    var resHtml = "";
    if (result && result.isFinished && result.results && result.results.length > 0) {
      var _rawPlaces = Array.isArray(result.results) ? result.results : [];
      var places = _rawPlaces.filter(function(p) {
        return p && Number.isFinite(p.place) && p.place >= 1 && p.place <= 6 && p.racer_boat_number;
      }).sort(function(a, b) {
        return a.place - b.place;
      });
      resHtml = '<div class="result-box"><div class="result-title">\u30EC\u30FC\u30B9\u7D50\u679C</div>';
      resHtml += '<div class="result-places">';
      places.slice(0, 3).forEach(function(p) {
        resHtml += p.place + "\u7740" + boatBadge(p.racer_boat_number) + " ";
      });
      resHtml += "</div>";
      if (result.technique_number)
        resHtml += '<div style="font-size:11px;margin-bottom:6px">\u6C7A\u307E\u308A\u624B: <b>' + (TECHNIQUE[result.technique_number] || "---") + "</b></div>";
      if (result.refund) {
        ["trifecta", "trio", "exacta"].forEach(function(type) {
          var label = type === "trifecta" ? "3\u9023\u5358" : type === "trio" ? "3\u9023\u8907" : "2\u9023\u5358";
          if (result.refund[type]) {
            result.refund[type].forEach(function(r) {
              resHtml += '<div class="refund-row"><span class="refund-label">' + label + " " + escText(r.combination) + // 2026-11-20: 頭が円記号ではなくバックスラッシュ（"\1,520"）で表示されていた
              '</span><span class="refund-val">\xA5' + (r.amount || r.payout || 0).toLocaleString() + "</span></div>";
            });
          }
        });
      }
      var _out = typeof _raceOutcome === "function" ? _raceOutcome(result) : null;
      if (pred && _lockedPred && _out) {
        var _tb = (pred.trifecta || []).map(function(t) {
          return t.combo;
        });
        var hit = _betsHit(_tb, _out.tri).hit;
        var anaHit = _betsHit(pred.ana, _out.tri).hit;
        var banner = hit && anaHit ? "3\u9023\u5358 \u7684\u4E2D! \uFF0B \u{1F525}\u7A74\u4E88\u60F3 \u7684\u4E2D!" : hit ? "3\u9023\u5358 \u7684\u4E2D!" : anaHit ? "\u{1F525}\u7A74\u4E88\u60F3 \u7684\u4E2D!" : "\u4E0D\u7684\u4E2D";
        resHtml += '<div style="margin-top:8px;font-size:14px;font-weight:700;text-align:center" class="' + (hit || anaHit ? "hit" : "miss") + '">' + banner + "</div>";
        if (pred.backfilled) {
          resHtml += '<div class="c-dim" style="margin-top:2px;font-size:11px;text-align:center">\u7D50\u679C\u304C\u51FA\u305F\u5F8C\u306B\u4F5C\u3063\u305F\u4E88\u60F3\u3067\u3059</div>';
        }
      } else if (pred && !_out) {
        resHtml += '<div style="margin-top:8px;font-size:11px;color:var(--text-dim);text-align:center">\u7D50\u679C\u30C7\u30FC\u30BF\u53D6\u5F97\u4E2D (\u7740\u9806 ' + places.length + "/3 \u4EF6)</div>";
      }
      resHtml += "</div>";
    }
    document.getElementById("detailResult").innerHTML = resHtml;
    var _ctxBoats = {
      race,
      preview,
      pred,
      rdForRace,
      absent: absentList,
      // 2026-11-29: 欠場の艇番（出走表の選手名に「欠場」と出す）
      sid,
      // 2026-11-20: モーター集計 (場 × 番号) の参照に使う
      rn
      // 2026-11-20: 今節成績の補完（_seriesSlotsFor）
    };
    _renderRaceDetailBoats(_ctxBoats);
    var pvMap = _ctxBoats.pvMap;
    var etRankMap = _ctxBoats.etRankMap;
    var stRankMap = _ctxBoats.stRankMap;
    var _oeRace = ((globalThis._origExhibIndex || {})[sid] || {})[rn] || null;
    var _hasOe = false;
    if (_oeRace) {
      for (var _ob in _oeRace) {
        var _oeb = _oeRace[_ob];
        if (_oeb && ((_oeb.lap_time || 0) > 0 || (_oeb.turn_time || 0) > 0 || (_oeb.straight_time || 0) > 0)) {
          _hasOe = true;
          break;
        }
      }
    }
    function _oeRankMap(field) {
      var arr = [];
      for (var b = 1; b <= 6; b++) {
        var v = _oeRace && _oeRace[b] && _oeRace[b][field] || 0;
        if (v > 0) arr.push([b, v]);
      }
      arr.sort(function(a, c) {
        return a[1] - c[1];
      });
      var m = {};
      for (var i = 0; i < arr.length; i++) m[arr[i][0]] = i;
      return m;
    }
    var _lapRk = _hasOe ? _oeRankMap("lap_time") : {};
    var _turnRk = _hasOe ? _oeRankMap("turn_time") : {};
    var _strRk = _hasOe ? _oeRankMap("straight_time") : {};
    function _oeCls(rk) {
      return rk === 0 ? "hl-rank1" : rk === 1 ? "hl-rank2" : rk === 2 ? "hl-rank3" : "";
    }
    var exhHtml = "";
    if (preview && preview.boats || _hasOe) {
      exhHtml = '<div class="section-title">\u5C55\u793A\u60C5\u5831</div>';
      exhHtml += '<div class="detail-table-wrap"><table class="exhibition-table">';
      var _lapLabel = String(sid) === "1" ? "\u534A\u5468" : "\u4E00\u5468";
      exhHtml += "<thead><tr><th>\u67A0</th><th>ST</th><th>\u5C55\u793A</th><th>\u30C1\u30EB\u30C8</th>" + (_hasOe ? "<th>" + _lapLabel + "</th><th>\u307E\u308F\u308A\u8DB3</th><th>\u76F4\u7DDA</th>" : "") + "<th>\u6574\u5099</th><th>\u8ABF\u6574</th></tr></thead><tbody>";
      for (var bn = 1; bn <= 6; bn++) {
        var pv = pvMap[bn];
        var _oebST = _oeRace && _oeRace[bn] || {};
        var stVal = pv && pv.racer_start_timing != null ? pv.racer_start_timing : _oebST.st_time != null ? _oebST.st_time : null;
        var etVal = pv && pv.racer_exhibition_time != null && pv.racer_exhibition_time > 0 ? pv.racer_exhibition_time : (_oebST.ex_time || 0) > 0 ? _oebST.ex_time : null;
        var tiltVal = pv && pv.racer_tilt_adjustment != null ? pv.racer_tilt_adjustment : null;
        var propVal = pv && pv.racer_propeller ? pv.racer_propeller : "";
        var partsVal = pv && pv.racer_parts_replaced ? pv.racer_parts_replaced : "";
        var adjVal = _adjWeightOf(pv);
        var etRk = etRankMap[bn];
        var etCls = etRk === 0 ? "hl-rank1" : etRk === 1 ? "hl-rank2" : etRk === 2 ? "hl-rank3" : "";
        var stRk = stRankMap[bn];
        var stCls = stRk === 0 ? "hl-rank1" : stRk === 1 ? "hl-rank2" : stRk === 2 ? "hl-rank3" : "";
        var stDisp = stVal !== null ? "." + String(Math.abs(pf(stVal) * 100).toFixed(0)).padStart(2, "0") : "---";
        if (stVal !== null && pf(stVal) < 0) stDisp = "F" + stDisp;
        var maintDisp = "";
        if (propVal)
          maintDisp += '<span style="background:#FFF3E0;color:#E65100;padding:1px 4px;border-radius:2px;font-size:11px">P' + escText(propVal) + "</span> ";
        if (partsVal)
          maintDisp += '<span style="background:#E3F2FD;color:#1565C0;padding:1px 4px;border-radius:2px;font-size:11px;font-weight:700">\u2699' + escText(partsVal) + "</span>";
        if (!maintDisp) maintDisp = '<span style="color:#CCC">-</span>';
        var adjDisp = adjVal > 0 ? '<span style="color:var(--warn);font-weight:700">+' + adjVal.toFixed(1) + "</span>" : '<span style="color:#CCC">-</span>';
        exhHtml += "<tr>";
        exhHtml += '<td style="background:' + BOAT_COLORS[bn] + ";color:" + BOAT_TEXT[bn] + ";font-weight:700;border:1px solid " + (bn === 1 ? "#ccc" : "transparent") + '">' + bn + "</td>";
        exhHtml += '<td class="' + stCls + '">' + stDisp + "</td>";
        exhHtml += '<td class="' + etCls + '">' + (etVal !== null ? etVal : "---") + "</td>";
        exhHtml += "<td>" + (tiltVal !== null ? tiltVal : "---") + "</td>";
        if (_hasOe) {
          var _oeb2 = _oeRace[bn] || {};
          var _lap = (_oeb2.lap_time || 0) > 0 ? _oeb2.lap_time.toFixed(2) : "---";
          var _turn = (_oeb2.turn_time || 0) > 0 ? _oeb2.turn_time.toFixed(2) : "---";
          var _str = (_oeb2.straight_time || 0) > 0 ? _oeb2.straight_time.toFixed(2) : "---";
          exhHtml += '<td class="' + _oeCls(_lapRk[bn]) + '">' + _lap + '</td><td class="' + _oeCls(_turnRk[bn]) + '">' + _turn + '</td><td class="' + _oeCls(_strRk[bn]) + '">' + _str + "</td>";
        }
        exhHtml += '<td class="fs-9">' + maintDisp + "</td>";
        exhHtml += "<td>" + adjDisp + "</td>";
        exhHtml += "</tr>";
      }
      exhHtml += "</tbody></table></div>";
      var _oeSupported = !!(globalThis._OE_VENUES && globalThis._OE_VENUES[sid]) || !!(globalThis._OE_FMT && globalThis._OE_FMT[sid]);
      if (_hasOe) {
        exhHtml += '<div style="font-size:11px;color:var(--text-dim);margin-top:4px">' + _lapLabel + "\u30FB\u307E\u308F\u308A\u8DB3\u30FB\u76F4\u7DDA\u306F\u5F53\u8A72\u5834\u30AA\u30D5\u30A3\u30B7\u30E3\u30EB\u30B5\u30A4\u30C8\u306E\u30AA\u30EA\u30B8\u30CA\u30EB\u5C55\u793A\uFF08\u5B9F\u6E2C\uFF09</div>";
      } else if (_oeSupported) {
        exhHtml += '<div style="font-size:11px;color:var(--text-dim);margin-top:4px">\u203B ' + _lapLabel + "\u30FB\u307E\u308F\u308A\u8DB3\u30FB\u76F4\u7DDA\uFF08\u5834\u306E\u30B5\u30A4\u30C8\u306E\u30AA\u30EA\u30B8\u30CA\u30EB\u5C55\u793A\uFF09\u306F\u3001\u307E\u3060\u5C4A\u3044\u3066\u3044\u307E\u305B\u3093\uFF08\u5C55\u793A\u306E\u5F8C\u306B\u53D6\u308A\u307E\u3059\uFF09</div>";
      } else {
        exhHtml += '<div style="font-size:11px;color:var(--text-dim);margin-top:4px">\u203B \u3053\u306E\u5834\u306F\u4E00\u5468\u30FB\u307E\u308F\u308A\u8DB3\u30FB\u76F4\u7DDA\u306E\u30AA\u30EA\u30B8\u30CA\u30EB\u5C55\u793A\u306B\u672A\u5BFE\u5FDC\uFF08boatrace.jp \u516C\u5F0F\u306B\u306F\u975E\u63B2\u8F09\uFF09</div>';
      }
      if (preview && preview.boats) {
        var courseEntries = [];
        var hasCourse = false;
        for (var ci = 1; ci <= 6; ci++) {
          var cpv = preview.boats[String(ci)];
          var cn = cpv && cpv.racer_course_number != null ? cpv.racer_course_number : ci;
          if (cpv && cpv.racer_course_number != null) hasCourse = true;
          courseEntries.push({ boat: ci, course: cn });
        }
        if (hasCourse) {
          courseEntries.sort(function(a, b) {
            return a.course - b.course;
          });
          exhHtml += '<div style="margin:8px 0;text-align:center;font-size:11px;font-weight:700;color:var(--text-sub)">\u9032\u5165\u30B3\u30FC\u30B9</div>';
          exhHtml += '<div class="course-grid">';
          courseEntries.forEach(function(e) {
            exhHtml += '<div class="course-entry" style="background:' + BOAT_COLORS[e.boat] + ";color:" + BOAT_TEXT[e.boat] + ";border:1px solid " + (e.boat === 1 ? "#ccc" : "transparent") + '">' + e.boat + "</div>";
          });
          exhHtml += "</div>";
        }
      }
    }
    document.getElementById("detailExhibition").innerHTML = exhHtml;
    _renderRaceDetailPrediction({
      sid,
      rn,
      race,
      pred,
      lockedPred: _lockedPred,
      livePred,
      preview,
      result,
      popularity,
      raceOdds
    });
    document.getElementById("detailOdds").innerHTML = renderOddsSection(sid, rn, raceOdds, pred, race);
    showPage("detail");
    if (_keepY) window.scrollTo(0, _keepY);
    try {
      _kickOffLiveOddsRefresh(sid, rn);
    } catch (_) {
    }
  }
  function _findLockedPred(sid, rn, livePred) {
    try {
      var s = parseInt(sid), r = parseInt(rn);
      var today = todayStr();
      var h = safeParse("boatrace_history", []);
      var e = null;
      if (typeof _pickHistoryEntry === "function") e = _pickHistoryEntry(h, today, s, r);
      else
        for (var i = h.length - 1; i >= 0; i--) {
          if (h[i] && h[i].date === today && parseInt(h[i].stadium) === s && parseInt(h[i].race) === r) {
            e = h[i];
            break;
          }
        }
      if (!e) return null;
      var snap = e.pred_snapshot;
      if (!snap && e.actual && e.actual.length && typeof _snapshotFromEntry === "function") {
        snap = _snapshotFromEntry(e);
      }
      if (!snap || !Array.isArray(snap.marks) || !snap.marks.length) return null;
      var lp = livePred || {};
      var liveMarkByBoat = {};
      (lp.marks || []).forEach(function(m) {
        if (m && m.boat) liveMarkByBoat[m.boat] = m.mark;
      });
      var marks = snap.marks.map(function(m) {
        return Object.assign({}, m, { mark: m.mark || liveMarkByBoat[m.boat] || "" });
      });
      var combos = function(list) {
        return (Array.isArray(list) ? list : []).map(function(c) {
          return { combo: c };
        });
      };
      return {
        marks,
        trifecta: snap.trifecta || combos(e.trifecta_bets),
        exacta: snap.exacta || combos(e.exacta_bets),
        ana: Array.isArray(e.ana_bets) ? e.ana_bets.slice() : [],
        raceType: snap.raceType || lp.raceType,
        typeCls: snap.typeCls || lp.typeCls,
        typeLabel: snap.typeLabel || lp.typeLabel,
        confidence: snap.confidence != null ? snap.confidence : lp.confidence,
        confStars: snap.confStars != null ? snap.confStars : lp.confStars,
        scenarios: snap.scenarios || lp.scenarios,
        locked: true,
        restored: !!snap.restored,
        // 裏ページで選んだ買い方の、記録した組（lab_picks.js の _renderLabRecord。成績が数える組と同じものを出す）
        lab: e.lab_bets2 || e.lab_bets || e.lab_m || e.lab_na ? { b2: e.lab_bets2, b1: e.lab_bets, wait: !!e.lab_m, na: e.lab_na } : null,
        backfilled: !!e.backfilled
        // 結果の後に作った予想（2026-12-10 から成績に数える。詳細に小さく添える）
      };
    } catch (_) {
    }
    return null;
  }
  globalThis._findLockedPred = _findLockedPred;
  globalThis.openRace = openRace;
  globalThis._windDirLabel = _windDirLabel;
  globalThis._weatherBarHtml = _weatherBarHtml;
  globalThis._adjWeightOf = _adjWeightOf;
})();

/* BUILD:REPORTING_RACE_DETAIL:END */

/* BUILD:DISCOVERY_RACER_STATS:START */
"use strict";
(() => {
  // ../src/discovery/racer_stats_loader.js
  var _racerStatsLoading = false;
  function _loadRacerStatsView(onLoaded) {
    if (globalThis._racerStatsView || _racerStatsLoading || typeof fetch !== "function") return;
    _racerStatsLoading = true;
    fetch("data/db/racer_stats_view.json", { cache: "no-cache" }).then(function(r) {
      return r.ok ? r.json() : null;
    }).then(function(j) {
      if (!j || !j.racers) return;
      globalThis._racerStatsView = j;
      if (typeof onLoaded === "function") onLoaded();
    }).catch(function() {
    }).then(function() {
      _racerStatsLoading = false;
    });
  }
  globalThis._loadRacerStatsView = _loadRacerStatsView;
})();

/* BUILD:DISCOVERY_RACER_STATS:END */
/* BUILD:DISCOVERY_VENUE_TRAITS:START */
"use strict";
(() => {
  // ../src/discovery/venue_traits_loader.js
  var VT_URL = "data/db/venue_traits.json";
  var VT_RETRY_MS = 5 * 6e4;
  var _vtLoad = { loading: false, failedAt: 0 };
  function _vtIsObj(x) {
    return !!x && typeof x === "object" && !Array.isArray(x);
  }
  function _venueTraitsOk(j) {
    if (!_vtIsObj(j) || !_vtIsObj(j.national) || !_vtIsObj(j.venues)) return false;
    if (!Array.isArray(j.national.win) || j.national.win.length !== 6) return false;
    for (var sid = 1; sid <= 24; sid++) {
      var v = j.venues[String(sid)];
      if (_vtIsObj(v) && Array.isArray(v.win) && v.win.length === 6) return true;
    }
    return false;
  }
  function _loadVenueTraits(onLoaded, now) {
    var t = typeof now === "number" ? now : Date.now();
    if (globalThis._venueTraits || _vtLoad.loading || typeof fetch !== "function") return false;
    if (_vtLoad.failedAt && t - _vtLoad.failedAt < VT_RETRY_MS) return false;
    _vtLoad.loading = true;
    fetch(VT_URL, { cache: "no-cache" }).then(function(r) {
      return r && r.ok ? r.json() : null;
    }).then(function(j) {
      if (!_venueTraitsOk(j)) {
        _vtLoad.failedAt = t;
        return;
      }
      _vtLoad.failedAt = 0;
      globalThis._venueTraits = j;
      if (typeof onLoaded === "function") onLoaded();
    }).catch(function() {
      _vtLoad.failedAt = t;
    }).then(function() {
      _vtLoad.loading = false;
    });
    return true;
  }
  globalThis._loadVenueTraits = _loadVenueTraits;
  globalThis._venueTraitsOk = _venueTraitsOk;
})();

/* BUILD:DISCOVERY_VENUE_TRAITS:END */
/* BUILD:REPORTING_VENUE_TRAITS:START */
"use strict";
(() => {
  // ../src/reporting/venue_traits.js
  var VT_DIR_JA = { tail: "\u8FFD\u3044\u98A8", head: "\u5411\u304B\u3044\u98A8", right: "\u53F3\u6A2A\u98A8", left: "\u5DE6\u6A2A\u98A8" };
  var VT_DIRS = ["tail", "head", "right", "left"];
  var VT_SPEED_JA = { 34: "3\u301C4m", 5: "5m\u4EE5\u4E0A" };
  var VT_KIMARITE = ["\u9003\u3052", "\u5DEE\u3057", "\u307E\u304F\u308A", "\u307E\u304F\u308A\u5DEE\u3057"];
  var VT_KIMARITE6 = ["\u9003\u3052", "\u5DEE\u3057", "\u307E\u304F\u308A", "\u307E\u304F\u308A\u5DEE\u3057", "\u629C\u304D", "\u6075\u307E\u308C"];
  var VT_SEASONS = ["\u6625", "\u590F", "\u79CB", "\u51AC"];
  var VT_WATER = ["\u6DE1\u6C34", "\u6D77\u6C34", "\u6C7D\u6C34"];
  var VT_MINUS = "\u2212";
  function _vtNum(x) {
    return typeof x === "number" && Number.isFinite(x) ? x : null;
  }
  function _vtFix(x) {
    var n = _vtNum(x);
    return n === null ? "\u2014" : n.toFixed(1);
  }
  function _vtSigned(x) {
    var n = _vtNum(x);
    if (n === null) return "\u2014";
    var r = Math.round(n * 10) / 10;
    if (r === 0) return "\xB10.0";
    return (r > 0 ? "+" : VT_MINUS) + Math.abs(r).toFixed(1);
  }
  function _vtInt(x) {
    var n = _vtNum(x);
    return n === null ? "\u2014" : Math.round(n).toLocaleString("ja-JP");
  }
  function _vtArr(a, len) {
    return Array.isArray(a) && a.length >= len ? a : null;
  }
  function _vtData(sid) {
    var d = globalThis._venueTraits;
    var id = parseInt(sid, 10);
    if (!d || !d.venues || !d.national || !(id >= 1 && id <= 24)) return null;
    var v = d.venues[String(id)];
    if (!v || !_vtArr(v.win, 6) || _vtNum(v.win[0]) === null) return null;
    if (!_vtArr(d.national.win, 6) || _vtNum(d.national.win[0]) === null) return null;
    return { sid: id, v, nat: d.national, period: d.period && typeof d.period === "object" ? d.period : {} };
  }
  function _vtInLabel(diff) {
    var d = Math.round(diff * 10) / 10;
    if (d >= 4) return "\u30A4\u30F3\u304C\u5F37\u3044";
    if (d >= 1.5) return "\u30A4\u30F3\u3084\u3084\u5F37\u3044";
    if (d > -1.5) return "\u30A4\u30F3\u306F\u5168\u56FD\u4E26\u307F";
    if (d > -4) return "\u30A4\u30F3\u3084\u3084\u5F31\u3044";
    return "\u30A4\u30F3\u304C\u5F31\u3044";
  }
  function _vtLead(v, nat) {
    var c1 = _vtNum(v.win[0]);
    var n1 = _vtNum(nat.win[0]);
    var rank = _vtNum(v.rank);
    var html = "<b>" + _vtInLabel(c1 - n1) + "</b>\uFF081\u30B3\u30FC\u30B91\u7740\u7387 " + c1.toFixed(1) + "%";
    if (rank !== null && rank >= 1 && rank <= 24) html += "\u30FB24\u5834\u4E2D" + Math.round(rank) + "\u4F4D";
    html += "\uFF09";
    var s3 = v.wind ? _vtNum(v.wind.share3) : null;
    if (s3 !== null) {
      var p = Math.round(s3) + "%";
      html += "\u30FB" + (s3 >= 60 ? "\u98A8\u306E\u5F37\u3044\u65E5\u304C\u591A\u3044\uFF083m\u4EE5\u4E0A " + p + "\uFF09" : s3 <= 35 ? "\u98A8\u306E\u5F31\u3044\u65E5\u304C\u591A\u3044\uFF083m\u4EE5\u4E0A " + p + "\uFF09" : "3m\u4EE5\u4E0A\u306E\u98A8 " + p);
    }
    return html;
  }
  function _vtBadge(n) {
    return typeof boatBadge === "function" ? boatBadge(n) : String(n);
  }
  function _vtCls(val, base, th) {
    var a = _vtNum(val);
    var b = _vtNum(base);
    if (a === null || b === null) return "";
    var d = Math.round((a - b) * 10) / 10;
    return d >= th ? ' class="vt-up"' : d <= -th ? ' class="vt-dn"' : "";
  }
  function _vtRow(label, arr, n, cmp, th, cls) {
    var h = "<tr" + (cls ? ' class="' + cls + '"' : "") + "><th>" + label + "</th>";
    for (var i = 0; i < n; i++) h += "<td" + (cmp ? _vtCls(arr[i], cmp[i], th) : "") + ">" + _vtFix(arr[i]) + "</td>";
    return h + "</tr>";
  }
  function _vtCourseHtml(v, nat) {
    var h = '<div class="vt-h">\u30B3\u30FC\u30B9\u5225\uFF08%\uFF09</div><div class="vt-scroll"><table class="vt-t"><tr><th></th>';
    for (var c = 1; c <= 6; c++) h += "<th>" + _vtBadge(c) + "</th>";
    h += "</tr>" + _vtRow("1\u7740\u7387", v.win, 6, nat.win, 2);
    h += _vtRow("\u5168\u56FD", nat.win, 6, null, 0, "vt-nat");
    if (_vtArr(v.top2, 6)) h += _vtRow("2\u9023\u5BFE\u7387", v.top2, 6);
    if (_vtArr(v.top3, 6)) h += _vtRow("3\u9023\u5BFE\u7387", v.top3, 6);
    return h + "</table></div>";
  }
  function _vtKimariteHtml(v, nat) {
    var k = _vtArr(v.kimarite, 4);
    var nk = _vtArr(nat.kimarite, 4);
    if (!k) return "";
    var h = '<div class="vt-h">\u6C7A\u307E\u308A\u624B\uFF08%\uFF09</div><div class="vt-scroll"><table class="vt-t"><tr><th></th>';
    for (var i = 0; i < 4; i++) h += "<th>" + VT_KIMARITE[i] + "</th>";
    h += "</tr>" + _vtRow("\u3053\u306E\u5834", k, 4, nk, 2);
    if (nk) h += _vtRow("\u5168\u56FD", nk, 4, null, 0, "vt-nat");
    return h + "</table></div>";
  }
  function _vtCourseOk(c, lo) {
    return c !== null && c === Math.round(c) && c >= lo && c <= 6;
  }
  function _vtLoseHtml(v, nat) {
    var L = v && v.lose1 && typeof v.lose1 === "object" ? v.lose1 : null;
    var w = L ? _vtArr(L.win, 5) : null;
    if (!w) return "";
    var NL = nat && nat.lose1 && typeof nat.lose1 === "object" ? nat.lose1 : null;
    var c1 = _vtNum(v.win[0]);
    var h = '<div class="vt-h">1\u30B3\u30FC\u30B9\u304C\u8CA0\u3051\u305F\u6642' + (c1 !== null && c1 <= 100 ? "\uFF08\u5168\u30EC\u30FC\u30B9\u306E " + Math.round(100 - c1) + "%\uFF09" : "") + "</div>";
    var nw = NL ? _vtArr(NL.win, 5) : null;
    h += '<div class="vt-h2">\u52DD\u3064\u30B3\u30FC\u30B9\uFF08%\uFF09</div><div class="vt-scroll"><table class="vt-t"><tr><th></th>';
    for (var c = 2; c <= 6; c++) h += "<th>" + _vtBadge(c) + "</th>";
    h += "</tr>" + _vtRow("\u3053\u306E\u5834", w, 5, nw, 2);
    if (nw) h += _vtRow("\u5168\u56FD", nw, 5, null, 0, "vt-nat");
    h += "</table></div>";
    var p2 = _vtArr(L.c1, 2);
    if (p2 && _vtNum(p2[0]) !== null && _vtNum(p2[1]) !== null) {
      var n2 = NL ? _vtArr(NL.c1, 2) : null;
      h += "<div>1\u30B3\u30FC\u30B9\u306E\u8247\u306F 2\u7740 <b>" + _vtFix(p2[0]) + "%</b>\u30FB3\u7740 <b>" + _vtFix(p2[1]) + "%</b>";
      if (n2 && _vtNum(n2[0]) !== null && _vtNum(n2[1]) !== null)
        h += "\uFF08\u5168\u56FD " + _vtFix(n2[0]) + "%\u30FB" + _vtFix(n2[1]) + "%\uFF09";
      h += "</div>";
    }
    var rows = "";
    (Array.isArray(L.pat) ? L.pat : []).forEach(function(p) {
      if (!p || typeof p !== "object") return;
      var pc = _vtNum(p.c);
      var pk = _vtNum(p.k);
      var pp = _vtNum(p.p);
      if (!_vtCourseOk(pc, 2) || !(pk !== null && pk === Math.round(pk) && pk >= 1 && pk <= 6) || pp === null) return;
      var sec = [];
      (Array.isArray(p.s) ? p.s : []).forEach(function(x) {
        var sc = Array.isArray(x) ? _vtNum(x[0]) : null;
        var sp = Array.isArray(x) ? _vtNum(x[1]) : null;
        if (_vtCourseOk(sc, 1) && sc !== pc && sp !== null && sec.length < 2)
          sec.push(_vtBadge(sc) + " " + Math.round(sp) + "%");
      });
      rows += "<tr><th>" + _vtBadge(pc) + " " + VT_KIMARITE6[pk - 1] + "</th><td>" + _vtFix(pp) + "%</td><td>" + (sec.length ? sec.join("\u30FB") : "\u2014") + "</td></tr>";
    });
    if (rows)
      h += '<div class="vt-h2">\u591A\u3044\u52DD\u3061\u65B9\u3068\u3001\u305D\u306E\u6642\u306E2\u7740</div><div class="vt-scroll"><table class="vt-t"><tr><th>\u52DD\u3061\u65B9</th><th>\u5272\u5408</th><th>2\u7740\u306B\u591A\u3044</th></tr>' + rows + "</table></div>";
    var tris = [];
    (Array.isArray(L.tri) ? L.tri : []).forEach(function(x) {
      var combo = Array.isArray(x) && typeof x[0] === "string" && /^[1-6]-[1-6]-[1-6]$/.test(x[0]) ? x[0] : null;
      var tp = Array.isArray(x) ? _vtNum(x[1]) : null;
      if (combo && tp !== null && tris.length < 3) tris.push("<b>" + combo + "</b> " + _vtFix(tp) + "%");
    });
    if (tris.length) h += "<div>\u591A\u30443\u9023\u5358: " + tris.join("\u30FB") + "</div>";
    var pay = _vtArr(L.pay, 2);
    var pw = pay ? _vtNum(pay[0]) : null;
    var pl = pay ? _vtNum(pay[1]) : null;
    if (pw !== null && pl !== null && pw > 0 && pl > 0)
      h += "<div>3\u9023\u5358\u306E\u914D\u5F53\uFF08\u4E2D\u592E\u5024\uFF09: 1\u30B3\u30FC\u30B9\u304C\u52DD\u3064\u3068 <b>" + _vtInt(pw) + "\u5186</b>\u30FB\u8CA0\u3051\u308B\u3068 <b>" + _vtInt(pl) + "\u5186</b></div>";
    h += '<div class="vt-note">\u30B3\u30FC\u30B9\u306F\u5B9F\u969B\u306E\u9032\u5165\u3067\u6570\u3048\u3066\u3044\u307E\u3059\uFF08\u8247\u756A\u3067\u306F\u3042\u308A\u307E\u305B\u3093\uFF09\u3002\u5272\u5408\u306F\u30011\u30B3\u30FC\u30B9\u304C\u8CA0\u3051\u305F\u30EC\u30FC\u30B9\u306E\u4E2D\u3067\u306E\u5024\u3002\u52DD\u3061\u65B9\u306F\u30013\u5E74\u3067100\u30EC\u30FC\u30B9\u4EE5\u4E0A\u3042\u308B\u3082\u306E\u3060\u3051\u3002</div>';
    return h;
  }
  function _vtSeasonHtml(v, nat) {
    var s = _vtArr(v.season, 4);
    var ns = _vtArr(nat.season, 4);
    if (!s) return "";
    var h = '<div class="vt-h">\u5B63\u7BC0\u3054\u3068\u306E1\u30B3\u30FC\u30B91\u7740\u7387\uFF08%\uFF09</div><div class="vt-scroll"><table class="vt-t"><tr><th></th>';
    for (var i = 0; i < 4; i++) h += "<th>" + VT_SEASONS[i] + "</th>";
    h += "</tr>" + _vtRow("\u3053\u306E\u5834", s, 4);
    if (ns) h += _vtRow("\u5168\u56FD", ns, 4, null, 0, "vt-nat");
    return h + "</table></div>";
  }
  function _vtRoughHtml(v, nat) {
    var parts = [];
    if (_vtNum(v.man) !== null) parts.push("\u4E07\u821F\u7387 <b>" + _vtFix(v.man) + "%</b>\uFF08\u5168\u56FD " + _vtFix(nat.man) + "%\uFF09");
    if (_vtNum(v.wakunari) !== null)
      parts.push("\u67A0\u306A\u308A\u7387 <b>" + _vtFix(v.wakunari) + "%</b>\uFF08\u5168\u56FD " + _vtFix(nat.wakunari) + "%\uFF09");
    return parts.length ? '<div class="vt-h">\u8352\u308C\u3084\u3059\u3055\u30FB\u9032\u5165</div><div>' + parts.join("\u30FB") + "</div>" : "";
  }
  function _vtBucketLabel(key) {
    var m = /^(tail|head|right|left)(34|5)$/.exec(String(key));
    return m ? VT_DIR_JA[m[1]] + " " + VT_SPEED_JA[m[2]] : "";
  }
  function _vtWindRows(v) {
    var w = v && v.wind;
    var eff = w && w.eff && typeof w.eff === "object" ? w.eff : null;
    var calm = w ? _vtNum(w.calm_c1) : null;
    if (!eff || calm === null) return [];
    var rows = [];
    Object.keys(eff).forEach(function(key) {
      var label = _vtBucketLabel(key);
      var e = eff[key];
      var n = e ? _vtNum(e.n) : null;
      var pp = e ? _vtNum(e.c1) : null;
      if (!label || n === null || pp === null || n <= 0) return;
      rows.push({ key, label, n, pp, rate: calm + pp });
    });
    rows.sort(function(a, b) {
      return b.n - a.n || (a.key < b.key ? -1 : 1);
    });
    return rows;
  }
  function _vtWindHtml(v, nat) {
    var w = v.wind;
    if (!w || typeof w !== "object") return "";
    var h = '<div class="vt-h">\u98A8</div>';
    var s3 = _vtNum(w.share3);
    var s5 = _vtNum(w.share5);
    if (s3 !== null) {
      h += "<div>3m\u4EE5\u4E0A\u306E\u98A8\u304C\u5439\u304F\u30EC\u30FC\u30B9 <b>" + Math.round(s3) + "%</b>";
      if (s5 !== null) h += "\uFF085m\u4EE5\u4E0A " + Math.round(s5) + "%\uFF09";
      var dirs = _vtArr(w.dirs, 4);
      if (dirs) {
        var ds = [];
        VT_DIRS.forEach(function(d, i2) {
          var p = _vtNum(dirs[i2]);
          if (p !== null && p >= 1) ds.push({ p, t: VT_DIR_JA[d] + " " + Math.round(p) + "%" });
        });
        ds.sort(function(a, b) {
          return b.p - a.p;
        });
        if (ds.length)
          h += "\u3002\u5439\u304F\u6642\u306E\u5411\u304D: " + ds.map(function(x) {
            return x.t;
          }).join("\u30FB");
      }
      h += "</div>";
    }
    var se = _vtArr(w.season3, 4);
    if (se) {
      var parts = [];
      for (var i = 0; i < 4; i++) if (_vtNum(se[i]) !== null) parts.push(VT_SEASONS[i] + " " + Math.round(se[i]) + "%");
      if (parts.length === 4) h += '<div class="vt-sub">\u5B63\u7BC0\u3054\u3068\u306E\u300C3m\u4EE5\u4E0A\u300D: ' + parts.join("\u30FB") + "</div>";
    }
    var ne = nat.wind && nat.wind.eff && typeof nat.wind.eff === "object" ? nat.wind.eff : null;
    var rows = _vtWindRows(v);
    var calm = _vtNum(w.calm_c1);
    if (rows.length && calm !== null) {
      h += '<div class="vt-h2">\u98A8\u3054\u3068\u306E1\u30B3\u30FC\u30B91\u7740\u7387\uFF08\u3053\u306E\u5834\u30FB\u63A8\u5B9A\uFF09</div><div class="vt-scroll"><table class="vt-t"><tr><th>\u98A8</th><th>\u30EC\u30FC\u30B9</th><th>1\u7740\u7387</th><th>\u5DEE</th><th>\u5168\u56FD</th></tr><tr><th>\u5F31\u3044\u98A8\uFF080\u301C2m\uFF09</th><td>' + _vtInt(w.calm_n) + "</td><td>" + calm.toFixed(1) + "%</td><td>\u2014</td><td>\u2014</td></tr>";
      rows.forEach(function(r) {
        var ncell = ne && ne[r.key] ? _vtArr(ne[r.key].c, 4) : null;
        h += "<tr><th>" + r.label + "</th><td>" + _vtInt(r.n) + "</td><td>" + r.rate.toFixed(1) + "%</td><td" + (r.pp >= 1 ? ' class="vt-up"' : r.pp <= -1 ? ' class="vt-dn"' : "") + ">" + _vtSigned(r.pp) + '</td><td class="vt-natc">' + _vtSigned(ncell ? ncell[0] : null) + "</td></tr>";
      });
      h += "</table></div>";
    }
    if (ne) {
      var body = "";
      VT_DIRS.forEach(function(d) {
        ["34", "5"].forEach(function(s) {
          var e = ne[d + s];
          var c = e ? _vtArr(e.c, 4) : null;
          if (!c) return;
          body += "<tr><th>" + _vtBucketLabel(d + s) + "</th>";
          for (var i2 = 0; i2 < 4; i2++) {
            var x = _vtNum(c[i2]);
            body += "<td" + (x !== null && x >= 1 ? ' class="vt-up"' : x !== null && x <= -1 ? ' class="vt-dn"' : "") + ">" + _vtSigned(x) + "</td>";
          }
          body += "</tr>";
        });
      });
      if (body)
        h += '<div class="vt-h2">\u5168\u56FD\u306E\u50BE\u5411\uFF08\u5F31\u3044\u98A8\u306E\u6642\u3068\u6BD4\u3079\u305F1\u7740\u7387\u306E\u5909\u5316\u30FB\u30DD\u30A4\u30F3\u30C8\uFF09</div><div class="vt-scroll"><table class="vt-t"><tr><th>\u98A8</th><th>' + _vtBadge(1) + "</th><th>" + _vtBadge(2) + "</th><th>" + _vtBadge(3) + "</th><th>4\u301C6</th></tr>" + body + "</table></div>";
    }
    h += '<div class="vt-note">\u98A8\u306E\u6570\u5B57\u306F\u3001\u30EC\u30FC\u30B9\u756A\u53F7\u3068\u5B63\u7BC0\u306E\u9055\u3044\u3092\u305D\u308D\u3048\u3001\u5168\u56FD\u306E\u50BE\u5411\u3078\u5BC4\u305B\u305F\u63A8\u5B9A\u3067\u3059\uFF08\u305D\u306E\u98A8\u306E\u30EC\u30FC\u30B9\u304C\u5C11\u306A\u3044\u5834\u307B\u3069\u3001\u5168\u56FD\u306E\u5024\u306B\u8FD1\u304F\u306A\u308A\u307E\u3059\uFF09\u3002\u53F3\u6A2A\u98A8\u306F\u30B9\u30BF\u30F3\u30C9\u5074\u304B\u3089\u3001\u5DE6\u6A2A\u98A8\u306F\u30D0\u30C3\u30AF\u5074\u304B\u3089\u5439\u304F\u98A8\u3002</div>';
    return h;
  }
  function _vtFootHtml(d) {
    var v = d.v;
    var parts = [];
    if (VT_WATER.indexOf(v.water) >= 0)
      parts.push("\u6C34\u9762: " + v.water + (v.tide === true ? "\u30FB\u5E72\u6E80\u5DEE\u3042\u308A" : v.tide === false ? "\u30FB\u5E72\u6E80\u5DEE\u306A\u3057" : ""));
    var from = typeof d.period.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.period.from) ? d.period.from : "";
    var to = typeof d.period.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.period.to) ? d.period.to : "";
    var n = _vtNum(v.n);
    if (from && to && n !== null)
      parts.push("\u96C6\u8A08: " + from.replace(/-/g, "/") + "\u301C" + to.replace(/-/g, "/") + "\uFF08" + _vtInt(n) + "\u30EC\u30FC\u30B9\uFF09");
    return parts.length ? '<div class="vt-note">' + parts.join("\u3002") + "\u3002</div>" : "";
  }
  function _venueTraitsHtml(sid) {
    var d = _vtData(sid);
    if (!d) {
      if (typeof globalThis._loadVenueTraits === "function") globalThis._loadVenueTraits(_vtRefresh);
      return "";
    }
    var open = globalThis._vtOpen === true;
    var name = typeof STADIUMS !== "undefined" && STADIUMS[d.sid] || "";
    return '<div class="vt"><button type="button" class="vt-head" id="vtHead" data-action="vtToggle" aria-expanded="' + (open ? "true" : "false") + '" aria-controls="vtBody"><span class="vt-lead"><span class="vt-tag">\u5834\u306E\u7279\u5FB4</span>' + _vtLead(d.v, d.nat) + '</span><span class="vt-more" id="vtMore">' + (open ? "\u9589\u3058\u308B \u25B4" : "\u304F\u308F\u3057\u304F \u25BE") + '</span></button><div class="vt-body" id="vtBody" role="region" aria-label="' + name + '\u306E\u7279\u5FB4"' + (open ? "" : " hidden") + ">" + _vtCourseHtml(d.v, d.nat) + _vtKimariteHtml(d.v, d.nat) + _vtLoseHtml(d.v, d.nat) + _vtSeasonHtml(d.v, d.nat) + _vtRoughHtml(d.v, d.nat) + _vtWindHtml(d.v, d.nat) + _vtFootHtml(d) + "</div></div>";
  }
  function _vtRefresh() {
    if (typeof document === "undefined") return;
    var page = document.getElementById("pageRaces");
    if (!page || !page.classList || !page.classList.contains("active")) return;
    if (typeof currentStadium === "undefined" || currentStadium == null) return;
    var head = globalThis._racesHead;
    if (typeof head === "function") head(currentStadium);
  }
  function _vtToggle() {
    var open = globalThis._vtOpen !== true;
    globalThis._vtOpen = open;
    if (typeof document === "undefined") return;
    var body = document.getElementById("vtBody");
    var btn = document.getElementById("vtHead");
    var more = document.getElementById("vtMore");
    if (body) body.hidden = !open;
    if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (more) more.textContent = open ? "\u9589\u3058\u308B \u25B4" : "\u304F\u308F\u3057\u304F \u25BE";
  }
  if (typeof ACTION_HANDLERS === "object" && ACTION_HANDLERS) {
    ACTION_HANDLERS.vtToggle = function() {
      _vtToggle();
    };
  }
  globalThis._venueTraitsHtml = _venueTraitsHtml;
  globalThis._vtRefresh = _vtRefresh;
  globalThis._vtToggle = _vtToggle;
  globalThis._vtLead = _vtLead;
  globalThis._vtInLabel = _vtInLabel;
  globalThis._vtWindRows = _vtWindRows;
  globalThis._vtLoseHtml = _vtLoseHtml;
})();

/* BUILD:REPORTING_VENUE_TRAITS:END */
/* BUILD:DISCOVERY_SERIES_POINTS:START */
"use strict";
(() => {
  // ../src/discovery/series_points_loader.js
  var SPO_TTL_MS = 10 * 6e4;
  var SPO_RETRY_MS = 6e4;
  var SPO_TIMEOUT_MS = 25e3;
  var _spOff = {};
  function _spoToday() {
    return typeof todayStr === "function" ? todayStr() : "";
  }
  function _seriesOfficialFor(sid, today) {
    var e = _spOff[String(parseInt(sid, 10))];
    var d = typeof today === "string" ? today : _spoToday();
    if (!e || e.hd !== d) return null;
    if (e.data) return e.data;
    return e.loading ? { loading: true } : null;
  }
  function _loadSeriesOfficial(sid, onLoaded, now) {
    var t = typeof now === "number" ? now : Date.now();
    var n = parseInt(sid, 10);
    var hd = _spoToday();
    if (!(n >= 1 && n <= 24) || !/^\d{8}$/.test(hd) || typeof fetch !== "function") return false;
    var base = typeof WORKER_BASE !== "undefined" && WORKER_BASE ? WORKER_BASE : "";
    if (!base) return false;
    var key = String(n);
    var e = _spOff[key];
    var ttl = e && e.data && e.data.ok && !e.data.stale ? SPO_TTL_MS : SPO_RETRY_MS;
    if (e && e.hd === hd && (e.loading || t - e.at < ttl)) return false;
    var keep = e && e.hd === hd ? e.data : null;
    e = _spOff[key] = { at: t, hd, loading: true, data: keep };
    var opt = { cache: "no-cache" };
    try {
      if (typeof capabilities !== "undefined" && capabilities && typeof capabilities.makeTimeoutSignal === "function") {
        opt.signal = capabilities.makeTimeoutSignal(SPO_TIMEOUT_MS);
      }
    } catch (_) {
    }
    var jcd = (n < 10 ? "0" : "") + n;
    var done = function(j) {
      var cur = _spOff[key];
      if (cur !== e) return;
      e.loading = false;
      if (j && typeof j === "object" && typeof j.ok === "boolean") {
        var fresh = e.data && e.data.ok && !e.data.stale;
        var staleJ = j.ok && j.stale && typeof j.stale === "object";
        if (staleJ && fresh) e.data.last_fail = typeof j.stale.reason === "string" ? j.stale.reason : "error";
        else if (j.ok || !(e.data && e.data.ok)) e.data = j;
        else e.data.last_fail = typeof j.reason === "string" ? j.reason : "error";
      } else if (!(e.data && e.data.ok)) {
        e.data = { ok: false, reason: "network" };
      } else {
        e.data.last_fail = "network";
      }
      if (typeof onLoaded === "function") onLoaded();
    };
    fetch(base + "/api/pointrank?jcd=" + jcd + "&hd=" + hd, opt).then(function(r) {
      return r && r.ok ? r.json() : r && typeof r.json === "function" ? r.json().catch(function() {
        return null;
      }) : null;
    }).then(done, function() {
      done(null);
    });
    return true;
  }
  globalThis._loadSeriesOfficial = _loadSeriesOfficial;
  globalThis._seriesOfficialFor = _seriesOfficialFor;
})();

/* BUILD:DISCOVERY_SERIES_POINTS:END */
/* BUILD:REPORTING_SERIES_POINTS:START */
"use strict";
(() => {
  // ../src/reporting/series_points.js
  var SP_OFF_REASONS = {
    blocked: "\u516C\u5F0F\u30B5\u30A4\u30C8\u306B\u65AD\u3089\u308C\u3066\u3044\u307E\u3059",
    http_403: "\u516C\u5F0F\u30B5\u30A4\u30C8\u306B\u65AD\u3089\u308C\u307E\u3057\u305F",
    http_429: "\u516C\u5F0F\u30B5\u30A4\u30C8\u304C\u6DF7\u307F\u5408\u3063\u3066\u3044\u307E\u3059",
    busy: "\u6DF7\u307F\u5408\u3063\u3066\u3044\u307E\u3059",
    no_table: "\u516C\u5F0F\u30B5\u30A4\u30C8\u306B\u5F97\u70B9\u7387\u306E\u8868\u304C\u3042\u308A\u307E\u305B\u3093",
    no_header: "\u516C\u5F0F\u30B5\u30A4\u30C8\u306E\u30DA\u30FC\u30B8\u306E\u5F62\u304C\u60F3\u5B9A\u3068\u9055\u3044\u307E\u3057\u305F",
    few_rows: "\u516C\u5F0F\u30B5\u30A4\u30C8\u306E\u30DA\u30FC\u30B8\u306E\u5F62\u304C\u60F3\u5B9A\u3068\u9055\u3044\u307E\u3057\u305F",
    network: "\u53D6\u5F97\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F",
    fetch_error: "\u53D6\u5F97\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F",
    // 一般戦は boatrace.jp に表が無く、レース場のサイトの得点率ランキングを読む（Worker の venue_*）
    venue_no_page: "\u30EC\u30FC\u30B9\u5834\u306E\u30B5\u30A4\u30C8\u306B\u5F97\u70B9\u7387\u306E\u30DA\u30FC\u30B8\u304C\u898B\u3064\u304B\u3063\u3066\u3044\u307E\u305B\u3093",
    venue_no_data: "\u30EC\u30FC\u30B9\u5834\u306E\u30B5\u30A4\u30C8\u306B\u307E\u3060\u5F97\u70B9\u7387\u304C\u51FA\u3066\u3044\u307E\u305B\u3093\uFF08\u30EC\u30FC\u30B9\u304C\u7D42\u308F\u308B\u3068\u51FA\u307E\u3059\uFF09",
    venue_no_table: "\u30EC\u30FC\u30B9\u5834\u306E\u30B5\u30A4\u30C8\u306B\u5F97\u70B9\u7387\u306E\u8868\u304C\u3042\u308A\u307E\u305B\u3093\uFF08\u4E88\u9078\u304C\u7D42\u308F\u308B\u3068\u51FA\u3055\u306A\u3044\u5834\u3082\u3042\u308A\u307E\u3059\uFF09",
    venue_no_header: "\u30EC\u30FC\u30B9\u5834\u306E\u30B5\u30A4\u30C8\u306E\u30DA\u30FC\u30B8\u306E\u5F62\u304C\u60F3\u5B9A\u3068\u9055\u3044\u307E\u3057\u305F",
    venue_few_rows: "\u30EC\u30FC\u30B9\u5834\u306E\u30B5\u30A4\u30C8\u306E\u30DA\u30FC\u30B8\u306E\u5F62\u304C\u60F3\u5B9A\u3068\u9055\u3044\u307E\u3057\u305F",
    venue_same_as_official: "\u30EC\u30FC\u30B9\u5834\u306E\u30B5\u30A4\u30C8\u306E\u5F97\u70B9\u7387\u30E9\u30F3\u30AD\u30F3\u30B0\u306F\u516C\u5F0F\u30B5\u30A4\u30C8\u306E\u4E00\u89A7\u3067\u3001\u305D\u3053\u306B\u8868\u304C\u3042\u308A\u307E\u305B\u3093"
  };
  function _spNum(x) {
    return typeof x === "number" && Number.isFinite(x) ? x : null;
  }
  function _spInt(x) {
    var n = _spNum(x);
    return n !== null && n >= 0 && Math.floor(n) === n ? n : null;
  }
  function _spEsc(s) {
    return typeof s === "string" ? escText(s) : "";
  }
  function _spRowsOf(off) {
    if (!off || off.ok !== true || !Array.isArray(off.rows)) return [];
    return off.rows.filter(function(r) {
      return r && typeof r === "object" && _spInt(r.no) !== null && _spNum(r.rate) !== null;
    });
  }
  function _spProgramNames(sid) {
    var names = {};
    var st = typeof programData !== "undefined" && programData ? programData[String(sid)] : null;
    if (!st || typeof st !== "object") return names;
    Object.keys(st).forEach(function(rno) {
      var boats = st[rno] && Array.isArray(st[rno].boats) ? st[rno].boats : [];
      boats.forEach(function(b) {
        if (b && b.racer_number && typeof b.racer_name === "string" && b.racer_name) names[b.racer_number] = b.racer_name;
      });
    });
    return names;
  }
  function _spName(r, names) {
    if (typeof r.name === "string" && r.name) return r.name;
    return names[r.no] || "";
  }
  function _spWhy(reason) {
    var why = SP_OFF_REASONS[reason];
    if (!why) why = /^venue_/.test(String(reason)) ? "\u30EC\u30FC\u30B9\u5834\u306E\u30B5\u30A4\u30C8\u304B\u3089\u8AAD\u3081\u307E\u305B\u3093\u3067\u3057\u305F" : "\u53D6\u5F97\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F";
    return why;
  }
  function _spHm(iso) {
    var t = Date.parse(iso);
    if (!isFinite(t)) return "";
    var d = new Date(t + 9 * 3600 * 1e3);
    var p = function(n) {
      return (n < 10 ? "0" : "") + n;
    };
    return p(d.getUTCHours()) + ":" + p(d.getUTCMinutes());
  }
  function _spWhen(iso) {
    var t = Date.parse(iso);
    if (!isFinite(t)) return "";
    var d = new Date(t + 9 * 3600 * 1e3);
    var ymd = d.getUTCFullYear() * 1e4 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
    var today = typeof todayStr === "function" ? todayStr() : "";
    var hm = _spHm(iso);
    return String(ymd) === today ? hm : d.getUTCMonth() + 1 + "/" + d.getUTCDate() + " " + hm;
  }
  function _spStaleFits(rows, names) {
    var known = Object.keys(names || {});
    if (!known.length || !rows.length) return true;
    var inTable = {};
    rows.forEach(function(r) {
      inTable[r.no] = true;
    });
    var hit = known.filter(function(no) {
      return inTable[no] === true;
    }).length;
    return hit * 2 >= known.length;
  }
  function _spGroups(rows) {
    var multi = rows.some(function(r) {
      return _spInt(r.g) !== null;
    });
    if (!multi) return [rows];
    var order = [];
    var by = {};
    rows.forEach(function(r) {
      var g = _spInt(r.g);
      var k = g === null ? "x" : String(g);
      if (!by[k]) {
        by[k] = [];
        order.push(k);
      }
      by[k].push(r);
    });
    return order.map(function(k) {
      return by[k];
    });
  }
  function _spGroupLabel(sid, groups, i) {
    var st = typeof programData !== "undefined" && programData ? programData[String(sid)] : null;
    var mine = groups.map(function(g) {
      var m = {};
      g.forEach(function(r) {
        m[r.no] = true;
      });
      return m;
    });
    var rnos = [];
    var subs = {};
    if (st && typeof st === "object") {
      Object.keys(st).forEach(function(k) {
        var race = st[k];
        var boats = race && Array.isArray(race.boats) ? race.boats : [];
        var best = -1;
        var bestN = 0;
        mine.forEach(function(m, gi) {
          var c = boats.filter(function(b2) {
            return b2 && m[b2.racer_number];
          }).length;
          if (c > bestN) {
            bestN = c;
            best = gi;
          }
        });
        var hit = best === i;
        var rno = parseInt(k, 10);
        if (!hit || !(rno >= 1 && rno <= 12)) return;
        rnos.push(rno);
        var sub = typeof race.race_subtitle === "string" ? race.race_subtitle.trim() : "";
        if (sub) subs[sub] = (subs[sub] || 0) + 1;
      });
    }
    if (!rnos.length) return "\u8868 " + (i + 1);
    rnos.sort(function(a2, b2) {
      return a2 - b2;
    });
    var parts = [];
    for (var a = 0; a < rnos.length; ) {
      var b = a;
      while (b + 1 < rnos.length && rnos[b + 1] === rnos[b] + 1) b++;
      parts.push(b - a >= 2 ? rnos[a] + "R\u301C" + rnos[b] + "R" : rnos.slice(a, b + 1).join("R\u30FB") + "R");
      a = b + 1;
    }
    var top = "";
    Object.keys(subs).forEach(function(k) {
      if (!top || subs[k] > subs[top]) top = k;
    });
    return _spEsc(parts.join("\u30FB") + (top ? "\uFF08" + top + "\uFF09" : ""));
  }
  function _spTop(rows, names) {
    var top = rows[0];
    var name = _spEsc(_spName(top, names || {})) || String(top.no);
    return _spInt(top.rank) === 1 ? "1\u4F4D " + name + " " + top.rate.toFixed(2) : rows.length + "\u4EBA";
  }
  function _spLead(off, names, sid) {
    if (off && off.loading) return "\u53D6\u308A\u306B\u884C\u3063\u3066\u3044\u307E\u3059";
    var rows = _spRowsOf(off);
    if (!rows.length) return "\u51FA\u305B\u307E\u305B\u3093\uFF08" + _spWhy(off && off.reason) + "\uFF09";
    var hm = off.stale ? _spWhen(off.fetched_at) : _spHm(off.fetched_at);
    var groups = _spGroups(rows);
    var s = groups.length === 1 ? _spTop(rows, names) : groups.map(function(g, i) {
      return _spGroupLabel(sid, groups, i) + " " + _spTop(g, names);
    }).join("\u3001");
    return s + (hm ? "\uFF08" + hm + " \u6642\u70B9\uFF09" : "");
  }
  function _spRowHtml(r, names) {
    var rank = _spInt(r.rank);
    var n = _spInt(r.n);
    var pts = _spNum(r.pts);
    var h = "<tr><td>" + (rank !== null ? rank : "\u2212") + "</td>";
    h += '<th class="racer-link" role="button" tabindex="0" data-action="openRacer" data-arg-id="' + r.no + '">' + (_spEsc(_spName(r, names)) || String(r.no)) + "</th>";
    h += "<td>" + (n !== null ? n : "\u2212") + "</td><td>" + (pts !== null ? pts : "\u2212") + "</td>";
    h += "<td><b>" + r.rate.toFixed(2) + "</b></td>";
    return h + "</tr>";
  }
  function _spTableHtml(rows, names) {
    var h = '<div class="vt-scroll"><table class="vt-t sp-t"><tr><th>\u9806\u4F4D</th><th>\u9078\u624B</th><th>\u8D70</th><th>\u5F97\u70B9</th><th>\u5F97\u70B9\u7387</th></tr>';
    rows.forEach(function(r) {
      h += _spRowHtml(r, names);
    });
    return h + "</table></div>";
  }
  function _spTablesHtml(sid, rows, names) {
    var groups = _spGroups(rows);
    if (groups.length === 1) return _spTableHtml(rows, names);
    return groups.map(function(g, i) {
      return '<div class="vt-note"><b>' + _spGroupLabel(sid, groups, i) + "</b></div>" + _spTableHtml(g, names);
    }).join("");
  }
  function _spNoteHtml(off, groups) {
    var s = (off.source === "venue" ? (off.official_refused === "fetch_error" ? "\u516C\u5F0F\u30B5\u30A4\u30C8\u306B\u3064\u306A\u304C\u3089\u306A\u304B\u3063\u305F\u306E\u3067\u3001" : typeof off.official_refused === "string" ? "\u516C\u5F0F\u30B5\u30A4\u30C8\u306B\u65AD\u3089\u308C\u305F\u306E\u3067\u3001" : "") + "\u30EC\u30FC\u30B9\u5834\u306E\u30B5\u30A4\u30C8\u306E\u5F97\u70B9\u7387\u30E9\u30F3\u30AD\u30F3\u30B0" : "\u516C\u5F0F\u30B5\u30A4\u30C8\u306E\u5F97\u70B9\u7387\u4E00\u89A7") + "\u306E\u5024\u3067\u3059\uFF08\u4E8B\u6545\u306E\u6E1B\u70B9\u3084\u30C9\u30EA\u30FC\u30E0\u6226\u30FB\u9078\u629C\u6226\u306E\u70B9\u304C\u5165\u3063\u3066\u3044\u307E\u3059\uFF09\u3002";
    if (groups.length > 1) {
      s += "\u5225\u3005\u306E\u958B\u50AC\u306E\u8868\u306A\u306E\u3067\u3001\u9806\u4F4D\u3068\u5F97\u70B9\u7387\u306F\u8868\u3054\u3068\u3067\u3059\u3002";
      var seen = {};
      var both = groups.some(function(g, gi) {
        return g.some(function(r) {
          if (seen[r.no] !== void 0 && seen[r.no] !== gi) return true;
          seen[r.no] = gi;
          return false;
        });
      });
      if (both) s += "\u540C\u3058\u9078\u624B\u304C\u4E21\u65B9\u306E\u8868\u306B\u8F09\u3063\u3066\u3044\u308B\u3053\u3068\u304C\u3042\u308A\u307E\u3059\uFF08\u516C\u5F0F\u306E\u8868\u306E\u3068\u304A\u308A\uFF09\u3002";
    }
    if (off.stale && typeof off.stale === "object") {
      var when = _spWhen(off.fetched_at);
      s += "\u516C\u5F0F\u30B5\u30A4\u30C8\u304B\u3089\u4ECA\u306F\u53D6\u308C\u306A\u3044\u306E\u3067\u3001\u524D\u306B\u53D6\u3063\u305F\u8868\u3067\u3059" + (when ? "\uFF08" + when + " \u6642\u70B9\uFF09" : "") + "\u3002";
    } else if (typeof off.last_fail === "string") s += "\u6700\u65B0\u306E\u53D6\u5F97\u306B\u5931\u6557\u3057\u305F\u306E\u3067\u3001\u524D\u306B\u53D6\u3063\u305F\u5024\u3067\u3059\u3002";
    return '<div class="vt-note">' + s + "</div>";
  }
  function _seriesPointsHtml(sid) {
    if (typeof globalThis._loadSeriesOfficial === "function") globalThis._loadSeriesOfficial(sid, _spRefresh);
    var of = globalThis._seriesOfficialFor;
    var off = typeof of === "function" ? of(sid) : null;
    if (!off) return "";
    var names = _spProgramNames(sid);
    if (off.stale && typeof off.stale === "object" && !_spStaleFits(_spRowsOf(off), names)) {
      off = { ok: false, reason: typeof off.stale.reason === "string" ? off.stale.reason : "fetch_error" };
    }
    var rows = _spRowsOf(off);
    var lead = '<span class="vt-lead"><span class="vt-tag">\u5F97\u70B9\u7387</span>' + _spLead(off, names, sid) + "</span>";
    if (!rows.length) return '<div class="vt"><div class="vt-head">' + lead + "</div></div>";
    var open = globalThis._spOpen === true;
    var name = typeof STADIUMS !== "undefined" && STADIUMS[parseInt(sid, 10)] || "";
    return '<div class="vt"><button type="button" class="vt-head" id="spHead" data-action="spToggle" aria-expanded="' + (open ? "true" : "false") + '" aria-controls="spBody">' + lead + '<span class="vt-more" id="spMore">' + (open ? "\u9589\u3058\u308B \u25B4" : "\u304F\u308F\u3057\u304F \u25BE") + '</span></button><div class="vt-body" id="spBody" role="region" aria-label="' + name + '\u306E\u5F97\u70B9\u7387"' + (open ? "" : " hidden") + ">" + _spTablesHtml(sid, rows, names) + _spNoteHtml(off, _spGroups(rows)) + "</div></div>";
  }
  function _spRefresh() {
    if (typeof document === "undefined") return;
    var page = document.getElementById("pageRaces");
    if (!page || !page.classList || !page.classList.contains("active")) return;
    if (typeof currentStadium === "undefined" || currentStadium == null) return;
    var head = globalThis._racesHead;
    if (typeof head !== "function") return;
    var had = document.activeElement && document.activeElement.id === "spHead";
    head(currentStadium);
    if (had) {
      var btn = document.getElementById("spHead");
      if (btn && typeof btn.focus === "function") btn.focus();
    }
  }
  function _spToggle() {
    var open = globalThis._spOpen !== true;
    globalThis._spOpen = open;
    if (typeof document === "undefined") return;
    var body = document.getElementById("spBody");
    var btn = document.getElementById("spHead");
    var more = document.getElementById("spMore");
    if (body) body.hidden = !open;
    if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (more) more.textContent = open ? "\u9589\u3058\u308B \u25B4" : "\u304F\u308F\u3057\u304F \u25BE";
  }
  if (typeof ACTION_HANDLERS === "object" && ACTION_HANDLERS) {
    ACTION_HANDLERS.spToggle = function() {
      _spToggle();
    };
  }
  globalThis._seriesPointsHtml = _seriesPointsHtml;
  globalThis._spRefresh = _spRefresh;
  globalThis._spToggle = _spToggle;
  globalThis._spLead = _spLead;
  globalThis._spRowsOf = _spRowsOf;
  globalThis._spGroups = _spGroups;
})();

/* BUILD:REPORTING_SERIES_POINTS:END */
/* BUILD:REPORTING_RACE_DETAIL_BOATS:START */
"use strict";
(() => {
  // ../src/reporting/race_detail_boats.js
  function _renderRaceDetailBoats(ctx) {
    var race = ctx.race;
    var preview = ctx.preview;
    var pred = ctx.pred;
    var rdForRace = ctx.rdForRace;
    var boatsHtml = "";
    if (race && race.boats && Array.isArray(race.boats)) {
      var boatMap = {};
      race.boats.forEach(function(bt2) {
        if (bt2 && bt2.racer_boat_number) boatMap[bt2.racer_boat_number] = bt2;
      });
      var pvMap = {};
      if (preview && preview.boats) {
        for (var pi = 1; pi <= 6; pi++) {
          if (preview.boats[String(pi)]) pvMap[pi] = preview.boats[String(pi)];
        }
      }
      var etTimes = [], stTimes = [];
      for (var ri = 1; ri <= 6; ri++) {
        var pvi = pvMap[ri];
        etTimes.push({
          boat: ri,
          val: pvi && pvi.racer_exhibition_time != null && pvi.racer_exhibition_time > 0 ? pf(pvi.racer_exhibition_time) : 999
        });
        var _stv = pvi && pvi.racer_start_timing != null ? pf(pvi.racer_start_timing) : 999;
        if (_stv < 0) _stv = 999;
        stTimes.push({ boat: ri, val: _stv });
      }
      etTimes.sort(function(a, b) {
        return a.val - b.val;
      });
      stTimes.sort(function(a, b) {
        return a.val - b.val;
      });
      var etRankMap = {}, stRankMap = {};
      etTimes.forEach(function(e, i2) {
        if (e.val < 999) etRankMap[e.boat] = i2;
      });
      stTimes.forEach(function(e, i2) {
        if (e.val < 999) stRankMap[e.boat] = i2;
      });
      var favSet = typeof _favIdSet === "function" ? _favIdSet() : {};
      boatsHtml = _racerRankTable(boatMap, pvMap, ctx.sid, ctx.absent, favSet);
      boatsHtml += '<div class="section-title">\u51FA\u8D70\u8868<span class="sec-hint">\u9078\u624B\u540D\u3092\u62BC\u3059\u3068\u9078\u624B\u306E\u6210\u7E3E</span></div>';
      boatsHtml += '<div class="detail-table-wrap"><table class="detail-table">';
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        boatsHtml += '<td class="boat-col-header" style="background:' + BOAT_COLORS[bn] + ";color:" + BOAT_TEXT[bn] + ";border:1px solid " + (bn === 1 ? "#ccc" : "transparent") + '">' + bn + "\u53F7\u8247</td>";
      }
      boatsHtml += "<th>\u67A0</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var cn = bt.racer_class_number || 4;
        boatsHtml += '<td><span style="background:' + CLASS_COLOR[cn] + ';color:#fff;padding:1px 6px;border-radius:3px;font-size:11px;font-weight:700">' + CLASS_NAME[cn] + "</span></td>";
      }
      boatsHtml += "<th>\u7D1A</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var rid = bt.racer_number || 0;
        boatsHtml += "<td><b>" + rid + '</b> <span class="fs-9 c-dim">-\u671F</span></td>';
      }
      boatsHtml += "<th>\u767B\u756A</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var nameColor = bn === 1 ? "var(--text)" : BOAT_COLORS[bn];
        if (bn === 5) nameColor = "#B8860B";
        var m = pred ? pred.marks.find(function(x) {
          return x.boat === bn;
        }) : null;
        var markStr = m ? ' <span style="font-size:11px;color:var(--accent)">' + m.mark + "</span>" : "";
        var isAbsent = Array.isArray(ctx.absent) && ctx.absent.indexOf(bn) >= 0;
        if (isAbsent) {
          nameColor = "var(--text-dim)";
          markStr = ' <span class="absent-tag">\u6B20\u5834</span>';
        }
        var rid = bt.racer_number || 0;
        var photoHtml = rid ? '<img class="racer-photo" src="data/photos/' + rid + `.jpg" loading="lazy" alt="" onerror="this.dataset.broken='1'">` : "";
        boatsHtml += (rid ? '<td class="racer-link" role="button" tabindex="0" data-action="openRacer" data-arg-id="' + rid + '">' : "<td>") + photoHtml + (rid ? '<span class="fav-mark" data-fav-mark="' + rid + '"' + (favSet[String(rid)] ? "" : " hidden") + ">\u2605</span>" : "") + '<span style="font-weight:700;font-size:13px;color:' + nameColor + (isAbsent ? ";text-decoration:line-through" : "") + '">' + escText(bt.racer_name || "") + "</span>" + markStr + "</td>";
      }
      boatsHtml += "<th>\u9078\u624B</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var age = bt.racer_age || "-";
        var branch = bt.racer_branch_name || "-";
        var weight = bt.racer_weight || "-";
        boatsHtml += '<td style="font-size:11px">' + age + "\u6B73/" + escText(branch) + "<br>" + weight + "kg</td>";
      }
      boatsHtml += "<th>\u5E74\u9F62\u7B49</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var fc = bt.racer_flying_count || 0;
        var lc = bt.racer_late_start_count_in_current_term || 0;
        var flStr = "F" + fc + "/L" + lc;
        if (fc > 0) flStr = '<span style="color:var(--danger);font-weight:700">F' + fc + "</span>/L" + lc;
        boatsHtml += "<td>" + flStr + "</td>";
      }
      boatsHtml += "<th>F/L</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var form = getRacerForm(bt.racer_number || 0);
        var div = pred && pred.divergence ? pred.divergence[bn] : null;
        var badges = racerBadges(bt, form, div);
        boatsHtml += "<td>" + (badges || "-") + "</td>";
      }
      boatsHtml += "<th>\u7279\u5FB4</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var mr = pf(bt.racer_assigned_motor_top_2_percent);
        var me = motorEvalGrade(mr);
        boatsHtml += '<td><span class="' + me.cls + '">' + me.grade + '</span> <span class="dt-me">' + me.label + "</span></td>";
      }
      boatsHtml += "<th>\u30E2\u30FC\u30BF\u30FC</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var mNum = bt.racer_assigned_motor_number || "-";
        var mr2 = pf(bt.racer_assigned_motor_top_2_percent);
        var hlCls = mr2 >= 40 ? "hl-pink" : "";
        boatsHtml += '<td class="' + hlCls + '"><b>' + mNum + '</b><br><span class="fs-9">' + mr2.toFixed(1) + "%</span></td>";
      }
      boatsHtml += "<th>\u30E2\u30FC\u30BF\u30FC</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var wr = pf(bt.racer_national_top_1_percent);
        var t2 = pf(bt.racer_national_top_2_percent);
        var hlCls = wr >= 6 ? "hl-pink" : "";
        boatsHtml += '<td class="' + hlCls + '"><b>' + wr.toFixed(2) + '</b><br><span class="fs-9">' + t2.toFixed(1) + "%</span></td>";
      }
      boatsHtml += "<th>\u5168\u56FD\u52DD\u7387<br>2\u9023\u7387</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var lwr = pf(bt.racer_local_top_1_percent);
        var lt2 = pf(bt.racer_local_top_2_percent);
        var hlCls = lwr >= 6 ? "hl-pink" : "";
        boatsHtml += '<td class="' + hlCls + '"><b>' + lwr.toFixed(2) + '</b><br><span class="fs-9">' + lt2.toFixed(1) + "%</span></td>";
      }
      boatsHtml += "<th>\u5F53\u5730\u52DD\u7387<br>2\u9023\u7387</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var avgSt = pf(bt.racer_average_start_timing);
        boatsHtml += "<td>" + (bt.racer_average_start_timing != null ? avgSt.toFixed(2) : "---") + "</td>";
      }
      boatsHtml += "<th>\u5E73\u5747ST</th></tr>";
      boatsHtml += "<tr>";
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        if (!bt) {
          boatsHtml += "<td>-</td>";
          continue;
        }
        var bNum = bt.racer_assigned_boat_number || "-";
        var br2 = pf(bt.racer_assigned_boat_top_2_percent);
        var hlCls = br2 >= 40 ? "hl-pink" : "";
        boatsHtml += '<td class="' + hlCls + '"><b>' + bNum + '</b><br><span class="fs-9">' + br2.toFixed(1) + "%</span></td>";
      }
      boatsHtml += "<th>\u30DC\u30FC\u30C8</th></tr>";
      boatsHtml += _racerStatsRows(boatMap, pvMap, ctx.sid);
      {
        var boatsSeries = [];
        var maxNonNull = 0;
        for (var bn = 1; bn <= 6; bn++) {
          var bt = boatMap[bn];
          var rid = bt ? bt.racer_number || 0 : 0;
          var arr = _seriesSlotsFor(ctx.sid, rdForRace, bn, rid);
          boatsSeries.push(arr);
          for (var i = 0; i < arr.length; i++) {
            if (arr[i] != null && i + 1 > maxNonNull) maxNonNull = i + 1;
          }
        }
        if (maxNonNull > 0) {
          var pairs = Math.ceil(maxNonNull / 2);
          var DAY_LABELS = ["\u521D\u65E5", "2\u65E5\u76EE", "3\u65E5\u76EE", "4\u65E5\u76EE", "5\u65E5\u76EE", "\u6E96\u512A", "\u6700\u7D42"];
          for (var p = 0; p < pairs; p++) {
            for (var slot = 0; slot < 2; slot++) {
              var idx = p * 2 + slot;
              if (idx >= maxNonNull) break;
              boatsHtml += "<tr>";
              for (var bi = 0; bi < 6; bi++) {
                boatsHtml += renderSeriesCell(boatsSeries[bi][idx]);
              }
              if (slot === 0) {
                var rs = idx + 1 < maxNonNull ? 2 : 1;
                boatsHtml += '<th rowspan="' + rs + '" class="series-day-th">' + (DAY_LABELS[p] || p + 1 + "\u65E5\u76EE") + "</th>";
              }
              boatsHtml += "</tr>";
            }
          }
        }
      }
      boatsHtml += "</table></div>";
    }
    document.getElementById("detailBoats").innerHTML = boatsHtml;
    ctx.boatMap = boatMap;
    ctx.pvMap = pvMap;
    ctx.etRankMap = etRankMap;
    ctx.stRankMap = stRankMap;
  }
  var SERIES_SLOTS = 14;
  function _seriesDayNum(label) {
    if (!label) return null;
    var s = String(label);
    if (s.indexOf("\u521D\u65E5") === 0) return 1;
    var m = s.replace(/[０-９]/g, function(c) {
      return String.fromCharCode(c.charCodeAt(0) - 65248);
    }).match(/(\d+)\s*日目/);
    return m ? parseInt(m[1], 10) : null;
  }
  function _stStr(v) {
    if (v == null || v === "") return "";
    var f = parseFloat(v);
    if (isNaN(f)) return "";
    if (f < 0) return "F";
    return f < 1 ? f.toFixed(2).replace(/^0/, "") : f.toFixed(2);
  }
  function _seriesNextDay(Ss) {
    return Ss.held === false ? Ss.day : Ss.day + 1;
  }
  function _seriesSlotsFor(sid, rdForRace, bn, rid) {
    var today = typeof todayStr === "function" ? todayStr() : "";
    var yday = typeof jstYmd === "function" ? jstYmd(-1) : "";
    var S = globalThis._seriesData;
    var Ss = S && S.stadiums ? S.stadiums[String(sid)] : null;
    var slots = null;
    var day = null;
    if (Ss && S.date === today && rid && Ss.racers[String(rid)]) {
      slots = Ss.racers[String(rid)].slice();
      day = Ss.day;
    }
    if (!slots && rdForRace && rdForRace.boats) {
      var rb = rdForRace.boats.find(function(b) {
        return rid && b.racer_number === rid || b.boat_number === bn;
      });
      if (rb) slots = (rb.current_series_results || []).slice();
      day = _seriesDayNum(rdForRace.day_label);
    }
    if (!slots && Ss && S.date === yday && !Ss.final && Ss.day) {
      if (rid && Ss.racers[String(rid)]) slots = Ss.racers[String(rid)].slice();
      day = _seriesNextDay(Ss);
    }
    if (day == null && Ss && Ss.day && !Ss.final)
      day = S.date === today ? Ss.day : S.date === yday ? _seriesNextDay(Ss) : null;
    if (!slots) {
      if (!day) return [];
      slots = [];
    }
    while (slots.length < SERIES_SLOTS) slots.push(null);
    if (!day || day > SERIES_SLOTS / 2 || !rid) return slots;
    var st = programData && programData[sid];
    if (!st) return slots;
    var base = (day - 1) * 2;
    var k = 0;
    var rnos = Object.keys(st).sort(function(a, b) {
      return parseInt(a) - parseInt(b);
    });
    for (var i = 0; i < rnos.length && k < 2; i++) {
      var race = st[rnos[i]];
      var pb = race && race.boats ? race.boats.find(function(b) {
        return b.racer_number === rid;
      }) : null;
      if (!pb) continue;
      var res = resultData && resultData[sid] && resultData[sid][rnos[i]];
      if (res && res.isFinished && res.results) {
        var wb = pb.racer_boat_number;
        var rr = res.results.find(function(x) {
          return x.racer_boat_number === wb;
        });
        var hasSt = rr && rr.racer_start_timing != null;
        slots[base + k] = {
          waku: wb,
          course: rr && hasSt ? rr.racer_course_number : null,
          place: rr ? rr.place : null,
          st: rr && hasSt ? _stStr(rr.racer_start_timing) : ""
        };
      }
      k++;
    }
    return slots;
  }
  var TECH_SHORT = { 1: "\u9003\u3052", 2: "\u5DEE\u3057", 3: "\u307E\u304F\u308A", 4: "\u6372\u308A\u5DEE\u3057", 5: "\u629C\u304D", 6: "\u6075\u307E\u308C" };
  var LOSS_SHORT = { 2: "\u5DEE\u3055\u308C", 3: "\u6372\u3089\u308C", 4: "\u6372\u3089\u308C\u5DEE\u3057", 5: "\u629C\u304B\u308C", 6: "\u6075\u307E\u308C" };
  function _onRacerStatsLoaded() {
    try {
      var page = document.querySelector(".page.active");
      if (page && page.id === "pageDetail" && currentStadium && currentRace && typeof openRace === "function") {
        openRace(currentStadium, currentRace);
      }
    } catch (_) {
    }
  }
  function _pct(a, b) {
    return b > 0 ? Math.round(a / b * 100) + "%" : "-";
  }
  var EV_CLS = { SS: "ev-ss", S: "ev-s", A: "ev-a", B: "ev-b", C: "ev-c" };
  var EV_NONE = '<span class="ev-none">-</span>';
  function _evPill(letter) {
    var cls = typeof letter === "string" && Object.prototype.hasOwnProperty.call(EV_CLS, letter) ? EV_CLS[letter] : "";
    return cls ? '<span class="ev-pill ' + cls + '">' + letter + "</span>" : EV_NONE;
  }
  function _rankedView() {
    var V = globalThis._racerStatsView;
    return V && V.window && V.window.ranked === true ? V : null;
  }
  function _courseOf(pvMap, bn) {
    var pv = pvMap[bn];
    return pv && pv.racer_course_number >= 1 && pv.racer_course_number <= 6 ? pv.racer_course_number : bn;
  }
  function _motorRank(sid, mno) {
    var V = _rankedView();
    var sm = V && V.motors && mno ? V.motors[String(sid)] : null;
    var mv = sm ? sm[String(mno)] : null;
    return Array.isArray(mv) && mv.length > 4 ? mv[4] : null;
  }
  function _exCell(ex) {
    if (!Array.isArray(ex) || typeof ex[0] !== "number" || typeof ex[1] !== "number") return EV_NONE;
    if (!(ex[0] > 0) || !(ex[1] >= 0) || ex[1] > ex[0]) return EV_NONE;
    var p = (ex[1] / ex[0] * 100).toFixed(1);
    var pct = (ex[1] === 0 ? "0" : p === "100.0" ? "100" : p) + "%";
    if (typeof ex[2] === "string" && Object.prototype.hasOwnProperty.call(EV_CLS, ex[2]))
      return _evPill(ex[2]) + '<span class="ev-sub">' + pct + "</span>";
    return '<span class="ev-sub ev-few">' + pct + "<br>" + ex[0] + "\u56DE</span>";
  }
  function _posInt(v) {
    var n = typeof v === "number" ? v : parseInt(v, 10);
    return isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  var EV_OPEN_KEY = "boatrace_ev_open";
  function _evIsOpen() {
    if (typeof globalThis._evOpen !== "boolean") {
      globalThis._evOpen = !(typeof safeParse === "function" && safeParse(EV_OPEN_KEY, true) === false);
    }
    return globalThis._evOpen;
  }
  function _evFoldLabel(open) {
    return open ? "\u305F\u305F\u3080 \u25B4" : "\u3072\u3089\u304F \u25BE";
  }
  function _evToggle() {
    var open = !_evIsOpen();
    globalThis._evOpen = open;
    if (typeof safeSet === "function") safeSet(EV_OPEN_KEY, open);
    if (typeof document === "undefined") return;
    var body = document.getElementById("evBody");
    var head = document.getElementById("evHead");
    var fold = document.getElementById("evFold");
    if (body) body.hidden = !open;
    if (head) head.setAttribute("aria-expanded", open ? "true" : "false");
    if (fold) fold.textContent = _evFoldLabel(open);
  }
  function _racerRankTable(boatMap, pvMap, sid, absent, favSet) {
    var V = _rankedView();
    if (!V || !V.racers) return "";
    favSet = favSet || {};
    var months = V.window && V.window.racer_months || 12;
    var open = _evIsOpen();
    var h = '<button type="button" class="ev-head" id="evHead" data-action="evToggle" aria-expanded="' + (open ? "true" : "false") + '" aria-controls="evBody">\u8A55\u4FA1<span class="sec-hint">SS\u301CC\u30FB\u76F4\u8FD1 ' + months + ' \u304B\u6708\u306E\u96C6\u8A08</span><span class="ev-fold" id="evFold">' + _evFoldLabel(open) + '</span></button><div class="ev-body" id="evBody"' + (open ? "" : " hidden") + '><div class="ev-wrap"><table class="ev-table"><thead><tr><th class="ev-waku">\u67A0</th><th class="ev-name">\u767B\u756A/\u652F\u90E8/\u7D1A/\u5E74\u9F62<br>\u9078\u624B\u540D</th><th>\u52DD\u7387</th><th>\u5E73\u5747<br>ST</th><th>\u67A0<br>\u52DD\u7387</th><th>\u67A0<br>\u5E73ST</th><th>ST<br>\u30BA\u30EC</th><th>\u5C55\u793A<br>\u4FE1\u983C</th><th class="ev-mt">\u30E2\u30FC\u30BF\u30FC</th></tr></thead><tbody>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) continue;
      var rid = _posInt(bt.racer_number);
      var age = _posInt(bt.racer_age);
      var isAbsent = Array.isArray(absent) && absent.indexOf(bn) >= 0;
      var rs = rid ? V.racers[String(rid)] : null;
      var course = String(_courseOf(pvMap, bn));
      var cw = rs && rs.cw && Array.isArray(rs.cw[course]) ? rs.cw[course] : null;
      var cst = rs && rs.cst && Array.isArray(rs.cst[course]) ? rs.cst[course] : null;
      var meta = "<i>" + (rid || "-") + "/</i><wbr><i>" + escText(bt.racer_branch_name || "-") + "/</i><wbr><i>" + (CLASS_NAME[bt.racer_class_number] || "-") + "/</i><wbr><i>" + (age ? age + "\u6B73" : "-") + "</i>";
      var nameHtml = String(bt.racer_name || "").split(/\s+/).filter(Boolean).map(function(part) {
        return "<i>" + escText(part) + "</i>";
      }).join(" ");
      var cells = isAbsent ? '<td colspan="7" class="ev-out"><span class="absent-tag">\u6B20\u5834</span></td>' : "<td>" + [
        _evPill(rs && Array.isArray(rs.w) ? rs.w[1] : null),
        _evPill(rs ? rs.sr : null),
        _evPill(cw ? cw[1] : null),
        _evPill(cst ? cst[1] : null),
        _evPill(rs ? rs.zr : null),
        _exCell(rs ? rs.ex : null),
        _evPill(_motorRank(sid, bt.racer_assigned_motor_number))
      ].join("</td><td>") + "</td>";
      h += '<tr><td class="ev-waku ev-w' + bn + '">' + bn + "</td>" + (rid ? '<td class="ev-name racer-link" role="button" tabindex="0" data-action="openRacer" data-arg-id="' + rid + '">' : '<td class="ev-name">') + '<span class="ev-meta">' + meta + '</span><span class="ev-nm' + (isAbsent ? " ev-absent" : "") + '">' + (rid ? '<span class="fav-mark" data-fav-mark="' + rid + '"' + (favSet[String(rid)] ? "" : " hidden") + ">\u2605</span>" : "") + nameHtml + "</span></td>" + cells + "</tr>";
    }
    return h + '</tbody></table></div><details class="ev-help"><summary>\u8A55\u4FA1\u306E\u898B\u65B9</summary><div class="ev-note">\u5F53\u30A2\u30D7\u30EA\u306E\u96C6\u8A08\uFF08\u76F4\u8FD1 ' + months + " \u304B\u6708\u306E\u78BA\u5B9A\u7D50\u679C\uFF09\u306E\u4E2D\u306E\u9806\u4F4D\u3067\u3059\u3002SS \u4E0A\u4F4D 3%\u30FBS 10%\u30FBA 30%\u30FBB 60%\u30FBC \u305D\u308C\u4EE5\u4E0B\u3002\u300C-\u300D\u306F\u51FA\u8D70\u304C\u5C11\u306A\u304F\u8A55\u4FA1\u306A\u3057\u3002<br>\u30FB\u52DD\u7387: \u7740\u9806\u70B9\uFF081 \u7740 10 \u70B9\u301C6 \u7740 1 \u70B9\uFF09\u306E\u5E73\u5747<br>\u30FB\u67A0: \u3053\u306E\u30EC\u30FC\u30B9\u306E\u30B3\u30FC\u30B9\uFF08\u5C55\u793A\u306E\u9032\u5165\u3002\u7121\u3051\u308C\u3070\u8247\u756A\uFF09<br>\u30FBST\u30BA\u30EC: \u5C55\u793A\u3068\u672C\u756A\u306E ST \u306E\u5DEE\u306E\u5C0F\u3055\u3055<br>\u30FB\u5C55\u793A\u4FE1\u983C: \u5C55\u793A\u30BF\u30A4\u30E0\u304C 1 \u756A\u3060\u3063\u305F\u6642\u306E 1 \u7740\u7387\uFF08\u4E0B\u306E\u6570\u5B57\u3002\u8584\u3044\u5B57\u306F\u56DE\u6570\u304C\u5C11\u306A\u304F\u8A55\u4FA1\u306A\u3057\uFF09<br>\u30FB\u30E2\u30FC\u30BF\u30FC: \u5834\u306E\u4E2D\u3067\u3001\u521D\u5378\u304B\u3089\u306E 2 \u9023\u7387<br>\u4E88\u60F3\u306E\u8A08\u7B97\u306B\u306F\u4F7F\u3063\u3066\u3044\u307E\u305B\u3093\u3002</div></details></div>";
  }
  if (typeof ACTION_HANDLERS === "object" && ACTION_HANDLERS) {
    ACTION_HANDLERS.evToggle = function() {
      _evToggle();
    };
  }
  function _racerStatsRows(boatMap, pvMap, sid) {
    var V = globalThis._racerStatsView;
    if (!V) {
      if (typeof _loadRacerStatsView === "function") _loadRacerStatsView(_onRacerStatsLoaded);
      return "";
    }
    var rows = { course: "", tech: "", st: "", sz: "", motor: "" };
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      var course = _courseOf(pvMap, bn);
      var rs = bt && bt.racer_number ? V.racers[String(bt.racer_number)] : null;
      var c = rs && rs.c ? rs.c[String(course)] : null;
      rows.course += c ? "<td>" + _pct(c[1], c[0]) + '<br><span class="fs-9">2\u9023' + _pct(c[2], c[0]) + " (" + c[0] + ")</span></td>" : "<td>-</td>";
      var tech = "-";
      if (rs && c && c[0] > 0) {
        var kw = rs.kw && rs.kw[String(course)] || {};
        if (course === 1) {
          tech = "\u9003\u3052 " + _pct(kw["1"] || 0, c[0]);
          var l1 = rs.l1 || {};
          var parts = [];
          Object.keys(l1).sort(function(a, b) {
            return l1[b] - l1[a];
          }).slice(0, 2).forEach(function(k) {
            parts.push((LOSS_SHORT[k] || "\u4ED6") + " " + _pct(l1[k], c[0]));
          });
          if (parts.length) tech += '<br><span class="dt-s">' + parts.join("<br>") + "</span>";
        } else {
          var ks = Object.keys(kw).sort(function(a, b) {
            return kw[b] - kw[a];
          });
          tech = ks.length ? '<span class="dt-s">' + ks.slice(0, 2).map(function(k) {
            return (TECH_SHORT[k] || "\u4ED6") + " " + kw[k];
          }).join("<br>") + "</span>" : "\u52DD\u3061\u306A\u3057";
        }
      }
      rows.tech += "<td>" + tech + "</td>";
      var st = rs && rs.st;
      var sz = rs && rs.sz;
      var stCell = st && st[0] != null ? st[0].toFixed(2) : "-";
      if (st && st[2] > 0) stCell += '<br><span style="color:var(--danger);font-size:11px">F' + st[2] + "</span>";
      rows.st += "<td>" + stCell + "</td>";
      rows.sz += sz && sz[2] >= 3 ? "<td>" + (sz[0] >= 0 ? "+" : "") + sz[0].toFixed(2) + "</td>" : "<td>-</td>";
      var mno = bt && bt.racer_assigned_motor_number;
      var mv = mno && V.motors && V.motors[String(sid)] ? V.motors[String(sid)][String(mno)] : null;
      rows.motor += mv ? "<td>" + _pct(mv[2], mv[0]) + '<br><span class="fs-9">(' + mv[0] + ")</span></td>" : "<td>-</td>";
    }
    var win = V.window && V.window.racer_months ? V.window.racer_months : 12;
    return '<tr class="dt-group"><td colspan="7">\u76F4\u8FD1 ' + win + " \u304B\u6708\u306E\u6210\u7E3E\uFF08\u5F53\u30A2\u30D7\u30EA\u306E\u96C6\u8A08\uFF09</td></tr><tr>" + rows.course + "<th>\u30B3\u30FC\u30B9<br>\u6210\u7E3E</th></tr><tr>" + rows.tech + "<th>\u6C7A\u307E\u308A\u624B</th></tr><tr>" + rows.st + "<th>\u5E73\u5747ST</th></tr><tr>" + rows.sz + "<th>\u5C55\u793A\u6BD4</th></tr><tr>" + rows.motor + '<th>\u30E2\u30FC\u30BF\u30FC<br>2\u9023\u7387<br><span class="fs-9">' + (V.window && V.window.motor_months || 6) + "\u304B\u6708</span></th></tr>";
  }
  globalThis._renderRaceDetailBoats = _renderRaceDetailBoats;
  globalThis._racerStatsRows = _racerStatsRows;
  globalThis._racerRankTable = _racerRankTable;
  globalThis._evToggle = _evToggle;
  globalThis._seriesSlotsFor = _seriesSlotsFor;
})();

/* BUILD:REPORTING_RACE_DETAIL_BOATS:END */

/* BUILD:REPORTING_RACE_DETAIL_PREDICTION:START */
"use strict";
(() => {
  // ../src/reporting/race_detail_prediction.js
  function _renderRaceDetailPrediction(ctx) {
    var sid = ctx.sid, rn = ctx.rn, race = ctx.race, pred = ctx.pred;
    var preview = ctx.preview, result = ctx.result, popularity = ctx.popularity, raceOdds = ctx.raceOdds;
    var predHtml = "";
    var progPred = predictRaceProgram(sid, parseInt(rn));
    var boats = race && race.boats ? race.boats : [];
    var progHtml = "";
    if (progPred) {
      progHtml += '<div style="background:#F0F4FF;border:1px solid #C5CAE9;border-radius:10px;padding:12px;margin:8px 0">';
      progHtml += '<div style="font-weight:700;font-size:14px;color:#1A237E;margin-bottom:8px">\u756A\u7D44\u4E88\u60F3 <span style="font-size:11px;color:#666;font-weight:400">\u51FA\u8D70\u8868\u30C7\u30FC\u30BF\u306E\u307F</span></div>';
      progPred.marks.forEach(function(m, i) {
        if (i >= 4) return;
        var boatInfo = boats.find(function(b) {
          return b.racer_boat_number === m.boat;
        });
        var nm = boatInfo ? (boatInfo.racer_name || "").split(/\s|\u3000/)[0] : "";
        var probPct = Math.round(m.prob * 100);
        progHtml += '<div style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:13px">';
        progHtml += '<span style="font-weight:700;width:20px">' + m.mark + "</span>";
        progHtml += boatBadge(m.boat);
        progHtml += "<span>" + escText(nm) + "</span>";
        progHtml += '<span style="font-family:monospace;color:#1A237E;font-weight:700;margin-left:auto">' + probPct + "%</span>";
        progHtml += "</div>";
      });
      var progTypeIcon = progPred.raceType === "honmei" ? "\u26A1" : progPred.raceType === "ana" ? "\u{1F525}" : "\u{1F4CA}";
      progHtml += '<div class="note-orange">' + progTypeIcon + progPred.typeLabel + "  \u4FE1\u983C\u5EA6: " + progPred.confidence + "%</div>";
      if (progPred.marks[0].reasons && progPred.marks[0].reasons.length > 0) {
        progHtml += '<div style="font-size:11px;color:#555;margin-top:6px;padding:6px;background:#E8EAF6;border-radius:6px">';
        progPred.marks[0].reasons.slice(0, 3).forEach(function(r) {
          progHtml += "<div>\u30FB" + escText(r) + "</div>";
        });
        progHtml += "</div>";
      }
      progHtml += "</div>";
    }
    var liveHtml = "";
    var hasRealPreview = false;
    if (preview && preview.boats) {
      for (var pk in preview.boats) {
        if (preview.boats[pk] && (preview.boats[pk].racer_exhibition_time || 0) > 0) {
          hasRealPreview = true;
          break;
        }
      }
    }
    liveHtml += '<div style="background:#FFF8E1;border:1px solid #FFE082;border-radius:10px;padding:12px;margin:8px 0">';
    liveHtml += '<div style="font-weight:700;font-size:14px;color:#E65100;margin-bottom:8px">\u76F4\u524D\u4E88\u60F3 <span style="font-size:11px;color:#666;font-weight:400">\u5C55\u793A\u822A\u8D70\u53CD\u6620</span></div>';
    var lockedPred = !!ctx.lockedPred;
    if ((hasRealPreview || lockedPred) && pred) {
      if (lockedPred) {
        liveHtml += '<div style="font-size:11px;color:#6B6B6B;margin:-4px 0 6px">\u{1F512} \u7DE0\u5207\u6642\u70B9\u306E\u4E88\u60F3\u3092\u8868\u793A\u3057\u3066\u3044\u307E\u3059' + (pred.restored ? "\uFF08\u4FDD\u5B58\u30C7\u30FC\u30BF\u304B\u3089\u5FA9\u5143\uFF09" : "") + "</div>";
      }
      var diff = comparePredictions(progPred, pred);
      pred.marks.forEach(function(m, i) {
        if (i >= 4) return;
        var boatInfo = boats.find(function(b) {
          return b.racer_boat_number === m.boat;
        });
        var nm = boatInfo ? (boatInfo.racer_name || "").split(/\s|\u3000/)[0] : "";
        var probPct = Math.round(m.prob * 100);
        var change = diff ? diff.changes.find(function(c) {
          return c.boat === m.boat;
        }) : null;
        var diffStr = "";
        if (change && change.rankDiff !== 0) {
          var p = Math.round(change.probDiff * 100);
          var pSign = p > 0 ? "+" : p < 0 ? "" : "";
          var arrow = change.rankDiff > 0 ? "\u2191" : "\u2193";
          var color = change.rankDiff > 0 ? "#43A047" : "#E53935";
          diffStr = ' <span style="color:' + color + ';font-size:11px;font-weight:700">' + arrow + pSign + p + "%</span>";
        }
        liveHtml += '<div style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:13px">';
        liveHtml += '<span style="font-weight:700;width:20px">' + m.mark + "</span>";
        liveHtml += boatBadge(m.boat);
        liveHtml += "<span>" + escText(nm) + "</span>";
        liveHtml += '<span style="font-family:monospace;color:#E65100;font-weight:700;margin-left:auto">' + probPct + "%</span>";
        liveHtml += diffStr;
        liveHtml += "</div>";
      });
      var liveTypeIcon = pred.raceType === "honmei" ? "\u26A1" : pred.raceType === "ana" ? "\u{1F525}" : "\u{1F4CA}";
      liveHtml += '<div class="note-orange">' + liveTypeIcon + pred.typeLabel + "  \u4FE1\u983C\u5EA6: " + starsHtml(pred.confStars) + " " + pred.confidence + "%" + // A-03: ★はベースライン超過 (lift) で判定。「48% なのに★4」を lift 併記で説明。
      (pred.confLift != null ? " (\u57FA\u6E96\u6BD4 " + pred.confLift + "x)" : "") + "</div>";
      if (pred.scenarios) {
        var scen = pred.scenarios;
        var scenLabels = { nige: "\u9003\u3052", sashi: "\u5DEE\u3057", makuri: "\u307E\u304F\u308A", makuriSashi: "\u307E\u304F\u308A\u5DEE\u3057", other: "\u7A74" };
        var scenStr = "";
        Object.keys(scen).forEach(function(k) {
          if (scen[k] >= 0.05) {
            var pct = (scen[k] * 100).toFixed(0);
            scenStr += '<span style="margin-right:8px"><b>' + scenLabels[k] + "</b> " + pct + "%</span>";
          }
        });
        liveHtml += '<div style="font-size:11px;color:#666;margin-top:4px;padding:4px 6px;background:#F5F5F5;border-radius:4px">\u60F3\u5B9A\u5C55\u958B: ' + scenStr + "</div>";
      }
      if (diff) {
        var hasChange = diff.changes.some(function(c) {
          return c.rankDiff !== 0;
        });
        if (hasChange) {
          liveHtml += '<div style="font-size:11px;margin-top:8px;padding:6px;background:#FFF3E0;border-radius:6px">';
          liveHtml += '<div style="font-weight:700;color:#E65100;margin-bottom:4px">\u5C55\u793A\u306B\u3088\u308B\u5909\u52D5</div>';
          diff.changes.forEach(function(c) {
            if (c.rankDiff > 0) {
              var reasons = c.addedReasons.length > 0 ? c.addedReasons.slice(0, 2).join(", ") : "\u5C55\u793A\u597D\u8ABF";
              liveHtml += '<div style="color:#2E7D32">\u2191 ' + c.boat + "\u53F7\u8247: " + escText(reasons) + "</div>";
            } else if (c.rankDiff < 0) {
              var risks = c.addedRisks.length > 0 ? c.addedRisks.slice(0, 2).join(", ") : "\u5C55\u793A\u4E0D\u8ABF";
              liveHtml += '<div style="color:#C62828">\u2193 ' + c.boat + "\u53F7\u8247: " + escText(risks) + "</div>";
            }
          });
          if (diff.typeChanged) {
            liveHtml += '<div style="color:#D84315;font-weight:700;margin-top:4px">\u26A0 ' + diff.progType + " \u2192 " + diff.liveType + " \u306B\u5909\u5316</div>";
          }
          liveHtml += "</div>";
        }
      }
      if (popularity && pred.marks.length > 0) {
        var aiTop = pred.marks[0].boat;
        var popTop = popularity[0] ? popularity[0].boat : 0;
        if (aiTop !== popTop && popTop > 0) {
          liveHtml += '<div style="font-size:11px;color:var(--warn);margin:6px 0;padding:6px;background:#FFF8E1;border:1px solid #FFE0B2;border-radius:6px">AI\u4E88\u60F3\u25CE' + aiTop + "\u53F7\u8247 vs 1\u756A\u4EBA\u6C17" + popTop + "\u53F7\u8247 -- \u9006\u5F35\u308A\u6CE8\u76EE</div>";
        }
      }
    } else {
      var _finished = !!(result && result.isFinished);
      liveHtml += '<div style="text-align:center;padding:16px;color:#666;background:#FAFAFA;border:1px dashed #DDD;border-radius:8px">';
      if (_finished) {
        liveHtml += '<div style="font-size:20px;margin-bottom:6px">\u{1F4CB}</div>';
        liveHtml += '<div style="font-size:13px;font-weight:700;color:#C62828">\u5C55\u793A\u30C7\u30FC\u30BF\u672A\u53D6\u5F97\u306E\u30EC\u30FC\u30B9\u3067\u3059</div>';
        liveHtml += '<div style="font-size:11px;color:#888;margin-top:4px">\u5C55\u793A\u7A93\u6642\u523B\u306B\u30B9\u30AF\u30EC\u30A4\u30D7\u304C\u5C4A\u304B\u305A\u3001\u76F4\u524D\u4E88\u60F3\u306F\u751F\u6210\u3055\u308C\u307E\u305B\u3093\u3067\u3057\u305F<br>\u4E0A\u306E<b>\u756A\u7D44\u4E88\u60F3</b>\u3068<b>\u30EC\u30FC\u30B9\u7D50\u679C</b>\u3092\u3054\u78BA\u8A8D\u304F\u3060\u3055\u3044</div>';
      } else {
        liveHtml += '<div style="font-size:20px;margin-bottom:6px">\u23F3</div>';
        liveHtml += '<div style="font-size:13px;font-weight:700">\u5C55\u793A\u822A\u8D70\u306E\u53CD\u6620\u5F85\u3061</div>';
        liveHtml += '<div style="font-size:11px;color:#888;margin-top:4px">\u30EC\u30FC\u30B9\u958B\u59CB\u7D04 15 \u5206\u524D\u306E\u5C55\u793A\u3067\u66F4\u65B0\u3055\u308C\u307E\u3059<br>\u305D\u308C\u307E\u3067\u306F\u4E0A\u306E<b>\u756A\u7D44\u4E88\u60F3</b>\u3092\u3054\u53C2\u7167\u304F\u3060\u3055\u3044</div>';
      }
      liveHtml += "</div>";
    }
    liveHtml += "</div>";
    var betsHtml = _renderRaceDetailBets({
      sid,
      rn,
      race,
      pred,
      progPred,
      hasRealPreview,
      lockedPred,
      livePred: ctx.livePred || null,
      // 2026-12-17: 今の予想（締切の時点の予想を出す時、予想の根拠の計算に使う）
      preview,
      raceOdds
    });
    if ((hasRealPreview || lockedPred) && pred) {
      predHtml += liveHtml + betsHtml;
      if (progHtml) {
        predHtml += '<details class="prog-pred-fold" style="margin:8px 0"><summary style="font-size:13px;color:var(--text-sub);cursor:pointer;min-height:44px;display:flex;align-items:center">\u756A\u7D44\u4E88\u60F3\uFF08\u671D\u306E\u51FA\u8D70\u8868\u30D9\u30FC\u30B9\uFF09\u3092\u8868\u793A</summary>' + progHtml + "</details>";
      }
    } else {
      predHtml += progHtml + liveHtml + betsHtml;
    }
    if (typeof _renderPairwiseSummary === "function" && race && race.boats) {
      var pwHtml = _renderPairwiseSummary(race.boats);
      if (pwHtml) predHtml += pwHtml;
    }
    document.getElementById("detailPrediction").innerHTML = predHtml;
  }
  globalThis._renderRaceDetailPrediction = _renderRaceDetailPrediction;
})();

/* BUILD:REPORTING_RACE_DETAIL_PREDICTION:END */

/* BUILD:REPORTING_RACE_DETAIL_BETS:START */
"use strict";
(() => {
  // ../src/reporting/race_detail_bets.js
  function _renderRaceDetailBets(ctx) {
    var pred = ctx.pred, progPred = ctx.progPred;
    var hasRealPreview = ctx.hasRealPreview, raceOdds = ctx.raceOdds;
    var predHtml = "";
    var lockedPred = !!ctx.lockedPred;
    var activePred = (hasRealPreview || lockedPred) && pred ? pred : null;
    var activePredLabel = lockedPred ? "\u7DE0\u5207\u306E\u6642\u70B9\u306E\u4E88\u60F3" : hasRealPreview ? "\u76F4\u524D\u4E88\u60F3" : "\u756A\u7D44\u4E88\u60F3";
    function _emptyBetsNote(list, settingVal, def) {
      if (list && list.length) return "";
      var msg = _parseBetCount(settingVal, def) === 0 ? "0\u70B9\uFF08\u8CB7\u308F\u306A\u3044\u8A2D\u5B9A\uFF09" : "\u8A72\u5F53\u306A\u3057";
      return '<span class="fs-9 c-dim">' + msg + "</span>";
    }
    if (activePred || progPred) {
      predHtml += '<div style="background:var(--card-bg);border:2px solid var(--accent);border-radius:10px;padding:12px;margin:8px 0">';
      if (typeof _renderRaceReason === "function")
        predHtml += _renderRaceReason({
          pred: activePred || progPred,
          livePred: activePred ? lockedPred ? ctx.livePred || null : activePred : progPred,
          race: ctx.race,
          preview: activePred ? ctx.preview || null : null,
          label: activePred ? activePredLabel : "\u756A\u7D44\u4E88\u60F3"
        });
      predHtml += '<div style="font-weight:700;font-size:14px;color:var(--accent);margin:14px 0 8px;padding-top:10px;border-top:1px solid var(--border)">\u63A8\u5968\u8CB7\u3044\u76EE <span style="font-size:11px;color:var(--text-dim);font-weight:400">\u2605' + activePredLabel + "\u30D9\u30FC\u30B9</span></div>";
      predHtml += '<div style="font-size:12px;color:var(--text-dim);margin-bottom:6px">\u904E\u53BB 2 \u5E74\u306E\u691C\u8A3C: \u4E09\u9023\u5358 \u78BA\u7387\u9806 10 \u70B9\u306E\u7684\u4E2D\u7387 53%\u30FB\u56DE\u53CE\u7387 <b style="color:var(--danger)">81%</b>\uFF08\u5358\u52DD 1 \u53F7\u8247\u30D9\u30BF\u8CB7\u3044 90%\uFF09\u3002\u9577\u671F\u7684\u306B\u306F\u640D\u5931\u306B\u306A\u308B\u524D\u63D0\u3067\u3001\u53C2\u8003\u60C5\u5831\u3068\u3057\u3066\u304A\u4F7F\u3044\u304F\u3060\u3055\u3044\u3002</div>';
      if (raceOdds && typeof _raceOddsAgeMin === "function") {
        var _oa = _raceOddsAgeMin(raceOdds);
        if (_oa != null) {
          var _stale = _oa > ODDS_STALE_EV_MIN;
          predHtml += '<div style="font-size:12px;margin-bottom:6px;color:' + (_stale ? "var(--danger)" : "var(--text-dim)") + '">\u30AA\u30C3\u30BA: ' + _oa + " \u5206\u524D\u306B\u53D6\u5F97" + (_stale ? " \u26A0 \u53E4\u3044\u30AA\u30C3\u30BA\u306E EV \u306F\u904E\u5927\u306B\u51FA\u307E\u3059\uFF08\u7DE0\u5207\u76F4\u524D\u306F\u4EBA\u6C17\u306E\u7D44\u307B\u3069\u4E0B\u304C\u308B\uFF09" : "") + "</div>";
        }
      }
      if (activePred && activePred.evSkippedStale) {
        predHtml += '<div style="font-size:12px;margin-bottom:6px;color:var(--danger)">EV \u30E2\u30FC\u30C9: \u30AA\u30C3\u30BA\u304C ' + ODDS_STALE_EV_MIN + " \u5206\u3088\u308A\u53E4\u3044\u305F\u3081\u78BA\u7387\u9806\u3067\u9078\u3093\u3067\u3044\u307E\u3059</div>";
      }
      if (activePred && activePred.trifecta) {
        predHtml += '<div class="bet-label">3\u9023\u5358\u63A8\u5968 <span class="bet-method">[' + escText(activePred.methodLabel || "") + ']</span></div><div class="bet-combos">';
        activePred.trifecta.forEach(function(t) {
          var liveOdds = raceOdds && raceOdds.trifecta ? raceOdds.trifecta[t.combo] : null;
          var odds3 = liveOdds != null ? liveOdds : t.odds != null ? t.odds : null;
          var _hasP = Number.isFinite(t.prob);
          var ev3 = odds3 != null && _hasP ? calcEV(t.prob, odds3) : t.ev != null ? t.ev : null;
          var evHtml = evBadge(ev3);
          if (activePred.evApplied && ev3 != null && ev3 < 1) {
            evHtml += '<span style="font-size:11px;color:var(--danger);font-weight:700;margin-left:4px">\u5999\u5473\u6D88\u5931</span>';
          }
          var oddsStr = odds3 != null ? '<span class="odds-val"> ' + Number(odds3).toFixed(1) + "\u500D</span>" : "";
          var stakeStr = t.stakeYen && !t.stakeSuppressed ? '<span style="font-size:11px;color:var(--accent);font-weight:700;margin-left:4px">\xA5' + t.stakeYen.toLocaleString() + "</span>" : "";
          predHtml += '<span class="bet-chip">' + t.combo + (_hasP ? ' <span class="fs-9 c-dim">' + (t.prob * 100).toFixed(1) + "%</span>" : "") + oddsStr + evHtml + stakeStr + "</span>";
        });
        predHtml += _emptyBetsNote(activePred.trifecta, settings.betCount3, 10);
        predHtml += "</div>";
        var _stakeShown = activePred.trifecta.some(function(t) {
          return t.stakeYen && !t.stakeSuppressed;
        });
        if (activePred.evApplied && _stakeShown) {
          var totalStake = activePred.trifecta.reduce(function(a, t) {
            return a + (t.stakeSuppressed ? 0 : t.stakeYen || 0);
          }, 0);
          predHtml += '<div style="font-size:11px;color:var(--accent);margin-top:4px">EV \u30D9\u30FC\u30B9\u6295\u8CC7\u5408\u8A08: \xA5' + totalStake.toLocaleString() + "</div>";
        }
        if (!raceOdds)
          predHtml += '<div style="font-size:11px;color:var(--text-dim);margin-bottom:6px">\u30AA\u30C3\u30BA\u672A\u53D6\u5F97 -- \u78BA\u7387\u30D9\u30FC\u30B9\u306E\u63A8\u5B9A\u5024</div>';
        predHtml += '<div class="bet-label">2\u9023\u5358\u63A8\u5968</div><div class="bet-combos">';
        activePred.exacta.forEach(function(t) {
          predHtml += '<span class="bet-chip">' + t.combo + "</span>";
        });
        predHtml += _emptyBetsNote(activePred.exacta, settings.betCount2, 5);
        predHtml += "</div>";
      } else if (progPred) {
        var betCount3 = _parseBetCount(settings.betCount3, 10);
        var betCount2 = _parseBetCount(settings.betCount2, 5);
        var method = resolveBetMethod(settings.betMethod || "auto", false);
        var progBets = generateBetsV2(progPred.marks, method, betCount3, betCount2);
        predHtml += '<div class="bet-label">3\u9023\u5358\u63A8\u5968</div><div class="bet-combos">';
        progBets.trifecta.forEach(function(t) {
          predHtml += '<span class="bet-chip">' + t.combo + ' <span class="fs-9 c-dim">' + (t.prob * 100).toFixed(1) + "%</span></span>";
        });
        predHtml += _emptyBetsNote(progBets.trifecta, settings.betCount3, 10);
        predHtml += "</div>";
        predHtml += '<div class="bet-label">2\u9023\u5358\u63A8\u5968</div><div class="bet-combos">';
        progBets.exacta.forEach(function(t) {
          predHtml += '<span class="bet-chip">' + t.combo + "</span>";
        });
        predHtml += _emptyBetsNote(progBets.exacta, settings.betCount2, 5);
        predHtml += "</div>";
        predHtml += '<div style="font-size:11px;color:#FF9800;margin-top:6px">\u203B\u5C55\u793A\u822A\u8D70\u5F8C\u306B\u6700\u7D42\u7248\u306E\u8CB7\u3044\u76EE\u306B\u66F4\u65B0\u3055\u308C\u307E\u3059</div>';
      }
      var anaSrc = activePred || progPred;
      var anaTopN = Math.min(6, _parseBetCount(settings.betCountAna, 3));
      if (lockedPred && activePred) {
        var _lockedAna = Array.isArray(activePred.ana) ? activePred.ana : [];
        if (_lockedAna.length) {
          predHtml += '<div style="margin-top:12px;padding:8px;background:rgba(255,87,34,0.08);border-left:3px solid #FF5722;border-radius:6px"><div class="bet-label" style="color:#FF5722">\u{1F525} \u7A74\u4E88\u60F3 <span style="font-size:11px;color:var(--text-dim);font-weight:400">\u7DE0\u5207\u306E\u6642\u70B9\u306E\u7D44</span></div><div class="bet-combos">' + _lockedAna.map(function(c) {
            return '<span class="bet-chip">' + escText(String(c)) + "</span>";
          }).join("") + "</div></div>";
        }
      } else if (anaSrc && anaSrc.marks && anaTopN === 0) {
        predHtml += '<div style="margin-top:12px;padding:8px;background:rgba(255,87,34,0.08);border-left:3px solid #FF5722;border-radius:6px"><div class="bet-label" style="color:#FF5722">\u{1F525} \u7A74\u4E88\u60F3</div><div class="bet-combos"><span class="fs-9 c-dim">0\u70B9\uFF08\u8CB7\u308F\u306A\u3044\u8A2D\u5B9A\uFF09</span></div></div>';
      } else if (anaSrc && anaSrc.marks) {
        var _recommendedCombos = [];
        if (activePred && Array.isArray(activePred.trifecta)) {
          _recommendedCombos = activePred.trifecta.map(function(t) {
            return t.combo;
          });
        } else if (progPred && progPred.marks) {
          try {
            var _pm = typeof progBets !== "undefined" && progBets && progBets.trifecta ? progBets.trifecta : [];
            _recommendedCombos = _pm.map(function(t) {
              return t.combo;
            });
          } catch (_) {
            _recommendedCombos = [];
          }
        }
        var _hasAnaOdds = !!(raceOdds && raceOdds.trifecta && Object.keys(raceOdds.trifecta).length > 0);
        var _anaAge = _hasAnaOdds && typeof _raceOddsAgeMin === "function" ? _raceOddsAgeMin(raceOdds) : null;
        var _anaFresh = _anaAge != null && _anaAge <= ODDS_STALE_EV_MIN;
        var anaRes = pickAnaBets(anaSrc.marks, _anaFresh ? raceOdds.trifecta : null, {
          topN: anaTopN,
          excludeCombos: _recommendedCombos
          // B13
        });
        if (anaRes.picks.length > 0) {
          var subTitle = anaRes.mode === "odds" ? "\u30AA\u30C3\u30BA" + ANA_MIN_ODDS + "\u500D\u4EE5\u4E0A\u306E\u7D44\u3092\u3001AI\u306E\u78BA\u7387\u304C\u9AD8\u3044\u9806\u306B" : _hasAnaOdds ? "\u30AA\u30C3\u30BA\u304C" + ODDS_STALE_EV_MIN + "\u5206\u3088\u308A\u53E4\u3044\u305F\u3081\u3001AI\u306E\u78BA\u7387\u3060\u3051\u3067\u9078\u629E\uFF081\u7740\u306F\u25CE\u4EE5\u5916\uFF09" : "\u30AA\u30C3\u30BA\u672A\u53D6\u5F97 \u2014 AI\u306E\u78BA\u7387\u3060\u3051\u3067\u9078\u629E\uFF081\u7740\u306F\u25CE\u4EE5\u5916\uFF09";
          var anaHtmlBlock = '<div style="margin-top:12px;padding:8px;background:rgba(255,87,34,0.08);border-left:3px solid #FF5722;border-radius:6px">';
          anaHtmlBlock += '<div class="bet-label" style="color:#FF5722">\u{1F525} \u7A74\u4E88\u60F3 <span style="font-size:11px;color:var(--text-dim);font-weight:400">' + subTitle + "</span></div>";
          anaHtmlBlock += '<div class="bet-combos">';
          anaRes.picks.forEach(function(p) {
            anaHtmlBlock += '<span class="bet-chip">' + p.combo + ' <span class="fs-9 c-dim">' + (p.prob * 100).toFixed(2) + "%</span>" + (p.odds != null ? '<span class="odds-val"> ' + p.odds.toFixed(1) + "\u500D</span>" : "") + "</span>";
          });
          anaHtmlBlock += "</div>";
          anaHtmlBlock += '<div style="font-size:11px;color:var(--text-dim);margin-top:4px">\u904E\u53BB\u306E\u691C\u8A3C\uFF083\u70B9\uFF09: \u7684\u4E2D 6\u301C7%\u30FB\u56DE\u53CE\u7387 \u7D0480%\u3002\u5F53\u305F\u308A\u3084\u3059\u3044\u9806\u3067\u3001\u5F97\u3092\u3059\u308B\u8CB7\u3044\u65B9\u3067\u306F\u3042\u308A\u307E\u305B\u3093\u3002</div>';
          anaHtmlBlock += "</div>";
          predHtml += anaHtmlBlock;
        }
      }
      if (typeof _renderLabPicks === "function") predHtml += _renderLabPicks(activePred || progPred, raceOdds);
      predHtml += "</div>";
    }
    return predHtml;
  }
  globalThis._renderRaceDetailBets = _renderRaceDetailBets;
})();

/* BUILD:REPORTING_RACE_DETAIL_BETS:END */

/* BUILD:REPORTING_RACE_DETAIL_REASON:START */
"use strict";
(() => {
  // ../src/reporting/race_detail_reason.js
  var REASON_GROUP_OF = {
    // コース（そのコースの定数・場のコースの強さ）
    one: "course",
    courseNorm: "course",
    stadCWR: "course",
    vcWin: "course",
    vcTop2: "course",
    vcTop3: "course",
    // 選手の力（全体）
    natWinPct: "racer",
    classNorm: "racer",
    localWinPct: "racer",
    localTop2Pct: "racer",
    natTop2: "racer",
    natTop3: "racer",
    localTop3: "racer",
    localNone: "racer",
    ageNorm: "racer",
    formScore: "racer",
    recentWinRate: "racer",
    classFieldSpread: "racer",
    pairwiseH2H: "racer",
    rsN: "racer",
    rsRes: "racer",
    rlN: "racer",
    rlRes: "racer",
    racerRating: "racer",
    racerNone: "racer",
    // その選手の、そのコースでの成績
    racerCWR: "racerCourse",
    rcN: "racerCourse",
    rcWin: "racerCourse",
    rcTop2: "racerCourse",
    rcTop3: "racerCourse",
    rcFin: "racerCourse",
    racerRatingCourse: "racerCourse",
    // 今節
    serN: "series",
    serRes: "series",
    serEx: "series",
    serWin: "series",
    serNone: "series",
    // モーター・ボート
    motorRate: "motor",
    motorNone: "motor",
    boatRate: "motor",
    mtN: "motor",
    mtRes: "motor",
    mtTop2: "motor",
    mtEx: "motor",
    mtN30: "motor",
    mtRes30: "motor",
    mtNone: "motor",
    motorRating: "motor",
    motorFieldRank: "motor",
    // 展示タイム
    etRankNorm: "exhibit",
    etComp: "exhibit",
    exDiff: "exhibit",
    exNone: "exhibit",
    // スタート
    stRankNorm: "start",
    avgStAdv: "start",
    exSt: "start",
    exStF: "start",
    exStNone: "start",
    rcSt: "start",
    rcStNone: "start",
    rsSt: "start",
    rlSt: "start",
    rlStNone: "start",
    serSt: "start",
    // フライング・出遅れ
    fCount: "flying",
    lCount: "flying",
    rsF: "flying",
    rlF: "flying",
    // 隣の艇との比べ
    stAdvIn: "neighbors",
    stAdvOut: "neighbors",
    stAdvC1: "neighbors",
    inRating: "neighbors",
    outSt: "neighbors",
    exStAdvIn: "neighbors",
    exStAdvOut: "neighbors",
    c1St: "neighbors",
    c1Rating: "neighbors",
    nInSlow: "neighbors",
    // 風・波・水面
    windCourse: "weather",
    wind: "weather",
    windTail: "weather",
    windCross: "weather",
    wave: "weather",
    temp: "weather",
    waterTemp: "weather",
    weatherNo: "weather",
    wxNone: "weather",
    windTable: "weather",
    waveCourse: "weather",
    tidePhaseCourse: "weather",
    // 進入の動き
    courseMoved: "entry",
    mvAny: "entry",
    mvN: "entry",
    mvDir: "entry",
    // 体重・チルト
    weightZ: "body",
    weightAdjust: "body",
    tiltAlign: "body",
    tiltRaw: "body"
  };
  var REASON_MIN_DIFF = 0.2;
  function _reasonGroupOf(name) {
    if (/^venue\d\d$/.test(name)) return "course";
    return REASON_GROUP_OF[name] || null;
  }
  function _reasonContrib(base) {
    if (!base || !Array.isArray(base.x) || typeof FEATURE_PIPELINE === "undefined") return null;
    var w = typeof l2weights !== "undefined" && l2weights && l2weights.length ? l2weights : null;
    if (!w) return null;
    var c = base.course >= 1 && base.course <= 6 ? base.course : 1;
    var off = L2_HEAD + ((base.mode === 1 ? 6 : 0) + (c - 1)) * L2_NB;
    var out = { course: typeof COURSE_LOG_PRIOR !== "undefined" ? COURSE_LOG_PRIOR[c - 1] || 0 : 0 };
    var head = [1, base.mode === 1 ? 1 : 0, 0, c / 6];
    for (var h = 0; h < head.length; h++) out.course += head[h] * (w[h] || 0);
    for (var i = 0; i < base.x.length && i < FEATURE_PIPELINE.length; i++) {
      var v = base.x[i];
      if (!v) continue;
      var g = _reasonGroupOf(FEATURE_PIPELINE[i].name) || "other";
      out[g] = (out[g] || 0) + v * (w[off + i] || 0);
    }
    return out;
  }
  function _raceReasonData(pred, livePred) {
    if (!pred || !Array.isArray(pred.marks) || !pred.marks.length) return null;
    var top = pred.marks[0];
    var second = pred.marks[1] || null;
    var src = livePred || pred;
    var zOn = typeof TUNING !== "undefined" && TUNING.PREDICTION && TUNING.PREDICTION.ENABLE_ZSCORE;
    var canL2 = src.formOk && Array.isArray(src.l2base) && Array.isArray(src.l2boats) && src.l2base.length === src.l2boats.length;
    if (canL2 && !zOn) {
      var srcTop = src.marks && src.marks[0] ? src.marks[0].boat : null;
      if (srcTop !== top.boat) return { kind: "changed" };
      var byBoat = {};
      for (var i = 0; i < src.l2boats.length; i++) byBoat[src.l2boats[i]] = _reasonContrib(src.l2base[i]);
      var me = byBoat[top.boat];
      if (!me) return null;
      var groups = {};
      Object.keys(byBoat).forEach(function(b) {
        Object.keys(byBoat[b] || {}).forEach(function(g) {
          groups[g] = true;
        });
      });
      var others = Object.keys(byBoat).filter(function(b) {
        return +b !== top.boat && byBoat[b];
      });
      var diffs = Object.keys(groups).filter(function(g) {
        return g !== "other";
      }).map(function(g) {
        var avg = 0;
        others.forEach(function(b) {
          avg += byBoat[b][g] || 0;
        });
        avg = others.length ? avg / others.length : 0;
        return { g, d: (me[g] || 0) - avg };
      });
      var plus = diffs.filter(function(x) {
        return x.d >= REASON_MIN_DIFF;
      }).sort(function(a, b) {
        return b.d - a.d;
      }).slice(0, 3);
      if (!plus.length) {
        var best = diffs.slice().sort(function(a, b) {
          return b.d - a.d;
        })[0];
        if (best && best.d > 0) plus = [best];
      }
      var minus = diffs.filter(function(x) {
        return x.d <= -REASON_MIN_DIFF;
      }).sort(function(a, b) {
        return a.d - b.d;
      }).slice(0, 2);
      var sec = null;
      if (second && byBoat[second.boat]) {
        var you = byBoat[second.boat];
        var over = Object.keys(groups).filter(function(g) {
          return g !== "other";
        }).map(function(g) {
          return { g, d: (you[g] || 0) - (me[g] || 0) };
        }).filter(function(x) {
          return x.d >= REASON_MIN_DIFF;
        }).sort(function(a, b) {
          return b.d - a.d;
        }).slice(0, 2);
        if (over.length) sec = { boat: second.boat, prob: second.prob, over };
      }
      return { kind: "l2", top: { boat: top.boat, prob: top.prob, plus, minus }, second: sec };
    }
    var l1 = (src.marks || []).find(function(m) {
      return m && m.boat === top.boat;
    });
    var reasons = l1 && Array.isArray(l1.reasons) ? l1.reasons.slice(0, 3) : [];
    var risks = l1 && Array.isArray(l1.risks) ? l1.risks.slice(0, 2) : [];
    if (!reasons.length && !risks.length) return null;
    return { kind: "l1", top: { boat: top.boat, prob: top.prob, reasons, risks } };
  }
  function _reasonStStr(st) {
    var v = parseFloat(st);
    if (!Number.isFinite(v)) return "";
    var s = "." + String(Math.round(Math.abs(v) * 100)).padStart(2, "0");
    return v < 0 ? "F" + s : s;
  }
  function _reasonLabel(g, boat, ctx) {
    var b = (ctx.race && Array.isArray(ctx.race.boats) ? ctx.race.boats : []).find(function(x) {
      return x && x.racer_boat_number === boat;
    }) || {};
    var pv = ctx.preview && ctx.preview.boats ? ctx.preview.boats[String(boat)] || null : null;
    var m = (ctx.src && Array.isArray(ctx.src.marks) ? ctx.src.marks : []).find(function(x) {
      return x && x.boat === boat;
    }) || {};
    var base = ctx.baseOf ? ctx.baseOf(boat) : null;
    var c = base ? base.course : m.course || boat;
    var num = function(v) {
      var n = parseFloat(v);
      return Number.isFinite(n) ? n : 0;
    };
    var xv = function(name) {
      if (!base || typeof FEATURE_PIPELINE === "undefined") return NaN;
      for (var i = 0; i < FEATURE_PIPELINE.length; i++) if (FEATURE_PIPELINE[i].name === name) return base.x[i];
      return NaN;
    };
    switch (g) {
      case "course": {
        var vw = xv("vcWin");
        return (c === 1 ? "1\u30B3\u30FC\u30B9\uFF08\u30A4\u30F3\uFF09" : c + "\u30B3\u30FC\u30B9") + (vw > 0 ? '<span class="c-dim">\uFF08\u3053\u306E\u5834\u306E1\u7740\u7387 ' + Math.round(vw * 100) + "%\uFF09</span>" : "");
      }
      case "racer": {
        var nw = num(b.racer_national_top_1_percent);
        var cls = typeof CLASS_NAME !== "undefined" ? CLASS_NAME[b.racer_class_number] : "";
        return "\u9078\u624B\u306E\u529B" + (nw > 0 ? '<span class="c-dim">\uFF08\u5168\u56FD\u52DD\u7387 ' + nw.toFixed(2) + (cls ? "\u30FB" + cls : "") + "\uFF09</span>" : "");
      }
      case "racerCourse": {
        var rw = xv("rcWin");
        return c + "\u30B3\u30FC\u30B9\u3067\u306E\u6210\u7E3E" + (rw > 0 ? '<span class="c-dim">\uFF081\u7740\u7387 ' + Math.round(rw * 100) + "%\uFF09</span>" : "");
      }
      case "series":
        return "\u4ECA\u7BC0\u306E\u6210\u7E3E";
      case "motor": {
        var mr = num(b.racer_assigned_motor_top_2_percent);
        return "\u30E2\u30FC\u30BF\u30FC" + (mr > 0 ? '<span class="c-dim">\uFF082\u9023\u7387 ' + mr.toFixed(1) + "%\uFF09</span>" : "");
      }
      case "exhibit": {
        var et = pv ? num(pv.racer_exhibition_time) : 0;
        return "\u5C55\u793A\u30BF\u30A4\u30E0" + (et > 0 ? '<span class="c-dim">\uFF08' + et.toFixed(2) + (m.etRank != null && m.etRank < 5 ? "\u30FB" + (m.etRank + 1) + "\u4F4D" : "") + "\uFF09</span>" : "");
      }
      case "start": {
        var st = pv && pv.racer_start_timing != null ? _reasonStStr(pv.racer_start_timing) : "";
        if (st) return '\u30B9\u30BF\u30FC\u30C8<span class="c-dim">\uFF08\u5C55\u793AST ' + st + "\uFF09</span>";
        var avg = num(b.racer_average_start_timing);
        return "\u30B9\u30BF\u30FC\u30C8" + (avg > 0 ? '<span class="c-dim">\uFF08\u5E73\u5747ST ' + avg.toFixed(2) + "\uFF09</span>" : "");
      }
      case "flying": {
        var f = num(b.racer_flying_count), l = num(b.racer_late_count != null ? b.racer_late_count : b.racer_late_start_count_in_current_term);
        return f > 0 || l > 0 ? '\u30D5\u30E9\u30A4\u30F3\u30B0\u30FB\u51FA\u9045\u308C<span class="c-dim">\uFF08F' + f + "\u30FBL" + l + "\uFF09</span>" : "\u30D5\u30E9\u30A4\u30F3\u30B0\u306A\u3057";
      }
      case "neighbors":
        return '\u96A3\u306E\u8247\u3068\u306E\u6BD4\u3079<span class="c-dim">\uFF08\u30B9\u30BF\u30FC\u30C8\u3084\u5F37\u3055\uFF09</span>';
      case "weather": {
        var wx = ctx.preview ? ctx.preview.weather || ctx.preview : null;
        var ws = wx ? num(wx.wind_speed != null ? wx.wind_speed : wx.race_wind) : 0;
        var wh = wx ? num(wx.wave_height != null ? wx.wave_height : wx.race_wave) : 0;
        return "\u98A8\u30FB\u6CE2" + (ws > 0 || wh > 0 ? '<span class="c-dim">\uFF08\u98A8' + ws + "m\u30FB\u6CE2" + wh + "cm\uFF09</span>" : "");
      }
      case "entry": {
        var fr = xv("courseMoved") === 1 ? c + Math.round((xv("mvDir") || 0) * 3) : 0;
        return fr && fr !== c ? '\u9032\u5165<span class="c-dim">\uFF08' + fr + "\u67A0\u2192" + c + "\u30B3\u30FC\u30B9\uFF09</span>" : "\u9032\u5165\u306E\u52D5\u304D";
      }
      case "body":
        return "\u4F53\u91CD\u30FB\u30C1\u30EB\u30C8";
    }
    return escText(g);
  }
  function _reasonBoatHead(mark, boat, prob, ctx) {
    var b = (ctx.race && Array.isArray(ctx.race.boats) ? ctx.race.boats : []).find(function(x) {
      return x && x.racer_boat_number === boat;
    }) || {};
    var nm = (b.racer_name || "").split(/\s|\u3000/)[0];
    return "<b>" + mark + "</b> " + boatBadge(boat) + " " + escText(nm) + (Number.isFinite(prob) ? ' <span class="c-dim">1\u7740 ' + Math.round(prob * 100) + "%</span>" : "");
  }
  function _renderRaceReason(ctx) {
    var pred = ctx.pred;
    var src = ctx.livePred || pred;
    var data = _raceReasonData(pred, ctx.livePred);
    var html = '<div style="font-weight:700;font-size:14px;color:var(--accent);margin-bottom:8px">\u4E88\u60F3\u306E\u6839\u62E0' + (ctx.label ? ' <span style="font-size:11px;color:var(--text-dim);font-weight:400">\u2605' + escText(ctx.label) + "\u30D9\u30FC\u30B9</span>" : "") + "</div>";
    var body = '<div class="reason-body" style="font-size:13px;line-height:20px">';
    if (!data) {
      return html + body + '<div class="c-dim" style="font-size:12px">\u3053\u306E\u4E88\u60F3\u306E\u6839\u62E0\u306F\u51FA\u305B\u307E\u305B\u3093\uFF08\u4E88\u60F3\u306E\u6750\u6599\u304C\u8DB3\u308A\u307E\u305B\u3093\uFF09</div></div>';
    }
    if (data.kind === "changed") {
      return html + body + '<div class="c-dim" style="font-size:12px">\u7DE0\u5207\u306E\u5F8C\u306B\u30C7\u30FC\u30BF\u304C\u5909\u308F\u308A\u3001\u4ECA\u306E\u8A08\u7B97\u3067\u306F\u25CE\u304C\u5225\u306E\u8247\u306B\u306A\u308B\u305F\u3081\u3001\u6839\u62E0\u306F\u51FA\u305B\u307E\u305B\u3093</div></div>';
    }
    var idx = {};
    if (Array.isArray(src.l2boats))
      src.l2boats.forEach(function(bn, i) {
        idx[bn] = i;
      });
    var lctx = {
      race: ctx.race,
      preview: ctx.preview,
      src,
      baseOf: function(bn) {
        return idx[bn] != null && Array.isArray(src.l2base) ? src.l2base[idx[bn]] : null;
      }
    };
    var t = data.top;
    body += "<div>" + _reasonBoatHead("\u25CE", t.boat, t.prob, lctx) + "</div>";
    if (data.kind === "l2") {
      var lab = function(list, bn) {
        return list.map(function(x) {
          return _reasonLabel(x.g, bn, lctx);
        }).join("\u3001");
      };
      if (t.plus.length) body += "<div>\u30FB\u5F37\u307F: " + lab(t.plus, t.boat) + "</div>";
      if (t.minus.length) body += "<div>\u30FB\u4E0D\u5B89: " + lab(t.minus, t.boat) + "</div>";
      if (data.second) {
        var s = data.second;
        body += '<div style="margin-top:4px">' + _reasonBoatHead("\u25CB", s.boat, s.prob, lctx) + "</div><div>\u30FB\u25CE\u3088\u308A\u4E0A: " + lab(s.over, s.boat) + "</div>";
      }
      body += '<div class="c-dim" style="font-size:11px;margin-top:4px">AI \u306E\u8A08\u7B97\uFF08\u5B66\u7FD2\u3057\u305F\u91CD\u307F\uFF09\u3067\u3001\u307B\u304B\u306E\u8247\u3068\u306E\u5DEE\u304C\u5927\u304D\u304B\u3063\u305F\u9805\u76EE\u3067\u3059</div>';
    } else {
      if (t.reasons.length)
        body += "<div>\u30FB\u5F37\u307F: " + t.reasons.map(function(r) {
          return escText(r);
        }).join("\u3001") + "</div>";
      if (t.risks.length)
        body += "<div>\u30FB\u4E0D\u5B89: " + t.risks.map(function(r) {
          return escText(r);
        }).join("\u3001") + "</div>";
      body += '<div class="c-dim" style="font-size:11px;margin-top:4px">\u9078\u624B\u306E\u96C6\u8A08\u304C\u5C4A\u304F\u524D\u306E\u3001\u7C21\u6613\u306A\u63A1\u70B9\u306E\u7406\u7531\u3067\u3059</div>';
    }
    return html + body + "</div>";
  }
  globalThis.REASON_GROUP_OF = REASON_GROUP_OF;
  globalThis._reasonGroupOf = _reasonGroupOf;
  globalThis._reasonContrib = _reasonContrib;
  globalThis._raceReasonData = _raceReasonData;
  globalThis._renderRaceReason = _renderRaceReason;
})();

/* BUILD:REPORTING_RACE_DETAIL_REASON:END */

/* BUILD:REPORTING_LAB_PICKS:START */
"use strict";
(() => {
  // ../src/reporting/lab_picks.js
  var LAB_PICKS_KEY = "boatrace_lab_picks";
  var LAB_ALLOC_BUDGET = 1e3;
  var LAB_STRATEGIES = [
    ["W_top", "win", "\u5358\u52DD \u25CE 1\u70B9", false],
    ["W_top2", "win", "\u5358\u52DD \u25CE\u25CB 2\u70B9", false],
    ["W_b1", "win", "\u5358\u52DD 1\u53F7\u8247 1\u70B9\uFF08\u6BD4\u8F03\u7528\uFF09", false],
    ["W_fav", "win", "\u5358\u52DD 1\u756A\u4EBA\u6C17 1\u70B9\uFF08\u6BD4\u8F03\u7528\uFF09", true],
    ["W_ev12", "win", "\u5358\u52DD \u671F\u5F85\u50241.2\u4EE5\u4E0A\u3092\u5168\u90E8", true],
    ["X_p1", "ex", "2\u9023\u5358 \u78BA\u7387\u9806 1\u70B9", false],
    ["X_p3", "ex", "2\u9023\u5358 \u78BA\u7387\u9806 3\u70B9", false],
    ["X_p5", "ex", "2\u9023\u5358 \u78BA\u7387\u9806 5\u70B9\uFF08\u30A2\u30D7\u30EA\u306E\u65E2\u5B9A\uFF09", false],
    ["X_p8", "ex", "2\u9023\u5358 \u78BA\u7387\u9806 8\u70B9", false],
    ["X_nag", "ex", "2\u9023\u5358 \u25CE1\u7740\u6D41\u3057 5\u70B9", false],
    ["X_box3", "ex", "2\u9023\u5358 \u4E0A\u4F4D3\u8247\u30DC\u30C3\u30AF\u30B9 6\u70B9", false],
    ["X_fav5", "ex", "2\u9023\u5358 \u4EBA\u6C17\u9806 5\u70B9\uFF08\u6BD4\u8F03\u7528\uFF09", true],
    ["X_ev12", "ex", "2\u9023\u5358 \u671F\u5F85\u50241.2\u4EE5\u4E0A\u3092\u5168\u90E8", true],
    ["Q_p1", "qu", "2\u9023\u8907 \u78BA\u7387\u9806 1\u70B9", false],
    ["Q_p3", "qu", "2\u9023\u8907 \u78BA\u7387\u9806 3\u70B9", false],
    ["Q_p5", "qu", "2\u9023\u8907 \u78BA\u7387\u9806 5\u70B9", false],
    ["Q_ev12", "qu", "2\u9023\u8907 \u671F\u5F85\u50241.2\u4EE5\u4E0A\u3092\u5168\u90E8", true],
    ["T_p1", "tri", "3\u9023\u5358 \u78BA\u7387\u9806 1\u70B9", false],
    ["T_p5", "tri", "3\u9023\u5358 \u78BA\u7387\u9806 5\u70B9", false],
    ["T_p10", "tri", "3\u9023\u5358 \u78BA\u7387\u9806 10\u70B9\uFF08\u30A2\u30D7\u30EA\u306E\u65E2\u5B9A\uFF09", false],
    ["T_p20", "tri", "3\u9023\u5358 \u78BA\u7387\u9806 20\u70B9", false],
    ["T_f4", "tri", "3\u9023\u5358 \u25CE-\u25CB\u25B2-\u25CB\u25B2\u25B3 4\u70B9", false],
    ["T_f6", "tri", "3\u9023\u5358 \u25CE1\u7740\u56FA\u5B9A 2\u30FB3\u7740\u25CB\u25B2\u25B3 6\u70B9", false],
    ["T_nag", "tri", "3\u9023\u5358 \u25CE1\u7740\u6D41\u3057 20\u70B9", false],
    ["T_box3", "tri", "3\u9023\u5358 \u4E0A\u4F4D3\u8247\u30DC\u30C3\u30AF\u30B9 6\u70B9", false],
    ["T_box4", "tri", "3\u9023\u5358 \u4E0A\u4F4D4\u8247\u30DC\u30C3\u30AF\u30B9 24\u70B9", false],
    ["T_fav10", "tri", "3\u9023\u5358 \u4EBA\u6C17\u9806 10\u70B9\uFF08\u6BD4\u8F03\u7528\uFF09", true],
    ["T_mix10", "tri", "3\u9023\u5358 \u4E88\u60F3\u3068\u4EBA\u6C17\u3092\u6DF7\u305C\u305F\u9806 10\u70B9", true],
    ["T_ev10", "tri", "3\u9023\u5358 \u671F\u5F85\u50241.0\u4EE5\u4E0A\u3092\u5168\u90E8", true],
    ["T_ev12", "tri", "3\u9023\u5358 \u671F\u5F85\u50241.2\u4EE5\u4E0A\u3092\u5168\u90E8", true],
    ["T_ev15", "tri", "3\u9023\u5358 \u671F\u5F85\u50241.5\u4EE5\u4E0A\u3092\u5168\u90E8", true],
    ["R_p1", "trio", "3\u9023\u8907 \u78BA\u7387\u9806 1\u70B9", false],
    ["R_p3", "trio", "3\u9023\u8907 \u78BA\u7387\u9806 3\u70B9", false],
    ["R_p5", "trio", "3\u9023\u8907 \u78BA\u7387\u9806 5\u70B9", false],
    ["R_box4", "trio", "3\u9023\u8907 \u4E0A\u4F4D4\u8247\u30DC\u30C3\u30AF\u30B9 4\u70B9", false],
    ["R_ev12", "trio", "3\u9023\u8907 \u671F\u5F85\u50241.2\u4EE5\u4E0A\u3092\u5168\u90E8", true]
  ];
  var LAB_ALLOC_IDS = [
    "W_top2",
    "X_p3",
    "X_p5",
    "X_p8",
    "X_box3",
    "Q_p3",
    "Q_p5",
    "T_p5",
    "T_f6",
    "T_box3",
    "R_p3",
    "R_p5"
  ];
  var LAB_KIND_LABEL = { win: "\u5358\u52DD", ex: "2\u9023\u5358", qu: "2\u9023\u8907", tri: "3\u9023\u5358", trio: "3\u9023\u8907" };
  var LAB_MIX_A = 0.4;
  function _labStrategy(id) {
    var base = String(id || "");
    var alloc = /_a$/.test(base);
    if (alloc) base = base.slice(0, -2);
    if (alloc && LAB_ALLOC_IDS.indexOf(base) < 0) return null;
    for (var i = 0; i < LAB_STRATEGIES.length; i++) {
      var s = LAB_STRATEGIES[i];
      if (s[0] === base) {
        return {
          id: String(id),
          base,
          kind: s[1],
          label: s[2] + (alloc ? " 1000\u5186\u3092\u78BA\u7387\u306B\u6BD4\u4F8B" : ""),
          odds: s[3],
          alloc
        };
      }
    }
    return null;
  }
  function _labCombos() {
    var tri = [], ex = [], qu = [], trio = [];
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
    return { tri, ex, qu, trio };
  }
  function _labOrder(arr, desc) {
    var ix = arr.map(function(_, i) {
      return i;
    });
    ix.sort(function(i, j) {
      var d = desc ? arr[j] - arr[i] : arr[i] - arr[j];
      return d !== 0 && !isNaN(d) ? d : i - j;
    });
    return ix;
  }
  function labPicks(triDist, odds) {
    var C = _labCombos();
    var P = C.tri.map(function(t) {
      var v = +triDist[t.join("-")];
      return v > 0 ? v : 0;
    });
    var tot = P.reduce(function(a, b2) {
      return a + b2;
    }, 0);
    if (!(tot > 0)) return {};
    P = P.map(function(v) {
      return v / tot;
    });
    var win = [0, 0, 0, 0, 0, 0], ex = C.ex.map(function() {
      return 0;
    }), qu = C.qu.map(function() {
      return 0;
    }), trio = C.trio.map(function() {
      return 0;
    });
    var exIx = {}, quIx = {}, trioIx = {};
    C.ex.forEach(function(t, i) {
      exIx[t.join("-")] = i;
    });
    C.qu.forEach(function(t, i) {
      quIx[t.join("-")] = i;
    });
    C.trio.forEach(function(t, i) {
      trioIx[t.join("-")] = i;
    });
    C.tri.forEach(function(t, i) {
      win[t[0] - 1] += P[i];
      ex[exIx[t[0] + "-" + t[1]]] += P[i];
      qu[quIx[Math.min(t[0], t[1]) + "-" + Math.max(t[0], t[1])]] += P[i];
      trio[trioIx[t.slice().sort().join("-")]] += P[i];
    });
    var probs = { win, ex, qu, tri: P, trio };
    var names = {
      win: [1, 2, 3, 4, 5, 6].map(String),
      ex: C.ex.map(function(t) {
        return t.join("-");
      }),
      qu: C.qu.map(function(t) {
        return t.join("=");
      }),
      tri: C.tri.map(function(t) {
        return t.join("-");
      }),
      trio: C.trio.map(function(t) {
        return t.join("=");
      })
    };
    var rank = _labOrder(win, true).map(function(i) {
      return i + 1;
    });
    var m1 = rank[0], m2 = rank[1], m3 = rank[2], m4 = rank[3];
    var top = function(arr2, n) {
      return _labOrder(arr2, true).slice(0, n);
    };
    var triIdx = function(a, b2, c) {
      return names.tri.indexOf(a + "-" + b2 + "-" + c);
    };
    var o = {};
    o.W_top = [m1 - 1];
    o.W_top2 = [m1 - 1, m2 - 1];
    o.W_b1 = [0];
    [1, 3, 5, 8].forEach(function(n) {
      o["X_p" + n] = top(ex, n);
    });
    o.X_nag = [];
    for (var b = 1; b <= 6; b++) if (b !== m1) o.X_nag.push(exIx[m1 + "-" + b]);
    o.X_box3 = [];
    [m1, m2, m3].forEach(function(a) {
      [m1, m2, m3].forEach(function(b2) {
        if (a !== b2) o.X_box3.push(exIx[a + "-" + b2]);
      });
    });
    [1, 3, 5].forEach(function(n) {
      o["Q_p" + n] = top(qu, n);
      o["R_p" + n] = top(trio, n);
    });
    [1, 5, 10, 20].forEach(function(n) {
      o["T_p" + n] = top(P, n);
    });
    o.T_f4 = [];
    [m2, m3].forEach(function(b2) {
      [m2, m3, m4].forEach(function(c) {
        if (c !== b2) o.T_f4.push(triIdx(m1, b2, c));
      });
    });
    o.T_f6 = [];
    [m2, m3, m4].forEach(function(b2) {
      [m2, m3, m4].forEach(function(c) {
        if (c !== b2) o.T_f6.push(triIdx(m1, b2, c));
      });
    });
    var in3 = [m1, m2, m3], in4 = [m1, m2, m3, m4];
    o.T_nag = [];
    o.T_box3 = [];
    o.T_box4 = [];
    C.tri.forEach(function(t, i) {
      if (t[0] === m1) o.T_nag.push(i);
      if (t.every(function(x) {
        return in3.indexOf(x) >= 0;
      }))
        o.T_box3.push(i);
      if (t.every(function(x) {
        return in4.indexOf(x) >= 0;
      }))
        o.T_box4.push(i);
    });
    o.R_box4 = [];
    C.trio.forEach(function(t, i) {
      if (t.every(function(x) {
        return in4.indexOf(x) >= 0;
      }))
        o.R_box4.push(i);
    });
    var od = odds || {};
    var arr = function(src, list) {
      return list.map(function(nm) {
        var v = src ? +src[nm.replace(/=/g, "-")] || +src[nm] : NaN;
        return v > 0 && isFinite(v) ? v : NaN;
      });
    };
    var ow = od.win ? arr(od.win, names.win) : null, ox = od.exacta ? arr(od.exacta, names.ex) : null, oq = od.quinella ? arr(od.quinella, names.qu) : null, ot = od.trifecta ? arr(od.trifecta, names.tri) : null, oc = od.trio ? arr(od.trio, names.trio) : null;
    var finOrder = function(a, n) {
      var f = a.map(function(v) {
        return isNaN(v) ? Infinity : v;
      });
      return _labOrder(f, false).filter(function(i) {
        return f[i] !== Infinity;
      }).slice(0, n);
    };
    var ev = function(p, a, th) {
      var out2 = [];
      for (var i = 0; i < p.length; i++) if (!isNaN(a[i]) && p[i] * a[i] >= th) out2.push(i);
      return out2;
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
      var mix = P.map(function(p, i) {
        return !isNaN(ot[i]) && p > 0 ? LAB_MIX_A * Math.log(Math.max(p, 1e-12)) - (1 - LAB_MIX_A) * Math.log(ot[i]) : -Infinity;
      });
      o.T_mix10 = _labOrder(mix, true).filter(function(i) {
        return mix[i] !== -Infinity;
      }).slice(0, 10);
      o.T_ev10 = ev(P, ot, 1);
      o.T_ev12 = ev(P, ot, 1.2);
      o.T_ev15 = ev(P, ot, 1.5);
    }
    if (oc) o.R_ev12 = ev(trio, oc, 1.2);
    var out = {};
    LAB_STRATEGIES.forEach(function(s) {
      var id = s[0], kind = s[1];
      if (!o[id]) {
        out[id] = { kind, tickets: [], noOdds: true };
        return;
      }
      out[id] = {
        kind,
        tickets: o[id].map(function(i) {
          return { combo: names[kind][i], prob: probs[kind][i] };
        })
      };
    });
    return out;
  }
  function labAllocate(probs, units) {
    var n = probs.length;
    var out = probs.map(function() {
      return 0;
    });
    units = Math.floor(units);
    if (!(n > 0) || !(units > 0)) return out;
    if (units <= n) {
      _labOrder(probs, true).slice(0, units).forEach(function(i) {
        out[i] = 1;
      });
      return out;
    }
    var rest = units - n;
    var sum = probs.reduce(function(a, b) {
      return a + (b > 0 ? b : 0);
    }, 0);
    var share = probs.map(function(p) {
      return sum > 0 ? rest * (p > 0 ? p : 0) / sum : rest / n;
    });
    var used = 0;
    share.forEach(function(s, i) {
      out[i] = 1 + Math.floor(s + 1e-9);
      used += Math.floor(s + 1e-9);
    });
    var frac = share.map(function(s) {
      return s - Math.floor(s + 1e-9);
    });
    _labOrder(frac, true).slice(0, rest - used).forEach(function(i) {
      out[i] += 1;
    });
    return out;
  }
  function labLoadPicks() {
    try {
      var raw = typeof localStorage !== "undefined" ? localStorage.getItem(LAB_PICKS_KEY) : null;
      if (!raw) return null;
      var v = JSON.parse(raw);
      if (!v || !Array.isArray(v.ids)) return null;
      var ids = v.ids.filter(function(id) {
        return !!_labStrategy(id);
      });
      if (!ids.length) return null;
      var budget = Math.floor(+v.budget / 100) * 100;
      return { ids: ids.slice(0, 50), budget: budget > 0 ? Math.min(budget, 1e6) : 0 };
    } catch (_) {
      return null;
    }
  }
  function labPlan(ids, picks, budget) {
    var rows = [];
    ids.forEach(function(id) {
      var s = _labStrategy(id);
      if (!s) return;
      var p = picks[s.base] || { tickets: [], noOdds: true };
      rows.push({ s, src: p, tickets: [], note: "" });
    });
    var active = rows.filter(function(r) {
      return r.src.tickets.length > 0;
    });
    var units = budget > 0 ? Math.floor(budget / 100) : 0;
    active.forEach(function(r, k) {
      var u;
      if (units > 0) u = Math.floor(units / active.length) + (k < units % active.length ? 1 : 0);
      else u = r.s.alloc ? LAB_ALLOC_BUDGET / 100 : r.src.tickets.length;
      var probs = r.src.tickets.map(function(t) {
        return t.prob;
      });
      var a = r.s.alloc || units > 0 ? labAllocate(probs, u) : probs.map(function() {
        return 1;
      });
      r.src.tickets.forEach(function(t, i) {
        if (a[i] > 0) r.tickets.push({ combo: t.combo, prob: t.prob, yen: a[i] * 100 });
      });
      if (r.tickets.length < r.src.tickets.length)
        r.note = "\u4E88\u7B97\u304C\u8DB3\u308A\u306A\u3044\u306E\u3067\u3001\u78BA\u7387\u306E\u9AD8\u3044\u9806\u306B " + r.tickets.length + " \u70B9\uFF08\u5168\u90E8\u3067 " + r.src.tickets.length + " \u70B9\uFF09";
    });
    rows.forEach(function(r) {
      if (r.src.tickets.length) return;
      r.note = r.src.noOdds ? "\u3053\u306E\u5238\u7A2E\u306E\u30AA\u30C3\u30BA\u304C\u7121\u3044\uFF08\u307E\u305F\u306F\u53E4\u3044\uFF09\u306E\u3067\u51FA\u305B\u307E\u305B\u3093" : "\u3053\u306E\u30EC\u30FC\u30B9\u306F\u8A72\u5F53\u306A\u3057";
    });
    var total = 0;
    rows.forEach(function(r) {
      r.tickets.forEach(function(t) {
        total += t.yen;
      });
    });
    return { rows, total };
  }
  function _labOddsFresh(raceOdds, sid, rn) {
    if (!raceOdds || typeof _raceOddsAgeMin !== "function") return null;
    var limit = typeof ODDS_STALE_EV_MIN !== "undefined" ? ODDS_STALE_EV_MIN : 10;
    var now = Date.now(), ref = now;
    if (sid != null && rn != null && typeof _closedAtMs === "function" && typeof programData !== "undefined") {
      var pg = programData && programData[sid] && programData[sid][rn];
      var close = pg ? _closedAtMs(pg.race_closed_at) : null;
      if (close != null && close < now) ref = close;
    }
    var age = _raceOddsAgeMin(raceOdds, now);
    if (age == null) return null;
    return now - age * 6e4 >= ref - limit * 6e4 ? raceOdds : null;
  }
  function _labPlanFor(pred, raceOdds, sid, rn) {
    var sel = labLoadPicks();
    if (!sel || !pred || !Array.isArray(pred.marks) || typeof buildTrifectaProbDist !== "function") return null;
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
  function _labNeedOdds() {
    var sel = labLoadPicks(), out = { any: false, full: false };
    if (!sel) return out;
    sel.ids.forEach(function(id) {
      var s = _labStrategy(id);
      if (!s || !s.odds) return;
      out.any = true;
      if (s.kind === "trio") out.full = true;
    });
    return out;
  }
  function _labNormCombo(kind, combo) {
    var d = String(combo).match(/[1-6]/g) || [];
    if (kind === "qu" || kind === "trio") return d.sort().join("=");
    return d.join("-");
  }
  function _labRecordFor(pred, sid, rn) {
    var odds = typeof getOddsForRace === "function" ? getOddsForRace(sid, rn) : null;
    var plan = _labPlanFor(pred, odds, sid, rn);
    if (!plan) return { bets: null, skip: null, m: null, cm: null };
    var out = {}, skip = [], n = 0;
    plan.rows.forEach(function(r) {
      if (!r.tickets.length) {
        if (r.src.noOdds) skip.push(r.s.id);
        return;
      }
      out[r.s.id] = {
        k: r.s.kind,
        t: r.tickets.map(function(t) {
          return [_labNormCombo(r.s.kind, t.combo), t.yen];
        })
      };
      n++;
    });
    return {
      bets: n ? out : null,
      skip: skip.length ? skip : null,
      m: _labMarks(pred, plan.sel),
      cm: _labCloseMin(sid, rn)
    };
  }
  function _labBetsFor(pred, sid, rn) {
    return _labRecordFor(pred, sid, rn).bets;
  }
  function _labMarks(pred, sel) {
    if (!pred || !Array.isArray(pred.marks) || !pred.marks.length || !sel) return null;
    var r = function(v, d) {
      return Number.isFinite(v) ? +(+v).toFixed(d) : null;
    };
    var m = pred.marks.map(function(k) {
      var c = k.fc != null ? k.fc : k.course;
      return [k.boat, r(k.prob, 6), r(k.s2, 4), r(k.s3, 4), Number.isFinite(+c) ? +c : null];
    });
    return { fm: pred.marks[0].fm === 1 ? 1 : 0, m, ids: sel.ids.slice(), b: sel.budget || 0 };
  }
  function _labMarksBack(lm) {
    return (lm && Array.isArray(lm.m) ? lm.m : []).map(function(a, i) {
      var k = { boat: a[0], prob: a[1] || 0 };
      if (a[2] != null) k.s2 = a[2];
      if (a[3] != null) k.s3 = a[3];
      if (a[4] != null) k.course = a[4];
      if (i === 0) k.fm = lm.fm;
      return k;
    });
  }
  function _labCloseMin(sid, rn) {
    if (typeof programData === "undefined" || !programData || typeof _closedAtMs !== "function") return null;
    var pg = programData[sid] && programData[sid][rn];
    var ms = pg ? _closedAtMs(pg.race_closed_at) : null;
    return ms == null ? null : Math.round(ms / 6e4);
  }
  function _labTickFor(cm) {
    var e = cm - 1;
    return e - ((e - 2) % 5 + 5) % 5;
  }
  function _labServerOdds(r) {
    return { win: r.w || null, exacta: r.x || null, quinella: r.q || null, trifecta: r.t || null, trio: r.r || null };
  }
  var LAB_ODDS_KEY_OF = { win: "w", ex: "x", qu: "q", tri: "t", trio: "r" };
  function _labFairBets(lm, r) {
    if (!lm || !Array.isArray(lm.ids) || !lm.ids.length || !r || typeof buildTrifectaProbDist !== "function") return null;
    var need = false;
    lm.ids.forEach(function(id) {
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
    plan.rows.forEach(function(row) {
      out[row.s.id] = {
        k: row.s.kind,
        t: row.tickets.map(function(t) {
          return [_labNormCombo(row.s.kind, t.combo), t.yen];
        })
      };
    });
    return out;
  }
  var _labArchiveBusy = false;
  var _labArchiveAt = 0;
  var LAB_ARCHIVE_DAYS = 14;
  async function _labArchivePass(opt) {
    opt = opt || {};
    var now = opt.now || Date.now();
    if (_labArchiveBusy || !opt.force && now - _labArchiveAt < 6e4) return 0;
    var base = typeof WORKER_BASE !== "undefined" && WORKER_BASE ? WORKER_BASE : "";
    var f = opt.fetch || (typeof fetch === "function" ? fetch : null);
    if (!base || !f || typeof safeParse !== "function") return 0;
    _labArchiveBusy = true;
    _labArchiveAt = now;
    try {
      var nowMin = Math.floor(now / 6e4);
      var keyOf = function(h) {
        return h.date + "_" + parseInt(h.stadium) + "_" + parseInt(h.race);
      };
      var todo = safeParse("boatrace_history", []).filter(function(h) {
        return h && h.lab_m && h.lab_cm && /^\d{8}$/.test(String(h.date)) && nowMin >= h.lab_cm + 2 && nowMin - h.lab_cm < LAB_ARCHIVE_DAYS * 1440 - 60;
      });
      if (!todo.length) return 0;
      var byDay = {};
      todo.forEach(function(h) {
        var t = _labTickFor(h.lab_cm);
        var d = byDay[h.date] || (byDay[h.date] = {});
        [0, -5, 5, -10, 10].forEach(function(o) {
          d[t + o] = 1;
        });
      });
      var docs = {}, okDay = {};
      for (var day in byDay) {
        var ticks = Object.keys(byDay[day]);
        docs[day] = {};
        okDay[day] = true;
        for (var i = 0; i < ticks.length; i += 40) {
          try {
            var res = await f(base + "/api/lab-odds?hd=" + day + "&t=" + ticks.slice(i, i + 40).join(","));
            if (!res || !res.ok) {
              okDay[day] = false;
              continue;
            }
            var j = await res.json();
            Object.assign(docs[day], j && j.docs || {});
          } catch (_) {
            okDay[day] = false;
          }
        }
      }
      var findRace = function(h) {
        var t = _labTickFor(h.lab_cm), k = parseInt(h.stadium) + "-" + parseInt(h.race), alt = null;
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
      todo.forEach(function(h) {
        var r = findRace(h);
        if (!r) {
          if (okDay[h.date] && nowMin >= h.lab_cm + 15) plans[keyOf(h)] = { na: 1, m: h.lab_m };
          return;
        }
        var b2 = _labFairBets(h.lab_m, r);
        plans[keyOf(h)] = b2 ? { b2, m: h.lab_m } : { na: 2, m: h.lab_m };
      });
      if (!Object.keys(plans).length) return 0;
      var history = safeParse("boatrace_history", []), n = 0;
      history.forEach(function(h) {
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
          var r2 = h.lab_pay && typeof _labJudge2 === "function" ? _labJudge2(p.b2, h.lab_pay) : null;
          if (r2) h.lab_res2 = r2;
          else delete h.lab_res2;
        }
        delete h.lab_pay;
        n++;
      });
      if (n && typeof safeSet === "function") safeSet("boatrace_history", history);
      return n;
    } finally {
      _labArchiveBusy = false;
    }
  }
  function labStrategyLabel(id) {
    var s = _labStrategy(id);
    return s ? s.label : String(id);
  }
  function _labEsc(x) {
    return typeof escText === "function" ? escText(x) : String(x).replace(/[&<>"']/g, "");
  }
  function _renderLabRecord(rec) {
    if (!rec) return "";
    var bets = rec.b2 || (rec.wait || rec.na ? null : rec.b1);
    var h = '<div style="margin-top:12px;padding:8px;background:rgba(25,118,210,0.06);border-left:3px solid var(--accent);border-radius:6px"><div class="bet-label" style="color:var(--accent)">\u{1F9EA} \u88CF\u30DA\u30FC\u30B8\u3067\u9078\u3093\u3060\u8CB7\u3044\u65B9 <span style="font-size:11px;color:var(--text-dim);font-weight:400">\u7DE0\u5207\u306E\u6642\u70B9\u306E\u8A18\u9332</span></div>';
    var note = "";
    if (rec.wait) note = "\u7DE0\u5207\u524D\u306E\u30AA\u30C3\u30BA\u3092\u8AAD\u307F\u8FBC\u3080\u3068\u3001\u6210\u7E3E\u3067\u6570\u3048\u308B\u7D44\u304C\u51FA\u307E\u3059\uFF081\u301C2 \u5206\uFF09\u3002";
    else if (rec.na) note = "\u7DE0\u5207\u524D\u306E\u30AA\u30C3\u30BA\u304C\u53D6\u308C\u306A\u304B\u3063\u305F\u306E\u3067\u3001\u6210\u7E3E\u3067\u306F\u6570\u3048\u307E\u305B\u3093\u3002";
    else if (!bets) return "";
    var total = 0;
    Object.keys(bets || {}).forEach(function(id) {
      var b = bets[id];
      if (!b || !Array.isArray(b.t)) return;
      h += '<div style="font-size:12px;font-weight:700;margin-top:6px">' + _labEsc(labStrategyLabel(id)) + "</div>";
      if (!b.t.length) h += '<div style="font-size:11px;color:var(--text-dim)">\u3053\u306E\u30EC\u30FC\u30B9\u306F\u8A72\u5F53\u306A\u3057</div>';
      else {
        h += '<div class="bet-combos">';
        b.t.forEach(function(t) {
          total += +t[1] || 0;
          h += '<span class="bet-chip">' + _labEsc(b.k === "win" ? t[0] + "\u53F7\u8247" : t[0]) + '<span style="font-size:11px;color:var(--accent);font-weight:700;margin-left:4px">\xA5' + (+t[1] || 0).toLocaleString() + "</span></span>";
        });
        h += "</div>";
      }
    });
    if (bets) note = "\u5408\u8A08 \xA5" + total.toLocaleString() + (rec.b2 ? "\u3002\u6210\u7E3E\u30BF\u30D6\u306F\u3053\u306E\u7D44\u3067\u6570\u3048\u307E\u3059\u3002" : "\u3002");
    return h + '<div style="font-size:11px;color:var(--text-dim);margin-top:6px">' + note + "</div></div>";
  }
  function _renderLabPicks(pred, raceOdds) {
    if (pred && pred.locked) return _renderLabRecord(pred.lab);
    var plan = _labPlanFor(pred, raceOdds);
    if (!plan) return "";
    var sel = plan.sel;
    if (!plan.rows.length) return "";
    var esc = _labEsc;
    var h = '<div style="margin-top:12px;padding:8px;background:rgba(25,118,210,0.06);border-left:3px solid var(--accent);border-radius:6px"><div class="bet-label" style="color:var(--accent)">\u{1F9EA} \u88CF\u30DA\u30FC\u30B8\u3067\u9078\u3093\u3060\u8CB7\u3044\u65B9 <span style="font-size:11px;color:var(--text-dim);font-weight:400">' + (sel.budget > 0 ? "\u4E88\u7B97 \xA5" + sel.budget.toLocaleString() + " \u3092\u5272\u308A\u632F\u308A" : "\u4E88\u7B97\u306A\u3057\uFF081\u70B9100\u5186\uFF09") + "</span></div>";
    plan.rows.forEach(function(r) {
      h += '<div style="font-size:12px;font-weight:700;margin-top:6px">' + esc(r.s.label) + "</div>";
      if (r.tickets.length) {
        h += '<div class="bet-combos">';
        r.tickets.forEach(function(t) {
          h += '<span class="bet-chip">' + esc(LAB_KIND_LABEL[r.s.kind] === "\u5358\u52DD" ? t.combo + "\u53F7\u8247" : t.combo) + ' <span class="fs-9 c-dim">' + (t.prob * 100).toFixed(1) + '%</span><span style="font-size:11px;color:var(--accent);font-weight:700;margin-left:4px">\xA5' + t.yen.toLocaleString() + "</span></span>";
        });
        h += "</div>";
      }
      if (r.note) h += '<div style="font-size:11px;color:var(--text-dim)">' + esc(r.note) + "</div>";
    });
    h += '<div style="font-size:11px;color:var(--text-dim);margin-top:6px">\u5408\u8A08 \xA5' + plan.total.toLocaleString() + "\u3002\u7D50\u679C\u304C\u51FA\u305F\u3089\u6210\u7E3E\u30BF\u30D6\u3067\u6570\u3048\u307E\u3059\u3002\u3069\u308C\u3082\u904E\u53BB\u306E\u691C\u8A3C\u3067\u56DE\u53CE\u7387\u306F 1 \u672A\u6E80\u3067\u3059\uFF08\u88CF\u30DA\u30FC\u30B8\u306E\u8868\uFF09\u3002\u53C2\u8003\u3068\u3057\u3066\u304A\u4F7F\u3044\u304F\u3060\u3055\u3044\u3002</div></div>";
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
})();

/* BUILD:REPORTING_LAB_PICKS:END */

// 2026-11-25: 選手ページ（lazy chunk app-rest-racer。scripts/split_app.py の REST_RACER_BUILD_MARKERS）
/* BUILD:DISCOVERY_RACER_PROFILES:START */
"use strict";
(() => {
  // ../src/discovery/racer_profiles_loader.js
  var _racerProfilesLoading = false;
  function _loadRacerProfiles(onLoaded) {
    if (globalThis._racerProfiles || _racerProfilesLoading) return;
    _racerProfilesLoading = true;
    var startup = globalThis._racerProfilesReady;
    var wait = startup && typeof startup.then === "function" ? startup : Promise.resolve();
    wait.then(function() {
      if (globalThis._racerProfiles || typeof fetch !== "function") return null;
      return fetch("data/db/racerDB.json", { cache: "no-cache" }).then(function(r) {
        return r.ok ? r.json() : null;
      });
    }).then(function(j) {
      if (j && j.racers && !globalThis._racerProfiles) {
        globalThis._racerProfiles = j.racers;
        globalThis._racerProfilesAt = j.updated_at || "";
      }
      if (globalThis._racerProfiles && typeof onLoaded === "function") onLoaded();
    }).catch(function() {
    }).then(function() {
      _racerProfilesLoading = false;
    });
  }
  globalThis._loadRacerProfiles = _loadRacerProfiles;
  var _racerExtLoading = false;
  function _loadRacerExt(onLoaded) {
    if (globalThis._racerExt || _racerExtLoading || typeof fetch !== "function") return;
    _racerExtLoading = true;
    fetch("data/db/racer_ext.json", { cache: "no-cache" }).then(function(r) {
      return r.ok ? r.json() : null;
    }).then(function(j) {
      if (!j || !j.racers) return;
      globalThis._racerExt = j;
      if (typeof onLoaded === "function") onLoaded();
    }).catch(function() {
    }).then(function() {
      _racerExtLoading = false;
    });
  }
  var RACER_OFFICIAL_TTL_MS = 30 * 6e4;
  var RACER_OFFICIAL_RETRY_MS = 3 * 6e4;
  var RACER_OFFICIAL_TIMEOUT_MS = 25e3;
  var RACER_OFFICIAL_BATCH_MAX = 20;
  var RACER_OFFICIAL_BATCH_GAP_MS = 300;
  var RACER_OFFICIAL_FAIL_RUN_MAX = 3;
  var RACER_OFFICIAL_PAUSE_MS = 10 * 6e4;
  var _racerOfficialCache = {};
  var _racerOfficialFailRun = 0;
  var _racerOfficialPausedUntil = 0;
  function _racerOfficialOf(id) {
    return _racerOfficialCache[String(id)] || null;
  }
  function _racerOfficialPaused(now) {
    var t = now || Date.now();
    return t < _racerOfficialPausedUntil && _racerOfficialPausedUntil - t <= RACER_OFFICIAL_PAUSE_MS;
  }
  function _racerOfficialNeeds(id, now, scheduleOnly) {
    var t = now || Date.now();
    var e = _racerOfficialCache[String(id)];
    if (e && e.loading) return false;
    if (_racerOfficialPaused(t)) return false;
    if (!e) return true;
    var age = t - e.at;
    var partial = !scheduleOnly && !!(e.data && e.data.back3_ok === false);
    return age >= (e.failed || partial ? RACER_OFFICIAL_RETRY_MS : RACER_OFFICIAL_TTL_MS) || age < 0;
  }
  function _loadRacerOfficial(id, onLoaded, now) {
    id = String(id == null ? "" : id);
    if (!/^\d{4,5}$/.test(id) || !_racerOfficialNeeds(id, now)) return false;
    var base = typeof WORKER_BASE !== "undefined" && WORKER_BASE ? WORKER_BASE : "";
    if (!base || typeof fetch !== "function") return false;
    var prev = _racerOfficialCache[id] && _racerOfficialCache[id].data ? _racerOfficialCache[id].data : null;
    _racerOfficialCache[id] = { at: now || Date.now(), data: prev, loading: true, failed: false };
    var opt = {};
    try {
      if (typeof capabilities !== "undefined" && capabilities && typeof capabilities.makeTimeoutSignal === "function") {
        opt.signal = capabilities.makeTimeoutSignal(RACER_OFFICIAL_TIMEOUT_MS);
      }
    } catch (_) {
    }
    var done = function(data) {
      var ok = !!(data && !data.error && Array.isArray(data.schedule));
      _racerOfficialCache[id] = { at: Date.now(), data: ok ? data : prev, loading: false, failed: !ok };
      if (ok) {
        _racerOfficialFailRun = 0;
      } else if (++_racerOfficialFailRun >= RACER_OFFICIAL_FAIL_RUN_MAX) {
        _racerOfficialFailRun = 0;
        _racerOfficialPausedUntil = Date.now() + RACER_OFFICIAL_PAUSE_MS;
      }
      if (typeof onLoaded === "function") onLoaded(id);
    };
    fetch(base + "/racer-proxy?toban=" + id, opt).then(function(r) {
      return r.ok ? r.json() : null;
    }).then(done, function() {
      done(null);
    });
    return true;
  }
  function _loadRacerOfficialMany(ids, onEach) {
    var queue = (ids || []).map(String).filter(function(id) {
      return /^\d{4,5}$/.test(id) && _racerOfficialNeeds(id, 0, true);
    }).slice(0, RACER_OFFICIAL_BATCH_MAX);
    var next = function() {
      var id = queue.shift();
      if (id == null) return;
      var started = _loadRacerOfficial(id, function(rid) {
        if (typeof onEach === "function") onEach(rid);
        setTimeout(next, RACER_OFFICIAL_BATCH_GAP_MS);
      });
      if (!started) next();
    };
    var n = queue.length;
    next();
    return n;
  }
  var RACER_LOG_SHARDS = 100;
  var RACER_LOG_TTL_MS = 30 * 6e4;
  var RACER_LOG_RETRY_MS = 3 * 6e4;
  var RACER_LOG_TIMEOUT_MS = 1e4;
  var _racerLogCache = {};
  function _racerLogShard(id) {
    return Number(id) % RACER_LOG_SHARDS;
  }
  function _racerLogOf(id) {
    if (!/^\d{4,5}$/.test(String(id))) return null;
    var e = _racerLogCache[_racerLogShard(id)];
    if (!e) return null;
    var rows = e.racers ? e.racers[String(id)] : null;
    return { loading: !!e.loading, failed: !!e.failed, rows: e.racers ? Array.isArray(rows) ? rows : [] : null };
  }
  function _loadRacerLog(id, onLoaded, now) {
    id = String(id == null ? "" : id);
    if (!/^\d{4,5}$/.test(id) || typeof fetch !== "function") return false;
    var n = _racerLogShard(id);
    var t = now || Date.now();
    var e = _racerLogCache[n];
    if (e) {
      if (e.loading) return false;
      var age = t - e.at;
      if (age >= 0 && age < (e.failed ? RACER_LOG_RETRY_MS : RACER_LOG_TTL_MS)) return false;
    }
    var prev = e && e.racers ? e.racers : null;
    _racerLogCache[n] = { at: t, racers: prev, loading: true, failed: false };
    var opt = { cache: "no-cache" };
    try {
      if (typeof capabilities !== "undefined" && capabilities && typeof capabilities.makeTimeoutSignal === "function") {
        opt.signal = capabilities.makeTimeoutSignal(RACER_LOG_TIMEOUT_MS);
      }
    } catch (_) {
    }
    var done = function(j) {
      var ok = !!(j && j.racers && typeof j.racers === "object" && !Array.isArray(j.racers));
      _racerLogCache[n] = { at: Date.now(), racers: ok ? j.racers : prev, loading: false, failed: !ok };
      if (typeof onLoaded === "function") onLoaded(id);
    };
    fetch("data/db/racer_log/" + (n < 10 ? "0" : "") + n + ".json", opt).then(function(r) {
      return r.ok ? r.json() : null;
    }).then(done, function() {
      done(null);
    });
    return true;
  }
  globalThis._loadRacerExt = _loadRacerExt;
  globalThis._loadRacerLog = _loadRacerLog;
  globalThis._racerLogOf = _racerLogOf;
  globalThis._racerLogCache = _racerLogCache;
  globalThis._racerOfficialOf = _racerOfficialOf;
  globalThis._racerOfficialPaused = _racerOfficialPaused;
  globalThis._loadRacerOfficial = _loadRacerOfficial;
  globalThis._loadRacerOfficialMany = _loadRacerOfficialMany;
  globalThis._racerOfficialCache = _racerOfficialCache;
})();

/* BUILD:DISCOVERY_RACER_PROFILES:END */

/* BUILD:REPORTING_RACER_PAGE:START */
"use strict";
(() => {
  // ../src/reporting/racer_page.js
  var RACER_SEARCH_MAX = 50;
  var CLS_LABEL = { 1: "A1", 2: "A2", 3: "B1", 4: "B2" };
  var _racerUi = { view: "list", tab: "", sid: "", q: "", id: "", from: "top", scroll: 0 };
  function _racerSearchKey(s) {
    s = String(s == null ? "" : s);
    try {
      s = s.normalize("NFKC");
    } catch (_) {
    }
    return s.replace(/[ぁ-ゖ]/g, function(c) {
      return String.fromCharCode(c.charCodeAt(0) + 96);
    }).replace(/[\s　]/g, "").toLowerCase();
  }
  function _kanaFull(s) {
    try {
      return String(s || "").normalize("NFKC");
    } catch (_) {
      return String(s || "");
    }
  }
  function _racerProgramBoat(e) {
    var race = typeof programData !== "undefined" && programData && programData[e.sid] ? programData[e.sid][e.rno] : null;
    if (!race || !Array.isArray(race.boats)) return null;
    for (var i = 0; i < race.boats.length; i++) {
      if (race.boats[i] && String(race.boats[i].racer_number) === String(e.id)) return race.boats[i];
    }
    return null;
  }
  function _racerClassOf(id, p, prog, now) {
    var X = globalThis._racerExt;
    var e = X && X.racers ? X.racers[String(id)] : null;
    var newCls = p && p.classNum || 0;
    var start = X && X.term && X.term.year ? Date.UTC(X.term.year, X.term.half === 2 ? 6 : 0, 1) - 9 * 36e5 : null;
    var before = start != null && (now || Date.now()) < start;
    var cur = prog && prog.racer_class_number || before && e && e.pc && e.pc[0] || newCls || 0;
    return { cls: cur, next: before && newCls && cur && newCls !== cur ? newCls : 0 };
  }
  function _racerIsoDay(now) {
    return new Date((now || Date.now()) + 9 * 36e5).toISOString().slice(0, 10);
  }
  function _racerNextSeries(id, now) {
    var o = typeof _racerOfficialOf === "function" ? _racerOfficialOf(id) : null;
    var list = o && o.data && Array.isArray(o.data.schedule) ? o.data.schedule : [];
    var iso = _racerIsoDay(now);
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].to && list[i].to >= iso) return list[i];
    }
    return null;
  }
  function _racerMd(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || "");
    return m ? parseInt(m[2], 10) + "/" + parseInt(m[3], 10) : "";
  }
  function _racerTomorrowLine(id, now) {
    var es = typeof _tomorrowEntriesOf === "function" ? _tomorrowEntriesOf(id, now) : null;
    if (!es || !es.length) return "";
    var parts = [];
    var bySid = {};
    es.forEach(function(e) {
      if (!bySid[e.sid]) {
        bySid[e.sid] = [];
        parts.push(e.sid);
      }
      bySid[e.sid].push(e.rno + "R");
    });
    return "\u660E\u65E5 " + parts.map(function(sid) {
      return escText(typeof STADIUMS !== "undefined" && STADIUMS[sid] || "\u5834" + sid) + " " + bySid[sid].join("\u30FB");
    }).join("\u3001");
  }
  function _racerNextLine(id, now) {
    var tm = _racerTomorrowLine(id, now);
    var s = _racerNextSeries(id, now);
    if (!s) return tm;
    return (tm ? tm + " / " : "") + "\u6B21\u7BC0 " + escText(_racerMd(s.from)) + "\u301C" + escText(_racerMd(s.to)) + " " + escText(s.stadium || "") + (s.grade && s.grade !== "\u4E00\u822C" ? " " + escText(s.grade) : "");
  }
  function _racerInfo(id, todayIdx, now) {
    id = String(id);
    var P = globalThis._racerProfiles || {};
    var p = P[id] || null;
    var today = (todayIdx || _racerTodayIndex())[id] || [];
    var prog = today.length ? _racerProgramBoat(today[0]) : null;
    var name = prog && prog.racer_name ? prog.racer_name : p && p.name ? p.name : "";
    if (!name) {
      var fav = _favRacers().filter(function(f) {
        return f.id === id;
      })[0];
      name = fav ? fav.name : "";
    }
    var X = globalThis._racerExt;
    var klass = _racerClassOf(id, p, prog, now);
    return {
      id,
      name: _racerDispName(name) || "\u767B\u9332 " + id,
      kana: p && p.kana ? _kanaFull(p.kana) : "",
      cls: klass.cls,
      nextCls: klass.next,
      ext: X && X.racers ? X.racers[id] || null : null,
      branch: prog && prog.racer_branch_name || p && p.branch || "",
      birthplace: prog && prog.racer_birthplace || "",
      age: prog && prog.racer_age || p && p.age || null,
      weight: prog && prog.racer_weight || p && p.weight || null,
      winRate: prog && prog.racer_national_top_1_percent != null ? prog.racer_national_top_1_percent : p ? p.winRate : null,
      p,
      prog,
      today
    };
  }
  var _racerSearchIdx = null;
  var _racerSearchSrc = null;
  var _racerSearchProg = null;
  var _racerSearchExt = null;
  function _racerSearchIndex(now) {
    var P = globalThis._racerProfiles || null;
    var prog = typeof programData !== "undefined" ? programData : null;
    var X = globalThis._racerExt || null;
    if (_racerSearchIdx && _racerSearchSrc === P && _racerSearchProg === prog && _racerSearchExt === X)
      return _racerSearchIdx;
    var today = _racerTodayIndex();
    var out = [];
    var seen = {};
    var id;
    for (id in P || {}) {
      var p = P[id];
      if (!p || !p.name) continue;
      seen[id] = 1;
      out.push({
        id,
        nk: _racerSearchKey(_racerDispName(p.name)),
        kk: _racerSearchKey(p.kana),
        cls: _racerClassOf(id, p, null, now).cls || 9,
        wr: p.winRate || 0,
        today: today[id] ? 1 : 0
      });
    }
    for (id in today) {
      if (seen[id]) continue;
      var e = today[id][0];
      out.push({ id, nk: _racerSearchKey(e.name), kk: "", cls: e.cls || 9, wr: 0, today: 1 });
    }
    _racerSearchIdx = out;
    _racerSearchSrc = P;
    _racerSearchProg = prog;
    _racerSearchExt = X;
    return out;
  }
  function _racerSearch(q, now) {
    var key = _racerSearchKey(q);
    if (!key) return { total: 0, ids: [] };
    var isNum = /^\d+$/.test(key);
    var hits = [];
    _racerSearchIndex(now).forEach(function(r) {
      var rank = -1;
      if (isNum) {
        if (r.id === key) rank = 0;
        else if (r.id.indexOf(key) === 0) rank = 1;
        else if (r.id.indexOf(key) > 0) rank = 2;
      } else {
        var a = r.nk.indexOf(key);
        var b = r.kk.indexOf(key);
        if (a === 0 || b === 0) rank = 1;
        else if (a > 0 || b > 0) rank = 2;
      }
      if (rank >= 0) hits.push({ r, rank });
    });
    hits.sort(function(x, y) {
      return x.rank - y.rank || y.r.today - x.r.today || x.r.cls - y.r.cls || y.r.wr - x.r.wr || Number(x.r.id) - Number(y.r.id);
    });
    return {
      total: hits.length,
      ids: hits.slice(0, RACER_SEARCH_MAX).map(function(h) {
        return h.r.id;
      })
    };
  }
  function _racerTodayLine(entries, now, noStadium) {
    if (!entries || !entries.length) return "";
    var parts = entries.map(function(e) {
      var st = _racerEntryStatus(e, now);
      if (st.kind === "open") return "<b>" + e.rno + "R " + escText(e.hm) + "</b>";
      return e.rno + "R\uFF08" + escText(st.text) + "\uFF09";
    });
    var name = typeof STADIUMS !== "undefined" && STADIUMS[entries[0].sid] || "\u5834" + entries[0].sid;
    return (noStadium ? "" : "\u672C\u65E5 " + escText(name) + " ") + parts.join("\u30FB");
  }
  function _clsChip(cls) {
    return CLS_LABEL[cls] ? '<span class="cls-chip cls-' + cls + '">' + CLS_LABEL[cls] + "</span>" : "";
  }
  function _racerRowHtml(info, favSet, now, opt) {
    opt = opt || {};
    var sub = [info.kana, info.branch, "\u767B\u9332 " + info.id].filter(Boolean).map(escText).join("\u30FB");
    var wr = opt.wr && info.winRate != null ? '<span class="racer-li-wr">\u52DD\u7387 ' + Number(info.winRate).toFixed(2) + "</span>" : "";
    var today = _racerTodayLine(info.today, now, opt.noStadium) || (opt.emptyToday ? escText(opt.emptyToday) : "");
    return '<div class="racer-li" role="button" tabindex="0" data-action="openRacer" data-arg-id="' + escText(info.id) + '" data-arg-from="racer"><img class="racer-li-photo" src="data/photos/' + encodeURIComponent(info.id) + '.jpg" loading="lazy" alt=""><div class="racer-li-main"><div class="racer-li-name">' + escText(info.name) + " " + _clsChip(info.cls) + wr + '</div><div class="racer-li-sub">' + sub + "</div>" + (today ? '<div class="racer-li-today">' + today + "</div>" : "") + (opt.next ? '<div class="racer-li-next" data-racer-next="' + escText(info.id) + '">' + _racerNextLine(info.id, now) + "</div>" : "") + "</div>" + _favBtnHtml(info.id, info.name, false, !!favSet[info.id]) + "</div>";
  }
  function _racerFavTabHtml(now) {
    var favs = _favRacers();
    if (!favs.length) {
      return '<div class="card racer-empty"><b>\u304A\u6C17\u306B\u5165\u308A\u9078\u624B\u306F\u307E\u3060\u767B\u9332\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002</b><br>\u300C\u672C\u65E5\u306E\u51FA\u8D70\u300D\u3084\u300C\u691C\u7D22\u300D\u3067\u9078\u624B\u3092\u63A2\u3057\u3066 \u2606 \u3092\u62BC\u3059\u3068\u767B\u9332\u3067\u304D\u307E\u3059\u3002\u30EC\u30FC\u30B9\u8A73\u7D30\u306E\u51FA\u8D70\u8868\u3067\u9078\u624B\u540D\u3092\u62BC\u3057\u3066\u3082\u9078\u624B\u306E\u30DA\u30FC\u30B8\u3092\u958B\u3051\u307E\u3059\u3002<br>\u767B\u9332\u3057\u305F\u9078\u624B\u306E\u672C\u65E5\u306E\u51FA\u8D70\u306F\u3001TOP \u306E\u5834\u4E00\u89A7\u306E\u4E0B\u306B\u3082\u51FA\u307E\u3059\u3002</div>';
    }
    var idx = _racerTodayIndex();
    var set = _favIdSet();
    var infos = favs.map(function(f) {
      return { info: _racerInfo(f.id, idx, now), ts: f.ts };
    });
    function nextMs(info) {
      var best = null;
      info.today.forEach(function(e) {
        var st = _racerEntryStatus(e, now);
        if (st.kind === "open" && e.closedMs != null && (best == null || e.closedMs < best)) best = e.closedMs;
      });
      return best;
    }
    infos.forEach(function(x) {
      x.racing = x.info.today.length ? 1 : 0;
      x.next = nextMs(x.info);
    });
    infos.sort(function(a, b) {
      if (a.racing !== b.racing) return b.racing - a.racing;
      if (a.next == null !== (b.next == null)) return a.next == null ? 1 : -1;
      if (a.next != null && a.next !== b.next) return a.next - b.next;
      return b.ts - a.ts;
    });
    var html = '<div class="card racer-list">';
    infos.forEach(function(x) {
      html += _racerRowHtml(x.info, set, now, { emptyToday: "\u672C\u65E5\u306E\u51FA\u8D70\u306A\u3057", next: true });
    });
    if (typeof _loadRacerOfficialMany === "function") {
      _loadRacerOfficialMany(
        favs.map(function(f) {
          return f.id;
        }),
        _racerFillNext
      );
    }
    if (typeof _loadTomorrow === "function") {
      _loadTomorrow(function() {
        favs.forEach(function(f) {
          _racerFillNext(f.id);
        });
      }, now);
    }
    return html + "</div>";
  }
  function _racerFillNext(id, now) {
    try {
      var els = document.querySelectorAll('[data-racer-next="' + String(id) + '"]');
      var line = _racerNextLine(id, now);
      for (var i = 0; i < els.length; i++) els[i].innerHTML = line;
    } catch (_) {
    }
  }
  function _racerActiveSids() {
    if (typeof programData === "undefined" || !programData) return [];
    return Object.keys(programData).filter(function(s) {
      return programData[s] && Object.keys(programData[s]).length > 0;
    }).sort(function(a, b) {
      return parseInt(a, 10) - parseInt(b, 10);
    });
  }
  function _racerTodayTabHtml(now) {
    var sids = _racerActiveSids();
    if (!sids.length) return '<div class="card racer-empty">\u672C\u65E5\u306E\u51FA\u8D70\u8868\u304C\u307E\u3060\u5C4A\u3044\u3066\u3044\u307E\u305B\u3093\u3002</div>';
    var cur = String(_racerUi.sid || "");
    if (sids.indexOf(cur) < 0)
      cur = typeof currentStadium !== "undefined" && currentStadium ? String(currentStadium) : "";
    if (sids.indexOf(cur) < 0) cur = sids[0];
    _racerUi.sid = cur;
    var chips = '<div class="racer-sids" role="tablist" aria-label="\u5834\u306E\u9078\u629E">';
    sids.forEach(function(s) {
      var name = typeof STADIUMS !== "undefined" && STADIUMS[parseInt(s, 10)] || "\u5834" + s;
      chips += '<button type="button" class="racer-sid' + (s === cur ? " active" : "") + '" role="tab" aria-selected="' + (s === cur ? "true" : "false") + '" data-action="racerSid" data-arg-sid="' + s + '">' + escText(name) + "</button>";
    });
    chips += "</div>";
    var idx = _racerTodayIndex();
    var set = _favIdSet();
    var infos = [];
    for (var id in idx) {
      if (String(idx[id][0].sid) === cur) infos.push(_racerInfo(id, idx, now));
    }
    infos.sort(function(a, b) {
      return (a.cls || 9) - (b.cls || 9) || (b.winRate || 0) - (a.winRate || 0) || Number(a.id) - Number(b.id);
    });
    var html = chips + '<div class="racer-count">' + infos.length + ' \u4EBA\uFF08\u7D1A \u2192 \u5168\u56FD\u52DD\u7387\u306E\u9806\uFF09</div><div class="card racer-list">';
    infos.forEach(function(info) {
      html += _racerRowHtml(info, set, now, { noStadium: true, wr: true });
    });
    return html + "</div>";
  }
  function _racerSearchResultHtml(now) {
    var q = _racerUi.q;
    if (!_racerSearchKey(q)) {
      return '<div class="card racer-empty">\u540D\u524D\uFF08\u6F22\u5B57\u30FB\u3072\u3089\u304C\u306A\u30FB\u30AB\u30BF\u30AB\u30CA\uFF09\u304B\u767B\u9332\u756A\u53F7\u3067\u63A2\u305B\u307E\u3059\u3002<br>\u4F8B: \u300C\u307F\u306D\u300D\u300C\u5CF0\u300D\u300C4320\u300D</div>';
    }
    if (!globalThis._racerProfiles) {
      _loadRacerProfiles(_racerRerender);
    }
    var res = _racerSearch(q, now);
    if (!res.total) {
      return '<div class="card racer-empty">\u300C' + escText(q) + "\u300D\u306B\u5F53\u3066\u306F\u307E\u308B\u9078\u624B\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093\u3002" + (globalThis._racerProfiles ? "" : "<br>\uFF08\u5168\u9078\u624B\u306E\u540D\u7C3F\u3092\u8AAD\u307F\u8FBC\u307F\u4E2D\u3067\u3059\u3002\u5C11\u3057\u5F85\u3064\u3068\u7D50\u679C\u304C\u5897\u3048\u308B\u3053\u3068\u304C\u3042\u308A\u307E\u3059\uFF09") + "</div>";
    }
    var idx = _racerTodayIndex();
    var set = _favIdSet();
    var html = '<div class="racer-count">' + res.total + " \u4EBA" + (res.total > res.ids.length ? "\uFF08\u4E0A\u4F4D " + res.ids.length + " \u4EBA\u3092\u8868\u793A\u3002\u8A9E\u3092\u8DB3\u3059\u3068\u7D5E\u308C\u307E\u3059\uFF09" : "") + '</div><div class="card racer-list">';
    res.ids.forEach(function(id) {
      html += _racerRowHtml(_racerInfo(id, idx, now), set, now, { wr: true });
    });
    return html + "</div>";
  }
  function _racerView() {
    return typeof document !== "undefined" ? document.getElementById("racerView") : null;
  }
  function _racerTabsHtml() {
    var n = _favRacers().length;
    function tab(key, label) {
      var on = _racerUi.tab === key;
      return '<button type="button" class="racer-tab' + (on ? " active" : "") + '" role="tab" aria-selected="' + (on ? "true" : "false") + '" data-action="racerTab" data-arg-tab="' + key + '">' + label + "</button>";
    }
    return '<div class="racer-tabs" role="tablist" aria-label="\u9078\u624B\u306E\u8868\u793A\u5207\u66FF">' + tab("fav", '\u2605 \u304A\u6C17\u306B\u5165\u308A <span id="racerFavCount">(' + n + ")</span>") + tab("today", "\u672C\u65E5\u306E\u51FA\u8D70") + tab("search", "\u{1F50D} \u691C\u7D22") + "</div>";
  }
  function _racerListHtml(now) {
    if (!_racerUi.tab) _racerUi.tab = _favRacers().length ? "fav" : "today";
    var body;
    if (_racerUi.tab === "today") body = _racerTodayTabHtml(now);
    else if (_racerUi.tab === "search") {
      body = '<input type="search" id="racerSearchInput" class="racer-search" placeholder="\u540D\u524D\u30FB\u304B\u306A\u30FB\u767B\u9332\u756A\u53F7" autocomplete="off" autocapitalize="off" enterkeyhint="search" aria-label="\u9078\u624B\u3092\u691C\u7D22" value="' + escText(_racerUi.q) + '"><div id="racerSearchResult">' + _racerSearchResultHtml(now) + "</div>";
    } else body = _racerFavTabHtml(now);
    return _racerTabsHtml() + '<div id="racerTabBody">' + body + "</div>";
  }
  function _renderRacerPage(next, now, onlyIfChanged) {
    var view = _racerView();
    if (!view) return;
    _racerBind(view);
    if (next && next.id) {
      if (_racerUi.view === "list" && next.from === "racer" && typeof window !== "undefined") {
        _racerUi.scroll = window.scrollY || 0;
      }
      _racerUi.view = "detail";
      _racerUi.id = String(next.id);
      _racerUi.from = next.from || "top";
    } else if (next !== void 0) {
      _racerUi.view = "list";
    }
    var html;
    if (_racerUi.view === "detail") {
      var f = globalThis._racerDetailHtml;
      html = typeof f === "function" ? f(_racerUi.id, _racerUi.from, now) : "";
    } else {
      html = _racerListHtml(now);
    }
    if (!(onlyIfChanged && html === _racerLastHtml)) view.innerHTML = html;
    _racerLastHtml = html;
    if (!globalThis._racerProfiles) _loadRacerProfiles(_racerRerender);
    if (!globalThis._racerExt && typeof _loadRacerExt === "function") _loadRacerExt(_racerRerender);
  }
  function _racerRerender(now) {
    var view = _racerView();
    var page = typeof document !== "undefined" ? document.getElementById("pageRacer") : null;
    if (!view || !page || !page.classList || !page.classList.contains("active")) return;
    if (_racerUi.view === "list" && _racerUi.tab === "search") {
      var box = document.getElementById("racerSearchResult");
      var res = _racerSearchResultHtml(now);
      if (box && box.innerHTML !== res) box.innerHTML = res;
      return;
    }
    _renderRacerPage(void 0, now, true);
  }
  var _racerLastHtml = "";
  var _racerBound = false;
  function _racerBind(view) {
    if (_racerBound || typeof view.addEventListener !== "function") return;
    _racerBound = true;
    view.addEventListener("input", function(e) {
      var t = e.target;
      if (!t || t.id !== "racerSearchInput") return;
      _racerUi.q = t.value || "";
      var box = document.getElementById("racerSearchResult");
      if (box) box.innerHTML = _racerSearchResultHtml();
    });
    view.addEventListener(
      "error",
      function(e) {
        var t = e.target;
        if (t && t.tagName === "IMG" && t.dataset) t.dataset.broken = "1";
      },
      true
    );
  }
  function _racerBack() {
    var from = _racerUi.from;
    if (!from || from === "racer") {
      _renderRacerPage(null);
      try {
        window.scrollTo(0, _racerUi.scroll || 0);
      } catch (_) {
      }
      return void 0;
    }
    _racerUi.view = "list";
    if (typeof showPage === "function") showPage(from);
    return void 0;
  }
  function _racerBackLabel(from) {
    var sName = typeof currentStadium !== "undefined" && currentStadium && typeof STADIUMS !== "undefined" ? STADIUMS[parseInt(currentStadium, 10)] || "" : "";
    if (from === "detail" && sName && typeof currentRace !== "undefined" && currentRace)
      return "\u2190 " + sName + " " + currentRace + "R \u306B\u623B\u308B";
    if (from === "races" && sName) return "\u2190 " + sName + " \u306E\u30EC\u30FC\u30B9\u4E00\u89A7\u306B\u623B\u308B";
    if (from === "top") return "\u2190 TOP \u306B\u623B\u308B";
    if (from === "racer") return "\u2190 \u9078\u624B\u4E00\u89A7\u306B\u623B\u308B";
    return "\u2190 \u623B\u308B";
  }
  if (typeof ACTION_HANDLERS === "object" && ACTION_HANDLERS) {
    ACTION_HANDLERS.racerTab = function(el) {
      _racerUi.tab = el.dataset.argTab || "fav";
      _renderRacerPage(null);
      if (_racerUi.tab === "search") {
        try {
          var inp = document.getElementById("racerSearchInput");
          if (inp && typeof inp.focus === "function") inp.focus();
        } catch (_) {
        }
      }
    };
    ACTION_HANDLERS.racerSid = function(el) {
      _racerUi.sid = String(el.dataset.argSid || "");
      _renderRacerPage(null);
    };
    ACTION_HANDLERS.racerBack = function() {
      _racerBack();
    };
  }
  if (typeof setInterval === "function" && typeof document !== "undefined") {
    setInterval(function() {
      try {
        if (!document.hidden) _racerRerender();
      } catch (_) {
      }
    }, 3e4);
  }
  globalThis._onFavRacerChanged = function() {
    try {
      var c = document.getElementById("racerFavCount");
      if (c) c.textContent = "(" + _favRacers().length + ")";
    } catch (_) {
    }
  };
  globalThis._renderRacerPage = _renderRacerPage;
  globalThis._racerRerender = _racerRerender;
  globalThis._racerInfo = _racerInfo;
  globalThis._racerSearch = _racerSearch;
  globalThis._racerSearchKey = _racerSearchKey;
  globalThis._racerRowHtml = _racerRowHtml;
  globalThis._racerTodayLine = _racerTodayLine;
  globalThis._racerBackLabel = _racerBackLabel;
  globalThis._racerProgramBoat = _racerProgramBoat;
  globalThis._racerClsChip = _clsChip;
  globalThis._racerUi = _racerUi;
  globalThis._racerClassOf = _racerClassOf;
  globalThis._racerNextSeries = _racerNextSeries;
  globalThis._racerNextLine = _racerNextLine;
  globalThis._racerMd = _racerMd;
  globalThis._racerIsoDay = _racerIsoDay;
  globalThis._racerFillNext = _racerFillNext;
  globalThis._racerTomorrowLine = _racerTomorrowLine;
})();

/* BUILD:REPORTING_RACER_PAGE:END */

/* BUILD:REPORTING_RACER_DETAIL:START */
"use strict";
(() => {
  // ../src/reporting/racer_detail.js
  var RACER_OFFICIAL_URL = "https://www.boatrace.jp/owpc/pc/data/racersearch/profile?toban=";
  var RACER_DAY_LABELS = ["\u521D\u65E5", "2\u65E5\u76EE", "3\u65E5\u76EE", "4\u65E5\u76EE", "5\u65E5\u76EE", "6\u65E5\u76EE", "7\u65E5\u76EE"];
  var RACER_AGG_MIN = 3;
  var RACER_AGG_FILL_DAYS = 3;
  var RACER_RECENT_MAX = 20;
  var RACER_CLS = { 1: "A1", 2: "A2", 3: "B1", 4: "B2" };
  function _rNum(v, digits) {
    var n = Number(v);
    return v != null && v !== "" && Number.isFinite(n) ? n.toFixed(digits) : "-";
  }
  function _rPct(a, b) {
    return b > 0 ? Math.round(a / b * 100) + "%" : "-";
  }
  function _rInt(v) {
    var n = Number(v);
    return v != null && v !== "" && Number.isFinite(n) ? String(Math.round(n)) : "-";
  }
  function _rPick(table, key) {
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : "";
  }
  function _rTile(value, label) {
    return "<div><b>" + value + "</b><span>" + label + "</span></div>";
  }
  function _rAge(birth, now) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birth || "");
    if (!m) return null;
    var today = _racerIsoDay(now);
    var age = parseInt(today.slice(0, 4), 10) - parseInt(m[1], 10) - (today.slice(5) < m[2] + "-" + m[3] ? 1 : 0);
    return age >= 15 && age <= 90 ? age : null;
  }
  function _racerProfileCard(info, now) {
    var x = info.ext || {};
    var meta = [];
    var born = _rYmd(x.b);
    var age = info.prog && info.prog.racer_age || _rAge(x.b, now) || info.age;
    if (age) meta.push(escText(age) + "\u6B73" + (born ? "\uFF08" + escText(born) + " \u751F\uFF09" : ""));
    else if (born) meta.push(escText(born) + " \u751F");
    if (x.h) meta.push(escText(x.h) + "cm");
    if (info.weight) meta.push(escText(Number(info.weight) % 1 ? Number(info.weight).toFixed(1) : info.weight) + "kg");
    if (x.bl) meta.push(escText(x.bl) + "\u578B");
    if (info.birthplace || x.bp) meta.push(escText(info.birthplace || x.bp) + "\u51FA\u8EAB");
    var fl = "";
    if (info.prog) {
      var f = info.prog.racer_flying_count || 0;
      var l = info.prog.racer_late_count || 0;
      fl = "<br>" + (f > 0 ? '<span class="c-danger fw-700">F' + f + "</span>" : "F0") + " / L" + l + "\uFF08\u4ECA\u671F\uFF09";
    }
    var chips = _racerClsChip(info.cls) + (info.nextCls ? '<span class="chip chip-next">\u6765\u671F ' + _rPick(RACER_CLS, info.nextCls) + "</span>" : "") + '<span class="chip">\u767B\u9332 ' + escText(info.id) + "</span>" + (info.branch ? '<span class="chip">' + escText(info.branch) + "\u652F\u90E8</span>" : "") + (x.ki ? '<span class="chip">' + escText(x.ki) + "\u671F</span>" : "");
    var unknown = !info.p && !info.prog;
    return '<div class="card"><div class="pf"><img class="pf-photo" src="data/photos/' + encodeURIComponent(info.id) + '.jpg" alt=""><div class="pf-main"><div class="pf-head"><div><div class="pf-name">' + escText(info.name) + "</div>" + (info.kana ? '<div class="pf-kana">' + escText(info.kana) + "</div>" : "") + "</div>" + _favBtnHtml(info.id, info.name, true) + '</div><div class="pf-chips">' + chips + '</div><div class="pf-meta">' + meta.join(" / ") + fl + "</div></div></div>" + (unknown ? '<div class="racer-note">\u3053\u306E\u9078\u624B\u306E\u6210\u7E3E\u306F\u307E\u3060\u624B\u5143\u306B\u3042\u308A\u307E\u305B\u3093\uFF08\u540D\u7C3F\u306E\u66F4\u65B0\u524D\u3001\u307E\u305F\u306F\u51FA\u8D70\u4E88\u5B9A\u306E\u7121\u3044\u9078\u624B\u3067\u3059\uFF09\u3002</div>' : "") + "</div>";
  }
  function _racerSeriesHtml(info) {
    var e = info.today[0];
    if (!e || typeof _seriesSlotsFor !== "function" || typeof renderSeriesCell !== "function") return "";
    var rd = typeof getRaceDataForRace === "function" ? getRaceDataForRace(e.sid, e.rno) : null;
    var slots = _seriesSlotsFor(String(e.sid), rd, e.boat, Number(info.id)) || [];
    var last = 0;
    for (var i = 0; i < slots.length; i++) if (slots[i] != null) last = i + 1;
    if (!last) return "";
    var days = Math.ceil(last / 2);
    var head = "";
    var cells = "";
    for (var d = 0; d < days; d++) {
      head += '<th colspan="2">' + (RACER_DAY_LABELS[d] || d + 1 + "\u65E5\u76EE") + "</th>";
      cells += renderSeriesCell(slots[d * 2]) + renderSeriesCell(slots[d * 2 + 1]);
    }
    return '<div class="sec-sub">\u4ECA\u7BC0\u6210\u7E3E <span class="sec-src">\u4E0A: \u7740\u9806 / \u4E0B: \u9032\u5165\u30B3\u30FC\u30B9\u3068 ST\u3001\u8272\u306F\u67A0</span></div><div class="detail-table-wrap"><table class="racer-series"><tr>' + head + "</tr><tr>" + cells + "</tr></table></div>";
  }
  function _racerTodayCard(info, now) {
    if (!info.today.length) {
      return '<div class="card"><div class="sec-title">\u672C\u65E5\u306E\u51FA\u8D70</div><div class="racer-note">\u672C\u65E5\u306E\u51FA\u8D70\u306F\u3042\u308A\u307E\u305B\u3093\u3002</div></div>';
    }
    var e0 = info.today[0];
    var st = typeof programData !== "undefined" && programData ? programData[e0.sid] : null;
    var race0 = st ? st[e0.rno] : null;
    var sName = typeof STADIUMS !== "undefined" && STADIUMS[e0.sid] || "\u5834" + e0.sid;
    var grade = race0 && typeof GRADE_CLASS !== "undefined" ? GRADE_CLASS[race0.race_grade_number || 5] : null;
    var day = "";
    if (st && typeof _stadiumDayInfo === "function") {
      var rns = Object.keys(st).sort(function(a, b) {
        return parseInt(a, 10) - parseInt(b, 10);
      });
      day = _stadiumDayInfo(e0.sid, "", rns).text || "";
    }
    var src = [sName, grade && grade.name !== "\u4E00\u822C" ? grade.name : "", race0 ? race0.race_title || "" : "", day].filter(Boolean).map(escText).join(" ");
    var rows = "";
    info.today.forEach(function(e) {
      var s = _racerEntryStatus(e, now);
      var ai = "";
      if (s.kind === "open" && typeof _racerAiMark === "function") {
        var mk = _racerAiMark(e.sid, e.rno, e.boat);
        if (mk && mk.mark)
          ai = ' <span class="fav-note">AI ' + escText(mk.mark) + (typeof mk.prob === "number" ? " " + Math.round(mk.prob * 100) + "%" : "") + "</span>";
      }
      var cls = "fav-st";
      if (s.kind === "done" && s.place && s.place <= 3) cls += " res-" + s.place;
      else if (s.kind === "open" && s.mins != null && s.mins <= 5) cls += " soon-urgent";
      else if (s.kind === "cancel" || s.kind === "absent") cls += " c-danger";
      rows += '<div class="fav-row' + (s.kind === "open" ? "" : " done") + '" role="button" tabindex="0" data-action="openRace" data-arg-sid="' + e.sid + '" data-arg-rn="' + e.rno + '"><span class="fav-time">' + escText(e.hm) + "</span><span><b>" + e.rno + 'R</b></span><span class="fav-who">' + (typeof boatBadge === "function" ? boatBadge(e.boat) : e.boat) + " " + e.boat + "\u53F7\u8247" + ai + '</span><span class="' + cls + '">' + escText(s.text || "\u767A\u58F2\u4E2D") + "</span></div>";
    });
    return '<div class="card"><div class="sec-title">\u672C\u65E5\u306E\u51FA\u8D70 <span class="sec-src">' + src + "</span></div>" + rows + _racerSeriesHtml(info) + "</div>";
  }
  function _racerTomorrowCard(info, now) {
    if (typeof _tomorrowEntriesOf !== "function") return "";
    if (typeof _loadTomorrow === "function") {
      _loadTomorrow(function() {
        _racerRerender();
      }, now);
    }
    var es = _tomorrowEntriesOf(info.id, now);
    if (!es || !es.length) return "";
    var tinfo = typeof _tomorrowInfo === "function" ? _tomorrowInfo(now) : null;
    var e0 = es[0];
    var src = [
      typeof _favMdw === "function" && tinfo ? _favMdw(tinfo.date) : "",
      typeof STADIUMS !== "undefined" && STADIUMS[e0.sid] || "\u5834" + e0.sid,
      e0.label
    ].filter(Boolean).map(escText).join(" ");
    var rows = "";
    es.forEach(function(e) {
      rows += '<div class="fav-row tm-row"><span class="fav-time">' + escText(e.hm) + "</span><span><b>" + e.rno + 'R</b></span><span class="fav-who">' + (typeof boatBadge === "function" ? boatBadge(e.boat) : e.boat) + " " + e.boat + '\u53F7\u8247</span><span class="fav-st"></span></div>';
    });
    return '<div class="card"><div class="sec-title">\u660E\u65E5\u306E\u51FA\u8D70 <span class="sec-src">' + src + "</span></div>" + rows + '<div class="racer-note">\u7DE0\u5207\u4E88\u5B9A\u6642\u523B\u3002\u756A\u7D44\u306E\u5909\u66F4\u3067\u5909\u308F\u308B\u3053\u3068\u304C\u3042\u308A\u307E\u3059\u3002</div></div>';
  }
  function _racerFanLine(p, x) {
    if (!p || p.winRate == null) return "";
    var X = globalThis._racerExt;
    var t = X && X.term ? X.term : null;
    var label = t && t.from && t.to ? _rYmd(t.from) + "\u301C" + _rYmd(t.to).replace(/^\d{4}\//, "") : "\u30D5\u30A1\u30F3\u624B\u5E33";
    var out = "\u671F\u5225\u6210\u7E3E\uFF08" + escText(label) + "\uFF09: \u52DD\u7387 " + _rNum(p.winRate, 2) + " \uFF0F 2\u9023\u5BFE\u7387 " + _rNum(p.top2Rate, 1) + "% \uFF0F \u5E73\u5747ST " + _rNum(p.avgST, 2) + " \uFF0F " + (p.totalRaces || 0) + " \u8D70";
    if (!x) return out;
    if (Array.isArray(x.w) && Array.isArray(x.y)) {
      out += "<br>1\u7740 " + _rInt(x.w[0]) + " \u56DE\u30FB2\u7740 " + _rInt(x.w[1]) + " \u56DE \uFF0F \u512A\u51FA " + _rInt(x.y[0]) + " \u56DE\u30FB\u512A\u52DD " + _rInt(x.y[1]) + " \u56DE";
    }
    if (Array.isArray(x.ab)) {
      out += " \uFF0F \u80FD\u529B\u6307\u6570 " + _rNum(x.ab[0], 2) + (x.ab[1] ? "\uFF08\u524D\u671F " + _rNum(x.ab[1], 2) + "\uFF09" : "");
    }
    if (Array.isArray(x.fl) && (x.fl[0] > 0 || x.fl[1] > 0)) {
      out += "<br>" + (x.fl[0] > 0 ? '<span class="c-danger">F ' + _rInt(x.fl[0]) + " \u56DE</span>" : "F 0 \u56DE") + " \uFF0F L " + _rInt(x.fl[1]) + " \u56DE\uFF08\u3053\u306E\u671F\u9593\uFF09";
    }
    if (Array.isArray(x.pc) && p.classNum) {
      var hist = [x.pc[2], x.pc[1], x.pc[0], p.classNum].map(function(c) {
        return _rPick(RACER_CLS, c);
      }).filter(Boolean);
      if (hist.length > 1) {
        out += "<br>\u7D1A\u306E\u63A8\u79FB: " + hist.join(" \u2192 ") + (t && t.year ? "\uFF08" + _rInt(t.year) + "\u5E74" + (t.half === 2 ? "\u5F8C\u671F" : "\u524D\u671F") + "\uFF09" : "");
      }
    }
    return out;
  }
  function _racerStatsCard(info) {
    var b = info.prog;
    var p = info.p;
    if (b) {
      var tiles = _rTile(_rNum(b.racer_national_top_1_percent, 2), "\u5168\u56FD\u52DD\u7387") + _rTile(_rNum(b.racer_national_top_2_percent, 1) + "%", "2\u9023\u5BFE\u7387") + _rTile(_rNum(b.racer_national_top_3_percent, 1) + "%", "3\u9023\u5BFE\u7387") + _rTile(_rNum(b.racer_average_start_timing, 2), "\u5E73\u5747ST") + _rTile(_rNum(b.racer_local_top_1_percent, 2), "\u5F53\u5730\u52DD\u7387") + _rTile(_rNum(b.racer_local_top_2_percent, 1) + "%", "\u5F53\u57302\u9023\u5BFE") + _rTile(escText(b.racer_assigned_motor_number || "-"), "\u30E2\u30FC\u30BF\u30FC") + _rTile(_rNum(b.racer_assigned_motor_top_2_percent, 1) + "%", "\u30E2\u30FC\u30BF\u30FC2\u9023");
      var fan = _racerFanLine(p, info.ext);
      return '<div class="card"><div class="sec-title">\u6210\u7E3E <span class="sec-src">\u672C\u65E5\u306E\u51FA\u8D70\u8868\u3088\u308A</span></div><div class="kv">' + tiles + "</div>" + (fan ? '<div class="racer-note">' + fan + "</div>" : "") + "</div>";
    }
    if (p && p.winRate != null) {
      var fan2 = info.ext ? _racerFanLine(p, info.ext) : "";
      return '<div class="card"><div class="sec-title">\u6210\u7E3E <span class="sec-src">\u671F\u5225\u6210\u7E3E\uFF08\u30D5\u30A1\u30F3\u624B\u5E33\uFF09</span></div><div class="kv">' + _rTile(_rNum(p.winRate, 2), "\u52DD\u7387") + _rTile(_rNum(p.top2Rate, 1) + "%", "2\u9023\u5BFE\u7387") + _rTile(_rNum(p.avgST, 2), "\u5E73\u5747ST") + _rTile(escText(p.totalRaces || 0), "\u51FA\u8D70\u6570") + "</div>" + (fan2 ? '<div class="racer-note">' + fan2 + "</div>" : "") + "</div>";
    }
    return "";
  }
  function _racerCourseCard(info) {
    var cs = info.p && info.p.courseStats;
    if (!cs) return "";
    var total = 0;
    var rows = "";
    for (var c = 1; c <= 6; c++) {
      var s = cs[String(c)] || {};
      var n = s.entries || 0;
      total += n;
      var pl = Array.isArray(s.places) ? s.places : [];
      var win = s.wins != null ? s.wins : pl[0] || 0;
      var top3 = (pl[0] || 0) + (pl[1] || 0) + (pl[2] || 0);
      var wr = n > 0 ? Math.round(win / n * 100) : 0;
      rows += "<tr><td>" + (typeof boatBadge === "function" ? boatBadge(c) : c) + "</td><td>" + n + "</td><td>" + (n > 0 ? "<b>" + wr + '%</b><div class="bar"><i style="width:' + Math.min(100, wr) + '%"></i></div>' : "-") + "</td><td>" + (n > 0 ? _rNum(s.top2Rate, 1) + "%" : "-") + "</td><td>" + (n > 0 && pl.length ? _rPct(top3, n) : "-") + "</td><td>" + (n > 0 ? _rNum(s.avgST, 2) : "-") + "</td><td>" + (n > 0 ? _rNum(s.avgSTRank, 1) : "-") + "</td></tr>";
    }
    if (!total) return "";
    return '<div class="card"><div class="sec-title">\u30B3\u30FC\u30B9\u5225\u6210\u7E3E <span class="sec-src">\u671F\u5225\u6210\u7E3E\uFF08\u30D5\u30A1\u30F3\u624B\u5E33\uFF09' + total + ' \u8D70</span></div><table class="ct"><tr><th>\u30B3\u30FC\u30B9</th><th>\u51FA\u8D70</th><th>1\u7740\u7387</th><th>2\u9023\u5BFE</th><th>3\u9023\u5BFE</th><th>\u5E73\u5747ST</th><th>ST\u9806</th></tr>' + rows + "</table></div>";
  }
  function _racerRecentCard(info) {
    var rr = info.p && Array.isArray(info.p.recentResults) ? info.p.recentResults.slice(-RACER_RECENT_MAX) : [];
    if (!rr.length) return "";
    var chips = "";
    for (var i = rr.length - 1; i >= 0; i--) {
      var v = rr[i];
      var ok = v >= 1 && v <= 6;
      chips += '<span class="pl' + (ok && v <= 3 ? " pl-" + v : "") + '">' + (ok ? v : "-") + "</span>";
    }
    return '<div class="card"><div class="sec-title">\u76F4\u8FD1 ' + rr.length + ' \u8D70\u306E\u7740\u9806 <span class="sec-src">\u5DE6\u304C\u65B0\u3057\u3044</span></div><div class="pl-wrap">' + chips + "</div></div>";
  }
  var RACER_LOG_HEAD = 15;
  function _rLogN(v, lo, hi) {
    return typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
  }
  function _rLogValid(e) {
    return Array.isArray(e) && e.length >= 10 && _rLogN(e[0], 20000101, 29991231) && _rLogN(e[1], 1, 24) && _rLogN(e[2], 1, 12) && _rLogN(e[3], 1, 6) && _rLogN(e[6], 0, 6) && (e[4] === null || _rLogN(e[4], 1, 6)) && (e[5] === null || _rLogN(e[5], -99, 999));
  }
  function _rLogSt(e) {
    if (e[8] === "L") return "L";
    if (e[5] === null) return "-";
    var a = Math.abs(e[5]);
    var frac = a % 100;
    return (e[5] < 0 ? "F" : "") + (a >= 100 ? Math.floor(a / 100) : "") + "." + (frac < 10 ? "0" : "") + frac;
  }
  function _rLogRow(e) {
    var g = _rLogN(e[9], 1, 5) && typeof GRADE_CLASS !== "undefined" && GRADE_CLASS ? GRADE_CLASS[e[9]] : null;
    var chip = g && g.name !== "\u4E00\u822C" ? _rGradeChip(g.name) : "";
    var place = e[6];
    var out = typeof e[8] === "string" && e[8] && e[8] !== "?" ? e[8].slice(0, 2) : "\u2014";
    var tech = place === 1 && _rLogN(e[7], 1, 6) && typeof TECHNIQUE !== "undefined" && TECHNIQUE ? TECHNIQUE[e[7]] || "" : "";
    return "<tr><td>" + Math.floor(e[0] / 100) % 100 + "/" + e[0] % 100 + '</td><td class="lg-v">' + escText(typeof STADIUMS !== "undefined" && STADIUMS[e[1]] || "\u5834" + e[1]) + " " + e[2] + "R" + (chip ? " " + chip : "") + "</td><td>" + (typeof boatBadge === "function" ? boatBadge(e[3]) : e[3]) + "</td><td>" + (e[4] === null ? "-" : e[4]) + "</td><td>" + _rLogSt(e) + '</td><td><span class="pl' + (place >= 1 && place <= 3 ? " pl-" + place : "") + '">' + (place ? place : escText(out)) + "</span></td><td>" + escText(tech) + "</td></tr>";
  }
  function _rLogSummary(rows) {
    var w = [0, 0, 0];
    var sum = 0;
    var n = 0;
    var f = 0;
    rows.forEach(function(e) {
      if (e[6] >= 1 && e[6] <= 3) w[e[6] - 1]++;
      if (e[8] === "F" || e[5] !== null && e[5] < 0) f++;
      else if (e[5] !== null) {
        sum += e[5];
        n++;
      }
    });
    var avg = n ? Math.round(sum / n) : 0;
    return "1 \u7740 " + w[0] + " \u56DE\u30FB2 \u7740 " + w[1] + " \u56DE\u30FB3 \u7740 " + w[2] + " \u56DE" + (n ? " / \u5E73\u5747 ST ." + (avg < 10 ? "0" : "") + avg + "\uFF08" + n + " \u8D70\uFF09" : "") + (f ? " / F " + f + " \u56DE" : "");
  }
  var RACER_LOG_TH = "<tr><th>\u65E5\u4ED8</th><th>\u5834\u30FBR</th><th>\u67A0</th><th>\u9032\u5165</th><th>ST</th><th>\u7740</th><th>\u6C7A\u307E\u308A\u624B</th></tr>";
  function _racerLogCard(info) {
    if (typeof _loadRacerLog !== "function" || typeof _racerLogOf !== "function") return "";
    _loadRacerLog(info.id, function() {
      _racerRerender();
    });
    var log = _racerLogOf(info.id);
    var rows = log && Array.isArray(log.rows) ? log.rows.filter(_rLogValid) : [];
    if (!rows.length) return "";
    var head = rows.slice(0, RACER_LOG_HEAD).map(_rLogRow).join("");
    var rest = rows.slice(RACER_LOG_HEAD);
    var partial = rows.some(function(e) {
      return e[5] === null && e[4] === null && e[6] > 0;
    });
    return '<div class="card"><div class="sec-title">\u51FA\u8D70\u30ED\u30B0 <span class="sec-src">\u524D\u65E5\u307E\u3067\u306E ' + rows.length + ' \u8D70</span></div><div class="racer-note lg-sum">' + _rLogSummary(rows) + '</div><div class="lg-wrap"><table class="ct lg">' + RACER_LOG_TH + head + "</table></div>" + (rest.length ? '<details class="lg-more"><summary>\u3055\u3089\u306B ' + rest.length + ' \u8D70\u3092\u8868\u793A</summary><div class="lg-wrap"><table class="ct lg">' + RACER_LOG_TH + rest.map(_rLogRow).join("") + "</table></div></details>" : "") + '<div class="racer-note">\u7740\u306E\u300C\u2014\u300D\u3084\u6587\u5B57\uFF08F\u30FB\u8EE2\u30FB\u5931 \u306A\u3069\uFF09\u306F\u7740\u9806\u306A\u3057\u3002' + (partial ? "\u9032\u5165\u30FBST\u30FB\u6C7A\u307E\u308A\u624B\u306F 2026/11/20 \u4EE5\u964D\u306E\u30EC\u30FC\u30B9\u304B\u3089\u8A18\u9332\u3057\u3066\u3044\u307E\u3059\u3002" : "") + "</div></div>";
  }
  function _racerAggPeriod(w) {
    var ymd = /^(\d{4})(\d{2})(\d{2})$/;
    var f = w && ymd.exec(String(w.from || ""));
    var t = w && ymd.exec(String(w.to || ""));
    if (!f || !t) return null;
    var md = function(m, withYear) {
      return (withYear ? +m[1] + "/" : "") + +m[2] + "/" + +m[3];
    };
    var cross = f[1] !== t[1];
    var out = { text: md(f, cross) + "\u301C" + md(t, cross), fromMd: md(f, cross), filling: false };
    var ws = w.racers && /^(\d{4})(\d{2})$/.exec(String(w.racers[0] || ""));
    if (ws) {
      var lag = (Date.UTC(+f[1], +f[2] - 1, +f[3]) - Date.UTC(+ws[1], +ws[2] - 1, 1)) / 864e5;
      out.filling = lag >= RACER_AGG_FILL_DAYS;
    }
    return out;
  }
  function _racerAggCard(info) {
    var V = globalThis._racerStatsView;
    if (!V) {
      if (typeof _loadRacerStatsView === "function") _loadRacerStatsView(_racerRerender);
      return "";
    }
    var rs = V.racers ? V.racers[info.id] : null;
    if (!rs || !rs.c) return "";
    var total = 0;
    var rows = "";
    for (var c = 1; c <= 6; c++) {
      var a = rs.c[String(c)];
      if (!a || !a[0]) continue;
      total += a[0];
      var kw = rs.kw && rs.kw[String(c)] || {};
      var tech = Object.keys(kw).sort(function(x, y) {
        return kw[y] - kw[x];
      }).slice(0, 2).map(function(k) {
        return escText(typeof TECHNIQUE !== "undefined" && TECHNIQUE[k] || "\u4ED6") + " " + kw[k];
      }).join("\u30FB");
      rows += "<tr><td>" + (typeof boatBadge === "function" ? boatBadge(c) : c) + "</td><td>" + a[0] + "</td><td>" + a[1] + "</td><td>" + a[2] + "</td><td>" + a[3] + '</td><td class="ta-l">' + (tech || "-") + "</td></tr>";
    }
    if (total < RACER_AGG_MIN) return "";
    var st = rs.st;
    var sz = rs.sz;
    var line = "";
    if (st && st[0] != null) {
      line = "\u672C\u756A\u306E\u5E73\u5747ST " + _rNum(st[0], 2) + "\uFF08" + (st[1] || 0) + " \u8D70\uFF09";
      if (st[2] > 0) line += ' \uFF0F <span class="c-danger">F ' + st[2] + " \u56DE</span>";
      if (st[3] > 0) line += " \uFF0F L " + st[3] + " \u56DE";
      if (sz && sz[2] >= 3) line += " \uFF0F \u5C55\u793A\u3068\u306E\u5DEE " + (sz[0] >= 0 ? "+" : "") + _rNum(sz[0], 2);
    }
    var months = V.window && V.window.racer_months || 12;
    var period = _racerAggPeriod(V.window);
    return '<div class="card"><div class="sec-title">\u76F4\u8FD1 ' + escText(months) + ' \u304B\u6708\u306E\u6210\u7E3E <span class="sec-src">\u78BA\u5B9A\u7D50\u679C' + (period ? " " + escText(period.text) : "") + "\u30FB" + total + ' \u8D70</span></div><table class="ct"><tr><th>\u30B3\u30FC\u30B9</th><th>\u51FA\u8D70</th><th>1\u7740</th><th>2\u9023\u5BFE</th><th>3\u9023\u5BFE</th><th class="ta-l">\u52DD\u3061\u6C7A\u307E\u308A\u624B</th></tr>' + rows + "</table>" + (line ? '<div class="racer-note">' + line + "</div>" : "") + (period && period.filling ? '<div class="racer-note">\u96C6\u8A08\u306E\u9014\u4E2D\u3067\u3059\uFF08' + escText(period.fromMd) + " \u3088\u308A\u524D\u306E\u65E5\u3092\u30011 \u65E5\u306B\u6570\u56DE\u306E\u53D6\u5F97\u3067\u53E4\u3044\u65E5\u3078\u9806\u306B\u8DB3\u3057\u3066\u3044\u307E\u3059\uFF09\u3002</div>" : "") + "</div>";
  }
  var RACER_TIME_LABEL = { morning: "\u30E2\u30FC\u30CB\u30F3\u30B0", summer: "\u30B5\u30DE\u30FC\u30BF\u30A4\u30E0", nighter: "\u30CA\u30A4\u30BF\u30FC", midnight: "\u30DF\u30C3\u30C9\u30CA\u30A4\u30C8" };
  var RACER_WD = ["\u65E5", "\u6708", "\u706B", "\u6C34", "\u6728", "\u91D1", "\u571F"];
  function _rMdw(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || "");
    if (!m) return "";
    var wd = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
    return parseInt(m[2], 10) + "/" + parseInt(m[3], 10) + "(" + RACER_WD[wd] + ")";
  }
  function _rYmd(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || "");
    return m ? m[1] + "/" + parseInt(m[2], 10) + "/" + parseInt(m[3], 10) : "";
  }
  var RACER_GRADE_CLASS = { SG: "gr-sg", PG1: "gr-pg1", G1: "gr-g1", G2: "gr-g2", G3: "gr-g3" };
  function _rGradeChip(grade) {
    var cls = _rPick(RACER_GRADE_CLASS, grade);
    return cls ? '<span class="gr ' + cls + '">' + escText(grade) + "</span>" : "";
  }
  function _rSeriesHead(s) {
    var series = s.series && String(s.title || "").indexOf(s.series) < 0 ? s.series : "";
    var tags = [series, _rPick(RACER_TIME_LABEL, s.time)].filter(Boolean).map(escText).join("\u30FB");
    return '<span class="sr-date">' + escText(_rMdw(s.from)) + (s.to && s.to !== s.from ? "\u301C<br>" + escText(_rMdw(s.to)) : "") + '</span><b class="sr-place">' + escText(s.stadium || "") + '</b><span class="sr-title">' + _rGradeChip(s.grade) + escText(s.title || "") + (tags ? ' <span class="fav-note">' + tags + "</span>" : "");
  }
  function _racerOfficialFor(info) {
    if (typeof _loadRacerOfficial !== "function" || typeof _racerOfficialOf !== "function") return null;
    _loadRacerOfficial(info.id, function() {
      _racerRerender();
    });
    var o = _racerOfficialOf(info.id);
    if (!o && typeof _racerOfficialPaused === "function" && _racerOfficialPaused()) {
      return { data: null, loading: false, failed: true };
    }
    return o;
  }
  function _racerOfficialNote(o) {
    if (o && o.data && o.data.found === false) return "\u516C\u5F0F\u30B5\u30A4\u30C8\u306B\u3053\u306E\u767B\u9332\u756A\u53F7\u306E\u9078\u624B\u30DA\u30FC\u30B8\u304C\u3042\u308A\u307E\u305B\u3093\uFF08\u5F15\u9000\u306A\u3069\uFF09\u3002";
    if (!o || !o.data && o.loading) return "\u516C\u5F0F\u30B5\u30A4\u30C8\u304B\u3089\u53D6\u5F97\u4E2D\u2026";
    if (!o.data)
      return "\u53D6\u5F97\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\uFF08\u901A\u4FE1\u72B6\u6CC1\u304B\u3001\u516C\u5F0F\u30B5\u30A4\u30C8\u5074\u306E\u90FD\u5408\u3067\u3059\uFF09\u3002\u4E0B\u306E\u30EA\u30F3\u30AF\u304B\u3089\u516C\u5F0F\u30B5\u30A4\u30C8\u3067\u78BA\u8A8D\u3067\u304D\u307E\u3059\u3002";
    return "";
  }
  function _racerScheduleCard(info, o, now) {
    if (o === null) return "";
    var note = _racerOfficialNote(o);
    var rows = "";
    if (!note) {
      var iso = _racerIsoDay(now);
      (Array.isArray(o.data.schedule) ? o.data.schedule : []).forEach(function(s) {
        if (!s || s.to && s.to < iso) return;
        rows += '<div class="sr-row">' + _rSeriesHead(s) + (s.extra ? ' <span class="fav-note">' + escText(s.extra) + "</span>" : "") + "</span></div>";
      });
      if (!rows) note = "\u767A\u8868\u3055\u308C\u3066\u3044\u308B\u51FA\u5834\u4E88\u5B9A\u306F\u3042\u308A\u307E\u305B\u3093\u3002";
    }
    return '<div class="card"><div class="sec-title">\u4ECA\u5F8C\u306E\u51FA\u5834\u4E88\u5B9A <span class="sec-src">\u516C\u5F0F\u30B5\u30A4\u30C8\uFF08\u3042\u3063\u305B\u3093\uFF09</span></div>' + (note ? '<div class="racer-note">' + note + "</div>" : rows) + "</div>";
  }
  function _racerBack3Card(info, o) {
    if (o === null || !o || !o.data || o.data.found === false) return "";
    var d = o.data;
    var rows = "";
    (Array.isArray(d.back3) ? d.back3 : []).forEach(function(s) {
      if (!s) return;
      var res = escText(s.results || "").replace(/\[1\]/g, '<b class="res-1">[1]</b>');
      var won = /\[1\]\s*$/.test(s.results || "");
      rows += '<div class="sr-row">' + _rSeriesHead(s) + '</span><span class="sr-res">' + (res || "-") + (won ? ' <span class="sr-won">\u512A\u52DD</span>' : "") + "</span></div>";
    });
    var wins = (Array.isArray(d.wins) ? d.wins : []).filter(Boolean).map(function(w) {
      return escText(_rYmd(w.from)) + " " + escText(w.stadium || "") + " " + _rGradeChip(w.grade) + escText(w.title || "");
    }).join("<br>");
    if (!rows && !wins) {
      return d.back3_ok === false ? '<div class="card"><div class="sec-title">\u904E\u53BB 3 \u7BC0</div><div class="racer-note">\u904E\u53BB 3 \u7BC0\u306F\u53D6\u5F97\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002</div></div>' : "";
    }
    return '<div class="card"><div class="sec-title">\u904E\u53BB 3 \u7BC0 <span class="sec-src">\u516C\u5F0F\u30B5\u30A4\u30C8 / [ ] \u306F\u512A\u52DD\u6226</span></div>' + (rows || '<div class="racer-note">\u904E\u53BB 3 \u7BC0\u306E\u8A18\u9332\u306F\u3042\u308A\u307E\u305B\u3093\u3002</div>') + (wins ? '<div class="racer-note">\u76F4\u8FD1\u306E\u512A\u52DD: ' + wins + "</div>" : "") + "</div>";
  }
  function _racerFootHtml(info, hasAgg, hasOfficial) {
    var at = globalThis._racerProfilesAt ? String(globalThis._racerProfilesAt).slice(0, 10) : "";
    var src = [];
    if (info.prog) src.push("\u672C\u65E5\u306E\u51FA\u8D70\u8868");
    if (info.p) src.push("\u30D5\u30A1\u30F3\u624B\u5E33\u306E\u671F\u5225\u6210\u7E3E" + (at ? "\uFF08" + escText(at) + " \u53D6\u5F97\uFF09" : ""));
    if (hasOfficial) src.push("\u516C\u5F0F\u30B5\u30A4\u30C8\uFF08\u51FA\u5834\u4E88\u5B9A\u30FB\u904E\u53BB 3 \u7BC0\uFF09");
    if (hasAgg) src.push("\u78BA\u5B9A\u7D50\u679C\u306E\u96C6\u8A08\uFF08\u76F4\u8FD1 12 \u304B\u6708\uFF09");
    var lg = typeof _racerLogOf === "function" ? _racerLogOf(info.id) : null;
    if (lg && lg.rows && lg.rows.length) src.push("\u78BA\u5B9A\u7D50\u679C\u306E\u8A18\u9332\uFF08\u51FA\u8D70\u30ED\u30B0\uFF09");
    return '<div class="racer-foot"><a class="racer-ext" href="' + RACER_OFFICIAL_URL + encodeURIComponent(info.id) + '" target="_blank" rel="noopener noreferrer">\u516C\u5F0F\u30B5\u30A4\u30C8\u306E\u9078\u624B\u30DA\u30FC\u30B8\u3092\u958B\u304F \u2197</a>' + (src.length ? '<div class="racer-note">\u51FA\u5178: ' + src.join(" / ") + "</div>" : "") + "</div>";
  }
  function _racerDetailHtml(id, from, now) {
    var info = _racerInfo(id, null, now);
    if (typeof _racerAiMarkReset === "function") _racerAiMarkReset();
    var agg = _racerAggCard(info);
    var official = _racerOfficialFor(info);
    return '<button type="button" class="back-btn" data-action="racerBack">' + escText(_racerBackLabel(from)) + "</button>" + _racerProfileCard(info, now) + _racerTodayCard(info, now) + _racerTomorrowCard(info, now) + _racerScheduleCard(info, official, now) + _racerStatsCard(info) + _racerCourseCard(info) + agg + // 直近 12 か月の成績（2026-12-06: 一番下からコース別成績の次へ）
    // 出走ログがあればそれを、無ければ（まだ届いていない間も）従来の「直近の着順」を出す
    (_racerLogCard(info) || _racerRecentCard(info)) + _racerBack3Card(info, official) + _racerFootHtml(info, !!agg, !!(official && official.data && official.data.found !== false));
  }
  globalThis._racerDetailHtml = _racerDetailHtml;
  globalThis._racerLogCard = _racerLogCard;
  globalThis._racerTomorrowCard = _racerTomorrowCard;
  globalThis._rAge = _rAge;
})();

/* BUILD:REPORTING_RACER_DETAIL:END */

// ===============================================
// 2026-12-15: オッズの券種の切り替え（利用者の依頼: 3連単と2連単のほかも見たい）。
//   オッズのタブの上に 6 つのボタンを並べ、選んだ券種の表だけを出す（既定は 3連単。選びはアプリを閉じるまで残る）。
//   3連複・拡連複は詳細画面で開いたレースだけ取る（_kickOffLiveOddsRefresh の full）。
// ===============================================
//   critical の大きさを増やさないため、表とボタンの登録は関数の中に置く（関数は rest に移る）。
function _oddsKindList(){
  return [
    ['trifecta', '3連単'], ['trio', '3連複'], ['exacta', '2連単'],
    ['quinella', '2連複'], ['wide', '拡連複'], ['win', '単勝・複勝'],
  ];
}
var _oddsKind = 'trifecta';
function _setOddsKind(kind){
  var ok = _oddsKindList().some(function(k){ return k[0] === kind; });
  if(!ok) return;
  _oddsKind = kind;
  var box = document.getElementById('detailOdds');
  if(!box || !currentStadium || !currentRace) return;
  var race = programData && programData[currentStadium] && programData[currentStadium][currentRace] ? programData[currentStadium][currentRace] : null;
  var ro = getOddsForRace(currentStadium, currentRace);
  if(ro) box.innerHTML = renderOddsSection(currentStadium, currentRace, ro, null, race);
}
function _oddsKindTabsHtml(kind){
  // ボタンを出す時に、押した時の処理を登録する（CSP のため data-action を使う）
  if(typeof ACTION_HANDLERS === 'object' && ACTION_HANDLERS && !ACTION_HANDLERS.setOddsKind){
    ACTION_HANDLERS.setOddsKind = function(el){ _setOddsKind(el.dataset.argKind); };
  }
  var h = '<div class="odds-kind-toggle" role="tablist" aria-label="券種">';
  _oddsKindList().forEach(function(k){
    var on = k[0] === kind;
    h += '<button class="odds-kind-btn' + (on ? ' active' : '') + '" role="tab" aria-selected="' + on +
      '" data-action="setOddsKind" data-arg-kind="' + k[0] + '">' + k[1] + '</button>';
  });
  return h + '</div>';
}
function _oddsCls(v){ return v ? (v <= 10 ? 'odds-low' : v >= 100 ? 'odds-high' : '') : ''; }
function _oddsFmt(v){ return v > 0 && isFinite(v) ? Number(v).toFixed(1) : '-'; }
function _oddsMiniBadge(n){
  return '<span class="odds-mini-badge" style="background:'+BOAT_COLORS[n]+';color:'+BOAT_TEXT[n]+';border:1px solid '+(n===1?'#ccc':'transparent')+'">'+n+'</span>';
}
function _oddsSectionOpen(title, note){
  return '<div class="odds-section"><div class="odds-section-header"><span class="odds-section-title">' + title + '</span>' +
    (note ? '<span class="odds-section-note">' + note + '</span>' : '') + '</div>';
}
// 単勝・複勝: 艇・選手・人気・単勝・複勝（下限〜上限）
function _renderWinPlaceOdds(raceOdds, boatNames){
  var win = raceOdds.win || {}, place = raceOdds.place || {};
  var pop = {};
  (calcPopularity(raceOdds) || []).forEach(function(e){ pop[e.boat] = e.rank; });
  var h = _oddsSectionOpen('単勝・複勝オッズ', '');
  h += '<div class="detail-table-wrap"><table class="exacta-matrix odds-winplace"><thead><tr><th>艇</th><th>選手</th><th>人気</th><th>単勝</th><th>複勝</th></tr></thead><tbody>';
  for(var b=1;b<=6;b++){
    var w = +win[b] || 0, p = Array.isArray(place[b]) ? place[b] : null;
    h += '<tr><td>' + boatBadge(b) + '</td><td class="odds-name">' + escText(boatNames[b] || '') + '</td>' +
      '<td>' + (pop[b] || '-') + '</td>' +
      '<td><span class="' + _oddsCls(w) + '">' + _oddsFmt(w) + '</span></td>' +
      '<td>' + (p ? _oddsFmt(p[0]) + (p[1] !== p[0] ? '〜' + _oddsFmt(p[1]) : '') : '-') + '</td></tr>';
  }
  return h + '</tbody></table></div></div>';
}
// 2連複・拡連複: 行 = 小さい方の艇、列 = 大きい方の艇（右上の半分だけ）
function _renderPairOdds(map, title, range){
  var h = _oddsSectionOpen(title, '');
  h += '<div class="detail-table-wrap"><table class="exacta-matrix' + (range ? ' odds-wide' : '') + '">';
  h += '<thead><tr><th style="background:#F8F8F8">＼</th>';
  for(var c=2;c<=6;c++){
    h += '<th style="background:'+BOAT_COLORS[c]+';color:'+BOAT_TEXT[c]+';border:1px solid transparent">'+c+'</th>';
  }
  h += '</tr></thead><tbody>';
  for(var r=1;r<=5;r++){
    h += '<tr><td style="background:'+BOAT_COLORS[r]+';color:'+BOAT_TEXT[r]+';font-weight:700;border:1px solid '+(r===1?'#ccc':'transparent')+'">'+r+'</td>';
    for(var col=2;col<=6;col++){
      if(col <= r){ h += '<td class="diag"></td>'; continue; }
      var v = map[r + '-' + col];
      if(range){
        var lo = Array.isArray(v) ? +v[0] : 0, hi = Array.isArray(v) ? +v[1] : 0;
        h += '<td>' + (lo ? '<span class="' + _oddsCls(lo) + '">' + _oddsFmt(lo) + '</span>' +
          (hi && hi !== lo ? '<span class="odds-hi">〜' + _oddsFmt(hi) + '</span>' : '') : '-') + '</td>';
      } else {
        var n = +v || 0;
        h += '<td><span class="' + _oddsCls(n) + '">' + _oddsFmt(n) + '</span></td>';
      }
    }
    h += '</tr>';
  }
  return h + '</tbody></table></div></div>';
}
// 3連複: 20 通りを番号の順に（1-2-3, 1-2-4, …）
function _renderTrioOdds(map){
  var h = _oddsSectionOpen('3連複オッズ', '');
  h += '<div class="odds-trio-grid">';
  for(var a=1;a<=4;a++) for(var b=a+1;b<=5;b++) for(var c=b+1;c<=6;c++){
    var v = +map[a + '-' + b + '-' + c] || 0;
    h += '<div class="odds-trio-cell"><div>' + _oddsMiniBadge(a) + _oddsMiniBadge(b) + _oddsMiniBadge(c) + '</div>' +
      '<span class="odds ' + _oddsCls(v) + '">' + _oddsFmt(v) + '</span></div>';
  }
  return h + '</div></div>';
}

// ===============================================
// Macour-style Odds Section (3d trifecta + 3e exacta + 3f controls)
// ===============================================
function renderOddsSection(sid,rn,raceOdds,pred,race){
  // 2026-12-29: まだ 1 つも取れていない時も、空のままにしない（開いた直後の 10 秒ほど、何も出ていなかった）
  if(!raceOdds) return '<div class="odds-section odds-empty" id="oddsWaiting">オッズを取りに行っています…<br><span>10 秒ほどかかることがあります</span></div>';
  var html='';

  // Build boat name map
  var boatNames={};
  if(race&&race.boats){
    // D8 (2026-05-17): D6 と同様の null guard
    race.boats.forEach(function(bt){
      if(bt && bt.racer_boat_number) boatNames[bt.racer_boat_number]=familyName(bt.racer_name);
    });
  }

  // 2026-12-15: 券種の切り替え。選んだ券種のオッズがまだ無い時は、その旨を出す
  var kind = _oddsKind;
  html += _oddsKindTabsHtml(kind);
  var kindData = kind === 'win' ? (raceOdds.win || raceOdds.place) : raceOdds[kind];
  if(!kindData){
    var kl = (_oddsKindList().filter(function(k){ return k[0] === kind; })[0] || [0, ''])[1];
    html += '<div class="odds-section odds-empty">' + kl + 'のオッズは、まだ取れていません。' +
      '<br><span>このレースを開いている間に取りに行きます（下の「オッズ更新」でも取れます）</span></div>';
  } else if(kind === 'win'){
    html += _renderWinPlaceOdds(raceOdds, boatNames);
  } else if(kind === 'quinella'){
    html += _renderPairOdds(raceOdds.quinella, '2連複オッズ', false);
  } else if(kind === 'wide'){
    html += _renderPairOdds(raceOdds.wide, '拡連複オッズ', true);
  } else if(kind === 'trio'){
    html += _renderTrioOdds(raceOdds.trio);
  }

  // 3d. 3連単オッズテーブル (Macour-exact)
  if(kind === 'trifecta' && raceOdds.trifecta){
    html+='<div class="odds-section">';
    html+='<div class="odds-section-header"><span class="odds-section-title">3連単オッズ</span></div>';
    html+='<div class="detail-table-wrap"><table class="trifecta-macour">';

    // Header: 左端「2着」ラベル + 6 columns(1着)（右端の冗長ラベル列は撤去）
    html+='<thead><tr>';
    html+='<th class="left-col" style="font-size:11px;color:#999">2着</th>';
    for(var first=1;first<=6;first++){
      var hName=boatNames[first]||first;
      html+='<th style="background:'+BOAT_COLORS[first]+';color:'+BOAT_TEXT[first]+';border:1px solid '+(first===1?'#ccc':'transparent')+'">'+first+'.'+escText(hName)+'</th>';
    }
    html+='</tr></thead><tbody>';

    // 2着は固定順(1,2,3,4,5,6)で回す。1着と同じ番号はスキップ。
    // 全列で同じ2着・3着の並びにする（右端列で明示）
    // 2着の候補: 1-6の固定順
    var allBoatNums=[1,2,3,4,5,6];

    for(var second=1;second<=6;second++){
      // 3着の候補: 1-6から1着(列ごとに異なる)と2着を除いた残り → 固定順で並べる
      var thirdsForLabel=allBoatNums.filter(function(b){return b!==second});
      // ただし各列の1着も除くので3着は列ごとに異なる → 右端ラベルは2着番号のみ表示
      for(var ti=0;ti<4;ti++){
        // この行で表示する3着候補（固定順のti番目、ただし1着と2着を除く）
        var isGroupStart=(ti===0);
        var isAlt=(second%2===0);

        html+='<tr'+(isAlt?' class="alt-bg"':'')+'>';

        // 左端「2着」号艇列（グループ先頭のみバッジ、罫線なし）
        var leftLabel='';
        if(isGroupStart){
          leftLabel='<span style="display:inline-block;width:18px;height:18px;line-height:18px;background:'+BOAT_COLORS[second]+';color:'+BOAT_TEXT[second]+';text-align:center;border-radius:3px;font-size:11px;font-weight:700;border:1px solid '+(second===1?'#ccc':'transparent')+'">'+second+'</span>';
        }
        html+='<td class="left-col">'+leftLabel+'</td>';

        for(var first=1;first<=6;first++){
          if(first===second){
            html+='<td class="'+(isGroupStart?'group-sep':'')+'" style="background:#E8E8E8"></td>';
            continue;
          }
          var thirds=allBoatNums.filter(function(b){return b!==first&&b!==second});
          if(ti>=thirds.length){
            html+='<td class="'+(isGroupStart?'group-sep':'')+'" style="text-align:center;color:#CCC">-</td>';
            continue;
          }
          var thirdBoat=thirds[ti];
          var combo=first+'-'+second+'-'+thirdBoat;
          var oddsVal=raceOdds.trifecta[combo];

          var cellClass=isGroupStart?'group-sep':'';
          var oddsClass='';
          if(oddsVal){
            if(oddsVal<=10) oddsClass='odds-low';
            else if(oddsVal>=100) oddsClass='odds-high';
          }

          var badge='<span class="badge" style="display:inline-block;width:12px;height:12px;line-height:12px;background:'+BOAT_COLORS[thirdBoat]+';color:'+BOAT_TEXT[thirdBoat]+';text-align:center;border-radius:2px;font-size:11px;font-weight:700;border:1px solid '+(thirdBoat===1?'#ccc':'transparent')+'">'+thirdBoat+'</span>';

          var oddsStr=oddsVal?oddsVal.toFixed(1):'-';
          html+='<td class="'+cellClass+'"><div class="cell-flex">'+badge+'<span class="odds '+oddsClass+'">'+oddsStr+'</span></div></td>';
        }

        html+='</tr>';
      }
    }

    html+='</tbody></table></div></div>';
  }

  // 3e. 2連単オッズ 6x6 matrix
  if(kind === 'exacta' && raceOdds.exacta){
    html+='<div class="odds-section">';
    html+='<div class="odds-section-header"><span class="odds-section-title">2連単オッズ</span></div>';
    html+='<div class="detail-table-wrap"><table class="exacta-matrix">';
    html+='<thead><tr><th style="background:#F8F8F8">1着＼2着</th>';
    for(var c=1;c<=6;c++){
      html+='<th style="background:'+BOAT_COLORS[c]+';color:'+BOAT_TEXT[c]+';border:1px solid '+(c===1?'#ccc':'transparent')+'">'+c+'</th>';
    }
    html+='</tr></thead><tbody>';

    for(var row=1;row<=6;row++){
      html+='<tr>';
      html+='<td style="background:'+BOAT_COLORS[row]+';color:'+BOAT_TEXT[row]+';font-weight:700;border:1px solid '+(row===1?'#ccc':'transparent')+'">'+row+'</td>';
      for(var col=1;col<=6;col++){
        if(row===col){
          html+='<td class="diag">-</td>';
        } else {
          var eCombo=row+'-'+col;
          var eOdds=raceOdds.exacta[eCombo];
          var eCls='';
          if(eOdds){
            if(eOdds<=10) eCls='odds-low';
            else if(eOdds>=100) eCls='odds-high';
          }
          html+='<td><span class="'+eCls+'">'+(eOdds||'-')+'</span></td>';
        }
      }
      html+='</tr>';
    }
    html+='</tbody></table></div></div>';
  }

  // 3f. Odds refresh + auto-refresh timer + PAT settings link
  // FIX: JSON 内 updated_at からの経過 (=実スクレイプ経過) を表示。
  //   cron が止まると fetch 自体は成功しても表示オッズが何時間も古いため必須。
  var staleStr = '';
  var staleColor = 'var(--text-dim)';
  if(oddsData && oddsData.updated_at){
    var t = Date.parse(oddsData.updated_at);
    if(!isNaN(t)){
      var sm = Math.round((Date.now()-t)/60000);
      if(sm >= 60){
        staleStr = '⚠ オッズデータ '+Math.floor(sm/60)+'時間'+(sm%60)+'分前 — 古い可能性あり';
        staleColor = '#D32F2F';
      } else if(sm >= 30){
        staleStr = '⚠ オッズデータ '+sm+'分前 — 古い可能性あり';
        staleColor = '#D32F2F';
      } else {
        staleStr = 'オッズデータ '+sm+'分前更新';
      }
    }
  }
  html+='<div class="odds-section" style="text-align:center">';
  html+='<button class="odds-refresh-btn" data-action="refreshOdds">オッズ更新</button>';
  html+=' <span class="odds-stale" id="oddsStaleMsg2"></span>';
  if(staleStr){
    html+=' <span style="font-size:11px;color:'+staleColor+';font-weight:'+(staleColor==='#D32F2F'?'700':'400')+';display:block;margin-top:4px">'+staleStr+'</span>';
  }
  html+='<div style="font-size:11px;color:var(--text-dim);margin-top:4px">自動更新: 5分間隔</div>';
  html+='</div>';

  return html;
}

// ===============================================
// SCREEN 4: STATS - 本日詳細 + 場別全表示 (F16 全面書き直し)
// ===============================================
// 過去全期間の累計表示は削除し、本日のみの詳細に統一
//   ・サマリ: 本日のレース数 / 3連単的中 / 3連単率
//   ・券種別: 3連単 / 2連単 の的中数 / 投資 / 払戻 / 回収率
//   ・レースタイプ別: 本命 / 混戦 / 穴 ごとの的中率 / 回収率
//   ・場別 (全場): 場ごとに R数 / 3連単的中 / 投資 / 払戻 / 回収率
function calcTodayStats(){
  if(typeof _migrateDropStaleTodayHistory==='function') _migrateDropStaleTodayHistory();
  if(typeof _dedupHistory==='function') _dedupHistory();
  if(typeof _cleanStaleHistoryToday==='function') _cleanStaleHistoryToday();
  // 成績表示の度に、締切超過で結果/払戻が欠けるレースをオンデマンド補完(更新/成績タブで即発火)。
  if(typeof _sweepMissingResults==='function') _sweepMissingResults(8);
  var today=todayStr();
  var history=safeParse('boatrace_history', []);   // PA-5
  // 2026-12-10: 結果の後に作った予想 (backfilled) も数える（利用者の依頼「結果後の予想も成績に反映して」）。
  //   予想は結果もオッズも入力にしない。結果が端末の集計に入った後に作った予想だけは、その集計（選手のコース別・直近 10 走）
  //   を通して結果が少し混ざるが、12/08 の再現では締切の時点の予想と的中がほぼ同じだった（72 / 73）。2026-12-09 から、
  //   結果を端末の集計に入れる前に締切の時点の予想を記録する (_lockDeadlinePredictions) ので、backfilled はまれ。件数は内訳として出す。
  var verified=history.filter(function(h){return h && h.date===today && h.actual && h.actual.length>0});

  var betCount3=_parseBetCount(settings.betCount3,10);   // 0 点（購入しない）を既定値に化けさせない
  var betCount2=_parseBetCount(settings.betCount2,5);
  var unitBet=100;

  var tri={hits:0, invest:0, payout:0};
  // 2026-12-10: races = 2連単を買ったレースの数（0 なら成績タブに 2連単の行を出さない。的中率の分母）
  var exa={hits:0, invest:0, payout:0, races:0};
  // B14 (2026-05-17): 🔥穴予想 を独立追跡（ana_bets.length で R 別投資額算出）
  var ana={hits:0, invest:0, payout:0, races:0};
  var typeStats={honmei:{total:0,hit3:0,payout3:0,invest:0}, middle:{total:0,hit3:0,payout3:0,invest:0}, ana:{total:0,hit3:0,payout3:0,invest:0}};
  var stadiumStats={};
  // F18: 的中フラグはあるが payout が 0 / 未取得のレースを検出
  var warnings = { tri_zero: [], exa_zero: [] };

  verified.forEach(function(h){
    // FA-8 (2026-08-11): 投資額は「実際に推奨した点数」で数える。
    //   旧実装は現在の設定 (settings.betCount3/2) を全過去レースに適用しており、
    //   同じ 1 レースに対して 2 つの投資額定義が併存していた:
    //     - calcTodayStats: 現在の設定点数 × 100 円
    //     - runBacktestEngine (backtest.js:119): (h.trifecta_bets||[]).length × 100 円
    //   的中判定 (trifecta_hit) は h.trifecta_bets を突合して決まるため、
    //   分子は実点数・分母は設定点数という同一指標内の不整合になっていた。
    //   さらに設定の買い目点数を 10→5 に変えるだけで過去の回収率が遡って 2 倍になる。
    //   EV モード / KPI モードは点数を動的に絞るので実害は日常的に出る。
    //   旧エントリ (bets 未保存) のみ設定値へフォールバックする。
    var triInvest=(Array.isArray(h.trifecta_bets) ? h.trifecta_bets.length : betCount3)*unitBet;
    var exaInvest=(Array.isArray(h.exacta_bets) ? h.exacta_bets.length : betCount2)*unitBet;
    tri.invest+=triInvest;
    exa.invest+=exaInvest;
    if(exaInvest>0) exa.races++;
    if(h.trifecta_hit){
      tri.hits++;
      tri.payout+=(h.payout3||0);
      if(!h.payout3 || h.payout3 === 0){
        warnings.tri_zero.push((STADIUMS[parseInt(h.stadium)]||('場'+h.stadium))+' '+h.race+'R');
      }
    }
    if(h.exacta_hit){
      exa.hits++;
      exa.payout+=(h.payout2||0);
      if(!h.payout2 || h.payout2 === 0){
        warnings.exa_zero.push((STADIUMS[parseInt(h.stadium)]||('場'+h.stadium))+' '+h.race+'R');
      }
    }
    // B14: 🔥穴予想 集計 (ana_bets が登録されている race のみカウント)
    if(Array.isArray(h.ana_bets) && h.ana_bets.length > 0){
      ana.races++;
      ana.invest += h.ana_bets.length * unitBet;
      if(h.ana_hit){
        ana.hits++;
        ana.payout += (h.ana_payout||0);
      }
    }

    var t=h.raceType||'middle';
    if(!typeStats[t]) typeStats[t]={total:0,hit3:0,payout3:0,invest:0};
    typeStats[t].total++;
    typeStats[t].invest+=triInvest;
    if(h.trifecta_hit){ typeStats[t].hit3++; typeStats[t].payout3+=(h.payout3||0); }

    var sid=parseInt(h.stadium);
    var sName=STADIUMS[sid]||('場'+sid);
    if(!stadiumStats[sid]) stadiumStats[sid]={sid:sid, name:sName, total:0, hit3:0, hit2:0, invest3:0, invest2:0, payout3:0, payout2:0};
    var ss=stadiumStats[sid];
    ss.total++;
    ss.invest3+=triInvest;
    ss.invest2+=exaInvest;
    if(h.trifecta_hit){ ss.hit3++; ss.payout3+=(h.payout3||0); }
    if(h.exacta_hit){  ss.hit2++; ss.payout2+=(h.payout2||0); }
  });

  // 数えたうち、結果の後に作った予想の件数（成績タブの内訳）
  var backfilledN = verified.filter(function(h){return h.backfilled}).length;
  return {
    today:today, total:verified.length, tri:tri, exa:exa, ana:ana,
    typeStats:typeStats, stadiumStats:stadiumStats,
    warnings:warnings, backfilled:backfilledN,
    unitBet:unitBet, betCount3:betCount3, betCount2:betCount2,
  };
}

function _rateColor(rate){
  if(rate>=100) return 'recovery-positive';
  if(rate>=80)  return '';
  return 'recovery-negative';
}

/* BUILD:REPORTING_STATS_PAGE:START */
"use strict";
(() => {
  // ../src/reporting/stats_page.js
  function renderStats() {
    if (typeof _runLazyBackfillOnce === "function") _runLazyBackfillOnce("stats tab opened");
    if (!resultData || Array.isArray(resultData) && resultData.length === 0 || typeof resultData === "object" && Object.keys(resultData).length === 0) {
      var sumEl = document.getElementById("statSummary");
      var recEl = document.getElementById("statRecovery");
      var skel = '<div class="stat-card" style="background:linear-gradient(90deg,#eee 25%,#f5f5f5 50%,#eee 75%);background-size:200% 100%;animation:skel 1.2s ease-in-out infinite"><div class="stat-num">\u2026</div><div class="stat-label">\u8AAD\u8FBC\u4E2D</div></div>';
      if (sumEl && !sumEl.innerHTML.trim()) sumEl.innerHTML = skel + skel + skel;
      if (recEl && !recEl.innerHTML.trim()) {
        var rows = "";
        for (var i = 0; i < 3; i++)
          rows += '<tr><td class="bg-light">&nbsp;</td><td class="bg-light">&nbsp;</td><td class="bg-light">&nbsp;</td><td class="bg-light">&nbsp;</td><td class="bg-light">&nbsp;</td></tr>';
        recEl.innerHTML = '<table style="width:100%"><tbody>' + rows + "</tbody></table>";
      }
    }
    var s = calcTodayStats();
    var triRate3 = s.tri.invest > 0 ? Math.round(s.tri.payout / s.tri.invest * 100) : 0;
    document.getElementById("statSummary").innerHTML = '<div class="stat-card"><div class="stat-num" style="color:var(--accent)">' + s.total + '</div><div class="stat-label">\u672C\u65E5 \u5224\u5B9A\u6E08</div></div><div class="stat-card"><div class="stat-num" style="color:var(--gold)">' + s.tri.hits + '</div><div class="stat-label">3\u9023\u5358\u7684\u4E2D</div></div><div class="stat-card"><div class="stat-num" style="color:' + (triRate3 >= 100 ? "var(--success)" : "var(--danger)") + '">' + triRate3 + '%</div><div class="stat-label">3\u9023\u5358\u56DE\u53CE\u7387</div></div>';
    var _bf = document.getElementById("statLeakageNote");
    if (_bf) {
      if (s.backfilled > 0) {
        _bf.textContent = "\u3046\u3061\u3001\u7D50\u679C\u304C\u51FA\u305F\u5F8C\u306B\u4F5C\u3063\u305F\u4E88\u60F3 " + s.backfilled + " \u4EF6\uFF08\u7DE0\u5207\u306E\u524D\u30FB\u7DE0\u5207\u306E\u6642\u70B9\u306E\u4E88\u60F3\u3092\u8A18\u9332\u3067\u304D\u306A\u304B\u3063\u305F\u30EC\u30FC\u30B9\uFF09\u3002";
        _bf.style.display = "block";
      } else {
        _bf.style.display = "none";
      }
    }
    var recHtml = "";
    recHtml += '<div class="card" class="p-overflow-hidden">';
    recHtml += '<div class="card-header-row">\u672C\u65E5 \u5238\u7A2E\u5225</div>';
    recHtml += '<table class="recovery-table">';
    recHtml += "<thead><tr><th>\u5238\u7A2E</th><th>\u7684\u4E2D</th><th>\u6295\u8CC7</th><th>\u56DE\u53CE</th><th>\u56DE\u53CE\u7387</th></tr></thead><tbody>";
    var triR = s.tri.invest > 0 ? Math.round(s.tri.payout / s.tri.invest * 100) : 0;
    var triHitRate = s.total > 0 ? (s.tri.hits / s.total * 100).toFixed(0) : "-";
    recHtml += "<tr><td><b>3\u9023\u5358</b></td><td>" + s.tri.hits + " (" + triHitRate + "%)</td><td>\xA5" + s.tri.invest.toLocaleString() + "</td><td>\xA5" + s.tri.payout.toLocaleString() + '</td><td class="' + _rateColor(triR) + '">' + triR + "%</td></tr>";
    var exaRaces = s.exa.races || 0;
    if (exaRaces > 0) {
      var exaR = s.exa.invest > 0 ? Math.round(s.exa.payout / s.exa.invest * 100) : 0;
      var exaHitRate = (s.exa.hits / exaRaces * 100).toFixed(0);
      recHtml += "<tr><td><b>2\u9023\u5358</b>" + (exaRaces < s.total ? '<br><span style="font-size:11px;color:var(--text-dim)">\u5BFE\u8C61 ' + exaRaces + "R</span>" : "") + "</td><td>" + s.exa.hits + " (" + exaHitRate + "%)</td><td>\xA5" + s.exa.invest.toLocaleString() + "</td><td>\xA5" + s.exa.payout.toLocaleString() + '</td><td class="' + _rateColor(exaR) + '">' + exaR + "%</td></tr>";
    }
    if (s.ana && s.ana.races > 0) {
      var anaR = s.ana.invest > 0 ? Math.round(s.ana.payout / s.ana.invest * 100) : 0;
      var anaHitRate = s.ana.races > 0 ? (s.ana.hits / s.ana.races * 100).toFixed(0) : "-";
      recHtml += '<tr><td><b style="color:#FF5722">\u{1F525}\u7A74\u4E88\u60F3</b><br><span style="font-size:11px;color:var(--text-dim)">\u5BFE\u8C61 ' + s.ana.races + "R</span></td><td>" + s.ana.hits + " (" + anaHitRate + "%)</td><td>\xA5" + s.ana.invest.toLocaleString() + "</td><td>\xA5" + s.ana.payout.toLocaleString() + '</td><td class="' + _rateColor(anaR) + '">' + anaR + "%</td></tr>";
    }
    var anaInv = s.ana ? s.ana.invest : 0;
    var anaPay = s.ana ? s.ana.payout : 0;
    var anaHits = s.ana ? s.ana.hits : 0;
    var totInv = s.tri.invest + s.exa.invest + anaInv;
    var totPay = s.tri.payout + s.exa.payout + anaPay;
    var totRate = totInv > 0 ? Math.round(totPay / totInv * 100) : 0;
    var net = totPay - totInv;
    recHtml += '<tr style="background:#F8F8F8;font-weight:700"><td>\u5408\u8A08</td><td>' + (s.tri.hits + s.exa.hits + anaHits) + "</td><td>\xA5" + totInv.toLocaleString() + "</td><td>\xA5" + totPay.toLocaleString() + '<br><span style="font-size:11px;color:' + (net >= 0 ? "var(--success)" : "var(--danger)") + '">(' + (net >= 0 ? "+" : "") + "\xA5" + net.toLocaleString() + ')</span></td><td class="' + _rateColor(totRate) + '">' + totRate + "%</td></tr>";
    recHtml += "</tbody></table></div>";
    recHtml += _labStatsHtml();
    recHtml += '<div class="card" class="p-overflow-hidden">';
    recHtml += '<div class="card-header-row">\u672C\u65E5 \u30EC\u30FC\u30B9\u30BF\u30A4\u30D7\u5225 (3\u9023\u5358)</div>';
    recHtml += '<table class="recovery-table">';
    recHtml += "<thead><tr><th>\u30BF\u30A4\u30D7</th><th>R\u6570</th><th>\u7684\u4E2D</th><th>\u7684\u4E2D\u7387</th><th>\u56DE\u53CE\u7387</th></tr></thead><tbody>";
    var typeLabels = { honmei: "\u26A1\u672C\u547D", middle: "\u{1F4CA}\u6DF7\u6226", ana: "\u{1F525}\u7A74" };
    ["honmei", "middle", "ana"].forEach(function(t) {
      var ts = s.typeStats[t];
      var hr = ts.total > 0 ? (ts.hit3 / ts.total * 100).toFixed(0) : "-";
      var rr = ts.invest > 0 ? Math.round(ts.payout3 / ts.invest * 100) : 0;
      recHtml += "<tr><td>" + typeLabels[t] + "</td><td>" + ts.total + "</td><td>" + ts.hit3 + "</td><td>" + hr + '%</td><td class="' + _rateColor(rr) + '">' + rr + "%</td></tr>";
    });
    recHtml += "</tbody></table></div>";
    var stadArr = [];
    for (var sid in s.stadiumStats) stadArr.push(s.stadiumStats[sid]);
    stadArr.forEach(function(ss) {
      ss.rate3 = ss.invest3 > 0 ? Math.round(ss.payout3 / ss.invest3 * 100) : 0;
      ss.rate2 = ss.invest2 > 0 ? Math.round(ss.payout2 / ss.invest2 * 100) : 0;
    });
    stadArr.sort(function(a, b) {
      return b.rate3 - a.rate3;
    });
    if (stadArr.length > 0) {
      recHtml += '<div class="card" class="p-overflow-hidden">';
      recHtml += '<div class="card-header-row">\u672C\u65E5 \u5834\u5225 (\u56DE\u53CE\u7387\u9806)</div>';
      recHtml += '<table class="recovery-table">';
      recHtml += "<thead><tr><th>\u5834</th><th>R\u6570</th><th>3\u9023\u7684\u4E2D</th><th>3\u9023\u6295\u8CC7</th><th>3\u9023\u56DE\u53CE</th><th>3\u9023\u7387</th></tr></thead><tbody>";
      stadArr.forEach(function(ss) {
        var hr = ss.total > 0 ? (ss.hit3 / ss.total * 100).toFixed(0) : "-";
        recHtml += "<tr><td><b>" + escText(ss.name) + "</b></td><td>" + ss.total + "</td><td>" + ss.hit3 + " (" + hr + "%)</td><td>\xA5" + ss.invest3.toLocaleString() + "</td><td>\xA5" + ss.payout3.toLocaleString() + '</td><td class="' + _rateColor(ss.rate3) + '">' + ss.rate3 + "%</td></tr>";
      });
      recHtml += "</tbody></table></div>";
    }
    var w = s.warnings;
    if (w.tri_zero.length > 0 || w.exa_zero.length > 0) {
      recHtml += '<div class="card" style="padding:12px;background:#FFF3E0;border-left:4px solid var(--warn)">';
      recHtml += '<div style="font-weight:700;color:#E65100;margin-bottom:6px">\u26A0 \u30C7\u30FC\u30BF\u6574\u5408\u6027\u306E\u8B66\u544A</div>';
      if (w.tri_zero.length > 0) {
        recHtml += '<div style="font-size:11px;margin-bottom:4px">3\u9023\u5358\u7684\u4E2D\u3060\u304C\u6255\u623B\u672A\u53D6\u5F97: <b>' + w.tri_zero.length + "\u4EF6</b></div>";
        recHtml += '<div style="font-size:11px;color:var(--text-sub)">' + escText(w.tri_zero.join(", ")) + "</div>";
      }
      if (w.exa_zero.length > 0) {
        recHtml += '<div style="font-size:11px;margin-top:6px;margin-bottom:4px">2\u9023\u5358\u7684\u4E2D\u3060\u304C\u6255\u623B\u672A\u53D6\u5F97: <b>' + w.exa_zero.length + "\u4EF6</b></div>";
        recHtml += '<div style="font-size:11px;color:var(--text-sub)">' + escText(w.exa_zero.join(", ")) + "</div>";
      }
      recHtml += '<div style="font-size:11px;color:var(--text-dim);margin-top:6px">\u203B \u8A72\u5F53\u30EC\u30FC\u30B9\u306E\u7D50\u679C\u30C7\u30FC\u30BF\u304C Open API / \u81EA\u524D\u30B9\u30AF\u30EC\u30A4\u30D1\u30FC\u306B\u307E\u3060\u53CD\u6620\u3055\u308C\u3066\u3044\u306A\u3044\u53EF\u80FD\u6027\u3002\u300C\u66F4\u65B0\u300D\u3092\u62BC\u3059\u3068\u518D\u53D6\u5F97\u30FB\u518D\u88DC\u5B8C\u3055\u308C\u307E\u3059\u3002</div>';
      recHtml += "</div>";
    }
    document.getElementById("statRecovery").innerHTML = recHtml;
    if (typeof _labArchivePass === "function") {
      _labArchivePass().then(function(n) {
        var el = n > 0 ? document.getElementById("labStatsCard") : null;
        if (el) el.outerHTML = _labStatsHtml();
      }).catch(function() {
      });
    }
    var sd = document.getElementById("statDetail");
    if (sd) sd.innerHTML = "";
    var sc = document.getElementById("statsChart");
    if (sc && sc.parentNode) {
      sc.parentNode.style.display = "none";
    }
  }
  function renderStatsChart() {
    var ctx = document.getElementById("chartAccuracy");
    if (!ctx) return;
    capabilities.refresh("chart");
    if (!capabilities.has("chart")) {
      _loadChartLib().then(renderStatsChart, function(_err) {
        var parent = ctx.parentNode;
        if (parent)
          parent.innerHTML = '<div style="padding:20px;text-align:center;color:#999;font-size:11px">\u30B0\u30E9\u30D5\u63CF\u753B\u30E9\u30A4\u30D6\u30E9\u30EA\u306E\u8AAD\u8FBC\u306B\u5931\u6557\u3057\u307E\u3057\u305F</div>';
      });
      return;
    }
    if (statsChart) statsChart.destroy();
    var history = safeParse("boatrace_history", []);
    var byDate = {};
    history.forEach(function(h) {
      if (!h.actual) return;
      if (!byDate[h.date]) byDate[h.date] = { total: 0, hit: 0 };
      byDate[h.date].total++;
      if (h.trifecta_hit) byDate[h.date].hit++;
    });
    var dates = Object.keys(byDate).sort().slice(-14);
    var rates = dates.map(function(d) {
      return byDate[d].total > 0 ? byDate[d].hit / byDate[d].total * 100 : 0;
    });
    statsChart = new Chart(ctx, {
      type: "bar",
      data: {
        labels: dates.map(function(d) {
          return d.slice(4, 6) + "/" + d.slice(6);
        }),
        datasets: [
          {
            data: rates,
            backgroundColor: "rgba(33,150,243,0.5)",
            borderColor: "#2196F3",
            borderWidth: 1,
            borderRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 0 },
        plugins: {
          legend: { display: false },
          title: { display: true, text: "\u65E5\u52253\u9023\u5358\u7684\u4E2D\u7387(%)", color: "#666", font: { size: 11 } }
        },
        scales: {
          x: { ticks: { font: { size: 9 }, color: "#999" }, grid: { display: false } },
          y: {
            beginAtZero: true,
            max: 100,
            ticks: {
              font: { size: 9 },
              color: "#999",
              callback: function(v) {
                return v + "%";
              }
            },
            grid: { color: "rgba(0,0,0,0.06)" }
          }
        }
      }
    });
  }
  function _labStatsHtml(history, today) {
    if (!history) history = typeof safeParse === "function" ? safeParse("boatrace_history", []) : [];
    if (!today) today = typeof todayStr === "function" ? todayStr() : "";
    var hasSel = false;
    try {
      hasSel = !!(typeof localStorage !== "undefined" && localStorage.getItem("boatrace_lab_picks"));
    } catch (_) {
    }
    var day = {}, all = {}, order = [], days = {}, why = { n: 0, ok: 0, before: 0, na: 0, wait: 0 };
    var add = function(box, id, v) {
      var a = box[id] || (box[id] = { races: 0, buys: 0, hits: 0, inv: 0, pay: 0 });
      a.races++;
      if (+v[0] > 0) a.buys++;
      a.hits += v[2] ? 1 : 0;
      a.inv += +v[0] || 0;
      a.pay += +v[1] || 0;
    };
    (Array.isArray(history) ? history : []).forEach(function(h2) {
      if (!h2 || !h2.actual || !h2.actual.length) return;
      if (h2.date === today) {
        why.n++;
        if (h2.lab_res2) why.ok++;
        else if (h2.lab_na) why.na++;
        else if (h2.lab_m || h2.lab_bets2) why.wait++;
        else why.before++;
      }
      if (!h2.lab_res2) return;
      var any = false;
      Object.keys(h2.lab_res2).forEach(function(id) {
        var v = h2.lab_res2[id];
        if (!Array.isArray(v)) return;
        if (order.indexOf(id) < 0) order.push(id);
        add(all, id, v);
        if (h2.date === today) add(day, id, v);
        any = true;
      });
      if (any) days[h2.date] = 1;
    });
    if (!order.length && !hasSel) return "";
    var label = function(id) {
      var t = typeof labStrategyLabel === "function" ? labStrategyLabel(id) : id;
      return typeof escText === "function" ? escText(t) : String(t).replace(/[&<>"\']/g, "");
    };
    var rateCls = function(r) {
      return typeof _rateColor === "function" ? _rateColor(r) : "";
    };
    var table = function(box) {
      var ids = order.filter(function(id) {
        return box[id];
      }).sort(function(a, b) {
        var ra = box[a].inv > 0 ? box[a].pay / box[a].inv : -1, rb = box[b].inv > 0 ? box[b].pay / box[b].inv : -1;
        return rb - ra;
      });
      var t = '<table class="recovery-table"><thead><tr><th>\u8CB7\u3044\u65B9</th><th>\u7684\u4E2D</th><th>\u6295\u8CC7</th><th>\u56DE\u53CE</th><th>\u56DE\u53CE\u7387</th></tr></thead><tbody>';
      ids.forEach(function(id) {
        var a = box[id];
        var r = a.inv > 0 ? Math.round(a.pay / a.inv * 100) : 0;
        t += '<tr><td style="text-align:left"><b>' + label(id) + '</b><br><span style="font-size:11px;color:var(--text-dim)">' + a.races + "R\u4E2D " + a.buys + "R\u8CB7\u3044</span></td><td>" + a.hits + " (" + (a.buys ? Math.round(a.hits / a.buys * 100) : 0) + "%)</td><td>\xA5" + a.inv.toLocaleString() + "</td><td>\xA5" + a.pay.toLocaleString() + '</td><td class="' + rateCls(r) + '">' + r + "%</td></tr>";
      });
      return t + "</tbody></table>";
    };
    var nDays = Object.keys(days).length;
    var h = '<div class="card p-overflow-hidden" id="labStatsCard">';
    h += '<div class="card-header-row">\u{1F9EA} \u672C\u65E5 \u88CF\u30DA\u30FC\u30B8\u3067\u9078\u3093\u3060\u8CB7\u3044\u65B9\uFF08\u540C\u3058\u30EC\u30FC\u30B9\u3067\u6BD4\u3079\u305F\u6210\u7E3E\uFF09</div>';
    if (Object.keys(day).length) h += table(day);
    else
      h += '<div style="font-size:12px;color:var(--text-dim);padding:8px">\u672C\u65E5\u306F\u307E\u3060\u6570\u3048\u305F\u30EC\u30FC\u30B9\u304C\u3042\u308A\u307E\u305B\u3093\u3002\u9078\u3093\u3060\u5F8C\u306E\u30EC\u30FC\u30B9\u3092\u3001\u7DE0\u5207\u306E\u5F8C\u306B\u6570\u3048\u307E\u3059\u3002</div>';
    if (hasSel && why.n && why.ok < why.n) {
      var parts = [];
      if (why.before) parts.push("\u9078\u3076\u524D\uFF08\u307E\u305F\u306F\u30A2\u30D7\u30EA\u306E\u66F4\u65B0\u524D\uFF09\u306B\u4E88\u60F3\u3092\u6B8B\u3057\u305F\u30EC\u30FC\u30B9 " + why.before);
      if (why.na) parts.push("\u30B5\u30FC\u30D0\u30FC\u304C\u7DE0\u5207\u524D\u306E\u30AA\u30C3\u30BA\u3092\u53D6\u308C\u306A\u304B\u3063\u305F\u30EC\u30FC\u30B9 " + why.na);
      if (why.wait) parts.push("\u6570\u3048\u308B\u9014\u4E2D\u306E\u30EC\u30FC\u30B9 " + why.wait);
      if (parts.length)
        h += '<div style="font-size:11px;color:var(--text-dim);padding:6px 8px">\u672C\u65E5\u7D50\u679C\u306E\u51FA\u305F ' + why.n + " \u30EC\u30FC\u30B9\u306E\u3046\u3061 " + why.ok + " \u30EC\u30FC\u30B9\u3092\u6570\u3048\u307E\u3057\u305F\u3002\u6570\u3048\u3066\u3044\u306A\u3044\u306E\u306F\u3001" + parts.join("\u3001") + "\u3002</div>";
    }
    if (nDays > 1 || nDays === 1 && !days[today]) {
      h += '<div class="card-header-row" style="margin-top:8px">\u{1F9EA} \u8A18\u9332\u304C\u6B8B\u3063\u3066\u3044\u308B ' + nDays + " \u65E5\u5206</div>";
      h += table(all);
    }
    h += '<div style="font-size:11px;color:var(--text-dim);padding:6px 8px">\u3069\u306E\u8CB7\u3044\u65B9\u3082\u540C\u3058\u30EC\u30FC\u30B9\u3067\u6570\u3048\u307E\u3059\u3002\u7D44\u306F\u7DE0\u5207\u306E\u6642\u70B9\u306E\u4E88\u60F3\u3068\u3001\u30B5\u30FC\u30D0\u30FC\u304C\u7DE0\u5207 2\u301C6 \u5206\u524D\u306B\u53D6\u3063\u305F\u30AA\u30C3\u30BA\u3067\u4F5C\u308A\u307E\u3059\uFF08\u30A2\u30D7\u30EA\u3092\u958B\u3044\u3066\u3044\u306A\u304B\u3063\u305F\u6642\u9593\u306E\u30EC\u30FC\u30B9\u3082\u3001\u305D\u306E\u65E5\u306E\u3046\u3061\u306B\u4E00\u5EA6\u30A2\u30D7\u30EA\u3092\u958B\u3051\u3070\u6570\u3048\u307E\u3059\uFF09\u3002\u7684\u4E2D\u7387\u306E\u5206\u6BCD\u306F\u8CB7\u3063\u305F\u30EC\u30FC\u30B9\u306E\u6570\u3002\u6255\u623B\u306F\u8CED\u3051\u305F\u91D1\u984D\u306B\u6BD4\u4F8B\u3002\u4E0A\u306E\u5238\u7A2E\u5225\u30FB\u5408\u8A08\u3068\u306F\u5225\u306B\u6570\u3048\u3066\u3044\u307E\u3059\u3002</div>';
    return h + "</div>";
  }
  globalThis.renderStats = renderStats;
  globalThis._labStatsHtml = _labStatsHtml;
  globalThis.renderStatsChart = renderStatsChart;
})();

/* BUILD:REPORTING_STATS_PAGE:END */

/* BUILD:REPORTING_DAILY_STATS:START */
"use strict";
(() => {
  // ../src/reporting/daily_stats_page.js
  var _g = (
    /** @type {any} */
    globalThis
  );
  function calcDailyStats(history, betCount3, betCount2, maxDays, stored) {
    var tot = _g._historyDayTotals(history || [], betCount3, betCount2);
    if (stored && typeof stored === "object") {
      Object.keys(stored).forEach(function(k) {
        var s = stored[k];
        if (s && s.total > 0 && (!tot[k] || s.total > tot[k].total)) tot[k] = s;
      });
    }
    var days = Object.keys(tot).sort().slice(-(maxDays || 30));
    return days.map(function(k) {
      var t = tot[k];
      var d = {
        date: k,
        total: t.total,
        hit3: t.hit3 || 0,
        hit2: t.hit2 || 0,
        races2: t.races2 || 0,
        anaRaces: t.anaRaces || 0,
        anaHits: t.anaHits || 0,
        invest: t.invest || 0,
        payout: t.payout || 0,
        rate3: 0,
        rate2: 0,
        recovery: 0
      };
      d.rate3 = d.total > 0 ? d.hit3 / d.total * 100 : 0;
      d.rate2 = d.races2 > 0 ? d.hit2 / d.races2 * 100 : 0;
      d.recovery = d.invest > 0 ? d.payout / d.invest * 100 : 0;
      return d;
    });
  }
  function _fmtDate(yyyymmdd) {
    var s = String(yyyymmdd);
    return s.length === 8 ? s.slice(4, 6) + "/" + s.slice(6) : s;
  }
  function renderDailyStats() {
    if (typeof _g._dedupHistory === "function") _g._dedupHistory();
    var history = _g.safeParse("boatrace_history", []);
    var st = _g.settings || {};
    var b3 = _g._parseBetCount(st.betCount3, 10);
    var b2 = _g._parseBetCount(st.betCount2, 5);
    var saved = _g.safeParse("boatrace_daily", null);
    var daily = calcDailyStats(history, b3, b2, 30, saved && saved.days);
    var last7 = daily.slice(-7);
    var t = { races: 0, hit3: 0, invest: 0, payout: 0 };
    last7.forEach(function(d) {
      t.races += d.total;
      t.hit3 += d.hit3;
      t.invest += d.invest;
      t.payout += d.payout;
    });
    var sumRate = t.races > 0 ? (t.hit3 / t.races * 100).toFixed(1) : "0.0";
    var sumRec = t.invest > 0 ? Math.round(t.payout / t.invest * 100) : 0;
    var sumEl = document.getElementById("dailySummary");
    if (sumEl) {
      sumEl.innerHTML = '<div class="stat-card"><div class="stat-num" style="color:var(--accent)">' + t.races + '</div><div class="stat-label">\u76F4\u8FD17\u65E5 \u5224\u5B9AR</div></div><div class="stat-card"><div class="stat-num" style="color:var(--gold)">' + sumRate + '%</div><div class="stat-label">3\u9023\u5358\u7684\u4E2D\u7387</div></div><div class="stat-card"><div class="stat-num" style="color:' + (sumRec >= 100 ? "var(--success)" : "var(--danger)") + '">' + sumRec + '%</div><div class="stat-label">\u56DE\u53CE\u7387</div></div>';
    }
    var el = document.getElementById("dailyTable");
    if (el) {
      if (!daily.length) {
        el.innerHTML = '<div class="card" style="padding:16px;text-align:center;color:var(--text-dim);font-size:12px">\u307E\u3060\u5224\u5B9A\u6E08\u307F\u306E\u30EC\u30FC\u30B9\u304C\u3042\u308A\u307E\u305B\u3093\u3002<br>\u4E88\u60F3\u3092\u958B\u3044\u305F\u65E5\u306E\u30EC\u30FC\u30B9\u304C\u78BA\u5B9A\u3059\u308B\u3068\u81EA\u52D5\u3067\u96C6\u8A08\u3055\u308C\u307E\u3059\u3002</div>';
      } else {
        var show2 = daily.some(function(d) {
          return d.races2 > 0;
        });
        var part2 = daily.some(function(d) {
          return d.races2 > 0 && d.races2 < d.total;
        });
        var html = '<div class="card" class="p-overflow-hidden">';
        html += '<div class="card-header-row">\u65E5\u5225 \u7684\u4E2D\u7387\u30FB\u56DE\u53CE\u7387 (\u76F4\u8FD130\u65E5)</div>';
        html += '<table class="recovery-table">';
        html += "<thead><tr><th>\u65E5\u4ED8</th><th>\u5224\u5B9AR</th><th>3\u9023\u5358</th>" + (show2 ? "<th>2\u9023\u5358</th>" : "") + "<th>\u53CE\u652F</th><th>\u56DE\u53CE\u7387</th></tr></thead><tbody>";
        daily.slice().reverse().forEach(function(d) {
          var rec = Math.round(d.recovery);
          var net = d.payout - d.invest;
          html += "<tr><td><b>" + _fmtDate(d.date) + "</b></td><td>" + d.total + "</td><td>" + d.hit3 + " (" + d.rate3.toFixed(0) + "%)</td>" + (show2 ? "<td>" + (d.races2 > 0 ? d.hit2 + " (" + d.rate2.toFixed(0) + "%)" : "\u2014") + "</td>" : "") + '<td style="color:' + (net >= 0 ? "var(--success)" : "var(--danger)") + '">' + (net >= 0 ? "+" : "") + "\xA5" + net.toLocaleString() + '</td><td class="' + _g._rateColor(rec) + '">' + rec + "%</td></tr>";
        });
        html += "</tbody></table>";
        html += '<div style="font-size:11px;color:var(--text-dim);padding:6px 10px">\u203B \u6295\u8CC7\u984D\u306F\u3001\u305D\u306E\u65E5\u306E\u4E88\u60F3\u306B\u8A18\u9332\u3057\u305F\u8CB7\u3044\u76EE\u306E\u70B9\u6570 \xD7 \xA5100\uFF08\u{1F525}\u7A74\u3092\u542B\u3080\uFF09' + (part2 ? "<br>\u203B 2\u9023\u5358\u306E\u7684\u4E2D\u7387\u306F\u30012\u9023\u5358\u3092\u8CB7\u3063\u305F\u30EC\u30FC\u30B9\u306E\u6570\u3067\u5272\u3063\u305F\u5024" : "") + "</div>";
        html += "</div>";
        el.innerHTML = html;
      }
    }
    _renderDailyChart(daily);
  }
  function _renderDailyChart(daily) {
    var ctx = document.getElementById("chartDaily");
    if (!ctx) return;
    var box = ctx.parentNode;
    if (!daily || daily.length < 2) {
      if (box) box.style.display = "none";
      return;
    }
    if (box) box.style.display = "";
    _g.capabilities.refresh("chart");
    if (!_g.capabilities.has("chart")) {
      _g._loadChartLib().then(
        function() {
          _renderDailyChart(daily);
        },
        function() {
          if (box)
            box.innerHTML = '<div style="padding:20px;text-align:center;color:#999;font-size:11px">\u30B0\u30E9\u30D5\u63CF\u753B\u30E9\u30A4\u30D6\u30E9\u30EA\u306E\u8AAD\u8FBC\u306B\u5931\u6557\u3057\u307E\u3057\u305F</div>';
        }
      );
      return;
    }
    if (_g._dailyChart) {
      try {
        _g._dailyChart.destroy();
      } catch (_) {
      }
    }
    var last14 = daily.slice(-14);
    _g._dailyChart = new _g.Chart(ctx, {
      data: {
        labels: last14.map(function(d) {
          return _fmtDate(d.date);
        }),
        datasets: [
          {
            type: "bar",
            label: "3\u9023\u5358\u7684\u4E2D\u7387",
            data: last14.map(function(d) {
              return Math.round(d.rate3 * 10) / 10;
            }),
            backgroundColor: "rgba(25,118,210,0.45)",
            borderColor: "#1976D2",
            borderWidth: 1,
            borderRadius: 4,
            yAxisID: "y"
          },
          {
            type: "line",
            label: "\u56DE\u53CE\u7387",
            data: last14.map(function(d) {
              return Math.round(d.recovery);
            }),
            borderColor: "#A56A00",
            backgroundColor: "#A56A00",
            borderWidth: 2,
            pointRadius: 3,
            tension: 0.25,
            yAxisID: "y1"
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 0 },
        plugins: {
          legend: { display: true, labels: { font: { size: 10 }, color: "#666", boxWidth: 12 } },
          title: { display: true, text: "\u65E5\u5225 \u7684\u4E2D\u7387\u3068\u56DE\u53CE\u7387 (\u76F4\u8FD114\u65E5)", color: "#666", font: { size: 11 } }
        },
        scales: {
          x: { ticks: { font: { size: 9 }, color: "#999" }, grid: { display: false } },
          y: {
            beginAtZero: true,
            max: 100,
            position: "left",
            title: { display: true, text: "\u7684\u4E2D\u7387%", font: { size: 9 }, color: "#1976D2" },
            ticks: { font: { size: 9 }, color: "#999" },
            grid: { color: "rgba(0,0,0,0.06)" }
          },
          y1: {
            beginAtZero: true,
            position: "right",
            title: { display: true, text: "\u56DE\u53CE\u7387%", font: { size: 9 }, color: "#A56A00" },
            ticks: { font: { size: 9 }, color: "#999" },
            grid: { drawOnChartArea: false }
          }
        }
      }
    });
  }
  _g.calcDailyStats = calcDailyStats;
  _g.renderDailyStats = renderDailyStats;
})();

/* BUILD:REPORTING_DAILY_STATS:END */

// PD-13b: Chart.js 動的 import（成績タブ初表示時のみロード）
//   インターネット切断時はキャッシュ（PD-2 SW cdn-v1）から提供
//   SRI ハッシュは _validateLS の値と同じく PA-3 で計算済の SHA-384
var _chartLoadingPromise = null;
function _loadChartLib(){
  capabilities.refresh('chart');
  if(capabilities.has('chart')) return Promise.resolve();
  if(_chartLoadingPromise) return _chartLoadingPromise;
  _chartLoadingPromise = new Promise(function(resolve, reject){
    var s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js';
    s.integrity = 'sha384-bs/nf9FbdNouRbMiFcrcZfLXYPKiPaGVGplVbv7dLGECccEXDW+S3zjqSKR5ZEaD';
    s.crossOrigin = 'anonymous';
    s.referrerPolicy = 'no-referrer';
    s.async = true;
    s.onload = function(){ console.log('[Chart] loaded'); capabilities.refresh('chart'); resolve(); };
    s.onerror = function(e){
      console.warn('[Chart] load failed', e);
      _chartLoadingPromise = null;   // リトライ可能化
      reject(new Error('Chart.js load failed'));
    };
    document.head.appendChild(s);
  });
  return _chartLoadingPromise;
}


// ===============================================
// SCREEN 5: SETTINGS (REWRITTEN)
// ===============================================
function loadSettings(){
  // 2026-11-20: `||` だと 0 点（購入しない）が既定値の表示に化けるため _parseBetCount で読む
  document.getElementById('setBetCount3').value=String(_parseBetCount(settings.betCount3,10));
  document.getElementById('setBetCount2').value=String(_parseBetCount(settings.betCount2,5));
  var ba = document.getElementById('setBetCountAna');
  if(ba) ba.value=String(Math.min(6,_parseBetCount(settings.betCountAna,3)));
  document.getElementById('setBetMethod').value=settings.betMethod||'auto';
  // X1: EV モード関連の初期化
  var ev = document.getElementById('setEvMode');
  if(ev) ev.value = (settings.evMode===true || settings.evMode==='true') ? 'true' : 'false';
  var em = document.getElementById('setEvMin');
  if(em) em.value = String(settings.evMin || 1.15);
  var kf = document.getElementById('setKellyFrac');
  if(kf) kf.value = String(settings.kellyFrac != null ? settings.kellyFrac : 0.25);   // 2026-11-20: 実際の既定 (TUNING.KELLY.DEFAULT_FRAC) と一致させる
  var br = document.getElementById('setBankroll');
  if(br) br.value = settings.bankroll || 10000;
  // P0-3: KPI モード（保存値があれば反映、なければ balanced）
  var km = document.getElementById('setKpiMode');
  if(km) km.value = settings.kpiMode || 'balanced';
  // P2-1 (Epic 14): 通知許可状態をボタン横に表示
  if(typeof _refreshNotifyStatus === 'function') _refreshNotifyStatus();
  // 2026-11-26: お気に入り選手の締切前通知（分数）の選択を保存値に合わせる
  if(typeof _syncFavNotifyUi === 'function') _syncFavNotifyUi();
  if(typeof _syncFavPushUi === 'function') _syncFavPushUi(true);
  // Epic 18 (P2-7): COI 状態をボタン横に表示
  if(typeof _refreshCOIStatus === 'function') _refreshCOIStatus();
  // Epic 22: 言語 dropdown を現 locale に同期
  var localeSel = document.getElementById('setLocale');
  if(localeSel && typeof getLocale === 'function') localeSel.value = getLocale();

  // F19: RPi URL 設定 UI を撤去（古い localStorage キーがあれば clean up）
  try{ localStorage.removeItem('boatrace_rpi_url'); }catch(_){}

  var dbInfo=document.getElementById('dbInfo');
  var racerCount=Object.keys(racerDB).length;
  var stadiumCount=Object.keys(stadiumDB).length;
  var history = safeParse('boatrace_history', []);
  var historyCount=history.length;
  var withProbs = history.filter(function(h){ return h && h.actual && h.actual.length>0 && Array.isArray(h.mark_probs); });
  // 2026-12-09: 校正に使える履歴の数は、当てはめ (_extractPlattPairs) と同じ決まりで数える（_plattEligibleCount）
  var calibN = (typeof _plattEligibleCount === 'function') ? _plattEligibleCount(history) : 0;
  var lsUsed=0;
  try{for(var k in localStorage) lsUsed+=((localStorage.getItem(k)||'').length*2)}catch(e){}

  // PE-3: データ収集サマリ + 予測モデル学習状況
  var dates = {}; history.forEach(function(h){ if(h && h.date) dates[h.date]=1; });
  var dayCount = Object.keys(dates).length;
  var fStatsN = _featureStats.n;
  var l2Step = l2trainStep;
  var learnedN = Object.keys(l2learnedKeys).length;

  // P1-Q7: localStorage 容量バー — 5MB クォータに対する使用率を可視化
  //   60% で warn 色、80% で alert 色（自動 cleanup を促す）
  var lsRatio = lsUsed / (5 * 1024 * 1024);
  var lsColor = lsRatio >= 0.80 ? '#C62828' : (lsRatio >= 0.60 ? '#E65100' : '#2E7D32');
  var lsBar = '<div style="background:#eee;border-radius:3px;height:8px;overflow:hidden;margin:2px 0">'
            + '<div style="background:'+lsColor+';height:100%;width:'+Math.min(100,lsRatio*100).toFixed(1)+'%"></div></div>';
  dbInfo.innerHTML =
      '<b>📊 ストレージ</b><br>'
    + '選手DB: '+racerCount+'人 / 場DB: '+stadiumCount+'場<br>'
    + '予想履歴: '+historyCount+'件 ('+dayCount+'日分、確率付 '+withProbs.length+'件)<br>'
    + 'localStorage: '+(lsUsed/1024/1024).toFixed(2)+' / 5 MB ('+(lsRatio*100).toFixed(0)+'%)'+lsBar+'<br>'
    + '<b>🧠 予測モデル状態</b><br>'
    // 2026-12-09: 端末の学習 (L2_LR0 = 0) と z-score (ENABLE_ZSCORE = false) は止めてある。止めている間に 0 のままの
    //   数を出すと、壊れているように見える（利用者の画面）。止めている間は、そう書く
    + (L2_LR0 > 0 ? 'L2 学習ステップ: '+l2Step+' (済レース '+learnedN+')<br>' : '端末の学習: 止めています（重みは過去のレースで当てはめた値）<br>')
    + (TUNING.PREDICTION.ENABLE_ZSCORE ? 'rolling stats N: '+fStatsN+' / warmup '+TUNING.PREDICTION.ZSCORE_WARMUP_N+'<br>' : '')
    + '<span id="calibStatus">'+_calibStatusHtml(calibN)+'</span>'
    + '<br><br><b>📡 データソース</b> <span style="font-size:11px;color:var(--text-dim)">(各経路の鮮度を診断)</span>'
    + '<div id="dataSourcesPanel" style="font-size:11px;margin-top:6px">読込中...</div>'
    // 2026-12-08: いま動いているアプリの版（この行は新しい版の JS だけが書く。行が無ければ前の版が動いている）
    + '<div id="appVersionLine" style="font-size:11px;margin-top:8px;color:var(--text-dim)"></div>';
  if(typeof _renderAppVersionLine === 'function') _renderAppVersionLine();

  // D2a (2026-05-17): 各データソースの updated_at を並列 fetch し鮮度可視化
  if(typeof _renderDataSourcesPanel === 'function'){
    _renderDataSourcesPanel();
  }

  // PE-3 + PF-9: 自動再校正 — サンプル充足 & 7 日以上経過なら静かに Worker で再校正
  //   2026-12-09: 充足は、当てはめと同じ決まりの件数 (calibN) で見る。当てはめたら、その場で行を書き直す
  var ageMs = Date.now() - (_plattCoeffs.fittedAt || 0);
  if(calibN >= TUNING.PREDICTION.PLATT_MIN_SAMPLES && ageMs > 7*86400000 && typeof _refitPlattCoeffs === 'function'){
    _refitPlattCoeffs(history).then(function(fitted){
      if(fitted){
        console.log('[Platt] auto-refit a='+fitted.a.toFixed(3)+' b='+fitted.b.toFixed(3)+' n='+fitted.n);
        // 件数は、書き直す時の履歴で数え直す（当てはめの間に履歴が変わる・画面が描き直されることがある）
        var el = document.getElementById('calibStatus');
        if(el) el.innerHTML = _calibStatusHtml(_plattEligibleCount(safeParse('boatrace_history', [])));
      }
    }).catch(function(e){ console.warn('[Platt] refit failed:', e); });
  }
}

// 2026-12-09: 設定の「確率の校正」の行。当てはめた値と、校正に使える履歴の件数（当てはめと同じ決まりで数えた数）を出す。
//   従来は「確率の付いた履歴」の件数で「✓ 自動再校正条件を満たしています」と出し、実際には当てはめない（n=0 のまま）ことがあった
function _calibStatusHtml(calibN){
  var min = TUNING.PREDICTION.PLATT_MIN_SAMPLES;
  var c = _plattCoeffs || {};
  var head = '確率の校正: ' + (c.fittedAt
    ? 'a='+Number(c.a).toFixed(2)+' b='+Number(c.b).toFixed(2)+'（'+Math.floor((Date.now()-c.fittedAt)/86400000)+'日前に当てはめ・n='+(c.n||0)+'）'
    : 'まだ当てはめていません');
  var tail = calibN >= min
    ? '<span class="c-success">✓ 校正に使える履歴 '+calibN+' 件（'+min+' 件以上で当てはめます）</span>'
    : '<span style="color:var(--text-dim)">校正に使える履歴 '+calibN+' / '+min+' 件（結果の後に作った予想・前の版の予想は使いません）</span>';
  return head + '<br>' + tail;
}

// 2026-12-08: 設定の「アプリの版」。index.html が読んだ版 (?v=) と、service worker の版を並べて出す。
//   2 つが違う間は、まだ入れ替えの途中（次に開いた時か、右上の「更新」で入れ替わる）。
function _renderAppVersionLine(){
  var el = document.getElementById('appVersionLine');
  if(!el) return;
  var pageVer = _pageVer();
  var show = function(swVer){
    var same = !swVer || swVer === pageVer;
    el.textContent = '🧩 アプリの版: ' + (pageVer || '不明')
      + (swVer ? '（控え: ' + swVer + '）' : '')
      + (same ? '' : ' ← 入れ替え中。もう一度開き直すか、右上の「更新」を押してください');
  };
  show('');
  _swAskVer(navigator.serviceWorker && navigator.serviceWorker.controller, 3000, function(v){ if(v) show(v); });
}

// 2026-12-16: 設定の「データソース」の 1 行の色を決める（時刻は引数で受ける）。
//   programs(出走表)は朝に 1 日 1 回取る日次データなので、「何時間前か」で決めると夕方には必ず赤になっていた
//   （利用者の画面: 18:03 に「05:01（13時間前）」が赤）。日次の経路 (daily) は、取得時刻の JST の日付で決める:
//   今日 = 🟢 / 前日で今が JST 8 時前（夜中・朝の切替待ち）= 🟠 / それ以外 = 🔴。ほかの経路は従来の「分」の基準。
//   返り値: null = 時刻が読めない、それ以外 = { color, icon, min, d }
function _jstYmdOfMs(ms){
  var d = new Date(ms + 9*3600000);
  return d.getUTCFullYear()*10000 + (d.getUTCMonth()+1)*100 + d.getUTCDate();
}
function _dataSourceAgeState(ts, src, nowMs){
  var d = new Date(ts);
  var t = d.getTime();
  if(isNaN(t)) return null;
  var min = Math.floor((nowMs - t) / 60000);
  var level;
  if(src && src.daily){
    var today = _jstYmdOfMs(nowMs);
    var day = _jstYmdOfMs(t);
    var yesterday = _jstYmdOfMs(nowMs - 86400000);
    var nowHourJst = new Date(nowMs + 9*3600000).getUTCHours();
    if(day >= today) level = 0;
    else if(day === yesterday && nowHourJst < 8) level = 1;
    else level = 2;
  } else {
    level = min <= src.warn ? 0 : (min <= src.bad ? 1 : 2);
  }
  var color = ['#2E7D32', '#E65100', '#C62828'][level];
  var icon  = ['🟢', '🟠', '🔴'][level];
  // 予備経路は主経路(Worker)が生きていれば赤でも実害がないため、警告色をグレーに落とす
  if(src && src.fallback && level === 2){ color = '#9E9E9E'; icon = '⚪'; }
  return { color: color, icon: icon, min: min, d: d };
}

// D2a (2026-05-17): データソースの鮮度を並列 fetch して可視化
//   設定画面 → dataSourcesPanel に書込
function _renderDataSourcesPanel(){
  var panel = document.getElementById('dataSourcesPanel');
  if(!panel) return;
  // 2026-07-03: しきい値をソース別に。programs(出走表)は日次データで朝確定後は
  //   変わらないため 30 分基準だと常に赤=誤警報だった。previews/results は
  //   ライブ経路なので従来の 10/30 分を維持。openapi/ローカルはフォールバック
  //   (Worker が緑なら赤でも実害なし)であることをラベルで明示する。
  var sources = [
    { key: 'worker_previews',   label: 'Worker /api/previews',    url: WORKER_BASE + '/api/previews?_=' + Date.now(), warn: 10, bad: 30 },
    { key: 'worker_programs',   label: 'Worker /api/programs',    url: WORKER_BASE + '/api/programs?_=' + Date.now(), daily: true },
    { key: 'worker_results',    label: 'Worker /api/results',     url: WORKER_BASE + '/api/results?_=' + Date.now(), warn: 10, bad: 30 },
    { key: 'openapi_previews',  label: 'openapi previews ※予備',  url: 'https://boatraceopenapi.github.io/previews/v2/today.json?_=' + Date.now(), warn: 10, bad: 30, fallback: true },
    { key: 'local_previews',    label: 'ローカル data/previews ※予備', url: 'data/previews/today.json?_=' + Date.now(), warn: 10, bad: 30, fallback: true },
  ];
  function ageStr(ts, src){
    if(!ts) return '取得失敗';
    var st = _dataSourceAgeState(ts, src, Date.now());
    if(!st) return '時刻不正';
    var d = st.d, min = st.min, color = st.color, icon = st.icon;
    var hh = String(d.getHours()).padStart(2,'0');
    var mm = String(d.getMinutes()).padStart(2,'0');
    var ageTxt = min >= 60 ? (Math.floor(min/60) + '時間前') : (min + '分前');
    return '<span style="color:'+color+'">'+icon+' '+hh+':'+mm+' ('+ageTxt+')</span>';
  }
  Promise.all(sources.map(function(s){
    return fetch(s.url, { cache:'no-store' })
      .then(function(r){
        // D9 (2026-05-17): Last-Modified を fallback として保持。
        //   openapi (boatraceopenapi.github.io) は JSON に updated_at が無く、
        //   GitHub Pages の Last-Modified ヘッダが事実上の鮮度指標。
        var lm = r.headers.get('Last-Modified');
        return r.json().then(function(j){ return { j: j, lastModified: lm }; });
      })
      .then(function(o){
        var j = o.j;
        // updated_at: 1) JSON top-level, 2) Worker wrap, 3) HTTP Last-Modified
        var ua = j.updated_at || (j.data && j.data.updated_at) || o.lastModified;
        return { label: s.label, ts: ua, ok: true };
      })
      .catch(function(e){ return { label: s.label, ts: null, ok: false, err: String(e).slice(0,40),
                                   warn: s.warn, bad: s.bad, fallback: s.fallback }; });
  })).then(function(rows){
    var html = '<div style="display:grid;grid-template-columns:auto auto;gap:4px 12px">';
    rows.forEach(function(r, i){
      var s = sources[i];
      html += '<div style="font-family:monospace">'+escText(r.label)+':</div>';
      html += '<div>'+ageStr(r.ts, s)+'</div>';
    });
    html += '</div>';
    html += '<div style="font-size:11px;color:var(--text-dim);margin-top:6px">'
         + 'previews/results は 🟢≤10分/🟠≤30分/🔴>30分。programs(出走表)は1日1回の更新のため'
         + ' 今日取得なら🟢（朝8時までの前日分は🟠）。※予備 は Worker が緑なら ⚪(停止中)でも動作に影響なし。'
         + '</div>';
    panel.innerHTML = html;
  }).catch(function(){
    panel.innerHTML = '<span style="color:#C62828">鮮度取得失敗</span>';
  });
}

// PE-3: 履歴を CSV エクスポート（バックテスト解析用）
function exportHistoryCSV(){
  var history = safeParse('boatrace_history', []);
  if(!history.length){ alert('履歴がありません'); return; }
  var rows = ['date,stadium,race,raceType,winner_actual,p1,p2,p3,p4,p5,p6,trifecta_hit,exacta_hit,payout3,payout2'];
  history.forEach(function(h){
    if(!h || !Array.isArray(h.mark_probs)) return;
    var probs = {};
    h.mark_probs.forEach(function(mp){ probs[mp.boat] = mp.prob; });
    var winner = (h.actual && h.actual[0]) || '';
    rows.push([
      h.date||'', h.stadium||'', h.race||'', h.raceType||'', winner,
      (probs[1]||0).toFixed(4), (probs[2]||0).toFixed(4), (probs[3]||0).toFixed(4),
      (probs[4]||0).toFixed(4), (probs[5]||0).toFixed(4), (probs[6]||0).toFixed(4),
      h.trifecta_hit?1:0, h.exacta_hit?1:0, h.payout3||0, h.payout2||0
    ].join(','));
  });
  var blob = new Blob([rows.join('\n')], {type:'text/csv;charset=utf-8'});
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url; a.download = 'boatrace_history_'+jstYmd(0)+'.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
  alert('CSV をダウンロードしました ('+(rows.length-1)+'件)');
}

// PE-3: forward-chain backtest を即時実行して結果表示
function runForwardChainNow(){
  var history = safeParse('boatrace_history', []);
  var result = runForwardChainBacktest(history, {warmupRaces: 30});
  if(result.evaluatedSamples === 0){
    alert('評価可能なサンプルがありません\n('+result.totalSamples+'件中、warmup '+result.warmupSkipped+'件スキップ後 0)');
    return;
  }
  alert('Forward-Chain Backtest:\n'
    + '評価サンプル: '+result.evaluatedSamples+' / 総 '+result.totalSamples+'\n'
    + '  warmup スキップ: '+result.warmupSkipped+'\n'
    + 'Log Loss: '+result.logLoss.toFixed(4)+'\n'
    + 'Brier:    '+result.brier.toFixed(4)+'\n'
    + 'ECE:      '+(result.ece*100).toFixed(2)+'%\n\n'
    + result.note);
}

function saveSetting(key,val){settings[key]=val; safeSet('boatrace_settings', settings)}   // P3 L-05
function clearCache(){var keys=[];for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k&&k.startsWith('bc_'))keys.push(k)}keys.forEach(function(k){localStorage.removeItem(k)});alert('キャッシュをクリアしました ('+keys.length+'件)')}
// PD-10: 破壊操作は二段確認（confirm + DELETE 入力）でフールプルーフ
function _confirmDestructive(actionLabel){
  if(!confirm(actionLabel+'\n\nこの操作は取り消せません。本当に実行しますか?')) return false;
  var ans = prompt('確認のため "DELETE" と入力してください\n（キャンセルすると中止）', '');
  if(ans !== 'DELETE'){
    alert('入力が一致しないため中止しました');
    return false;
  }
  return true;
}
function clearHistory(){
  // B14 (2026-05-16): 旧仕様は LS 削除のみで再描画せず、画面に古い render が残り
  //   「削除されない」とユーザが誤認していた。rebuildDB と同様に location.reload()
  //   で完全リフレッシュ。また migration flag / corrupt backup も同時掃除し、
  //   完全クリーン状態から再起動する。
  if(_confirmDestructive('成績履歴を全て削除しますか?')){
    try { localStorage.removeItem('boatrace_history'); } catch(_){}
    // 関連 key も掃除（2026-12-13: 日ごとの合計 boatrace_daily も。残すと日別に消したはずの日が出る）
    try { localStorage.removeItem('boatrace_daily'); } catch(_){}
    try { localStorage.removeItem('boatrace_history_migrated_v21'); } catch(_){}
    try {
      // corrupt backup の掃除
      var _toRm = [];
      for(var i=0;i<localStorage.length;i++){
        var k = localStorage.key(i);
        if(k && k.indexOf('boatrace_history__corrupt_') >= 0) _toRm.push(k);
      }
      _toRm.forEach(function(k){ try { localStorage.removeItem(k); } catch(_){} });
    } catch(_){}
    alert('履歴を削除しました。画面を再読込します。');
    location.reload();
  }
}
function rebuildDB(){
  if(_confirmDestructive('選手/場/対戦DBを再構築しますか?')){
    localStorage.removeItem('boatrace_racerDB');
    localStorage.removeItem('boatrace_stadiumDB');
    localStorage.removeItem('boatrace_pairwiseDB');
    // 2026-12-08: 「入れ済み」の印も消す（残すと、作り直した DB に今日の結果・展示が入らない）
    localStorage.removeItem('boatrace_db_applied');
    localStorage.removeItem('boatrace_learn_applied');
    location.reload();
  }
}
function resetWeights(){
  // PD-10: 二段確認（学習データ消失は致命的のため）
  if(_confirmDestructive('学習重みをリセットしますか?\n（学習済キャッシュとカウンタも一緒にリセット）')){
    try{
      localStorage.removeItem('boatrace_weights');
      localStorage.removeItem('boatrace_learned');   // PB-1
      localStorage.removeItem('boatrace_trainstep'); // PB-2
    }catch(_){}
    l2weights = L2_INIT_WEIGHTS.slice();
    l2learnedKeys = {};
    l2trainStep = 0;
    alert('重みをリセットしました');
  }
}
// PC-6: エラーログ表示・コピー・削除
function _loadErrorLog(){
  try{ var raw=localStorage.getItem('boatrace_errors'); if(!raw) return [];
       var v=JSON.parse(raw); return Array.isArray(v)?v:[]; }
  catch(_){ return []; }
}
function showErrorLog(){
  var buf=_loadErrorLog();
  if(!buf.length){ alert('エラーログは空です'); return; }
  // B15 (2026-05-17): diag_* (診断ログ) を default 非表示にして「エラーが出ている」
  //   誤認を防ぐ。真のエラー (error/reject/warn/worker_error) のみを目立たせ、
  //   診断ログ数は footer に内訳表示。詳細は「コピー」ボタンで JSON 全文を取得可能。
  var errs = [], diags = [];
  buf.forEach(function(e){
    var t = e.type || '';
    if(t.indexOf('diag_') === 0) diags.push(e);
    else errs.push(e);
  });
  if(errs.length === 0){
    var diagSummary = {};
    diags.forEach(function(d){ var t=d.type||'?'; diagSummary[t]=(diagSummary[t]||0)+1; });
    var summaryStr = Object.keys(diagSummary).map(function(k){return k+'='+diagSummary[k];}).join(', ');
    alert('✅ エラーはありません。\n\n（診断ログ '+diags.length+' 件: '+summaryStr+'）\n'
        + '※ 診断ログはアプリ正常動作の点検記録です。気になる場合は「コピー」で全文確認できます。');
    return;
  }
  var lines = errs.slice(-30).map(function(e){
    var head = '['+(e.iso||new Date(e.ts).toISOString()).slice(11,19)+'] '+(e.type||'?')+': '+(e.msg||'');
    if(e.src) head += ' @ '+e.src+':'+(e.line||0);
    if(e.type === 'worker_error'){
      head += ' target='+(e.target||'(none)')+' eventType='+(e.eventType||'?');
    }
    return head;
  });
  var footer = '';
  if(diags.length > 0){
    footer = '\n\n[+'+diags.length+' 件の診断ログ (正常動作の記録) を非表示。詳細は「コピー」ボタンで確認可]';
  }
  alert('⚠ エラー '+errs.length+' 件 (直近 '+lines.length+' 件表示):\n\n'+lines.join('\n')+footer);
}
function copyErrorLog(){
  var buf=_loadErrorLog();
  var text=JSON.stringify(buf, null, 2);
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(function(){ alert('クリップボードにコピーしました ('+buf.length+'件)'); },
      function(e){ alert('コピー失敗: '+e); });
  } else {
    // フォールバック: textarea を介した execCommand
    var ta=document.createElement('textarea'); ta.value=text; document.body.appendChild(ta); ta.select();
    try{ document.execCommand('copy'); alert('コピーしました ('+buf.length+'件)'); }
    catch(e){ alert('コピー失敗: '+e); }
    finally{ document.body.removeChild(ta); }
  }
}
function clearErrorLog(){
  if(confirm('エラーログを削除しますか?')){
    try{ localStorage.removeItem('boatrace_errors'); alert('削除しました'); }
    catch(e){ alert('削除失敗: '+e); }
  }
}

// PB-6 + PF-9: Platt scaling 再校正を user 操作から呼び出し（Worker 経由）
async function refitPlattCoefficients(){
  var history = safeParse('boatrace_history', []);
  var withProbs = history.filter(function(h){
    return h.actual && h.actual.length>0 && Array.isArray(h.mark_probs);
  });
  if(withProbs.length < TUNING.PREDICTION.PLATT_MIN_SAMPLES){
    alert('履歴サンプルが不足しています ('+withProbs.length+' / 必要 '+TUNING.PREDICTION.PLATT_MIN_SAMPLES+' 件)\n'
        + 'もう少しレース履歴が貯まってから再校正してください');
    return;
  }
  var result = await _refitPlattCoeffs(history);
  if(!result){
    alert('校正に失敗しました（適格サンプル不足）');
    return;
  }
  alert('校正完了:\n  a = '+result.a.toFixed(3)+'\n  b = '+result.b.toFixed(3)+'\n  サンプル: '+result.n+'\n\n'
      + '次回予想から calibrated 確率が反映されます');
}

// ===============================================
// F19: RPi URL Management 撤去（GitHub Pages のみで運用）
// ===============================================
// (PAT機能撤去 P0-S02: localStorage平文保存はXSSで漏洩可能)
// オッズ更新は cron 側で自動実行されるため PAT 経由 dispatch は不要
// ===============================================

// ===============================================
// レース単位の即時更新（Open API再取得+公式データマージ）
// ===============================================
async function refreshThisRace(){
  if(!currentStadium||!currentRace) return;
  var btn=document.getElementById('oddsRefreshBtn');
  if(btn){btn.disabled=true;btn.textContent='⏳ 更新中...';}

  try{
    _dropOtherDay();
    // Open APIから3つとも最新取得
    var ts='?t='+Date.now();
    var rawPg=await fetchWithFallback(API_BASE+'/programs/v2/today.json'+ts);
    var rawPv=_filterStalePreviews(await fetchWithFallback(API_BASE+'/previews/v2/today.json'+ts));
    var rawRs=await fetchWithFallback(API_BASE+'/results/v2/today.json'+ts);
    if(rawPg) programData=indexByStadiumRace(rawPg,'programs');
    if(rawPv){
      var _pvIdx2=indexPreviews(rawPv);
      previewData=(typeof _mergePreviewIndex==='function')?_mergePreviewIndex(_pvIdx2):_pvIdx2;
    }
    // FIX (2026-08-11): 「🔄 このレースを更新」で確定結果が消える不具合。
    //   全置換すると /result-proxy でオンデマンド取得済みの確定結果（bulk にまだ
    //   無いもの）が失われ、_resLiveTried[key] が true のため再取得もされない。
    //   rt-fix3 の _mergeResultIndex（確定→未確定の巻き戻り禁止 / 払戻の退行禁止）
    //   を通す。previews も同様に縮退防止の _mergePreviewIndex を経由させる。
    if(rawRs){
      resultData=(typeof _mergeResultIndex==='function')
        ? _mergeResultIndex(resultData,indexResults(rawRs))
        : indexResults(rawRs);
    }

    // F19: 自前データを GitHub Pages 経由で取得してマージ
    try{
      var liveResp=await fetch('data/previews/today.json?t='+Date.now());
      if(liveResp.ok){var liveData=await liveResp.json();_applyLiveDataMerge(liveData);}
    }catch(e){}
    try{
      var oddsResp=await fetch('data/odds/today.json?t='+Date.now());
      if(oddsResp.ok){
        var od=await oddsResp.json();
        // rt-fix3 P0-3 (2026-06-27): bulk の全置換 (oddsData=od) を撤去し単調性マージへ。
        //   そのまま代入すると、直前に /odds-proxy で取得した live オッズを GH Pages の
        //   stale bulk で巻き戻していた（_mergeOddsSnapshot が _live_at を温存し、日付も見る）。
        _mergeOddsSnapshot(od);
      }
      // この 1 レースの live オッズも即時取得（throttle/dedupe 済）
      try{ if(typeof _kickOffLiveOddsRefresh==='function') _kickOffLiveOddsRefresh(currentStadium,currentRace); }catch(e){}
    }catch(e){}

    // 2026-12-08: 結果を端末の集計に入れる前に、締切を過ぎたレースの予想を確定させる（_lockDeadlinePredictions）
    //   2026-12-09: 確定できなかった回 (LOCK_NOT_READY) は、結果を端末の集計に入れない
    var _lk = (typeof _lockDeadlinePredictions==='function') ? await _lockDeadlinePredictions() : 0;
    if(resultData && _lk !== LOCK_NOT_READY) updateDBFromResults(resultData,programData);
    updateHistoryWithResults();

    // 現在のレース詳細を再描画
    openRace(currentStadium,currentRace);
    if(btn){btn.textContent='✅ 更新完了';btn.disabled=false;}
    setTimeout(function(){if(btn) btn.textContent='🔄 このレースを更新'},2000);
  }catch(e){
    console.warn('refreshThisRace error:',e);
    if(btn){btn.textContent='🔄 このレースを更新';btn.disabled=false;}
  }
}

// ===============================================
// Odds Refresh (P0-S02: PAT撤去 — クライアントから dispatch しない)
// オッズは Raspberry Pi 上の cron が約3分間隔で自動更新する
// ===============================================
// =============================================================================
// LIVE ODDS via Cloudflare Worker — 「常に最新」を保証する保険ルート
//
// GH Actions / scrape_odds_fast.py が止まっても、PWA が直接 Worker 経由で
// boatrace.jp から実時間オッズを取得する。
//
// アーキテクチャ:
//   PWA → Worker.workers.dev/odds-proxy?type=...&sid=...&rno=...&hd=...
//   Worker → boatrace.jp/owpc/pc/race/{oddstf|odds2tf|odds3t|odds3f|oddsk} (CORS pass-through)
//   PWA で DOMParser でパース → oddsData にマージ → 詳細画面再描画
// =============================================================================
var _LIVE_ODDS_WORKER = 'https://boatrace-scrape-trigger.inotaka1979.workers.dev';
var _liveOddsLastFetched = {};   // {"22-5": ms timestamp} — throttle (30s 同レース)
var _liveOddsInflight = {};      // 重複 fetch 抑止

function _parseWinHtml(html){
  try {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var tbl = doc.querySelector('table.is-w495');
    if(!tbl) return null;
    var odds = {};
    tbl.querySelectorAll('tbody tr').forEach(function(row){
      var tds = row.querySelectorAll('td');
      if(tds.length >= 3){
        var boat = tds[0].textContent.trim();
        var val = tds[2].textContent.trim();
        if(val.indexOf('-')>=0 && val.indexOf('.')>=0) val = val.split('-')[0];
        var v = parseFloat(val);
        if(v > 0) odds[boat] = v;
      }
    });
    return Object.keys(odds).length ? odds : null;
  } catch(e){ return null; }
}

function _parseExactaHtml(html){
  try {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var tables = doc.querySelectorAll('table');
    var target = null;
    for(var i=0;i<tables.length;i++){ if(tables[i].querySelector('td.oddsPoint')){ target = tables[i]; break; } }
    if(!target) return null;
    var odds = {};
    target.querySelectorAll('tbody tr').forEach(function(row){
      var cells = []; for(var c=0;c<row.children.length;c++){ if(row.children[c].tagName === 'TD') cells.push(row.children[c]); }
      if(cells.length !== 12) return;
      for(var col=0; col<6; col++){
        var base = col * 2;
        var ni = parseInt(cells[base].textContent.trim());
        var cv = cells[base+1];
        if(!cv.classList.contains('oddsPoint')) continue;
        var v = parseFloat(cv.textContent.trim());
        var ichi = col + 1;
        if(ichi>=1 && ichi<=6 && ni>=1 && ni<=6 && ichi!==ni && v>0){
          odds[ichi+'-'+ni] = v;
        }
      }
    });
    return Object.keys(odds).length ? odds : null;
  } catch(e){ return null; }
}

function _parseTrifectaHtml(html){
  try {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var tables = doc.querySelectorAll('table');
    var target = null;
    for(var i=0;i<tables.length;i++){ if(tables[i].querySelector('td.oddsPoint')){ target = tables[i]; break; } }
    if(!target) return null;
    var odds = {};
    var currentSeconds = [null,null,null,null,null,null];
    target.querySelectorAll('tbody tr').forEach(function(row){
      var cells = []; for(var c=0;c<row.children.length;c++){ if(row.children[c].tagName === 'TD') cells.push(row.children[c]); }
      var n = cells.length;
      var stride, offsetSan, offsetOdds, updateSecond;
      if(n === 18){ stride = 3; offsetSan = 1; offsetOdds = 2; updateSecond = true; }
      else if(n === 12){ stride = 2; offsetSan = 0; offsetOdds = 1; updateSecond = false; }
      else return;
      for(var col=0; col<6; col++){
        var base = col * stride;
        if(base + offsetOdds >= n) break;
        if(updateSecond){
          var ni0 = parseInt(cells[base].textContent.trim());
          currentSeconds[col] = isNaN(ni0) ? null : ni0;
        }
        var san = parseInt(cells[base + offsetSan].textContent.trim());
        var cv = cells[base + offsetOdds];
        if(!cv.classList.contains('oddsPoint')) continue;
        var v = parseFloat(cv.textContent.trim());
        var ichi = col + 1;
        var ni = currentSeconds[col];
        if(ni == null || isNaN(san)) continue;
        if(ichi>=1 && ichi<=6 && ni>=1 && ni<=6 && san>=1 && san<=6
           && ichi!==ni && ichi!==san && ni!==san && v>0){
          odds[ichi+'-'+ni+'-'+san] = v;
        }
      }
    });
    return Object.keys(odds).length ? odds : null;
  } catch(e){ return null; }
}

function _todayYyyymmddJST(){
  var d = new Date(Date.now() + 9*3600*1000);
  return d.getUTCFullYear() + ('0'+(d.getUTCMonth()+1)).slice(-2) + ('0'+d.getUTCDate()).slice(-2);
}

// -----------------------------------------------------------------------------
// 2026-12-15: 3連単・2連単のほかの券種のオッズも読む（利用者の依頼）。
//   複勝 = 単勝と同じページ (oddstf) の 2 つ目の表、2連複 = 2連単と同じページ (odds2tf) の 2 つ目の表、
//   3連複 = odds3f、拡連複 = oddsk（この 2 つは詳細画面で開いているレースだけ取る。Worker の type=trio / wide）。
//   表は「行ごとの td の並び {t: 文字, p: oddsPoint か, f: is-fs14 か}」にしてから読む（_oddsTableRows）。
//   読む側 (_oddsQuinellaFromRows / _oddsTrioFromRows / _oddsPlaceFromRows) は DOM を使わない（テストは
//   scripts/tests/test_odds_kinds.js）。公式ページの作りは 2連単・3連単と同じ「番号の欄 + オッズの欄」の組:
//     2連複・拡連複: 列 = 小さい方の艇（1〜）、各組の番号の欄 = 大きい方の艇。行 = 大きい方の艇 2〜6
//     3連複: 3連単と同じ。各グループの先頭行は列ごとに (2番目, 3番目, オッズ)、続く行は (3番目, オッズ)
//   キーは小さい順に '1-2' / '1-2-3'（lab_picks.js の quinella / trio と同じ）。複勝・拡連複は [下限, 上限]。
// -----------------------------------------------------------------------------
function _oddsNum(t){
  var v = parseFloat(String(t == null ? '' : t).replace(/,/g, ''));
  return v > 0 && isFinite(v) ? v : null;
}
// '1.2-1.5' → [1.2, 1.5]。'1.0' → [1.0, 1.0]。読めなければ null
function _oddsRange(t){
  var s = String(t == null ? '' : t).replace(/[\s,]/g, '');
  var m = s.match(/^(\d+(?:\.\d+)?)[-〜~](\d+(?:\.\d+)?)$/);
  if(m){
    var lo = _oddsNum(m[1]), hi = _oddsNum(m[2]);
    return lo && hi && hi >= lo ? [lo, hi] : null;
  }
  if(!/^\d+(?:\.\d+)?$/.test(s)) return null;
  var v = _oddsNum(s);
  return v ? [v, v] : null;
}
function _oddsTableRows(table){
  var rows = [];
  if(!table) return rows;
  table.querySelectorAll('tbody tr').forEach(function(row){
    var cells = [];
    for(var c=0;c<row.children.length;c++){
      var td = row.children[c];
      if(td.tagName !== 'TD') continue;
      cells.push({ t: td.textContent.trim(), p: td.classList.contains('oddsPoint'), f: td.classList.contains('is-fs14') });
    }
    rows.push(cells);
  });
  return rows;
}
// オッズの欄か（oddsPoint の印、無ければ小数の文字）
function _oddsIsPoint(cell){
  return !!cell && (cell.p || /^\d+\.\d/.test(cell.t));
}
// 2連複 (range = false) / 拡連複 (range = true)。{ '1-2': 3.4 } / { '1-2': [1.2, 1.5] }。無ければ null
function _oddsQuinellaFromRows(rows, range){
  var odds = {};
  (rows || []).forEach(function(cells, ri){
    if(!cells.length || cells.length % 2) return;
    for(var col=0; col*2+1 < cells.length; col++){
      var a = col + 1;
      var b = parseInt(cells[col*2].t, 10);
      if(isNaN(b)) b = ri + 2;
      var cv = cells[col*2+1];
      if(!(a >= 1 && a < b && b <= 6) || !_oddsIsPoint(cv)) continue;
      var v = range ? _oddsRange(cv.t) : _oddsNum(cv.t);
      if(v) odds[a + '-' + b] = v;
    }
  });
  return Object.keys(odds).length ? odds : null;
}
// 3連複。{ '1-2-3': 12.3 }。無ければ null
function _oddsTrioFromRows(rows){
  var odds = {};
  var hasFs = (rows || []).some(function(cells){ return cells.some(function(c){ return c.f; }); });
  var cur = [null,null,null,null,null,null];
  (rows || []).forEach(function(cells){
    var n = cells.length;
    if(!n) return;
    var start = hasFs ? cells[0].f : n === 18;
    var stride = start ? 3 : 2;
    if(!start && n % 2) return;
    for(var col=0; col<6 && (col+1)*stride <= n; col++){
      var base = col * stride;
      if(start){ var b0 = parseInt(cells[base].t, 10); cur[col] = isNaN(b0) ? null : b0; }
      var a = col + 1, b = cur[col];
      var c = parseInt(cells[base + stride - 2].t, 10);
      var cv = cells[base + stride - 1];
      if(b == null || isNaN(c) || !(a < b && b < c && c <= 6) || !_oddsIsPoint(cv)) continue;
      var v = _oddsNum(cv.t);
      if(v) odds[a + '-' + b + '-' + c] = v;
    }
  });
  return Object.keys(odds).length ? odds : null;
}
// 複勝。{ '1': [1.0, 1.2] }。各行の 1 つ目の欄 = 艇、3 つ目 = オッズ（単勝の表と同じ並び）。無ければ null
function _oddsPlaceFromRows(rows){
  var odds = {};
  (rows || []).forEach(function(cells){
    if(cells.length < 3) return;
    var boat = parseInt(cells[0].t, 10);
    var v = _oddsRange(cells[2].t);
    if(boat >= 1 && boat <= 6 && v) odds[boat] = v;
  });
  return Object.keys(odds).length ? odds : null;
}
// ページの中のオッズの表（div.table1 の表。無ければ oddsPoint を含む表）
function _oddsTables(doc){
  var t = Array.prototype.slice.call(doc.querySelectorAll('div.table1 table'));
  if(t.length) return t;
  return Array.prototype.slice.call(doc.querySelectorAll('table')).filter(function(x){ return !!x.querySelector('td.oddsPoint'); });
}
function _parsePlaceHtml(html){
  try {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var units = doc.querySelectorAll('div.grid_unit');
    var tbl = units.length >= 2 ? units[1].querySelector('table') : doc.querySelectorAll('table.is-w495')[1];
    return tbl ? _oddsPlaceFromRows(_oddsTableRows(tbl)) : null;
  } catch(e){ return null; }
}
// 2連複（odds2tf の 2 つ目の表）
function _parseQuinellaHtml(html){
  try {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var t = _oddsTables(doc);
    return t.length >= 2 ? _oddsQuinellaFromRows(_oddsTableRows(t[t.length-1]), false) : null;
  } catch(e){ return null; }
}
// 拡連複（oddsk の最後の表）
function _parseWideHtml(html){
  try {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var t = _oddsTables(doc);
    return t.length ? _oddsQuinellaFromRows(_oddsTableRows(t[t.length-1]), true) : null;
  } catch(e){ return null; }
}
// 3連複（odds3f の最後の表）
function _parseTrioHtml(html){
  try {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var t = _oddsTables(doc);
    return t.length ? _oddsTrioFromRows(_oddsTableRows(t[t.length-1])) : null;
  } catch(e){ return null; }
}

// full = true の時は 3連複・拡連複も取る（詳細画面で開いているレース。boatrace.jp への取得を増やしすぎないため）
async function _fetchLiveOddsForRace(sid, rn, full){
  var hd = _todayYyyymmddJST();
  var u = function(type){ return _LIVE_ODDS_WORKER+'/odds-proxy?type='+type+'&sid='+sid+'&rno='+rn+'&hd='+hd; };
  var get = function(type){
    return fetch(u(type)).then(function(r){ return r.ok ? r.text() : null; }).catch(function(){return null;});
  };
  try {
    var [winHtml, exaHtml, triHtml, trioHtml, wideHtml] = await Promise.all([
      get('win'), get('exacta'), get('trifecta'),
      full ? get('trio') : null, full ? get('wide') : null,
    ]);
    var result = { stadium: parseInt(sid), race: parseInt(rn) };
    if(winHtml){
      var w = _parseWinHtml(winHtml); if(w) result.win = w;
      var pl = _parsePlaceHtml(winHtml); if(pl) result.place = pl;
    }
    if(exaHtml){
      var e = _parseExactaHtml(exaHtml); if(e) result.exacta = e;
      var q = _parseQuinellaHtml(exaHtml); if(q) result.quinella = q;
    }
    if(triHtml){ var t = _parseTrifectaHtml(triHtml); if(t) result.trifecta = t; }
    if(trioHtml){ var r3 = _parseTrioHtml(trioHtml); if(r3) result.trio = r3; }
    if(wideHtml){ var wd = _parseWideHtml(wideHtml); if(wd) result.wide = wd; }
    if(!result.win && !result.exacta && !result.trifecta && !result.trio && !result.wide) return null;
    return result;
  } catch(err){
    return null;
  }
}

var _liveOddsLastFull = {};      // {"22-5": true} — 前回の取得で 3連複・拡連複も取ったか
var _liveOddsWantFull = {};      // 取得中に詳細画面で開かれた → 終わったらもう 1 回 (full で) 取る

function _kickOffLiveOddsRefresh(sid, rn, wantFull){
  _dropOtherDay();
  var key = sid + '-' + rn;
  var now = Date.now();
  // 2026-12-15: 詳細画面で開いているレースは、3連複・拡連複も取る（wantFull: 裏ページで 3連複の期待値の買い方を
  //   選んでいる時の、締切前の自動保存から）
  var full = !!wantFull || (currentStadium == sid && currentRace == rn);
  // throttle 30s 同レース（3連複・拡連複を取っていなければ、開いた時は待たない）
  if(_liveOddsLastFetched[key] && now - _liveOddsLastFetched[key] < 30000 && (!full || _liveOddsLastFull[key])) return;
  if(_liveOddsInflight[key]){ if(full) _liveOddsWantFull[key] = true; return; }
  _liveOddsInflight[key] = full ? 'full' : true;

  _fetchLiveOddsForRace(sid, rn, full).then(function(live){
    var wasFull = _liveOddsInflight[key] === 'full';
    _liveOddsInflight[key] = false;
    if(_liveOddsWantFull[key] && !wasFull){
      _liveOddsWantFull[key] = false;
      if(live) setTimeout(function(){ _kickOffLiveOddsRefresh(sid, rn, true); }, 0);
    }
    _liveOddsWantFull[key] = false;
    if(!live){ _oddsNotFound(sid, rn); return; }
    _liveOddsLastFetched[key] = Date.now();
    _liveOddsLastFull[key] = wasFull;

    // oddsData にマージ
    if(!oddsData) oddsData = { updated_at: new Date().toISOString(), odds: [] };
    if(!Array.isArray(oddsData.odds)) oddsData.odds = [];
    // rt-fix2 P0-A: race 単位の live 取得時刻を刻む。
    //   _mergeOddsSnapshot がこれを見て、古い bulk snapshot による巻き戻りから温存する。
    live._live_at = Date.now();
    var idx = -1;
    for(var i=0;i<oddsData.odds.length;i++){
      if(oddsData.odds[i].stadium === parseInt(sid) && oddsData.odds[i].race === parseInt(rn)){ idx = i; break; }
    }
    if(idx >= 0){
      oddsData.odds[idx] = Object.assign({}, oddsData.odds[idx], live);
    } else {
      oddsData.odds.push(live);
    }
    // この race の updated_at を新しく
    oddsData.updated_at = new Date().toISOString();
    oddsLastFetched = Date.now();

    // FIX: 全画面 openRace 再描画 (= predictRace 再実行) は重く
    //   展示 / 展示後予想が flicker するため、auto refresh では DOM を触らない。
    //   silent merge のみ — 次の openRace (タブ切替 / 別レース閲覧後復帰) で
    //   新しいオッズが反映される。即時反映したいユーザは下部の
    //   「オッズ更新」ボタン (refreshOdds, full re-render) を使用。
    //   stale 警告バナーだけは updateOddsUI で消す (DOM 軽量更新)。
    if(currentStadium == sid && currentRace == rn){
      try {
        if(typeof updateOddsUI === 'function') updateOddsUI();
        // FIX: 起動時の stale banner (詳細画面トップ赤バナー) を live fetch 成功後に消す
        var _dw = document.getElementById('detailWeather');
        if(_dw){
          var _staleBanner = _dw.querySelector('div[style*="#D32F2F"]');
          if(_staleBanner) _staleBanner.remove();
        }
        // FIX: 3連単オッズテーブル (detailOdds) も最新値で部分再描画
        //   renderOddsSection は predictRace 不要 (pred 引数未使用) → 軽量
        //   展示・予想 (detailPrediction) は触らない → flicker なし
        var _race = programData && programData[sid] && programData[sid][rn] ? programData[sid][rn] : null;
        var _raceOdds = (typeof getOddsForRace === 'function') ? getOddsForRace(sid, rn) : null;
        var _detailOdds = document.getElementById('detailOdds');
        if(_detailOdds && typeof renderOddsSection === 'function' && _raceOdds){
          _detailOdds.innerHTML = renderOddsSection(sid, rn, _raceOdds, null, _race);
        }
        // rt-fix2 P0-A3: 買い目 (detailPrediction) は openRace 時点の stale オッズで
        //   計算済みのまま。flicker 回避のため自動再描画はせず、ユーザー主導の
        //   再計算ボタンを買い目セクション先頭に 1 つだけ差し込む。
        var _dp = document.getElementById('detailPrediction');
        if(_dp && !document.getElementById('liveOddsRecalcBtn')){
          var _note = document.createElement('div');
          _note.id = 'liveOddsRecalcBtn';
          _note.style.cssText = 'margin:6px 0;padding:8px;background:#1B5E20;border-radius:8px;'+
            'text-align:center;color:#fff;font-size:13px;cursor:pointer';
          _note.setAttribute('role','button');
          _note.setAttribute('tabindex','0');
          _note.textContent = '📈 実時間オッズ取得済 — タップで買い目を再計算';
          _note.onclick = function(){ openRace(sid, rn); };
          _dp.insertBefore(_note, _dp.firstChild);
        }
      } catch(_){}
    }
  }).catch(function(){
    _liveOddsInflight[key] = false;
    _oddsNotFound(sid, rn);
  });
}
// 2026-12-29: 取りに行ったが取れなかった時、「取りに行っています」を出したままにしない
function _oddsNotFound(sid, rn){
  if(currentStadium != sid || currentRace != rn) return;
  var w = document.getElementById('oddsWaiting');
  if(w) w.innerHTML = 'このレースのオッズは、まだ取れていません。<br><span>発売前か、公式のページが混んでいます</span>' +
    '<br><button class="odds-refresh-btn" data-action="refreshOdds">オッズ更新</button>';
}

async function refreshOdds(){
  var btn=document.getElementById('oddsRefreshBtn');
  if(btn){btn.disabled=true;btn.textContent='取得中...';}

  try {
    // Step 1: GH Pages の最新 JSON を fetch (cron が動いていれば 5 分鮮度)
    // rt-fix2 P0-A: 単調性ガード付きマージ (live 取得分を温存)
    var r = await fetch('data/odds/today.json?t='+Date.now());
    if(r.ok){
      _mergeOddsSnapshot(await r.json());
    }

    // Step 2: GH Pages のオッズが古い (>5min) かつ詳細画面表示中なら、
    //   Cloudflare Worker 経由で boatrace.jp から実時間オッズを fetch
    var staleMin = null;
    if(oddsData && oddsData.updated_at){
      var t = Date.parse(oddsData.updated_at);
      if(!isNaN(t)) staleMin = (Date.now() - t) / 60000;
    }
    if(currentStadium && currentRace && (staleMin == null || staleMin >= 5)){
      if(btn) btn.textContent='実時間取得中...';
      var live = await _fetchLiveOddsForRace(currentStadium, currentRace, true);
      if(live){
        if(!oddsData) oddsData = { updated_at: new Date().toISOString(), odds: [] };
        if(!Array.isArray(oddsData.odds)) oddsData.odds = [];
        live._live_at = Date.now();   // rt-fix2 P0-A: 巻き戻り温存マーカー
        var idx = -1;
        for(var i=0;i<oddsData.odds.length;i++){
          if(oddsData.odds[i].stadium === parseInt(currentStadium) && oddsData.odds[i].race === parseInt(currentRace)){ idx = i; break; }
        }
        if(idx >= 0) oddsData.odds[idx] = Object.assign({}, oddsData.odds[idx], live);
        else oddsData.odds.push(live);
        oddsData.updated_at = new Date().toISOString();
        oddsLastFetched = Date.now();
      }
    }

    if(btn){btn.textContent='✅ 更新完了';btn.disabled=false;}
    updateOddsUI();
    // 全 DOM 再描画は manual button のみ実施 (auto-refresh では行わない)
    if(currentStadium && currentRace) openRace(currentStadium, currentRace);
    setTimeout(function(){if(btn) btn.textContent='🔄 オッズ更新'},2000);
  } catch(err){
    if(btn){btn.textContent='🔄 オッズ更新';btn.disabled=false;}
  }
}

function startOddsAutoRefresh(){
  stopOddsAutoRefresh();
  oddsAutoRefreshTimer=setInterval(function(){
    fetch('data/odds/today.json?t='+Date.now())
      .then(function(r){if(r.ok) return r.json();throw new Error('fail')})
      .then(function(d){
        // rt-fix2 P0-A: 無条件全置換をやめ単調性ガード付きマージへ
        //   (詳細画面で取得済みの実時間オッズを stale snapshot で巻き戻さない)
        _mergeOddsSnapshot(d);
        updateOddsUI();
      }).catch(function(){});
  },300000);
}

function stopOddsAutoRefresh(){
  if(oddsAutoRefreshTimer){
    clearInterval(oddsAutoRefreshTimer);
    oddsAutoRefreshTimer=null;
  }
}

function updateOddsUI(){
  var msg=document.getElementById('oddsStaleMsg');
  if(!msg) return;
  // FIX: oddsLastFetched は GitHub Pages からの fetch 時刻であり、
  //   JSON 内部の updated_at (実際のスクレイプ時刻) と区別する必要がある。
  //   cron が止まると fetch は成功しても JSON は何時間も古いオッズになるため、
  //   updated_at からの経過時間で stale を判定する。
  var staleMin = null;
  if(oddsData && oddsData.updated_at){
    var t = Date.parse(oddsData.updated_at);
    if(!isNaN(t)) staleMin = Math.round((Date.now()-t)/60000);
  }
  if(staleMin == null){
    if(!oddsLastFetched){ msg.textContent=''; return; }
    var fetchedMin=Math.round((Date.now()-oddsLastFetched)/60000);
    msg.textContent='('+fetchedMin+'分前)';
    msg.style.color = '';
    return;
  }
  if(staleMin >= 30){
    // 30分以上古いオッズはレース直前の市場と大きく乖離する可能性あり
    var hh = staleMin >= 60 ? Math.floor(staleMin/60)+'時間'+(staleMin%60)+'分' : staleMin+'分';
    msg.textContent='⚠ オッズが '+hh+'前 — 古い可能性あり';
    msg.style.color = '#D32F2F';
    msg.style.fontWeight = '700';
  } else if(staleMin > 0){
    msg.textContent='('+staleMin+'分前)';
    msg.style.color = '';
    msg.style.fontWeight = '';
  } else {
    msg.textContent='(最新)';
    msg.style.color = '';
    msg.style.fontWeight = '';
  }
}

// ===============================================
// INITIALIZATION
// ===============================================
// P0-S02: 旧バージョンで保存された PAT を強制削除（XSS対策）
try{ localStorage.removeItem('boatrace_github_pat'); }catch(_){}

// P0-S03: Service Worker 登録（PWAキャッシュ戦略を有効化）
// PD-3: 新版検出時のトースト + 即時更新フロー
function showUpdateToast(onUpdate){
  // 既存トーストがあれば削除
  var old = document.getElementById('br-update-toast');
  if(old) old.remove();
  var toast = document.createElement('div');
  toast.id = 'br-update-toast';
  toast.setAttribute('role', 'alert');
  toast.setAttribute('aria-live', 'polite');
  toast.style.cssText = 'position:fixed;left:50%;bottom:80px;transform:translateX(-50%);'+
    'background:#1A3A5C;color:#fff;padding:12px 16px;border-radius:8px;'+
    'box-shadow:0 4px 12px rgba(0,0,0,0.25);z-index:9999;font-size:13px;'+
    'display:flex;align-items:center;gap:12px;max-width:90%';
  toast.innerHTML = '<span>新しいバージョンがあります</span>'+
    '<button id="br-update-btn" style="background:#00B4D8;color:#fff;border:none;'+
    'border-radius:4px;padding:6px 12px;font-size:12px;min-height:40px;cursor:pointer">更新</button>'+
    '<button id="br-update-dismiss" aria-label="閉じる" style="background:transparent;'+
    'color:#fff;border:none;font-size:18px;cursor:pointer;padding:0 4px;min-height:40px">×</button>';
  document.body.appendChild(toast);
  document.getElementById('br-update-btn').addEventListener('click', function(){
    toast.remove();
    if(typeof onUpdate === 'function') onUpdate();
  });
  document.getElementById('br-update-dismiss').addEventListener('click', function(){ toast.remove(); });
}

// 2026-12-08: ページの版（index.html の ?v=）と、service worker の版を尋ねる（GET_VERSION。答えが無ければ ''）
function _pageVer(){
  try{ var s=document.querySelector('script[src*="app-critical"]'), m=s&&/[?&]v=([0-9a-f]+)/.exec(s.src); return m?m[1]:''; }catch(_){ return ''; }
}
function _swAskVer(w, ms, cb){
  var done=false, fin=function(v){ if(!done){ done=true; cb(v); } };
  try{
    if(!w || typeof MessageChannel==='undefined') return fin('');
    var ch=new MessageChannel();
    ch.port1.onmessage=function(e){ fin(e.data&&e.data.version?String(e.data.version).replace(/^br-oracle-/,''):''); };
    w.postMessage({type:'GET_VERSION'},[ch.port2]);
  }catch(_){ return fin(''); }
  setTimeout(function(){ fin(''); }, ms);
}
// 2026-12-08: 新しい版の知らせと、画面に戻った時の更新確認（_setupServiceWorker が登録の後に呼ぶ）
function _swWireUpdates(reg, safeUpdate){
  // 画面に戻った時も、新しい版が出ていないか確かめる（5 分に 1 回まで）。iPhone はホーム画面から開いても、多くは
  //   前の画面に戻るだけで読み込み直さないので、起動時と 30 分ごとの確認だけでは替わらなかった
  var updAt = Date.now();
  document.addEventListener('visibilitychange', function(){
    if(document.visibilityState !== 'visible' || Date.now() - updAt < 300000) return;
    updAt = Date.now();
    safeUpdate(reg);
  });
  reg.addEventListener('updatefound', function(){
    var nw = reg.installing;
    if(!nw) return;
    nw.addEventListener('statechange', function(){
      if(nw.state !== 'installed' || !navigator.serviceWorker.controller) return;
      // 動いている JS と同じ版なら知らせない（公開後の 1 回目の起動は、もう新しい版で動いている）。
      //   「更新」は読み直す（新しい service worker は install ですぐ有効になるので、SKIP_WAITING だけでは何も起きなかった）
      _swAskVer(nw, 3000, function(v){
        if(v && v === _pageVer()) return;
        console.log('[SW] new version available');
        showUpdateToast(function(){
          if(typeof window._markSwUpdateRequested === 'function') window._markSwUpdateRequested();
          try{ nw.postMessage({type:'SKIP_WAITING'}); }catch(_){}
          location.reload();
        });
      });
    });
  });
}
// 2026-12-08: 新しい版の service worker に替わった時（controllerchange）の読み直し（_setupServiceWorker が呼ぶ）
function _swWireController(){
  var userTriggered = false, reloadDone = false;
  // このページを開いた時に、もう service worker が付いていたか（= 次に来るのは版の入れ替え）
  var hadController = !!navigator.serviceWorker.controller;
  window._markSwUpdateRequested = function(){ userTriggered = true; };
  navigator.serviceWorker.addEventListener('controllerchange', function(){
    // PI-fix: iOS standalone で SW skipWaiting した場合も自動 reload して新 JS に切替（1 セッション 1 回だけ）。
    // 初めて開いた時（service worker がまだ付いていなかった時）は、install + clients.claim() でも発火するので読み直さない
    //   （初回訪問者の余計な reload と、Lighthouse / VRT テストの誤動作を防ぐ）。
    // 2026-12-08: 版の入れ替えでは、更新の知らせを押さなくても読み直す。ただし、動いている JS（index.html の ?v=）と
    //   同じ版の service worker に替わっただけなら読み直さない（公開後の 1 回目の起動は、もう新しい版の JS で動いている。
    //   sw.js の cacheFirstStatic）。版が分からない時は読み直す。
    if(reloadDone) return;
    if(!userTriggered && !hadController) return;
    _swAskVer(navigator.serviceWorker.controller, 3000, function(v){
      if(reloadDone) return;
      if(!userTriggered && v && v === _pageVer()) return;
      // 1 分以内に読み直したばかりなら、もう読み直さない（繰り返しを防ぐ）。印を残せない時は、押した時だけ読み直す。
      var last = 0;
      try { last = +sessionStorage.getItem('br_sw_reload_at') || 0; } catch(_) {}
      if(Date.now() - last < 60000) return;
      try { sessionStorage.setItem('br_sw_reload_at', String(Date.now())); } catch(_) { if(!userTriggered) return; }
      reloadDone = true;
      console.log('[SW] new controller, reloading');
      location.reload();
    });
  });
}

// PH-3 + PH-4: SW 登録 / 一部 setup を first paint 後に遅延 (TBT 削減)
//   scheduler.postTask があれば 'background' priority で投入
//   フォールバックは setTimeout
function _runIdleTask(fn, delay){
  // 直接 setTimeout fallback も capabilities.runIdle が同等カバー、ただし requestIdleCallback を
  // 含めると 3 ms 単位の遅延が増えるためここは scheduler.postTask または setTimeout の 2 段。
  if(capabilities.has('scheduler_post_task')){
    return scheduler.postTask(fn, {priority:'background'});
  }
  return setTimeout(fn, delay || 0);
}

// PH-3: SW 登録は load 後 + 余裕をもった setTimeout でさらに遅延
//   これにより HTML parse + first paint 期に SW 登録が混入しない
// 2026-12-08: この JS は「版の入れ替えを自分で扱える版」の印。前の版の JS で動いた時の見張り役 (assets/app-guard.min.js) が見る
self.__BR_UPDATE_AWARE = 1;
function _setupServiceWorker(){
  if(!capabilities.has('service_worker')) return;
  // updateViaCache:'none' で sw.js 自体を HTTP cache から外し、
  //   iOS が古い VERSION を見続ける事故を防ぐ
  // D6 (2026-05-17): reg.update() の rejection を catch してエラーログを汚さない。
  //   "Failed to update a ServiceWorker ... unknown error" は GitHub Pages 一時障害や
  //   ネットワーク blip で発生する transient エラーで、アプリ動作には影響しない。
  //   未捕捉だと boatrace_errors に reject 型で記録されてユーザを混乱させる。
  function _safeSwUpdate(reg){
    try {
      var p = reg.update();
      if (p && typeof p.catch === 'function') {
        p.catch(function(err){
          try { console.warn('[SW] update transient error:', err && err.message); } catch(_){}
        });
      }
    } catch(e){ try { console.warn('[SW] update threw:', e && e.message); } catch(_){} }
  }
  navigator.serviceWorker.register('./sw.js', {updateViaCache:'none'})
    .then(function(reg){
      console.log('[SW] registered scope=', reg.scope);
      _runIdleTask(function(){ _safeSwUpdate(reg); }, 100);
      setInterval(function(){ _safeSwUpdate(reg); }, 1800000);
      // Epic 18 (P2-7): URL ?coi=1 が opt-in されている場合のみ COI reload を実施
      try {
        var _coiOptIn = (new URLSearchParams(location.search)).get('coi') === '1';
        if(_coiOptIn && navigator.serviceWorker.controller && !capabilities.has('cross_origin_isolated')
           && !sessionStorage.getItem('_coi_reloaded')){
          sessionStorage.setItem('_coi_reloaded', '1');
          console.log('[SW] coi opt-in: reloading once to activate cross-origin isolation');
          setTimeout(function(){ location.reload(); }, 100);
          return;
        }
      } catch(_){}
      // 2026-12-08: 新しい版の知らせ・画面に戻った時の更新確認は rest（_swWireUpdates）
      if(typeof _swWireUpdates === 'function') _swWireUpdates(reg, _safeSwUpdate);
    })
    .catch(function(err){ console.warn('[SW] register failed', err); });

  // 2026-12-08: 新しい版の service worker に替わった時の読み直しは rest（_swWireController）
  if(typeof _swWireController === 'function') _swWireController();
  navigator.serviceWorker.addEventListener('message', function(e){
    if(e.data && e.data.type === 'NEW_VERSION'){
      console.log('[SW] activated new version:', e.data.version);
    }
  });
}

// PG-6: stadium-card event delegation
// PI-fix: prerendered card は inline onclick も持つ（iOS standalone 防御）。
//   その場合 onclick が先に発火しているので、ここは無視（card.dataset._fired guard）。
function _setupStadiumDelegation(){
  var list = document.getElementById('stadiumList');
  if(!list) return;
  // PI-fix: hasAttribute('onclick') スキップを撤廃 + capture/bubble 両方で
  //   フォールバック。iOS standalone PWA で innerHTML 経由 div の
  //   inline onclick が動かない事象への防御。openStadium は idempotent。
  list.addEventListener('click', function(e){
    var card = e.target.closest('.stadium-card[data-sid]');
    if(!card) return;
    if(e._delegationHandled) return;
    e._delegationHandled = true;
    var sid = card.getAttribute('data-sid');
    if(sid && typeof openStadium === 'function') openStadium(sid);
  });
  document.addEventListener('click', function(e){
    var card = e.target.closest && e.target.closest('.stadium-card[data-sid]');
    if(!card) return;
    if(e._delegationHandled) return;
    e._delegationHandled = true;
    var sid = card.getAttribute('data-sid');
    if(sid && typeof openStadium === 'function') openStadium(sid);
  }, true);
}

// PH-1 + PH-4: 起動 setup を分散
//   1) HTML 解析直後に必須描画のみ (headerDate)
//   2) loadAllData は即時 kickoff (network が CPU 並列なので OK)
//   3) cleanOldData / event delegation / SW 登録 は idle で実行
document.getElementById('headerDate').innerHTML=formatDate();

// PH-5e: LCP/FCP を確実に Good (<2.5s) に固定するため loadAllData を
//   First Contentful Paint より十分後に kickoff
//   (prerender HTML が既に LCP 要素として測定される)
//   100ms 遅延 → defer 直後の同期処理 burst を完全に分離
setTimeout(function(){
  loadAllData().then(function(){
    if(typeof _renderFreshness==='function') _renderFreshness();
    // 設計者A P1: PWA shortcut URL routing
    var routed = false;
    try {
      var qs = new URLSearchParams(location.search || '');
      var tab = qs.get('tab');
      if(tab && /^(stats|settings|backtest)$/.test(tab) && typeof showPage === 'function'){
        showPage(tab);
        routed = true;
      }
    } catch(_){}
    // P0-5: PWA 再起動時のページ復元（shortcut ルーティングが優先）
    if(!routed && typeof _restoreNavState === 'function') _restoreNavState();
    // P2-1 (Epic 14): 注目レースの結果確定を 1 通知に集約
    try { if(typeof _maybeNotifyNewResults === 'function') _maybeNotifyNewResults(); } catch(_){}
  });
}, 100);

// PH-1: 非クリティカル setup は first paint 後の idle に分散
_runIdleTask(function(){
  cleanOldData();
}, 100);
// PI-fix: iOS standalone PWA で scheduler.postTask({priority:'background'}) が
//   loadAllData の重いタスクに starve され、stadium-card のタップが効かなくなる
//   問題を修正。リスナ追加は ~0ms なので同期実行で LCP/FCP に影響しない。
_setupStadiumDelegation();
_runIdleTask(function(){
  // SW 登録は更に load イベント後で遅延
  if(document.readyState === 'complete') _setupServiceWorker();
  else window.addEventListener('load', function(){
    _runIdleTask(_setupServiceWorker, 200);
  }, {once:true});
}, 1500);   // first paint + LCP の後（~1500ms）に SW 登録

// P3 L-18: 全 setInterval を一元管理し、unload 時にクリア
// PD-12: visibilitychange で隠れたタブの polling を停止（バッテリー / ネットワーク節約）
var _managedTimers=[];
var _managedDefs=[];   // {fn, ms, id}
function setManagedInterval(fn, ms){
  var id=setInterval(fn, ms);
  _managedTimers.push(id);
  _managedDefs.push({fn:fn, ms:ms, id:id});
  return id;
}
window.addEventListener('beforeunload', function(){ _managedTimers.forEach(clearInterval); });
// PD-12: 非表示時はタイマーを停止、復帰時に再開
document.addEventListener('visibilitychange', function(){
  if(document.visibilityState === 'hidden'){
    _managedDefs.forEach(function(d){ if(d.id != null){ clearInterval(d.id); d.id = null; } });
  } else {
    _managedDefs.forEach(function(d){
      if(d.id == null){ d.id = setInterval(d.fn, d.ms); _managedTimers.push(d.id); }
    });
    // 復帰時に即時 1 回実行（古い表示を即時更新）
    _managedDefs.forEach(function(d){ try{ d.fn(); }catch(_){ } });
  }
});

// F2: 90秒間隔（旧 300秒）。data/* は CDN キャッシュ + cron 3 分更新なので軽量
// F3: 取得した updated_at から最終更新時刻を追跡し、ヘッダーに「📡 X分前」を表示
var _dataLatestUpdatedAt = 0;   // epoch ms
// 自前 data/* の updated_at が GitHub Pages 反映遅延で昨日のままだと、
// OpenAPI から今日のレースが取れていても表示が「待機中」のまま固定される問題への対策。
// OpenAPI raw に含まれる race_date が今日の場合、その fetch 時刻を fallback として記録する。
var _dataTodayConfirmedAt = 0;  // epoch ms (今日の race_date を確認した時刻)
function _noteUpdatedAt(iso){
  if(!iso) return;
  var t = Date.parse(iso);
  if(Number.isFinite(t) && t > _dataLatestUpdatedAt) _dataLatestUpdatedAt = t;
}
function _noteTodayDataFromRaw(raw, key){
  // OpenAPI raw（programs / previews / results）の先頭レコードの race_date を確認し、
  // 今日 (JST) と一致すれば今日のデータが取れていると判定して fallback 時刻を更新
  if(!raw) return;
  var arr = key && raw[key];
  if(!Array.isArray(arr) || !arr.length) return;
  var rd = arr[0].race_date;
  if(!rd) return;
  // race_date は "20260506" or "2026-05-06" の両形式を許容
  var s = String(rd).replace(/-/g,'');
  if(s.length !== 8) return;
  var dataIso = s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6,8);
  var todayJst = new Date(Date.now()+9*3600000).toISOString().slice(0,10);
  if(dataIso === todayJst) _dataTodayConfirmedAt = Date.now();
}
// _renderFreshness は src/reporting/status_banner.js に移動 (Phase 2d)
// → BUILD:REPORTING_STATUS_BANNER bundle 経由で globalThis に export 済
setManagedInterval(_renderFreshness, 10000);   // 10秒ごとに表示更新
// rt-fix3 P0-6 (2026-06-27): Worker 死活を 5 分毎に検知（起動直後に 1 回 + 以降 5 分間隔）。
if(typeof _probeWorkerHealth==='function'){
  setManagedInterval(_probeWorkerHealth, 300000);
  setTimeout(function(){ try{ _probeWorkerHealth(); }catch(_){} }, 3000);
}

// rt-fix2 P0-A (2026-06-11): オッズ snapshot の単調性ガード付きマージ。
//   従来は 90秒/300秒 poll が `oddsData = 取得JSON` と無条件全置換していたため、
//   /odds-proxy で取得した実時間オッズ (race 単位 _live_at 付き) が最大 90 秒後に
//   数時間前の GitHub Pages snapshot で巻き戻されていた。
//   ルール: (1) snapshot が現 oddsData より古ければ捨てる
//          (2) 採用時も _live_at が snapshot より新しいレースは温存
//          (3) 対象日 (race_date) が今日でなければ捨てる（_isOtherDay）
function _mergeOddsSnapshot(snap){
  _dropOtherDay();
  if(!snap || !Array.isArray(snap.odds) || _isOtherDay(snap)) return;   // 2026-12-29: 前の日のオッズは入れない（中身の日付で見る）
  if(!oddsData || !Array.isArray(oddsData.odds) || !oddsData.odds.length){
    oddsData = snap; oddsLastFetched = Date.now(); return;
  }
  var curT = Date.parse(oddsData.updated_at || 0) || 0;
  var newT = Date.parse(snap.updated_at || 0) || 0;
  if(newT < curT) return;   // 古い snapshot で巻き戻さない
  var keep = {};
  oddsData.odds.forEach(function(o){
    if(o && o._live_at && o._live_at > newT) keep[o.stadium + '-' + o.race] = o;
  });
  var merged = snap.odds.map(function(o){
    var k = o.stadium + '-' + o.race;
    return keep[k] ? keep[k] : o;
  });
  Object.keys(keep).forEach(function(k){
    var found = merged.some(function(o){ return (o.stadium + '-' + o.race) === k; });
    if(!found) merged.push(keep[k]);
  });
  oddsData = { updated_at: snap.updated_at, scrape_stats: snap.scrape_stats, odds: merged };
  oddsLastFetched = Date.now();
}

// rt-fix2 P0-D (2026-06-11): previewData の展示退行防止マージ。
//   Worker の live 縮退パス (_source:'live') は exhibition merge 無しの素 openapi を
//   返すため、90秒毎の全置換で「展示が出たり消えたり」していた。
//   レース単位で展示タイム保有艇数を比較し、新データの方が貧しければ旧を温存する。
function _previewRichness(p){
  if(!p || !p.boats) return 0;
  var bs = p.boats;
  if(!Array.isArray(bs)) bs = Object.keys(bs).map(function(k){ return bs[k]; });
  var n = 0;
  bs.forEach(function(b){ if(b && (b.racer_exhibition_time || 0) > 0) n++; });
  return n;
}
function _mergePreviewIndex(newIdx){
  if(!newIdx) return previewData;
  if(!previewData) return newIdx;
  for(var sid in newIdx){
    for(var rn in newIdx[sid]){
      var op = previewData[sid] && previewData[sid][rn];
      if(op && _previewRichness(op) > _previewRichness(newIdx[sid][rn])){
        newIdx[sid][rn] = op;
      }
    }
  }
  // 2026-11-20: 新しい応答に無いレースも、表示済みの展示を残す。_filterStalePreviews は展示も気象も無い
  //   レースを除外し、古い日付の応答なら全件除外するため、従来は「新しい応答に無い = 表示済みの展示ごと
  //   消える」になっていた（2026-11-20 鳴門: Worker の base 書込と展示スクレイプの間に poll が当たると、
  //   出ていた展示が消えた）。前日のデータを持ち越さないよう、今日の番組表にあるレースだけ残す。
  for(var osid in previewData){
    for(var orn in previewData[osid]){
      if(newIdx[osid] && newIdx[osid][orn]) continue;
      var keep = previewData[osid][orn];
      if(!_previewRichness(keep)) continue;
      if(programData && !(programData[osid] && programData[osid][orn])) continue;
      if(!newIdx[osid]) newIdx[osid] = {};
      newIdx[osid][orn] = keep;
    }
  }
  // 2026-11-29: 欠場の印 (racer_absent) は、新しい応答に無くても残す（今日の行だけ。公式で欠場が取り消される
  //   ことは無い）。/beforeinfo-proxy から先に届いた印が、次の一括取得（Worker の KV にまだ印が無い）で
  //   消えて、予想に欠場の艇が戻るのを防ぐ。
  var tIso = _todayIsoDate();
  for(var asid in previewData){
    for(var arn in previewData[asid]){
      var ao = previewData[asid][arn];
      if(!tIso || !ao || !ao.boats || ao.race_date !== tIso) continue;
      var an = newIdx[asid] && newIdx[asid][arn];
      if(an === ao) continue;
      for(var abn in ao.boats){
        if(!ao.boats[abn] || !ao.boats[abn].racer_absent) continue;
        if(!an){
          // 新しい応答に無いレース: 今日の番組表にあれば、印の付いた行ごと残す
          if(programData && !(programData[asid] && programData[asid][arn])) break;
          if(!newIdx[asid]) newIdx[asid] = {};
          newIdx[asid][arn] = ao;
          break;
        }
        if(an.race_date && an.race_date !== tIso) break;
        if(!an.boats) an.boats = {};
        if(!an.boats[abn]) an.boats[abn] = {racer_boat_number: parseInt(abn)};
        an.boats[abn].racer_absent = true;
      }
    }
  }
  return newIdx;
}

// rt-fix2 P0-B: 前回 auto-render 時のデータ世代 (無変化なら再描画しない)
var _lastAutoRenderKey = '';

setManagedInterval(async function(){
  try{
    var t=Date.now();
    // rt-fix P1-4 (2026-06-04): programs/previews/results/odds/local-previews を並列 fetch。
    //   従来は直列 await で、Worker 沈黙時に各 4-8s 待ちが累積し 1 周が 24s+ に
    //   膨らんでレース直前の体感が死んでいた。Promise.allSettled で最悪 ~8s に短縮。
    var _localOdds=fetch('data/odds/today.json?t='+t).then(function(o){return o.ok?o.json():null;}).catch(function(){return null;});
    var _localPv=fetch('data/previews/today.json?t='+t).then(function(p){return p.ok?p.json():null;}).catch(function(){return null;});
    var _settled=await Promise.allSettled([
      fetchWithFallback(API_BASE+'/programs/v2/today.json?_='+t),
      fetchWithFallback(API_BASE+'/previews/v2/today.json?_='+t),
      fetchWithFallback(API_BASE+'/results/v2/today.json?_='+t),
      _localOdds,
      _localPv
    ]);
    function _val(i){ return _settled[i].status==='fulfilled'?_settled[i].value:null; }
    _dropOtherDay();
    var rawP=_val(0);
    if(rawP){ programData=indexByStadiumRace(rawP,'programs'); _noteUpdatedAt(rawP.updated_at); _noteTodayDataFromRaw(rawP,'programs'); }
    var rawPv=_filterStalePreviews(_val(1));
    // rt-fix2 P0-D: 全置換ではなく展示退行防止マージ (live 縮退の素データで上書きしない)
    if(rawPv){ previewData=_mergePreviewIndex(indexPreviews(rawPv)); _noteUpdatedAt(rawPv.updated_at); _noteTodayDataFromRaw(rawPv,'previews'); }
    var rawR=_val(2);
    if(rawR){
      if(typeof _applyResultsRaw==='function') await _applyResultsRaw(rawR);
    }
    // 2026-06-29/30: bulk が間引き/無料枠で止まっても、締切超過の結果/払戻 + 展示窓内の
    //   展示情報の取りこぼしを古い/近い順に最大6件ずつオンデマンド補完(背景で drain)。
    if(typeof _sweepMissing === 'function') _sweepMissing(6);
    var od=_val(3);
    // rt-fix2 P0-A: 無条件全置換 (oddsData=od) をやめ単調性ガード付きマージへ
    if(od){ _mergeOddsSnapshot(od); _noteUpdatedAt(od.updated_at); }
    // F5: 自前 previews を merge して finished/result を反映
    // D4a: local が 20 分以上古い場合は skip (Worker の方が新しい)
    var pd=_val(4);
    if(pd){
      if(_shouldApplyLocalMerge(pd)) _applyLiveDataMerge(pd);
      _noteUpdatedAt(pd.updated_at);
    }
    // B12 (2026-05-16): 日中に新たに終了したレースを history に backfill。
    //   旧仕様は _backfillTodayPredictions を初回 load + 「更新」ボタン押下時のみ
    //   実行していたため、ユーザがアプリを開きっぱなしだと成績トラッカーが
    //   「本日 判定済 = 0」または「昨日のまま」になる問題があった。
    //   90秒毎の auto refresh で新規 finished race を毎回 backfill し、
    //   成績タブが active なら即時再描画する。
    if(typeof _backfillTodayPredictions === 'function' && programData && resultData){
      try {
        await _backfillTodayPredictions();
        if(typeof updateHistoryWithResults === 'function') updateHistoryWithResults();
        // 2026-12-15: 締切を過ぎたレースを、サーバーの控えのオッズで、選んだ買い方の組にする（lab_picks.js。1 分に 1 回まで）
        if(typeof _labArchivePass === 'function') await _labArchivePass();
        var statsPage = document.getElementById('pageStats');
        if(statsPage && statsPage.classList.contains('active') && typeof renderStats === 'function'){
          renderStats();
          if(typeof renderStatsChart === 'function') renderStatsChart();
        }
      } catch(e){ console.warn('auto-backfill error:', e); }
    }
    // rt-fix2 P0-B (2026-06-11): poll で更新したデータを表示中ページの DOM へ反映。
    //   従来はメモリ更新のみで、トップ/レース一覧は suspend 前の表示のまま
    //   「鮮度バッジは緑なのに中身が古い」という UX 矛盾が起きていた
    //   (visibilitychange 復帰時はこの poll 関数が即時 1 回呼ばれるため復帰も対象)。
    //   データ世代が前回 render と同じ時はスキップし、無駄な再描画を避ける。
    //   pageDetail は openRace 全再描画が flicker するため除外
    //   (オッズ表は _kickOffLiveOddsRefresh / updateOddsUI が部分更新する)。
    try{
      // 2026-08-11 FIX: bulk の updated_at だけだとオンデマンド到着で再描画されない。
      //   _dRev を混ぜ、実際にデータが良くなったときは必ず再描画する。
      var _rk=(rawP&&rawP.updated_at||'')+'|'+(rawPv&&rawPv.updated_at||'')+'|'+
              (rawR&&rawR.updated_at||'')+'|'+(oddsData&&oddsData.updated_at||'')+'|'+_dRev;
      if(_rk!==_lastAutoRenderKey){
        _lastAutoRenderKey=_rk;
        var _pg=document.querySelector('.page.active');
        if(_pg && _pg.id==='pageTop' && typeof renderStadiums==='function'){
          renderStadiums();
        } else if(_pg && _pg.id==='pageRaces' && currentStadium && typeof openStadium==='function'){
          var _sy=window.scrollY;
          openStadium(currentStadium);
          window.scrollTo(0,_sy);
        }
      }
    }catch(e){}
    // 2026-12-01: 集計 (formDB) が古い・まだ無い時は取り直す（古い時は 60 分に 1 回まで、無い時は 5 分後から。開いたままの端末のため）
    try{ if(typeof _refreshFormDBIfStale==='function') _refreshFormDBIfStale(); }catch(e){}
    // 2026-11-20: 全場の締切間近のレースの予想を締切前に保存（事後生成を減らす）
    try{ if(typeof _autoSavePreClosePredictions==='function') _autoSavePreClosePredictions(); }catch(e){}
    // 2026-12-29: 前の日までの行の結果（1 日 3 回まで。開いたまま日付が変わった時・1 回で取り切れなかった時）
    try{ if(typeof _judgePastResults==='function') _judgePastResults(); }catch(e){}
    // rt-fix3 P0-1 (2026-06-27): 一覧/詳細を閲覧中は、締切が近づくレースの live オッズを
    //   90 秒毎に継続取得する（openStadium 時の 1 回だけでは閲覧中に締切が近づくレースを
    //   取りこぼす）。_prefetchLiveOddsForUpcoming 内で 400ms stagger + 30s throttle 済。
    try{
      var _apg=document.querySelector('.page.active');
      if(_apg && (_apg.id==='pageRaces'||_apg.id==='pageDetail') && currentStadium
         && typeof _prefetchLiveOddsForUpcoming==='function'){
        _prefetchLiveOddsForUpcoming(currentStadium);
      }
    }catch(e){}
    // rt-fix3 P0-5 (2026-06-27): データ世代が大きく停滞したら自動復旧。
    //   Worker cron / KV が静かに止まると /api/* が stale を返し続け、誰も気付けない。
    //   データ世代が 25 分以上古い場合のみ、Worker /api/refresh-now を 5 分 1 回まで
    //   叩いて KV 再生成を促す（refreshAll は KV write + scrape を伴うため必ずレート制限）。
    //   programs/previews/results の cache-bust 再取得は本 poll の ?_= で既に毎回実施済。
    try{
      // rt-fix3 fix: データ世代は updated_at(_dataLatestUpdatedAt) のみで判定する。
      //   旧実装は Math.max(_dataLatestUpdatedAt, _dataTodayConfirmedAt) だったが、
      //   _dataTodayConfirmedAt は「今日のデータを確認した壁時計時刻(≒now)」のため
      //   (now-_gen)≒0 となり 25 分判定が永久に発火せず、自己復旧トリガが死んでいた。
      var _gen=_dataLatestUpdatedAt||0;
      if(_gen && (Date.now()-_gen)/60000 >= 25){
        var _le=globalThis._lastEscalateAt||0;
        if(Date.now()-_le >= 300000){
          globalThis._lastEscalateAt=Date.now();
          try{ fetch((globalThis.WORKER_BASE||'')+'/api/refresh-now',{cache:'no-store'}).catch(function(){}); }catch(e){}
        }
      }
    }catch(e){}
    _renderFreshness();
  }catch(e){console.warn('Auto refresh error:',e)}
}, 90000);   // F2: 90 秒
