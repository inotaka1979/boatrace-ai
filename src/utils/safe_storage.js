// PE-4 (PC-7 Step 2): safe_storage モジュール
//
// localStorage の安全 parse / set / スキーマバリデーションを提供する。
// build/build.mjs によって IIFE bundle され index.html の
// <!-- BUILD:SAFE_STORAGE:START --> ... <!-- BUILD:SAFE_STORAGE:END --> 領域に
// 注入される。
//
// 注入後、以下の関数 / 変数がグローバルスコープに公開される（onclick handler 互換のため）:
//   _validateLS / _bootParseLS / safeParse / safeSet / reportError
//
// 設計原則:
//   - 識別子は globalThis.* に明示的に export してインライン script から参照可能に
//   - 副作用なし（このモジュールが読まれた時点では何もしない、関数呼出時のみ動作）

'use strict';

// v2 (2026-05-24): 12 → 24 / v3 (2026-11-30): 26 / v4 (2026-12-01): 1,144 / v5 (2026-12-03): 1,468（= features.js の L2_DIM）
const FEATURE_DIM = 1468;
const ERROR_BUF_MAX = 100;

// P1-C3: localStorage キー正規一覧（参照用カタログ）
//   既存 literal 散在は段階移行。新規コードはこの定数経由で参照すること。
//   schema migration / 容量監視 / cleanup スクリプトのターゲットとしても利用。
const STORAGE_KEYS = Object.freeze({
  SCHEMA_VERSION: 'boatrace_schema_version', // P0-6: 互換性管理
  SETTINGS: 'boatrace_settings',
  RACER_DB: 'boatrace_racerDB',
  STADIUM_DB: 'boatrace_stadiumDB',
  MOTOR_STATS: 'boatrace_motorStats',
  EXHIBITION_STATS: 'boatrace_exhibitionStats',
  PAIRWISE_DB: 'boatrace_pairwiseDB',
  WEIGHTS: 'boatrace_weights', // PB-1: L2 学習重み
  LEARNED: 'boatrace_learned', // PB-1: 学習ガード
  TRAINSTEP: 'boatrace_trainstep', // PB-2: LR decay 用
  FEATURE_STATS: 'boatrace_featurestats', // PB-7: rolling stats
  PLATT: 'boatrace_platt', // PB-6: Platt 校正
  HISTORY: 'boatrace_history',
  DAILY: 'boatrace_daily', // 2026-12-13: 日ごとの合計（履歴を消す前に足し込む。_rollupDaily）
  ERRORS: 'boatrace_errors', // PC-6: エラーログ
  DIAG: 'boatrace_diag', // PI 診断オーバーレイ
  NAV: 'boatrace_nav', // P0-5: PWA 状態復元（sessionStorage 側）
});

