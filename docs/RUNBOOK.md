# BoatRace Oracle 運用 Runbook

## 1. 緊急時の確認順序

### 1.1 アラート発火時 (alerts.log)

```bash
tail -20 /home/pi/boatrace-ai/logs/alerts.log
```

#### Case A: `heartbeat missing` または `unreadable`
- スクレイパーが一度も走っていない／ファイルシステムエラー
- 確認: `ls -la /home/pi/boatrace-ai/logs/heartbeat_*.txt`
- 修復: `bash scripts/cron_scrape.sh odds` を手動実行

#### Case B: `stale: NNNs ago`
- 9-21 時帯で 15 分以上更新が無い
- 確認:
  ```bash
  ps -ef | grep cron_scrape   # 走り続けてないか
  tail -50 logs/scrape_$(date +%Y%m%d).log
  flock /tmp/boatrace-scrape-locks/cron_scrape_odds.lock -c true && echo "lock free" || echo "lock held"
  ```
- 修復: 残骸プロセスを kill → cron 待機

#### Case C: `CRITICAL: no heartbeat for >24h`
- 営業時間外でも常時鳴る重大アラート
- crontab 自体が外れている／RPi が再起動した可能性
- 確認: `crontab -l` で `cron_scrape.sh` 行があるか

---

## 2. データ整合性の確認

```bash
cd /home/pi/boatrace-ai
python3 -c "import json; d=json.load(open('data/odds/today.json')); print('odds races:', len(d.get('odds',[])), 'updated_at:', d.get('updated_at'))"
python3 -c "import json; d=json.load(open('data/previews/today.json')); print('previews races:', len(d.get('races',[])), 'updated_at:', d.get('updated_at'))"
```

JSON が壊れている疑いがある場合:
```bash
git log --oneline -5 data/odds/today.json
git checkout HEAD~1 -- data/odds/today.json   # 1 つ前のリビジョンに戻す
```
※atomic_write_json 導入後（P2）は中断書込で壊れることはほぼ無い。

---

## 3. テスト

```bash
bash scripts/tests/run_all.sh
```

期待: 全 8 ステップ PASS、合計 39 ユニットテスト緑。

### 3.1 E2E (Playwright) をクラウド開発環境で動かす

Playwright は 1.63.0 に固定している（Chromium build 1243）。Claude Code クラウド環境に入っている
Chromium も build 1243 なので、Chromium 系 project はそのまま起動する。ただし WebKit は入っていないため
webkit-smoke は動かない。`PW_CHROMIUM_PATH` に Chromium の実行ファイルを指定すると、smoke を
Chromium で流す `chromium-smoke` project が追加される:

```bash
PW_CHROMIUM_PATH=/opt/pw-browsers/chromium make test-e2e-local
```

- 期待: chromium-smoke 4/4 PASS（1 並列。並列だと CPU 不足で遷移待ちが timeout する）。
- iOS 固有の挙動は検証できない。正式な判定は CI の webkit-smoke。
- VRT は `--project=chromium-vrt` で実行できるが、Google Fonts が取れず代替フォントで
  描画されるため一致しない（§10、ローカル `--update-snapshots` は禁止）。
- Playwright を上げて Chromium の build が変わると、クラウド環境の build と合わなくなる。
  その場合も `PW_CHROMIUM_PATH` を指定すれば Chromium 系 project はその実行ファイルで起動する。
- `PW_CHROMIUM_PATH` 未設定（CI）では project 構成は従来と同一。

---

## 4. デプロイ

GitHub Pages 配信なので、`git push origin main` するだけで本番反映（数十秒で配信）。

```bash
git push origin main
```

`.git/config` の remote URL が SSH（`git@github.com:...`）になっていることを確認。
HTTPS + PAT 構成は P0 セキュリティ対策で撤去済み。

---

## 5. cron 再インストール

```bash
bash scripts/setup_cron.sh
crontab -l
```

---

## 6. ログローテーション確認

- `logs/scrape_YYYYMMDD.log`: 7 日で自動削除（cron_scrape.sh）
- `logs/alerts.log.YYYYMMDD-HHMMSS`: 30 日で自動削除（cron_monitor.sh）
- ディスク逼迫時: `du -sh logs/` で確認

---

## 7. Service Worker キャッシュリセット (ユーザー側)

ホーム画面アイコンから起動 → 設定 → 「データキャッシュ クリア」ボタン。
内部的には:
1. `caches.delete('br-oracle-vN')`
2. `localStorage` の `bc_*` キーを削除
3. `location.reload()`

新版 SW は activate 時に古い cache を全削除する設計（P4 W-03）。

---

## 8. リアルタイム更新アーキテクチャ（rt-fix3, 2026-06-27）

### 8.1 データ供給の真の経路（重要）
PWA が画面に表示するデータの鮮度は **以下だけ**で決まる。`data/*.json`（GitHub Pages）は
**ホットパスではなく fallback / アーカイブ**である。

| データ | 主系 | 副系 | 最終手段 |
|--------|------|------|----------|
| programs/previews/results | Cloudflare Worker `/api/*`（KV, 5分・展示込み） | openapi github.io（~30分） | localStorage(<10分) |
| オッズ（表示中レース） | Worker `/odds-proxy`（boatrace.jp 直, edge cache 15s, **オンデマンド**） | `data/odds/today.json`（GH Pages） | — |

- オッズは rt-fix3 で **オンデマンド主系化**。一覧を開く / 90秒 poll / 詳細を開くたびに、
  締切ウィンドウ内（-2〜+40分）のレースへ `/odds-proxy` を発火（`_prefetchLiveOddsForUpcoming`）。
  → `data/odds/today.json` が cron 間引きで数時間 stale でも、表示中の EV/買い目は実時間オッズで計算される。
- Worker cron が死んでも、`serveFromKV` が openapi を live fetch し、さらに `/api/previews` 閲覧時に
  **少数の展示スクレイプをオンデマンド実行**（`boundedOnDemandExhibition`, 上限3）するため展示も供給継続。
  この経路は、KV にある展示・確定結果を引き継いでから返す（2026-11-27。それまでは上流の素のデータを返して
  KV にも書いていたので、取ってあった展示が消えた。§14）。

### 8.2 Worker 死活監視（最重要・恒久対策の要）

**(A) 外形監視 + 予備 cron — sentinel Worker（2026-11-11、主系）**
- `cloudflare-worker/sentinel/` の第 2 Worker **boatrace-sentinel** が Cloudflare cron（5 分毎、
  GitHub schedule のように間引かれない）で本体の `/health?strict=1` を監視する。閾値は JST 08:20〜22:59 が
  1200s、それ以外は 2700s（朝 08:00〜08:19 は最後の heartbeat が 07:30 のものなので夜間扱い）。
- **手動設定（secret）は不要。** デプロイと検証は `deploy-worker.yml` が自動で行う。
- 失敗のたびに本体の `/api/refresh-now` を呼ぶ = 本体 cron が止まっている間の**予備の cron**。
  429（本体の 5 分 throttle）で残り 30 秒以内なら待って 1 回だけ再試行する。
- **連続 3 回（15 分）**で障害として記録する。本体 cron の再登録（再デプロイ）と issue 起票は次のどちらかが行う。
  どちらの場合も、データは sentinel の refresh-now で更新され続ける。
  - secret `GH_TOKEN` 未設定（既定）: (C) の `worker-watchdog.yml` が組込みトークンで行う（schedule 間引きのため最大 1 日程度）。
  - `GH_TOKEN` 設定時: sentinel が `deploy-worker.yml` を dispatch（3 時間に 1 回まで）し、issue
    （label `worker-cron-dead`）を起票、1 時間毎に経過コメント、復旧で自動クローズ（15 分で動く）。
- 状態の確認（誰でも読める。書込はしない）:
  `curl -s https://boatrace-sentinel.inotaka1979.workers.dev/status | python3 -m json.tool`

  | フィールド | 見方 |
  |---|---|
  | `main_binding` | `true` であること（`false` だと本体を呼べず監視が盲目になる） |
  | `main_probe` | 本体 strict health の現在値。`ok:false` + `reason:cron_heartbeat_stale` = 本体 cron 停止中 |
  | `sentinel_cron.age_sec` | sentinel 自身の cron の最終記録からの秒数。記録は 1 時間に 1 回なので 3600 前後までは正常。**10800 超 = sentinel の cron が停止** |
  | `sentinel_cron.build_recorded` | `build` と一致 = 現行版の cron が 1 回以上走った |
  | `state.streak` | 進行中の失敗区間（開始時刻、理由、refresh-now の成否） |
  | `state.history` | 終了した失敗区間（直近 10 件）。開始 / 終了、理由、開始時の heartbeat 経過秒とデータ鮮度、refresh-now の成否、再デプロイの有無 |
  | `state.writes` | sentinel のその日（UTC）の KV 書込回数。平常時 24 以下。失敗が長引いても 120 回 + 必須の保存に抑える |

- sentinel 自身の監視（自動）:
  - `deploy-worker.yml` の `verify-sentinel-cron` job が、デプロイ後に新バージョンの cron 発火を確認する（最大 11 分待つ）。
  - `worker-watchdog.yml` の「Check sentinel liveness」が、`sentinel_cron.age_sec` が 3 時間を超えていたら再デプロイを
    dispatch して issue（label `sentinel-down`）を起票、復旧で自動クローズする。`state.history` もログに出す。
- `sentinel-down` の issue が 1 日以上開いたままの場合: Cloudflare ダッシュボード → Workers & Pages →
  boatrace-sentinel → Settings → Triggers で Cron Trigger（`*/5 * * * *`）が有効か確認する。
  Actions タブから「Deploy Cloudflare Worker」を手動実行すると cron trigger は再登録される。
- 任意設定（`GH_TOKEN` / `TRIGGER_SECRET`）の入れ方と効果は `cloudflare-worker/sentinel/README.md`。
- strict health の意味（sentinel・watchdog・外部監視に共通）:
  - `/health?strict=1&max_age_sec=N` は HTTP 200 = 正常、**HTTP 500 = cron ハートビートが N 秒以上途絶
    （cron 死亡の兆候）**。
  - rt-fix3: strict は **cron 専用ハートビート(`cron_age_sec`)** で判定する。以前はデータキー
    (とくに `programs` は朝1回しか更新されない) の `wrote_at` で判定していたため、Worker が
    正常でも午後には必ず 500 を返す誤検知があった。
  - 分単位の検知は sentinel（Cloudflare cron）が担う。アプリ内検知 (B) と GHA watchdog (C) は
    間引き / タイミングで遅れる。
- healthchecks.io / UptimeRobot などの追加の外部監視は任意。やるなら
  `https://boatrace-scrape-trigger.inotaka1979.workers.dev/health?strict=1&max_age_sec=2400` を 5 分間隔で
  （夜間 cron は 30 分間隔のため、jitter を見込んで 2400 秒）。

**(B) アプリ内自動検知 — 実装済（コード）**
- PWA は 5分毎に `/health`（**非 strict**）を叩き、Worker が到達不能/エラーの時のみ画面上部へ
  「リアルタイム配信が停止中 — 直接取得に切替済み」バナーを表示（機能は fallback で継続）。
- rt-fix3: アプリ内は strict を使わない（cron 死亡の精密判定は外部監視 (A) に委ねる）。実データの
  古さは鮮度バッジ「🕒 N分前」が `updated_at` 基準で正直に表示する（緑<15分/黄<40分/赤≥40分）。

**(C) GHA watchdog — 実装済（backstop）**
- `.github/workflows/worker-watchdog.yml` が `/health?strict=1` を叩き、500 なら `/api/refresh-now` を呼ぶ。
  cron 死亡（reason=`cron_heartbeat_stale` / `_missing`）なら `deploy-worker.yml` を dispatch して cron trigger を
  再登録し、issue（label `worker-cron-dead`）で検知と復旧を記録する。
- schedule 間引きの影響を受ける（2026-11-11 実測で 1-2 回/日）ため遅いが、組込みトークンで動くので手動設定が
  要らない。sentinel (A) に `GH_TOKEN` を入れていない構成では、これが本体 cron の再登録役になる
  （それまでの間のデータ更新は sentinel の refresh-now が担う）。
- 同じ run で sentinel 自身の死活（`sentinel_cron.age_sec`）を確認し、sentinel が記録した失敗履歴をログに出す。

### 8.3 Worker が完全停止した時の復旧手順

**2026-09-06 以降は 2 段の自動復旧が入っている**（実障害: 9/5 22:36 JST に cron が停止し翌朝まで放置）:
- **serve-heal（Worker 内）**: `/api/*` を叩く通常のアプリ通信で `health:heartbeat` が閾値
  （JST 8-22 時は 15 分、夜間は 45 分）より古ければ、`refresh-now` と同じ 5 分 throttle の下で
  `refreshAll()` を裏で回す。cron が死んでいてもデータ鮮度は 5-6 分に保たれる。
  `/health` の `serve_heal.last_at` で発火を確認できる（isolate ローカルの値）。
- **watchdog の自動再デプロイ**: `reason=cron_heartbeat_stale/_missing` かつ Worker が応答する
  （refresh-now 200/429）場合、`deploy-worker.yml` を dispatch して cron trigger を再登録し、
  issue（label `worker-cron-dead`）を開く。復旧すると自動クローズ。直近 3 時間に deploy 済なら
  再デプロイを見送り、issue でダッシュボード確認を促す。

