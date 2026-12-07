"""dependabot-automerge.yml: ほかのチェックを待ってから merge する（2026-12-08）

実害: 2026-11-11 に入れた自動 merge は、一度も働いていなかった。`gh pr checks --watch` が、この job 自身
（automerge）の完了も待つので、必ず 25 分の時間切れで中止になっていた（#314・#330 は利用者が手で merge。
#390 lxml 6.2.1 は gate / test / typecheck / a11y が 3 分で成功したのに、automerge だけ 25 分で中止）。

ここで固定すること（step「Wait for the other checks and merge」のスクリプトを、偽の gh で実際に動かす）:
  1. この job と同じ名前のチェック（自分・前の回の自分）は見ない。ほかが終われば merge する
  2. ほかのチェックが動いている間・gate がまだ無い間は待つ
  3. どれか 1 つでも success / skipped / neutral 以外で終わったら merge しない（job は成功で終える）
  4. gh api の一時的な失敗は次の回に読み直す。MAX_POLLS 回で終わらなければ merge しない
  5. 待つ時間（既定 40 回 × 30 秒）は job の時間切れより短い。major は従来どおり merge しない

  python3 -m unittest scripts.tests.test_dependabot_automerge_workflow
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
WORKFLOW = os.path.join(ROOT, ".github", "workflows", "dependabot-automerge.yml")
STEP_NAME = "Wait for the other checks and merge"
REPO = "inotaka1979/boatrace-ai"
TITLE = "deps(pip): bump lxml from 6.1.3 to 6.2.1 in /scripts"


def _text() -> str:
    with open(WORKFLOW, encoding="utf-8") as f:
        return f.read()


def step_block(text: str, name: str) -> str:
    """名前が name の step（次の step・job の手前まで）の行。"""
    m = re.search(r"^(\s*)- name: %s\s*$" % re.escape(name), text, re.M)
    if not m:
        return ""
    indent = m.group(1)
    rest = text[m.end():]
    nxt = re.search(r"^%s- |^\S" % re.escape(indent), rest, re.M)
    return m.group(0) + (rest[: nxt.start()] if nxt else rest)


def run_script(text: str, name: str) -> str:
    """step の `run: |` の中身（YAML の字下げを外したもの。GitHub が bash に渡すもの）。"""
    block = step_block(text, name)
    m = re.search(r"^(\s*)run: \|\s*$", block, re.M)
    if not m:
        return ""
    key_indent = len(m.group(1))
    lines = block[m.end():].split("\n")[1:]
    body = []
    for line in lines:
        if line.strip() == "":
            body.append("")
            continue
        if len(line) - len(line.lstrip(" ")) <= key_indent:
            break
        body.append(line)
    while body and body[-1] == "":
        body.pop()
    width = min(len(x) - len(x.lstrip(" ")) for x in body if x)
    return "\n".join(x[width:] for x in body) + "\n"


FAKE_GH = r"""#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ["FAKE_GH_LOG"], "a", encoding="utf-8") as f:
    f.write(json.dumps(args) + "\n")
if args[:1] == ["api"]:
    path = os.environ["FAKE_GH_STATE"]
    with open(path, encoding="utf-8") as f:
        st = json.load(f)
    resp = st["responses"][min(st["i"], len(st["responses"]) - 1)]
    st["i"] += 1
    with open(path, "w", encoding="utf-8") as f:
        json.dump(st, f)
    if resp == "FAIL":
        sys.stderr.write("HTTP 502: Bad Gateway\n")
        sys.exit(1)
    sys.stdout.write(json.dumps(resp))
    sys.exit(0)
if args[:2] == ["pr", "view"]:
    print(os.environ["FAKE_TITLE"])
    sys.exit(0)
if args[:2] == ["pr", "merge"]:
    sys.exit(int(os.environ.get("FAKE_GH_MERGE_RC", "0")))
