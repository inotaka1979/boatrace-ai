// 2026-12-16: 今節の得点率の取得。Discovery 層（network IO はここだけ）。表示 (series_points.js) は
//   _seriesOfficialFor() を読むだけで、古い・未取得なら _loadSeriesOfficial() を呼ぶ。レース詳細の lazy chunk
//   (app-rest-detail) に同梱。
//
//   公式の得点率（Worker /api/pointrank。cloudflare-worker/points_official.js）: boatrace.jp の得点率一覧、
//   一般戦はレース場のサイトの得点率ランキング。事故の減点・ドリーム戦や選抜戦の点が入った値。
//   - 場ごとに 10 分あけて取り直す（Worker も edge に 10 分置く）。取れなかった時は 1 分（Worker は 2 分置く）。
//   - 前に読めていて今回だけ読めなかった時は、前の値を残す（理由は last_fail に）。
//
// 2026-12-16（3 つ目）: 利用者の決定「自前はやめる」。自前の計算（data/racedata/points.json）は取らない。
//   公式は欄を開いた時だけでなく、見出しを書くたびに（10 分あけて）取りに行く（たたんだ 1 行にも出すため）。
//
// 2026-12-20: Worker は、公式に断られて取れない時に、前に取った表を stale を付けて返す（points_official.js）。
//   前に取った表は、取り直しの間隔を 1 分にする（取れるようになったら早く替える）。手元にもっと新しい表がある時は、
//   手元の表を残す（理由は last_fail に）。
//
// Public: _loadSeriesOfficial / _seriesOfficialFor (globalThis)

/* global todayStr, WORKER_BASE, capabilities */
'use strict';

var SPO_TTL_MS = 10 * 60000;
// 読めなかった時は 1 分で取り直す（場のサイトを初めて読む時に Worker が失敗し、2 回目で読めることがあった）
var SPO_RETRY_MS = 60000;
var SPO_TIMEOUT_MS = 25000;
var _spOff = {}; // sid → { at, hd, loading, data }

function _spoToday() {
  return typeof todayStr === 'function' ? todayStr() : '';
}

// 今日のその場の、Worker の応答（{ok, rows | reason, diag, fetched_at}。まだ無ければ null）。
//   取りに行っている間は { loading: true }
function _seriesOfficialFor(sid, today) {
  var e = _spOff[String(parseInt(sid, 10))];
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
  var ttl = e && e.data && e.data.ok && !e.data.stale ? SPO_TTL_MS : SPO_RETRY_MS;
  if (e && e.hd === hd && (e.loading || t - e.at < ttl)) return false;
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
      // 前に読めていて今回だけ読めなかった時は、前の値を残す（理由は last_fail に）。
      //   Worker が返した「前に取った表」(stale) より、手元の新しい表を残す
      var fresh = e.data && e.data.ok && !e.data.stale;
      var staleJ = j.ok && j.stale && typeof j.stale === 'object';
      if (staleJ && fresh) e.data.last_fail = typeof j.stale.reason === 'string' ? j.stale.reason : 'error';
      else if (j.ok || !(e.data && e.data.ok)) e.data = j;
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

globalThis._loadSeriesOfficial = _loadSeriesOfficial;
globalThis._seriesOfficialFor = _seriesOfficialFor;
