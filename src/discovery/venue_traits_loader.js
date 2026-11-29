// 2026-11-29: 場の特徴（scripts/build_venue_traits.py → data/db/venue_traits.json）の取得。
//   Discovery 層（network IO はここだけ）。reporting 層 (venue_traits.js) は globalThis._venueTraits を読むだけで、
//   未取得なら _loadVenueTraits() を呼ぶ。レース詳細の lazy chunk (app-rest-detail) に同梱。
//
//   - 月に 1 回しか作り直されないので、1 回取れたら取り直さない（開いている間は同じ内容）。
//   - 取れなかった・形が違う時は 5 分あけて取り直す（場を開き直すたびに取りに行かない）。
//   - 形の確認はここで 1 回だけ行う（24 場の欄があり、全国の欄がある）。数値 1 つずつの確認は表示側。
//
// Public: _loadVenueTraits / _venueTraitsOk / _venueTraits (globalThis)

'use strict';

var VT_URL = 'data/db/venue_traits.json';
var VT_RETRY_MS = 5 * 60000;
var _vtLoad = { loading: false, failedAt: 0 };

function _vtIsObj(x) {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

// 使える形か: 全国の欄と、場の欄（1〜24 のどれか）がある
function _venueTraitsOk(j) {
  if (!_vtIsObj(j) || !_vtIsObj(j.national) || !_vtIsObj(j.venues)) return false;
  if (!Array.isArray(j.national.win) || j.national.win.length !== 6) return false;
  for (var sid = 1; sid <= 24; sid++) {
    var v = j.venues[String(sid)];
    if (_vtIsObj(v) && Array.isArray(v.win) && v.win.length === 6) return true;
  }
  return false;
}

// 初回だけ取りに行き、届いたら onLoaded() を呼ぶ（開いている画面の描き直し用）。取りに行った時だけ true。
function _loadVenueTraits(onLoaded, now) {
  var t = typeof now === 'number' ? now : Date.now();
  if (globalThis._venueTraits || _vtLoad.loading || typeof fetch !== 'function') return false;
  if (_vtLoad.failedAt && t - _vtLoad.failedAt < VT_RETRY_MS) return false;
  _vtLoad.loading = true;
  fetch(VT_URL, { cache: 'no-cache' })
    .then(function (r) {
      return r && r.ok ? r.json() : null;
    })
    .then(function (j) {
      if (!_venueTraitsOk(j)) {
        _vtLoad.failedAt = t;
        return;
      }
      _vtLoad.failedAt = 0;
      globalThis._venueTraits = j;
      // onLoaded（描き直し）が例外を出しても、下の catch が受ける。取れたデータは残るので、取り直しにはならない
      if (typeof onLoaded === 'function') onLoaded();
    })
    .catch(function () {
      _vtLoad.failedAt = t;
    })
    .then(function () {
      _vtLoad.loading = false;
    });
  return true;
}

globalThis._loadVenueTraits = _loadVenueTraits;
globalThis._venueTraitsOk = _venueTraitsOk;
