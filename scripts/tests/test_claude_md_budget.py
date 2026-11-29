"""CLAUDE.md を短く保つ / 作業の経過は docs/history/ に書く（2026-11-29）

  python3 -m unittest scripts.tests.test_claude_md_budget

背景: CLAUDE.md は作業のたびに全文が読み込まれる。修正のたびに経過を足し続けて 2,944 行・27 万バイトになったので、
経過を docs/history/ に移し、CLAUDE.md は決まりと現在の状態だけにした。放っておくとまた同じことになるので、ここで見張る。

  - CLAUDE.md の大きさの上限
  - CLAUDE.md に経過の節（## 修正履歴 / ## 記録）を置かない
  - CLAUDE.md が名前を挙げているファイルと、コードの中の名前（関数・定数・欄）が実在する
    （地図として使うので、古い案内を残さない）
  - docs/history/README.md の一覧が最新で、見出しの形がそろっている（scripts/build_history_index.py）
"""
from __future__ import annotations

import contextlib
import io
import re
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import build_history_index as b  # noqa: E402

# CLAUDE.md の上限（UTF-8 のバイト数）。2026-11-29 に書き直した時点で約 19,400。
# 超えたら上限を上げるのではなく、経過は docs/history/ へ、済んだ課題は CLAUDE.md §7 から消す。
MAX_BYTES = 24_000

CLAUDE_MD = ROOT / "CLAUDE.md"

# 名前の実在を確かめる範囲
KNOWN_DIRS = ("scripts", "docs", "src", "build", "assets", "cloudflare-worker", "tests", "data", ".github")
FILE_EXT = re.compile(r"^[\w.\-]+\.(js|mjs|py|sh|md|yml|json|html|toml)$")
SKIP_CHARS = set("*{}…<>()|= ")
# コードの中の名前（関数・定数・欄・保存のキーの末尾）として確かめる形と、探す範囲
IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{3,}$")
CODE_GLOBS = (
    "assets/app.js", "assets/worker.js", "assets/worker_predictor.js", "sw.js", "index.html", "build/build.mjs",
    "cloudflare-worker/*.js", "cloudflare-worker/sentinel/*.js",
    "scripts/*.py", "scripts/tests/run_all.sh", ".github/workflows/*.yml",
)


def inline_code(text: str) -> list[str]:
    """本文の `…` の中身（``` で囲んだ図は除く）。"""
    text = re.sub(r"```.*?```", "", text, flags=re.S)
    return re.findall(r"`([^`\n]+)`", text)


def known_basenames(root: Path) -> set[str]:
    """名前だけで書かれたファイルを探す範囲にある、ファイル名の集合。"""
    names: set[str] = set()
    flat = [".", "scripts", "scripts/tests", "assets", "build", "cloudflare-worker", "cloudflare-worker/sentinel", ".github/workflows"]
    for d in flat:
        names |= {p.name for p in (root / d).glob("*") if p.is_file()}
    for d in ("src", "docs"):
        names |= {p.name for p in (root / d).rglob("*") if p.is_file()}
    return names


def missing_names(text: str, root: Path) -> list[str]:
    """`…` で書かれたファイル・フォルダの名前のうち、実在しないもの。"""
    names = known_basenames(root)
    missing = []
    for token in inline_code(text):
        if SKIP_CHARS & set(token) or token.startswith(("/", "http")):
            continue
        if "/" in token:
            if token.split("/")[0] in KNOWN_DIRS and not (root / token.rstrip("/")).exists():
                missing.append(token)
        elif FILE_EXT.match(token) and token not in names:
            missing.append(token)
    return missing


def code_corpus(root: Path) -> str:
    return "\n".join(p.read_text(encoding="utf-8", errors="replace") for g in CODE_GLOBS for p in sorted(root.glob(g)))


def missing_identifiers(text: str, corpus: str) -> list[str]:
    """`…` で書かれたコードの中の名前のうち、コードのどこにも無いもの（名前が変わった・消えた）。"""
    seen: list[str] = []
    for token in inline_code(text):
        if IDENT.match(token) and token not in seen and token not in corpus:
            seen.append(token)
    return seen


