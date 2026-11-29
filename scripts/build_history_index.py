#!/usr/bin/env python3
"""docs/history/README.md の「一覧」を、各ファイルの見出しから作り直す。

  python3 scripts/build_history_index.py          # 一覧を書き直す
  python3 scripts/build_history_index.py --check  # 書き直す必要があれば exit 1（テストが使う）

背景（2026-11-29）: 作業の経過（修正履歴・記録）は CLAUDE.md に足し続けて 27 万バイトになり、作業のたびに
全文が読み込まれていた。経過は docs/history/ に移し、CLAUDE.md には決まりと現在の状態だけを残した。
経過は「必要な節だけ読む」ものになったので、どのファイルに何があるかの一覧が要る。手で保つと必ず古くなるので、
見出しから作る。

見出しの形: `## 修正履歴 (YYYY-MM-DD: 題)` / `## 記録 (YYYY-MM-DD: 題)`（日付は `2026-11-27〜28` のような範囲も可）。
README.md のうち書き直すのは、2 つの目印の間だけ（その外は手で書いた説明）。
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HISTORY_DIR = ROOT / "docs" / "history"
README = "README.md"
BEGIN = "<!-- 一覧ここから（scripts/build_history_index.py が書く。手で直さない） -->"
END = "<!-- 一覧ここまで -->"

HEADING = re.compile(r"^## (修正履歴|記録) \((\d{4}-\d{2}-\d{2}[^:：)]*)[:：]\s*(.*)\)\s*$")
ANY_H2 = re.compile(r"^## ")


def history_files(directory: Path) -> list[Path]:
    """経過のファイル（README.md 以外の *.md）を名前順に。"""
    return sorted(p for p in directory.glob("*.md") if p.name != README)


def headings(path: Path) -> tuple[list[tuple[str, str, str]], list[str]]:
    """(種類, 日付, 題) の一覧と、形の合わない `## ` 見出しの一覧。"""
    found: list[tuple[str, str, str]] = []
    bad: list[str] = []
    for line in path.read_text(encoding="utf-8").split("\n"):
        if not ANY_H2.match(line):
            continue
        m = HEADING.match(line)
        if m:
            found.append((m.group(1), m.group(2), m.group(3).strip()))
        else:
            bad.append(line)
    return found, bad


def build_index(directory: Path) -> tuple[str, list[str]]:
    """目印の間に入れる文と、問題の一覧（形の合わない見出し・空のファイル）。"""
    out: list[str] = []
    problems: list[str] = []
    for path in history_files(directory):
        found, bad = headings(path)
        problems += [f"{path.name}: 見出しの形が違う: {b}" for b in bad]
        if not found:
            problems.append(f"{path.name}: 節が 1 つも無い")
        # 大きさは書かない（本文を少し直しただけで一覧が古くなり、テストが落ちるため）
        out.append(f"### [{path.name}]({path.name})（{len(found)} 節）")
        out.append("")
        for kind, date, title in found:
            tag = "記録: " if kind == "記録" else ""
            out.append(f"- {date} {tag}{title}")
        out.append("")
    return "\n".join(out).rstrip("\n"), problems


def render(readme_text: str, index: str) -> str:
    """README の目印の間を index に置き換えた文。目印が無ければ ValueError。"""
    a = readme_text.find(BEGIN)
    b = readme_text.find(END)
    if a < 0 or b < 0 or b < a:
        raise ValueError("README.md に一覧の目印（ここから / ここまで）が無い")
    return readme_text[: a + len(BEGIN)] + "\n\n" + index + "\n\n" + readme_text[b:]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true", help="書き直さず、古ければ exit 1")
    ap.add_argument("--dir", default=str(HISTORY_DIR), help="経過のフォルダ（テスト用）")
    args = ap.parse_args(argv)
    directory = Path(args.dir)
    readme = directory / README
    index, problems = build_index(directory)
    for p in problems:
        print("NG " + p, file=sys.stderr)
    try:
        current = readme.read_text(encoding="utf-8")
        wanted = render(current, index)
    except (OSError, ValueError) as e:
        print(f"NG {readme}: {e}", file=sys.stderr)
        return 1
    if problems:
        return 1
    if wanted == current:
        print("一覧は最新です")
        return 0
    if args.check:
        print("NG docs/history/README.md の一覧が古い。python3 scripts/build_history_index.py で作り直す", file=sys.stderr)
        return 1
    readme.write_text(wanted, encoding="utf-8")
    print("一覧を書き直しました: " + str(readme))
    return 0


if __name__ == "__main__":
    sys.exit(main())
