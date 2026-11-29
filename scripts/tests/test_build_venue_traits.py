"""場の特徴 (scripts/build_venue_traits.py → data/db/venue_traits.json、2026-11-29) の回帰テスト

利用者の依頼「各場の特徴の詳細を調べれますか？インが強いとかどんな風が吹くとアウトが強くなるとか」。
上流 (openapi) の過去 3 年の結果から、場ごとのコース別成績・決まり手・風の影響を集計する。

  - 風向の番号 → 追い風 / 向かい風 / 右横風 / 左横風（公式ページのコース図の上の矢印）と、強さの区分
  - 上流の 1 日分の応答（実物）→ 集計に使う欄 / 成立していないレース（欠場・中止）は数えない
  - 集計（コース別・決まり手・万舟・枠なり・季節・風）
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
