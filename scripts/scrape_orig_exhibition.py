#!/usr/bin/env python3
"""各場「オリジナル展示」(一周/まわり足/直線/展示タイム)を取得する。

boatrace.jp(全国版)には無い、各場が独自に実測・公開する周回展示データを予想に取り込む。
場ごとにサイト構造が異なるため、場別パーサを持つ。現状は鳴門(jcd=14)に対応。

鳴門(n14.jp)の直前情報は AJAX:
  GET /sp/ajax/ajax_yosou.php?targetday=YYYYMMDD&race=N&req=cyokuzen&run=0
  (Referer / X-Requested-With ヘッダ必須。無いと空応答)
返る HTML の「各タイム」表: col4=展示, col5=一周, col6=まわり足, col7=直線、
各艇 2 行(メイン + 調整重量行)。rank_1/rank_2 クラスが各列の最速/2番手を示す。

出力 data/orig_exhibition/today.json(openapi 互換の補助データ):
  {"updated_at","race_date","exhibition":[
     {"race_stadium_number","race_number","boats":[
        {"racer_boat_number","ex_time","lap_time","turn_time","straight_time","adjust_weight"}]}]}
"""
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from io_utils import atomic_write_json  # noqa: E402
from time_utils import utc_iso_seconds  # noqa: E402
from http_utils import fetch_text  # noqa: E402
from bs4 import BeautifulSoup  # noqa: E402

JST = timezone(timedelta(hours=9))
OUTPUT = "data/orig_exhibition/today.json"

# 場レジストリ: 場ごとに platform と base(ドメイン) を登録するだけで対応場を増やせる。
#   platform "ajax_yosou": 鳴門型(n14.jp 系ベンダー)。/sp/ajax/ajax_yosou.php?req=cyokuzen を
#     Referer/XHR 付きで叩き、「各タイム」表(col4-7)を parse_naruto_cyokuzen で解析。
#     同型サイトの他場は base を足すだけで流用できる。
# ajax_yosou 形式(/sp/ajax/ajax_yosou.php?req=cyokuzen)で動く場のみ登録。
#   全24場 probe で判定: 5/10/13/18/20/21 は表取得OK、6/8/9/19 は同エンドポイント200(同ベンダー、
#   開催日/展示後に表が出る想定)。残り12場(1/2/3/4/11/12/15/16/17/22/23/24)は ajax_yosou.php が
#   404(502)=別サイト形式のため未登録(蒲郡7=静的+JSも別形式)。別形式は専用 platform で順次対応。
A = "ajax_yosou"
# platform "ajax_cyokuzen": 桐生/福岡型(yosou.js ベンダー)。
#   ?page=yosou-cyokuzen&race=N で session 設定 → /sp/ajax/ajax_cyokuzen.php を
#   取得し、レスポンス(<!--sep--> 区切り先頭ページ)を parse_kiryu_cyokuzen で解析。
#   桐生は「一周」でなく「半周」を計測(lap_time に格納)。福岡は同ベンダーで流用。
C = "ajax_cyokuzen"
# platform "toda_xml": 戸田型。race_table_original.js が
#   {base}/race/xml/kaisai/{YYYYMMDD}/race_table_original_{RR}.xml を読む。
#   XML record: teiban/ttime(展示)/rnd(一周)/cnr(まわり足)/str(直線)。
T = "toda_xml"
# platform "gamagori_recomend": 蒲郡型。recomend{date}{jcd}{RR}.htm(静的)の
#   table.ta_recomend に コース/枠番/展示/一周/まわり足/直線。展示後に値が入る。
G = "gamagori_recomend"
# platform "miyajima_post": 宮島型。POST race_common/require/kaisai_reload.php
#   {race,date} のレスポンスを '####' で split、dt[8]=周回タイム断片を
#   parse_miyajima_shukai で解析(ヘッダ駆動)。
M = "miyajima_post"
# platform "biwako_modules": びわこ型。独自CMS。直前はタブ式で、オリジナル展示は
#   /modules/yosou/cyokuzen.php?day=YYYYMMDD&race=N&if=0&kind=2 にある
#   (kind=0直前情報/1スタート展示/2オリジナル展示)。表は col5-8=展示/一周/まわり足/直線
#   のヘッダ駆動形式のため parse_naruto_cyokuzen で解析可能。
BW = "biwako_modules"
# platform "suminoe_yoso": 住之江型。SP は iframe で per-race htm を読む。直前情報
#   予想タブ = /asp/kyogi/12/sp/yoso05{RR}.htm に オリジナル展示(枠/展示/一周/まわり足)。
#   時刻列 th が全て col10・枠セルが waku01.. のため位置ベースの専用パーサで解析。
SU = "suminoe_yoso"
# platform "omura": 大村(omurakyotei.jp 独自ドメイン)。/yosou/sp/syussou/?day=&race=
#   に 枠/ST/展示タイム/一周/まわり足/直線/チルト の位置ベース表(枠=waku{N})が
#   インライン。ST も同表にあり st_time も取得。
OM = "omura"
# B-07 (2026-07-26): 正直な bot UA (ブラウザ偽装を撤去)
_UA = "Mozilla/5.0 (compatible; BoatRaceOracle/1.0; +https://github.com/inotaka1979/boatrace-ai)"
VENUES = {
    1: {"platform": C, "base": "https://www.kiryu-kyotei.com"},        # 桐生(半周計測)
    # 江戸川(3)は独自CMSで「オリジナル展示」タブ自体が無い=非公開のため登録から除外
    # 児島(16): 住之江と同じ kyogi 配信 /asp/kyogi/16/sp/yoso05{RR}.htm (probe 2026-07-03)。
    #   表は 2 行ヘッダ + 位置ベース(waku0N/体重/チルト/展示/一周/まわり足/直線)の変種で、
    #   parse_kojima_yoso が解析(scrape_suminoe_yoso 内でフォールバック)。
    16: {"platform": SU, "base": "https://www.kojimaboat.jp"},
    # 平和島(4): kyogi 配信(トップ iframe /asp/kyogi/04/sp/top_syusso01.htm を確認)。
    #   直前情報は同系の yoso05{RR}.htm と推定。表レイアウトは住之江型/児島型の
    #   どちらでも scrape_suminoe_yoso のパーサフォールバックが吸収する。
    4: {"platform": SU, "base": "https://www.heiwajima.gr.jp"},
    11: {"platform": BW, "base": "https://www.boatrace-biwako.jp"},    # びわこ(独自CMS modules/kind=2)
    12: {"platform": SU, "base": "https://www.boatrace-suminoe.jp"},   # 住之江(iframe yoso05RR)
    24: {"platform": OM, "base": "https://omurakyotei.jp"},            # 大村(独自ドメイン syussou)
    2: {"platform": T, "base": "https://www.boatrace-toda.jp"},        # 戸田(XML)
    7: {"platform": G, "base": "https://www.gamagori-kyotei.com"},     # 蒲郡(予想紙htm)
    17: {"platform": M, "base": "https://www.boatrace-miyajima.com"},  # 宮島(POST dt[8])
    22: {"platform": C, "base": "https://www.boatrace-fukuoka.com"},   # 福岡(同ベンダー)
    # 唐津: ajax_cyokuzen.php は 404。同ベンダーの表を含むフルページから取得(probe 2026-07-02)。
    #   2026-12-06: サイトの作り替え（11/30 ごろ）で前のページ page=yosou-cyokuzen&race=N は
    #   「404 NOT FOUND」のページ（HTTP は 200）になり、11/30 から 0 レースだった。同じ表は
    #   「展示タイム」のタブ page=yosou-tenjitime&nthday=YYYYMMDD&race=N にある（日付が要る）。
    23: {"platform": C, "base": "https://www.boatrace-karatsu.jp",
         "path": "/sp/index.php?page=yosou-tenjitime&nthday={ymd}&race={rno}"},
    5: {"platform": A, "base": "https://www.boatrace-tamagawa.com"},   # 多摩川 ✓
    6: {"platform": A, "base": "https://www.boatrace-hamanako.jp"},    # 浜名湖(同ベンダー)
    8: {"platform": A, "base": "https://www.boatrace-tokoname.jp"},    # 常滑(同ベンダー)
    9: {"platform": A, "base": "https://www.boatrace-tsu.com"},        # 津(同ベンダー)
    10: {"platform": A, "base": "https://www.boatrace-mikuni.jp"},     # 三国 ✓
    13: {"platform": A, "base": "https://www.boatrace-amagasaki.jp"},  # 尼崎 ✓
    14: {"platform": A, "base": "https://www.n14.jp"},                 # 鳴門 ✓
    18: {"platform": A, "base": "https://www.boatrace-tokuyama.jp"},   # 徳山 ✓
    19: {"platform": A, "base": "https://www.boatrace-shimonoseki.jp"},  # 下関(同ベンダー)
    20: {"platform": A, "base": "https://www.wmb.jp"},                 # 若松 ✓
    21: {"platform": A, "base": "https://www.boatrace-ashiya.com"},    # 芦屋 ✓
}


