// 2026-12-16: 今節の得点率（目安。scripts/build_points.py → data/racedata/points.json）の取得。
//   Discovery 層（network IO はここだけ）。表示 (series_points.js) は globalThis._seriesPoints を読むだけで、
//   古い・未取得なら _loadSeriesPoints() を呼ぶ。レース詳細の lazy chunk (app-rest-detail) に同梱。
//
//   - 結果が確定するたびに変わるので、5 分たったら取り直す（見出しを書き直す時＝定期更新・場を開いた時に確かめる）。
//   - 取れなかった・形が違う時も 5 分あける（場を開き直すたびに取りに行かない）。前に取れた分は消さない。
//   - 今日の分でないファイル（日付が変わった直後など）は使わない（_seriesPointsFor が今日の日付と比べる）。
//
// Public: _loadSeriesPoints / _seriesPointsOk / _seriesPointsFor / _seriesPoints (globalThis)

/* global todayStr */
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

globalThis._loadSeriesPoints = _loadSeriesPoints;
globalThis._seriesPointsOk = _seriesPointsOk;
globalThis._seriesPointsFor = _seriesPointsFor;
