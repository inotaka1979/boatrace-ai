"""今節の得点率（目安）を数える build_points.py (2026-12-16) の回帰テスト

  - 着順点 10/8/6/4/2/1、事故は 1 走 0 点、欠場は数えない、未確定・中止は数えない
  - 予選の日 = 準優の日より前（準優が無ければ優勝戦の日より前）。準優の日以降は予選の最後で止まる（done）
  - 翌日の番組表に準優があれば、今日が予選の最後の日（last）。準優の席 = 準優のレース数 × 6
  - トライアル（グランプリなど）は数えない
  - 並び: 得点率 → 得点 → 1 着の数。同じなら同じ順位。0 走は最後で順位なし
  - 今日の予選の、まだ確定していない出走の数（left）
  - 日付付きのファイルが無い日は、同じ日付の today.json を使う。別の日付の today.json は使わない
  - 内容が変わらなければ書かない
  - 実データ（2026-12-16 の江戸川 4 日目。番組表・結果をそのまま切り出したもの）

    python3 -m unittest scripts.tests.test_build_points -v
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import build_points as bp  # noqa: E402

FIX = os.path.join(os.path.dirname(__file__), "fixtures", "points_edogawa_20261216.json")


def _w(d, rel, obj):
    p = os.path.join(d, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False)


def _iso(d):
    return f"{d[:4]}-{d[4:6]}-{d[6:]}"


def P(sid, rno, date, nos, sub="予選", title="テスト杯"):
    return {"race_stadium_number": sid, "race_number": rno, "race_date": _iso(date), "race_title": title,
            "race_subtitle": sub, "boats": [
                {"racer_boat_number": i + 1, "racer_number": n, "racer_name": f"選手　{n}",
                 "racer_class_number": 1 + i % 4, "racer_branch_name": "東京"} for i, n in enumerate(nos)]}


def R(sid, rno, date, places, out=None):
    """places = [(登録番号, 着順)]、out = [(登録番号, 事故の印)]"""
    r = {"race_stadium_number": sid, "race_number": rno, "race_date": _iso(date), "race_technique_number": 1,
         "_parse_v": 2, "boats": [{"racer_number": n, "racer_place_number": p} for n, p in places]}
    if out:
        r["out_boats"] = [{"racer_number": n, "racer_out": m} for n, m in out]
    return r


TABS = ["20261213", "20261214", "20261215", "20261216", "20261217", "20261218"]


def _labels(d, today, tabs=TABS, sid="3", label="", cancelled=False):
    _w(d, "schedule/day_labels.json", {"date": today, "stadiums": {sid: {
        "label": label, "final": False, "cancelled": cancelled,
        "tabs": [{"date": t, "label": ""} for t in tabs]}}})


class TestPoints(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def _build(self):
        out = bp.build(self.d)
        self.assertIsNotNone(out)
        return out

    def test_points_accidents_absent_unfinished(self):
        d1, d2 = "20261213", "20261214"
        _labels(self.d, d2, label="2日目")
        _w(self.d, f"programs/{d1}.json", {"race_date": _iso(d1), "programs": [
            P(3, 1, d1, [4001, 4002, 4003, 4004, 4005, 4006])]})
        _w(self.d, f"results/{d1}.json", {"results": [
            R(3, 1, d1, [(4001, 1), (4002, 2), (4003, 3), (4004, 4), (4005, 5)], out=[(4006, "F")])]})
        _w(self.d, f"programs/{d2}.json", {"race_date": _iso(d2), "programs": [
            P(3, 1, d2, [4006, 4005, 4004, 4003, 4002, 4001]),
            P(3, 2, d2, [4001, 4002, 4003, 4004, 4005, 4006])]})
        _w(self.d, f"results/{d2}.json", {"results": [
            R(3, 1, d2, [(4005, 1), (4004, 2), (4003, 3), (4002, 4), (4001, 6)], out=[(4006, "欠")]),
            {"race_stadium_number": 3, "race_number": 2, "race_date": _iso(d2),
             "race_technique_number": None, "boats": []},  # 未確定
        ]})
        st = self._build()["stadiums"]["3"]
        by = {r["no"]: r for r in st["racers"]}
        self.assertEqual((by[4001]["n"], by[4001]["pts"], by[4001]["win"]), (2, 11, 1))
        self.assertEqual(by[4001]["rate"], 5.5)
        self.assertEqual((by[4006]["n"], by[4006]["pts"], by[4006]["acc"]), (1, 0, 1))  # F = 0 点、欠場は数えない
        self.assertEqual(by[4006]["rate"], 0.0)
        self.assertEqual((by[4006]["accs"], by[4001]["accs"]), (["F"], []))  # 事故の印（欠場は入れない）
        self.assertEqual((by[4005]["n"], by[4005]["pts"]), (2, 12))
        self.assertEqual(st["races"], 2)
        self.assertEqual(st["phase"], "yosen")
        self.assertEqual(st["days"], [d1, d2])
        self.assertEqual(st["title"], "テスト杯")
        self.assertEqual(st["day_label"], "2日目")
        # 今日まだ確定していない 2R は left に数える（6 人とも 1 走）
        self.assertEqual(by[4001]["left"], 1)
        self.assertEqual(by[4001]["name"], "選手 4001")
        self.assertEqual(by[4001]["cls"], "A1")
        self.assertEqual(by[4002]["cls"], "A2")

    def test_accident_codes_in_order(self):
        # 2026-12-16「それだと減点等がわからない」: 減点は引かず、どの事故があったかを起きた順に残す
        d1 = "20261214"
        _labels(self.d, d1, label="初日")
        _w(self.d, f"programs/{d1}.json", {"race_date": _iso(d1), "programs": [
            P(3, 1, d1, [4001, 4002, 4003, 4004, 4005, 4006]),
            P(3, 2, d1, [4001, 4002, 4003, 4004, 4005, 4006])]})
        _w(self.d, f"results/{d1}.json", {"results": [
            R(3, 1, d1, [(4002, 1), (4003, 2), (4004, 3), (4005, 4)], out=[(4001, "妨"), (4006, "L")]),
            R(3, 2, d1, [(4002, 1), (4003, 2), (4004, 3), (4005, 4)], out=[(4001, "F"), (4006, "Ｘ")]),
        ]})
        by = {r["no"]: r for r in self._build()["stadiums"]["3"]["racers"]}
        self.assertEqual((by[4001]["accs"], by[4001]["acc"], by[4001]["pts"]), (["妨", "F"], 2, 0))
        self.assertEqual(by[4006]["accs"], ["L", "他"])
        self.assertEqual(by[4002]["accs"], [])

    def test_special_races_marked_not_rescored(self):
        # 2026-12-16「ドリーム戦等の特典も変わるはず」: 点数は節ごとに違うので通常の点で数え、出た選手に印を残す
        d1 = "20261214"
        _labels(self.d, d1, label="初日")
        _w(self.d, f"programs/{d1}.json", {"race_date": _iso(d1), "programs": [
            P(3, 1, d1, [4001, 4002, 4003, 4004, 4005, 4006], sub="予選選抜"),
            P(3, 11, d1, [4001, 4002, 4003, 4004, 4005, 4006], sub="記者選抜戦"),
            P(3, 12, d1, [4001, 4002, 4003, 4004, 4005, 4006], sub=" ドリーム戦 ")]})
        _w(self.d, f"results/{d1}.json", {"results": [
            R(3, 1, d1, [(4001, 1), (4002, 2), (4003, 3), (4004, 4), (4005, 5), (4006, 6)]),
            R(3, 11, d1, [(4001, 2), (4002, 1), (4003, 3), (4004, 4), (4005, 5)], out=[(4006, "F")]),
            R(3, 12, d1, [(4001, 1), (4002, 2), (4003, 3), (4004, 4), (4005, 5), (4006, 6)]),
        ]})
        st = self._build()["stadiums"]["3"]
        by = {r["no"]: r for r in st["racers"]}
        self.assertEqual(by[4001]["sps"], ["選2", "ド1"])  # 予選選抜は印なし
        self.assertEqual(by[4006]["sps"], ["選F", "ド6"])
        self.assertEqual(by[4001]["pts"], 28)  # 10 + 8 + 10（通常の点）
        self.assertEqual([(x["rno"], x["name"]) for x in st["specials"]], [(11, "記者選抜戦"), (12, "ドリーム戦")])
        self.assertEqual((bp._special("ドリームレース"), bp._special("特別選抜戦"), bp._special("特選"),
                          bp._special("予選特選"), bp._special(None), bp._special(" 予選選抜")), ("ド", "選", "", "", "", ""))

    def test_order_and_ties(self):
        d1 = "20261213"
        _labels(self.d, d1)
        _w(self.d, f"programs/{d1}.json", {"race_date": _iso(d1), "programs": [
            P(3, 1, d1, [4001, 4002, 4003, 4004, 4005, 4006]),
            P(3, 2, d1, [4007, 4008, 4009, 4010, 4011, 4012]),
            P(3, 3, d1, [4013])]})
        _w(self.d, f"results/{d1}.json", {"results": [
            R(3, 1, d1, [(4001, 1), (4002, 2), (4003, 3), (4004, 4), (4005, 5), (4006, 6)]),
            R(3, 2, d1, [(4007, 1), (4008, 2), (4009, 3), (4010, 4), (4011, 5), (4012, 6)])]})
        rows = self._build()["stadiums"]["3"]["racers"]
        ranks = {r["no"]: r["rank"] for r in rows}
        self.assertEqual(ranks[4001], 1)
        self.assertEqual(ranks[4007], 1)  # 同じ得点率・得点・1 着 → 同じ順位
        self.assertEqual(ranks[4002], 3)
        self.assertIsNone(ranks[4013])  # まだ走っていない
        self.assertEqual(rows[-1]["no"], 4013)
        self.assertIsNone(rows[-1]["rate"])
        self.assertEqual(rows[0]["no"], 4001)  # 同じ値なら登録番号順

    def test_semi_day_freezes_and_last_day(self):
        days = TABS[:5]
        # 4 日目 = 予選の最後。翌日（5 日目）の番組表に準優 3 本
        _labels(self.d, days[3])
        for dd in days[:4]:
            _w(self.d, f"programs/{dd}.json", {"race_date": _iso(dd), "programs": [
                P(3, 1, dd, [4001, 4002, 4003, 4004, 4005, 4006])]})
            _w(self.d, f"results/{dd}.json", {"results": [
                R(3, 1, dd, [(4001, 1), (4002, 2), (4003, 3), (4004, 4), (4005, 5), (4006, 6)])]})
        _w(self.d, "schedule/programs_tomorrow.json", {"race_date": _iso(days[4]), "programs": [
            P(3, 10, days[4], [4001], sub="準優勝戦"), P(3, 11, days[4], [4002], sub="準優勝戦"),
            P(3, 12, days[4], [4003], sub="準優勝戦"), P(3, 1, days[4], [4004], sub="一般")]})
        st = self._build()["stadiums"]["3"]
        self.assertEqual((st["phase"], st["last"], st["seats"]), ("yosen", True, 18))
        self.assertEqual(len(st["days"]), 4)
        # 5 日目（準優の日）: 予選の 4 日分で止まる。5 日目の一般戦の結果は数えない
        _labels(self.d, days[4])
        _w(self.d, f"programs/{days[4]}.json", {"race_date": _iso(days[4]), "programs": [
            P(3, 1, days[4], [4001, 4002, 4003, 4004, 4005, 4006], sub="一般"),
            P(3, 12, days[4], [4001, 4002, 4003, 4004, 4005, 4006], sub="準優勝戦")]})
        _w(self.d, f"results/{days[4]}.json", {"results": [
            R(3, 1, days[4], [(4006, 1), (4005, 2), (4004, 3), (4003, 4), (4002, 5), (4001, 6)])]})
        os.remove(os.path.join(self.d, "schedule", "programs_tomorrow.json"))
        st = self._build()["stadiums"]["3"]
        self.assertEqual((st["phase"], st["last"], st["seats"]), ("done", False, 6))
        self.assertEqual(st["days"], days[:4])
        by = {r["no"]: r for r in st["racers"]}
        self.assertEqual((by[4006]["n"], by[4006]["pts"], by[4006]["left"]), (4, 4, 0))

    def test_no_semi_final_day_is_cutoff(self):
        tabs = ["20261214", "20261215", "20261216"]
        _labels(self.d, tabs[1], tabs=tabs)
        for dd in tabs[:2]:
            _w(self.d, f"programs/{dd}.json", {"race_date": _iso(dd), "programs": [P(3, 1, dd, [4001])]})
            _w(self.d, f"results/{dd}.json", {"results": [R(3, 1, dd, [(4001, 2)])]})
        _w(self.d, "schedule/programs_tomorrow.json", {"race_date": _iso(tabs[2]), "programs": [
            P(3, 12, tabs[2], [4001], sub="優勝戦")]})
        st = self._build()["stadiums"]["3"]
        self.assertEqual((st["phase"], st["last"], st["seats"]), ("yosen", True, None))
        # 別の日の番組表（翌日でない）は見ない
        _w(self.d, "schedule/programs_tomorrow.json", {"race_date": "2026-12-20", "programs": [
            P(3, 12, "20261220", [4001], sub="準優勝戦")]})
        st = self._build()["stadiums"]["3"]
        self.assertEqual((st["phase"], st["last"]), ("yosen", False))

    def test_trial_races_not_counted(self):
        d1 = "20261213"
        _labels(self.d, d1, sid="24")
        _w(self.d, f"programs/{d1}.json", {"race_date": _iso(d1), "programs": [
            P(24, 1, d1, [4001, 4002]), P(24, 12, d1, [5001, 5002], sub="トライアル１")]})
        _w(self.d, f"results/{d1}.json", {"results": [
            R(24, 1, d1, [(4001, 1), (4002, 2)]), R(24, 12, d1, [(5001, 1), (5002, 2)])]})
        st = self._build()["stadiums"]["24"]
        nos = {r["no"] for r in st["racers"]}
        self.assertEqual(nos, {4001, 4002})
        self.assertEqual(st["races"], 1)

    def test_today_json_fallback_and_other_dates(self):
        d1 = "20261213"
        _labels(self.d, d1)
        _w(self.d, "programs/today.json", {"race_date": _iso(d1), "programs": [P(3, 1, d1, [4001])]})
        _w(self.d, "results/today.json", {"results": [R(3, 1, d1, [(4001, 3)])]})
        by = {r["no"]: r for r in self._build()["stadiums"]["3"]["racers"]}
        self.assertEqual(by[4001]["pts"], 6)
        # today.json が別の日のものなら使わない
        _w(self.d, "results/today.json", {"results": [R(3, 1, "20261212", [(4001, 1)])]})
        by = {r["no"]: r for r in self._build()["stadiums"]["3"]["racers"]}
        self.assertEqual(by[4001]["n"], 0)

    def test_skips_cancelled_not_today_and_bad_labels(self):
        _labels(self.d, "20261213", cancelled=True)
        self.assertEqual(self._build()["stadiums"], {})
        _labels(self.d, "20261212")  # 今日は節の日付に無い
        self.assertEqual(self._build()["stadiums"], {})
        _w(self.d, "schedule/day_labels.json", {"date": "x", "stadiums": {}})
        self.assertIsNone(bp.build(self.d))
        os.remove(os.path.join(self.d, "schedule", "day_labels.json"))
        self.assertIsNone(bp.build(self.d))

    def test_main_writes_only_on_change(self):
        d1 = "20261213"
        _labels(self.d, d1)
        _w(self.d, f"programs/{d1}.json", {"race_date": _iso(d1), "programs": [P(3, 1, d1, [4001])]})
        argv = sys.argv
        try:
            sys.argv = ["build_points.py", "--data-dir", self.d]
            self.assertEqual(bp.main(), 0)
            path = os.path.join(self.d, "racedata", "points.json")
            with open(path, encoding="utf-8") as f:
                first = json.load(f)
            first["updated_at"] = "2000-01-01T00:00:00Z"
            _w(self.d, "racedata/points.json", first)
            self.assertEqual(bp.main(), 0)
            with open(path, encoding="utf-8") as f:
                self.assertEqual(json.load(f)["updated_at"], "2000-01-01T00:00:00Z")  # 変わらない → 書かない
            _w(self.d, f"results/{d1}.json", {"results": [R(3, 1, d1, [(4001, 1)])]})
            self.assertEqual(bp.main(), 0)
            with open(path, encoding="utf-8") as f:
                self.assertNotEqual(json.load(f)["updated_at"], "2000-01-01T00:00:00Z")
        finally:
            sys.argv = argv

    def test_real_day_edogawa(self):
        with open(FIX, encoding="utf-8") as f:
            fx = json.load(f)
        _w(self.d, "schedule/day_labels.json", fx["day_labels"])
        _w(self.d, "schedule/programs_tomorrow.json", fx["programs_tomorrow"])
        for dd, rows in fx["programs"].items():
            _w(self.d, f"programs/{dd}.json", {"race_date": _iso(dd), "programs": rows})
        for dd, rows in fx["results"].items():
            _w(self.d, f"results/{dd}.json", {"results": rows})
        st = self._build()["stadiums"]["3"]
        self.assertEqual((st["phase"], st["last"], st["seats"], st["races"]), ("yosen", True, 12, 48))
        self.assertEqual(len(st["days"]), 4)
        top = st["racers"][0]
        self.assertEqual((top["no"], top["n"], top["pts"], top["rate"], top["rank"]), (4677, 6, 50, 8.33, 1))
        # 全員の得点 = 48 レースの着順点の合計（事故 0 点）
        total = sum(r["pts"] for r in st["racers"])
        expect = sum(bp.PLACE_POINTS.get(b.get("racer_place_number"), 0)
                     for rows in fx["results"].values() for r in rows for b in r["boats"])
        self.assertEqual(total, expect)
        self.assertTrue(all(r["left"] == 0 for r in st["racers"]))


if __name__ == "__main__":
    unittest.main()
