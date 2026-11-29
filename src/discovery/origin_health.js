// 2026-11-29: アプリの配信元（このサイト自身）が応答しているかの確認（rest bundle）
//
// 背景: 2026-11-29 の朝、配信元 (GitHub Pages) が 2 時間半ほど 404 を返した（アカウントの制限）。
//   service worker は、配信元がエラーを返す時も端末の控えで画面を出すようになった（sw.js の netFirst）。
//   そのままだと利用者は障害に気付けない（今節成績など、同じサイトから取るデータは控えのまま古くなる）ので、
//   配信元の応答を確かめて、止まっている間は上の帯で知らせる（status_banner.js の originDown）。
//
// 確かめ方: _originOk()（app.js、critical）= manifest.json への HEAD。
//   HEAD は service worker を通らない（sw.js は GET だけを扱う）ので、控えではなく配信元そのものの応答が分かる。
//   「更新」「再試行」(hardReload) も同じ関数で確かめてから控えを消す。
//
// - 圏外の時は確かめない（配信元の障害ではなく端末側。ヘッダに「未接続」が出ている）。前の判定を保つ。
// - 状態が変わった時だけ帯を描き直す。
// - 起動の少し後に 1 回、以後 5 分おき（画面が隠れている間は止まり、戻った時に 1 回動く: setManagedInterval）。
//
// Public: _probeOriginHealth

'use strict';

var ORIGIN_PROBE_MS = 300000; // 5 分（Worker の死活確認 _probeWorkerHealth と同じ間隔）
var ORIGIN_PROBE_FIRST_MS = 8000; // 起動の直後は避ける（最初の描画とデータ取得を先に）

function _probeOriginHealth() {
  var g = globalThis;
  if (typeof g._originOk !== 'function') return Promise.resolve(null);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve(null);
  return Promise.resolve()
    .then(function () {
      return g._originOk();
    })
    .then(function (ok) {
      var down = ok === false;
      if ((g._originDown === true) !== down) {
        g._originDown = down;
        if (typeof g._renderApiHealthBanner === 'function') g._renderApiHealthBanner();
      }
      return ok;
    })
    .catch(function () {
      return null;
    });
}

globalThis._probeOriginHealth = _probeOriginHealth;

// 読み込みの時には、時計を 1 つ掛けるだけにする。5 分おきの登録 (setManagedInterval) は、最初の確認の時に行う。
//   setManagedInterval は app.js の後ろのほうで用意される配列を使う。分割前の app.js ではこの部品のほうが先に
//   読まれるので、読み込みの時に呼ぶと例外になり、**この後ろの部品がすべて読み込まれなくなる**
//   （2026-11-29 に、書いた直後の gate で 12 個のテストが落ちて分かった。分割後の本番の形では critical が先なので起きない）。
(function () {
  if (typeof setTimeout !== 'function') return;
  setTimeout(function () {
    _probeOriginHealth();
    var every = globalThis.setManagedInterval;
    if (typeof every === 'function') every(_probeOriginHealth, ORIGIN_PROBE_MS);
    else if (typeof setInterval === 'function') setInterval(_probeOriginHealth, ORIGIN_PROBE_MS);
  }, ORIGIN_PROBE_FIRST_MS);
})();