// L2_INIT_WEIGHTS は index.html の constants 部で定義済（global）。
// _validateLS が weights schema 検証で参照する。
// P1-Q4 (QA-B): nested 型検証ヘルパ — racerDB.courseStats.*.count 等が文字列でも素通り
//   していた問題を防ぐ。サンプリング検査（全件は重いので先頭 50 件のみ）。
function _isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}
function _validateRacerDBSample(value) {
  var ids = Object.keys(value);
  var sample = ids.slice(0, 50);
  for (var i = 0; i < sample.length; i++) {
    var r = value[sample[i]];
    if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
    if (r.courseStats && typeof r.courseStats === 'object') {
      for (var c in r.courseStats) {
        var cs = r.courseStats[c];
        if (!cs || typeof cs !== 'object') return false;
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
    if (!s || typeof s !== 'object') return false;
    if (s.courseWinRate && typeof s.courseWinRate === 'object') {
      for (var c in s.courseWinRate) {
        var cw = s.courseWinRate[c];
        if (cw && typeof cw === 'object') {
          if (cw.races != null && !_isFiniteNum(cw.races)) return false;
          if (cw.win != null && !_isFiniteNum(cw.win)) return false;
        }
      }
    }
  }
  return true;
}

function _validateLS(key, value) {
  if (value === null || value === undefined) return null;
  switch (key) {
    case 'boatrace_settings':
      return typeof value === 'object' && !Array.isArray(value) ? value : null;
    case 'boatrace_racerDB':
      if (typeof value !== 'object' || Array.isArray(value)) return null;
      if (Object.keys(value).length > 10000) return null;
      if (!_validateRacerDBSample(value)) return null;
      return value;
    case 'boatrace_stadiumDB':
      if (typeof value !== 'object' || Array.isArray(value)) return null;
      if (Object.keys(value).length > 10000) return null;
      if (!_validateStadiumDBSample(value)) return null;
      return value;
    case 'boatrace_motorStats':
    case 'boatrace_exhibitionStats':
    case 'boatrace_pairwiseDB':
      if (typeof value !== 'object' || Array.isArray(value)) return null;
      if (Object.keys(value).length > 10000) return null;
      return value;
    case 'boatrace_weights':
      if (!Array.isArray(value)) return null;
      // L2_INIT_WEIGHTS は global from index.html
      const expectedLen = typeof L2_INIT_WEIGHTS !== 'undefined' ? L2_INIT_WEIGHTS.length : 12;
      if (value.length !== expectedLen) return null;
      for (let i = 0; i < value.length; i++) {
        if (!Number.isFinite(value[i]) || Math.abs(value[i]) > 1000) return null;
      }
      return value;
    case 'boatrace_history':
      if (!Array.isArray(value)) return null;
      return value.length > 50000 ? value.slice(-1000) : value;
    case 'boatrace_daily':
      // 2026-12-13: { v: 1, days: { YYYYMMDD: { total, hit3, hit2, races2, anaRaces, anaHits, invest, payout } } }
      if (typeof value !== 'object' || Array.isArray(value)) return null;
      if (!value.days || typeof value.days !== 'object' || Array.isArray(value.days)) return null;
      if (Object.keys(value.days).length > 400) return null;
      for (const d in value.days) {
        const t = value.days[d];
        if (!/^\d{8}$/.test(d) || !t || typeof t !== 'object' || !_isFiniteNum(t.total)) return null;
      }
      return value;
    case 'boatrace_learned':
      if (typeof value !== 'object' || Array.isArray(value)) return null;
      if (Object.keys(value).length > 50000) return null;
      return value;
    case 'boatrace_trainstep':
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e10 ? value : null;
    case 'boatrace_featurestats':
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      if (!Array.isArray(value.mean) || value.mean.length !== FEATURE_DIM) return null;
      if (!Array.isArray(value.m2) || value.m2.length !== FEATURE_DIM) return null;
      if (typeof value.n !== 'number' || !Number.isFinite(value.n) || value.n < 0) return null;
      for (let i = 0; i < FEATURE_DIM; i++) {
        if (!Number.isFinite(value.mean[i]) || !Number.isFinite(value.m2[i])) return null;
      }
      return value;
    case 'boatrace_platt':
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      if (!Number.isFinite(value.a) || !Number.isFinite(value.b)) return null;
      if (Math.abs(value.a) > 10 || Math.abs(value.b) > 10) return null;
      return value;
    case 'boatrace_platt_perstadium':
      // 2026-05-24 (Tier 2): { sid: { a, b, n, fittedAt } }
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      if (Object.keys(value).length > 30) return null; // 24 場 + 余裕
      for (var sid in value) {
        var ps = value[sid];
        if (!ps || typeof ps !== 'object') return null;
        if (!Number.isFinite(ps.a) || !Number.isFinite(ps.b)) return null;
        if (Math.abs(ps.a) > 10 || Math.abs(ps.b) > 10) return null;
      }
      return value;
    case 'boatrace_isotonic':
      // 2026-05-24 (Tier 2): { points: [{x, y}, ...], fittedAt, n }
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      if (!Array.isArray(value.points)) return null;
      if (value.points.length > 100) return null; // PAV 後の breakpoints は通常 < 20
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
        localStorage.setItem(key + '__corrupt_' + Date.now(), raw);
      } catch (_) {}
      try {
        localStorage.removeItem(key);
      } catch (_) {}
      console.warn('[boot] schema invalid, restored fallback:', key);
      return fallback;
    }
    return validated !== null ? validated : fallback;
  } catch (e) {
    console.warn('[boot] parse failed', key, e);
    try {
      if (raw) localStorage.setItem(key + '__corrupt_' + Date.now(), raw);
    } catch (_) {}
    return fallback;
  }
}

