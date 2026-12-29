# CLAUDE.md — BoatRace Oracle

> この文書は作業のたびに全文が読み込まれる。**決まりと現在の状態だけ**を書き、短く保つ
> （上限は `scripts/tests/test_claude_md_budget.py`）。いつ・何を・なぜ直したかは `docs/history/`
> （一覧は `docs/history/README.md`）、障害の時の手順は `docs/RUNBOOK.md` に書く。

## 1. 概要

競艇（ボートレース）の AI 予想 PWA。全 24 場の全レースを予想する。iPhone のホーム画面に追加して使う。
予想は参考情報で、的中を保証しない。

- アプリ: GitHub Pages。リポジトリ `inotaka1979/boatrace-ai` の main がそのまま公開される
  （https://inotaka1979.github.io/boatrace-ai/）
- データの中継: Cloudflare Worker `boatrace-scrape-trigger`
  （https://boatrace-scrape-trigger.inotaka1979.workers.dev）と、その監視役 `boatrace-sentinel`
- データの元: 上流 openapi（`https://boatraceopenapi.github.io/{programs,previews,results}/v2/today.json`。
  非公式・約 30 分間隔。過去日は `v2/YYYY/YYYYMMDD.json`）と、公式サイト boatrace.jp

## 2. やり取りと作業の決まり

- 返事は日本語で、短く平易に。利用者は iPhone で読む。頼む操作は 1 つずつ。質問は文章でする（選択式の画面は使わない）。
- 秘密の値（パスワード・認証コード・鍵）は、チャットに書いてもらわない。
- PR は 1 回作ったら足さない。追加の変更も CI の修正も、新しい PR にする。マージは利用者が行う（自分でマージ・承認しない）。
- 頼まれていない作業をした時は、そう明記する。確かめられなかったことは、確かめられなかったと書く。
- 作業の経過は `docs/history/` に書く（書き方は同 README）。ここに足すのは決まり・変わった構成・残った課題だけ（各 1〜3 行）。

## 3. 構成

```
index.html / manifest.json / sw.js / icon-*.png   アプリの殻・PWA・service worker
assets/app.js                  ソース（src/** の部品が BUILD: の目印の間に注入される）
assets/app-critical.min.js     起動に要る分
assets/app-rest.min.js         残り（critical の次に読む）。必要な時だけ読む分: app-rest-{detail,stats,racer}.min.js
assets/worker.js / worker_predictor.js   予測用 Web Worker（worker_predictor.js は自動生成。学習だけ手書き）
src/{utils,context,discovery,analysis,reporting,types}/   部品。discovery = 取得 / analysis = 計算 /
                               reporting = 表示・保存（通信しない）/ context = 状態
build/build.mjs  scripts/split_app.py    ビルド（注入 → critical / rest の分割 → minify → sw.js の版と ?v= を同期）
cloudflare-worker/             本体 Worker（worker.js / push.js）と sentinel/
scripts/*.py                   取得・集計（入口は scrape_all.py）。scripts/tests/ = テスト（run_all.sh）
data/**                        取得したデータ（workflow が commit する。手で直さない）
```

データの流れ:

- 番組表・展示と気象・結果: アプリ → Worker `/api/{programs,previews,results}`（KV。上流 + Worker が公式ページから取った分）
  → 同じサイトの `data/programs/today.json`（番組表だけ。今日の行がある時）→ 上流 → 端末の控え。
- オッズ: Worker `/odds-proxy`（締切前のレースをその都度）と `data/odds/today.json`。
  ほかの Worker の口: `/beforeinfo-proxy` `/result-proxy` `/racer-proxy` `/orig-exhibition-proxy` `/push/*` `/health` `/api/refresh-now`。
- 同じサイトの `data/` から読むもの: `db/`（racerDB・racer_ext・racer_stats_view・racer_log/・stadiumDB・venue_traits・form）、
  `racedata/`（今節成績。today・series・points）、`schedule/`（day_labels・next_open・tomorrow）、tide、orig_exhibition、photos。
