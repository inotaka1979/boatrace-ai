#!/usr/bin/env python3
"""選手・モーターの長期集計 (2026-11-20)。

日次アーカイブ (data/results・previews・programs/YYYYMMDD.json) は 45〜180 日で消えるため、確定した日を
1 日ずつ月別の集計に畳み込み、data/db/racer_stats.json に最大 MONTHS_KEPT か月残す。
アプリ用には直近の窓で合算した小さい data/db/racer_stats_view.json を書く。

集計するもの（選手は登録番号、モーターは場 × モーター番号）:
  c   コース別 [出走, 1着, 2連対, 3連対]
  kw  コース別の勝ち決まり手 {決まり手番号: 回数}（1 コースなら逃げ率）
  l1  1 コースで負けたときの勝者の決まり手（2 差され / 3 捲られ / 4 捲られ差し / 5 抜かれ / 6 恵まれ）
  st  本番 ST [合計, 件数, F 回数, L 回数]（F / L は合計に入れない）
  sz  本番 ST − 展示 ST [合計, 絶対値の合計, 件数]（展示と本番のスタートのズレ）
  motor  [出走, 1着, 2連対, 3連対]

入力の条件:
  * 結果は scrape_results の解析版 2 (`_parse_v >= 2`: 登録番号・進入コース・ST・決まり手を実際に読んだもの)
    だけを使う。旧版は決まり手が常に 1 (逃げ)、進入 = 枠番だったため集計を汚す。
  * 今日 (JST) の日付は畳まない（結果が揃っていない）。確定レースの 90% 以上が解析版 2 の日だけを畳み、
    畳んだ日は processed に記録して二度と足さない（月別の加算なので二重計上を防ぐ）。

上流の過去日で埋める (2026-12-05):
  * 自前の解析版 2 は 2026-11-20 からしか無く、「12 か月」の欄が 16 日分だった（選手 1 人の出走は中央値 9）。
    view の窓（直近 VIEW_MONTHS か月）で、まだ畳んでいない日を、上流 (openapi) の過去日のファイル
    （results・previews・programs の v2/YYYY/YYYYMMDD.json）で畳む（upstream_to_local で手元の形に直してから fold_day）。
  * 新しい日から順に、1 回の実行で BACKFILL_SEC 秒まで（scrape_all の上限 180 秒の中。取りかけの日は
    BACKFILL_GRACE_SEC 秒まで続け、過ぎたら畳まずに次の回へ。手元で畳んだ分は、取りに行く前に書く）。通信が失敗したら、
    その日で止める（畳んだ日の並びに穴を作らない）。上流に無い (404) 日は、7 日より前なら「無い日」として 0 件で記録する。
  * 手元に解析版 2 の結果がある日は、手元で畳む（ここでは取らない）。前の日は手元に任せる（2 日前より前だけ取る）。

モーターの入れ替え (2026-12-05):
  * その日の番組表で、その場のモーター 2 連率が 0 の艇が半分以上（12 艇以上のうち）= その場でモーターを入れ替えた
    （入れ替えた後の最初の節は、2 連率が 0 のまま配られる）。入れ替えの日 (motor_epoch) より前の日のモーターは数えない。
    時の順に足している時（今日の分）は、その場のモーターの数字を消してから足す。60 日以内の 0 の日は同じ入れ替え。
  * モーターの版 (motor_v) が古い集計は、手元に残っている日からモーターだけを作り直す（それまでは入れ替えを見ていなかった）。

    python3 scripts/aggregate_racer_stats.py [--data data] [--today YYYYMMDD] [--backfill-sec 秒 | --no-backfill]
"""

from __future__ import annotations

import argparse
import datetime
import glob
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from io_utils import atomic_write_json  # noqa: E402
from time_utils import utc_iso_seconds  # noqa: E402

