#!/usr/bin/env python3
"""今節の得点率（目安）を、取ってある番組表と結果から計算する (2026-12-16)

利用者の依頼「各場の得点率を調べることできる？」→「アプリに入れる」。公式サイトの得点率の一覧ページ
（race/pointrank）は、この開発環境から開けず形を確かめられなかったので、ページは読まず、
リポジトリの data/{programs,results}/YYYYMMDD.json（と当日の today.json）から自前で数える。

数え方（公式とずれうる所は画面に「目安」と書く）:
  - 節の日付は data/schedule/day_labels.json の開催日タブ（今日開催の場だけ）。
  - 予選の日 = 「準優」の付くレースがある最初の日より前の日。準優が無ければ「優勝戦」の日より前。
    どちらもまだ番組表に出ていなければ、今日までの全部の日（予選中）。
  - 予選の日の確定したレースは、レース名（特選・選抜・ドリーム…）にかかわらず全部数える。ただし「トライアル」
    （グランプリのトライアルなど。別の点数・別の勝ち上がり）は数えない。
  - 翌日の番組表（data/schedule/programs_tomorrow.json）に準優・優勝戦があれば、今日が予選の最後の日と分かる（last）。
    準優の席の数（準優のレース数 × 6。seats）は、準優の日の番組表から数える（分からなければ null）。
  - 着順点: 1 着 10・2 着 8・3 着 6・4 着 4・5 着 2・6 着 1。
    事故（F・L・転覆・落水・失格・エンスト…）は 1 走に数えて 0 点。欠場は数えない。
    公式の事故の減点・ドリーム戦などの加点・場ごとの決まりは入れていない。
  - 得点率 = 得点の合計 ÷ 出走回数（小数 2 桁）。並びは得点率 → 得点 → 1 着の数。0 走の選手は最後。

出力 data/racedata/points.json:
  {"date": "YYYYMMDD", "updated_at": ..., "stadiums": {
     "<sid>": {"title": 開催名, "day_label": "4日目", "phase": "yosen" | "done", "last": bool, "seats": int | null,
               "days": [数えた日 YYYYMMDD], "races": 数えたレース数,
               "specials": [{"date", "rno", "name"}],
               "racers": [{"no", "name", "cls", "branch", "n", "pts", "rate", "rank",
                           "win", "acc", "accs", "sps", "left"}]}}}
  phase = "yosen": 予選中（今日も予選の日）/ "done": 予選が終わった（準優・優勝戦の日以降。数字は予選の最後で止まる）。
  left = 今日の予選で、まだ確定していない出走の数（予選中だけ）。
  accs = 事故の印（結果の racer_out。F・L・転・落・沈・エ・妨・不・失。知らない印は「他」）を起きた順に。
    2026-12-16 利用者の指摘「それだと減点等がわからない」: 減点の点数は節ごとに違い手元のデータに無いので、
    点数は引かずに、どの事故があったかを表に出す（公式の得点率はアプリが Worker /api/pointrank から取って並べる）。
  sps / specials = ドリーム戦（ド）・選抜戦（選。「予選選抜」は除く）に出た選手の着順（"ド1"・"選F" …）と、そのレース。
    2026-12-16 利用者の指摘「ドリーム戦等の特典も変わるはず」: 着順点は節ごとに違い（例: 江戸川の公開資料では
    記者選抜と江戸川選抜で別の表）手元のデータに無いので、通常の点で数えたうえで、どの選手が出たかを表に出す。

ネットワークは使わない。内容が変わらなければ書かない（updated_at だけの commit を作らない）。

    python3 scripts/build_points.py [--data-dir data]
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from io_utils import atomic_write_json  # noqa: E402
from time_utils import utc_iso_seconds  # noqa: E402

OUT_FILE = "points.json"
PLACE_POINTS = {1: 10, 2: 8, 3: 6, 4: 4, 5: 2, 6: 1}
ACC_CODES = {"F", "L", "転", "落", "沈", "エ", "妨", "不", "失"}  # 事故の印（accs に入れる。ほかは「他」）
NOT_STARTED = {"欠"}  # 欠場は 1 走に数えない。ほかの事故（F・L・転・落・沈・エ・妨・不・失）は 0 点で 1 走
CLASS_NAMES = {1: "A1", 2: "A2", 3: "B1", 4: "B2"}


def _load(path: str):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def _rows_date(obj, key: str) -> str:
    """ファイルの race_date（無ければ先頭の行の race_date）を YYYYMMDD で。"""
    if not isinstance(obj, dict):
        return ""
    rd = obj.get("race_date")
    if not rd:
        rows = obj.get(key) or []
        if rows and isinstance(rows[0], dict):
            rd = rows[0].get("race_date")
    return str(rd or "").replace("-", "")


def _load_day(data_dir: str, domain: str, date: str) -> list:
    """その日の行（日付付きのファイル。無ければ同じ日付の today.json）。"""
    d = _load(os.path.join(data_dir, domain, date + ".json"))
    if isinstance(d, dict) and isinstance(d.get(domain), list) and _rows_date(d, domain) in ("", date):
        return d[domain]
    d = _load(os.path.join(data_dir, domain, "today.json"))
    if isinstance(d, dict) and isinstance(d.get(domain), list) and _rows_date(d, domain) == date:
        return d[domain]
    return []


def _by_sid(rows: list) -> dict[int, list]:
    out: dict[int, list] = {}
    for r in rows:
        if isinstance(r, dict) and isinstance(r.get("race_stadium_number"), int):
            out.setdefault(r["race_stadium_number"], []).append(r)
    return out


def _is_semi(sub) -> bool:
    return isinstance(sub, str) and "準優" in sub


def _is_final(sub) -> bool:
    return isinstance(sub, str) and "優勝戦" in sub and "準優" not in sub


def _is_trial(sub) -> bool:
    return isinstance(sub, str) and "トライアル" in sub


def _special(sub) -> str:
    """ドリーム戦・選抜戦の印（"ド" / "選"）。違えば ""。着順点が節ごとに違うレース（点数は手元のデータに無い）。
    「予選選抜」「特選」「特賞」などは普通の点のことが多く、ここでは見分けない。"""
    if not isinstance(sub, str):
        return ""
    sub = sub.strip()
    if "ドリーム" in sub:
        return "ド"
    if "選抜" in sub and not sub.startswith("予選"):
        return "選"
    return ""


def _finished(r: dict) -> bool:
    """確定したレース（build_series と同じ判定。中止・未確定は boats が空か決まり手が無い）。"""
    return r.get("race_technique_number") is not None and bool(r.get("boats"))


def _cutoff(dates: list[str], progs_by_date: dict[str, list]) -> str | None:
    """予選が終わる日（その日から先は数えない）。分からなければ None。"""
    semi = next((d for d in dates if any(_is_semi(p.get("race_subtitle")) for p in progs_by_date.get(d, []))), None)
    if semi:
        return semi
    return next((d for d in dates if any(_is_final(p.get("race_subtitle")) for p in progs_by_date.get(d, []))), None)


def build_stadium(today: str, tabs: list[str], progs_by_date: dict[str, list], res_by_date: dict[str, list]) -> dict | None:
    """1 場ぶん。progs_by_date は今日までの日（と、分かれば翌日）の番組表、res_by_date は今日までの結果。"""
    dates = sorted(d for d in tabs if d <= today)
    if not dates or today not in dates:
        return None
    cut = _cutoff(sorted(tabs), progs_by_date)
    days = [d for d in dates if cut is None or d < cut]
    phase = "yosen" if (cut is None or today < cut) else "done"
    later = [d for d in sorted(tabs) if d > today]
    last = phase == "yosen" and cut is not None and bool(later) and later[0] == cut
    seats = None
    if cut is not None:
        n_semi = sum(1 for p in progs_by_date.get(cut, []) if _is_semi(p.get("race_subtitle")))
        seats = n_semi * 6 if n_semi else None

    racers: dict[str, dict] = {}

    def ent(no, b) -> dict:
        e = racers.get(no)
        if e is None:
            e = racers[no] = {"no": int(no), "name": "", "cls": "", "branch": "",
                              "n": 0, "pts": 0, "win": 0, "acc": 0, "accs": [], "sps": [], "left": 0}
        if b:
            if not e["name"] and isinstance(b.get("racer_name"), str):
                e["name"] = " ".join(b["racer_name"].replace("　", " ").split())
            c = b.get("racer_class_number")
            if not e["cls"] and c in CLASS_NAMES:
                e["cls"] = CLASS_NAMES[c]
            if not e["branch"] and isinstance(b.get("racer_branch_name"), str):
                e["branch"] = b["racer_branch_name"]
        return e

    title = ""
    n_races = 0
    specials: list[dict] = []
    for d in days:
        progs = progs_by_date.get(d, [])
        trial = {p.get("race_number") for p in progs if _is_trial(p.get("race_subtitle"))}
        progs = [p for p in progs if p.get("race_number") not in trial]
        kinds = {p.get("race_number"): _special(p.get("race_subtitle")) for p in progs}
        for p in progs:
            if kinds.get(p.get("race_number")):
                specials.append({"date": d, "rno": p.get("race_number"), "name": str(p.get("race_subtitle")).strip()})
        for p in progs:
            if not title and isinstance(p.get("race_title"), str):
                title = p["race_title"]
            for b in p.get("boats") or []:
                if b.get("racer_number"):
                    ent(str(b["racer_number"]), b)
        done_rnos = set()
        for r in res_by_date.get(d, []):
            if not _finished(r) or r.get("race_number") in trial:
                continue
            done_rnos.add(r.get("race_number"))
            n_races += 1
            kind = kinds.get(r.get("race_number"), "")
            for b in r.get("boats") or []:
                no = b.get("racer_number")
                place = b.get("racer_place_number")
                if not no or place not in PLACE_POINTS:
                    continue
                e = ent(str(no), None)
                e["n"] += 1
                e["pts"] += PLACE_POINTS[place]
                if place == 1:
                    e["win"] += 1
                if kind:
                    e["sps"].append(kind + str(place))
            for b in r.get("out_boats") or []:
                no = b.get("racer_number")
                if not no or b.get("racer_out") in NOT_STARTED:
                    continue
                e = ent(str(no), None)
                e["n"] += 1
                e["acc"] += 1
                code = b.get("racer_out")
                e["accs"].append(code if code in ACC_CODES else "他")
                if kind:
                    e["sps"].append(kind + (code if code in ACC_CODES else "他"))
        if d == today and phase == "yosen":
            for p in progs:
                if p.get("race_number") in done_rnos:
                    continue
                for b in p.get("boats") or []:
                    if b.get("racer_number") and not b.get("racer_absent"):
                        ent(str(b["racer_number"]), b)["left"] += 1

    if not racers:
        return None
    rows = list(racers.values())
    for e in rows:
        e["rate"] = round(e["pts"] / e["n"], 2) if e["n"] else None
    rows.sort(key=lambda e: (e["n"] == 0, -(e["rate"] or 0), -e["pts"], -e["win"], e["no"]))
    rank = 0
    prev = None
    for i, e in enumerate(rows, 1):
        key = (e["rate"], e["pts"], e["win"])
        if e["n"] == 0:
            e["rank"] = None
            continue
        if key != prev:
            rank = i
            prev = key
        e["rank"] = rank
    return {"title": title, "phase": phase, "last": last, "seats": seats, "days": days, "races": n_races,
            "specials": specials, "racers": rows}


def build(data_dir: str = "data") -> dict | None:
    dl = _load(os.path.join(data_dir, "schedule", "day_labels.json"))
    if not isinstance(dl, dict) or not isinstance(dl.get("stadiums"), dict):
        return None
    today = str(dl.get("date") or "")
    if len(today) != 8 or not today.isdigit():
        return None
    cache: dict[tuple[str, str], dict[int, list]] = {}

    def day(domain: str, date: str) -> dict[int, list]:
        k = (domain, date)
        if k not in cache:
            cache[k] = _by_sid(_load_day(data_dir, domain, date))
        return cache[k]

    # 翌日の番組表（前の晩に取る分）。今日の次の開催日が準優・優勝戦かを見るだけに使う
    tmr = _load(os.path.join(data_dir, "schedule", "programs_tomorrow.json"))
    tmr_date = _rows_date(tmr, "programs") if isinstance(tmr, dict) else ""
    tmr_by_sid = _by_sid(tmr.get("programs") or []) if tmr_date and isinstance(tmr.get("programs"), list) else {}

    stadiums: dict[str, dict] = {}
    for sid_s, info in sorted(dl["stadiums"].items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else 99):
        if not isinstance(info, dict) or info.get("cancelled"):
            continue
        try:
            sid = int(sid_s)
        except ValueError:
            continue
        tabs = [t.get("date") for t in info.get("tabs") or [] if isinstance(t, dict)]
        tabs = [d for d in tabs if isinstance(d, str) and len(d) == 8 and d.isdigit()]
        if today not in tabs:
            continue
        progs_by_date = {d: day("programs", d).get(sid, []) for d in tabs if d <= today}
        if tmr_date > today and tmr_date in tabs:
            progs_by_date[tmr_date] = tmr_by_sid.get(sid, [])
        res_by_date = {d: day("results", d).get(sid, []) for d in tabs if d <= today}
        st = build_stadium(today, tabs, progs_by_date, res_by_date)
        if st:
            st["day_label"] = info.get("label") if isinstance(info.get("label"), str) else ""
            stadiums[str(sid)] = st
    return {"date": today, "updated_at": utc_iso_seconds(), "stadiums": stadiums}


def _same(a, b) -> bool:
    if not isinstance(a, dict) or not isinstance(b, dict):
        return False
    return {k: v for k, v in a.items() if k != "updated_at"} == {k: v for k, v in b.items() if k != "updated_at"}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--data-dir", default="data")
    args = ap.parse_args()
    out = build(args.data_dir)
    if out is None:
        print("build_points: day_labels が無い → skip")
        return 0
    path = os.path.join(args.data_dir, "racedata", OUT_FILE)
    if _same(_load(path), out):
        print(f"build_points: {out['date']} 変化なし")
        return 0
    atomic_write_json(path, out)
    n = sum(len(s["racers"]) for s in out["stadiums"].values())
    print(f"build_points: {out['date']} {len(out['stadiums'])} 場 / {n} 選手")
    return 0


if __name__ == "__main__":
    sys.exit(main())