- **base-first 書込（Worker 内、2026-09-06 同日 2 件目）**: `refreshAll` は「upstream 取得 → 最大 40 ページの
  HTML スクレイプ → 最後に KV 書込 → heartbeat」の順だったため、日中の重い run が CPU/実行時間で途中 kill
  されると **KV も heartbeat も残らず**、cron が「発火していない」ように見えていた（9/6 実測: heartbeat は
  夜間の軽い run でしか進まず、日中は keys が `src=ondemand` のまま）。upstream base を先に KV へ書き、
  heartbeat もその直後に打ち、スクレイプ上限を 20→12/run に下げた。heartbeat の意味は
  「cron が発火し base データを配信した」。スクレイプ成否は Cloudflare Logs の `refresh:` 行で追う。

**issue `worker-cron-dead` が数時間開いたままなら、以下を手動で行う:**
1. `/health` を確認: `curl 'https://boatrace-scrape-trigger.inotaka1979.workers.dev/health'`
   - `cron_age_sec` が大きい（> 40分）→ cron 死亡。`/api/refresh-now` を 1 回叩くとデータは更新
     されるが cron は復活しない（ハートビートは cron run のみ更新）。3 で再デプロイして cron 再登録。
   - `cron_heartbeat` が null → 新 Worker 未デプロイ or 一度も cron 未実行。3 を実施。
   - そもそも応答しない → Worker 自体停止。Cloudflare ダッシュボードを確認。
2. **Cloudflare ダッシュボード確認（ユーザー手動・最重要）**:
   - Workers > boatrace-scrape-trigger > Settings > Triggers > **Cron Events** で発火履歴。
   - **Observability で CPU time が 10ms を超えていないか**（超過すると scheduled が途中 kill）。
     超過時は `MAX_HTML_SCRAPES_PER_RUN`（worker.js）を下げる。
3. cron を再登録するには再デプロイ: `cloudflare-worker/**` を変更して push（`deploy-worker.yml` 自動デプロイ）、
   または Actions タブから "Deploy Cloudflare Worker" を手動 dispatch。
4. repo secrets `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` が有効か確認（失効するとデプロイ不可）。

### 8.4 GitHub Actions schedule は信頼しない
- GitHub の schedule cron は本リポジトリで **1 workflow あたり 4-6 回/日**しか発火せず、数時間の空白が出る
  （宣言密度と無相関。config では直せない既知の制約）。`scrape-all` は **アーカイブ + 障害時 fallback** と割り切る。
- 即時にデータを更新したい時は **`workflow_dispatch`（間引かれない）**:
  ```bash
  gh workflow run scrape-all.yml -f force_all=true
  ```

---

## 9. PAT を再設定したい場合（NG）

**禁止**。PAT は P0 で撤去済み。クライアント (PWA) から GitHub API を直接叩く設計は二度と復活させない。
GitHub Actions の dispatch が必要なら、ローカル CLI / GitHub CLI 経由で行う:

```bash
gh workflow run scrape-odds.yml
```

## 10. VRT (Playwright スナップショット) が赤いとき

E2E ワークフローの `vrt` ジョブが fail したときの判断手順。

### 10.1 まず「stale baseline か本物の退行か」を切り分ける

VRT は「前回 commit した PNG」と現在のレンダリングを比較するだけなので、
**意図的な UI 変更でも必ず赤くなる**。差分画像を見て判断する:

1. 失敗した run の artifact `playwright-vrt-report` をダウンロード
2. `*-diff.png` を開き、差分が「今回入れた変更そのもの」かを確認
   - 差分＝意図した変更 → **10.2 で baseline を再生成**
   - 差分＝身に覚えのない崩れ → 本物の退行。コードを直す

サイズ違い（`Expected an image 390px by 140px, received 390px by 190px` のような
メッセージ）は要素が増減したサインで、レンダリング揺らぎではない。

### 10.2 baseline の再生成

ローカルで `--update-snapshots` して commit してはいけない。
開発機と GitHub Actions の ubuntu-latest ではフォントとレンダリングが違い、
ローカル生成の PNG は CI で必ず落ちる。**必ず CI 上で再生成する**。

#### (a) 見た目を変える PR を出すとき — 申告すれば自動（2026-11-25〜）

1. 変わるのが正しい VRT テストのタイトルを `tests/e2e/vrt-baseline-request` に書いて PR に含める
   （1 行に 1 つ。Playwright の `--grep` に渡す正規表現。前回の分は消して書き換える）
2. その PR の `vrt` ジョブは、申告されたテストだけ比較せず撮り直し、**それ以外は通常どおり比較する**
   （撮り直した PNG は artifact `vrt-regenerated-snapshots` で確認できる）
3. マージすると、main への push で `update-snapshots` ジョブが申告分の baseline を撮り直し、
   `vrt: regenerate snapshots (…)` として自動 commit + push する。手動操作は無い

判定は `scripts/vrt_request.sh`（申告ファイルが「その PR / push で変更されたとき」だけ有効）。
申告ファイルを触らない PR は、従来どおり全テストを比較する。

#### (b) 申告を忘れて main が赤くなったとき — 手動

1. GitHub → Actions → 「E2E (Playwright)」
2. 「Run workflow」→ ブランチに `main` を選んで実行（`update-snapshots` ジョブが全スナップショットを撮り直す）
3. ジョブが `tests/e2e/screens.vrt.spec.mjs-snapshots/` を再生成し、
   `vrt: regenerate snapshots (…)` として自動 commit + push する

### 10.3 経緯

- 2026-05-10 (`88460479`) 以降、意図した UI 変更（`#racesViewToggle` の追加、i18n による nav ラベル変更）が
  baseline に反映されず、main を含む全 run で同じ 2 件が 3 か月赤いままだった。
  **恒常的に赤い＝本物の退行が混ざっても気付けない**。2026-08-11 (`bb5ee1c7`) に (b) の手順で解消。
- 2026-11-25: 下メニューに「選手」を追加（6 → 7 ボタン）。同じことを繰り返さないよう (a) の申告方式を追加し、
  この変更自体を最初の申告にした（テスト `nav: bottom navigation`）。

## 11. boatrace.jp からデータが取れない（issue `source-blocked`）

scrape-all の「Source health alert」が、各 scraper の記録（`data/_status.json` の
`tasks.<名前>` = 取りに行った件数 / 取れた件数 / HTTP 403 の件数）から判定して issue を開く。
取得が戻れば次の run で自動クローズする。

1. issue 本文の run を開き、どのタスクが 403 か確認する。
   - 成功 0 件のまま 403 が 5 回続くと、その run の残りのリクエストは送らない
     （`http_utils.SourceBlockDetector`）。アクセスを重ねて状況を悪化させないため。
2. 切り分け: 別ネットワークから同じ UA（`http_utils.USER_AGENT`）で curl / urllib を試す。
   - 2026-11-18 の事例: boatrace.jp が **aiohttp のリクエストだけ** を 403 で拒否するようになり、
     同じ UA の urllib / curl は 200 だった。odds / previews を共通の urllib クライアント
     (`http_utils.fetch_once`) に揃えて解消した（2026-11-20）。
3. どのクライアントでも 403 なら、取得元が当サービスのアクセスを止めている。
   **ブラウザ UA の偽装やプロキシ経由など、拒否を回避する細工はしない。**
   UA の連絡先（リポジトリ URL）を正直に保ったまま、頻度を下げて様子を見るか、
   提供元に問い合わせる。その間アプリはオッズ未取得・展示なしの表示になる（結果と出走表は別経路）。

### 11.1 選手の出場予定・過去 3 節（Worker `/racer-proxy`）が出ない

選手詳細の「今後の出場予定」「過去 3 節」は、Worker が公式の選手ページ（1 人 2 ページ）を取って返す
（2026-11-25）。取れないときは選手詳細に「取得できませんでした」と出るだけで、ほかの表示には影響しない
（プロフィール・成績・コース別はファン手帳と出走表から出す）。

- まとめて確認: `bash scripts/verify_racer_proxy.sh https://boatrace-scrape-trigger.<account>.workers.dev`
  （デプロイのたびに deploy-worker.yml の「Verify /racer-proxy」が同じものを実行し、結果をログに残す。
  経路がデプロイされていなければ失敗、公式から取れない・edge の保存が効かない は記録だけ）
- 個別に確認: `curl -i "https://boatrace-scrape-trigger.<account>.workers.dev/racer-proxy?toban=4320"`
  - `200` + `x-cache: MISS / HIT` … 正常。`found: false` は公式に選手ページが無い登録番号（引退など）。
  - `502 {"error":"upstream"}` … 公式が 5xx / 通信失敗。置かずに返すので、次の人が取り直す。
  - `503 {"error":"blocked"}` … 公式が 403 / 429 を返したので、その isolate は 10 分取りに行かない
    （拒否されている間に叩き続けない）。edge に置いてある選手はその間も返る。
  - `429 {"error":"busy"}` … edge に無い選手の取得が 1 分 30 人を超えた（総なめの抑止）。
  - `200` で `back3_ok: false` … 選手ページ（出場予定）は取れたが、過去 3 節のページが取れなかった。アプリは
    出場予定を出し、過去 3 節の欄に「取得できませんでした」と出す。応答の `timing.back3_status` が、過去 3 節の
    ページの HTTP 状態（`403` / `429` = 断られた、`5xx` = 一時的な失敗、`0` = 直前に断られたので取りに行かなかった）。
    この結果は edge に 10 分までしか置かない（全部取れた結果は 3 時間）。断られた時は、その isolate は過去 3 節の
    ページだけ 10 分取りに行かず、その間に開いた選手は選手ページだけ取って返す（断られているページを選手ごとに
    叩き直さない）。10 分たってから開けば、2 ページとも取り直す。
- アプリ側も、続けて 3 回失敗すると 10 分は取りに行かない。成功した結果は 30 分（ブラウザのキャッシュは
  最大 3 時間）使い回す。過去 3 節が欠けた結果は、選手詳細を開いている間 3 分ごとに取り直す（Worker が置いている
  10 分の間はブラウザのキャッシュから返るので、通信にならない）。お気に入り一覧は出場予定だけを使うので取り直さない。
- 待ち時間: edge に無い選手の初回取得は、公式サイトが応答を遅らせている間は約 10 秒かかる（§11.2。本番で
  10.9 / 10.7 / 9.4 秒を実測）。edge にある選手は 0.1 秒。Worker が公式を待つのは 20 秒（超えたら 502）、
  アプリが Worker を待つのは 25 秒。Worker は取得と edge への保存を応答の前に `waitUntil` へ載せるので、
  アプリが先に切っても最後までやる。
- デプロイのログ（Verify /racer-proxy）の読み方:
  - `N 回目: HTTP 200 (10.7 秒) / x-cache: MISS / 拠点: NRT / …` … 拠点は応答した Cloudflare の拠点
    （`cf-ray` の末尾）。edge の保存は拠点ごとなので、拠点が変わると MISS になるのは正常。
  - `公式サイトの応答（Worker が測った値）: profile 9.8 秒 / back3 9.6 秒（公式サイト自身の計測: 配信側 9.3 秒 /
    サーバ本体 0.1 秒）` … 応答の `timing`。配信側が長くサーバ本体が短ければ、§11.2 の遅延。
  - 保存の判定は最大 3 回呼んで行う: `✅ edge の保存が効いている` / `同じ拠点 (…) で 3 回とも…返らなかった`
    （warning。保存が効いていない可能性が高い）/ `呼び出しごとに Cloudflare の拠点が違った`（判定できない）。
  - 初回が 15 秒を超えると warning。
  - `選手ページは取れたが、過去 3 節のページが取れなかった (HTTP 403)` … warning。上の `back3_ok: false` の状態。
    デプロイは失敗にしない。毎回のデプロイで出るようなら、公式サイトがその経路からの過去 3 節のページを断っている。
- 403 が続くときの考え方は上の 3 と同じ（**回避の細工はしない**）。機能を止めたいときは
  `cloudflare-worker/worker.js` の `/racer-proxy` を 503 固定にすれば、アプリはカードに
  「取得できませんでした」を出すだけになる。

### 11.2 取れてはいるが遅い（1 件 8〜10 秒）

boatrace.jp は、自動取得への応答を **1 件あたり 8〜10 秒遅らせる**ことがある（2026-11-26 に確認）。
拒否ではなく、正しい内容が HTTP 200 で返る。403 を数えるブロック検知（§11）には掛からない。

- 見分け方: 応答ヘッダ `Server-Timing` が `edge; dur=8000〜10200`（配信側 = CDN で待たされた時間）、
  `origin; dur=10〜60`（サーバ本体の処理時間）。配信は Akamai で、Akamai の公開文書にある bot 向けの
  応答動作 slow（8〜10 秒待ってから応答）と値が一致する。公式サイト側の設定は見えないので、条件は分からない。
- 確認できている範囲:
  - **時間帯に関係なく終日**（2026-11-26 の GitHub Actions の記録、`data/_status.json` の `avg_ms`）:
    08:13 オッズ 9.3 秒 / 14:20 結果 9.3 秒・オッズ 9.1 秒 / 18:01 結果 9.2 秒・オッズ 9.4 秒・翌日の出走 9.3 秒 /
    22:22 結果 9.5 秒・翌日の出走 9.5 秒 / 夜間の backfill 9.3 秒。最大はどれも 10.6 秒以下。
    開発環境からも 11/26 06:05〜08:11 と 11/27 06:26〜06:35 に同じ値（8.5〜10.8 秒）。
  - GitHub Actions・Cloudflare Worker・開発環境の 3 つの経路すべてで起きる。
    夜間の backfill（内部期限 150 秒）は 11/20 の導入以来、毎晩どの run も 16〜17 件（1 件あたり約 9 秒）だった。
  - 2026-07-05 には、日中の GitHub Actions で結果ページが 8 秒の時間切れで全滅した（`scrape_results.py` の
    `FETCH_TIMEOUT` を 25 秒にして解消）。同じ遅延だった可能性が高い。
  - 速かった記録は 1 回だけ（11/25 22:40 に開発環境から選手ページ、1 枚 0.2 秒ほど）。条件は分かっていない。
  - いまの予算で足りている: オッズは 5 件を並行（導入時からの設定）で 240 秒、結果は 4 件並行で 1200 秒。
    11/26 はどの run も、取りに行った件数 = 取れた件数だった。
