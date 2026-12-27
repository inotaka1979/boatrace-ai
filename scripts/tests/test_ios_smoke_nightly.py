"""ios_smoke_nightly.sh: GitHub の Mac を借りられなかった回だけやり直す（2026-12-28）

実害: 12/22〜12/28 の 7 回のうち 6 回、job に Mac が割り当てられないまま 15 分で打ち切られ、確認が始まっていなかった。

ここで固定すること（実物のスクリプトを、偽の gh と sleep で動かす）:
  1. Mac を借りられなかった回（runner_id 0・step 0）はやり直し、後の回が成功すれば成功で終える
  2. 始まってから失敗した回・人が止めた回はやり直さず、失敗で終える
  3. 最後まで借りられなければ失敗で終える（確認していない夜を成功に見せない）
  4. API の一時的な失敗は待って読み直す。ほかの人が始めた run を取り違えない
  5. 待つ時間の合計は job の時間切れより短い

  python3 -m unittest scripts.tests.test_ios_smoke_nightly
"""
from __future__ import annotations

import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPT = os.path.join(ROOT, "scripts", "ios_smoke_nightly.sh")
NIGHTLY = os.path.join(ROOT, ".github", "workflows", "ios-smoke-nightly.yml")
SMOKE = os.path.join(ROOT, ".github", "workflows", "ios-simulator-smoke.yml")
REPO = "inotaka1979/boatrace-ai"

# 2026-12-28 の run 52177701688 の job と、12/26 の run 51858578872 の job（要る欄だけ）
LOST = [{"conclusion": "cancelled", "runner_id": 0, "runner_name": "", "steps": []}]
STARTED = [{"conclusion": "failure", "runner_id": 1000042693, "steps": [{"name": "Set up job", "conclusion": "success"}]}]

# 状態 (state.json): runs = 始めた順の {"conclusion", "jobs", "polls"}。polls = 終わるまでに一覧を読む回数。
#   fail_reads = 最初の何回の api を失敗させるか。hidden = true なら一覧に出さない。
FAKE_GH = r"""#!/usr/bin/env python3
import json, os, subprocess, sys
args = sys.argv[1:]
path = os.environ["FAKE_GH_STATE"]
with open(path, encoding="utf-8") as f:
    st = json.load(f)
def save():
    with open(path, "w", encoding="utf-8") as f:
        json.dump(st, f)
def out(obj):
    jq = args[args.index("--jq") + 1]
    p = subprocess.run(["jq", "-r", jq], input=json.dumps(obj), text=True, capture_output=True)
    sys.stdout.write(p.stdout)
    sys.stderr.write(p.stderr)
    sys.exit(p.returncode)
if args[:2] == ["workflow", "run"]:
    if st.get("dispatch_rc"):
        sys.exit(st["dispatch_rc"])
    st["started"].append([a[4:] for a in args if a.startswith("tag=")][0])
    st["dispatch_args"].append(args)
    save()
    sys.exit(0)
if args[:1] == ["api"]:
    if st["fail_reads"] > 0:
        st["fail_reads"] -= 1
        save()
        sys.stderr.write("HTTP 502\n")
        sys.exit(1)
    if "/runs?" in args[1]:
        rows = [{"id": 999, "display_title": "iOS Simulator Smoke (manual)", "status": "completed", "conclusion": "success"}]
        for i, tag in enumerate(st["started"]):
            r = st["runs"][i]
            if r.get("hidden"):
                continue
            r["polls"] = r.get("polls", 1) - 1
            done = r["polls"] <= 0
            rows.insert(0, {"id": 100 + i, "display_title": "iOS Simulator Smoke (%s)" % tag,
                            "status": "completed" if done else "queued", "conclusion": r["conclusion"] if done else None})
        save()
        out({"workflow_runs": rows})
    if st.get("fail_jobs", 0) > 0:
        st["fail_jobs"] -= 1
        save()
        sys.exit(1)
    i = int(args[1].split("/runs/")[1].split("/")[0]) - 100
    out({"jobs": st["runs"][i]["jobs"]})
sys.exit(2)
"""

FAKE_SLEEP = """#!/bin/sh
echo "$@" >> "$FAKE_SLEEP_LOG"
"""


def lost(polls: int = 2) -> dict:
    return {"conclusion": "failure", "jobs": LOST, "polls": polls}


def ok() -> dict:
    return {"conclusion": "success", "jobs": STARTED}


