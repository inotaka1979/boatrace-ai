"""選手・モーターの長期集計 (2026-11-20) の回帰テスト

  - 解析版 2 の結果だけを使い、確定レースの 90% 以上が版 2 の日だけ畳む
  - 畳んだ日は二度と足さない（月別加算の二重計上防止）、今日は畳まない
  - コース別成績 / 勝ち決まり手 / 1 コースの負け方 / ST（F・L 別）/ 展示 ST とのズレ / モーター
  - 24 か月より古い月を捨てる、アプリ用 view は直近 12 か月（モーター 6 か月）の合算

    python3 -m unittest scripts.tests.test_aggregate_racer_stats -v
"""

from __future__ import annotations

import contextlib
import datetime
import io
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import aggregate_racer_stats as ag  # noqa: E402


def _race(sid, rno, order, tech=1, v=2, st=None, course=None, unknown=False, kinds=None):
    """order: 着順の艇番。racer_number = 4000 + 艇番。course は {艇番: コース}（既定 = 艇番）"""
    boats = []
    for place, bn in enumerate(order, start=1):
        b = {"racer_boat_number": bn, "racer_place_number": place,
             "racer_course_number": (course or {}).get(bn, bn),
             "racer_number": 4000 + bn, "racer_name": f"選手　{bn}",
             "racer_start_timing": (st or {}).get(bn, 0.15)}
        if kinds and bn in kinds:
            b["racer_start_kind"] = kinds[bn]
            b["racer_start_timing"] = None if kinds[bn] == "L" else -0.01
        boats.append(b)
    r = {"race_stadium_number": sid, "race_number": rno, "race_technique_number": tech, "boats": boats}
    if v:
        r["_parse_v"] = v
    if unknown:
        r["technique_unknown"] = True
    return r


def _write(d, domain, date, obj):
    os.makedirs(os.path.join(d, domain), exist_ok=True)
    with open(os.path.join(d, domain, date + ".json"), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False)


def _stats(d):
    with open(os.path.join(d, "db", ag.STATS_FILE), encoding="utf-8") as f:
        return json.load(f)


def _view(d):
    with open(os.path.join(d, "db", ag.VIEW_FILE), encoding="utf-8") as f:
        return json.load(f)


TODAY = datetime.date(2026, 11, 20)


class TestFold(unittest.TestCase):
    def test_course_technique_and_losses(self):
        with tempfile.TemporaryDirectory() as d:
            _write(d, "results", "20261118", {"results": [
                _race(1, 1, [1, 2, 3, 4, 5, 6], tech=1),            # 1 号艇 逃げ
                _race(1, 2, [2, 1, 3, 4, 5, 6], tech=2),            # 2 号艇 差し → 1 号艇は差され
                _race(1, 3, [3, 4, 1, 2, 5, 6], tech=3),            # 3 号艇 まくり → 1 号艇は捲られ
            ]})
            ag.run(d, TODAY)
            m = _stats(d)["racers"]["4001"]["m"]["202611"]
            self.assertEqual(m["c"]["1"], [3, 1, 2, 3])
            self.assertEqual(m["kw"]["1"], {"1": 1})
            self.assertEqual(m["l1"], {"2": 1, "3": 1})
            self.assertEqual(_stats(d)["racers"]["4003"]["m"]["202611"]["kw"]["3"], {"3": 1})
            v = _view(d)["racers"]["4001"]
            self.assertEqual(v["c"]["1"], [3, 1, 2, 3])
            self.assertEqual(v["n"], "選手 1")

    def test_uses_actual_course_not_boat(self):
        with tempfile.TemporaryDirectory() as d:
            _write(d, "results", "20261118", {"results": [
                _race(1, 1, [2, 1, 3, 4, 5, 6], tech=1, course={1: 2, 2: 1}),  # 前付け: 2 号艇が 1 コース
            ]})
            ag.run(d, TODAY)
            r = _stats(d)["racers"]
            self.assertIn("1", r["4002"]["m"]["202611"]["c"])
            self.assertIn("2", r["4001"]["m"]["202611"]["c"])

    def test_st_flying_late_and_exhibition_gap(self):
        race = _race(1, 1, [1, 2, 3, 4, 5, 6], st={1: 0.12}, kinds={5: "F", 6: "L"})
        pv = {"races": [{"stadium": 1, "race": 1, "boats": {"1": {"racer_start_timing": 0.05}}}]}
        with tempfile.TemporaryDirectory() as d:
            _write(d, "results", "20261118", {"results": [race]})
            _write(d, "previews", "20261118", pv)
            ag.run(d, TODAY)
            r = _stats(d)["racers"]
            self.assertEqual(r["4001"]["m"]["202611"]["st"], [0.12, 1, 0, 0])
            self.assertEqual(r["4005"]["m"]["202611"]["st"], [0, 0, 1, 0], "F は合計に入れず回数だけ")
            self.assertEqual(r["4006"]["m"]["202611"]["st"], [0, 0, 0, 1])
            # 2026-12-08: 展示とのズレは版 2 の欄（上流の過去日だけから足す）。手元の日は足さない
            self.assertNotIn("sz", r["4001"]["m"]["202611"])
            self.assertNotIn("sz", _view(d)["racers"]["4001"])
        s = ag._empty_stats()
        ag.fold_day(s, "20261118", {"results": [race]}, pv, None)
        m = s["racers"]["4001"]["m"]["202611"]
        self.assertEqual(m["sz"], [0.07, 0.07, 1])
        self.assertNotIn("sz", s["racers"]["4005"]["m"]["202611"], "F の艇はズレに入れない")

    def test_motor_from_programs(self):
        with tempfile.TemporaryDirectory() as d:
            _write(d, "results", "20261118", {"results": [_race(15, 1, [1, 2, 3, 4, 5, 6])]})
            _write(d, "programs", "20261118", {"programs": [{"race_stadium_number": 15, "race_number": 1, "boats": [
                {"racer_boat_number": 1, "racer_assigned_motor_number": 33},
                {"racer_boat_number": 2, "racer_assigned_motor_number": 12},
            ]}]})
            ag.run(d, TODAY)
            self.assertEqual(_view(d)["motors"]["15"]["33"], [1, 1, 1, 1])
            self.assertEqual(_view(d)["motors"]["15"]["12"], [1, 0, 1, 1])

    def test_unknown_technique_not_counted(self):
        with tempfile.TemporaryDirectory() as d:
            _write(d, "results", "20261118", {"results": [_race(1, 1, [2, 1, 3, 4, 5, 6], unknown=True)]})
            ag.run(d, TODAY)
            m = _stats(d)["racers"]["4001"]["m"]["202611"]
            self.assertNotIn("l1", m)
            self.assertEqual(m["c"]["1"], [1, 0, 1, 1], "着順は数える")


