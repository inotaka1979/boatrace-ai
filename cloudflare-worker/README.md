# Cloudflare Workers — BoatRace Oracle のリアルタイムデータ配信

このディレクトリには Worker が 2 本ある。どちらも **main への push で自動デプロイ**され、
**手動で設定する secret は無い**（下の「手動設定」を参照）。

| Worker | 役割 | cron |
|---|---|---|
| `boatrace-scrape-trigger`（`worker.js` + `push.js`） | 本体。openapi + boatrace.jp を取得して KV に保存し、PWA に `/api/*` で配信する。お気に入り選手の締切前通知（Web Push）も送る | データ更新: JST 8-22 時は 5 分毎、夜間は 30 分毎 / 通知の確認: 毎分 |
| `boatrace-sentinel`（`sentinel/sentinel.js`） | 本体の外形監視と予備 cron。詳細は [`sentinel/README.md`](sentinel/README.md) | 5 分毎（終日） |

## 本体 Worker の動作

```
Cloudflare Cron (*/5 23,0-13 UTC / */30 14-22 UTC)
    ↓ scheduled() → refreshAll()
  Phase 1: programs / previews / results を取得 → KV に書く → heartbeat を書く
           （previews / results は openapi。programs は下の「番組表の出どころ」）
  Phase 2: boatrace.jp を直接スクレイプして展示・結果を補完（それぞれ 1 回 12 ページまで）
  Phase 3: 補完できた分だけ KV を書き直す
  Phase 4: 場が動かした締切（締切予定時刻）を新しくし、変わった時だけ番組表と通知の索引を書き直す（下の「場が動かした締切」）
    ↓
PWA → GET /api/previews | /api/programs | /api/results   (KV から配信)
```

- KV（binding `BOATRACE_KV`）は内容が変わった時だけ書く（無料枠 1,000 writes/日の節約）。
  中身が同じでも、previews / results は 7 分、programs は 30 分を過ぎたら時刻だけ書き直す（下の「KV の文書が古い時」）。
- cron が止まっても、`/api/*` へのアクセス自体が `refreshAll()` を起動する（serve-heal、5 分 throttle）。
- さらに sentinel が 5 分毎に `/api/refresh-now` を叩く予備 cron として働く。

### KV の文書が古い時（`serveFromKV`）と、KV に書く時の決まり（2026-11-27）

`/api/*` は、KV の文書の `updated_at` が 12 分（`SERVE_STALE_MS`）より新しければ KV をそのまま返す。古い時・無い時・
読めない時は、上流 (openapi) を取り直して返す（応答に `_source: "live"` が付く）。

KV の previews / results には、上流に無いものが入っている（この Worker が公式ページから取った展示・気象・部品交換と、
上流より先に取った確定結果・「レース中止」）。展示は締切の窓（締切 30 分前〜5 分後）を過ぎると取り直せないので、
一度消すとその日は戻らない。そのため、**KV に書く経路はどれも次の決まりに従う**:

1. **前回の KV を引き継いでから返す・書く**。previews = `carryRicherExhibitions`、results = `mergeKVOverOpenapi`
   （どちらも同じ日の分だけ。results は行ごとの `race_date` でも確かめる）。取り直して返す経路も同じ。
2. **KV を読めなかった時は、その文書に書かない**（`kvReadDoc` が「読めなかった」と「まだ無い」を区別する）。
   定期更新はその回のその文書を飛ばし（公式ページも取りに行かない）、5 分後の回で続ける。
3. **取り直して返す経路は、previews / results をそのまま書かない**。書くのは、後ろで動く補完
   （`boundedOnDemandExhibition` / `boundedOnDemandResults`、1 回 3 ページまで）で展示・結果が増えた時だけ。
4. **cron が動いている間は「古い」と判定されないようにする**。`kvWrite` は中身が変わった時しか書かないので、
   previews / results は中身が同じでも 7 分を過ぎたら時刻を書き直す（`KV_TOUCH_MS`。cron 2 回に 1 回 = 10 分おき）。