- 記録:
  - scraper（odds / previews / results / backfill）は、取れたリクエストの応答時間を `data/_status.json` の
    `tasks.<名前>.avg_ms` / `max_ms` に残す。平均 5 秒以上（3 件以上）なら scrape-all の
    「Source health alert」が `::notice::boatrace.jp <名前>: 応答が遅い（…）` を出す。**issue は開かない**。
    いまは終日遅いので、この notice はどの run にも付く（付かなくなったら遅延が解けたということ）。
  - 履歴の見方: `git log --format='%cI' -p -- data/_status.json | grep -E '^\+.*avg_ms|^Date'`、
    または Actions の run 一覧で notice の付いた run を探す。
  - Worker 側は §11.1 のデプロイのログ（`timing`）。
- 対応: **遅延を避ける細工はしない**（同時に何本も送って待ち時間を重ねる、UA を変える、プロキシを通す、など）。
  1 件ずつ待つ。時間切れは遅延より長く取る（scraper 15〜25 秒、Worker 20 秒、アプリ 25 秒）。
  時間の予算内に取れる件数が数分の一になるので、足りないときは予算（待つ時間）のほうを伸ばす
  （例: 夜間の backfill は内部期限を 150 → 1200 秒にした。1 run 40 レース × 3 ページ × 約 10 秒）。
- 15 秒を超えて時間切れが続く、または 403 に変わったら §11 の扱い。

## 12. 締切前通知（Web Push）が届かない

2026-11-27 に追加。お気に入り選手の出るレースの締切 N 分前に、アプリを閉じていても通知が届く仕組み。
実装は `cloudflare-worker/push.js`（送る側）、`sw.js`（受け取る側）、`src/reporting/fav_push.js`（設定）。

### 12.1 仕組み

1. アプリの設定「閉じている間も通知」→「有効にする」で、端末が通知を許可し、ブラウザが「通知の宛先」を作る。
   アプリはその宛先と、お気に入り選手・何分前かを Worker に預ける（KV `push:subs`）。
2. Worker のデータ更新の cron が、番組表から締切時刻と出場選手だけを抜き出した索引を作る（KV `push:index`）。
3. Worker の毎分の cron が、締切の N 分前になったレースに預かっているお気に入り選手が出ていれば、
   その端末の push service（Apple / Google など）へ通知を送る。端末側は `sw.js` が受け取って表示する。

手動設定は無い（送信元の鍵は Worker が最初に自分で作る）。iPhone は、ホーム画面に追加したアプリ（iOS 16.4 以降）でだけ使える。

### 12.2 確かめる順番

1. **アプリの設定画面**: 「閉じている間も通知」のボタンが「無効にする」（= 有効）になっているか。下の説明文に
   「お気に入り選手（N 人）… M 分前」と出ているか。
   - 「通知の登録が無効になっています」→ 端末側で宛先が無くなった（通知を拒否した・アプリを入れ直した）。もう一度「有効にする」。
   - 「…『通知しない』のため、通知は届きません」→ 上の「お気に入り選手の締切前通知」で分数を選ぶ。
2. **「テスト通知」を押し、アプリを閉じて 10 秒待つ**。
   - 届く → 配達は動いている。レースの通知だけ来ないなら 3 へ。
   - 届かず、アプリに「通知サービスの応答 403」→ 宛先を作った時と Worker の鍵が違う。「無効にする」→「有効にする」。
   - 届かず、「テスト通知を送りました」と出ている → Worker から push service までは届いている。端末の設定（通知の許可・
     集中モード・おやすみモード）を確認する。
   - 「サーバに接続できませんでした」→ Worker に届いていない。§8.2 / §8.3（Worker の死活）。
     Worker には届いているのに出る場合（「有効にする」では「サーバに登録できませんでした」）は、Worker が KV を
     読めていない（応答は 503 `kv_unavailable`。読めない間は、預かっている宛先を消さないために登録・解除・テスト通知を
     受け付けない）。時間をおいて試す。
3. **Worker の状態**: `curl -s https://boatrace-scrape-trigger.inotaka1979.workers.dev/push/status`

   | 項目 | 見方 |
   |---|---|
   | `kv_readable` | `false` なら Worker が KV を読めていない（下の数は当てにならない。読めない間は、預かっている内容を消さないために登録・解除を受け付けない） |
   | `key` | `false` なら鍵がまだ無い（`/push/key` を 1 回呼べば作られる。デプロイ後の確認が呼ぶ） |
   | `subs` | 預かっている宛先の数。有効にした端末の数と合うか |
   | `index_races` | 索引のレース数。0 なら番組表がまだ届いていない（朝は 8 時ごろまで 0 のことがある） |
   | `tick_at` / `tick_age_sec` | 毎分の cron が動いた記録（6 時間に 1 回だけ書く）。6 時間 5 分より古ければ cron が止まっている |
   | `sent_today` | 今日送った数（宛先 × レース） |
   | `subs_writes_today` / `max_subs_writes` | 宛先の文書を今日書いた回数（登録・変更・解除・無くなった宛先の掃除。1 日 60 回まで。区切りは日本時間の 9 時）。上限に達すると、登録や変更は 429 になり、翌 9 時以降にアプリを開いた時に送り直される |
   | `sent_writes_today` / `max_sent_writes` | 送った記録を今日書いた回数（1 日 100 回まで）。上限に達した日は、締切 N 分前ちょうどの回の通知だけを送り、送り損ねの拾い直しはしない |

   上限は、Worker の KV の書込枠（無料枠 1 日 1,000 回。本体のデータ更新と共用）を通知が使い切らないためのもの。
   ふだんの使い方（1〜2 台、お気に入り数十人）では届かない。届いている場合は、`subs` の数に心当たりがあるかを見る
   （登録口は誰でも呼べる。覚えの無い宛先が多ければ §12.4 の「全部消す」）。

   通知は締切 N 分前ちょうどの回に送る。その回に送れなかった場合（cron が 1 回欠けた・push service が一時的に失敗した・
   直前に登録や変更をした）は、2 分後・4 分後 … の回に 1 回だけ送り直すので、「あと N−2 分」などの通知が届くことがある。
   同じレースの通知が 2 通届いた場合は、`sent_writes_today` が上限に達していないか、Worker のログ（`push:` の行の
   `sent_record_failed`）を見る。

4. **デプロイのログ**: Actions →「Deploy Cloudflare Worker」→ `deploy` の「Verify /push (Web Push)」と `verify-push-cron`。
   デプロイのたびに、暗号が標準仕様 (RFC 8291) の例と一致するか・鍵があるか・毎分の cron が動いているかを確かめている。

### 12.3 毎分の cron が止まっている時

- `tick_age_sec` が 6 時間 5 分を超えている、または `tick_at` が無い。
- Cloudflare dashboard → Workers & Pages → boatrace-scrape-trigger → Settings → Triggers に `* * * * *` があるか。
  無ければ再デプロイする（Actions →「Deploy Cloudflare Worker」→ Run workflow）。
- デプロイが「cron の数が上限」で失敗している場合: Cloudflare Free の Cron Triggers はアカウント合計 5 本
  （本体 3 + sentinel 1 = 4 本を使用）。同じアカウントの別の Worker が cron を持っていないか確認する。

### 12.4 預かっているデータと消し方

- 預かるのは、通知の宛先（push service の URL と暗号化用の公開鍵）、お気に入り選手の登録番号と名前、何分前か。
  KV の `push:subs` に入っている（本体と同じ namespace）。メールアドレスなどの個人を特定する情報は持たない。
- 1 台分を消す: その端末のアプリで「無効にする」。端末が手元に無くても、push service が「宛先はもう無い」(404 / 410) と
  返した時点で Worker が自動で消す。
- 全部消す: Cloudflare dashboard → KV → `push:subs` を削除。有効にしていた端末は、アプリを開いた時に 1 日 1 回行う確認で
  自動的に登録し直す（最長 1 日。すぐ戻すには、その端末で「テスト通知」を押す = 記録が無ければ登録し直す）。
- 鍵を作り直す（`push:vapid` を削除）と、それまでの宛先には送れなくなる。各端末のアプリは 1 日 1 回の確認で気付いて
  「通知の登録が無効になっています」と出すので、「有効にする」を押し直す。ふだんは触らない。

### 12.5 「注目レースの結果が確定」の通知（締切前通知とは別のもの）

レース詳細の題の横の星（⭐ = 注目レース）を付けたレースが確定すると、アプリを開いた時（起動・画面の上の「更新」=
読み込み直し）に 1 回出る通知。端末だけで動く（Worker は関わらない。アプリを閉じている間は出ない）。
`assets/app.js` の `_maybeNotifyNewResults`。

- **同じ通知が何度も届く**（2026-12-01 の報告「更新を押すたびに琵琶湖の12R確定通知が届く」）: 当時は、知らせた
  レースを覚えていなかった（起動のたびに、確定している注目レースをすべて知らせた）。直した後は、知らせたレースを
  その日の分だけ端末に覚える（`boatrace_notify_seen` = `{d: 'YYYYMMDD', k: ['11-12', …]}`）。1 レースにつき 1 日 1 回。
- **印は、付けた日のレースのもの**（`boatrace_watched` の `ts` が今日の行だけを使う）。前の日に付けた印は、通知にも
  ⭐ の表示にも使わない。
- 起動の時に見るのは、その時点で読めている結果（同じサイトの `data/results/today.json` が今日の分なら、それ）。
  そこに無いレースは、次に開いた時に知らせる。
- テスト: `scripts/tests/test_watched_notify.js`。

## 13. 気象（風・波・気温・水温）が出ない / 風向の読み方

レース詳細の先頭の欄。「風: 向かい風 3m　波: 2cm　気温: 11℃　水温: 18℃」と出る。展示が出る前のレースには
この欄そのものが出ない（展示も気象も無いレースは取り込まない）。展示は出ているのに計測値が無いレースは
「気象: 未取得」と出る。

### 13.1 どこから来るか

気象は公式サイトの直前情報ページ（展示と同じページ）の「水面気象情報」。上流 (openapi) の previews にも入るが、
遅れて届く。2026-11-27 は 10:55 JST まで全 168 レースが空（展示・体重・気象とも）で、11:10〜11:25 の間に、開催の
始まっていた 9 場の全 12R 分が入った（最初の展示から約 3 時間後）。上流の値は「上流が取りに行った時点の、その場の
最新の計測値」で、展示前のレースにも同じ値が入る（アプリは、展示前のレースの気象の欄にその値を出し、予想にも使う）。

| 経路 | いつ | 入り方 |
|---|---|---|
| 上流 (openapi) | 上流の更新が届いた時（遅れる。上の説明）。開催中の場の全レース | `/api/previews` の `race_wind` などの欄 |
| Worker の定期取得 | 締切の窓の中で、展示を取りに行った時（上流より先に入る。上流の値があっても置き換える） | 同上 |
| Worker `/beforeinfo-proxy` | アプリが展示の無いレースを開いた・締切が近い時 | 応答の `race_wind` などの欄 |
| GitHub Actions (`scrape_previews.py`) | 1 日数回 | `data/previews/today.json` の各レースの `weather` |
| 夜間の後追い (`backfill_archive.py`) | 過去日のアーカイブ | `data/previews/YYYYMMDD.json` の `weather`（2R 以降だけ） |

展示（展示タイム・ST・進入・チルト）も同じ 2 つの経路で届く: Worker が締切の窓の中で取り、後から上流の行に入る。
上流の行に展示が入ると Worker の KV は上流の行に置き換わるが、Worker が公式ページから足した項目（プロペラ・部品交換・
調整重量）は艇ごとに残す。調整重量の欄の名前は取得元で違う（Worker / scraper = `racer_adjust_weight`、上流 =
`racer_weight_adjustment`）。アプリはどちらの名前でも読み、両方ある時は前者（展示の時に公式ページから読んだ値）を使う。
上流が展示の後に取った行では同じ値だが、展示の前に取った値（朝の計量）とはまれに違う（2026-11-27 は 323 艇中 3 艇、0.5kg）。

上流以外の経路（Worker と scraper）が入れるのは「展示が出ていて、欄の見出しからそのレースの締切前の計測値だと分かる時」だけ:

- 「水面気象情報　11R時点」→ そのレースより前のレースの時点の値なら使う。
- 「水面気象情報　7:45現在」→ 締切の 3 時間前〜10 分後に計測された値だけ使う（締切時刻が分からなければ使わない）。
  1R のページは、後から開くとその時点の「現在」の値を出す。過去日なら、その日の最後の計測値になる
  （2026-11-19 桐生 1R = 締切 15 時台のページが、後日は「20:34現在」）。このため後追いでは 1R に気象を入れない。
- 見出しの後ろが空白（展示前）・読めない → 使わない。

### 13.2 風向の番号

`race_wind_direction_number` / `weather.wind_direction` は**方位ではない**。公式ページの `is-windN` の番号で、
スタンドを下・1 マークを右に描いたコース図の上の矢印（風の吹いていく向き）を表す。