class TestLedger(unittest.TestCase):
    def test_folds_each_day_once_and_skips_today(self):
        with tempfile.TemporaryDirectory() as d:
            _write(d, "results", "20261118", {"results": [_race(1, 1, [1, 2, 3, 4, 5, 6])]})
            _write(d, "results", "20261120", {"results": [_race(1, 2, [1, 2, 3, 4, 5, 6])]})
            s1 = ag.run(d, TODAY)
            s2 = ag.run(d, TODAY)
            self.assertEqual(s1["folded"], ["20261118"])
            self.assertEqual(s2["folded"], [])
            self.assertEqual(_stats(d)["racers"]["4001"]["m"]["202611"]["c"]["1"][0], 1, "二重計上")

    def test_skips_day_with_old_parse_version(self):
        with tempfile.TemporaryDirectory() as d:
            _write(d, "results", "20261118", {"results": [_race(1, r, [1, 2, 3, 4, 5, 6], v=None) for r in range(1, 11)]
                                             + [_race(1, 11, [1, 2, 3, 4, 5, 6])]})
            s = ag.run(d, TODAY)
            self.assertEqual(s["folded"], [])
            self.assertIn("20261118", s["skipped"])
            # 取り直して版 2 になれば畳む
            _write(d, "results", "20261118", {"results": [_race(1, r, [1, 2, 3, 4, 5, 6]) for r in range(1, 12)]})
            self.assertEqual(ag.run(d, TODAY)["folded"], ["20261118"])

    def test_prunes_old_months_and_view_window(self):
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, "db"))
            old = ag._empty_stats()
            old["racers"]["4001"] = {"m": {
                "202401": {"c": {"1": [5, 5, 5, 5]}},   # 24 か月より前 → 捨てる
                "202501": {"c": {"1": [4, 0, 0, 0]}},   # 残るが view の 12 か月の外
                "202611": {"c": {"1": [2, 1, 2, 2]}},
            }}
            old["processed"] = {"20241130": 3, "20241201": 4, "20261101": 2}
            old["processed_r"] = {"20241130": 3, "20261101": 2}
            with open(os.path.join(d, "db", ag.STATS_FILE), "w", encoding="utf-8") as f:
                json.dump(old, f)
            ag.run(d, TODAY)
            months = set(_stats(d)["racers"]["4001"]["m"])
            self.assertEqual(months, {"202501", "202611"})
            self.assertEqual(_stats(d)["processed"], {"20241201": 4, "20261101": 2})
            self.assertEqual(_stats(d)["processed_r"], {"20261101": 2}, "版 2 の記録も同じ月で捨てる")
            self.assertEqual(_view(d)["racers"]["4001"]["c"]["1"], [2, 1, 2, 2])

    def test_view_not_rewritten_when_unchanged(self):
        """中身が同じなら view を書き直さない（updated_at だけの変更で毎回 commit しない）。日が増えた・窓が動いた・無い時は書く"""
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "db", ag.VIEW_FILE)

            def mark():
                v = _view(d)
                v["updated_at"] = "前の回"
                with open(path, "w", encoding="utf-8") as f:
                    json.dump(v, f, ensure_ascii=False)
            _write(d, "results", "20261118", {"results": [_race(1, 1, [1, 2, 3, 4, 5, 6])]})
            ag.run(d, TODAY)
            mark()
            ag.run(d, TODAY)
            self.assertEqual(_view(d)["updated_at"], "前の回", "同じ中身は書かない")
            _write(d, "results", "20261119", {"results": [_race(1, 2, [2, 1, 3, 4, 5, 6])]})
            ag.run(d, TODAY)
            self.assertNotEqual(_view(d)["updated_at"], "前の回", "日が増えたら書く")
            mark()
            ag.run(d, datetime.date(2026, 12, 1))
            self.assertNotEqual(_view(d)["updated_at"], "前の回", "月が変わって窓が動いたら書く")
            os.remove(path)
            ag.run(d, datetime.date(2026, 12, 1))
            self.assertTrue(os.path.exists(path), "無ければ書く")


# ─── 2026-12-05: 上流の過去日で 12 か月を埋める・モーターの入れ替え ─────────────────────────
# 実物: 2026-11-29 の丸亀 (15)・宮島 (17) 24 レースの、上流 (openapi) の行と自前の取得の行（読む欄だけに削ったもの）
FIX = json.load(open(os.path.join(os.path.dirname(__file__), "fixtures", "form_day_20261129.json"), encoding="utf-8"))


def _rows(part, kind):
    v = FIX[part][kind]
    return json.loads(json.dumps(v.get(kind) if isinstance(v, dict) else v))


def _up_day(kind, ymd, zero_sids=()):
    """上流の 1 日分（実物の 11/29 の行を、日付だけ変えたもの）。zero_sids の場はモーター 2 連率を 0 にする（入れ替えた日）。"""
    rows = _rows("upstream", kind)
    for r in rows:
        r["race_date"] = f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:]}"
        if kind == "programs" and r["race_stadium_number"] in zero_sids:
            for b in r["boats"]:
                b["racer_assigned_motor_top_2_percent"] = 0
    return {kind: rows}


class FakeUpstream:
    """上流の過去日のファイル。fail = 500 を返す (種類, 日) か日、missing = 404 の日、zero = {日: 入れ替えた場}"""

    def __init__(self, fail=(), missing=(), zero=None):
        self.fail, self.missing, self.zero, self.calls = set(fail), set(missing), dict(zero or {}), []

    def __call__(self, url):
        parts = url.split("/")
        self.assertions(parts)
        kind, ymd = parts[3], parts[-1][:8]
        self.calls.append((kind, ymd))
        if ymd in self.fail or (kind, ymd) in self.fail:
            return 500, None
        if ymd in self.missing:
            return 404, None
        return 200, json.dumps(_up_day(kind, ymd, self.zero.get(ymd, ())), ensure_ascii=False)

    @staticmethod
    def assertions(parts):
        assert parts[2] == "boatraceopenapi.github.io" and parts[4] == "v2" and parts[-1].endswith(".json"), parts

    def days(self, kind="results"):
        return [y for k, y in self.calls if k == kind]


def _no_sleep(_s):
    return None