- Worker の cron: 5 分毎（JST 8〜22 時）・30 分毎（夜）= データ更新、毎分 = 締切前通知。sentinel は 5 分毎。
- GitHub Actions: `scrape-all.yml`（`scripts/scrape_all.py`: 結果・展示・オッズ・番組表・今節成績・
  翌日の出走と番組表・アーカイブと集計）ほか（月に 1 回の `build-venue-traits.yml` = 場の特徴）。
  `data/**` を main に commit し、Pages が公開する。
- `cloudflare-worker/**` が main に入ると、`deploy-worker.yml` が本体と sentinel をデプロイして確かめる
  （/health・/racer-proxy・/push・cron）。手動の wrangler 操作は要らない。

## 4. 開発の手順

- ビルド: `cd build && node build.mjs && python3 ../scripts/split_app.py && node build.mjs`
  （`src/` や `assets/app.js` を変えたら必ず。生成物も commit する。BUILD: の目印の間は手で直さない）
- 全検査: リポジトリ直下で `npm run gate`（eslint → prettier → tsc → `scripts/tests/run_all.sh` → build:check。
  約 5 分。裏で動かしてログを取る）
- commit の前に pre-commit（lint・format・type・build:check）が走る。走らない環境では `git -c core.hooksPath=.husky commit`。
- E2E（クラウドの開発環境）: `PW_CHROMIUM_PATH=/opt/pw-browsers/chromium make test-e2e-local`（RUNBOOK §3.1）。
  見た目の比較 (VRT) は CI だけ。見た目を意図して変える時は `tests/e2e/vrt-baseline-request`（RUNBOOK §10.2）。
- rest の部品を足す時に触る所: `src/…` のファイル → `build/build.mjs` の modules → `assets/app.js` の BUILD の目印 →
  `scripts/split_app.py` の `REST_ONLY_BUILD_MARKERS`（必要な時だけ読む分は `REST_{DETAIL,STATS,RACER}_BUILD_MARKERS`）→
  `eslint.config.mjs` の no-undef の一覧 → 新しいグローバルは `src/types/globals.d.ts` → テストと `run_all.sh` の step。
- テスト:
  - アプリは `scripts/tests/_vm_harness.js` で実物のコードを動かす。Worker は実モジュールに fetch・KV・時計を差し替える。
  - 書いたら、コードを 1 か所ずつ壊して、テストが落ちるか確かめる（落ちなければテストを足す。Python は
    `PYTHONDONTWRITEBYTECODE=1`。古い .pyc を読みうる）。
  - 時刻に依るコードは、時刻を引数で受ける。日付に依るテストは `run_all.sh` の「other dates」（`_fake_clock.js`）にも足す。
  - 取得側と表示側は、同じフィクスチャ（実ページ・本番の応答）を使う。
- 画面の確認は実ブラウザで行う（Playwright + Chromium。時刻の固定と応答の差し替えで再現する）。幅 390 / 320px も見る。

## 5. 注意事項（壊しやすい所）

アプリ:

- critical（起動時）のトップレベルから rest の関数を呼ばない。部品の読み込み時に、app.js の後ろで用意される状態を使う関数
  （`setManagedInterval` など）も呼ばない。例外が出ると、その後ろの部品がすべて読み込まれない。
  critical から rest を呼ぶ所は `typeof f === 'function'` で守る。
- critical は 94,872B / 100,000B（2026-12-15）。足す時は、先に rest へ移せるものを探す。
- CSP に `unsafe-inline` が無いので、`onclick="…"` のような属性のハンドラは動かない。`data-action` と、入れ物の listener を使う。
- 設定の 0 を既定値に化けさせない（`parseInt(v) || 既定` は不可。`_parseBetCount` など）。
- 外から来た文字列は `escText` を通し、数値は数値にしてから画面に出す。
- 予測は main と Web Worker で同じ結果になること（定数は `WORKER_SHARED_CONSTANTS`、state と集計 `formDB` は
  `_syncWorkerState`。`test_worker_protocol.js`・`test_worker_sync_list.mjs`・`test_no_undef.mjs` が見張る）。
  `worker_predictor.js` の学習 (`batchLearnFromResults`) は手書きなので、main の `learning.js` と一緒に直す。