| 番号 | 矢印 | アプリの表示 | 採点 |
|---|---|---|---|
| 3〜7（5 = 右向き） | → | 追い風 | 風速 3m 以上で 1 コース加点 |
| 11〜15（13 = 左向き） | ← | 向かい風 | 風速 3m 以上で 1 コース減点・外コース加点 |
| 16・1・2（1 = 上向き） | ↑ | 右横風（スタンド側から） | 変えない |
| 8〜10（9 = 下向き） | ↓ | 左横風（バック側から） | 変えない |
| 17 | － | 無風 | 変えない |

艇はホームストレッチを左 → 右に走るので、右向きが追い風になる。確かめ方（2026-11-27）: 公式の矢印の画像
(`/static_extra/pc/images/icon_wind1_N.png`) と、方位の画像 (`is-directionN`、1 = 北が上で時計回り) を合わせて
実測と照合した（2026-11-19 桐生・11-20 宮島は、どちらも冬型の西風）。

2026-11-27 までは、この番号を「1 = 北 … 16 = 北北西」の方位と仮定していた（7 場だけ場別の表、残りは全場共通の表）。
上流の気象が届いたレース（§13.1）では、その読み方で追い風・向かい風を判定していた。全場共通の表は 3〜5（追い風）と
11（向かい風）が正しい番号と重なっていたが、12〜14 を向かい風と見ず、15・16・1・2 を追い風、7〜10 を向かい風としていた。
気象が届く前のレースは風速 0 で、判定そのものが働いていなかった。

### 13.3 確かめる順番

1. **Worker が配っているか**（気象の入ったレース数）:
   ```bash
   curl -s https://boatrace-scrape-trigger.inotaka1979.workers.dev/api/previews | python3 -c "
   import json,sys
   d=json.load(sys.stdin); rows=d['previews']
   ex=[r for r in rows if any((b or {}).get('racer_exhibition_time') for b in (r['boats'].values() if isinstance(r['boats'],dict) else r['boats']))]
   wx=[r for r in rows if (r.get('race_temperature') or 0)>0 or (r.get('race_water_temperature') or 0)>0]
   print('展示あり', len(ex), '/ 気象あり', len(wx), '/ 全', len(rows), '| boats の形:', {type(r['boats']).__name__ for r in rows})"
   ```
   展示ありのレースのほとんどに気象があれば正常（1 日の最初のうち、修正前に展示を取ったレースには入らない）。
   `boats の形` は `{'dict'}` が正常。`list` が混ざるのは、修正前の Worker が書いた KV が残っている間だけ（次の定期取得で消える）。
2. **展示は増えるのに気象が 0 のまま**: 公式ページの気象の欄の形が変わった可能性。
   `curl -s "https://www.boatrace.jp/owpc/pc/race/beforeinfo?rno=1&jcd=14&hd=YYYYMMDD" | grep -n "weather1_"` で、
   `weather1_title` / `weather1_bodyUnitLabelTitle` / `weather1_bodyUnitLabelData` / `is-windN` があるかを見る
   （1 件ずつ。応答は 1 件 8〜10 秒かかる）。形が変わっていたら、`scripts/tests/fixtures/beforeinfo_*.html` を取り直して
   Worker (`parseBeforeinfoWeather` / `parseWeatherAsOf`) と `scripts/scrape_previews.py` (`parse_weather` / `weather_as_of`) を直す。
3. **GitHub Actions 側**: `data/_status.json` の `tasks.previews`。`attempted` = 取りに行ったレース、`updated` = ページを
   読めたレース（展示前で中身の無いページを含む）、`exhibition` / `weather` = その回に展示 / 気象が取れたレース。
   2026-11-27 までは、この記録が一度も書かれていなかった（scraper がファイルを書いた直後に毎回例外で終了していた）。
4. **アプリ側**: レース詳細の欄が「気象: 未取得」のまま → 展示は取れているが気象が入っていない。1〜3 を見る。
   入らないのが正常な場合: 計測時刻がそのレースの締切前のものと確かめられなかった時（§13.1。後から開いた 1R のページなど）、
   気象の読み取りを入れた日（2026-11-27）に、それより前に展示を取ったレース。

## 14. 取ってあった展示・結果が Worker から消える（2026-11-27）

**症状**: レース一覧や詳細で、出ていた展示（タイム・ST・進入・部品交換）が、締切を過ぎたレースからまとめて消える。
アプリを開いたままの端末では残って見える（アプリは表示済みの展示を保つ）ので、開き直した時・別の端末で気付く。
鮮度の監視は緑のまま（Worker は応答していて、データの時刻も新しい）。

### 14.1 何が起きたか（2026-11-27 14:50 JST）

Worker の `/api/previews` で、展示のあるレースが 90 → 38 に減った。消えたのは、この Worker が公式ページから取った
57 レース分すべて。残ったのは、上流 (openapi) が自分で展示を持っていた 33 レースと、直後の定期更新が取り直した
締切前の 5 レースだけ。部品交換の記載は 27 艇 → 3 艇。cron は動いていた（`/health` は正常）。

原因は、KV の文書が「古い」と判定された時の経路（`serveFromKV`）:
- `/api/previews` は、KV の文書の `updated_at` が 12 分より古いと上流を取り直す。当時は、取り直した**上流の素のデータ**を
  そのまま返し、KV にも書いていた。上流の previews には、この Worker が取った展示が無い。
- 展示を取り直すのは締切の窓（締切 30 分前〜5 分後）の中のレースだけなので、窓を過ぎたレースの展示は戻らない。
- KV は中身が変わった時しか書かない。cron が 5 分おきに動いていても、展示が 2 回続けて出なければ、文書は 12 分より
  古くなる（昼の開催が終わる頃・夜の開催の合間・夜間）。そこへ取得が 1 回来ると上書きされた。

その時刻の書込そのものは記録に残っていない（`/health` に出るのは、文書ごとの最後の書込だけ）。上の説明は、
残ったレースの組み合わせ（14:50 の時点で締切の窓の中にあった 5 レースだけが取り直されていた）と、同じ手順で同じ
消え方を再現できること（`scripts/tests/test_worker_serve_stale.mjs`、実行環境 workerd でも確認）に基づく。

この経路は 2026-06 からあった。2026-11-20 に「表示されていた展示が消える」の報告を受けて、定期更新（cron）の側は
前回の KV を引き継ぐようにしたが、取得の経路は上流の素のデータを書くままだった。11/27 より前の日にも起きていた
可能性が高い（記録が無いので、頻度は分からない。この日は朝から 14:15 までは 1 度も起きていない: その時点で、
朝からの展示がすべて残っていた）。
results にも同じ形があった（後ろで動く結果の補完が「上流の素の結果 + 取れた数レース」を書いていた）。結果は
締切後 6 時間まで取り直すので、数回の定期更新で戻っていた。

### 14.2 直し方（Worker の決まり）

`cloudflare-worker/README.md` の「KV の文書が古い時と、KV に書く時の決まり」の 5 つ:
前回の KV を引き継いでから返す・書く / KV を読めなかった時は書かない / 取り直して返す経路は previews・results を
そのまま書かない / cron が動いている間は「古い」と判定されない（中身が同じでも 7 分で時刻を書き直す）/
上流の行と KV の行を重ねる時、払戻は種別ごとに「ある方」を残す（5 つ目は 2026-12-01。§14.4）。

KV の書込は、時刻の書き直しのぶん増える: 中身が変わらない間、previews / results それぞれ 10 分に 1 回
（展示・結果が出続ける時間帯は増えない。1 日あたり数十回の見込みで、実測はしていない。無料枠は 1,000 回/日。
書込数は Cloudflare のダッシュボードの KV の画面で見られ、枠切れは `/health` の `kv_put_failures` に出る）。

### 14.3 確かめる順番

1. **`/health`**（`/api/previews` を直接叩いて確かめない。古いと判定された時の経路を、その取得が踏む）:
   ```bash
   curl -s https://boatrace-scrape-trigger.inotaka1979.workers.dev/health | python3 -m json.tool
   ```
   - `keys.previews` / `keys.results` の `age_sec` は、cron が動いている間（`cron_age_sec` が 900 未満）は
     600 前後までにしかならない（10 分おきに書き直す）。720（12 分）を超えているなら、定期更新がその文書を
     書けていない: `kv_put_failures`（KV の書込枠切れ）と、Cloudflare のログの `refresh:` の行
     （`kv_write_skipped` / `kv_carry_err` / `kv_merge_err` = KV を読めなかった回）を見る。
   - `keys.previews.src` / `keys.results.src` は `cron` か `ondemand`（補完で増えた時）。`serve` は programs だけ。
2. **アプリの取得に `_source: "live"` が付いているか**（ブラウザの開発者ツールで `/api/previews` の応答を見る）。
   付いているのは、古いと判定されて上流を取り直した応答。cron が動いているのに続くなら 1 を見る。
   2026-11-27 以降は、この応答にも KV の展示・確定結果が入っている。
3. **消えた日のデータ**: KV には戻らない（窓を過ぎた展示は取り直さない）。アプリは、開いたレースに展示が無ければ
   そのレースだけ取り直す（`/beforeinfo-proxy`）。日次アーカイブ（`data/previews/`）は GitHub Actions の scraper が
   別に取っているので影響を受けない。

### 14.4 結果一覧に払戻金が出ない / 払戻が Worker から消える（2026-12-01）

**症状**: レース一覧の「結果一覧」で、着順は出ているのに払戻金の欄が「—」のレースがある（成績では「払戻未取得」）。
締切から 6 時間を過ぎたレースに出る。そのレースの詳細を開くと、その端末では埋まる。

**何が起きたか（2026-12-01）**: 利用者の報告「江戸川の結果一覧見ると 5 から 8 の払い戻し金額が入っていない」
（20:2x JST）。その時の `/api/results` は、江戸川の 1〜8R が「着順あり・払戻がすべて空」、9〜12R は払戻あり。
上流 (openapi) は江戸川の 1〜9R を「着順あり・払戻が空」で配っていた（10R は「払戻あり・着順なし」。ほかの 6 場は
そろっていた）。`mergeKVOverOpenapi` は、KV も上流も確定済みなら上流の行をまるごと採っていたので、この Worker が
公式ページから取った払戻が、定期更新のたびに消えていた。結果の窓（締切 + 3 分〜6 時間）の間は、同じ回の補完が
「払戻が無い」と見て公式ページを取り直して埋めていたが、窓を過ぎると取り直さないので空のまま残った。
9R（締切 14:32・窓は 20:32 まで）の払戻は 20:27 にはあり、20:35 の定期更新の後には消えていた（見立てどおり）。
1〜4R が利用者の画面に出ていたのは、アプリが起動時に読む `data/results/today.json`（13:00 の commit）に
入っていたため。

**直し方**（2 つ。どちらも 2026-12-01）:
- 消さない: Worker の決まりの 5 つ目（§14.2）。`scripts/tests/test_worker_payout_carry.mjs` が、その日の上流と
  Worker の行（`fixtures/results_payout_carry_20261201.json`）で固定している。
- 消えた分・取れなかった分を戻す: 確定済みなのに払戻が 1 種別も無いレースは、結果の窓を過ぎた後も取り直す
  （遅れての補完。15 分に 1 回・余った枠の中で 1 回 6 ページまで・締切から 24 時間まで。
  `cloudflare-worker/README.md` の「結果の取り直し」、`scripts/tests/test_worker_late_payouts.mjs`）。
  1 つ目だけを入れた時点では、直す前に消えた分が戻らず、アプリを開き直すとまた空に見えた
  （利用者の再報告「江戸川また消えています」）。

**確かめる順番**:
1. Worker の応答で、確定済みなのに 3 連単の払戻が無いレースを数える（`/api/results` は KV が 12 分より新しければ
   KV をそのまま返すので、叩いても中身は変わらない）:
   ```bash
   curl -s https://boatrace-scrape-trigger.inotaka1979.workers.dev/api/results | python3 -c "
   import json,sys
   for r in json.load(sys.stdin)['results']:
       if r.get('race_technique_number') is not None and not (r.get('payouts') or {}).get('trifecta'):
           print(r['race_stadium_number'], r['race_number'])"
   ```
   何も出なければ正常。出たレースが「締切から数分」なら、払戻の掲出を待っているだけ（次の定期更新で埋まる）。
   3 連単が不成立のレース（年に 20 件ほど）は、ほかの種別だけが入る。
   締切から 6 時間を過ぎたレースが出た時は、次の「取り直す回」（毎時 00・15・30・45 分からの定期更新）を待って、
   もう一度数える（1 回 6 レースずつ減る）。
2. 上流の同じレースを見る（`https://boatraceopenapi.github.io/results/v2/today.json`）。上流に払戻が無く、Worker にも
   無いなら、Worker がそのレースの公式ページを取れていない: Cloudflare のログの `refresh:` の行の `result_scrape`
   （`targets` = 窓の中で取りたいレース数・`late` = 窓を過ぎた後で取りたいレース数・`scraped`・`late_scraped`・
   `merged`）と、§11（取得元の拒否・遅延）を見る。`late` が何回も同じ数のまま・`merged` が 0 のままなら、
   公式ページが取れていないか、払戻の欄の形が変わって読めていない。
3. 同じ行の `results.kv_preserved.payouts` は、その回に払戻を引き継いだレースの数（上流が払戻なしの行を配っている
   間は、毎回 1 以上になる）。