JST = datetime.timezone(datetime.timedelta(hours=9))
MONTHS_KEPT = 24
VIEW_MONTHS = 12          # 選手: 直近 12 か月
MOTOR_VIEW_MONTHS = 6     # モーター: 直近 6 か月（場ごとに年 1 回程度入れ替わる）
MIN_V2_RATIO = 0.9
STATS_FILE = "racer_stats.json"
VIEW_FILE = "racer_stats_view.json"
_DATED = re.compile(r"^(\d{8})\.json$")

UPSTREAM_URL = "https://boatraceopenapi.github.io/{kind}/v2/{y}/{ymd}.json"
BACKFILL_SEC = 110             # 1 回の実行で上流の過去日を取り始める時間の上限（scrape_all の上限 180 秒の中）
BACKFILL_GRACE_SEC = 20        # 上限を過ぎても取りかけの日を続けてよい時間。過ぎたら、その日は畳まずに次の回へ
FETCH_TIMEOUT = 20             # 上流への 1 件の時間切れ（秒）。最も遅くて 110 + 20 + 20 秒で終わる
BACKFILL_MIN_AGE_DAYS = 2      # 上流から取るのは 2 日前より前の日だけ（前の日は手元の結果で畳む）
UPSTREAM_MISSING_AGE_DAYS = 7  # 上流に無い (404) 日を「無い日」と決めるのは、7 日より前の日だけ
FETCH_INTERVAL = 0.1           # 上流への 1 件ごとの間（1 件ずつ取る）
MOTOR_V = 2                    # モーターの集計の版（2 = 入れ替えの日をまたがない）
EPOCH_ZERO_RATIO = 0.5         # その場の番組表でモーター 2 連率 0 の艇がこの割合以上 = 入れ替えた
EPOCH_MIN_ENTRIES = 12
EPOCH_GAP_DAYS = 60            # 入れ替えの後、60 日以内の「0 の日」は同じ入れ替え


def _load(path: str):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError):
        return None


def _empty_stats() -> dict:
    return {"version": 1, "processed": {}, "racers": {}, "motors": {}, "motor_v": MOTOR_V, "motor_epoch": {},
            "motor_last": ""}


def _bump(arr: list, idx_vals: list[tuple[int, float]]) -> None:
    for i, v in idx_vals:
        arr[i] += v


def _vec(d: dict, key: str, n: int) -> list:
    v = d.get(key)
    if not isinstance(v, list) or len(v) != n:
        v = [0] * n
        d[key] = v
    return v


def _finished(r: dict) -> bool:
    return bool(r.get("race_technique_number")) and sum(
        1 for b in r.get("boats") or [] if isinstance(b.get("racer_place_number"), int)) >= 3


def day_quality(results: dict | None) -> tuple[int, int]:
    """(確定レース数, うち解析版 2 の数)"""
    rs = [r for r in (results or {}).get("results") or [] if _finished(r)]
    return len(rs), sum(1 for r in rs if (r.get("_parse_v") or 0) >= 2)


def _day_num(ymd: str) -> int:
    return datetime.date(int(ymd[:4]), int(ymd[4:6]), int(ymd[6:8])).toordinal()


def motor_epoch_venues(programs: dict | None) -> set:
    """その日の番組表で、モーターを入れ替えた場（モーター 2 連率 0 の艇が半分以上・12 艇以上のうち）。

    入れ替えた後の最初の節は、番組表のモーター 2 連率が 0 のまま配られる（2026-10 宮島・2026-11 若松で 72 / 72）。
    """
    cnt: dict = {}
    for p in (programs or {}).get("programs") or []:
        sid = p.get("race_stadium_number")
        for b in p.get("boats") or []:
            v = b.get("racer_assigned_motor_top_2_percent")
            if not b.get("racer_assigned_motor_number") or isinstance(v, bool) or not isinstance(v, (int, float)):
                continue
            c = cnt.setdefault(sid, [0, 0])
            c[0] += 1
            c[1] += v == 0
    return {sid for sid, (n, z) in cnt.items() if n >= EPOCH_MIN_ENTRIES and z >= EPOCH_ZERO_RATIO * n}


