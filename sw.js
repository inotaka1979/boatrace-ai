// BoatRace Oracle - Service Worker (PA-7 + PD-2 + PD-3 + P1-B5/C6)
// 設計書 §6 / docs/A_PLUS_化設計書.md PD-2/3 を参照
//
// =====================================================================
// キャッシュ戦略（3 層、独立 cache 名で寿命管理）
// =====================================================================
//   1) STATIC (VERSION = 自オリジン静的): index.html / manifest / icon /
//      app-{critical,rest}.min.js / worker(.js|_predictor.js)
//      → activate で旧バージョン全削除、新バージョンへの atomic 移行
//      → 戦略: index.html / data/ は network-first、その他は cache-first
//   2) DATA (VERSION 内に格納、DATA は概念名): /data/ 配下と外部 API
//      → 常に最新性優先 (network-first → fail 時 cache fallback → 503)
//   3) CDN (CDN_CACHE 別名、寿命長): cdnjs / gstatic / fonts.googleapis
//      → immutable 前提（SRI ハッシュで verify 済）の cache-first + SWR
//      → VERSION bump で消えない（=fonts/Chart.js を毎回 re-download しない）
//
// 変更履歴:
//   W-01 caches.put を await して race を防止
//   W-02 data/ オフライン応答を 503 に変更（空 {} で誤動作するのを防ぐ）
//   W-03 install 時 skipWaiting を撤去、message('SKIP_WAITING') で明示制御
//   W-09 querystring を除いたキーで cache 参照（キャッシュキー分散を防止）
//   PA-7 fetch handler に origin allowlist、GET 以外はバイパス
//   PD-2 CDN (cdnjs / gstatic) を別 cache 名で cache-first + SWR 化
//   PD-3 update 検出時にクライアントへ通知（NEW_VERSION）
//   P1-B5/C6 戦略 3 層を docstring で明示、CDN_ORIGINS の意図を inline 化

const VERSION = 'br-oracle-fb51a7fa';   // 場別レース一覧の 的中判定を保存済 trifecta_bets ベースに統一
const CDN_CACHE = 'br-oracle-cdn-v1';
// 2026-12-08: この service worker の版（index.html の ?v= と同じ 8 文字）。静的ファイルの控えは、この版の分だけを返す。
const VER = VERSION.replace(/^br-oracle-/, '');
// STATIC: 自オリジンの不変アセット（VERSION bump で全更新される）
const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './assets/app-critical.min.js',    // PI-3: critical bundle (~33KB)
  './assets/app-rest.min.js',        // PI-3: rest bundle (lazy on window.load)
  './assets/app-rest-stats.min.js',  // Phase 2 完遂続編: stats sub-chunk (成績/バックテストタブで動的 load)
  './assets/app-rest-detail.min.js', // Phase 2 完遂続編: race detail sub-chunk (レース click で動的 load)
  './assets/app-rest-racer.min.js',  // 2026-11-25: 選手ページ sub-chunk (下メニュー「選手」/ 選手名タップで動的 load)
  './assets/worker.js',              // PF-9 + PG-3: Web Worker entry
  './assets/worker_predictor.js',    // PG-2: 予測ロジックモジュール
  './assets/app-guard.min.js',       // 2026-12-08: 前の版の JS で動いた時の見張り役
];

// PD-2: 別 cache 名で永続キャッシュする外部リソース origin
//   理由: 外部 CDN コンテンツは immutable（URL に hash / バージョン込み）。
//   毎回 revalidate するとフォント描画遅延 / Chart.js 初期化遅延の主因になる。
//   従って cache-first + SWR（背景で再取得）で最速表示を優先する。
//   SRI ハッシュ（index.html の <script integrity=...>）で改ざん耐性を担保。
const CDN_ORIGINS = new Set([
  'https://cdnjs.cloudflare.com',
  'https://fonts.gstatic.com',
  'https://fonts.googleapis.com',
]);

// PA-7: 介入対象 origin を明示的に許可
const ALLOWED_API_ORIGINS = new Set([
  'https://boatraceopenapi.github.io',
  'https://inotaka1979.github.io',
]);