- 端末の学習は止めてある（`L2_LR0` = 0）。戻すなら、学習の特徴量を予想の時と同じ値で作る（集計には、そのレースの
  結果がもう入っている）。
- 集計 `data/db/form.json` は手で直さない。その日の予想には前の日までの結果だけを使う（`formAsOf`。当日ぶんは、前の値を
  控えに残して足す）。読む側 `form_state.js` と足す側 `form_update.js` は一緒に直す。形を変えたら `FORM_VERSION` を上げて
  作り直す（RUNBOOK §20）。
- L2 の特徴量を変えたら: `features.js` → `FEATURE_DIM`（2 か所）→ `fit_l2_weights.mjs` の features → fit-model → emit
  （`l2_weights.js`。手で直さない）→ 保存の移行 → `MODEL_VERSION`。手順は `docs/BACKTEST.md`。
- 届いていない値を、順位の 1 位にしない。展示の値（展示タイム・ST）の順位は `previewRanks`（4 艇分そろわなければ順位なし）で
  決める。展示が届く前のレースにも previews の行はある（展示タイムは全艇 0・ST は全艇 null）。
- 風の加減点は `src/analysis/wind_table.js` の表だけ（自動生成。手で直さない）。作り直す時は
  `python3 scripts/build_venue_traits.py --emit-wind-table` → ビルド（月に 1 回のデータから離れると `test_wind_score.js` が落ちる）。
- 履歴の予想は締切前の内容で固定する。当日の結果を端末の集計に入れる経路は、先に `_lockDeadlinePredictions` を待ち、
  `LOCK_NOT_READY` の回は入れない（閉じていた間のレースを締切の時点の情報で記録。`late`）。結果の後の予想 (`backfilled`) も成績に数える。
  判定は `_raceOutcome` / `_judgeEntry`、行は `_pickHistoryEntry` だけ。場・R は数。学習は 1 レース 1 回（`_learnOnce`）。
  学習・校正の入力に、そのレースの結果を混ぜない。集計が届く前の仮の予想は履歴に入れない（`_formTried`）。
- 欠場の艇は、予想・買い目・学習に入れない。判定は `raceAbsentBoats` の 1 か所（番組表・previews の `racer_absent` /
  展示タイムが 4 艇以上に届いていてその艇だけ無い / 結果の着順コード 16）。予想には結果を渡さない（Web Worker と同じ入力に
  するため）。進入は、艇番でなく枠（内から何番目か。`raceFrames`）で考える。6 艇のレースの予想は変えない。
- previews.boats は、アプリ内ではオブジェクト（キーは文字列 "1"〜"6"）。上流は配列（位置 0 = 1 号艇）で配るので、
  Worker の入口とアプリの `indexPreviews` でそろえる。programs.boats は配列。
- 風向の番号 (`race_wind_direction_number`) は方位ではない。公式ページのコース図の上の矢印で、5 = 追い風・13 = 向かい風
  （追い風 3〜7、向かい風 11〜15）。
- service worker: 配信元 (GitHub Pages) が 404 / 5xx の時も端末の控えで画面を出す（sw.js の `netFirst`）。控え (caches) と
  service worker を消すのは配信元の応答を確かめてから（`_originOk` = manifest.json への HEAD。service worker を通らない）。
  下メニューの「更新」は控えを消さない。静的ファイルは `?v=` の版の控えだけから出す。`app-guard.min.js` の名前は変えない（RUNBOOK §22）。
- 縦に積む部品の `line-height` は px で書く（単位なしだと高さが小数になり、VRT が 1px ずれる）。
- 予想の記録を減らす所（起動時 500 件ほか）は、先に `_rollupDaily`（日別の合計）を呼ぶ。

Worker:

- KV の previews / results に書く時の決まり（`cloudflare-worker/README.md`）: 前回の KV を引き継いで書く /
  取り直して返す経路はそのまま書かない / KV を読めない時は書かない / cron が動く間は「古い」と判定させない /
  払戻は、上流と KV のある方を種別ごとに残す。
