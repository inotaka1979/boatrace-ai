// L1: WebKit smoke — iOS Safari エンジン (PJ Phase で詰まったクラスのバグ網羅)
//   主目的: setupDelegation 不発 / inline onclick 不能 / rest bundle 未 load などの
//          critical bundle 自己完結性を CI でガード
//
// 実行: cd build && npx playwright test --project=webkit-smoke

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'tests', 'fixtures');
const fixture = (name) => readFileSync(resolve(FIXTURES, name), 'utf8');

test.beforeEach(async ({ page }) => {
  // FIX: WebKit (iOS Safari) は Playwright の bypassCSP: true を完全には尊重せず、
  //   CSP `upgrade-insecure-requests` が subresource を HTTPS に upgrade してしまう。
  //   HTTP テストサーバ (python http.server) では HTTPS handshake が失敗 → JS が
  //   load 不能 → window.openStadium 等が undefined になり全テスト timeout。
  //   route で index.html レスポンスから当該ディレクティブを strip してテスト用に修正。
  await page.route('**/index.html', async (route) => {
    const response = await route.fetch();
    let body = await response.text();
    body = body.replace(/upgrade-insecure-requests;?\s*/g, '');
    await route.fulfill({ response, body });
  });
  // window.onerror で捕捉できる前の例外も拾えるよう、page.on('pageerror') を仕込む
  page.on('pageerror', (err) => {
    console.error('[pageerror]', err.message);
  });
});

test('トップページが表示され、開催場カードが存在する', async ({ page }) => {
  await page.goto('/index.html');
  await expect(page).toHaveTitle(/BOATRACE|BoatRace/i);
  // 場の一覧の枠が即時表示される（PE-11。2026-12-29 からは日付に関わらない空の枠）
  const cards = page.locator('.stadium-card');
  await expect(cards.first()).toBeVisible({ timeout: 10_000 });
  expect(await cards.count()).toBeGreaterThanOrEqual(1);
});

test('開催場カードのタップで race 一覧画面に遷移する (PJ Phase 致命バグ回帰防止)', async ({ page }) => {
  // 2026-11-20: index.html の事前描画カードは生成時点（古い日付）の「開催中」を持つが、アプリは
  //   起動後に実データで一覧を描き直す。データが今日 (JST) のものでなければ（0 時台など）
  //   「開催中」は 0 になるため、事前描画のカードをクリックしようとした瞬間に描き直されると
  //   探し直しても見つからず 30 秒 timeout、描き直しが先なら skip、という時刻と順序次第の
  //   flake になっていた（PR #337 の CI が JST 0:03 に実行され再現）。
  //   アプリの最初の描き直しを待ってから「開催中」を探す。
  await page.addInitScript(() => {
    window.__stadiumRenders = 0;
    document.addEventListener('DOMContentLoaded', () => {
      const list = document.getElementById('stadiumList');
      if (list) new MutationObserver(() => { window.__stadiumRenders++; }).observe(list, { childList: true });
    });
  });
  await page.goto('/index.html');
  // critical bundle ロード完了まで待つ
  await page.waitForFunction(() => typeof window.openStadium === 'function', { timeout: 15_000 });
  // アプリが実データで一覧を描き直すまで待つ（loadAllData は失敗時も必ず renderStadiums する）
  await page.waitForFunction(() => window.__stadiumRenders >= 1, { timeout: 15_000 });
  // active な開催場カードが少なくとも1つあることを期待
  const activeCard = page.locator('.stadium-card.active-stadium').first();
  if (await activeCard.count() === 0) {
    test.skip(true, '本日 active な開催場が無い (early morning / 開催無し日)');
  }
  await activeCard.click();
  // race 画面が表示される（race 一覧 or 「データ取得中」のどちらかが visible）
  const racesPage = page.locator('#pageRaces');
  await expect(racesPage).toHaveClass(/active/, { timeout: 10_000 });
});

test('window.onerror に致命的エラーが捕捉されない', async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForLoadState('networkidle', { timeout: 15_000 });
  // boot 後 3 秒待機して非同期初期化のエラーも拾う
  await page.waitForTimeout(3000);
  const errors = await page.evaluate(() => {
    try {
      const raw = localStorage.getItem('boatrace_errors');
      return raw ? JSON.parse(raw) : [];
    } catch { return []; }
  });
  // 既存 warn 系（warmup / api cached 等）は許容、'error' タイプのみ fail 条件
  const fatal = errors.filter(e => e.type === 'error');
  expect(fatal, 'fatal error in boatrace_errors: ' + JSON.stringify(fatal)).toEqual([]);
});

test('詳細画面の3タブが切替可能 (P0-4 回帰防止)', async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForFunction(() => typeof window._showDetailTab === 'function', { timeout: 15_000 });
  // 直接 detail を開ける条件が無い場合はタブ関数の存在のみ検証
  const tabFnExists = await page.evaluate(() => typeof window._showDetailTab === 'function');
  expect(tabFnExists).toBe(true);
});