// install: 静的アセットをキャッシュ。skipWaiting は addAll の成否に関わらず実行
//   （fail-soft）— iOS で 1 アセットの 404/network glitch で activate が
//   永久に止まる事故を防ぐ。page 側 controllerchange で自動 reload。
// 2026-12-08: 控えに入れる時は、端末の HTTP キャッシュを通さずに取る (cache: 'reload')。
//   配信元は max-age=600 を付けるので、通常の取得では 10 分以内に取った前の版のファイルが返ることがあり、
//   新しい版の控えに前の版の中身が入ってしまう（次の版まで直らない）。
function _freshReq(url) {
  return new Request(new URL(url, self.location.href).toString(), { cache: 'reload' });
}
self.addEventListener('install', (e) => {
  // skipWaiting は fail-soft で先に呼ぶ
  self.skipWaiting();
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(STATIC_ASSETS.map(_freshReq)))
      .catch((err) => {
        // 1 ファイル失敗でも他のキャッシュは個別 put で救済
        console.warn('[SW] addAll failed, fallback to individual put:', err);
        return caches.open(VERSION).then(async (c) => {
          for (const url of STATIC_ASSETS) {
            try { await c.add(_freshReq(url)); } catch (e2) { /* 個別失敗は無視 */ }
          }
        });
      })
  );
});

// activate: 旧 cache（VERSION/CDN_CACHE 以外）を全削除してから claim
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    const keep = new Set([VERSION, CDN_CACHE]);
    await Promise.all(keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k)));
    await self.clients.claim();
    // PD-3: 既存クライアントに新バージョンを通知（UI でトースト表示）
    const clients = await self.clients.matchAll({ includeUncontrolled: true });
    clients.forEach((c) => c.postMessage({ type: 'NEW_VERSION', version: VERSION }));
  })());
});

// 2026-11-27: Web Push（お気に入り選手の締切前通知。アプリを閉じていても届く）を受け取った時。
//   本文は Cloudflare Worker (cloudflare-worker/push.js) が作る { t: 題, b: 本文, g: tag, d: { sid, rno } }。
//   受け取ったら必ず通知を出す（iPhone は、通知を出さない push が続くと購読を取り消す）。
//   本文が読めなくても、決まった文で出す。
self.addEventListener('push', (e) => {
  let d = null;
  try { d = e.data ? e.data.json() : null; } catch (_) { d = null; }
  if (!d || typeof d !== 'object') d = {};
  const data = d.d && typeof d.d === 'object' ? d.d : {};
  const title = typeof d.t === 'string' && d.t ? d.t.slice(0, 120) : 'BoatRace Oracle';
  const opt = {
    body: typeof d.b === 'string' && d.b ? d.b.slice(0, 300) : 'お気に入り選手のレースがまもなく締切です。',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    tag: typeof d.g === 'string' && d.g ? d.g.slice(0, 60) : 'boatrace-push',
    data: { sid: data.sid, rno: data.rno },
  };
  e.waitUntil(self.registration.showNotification(title, opt));
});

// 2026-11-26: 端末の通知（お気に入り選手の締切前通知）を押した時。
//   開いているアプリがあれば前面に出して、そのレースを開くよう知らせる（OPEN_RACE）。
//   無ければ、そのレースを指定してアプリを開く（./?race=<場>-<R>。アプリ側 fav_notify.js が開く）。
self.addEventListener('notificationclick', (e) => {
  const d = (e.notification && e.notification.data) || {};
  const sid = Number(d.sid);
  const rno = Number(d.rno);
  const race = Number.isInteger(sid) && sid >= 1 && sid <= 24 && Number.isInteger(rno) && rno >= 1 && rno <= 12;
  try { e.notification.close(); } catch (_) {}
  e.waitUntil((async () => {
    try {
      const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of list) {
        if (typeof c.focus !== 'function') continue;
        try { await c.focus(); } catch (_) {}
        if (race) c.postMessage({ type: 'OPEN_RACE', sid, rno });
        return;
      }
      if (self.clients.openWindow) await self.clients.openWindow(race ? './?race=' + sid + '-' + rno : './');
    } catch (_) {}
  })());
});

// クライアントから明示的に新版を有効化 / 緊急 purge
self.addEventListener('message', (e) => {
  const data = e.data;
  // 2026-12-08: 版を尋ねられたら答える（設定の「アプリの版」の表示用）
  if (data && data.type === 'GET_VERSION') {
    try {
      if (e.ports && e.ports[0]) e.ports[0].postMessage({ type: 'VERSION', version: VERSION });
      else if (e.source) e.source.postMessage({ type: 'VERSION', version: VERSION });
    } catch (_) {}
    return;
  }
  if (data === 'SKIP_WAITING' || (data && data.type === 'SKIP_WAITING')) {
    self.skipWaiting();
  }
  if (data === 'PURGE_ALL' || (data && data.type === 'PURGE_ALL')) {
    e.waitUntil((async () => {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
      const clients = await self.clients.matchAll({ includeUncontrolled: true });
      clients.forEach((c) => c.postMessage({ type: 'PURGED' }));
    })());
  }
});