def _f(s):
    try:
        v = float(str(s).strip())
        return v if v > 0 else 0.0
    except (TypeError, ValueError):
        return 0.0


# 抽出する時刻フィールド(予想に効く)。体重/チルト/調整は boatrace.jp 側で取得済みのため対象外。
_TIME_LABELS = {
    "展示": "ex_time",        # 直線150m 展示タイム
    "展示タイム": "ex_time",   # 徳山等は「展示タイム」表記
    "一周": "lap_time",       # 一周タイム
    "まわり足": "turn_time",   # まわり足
    "直線": "straight_time",  # 直線
}
_COL_RE = __import__("re").compile(r"^col\d+$")


def _header_col_map(table):
    """ヘッダ th から {field: colクラス} を作る。場により列構成が違うため動的に対応付ける。"""
    mp = {}
    for r in table.find_all("tr"):
        ths = r.find_all("th")
        if not ths:
            continue
        for th in ths:
            label = th.get_text(strip=True)
            field = _TIME_LABELS.get(label)
            if not field or field in mp:
                continue
            single = [c for c in (th.get("class") or []) if _COL_RE.match(c)]
            if single:
                mp[field] = single[0]
        # 全フィールド揃ったら終了
        if len(mp) == len(_TIME_LABELS):
            break
    return mp