def _note_epoch(stats: dict, sid: str, date: str, chronological: bool) -> None:
    """その場で date にモーターを入れ替えたと記録する（chronological = 時の順に足している = 今日の分）。"""
    epochs = stats.setdefault("motor_epoch", {})
    cur = epochs.get(sid)
    if cur:
        gap = _day_num(date) - _day_num(cur)
        if 0 <= gap < EPOCH_GAP_DAYS:
            return  # 同じ入れ替えの後の日（最初の節は 2 連率 0 のまま）
        if -EPOCH_GAP_DAYS < gap < 0:
            epochs[sid] = date  # 後追い（新しい日から古い日へ）で見つけた、同じ入れ替えの前の日 → 始まりを早める
            return
        if gap <= -EPOCH_GAP_DAYS:
            return  # 後追いで見つけた、前の入れ替え → 使わない（今の入れ替えより前の日は、もともと数えない）
    if chronological:
        stats.setdefault("motors", {}).pop(sid, None)  # 入れ替える前のモーターの数字を消す
    epochs[sid] = date


def fold_day(stats: dict, date: str, results: dict, previews: dict | None, programs: dict | None,
             motors_only: bool = False) -> int:
    """1 日分を月別集計に足す。足したレース数を返す。motors_only = モーターだけ（作り直しに使う）。"""
    month = date[:6]
    pv_idx = {}
    for p in (previews or {}).get("races") or []:
        pv_idx[(p.get("stadium"), p.get("race"))] = p.get("boats") or {}
    motor_idx = {}
    for p in (programs or {}).get("programs") or []:
        for b in p.get("boats") or []:
            motor_idx[(p.get("race_stadium_number"), p.get("race_number"), b.get("racer_boat_number"))] = \
                b.get("racer_assigned_motor_number")
    # モーターの入れ替え: 足し終えたいちばん新しい日より後の日 = 時の順（今日の分）、前の日 = 後追い
    last = stats.get("motor_last") or ""
    for esid in motor_epoch_venues(programs):
        _note_epoch(stats, str(esid), date, chronological=date > last)
    if date > last:
        stats["motor_last"] = date
    epochs = stats.get("motor_epoch") or {}
    racers = stats.setdefault("racers", {})
    motors = stats.setdefault("motors", {})
    n = 0
    for r in (results or {}).get("results") or []:
        if not _finished(r) or (r.get("_parse_v") or 0) < 2:
            continue
        sid, rno = r.get("race_stadium_number"), r.get("race_number")
        tech = None if r.get("technique_unknown") else r.get("race_technique_number")
        boats = [b for b in r.get("boats") or [] if isinstance(b.get("racer_place_number"), int)]
        winner = next((b for b in boats if b["racer_place_number"] == 1), None)
        pv = pv_idx.get((sid, rno)) or {}
        n += 1
        ep = epochs.get(str(sid))
        for b in boats:
            place = b["racer_place_number"]
            course = b.get("racer_course_number")
            bn = b.get("racer_boat_number")
            # モーター（programs が残っている日だけ。その場で入れ替えた日より前は数えない）
            mno = motor_idx.get((sid, rno, bn))
            if mno and not (ep and date < ep):
                mv = _vec(motors.setdefault(str(sid), {}).setdefault(str(mno), {}), month, 4)
                _bump(mv, [(0, 1), (1, place == 1), (2, place <= 2), (3, place <= 3)])
            if motors_only:
                continue
            rid = b.get("racer_number")
            if not rid or not isinstance(course, int) or not 1 <= course <= 6:
                continue
            ent = racers.setdefault(str(rid), {"m": {}})
            if b.get("racer_name"):
                ent["name"] = re.sub(r"\s+", " ", str(b["racer_name"]).replace("　", " ")).strip()
            m = ent["m"].setdefault(month, {})
            cv = _vec(m.setdefault("c", {}), str(course), 4)
            _bump(cv, [(0, 1), (1, place == 1), (2, place <= 2), (3, place <= 3)])
            if tech:
                if place == 1:
                    kw = m.setdefault("kw", {}).setdefault(str(course), {})
                    kw[str(tech)] = kw.get(str(tech), 0) + 1
                elif course == 1 and winner is not None:
                    l1 = m.setdefault("l1", {})
                    l1[str(tech)] = l1.get(str(tech), 0) + 1
            st = b.get("racer_start_timing")
            kind = b.get("racer_start_kind")
            sv = _vec(m, "st", 4)
            if kind == "F":
                sv[2] += 1
            elif kind == "L":
                sv[3] += 1
            elif isinstance(st, (int, float)):
                sv[0] = round(sv[0] + st, 4)
                sv[1] += 1
                ex = (pv.get(str(bn)) or {}).get("racer_start_timing")
                if isinstance(ex, (int, float)) and 0 <= ex < 1:
                    zv = _vec(m, "sz", 3)
                    d = st - ex
                    zv[0] = round(zv[0] + d, 4)
                    zv[1] = round(zv[1] + abs(d), 4)
                    zv[2] += 1
    return n