class TestUpstreamShape(unittest.TestCase):
    def test_upstream_rows_fold_the_same_as_own_rows(self):
        """同じ 24 レースを、上流の行から畳んでも、自前の取得の行から畳んでも、同じ集計になる"""
        up_r, up_p, up_g = ag.upstream_to_local({"results": _rows("upstream", "results")},
                                                {"previews": _rows("upstream", "previews")},
                                                {"programs": _rows("upstream", "programs")})
        own = _rows("repo", "results")
        for r in own:
            r["_parse_v"] = 2
        a, b = ag._empty_stats(), ag._empty_stats()
        self.assertEqual(ag.fold_day(a, "20261129", up_r, up_p, up_g), 24)
        self.assertEqual(ag.fold_day(b, "20261129", {"results": own}, up_p, up_g), 24)
        self.assertEqual(a["racers"], b["racers"])
        self.assertEqual(a["motors"], b["motors"])
        starts = sum(v[0] for e in a["racers"].values() for m in e["m"].values() for v in m["c"].values())
        self.assertEqual(starts, sum(len(r["boats"]) for r in own), "着順の付かなかった艇は数えない")

    def test_non_finishers_dropped_and_previews_keyed_by_boat(self):
        res = _rows("upstream", "results")
        codes = sorted({b["racer_place_number"] for r in res for b in r["boats"] if b["racer_place_number"] > 6})
        self.assertEqual(codes, [7, 9, 10, 14, 16], "フィクスチャに着外・F・欠場のコードがある")
        r, p, g = ag.upstream_to_local({"results": res}, {"previews": _rows("upstream", "previews")}, {"programs": []})
        self.assertTrue(all(1 <= b["racer_place_number"] <= 6 for x in r["results"] for b in x["boats"]))
        self.assertTrue(all(x["_parse_v"] == 2 for x in r["results"]))
        first = p["races"][0]
        self.assertEqual((first["stadium"], first["race"]), (15, 1))
        self.assertEqual(sorted(first["boats"]), ["1", "2", "3", "4", "5", "6"])
        self.assertEqual(first["boats"]["1"], {"racer_start_timing": -0.07, "racer_exhibition_time": 6.67})
        self.assertEqual(g, {"programs": []})

    def test_exhibition_gap_from_upstream_previews(self):
        up_r, up_p, up_g = ag.upstream_to_local({"results": _rows("upstream", "results")},
                                                {"previews": _rows("upstream", "previews")}, None)
        s = ag._empty_stats()
        ag.fold_day(s, "20261129", up_r, up_p, up_g)
        # 本番 ST と展示 ST の差は、展示 ST が 0 以上の艇だけ（展示でフライングした艇は数えない）
        pv_st = {(x["race_stadium_number"], x["race_number"], b["racer_boat_number"]): b["racer_start_timing"]
                 for x in _rows("upstream", "previews") for b in x["boats"]}
        want = {}
        for x in _rows("upstream", "results"):
            for b in x["boats"]:
                ex = pv_st.get((x["race_stadium_number"], x["race_number"], b["racer_boat_number"]))
                if 1 <= b["racer_place_number"] <= 6 and isinstance(ex, (int, float)) and ex >= 0:
                    w = want.setdefault(str(b["racer_number"]), [0.0, 0])
                    w[0] += b["racer_start_timing"] - ex
                    w[1] += 1
        neg = [k for k, st in pv_st.items() if isinstance(st, (int, float)) and st < 0]
        self.assertTrue(neg, "フィクスチャに展示でフライングした艇がある")
        got = {rid: e["m"]["202611"].get("sz") for rid, e in s["racers"].items()}
        for rid, (dsum, n) in want.items():
            self.assertEqual(got[rid][2], n, rid)
            self.assertAlmostEqual(got[rid][0], round(dsum, 4), places=4)
        self.assertEqual(sum(v[2] for v in got.values() if v), sum(n for _, n in want.values()))