// W-09 / P1-Q8: キャッシュキーは querystring を除いた URL に正規化
//   合理: 自前 fetch で常に `?t=<timestamp>` を付ける（cache:no-store 相当の意図）
//   ため、normalize しないとキー分散して net 通信ばかりになる。
//   静的アセットの cache bust は VERSION 文字列（cache 名）で実現しているので、
//   `?v=N` のような URL クエリには依存しない設計。
function normalizeRequest(req) {
  const url = new URL(req.url);
  url.search = '';
  return new Request(url.toString(), { method: req.method, headers: req.headers });
}

// Epic 18 (P2-7): COI (cross-origin isolation) ヘッダ inject — SharedArrayBuffer 解禁
//   GitHub Pages はカスタム HTTP ヘッダ不可だが、SW が response を clone して
//   COOP / COEP を付与すれば crossOriginIsolated になり SAB が利用可能になる。
//
//   **opt-in 化**: 無条件注入は CORP 無しの外部リソース（フォント等）を block する
//   リスクがあるため、cookie `coi=1` または URL ?coi=1 が付いた時のみ有効。
//   Phase 2 で外部リソースの CORP 対応を確認後、デフォルト ON へ移行検討。
function _shouldInjectCOI(req) {
  try {
    const url = new URL(req.url);
    if (url.searchParams.get('coi') === '1') return true;
  } catch (_) {}
  // SW からは document.cookie が見えないため、クライアント側が ?coi=1 を URL に
  // 付与した場合のみ有効化。設定 UI は app.js 側で実装する。
  return false;
}
function _injectCOIHeaders(resp, req) {
  if (!resp || resp.type === 'opaque') return resp;
  if (req && !_shouldInjectCOI(req)) return resp;
  const newHeaders = new Headers(resp.headers);
  newHeaders.set('Cross-Origin-Opener-Policy', 'same-origin');
  newHeaders.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: newHeaders,
  });
}

// network-first 共通関数
//   2026-11-29: サイトがエラーを返した時（404 / 5xx など）も、控えがあれば控えを返す。
//     従来は「通信できない時」だけ控えに落ち、通信はできるがサイトが 404 を返す時（配信元の障害。
//     2026-11-29 に GitHub Pages が 2 時間半 404 を返した）は 404 をそのまま返していたので、
//     端末に控えがあってもアプリを開けなかった。
//   - 正常な応答 (2xx) だけを控えに入れる（エラーの応答で控えを上書きしない）
//   - 転送の応答 (opaqueredirect, status 0) は、そのまま返す（ブラウザが転送先へ進む）
//   - 控えが無ければ、サイトの応答をそのまま返す（通信できなかった時は 503）
//   - 控えに入れる時の失敗（容量の上限など）では、取れた応答をそのまま返す
//     （従来は fetch と同じ try の中にあり、入れられないと「通信できない」扱いで古い控えか 503 を返していた）
//   2026-12-08: 画面の HTML（navigate）は、端末の HTTP キャッシュを確かめ直してから使う (cache: 'no-cache')。
//     配信元は max-age=600 を付けるので、そのままだと新しい版の公開から 10 分ほどは前の版の HTML が返り、
//     新しい版の service worker が配る JS と組み合わさることがあった。
function _navReq(req) {
  if (req.mode !== 'navigate') return req;
  try {
    return new Request(req.url, { cache: 'no-cache', credentials: 'same-origin', redirect: 'manual' });
  } catch (_) {
    return req;
  }
}
async function netFirst(req) {
  const cacheKey = normalizeRequest(req);
  let resp = null;
  try {
    resp = await fetch(_navReq(req));
  } catch (_) {
    resp = null;
  }
  if (resp && resp.ok) {
    try {
      const cache = await caches.open(VERSION);
      await cache.put(cacheKey, resp.clone());
    } catch (_) { /* 控えに入れられなくても（容量の上限など）、取れた応答は返す */ }
    return resp;
  }
  if (!resp || resp.status >= 400) {
    const cached = await caches.match(cacheKey);
    if (cached) return cached;
  }
  if (resp) return resp;
  return new Response(
    JSON.stringify({ error: 'offline' }),
    { status: 503, headers: { 'Content-Type': 'application/json' } }
  );
}