def prune_months(stats: dict, today: datetime.date, keep: int = MONTHS_KEPT) -> bool:
    """keep か月より古い月を捨てる。何か捨てたら True。"""
    removed = False
    y, mo = today.year, today.month
    for _ in range(keep - 1):
        mo -= 1
        if mo == 0:
            y, mo = y - 1, 12
    cutoff = f"{y:04d}{mo:02d}"
    for ent in stats.get("racers", {}).values():
        for k in [k for k in ent.get("m", {}) if k < cutoff]:
            del ent["m"][k]
            removed = True
    for sm in stats.get("motors", {}).values():
        for mv in sm.values():
            for k in [k for k in mv if k < cutoff]:
                del mv[k]
                removed = True
    stats["racers"] = {k: v for k, v in stats.get("racers", {}).items() if v.get("m")}
    return removed


def _months_back(today: datetime.date, n: int) -> list[str]:
    out = []
    y, mo = today.year, today.month
    for _ in range(n):
        out.append(f"{y:04d}{mo:02d}")
        mo -= 1
        if mo == 0:
            y, mo = y - 1, 12
    return out


def build_view(stats: dict, today: datetime.date) -> dict:
    """直近 VIEW_MONTHS か月（モーターは MOTOR_VIEW_MONTHS）で合算したアプリ用の小さい集計。"""
    months = set(_months_back(today, VIEW_MONTHS))
    racers = {}
    for rid, ent in stats.get("racers", {}).items():
        c, kw, l1 = {}, {}, {}
        st = [0.0, 0, 0, 0]
        sz = [0.0, 0.0, 0]
        for mk, m in ent.get("m", {}).items():
            if mk not in months:
                continue
            for cs, v in (m.get("c") or {}).items():
                acc = c.setdefault(cs, [0, 0, 0, 0])
                for i in range(4):
                    acc[i] += v[i]
            for cs, d in (m.get("kw") or {}).items():
                acc = kw.setdefault(cs, {})
                for t, k in d.items():
                    acc[t] = acc.get(t, 0) + k
            for t, k in (m.get("l1") or {}).items():
                l1[t] = l1.get(t, 0) + k
            for i, v in enumerate(m.get("st") or []):
                st[i] += v
            for i, v in enumerate(m.get("sz") or []):
                sz[i] += v
        if not c:
            continue
        out = {"c": c}
        if ent.get("name"):
            out["n"] = ent["name"]
        if kw:
            out["kw"] = kw
        if l1:
            out["l1"] = l1
        if st[1]:
            out["st"] = [round(st[0] / st[1], 3), st[1], st[2], st[3]]
        elif st[2] or st[3]:
            out["st"] = [None, 0, st[2], st[3]]
        if sz[2]:
            out["sz"] = [round(sz[0] / sz[2], 3), round(sz[1] / sz[2], 3), sz[2]]
        racers[rid] = out
    mmonths = set(_months_back(today, MOTOR_VIEW_MONTHS))
    motors = {}
    for sid, sm in stats.get("motors", {}).items():
        for mno, mv in sm.items():
            acc = [0, 0, 0, 0]
            for mk, v in mv.items():
                if mk in mmonths:
                    for i in range(4):
                        acc[i] += v[i]
            if acc[0]:
                motors.setdefault(sid, {})[mno] = acc
    mlist = sorted(months)
    # 窓の中で、結果を畳んだ日（上流に無い日 = 0 件の日は数えない）
    days = sorted(d for d, v in stats.get("processed", {}).items() if d[:6] in months and v)
    return {
        "updated_at": utc_iso_seconds(),
        "window": {"racers": [mlist[0], mlist[-1]] if mlist else None, "racer_months": VIEW_MONTHS,
                   "motor_months": MOTOR_VIEW_MONTHS,
                   "days": len(days),
                   # 2026-12-06: 畳んだ日の最初と最後（選手詳細に集計の期間を出す。後追いの途中は from が窓の始めより後）
                   "from": days[0] if days else None, "to": days[-1] if days else None},
        "processed_days": len(stats.get("processed", {})),
        "racers": racers,
        "motors": motors,
    }


