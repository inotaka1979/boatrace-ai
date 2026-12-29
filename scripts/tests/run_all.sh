#!/usr/bin/env bash
# 全テスト実行スクリプト
# 用途: ローカルおよび CI で利用
#
#   bash scripts/tests/run_all.sh

set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

PASS=0
FAIL=0

step() {
  local label="$1" cmd="$2"
  echo "============================================================"
  echo "▶ $label"
  echo "------------------------------------------------------------"
  if eval "$cmd"; then
    echo "✅ $label PASS"
    PASS=$((PASS+1))
  else
    echo "❌ $label FAIL"
    FAIL=$((FAIL+1))
  fi
  echo ""
}

# 1) Python ユニットテスト
step "Python unit tests (io_utils / time_utils)" \
     "python3 -m unittest scripts.tests.test_io_time -v"

# 1b) PC-1 / PC-8: http_utils ユニットテスト
step "Python unit tests (http_utils)" \
     "python3 -m unittest scripts.tests.test_http_utils -v"

# 1c) REDESIGN Phase 0a: check_freshness ユニットテスト
step "Python unit tests (check_freshness)" \
     "python3 -m unittest scripts.tests.test_check_freshness -v"

# 1c2) PR-7: aggregate_form ユニットテスト
step "Python unit tests (aggregate_form)" \
     "python3 -m unittest scripts.tests.test_aggregate_form -v"

# 1c3) FU-1: archive_daily ユニットテスト
step "Python unit tests (archive_daily)" \
     "python3 -m unittest scripts.tests.test_archive_daily -v"

# 1c4) 2026-08-11: スクレイパのデータ破壊経路ガード
step "Python unit tests (scraper data-loss guards)" \
     "python3 -m unittest scripts.tests.test_scraper_dataloss -v"

# 1d) 2026-05-17: scrape_all._decide_tasks / _is_fresh_today ユニットテスト
step "Python unit tests (scrape_all decide / freshness gate)" \
     "python3 -m unittest scripts.tests.test_scrape_all_decide -v"

# 1d2) 2026-11-11: scrape-all 軽量化（odds 締切窓 / results skip / racedata 並列 / 順序）
step "Python unit tests (scrape-all lightweight targets)" \
     "python3 -m unittest scripts.tests.test_scrape_lightweight -v"

# 1d3) 2026-11-20: 取得元ブロックの検知（403 を再試行しない / 検知後は止める / 中身ゼロの通知）
step "Python unit tests (source block detection)" \
     "python3 -m unittest scripts.tests.test_source_block -v"

# 2026-11-20: 確定済みレースの展示・オッズのアーカイブ後追い
step "Python unit tests (archive backfill)" \
     "python3 -m unittest scripts.tests.test_backfill_archive -v"

# 2026-11-27: 直前情報の気象を data/previews と過去日アーカイブへ（実ページ / 見出しで計測時刻を判定 /
#   async_main を最後まで走らせる = 11/20 から続いた毎回の NameError 終了の再発防止）
step "Python unit tests (exhibition scraper: weather / main routine end to end)" \
     "python3 -m unittest scripts.tests.test_preview_weather"

# 2026-11-20: 選手・モーターの長期集計（月別、解析版 2 の結果だけ、二重計上なし）
step "Python unit tests (long-term racer / motor aggregates)" \
     "python3 -m unittest scripts.tests.test_aggregate_racer_stats -v"
# 2026-11-20: 今節成績を選手番号で引ける形に（racedata 取得後の確定結果で埋める）
step "Python unit tests (series results by racer)" \
     "python3 -m unittest scripts.tests.test_build_series -v"
# 2026-11-20: 開催日タブ（何日目 / 最終日 / 中止）とレース中止の判定
step "Python unit tests (day labels / race cancelled)" \
     "python3 -m unittest scripts.tests.test_day_labels -v"

# 1e) 2026-05-17 B14: 穴予想 (ana_bets) 履歴追跡 smoke test
step "JS tests (ana_bets / checkHit / ana_hit)" \
     "node scripts/tests/test_ana_tracking.js"

# 2) Python シンタックスチェック（main は実行しない）
step "Python parse check" \
     "for f in scripts/scrape_odds_fast.py scripts/scrape_previews.py scripts/scrape_racedata.py scripts/scrape_schedule.py scripts/scrape_tide.py scripts/io_utils.py scripts/time_utils.py scripts/http_utils.py scripts/check_freshness.py; do python3 -c 'import ast; ast.parse(open(\"'\"\$f\"'\").read())' || exit 1; done"

# 3) Bash テスト
step "Shell tests (cron_scrape / cron_monitor)" \
     "bash scripts/tests/test_cron_scrape.bats"

# 4) Bash 構文チェック
step "Shell parse check" \
     "bash -n scripts/cron_scrape.sh && bash -n scripts/cron_monitor.sh && bash -n scripts/setup_cron.sh"

# 5) JS シンタックス
step "index.html JS syntax" \
     "node scripts/tests/_check_html_js.js"

# 6) sw.js 構文
step "sw.js syntax" \
     "node -e 'new Function(require(\"fs\").readFileSync(\"sw.js\",\"utf8\"))'"