class TestBackfill(unittest.TestCase):
    """窓は 1 か月にして試す（日数を少なくするため）。今日 = 12/10 → 12/01〜12/08（前の日 12/09 は手元に任せる）"""

    def setUp(self):
        self._vm = ag.VIEW_MONTHS
        ag.VIEW_MONTHS = 1

    def tearDown(self):
        ag.VIEW_MONTHS = self._vm

    def test_newest_first_within_window_and_time_budget_then_resume(self):
        with tempfile.TemporaryDirectory() as d:
            up = FakeUpstream()
            out = ag.run(d, datetime.date(2026, 12, 10), fetch=up, backfill_sec=7, clock=lambda: len(up.calls),
                         sleep=_no_sleep)
            self.assertEqual(out["backfill"]["days"], 3)
            self.assertEqual(up.days(), ["20261208", "20261207", "20261206"], "新しい日から")
            w = _view(d)["window"]
            self.assertEqual([w["from"], w["to"]], ["20261206", "20261208"], "後追いの途中: 期間は畳んだ日だけ")
            self.assertEqual(out["backfill"]["left"], 5)
            self.assertEqual(sorted(set(k for k, _ in up.calls)), ["previews", "programs", "results"])
            out2 = ag.run(d, datetime.date(2026, 12, 10), fetch=up, backfill_sec=1000, clock=lambda: len(up.calls),
                          sleep=_no_sleep)
            self.assertEqual(out2["backfill"]["days"], 5)
            self.assertEqual(out2["backfill"]["first"], "20261201")
            self.assertEqual(out2["backfill"]["left"], 0)
            self.assertEqual(sorted(_stats(d)["processed"]),
                             [f"202612{x:02d}" for x in range(1, 9)], "窓の外（11 月）と前の日（12/09）は取らない")
            self.assertEqual(set(_stats(d)["processed"].values()), {24})
            self.assertEqual(len(up.days()), 8, "一度畳んだ日は取り直さない")
            v = _view(d)
            self.assertEqual(v["window"]["days"], 8)
            self.assertEqual([v["window"]["from"], v["window"]["to"]], ["20261201", "20261208"])
            rid = str(_rows("upstream", "results")[0]["boats"][0]["racer_number"])
            self.assertEqual(sum(x[0] for x in v["racers"][rid]["c"].values()),
                             8 * sum(1 for r in _rows("upstream", "results") for b in r["boats"]
                                     if str(b["racer_number"]) == rid and 1 <= b["racer_place_number"] <= 6))
            out3 = ag.run(d, datetime.date(2026, 12, 10), fetch=up, backfill_sec=1000, sleep=_no_sleep)
            self.assertEqual(out3["backfill"]["days"], 0)

    def test_stops_on_error_and_resumes_from_that_day(self):
        for fail in ("20261206", ("previews", "20261206"), ("programs", "20261206")):
            with self.subTest(fail=fail), tempfile.TemporaryDirectory() as d:
                up = FakeUpstream(fail=[fail])
                out = ag.run(d, datetime.date(2026, 12, 10), fetch=up, backfill_sec=1000, sleep=_no_sleep)
                self.assertEqual(sorted(_stats(d)["processed"]), ["20261207", "20261208"], "その日で止める（穴を作らない）")
                self.assertIn("20261206", out["backfill"]["error"])
                kind = fail[0] if isinstance(fail, tuple) else "results"
                self.assertEqual(sum(1 for k, y in up.calls if (k, y) == (kind, "20261206")), 3, "3 回まで取り直す")
                ok = FakeUpstream()
                out2 = ag.run(d, datetime.date(2026, 12, 10), fetch=ok, backfill_sec=1000, sleep=_no_sleep)
                self.assertEqual(ok.days()[0], "20261206")
                self.assertEqual(out2["backfill"]["left"], 0)
                self.assertEqual(len(_stats(d)["processed"]), 8)

    def test_broken_or_empty_response_is_an_error_not_a_day_without_races(self):
        for body, tries in (("<html>メンテナンス中</html>", 1), ("", 3)):
            with self.subTest(body=body), tempfile.TemporaryDirectory() as d:
                calls = []

                def fetch(url):
                    calls.append(url)
                    if "20261206" in url and "/results/" in url:
                        return 200, body
                    return FakeUpstream()(url)
                out = ag.run(d, datetime.date(2026, 12, 10), fetch=fetch, backfill_sec=1000, sleep=_no_sleep)
                self.assertEqual(sorted(_stats(d)["processed"]), ["20261207", "20261208"], "0 件の日として記録しない")
                self.assertIn("20261206", out["backfill"]["error"])
                self.assertEqual(sum(1 for u in calls if "20261206" in u), tries,
                                 "形の違う中身は取り直さない・空の中身は 3 回まで")
                self.assertEqual(out["backfill"]["missing"], [])

    def test_view_period_counts_only_folded_days_in_window(self):
        """view の期間 (window.from / to): 窓の中で 1 件以上畳んだ日の最初と最後（2026-12-06。選手詳細に出す）"""
        ag.VIEW_MONTHS = 12  # このクラスの setUp は 1 か月にしている（tearDown が戻す）
        stats = ag._empty_stats()
        stats["processed"] = {"20251231": 4, "20260101": 0, "20260102": 5, "20261209": 3, "20261210": 0}
        w = ag.build_view(stats, datetime.date(2026, 12, 11))["window"]
        self.assertEqual([w["from"], w["to"], w["days"]], ["20260102", "20261209", 2],
                         "窓の外（2025-12）と 0 件の日（上流に無い日）は期間に入れない")
        w = ag.build_view(ag._empty_stats(), datetime.date(2026, 12, 11))["window"]
        self.assertEqual([w["from"], w["to"], w["days"]], [None, None, 0])

    def test_missing_days_old_recorded_recent_retried(self):
        with tempfile.TemporaryDirectory() as d:
            up = FakeUpstream(missing=["20261215", "20261205"])
            out = ag.run(d, datetime.date(2026, 12, 20), fetch=up, backfill_sec=1000, sleep=_no_sleep)
            p = _stats(d)["processed"]
            self.assertEqual(p["20261205"], 0, "15 日前で上流に無い = 無い日")
            self.assertNotIn("20261215", p, "5 日前で上流に無い = まだ出ていない → 次の回に")
            self.assertEqual(out["backfill"]["missing"], ["20261205"])
            self.assertEqual(out["backfill"]["left"], 1)
            self.assertEqual(sum(1 for k, y in up.calls if y == "20261205"), 1, "404 は取り直さない・他の種類も取らない")
            self.assertEqual(_view(d)["window"]["days"], 16, "0 件の日は数えない（12/01〜12/18 の 18 日 − 2 日）")
            self.assertEqual(_view(d)["window"]["from"], "20261201")

    def test_days_with_own_results_are_not_fetched(self):
        """手元の結果がある日は手元で畳む（番組表は取らない）。選手の版 2 の欄だけを上流の results・previews で足す"""
        with tempfile.TemporaryDirectory() as d:
            _write(d, "results", "20261207", {"results": [_race(1, 1, [1, 2, 3, 4, 5, 6])]})
            up = FakeUpstream()
            ag.run(d, datetime.date(2026, 12, 10), fetch=up, backfill_sec=1000, sleep=_no_sleep)
            self.assertEqual(sorted(k for k, y in up.calls if y == "20261207"), ["previews", "results"])
            s = _stats(d)
            self.assertEqual(s["processed"]["20261207"], 1, "手元の 1 レース")
            self.assertEqual(s["processed_r"]["20261207"], 24, "版 2 の欄は上流の 24 レース")
            self.assertEqual(s["racers"]["4001"]["m"]["202612"], {"c": {"1": [1, 1, 1, 1]}, "kw": {"1": {"1": 1}},
                                                                  "st": [0.15, 1, 0, 0]},
                             "手元の選手（上流の 11/29 には出ていない）に版 2 の欄は足さない")

    def test_time_limit_finishes_the_day_within_grace_else_leaves_it(self):
        """取り始めの上限の後も、取りかけの日は猶予 (BACKFILL_GRACE_SEC = 20) まで続け、過ぎたら畳まずに次の回へ（誤りにしない）"""
        self.assertEqual(ag.BACKFILL_GRACE_SEC, 20)
        for per_call, want in ((9, ["20261208"]), (16, [])):
            with self.subTest(per_call=per_call), tempfile.TemporaryDirectory() as d:
                up = FakeUpstream()
                out = ag.run(d, datetime.date(2026, 12, 10), fetch=up, backfill_sec=10,
                             clock=lambda pc=per_call: pc * len(up.calls), sleep=_no_sleep)
                self.assertEqual(sorted(_stats(d)["processed"]), want)
                self.assertIsNone(out["backfill"]["error"], "時間切れは誤りではない")
                self.assertEqual(out["backfill"]["left"], 8 - len(want))
                self.assertEqual(len(up.calls), 3 if want else 2)

    def test_no_retry_after_time_limit(self):
        for per_call, tries in ((1, 3), (16, 2)):
            with self.subTest(per_call=per_call), tempfile.TemporaryDirectory() as d:
                up = FakeUpstream(fail=["20261208"])
                out = ag.run(d, datetime.date(2026, 12, 10), fetch=up, backfill_sec=10,
                             clock=lambda pc=per_call: pc * len(up.calls), sleep=_no_sleep)
                self.assertEqual(up.calls, [("results", "20261208")] * tries, "上限と猶予を過ぎたら取り直さない")
                self.assertIn("20261208", out["backfill"]["error"])

    def test_local_days_are_written_before_fetching(self):
        """上流の後追いの途中で止められても（scrape_all の時間切れ）、手元で畳んだ日は集計にも view にも書いてある"""
        class Killed(Exception):
            pass

        def fetch(url):
            raise Killed(url)
        with tempfile.TemporaryDirectory() as d:
            _write(d, "results", "20261209", {"results": [_race(1, 1, [1, 2, 3, 4, 5, 6])]})
            with self.assertRaises(Killed):
                ag.run(d, datetime.date(2026, 12, 10), fetch=fetch, backfill_sec=1000, sleep=_no_sleep)
            self.assertEqual(_stats(d)["processed"], {"20261209": 1})
            self.assertEqual(_view(d)["window"]["days"], 1)

    def test_function_default_does_not_fetch(self):
        with tempfile.TemporaryDirectory() as d:
            def boom(url):
                raise AssertionError("取りに行った: " + url)
            out = ag.run(d, datetime.date(2026, 12, 10), fetch=boom)
            self.assertNotIn("backfill", out)

    def test_command_backfills_unless_no_backfill(self):
        seen = []
        real = ag.backfill_upstream

        def spy(stats, today, fetch, budget_sec=0, **kw):
            seen.append(budget_sec)
            return {"days": [], "missing": [], "error": None, "left": 0}
        ag.backfill_upstream = spy
        try:
            with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(io.StringIO()):
                ag.main(["--data", d, "--today", "20261210"])
                ag.main(["--data", d, "--today", "20261210", "--backfill-sec", "30"])
                ag.main(["--data", d, "--today", "20261210", "--no-backfill"])
        finally:
            ag.backfill_upstream = real
        self.assertEqual(seen, [ag.BACKFILL_SEC, 30.0])


def _motor_total(stats, sid):
    return sum(v[0] for mv in stats["motors"].get(sid, {}).values() for v in mv.values())