def parse_naruto_cyokuzen(html, sid, rno):
    """各場の cyokuzen(オリジナル展示)HTML → {race_stadium_number,race_number,boats} | None。

    ヘッダ駆動で 展示/一周/まわり足/直線 の列を特定し、各艇(td.waku 行)から抽出する。
    場により列構成(col4-7 / col5-8 等)が違っても正しく取れる。展示前で表が無ければ None。
    """
    soup = BeautifulSoup(html, "html.parser")
    target = None
    for tbl in soup.find_all("table"):
        txt = tbl.get_text()
        # 直線は任意(徳山は 展示/一周/まわり足 のみで直線列なし)。
        #   コアの 一周 & まわり足 が揃う表をオリジナル展示表とみなす。
        if ("一周" in txt) and ("まわり足" in txt):
            target = tbl
            break
    if target is None:
        return None

    colmap = _header_col_map(target)
    # 最低限 一周/まわり足 の列が取れないと信頼できない(直線は任意)
    if not all(k in colmap for k in ("lap_time", "turn_time")):
        return None

    boats = []
    for row in target.find_all("tr"):
        waku_td = row.find("td", class_="waku")
        if not waku_td:
            continue
        try:
            waku = int(waku_td.get_text(strip=True))
        except (TypeError, ValueError):
            continue
        if not (1 <= waku <= 6):
            continue
        rec = {"racer_boat_number": waku}
        for field, colcls in colmap.items():
            td = row.find("td", class_=colcls)
            rec[field] = _f(td.get_text(strip=True)) if td else 0.0
        # 欠けたフィールドは 0.0 で補完
        for field in _TIME_LABELS.values():
            rec.setdefault(field, 0.0)
        boats.append(rec)

    if not boats:
        return None
    return {
        "race_stadium_number": int(sid),
        "race_number": int(rno),
        "boats": boats,
    }


def parse_kiryu_cyokuzen(html, sid, rno):
    """桐生/福岡型(ajax_cyokuzen.php)の cyokuzen HTML → race dict | None。

    レスポンスは '<!--sep-->' 区切りの複数ページで、先頭が直前情報。
    テーブル thead: 艇番/体重/チルト/展示タイム(col4)/オリジナル展示データ
      (col5_1=半周, col5_2=まわり足, col5_3=直線)。各艇 2 行(メイン + 調整行)。
    本体セルは col5-1/col5-2/col5-3(ハイフン)。展示前は col5-7 に
    「表示するデータがありません」が merge されるため時刻は 0.0 になる。
    ※桐生は「一周」でなく「半周」を独自計測。順位ベースの予想加点に使うため
      半周を lap_time に格納する(スケールでなく艇間順位が効くので互換)。
    """
    segments = html.split("<!--sep-->")
    target = None
    for seg in segments or [html]:
        soup = BeautifulSoup(seg, "html.parser")
        for tbl in soup.find_all("table"):
            head = tbl.find("thead")
            if not head:
                continue
            t = head.get_text()
            # 同ベンダー(yosou.js): 桐生=半周, 江戸川/福岡等は一周 の可能性。
            #   どちらでも col5_1=その周回タイム/col5_2=まわり足/col5_3=直線 で位置同一。
            if (("半周" in t) or ("一周" in t)) and ("まわり足" in t) and ("直線" in t):
                target = tbl
                break
        if target is not None:
            break
    if target is None:
        return None

    body = target.find("tbody") or target
    boats = []
    for row in body.find_all("tr"):
        c1 = row.find("td", class_="col1")
        if not c1:
            continue  # 調整行(col2_1 のみ)はスキップ
        try:
            waku = int(c1.get_text(strip=True))
        except (TypeError, ValueError):
            continue
        if not (1 <= waku <= 6):
            continue
        ex = row.find("td", class_="col4")
        rec = {
            "racer_boat_number": waku,
            "ex_time": _f(ex.get_text(strip=True)) if ex else 0.0,
            "lap_time": 0.0, "turn_time": 0.0, "straight_time": 0.0,
        }
        # 展示前は col5-7(merge セル)=データ無し → 0.0 のまま
        if not row.find("td", class_="col5-7"):
            cells = [row.find("td", class_=f"col5-{n}") for n in (1, 2, 3)]
            if not any(cells):
                # クラスが付かない場合の位置フォールバック: col4 の後ろ 3 セル
                tds = row.find_all("td")
                idx = next((i for i, td in enumerate(tds)
                            if "col4" in (td.get("class") or [])), -1)
                if idx >= 0:
                    cells = tds[idx + 1: idx + 4]
            vals = [_f(td.get_text(strip=True)) if td else 0.0 for td in cells]
            vals += [0.0] * (3 - len(vals))
            rec["lap_time"], rec["turn_time"], rec["straight_time"] = vals[:3]
        boats.append(rec)

    if not boats:
        return None
    return {
        "race_stadium_number": int(sid),
        "race_number": int(rno),
        "boats": boats,
    }


def parse_toda_original(xml_bytes, sid, rno):
    """戸田型(race_table_original.xml)→ race dict | None。

    XML record 項目: teiban(艇番) / ttime(展示) / rnd(一周) / cnr(まわり足) /
      str(直線) / tiltc / taiju / ctaiju。値域で確認済み(rnd≈37-38=一周,
      cnr≈5.7-5.9=まわり足, str≈7=直線, ttime≈6.7=展示)。
    展示前は record が無い/空 → None または時刻 0.0(誤データを出さない)。
    """
    import xml.etree.ElementTree as ET
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError:
        return None
    boats = []
    for rec in root.findall(".//record"):
        def _t(tag):
            el = rec.find(tag)
            return el.text if el is not None else None
        try:
            waku = int((_t("teiban") or "").strip())
        except (TypeError, ValueError):
            continue
        if not (1 <= waku <= 6):
            continue
        boats.append({
            "racer_boat_number": waku,
            "ex_time": _f(_t("ttime")),
            "lap_time": _f(_t("rnd")),      # 一周
            "turn_time": _f(_t("cnr")),     # まわり足
            "straight_time": _f(_t("str")),  # 直線
        })
    if not boats:
        return None
    return {
        "race_stadium_number": int(sid),
        "race_number": int(rno),
        "boats": boats,
    }