def _write_view(path: str, view: dict) -> bool:
    """view を書く。中身（updated_at を除く）が前と同じなら書かない（workflow が実行のたびに 500KB を commit しないように）。"""
    old = _load(path)
    if isinstance(old, dict) and {k: v for k, v in old.items() if k != "updated_at"} == \
            {k: v for k, v in view.items() if k != "updated_at"}:
        return False
    atomic_write_json(path, view)
    return True


def upstream_to_local(results: dict | None, previews: dict | None, programs: dict | None) -> tuple:
    """上流 (openapi) の 1 日分を、手元の形（scrape_* の data/{results,previews,programs}/YYYYMMDD.json）に直す。

    results:  着順 1〜6 の艇だけ（上流は着順の付かなかった艇にもコード 7〜16 の行がある。自前の結果には、その行が無い）。
              上流は登録番号・進入・ST・決まり手を持つので、解析版 2 とみなす。
    previews: {"races": [{"stadium", "race", "boats": {"艇番": {"racer_start_timing": 展示 ST}}}]}（上流は boats が配列）
    programs: 同じ形（そのまま）
    """
    rs = []
    for r in (results or {}).get("results") or []:
        if not isinstance(r, dict):
            continue
        r2 = dict(r)
        r2["_parse_v"] = 2
        r2["boats"] = [b for b in r.get("boats") or [] if isinstance(b, dict)
                       and isinstance(b.get("racer_place_number"), int) and not isinstance(b.get("racer_place_number"), bool)
                       and 1 <= b["racer_place_number"] <= 6]
        rs.append(r2)
    races = []
    for p in (previews or {}).get("previews") or []:
        if not isinstance(p, dict):
            continue
        boats = {}
        for b in p.get("boats") or []:
            if isinstance(b, dict) and b.get("racer_boat_number"):
                boats[str(b["racer_boat_number"])] = {"racer_start_timing": b.get("racer_start_timing")}
        races.append({"stadium": p.get("race_stadium_number"), "race": p.get("race_number"), "boats": boats})
    return {"results": rs}, {"races": races}, programs


def rebuild_motors(stats: dict, data_dir: str) -> int:
    """モーターだけを、手元に残っている畳んだ日から時の順に作り直す（入れ替えの日を見る版 MOTOR_V へ）。日数を返す。

    それまでのモーターは入れ替えの日を見ていなかった（2026-11-25 に入れ替えた若松で、前と後のモーターが同じ番号で混ざる）。
    """
    stats["motors"] = {}
    stats["motor_epoch"] = {}
    stats["motor_last"] = ""
    n = 0
    for date in sorted(stats.get("processed", {})):
        results = _load(os.path.join(data_dir, "results", date + ".json"))
        total, v2 = day_quality(results)
        if not total or v2 / total < MIN_V2_RATIO:
            continue
        fold_day(stats, date, results, None, _load(os.path.join(data_dir, "programs", date + ".json")), motors_only=True)
        n += 1
    stats["motor_v"] = MOTOR_V
    return n