class TestMotorReplacement(unittest.TestCase):
    def _fold(self, s, ymd, zero=()):
        r, p, g = ag.upstream_to_local(_up_day("results", ymd), _up_day("previews", ymd), _up_day("programs", ymd, zero))
        return ag.fold_day(s, ymd, r, p, g)

    def test_detects_replacement_day(self):
        prog = _up_day("programs", "20261129", zero_sids=(15,))
        self.assertEqual(ag.motor_epoch_venues(prog), {15})
        self.assertEqual(ag.motor_epoch_venues(_up_day("programs", "20261129")), set())
        boats = lambda n, z: {"programs": [{"race_stadium_number": 3, "race_number": 1, "boats": [  # noqa: E731
            {"racer_assigned_motor_number": i + 1, "racer_assigned_motor_top_2_percent": 0 if i < z else 33.3}
            for i in range(n)]}]}
        self.assertEqual(ag.motor_epoch_venues(boats(12, 6)), {3}, "半分で入れ替え")
        self.assertEqual(ag.motor_epoch_venues(boats(12, 5)), set())
        self.assertEqual(ag.motor_epoch_venues(boats(11, 11)), set(), "12 艇未満は見ない")
        odd = boats(13, 13)
        odd["programs"][0]["boats"][0]["racer_assigned_motor_top_2_percent"] = False
        odd["programs"][0]["boats"][1]["racer_assigned_motor_number"] = None
        self.assertEqual(ag.motor_epoch_venues(odd), set(), "数でない値・番号の無い艇は数えない（13 艇のうち 11 艇）")

    def test_in_time_order_replacement_drops_older_motor_numbers(self):
        s = ag._empty_stats()
        self._fold(s, "20261101")
        one = _motor_total(s, "15")
        self.assertGreater(one, 0)
        self._fold(s, "20261110", zero=(15,))
        self.assertEqual(s["motor_epoch"], {"15": "20261110"})
        self.assertEqual(_motor_total(s, "15"), one, "入れ替える前の日（11/01）の分は消える")
        self.assertEqual(_motor_total(s, "17"), 2 * one, "ほかの場はそのまま")
        self._fold(s, "20261113", zero=(15,))   # 同じ入れ替えの後の日（最初の節は 0 のまま）→ 消さない
        self.assertEqual(_motor_total(s, "15"), 2 * one)
        self._fold(s, "20270108", zero=(15,))   # 59 日後 = まだ同じ入れ替え
        self.assertEqual(_motor_total(s, "15"), 3 * one)
        self._fold(s, "20270109", zero=(15,))   # 60 日後 = 次の入れ替え
        self.assertEqual(_motor_total(s, "15"), one)
        self.assertEqual(s["motor_epoch"]["15"], "20270109")

    def test_backfill_order_skips_motor_days_before_replacement(self):
        s = ag._empty_stats()
        self._fold(s, "20261110", zero=(15,))   # いちばん新しい日を先に（手元の日）
        one = _motor_total(s, "15")
        rid = str(next(b["racer_number"] for r in _rows("upstream", "results") if r["race_stadium_number"] == 15
                       for b in r["boats"] if b["racer_place_number"] == 1))
        before = sum(v[0] for m in s["racers"][rid]["m"].values() for v in m["c"].values())
        self._fold(s, "20260801")               # 後追い: 入れ替えより前の日 → モーターは数えない、選手は数える
        self.assertEqual(_motor_total(s, "15"), one)
        self.assertEqual(_motor_total(s, "17"), 2 * one)
        self.assertEqual(sum(v[0] for m in s["racers"][rid]["m"].values() for v in m["c"].values()), 2 * before)
        self.assertEqual(s["motor_last"], "20261110")
        s2 = ag._empty_stats()
        self._fold(s2, "20261110", zero=(15,))
        self._fold(s2, "20261105", zero=(15,))  # 後追いで見つけた、同じ入れ替えの前の日 → 始まりを早めて数える
        self.assertEqual(s2["motor_epoch"]["15"], "20261105")
        self.assertEqual(_motor_total(s2, "15"), 2 * one)
        self._fold(s2, "20260801", zero=(15,))  # 60 日より前の入れ替え → 使わない（数えない）
        self.assertEqual(s2["motor_epoch"]["15"], "20261105")
        self.assertEqual(_motor_total(s2, "15"), 2 * one)
        s3 = ag._empty_stats()
        self._fold(s3, "20261120")              # 手元の日（入れ替えの後）
        self._fold(s3, "20261110", zero=(15,))  # 後追いで初めて見つけた入れ替え → 記録するが、後の日の数字は消さない
        self.assertEqual(s3["motor_epoch"], {"15": "20261110"})
        self.assertEqual(_motor_total(s3, "15"), 2 * one)

    def test_old_ledger_rebuilds_motors_once_from_own_days(self):
        with tempfile.TemporaryDirectory() as d:
            own = _rows("repo", "results")
            for r in own:
                r["_parse_v"] = 2
            for ymd, zero in (("20261101", ()), ("20261103", (15,)), ("20261104", ())):
                _write(d, "results", ymd, {"results": own})
                _write(d, "programs", ymd, _up_day("programs", ymd, zero))
            # 解析版 2 が 9 割に届かない日（手元のファイルが古い取り方のまま）は、作り直しに使わない
            half = json.loads(json.dumps(own))
            for r in half[::2]:
                r.pop("_parse_v")
            _write(d, "results", "20261102", {"results": half})
            _write(d, "programs", "20261102", _up_day("programs", "20261102"))
            old = ag._empty_stats()
            for k in ("motor_v", "motor_epoch", "motor_last"):
                del old[k]
            old["processed"] = {"20261101": 24, "20261102": 12, "20261103": 24, "20261104": 24}
            old["motors"] = {"15": {"999": {"202611": [50, 9, 9, 9]}}}   # 入れ替えを見ずに足した数字
            os.makedirs(os.path.join(d, "db"))
            with open(os.path.join(d, "db", ag.STATS_FILE), "w", encoding="utf-8") as f:
                json.dump(old, f)
            out = ag.run(d, datetime.date(2026, 11, 5))
            self.assertEqual(out["motors_rebuilt_days"], 3)
            s = _stats(d)
            self.assertEqual(s["motor_v"], ag.MOTOR_V)
            self.assertEqual(s["motor_epoch"], {"15": "20261103"})
            self.assertNotIn("999", s["motors"]["15"])
            one = _motor_total(s, "17") // 3
            self.assertEqual(_motor_total(s, "17"), 3 * one, "11/02（解析版 2 が半分の日）は使わない")
            self.assertEqual(_motor_total(s, "15"), 2 * one, "11/03 より前（11/01）の丸亀は数えない")
            self.assertEqual(s["processed"], old["processed"], "畳んだ日はそのまま")
            self.assertEqual(s["racers"], {}, "選手の集計は作り直さない（足し直さない）")
            self.assertNotIn("motors_rebuilt_days", ag.run(d, datetime.date(2026, 11, 5)), "作り直しは 1 回だけ")



# ─── 2026-12-08: 日和式の評価（着順点・コース別 ST・展示タイム 1 位・評価 SS〜C）─────────────────────
def _pv(sid, rno, times, sts=None):
    """展示 1 レース: times = {艇番: 展示タイム}、sts = {艇番: 展示 ST}（既定 0.1）"""
    return {"stadium": sid, "race": rno,
            "boats": {str(bn): {"racer_exhibition_time": t, "racer_start_timing": (sts or {}).get(bn, 0.1)}
                      for bn, t in times.items()}}


