#!/usr/bin/env python3
"""アプリの予備の置き場に置くファイル一式を作る（配信元の障害に備える。2026-11-29）。

2026-11-29 の朝、配信元 (GitHub Pages) が 2 時間半ほど 404 を返した（GitHub のアカウント制限）。
その間、アプリ一式を Cloudflare に手でアップロードして使った（https://boatrace-oracle.inotaka1979.workers.dev）。
この script は、その時に手で集めたファイルを同じ内容で作る。手順は docs/RUNBOOK.md §17。

  python3 scripts/make_standby_site.py --out /tmp/standby
    → /tmp/standby/site/            アップロードするフォルダ（iPhone の Cloudflare の画面はフォルダしか選べない）
    → /tmp/standby/boatrace-oracle.zip   同じ中身の zip（ファイルは zip の直下。送る・保存する時に使う）

入れるもの（作業ツリーの今の版。公開中の版で作る時は、その commit を checkout してから実行する）:
  - アプリ本体: index.html / manifest.json / アイコン / sw.js と、sw.js の STATIC_ASSETS にあるファイル
  - 同じサイトから読むデータ: DATA_FILES と data/db/racer_log/*.json
  - 選手の写真: 今日と明日の番組表に出ている選手の分だけ（全員分は 1,600 枚を超える。上限は --max-files）
  - 404.html（無いファイルを 404 で返させる。無いと、置き場によっては index.html を 200 で返す）

ネットワークは使わない。置き場の住所は、Worker の ALLOWED_ORIGINS（シークレット）に登録する必要がある。
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

APP_FILES = ["index.html", "manifest.json", "sw.js", "icon-192.png", "icon-512.png"]

# アプリが同じサイトから読むデータ（assets/app.js の 'data/...' の参照と同じ。無いファイルは飛ばす）
DATA_FILES = [
    "data/db/community_weights.json",
    "data/db/form.json",
    "data/db/gbdt_model.json",
    "data/db/racerDB.json",
    "data/db/racer_ext.json",
    "data/db/racer_stats_view.json",
    "data/db/stadiumDB.json",
    "data/db/venue_traits.json",
    "data/odds/today.json",
    "data/orig_exhibition/today.json",
    "data/previews/today.json",
    "data/programs/today.json",
    "data/racedata/series.json",
    "data/racedata/today.json",
    "data/results/today.json",
    "data/schedule/day_labels.json",
    "data/schedule/next_open.json",
    "data/schedule/tomorrow.json",
    "data/tide/today.json",
]
DATA_DIRS = ["data/db/racer_log"]
# 日付ごとのファイル (YYYYMMDD.json) のうち、新しい方からこの数だけ（2026-12-29: 前の日までの結果。アプリは 7 日前まで読む）
RECENT_DIRS = {"data/results": 8}

# 写真を入れる選手を決める番組表（今日・明日）
PROGRAM_FILES = ["data/programs/today.json", "data/schedule/programs_tomorrow.json"]

NOT_FOUND_HTML = (
    '<!doctype html><html lang="ja"><head><meta charset="utf-8">'
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found</title></head>'
    '<body><p>ページが見つかりません。</p><p><a href="/">BoatRace Oracle を開く</a></p></body></html>\n'
)

DEFAULT_MAX_FILES = 1000


def static_assets(root: Path) -> list[str]:
    """sw.js の STATIC_ASSETS にあるファイル（'./' と APP_FILES にあるものを除く）。"""
    src = (root / "sw.js").read_text(encoding="utf-8")
    m = re.search(r"const STATIC_ASSETS\s*=\s*\[(.*?)\];", src, re.S)
    if not m:
        raise ValueError("sw.js に STATIC_ASSETS が見つからない")
    out = []
    for path in re.findall(r"'\./([^']+)'", m.group(1)):
        if path not in APP_FILES and path not in out:
            out.append(path)
    return out


def racer_ids(root: Path) -> list[int]:
    """今日・明日の番組表に出ている選手の登録番号（読めないファイルは飛ばす）。"""
    ids: set[int] = set()
    for rel in PROGRAM_FILES:
        try:
            doc = json.loads((root / rel).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        for row in doc.get("programs") or []:
            for boat in (row or {}).get("boats") or []:
                try:
                    n = int((boat or {}).get("racer_number") or 0)
                except (TypeError, ValueError):
                    n = 0
                if n > 0:
                    ids.add(n)
    return sorted(ids)


def collect(root: Path, max_files: int = DEFAULT_MAX_FILES) -> tuple[list[str], dict]:
    """入れるファイルの一覧（root からの相対パス）と、内訳。"""
    files: list[str] = []
    missing: list[str] = []
    for rel in APP_FILES + static_assets(root):
        if not (root / rel).is_file():
            raise FileNotFoundError(f"アプリ本体のファイルが無い: {rel}")
        files.append(rel)
    for rel in DATA_FILES:
        if (root / rel).is_file():
            files.append(rel)
        else:
            missing.append(rel)
    for d in DATA_DIRS:
        for p in sorted((root / d).glob("*.json")) if (root / d).is_dir() else []:
            files.append(p.relative_to(root).as_posix())
    for d, n in RECENT_DIRS.items():
        dated = sorted(p for p in (root / d).glob("*.json") if re.fullmatch(r"\d{8}", p.stem)) if (root / d).is_dir() else []
        files.extend(p.relative_to(root).as_posix() for p in dated[-n:])

    room = max_files - len(files) - 1  # 404.html の分
    ids = racer_ids(root)
    photos = [f"data/photos/{n}.jpg" for n in ids if (root / f"data/photos/{n}.jpg").is_file()]
    dropped = max(0, len(photos) - max(0, room))
    photos = photos[: max(0, room)]
    files.extend(photos)
    info = {
        "files": len(files) + 1,
        "racers": len(ids),
        "photos": len(photos),
        "photos_dropped": dropped,
        "missing_data": missing,
    }
    return files, info


def build(root: Path, out: Path, max_files: int = DEFAULT_MAX_FILES) -> dict:
    files, info = collect(root, max_files)
    site = out / "site"
    if site.exists():
        shutil.rmtree(site)
    for rel in files:
        dst = site / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(root / rel, dst)
    (site / "404.html").write_text(NOT_FOUND_HTML, encoding="utf-8")

    zpath = out / "boatrace-oracle.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for p in sorted(site.rglob("*")):
            if p.is_file():
                z.write(p, p.relative_to(site).as_posix())  # zip の直下に index.html が来る
    info["bytes"] = sum(p.stat().st_size for p in site.rglob("*") if p.is_file())
    info["site"] = str(site)
    info["zip"] = str(zpath)
    return info


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", required=True, help="出力先のフォルダ（site/ と boatrace-oracle.zip を作る）")
    ap.add_argument("--max-files", type=int, default=DEFAULT_MAX_FILES, help="ファイル数の上限（超える分は写真を減らす）")
    args = ap.parse_args(argv)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    info = build(ROOT, out, args.max_files)
    print(f"files={info['files']} bytes={info['bytes']} photos={info['photos']}/{info['racers']} dropped={info['photos_dropped']}")
    if info["missing_data"]:
        print("無かったデータ（飛ばした）: " + ", ".join(info["missing_data"]))
    print("フォルダ: " + info["site"])
    print("zip:      " + info["zip"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