5. **上流の行と KV の行を重ねる時、払戻は種別ごとに「ある方」を残す**（2026-12-01。`mergeKVOverOpenapi` の
   `fillPayouts`）。行をまるごとどちらかに置き換えない:
   - どちらも確定済み → 上流の行を採り、上流に無い払戻（3 連単・2 連単 … の種別ごと）を KV から引き継ぐ。
     引き継ぐのは、3 着までの着順が同じ時だけ（上流が着順を訂正した時に、前の着順の払戻を残さない）。
   - KV が確定済み・上流が未確定 → KV の行を採り、KV に無い払戻は上流のものを残す。

2026-11-27 14:50 JST に、取ってあった展示 57 レース分が KV から消えた。当時は 1・3 が無く（取り直した上流の素の
データをそのまま返し、KV にも書いていた）、4 も無かった（展示が 2 回続けて出ないと、cron が動いていても文書が 12 分より
古くなった）。経緯と確かめ方は `docs/RUNBOOK.md` §14。

2026-12-01 には、江戸川の 1〜9R の払戻が KV から消えた。当時は 5 が無かった。上流はこの日、江戸川の行を
「着順あり・払戻が空」で配っていて（10R は逆に「払戻あり・着順なし」）、どちらも確定済みの時は上流の行をまるごと
採っていたので、この Worker が公式ページから取った払戻が消えた。結果を取り直す窓（締切 + 3 分〜6 時間）の間は、
毎回の定期更新が同じページを取り直して埋めていたが、窓を過ぎたレースから順に空になった（RUNBOOK §14.4）。

### 場が動かした締切（2026-12-07。KV `closetimes:today`）

番組表の締切は取った時点のもの（上流・前の晩の分は元の時刻、自前の分は取った時点の遅れ込み）。場が遅らせた・間を詰めた分は
入らないので、公式のレースのページの上にある「締切予定時刻」の行（その場の 1R〜12R）を読んで重ねる（`parseCloseTimesRow`）。

- 読む: 展示を取った直前情報のページ（取得は増えない）と、その回に展示を取らなかった場の出走表（場の番号を 5 で割った余りの
  組ごとに 25 分に 1 回・次のレースの 1 ページ・1 件ずつ・取り始めて 50 秒まで・次のレースが 2 時間以内の場だけ。
  展示・結果を書いた後ろで取る）。
  行のすぐ上の見出しのリンクが、すべてその場・その日の時だけ使う。
- 置く: 番組表（重ねる前）と時刻が違う場だけ（`{ race_date, writes, venues: { 場: { at, t: [12 レース分] } } }`）。
  同じになったら消す。書くのは中身が変わった時だけ、1 日 48 回まで（`CLOSE_TIMES_MAX_WRITES`）。書いた回は番組表と
  通知の索引も書き直す（どちらも中身が変わった時だけ）。
- 重ねる: 番組表を配る・使う経路のすべて（定期更新・KV が古い時の `/api/programs`・その場の展示と結果の補完）。
  自前の番組表を、場の時刻を読んだ後に取り直していれば、番組表を使う。
- 置き場を読めない回は重ねず、番組表と通知の索引を書かない（重ねた時刻を元の時刻で上書きしない）。
- 反映の遅れ: 展示の窓の中に展示待ちのレースがある場は 5 分ごと、ほかは最大 25 分。結果は `refresh:` のログの
  `close_times`（`pages` = 展示のページで読めた場、`due` / `fetched` / `failed` = 出走表の取り直し、`changed` / `wrote` / `venues`）。

### 結果の取り直し（窓の中 / 窓を過ぎた後）

Phase 2 の結果の補完（`mergeBoatraceJpResults`）が公式の結果のページを取りに行くレース:

- **窓の中**（締切 + 3 分〜6 時間）: 決まり手が無い、または 3 連単の払戻が無いレース。毎回・古い順・1 回 12 ページまで。
- **窓を過ぎた後**（締切 + 6 時間〜24 時間。遅れての補完。2026-12-01）: 確定済み（決まり手あり）なのに、払戻が
  1 種別も無いレースだけ。公式ページを読めていれば起きない形で、窓の間に払戻を取れなかった日・取った払戻を失った日に残る。
  - 15 分に 1 回（5 分の区切り 3 つに 1 つ = 毎時 00・15・30・45 分からの回。夜間の 30 分おきの cron は毎回）。
  - 1 回の上限（12 ページ）は増やさない。窓の中の取り直しで余った枠の中で、古い順に 6 ページまで。
  - 取れた払戻は、次の回から決まりの 5 で引き継がれるので、取り直しは 1 度で終わる。
  - 払戻が 1 種別でもある行（3 連単が不成立のレースなど）・未確定の行・中止の行は、対象にしない。
