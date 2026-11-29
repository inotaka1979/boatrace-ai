"""欠場の印（取得スクリプト側）

2026-11-29 の利用者の報告「選手が欠場となった場合でも予想に欠場になった選手が入っている」。
欠場の艇は、公式の出走表・直前情報のページで tbody の class に is-miss が付く。取得スクリプトはこれを見ておらず、
直前情報の読み取りは欠場の艇にも進入 = 枠番を入れていた（1 号艇が欠場だと、1 号艇と 2 号艇の両方が「進入 1」）。

  - scrape_programs.parse_racelist_program: 欠場の艇に racer_absent（欠場の時だけ）
  - scrape_previews.parse_beforeinfo: 欠場の艇に absent、進入は None
  - scrape_previews.scrape_race / backfill_archive._preview_for: data/previews とアーカイブに racer_absent

フィクスチャは実ページ（2026-11-29。3 レースとも公式で欠場を確認済み）と、同じレースの本番の応答
（absent_races.json。アプリ側 test_absent_boats.js・Worker 側 test_absent_worker.mjs と共通）。

  python3 -m unittest scripts.tests.test_absent_scrapers -v
"""
import asyncio
import json
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import backfill_archive as bf  # noqa: E402
import scrape_previews as sp  # noqa: E402
import scrape_programs as sg  # noqa: E402

FIX = os.path.join(os.path.dirname(__file__), "fixtures")


def _read(name):
    with open(os.path.join(FIX, name), encoding="utf-8") as f:
        return f.read()


PAGES = {
    (14, 12): _read("beforeinfo_naruto_R12_absent1.html"),
    (17, 8): _read("beforeinfo_miyajima_R08_absent2.html"),
    (20, 8): _read("beforeinfo_wakamatsu_R08_absent6.html"),
}
PAGE_NORMAL = _read("beforeinfo_naruto_R01.html")        # 6 艇そろい（2026-11-27 鳴門 1R）
PAGE_PRE = _read("beforeinfo_kiryu_R12_pre.html")        # 展示の前（2026-11-27 桐生 12R）
RACELIST = _read("racelist_naruto_R12_absent1.html")     # 出走表（鳴門 12R。1 号艇が欠場）
AB = json.loads(_read("absent_races.json"))
RACES = {(r["sid"], r["rno"]): r for r in AB["races"]}


def _row(rows, sid, rno):
    for r in rows:
        if r["race_stadium_number"] == sid and r["race_number"] == rno:
            return r
    return None


class TestRacelist(unittest.TestCase):
    """出走表（番組表の取得）"""

    def test_absent_boat_is_flagged(self):
        row = sg.parse_racelist_program(RACELIST, 14, 12, "20261129")
        self.assertEqual(len(row["boats"]), 6)
        flags = {b["racer_boat_number"]: b.get("racer_absent") for b in row["boats"]}
        self.assertEqual(flags, {1: True, 2: None, 3: None, 4: None, 5: None, 6: None})
        # 欠場の時だけ欄を付ける（出走する艇の行は、これまでと同じ欄だけ）
        for b in row["boats"][1:]:
            self.assertNotIn("racer_absent", b)
        self.assertEqual(row["boats"][0]["racer_name"], "黒野 元基")
        self.assertEqual(row["boats"][0]["racer_number"], 4960)

    def test_same_row_as_production_except_the_flag(self):
        """本番の Worker が配っていた行（同じページを取ったもの。欠場の印を読む前）と、印以外は同じ。"""
        got = sg.parse_racelist_program(RACELIST, 14, 12, "20261129")
        want = _row(AB["programs"], 14, 12)
        self.assertNotIn("racer_absent", want["boats"][0])
        got["boats"][0].pop("racer_absent")
        self.assertEqual(got, want)

    def test_pages_without_absence_have_no_flag(self):
        # is-miss を外したページ（= 欠場の無い出走表）では、どの艇にも欄が無い
        html = RACELIST.replace('class="is-miss is-fs12"', 'class=" is-fs12"')
        self.assertNotIn('class="is-miss', html)
        row = sg.parse_racelist_program(html, 14, 12, "20261129")
        self.assertEqual(len(row["boats"]), 6)
        for b in row["boats"]:
            self.assertNotIn("racer_absent", b)

    def test_flag_goes_to_the_boat_whose_tbody_has_the_mark(self):
        """印の付いた tbody の艇だけに付ける（1 号艇以外が欠場のページ。実ページの印を 4 号艇・6 号艇へ移したもの）。"""
        base = RACELIST.replace('class="is-miss is-fs12"', 'class=" is-fs12"')
        self.assertEqual(base.count('<tbody class=" is-fs12"'), 6)
        for miss in ([4], [6], [2, 5]):
            parts = base.split('<tbody class=" is-fs12"')
            html = parts[0]
            for i, part in enumerate(parts[1:], start=1):
                html += ('<tbody class="is-miss is-fs12"' if i in miss else '<tbody class=" is-fs12"') + part
            row = sg.parse_racelist_program(html, 14, 12, "20261129")
            got = [b["racer_boat_number"] for b in row["boats"] if b.get("racer_absent")]
            self.assertEqual(got, miss)
            self.assertEqual([b["racer_boat_number"] for b in row["boats"]], [1, 2, 3, 4, 5, 6])

    def test_class_order_and_lookalikes(self):
        for cls, want in (("is-fs12 is-miss", True), ("is-miss is-fs12", True),
                          ("is-fs12 is-missing", None), ("is-fs12 xis-miss", None), ("is-fs12", None)):
            html = RACELIST.replace('class="is-miss is-fs12"', 'class="%s"' % cls)
            row = sg.parse_racelist_program(html, 14, 12, "20261129")
            self.assertEqual(row["boats"][0].get("racer_absent"), want, cls)