- KV の書込は無料枠 1,000 回/日を、本体・通知・sentinel で共用する。新しい書込には 1 日の上限を付ける。
- 朝の番組表は、上流の切り替わりを待たない。前の晩に取った分 (`data/schedule/programs_tomorrow.json`) を、日付が変わったら配る。
  番組表が今日の分の時、別の日の previews / results の行を混ぜない。
- 番組表は、場が動かした締切（公式の締切予定時刻。KV `closetimes:today`）を重ねてから配る・使う
  （`applyStoredCloseTimes`。読めない回は書かない）。
- `ALLOWED_ORIGINS` は、Cloudflare の画面でシークレットとして登録する（テキストの変数は次のデプロイで消える）。
  値は origin（末尾の「/」なし）。
- Cloudflare の無料プランは cron が 5 本まで（本体 3 + sentinel 1 を使用中）。

取得（scraper・Worker）:

- boatrace.jp へは、正直な bot UA で 1 件ずつ、`http_utils.fetch_once`（urllib。aiohttp は 403 になる）で取る。
  403 が続いたら止める（`SourceBlockDetector`）。拒否や遅延を避ける細工（UA の偽装・同時に何本も送る・プロキシ）はしない。
- 公式サイトは応答を 1 件 8〜10 秒遅らせている（終日）。時間切れはそれより長く取り（scraper 15〜25 秒・Worker 20 秒・
  アプリ 25 秒）、内部期限は「件数 × 10 秒」で見積もる。
- 取れなかった結果・一部だけの結果で、取れていたデータを上書きしない（前の分を引き継ぐ。縮む書込は拒否する）。
- 番組表の行には、レース名 `race_subtitle`（予選 / 一般戦 / 準優勝戦 / 優勝戦 …）と `race_distance` を必ず書く
  （読めない時は "" / None）。欄の無い行があると、scrape_all が毎回取り直す。開催名は `race_title`。
- 公式ページの欠場の印は、その艇の tbody の class `is-miss`。欠場の艇には `racer_absent: true` を書き（欠場の時だけ）、
  進入は null にする（枠番を入れない）。
- 結果の決まり手・進入・ST が正しいのは解析版 2（2026-11-20 以降）。それより前の決まり手は常に「逃げ」なので使わない。
- ファン手帳の「級」は次の適用期の級。現在の級は「出走表 > 前期級」で決める。
- 選手の集計の評価の欄は、上流の過去日だけから足す。欄を変えたら `RACER_V` を上げる（RUNBOOK §21）。

GitHub:

- main に commit が入るたびに Pages が公開する（workflow がデータを 1 日に何度も commit する）。
- schedule は 5〜12 時間遅れて届く。1 行で何度も発火する cron は 1 日 2 回ほどしか届かないので、回数が要る workflow は
  1 日 1 回の行を並べる。`scrape_all.py` は「着いた時刻」で作業を決める。前の run を待って始まる run は、
  ブランチの今の先頭から始める（checkout の `ref`）。
- workflow の push は「先に commit → rebase → やり直し」。失敗しても `reset --hard` でデータを捨てない。
- クラウドの開発環境からは、workflow の手動起動ができず（403）、公開先・予備の置き場・raw も読めない
  （公開は Pages の run の成功で確かめる）。

## 6. 現在の機能