@unittest.skipUnless(shutil.which("jq") and shutil.which("bash"), "jq と bash が要る（GitHub の runner にはある）")
class Retry(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.mkdtemp(prefix="ios_nightly_")
        self.addCleanup(shutil.rmtree, self.dir, True)
        for name, body in (("gh", FAKE_GH), ("sleep", FAKE_SLEEP)):
            p = os.path.join(self.dir, name)
            with open(p, "w", encoding="utf-8") as f:
                f.write(body)
            os.chmod(p, os.stat(p).st_mode | stat.S_IEXEC)

    def run_it(self, runs: list, **state):
        path = os.path.join(self.dir, "state.json")
        sleeps = os.path.join(self.dir, "sleep.log")
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"runs": runs, "started": [], "dispatch_args": [], "fail_reads": 0, **state}, f)
        open(sleeps, "w", encoding="utf-8").close()
        env = {k: v for k, v in os.environ.items() if k not in ("MAX_TRIES", "GAP_SEC", "POLL_SEC", "MAX_POLLS", "FIND_POLLS", "SMOKE_REF")}
        env.update({"PATH": self.dir + os.pathsep + env.get("PATH", ""), "FAKE_GH_STATE": path, "FAKE_SLEEP_LOG": sleeps,
                    "GITHUB_REPOSITORY": REPO, "GITHUB_RUN_ID": "777", "GITHUB_RUN_ATTEMPT": "1"})
        p = subprocess.run(["bash", SCRIPT], env=env, capture_output=True, text=True, timeout=60)
        with open(path, encoding="utf-8") as f:
            st = json.load(f)
        with open(sleeps, encoding="utf-8") as f:
            slept = [int(x) for x in f.read().split()]
        return p.returncode, p.stdout, st, slept

    def test_first_try_succeeds(self):
        rc, out, st, slept = self.run_it([ok()])
        self.assertEqual(rc, 0, out)
        self.assertEqual(st["started"], ["nightly-777-1-1"])
        self.assertEqual(st["dispatch_args"][0],
                         ["workflow", "run", "ios-simulator-smoke.yml", "--ref", "main", "--repo", REPO, "-f", "tag=nightly-777-1-1"])
        self.assertNotIn(2700, slept)

    def test_lost_runs_are_retried_until_one_starts(self):
        rc, out, st, slept = self.run_it([lost(16), lost(16), ok()])
        self.assertEqual(rc, 0, out)
        self.assertEqual(st["started"], ["nightly-777-1-1", "nightly-777-1-2", "nightly-777-1-3"])
        self.assertEqual(slept.count(2700), 2, "借りられなかった後だけ、間をおく")
        self.assertEqual(out.count("::warning::"), 2)
        self.assertNotIn("::error::", out)

    def test_all_lost_is_a_failure_that_says_why(self):
        rc, out, st, slept = self.run_it([lost(), lost(), lost(), lost(), ok()])
        self.assertEqual(rc, 1, "確認していない夜を成功に見せない")
        self.assertEqual(len(st["started"]), 4)
        self.assertEqual(slept.count(2700), 3, "最後の回の後は待たない")
        self.assertIn("4 回とも借りられず", out)

    def test_real_failure_is_not_retried(self):
        rc, out, st, _ = self.run_it([{"conclusion": "failure", "jobs": STARTED}, ok()])
        self.assertEqual(rc, 1)
        self.assertEqual(len(st["started"]), 1, "始まってから失敗した回は隠さない")
        self.assertIn("始まってから失敗した", out)
        self.assertIn("/actions/runs/100", out)

    def test_real_failure_after_a_lost_run(self):
        rc, out, st, _ = self.run_it([lost(), {"conclusion": "failure", "jobs": STARTED}, ok()])
        self.assertEqual((rc, len(st["started"])), (1, 2), out)

    def test_runner_assigned_or_steps_present_means_started(self):
        for job in ({"conclusion": "cancelled", "runner_id": 5, "steps": []},
                    {"conclusion": "cancelled", "runner_id": 0, "steps": [{"name": "Set up job"}]}):
            with self.subTest(job=job):
                rc, _, st, _ = self.run_it([{"conclusion": "failure", "jobs": [job]}, ok()])
                self.assertEqual((rc, len(st["started"])), (1, 1))

    def test_no_jobs_at_all_is_not_a_lost_mac(self):
        """workflow の書き間違いなどで job が 1 つも無い回"""
        rc, _, st, _ = self.run_it([{"conclusion": "failure", "jobs": []}, ok()])
        self.assertEqual((rc, len(st["started"])), (1, 1))

    def test_stopped_by_a_person_is_not_retried(self):
        rc, out, st, _ = self.run_it([{"conclusion": "cancelled", "jobs": LOST}, ok()])
        self.assertEqual((rc, len(st["started"])), (1, 1), out)
        self.assertIn("途中で止められた", out)

    def test_api_failures_are_read_again(self):
        rc, out, st, _ = self.run_it([ok()], fail_reads=3)
        self.assertEqual((rc, len(st["started"])), (0, 1), out)

    def test_reading_the_jobs_is_tried_again(self):
        rc, out, st, _ = self.run_it([lost(), ok()], fail_jobs=2)
        self.assertEqual((rc, len(st["started"])), (0, 2), out)

    def test_unreadable_jobs_count_as_a_real_failure(self):
        """借りられなかったと確かめられない回は、やり直さず失敗で見せる"""
        rc, _, st, _ = self.run_it([lost(), ok()], fail_jobs=9)
        self.assertEqual((rc, len(st["started"])), (1, 1))

    def test_does_not_start_another_while_one_is_unfinished(self):
        rc, out, st, slept = self.run_it([lost(10_000), ok()])
        self.assertEqual((rc, len(st["started"])), (1, 1))
        self.assertIn("時間内に終わらなかった", out)
        self.assertEqual(slept, [60] * 45)

    def test_missing_run_is_not_mistaken_for_someone_elses(self):
        """手動で始めた run（成功）が一覧にあっても、自分の run が無ければ失敗にする"""
        rc, out, st, slept = self.run_it([{**ok(), "hidden": True}])
        self.assertEqual(rc, 1)
        self.assertIn("一覧に見つからない", out)
        self.assertEqual(len(slept), 5)

    def test_cannot_start(self):
        rc, out, _, _ = self.run_it([ok()], dispatch_rc=1)
        self.assertEqual(rc, 1)
        self.assertIn("起動に失敗", out)