# 7) manifest.json 構文
step "manifest.json validity" \
     "python3 -c 'import json; json.load(open(\"manifest.json\"))'"

# 8) JS ヘルパテスト
step "JS helper tests (softmax / safeDiv / safeParse / safeSet / jstYmd)" \
     "node scripts/tests/test_predictor_helpers.js"

# 8b) PA-5 / PC-8: localStorage スキーマバリデータテスト
step "Storage validator tests (_validateLS)" \
     "node scripts/tests/test_storage_validator.js"

# 8c) PB-4 / PC-8: Plackett–Luce 3連単/2連単確率モデルテスト
step "Plackett-Luce probability tests" \
     "node scripts/tests/test_plackett_luce.js"

# 8d) PC-2b / PC-8: 抽出済 純粋ヘルパテスト
step "Pure helper tests (_computeClassAttenuation / _resolveCourse)" \
     "node scripts/tests/test_pure_helpers.js"

# P1-Q11: 極端入力下での softmax / sigmoid / safeDiv 安定性
step "Numerical stability tests (P1-Q11)" \
     "node scripts/tests/test_numerical_stability.js"

# P2-8: ファン手帳パーサ（固定長 Shift-JIS）テスト
step "Fan handbook parser tests (P2-8)" \
     "python3 scripts/tests/test_fan_handbook_parse.py"

# 公式番組表パーサ（boatrace.jp racelist → openapi 互換 programs）回帰テスト
step "Official programs parser tests" \
     "python3 -m unittest scripts.tests.test_programs_parse -v"

# 公式移行 Phase 2: ローカル公式 programs ローダ（wrong-day ガード）
step "Official programs source loader tests" \
     "python3 -m unittest scripts.tests.test_programs_source -v"

# オリジナル展示(鳴門 一周/まわり足/直線)パーサ回帰テスト
step "Original exhibition parser tests (naruto)" \
     "python3 -m unittest scripts.tests.test_orig_exhibition_parse -v"
# 2026-12-06: 唐津のサイトの作り替えで、オリジナル展示を「展示タイム」のページ（日付付き）から取る。
#   Worker /orig-exhibition-proxy の取りに行く先（アプリの読み取りは E2E smoke の _parseKiryu）
step "Worker /orig-exhibition-proxy: upstream URL (karatsu tenjitime / kiryu / fukuoka)" \
     "node scripts/tests/test_orig_exhibition_proxy.mjs"
#   レース詳細: 対応している場でまだ取れていない時は「未対応」でなく「まだ届いていません」
step "Race detail: original exhibition note (not yet / measured / unsupported)" \
     "node scripts/tests/test_orig_exhibition_note.js"

# Epic 12 (P1-B1): 特徴量パイプラインの新旧同一性
step "Features pipeline regression tests (P1-B1)" \
     "node scripts/tests/test_features_pipeline.js"

# Epic 13 (P1-B2): IndexedDB store API
step "IndexedDB store tests (P1-B2)" \
     "node scripts/tests/test_idb_store.js"

# Epic 15 (P2-4): mini-bandit Thompson sampling
step "Bandit (Thompson sampling) tests (P2-4)" \
     "node scripts/tests/test_bandit.js"

# Epic 16 (P2-5): i18n scaffold
step "i18n scaffold tests (P2-5)" \
     "node scripts/tests/test_i18n.js"

# Epic 17 (P2-6): community weights 計算
step "Community weights tests (P2-6)" \
     "python3 scripts/tests/test_community_weights.py"

# Epic 21 (P2-6 拡張): DP gradient ヘルパ
step "DP gradient tests (P2-6 ext / Epic 21)" \
     "node scripts/tests/test_dp_gradient.js"

# 8e) PC-7b / PE-4: build パイプライン (Step 2 = src/utils/safe_storage を bundle 注入)
#     --check モードで「再ビルドしても index.html が変わらない」ことを検証 (CI 再現性ガード)
#     CI 環境では node_modules が無いため、初回のみ npm ci を実施
step "Build pipeline + reproducibility check" \
     "(cd build && [ -d node_modules ] || npm ci --silent --no-audit --no-fund > /dev/null 2>&1; node build.mjs --check > /dev/null)"

# 9) X1 EV/Kelly/乖離テスト
step "X1 EV/Kelly/divergence tests" \
     "node scripts/tests/test_ev_kelly.js"

# 9b) S-01 L1/L2 融合比テスト
step "S-01 blend ratio (l2trainStep) tests" \
     "node scripts/tests/test_blend_ratio.js"

# 9c) A-03 confStars ベースライン超過テスト
step "A-03 confStars (baseline lift) tests" \
     "node scripts/tests/test_conf_stars.js"

# 9d) S-02 買い目生成 (Plackett-Luce Σ=1) テスト
step "S-02 bet generation (PL normalization) tests" \
     "node scripts/tests/test_bet_generation.js"

# 9e) PR-1 黄金レース回帰 snapshot テスト
step "Golden race regression snapshots" \
     "node scripts/tests/test_golden_races.js"

# 9f) PR-6 データ縮退バナー検出テスト
step "S-05 degraded feature banner tests" \
     "node scripts/tests/test_degraded_banner.js"

