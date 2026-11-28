"""公式(boatrace.jp)出走表パーサ scrape_programs.parse_racelist_program の回帰テスト。

採取済み `data/schedule/_debug_racelist.html`（2026-06-27 桐生 1R）で全フィールドの
期待値一致を固定する。boatrace.jp の HTML 構造変更を CI で検知し、予測エンジンへ
silent に壊れた値が流れ込むのを防ぐのが目的。

bs4 が無い環境（CI gate は requirements を入れない）では skip する。

実行:
    python3 -m unittest scripts.tests.test_programs_parse
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))

try:
    import scrape_programs as P  # noqa: E402
    _HAVE_DEPS = True
except Exception:  # bs4 未インストール等
    _HAVE_DEPS = False

_HTML_PATH = os.path.join(
    os.path.dirname(__file__), '..', '..', 'data', 'schedule', '_debug_racelist.html'
)


@unittest.skipUnless(_HAVE_DEPS and os.path.exists(_HTML_PATH), 'bs4 or sample HTML missing')
class TestProgramsParse(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(_HTML_PATH, encoding='utf-8') as f:
            html = f.read()
        cls.prg = P.parse_racelist_program(html, 1, 1, '20260627')

    def test_race_metadata(self):
        p = self.prg
        self.assertIsNotNone(p)
        self.assertEqual(p['race_stadium_number'], 1)
        self.assertEqual(p['race_number'], 1)
        self.assertEqual(p['race_date'], '2026-06-27')
        self.assertEqual(p['race_title'], 'サッポロビールカップ')
        self.assertEqual(p['race_grade_number'], 4)  # G3
        # 2026-11-29: レース名と距離（見出し「予選　　　　　1800m」）。上流 (openapi) と同じ欄名
        self.assertEqual(p['race_subtitle'], '予選')
        self.assertEqual(p['race_distance'], 1800)
        # 桐生(ナイター) 1R 締切 15:28
        self.assertEqual(p['race_closed_at'], '2026-06-27 15:28:00')

    def test_six_boats(self):
        self.assertEqual(len(self.prg['boats']), 6)
        wakus = [b['racer_boat_number'] for b in self.prg['boats']]
        self.assertEqual(wakus, [1, 2, 3, 4, 5, 6])

    def test_boat1_all_fields(self):
        b = self.prg['boats'][0]
        self.assertEqual(b['racer_number'], 3947)
        self.assertEqual(b['racer_name'], '寺本 昇平')
        self.assertEqual(b['racer_class_number'], 3)  # B1
        self.assertEqual(b['racer_branch_name'], '群馬')
        self.assertEqual(b['racer_birthplace'], '神奈川')
        self.assertEqual(b['racer_age'], 50)
        self.assertEqual(b['racer_weight'], 50.0)
        self.assertEqual(b['racer_flying_count'], 0)
        self.assertEqual(b['racer_late_count'], 0)
        self.assertEqual(b['racer_average_start_timing'], 0.17)
        self.assertEqual(b['racer_national_top_1_percent'], 4.36)
        self.assertEqual(b['racer_national_top_2_percent'], 15.69)
        self.assertEqual(b['racer_national_top_3_percent'], 37.25)
        self.assertEqual(b['racer_local_top_1_percent'], 5.33)
        self.assertEqual(b['racer_local_top_2_percent'], 30.95)
        self.assertEqual(b['racer_local_top_3_percent'], 52.38)
        self.assertEqual(b['racer_assigned_motor_number'], 44)
        self.assertEqual(b['racer_assigned_motor_top_2_percent'], 28.45)
        self.assertEqual(b['racer_assigned_motor_top_3_percent'], 44.83)
        self.assertEqual(b['racer_assigned_boat_number'], 43)
        self.assertEqual(b['racer_assigned_boat_top_2_percent'], 27.78)
        self.assertEqual(b['racer_assigned_boat_top_3_percent'], 42.86)

    def test_class_numbers(self):
        # 級別: 1=寺本(B1=3) ... 4=鈴木(A2=2) 5=北村(A1=1) 6=永井(A1=1)
        classes = [b['racer_class_number'] for b in self.prg['boats']]
        self.assertEqual(classes, [3, 3, 3, 2, 1, 1])

    def test_validate_passes(self):
        self.assertTrue(P._validate(self.prg))

    def test_validate_rejects_garbage(self):
        bad = {'boats': [{'racer_boat_number': 9, 'racer_number': 0,
                          'racer_national_top_1_percent': 0,
                          'racer_national_top_2_percent': 0}]}
        self.assertFalse(P._validate(bad))

_TITLES_PATH = os.path.join(os.path.dirname(__file__), 'fixtures', 'racelist_titles.json')


def _soup(html):
    from bs4 import BeautifulSoup
    return BeautifulSoup(html, 'html.parser')


def _h3(inner):
    return ('<div class="title16__add2020"><h3 class="title16_titleDetail__add2020">' + inner
            + '</h3><div class="title16_titleLabels__add2020"></div></div>')


@unittest.skipUnless(_HAVE_DEPS, 'bs4 missing')
class TestRaceName(unittest.TestCase):
    """レース名（予選 / 一般 / 準優勝戦 / 優勝戦 / ドリーム戦 …）と距離（2026-11-29）。

    ユーザー報告「レースが一般戦なのか優勝戦なのかとかがわからない」。自前の番組表にレース名の欄が無かった。
    """

    def test_real_headings(self):
        import json

        with open(_TITLES_PATH, encoding='utf-8') as f:
            pages = json.load(f)['pages']
        self.assertGreaterEqual(len(pages), 6)
        seen = set()
        for pg in pages:
            name, dist = P._race_name_and_distance(_soup(pg['html']))
            self.assertEqual((name, dist), (pg['race_subtitle'], pg['race_distance']), pg['page'])
            self.assertNotIn('\u3000', name, '幅をそろえる全角空白を残さない')
            seen.add(name)
        # 「８っぴータイム」は全角の数字のまま（半角にそろえるのは表示側: src/reporting/race_name.js）
        self.assertEqual(seen, {'優勝戦', '朝トク一般', 'ドリーム戦', '８っぴータイム'})

    def test_name_keeps_its_characters(self):
        # レース名の文字はページのまま（全角英数を半角にしない）。間の空白は 1 つにまとめる
        name, dist = P._race_name_and_distance(_soup(_h3('\n\t\tＧ２レディース\u3000優勝戦\u3000\n\t\t1800m\n\t')))
        self.assertEqual((name, dist), ('Ｇ２レディース 優勝戦', 1800))

    def test_other_distances_and_full_width_digits(self):
        self.assertEqual(P._race_name_and_distance(_soup(_h3('一般\u3000\u3000\n1200m'))), ('一般', 1200))
        self.assertEqual(P._race_name_and_distance(_soup(_h3('予選\u3000\n１８００ｍ'))), ('予選', 1800))
        self.assertEqual(P._race_name_and_distance(_soup(_h3('予選 1800 m '))), ('予選', 1800))

    def test_missing_parts(self):
        self.assertEqual(P._race_name_and_distance(_soup(_h3('準優勝戦\u3000\u3000'))), ('準優勝戦', 0), '距離が無い')
        self.assertEqual(P._race_name_and_distance(_soup(_h3('\n\t1800m\n'))), ('', 1800), 'レース名が無い')
        self.assertEqual(P._race_name_and_distance(_soup(_h3(''))), ('', 0))
        self.assertEqual(P._race_name_and_distance(_soup('<div>見出しなし</div>')), ('', 0))
        # 距離に見える語がレース名の途中にあっても、末尾の距離だけを外す
        self.assertEqual(P._race_name_and_distance(_soup(_h3('1800mチャレンジ\u3000\n1800m'))), ('1800mチャレンジ', 1800))

    def test_written_row_matches_the_shared_fixture(self):
        # 表示側のテスト (test_race_name.js) が読む行と、取得側が実際に作る行を同じものに保つ
        import json

        with open(os.path.join(os.path.dirname(__file__), 'fixtures', 'program_row_official.json'), encoding='utf-8') as f:
            want = json.load(f)['row']
        with open(_HTML_PATH, encoding='utf-8') as f:
            got = P.parse_racelist_program(f.read(), 1, 1, '20260627')
        self.assertEqual(json.loads(json.dumps(got)), want)
        self.assertEqual(want['race_subtitle'], '予選')

    def test_program_always_has_both_keys(self):
        # 見出しを読めないページでも欄は出す（"" と None）。番組表そのものは取れる
        with open(_HTML_PATH, encoding='utf-8') as f:
            html = f.read()
        self.assertIn('title16_titleDetail__add2020', html)
        broken = html.replace('title16_titleDetail__add2020', 'title16_renamed')
        p = P.parse_racelist_program(broken, 1, 1, '20260627')
        self.assertIsNotNone(p)
        self.assertEqual((p['race_subtitle'], p['race_distance']), ('', None))
        self.assertEqual(len(p['boats']), 6)
        self.assertTrue(P._validate(p))

@unittest.skipUnless(_HAVE_DEPS, 'bs4 missing')
class TestWrittenRows(unittest.TestCase):
    """main が書く行は、どの出どころでもレース名と距離の欄を持つ（2026-11-29）。

    scrape_all は「欄の無い行 = 欄を足す前に取った分」と見て番組表を取り直す。欄の無い行を書くと毎回取り直しになる。
    """

    def setUp(self):
        import tempfile

        self.tmp = tempfile.mkdtemp()
        self._orig = (P.OUTPUT, P._fetch_openapi_today, P._venues_from_schedule, P.fetch_text)
        P.OUTPUT = os.path.join(self.tmp, 'programs', 'today.json')
        with open(_HTML_PATH, encoding='utf-8') as f:
            self.html = f.read()

    def tearDown(self):
        import shutil

        P.OUTPUT, P._fetch_openapi_today, P._venues_from_schedule, P.fetch_text = self._orig
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _run(self, upstream_rows, pages):
        """upstream_rows: {(sid, rno): row}、pages: {(sid, rno): html}（無いページは取得失敗）"""
        import json
        import re
        from datetime import datetime

        today = datetime.now(P.JST).strftime('%Y%m%d')
        # 上流が読めない・今日の分でない時、本物は (None, {}) を返す
        P._fetch_openapi_today = lambda: (today, dict(upstream_rows)) if upstream_rows else (None, {})
        P._venues_from_schedule = lambda date_iso: []

        def fake_fetch(url, timeout=12, retries=1):
            m = re.search(r'rno=(\d+)&jcd=(\d+)', url)
            key = (int(m.group(2)), int(m.group(1)))
            if key not in pages:
                raise RuntimeError('fetch failed')
            return pages[key]

        P.fetch_text = fake_fetch
        self.assertEqual(P.main(), 0)
        with open(P.OUTPUT, encoding='utf-8') as f:
            return json.load(f)

    @staticmethod
    def _upstream(sid, rno, **extra):
        row = {'race_stadium_number': sid, 'race_number': rno, 'race_closed_at': '2026-06-27 15:17:00',
               'race_title': '上流の開催名', 'race_grade_number': 5,
               'boats': [{'racer_boat_number': 1, 'racer_number': 4444, 'racer_name': '上流 太郎'}]}
        row.update(extra)
        return row

    def test_official_rows_carry_the_race_name(self):
        out = self._run({(1, 1): self._upstream(1, 1, race_subtitle='上流の名前', race_distance=1800)},
                        {(1, 1): self.html})
        self.assertEqual(len(out['programs']), 1)
        row = out['programs'][0]
        self.assertEqual(row['race_title'], 'サッポロビールカップ', '公式ページから読めた行を使う')
        self.assertEqual((row['race_subtitle'], row['race_distance']), ('予選', 1800))

    def test_backfilled_upstream_rows_keep_their_name(self):
        out = self._run({(1, 1): self._upstream(1, 1, race_subtitle='優勝戦', race_distance=1800)}, {})
        row = out['programs'][0]
        self.assertEqual(row['race_title'], '上流の開催名', '公式ページを取れなかったレースは上流の行')
        self.assertEqual((row['race_subtitle'], row['race_distance']), ('優勝戦', 1800))

    def test_backfilled_rows_without_the_field_get_it(self):
        out = self._run({(1, 1): self._upstream(1, 1), (1, 2): self._upstream(1, 2)}, {(1, 1): self.html})
        rows = {r['race_number']: r for r in out['programs']}
        self.assertEqual(sorted(rows), [1, 2])
        self.assertEqual(rows[1]['race_subtitle'], '予選')
        self.assertIn('race_subtitle', rows[2])
        self.assertIn('race_distance', rows[2])
        self.assertEqual((rows[2]['race_subtitle'], rows[2]['race_distance']), ('', None))

    # ── 同じ日の取り直し: 今回取れなかったレースの行を消さない ──────────────────────────
    def _existing(self, rows, race_date=None):
        import json
        from datetime import datetime

        os.makedirs(os.path.dirname(P.OUTPUT), exist_ok=True)
        with open(P.OUTPUT, 'w', encoding='utf-8') as f:
            json.dump({'updated_at': 'x', 'race_date': race_date or datetime.now(P.JST).date().isoformat(),
                       'programs': rows}, f, ensure_ascii=False)

    @staticmethod
    def _earlier(sid, rno, **extra):
        row = {'race_stadium_number': sid, 'race_number': rno, 'race_title': '前に取った開催名',
               'race_grade_number': 5, 'boats': [{'racer_boat_number': 1, 'racer_number': 4444}]}
        row.update(extra)
        return row

    def test_refetch_keeps_races_it_could_not_get_this_time(self):
        # 欄を足す前に取った 3 レース。今回は 1R だけ公式ページが取れた（2R・3R は取得失敗、上流は 1R だけ）
        self._existing([self._earlier(1, 1), self._earlier(1, 2), self._earlier(1, 3)])
        out = self._run({(1, 1): self._upstream(1, 1)}, {(1, 1): self.html})
        rows = {r['race_number']: r for r in out['programs']}
        self.assertEqual(sorted(rows), [1, 2, 3], '取れなかったレースの行を消さない')
        self.assertEqual(rows[1]['race_subtitle'], '予選')
        self.assertEqual(rows[2]['race_title'], '前に取った開催名')
        self.assertEqual((rows[2]['race_subtitle'], rows[2]['race_distance']), ('', None), '残した行にも欄を足す')
        self.assertFalse(any('race_subtitle' not in r for r in out['programs']), 'もう取り直しの対象にならない')

    def test_races_held_earlier_are_fetched_again(self):
        # 開催場の一覧も上流も読めない時でも、持っているレースは取り直す（空で上書きしない）
        self._existing([self._earlier(1, 1), self._earlier(1, 2)])
        out = self._run({}, {(1, 1): self.html})
        rows = {r['race_number']: r for r in out['programs']}
        self.assertEqual(sorted(rows), [1, 2])
        self.assertEqual(rows[1]['race_title'], 'サッポロビールカップ', '持っていたレースを公式ページから取り直した')
        self.assertEqual(rows[1]['race_subtitle'], '予選')
        self.assertEqual(rows[2]['race_title'], '前に取った開催名', '取れなかったレースは前の行')

    def test_nothing_known_and_nothing_held_writes_an_empty_day(self):
        out = self._run({}, {})
        self.assertEqual(out['programs'], [], '本当に開催の無い日')

    def test_upstream_row_is_used_before_an_earlier_row_without_the_field(self):
        # 欄の無い前の行より、上流の行（レース名あり）を先に使う
        self._existing([self._earlier(1, 1)])
        out = self._run({(1, 1): self._upstream(1, 1, race_subtitle='優勝戦')}, {})
        row = out['programs'][0]
        self.assertEqual((row['race_title'], row['race_subtitle']), ('上流の開催名', '優勝戦'))

    def test_earlier_row_with_the_field_is_used_before_the_upstream_row(self):
        # 今日すでに公式ページから取れていた行（欄あり）は、上流の行より先に使う
        self._existing([self._earlier(1, 1, race_subtitle='準優勝戦', race_distance=1800)])
        out = self._run({(1, 1): self._upstream(1, 1, race_subtitle='上流の名前')}, {})
        row = out['programs'][0]
        self.assertEqual((row['race_title'], row['race_subtitle']), ('前に取った開催名', '準優勝戦'))

    def test_rows_of_another_day_are_not_kept(self):
        self._existing([self._earlier(1, 1), self._earlier(9, 9)], race_date='2020-01-01')
        out = self._run({(1, 1): self._upstream(1, 1)}, {})
        self.assertEqual([(r['race_stadium_number'], r['race_number']) for r in out['programs']], [(1, 1)])
        self.assertEqual(out['programs'][0]['race_title'], '上流の開催名', '前日の行は使わない')

    def test_unreadable_existing_file_is_ignored(self):
        os.makedirs(os.path.dirname(P.OUTPUT), exist_ok=True)
        for raw in ('{broken', '[1, 2]', '{"race_date": "%s"}', '{"race_date": "%s", "programs": {"1": {}}}',
                    '{"race_date": "%s", "programs": [null, 3, {"race_number": 1}]}'):
            from datetime import datetime

            with open(P.OUTPUT, 'w', encoding='utf-8') as f:
                f.write(raw % datetime.now(P.JST).date().isoformat() if '%s' in raw else raw)
            out = self._run({(1, 1): self._upstream(1, 1)}, {(1, 1): self.html})
            self.assertEqual(len(out['programs']), 1, raw)
            self.assertEqual(out['programs'][0]['race_subtitle'], '予選', raw)

    def test_every_written_row_passes_the_refetch_check(self):
        # scrape_all の判定（欄の無い行があるか）と同じ見方で、書いたファイルを確かめる
        out = self._run({(1, 1): self._upstream(1, 1), (1, 2): self._upstream(1, 2), (1, 3): self._upstream(1, 3)},
                        {(1, 1): self.html, (1, 3): self.html.replace('title16_titleDetail__add2020', 'renamed')})
        self.assertEqual(len(out['programs']), 3)
        self.assertFalse(any('race_subtitle' not in r for r in out['programs']))


if __name__ == '__main__':
    unittest.main()
