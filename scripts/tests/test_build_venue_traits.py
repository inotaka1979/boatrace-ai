"""場の特徴 (scripts/build_venue_traits.py → data/db/venue_traits.json、2026-11-29) の回帰テスト

利用者の依頼「各場の特徴の詳細を調べれますか？インが強いとかどんな風が吹くとアウトが強くなるとか」。
上流 (openapi) の過去 3 年の結果から、場ごとのコース別成績・決まり手・風の影響を集計する。

  - 風向の番号 → 追い風 / 向かい風 / 右横風 / 左横風（公式ページのコース図の上の矢印）と、強さの区分
  - 上流の 1 日分の応答（実物）→ 集計に使う欄 / 成立していないレース（欠場・中止）は数えない
  - 集計（コース別・決まり手・万舟・枠なり・季節・風）
  - 1 コースが負けた時（2026-12-04。勝つコース・1 コースの艇の 2・3 着・多い勝ち方とその時の 2 着・多い 3 連単・配当の中央値）
  - ロジスティック回帰（純 Python）が、作ったデータの係数を戻せる
  - 場ごとの係数を全国の値へ縮める（レースの少ない風ほど全国の値に近い）
  - 取得: 1 件ずつ・続きから・上流に無い日 (404) と失敗を区別する
  - 書かない条件: 取れた日が足りない / 24 場そろわない / 前回より大きく減った
  - リポジトリの data/db/venue_traits.json（アプリが読む実物）の形

    python3 -m unittest scripts.tests.test_build_venue_traits -v
"""

from __future__ import annotations

import io
import json
import math
import os
import random
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import date
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import build_venue_traits as G  # noqa: E402

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
with open(HERE / "fixtures" / "results_upstream_day.json", encoding="utf-8") as _f:
    UPSTREAM_TEXT = _f.read()
UPSTREAM = json.loads(UPSTREAM_TEXT)["results"]


def row(sid=1, rno=1, d="2026-05-10", w=1, wd=17, win=1, courses=(1, 2, 3, 4, 5, 6), k=1, p3=1200, wv=1):
    """控えの 1 行（b = [枠, 進入, ST, 着順]）。win = 1 着のコース。ほかの着順は進入の順に 2〜6。"""
    boats = []
    nxt = 2
    for lane, c in enumerate(courses, start=1):
        if c == win:
            pl = 1
        else:
            pl = nxt
            nxt += 1
        boats.append([lane, c, 0.15, pl])
    return {"d": d, "s": sid, "r": rno, "w": w, "wd": wd, "wv": wv, "k": k, "b": boats, "p3": p3}


def finish(order, sid=1, rno=1, d="2026-05-10", k=2, p3=3000, w=1, wd=17, lanes=None):
    """着順を決めた控えの 1 行。order = 1 着から 6 着までのコース（None は着順なし = F・失格）。lanes = コースごとの枠。"""
    lanes = lanes or {c: c for c in range(1, 7)}
    pl = {}
    for i, c in enumerate(order):
        if c is not None:
            pl[c] = i + 1
    rest = [c for c in range(1, 7) if c not in pl]
    boats = [[lanes[c], c, 0.15, pl.get(c)] for c in sorted(pl)] + [[lanes[c], c, 0.15, None] for c in rest]
    return {"d": d, "s": sid, "r": rno, "w": w, "wd": wd, "wv": 1, "k": k, "b": boats, "p3": p3}


