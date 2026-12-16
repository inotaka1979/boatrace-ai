// 2026-12-16: 今節の得点率（目安。scripts/build_points.py → data/racedata/points.json）の取得。
//   Discovery 層（network IO はここだけ）。表示 (series_points.js) は globalThis._seriesPoints を読むだけで、
//   古い・未取得なら _loadSeriesPoints() を呼ぶ。レース詳細の lazy chunk (app-rest-detail) に同梱。
//
//   - 結果が確定するたびに変わるので、5 分たったら取り直す（見出しを書き直す時＝定期更新・場を開いた時に確かめる）。
//   - 取れなかった・形が違う時も 5 分あける（場を開き直すたびに取りに行かない）。前に取れた分は消さない。
//   - 今日の分でないファイル（日付が変わった直後など）は使わない（_seriesPointsFor が今日の日付と比べる）。
//
// 2026-12-16（2 つ目）: 公式の得点率（Worker /api/pointrank。points_official.js）も、得点率の欄を開いた時だけ取る。
//   利用者の指摘「それだと減点等がわからない」。自前の計算には節ごとの減点が入らないので、公式の値を並べる。
//   場ごとに 10 分あけて取り直す（Worker も edge に 10 分置く）。取れなかった時も 10 分あける。
//
// Public: _loadSeriesPoints / _seriesPointsOk / _seriesPointsFor / _seriesPoints /
//         _loadSeriesOfficial / _seriesOfficialFor (globalThis)

/* global todayStr, WORKER_BASE, capabilities */
'use strict';

var SP_URL = 'data/racedata/points.json';
var SP_TTL_MS = 5 * 60000;
var _spLoad = { loading: false, at: 0 };

function _spIsObj(x) {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

// 使える形か: 日付（8 桁）と、場の欄（オブジェクト）がある
function _seriesPointsOk(j) {
  return _spIsObj(j) && typeof j.date === 'string' && /^\d{8}$/.test(j.date) && _spIsObj(j.stadiums);
}

// 今日のその場の欄（無ければ null）
function _seriesPointsFor(sid, today) {
  var j = globalThis._seriesPoints;
  if (!_seriesPointsOk(j)) return null;
  var d = typeof today === 'string' ? today : typeof todayStr === 'function' ? todayStr() : '';
  if (j.date !== d) return null;
  var st = j.stadiums[String(sid)];
  return _spIsObj(st) && Array.isArray(st.racers) ? st : null;
}

// 前に取りに行ってから 5 分たっていれば取りに行き、届いたら onLoaded() を呼ぶ（開いている画面の描き直し用）。
//   取りに行った時だけ true。
function _loadSeriesPoints(onLoaded, now) {
  var t = typeof now === 'number' ? now : Date.now();
  if (_spLoad.loading || typeof fetch !== 'function') return false;
  if (_spLoad.at && t - _spLoad.at < SP_TTL_MS) return false;
  _spLoad.loading = true;
  _spLoad.at = t;
  fetch(SP_URL + '?t=' + t, { cache: 'no-cache' })
    .then(function (r) {
      return r && r.ok ? r.json() : null;
    })
    .then(function (j) {
      if (!_seriesPointsOk(j)) return;
      var prev = globalThis._seriesPoints;
      globalThis._seriesPoints = j;
      // 中身が変わった時だけ描き直す（例外は下の catch が受ける。取れたデータは残る）
      var same = _seriesPointsOk(prev) && prev.date === j.date && prev.updated_at === j.updated_at;
      if (!same && typeof onLoaded === 'function') onLoaded();
    })
    .catch(function () {})
    .then(function () {
      _spLoad.loading = false;
    });
  return true;
}

// ─── 公式の得点率（Worker /api/pointrank） ───────────────────────────
var SPO_TTL_MS = 10 * 60000;
var SPO_TIMEOUT_MS = 25000;
var _spOff = {}; // sid → { at, hd, loading, data }

function _spoToday() {
  return typeof todayStr === 'function' ? todayStr() : '';
}

// 今日のその場の、Worker の応答（{ok, rows | reason, diag, fetched_at}。まだ無ければ null）。
//   取りに行っている間は { loading: true }
function _seriesOfficialFor(sid, today) {
  var e = _spOff[String(sid)];
  var d = typeof today === 'string' ? today : _spoToday();
  if (!e || e.hd !== d) return null;
  if (e.data) return e.data;
  return e.loading ? { loading: true } : null;
}

// 10 分たっていれば取りに行き、届いたら onLoaded() を呼ぶ。取りに行った時だけ true
function _loadSeriesOfficial(sid, onLoaded, now) {
  var t = typeof now === 'number' ? now : Date.now();
  var n = parseInt(sid, 10);
  var hd = _spoToday();
  if (!(n >= 1 && n <= 24) || !/^\d{8}$/.test(hd) || typeof fetch !== 'function') return false;
  var base = typeof WORKER_BASE !== 'undefined' && WORKER_BASE ? WORKER_BASE : '';
  if (!base) return false;
  var key = String(n);
  var e = _spOff[key];
  if (e && e.hd === hd && (e.loading || t - e.at < SPO_TTL_MS)) return false;
  var keep = e && e.hd === hd ? e.data : null;
  e = _spOff[key] = { at: t, hd: hd, loading: true, data: keep };
  var opt = { cache: 'no-cache' };
  try {
    if (typeof capabilities !== 'undefined' && capabilities && typeof capabilities.makeTimeoutSignal === 'function') {
      opt.signal = capabilities.makeTimeoutSignal(SPO_TIMEOUT_MS);
    }
  } catch (_) {}
  var jcd = (n < 10 ? '0' : '') + n;
  var done = function (j) {
    var cur = _spOff[key];
    if (cur !== e) return; // 日付が変わって取り直した等
    e.loading = false;
    if (j && typeof j === 'object' && typeof j.ok === 'boolean') {
      // 前に読めていて今回だけ読めなかった時は、前の値を残す（理由は last_fail に）
      if (j.ok || !(e.data && e.data.ok)) e.data = j;
      else e.data.last_fail = typeof j.reason === 'string' ? j.reason : 'error';
    } else if (!(e.data && e.data.ok)) {
      e.data = { ok: false, reason: 'network' };
    } else {
      e.data.last_fail = 'network';
    }
    if (typeof onLoaded === 'function') onLoaded();
  };
  fetch(base + '/api/pointrank?jcd=' + jcd + '&hd=' + hd, opt)
    .then(function (r) {
      return r && r.ok
        ? r.json()
        : r && typeof r.json === 'function'
          ? r.json().catch(function () {
              return null;
            })
          : null;
    })
    .then(done, function () {
      done(null);
    });
  return true;
}

globalThis._loadSeriesPoints = _loadSeriesPoints;
globalThis._loadSeriesOfficial = _loadSeriesOfficial;
globalThis._seriesOfficialFor = _seriesOfficialFor;
globalThis._seriesPointsOk = _seriesPointsOk;
globalThis._seriesPointsFor = _seriesPointsFor;