def parse_gamagori_recomend(html, sid, rno):
    """蒲郡型(recomend 予想紙htm)→ race dict | None。

    table.ta_recomend のヘッダ: コース/枠番/展示ﾀｲﾑ/一周/まわり足/直線。
    各行: td.cho_course(進入) / td.cho_waku(艇番) / td.ori_time×4
      (展示, 一周, まわり足, 直線)。展示前は ori_time が '---' → 0.0。
    """
    soup = BeautifulSoup(html, "html.parser")
    target = None
    for tbl in soup.find_all("table"):
        head = tbl.get_text()
        if ("一周" in head) and ("まわり足" in head) and ("直線" in head):
            target = tbl
            break
    if target is None:
        return None
    boats = []
    for row in target.find_all("tr"):
        waku_td = row.find("td", class_="cho_waku")
        if not waku_td:
            continue
        try:
            waku = int(waku_td.get_text(strip=True))
        except (TypeError, ValueError):
            continue
        if not (1 <= waku <= 6):
            continue
        ot = [td.get_text(strip=True) for td in row.find_all("td", class_="ori_time")]
        ot += [""] * (4 - len(ot))  # 展示, 一周, まわり足, 直線
        boats.append({
            "racer_boat_number": waku,
            "ex_time": _f(ot[0]),
            "lap_time": _f(ot[1]),       # 一周
            "turn_time": _f(ot[2]),      # まわり足
            "straight_time": _f(ot[3]),  # 直線
        })
    if not boats:
        return None
    boats.sort(key=lambda b: b["racer_boat_number"])
    return {
        "race_stadium_number": int(sid),
        "race_number": int(rno),
        "boats": boats,
    }


_MIYA_LAB = {"展示": "ex_time", "展示タイム": "ex_time", "一周": "lap_time",
             "まわり足": "turn_time", "回り足": "turn_time", "直線": "straight_time"}


def parse_miyajima_shukai(html, sid, rno):
    """宮島型(kaisai_reload.php の dt[8]=周回タイム HTML 断片)→ race dict | None。

    ヘッダ駆動: 一周/まわり足/直線 を含む表を探し、ヘッダ行のラベル位置で列を特定、
    各データ行から 艇番(先頭付近の 1-6 の単独セル) と各タイムを抽出する。
    実 dt[8] 構造は宮島開催日に最終確認(展示前は空 → None)。
    """
    import re
    soup = BeautifulSoup(html, "html.parser")
    target = None
    for tbl in soup.find_all("table"):
        t = tbl.get_text()
        if ("一周" in t) and ("まわり足" in t or "回り足" in t) and ("直線" in t):
            target = tbl
            break
    if target is None:
        return None
    rows = target.find_all("tr")
    colidx = {}
    for row in rows:
        cells = row.find_all(["th", "td"])
        found = {}
        for i, c in enumerate(cells):
            f = _MIYA_LAB.get(c.get_text(strip=True).replace(" ", ""))
            if f and f not in found:
                found[f] = i
        if all(k in found for k in ("lap_time", "turn_time", "straight_time")):
            colidx = found
            break
    if not colidx:
        return None
    boats = []
    seen = set()
    for row in rows:
        cells = row.find_all("td")
        if len(cells) <= colidx["straight_time"]:
            continue
        waku = None
        for c in cells[:3]:
            tx = c.get_text(strip=True)
            if re.fullmatch(r"[1-6]", tx):
                waku = int(tx)
                break
        if waku is None or waku in seen:
            continue

        def _cell(field):
            i = colidx.get(field, -1)
            return _f(cells[i].get_text(strip=True)) if 0 <= i < len(cells) else 0.0
        seen.add(waku)
        boats.append({
            "racer_boat_number": waku,
            "ex_time": _cell("ex_time"),
            "lap_time": _cell("lap_time"),
            "turn_time": _cell("turn_time"),
            "straight_time": _cell("straight_time"),
        })
    if not boats:
        return None
    boats.sort(key=lambda b: b["racer_boat_number"])
    return {"race_stadium_number": int(sid), "race_number": int(rno), "boats": boats}


def _has_times(race):
    """1 艇でも一周/まわり足/直線が入っていれば True(展示後)。"""
    return any(
        (b["lap_time"] or b["turn_time"] or b["straight_time"]) > 0
        for b in race.get("boats", [])
    )


# ajax_yosou のオリジナル展示 req は場により異なる。多くは cyokuzen だが、
#   津(9)は「展示情報」タブ=sttenji にオリジナル展示(一周/まわり足/直線)がある。
_ORIG_REQ = {9: "sttenji"}