def synth(seed=7, per_venue=4200, fx=None, venue_fx=None):
    """24 場分のレース。1 コースの勝ちやすさ = 場の基準 + レース番号 + 季節 + 風（fx: {区分: logit}）。

    venue_fx: {sid: {区分: logit}} で、その場だけ風の効き方を変える。
    """
    rng = random.Random(seed)
    fx = fx or {}
    venue_fx = venue_fx or {}
    winds = [(1, 17), (2, 5), (3, 5), (4, 13), (6, 13), (5, 5), (3, 1), (4, 9), (7, 13), (5, 16), (6, 9)]
    weights = [30, 20, 8, 8, 5, 5, 4, 4, 3, 3, 3]
    rows = []
    for sid in range(1, 25):
        base = _logit(0.45 + 0.008 * sid)
        for i in range(per_venue):
            rno = i % 12 + 1
            month = (i // 12) % 12 + 1
            d = "2026-%02d-%02d" % (month, i % 27 + 1)
            w, wd = rng.choices(winds, weights)[0]
            b = G.wind_bucket(w, wd)
            eta = base + (rno - 6.5) * 0.05 + (0.1 if month in (12, 1, 2) else 0.0)
            if b in G.BUCKETS:
                eta += venue_fx.get(sid, {}).get(b, fx.get(b, 0.0))
            p1 = 1 / (1 + math.exp(-eta))
            u = rng.random()
            if u < p1:
                win = 1
            else:
                win = rng.choices([2, 3, 4, 5, 6], [30, 28, 24, 13, 5])[0]
            rows.append(row(sid=sid, rno=rno, d=d, w=w, wd=wd, win=win, k=1 if win == 1 else 3,
                            p3=rng.choice([900, 2400, 5600, 12000])))
    return rows


def _logit(p):
    return math.log(p / (1 - p))


class WindBucketTest(unittest.TestCase):
    def test_direction_numbers_follow_the_official_course_diagram(self):
        # 追い風 3〜7・向かい風 11〜15・右横風 16,1,2・左横風 8〜10・17 = 無風
        got = {n: G.wind_dir(n) for n in range(0, 19)}
        self.assertEqual([n for n, d in got.items() if d == "tail"], [3, 4, 5, 6, 7])
        self.assertEqual([n for n, d in got.items() if d == "head"], [11, 12, 13, 14, 15])
        self.assertEqual([n for n, d in got.items() if d == "right"], [1, 2, 16])
        self.assertEqual([n for n, d in got.items() if d == "left"], [8, 9, 10])
        self.assertEqual([n for n, d in got.items() if d is None], [0, 17, 18])

    def test_direction_matches_the_app_constants(self):
        # アプリの判定（assets/app.js の HEAD_WIND_DIRS / TAIL_WIND_DIRS）と同じ範囲であること
        src = (ROOT / "assets" / "app.js").read_text(encoding="utf-8")
        self.assertIn("var HEAD_WIND_DIRS = [11,12,13,14,15];", src)
        self.assertIn("var TAIL_WIND_DIRS = [3,4,5,6,7];", src)

    def test_non_numbers_are_not_directions(self):
        for bad in (None, "5", 5.0, True, [5]):
            self.assertIsNone(G.wind_dir(bad), bad)

    def test_speed_thresholds(self):
        self.assertIsNone(G.wind_bucket(0, 5))
        self.assertIsNone(G.wind_bucket(2, 5))          # 0〜2m は基準
        self.assertEqual(G.wind_bucket(3, 5), "tail34")
        self.assertEqual(G.wind_bucket(4, 5), "tail34")
        self.assertEqual(G.wind_bucket(5, 5), "tail5")
        self.assertEqual(G.wind_bucket(12, 13), "head5")
        self.assertEqual(G.wind_bucket(3, 16), "right34")
        self.assertEqual(G.wind_bucket(6, 9), "left5")

    def test_weak_wind_is_the_reference_whatever_the_direction(self):
        for wd in (1, 5, 9, 13, 17, None):
            self.assertIsNone(G.wind_bucket(1, wd), wd)

    def test_unknown_direction_or_speed_goes_to_other(self):
        self.assertEqual(G.wind_bucket(4, 17), G.OTHER)    # 3m 以上なのに「無風」の番号
        self.assertEqual(G.wind_bucket(4, None), G.OTHER)
        self.assertEqual(G.wind_bucket(None, 5), G.OTHER)  # 風速の記録なしは、基準にも入れない
        self.assertEqual(G.wind_bucket("3", 5), G.OTHER)
        self.assertEqual(G.wind_bucket(float("nan"), 5), G.OTHER)
        self.assertEqual(G.wind_bucket(-1, 5), G.OTHER)

    def test_same_table_as_the_app(self):
        # アプリの windBucketKey（scripts/tests/test_wind_score.js）と同じ対応表。集計の列 = [2]（'calm' = 基準 = None）
        cases = json.loads((HERE / "fixtures" / "wind_buckets.json").read_text(encoding="utf-8"))["cases"]
        self.assertEqual(len(cases), 200)
        for w, wd, want, _app in cases:
            got = G.wind_bucket(w, wd)
            self.assertEqual("calm" if got is None else got, want, (w, wd))
        self.assertEqual({c[2] for c in cases}, set(G.SCORE_BUCKETS) | {G.OTHER})

    def test_buckets_cover_every_direction_and_speed(self):
        self.assertEqual(len(G.BUCKETS), 8)
        seen = {G.wind_bucket(w, wd) for w in range(0, 12) for wd in range(1, 18)}
        self.assertEqual(seen - {None, G.OTHER}, set(G.BUCKETS))

    def test_seasons(self):
        got = [G.season_idx("2026-%02d-15" % m) for m in range(1, 13)]
        self.assertEqual(got, [3, 3, 0, 0, 0, 1, 1, 1, 2, 2, 2, 3])


class UpstreamRowsTest(unittest.TestCase):
    """上流の応答（実物）。scripts/tests/fixtures/results_upstream_day.json"""

    def setUp(self):
        self.rows = G.parse_day(UPSTREAM_TEXT)
        self.by = {(r["s"], r["r"]): r for r in self.rows}

    def test_parse_day_keeps_only_what_the_tally_needs(self):
        self.assertEqual(len(self.rows), 5)
        r = self.by[(1, 1)]
        self.assertEqual(set(r), {"d", "s", "r", "w", "wd", "wv", "k", "b", "p3"})
        self.assertEqual(r["d"], "2026-11-28")
        self.assertEqual(r["b"][3], [4, 6, 0.36, 5])     # 4 号艇が 6 コース・ST 0.36・5 着
        self.assertEqual(r["p3"], 3960)
        self.assertEqual((r["w"], r["wd"], r["k"]), (2, 10, 2))

    def test_entry_order_other_than_lanes(self):
        x = G.read_race(self.by[(1, 1)])
        self.assertEqual(x["win"], 2)
        self.assertFalse(x["waku"])                       # 進入 1-2-3-6-4-5
        self.assertEqual(x["place"], {1: 6, 2: 1, 3: 2, 6: 5, 4: 3, 5: 4})
        self.assertIsNone(x["bucket"])                    # 風 2m = 基準
        self.assertEqual(x["se"], 2)                      # 11 月 = 秋

    def test_calm_lane_order_race(self):
        x = G.read_race(self.by[(1, 4)])
        self.assertEqual((x["win"], x["waku"], x["k"], x["p3"]), (1, True, 1, 10620))

    def test_head_wind_5m(self):
        x = G.read_race(self.by[(7, 6)])
        self.assertEqual((x["bucket"], x["wdir"], x["w"]), ("head5", "head", 5))

    def test_a_race_with_an_absent_boat_is_not_counted(self):
        # 江戸川 8R: 6 号艇が欠場（進入なし）。5 艇のレースは、コース別の集計に入れない
        self.assertIsNone(self.by[(3, 8)]["b"][5][1])
        self.assertIsNone(G.read_race(self.by[(3, 8)]))

    def test_a_cancelled_race_is_not_counted(self):
        # 丸亀 1R: 中止（進入も着順も無い行だけが配られる）
        self.assertTrue(all(b[1] is None and b[3] is None for b in self.by[(15, 1)]["b"]))
        self.assertIsNone(G.read_race(self.by[(15, 1)]))

    def test_parse_day_rejects_other_shapes(self):
        for bad in ("[]", '{"results": {}}', '{"programs": []}', "null"):
            with self.assertRaises(ValueError, msg=bad):
                G.parse_day(bad)
        with self.assertRaises(ValueError):
            G.parse_day("<html>404</html>")

    def test_parse_day_skips_rows_that_are_not_objects(self):
        self.assertEqual(G.parse_day('{"results": [1, null, "x"]}'), [])


class ReadRaceTest(unittest.TestCase):
    def test_valid_race(self):
        x = G.read_race(row(win=3, w=4, wd=13))
        self.assertEqual((x["win"], x["bucket"], x["waku"]), (3, "head34", True))

    def test_rejects(self):
        cases = {
            "場の番号": dict(row(), s=25),
            "場が文字列": dict(row(), s="1"),
            "レース番号": dict(row(), r=13),
            "日付の形": dict(row(), d="20260510"),
            "日付なし": dict(row(), d=None),
            "5 艇": dict(row(), b=row()["b"][:5]),
            "進入が重なる": dict(row(), b=[[1, 1, 0.1, 1], [2, 1, 0.1, 2], [3, 3, 0.1, 3], [4, 4, 0.1, 4], [5, 5, 0.1, 5], [6, 6, 0.1, 6]]),
            "進入が 7": dict(row(), b=[[1, 1, 0.1, 1], [2, 2, 0.1, 2], [3, 3, 0.1, 3], [4, 4, 0.1, 4], [5, 5, 0.1, 5], [6, 7, 0.1, 6]]),
            "進入が重なる（1 着でない艇）": dict(row(), b=[[1, 1, 0.1, 1], [2, 2, 0.1, 2], [3, 3, 0.1, 3], [4, 4, 0.1, 4], [5, 5, 0.1, 5], [6, 5, 0.1, 6]]),
            "1 着が 2 艇（同着）": dict(row(), b=[[1, 1, 0.1, 1], [2, 2, 0.1, 1], [3, 3, 0.1, 3], [4, 4, 0.1, 4], [5, 5, 0.1, 5], [6, 6, 0.1, 6]]),
            "1 着なし（不成立）": dict(row(), b=[[i, i, 0.1, None] for i in range(1, 7)]),
            "行の形": dict(row(), b=[[1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6]]),
            "boats が無い": dict(row(), b=None),
        }
        for name, x in cases.items():
            self.assertIsNone(G.read_race(x), name)

    def test_non_finishers_keep_the_race(self):
        # F・失格の艇は着順が無い（または 6 より大きい番号）。1 着が 1 艇に決まっていれば成立
        x = row(win=2)
        x["b"][0][3] = None
        x["b"][5][3] = 14
        got = G.read_race(x)
        self.assertEqual(got["win"], 2)
        self.assertIsNone(got["place"][1])
        self.assertIsNone(got["place"][6])

    def test_second_and_third_by_course(self):
        x = G.read_race(finish([3, 1, 5, 2, 4, 6]))
        self.assertEqual((x["win"], x["sec"], x["thi"]), (3, 1, 5))
        # 進入が枠と違っても、コースで読む（2 号艇が 1 コース = 4-1-… の 1 は「1 コース」）
        lanes = {1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6}
        y = G.read_race(finish([4, 1, 2, 3, 5, 6], lanes=lanes))
        self.assertEqual((y["win"], y["sec"], y["thi"], y["waku"]), (4, 1, 2, False))

    def test_tied_or_missing_second_and_third_are_none(self):
        tie = finish([2, 1, 3, 4, 5, 6])
        tie["b"][2][3] = 2                                  # 3 コースも 2 着（2 着が 2 艇 = 同着）
        x = G.read_race(tie)
        self.assertEqual((x["win"], x["sec"]), (2, None))
        self.assertIsNone(x["thi"])                         # 3 着の艇がいない
        y = G.read_race(finish([2, 1, None, None, None, None]))
        self.assertEqual((y["win"], y["sec"], y["thi"]), (2, 1, None))

    def test_payout_and_technique_are_optional(self):
        got = G.read_race(dict(row(), p3=None, k=None))
        self.assertIsNone(got["p3"])
        self.assertIsNone(got["k"])
        self.assertIsNone(G.read_race(dict(row(), p3=0))["p3"])
        self.assertIsNone(G.read_race(dict(row(), k=7))["k"])


class TallyTest(unittest.TestCase):
    def setUp(self):
        rows = [
            row(sid=1, rno=1, d="2026-04-01", w=1, wd=17, win=1, k=1, p3=900),
            row(sid=1, rno=2, d="2026-04-01", w=2, wd=5, win=1, k=1, p3=12000),
            row(sid=1, rno=3, d="2026-07-01", w=4, wd=13, win=4, k=3, p3=25000),
            row(sid=1, rno=4, d="2026-12-01", w=6, wd=5, win=2, k=2, p3=3000, courses=(2, 1, 3, 4, 5, 6)),
            row(sid=2, rno=1, d="2026-10-01", w=3, wd=17, win=6, k=None, p3=None),
        ]
        self.t = G.tally([G.read_race(r) for r in rows])

    def test_national_and_venue(self):
        self.assertEqual((self.t[0].n, self.t[1].n, self.t[2].n, self.t[3].n), (5, 4, 1, 0))

    def test_course_wins_and_top3(self):
        v = self.t[1]
        self.assertEqual(v.win, [2, 1, 0, 1, 0, 0])
        # 3 連対: 各レースで 3 艇ずつ
        self.assertEqual(sum(v.top3), 12)
        self.assertEqual(sum(v.top2), 8)
        self.assertEqual(v.top2[0], 4)                     # 1 コース: 1 着 2 回 + 2 着 2 回（3R・4R）

    def test_top2_uses_course_not_lane(self):
        # 4R は 2 号艇が 1 コース（進入 2-1-3-…）。勝ったのは 2 コース = 1 号艇
        v = self.t[1]
        self.assertEqual(v.waku, 3)
        self.assertEqual(v.cells[(4, 3, "tail5")], [1, 0, 1, 0, 0, 0, 0])

    def test_kimarite_payout(self):
        v = self.t[1]
        self.assertEqual((v.kim, v.kim_n), ([2, 1, 1, 0, 0, 0], 4))
        self.assertEqual((v.man, v.man_n), (2, 4))
        self.assertEqual((self.t[2].kim_n, self.t[2].man_n), (0, 0))   # 決まり手・払戻の無い行は分母に入れない

    def test_wind(self):
        v = self.t[1]
        self.assertEqual((v.wind_n, v.w3, v.w5), (4, 2, 1))
        self.assertEqual(v.dir3, [1, 1, 0, 0])
        self.assertEqual((v.calm_n, v.calm_win[0]), (2, 2))
        self.assertEqual(v.bucket_n, {None: 2, "head34": 1, "tail5": 1})
        self.assertEqual(self.t[2].bucket_n, {G.OTHER: 1})          # 3m で向きが「無風」
        self.assertEqual(self.t[2].dir3, [0, 0, 0, 0])
        self.assertEqual(self.t[2].calm_n, 0)

    def test_seasons(self):
        v = self.t[1]
        self.assertEqual(v.sea_n, [2, 1, 0, 1])
        self.assertEqual(v.sea_c1, [2, 0, 0, 0])
        self.assertEqual(v.sea_w3, [0, 1, 0, 1])

    def test_manshu_starts_at_exactly_10000_yen(self):
        t = G.tally([G.read_race(row(p3=p)) for p in (9990, 10000, 10010)])
        self.assertEqual((t[1].man, t[1].man_n), (2, 3))

    def test_wind_share_thresholds(self):
        t = G.tally([G.read_race(row(w=w, wd=5)) for w in (0, 2, 3, 4, 5, 9)])
        self.assertEqual((t[1].wind_n, t[1].w3, t[1].w5, t[1].calm_n), (6, 4, 2, 2))

    def test_percentages_use_their_own_denominators(self):
        # 決まり手・払戻の無い行（場 2 の 1 レース）は、決まり手と万舟率の分母に入れない
        b = G._base(self.t[0])
        self.assertEqual(b["n"], 5)
        self.assertEqual(b["win"], [40.0, 20.0, 0.0, 20.0, 0.0, 20.0])
        self.assertEqual(b["kimarite"], [50.0, 25.0, 25.0, 0.0, 0.0, 0.0])
        self.assertEqual(b["man"], 50.0)
        self.assertEqual(b["wakunari"], 80.0)
        self.assertEqual(b["season"], [100.0, 0.0, 0.0, 0.0])          # 秋は 6 コースが勝った 1 レースだけ
        w = b["wind"]
        self.assertEqual((w["share3"], w["share5"]), (60.0, 20.0))    # 風 3m 以上 = 5 レース中 3（4m・6m・3m）
        self.assertEqual(w["dirs"], [50.0, 50.0, 0.0, 0.0])           # 向きの分かる 2 レース（向かい風・追い風）
        self.assertEqual(w["season3"], [0.0, 100.0, 100.0, 100.0])
        self.assertEqual((w["calm_n"], w["calm_c1"]), (2, 100.0))

    def test_empty_venue_has_no_numbers(self):
        b = G._base(self.t[3])
        self.assertEqual(b["win"], [None] * 6)
        self.assertEqual(b["wind"]["dirs"], [None] * 4)
        self.assertIsNone(b["man"])


class Lose1Test(unittest.TestCase):
    """1 コースが負けた時（2026-12-04）。朝の調べ（docs/history/2026-12-2.md）を場ごとに数える。"""

    def setUp(self):
        self.rows = [
            finish([1, 2, 3, 4, 5, 6], k=1, p3=1000),                 # 1 コースの逃げ（負けた時の数には入らない）
            finish([1, 3, 2, 4, 5, 6], k=1, p3=1400),
            finish([2, 1, 3, 4, 5, 6], k=2, p3=3000),                 # 2 コースの差し → 1 コースが 2 着
            finish([2, 1, 4, 3, 5, 6], k=2, p3=5000),
            finish([2, 3, 1, 4, 5, 6], k=2, p3=6000),                 # 1 コースが 3 着
            finish([3, 4, 5, 1, 2, 6], k=3, p3=20000),                # 3 コースのまくり → すぐ外の 4 コースが 2 着
            finish([4, 5, 1, 2, 3, 6], k=None, p3=None),              # 決まり手・払戻なし
            finish([2, 1, 3, None, None, None], k=2, p3=2500, sid=2),  # 場 2（全国には入る）
        ]
        self.t = G.tally([G.read_race(r) for r in self.rows])

    def test_counts(self):
        v = self.t[1]
        self.assertEqual(v.l_n, 5)
        self.assertEqual(v.l_win, [0, 3, 1, 1, 0, 0])
        self.assertEqual(v.l_c1, [2, 2])                            # 2 着: 3〜4 行目 / 3 着: 5 行目・7 行目
        self.assertEqual(v.l_k, 4)                                  # 決まり手の無い 1 レースは、勝ち方に入れない
        self.assertEqual(v.l_pat[(2, 2)], [3, [2, 0, 1, 0, 0, 0], 3])
        self.assertEqual(v.l_pat[(3, 3)], [1, [0, 0, 0, 1, 0, 0], 1])
        self.assertEqual((v.l_tri_n, v.l_tri[(2, 1, 3)], v.l_tri[(2, 1, 4)]), (5, 1, 1))
        self.assertEqual(v.pay, ([1000, 1400], [3000, 5000, 6000, 20000]))
        self.assertEqual(self.t[0].l_n, 6)                          # 全国 = 場 1 + 場 2
        self.assertEqual(self.t[2].l_win, [0, 1, 0, 0, 0, 0])

    def test_output(self):
        old = G.LOSE_PAT_MIN_N
        G.LOSE_PAT_MIN_N = 1
        try:
            L = G._lose1(self.t[1])
        finally:
            G.LOSE_PAT_MIN_N = old
        self.assertEqual(L["n"], 5)
        self.assertEqual(L["win"], [60.0, 20.0, 20.0, 0.0, 0.0])    # 2〜6 コース
        self.assertEqual(L["c1"], [40.0, 40.0])
        # 多い順（同じ数なら、コース・決まり手の小さい方から）。p は決まり手の分かる 4 レースの中の割合
        self.assertEqual(L["pat"], [
            {"c": 2, "k": 2, "n": 3, "p": 75.0, "s": [[1, 66.7], [3, 33.3]]},
            {"c": 3, "k": 3, "n": 1, "p": 25.0, "s": [[4, 100.0]]},
        ])
        self.assertEqual(L["tri"][0], ["2-1-3", 20.0])
        self.assertEqual([t[0] for t in L["tri"]], ["2-1-3", "2-1-4", "2-3-1"])   # 同じ数は、コースの並びの順
        self.assertEqual(L["pay"], [1200, 5500])                    # 中央値（偶数個は真ん中 2 つの平均）

    def test_rare_patterns_are_not_shown_and_the_list_is_short(self):
        L = G._lose1(self.t[1])
        self.assertEqual(L["pat"], [])                              # 3 年で 100 レースに満たない勝ち方は出さない
        many = [finish([c, 1, (c % 6) + 1 if (c % 6) + 1 != 1 else 3, 4, 5, 6][:2] + [x for x in (3, 4, 5, 6, 2) if x not in (c, 1)][:4], k=k)
                for c in (2, 3, 4, 5, 6) for k in (2, 3) for _ in range(G.LOSE_PAT_MIN_N)]
        t = G.tally([G.read_race(r) for r in many])
        pats = G._lose1(t[1])["pat"]
        self.assertEqual(len(pats), G.LOSE_PATS)
        self.assertEqual([(p["c"], p["k"]) for p in pats], [(2, 2), (2, 3), (3, 2), (3, 3)])
        for p in pats:
            self.assertEqual(p["n"], G.LOSE_PAT_MIN_N)
            self.assertEqual(p["s"], [[1, 100.0]])

    def test_tri_is_by_course_not_lane(self):
        lanes = {1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6}                 # 2 号艇が 1 コース
        t = G.tally([G.read_race(finish([2, 1, 3, 4, 5, 6], lanes=lanes))])
        self.assertEqual(G._lose1(t[1])["tri"], [["2-1-3", 100.0]])

    def test_unknown_second_or_third_are_left_out(self):
        tie = finish([2, 1, 3, 4, 5, 6])
        tie["b"][2][3] = 2                                          # 3 コースも 2 着（同着）→ 2 着・3 着は分からない
        rows = [finish([2, 1, 3, 4, 5, 6]), tie, finish([2, 3, None, None, None, None])]  # 3 行目は 3 着なし
        v = G.tally([G.read_race(r) for r in rows])[1]
        # 勝ち方（2 コースの差し）は 3 レース。その時の 2 着の割合の分母は、2 着が 1 艇に決まった 2 レース
        self.assertEqual(v.l_pat[(2, 2)], [3, [1, 0, 1, 0, 0, 0], 2])
        # 3 連単は、1〜3 着が 1 艇ずつ決まった 1 レースだけ
        self.assertEqual((v.l_tri_n, v.l_tri), (1, {(2, 1, 3): 1}))
        old = G.LOSE_PAT_MIN_N
        G.LOSE_PAT_MIN_N = 1
        try:
            L = G._lose1(v)
        finally:
            G.LOSE_PAT_MIN_N = old
        self.assertEqual(L["pat"][0]["s"], [[1, 50.0], [3, 50.0]])  # 3 レースで割らない
        self.assertEqual(L["tri"], [["2-1-3", 100.0]])              # 負けた 3 レースで割らない

    def test_tri_most_common_first(self):
        rows = [finish([2, 1, 3, 4, 5, 6])] + [finish([3, 1, 4, 2, 5, 6])] * 2
        L = G._lose1(G.tally([G.read_race(r) for r in rows])[1])
        self.assertEqual(L["tri"], [["3-1-4", 66.7], ["2-1-3", 33.3]])  # 多い順（並びの順ではない）

    def test_no_losses(self):
        t = G.tally([G.read_race(finish([1, 2, 3, 4, 5, 6]))])
        self.assertIsNone(G._lose1(t[1]))
        self.assertIsNone(G._lose1(t[3]))                           # レースの無い場
        self.assertIsNone(G._base(t[3])["lose1"])

    def test_median_yen(self):
        self.assertIsNone(G._median_yen([]))
        self.assertEqual(G._median_yen([1230]), 1230)
        self.assertEqual(G._median_yen([1000, 1235]), 1120)         # 1,117.5 → 10 円単位
        self.assertEqual(G._median_yen([9000, 100, 2000]), 2000)    # 並べ替えてから


class LogitTest(unittest.TestCase):
    def test_solve(self):
        x = G.solve([[2.0, 1.0], [1.0, 3.0]], [5.0, 10.0])
        self.assertAlmostEqual(x[0], 1.0)
        self.assertAlmostEqual(x[1], 3.0)

    def test_solve_needs_pivoting(self):
        x = G.solve([[0.0, 1.0], [1.0, 0.0]], [2.0, 3.0])
        self.assertEqual([round(v, 9) for v in x], [3.0, 2.0])

    def test_solve_singular(self):
        with self.assertRaises(ValueError):
            G.solve([[1.0, 2.0], [2.0, 4.0]], [1.0, 2.0])

    def test_recovers_known_coefficients(self):
        # 2 つの基準 (-0.2, 0.4) と、風の効果 -0.5。期待値どおりの数で作る
        truth = [-0.2, 0.4, -0.5]
        rows = []
        for cols in [(0,), (1,), (0, 2), (1, 2)]:
            n = 200000
            p = 1 / (1 + math.exp(-sum(truth[c] for c in cols)))
            rows.append((cols, n, round(n * p)))
        beta, var = G.fit_logit(rows, 3, ridge=1e-6)
        for b, t in zip(beta, truth):
            self.assertAlmostEqual(b, t, places=3)
        self.assertTrue(all(0 < v < 1e-3 for v in var))

    def test_variance_shrinks_with_more_races(self):
        def se(n):
            rows = [((0,), n, round(n * 0.55)), ((0, 1), n // 10, round(n // 10 * 0.45))]
            _, var = G.fit_logit(rows, 2)
            return math.sqrt(var[1])
        self.assertGreater(se(1000), se(100000) * 5)

    def test_all_wins_do_not_blow_up(self):
        beta, var = G.fit_logit([((0,), 50, 50), ((0, 1), 20, 0)], 2)
        self.assertTrue(all(math.isfinite(b) for b in beta))
        self.assertTrue(all(math.isfinite(v) and v > 0 for v in var))

    def test_pool_fixed_when_homogeneous(self):
        m, tau2 = G.pool([(-0.3, 0.1), (-0.3, 0.2), (-0.3, 0.05)])
        self.assertAlmostEqual(m, -0.3)
        self.assertEqual(tau2, 0.0)

    def test_pool_detects_spread_between_venues(self):
        m, tau2 = G.pool([(-0.6, 0.05), (0.0, 0.05), (-0.3, 0.05), (-0.9, 0.05), (0.3, 0.05)])
        self.assertAlmostEqual(m, -0.3, places=6)
        self.assertGreater(tau2, 0.1)

    def test_pool_weights_by_precision(self):
        m, _ = G.pool([(-1.0, 0.01), (1.0, 1.0)])
        self.assertLess(m, -0.9)

    def test_pool_small(self):
        self.assertEqual(G.pool([]), (0.0, 0.0))
        m, tau2 = G.pool([(-0.2, 0.1), (-0.6, 0.1)])
        self.assertAlmostEqual(m, -0.4)
        self.assertEqual(tau2, 0.0)                       # 2 場では、ばらつきを見積もらない

    def test_shrink(self):
        nat, tau2 = -0.3, 0.04
        self.assertEqual(G.shrink(-0.9, 0.2, nat, 0.0), nat)                 # ばらつきが無ければ全国の値
        a = G.shrink(-0.9, 0.05, nat, tau2)
        b = G.shrink(-0.9, 0.5, nat, tau2)
        self.assertLess(a, b)                                                # 誤差が小さい場ほど、自分の値に近い
        self.assertTrue(-0.9 < a < b < nat)
        self.assertAlmostEqual(G.shrink(-0.9, 0.2, nat, tau2, k=1.0), nat + 0.5 * (-0.6))   # τ² = se² → 半分
        self.assertLess(G.shrink(-0.9, 0.2, nat, tau2, k=1.0), G.shrink(-0.9, 0.2, nat, tau2))  # 既定は強めに縮める
        self.assertEqual(G.EB_K, 0.5)

    def test_shift_pp(self):
        self.assertAlmostEqual(G.shift_pp(0.5, 0.0), 0.0)
        self.assertAlmostEqual(G.shift_pp(0.5, math.log(3)), 25.0)           # 0.5 → 0.75
        self.assertLess(G.shift_pp(0.6, -0.3), 0)


class WindModelTest(unittest.TestCase):
    """作ったデータで、風の効果が戻るか（場・レース番号・季節の違いをそろえた上で）。"""

    @classmethod
    def setUpClass(cls):
        cls.fx = {"tail34": -0.15, "tail5": -0.30, "head34": -0.15, "head5": -0.35, "right34": -0.2, "left34": 0.1}
        rows = synth(fx=cls.fx, venue_fx={5: {"head5": -1.2}, 9: {"head5": 0.4}})
        cls.races = [G.read_race(r) for r in rows]
        cls.t = G.tally(cls.races)
        cls.nat, cls.venue = G.wind_model(cls.t)

    def test_national_effects_have_the_right_size(self):
        for b in ("tail34", "tail5", "head34", "right34", "left34"):
            self.assertAlmostEqual(self.nat[b]["c1"], self.fx[b], delta=0.06, msg=b)

    def test_other_courses_move_the_other_way(self):
        self.assertGreater(self.nat["tail5"]["c456"], 0.05)
        self.assertGreater(self.nat["tail5"]["c2"], 0.05)
        self.assertLess(self.nat["left34"]["c2"], 0)

    def test_venue_with_a_strong_effect_is_pulled_toward_the_nation_but_stays_stronger(self):
        own, n = self.venue[5]["head5"]
        nat = self.nat["head5"]["c1"]
        raw = G.wind_effects(self.t[5], G.OUTCOMES["c1"])["head5"][0]
        self.assertLess(raw, -0.9)
        self.assertTrue(raw < own < nat, (raw, own, nat))
        self.assertGreater(n, 200)
        own9, _ = self.venue[9]["head5"]
        self.assertGreater(own9, nat)

    def test_bucket_with_no_spread_uses_the_national_value(self):
        # 左横風 3〜4m は、どの場も同じ効き方で作ってある → ばらつきは標本の揺れだけ
        vals = [self.venue[s]["left34"][0] for s in range(1, 25)]
        self.assertLess(max(vals) - min(vals), 0.12)

    def test_rare_bucket_at_a_venue_falls_back_to_the_national_value(self):
        # 3 番の場から右横風 5m 以上を 20 レースだけ残す
        few = [x for x in self.races if x["s"] == 3 and x["bucket"] == "right5"][:20]
        t = G.tally([x for x in self.races if not (x["s"] == 3 and x["bucket"] == "right5")] + few)
        nat, venue = G.wind_model(t)
        self.assertEqual(venue[3]["right5"], (nat["right5"]["c1"], 20))

    def test_race_number_mix_is_not_mistaken_for_wind(self):
        # 風の効果は 0。ただし追い風 5m は 1〜4R にだけ吹く（1 コースが弱い番組）→ そろえなければ「追い風で弱い」に見える
        rng = random.Random(3)
        rows = []
        for sid in range(1, 25):
            for i in range(3000):
                rno = i % 12 + 1
                w, wd = ((6, 5) if rno <= 4 and rng.random() < 0.5 else (1, 17))
                p1 = 0.40 if rno <= 4 else 0.65
                win = 1 if rng.random() < p1 else rng.choice([2, 3, 4, 5, 6])
                rows.append(row(sid=sid, rno=rno, d="2026-05-%02d" % (i % 27 + 1), w=w, wd=wd, win=win))
        races = [G.read_race(r) for r in rows]
        t = G.tally(races)
        naive = t[0].cells
        raw_calm = sum(c[1] for (r, s, b), c in naive.items() if b is None) / sum(c[0] for (r, s, b), c in naive.items() if b is None)
        raw_tail = sum(c[1] for (r, s, b), c in naive.items() if b == "tail5") / sum(c[0] for (r, s, b), c in naive.items() if b == "tail5")
        self.assertGreater(raw_calm - raw_tail, 0.15)                 # そのまま比べると 15 ポイント以上の差
        nat, _ = G.wind_model(t)
        self.assertAlmostEqual(nat["tail5"]["c1"], 0.0, delta=0.05)   # そろえると、ほぼ 0


def cells_tally(strata):
    """層ごとの数から Tally を作る。strata = {(レース番号, 季節): {区分 (None = 弱い風): [n, 1c, …, 6c の 1 着の数]}}"""
    t = G.Tally()
    for (rno, se), by_bucket in strata.items():
        for b, cell in by_bucket.items():
            t.cells[(rno, se, b)] = list(cell)
    return t


def all_venues(make):
    """1〜24 場に同じ形の Tally を置く（0 = 全国は使わない関数用）。"""
    return {sid: make(sid) for sid in range(1, 25)}


class MantelHaenszelTest(unittest.TestCase):
    """コース別の風の効果（層 = 場 × レース番号 × 季節 の中で比べる）。数は手で決めてあり、答えが計算できる。"""

    def test_recovers_a_known_odds_ratio(self):
        # どの層も: その風 100 レース中 2 コースが 20 勝（オッズ 0.25）/ 弱い風 200 レース中 20 勝（オッズ 1/9）→ 比 2.25
        t = all_venues(lambda sid: cells_tally({(r, 0): {"head5": [100, 50, 20, 10, 10, 5, 5], None: [200, 130, 20, 20, 15, 10, 5]}
                                                for r in (1, 6, 12)}))
        th, wins = G.mh_log_or(t, "head5", (2,))
        self.assertAlmostEqual(th, math.log(2.25), places=9)
        self.assertEqual(wins, 24 * 3 * 20)

    def test_group_of_courses_is_summed(self):
        t = all_venues(lambda sid: cells_tally({(1, 0): {"tail5": [100, 40, 20, 10, 10, 10, 10], None: [300, 180, 45, 30, 15, 15, 15]}}))
        th, wins = G.mh_log_or(t, "tail5", (4, 5, 6))
        self.assertAlmostEqual(th, math.log((30 / 70) / (45 / 255)), places=9)
        self.assertEqual(wins, 24 * 30)

    def test_other_buckets_are_ignored(self):
        base = {(1, 0): {"tail5": [100, 40, 20, 10, 10, 10, 10], None: [300, 180, 45, 30, 15, 15, 15]}}
        with_other = {(1, 0): dict(base[(1, 0)], head5=[500, 10, 400, 30, 30, 20, 10], x=[90, 10, 80, 0, 0, 0, 0])}
        a = G.mh_log_or(all_venues(lambda sid: cells_tally(base)), "tail5", (2,))
        b = G.mh_log_or(all_venues(lambda sid: cells_tally(with_other)), "tail5", (2,))
        self.assertEqual(a, b)

    def test_race_number_mix_is_not_mistaken_for_wind(self):
        # 層の中では差が無い（1R はどちらも 20%、12R はどちらも 60%）。風は 1R に多い → そのまま比べると 28% 対 52%
        strata = {(1, 0): {"right5": [400, 80, 64, 64, 64, 64, 64], None: [100, 20, 16, 16, 16, 16, 16]},
                  (12, 0): {"right5": [100, 60, 8, 8, 8, 8, 8], None: [400, 240, 32, 32, 32, 32, 32]}}
        t = all_venues(lambda sid: cells_tally(strata))
        th, _ = G.mh_log_or(t, "right5", (1,))
        self.assertAlmostEqual(th, 0.0, places=9)

    def test_season_mix_is_not_mistaken_for_wind(self):
        # 同じレース番号でも、季節が違えば別の層（冬に吹き、冬は 1 コースが強い → そのまま比べると「風で強い」に見える）
        strata = {(5, 3): {"head34": [400, 280, 24, 24, 24, 24, 24], None: [100, 70, 6, 6, 6, 6, 6]},
                  (5, 1): {"head34": [100, 40, 12, 12, 12, 12, 12], None: [400, 160, 48, 48, 48, 48, 48]}}
        th, _ = G.mh_log_or(all_venues(lambda sid: cells_tally(strata)), "head34", (1,))
        self.assertAlmostEqual(th, 0.0, places=9)

    def test_venue_mix_is_not_mistaken_for_wind(self):
        # 風の吹く場（1〜12）は 1 コースが弱い場。場の中では差が無い → 0
        def make(sid):
            p = 0.4 if sid <= 12 else 0.7
            wind_n = 300 if sid <= 12 else 30
            cell = lambda n: [n, round(n * p)] + [0] * 5  # noqa: E731
            return cells_tally({(1, 0): {"left34": cell(wind_n), None: cell(300)}})
        th, _ = G.mh_log_or(all_venues(make), "left34", (1,))
        self.assertAlmostEqual(th, 0.0, places=9)

    def test_no_data_is_zero(self):
        empty = all_venues(lambda sid: G.Tally())
        self.assertEqual(G.mh_log_or(empty, "head5", (6,)), (0.0, 0))
        # その風で 1 回も勝っていない（分子が 0）→ 0（対数を取れない）
        t = all_venues(lambda sid: cells_tally({(1, 0): {"head5": [50, 50, 0, 0, 0, 0, 0], None: [100, 60, 10, 10, 10, 5, 5]}}))
        self.assertEqual(G.mh_log_or(t, "head5", (6,)), (0.0, 0))
        # 弱い風の側が無い層は、比べる相手が無いので何も足さない
        t = all_venues(lambda sid: cells_tally({(1, 0): {"head5": [50, 20, 10, 10, 5, 3, 2]}}))
        self.assertEqual(G.mh_log_or(t, "head5", (2,)), (0.0, 24 * 10))


class CourseEffectsTest(unittest.TestCase):
    def tallies(self, c6_wins):
        # 向かい風 5m 以上: 1 層 100 レース。6 コースの 1 着の数だけ変える（残りは 5 コースへ）
        def make(sid):
            return cells_tally({(1, 0): {"head5": [100, 40, 15, 15, 14, 16 - c6_wins, c6_wins],
                                         None: [400, 240, 56, 48, 32, 16, 8]}})
        return all_venues(make)

    def test_six_buckets_times_six_courses(self):
        fx = G.course_effects(self.tallies(4))
        self.assertEqual(sorted(fx), sorted(G.BUCKETS))
        for b in G.BUCKETS:
            self.assertEqual(len(fx[b]), 6)
        self.assertEqual(fx["tail5"], [0.0] * 6)     # データの無い風は 0

    def test_course_with_few_wins_uses_the_outer_group(self):
        # 6 コースの 1 着が 24 場 × 4 = 96 (< 100) → 4〜6 コースをまとめた値。5 コースは 24 × 12 = 288 → 自分の値
        t = self.tallies(4)
        fx = G.course_effects(t)["head5"]
        outer, _ = G.mh_log_or(t, "head5", (4, 5, 6))
        own6, wins6 = G.mh_log_or(t, "head5", (6,))
        own5, wins5 = G.mh_log_or(t, "head5", (5,))
        self.assertEqual((wins6, wins5), (96, 288))
        self.assertEqual(fx[5], outer)
        self.assertNotAlmostEqual(own6, outer, places=3)
        self.assertEqual(fx[4], own5)

    def test_each_outer_course_is_judged_on_its_own_wins(self):
        # 4 コース 72 勝・6 コース 96 勝（どちらも 100 未満）→ まとめた値。5 コース 192 勝 → 自分の値
        def make(sid):
            return cells_tally({(1, 0): {"right5": [100, 45, 20, 20, 3, 8, 4], None: [400, 240, 56, 48, 32, 16, 8]}})
        t = all_venues(make)
        fx = G.course_effects(t)["right5"]
        outer, _ = G.mh_log_or(t, "right5", (4, 5, 6))
        own4, wins4 = G.mh_log_or(t, "right5", (4,))
        own5, wins5 = G.mh_log_or(t, "right5", (5,))
        self.assertEqual((wins4, wins5), (72, 192))
        self.assertEqual(fx[3], outer)
        self.assertNotAlmostEqual(own4, outer, places=3)
        self.assertEqual(fx[4], own5)
        self.assertEqual(fx[5], outer)

    def test_exactly_the_minimum_uses_its_own_value(self):
        # 24 場 × 5 = 120 → 100 以上なので自分の値。境目そのもの（100）も自分の値
        t = self.tallies(5)
        self.assertEqual(G.course_effects(t)["head5"][5], G.mh_log_or(t, "head5", (6,))[0])
        t = self.tallies(4)
        t[1].cells[(1, 0, "head5")] = [100, 40, 15, 15, 14, 8, 8]     # 96 + 4 = 100
        self.assertEqual(G.mh_log_or(t, "head5", (6,))[1], G.MIN_COURSE_WINS)
        self.assertEqual(G.course_effects(t)["head5"][5], G.mh_log_or(t, "head5", (6,))[0])

    def test_inner_courses_never_fall_back(self):
        # 1〜3 コースは、1 着が少なくても自分の値（まとめる相手が無い）
        def make(sid):
            return cells_tally({(1, 0): {"left5": [10, 1, 1, 1, 3, 2, 2], None: [400, 240, 56, 48, 32, 16, 8]}})
        t = all_venues(make)
        fx = G.course_effects(t)["left5"]
        for c in (1, 2, 3):
            own, wins = G.mh_log_or(t, "left5", (c,))
            self.assertLess(wins, G.MIN_COURSE_WINS)
            self.assertEqual(fx[c - 1], own)


class ScoreTableTest(unittest.TestCase):
    """採点に足す表（アプリの src/analysis/wind_table.js の元）。"""

    @classmethod
    def setUpClass(cls):
        cls.fx = {"tail34": -0.15, "tail5": -0.30, "head34": -0.15, "head5": -0.35, "right34": -0.2, "left34": 0.1}
        rows = synth(fx=cls.fx, venue_fx={5: {"head5": -1.2}, 9: {"head5": 0.4}})
        cls.races = [G.read_race(r) for r in rows]
        cls.t = G.tally(cls.races)
        cls.nat, cls.venue = G.wind_model(cls.t)
        cls.table = G.score_table(cls.t, cls.nat, cls.venue)

    def row(self, sid, bucket):
        return self.table[sid][G.SCORE_BUCKETS.index(bucket)]

    def test_wind_dist(self):
        p0 = [0.55, 0.14, 0.12, 0.10, 0.06, 0.03]
        same = G._wind_dist(p0, [0.0] * 6)
        for a, b in zip(same, p0):
            self.assertAlmostEqual(a, b, places=12)
        d = G._wind_dist(p0, [-0.4, 0.3, 0, 0, 0, 0])
        self.assertAlmostEqual(sum(d), 1.0, places=12)
        self.assertLess(d[0], p0[0])
        self.assertGreater(d[1], p0[1])
        # 足したのは 1・2 コースだけでも、合計を 1 にそろえるので、ほかのコースも少し動く（同じ比で）
        self.assertAlmostEqual(d[2] / p0[2], d[5] / p0[5], places=12)
        # 1 コースだけを見れば、足した logit のとおり（そろえる前）
        raw1 = 1 / (1 + math.exp(-(math.log(0.55 / 0.45) - 0.4)))
        self.assertAlmostEqual(d[0], raw1 / (raw1 + 1 / (1 + math.exp(-(math.log(0.14 / 0.86) + 0.3))) + sum(p0[2:])), places=12)

    def test_shape(self):
        self.assertEqual(G.SCORE_BUCKETS, ("calm",) + G.BUCKETS)
        self.assertEqual(sorted(self.table), list(range(0, 25)))
        for sid in range(0, 25):
            self.assertEqual(len(self.table[sid]), 9)
            for r in self.table[sid]:
                self.assertEqual(len(r), 6)
                for v in r:
                    self.assertIs(type(v), int)

    def test_value_is_100_times_log_ratio_to_the_venue_average(self):
        # 定義どおりに、別の道で計算し直す（全国の行・向かい風 5m 以上・1 コース）
        t = self.t[0]
        theta = G.course_effects(self.t)
        p0 = [(t.calm_win[c] + 0.5) / (t.calm_n + 3.0) for c in range(6)]
        dists = {None: p0}
        for b in G.BUCKETS:
            dists[b] = G._wind_dist(p0, theta[b])
        n = {b: t.bucket_n.get(b, 0) for b in dists}
        mean1 = sum(n[b] * dists[b][0] for b in dists) / sum(n.values())
        self.assertEqual(self.row(0, "head5")[0], int(round(100 * math.log(dists["head5"][0] / mean1))))
        self.assertEqual(self.row(0, "calm")[0], int(round(100 * math.log(p0[0] / mean1))))

    def test_weighted_average_of_the_ratios_is_one(self):
        # 「その場の平均」で割っているので、風の出る割合で重みを付けた比の平均は 1（丸めの分だけずれる）
        for sid in (0, 3, 5, 9, 24):
            t = self.t[sid]
            counts = [t.bucket_n.get(None, 0)] + [t.bucket_n.get(b, 0) for b in G.BUCKETS]
            for c in range(6):
                avg = sum(counts[i] * math.exp(self.table[sid][i][c] / 100.0) for i in range(9)) / sum(counts)
                self.assertAlmostEqual(avg, 1.0, delta=0.006, msg=(sid, c))

    def test_direction_follows_the_data(self):
        # 作ったデータ: 追い風・向かい風・右横風で 1 コースが弱い。左横風 3〜4m は強い。弱い風は平均より強い
        self.assertGreater(self.row(0, "calm")[0], 0)
        for b in ("tail34", "tail5", "head34", "head5", "right34"):
            self.assertLess(self.row(0, b)[0], self.row(0, "calm")[0], b)
        self.assertGreater(self.row(0, "left34")[0], self.row(0, "calm")[0])
        # 1 コースが弱くなる風では、ほかのコースが上がる
        self.assertGreater(self.row(0, "head5")[1], 5)
        # 大きさ: 向かい風 5m 以上の 1 コース（logit −0.35・基準 0.55 前後）→ 1 着率は約 0.84 倍 = −17 前後
        self.assertAlmostEqual(self.row(0, "head5")[0] - self.row(0, "calm")[0], -18, delta=5)

    def test_venue_difference_goes_to_course_1(self):
        nat = self.row(0, "head5")
        strong, weak = self.row(5, "head5"), self.row(9, "head5")
        self.assertLess(strong[0], nat[0] - 15)          # 5 番の場は、向かい風で 1 コースがもっと弱い
        self.assertGreater(weak[0], nat[0] + 5)          # 9 番の場は逆
        # 2〜6 コースの効果は全国共通（1 コースが減った分、割合としては少し増える）
        for c in range(1, 6):
            self.assertGreaterEqual(strong[c], weak[c], c)
            self.assertLess(abs(strong[c] - nat[c]), 25, c)
        # ほかの風の区分では、その場も全国とほぼ同じ
        for c in range(6):
            self.assertLess(abs(self.row(5, "tail34")[c] - self.row(0, "tail34")[c]), 8, c)

    def test_venue_without_calm_races_is_all_zero(self):
        t = dict(self.t)
        blank = G.Tally()
        t[7] = blank
        table = G.score_table(t, self.nat, self.venue)
        self.assertEqual(table[7], [[0] * 6 for _ in range(9)])
        self.assertNotEqual(table[8], [[0] * 6 for _ in range(9)])

    def test_course_that_never_won_is_not_infinite(self):
        # 6 コースが弱い風で 1 回も勝っていない場でも、対数が取れる（0.5 を足してある。足さないと math domain error）
        t = dict(self.t)
        v = G.tally([x for x in self.races if x["s"] == 2])[2]
        v.calm_win = list(v.calm_win[:5]) + [0]
        t[2] = v
        table = G.score_table(t, self.nat, self.venue)
        for r in table[2]:
            for x in r:
                self.assertLess(abs(x), 200)

    def test_js_file_round_trip(self):
        period = {"from": "2023-12-01", "to": "2026-11-28", "races": 164471}
        js = G.wind_table_js(self.table, period)
        self.assertTrue(js.startswith("// 自動生成: python3 scripts/build_venue_traits.py --emit-wind-table"))
        self.assertTrue(js.endswith("globalThis.WIND_SCORE_TABLE = WIND_SCORE_TABLE;\n"))
        self.assertIn("2023-12-01〜2026-11-28 の 164471 レース", js)
        self.assertIn("'use strict';", js)
        self.assertIn("var WIND_SCORE_UNIT = 100;", js)
        self.assertIn("var WIND_SCORE_BUCKETS = ['calm', 'tail34', 'tail5', 'head34', 'head5', 'right34', 'right5', 'left34', 'left5'];", js)
        self.assertIn("// prettier-ignore\nvar WIND_SCORE_TABLE = [\n", js)
        self.assertEqual(parse_wind_table_js(js), ({sid: self.table[sid] for sid in range(25)}, period))
        self.assertIn("], // 0 全国\n", js)
        self.assertIn("], // 12 住之江\n", js)
        self.assertTrue(any(v < 0 for r in self.table[0] for v in r))


def parse_wind_table_js(js):
    """wind_table_js の出力 → ({sid: 表}, {from, to, races})。"""
    import re
    m = re.search(r"集計: (\d{4}-\d{2}-\d{2})〜(\d{4}-\d{2}-\d{2}) の (\d+) レース", js)
    period = {"from": m.group(1), "to": m.group(2), "races": int(m.group(3))}
    body = js.split("var WIND_SCORE_TABLE = [\n", 1)[1].split("\n];\n", 1)[0]
    table = {}
    for line in body.split("\n"):
        m = re.match(r"^  (\[.*\]), // (\d+) \S+$", line)
        assert m, line
        table[int(m.group(2))] = json.loads(m.group(1))
    return table, period


class ScoreProblemsTest(unittest.TestCase):
    def doc(self):
        return {"period": {"from": "2023-12-01", "to": "2026-11-28", "races": 1000},
                "score": {"unit": 100, "buckets": list(G.SCORE_BUCKETS),
                          "table": {str(sid): [[1, -2, 3, 0, 0, 0] for _ in range(9)] for sid in range(25)}}}

    def test_valid(self):
        self.assertEqual(G.score_problems(self.doc()), [])

    def test_missing_or_wrong_header(self):
        for bad in (None, [], "x", {}, {"score": None}, {"score": []}):
            self.assertEqual(len(G.score_problems(bad)), 1, bad)
        d = self.doc()
        d["score"]["unit"] = 10
        self.assertEqual(len(G.score_problems(d)), 1)
        d = self.doc()
        d["score"]["buckets"] = d["score"]["buckets"][::-1]
        self.assertEqual(len(G.score_problems(d)), 1)

    def test_table_needs_all_25_rows(self):
        d = self.doc()
        del d["score"]["table"]["24"]
        self.assertEqual(G.score_problems(d), ["採点の表 (score.table) に 0〜24 がそろっていない"])
        d = self.doc()
        d["score"]["table"]["25"] = d["score"]["table"]["1"]
        self.assertEqual(len(G.score_problems(d)), 1)
        d = self.doc()
        d["score"]["table"] = list(d["score"]["table"].values())
        self.assertEqual(len(G.score_problems(d)), 1)

    def test_bad_rows(self):
        def with_row(sid, value):
            d = self.doc()
            d["score"]["table"][sid] = value
            return G.score_problems(d)
        good = [[1, -2, 3, 0, 0, 0] for _ in range(9)]
        self.assertEqual(with_row("3", good[:8]), ["採点の表 3: 形か値がおかしい"])
        self.assertEqual(with_row("3", good + [good[0]]), ["採点の表 3: 形か値がおかしい"])
        self.assertEqual(with_row("3", None), ["採点の表 3: 形か値がおかしい"])
        for bad_value in (1.5, None, "3", True, G.SCORE_LIMIT + 1, -G.SCORE_LIMIT - 1):
            rows = [list(r) for r in good]
            rows[4][5] = bad_value
            self.assertEqual(with_row("0", rows), ["採点の表 0: 形か値がおかしい"], bad_value)
        rows = [list(r) for r in good]
        rows[4] = rows[4][:5]
        self.assertEqual(with_row("9", rows), ["採点の表 9: 形か値がおかしい"])
        rows[4] = "abcdef"
        self.assertEqual(with_row("9", rows), ["採点の表 9: 形か値がおかしい"])
        # 上限ちょうどは通す
        rows = [list(r) for r in good]
        rows[0][0] = G.SCORE_LIMIT
        rows[0][1] = -G.SCORE_LIMIT
        self.assertEqual(with_row("9", rows), [])

    def test_all_zero_row_means_the_tally_failed(self):
        d = self.doc()
        d["score"]["table"]["7"] = [[0] * 6 for _ in range(9)]
        self.assertEqual(G.score_problems(d), ["採点の表 7: すべて 0（集計できていない）"])


class EmitWindTableTest(unittest.TestCase):
    """--emit-wind-table: データ (JSON) の score を、アプリに埋め込む JS に写す。通信も集計もしない。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.src = Path(self.tmp.name) / "venue_traits.json"
        self.dst = Path(self.tmp.name) / "wind_table.js"
        self.doc = ScoreProblemsTest().doc()
        self.src.write_text(json.dumps(self.doc), encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def emit(self):
        so, se = io.StringIO(), io.StringIO()
        with redirect_stderr(se):
            rc = G.emit_wind_table(self.src, self.dst, log=lambda m: so.write(m + "\n"))
        return rc, so.getvalue(), se.getvalue()

    def test_writes_the_table_of_the_json(self):
        rc, so, se = self.emit()
        self.assertEqual((rc, se), (0, ""))
        table = {int(k): v for k, v in self.doc["score"]["table"].items()}
        self.assertEqual(self.dst.read_text(encoding="utf-8"), G.wind_table_js(table, self.doc["period"]))
        self.assertIn("書いた", so)
        self.assertIn("1000 レース", so)

    def test_refuses_and_keeps_the_old_file(self):
        def check(mutate, needle):
            self.dst.write_text("OLD", encoding="utf-8")
            d = json.loads(json.dumps(self.doc))
            mutate(d)
            self.src.write_text(json.dumps(d), encoding="utf-8")
            rc, so, se = self.emit()
            self.assertEqual(rc, 1, needle)
            self.assertIn(needle, se)
            self.assertEqual(self.dst.read_text(encoding="utf-8"), "OLD", needle)
        check(lambda d: d.pop("score"), "採点の表")
        check(lambda d: d["score"]["table"].pop("5"), "0〜24")
        check(lambda d: d["score"]["table"]["5"][0].__setitem__(0, 999), "採点の表 5")
        check(lambda d: d.pop("period"), "期間")
        check(lambda d: d["period"].pop("races"), "期間")

    def test_unreadable_source(self):
        self.dst.write_text("OLD", encoding="utf-8")
        self.src.write_text("{not json", encoding="utf-8")
        rc, so, se = self.emit()
        self.assertEqual(rc, 1)
        self.assertIn("読めない", se)
        self.src.unlink()
        rc, so, se = self.emit()
        self.assertEqual(rc, 1)
        self.assertIn("読めない", se)
        self.assertEqual(self.dst.read_text(encoding="utf-8"), "OLD")

    def test_main_flag_does_not_fetch_or_rewrite_the_json(self):
        before = self.src.read_bytes()
        so, se = io.StringIO(), io.StringIO()

        def no_fetch(*a, **k):
            raise AssertionError("--emit-wind-table なのに取得しようとした")
        real = G.fetch_history
        G.fetch_history = no_fetch
        try:
            with redirect_stdout(so), redirect_stderr(se):
                rc = G.main(["--emit-wind-table", "--out", str(self.src), "--wind-table", str(self.dst),
                             "--cache", str(Path(self.tmp.name) / "no-such-cache")])
        finally:
            G.fetch_history = real
        self.assertEqual(rc, 0, se.getvalue())
        self.assertEqual(self.src.read_bytes(), before)
        self.assertTrue(self.dst.read_text(encoding="utf-8").startswith("// 自動生成"))
        self.assertFalse((Path(self.tmp.name) / "no-such-cache").exists())
        self.assertNotIn("取得", so.getvalue())

    def test_default_paths(self):
        self.assertEqual(G.WIND_TABLE_PATH, ROOT / "src" / "analysis" / "wind_table.js")
        self.assertEqual(G.OUT_PATH, ROOT / "data" / "db" / "venue_traits.json")


class BuildTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rows = synth(fx={"tail5": -0.3, "head5": -0.4, "tail34": -0.15, "head34": -0.15})
        cls.races = [G.read_race(r) for r in rows]
        cls.period = {"from": "2026-01-01", "to": "2026-12-27", "days": 324, "races": len(cls.races), "rows": len(rows)}
        cls.doc = G.build(cls.races, cls.period, "2026-11-29T00:00:00Z")

    def test_top_level(self):
        d = self.doc
        self.assertEqual(d["version"], G.VERSION)
        self.assertEqual(d["period"], self.period)
        self.assertEqual(sorted(d["venues"], key=int), [str(i) for i in range(1, 25)])
        self.assertEqual(G.problems(d), [])

    def test_score_section(self):
        sc = self.doc["score"]
        self.assertEqual(sc["unit"], G.SCORE_UNIT)
        self.assertEqual(sc["buckets"], list(G.SCORE_BUCKETS))
        self.assertEqual(sorted(sc["table"], key=int), [str(i) for i in range(0, 25)])
        self.assertEqual(G.score_problems(self.doc), [])
        self.assertEqual(sc["table"]["0"], G.score_table(G.tally(self.races), *G.wind_model(G.tally(self.races)))[0])

    def test_venue_fields(self):
        v = self.doc["venues"]["7"]
        self.assertEqual(v["name"], "蒲郡")
        self.assertEqual((v["water"], v["tide"]), ("汽水", False))
        for key in ("win", "top2", "top3"):
            self.assertEqual(len(v[key]), 6)
        self.assertAlmostEqual(sum(v["win"]), 100.0, delta=0.4)
        self.assertAlmostEqual(sum(v["top2"]), 200.0, delta=0.6)
        self.assertAlmostEqual(sum(v["top3"]), 300.0, delta=0.6)
        self.assertEqual(len(v["kimarite"]), 6)
        self.assertEqual(len(v["season"]), 4)
        w = v["wind"]
        self.assertEqual(len(w["dirs"]), 4)
        self.assertAlmostEqual(sum(w["dirs"]), 100.0, delta=0.4)
        self.assertEqual(len(w["season3"]), 4)
        self.assertGreater(w["share3"], w["share5"])
        self.assertGreater(w["calm_n"], 1000)
        self.assertTrue(set(w["eff"]) <= set(G.BUCKETS))
        for e in w["eff"].values():
            self.assertGreaterEqual(e["n"], G.MIN_SHOW_N)
            self.assertIsInstance(e["c1"], float)

    def test_lose1_fields(self):
        for key in ["national"] + ["venue %d" % i for i in (1, 12, 24)]:
            v = self.doc["national"] if key == "national" else self.doc["venues"][key.split()[1]]
            L = v["lose1"]
            # 1 コースが負けたレースの数 = 全体 × (100 − 1 コースの 1 着率)。1 着率は小数 1 桁に丸めてあるので、その分だけずれる
            self.assertAlmostEqual(L["n"], v["n"] * (100 - v["win"][0]) / 100, delta=v["n"] * 0.0006, msg=key)
            self.assertEqual(len(L["win"]), 5)
            self.assertAlmostEqual(sum(L["win"]), 100.0, delta=0.3, msg=key)
            self.assertEqual(len(L["c1"]), 2)
            # 作ったデータは、負けた 1 コースの艇がいつも 2 着（勝った艇以外を進入の順に 2〜6 着にしている）
            self.assertEqual(L["c1"], [100.0, 0.0], key)
            self.assertLessEqual(len(L["pat"]), G.LOSE_PATS)
            for p in L["pat"]:
                self.assertIn(p["c"], range(2, 7))
                self.assertIn(p["k"], range(1, 7))
                self.assertGreaterEqual(p["n"], G.LOSE_PAT_MIN_N)
                self.assertTrue(1 <= len(p["s"]) <= 2)
                self.assertNotIn(p["c"], [c for c, _ in p["s"]])   # 2 着は、勝ったコースではない
            self.assertEqual([p["n"] for p in L["pat"]], sorted((p["n"] for p in L["pat"]), reverse=True))
            self.assertTrue(1 <= len(L["tri"]) <= G.LOSE_TRIS)
            for combo, pct in L["tri"]:
                a, b, c = (int(x) for x in combo.split("-"))
                self.assertTrue(a != 1 and len({a, b, c}) == 3, combo)
                self.assertTrue(0 < pct <= 100)
            self.assertEqual(len(L["pay"]), 2)
        self.assertEqual(self.doc["national"]["lose1"]["n"], sum(v["lose1"]["n"] for v in self.doc["venues"].values()))

    def test_rank_is_by_course_1_win_rate(self):
        vs = self.doc["venues"]
        ranks = sorted((v["rank"], -v["win"][0]) for v in vs.values())
        self.assertEqual([r for r, _ in ranks], list(range(1, 25)))
        self.assertEqual(ranks, sorted(ranks, key=lambda x: x[1]))
        self.assertLessEqual(vs["24"]["rank"], 3)        # 作ったデータは場の番号が大きいほどインが強い（標本の揺れで前後する）
        self.assertGreaterEqual(vs["1"]["rank"], 22)

    def test_venue_wind_effect_in_points(self):
        e = self.doc["venues"]["12"]["wind"]["eff"]
        self.assertLess(e["head5"]["c1"], -5)
        self.assertLess(e["tail5"]["c1"], -4)
        self.assertGreater(e["head5"]["c1"], -16)

    def test_national_wind_table_sums_to_zero(self):
        eff = self.doc["national"]["wind"]["eff"]
        self.assertEqual(set(eff), set(G.BUCKETS))
        for b, e in eff.items():
            self.assertEqual(len(e["c"]), 4)
            self.assertAlmostEqual(sum(e["c"]), 0.0, delta=0.21, msg=b)    # 1 着は 1 艇だけなので、増減の合計は 0
        self.assertLess(eff["head5"]["c"][0], -6)

    def test_rare_wind_is_not_shown_for_the_venue(self):
        few = [x for x in self.races if not (x["s"] == 4 and x["bucket"] == "tail5")]
        few += [x for x in self.races if x["s"] == 4 and x["bucket"] == "tail5"][: G.MIN_SHOW_N - 1]
        doc = G.build(few, self.period, "x")
        self.assertNotIn("tail5", doc["venues"]["4"]["wind"]["eff"])
        self.assertIn("tail5", doc["venues"]["5"]["wind"]["eff"])

    def test_output_is_json_with_one_decimal(self):
        text = json.dumps(self.doc, ensure_ascii=False)
        self.assertNotIn("NaN", text)
        self.assertNotIn("Infinity", text)
        v = self.doc["venues"]["1"]
        for x in v["win"] + v["top3"] + v["kimarite"] + v["season"] + [v["man"], v["wakunari"]]:
            self.assertEqual(round(x, 1), x)

    def test_problems(self):
        d = json.loads(json.dumps(self.doc))
        del d["venues"]["24"]
        self.assertIn("24 場そろっていない", G.problems(d))
        d = json.loads(json.dumps(self.doc))
        d["venues"]["3"]["n"] = G.MIN_VENUE_RACES - 1
        self.assertTrue(any("レースが少なすぎる" in p for p in G.problems(d)))
        d = json.loads(json.dumps(self.doc))
        d["venues"]["3"]["win"][0] += 5
        self.assertTrue(any("100% でない" in p for p in G.problems(d)))
        d = json.loads(json.dumps(self.doc))
        d["venues"]["3"]["win"][0] = None
        self.assertTrue(any("100% でない" in p for p in G.problems(d)))
        # 1 コースが負けた時の欄: ある時だけ確かめる（前の版のファイルには無い）
        d = json.loads(json.dumps(self.doc))
        d["venues"]["3"]["lose1"]["win"][0] += 5
        self.assertEqual(G.problems(d), ["3: 1 コースが負けた時の、勝ったコースの割合の合計が 100% でない ({})".format(d["venues"]["3"]["lose1"]["win"])])
        d["venues"]["3"]["lose1"] = None
        self.assertTrue(any("1 コースが負けた時" in p for p in G.problems(d)))
        for v in d["venues"].values():
            del v["lose1"]
        self.assertEqual(G.problems(d), [])

    def test_problems_include_the_score_table(self):
        # 採点の表が無い・壊れている中身では、データを書かない（アプリに埋め込む表の元になるので）
        d = json.loads(json.dumps(self.doc))
        del d["score"]
        self.assertTrue(any("採点の表" in p for p in G.problems(d)))
        d = json.loads(json.dumps(self.doc))
        d["score"]["table"]["7"][2][0] = G.SCORE_LIMIT + 1
        self.assertEqual(G.problems(d), ["採点の表 7: 形か値がおかしい"])

    def test_problems_refuses_to_shrink(self):
        prev = json.loads(json.dumps(self.doc))
        prev["period"]["races"] = int(self.period["races"] / G.SHRINK_RATIO) + 10
        self.assertTrue(any("前回より大きく減った" in p for p in G.problems(self.doc, prev)))
        prev["period"]["races"] = int(self.period["races"] / G.SHRINK_RATIO) - 10
        self.assertEqual(G.problems(self.doc, prev), [])
        self.assertEqual(G.problems(self.doc, {}), [])     # 前回の形が違う時は比べない


class FetchTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cache = Path(self.tmp.name) / "hist"
        self.calls = []
        self.sleeps = []

    def tearDown(self):
        self.tmp.cleanup()

    def fetcher(self, table):
        def fetch(url):
            self.calls.append(url)
            v = table.get(url.rsplit("/", 1)[1][:8], (200, UPSTREAM_TEXT))
            if isinstance(v, list):
                return v.pop(0) if len(v) > 1 else v[0]
            return v
        return fetch

    def run_fetch(self, ymds, table=None):
        return G.fetch_history(self.cache, ymds, self.fetcher(table or {}), sleep=self.sleeps.append, log=lambda *_: None)

    def test_day_range(self):
        self.assertEqual(G.day_range(date(2026, 3, 1), 3), ["20260227", "20260228", "20260301"])
        self.assertEqual(len(G.day_range(date(2026, 11, 28), 1095)), 1095)

    def test_url(self):
        self.run_fetch(["20261128"])
        self.assertEqual(self.calls, ["https://boatraceopenapi.github.io/results/v2/2026/20261128.json"])

    def test_writes_month_files_and_done(self):
        got = self.run_fetch(["20261031", "20261101"])
        self.assertEqual((got["ok"], got["missing"], got["errors"]), (2, 0, []))
        self.assertEqual(sorted(p.name for p in self.cache.iterdir()), ["202610.jsonl", "202611.jsonl", "done.txt"])
        self.assertEqual((self.cache / "done.txt").read_text().split(), ["20261031", "20261101"])
        lines = (self.cache / "202611.jsonl").read_text(encoding="utf-8").strip().split("\n")
        self.assertEqual(len(lines), 5)
        self.assertEqual(json.loads(lines[0])["s"], 1)

    def test_one_at_a_time_with_a_pause(self):
        self.run_fetch(["20261101", "20261102", "20261103"])
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(self.sleeps, [0.1, 0.1, 0.1])

    def test_resumes_without_refetching(self):
        self.run_fetch(["20261101", "20261102"])
        self.calls.clear()
        got = self.run_fetch(["20261101", "20261102", "20261103"])
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(got["ok"], 1)
        lines = (self.cache / "202611.jsonl").read_text(encoding="utf-8").strip().split("\n")
        self.assertEqual(len(lines), 15)                  # 同じ日を 2 回足していない

    def test_404_is_a_day_without_a_file(self):
        got = self.run_fetch(["20261101"], {"20261101": (404, None)})
        self.assertEqual((got["ok"], got["missing"], got["errors"]), (0, 1, []))
        self.assertEqual((self.cache / "done.txt").read_text().split(), ["20261101"])
        self.assertEqual(len(self.calls), 1)              # 404 は取り直さない

    def test_server_error_is_retried_then_left_for_next_time(self):
        got = self.run_fetch(["20261101", "20261102"], {"20261101": (503, None)})
        self.assertEqual(got["errors"], ["20261101"])
        self.assertEqual(got["ok"], 1)
        self.assertEqual(self.calls.count(G.UPSTREAM.format(y="2026", ymd="20261101")), 3)
        self.assertEqual((self.cache / "done.txt").read_text().split(), ["20261102"])   # 失敗した日は done にしない

    def test_recovers_on_retry(self):
        got = self.run_fetch(["20261101"], {"20261101": [("exc:TimeoutError", None), (200, UPSTREAM_TEXT)]})
        self.assertEqual((got["ok"], got["errors"]), (1, []))

    def test_bad_body_is_an_error_and_writes_nothing(self):
        got = self.run_fetch(["20261101"], {"20261101": (200, "<html>Site not found</html>")})
        self.assertEqual(got["errors"], ["20261101"])
        self.assertFalse((self.cache / "202611.jsonl").exists())
        self.assertFalse((self.cache / "done.txt").exists())

    def test_load_history_filters_by_date(self):
        self.cache.mkdir(parents=True)
        with (self.cache / "202610.jsonl").open("w", encoding="utf-8") as f:
            for d in ("2026-10-30", "2026-10-31"):
                f.write(json.dumps(row(d=d)) + "\n")
            f.write("こわれた行\n\n")
        with (self.cache / "202611.jsonl").open("w", encoding="utf-8") as f:
            for d in ("2026-11-01", "2026-11-02"):
                f.write(json.dumps(row(d=d)) + "\n")
        got = G.load_history(self.cache, "2026-10-31", "2026-11-01")
        self.assertEqual([x["d"] for x in got], ["2026-10-31", "2026-11-01"])
        self.assertEqual(G.load_history(self.cache, "2027-01-01", "2027-01-31"), [])


class MainTest(unittest.TestCase):
    """--no-fetch で、控えから作る所まで（取得は FetchTest）。"""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.cache = Path(cls.tmp.name) / "hist"
        cls.cache.mkdir()
        rows = synth(per_venue=1800)
        # 日付を 2026-03-01〜2026-04-29 の 60 日に置き直す
        days = G.day_range(date(2026, 4, 29), 60)
        by_month = {}
        for i, r in enumerate(rows):
            y = days[i % 60]
            r["d"] = f"{y[:4]}-{y[4:6]}-{y[6:]}"
            by_month.setdefault(y[:6], []).append(r)
        for ym, rs in by_month.items():
            with (cls.cache / f"{ym}.jsonl").open("w", encoding="utf-8") as f:
                for r in rs:
                    f.write(json.dumps(r, ensure_ascii=False) + "\n")
        (cls.cache / "done.txt").write_text("\n".join(days) + "\n")
        cls.days = days

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def run_main(self, *extra, out=None):
        out = out or str(Path(self.tmp.name) / "out.json")
        so, se = io.StringIO(), io.StringIO()
        with redirect_stdout(so), redirect_stderr(se):
            rc = G.main(["--no-fetch", "--cache", str(self.cache), "--end", "20260429", "--days", "60", "--out", out, *extra])
        return rc, so.getvalue(), se.getvalue(), Path(out)

    def test_writes_the_file(self):
        rc, so, se, out = self.run_main(out=str(Path(self.tmp.name) / "a.json"))
        self.assertEqual(rc, 0, se)
        doc = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(doc["period"]["from"], "2026-03-01")
        self.assertEqual(doc["period"]["to"], "2026-04-29")
        self.assertEqual(doc["period"]["days"], 60)
        self.assertEqual(doc["period"]["races"], 24 * 1800)
        self.assertRegex(doc["generated_at"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
        self.assertIn("書いた", so)
        self.assertFalse(out.with_suffix(".json.tmp").exists())

    def test_tally_run_writes_the_score_section_but_not_the_js_table(self):
        # 月に 1 回の作り直しは JSON だけを書く（アプリに埋め込む表は、開発の時に --emit-wind-table で写す）
        js = Path(self.tmp.name) / "wind_table.js"
        rc, so, se, out = self.run_main("--wind-table", str(js), out=str(Path(self.tmp.name) / "s.json"))
        self.assertEqual(rc, 0, se)
        self.assertFalse(js.exists())
        doc = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(G.score_problems(doc), [])
        # 書いた JSON から、そのまま表を作れる
        so2 = io.StringIO()
        with redirect_stdout(so2), redirect_stderr(io.StringIO()):
            self.assertEqual(G.main(["--emit-wind-table", "--out", str(out), "--wind-table", str(js)]), 0)
        self.assertEqual(parse_wind_table_js(js.read_text(encoding="utf-8"))[0],
                         {int(k): v for k, v in doc["score"]["table"].items()})

    def test_refuses_when_days_are_missing(self):
        # 90 日を頼んだのに、控えには 60 日分しか無い
        out = Path(self.tmp.name) / "b.json"
        so, se = io.StringIO(), io.StringIO()
        with redirect_stdout(so), redirect_stderr(se):
            rc = G.main(["--no-fetch", "--cache", str(self.cache), "--end", "20260429", "--days", "90", "--out", str(out)])
        self.assertEqual(rc, 1)
        self.assertIn("取れた日が足りない", se.getvalue())
        self.assertFalse(out.exists())

    def test_refuses_to_overwrite_with_much_less(self):
        out = Path(self.tmp.name) / "c.json"
        prev = {"period": {"races": 24 * 1800 * 2}, "venues": {}, "keep": "前の内容"}
        out.write_text(json.dumps(prev, ensure_ascii=False), encoding="utf-8")
        rc, _, se, _ = self.run_main(out=str(out))
        self.assertEqual(rc, 1)
        self.assertIn("前回より大きく減った", se)
        self.assertEqual(json.loads(out.read_text(encoding="utf-8"))["keep"], "前の内容")
        rc, _, se, _ = self.run_main("--force", out=str(out))
        self.assertEqual(rc, 0, se)
        self.assertEqual(json.loads(out.read_text(encoding="utf-8"))["period"]["races"], 24 * 1800)

    def test_overwrites_a_broken_previous_file(self):
        out = Path(self.tmp.name) / "d.json"
        out.write_text("{こわれた", encoding="utf-8")
        rc, _, se, _ = self.run_main(out=str(out))
        self.assertEqual(rc, 0, se)

    def test_days_must_be_reasonable(self):
        so, se = io.StringIO(), io.StringIO()
        with redirect_stdout(so), redirect_stderr(se):
            rc = G.main(["--no-fetch", "--cache", str(self.cache), "--end", "20260429", "--days", "7", "--out", "/dev/null"])
        self.assertEqual(rc, 2)

    def test_no_races_at_all(self):
        empty = Path(self.tmp.name) / "empty"
        empty.mkdir(exist_ok=True)
        (empty / "done.txt").write_text("\n".join(self.days) + "\n")
        out = Path(self.tmp.name) / "e.json"
        so, se = io.StringIO(), io.StringIO()
        with redirect_stdout(so), redirect_stderr(se):
            rc = G.main(["--no-fetch", "--cache", str(empty), "--end", "20260429", "--days", "60", "--out", str(out)])
        self.assertEqual(rc, 1)
        self.assertIn("レースが 1 件も無い", se.getvalue())
        self.assertFalse(out.exists())


class RealFileTest(unittest.TestCase):
    """リポジトリの data/db/venue_traits.json（アプリが読む実物。表示側のテストも同じファイルを使う）。"""

    @classmethod
    def setUpClass(cls):
        cls.doc = json.loads((ROOT / "data" / "db" / "venue_traits.json").read_text(encoding="utf-8"))

    def test_passes_the_write_checks(self):
        self.assertEqual(G.problems(self.doc), [])
        self.assertEqual(self.doc["version"], G.VERSION)

    def test_score_table_is_in_the_expected_range(self):
        t = self.doc["score"]["table"]
        vals = [v for rows in t.values() for r in rows for v in r]
        self.assertEqual(len(vals), 25 * 9 * 6)
        self.assertLessEqual(max(abs(v) for v in vals), 60)
        nat = dict(zip(self.doc["score"]["buckets"], t["0"]))
        self.assertGreater(nat["calm"][0], 0)                 # 弱い風の日は、平均より 1 コースが強い
        for b in ("tail5", "head5", "right5"):
            self.assertLess(nat[b][0], -4, b)                 # 追い風も向かい風も、1 コースを弱くする
        self.assertGreater(nat["tail5"][1], 8)                # 追い風で増えるのは 2 コース
        self.assertGreater(nat["head5"][5], nat["head5"][2])  # 向かい風は外のコースほど増える

    def test_embedded_js_table_is_the_generators_own_output(self):
        # src/analysis/wind_table.js は手で直さない: 中身（表と期間）から作り直すと、1 バイトも変わらない
        js = (ROOT / "src" / "analysis" / "wind_table.js").read_text(encoding="utf-8")
        table, period = parse_wind_table_js(js)
        self.assertEqual(sorted(table), list(range(25)))
        self.assertEqual(G.wind_table_js(table, period), js)
        self.assertEqual(G.score_problems({"score": {"unit": G.SCORE_UNIT, "buckets": list(G.SCORE_BUCKETS),
                                                     "table": {str(k): v for k, v in table.items()}}}), [])

    def test_covers_about_three_years(self):
        p = self.doc["period"]
        self.assertGreaterEqual(p["days"], 1000)
        self.assertGreaterEqual(p["races"], 150000)
        self.assertGreaterEqual(p["rows"], p["races"])

    def test_names_and_water_match_the_generator(self):
        for sid, v in self.doc["venues"].items():
            self.assertEqual(v["name"], G.NAMES[int(sid)])
            self.assertEqual((v["water"], v["tide"]), G.WATER[int(sid)])

    def test_every_venue_has_the_fields_the_app_reads(self):
        for sid, v in self.doc["venues"].items():
            for key, n in (("win", 6), ("top2", 6), ("top3", 6), ("kimarite", 6), ("season", 4)):
                self.assertEqual(len(v[key]), n, (sid, key))
                self.assertTrue(all(isinstance(x, (int, float)) for x in v[key]), (sid, key))
            self.assertIn(v["rank"], range(1, 25))
            w = v["wind"]
            for key in ("share3", "share5", "calm_n", "calm_c1"):
                self.assertIsInstance(w[key], (int, float), (sid, key))
            self.assertTrue(set(w["eff"]) <= set(G.BUCKETS), sid)
            self.assertGreaterEqual(len(w["eff"]), 3, sid)
            for b, e in w["eff"].items():
                self.assertGreaterEqual(e["n"], G.MIN_SHOW_N, (sid, b))
                self.assertTrue(-25 < e["c1"] < 15, (sid, b, e))
        self.assertEqual(sorted(v["rank"] for v in self.doc["venues"].values()), list(range(1, 25)))

    def test_lose1_when_present(self):
        # 2026-12-04 に足した欄。月に 1 回の作り直し（集計を変えた時はマージの直後）までは、リポジトリのファイルに無い
        nat = self.doc["national"].get("lose1")
        if nat is None:
            self.assertTrue(all("lose1" not in v for v in self.doc["venues"].values()))
            self.skipTest("まだ作り直されていない（lose1 が無い）")
        self.assertTrue(25 < nat["win"][0] < 40, nat["win"])          # 1 コースが負けた時は 2 コースがいちばん勝つ（約 30%）
        self.assertTrue(nat["win"][0] > nat["win"][2] > nat["win"][4])
        self.assertTrue(30 < nat["c1"][0] < 50, nat["c1"])            # 負けても 1 コースの艇は 2 着が約 4 割
        self.assertEqual((nat["pat"][0]["c"], nat["pat"][0]["k"], nat["pat"][0]["s"][0][0]), (2, 2, 1))   # 2 コースの差し → 2 着は 1 コース
        self.assertLess(nat["pay"][0], nat["pay"][1])                 # 1 コースが負けると配当が高い
        for sid, v in self.doc["venues"].items():
            L = v["lose1"]
            self.assertAlmostEqual(sum(L["win"]), 100.0, delta=0.6, msg=sid)
            self.assertTrue(1 <= len(L["pat"]) <= G.LOSE_PATS, sid)
            self.assertTrue(1 <= len(L["tri"]) <= G.LOSE_TRIS, sid)

    def test_national_numbers_are_in_the_known_range(self):
        nat = self.doc["national"]
        self.assertTrue(50 < nat["win"][0] < 60, nat["win"])          # 1 コース 1 着率は 55% 前後
        self.assertTrue(nat["win"][0] > nat["win"][1] > nat["win"][4] > nat["win"][5])
        self.assertTrue(10 < nat["man"] < 25)
        eff = nat["wind"]["eff"]
        self.assertEqual(set(eff), set(G.BUCKETS))
        # 追い風・向かい風は、強いほど 1 コースの 1 着が減る（3 年の実データで確かめた向き）
        self.assertLess(eff["head5"]["c"][0], eff["head34"]["c"][0])
        self.assertLess(eff["head34"]["c"][0], 0)
        self.assertLess(eff["tail5"]["c"][0], eff["tail34"]["c"][0])
        self.assertLess(eff["tail34"]["c"][0], 0)
        self.assertGreater(eff["head5"]["c"][3], 0)                   # 向かい風で 4〜6 コースが増える


class Lose1FixtureTest(RealFileTest):
    """1 コースが負けた時の欄（lose1）が入った実物（2026-12-04）。tests/fixtures/venue_traits_lose1.json は、この集計で
    上流の 2023-12-01〜2026-11-29 の結果から作ったもの（--no-fetch。表示側のテスト test_venue_traits.js も同じファイルを使う）。
    リポジトリの data/db/venue_traits.json は、マージの後の作り直しまで lose1 が無いので、その間もここで確かめる。"""

    @classmethod
    def setUpClass(cls):
        cls.doc = json.loads((ROOT / "tests" / "fixtures" / "venue_traits_lose1.json").read_text(encoding="utf-8"))

    def test_has_lose1(self):
        self.assertIn("lose1", self.doc["national"])
        self.assertEqual(sorted(self.doc["venues"], key=int), [str(i) for i in range(1, 25)])
        self.assertTrue(all(v.get("lose1") for v in self.doc["venues"].values()))
        self.assertEqual(self.doc["period"]["from"], "2023-12-01")


class WorkflowTest(unittest.TestCase):
    """月に 1 回作り直す workflow（.github/workflows/build-venue-traits.yml）。"""

    @classmethod
    def setUpClass(cls):
        cls.text = (ROOT / ".github" / "workflows" / "build-venue-traits.yml").read_text(encoding="utf-8")
        cls.code = "\n".join(line for line in cls.text.split("\n") if not line.lstrip().startswith("#"))

    def test_one_cron_line_once_a_month(self):
        crons = [line.split("cron:")[1].strip().strip("'\"") for line in self.code.split("\n") if "cron:" in line]
        self.assertEqual(len(crons), 1, crons)
        minute, hour, dom, month, dow = crons[0].split()
        self.assertTrue(minute.isdigit() and hour.isdigit() and dom.isdigit(), crons[0])   # 1 行で何度も発火しない
        self.assertEqual((month, dow), ("*", "*"))

    def test_runs_the_generator_with_a_cache_outside_the_repo(self):
        self.assertIn('python scripts/build_venue_traits.py --cache "$RUNNER_TEMP/venue_history"', self.code)
        self.assertIn("- 'scripts/build_venue_traits.py'", self.code)       # 集計を変えたら、マージの直後に作り直す

    def test_commits_only_the_data_file_and_never_discards_it(self):
        self.assertIn("git add data/db/venue_traits.json", self.code)
        self.assertNotIn("git add data/\n", self.code)
        self.assertNotIn("git add -A", self.code)
        self.assertNotIn("reset --hard", self.code)
        self.assertNotIn("--force", self.code)
        # 先に commit → rebase → やり直し
        self.assertLess(self.code.index("git commit -m"), self.code.index("git rebase FETCH_HEAD"))
        self.assertIn("git rebase --abort || true", self.code)
        self.assertIn("exit 1", self.code)

    def test_least_privilege(self):
        self.assertIn("permissions:\n  contents: read", self.code)
        self.assertIn("persist-credentials: false", self.code)
        self.assertEqual(self.code.count("contents: write"), 1)


if __name__ == "__main__":
    unittest.main()