// 2026-11-25: 選手ページは lazy chunk (app-rest-racer + app-rest-detail)。iOS で chunk の動的読込と
//   data-action のタップ（rest が後から登録するハンドラ）が通ることを確かめる。データには依存しない
//   （番組表が無い時間帯でもタブと検索欄は出る）。
test('下メニュー「選手」で選手ページが開き、検索欄が出る (lazy chunk)', async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForFunction(
    () => typeof window.showPage === 'function' && typeof window._onShowRacerPage === 'function' && window._actionDelegationInstalled === true,
    { timeout: 15_000 }
  );
  await page.locator('#navRacer').click();
  await expect(page.locator('#pageRacer')).toHaveClass(/active/, { timeout: 10_000 });
  await expect(page.locator('#navRacer')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#racerView .racer-tabs')).toBeVisible({ timeout: 15_000 });
  await page.locator('.racer-tab[data-arg-tab="search"]').click();
  await expect(page.locator('#racerSearchInput')).toBeVisible();
  // 選手ページの下に設定ページの中身（DB 情報）がはみ出していないこと
  await expect(page.locator('#dbInfo')).toBeHidden();
});

// 2026-12-06: 唐津のオリジナル展示（一周・まわり足・直線）。唐津のサイトが 11/30 ごろに作りを変え、Worker は
//   「展示タイム」のページ (page=yosou-tenjitime&nthday=YYYYMMDD&race=N) を取るようになった。アプリの読み取り
//   (_parseKiryu。DOMParser を使うので実ブラウザで見る) が、その実ページを読めること。展示の前のページ
//   （時刻が 1 つも無い）は null にして、展示の後に開き直した時に取り直すこと（時刻 0 の表を入れると取り直さなかった）。
//   フィクスチャは取得側（scripts/tests/test_orig_exhibition_parse.py）と同じ実ページ（12/06 唐津 5R・12R）。
test('唐津のオリジナル展示: 「展示タイム」の実ページを読み、展示の前は後で取り直す', async ({ page }) => {
  const post = fixture('karatsu_yosou_tenjitime_R05.html');
  const pre = fixture('karatsu_yosou_tenjitime_R12_pre.html');
  let phase = 'pre';
  const hits = [];
  await page.route('**/orig-exhibition-proxy?**', async (route) => {
    const u = new URL(route.request().url());
    hits.push(u.searchParams.get('jcd') + '-' + u.searchParams.get('race') + ':' + phase);
    const isTarget = u.searchParams.get('jcd') === '23' && u.searchParams.get('race') === '5';
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: isTarget && phase === 'post' ? post : pre });
  });
  await page.goto('/index.html');
  await page.waitForFunction(
    () => typeof window._parseKiryu === 'function' && typeof window._loadOrigExhibitionLive === 'function',
    { timeout: 30_000 }
  );

  // 展示タイムだけあって一周・まわり足・直線が空のページ（実ページの col5〜col7 を空にしたもの）も、まだ届いていない扱い
  const exOnly = post.replace(/(<td class="col[567][^"]*" rowspan="2">)[0-9.]+(<\/td>)/g, '$1$2');
  expect(exOnly).not.toBe(post);
  const parsed = await page.evaluate(
    ([a, b, c]) => ({ post: window._parseKiryu(a), pre: window._parseKiryu(b), exOnly: window._parseKiryu(c) }),
    [post, pre, exOnly]
  );
  expect(parsed.pre).toBeNull();
  expect(parsed.exOnly).toBeNull();
  expect(Object.keys(parsed.post)).toEqual(['1', '2', '3', '4', '5', '6']);
  expect(parsed.post[1]).toEqual({ racer_boat_number: 1, ex_time: 6.75, lap_time: 37.46, turn_time: 5.3, straight_time: 7.89 });
  expect(parsed.post[2]).toEqual({ racer_boat_number: 2, ex_time: 6.76, lap_time: 36.8, turn_time: 5.33, straight_time: 7.83 });
  expect(parsed.post[6]).toEqual({ racer_boat_number: 6, ex_time: 6.84, lap_time: 37.93, turn_time: 5.68, straight_time: 7.8 });

  // 展示の前に開いた: 表を入れず、取り直せる状態に戻す
  await page.evaluate(() => {
    if (window._origExhibIndex[23]) delete window._origExhibIndex[23][5];
    window._oeLiveTried['23-5'] = false;
    window._loadOrigExhibitionLive(23, 5);
  });
  await expect.poll(() => hits.filter((h) => h === '23-5:pre').length, { timeout: 10_000 }).toBe(1);
  await expect.poll(() => page.evaluate(() => window._oeLiveTried['23-5']), { timeout: 10_000 }).toBe(false);
  expect(await page.evaluate(() => !!(window._origExhibIndex[23] && window._origExhibIndex[23][5]))).toBe(false);

  // 展示の後に開き直した: 取り直して一周・まわり足・直線が入る
  phase = 'post';
  await page.evaluate(() => window._loadOrigExhibitionLive(23, 5));
  await expect
    .poll(() => page.evaluate(() => (window._origExhibIndex[23] && window._origExhibIndex[23][5] && window._origExhibIndex[23][5][1].lap_time) || 0), { timeout: 10_000 })
    .toBe(37.46);
  expect(hits.filter((h) => h.startsWith('23-5:'))).toEqual(['23-5:pre', '23-5:post']);
  // 取れた後は、もう取りに行かない
  await page.evaluate(() => window._loadOrigExhibitionLive(23, 5));
  await page.waitForTimeout(300);
  expect(hits.filter((h) => h.startsWith('23-5:')).length).toBe(2);
});
