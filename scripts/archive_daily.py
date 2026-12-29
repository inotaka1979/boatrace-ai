#!/usr/bin/env python3
"""日次アーカイブ + retention (PR-7 / PR-11 拡張, 2026-07-26)。

data/{programs,previews,odds,results}/today.json を data/<domain>/<YYYYMMDD>.json に
コピーし、KEEP_DAYS より古い日次ファイルを削除する。これにより:
  - aggregate_form.py が過去日の results を登番へ join できる（過去日 programs が必要）
  - backtest_offline.mjs がフル入力（programs/previews/odds/results）を蓄積できる

retention: レビュー D1/B-06 の repo 肥大を抑えるため working tree を KEEP_DAYS 日に
制限する。git 履歴は増えるため、恒久解はデータ専用 orphan ブランチ（設計書 P2-9）。
その分離までの実務的な bound として本 retention を置く。

silent success 禁止: アーカイブした domain 数を stdout に出し、0 なら exit 5。
"""

from __future__ import annotations

import datetime
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from io_utils import atomic_write_json  # noqa: E402
from time_utils import jst_now  # noqa: E402

DOMAINS = ("programs", "previews", "odds", "results")
KEEP_DAYS = 45
# 2026-11-20: results は 180 日残す（1 日 ~200KB、180 日で ~36MB）。登録番号・進入・ST・決まり手が入った
#   結果 (scrape_results の解析版 2) は単体で選手の長期集計に使える。programs / previews / odds は 1 日
#   ~650 / 110 / 80KB と大きく、長期集計は aggregate_racer_stats.py が月別に畳んで data/db に残すので 45 日のまま。
KEEP_DAYS_BY_DOMAIN = {"results": 180}
_DATED = re.compile(r"^\d{8}\.json$")


def archive_date(obj: dict, now: datetime.datetime) -> str:
    """アーカイブ日を決める。中身の race_date 優先（"YYYY-MM-DD" と "YYYYMMDD" の両方）、無ければ JST 当日。

    2026-12-29: results は race_date が各レースの行にだけあるので、行の一番新しい日付を見る。odds / previews の
      "YYYYMMDD" も読む。それまではどちらも「無い」扱いで、朝や深夜の run が前の日の中身を今日の日付で保存していた。
    """
    dates = [obj.get("race_date")]
    dates += [r.get("race_date") for r in obj.get("results") or [] if isinstance(r, dict)]
    days = [str(d)[:10].replace("-", "") for d in dates if d]
    days = [d for d in days if re.fullmatch(r"\d{8}", d)]
    return max(days) if days else now.strftime("%Y%m%d")


def prune(dirpath: str, keep_days: int, now: datetime.datetime) -> int:
    """dirpath 内の YYYYMMDD.json のうち keep_days より古いものを削除。件数を返す。"""
    cutoff = now.date() - datetime.timedelta(days=keep_days)
    removed = 0
    if not os.path.isdir(dirpath):
        return 0
    for fn in os.listdir(dirpath):
        if not _DATED.match(fn):
            continue   # today.json 等は対象外
        try:
            d = datetime.date(int(fn[:4]), int(fn[4:6]), int(fn[6:8]))
        except ValueError:
            continue
        if d < cutoff:
            try:
                os.remove(os.path.join(dirpath, fn))
                removed += 1
            except OSError:
                pass
    return removed


def archive_domain(domain: str, now: datetime.datetime) -> str | None:
    """data/<domain>/today.json を日次ファイルにコピーし prune。アーカイブ日を返す。"""
    src = os.path.join("data", domain, "today.json")
    if not os.path.exists(src):
        return None
    try:
        with open(src, "r", encoding="utf-8") as f:
            obj = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        print(f"  skip {domain}: {type(e).__name__}: {e}")
        return None
    date = archive_date(obj, now)
    dst = os.path.join("data", domain, f"{date}.json")
    # 2026-12-29: 過ぎた日のファイルがもうあれば触らない（後追い backfill_archive が足した分を消さない）
    if date < now.strftime("%Y%m%d") and os.path.exists(dst):
        print(f"  {domain}: {dst} は前の日の分で保存済み → そのまま")
    else:
        atomic_write_json(dst, obj)
    pruned = prune(os.path.join("data", domain), KEEP_DAYS_BY_DOMAIN.get(domain, KEEP_DAYS), now)
    print(f"  {domain}: → {dst} (pruned {pruned})")
    return date


def main() -> int:
    now = jst_now()
    n = 0
    for dom in DOMAINS:
        if archive_domain(dom, now):
            n += 1
    print(f"archived {n}/{len(DOMAINS)} domains (retention {KEEP_DAYS}d, results {KEEP_DAYS_BY_DOMAIN['results']}d)")
    if n == 0:
        print("::warning::no today.json found to archive", file=sys.stderr)
        return 5
    return 0


if __name__ == "__main__":
    sys.exit(main())