function safeParse(key, fallback) {
  let raw;
  try {
    raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    const v = JSON.parse(raw);
    if (v === null || v === undefined) return fallback;
    const validated = _validateLS(key, v);
    if (validated === null) {
      try {
        localStorage.setItem(key + '__corrupt_' + Date.now(), raw);
      } catch (_) {}
      try {
        localStorage.removeItem(key);
      } catch (_) {}
      console.warn('[storage] schema invalid, restored fallback:', key);
      return fallback;
    }
    return validated;
  } catch (e) {
    console.warn('[storage] parse failed', key, e);
    try {
      if (raw) localStorage.setItem(key + '__corrupt_' + Date.now(), raw);
    } catch (_) {}
    return fallback;
  }
}

// Epic 28h: 大型キー (racerDB / stadiumDB / pairwiseDB / motorStats / exhibitionStats) は
//   safeSet 内で IDB に直接ルーティングする。
//   従来は LS に書いた後、起動時 idbMigrateFromLS が「IDB に既存 → LS 重複」を毎回削除し
//   diag に `deduped=3` を残していた (~745KB を毎セッション再生成する loop)。
//   これらは idb_store.js の IDB_KEYS_LARGE と同期させること。
const _IDB_KEYS_LARGE_SET = {
  boatrace_racerDB: 1,
  boatrace_stadiumDB: 1,
  boatrace_pairwiseDB: 1,
  boatrace_motorStats: 1,
  boatrace_exhibitionStats: 1,
};

function safeSet(key, value) {
  // Epic 28h: 大型キーは IDB へ。IDB 未対応環境では下の LS 経路にフォールバック。
  if (_IDB_KEYS_LARGE_SET[key] && typeof globalThis.idbPut === 'function') {
    try {
      globalThis.idbPut(key, value);
    } catch (_) {}
    // 旧 LS コピーが残っていれば除去（migration とのレース防止 / 再起動後 deduped を発生させない）
    try {
      localStorage.removeItem(key);
    } catch (_) {}
    return true;
  }
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  try {
    localStorage.setItem(key, s);
    return true;
  } catch (e) {
    if (e && (e.name === 'QuotaExceededError' || e.code === 22)) {
      try {
        const hist = JSON.parse(localStorage.getItem('boatrace_history') || '[]');
        if (hist.length > 1000) {
          localStorage.setItem('boatrace_history', JSON.stringify(hist.slice(-1000)));
          // 2026-12-13: 消した日の合計は残す（消した後に足し込む = 先に容量を空ける。手元の hist は全件のまま）
          _rollupDaily(hist);
        }
        const keys = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.indexOf('bc_') === 0) keys.push(k);
        }
        keys.forEach(function (k) {
          try {
            localStorage.removeItem(k);
          } catch (_) {}
        });
        localStorage.setItem(key, s);
        // P1-Q6: history 削減で復旧したことを UI 監視可能に
        try {
          reportError({ type: 'warn', msg: 'storage quota recovered by history trim', key: key });
        } catch (_) {}
        return true;
      } catch (_) {}
    }
    console.warn('[storage] set failed', key, e);
    // P1-Q6: 呼出側が戻り値を見落としても reportError 経由で UI に到達する
    try {
      reportError({ type: 'error', msg: 'storage set failed: ' + ((e && e.message) || 'unknown'), key: key });
    } catch (_) {}
    return false;
  }
}