sys.exit(2)
"""

FAKE_SLEEP = """#!/bin/sh
echo "$@" >> "$FAKE_SLEEP_LOG"
exit 0
"""


def cr(name: str, status: str = "completed", conclusion: str | None = "success") -> dict:
    return {"name": name, "status": status, "conclusion": conclusion if status == "completed" else None}


def runs(*items: dict) -> dict:
    return {"total_count": len(items), "check_runs": list(items)}


# #390（2026-12-07 の実際の並び）: ほかの 4 つは成功、自分だけが動いている
PR390 = runs(cr("test"), cr("automerge", "in_progress"), cr("typecheck"), cr("a11y"), cr("gate"))


class Harness:
    def __init__(self) -> None:
        self.dir = tempfile.mkdtemp(prefix="automerge_")
        self.bin = os.path.join(self.dir, "bin")
        os.mkdir(self.bin)
        for fname, body in (("gh", FAKE_GH), ("sleep", FAKE_SLEEP)):
            p = os.path.join(self.bin, fname)
            with open(p, "w", encoding="utf-8") as f:
                f.write(body)
            os.chmod(p, os.stat(p).st_mode | stat.S_IEXEC)
        self.script = os.path.join(self.dir, "step.sh")
        with open(self.script, "w", encoding="utf-8") as f:
            f.write(run_script(_text(), STEP_NAME))

    def close(self) -> None:
        shutil.rmtree(self.dir, ignore_errors=True)

    def run(self, responses: list, max_polls: int = 5, merge_rc: int = 0):
        state = os.path.join(self.dir, "state.json")
        log = os.path.join(self.dir, "gh.log")
        sleeps = os.path.join(self.dir, "sleep.log")
        for p in (log, sleeps):
            if os.path.exists(p):
                os.remove(p)
        with open(state, "w", encoding="utf-8") as f:
            json.dump({"i": 0, "responses": responses}, f)
        env = dict(os.environ)
        env.update({
            "PATH": self.bin + os.pathsep + env.get("PATH", ""),
            "FAKE_GH_STATE": state, "FAKE_GH_LOG": log, "FAKE_SLEEP_LOG": sleeps, "FAKE_TITLE": TITLE,
            "FAKE_GH_MERGE_RC": str(merge_rc),
            "GH_TOKEN": "dummy", "PR": "390", "SHA": "4fd7ed164512cea524b7562af5df56a006cd0841",
            "GITHUB_REPOSITORY": REPO, "UPDATE_TYPE": "version-update:semver-patch", "MAX_POLLS": str(max_polls),
        })
        p = subprocess.run(["bash", self.script], env=env, capture_output=True, text=True, timeout=60)
        calls = []
        if os.path.exists(log):
            with open(log, encoding="utf-8") as f:
                calls = [json.loads(line) for line in f if line.strip()]
        n_sleep = 0
        if os.path.exists(sleeps):
            with open(sleeps, encoding="utf-8") as f:
                n_sleep = sum(1 for line in f if line.strip())
        return p.returncode, p.stdout, calls, n_sleep


def api_calls(calls: list) -> list:
    return [c for c in calls if c[:1] == ["api"]]


def merges(calls: list) -> list:
    return [c for c in calls if c[:2] == ["pr", "merge"]]


@unittest.skipUnless(shutil.which("jq") and shutil.which("bash"), "jq と bash が要る（GitHub の runner にはある）")
class WaitAndMerge(unittest.TestCase):
    def setUp(self) -> None:
        self.h = Harness()

    def tearDown(self) -> None:
        self.h.close()

    def test_merges_390_while_this_job_is_still_running(self):
        """#390 の並び: 自分（automerge）が動いていても、ほかが終わっていれば merge する（以前は時間切れ）"""
        rc, out, calls, n_sleep = self.h.run([PR390])
        self.assertEqual(rc, 0, out)
        self.assertEqual(merges(calls), [["pr", "merge", "390", "--repo", REPO, "--squash", "--delete-branch", "--subject", TITLE]])
        self.assertIn("::notice::merged #390 (version-update:semver-patch)", out)
        self.assertEqual(len(api_calls(calls)), 1)
        self.assertEqual(api_calls(calls)[0], ["api", "repos/%s/commits/4fd7ed164512cea524b7562af5df56a006cd0841/check-runs?per_page=100" % REPO])
        self.assertEqual(n_sleep, 1, "1 回目を読む前に 30 秒待つ")

    def test_waits_while_other_checks_run(self):
        rc, out, calls, _ = self.h.run([
            runs(cr("gate", "in_progress"), cr("test", "queued"), cr("typecheck"), cr("automerge", "in_progress")),
            runs(cr("gate"), cr("test", "in_progress"), cr("typecheck"), cr("automerge", "in_progress")),
            runs(cr("gate"), cr("test"), cr("typecheck"), cr("automerge", "in_progress")),
        ])
        self.assertEqual(rc, 0, out)
        self.assertEqual(len(merges(calls)), 1)
        self.assertEqual(len(api_calls(calls)), 3, "終わるまで読み直す")

    def test_waits_until_gate_appears(self):
        """ほかのチェックが出そろう前（gate がまだ無い）には merge しない"""
        rc, out, calls, _ = self.h.run([
            runs(cr("automerge", "in_progress")),
            runs(cr("typecheck"), cr("automerge", "in_progress")),
            PR390,
        ])
        self.assertEqual(rc, 0, out)
        self.assertEqual(len(api_calls(calls)), 3)
        self.assertEqual(len(merges(calls)), 1)

    def test_no_gate_means_no_merge(self):
        rc, out, calls, n_sleep = self.h.run([runs(cr("typecheck"), cr("test"), cr("automerge", "in_progress"))], max_polls=4)
        self.assertEqual(rc, 0, out)
        self.assertEqual(merges(calls), [])
        self.assertIn("::warning::checks did not finish in time — not merging #390", out)
        self.assertEqual((len(api_calls(calls)), n_sleep), (4, 4), "MAX_POLLS 回で止める")

    def test_gate_skipped_is_not_enough(self):
        rc, out, calls, _ = self.h.run([runs(cr("gate", conclusion="skipped"), cr("test"), cr("automerge", "in_progress"))], max_polls=3)
        self.assertEqual(rc, 0, out)
        self.assertEqual(merges(calls), [])

    def test_failed_check_blocks_merge(self):
        for concl in ("failure", "cancelled", "timed_out", "action_required", "stale", None):
            with self.subTest(conclusion=concl):
                rc, out, calls, _ = self.h.run([runs(cr("gate"), cr("test", conclusion=concl), cr("automerge", "in_progress"))])
                self.assertEqual(rc, 0, "job は成功で終える（Dependabot の PR に赤を付けない）")
                self.assertEqual(merges(calls), [])
                self.assertIn("::warning::checks failed (test=%s) — not merging #390" % (concl or "null"), out)
                self.assertEqual(len(api_calls(calls)), 1, "失敗を見たら、それ以上待たない")

    def test_failure_seen_while_others_still_run(self):
        rc, out, calls, _ = self.h.run([runs(cr("gate", "in_progress"), cr("typecheck", conclusion="failure"), cr("automerge", "in_progress"))])
        self.assertEqual(merges(calls), [])
        self.assertIn("typecheck=failure", out)

    def test_ignores_earlier_runs_of_this_job(self):
        """前の回の自分（中止・失敗で終わった automerge）があっても merge する"""
        rc, out, calls, _ = self.h.run([runs(
            cr("gate"), cr("test"), cr("automerge", conclusion="cancelled"), cr("automerge", conclusion="failure"),
            cr("automerge", "in_progress"),
        )])
        self.assertEqual(rc, 0, out)
        self.assertEqual(len(merges(calls)), 1)

    def test_skipped_and_neutral_checks_are_fine(self):
        rc, out, calls, _ = self.h.run([runs(cr("gate"), cr("lighthouse", conclusion="skipped"), cr("e2e", conclusion="neutral"), cr("automerge", "in_progress"))])
        self.assertEqual(rc, 0, out)
        self.assertEqual(len(merges(calls)), 1)

    def test_api_failure_is_retried(self):
        rc, out, calls, _ = self.h.run(["FAIL", "FAIL", PR390])
        self.assertEqual(rc, 0, out)
        self.assertEqual(len(api_calls(calls)), 3)
        self.assertEqual(len(merges(calls)), 1)

    def test_api_failures_until_the_end(self):
        rc, out, calls, _ = self.h.run(["FAIL"], max_polls=3)
        self.assertEqual(rc, 0, out)
        self.assertEqual(merges(calls), [])
        self.assertIn("did not finish in time", out)

    def test_merge_failure_is_reported(self):
        rc, out, calls, _ = self.h.run([PR390], merge_rc=1)
        self.assertEqual(rc, 0, out)
        self.assertEqual(len(merges(calls)), 1)
        self.assertIn("::warning::merge failed for #390", out)
        self.assertNotIn("::notice::merged", out)