class TestV2Fields(unittest.TestCase):
    def test_points_course_st_fastest_exhibition_and_gap(self):
        s = ag._empty_stats()
        res = {"results": [
            _race(1, 1, [1, 2, 3, 4, 5, 6], st={1: 0.10, 2: 0.20}),
            _race(1, 2, [2, 1, 3, 4, 6, 5], course={1: 2, 2: 1}, st={1: 0.14}),  # 前付け: 2 号艇が 1 コース
        ]}
        pv = {"races": [
            _pv(1, 1, {1: 6.70, 2: 6.65, 3: 6.80, 4: 6.75, 5: 6.90, 6: 6.85}),  # 最も速い = 2 号艇（2 着）
            _pv(1, 2, {1: 6.60, 2: 6.60, 3: 6.70, 4: 6.80, 5: 6.90}),           # 同タイムの 1・2 号艇（6 号艇は無い = 5 艇）
        ]}
        self.assertEqual(ag.fold_day(s, "20261118", res, pv, None), 2)

        def m(rid):
            return s["racers"][str(rid)]["m"]["202611"]
        self.assertEqual(m(4001)["pt"], {"1": [10, 1], "2": [8, 1]}, "着順点 [合計, 出走] をコース別に")
        self.assertEqual(m(4002)["pt"], {"2": [8, 1], "1": [10, 1]})
        self.assertEqual(m(4005)["pt"], {"5": [2 + 1, 2]}, "5 着 2 点・6 着 1 点")
        self.assertEqual(m(4006)["pt"], {"6": [1 + 2, 2]})
        self.assertEqual(m(4003)["pt"], {"3": [12, 2]})
        self.assertEqual(m(4001)["sc"], {"1": [0.1, 1], "2": [0.14, 1]}, "本番 ST をコース別に")
        self.assertEqual(m(4002)["sc"], {"2": [0.2, 1], "1": [0.15, 1]})
        self.assertEqual(m(4002)["ex"], [2, 1], "1R は 1 位で 2 着、2R は同タイムの 1 位で 1 着")
        self.assertEqual(m(4001)["ex"], [1, 0])
        self.assertNotIn("ex", m(4003))
        self.assertEqual(m(4002)["sz"], [0.15, 0.15, 2], "本番 ST − 展示 ST")
        sc6, st6 = json.loads(json.dumps(m(4006)["sc"])), list(m(4006)["st"])
        late = _race(1, 3, [1, 2, 3, 4, 5, 6], kinds={6: "L"})
        late["boats"][5]["racer_start_timing"] = 1.2  # 出遅れ (L) の艇に数字の ST があっても数えない
        ag.fold_day(s, "20261118", {"results": [late]}, None, None)
        self.assertEqual(m(4006)["sc"], sc6)
        self.assertEqual(m(4006)["st"], st6[:3] + [st6[3] + 1])

    def test_fastest_exhibition_rules(self):
        f = ag.fastest_exhibition
        five = {str(bn): {"racer_exhibition_time": t} for bn, t in ((1, 6.71), (2, 6.70), (3, 6.8), (4, 6.9), (5, 6.75))}
        self.assertEqual(f(five), {2})
        self.assertEqual(f(dict(five, **{"6": {"racer_exhibition_time": 6.704}})), {2, 6}, "小数 2 桁で同タイム")
        four = {k: v for k, v in five.items() if k != "5"}
        self.assertEqual(f(four), set(), "展示タイムが 5 艇に満たないレースは数えない")
        for v in (0, None, True, "6.5", 10.0, -1):
            self.assertEqual(f(dict(four, **{"5": {"racer_exhibition_time": v}})), set(), repr(v))
        self.assertEqual(f(dict(five, x={"racer_exhibition_time": 6.0})), {2}, "艇番でない鍵は数えない")
        self.assertEqual(f(dict(five, **{"6": None})), {2})
        self.assertEqual(f(None), set())

    def test_parts_add_up_to_all(self):
        """base（手元の日）+ v2（上流）= all。v2 はモーター・入れ替えの記録・ほかの欄に触らない。motors はモーターだけ"""
        def day(part, s=None):
            s = s if s is not None else ag._empty_stats()
            r, p, g = ag.upstream_to_local(_up_day("results", "20261110"), _up_day("previews", "20261110"),
                                           _up_day("programs", "20261110", (15,)))
            ag.fold_day(s, "20261110", r, p, g, part=part)
            return s
        full = day("all")
        split = day("v2", day("base"))
        self.assertEqual(split["racers"], full["racers"])
        for k in ("motors", "motor_epoch", "motor_last"):
            self.assertEqual(split[k], full[k], k)
        self.assertTrue(full["motors"] and full["motor_epoch"])
        v2 = day("v2")
        self.assertEqual((v2["motors"], v2["motor_epoch"], v2["motor_last"]), ({}, {}, ""))
        self.assertEqual({k for e in v2["racers"].values() for mm in e["m"].values() for k in mm}, set(ag.RACER_V2_KEYS))
        self.assertTrue(all("name" not in e for e in v2["racers"].values()))
        base = day("base")
        self.assertFalse({k for e in base["racers"].values() for mm in e["m"].values() for k in mm} & set(ag.RACER_V2_KEYS))
        mot = day("motors")
        self.assertEqual(mot["racers"], {})
        self.assertEqual(mot["motors"], full["motors"])
        with self.assertRaises(ValueError):
            day("racers")


class TestRankLetters(unittest.TestCase):
    def test_letters_by_share_of_better_values(self):
        vals = {str(i): i for i in range(100)}

        def count(g):
            return {k: list(g.values()).count(k) for k in ("SS", "S", "A", "B", "C")}
        hi = ag.rank_letters(vals, True)
        self.assertEqual(count(hi), {"SS": 3, "S": 7, "A": 20, "B": 30, "C": 40}, "上位 3%・10%・30%・60%")
        self.assertEqual([hi[k] for k in ("99", "97", "96", "90", "89", "70", "69", "40", "39", "0")],
                         ["SS", "SS", "S", "S", "A", "A", "B", "B", "C", "C"])
        lo = ag.rank_letters(vals, False)
        self.assertEqual([lo[k] for k in ("0", "2", "3", "99")], ["SS", "SS", "S", "C"], "小さいほど上")
        self.assertEqual(ag.rank_letters({"a": 5, "b": 5, "c": 5, "d": 1}, True),
                         {"a": "SS", "b": "SS", "c": "SS", "d": "C"}, "同じ値は同じ評価（自分より良い値の数で決める）")
        self.assertEqual(ag.rank_letters({"a": 0.1, "b": 0.1, "c": 0.1, "d": 0.2}, False),
                         {"a": "SS", "b": "SS", "c": "SS", "d": "C"}, "小さいほど上でも同じ")
        self.assertEqual(ag.rank_letters({}, True), {})