// 2026-12-13: 日ごとの合計（日別成績の 30 日分）。予想の記録 (boatrace_history) は、容量のために古い分を消す
//   （起動時に保存データが 2.5MB を超えたら新しい 500 件・保存の時に 2,000 件・容量があふれたら 1,000 件）。
//   1 日 150 レースほど記録するので、記録だけでは 4 日ほどしか残らない。消す前に、日ごとの合計をこの小さな記録
//   (boatrace_daily。30 日で数 KB) に足し込み、日別成績は「記録から数えた日」と「記録が消えた日の合計」を合わせて出す
//   （daily_stats_page.js の calcDailyStats）。
const DAILY_KEY = 'boatrace_daily';
const DAILY_KEEP_DAYS = 60;

/**
 * 予想の記録を日ごとに数える（日別成績の数え方。calcDailyStats と _rollupDaily がこれを使う）。
 * 結果の付いた行だけ（結果の後に作った予想も数える）。投資額は記録した買い目の点数 × ¥100（FA-8）。
 * betCount3 / betCount2 は、買い目を記録していない古い行だけに使う。races2 = 2連単を買ったレースの数。
 * @param {Array<any>} history
 * @param {number} betCount3
 * @param {number} betCount2
 * @returns {Record<string, {total:number,hit3:number,hit2:number,races2:number,anaRaces:number,anaHits:number,invest:number,payout:number}>}
 */
function _historyDayTotals(history, betCount3, betCount2) {
  const unitBet = 100;
  /** @type {Record<string, any>} */
  const byDate = {};
  (Array.isArray(history) ? history : []).forEach(function (h) {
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

/**
 * 保存してある日ごとの合計（{ YYYYMMDD: 合計 }）。無い・壊れている時は {}。
 * @returns {Record<string, any>}
 */
function _readDaily() {
  try {
    const ok = _validateLS(DAILY_KEY, JSON.parse(localStorage.getItem(DAILY_KEY) || 'null'));
    return ok ? Object.assign({}, ok.days) : {};
  } catch (_) {
    return {};
  }
}

/**
 * 予想の記録（消す前の全件）から日ごとの合計を作り、boatrace_daily に足し込む（新しい 60 日分を残す）。
 * その日のレース数が、前に足し込んだ時より少ない（もう一部が消えている）日は、前の合計を残す。
 * 失敗しても例外は出さない（記録を消す処理を止めない）。
 * @param {Array<any>} history
 */
function _rollupDaily(history) {
  try {
    if (!Array.isArray(history) || !history.length) return;
    const g = /** @type {any} */ (globalThis);
    const st = g.settings || {};
    const pb = typeof g._parseBetCount === 'function' ? g._parseBetCount : null;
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
    if (changed) localStorage.setItem(DAILY_KEY, JSON.stringify({ v: 1, days: days }));
  } catch (_) {}
}

function reportError(payload) {
  try {
    const raw = localStorage.getItem('boatrace_errors');
    let buf = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) buf = parsed;
      } catch (_) {}
    }
    const entry = { ts: Date.now(), iso: new Date().toISOString() };
    for (const k in payload) {
      if (Object.prototype.hasOwnProperty.call(payload, k)) entry[k] = payload[k];
    }
    buf.push(entry);
    if (buf.length > ERROR_BUF_MAX) buf = buf.slice(-ERROR_BUF_MAX);
    try {
      localStorage.setItem('boatrace_errors', JSON.stringify(buf));
    } catch (_) {}
  } catch (_) {
    /* reporter 自身の失敗は無視（無限ループ防止） */
  }
}

