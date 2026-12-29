"""scripts/make_standby_site.py: アプリの予備の置き場に置くファイル一式（2026-11-29）

  python3 -m unittest scripts.tests.test_make_standby_site
"""
from __future__ import annotations

import json
import re
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import make_standby_site as m  # noqa: E402


def _write(root: Path, rel: str, text: str = "x") -> None:
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8")


def _programs(*ids) -> str:
    return json.dumps({"programs": [{"boats": [{"racer_number": i} for i in ids]}]})


def make_tree(root: Path) -> None:
    """アプリの置き場に見立てた小さな木。入れるもの・入れないものの両方を置く。"""
    _write(
        root,
        "sw.js",
        "const STATIC_ASSETS = [\n  './',\n  './index.html',\n  './manifest.json',\n  './icon-192.png',\n"
        "  './icon-512.png',\n  './assets/a.min.js',   // comment\n  './assets/worker.js',\n];\n",
    )
    for rel in ["index.html", "manifest.json", "icon-192.png", "icon-512.png", "assets/a.min.js", "assets/worker.js"]:
        _write(root, rel, "body of " + rel)
    # 入れないもの
    _write(root, "assets/app.js", "source")
    _write(root, "scripts/x.py", "code")
    _write(root, ".git/config", "secret")
    _write(root, "data/odds/20261128.json", "archive")
    _write(root, "data/photos/9999.jpg", "not racing")
    # データ
    _write(root, "data/db/racerDB.json", "{}")
    _write(root, "data/db/racer_log/00.json", "{}")
    _write(root, "data/db/racer_log/01.json", "{}")
    _write(root, "data/programs/today.json", _programs(1001, 1002))
    _write(root, "data/schedule/programs_tomorrow.json", _programs(1002, 1003, 1004))
    for n in (1001, 1002, 1003):  # 1004 は写真が無い
        _write(root, f"data/photos/{n}.jpg", f"photo {n}")


class CollectTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "repo"
        make_tree(self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def test_app_files_and_static_assets(self):
        files, _ = m.collect(self.root)
        for rel in ["index.html", "manifest.json", "sw.js", "icon-192.png", "icon-512.png", "assets/a.min.js", "assets/worker.js"]:
            self.assertIn(rel, files)
        self.assertEqual(len(files), len(set(files)), "同じファイルを 2 度入れない")

    def test_only_listed_files(self):
        files, _ = m.collect(self.root)
        for rel in ["assets/app.js", "scripts/x.py", ".git/config", "data/odds/20261128.json", "data/photos/9999.jpg"]:
            self.assertNotIn(rel, files)

    def test_data_and_racer_logs(self):
        files, info = m.collect(self.root)
        self.assertIn("data/db/racerDB.json", files)
        self.assertIn("data/programs/today.json", files)
        self.assertIn("data/db/racer_log/00.json", files)
        self.assertIn("data/db/racer_log/01.json", files)
        # 無いデータは飛ばして、内訳に残す（落ちない）
        self.assertIn("data/db/stadiumDB.json", info["missing_data"])
        self.assertNotIn("data/db/stadiumDB.json", files)

    def test_photos_only_for_racers_in_today_and_tomorrow(self):
        files, info = m.collect(self.root)
        photos = sorted(f for f in files if f.startswith("data/photos/"))
        self.assertEqual(photos, ["data/photos/1001.jpg", "data/photos/1002.jpg", "data/photos/1003.jpg"])
        self.assertEqual(info["racers"], 4)
        self.assertEqual(info["photos"], 3)
        self.assertEqual(info["photos_dropped"], 0)

    def test_missing_app_file_is_an_error(self):
        (self.root / "assets/a.min.js").unlink()
        with self.assertRaises(FileNotFoundError):
            m.collect(self.root)

    def test_max_files_drops_photos_first(self):
        base, _ = m.collect(self.root, max_files=10**6)
        others = len([f for f in base if not f.startswith("data/photos/")])
        files, info = m.collect(self.root, max_files=others + 1 + 2)  # 404.html + 写真 2 枚ぶん
        self.assertEqual(info["photos"], 2)
        self.assertEqual(info["photos_dropped"], 1)
        self.assertEqual(info["files"], others + 1 + 2)
        self.assertEqual(len([f for f in files if not f.startswith("data/photos/")]), others, "写真以外は減らさない")
        files, info = m.collect(self.root, max_files=3)  # 写真以外だけで上限を超える時も、写真以外は残す
        self.assertEqual(info["photos"], 0)
        self.assertEqual(info["photos_dropped"], 3)
        self.assertEqual(len(files), others)

    def test_racer_ids_tolerates_bad_program_files(self):
        _write(self.root, "data/programs/today.json", "not json")
        _write(
            self.root,
            "data/schedule/programs_tomorrow.json",
            json.dumps({"programs": [None, {"boats": None}, {"boats": [None, {"racer_number": "x"}, {"racer_number": "1003"}, {}]}]}),
        )
        self.assertEqual(m.racer_ids(self.root), [1003])
        (self.root / "data/schedule/programs_tomorrow.json").unlink()
        self.assertEqual(m.racer_ids(self.root), [])

    def test_static_assets_requires_the_list(self):
        _write(self.root, "sw.js", "// no list")
        with self.assertRaises(ValueError):
            m.static_assets(self.root)


class BuildTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "repo"
        self.out = Path(self.tmp.name) / "out"
        make_tree(self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def test_site_folder_and_zip_have_the_same_files_at_the_top(self):
        info = m.build(self.root, self.out)
        site = self.out / "site"
        on_disk = sorted(p.relative_to(site).as_posix() for p in site.rglob("*") if p.is_file())
        with zipfile.ZipFile(self.out / "boatrace-oracle.zip") as z:
            in_zip = sorted(n for n in z.namelist() if not n.endswith("/"))
            self.assertEqual(z.read("index.html").decode(), "body of index.html")
        self.assertEqual(on_disk, in_zip)
        self.assertIn("index.html", in_zip, "zip の直下に index.html（フォルダで包まない）")
        self.assertIn("404.html", in_zip)
        self.assertEqual(info["files"], len(on_disk))
        self.assertEqual((site / "data/photos/1002.jpg").read_text(), "photo 1002")
        self.assertEqual(info["bytes"], sum(p.stat().st_size for p in site.rglob("*") if p.is_file()))

    def test_rebuild_removes_files_from_the_previous_run(self):
        m.build(self.root, self.out)
        (self.root / "data/photos/1001.jpg").unlink()
        m.build(self.root, self.out)
        self.assertFalse((self.out / "site/data/photos/1001.jpg").exists())
        with zipfile.ZipFile(self.out / "boatrace-oracle.zip") as z:
            self.assertNotIn("data/photos/1001.jpg", z.namelist())

    def test_not_found_page_is_plain_html(self):
        m.build(self.root, self.out)
        html = (self.out / "site/404.html").read_text(encoding="utf-8")
        self.assertTrue(html.startswith("<!doctype html>"))
        self.assertNotIn("<script", html)


class RealRepoTest(unittest.TestCase):
    """本物のリポジトリに対して（データの中身には依らない確認だけ）。"""

    def test_collect_covers_the_service_worker_list(self):
        files, info = m.collect(ROOT)
        src = (ROOT / "sw.js").read_text(encoding="utf-8")
        listed = re.findall(r"'\./([^']+)'", re.search(r"const STATIC_ASSETS\s*=\s*\[(.*?)\];", src, re.S).group(1))
        self.assertGreaterEqual(len(listed), 10)
        for rel in listed:
            self.assertIn(rel, files)
        self.assertLessEqual(info["files"], m.DEFAULT_MAX_FILES)
        for rel in files:
            self.assertTrue((ROOT / rel).is_file(), rel)

    def test_recent_results_are_included_and_bounded(self):
        """前の日までの結果（アプリの _judgePastResults が読む）は、新しい方から 8 日分だけ入れる。"""
        files, _ = m.collect(ROOT)
        dated = [f for f in files if re.fullmatch(r"data/results/\d{8}\.json", f)]
        want = sorted(p.name for p in (ROOT / "data/results").glob("*.json") if re.fullmatch(r"\d{8}", p.stem))[-8:]
        self.assertEqual([f.rsplit("/", 1)[1] for f in dated], want)
        self.assertEqual(len(dated), 8)

    def test_every_data_path_the_app_reads_is_listed(self):
        """アプリが同じサイトから読むデータを足したら、この一覧にも足す（予備の置き場で 404 になる）。"""
        app = (ROOT / "assets/app.js").read_text(encoding="utf-8")
        used = {p.lstrip("./") for p in re.findall(r"""['"`]((?:\./)?data/[A-Za-z0-9_/.\-]*)""", app)}
        known = set(m.DATA_FILES) | {d + "/" for d in m.DATA_DIRS} | {d + "/" for d in m.RECENT_DIRS} | {"data/photos/"}
        self.assertEqual(sorted(used - known), [], "make_standby_site.py の DATA_FILES に無いデータ")


if __name__ == "__main__":
    unittest.main()