**限界**: 遅れての補完が取り直すのは「払戻が 1 種別も無い」行だけ（一部の種別だけが欠けた行・締切から 6 時間を
過ぎても結果そのものが無いレースは、取り直さない）。締切から 24 時間まで・番組表がその日の分の間だけ。
アプリの背景の取り直し（`_sweepMissingResults`）は締切 + 6 時間までで、それを過ぎたレースは、詳細を開いた時だけ
取り直す（端末に入った払戻は、アプリを開き直すと消える。Worker の KV に入れば、どの端末にも出る）。
上流が「着順あり・払戻なし」の行を配る頻度は分かっていない（過去日の確定版のファイルでは、2025-12-01〜
2026-11-29 の確定 55,992 レースのうち 3 連単の払戻が無いのは 24 件で、どれも着順が 2 艇以下のレース = 不成立。
ほかの種別の払戻は入っている。日中の途中の状態は残っていないので、この日のような行がどのくらいあったかは見えない）。

---

## 15. 朝、全場が「次節」と出る / 番組表が届かない（2026-11-28）

**症状**: TOP の場カードが、開催している場も含めてすべて「次節 M/D」になる（レース一覧に入れない）。
2026-11-28 以降のアプリでは、今日開催すると分かる場は「本日開催 / 番組表待ち」と出る。

### 15.1 何が起きたか（2026-11-28 の朝）

8:43 に報告。Worker の `/api/programs` は 8:44 から 9:21 まで（3 分おきに確認）11/27 の番組表を返していた。
上流 (openapi) の previews / results は 8:47〜9:15 の間に、programs は 9:21〜9:24 の間に 11/28 の分へ切り替わり、
9:24 にアプリの表示が戻った（前日は 8:29 の時点で切り替わっていた）。この日は 14 場が開催で、鳴門 1R の締切は 8:35。

当時、朝の番組表は上流だけが頼りだった:
- 自前の番組表（`scripts/scrape_programs.py` → `data/programs/today.json`）は朝の窓（8:30 以降）の run で取るが、
  GitHub の定時実行は数時間遅れる（11/27 の実績: 番組表専用の「Scrape Programs (official)」は、7:00〜10:00 の
  5 回の予定が 12:50〜18:15 に届いた。この日の最初の番組表の commit は 11:39 で、PR のマージで起動した
  scrape-all によるもの）。
- アプリは、日付が今日でない番組表の行を使わない。1 場も残らないと、全場を「開催していない場」として描く。

### 15.2 仕組み（2026-11-28 から）

1. **前の晩に翌日の番組表を取る**: scrape-all の夕方〜夜の run（15〜23 時）が、明日の出走の一覧
   （`data/schedule/tomorrow.json`）に載っているレースの出走表を 1 件ずつ取り、
   `data/schedule/programs_tomorrow.json` に置く（`scripts/scrape_programs_tomorrow.py`）。
   - 第 1 レースの締切が早い場から。1 回の run で 1 日分を取り切る長さ（job の残り時間まで = 夕方は約 29 分で
     約 175 レース、1 件 9〜10 秒かかる日。同じ run で racedata も取る時だけ 20 分）。
     取り切れなかった分は次の run が続きから取る。0 時を過ぎて届いた run（朝の窓の前まで）も続きを取る。
   - 公式の出走表（翌日分）が公開される時刻の観測:
     | 日 | 分かっていること |
     |---|---|
     | 11/26 | 18:06 の時点で昼の開催 9 場が公開済み・夜の開催 5 場は未公開。22:25 には全 14 場 |
     | 11/27 | 18:22 の時点で同じ（9 場 / 5 場）。22:23 には全 14 場 |
     | 11/28 | 17:41〜17:43 の時点で 16 場すべて未公開。19:07〜19:10 には 14 場が公開済みで、未公開は桐生・蒲郡だけ |

     昼の開催は 17:45〜18:05 の間に公開される。夜の開催は、その日のレースが終わった後（21 時ごろ以降）と読める:
     11/26・11/27 に 18 時台で未公開だった 5 場は、その晩に開催中の場。11/28 は、そのうち当日が中止・順延だった
     3 場（丸亀・若松・大村）が 19 時すぎには公開済みで、開催中の 2 場（桐生・蒲郡）だけが未公開だった。
     公開前の場は一覧に無いので取りに行かない。
   - 公開の後に届く run は 1 晩に 2〜3 回（§15.4）。11/28 は 1 回目（17:32 着）が公開の前で、1 件も取れなかった。
2. **Worker**: 自前の当日分が無い間は、上流の今日の行 + 前の晩に取った分の今日の行を配る
   （`cloudflare-worker/README.md` の「番組表の出どころと、日付の違う行」）。0 時を過ぎた最初の定期更新から
   今日の番組表になる。上流の previews / results が前日のままでも、展示・結果は Worker が公式ページから取る。
3. **アプリ**: 番組表が届いていない場のうち、今日開催すると分かる場は「本日開催 / 番組表待ち」と出す。
   根拠は、開催日タブ（`data/schedule/day_labels.json`。今日の分、または前日までの分の日程に今日がある）と、
   どの場の番組表も届いていない時に限り、次回開催日（`next_open.json`）が今日であること。

### 15.3 確かめる順番

1. **Worker が配っている番組表の日付と出どころ**:
   ```bash
   curl -s https://boatrace-scrape-trigger.inotaka1979.workers.dev/api/programs | python3 -c "
   import json,sys,collections; d=json.load(sys.stdin); r=d.get('programs') or []
   print(dict(collections.Counter(p.get('race_date') for p in r)), 'base =', d.get('_source_base') or 'openapi', 'updated_at =', d.get('updated_at'))"
   ```
   - 今日の日付で `base = official`: 自前の当日分（通常の昼以降）。`official_eve` / `openapi+eve`: 前の晩に取った分を
     使っている（朝）。`openapi`: 上流の文書そのまま。
   - 前日の日付のまま: 上流が切り替わっておらず、前の晩の分も無い。2 と 3 を見る。
2. **前の晩の分があるか**（`race_date` が今日か・何レースか・`partial`）:
   ```bash
   curl -s https://raw.githubusercontent.com/inotaka1979/boatrace-ai/main/data/schedule/programs_tomorrow.json | python3 -c "
   import json,sys; d=json.load(sys.stdin); print(d.get('race_date'), len(d.get('programs') or []), '/', d.get('expected'), 'partial =', d.get('partial'), d.get('updated_at'))"
   ```
   - 無い・日付が古い: 前の晩（公開の後〜23 時台）に scrape-all の run が 1 回も届かなかったか、取得元に
     止められた。`data/_status.json` の `tasks.tomorrow`（published = 出走が取れた場。0 なら公開の前に着いた）と
     `tasks.programs_tomorrow`（attempted / updated / races / missing / http_403）、Actions の「Scrape All」の
     夕方の run のログを見る。届く時刻の目安は §15.4。
   - `partial = True`: まだ取れていないレースがある（夜の開催が後から公開された、時間切れ、など）。
     0 時以降の run が続きを取る。足りない場は、上流が切り替わるか自前の当日分が届くまで「番組表待ち」。
3. **すぐ直したい時**: Actions → **「Scrape Programs (official)」** → Run workflow（番組表だけを取る。約 10 分）。
   終わると `data/programs/today.json` が今日の分になり、Worker が次の定期更新（5 分おき）で配る。
   「Scrape All」でも取れるが、ほかの取得も走るので 30 分以上かかる。

### 15.4 GitHub の定時実行が届く時刻（2026-11-25〜28 の実測）

`schedule` は宣言した時刻に動かない。このリポジトリでは、1 日 1 回の cron 行はすべて届くが、5〜12 時間遅れる。
遅れの大きさは宣言の時刻でほぼ決まり、4 日間・5 本の workflow で同じ傾向だった。

| 宣言 (JST) | 届いた時刻 (JST) | 遅れ | workflow |
|---|---|---|---|
| 7:00〜8:30 | 12:39〜14:40 | 5.4〜6.7 時間 | scrape-programs（4 行）・build-db |
| 8:30 | 13:50〜14:34 | 5.3〜6.1 時間 | scrape-all |
| 9:15 / 10:20 | 16:55〜18:52 | 7.6〜8.5 時間 | refresh-next-open |
| 10:00 | 17:32〜18:31 | 7.5〜8.5 時間 | scrape-all・scrape-orig-exhibition・scrape-programs |
| 11:40（11/28 追加） | 20 時台の見込み | — | scrape-all |
| 13:00 | 22:18〜22:44 | 9.3〜9.7 時間 | scrape-all・scrape-orig-exhibition |
| 13:20 | 22:58〜23:32 | 9.6〜10.2 時間 | refresh-next-open |
| 16:00 | 翌 2:20〜3:46 | 10.3〜11.8 時間 | scrape-all・scrape-orig-exhibition |
| 17:20 | 翌 3:14〜4:31 | 9.9〜11.2 時間 | refresh-next-open |
| 19:00 | 翌 4:12〜5:28 | 9.2〜10.5 時間 | scrape-all・scrape-orig-exhibition |
| 21:00 / 21:15 / 22:00 | 翌 6:03〜7:54 | 8.8〜10.3 時間 | scrape-orig-exhibition・refresh-next-open・scrape-all |

scrape-all は Actions の run の開始時刻、ほかは commit の時刻（開始はその数分前。1 日の最初の番組表取得は約 30 分前）。

- **1 行で何度も発火する cron は、ほとんど届かない**: worker-watchdog（`7 0-13 * * *` = 毎時の 1 行）が届いたのは
  1 日 2 回（16 時台と翌 3 時ごろ）。前の 1 件が届くまで、同じ行の次の発火が捨てられていると読める
  （1 件届くのに 8〜10 時間かかるので、1 日 2 回になる）。1 日 1 回の行を 5〜6 本並べた workflow は、全部届いている。
  回数が要る workflow は、1 日 1 回の行を並べる（`scripts/tests/test_scrape_all_workflow.py` が scrape-all について固定）。
- 遅れは変わる（11/18〜19 は 3.5〜5 時間だった）。`scrape_all.py` は「着いた時刻」で作業を決めるので、
  遅れが変わっても動きは正しい。変わるのは、どの時間帯に何回届くか。
- 夕方（翌日の出走表が公開される 18 時ごろ〜0 時）に scrape-all が届くのは、今の遅れで 3 回: 18 時前後
  （宣言 10:00。公開の前に着くことがある）・20 時台の見込み（宣言 11:40）・22 時 20 分ごろ（宣言 13:00）。
- 定時に動かしたい時は sentinel に `GH_TOKEN` を登録する（`workflow_dispatch` は遅れない。
  `cloudflare-worker/sentinel/README.md`）。
- **前の run の終了を待ってから始まる run**（マージで起動した run と定時の run が重なった時など）は、ブランチの
  今の先頭から始める（checkout の `ref`）。2026-11-28 より前は run が作られた時点の commit から始めていたので、
  前の run と同じ `data/*.json` を作り直して push の rebase が必ず衝突し、5 回とも失敗していた
  （11/27 の run 1523「push failed after 5 attempts」）。

### 15.5 限界

- 前の晩の run が 1 回も届かず、0 時〜朝の run も届かなかった日は、従来どおり上流の切り替わり待ちになる
  （その間、今日開催する場は「番組表待ち」と出る）。sentinel に `GH_TOKEN` を登録すると、scrape-all が
  16:00 / 19:00 / 22:00 の定時に起動するので、前の晩の分が確実に取れる（`cloudflare-worker/sentinel/README.md`）。
- 夕方の run が 1 回も取れなかった夜は、0 時以降の最初の run（2 時台）が月間日程の開催場 × 12R を対象に
  1 日分を取る。それまでの間（0 時〜2 時台）は、前日のままの番組表になる。
- 前の晩に取った番組表は、その後に変わった項目を含まない（前日の最終レースでの F、当日朝の欠場・選手変更）。
  上流の今日の行があるレースは上流の行を使い、朝の窓の run が公式ページから取り直した後は、その内容に置き換わる。
- 0 時を過ぎると、Worker は前日のレースの結果の取り直し（締切後 6 時間まで）をやめる（番組表が今日の分に
  替わるため）。アプリも 0 時以降は前日の行を使わないので、表示には影響しない。

### 15.6 締切が公式とずれる（場が遅らせた・間を詰めた。2026-12-07 から Worker が重ねる）

場が締切を動かすと、Worker は公式のレースのページの「締切予定時刻」の行を読み、番組表（`/api/programs`）と通知の索引に
重ねる（`cloudflare-worker/README.md`「場が動かした締切」。反映は最大 25 分遅れ）。ずれが残る時は、この順で確かめる:

1. 公式の、その場の今日のレースのページ（出走表・直前情報）の上の「締切予定時刻」と、`/api/programs` の
   `race_closed_at` を比べる。同じなら、アプリの端末の控え（90 秒ごとに読み直す）か、`data/programs/today.json`
   （Worker が使えない時の控え。重ねない）を見ている。
2. 違う時は、Cloudflare のログの `refresh:` の `close_times` を見る: `read: false` = 置き場を読めない（その回は番組表を
   書かない）/ `pages` と `fetched` が 0 のまま = その場のページを読めていない（公式の拒否・遅延は §11）/
   `capped: true` = その日の書込の上限（48 回）/ `changed` が 0 = 読んだ時刻が番組表と同じ。
3. 公式のページの行の形が変わると、読めずに null になる（`test_worker_close_times.mjs` の実ページのテストを、新しいページで
   確かめる）。読めない間は、従来どおり取った時点の締切のまま（展示は元の締切の 45 分後まで取り直す）。

## 16. レース名（予選 / 準優勝戦 / 優勝戦 …）が出ない（2026-11-29）

レース一覧の各行・レース詳細の見出しの下・TOP「まもなく締切」に出るレース名は、番組表の行の `race_subtitle`。
表示は `src/reporting/race_name.js`（rest）。欄の無い行・空の行では何も出さない（表示は従来どおり）。