class WorkflowShape(unittest.TestCase):
    def setUp(self) -> None:
        with open(NIGHTLY, encoding="utf-8") as f:
            self.nightly = f.read()
        with open(SMOKE, encoding="utf-8") as f:
            self.smoke = f.read()
        with open(SCRIPT, encoding="utf-8") as f:
            self.script = f.read()

    def default(self, name: str) -> int:
        return int(re.search(r'^%s="\$\{%s:-(\d+)\}"' % (name, name), self.script, re.M).group(1))

    def test_total_wait_is_shorter_than_the_job_timeout(self):
        tries = self.default("MAX_TRIES")
        # 1 回ぶん = 一覧の待ち + 終わった後に job を読み直す分（最大 3 回）
        one = (self.default("MAX_POLLS") + 3) * self.default("POLL_SEC")
        total = tries * one + (tries - 1) * self.default("GAP_SEC")
        timeout = int(re.search(r"timeout-minutes: (\d+)", self.nightly).group(1))
        self.assertLess(total, timeout * 60)
        self.assertLess(timeout, 360, "GitHub の job は 6 時間まで")

    def test_one_run_fits_in_the_polls(self):
        """割り当て待ち 15 分 + Mac の job の時間切れ"""
        smoke_timeout = int(re.search(r"timeout-minutes: (\d+)", self.smoke).group(1))
        self.assertGreater(self.default("MAX_POLLS") * self.default("POLL_SEC"), (15 + smoke_timeout) * 60)

    def test_only_the_nightly_workflow_has_the_schedule(self):
        self.assertIn("schedule:", self.nightly)
        self.assertNotRegex(self.smoke, r"(?m)^\s*schedule:|^\s*- cron:", "両方にあると、やり直しの無い回も走る")
        self.assertIn("actions: write", self.nightly)
        self.assertIn("runs-on: ubuntu-latest", self.nightly, "Mac で待つと、借りられない問題が戻る")

    def test_run_name_carries_the_tag(self):
        """スクリプトは run の名前の末尾の (tag) で自分の run を見分ける"""
        self.assertRegex(self.smoke, r"(?m)^run-name: .*\(\$\{\{ inputs\.tag \|\| 'manual' \}\}\)$")
        self.assertRegex(self.smoke, r"(?m)^      tag:$")


if __name__ == "__main__":
    unittest.main()