class ClaudeMdTest(unittest.TestCase):
    def setUp(self):
        self.text = CLAUDE_MD.read_text(encoding="utf-8")

    def test_size_is_within_budget(self):
        size = len(self.text.encode("utf-8"))
        self.assertLessEqual(
            size,
            MAX_BYTES,
            f"CLAUDE.md が {size} バイト（上限 {MAX_BYTES}）。この文書は作業のたびに全文が読み込まれる。"
            "経過は docs/history/ に書き、ここには決まり・構成・残った課題だけを 1〜3 行で書く。済んだ課題は §7 から消す。",
        )

    def test_no_history_sections(self):
        found = [l for l in self.text.split("\n") if re.match(r"^#{1,4} (修正履歴|記録)\b", l)]
        self.assertEqual(found, [], "経過の節は docs/history/ に書く（CLAUDE.md には置かない）")

    def test_points_to_the_history_and_the_runbook(self):
        for needle in ("docs/history/", "docs/RUNBOOK.md", "scripts/tests/test_claude_md_budget.py"):
            self.assertIn(needle, self.text)

    def test_named_files_exist(self):
        self.assertEqual(
            missing_names(self.text, ROOT),
            [],
            "CLAUDE.md が挙げている名前のファイルが無い（名前が変わった・消した。今の名前に直す）",
        )

    def test_named_identifiers_exist_in_the_code(self):
        self.assertEqual(
            missing_identifiers(self.text, code_corpus(ROOT)),
            [],
            "CLAUDE.md が挙げている関数・定数・欄の名前が、コードに無い（名前が変わった・消した。今の名前に直す）",
        )

    def test_every_history_file_is_named(self):
        for path in b.history_files(b.HISTORY_DIR):
            self.assertIn(f"`{path.name}`", self.text, f"CLAUDE.md §8 に {path.name} の 1 行を足す（何が書いてあるか）")

    def test_the_checks_themselves_detect_problems(self):
        """見張りが効いていること（壊した文で落ちる）。"""
        self.assertEqual(missing_names("`scripts/no_such_file.py` と `no_such_test.js`", ROOT), ["scripts/no_such_file.py", "no_such_test.js"])
        self.assertEqual(missing_names("`docs/history/` `sw.js` `scrape-all.yml` `run_all.sh` `score_helpers.js`", ROOT), [])
        # 名前でないもの（式・URL・Worker の口・伏せ字のある形）は見ない
        self.assertEqual(missing_names("`parseInt(v) || 既定` `/api/programs` `data/**` `src/…` `app-rest-{a,b}.min.js` `https://x.example/y.js`", ROOT), [])
        # ``` の図の中は見ない
        self.assertEqual(missing_names("```\nassets/nothing.js\n```\n", ROOT), [])
        corpus = code_corpus(ROOT)
        self.assertEqual(missing_identifiers("`_originOk` `_noSuchFunction` `NO_SUCH_CONSTANT` `_originOk`", corpus), ["_noSuchFunction", "NO_SUCH_CONSTANT"])
        # 3 文字以下・記号や空白のあるものは、名前として見ない
        self.assertEqual(missing_identifiers("`zzq` `no-such-name` `noSuch name` `a.b_c`", corpus), [])


class RealHistoryTest(unittest.TestCase):
    def test_index_is_current_and_headings_are_wellformed(self):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = b.main(["--check"])
        self.assertEqual(code, 0, err.getvalue() or out.getvalue())

    def test_history_is_where_the_sections_are(self):
        files = b.history_files(b.HISTORY_DIR)
        self.assertGreaterEqual(len(files), 6)
        total = sum(len(b.headings(p)[0]) for p in files)
        self.assertGreaterEqual(total, 65, "移した 63 節 + 2026-11-29 に足した 2 節より減っている")


README_TEMPLATE = "# 経過\n\n説明（手で書いた所）\n\n" + b.BEGIN + "\n" + b.END + "\n\n末尾の説明\n"


class BuildIndexTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        (self.dir / "README.md").write_text(README_TEMPLATE, encoding="utf-8")
        (self.dir / "2026-11-1.md").write_text(
            "# 題\n\n前書き\n\n## 修正履歴 (2026-11-11: 最初の節)\n\n本文\n\n### 小見出しは数えない\n\n"
            "## 記録 (2026-11-27〜28: 日付が範囲の節)\n\n本文\n",
            encoding="utf-8",
        )
        (self.dir / "2026-12.md").write_text("# 題\n\n## 修正履歴 (2026-12-01: 題に (かっこ) と: コロンがある)\n", encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def run_main(self, *args: str) -> tuple[int, str]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = b.main([*args, "--dir", str(self.dir)])
        return code, out.getvalue() + err.getvalue()

    def readme(self) -> str:
        return (self.dir / "README.md").read_text(encoding="utf-8")

    def test_writes_one_line_per_section_in_file_order(self):
        self.assertEqual(self.run_main()[0], 0)
        text = self.readme()
        lines = [l for l in text.split("\n") if l.startswith(("- ", "### "))]
        self.assertEqual(len(lines), 5)
        self.assertEqual(lines[0], "### [2026-11-1.md](2026-11-1.md)（2 節）")
        self.assertEqual(lines[1], "- 2026-11-11 最初の節")
        self.assertEqual(lines[2], "- 2026-11-27〜28 記録: 日付が範囲の節")
        self.assertEqual(lines[3], "### [2026-12.md](2026-12.md)（1 節）")
        self.assertEqual(lines[4], "- 2026-12-01 題に (かっこ) と: コロンがある")
        self.assertNotIn("小見出し", text)

    def test_keeps_the_text_outside_the_markers(self):
        self.run_main()
        text = self.readme()
        self.assertTrue(text.startswith("# 経過\n\n説明（手で書いた所）\n\n" + b.BEGIN + "\n"))
        self.assertTrue(text.endswith(b.END + "\n\n末尾の説明\n"))

    def test_second_run_changes_nothing(self):
        self.run_main()
        first = self.readme()
        code, out = self.run_main()
        self.assertEqual(code, 0)
        self.assertEqual(self.readme(), first)
        self.assertEqual(self.run_main("--check")[0], 0)

    def test_editing_the_body_does_not_make_the_index_stale(self):
        self.run_main()
        with (self.dir / "2026-12.md").open("a", encoding="utf-8") as f:
            f.write("\n本文を足す。" * 400 + "\n\n### 小見出しも足す\n")
        self.assertEqual(self.run_main("--check")[0], 0)

    def test_check_fails_when_a_section_was_added_and_does_not_write(self):
        self.run_main()
        before = self.readme()
        with (self.dir / "2026-12.md").open("a", encoding="utf-8") as f:
            f.write("\n## 記録 (2026-12-02: 足した節)\n")
        code, out = self.run_main("--check")
        self.assertEqual(code, 1)
        self.assertIn("build_history_index.py", out)
        self.assertEqual(self.readme(), before, "--check は書かない")
        self.assertEqual(self.run_main()[0], 0)
        self.assertIn("- 2026-12-02 記録: 足した節", self.readme())

    def test_malformed_heading_is_an_error_and_nothing_is_written(self):
        self.run_main()
        before = self.readme()
        for bad in ("## 修正履歴 2026-12-03 かっこが無い", "## メモ (2026-12-03: 種類が違う)", "## 修正履歴 (12/3: 日付の形が違う)"):
            path = self.dir / "2026-12.md"
            keep = path.read_text(encoding="utf-8")
            path.write_text(keep + "\n" + bad + "\n", encoding="utf-8")
            for args in ((), ("--check",)):
                code, out = self.run_main(*args)
                self.assertEqual(code, 1, bad)
                self.assertIn("見出しの形が違う", out)
            self.assertEqual(self.readme(), before)
            path.write_text(keep, encoding="utf-8")

    def test_file_without_sections_is_an_error(self):
        (self.dir / "2027-01.md").write_text("# 題だけ\n", encoding="utf-8")
        code, out = self.run_main("--check")
        self.assertEqual(code, 1)
        self.assertIn("2027-01.md: 節が 1 つも無い", out)

    def test_missing_markers_or_readme_is_an_error(self):
        (self.dir / "README.md").write_text("# 目印が無い\n", encoding="utf-8")
        self.assertEqual(self.run_main()[0], 1)
        self.assertEqual(self.readme(), "# 目印が無い\n")
        (self.dir / "README.md").write_text(b.END + "\n" + b.BEGIN + "\n", encoding="utf-8")  # 順番が逆
        self.assertEqual(self.run_main()[0], 1)
        (self.dir / "README.md").unlink()
        self.assertEqual(self.run_main("--check")[0], 1)

    def test_readme_itself_is_not_listed(self):
        self.run_main()
        self.assertNotIn("[README.md]", self.readme())


if __name__ == "__main__":
    unittest.main()