class TestRankedView(unittest.TestCase):
    TODAY = datetime.date(2026, 12, 11)

    def setUp(self):
        self._min = ag.RANK_MIN_DAYS
        ag.RANK_MIN_DAYS = 3

    def tearDown(self):
        ag.RANK_MIN_DAYS = self._min

    def _stats(self, rdays=3):
        """40 人（i が大きいほど勝率が高い・平均 ST が速い・コース 1 の ST が遅い・ズレが大きい）+ 出走の少ない 4999"""
        s = ag._empty_stats()
        s["processed"] = {f"202612{x:02d}": 10 for x in range(1, 6)}
        s["processed_r"] = {f"202612{x:02d}": 10 for x in range(1, 1 + rdays)}
        n = 40
        for i in range(40):
            s["racers"][str(5000 + i)] = {"m": {"202612": {
                "c": {"1": [n, 0, 0, 0], "3": [n, 0, 0, 0]},
                "pt": {"1": [4 * n + 2 * i, n], "3": [2 * n + (39 - i), n]},
                "sc": {"1": [round((0.10 + i / 1000) * n, 4), n]},
                "st": [round((0.20 - i / 1000) * n, 4), n, 0, 0],
                "sz": [0, round((0.01 + i / 1000) * n, 4), n],
                "ex": [20, i % 20],
            }}}
        s["racers"]["4999"] = {"m": {"202612": {"c": {"1": [5, 5, 5, 5]}, "pt": {"1": [50, 5]}, "sc": {"1": [0.5, 5]},
                                                "st": [0.5, 5, 0, 0], "sz": [0, 0.05, 5], "ex": [3, 3]}}}
        return s

    def test_values_and_letters(self):
        v = ag.build_view(self._stats(), self.TODAY)
        self.assertEqual((v["window"]["ranked"], v["window"]["rank_days"], v["window"]["days"]), (True, 3, 5))
        r = v["racers"]
        top, low = r["5039"], r["5000"]
        self.assertEqual(top["w"], [round((6 * 40 + 39 + 39) / 80, 2), "SS"])
        self.assertEqual([r[str(5000 + i)]["w"][1] for i in (38, 37, 36, 35, 28, 27, 16, 15)],
                         ["SS", "S", "S", "A", "A", "B", "B", "C"])
        self.assertEqual(low["w"][1], "C")
        self.assertEqual(top["cw"], {"1": [round((160 + 78) / 40, 2), "SS"], "3": [2.0, "C"]}, "コースごとに比べる")
        self.assertEqual(low["cw"]["3"], [round((80 + 39) / 40, 2), "SS"])
        self.assertEqual(low["cst"], {"1": [0.1, "SS"]}, "コース別の平均 ST は小さいほど上")
        self.assertEqual(top["cst"], {"1": [0.14, "C"]})
        self.assertEqual((top["sr"], low["sr"]), ("SS", "C"), "平均 ST は小さいほど上")
        self.assertEqual((low["zr"], top["zr"]), ("SS", "C"), "ズレ（絶対値の平均）は小さいほど上")
        self.assertEqual((r["5019"]["ex"], r["5039"]["ex"], r["5018"]["ex"]), ([20, 19, "SS"], [20, 19, "SS"], [20, 18, "S"]))
        self.assertEqual(r["5000"]["ex"], [20, 0, "C"])
        few = r["4999"]
        self.assertEqual(few["w"], [10.0, None], "出走 30 未満: 値は出す・評価は付けない（比べる相手にも入れない）")
        self.assertEqual(few["cw"], {"1": [10.0, None]})
        self.assertEqual(few["cst"], {"1": [0.1, None]})
        self.assertEqual(few["ex"], [3, 3, None])
        self.assertNotIn("sr", few)
        self.assertNotIn("zr", few)

    def test_no_new_fields_until_enough_days(self):
        """版 2 の欄をそろえた日が RANK_MIN_DAYS に満たない間（作り直しの途中）は、勝率などの欄も評価も出さない"""
        s = self._stats(rdays=2)
        s["motors"] = {"1": {"11": {"202612": [30, 10, 20, 25]}}}
        v = ag.build_view(s, self.TODAY)
        self.assertEqual((v["window"]["ranked"], v["window"]["rank_days"]), (False, 2))
        self.assertEqual({k for x in v["racers"].values() for k in x}, {"c", "st", "sz"})
        self.assertEqual(v["motors"]["1"]["11"], [30, 10, 20, 25])
        s["processed_r"]["20251130"] = 10
        self.assertFalse(ag.build_view(s, self.TODAY)["window"]["ranked"], "窓（12 か月）の外の日は数えない")
        s["processed_r"]["20261204"] = 0
        self.assertFalse(ag.build_view(s, self.TODAY)["window"]["ranked"], "0 件の日（上流に無い日）は数えない")
        s["processed_r"]["20261205"] = 9
        self.assertTrue(ag.build_view(s, self.TODAY)["window"]["ranked"])

    def test_motor_rank_since_first_use_within_venue(self):
        s = self._stats()
        s["motors"] = {
            "1": {"11": {"202606": [30, 2, 20, 25], "202612": [10, 1, 5, 8]},   # 初卸から 40 走・2 連 25 = 62.5%（1 着 7.5%）
                  "12": {"202612": [40, 10, 10, 20]},                           # 2 連 25%（1 着 25%）
                  "13": {"202612": [19, 19, 19, 19]},                           # 19 走 → 評価なし
                  "14": {"202605": [40, 40, 40, 40]}},                          # 6 か月の外だけ → 出さないが比べる相手
            "2": {"21": {"202612": [20, 1, 2, 3]}},
        }
        m = ag.build_view(s, self.TODAY)["motors"]
        self.assertEqual(m["1"]["11"], [10, 1, 5, 8, "B"], "数は 6 か月・評価は初卸からの 2 連率（2 番 / 3 台 = 上位 33%）")
        self.assertEqual(m["1"]["12"], [40, 10, 10, 20, "C"])
        self.assertEqual(m["1"]["13"], [19, 19, 19, 19])
        self.assertNotIn("14", m["1"])
        self.assertEqual(m["2"]["21"], [20, 1, 2, 3, "SS"], "場ごとに比べる")