# 9g2) Web Worker プロトコル smoke（worker 経路の silent 死亡を検出）
step "Web Worker protocol smoke" \
     "node scripts/tests/test_worker_protocol.js"

# 9g2b) 買い目点数 0（買わない）が既定値に化けない / 2連単 0〜10 点
step "Bet count zero / exacta options" \
     "node scripts/tests/test_bet_count_zero.js"

# 2026-11-20: 多視点評価の quick wins（学習リーク / EV 設定 / Kelly 0 / 穴 EV<1 / BOX 表示 / ¥ / escText / TOP 回収率 / i18n）
step "Review quick wins (leak / EV settings / ana / TOP ROI)" \
     "node scripts/tests/test_review_quickwins.js"

# 2026-12-04: 🔥穴予想の選び方（15 倍以上を確率順・古いオッズは使わない・保存と画面が同じ組・EV を出さない）
step "Ana bets (odds >= 15 by probability / fresh odds only / same as detail view)" \
     "node scripts/tests/test_ana_bets.js"

# 2026-11-20: L1 確率変換の当てはめ / 校正の対象 / backtest の確率ベースライン
step "L1 fit / calibration scope / backtest probability baselines" \
     "node scripts/tests/test_l1_calibration_fit.js"

# 2026-11-20: オッズ鮮度と EV / 追い風で穴にしない（2026-12-17: 推奨買い目の欄は出さない）
step "Odds staleness / wind ana / recommendation ROI note" \
     "node scripts/tests/test_odds_staleness_wind.js"

# 2026-12-17: レース詳細の「予想の根拠」（推奨買い目の欄の代わり。寄与の合計 = 予想の計算・L1 の時・◎が変わった時）
step "Race detail: prediction reasons instead of recommended bets" \
     "node scripts/tests/test_race_reason.js"

# 2026-11-20: TOP まもなく締切 / 詳細で直前予想を先頭に / ヘッダの接続表示 / 文字サイズ
step "UX: soon strip / live prediction first / header state" \
     "node scripts/tests/test_ux_soon_strip.js"

# 2026-11-20: レース詳細の長期集計 4 行（コース成績 / 決まり手 / ST / モーター）
step "Race detail: long-term racer stats rows" \
     "node scripts/tests/test_racer_stats_view.js"
# 2026-11-20: 今節成績（前日の racedata を使わない / series.json + 今日の確定結果）
step "Race detail: current series results" \
     "node scripts/tests/test_series_results.js"
# 2026-11-20: TOP の場カード「何日目 / 最終日 / 中止」
step "TOP: stadium day label / cancelled" \
     "node scripts/tests/test_stadium_day.js"
# 2026-11-20: 締切前予想の自動保存（全場の締切 15 分以内、事後生成を減らす）
step "Auto-save pre-close predictions" \
     "node scripts/tests/test_auto_save_preclose.js"
# 2026-11-25: お気に入り選手（保存 / TOP の場一覧の下の出走帯 / ★）と選手ページ（一覧・検索・詳細）
step "Favorite racers: store / TOP strip / marks / entry points" \
     "node scripts/tests/test_racer_fav.js"
step "Racer page: search / list / detail / profile loader / chunk wiring" \
     "node scripts/tests/test_racer_page.js"
# 2026-11-26（第 3 段階）: 選手ごとの出走ログ（data/db/racer_log/NN.json）
step "Racer log: loader / card / committed data" \
     "node scripts/tests/test_racer_log.js"
step "Racer log: build from archived results (scripts/build_racer_log.py)" \
     "python3 -m unittest scripts.tests.test_build_racer_log -v"
# 2026-11-26（第 3 段階 B）: 明日の出走（data/schedule/tomorrow.json）
step "Tomorrow's entries: loader / TOP strip / racer detail / favorites list" \
     "node scripts/tests/test_tomorrow.js"
step "Tomorrow's entries: scrape raceindex (scripts/scrape_tomorrow.py)" \
     "python3 -m unittest scripts.tests.test_scrape_tomorrow -v"
# 2026-11-26（第 3 段階 C）: お気に入り選手の締切前通知（アプリを開いている間）
step "Favorite racers: deadline notice (setting / due / once per race / toast / system notification / SW click)" \
     "node scripts/tests/test_fav_notify.js"
# 2026-11-27: 閉じている間も届く締切前通知（Web Push）
step "Web Push: payload encryption (RFC 8291 example) + VAPID (RFC 8292)" \
     "node scripts/tests/test_push_crypto.mjs"
step "Web Push: worker endpoints / per-minute check / cron dispatch (cloudflare-worker/push.js)" \
     "node scripts/tests/test_push_worker.mjs"
step "Web Push: app side (enable / sync / disable / test / SW push / open from notification)" \
     "node scripts/tests/test_fav_push.js"
step "Post-deploy check of Web Push (scripts/verify_push.sh)" \
     "python3 -m unittest scripts.tests.test_verify_push"
# 2026-11-25（第 2 段階）: Worker /racer-proxy（公式の選手ページ: 今後の出場予定・過去 3 節）
step "Worker /racer-proxy: official racer page parse" \
     "node scripts/tests/test_racer_proxy_parse.js"