### 16.1 どこから来るか

| Worker の `/api/programs` の `_source_base` | 行の出どころ | レース名 |
|---|---|---|
| `official_eve`（0 時〜上流の切り替わり） | 前の晩に取った分（`data/schedule/programs_tomorrow.json`） | 公式ページの見出しから |
| `openapi+eve` / なし（上流の切り替わり〜自前の当日分が入るまで） | 上流 (openapi) の行 | 上流の `race_subtitle` |
| `official`（自前の当日分。朝の窓の run の後） | `data/programs/today.json` | 公式ページの見出しから |

公式ページの見出しは `h3.title16_titleDetail__add2020`（「優勝戦　　　　 1800m」）。`scripts/scrape_programs.py` の
`_race_name_and_distance` が読み、読めない時は `race_subtitle: ""` / `race_distance: null` を書く（欄は必ずある）。
公式ページ由来の名前は英数が全角（「８っぴータイム」）、上流由来は半角。アプリは表示の時に半角にそろえる。

同じ日に番組表を取り直す時（場の欠落・レース名の欄が無い行）、今回取れなかったレースの行は消さない
（`_previous_rows`: 前の行（欄あり）→ 上流の今日の行 → 前の行（欄なし）の順で埋める）。

### 16.2 確かめる順番

1. **行に欄があるか**: `curl -s "<Worker>/api/programs" | python3 -c "import json,sys; d=json.load(sys.stdin); r=d['programs']; print(d.get('_source_base'), len(r), sum('race_subtitle' in x for x in r), sum(bool(x.get('race_subtitle')) for x in r))"`
   - 欄のある行が 0: 欄を足す前（2026-11-29 より前）に取った分が残っている。当日分は、8:30〜22 時台に着いた scrape-all（`programs(sync)`）が
     1 回取り直す（ログに「レース名の欄が無い行がある → programs 再生成」）。前の晩の分は取り直さない（上流の切り替わりで出る）。
   - 欄はあるが空の行ばかり: 公式ページの見出しの形が変わった可能性。実ページを 1 枚取り、
     `scripts/tests/fixtures/racelist_titles.json` と見比べる（`python3 -m unittest scripts.tests.test_programs_parse`）。
2. **アプリ側**: 行に名前があるのに出ない時は、rest bundle が届いていない（レース一覧は名前なしで描ける作り）。
   読み込み直して出るかを見る。`node scripts/tests/test_race_name.js`。
3. **印（色）**: 優勝戦 = 名前に「優勝戦」、準優勝戦 = 名前に「準優」（「準優進出戦」は除く）。それ以外の名前は印なしでそのまま出る。
   新しい呼び名で印が付かない時は `_raceKind` に足す（実際の名前を `fixtures/race_names_real.json` に足してから）。

### 16.3 限界

- 毎朝、上流が切り替わる前は前の晩に取った分なので、距離（`race_distance`）は前の晩の時点の値。
- 公式ページの見出しの隣の欄（安定板・進入固定などの表示と思われる）は読んでいない。
- TOP の「お気に入り選手の出走」・選手ページ・通知の文面には、レース名を入れていない。

## 17. アプリが開けない（配信元の障害）/ GitHub のアカウントが制限された（2026-11-29）

アプリの配信元は GitHub Pages、データを配るのは Cloudflare Worker（別系統）。配信元が止まっても Worker は動き続ける。
2026-11-29 の朝、GitHub がアカウントに制限（フラグ）を付け、6:02〜8:2x の約 2 時間半、アプリのサイト・リポジトリ・
公開ファイルが外から 404 になった（GitHub Actions も止まった）。経過は `docs/history/2026-11-4.md` の同日の修正履歴。

### 17.1 何が止まっているかを見分ける

| 確かめるもの | コマンド / 場所 | 止まっている時 |
|---|---|---|
| 配信元 (Pages) | アプリを開く / `curl -sI https://inotaka1979.github.io/boatrace-ai/manifest.json` | 404（「There isn't a GitHub Pages site here.」） |
| リポジトリの公開ファイル | `curl -s -o /dev/null -w '%{http_code}\n' https://raw.githubusercontent.com/inotaka1979/boatrace-ai/main/data/_status.json` | 404 |
| プロフィール | ログアウトした状態で `https://github.com/inotaka1979` | 404 |
| GitHub 全体の障害 | `https://www.githubstatus.com/` | 障害の表示 |
| Worker | `curl -s https://boatrace-scrape-trigger.inotaka1979.workers.dev/health` | 別系統。ふつうは動いている |

- 上の 3 つが 404 で、本人はログインできてリポジトリも見える → **アカウントの制限**（17.2）。
- Pages だけ 404 で公開ファイルは 200 → Pages のデプロイの問題（Actions の「pages build and deployment」、Settings → Pages）。
- Claude の GitHub 連携だけが拒否される (403) → `https://claude.ai/connect-github` でつなぎ直す。
  アカウントの制限中は、つなぎ直しても拒否される（制限が解けてから、もう一度つなぎ直す）。

### 17.2 アカウントの制限だった時（2026-11-29 に通った手順）

1. `https://support.github.com/contact` を開く。「2 要素認証が必要です」と出たら、案内のリンクから 2 要素認証を有効にする
   （この表示が出ること自体が、アカウントにフラグが付いている印）。リカバリーコードは必ず保存する。
2. もう一度 `https://support.github.com/contact` → アカウントを選んで続行 → 「**Reinstatement request**」→
   「GitHub account or content」。選べる項目が「請求と支払い」とこれだけになっている。
3. フォーム: 件名 / 追加情報（いつから・何が見えないか・ログインはできること・2 要素認証を入れたこと・
   このリポジトリの使い方 = 定時の workflow が公開データを集めて commit している、AI の開発支援が PR を出している）/
   「GitHub」/ ユーザー名とリポジトリ / 理由は「ログインできるが、プロフィールやコントリビューションが他の人に表示されない」/
   以前の問い合わせ「いいえ」/ 規約の確認 → 続行 → Type of Issue →  Submit。
4. すぐに自動の返信が届く（ユーザー名・アカウントを作ったおおよその場所・登録したメールアドレスを知らせてほしい）。
   そのメールに返信する。**同じ依頼を重ねて送らない**（フォームに「処理が遅れる」とある）。
5. 2026-11-29 は、返信（7:51）の約 30 分後に解けた（8:20 はまだ 404、8:28 に定時の workflow が動いた）。
   ほかの人の例では、数時間〜数週間。
6. 理由の説明は、翌日（11/30 21:29 JST）に同じチケットへの返信で届いた: GitHub のセキュリティ部門が、不審な活動・
   アカウントの乗っ取りを調べていて、念のためこのアカウントに制限をかけた。調べた結果「影響を受けていなかった
   可能性が高い」と判断して解いた（こちらの操作が理由だったとは書かれていない）。チケットは 3 日で自動で閉じる。
   返事は要らない。

### 17.3 その間、アプリを使う

- **この修正が入った版を一度でも開いた端末**: そのまま開ける。service worker が、配信元がエラーを返す時も端末の控えで
  画面を出す（`sw.js` の `netFirst`）。上に「アプリの配信元につながりません — 端末内の控えで表示中」と出る
  （`src/discovery/origin_health.js` が 5 分おきに確かめる）。番組表・展示・結果・オッズは Worker から届く。
  今節成績など、配信元から取るデータは控えのまま古くなる。
- 「更新」（ヘッダ）・「再試行」（黄色い帯）は、配信元の応答を確かめてから控えを消す（`_originOk` = manifest.json への HEAD）。
  応答が無い間は、控えを残してデータだけ取り直す。下メニューの「更新」は控えを消さない。
- **予備の置き場**: `https://boatrace-oracle.inotaka1979.workers.dev`（Cloudflare。2026-11-29 に手でアップロードした版）。
  お気に入り・成績の履歴・設定・通知の登録は、置き場ごとに別（引き継がれない）。中身は自動では更新されない。

### 17.4 予備の置き場を入れ直す・作る

```bash
git fetch origin main && git checkout origin/main        # 公開中の版で作る
python3 scripts/make_standby_site.py --out /tmp/standby   # site/ フォルダと boatrace-oracle.zip
```

入るもの: アプリ本体（`sw.js` の `STATIC_ASSETS`）、同じサイトから読むデータ（`DATA_FILES` と `racer_log`）、
今日・明日の番組表に出ている選手の写真、`404.html`。約 850 ファイル・16MB。

Cloudflare の画面（2026-11-29 時点）: Workers & Pages → 作成 → 「**Upload your static files**」→ フォルダを選ぶ → ワーカー名 →
デプロイ。入れ直す時は、同じワーカー名（`boatrace-oracle`）で行う（名前 = 住所。変えると、端末の保存データが別になる）。

- iPhone では**フォルダしか選べない**（zip は灰色になる）。「ファイル」アプリで zip を 1 回押して展開し、できたフォルダの
  **中に入ってから**「開く」を押す（上の階層で押すと、iCloud の中身が全部選ばれる）。
- 住所を新しくした時は、本体 Worker (`boatrace-scrape-trigger`) の「変数とシークレット」に `ALLOWED_ORIGINS` を登録する。
  種類は**シークレット**（テキストの変数は、次の `wrangler deploy` で消える）。値は `https://<名前>.inotaka1979.workers.dev`
  （複数はカンマ区切り。末尾の「/」は付けない。付いていても Worker が読み飛ばす）。登録しないと、番組表が出ない
  （Worker の応答をブラウザが読めない）。
- 許可が効いたかの確認:

```bash
curl -s -o /dev/null -D - -H 'Origin: https://boatrace-oracle.inotaka1979.workers.dev' \
  https://boatrace-scrape-trigger.inotaka1979.workers.dev/health | grep -i access-control-allow-origin
```

### 17.5 復旧した後に確かめること

1. Claude の GitHub 連携: `https://claude.ai/connect-github` でつなぎ直す。
2. **制限中に main へ入った変更は、公開も CI も走っていない**（2026-11-29: 6:24 にマージした PR #365 は、Pages の公開・
   Gate / Test / E2E・scrape-all のどれも起動しなかった）。次に main へ commit が入った時（次の scrape-all など）に公開される。
   急ぐ時は、Actions の画面から「Scrape All」を手動で実行する（この環境の GitHub 連携からは起動できなかった:
   `403 Resource not accessible by integration`）。
3. 定時の workflow が動き始めたか（Actions の一覧。2026-11-29 は 8:28 から）。`data/_status.json` の各タスクの時刻。
4. 元のアプリの「閉じている間も通知」: 制限中に「更新」を押していると、通知の登録が消えている。設定から入れ直す。

### 17.6 手元で確かめる

```bash
node scripts/tests/test_sw_fallback.js     # sw.js を vm で動かす（配信元 404 / 5xx / 圏外・静的ファイルの入れ直し）
node scripts/tests/test_origin_guard.js    # 「更新」「再試行」・帯・番組表の取り方
python3 -m unittest scripts.tests.test_make_standby_site
```

実ブラウザでの再現は、すべての応答を 404 にできるローカルのサーバで行う（`python3 -m http.server` は切り替えられない）:
ふつうに開いて service worker を入れる → サーバを 404 に切り替えて読み込み直す → 修正前は 404 の画面、修正後はアプリが開く。
2026-11-29 の確認では、Playwright (Chromium) とローカルの Node サーバを使った（リポジトリには入れていない）。

### 17.7 限界

- 一度も開いたことのない端末・控えが消えている端末（修正前の版で、制限中に「更新」を押した端末）は、配信元が戻るまで
  開けない。予備の置き場を使う。
- 控えで開いている間、配信元から取るデータ（今節成績・何日目・選手の長期成績・写真）は、控えの時点のまま。
- 配信元が 404 を返すデータは、控えがあれば控えを返す。配信元から消したファイルも、控えが残っている端末では
  service worker の版が替わるまで読める（日付の違うデータは、アプリが使わない）。
- iPhone (WebKit) での確認はしていない（Chromium での模擬だけ）。
- 予備の置き場は手でアップロードした版のまま。GitHub Actions から自動で配る仕組みは無い。
- アカウントの制限は、GitHub の側の予防の制限だった（§17.2 の 6）。こちらでは防げない。同じ種類の調査があれば再発しうる。

## 18. 場の特徴（レース一覧の見出しの下）が出ない / 数字を作り直す（2026-11-29）

場のレース一覧の見出しの下に、その場の特徴（インの強さ・コース別・決まり手・1 コースが負けた時・季節・風）を出している。
経過と、風の数字の出し方・検証は `docs/history/2026-11-5.md`（1 コースが負けた時は `docs/history/2026-12-2.md`）。

### 18.1 どこから来るか

```
上流 (openapi) の過去 3 年の結果（1 日 1 ファイル）
  └─ scripts/build_venue_traits.py（月に 1 回。build-venue-traits.yml）→ data/db/venue_traits.json（24 場 + 全国）
       └─ アプリ: src/discovery/venue_traits_loader.js が 1 回だけ取る
            └─ src/reporting/venue_traits.js が、見出し (#racesTitle) の中に書く（race_name.js の _racesHead から）
```

- 表示と取得の部品は「必要な時だけ読む分」(`assets/app-rest-detail.min.js`)。場を開いた時に読み込む。
- 風の数字は「レース番号と季節の違いをそろえ、全国の値へ縮めた推定」。そのまま集計した率とは合わない（合わなくて正しい）。

### 18.2 確かめる順番

1. データがあるか: `python3 -c "import json;d=json.load(open('data/db/venue_traits.json'));print(d['generated_at'],d['period'])"`
   （公開されている分は `https://raw.githubusercontent.com/inotaka1979/boatrace-ai/main/data/db/venue_traits.json`）。
