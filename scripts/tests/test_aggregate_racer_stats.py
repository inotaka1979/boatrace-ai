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
        with tempfile.TemporaryDirectory() as d:
            _write(d, "results", "20261118", {"results": [
                _race(1, 1, [1, 2, 3, 4, 5, 6], st={1: 0.12}, kinds={5: "F", 6: "L"}),
            ]})
            _write(d, "previews", "20261118", {"races": [
                {"stadium": 1, "race": 1, "boats": {"1": {"racer_start_timing": 0.05}}},
            ]})
            ag.run(d, TODAY)
            r = _stats(d)["racers"]
            self.assertEqual(r["4001"]["m"]["202611"]["st"], [0.12, 1, 0, 0])
            self.assertEqual(r["4001"]["m"]["202611"]["sz"], [0.07, 0.07, 1])
            self.assertEqual(r["4005"]["m"]["202611"]["st"], [0, 0, 1, 0], "F は合計に入れず回数だけ")
            self.assertEqual(r["4006"]["m"]["202611"]["st"], [0, 0, 0, 1])
            self.assertEqual(_view(d)["racers"]["4001"]["sz"], [0.07, 0.07, 1])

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
            with open(os.path.join(d, "db", ag.STATS_FILE), "w", encoding="utf-8") as f:
                json.dump(old, f)
            ag.run(d, TODAY)
            months = set(_stats(d)["racers"]["4001"]["m"])
            self.assertEqual(months, {"202501", "202611"})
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
        self.assertEqual(first["boats"]["1"], {"racer_start_timing": -0.07})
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
        with tempfile.TemporaryDirectory() as d:
            _write(d, "results", "20261207", {"results": [_race(1, 1, [1, 2, 3, 4, 5, 6])]})
            up = FakeUpstream()
            ag.run(d, datetime.date(2026, 12, 10), fetch=up, backfill_sec=1000, sleep=_no_sleep)
            self.assertNotIn("20261207", up.days())
            self.assertEqual(_stats(d)["processed"]["20261207"], 1)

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


if __name__ == "__main__":
    unittest.main()