// P0-6: スキーマバージョン管理 + マイグレーション
//   旧端末で localStorage が古いスキーマのまま放置されると新コードが silent fail する。
//   起動時に boot から `_runMigrations()` を呼び、CURRENT_SCHEMA まで段階適用する。
//   各 migration は idempotent（多重実行しても無害）に書くこと。
const SCHEMA_KEY = 'boatrace_schema_version';
// 保存してある値を、キーごと消す（1 つ失敗しても残りは消す）
function _lsRemoveAll(keys) {
  keys.forEach(function (k) {
    try {
      localStorage.removeItem(k);
    } catch (_) {}
  });
}
const CURRENT_SCHEMA = 10;
const MIGRATIONS = {
  // v1→v2: P0-3 で追加した kpiMode のデフォルト値を settings に流し込む
  2: function () {
    try {
      const raw = localStorage.getItem('boatrace_settings');
      const s = raw ? JSON.parse(raw) : {};
      if (s && typeof s === 'object' && s.kpiMode == null) {
        s.kpiMode = 'balanced';
        localStorage.setItem('boatrace_settings', JSON.stringify(s));
      }
    } catch (_) {
      /* migration 失敗は致命にしない、次回再試行 */
    }
  },
  // v2→v3 (2026-05-24): FEATURE_DIM 12 → 24 拡張に伴う localStorage 移行
  //   - boatrace_weights: 12 要素 → 24 要素 (新 12 weights = 0 init)
  //   - boatrace_featurestats: mean[12] / m2[12] → mean[24] / m2[24]
  //     mean は 0 padding、m2 は **1.0 padding** (z-score の divide by zero 防止 —
  //     学習が進むまで identity transform 同等に動作)
  //   既存 weights/stats が壊れない後方互換が最重要 (致命: R1/R2 リスク回避)
  3: function () {
    // weights migration
    try {
      const wRaw = localStorage.getItem('boatrace_weights');
      if (wRaw) {
        const w = JSON.parse(wRaw);
        if (Array.isArray(w) && w.length === 12) {
          const newW = w.slice();
          for (let i = 0; i < 12; i++) newW.push(0);
          localStorage.setItem('boatrace_weights', JSON.stringify(newW));
        }
      }
    } catch (_) {}
    // featurestats migration
    try {
      const fRaw = localStorage.getItem('boatrace_featurestats');
      if (fRaw) {
        const f = JSON.parse(fRaw);
        if (f && Array.isArray(f.mean) && f.mean.length === 12 && Array.isArray(f.m2) && f.m2.length === 12) {
          const newMean = f.mean.slice();
          const newM2 = f.m2.slice();
          for (let i = 0; i < 12; i++) {
            newMean.push(0);
            newM2.push(1); // ← variance=1 for safe z-score (divide by zero 防止)
          }
          // n は保持 (旧 warmup 完了状態を維持)
          localStorage.setItem(
            'boatrace_featurestats',
            JSON.stringify({
              mean: newMean,
              m2: newM2,
              n: f.n,
            })
          );
        }
      }
    } catch (_) {}
  },
  // v3→v4 (2026-08-11): コース主効果の二重計上を解消。
  //   PB-11 で COURSE_LOG_PRIOR（全国コース別 1 着率の log）を logit に加算する
  //   ようにしたのに、courseNorm(特徴量 index 3 = course/6) の手書き重み -4.0 を
  //   残したため、コースだけで実勢の約 28 倍の確信度を出していた。学習済みの重みも
  //   同じ偏りを引き継いでいるので index 3 を 0 に戻し、以後は prior からの偏差として
  //   学習し直させる。他の次元は学習成果なので保持する。
  4: function () {
    try {
      const w = JSON.parse(localStorage.getItem('boatrace_weights') || 'null');
      if (Array.isArray(w) && w.length >= 4) {
        w[3] = 0;
        localStorage.setItem('boatrace_weights', JSON.stringify(w));
      }
    } catch (_) {}
  },
  // v4→v5 (2026-11-20): L1 の確率変換を変更（L1_TEMPERATURE 15→25、コース事前分布 0→0.6）。
  //   保存済みの校正 (Platt / 場別 Platt / isotonic) は旧 L1 の確率に当てはめたもので、新しい確率に
  //   掛けるとかえって歪む。identity に戻し、新モデルの予想 (model_v=2) が溜まってから当てはめ直す。
  5: function () {
    _lsRemoveAll(['boatrace_platt', 'boatrace_platt_perstadium', 'boatrace_isotonic', 'boatrace_calib_method']);
  },
  // v5→v6 (2026-11-29): 風の採点を表に置き換え、展示が届く前の 1 号艇への加点を直した (MODEL_VERSION 3)。
  //   保存済みの校正は、直す前の確率に当てはめたものなので、v5 と同じく消す（model_v=3 の予想が溜まってから当てはめ直す）。
  6: function () {
    MIGRATIONS[5]();
  },
  // v6→v7 (2026-11-30): 学習の層 (L2) の最初の重みを、過去のレースで当てはめた値に替えた (MODEL_VERSION 4)。
  //   端末に保存してある重みは消し、配った重みから学習をやり直す（学習回数・特徴量の統計も 0 から）。理由:
  //     - 特徴量が 24 → 26 個になった（平均 ST・風の表）。
  //     - それまでの端末の学習は、Web Worker に選手 DB が届く前に走ることがあり、その時は選手のコース別成績などが
  //       空のまま重みを動かしていた（1 コースの艇を高く見すぎる重みになる。docs/history/2026-11-5.md）。
  //   校正も、直す前の確率に当てはめたものなので消す（v5 と同じ）。学習済みのレースの控え (boatrace_learned) は残す。
  7: function () {
    MIGRATIONS[5]();
    _lsRemoveAll(['boatrace_weights', 'boatrace_trainstep', 'boatrace_featurestats']);
  },
  // v7→v8 (2026-12-01): 特徴量と重みの形を変えた (MODEL_VERSION 5。重み 26 → 1,144 個)。端末の学習は止めたので、
  //   保存してある重み・学習回数・特徴量の統計は使わない（消す）。校正も、前の確率に当てはめたものなので消す。
  //   履歴・設定・お気に入り・学習済みのレースの控えは残す。
  8: function () {
    MIGRATIONS[7]();
  },
  // v8→v9 (2026-12-03): 最後の段の「F / L の掛け算」を外した (MODEL_VERSION 6)。保存済みの校正は、掛け算のある確率に
  //   当てはめたものなので消す（v5 と同じ。model_v=6 の予想が溜まってから当てはめ直す）。ほかは残す。
  9: function () {
    MIGRATIONS[5]();
  },
  // v9→v10 (2026-12-03): 特徴量を 1 組 95 → 122 項目にした (MODEL_VERSION 7。重み 1,144 → 1,468 個。進入の動き・場の印)。
  //   v8 と同じく、保存してある重み・学習回数・特徴量の統計（長さが合わない）と、前の確率に当てはめた校正を消す。
  //   履歴・設定・お気に入り・学習済みのレースの控えは残す。
  10: function () {
    MIGRATIONS[7]();
  },
};
function _runMigrations() {
  let cur = 1;
  try {
    const raw = localStorage.getItem(SCHEMA_KEY);
    const v = raw ? parseInt(raw, 10) : 1;
    if (Number.isFinite(v) && v >= 1 && v <= 1000) cur = v;
  } catch (_) {}
  if (cur >= CURRENT_SCHEMA) return;
  for (let v = cur + 1; v <= CURRENT_SCHEMA; v++) {
    const fn = MIGRATIONS[v];
    if (typeof fn === 'function') {
      try {
        fn();
      } catch (e) {
        console.warn('[migrate] v' + v + ' failed', e);
      }
    }
    try {
      localStorage.setItem(SCHEMA_KEY, String(v));
    } catch (_) {}
  }
}

// グローバルへ export（index.html の他のインライン JS / onclick handler が参照可能）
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