// 静的アセット: キャッシュ優先。控えに無ければ取りに行き、正常な応答なら控えに入れる。
//   2026-11-29: 入れ直しが無かったので、控えを消した後（旧「更新」ボタン）は、service worker が次の版に
//     替わるまで圏外でアプリを開けなかった（install の時にしか入らないため）。
//   キーは querystring を除いた URL（?v= の違いで控えを増やさない。install 時の控えと同じキー）。
//   2026-12-08: 控えは、この版の控え (caches.open(VERSION)) だけから返す。別の版の ?v= を求められた時は、控えを使わずに
//     取りに行く。従来は caches.match（全部の版の控えを探す）+ ignoreSearch だったので、新しい版の index.html が
//     ?v=<新> を求めても、前の版の service worker が前の版のファイルを返し、新しい版を公開した後の 1 回目の起動が
//     前の版の JS で動いていた（実ブラウザで再現）。取りに行けない時（圏外）だけ、この版の控えで代える。
//   2026-12-08: 配信元がエラーを返した時（404 / 5xx。配信元の障害）も、この版の控えで代える（netFirst と同じ考え方）。
//     控えが無ければ、配信元の応答をそのまま返す。
async function cacheFirstStatic(req) {
  const v = new URL(req.url).searchParams.get('v');
  const mine = !v || v === VER;
  const cache = await caches.open(VERSION);
  if (mine) {
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached) return cached;
  }
  let resp = null;
  let err = null;
  try {
    resp = await fetch(mine ? req : new Request(req, { cache: 'reload' }));
  } catch (e) {
    err = e;
  }
  if (resp && resp.ok) {
    if (mine) {
      try {
        await cache.put(normalizeRequest(req), resp.clone());
      } catch (_) { /* 控えに入れられなくても、応答は返す */ }
    }
    return resp;
  }
  const fallback = await cache.match(req, { ignoreSearch: true });
  if (fallback) return fallback;
  if (resp) return resp;
  throw err || new Error('offline');
}

// PD-2: CDN/Fonts 用 cache-first + Stale-While-Revalidate
async function cacheFirstSWR(req, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req);
  // バックグラウンドで再取得して更新（fire-and-forget）
  const refresh = fetch(req).then((resp) => {
    if (resp && resp.ok) cache.put(req, resp.clone());
    return resp;
  }).catch(() => null);
  if (cached) return cached;
  const resp = await refresh;
  if (resp) return resp;
  return new Response('', { status: 503 });
}

self.addEventListener('fetch', (e) => {
  // GET 以外（POST/PUT/DELETE）は SW で介入しない
  if (e.request.method !== 'GET') return;

  const url = new URL(e.request.url);
  const isOwnOrigin = url.origin === self.location.origin;
  const isAllowedAPI = ALLOWED_API_ORIGINS.has(url.origin);
  const isCDN = CDN_ORIGINS.has(url.origin);

  // PA-7: 自オリジン / 許可済 API / 既知 CDN 以外は SW で扱わない（バイパス）
  if (!isOwnOrigin && !isAllowedAPI && !isCDN) return;

  // PD-2: CDN は cache-first + SWR
  if (isCDN) {
    e.respondWith(cacheFirstSWR(e.request, CDN_CACHE));
    return;
  }

  const path = url.pathname;

  // index.html はネットワーク優先 + Epic 18: opt-in で COOP/COEP ヘッダ inject (SAB 解禁)
  if (isOwnOrigin && (path.endsWith('/') || path.endsWith('/index.html'))) {
    const req = e.request;
    e.respondWith(netFirst(req).then(function(resp){ return _injectCOIHeaders(resp, req); }));
    return;
  }

  // 2026-12-24: 裏ページ（lab.html・lab.js）もネットワーク優先。版 (VERSION) はアプリ本体のファイルから決まるので、
  //   裏ページだけを直した時は版が変わらず、控えにある前のページを使い続けていた。圏外の時は控えで開く。
  if (isOwnOrigin && (path.endsWith('/lab.html') || path.endsWith('/assets/lab.js'))) {
    e.respondWith(netFirst(e.request));
    return;
  }

  // data/ 配下（自前スクレイピング JSON、自オリジンのみ）はネットワーク優先
  if (isOwnOrigin && path.includes('/data/')) {
    e.respondWith(netFirst(e.request));
    return;
  }

  // 許可済 API（外部 Open API）はネットワーク優先
  if (isAllowedAPI) {
    e.respondWith(netFirst(e.request));
    return;
  }

  // 静的アセット: キャッシュ優先
  // FIX (2026-08-11): ignoreSearch を付けていなかったため、precache のキー
  //   ('./assets/app-critical.min.js') と実リクエスト ('...?v=<hash>') が一致せず
  //   **常に cache miss → fetch フォールバック**していた。オンラインでは気付けないが
  //   オフラインでは JS が一切取得できず PWA が白画面になる（実ブラウザで再現確認）。
  //   上の normalizeRequest のコメント通り「静的アセットの cache bust は VERSION
  //   (cache 名) で行い ?v= には依存しない」設計に実装を合わせる。activate で旧
  //   VERSION の cache ごと削除されるため stale を掴むことはない。
  e.respondWith(cacheFirstStatic(e.request));
});