- 記録（`refresh:` の行の `result_scrape`）: `targets` = 窓の中の対象の数 / `late` = 窓を過ぎた後の対象の数 /
  `scraped` = その回に取ったページ数（うち `late_scraped` が遅れての補完）/ `merged` = 結果・払戻が入った数。

### 番組表の出どころと、日付の違う行（2026-11-28）

番組表（`/api/programs`）は、次の順に決める（`fetchProgramsBase`）。

1. **自前の当日分** `data/programs/today.json`（`scripts/scrape_programs.py` が朝の窓 = 8:30 以降に公式の出走表から
   取り直したもの）。今日の日付で中身があれば、これだけを使う。
2. それが届くまで（0 時〜昼前後。GitHub の定時実行は数時間遅れる）は、**上流 (openapi) の今日の行**を使い、
   上流に無いレースを **前の晩に取った分** `data/schedule/programs_tomorrow.json` の今日の行で埋める
   （`scripts/scrape_programs_tomorrow.py`。ファイル名は「翌日」だが、どの日の分かは中身の `race_date`）。
   上流が今日の分を全部持っていれば、上流の文書をそのまま使う。
3. どこにも今日の行が無ければ、上流の文書をそのまま返す（別の日のままでも。アプリは日付の違う行を使わない）。

文書の先頭の `race_date` が今日でない文書は、JSON として読まない（番組表は 1 つ 600KB 前後。朝は「前日のまま」の
文書が毎回届く）。応答の `_source_base` は `official`（1）/ `official_eve`（前の晩の分だけ）/ `openapi+eve`（混ぜた）。
上流の文書をそのまま使った時は付かない。定期更新の結果には `programs.base` と `programs.today` が出る。

**番組表が今日の分の時、上流の previews / results が別の日（前日）のままなら、その行を今日の分に混ぜない。**
上流の 3 つの文書が当日分に切り替わる時刻は別々で、番組表だけが先に今日になることがある。

- 定期更新: 別の日の行を落とす（結果に `previews.other_day` / `results.other_day` = 落とした行数）。previews は今日の行が
  1 つも無ければ番組表から作り（上流が壊れている時と同じ）、results は空から始めて、この Worker が公式ページから
  取った分を足していく。KV の結果を重ねる時も、今日の行だけを重ねる。
- KV の文書が古いと判定された時: 上流が別の日のままで KV が今日の行を持っていれば、KV の中身を返す。後ろの補完は、
  別の日の行を落としてから足す（前日の行に今日の展示を足したり、前日の「確定済み」を見て今日の結果を取りに
  行かなかったりしない。足して書くと、前日の行で KV の今日の分を上書きする）。

2026-11-28 の朝、上流の番組表は 9:20 すぎまで前日のままで、自前の当日分も無く、アプリは開催している 14 場すべてを
「次節」と表示した（鳴門 1R は 8:35 締切）。当時は 2 の「前の晩に取った分」が無かった。経緯と確かめ方は
`docs/RUNBOOK.md` §15。

### 締切前通知（Web Push、2026-11-27）

アプリの設定「閉じている間も通知」を有効にした端末へ、お気に入り選手の出るレースの締切 N 分前に通知を送る。
アプリを閉じていても届く。実装は `push.js`（ライブラリなし。本文の暗号化は RFC 8291、送信元の証明は RFC 8292）。

```
アプリ → POST /push/subscribe { 通知の宛先, お気に入り選手, 何分前か } → KV push:subs
データ更新の cron → 番組表から「締切時刻と出場選手」だけを抜き出す → KV push:index（中身が変わった時だけ書く）
毎分の cron (* * * * *) → scheduled() → pushTick()
    締切の N 分前になったレースに、預かっているお気に入り選手が出ていれば、その端末の push service に送る
    送った記録 → KV push:sent:0 / push:sent:1（重ねて送らない。送り損ねは 2 分おきの回に 1 回だけ拾い直す）
```