def _fetch_one_ajax(base, jcd, rno, date_str, headers):
    req = _ORIG_REQ.get(jcd, "cyokuzen")
    url = (f"{base}/sp/ajax/ajax_yosou.php"
           f"?targetday={date_str}&race={rno}&req={req}&run=0")
    try:
        html = fetch_text(url, timeout=12, retries=1, headers=headers)
        race = parse_naruto_cyokuzen(html, jcd, rno)
        if race and _has_times(race):
            return race
    except Exception:
        pass  # 非対応場/欠番/展示前は静かに skip(誤データを出さない)
    return None


def scrape_ajax_yosou(base, jcd, date_str):
    """ajax_yosou 形式の全 12R を並列取得し、展示タイムが入ったレースのみ返す。"""
    headers = {"Referer": base + "/sp/", "X-Requested-With": "XMLHttpRequest"}
    out = []
    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(_fetch_one_ajax, base, jcd, rno, date_str, headers)
                for rno in range(1, 13)]
        for fut in as_completed(futs):
            race = fut.result()
            if race:
                out.append(race)
    out.sort(key=lambda r: r["race_number"])
    return out


_TOBAN_RE = __import__("re").compile(r"toban=(\d{3,5})")


def _roster(html):
    """レスポンス中の登録番号(toban)先頭 6 件 = 出走選手。レース選択の検証用。"""
    return tuple(_TOBAN_RE.findall(html)[:6])


def _fetch_one_cyokuzen(base, jcd, rno, path_fmt=None, ymd=""):
    """桐生/福岡型: ajax_cyokuzen.php?race=N を直接取得(race別データ)。

    path_fmt で URL パターンを差し替え可能(唐津は ajax が 404 で、同ベンダー表を
    含むフルページ /sp/index.php?page=yosou-tenjitime&nthday=YYYYMMDD&race=N から取得する。
    {ymd} には開催日 YYYYMMDD が入る。2026-12-06 までは page=yosou-cyokuzen&race=N)。
    旧実装は cookie session(page→ajax)でレースを設定していたが、現行サイトでは
    session でレースが切り替わらず全レースが同一データ=roster 重複で全抑止される
    不具合があった。直接 ?race=N を付けると cookie 無しで race 別データが返るため
    そちらに切替える。返す race には検証用 roster(_roster)を添える。
    """
    path_fmt = path_fmt or "/sp/ajax/ajax_cyokuzen.php?race={rno}"
    # 児島のように URL 変種が不明な場は list で複数候補を順に試す
    fmts = path_fmt if isinstance(path_fmt, (list, tuple)) else [path_fmt]
    for fmt in fmts:
        try:
            html = fetch_text(base + fmt.format(rno=rno, ymd=ymd), timeout=12, retries=1,
                              headers={"Referer": base + "/sp/",
                                       "X-Requested-With": "XMLHttpRequest"})
            race = parse_kiryu_cyokuzen(html, jcd, rno)
            if race and _has_times(race):
                race["_roster"] = _roster(html)
                return race
        except Exception:
            continue  # 非対応/欠番/展示前は静かに次の候補へ(誤データを出さない)
    return None


def scrape_ajax_cyokuzen(base, jcd, date_str, path_fmt=None):
    """桐生/福岡型の全 12R を取得。レース選択不具合による重複は抑止する。

    cookie session でレースを選べない実装差異があると全レースが同一データを
    返し得る。non-zero 署名(各艇の半周/まわり足/直線)が複数レースで重複する
    場合はレース選択が信頼できないと判断し、その場の出力を空にする(誤った
    レース割当を出さない=silent な予想劣化を防ぐ)。
    """
    out = []
    # 逐次取得: 並行だと cookie/IP セッションが衝突して全レースが同一データを返し
    #   (roster 重複→全抑止)、桐生/福岡が空になる。1 レースずつ session を確立して取る。
    for rno in range(1, 13):
        race = _fetch_one_cyokuzen(base, jcd, rno, path_fmt, ymd=date_str)
        if race:
            out.append(race)

    # 出走選手 roster でレース選択の妥当性を検証: cookie でレースを切替えられない
    # 実装差異があると全レースが同一 roster を返す → 重複したら誤割当を避けて全抑止。
    rosters = [r.get("_roster") or () for r in out]
    if any(rosters) and len(set(rosters)) != len(rosters):
        print(f"  jcd={jcd}: race-selection unreliable "
              f"(duplicate rosters) → suppress all {len(out)} races")
        return []
    for r in out:
        r.pop("_roster", None)
    out.sort(key=lambda r: r["race_number"])
    return out


# 戸田 XML の相対 './xml/...' 解決先 base 候補(最初に取れたものを採用)
_TODA_PREFIXES = ("/race", "", "/sp", "/owpc/pc/race")


def scrape_toda_xml(base, jcd, date_str):
    """戸田型: race_table_original_{RR}.xml を全12R取得し、展示後のみ返す。"""
    out = []
    prefix_ok = None
    for rno in range(1, 13):
        rr = f"{rno:02d}"
        prefixes = (prefix_ok,) if prefix_ok else _TODA_PREFIXES
        for pre in prefixes:
            url = (f"{base}{pre}/xml/kaisai/{date_str}/"
                   f"race_table_original_{rr}.xml")
            try:
                raw = fetch_text(url, timeout=12, retries=1,
                                 headers={"Referer": base + "/"})
            except Exception:
                continue
            prefix_ok = pre
            race = parse_toda_original(raw.encode("utf-8"), jcd, rno)
            if race and _has_times(race):
                out.append(race)
            break
    out.sort(key=lambda r: r["race_number"])
    return out