- 画面（下メニュー 7 個）: TOP / 成績 / 日別 / 検証 / 選手 / 設定 / 更新。TOP → 場のレース一覧（AI 予想・結果一覧）→ レース詳細。
- 予測: 最終の確率 = 0.05 × L1 + 0.95 × L2。`MODEL_VERSION = 7`。L1 = ルールの採点。L2 = 条件付きロジット（1 艇 122 項目。
  うち集計から 69。重み 1,468 個 = 展示あり / 朝 × コース。上流の約 49 万レースで当てはめた値）。校正は端末の履歴で当てはめる。木は空。
  - 集計（10 年ぶんの結果から。選手 × コース・選手の全体と今節・選手の評価・モーター・場 × コース）は、`scrape_all.py` の
    最後に `build_form.mjs` が進める（当日ぶんは 21 時以降）。読めない間は L1 だけで、帯が出る
    （履歴には `noform` の印。取り直しは RUNBOOK §20.1）。
  - 2・3 連単: 1 着の確率 × 2 着・3 着の計算（`bet_generation.js` の `ORDER_MODEL`。2 着の表は直近 1 年に寄せる）。
  - 風: 過去 3 年の集計の表（場 × 風の区分 9 × コース 6）を、L1 と L2 に入れる。気象が届く前は何も足さない。
  - レースの判定: 本命 = 1 着確率 50% 超かつ上位 2 艇で 65% 超 / 穴 = 1 着確率 32% 未満・波高 7cm 以上・
    風速 5m 以上のどれか / ほかは混戦。
  - 検証（当てはめに使っていない直近 2 年・展示あり 110,066 レース）: ◎ 57.7%、3 連単 10 点 53.3%・
    回収率 0.81、2 連単 5 点 66.9%・0.82（1 号艇の単勝 0.905）。**優位性は確認できていない**（`docs/BACKTEST.md`）。
    EV の買い方と賭け金の提案は、既定で OFF。
  - 裏ページ `lab.html`（`bet_compare.py`・`lab_recent.mjs`。RUNBOOK §23）。
  - 一覧と詳細は、展示タイムが届くまで「番組表だけの予想」(`predictRaceProgram`) を出す。履歴への保存・お気に入り選手の印・
    「まもなく締切」の◎は、いつも `predictRace`。
- 買い目: 3 連単 0〜12 点・2 連単 0〜10 点・穴 0〜6 点（0 = 買わない）。方式「自動」は確率順。オッズが 10 分より古い時は EV を使わない。
  穴は推奨以外の 15 倍以上を確率順（オッズが無い・古い時は 1 着が◎以外。`pickAnaBets`）。
- 選手: お気に入り（★。100 人まで）/ 選手タブ（お気に入り・本日の出走・検索）/ 選手詳細（プロフィール・今後の出場予定・
  過去 3 節・コース別・出走ログ・明日の出走）。出場予定と過去 3 節は Worker `/racer-proxy` が公式ページから取る。
- 通知: お気に入り選手の出るレースの締切 N 分前。開いている間は画面の下に、閉じている間は Web Push で届く
  （Worker の毎分の cron。iPhone はホーム画面に追加した PWA）。
- 表示: レース名・グレード・何日目・中止・順延、欠場、気象、展示、部品交換、今節成績、「まもなく締切」、
  「番組表待ち」、配信元が止まっている時の帯、評価 SS〜C（日和式。予想には不使用）。
- 場の特徴: レース一覧の見出しの下。過去 3 年の集計 `data/db/venue_traits.json`
  （`scripts/build_venue_traits.py`。月に 1 回）。同じ JSON の `score` が、予想の風の表の元。
- 監視と自己復旧: sentinel（本体の `/health?strict=1` を 5 分毎に見て、失敗なら `/api/refresh-now`）、`worker-watchdog.yml`、
  `data-freshness-monitor.yml`、取得元に拒否された時の issue `source-blocked`、`data/_status.json`（取得の成否と応答時間）。
- 端末の保存 (localStorage。読み書きは `safeParse` / `safeSet`): `boatrace_history`（予想の履歴）、`_daily`（日の合計）、`_learned` `_learn_applied`（学習済みの控え・印）、
  `_racerDB` `_stadiumDB`、`_settings`、`_fav_racers` `_fav_notified` `_push`、`_platt` `_isotonic`、`_errors` `_diag`（ロゴ 5 回で診断の画面）。

## 7. 残っていること・確かめられていないこと

- GitHub のアカウント制限（11/29）は再発しうる（RUNBOOK §17）。
- 「配信元が止まっても控えで開く」・閉じていた間の記録は、iPhone (WebKit) で確かめていない。
- 重みの当てはめ直しは手作業。的中率は上限に近い（◎ は人気順と同じ水準）。残る余地は ◎ +0.1〜0.2（木の層）。
  場ごとの 1 コースのずれは年で動き、半分ほど残る。