class WorkflowShape(unittest.TestCase):
    def setUp(self) -> None:
        self.text = _text()
        self.script = run_script(self.text, STEP_NAME)

    def test_step_found(self):
        self.assertIn("gh pr merge", self.script)

    def test_does_not_wait_on_itself_with_gh_pr_checks(self):
        code = "\n".join(line for line in self.text.splitlines() if not line.lstrip().startswith("#"))
        self.assertNotIn("gh pr checks", code, "gh pr checks --watch は、この job 自身の完了も待つ")

    def test_self_name_matches_the_job(self):
        m = re.search(r"^SELF=(\S+)$", self.script, re.M)
        self.assertTrue(m, "SELF が無い")
        jobs = re.search(r"^jobs:\n  ([A-Za-z0-9_-]+):", self.text, re.M)
        self.assertTrue(jobs)
        self.assertEqual(m.group(1), jobs.group(1), "job の名前を変えたら SELF も変える（自分を待ってしまう）")
        self.assertNotRegex(step_block(self.text, STEP_NAME) + self.text.split("jobs:")[1].split("steps:")[0], r"^\s+name: ",
                            "job に name を付けるとチェックの名前が変わる")

    def test_waiting_is_shorter_than_the_job_timeout(self):
        polls = int(re.search(r'MAX_POLLS="\$\{MAX_POLLS:-(\d+)\}"', self.script).group(1))
        interval = int(re.search(r"^\s*sleep (\d+)$", self.script, re.M).group(1))
        timeout_min = int(re.search(r"^\s+timeout-minutes: (\d+)$", self.text, re.M).group(1))
        self.assertLessEqual(polls * interval + 180, timeout_min * 60, "待ち終える前に job が時間切れになる")

    def test_major_updates_are_left_to_a_person(self):
        block = step_block(self.text, STEP_NAME)
        self.assertIn("if: steps.meta.outputs.update-type != 'version-update:semver-major'", block)

    def test_no_expressions_inside_the_script(self):
        self.assertNotIn("${{", self.script, "式は env で渡す（スクリプトの中に直接埋め込まない）")
        block = step_block(self.text, STEP_NAME)
        self.assertIn("SHA: ${{ github.event.pull_request.head.sha }}", block)


if __name__ == "__main__":
    unittest.main()