step "Worker /racer-proxy: endpoint (cache / rate cap / upstream block pause / CORS)" \
     "node scripts/tests/test_racer_proxy_endpoint.mjs"
# 2026-11-25: デプロイ後の /racer-proxy の確認（deploy-worker.yml から呼ぶ scripts/verify_racer_proxy.sh）
step "Post-deploy check of /racer-proxy (scripts/verify_racer_proxy.sh)" \
     "python3 -m unittest scripts.tests.test_verify_racer_proxy"
# 選手ページのテストを別の日時でも走らせる（書いた日にだけ通るテストを残さない）。
#   級の適用開始（1/1・7/1）の後、日付が変わる直前、過去の日付。
# 2026-12-01: 注目レース（⭐）の「結果が確定」の通知は、1 レースにつき 1 日 1 回。印は、付けた日のレースのもの
#   （知らせた記録を覚えていなかったので、読み込み直すたびに同じ通知が出ていた）
step "Watched races: the result notice fires once per race per day / stars belong to the day they were set" \
     "node scripts/tests/test_watched_notify.js"
# 2026-12-29: 前の日の結果・展示・オッズを今日の分として使わない（中身の日付 race_date で見る・日付が変わったら捨てる）
step "Yesterday's results / exhibition / odds are never used as today's" \
     "node scripts/tests/test_stale_day_data.js"
# 2026-12-29: 夜の最後のレースなど、結果の付いていない前の日の行に、翌日以降の起動で結果を付ける
step "Past days: unjudged history rows get their results on a later start" \
     "node scripts/tests/test_past_results.js"
# 2026-12-29: 起動直後の枠・レース詳細のタブ・オッズの待ちの表示・成績のグラフ・検証の画面
step "Screens: launch placeholder, detail tab kept on redraw, odds waiting text, stats chart" \
     "node scripts/tests/test_screen_fixes.js"
step "Racer tests under other dates (no real-clock dependence)" \
     "( for w in 2027-01-05T09:00:00+09:00 2027-07-02T23:55:00+09:00 2025-03-01T00:10:00+09:00; do for f in test_racer_fav.js test_racer_page.js test_racer_log.js test_tomorrow.js test_fav_notify.js test_watched_notify.js test_fav_push.js test_push_worker.mjs test_push_crypto.mjs test_preview_weather.mjs test_preview_weather_app.js test_worker_serve_stale.mjs test_worker_payout_carry.mjs test_worker_late_payouts.mjs test_worker_programs_eve.mjs test_worker_close_times.mjs test_stadium_waiting.js test_venue_site.mjs test_race_name.js test_origin_guard.js test_venue_traits.js test_series_points.js test_worker_pointrank.mjs test_wind_score.js test_worker_protocol.js test_absent_boats.js test_absent_worker.mjs test_l2_pretrained.js test_order_model.js test_form_state.js test_form_loader.js test_build_form.mjs test_features_pipeline.js test_race_list_hit.js test_hit_consistency.js test_exacta_hidden.js test_daily_rollup.js test_deadline_lock.js test_learn_once.js test_app_update.js test_settings_model_status.js test_data_sources_freshness.js test_stale_day_data.js test_past_results.js; do FAKE_NOW=\$w node -r ./scripts/tests/_fake_clock.js scripts/tests/\$f >/dev/null 2>&1 || { echo \"FAIL: \$f at \$w\"; exit 1; }; done; done )"
# 2026-11-25: 意図した見た目の変更の申告（tests/e2e/vrt-baseline-request → VRT の baseline を自動で差し替える）
step "VRT baseline request (scripts/vrt_request.sh)" \
     "python3 -m unittest scripts.tests.test_vrt_request -v"

# 2026-11-20: 未定義参照の静的検査（app.js / worker / src）と main→worker の state 同期の網羅性
step "no-undef: app.js / worker / src (AST globals)" \
     "node scripts/tests/test_no_undef.mjs"
step "Worker state sync list covers what the predictor reads" \
     "node scripts/tests/test_worker_sync_list.mjs"

# 2026-11-20: Cloudflare Worker の KV 書込枠（heartbeat 間引き / put 失敗の可視化）
step "Cloudflare Worker KV write budget" \
     "node scripts/tests/test_worker_kv_budget.mjs"

# 2026-11-20: 表示済みの展示が消えない（Worker の KV 引き継ぎ + アプリの poll マージ）
step "Exhibition data is never dropped (Worker carry + app merge)" \
     "node scripts/tests/test_preview_carry.mjs"
# 2026-11-27: 直前情報の気象と、展示データ (boats) の形（Worker / アプリ）。風向の番号 = 公式ページの矢印
step "Worker: weather from the official page / boats keyed by boat number" \
     "node scripts/tests/test_preview_weather.mjs"
step "App: boats shape / weather from live sources / wind direction meaning" \
     "node scripts/tests/test_preview_weather_app.js"
# 2026-11-27: KV の文書が「古い」と判定された時の経路で、取ってあった展示・確定結果を消さない
#   （本番で展示 57 レース分が消えた件。cron 稼働中は古いと判定されない / 引き継ぐ / 読めない時は書かない）
step "Worker: the stale-KV path never drops exhibitions or finished results" \
     "node scripts/tests/test_worker_serve_stale.mjs"