- `scheduled()` は `event.cron` で振り分ける。毎分の cron はデータ更新（`refreshAll()`）を走らせない。
- 送信元の鍵（VAPID）は、最初の `GET /push/key` で Worker が自分で作って KV（`push:vapid`）に置く。**手動設定は無い。**
  （デプロイ後の確認が `/push/key` を呼ぶので、最初のデプロイで作られる。secret `VAPID_JWK` を入れればそちらを使う。）
- 通知の宛先として受け付けるのは、ブラウザの push service（`fcm.googleapis.com` / `*.push.apple.com` /
  `*.push.services.mozilla.com` / `*.notify.windows.com`）だけ。宛先は 30 件まで、1 宛先のお気に入りは 100 人まで。
- KV の書込（無料枠 1,000 回/日を本体と共用。使い切ると本体のデータ更新まで止まるので、どれにも上限がある）:
  索引 1〜3 回/日（場が締切を動かした日は、締切の置き場を書いた回だけ増える。置き場は 1 日 48 回まで）、cron の生存記録 4 回/日、宛先の文書（登録・変更・解除・無くなった宛先の掃除）は 1 日 60 回まで、
  送った記録は送った回だけで 1 日 100 回まで。毎分の確認そのものは読むだけ。
  裏ページの比べ用の締切直前のオッズ（`lab_odds.js`、下の表の `/api/lab-odds`）は 5 分に 1 回まで（締切の近いレースがある回だけ。
  レースは朝 8 時半〜夜 9 時なので 1 日 150 回ほど）。2026-12-25 から、直前のレースが全部取れなかった回も、理由だけを書く（上限は同じ）。
  公式の得点率の最後に取れた表（`points_official.js`、キー `pointrank:last:<場>`、2026-12-20〜）は場ごとに 1 日 4 回まで
  （日付が変わった最初の表と、中身が変わって 3 時間たった時だけ。アプリで見る場だけなので、ふつうは 1 日 10〜30 回）。
  送った記録が上限に達した日は、締切 N 分前ちょうどの回の通知だけを送り、拾い直しはしない
  （送ったかどうかを記録で確かめられないので、同じ通知を重ねて送らないことを優先する）。
- 同じ通知を試すのは 2 分おき（ちょうどの回・2 分後・4 分後 …）で、送った記録は分の偶奇で 2 つの文書に分けている。
  KV は、書いた内容がほかの場所から読めるようになるまで 60 秒ほどかかることがある（Cloudflare の説明では
  「60 秒かそれ以上」）。同じ文書の読み書きを 2 分以上空けることで、古い中身を読んで前の回の記録を上書きしたり、
  記録が読めずに重ねて送ったりするのを避ける。
- ちょうどの回は「送ってから記録」（記録を書けなくても通知は届ける）。拾い直し（ちょうどの回が欠けた・一時的に失敗した・
  直前に登録した）は「記録してから送る」で、記録を書けなければ送らない。KV に書けない間（書込枠を使い切った日など）に、
  isolate が替わるたびに同じ通知を送り直すことが無い。拾い直しは 1 回きり。
- push service への送信は転送 (3xx) を追わない（宛先の検証を転送で抜けさせない）。
- KV を読めなかった時（障害・読込枠切れ）は、その文書に書かない。「読めなかった」を「まだ無い」と取り違えると、
  次の書込でそれまでの中身を消してしまう（送信元の鍵を作り直す = それまでの宛先すべてに送れなくなる /
  預かっている宛先を 1 件で上書きする / 送った記録を消して送り直す）。登録・解除・テスト通知は 503 `kv_unavailable`、
  `/push/key` は 503 `no_key` を返し、毎分の確認は「ちょうどの回の通知だけ送って記録しない」に落とす。
- Cloudflare Free の Cron Triggers はアカウント合計 5 本まで。本体 3 + sentinel 1 = 4 本を使っている。
- 届かない時の調べ方は `docs/RUNBOOK.md` §12。

## エンドポイント

