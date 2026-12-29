#!/usr/bin/env python3
"""PI-2: assets/app.js を critical / rest に分割

戦略:
  - 起動 ~ top page render に必要な関数 (24 個) を critical に
  - 残り 102 関数 + 関連 state を rest に
  - critical は即時 <script defer>、rest は window.load 後 lazy 化

出力:
  assets/app-critical.js (~50KB before minify)
  assets/app-rest.js     (~150KB before minify)
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP_JS = ROOT / "assets" / "app.js"
OUT_CRITICAL = ROOT / "assets" / "app-critical.js"
OUT_REST = ROOT / "assets" / "app-rest.js"
# Phase 2 完遂続編 (Clearwing): rest からさらに sub-chunk を 2 つ分離。
#   stats: 成績タブ / バックテストタブを開いた時のみ
#   detail: レース詳細ページを開いた時のみ
OUT_REST_STATS = ROOT / "assets" / "app-rest-stats.js"
OUT_REST_DETAIL = ROOT / "assets" / "app-rest-detail.js"
#   racer: 選手ページ（下メニュー「選手」/ 選手名タップ）を開いた時のみ (2026-11-25)
OUT_REST_RACER = ROOT / "assets" / "app-rest-racer.js"

src = APP_JS.read_text()

# 関数定義 (col 0) を brace 深度ベースで抽出（regex は 1 行関数を誤認するため）
def parse_top_level_functions(text: str) -> dict[str, tuple[int, int]]:
    """Return {name: (start_offset, end_offset)} for top-level function declarations."""
    out: dict[str, tuple[int, int]] = {}
    func_re = re.compile(r'^(?:async\s+)?function\s+(\w+)\s*\(', re.MULTILINE)
    for m in func_re.finditer(text):
        name = m.group(1)
        # find body: scan from m.end() — find first `{`, then match braces
        i = text.find('{', m.end())
        if i < 0:
            continue
        depth = 0
        in_str: str | None = None      # current string delimiter
        in_line_comment = False
        in_block_comment = False
        in_template = False
        prev = ''
        end = -1
        j = i
        while j < len(text):
            ch = text[j]
            nxt = text[j + 1] if j + 1 < len(text) else ''
            if in_line_comment:
                if ch == '\n':
                    in_line_comment = False
            elif in_block_comment:
                if ch == '*' and nxt == '/':
                    in_block_comment = False
                    j += 1
            elif in_str:
                if ch == '\\':
                    j += 1   # skip escape
                elif ch == in_str:
                    in_str = None
            elif in_template:
                if ch == '\\':
                    j += 1
                elif ch == '`':
                    in_template = False
            else:
                if ch == '/' and nxt == '/':
                    in_line_comment = True
                    j += 1
                elif ch == '/' and nxt == '*':
                    in_block_comment = True
                    j += 1
                elif ch == "'" or ch == '"':
                    in_str = ch
                elif ch == '`':
                    in_template = True
                elif ch == '{':
                    depth += 1
                elif ch == '}':
                    depth -= 1
                    if depth == 0:
                        end = j + 1
                        break
            j += 1
        if end > 0:
            out[name] = (m.start(), end)
    return out


func_ranges = parse_top_level_functions(src)
funcs: dict[str, str] = {name: src[s:e] for name, (s, e) in func_ranges.items()}


def get_calls(body: str) -> set[str]:
    return set(re.findall(r'(\w+)\s*\(', body)) & set(funcs.keys())


# 「rest 領域」のアンカー: ここに到達したら critical の DFS を止める
REST_ANCHORS = {
    'loadDeferredData', 'learnFromResults', 'learnFromResultsViaWorker',
    '_backfillTodayPredictions', 'savePrediction', 'updateHistoryWithResults',
    'predictRace', 'predictWithScenarios', 'predictScenarios',
    'predictEntryCourses', 'scoreBoatV2', 'l2Predict', 'l2Update',
    '_normalizeFeatures', '_updateFeatureStats', '_applyPlattCalibration',
    '_refitPlattCoeffs', '_extractPlattPairs', 'predictRaceAsync',
    '_syncWorkerState', '_computeClassAttenuation', '_resolveCourse',
    'getL2Features', 'getRacerCourseStyle', 'getRacerCourseWinRate',
    'getRacerForm', 'getStadiumCourseWinRate', 'pairwiseScore',
    'selfStyleScore', 'seriesAdjustmentScore', 'stDivergenceScore',
    'windScoreDelta', 'previewRanks', 'tideScore', 'classifyTidePhase', 'exhibitionZScore',
    'isHeadWind', 'isTailWind', 'linearSlope', 'motorScoreNormalized',
    'motorTrendWarning', 'getEntryDist', 'buildTrifectaProbDist',
    'buildExactaProbDist', '_plackettLuceTrifectaProb',
    '_plackettLuceExactaProb', 'generateBetsV2', 'selectBetsByEV',
    'calcOddsDivergence', 'comparePredictions', 'predictWithProgramsOnly',
    'learnMotorStatsFromPrograms', 'learnExhibitionStatsFromPreviews',
    'learnRacerStFromPreviews', 'learnEntryPatternFromResults',
    'learnSeriesAndPairwiseFromResults', 'updateDBFromResults',
    'getRacerSeriesAdjustment', 'buildInitialDB',
    'openRace', 'refreshThisRace', 'startOddsAutoRefresh',
    'stopOddsAutoRefresh', 'partsHtml', 'familyName', 'motorEvalGrade',
    'starsHtml', 'renderStats', 'renderStatsChart', 'calcTodayStats',
    'runBacktest', 'runBacktestEngine', 'runForwardChainBacktest',
    '_computeCalibrationMetrics', 'runForwardChainNow', '_btParseDate',
    '_rateColor', 'loadSettings', 'saveSetting', 'clearCache',
    'clearHistory', 'rebuildDB', 'resetWeights', 'showErrorLog',
    'copyErrorLog', 'clearErrorLog', '_loadErrorLog',
    'exportHistoryCSV', 'refitPlattCoefficients', '_loadChartLib',
    'checkHit', '_stackedPredict', 'calcEV', '_runLazyBackfillOnce',
    '_scheduleLazyBackfill', 'getOddsForRace', 'calcPopularity',
    'boatBadge', 'predictRaceProgram',
    # 2026-06-29: レース結果オンデマンド補完 (loadAllData/poll から呼ぶが rest に置く)
    '_sweepMissingResults', '_loadResultLive', '_isResultIncomplete', '_mergeResultEntry',
    '_mergeResultIndex', '_applyResultsRaw',
    # 2026-06-30: 直前情報(展示情報)オンデマンド補完
    '_sweepMissingPreviews', '_loadPreviewLive', '_isPreviewIncomplete', '_sweepMissing',
    # 2026-08-11: previews 縮退防止マージ。loadAllData / forceRefresh (critical) からも
    #   呼ぶが、DFS で critical に引き込むと予算超過 (100518B > 100000B) するため
    #   rest 固定。呼出側は typeof guard 付きで、未 load 時は従来の全置換に degrade する
    #   （初回ロードは previewData が null なので失うものが無く無害）。
    '_mergePreviewIndex', '_previewRichness',
    # 2026-12-08: 同じレースの行を 1 つにする（getAccuracy は typeof で呼ぶ）・版の入れ替え（_setupServiceWorker は
    #   typeof で呼ぶ）・更新の知らせ。どれも起動の描画には要らない（critical 予算）。
    '_dedupHistory', '_pageVer', '_swAskVer', '_swWireUpdates', '_swWireController', 'showUpdateToast',
    '_listResultJudge', '_judgePastResults', '_needsResult',
}


def deps_of(start: str, visited: set[str] | None = None, depth: int = 30) -> set[str]:
    if visited is None:
        visited = set()
    if start in visited or depth <= 0:
        return visited
    if start in REST_ANCHORS:
        return visited
    if start not in funcs:
        return visited
    visited.add(start)
    for c in get_calls(funcs[start]):
        if c not in visited and c not in REST_ANCHORS:
            deps_of(c, visited, depth - 1)
    return visited


CRITICAL_SEEDS = [
    'loadAllData', 'renderStadiums', 'getAccuracy',
    'showPage', 'openStadium', 'forceRefresh', 'hardReload',
    '_runIdleTask', '_yieldToMain', '_setupServiceWorker',
    '_setupStadiumDelegation',
    '_renderFreshness', '_noteUpdatedAt', 'setManagedInterval',
    'jstYmd', 'getJSTDate', 'todayStr', 'formatDate',
    'escText', 'sleep', 'cacheKey', 'pf',
    'fetchWithFallback',
    'indexByStadiumRace', 'indexPreviews', 'indexResults',
    '_applyLiveDataMerge',
    'validateApiPayload',   # PA-7: API スキーマ検証
    'cleanOldData', 'saveDB',  # critical setup 直呼び (PI-fix)
    '_filterStalePreviews',  # loadAllData で呼ぶ critical helper
    '_migrateDropStaleTodayHistory', '_cleanStaleHistoryToday',
    'getAccuracy',  # renderStadiums で必須 (critical)
]

critical_funcs: set[str] = set()
for s in CRITICAL_SEEDS:
    if s in funcs:
        deps_of(s, critical_funcs)

rest_funcs = set(funcs.keys()) - critical_funcs

print(f'critical: {len(critical_funcs)} funcs')
print(f'rest:     {len(rest_funcs)} funcs')

# critical body の合計サイズ
crit_body = sum(len(funcs[f]) for f in critical_funcs)
rest_body = sum(len(funcs[f]) for f in rest_funcs)
print(f'critical body: {crit_body:,} chars')
print(f'rest body:     {rest_body:,} chars')

# ----------------------------------------------------------------
# 抽出
# ----------------------------------------------------------------
# 関数を全て探してセットへ振り分けて元ソースから消す
critical_parts: list[str] = []
rest_parts: list[str] = []

# 各関数を順に削除しつつ、所属に応じて critical/rest へ
src_remaining = src
for name, body in funcs.items():
    # 元 src からこの関数本体を削除
    if name in critical_funcs:
        critical_parts.append(body)
    else:
        rest_parts.append(body)
    # body は exact match なので 1 回だけ replace
    src_remaining = src_remaining.replace(body, f'/* MOVED: function {name} */', 1)

# src_remaining = 関数を抜いた残骸 (constants / state / boot inline / bundle markers)
# これは critical に含める（state と constants と boot は critical に必要）
# rest 専用 state があれば後で分離だが、ひとまず全 state を critical に置く

# Clearwing Phase 2c: 一部の BUILD: bundle は rest 専用に振り分け。
#   理由: 例えば backtest 関数群は backtest ページを開いたときにしか呼ばれない。
#         critical に入れると LCP/TBT に悪影響 (~3-4KB の解析時間)。
#   仕組み: src_remaining から該当 BUILD bundle (START〜END) を抜き取り rest_out に prepend。
#         build.mjs が injectBundle するのは canonical app.js への 1 度きりなので、
#         split 後のファイル間で重複しないよう片方からのみ削除する。
REST_ONLY_BUILD_MARKERS = {
    'ANALYSIS_BACKTEST',
    # 2026-11-20: bandit (買い目方式の A/B) と DP gradient (FL 送信) は critical 起動経路から
    #   呼ばれない（critical 内の参照は自モジュール内のみ）。critical 予算 (残り 433B) を空ける。
    'BANDIT',
    'DP_GRADIENT',
    # scoreBoatV2 はレース詳細ページ open 時にしか呼ばれない。critical 入りを避けて
    # LCP/TBT を守る (~12KB minified)。app-rest 側に置く。
    'ANALYSIS_SCORE_BOAT',
    # scoreBoatV2 補正ヘルパ (A-05) — レース詳細でのみ呼ばれる。critical 非搭載。
    'ANALYSIS_SCORE_HELPERS',
    # 2026-11-29: 風による 1 着率の変化の表（自動生成。score_helpers の windScoreDelta が引く）
    'ANALYSIS_WIND_TABLE',
    # 2026-12-01: 選手・モーター・場の成績の集計を読む関数（予想・学習だけが呼ぶ）
    'ANALYSIS_FORM_STATE',
    # Platt scaling / featureStats は学習 (results 受信時) と設定画面のみで呼ばれる。
    'ANALYSIS_CALIBRATION',
    # Tier 3 (2026-05-24): GBDT runtime はレース予測時のみ呼ばれる
    'ANALYSIS_GBDT_RUNTIME',
    # 成績タブ render (renderStats + renderStatsChart) は成績タブ open 時のみ。
    'REPORTING_STATS_PAGE',
    # 日別成績ページ (2026-07-19) — 日別タブ open 時のみ
    'REPORTING_DAILY_STATS',
    # 買い目生成 (PR-2) — レース詳細を開いた時のみ。critical 起動には不要。
    'ANALYSIS_BET_GENERATION',
    # 2026-12-01: L2 の重みと 2 着・3 着の表（自動生成。予想だけが使う）
    'ANALYSIS_L2_WEIGHTS',
    # predict 系はレース詳細を開いた時のみ。critical 起動には不要。
    'ANALYSIS_PREDICT_SCENARIOS',
    'ANALYSIS_PREDICT_RACE',
    'ANALYSIS_PREDICT_PROGRAM',
    # L2 / scoring helpers — レース詳細 / 学習 / 設定でしか呼ばれない
    'ANALYSIS_L2_FEATURES',
    # 2026-11-30: L2 の特徴量の一覧 (src/utils/features.js)。呼ぶのは予想・学習（どれも rest）だけで、起動時には要らない。
    #   critical に入っていたのは、l2_features.js の旧 getL2Features より先に定義するためだった（旧版は 2026-08-11 に
    #   getL2FeaturesV1 へ改名済みで、もう上書きされない）。critical を約 5KB 空ける（99,731 → 94,560B）。
    'FEATURES',
    # 学習バッチ (results 受信時のみ) — critical 起動には不要
    'ANALYSIS_LEARNING',
    # マクール風 結果一覧ビュー — 場一覧の「結果」トグル選択時のみ。critical 起動には不要。
    'REPORTING_STADIUM_RESULTS',
    # 2026-11-20: TOP まもなく締切帯 — predictRace を使うので rest
    'REPORTING_SOON_STRIP',
    # 2026-12-24: 各場のサイトへのリンク。stadium_day.js（読み込みの最後に場カードを描き直す）より前に並ぶ名前にしてある
    'REPORTING_SITE_LINKS',
    'REPORTING_STADIUM_DAY',
    # 2026-11-29: レース名（予選 / 準優勝戦 / 優勝戦 …）の表示。critical（openStadium）からは typeof guard で呼ぶ。
    'REPORTING_RACE_NAME',
    # レース詳細 — 詳細を開いた時のみ (race_detail.js orchestrator + boats + prediction)
    'REPORTING_RACE_DETAIL',
    'REPORTING_RACE_DETAIL_BOATS',
    'DISCOVERY_RACER_STATS',
    # 2026-11-29: 場の特徴（取得と表示）。レース一覧の見出し（rest の race_name.js）から typeof guard で呼ぶ。
    'DISCOVERY_VENUE_TRAITS',
    'REPORTING_VENUE_TRAITS',
    # 2026-12-16: 得点率（公式。取得と表示）。場の特徴と同じく、見出しから typeof guard で呼ぶ。
    'DISCOVERY_SERIES_POINTS',
    'REPORTING_SERIES_POINTS',
    'REPORTING_RACE_DETAIL_PREDICTION',
    'REPORTING_RACE_DETAIL_BETS',
    'REPORTING_RACE_DETAIL_REASON',  # 2026-12-17: 予想の根拠（推奨買い目の代わり）
    # 2026-12-15: 裏ページで選んだ買い方（レース詳細の買い目の下・履歴の lab_bets）。予想を履歴に残す時にも呼ぶので
    #   detail chunk ではなく app-rest に置く（savePrediction が _labBetsFor を typeof で呼ぶ）
    'REPORTING_LAB_PICKS',
    # データ縮退バナー (PR-6) — DB fetch 完了後に描画。critical 起動には不要。
    'REPORTING_DEGRADED_BANNER',
    # 2026-11-25: お気に入り選手（保存・TOP の出走帯・★）。critical からは typeof guard で呼ぶ。
    'REPORTING_RACER_FAV',
    # 2026-11-26: 翌日の出走の取得（TOP のお気に入り欄と選手ページが使う）。
    'DISCOVERY_TOMORROW',
    # 2026-11-29: 配信元（このサイト）が応答しているかの確認。5 分おきの HEAD。critical 起動には不要。
    'DISCOVERY_ORIGIN_HEALTH',
    # 2026-11-26: お気に入り選手の締切前通知（アプリを開いている間）。
    'REPORTING_FAV_NOTIFY',
    'DISCOVERY_PUSH_CLIENT',  # 2026-11-27: Web Push の登録口との通信
    'REPORTING_FAV_PUSH',  # 2026-11-27: 閉じている間も届く締切前通知
    # 2026-11-25: 選手ページ（一覧・検索・詳細）— 下の REST_RACER_BUILD_MARKERS で専用 chunk へ
    'DISCOVERY_RACER_PROFILES',
    'REPORTING_RACER_PAGE',
    'REPORTING_RACER_DETAIL',
}

# Phase 2 完遂続編: rest からさらに lazy sub-chunk へ振り分け。
#   成績タブ / バックテストタブを開いた時のみ download / parse する。
#   page_router.js の _ensureStatsChunk() が showPage('stats'|'backtest') で動的 load。
REST_STATS_BUILD_MARKERS = {
    'ANALYSIS_BACKTEST',       # runBacktestEngine / runForwardChainBacktest / _computeCalibrationMetrics
    'REPORTING_STATS_PAGE',    # renderStats / renderStatsChart
    'REPORTING_DAILY_STATS',   # calcDailyStats / renderDailyStats (2026-07-19 日別成績)
}
# 同 chunk に同梱する UI driver (canonical app.js の rest_parts に存在)
REST_STATS_FUNCTION_NAMES = {
    'runBacktest',
    'runForwardChainNow',
}

# 同じく lazy: レース詳細ページ専用 chunk (openRace を含む 4 bundle)。
#   ユーザが場一覧 → レースをタップした時に動的 load。
#   ~35KB minified の初回 download 削減 (app-rest.min.js から分離)。
REST_DETAIL_BUILD_MARKERS = {
    'REPORTING_RACE_DETAIL',             # openRace orchestrator + header + weather + result + exhibition
    'REPORTING_RACE_DETAIL_BOATS',       # 出走表
    'DISCOVERY_RACER_STATS',             # 2026-11-20: 出走表の長期集計 (data/db/racer_stats_view.json) の取得
    'DISCOVERY_VENUE_TRAITS',            # 2026-11-29: 場の特徴 (data/db/venue_traits.json) の取得
    'REPORTING_VENUE_TRAITS',            # 2026-11-29: 場の特徴の表示（レース一覧の見出しの下）
    'DISCOVERY_SERIES_POINTS',           # 2026-12-16: 得点率（公式。Worker /api/pointrank）の取得
    'REPORTING_SERIES_POINTS',           # 2026-12-16: 得点率（公式）の表示（場の特徴の下）
    'REPORTING_RACE_DETAIL_PREDICTION',  # 番組予想 + 直前予想
    'REPORTING_RACE_DETAIL_BETS',        # 買い目 + 穴予想
    'REPORTING_RACE_DETAIL_REASON',      # 2026-12-17: 予想の根拠（推奨買い目の代わり）
}
# rest_parts から detail chunk へ移す関数 (現状なし、必要に応じて追加)
REST_DETAIL_FUNCTION_NAMES: set[str] = set()

# 同じく lazy: 選手ページ専用 chunk (2026-11-25)。
#   page_router.js の _ensureRacerChunk() が showPage('racer') の時に動的 load
#   (今節成績の組み立てを借りるので detail chunk も一緒に読む)。
REST_RACER_BUILD_MARKERS = {
    'DISCOVERY_RACER_PROFILES',  # data/db/racerDB.json の元の形（名前・かな・コース別成績）の取得
    'REPORTING_RACER_PAGE',      # 一覧（お気に入り / 本日の出走 / 検索）と画面の切替
    'REPORTING_RACER_DETAIL',    # 選手詳細
}

rest_bundle_extracted: list[str] = []
rest_stats_bundles: list[str] = []    # Phase 2 完遂続編: stats lazy sub-chunk
rest_detail_bundles: list[str] = []   # Phase 2 完遂続編: race detail lazy sub-chunk
rest_racer_bundles: list[str] = []    # 2026-11-25: 選手ページ lazy sub-chunk
# sorted() で反復順を固定 — set 反復は PYTHONHASHSEED でプロセス毎に変わり、
#   rest bundle の block 連結順 (= 出力) が非決定的になって build:check 再現性を壊すため。
for marker in sorted(REST_ONLY_BUILD_MARKERS):
    start_tag = f'/* BUILD:{marker}:START */'
    end_tag = f'/* BUILD:{marker}:END */'
    s = src_remaining.find(start_tag)
    e = src_remaining.find(end_tag)
    if s < 0 or e < 0:
        continue
    # 終端タグの行末まで含めて削除
    e_end = src_remaining.find('\n', e + len(end_tag))
    if e_end < 0:
        e_end = e + len(end_tag)
    block = src_remaining[s : e_end + 1]
    # bundle を 3 種類のどれに振り分けるか
    if marker in REST_STATS_BUILD_MARKERS:
        rest_stats_bundles.append(block)
    elif marker in REST_DETAIL_BUILD_MARKERS:
        rest_detail_bundles.append(block)
    elif marker in REST_RACER_BUILD_MARKERS:
        rest_racer_bundles.append(block)
    else:
        rest_bundle_extracted.append(block)
    src_remaining = src_remaining[:s] + src_remaining[e_end + 1 :]

# rest_parts から REST_STATS_FUNCTION_NAMES / REST_DETAIL_FUNCTION_NAMES に該当する
# 関数を抜き出して各 chunk に振り分け
rest_parts_stats: list[str] = []
rest_parts_detail: list[str] = []
rest_parts_filtered: list[str] = []
for body in rest_parts:
    # 関数名を取得 (body は `function NAME(...) {...}` で始まる)
    m = re.match(r'^(?:async\s+)?function\s+(\w+)\s*\(', body)
    name = m.group(1) if m else ''
    if name in REST_STATS_FUNCTION_NAMES:
        rest_parts_stats.append(body)
    elif name in REST_DETAIL_FUNCTION_NAMES:
        rest_parts_detail.append(body)
    else:
        rest_parts_filtered.append(body)
rest_parts = rest_parts_filtered

# ----------------------------------------------------------------
# 出力
# ----------------------------------------------------------------
critical_out = (
    "// PI-2: app-critical.js (auto-generated by scripts/split_app.py)\n"
    "// 編集禁止 — assets/app.js を編集して `python3 scripts/split_app.py` を実行\n"
    "// 起動 + top page render に必要な関数群\n"
    "// rest bundle は別 <script defer> で並列 load される (index.html 参照)\n"
    "\n"
    + src_remaining
    + "\n\n// === Critical functions ===\n"
    + "\n\n".join(critical_parts)
    + "\n"
)

# rest ソース: 関数本体 + rest 専用 BUILD bundle
rest_out = (
    "// PI-2: app-rest.js (auto-generated by scripts/split_app.py)\n"
    "// 編集禁止 — assets/app.js を編集して `python3 scripts/split_app.py` を実行\n"
    "// 詳細・predictor・learning などの非クリティカル関数群\n"
    "// window.load 後に lazy load される (assets/app-rest-stats.js は別 sub-chunk)\n"
    "'use strict';\n"
    "\n"
    + ("\n\n".join(rest_bundle_extracted) + "\n\n" if rest_bundle_extracted else "")
    + "\n\n".join(rest_parts)
    + "\n"
)

# Phase 2 完遂続編 (Clearwing): rest-stats sub-chunk。
#   成績タブ / バックテストタブを開いた時のみ動的 load。
rest_stats_out = (
    "// (auto-generated by scripts/split_app.py)\n"
    "// 編集禁止 — assets/app.js を編集して `python3 scripts/split_app.py` を実行\n"
    "// 成績タブ + バックテストタブ専用 lazy sub-chunk。\n"
    "// page_router.js の _ensureStatsChunk() が showPage('stats'|'backtest') で動的 load。\n"
    "'use strict';\n"
    "\n"
    + ("\n\n".join(rest_stats_bundles) + "\n\n" if rest_stats_bundles else "")
    + "\n\n".join(rest_parts_stats)
    + "\n"
)

# Phase 2 完遂続編: rest-detail sub-chunk。
#   レース詳細ページを開いた時のみ動的 load。
#   openRace + boats + prediction + bets の 4 bundle (~35KB minified) を含む。
rest_detail_out = (
    "// (auto-generated by scripts/split_app.py)\n"
    "// 編集禁止 — assets/app.js を編集して `python3 scripts/split_app.py` を実行\n"
    "// レース詳細ページ専用 lazy sub-chunk。\n"
    "// page_router.js の _ensureRaceDetailChunk() が race click 時に動的 load。\n"
    "'use strict';\n"
    "\n"
    + ("\n\n".join(rest_detail_bundles) + "\n\n" if rest_detail_bundles else "")
    + "\n\n".join(rest_parts_detail)
    + "\n"
)

# 2026-11-25: rest-racer sub-chunk。選手ページを開いた時のみ動的 load。
rest_racer_out = (
    "// (auto-generated by scripts/split_app.py)\n"
    "// 編集禁止 — assets/app.js を編集して `python3 scripts/split_app.py` を実行\n"
    "// 選手ページ（一覧・検索・詳細）専用 lazy sub-chunk。\n"
    "// page_router.js の _ensureRacerChunk() が showPage('racer') の時に動的 load。\n"
    "'use strict';\n"
    "\n"
    + ("\n\n".join(rest_racer_bundles) + "\n" if rest_racer_bundles else "")
)

OUT_CRITICAL.write_text(critical_out)
OUT_REST.write_text(rest_out)
OUT_REST_STATS.write_text(rest_stats_out)
OUT_REST_DETAIL.write_text(rest_detail_out)
OUT_REST_RACER.write_text(rest_racer_out)

print()
print(f'wrote {OUT_CRITICAL}    ({len(critical_out):,} chars)')
print(f'wrote {OUT_REST}         ({len(rest_out):,} chars)')
print(f'wrote {OUT_REST_STATS}   ({len(rest_stats_out):,} chars)')
print(f'wrote {OUT_REST_DETAIL}  ({len(rest_detail_out):,} chars)')
print(f'wrote {OUT_REST_RACER}   ({len(rest_racer_out):,} chars)')