def _fetch_json(fetch, url: str, sleep, tries: int = 3, alive=lambda: True):
    """(status, 中身)。200 で読めた時だけ (200, 中身)。404 はすぐ返す。形の違う中身は "bad-json"。
    それ以外（通信の失敗・中身の空の 200）は少し待って 3 回まで取り、だめなら失敗の印（"empty" など）を返す。
    alive() が偽になったら（時間の上限）、取り直さない。"""
    status = None
    for attempt in range(tries):
        status, text = fetch(url)
        if status == 200 and text:
            try:
                obj = json.loads(text)
            except ValueError:
                return "bad-json", None
            return (200, obj) if isinstance(obj, dict) else ("bad-json", None)
        if status == 404:
            return 404, None
        if attempt < tries - 1:
            if not alive():
                break
            sleep(1.5 * (attempt + 1))
    return ("empty" if status == 200 else status), None


def backfill_upstream(stats: dict, today: datetime.date, fetch, budget_sec: float = BACKFILL_SEC,
                      clock=time.monotonic, sleep=time.sleep) -> dict:
    """view の窓（直近 VIEW_MONTHS か月）で、まだ畳んでいない日を、上流の過去日のファイルで畳む（新しい日から）。

    返り値: {"days": 畳んだ日, "missing": 上流に無い日（0 件で記録）, "error": 止めた日と理由 or None, "left": 残りの日数}
    """
    processed = stats.setdefault("processed", {})
    start = datetime.datetime.strptime(min(_months_back(today, VIEW_MONTHS)) + "01", "%Y%m%d").date()
    end = today - datetime.timedelta(days=BACKFILL_MIN_AGE_DAYS)
    todo = []
    d = end
    while d >= start:
        ymd = d.strftime("%Y%m%d")
        if ymd not in processed:
            todo.append(ymd)
        d -= datetime.timedelta(days=1)
    t0 = clock()

    def alive():
        return clock() - t0 < budget_sec + BACKFILL_GRACE_SEC

    done, missing, error = [], [], None
    for ymd in todo:
        if clock() - t0 >= budget_sec:
            break
        got, timed_out = {}, False
        for kind in ("results", "previews", "programs"):
            if not alive():
                timed_out = True
                break
            status, obj = _fetch_json(fetch, UPSTREAM_URL.format(kind=kind, y=ymd[:4], ymd=ymd), sleep, alive=alive)
            got[kind] = (status, obj)
            sleep(FETCH_INTERVAL)
            if kind == "results" and status == 404:
                break
            if status not in (200, 404):
                break
        if timed_out:
            break  # 時間の上限で取りかけた日 → 畳まずに次の回へ（誤りではない）
        st_r, res = got["results"]
        if st_r == 404:
            age = (today - datetime.datetime.strptime(ymd, "%Y%m%d").date()).days
            if age >= UPSTREAM_MISSING_AGE_DAYS:
                processed[ymd] = 0
                missing.append(ymd)
            continue  # まだ上流に出ていない日は、次の回に
        bad = next(((k, s) for k, (s, _) in got.items() if s not in (200, 404)), None)
        if bad:
            error = f"{ymd} {bad[0]} {bad[1]}"
            break  # 通信が失敗したら止める（畳んだ日の並びに穴を作らない。次の回にこの日から）
        r, p, g = upstream_to_local(res, got["previews"][1], got["programs"][1])
        processed[ymd] = fold_day(stats, ymd, r, p, g)
        done.append(ymd)
    left = sum(1 for ymd in todo if ymd not in processed)
    return {"days": done, "missing": missing, "error": error, "left": left}