def scrape_gamagori_recomend(base, jcd, date_str):
    """蒲郡型: recomend{YYYYMMDD}{jcd}{RR}.htm を全12R取得し、展示後のみ返す。"""
    out = []
    for rno in range(1, 13):
        rid = f"{date_str}{jcd:02d}{rno:02d}"
        url = (f"{base}/asp/gamagori/sp/kyogi/kyogihtml/recomend/"
               f"recomend{rid}.htm")
        try:
            html = fetch_text(url, timeout=12, retries=1,
                              headers={"Referer": base + "/"})
        except Exception:
            continue
        race = parse_gamagori_recomend(html, jcd, rno)
        if race and _has_times(race):
            out.append(race)
    out.sort(key=lambda r: r["race_number"])
    return out


def parse_suminoe_yoso(html, sid, rno):
    """住之江型(yoso05{RR}.htm 直前情報予想)→ race dict | None。

    住之江は時刻列の th が全て同じ class(col10)で col 駆動が効かず、枠セルが
    waku01..waku06。ヘッダ th の並び順(枠/選手名/体重/チルト/展示/一周/まわり足)
    から位置を取り、td を位置で読む(直線列は無い)。
    """
    soup = BeautifulSoup(html, "html.parser")
    target = None
    for tbl in soup.find_all("table"):
        t = tbl.get_text()
        if ("一周" in t) and ("まわり" in t):
            target = tbl
            break
    if target is None:
        return None
    # ヘッダ th の並び(枠を含む行)からラベル順を得る
    head = []
    for tr in target.find_all("tr"):
        ths = tr.find_all("th")
        labels = [th.get_text(strip=True) for th in ths]
        if "枠" in labels:
            head = labels
            break
    if not head:
        return None

    def _idx(label):
        return head.index(label) if label in head else -1

    i_ex = _idx("展示")
    i_lap = _idx("一周")
    i_turn = _idx("まわり足")
    i_str = _idx("直線")
    if i_lap < 0 or i_turn < 0:
        return None

    boats = []
    for tr in target.find_all("tr"):
        first = tr.find("td")
        if not first:
            continue
        m = re.search(r"waku0*(\d+)", " ".join(first.get("class") or []))
        if not m:
            continue
        waku = int(m.group(1))
        if not (1 <= waku <= 6):
            continue
        tds = tr.find_all("td")

        def _v(i):
            return _f(tds[i].get_text(strip=True)) if 0 <= i < len(tds) else 0.0

        boats.append({
            "racer_boat_number": waku,
            "ex_time": _v(i_ex),
            "lap_time": _v(i_lap),
            "turn_time": _v(i_turn),
            "straight_time": _v(i_str),
        })
    if not boats:
        return None
    # スタート展示 ST を併せて抽出(同ページ内 dl: dt=ST文字列, dd.boatN=艇番)。
    #   boatrace.jp 直前情報が未取得でも ST/展示タイムを補完できるようにする。
    #   ".10"→0.10、"F.03"→フライング(負)。
    st_by_boat = {}
    for dl in soup.find_all("dl"):
        dt = dl.find("dt")
        dd = dl.find("dd")
        if not dt or not dd:
            continue
        mb = re.search(r"boat([1-6])", " ".join(dd.get("class") or []))
        if not mb:
            continue
        txt = dt.get_text(strip=True)
        num = re.sub(r"[^0-9.]", "", txt)
        try:
            v = float(num)
        except ValueError:
            continue
        st_by_boat[int(mb.group(1))] = -v if ("F" in txt.upper()) else v
    for b in boats:
        if b["racer_boat_number"] in st_by_boat:
            b["st_time"] = st_by_boat[b["racer_boat_number"]]
    return {
        "race_stadium_number": int(sid),
        "race_number": int(rno),
        "boats": boats,
    }


def parse_kojima_yoso(html, sid, rno):
    """児島型(kyogi yoso05{RR}.htm 直前情報)→ race dict | None。

    住之江と同じ kyogi 配信だがヘッダが 2 行(枠/体重/チルト/展示タイム/オリジナル
    展示データ + 調整/一周/まわり足/直線)のため、住之江の 1 行ヘッダ位置対応が
    効かない。データ行は td.waku0N + クラス無し位置ベース 7 セル
    (枠/体重/チルト/展示/一周/まわり足/直線) で、位置固定で読む(probe 2026-07-03 実証)。
    """
    soup = BeautifulSoup(html, "html.parser")
    boats = []
    seen = set()
    for tbl in soup.find_all("table"):
        t = tbl.get_text()
        if not (("一周" in t) and ("まわり足" in t)
                and ("直線" in t) and ("展示" in t)):
            continue
        for tr in tbl.find_all("tr"):
            first = tr.find("td")
            if not first:
                continue
            m = re.search(r"(?:^|\s)waku0*([1-6])(?:\s|$)",
                          " ".join(first.get("class") or []))
            if not m:
                continue
            tds = tr.find_all("td")
            if len(tds) < 7:
                continue  # 調整行(1セル)や出走選手一覧(6セル)を除外
            waku = int(m.group(1))
            if waku in seen:
                continue
            seen.add(waku)
            boats.append({
                "racer_boat_number": waku,
                "ex_time": _f(tds[3].get_text(strip=True)),
                "lap_time": _f(tds[4].get_text(strip=True)),
                "turn_time": _f(tds[5].get_text(strip=True)),
                "straight_time": _f(tds[6].get_text(strip=True)),
            })
        if boats:
            break
    if not boats:
        return None
    return {
        "race_stadium_number": int(sid),
        "race_number": int(rno),
        "boats": boats,
    }