| パス | 用途 |
|---|---|
| `GET /health` | 疎通と KV 各キーの鮮度。`?strict=1&max_age_sec=N` は cron heartbeat が N 秒より古いと HTTP 500 |
| `GET /api/previews` `/api/programs` `/api/results` | PWA 用の本日データ（KV）。previews の `boats` は艇番をキーにした形（`{"1": {...}, …, "6": {...}}`）、気象は `race_wind` などの欄（下の「展示と気象」） |
| `GET /api/refresh-now` | `refreshAll()` を 1 回実行。未認証は 5 分に 1 回まで（超過は 429）。`TRIGGER_SECRET` を提示すれば無制限 |
| `GET /odds-proxy?type=&sid=&rno=&hd=` | boatrace.jp オッズの CORS プロキシ（表示中レースの実時間オッズ）。`type` = `win`（単勝・複勝）/ `exacta`（2連単・2連複）/ `trifecta`（3連単）/ `trio`（3連複）/ `wide`（拡連複） |
| `GET /result-proxy?jcd=&race=&hd=` | 結果 1 レースのオンデマンド取得 |
| `GET /beforeinfo-proxy?jcd=&race=&hd=[&close=HHMM]` | 直前情報 1 レースのオンデマンド取得。展示（艇番をキーにした `boats`）と、使える気象があれば `race_wind` などの欄を返す。`close` はそのレースの締切時刻（アプリが番組表から付ける）で、気象の計測時刻が締切前かを確かめるのに使う。展示前は `{"pending": true}`（欠場の艇がいれば `"absent": [艇番]` が付く）。展示の後の応答では、欠場の艇に `racer_absent: true`（進入は null） |
| `GET /orig-exhibition-proxy` | 各場オリジナル展示のプロキシ（対応場のみ） |
| `GET /racer-proxy?toban=` | 選手の今後の出場予定・過去 3 節・直近の優勝（公式の選手ページ 2 枚を解析した JSON）。アプリの選手ページを開いた時だけ呼ばれる。結果は edge に 3 時間置き（ブラウザには残り時間だけ置かせる）、edge に無い選手の取得は isolate ごとに 1 分 30 人まで（超過は 429）。公式が 403 / 429 を返したら、その isolate は 10 分取りに行かない（503）。過去 3 節のページだけが取れなかった時は、出場予定だけを `back3_ok: false` で返して 10 分まで置き、断られた（403 / 429）場合はそのページだけ 10 分取りに行かない（`timing.back3_status` = そのページの HTTP 状態、取りに行かなかった時は 0）。公式を待つのは 20 秒まで（502）。取得と保存は waitUntil で最後までやる（アプリが待ち切れずに切っても、次は edge から返る）。応答の `timing` に、公式サイトの応答にかかった時間（`profile_ms` / `back3_ms` = Worker が測った値、`edge_ms` / `origin_ms` = 公式サイトの `Server-Timing`）が入る（公式サイトが応答を遅らせているかの判別用、RUNBOOK §11.2）。KV は使わない |
| `GET /hotpepper` | 姉妹アプリ（旅食Navi）用のホットペッパー API 中継。KV は使わない |
| `GET /api/lab-odds?hd=YYYYMMDD&t=<分>,…` | 2026-12-15: 裏ページで選んだ買い方を全レース同じ条件で比べるための、締切直前のオッズ（`lab_odds.js`）。毎分の cron のうち 5 分に 1 回（分 % 5 = 2）、締切まで 2〜6 分のレース（2026-12-27 まで 1〜5 分。1 回 8 レースまで）の単勝・2連単・2連複・3連単・3連複を公式ページから取り、回ごとに 1 件 `labodds:<日付>:<分>` に置く（14 日で消える。2026-12-20 まで 3 日）。2026-12-20 から、同じ文書に締切まで 11〜15 分のレース（1 回 8 レースまで。直前の分と合わせて 1 回 32 ページまで）の単勝も入れる（`e`。オッズの動きを調べる材料）。`t` は回の分（epoch 分）で 40 個まで。1 回の決まり（2026-12-25〜）: 同時に待つのは 6 枚まで、1 枚の時間切れは送った時から 25 秒、取れなかったページ（時間切れ・つながらない・5xx）だけ 1 回取り直す（403 / 429 は取り直さず、2 枚断られたら残りを送らない）、全部で 32 ページまで、始めてから 55 秒といちばん早い締切の 3 秒前の早い方までに終える。応答は `{hd, docs: {<分>: {v, at, r: {"場-R": {c: 締切の分, w, x, q, t, r}}, e: {"場-R": {c, w}}, m: {"場-R": {<券種>: 理由}}, s: [送った枚数, うち取り直し]}}}`。`m` は取れなかった券種だけ（`to` 時間切れ / `late` 終わりの時刻 / `h403` など HTTP 状態 / `net` つながらない / `stop` 断られたので送らなかった / `none` 届いたがオッズを読めなかった） |
| `GET /api/pointrank?jcd=NN&hd=YYYYMMDD` | 2026-12-16: 公式の得点率（`points_official.js`）。アプリが得点率の欄を開いた時だけ、公式の得点率順位のページを 1 枚取り、表の見出しの「得点率」の列で読んで返す。edge に 10 分（読めなかった時は 2 分）置く。cron は使わない。KV は、2026-12-20 から最後に取れた表を場ごとに控えるのにだけ使い（`pointrank:last:<場>`、場ごとに 1 日 4 回まで・3 日で消える）、公式に断られ場のサイトからも取れない時（`http_403` / `http_429` / `blocked` / `fetch_error` / `venue_http_*` / `venue_fetch_error`）は、同じ日か前の日の控えを `stale: {hd, saved_at, reason}` を付けて返す（edge に 2 分）。日付は今日と昨日だけ。応答は `{ok, rows: [{no, name, rank, rate, pts, n}], diag, fetched_at}`（12/16 から name を足した。`計`・`得点計` の列があれば pts はそれ。1 つのページに表が 2 つ以上ある時（大村のグランプリとグランプリシリーズ）は、行に表の番号 `g` を付ける。同じ選手を落とすのは同じ表の中だけで、両方の表に載る選手は両方に残る）、読めない時は `{ok: false, reason, diag}`（diag = 表の数・見出し・読めた行の数・HTTP 状態・時間。12/16 から、ページの題名・「得点率」の前後の本文・「得点率」のある表の最初の 8 行（`[見出し]`・`|c2` 横の結合・`|r2` 縦の結合）も入れ、実物の形を見られるようにした）。拒否（403 / 429）の後はこの isolate で 10 分 boatrace.jp に取りに行かない。2026-12-18 から、boatrace.jp に断られた時（403 / 429・つながらない・休んでいる間）も場のサイトを読み、読めたら `official_refused` に断られた理由を付ける（場のサイトも読めない時は boatrace.jp の理由のまま、`diag.venue_reason` に場のサイトの理由）。一般戦で boatrace.jp に表が無い時（`no_table`）は、その場のサイトの得点率のページを読む（`source: 'venue'`、`&src=venue` で場のサイトだけ）。ページの場所は場ごとに決め打ち（`VENUE_PATH`、24 場。蒲郡はファイル名に日付が入る。大村は 2026-12-28 から `/yosou/point.php?day=日付`（グランプリの時はサイトのリンクが boatrace.jp の一覧だったので読んでいなかった）。戸田は 2026-12-28 から、トップの「得点率」ボタンが読む `/xml/kaisai/日付/point_ranking.xml` を読む（`diag.xml`。節の初日のレース前の全員 0 は `venue_no_data`、男子・女子などの 2 組は `g`））。表が見出しだけで選手が表の外に並ぶページ（常滑）は文字の並びから読む（`diag.from_text`）。アプリはこの値だけを出す（自前の計算はやめた）。`diag.venue` に読んだ URL・HTTP 状態・文字コード、`diag.official` に boatrace.jp で読めなかった理由。場のサイトの理由は `venue_*`（表の代わりに「データはございません」の時は `venue_no_data`） |
| `GET /push/key` | 締切前通知の送信元の公開鍵（アプリがブラウザの購読を作るのに使う）。無ければ作る |
| `POST /push/subscribe` | 通知の宛先・お気に入り選手・何分前かを預かる。本文は `text/plain` の JSON（ブラウザの事前確認を起こさない）。同じ内容なら KV に書かない |
| `POST /push/unsubscribe` | 宛先の登録を消す |
| `POST /push/test` | 登録済みの宛先にテスト通知を 1 通送る（`delay` 秒後、最大 20 秒。アプリを閉じて確かめる用）。push service の応答を `status` で返す |
| `GET /push/status` | 鍵の有無・宛先の数・索引のレース数・毎分の cron が最後に動いた時刻・今日送った数（宛先そのものは出さない） |
| `GET /push/selftest` | 実行環境の暗号が RFC 8291 の例と同じ本文を作るか（デプロイ後の確認用） |