class TestRacerV2Refold(unittest.TestCase):
    """選手の版 2 の欄を上流の過去日で足し直す（窓は 1 か月。今日 = 12/10 → 12/01〜12/08）"""

    TODAY = datetime.date(2026, 12, 10)

    def setUp(self):
        self._vm, self._min = ag.VIEW_MONTHS, ag.RANK_MIN_DAYS
        ag.VIEW_MONTHS = 1
        ag.RANK_MIN_DAYS = 5

    def tearDown(self):
        ag.VIEW_MONTHS, ag.RANK_MIN_DAYS = self._vm, self._min

    def _folded(self, d):
        ag.run(d, self.TODAY, fetch=FakeUpstream(), backfill_sec=1000, sleep=_no_sleep)
        return _stats(d)

    def _save(self, d, stats):
        with open(os.path.join(d, "db", ag.STATS_FILE), "w", encoding="utf-8") as f:
            json.dump(stats, f)

    def test_old_stats_keep_other_fields_and_refold_v2_from_upstream(self):
        with tempfile.TemporaryDirectory() as d:
            ref = self._folded(d)
            self.assertEqual(sorted(ref["processed_r"]), sorted(ref["processed"]))
            old = json.loads(json.dumps(ref))
            del old["racer_v"], old["processed_r"]
            for e in old["racers"].values():
                for m in e["m"].values():
                    for k in ("pt", "sc", "ex"):
                        m.pop(k, None)
                    if "sz" in m:
                        m["sz"] = [9.0, 9.0, 99]  # 手元の previews から足した古い値（消して足し直す）
            self._save(d, old)
            up = FakeUpstream()
            out = ag.run(d, self.TODAY, fetch=up, backfill_sec=1000, sleep=_no_sleep)
            self.assertTrue(out["racer_v2_reset"])
            self.assertEqual(sorted({k for k, _ in up.calls}), ["previews", "results"], "番組表は取らない")
            self.assertEqual(len(up.days()), 8)
            s = _stats(d)
            self.assertEqual(s["racers"], ref["racers"], "版 2 の欄は上流から足し直し、ほかの欄はそのまま")
            for k in ("processed", "motors", "motor_epoch", "motor_last", "processed_r"):
                self.assertEqual(s[k], ref[k], k)
            self.assertEqual(s["racer_v"], ag.RACER_V)
            self.assertTrue(_view(d)["window"]["ranked"])
            up2 = FakeUpstream()
            out2 = ag.run(d, self.TODAY, fetch=up2, backfill_sec=1000, sleep=_no_sleep)
            self.assertNotIn("racer_v2_reset", out2)
            self.assertEqual(up2.calls, [], "足し終えた日は取らない")
            self.assertEqual(_stats(d)["racers"], ref["racers"], "二重に足さない")

    def test_refold_in_steps_ranks_after_enough_days(self):
        with tempfile.TemporaryDirectory() as d:
            ref = self._folded(d)
            old = json.loads(json.dumps(ref))
            old["racer_v"] = 1
            self._save(d, old)
            up = FakeUpstream()
            out = ag.run(d, self.TODAY, fetch=up, backfill_sec=6, clock=lambda: len(up.calls), sleep=_no_sleep)
            self.assertEqual((out["backfill"]["days"], out["backfill"]["left"]), (3, 5), "1 日 2 件ずつ取る")
            v = _view(d)
            self.assertEqual((v["window"]["ranked"], v["window"]["rank_days"], v["window"]["days"]), (False, 3, 8))
            self.assertFalse(any("w" in x or "cw" in x for x in v["racers"].values()), "途中は勝率などを出さない")
            self.assertTrue(any(m.get("pt") for e in _stats(d)["racers"].values() for m in e["m"].values()))
            out2 = ag.run(d, self.TODAY, fetch=FakeUpstream(), backfill_sec=1000, sleep=_no_sleep)
            self.assertEqual(out2["backfill"]["days"], 5)
            v = _view(d)
            self.assertTrue(v["window"]["ranked"])
            # 勝率 = 着順点 ÷ 出走（どの日も同じ 11/29 の行 → 1 日分と同じ値）
            rid = str(_rows("upstream", "results")[0]["boats"][0]["racer_number"])
            fin = [b["racer_place_number"] for r in _rows("upstream", "results") for b in r["boats"]
                   if str(b["racer_number"]) == rid and 1 <= b["racer_place_number"] <= 6]
            self.assertEqual(v["racers"][rid]["w"][0], round(sum(ag.PLACE_POINTS[x] for x in fin) / len(fin), 2))
            self.assertEqual(_stats(d)["racers"], ref["racers"])

    def test_local_day_gets_v2_fields_from_upstream_two_days_later(self):
        with tempfile.TemporaryDirectory() as d:
            own = _rows("repo", "results")
            for r in own:
                r["_parse_v"] = 2
            _write(d, "results", "20261209", {"results": own})
            up = FakeUpstream()
            ag.run(d, self.TODAY, fetch=up, backfill_sec=1000, sleep=_no_sleep)
            s = _stats(d)
            self.assertEqual(s["processed"]["20261209"], 24)
            self.assertNotIn("20261209", s["processed_r"], "前の日は、ほかの欄だけ（版 2 の欄は 2 日前から）")
            self.assertNotIn("20261209", up.days())
            up = FakeUpstream()
            ag.run(d, datetime.date(2026, 12, 11), fetch=up, backfill_sec=1000, sleep=_no_sleep)
            self.assertEqual(sorted(k for k, y in up.calls if y == "20261209"), ["previews", "results"])
            s = _stats(d)
            self.assertEqual(s["processed"]["20261209"], 24, "ほかの欄は足し直さない")
            self.assertEqual(s["processed_r"]["20261209"], 24)
            full = ag._empty_stats()
            for y in sorted(s["processed"], reverse=True):
                r, p, g = ag.upstream_to_local(_up_day("results", y), _up_day("previews", y), None)
                ag.fold_day(full, y, r, p, g, part="v2")
            pick = {rid: {mk: {k: m[k] for k in ag.RACER_V2_KEYS if k in m} for mk, m in e["m"].items()}
                    for rid, e in s["racers"].items()}
            want = {rid: {mk: dict(m) for mk, m in e["m"].items()} for rid, e in full["racers"].items()}
            self.assertEqual(pick, want, "版 2 の欄は上流の行だけから")

    def test_ledger_outside_processed_resets_v2_fields(self):
        with tempfile.TemporaryDirectory() as d:
            ref = self._folded(d)
            bad = json.loads(json.dumps(ref))
            bad["processed_r"]["20261130"] = 24  # processed に無い日（あり得ない記録）→ 版 2 の欄を作り直す
            for e in bad["racers"].values():
                for m in e["m"].values():
                    if "pt" in m:
                        for v in m["pt"].values():
                            v[0] += 1000
            self._save(d, bad)
            out = ag.run(d, self.TODAY, fetch=FakeUpstream(), backfill_sec=1000, sleep=_no_sleep)
            self.assertTrue(out["racer_v2_reset"])
            s = _stats(d)
            self.assertEqual(s["racers"], ref["racers"])
            self.assertEqual(s["processed_r"], ref["processed_r"])


    def test_v2_fields_kept_only_inside_view_window(self):
        """窓（ここでは 1 か月 = 12 月）の外の月からは版 2 の欄と processed_r を消す（ほかの欄は 24 か月残す）"""
        with tempfile.TemporaryDirectory() as d:
            ref = self._folded(d)
            st = json.loads(json.dumps(ref))
            rid = next(iter(st["racers"]))
            st["racers"][rid]["m"]["202611"] = {"c": {"1": [1, 1, 1, 1]}, "pt": {"1": [10, 1]}, "sz": [0.1, 0.1, 1]}
            st["racers"]["9999"] = {"m": {"202611": {"pt": {"1": [10, 1]}}}}
            st["processed"]["20261130"] = 1
            st["processed_r"]["20261130"] = 1
            self._save(d, st)
            out = ag.run(d, self.TODAY, fetch=FakeUpstream(), backfill_sec=1000, sleep=_no_sleep)
            self.assertNotIn("racer_v2_reset", out)
            s = _stats(d)
            self.assertEqual(s["racers"][rid]["m"]["202611"], {"c": {"1": [1, 1, 1, 1]}})
            self.assertNotIn("9999", s["racers"], "版 2 の欄しか無い月・選手は消える")
            self.assertEqual(s["processed"]["20261130"], 1)
            self.assertNotIn("20261130", s["processed_r"])
            self.assertEqual(s["processed_r"], ref["processed_r"])
            self.assertEqual(s["racers"][rid]["m"]["202612"], ref["racers"][rid]["m"]["202612"], "窓の中はそのまま")


if __name__ == "__main__":
    unittest.main()