# 2026-12-01: 上流の行と KV の行を重ねる時に、払戻を消さない
#   （上流が「着順あり・払戻が空」の行を配った日、結果の窓を過ぎたレースの払戻が /api/results から消えた）
step "Worker: payouts are never dropped when the upstream row and the KV row are merged" \
     "node scripts/tests/test_worker_payout_carry.mjs"
# 2026-12-01: 確定済みなのに払戻が 1 種別も無いレースを、結果の窓（締切 + 6 時間）を過ぎた後も取り直す
#   （消えた払戻が、その日のうちは戻らなかった。15 分に 1 回・余った枠の中で・1 回 6 ページまで）
step "Worker: finished races without any payout are re-fetched after the result window (late backfill)" \
     "node scripts/tests/test_worker_late_payouts.mjs"
# 2026-11-28: 朝、上流 (openapi) が当日分に切り替わる前でも、今日の番組表を出す
#   （この日の朝、番組表がどの経路からも当日分に切り替わらず、開催中の 14 場すべてが「次節」と表示された）
step "Programs ahead of the day: scrape tomorrow's racelist the evening before (scripts/scrape_programs_tomorrow.py)" \
     "python3 -m unittest scripts.tests.test_scrape_programs_tomorrow"
step "scrape-all workflow: starts from the branch tip / once-a-day cron lines / time left for the commit / form update step" \
     "python3 -m unittest scripts.tests.test_scrape_all_workflow"
# 2026-12-08: Dependabot の自動マージが、この job 自身のチェックを待って毎回 25 分で時間切れになっていた
step "Dependabot auto-merge: waits for the other checks (not itself), merges only when gate is green" \
     "python3 -m unittest scripts.tests.test_dependabot_automerge_workflow"
# 2026-12-28: iPhone の夜の確認が、GitHub の Mac を借りられずに 7 回中 6 回、始まる前に打ち切られていた
step "iOS nightly smoke: retries only when no Mac was assigned, never hides a real failure" \
     "python3 -m unittest scripts.tests.test_ios_smoke_nightly"
step "Worker: programs from the evening before / rows of another day never mix into today's" \
     "node scripts/tests/test_worker_programs_eve.mjs"
# 2026-12-06: 場が遅らせた・早めた締切を、公式のページの「締切予定時刻」から番組表と通知の索引に入れる
#   （12/06 の唐津: 番組表は 12R 14:42 のまま、場は 14:20 に戻していた）
step "Worker: close times moved by the venue (official 'close time' row -> programs / push index / scrape windows)" \
     "node scripts/tests/test_worker_close_times.mjs"
step "TOP: a venue racing today without programs shows 'waiting', not 'next series'" \
     "node scripts/tests/test_stadium_waiting.js"
# 2026-12-24: 各場のサイトへのリンク（レース一覧の見出し・TOP の今日レースの無い場のカード）
step "Venue site links: 24 venues match the Worker table, shown in the race list heading and on idle cards" \
     "node scripts/tests/test_venue_site.mjs"

# 2026-11-29: レース名（予選 / 一般 / 準優勝戦 / 優勝戦 …）の表示
#   （ユーザー報告「レースが一般戦なのか優勝戦なのかとかがわからない」。取得側は test_programs_parse / test_scrape_all_decide）
step "Race names: qualifier / semi-final / final shown in the race list, results list and race detail" \
     "node scripts/tests/test_race_name.js"

# 2026-11-29: 配信元の障害（GitHub Pages が 2 時間半 404 を返した）に備える
#   - sw.js: 配信元がエラーを返す時も、端末の控えで開く / 静的ファイルの控えを入れ直す
#   - 「更新」「再試行」: 配信元の応答を確かめてから控えを消す / 下メニューの「更新」は控えを消さない
#   - 番組表: Worker が読めない朝、同じサイトの前日の分を採用せず上流へ進む
step "Service worker: fall back to the saved copy when the site answers with an error" \
     "node scripts/tests/test_sw_fallback.js"
step "Origin guard: refresh buttons keep the saved copy / stale own programs fall through to upstream" \
     "node scripts/tests/test_origin_guard.js"
#   - 予備の置き場に置くファイル一式を作る道具（scripts/make_standby_site.py、docs/RUNBOOK.md §17）
step "Standby site bundle (scripts/make_standby_site.py)" \
     "python3 -m unittest scripts.tests.test_make_standby_site"

# 2026-11-29: CLAUDE.md を短く保つ（作業のたびに全文が読み込まれる。経過を足し続けて 27 万バイトになっていた）
#   - CLAUDE.md の上限・経過の節を置かない・挙げている名前（ファイル / 関数 / 定数）が実在する
#   - 経過は docs/history/。一覧 (README.md) は scripts/build_history_index.py が見出しから作る（古ければ落ちる）
step "CLAUDE.md stays short / history index is current (docs/history)" \
     "python3 -m unittest scripts.tests.test_claude_md_budget"