### 展示と気象（previews）

- **boats の形**: 上流 (openapi) の previews は `boats` を配列（位置 0 = 1 号艇）で配る。この Worker とアプリは
  `boats[艇番]` で読み書きするので、取得の入口（`fetchPreviewsBase` → `normalizePreviewsDoc`）で艇番をキーにした形に
  そろえる。2026-11-27 までは配列のまま `boats[艇番]` に書いていて、取得した 1 号艇の値が位置 1（艇番の欄は 2）に入り、
  6 号艇の分は 7 番目の要素になっていた。その形の KV は `racer_propeller`（Worker が足した要素だけが持つ項目）で見分けて
  読み替える。
- **気象**: 上流の気象の欄（`race_wind` など）は遅れて届く（2026-11-27 は 10:55 JST まで全場が空で、11:10〜11:25 の間に
  開催中の 9 場の全 12R 分が入った。上流の値は、上流が取りに行った時点のその場の最新の計測値で、展示前のレースにも
  同じ値が入る）。上流を待たずに入れるため、展示の補完で取っている公式の直前情報ページの「水面気象情報」からも読む
  （`parseBeforeinfoWeather`。追加の取得は無い）。上流の行に気象が入っていても、Worker が読めた気象で置き換える。
  Worker が入れるのは、展示が出ていて、欄の見出しからそのレースの締切前の計測値だと分かる時だけ:
  - 「◯R時点」= そのレースより前のレースの時点の値 → 使う
  - 「HH:MM現在」= その時刻の値 → 締切の 3 時間前〜10 分後のものだけ使う（締切時刻が分からなければ使わない）。
    1R のページは、後から開くとその時点の「現在」の値を出す（過去日なら、その日の最後の計測値）
  - 見出しが空白（展示前）・読めない → 使わない