class TestBeforeinfo(unittest.TestCase):
    """直前情報（展示の取得）"""

    def test_absent_boat_has_no_course(self):
        for key, html in PAGES.items():
            race = RACES[key]
            boats = sp.parse_beforeinfo(html)
            self.assertEqual(sorted(boats), [1, 2, 3, 4, 5, 6])
            ab = race["absent"][0]
            self.assertIs(boats[ab].get("absent"), True, race["name"])
            self.assertIsNone(boats[ab]["course"])
            self.assertIsNone(boats[ab]["start_timing"])
            self.assertEqual(boats[ab]["exhibition_time"], 0.0)
            for bn, course in race["courses"].items():
                b = boats[int(bn)]
                self.assertEqual(b["course"], course, "%s %s 号艇" % (race["name"], bn))
                self.assertNotIn("absent", b)
                self.assertGreater(b["exhibition_time"], 0)
            # 同じ進入の艇が 2 つ無い（直す前は、欠場の艇にも枠番が入って重なっていた）
            courses = sorted(b["course"] for b in boats.values() if b["course"] is not None)
            self.assertEqual(courses, [1, 2, 3, 4, 5])

    def test_runners_match_upstream_rows(self):
        """出走する 5 艇の値は、上流 (openapi) が同じページから読んだ値と一致する。"""
        for key in ((14, 12), (17, 8)):
            boats = sp.parse_beforeinfo(PAGES[key])
            up = _row(AB["previews_upstream"], *key)
            for ub in up["boats"]:
                b = boats[ub["racer_boat_number"]]
                self.assertEqual(b["exhibition_time"], ub["racer_exhibition_time"])
                self.assertEqual(b["course"], ub["racer_course_number"])
                self.assertEqual(b["start_timing"], ub["racer_start_timing"])

    def test_runners_match_the_old_worker_row(self):
        """若松 8R（上流に展示が無い場）: 修正前の Worker が読んだ行と、出走する 5 艇の値は同じ。欠場の艇の進入だけ違う。"""
        boats = sp.parse_beforeinfo(PAGES[(20, 8)])
        old = _row(AB["previews_worker_old"], 20, 8)["boats"]
        for bn in (1, 2, 3, 4, 5):
            self.assertEqual(boats[bn]["exhibition_time"], old[str(bn)]["racer_exhibition_time"])
            self.assertEqual(boats[bn]["course"], old[str(bn)]["racer_course_number"])
            self.assertEqual(boats[bn]["start_timing"], old[str(bn)]["racer_start_timing"])
        self.assertEqual(old["6"]["racer_course_number"], 6, "修正前は欠場の艇にも枠番が入っていた")
        self.assertIsNone(boats[6]["course"])

    def test_normal_page_is_unchanged(self):
        boats = sp.parse_beforeinfo(PAGE_NORMAL)
        self.assertEqual([boats[n]["course"] for n in range(1, 7)], [1, 2, 3, 4, 5, 6])
        for b in boats.values():
            self.assertNotIn("absent", b)
        self.assertIsNone(sp.parse_beforeinfo(PAGE_PRE))

    def test_lookalike_classes_are_not_absence(self):
        for cls, want in (("is-fs12 is-miss", True), ("is-miss is-fs12", True),
                          ("is-fs12 is-missing", False), ("is-fs12 xis-miss", False), ("is-fs12 is-miss2", False)):
            boats = sp.parse_beforeinfo(PAGES[(14, 12)].replace('class="is-fs12 is-miss"', 'class="%s"' % cls))
            self.assertEqual(bool(boats[1].get("absent")), want, cls)
            self.assertEqual(boats[1]["course"], None if want else 1, cls)

    def test_boat_missing_from_start_exhibition_without_the_mark_keeps_the_frame(self):
        """欠場の印の無い艇は、スタート展示の表に無くても従来どおり進入 = 枠番。"""
        boats = sp.parse_beforeinfo(PAGES[(14, 12)].replace("is-fs12 is-miss", "is-fs12 "))
        self.assertEqual(boats[1]["course"], 1)
        self.assertNotIn("absent", boats[1])