2. その場の欄があるか: `d['venues']['7']`。1 コース 1 着率 (`win[0]`) が数値でない場は、アプリは何も出さない。
3. アプリが取れているか: 開発者ツールで `data/db/venue_traits.json` の応答と、`globalThis._venueTraits`。
   取れなかった時は 5 分あけて取り直す（場を開き直す）。形が違う時（24 場の欄・全国の欄が無い）も同じ扱い。
4. 部品が読み込まれているか: `typeof _venueTraitsHtml`。`undefined` のままなら `app-rest-detail.min.js` が読めていない。
5. workflow: Actions の「Build Venue Traits (monthly)」。失敗で終わっている時は、ログの `NG …` の行
   （取れた日が足りない / 24 場そろわない / 前回より大きく減った / 採点の表がおかしい）。前の内容は残っている。

### 18.3 作り直す

```bash
python3 scripts/build_venue_traits.py --cache /tmp/venue_history     # 3 年分を取る（約 5 分）→ data/db/venue_traits.json
python3 scripts/build_venue_traits.py --cache /tmp/venue_history --no-fetch   # 取った分だけで作り直す（5 秒）
```

- 上流へは 1 件ずつ・0.1 秒あけて取る。控え (`--cache`) があれば続きから。控えはリポジトリに入れない。
- 前回より 1 割以上レースが減る結果は書かない（取得の失敗を疑う）。集計の範囲を意図して変えた時だけ `--force`。
- 集計のコードを変えたら、`scripts/tests/test_build_venue_traits.py` と `scripts/tests/test_venue_traits.js` を通す
  （表示側のテストは、リポジトリの `data/db/venue_traits.json` と、`lose1` の入った `tests/fixtures/venue_traits_lose1.json`
  を読む。集計の形を変えたら、控えから作り直したファイルでこのフィクスチャも置き換える）。

### 18.4 予想の風の表（アプリに埋め込む分）を作り直す

予想の採点が足す風の加減点は、同じ集計から作った表（場 × 風の区分 9 × コース 6）。**2 か所にある**:

```
data/db/venue_traits.json の score          月に 1 回、workflow が作り直す（最新の集計）
src/analysis/wind_table.js                  アプリが使う（自動生成。JSON の score を写したもの。手で直さない）
```

アプリの表は、作り直してビルドするまで変わらない（予想を、通信や取得の順番に左右させないため）。作り直す時:

```bash
git pull                                               # 最新の data/db/venue_traits.json
python3 scripts/build_venue_traits.py --emit-wind-table   # JSON の score → src/analysis/wind_table.js（通信しない）
cd build && node build.mjs && python3 ../scripts/split_app.py && node build.mjs
UPDATE_SNAPSHOTS=1 node scripts/tests/test_golden_races.js    # 差を見てから（風のあるレースの確率が少し動く）
```

- いつ作り直すか: `scripts/tests/test_wind_score.js` の「埋め込みの表が … 離れていない」が落ちた時
  （表と JSON の差が、平均 3・最大 15 を超えた。単位は 100 = 1 着率が 2.7 倍）。それまでは作り直さなくてよい。
- 表の値がおかしい時（±100 を超える・すべて 0 の場がある・0〜24 がそろわない）は、集計の側が JSON を書かない
  （`score_problems`）。`--emit-wind-table` も、同じ検査に通らない JSON からは書かない。
- 表を変えると予想の確率が変わる。大きく変える時（集計の方法を変えた時）は `MODEL_VERSION` を上げ、
  `docs/BACKTEST.md`「風の採点」と同じ比べ方で、見ていない期間で確かめる。
- 風の区分は、集計 (`wind_bucket`) とアプリ (`windBucketKey`) で同じ（`scripts/tests/fixtures/wind_buckets.json` を両方のテストが使う）。

### 18.5 「1 コースが負けた時」の欄が出ない（2026-12-04）

- 同じ JSON の、場ごと・全国の `lose1`（勝つコース・1 コースの艇の 2 着 / 3 着・多い勝ち方とその時の 2 着・多い 3 連単・
  配当の中央値）から書く。`lose1` が無い場（前の版のファイル・その場で 1 コースが負けたレースが無い）では、この欄だけ出さない。
- 出ない時は、`d['venues']['7'].get('lose1')` があるか。無ければ、集計の workflow がまだ新しい形で作り直していない
  （`scripts/build_venue_traits.py` の変更が main に入ると走る。毎月 3 日にも走る）。
- コースは実際の進入コース。勝ち方は、3 年で 100 レース以上あるものだけ（`LOSE_PAT_MIN_N`）。
- 決まり手は結果からしか分からないので、勝ち方ごとの数字は予想の計算に入れていない（表示だけ）。

### 18.6 限界

- 開催していない場は開けないので、特徴は見られない。
- 場ごとの風の違いは、その風のレースが少ない場ほど全国の値に近い。潮・安定板・ナイターは見ていない。
- 上流に進入の記録が無いレース（中止・欠場）は数えていない（江戸川は 1 割強）。

## 19. 欠場の艇が予想に入っている / 「欠場」が出ない（2026-11-29）

欠場の艇は、予想・買い目・学習から外し、レース一覧と詳細に「欠場」と出す。経過と検証の数字は
`docs/history/2026-11-5.md`「欠場の艇を予想から外す」。

### 19.1 欠場をどこで知るか

```
公式の出走表 (racelist)      欠場の艇の tbody に class="is-miss"
  └─ scripts/scrape_programs.py → 番組表の艇に racer_absent: true（data/programs/today.json → Worker /api/programs）
公式の直前情報 (beforeinfo)  同じ印。展示の値は空で、スタート展示の表には出走する艇だけが並ぶ
  ├─ Worker: parseBeforeinfoHTML / parseBeforeinfoAbsent → previews の艇に racer_absent: true（進入は null）
  └─ scripts/scrape_previews.py・backfill_archive.py → data/previews とアーカイブに同じ欄
展示タイム（アプリの推定）   4 艇以上に届いていて、その艇だけ無い → 欠場と見なす（上流の行は、これで分かる）
結果                         上流の着順コード 16（表示と学習だけに使う。予想には使わない）
```

- アプリの判定は 1 か所: `raceAbsentBoats(番組表の行, previews の行, 結果の行)`（`src/analysis/score_helpers.js`）。
  予想 (`predictRace`・`predictRaceProgram`) は番組表と previews だけを渡す（結果は Web Worker に送っていないので、
  混ぜると main と Worker の予想が食い違う）。表示と学習は、結果も渡す。
- `racer_absent` は、欠場の時だけ書く（出走する艇には欄を付けない）。
- 上流 (openapi) の番組表・展示に、欠場の欄は無い。展示の後の行は、欠場の艇が「展示タイム 0・進入 null・ST null」。
- 「4 艇以上」は、展示の順位 (`previewRanks`) と同じ境目。展示が届く前の行（全艇 0）や、途中まで届いた行で、
  届いていない艇を欠場にしないため。

### 19.2 いつ分かるか

分かるまでは、6 艇で予想している（締切前に保存した履歴の予想も、その時点のもの）。

| 元 | 分かる時 |
|---|---|
| 番組表の取得（1 日 1 回。届くのは 14 時ごろ）と、前の晩の取得 | 取った時に、公式の出走表に印が付いていれば |
| Worker の定期取得（直前情報。締切 30 分前〜5 分後で、展示がまだ無いレース） | 印が付いていれば、展示の前でも |
| アプリの取得（`/beforeinfo-proxy`。締切 45 分前から） | 同じ。展示の前は `{"pending": true, "absent": [1]}` が返る |
| 展示タイムからの推定 | 展示が届いた時 |

### 19.3 確かめる順番

1. 公式のページ: `https://www.boatrace.jp/owpc/pc/race/beforeinfo?rno=12&jcd=14&hd=YYYYMMDD`。欠場の艇の行が空で、
   ページのソースの、その艇の `<tbody>` に `is-miss` があるか。
2. Worker: `curl -s https://boatrace-scrape-trigger.inotaka1979.workers.dev/api/previews` の、そのレースの `boats`。
   欠場の艇に `"racer_absent": true`、`racer_course_number` は null。ほかの艇の進入は 1 から順に埋まる（同じ進入が 2 つ無い）。
   印が無くても、展示タイムが 4 艇以上にあり、その艇だけ 0 なら、アプリは欠場と見なす。
3. アプリ（開発者ツール）: `raceAbsentBoats(programData['14']['12'], previewData['14']['12'])` → `{1: true}`。
   `predictRace(14, 12).absent` → `[1]`、`marks` は 5 艇。
4. 画面: レース一覧のその枠が「~~名前~~ 欠場」、詳細の上に「1号艇 名前 は欠場です」、出走表の名前に「欠場」、
   お気に入り選手の帯と選手ページの状態が「欠場」。買い目に、その艇を含む組が無い。

### 19.4 予想での扱い

- 出走する艇だけで採点し、確率を作る（1 着確率の合計は 1。2・3 連単も出走する艇の組だけ）。1 艇以下になったら予想しない。
- 進入は **枠**（内から何番目か）で考える。1 号艇が欠場なら、2 号艇が 1 コースの枠。進入の予想・「前付け」「押し出され」・
  展示の進入が無い時の既定のコース・「想定展開」・L2 の特徴量が、艇番でなく枠を使う。6 艇そろったレースでは、枠 = 艇番で、
  これまでと 1 つも変わらない（`test_golden_races.js`）。
- 履歴に保存する確率は、欠場の艇を 0 にする。単勝オッズとの比べ方 (`calcOddsDivergence`) は、出走する艇の分だけで見る。
- 学習（main の `learning.js` と Web Worker の `batchLearnFromResults`）も、出走する艇だけ。
- お気に入り選手が欠場のレースは、★の印・AI の印・締切前の通知から外す。Web Push（閉じている間の通知）の索引は
  番組表だけから作るので、番組表の印（取得した時点で分かっていた欠場）だけが効く。

### 19.5 テストを直す時

- 実データのフィクスチャ（2026-11-29 の 3 レース。取得側と表示側で共通）:
  `scripts/tests/fixtures/beforeinfo_{naruto_R12_absent1,miyajima_R08_absent2,wakamatsu_R08_absent6}.html`、
  `racelist_naruto_R12_absent1.html`、`absent_races.json`（同じレースの番組表・上流の展示・直す前の Worker の展示・結果）。
- テスト: `test_absent_boats.js`（アプリ）・`test_absent_worker.mjs`（Worker）・`test_absent_scrapers.py`（取得）、
  main と Web Worker の等価は `test_worker_protocol.js`。

### 19.6 限界

- 欠場が分かるのは 19.2 の時だけ。朝のうちに欠場が決まっていても、番組表の取得（14 時ごろ）より前に締切るレースでは、
  直前情報を取りに行く時（締切 45 分前）まで、6 艇の予想が出る。
- 展示の前の直前情報のページに `is-miss` が付くことは、実ページでは確かめていない（出走表のページには付いている。
  直前情報は、展示の後のページ 3 つで確かめた）。
- 欠場の艇を含む舟券の返還は、成績・検証の回収率に入れていない（外れとして数える）。
- 直す前に保存した履歴の予想には、欠場の艇が入ったまま残る。

---

## 20. 予想用の集計（`data/db/form.json`）が進まない / 作り直す（2026-12-01）

選手・モーター・場の成績の集計。予想の特徴量の半分が、ここから作られる。経過は `docs/history/2026-12.md`
「全データで的中率を上げる」、中身と検証の数字は `docs/BACKTEST.md`「全データの集計 (form)」。

### 20.1 どこから来るか

```
scrape-all.yml（node を用意）→ scripts/scrape_all.py の最後 → node scripts/build_form.mjs --update（時間切れ 120 秒）
  その日のデータ = 上流の日別ファイル 3 件 + Worker /api/{programs,previews,results}（当日だけ）+ リポジトリの data/
  └─ data/db/form.json を書き直す（進んだ時・足し直した時だけ）→ workflow が commit → Pages
アプリ: 起動の後の読み込みで data/db/form.json を取る（_loadFormDB）→ formDB → 予想の特徴量（features.js）
        → Web Worker へ送る（_syncWorkerState。替わった時だけ）
```

- 当日ぶんは 21 時（JST）以降の run で足す。足す前の値を控え（ファイルの `p`）に残すので、その日のレースの予想は
  控えの値で行う（`formAsOf`）。最後に足した日は、結果が増えたら足し直す。全部そろっている日は、取りに行かない。
- 集計が読めていない間、アプリの予想は L1 だけ（2 着・3 着は Plackett–Luce）。画面の上の帯に
  「⚠ 選手・モーターの成績 のデータが未取得です。これらを除いたスコアで予想しています。」と出る。
  その間に履歴へ入った予想には `noform: true` の印が付き、校正の当てはめには使わない。
- アプリの取り直し（90 秒ごとの更新から）: 集計がまだ無い時は 5 分後から（続けて読めない時は 10・20・40・60 分と延ばす）。
  集計はあるが、きのうまでの分が入っていない時は 60 分に 1 回。届いたら、開いている画面を描き直し、帯を消す。
- 起動の直後（集計の最初の読み込みが終わる前）の L1 だけの予想は、履歴に入れない（`savePrediction` の先頭。印は `_formTried`）。

### 20.2 確かめる順番

1. ファイル: `python3 -c "import json;d=json.load(open('data/db/form.json'));print(d['asof'],d['cov'],d['updated_at'])"`。
   `asof` = 最後に足した日（きのうか今日のはず）、`cov` = その日の {番組表のレース数, 結果のあるレース数, 展示のあるレース数}。