# 2026-11-29: 場の特徴（利用者の依頼「各場の特徴の詳細を調べれますか？インが強いとかどんな風が吹くとアウトが強くなるとか」）
#   - 集計: 上流の過去 3 年の結果 → data/db/venue_traits.json（風の影響はレース番号と季節をそろえ、全国の値へ縮める）
#   - 表示: レース一覧の見出しの下（たたんだ 1〜2 行 + 開いた時の表）。実物のデータを取得側と共有
step "Venue traits: generator (course / kimarite / wind effects from 3 years of results)" \
     "python3 -m unittest scripts.tests.test_build_venue_traits"
step "Venue traits: card under the race-list heading (real data file)" \
     "node scripts/tests/test_venue_traits.js"

# 2026-12-16: 開催中の各場の得点率（公式・レース場のサイト。Worker /api/pointrank）をレース一覧の見出しの下に出す
step "Series points rate: card under the race-list heading" \
     "node scripts/tests/test_series_points.js"

# 2026-11-29: 予想の風の採点を、過去 3 年の集計の表に置き換えた / 展示が届く前のレースで 1 号艇に展示の加点が付いていた
#   - 表の引き方（風の区分・場・コース）、採点（波高・交差項は無い）、理由の文、埋め込みの表と月 1 回のデータの差
#   - 展示の順位 (previewRanks): 4 艇分そろっていなければ順位を付けない（本番の応答 4 行で、予想・学習の両方）
step "Wind scoring table / exhibition ranks before the exhibition arrives" \
     "node scripts/tests/test_wind_score.js"

# 2026-11-29: 欠場の艇を予想から外す（利用者の報告「欠場になった選手が予想に入っている」）
#   - アプリ: 欠場の見分け（番組表・直前情報の印 / 展示タイムがその艇だけ無い / 結果の着順コード）、出走する艇だけの
#     予想（進入は内へ詰める）、履歴・学習、画面の「欠場」。本番の応答 3 レース
#   - Worker: 公式ページの is-miss を読む（展示の前でも）、previews に印を書いて引き継ぐ。実ページ 3 枚
#   - 取得スクリプト: 出走表・直前情報の is-miss → racer_absent
step "Absent boats: app (predictions without the absent boat / display)" \
     "node scripts/tests/test_absent_boats.js"
step "Absent boats: worker (is-miss on the official page -> racer_absent)" \
     "node scripts/tests/test_absent_worker.mjs"
step "Absent boats: scrapers (racelist / beforeinfo / archive)" \
     "python3 -m unittest scripts.tests.test_absent_scrapers"

# 2026-11-30: 学習の層 (L2) の最初の重みを当てはめた値に / 平均 ST・風の表を特徴量に / L1 との混ぜ方を固定 /
#   L1 の確率の式を 1 か所に / 端末の学習（学習率・worker への同期・対戦成績の順番）/ 保存の移行 v7
#   2026-12-01 (MODEL_VERSION 5): 全データの集計を特徴量に / 重みは「展示あり・朝」×「コース 1〜6」の 12 組 /
#   集計が無い時は L1 だけ / 端末の学習は止めた / 保存の移行 v8
step "L2 weights (12 blocks x 95 features) / blend / no statistics -> L1 only / on-device learning off / schema v8" \
     "node scripts/tests/test_l2_pretrained.js"
#   その重みを当てはめる道具（scripts/fit_l2_weights.mjs: アプリの実物を過去日に流す features → 当てはめ fit-model →
#   アプリのソースにする emit → 記録からの集計 eval）
step "Weight fitting tool (features / fit-model / emit / eval)" \
     "node scripts/tests/test_fit_l2_weights.mjs"
#   裏ページ（lab.html）: 買い方の比べの集計（条件で絞る・回収率の幅・月ごと）
step "Bet comparison lab page (assets/lab.js)" \
     "node scripts/tests/test_lab_page.js"
#   2026-12-24: 裏ページの「最近」の表を 1 日ずつ足す（scripts/lab_recent.mjs・update-lab-recent.yml）
step "Lab recent table: add finished days (scripts/lab_recent.mjs)" \
     "node scripts/tests/test_lab_recent.mjs"
#   買い方の比べの買い目・払戻の読み方（scripts/bet_compare.py。numpy が無ければ飛ばす）
step "Bet comparison picks / payouts (scripts/bet_compare.py)" \
     "python3 -m unittest scripts.tests.test_bet_compare -v"
#   裏ページで選んだ買い方をレース詳細に出す（src/reporting/lab_picks.js。組の選び方と金額の割り振りが bet_compare.py と同じ）
step "Lab picks in race detail (src/reporting/lab_picks.js)" \
     "node scripts/tests/test_lab_picks.js"
#   オッズの券種（単勝・複勝・2連複・拡連複・3連複も読んで出す。3連複・拡連複は開いているレースだけ取る）
step "Odds of all bet types (assets/app.js _oddsTableRows / renderOddsSection)" \
     "node scripts/tests/test_odds_kinds.js"
#   裏ページで選んだ買い方の成績（履歴の lab_bets → 結果で lab_res → 成績タブの表）
step "Lab picks results in stats tab (lab_bets / _labJudge / _labStatsHtml)" \
     "node scripts/tests/test_lab_results.js"