def parse_heiwajima_yoso(html, sid, rno):
    """平和島型(kyogi yoso05{RR}.htm 直前情報)→ race dict | None。

    kyogi 第三の変種(probe 2026-07-03)。ヘッダは 枠/選手名/(空)/「1周」/「周り足」/
    直線 で表記が 一周/まわり足 と異なる。データ行は td.waku0N + 選手名 td +
    th「タイム」+ 時刻 3 セル(2 行目は th「時速」で waku 無し=自然に除外)。
    末尾 3 td を 1周/周り足/直線 として読む。展示タイム列は無い(boatrace.jp 側で取得)。
    """
    soup = BeautifulSoup(html, "html.parser")
    boats = []
    seen = set()
    for tbl in soup.find_all("table"):
        t = tbl.get_text()
        if not (((("1周" in t) or ("一周" in t))
                 and (("周り足" in t) or ("まわり足" in t)) and ("直線" in t))):
            continue
        for tr in tbl.find_all("tr"):
            first = tr.find("td")
            if not first:
                continue
            m = re.search(r"(?:^|\s)waku0*([1-6])(?:\s|$)",
                          " ".join(first.get("class") or []))
            if not m:
                continue
            tds = tr.find_all("td")
            if len(tds) < 5:
                continue  # 時速行(3セル)や別表を除外
            waku = int(m.group(1))
            if waku in seen:
                continue
            seen.add(waku)
            vals = [_f(td.get_text(strip=True)) for td in tds[-3:]]
            boats.append({
                "racer_boat_number": waku,
                "ex_time": 0.0,
                "lap_time": vals[0],
                "turn_time": vals[1],
                "straight_time": vals[2],
            })
        if boats:
            break
    if not boats:
        return None
    return {
        "race_stadium_number": int(sid),
        "race_number": int(rno),
        "boats": boats,
    }


def scrape_suminoe_yoso(base, jcd, date_str):
    """住之江/児島/平和島型: 直前情報予想 /asp/kyogi/{jcd}/sp/yoso05{RR}.htm を全12R取得。

    SP は iframe で per-race htm を読む。直前情報予想タブ = yoso05{RR:02d}.htm。
    表レイアウトは場により変種があるため 住之江型 → 児島型 → 平和島型 の順に試す。
    展示後のみ(時刻あり)返す。
    """
    out = []
    for rno in range(1, 13):
        url = f"{base}/asp/kyogi/{jcd}/sp/yoso05{rno:02d}.htm"
        try:
            html = fetch_text(url, timeout=12, retries=1,
                              headers={"Referer": base + "/sp/"})
        except Exception:
            continue
        race = (parse_suminoe_yoso(html, jcd, rno)
                or parse_kojima_yoso(html, jcd, rno)
                or parse_heiwajima_yoso(html, jcd, rno))
        if race and _has_times(race):
            out.append(race)
    out.sort(key=lambda r: r["race_number"])
    return out


def parse_omura(html, sid, rno):
    """大村型(omurakyotei.jp /yosou/sp/syussou/)→ race dict | None。

    SP 出走表ページに直前展示表がインライン。位置ベース: 枠/ST/展示タイム/一周/
    まわり足/直線/チルト、枠セルは waku{N}。ST も同表にあるため st_time も取る
    (".39"→0.39、"F"→フライング=負)。
    """
    soup = BeautifulSoup(html, "html.parser")
    target = None
    for tbl in soup.find_all("table"):
        t = tbl.get_text()
        if ("一周" in t) and ("まわり" in t) and ("ST" in t):
            target = tbl
            break
    if target is None:
        return None
    head = []
    for tr in target.find_all("tr"):
        ths = tr.find_all("th")
        if ths:
            head = [th.get_text(strip=True).replace(" ", "").replace("\n", "")
                    for th in ths]
            break
    if not head:
        return None

    def _idx(label):
        for i, lab in enumerate(head):
            if label in lab:
                return i
        return -1

    i_st = _idx("ST")
    i_ex = _idx("展示")
    i_lap = _idx("一周")
    i_turn = _idx("まわり足")
    i_str = _idx("直線")
    if i_lap < 0 or i_turn < 0:
        return None

    boats = []
    for tr in target.find_all("tr"):
        first = tr.find("td")
        if not first:
            continue
        m = re.search(r"waku(\d+)", " ".join(first.get("class") or []))
        if not m:
            continue
        waku = int(m.group(1))
        if not (1 <= waku <= 6):
            continue
        tds = tr.find_all("td")

        def _v(i):
            return _f(tds[i].get_text(strip=True)) if 0 <= i < len(tds) else 0.0

        rec = {
            "racer_boat_number": waku,
            "ex_time": _v(i_ex),
            "lap_time": _v(i_lap),
            "turn_time": _v(i_turn),
            "straight_time": _v(i_str),
        }
        if 0 <= i_st < len(tds):
            stx = tds[i_st].get_text(strip=True)
            sv = re.sub(r"[^0-9.]", "", stx)
            try:
                v = float(sv)
                rec["st_time"] = -v if ("F" in stx.upper()) else v
            except ValueError:
                pass
        boats.append(rec)
    if not boats:
        return None
    return {
        "race_stadium_number": int(sid),
        "race_number": int(rno),
        "boats": boats,
    }