def run(data_dir: str = "data", today: datetime.date | None = None, fetch=None,
        backfill_sec: float = 0, clock=time.monotonic, sleep=time.sleep) -> dict:
    """手元の日を畳み、backfill_sec > 0 なら上流の過去日で埋め、view を書く（関数の既定は取りに行かない。コマンドは行く）。"""
    today = today or datetime.datetime.now(JST).date()
    today_s = today.strftime("%Y%m%d")
    db_dir = os.path.join(data_dir, "db")
    stats_path = os.path.join(db_dir, STATS_FILE)
    stats = _load(stats_path) or _empty_stats()
    if not isinstance(stats.get("processed"), dict):
        stats["processed"] = {}
    rebuilt = None
    if stats.get("motor_v") != MOTOR_V:
        rebuilt = rebuild_motors(stats, data_dir)
    folded, skipped = [], {}
    dates = sorted(_DATED.match(os.path.basename(p)).group(1)
                   for p in glob.glob(os.path.join(data_dir, "results", "*.json"))
                   if _DATED.match(os.path.basename(p)))
    for date in dates:
        if date >= today_s or date in stats["processed"]:
            continue
        results = _load(os.path.join(data_dir, "results", date + ".json"))
        total, v2 = day_quality(results)
        if total == 0:
            continue
        if v2 / total < MIN_V2_RATIO:
            skipped[date] = f"v2 {v2}/{total}"
            continue
        n = fold_day(stats, date, results,
                     _load(os.path.join(data_dir, "previews", date + ".json")),
                     _load(os.path.join(data_dir, "programs", date + ".json")))
        stats["processed"][date] = n
        folded.append(date)
    pruned = prune_months(stats, today)
    # processed は直近 MONTHS_KEPT か月ぶんだけ残す（集計から消えた月の記録は不要）
    cutoff = min(_months_back(today, MONTHS_KEPT))
    stats["processed"] = {d: v for d, v in stats["processed"].items() if d[:6] >= cutoff}

    view_path = os.path.join(db_dir, VIEW_FILE)

    def save_stats():
        stats["updated_at"] = utc_iso_seconds()
        atomic_write_json(stats_path, stats)

    back = None
    if folded or pruned or rebuilt is not None or not os.path.exists(stats_path):
        save_stats()
        if backfill_sec and backfill_sec > 0:
            # 先に手元の分を書く（上流の後追いが scrape_all に止められても、手元で畳んだ日は残る）
            _write_view(view_path, build_view(stats, today))
    if backfill_sec and backfill_sec > 0:
        if fetch is None:
            import http_utils  # noqa: PLC0415 — 取りに行く時だけ要る

            def fetch(url):
                return http_utils.fetch_once(url, timeout=FETCH_TIMEOUT)
        back = backfill_upstream(stats, today, fetch, backfill_sec, clock=clock, sleep=sleep)
        if back["days"] or back["missing"]:
            save_stats()
    view = build_view(stats, today)
    _write_view(view_path, view)
    out = {"folded": folded, "skipped": skipped, "racers": len(view["racers"]),
           "motors": sum(len(v) for v in view["motors"].values()), "window_days": view["window"]["days"]}
    if rebuilt is not None:
        out["motors_rebuilt_days"] = rebuilt
    if back is not None:
        out["backfill"] = {"days": len(back["days"]), "first": back["days"][-1] if back["days"] else None,
                           "missing": back["missing"], "error": back["error"], "left": back["left"]}
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data")
    ap.add_argument("--today", default=None, help="YYYYMMDD（テスト用）")
    ap.add_argument("--backfill-sec", type=float, default=BACKFILL_SEC,
                    help="上流の過去日で埋める時間の上限（秒。既定 %(default)s）")
    ap.add_argument("--no-backfill", action="store_true", help="上流の過去日を取りに行かない")
    a = ap.parse_args(argv)
    today = datetime.datetime.strptime(a.today, "%Y%m%d").date() if a.today else None
    s = run(a.data, today, backfill_sec=0 if a.no_backfill else a.backfill_sec)
    print(json.dumps(s, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