#   2026-12-15: 全レースを同じ条件で比べる（Worker が締切 1〜5 分前のオッズを 5 分ごとに控え、アプリがそのオッズで組にする）
step "Lab fair compare: pre-close odds kept by the Worker (cloudflare-worker/lab_odds.js)" \
     "node scripts/tests/test_worker_lab_odds.mjs"
#   当てはめの解き方（scripts/clogit_bc.mjs: L-BFGS・コースごとの重み・まれな印は重み 0）
#   2026-12-16: 公式の得点率（Worker が公式の得点率のページを読む。アプリは自前の計算と並べ、大きく違えば使わない）
step "Official points rate via the Worker (cloudflare-worker/points_official.js /api/pointrank)" \
     "node scripts/tests/test_worker_pointrank.mjs"
step "Conditional logit with per-course weights (scripts/clogit_bc.mjs)" \
     "node scripts/tests/test_clogit_bc.mjs"

# 2026-12-01: 全データ（10 年ぶん）の集計を予想に使う
#   （利用者の依頼「時間がかかってもいいので今わかるデータは全て活用して分析しまずは的中率を上げてください」）
#   - 集計 (data/db/form.json) の読み方（アプリ）と足し方: 並び・半減期・その日の結果を混ぜない・足し直し・取得元の違い
#   - 毎晩の更新 (scripts/build_form.mjs): 取得元を合わせる・当日ぶんは 21 時から・待つ条件・足し直し・コマンド
#   - アプリの読み込み: 版の違う・古いファイルを読まない / 届いたら描き直す / 開いたままの端末の取り直し
step "Statistics (form): reader in the app / day updater / no same-day leak / re-apply / source differences" \
     "node scripts/tests/test_form_state.js"
step "Statistics (form): nightly update (merge sources / evening rule / waiting / re-apply / CLI)" \
     "node scripts/tests/test_build_form.mjs"
step "Statistics (form): app loader (version / older file / re-render / refresh on a device left open)" \
     "node scripts/tests/test_form_loader.js"

# 2026-11-30: 2 着・3 着の計算（Plackett–Luce → コースの表 + 2 着用・3 着用の重み）/ 「自動」の買い方は確率順
step "Order model: 2nd/3rd place (course tables + place weights) / auto bet method = by probability" \
     "node scripts/tests/test_order_model.js"

# 9g2x) 今節成績(racedata)が空のまま一日ロックされない
step "racedata empty lock-in guard (今節成績)" \
     "python3 -m unittest scripts.tests.test_racedata_empty_lockin"

# 9g2w) 自動更新(90秒 poll)がオンデマンド到着で再描画される
step "Auto-refresh re-render key (on-demand data)" \
     "node scripts/tests/test_auto_refresh_render.js"

# 9g2y) 「更新」で表示済みの結果/展示が消えない（全置換の取り残し防止）
step "Refresh must not drop displayed results/previews" \
     "node scripts/tests/test_refresh_no_data_loss.js"

# 9g2z) 校正 再フィットのフィードバックループ（raw_probs で fit する）
step "Calibration refit feedback loop (raw probs)" \
     "node scripts/tests/test_calibration_feedback.js"

# 9g2a) critical→rest 到達性 lint（PJ Phase 致命バグの再発防止 lint 自体の回帰）
step "critical→rest reachability lint (AST)" \
     "node scripts/tests/test_build_lint.mjs"

# 9g2b) Cloudflare Worker HTTP 層（refresh-now 認証/throttle・CORS 許可リスト）
step "Cloudflare Worker endpoint (auth / CORS)" \
     "node scripts/tests/test_worker_cf_endpoint.mjs"

# 9g2b2) 2026-11-11: sentinel Worker（本体の外形監視・自己復旧の状態遷移）
step "Cloudflare sentinel Worker (monitor / self-heal)" \
     "node scripts/tests/test_sentinel_worker.mjs"

# 9g3) look-ahead leakage 回帰（締切前予想の lock-in）
step "Prediction lock-in (leakage guard)" \
     "node scripts/tests/test_prediction_lockin.js"

# 9g3a) 2026-12-08: レース一覧の「的中」を、成績と同じ締切前の買い目で判定する（場・R の型の違いで履歴を見つけられなかった）
step "Race list hit marks match the stats page" \
     "node scripts/tests/test_race_list_hit.js"
# 9g3a2) 2026-12-08: 的中の判定を全画面で 1 つに（同着・失格・訂正・日付の変わり目・重複行・結果の後の予想は数えない）
step "One hit judgement for every screen (list / detail / stats / TOP / daily)" \
     "node scripts/tests/test_hit_consistency.js"
# 9g3a2b) 2026-12-10: 2連単を買っていない時は、成績・日別・検証に 2連単の数を出さない（的中率は買ったレースで割る）
step "Exacta rows are hidden when no exacta was bought (stats / daily / verify)" \
     "node scripts/tests/test_exacta_hidden.js"
# 9g3a3) 2026-12-08: 閉じていた間のレースも、締切の時点の予想（展示込み）で記録する。結果を集計に入れる前に確定する
step "Deadline lock: record the prediction made from pre-deadline information" \
     "node scripts/tests/test_deadline_lock.js"