2. 取得のログ（Actions の scrape-all → 「Run unified scrape」の終わり）: `exec: node …build_form.mjs --update` の後の行。
   - `集計を進めた: 足した日 1・足し直し なし（〜20261201）` … 進んだ。
   - `進めた日は無い（asof 20261201）` … 足す日が無い（当日ぶんは 21 時から）。
   - `止まった所: 20261201 はまだ結果が少ない（60 / 144）` … 待っている（下の表）。
   - `node が見つからない` … workflow の `actions/setup-node` の手順が無い。`TIMEOUT` … 120 秒で止めた（次の run が続きから）。
3. アプリ（開発者ツール）: `formDB && formDB.asof` が、その日付か。`predictRace(12, 5).formOk` が true か。
   false の時: `formDB` が null（読めていない。`_formFails` = 続けて読めなかった回数）か、
   `formAsOf(formDB, formDayNum('20261201'))` が null（集計の日付がレースの日より後で、控えも無い）。
   履歴の印: `safeParse('boatrace_history', []).filter(function(h){return h.noform}).length`。
4. 手元で 1 回動かす（取得は 1 日あたり 上流 3 件 + 当日なら Worker 3 件）:
   `cp data/db/form.json /tmp/f.json && node scripts/build_form.mjs --update --file /tmp/f.json`

### 20.3 待つ条件（`--update`）

| その日の状態 | どうするか |
|---|---|
| 今日で、まだ 21 時（JST）前 | 足さない |
| 結果のあるレースが半分に満たない | 翌日の 6 時まで待つ。過ぎたら、ある分で足して進む（台風の日など） |
| 結果が 1 レースも無い | 翌々日まで待つ |
| 番組表がどこからも取れない | 7 日待ってから、その日を飛ばす（取得元が止まっているだけの時に、捨てないため） |
| 1 回で 40 日ぶんを超える | 40 日で止める（次の run が続きから） |

集計が 1 日遅れると、的中率の上がり幅の 1 割ほどを失う（◎ −0.04〜−0.12 ポイント）。予想が出なくなることは無い。

### 20.4 作り直す

ファイルが壊れた・形 (`FORM_VERSION`) を変えた時は、上流の日別ファイルから作り直す。

```bash
# 1) 上流の日別ファイルを置く: <up>/{programs,previews,results}/YYYYMMDD.json（2016-10-01 から。約 11,000 件・4GB）
#    1 件ずつ取る: https://boatraceopenapi.github.io/{programs,previews,results}/v2/YYYY/YYYYMMDD.json
# 2) 最初から作る（約 2 分）
node scripts/build_form.mjs --bootstrap --up <up> --to <きのうの日付> --out data/db/form.json
# 3) 続きを進める（本番の取得元から）
node scripts/build_form.mjs --update
```

- 1,100 日より前から出ていない選手は、書き出す時に落とす。小数は 4 桁。
- 壊れたファイルを消すだけでは、戻らない（`--update` は「集計のファイルが無い」で止まる）。git の前の版に戻すか、作り直す。
  前の版に戻した時は、次の `--update` が、その日付の次の日から足し直す。
- 重みを当てはめ直す時は、`docs/BACKTEST.md`「全データの集計 (form)」の「道具」。

### 20.5 限界

- 本番で毎晩の更新が何日も続けて動くことは、まだ見ていない（2026-12-01 の時点）。
- 当日の前のレースの結果は、予想に入らない（集計は 1 日単位）。
- 集計に居ない選手（新人・3 年出ていない選手）は、平均の値になる。
- workflow が毎晩 1.3MB のファイルを commit する。リポジトリの増え方は測っていない。

## 21. レース詳細の評価（SS〜C）が出ない / 選手の集計を作り直す（2026-12-08）

レース詳細の出走表の上の「評価」の表（選手 × 勝率・平均ST・枠勝率・枠平ST・STズレ・展示信頼・モーターの SS〜C）。
元は `scripts/aggregate_racer_stats.py` の選手・モーターの月別の集計 (`data/db/racer_stats.json`) と、アプリ用の
`data/db/racer_stats_view.json`。経過は `docs/history/2026-12-3.md`「日和の評価」「日和の画面と同じ形の表」。

- 出るのは、view の `window.ranked` が true の時だけ（窓 12 か月の中で、評価の元の欄 = 版 2 の欄を足した日 `rank_days` が
  300 日以上）。false の間は評価の表が無い（出走表は前と同じ）。
- 版 2 の欄（着順点・コース別 ST・展示タイム 1 番・展示とのズレ）は、上流の過去日の results と previews だけから足す
  （2 日前より前の日。scrape-all の最後の集計で、1 回 110 秒まで。新しい日から）。版 (`RACER_V`) を変えると、この欄だけを
  消して足し直す（scrape-all の 2 回ほど。コース成績などの欄とモーターは、そのまま）。
- 確かめる順番:
  1. `python3 -c "import json;w=json.load(open('data/db/racer_stats_view.json'))['window'];print(w)"` の `ranked`・`rank_days`・`days`。
  2. scrape-all のログの `aggregate_racer_stats` の行: `"backfill": {"days": 畳んだ日, "left": 残り, "error": 止めた日と理由}`。
     `racer_v2_reset: true` は、その回に版 2 の欄を消した印。`error` が続く時は、上流の過去日のファイル（§20.4 の URL）を見る。
  3. 手元で 1 回: `cp -r data /tmp/d && python3 scripts/aggregate_racer_stats.py --data /tmp/d`（上流へ 1 日 2〜3 件取りに行く）。
- 版 2 の欄の意味を変えたら `RACER_V` を上げる（足し直さないと、前の数え方の値と混ざる）。窓の外の月からは消える。

## 22. 新しい版が動かない（「変わっていない」と言われた）/ 一覧と成績の数が合わない（2026-12-08）

アプリの版は 8 文字（`sw.js` の `VERSION` = `index.html` の `?v=`。JS・Web Worker・見張り役の中身から作る）。
経過は `docs/history/2026-12-4.md`。

- 端末で動いている版: 設定の「🧩 アプリの版」。公開した版: Pages の run の後の main の `sw.js` の `VERSION`。
- 入れ替わり方（2026-12-08 の版から）:
  - 画面の HTML は開くたびに配信元に確かめる。JS は `?v=` の版の控えだけから出し、違う版は配信元から取る（`sw.js`）。
    → 公開の後の 1 回目の起動から、新しい JS が動く。
  - それより前の版の端末: 1 回目の起動で `assets/app-guard.min.js` が、新しい service worker に替わるのを待って 1 回だけ
    読み直す（実ブラウザで 1〜4 秒）。このファイルの名前は変えない（前の版の控えに無い名前なので、前の版でも取りに行く）。
  - 開いている間は、画面が見えた時と 5 分ごとに更新を確かめ、「新しい版があります」の案内を出す。
- それでも替わらない時に利用者へ頼む順: アプリを閉じて開き直す（iPhone はアプリの切り替え画面で上に払う）→ 右上の「更新」。
  下メニューの「更新」はデータだけで、版は替わらない。
- 一覧と成績の数が合わない時: まず版をそろえる。結果の後に作った予想も成績に数える（2026-12-10 から。TOP と成績に
  「うち結果の後に作った予想 N 件」、レース詳細に小さく「結果が出た後に作った予想です」。確率の校正には使わない）。保存した予想が
  無いレースは「確定」とだけ出る。判定は `_raceOutcome` / `_judgeEntry` の 1 か所、行は `_pickHistoryEntry` で選ぶ。
- 日別成績の日数: 予想の記録は、起動時に保存データが 2.5MB を超えると新しい 500 件（4 日ほど）に減る。消す前に日ごとの合計を
  `boatrace_daily` に足し込み（`_rollupDaily`。2026-12-13 から）、日別は記録と合計を合わせて 30 日まで出す。確かめる:
  `node scripts/tests/test_daily_rollup.js`。端末では、設定のエラーログの `diag_storage_autoclean`（消した件数）を見る。
- 成績・日別・検証に 2 連単が出ない: 2 連単を買ったレース（記録した 2 連単の買い目が 1 点以上）が無い時は出さない
  （2026-12-10 から。設定で 0 点）。2 連単の的中率は、買ったレースの数で割る（一部だけなら「対象 N R」）。
- 閉じていた間のレース: 開いた時に `_lockDeadlinePredictions` が、締切の時点の情報（展示込み）で記録する（`late`）。
  結果がもう端末の集計に入ったレースは作り直さない（作ると、そのレースの結果が混ざる）。集計 (form) が読めない回は
  確定せず（`LOCK_NOT_READY`）、結果も端末の集計に入れない。読めた後の回（90 秒ごとの取得・次の起動）に確定する
  （集計が読めていない帯が出ている間は、この状態）。
- 手元で確かめる: `node scripts/tests/test_app_update.js`（見張り役・入れ替え）・`test_sw_fallback.js`・
  `test_hit_consistency.js`・`test_deadline_lock.js`。実ブラウザでは、Pages と同じ `Cache-Control: max-age=600` を付ける
  手元のサーバで、前の版 → 新しい版の順に配る（道具はリポジトリに入れていない）。
- 限界: iPhone (WebKit) では確かめていない。

## 23. 裏ページの「最近」の表が進まない / 作り直す（2026-12-24）

`data/lab/recent.json` は `update-lab-recent.yml`（1 日 2 回届く見込み。`scripts/lab_recent.mjs`）が、前の日までの分を足す。

- 画面: 裏ページの「足した日」に、日ごとの数と、足せなかった理由が出る。最後の日が 3 日以上前なら、上に知らせが出る。
- ファイル: `days` の `os` = 締切前オッズの控え（`ok` / `none` 控えが無い / `error` 読めなかった / `old` 14 日を過ぎていた）、
  `np` = 行われたレースの数（中止を除く。2026-12-27〜）、`nc` = 中止の数、
  `skip` = 数えない日（`fit` 重みの当てはめに使った日 / `nodata` / `form`）、`pending` = 待っている日。
- 中止は、自前の取得（`data/results/`）が公式の「レース中止」を見て付けた印（`race_cancelled`）だけで見分ける。上流の行は、
  中止も未取得も同じ空の行なので使わない。印の無い分が 5% を超えると、`pending` の `results` で 4 日まで待つ。
- `none` と `error` は、控えが残っている 14 日の間、毎回やり直す。毎日 `none` なら、Worker が控えを書けていない
  （`cloudflare-worker/lab_odds.js`。Cloudflare の KV で `labodds:` のキーを見る）。
- 締切前オッズのレースが少ない日は、`days` の `mi`（数えられなかったレースの、理由ごとの数。2026-12-25〜。run のログにも出る）を見る。
  `to` 時間切れ / `h403`・`h429` 公式に断られた / `stop` 断られたので残りを送らなかった / `late` 締切までに間に合わなかった /
  `net` つながらない / `none` ページは届いたがオッズを読めない / `few` オッズの一部を読めていない（1/オッズ の合計が 1.3 未満。票の無い艇があるだけなら数える）/
  `nodoc` その回の控えが無い（Worker が途中で止まったか、KV に書けなかった → Cloudflare の画面で CPU 時間と KV の書込を見る）/
  `norow` 控えはあるがレースが無い / `after` 締切の後に取り終えた / `old` 理由を残す前の控え。2 つ以上は `+` でつなぐ。
- 何日か止まっていても、動けばまとめて追いつく（1 回 40 日まで。集計は git の履歴の `data/db/form.json` から探す）。
  オッズの分だけは、14 日を過ぎると戻せない。
- 締切前オッズの数え方を変えたら、`lab_recent.mjs` の `PRE_RULE` を上げる。次の回に、控えの残っている日（14 日）だけを数え直す
  （前の数え方と混ぜない。1 日でも読めなければ、何も変えずに次の回にまたやる = ログに `::warning::`）。前後の数と回収率はログに出る。
- 作り直しはふだんしない（オッズの分が戻らない。重みを当てはめ直した後は、その期間の日が数えられなくなる）。
  買い方の一覧（`lab_picks.js` の `LAB_STRATEGIES`）を変えると、道具は混ぜずに止まる。
  その時は、前のファイルを別の名前で残してから消して流す。

## 24. iPhone の夜の確認が失敗する（2026-12-28）

`ios-smoke-nightly.yml`（Linux。`scripts/ios_smoke_nightly.sh`）が 1 日 1 回 `ios-simulator-smoke.yml`（Mac）を始める。

- まず「iOS Smoke Nightly (start + retry)」の run の注記（annotation）を見る。
  - 「Mac を … 借りられなかった」: GitHub 側の Mac の不足。アプリの不具合ではない。45 分おきに 4 回まで試し、全部だめな夜だけ失敗で終わる。
    Mac の側の run は、runner が付かず、step が 1 つも無いまま 15 分で打ち切られる（`timeout-minutes` とは無関係なので、延ばしても直らない）。
  - 「始まってから失敗した」: やり直していない。リンク先のログを見る。`simctl openurl` の "Operation timed out" が 3 回なら、
    Simulator の起動の遅れ（11/11 に再試行を入れた後は 11/25 と 12/17 の 2 回）。
- 続けて何日も 4 回とも借りられない時: GitHub の状況を見る。時刻（cron）を変えるか、間隔（`GAP_SEC`）を広げる（全体で 6 時間まで）。
- 何を確かめているか: Safari でアプリを開けることと、画面の写真を 2 枚残すことだけ（14 日で消える）。写真の中身は判定していない。
  タップの step は働いていない（`simctl io` に `touch` という操作は無く、`|| true` で先へ進む）。成功は「画面が正しい」ではない。
