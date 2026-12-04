#!/usr/bin/env python3
"""場ごとの特徴（data/db/venue_traits.json）を、上流 (openapi) の過去の結果から作る。

  python3 scripts/build_venue_traits.py                    # 直近 3 年分を取り、data/db/venue_traits.json を書く
  python3 scripts/build_venue_traits.py --cache DIR        # 取った分を DIR に残す（次回は続きから）
  python3 scripts/build_venue_traits.py --cache DIR --no-fetch   # 取りに行かず、DIR にある分だけで作る
  python3 scripts/build_venue_traits.py --end 20261128 --days 1095 --out /tmp/x.json
  python3 scripts/build_venue_traits.py --emit-wind-table  # 集計はしない。data/db/venue_traits.json の score から
                                                           # src/analysis/wind_table.js（予想の採点に足す表）を書く

背景（2026-11-29）: 利用者の依頼「各場の特徴の詳細を調べれますか？インが強いとかどんな風が吹くとアウトが強くなるとか」。
アプリの各場の画面（レース一覧の見出しの下）に出す。月に 1 回、build-venue-traits.yml が作り直す。

元データ: https://boatraceopenapi.github.io/results/v2/YYYY/YYYYMMDD.json（1 日 1 ファイル。気象と進入が付いている）。
  自前の data/results/ は 55 日分しか無く、気象も付いていないので使わない。

集計するもの（場ごと・全国）:
  コース別の 1 着率・2 連対率・3 連対率 / 決まり手 / 万舟率 / 枠なり率 / 季節ごとの 1 コース 1 着率 /
  風の吹き方（3m 以上・5m 以上の割合、向き）/ 風による 1 コース 1 着率の変化 /
  1 コースが負けた時（lose1。2026-12-04）: 勝つコース・1 コースの艇の 2 着と 3 着・多い勝ち方（勝ったコース × 決まり手）と
  その時の 2 着・多い 3 連単（コースの並び）・3 連単の配当の中央値（1 コースが勝った時 / 負けた時）
  （利用者の依頼「朝調べた情報も場ごとにして場の特徴に追加して」。全国の数字は docs/history/2026-12-2.md の
  「1 コースが負ける時に、どの艇が絡むか」）

風による変化の出し方（docs/history/2026-11-5.md の「場の特徴」の節に検証の結果）:
  - 風の強い日と弱い日では、レース番号（番組）と季節の構成が違う（1 コース 1 着率は 1R 59% → 3R 46% → 12R 71%）。
    そのまま比べると番組の違いを風の効果と取り違えるので、場ごとにロジスティック回帰で、レース番号と季節をそろえる:
        logit P(そのコースが 1 着) = レース番号 (12) + 季節 (3) + 風の区分（基準 = 風 0〜2m）
  - 風の区分 = 向き（追い風 / 向かい風 / 右横風 / 左横風）× 強さ（3〜4m / 5m 以上）。
    風向の番号は公式ページのコース図の上の矢印（追い風 3〜7・向かい風 11〜15・右横風 16,1,2・左横風 8〜10・17 = 無風）。
  - 場ごとの係数はばらつきが大きい（検証期間では、そのまま使うと全国共通の値より悪い）。全国の値（場ごとの係数を
    誤差の逆数の重みで合わせたもの）へ縮めて使う。縮める強さは、場の間の本当のばらつき τ² と、その場の誤差で決まる
    （レースの少ない風ほど全国の値に近づく）。τ² は半分に見積もる（EB_K。検証でいちばん良かった強さ）。

予想の採点に足す表（score。2026-11-29）:
  - 上の集計から、場 (0 = 全国, 1〜24) × 風の区分（弱い風 + 8 区分）× コース (1〜6) の表を作る。
    値 = 100 × ln(その風の時の 1 着率 ÷ その場の平均の 1 着率)。
  - コースごとの効果は全国共通（層 = 場 × レース番号 × 季節 の中で比べる Mantel–Haenszel）。1 コースだけ、場ごとの差
    （上の「全国の値へ縮めた」係数）を足す。見ていない期間の検証は docs/BACKTEST.md「風の採点」。
  - アプリは、この表を src/analysis/wind_table.js として固定で持つ（--emit-wind-table で写し、ビルドする）。
    月に 1 回の作り直しでは JSON だけが変わる。差が大きくなったら scripts/tests/test_wind_score.js が知らせる。

numpy は使わない（GitHub Actions・開発環境のどちらにも入れていない）。集計したセル（レース番号 × 季節 × 風の区分）に
対して IRLS を回すので、1 回の当てはめは一瞬で終わる。
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "data" / "db" / "venue_traits.json"
WIND_TABLE_PATH = ROOT / "src" / "analysis" / "wind_table.js"
UPSTREAM = "https://boatraceopenapi.github.io/results/v2/{y}/{ymd}.json"
VERSION = 1

NAMES = {
    1: "桐生", 2: "戸田", 3: "江戸川", 4: "平和島", 5: "多摩川", 6: "浜名湖", 7: "蒲郡", 8: "常滑",
    9: "津", 10: "三国", 11: "びわこ", 12: "住之江", 13: "尼崎", 14: "鳴門", 15: "丸亀", 16: "児島",
    17: "宮島", 18: "徳山", 19: "下関", 20: "若松", 21: "芦屋", 22: "福岡", 23: "唐津", 24: "大村",
}
# 水質と干満差。公式の場のページ（https://www.boatrace.jp/owpc/pc/data/stadium?jcd=NN の MEMO）から（2026-11-29 に確認）
WATER = {
    1: ("淡水", False), 2: ("淡水", False), 3: ("汽水", True), 4: ("海水", True), 5: ("淡水", False),
    6: ("汽水", True), 7: ("汽水", False), 8: ("海水", False), 9: ("汽水", False), 10: ("淡水", False),
    11: ("淡水", False), 12: ("淡水", False), 13: ("淡水", False), 14: ("海水", True), 15: ("海水", True),
    16: ("海水", True), 17: ("海水", True), 18: ("海水", True), 19: ("海水", True), 20: ("海水", True),
    21: ("淡水", False), 22: ("汽水", True), 23: ("淡水", False), 24: ("海水", True),
}

DIRS = ("tail", "head", "right", "left")     # 追い風 / 向かい風 / 右横風（スタンド側から）/ 左横風（バック側から）
SPEEDS = ("34", "5")                         # 3〜4m / 5m 以上
BUCKETS = tuple(d + s for d in DIRS for s in SPEEDS)
OTHER = "x"                                  # 向きが分からない・その場では少なすぎる区分
GROUPS = ("c1", "c2", "c3", "c456")         # 風の表に出すコースのまとまり

MIN_FIT_N = 30        # 場ごとの当てはめで、独立の区分として扱う最少レース数（未満は「その他」へ）
MIN_SHOW_N = 60       # 場の表に出す最少レース数（3 年で 60 = 年 20 レース）
EB_K = 0.5            # 場の間のばらつき τ² に掛ける値（検証で選んだ。小さいほど全国の値へ強く縮める）
RIDGE = 1e-2
MAN_YEN = 10000       # 万舟 = 3 連単 1 万円以上
MIN_DAYS_RATIO = 0.97  # 取れた日がこれ未満なら書かない
MIN_VENUE_RACES = 1500  # どの場もこれ以上のレースが要る（3 年で 1 場 6,000〜7,500）
SHRINK_RATIO = 0.9    # 前回の総レース数のこの割合を下回る結果では上書きしない
LOSE_PATS = 4         # 1 コースが負けた時の「多い勝ち方」を出す数
LOSE_PAT_MIN_N = 100  # 勝ち方を出す最少レース数（3 年で 100）。2 着の割合が ±5 ポイントほどに収まる
LOSE_TRIS = 3         # 1 コースが負けた時の「多い 3 連単」を出す数


# ───────────────────────── 風の区分 ─────────────────────────

def wind_dir(wd):
    """風向の番号 → 'tail' / 'head' / 'right' / 'left'。無風 (17)・範囲外・欠測は None。"""
    if not isinstance(wd, int) or isinstance(wd, bool):
        return None
    if 3 <= wd <= 7:
        return "tail"
    if 11 <= wd <= 15:
        return "head"
    if wd in (16, 1, 2):
        return "right"
    if wd in (8, 9, 10):
        return "left"
    return None


def wind_bucket(w, wd):
    """風速 (m)・風向の番号 → 風の区分。弱い風（0〜2m）は None（基準）。向きが分からない 3m 以上は OTHER。"""
    if not isinstance(w, (int, float)) or isinstance(w, bool) or w != w or w < 0:
        return OTHER                      # 風速の記録が無い行は、基準にも区分にも入れない
    if w <= 2:
        return None
    d = wind_dir(wd)
    if d is None:
        return OTHER
    return d + ("34" if w <= 4 else "5")


def season_idx(d):
    """'YYYY-MM-DD' → 0 春 (3〜5 月) / 1 夏 (6〜8) / 2 秋 (9〜11) / 3 冬 (12〜2)。"""
    m = int(d[5:7])
    return 3 if m in (12, 1, 2) else 0 if m <= 5 else 1 if m <= 8 else 2


# ───────────────────────── 取得と控え ─────────────────────────

def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def compact_race(row):
    """上流の 1 レース分 → 集計に使う欄だけ（控えの 1 行）。"""
    boats = []
    for b in row.get("boats") or []:
        if isinstance(b, dict):
            boats.append([b.get("racer_boat_number"), b.get("racer_course_number"),
                          b.get("racer_start_timing"), b.get("racer_place_number")])
    pay = row.get("payouts") or {}
    tri = pay.get("trifecta") if isinstance(pay, dict) else None
    p3 = tri[0].get("payout") if isinstance(tri, list) and tri and isinstance(tri[0], dict) else None
    return {
        "d": row.get("race_date"), "s": row.get("race_stadium_number"), "r": row.get("race_number"),
        "w": _num(row.get("race_wind")), "wd": row.get("race_wind_direction_number"), "wv": _num(row.get("race_wave")),
        "k": row.get("race_technique_number"), "b": boats, "p3": _num(p3),
    }


def parse_day(text):
    """上流の 1 日分の JSON 文字列 → 控えの行のリスト。形が違えば ValueError。"""
    doc = json.loads(text)
    rows = doc.get("results") if isinstance(doc, dict) else None
    if not isinstance(rows, list):
        raise ValueError("results が無い")
    return [compact_race(r) for r in rows if isinstance(r, dict)]


def day_range(end, days):
    """end（date）までの days 日分の 'YYYYMMDD'（古い順）。"""
    return [(end - timedelta(days=i)).strftime("%Y%m%d") for i in range(days - 1, -1, -1)]


def fetch_history(cache, ymds, fetch, sleep=time.sleep, interval=0.1, log=print):
    """足りない日を 1 件ずつ取り、<cache>/<YYYYMM>.jsonl に足す。取れた日（と上流に無い日）は done.txt に書く。

    返り値: {'ok': 取れた日数, 'missing': 上流に無い日数 (404), 'errors': 取れなかった日 [ymd…]}
    """
    cache.mkdir(parents=True, exist_ok=True)
    done_path = cache / "done.txt"
    done = set(done_path.read_text(encoding="utf-8").split()) if done_path.exists() else set()
    ok = missing = 0
    errors = []
    for ymd in ymds:
        if ymd in done:
            continue
        url = UPSTREAM.format(y=ymd[:4], ymd=ymd)
        status, text = None, None
        for attempt in range(3):
            status, text = fetch(url)
            if status in (200, 404):
                break
            sleep(1.5 * (attempt + 1))
        if status == 404:
            missing += 1
        elif status == 200 and text:
            try:
                rows = parse_day(text)
            except ValueError as e:
                errors.append(ymd)
                log(f"NG {ymd}: 形が違う ({e})")
                continue
            with (cache / f"{ymd[:6]}.jsonl").open("a", encoding="utf-8") as f:
                for r in rows:
                    f.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n")
            ok += 1
        else:
            errors.append(ymd)
            log(f"NG {ymd}: {status}")
            continue
        with done_path.open("a", encoding="utf-8") as f:
            f.write(ymd + "\n")
        if (ok + missing) % 100 == 0:
            log(f"… {ymd} まで（取得 {ok} 日・上流に無い {missing} 日・失敗 {len(errors)} 日）")
        sleep(interval)
    return {"ok": ok, "missing": missing, "errors": errors}


def load_history(cache, start, end):
    """控えから、start〜end（'YYYY-MM-DD'。両端を含む）のレースを読む。"""
    races = []
    for path in sorted(cache.glob("*.jsonl")):
        ym = path.stem
        if ym < start[:4] + start[5:7] or ym > end[:4] + end[5:7]:
            continue
        with path.open(encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    x = json.loads(line)
                except ValueError:
                    continue
                d = x.get("d") if isinstance(x, dict) else None
                if isinstance(d, str) and start <= d <= end:
                    races.append(x)
    return races


# ───────────────────────── 1 レースの読み取り ─────────────────────────

def read_race(x):
    """控えの 1 行 → 集計用の値。成立していないレース（6 艇そろわない・1 着が 1 艇でない）は None。

    返す: {'s','r','d','se','win','place': {コース: 着順}, 'waku': 枠なりか, 'sec','thi': 2 着・3 着のコース,
           'bucket', 'w', 'wdir', 'k', 'p3'}
    """
    s, r, d = x.get("s"), x.get("r"), x.get("d")
    if not (isinstance(s, int) and 1 <= s <= 24 and isinstance(r, int) and 1 <= r <= 12):
        return None
    if not (isinstance(d, str) and len(d) == 10 and d[4] == "-" and d[7] == "-"):
        return None
    boats = x.get("b")
    if not isinstance(boats, list) or len(boats) != 6:
        return None
    place = {}
    waku = True
    for b in boats:
        if not isinstance(b, list) or len(b) < 4:
            return None
        lane, course, pl = b[0], b[1], b[3]
        if not (isinstance(course, int) and 1 <= course <= 6) or course in place:
            return None                    # 進入が 1〜6 にそろわない（欠場・進入の記録なし）
        place[course] = pl if isinstance(pl, int) and 1 <= pl <= 6 else None
        if lane != course:
            waku = False
    winners = [c for c, pl in place.items() if pl == 1]
    if len(winners) != 1:
        return None                        # 不成立・同着
    seconds = [c for c, pl in place.items() if pl == 2]
    thirds = [c for c, pl in place.items() if pl == 3]
    w = x.get("w")
    k = x.get("k")
    p3 = x.get("p3")
    return {
        "s": s, "r": r, "d": d, "se": season_idx(d), "win": winners[0], "place": place, "waku": waku,
        # 2 着・3 着のコース（同着・着順の無いレースは None）
        "sec": seconds[0] if len(seconds) == 1 else None, "thi": thirds[0] if len(thirds) == 1 else None,
        "bucket": wind_bucket(w, x.get("wd")), "w": w if isinstance(w, (int, float)) else None,
        "wdir": wind_dir(x.get("wd")), "k": k if isinstance(k, int) and 1 <= k <= 6 else None,
        "p3": p3 if isinstance(p3, (int, float)) and p3 > 0 else None,
    }


# ───────────────────────── 集計 ─────────────────────────

class Tally:
    """1 つの場（または全国）の集計。"""

    def __init__(self):
        self.n = 0
        self.win = [0] * 6
        self.top2 = [0] * 6
        self.top3 = [0] * 6
        self.kim = [0] * 6
        self.kim_n = 0
        self.man = 0
        self.man_n = 0
        self.waku = 0
        self.sea_n = [0] * 4
        self.sea_c1 = [0] * 4
        self.sea_w3 = [0] * 4
        self.sea_dir = [[0] * 4 for _ in range(4)]
        self.wind_n = 0                    # 風速の記録があるレース
        self.w3 = 0
        self.w5 = 0
        self.dir3 = [0] * 4
        self.calm_n = 0
        self.calm_win = [0] * 6
        self.bucket_n = {}
        self.cells = {}                    # (レース番号, 季節, 風の区分) → [n, 1c, 2c, 3c, 4c, 5c, 6c が 1 着の数]
        # 1 コースが負けた時（2026-12-04）
        self.l_n = 0                       # 1 コースが負けたレース
        self.l_win = [0] * 6               # その時に勝ったコース
        self.l_c1 = [0, 0]                 # 1 コースの艇が 2 着・3 着
        self.l_k = 0                       # 決まり手の分かるレース
        self.l_pat = {}                    # (勝ったコース, 決まり手) → [数, 2 着のコース別の数 ×6, 2 着の分かる数]
        self.l_tri_n = 0                   # 2・3 着まで分かるレース
        self.l_tri = {}                    # (1 着, 2 着, 3 着のコース) → 数
        self.pay = ([], [])                # 3 連単の払戻（1 コースが勝った時 / 負けた時）

    def add(self, x):
        self.n += 1
        win = x["win"]
        self.win[win - 1] += 1
        for c, pl in x["place"].items():
            if pl is not None and pl <= 2:
                self.top2[c - 1] += 1
            if pl is not None and pl <= 3:
                self.top3[c - 1] += 1
        if x["k"] is not None:
            self.kim[x["k"] - 1] += 1
            self.kim_n += 1
        if x["p3"] is not None:
            self.man_n += 1
            if x["p3"] >= MAN_YEN:
                self.man += 1
        if x["waku"]:
            self.waku += 1
        se = x["se"]
        self.sea_n[se] += 1
        if win == 1:
            self.sea_c1[se] += 1
        w = x["w"]
        b = x["bucket"]
        if w is not None:
            self.wind_n += 1
            if w >= 3:
                self.w3 += 1
                self.sea_w3[se] += 1
                if x["wdir"] is not None:
                    di = DIRS.index(x["wdir"])
                    self.dir3[di] += 1
                    self.sea_dir[se][di] += 1
            if w >= 5:
                self.w5 += 1
            if b is None:
                self.calm_n += 1
                self.calm_win[win - 1] += 1
        self.bucket_n[b] = self.bucket_n.get(b, 0) + 1
        cell = self.cells.setdefault((x["r"], se, b), [0] * 7)
        cell[0] += 1
        cell[win] += 1
        if x["p3"] is not None:
            self.pay[0 if win == 1 else 1].append(x["p3"])
        if win != 1:
            self.add_lose1(x)

    def add_lose1(self, x):
        """1 コースが負けたレース。2 着・3 着は read_race の sec / thi（同着・着順なしは None = 数えない）。"""
        win, sec, thi = x["win"], x.get("sec"), x.get("thi")
        self.l_n += 1
        self.l_win[win - 1] += 1
        c1 = x["place"].get(1)
        if c1 == 2:
            self.l_c1[0] += 1
        elif c1 == 3:
            self.l_c1[1] += 1
        if x["k"] is not None:
            self.l_k += 1
            pat = self.l_pat.setdefault((win, x["k"]), [0, [0] * 6, 0])
            pat[0] += 1
            if sec is not None:
                pat[1][sec - 1] += 1
                pat[2] += 1
        if sec is not None and thi is not None:
            self.l_tri_n += 1
            key = (win, sec, thi)
            self.l_tri[key] = self.l_tri.get(key, 0) + 1


def tally(races):
    """読み取ったレース → {0: 全国, 1..24: 場}。"""
    out = {i: Tally() for i in range(0, 25)}
    for x in races:
        out[0].add(x)
        out[x["s"]].add(x)
    return out


# ───────────────────────── ロジスティック回帰（純 Python） ─────────────────────────

def solve(a, b):
    """連立一次方程式 a·x = b（部分ピボットつきガウスの消去）。a・b は壊さない。"""
    n = len(b)
    m = [row[:] + [b[i]] for i, row in enumerate(a)]
    for i in range(n):
        p = max(range(i, n), key=lambda r: abs(m[r][i]))
        if abs(m[p][i]) < 1e-12:
            raise ValueError("特異な行列")
        if p != i:
            m[i], m[p] = m[p], m[i]
        piv = m[i][i]
        for j in range(i, n + 1):
            m[i][j] /= piv
        for r in range(n):
            if r != i and m[r][i] != 0.0:
                f = m[r][i]
                for j in range(i, n + 1):
                    m[r][j] -= f * m[i][j]
    return [m[i][n] for i in range(n)]


def invert_diag(a):
    """逆行列の対角成分（係数の分散）。"""
    n = len(a)
    out = []
    for i in range(n):
        e = [0.0] * n
        e[i] = 1.0
        out.append(solve(a, e)[i])
    return out


def _sigmoid(z):
    if z > 30:
        return 1.0 - 1e-13
    if z < -30:
        return 1e-13
    return 1.0 / (1.0 + math.exp(-z))


def fit_logit(rows, ncol, ridge=RIDGE, iters=60):
    """まとめたデータのロジスティック回帰（IRLS）。

    rows: [(立つ列の番号の組, レース数 n, 当たりの数 k)]。返り値: (係数, 係数の分散)。
    """
    beta = [0.0] * ncol
    h = None
    for _ in range(iters):
        h = [[0.0] * ncol for _ in range(ncol)]
        g = [0.0] * ncol
        for cols, n, k in rows:
            p = _sigmoid(sum(beta[c] for c in cols))
            wt = n * p * (1.0 - p)
            res = k - n * p
            for a in cols:
                g[a] += res
                ha = h[a]
                for b in cols:
                    ha[b] += wt
        for a in range(ncol):
            h[a][a] += ridge
            g[a] -= ridge * beta[a]
        step = solve(h, g)
        beta = [b + s for b, s in zip(beta, step)]
        if max(abs(s) for s in step) < 1e-9:
            break
    return beta, invert_diag(h)


def wind_effects(t, outcome, min_n=MIN_FIT_N):
    """1 つの場で、風の区分ごとの係数 (logit) と誤差。

    outcome: セルの値（[n, 1c…6c]）から「当たりの数」を出す関数。
    返り値: {区分: (係数, 誤差, レース数)}（min_n 以上の区分だけ）
    """
    fit_buckets = [b for b in BUCKETS if t.bucket_n.get(b, 0) >= min_n]
    col = {b: 15 + i for i, b in enumerate(fit_buckets)}
    other = 15 + len(fit_buckets)
    rows = []
    for (rno, se, b), cell in t.cells.items():
        cols = [rno - 1]
        if se:
            cols.append(11 + se)          # 夏 12・秋 13・冬 14（基準 = 春）
        if b is not None:
            cols.append(col.get(b, other))
        rows.append((tuple(cols), cell[0], outcome(cell)))
    if not rows:
        return {}
    beta, var = fit_logit(rows, other + 1)
    return {b: (beta[c], math.sqrt(max(var[c], 0.0)), t.bucket_n[b]) for b, c in col.items()}


def pool(est):
    """場ごとの (係数, 誤差) を合わせる（DerSimonian–Laird）。返り値: (全国の値, 場の間のばらつき τ²)。"""
    if not est:
        return 0.0, 0.0
    w = [1.0 / (se * se) for _, se in est]
    th = [b for b, _ in est]
    sw = sum(w)
    m = sum(wi * ti for wi, ti in zip(w, th)) / sw
    if len(est) < 3:
        return m, 0.0
    q = sum(wi * (ti - m) ** 2 for wi, ti in zip(w, th))
    c = sw - sum(wi * wi for wi in w) / sw
    tau2 = max(0.0, (q - (len(est) - 1)) / c) if c > 0 else 0.0
    w2 = [1.0 / (1.0 / wi + tau2) for wi in w]
    m2 = sum(wi * ti for wi, ti in zip(w2, th)) / sum(w2)
    return m2, tau2


def shrink(theta, se, nat, tau2, k=EB_K):
    """その場の係数を、全国の値へ縮める。"""
    v = k * tau2
    b = v / (v + se * se) if v > 0 else 0.0
    return nat + b * (theta - nat)


def _logit(p):
    p = min(max(p, 1e-9), 1 - 1e-9)
    return math.log(p / (1 - p))


def shift_pp(p0, theta):
    """基準の率 p0 に、logit で theta を足した時の変化（ポイント）。"""
    return 100.0 * (_sigmoid(_logit(p0) + theta) - p0)


OUTCOMES = {
    "c1": lambda c: c[1],
    "c2": lambda c: c[2],
    "c3": lambda c: c[3],
    "c456": lambda c: c[4] + c[5] + c[6],
}


def wind_model(tallies):
    """風の効果。返り値: (全国 {区分: {group: logit}}, 場ごとの 1 コース {sid: {区分: (縮めた logit, レース数)}})。"""
    per = {g: {sid: wind_effects(tallies[sid], f) for sid in range(1, 25)} for g, f in OUTCOMES.items()}
    nat = {}
    tau2 = {}
    for b in BUCKETS:
        nat[b] = {}
        for g in GROUPS:
            est = [(v[b][0], v[b][1]) for v in per[g].values() if b in v]
            m, t2 = pool(est)
            nat[b][g] = m
            if g == "c1":
                tau2[b] = t2
    venue = {}
    for sid in range(1, 25):
        venue[sid] = {}
        for b in BUCKETS:
            n = tallies[sid].bucket_n.get(b, 0)
            if b in per["c1"][sid]:
                th, se, _ = per["c1"][sid][b]
                venue[sid][b] = (shrink(th, se, nat[b]["c1"], tau2[b]), n)
            else:
                venue[sid][b] = (nat[b]["c1"], n)   # その場では少なすぎる風は、全国の値
    return nat, venue


# ───────────────────────── 採点に足す表 ─────────────────────────

SCORE_BUCKETS = ("calm",) + BUCKETS   # 弱い風（0〜2m）+ 向き 4 × 強さ 2
SCORE_UNIT = 100                      # 表の値 = 100 × ln(その風の時の 1 着率 ÷ その場の平均の 1 着率)
SCORE_LIMIT = 100                     # 表の値の上限（100 = 1 着率が約 2.7 倍。実際は −20〜+45。超えたら当てはめの失敗とみなす）


MIN_COURSE_WINS = 100   # その風での 1 着がこれ未満のコース（4〜6 コース）は、4〜6 コースをまとめた値を使う


def mh_log_or(tallies, bucket, courses):
    """その風と弱い風を、場 × レース番号 × 季節 の層の中で比べた共通オッズ比の対数（Mantel–Haenszel）。

    courses = 1 着を数えるコースの組（(6,) や (4, 5, 6)）。返り値: (対数オッズ比, その風での 1 着の数)。
    コース別（特に 5・6 コース）は 1 着が少なく、場ごとのロジスティック回帰を合わせると標本の小さい区分で上に偏る。
    層の中の 2×2 表を足し合わせるこの推定は、反復が要らず、標本の小さい層にも強い。
    """
    num = den = 0.0
    wins = 0
    for sid in range(1, 25):
        strata = {}
        for (rno, se, b), cell in tallies[sid].cells.items():
            if b != bucket and b is not None:
                continue
            k = sum(cell[c] for c in courses)
            st = strata.setdefault((rno, se), [0, 0, 0, 0])
            if b == bucket:
                st[0] += k
                st[1] += cell[0] - k
                wins += k
            else:
                st[2] += k
                st[3] += cell[0] - k
        for win_w, lose_w, win_c, lose_c in strata.values():
            n = win_w + lose_w + win_c + lose_c
            if n:
                num += win_w * lose_c / n
                den += lose_w * win_c / n
    return (math.log(num / den) if num > 0 and den > 0 else 0.0), wins


def course_effects(tallies):
    """全国の、風の区分 × コース（1〜6）の効果（logit）。{区分: [6 コース]}

    4〜6 コースで、その風での 1 着が MIN_COURSE_WINS に満たない所（横風 5m 以上の 6 コースなど）は、
    4〜6 コースをまとめた値にする（1 着が数十件では、コースごとの違いと標本の揺れを見分けられない）。
    """
    out = {}
    for b in BUCKETS:
        outer, _ = mh_log_or(tallies, b, (4, 5, 6))
        row = []
        for c in range(1, 7):
            th, wins = mh_log_or(tallies, b, (c,))
            row.append(outer if c >= 4 and wins < MIN_COURSE_WINS else th)
        out[b] = row
    return out


def _wind_dist(p0, theta):
    """弱い風の時の分布 p0（6 コース）に、コースごとの logit の増減 theta を足した分布（合計 1）。"""
    p = [_sigmoid(_logit(p0[c]) + theta[c]) for c in range(6)]
    s = sum(p)
    return [x / s for x in p]


def score_table(tallies, nat_fx, venue_fx):
    """採点に足す表。返り値: {sid (0 = 全国): [区分ごとに [6 コースの値]]}（区分の並びは SCORE_BUCKETS）。

    値 = 100 × ln(その風の時の 1 着率 ÷ その場の平均の 1 着率)。アプリは L1 の温度を掛けて score に足す
    （score/温度 が logit なので、1 着率がちょうどこの比で動く）。
    - コースごとの風の効果は全国共通（course_effects）。1 コースだけ、その場の差（全国へ縮めた値 − 全国の値）を足す。
    - 「その場の平均」で割る: 場の基準（コース別の勝率）は、風の日も含めた平均だから。弱い風の日は 1 コースが少し上がる。
      平均を引かずに足すと、風の無い場合より悪くなることを検証で確かめた（docs/history/2026-11-5.md）。
    """
    nat_theta = course_effects(tallies)
    out = {}
    for sid in range(0, 25):
        t = tallies[sid]
        if not t.calm_n:
            out[sid] = [[0] * 6 for _ in SCORE_BUCKETS]
            continue
        # 0.5 を足す: 弱い風で 1 回も勝っていないコースがあっても 0 にしない（0 だと、弱い風の行で対数が取れない）
        p0 = [(t.calm_win[c] + 0.5) / (t.calm_n + 3.0) for c in range(6)]
        dists = [p0]
        for b in BUCKETS:
            theta = list(nat_theta[b])
            if sid:
                theta[0] += venue_fx[sid][b][0] - nat_fx[b]["c1"]   # その場の 1 コースへの効き方の差
            dists.append(_wind_dist(p0, theta))
        counts = [t.bucket_n.get(None, 0)] + [t.bucket_n.get(b, 0) for b in BUCKETS]
        total = float(sum(counts))
        mean = [sum(counts[i] * dists[i][c] for i in range(len(dists))) / total for c in range(6)]
        out[sid] = [[int(round(SCORE_UNIT * math.log(d[c] / mean[c]))) for c in range(6)] for d in dists]
    return out


def wind_table_js(table, period):
    """アプリに埋め込む表（src/analysis/wind_table.js）の中身。"""
    lines = [
        "// 自動生成: python3 scripts/build_venue_traits.py --emit-wind-table（手で直さない。作り直した後はビルドする）",
        "//",
        "// 風による 1 着率の変化を、採点 (score_boat.js) に足すための表。",
        "//   集計: %s〜%s の %d レース（上流の過去の結果）。作り方と検証は docs/history/2026-11-5.md・docs/BACKTEST.md。"
        % (period["from"], period["to"], period["races"]),
        "//   WIND_SCORE_TABLE[場の番号 (0 = 全国)][風の区分][コース - 1]",
        "//     = %d × ln(その風の時の 1 着率 ÷ その場の平均の 1 着率)" % SCORE_UNIT,
        "//   風の区分は WIND_SCORE_BUCKETS の並び（calm = 風 0〜2m。34 = 3〜4m、5 = 5m 以上）。",
        "//   コースごとの効果は全国共通。1 コースだけ、場ごとの差（全国の値へ縮めたもの）が入っている。",
        "//   月に 1 回作り直すデータ (data/db/venue_traits.json の score) を写したもの。アプリはこのファイルの値だけを使う",
        "//   （予想を、取得の順番や通信に左右させないため。main と Web Worker で同じ値になる）。",
        "//   データとの差が大きくなると scripts/tests/test_wind_score.js が落ちるので、上のコマンドで作り直す。",
        "",
        "'use strict';",
        "",
        "var WIND_SCORE_UNIT = %d;" % SCORE_UNIT,
        "var WIND_SCORE_BUCKETS = [%s];" % ", ".join("'%s'" % b for b in SCORE_BUCKETS),
        "// prettier-ignore",
        "var WIND_SCORE_TABLE = [",
    ]
    for sid in range(0, 25):
        rows = ", ".join("[" + ",".join(str(v) for v in row) + "]" for row in table[sid])
        lines.append("  [%s], // %d %s" % (rows, sid, NAMES.get(sid, "全国")))
    lines += [
        "];",
        "",
        "globalThis.WIND_SCORE_UNIT = WIND_SCORE_UNIT;",
        "globalThis.WIND_SCORE_BUCKETS = WIND_SCORE_BUCKETS;",
        "globalThis.WIND_SCORE_TABLE = WIND_SCORE_TABLE;",
        "",
    ]
    return "\n".join(lines)


def score_problems(doc):
    """採点に足す表 (doc["score"]) が、アプリに埋め込んでよい形か。問題の一覧（空ならよい）。"""
    score = doc.get("score") if isinstance(doc, dict) else None
    if not isinstance(score, dict) or score.get("unit") != SCORE_UNIT or score.get("buckets") != list(SCORE_BUCKETS):
        return ["採点の表 (score) が無いか、単位・風の区分が違う"]
    table = score.get("table")
    if not isinstance(table, dict) or sorted(table) != sorted(str(i) for i in range(25)):
        return ["採点の表 (score.table) に 0〜24 がそろっていない"]
    out = []
    for sid in range(25):
        rows = table[str(sid)]
        ok = isinstance(rows, list) and len(rows) == len(SCORE_BUCKETS) and all(
            isinstance(r, list) and len(r) == 6 and all(
                isinstance(v, int) and not isinstance(v, bool) and abs(v) <= SCORE_LIMIT for v in r)
            for r in rows)
        if not ok:
            out.append(f"採点の表 {sid}: 形か値がおかしい")
        elif not any(v for r in rows for v in r):
            out.append(f"採点の表 {sid}: すべて 0（集計できていない）")
    return out


def emit_wind_table(src, dst, log=print):
    """venue_traits.json (src) の score から、アプリに埋め込む表 (dst) を書く。通信しない。返り値 = 終了コード。"""
    try:
        doc = json.loads(Path(src).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        print(f"NG {src} を読めない: {e}", file=sys.stderr)
        return 1
    period = doc.get("period") if isinstance(doc, dict) else None
    bad = score_problems(doc)
    if not (isinstance(period, dict) and all(k in period for k in ("from", "to", "races"))):
        bad.append("期間 (period) が無い")
    for b in bad:
        print("NG " + b, file=sys.stderr)
    if bad:
        return 1
    table = {int(k): v for k, v in doc["score"]["table"].items()}
    Path(dst).write_text(wind_table_js(table, period), encoding="utf-8")
    log(f"書いた: {dst}（採点に足す表。{period['from']}〜{period['to']}・{period['races']} レース）")
    return 0


# ───────────────────────── 出力 ─────────────────────────

def _pct(k, n):
    return round(100.0 * k / n, 1) if n else None


def _pcts(ks, n):
    return [_pct(k, n) for k in ks]


def _median_yen(xs):
    """払戻の中央値（10 円単位に丸める）。無ければ None。"""
    if not xs:
        return None
    v = sorted(xs)
    n = len(v)
    m = v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2.0
    return int(round(m / 10.0)) * 10


def _lose1(t):
    """1 コースが負けた時（2026-12-04）。割合の分母は、それぞれ数えられたレース（1 コースが負けたレースの中）。

    win = 勝ったコース 2〜6 / c1 = 1 コースの艇が 2 着・3 着 / pat = 多い勝ち方（勝ったコース c × 決まり手 k。
    p = 決まり手の分かるレースの中の割合・s = その時に 2 着が多いコース 2 つ [[コース, 割合]…]。まくりの時は、1 コースの
    艇とすぐ外の艇が並ぶ場が多い）/ tri = 多い 3 連単（コースの並び）/ pay = 3 連単の配当の中央値（1 コースが勝った時・
    負けた時。円）
    """
    if not t.l_n:
        return None
    pats = []
    for (c, k), (n, sec, sec_n) in sorted(t.l_pat.items(), key=lambda kv: (-kv[1][0], kv[0])):
        if len(pats) >= LOSE_PATS or n < LOSE_PAT_MIN_N:
            break
        order = sorted((i for i in range(6) if sec[i] > 0), key=lambda i: (-sec[i], i))[:2]
        pats.append({"c": c, "k": k, "n": n, "p": _pct(n, t.l_k),
                     "s": [[i + 1, _pct(sec[i], sec_n)] for i in order]})
    tris = sorted(t.l_tri.items(), key=lambda kv: (-kv[1], kv[0]))[:LOSE_TRIS]
    return {
        "n": t.l_n,
        "win": [_pct(t.l_win[c - 1], t.l_n) for c in range(2, 7)],
        "c1": [_pct(t.l_c1[0], t.l_n), _pct(t.l_c1[1], t.l_n)],
        "pat": pats,
        "tri": [["%d-%d-%d" % key, _pct(cnt, t.l_tri_n)] for key, cnt in tris],
        "pay": [_median_yen(t.pay[0]), _median_yen(t.pay[1])],
    }


def _base(t):
    dir_known = sum(t.dir3)
    return {
        "n": t.n,
        "win": _pcts(t.win, t.n),
        "top2": _pcts(t.top2, t.n),
        "top3": _pcts(t.top3, t.n),
        "kimarite": _pcts(t.kim, t.kim_n),            # 逃げ / 差し / まくり / まくり差し / 抜き / 恵まれ
        "man": _pct(t.man, t.man_n),
        "wakunari": _pct(t.waku, t.n),
        "season": [_pct(t.sea_c1[i], t.sea_n[i]) for i in range(4)],   # 春 / 夏 / 秋 / 冬 の 1 コース 1 着率
        "wind": {
            "share3": _pct(t.w3, t.wind_n),
            "share5": _pct(t.w5, t.wind_n),
            "dirs": _pcts(t.dir3, dir_known) if dir_known else [None] * 4,   # 3m 以上の時の向き（追い / 向かい / 右横 / 左横）
            "season3": [_pct(t.sea_w3[i], t.sea_n[i]) for i in range(4)],  # 季節ごとの「3m 以上」の割合
            "calm_n": t.calm_n,                              # 弱い風（0〜2m）のレース数と、その時の 1 コース 1 着率
            "calm_c1": _pct(t.calm_win[0], t.calm_n),
        },
        "lose1": _lose1(t),                                  # 1 コースが負けた時（2026-12-04）
    }


def build(races, period, generated_at):
    """読み取ったレース → venue_traits.json の中身。"""
    tallies = tally(races)
    nat_fx, venue_fx = wind_model(tallies)
    nat_t = tallies[0]

    national = _base(nat_t)
    # 全国の風の表: 基準（弱い風）の率に係数を足し、4 つのまとまりの合計が 100% になるように直してから差を取る
    calm = [nat_t.calm_win[0], nat_t.calm_win[1], nat_t.calm_win[2], sum(nat_t.calm_win[3:])]
    p0 = [c / nat_t.calm_n for c in calm] if nat_t.calm_n else [0.25] * 4
    eff = {}
    for b in BUCKETS:
        p1 = [_sigmoid(_logit(p0[i]) + nat_fx[b][g]) for i, g in enumerate(GROUPS)]
        s = sum(p1)
        eff[b] = {"n": nat_t.bucket_n.get(b, 0), "c": [round(100.0 * (p1[i] / s - p0[i]), 1) for i in range(4)]}
    national["wind"]["eff"] = eff

    order = sorted(range(1, 25), key=lambda s: -(tallies[s].win[0] / tallies[s].n if tallies[s].n else 0))
    venues = {}
    for sid in range(1, 25):
        t = tallies[sid]
        v = _base(t)
        v["name"] = NAMES[sid]
        v["rank"] = order.index(sid) + 1                 # 1 コース 1 着率の順位（1 = いちばん高い）
        v["water"] = WATER[sid][0]
        v["tide"] = WATER[sid][1]
        p0v = t.calm_win[0] / t.calm_n if t.calm_n else None
        veff = {}
        for b in BUCKETS:
            th, n = venue_fx[sid][b]
            if n >= MIN_SHOW_N and p0v is not None:
                veff[b] = {"n": n, "c1": round(shift_pp(p0v, th), 1)}
        v["wind"]["eff"] = veff
        venues[str(sid)] = v
    table = score_table(tallies, nat_fx, venue_fx)
    return {
        "version": VERSION,
        "generated_at": generated_at,
        "source": "boatraceopenapi results v2",
        "period": period,
        "national": national,
        "venues": venues,
        # 採点に足す表（アプリには src/analysis/wind_table.js として固定で埋め込む。ここは最新の集計での値）
        "score": {"unit": SCORE_UNIT, "buckets": list(SCORE_BUCKETS), "table": {str(sid): table[sid] for sid in range(0, 25)}},
    }


def problems(doc, prev=None):
    """書いてよい中身か。問題の一覧（空なら書いてよい）。"""
    out = []
    venues = doc.get("venues") or {}
    if sorted(venues, key=int) != [str(i) for i in range(1, 25)]:
        out.append("24 場そろっていない")
    for sid, v in venues.items():
        if (v.get("n") or 0) < MIN_VENUE_RACES:
            out.append(f"{sid}: レースが少なすぎる ({v.get('n')})")
        win = v.get("win") or []
        if len(win) != 6 or any(not isinstance(x, (int, float)) for x in win) or abs(sum(win) - 100.0) > 0.6:
            out.append(f"{sid}: コース別 1 着率の合計が 100% でない ({win})")
        # 1 コースが負けた時（2026-12-04 に足した欄。前の版のファイルには無いので、ある時だけ確かめる）
        if "lose1" in v:
            lw = (v.get("lose1") or {}).get("win") or []
            if len(lw) != 5 or any(not isinstance(x, (int, float)) for x in lw) or abs(sum(lw) - 100.0) > 0.6:
                out.append(f"{sid}: 1 コースが負けた時の、勝ったコースの割合の合計が 100% でない ({lw})")
    out += score_problems(doc)
    races = (doc.get("period") or {}).get("races") or 0
    if prev:
        before = (prev.get("period") or {}).get("races") or 0
        if before and races < before * SHRINK_RATIO:
            out.append(f"前回より大きく減った（{before} → {races} レース）。取得の失敗が疑わしいので上書きしない")
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--end", help="集計の最後の日 YYYYMMDD（既定 = 昨日 JST）")
    ap.add_argument("--days", type=int, default=1095, help="さかのぼる日数（既定 1095 = 3 年）")
    ap.add_argument("--cache", help="取った分の控えを置くフォルダ（既定 = build/.venue_history）")
    ap.add_argument("--out", default=str(OUT_PATH))
    ap.add_argument("--no-fetch", action="store_true", help="取りに行かず、控えにある分だけで作る")
    ap.add_argument("--force", action="store_true", help="前回より減っていても書く")
    ap.add_argument("--emit-wind-table", action="store_true",
                    help="集計はしない。--out の score から、アプリに埋め込む表 (--wind-table) を書く（通信しない）")
    ap.add_argument("--wind-table", default=str(WIND_TABLE_PATH))
    args = ap.parse_args(argv)
    if args.emit_wind_table:
        return emit_wind_table(args.out, args.wind_table)

    jst = timezone(timedelta(hours=9))
    end = (datetime.strptime(args.end, "%Y%m%d").date() if args.end else datetime.now(jst).date() - timedelta(days=1))
    if args.days < 30:
        print("NG --days は 30 以上", file=sys.stderr)
        return 2
    ymds = day_range(end, args.days)
    cache = Path(args.cache) if args.cache else ROOT / "build" / ".venue_history"

    fetched = {"ok": 0, "missing": 0, "errors": []}
    if not args.no_fetch:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import http_utils  # noqa: PLC0415 — 取りに行く時だけ要る

        def fetch(url):
            return http_utils.fetch_once(url, timeout=30)

        fetched = fetch_history(cache, ymds, fetch)
        print(f"取得: {fetched['ok']} 日 / 上流に無い {fetched['missing']} 日 / 失敗 {len(fetched['errors'])} 日")
    done_path = cache / "done.txt"
    done = set(done_path.read_text(encoding="utf-8").split()) if done_path.exists() else set()
    have = sum(1 for y in ymds if y in done)
    if have < len(ymds) * MIN_DAYS_RATIO:
        print(f"NG 取れた日が足りない（{have} / {len(ymds)} 日）。書かずに終える", file=sys.stderr)
        return 1

    start_s = f"{ymds[0][:4]}-{ymds[0][4:6]}-{ymds[0][6:]}"
    end_s = f"{ymds[-1][:4]}-{ymds[-1][4:6]}-{ymds[-1][6:]}"
    raw = load_history(cache, start_s, end_s)
    races = [x for x in (read_race(r) for r in raw) if x is not None]
    if not races:
        print("NG レースが 1 件も無い", file=sys.stderr)
        return 1
    period = {"from": min(x["d"] for x in races), "to": max(x["d"] for x in races),
              "days": len({x["d"] for x in races}), "races": len(races), "rows": len(raw)}
    doc = build(races, period, datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))

    out = Path(args.out)
    prev = None
    if out.exists():
        try:
            prev = json.loads(out.read_text(encoding="utf-8"))
        except ValueError:
            prev = None
    bad = problems(doc, None if args.force else prev)
    for p in bad:
        print("NG " + p, file=sys.stderr)
    if bad:
        return 1
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    tmp.replace(out)
    nat = doc["national"]
    print(f"書いた: {out}（{period['from']}〜{period['to']}・{period['races']} レース・全国 1 コース 1 着率 {nat['win'][0]}%）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