- 集計の毎晩の更新が足されない日は、1 日遅れの集計で予想する（◎ −0.1 ポイント）。
  毎晩 1.3MB を commit する時のリポジトリの増え方は未測定。
- L1（最終の確率の 5%）の項目の大きさ、働いていない潮（データも 11/26 から止まっている）・節間は、直していない。
- 欠場が分かるのは番組表（14 時ごろ）・直前情報（締切 45 分前から）・展示が届いた時だけ（それまでは 6 艇で予想）。
  展示の前の直前情報の欠場の印は実ページで未確認。Web Push は番組表の印だけを見る。欠場を含む舟券の返還は回収率に
  入れていない。`updateDBFromResults` は欠場（着順コード 16）も 1 走に数える。
- 公式サイトへ `scrape_previews.py` は 5 本、Worker は 12 本まで同時に取りに行く（「1 件ずつ」の決まりと合わない）。
- 米国の拠点 (IAD) を通る Worker の取得は 403 になりうる（デプロイの確認はそこを通る）。
- 取ってあった展示・結果・払戻が減ったことを外から検知する仕組みが無い。
- 朝の窓の作業（今節成績・自前の番組表）は 14 時ごろに走る（schedule の遅れ。sentinel に `GH_TOKEN` を登録すれば
  定時。未登録）。
- 朝、上流が切り替わる前に GitHub が止まると Worker は前の晩の番組表（raw）を読めない。
- 詳細の選手写真の `onerror` は CSP で動かず、写真の無い選手は灰色の枠が残る。
- 安定板・進入固定の表示と、結果ページの気象は読んでいない。レース名は、通知の文面と選手ページに出していない。

## 8. 記録の場所

- `docs/history/`（一覧は README.md）:
  - `2026-05.md` 最初の改善・表示速度・iOS の起動
  - `2026-06-08.md` リアルタイム更新・結果一覧・コード監査
  - `2026-11-1.md`（11/11〜20）sentinel・取得の軽量化・予測の検証・中止の表示
  - `2026-11-2.md`（11/25〜26）選手機能・公式サイトの遅延・アーカイブの後追い
  - `2026-11-3.md`（11/27）締切前通知・Web Push・気象と風向・展示が消えた件
  - `2026-11-4.md`（11/28〜）前の晩の番組表・レース名・アカウント制限と予備の置き場
  - `2026-11-5.md`（11/29〜）場の特徴・風の表・展示が届く前の加点・欠場・予想の中身と L2 の重み
  - `2026-11-6.md`（11/30〜）3 連単・2 連単の 2 着・3 着の計算（的中率）
  - `2026-12.md`（12/1〜3）集計 (form) を予想に入れる・払戻・確定通知・的中率の上限・進入と場
  - `2026-12-2.md`（12/4〜6）1 コースが負ける時・穴予想
  - `2026-12-3.md`（12/6〜）締切の遅れ・唐津のオリジナル展示・日和式の評価
  - `2026-12-4.md`（12/8〜）版の入れ替え・閉じていた間の記録・的中の判定・裏ページ
  - `2026-12-5.md`（12/16〜）得点率
  - `2026-12-6.md`（12/29〜）点検
- `docs/RUNBOOK.md`: §3.1 E2E / §8 Worker の監視と復旧 / §10 VRT / §11 取得元の拒否・遅延・/racer-proxy / §12 Web Push /
  §13 気象と風向 / §14 展示・払戻が消える / §15 番組表と schedule の遅れ / §16 レース名 / §17 配信元の障害・アカウント制限・予備の置き場 /
  §18 場の特徴 / §19 欠場 / §20 集計 (form) / §21 選手の評価 / §22 版の入れ替え・成績の数
- `cloudflare-worker/README.md`・`cloudflare-worker/sentinel/README.md`・`docs/BACKTEST.md`
- コードや RUNBOOK の「CLAUDE.md の修正履歴」「YYYY-MM-DD の修正履歴「題」」は、`docs/history/` の同じ題の節。