- **風向の番号** (`race_wind_direction_number`) は方位ではない。公式ページの `is-windN` をそのまま入れる:
  スタンドを下・1 マークを右に描いたコース図の上の矢印で、風の吹いていく向き。1 = 上向き（スタンド側 → バック側）から
  時計回りに 22.5° 刻み、17 = 無風。艇はホームストレッチを左 → 右に走るので、5（右向き）が追い風、13（左向き）が向かい風。
- 一度入れた展示・気象は、同じ日の間は次の回に引き継ぐ（`carryRicherExhibitions`。上流の行に展示・気象が入るのは
  遅れるため）。上流の行に展示が入ったら（展示の艇数が同じになったら）上流の行を使う。その時も、Worker が公式ページから
  足した項目のうち上流の行に無いもの（`racer_propeller` / `racer_parts_replaced` / `racer_adjust_weight` / `racer_absent`）は艇ごとに残す。
  調整重量は、上流では `racer_weight_adjustment` という名前。アプリはどちらの名前でも読み、両方ある時は Worker が
  展示の時に読んだ値を使う（上流が展示の前に取った値とは、まれに 0.5kg ほど違う）。
- `refreshAll()` の結果の `exhibition_scrape.weather` は、その回に気象も入れられたレース数。展示は入るのに 0 が続く時は、
  公式ページの気象の欄の形が変わった可能性がある（`scripts/tests/test_preview_weather.mjs` のフィクスチャを取り直す）。

CORS は Origin 許可リスト方式（`https://inotaka1979.github.io` と localhost:8000/8080）。
追加したい場合だけ、`ALLOWED_ORIGINS`（カンマ区切り）を設定する。

- Cloudflare の画面で登録する時は、種類を**シークレット**にする。テキストの変数は、次の `wrangler deploy`
  （= `cloudflare-worker/**` を変えた push）で消える（`wrangler.toml` に `[vars]` も `keep_vars` も無いため）。
- 値は origin（`https://<host>`）。ブラウザの Origin ヘッダには末尾の「/」が付かないので、「/」付きの値は一致しない。
  2026-11-29 に、リンクとしてコピーした値（末尾に「/」）を登録して許可が効かなかったので、末尾の「/」は読み飛ばすようにした。