# 9g3a4) 2026-12-08: 当日の結果・展示を、端末の集計に 1 レース 1 回だけ入れる（起動のたびに足し直していた）
step "Same-day learners apply each race once" \
     "node scripts/tests/test_learn_once.js"
# 9g3a5) 2026-12-08: 新しい版が 1 回目の起動から動く（見張り役・controllerchange・更新の知らせ・戻った時の確認）
step "App update: new version runs from the first launch" \
     "node scripts/tests/test_app_update.js"
# 9g3a6) 2026-12-09: 設定の「予測モデル状態」— 校正の件数は当てはめと同じ決まりで数える・止めた学習は止めていると出す
step "Settings: model status matches what the app actually does" \
     "node scripts/tests/test_settings_model_status.js"
# 2026-12-16: 設定の「データソース」— 出走表は取得時刻の JST の日付で色を決める（夕方に赤にならない）
step "Settings data sources: programs freshness by JST date" \
     "node scripts/tests/test_data_sources_freshness.js"

# 9g3b) 2026-11-14: TOP の成績サマリーが「0 判定済 / 0 的中」のまま更新されない不具合の回帰
step "TOP summary / backfill (hit counts shown promptly)" \
     "node scripts/tests/test_top_summary.js"

# 9g4) L2 コース主効果の二重計上 回帰
step "L2 course prior (double-count guard)" \
     "node scripts/tests/test_course_prior.js"

# 9g) PR-11 オフライン履歴バックテスト CLI テスト
step "A-02 offline backtest CLI tests" \
     "node scripts/tests/test_backtest_offline.mjs"

# 10) X2 正規化テスト
step "X2 normalization tests" \
     "node scripts/tests/test_normalization.js"

# 11) X3 進入予想テスト
step "X3 entry prediction tests" \
     "node scripts/tests/test_entry_predict.js"

# 12) X4 環境データテスト
step "X4 environment (tide / wind / storm) tests" \
     "node scripts/tests/test_environment.js"

# 13) X5 シナリオ展開テスト
step "X5 scenario / grade tests" \
     "node scripts/tests/test_scenarios.js"

# 14) X6 節間 / 対戦相性テスト
step "X6 series / pairwise tests" \
     "node scripts/tests/test_series_pairwise.js"

# 15) X7 バックテストテスト
step "X7 backtest engine tests" \
     "node scripts/tests/test_backtest.js"

# 15b) 履歴重複 dedup テスト (2026-06-29: 型不一致二重登録の回帰防止)
step "history dedup tests" \
     "node scripts/tests/test_history_dedup.js"

# 15c) レース結果オンデマンド補完テスト (2026-06-29: 夜の結果/払戻停止の解消)
step "result on-demand tests" \
     "node scripts/tests/test_result_ondemand.js"

# 15d) 直前情報(展示情報)オンデマンド補完テスト (2026-06-30: 朝の展示取りこぼし解消)
step "preview on-demand tests" \
     "node scripts/tests/test_preview_ondemand.js"

# 16) F13 自己決まり手スコアテスト
step "F13 self-style score tests" \
     "node scripts/tests/test_self_style.js"

# 17) Clearwing Phase 5: snapshot tests
#     discovery / analysis / context / capabilities / math の出力固定
#     更新したいときは UPDATE_SNAPSHOTS=1 node scripts/tests/test_snapshots.js
step "Clearwing snapshot tests" \
     "node scripts/tests/test_snapshots.js"

# 18) Clearwing Phase 6: 退行禁止パターン検出 (deprecated patterns regression guard)
#     AbortSignal.timeout 直接呼出 / 層責務違反 / @ts-ignore 等を検出
step "Clearwing deprecated pattern detector" \
     "node scripts/tests/test_deprecated_patterns.js"

# 19) rt-fix3 (2026-06-27): 鮮度バッジがデータ世代基準で stale を隠さないこと
step "Status banner freshness semantics (rt-fix3)" \
     "node scripts/tests/test_status_banner_freshness.js"

# 20) rt-fix3 (2026-06-27): 出走表タブからの「◯日目」抽出
step "Day label extraction (rt-fix3)" \
     "python3 -m unittest scripts.tests.test_day_label -v"

# 21) 2026-07-19: raceresult markup 変更 (払戻ラベル th→td rowspan) の回帰固定
step "raceresult parse — worker.js (2026-07 markup)" \
     "node scripts/tests/test_raceresult_parse.js"
step "raceresult parse — scrape_results.py (2026-07 markup)" \
     "python3 -m unittest scripts.tests.test_raceresult_parse -v"

# 22) 2026-07-19: 日別成績ページ (的中率/回収率の日別集計) の回帰固定
step "daily stats aggregation (calcDailyStats)" \
     "node scripts/tests/test_daily_stats.js"
# 22a) 2026-12-13: 記録を消す前に日ごとの合計を残す（日別成績を 30 日分ためる。起動時 500 件・保存 2,000 件・容量あふれ 1,000 件）
step "Daily totals survive history trimming (30-day daily stats)" \
     "node scripts/tests/test_daily_rollup.js"

echo "============================================================"
echo "Result: ${PASS} passed, ${FAIL} failed"
echo "============================================================"
exit $FAIL