def scrape_omura(base, jcd, date_str):
    """大村型: /yosou/sp/syussou/?day=YYYYMMDD&race=NN を全12R取得。"""
    out = []
    for rno in range(1, 13):
        url = f"{base}/yosou/sp/syussou/?day={date_str}&race={rno:02d}"
        try:
            html = fetch_text(url, timeout=12, retries=1,
                              headers={"Referer": base + "/yosou/sp/syussou/"})
        except Exception:
            continue
        race = parse_omura(html, jcd, rno)
        if race and _has_times(race):
            out.append(race)
    out.sort(key=lambda r: r["race_number"])
    return out


def _miyajima_post(base, race, date_str):
    """宮島 kaisai_reload.php に POST し応答全文を返す。

    実応答は '####' 区切り 49 パートで、オリジナル展示表は part[7] にあるが
    開催/レースで index が動き得るため、全文を parse_miyajima_shukai に渡して
    「一周/まわり足/直線 を含む表」を検索させる(part 番号に依存しない)。
    """
    import urllib.parse
    import urllib.request
    data = urllib.parse.urlencode({"race": race, "date": date_str}).encode()
    req = urllib.request.Request(
        base + "/race_common/require/kaisai_reload.php", data=data,
        headers={"User-Agent": _UA, "Referer": base + "/",
                 "X-Requested-With": "XMLHttpRequest",
                 "Content-Type": "application/x-www-form-urlencoded"})
    with urllib.request.urlopen(req, timeout=12) as r:
        return r.read().decode("utf-8", errors="replace")


def scrape_miyajima_post(base, jcd, date_str):
    """宮島型: 全12R を kaisai_reload.php に POST し dt[8] を解析、展示後のみ返す。"""
    out = []
    with ThreadPoolExecutor(max_workers=3) as ex:
        futs = {ex.submit(_miyajima_post, base, rno, date_str): rno
                for rno in range(1, 13)}
        for fut in as_completed(futs):
            rno = futs[fut]
            try:
                body = fut.result()
            except Exception:
                continue
            if not body:
                continue
            race = parse_miyajima_shukai(body, jcd, rno)
            if race and _has_times(race):
                out.append(race)
    out.sort(key=lambda r: r["race_number"])
    return out


def scrape_biwako_modules(base, jcd, date_str):
    """びわこ型: /modules/yosou/cyokuzen.php?...&kind=2 を全12R取得し展示後のみ返す。

    表は col5-8=展示/一周/まわり足/直線 のヘッダ駆動形式のため
    parse_naruto_cyokuzen を流用する。
    """
    out = []
    for rno in range(1, 13):
        url = (f"{base}/modules/yosou/cyokuzen.php"
               f"?day={date_str}&race={rno}&if=0&kind=2")
        try:
            html = fetch_text(url, timeout=12, retries=1,
                              headers={"Referer": base + "/"})
        except Exception:
            continue  # 欠番/展示前は静かに skip
        race = parse_naruto_cyokuzen(html, jcd, rno)
        if race and _has_times(race):
            out.append(race)
    out.sort(key=lambda r: r["race_number"])
    return out


def scrape_venue(jcd, cfg, date_str):
    """レジストリの platform に応じて場のオリジナル展示を取得する。"""
    if cfg["platform"] == "ajax_yosou":
        return scrape_ajax_yosou(cfg["base"], jcd, date_str)
    if cfg["platform"] == "ajax_cyokuzen":
        return scrape_ajax_cyokuzen(cfg["base"], jcd, date_str, cfg.get("path"))
    if cfg["platform"] == "biwako_modules":
        return scrape_biwako_modules(cfg["base"], jcd, date_str)
    if cfg["platform"] == "suminoe_yoso":
        return scrape_suminoe_yoso(cfg["base"], jcd, date_str)
    if cfg["platform"] == "omura":
        return scrape_omura(cfg["base"], jcd, date_str)
    if cfg["platform"] == "toda_xml":
        return scrape_toda_xml(cfg["base"], jcd, date_str)
    if cfg["platform"] == "gamagori_recomend":
        return scrape_gamagori_recomend(cfg["base"], jcd, date_str)
    if cfg["platform"] == "miyajima_post":
        return scrape_miyajima_post(cfg["base"], jcd, date_str)
    print(f"  jcd={jcd}: unknown platform {cfg['platform']}")
    return []


def main() -> int:
    os.makedirs(os.path.dirname(OUTPUT), exist_ok=True)
    date_str = datetime.now(JST).strftime("%Y%m%d")
    exhibition = []
    for jcd, cfg in VENUES.items():
        races = scrape_venue(jcd, cfg, date_str)
        print(f"  jcd={jcd} ({cfg['platform']}): {len(races)} races with times")
        exhibition.extend(races)
    atomic_write_json(OUTPUT, {
        "updated_at": utc_iso_seconds(),
        "race_date": f"{date_str[0:4]}-{date_str[4:6]}-{date_str[6:8]}",
        "exhibition": exhibition,
    })
    print(f"wrote {OUTPUT}: {len(exhibition)} races with original exhibition times")
    return 0


if __name__ == "__main__":
    sys.exit(main())