- 2026-11-29 から、アプリの予備の置き場 `https://boatrace-oracle.inotaka1979.workers.dev` を登録してある
  （配信元 (GitHub Pages) が止まった時に使う。`docs/RUNBOOK.md` §17）。
- 許可が効いているかは、Origin を付けて叩いて `access-control-allow-origin` が返るかで分かる
  （`curl -s -o /dev/null -D - -H 'Origin: https://<host>' <Worker>/health`）。

## デプロイ

`cloudflare-worker/**` を変更して main に push すると `.github/workflows/deploy-worker.yml` が動く。

| job | 内容 |
|---|---|
| `deploy` | 本体をデプロイし `/health` が 200 であることを確認。続けて `/racer-proxy` を確認する（`scripts/verify_racer_proxy.sh`: 経路があること = 必須、公式から取れるか・応答時間・応答した拠点・edge の保存 = 記録のみ）。締切前通知は `scripts/verify_push.sh` で確認する（暗号が RFC の例と一致・鍵がある・決まった push service 以外の宛先を断る・登録の無い宛先に送らない = すべて必須） |
| `verify-push-cron` | 毎分の cron（締切前通知の確認）が動いている記録を確認（最大 4 分待つ。確認できなければ warning） |
| `deploy-sentinel` | sentinel をデプロイし、`/status` が 200・Service Binding が有効であることを確認 |
| `verify-sentinel-cron` | sentinel の cron が新バージョンで実際に発火したことを確認（最大 11 分待つ） |

Cloudflare ダッシュボードで「コードを編集」する必要は無い。

## 手動設定

**必須の手動設定は、初回セットアップ時に登録済みの GitHub Actions secret 2 つだけ。**

| 場所 | 名前 | 状態 |
|---|---|---|
| GitHub → Settings → Secrets → Actions | `CLOUDFLARE_API_TOKEN` | 登録済み（デプロイに使用） |
| 同上 | `CLOUDFLARE_ACCOUNT_ID` | 登録済み |

以下は**任意**で、未設定でも全機能が動く。

| 場所 | 名前 | 入れると変わること |
|---|---|---|
| Cloudflare → boatrace-sentinel → Settings → Variables and Secrets | `GH_TOKEN` | 本体 cron 停止時の再デプロイと issue 起票が「最大 1 日後（GitHub 側 watchdog）」から「15 分後（sentinel）」に早まる。データ更新は入れなくても sentinel の予備 cron で続く |
| Cloudflare → 両 Worker の Secret + GitHub Actions secret | `TRIGGER_SECRET` | `/api/refresh-now` の 5 分 throttle を素通りできる。sentinel は throttle に当たっても短時間待って再試行するので、通常は不要 |

> 旧設計（Worker が GitHub Actions を 3 分毎に dispatch する方式）で使っていた本体の
> `GITHUB_TOKEN` secret は、現在のコードでは参照していない。ダッシュボードに残っていても害は無いが、
> 不要なので削除してよい。

## 動作確認

```bash
# 本体: KV 各キーの鮮度と cron heartbeat
curl -s https://boatrace-scrape-trigger.inotaka1979.workers.dev/health | python3 -m json.tool

# sentinel: 本体の監視結果・sentinel 自身の cron 記録・過去の失敗区間
curl -s https://boatrace-sentinel.inotaka1979.workers.dev/status | python3 -m json.tool
```

障害時の手順は `docs/RUNBOOK.md` §8。

## 新しい Cloudflare アカウントで一から作る場合

1. Cloudflare で KV namespace を作成し、`wrangler.toml` と `sentinel/wrangler.toml` の
   `[[kv_namespaces]] id` を書き換える。
2. Cloudflare の API Token（テンプレート「Edit Cloudflare Workers」）と Account ID を、GitHub の
   Actions secret `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` に登録する。
3. Actions タブで「Deploy Cloudflare Worker」を実行する（cron trigger と Service Binding は
   `wrangler.toml` から自動で登録される）。
4. `src/discovery/openapi_client.js` の `WORKER_BASE`（変更後は build が必要）、`index.html` の
   preconnect / CSP、`sentinel/wrangler.toml` の `MAIN_BASE`、各 workflow 内の `*.workers.dev` の
   URL を新しいサブドメインに合わせる。