def _run_scrape_race(html, sid, rno):
    async def go():
        async def fake_fetch(session, url, limiter, retries=2):
            return html
        with mock.patch.object(sp, "fetch_with_retry", fake_fetch):
            return await sp.scrape_race(None, None, sid, rno, "20261129", sp.RaceAction.FETCH_EXHIBITION, None)
    return asyncio.run(go())


class TestOutputs(unittest.TestCase):
    """data/previews（アプリが読む）と、過去日のアーカイブ"""

    def test_scrape_race_writes_the_flag_only_on_the_absent_boat(self):
        for key, html in PAGES.items():
            race = RACES[key]
            d = _run_scrape_race(html, *key)
            ab = str(race["absent"][0])
            self.assertEqual(sorted(d["boats"]), ["1", "2", "3", "4", "5", "6"])
            self.assertIs(d["boats"][ab]["racer_absent"], True, race["name"])
            self.assertIsNone(d["boats"][ab]["racer_course_number"])
            for bn, course in race["courses"].items():
                self.assertNotIn("racer_absent", d["boats"][bn])
                self.assertEqual(d["boats"][bn]["racer_course_number"], course)
            json.dumps(d)  # そのまま JSON に書ける

    def test_scrape_race_normal_page_has_no_flag(self):
        d = _run_scrape_race(PAGE_NORMAL, 14, 1)
        self.assertEqual(len(d["boats"]), 6)
        for b in d["boats"].values():
            self.assertNotIn("racer_absent", b)

    def test_backfill_archive_keeps_the_flag(self):
        class F:
            def get(self, url):
                return PAGES[(17, 8)]
        got = bf._preview_for(F(), 17, 8, "20261129")
        self.assertIs(got["boats"]["2"]["racer_absent"], True)
        self.assertIsNone(got["boats"]["2"]["racer_course_number"])
        for bn in ("1", "3", "4", "5", "6"):
            self.assertNotIn("racer_absent", got["boats"][bn])
        self.assertEqual([got["boats"][bn]["racer_course_number"] for bn in ("1", "3", "4", "5", "6")], [1, 2, 3, 4, 5])

    def test_same_fields_as_the_worker_writes(self):
        """アプリが読む欄の名前は、Worker が previews に書く名前と同じ (racer_absent)。"""
        with open(os.path.join(os.path.dirname(__file__), "..", "..", "cloudflare-worker", "worker.js"), encoding="utf-8") as f:
            worker = f.read()
        self.assertIn("racer_absent = true", worker)
        with open(os.path.join(os.path.dirname(__file__), "..", "..", "src", "analysis", "score_helpers.js"), encoding="utf-8") as f:
            helpers = f.read()
        self.assertIn(".racer_absent", helpers)
        d = _run_scrape_race(PAGES[(14, 12)], 14, 12)
        self.assertIn("racer_absent", d["boats"]["1"])


if __name__ == "__main__":
    unittest.main()
