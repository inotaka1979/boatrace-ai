"""scrape-all.yml の決まりごと（2026-11-28）

1. checkout は event の SHA ではなく、ブランチの今の先頭から始める。
   実害: 前の run の終了待ち (concurrency) の後で始まった run は、前の run が commit する前の状態から同じ
   data/*.json を作り直すので、push の rebase が必ず衝突して 5 回とも失敗し、その run の成果が消える
   （2026-11-27 run 1523: マージで起動 → 定時の run 1522 の終了待ち → push failed after 5 attempts）。
   番組表を前の晩に取る run は 40 分かかることがあり、待たされる run が増える。

2. schedule は「1 日 1 回の行」だけで書く。
   実測 (2026-11-25〜28): 1 行で何度も発火する書き方（毎時など）は、前の 1 件が届くまで次が捨てられ、
   1 日 2 回ほどしか届かない（worker-watchdog = 1 行・毎時 → 1 日 2 回）。1 日 1 回の行は、5〜12 時間
   遅れても全部届く（この workflow の 6 行 → 1 日 6 回）。docs/RUNBOOK.md §15.4。

3. 1 つの job の長さ: scrape_all.py の予算 (JOB_BUDGET_SEC) の後に、集計と commit の時間が残る。

4. 選手・モーター・場の成績の集計（data/db/form.json。2026-12-01）: scrape_all.py の最後に node で進める
   （scripts/build_form.mjs --update）。workflow は、その前に node を用意する。補助の作業なので、失敗しても
   取得の成否には数えない（前のファイルがそのまま残る）。

  python3 -m unittest scripts.tests.test_scrape_all_workflow
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

import scrape_all  # noqa: E402

WORKFLOW = os.path.join(ROOT, ".github", "workflows", "scrape-all.yml")


def _text() -> str:
    with open(WORKFLOW, encoding="utf-8") as f:
        return f.read()


def _no_comments(block: str) -> str:
    return "\n".join(line for line in block.splitlines() if not line.lstrip().startswith("#"))


def checkout_block(text: str) -> str:
    """actions/checkout の step（次の step の手前まで）。コメント行は除く。"""
    m = re.search(r"^(\s*)- uses: actions/checkout@\S+\n", text, re.M)
    if not m:
        return ""
    indent = m.group(1)
    rest = text[m.end():]
    nxt = re.search(r"^%s- " % re.escape(indent), rest, re.M)
    return _no_comments(rest[: nxt.start()] if nxt else rest)


def cron_lines(text: str) -> list[str]:
    return re.findall(r"^\s*-\s*cron:\s*'([^']+)'", text, re.M)


class TestCheckout(unittest.TestCase):
    def test_starts_from_the_branch_tip_not_the_event_sha(self):
        block = checkout_block(_text())
        self.assertTrue(block, "actions/checkout の step がある")
        # ref を明示すると、action は event の SHA に固定せず、その ref の今の先頭を取る
        self.assertRegex(block, r"(?m)^\s*ref:\s*\$\{\{\s*github\.ref\s*\}\}\s*$")
        self.assertRegex(block, r"(?m)^\s*persist-credentials:\s*false\s*$", "push は明示の token で行う")

    def test_helper_reads_only_the_checkout_step(self):
        sample = (
            "    steps:\n"
            "      - uses: actions/checkout@v7\n"
            "        with:\n"
            "          # ref: ${{ github.ref }}\n"
            "          persist-credentials: false\n"
            "      - uses: actions/setup-python@v7\n"
            "        with:\n"
            "          ref: ${{ github.ref }}\n"
        )
        block = checkout_block(sample)
        self.assertIn("persist-credentials: false", block)
        self.assertNotIn("ref:", block, "コメントの中・次の step の ref は数えない")

    def test_runs_are_queued_not_cancelled(self):
        # 前の run の終了を待つ設定（途中で止めると、その run が取った分が commit されない）
        text = _no_comments(_text())
        self.assertRegex(text, r"(?m)^concurrency:\n\s+group:\s*scrape-all\s*$")
        self.assertRegex(text, r"(?m)^\s+cancel-in-progress:\s*false\s*$")


class TestSchedule(unittest.TestCase):
    def test_every_line_fires_once_a_day(self):
        lines = cron_lines(_text())
        self.assertGreaterEqual(len(lines), 6)
        for expr in lines:
            self.assertRegex(expr, r"^\d{1,2} \d{1,2} \* \* \*$",
                             "1 行で何度も発火する書き方は、前の 1 件が届くまで次が捨てられる: %r" % expr)
            minute, hour = (int(x) for x in expr.split()[:2])
            self.assertTrue(0 <= minute <= 59 and 0 <= hour <= 23, expr)
        self.assertEqual(len(set(lines)), len(lines), "同じ行が 2 つある")

    def test_helper_reads_cron_lines(self):
        sample = "  schedule:\n    - cron: '30 23 * * *'   # JST 8:30\n    # - cron: '0 0 * * *'\n    - cron: '*/5 0-12 * * *'\n"
        self.assertEqual(cron_lines(sample), ["30 23 * * *", "*/5 0-12 * * *"])


class TestJobLength(unittest.TestCase):
    def test_scrape_budget_leaves_time_for_the_commit(self):
        m = re.search(r"^\s*timeout-minutes:\s*(\d+)", _text(), re.M)
        self.assertIsNotNone(m)
        job_sec = int(m.group(1)) * 60
        # 予算を使い切った後に始まる作業は最低 120 秒だけ動く（_remaining_budget_sec の下限）。
        #   その後ろに集計（archive_daily ほか）と commit & push が続く
        from unittest import mock

        with mock.patch.object(scrape_all.time, "monotonic", return_value=90000.0), \
             mock.patch.object(scrape_all, "_RUN_STARTED", 90000.0 - scrape_all.JOB_BUDGET_SEC - 500):
            floor = scrape_all._remaining_budget_sec(2400)
        self.assertEqual(floor, 120)
        self.assertGreaterEqual(job_sec - scrape_all.JOB_BUDGET_SEC, floor + 300)

    def test_racer_stats_backfill_only_when_the_job_has_time(self):
        """2026-12-06: 選手の月別集計の、上流の過去日の後追い（最も遅くて約 150 秒）は、job の予算が残っている時だけ"""
        import aggregate_racer_stats as ag

        def call(left):
            calls = []
            with mock.patch.object(scrape_all, "_run_subprocess",
                                   side_effect=lambda script, args=None, timeout_sec=600: calls.append(
                                       (script, args, timeout_sec)) or 0), \
                 mock.patch.object(scrape_all.time, "monotonic", return_value=90000.0), \
                 mock.patch.object(scrape_all, "_RUN_STARTED", 90000.0 - (scrape_all.JOB_BUDGET_SEC - left)):
                self.assertEqual(scrape_all._aggregate_racer_stats(), 0)
            self.assertEqual(len(calls), 1)
            return calls[0]
        self.assertEqual(call(1500), ("aggregate_racer_stats.py", None, scrape_all.AGG_TIMEOUT_SEC), "ふだんは取りに行く")
        self.assertEqual(call(scrape_all.AGG_BACKFILL_MIN_LEFT_SEC)[1], None, "ちょうど残っている時は取りに行く")
        self.assertEqual(call(scrape_all.AGG_BACKFILL_MIN_LEFT_SEC - 1)[1], ["--no-backfill"], "残りが無い時は手元の日だけ")
        self.assertEqual(call(-600)[1], ["--no-backfill"])
        worst = ag.BACKFILL_SEC + ag.BACKFILL_GRACE_SEC + ag.FETCH_TIMEOUT  # 取り始めの上限 + 猶予 + 取りかけの 1 件
        self.assertLessEqual(worst, scrape_all.AGG_BACKFILL_MIN_LEFT_SEC, "後追いは job の予算の中で終わる")
        self.assertLess(worst + 15, scrape_all.AGG_TIMEOUT_SEC, "集計と書き出しの時間を残して、kill の timeout より短い")
        with open(scrape_all.__file__, encoding="utf-8") as f:
            src = f.read()
        self.assertEqual(src.count('"aggregate_racer_stats.py"'), 1, "集計を呼ぶのは _aggregate_racer_stats だけ")
        self.assertIn("agg = _aggregate_racer_stats()", src)

    def test_racer_log_backfill_only_when_the_job_has_time(self):
        """2026-12-06: 出走ログの、上流の過去日の後追い（最も遅くて約 85 秒）は、job の予算が残っている時だけ"""
        import build_racer_log as bl

        def call(left):
            calls = []
            with mock.patch.object(scrape_all, "_run_subprocess",
                                   side_effect=lambda script, args=None, timeout_sec=600: calls.append(
                                       (script, args, timeout_sec)) or 0), \
                 mock.patch.object(scrape_all.time, "monotonic", return_value=90000.0), \
                 mock.patch.object(scrape_all, "_RUN_STARTED", 90000.0 - (scrape_all.JOB_BUDGET_SEC - left)):
                self.assertEqual(scrape_all._build_racer_log(), 0)
            self.assertEqual(len(calls), 1)
            return calls[0]
        self.assertEqual(call(1500), ("build_racer_log.py", None, scrape_all.RLOG_TIMEOUT_SEC), "ふだんは取りに行く")
        self.assertEqual(call(scrape_all.RLOG_BACKFILL_MIN_LEFT_SEC)[1], None, "ちょうど残っている時は取りに行く")
        self.assertEqual(call(scrape_all.RLOG_BACKFILL_MIN_LEFT_SEC - 1)[1], ["--no-backfill"], "残りが無い時は手元の結果だけ")
        self.assertEqual(call(-600)[1], ["--no-backfill"])
        worst = bl.BACKFILL_SEC + bl.BACKFILL_GRACE_SEC + bl.FETCH_TIMEOUT  # 取り始めの上限 + 猶予 + 取りかけの 1 件
        self.assertLessEqual(worst, scrape_all.RLOG_BACKFILL_MIN_LEFT_SEC, "後追いは job の予算の中で終わる")
        self.assertLess(worst + 30, scrape_all.RLOG_TIMEOUT_SEC, "作って書く時間を残して、kill の timeout より短い")
        with open(scrape_all.__file__, encoding="utf-8") as f:
            src = f.read()
        self.assertEqual(src.count('"build_racer_log.py"'), 1, "出走ログを作るのは _build_racer_log だけ")
        self.assertIn("rlog = _build_racer_log()", src)


def step_names(text: str) -> list[str]:
    """steps の並び（uses: の action 名か、name:）。コメント行は除く。"""
    out = []
    for line in _no_comments(text).splitlines():
        m = re.match(r"^\s{6}- (?:uses:\s*(\S+?)@\S+|name:\s*(.+?))\s*$", line)
        if m:
            out.append(m.group(1) or m.group(2))
    return out


class TestFormUpdate(unittest.TestCase):
    """集計 (data/db/form.json) を進める作業: workflow の用意と、scrape_all.py からの呼び方。"""

    def test_workflow_sets_up_node_before_the_scrape(self):
        names = step_names(_text())
        self.assertIn("actions/setup-node", names)
        self.assertIn("Run unified scrape", names)
        self.assertLess(names.index("actions/setup-node"), names.index("Run unified scrape"),
                        "scrape_all.py の中で node を呼ぶので、その前に用意する")
        # 依存パッケージは要らない（node の標準の機能だけで動く）
        self.assertNotRegex(_no_comments(_text()), r"npm (ci|install)")

    def test_helper_reads_step_names(self):
        sample = (
            "    steps:\n"
            "      - uses: actions/checkout@v7\n"
            "        with:\n"
            "          ref: x\n"
            "      # - uses: actions/setup-node@v7\n"
            "      - name: Run unified scrape\n"
            "        run: |\n"
            "          - name: not a step\n"
            "      - uses: actions/setup-node@v7\n"
        )
        self.assertEqual(step_names(sample), ["actions/checkout", "Run unified scrape", "actions/setup-node"])

    def test_the_file_is_committed_with_the_other_data(self):
        text = _no_comments(_text())
        self.assertRegex(text, r"(?m)^\s*git add data/\s*$")
        self.assertNotIn("data/db/form.json", text, "commit の対象から外していない")

    def test_run_node_builds_the_command_and_returns_the_exit_code(self):
        seen = {}

        def fake_run(cmd, **kw):
            seen["cmd"], seen["kw"] = cmd, kw
            return mock.Mock(returncode=3)

        with mock.patch.object(scrape_all.subprocess, "run", side_effect=fake_run):
            rc = scrape_all._run_node("build_form.mjs", ["--update"], timeout_sec=77)
        self.assertEqual(rc, 3)
        self.assertEqual(seen["cmd"], ["node", os.path.join(scrape_all.ROOT, "scripts", "build_form.mjs"), "--update"])
        self.assertEqual(seen["kw"].get("cwd"), scrape_all.ROOT)
        self.assertEqual(seen["kw"].get("timeout"), 77)
        self.assertIs(seen["kw"].get("check"), False)
        # 引数なしでも呼べる
        with mock.patch.object(scrape_all.subprocess, "run", side_effect=fake_run):
            self.assertEqual(scrape_all._run_node("x.mjs"), 3)
        self.assertEqual(seen["cmd"], ["node", os.path.join(scrape_all.ROOT, "scripts", "x.mjs")])
        self.assertEqual(seen["kw"].get("timeout"), 300)

    def test_run_node_never_raises(self):
        cases = [
            (FileNotFoundError("node"), 127),  # node が無い
            (subprocess.TimeoutExpired(cmd="node", timeout=1), 124),  # 時間切れ
            (OSError("boom"), 1),
        ]
        for exc, want in cases:
            with mock.patch.object(scrape_all.subprocess, "run", side_effect=exc):
                self.assertEqual(scrape_all._run_node("build_form.mjs", ["--update"], timeout_sec=1), want, repr(exc))

    def _run_main(self, node_rc):
        """main() を、作業 1 つ（成功）で動かす。呼ばれた補助の作業を順に返す。"""
        calls = []

        def fake_sub(script, args=None, timeout_sec=600):
            calls.append(("py", script, list(args or []), timeout_sec))
            return 0

        def fake_node(script, args=None, timeout_sec=300):
            calls.append(("node", script, list(args or []), timeout_sec))
            if isinstance(node_rc, Exception):
                raise node_rc
            return node_rc

        with mock.patch.object(scrape_all, "_decide_tasks", return_value=[("dummy", lambda: 0)]), \
             mock.patch.object(scrape_all, "_run_subprocess", side_effect=fake_sub), \
             mock.patch.object(scrape_all, "_run_node", side_effect=fake_node), \
             mock.patch.object(sys, "argv", ["scrape_all.py"]):
            rc = scrape_all.main()
        return rc, calls

    def test_main_updates_the_form_file_after_the_archive(self):
        rc, calls = self._run_main(0)
        self.assertEqual(rc, 0)
        nodes = [c for c in calls if c[0] == "node"]
        self.assertEqual(nodes, [("node", "build_form.mjs", ["--update"], scrape_all.FORM_TIMEOUT_SEC)])
        order = [c[1] for c in calls]
        # リポジトリの data/{programs,results}/YYYYMMDD.json も読むので、日次アーカイブの後。いちばん最後に行う
        self.assertLess(order.index("archive_daily.py"), order.index("build_form.mjs"))
        self.assertEqual(order[-1], "build_form.mjs")

    def test_a_failed_form_update_does_not_fail_the_scrape(self):
        for bad in (1, 124, 127, RuntimeError("boom")):
            rc, calls = self._run_main(bad)
            self.assertEqual(rc, 0, "集計の失敗 %r で、取得まで失敗にしない" % (bad,))
            self.assertEqual([c[1] for c in calls][-1], "build_form.mjs")

    def test_timeout_is_short(self):
        # ふだんは数秒。取得元が応答しない時でも、job の残り時間（予算の後ろの 8 分）を使い切らない
        self.assertLessEqual(scrape_all.FORM_TIMEOUT_SEC, 120)
        self.assertGreaterEqual(scrape_all.FORM_TIMEOUT_SEC, 60, "取得 6 件（1 件の時間切れ 12 秒）より長く")

    @unittest.skipUnless(shutil.which("node"), "node が無い環境")
    def test_real_script_runs_without_network_and_exits_zero(self):
        # 実物を node で動かす（通信なし）。集計のファイルが無くても、正常に終わる
        with tempfile.TemporaryDirectory() as tmp:
            rc = scrape_all._run_node(
                "build_form.mjs",
                ["--update", "--file", os.path.join(tmp, "none.json"), "--data", os.path.join(tmp, "data"),
                 "--no-worker", "--no-upstream"],
                timeout_sec=60,
            )
            self.assertEqual(rc, 0)
            self.assertEqual(os.listdir(tmp), [], "何も書かない")
        # 引数が違えば 0 以外（scrape_all は警告を出して進む）
        self.assertNotEqual(scrape_all._run_node("build_form.mjs", ["--no-such-flag"], timeout_sec=60), 0)


if __name__ == "__main__":
    unittest.main()
